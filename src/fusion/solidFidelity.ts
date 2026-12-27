/**
 * Computes exact triangle-mesh volume, surface area, bounding box, and face/edge
 * counts for Kerno TessellatedSolids and compares them against Fusion 360's
 * recorded `resultBodies` at each timeline step.
 */
import type { TessellatedSolid } from '../kernel/adapter';
import type { FusionBodyExpectation } from './manifest';

export interface SolidMetrics {
  bodyId: string;
  volumeMm3: number;
  areaMm2: number;
  bbox: [number, number, number, number, number, number];
  centroid: [number, number, number];
  centerOfMass: [number, number, number];
  faceCount: number;
  edgeCount: number;
}

export interface StepFidelityResult {
  /** 0..100 overall geometric agreement percentage (100 = identical). */
  matchPct: number;
  /** Human-readable tooltip comparing Kerno vs Fusion metrics. */
  detail: string;
}

export function measureTessellatedSolid(solid: TessellatedSolid): SolidMetrics {
  let signedVol6 = 0;
  let comX24 = 0;
  let comY24 = 0;
  let comZ24 = 0;
  let area2 = 0;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const face of solid.faces) {
    const pos = face.positions;
    const idx = face.indices;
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
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const i0 = idx[t]! * 3;
      const i1 = idx[t + 1]! * 3;
      const i2 = idx[t + 2]! * 3;
      const ax = pos[i0]!;
      const ay = pos[i0 + 1]!;
      const az = pos[i0 + 2]!;
      const bx = pos[i1]!;
      const by = pos[i1 + 1]!;
      const bz = pos[i1 + 2]!;
      const cx = pos[i2]!;
      const cy = pos[i2 + 1]!;
      const cz = pos[i2 + 2]!;

      // Signed volume contribution: a · (b × c)
      const dv6 =
        ax * (by * cz - bz * cy) +
        ay * (bz * cx - bx * cz) +
        az * (bx * cy - by * cx);
      signedVol6 += dv6;
      comX24 += dv6 * (ax + bx + cx);
      comY24 += dv6 * (ay + by + cy);
      comZ24 += dv6 * (az + bz + cz);

      // Triangle area * 2: |(b - a) × (c - a)|
      const abx = bx - ax;
      const aby = by - ay;
      const abz = bz - az;
      const acx = cx - ax;
      const acy = cy - ay;
      const acz = cz - az;
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      area2 += Math.hypot(nx, ny, nz);
    }
  }

  if (!Number.isFinite(minX)) {
    minX = minY = minZ = maxX = maxY = maxZ = 0;
  }

  const volumeMm3 = Math.abs(signedVol6) / 6;
  const centroid: [number, number, number] = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  const centerOfMass: [number, number, number] =
    Math.abs(signedVol6) > 1e-9
      ? [comX24 / (4 * signedVol6), comY24 / (4 * signedVol6), comZ24 / (4 * signedVol6)]
      : centroid;

  return {
    bodyId: solid.bodyId,
    volumeMm3,
    areaMm2: area2 / 2,
    bbox: [minX, minY, minZ, maxX, maxY, maxZ],
    centroid,
    centerOfMass,
    faceCount: solid.faces.length,
    edgeCount: solid.edges.length,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function fmtNum(v: number): string {
  return Math.round(v).toLocaleString('en-US');
}

/**
 * Compares Kerno's current solids against Fusion's `resultBodies` for a step.
 * Matches each Fusion body to its closest Kerno body by bbox centroid, then
 * combines volume (60%), surface area (25%), and bounding-box corner agreement (15%).
 */
export function computeStepFidelity(
  solids: TessellatedSolid[],
  expected: FusionBodyExpectation[] | undefined,
): StepFidelityResult | null {
  if (!expected || expected.length === 0) return null;
  const validExp = expected.filter(
    (b) => typeof b.volumeMm3 === 'number' && Number.isFinite(b.volumeMm3) && b.volumeMm3 > 0,
  );
  if (validExp.length === 0) return null;
  if (solids.length === 0) {
    return {
      matchPct: 0,
      detail: `No Kerno solid built (Fusion expects ${validExp.length} ${validExp.length === 1 ? 'body' : 'bodies'})`,
    };
  }

  const measured = solids.map(measureTessellatedSolid);

  // Match each Fusion resultBody to the closest Kerno solid
  const used = new Set<number>();
  let totalWeight = 0;
  let weightedScore = 0;
  let kernoVolSum = 0;
  let fusionVolSum = 0;
  let kernoAreaSum = 0;
  let fusionAreaSum = 0;
  let kernoFaceSum = 0;
  let fusionFaceSum = 0;
  let kernoEdgeSum = 0;
  let fusionEdgeSum = 0;
  let hasFaceCounts = false;

  for (const exp of validExp) {
    const expVol = exp.volumeMm3!;
    fusionVolSum += expVol;
    if (typeof exp.areaMm2 === 'number') fusionAreaSum += exp.areaMm2;
    if (typeof exp.faceCount === 'number') {
      fusionFaceSum += exp.faceCount;
      hasFaceCounts = true;
    }
    if (typeof exp.edgeCount === 'number') fusionEdgeSum += exp.edgeCount;

    const expCenter: [number, number, number] | null = exp.bbox
      ? [(exp.bbox[0] + exp.bbox[3]) / 2, (exp.bbox[1] + exp.bbox[4]) / 2, (exp.bbox[2] + exp.bbox[5]) / 2]
      : null;

    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < measured.length; i++) {
      if (used.has(i)) continue;
      const m = measured[i]!;
      const cDist = expCenter
        ? Math.hypot(m.centroid[0] - expCenter[0], m.centroid[1] - expCenter[1], m.centroid[2] - expCenter[2])
        : 0;
      const vRel = Math.abs(m.volumeMm3 - expVol) / Math.max(expVol, 1);
      const score = cDist + vRel * 25;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) {
      totalWeight += expVol;
      continue;
    }
    used.add(bestIdx);
    const m = measured[bestIdx]!;
    kernoVolSum += m.volumeMm3;
    kernoAreaSum += m.areaMm2;
    kernoFaceSum += m.faceCount;
    kernoEdgeSum += m.edgeCount;

    const volMatch = 1 - Math.abs(m.volumeMm3 - expVol) / Math.max(m.volumeMm3, expVol, 1);
    const areaMatch =
      typeof exp.areaMm2 === 'number' && exp.areaMm2 > 0
        ? 1 - Math.abs(m.areaMm2 - exp.areaMm2) / Math.max(m.areaMm2, exp.areaMm2, 1)
        : volMatch;

    let bboxMatch = 1;
    let diag = 1;
    if (exp.bbox) {
      diag = Math.hypot(
        exp.bbox[3] - exp.bbox[0],
        exp.bbox[4] - exp.bbox[1],
        exp.bbox[5] - exp.bbox[2],
      );
      let maxDiff = 0;
      for (let k = 0; k < 6; k++) {
        maxDiff = Math.max(maxDiff, Math.abs(m.bbox[k]! - exp.bbox[k]!));
      }
      bboxMatch = 1 - clamp(maxDiff / Math.max(diag, 1), 0, 1);
    }

    let comMatch = 1;
    if (exp.centerOfMass) {
      const comDist = Math.hypot(
        m.centerOfMass[0] - exp.centerOfMass[0],
        m.centerOfMass[1] - exp.centerOfMass[1],
        m.centerOfMass[2] - exp.centerOfMass[2],
      );
      // Penalize shifted holes/cutouts: 10% of part diagonal COM shift => 0.0 COM score
      comMatch = 1 - clamp(comDist / Math.max(diag * 0.1, 1), 0, 1);
    }

    const bodyScore = exp.centerOfMass
      ? clamp(0.45 * volMatch + 0.2 * areaMatch + 0.15 * bboxMatch + 0.2 * comMatch, 0, 1)
      : clamp(0.6 * volMatch + 0.25 * areaMatch + 0.15 * bboxMatch, 0, 1);
    weightedScore += bodyScore * expVol;
    totalWeight += expVol;
  }

  const rawPct = totalWeight > 0 ? (weightedScore / totalWeight) * 100 : 0;
  const matchPct = Math.round(clamp(rawPct, 0, 100) * 10) / 10;

  const volDiffPct = fusionVolSum > 0 ? (Math.abs(kernoVolSum - fusionVolSum) / fusionVolSum) * 100 : 0;
  const parts: string[] = [
    `Vol: ${fmtNum(kernoVolSum)} vs ${fmtNum(fusionVolSum)} mm³ (${volDiffPct.toFixed(1)}% diff)`,
  ];
  if (fusionAreaSum > 0) {
    parts.push(`Area: ${fmtNum(kernoAreaSum)} vs ${fmtNum(fusionAreaSum)} mm²`);
  }
  if (hasFaceCounts) {
    parts.push(`Faces: ${kernoFaceSum} vs ${fusionFaceSum}`);
    parts.push(`Edges: ${kernoEdgeSum} vs ${fusionEdgeSum}`);
  }
  return { matchPct, detail: parts.join(' · ') };
}
