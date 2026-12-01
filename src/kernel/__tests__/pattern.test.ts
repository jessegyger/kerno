import { beforeAll, describe, expect, it } from 'vitest';
import { createNewDocument } from '../../core/document/types';
import { globalCommandRegistry } from '../../core/commands/registry';
import '../../solid/patternRect';
import '../../solid/patternCirc';
import '../features';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

function docWithBox(width = 10, depth = 10, height = 10) {
  const doc = createNewDocument();
  doc.features.push({
    id: 'feat_box',
    type: 'solid.box',
    typeVersion: 1,
    name: 'Box1',
    suppressed: false,
    params: {
      width: `${width} mm`,
      depth: `${depth} mm`,
      height: `${height} mm`,
    },
    refs: {},
    outputs: { bodies: ['body_main'] },
  });
  doc.bodies['body_main'] = {
    id: 'body_main',
    name: 'Body 1',
    color: '#ded8ce',
    visible: true,
    opacity: 1,
  };
  return doc;
}

describe('solid pattern kernel regeneration', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('patterns a solid body in a 2x2 rectangular grid as new bodies', async () => {
    const base = docWithBox(10, 10, 10);
    const doc = globalCommandRegistry.execute(base, {
      type: 'solid.patternRect',
      version: 1,
      params: {
        type: 'bodies',
        bodies: ['body_main'],
        axis1: { kind: 'datum', axis: 'x' },
        count1: 2,
        distance1: '25 mm',
        spacingType1: 'spacing',
        directionType1: 'oneSide',
        axis2: { kind: 'datum', axis: 'y' },
        count2: 2,
        distance2: '30 mm',
        spacingType2: 'spacing',
        directionType2: 'oneSide',
        operation: 'newBody',
      },
    });

    const res = await regenerateDocument(doc, adapter);
    expect(res.error).toBeUndefined();
    expect(res.features.every((f) => f.status === 'ok')).toBe(true);
    expect(res.solids).toHaveLength(4);
    for (const s of res.solids) {
      expect(s.faces.length).toBe(6);
    }
  });

  it('joins touching rectangular patterned bodies into a single solid', async () => {
    const base = docWithBox(10, 10, 10);
    const doc = globalCommandRegistry.execute(base, {
      type: 'solid.patternRect',
      version: 1,
      params: {
        type: 'bodies',
        bodies: ['body_main'],
        axis1: { kind: 'datum', axis: 'x' },
        count1: 3,
        distance1: '10 mm',
        spacingType1: 'spacing',
        directionType1: 'oneSide',
        count2: 1,
        distance2: '0 mm',
        operation: 'join',
      },
    });

    const res = await regenerateDocument(doc, adapter);
    expect(res.error).toBeUndefined();
    expect(res.features.every((f) => f.status === 'ok')).toBe(true);
    expect(res.solids).toHaveLength(1);
  });

  it('patterns a solid body circularly around an off-center Z axis (4x full)', async () => {
    const base = docWithBox(10, 10, 10);
    const doc = globalCommandRegistry.execute(base, {
      type: 'solid.patternCirc',
      version: 1,
      params: {
        type: 'bodies',
        bodies: ['body_main'],
        axis: {
          kind: 'edge',
          body: 'body_main',
          edgeName: 'test_axis',
          start: [25, 0, 0],
          end: [25, 0, 10],
        },
        count: 4,
        patternType: 'full',
        angle: '360 deg',
        operation: 'newBody',
      },
    });

    const res = await regenerateDocument(doc, adapter);
    expect(res.error).toBeUndefined();
    expect(res.features.every((f) => f.status === 'ok')).toBe(true);
    expect(res.solids).toHaveLength(4);
    for (const s of res.solids) {
      expect(s.faces.length).toBe(6);
    }
  });

  it('patterns a solid body circularly with symmetric distribution', async () => {
    const base = docWithBox(8, 8, 8);
    const doc = globalCommandRegistry.execute(base, {
      type: 'solid.patternCirc',
      version: 1,
      params: {
        type: 'bodies',
        bodies: ['body_main'],
        axis: {
          kind: 'edge',
          body: 'body_main',
          edgeName: 'test_axis',
          start: [25, 0, 0],
          end: [25, 0, 10],
        },
        count: 3,
        patternType: 'symmetric',
        angle: '120 deg',
        operation: 'newBody',
      },
    });

    const res = await regenerateDocument(doc, adapter);
    expect(res.error).toBeUndefined();
    expect(res.features.every((f) => f.status === 'ok')).toBe(true);
    expect(res.solids).toHaveLength(3);
  });
});
