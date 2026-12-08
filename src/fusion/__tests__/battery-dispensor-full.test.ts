/**
 * Regression test generated from Fusion design "Battery Dispensor" (steps 0..24).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertBrepGolden } from '../brepSignature';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: battery-dispensor-full', () => {
  it('walks all steps without errors', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/battery-dispensor-full.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.warnings).toBe(0);
    expect(report.applied).toBe(25);
    expect(report.solids).toHaveLength(1);
    // Exact face count matching Fusion 360 (no step notches on the front triangle walls).
    expect(report.solids[0].faceCount).toBe(29);
    assertBrepGolden(
      session.getSolids(),
      new URL('../__fixtures__/battery-dispensor-full.golden.json', import.meta.url),
    );
  }, 120_000);
});
