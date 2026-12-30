import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { createNewDocument } from '../core/document/types';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import '../sketch/commands';
import '../solid/extrudeEval';
import '../solid/scaleEval';
import '../plugins/pluginEval';
import '../plugins/registry';
import { BUILTIN_SCALE_PLUGIN_ID } from '../plugins/builtins/scalePlugin';
import {
  bodyValueForSolidId,
  pluginScaleBodiesBoxAndAnchor,
  usePluginToolStore,
} from '../plugins/session';
import { toolForFeature } from '../sketch/registry';

function runCmd(doc: ReturnType<typeof createNewDocument>, type: string, params: Record<string, unknown>) {
  return globalCommandRegistry.execute(doc, { type, version: 1, params });
}

describe('Scale built-in plugin and legacy solid.scale compatibility', () => {
  it('scales a solid uniformly (2x) and non-uniformly (2x, 1.5x, 0.5x) via both legacy solid.scale and the Scale plugin', async () => {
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

    // 1. Legacy solid.scale uniform 2x -> volume = 8000 mm^3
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

    // 2. Built-in Scale plugin non-uniform [2, 1.5, 0.5] -> volume = 1500 mm^3
    const pluginDoc = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'scale_plugin_1',
          type: 'plugin.feature',
          typeVersion: 1,
          name: 'Scale 1',
          suppressed: false,
          params: {
            pluginId: BUILTIN_SCALE_PLUGIN_ID,
            pluginVersion: '1.0.0',
            pluginName: 'Scale',
            values: {
              mode: 'nonUniform',
              bodies: [{ bodyId, origin: [5, 5, 10], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] }],
              anchor: 'origin',
              point: null,
              factor: 1,
              sx: 2,
              sy: 1.5,
              sz: 0.5,
            },
          },
          refs: {},
          status: 'ok' as const,
        },
      ],
    };
    const pluginRegen = regenerateDocument(pluginDoc, adapter);
    expect(pluginRegen.features.find((f) => f.id === 'scale_plugin_1')?.status).toBe('ok');
    expect(pluginRegen.solids[0].volume).toBeCloseTo(1500, 1);
  });

  it('computes scale bounding box & anchor, supports plugin session commit, and edits legacy solid.scale features', () => {
    const boxSolid = {
      bodyId: 'body_1',
      faces: [
        {
          positions: new Float32Array([
            0, 0, 0,
            10, 0, 0,
            10, 20, 0,
            0, 20, 30,
          ]),
        },
      ],
    };

    const centerInfo = pluginScaleBodiesBoxAndAnchor(
      { bodies: [{ bodyId: 'body_1' }], anchor: 'center' },
      [boxSolid],
    );
    expect(centerInfo?.anchor).toEqual([5, 10, 15]);

    const pointInfo = pluginScaleBodiesBoxAndAnchor(
      { bodies: [{ bodyId: 'body_1' }], anchor: 'point', point: { point: [1, 2, 3], uv: [0, 0] } },
      [boxSolid],
    );
    expect(pointInfo?.anchor).toEqual([1, 2, 3]);

    // Session open -> pick body -> set factor -> commit
    const doc = createNewDocument('ScaleSession');
    doc.bodies = { body_1: { id: 'body_1', name: 'Body 1', color: '#ded8ce', opacity: 1, visible: true } };
    useDocumentStore.setState({ document: doc });

    usePluginToolStore.getState().open(BUILTIN_SCALE_PLUGIN_ID);
    expect(usePluginToolStore.getState().active).toBe(true);
    usePluginToolStore.getState().toggleBody('bodies', bodyValueForSolidId('body_1'));
    usePluginToolStore.getState().setValue('factor', 2);
    expect(usePluginToolStore.getState().commit()).toBe(true);
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
    expect(useDocumentStore.getState().document.features[0]?.params.pluginId).toBe(BUILTIN_SCALE_PLUGIN_ID);

    // Legacy solid.scale feature edits via Scale plugin
    const legacyFeat = runCmd(createNewDocument('LegacyScale'), 'solid.scale', {
      id: 'feat_legacy_scale',
      bodies: ['body_1'],
      mode: 'uniform',
      factor: '1.5',
      anchor: 'center',
    }).features[0]!;
    const tool = toolForFeature('solid.scale');
    expect(tool?.edit).toBeDefined();
    tool!.edit!(legacyFeat);
    expect(usePluginToolStore.getState().editingLegacyType).toBe('solid.scale');
    expect(usePluginToolStore.getState().values.factor).toBe(1.5);
    usePluginToolStore.getState().close();
  });
});
