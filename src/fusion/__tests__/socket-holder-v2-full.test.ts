/**
 * Regression test generated from Fusion design "socket holder v2 scaled .0125" (steps 0..67).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertBrepGolden } from '../brepSignature';
import { FusionWalkerSession } from '../walkerEngine';

describe('Fusion regression: socket-holder-v2-full', () => {
  it('walks all steps without errors', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/socket-holder-v2-full.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.warnings).toBe(0);
    expect(report.applied).toBe(65);
    expect(report.solids).toHaveLength(1);
    assertBrepGolden(
      session.getSolids(),
      new URL('../__fixtures__/socket-holder-v2-full.golden.json', import.meta.url),
    );
  }, 180_000);
});
