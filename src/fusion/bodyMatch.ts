import type { LibraryBodyInfo } from './bridge';
import type { TessellatedSolid } from '../kernel/adapter';

export interface SolidBoundsInfo {
  center: [number, number, number];
  size: [number, number, number];
}

export interface RawBbox {
  min: [number, number, number];
  max: [number, number, number];
}

export function boundsFromRawBbox(bbox: RawBbox | null | undefined): SolidBoundsInfo {
  if (!bbox) return { center: [0, 0, 0], size: [0, 0, 0] };
  return {
    center: [
      (bbox.min[0] + bbox.max[0]) * 0.5,
      (bbox.min[1] + bbox.max[1]) * 0.5,
      (bbox.min[2] + bbox.max[2]) * 0.5,
    ],
    size: [
      Math.max(0, bbox.max[0] - bbox.min[0]),
      Math.max(0, bbox.max[1] - bbox.min[1]),
      Math.max(0, bbox.max[2] - bbox.min[2]),
    ],
  };
}

export function computeSolidBounds(
  solids: TessellatedSolid[],
  fallbackBboxes?: ReadonlyArray<RawBbox | null> | null,
): SolidBoundsInfo[] {
  return solids.map((s, idx) => {
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;
    for (const f of s.faces) {
      const p = f.positions;
      for (let i = 0; i + 2 < p.length; i += 3) {
        const x = p[i]!;
        const y = p[i + 1]!;
        const z = p[i + 2]!;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
    if (!Number.isFinite(minX)) {
      return boundsFromRawBbox(fallbackBboxes?.[idx]);
    }
    return {
      center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
      size: [maxX - minX, maxY - minY, maxZ - minZ],
    };
  });
}

function pairBboxScore(body: LibraryBodyInfo, sb: SolidBoundsInfo): number {
  if (!body.bboxMm) return Infinity;
  const { min, max, size } = body.bboxMm;
  const cx = (min[0] + max[0]) * 0.5;
  const cy = (min[1] + max[1]) * 0.5;
  const cz = (min[2] + max[2]) * 0.5;
  const dCenter = Math.hypot(sb.center[0] - cx, sb.center[1] - cy, sb.center[2] - cz);
  const dSize = Math.hypot(sb.size[0] - size[0], sb.size[1] - size[1], sb.size[2] - size[2]);
  return dCenter + dSize * 2;
}

/**
 * Bijective (1-to-1) greedy matcher between Fusion `meta.json` bodies and STEP solids.
 * Guarantees two Fusion bodies never claim the same STEP solid index (so hidden clones
 * or mirrored bodies are never left visible by accident).
 */
export function matchBodiesToSolidIndices(
  bodies: ReadonlyArray<LibraryBodyInfo>,
  solidBounds: ReadonlyArray<SolidBoundsInfo>,
  allBodiesExported: boolean,
): (number | null)[] {
  const result = new Array<number | null>(bodies.length).fill(null);
  if (bodies.length === 0 || solidBounds.length === 0) return result;

  const eligibleBodies: number[] = [];
  for (let bIdx = 0; bIdx < bodies.length; bIdx += 1) {
    if (!allBodiesExported && bodies[bIdx]!.visible === false) continue;
    eligibleBodies.push(bIdx);
  }
  if (eligibleBodies.length === 0) return result;

  const usedSolids = new Set<number>();
  const usedBodies = new Set<number>();

  interface Candidate {
    bIdx: number;
    sIdx: number;
    score: number;
    indexDiff: number;
  }
  const candidates: Candidate[] = [];
  for (const bIdx of eligibleBodies) {
    const body = bodies[bIdx]!;
    if (!body.bboxMm) continue;
    for (let sIdx = 0; sIdx < solidBounds.length; sIdx += 1) {
      const sb = solidBounds[sIdx]!;
      // Skip completely empty fallback bounds unless nothing else has geometry
      const score = pairBboxScore(body, sb);
      if (Number.isFinite(score)) {
        candidates.push({ bIdx, sIdx, score, indexDiff: Math.abs(bIdx - sIdx) });
      }
    }
  }

  candidates.sort((a, b) => a.score - b.score || a.indexDiff - b.indexDiff);
  const sameCount = eligibleBodies.length === solidBounds.length;

  for (const cand of candidates) {
    if (usedBodies.has(cand.bIdx) || usedSolids.has(cand.sIdx)) continue;
    // Allow slightly looser matching when counts differ (e.g. surface/failed solids);
    // require tight match when falling back is safer on equal counts.
    if (sameCount && cand.score > 25) continue;
    result[cand.bIdx] = cand.sIdx;
    usedBodies.add(cand.bIdx);
    usedSolids.add(cand.sIdx);
  }

  // Fallback sequentially for any remaining eligible bodies without bbox matches.
  let nextFreeSolid = 0;
  for (let i = 0; i < eligibleBodies.length; i += 1) {
    const bIdx = eligibleBodies[i]!;
    if (usedBodies.has(bIdx)) continue;
    const preferred = sameCount ? i : bIdx;
    if (preferred >= 0 && preferred < solidBounds.length && !usedSolids.has(preferred)) {
      result[bIdx] = preferred;
      usedBodies.add(bIdx);
      usedSolids.add(preferred);
      continue;
    }
    while (nextFreeSolid < solidBounds.length && usedSolids.has(nextFreeSolid)) {
      nextFreeSolid += 1;
    }
    if (nextFreeSolid < solidBounds.length) {
      result[bIdx] = nextFreeSolid;
      usedBodies.add(bIdx);
      usedSolids.add(nextFreeSolid);
      nextFreeSolid += 1;
    }
  }

  return result;
}

/**
 * Given `meta.bodies` and STEP `solidBounds`, returns:
 * - `initialVisibleIndices`: STEP solid indices that should be tessellated & shown right away
 * - `hiddenSolidIndices`: STEP solid indices mapped ONLY to bodies hidden in Fusion (`visible === false`)
 */
export function partitionInitialSolidIndices(
  bodies: ReadonlyArray<LibraryBodyInfo> | undefined | null,
  solidBounds: ReadonlyArray<SolidBoundsInfo>,
  allBodiesExported: boolean,
): {
  bodyToSolid: (number | null)[];
  initialVisibleIndices: number[];
  hiddenSolidIndices: Set<number>;
} {
  const totalSolids = solidBounds.length;
  if (!bodies || bodies.length === 0 || (!allBodiesExported && totalSolids < bodies.length)) {
    // Older STEP that skipped hidden bodies or design missing body metadata: tessellate all exported solids.
    const all = Array.from({ length: totalSolids }, (_, i) => i);
    return {
      bodyToSolid: bodies ? matchBodiesToSolidIndices(bodies, solidBounds, false) : [],
      initialVisibleIndices: all,
      hiddenSolidIndices: new Set<number>(),
    };
  }

  const includesAll = allBodiesExported || totalSolids >= bodies.length;
  const bodyToSolid = matchBodiesToSolidIndices(bodies, solidBounds, includesAll);
  const hiddenSolidIndices = new Set<number>();
  const visibleSolidSet = new Set<number>();

  bodies.forEach((b, bIdx) => {
    const sIdx = bodyToSolid[bIdx];
    if (sIdx === null || sIdx === undefined) return;
    if (b.visible === false) {
      hiddenSolidIndices.add(sIdx);
    } else {
      visibleSolidSet.add(sIdx);
    }
  });

  // Any unmatched leftover solid (not mapped to a hidden body) should be shown so nothing is lost.
  const initialVisibleIndices: number[] = [];
  for (let sIdx = 0; sIdx < totalSolids; sIdx += 1) {
    if (visibleSolidSet.has(sIdx) || !hiddenSolidIndices.has(sIdx)) {
      initialVisibleIndices.push(sIdx);
    }
  }

  return { bodyToSolid, initialVisibleIndices, hiddenSolidIndices };
}

export type BodyListSort =
  | 'default'
  | 'faces-desc'
  | 'named-first'
  | 'name-asc'
  | 'volume-desc';

export function isGenericBodyName(name: string): boolean {
  return /^body\s*\d+(?:\s*\(\d+\))?$/i.test(name.trim());
}

export function sortLibraryBodyIndices(
  bodies: ReadonlyArray<LibraryBodyInfo>,
  sortBy: BodyListSort,
): number[] {
  const indices = bodies.map((_, idx) => idx);
  if (sortBy === 'default') return indices;
  indices.sort((ai, bi) => {
    const a = bodies[ai]!;
    const b = bodies[bi]!;
    if (sortBy === 'faces-desc') {
      return (b.faceCount ?? 0) - (a.faceCount ?? 0) || ai - bi;
    }
    if (sortBy === 'named-first') {
      const aCustom = !isGenericBodyName(a.name || '');
      const bCustom = !isGenericBodyName(b.name || '');
      if (aCustom !== bCustom) return aCustom ? -1 : 1;
      return (b.faceCount ?? 0) - (a.faceCount ?? 0) || a.name.localeCompare(b.name) || ai - bi;
    }
    if (sortBy === 'name-asc') {
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || ai - bi;
    }
    return (
      (b.volumeMm3 ?? 0) - (a.volumeMm3 ?? 0) ||
      (b.faceCount ?? 0) - (a.faceCount ?? 0) ||
      ai - bi
    );
  });
  return indices;
}
