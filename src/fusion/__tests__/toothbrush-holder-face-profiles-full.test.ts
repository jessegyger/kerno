import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FusionWalkerSession } from '../walkerEngine';
import { assertBrepGolden } from '../brepSignature';

describe('Fusion regression: toothbrush-holder-face-profiles-full', () => {
  it('walks all steps without errors', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/toothbrush-holder-face-profiles-full.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBeGreaterThanOrEqual(1);
    assertBrepGolden(
      session.getSolids(),
      new URL('../__fixtures__/toothbrush-holder-face-profiles-full.golden.json', import.meta.url),
    );
  }, 60_000);
});
