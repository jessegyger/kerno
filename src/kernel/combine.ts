import type { Face, Part } from '@classcad/smlibwasm';
import { MEET_PLANE_MM } from '../solid/meet';
import { mergeSmoothSplits } from './mergeCoplanar';

export type CombineOperation = 'join' | 'cut' | 'intersect';

const BRIDGE_PAD_MM = 5e-4;
const MIN_OVERLAP_VOL = 1e-9;

function fastPartBox(p: Part): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } {
  const anyP = p as unknown as {
    _looseBox?: () => { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
  };
  return typeof anyP._looseBox === 'function' ? anyP._looseBox() : p.bbox();
}

function isPartEmpty(p: Part): boolean {
  const faceCount = [...p.faces()].length;
  if (faceCount === 0) return true;
  const bb = fastPartBox(p);
  const spanVol =
    Math.max(0, bb.max.x - bb.min.x) *
    Math.max(0, bb.max.y - bb.min.y) *
    Math.max(0, bb.max.z - bb.min.z);
  if (spanVol < MIN_OVERLAP_VOL) return true;
  if (faceCount <= 6 || spanVol < 1e-3) {
    return p.volume < MIN_OVERLAP_VOL;
  }
  return false;
}

function boxesNear(
  a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
  b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
  pad: number,
): boolean {
  return (
    a.min.x <= b.max.x + pad &&
    b.min.x <= a.max.x + pad &&
    a.min.y <= b.max.y + pad &&
    b.min.y <= a.max.y + pad &&
    a.min.z <= b.max.z + pad &&
    b.min.z <= a.max.z + pad
  );
}

/**
 * Build thin volumetric bridge slabs across opposing coplanar faces whose gap
 * is within `MEET_PLANE_MM` (e.g. from Move snapping/rounding).
 */
function bridgeTouchingFaces(
  smlib: typeof import('@classcad/smlibwasm'),
  a: Part,
  b: Part,
): Part | null {
  if (!boxesNear(a.bbox(), b.bbox(), MEET_PLANE_MM + 0.05)) return null;
  const facesA = [...a.faces()].filter((f: Face) => f.isPlanar && f.area > 1e-6);
  const facesB = [...b.faces()].filter((f: Face) => f.isPlanar && f.area > 1e-6);
  const bridges: Part[] = [];

  for (const fa of facesA) {
    const na = fa.normalAt();
    const ca = fa.center();
    const ba = fa.bbox();
    for (const fb of facesB) {
      if (!boxesNear(ba, fb.bbox(), MEET_PLANE_MM + 0.01)) continue;
      const nb = fb.normalAt();
      if (na.x * nb.x + na.y * nb.y + na.z * nb.z > -0.999) continue;
      const cb = fb.center();
      const gap = (cb.x - ca.x) * na.x + (cb.y - ca.y) * na.y + (cb.z - ca.z) * na.z;
      if (gap < -1e-4 || gap > MEET_PLANE_MM) continue;
      try {
        const depth = Math.max(gap, 0) + 2 * BRIDGE_PAD_MM;
        const slabA = smlib
          .extrude(fa, depth, { direction: [na.x, na.y, na.z] })
          .translate(-na.x * BRIDGE_PAD_MM, -na.y * BRIDGE_PAD_MM, -na.z * BRIDGE_PAD_MM);
        const slabB = smlib
          .extrude(fb, depth, { direction: [nb.x, nb.y, nb.z] })
          .translate(-nb.x * BRIDGE_PAD_MM, -nb.y * BRIDGE_PAD_MM, -nb.z * BRIDGE_PAD_MM);
        const bridge = slabA.intersect(slabB);
        if ([...bridge.faces()].length > 0 && bridge.volume > MIN_OVERLAP_VOL) {
          bridges.push(bridge);
        }
      } catch {
        // Ignore pairs that cannot form an overlap bridge.
      }
    }
  }

  if (bridges.length === 0) return null;

  let merged = a;
  for (const bridge of bridges) {
    merged = merged.fuse(bridge);
  }
  merged = merged.fuse(b);
  if ([...merged.solids()].length !== 1) return null;
  try {
    if (!merged.isValid()) return null;
  } catch {
    // Some valid multi-shell healed results may still report solids === 1
  }
  return mergeSmoothSplits(merged);
}

/**
 * Fuse two solids, supporting intersecting bodies, flush zero-penetration
 * touching faces, and snapped hairline-gap touching faces.
 */
export function fuseTouchingParts(
  smlib: typeof import('@classcad/smlibwasm'),
  a: Part,
  b: Part,
): { part: Part; connected: boolean } {
  let directError: unknown = null;
  try {
    const direct = a.fuse(b);
    let directUsable = false;
    try {
      directUsable = [...direct.solids()].length === 1 && direct.isValid() && direct.volume > 1e-6;
    } catch {
      directUsable = false;
    }
    if (directUsable) {
      return { part: mergeSmoothSplits(direct), connected: true };
    }
    const bridged = bridgeTouchingFaces(smlib, a, b);
    if (bridged) return { part: bridged, connected: true };
    return { part: direct, connected: false };
  } catch (err) {
    directError = err;
  }

  const bridged = bridgeTouchingFaces(smlib, a, b);
  if (bridged) return { part: bridged, connected: true };
  throw directError;
}

export function joinPartsGroup(
  smlib: typeof import('@classcad/smlibwasm'),
  targets: { id: string; part: Part }[],
  tools: { id: string; part: Part }[],
): {
  survivingTargets: { id: string; part: Part }[];
} {
  if (targets.length === 0) throw new Error('Combine needs at least one target body.');
  if (tools.length === 0) throw new Error('Combine needs at least one tool body.');

  type Item = { kind: 'target' | 'tool'; id: string; part: Part; absorbedTargets: string[] };
  const pool: Item[] = [
    ...targets.map((t) => ({ kind: 'target' as const, id: t.id, part: t.part, absorbedTargets: [] as string[] })),
    ...tools.map((t) => ({ kind: 'tool' as const, id: t.id, part: t.part, absorbedTargets: [] as string[] })),
  ];

  const remainingTools = new Set(tools.map((_, i) => targets.length + i));
  const targetClusters: Item[] = [];
  const consumed = new Set<number>();

  for (let ti = 0; ti < targets.length; ti++) {
    if (consumed.has(ti)) continue;
    consumed.add(ti);
    const cluster: Item = { ...pool[ti], absorbedTargets: [] };
    let progress = true;
    while (progress) {
      progress = false;
      for (let j = 0; j < pool.length; j++) {
        if (consumed.has(j)) continue;
        const candidate = pool[j];
        try {
          const res = fuseTouchingParts(smlib, cluster.part, candidate.part);
          if (res.connected) {
            cluster.part = res.part;
            consumed.add(j);
            if (candidate.kind === 'tool') remainingTools.delete(j);
            else cluster.absorbedTargets.push(candidate.id);
            progress = true;
          }
        } catch (err) {
          // Only rethrow if no other candidate can connect and this was a real geometric error
          // Keep trying other candidates first in case an intermediate bridge connects later;
          // if nothing connects and a pair threw (e.g. edge-only tangent touch), surface that error.
          if (pool.length === 2) throw err;
          // Store last error? Let's test if direct touch threw at the end if still unconsumed.
          void err;
        }
      }
    }
    targetClusters.push(cluster);
  }

  if (remainingTools.size > 0) {
    // If a 3+ body set had a non-manifold edge-only contact error, try once more to surface the kernel error.
    for (const toolIdx of remainingTools) {
      for (const cluster of targetClusters) {
        if (boxesNear(cluster.part.bbox(), pool[toolIdx].part.bbox(), MEET_PLANE_MM + 0.05)) {
          fuseTouchingParts(smlib, cluster.part, pool[toolIdx].part);
        }
      }
    }
    throw new Error('Selected bodies do not touch or intersect; move them together before joining.');
  }

  return {
    survivingTargets: targetClusters.map((c) => ({ id: c.id, part: c.part })),
  };
}

/**
 * When `current.cut(tool)` fails due to coplanar/tangent faces on a portion of `tool`
 * that extends outside `current`'s bounding box (e.g., a mating enclosure half with
 * alignment pins protruding across a shared parting plane), clip `tool` to a box that
 * tightly encloses `current` on those extended axes (`A \ B === A \ (B ∩ clipBox)`
 * whenever `A ⊆ clipBox`) and cut each resulting piece sequentially.
 */
function cutWithClippedTool(
  smlib: typeof import('@classcad/smlibwasm'),
  current: Part,
  tool: Part,
): Part | null {
  const pbb = current.bbox();
  const tbb = tool.bbox();
  const extMinX = tbb.min.x < pbb.min.x - 1e-3;
  const extMaxX = tbb.max.x > pbb.max.x + 1e-3;
  const extMinY = tbb.min.y < pbb.min.y - 1e-3;
  const extMaxY = tbb.max.y > pbb.max.y + 1e-3;
  const extMinZ = tbb.min.z < pbb.min.z - 1e-3;
  const extMaxZ = tbb.max.z > pbb.max.z + 1e-3;
  if (!extMinX && !extMaxX && !extMinY && !extMaxY && !extMinZ && !extMaxZ) return null;

  const tryClip = (inset: number): Part | null => {
    const pad = 1.0;
    const minX = extMinX ? pbb.min.x + inset : tbb.min.x - pad;
    const maxX = extMaxX ? pbb.max.x - inset : tbb.max.x + pad;
    const minY = extMinY ? pbb.min.y + inset : tbb.min.y - pad;
    const maxY = extMaxY ? pbb.max.y - inset : tbb.max.y + pad;
    const minZ = extMinZ ? pbb.min.z + inset : tbb.min.z - pad;
    const maxZ = extMaxZ ? pbb.max.z - inset : tbb.max.z + pad;
    if (!(maxX > minX + 1e-5 && maxY > minY + 1e-5 && maxZ > minZ + 1e-5)) return null;
    const clipBox = smlib
      .Box(maxX - minX, maxY - minY, maxZ - minZ)
      .translate((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
    const clipped = tool.intersect(clipBox);
    const pieces = [...clipped.solids()];
    if (pieces.length === 0) return current;
    let result = current;
    for (let piece of pieces) {
      if (!boxesNear(result.bbox(), piece.bbox(), 1e-4)) continue;
      if (inset > 0) {
        // Extend any planar cap created at an inset clip plane past the target bbox so no thin skin remains.
        const extend = inset + 0.05;
        const planes: { active: boolean; axis: 'x' | 'y' | 'z'; sign: 1 | -1; val: number }[] = [
          { active: extMinX, axis: 'x', sign: -1, val: minX },
          { active: extMaxX, axis: 'x', sign: 1, val: maxX },
          { active: extMinY, axis: 'y', sign: -1, val: minY },
          { active: extMaxY, axis: 'y', sign: 1, val: maxY },
          { active: extMinZ, axis: 'z', sign: -1, val: minZ },
          { active: extMaxZ, axis: 'z', sign: 1, val: maxZ },
        ];
        for (const pl of planes) {
          if (!pl.active) continue;
          const cap = [...piece.faces()].find((f) => {
            if (!f.isPlanar) return false;
            const n = f.normalAt();
            const c = f.center();
            return n[pl.axis] * pl.sign > 0.99 && Math.abs(c[pl.axis] - pl.val) < 0.005;
          });
          if (cap) {
            try {
              piece = piece.fuse(cap.extrude(extend));
            } catch {
              // Keep unextended piece if fuse fails
            }
          }
        }
      }
      const next = result.cut(piece);
      if ([...next.faces()].length === 0 || next.volume < MIN_OVERLAP_VOL) {
        return next;
      }
      result = next;
    }
    return result;
  };

  for (const inset of [0, 0.01]) {
    try {
      const candidate = tryClip(inset);
      if (candidate) return candidate;
    } catch {
      // Try next inset
    }
  }
  return null;
}

export function cutParts(
  targets: { id: string; part: Part }[],
  tools: Part[],
  smlib?: typeof import('@classcad/smlibwasm'),
): { survivingTargets: { id: string; part: Part }[] } {
  const survivingTargets: { id: string; part: Part }[] = [];
  for (const target of targets) {
    let current = target.part;
    let empty = false;
    for (const tool of tools) {
      if (!boxesNear(current.bbox(), tool.bbox(), 1e-4)) continue;
      let res: Part;
      try {
        res = current.cut(tool);
      } catch (err) {
        let fallback: Part | null = null;
        if (smlib) {
          try {
            fallback = cutWithClippedTool(smlib, current, tool);
          } catch {
            fallback = null;
          }
        }
        if (!fallback) throw err;
        res = fallback;
      }
      if ([...res.faces()].length === 0 || res.volume < MIN_OVERLAP_VOL) {
        empty = true;
        break;
      }
      current = res;
    }
    if (!empty) {
      survivingTargets.push({ id: target.id, part: current });
    }
  }
  return { survivingTargets };
}

function cutWithTranslateOffsets(
  baseCut: Part,
  tool: Part,
  clearance: number,
): Part {
  const d = clearance;
  // 4 XY diagonal shifts cover +/-X, +/-Y, and 90-degree corners with zero corner nibs;
  // +/-Z shifts cover top/bottom faces.
  const offsets: [number, number, number][] = [
    [d, d, 0],
    [-d, d, 0],
    [d, -d, 0],
    [-d, -d, 0],
    [0, 0, -d],
    [0, 0, d],
  ];
  let current = baseCut;
  for (const [dx, dy, dz] of offsets) {
    const shifted = tool.translate(dx, dy, dz);
    if (!boxesNear(current.bbox(), shifted.bbox(), 1e-4)) continue;
    try {
      const next = current.cut(shifted);
      if ([...next.faces()].length > 0 && next.volume >= MIN_OVERLAP_VOL) {
        current = next;
      }
    } catch {
      // Ignore individual shift if grazing/coplanar
    }
  }
  return current;
}
function tryWholeSolidOffset(part: Part, clearance: number): Part | null {
  // Always use sharp corners so clearance never silently adds unwanted fillets at 90-degree corners.
  try {
    const offset = part.offset(clearance, { corners: 'sharp' });
    if (Number.isFinite(offset.volume) && [...offset.faces()].length > 0) {
      return offset;
    }
  } catch {
    // Fall through to face-level offset strategies
  }
  return null;
}

function cutWithPerFaceSlabs(
  smlib: typeof import('@classcad/smlibwasm'),
  baseCut: Part,
  faces: Face[],
  clearance: number,
): { part: Part; applied: number } {
  let current = baseCut;
  let applied = 0;
  const pad = 0.01;
  for (const face of faces) {
    if (face.area < 1e-6) continue;
    try {
      let slab: Part | null = null;
      if (face.isPlanar) {
        const n = face.normalAt();
        slab = smlib
          .extrude(face, clearance + pad, { direction: [n.x, n.y, n.z] })
          .translate(-n.x * pad, -n.y * pad, -n.z * pad);
      } else {
        slab = face.toShell().thicken(clearance * 2, { both: true });
      }
      if (!slab || [...slab.faces()].length === 0) continue;
      const beforeLumps = [...current.solids()].length;
      const next = current.cut(slab);
      if ([...next.faces()].length > 0 && [...next.solids()].length <= beforeLumps) {
        current = next;
        applied++;
      }
    } catch {
      // Skip individual sliver/degenerate face that cannot thicken
    }
  }
  return { part: current, applied };
}

type BoxLike = {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
};

interface CachedFaceInfo {
  face: Face;
  bbox: BoxLike;
  isPlanar: boolean;
  center: { x: number; y: number; z: number } | null;
  normal: { x: number; y: number; z: number } | null;
}

function cacheFaces(part: Part): CachedFaceInfo[] {
  return [...part.faces()].map((face) => {
    const bbox = face.bbox();
    const isPlanar = face.isPlanar;
    let center: { x: number; y: number; z: number } | null = null;
    let normal: { x: number; y: number; z: number } | null = null;
    try {
      const c = face.center();
      const n = face.normalAt(c);
      center = { x: c.x, y: c.y, z: c.z };
      normal = { x: n.x, y: n.y, z: n.z };
    } catch {
      // Degenerate/singular face
    }
    return { face, bbox, isPlanar, center, normal };
  });
}

function boxContainedIn(inner: BoxLike, outer: BoxLike, pad: number): boolean {
  return (
    inner.min.x >= outer.min.x - pad &&
    inner.max.x <= outer.max.x + pad &&
    inner.min.y >= outer.min.y - pad &&
    inner.max.y <= outer.max.y + pad &&
    inner.min.z >= outer.min.z - pad &&
    inner.max.z <= outer.max.z + pad
  );
}

/**
 * Find tool faces that actually contact or penetrate `target` (within `clearance`),
 * excluding internal cavities/slots on the tool that merely sit inside `target`'s
 * outer bounding box or touch a target face perpendicularly along an edge.
 */
function findContactToolFaces(
  target: Part,
  targetFaces: CachedFaceInfo[],
  toolFaces: CachedFaceInfo[],
  targetBox: BoxLike,
  clearance: number,
  pad: number,
): Face[] {
  const result: Face[] = [];
  for (const tf of toolFaces) {
    if (!boxesNear(tf.bbox, targetBox, pad)) continue;

    // 1. Direct interior/pushed-point containment check
    if (tf.center && tf.normal) {
      const { x, y, z } = tf.center;
      const { x: nx, y: ny, z: nz } = tf.normal;
      const probe = [x + nx * clearance * 0.5, y + ny * clearance * 0.5, z + nz * clearance * 0.5] as [
        number,
        number,
        number,
      ];
      try {
        if (target.contains(probe, 1e-4)) {
          result.push(tf.face);
          continue;
        }
      } catch {
        // Fall through to face-to-face proximity check
      }
    }

    // 2. Face-to-face opposing / curved proximity check (handles tall faces whose center
    //    sticks out above the target, e.g. a tall insert sitting in a shallow pocket)
    let matched = false;
    for (const sf of targetFaces) {
      if (!boxesNear(tf.bbox, sf.bbox, pad)) continue;
      if (tf.isPlanar && sf.isPlanar && tf.center && tf.normal && sf.center && sf.normal) {
        const dot =
          tf.normal.x * sf.normal.x + tf.normal.y * sf.normal.y + tf.normal.z * sf.normal.z;
        if (dot > -0.5) continue;
        const planeDist = Math.abs(
          (tf.center.x - sf.center.x) * sf.normal.x +
            (tf.center.y - sf.center.y) * sf.normal.y +
            (tf.center.z - sf.center.z) * sf.normal.z,
        );
        if (planeDist <= pad) {
          matched = true;
          break;
        }
        continue;
      }
      if (!tf.isPlanar && sf.isPlanar && tf.normal && sf.normal) {
        // Skip vertical cylindrical faces touching a horizontal plane only along an end rim
        const dot = Math.abs(
          tf.normal.x * sf.normal.x + tf.normal.y * sf.normal.y + tf.normal.z * sf.normal.z,
        );
        if (dot < 0.15) continue;
      }
      try {
        if (tf.face.distanceTo(sf.face) <= pad) {
          matched = true;
          break;
        }
      } catch {
        // Ignore distance errors on degenerate faces
      }
    }
    if (matched) result.push(tf.face);
  }
  return result;
}

/**
 * Detect pre-existing target faces on `baseCut` that are flush-contacting with an opposing
 * face of `tool` and bounded within `toolBox` (so large exterior faces like a tabletop are
 * never accidentally offset).
 */
function isFlushPocketFace(
  face: Face,
  toolFaces: CachedFaceInfo[],
  toolBox: BoxLike,
  pad: number,
): boolean {
  const fb = face.bbox();
  if (!boxContainedIn(fb, toolBox, pad)) return false;
  if (face.isPlanar) {
    let fc: { x: number; y: number; z: number };
    let fn: { x: number; y: number; z: number };
    try {
      const c = face.center();
      const n = face.normalAt(c);
      fc = { x: c.x, y: c.y, z: c.z };
      fn = { x: n.x, y: n.y, z: n.z };
    } catch {
      return false;
    }
    for (const tf of toolFaces) {
      if (!tf.isPlanar || !tf.center || !tf.normal) continue;
      if (!boxesNear(fb, tf.bbox, pad)) continue;
      const dot = fn.x * tf.normal.x + fn.y * tf.normal.y + fn.z * tf.normal.z;
      if (dot > -0.99) continue;
      const dist = Math.abs(
        (fc.x - tf.center.x) * tf.normal.x +
          (fc.y - tf.center.y) * tf.normal.y +
          (fc.z - tf.center.z) * tf.normal.z,
      );
      if (dist < 1e-2) return true;
    }
    return false;
  }
  for (const tf of toolFaces) {
    if (tf.isPlanar) continue;
    if (!boxesNear(fb, tf.bbox, pad)) continue;
    try {
      if (face.distanceTo(tf.face) < 1e-2) return true;
    } catch {
      // Ignore
    }
  }
  return false;
}

function toolTranslationSignature(
  part: Part,
): { sig: string; origin: [number, number, number] } | null {
  try {
    const bb = part.bbox();
    const ox = bb.min.x;
    const oy = bb.min.y;
    const oz = bb.min.z;
    const faces = [...part.faces()];
    const rows: string[] = [];
    for (const f of faces) {
      const c = f.center();
      const n = f.normalAt(c);
      rows.push(
        `${f.geomType}|${Math.round((c.x - ox) * 1000)},${Math.round((c.y - oy) * 1000)},${Math.round((c.z - oz) * 1000)}|${Math.round(n.x * 1000)},${Math.round(n.y * 1000)},${Math.round(n.z * 1000)}|${Math.round(f.area * 100)}`,
      );
    }
    rows.sort();
    const spanKey = `${faces.length}|${Math.round((bb.max.x - ox) * 1000)},${Math.round((bb.max.y - oy) * 1000)},${Math.round((bb.max.z - oz) * 1000)}`;
    return { sig: `${spanKey}::${rows.join(';')}`, origin: [ox, oy, oz] };
  } catch {
    return null;
  }
}

export function cutPartsWithClearance(
  smlib: typeof import('@classcad/smlibwasm'),
  targets: { id: string; part: Part }[],
  tools: {
    id: string;
    part: Part;
    clearance: number;
    clearanceFaceNames?: string[];
  }[],
): { id: string; part: Part }[] {
  const survivingTargets: { id: string; part: Part }[] = [];
  // Cache whole-solid sharp offset results across congruent translated tools (e.g. patterned
  // inserts/cups) so N identical tools only pay for `Part.offset` once instead of N times.
  const wholeOffsetCache = new Map<
    string,
    { origin: [number, number, number]; offsetPart: Part | null }
  >();
  const useCongruenceCache = tools.length > 1;

  for (const target of targets) {
    let current = target.part;
    let empty = false;

    for (const tool of tools) {
      const clearance = tool.clearance;
      const pad = Math.abs(clearance) + 0.1;
      const targetBox = current.bbox();
      const toolBox = fastPartBox(tool.part);
      if (!boxesNear(targetBox, toolBox, pad)) continue;

      if (Math.abs(clearance) <= 1e-6) {
        const res = current.cut(tool.part);
        if (isPartEmpty(res)) {
          empty = true;
          break;
        }
        current = res;
        continue;
      }

      if (tool.clearanceFaceNames) {
        const picked = [...tool.part.faces()].filter(
          (f) => f.name !== null && tool.clearanceFaceNames!.includes(f.name),
        );
        if (picked.length === 0) {
          const res = current.cut(tool.part);
          if (isPartEmpty(res)) {
            empty = true;
            break;
          }
          current = res;
          continue;
        }
        try {
          const offsetTool = tool.part.offsetFaces(picked, clearance);
          if ([...offsetTool.faces()].length > 0 && offsetTool.isValid()) {
            const res = current.cut(offsetTool);
            if (isPartEmpty(res)) {
              empty = true;
              break;
            }
            current = res;
            continue;
          }
        } catch {
          // Fall back to cutting with nominal tool + per-face clearance slabs
        }
        const baseCut = current.cut(tool.part);
        if (isPartEmpty(baseCut)) {
          empty = true;
          break;
        }
        const slabbed = cutWithPerFaceSlabs(smlib, baseCut, picked, clearance);
        if (slabbed.applied === 0) {
          throw new Error(
            `Could not apply ${clearance} mm cut clearance to picked faces on tool body '${tool.id}'.`,
          );
        }
        current = slabbed.part;
        continue;
      }

      // All-faces clearance:
      // 1. Whole-solid sharp offset (reusing translated result for congruent patterned tools)
      let whole: Part | null = null;
      const toolSig = useCongruenceCache ? toolTranslationSignature(tool.part) : null;
      const cacheKey = toolSig ? `${Math.round(clearance * 1e6)}|${toolSig.sig}` : null;
      const cachedWhole = cacheKey ? wholeOffsetCache.get(cacheKey) : undefined;
      if (cachedWhole !== undefined && toolSig) {
        if (cachedWhole.offsetPart) {
          const dx = toolSig.origin[0] - cachedWhole.origin[0];
          const dy = toolSig.origin[1] - cachedWhole.origin[1];
          const dz = toolSig.origin[2] - cachedWhole.origin[2];
          whole =
            Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9 && Math.abs(dz) < 1e-9
              ? cachedWhole.offsetPart
              : cachedWhole.offsetPart.translate(dx, dy, dz);
        }
      } else {
        whole = tryWholeSolidOffset(tool.part, clearance);
        if (cacheKey && toolSig) {
          wholeOffsetCache.set(cacheKey, { origin: toolSig.origin, offsetPart: whole });
        }
      }
      if (whole) {
        const res = current.cut(whole);
        if (isPartEmpty(res)) {
          empty = true;
          break;
        }
        current = res;
        continue;
      }

      // 2a. Offset only tool faces whose bbox overlaps the target body
      const overlapFaces = [...tool.part.faces()].filter((f) =>
        boxesNear(f.bbox(), targetBox, pad),
      );
      if (overlapFaces.length > 0) {
        try {
          const partial = tool.part.offsetFaces(overlapFaces, clearance);
          if ([...partial.faces()].length > 0 && partial.isValid()) {
            const res = current.cut(partial);
            if (isPartEmpty(res)) {
              empty = true;
              break;
            }
            current = res;
            continue;
          }
        } catch {
          // Fall through to contact-only tool faces
        }
      }

      // 2b. Offset only tool faces that actually contact/penetrate the target body
      //     (excludes internal tool cavities/slots whose bbox happens to sit inside targetBox)
      const targetFaceInfos = cacheFaces(current);
      const toolFaceInfos = cacheFaces(tool.part);
      const contactToolFaces = findContactToolFaces(
        current,
        targetFaceInfos,
        toolFaceInfos,
        targetBox,
        clearance,
        pad,
      );
      if (contactToolFaces.length > 0 && contactToolFaces.length < overlapFaces.length) {
        try {
          const partial = tool.part.offsetFaces(contactToolFaces, clearance);
          if ([...partial.faces()].length > 0 && partial.isValid()) {
            const res = current.cut(partial);
            if (isPartEmpty(res)) {
              empty = true;
              break;
            }
            current = res;
            continue;
          }
        } catch {
          // Fall through to pocket-side offset / per-face slabs
        }
      }

      // 3. Cut with nominal tool, then offset newly created AND flush-contacting pocket faces
      //    on the target by -clearance
      const beforeFaceNames = new Set(
        [...current.faces()].map((f) => f.name).filter((n): n is string => n !== null),
      );
      const beforePlanes = [...current.faces()]
        .filter((f) => f.isPlanar)
        .map((f) => ({ c: f.center(), n: f.normalAt() }));
      const baseCut = current.cut(tool.part);
      if (isPartEmpty(baseCut)) {
        empty = true;
        break;
      }
      const pocketFaces = [...baseCut.faces()].filter((f) => {
        if (!boxesNear(f.bbox(), toolBox, 0.05)) return false;
        if (isFlushPocketFace(f, toolFaceInfos, toolBox, pad)) return true;
        if (f.name !== null && beforeFaceNames.has(f.name)) return false;
        if (f.isPlanar) {
          const fc = f.center();
          const fn = f.normalAt();
          const onOriginalPlane = beforePlanes.some((bp) => {
            const dot = bp.n.x * fn.x + bp.n.y * fn.y + bp.n.z * fn.z;
            if (dot < 0.999) return false;
            const dist = Math.abs(
              (fc.x - bp.c.x) * bp.n.x + (fc.y - bp.c.y) * bp.n.y + (fc.z - bp.c.z) * bp.n.z,
            );
            return dist < 1e-3;
          });
          if (onOriginalPlane) return false;
        }
        return true;
      });
      if (pocketFaces.length > 0) {
        const pocketAttempts = [
          pocketFaces,
          pocketFaces.filter((f) => f.isPlanar),
        ];
        let pocketOk = false;
        for (const candidateFaces of pocketAttempts) {
          if (candidateFaces.length === 0) continue;
          try {
            const expandedPocket = baseCut.offsetFaces(candidateFaces, -clearance);
            if (
              Number.isFinite(expandedPocket.volume) &&
              [...expandedPocket.faces()].length > 0
            ) {
              current = expandedPocket;
              pocketOk = true;
              break;
            }
          } catch {
            // Try next pocket face subset
          }
        }
        if (pocketOk) continue;
      }

      // 4. Corner-safe rigid-translate cuts (+/-d in X/Y diagonals and +/-d in Z)
      current = cutWithTranslateOffsets(baseCut, tool.part, clearance);
    }

    if (!empty) {
      survivingTargets.push({ id: target.id, part: current });
    }
  }

  return survivingTargets;
}

export function intersectParts(
  targets: { id: string; part: Part }[],
  tools: Part[],
): { survivingTargets: { id: string; part: Part }[] } {
  const survivingTargets: { id: string; part: Part }[] = [];
  for (const target of targets) {
    let current = target.part;
    let empty = false;
    for (const tool of tools) {
      if (!boxesNear(current.bbox(), tool.bbox(), 1e-4)) {
        empty = true;
        break;
      }
      const res = current.intersect(tool);
      if ([...res.faces()].length === 0 || res.volume < MIN_OVERLAP_VOL) {
        empty = true;
        break;
      }
      current = res;
    }
    if (!empty) {
      survivingTargets.push({ id: target.id, part: current });
    }
  }
  if (survivingTargets.length === 0) {
    throw new Error('Selected bodies do not intersect (empty intersection).');
  }
  return { survivingTargets };
}
