import { describe, expect, it } from 'vitest';
import { createNewDocument } from '../../core/document/types';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

describe('region extrudes', () => {
  it('extrudes the two outer parts of an overlap and leaves the middle out', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Outers');
    const left = [[0, 0], [10, 0], [10, 20], [0, 20]] as [number, number][];
    const right = [[20, 0], [30, 0], [30, 20], [20, 20]] as [number, number][];
    doc.features = [
      outlineSketchFeature('sk', [left, right], 'xy'),
      {
        id: 'ex',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [
            outlineProfileRef('sk', 0, left.length, 'xy'),
            outlineProfileRef('sk', 1, right.length, 'xy'),
          ],
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_a',
        },
        refs: {},
      },
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features.map((feature) => feature.statusMessage ?? feature.status)).toEqual(['ok', 'ok']);
    expect(result.solids.map((solid) => solid.bodyId)).toEqual(['body_a', 'body_a#2']);
    const volume = result.solids.reduce((sum, solid) => sum + solid.volume, 0);
    expect(volume).toBeGreaterThan(3900);
    expect(volume).toBeLessThan(4100);
  });

  it('extrudes the border around a hole as a pipe', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Pipe');
    const outer = [[0, 0], [30, 0], [30, 30], [0, 30]] as [number, number][];
    const hole = [[10, 10], [20, 10], [20, 20], [10, 20]] as [number, number][];
    doc.features = [
      outlineSketchFeature('sk', [outer, hole], 'xy'),
      {
        id: 'ex',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk', 0, outer.length, 'xy')],
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_a',
        },
        refs: {},
      },
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features[1].status).toBe('ok');
    expect(result.solids[0].volume).toBeGreaterThan(7900);
    expect(result.solids[0].volume).toBeLessThan(8100);
  });
});
