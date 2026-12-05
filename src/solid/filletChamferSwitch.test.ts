import { beforeEach, describe, expect, it } from 'vitest';
import { createNewDocument, type GeomSignature } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { setCommitProbe } from '../kernel/commitGate';
import { useSelectionStore } from '../session/selection';
import { topoEdgeRef, type VertexTargetRef } from './fillet';
import { useFilletStore } from './filletSession';
import { useChamferStore } from './chamferSession';
import { switchChamferToFillet, switchFilletToChamfer } from './filletChamferSwitch';
import './fillet';
import './chamfer';

const blankSig: GeomSignature = {
  entity: 'edge',
  geomType: 'line',
  frame: [0, 0, 0],
  centroid: [0, 0, 0],
  size: 10,
  bbox: [0, 0, 0, 10, 10, 10],
  neighborNames: [],
};

const sampleVertex: VertexTargetRef = {
  body: 'body_1',
  point: [10, 10, 10],
  tipAxis: [0.57735, 0.57735, 0.57735],
};

describe('inline Fillet <-> Chamfer switcher & vertex sessions', () => {
  beforeEach(() => {
    setCommitProbe(null);
    useDocumentStore.setState({ document: createNewDocument() });
    useKernelStore.getState().clearPreview();
    useKernelStore.setState({ solids: [] });
    useSelectionStore.getState().clearCurves();
    useFilletStore.getState().close();
    useChamferStore.getState().close();
  });

  it('switches Fillet -> Chamfer -> Fillet while preserving edges, vertices, anchor, and size', () => {
    const e1 = topoEdgeRef('body_1', 'E{f1 | f2}', blankSig);
    useFilletStore.getState().open();
    useFilletStore.getState().toggleEdge(e1, [5, 0, 0]);
    useFilletStore.getState().toggleVertex(sampleVertex);
    useFilletStore.getState().setRadius('3.5', 'type');

    switchFilletToChamfer();

    expect(useFilletStore.getState().active).toBe(false);
    const ch = useChamferStore.getState();
    expect(ch.active).toBe(true);
    expect(ch.edges).toHaveLength(1);
    expect(ch.edges[0].name).toBe('E{f1 | f2}');
    expect(ch.vertices).toHaveLength(1);
    expect(ch.vertices[0].point).toEqual(sampleVertex.point);
    expect(ch.distance1).toBe('3.5');

    useChamferStore.getState().setDistance1('4.25', 'type');
    switchChamferToFillet();

    expect(useChamferStore.getState().active).toBe(false);
    const fl = useFilletStore.getState();
    expect(fl.active).toBe(true);
    expect(fl.edges).toHaveLength(1);
    expect(fl.vertices).toHaveLength(1);
    expect(fl.radius).toBe('4.25');
  });

  it('commits and edits a vertex-only fillet with Dome/Smooth style', () => {
    useFilletStore.getState().open();
    useFilletStore.getState().toggleVertex(sampleVertex);
    useFilletStore.getState().setVertexStyle('smooth');
    useFilletStore.getState().setRadius('4', 'type');
    useFilletStore.getState().commit();

    const features = useDocumentStore.getState().document.features;
    expect(features).toHaveLength(1);
    expect(features[0].type).toBe('solid.fillet');
    expect(features[0].params.vertexStyle).toBe('smooth');
    expect(features[0].params.vertices).toEqual([sampleVertex]);

    useFilletStore.getState().edit(features[0]);
    expect(useFilletStore.getState().active).toBe(true);
    expect(useFilletStore.getState().vertices).toEqual([sampleVertex]);
    expect(useFilletStore.getState().vertexStyle).toBe('smooth');
  });

  it('commits and edits a vertex-only chamfer', () => {
    useChamferStore.getState().open();
    useChamferStore.getState().toggleVertex(sampleVertex);
    useChamferStore.getState().setDistance1('3', 'type');
    useChamferStore.getState().commit();

    const features = useDocumentStore.getState().document.features;
    expect(features).toHaveLength(1);
    expect(features[0].type).toBe('solid.chamfer');
    expect(features[0].params.vertices).toEqual([sampleVertex]);

    useChamferStore.getState().edit(features[0]);
    expect(useChamferStore.getState().active).toBe(true);
    expect(useChamferStore.getState().vertices).toEqual([sampleVertex]);
  });
});
