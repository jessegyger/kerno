import { Box, Cylinder, Plane, Pos, ThreePointArc, Wire, type BoundBox, type Edge, type Face, type Part, type Shell, type Sketch } from '@classcad/smlibwasm';
import { MEET_PLANE_MM } from '../solid/meet';

const PLANE_MM = MEET_PLANE_MM + 1e-4;

export interface MergeFocusBox {
  min: [number, number, number];
  max: [number, number, number];
}

/** Apply per-face names in a single B-Rep copy instead of O(F) deep copies. */
export function batchNameFacesOnPart(part: Part, faces: Face[], names: string[]): Part {
  if (faces.length === 0) return part;
  const withAttrs = (
    part as unknown as {
      _withFaceAttrs?: (what: string, faces: Face[], colors: null, names: string[]) => Part;
    }
  )._withFaceAttrs;
  if (typeof withAttrs === 'function') {
    return withAttrs.call(part, 'named', faces, null, names);
  }
  const allOrig = [...part.faces()];
  const indices = faces.map((f) => allOrig.findIndex((o) => o.equals(f)));
  let next = part;
  for (let i = 0; i < faces.length; i += 1) {
    const idx = indices[i]!;
    const live = idx >= 0 ? [...next.faces()][idx] : faces[i];
    if (!live) continue;
    next = next.named(names[i]!, { faces: [live] });
  }
  return next;
}

export function expandFocusBox(box: MergeFocusBox, pad: number): MergeFocusBox {
  return {
    min: [box.min[0] - pad, box.min[1] - pad, box.min[2] - pad],
    max: [box.max[0] + pad, box.max[1] + pad, box.max[2] + pad],
  };
}

export function mergeFocusBoxes(a: MergeFocusBox, b: MergeFocusBox): MergeFocusBox {
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

function bboxOverlapsFocus(bb: BoundBox, focus: MergeFocusBox | undefined, pad = 1.0): boolean {
  if (!focus) return true;
  return (
    bb.min.x <= focus.max[0] + pad &&
    focus.min[0] - pad <= bb.max.x &&
    bb.min.y <= focus.max[1] + pad &&
    focus.min[1] - pad <= bb.max.y &&
    bb.min.z <= focus.max[2] + pad &&
    focus.min[2] - pad <= bb.max.z
  );
}

/** Never let cosmetic coplanar/coaxial face merging introduce inverted face loops or invalid topology. */
function preservesStrictValidity(before: Part, after: Part): boolean {
  try {
    if (!after.isValid()) return false;
    if (after.isValid({ strict: true })) return true;
    if (before.isValid({ strict: true })) return false;
    return after.check().length <= before.check().length;
  } catch {
    return false;
  }
}

/**
 * One smooth side is one face: coplanar walls, and pieces of one cylinder.
 * Hover, click, and selection then hit that whole side.
 */
export function mergeSmoothSplits(part: Part, focusBox?: MergeFocusBox, maxStepMm = PLANE_MM): Part {
  try {
    const planar = mergeCoplanarFaces(part, focusBox, maxStepMm);
    const curved = mergeCoaxialFaces(planar, focusBox);
    return curved === planar ? planar : restoreNames(planar, curved);
  } catch {
    return part;
  }
}

/**
 * Faces that land on one plane become one face.
 * A step thinner than that plane is the same plane, so the line around it goes away.
 * A real step is left alone.
 * Two extrudes that meet within that plane become one face on each smooth side.
 */
export function mergeCoplanarFaces(part: Part, focusBox?: MergeFocusBox, maxStepMm = PLANE_MM): Part {
  try {
    let current = closeHairlineGaps(part, focusBox);
    const tried = new Set<string>();
    for (let pass = 0; pass < 16; pass += 1) {
      const groups = planeGroups(current, focusBox, maxStepMm);
      if (groups.length === 0) break;
      let changed = false;
      for (const group of groups) {
        const host = group.reduce((best, face) => (face.area > best.area ? face : best));
        const origin = host.center();
        const normal = host.normalAt();
        const key = `${Math.round(normal.x * 100)},${Math.round(normal.y * 100)},${Math.round(normal.z * 100)}:${Math.round((origin.x * normal.x + origin.y * normal.y + origin.z * normal.z) * 100)}:${Math.round(origin.x)},${Math.round(origin.y)},${Math.round(origin.z)}`;
        if (tried.has(key)) continue;
        const gapOf = (face: Face) => {
          const point = face.center();
          return (point.x - origin.x) * normal.x + (point.y - origin.y) * normal.y + (point.z - origin.z) * normal.z;
        };
        const others = group.filter((face) => face !== host);
        const before = facesOnPlane(current, origin, normal);
        if (others.every((face) => Math.abs(gapOf(face)) < 1e-6)) {
          const flattened = flattenSplit(current, group);
          if (flattened) {
            current = flattened;
            changed = true;
            tried.clear();
            break;
          }
          const nudged = nudgeCoplanar(current, origin, normal, group);
          if (nudged) {
            current = nudged;
            changed = true;
            tried.clear();
            break;
          }
          // Even sub-micron (< 1e-6 mm) Float32 offsets can stop `flattenSplit` and equal-sink
          // `nudgeCoplanar` from welding two faces; only fall through when there is a real
          // non-zero step (`>= 1e-7 mm`), otherwise mark tried and skip.
          if (others.every((face) => Math.abs(gapOf(face)) < 1e-7)) {
            tried.add(key);
            continue;
          }
        }
        const accepts = (cand: Part | null, gap: number): cand is Part => {
          if (!cand || !Number.isFinite(cand.volume)) return false;
          const allowance = Math.abs(gap) * others.reduce((sum, f) => sum + f.area, 0) + 1;
          return (
            Math.abs(cand.volume - current.volume) <= allowance &&
            (cand.faces().length < current.faces().length || facesOnPlane(cand, origin, normal) < before) &&
            preservesStrictValidity(current, cand)
          );
        };
        for (const face of others) {
          const gap = gapOf(face);
          let next: Part | null = null;
          // Direct sliver extrude only works cleanly when |gap| >= 1e-4 mm; if it fails OR
          // leaves the plane split, fall through to `nudgeCoplanarToPlane` (offsetFaces + flattenSplit).
          if (Math.abs(gap) >= 1e-4) {
            try {
              const tool = face.extrude(-gap);
              const raw = gap > 0 ? current.cut(tool) : current.fuse(tool);
              if (accepts(raw, gap)) next = raw;
            } catch {
              next = null;
            }
          }
          if (!next) {
            const nudged = nudgeCoplanarToPlane(current, origin, normal, face, gap);
            if (accepts(nudged, gap)) next = nudged;
          }
          if (next) {
            current = next;
            changed = true;
            tried.clear();
            break;
          }
        }
        if (changed) break;
        tried.add(key);
      }
      if (!changed) break;
    }
    return current === part ? part : restoreNames(part, current);
  } catch {
    return part;
  }
}

/**
 * The face, plus every coplanar face that touches it across an edge.
 * A pull of one piece then moves the whole plane the user sees.
 * Two bosses that only happen to be the same height do not touch, so they stay apart.
 */
export function connectedPlanarFaces(part: Part, seed: Face): Face[] {
  if (!seed.isPlanar) return [seed];
  const normal = seed.normalAt();
  let origin: { x: number; y: number; z: number };
  try {
    origin = seed.interiorPoint();
  } catch {
    origin = seed.center();
  }
  const limit = [...part.faces()].length;
  const chosen: Face[] = [];
  const waiting = [seed];
  const held = (face: Face) => chosen.some((item) => item.equals(face)) || waiting.some((item) => item !== face && item.equals(face));
  while (waiting.length > 0 && chosen.length < limit) {
    const face = waiting.pop();
    if (!face || chosen.some((item) => item.equals(face))) continue;
    chosen.push(face);
    let neighbors: Face[] = [];
    try {
      neighbors = [...face.neighbors()];
    } catch {
      neighbors = [];
    }
    for (const neighbor of neighbors) {
      if (held(neighbor) || !onPlane(neighbor, origin, normal)) continue;
      waiting.push(neighbor);
    }
  }
  return chosen;
}

/**
 * Two faces looking at each other across a hairline are the seam where one extrude
 * stopped and the next one started. Filling that gap lets the smooth sides become one face.
 */
function closeHairlineGaps(part: Part, focusBox?: MergeFocusBox): Part {
  let current = part;
  for (let guard = 0; guard < 8; guard += 1) {
    const items: {
      face: Face;
      normal: { x: number; y: number; z: number };
      origin: { x: number; y: number; z: number };
      area: number;
      bb: BoundBox;
    }[] = [];
    for (const face of current.faces()) {
      if (!face.isPlanar || face.area <= 1e-6) continue;
      const bb = face.bbox();
      if (!bboxOverlapsFocus(bb, focusBox, 1.0)) continue;
      items.push({
        face,
        normal: face.normalAt(),
        origin: face.center(),
        area: face.area,
        bb,
      });
    }
    let changed = false;
    for (let i = 0; i < items.length; i += 1) {
      const a = items[i];
      let best: Face | null = null;
      let bestGap = Infinity;
      for (let j = 0; j < items.length; j += 1) {
        if (i === j) continue;
        const b = items[j];
        if (a.normal.x * b.normal.x + a.normal.y * b.normal.y + a.normal.z * b.normal.z > -0.999) continue;
        if (!rawBoxesTouch(a.bb, b.bb, PLANE_MM + 0.5)) continue;
        const gap =
          (b.origin.x - a.origin.x) * a.normal.x +
          (b.origin.y - a.origin.y) * a.normal.y +
          (b.origin.z - a.origin.z) * a.normal.z;
        if (!(gap >= -1e-9 && gap <= PLANE_MM) || gap >= bestGap) continue;
        const ratio = Math.min(a.area, b.area) / Math.max(a.area, b.area);
        if (ratio < 0.9) continue;
        const overlap = a.face.closestPoint([b.origin.x, b.origin.y, b.origin.z]);
        const miss = Math.hypot(overlap.x - b.origin.x, overlap.y - b.origin.y, overlap.z - b.origin.z);
        if (miss > Math.max(gap, 0) + 0.3) continue;
        best = b.face;
        bestGap = gap;
      }
      if (!best) continue;
      try {
        // Extrude slightly past the opposite face (+0.02 mm into the solid interior) so
        // SMLib never chokes on a sub-micron hairline slab or flush face-to-face touch.
        const overlapIntoSolid = Math.min(0.02, Math.sqrt(a.area) * 0.05);
        const distance = Math.max(bestGap, 1e-4) + overlapIntoSolid;
        const next = current.fuse(a.face.extrude(distance));
        const allowance = distance * a.area + 1;
        if (
          Number.isFinite(next.volume) &&
          next.volume + 0.05 >= current.volume &&
          next.volume - current.volume <= allowance &&
          next.faces().length < current.faces().length &&
          preservesStrictValidity(current, next)
        ) {
          current = next;
          changed = true;
          break;
        }
      } catch {
        // This pair stays split.
      }
    }
    if (!changed) break;
  }
  return current;
}

/** Replace faces that already share a plane with one face. */
function flattenSplit(part: Part, group: Face[]): Part | null {
  try {
    const expectedNormal = group[0].normalAt();
    let sketch: Shell = group[0].toSketch();
    for (const face of group.slice(1)) sketch = sketch.fuse(face.toSketch());
    if (sketch.faces().length >= group.length) return null;
    const mergedNormal = sketch.faces()[0]?.normalAt();
    if (
      mergedNormal &&
      expectedNormal.x * mergedNormal.x +
        expectedNormal.y * mergedNormal.y +
        expectedNormal.z * mergedNormal.z <
        0
    ) {
      sketch = sketch.flipped();
    }

    const groupBoxes = group.map((f) => f.bbox());
    const isGrouped = (face: Face, bb: BoundBox) =>
      group.some((item, idx) => rawBoxesTouch(bb, groupBoxes[idx], 1e-4) && item.equals(face));
    let beforeNonPlanar = 0;
    const sheets: Shell[] = [];
    for (const face of part.faces()) {
      if (!face.isPlanar) beforeNonPlanar += 1;
      const bb = face.bbox();
      if (!isGrouped(face, bb)) sheets.push(face.toShell());
    }
    sheets.push(sketch);
    let sheet = sheets[0];
    for (const next of sheets.slice(1)) sheet = sheet.fuse(next);
    const healed = sheet.heal();
    if (!('volume' in healed) || !Number.isFinite(healed.volume)) return null;
    if (healed.faces().length >= part.faces().length) return null;
    if ([...healed.faces()].filter((f) => !f.isPlanar).length < beforeNonPlanar) return null;
    if (Math.abs(healed.volume - part.volume) > 1) return null;
    if (!preservesStrictValidity(part, healed)) return null;
    return healed;
  } catch {
    return null;
  }
}

/** Faces sitting on one plane. Hover and selection use this, one mesh per face. */
function facesOnPlane(
  part: Part,
  origin: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number },
): number {
  let count = 0;
  for (const face of part.faces()) if (onPlane(face, origin, normal)) count += 1;
  return count;
}

function onPlane(
  face: Face,
  origin: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number },
): boolean {
  if (!face.isPlanar) return false;
  const on = face.normalAt();
  if (normal.x * on.x + normal.y * on.y + normal.z * on.z < 0.999) return false;
  const point = face.center();
  const gap = (point.x - origin.x) * normal.x + (point.y - origin.y) * normal.y + (point.z - origin.z) * normal.z;
  return Math.abs(gap) <= PLANE_MM;
}

/**
 * Sink a near-coplanar face slightly inward and extrude it back by `sink - gap` so it lands
 * flush on `origin`/`normal` without asking SMLib to extrude a sub-micron sliver.
 */
function nudgeCoplanarToPlane(
  part: Part,
  origin: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number },
  face: Face,
  gap: number,
): Part | null {
  // Clean trim-and-lift path: for an exterior planar group split by a tiny Float32 step
  // (e.g. 1–20 µm), trim `bump = 0.05 mm` off the split plane with a slightly oversized box
  // (zero coplanar side-wall degeneracy) to produce ONE single flat face, then lift that
  // single face back up by `+bump` via `offsetFaces` to restore the exact original plane!
  // ONLY run when every side neighbor of the plane group is planar and perpendicular to
  // `normal` (so trimming and lifting back is 100% exact and can never alter a fillet,
  // chamfer, draft/slope, or curved face).
  const beforeNonPlanar = [...part.faces()].filter((f) => !f.isPlanar).length;
  if (Math.abs(gap) <= 0.02) {
    try {
      const samePlane = [...part.faces()].filter((f) => onPlane(f, origin, normal));
      if (samePlane.length >= 2) {
        const nLen = Math.hypot(normal.x, normal.y, normal.z) || 1;
        const nx = normal.x / nLen, ny = normal.y / nLen, nz = normal.z / nLen;
        const hostProj = origin.x * nx + origin.y * ny + origin.z * nz;
        const bump = 0.05;
        let allPerpPlanarNeighbors = true;
        for (const f of samePlane) {
          let nbrs: Face[] = [];
          try {
            nbrs = [...f.neighbors()];
          } catch {
            allPerpPlanarNeighbors = false;
            break;
          }
          for (const nb of nbrs) {
            if (samePlane.some((sp) => sp.equals(nb))) continue;
            if (!nb.isPlanar) {
              allPerpPlanarNeighbors = false;
              break;
            }
            const nbn = nb.normalAt();
            if (Math.abs(nbn.x * nx + nbn.y * ny + nbn.z * nz) > 0.01) {
              allPerpPlanarNeighbors = false;
              break;
            }
            // Ensure neighbor spans at least 2*bump along the normal so trimming doesn't wipe a tiny step
            const nbb = nb.bbox();
            const spanX = nbb.max.x - nbb.min.x;
            const spanY = nbb.max.y - nbb.min.y;
            const spanZ = nbb.max.z - nbb.min.z;
            const nSpan = Math.abs(nx) * spanX + Math.abs(ny) * spanY + Math.abs(nz) * spanZ;
            if (nSpan < bump * 3) {
              allPerpPlanarNeighbors = false;
              break;
            }
          }
          if (!allPerpPlanarNeighbors) break;
        }
        if (allPerpPlanarNeighbors) {
          // Only run when nothing on `part` extends past `hostProj + 0.05` above this group's bbox
          // (so trimming the outer cap cannot clip an adjacent taller boss).
          let minX = Infinity, minY = Infinity, minZ = Infinity;
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
          for (const f of samePlane) {
            const b = f.bbox();
            if (b.min.x < minX) minX = b.min.x;
            if (b.min.y < minY) minY = b.min.y;
            if (b.min.z < minZ) minZ = b.min.z;
            if (b.max.x > maxX) maxX = b.max.x;
            if (b.max.y > maxY) maxY = b.max.y;
            if (b.max.z > maxZ) maxZ = b.max.z;
          }
          const axisIdx =
            Math.abs(nx) > 0.999 ? 0 : Math.abs(ny) > 0.999 ? 1 : Math.abs(nz) > 0.999 ? 2 : -1;
          if (axisIdx >= 0) {
            const sign = axisIdx === 0 ? Math.sign(nx) : axisIdx === 1 ? Math.sign(ny) : Math.sign(nz);
            const pad = 0.1;
            const cutH = 0.5;
            const dx = axisIdx === 0 ? cutH : (maxX - minX) + pad * 2;
            const dy = axisIdx === 1 ? cutH : (maxY - minY) + pad * 2;
            const dz = axisIdx === 2 ? cutH : (maxZ - minZ) + pad * 2;
            const cx = axisIdx === 0 ? hostProj * sign + sign * (cutH * 0.5 - bump) : (minX + maxX) * 0.5;
            const cy = axisIdx === 1 ? hostProj * sign + sign * (cutH * 0.5 - bump) : (minY + maxY) * 0.5;
            const cz = axisIdx === 2 ? hostProj * sign + sign * (cutH * 0.5 - bump) : (minZ + maxZ) * 0.5;
            // Verify no part face outside `samePlane` protrudes into the trim slab above `hostProj + 0.02`
            const partBb = part.bbox();
            const partExtent =
              axisIdx === 0
                ? sign > 0 ? partBb.max.x : -partBb.min.x
                : axisIdx === 1
                  ? sign > 0 ? partBb.max.y : -partBb.min.y
                  : sign > 0 ? partBb.max.z : -partBb.min.z;
            if (partExtent <= hostProj + 0.05) {
              const cutter = Box(dx, dy, dz).moved(Pos(cx, cy, cz));
              const trimmed = part.cut(cutter);
              const trimProj = hostProj - bump;
              const trimFaces = [...trimmed.faces()].filter((f) => {
                if (!f.isPlanar) return false;
                const fn = f.normalAt();
                if (fn.x * nx + fn.y * ny + fn.z * nz < 0.999) return false;
                const fc = f.center();
                const proj = fc.x * nx + fc.y * ny + fc.z * nz;
                return Math.abs(proj - trimProj) < 0.01;
              });
              if (trimFaces.length === 1) {
                const lifted = trimmed.offsetFaces([trimFaces[0]!], bump);
                if (
                  Number.isFinite(lifted.volume) &&
                  Math.abs(lifted.volume - part.volume) <= 1 &&
                  [...lifted.faces()].filter((f) => !f.isPlanar).length === beforeNonPlanar &&
                  facesOnPlane(lifted, origin, normal) < facesOnPlane(part, origin, normal) &&
                  preservesStrictValidity(part, lifted)
                ) {
                  return lifted;
                }
              }
            }
          }
        }
      }
    } catch {
      // Fall through to offsetFaces / sink-and-restore below.
    }
  }

  // Fast exact path for tiny steps (e.g. Float32 snap jitter 1–50 µm): shift the face directly
  // onto the host plane via `offsetFaces([face], -gap)` and then flatten the coplanar split.
  try {
    const shifted = part.offsetFaces([face], -gap);
    if (Number.isFinite(shifted.volume) && Math.abs(shifted.volume - part.volume) <= 1) {
      let candidate = shifted;
      const samePlane = [...candidate.faces()].filter((f) => onPlane(f, origin, normal));
      if (samePlane.length >= 2) {
        const flat = flattenSplit(candidate, samePlane);
        if (flat) candidate = flat;
      }
      if (
        facesOnPlane(candidate, origin, normal) < facesOnPlane(part, origin, normal) &&
        preservesStrictValidity(part, candidate)
      ) {
        return candidate;
      }
    }
  } catch {
    // Fall through to sink-and-restore below.
  }
  const sink = 0.02 + Math.max(gap, 0);
  try {
    const center = face.center();
    const faceNormal = face.normalAt();
    const sunk = part.offsetFaces([face], -sink);
    const moved = [...sunk.faces()].find((item) => {
      if (!item.isPlanar) return false;
      const on = item.normalAt();
      if (faceNormal.x * on.x + faceNormal.y * on.y + faceNormal.z * on.z < 0.999) return false;
      const point = item.center();
      return (
        Math.hypot(
          point.x - (center.x - faceNormal.x * sink),
          point.y - (center.y - faceNormal.y * sink),
          point.z - (center.z - faceNormal.z * sink),
        ) < 0.05
      );
    });
    if (!moved) return null;
    const restore = sink - gap;
    if (!(restore > 1e-4)) return null;
    // Extrude a solid filler slab starting 0.02 mm *inside* `sunk` up to the exact host plane
    // (`restore + 0.02`) so `sunk.fuse(slab)` has solid overlap instead of a fragile flush touch.
    const embed = 0.02;
    let restored: Part | null = null;
    try {
      const deep = part.offsetFaces([face], -(sink + embed));
      const deepFace = [...deep.faces()].find((item) => {
        if (!item.isPlanar) return false;
        const on = item.normalAt();
        if (faceNormal.x * on.x + faceNormal.y * on.y + faceNormal.z * on.z < 0.999) return false;
        const point = item.center();
        return (
          Math.hypot(
            point.x - (center.x - faceNormal.x * (sink + embed)),
            point.y - (center.y - faceNormal.y * (sink + embed)),
            point.z - (center.z - faceNormal.z * (sink + embed)),
          ) < 0.05
        );
      });
      if (deepFace) {
        const slab = deepFace.extrude(restore + embed);
        const fused = sunk.fuse(slab);
        if (Number.isFinite(fused.volume) && Math.abs(fused.volume - part.volume) <= 1) {
          restored = fused;
        }
      }
    } catch {
      restored = null;
    }
    if (!restored) {
      try {
        const lifted = sunk.offsetFaces([moved], restore);
        if (Number.isFinite(lifted.volume) && Math.abs(lifted.volume - part.volume) <= 1) {
          restored = lifted;
        }
      } catch {
        restored = null;
      }
    }
    if (!restored) return null;
    let candidate = restored;
    if (facesOnPlane(candidate, origin, normal) >= facesOnPlane(part, origin, normal)) {
      const samePlane = [...candidate.faces()].filter((f) => onPlane(f, origin, normal));
      if (samePlane.length >= 2) {
        const flat = flattenSplit(candidate, samePlane);
        if (flat) candidate = flat;
      }
    }
    if (facesOnPlane(candidate, origin, normal) >= facesOnPlane(part, origin, normal)) return null;
    if (!preservesStrictValidity(part, candidate)) return null;
    return candidate;
  } catch {
    return null;
  }
}

/**
 * Two faces already on one plane, sharing a boundary the sheet rebuild would not close.
 * Sink the smaller one a hair and fuse it back. That is the same boolean a sketch extrude
 * uses, and it makes the plane one face without moving the solid.
 */
function nudgeCoplanar(
  part: Part,
  origin: { x: number; y: number; z: number },
  normal: { x: number; y: number; z: number },
  seedGroup: Face[],
): Part | null {
  const sink = 0.02;
  let current = part;
  let group = seedGroup;
  for (let guard = 0; guard < 6; guard += 1) {
    if (group.length < 2) break;
    const host = group.reduce((best, face) => (face.area > best.area ? face : best));
    const face = group.find((item) => item !== host);
    if (!face) break;
    try {
      const center = face.center();
      const faceNormal = face.normalAt();
      const sunk = current.offsetFaces([face], -sink);
      const moved = [...sunk.faces()].find((item) => {
        if (!item.isPlanar) return false;
        const on = item.normalAt();
        if (faceNormal.x * on.x + faceNormal.y * on.y + faceNormal.z * on.z < 0.999) return false;
        const point = item.center();
        return (
          Math.hypot(
            point.x - (center.x - faceNormal.x * sink),
            point.y - (center.y - faceNormal.y * sink),
            point.z - (center.z - faceNormal.z * sink),
          ) < 0.05
        );
      });
      if (!moved) break;
      const restored = sunk.fuse(moved.extrude(sink));
      if (!Number.isFinite(restored.volume) || Math.abs(restored.volume - current.volume) > 1) break;
      if (facesOnPlane(restored, origin, normal) >= facesOnPlane(current, origin, normal)) break;
      if (!preservesStrictValidity(current, restored)) break;
      current = restored;
      const hostBox = host.bbox();
      const nextGroup = planeGroups(current, {
        min: [hostBox.min.x, hostBox.min.y, hostBox.min.z],
        max: [hostBox.max.x, hostBox.max.y, hostBox.max.z],
      }).find((g) => g.some((f) => onPlane(f, origin, normal)));
      if (!nextGroup) break;
      group = nextGroup;
    } catch {
      break;
    }
  }
  return current === part ? null : current;
}

/** Pieces of one cylinder, left where a pull, combine, or extrude split its seam, become one face. */
export function mergeCoaxialFaces(part: Part, focusBox?: MergeFocusBox): Part {
  let current = part;
  for (let guard = 0; guard < 8; guard += 1) {
    let changed = false;
    for (const group of splitCylinders(current, focusBox)) {
      const healed = mergeCoaxialCylinderGroup(current, group);
      if (healed) {
        current = healed;
        changed = true;
        break;
      }
    }
    if (!changed) return current;
  }
  return current;
}

function cylRadialSign(face: Face): number {
  try {
    const pt = face.interiorPoint();
    const n = face.normalAt(pt);
    const axis = face.axis;
    const dx = pt.x - axis.origin.x;
    const dy = pt.y - axis.origin.y;
    const dz = pt.z - axis.origin.z;
    const proj = dx * axis.direction.x + dy * axis.direction.y + dz * axis.direction.z;
    const rx = dx - proj * axis.direction.x;
    const ry = dy - proj * axis.direction.y;
    const rz = dz - proj * axis.direction.z;
    return rx * n.x + ry * n.y + rz * n.z >= 0 ? 1 : -1;
  } catch {
    return 1;
  }
}

function mergeCoCircularEdges(edgesList: Edge[], allowedVertices: { x: number; y: number; z: number }[]): Edge[] {
  const arr = [...edgesList];
  let mergedAny = true;
  while (mergedAny) {
    mergedAny = false;
    for (let i = 0; i < arr.length && !mergedAny; i += 1) {
      const a = arr[i];
      if (a.geomType !== 'circle') continue;
      for (let j = i + 1; j < arr.length && !mergedAny; j += 1) {
        const b = arr[j];
        if (b.geomType !== 'circle') continue;
        const va = a.vertices();
        const vb = b.vertices();
        const shared = va.find((v) =>
          vb.some((u) => u.distanceTo([v.x, v.y, v.z]) < 1e-4) &&
          allowedVertices.some((av) => Math.hypot(av.x - v.x, av.y - v.y, av.z - v.z) < 1e-3),
        );
        if (!shared) continue;
        const aAtStart = va[0].distanceTo([shared.x, shared.y, shared.z]) < 1e-4;
        const bAtStart = vb[0].distanceTo([shared.x, shared.y, shared.z]) < 1e-4;
        const p0 = aAtStart ? va[1] : va[0];
        const p2 = bAtStart ? vb[1] : vb[0];
        if (!p0 || !p2 || p0.distanceTo([p2.x, p2.y, p2.z]) < 1e-4) continue;
        const pMid = a.length >= b.length ? a.pointAt(0.5) : b.pointAt(0.5);
        try {
          const arc = ThreePointArc([p0.x, p0.y, p0.z], [pMid.x, pMid.y, pMid.z], [p2.x, p2.y, p2.z]);
          if (arc.distanceTo([shared.x, shared.y, shared.z]) < 1e-3) {
            arr.splice(j, 1);
            arr.splice(i, 1, arc);
            mergedAny = true;
          }
        } catch {
          // Keep original split arcs if ThreePointArc rejects degenerate points
        }
      }
    }
  }
  return arr;
}

function mergeCoaxialCylinderGroup(part: Part, group: Face[]): Part | null {
  if (group.length < 2) return null;
  try {
    const axis = group[0].axis;
    const radius = group[0].radius;
    if (!(radius > 1e-6)) return null;
    const axO = axis.origin;
    const axD = axis.direction;
    const dLen = Math.hypot(axD.x, axD.y, axD.z);
    if (dLen < 1e-9) return null;
    const dx = axD.x / dLen;
    const dy = axD.y / dLen;
    const dz = axD.z / dLen;

    const ref = Math.abs(dz) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    let ux = ref.y * dz - ref.z * dy;
    let uy = ref.z * dx - ref.x * dz;
    let uz = ref.x * dy - ref.y * dx;
    const ul = Math.hypot(ux, uy, uz);
    if (ul < 1e-9) return null;
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const vx = dy * uz - dz * uy;
    const vy = dz * ux - dx * uz;
    const vz = dx * uy - dy * ux;

    let minT = Infinity;
    let maxT = -Infinity;
    const isInGroup = (face: Face) => group.some((g) => g.equals(face));
    const outerEdges: Edge[] = [];
    const seenEdge = new Set<string>();
    const seamVertices: { x: number; y: number; z: number }[] = [];

    for (const f of group) {
      for (const e of f.edges()) {
        for (let s = 0; s <= 4; s += 1) {
          const pt = e.pointAt(s / 4);
          const t = (pt.x - axO.x) * dx + (pt.y - axO.y) * dy + (pt.z - axO.z) * dz;
          if (t < minT) minT = t;
          if (t > maxT) maxT = t;
        }
        const adj = [...e.faces()];
        const internalSeam = adj.length === 2 && isInGroup(adj[0]) && isInGroup(adj[1]);
        if (internalSeam) {
          for (const v of e.vertices()) {
            seamVertices.push({ x: v.x, y: v.y, z: v.z });
          }
          continue;
        }
        const mc = e.center();
        const key = `${Math.round(mc.x * 1e3)},${Math.round(mc.y * 1e3)},${Math.round(mc.z * 1e3)},${Math.round(e.length * 1e3)}`;
        if (!seenEdge.has(key)) {
          seenEdge.add(key);
          outerEdges.push(e);
        }
      }
    }
    if (!Number.isFinite(minT) || !Number.isFinite(maxT) || maxT - minT < 1e-4 || outerEdges.length === 0) {
      return null;
    }

    // Place the new cylinder seam strictly inside the missing angular gap so it does not split any exposed face.
    let bestGap = -1;
    let gapMid = 0;
    const tFracs = [0.15, 0.5, 0.85];
    for (let deg = 0; deg < 360; deg += 5) {
      const rad = (deg * Math.PI) / 180;
      const rx = (ux * Math.cos(rad) + vx * Math.sin(rad)) * radius;
      const ry = (uy * Math.cos(rad) + vy * Math.sin(rad)) * radius;
      const rz = (uz * Math.cos(rad) + vz * Math.sin(rad)) * radius;
      let minAngleDist = Infinity;
      for (const tf of tFracs) {
        const t = minT + (maxT - minT) * tf;
        const probe: [number, number, number] = [axO.x + dx * t + rx, axO.y + dy * t + ry, axO.z + dz * t + rz];
        for (const f of group) {
          const d = f.distanceTo(probe);
          if (d < minAngleDist) minAngleDist = d;
        }
      }
      if (minAngleDist > bestGap) {
        bestGap = minAngleDist;
        gapMid = rad;
      }
    }
    if (bestGap < 0.25) return null;

    // Only remove a shared seam vertex if every non-group face touching it is planar and can be rebuilt cleanly.
    const partFaces = [...part.faces()];
    const cleanableVertices = seamVertices.filter((sv) => {
      for (const pf of partFaces) {
        if (isInGroup(pf)) continue;
        const touches = pf.edges().some((e) =>
          e.vertices().some((v) => Math.hypot(v.x - sv.x, v.y - sv.y, v.z - sv.z) < 1e-4),
        );
        if (touches && !pf.isPlanar) return false;
      }
      return true;
    });

    const cleanOuter = mergeCoCircularEdges(outerEdges, cleanableVertices);
    const seamDir: [number, number, number] = [
      ux * Math.cos(gapMid) + vx * Math.sin(gapMid),
      uy * Math.cos(gapMid) + vy * Math.sin(gapMid),
      uz * Math.cos(gapMid) + vz * Math.sin(gapMid),
    ];
    const pad = 2;
    const len = maxT - minT + pad * 2;
    const planeStart = new Plane(
      [axO.x + dx * (minT - pad), axO.y + dy * (minT - pad), axO.z + dz * (minT - pad)],
      seamDir,
      [dx, dy, dz],
    );
    const freshCyl = Cylinder(radius, len, { align: null })
      .on(planeStart)
      .translate(dx * (len * 0.5), dy * (len * 0.5), dz * (len * 0.5));
    const freshFace = [...freshCyl.faces()].find((f) => f.geomType === 'cylinder');
    if (!freshFace) return null;

    let cylShell: Shell = freshFace.toShell();
    if (cylRadialSign(group[0]) < 0) cylShell = cylShell.flipped();
    const trimmedCyl = cylShell.trim(cleanOuter, group[0].interiorPoint());

    let sheet: Shell = trimmedCyl;
    for (const pf of partFaces) {
      if (isInGroup(pf)) continue;
      if (
        pf.isPlanar &&
        cleanableVertices.length > 0 &&
        pf.edges().some((e) =>
          e.geomType === 'circle' &&
          e.vertices().some((v) => cleanableVertices.some((sv) => Math.hypot(v.x - sv.x, v.y - sv.y, v.z - sv.z) < 1e-4)),
        )
      ) {
        const wires = [...pf.wires()];
        const loopSketches: Sketch[] = [];
        for (const w of wires) {
          const cleanEdges = mergeCoCircularEdges([...w.edges()], cleanableVertices);
          const sk = new Wire(cleanEdges).toSketch();
          loopSketches.push(sk);
        }
        if (loopSketches.length > 0) {
          loopSketches.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
          let planarSk = loopSketches[0];
          for (const holeSk of loopSketches.slice(1)) {
            planarSk = planarSk.cut(holeSk);
          }
          const fn = pf.normalAt();
          const sn = planarSk.faces()[0]?.normalAt();
          if (sn && fn.x * sn.x + fn.y * sn.y + fn.z * sn.z < 0) {
            planarSk = planarSk.flipped();
          }
          sheet = sheet.fuse(planarSk);
          continue;
        }
      }
      sheet = sheet.fuse(pf.toShell());
    }

    const beforePlanar = partFaces.filter((f) => f.isPlanar).length;
    const healed = sheet.heal();
    if (!('volume' in healed) || !Number.isFinite(healed.volume)) return null;
    if (healed.faces().length >= part.faces().length) return null;
    if ([...healed.faces()].filter((f) => f.isPlanar).length < beforePlanar) return null;
    if (Math.abs(healed.volume - part.volume) > 1) return null;
    if (!preservesStrictValidity(part, healed)) return null;

    const srcName = group.find((g) => g.name)?.name;
    if (srcName) {
      const keep = group[0].interiorPoint();
      const target = [...healed.faces()].find((f) => {
        if (f.geomType !== 'cylinder') return false;
        try {
          if (Math.abs(f.radius - radius) > 1e-3) return false;
          return f.distanceTo([keep.x, keep.y, keep.z]) < 1e-2;
        } catch {
          return false;
        }
      });
      if (target && !target.name) {
        return healed.named(srcName, { faces: [target] });
      }
    }
    return healed;
  } catch {
    return null;
  }
}

function splitCylinders(part: Part, focusBox?: MergeFocusBox): Face[][] {
  const items: {
    face: Face;
    radius: number;
    radialSign: number;
    axis: { origin: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } };
    bb: BoundBox;
  }[] = [];
  for (const face of part.faces()) {
    if (face.geomType !== 'cylinder') continue;
    const bb = face.bbox();
    if (!bboxOverlapsFocus(bb, focusBox, 1.0)) continue;
    try {
      const radius = face.radius;
      const axis = face.axis;
      if (radius > 1e-6) items.push({ face, radius, radialSign: cylRadialSign(face), axis, bb });
    } catch {
      // Ignore degenerate cylinder metadata
    }
  }
  if (items.length < 2) return [];
  const adj = sharedEdgeAdjacency(items.map((i) => i.face));
  const used = new Array<boolean>(items.length).fill(false);
  const groups: Face[][] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (used[i]) continue;
    const seed = items[i];
    const cluster: number[] = [i];
    used[i] = true;
    for (let j = i + 1; j < items.length; j += 1) {
      if (used[j]) continue;
      const other = items[j];
      if (other.radialSign !== seed.radialSign) continue;
      if (Math.abs(other.radius - seed.radius) > 1e-3) continue;
      const align = Math.abs(
        seed.axis.direction.x * other.axis.direction.x +
          seed.axis.direction.y * other.axis.direction.y +
          seed.axis.direction.z * other.axis.direction.z,
      );
      if (align < 0.999) continue;
      if (axisGap(seed.axis, other.axis) > 0.2) continue;
      used[j] = true;
      cluster.push(j);
    }
    if (cluster.length < 2) continue;
    for (const comp of connectedComponents(cluster, (a, b) => adj[a].has(b) && rawBoxesTouch(items[a].bb, items[b].bb, 0.5))) {
      if (comp.length > 1) groups.push(comp.map((idx) => items[idx].face));
    }
  }
  return groups;
}

function axisGap(
  a: { origin: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } },
  b: { origin: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } },
): number {
  const wx = b.origin.x - a.origin.x;
  const wy = b.origin.y - a.origin.y;
  const wz = b.origin.z - a.origin.z;
  const cx = wy * a.direction.z - wz * a.direction.y;
  const cy = wz * a.direction.x - wx * a.direction.z;
  const cz = wx * a.direction.y - wy * a.direction.x;
  return Math.hypot(cx, cy, cz);
}

function rawBoxesTouch(ab: BoundBox, bb: BoundBox, pad = 0.5): boolean {
  return (
    ab.min.x <= bb.max.x + pad &&
    bb.min.x <= ab.max.x + pad &&
    ab.min.y <= bb.max.y + pad &&
    bb.min.y <= ab.max.y + pad &&
    ab.min.z <= bb.max.z + pad &&
    bb.min.z <= ab.max.z + pad
  );
}

/** Build face-index adjacency sets for faces that share an edge. */
function sharedEdgeAdjacency(faces: Face[]): Set<number>[] {
  const adj = faces.map(() => new Set<number>());
  if (faces.length < 2) return adj;
  const boxes = faces.map((f) => f.bbox());
  for (let i = 0; i < faces.length; i += 1) {
    let neighbors: Face[] = [];
    try {
      neighbors = [...faces[i].neighbors()];
    } catch {
      neighbors = [];
    }
    if (neighbors.length === 0) continue;
    for (const nb of neighbors) {
      const nbBox = nb.bbox();
      for (let j = i + 1; j < faces.length; j += 1) {
        if (adj[i].has(j)) continue;
        if (!rawBoxesTouch(boxes[j], nbBox, 1e-4)) continue;
        if (faces[j].equals(nb)) {
          adj[i].add(j);
          adj[j].add(i);
        }
      }
    }
  }
  return adj;
}

function connectedComponents(indices: number[], linked: (a: number, b: number) => boolean): number[][] {
  const visited = new Set<number>();
  const components: number[][] = [];
  for (const start of indices) {
    if (visited.has(start)) continue;
    const comp: number[] = [];
    const stack = [start];
    visited.add(start);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      comp.push(cur);
      for (const candidate of indices) {
        if (visited.has(candidate)) continue;
        if (linked(cur, candidate)) {
          visited.add(candidate);
          stack.push(candidate);
        }
      }
    }
    components.push(comp);
  }
  return components;
}

function planeGroups(part: Part, focusBox?: MergeFocusBox, maxStepMm = PLANE_MM): Face[][] {
  const items: {
    face: Face;
    normal: { x: number; y: number; z: number };
    origin: { x: number; y: number; z: number };
    bb: BoundBox;
  }[] = [];
  for (const face of part.faces()) {
    if (!face.isPlanar) continue;
    const bb = face.bbox();
    if (!bboxOverlapsFocus(bb, focusBox, 1.0)) continue;
    items.push({
      face,
      normal: face.normalAt(),
      origin: face.center(),
      bb,
    });
  }
  if (items.length < 2) return [];
  const adj = sharedEdgeAdjacency(items.map((i) => i.face));
  const used = new Array<boolean>(items.length).fill(false);
  const groups: Face[][] = [];
  for (let i = 0; i < items.length; i += 1) {
    if (used[i]) continue;
    const seed = items[i];
    const cluster: number[] = [i];
    used[i] = true;
    for (let j = i + 1; j < items.length; j += 1) {
      if (used[j]) continue;
      const other = items[j];
      if (seed.normal.x * other.normal.x + seed.normal.y * other.normal.y + seed.normal.z * other.normal.z < 0.999) {
        continue;
      }
      const gap =
        (other.origin.x - seed.origin.x) * seed.normal.x +
        (other.origin.y - seed.origin.y) * seed.normal.y +
        (other.origin.z - seed.origin.z) * seed.normal.z;
      if (Math.abs(gap) > maxStepMm) continue;
      used[j] = true;
      cluster.push(j);
    }
    if (cluster.length < 2) continue;
    // Two coplanar faces can only merge if they share an edge or touch along a boundary.
    const comps = connectedComponents(cluster, (a, b) => adj[a].has(b) || rawBoxesTouch(items[a].bb, items[b].bb, 0.05));
    for (const comp of comps) {
      if (comp.length > 1) groups.push(comp.map((idx) => items[idx].face));
    }
  }
  return groups;
}

function restoreNames(before: Part, after: Part): Part {
  const named = [...before.faces()]
    .filter((face) => face.name)
    .map((face) => {
      const center = face.center();
      const normal = face.normalAt();
      return {
        name: face.name as string,
        area: face.area,
        center: [center.x, center.y, center.z] as [number, number, number],
        normal: [normal.x, normal.y, normal.z] as [number, number, number],
      };
    });
  if (named.length === 0) return after;
  const facesToName: Face[] = [];
  const namesToApply: string[] = [];
  const taken = new Set<string>();
  for (const face of [...after.faces()]) {
    const bb = face.bbox();
    const normal = face.normalAt();
    const hits = named.filter((old) => !taken.has(old.name) && liesOn(face, bb, normal, old));
    if (face.name && hits.length <= 1) {
      taken.add(face.name);
      for (const old of hits) taken.add(old.name);
      continue;
    }
    if (hits.length === 0) continue;
    hits.sort((a, b) => (Math.abs(b.area - a.area) > 1e-4 ? b.area - a.area : a.name.localeCompare(b.name)));
    for (const old of hits) taken.add(old.name);
    if (face.name === hits[0].name) continue;
    facesToName.push(face);
    namesToApply.push(hits[0].name);
  }
  return batchNameFacesOnPart(after, facesToName, namesToApply);
}

function liesOn(
  face: Face,
  bb: BoundBox,
  normal: { x: number; y: number; z: number },
  old: { center: [number, number, number]; normal: [number, number, number] },
): boolean {
  const align = normal.x * old.normal[0] + normal.y * old.normal[1] + normal.z * old.normal[2];
  if (align < 0.999) return false;
  const pad = 0.6;
  if (
    old.center[0] < bb.min.x - pad ||
    old.center[0] > bb.max.x + pad ||
    old.center[1] < bb.min.y - pad ||
    old.center[1] > bb.max.y + pad ||
    old.center[2] < bb.min.z - pad ||
    old.center[2] > bb.max.z + pad
  ) {
    return false;
  }
  try {
    const hit = face.closestPoint(old.center);
    return Math.hypot(hit.x - old.center[0], hit.y - old.center[1], hit.z - old.center[2]) <= 0.5;
  } catch {
    return false;
  }
}
