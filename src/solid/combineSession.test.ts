import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './combine';
import '../plugins/registry';
import '../plugins/pluginEval';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument, type FeatureNode } from '../core/document/types';
import { useKernelStore } from '../kernel/client';
import { toolForFeature } from '../sketch/registry';
import { bodyValueForSolidId, usePluginToolStore } from '../plugins/session';

function makeCombineFeature(
  id: string,
  operation: 'join' | 'cut' | 'intersect',
  targetBodies: string[],
  toolBodies: string[],
  keepTools: boolean,
): FeatureNode {
  return {
    id,
    type: 'solid.combine',
    typeVersion: 1,
    name: 'Combine 1',
    suppressed: false,
    params: { operation, targetBodies, toolBodies, keepTools },
    refs: {
      targetBodies: targetBodies.map((b) => ({ kind: 'body', id: b })),
      toolBodies: toolBodies.map((b) => ({ kind: 'body', id: b })),
    },
  };
}

describe('solid.combine command and built-in Combine plugin session', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({ solids: [], previewSolids: null, previewError: null, previewCommitHeld: false });
    usePluginToolStore.getState().close();
  });

  it('registers solid.combine command and rejects overlapping target/tool body IDs', () => {
    const cmd = globalCommandRegistry.get('solid.combine');
    expect(cmd).toBeDefined();

    const doc = createNewDocument('CombineCmd');
    expect(() =>
      globalCommandRegistry.execute(doc, {
        type: 'solid.combine',
        version: 1,
        params: {
          operation: 'join',
          targetBodies: ['body_a'],
          toolBodies: ['body_a'],
          keepTools: false,
        },
      }),
    ).toThrow(/both target and tool/i);

    const next = cmd!.execute(doc, {
      operation: 'cut',
      targetBodies: ['body_a', 'body_b'],
      toolBodies: ['body_c'],
      keepTools: true,
    });
    expect(next.features).toHaveLength(1);
    expect(next.features[0]!.type).toBe('solid.combine');
    expect(next.features[0]!.params).toEqual({
      operation: 'cut',
      targetBodies: ['body_a', 'body_b'],
      toolBodies: ['body_c'],
      keepTools: true,
    });
  });

  it('enforces single-target selection, auto-advances to Tools, rejects overlap, and supports Cut Clearance', () => {
    const store = usePluginToolStore.getState();
    store.open('combine');
    expect(usePluginToolStore.getState().active).toBe(true);
    expect(usePluginToolStore.getState().pluginId).toBe('combine');
    expect(usePluginToolStore.getState().pickMode).toEqual({ kind: 'body', inputId: 'target' });
    expect(usePluginToolStore.getState().values.operation).toBe('join');
    expect(usePluginToolStore.getState().values.keepTools).toBe(false);

    // Step 1: Picking target advances directly to multi-body Tools picking
    store.pickBody('target', bodyValueForSolidId('body_1'));
    expect((usePluginToolStore.getState().values.target as { bodyId: string }).bodyId).toBe('body_1');
    expect(usePluginToolStore.getState().pickMode).toEqual({ kind: 'bodies', inputId: 'tools' });

    // Trying to pick target as tool is rejected
    store.toggleBody('tools', bodyValueForSolidId('body_1'));
    expect(usePluginToolStore.getState().values.tools).toEqual([]);
    expect(usePluginToolStore.getState().error).toMatch(/target/i);

    // Multi-tool picking works cleanly
    store.toggleBody('tools', bodyValueForSolidId('body_2'));
    store.toggleBody('tools', bodyValueForSolidId('body_3'));
    expect((usePluginToolStore.getState().values.tools as { bodyId: string }[]).map((b) => b.bodyId)).toEqual([
      'body_2',
      'body_3',
    ]);

    // Switching to Cut + Clearance + Pick Faces activates clearanceFaces picking
    store.setValue('operation', 'cut');
    store.setValue('clearanceEnabled', true);
    store.setValue('clearanceScope', 'faces');
    expect(usePluginToolStore.getState().pickMode).toEqual({ kind: 'faces', inputId: 'clearanceFaces' });

    // Rejects clearance faces on target body
    store.toggleFace('clearanceFaces', {
      bodyId: 'body_1',
      faceName: 'box.top',
      origin: [0, 0, 10],
      normal: [0, 0, 1],
      x: [1, 0, 0],
      y: [0, 1, 0],
    });
    expect(usePluginToolStore.getState().error).toMatch(/tool/i);

    // Accepts clearance faces on tool body and prunes them when tool is removed
    store.toggleFace('clearanceFaces', {
      bodyId: 'body_2',
      faceName: 'box.top',
      origin: [0, 0, 10],
      normal: [0, 0, 1],
      x: [1, 0, 0],
      y: [0, 1, 0],
    });
    expect((usePluginToolStore.getState().values.clearanceFaces as unknown[]).length).toBe(1);
    store.toggleBody('tools', bodyValueForSolidId('body_2'));
    expect((usePluginToolStore.getState().values.clearanceFaces as unknown[]).length).toBe(0);
  });

  it('registers Combine plugin for legacy solid.combine timeline editing', () => {
    const feat = makeCombineFeature('feat_comb', 'cut', ['body_1'], ['body_2'], true);
    const tool = toolForFeature('solid.combine');
    expect(tool?.id).toBe('combine');

    useDocumentStore.getState().reset({
      ...createNewDocument('CombineEdit'),
      features: [feat],
    });
    usePluginToolStore.getState().edit(feat);
    const state = usePluginToolStore.getState();
    expect(state.active).toBe(true);
    expect(state.editingId).toBe('feat_comb');
    expect(state.editingLegacyType).toBe('solid.combine');
    expect(state.values.operation).toBe('cut');
    expect(state.values.keepTools).toBe(true);
    expect((state.values.target as { bodyId: string }).bodyId).toBe('body_1');
    expect((state.values.tools as { bodyId: string }[]).map((b) => b.bodyId)).toEqual(['body_2']);
  });
});
