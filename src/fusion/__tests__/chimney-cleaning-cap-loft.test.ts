/**
 * Regression test generated from Fusion design "chimney_cleaning_cap" (steps 0..17).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertGoldenScoreRatchet } from '../goldenRatchet';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: chimney-cleaning-cap-loft', () => {
  it('walks all steps without errors and ratchets Fusion fidelity', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/chimney-cleaning-cap-loft.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(1);
    assertGoldenScoreRatchet('chimney-cleaning-cap-loft', session.manifest, report, session.getSolids());
  }, 120_000);
});
