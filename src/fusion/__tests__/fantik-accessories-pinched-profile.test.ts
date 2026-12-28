/**
 * Regression test generated from Fusion design "Fantik Accessories" (steps 0..6).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertGoldenScoreRatchet } from '../goldenRatchet';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: fantik-accessories-pinched-profile', () => {
  it('walks all steps without errors and ratchets Fusion fidelity', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/fantik-accessories-pinched-profile.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(1);
    assertGoldenScoreRatchet('fantik-accessories-pinched-profile', session.manifest, report, session.getSolids());
  }, 120_000);
});
