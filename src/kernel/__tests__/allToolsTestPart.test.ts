import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DocumentModel } from '../../core/document/types';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

describe('AllToolsTestPart.krno end-to-end solid benchmark & regression', () => {
  // Temporarily skipped: fixture uses the legacy thread geometry and will be re-recorded with the new thread tool.
  it.skip('regenerates all 48 features cleanly with fast Combine 1-4', async () => {
    const fixturePath = path.resolve(__dirname, 'fixtures/AllToolsTestPart.krno');
    const doc = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as DocumentModel;
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const res = regenerateDocument(doc, adapter, undefined, { bypassCache: true });

    const errors = res.features.filter((f) => f.status === 'error');
    expect(errors, errors.map((e) => `${e.id}: ${e.statusMessage ?? ''}`).join('; ')).toHaveLength(0);
    expect(res.solids).toHaveLength(1);

    const solid = res.solids[0]!;
    expect(solid.faces.length).toBe(504);
    expect(solid.edges.length).toBe(1407);
    expect(solid.volume).toBeCloseTo(89453.33, 0);

    // Guard against O(F^2) mergeSmoothSplits regressions on Combine 4 (was ~32s before focus-box + batch fuse).
    const combine4 = (res.stepTimings ?? []).find((t) => t.name === 'Combine 4');
    expect(combine4).toBeDefined();
    expect(combine4!.ms).toBeLessThan(10_000);
  }, 60_000);
});
