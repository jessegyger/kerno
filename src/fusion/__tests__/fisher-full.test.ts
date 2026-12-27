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
    const trace: string[] = [];
    for (let i = 0; i < 56; i++) {
      const r = session.stepNext();
      if (!r) break;
      const solids = session.getSolids();
      const summary = solids
        .map((s, idx) => `b${idx}:f${s.faces?.length ?? '?'}/e${s.edges?.length ?? '?'}`)
        .join(' ');
      trace.push(
        `Step ${i + 1} (${r.type} ${r.name}): ${r.status} ${r.elapsedMs}ms [${summary}]${r.message ? ` msg=${r.message}` : ''}`,
      );
    }
    const report = session.report();

    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.solids.length).toBe(3);
    try {
      assertBrepGolden(
        session.getSolids(),
        new URL('../__fixtures__/fisher-full.golden.json', import.meta.url),
      );
    } catch (err) {
      console.error('=== fisher-full step trace ===\n' + trace.join('\n'));
      throw err;
    }
  }, 240_000);
});
