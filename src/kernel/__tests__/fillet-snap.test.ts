import { beforeEach, describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../sketch/rectTool';
import '../../solid/extrude';
import '../../solid/fillet';
import { DocumentModel } from '../../core/document/types';
import { useDocumentStore } from '../../core/commands/store';
import { lengthMm, parameterContext } from '../../core/expressions/parameters';
import { useSketchStore } from '../../sketch/store';
import { documentLoops } from '../../sketch/loops';
import { formatSketchMm } from '../../sketch/snaps';
import { FilletEdgeRef } from '../../solid/fillet';
import { useFilletStore } from '../../solid/filletSession';
import { filletFaceRadius, SMLibKernelAdapter, TessellatedSolid } from '../adapter';
import { useKernelStore } from '../client';
import { regenerateDocument } from '../regen';
import { bindDraggedInput, snapFilletRadius, type SelectableField } from '../../ui/dragInput';
import { useSelectionStore } from '../../session/selection';

function horizontal(a: [number, number, number], b: [number, number, number]) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function edgeRef(solid: TessellatedSolid, edgeName: string): FilletEdgeRef {
  const signature = solid.nameTable.edges.get(edgeName)?.signature;
  if (!signature) throw new Error(`missing signature for ${edgeName}`);
  return { kind: 'topo', body: solid.bodyId, name: edgeName, signature, policy: 'best' };
}

function centerOf(solid: TessellatedSolid, edgeName: string): [number, number, number] {
  const centroid = solid.nameTable.edges.get(edgeName)?.signature.centroid;
  if (!centroid) throw new Error(edgeName);
  return [centroid[0], centroid[1], centroid[2]];
}

function cube(): DocumentModel {
  const store = useSketchStore.getState();
  store.pickPlane('xy');
  store.startRectangle();
  store.addPoint([0, 0, 0]);
  store.addPoint([20, 20, 0]);
  const loop = documentLoops(useDocumentStore.getState().document)[0];
  useDocumentStore.getState().dispatch({
    type: 'solid.extrude',
    version: 1,
    params: {
      profiles: [{ sketch: loop.sketchId, lines: loop.lineIds }],
      distance: '20',
      span: 'one',
      operation: 'new',
    },
    meta: { source: 'test', label: 'Extrude' },
  });
  return useDocumentStore.getState().document;
}

function field(): SelectableField & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    focus() {
      calls.push('focus');
    },
    select() {
      calls.push('select');
    },
  };
}

describe('fillet radius snap', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.setState({ mode: 'idle', tool: 'line', plane: null, sketchId: null, draft: [] } as never);
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({ solids: [] });
    useSelectionStore.getState().clearCurves();
    useFilletStore.getState().close();
  });

  it('sets the second fillet radius from a click on the first fillet face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = cube();
    const base = regenerateDocument(doc, adapter);
    const sharp = base.solids[0];
    const vertical = sharp.edges.filter((edge) => edge.edgeName.includes('.side.') && !edge.edgeName.includes('cap'));
    let first = vertical[0];
    let second = vertical[1];
    let apart = 0;
    for (const edge of vertical) {
      for (const other of vertical) {
        const gap = horizontal(centerOf(sharp, edge.edgeName), centerOf(sharp, other.edgeName));
        if (gap > apart) {
          apart = gap;
          first = edge;
          second = other;
        }
      }
    }
    const secondAt = centerOf(sharp, second.edgeName);
    const next = structuredClone(doc);
    next.features.push({
      id: 'feat_a',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'feat_a',
      suppressed: false,
      params: { radius: '4mm' },
      refs: { edges: [edgeRef(sharp, first.edgeName)] },
    });
    const withA = regenerateDocument(next, adapter);
    expect(withA.features.at(-1)?.status).not.toBe('error');
    useDocumentStore.setState({ document: next });
    const solid = withA.solids[0];
    const rounds = solid.faces.filter((face) => face.filletRadius != null);
    expect(rounds).toHaveLength(1);
    expect(rounds[0].geomType).toBe('cylinder');
    expect(rounds[0].filletRadius).toBeCloseTo(4, 2);
    expect(solid.faces.some((face) => face.geomType === 'plane' && face.filletRadius == null)).toBe(true);
    expect(filletFaceRadius(solid.faces.find((face) => face.geomType === 'plane'))).toBeNull();

    let nearestName = '';
    let nearest = Infinity;
    for (const edge of solid.edges) {
      const centroid = solid.nameTable.edges.get(edge.edgeName)?.signature.centroid;
      if (!centroid) continue;
      const gap = horizontal(centroid, secondAt);
      if (gap < nearest) {
        nearest = gap;
        nearestName = edge.edgeName;
      }
    }
    expect(nearest).toBeLessThan(1);

    useKernelStore.setState({ solids: [solid] });
    useSelectionStore.getState().setCurves([{ kind: 'edge', bodyId: solid.bodyId, edgeName: nearestName }]);
    useFilletStore.getState().open();
    useFilletStore.getState().setRadius('1', 'drag');
    expect(useFilletStore.getState().radius).toBe('1');
    const edges = useFilletStore.getState().edges.map((edge) => edge.name);

    const radiusField = field();
    const release = bindDraggedInput('fillet-radius', () => radiusField);
    snapFilletRadius(filletFaceRadius(rounds[0])!);
    release();

    const tool = useFilletStore.getState();
    expect(tool.radius).toBe(formatSketchMm(rounds[0].filletRadius!));
    expect(lengthMm(tool.radius, parameterContext(useDocumentStore.getState().document))).toBeCloseTo(4, 2);
    expect(tool.radiusTyped).toBe(false);
    expect(tool.edges.map((edge) => edge.name)).toEqual(edges);
    expect(radiusField.calls).toEqual(['focus', 'select']);

    const committed = useDocumentStore.getState().document.features.filter((feature) => feature.type === 'solid.fillet');
    expect(committed).toHaveLength(1);
    expect(committed[0].params.radius).toBe('4mm');
  });
});
