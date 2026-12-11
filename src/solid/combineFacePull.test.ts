import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import './extrudeTool';
import './extrudeEval';
import './move';
import './chamfer';
import './combine';
import type { DocumentModel } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { useSelectionStore } from '../session/selection';
import { parameterContext } from '../core/expressions/parameters';
import { findOwningChamferFeature, useChamferStore } from './chamferSession';
import { sketchFacePreviewDocument } from './filletPreview';
import { useFilletStore } from './filletSession';
import { effectiveFaceBinding, featureTouchesBody, useExtrudeStore } from './session';
import { findFaceBinding, solveSketchForFaceDrag } from './sketchFaceLink';

/**
 * Build a 2-body document mirroring Kerno_K:
 * - Body1: base block (Extrude 1 on XY)
 * - Body2: rectangular spike (Extrude 2 on XY) moved + chamfered on its bottom edges + moved into Body1
 * - Combine 1: subtract Body2 from Body1 (keepTools: true)
 *
 * The resulting cutout on Body1 contains both:
 * - angled planar walls whose faceName starts with Chamfer 1's feature id, and
 * - straight side walls whose faceName starts with Extrude 2's feature id.
 */
async function buildCombinedCutoutDoc(): Promise<{
  doc: DocumentModel;
  adapter: SMLibKernelAdapter;
  body1Id: string;
  body2Id: string;
  chamferId: string;
  extrude2Id: string;
}> {
  const { dispatch } = useDocumentStore.getState();
  const addRect = (sketch: string, half: number): string[] => {
    const pts: [number, number][] = [[-half, -half], [half, -half], [half, half], [-half, half]];
    const lineIds: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % 4];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: {
          sketch,
          plane: 'xy',
          start: a,
          length: `${Math.hypot(dx, dy)} mm`,
          angle: `${(Math.atan2(dy, dx) * 180) / Math.PI} deg`,
        },
        meta: { source: 'test' },
      });
      const sk = useDocumentStore.getState().document.features.find((f) => f.id === sketch)!;
      const lines = (sk.params.lines as Array<{ id: string }>) ?? [];
      lineIds.push(lines[lines.length - 1]!.id);
    }
    for (let i = 0; i < 4; i += 1) {
      const a = lineIds[i]!;
      const b = lineIds[(i + 1) % 4]!;
      dispatch({
        type: 'sketch.addConstraint',
        version: 1,
        params: { sketch, kind: 'coincident', refs: [`${a}_p2`, `${b}_p1`] },
        meta: { source: 'test' },
      });
      dispatch({
        type: 'sketch.addConstraint',
        version: 1,
        params: { sketch, kind: i % 2 === 0 ? 'horizontal' : 'vertical', refs: [a] },
        meta: { source: 'test' },
      });
    }
    return lineIds;
  };

  // Sketch1 + Extrude1 -> Body1 (40x40x30 block)
  dispatch({
    type: 'sketch.create',
    version: 1,
    params: { id: 'sk_base', plane: 'xy' },
    meta: { source: 'test' },
  });
  const baseLines = addRect('sk_base', 20);
  dispatch({
    type: 'solid.extrude',
    version: 1,
    params: {
      profiles: [{ sketch: 'sk_base', lines: baseLines }],
      distance: '30',
      span: 'one',
      operation: 'new',
    },
    meta: { source: 'test' },
  });
  const body1Id = String(useDocumentStore.getState().document.features[1].params.body);

  // Sketch2 + Extrude2 -> Body2 (10x10x16 spike)
  dispatch({
    type: 'sketch.create',
    version: 1,
    params: { id: 'sk_spike', plane: 'xy' },
    meta: { source: 'test' },
  });
  const spikeLines = addRect('sk_spike', 5);
  dispatch({
    type: 'solid.extrude',
    version: 1,
    params: {
      profiles: [{ sketch: 'sk_spike', lines: spikeLines }],
      distance: '16',
      span: 'one',
      operation: 'new',
    },
    meta: { source: 'test' },
  });
  const extrude2Feat = useDocumentStore.getState().document.features[3];
  const extrude2Id = extrude2Feat.id;
  const body2Id = String(extrude2Feat.params.body);

  // Evaluate so we can pick Body2's bottom edges for Chamfer 1
  const adapter = new SMLibKernelAdapter();
  await adapter.init();
  const preChamfer = regenerateDocument(useDocumentStore.getState().document, adapter);
  const b2Solid = preChamfer.solids.find((s) => s.bodyId === body2Id)!;
  const bottomEdges = (b2Solid.edges ?? [])
    .filter((e) => {
      let maxZ = -Infinity;
      for (let i = 2; i < e.points.length; i += 3) maxZ = Math.max(maxZ, e.points[i]);
      return maxZ < 0.5;
    })
    .map((e) => ({
      kind: 'topo' as const,
      body: body2Id,
      name: e.edgeName,
      signature: {
        entity: 'edge' as const,
        geomType: 'line' as const,
        frame: [0, 0, 0] as [number, number, number],
        centroid: [0, 0, 0] as [number, number, number],
        size: 10,
        bbox: [-5, -5, 0, 5, 5, 0] as [number, number, number, number, number, number],
        neighborNames: [],
      },
      policy: 'best' as const,
    }));
  expect(bottomEdges.length).toBe(4);

  // Chamfer 1 on Body2's bottom edges -> pointed spike
  dispatch({
    type: 'solid.chamfer',
    version: 1,
    params: { edges: bottomEdges, distance1: '3', mode: 'equal' },
    meta: { source: 'test' },
  });
  const chamferId = useDocumentStore.getState().document.features[4].id;

  // Move Body2 up so its chamfered bottom sits inside the top of Body1 (z = 22..38)
  dispatch({
    type: 'solid.move',
    version: 1,
    params: { body: body2Id, tx: '0', ty: '0', tz: '22', rx: '0', ry: '0', rz: '0' },
    meta: { source: 'test' },
  });

  // Combine 1: subtract Body2 from Body1
  dispatch({
    type: 'solid.combine',
    version: 1,
    params: { operation: 'cut', targetBodies: [body1Id], toolBodies: [body2Id], keepTools: true },
    meta: { source: 'test' },
  });

  return {
    doc: useDocumentStore.getState().document,
    adapter,
    body1Id,
    body2Id,
    chamferId,
    extrude2Id,
  };
}

describe('Push / Pull (Q) on Boolean Combine cutout walls', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useExtrudeStore.getState().close();
    useChamferStore.getState().close();
    useFilletStore.getState().close();
  });

  it('never jumps back to tool-body Chamfer or binds to tool-body Sketch, and widens cutout walls cleanly', async () => {
    const { doc, adapter, body1Id, chamferId, extrude2Id } = await buildCombinedCutoutDoc();
    const res = regenerateDocument(doc, adapter);
    expect(res.features.every((f) => f.status !== 'error')).toBe(true);

    const b1 = res.solids.find((s) => s.bodyId === body1Id)!;
    const angledFaces = b1.faces.filter((f) => f.faceName.startsWith(`${chamferId}/`));
    const sideFaces = b1.faces.filter(
      (f) => f.faceName.startsWith(`${extrude2Id}/`) && Math.abs(f.normals[2] || 0) < 0.5,
    );
    expect(angledFaces.length).toBeGreaterThanOrEqual(4);
    expect(sideFaces.length).toBeGreaterThanOrEqual(4);

    const toPicked = (f: (typeof angledFaces)[number]) => {
      const n = f.positions.length / 3;
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let i = 0; i + 2 < f.positions.length; i += 3) {
        cx += f.positions[i];
        cy += f.positions[i + 1];
        cz += f.positions[i + 2];
      }
      return {
        bodyId: body1Id,
        faceName: f.faceName,
        origin: [cx / n, cy / n, cz / n] as [number, number, number],
        normal: [f.normals[0] || 0, f.normals[1] || 0, f.normals[2] || 0] as [number, number, number],
      };
    };

    // 1. Clicking an angled cutout wall on Body1 and pressing Q must NOT jump back to Chamfer 1 on Body2
    const angledPick = toPicked(angledFaces[0]);
    expect(findOwningChamferFeature(angledPick.faceName, doc, body1Id)).toBeNull();
    useSelectionStore.getState().setFace(angledPick);
    useExtrudeStore.getState().open();
    expect(useChamferStore.getState().active).toBe(false);
    expect(useExtrudeStore.getState().active).toBe(true);
    expect(useExtrudeStore.getState().editingId).toBeNull();
    expect(effectiveFaceBinding(useExtrudeStore.getState())).toBeNull();
    expect(useDocumentStore.getState().document.rollbackIndex).toBeNull();

    // Typing a negative offset (-0.3) automatically infers 'cut' so the face moves outward into Body1
    useExtrudeStore.getState().setDistance('-0.3', 'type');
    expect(useExtrudeStore.getState().operation).toBe('cut');

    // 2. Clicking a straight cutout wall on Body1 and pressing Q must NOT bind to Extrude2/Sketch2 on Body2
    useExtrudeStore.getState().close();
    const sidePick = toPicked(sideFaces[0]);
    expect(findFaceBinding(doc, sidePick)).toBeNull();
    useSelectionStore.getState().setFace(sidePick);
    useExtrudeStore.getState().open();
    expect(useExtrudeStore.getState().active).toBe(true);
    expect(useExtrudeStore.getState().editingId).toBeNull();
    expect(effectiveFaceBinding(useExtrudeStore.getState())).toBeNull();

    // 3. Real WASM kernel evaluation:
    //    (a) Pushing ONE angled cutout wall (-1.0mm) moves ONLY that face (like Fusion 360):
    //        the bottom floor and opposite angled wall stay pinned at 0.00mm drift!
    //    (b) Pulling OUT (+1.0mm) on an angled wall OR straight side wall does the exact mirror
    //        opposite of pushing in (same face count, NO extruded rectangular step!).
    const baseFaceCount = b1.faces.length;
    const planeOffset = (f: (typeof b1.faces)[number]) => {
      const p = toPicked(f);
      return p.origin[0] * p.normal[0] + p.origin[1] * p.normal[1] + p.origin[2] * p.normal[2];
    };
    const leftAngled = angledFaces.find((f) => (f.normals[0] || 0) > 0.5)!;
    const rightAngled = angledFaces.find((f) => (f.normals[0] || 0) < -0.5)!;
    const bottomFloor = b1.faces.find(
      (f) => f.faceName.startsWith(`${extrude2Id}/`) && (f.normals[2] || 0) > 0.9,
    )!;
    expect(leftAngled).toBeTruthy();
    expect(rightAngled).toBeTruthy();
    expect(bottomFloor).toBeTruthy();
    const origLeftPlane = planeOffset(leftAngled);
    const origRightPlane = planeOffset(rightAngled);
    const origFloorPlane = planeOffset(bottomFloor);

    const runPull = (label: string, group: typeof angledFaces, dist: string, op: 'cut' | 'join') => {
      const nextDoc: DocumentModel = {
        ...doc,
        features: [
          ...doc.features,
          {
            id: `feat_pull_${label}`,
            type: 'solid.extrude',
            typeVersion: 1,
            name: `Pull ${label}`,
            suppressed: false,
            params:
              group.length === 1
                ? {
                    face: { body: body1Id, face: group[0].faceName },
                    distance: { expr: dist, unit: 'length' },
                    distance2: { expr: '0', unit: 'length' },
                    span: 'one',
                    operation: op,
                    body: body1Id,
                  }
                : {
                    faces: group.map((f) => ({ body: body1Id, face: f.faceName, at: toPicked(f).origin })),
                    distance: { expr: dist, unit: 'length' },
                    distance2: { expr: '0', unit: 'length' },
                    span: 'one',
                    operation: op,
                    body: body1Id,
                  },
            refs: {},
          },
        ],
      };
      const out = regenerateDocument(nextDoc, adapter);
      expect(out.features[out.features.length - 1]?.status).toBe('ok');
      return out.solids.find((s) => s.bodyId === body1Id)!;
    };

    // Push left angled wall IN (-1.0mm): ONLY left angled wall moves, floor & right angled wall stay fixed!
    const pushedAngled = runPull('angled_in', [leftAngled], '-1.0', 'cut');
    expect(pushedAngled.faces.length).toBe(baseFaceCount);
    const afterLeftIn = pushedAngled.faces.find((f) => f.faceName === leftAngled.faceName)!;
    const afterRightIn = pushedAngled.faces.find((f) => f.faceName === rightAngled.faceName)!;
    const afterFloorIn = pushedAngled.faces.find((f) => f.faceName === bottomFloor.faceName)!;
    expect(planeOffset(afterLeftIn)).toBeCloseTo(origLeftPlane - 1.0, 2);
    expect(planeOffset(afterRightIn)).toBeCloseTo(origRightPlane, 2);
    expect(planeOffset(afterFloorIn)).toBeCloseTo(origFloorPlane, 2);

    // Pull left angled wall OUT (+1.0mm): exact opposite — same face count, floor & right wall fixed!
    const pulledAngled = runPull('angled_out', [leftAngled], '1.0', 'join');
    expect(pulledAngled.faces.length).toBe(baseFaceCount);
    const afterLeftOut = pulledAngled.faces.find((f) => f.faceName === leftAngled.faceName)!;
    const afterRightOut = pulledAngled.faces.find((f) => f.faceName === rightAngled.faceName)!;
    const afterFloorOut = pulledAngled.faces.find((f) => f.faceName === bottomFloor.faceName)!;
    expect(planeOffset(afterLeftOut)).toBeCloseTo(origLeftPlane + 1.0, 2);
    expect(planeOffset(afterRightOut)).toBeCloseTo(origRightPlane, 2);
    expect(planeOffset(afterFloorOut)).toBeCloseTo(origFloorPlane, 2);

    // Side wall push IN (-0.5mm) and pull OUT (+0.5mm): both keep exact face count (no extruded step!)
    const pushedSide = runPull('side_in', [sideFaces[0]], '-0.5', 'cut');
    const pulledSide = runPull('side_out', [sideFaces[0]], '0.5', 'join');
    expect(pushedSide.faces.length).toBe(baseFaceCount);
    expect(pulledSide.faces.length).toBe(baseFaceCount);

    // Multi-face widen (-0.3mm) and shrink (+0.3mm) on all cutout walls together
    runPull('all_walls_in', [...angledFaces, ...sideFaces], '-0.3', 'cut');
    runPull('all_walls_out', [...angledFaces, ...sideFaces], '0.3', 'join');
  });

  it('detects later Combine features on the body so dragging its top face preserves the cutout in live preview', async () => {
    const { doc, adapter, body1Id, body2Id } = await buildCombinedCutoutDoc();
    const baseRegen = await regenerateDocument(doc, adapter);
    const body1Solid = baseRegen.solids.find((s) => s.bodyId === body1Id)!;
    expect(body1Solid).toBeTruthy();

    const combineFeat = doc.features.find((f) => f.type === 'solid.combine')!;
    expect(featureTouchesBody(combineFeat, body1Id)).toBe(true);
    expect(featureTouchesBody(combineFeat, body2Id)).toBe(true);
    expect(featureTouchesBody(combineFeat, 'body_unrelated')).toBe(false);

    // Sketches hosted on the body must not count as solid body modifications on their own.
    const sketch1 = doc.features.find((f) => f.type === 'sketch')!;
    expect(featureTouchesBody(sketch1, body1Id)).toBe(false);

    // Find Body1's outer top flat face (+Y side wall of Extrude1 at y = +20) that contains the Combine cutout opening.
    const topFace = body1Solid.faces.find(
      (f) =>
        f.geomType === 'plane' &&
        f.signature &&
        f.signature.frame[4] > 0.99 &&
        f.signature.centroid[1] > 19.5,
    )!;
    expect(topFace).toBeTruthy();

    const binding = findFaceBinding(doc, {
      bodyId: body1Id,
      faceName: topFace.faceName,
      origin: topFace.signature!.centroid,
      normal: [0, 1, 0],
    });
    expect(binding?.kind).toBe('sketch-curve');
    if (!binding || binding.kind !== 'sketch-curve') return;

    const { solvedParams } = solveSketchForFaceDrag(binding, 2, parameterContext(doc), {
      allowDimensionEdit: false,
      slideAlongAdjacent: true,
    });
    const previewDoc = sketchFacePreviewDocument(
      doc,
      binding.sketchId,
      solvedParams as unknown as Record<string, unknown>,
    );
    const previewRegen = await regenerateDocument(previewDoc, adapter);
    const previewBody1 = previewRegen.solids.find((s) => s.bodyId === body1Id)!;
    expect(previewBody1).toBeTruthy();
    // Pulling the top face up by 2mm keeps the Combine cutout faces instead of dropping back to a bare 6-face box.
    expect(previewBody1.faces.length).toBeGreaterThan(6);
    const previewTopFace = previewBody1.faces.find((f) => f.faceName === topFace.faceName)!;
    expect(previewTopFace.signature!.centroid[1]).toBeCloseTo(topFace.signature!.centroid[1] + 2, 1);
  });
});
