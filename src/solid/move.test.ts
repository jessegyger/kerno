import { describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { angleDeg, parameterContext } from '../core/expressions/parameters';
import { toolForFeature } from '../sketch/registry';
import './move';
import './moveTool';
import { movePreviewDocument } from './movePreview';
import { bodyCenterOf } from './moveSession';
import type { TessellatedSolid } from '../kernel/adapter';

describe('solid.move', () => {
  it('registers solid.move in globalCommandRegistry and executes', () => {
    const cmd = globalCommandRegistry.get('solid.move');
    expect(cmd).toBeDefined();

    const doc = createNewDocument();
    const next = cmd!.execute(doc, {
      body: 'body_1',
      tx: '10mm',
      ty: '0mm',
      tz: '-5mm',
      rx: '0',
      ry: '45',
      rz: '0',
      pivot: [0, 0, 0],
    });

    expect(next.features).toHaveLength(1);
    expect(next.features[0].type).toBe('solid.move');
    expect(next.features[0].params.body).toBe('body_1');
    expect(next.features[0].params.tx).toEqual({ expr: '10mm', unit: 'length' });
    expect(next.features[0].params.ry).toEqual({ expr: '45', unit: 'angle' });
  });

  it('keeps every copied body when several are selected', () => {
    const cmd = globalCommandRegistry.get('solid.move')!;
    const next = cmd.execute(createNewDocument(), {
      bodies: ['body_a', 'body_b'],
      copy: true,
      copyBodies: ['copy_a', 'copy_b'],
      copyBody: 'copy_a',
      tx: '10mm',
    });
    const feat = next.features.at(-1)!;
    expect(feat.params.bodies).toEqual(['body_a', 'body_b']);
    expect(feat.params.copyBodies).toEqual(['copy_a', 'copy_b']);
    expect(feat.outputs?.bodies).toEqual(['copy_a', 'copy_b']);
  });

  it('registers move tool with edit and body highlight', () => {
    const tool = toolForFeature('solid.move');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('move');
    expect(tool!.shortcut).toBe('M');
    expect(tool!.edit).toBeTypeOf('function');
    expect(tool!.highlight).toBeTypeOf('function');

    const doc = globalCommandRegistry.get('solid.move')!.execute(createNewDocument(), {
      body: 'body_a',
      tx: '5mm',
    });
    const lit = tool!.highlight!(doc.features[0], [
      {
        bodyId: 'body_a',
        faces: [{ faceName: 'f1' }],
        edges: [{ edgeName: 'e1' }],
      },
      {
        bodyId: 'body_b',
        faces: [{ faceName: 'f2' }],
        edges: [{ edgeName: 'e2' }],
      },
    ]);
    expect(lit).toEqual({ faces: ['f1'], edges: ['e1'] });
  });

  it('evaluates angleDeg in degrees for numbers and angle expressions', () => {
    const ctx = parameterContext(createNewDocument());
    expect(angleDeg('45', ctx)).toBeCloseTo(45);
    expect(angleDeg('-90', ctx)).toBeCloseTo(-90);
    expect(angleDeg('45 deg', ctx)).toBeCloseTo(45);
    expect(angleDeg('90 deg', ctx)).toBeCloseTo(90);
  });

  it('computes bodyCenterOf from solid vertex positions', () => {
    const solid = {
      bodyId: 'b1',
      faces: [
        {
          faceName: 'f1',
          geomType: 'plane',
          positions: new Float32Array([0, 0, 0, 10, 20, 30]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 0]),
        },
      ],
      edges: [],
      volume: 0,
    } as unknown as TessellatedSolid;
    expect(bodyCenterOf(solid)).toEqual([5, 10, 15]);
  });

  it('builds a preview document with a temporary solid.move feature', () => {
    const doc = createNewDocument();
    const preview = movePreviewDocument(doc, 'body_1', {
      tx: '12',
      ty: '0',
      tz: '0',
      rx: '0',
      ry: '90',
      rz: '0',
      pivot: [1, 2, 3],
    });
    expect(preview.features).toHaveLength(1);
    expect(preview.features[0].type).toBe('solid.move');
    expect(preview.features[0].params.body).toBe('body_1');
    expect(preview.features[0].params.pivot).toEqual([1, 2, 3]);
  });

  it('translates and rotates a real kernel solid via regenerateDocument', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { regenerateDocument } = await import('../kernel/regen');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('MoveTest');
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
            { id: 'a', start: [0, 0], length: '10', angle: '0 deg' },
            { id: 'b', start: [10, 0], length: '10', angle: '90 deg' },
            { id: 'c', start: [10, 10], length: '10', angle: '180 deg' },
            { id: 'd', start: [0, 10], length: '10', angle: '270 deg' },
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
          reversed: false,
        },
        refs: {},
      },
    ];

    const base = regenerateDocument(doc, adapter);
    expect(base.solids).toHaveLength(1);
    const bodyId = base.solids[0].bodyId;
    const baseCenter = bodyCenterOf(base.solids[0]);
    expect(baseCenter[0]).toBeCloseTo(5, 2);
    expect(baseCenter[1]).toBeCloseTo(5, 2);
    expect(baseCenter[2]).toBeCloseTo(5, 2);

    const movedDoc = movePreviewDocument(doc, bodyId, {
      tx: '20',
      ty: '0',
      tz: '0',
      rx: '0',
      ry: '0',
      rz: '90',
      pivot: [0, 0, 0],
    });
    const moved = regenerateDocument(movedDoc, adapter);
    expect(moved.features.at(-1)?.status).toBe('ok');
    const movedCenter = bodyCenterOf(moved.solids[0]);
    // Rotating [5,5,5] by +90 deg around Z at [0,0,0] -> [-5,5,5], then +20 in X -> [15,5,5]
    expect(movedCenter[0]).toBeCloseTo(15, 2);
    expect(movedCenter[1]).toBeCloseTo(5, 2);
    expect(movedCenter[2]).toBeCloseTo(5, 2);

    const copyCmd = globalCommandRegistry.get('solid.move')!;
    const copiedDoc = copyCmd.execute(doc, {
      body: bodyId,
      tx: '20',
      ty: '0',
      tz: '0',
      rx: '0',
      ry: '0',
      rz: '90',
      pivot: [0, 0, 0],
      copy: true,
    });
    const copyFeat = copiedDoc.features.at(-1)!;
    expect(copyFeat.params.copy).toBe(true);
    expect(typeof copyFeat.params.copyBody).toBe('string');
    const copyBodyId = copyFeat.params.copyBody as string;
    expect(copyFeat.outputs?.bodies).toEqual([copyBodyId]);
    expect(copiedDoc.bodies[copyBodyId]).toBeDefined();

    const copyRegen = regenerateDocument(copiedDoc, adapter);
    expect(copyRegen.features.at(-1)?.status).toBe('ok');
    expect(copyRegen.solids).toHaveLength(2);
    const origAfter = copyRegen.solids.find((s) => s.bodyId === bodyId)!;
    const cloneAfter = copyRegen.solids.find((s) => s.bodyId === copyBodyId)!;
    expect(bodyCenterOf(origAfter)[0]).toBeCloseTo(5, 2);
    expect(bodyCenterOf(cloneAfter)[0]).toBeCloseTo(15, 2);

    const tool = toolForFeature('solid.move')!;
    const lit = tool.highlight!(copyFeat, copyRegen.solids);
    expect(lit.faces).toEqual(cloneAfter.faces.map((f) => f.faceName));
  });

  it('moves a planar box face via kernel Part.moveFaces', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { regenerateDocument } = await import('../kernel/regen');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('MovePlaneFaceTest');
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
            { id: 'a', start: [0, 0], length: '10', angle: '0 deg' },
            { id: 'b', start: [10, 0], length: '10', angle: '90 deg' },
            { id: 'c', start: [10, 10], length: '10', angle: '180 deg' },
            { id: 'd', start: [0, 10], length: '10', angle: '270 deg' },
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
          reversed: false,
        },
        refs: {},
      },
    ];

    const base = regenerateDocument(doc, adapter);
    const solid = base.solids[0];
    const posXFace = solid.faces.find((f) => Math.abs((f.signature?.centroid?.[0] ?? 0) - 10) < 0.05)!;
    expect(posXFace).toBeDefined();

    const moveCmd = globalCommandRegistry.get('solid.move')!;
    const movedDoc = moveCmd.execute(doc, {
      target: 'faces',
      faces: [{ body: solid.bodyId, faceName: posXFace.faceName, at: posXFace.signature!.centroid }],
      tx: '5',
      ty: '0',
      tz: '0',
      rx: '0',
      ry: '0',
      rz: '0',
      pivot: posXFace.signature!.centroid,
    });

    const res = regenerateDocument(movedDoc, adapter);
    expect(res.features.at(-1)?.status).toBe('ok');
    expect(res.solids[0].volume).toBeCloseTo(1500, 1);

    const tool = toolForFeature('solid.move')!;
    const lit = tool.highlight!(movedDoc.features.at(-1)!, res.solids);
    expect(lit.faces).toEqual([posXFace.faceName]);
  });

  it('moves a cylindrical through-hole face via kernel Part.moveFaces', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { regenerateDocument } = await import('../kernel/regen');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('MoveHoleTest');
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
            { id: 'a', start: [0, 0], length: '20', angle: '0 deg' },
            { id: 'b', start: [20, 0], length: '20', angle: '90 deg' },
            { id: 'c', start: [20, 20], length: '20', angle: '180 deg' },
            { id: 'd', start: [0, 20], length: '20', angle: '270 deg' },
          ],
          circles: [{ id: 'hole', center: [10, 10], radius: '2' }],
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
          reversed: false,
        },
        refs: {},
      },
    ];

    const base = regenerateDocument(doc, adapter);
    const solid = base.solids[0];
    const cylFace = solid.faces.find((f) => f.geomType === 'cylinder')!;
    expect(cylFace).toBeDefined();

    const moveCmd = globalCommandRegistry.get('solid.move')!;
    const movedDoc = moveCmd.execute(doc, {
      target: 'faces',
      faces: [{ body: solid.bodyId, faceName: cylFace.faceName, at: cylFace.signature!.centroid }],
      tx: '3',
      ty: '-2',
      tz: '0',
      rx: '0',
      ry: '0',
      rz: '0',
      pivot: cylFace.signature!.centroid,
    });

    const res = regenerateDocument(movedDoc, adapter);
    expect(res.features.at(-1)?.status).toBe('ok');
    const movedCyl = res.solids[0].faces.find((f) => f.geomType === 'cylinder')!;
    expect(movedCyl.signature!.centroid[0]).toBeCloseTo(cylFace.signature!.centroid[0] + 3, 1);
    expect(movedCyl.signature!.centroid[1]).toBeCloseTo(cylFace.signature!.centroid[1] - 2, 1);
  });

  it('skips kernel preview while typing face offsets and keeps faces holdingTransform across commit', async () => {
    const { vi } = await import('vitest');
    const { useDocumentStore } = await import('../core/commands/store');
    const { useKernelStore } = await import('../kernel/client');
    const { useMoveStore } = await import('./moveSession');

    useDocumentStore.getState().reset();
    const regenSpy = vi.fn();
    const origRegenPreview = useKernelStore.getState().regeneratePreview;
    useKernelStore.setState({ regeneratePreview: regenSpy });
    try {
      useMoveStore.getState().open();
      useMoveStore.getState().setTarget('faces');
      const face = {
        bodyId: 'body_1',
        faceName: 'box/xy.cap.end',
        pickToken: 'session:body_1:0',
        at: [5, 5, 10] as [number, number, number],
        normal: [0, 0, 1] as [number, number, number],
      };
      useMoveStore.getState().toggleFacePick(face);
      useMoveStore.getState().setActiveEdit({ kind: 'translate', axis: 2, value: 0, dragging: false });
      useMoveStore.getState().setEditText('12');

      expect(regenSpy).not.toHaveBeenCalled();
      expect(useMoveStore.getState().tz).toBe('12');

      useMoveStore.getState().commit();
      expect(regenSpy).not.toHaveBeenCalled();
      expect(useMoveStore.getState().active).toBe(false);
      expect(useMoveStore.getState().holdingTransform).toMatchObject({
        target: 'faces',
        bodyIds: ['body_1'],
        faces: [face],
        tz: '12',
      });
    } finally {
      useKernelStore.setState({ regeneratePreview: origRegenPreview });
      useMoveStore.getState().close();
    }
  });

  it('fillets and chamfers edges across an original cube and its copy in a single operation', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { regenerateDocument } = await import('../kernel/regen');
    const { completeTopoRef } = await import('../core/naming/topoRef');
    await import('./fillet');
    await import('./chamfer');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('CopyFilletChamferTest');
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
            { id: 'a', start: [0, 0], length: '10', angle: '0 deg' },
            { id: 'b', start: [10, 0], length: '10', angle: '90 deg' },
            { id: 'c', start: [10, 10], length: '10', angle: '180 deg' },
            { id: 'd', start: [0, 10], length: '10', angle: '270 deg' },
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
          reversed: false,
        },
        refs: {},
      },
    ];

    const base = regenerateDocument(doc, adapter);
    const body1 = base.solids[0]!.bodyId;

    const copyCmd = globalCommandRegistry.get('solid.move')!;
    const copiedDoc = copyCmd.execute(doc, {
      body: body1,
      tx: '25',
      ty: '0',
      tz: '0',
      rx: '0',
      ry: '0',
      rz: '0',
      pivot: [0, 0, 0],
      copy: true,
    });
    const copyBodyId = copiedDoc.features.at(-1)!.params.copyBody as string;
    const copiedRegen = regenerateDocument(copiedDoc, adapter);
    const s1 = copiedRegen.solids.find((s) => s.bodyId === body1)!;
    const s2 = copiedRegen.solids.find((s) => s.bodyId === copyBodyId)!;

    // Pick edge[0] on Body 1 and a DIFFERENT edge[1] on Body 2 (the copy, which shares edge names with Body 1!)
    const e1Entry = Array.from(s1.nameTable.edges.values())[0]!;
    const e2Entry = Array.from(s2.nameTable.edges.values())[1]!;
    const ref1 = completeTopoRef({ kind: 'topo', body: body1, name: e1Entry.name, signature: e1Entry.signature });
    const ref2 = completeTopoRef({ kind: 'topo', body: copyBodyId, name: e2Entry.name, signature: e2Entry.signature });

    // 1. Single multi-body Fillet across original + copy
    const filletCmd = globalCommandRegistry.get('solid.fillet')!;
    const filletedDoc = filletCmd.execute(copiedDoc, { radius: '1.5 mm', edges: [ref1, ref2] });
    const filleted = regenerateDocument(filletedDoc, adapter);
    const filletReport = filleted.features.at(-1)!;
    expect(filletReport.status).toBe('ok');
    expect(filletReport.bodyIds).toEqual(expect.arrayContaining([body1, copyBodyId]));
    const f1 = filleted.solids.find((s) => s.bodyId === body1)!;
    const f2 = filleted.solids.find((s) => s.bodyId === copyBodyId)!;
    // Each body should have 7 faces (6 box faces + 1 fillet face) — NOT 8 on Body 1 and 6 on Body 2!
    expect(f1.faces).toHaveLength(7);
    expect(f2.faces).toHaveLength(7);
    expect(f1.volume).toBeCloseTo(f2.volume, 2);
    expect(f1.volume).toBeLessThan(1000);

    // 2. Single multi-body Chamfer across original + copy
    const chamferCmd = globalCommandRegistry.get('solid.chamfer')!;
    const chamferedDoc = chamferCmd.execute(copiedDoc, { distance1: '1.5 mm', edges: [ref1, ref2] });
    const chamfered = regenerateDocument(chamferedDoc, adapter);
    const chamferReport = chamfered.features.at(-1)!;
    expect(chamferReport.status).toBe('ok');
    expect(chamferReport.bodyIds).toEqual(expect.arrayContaining([body1, copyBodyId]));
    const c1 = chamfered.solids.find((s) => s.bodyId === body1)!;
    const c2 = chamfered.solids.find((s) => s.bodyId === copyBodyId)!;
    expect(c1.faces).toHaveLength(7);
    expect(c2.faces).toHaveLength(7);
    expect(c1.volume).toBeCloseTo(c2.volume, 2);
    expect(c1.volume).toBeLessThan(1000);
  });

  it('closes without dispatching solid.move when committing a zero-delta non-copy move', async () => {
    const { useDocumentStore } = await import('../core/commands/store');
    const { useMoveStore } = await import('./moveSession');

    useDocumentStore.getState().reset();
    try {
      // Zero-delta non-copy commit should close cleanly with zero features created
      useMoveStore.getState().open();
      useMoveStore.setState({ bodyIds: ['body_1'], tx: '0', ty: '0', tz: '0', rx: '0', ry: '0', rz: '0', copy: false });
      useMoveStore.getState().commit();
      expect(useMoveStore.getState().active).toBe(false);
      expect(useDocumentStore.getState().document.features).toHaveLength(0);

      // Copy with zero delta SHOULD still dispatch solid.move
      useMoveStore.getState().open();
      useMoveStore.setState({ bodyIds: ['body_1'], tx: '0', ty: '0', tz: '0', rx: '0', ry: '0', rz: '0', copy: true });
      useMoveStore.getState().commit();
      expect(useMoveStore.getState().active).toBe(false);
      expect(useDocumentStore.getState().document.features).toHaveLength(1);
      expect(useDocumentStore.getState().document.features[0]!.type).toBe('solid.move');

      // Parametric expression evaluating to 0 SHOULD still dispatch solid.move
      useDocumentStore.getState().reset();
      useDocumentStore.getState().dispatch({
        type: 'param.set',
        version: 1,
        params: { name: 'offset_x', expr: '0 mm', unitKind: 'length' },
      });
      useMoveStore.getState().open();
      useMoveStore.setState({ bodyIds: ['body_1'], tx: 'offset_x', ty: '0', tz: '0', rx: '0', ry: '0', rz: '0', copy: false });
      useMoveStore.getState().commit();
      expect(useMoveStore.getState().active).toBe(false);
      expect(useDocumentStore.getState().document.features).toHaveLength(1);
      expect(useDocumentStore.getState().document.features[0]!.type).toBe('solid.move');
    } finally {
      useMoveStore.getState().close();
    }
  });

  it('rigidly transforms cached tessellations on transformBody without re-running WASM faceMeshes', async () => {
    const { vi } = await import('vitest');
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Create two identical cylinders (has both planar caps and a curved analytic cylinder face)
    const makeCyl = (id: string) =>
      adapter.createCylinder(id, [0, 0, 0], [0, 0, 1], 6, 18);
    const warm = makeCyl('cyl_warm');
    const cold = makeCyl('cyl_cold');

    // Warm tessCache on `warm`
    const initial = adapter.tessellateSolid('cyl_1', warm.shape, warm.nameTable);
    expect(initial.faces.length).toBeGreaterThanOrEqual(3);

    const delta = {
      tx: 13.5,
      ty: -7.25,
      tz: 4.0,
      rxDeg: 35,
      ryDeg: -50,
      rzDeg: 25,
      pivot: [2, 3, -1] as [number, number, number],
    };

    const movedWarm = adapter.transformBody(warm.shape, delta);
    const movedCold = adapter.transformBody(cold.shape, delta);

    // Spy on tessellateFacesIncremental to prove `movedWarm` hits the rigidly transformed tessCache
    const tessSpy = vi.spyOn(
      adapter as unknown as { tessellateFacesIncremental: (...args: unknown[]) => unknown },
      'tessellateFacesIncremental',
    );
    const fromCache = adapter.tessellateSolid('cyl_1', movedWarm.shape, movedWarm.nameTable);
    expect(tessSpy).not.toHaveBeenCalled();
    tessSpy.mockRestore();

    // Cold WASM tessellation of the identically transformed cylinder for ground-truth comparison
    const fromWasm = adapter.tessellateSolid('cyl_cold', movedCold.shape, movedCold.nameTable);

    const solidBbox = (s: TessellatedSolid) => {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (const f of s.faces) {
        for (let i = 0; i + 2 < f.positions.length; i += 3) {
          const x = f.positions[i]!, y = f.positions[i + 1]!, z = f.positions[i + 2]!;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (z < minZ) minZ = z;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          if (z > maxZ) maxZ = z;
        }
      }
      return [minX, minY, minZ, maxX, maxY, maxZ];
    };

    const cacheBox = solidBbox(fromCache);
    const wasmBox = solidBbox(fromWasm);
    for (let i = 0; i < 6; i += 1) {
      expect(cacheBox[i]).toBeCloseTo(wasmBox[i]!, 1);
    }

    // Verify cylinder analytic axis & origin match the cold WASM tessellation
    const cacheCyl = fromCache.faces.find((f) => f.geomType === 'cylinder' && f.cylinder);
    const wasmCyl = fromWasm.faces.find((f) => f.geomType === 'cylinder' && f.cylinder);
    expect(cacheCyl?.cylinder).toBeDefined();
    expect(wasmCyl?.cylinder).toBeDefined();
    const axisDot = Math.abs(
      cacheCyl!.cylinder!.axis[0] * wasmCyl!.cylinder!.axis[0] +
        cacheCyl!.cylinder!.axis[1] * wasmCyl!.cylinder!.axis[1] +
        cacheCyl!.cylinder!.axis[2] * wasmCyl!.cylinder!.axis[2],
    );
    expect(axisDot).toBeGreaterThan(0.999);
    expect(cacheCyl!.signature!.centroid[0]).toBeCloseTo(wasmCyl!.signature!.centroid[0], 1);
    expect(cacheCyl!.signature!.centroid[1]).toBeCloseTo(wasmCyl!.signature!.centroid[1], 1);
    expect(cacheCyl!.signature!.centroid[2]).toBeCloseTo(wasmCyl!.signature!.centroid[2], 1);

    // Verify transformed planar cap normals remain unit-length and match cold WASM
    const cachePlanes = fromCache.faces.filter((f) => f.geomType === 'plane');
    const wasmPlanes = fromWasm.faces.filter((f) => f.geomType === 'plane');
    expect(cachePlanes.length).toBe(wasmPlanes.length);
    for (const cp of cachePlanes) {
      const len = Math.hypot(cp.normals[0]!, cp.normals[1]!, cp.normals[2]!);
      expect(len).toBeCloseTo(1, 3);
      const bestDot = Math.max(
        ...wasmPlanes.map(
          (wp) =>
            cp.normals[0]! * wp.normals[0]! +
            cp.normals[1]! * wp.normals[1]! +
            cp.normals[2]! * wp.normals[2]!,
        ),
      );
      expect(bestDot).toBeGreaterThan(0.999);
    }
  });
});
