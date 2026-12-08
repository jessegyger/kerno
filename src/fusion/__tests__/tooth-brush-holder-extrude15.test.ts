/**
 * Regression test generated from Fusion design "Tooth Brush Holder" (steps 0..42).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertBrepGolden } from '../brepSignature';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: tooth-brush-holder-extrude15', () => {
  it('walks all steps without errors', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/tooth-brush-holder-extrude15.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(2);
    assertBrepGolden(
      session.getSolids(),
      new URL('../__fixtures__/tooth-brush-holder-extrude15.golden.json', import.meta.url),
    );
  }, 120_000);
});
