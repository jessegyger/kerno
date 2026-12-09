import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { createNewDocument } from '../core/document/types';
import { globalCommandRegistry } from '../core/commands/registry';
import '../sketch/commands';
import '../solid/extrudeEval';
import '../solid/scaleEval';
import '../solid/scaleTool';

function runCmd(doc: ReturnType<typeof createNewDocument>, type: string, params: Record<string, unknown>) {
  return globalCommandRegistry.execute(doc, { type, version: 1, params });
}

describe('solid.scale', () => {
  it('scales a solid uniformly (2x) and non-uniformly (2x, 1x, 0.5x) about body center and origin', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Build a 10x10x10 cube at [0..10, 0..10, 0..10] (volume = 1000 mm^3)
    let doc = createNewDocument('Scale test');
    doc = runCmd(doc, 'sketch.create', { id: 'sk_1', plane: 'xy' });
    doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [0, 0], length: '10 mm', angle: '0 deg' });
    doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk_1', id: 'l2', plane: 'xy', start: [10, 0], length: '10 mm', angle: '90 deg' });
    doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk_1', id: 'l3', plane: 'xy', start: [10, 10], length: '10 mm', angle: '180 deg' });
    doc = runCmd(doc, 'sketch.addLine', { sketch: 'sk_1', id: 'l4', plane: 'xy', start: [0, 10], length: '10 mm', angle: '270 deg' });
    doc = runCmd(doc, 'solid.extrude', {
      id: 'ext_1',
      profiles: [{ sketch: 'sk_1', lines: ['l1', 'l2', 'l3', 'l4'] }],
      distance: '10 mm',
      span: 'one',
      operation: 'new',
    });

    const baseRegen = regenerateDocument(doc, adapter);
    expect(baseRegen.solids).toHaveLength(1);
    const bodyId = baseRegen.solids[0].bodyId;
    expect(baseRegen.solids[0].volume).toBeCloseTo(1000, 1);

    // 1. Uniform 2x scale -> volume = 8000 mm^3
    const uniformDoc = runCmd(doc, 'solid.scale', {
      id: 'scale_1',
      bodies: [bodyId],
      mode: 'uniform',
      factor: '2',
      anchor: 'center',
    });
    const uniformRegen = regenerateDocument(uniformDoc, adapter);
    expect(uniformRegen.features.find((f) => f.id === 'scale_1')?.status).toBe('ok');
    expect(uniformRegen.solids[0].volume).toBeCloseTo(8000, 1);

    // 2. Non-uniform [2, 1.5, 0.5] scale -> volume = 1000 * 2 * 1.5 * 0.5 = 1500 mm^3
    const nonUniformDoc = runCmd(doc, 'solid.scale', {
      id: 'scale_2',
      bodies: [bodyId],
      mode: 'nonUniform',
      sx: '2',
      sy: '1.5',
      sz: '0.5',
      anchor: 'origin',
    });
    const nonUniformRegen = regenerateDocument(nonUniformDoc, adapter);
    expect(nonUniformRegen.features.find((f) => f.id === 'scale_2')?.status).toBe('ok');
    expect(nonUniformRegen.solids[0].volume).toBeCloseTo(1500, 1);
  });
});
