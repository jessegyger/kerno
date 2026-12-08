/**
 * Deterministic geometric & topological B-Rep signature for regression testing.
 *
 * Captures whole-body invariants (volume, total surface area, bbox, face/edge counts,
 * surface geomType histogram) AND a per-face geometric ledger (geomType, area, centroid,
 * bbox) directly from `TessellatedSolid[]` with zero extra WASM calls (< 2 ms).
 *
 * Catches subtle geometry drift that volume/bbox alone miss:
 * - overhanging or shifted fillets
 * - tiny sliver faces or split faces
 * - surface-type fallbacks (e.g. cylinder/torus -> bspline)
 * - same total volume/size in a different shape or position
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TessellatedFaceMesh, TessellatedSolid } from '../kernel/adapter';

export interface FaceSignatureEntry {
  geomType: string;
  area: number;
  centroid: [number, number, number];
  bbox: [number, number, number, number, number, number];
}

export interface BodySignatureEntry {
  faceCount: number;
  edgeCount: number;
  volume: number;
  surfaceArea: number;
  bbox: [number, number, number, number, number, number];
  geomTypes: Record<string, number>;
  faces: FaceSignatureEntry[];
}

export interface BrepSignature {
  version: 1;
  bodyCount: number;
  bodies: BodySignatureEntry[];
}

export interface BrepSignatureTolerance {
  volumeRelTol?: number;
  volumeAbsTol?: number;
  areaRelTol?: number;
  areaAbsTol?: number;
  coordTol?: number;
  faceAreaRelTol?: number;
  faceAreaAbsTol?: number;
}

export interface BrepSignatureDiff {
  ok: boolean;
  diffs: string[];
}

const DEFAULT_TOL: Required<BrepSignatureTolerance> = {
  volumeRelTol: 1e-3,
  volumeAbsTol: 0.05,
  areaRelTol: 1e-3,
  areaAbsTol: 0.05,
  coordTol: 0.05,
  faceAreaRelTol: 2e-3,
  faceAreaAbsTol: 0.05,
};

function r3(n: number): number {
  return Math.abs(n) < 5e-4 ? 0 : Math.round(n * 1000) / 1000;
}

function meshFaceStats(face: TessellatedFaceMesh): {
  area: number;
  centroid: [number, number, number];
  bbox: [number, number, number, number, number, number];
} {
  const pos = face.positions;
  const idx = face.indices;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i]!;
    const y = pos[i + 1]!;
    const z = pos[i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  let area = 0;
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i]! * 3;
    const b = idx[i + 1]! * 3;
    const c = idx[i + 2]! * 3;
    const ax = pos[a]!, ay = pos[a + 1]!, az = pos[a + 2]!;
    const bx = pos[b]!, by = pos[b + 1]!, bz = pos[b + 2]!;
    const cx0 = pos[c]!, cy0 = pos[c + 1]!, cz0 = pos[c + 2]!;
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx0 - ax, vy = cy0 - ay, vz = cz0 - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const triArea = 0.5 * Math.hypot(nx, ny, nz);
    area += triArea;
    cx += ((ax + bx + cx0) / 3) * triArea;
    cy += ((ay + by + cy0) / 3) * triArea;
    cz += ((az + bz + cz0) / 3) * triArea;
  }
  const centroid: [number, number, number] =
    area > 1e-9
      ? [cx / area, cy / area, cz / area]
      : Number.isFinite(minX)
        ? [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5]
        : [0, 0, 0];
  const bbox: [number, number, number, number, number, number] = Number.isFinite(minX)
    ? [minX, minY, minZ, maxX, maxY, maxZ]
    : [0, 0, 0, 0, 0, 0];
  return { area, centroid, bbox };
}

function faceEntryFromMesh(face: TessellatedFaceMesh): FaceSignatureEntry {
  const sig = face.signature;
  if (sig && Number.isFinite(sig.size) && sig.bbox.every(Number.isFinite)) {
    return {
      geomType: face.geomType || sig.geomType || 'nurbs',
      area: r3(sig.size),
      centroid: [r3(sig.centroid[0]), r3(sig.centroid[1]), r3(sig.centroid[2])],
      bbox: [
        r3(sig.bbox[0]),
        r3(sig.bbox[1]),
        r3(sig.bbox[2]),
        r3(sig.bbox[3]),
        r3(sig.bbox[4]),
        r3(sig.bbox[5]),
      ],
    };
  }
  const stats = meshFaceStats(face);
  return {
    geomType: face.geomType || 'nurbs',
    area: r3(stats.area),
    centroid: [r3(stats.centroid[0]), r3(stats.centroid[1]), r3(stats.centroid[2])],
    bbox: [
      r3(stats.bbox[0]),
      r3(stats.bbox[1]),
      r3(stats.bbox[2]),
      r3(stats.bbox[3]),
      r3(stats.bbox[4]),
      r3(stats.bbox[5]),
    ],
  };
}

function compareFaceSort(a: FaceSignatureEntry, b: FaceSignatureEntry): number {
  if (a.geomType !== b.geomType) return a.geomType.localeCompare(b.geomType);
  if (a.area !== b.area) return a.area - b.area;
  for (let i = 0; i < 3; i += 1) {
    if (a.centroid[i] !== b.centroid[i]) return a.centroid[i]! - b.centroid[i]!;
  }
  for (let i = 0; i < 6; i += 1) {
    if (a.bbox[i] !== b.bbox[i]) return a.bbox[i]! - b.bbox[i]!;
  }
  return 0;
}

export function computeBrepSignature(solids: readonly TessellatedSolid[]): BrepSignature {
  const bodies: BodySignatureEntry[] = solids.map((solid) => {
    const faces = solid.faces.map(faceEntryFromMesh).sort(compareFaceSort);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let surfaceArea = 0;
    const rawTypes: Record<string, number> = {};
    for (const f of faces) {
      surfaceArea += f.area;
      rawTypes[f.geomType] = (rawTypes[f.geomType] ?? 0) + 1;
      if (f.bbox[0] < minX) minX = f.bbox[0];
      if (f.bbox[1] < minY) minY = f.bbox[1];
      if (f.bbox[2] < minZ) minZ = f.bbox[2];
      if (f.bbox[3] > maxX) maxX = f.bbox[3];
      if (f.bbox[4] > maxY) maxY = f.bbox[4];
      if (f.bbox[5] > maxZ) maxZ = f.bbox[5];
    }
    const geomTypes: Record<string, number> = {};
    for (const key of Object.keys(rawTypes).sort()) {
      geomTypes[key] = rawTypes[key]!;
    }
    const bbox: [number, number, number, number, number, number] = Number.isFinite(minX)
      ? [r3(minX), r3(minY), r3(minZ), r3(maxX), r3(maxY), r3(maxZ)]
      : [0, 0, 0, 0, 0, 0];
    return {
      faceCount: faces.length,
      edgeCount: solid.edges.length,
      volume: r3(solid.volume),
      surfaceArea: r3(surfaceArea),
      bbox,
      geomTypes,
      faces,
    };
  });

  bodies.sort((a, b) => {
    if (a.faceCount !== b.faceCount) return a.faceCount - b.faceCount;
    if (a.volume !== b.volume) return a.volume - b.volume;
    for (let i = 0; i < 6; i += 1) {
      if (a.bbox[i] !== b.bbox[i]) return a.bbox[i]! - b.bbox[i]!;
    }
    return 0;
  });

  return {
    version: 1,
    bodyCount: bodies.length,
    bodies,
  };
}

function withinRelAbs(actual: number, expected: number, relTol: number, absTol: number): boolean {
  const diff = Math.abs(actual - expected);
  return diff <= Math.max(absTol, Math.abs(expected) * relTol);
}

function maxCoordDelta(a: readonly number[], b: readonly number[]): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = Math.abs(a[i]! - b[i]!);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function compareBody(
  label: string,
  actual: BodySignatureEntry,
  expected: BodySignatureEntry,
  tol: Required<BrepSignatureTolerance>,
): string[] {
  const diffs: string[] = [];
  if (actual.faceCount !== expected.faceCount) {
    diffs.push(`${label}: faceCount ${actual.faceCount} !== expected ${expected.faceCount}`);
  }
  if (actual.edgeCount !== expected.edgeCount) {
    diffs.push(`${label}: edgeCount ${actual.edgeCount} !== expected ${expected.edgeCount}`);
  }
  if (!withinRelAbs(actual.volume, expected.volume, tol.volumeRelTol, tol.volumeAbsTol)) {
    diffs.push(
      `${label}: volume ${actual.volume.toFixed(3)} !== expected ${expected.volume.toFixed(3)} (delta ${(actual.volume - expected.volume).toFixed(3)} mm³)`,
    );
  }
  if (!withinRelAbs(actual.surfaceArea, expected.surfaceArea, tol.areaRelTol, tol.areaAbsTol)) {
    diffs.push(
      `${label}: surfaceArea ${actual.surfaceArea.toFixed(3)} !== expected ${expected.surfaceArea.toFixed(3)} (delta ${(actual.surfaceArea - expected.surfaceArea).toFixed(3)} mm²)`,
    );
  }
  const bboxDelta = maxCoordDelta(actual.bbox, expected.bbox);
  if (bboxDelta > tol.coordTol) {
    diffs.push(
      `${label}: bbox drifted by ${bboxDelta.toFixed(3)} mm (actual [${actual.bbox.join(', ')}] vs expected [${expected.bbox.join(', ')}])`,
    );
  }
  const allTypes = new Set([...Object.keys(actual.geomTypes), ...Object.keys(expected.geomTypes)]);
  for (const t of [...allTypes].sort()) {
    const ac = actual.geomTypes[t] ?? 0;
    const ec = expected.geomTypes[t] ?? 0;
    if (ac !== ec) {
      diffs.push(`${label}: geomType "${t}" count ${ac} !== expected ${ec}`);
    }
  }

  // Per-face nearest-neighbor matching within each geomType bucket so symmetric faces
  // never cause false positives while any shifted/overhanging/sliver face is caught.
  const actualByType = new Map<string, FaceSignatureEntry[]>();
  const expectedByType = new Map<string, FaceSignatureEntry[]>();
  for (const f of actual.faces) {
    const list = actualByType.get(f.geomType) ?? [];
    list.push(f);
    actualByType.set(f.geomType, list);
  }
  for (const f of expected.faces) {
    const list = expectedByType.get(f.geomType) ?? [];
    list.push(f);
    expectedByType.set(f.geomType, list);
  }

  let faceDiffCount = 0;
  const MAX_FACE_DIFFS = 10;
  for (const t of [...allTypes].sort()) {
    const aList = actualByType.get(t) ?? [];
    const eList = expectedByType.get(t) ?? [];
    const used = new Array<boolean>(aList.length).fill(false);

    for (const ef of eList) {
      let bestIdx = -1;
      let bestScore = Infinity;
      for (let i = 0; i < aList.length; i += 1) {
        if (used[i]) continue;
        const af = aList[i]!;
        const cDist = Math.hypot(
          af.centroid[0] - ef.centroid[0],
          af.centroid[1] - ef.centroid[1],
          af.centroid[2] - ef.centroid[2],
        );
        const bDelta = maxCoordDelta(af.bbox, ef.bbox);
        const aDelta = Math.abs(af.area - ef.area);
        const score = cDist * 10 + bDelta * 10 + aDelta;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) {
        if (faceDiffCount < MAX_FACE_DIFFS) {
          diffs.push(
            `${label}: missing ${t} face (area=${ef.area.toFixed(3)}, centroid=[${ef.centroid.join(', ')}])`,
          );
        }
        faceDiffCount += 1;
        continue;
      }
      used[bestIdx] = true;
      const af = aList[bestIdx]!;
      const cDist = Math.hypot(
        af.centroid[0] - ef.centroid[0],
        af.centroid[1] - ef.centroid[1],
        af.centroid[2] - ef.centroid[2],
      );
      const bDelta = maxCoordDelta(af.bbox, ef.bbox);
      const areaOk = withinRelAbs(af.area, ef.area, tol.faceAreaRelTol, tol.faceAreaAbsTol);
      if (!areaOk || cDist > tol.coordTol || bDelta > tol.coordTol) {
        if (faceDiffCount < MAX_FACE_DIFFS) {
          diffs.push(
            `${label}: ${t} face drifted (area ${af.area.toFixed(3)} vs ${ef.area.toFixed(3)}, centroid Δ=${cDist.toFixed(3)} mm, bbox Δ=${bDelta.toFixed(3)} mm at [${ef.centroid.join(', ')}])`,
          );
        }
        faceDiffCount += 1;
      }
    }
    for (let i = 0; i < aList.length; i += 1) {
      if (used[i]) continue;
      const af = aList[i]!;
      if (faceDiffCount < MAX_FACE_DIFFS) {
        diffs.push(
          `${label}: unexpected extra ${t} face (area=${af.area.toFixed(3)}, centroid=[${af.centroid.join(', ')}])`,
        );
      }
      faceDiffCount += 1;
    }
  }
  if (faceDiffCount > MAX_FACE_DIFFS) {
    diffs.push(`${label}: ...and ${faceDiffCount - MAX_FACE_DIFFS} more face differences`);
  }

  return diffs;
}

export function compareBrepSignature(
  actual: BrepSignature,
  expected: BrepSignature,
  tolerance: BrepSignatureTolerance = {},
): BrepSignatureDiff {
  const tol: Required<BrepSignatureTolerance> = { ...DEFAULT_TOL, ...tolerance };
  const diffs: string[] = [];

  if (actual.bodyCount !== expected.bodyCount) {
    diffs.push(`bodyCount ${actual.bodyCount} !== expected ${expected.bodyCount}`);
    return { ok: false, diffs };
  }

  // Greedy nearest-body matching so two bodies with similar faceCounts don't swap.
  const used = new Array<boolean>(actual.bodies.length).fill(false);
  for (let ei = 0; ei < expected.bodies.length; ei += 1) {
    const eb = expected.bodies[ei]!;
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let ai = 0; ai < actual.bodies.length; ai += 1) {
      if (used[ai]) continue;
      const ab = actual.bodies[ai]!;
      const score =
        Math.abs(ab.faceCount - eb.faceCount) * 100 +
        Math.abs(ab.volume - eb.volume) +
        maxCoordDelta(ab.bbox, eb.bbox) * 10;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = ai;
      }
    }
    if (bestIdx < 0) continue;
    used[bestIdx] = true;
    diffs.push(...compareBody(`body[${ei}]`, actual.bodies[bestIdx]!, eb, tol));
  }

  return { ok: diffs.length === 0, diffs };
}

/**
 * Compare `solids` against a saved `.golden.json` B-Rep signature file.
 * Set `UPDATE_GOLDEN=1` in the environment to write/refresh the golden file.
 */
export function assertBrepGolden(
  solids: readonly TessellatedSolid[],
  goldenPath: string | URL,
  tolerance?: BrepSignatureTolerance,
): BrepSignature {
  const pathStr = goldenPath instanceof URL ? fileURLToPath(goldenPath) : goldenPath;
  const actual = computeBrepSignature(solids);
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(dirname(pathStr), { recursive: true });
    writeFileSync(pathStr, `${JSON.stringify(actual, null, 2)}\n`, 'utf8');
    return actual;
  }
  if (!existsSync(pathStr)) {
    throw new Error(
      `Missing B-Rep golden signature at ${pathStr}. Run with UPDATE_GOLDEN=1 to record it.`,
    );
  }
  const expected = JSON.parse(readFileSync(pathStr, 'utf8')) as BrepSignature;
  const diff = compareBrepSignature(actual, expected, tolerance);
  if (!diff.ok) {
    throw new Error(
      `B-Rep geometric signature regression (${diff.diffs.length} difference${diff.diffs.length === 1 ? '' : 's'}):\n  - ${diff.diffs.join('\n  - ')}`,
    );
  }
  return actual;
}
