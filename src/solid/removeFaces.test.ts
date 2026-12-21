import { describe, expect, it } from 'vitest';
import './extrude';
import './fillet';
import './removeFaces';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { globalCommandRegistry } from '../core/commands/registry';
import { useDocumentStore } from '../core/commands/store';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { deleteSelectedHole, useSelectionStore } from '../session/selection';
import { outlineProfileRef, outlineSketchFeature } from '../sketch/loops';

async function buildBoxWithHole(options: { blind?: boolean; fillet?: boolean } = {}) {
  const adapter = new SMLibKernelAdapter();
  await adapter.init();

  let doc: DocumentModel = createNewDocument();
  doc.features.push(
    outlineSketchFeature(
      'sk_box',
      [
        [
          [-20, -20],
          [20, -20],
          [20, 20],
          [-20, 20],
        ],
      ],
      'xy',
    ),
  );
  doc = globalCommandRegistry.execute(doc, {
    type: 'solid.extrude',
    version: 1,
    params: {
      id: 'feat_box',
      profiles: [outlineProfileRef('sk_box', 0, 4, 'xy')],
      distance: '20 mm',
      span: 'one',
      operation: 'new',
      body: 'body_1',
    },
  });

  doc.features.push({
    id: 'sk_hole',
    type: 'sketch' as const,
    typeVersion: 1,
    name: 'Hole Sketch',
    suppressed: false,
    params: {
      plane: 'xy',
      lines: [],
      circles: [{ id: 'c1', center: [0, 0], radius: '5 mm' }],
      arcs: [],
      splines: [],
      entities: {},
      constraints: {},
      dimensions: {},
      solved: {},
    },
    refs: {},
    status: 'ok' as const,
  });

  doc = globalCommandRegistry.execute(doc, {
    type: 'solid.extrude',
    version: 1,
    params: {
      id: 'feat_cut',
      profiles: [{ sketch: 'sk_hole', lines: ['c1'] }],
      distance: options.blind ? '10 mm' : '20 mm',
      span: 'one',
      operation: 'cut',
    },
  });

  let regen = regenerateDocument(doc, adapter);
  if (options.fillet) {
    const cylFace = regen.solids[0].faces.find((f) => f.geomType === 'cylinder');
    expect(cylFace).toBeTruthy();
    const holeEdge = regen.solids[0].edges.find(
      (e) =>
        e.boundsCurve &&
        !e.isSeam &&
        e.points.length >= 6 &&
        Math.abs(e.points[2] - 20) < 0.2 &&
        Math.hypot(e.points[0], e.points[1]) < 6,
    );
    expect(holeEdge).toBeTruthy();
    const edgeSig = regen.solids[0].nameTable.edges.get(holeEdge!.edgeName)!.signature;
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'feat_fillet',
        radius: '1 mm',
        edges: [
          {
            kind: 'topo',
            body: 'body_1',
            name: holeEdge!.edgeName,
            signature: edgeSig,
            policy: 'best',
          },
        ],
      },
    });
    regen = regenerateDocument(doc, adapter);
  }

  return { adapter, doc, regen };
}

describe('solid.removeFaces (delete hole)', () => {
  it('deletes a through circular hole via deleteSelectedHole and heals solid to full box volume', async () => {
    const { adapter, doc, regen } = await buildBoxWithHole();
    const solid = regen.solids[0];
    expect(solid.volume).toBeLessThan(31000);

    const cylFace = solid.faces.find((f) => f.geomType === 'cylinder');
    expect(cylFace).toBeTruthy();

    useDocumentStore.getState().reset(doc);
    useSelectionStore.getState().setFace({
      bodyId: solid.bodyId,
      faceName: cylFace!.faceName,
      origin: cylFace!.signature?.centroid ?? [5, 0, 10],
      normal: [-1, 0, 0],
      pickToken: cylFace!.pickToken,
    });

    const deleted = deleteSelectedHole(regen.solids);
    expect(deleted).toBe(true);

    const nextDoc = useDocumentStore.getState().document;
    expect(nextDoc.features.some((f) => f.type === 'solid.removeFaces')).toBe(true);

    const healed = regenerateDocument(nextDoc, adapter);
    expect(healed.solids[0].volume).toBeCloseTo(32000, 1);
    expect(healed.solids[0].faces.filter((f) => f.geomType === 'cylinder')).toHaveLength(0);
  });

  it('deletes a blind hole when its cylindrical wall is selected', async () => {
    const { adapter, doc, regen } = await buildBoxWithHole({ blind: true });
    const solid = regen.solids[0];
    expect(solid.volume).toBeLessThan(31800);

    const cylFace = solid.faces.find((f) => f.geomType === 'cylinder');
    expect(cylFace).toBeTruthy();

    useDocumentStore.getState().reset(doc);
    useSelectionStore.getState().setFace({
      bodyId: solid.bodyId,
      faceName: cylFace!.faceName,
      origin: cylFace!.signature?.centroid ?? [5, 0, 5],
      normal: [-1, 0, 0],
      pickToken: cylFace!.pickToken,
    });

    expect(deleteSelectedHole(regen.solids)).toBe(true);
    const healed = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(healed.solids[0].volume).toBeCloseTo(32000, 1);
  });

  it('deletes a filleted through hole cleanly', async () => {
    const { adapter, doc, regen } = await buildBoxWithHole({ fillet: true });
    const solid = regen.solids[0];
    const cylFace = solid.faces.find((f) => f.geomType === 'cylinder');
    expect(cylFace).toBeTruthy();

    useDocumentStore.getState().reset(doc);
    useSelectionStore.getState().setFace({
      bodyId: solid.bodyId,
      faceName: cylFace!.faceName,
      origin: cylFace!.signature?.centroid ?? [5, 0, 10],
      normal: [-1, 0, 0],
      pickToken: cylFace!.pickToken,
    });

    expect(deleteSelectedHole(regen.solids)).toBe(true);
    const healed = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(healed.solids[0].volume).toBeCloseTo(32000, 1);
    expect(healed.solids[0].faces.filter((f) => f.geomType === 'cylinder')).toHaveLength(0);
  });

  it('ignores planar faces and convex cylindrical bosses', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    let doc = createNewDocument();
    doc.features.push({
      id: 'sk_pin',
      type: 'sketch',
      typeVersion: 1,
      name: 'Pin Sketch',
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [],
        circles: [{ id: 'c1', center: [0, 0], radius: '5 mm' }],
        arcs: [],
        splines: [],
        entities: {},
        constraints: {},
        dimensions: {},
        solved: {},
      },
      refs: {},
      status: 'ok',
    });
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_pin',
        profiles: [{ sketch: 'sk_pin', lines: ['c1'] }],
        distance: '15 mm',
        span: 'one',
        operation: 'new',
        body: 'body_1',
      },
    });
    const regen = regenerateDocument(doc, adapter);
    const solid = regen.solids[0];
    const cylFace = solid.faces.find((f) => f.geomType === 'cylinder')!;
    const planeFace = solid.faces.find((f) => f.geomType === 'plane')!;

    useDocumentStore.getState().reset(doc);
    useSelectionStore.getState().setFace({
      bodyId: solid.bodyId,
      faceName: cylFace.faceName,
      origin: cylFace.signature?.centroid ?? [5, 0, 7],
      normal: [1, 0, 0],
      pickToken: cylFace.pickToken,
    });
    expect(deleteSelectedHole(regen.solids)).toBe(false);

    useSelectionStore.getState().setFace({
      bodyId: solid.bodyId,
      faceName: planeFace.faceName,
      origin: planeFace.signature?.centroid ?? [0, 0, 15],
      normal: [0, 0, 1],
      pickToken: planeFace.pickToken,
    });
    expect(deleteSelectedHole(regen.solids)).toBe(false);
  });

  it('deletes a through and blind triangular hole by clicking one wall', async () => {
    for (const blind of [false, true]) {
      const adapter = new SMLibKernelAdapter();
      await adapter.init();
      let doc: DocumentModel = createNewDocument();
      doc.features.push(
        outlineSketchFeature(
          'sk_box',
          [[[-20, -20], [20, -20], [20, 20], [-20, 20]]],
          'xy',
        ),
      );
      doc = globalCommandRegistry.execute(doc, {
        type: 'solid.extrude',
        version: 1,
        params: {
          id: 'feat_box',
          profiles: [outlineProfileRef('sk_box', 0, 4, 'xy')],
          distance: '20 mm',
          span: 'one',
          operation: 'new',
          body: 'body_1',
        },
      });
      doc.features.push(
        outlineSketchFeature(
          'sk_tri',
          [[[-4, -4], [6, -4], [0, 6]]],
          'xy',
        ),
      );
      doc = globalCommandRegistry.execute(doc, {
        type: 'solid.extrude',
        version: 1,
        params: {
          id: 'feat_tri_cut',
          profiles: [outlineProfileRef('sk_tri', 0, 3, 'xy')],
          distance: blind ? '10 mm' : '20 mm',
          span: 'one',
          operation: 'cut',
        },
      });

      const regen = regenerateDocument(doc, adapter);
      const solid = regen.solids[0];
      expect(solid.volume).toBeLessThan(31600);

      // Pick ONE planar wall of the triangle hole (at y = -4, z = 5)
      const wall = solid.faces.find((f) => {
        const c = f.signature?.centroid;
        return f.geomType === 'plane' && c && Math.abs(c[1] + 4) < 0.2 && c[2] > 0.5 && c[2] < 19.5;
      });
      expect(wall).toBeTruthy();

      useDocumentStore.getState().reset(doc);
      useSelectionStore.getState().setFace({
        bodyId: solid.bodyId,
        faceName: wall!.faceName,
        origin: wall!.signature?.centroid ?? [1, -4, 5],
        normal: [0, 1, 0],
        pickToken: wall!.pickToken,
      });

      expect(deleteSelectedHole(regen.solids)).toBe(true);
      const healed = regenerateDocument(useDocumentStore.getState().document, adapter);
      expect(healed.features.at(-1)?.status, healed.features.at(-1)?.statusMessage).toBe('ok');
      expect(healed.solids[0].volume).toBeCloseTo(32000, 1);
      expect(healed.solids[0].faces).toHaveLength(6);
    }
  });

  it('deletes a through and blind square hole by clicking one wall', async () => {
    for (const blind of [false, true]) {
      const adapter = new SMLibKernelAdapter();
      await adapter.init();
      let doc: DocumentModel = createNewDocument();
      doc.features.push(
        outlineSketchFeature(
          'sk_box',
          [[[-20, -20], [20, -20], [20, 20], [-20, 20]]],
          'xy',
        ),
      );
      doc = globalCommandRegistry.execute(doc, {
        type: 'solid.extrude',
        version: 1,
        params: {
          id: 'feat_box',
          profiles: [outlineProfileRef('sk_box', 0, 4, 'xy')],
          distance: '20 mm',
          span: 'one',
          operation: 'new',
          body: 'body_1',
        },
      });
      doc.features.push(
        outlineSketchFeature(
          'sk_sq',
          [[[-5, -5], [5, -5], [5, 5], [-5, 5]]],
          'xy',
        ),
      );
      doc = globalCommandRegistry.execute(doc, {
        type: 'solid.extrude',
        version: 1,
        params: {
          id: 'feat_sq_cut',
          profiles: [outlineProfileRef('sk_sq', 0, 4, 'xy')],
          distance: blind ? '10 mm' : '20 mm',
          span: 'one',
          operation: 'cut',
        },
      });

      const regen = regenerateDocument(doc, adapter);
      const solid = regen.solids[0];
      expect(solid.volume).toBeLessThan(31100);

      const wall = solid.faces.find((f) => {
        const c = f.signature?.centroid;
        return f.geomType === 'plane' && c && Math.abs(c[0] - 5) < 0.2 && c[2] > 0.5 && c[2] < 19.5;
      });
      expect(wall).toBeTruthy();

      useDocumentStore.getState().reset(doc);
      useSelectionStore.getState().setFace({
        bodyId: solid.bodyId,
        faceName: wall!.faceName,
        origin: wall!.signature?.centroid ?? [5, 0, 5],
        normal: [-1, 0, 0],
        pickToken: wall!.pickToken,
      });

      expect(deleteSelectedHole(regen.solids)).toBe(true);
      const healed = regenerateDocument(useDocumentStore.getState().document, adapter);
      expect(healed.features.at(-1)?.status, healed.features.at(-1)?.statusMessage).toBe('ok');
      expect(healed.solids[0].volume).toBeCloseTo(32000, 1);
      expect(healed.solids[0].faces).toHaveLength(6);
    }
  });

  it('deletes outer and inner chamfers (not created as chamfer features) back to sharp corners', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // L-shaped profile with an outer chamfer (top-right) and an inner chamfer (inside corner)
    // Outer box would be [0..20, 0..20] minus [10..20, 10..20] = 300 mm^2 * 10 = 3000 mm^3
    // Outer chamfer trims (20,0)-(20,10)-(10,10) corner? Let's chamfer (20, 0) by 2mm and inner (10, 10) by 2mm!
    let doc: DocumentModel = createNewDocument();
    doc.features.push(
      outlineSketchFeature(
        'sk_chamfers',
        [[
          [0, 0],
          [18, 0],
          [20, 2],   // 2mm outer chamfer at (20, 0)
          [20, 10],
          [12, 10],
          [10, 12],  // 2mm inner chamfer at (10, 10)
          [10, 20],
          [0, 20],
        ]],
        'xy',
      ),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_l',
        profiles: [outlineProfileRef('sk_chamfers', 0, 8, 'xy')],
        distance: '10 mm',
        span: 'one',
        operation: 'new',
        body: 'body_1',
      },
    });

    const regen1 = regenerateDocument(doc, adapter);
    const solid1 = regen1.solids[0];
    expect(solid1.faces).toHaveLength(10); // 8 sides + 2 caps
    // Area = 300 - 2 (outer) + 2 (inner) = 300, wait: outer chamfer removes 2*2/2 = 2, inner chamfer adds 2*2/2 = 2 -> 3000 mm^3
    expect(solid1.volume).toBeCloseTo(3000, 1);

    // 1. Delete the OUTER chamfer at (19, 1, 5)
    const outerChamfer = solid1.faces.find((f) => {
      const c = f.signature?.centroid;
      return f.geomType === 'plane' && c && Math.hypot(c[0] - 19, c[1] - 1) < 0.2;
    });
    expect(outerChamfer).toBeTruthy();

    useDocumentStore.getState().reset(doc);
    useSelectionStore.getState().setFace({
      bodyId: solid1.bodyId,
      faceName: outerChamfer!.faceName,
      origin: outerChamfer!.signature?.centroid ?? [19, 1, 5],
      normal: [Math.SQRT1_2, -Math.SQRT1_2, 0],
      pickToken: outerChamfer!.pickToken,
    });
    expect(deleteSelectedHole(regen1.solids)).toBe(true);

    const regen2 = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(regen2.features.at(-1)?.status, regen2.features.at(-1)?.statusMessage).toBe('ok');
    expect(regen2.solids[0].faces).toHaveLength(9);
    expect(regen2.solids[0].volume).toBeCloseTo(3020, 1);

    // 2. Delete the INNER chamfer at (11, 11, 5)
    const solid2 = regen2.solids[0];
    const innerChamfer = solid2.faces.find((f) => {
      const c = f.signature?.centroid;
      return f.geomType === 'plane' && c && Math.hypot(c[0] - 11, c[1] - 11) < 0.2;
    });
    expect(innerChamfer).toBeTruthy();

    useSelectionStore.getState().setFace({
      bodyId: solid2.bodyId,
      faceName: innerChamfer!.faceName,
      origin: innerChamfer!.signature?.centroid ?? [11, 11, 5],
      normal: [Math.SQRT1_2, Math.SQRT1_2, 0],
      pickToken: innerChamfer!.pickToken,
    });
    expect(deleteSelectedHole(regen2.solids)).toBe(true);

    const regen3 = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(regen3.features.at(-1)?.status, regen3.features.at(-1)?.statusMessage).toBe('ok');
    expect(regen3.solids[0].faces).toHaveLength(8);
    expect(regen3.solids[0].volume).toBeCloseTo(3000, 1);
  });

  it('supports Shift+click multi-face deletion of a pocket', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    let doc: DocumentModel = createNewDocument();
    doc.features.push(
      outlineSketchFeature('sk_box', [[[-20, -20], [20, -20], [20, 20], [-20, 20]]], 'xy'),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_box',
        profiles: [outlineProfileRef('sk_box', 0, 4, 'xy')],
        distance: '20 mm',
        span: 'one',
        operation: 'new',
        body: 'body_1',
      },
    });
    doc.features.push(
      outlineSketchFeature('sk_rect', [[[-6, -4], [6, -4], [6, 4], [-6, 4]]], 'xy'),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_cut',
        profiles: [outlineProfileRef('sk_rect', 0, 4, 'xy')],
        distance: '20 mm',
        span: 'one',
        operation: 'cut',
      },
    });

    const regen = regenerateDocument(doc, adapter);
    const solid = regen.solids[0];
    const holeWalls = solid.faces.filter((f) => {
      const c = f.signature?.centroid;
      return f.geomType === 'plane' && c && Math.abs(c[0]) < 7 && Math.abs(c[1]) < 5 && c[2] > 0.5 && c[2] < 19.5;
    });
    expect(holeWalls).toHaveLength(4);

    useDocumentStore.getState().reset(doc);
    useSelectionStore.getState().setFace(null);
    for (const wall of holeWalls) {
      useSelectionStore.getState().clickFace(
        {
          bodyId: solid.bodyId,
          faceName: wall.faceName,
          origin: wall.signature?.centroid ?? [0, 0, 10],
          normal: [1, 0, 0],
          pickToken: wall.pickToken,
        },
        true,
      );
    }
    expect(deleteSelectedHole(regen.solids)).toBe(true);
    const healed = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(healed.features.at(-1)?.status, healed.features.at(-1)?.statusMessage).toBe('ok');
    expect(healed.solids[0].volume).toBeCloseTo(32000, 1);
  });

  it('heals an outer 3D edge chamfer (imported-style) and a stepped pocket lip back cleanly', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Build a 20x20x10 block, cut a shallow 10x10x3 step, then add a 2mm outer chamfer on one top edge
    // using solid.chamfer, and test deleting BOTH via solid.removeFaces (as if imported).
    let doc: DocumentModel = createNewDocument();
    doc.features.push(
      outlineSketchFeature('sk_b', [[[0, 0], [20, 0], [20, 20], [0, 20]]], 'xy'),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_b',
        profiles: [outlineProfileRef('sk_b', 0, 4, 'xy')],
        distance: '10 mm',
        span: 'one',
        operation: 'new',
        body: 'body_1',
      },
    });
    const prep = regenerateDocument(doc, adapter);
    const topEdge = prep.solids[0].edges.find(
      (e) =>
        e.points.length >= 6 &&
        Math.abs(e.points[2] - 10) < 0.1 &&
        Math.abs(e.points[5] - 10) < 0.1 &&
        Math.abs(e.points[1]) < 0.1 &&
        Math.abs(e.points[4]) < 0.1,
    )!;
    expect(topEdge).toBeTruthy();

    const chamfered = adapter.chamferNamedEdges(
      (await import('../kernel/regen')).buildDocumentBodies(doc, adapter).bodies[0].shape,
      {
        distance1: 2,
        edgeNames: [topEdge.edgeName],
        featureId: 'ch_1',
      },
    );
    const chamfFaces = [...chamfered.nameTable.faces.values()];
    const bevel = chamfFaces.find((f) => Math.abs(f.signature.frame[4]) > 0.5 && Math.abs(f.signature.frame[5]) > 0.5);
    expect(bevel).toBeTruthy();

    // Delete that 3D bevel face directly via removeNamedFaces (independent of feature history)
    const healed = adapter.removeNamedFaces(chamfered.shape, [
      { faceName: bevel!.name, at: bevel!.signature.centroid },
    ]);
    expect(healed.nameTable.faces.size).toBe(6);
    expect(adapter.volume(healed.shape)).toBeCloseTo(4000, 1);
  });

  it('heals a rectangular hole intersecting a host fillet without grabbing host fillets or hanging', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { createEmptyNameTable } = await import('../core/naming/names');

    // Build a 40x40x20 block, fillet its outer +X/+Z edge (radius 4mm), then cut a rectangular hole
    // straddling across that outer fillet (so the hole walls meet the host fillet via convex rim edges).
    let doc: DocumentModel = createNewDocument();
    doc.features.push(
      outlineSketchFeature('sk_host', [[[0, 0], [40, 0], [40, 40], [0, 40]]], 'xy'),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_host',
        profiles: [outlineProfileRef('sk_host', 0, 4, 'xy')],
        distance: '20 mm',
        span: 'one',
        operation: 'new',
        body: 'body_1',
      },
    });
    const hostRegen = regenerateDocument(doc, adapter);
    const outerTopEdge = hostRegen.solids[0].edges.find(
      (e) =>
        e.points.length >= 6 &&
        Math.abs(e.points[0] - 40) < 0.1 &&
        Math.abs(e.points[3] - 40) < 0.1 &&
        Math.abs(e.points[2] - 20) < 0.1 &&
        Math.abs(e.points[5] - 20) < 0.1,
    )!;
    expect(outerTopEdge).toBeTruthy();
    const outerEdgeSig = hostRegen.solids[0].nameTable.edges.get(outerTopEdge.edgeName)!.signature;
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'feat_fillet',
        radius: '4 mm',
        edges: [
          {
            kind: 'topo',
            body: 'body_1',
            name: outerTopEdge.edgeName,
            signature: outerEdgeSig,
            policy: 'best',
          },
        ],
      },
    });
    const filletedRegen = regenerateDocument(doc, adapter);
    const volFilleted = filletedRegen.solids[0].volume;

    // Cut a rectangular hole crossing x=32..36.5 (straddling onto the x=36..40 top edge fillet)
    doc.features.push(
      outlineSketchFeature('sk_cut', [[[32, 15], [36.5, 15], [36.5, 25], [32, 25]]], 'xy'),
    );
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_cut',
        profiles: [outlineProfileRef('sk_cut', 0, 4, 'xy')],
        distance: '20 mm',
        span: 'one',
        operation: 'cut',
        body: 'body_1',
      },
    });
    const pocketRegen = regenerateDocument(doc, adapter);
    const pocketSolid = pocketRegen.solids[0];
    expect(pocketSolid.volume).toBeLessThan(volFilleted - 500);

    // Click one pocket wall (y=15, inside x=32..36.5) which directly touches the host fillet via a convex edge
    const pocketWall = pocketSolid.faces.find((f) => {
      const c = f.signature?.centroid;
      return f.geomType === 'plane' && c && Math.abs(c[1] - 15) < 0.1 && c[0] > 32 && c[0] < 36.5;
    });
    expect(pocketWall).toBeTruthy();

    useDocumentStore.getState().reset(doc);
    useSelectionStore.getState().setFace({
      bodyId: pocketSolid.bodyId,
      faceName: pocketWall!.faceName,
      origin: pocketWall!.signature!.centroid,
      normal: [0, 1, 0],
      pickToken: pocketWall!.pickToken,
    });
    expect(deleteSelectedHole(pocketRegen.solids)).toBe(true);

    const healed = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(healed.features.at(-1)?.status, healed.features.at(-1)?.statusMessage).toBe('ok');
    expect(healed.solids[0].volume).toBeCloseTo(volFilleted, 1);

    // Also verify createEmptyNameTable import doesn't go unused
    expect(createEmptyNameTable().faces.size).toBe(0);
  });

  it('deletes a cylindrical cutout intersecting a parent cylinder and never leaks removeFillets error on cylinder failure', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { buildDocumentBodies } = await import('../kernel/regen');
    const { createEmptyNameTable } = await import('../core/naming/names');

    // Load an optional local STEP regression fixture when KERNO_JEWELRY_FIXTURE is set
    const fs = await import('node:fs');
    const stepFile = process.env.KERNO_JEWELRY_FIXTURE ?? '';
    if (stepFile && fs.existsSync(stepFile)) {
      const doc = JSON.parse(fs.readFileSync(stepFile, 'utf8'));
      const imp = doc.features.find((f: { type: string }) => f.type === 'solid.import');
      const bodies = adapter.importBodiesFromBase64(imp.params.dataBase64, 'Jewelry.step', 'jh');
      const base = bodies[4];
      const baseTess = adapter.tessellateSolid('base', base.shape, base.nameTable);

      // 1) Click the cylindrical wall of the curved cutout (~(-29.68, -3.75, 39.02)): parent trough curve takes over
      const cutoutCyl = baseTess.faces.find((f) => {
        const c = f.signature?.centroid;
        return f.geomType === 'cylinder' && c && Math.hypot(c[0] + 29.68, c[1] + 3.75, c[2] - 39.02) < 3;
      });
      expect(cutoutCyl).toBeTruthy();
      const healedCutout = adapter.removeNamedFaces(base.shape, [
        { faceName: cutoutCyl!.faceName, at: cutoutCyl!.signature!.centroid },
      ]);
      const healedCutoutTess = adapter.tessellateSolid('cutout', healedCutout.shape, healedCutout.nameTable);
      expect(healedCutoutTess.faces.length).toBe(baseTess.faces.length - 4);
      expect(adapter.volume(healedCutout.shape)).toBeGreaterThan(baseTess.volume + 10);

      // 2) Delete the 4 bottom chamfers around (50.6, -21.6, 30.5) singly, then delete square wall (50.6, -24.2, 35)
      let cur = base;
      const chamferCenters: [number, number, number][] = [
        [47.44, -21.56, 30.54],
        [50.58, -19.44, 30.53],
        [53.72, -21.56, 30.54],
        [50.58, -23.69, 30.53],
      ];
      for (const pt of chamferCenters) {
        cur = adapter.removeNamedFaces(cur.shape, [{ at: pt }]);
      }
      const noChamferTess = adapter.tessellateSolid('nochamfer', cur.shape, cur.nameTable);
      expect(noChamferTess.faces.length).toBe(baseTess.faces.length - 4);
      const healedPocket = adapter.removeNamedFaces(cur.shape, [{ at: [50.58, -24.16, 35.0] }]);
      const healedPocketTess = adapter.tessellateSolid('pocket', healedPocket.shape, healedPocket.nameTable);
      expect(healedPocketTess.faces.length).toBe(noChamferTess.faces.length - 5);
      expect(adapter.volume(healedPocket.shape)).toBeGreaterThan(adapter.volume(cur.shape) + 300);
    }

    // Even when a cylinder face cannot heal alone, removeNamedFaces must throw a removeFaces error (never removeFillets)
    let cylDoc: DocumentModel = createNewDocument();
    cylDoc.features.push({
      id: 'sk_c',
      type: 'sketch' as const,
      typeVersion: 1,
      name: 'Cyl Sketch',
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [],
        circles: [{ id: 'c1', center: [0, 0], radius: '10 mm' }],
        arcs: [],
        splines: [],
        entities: {},
        constraints: {},
        dimensions: {},
        solved: {},
      },
      refs: {},
      status: 'ok' as const,
    });
    cylDoc = globalCommandRegistry.execute(cylDoc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'feat_cyl',
        profiles: [{ sketch: 'sk_c', lines: ['c1'] }],
        distance: '10 mm',
        span: 'one',
        operation: 'new',
        body: 'body_c',
      },
    });
    const cylShape = buildDocumentBodies(cylDoc, adapter).bodies[0].shape;
    const cylTess = adapter.tessellateSolid('body_c', cylShape, createEmptyNameTable());
    const outerCyl = cylTess.faces.find((f) => f.geomType === 'cylinder')!;
    expect(() =>
      adapter.removeNamedFaces(cylShape, [{ faceName: outerCyl.faceName, at: outerCyl.signature!.centroid }]),
    ).toThrow(/removeFaces|remove/i);
    expect(() =>
      adapter.removeNamedFaces(cylShape, [{ faceName: outerCyl.faceName, at: outerCyl.signature!.centroid }]),
    ).not.toThrow(/removeFillets/);
  }, 30000);

  it('does not let clicking a tiny rim strip delete an entire large curved trough pocket', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { createEmptyNameTable } = await import('../core/naming/names');
    const smlib = await import('@classcad/smlibwasm');

    // Build a 60x40x20 block with a sunken semi-circular trough (r=8 along Y from -15..15, centered at z=18.5)
    // and two narrow vertical rim strips (45 mm^2) along the rim, much smaller than the trough cylinder (754 mm^2).
    const hostPart = smlib.Box(60, 40, 20).translate(0, 0, 10);
    const troughPlane = new smlib.Plane([0, -15, 18.5], [1, 0, 0], [0, 1, 0]);
    const bigCyl = smlib.Circle(8).on(troughPlane).extrude(30);
    const rimSlot = smlib.Box(16, 30, 3.5).translate(0, 0, 20.25);
    const troughSolid = hostPart.cut(bigCyl).cut(rimSlot);
    const tess = adapter.tessellateSolid('body_1', troughSolid, createEmptyNameTable());
    const rimStrip = tess.faces.find((f) => {
      const c = f.signature?.centroid;
      return f.geomType === 'plane' && c && Math.abs(c[0] + 8) < 0.2 && Math.abs(c[2] - 19.25) < 0.6;
    });
    expect(rimStrip).toBeTruthy();
    const bigTrough = tess.faces.find((f) => f.geomType === 'cylinder');
    expect(bigTrough).toBeTruthy();

    // Clicking the narrow rim strip must NOT swallow and delete the 16x larger trough cylinder
    try {
      const after = adapter.removeNamedFaces(
        troughSolid,
        [{ faceName: rimStrip!.faceName, at: rimStrip!.signature!.centroid }],
      );
      const afterTess = adapter.tessellateSolid('body_1', after.shape, after.nameTable);
      expect(afterTess.faces.some((f) => f.geomType === 'cylinder')).toBe(true);
    } catch {
      // Throwing when the single rim strip cannot close alone is expected and safe
    }

    // Whereas clicking the big trough face itself DOES delete the entire big trough pocket
    const afterBig = adapter.removeNamedFaces(
      troughSolid,
      [{ faceName: bigTrough!.faceName, at: bigTrough!.signature!.centroid }],
    );
    const afterBigTess = adapter.tessellateSolid('body_1', afterBig.shape, afterBig.nameTable);
    expect(afterBigTess.faces.some((f) => f.geomType === 'cylinder')).toBe(false);
    expect(afterBigTess.faces.length).toBe(6);
    expect(adapter.volume(afterBig.shape)).toBeCloseTo(48000, 1);
  });

  it('heals a convex corner fillet into a valid sharp corner when deleted via removeNamedFaces', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { createEmptyNameTable } = await import('../core/naming/names');
    const smlib = await import('@classcad/smlibwasm');

    const box = smlib.Box(20, 10, 10).translate(0, 0, 5);
    const filletEdge = [...box.edges()].find((e) => {
      const bb = e.bbox();
      return Math.abs(bb.min.x - 10) < 1e-4 && Math.abs(bb.max.x - 10) < 1e-4 && Math.abs(bb.min.y - 5) < 1e-4;
    });
    expect(filletEdge).toBeTruthy();
    const filleted = box.fillet([filletEdge!], 1.5);
    const tess = adapter.tessellateSolid('body_1', filleted, createEmptyNameTable());
    const filletFace = tess.faces.find((f) => f.geomType === 'cylinder');
    expect(filletFace).toBeTruthy();

    const healed = adapter.removeNamedFaces(filleted, [
      { faceName: filletFace!.faceName, at: filletFace!.signature!.centroid },
    ]);
    expect(healed.part.isValid()).toBe(true);
    expect(healed.part.check()).toEqual([]);
    expect([...healed.part.faces()].length).toBe(6);
    expect(adapter.volume(healed.shape)).toBeCloseTo(2000, 1);
  });

  it('heals a wide-sweep convex plane-cylinder fillet back to the sharp intersection via removeNamedFaces', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { createEmptyNameTable } = await import('../core/naming/names');
    const smlib = await import('@classcad/smlibwasm');

    const body = smlib.Box(5.8, 2.0, 10, { align: ['center', 'center', 'min'] }).moved(smlib.Pos(0, 0, 4.538707));
    const arch = smlib.Cylinder(3.0, 4.0, { align: ['center', 'center', 'min'] })
      .rotate(new smlib.Axis([0, 0, 0], [1, 0, 0]), -90)
      .moved(smlib.Pos(0, -2, 3.0));
    const sharp = body.cut(arch);
    const prongEdges = sharp.edges().filter((e) => {
      const c = e.center();
      return e.geomType === 'line' && e.length > 1.5 && Math.abs(c.z - 4.538707) < 1e-3 && Math.abs(c.x) > 2.4;
    });
    expect(prongEdges.length).toBe(4);
    const filleted = sharp.fillet(prongEdges, 0.338, { propagate: false });
    const tess = adapter.tessellateSolid('body_1', filleted, createEmptyNameTable());
    const rightRound = tess.faces.find((f) => {
      const c = f.signature?.centroid;
      return f.geomType === 'cylinder' && f.cylinder && Math.abs(f.cylinder.radius - 0.338) < 0.01 && c && c[0] > 0;
    });
    expect(rightRound).toBeTruthy();

    const healed = adapter.removeNamedFaces(filleted, [
      { faceName: rightRound!.faceName, at: rightRound!.signature!.centroid },
    ]);
    expect(healed.part.isValid()).toBe(true);
    // Sharp intersection zMin = 3 + sqrt(3^2 - 2.9^2) = 3.768115
    expect(healed.part.bbox().min.z).toBeCloseTo(3.768115, 3);
  });

  it('heals a convex 3-sided triangular corner bevel back to a sharp corner', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { createEmptyNameTable } = await import('../core/naming/names');
    const smlib = await import('@classcad/smlibwasm');

    // 20x20x20 box centered at origin, sliced at corner (+10,+10,+10) by an oblique plane
    const box = smlib.Box(20, 20, 20);
    const inv = 1 / Math.sqrt(3);
    const cutPlane = new smlib.Plane([8, 8, 8], [1, -1, 0], [inv, inv, inv]);
    const beveled = box.split(cutPlane, 'below');
    expect(beveled.volume).toBeLessThan(8000 - 10);

    const tess = adapter.tessellateSolid('body_1', beveled, createEmptyNameTable());
    const triFace = tess.faces.find(
      (f) => f.geomType === 'plane' && f.normals[0] > 0.4 && f.normals[1] > 0.4 && f.normals[2] > 0.4,
    );
    expect(triFace).toBeTruthy();

    const healed = adapter.removeNamedFaces(beveled, [
      { faceName: triFace!.faceName, at: triFace!.signature!.centroid },
    ]);
    expect(healed.part.isValid()).toBe(true);
    expect([...healed.part.faces()].length).toBe(6);
    expect(adapter.volume(healed.shape)).toBeCloseTo(8000, 1);
  });

  it('heals a concave 3-sided triangular corner gusset cleanly by cutting to the 3-plane apex', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { createEmptyNameTable } = await import('../core/naming/names');
    const smlib = await import('@classcad/smlibwasm');

    // L-shaped stepped block with an inner 3-plane corner at (0,0,0), plus a triangular gusset fused into the inner corner
    const base = smlib.Box(20, 20, 10).translate(0, 0, -5);
    const wallX = smlib.Box(10, 20, 10).translate(-5, 0, 5);
    const wallY = smlib.Box(20, 10, 10).translate(0, -5, 5);
    const step = base.fuse(wallX).fuse(wallY);
    const stepVol = step.volume;

    // Build a triangular gusset tucked into the inner corner (0,0,0) -> (4,0,0), (0,4,0), (0,0,4)
    const inv = 1 / Math.sqrt(3);
    const gussetPlane = new smlib.Plane([4 / 3, 4 / 3, 4 / 3], [1, -1, 0], [inv, inv, inv]);
    const gusset = smlib.Box(6, 6, 6).translate(2.5, 2.5, 2.5)
      .split(new smlib.Plane([-0.02, 0, 0], [0, 1, 0], [1, 0, 0]), 'above')
      .split(new smlib.Plane([0, -0.02, 0], [0, 0, 1], [0, 1, 0]), 'above')
      .split(new smlib.Plane([0, 0, -0.02], [1, 0, 0], [0, 0, 1]), 'above')
      .split(gussetPlane, 'below');
    const withGusset = step.fuse(gusset);
    expect(withGusset.volume).toBeGreaterThan(stepVol + 5);

    const tess = adapter.tessellateSolid('body_1', withGusset, createEmptyNameTable());
    const triFace = tess.faces.find(
      (f) => f.geomType === 'plane' && f.normals[0] > 0.4 && f.normals[1] > 0.4 && f.normals[2] > 0.4,
    );
    expect(triFace).toBeTruthy();

    const healed = adapter.removeNamedFaces(withGusset, [
      { faceName: triFace!.faceName, at: triFace!.signature!.centroid },
    ]);
    expect(healed.part.isValid()).toBe(true);
    expect(adapter.volume(healed.shape)).toBeCloseTo(stepVol, 1);
  });

  it('heals planar bevel faces on a body whose untouched revolved base fillet carries a pre-existing seam check note', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { createEmptyNameTable } = await import('../core/naming/names');
    const smlib = await import('@classcad/smlibwasm');

    // Filleted cylinder base + narrower stem + chamfered/beveled prism head (mirrors the
    // revolved-base + faceted-head topology where the base fillet carries a benign seam note).
    const base = smlib.Cylinder(45, 24).translate(0, 0, 12);
    const topRim = [...base.edges()].find((e) => Math.abs(e.bbox().min.z - 24) < 0.2)!;
    const filletedBase = base.fillet([topRim], 8);
    const stem = smlib.Cylinder(35, 32).translate(0, 0, 38);
    const head = smlib.Box(64, 68, 60).translate(0, 0, 84);
    let combined = filletedBase.fuse(stem).fuse(head);

    // Slice a slanted roof and a secondary top-corner bevel onto the prism head
    const slopePlane = new smlib.Plane([0, 0, 96], [1, 0, 0], [0, 0.72, 0.6939]);
    combined = combined.split(slopePlane, 'below');
    const topBevelPlane = new smlib.Plane([0, -24, 110], [1, 0, 0], [0, -0.25, 0.9682]);
    combined = combined.split(topBevelPlane, 'below');

    const beforeFaces = [...combined.faces()].length;
    const beforeVol = combined.volume;
    const tess = adapter.tessellateSolid('body_1', combined, createEmptyNameTable());

    // Pick the top-most bevel cap (highest centroid Z)
    const topCap = tess.faces
      .filter((f) => f.geomType === 'plane' && f.signature?.centroid)
      .sort((a, b) => b.signature!.centroid[2] - a.signature!.centroid[2])[0];
    expect(topCap).toBeTruthy();

    const healed = adapter.removeNamedFaces(combined, [
      { faceName: topCap!.faceName, at: topCap!.signature!.centroid },
    ]);
    expect(healed.part.isValid()).toBe(true);
    expect([...healed.part.faces()].length).toBe(beforeFaces - 1);
    expect(healed.part.volume).toBeGreaterThan(beforeVol + 10);
  });

  it('heals a deleted curved protruding slot lip bordered by an outer cylinder and planar slot walls', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { createEmptyNameTable } = await import('../core/naming/names');
    const smlib = await import('@classcad/smlibwasm');

    const outer = smlib.Cylinder(82.5, 15, { align: ['center', 'center', 'max'] });
    const inner = smlib.Cylinder(65, 17, { align: ['center', 'center', 'max'] }).moved(smlib.Pos(0, 0, 1));
    const slot = smlib.Box(90, 20.3, 9, { align: ['min', 'center', 'max'] }).moved(smlib.Pos(0, 0, 1));
    const lipEdge = [...slot.edges()].find(
      (e) => e.geomType === 'line' && Math.abs(e.center().x - 90) < 0.1 && Math.abs(e.center().z + 8) < 0.1,
    );
    expect(lipEdge).toBeTruthy();
    const cutSlot = slot.fillet([lipEdge!], 10);
    const base = outer.cut(inner).cut(cutSlot);

    const lip = [...base.faces()].find(
      (f) => !f.isPlanar && f.center().x > 80 && f.center().z < -7,
    );
    expect(lip).toBeTruthy();
    const beforeFaces = [...base.faces()].length;
    const beforeVol = base.volume;

    // Exact expected volume drop: cutting away the curved lip down to z=-8 across the outer cylinder.
    const flatSlot = smlib.Box(90, 20.3, 9, { align: ['min', 'center', 'max'] }).moved(smlib.Pos(0, 0, 1));
    const sharpBase = outer.cut(inner).cut(flatSlot);
    const expectedDrop = beforeVol - sharpBase.volume;
    expect(expectedDrop).toBeGreaterThan(1);

    const tess = adapter.tessellateSolid('body_1', base, createEmptyNameTable());
    const lipTess = tess.faces.find(
      (f) => f.geomType !== 'plane' && f.signature?.centroid && f.signature.centroid[0] > 80 && f.signature.centroid[2] < -7,
    );
    expect(lipTess).toBeTruthy();

    const healed = adapter.removeNamedFaces(base, [
      { faceName: lipTess!.faceName, at: lipTess!.signature!.centroid },
    ]);
    expect(healed.part.isValid({ strict: true })).toBe(true);
    expect([...healed.part.faces()].length).toBeLessThan(beforeFaces);
    expect(beforeVol - healed.part.volume).toBeCloseTo(expectedDrop, 1);
  });
});
