import type { Face, Part } from '@classcad/smlibwasm';
import { MEET_PLANE_MM } from '../solid/meet';
import { mergeSmoothSplits } from './mergeCoplanar';

export type CombineOperation = 'join' | 'cut' | 'intersect';

const BRIDGE_PAD_MM = 5e-4;
const MIN_OVERLAP_VOL = 1e-9;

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

export function cutParts(
  targets: { id: string; part: Part }[],
  tools: Part[],
): { survivingTargets: { id: string; part: Part }[] } {
  const survivingTargets: { id: string; part: Part }[] = [];
  for (const target of targets) {
    let current = target.part;
    let empty = false;
    for (const tool of tools) {
      if (!boxesNear(current.bbox(), tool.bbox(), 1e-4)) continue;
      const res = current.cut(tool);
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
  const attempts: Array<() => Part> = [
    () => part.offset(clearance, { corners: 'sharp' }),
    () => part.offset(clearance, { corners: 'round' }),
  ];
  for (const run of attempts) {
    try {
      const offset = run();
      if (Number.isFinite(offset.volume) && [...offset.faces()].length > 0) {
        return offset;
      }
    } catch {
      // Try next strategy
    }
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

  for (const target of targets) {
    let current = target.part;
    let empty = false;

    for (const tool of tools) {
      const clearance = tool.clearance;
      const pad = Math.abs(clearance) + 0.1;
      if (!boxesNear(current.bbox(), tool.part.bbox(), pad)) continue;

      if (Math.abs(clearance) <= 1e-6) {
        const res = current.cut(tool.part);
        if ([...res.faces()].length === 0 || res.volume < MIN_OVERLAP_VOL) {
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
          if ([...res.faces()].length === 0 || res.volume < MIN_OVERLAP_VOL) {
            empty = true;
            break;
          }
          current = res;
          continue;
        }
        try {
          const offsetTool = tool.part.offsetFaces(picked, clearance);
          if (Number.isFinite(offsetTool.volume) && [...offsetTool.faces()].length > 0) {
            const res = current.cut(offsetTool);
            if ([...res.faces()].length === 0 || res.volume < MIN_OVERLAP_VOL) {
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
        if ([...baseCut.faces()].length === 0 || baseCut.volume < MIN_OVERLAP_VOL) {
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
      // 1. Whole-solid offset (sharp, then round)
      const whole = tryWholeSolidOffset(tool.part, clearance);
      if (whole) {
        const res = current.cut(whole);
        if ([...res.faces()].length === 0 || res.volume < MIN_OVERLAP_VOL) {
          empty = true;
          break;
        }
        current = res;
        continue;
      }

      // 2. Offset only tool faces whose bbox overlaps the target body
      const targetBox = current.bbox();
      const overlapFaces = [...tool.part.faces()].filter((f) =>
        boxesNear(f.bbox(), targetBox, pad),
      );
      if (overlapFaces.length > 0) {
        try {
          const partial = tool.part.offsetFaces(overlapFaces, clearance);
          if (Number.isFinite(partial.volume) && [...partial.faces()].length > 0) {
            const res = current.cut(partial);
            if ([...res.faces()].length === 0 || res.volume < MIN_OVERLAP_VOL) {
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

      // 3. Cut with nominal tool, then offset newly created pocket faces on the target by -clearance
      const beforeFaceNames = new Set(
        [...current.faces()].map((f) => f.name).filter((n): n is string => n !== null),
      );
      const beforePlanes = [...current.faces()]
        .filter((f) => f.isPlanar)
        .map((f) => ({ c: f.center(), n: f.normalAt() }));
      const baseCut = current.cut(tool.part);
      if ([...baseCut.faces()].length === 0 || baseCut.volume < MIN_OVERLAP_VOL) {
        empty = true;
        break;
      }
      const toolBox = tool.part.bbox();
      const pocketFaces = [...baseCut.faces()].filter((f) => {
        if (f.name !== null && beforeFaceNames.has(f.name)) return false;
        if (!boxesNear(f.bbox(), toolBox, 0.05)) return false;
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
