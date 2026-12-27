import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FusionWalkerSession } from '../walkerEngine';
import { assertBrepGolden } from '../brepSignature';
import { SMLibKernelAdapter } from '../../kernel/adapter';

describe('Fusion regression: fisher-full', () => {
  it('walks all 56 steps without errors', async () => {
    const origCut = SMLibKernelAdapter.prototype.cut;
    let curStep = 0;
    let cutIdx = 0;
    const cutLogs: string[] = [];
    SMLibKernelAdapter.prototype.cut = function (this: any, shape: any, tool: any) {
      if (curStep === 40) {
        cutIdx++;
        const tb = (tool as any).bbox();
        const sVol = (shape as any).volume;
        const tVol = (tool as any).volume;
        try {
          const r: any = origCut.call(this, shape, tool);
          cutLogs.push(
            `[EX12 cut #${cutIdx}] OK valid=${r.isValid()} f=${[...r.faces()].length} e=${[...r.edges()].length} dVol=${(sVol - r.volume).toFixed(6)} tVol=${tVol.toFixed(6)} tMin=[${tb.min.x.toFixed(4)},${tb.min.y.toFixed(4)},${tb.min.z.toFixed(4)}]`,
          );
          return r;
        } catch (e: any) {
          cutLogs.push(
            `[EX12 cut #${cutIdx}] FAIL tVol=${tVol.toFixed(6)} tMin=[${tb.min.x.toFixed(4)},${tb.min.y.toFixed(4)},${tb.min.z.toFixed(4)}] err=${String(e?.message || e).slice(0, 90)}`,
          );
          throw e;
        }
      }
      return origCut.call(this, shape, tool);
    };
    const raw = JSON.parse(
      readFileSync(new URL('../__fixtures__/fisher-full.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);
    const trace: string[] = [];
    try {
      for (let i = 0; i < 56; i++) {
        curStep = i + 1;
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
    } finally {
      SMLibKernelAdapter.prototype.cut = origCut;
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
      console.error('=== EX12 cut logs ===\n' + cutLogs.join('\n'));
      console.error('=== fisher-full step trace ===\n' + trace.slice(37).join('\n'));
      throw err;
    }
  }, 240_000);
});
