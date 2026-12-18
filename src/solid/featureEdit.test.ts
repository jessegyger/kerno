import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/extrudeTool';
import '../solid/filletTool';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument, FeatureNode, GeomSignature } from '../core/document/types';
import { documentLoops, documentLoopsForEdit } from '../sketch/loops';
import { toolForFeature } from '../sketch/registry';
import { regionKeysOf, useSelectionStore } from '../session/selection';
import { useSketchStore } from '../sketch/store';
import { useFilletStore } from '../solid/filletSession';
import { useExtrudeStore } from '../solid/session';
import { topoEdgeRef } from '../solid/fillet';
import { allBodiesCenter, bodyCenter, highlightBody } from '../ui/bodyHighlight';
import { featureActions, runFeatureAction } from '../ui/featureMenu';
import { modelEdgeStyle, solidFaceStyle } from '../viewport/faceStyle';
import { useKernelStore } from '../kernel/client';

const blank: GeomSignature = {
  entity: 'edge',
  geomType: 'line',
  frame: [0, 0, 0],
  centroid: [0, 0, 0],
  size: 1,
  bbox: [0, 0, 0, 1, 1, 1],
  neighborNames: [],
};

function feature(partial: Pick<FeatureNode, 'id' | 'type' | 'name'> & { params?: FeatureNode['params']; refs?: FeatureNode['refs']; visible?: boolean }): FeatureNode {
  return {
    id: partial.id,
    type: partial.type,
    typeVersion: 1,
    name: partial.name,
    suppressed: false,
    ...(partial.visible === false ? { visible: false } : {}),
    params: partial.params ?? {},
    refs: partial.refs ?? {},
  };
}

function square(id: string, visible = true): FeatureNode {
  return feature({
    id,
    type: 'sketch',
    name: id,
    visible: visible ? undefined : false,
    params: {
      plane: 'xy',
      lines: [
        { id: `${id}a`, start: [0, 0], length: '10', angle: '0 deg' },
        { id: `${id}b`, start: [10, 0], length: '10', angle: '90 deg' },
        { id: `${id}c`, start: [10, 10], length: '10', angle: '180 deg' },
        { id: `${id}d`, start: [0, 10], length: '10', angle: '270 deg' },
      ],
    },
  });
}

describe('feature edit and the two hovers', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({ solids: [] });
    useSelectionStore.getState().clear();
    useFilletStore.getState().close();
    useExtrudeStore.setState({
      active: false,
      editingId: null,
      editSketchIds: [],
      distance: '',
      distance2: '',
      span: 'one',
      operation: 'new',
      operationLocked: false,
      reversed: false,
      distanceTyped: false,
      face: null,
      error: null,
    });
    useSketchStore.setState({ mode: 'idle', tool: 'line', plane: null, sketchId: null, draft: [] } as never);
  });

  it('offers Edit Feature from the tool and does not offer Hide', () => {
    const fillet = feature({ id: 'feat_f', type: 'solid.fillet', name: 'Fillet 1' });
    const extrude = feature({ id: 'feat_e', type: 'solid.extrude', name: 'Extrude 1' });
    const sketch = feature({ id: 'sk', type: 'sketch', name: 'Sketch 1' });
    const plain = feature({ id: 'box', type: 'solid.box', name: 'Box' });
    expect(featureActions(fillet).map((action) => action.label)).toEqual(['Edit Feature', 'Delete']);
    expect(featureActions(extrude).map((action) => action.label)).toEqual(['Edit Feature', 'Delete']);
    expect(featureActions(sketch).map((action) => action.label)).toEqual(['Edit Sketch', 'Delete Sketch']);
    expect(featureActions(plain).map((action) => action.label)).toEqual(['Delete']);
    for (const item of [fillet, extrude, sketch, plain]) {
      expect(featureActions(item).some((action) => /hide|show/i.test(action.label))).toBe(false);
    }
    expect(toolForFeature('solid.fillet')?.edit).toBeTypeOf('function');
    expect(toolForFeature('solid.extrude')?.highlight).toBeTypeOf('function');
    expect(toolForFeature('solid.box')).toBeUndefined();
  });

  it('rolls a fillet back for edit and commit returns to the tip with one fillet', () => {
    const fillet = feature({
      id: 'feat_f',
      type: 'solid.fillet',
      name: 'Fillet 1',
      params: { radius: '4mm' },
      refs: { edges: [topoEdgeRef('body_main', 'E{a | b}', blank)] },
    });
    const later = square('sk_later');
    useDocumentStore.setState({
      document: { ...createNewDocument('Part'), features: [square('sk_base'), fillet, later] },
    });
    runFeatureAction(fillet, 'edit');
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);
    expect(useFilletStore.getState().active).toBe(true);
    expect(useFilletStore.getState().radius).toBe('4mm');
    expect(useFilletStore.getState().edges).toHaveLength(1);
    useFilletStore.getState().setRadius('9', 'type');
    useFilletStore.getState().commit();
    const tip = useDocumentStore.getState().document;
    expect(tip.rollbackIndex).toBeNull();
    const fillets = tip.features.filter((item) => item.type === 'solid.fillet');
    expect(fillets).toHaveLength(1);
    expect(fillets[0].id).toBe('feat_f');
    expect(fillets[0].params.radius).toEqual({ expr: '9', unit: 'length' });
    expect(tip.features.map((item) => item.id)).toEqual(['sk_base', 'feat_f', 'sk_later']);
  });

  it('cancel of a fillet edit returns to the tip and keeps the radius', () => {
    const fillet = feature({
      id: 'feat_f',
      type: 'solid.fillet',
      name: 'Fillet 1',
      params: { radius: '4mm' },
      refs: { edges: [topoEdgeRef('body_main', 'E{a | b}', blank)] },
    });
    useDocumentStore.setState({
      document: { ...createNewDocument('Part'), features: [square('sk_base'), fillet] },
    });
    useFilletStore.getState().edit(fillet);
    expect(useDocumentStore.getState().document.rollbackIndex).not.toBeNull();
    useFilletStore.getState().close();
    const tip = useDocumentStore.getState().document;
    expect(tip.rollbackIndex).toBeNull();
    expect(tip.features[1].params.radius).toBe('4mm');
    expect(useFilletStore.getState().active).toBe(false);
  });

  it('timeline hover uses the tool and lights that fillet, not the other one', () => {
    const solids = [
      {
        bodyId: 'body_a',
        faces: [
          { faceName: 'feat_ex/xy.side.0' },
          { faceName: 'feat_fillet/blend(a|b)' },
          { faceName: 'feat_other/blend(c|d)' },
        ],
        edges: [
          { edgeName: 'E{feat_ex/xy.side.0 | feat_fillet/blend(a|b)}' },
          { edgeName: 'E{feat_ex/xy.side.0 | feat_ex/xy.cap.end}' },
        ],
      },
    ];
    const fillet = feature({ id: 'feat_fillet', type: 'solid.fillet', name: 'Fillet 1' });
    const other = feature({ id: 'feat_other', type: 'solid.fillet', name: 'Fillet 2' });
    const extrude = feature({ id: 'feat_ex', type: 'solid.extrude', name: 'Extrude 1' });
    const owned = toolForFeature(fillet.type)!.highlight!(fillet, solids);
    expect(owned.faces).toEqual(['feat_fillet/blend(a|b)']);
    expect(owned.edges).toEqual(['E{feat_ex/xy.side.0 | feat_fillet/blend(a|b)}']);
    expect(toolForFeature(other.type)!.highlight!(other, solids).faces).toEqual(['feat_other/blend(c|d)']);
    expect(toolForFeature(extrude.type)!.highlight!(extrude, solids).faces).toEqual(['feat_ex/xy.side.0']);
    expect(toolForFeature(extrude.type)!.highlight!(extrude, solids).faces).not.toContain('feat_fillet/blend(a|b)');
  });

  it('browser body hover lights that body, including its lumps, and not a feature highlight', () => {
    const solids = [
      {
        bodyId: 'body_a',
        faces: [
          { faceName: 'feat_ex/xy.side.0' },
          { faceName: 'feat_fillet/blend(a|b)' },
        ],
        edges: [{ edgeName: 'E{feat_ex/xy.side.0 | feat_fillet/blend(a|b)}' }],
      },
      {
        bodyId: 'body_a#2',
        faces: [{ faceName: 'feat_ex/lump' }],
        edges: [{ edgeName: 'E{feat_ex/lump | feat_ex/lump}' }],
      },
      {
        bodyId: 'body_b',
        faces: [{ faceName: 'feat_other/xy.side.0' }],
        edges: [],
      },
    ];
    const body = highlightBody('body_a', solids);
    expect(body.faces).toEqual(['feat_ex/xy.side.0', 'feat_fillet/blend(a|b)', 'feat_ex/lump']);
    expect(body.edges).toHaveLength(2);
    expect(highlightBody('body_b', solids).faces).toEqual(['feat_other/xy.side.0']);
    const fillet = feature({ id: 'feat_fillet', type: 'solid.fillet', name: 'Fillet 1' });
    const featureFaces = toolForFeature('solid.fillet')!.highlight!(fillet, solids).faces;
    expect(featureFaces).toEqual(['feat_fillet/blend(a|b)']);
    expect(featureFaces).not.toEqual(body.faces);
    expect(solidFaceStyle({ selected: false, pointer: false, lit: true })).toEqual({
      color: '#3b6e9c',
      opacity: 1,
      transparent: false,
    });
    // Fillet/chamfer through-pick mode keeps cold edges occluded so the solid never looks see-through,
    // and only draws hovered or selected edges on top through the body.
    expect(modelEdgeStyle({ through: false, hot: false })).toEqual({
      depthTest: true,
      opacity: 1,
      renderOrder: 5,
    });
    expect(modelEdgeStyle({ through: true, hot: false })).toEqual({
      depthTest: true,
      opacity: 1,
      renderOrder: 5,
    });
    expect(modelEdgeStyle({ through: true, hot: true })).toEqual({
      depthTest: false,
      opacity: 1,
      renderOrder: 8,
    });
  });

  it('rolls an extrude back onto its hidden sketch and commit returns to the tip', () => {
    const sketch = square('sk_box', false);
    const lines = ['sk_boxa', 'sk_boxb', 'sk_boxc', 'sk_boxd'];
    const extrude = feature({
      id: 'ex_1',
      type: 'solid.extrude',
      name: 'Extrude 1',
      params: {
        profiles: [{ sketch: 'sk_box', lines }],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: 'body_main',
      },
    });
    const later = square('sk_later');
    useDocumentStore.setState({
      document: { ...createNewDocument('Part'), features: [sketch, extrude, later] },
    });
    expect(documentLoops(useDocumentStore.getState().document).map((loop) => loop.sketchId)).toEqual(['sk_later']);
    runFeatureAction(extrude, 'edit');
    const rolled = useDocumentStore.getState().document;
    expect(rolled.rollbackIndex).toBe(1);
    expect(useExtrudeStore.getState().active).toBe(true);
    expect(useExtrudeStore.getState().distance).toBe('10');
    expect(useExtrudeStore.getState().editingId).toBe('ex_1');
    const shown = documentLoopsForEdit(rolled, useExtrudeStore.getState().editSketchIds);
    expect(shown.some((loop) => loop.sketchId === 'sk_box')).toBe(true);
    expect(regionKeysOf(useSelectionStore.getState().items).length).toBeGreaterThan(0);
    useExtrudeStore.getState().setDistance('16', 'type');
    useExtrudeStore.getState().commit();
    const tip = useDocumentStore.getState().document;
    expect(tip.rollbackIndex).toBeNull();
    const extrudes = tip.features.filter((item) => item.type === 'solid.extrude');
    expect(extrudes).toHaveLength(1);
    expect(extrudes[0].id).toBe('ex_1');
    expect(extrudes[0].params.distance).toEqual({ expr: '16', unit: 'length' });
    expect(tip.features.map((item) => item.id)).toEqual(['sk_box', 'ex_1', 'sk_later']);

    // Undoing the edit must keep the timeline playhead at the end (rollbackIndex === null)
    // instead of trapping the user rolled back before Extrude 1.
    useDocumentStore.getState().undo();
    const afterUndo = useDocumentStore.getState().document;
    expect(afterUndo.rollbackIndex).toBeNull();
    expect(afterUndo.features.find((item) => item.id === 'ex_1')?.params.distance).toBe('10');

    useDocumentStore.getState().redo();
    const afterRedo = useDocumentStore.getState().document;
    expect(afterRedo.rollbackIndex).toBeNull();
    expect(afterRedo.features.find((item) => item.id === 'ex_1')?.params.distance).toEqual({
      expr: '16',
      unit: 'length',
    });
  });

  it('computes the bounding-box center of a body or lump and returns null when absent', () => {
    const solids = [
      {
        bodyId: 'body_a',
        faces: [
          { positions: new Float32Array([10, 20, 0, 30, 20, 0, 30, 60, 0]) },
          { positions: new Float32Array([10, 20, 40, 30, 60, 40]) },
        ],
      },
      {
        bodyId: 'body_a#2',
        faces: [{ positions: new Float32Array([-10, -20, -4, 10, 0, 6]) }],
      },
    ];
    expect(bodyCenter('body_a', solids)).toEqual([20, 40, 20]);
    expect(bodyCenter('body_a#2', solids)).toEqual([0, -10, 1]);
    expect(bodyCenter('missing', solids)).toBeNull();
    expect(
      bodyCenter('body_parent', [
        { bodyId: 'body_parent#1', faces: [{ positions: new Float32Array([0, 0, 0, 10, 0, 0]) }] },
        { bodyId: 'body_parent#2', faces: [{ positions: new Float32Array([20, 10, 6, 30, 10, 6]) }] },
      ]),
    ).toEqual([15, 5, 3]);
  });

  it('computes the combined center of all visible bodies and skips hidden ones', () => {
    const solids = [
      {
        bodyId: 'body_a',
        faces: [{ positions: new Float32Array([0, 0, 0, 20, 20, 20]) }],
      },
      {
        bodyId: 'body_b',
        faces: [{ positions: new Float32Array([80, 0, 0, 100, 20, 20]) }],
      },
    ];
    expect(allBodiesCenter(solids)).toEqual([50, 10, 10]);
    expect(
      allBodiesCenter(solids, {
        body_a: { visible: false },
        body_b: { visible: true },
      }),
    ).toEqual([90, 10, 10]);
    expect(
      allBodiesCenter(solids, {
        body_a: { visible: false },
        body_b: { visible: false },
      }),
    ).toBeNull();
    expect(allBodiesCenter([])).toBeNull();
  });

  it('holds rendered solids across rollback and skips redundant preview on tip Fillet & Extrude edits', () => {
    const fakeSolid = {
      bodyId: 'body_main',
      faces: [],
      edges: [],
      volume: 1000,
      memory: { usedMb: 1, peakMb: 1, allocCount: 1 },
      nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [], unnamedEdges: [], unnamedVertices: [] },
    };
    const sketch = square('sk_hold', false);
    const lines = ['sk_holda', 'sk_holdb', 'sk_holdc', 'sk_holdd'];
    const extrude = feature({
      id: 'ex_hold',
      type: 'solid.extrude',
      name: 'Extrude 1',
      params: {
        profiles: [{ sketch: 'sk_hold', lines }],
        distance: '12',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: 'body_main',
      },
    });
    const fillet = feature({
      id: 'fil_hold',
      type: 'solid.fillet',
      name: 'Fillet 1',
      params: { radius: { expr: '3', unit: 'length' } },
      refs: { edges: [topoEdgeRef('body_main', 'E{top|front}', blank)] },
    });
    const prevSolids = useKernelStore.getState().solids;
    try {
      useDocumentStore.setState({
        document: { ...createNewDocument('Part'), features: [sketch, extrude, fillet] },
      });
      useKernelStore.setState({
        solids: [fakeSolid] as unknown as typeof prevSolids,
        previewSolids: null,
        previewEditHeld: false,
        previewCommitHeld: false,
      });

      // 1. Editing the tip edge Fillet holds the rendered solid on screen and marks settledRadiusMm
      useFilletStore.getState().edit(fillet);
      expect(useDocumentStore.getState().document.rollbackIndex).toBe(2);
      expect(useKernelStore.getState().previewEditHeld).toBe(true);
      expect(useKernelStore.getState().previewSolids).toHaveLength(1);
      expect(useFilletStore.getState().settledRadiusMm).toBe(3);

      // Canceling converts previewEditHeld -> previewCommitHeld so returning to tip never flashes either
      useFilletStore.getState().close();
      expect(useDocumentStore.getState().document.rollbackIndex).toBeNull();
      expect(useKernelStore.getState().previewCommitHeld).toBe(true);
      expect(useKernelStore.getState().previewEditHeld).toBe(false);

      // 2. Editing an earlier (non-tip) Extrude does NOT set editHeldUnchanged (because Fillet 1 follows it)
      useKernelStore.setState({
        solids: [fakeSolid] as unknown as typeof prevSolids,
        previewSolids: null,
        previewEditHeld: false,
        previewCommitHeld: false,
      });
      useExtrudeStore.getState().edit(extrude);
      expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);
      expect(useExtrudeStore.getState().editHeldUnchanged).toBe(false);
      useExtrudeStore.getState().close();

      // 3. Editing a tip Extrude holds the rendered solid with editHeldUnchanged until distance changes
      useDocumentStore.setState({
        document: { ...createNewDocument('Part'), features: [sketch, extrude] },
      });
      useKernelStore.setState({
        solids: [fakeSolid] as unknown as typeof prevSolids,
        previewSolids: null,
        previewEditHeld: false,
        previewCommitHeld: false,
      });
      useExtrudeStore.getState().edit(extrude);
      expect(useKernelStore.getState().previewEditHeld).toBe(true);
      expect(useKernelStore.getState().previewSolids).toHaveLength(1);
      expect(useExtrudeStore.getState().editHeldUnchanged).toBe(true);

      // First edit clears editHeldUnchanged so live preview takes over immediately
      useExtrudeStore.getState().setDistance('18', 'drag');
      expect(useExtrudeStore.getState().editHeldUnchanged).toBe(false);
      useExtrudeStore.getState().close();
    } finally {
      useKernelStore.setState({
        solids: prevSolids,
        previewSolids: null,
        previewEditHeld: false,
        previewCommitHeld: false,
      });
    }
  });
});
