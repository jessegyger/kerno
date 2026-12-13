/**
 * Regression test generated from Fusion design "Ethereum logo" (steps 0..25).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertBrepGolden } from '../brepSignature';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: ethereum-logo-full', () => {
  it('walks all steps without errors', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/ethereum-logo-full.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(4);
    assertBrepGolden(
      session.getSolids(),
      new URL('../__fixtures__/ethereum-logo-full.golden.json', import.meta.url),
    );
  }, 120_000);
});
