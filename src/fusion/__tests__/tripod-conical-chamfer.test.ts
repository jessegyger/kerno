/**
 * Regression test generated from Fusion design "Tripod Gopro Mount" (steps 0..48).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertGoldenScoreRatchet } from '../goldenRatchet';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: tripod-conical-chamfer', () => {
  it('walks all steps without errors and ratchets Fusion fidelity', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/tripod-conical-chamfer.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(1);
    assertGoldenScoreRatchet('tripod-conical-chamfer', session.manifest, report, session.getSolids());
  }, 120_000);
});
