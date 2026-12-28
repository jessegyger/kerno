/**
 * Regression test generated from Fusion design "Soap Holder" (steps 0..24).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertGoldenScoreRatchet } from '../goldenRatchet';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: soap-holder-full', () => {
  it('walks all steps without errors and ratchets Fusion fidelity', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/soap-holder-full.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run();

    expect(report.errors).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(1);
    assertGoldenScoreRatchet('soap-holder-full', session.manifest, report, session.getSolids());
  }, 120_000);
});
