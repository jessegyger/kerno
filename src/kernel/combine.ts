import type { Face, Part } from '@classcad/smlibwasm';
import { MEET_PLANE_MM } from '../solid/meet';
import { batchNameFacesOnPart, mergeFocusBoxes, mergeSmoothSplits, type MergeFocusBox } from './mergeCoplanar';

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

function partFocusBox(p: Part): MergeFocusBox {
  const bb = fastPartBox(p);
  return {
    min: [bb.min.x, bb.min.y, bb.min.z],
    max: [bb.max.x, bb.max.y, bb.max.z],
  };
}

function addToFocusBox(acc: MergeFocusBox | undefined, box: MergeFocusBox): MergeFocusBox {
  return acc ? mergeFocusBoxes(acc, box) : box;
}

/**
 * Build thin volumetric bridge slabs across opposing coplanar faces whose gap
 * is within `MEET_PLANE_MM` (e.g. from Move snapping/rounding).
 */
function bridgeTouchingFaces(
  smlib: typeof import('@classcad/smlibwasm'),
  a: Part,
  b: Part,
  skipMerge = false,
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
  return skipMerge ? merged : mergeSmoothSplits(merged, partFocusBox(b));
}

/**
 * When SMLib `a.fuse(b)` merges two coplanar named faces (one from `a`, one from `b`),
 * SMLib can pick either face's name depending on internal C++ face-table/heap order.
 * Canonicalize any such merged coplanar face deterministically by (larger area, then
 * lexicographic name) so warm-cached and cold rebuilds always produce identical NameTables.
 */
function canonicalizeFusedCoplanarNames(a: Part, b: Part, merged: Part): Part {
  const boxA = fastPartBox(a);
  const boxB = fastPartBox(b);
  if (!boxesNear(boxA, boxB, 1e-2)) return merged;

  type PlaneFaceInfo = {
    name: string;
    area: number;
    nx: number;
    ny: number;
    nz: number;
    d: number;
    bb: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
  };
  const collectPlanar = (part: Part, otherBox: typeof boxA): PlaneFaceInfo[] => {
    const out: PlaneFaceInfo[] = [];
    for (const f of [...part.faces()]) {
      if (!f.name || !f.isPlanar) continue;
      const bb = f.bbox();
      if (!boxesNear(bb, otherBox, 1e-2)) continue;
      const n = f.normalAt();
      const c = f.center();
      out.push({
        name: f.name,
        area: f.area,
        nx: n.x,
        ny: n.y,
        nz: n.z,
        d: n.x * c.x + n.y * c.y + n.z * c.z,
        bb,
      });
    }
    return out;
  };

  const planarA = collectPlanar(a, boxB);
  if (planarA.length === 0) return merged;
  const planarB = collectPlanar(b, boxA);
  if (planarB.length === 0) return merged;

  const loserToWinner = new Map<string, string>();
  for (const fa of planarA) {
    for (const fb of planarB) {
      if (fa.name === fb.name) continue;
      if (fa.nx * fb.nx + fa.ny * fb.ny + fa.nz * fb.nz < 0.999) continue;
      if (Math.abs(fa.d - fb.d) > 1e-3) continue;
      if (!boxesNear(fa.bb, fb.bb, 1e-2)) continue;
      const aWins =
        Math.abs(fa.area - fb.area) > 1e-4 ? fa.area > fb.area : fa.name.localeCompare(fb.name) <= 0;
      if (aWins) loserToWinner.set(fb.name, fa.name);
      else loserToWinner.set(fa.name, fb.name);
    }
  }
  if (loserToWinner.size === 0) return merged;

  const mergedFaces = [...merged.faces()];
  const existingNames = new Set(mergedFaces.map((f) => f.name).filter(Boolean));
  const facesToRename: Face[] = [];
  const nextNames: string[] = [];
  for (const f of mergedFaces) {
    if (!f.name) continue;
    const winner = loserToWinner.get(f.name);
    if (winner && !existingNames.has(winner)) {
      facesToRename.push(f);
      nextNames.push(winner);
      existingNames.add(winner);
    }
  }
  return facesToRename.length > 0 ? batchNameFacesOnPart(merged, facesToRename, nextNames) : merged;
}

/**
 * Fuse two solids, supporting intersecting bodies, flush zero-penetration
 * touching faces, and snapped hairline-gap touching faces.
 */
export function fuseTouchingParts(
  smlib: typeof import('@classcad/smlibwasm'),
  a: Part,
  b: Part,
  options?: { skipMerge?: boolean },
): { part: Part; connected: boolean } {
  const skipMerge = options?.skipMerge === true;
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
      const merged = skipMerge ? direct : mergeSmoothSplits(direct, partFocusBox(b));
      return { part: canonicalizeFusedCoplanarNames(a, b, merged), connected: true };
    }
    const bridged = bridgeTouchingFaces(smlib, a, b, skipMerge);
    if (bridged) return { part: bridged, connected: true };
    return { part: direct, connected: false };
  } catch (err) {
    directError = err;
  }

  const bridged = bridgeTouchingFaces(smlib, a, b, skipMerge);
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
    let clusterFocus: MergeFocusBox | undefined;
    let progress = true;
    while (progress) {
      progress = false;
      // Fast batch path: fuse all unconsumed candidates whose bbox overlaps the current
      // cluster in a single kernel call instead of N sequential fuses + N full-body merges.
      const clusterBox = fastPartBox(cluster.part);
      const overlappingIdx: number[] = [];
      for (let j = 0; j < pool.length; j++) {
        if (consumed.has(j)) continue;
        if (boxesNear(clusterBox, fastPartBox(pool[j].part), MEET_PLANE_MM + 0.05)) {
          overlappingIdx.push(j);
        }
      }
      if (overlappingIdx.length >= 2) {
        try {
          const batched = cluster.part.fuse(overlappingIdx.map((j) => pool[j].part));
          if ([...batched.solids()].length === 1 && batched.isValid()) {
            cluster.part = batched;
            for (const j of overlappingIdx) {
              consumed.add(j);
              clusterFocus = addToFocusBox(clusterFocus, partFocusBox(pool[j].part));
              if (pool[j].kind === 'tool') remainingTools.delete(j);
              else cluster.absorbedTargets.push(pool[j].id);
            }
            progress = true;
            continue;
          }
        } catch {
          // Fall through to pairwise fuseTouchingParts (handles hairline gaps / partial contact).
        }
      }

      for (let j = 0; j < pool.length; j++) {
        if (consumed.has(j)) continue;
        const candidate = pool[j];
        if (!boxesNear(fastPartBox(cluster.part), fastPartBox(candidate.part), MEET_PLANE_MM + 0.05)) {
          continue;
        }
        try {
          const res = fuseTouchingParts(smlib, cluster.part, candidate.part, { skipMerge: true });
          if (res.connected) {
            cluster.part = res.part;
            clusterFocus = addToFocusBox(clusterFocus, partFocusBox(candidate.part));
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
    if (clusterFocus) {
      cluster.part = mergeSmoothSplits(cluster.part, clusterFocus);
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
  cutTool?: (target: Part, tool: Part) => Part,
): { survivingTargets: { id: string; part: Part }[] } {
  const survivingTargets: { id: string; part: Part }[] = [];
  for (const target of targets) {
    let current = target.part;
    let empty = false;
    const targetBox = fastPartBox(current);
    const activeTools = tools.filter((tool) => boxesNear(targetBox, fastPartBox(tool), 1e-4));
    // Batch-cut multi-tool sets (3+ disjoint tools, e.g. patterned pins/cups/slots);
    // 2-tool or overlapping cuts stay sequential for exact coplanar face merging.
    let toolsPairwiseDisjoint = activeTools.length > 2;
    if (toolsPairwiseDisjoint) {
      const toolBoxes = activeTools.map((t) => fastPartBox(t));
      for (let i = 0; i < toolBoxes.length && toolsPairwiseDisjoint; i += 1) {
        for (let j = i + 1; j < toolBoxes.length; j += 1) {
          if (boxesNear(toolBoxes[i]!, toolBoxes[j]!, 1e-4)) {
            toolsPairwiseDisjoint = false;
            break;
          }
        }
      }
    }
    if (toolsPairwiseDisjoint) {
      try {
        const batched = current.cut(activeTools);
        if (isPartEmpty(batched)) {
          empty = true;
        } else {
          current = batched;
        }
        if (!empty) {
          survivingTargets.push({ id: target.id, part: current });
        }
        continue;
      } catch {
        // Fall back to sequential per-tool cut (with clipped-tool recovery)
      }
    }
    for (const tool of activeTools) {
      if (!boxesNear(fastPartBox(current), fastPartBox(tool), 1e-4)) continue;
      let res: Part;
      try {
        res = current.cut(tool);
      } catch (err) {
        let fallback: Part | null = null;
        if (cutTool) {
          try {
            fallback = cutTool(current, tool);
          } catch {
            fallback = null;
          }
        }
        if (!fallback && smlib) {
          try {
            fallback = cutWithClippedTool(smlib, current, tool);
          } catch {
            fallback = null;
          }
        }
        if (!fallback) throw err;
        res = fallback;
      }
      if (isPartEmpty(res)) {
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
function tryWholeSolidOffset(
  part: Part,
  clearance: number,
  corners: 'sharp' | 'round' = 'sharp',
): Part | null {
  // Prefer sharp corners first so clearance never silently adds unwanted fillets at 90-degree corners;
  // callers fall back to corners: 'round' (rolling-ball Minkowski offset) only when sharp & face offsets fail.
  try {
    const offset = part.offset(clearance, { corners });
    if (Number.isFinite(offset.volume) && [...offset.faces()].length > 0 && offset.isValid()) {
      return offset;
    }
  } catch {
    // Fall through to next clearance strategy
  }
  return null;
}

/**
 * When a tool extends well outside the target body and carries extra geometry out there
 * (cross-holes, upper fillets, threads, etc.), clip the tool to a box padded around
 * `targetBox` before running whole-solid offset. That avoids spending 10-30s failing to
 * offset irrelevant far-away features while keeping every artificial clip face strictly
 * outside `targetBox` even after offsetting outward by `clearance`.
 */
function tryClippedToolOffset(
  smlib: typeof import('@classcad/smlibwasm'),
  toolPart: Part,
  toolBox: BoxLike,
  targetBox: BoxLike,
  clearance: number,
): Part | null {
  const clipMargin = Math.max(2, clearance * 4);
  const extMinX = toolBox.min.x < targetBox.min.x - clipMargin;
  const extMaxX = toolBox.max.x > targetBox.max.x + clipMargin;
  const extMinY = toolBox.min.y < targetBox.min.y - clipMargin;
  const extMaxY = toolBox.max.y > targetBox.max.y + clipMargin;
  const extMinZ = toolBox.min.z < targetBox.min.z - clipMargin;
  const extMaxZ = toolBox.max.z > targetBox.max.z + clipMargin;
  if (!extMinX && !extMaxX && !extMinY && !extMaxY && !extMinZ && !extMaxZ) return null;

  const allFaces = [...toolPart.faces()];
  const hasFarFace = allFaces.some((f) => !boxesNear(f.bbox(), targetBox, clipMargin));
  if (!hasFarFace) return null;

  const pad = 1.0;
  const minX = extMinX ? targetBox.min.x - clipMargin : toolBox.min.x - pad;
  const maxX = extMaxX ? targetBox.max.x + clipMargin : toolBox.max.x + pad;
  const minY = extMinY ? targetBox.min.y - clipMargin : toolBox.min.y - pad;
  const maxY = extMaxY ? targetBox.max.y + clipMargin : toolBox.max.y + pad;
  const minZ = extMinZ ? targetBox.min.z - clipMargin : toolBox.min.z - pad;
  const maxZ = extMaxZ ? targetBox.max.z + clipMargin : toolBox.max.z + pad;
  if (!(maxX > minX + 1e-4 && maxY > minY + 1e-4 && maxZ > minZ + 1e-4)) return null;

  try {
    const clipBox = smlib
      .Box(maxX - minX, maxY - minY, maxZ - minZ)
      .translate((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
    const clipped = toolPart.intersect(clipBox);
    const clippedFaces = [...clipped.faces()];
    if (clippedFaces.length === 0 || clippedFaces.length >= allFaces.length || !clipped.isValid()) {
      return null;
    }
    return (
      tryWholeSolidOffset(clipped, clearance, 'sharp') ??
      tryWholeSolidOffset(clipped, clearance, 'round')
    );
  } catch {
    return null;
  }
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

    // 1. Direct interior/pushed-point containment check (at both face center and the
    //    clamped overlap midpoint projected onto planar faces, so tall vertical walls that
    //    stick far out of the target still probe inside the overlapping Z/X/Y span).
    if (tf.center && tf.normal) {
      const { x, y, z } = tf.center;
      const { x: nx, y: ny, z: nz } = tf.normal;
      const probes: [number, number, number][] = [
        [x + nx * clearance * 0.5, y + ny * clearance * 0.5, z + nz * clearance * 0.5],
      ];
      if (tf.isPlanar) {
        const ovMinX = Math.max(tf.bbox.min.x, targetBox.min.x);
        const ovMaxX = Math.min(tf.bbox.max.x, targetBox.max.x);
        const ovMinY = Math.max(tf.bbox.min.y, targetBox.min.y);
        const ovMaxY = Math.min(tf.bbox.max.y, targetBox.max.y);
        const ovMinZ = Math.max(tf.bbox.min.z, targetBox.min.z);
        const ovMaxZ = Math.min(tf.bbox.max.z, targetBox.max.z);
        if (ovMaxX >= ovMinX - 1e-4 && ovMaxY >= ovMinY - 1e-4 && ovMaxZ >= ovMinZ - 1e-4) {
          const mx = 0.5 * (ovMinX + ovMaxX);
          const my = 0.5 * (ovMinY + ovMaxY);
          const mz = 0.5 * (ovMinZ + ovMaxZ);
          const dPlane = (mx - x) * nx + (my - y) * ny + (mz - z) * nz;
          const px = mx - dPlane * nx;
          const py = my - dPlane * ny;
          const pz = mz - dPlane * nz;
          if (
            px >= tf.bbox.min.x - 1e-3 &&
            px <= tf.bbox.max.x + 1e-3 &&
            py >= tf.bbox.min.y - 1e-3 &&
            py <= tf.bbox.max.y + 1e-3 &&
            pz >= tf.bbox.min.z - 1e-3 &&
            pz <= tf.bbox.max.z + 1e-3
          ) {
            probes.push([
              px + nx * clearance * 0.5,
              py + ny * clearance * 0.5,
              pz + nz * clearance * 0.5,
            ]);
          }
        }
      }
      let hitProbe = false;
      for (const probe of probes) {
        try {
          if (target.contains(probe, 1e-4)) {
            hitProbe = true;
            break;
          }
        } catch {
          // Fall through to face-to-face proximity check
        }
      }
      if (hitProbe) {
        result.push(tf.face);
        continue;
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
    const faces = [...part.faces()];
    if (faces.length === 0) return null;
    const samples: { geomType: string; cx: number; cy: number; cz: number; nx: number; ny: number; nz: number; area: number }[] = [];
    let ox = Infinity;
    let oy = Infinity;
    let oz = Infinity;
    for (const f of faces) {
      const c = f.center();
      const n = f.normalAt(c);
      if (c.x < ox) ox = c.x;
      if (c.y < oy) oy = c.y;
      if (c.z < oz) oz = c.z;
      samples.push({
        geomType: f.geomType,
        cx: c.x,
        cy: c.y,
        cz: c.z,
        nx: n.x,
        ny: n.y,
        nz: n.z,
        area: f.area,
      });
    }
    const rows = samples.map(
      (s) =>
        `${s.geomType}|${Math.round((s.cx - ox) * 1000)},${Math.round((s.cy - oy) * 1000)},${Math.round((s.cz - oz) * 1000)}|${Math.round(s.nx * 1000)},${Math.round(s.ny * 1000)},${Math.round(s.nz * 1000)}|${Math.round(s.area * 100)}`,
    );
    rows.sort();
    return { sig: `${faces.length}::${rows.join(';')}`, origin: [ox, oy, oz] };
  } catch {
    return null;
  }
}

function faceSubsetSignature(
  faces: readonly Face[],
  origin: [number, number, number],
): string {
  const [ox, oy, oz] = origin;
  const rows: string[] = [];
  for (const f of faces) {
    const c = f.center();
    const n = f.normalAt(c);
    rows.push(
      `${f.geomType}|${Math.round((c.x - ox) * 1000)},${Math.round((c.y - oy) * 1000)},${Math.round((c.z - oz) * 1000)}|${Math.round(n.x * 1000)},${Math.round(n.y * 1000)},${Math.round(n.z * 1000)}|${Math.round(f.area * 100)}`,
    );
  }
  rows.sort();
  return `${faces.length}::${rows.join(';')}`;
}

function translatePart(part: Part, dx: number, dy: number, dz: number): Part {
  return Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9 && Math.abs(dz) < 1e-9
    ? part
    : part.translate(dx, dy, dz);
}

function cutBatchWithFallback(
  current: Part,
  tools: Part[],
): { part: Part; empty: boolean } {
  if (tools.length === 0) return { part: current, empty: false };
  if (tools.length > 1) {
    try {
      const batched = current.cut(tools);
      return isPartEmpty(batched)
        ? { part: batched, empty: true }
        : { part: batched, empty: false };
    } catch {
      // Fall back to sequential per-tool cuts so worst-case behavior equals single-tool cuts
    }
  }
  let res = current;
  for (const tool of tools) {
    const next = res.cut(tool);
    if (isPartEmpty(next)) return { part: next, empty: true };
    res = next;
  }
  return { part: res, empty: false };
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
  // Cache whole-solid and contact-face offset results across congruent translated tools
  // (e.g. patterned inserts/cups) so N identical tools only pay for `Part.offset` /
  // `Part.offsetFaces` once instead of N times.
  const wholeOffsetCache = new Map<
    string,
    { origin: [number, number, number]; offsetPart: Part | null }
  >();
  const roundOffsetCache = new Map<
    string,
    { origin: [number, number, number]; offsetPart: Part | null }
  >();
  const contactOffsetCache = new Map<
    string,
    { origin: [number, number, number]; contactSig: string; offsetPart: Part }[]
  >();
  const useCongruenceCache = tools.length > 1;

  type DeferredFallback =
    | { kind: 'pickedSlabs'; tool: (typeof tools)[number]; picked: Face[] }
    | {
        kind: 'pocketFallback';
        tool: (typeof tools)[number];
        toolBox: BoxLike;
        pad: number;
        toolFaceInfos: CachedFaceInfo[];
        cacheKey: string | null;
        toolSig: { sig: string; origin: [number, number, number] } | null;
      };

  for (const target of targets) {
    let current = target.part;
    let empty = false;
    const targetBox = fastPartBox(current);
    let cachedTargetFaceInfos: CachedFaceInfo[] | null = null;
    const getTargetFaceInfos = () => {
      if (!cachedTargetFaceInfos) cachedTargetFaceInfos = cacheFaces(current);
      return cachedTargetFaceInfos;
    };

    const batchCutTools: Part[] = [];
    const deferredFallbacks: DeferredFallback[] = [];

    // Phase A: prepare expanded tool solids (reusing congruent whole/contact offsets)
    for (const tool of tools) {
      const clearance = tool.clearance;
      const pad = Math.abs(clearance) + 0.1;
      const toolBox = fastPartBox(tool.part);
      if (!boxesNear(targetBox, toolBox, pad)) continue;

      if (Math.abs(clearance) <= 1e-6) {
        batchCutTools.push(tool.part);
        continue;
      }

      if (tool.clearanceFaceNames) {
        const picked = [...tool.part.faces()].filter(
          (f) => f.name !== null && tool.clearanceFaceNames!.includes(f.name),
        );
        if (picked.length === 0) {
          batchCutTools.push(tool.part);
          continue;
        }
        let preparedPicked: Part | null = null;
        try {
          const offsetTool = tool.part.offsetFaces(picked, clearance);
          if ([...offsetTool.faces()].length > 0 && offsetTool.isValid()) {
            preparedPicked = offsetTool;
          }
        } catch {
          // Fall back to cutting with nominal tool + per-face clearance slabs
        }
        if (preparedPicked) {
          batchCutTools.push(preparedPicked);
        } else {
          deferredFallbacks.push({ kind: 'pickedSlabs', tool, picked });
        }
        continue;
      }

      // All-faces clearance:
      // 0. If the tool has complex features outside the target's padded bbox, clip it to the
      //    target region first so whole-solid offset stays fast and exact.
      const clippedWhole = tryClippedToolOffset(smlib, tool.part, toolBox, targetBox, clearance);
      if (clippedWhole) {
        batchCutTools.push(clippedWhole);
        continue;
      }

      // 1. Whole-solid sharp offset (reusing translated result for congruent patterned tools)
      let whole: Part | null = null;
      const toolSig = useCongruenceCache ? toolTranslationSignature(tool.part) : null;
      const cacheKey = toolSig ? `${Math.round(clearance * 1e6)}|${toolSig.sig}` : null;
      const cachedWhole = cacheKey ? wholeOffsetCache.get(cacheKey) : undefined;
      if (cachedWhole !== undefined && toolSig) {
        if (cachedWhole.offsetPart) {
          whole = translatePart(
            cachedWhole.offsetPart,
            toolSig.origin[0] - cachedWhole.origin[0],
            toolSig.origin[1] - cachedWhole.origin[1],
            toolSig.origin[2] - cachedWhole.origin[2],
          );
        }
      } else {
        whole = tryWholeSolidOffset(tool.part, clearance);
        if (cacheKey && toolSig) {
          wholeOffsetCache.set(cacheKey, { origin: toolSig.origin, offsetPart: whole });
        }
      }
      if (whole) {
        batchCutTools.push(whole);
        continue;
      }

      // If an earlier congruent tool already succeeded via Step 2b (contact-face offset),
      // check whether this tool contacts the target on the exact same face subset before
      // spending time on Step 2a.
      const cachedContacts = cacheKey ? contactOffsetCache.get(cacheKey) : undefined;
      let toolFaceInfos: CachedFaceInfo[] | null = null;
      let contactToolFaces: Face[] | null = null;
      let contactSig: string | null = null;
      if (cachedContacts && cachedContacts.length > 0 && toolSig) {
        toolFaceInfos = cacheFaces(tool.part);
        contactToolFaces = findContactToolFaces(
          current,
          getTargetFaceInfos(),
          toolFaceInfos,
          targetBox,
          clearance,
          pad,
        );
        if (contactToolFaces.length > 0) {
          contactSig = faceSubsetSignature(contactToolFaces, toolSig.origin);
          const match = cachedContacts.find((c) => c.contactSig === contactSig);
          if (match) {
            batchCutTools.push(
              translatePart(
                match.offsetPart,
                toolSig.origin[0] - match.origin[0],
                toolSig.origin[1] - match.origin[1],
                toolSig.origin[2] - match.origin[2],
              ),
            );
            continue;
          }
        }
      }

      // 2a. Offset only tool faces whose bbox overlaps the target body
      //     (skip when all tool faces overlap, since Step 1 already failed on all faces)
      const allToolFaces = [...tool.part.faces()];
      const overlapFaces = allToolFaces.filter((f) => boxesNear(f.bbox(), targetBox, pad));
      if (overlapFaces.length > 0 && overlapFaces.length < allToolFaces.length) {
        try {
          const partial = tool.part.offsetFaces(overlapFaces, clearance);
          if ([...partial.faces()].length > 0 && partial.isValid()) {
            batchCutTools.push(partial);
            continue;
          }
        } catch {
          // Fall through to contact-only tool faces
        }
      }

      // 2b. Offset only tool faces that actually contact/penetrate the target body
      //     (excludes internal tool cavities/slots whose bbox happens to sit inside targetBox)
      if (!toolFaceInfos) toolFaceInfos = cacheFaces(tool.part);
      if (!contactToolFaces) {
        contactToolFaces = findContactToolFaces(
          current,
          getTargetFaceInfos(),
          toolFaceInfos,
          targetBox,
          clearance,
          pad,
        );
      }
      if (contactToolFaces.length > 0 && contactToolFaces.length < overlapFaces.length) {
        try {
          const partial = tool.part.offsetFaces(contactToolFaces, clearance);
          if ([...partial.faces()].length > 0 && partial.isValid()) {
            if (cacheKey && toolSig) {
              const sig = contactSig ?? faceSubsetSignature(contactToolFaces, toolSig.origin);
              const list = contactOffsetCache.get(cacheKey) ?? [];
              list.push({ origin: toolSig.origin, contactSig: sig, offsetPart: partial });
              contactOffsetCache.set(cacheKey, list);
            }
            batchCutTools.push(partial);
            continue;
          }
        } catch {
          // Fall through to pocket-side offset / per-face slabs
        }
      }

      deferredFallbacks.push({
        kind: 'pocketFallback',
        tool,
        toolBox,
        pad,
        toolFaceInfos,
        cacheKey,
        toolSig,
      });
    }

    // Phase B: execute all prepared expanded tool cuts in one batched call (with sequential fallback)
    if (batchCutTools.length > 0) {
      const batchRes = cutBatchWithFallback(current, batchCutTools);
      current = batchRes.part;
      empty = batchRes.empty;
    }

    // Phase C: apply any tools that needed target-side pocket offset / slab fallbacks
    if (!empty) {
      for (const item of deferredFallbacks) {
        if (item.kind === 'pickedSlabs') {
          const baseCut = current.cut(item.tool.part);
          if (isPartEmpty(baseCut)) {
            empty = true;
            break;
          }
          const slabbed = cutWithPerFaceSlabs(smlib, baseCut, item.picked, item.tool.clearance);
          if (slabbed.applied === 0) {
            throw new Error(
              `Could not apply ${item.tool.clearance} mm cut clearance to picked faces on tool body '${item.tool.id}'.`,
            );
          }
          current = slabbed.part;
          continue;
        }

        const { tool, toolBox, pad, toolFaceInfos, cacheKey, toolSig } = item;
        const clearance = tool.clearance;
        // 3a. Cut with nominal tool, then try offsetting ALL newly created & flush-contacting
        //     pocket faces on the target by -clearance (preserves sharp corners when possible).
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
          try {
            const expandedPocket = baseCut.offsetFaces(pocketFaces, -clearance);
            if (
              Number.isFinite(expandedPocket.volume) &&
              [...expandedPocket.faces()].length > 0
            ) {
              current = expandedPocket;
              continue;
            }
          } catch {
            // Fall through to rolling-ball whole-solid offset
          }
        }

        // 3b. Rolling-ball whole-solid offset (corners: 'round', exact Minkowski sum with a sphere
        //     of radius `clearance`). Handles curved/domed/chamfered/tilted tools where SMLib's
        //     analytical sharp-corner extension fails, giving exact uniform clearance on every face
        //     without leaving curved faces un-offset or stamping stepped translate copies.
        let roundTool: Part | null = null;
        const cachedRound = cacheKey ? roundOffsetCache.get(cacheKey) : undefined;
        if (cachedRound !== undefined && toolSig) {
          if (cachedRound.offsetPart) {
            roundTool = translatePart(
              cachedRound.offsetPart,
              toolSig.origin[0] - cachedRound.origin[0],
              toolSig.origin[1] - cachedRound.origin[1],
              toolSig.origin[2] - cachedRound.origin[2],
            );
          }
        } else {
          roundTool = tryWholeSolidOffset(tool.part, clearance, 'round');
          if (cacheKey && toolSig) {
            roundOffsetCache.set(cacheKey, { origin: toolSig.origin, offsetPart: roundTool });
          }
        }
        if (roundTool) {
          try {
            const roundCut = current.cut(roundTool);
            if (isPartEmpty(roundCut)) {
              empty = true;
              break;
            }
            if (
              Number.isFinite(roundCut.volume) &&
              roundCut.isValid() &&
              roundCut.volume <= baseCut.volume + 1e-2
            ) {
              current = roundCut;
              continue;
            }
          } catch {
            // Fall through to planar pocket offset / translate-offset fallback
          }
        }

        // 3c. If ALL pocket faces failed together and rolling-ball also failed, apply planar
        //     offsets only as a starting base and still run translate-offset cuts for the
        //     remaining curved walls so cylindrical/curved faces are never silently skipped.
        let fallbackBase = baseCut;
        const planarPocketFaces = pocketFaces.filter((f) => f.isPlanar);
        if (planarPocketFaces.length > 0 && planarPocketFaces.length < pocketFaces.length) {
          try {
            const expandedPocket = baseCut.offsetFaces(planarPocketFaces, -clearance);
            if (
              Number.isFinite(expandedPocket.volume) &&
              [...expandedPocket.faces()].length > 0
            ) {
              fallbackBase = expandedPocket;
            }
          } catch {
            // Fall through to translate-offset fallback on baseCut
          }
        }

        // 4. Last-resort rigid-translate cuts (+/-d in X/Y diagonals and +/-d in Z)
        current = cutWithTranslateOffsets(fallbackBase, tool.part, clearance);
      }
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
