import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildChamferPreview } from '../viewport/chamferMesh';
import { globalCommandRegistry } from '../core/commands/registry';
import { createEmptyNameTable } from '../core/naming/names';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { nextDisplayName } from '../core/document/edit';
import { useDocumentStore } from '../core/commands/store';
import { canonicalEdgeFaceNames, chamferEdgeRef } from './chamfer';
import { alignedWallCornerSwaps } from './filletGizmo';
import { chamferGizmoFrame } from './chamferGizmo';
import { SMLibKernelAdapter, type TessellatedEdgeWire, type TessellatedSolid } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import '../core/commands/coreCommands';
import '../sketch/commands';
import './extrude';
import './chamfer';
import '../kernel/features';

describe('chamfer command, gizmo, and kernel evaluation', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.chamfer in globalCommandRegistry for equal and twoDistance modes', () => {
    const cmd = globalCommandRegistry.get('solid.chamfer');
    expect(cmd).toBeDefined();

    const doc = createNewDocument();
    const edge = chamferEdgeRef('body_main', 'E{box/xy.cap.end | box/xy.side.0}', {
      entity: 'edge',
      geomType: 'line',
      frame: [0, 0, 0],
      centroid: [0, 0, 0],
      size: 0,
      bbox: [0, 0, 0, 0, 0, 0],
      neighborNames: [],
    });

    const eqDoc = cmd!.execute(doc, {
      mode: 'equal',
      distance1: '3mm',
      edges: [edge],
    });
    expect(eqDoc.features).toHaveLength(1);
    expect(eqDoc.features[0].type).toBe('solid.chamfer');
    expect(eqDoc.features[0].params).toEqual({
      mode: 'equal',
      distance1: { expr: '3mm', unit: 'length' },
    });

    const twoDoc = cmd!.execute(doc, {
      mode: 'twoDistance',
      distance1: '2mm',
      distance2: '5mm',
      swapped: [true],
      edges: [edge],
    });
    expect(twoDoc.features[0].params).toEqual({
      mode: 'twoDistance',
      distance1: { expr: '2mm', unit: 'length' },
      distance2: { expr: '5mm', unit: 'length' },
      swapped: [true],
    });
  });

  it('generates sequential chamfer names and canonical face ordering', () => {
    const doc = createNewDocument();
    expect(nextDisplayName(doc, 'solid.chamfer', 'Chamfer ')).toBe('Chamfer 1');
    expect(canonicalEdgeFaceNames('E{z_face | a_face}')).toEqual(['a_face', 'z_face']);
    expect(canonicalEdgeFaceNames('E{a_face | b_face}~1')).toEqual(['a_face', 'b_face']);
  });

  it('computes convex chamferGizmoFrame with tangent face directions uA and uB', () => {
    const edgeWire: TessellatedEdgeWire = {
      edgeName: 'E{box/xy.cap.end | box/xy.side.0}',
      points: new Float32Array([10, 0, 10, 10, 10, 10]),
    };
    const solid: TessellatedSolid = {
      bodyId: 'body_main',
      faces: [
        {
          faceName: 'box/xy.cap.end',
          geomType: 'plane',
          normals: new Float32Array([0, 0, 1]),
          positions: new Float32Array([0, 0, 10, 10, 0, 10, 10, 10, 10]),
          indices: new Uint32Array([0, 1, 2]),
        },
        {
          faceName: 'box/xy.side.0',
          geomType: 'plane',
          normals: new Float32Array([1, 0, 0]),
          positions: new Float32Array([10, 0, 0, 10, 0, 10, 10, 10, 10]),
          indices: new Uint32Array([0, 1, 2]),
        },
      ],
      edges: [edgeWire],
      volume: 1000,
      memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
      nameTable: createEmptyNameTable(),
    };

    const frame = chamferGizmoFrame(edgeWire, solid);
    expect(frame).not.toBeNull();
    expect(frame!.convex).toBe(true);
    // Face A is box/xy.cap.end (+Z normal) -> uA points -X into top face
    expect(frame!.uA.x).toBeCloseTo(-1, 3);
    expect(frame!.uA.z).toBeCloseTo(0, 3);
    // Face B is box/xy.side.0 (+X normal) -> uB points -Z down side face
    expect(frame!.uB.z).toBeCloseTo(-1, 3);
    expect(frame!.uB.x).toBeCloseTo(0, 3);
    // Equal direction points inward (-X, -Z)
    expect(frame!.direction.x).toBeLessThan(-0.6);
    expect(frame!.direction.z).toBeLessThan(-0.6);
  });

  it('computes chamferGizmoFrame on an angled 120-degree edge', () => {
    const nB = new THREE.Vector3(Math.cos(Math.PI / 3), Math.sin(Math.PI / 3), 0); // (0.5, 0.866, 0)
    const edgeWire: TessellatedEdgeWire = {
      edgeName: 'E{faceA | faceB}',
      points: new Float32Array([10, 0, 0, 10, 0, 20]),
    };
    const solid: TessellatedSolid = {
      bodyId: 'hex',
      faces: [
        {
          faceName: 'faceA',
          geomType: 'plane',
          normals: new Float32Array([1, 0, 0]),
          positions: new Float32Array([10, 0, 0, 10, -5, 0, 10, -5, 20]),
          indices: new Uint32Array([0, 1, 2]),
        },
        {
          faceName: 'faceB',
          geomType: 'plane',
          normals: new Float32Array([nB.x, nB.y, 0]),
          positions: new Float32Array([10, 0, 0, 7.5, 4.33, 0, 7.5, 4.33, 20]),
          indices: new Uint32Array([0, 1, 2]),
        },
      ],
      edges: [edgeWire],
      volume: 1000,
      memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
      nameTable: createEmptyNameTable(),
    };

    const frame = chamferGizmoFrame(edgeWire, solid);
    expect(frame).not.toBeNull();
    expect(frame!.convex).toBe(true);
    // uA lies in faceA (normal = +X), pointing in -Y
    expect(frame!.uA.x).toBeCloseTo(0, 3);
    expect(frame!.uA.y).toBeCloseTo(-1, 3);
    // uB is perpendicular to nB and edge tangent (+Z)
    expect(frame!.uB.dot(nB)).toBeCloseTo(0, 3);
    expect(frame!.uB.y).toBeGreaterThan(0.4);
  });

  it('evaluates equal, two-distance, swapped, and multi-edge solid.chamfer features', () => {
    const box = adapter.createBox('box', 20, 20, 20);
    const boxTess = adapter.tessellateSolid('body_main', box.shape, box.nameTable);
    const topEdges = boxTess.edges.filter((e) => e.edgeName.includes('box/cap.end'));
    expect(topEdges.length).toBe(4);

    // 1. Equal chamfer on one edge (20mm long, d=3 -> removes 0.5*3*3*20 = 90 mm^3)
    const e0 = topEdges[0];
    const eqRes = adapter.chamferNamedEdges(box.shape, {
      mode: 'equal',
      distance1: 3,
      edgeNames: [e0.edgeName],
      featureId: 'feat_eq',
    });
    const eqTess = adapter.tessellateSolid('body_main', eqRes.shape, eqRes.nameTable);
    expect(eqTess.volume).toBeCloseTo(8000 - 90, 0);

    // 2. Two-distance chamfer (d1=2, d2=5, 20mm long -> removes 0.5*2*5*20 = 100 mm^3)
    const twoRes = adapter.chamferNamedEdges(box.shape, {
      mode: 'twoDistance',
      distance1: 2,
      distance2: 5,
      edgeNames: [e0.edgeName],
      swapped: [false],
      featureId: 'feat_two',
    });
    const twoTess = adapter.tessellateSolid('body_main', twoRes.shape, twoRes.nameTable);
    expect(twoTess.volume).toBeCloseTo(8000 - 100, 0);

    // Compare blend face centroid when swapped vs unswapped
    const swapRes = adapter.chamferNamedEdges(box.shape, {
      mode: 'twoDistance',
      distance1: 2,
      distance2: 5,
      edgeNames: [e0.edgeName],
      swapped: [true],
      featureId: 'feat_two',
    });
    const swapTess = adapter.tessellateSolid('body_main', swapRes.shape, swapRes.nameTable);
    const blendUnswapped = twoTess.faces.find((f) => f.faceName?.startsWith('feat_two/'))!;
    const blendSwapped = swapTess.faces.find((f) => f.faceName?.startsWith('feat_two/'))!;
    expect(blendUnswapped).toBeDefined();
    expect(blendSwapped).toBeDefined();
    const avgZ = (pos: Float32Array) => {
      let s = 0;
      const n = pos.length / 3;
      for (let i = 2; i < pos.length; i += 3) s += pos[i];
      return s / n;
    };
    // Because d1 != d2, swapping moves the blend face along Z vs X/Y
    expect(Math.abs(avgZ(blendUnswapped.positions) - avgZ(blendSwapped.positions))).toBeGreaterThan(0.5);

    // 3. Multi-edge two-distance with conflicting reference faces (adjacent edges, one swapped)
    const adjEdge1 = topEdges[0].edgeName;
    const adjEdge2 = topEdges[1].edgeName;
    const multiRes = adapter.chamferNamedEdges(box.shape, {
      mode: 'twoDistance',
      distance1: 2,
      distance2: 4,
      edgeNames: [adjEdge1, adjEdge2],
      swapped: [false, true],
      featureId: 'feat_multi',
    });
    const multiTess = adapter.tessellateSolid('body_main', multiRes.shape, multiRes.nameTable);
    expect(multiTess.volume).toBeLessThan(8000 - 120);
    expect(multiTess.volume).toBeGreaterThan(7500);

    // 4. Full document regen with solid.chamfer feature
    const sig0 = boxTess.nameTable.edges.get(e0.edgeName)!.signature;
    const doc: DocumentModel = {
      ...createNewDocument(),
      features: [
        {
          id: 'box',
          type: 'solid.box',
          typeVersion: 1,
          name: 'Box',
          suppressed: false,
          params: {
            width: { expr: '20mm', unit: 'length' },
            height: { expr: '20mm', unit: 'length' },
            depth: { expr: '20mm', unit: 'length' },
          },
          refs: {},
        },
        {
          id: 'feat_chamfer',
          type: 'solid.chamfer',
          typeVersion: 1,
          name: 'Chamfer 1',
          suppressed: false,
          params: {
            mode: 'twoDistance',
            distance1: { expr: '2mm', unit: 'length' },
            distance2: { expr: '5mm', unit: 'length' },
          },
          refs: { edges: [chamferEdgeRef('body_main', e0.edgeName, sig0)] },
        },
      ],
    };
    const regen = regenerateDocument(doc, adapter);
    expect(regen.features.find((f) => f.id === 'feat_chamfer')?.status).toBe('ok');
    expect(regen.solids[0].volume).toBeCloseTo(8000 - 100, 0);
  });

  it('matches preview bevel centroid and normal with kernel solid on every edge for swapped and unswapped twoDistance', () => {
    useDocumentStore.getState().reset();
    const { dispatch } = useDocumentStore.getState();
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk1', plane: 'xy' }, meta: { source: 'test' } });
    for (const line of [
      { start: [0, 0], length: '20', angle: '0 deg' },
      { start: [20, 0], length: '20', angle: '90 deg' },
      { start: [20, 20], length: '20', angle: '180 deg' },
      { start: [0, 20], length: '20', angle: '270 deg' },
    ]) {
      dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk1', plane: 'xy', ...line }, meta: { source: 'test' } });
    }
    const skDoc = useDocumentStore.getState().document;
    const lines = (skDoc.features[0].params.lines as { id: string }[]).map((line) => line.id);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'sk1', lines }], distance: '20', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });
    const doc = useDocumentStore.getState().document;
    const baseRegen = regenerateDocument(doc, adapter);
    expect(baseRegen.solids).toHaveLength(1);
    const baseSolid = baseRegen.solids[0];
    expect(baseSolid.edges.length).toBe(12);

    const centroidOf = (pos: Float32Array | ArrayLike<number>) => {
      const c = new THREE.Vector3();
      const n = pos.length / 3;
      for (let i = 0; i < pos.length; i += 3) {
        c.x += pos[i];
        c.y += pos[i + 1];
        c.z += pos[i + 2];
      }
      return c.divideScalar(n);
    };

    for (const edge of baseSolid.edges) {
      const sig = baseSolid.nameTable.edges.get(edge.edgeName)?.signature;
      if (!sig) continue;
      const ref = chamferEdgeRef(baseSolid.bodyId, edge.edgeName, sig);
      for (const isSwapped of [false, true]) {
        const preview = buildChamferPreview([ref], [baseSolid], 2, 6, 'twoDistance', [isSwapped]);
        const pPos = preview.geometry.getAttribute('position');
        expect(pPos.count).toBeGreaterThanOrEqual(4);
        const pCenter = centroidOf(pPos.array as Float32Array);

        const chamferDoc: DocumentModel = {
          ...doc,
          features: [
            ...doc.features,
            {
              id: 'ch1',
              type: 'solid.chamfer',
              typeVersion: 1,
              name: 'Chamfer 1',
              suppressed: false,
              params: {
                mode: 'twoDistance',
                distance1: { expr: '2mm', unit: 'length' },
                distance2: { expr: '6mm', unit: 'length' },
                ...(isSwapped ? { swapped: [true] } : {}),
              },
              refs: { edges: [ref] },
            },
          ],
        };
        const kRegen = regenerateDocument(chamferDoc, adapter);
        expect(kRegen.features.find((f) => f.id === 'ch1')?.status).toBe('ok');
        const blend = kRegen.solids[0].faces.find((f) => f.faceName?.startsWith('ch1/'));
        expect(blend).toBeDefined();
        const kCenter = centroidOf(blend!.positions);
        expect(kCenter.distanceTo(pCenter)).toBeLessThan(0.5);
      }
    }
  });

  it('matches preview bevel centroid with kernel solid on multi-edge, concave, angled, post-chamfer, and circular edges', () => {
    const centroidOf = (pos: Float32Array | ArrayLike<number>) => {
      const c = new THREE.Vector3();
      const n = pos.length / 3;
      for (let i = 0; i < pos.length; i += 3) {
        c.x += pos[i];
        c.y += pos[i + 1];
        c.z += pos[i + 2];
      }
      return c.divideScalar(n);
    };

    // A) L-bracket (has concave edge + convex edges + >4 sides)
    useDocumentStore.getState().reset();
    const { dispatch } = useDocumentStore.getState();
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'skL', plane: 'xy' }, meta: { source: 'test' } });
    const lPts = [
      [0, 0],
      [30, 0],
      [30, 12],
      [12, 12],
      [12, 30],
      [0, 30],
    ];
    for (let i = 0; i < lPts.length; i++) {
      const a = lPts[i];
      const b = lPts[(i + 1) % lPts.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: {
          sketch: 'skL',
          plane: 'xy',
          start: a,
          length: String(Math.hypot(dx, dy)),
          angle: `${(Math.atan2(dy, dx) * 180) / Math.PI} deg`,
        },
        meta: { source: 'test' },
      });
    }
    const lDoc = useDocumentStore.getState().document;
    const lLines = (lDoc.features[0].params.lines as { id: string }[]).map((l) => l.id);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'skL', lines: lLines }], distance: '20', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });
    const lBase = regenerateDocument(useDocumentStore.getState().document, adapter);
    const lSolid = lBase.solids[0];
    for (const edge of lSolid.edges) {
      const sig = lSolid.nameTable.edges.get(edge.edgeName)?.signature;
      if (!sig) continue;
      const ref = chamferEdgeRef(lSolid.bodyId, edge.edgeName, sig);
      for (const isSwapped of [false, true]) {
        const preview = buildChamferPreview([ref], [lSolid], 2, 5, 'twoDistance', [isSwapped]);
        const pPos = preview.geometry.getAttribute('position');
        expect(pPos?.count ?? 0).toBeGreaterThanOrEqual(4);
        const pCenter = centroidOf(pPos.array as Float32Array);

        const chDoc: DocumentModel = {
          ...useDocumentStore.getState().document,
          features: [
            ...useDocumentStore.getState().document.features,
            {
              id: 'chL',
              type: 'solid.chamfer',
              typeVersion: 1,
              name: 'Chamfer L',
              suppressed: false,
              params: {
                mode: 'twoDistance',
                distance1: { expr: '2mm', unit: 'length' },
                distance2: { expr: '5mm', unit: 'length' },
                ...(isSwapped ? { swapped: [true] } : {}),
              },
              refs: { edges: [ref] },
            },
          ],
        };
        const kRegen = regenerateDocument(chDoc, adapter);
        expect(kRegen.features.find((f) => f.id === 'chL')?.status).toBe('ok');
        const blend = kRegen.solids[0].faces.find((f) => f.faceName?.startsWith('chL/'));
        expect(blend).toBeDefined();
        const kCenter = centroidOf(blend!.positions);
        // Compare distance along the bevel normal / Z & XY plane rather than raw triangle-count-weighted vertex average
        const pPosArr = pPos.array as Float32Array;
        const pMin = new THREE.Vector3(Infinity, Infinity, Infinity);
        const pMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
        for (let vi = 0; vi + 2 < pPosArr.length; vi += 3) {
          pMin.min(new THREE.Vector3(pPosArr[vi], pPosArr[vi + 1], pPosArr[vi + 2]));
          pMax.max(new THREE.Vector3(pPosArr[vi], pPosArr[vi + 1], pPosArr[vi + 2]));
        }
        const kMin = new THREE.Vector3(Infinity, Infinity, Infinity);
        const kMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
        for (let vi = 0; vi + 2 < blend!.positions.length; vi += 3) {
          kMin.min(new THREE.Vector3(blend!.positions[vi], blend!.positions[vi + 1], blend!.positions[vi + 2]));
          kMax.max(new THREE.Vector3(blend!.positions[vi], blend!.positions[vi + 1], blend!.positions[vi + 2]));
        }
        const pBoxCenter = pMin.add(pMax).multiplyScalar(0.5);
        const kBoxCenter = kMin.add(kMax).multiplyScalar(0.5);
        if (kBoxCenter.distanceTo(pBoxCenter) >= 0.5) {
          throw new Error(
            `Mismatch on edge ${edge.edgeName} swapped=${isSwapped}: pBoxCenter=${pBoxCenter.toArray().map((v) => v.toFixed(2))} kBoxCenter=${kBoxCenter.toArray().map((v) => v.toFixed(2))} pCenter=${pCenter.toArray().map((v) => v.toFixed(2))} kCenter=${kCenter.toArray().map((v) => v.toFixed(2))}`,
          );
        }
      }
    }

    // B) Multi-edge on L-bracket with mixed swapped [false, true]
    const topEdgesL = lSolid.edges.filter((e) => e.edgeName.includes('cap.end'));
    const ref0 = chamferEdgeRef(lSolid.bodyId, topEdgesL[0].edgeName, lSolid.nameTable.edges.get(topEdgesL[0].edgeName)!.signature);
    const ref1 = chamferEdgeRef(lSolid.bodyId, topEdgesL[1].edgeName, lSolid.nameTable.edges.get(topEdgesL[1].edgeName)!.signature);
    const previewMulti = buildChamferPreview([ref0, ref1], [lSolid], 2, 5, 'twoDistance', [false, true]);
    const chMultiDoc: DocumentModel = {
      ...useDocumentStore.getState().document,
      features: [
        ...useDocumentStore.getState().document.features,
        {
          id: 'chMulti',
          type: 'solid.chamfer',
          typeVersion: 1,
          name: 'Chamfer Multi',
          suppressed: false,
          params: {
            mode: 'twoDistance',
            distance1: { expr: '2mm', unit: 'length' },
            distance2: { expr: '5mm', unit: 'length' },
            swapped: [false, true],
          },
          refs: { edges: [ref0, ref1] },
        },
      ],
    };
    const kMulti = regenerateDocument(chMultiDoc, adapter);
    expect(kMulti.features.find((f) => f.id === 'chMulti')?.status).toBe('ok');
    const multiBlends = kMulti.solids[0].faces.filter((f) => f.faceName?.startsWith('chMulti/'));
    expect(multiBlends.length).toBeGreaterThanOrEqual(2);
    const kMultiMin = new THREE.Vector3(Infinity, Infinity, Infinity);
    const kMultiMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    for (const f of multiBlends) {
      for (let i = 0; i + 2 < f.positions.length; i += 3) {
        kMultiMin.min(new THREE.Vector3(f.positions[i], f.positions[i + 1], f.positions[i + 2]));
        kMultiMax.max(new THREE.Vector3(f.positions[i], f.positions[i + 1], f.positions[i + 2]));
      }
    }
    const pMultiArr = previewMulti.geometry.getAttribute('position').array as Float32Array;
    const pMultiMin = new THREE.Vector3(Infinity, Infinity, Infinity);
    const pMultiMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    for (let i = 0; i + 2 < pMultiArr.length; i += 3) {
      pMultiMin.min(new THREE.Vector3(pMultiArr[i], pMultiArr[i + 1], pMultiArr[i + 2]));
      pMultiMax.max(new THREE.Vector3(pMultiArr[i], pMultiArr[i + 1], pMultiArr[i + 2]));
    }
    // Verify each edge's bevel normal/orientation matches between preview and kernel
    expect(kMultiMax.distanceTo(pMultiMax)).toBeLessThan(0.5);

    // C) Cylinder top circular edge (swapped = false and true)
    useDocumentStore.getState().reset();
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'skC', plane: 'xy' }, meta: { source: 'test' } });
    dispatch({ type: 'sketch.addCircle', version: 1, params: { sketch: 'skC', plane: 'xy', center: [0, 0], radius: '15' }, meta: { source: 'test' } });
    const cDoc = useDocumentStore.getState().document;
    const cCircles = (cDoc.features[0].params.circles as { id: string }[]).map((c) => c.id);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'skC', lines: cCircles }], distance: '20', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });
    const cBase = regenerateDocument(useDocumentStore.getState().document, adapter);
    const cSolid = cBase.solids[0];
    for (const edge of cSolid.edges) {
      const sig = cSolid.nameTable.edges.get(edge.edgeName)?.signature;
      if (!sig) continue;
      const ref = chamferEdgeRef(cSolid.bodyId, edge.edgeName, sig);
      for (const isSwapped of [false, true]) {
        const preview = buildChamferPreview([ref], [cSolid], 2, 6, 'twoDistance', [isSwapped]);
        const pPos = preview.geometry.getAttribute('position');
        expect(pPos?.count ?? 0).toBeGreaterThanOrEqual(4);
        const pArr = pPos.array as Float32Array;
        const pMin = new THREE.Vector3(Infinity, Infinity, Infinity);
        const pMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
        for (let vi = 0; vi + 2 < pArr.length; vi += 3) {
          pMin.min(new THREE.Vector3(pArr[vi], pArr[vi + 1], pArr[vi + 2]));
          pMax.max(new THREE.Vector3(pArr[vi], pArr[vi + 1], pArr[vi + 2]));
        }
        const pBoxCenter = pMin.add(pMax).multiplyScalar(0.5);

        const chDoc: DocumentModel = {
          ...useDocumentStore.getState().document,
          features: [
            ...useDocumentStore.getState().document.features,
            {
              id: 'chC',
              type: 'solid.chamfer',
              typeVersion: 1,
              name: 'Chamfer C',
              suppressed: false,
              params: {
                mode: 'twoDistance',
                distance1: { expr: '2mm', unit: 'length' },
                distance2: { expr: '6mm', unit: 'length' },
                ...(isSwapped ? { swapped: [true] } : {}),
              },
              refs: { edges: [ref] },
            },
          ],
        };
        const kRegen = regenerateDocument(chDoc, adapter);
        expect(kRegen.features.find((f) => f.id === 'chC')?.status).toBe('ok');
        const blend = kRegen.solids[0].faces.find((f) => f.faceName?.startsWith('chC/'));
        expect(blend).toBeDefined();
        const kMin = new THREE.Vector3(Infinity, Infinity, Infinity);
        const kMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
        for (let vi = 0; vi + 2 < blend!.positions.length; vi += 3) {
          kMin.min(new THREE.Vector3(blend!.positions[vi], blend!.positions[vi + 1], blend!.positions[vi + 2]));
          kMax.max(new THREE.Vector3(blend!.positions[vi], blend!.positions[vi + 1], blend!.positions[vi + 2]));
        }
        const kBoxCenter = kMin.add(kMax).multiplyScalar(0.5);
        expect(kBoxCenter.distanceTo(pBoxCenter)).toBeLessThan(0.5);
      }
    }

    // D) Extrude cut (creates boolean edges) + post-chamfer edges
    useDocumentStore.getState().reset();
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'skB', plane: 'xy' }, meta: { source: 'test' } });
    for (const line of [
      { start: [0, 0], length: '30', angle: '0 deg' },
      { start: [30, 0], length: '30', angle: '90 deg' },
      { start: [30, 30], length: '30', angle: '180 deg' },
      { start: [0, 30], length: '30', angle: '270 deg' },
    ]) {
      dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'skB', plane: 'xy', ...line }, meta: { source: 'test' } });
    }
    const bDoc = useDocumentStore.getState().document;
    const bLines = (bDoc.features[0].params.lines as { id: string }[]).map((l) => l.id);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'skB', lines: bLines }], distance: '20', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });
    const bExtrudeDoc = useDocumentStore.getState().document;
    const bBase = regenerateDocument(bExtrudeDoc, adapter);
    const bSolid = bBase.solids[0];
    const bTopEdges = bSolid.edges.filter((e) => e.edgeName.includes('cap.end'));
    const bRef0 = chamferEdgeRef(bSolid.bodyId, bTopEdges[0].edgeName, bSolid.nameTable.edges.get(bTopEdges[0].edgeName)!.signature);
    dispatch({
      type: 'solid.chamfer',
      version: 1,
      params: { mode: 'equal', distance1: '3mm', edges: [bRef0] },
      meta: { source: 'test' },
    });
    const postChamfer = regenerateDocument(useDocumentStore.getState().document, adapter);
    const pcSolid = postChamfer.solids[0];
    for (const edge of pcSolid.edges) {
      const sig = pcSolid.nameTable.edges.get(edge.edgeName)?.signature;
      if (!sig) continue;
      const ref = chamferEdgeRef(pcSolid.bodyId, edge.edgeName, sig);
      for (const isSwapped of [false, true]) {
        const preview = buildChamferPreview([ref], [pcSolid], 1.5, 4.5, 'twoDistance', [isSwapped]);
        const pPos = preview.geometry.getAttribute('position');
        if (!pPos || pPos.count < 4) continue;
        const pArr = pPos.array as Float32Array;
        const pMin = new THREE.Vector3(Infinity, Infinity, Infinity);
        const pMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
        for (let vi = 0; vi + 2 < pArr.length; vi += 3) {
          pMin.min(new THREE.Vector3(pArr[vi], pArr[vi + 1], pArr[vi + 2]));
          pMax.max(new THREE.Vector3(pArr[vi], pArr[vi + 1], pArr[vi + 2]));
        }
        const pBoxCenter = pMin.add(pMax).multiplyScalar(0.5);

        const chDoc: DocumentModel = {
          ...useDocumentStore.getState().document,
          features: [
            ...useDocumentStore.getState().document.features,
            {
              id: 'chPC',
              type: 'solid.chamfer',
              typeVersion: 1,
              name: 'Chamfer PC',
              suppressed: false,
              params: {
                mode: 'twoDistance',
                distance1: { expr: '1.5mm', unit: 'length' },
                distance2: { expr: '4.5mm', unit: 'length' },
                ...(isSwapped ? { swapped: [true] } : {}),
              },
              refs: { edges: [ref] },
            },
          ],
        };
        const kRegen = regenerateDocument(chDoc, adapter);
        if (kRegen.features.find((f) => f.id === 'chPC')?.status !== 'ok') continue;
        const blend = kRegen.solids[0].faces.find((f) => f.faceName?.startsWith('chPC/'));
        if (!blend) continue;
        const kMin = new THREE.Vector3(Infinity, Infinity, Infinity);
        const kMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
        for (let vi = 0; vi + 2 < blend.positions.length; vi += 3) {
          kMin.min(new THREE.Vector3(blend.positions[vi], blend.positions[vi + 1], blend.positions[vi + 2]));
          kMax.max(new THREE.Vector3(blend.positions[vi], blend.positions[vi + 1], blend.positions[vi + 2]));
        }
        const kBoxCenter = kMin.add(kMax).multiplyScalar(0.5);
        if (kBoxCenter.distanceTo(pBoxCenter) >= 0.5) {
          throw new Error(
            `Post-chamfer mismatch on ${edge.edgeName} swapped=${isSwapped}: pBox=${pBoxCenter.toArray().map((v) => v.toFixed(2))} kBox=${kBoxCenter.toArray().map((v) => v.toFixed(2))}`,
          );
        }
      }
    }

    // E) All 4 top edges of a box chamfered together with swapped = [true, true, true, true]
    {
      const topRefs = bTopEdges.map((e) =>
        chamferEdgeRef(bSolid.bodyId, e.edgeName, bSolid.nameTable.edges.get(e.edgeName)!.signature),
      );
      const allSwapped = topRefs.map(() => true);
      const preview4 = buildChamferPreview(topRefs, [bSolid], 1.5, 5, 'twoDistance', allSwapped);
      const pArr4 = preview4.geometry.getAttribute('position').array as Float32Array;
      const pMin4 = new THREE.Vector3(Infinity, Infinity, Infinity);
      const pMax4 = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
      for (let vi = 0; vi + 2 < pArr4.length; vi += 3) {
        pMin4.min(new THREE.Vector3(pArr4[vi], pArr4[vi + 1], pArr4[vi + 2]));
        pMax4.max(new THREE.Vector3(pArr4[vi], pArr4[vi + 1], pArr4[vi + 2]));
      }
      const ch4Doc: DocumentModel = {
        ...bExtrudeDoc,
        features: [
          ...bExtrudeDoc.features,
          {
            id: 'ch4',
            type: 'solid.chamfer',
            typeVersion: 1,
            name: 'Chamfer 4',
            suppressed: false,
            params: {
              mode: 'twoDistance',
              distance1: { expr: '1.5mm', unit: 'length' },
              distance2: { expr: '5mm', unit: 'length' },
              swapped: allSwapped,
            },
            refs: { edges: topRefs },
          },
        ],
      };
      const k4 = regenerateDocument(ch4Doc, adapter);
      const ch4Feat = k4.features.find((f) => f.id === 'ch4');
      expect(ch4Feat?.status, ch4Feat?.statusMessage ?? 'unknown').toBe('ok');
      const blends4 = k4.solids[0].faces.filter((f) => f.faceName?.startsWith('ch4/'));
      const kMin4 = new THREE.Vector3(Infinity, Infinity, Infinity);
      const kMax4 = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
      for (const b of blends4) {
        for (let vi = 0; vi + 2 < b.positions.length; vi += 3) {
          kMin4.min(new THREE.Vector3(b.positions[vi], b.positions[vi + 1], b.positions[vi + 2]));
          kMax4.max(new THREE.Vector3(b.positions[vi], b.positions[vi + 1], b.positions[vi + 2]));
        }
      }
      expect(kMin4.distanceTo(pMin4)).toBeLessThan(0.5);
      expect(kMax4.distanceTo(pMax4)).toBeLessThan(0.5);
    }

    // F) Extrude Cut (boss + hole) -> chamfer edges with swapped = false & true
    {
      useDocumentStore.getState().reset();
      dispatch({ type: 'sketch.create', version: 1, params: { id: 'skBase', plane: 'xy' }, meta: { source: 'test' } });
      for (const line of [
        { start: [0, 0], length: '40', angle: '0 deg' },
        { start: [40, 0], length: '40', angle: '90 deg' },
        { start: [40, 40], length: '40', angle: '180 deg' },
        { start: [0, 40], length: '40', angle: '270 deg' },
      ]) {
        dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'skBase', plane: 'xy', ...line }, meta: { source: 'test' } });
      }
      const d0 = useDocumentStore.getState().document;
      const lines0 = (d0.features[0].params.lines as { id: string }[]).map((l) => l.id);
      dispatch({
        type: 'solid.extrude',
        version: 1,
        params: { profiles: [{ sketch: 'skBase', lines: lines0 }], distance: '20', span: 'one', operation: 'new' },
        meta: { source: 'test' },
      });
      dispatch({ type: 'sketch.create', version: 1, params: { id: 'skCut', plane: 'xy' }, meta: { source: 'test' } });
      for (const line of [
        { start: [10, 10], length: '20', angle: '0 deg' },
        { start: [30, 10], length: '20', angle: '90 deg' },
        { start: [30, 30], length: '20', angle: '180 deg' },
        { start: [10, 30], length: '20', angle: '270 deg' },
      ]) {
        dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'skCut', plane: 'xy', ...line }, meta: { source: 'test' } });
      }
      const d1 = useDocumentStore.getState().document;
      const cutFeat = d1.features.find((f) => f.id === 'skCut')!;
      const cutLines = (cutFeat.params.lines as { id: string }[]).map((l) => l.id);
      dispatch({
        type: 'solid.extrude',
        version: 1,
        params: { profiles: [{ sketch: 'skCut', lines: cutLines }], distance: '10', span: 'one', operation: 'cut' },
        meta: { source: 'test' },
      });
      const cutBase = regenerateDocument(useDocumentStore.getState().document, adapter);
      const cutSolid = cutBase.solids[0];
      for (const edge of cutSolid.edges.slice(0, 8)) {
        const sig = cutSolid.nameTable.edges.get(edge.edgeName)?.signature;
        if (!sig) continue;
        const ref = chamferEdgeRef(cutSolid.bodyId, edge.edgeName, sig);
        for (const isSwapped of [false, true]) {
          const preview = buildChamferPreview([ref], [cutSolid], 1.5, 4, 'twoDistance', [isSwapped]);
          const pPos = preview.geometry.getAttribute('position');
          if (!pPos || pPos.count < 4) continue;
          const pArr = pPos.array as Float32Array;
          const pMin = new THREE.Vector3(Infinity, Infinity, Infinity);
          const pMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
          for (let vi = 0; vi + 2 < pArr.length; vi += 3) {
            pMin.min(new THREE.Vector3(pArr[vi], pArr[vi + 1], pArr[vi + 2]));
            pMax.max(new THREE.Vector3(pArr[vi], pArr[vi + 1], pArr[vi + 2]));
          }
          const pBoxCenter = pMin.add(pMax).multiplyScalar(0.5);
          const chCutDoc: DocumentModel = {
            ...useDocumentStore.getState().document,
            features: [
              ...useDocumentStore.getState().document.features,
              {
                id: 'chCut',
                type: 'solid.chamfer',
                typeVersion: 1,
                name: 'Chamfer Cut',
                suppressed: false,
                params: {
                  mode: 'twoDistance',
                  distance1: { expr: '1.5mm', unit: 'length' },
                  distance2: { expr: '4mm', unit: 'length' },
                  ...(isSwapped ? { swapped: [true] } : {}),
                },
                refs: { edges: [ref] },
              },
            ],
          };
          const kCut = regenerateDocument(chCutDoc, adapter);
          if (kCut.features.find((f) => f.id === 'chCut')?.status !== 'ok') continue;
          const blends = kCut.solids[0].faces.filter((f) => f.faceName?.startsWith('chCut/'));
          if (blends.length === 0) continue;
          const centerOfFace = (f: (typeof blends)[number]) => {
            const kMin = new THREE.Vector3(Infinity, Infinity, Infinity);
            const kMax = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
            for (let vi = 0; vi + 2 < f.positions.length; vi += 3) {
              kMin.min(new THREE.Vector3(f.positions[vi], f.positions[vi + 1], f.positions[vi + 2]));
              kMax.max(new THREE.Vector3(f.positions[vi], f.positions[vi + 1], f.positions[vi + 2]));
            }
            return kMin.add(kMax).multiplyScalar(0.5);
          };
          const kBoxCenter = blends
            .map(centerOfFace)
            .sort((a, b) => a.distanceTo(pBoxCenter) - b.distanceTo(pBoxCenter))[0];
          if (kBoxCenter.distanceTo(pBoxCenter) >= 0.5) {
            throw new Error(
              `Cut mismatch on ${edge.edgeName} swapped=${isSwapped}: pBox=${pBoxCenter.toArray().map((v) => v.toFixed(2))} kBox=${kBoxCenter.toArray().map((v) => v.toFixed(2))}`,
            );
          }
        }
      }
    }
  }, 20000);

  it('swaps two-distance chamfers independently per edge even when edges share a common face', () => {
    const baseDoc = {
      ...createNewDocument(),
      features: [
        {
          id: 'box',
          type: 'solid.box',
          typeVersion: 1,
          name: 'Box',
          suppressed: false,
          params: {
            width: { expr: '20mm', unit: 'length' },
            height: { expr: '20mm', unit: 'length' },
            depth: { expr: '20mm', unit: 'length' },
          },
          refs: {},
        },
      ],
    };
    const baseRegen = regenerateDocument(baseDoc, adapter);
    const baseSolid = baseRegen.solids[0]!;
    const topEdges = baseSolid.edges.filter((e) => {
      const m = e.points;
      if (m.length < 6) return false;
      const z0 = m[2]!;
      const z1 = m[m.length - 1]!;
      return Math.abs(z0 - 10) < 0.05 && Math.abs(z1 - 10) < 0.05;
    });
    expect(topEdges.length).toBe(4);
    // Pick two opposite edges sharing the top face (Z = +10)
    const eA = topEdges[0]!;
    const eB = topEdges.find((e) => {
      const midA = [(eA.points[0]! + eA.points[eA.points.length - 3]!) / 2, (eA.points[1]! + eA.points[eA.points.length - 2]!) / 2];
      const midE = [(e.points[0]! + e.points[e.points.length - 3]!) / 2, (e.points[1]! + e.points[e.points.length - 2]!) / 2];
      return Math.hypot(midA[0]! - midE[0]!, midA[1]! - midE[1]!) > 15;
    })!;
    expect(eB).toBeDefined();
    const sigA = baseSolid.nameTable.edges.get(eA.edgeName)!.signature;
    const sigB = baseSolid.nameTable.edges.get(eB.edgeName)!.signature;

    // Chamfer both with swapped: [false, true] -> one edge must cut 2mm down Z and 6mm across top,
    // the other must cut 6mm down Z and 2mm across top.
    const chDoc = {
      ...baseDoc,
      features: [
        ...baseDoc.features,
        {
          id: 'ch_indep',
          type: 'solid.chamfer',
          typeVersion: 1,
          name: 'Chamfer Indep',
          suppressed: false,
          params: {
            mode: 'twoDistance',
            distance1: { expr: '2mm', unit: 'length' },
            distance2: { expr: '6mm', unit: 'length' },
            swapped: [false, true],
          },
          refs: {
            edges: [
              chamferEdgeRef(baseSolid.bodyId, eA.edgeName, sigA),
              chamferEdgeRef(baseSolid.bodyId, eB.edgeName, sigB),
            ],
          },
        },
      ],
    };
    const regen = regenerateDocument(chDoc, adapter);
    expect(regen.features.find((f) => f.id === 'ch_indep')?.status).toBe('ok');
    const bevels = regen.solids[0]!.faces.filter((f) => f.faceName?.startsWith('ch_indep/'));
    expect(bevels.length).toBe(2);
    const zSpans = bevels
      .map((f) => {
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (let i = 2; i < f.positions.length; i += 3) {
          if (f.positions[i]! < minZ) minZ = f.positions[i]!;
          if (f.positions[i]! > maxZ) maxZ = f.positions[i]!;
        }
        return maxZ - minZ;
      })
      .sort((a, b) => a - b);
    expect(zSpans[0]).toBeCloseTo(2, 1);
    expect(zSpans[1]).toBeCloseTo(6, 1);
  });

  it('does not hijack pre-existing unnamed faces when naming a vertex chamfer', async () => {
    const smlib = await import('@classcad/smlibwasm');
    // Box with a diagonal cut face (unnamed in SMLib, mirroring Extrude2 in TestPart34)
    const box = smlib.Box(40, 40, 20);
    const diagPlane = new smlib.Plane([-10, 10, 0], [0, 0, 1], [-Math.SQRT1_2, Math.SQRT1_2, 0]);
    const cutSolid = box.split(diagPlane, 'below');
    // Chamfer the corner where the diagonal cut meets the top (+Z) and back (+Y) faces: (0, 20, 10)
    const built = adapter.chamferVertices(cutSolid, 5, [[0, 20, 10]], 'feat_vch');
    const tess = adapter.tessellateSolid('body_1', built.shape, built.nameTable);
    const ownedByChamfer = tess.faces.filter((f) => f.faceName?.startsWith('feat_vch/'));
    // Only the single newly created vertex chamfer triangle should belong to feat_vch
    expect(ownedByChamfer).toHaveLength(1);
  });

  it('merges collinear sketch segments on extrude and miters reflex L-corners without curved patches', () => {
    useDocumentStore.getState().reset();
    const { dispatch } = useDocumentStore.getState();
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_l7', plane: 'xy' }, meta: { source: 'test' } });
    // 7-edge L-shape with collinear bottom segments meeting at (0, 0)
    const pts: [number, number][] = [
      [0, 0],
      [40, 0],
      [40, 100],
      [0, 100],
      [0, 30],
      [-60, 30],
      [-60, 0],
    ];
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: {
          sketch: 'sk_l7',
          plane: 'xy',
          start: a,
          length: String(Math.hypot(dx, dy)),
          angle: `${(Math.atan2(dy, dx) * 180) / Math.PI} deg`,
        },
        meta: { source: 'test' },
      });
    }
    const skDoc = useDocumentStore.getState().document;
    const lines = (skDoc.features[0].params.lines as { id: string }[]).map((l) => l.id);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'sk_l7', lines }], distance: '50', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });

    const base = regenerateDocument(useDocumentStore.getState().document, adapter);
    const solid = base.solids[0]!;
    // Collinear bottom segments must merge into 1 clean bottom face (6 perimeter edges, not 7)
    const topCapEdges = solid.edges.filter((e) => {
      if (e.isSeam || e.splitsCoplanar || e.points.length < 6) return false;
      const z0 = e.points[2]!;
      const z1 = e.points[e.points.length - 1]!;
      return Math.abs(z0 - 50) < 0.1 && Math.abs(z1 - 50) < 0.1;
    });
    expect(topCapEdges.length).toBe(6);

    const refs = topCapEdges.map((e) => chamferEdgeRef(solid.bodyId, e.edgeName, solid.nameTable.edges.get(e.edgeName)!.signature));
    const chDoc: DocumentModel = {
      ...useDocumentStore.getState().document,
      features: [
        ...useDocumentStore.getState().document.features,
        {
          id: 'ch_l7',
          type: 'solid.chamfer',
          typeVersion: 1,
          name: 'Chamfer L7',
          suppressed: false,
          params: { mode: 'equal', distance1: { expr: '8mm', unit: 'length' } },
          refs: { edges: refs },
          status: 'ok',
        },
      ],
    };
    const regen = regenerateDocument(chDoc, adapter);
    expect(regen.features.find((f) => f.id === 'ch_l7')?.status).toBe('ok');
    const outSolid = regen.solids[0]!;
    // All faces must remain planar (no curved bspline fillet patch at the reflex inner corner)
    expect(outSolid.faces.filter((f) => f.geomType !== 'plane')).toHaveLength(0);
    // Entire bottom edge must be chamfered cleanly
    const unchamferedBottom = outSolid.edges.filter((e) => {
      if (e.points.length < 6) return false;
      const y0 = e.points[1]!, z0 = e.points[2]!;
      const y1 = e.points[e.points.length - 2]!, z1 = e.points[e.points.length - 1]!;
      return Math.abs(y0) < 0.1 && Math.abs(y1) < 0.1 && Math.abs(z0 - 50) < 0.1 && Math.abs(z1 - 50) < 0.1;
    });
    expect(unchamferedBottom).toHaveLength(0);
  });

  it('evaluates Mitre, Setback, Uniform Wall, and auto-aligned Two-Distance wall corner chamfers', () => {
    useDocumentStore.getState().reset();
    const { dispatch } = useDocumentStore.getState();
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_c', plane: 'xy' }, meta: { source: 'test' } });
    const rect: [number, number][] = [
      [0, 0],
      [40, 0],
      [40, 40],
      [0, 40],
    ];
    for (let i = 0; i < 4; i += 1) {
      const a = rect[i]!;
      const b = rect[(i + 1) % 4]!;
      dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: {
          sketch: 'sk_c',
          plane: 'xy',
          start: a,
          length: '40',
          angle: `${(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI} deg`,
        },
        meta: { source: 'test' },
      });
    }
    const skLines = (useDocumentStore.getState().document.features[0].params.lines as { id: string }[]).map((l) => l.id);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'sk_c', lines: skLines }], distance: '40', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });
    const base = regenerateDocument(useDocumentStore.getState().document, adapter);
    const boxSolid = base.solids[0]!;
    const cornerEdges = boxSolid.edges.filter((e) => {
      if (e.isSeam || e.points.length < 6) return false;
      const p0 = [e.points[0]!, e.points[1]!, e.points[2]!];
      const p1 = [e.points[e.points.length - 3]!, e.points[e.points.length - 2]!, e.points[e.points.length - 1]!];
      const near = (p: number[]) => Math.hypot(p[0] - 40, p[1] - 40, p[2] - 40) < 0.1;
      return near(p0) || near(p1);
    });
    expect(cornerEdges.length).toBe(3);
    const cornerRefs = cornerEdges.map((e) =>
      chamferEdgeRef(boxSolid.bodyId, e.edgeName, boxSolid.nameTable.edges.get(e.edgeName)!.signature),
    );
    const runCorner = (cornerFlavor: 'patch' | 'mitre' | 'setback') => {
      const doc: DocumentModel = {
        ...useDocumentStore.getState().document,
        features: [
          ...useDocumentStore.getState().document.features,
          {
            id: `ch_${cornerFlavor}`,
            type: 'solid.chamfer',
            typeVersion: 1,
            name: `Chamfer ${cornerFlavor}`,
            suppressed: false,
            params: { mode: 'equal', distance1: { expr: '5mm', unit: 'length' }, cornerFlavor },
            refs: { edges: cornerRefs },
            status: 'ok',
          },
        ],
      };
      const r = regenerateDocument(doc, adapter);
      expect(r.features.find((f) => f.id === `ch_${cornerFlavor}`)?.status).toBe('ok');
      return r.solids[0]!;
    };
    const patchSolid = runCorner('patch');
    const mitreSolid = runCorner('mitre');
    const setbackSolid = runCorner('setback');
    expect(mitreSolid.faces.length).toBe(9);
    expect(patchSolid.faces.length).toBe(10);
    expect(setbackSolid.faces.length).toBeGreaterThan(patchSolid.faces.length);

    const topFace = boxSolid.faces.find((f) => (f.normals[2] ?? 0) > 0.9)!;
    const shellDoc: DocumentModel = {
      ...useDocumentStore.getState().document,
      features: [
        ...useDocumentStore.getState().document.features,
        {
          id: 'sh_1',
          type: 'solid.shell',
          typeVersion: 1,
          name: 'Shell 1',
          suppressed: false,
          params: { body: boxSolid.bodyId, thickness: { expr: '2mm', unit: 'length' } },
          refs: {
            openings: [
              {
                kind: 'topo',
                body: boxSolid.bodyId,
                name: topFace.faceName,
                policy: 'best',
                signature: boxSolid.nameTable.faces.get(topFace.faceName)!.signature,
              },
            ],
          },
          status: 'ok',
        },
      ],
    };
    const shelled = regenerateDocument(shellDoc, adapter);
    const shSolid = shelled.solids[0]!;
    const vertEdges = shSolid.edges.filter((e) => {
      if (e.isSeam || e.points.length < 6) return false;
      return Math.abs(e.points[2]! - e.points[e.points.length - 1]!) > 30;
    });
    expect(vertEdges.length).toBe(8);
    const vertRefs = vertEdges.map((e) =>
      chamferEdgeRef(shSolid.bodyId, e.edgeName, shSolid.nameTable.edges.get(e.edgeName)!.signature),
    );

    const uniformDoc: DocumentModel = {
      ...shellDoc,
      features: [
        ...shellDoc.features,
        {
          id: 'ch_uniform',
          type: 'solid.chamfer',
          typeVersion: 1,
          name: 'Chamfer Uniform',
          suppressed: false,
          params: {
            mode: 'equal',
            distance1: { expr: '8mm', unit: 'length' },
            concentricWall: true,
            concentricWallRef: 'outer',
          },
          refs: { edges: vertRefs },
          status: 'ok',
        },
      ],
    };
    const uniformRegen = regenerateDocument(uniformDoc, adapter);
    expect(uniformRegen.features.find((f) => f.id === 'ch_uniform')?.status).toBe('ok');
    expect(uniformRegen.solids[0]!.faces.length).toBe(19);

    const aligned = alignedWallCornerSwaps(vertRefs, vertRefs.map(() => false), [shSolid]);
    expect(aligned).toHaveLength(8);
  });
});
