import { describe, expect, it, vi } from 'vitest';
import { globalCommandRegistry } from '../commands/registry';
import { createNewDocument } from '../document/types';
import { SMLibKernelAdapter } from '../../kernel/adapter';
import { buildDocumentShapes, regenerateDocument } from '../../kernel/regen';
import '../../solid/import';
import '../../solid/extrude';

describe('Multi-format export & solid.import', () => {
  it('registers solid.import with a valid JSON schema', () => {
    const schemas = globalCommandRegistry.exportToolSchemas();
    const imp = schemas.find((s) => s.name === 'solid.import');
    expect(imp).toBeDefined();
    const params = imp?.parameters as { properties?: Record<string, unknown> } | undefined;
    expect(params?.properties?.filename).toEqual({ type: 'string' });
    expect(params?.properties?.dataBase64).toEqual({ type: 'string' });
  });

  it('exports a solid to STEP, STL, OBJ, GLB, glTF, BREP, SMB, and USDA and round-trips STEP/BREP/SMB via solid.import', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const box = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [20, 0], [20, 10], [0, 10]], holes: [] }],
      { start: 0, end: 5, both: false },
    );

    const step = adapter.exportShapesToFile([box], 'box.step', { unit: 'mm', name: 'box' });
    expect(typeof step).toBe('string');
    expect((step as string).includes('ISO-10303-21')).toBe(true);

    const stl = adapter.exportShapesToFile([box], 'box.stl', { ascii: false });
    expect(stl).toBeInstanceOf(Uint8Array);
    expect((stl as Uint8Array).byteLength).toBeGreaterThan(84);

    const obj = adapter.exportShapesToFile([box], 'box.obj');
    expect(typeof obj).toBe('string');
    expect((obj as string).includes('v ')).toBe(true);

    const glb = adapter.exportShapesToFile([box], 'box.glb', { edges: true });
    expect(glb).toBeInstanceOf(Uint8Array);
    expect((glb as Uint8Array).byteLength).toBeGreaterThan(12);

    const gltf = adapter.exportShapesToFile([box], 'box.gltf', { edges: true });
    expect(typeof gltf).toBe('string');
    expect((gltf as string).includes('"asset"')).toBe(true);

    const brep = adapter.exportShapesToFile([box], 'box.brep');
    expect(typeof brep).toBe('string');
    expect((brep as string).length).toBeGreaterThan(20);

    const smb = adapter.exportShapesToFile([box], 'box.smb', { ascii: true });
    expect(smb).toBeInstanceOf(Uint8Array);
    expect((smb as Uint8Array).byteLength).toBeGreaterThan(20);

    const usda = adapter.exportShapesToFile([box], 'box.usda');
    expect(typeof usda).toBe('string');
    expect((usda as string).includes('#usda')).toBe(true);

    // Round-trip STEP through solid.import command + regenerateDocument
    const base64 = Buffer.from(step as string, 'utf8').toString('base64');
    const doc = globalCommandRegistry.execute(createNewDocument('Import Test'), {
      type: 'solid.import',
      version: 1,
      params: { filename: 'box.step', dataBase64: base64 },
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.features).toHaveLength(1);
    expect(regen.features[0].status).toBe('ok');
    expect(regen.solids).toHaveLength(1);
    expect(regen.solids[0].volume).toBeCloseTo(1000, 1);
  });

  it('caches imported STEP B-rep across regens, keeps WASM handles bounded, and samples small circular hole wires smoothly by angle', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Build a plate centered off-origin with a small 2mm-radius circular hole (length ~12.6mm, half-arc ~6.3mm)
    const circlePts: [number, number][] = [];
    const r = 2;
    for (let i = 0; i < 32; i++) {
      const a = (2 * Math.PI * i) / 32;
      circlePts.push([15 + r * Math.cos(a), 10 + r * Math.sin(a)]);
    }
    const plate = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[5, 2], [25, 2], [25, 18], [5, 18]], holes: [circlePts] }],
      { start: 2, end: 8, both: false },
    );

    const step = adapter.exportShapesToFile([plate], 'plate_with_hole.step', { unit: 'mm', name: 'plate' });
    const base64 = Buffer.from(step as string, 'utf8').toString('base64');

    const doc = globalCommandRegistry.execute(createNewDocument('Cached Import'), {
      type: 'solid.import',
      version: 1,
      params: { filename: 'plate_with_hole.step', dataBase64: base64 },
    });

    const parseSpy = vi.spyOn(adapter, 'importBodiesFromData');

    const first = regenerateDocument(doc, adapter);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(first.solids).toHaveLength(1);

    // Solid is not translated: stays in [5..25] x [2..18] x [2..8]
    const allPos = first.solids[0].faces.flatMap((f) => {
      const out: [number, number, number][] = [];
      for (let i = 0; i + 2 < f.positions.length; i += 3) {
        out.push([f.positions[i], f.positions[i + 1], f.positions[i + 2]]);
      }
      return out;
    });
    const minX = Math.min(...allPos.map((p) => p[0]));
    const maxX = Math.max(...allPos.map((p) => p[0]));
    const minZ = Math.min(...allPos.map((p) => p[2]));
    const maxZ = Math.max(...allPos.map((p) => p[2]));
    expect(minX).toBeCloseTo(5, 2);
    expect(maxX).toBeCloseTo(25, 2);
    expect(minZ).toBeCloseTo(2, 2);
    expect(maxZ).toBeCloseTo(8, 2);

    // Straight edges remain 2 points (6 floats); curved hole edges are sampled smoothly by ~6° angle
    const straightEdges = first.solids[0].edges.filter((e) => e.points.length === 6);
    expect(straightEdges.length).toBeGreaterThanOrEqual(8);
    const curvedHoleEdges = first.solids[0].edges.filter((e) => !e.isSeam && e.points.length > 6);
    expect(curvedHoleEdges.length).toBeGreaterThanOrEqual(2);
    for (const holeEdge of curvedHoleEdges) {
      // Previously an open 180° arc of r=2mm (len=6.28mm) was clamped to 8 steps (9 pts);
      // by ~6° angular sampling it now has >= 30 segments (31+ pts).
      expect(holeEdge.points.length / 3).toBeGreaterThanOrEqual(30);
    }

    // Kernel normals are populated and non-zero
    for (const face of first.solids[0].faces) {
      expect(face.normals.length).toBe(face.positions.length);
      let hasNonZero = false;
      for (let i = 0; i < face.normals.length; i++) {
        if (Math.abs(face.normals[i]) > 1e-6) {
          hasNonZero = true;
          break;
        }
      }
      expect(hasNonZero).toBe(true);
    }

    const handlesAfterFirst = adapter.getMemoryUsage()!.handles;
    // Subsequent regens reuse the cached B-rep without re-parsing STEP and without leaking handles
    for (let i = 0; i < 5; i++) {
      const next = regenerateDocument(doc, adapter);
      expect(next.solids[0].volume).toBeCloseTo(first.solids[0].volume, 3);
    }
    expect(parseSpy).toHaveBeenCalledTimes(1);
    const handlesAfterSix = adapter.getMemoryUsage()!.handles;
    expect(handlesAfterSix).toBeLessThanOrEqual(handlesAfterFirst);
  });

  it('pulls a face on a multi-hole filleted imported STEP part quickly using prefix cache & local merges', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Build a complex bracket: plate with 12 circular holes + raised boss + edge fillets -> ~60+ faces
    const holes: [number, number][][] = [];
    for (let gx = 0; gx < 4; gx++) {
      for (let gy = 0; gy < 3; gy++) {
        const cx = 10 + gx * 20;
        const cy = 10 + gy * 20;
        const ring: [number, number][] = [];
        for (let k = 0; k < 24; k++) {
          const a = (2 * Math.PI * k) / 24;
          ring.push([cx + 3 * Math.cos(a), cy + 3 * Math.sin(a)]);
        }
        holes.push(ring);
      }
    }
    const plate = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [80, 0], [80, 60], [0, 60]], holes }],
      { start: 0, end: 10, both: false },
    );
    const boss = adapter.extrudeProfiles(
      { origin: [0, 0, 10], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[25, 22], [55, 22], [55, 38], [25, 38]], holes: [] }],
      { start: 0, end: 12, both: false },
    );
    const combined = adapter.fuseSmooth(plate, boss);
    const step = adapter.exportShapesToFile([combined], 'complex_bracket.step', { unit: 'mm', name: 'bracket' });
    const base64 = Buffer.from(step as string, 'utf8').toString('base64');

    const doc = globalCommandRegistry.execute(createNewDocument('STEP Pull Perf'), {
      type: 'solid.import',
      version: 1,
      params: { filename: 'complex_bracket.step', dataBase64: base64 },
    });

    const first = regenerateDocument(doc, adapter);
    expect(first.solids).toHaveLength(1);
    expect(first.solids[0].faces.length).toBeGreaterThan(20);

    // Find an outer side face (+X face at x=80) to pull outward by 10mm
    const rightFace = first.solids[0].faces
      .filter((f) => f.geomType === 'plane' && f.normals[0] > 0.9)
      .sort((a, b) => (b.signature?.centroid[0] ?? 0) - (a.signature?.centroid[0] ?? 0))[0];
    expect(rightFace).toBeDefined();

    const pulledDoc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'join',
        face: {
          body: first.solids[0].bodyId,
          face: rightFace!.faceName,
        },
        faceRef: {
          kind: 'topo',
          body: first.solids[0].bodyId,
          name: rightFace!.faceName,
          signature: rightFace!.signature!,
          policy: 'best',
        },
      },
    });

    const t0 = performance.now();
    const pulled = regenerateDocument(pulledDoc, adapter);
    const pullMs = performance.now() - t0;

    expect(pulled.features.at(-1)?.status).toBe('ok');
    expect(pulled.solids).toHaveLength(1);
    expect(pulled.solids[0].volume - first.solids[0].volume).toBeCloseTo(60 * 10 * 10, 0);
    // Must complete rapidly (local offset + prefix cache), nowhere near tens of seconds
    expect(pullMs).toBeLessThan(3000);

    // Also pull the raised boss top (+Z at z=22) outward by 5mm
    const bossTop = first.solids[0].faces
      .filter((f) => f.geomType === 'plane' && f.normals[2] > 0.9)
      .sort((a, b) => (b.signature?.centroid[2] ?? 0) - (a.signature?.centroid[2] ?? 0))[0];
    expect(bossTop).toBeDefined();
    const pulledBossDoc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        distance: '5',
        distance2: '0',
        span: 'one',
        operation: 'join',
        face: {
          body: first.solids[0].bodyId,
          face: bossTop!.faceName,
        },
        faceRef: {
          kind: 'topo',
          body: first.solids[0].bodyId,
          name: bossTop!.faceName,
          signature: bossTop!.signature!,
          policy: 'best',
        },
      },
    });
    const t1 = performance.now();
    const pulledBoss = regenerateDocument(pulledBossDoc, adapter);
    const bossPullMs = performance.now() - t1;
    expect(pulledBoss.features.at(-1)?.status).toBe('ok');
    expect(pulledBoss.solids[0].volume - first.solids[0].volume).toBeCloseTo(30 * 16 * 5, 0);
    expect(bossPullMs).toBeLessThan(3000);
  });

  it('filters buildDocumentShapes by bodyIds for single-body export', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const boxA = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [10, 0], [10, 10], [0, 10]], holes: [] }],
      { start: 0, end: 10, both: false },
    );
    const boxB = adapter.extrudeProfiles(
      { origin: [50, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [20, 0], [20, 20], [0, 20]], holes: [] }],
      { start: 0, end: 20, both: false },
    );
    const stepA = adapter.exportShapesToFile([boxA], 'a.step', { unit: 'mm' }) as string;
    const stepB = adapter.exportShapesToFile([boxB], 'b.step', { unit: 'mm' }) as string;

    let doc = createNewDocument('TwoBodies');
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.import',
      version: 1,
      params: { filename: 'a.step', dataBase64: Buffer.from(stepA).toString('base64') },
    });
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.import',
      version: 1,
      params: { filename: 'b.step', dataBase64: Buffer.from(stepB).toString('base64') },
    });

    const all = buildDocumentShapes(doc, adapter);
    expect(all.length).toBe(2);

    const regen = regenerateDocument(doc, adapter);
    const targetBodyId = regen.solids[1].bodyId;
    const onlySecond = buildDocumentShapes(doc, adapter, [targetBodyId]);
    expect(onlySecond.length).toBe(1);

    const missing = buildDocumentShapes(doc, adapter, ['nonexistent-body']);
    expect(missing.length).toBe(0);
  });

  it('reuses pre-warmed importBodiesFromBase64 handles during regenerateDocument without double-parsing', async () => {
    const { vi } = await import('vitest');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const box = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [10, 0], [10, 10], [0, 10]], holes: [] }],
      { start: 0, end: 10, both: false },
    );
    const stepText = adapter.exportShapesToFile([box], 'prewarm.step', { unit: 'mm' }) as string;
    const b64 = Buffer.from(stepText).toString('base64');

    const parseSpy = vi.spyOn(adapter, 'importBodiesFromData');
    // Simulate worker.ts pre-warm outside regenerateDocument (scopeDepth === 0)
    const pre = adapter.importBodiesFromBase64(b64, 'prewarm.step', 'feat_pre');
    expect(pre.length).toBe(1);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(adapter.hasCachedImport(b64, 'prewarm.step')).toBe(true);

    // Subsequent regenerateDocument must reuse cached handles without parsing STEP again
    let doc = createNewDocument('PrewarmCacheTest');
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.import',
      version: 1,
      params: { filename: 'prewarm.step', dataBase64: b64 },
    });
    const res = regenerateDocument(doc, adapter);
    expect(res.solids).toHaveLength(1);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    parseSpy.mockRestore();
  });
});
