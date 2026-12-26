import { Cylinder, Plane, ThreePointArc, Wire, type BoundBox, type Edge, type Face, type Part, type Shell, type Sketch } from '@classcad/smlibwasm';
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
            break;
          }
          const nudged = nudgeCoplanar(current, origin, normal, group);
          if (nudged) {
            current = nudged;
            changed = true;
            break;
          }
          tried.add(key);
          continue;
        }
        const tools = others.map((face) => ({ gap: gapOf(face), tool: face.extrude(-gapOf(face)) }));
        for (const item of tools) {
          const next = item.gap > 0 ? current.cut(item.tool) : current.fuse(item.tool);
          const allowance = Math.abs(item.gap) * others.reduce((sum, face) => sum + face.area, 0) + 1;
          // The plane can become one face while a side wall splits, so the solid's face count stays put.
          // That join is the one to keep: hover and selection follow the faces on the plane.
          if (
            Number.isFinite(next.volume) &&
            Math.abs(next.volume - current.volume) <= allowance &&
            (next.faces().length < current.faces().length || facesOnPlane(next, origin, normal) < before) &&
            preservesStrictValidity(current, next)
          ) {
            current = next;
            changed = true;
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
        const distance = Math.max(bestGap, 1e-4);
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

    const namedGroup = group
      .filter((g) => Boolean(g.name))
      .sort((a, b) => b.area - a.area || (a.name as string).localeCompare(b.name as string));
    const srcName = namedGroup[0]?.name;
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
  const unnamedAfter: {
    face: Face;
    bb: BoundBox;
    normal: { x: number; y: number; z: number };
    area: number;
    center: [number, number, number];
  }[] = [];

  // Pass 1: reserve names of faces that already survived with a name so raw SMLib
  // iteration order cannot let an unnamed face claim a name before a surviving face.
  for (const face of [...after.faces()]) {
    const bb = face.bbox();
    const normal = face.normalAt();
    if (face.name) {
      taken.add(face.name);
      for (const old of named) {
        if (!taken.has(old.name) && liesOn(face, bb, normal, old)) {
          taken.add(old.name);
        }
      }
      continue;
    }
    const c = face.center();
    unnamedAfter.push({ face, bb, normal, area: face.area, center: [c.x, c.y, c.z] });
  }

  // Pass 2: assign remaining unnamed faces in deterministic geometric order.
  unnamedAfter.sort(
    (a, b) =>
      b.area - a.area ||
      a.center[0] - b.center[0] ||
      a.center[1] - b.center[1] ||
      a.center[2] - b.center[2],
  );
  for (const item of unnamedAfter) {
    const hits = named.filter((old) => !taken.has(old.name) && liesOn(item.face, item.bb, item.normal, old));
    if (hits.length === 0) continue;
    hits.sort((a, b) => b.area - a.area || a.name.localeCompare(b.name));
    for (const old of hits) taken.add(old.name);
    facesToName.push(item.face);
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
