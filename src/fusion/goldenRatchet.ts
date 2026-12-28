/**
 * Golden Walk Score Ratcheting.
 *
 * Compares a Fusion walk result against Fusion's ground-truth expectations (volume, face count,
 * body count, and optional 3D STEP IoU) and a persisted baseline in `golden-scores.json`:
 * - Fails if any metric regresses worse than the baseline.
 * - Passes and logs a clear improvement notice whenever a change gets closer to Fusion.
 * - With `UPDATE_GOLDEN_SCORES=1`, automatically ratchets baselines upward (never downward).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FusionManifest } from './manifest';
import type { WalkerRunReport } from './walkerEngine';

export interface GoldenScoreBaseline {
  /** Fusion ground-truth final volume (mm³) across all visible bodies. */
  targetVolumeMm3: number;
  /** Fusion ground-truth final face count across all visible bodies. */
  targetFaceCount: number;
  /** Minimum allowed volume match % (100 * (1 - |kerno - fusion| / fusion)). */
  minVolMatchPct: number;
  /** Maximum allowed absolute face-count difference from Fusion (`|kernoFaces - fusionFaces|`). */
  maxFaceDiff: number;
  /** Maximum allowed step errors. */
  maxErrors: number;
  /** Maximum allowed unsupported steps. */
  maxUnsupported: number;
  /** Optional minimum 3D STEP IoU % when STEP verification is available. */
  minStepIouPct?: number;
}

export type GoldenScoreStore = Record<string, GoldenScoreBaseline>;

export interface GoldenRatchetMetrics {
  volMatchPct: number;
  kernoVolumeMm3: number;
  targetVolumeMm3: number;
  faceDiff: number;
  kernoFaceCount: number;
  targetFaceCount: number;
  errors: number;
  unsupported: number;
  stepIouPct?: number;
}

const DEFAULT_SCORES_URL = new URL('./__fixtures__/golden-scores.json', import.meta.url);

function finalFusionTarget(manifest: FusionManifest): { volumeMm3: number; faceCount: number } | null {
  const exps = manifest.stepExpectations;
  if (!exps) return null;
  for (let i = manifest.steps.length - 1; i >= 0; i -= 1) {
    const step = manifest.steps[i]!;
    const list = exps[step.id] ?? exps[step.name];
    if (list && list.length > 0) {
      const volumeMm3 = list.reduce((acc, b) => acc + (b.volumeMm3 ?? 0), 0);
      const faceCount = list.reduce((acc, b) => acc + (b.faceCount ?? 0), 0);
      if (volumeMm3 > 0) return { volumeMm3, faceCount };
    }
  }
  return null;
}

export function measureGoldenMetrics(
  manifest: FusionManifest,
  report: WalkerRunReport,
  solids: ReadonlyArray<{ faces: ReadonlyArray<{ positions: Float32Array; indices: Uint32Array }> }>,
  stepIouPct?: number,
  fallbackTarget?: { volumeMm3: number; faceCount: number },
): GoldenRatchetMetrics {
  const target = finalFusionTarget(manifest) ?? fallbackTarget ?? null;
  const kernoFaceCount = solids.reduce((acc, s) => acc + s.faces.length, 0);
  // Compute exact closed-mesh signed volume from tessellated solids when volume isn't on report.solids
  let kernoVolumeMm3 = 0;
  for (const s of solids) {
    let vol6 = 0;
    for (const f of s.faces) {
      const p = f.positions;
      const idx = f.indices;
      for (let i = 0; i < idx.length; i += 3) {
        const a = idx[i]! * 3;
        const b = idx[i + 1]! * 3;
        const c = idx[i + 2]! * 3;
        const ax = p[a]!, ay = p[a + 1]!, az = p[a + 2]!;
        const bx = p[b]!, by = p[b + 1]!, bz = p[b + 2]!;
        const cx = p[c]!, cy = p[c + 1]!, cz = p[c + 2]!;
        vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      }
    }
    kernoVolumeMm3 += Math.abs(vol6) / 6;
  }
  const targetVolumeMm3 = target?.volumeMm3 ?? kernoVolumeMm3;
  const targetFaceCount = target?.faceCount ?? kernoFaceCount;
  const volMatchPct =
    targetVolumeMm3 > 0
      ? Math.max(0, 100 * (1 - Math.abs(kernoVolumeMm3 - targetVolumeMm3) / targetVolumeMm3))
      : 100;
  const faceDiff = Math.abs(kernoFaceCount - targetFaceCount);
  return {
    volMatchPct: Number(volMatchPct.toFixed(2)),
    kernoVolumeMm3: Number(kernoVolumeMm3.toFixed(2)),
    targetVolumeMm3: Number(targetVolumeMm3.toFixed(2)),
    faceDiff,
    kernoFaceCount,
    targetFaceCount,
    errors: report.errors,
    unsupported: report.unsupported,
    ...(stepIouPct !== undefined ? { stepIouPct: Number(stepIouPct.toFixed(2)) } : {}),
  };
}

export function assertGoldenScoreRatchet(
  designKey: string,
  manifest: FusionManifest,
  report: WalkerRunReport,
  solids: ReadonlyArray<{ faces: ReadonlyArray<{ positions: Float32Array; indices: Uint32Array }> }>,
  options?: { scoresUrl?: URL; stepIouPct?: number; stepTarget?: { volumeMm3: number; faceCount: number } },
): GoldenRatchetMetrics {
  const scoresPath = fileURLToPath(options?.scoresUrl ?? DEFAULT_SCORES_URL);
  const store: GoldenScoreStore = existsSync(scoresPath)
    ? (JSON.parse(readFileSync(scoresPath, 'utf8')) as GoldenScoreStore)
    : {};
  const baseline = store[designKey];
  const explicitTarget =
    options?.stepTarget ??
    (baseline ? { volumeMm3: baseline.targetVolumeMm3, faceCount: baseline.targetFaceCount } : undefined);
  const metrics = measureGoldenMetrics(
    manifest,
    report,
    solids,
    options?.stepIouPct,
    explicitTarget,
  );

  // When a real STEP target is supplied with UPDATE_GOLDEN_SCORES=1 and replaces a self-referenced
  // (non-STEP) baseline, re-seed against the real Fusion STEP ground truth cleanly.
  if (
    baseline &&
    options?.stepTarget &&
    process.env.UPDATE_GOLDEN_SCORES === '1' &&
    baseline.minStepIouPct === undefined
  ) {
    store[designKey] = {
      targetVolumeMm3: Number(options.stepTarget.volumeMm3.toFixed(2)),
      targetFaceCount: options.stepTarget.faceCount,
      minVolMatchPct: metrics.volMatchPct,
      maxFaceDiff: metrics.faceDiff,
      maxErrors: metrics.errors,
      maxUnsupported: metrics.unsupported,
      ...(metrics.stepIouPct !== undefined ? { minStepIouPct: metrics.stepIouPct } : {}),
    };
    writeFileSync(scoresPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    return metrics;
  }

  if (!baseline) {
    if (process.env.UPDATE_GOLDEN_SCORES === '1') {
      store[designKey] = {
        targetVolumeMm3: metrics.targetVolumeMm3,
        targetFaceCount: metrics.targetFaceCount,
        minVolMatchPct: metrics.volMatchPct,
        maxFaceDiff: metrics.faceDiff,
        maxErrors: metrics.errors,
        maxUnsupported: metrics.unsupported,
        ...(metrics.stepIouPct !== undefined ? { minStepIouPct: metrics.stepIouPct } : {}),
      };
      writeFileSync(scoresPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    }
    return metrics;
  }

  const regressions: string[] = [];
  if (metrics.errors > baseline.maxErrors) {
    regressions.push(`errors ${metrics.errors} > baseline ${baseline.maxErrors}`);
  }
  if (metrics.unsupported > baseline.maxUnsupported) {
    regressions.push(`unsupported ${metrics.unsupported} > baseline ${baseline.maxUnsupported}`);
  }
  if (metrics.volMatchPct < baseline.minVolMatchPct - 0.05) {
    regressions.push(
      `volMatch ${metrics.volMatchPct.toFixed(2)}% < baseline ${baseline.minVolMatchPct.toFixed(2)}% (Kerno ${metrics.kernoVolumeMm3} vs Fusion ${metrics.targetVolumeMm3} mm³)`,
    );
  }
  if (metrics.faceDiff > baseline.maxFaceDiff) {
    regressions.push(
      `faceDiff ${metrics.faceDiff} (${metrics.kernoFaceCount} vs Fusion ${metrics.targetFaceCount}) > baseline ${baseline.maxFaceDiff}`,
    );
  }
  if (
    baseline.minStepIouPct !== undefined &&
    metrics.stepIouPct !== undefined &&
    metrics.stepIouPct < baseline.minStepIouPct - 0.1
  ) {
    regressions.push(`STEP IoU ${metrics.stepIouPct.toFixed(2)}% < baseline ${baseline.minStepIouPct.toFixed(2)}%`);
  }

  if (regressions.length > 0) {
    throw new Error(`Golden score regression on "${designKey}": ${regressions.join('; ')}`);
  }

  const improvements: string[] = [];
  if (metrics.errors < baseline.maxErrors) {
    improvements.push(`errors ${baseline.maxErrors} -> ${metrics.errors}`);
  }
  if (metrics.unsupported < baseline.maxUnsupported) {
    improvements.push(`unsupported ${baseline.maxUnsupported} -> ${metrics.unsupported}`);
  }
  if (metrics.volMatchPct > baseline.minVolMatchPct + 0.05) {
    improvements.push(`volMatch ${baseline.minVolMatchPct.toFixed(2)}% -> ${metrics.volMatchPct.toFixed(2)}%`);
  }
  if (metrics.faceDiff < baseline.maxFaceDiff) {
    improvements.push(`faceDiff ${baseline.maxFaceDiff} -> ${metrics.faceDiff}`);
  }
  if (
    baseline.minStepIouPct !== undefined &&
    metrics.stepIouPct !== undefined &&
    metrics.stepIouPct > baseline.minStepIouPct + 0.1
  ) {
    improvements.push(`STEP IoU ${baseline.minStepIouPct.toFixed(2)}% -> ${metrics.stepIouPct.toFixed(2)}%`);
  }

  if (improvements.length > 0) {
    // eslint-disable-next-line no-console
    console.log(
      `[golden-ratchet] IMPROVED "${designKey}": ${improvements.join(', ')} (run UPDATE_GOLDEN_SCORES=1 to lock in new baseline)`,
    );
    if (process.env.UPDATE_GOLDEN_SCORES === '1') {
      store[designKey] = {
        ...baseline,
        targetVolumeMm3: metrics.targetVolumeMm3,
        targetFaceCount: metrics.targetFaceCount,
        minVolMatchPct: Math.max(baseline.minVolMatchPct, metrics.volMatchPct),
        maxFaceDiff: Math.min(baseline.maxFaceDiff, metrics.faceDiff),
        maxErrors: Math.min(baseline.maxErrors, metrics.errors),
        maxUnsupported: Math.min(baseline.maxUnsupported, metrics.unsupported),
        ...(metrics.stepIouPct !== undefined
          ? { minStepIouPct: Math.max(baseline.minStepIouPct ?? 0, metrics.stepIouPct) }
          : {}),
      };
      writeFileSync(scoresPath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
    }
  }

  return metrics;
}
