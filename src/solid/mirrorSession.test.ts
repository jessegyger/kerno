import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './mirror';
import '../plugins/registry';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument, type FeatureNode } from '../core/document/types';
import { useKernelStore } from '../kernel/client';
import { BUILTIN_MIRROR_PLUGIN_ID } from '../plugins/builtins/mirrorPlugin';
import { bodyValueForSolidId, usePluginToolStore } from '../plugins/session';
import { toolForFeature } from '../sketch/registry';
import type { MirrorPlaneRef } from './mirror';

function makeBoxFeature(id: string, body: string): FeatureNode {
  return {
    id,
    type: 'solid.extrude',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: {
      profiles: [],
      distance: '10',
      distance2: '0',
      span: 'one',
      operation: 'new',
      body,
    },
    refs: {},
  };
}

function makeLegacyMirrorFeature(
  id: string,
  options: {
    type?: 'bodies' | 'faces';
    bodies?: string[];
    faces?: { body: string; faceName: string; at: [number, number, number] }[];
    plane: MirrorPlaneRef;
    operation: 'join' | 'newBody';
    outputBodies?: string[];
  },
): FeatureNode {
  return {
    id,
    type: 'solid.mirror',
    typeVersion: 1,
    name: 'Mirror 1',
    suppressed: false,
    params: {
      type: options.type ?? 'bodies',
      bodies: options.bodies ?? [],
      faces: options.faces ?? [],
      plane: options.plane,
      operation: options.operation,
    },
    refs: {},
    ...(options.outputBodies ? { outputs: { bodies: options.outputBodies } } : {}),
  };
}

describe('Mirror plugin session, legacy solid.mirror compatibility, and timeline edit', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({ solids: [], previewSolids: null, previewError: null, previewCommitHeld: false });
    usePluginToolStore.getState().close();
  });

  it('registers legacy solid.mirror command and validates bodies/faces requirements', () => {
    const cmd = globalCommandRegistry.get('solid.mirror');
    expect(cmd).toBeDefined();

    const doc = createNewDocument('MirrorCmd');
    expect(() =>
      globalCommandRegistry.execute(doc, {
        type: 'solid.mirror',
        version: 1,
        params: {
          type: 'bodies',
          bodies: [],
          faces: [],
          plane: { kind: 'datum', datum: 'yz' },
          operation: 'join',
        },
      }),
    ).toThrow(/at least one body/i);

    expect(() =>
      globalCommandRegistry.execute(doc, {
        type: 'solid.mirror',
        version: 1,
        params: {
          type: 'faces',
          bodies: [],
          faces: [],
          plane: { kind: 'datum', datum: 'xy' },
          operation: 'join',
        },
      }),
    ).toThrow(/at least one face/i);

    const next = cmd!.execute(doc, {
      type: 'bodies',
      bodies: ['body_a', 'body_b'],
      faces: [],
      plane: { kind: 'datum', datum: 'yz' },
      operation: 'newBody',
    });
    expect(next.features).toHaveLength(1);
    expect(next.features[0].type).toBe('solid.mirror');
    expect(next.features[0].outputs?.bodies).toHaveLength(2);
    expect(Object.keys(next.bodies)).toHaveLength(2);
    expect(next.features[0].refs.plane).toEqual({ kind: 'datum', id: 'dat_plane_yz' });
  });

  it('opens Mirror plugin, supports body + plane pick, commit, and undo', () => {
    const doc = createNewDocument('MirrorSession');
    doc.bodies = {
      body_a: { id: 'body_a', name: 'Body 1', color: '#ded8ce', opacity: 1, visible: true },
    };
    doc.features = [makeBoxFeature('feat_box_a', 'body_a')];
    useDocumentStore.setState({ document: doc });

    const store = usePluginToolStore.getState();
    store.open(BUILTIN_MIRROR_PLUGIN_ID);
    expect(usePluginToolStore.getState().active).toBe(true);
    expect(usePluginToolStore.getState().pickMode).toEqual({ kind: 'bodies', inputId: 'bodies' });

    usePluginToolStore.getState().toggleBody('bodies', bodyValueForSolidId('body_a'));
    usePluginToolStore.getState().pickPlane({
      kind: 'datum',
      datum: 'yz',
      origin: [0, 0, 0],
      x: [0, 1, 0],
      y: [0, 0, 1],
      normal: [1, 0, 0],
    });
    usePluginToolStore.getState().setValue('operation', 'newBody');

    expect(usePluginToolStore.getState().commit()).toBe(true);
    expect(usePluginToolStore.getState().active).toBe(false);
    const afterCommit = useDocumentStore.getState().document;
    expect(afterCommit.features).toHaveLength(2);
    expect(afterCommit.features[1].type).toBe('plugin.feature');
    expect(afterCommit.features[1].params.pluginId).toBe(BUILTIN_MIRROR_PLUGIN_ID);

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
  });

  it('edits a legacy solid.mirror feature via the built-in Mirror plugin and restores rollback on cancel', () => {
    const doc = createNewDocument('MirrorLegacyEdit');
    doc.bodies = {
      body_a: { id: 'body_a', name: 'Body 1', color: '#ded8ce', opacity: 1, visible: true },
    };
    const mirrorFeat = makeLegacyMirrorFeature('feat_mirror_1', {
      type: 'bodies',
      bodies: ['body_a'],
      plane: { kind: 'datum', datum: 'yz' },
      operation: 'join',
    });
    doc.features = [makeBoxFeature('feat_box_a', 'body_a'), mirrorFeat];
    useDocumentStore.setState({ document: doc });

    const tool = toolForFeature('solid.mirror');
    expect(tool?.edit).toBeDefined();
    tool!.edit!(mirrorFeat);

    const state = usePluginToolStore.getState();
    expect(state.active).toBe(true);
    expect(state.pluginId).toBe(BUILTIN_MIRROR_PLUGIN_ID);
    expect(state.editingId).toBe('feat_mirror_1');
    expect(state.editingLegacyType).toBe('solid.mirror');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);

    state.close();
    expect(useDocumentStore.getState().document.rollbackIndex).toBeNull();
  });
});
