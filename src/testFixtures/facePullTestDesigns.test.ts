import { describe, expect, it } from 'vitest';
import { parseGcad } from '../core/document/format';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import '../solid/importEval';
import { FACE_PULL_TESTS, loadFacePullTestJson } from './facePullTestDesigns';

describe('facePullTestDesigns fixtures', () => {
  it('loads and evaluates every in-app test fixture cleanly', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    for (const meta of FACE_PULL_TESTS) {
      const json = await loadFacePullTestJson(meta.id, false);
      const doc = parseGcad(json);
      expect(doc.rollbackIndex).toBeNull();
      const res = regenerateDocument(doc, adapter);
      expect(res.solids, meta.id).toHaveLength(1);
      for (const report of res.features) {
        expect(
          report.status === 'ok' || report.status === 'warning',
          `${meta.id}:${report.id} failed (${report.statusMessage ?? ''})`,
        ).toBe(true);
      }

      const steppedJson = await loadFacePullTestJson(meta.id, true);
      const steppedDoc = parseGcad(steppedJson);
      expect(steppedDoc.rollbackIndex).toBe(meta.stepStartRollback);
    }
  }, 30000);
});
