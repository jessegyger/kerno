import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument, GeomSignature } from '../core/document/types';
import { createEmptyNameTable } from '../core/naming/names';
import { topoFaceRef } from '../core/naming/topoRef';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import '../core/commands/coreCommands';
import '../solid/fillet';
import { dismissTransient } from '../ui/dismiss';
import {
  bodyIdsOf,
  curvesOf,
  deleteSelectedFillet,
  featureIdOf,
  pickedFaceOf,
  pickedFacesOf,
  regionKeysOf,
  reresolveSelection,
  selectionWarning,
  useSelectionStore,
  type ResolvedSolid,
} from './selection';

function faceSig(at: [number, number, number], size = 100): GeomSignature {
  return {
    entity: 'face',
    geomType: 'plane',
    frame: [...at],
    centroid: at,
    size,
    bbox: [at[0] - 1, at[1] - 1, at[2] - 1, at[0] + 1, at[1] + 1, at[2] + 1],
    neighborNames: [],
  };
}

function solidWith(name: string, signature: GeomSignature): ResolvedSolid {
  const nameTable = createEmptyNameTable();
  nameTable.faces.set(name, { name, signature });
  return {
    bodyId: 'body_box',
    nameTable,
    faces: [
      {
        faceName: name,
        pickToken: 'mesh-new',
        signature,
        positions: new Float32Array([0, 0, signature.centroid[2]]),
        normals: new Float32Array([0, 0, 1]),
      },
    ],
  };
}

describe('one selection list', () => {
  beforeEach(() => {
    useSelectionStore.getState().clear();
  });

  it('selects whole bodies, adds with shift, and box-selects a set', () => {
    const store = useSelectionStore.getState();
    store.clickBody('body_a', false);
    expect(bodyIdsOf(useSelectionStore.getState().items)).toEqual(['body_a']);
    store.clickBody('body_b', true);
    expect(bodyIdsOf(useSelectionStore.getState().items)).toEqual(['body_a', 'body_b']);
    store.clickBody('body_a', true);
    expect(bodyIdsOf(useSelectionStore.getState().items)).toEqual(['body_b']);
    store.clickBody('body_b', false);
    expect(bodyIdsOf(useSelectionStore.getState().items)).toEqual([]);
    store.setBodies(['body_c', 'body_d'], false);
    expect(bodyIdsOf(useSelectionStore.getState().items)).toEqual(['body_c', 'body_d']);
    store.setBodies(['body_e'], true);
    expect(bodyIdsOf(useSelectionStore.getState().items)).toEqual(['body_c', 'body_d', 'body_e']);
    store.clearBodies();
    expect(bodyIdsOf(useSelectionStore.getState().items)).toEqual([]);
  });

  it('keeps a feature, a face, an edge, and a region in one list, and dismiss clears it once', () => {
    const store = useSelectionStore.getState();
    store.selectFeature('feat_1');
    store.hoverFeature('feat_1');
    store.clickRegion('loop-a', false);
    store.clickCurve({ kind: 'edge', bodyId: 'body_box', edgeName: 'E{a | b}' }, false);
    store.setFace({
      bodyId: 'body_box',
      faceName: 'cap',
      origin: [0, 0, 10],
      normal: [0, 0, 1],
    });
    const items = useSelectionStore.getState().items;
    expect(featureIdOf(items)).toBe('feat_1');
    expect(regionKeysOf(items)).toEqual(['loop-a']);
    expect(curvesOf(items).map((item) => (item.kind === 'edge' ? item.edgeName : item.lineId))).toEqual(['E{a | b}']);
    expect(pickedFaceOf(items)?.faceName).toBe('cap');

    dismissTransient();
    const cleared = useSelectionStore.getState();
    expect(cleared.items).toEqual([]);
    expect(cleared.hoveredFeature).toBeNull();
    expect(cleared.hoveredCurve).toBeNull();
    expect(cleared.hoveredRegion).toBeNull();
  });

  it('keeps a signature match and records the warning', () => {
    const signature = faceSig([0, 0, 10]);
    useSelectionStore.getState().setFace({
      bodyId: 'body_box',
      faceName: 'box/xy.cap.old',
      origin: [0, 0, 10],
      normal: [0, 0, 1],
      pickToken: 'mesh-old',
      ref: topoFaceRef('body_box', 'box/xy.cap.old', signature),
    });
    reresolveSelection([solidWith('box/xy.cap.end', signature)]);
    const items = useSelectionStore.getState().items;
    const face = pickedFaceOf(items);
    expect(face?.faceName).toBe('box/xy.cap.end');
    expect(face?.ref?.name).toBe('box/xy.cap.end');
    expect(face?.pickToken).toBe('mesh-new');
    expect(selectionWarning(items)).toMatch(/name changed/i);
    expect(items.some((item) => item.kind === 'topo' && item.ref.name === 'box/xy.cap.old')).toBe(false);
  });

  it('drops a topo ref whose name and place are both gone', () => {
    const gone = faceSig([80, 0, 5], 10);
    useSelectionStore.getState().setFace({
      bodyId: 'body_box',
      faceName: 'missing',
      origin: [80, 0, 5],
      normal: [0, 0, 1],
      ref: topoFaceRef('body_box', 'missing', gone),
    });
    useSelectionStore.getState().selectFeature('feat_1');
    reresolveSelection([solidWith('box/xy.cap.end', faceSig([0, 0, 10]))]);
    const items = useSelectionStore.getState().items;
    expect(pickedFaceOf(items)).toBeNull();
    expect(featureIdOf(items)).toBe('feat_1');
    expect(selectionWarning(items)).toBeNull();
  });
});

describe('a selected face survives a dimension edit', () => {
  it('keeps the face when the line expression changes and the name still resolves', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Selection');
    doc.features = [
      {
        id: 'sk',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'a', start: [0, 0], length: '30', angle: '0 deg' },
            { id: 'b', start: [30, 0], length: '30', angle: '90 deg' },
            { id: 'c', start: [30, 30], length: '30', angle: '180 deg' },
            { id: 'd', start: [0, 30], length: '30', angle: '270 deg' },
          ],
        },
        refs: {},
      },
      {
        id: 'box',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk', lines: ['a', 'b', 'c', 'd'] }],
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'new',
        },
        refs: {},
      },
    ];

    const first = regenerateDocument(doc, adapter);
    const solid = first.solids[0];
    const cap = solid.faces.find((face) => face.faceName.includes('cap.end') && face.faceName.length > 0);
    expect(cap?.faceName).toBeTruthy();
    const signature = solid.nameTable.faces.get(cap!.faceName)?.signature;
    expect(signature).toBeTruthy();
    useSelectionStore.getState().clear();
    useSelectionStore.getState().selectFeature('sk');
    useSelectionStore.getState().setFace({
      bodyId: solid.bodyId,
      faceName: cap!.faceName,
      origin: signature!.centroid,
      normal: [0, 0, 1],
      pickToken: cap!.pickToken,
      ref: topoFaceRef(solid.bodyId, cap!.faceName, signature!),
    });

    const grown = {
      ...doc,
      features: doc.features.map((feature) => {
        if (feature.id !== 'sk') return feature;
        return {
          ...feature,
          params: {
            plane: 'xy',
            lines: [
              { id: 'a', start: [0, 0], length: '50', angle: '0 deg' },
              { id: 'b', start: [50, 0], length: '50', angle: '90 deg' },
              { id: 'c', start: [50, 50], length: '50', angle: '180 deg' },
              { id: 'd', start: [0, 50], length: '50', angle: '270 deg' },
            ],
          },
        };
      }),
    };
    const second = regenerateDocument(grown, adapter);
    expect(second.solids[0].volume).toBeGreaterThan(first.solids[0].volume);
    reresolveSelection(second.solids);
    const face = pickedFaceOf(useSelectionStore.getState().items);
    expect(face).toBeTruthy();
    expect(second.solids[0].nameTable.faces.has(face!.faceName)).toBe(true);
    if (second.solids[0].nameTable.faces.has(cap!.faceName)) {
      expect(face!.faceName).toBe(cap!.faceName);
    }
    expect(face!.ref?.name).toBe(face!.faceName);
    expect(featureIdOf(useSelectionStore.getState().items)).toBe('sk');
  });

  it('adds faces with Shift or Ctrl, takes one away on a second pass, and keeps the first as the picked face', () => {
    const store = useSelectionStore.getState();
    store.clear();

    const face = (bodyId: string, faceName: string, at: number) => ({
      bodyId,
      faceName,
      origin: [at, 0, 10] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    });
    const faceNames = () =>
      useSelectionStore
        .getState()
        .items.flatMap((item) => (item.kind === 'topo' ? [item.ref.name] : []));

    store.clickFace(face('body_a', 'f1', 0), false);
    store.clickFace(face('body_a', 'f2', 10), true);
    store.clickFace(face('body_b', 'f1', 20), true);
    expect(faceNames()).toEqual(['f1', 'f2', 'f1']);
    // A tool that wants one face still gets the first one picked.
    expect(pickedFaceOf(useSelectionStore.getState().items)?.faceName).toBe('f1');
    expect(pickedFacesOf(useSelectionStore.getState().items).map((item) => item.bodyId)).toEqual([
      'body_a',
      'body_a',
      'body_b',
    ]);

    // The same face again with Shift takes it out and leaves the rest.
    store.clickFace(face('body_a', 'f2', 10), true);
    expect(faceNames()).toEqual(['f1', 'f1']);

    // A plain click replaces the whole run.
    store.clickFace(face('body_a', 'f9', 30), false);
    expect(faceNames()).toEqual(['f9']);
  });

  it('adds a second unnamed face on the first Shift click', () => {
    const store = useSelectionStore.getState();
    store.clear();
    const unnamed = (token: string, at: number) => ({
      bodyId: 'body_a',
      faceName: '',
      origin: [at, 0, 10] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
      pickToken: token,
    });
    store.clickFace(unnamed('mesh-a', 0), false);
    store.clickFace(unnamed('mesh-b', 30), true);
    const faces = pickedFacesOf(useSelectionStore.getState().items);
    expect(faces.map((item) => item.pickToken)).toEqual(['mesh-a', 'mesh-b']);
    store.clickFace(unnamed('mesh-b', 30), true);
    expect(pickedFacesOf(useSelectionStore.getState().items).map((item) => item.pickToken)).toEqual(['mesh-a']);
  });

  it('tracks hovered face body separately from hoveredFeature and preserves clicked face body across feature selection', () => {
    const store = useSelectionStore.getState();
    store.clear();

    store.hoverFaceBody('body_a');
    expect(useSelectionStore.getState().hoveredFaceBody).toBe('body_a');
    expect(useSelectionStore.getState().hoveredFeature).toBeNull();

    store.setFace({
      bodyId: 'body_a',
      faceName: 'f1',
      origin: [0, 0, 10],
      normal: [0, 0, 1],
    });
    expect(pickedFaceOf(useSelectionStore.getState().items)?.bodyId).toBe('body_a');

    store.selectFeature('feat_1');
    expect(pickedFaceOf(useSelectionStore.getState().items)?.bodyId).toBe('body_a');

    store.setFace({
      bodyId: 'body_b',
      faceName: 'f2',
      origin: [20, 0, 10],
      normal: [0, 0, 1],
    });
    expect(pickedFaceOf(useSelectionStore.getState().items)?.bodyId).toBe('body_b');

    store.clear();
    expect(useSelectionStore.getState().hoveredFaceBody).toBeNull();
    expect(pickedFaceOf(useSelectionStore.getState().items)).toBeNull();
  });

  it('keeps distinct faces sharing a kernel faceName separate when pickTokens differ', () => {
    const store = useSelectionStore.getState();
    store.clear();

    const sig = faceSig([0, 0, 10], 10);
    store.clickFace(
      {
        bodyId: 'body_a',
        faceName: 'ext_1/side',
        origin: [0, 0, 10],
        normal: [0, 0, 1],
        pickToken: 'session:body_a:1',
        ref: topoFaceRef('body_a', 'ext_1/side', sig),
      },
      true,
    );
    store.clickFace(
      {
        bodyId: 'body_a',
        faceName: 'ext_1/side',
        origin: [10, 0, 10],
        normal: [1, 0, 0],
        pickToken: 'session:body_a:2',
        ref: topoFaceRef('body_a', 'ext_1/side', sig),
      },
      true,
    );

    expect(pickedFacesOf(useSelectionStore.getState().items).map((f) => f.pickToken)).toEqual([
      'session:body_a:1',
      'session:body_a:2',
    ]);
  });

  it('deleteSelectedFillet removes only the clicked vertex from a multi-vertex fillet feature', () => {
    const doc = createNewDocument();
    doc.features.push({
      id: 'fillet_v1',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fillet1',
      params: {
        radius: { kind: 'literal', value: 3, unit: 'mm' },
        vertexStyle: 'dome',
        vertices: [
          { body: 'body_1', point: [0, 0, 10], tipAxis: [-1, -1, 1] },
          { body: 'body_1', point: [40, 0, 10], tipAxis: [1, -1, 1] },
          { body: 'body_1', point: [40, 30, 10], tipAxis: [1, 1, 1] },
        ],
      },
      refs: { edges: [] },
      outputs: { bodies: ['body_1'] },
      suppressed: false,
    });
    useDocumentStore.setState({ document: doc });

    // Click the vertex fillet face near the middle corner [40, 0, 10] and delete it.
    useSelectionStore.getState().setFace({
      bodyId: 'body_1',
      faceName: 'fillet_v1/vfillet_1',
      origin: [39.2, 0.8, 9.2],
      normal: [0.577, -0.577, 0.577],
    });
    expect(deleteSelectedFillet()).toBe(true);

    const updated = useDocumentStore.getState().document.features.find((f) => f.id === 'fillet_v1');
    expect(updated).toBeDefined();
    const remaining = updated!.params.vertices as { point: [number, number, number] }[];
    expect(remaining).toHaveLength(2);
    expect(remaining.map((v) => v.point)).toEqual([
      [0, 0, 10],
      [40, 30, 10],
    ]);
    // Preserves other params like radius and vertexStyle.
    expect(updated!.params.vertexStyle).toBe('dome');
  });

  it('infers exact filletRadius on curved revolution corner blends, respects cm units on snapFilletRadius, and deletes a full 3-face tangent chain from ANY clicked face', async () => {
    await import('../core/commands/coreCommands');
    await import('../sketch/commands');
    await import('../solid/extrude');
    await import('../solid/extrudeEval');
    await import('../solid/fillet');
    await import('../solid/filletEval');
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { regenerateDocument } = await import('../kernel/regen');
    const { outlineSketchFeature, outlineProfileRef } = await import('../sketch/loops');
    const { snapFilletRadius } = await import('../ui/dragInput');
    const { useFilletStore } = await import('../solid/filletSession');

    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // 1. Build 100x80x60 box -> R=25 vertical corner fillet -> R=10 3-edge tangent top fillet chain
    const doc = createNewDocument();
    doc.features.push(
      outlineSketchFeature(
        'sk_box',
        [[[-50, -40], [50, -40], [50, 40], [-50, 40]]],
        'xy',
      ),
    );
    useDocumentStore.setState({ document: doc });
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_box',
        profiles: [outlineProfileRef('sk_box', 0, 4, 'xy')],
        distance: '60 mm',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude' },
    });
    const r0 = regenerateDocument(useDocumentStore.getState().document, adapter);
    const boxSolid = r0.solids[0]!;
    const vertEdge = [...boxSolid.nameTable.edges.entries()].find(([, entry]) => {
      const c = entry.signature.centroid;
      return c[0] > 49 && c[1] > 39 && Math.abs(c[2] - 30) < 2;
    })!;
    expect(vertEdge).toBeDefined();

    useDocumentStore.getState().dispatch({
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'fillet_vert',
        radius: '25 mm',
        edges: [{ kind: 'topo', body: boxSolid.bodyId, name: vertEdge[0], signature: vertEdge[1].signature, policy: 'best' }],
      },
      meta: { source: 'test', label: 'Fillet Vert' },
    });
    const r1 = regenerateDocument(useDocumentStore.getState().document, adapter);
    const roundedSolid = r1.solids[0]!;
    const topChainEdges = [...roundedSolid.nameTable.edges.entries()].filter(([, entry]) => {
      const c = entry.signature.centroid;
      return c[2] > 59.5 && (c[1] > 39.5 || c[0] > 49.5 || (c[0] > 25 && c[1] > 15));
    });
    expect(topChainEdges).toHaveLength(3);

    useDocumentStore.getState().dispatch({
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'fillet_top3',
        radius: '10 mm',
        edges: topChainEdges.map(([name, entry]) => ({
          kind: 'topo',
          body: roundedSolid.bodyId,
          name,
          signature: entry.signature,
          policy: 'best',
        })),
      },
      meta: { source: 'test', label: 'Fillet Top 3' },
    });
    const r2 = regenerateDocument(useDocumentStore.getState().document, adapter);
    const topSolid = r2.solids[0]!;
    const topFilletFaces = topSolid.faces.filter((f) => f.faceName.startsWith('fillet_top3/'));
    expect(topFilletFaces).toHaveLength(3);

    // Every single face of the 3-face top fillet (including the curved 'revolution' corner!) must report filletRadius ≈ 10mm (NEVER 25mm or undefined!)
    const revFace = topFilletFaces.find((f) => f.geomType === 'revolution');
    expect(revFace).toBeDefined();
    for (const ff of topFilletFaces) {
      expect(ff.filletRadius).toBeDefined();
      expect(ff.filletRadius!).toBeCloseTo(10, 1);
    }

    // snapFilletRadius must convert mm to the document's active units (cm -> "1", NEVER "10" = 100mm!)
    const { setActiveLengthUnit } = await import('../core/expressions/units');
    const docCm = { ...useDocumentStore.getState().document, units: { length: 'cm' as const, angle: 'deg' as const } };
    useDocumentStore.setState({ document: docCm });
    setActiveLengthUnit('cm');
    try {
      useFilletStore.setState({ active: true, radius: '0.2' });
      snapFilletRadius(10);
      expect(useFilletStore.getState().radius).toBe('1');
      useFilletStore.setState({ active: false });
    } finally {
      setActiveLengthUnit('mm');
    }

    // Clicking ANY of the 3 faces (Front cylinder, Curved revolution, OR Back cylinder) and hitting Delete
    // removes the entire 3-edge tangent chain on the VERY FIRST press!
    const snapshotDoc = { ...useDocumentStore.getState().document, units: { length: 'mm' as const, angle: 'deg' as const } };
    for (const clicked of topFilletFaces) {
      useDocumentStore.setState({ document: structuredClone(snapshotDoc) });
      const c = clicked.signature?.centroid ?? [0, 0, 0];
      useSelectionStore.getState().setFace({
        bodyId: topSolid.bodyId,
        faceName: clicked.faceName,
        origin: [c[0], c[1], c[2]],
        normal: [0, 0, 1],
        pickToken: clicked.pickToken,
      });
      expect(deleteSelectedFillet(r2.solids)).toBe(true);
      expect(
        useDocumentStore.getState().document.features.some((f) => f.id === 'fillet_top3'),
      ).toBe(false);
    }
  });
});
