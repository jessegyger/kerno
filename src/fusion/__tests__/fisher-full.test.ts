import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FusionWalkerSession } from '../walkerEngine';
import { assertBrepGolden } from '../brepSignature';

describe('Fusion regression: fisher-full', () => {
  it('walks all 56 steps without errors', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/fisher-full.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const report = session.run({ stopOnError: true });

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBe(3);
    assertBrepGolden(
      session.getSolids(),
      new URL('../__fixtures__/fisher-full.golden.json', import.meta.url),
    );
  }, 240_000);
});
