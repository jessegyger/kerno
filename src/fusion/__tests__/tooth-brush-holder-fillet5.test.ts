/**
 * Regression test generated from Fusion design "Tooth Brush Holder" (steps 0..40).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertGoldenScoreRatchet } from '../goldenRatchet';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: tooth-brush-holder-fillet5', () => {
  it('walks all steps without errors and ratchets Fusion fidelity', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/tooth-brush-holder-fillet5.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(2);
    assertGoldenScoreRatchet('tooth-brush-holder-fillet5', session.manifest, report, session.getSolids());
  }, 120_000);
});
