import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../kernel/features';
import './splitBody';
import './splitBodyEval';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { documentRecipeKey } from '../core/document/recipe';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../core/document/types';
import { completeTopoRef } from '../core/naming/topoRef';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { useKernelStore } from '../kernel/client';
import { regenerateDocument } from '../kernel/regen';
import { usePluginStore } from '../plugins/registry';
import { BUILTIN_SPLIT_BODY_PLUGIN_ID } from '../plugins/builtins/splitBodyPlugin';
import { bodyValueForSolidId, usePluginToolStore } from '../plugins/session';
import { toolForFeature } from '../sketch/registry';
import { highlightBody } from '../ui/bodyHighlight';
import { featureActions, runFeatureAction } from '../ui/featureMenu';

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

function makeSplitFeature(
  id: string,
  targetBodies: string[],
  datumId = 'dat_plane_xy',
  extendTool = true,
): FeatureNode {
  return {
    id,
    type: 'solid.splitBody',
    typeVersion: 1,
    name: 'Split Body 1',
    suppressed: false,
    params: {
      targetBodies,
      tool: { kind: 'datum', id: datumId },
      extendTool,
    },
    refs: {
      targetBodies: targetBodies.map((b) => ({ kind: 'body', id: b })),
      tool: { kind: 'datum', id: datumId },
    },
  };
}

describe('solid.splitBody command, plugin session, edit, kernel eval, and timeline highlight', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
    await usePluginStore.getState().initPlugins();
  });

  beforeEach(() => {
    useDocumentStore.getState().reset();
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({
      solids: [],
      previewSolids: null,
      previewError: null,
      previewCommitHeld: false,
    });
    usePluginToolStore.getState().close();
  });

  it('registers solid.splitBody command and executes with targetBodies, tool, and extendTool', () => {
    const cmd = globalCommandRegistry.get('solid.splitBody');
    expect(cmd).toBeDefined();

    const doc = createNewDocument('SplitCmd');
    const next = cmd!.execute(doc, {
      targetBodies: ['body_a', 'body_b', 'body_a'],
      tool: { kind: 'datum', id: 'dat_plane_xz' },
      extendTool: true,
    });
    expect(next.features).toHaveLength(1);
    expect(next.features[0].type).toBe('solid.splitBody');
    expect(next.features[0].params).toEqual({
      targetBodies: ['body_a', 'body_b'],
      tool: { kind: 'datum', id: 'dat_plane_xz' },
      extendTool: true,
    });
  });

  it('splits a box across XY plane into two equal bodies via the Split Body plugin', () => {
    const baseDoc: DocumentModel = {
      ...createNewDocument('SplitPlugin'),
      features: [
        {
          id: 'box_1',
          type: 'solid.box',
          typeVersion: 1,
          name: 'Box',
          suppressed: false,
          params: { width: '30mm', depth: '30mm', height: '30mm' },
          refs: {},
          status: 'ok',
        },
      ],
    };
    const probed = regenerateDocument(baseDoc, adapter);
    useDocumentStore.getState().reset(baseDoc);
    useKernelStore.setState({ solids: probed.solids });

    const store = usePluginToolStore.getState();
    store.open(BUILTIN_SPLIT_BODY_PLUGIN_ID);
    expect(usePluginToolStore.getState().active).toBe(true);
    expect(usePluginToolStore.getState().pickMode?.kind).toBe('bodies');

    // Pick sole body -> auto-advances to Splitting Tool (plane)
    store.toggleBody('bodies', bodyValueForSolidId('body_main'));
    expect(usePluginToolStore.getState().pickMode?.kind).toBe('plane');

    // Pick XY datum plane
    store.pickPlane({
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    });
    expect(usePluginToolStore.getState().pickMode).toBeNull();

    const beforeKey = documentRecipeKey(useDocumentStore.getState().document);
    expect(store.commit()).toBe(true);
    expect(usePluginToolStore.getState().active).toBe(false);

    const afterDoc = useDocumentStore.getState().document;
    expect(documentRecipeKey(afterDoc)).not.toBe(beforeKey);
    const built = regenerateDocument(afterDoc, adapter);
    expect(built.solids).toHaveLength(2);
    expect(built.solids[0]!.volume).toBeCloseTo(13500, 0);
    expect(built.solids[1]!.volume).toBeCloseTo(13500, 0);

    // Undo / redo
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
    useDocumentStore.getState().redo();
    expect(useDocumentStore.getState().document.features).toHaveLength(2);
  });

  it('splits a box across multiple intersecting planes (XZ + YZ) into 4 equal bodies in one feature', () => {
    const baseDoc: DocumentModel = {
      ...createNewDocument('SplitMultiPlane'),
      features: [
        {
          id: 'box_1',
          type: 'solid.box',
          typeVersion: 1,
          name: 'Box',
          suppressed: false,
          params: { width: '40mm', depth: '40mm', height: '20mm' },
          refs: {},
          status: 'ok',
        },
      ],
    };
    const probed = regenerateDocument(baseDoc, adapter);
    useDocumentStore.getState().reset(baseDoc);
    useKernelStore.setState({ solids: probed.solids });

    const store = usePluginToolStore.getState();
    store.open(BUILTIN_SPLIT_BODY_PLUGIN_ID);
    store.toggleBody('bodies', bodyValueForSolidId('body_main'));

    // Pick XZ plane first, then YZ plane second (multi-plane toggle)
    store.pickPlane({
      kind: 'datum',
      datum: 'xz',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 0, 1],
      normal: [0, -1, 0],
    });
    expect(usePluginToolStore.getState().pickMode).toBeNull();

    store.pickPlane(
      {
        kind: 'datum',
        datum: 'yz',
        origin: [0, 0, 0],
        x: [0, 1, 0],
        y: [0, 0, 1],
        normal: [1, 0, 0],
      },
      null,
      'plane',
    );
    expect(Array.isArray(usePluginToolStore.getState().values.plane)).toBe(true);
    expect((usePluginToolStore.getState().values.plane as unknown[]).length).toBe(2);

    expect(store.commit()).toBe(true);
    const built = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(built.solids).toHaveLength(4);
    for (const s of built.solids) {
      expect(s.volume).toBeCloseTo(8000, 0);
    }
  });

  it('detects a rolling-ball cylinder-to-plane fillet as an analytic torus in tessellation', () => {
    const baseDoc: DocumentModel = {
      ...createNewDocument('FilletTorusDetect'),
      features: [
        {
          id: 'box_1',
          type: 'solid.box',
          typeVersion: 1,
          name: 'Box',
          suppressed: false,
          params: { width: '60mm', depth: '60mm', height: '20mm' },
          refs: {},
          status: 'ok',
        },
        {
          id: 'cyl_1',
          type: 'solid.cylinder',
          typeVersion: 1,
          name: 'Boss',
          suppressed: false,
          params: {
            diameter: '20mm',
            height: '25mm',
            center: [0, 0, 5],
            operation: 'join',
          },
          refs: {},
          status: 'ok',
        },
      ],
    };
    const beforeFillet = regenerateDocument(baseDoc, adapter);
    expect(beforeFillet.solids).toHaveLength(1);
    const solid0 = beforeFillet.solids[0]!;
    // Find the circular edge where cylinder (radius 10) meets box top (z = 10)
    const seamEdge = solid0.edges.find((e) => {
      const pts = e.points;
      if (pts.length < 6) return false;
      const z0 = pts[2]!;
      const r0 = Math.hypot(pts[0]!, pts[1]!);
      return Math.abs(z0 - 10) < 0.1 && Math.abs(r0 - 10) < 0.2;
    });
    expect(seamEdge).toBeDefined();

    const withFillet: DocumentModel = {
      ...baseDoc,
      features: [
        ...baseDoc.features,
        {
          id: 'fillet_1',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet',
          suppressed: false,
          params: { radius: '4mm', body: solid0.bodyId },
          refs: {
            edges: [
              completeTopoRef({
                kind: 'topo',
                body: solid0.bodyId,
                name: seamEdge!.edgeName,
                signature: solid0.nameTable.edges.get(seamEdge!.edgeName)?.signature,
                policy: 'best',
              }),
            ],
          },
          status: 'ok',
        },
      ],
    };
    const afterFillet = regenerateDocument(withFillet, adapter);
    expect(afterFillet.solids).toHaveLength(1);
    const torusFaces = afterFillet.solids[0]!.faces.filter((f) => Boolean(f.torus));
    expect(torusFaces.length).toBeGreaterThanOrEqual(1);
    const t = torusFaces[0]!.torus!;
    expect(t.majorRadius).toBeCloseTo(14, 1);
    expect(t.minorRadius).toBeCloseTo(4, 1);
    expect(t.origin[2]).toBeCloseTo(14, 1);
  });

  it('supports Edit Feature on legacy solid.splitBody with rollback, update in place, cancel restore, and timeline highlight', () => {
    const split = makeSplitFeature('feat_split', ['body_a'], 'dat_plane_xy', true);
    const later = makeBoxFeature('feat_later', 'body_b');
    useDocumentStore.setState({
      document: {
        ...createNewDocument('EditSplit'),
        features: [makeBoxFeature('feat_a', 'body_a'), split, later],
      },
    });

    expect(featureActions(split).map((a) => a.label)).toEqual(['Edit Feature', 'Delete']);

    // Right-click Edit Feature rolls back to index 1 and loads selections & options
    runFeatureAction(split, 'edit');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);
    expect(usePluginToolStore.getState().active).toBe(true);
    expect(usePluginToolStore.getState().editingId).toBe('feat_split');
    expect(usePluginToolStore.getState().editingLegacyType).toBe('solid.splitBody');

    // Update tool & extendTool -> updates existing feature in place and returns to tip
    usePluginToolStore.getState().setValue('plane', {
      kind: 'datum',
      datum: 'yz',
      origin: [0, 0, 0],
      x: [0, 1, 0],
      y: [0, 0, 1],
      normal: [1, 0, 0],
    });
    usePluginToolStore.getState().setValue('extendTool', false);
    usePluginToolStore.getState().commit();

    const tip = useDocumentStore.getState().document;
    expect(tip.rollbackIndex).toBeNull();
    expect(tip.features.map((f) => f.id)).toEqual(['feat_a', 'feat_split', 'feat_later']);
    expect(tip.features[1].params).toEqual({
      targetBodies: ['body_a'],
      tool: { kind: 'datum', id: 'dat_plane_yz' },
      extendTool: false,
    });

    // Edit again and cancel -> restores tip without modifying feature
    runFeatureAction(tip.features[1], 'edit');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);
    usePluginToolStore.getState().setValue('extendTool', true);
    usePluginToolStore.getState().close();
    const afterCancel = useDocumentStore.getState().document;
    expect(afterCancel.rollbackIndex).toBeNull();
    expect(afterCancel.features[1].params.extendTool).toBe(false);

    // Timeline highlight lights split cut faces/edges owned by feat_split
    const tool = toolForFeature('solid.splitBody');
    expect(tool?.highlight).toBeTypeOf('function');
    const solids = [
      {
        bodyId: 'body_a',
        faces: [{ faceName: 'feat_a/cap.end' }, { faceName: 'feat_split/split.0.0.0' }],
        edges: [
          { edgeName: 'E{feat_a/cap.end | feat_a/side.0}' },
          { edgeName: 'E{feat_a/side.0 | feat_split/split.0.0.0}' },
        ],
      },
      {
        bodyId: 'body_a#2',
        faces: [{ faceName: 'feat_a/cap.start' }, { faceName: 'feat_split/split.0.1.0' }],
        edges: [{ edgeName: 'E{feat_a/side.0 | feat_split/split.0.1.0}' }],
      },
    ];
    expect(tool!.highlight!(tip.features[1], solids)).toEqual({
      faces: ['feat_split/split.0.0.0', 'feat_split/split.0.1.0'],
      edges: [
        'E{feat_a/side.0 | feat_split/split.0.0.0}',
        'E{feat_a/side.0 | feat_split/split.0.1.0}',
      ],
    });
    expect(highlightBody('body_a', solids).faces).toHaveLength(4);
  });
});
