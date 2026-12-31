import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import {
  computeCircPatternAnglesDeg,
  computeRectPatternTranslations,
} from '../kernel/pattern';
import { sketchTools, toolForFeature } from '../sketch/registry';
import './patternRect';
import './patternCirc';
import '../plugins/registry';
import { usePluginToolStore } from '../plugins/session';

describe('solid pattern math', () => {
  it('computes 1D and 2D rectangular pattern translations (spacing vs extent, symmetric)', () => {
    const oneD = computeRectPatternTranslations({
      dir1: [1, 0, 0],
      count1: 3,
      distance1: 20,
      spacingType1: 'spacing',
      directionType1: 'oneSide',
    });
    expect(oneD).toEqual([
      [20, 0, 0],
      [40, 0, 0],
    ]);

    const extent = computeRectPatternTranslations({
      dir1: [1, 0, 0],
      count1: 3,
      distance1: 20,
      spacingType1: 'extent',
      directionType1: 'oneSide',
    });
    expect(extent).toEqual([
      [10, 0, 0],
      [20, 0, 0],
    ]);

    const sym = computeRectPatternTranslations({
      dir1: [1, 0, 0],
      count1: 3,
      distance1: 15,
      spacingType1: 'spacing',
      directionType1: 'symmetric',
    });
    expect(sym).toEqual([
      [15, 0, 0],
      [-15, 0, 0],
    ]);

    const grid2x2 = computeRectPatternTranslations({
      dir1: [1, 0, 0],
      count1: 2,
      distance1: 30,
      spacingType1: 'spacing',
      directionType1: 'oneSide',
      dir2: [0, 1, 0],
      count2: 2,
      distance2: 25,
      spacingType2: 'spacing',
      directionType2: 'oneSide',
    });
    expect(grid2x2).toEqual([
      [0, 25, 0],
      [30, 0, 0],
      [30, 25, 0],
    ]);
  });

  it('computes circular pattern angles for full, partial, flip, and symmetric', () => {
    expect(computeCircPatternAnglesDeg(4, 'full', 360, false)).toEqual([90, 180, 270]);
    expect(computeCircPatternAnglesDeg(3, 'partial', 180, false)).toEqual([90, 180]);
    expect(computeCircPatternAnglesDeg(3, 'partial', 180, true)).toEqual([-90, -180]);
    expect(computeCircPatternAnglesDeg(3, 'symmetric', 120, false)).toEqual([60, -60]);
  });
});

describe('solid pattern tool registration & sessions', () => {
  beforeEach(() => {
    usePluginToolStore.getState().close();
    useDocumentStore.setState({ document: createNewDocument() });
  });

  it('registers patternRect3d and patternCirc3d in the Solid section with edit and highlight hooks', () => {
    const tools = sketchTools();
    const rectTool = tools.find((t) => t.id === 'patternRect3d');
    const circTool = tools.find((t) => t.id === 'patternCirc3d');

    expect(rectTool).toBeDefined();
    expect(rectTool?.label).toBe('Rectangular Pattern');
    expect(rectTool?.section).toBe('Solid');
    expect(rectTool?.family).toBe('solid');
    expect(rectTool?.icon).toBeTruthy();
    expect(toolForFeature('solid.patternRect')?.id).toBe('patternRect3d');

    expect(circTool).toBeDefined();
    expect(circTool?.label).toBe('Circular Pattern');
    expect(circTool?.section).toBe('Solid');
    expect(circTool?.family).toBe('solid');
    expect(circTool?.icon).toBeTruthy();
    expect(toolForFeature('solid.patternCirc')?.id).toBe('patternCirc3d');
  });

  it('commits and edits a solid.patternRect feature', () => {
    useDocumentStore.getState().dispatch({
      type: 'solid.patternRect',
      version: 1,
      params: {
        type: 'bodies',
        bodies: ['body_1'],
        axis1: { kind: 'datum', axis: 'x' },
        count1: '3',
        distance1: '25 mm',
        spacingType1: 'spacing',
        directionType1: 'oneSide',
        count2: '2',
        distance2: '20 mm',
        operation: 'newBody',
      },
    });
    const doc = useDocumentStore.getState().document;
    const feat = doc.features.find((f) => f.type === 'solid.patternRect');
    expect(feat).toBeDefined();
    // 3 * 2 - 1 = 5 new bodies
    expect(feat?.outputs?.bodies).toHaveLength(5);

    const edit = toolForFeature('solid.patternRect')?.edit;
    expect(edit).toBeTypeOf('function');
    edit!(feat!);
    expect(usePluginToolStore.getState().active).toBe(true);
    expect(usePluginToolStore.getState().pluginId).toBe('pattern-rect');
    expect(usePluginToolStore.getState().editingId).toBe(feat!.id);
    expect(usePluginToolStore.getState().values.count1).toBe(3);
    expect(usePluginToolStore.getState().values.count2).toBe(2);
    usePluginToolStore.getState().close();
    expect(usePluginToolStore.getState().active).toBe(false);
  });

  it('commits and edits a solid.patternCirc feature', () => {
    useDocumentStore.getState().dispatch({
      type: 'solid.patternCirc',
      version: 1,
      params: {
        type: 'bodies',
        bodies: ['body_1'],
        axis: { kind: 'datum', axis: 'z' },
        count: '6',
        patternType: 'full',
        angle: '360 deg',
        operation: 'newBody',
      },
    });
    const doc = useDocumentStore.getState().document;
    const feat = doc.features.find((f) => f.type === 'solid.patternCirc');
    expect(feat).toBeDefined();
    // 6 - 1 = 5 new bodies
    expect(feat?.outputs?.bodies).toHaveLength(5);

    const edit = toolForFeature('solid.patternCirc')?.edit;
    expect(edit).toBeTypeOf('function');
    edit!(feat!);
    expect(usePluginToolStore.getState().active).toBe(true);
    expect(usePluginToolStore.getState().pluginId).toBe('pattern-circ');
    expect(usePluginToolStore.getState().editingId).toBe(feat!.id);
    expect(usePluginToolStore.getState().values.count).toBe(6);
    usePluginToolStore.getState().close();
    expect(usePluginToolStore.getState().active).toBe(false);
  });
});
