import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../solid/extrude';
import '../../solid/extrudeEval';
import '../../solid/textFeature';
import '../../solid/textEval';
import { gcadBridge } from '../../core/commands/bridge';
import { useDocumentStore } from '../../core/commands/store';
import { signatureFromOrigin, topoFaceRef } from '../../core/naming/topoRef';
import type { SketchText } from '../../sketch/text';
import { SMLibKernelAdapter } from '../adapter';
import {
  applyMeshFeaturesToPrintMeshes,
  applyMeshSolidTextToPrintMesh,
  collectMeshSolidTextSpecs,
  ensureManifold,
} from '../meshBoolean';
import { buildDocumentBodies, regenerateDocument } from '../regen';
import { parameterContext } from '../../core/expressions/parameters';
import { buildFaceKeyMap, positionsBbox, resolveFaceAppearance } from '../../core/appearance/faceSelect';

/** Hollow rectangular "O": outer 6x8 = 48 mm², hole 3x4 = 12 mm² => net area = 36 mm². */
const LETTER_O: SketchText = {
  id: 'txt_mesh_1',
  origin: [0, 0],
  content: 'O',
  fontId: 'inter',
  fontFamily: 'Inter',
  fontUrl: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@5.2.5/latin-400-normal.ttf',
  sizeMm: 8,
  bold: false,
  italic: false,
  tracking: 0,
  lineHeight: 1.2,
  scaleY: 1,
  angle: 0,
  contours: [
    [
      [-3, -4],
      [3, -4],
      [3, 4],
      [-3, 4],
    ],
    [
      [-1.5, -2],
      [-1.5, 2],
      [1.5, 2],
      [1.5, -2],
    ],
  ],
  bbox: { min: [-3, -4], max: [3, 4] },
};

function makeBoxDoc(width = 30, depth = 30, height = 20) {
  expect(
    gcadBridge.callCommand({
      type: 'sketch.create',
      params: { id: 'sk_box', plane: 'xy' },
    }).ok,
  ).toBe(true);
  const hw = width / 2;
  const hd = depth / 2;
  const pts: [number, number][] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  const lineIds: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    const id = `l_${i}`;
    lineIds.push(id);
    const a = pts[i]!;
    const b = pts[(i + 1) % 4]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    expect(
      gcadBridge.callCommand({
        type: 'sketch.addLine',
        params: { id, sketch: 'sk_box', plane: 'xy', start: a, length: `${len} mm`, angle: `${ang} deg` },
      }).ok,
    ).toBe(true);
  }
  expect(
    gcadBridge.callCommand({
      type: 'solid.extrude',
      params: {
        id: 'ext_box',
        profiles: [{ sketch: 'sk_box', lines: lineIds }],
        distance: `${height} mm`,
        distance2: '0',
        span: 'one',
        operation: 'new',
      },
    }).ok,
  ).toBe(true);
}

describe('Mesh-mode solid.text (manifold-3d)', () => {
  const adapter = new SMLibKernelAdapter();

  beforeAll(async () => {
    await Promise.all([adapter.init(), ensureManifold()]);
  });

  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('embosses and cuts planar solid text in Mesh mode without adding faces to SMLib B-Rep', () => {
    makeBoxDoc(30, 30, 20);
    const base = regenerateDocument(useDocumentStore.getState().document, adapter);
    const boxSolid = base.solids[0]!;
    const topFace = boxSolid.faces.find((f) => {
      const z = f.positions[2] ?? 0;
      return Math.abs(z - 20) < 0.01;
    })!;
    expect(topFace).toBeTruthy();
    const baseVolume = 30 * 30 * 20; // 18000 mm³

    // 1. Emboss +2 mm in Mesh mode => +36 * 2 = +72 mm³
    expect(
      gcadBridge.callCommand({
        type: 'solid.text',
        params: {
          id: 'txt_emboss',
          bodyId: boxSolid.bodyId,
          face: topoFaceRef(boxSolid.bodyId, topFace.faceName, signatureFromOrigin([0, 0, 20])),
          frame: {
            kind: 'plane',
            origin: [0, 0, 20],
            uDir: [1, 0, 0],
            vDir: [0, 1, 0],
            normal: [0, 0, 1],
          },
          wrapMode: 'flat',
          text: LETTER_O,
          depth: '2',
          representation: 'mesh',
        },
      }).ok,
    ).toBe(true);

    const embossDoc = useDocumentStore.getState().document;
    const embossRes = regenerateDocument(embossDoc, adapter);
    const embossRep = embossRes.features.find((f) => f.id === 'txt_emboss')!;
    expect(embossRep.status).toBe('ok');
    expect(embossRep.faceNames).toEqual(['txt_emboss/mesh']);
    expect(embossRep.edgeNames.length).toBeGreaterThan(0);
    expect(embossRep.edgeNames.every((n) => n.startsWith('txt_emboss/mesh_edge_'))).toBe(true);

    const embossSolid = embossRes.solids[0]!;
    expect(embossSolid.volume).toBeCloseTo(baseVolume + 72, 0);
    // Original 6 B-Rep faces preserved + individual mesh text faces (cap + walls, each with unique pickToken)
    const meshFaces = embossSolid.faces.filter((f) => f.faceName === 'txt_emboss/mesh');
    expect(meshFaces.length).toBeGreaterThan(1);
    expect(meshFaces.every((f) => f.isMeshFeature && Boolean(f.pickToken))).toBe(true);
    expect(new Set(meshFaces.map((f) => f.pickToken)).size).toBe(meshFaces.length);
    expect(embossSolid.faces.filter((f) => !f.isMeshFeature).length).toBe(6);
    expect(embossSolid.edges.some((e) => e.edgeName.startsWith('txt_emboss/mesh_edge_'))).toBe(true);
    // Underlying B-Rep body still untouched (6 faces in nameTable)
    const { bodies: brepBodies } = buildDocumentBodies(embossDoc, adapter);
    expect(brepBodies[0]!.nameTable.faces.size).toBe(6);

    // 2. Switch to Cut (-3 mm) in Mesh mode => -36 * 3 = -108 mm³
    expect(
      gcadBridge.callCommand({
        type: 'solid.text',
        params: {
          id: 'txt_emboss',
          bodyId: boxSolid.bodyId,
          face: topoFaceRef(boxSolid.bodyId, topFace.faceName, signatureFromOrigin([0, 0, 20])),
          frame: {
            kind: 'plane',
            origin: [0, 0, 20],
            uDir: [1, 0, 0],
            vDir: [0, 1, 0],
            normal: [0, 0, 1],
          },
          wrapMode: 'flat',
          text: LETTER_O,
          depth: '-3',
          representation: 'mesh',
        },
      }).ok,
    ).toBe(true);

    const cutRes = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(cutRes.solids[0]!.volume).toBeCloseTo(baseVolume - 108, 0);
  });

  it('pushing the top face down 1 mm after a 3 mm Mesh-mode cut leaves a 2 mm deep cut', () => {
    makeBoxDoc(30, 30, 20);
    const base = regenerateDocument(useDocumentStore.getState().document, adapter);
    const boxSolid = base.solids[0]!;
    const topFace = boxSolid.faces.find((f) => Math.abs((f.positions[2] ?? 0) - 20) < 0.01)!;

    // Step 2: Cut 3 mm into top face (Z = 17..20) in Mesh mode
    expect(
      gcadBridge.callCommand({
        type: 'solid.text',
        params: {
          id: 'txt_cut',
          bodyId: boxSolid.bodyId,
          face: topoFaceRef(boxSolid.bodyId, topFace.faceName, signatureFromOrigin([0, 0, 20])),
          frame: {
            kind: 'plane',
            origin: [0, 0, 20],
            uDir: [1, 0, 0],
            vDir: [0, 1, 0],
            normal: [0, 0, 1],
          },
          wrapMode: 'flat',
          text: LETTER_O,
          depth: '-3',
          representation: 'mesh',
        },
      }).ok,
    ).toBe(true);

    // Step 3: Push top face down by 1 mm (Z = 20 -> 19)
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'push_top',
          face: { body: boxSolid.bodyId, face: topFace.faceName, at: [0, 0, 20] },
          distance: '-1 mm',
          span: 'one',
          operation: 'cut',
        },
      }).ok,
    ).toBe(true);

    const res = regenerateDocument(useDocumentStore.getState().document, adapter);
    const pushRep = res.features.find((f) => f.id === 'push_top')!;
    expect(pushRep.status).toBe('ok');
    // Box is now 30*30*19 = 17100 mm³, text cut spans Z = 17..19 (2 mm deep) => -36 * 2 = -72 mm³
    expect(res.solids[0]!.volume).toBeCloseTo(30 * 30 * 19 - 72, 0);
  });

  it('switches freely between Mesh and B-Rep via feature.setRepresentation and builds watertight print meshes', async () => {
    makeBoxDoc(30, 30, 20);
    const base = regenerateDocument(useDocumentStore.getState().document, adapter);
    const boxSolid = base.solids[0]!;
    const topFace = boxSolid.faces.find((f) => Math.abs((f.positions[2] ?? 0) - 20) < 0.01)!;

    expect(
      gcadBridge.callCommand({
        type: 'solid.text',
        params: {
          id: 'txt_toggle',
          bodyId: boxSolid.bodyId,
          face: topoFaceRef(boxSolid.bodyId, topFace.faceName, signatureFromOrigin([0, 0, 20])),
          frame: {
            kind: 'plane',
            origin: [0, 0, 20],
            uDir: [1, 0, 0],
            vDir: [0, 1, 0],
            normal: [0, 0, 1],
          },
          wrapMode: 'flat',
          text: LETTER_O,
          depth: '2',
          representation: 'mesh',
        },
      }).ok,
    ).toBe(true);

    // Verify print mesh applies the mesh boolean cleanly
    const M = await ensureManifold();
    const docMesh = useDocumentStore.getState().document;
    const { bodies } = buildDocumentBodies(docMesh, adapter);
    const rawPrint = adapter.printMesh(bodies[0]!.shape, 0.05, 12);
    const specs = collectMeshSolidTextSpecs(docMesh.features, docMesh.features.length, parameterContext(docMesh));
    const finalPrint = applyMeshSolidTextToPrintMesh(M, rawPrint, specs);
    expect(finalPrint.indices.length).toBeGreaterThan(rawPrint.indices.length);

    // Switch to B-Rep
    expect(
      gcadBridge.callCommand({
        type: 'feature.setRepresentation',
        params: { id: 'txt_toggle', representation: 'brep' },
      }).ok,
    ).toBe(true);
    const brepRes = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(brepRes.solids[0]!.faces.some((f) => f.isMeshFeature)).toBe(false);
    expect(brepRes.solids[0]!.faces.length).toBeGreaterThan(6);
    expect(brepRes.solids[0]!.volume).toBeCloseTo(30 * 30 * 20 + 72, 0);

    // Switch back to Mesh
    expect(
      gcadBridge.callCommand({
        type: 'feature.setRepresentation',
        params: { id: 'txt_toggle', representation: 'mesh' },
      }).ok,
    ).toBe(true);
    const meshRes = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(meshRes.solids[0]!.faces.some((f) => f.isMeshFeature)).toBe(true);
    expect(meshRes.solids[0]!.volume).toBeCloseTo(30 * 30 * 20 + 72, 0);
  });

  it('extrudes sketch profiles in Mesh mode (new body, join, cut) and exports standalone print meshes', async () => {
    // 1. Standalone New Body in Mesh mode (10x10x5 = 500 mm³) with zero SMLib B-Rep bodies
    expect(
      gcadBridge.callCommand({
        type: 'sketch.create',
        params: { id: 'sk_svg', plane: 'xy' },
      }).ok,
    ).toBe(true);
    const sq: [number, number][] = [
      [-5, -5],
      [5, -5],
      [5, 5],
      [-5, 5],
    ];
    const sqIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const id = `sq_${i}`;
      sqIds.push(id);
      const a = sq[i]!;
      const b = sq[(i + 1) % 4]!;
      expect(
        gcadBridge.callCommand({
          type: 'sketch.addLine',
          params: {
            id,
            sketch: 'sk_svg',
            plane: 'xy',
            start: a,
            length: `${Math.hypot(b[0] - a[0], b[1] - a[1])} mm`,
            angle: `${(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI} deg`,
          },
        }).ok,
      ).toBe(true);
    }
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'ext_mesh_new',
          profiles: [{ sketch: 'sk_svg', lines: sqIds }],
          distance: '5 mm',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_mesh_only',
          representation: 'mesh',
        },
      }).ok,
    ).toBe(true);

    const docNew = useDocumentStore.getState().document;
    const { bodies: brepOnly } = buildDocumentBodies(docNew, adapter);
    expect(brepOnly).toHaveLength(0); // SMLib never built it!

    const resNew = regenerateDocument(docNew, adapter);
    expect(resNew.solids).toHaveLength(1);
    expect(resNew.solids[0]!.bodyId).toBe('body_mesh_only');
    expect(resNew.solids[0]!.volume).toBeCloseTo(500, 0);
    expect(resNew.solids[0]!.faces.every((f) => f.isMeshFeature)).toBe(true);
    expect(resNew.solids[0]!.edges.some((e) => e.edgeName.startsWith('ext_mesh_new/mesh_edge_'))).toBe(true);

    // Verify 3D Print emits the standalone mesh body
    const M = await ensureManifold();
    const printList: { bodyId: string; positions: Float32Array; indices: Uint32Array }[] = [];
    applyMeshFeaturesToPrintMeshes(
      M,
      docNew,
      docNew.features.length,
      parameterContext(docNew),
      printList,
      new Set(['body_mesh_only']),
    );
    expect(printList).toHaveLength(1);
    expect(printList[0]!.indices.length).toBeGreaterThan(0);

    // 2. Switch standalone Mesh extrude to B-Rep via feature.setRepresentation
    expect(
      gcadBridge.callCommand({
        type: 'feature.setRepresentation',
        params: { id: 'ext_mesh_new', representation: 'brep' },
      }).ok,
    ).toBe(true);
    const resBrep = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(resBrep.solids[0]!.faces.some((f) => f.isMeshFeature)).toBe(false);
    expect(resBrep.solids[0]!.faces.length).toBe(6);
    expect(resBrep.solids[0]!.volume).toBeCloseTo(500, 0);

    // 3. Cut a 4x4x3 pocket into the B-Rep body using a Mesh-mode extrude (500 - 48 = 452 mm³)
    expect(
      gcadBridge.callCommand({
        type: 'sketch.create',
        params: { id: 'sk_cut', plane: 'xy' },
      }).ok,
    ).toBe(true);
    const hole: [number, number][] = [
      [-2, -2],
      [2, -2],
      [2, 2],
      [-2, 2],
    ];
    const holeIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const id = `h_${i}`;
      holeIds.push(id);
      const a = hole[i]!;
      const b = hole[(i + 1) % 4]!;
      expect(
        gcadBridge.callCommand({
          type: 'sketch.addLine',
          params: {
            id,
            sketch: 'sk_cut',
            plane: 'xy',
            start: a,
            length: `${Math.hypot(b[0] - a[0], b[1] - a[1])} mm`,
            angle: `${(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI} deg`,
          },
        }).ok,
      ).toBe(true);
    }
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'ext_mesh_cut',
          profiles: [{ sketch: 'sk_cut', lines: holeIds }],
          distance: '3 mm',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_mesh_only',
          representation: 'mesh',
        },
      }).ok,
    ).toBe(true);

    const resCut = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(resCut.solids[0]!.volume).toBeCloseTo(452, 0);
    expect(resCut.solids[0]!.faces.some((f) => f.faceName === 'ext_mesh_cut/mesh')).toBe(true);
  });

  it('supports ultra-shallow 0.02 mm and 0.005 mm multi-loop SVG cuts on a face-hosted sketch in Mesh mode', () => {
    makeBoxDoc(30, 30, 20);
    const base = regenerateDocument(useDocumentStore.getState().document, adapter);
    const boxSolid = base.solids[0]!;
    const topFace = boxSolid.faces.find((f) => Math.abs((f.positions[2] ?? 0) - 20) < 0.01)!;

    // Create a sketch hosted on the top face (Z = 20)
    expect(
      gcadBridge.callCommand({
        type: 'sketch.create',
        params: {
          id: 'sk_top_svg',
          plane: 'xy',
          placement: {
            origin: [0, 0, 20],
            x: [1, 0, 0],
            y: [0, 1, 0],
            normal: [0, 0, 1],
          },
          host: topoFaceRef(boxSolid.bodyId, topFace.faceName, signatureFromOrigin([0, 0, 20])),
        },
      }).ok,
    ).toBe(true);

    // Add two nested/adjacent loops (outer 10x10 = 100 mm² and inner 4x4 = 16 mm²)
    const addSquare = (prefix: string, half: number): string[] => {
      const pts: [number, number][] = [
        [-half, -half],
        [half, -half],
        [half, half],
        [-half, half],
      ];
      const ids: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        const id = `${prefix}_${i}`;
        ids.push(id);
        const a = pts[i]!;
        const b = pts[(i + 1) % 4]!;
        expect(
          gcadBridge.callCommand({
            type: 'sketch.addLine',
            params: {
              id,
              sketch: 'sk_top_svg',
              plane: 'xy',
              start: a,
              length: `${Math.hypot(b[0] - a[0], b[1] - a[1])} mm`,
              angle: `${(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI} deg`,
            },
          }).ok,
        ).toBe(true);
      }
      return ids;
    };
    const outerIds = addSquare('svg_out', 5);
    const innerIds = addSquare('svg_in', 2);

    // Cut BOTH loops -0.02 mm deep in Mesh mode (net cut area = 100 mm² => -2.0 mm³)
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'ext_shallow_02',
          profiles: [
            { sketch: 'sk_top_svg', lines: outerIds, at: [3.5, 0] },
            { sketch: 'sk_top_svg', lines: innerIds, at: [0, 0] },
          ],
          distance: '-0.02 mm',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: boxSolid.bodyId,
          representation: 'mesh',
        },
      }).ok,
    ).toBe(true);

    const res02 = regenerateDocument(useDocumentStore.getState().document, adapter);
    const rep02 = res02.features.find((f) => f.id === 'ext_shallow_02')!;
    expect(rep02.status).toBe('ok');
    expect(res02.solids[0]!.faces.some((f) => f.faceName === 'ext_shallow_02/mesh')).toBe(true);
    expect(res02.solids[0]!.edges.some((e) => e.edgeName.startsWith('ext_shallow_02/mesh_edge_'))).toBe(true);
    expect(res02.solids[0]!.volume).toBeCloseTo(18000 - 2.0, 1);

    // Update depth to -0.005 mm (5 microns!) — still cuts cleanly and produces visible edges
    expect(
      gcadBridge.callCommand({
        type: 'feature.update',
        params: {
          id: 'ext_shallow_02',
          params: { distance: { expr: '-0.005 mm', unit: 'length' } },
        },
      }).ok,
    ).toBe(true);

    const res005 = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res005.features.find((f) => f.id === 'ext_shallow_02')!.status).toBe('ok');
    expect(res005.solids[0]!.faces.some((f) => f.faceName === 'ext_shallow_02/mesh')).toBe(true);
    expect(res005.solids[0]!.edges.some((e) => e.edgeName.startsWith('ext_shallow_02/mesh_edge_'))).toBe(true);
    expect(res005.solids[0]!.volume).toBeCloseTo(18000 - 0.5, 1);
  });

  it('preserves per-face colors seamlessly across B-Rep <-> Mesh switches on multi-island -0.02 mm cuts', () => {
    makeBoxDoc(40, 20, 10);
    const base = regenerateDocument(useDocumentStore.getState().document, adapter);
    const boxSolid = base.solids[0]!;
    const topFace = boxSolid.faces.find((f) => Math.abs((f.positions[2] ?? 0) - 10) < 0.01)!;

    expect(
      gcadBridge.callCommand({
        type: 'sketch.create',
        params: {
          id: 'sk_two_islands',
          plane: 'xy',
          placement: { origin: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
          host: topoFaceRef(boxSolid.bodyId, topFace.faceName, signatureFromOrigin([0, 0, 10])),
        },
      }).ok,
    ).toBe(true);

    const addRect = (prefix: string, cx: number): string[] => {
      const pts: [number, number][] = [
        [cx - 3, -3],
        [cx + 3, -3],
        [cx + 3, 3],
        [cx - 3, 3],
      ];
      const ids: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        const id = `${prefix}_${i}`;
        ids.push(id);
        const a = pts[i]!;
        const b = pts[(i + 1) % 4]!;
        expect(
          gcadBridge.callCommand({
            type: 'sketch.addLine',
            params: {
              id,
              sketch: 'sk_two_islands',
              plane: 'xy',
              start: a,
              length: `${Math.hypot(b[0] - a[0], b[1] - a[1])} mm`,
              angle: `${(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI} deg`,
            },
          }).ok,
        ).toBe(true);
      }
      return ids;
    };
    const leftIds = addRect('left', -8);
    const rightIds = addRect('right', 8);

    // Cut both islands -0.02 mm in B-Rep mode first
    expect(
      gcadBridge.callCommand({
        type: 'solid.extrude',
        params: {
          id: 'ext_two_color',
          profiles: [
            { sketch: 'sk_two_islands', lines: leftIds, at: [-8, 0] },
            { sketch: 'sk_two_islands', lines: rightIds, at: [8, 0] },
          ],
          distance: '-0.02 mm',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: boxSolid.bodyId,
        },
      }).ok,
    ).toBe(true);

    // 1. Find the LEFT island floor face in B-Rep mode and color ONLY it gold (#f59e0b)
    const brep1 = regenerateDocument(useDocumentStore.getState().document, adapter).solids[0]!;
    const brepKeys1 = buildFaceKeyMap(brep1);
    const findIslandFloor = (solid: typeof brep1, targetX: number) =>
      solid.faces.findIndex((f) => {
        const b = positionsBbox(f.positions);
        if (!b) return false;
        const cx = (b.min[0] + b.max[0]) * 0.5;
        const zSpan = b.max[2] - b.min[2];
        return Math.abs(cx - targetX) < 1 && zSpan < 0.005 && Math.abs(b.min[2] - 9.98) < 0.01;
      });
    const leftBrepIdx = findIslandFloor(brep1, -8);
    const rightBrepIdx = findIslandFloor(brep1, 8);
    expect(leftBrepIdx).toBeGreaterThanOrEqual(0);
    expect(rightBrepIdx).toBeGreaterThanOrEqual(0);

    const faceApps: Record<string, { color: string }> = {
      [brepKeys1[leftBrepIdx]!]: { color: '#f59e0b' },
    };

    // 2. Switch to Mesh mode: LEFT floor stays gold, RIGHT floor stays unpainted!
    expect(
      gcadBridge.callCommand({
        type: 'feature.setRepresentation',
        params: { id: 'ext_two_color', representation: 'mesh' },
      }).ok,
    ).toBe(true);
    const meshSolid = regenerateDocument(useDocumentStore.getState().document, adapter).solids[0]!;
    const meshKeys = buildFaceKeyMap(meshSolid);
    const leftMeshIdx = findIslandFloor(meshSolid, -8);
    const rightMeshIdx = findIslandFloor(meshSolid, 8);
    expect(leftMeshIdx).toBeGreaterThanOrEqual(0);
    expect(rightMeshIdx).toBeGreaterThanOrEqual(0);

    const leftMeshFace = meshSolid.faces[leftMeshIdx]!;
    const rightMeshFace = meshSolid.faces[rightMeshIdx]!;
    expect(
      resolveFaceAppearance(faceApps, meshKeys[leftMeshIdx]!, {
        bbox: positionsBbox(leftMeshFace.positions)!,
        positions: leftMeshFace.positions,
        indices: leftMeshFace.indices,
      })?.spec.color,
    ).toBe('#f59e0b');
    expect(
      resolveFaceAppearance(faceApps, meshKeys[rightMeshIdx]!, {
        bbox: positionsBbox(rightMeshFace.positions)!,
        positions: rightMeshFace.positions,
        indices: rightMeshFace.indices,
      }),
    ).toBeNull();

    // 3. Paint RIGHT floor blue (#38bdf8) in Mesh mode, then switch back to B-Rep!
    faceApps[meshKeys[rightMeshIdx]!] = { color: '#38bdf8' };
    expect(
      gcadBridge.callCommand({
        type: 'feature.setRepresentation',
        params: { id: 'ext_two_color', representation: 'brep' },
      }).ok,
    ).toBe(true);
    const brep2 = regenerateDocument(useDocumentStore.getState().document, adapter).solids[0]!;
    const brepKeys2 = buildFaceKeyMap(brep2);
    const leftBrepIdx2 = findIslandFloor(brep2, -8);
    const rightBrepIdx2 = findIslandFloor(brep2, 8);
    const leftBrepFace2 = brep2.faces[leftBrepIdx2]!;
    const rightBrepFace2 = brep2.faces[rightBrepIdx2]!;
    expect(
      resolveFaceAppearance(faceApps, brepKeys2[leftBrepIdx2]!, {
        bbox: positionsBbox(leftBrepFace2.positions)!,
        positions: leftBrepFace2.positions,
        indices: leftBrepFace2.indices,
      })?.spec.color,
    ).toBe('#f59e0b');
    expect(
      resolveFaceAppearance(faceApps, brepKeys2[rightBrepIdx2]!, {
        bbox: positionsBbox(rightBrepFace2.positions)!,
        positions: rightBrepFace2.positions,
        indices: rightBrepFace2.indices,
      })?.spec.color,
    ).toBe('#38bdf8');
  });
});
