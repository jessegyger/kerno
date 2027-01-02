import { describe, expect, it, vi } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import '../solid/import';
import { SMLibKernelAdapter } from './adapter';
import { regenerateDocument } from './regen';
import { splitStepIntoShards } from './stepShard';

describe('splitStepIntoShards', () => {
  it('splits a multi-body STEP into lossless shards matching single-pass import geometry and body order', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const boxAt = (id: string, w: number, d: number, h: number, tx: number, ty: number, tz: number) =>
      adapter.transformBody(adapter.createBox(id, w, d, h).shape, {
        tx,
        ty,
        tz,
        rxDeg: 0,
        ryDeg: 0,
        rzDeg: 0,
        pivot: [0, 0, 0],
      }).shape;
    // Build 6 distinct bodies (boxes + cylinders at different positions) and export as one STEP assembly
    const shapes = [
      boxAt('b1', 10, 10, 10, 0, 0, 0),
      adapter.createCylinder('c1', [30, 0, 0], [0, 0, 1], 5, 15).shape,
      boxAt('b2', 12, 8, 6, 60, 10, 0),
      adapter.createCylinder('c2', [90, 0, 5], [1, 0, 0], 4, 20).shape,
      boxAt('b3', 15, 15, 4, 0, 40, 0),
      boxAt('b4', 7, 9, 11, 40, 40, 10),
    ];
    const stepText = adapter.exportShapesToFile(shapes, 'assembly.step', {
      unit: 'mm',
      assembly: true,
    }) as string;

    const baseline = adapter.importBodiesFromData(stepText, 'assembly.step', 'base');
    expect(baseline).toHaveLength(6);

    const plan = splitStepIntoShards(stepText, 3);
    expect(plan).not.toBeNull();
    expect(plan!.totalBodyRoots).toBe(6);
    expect(plan!.shards.length).toBeGreaterThanOrEqual(2);

    const shardedBodies = plan!.shards.flatMap((shard) =>
      adapter.importBodiesFromData(shard.bytes, 'assembly.step', `shard_${shard.shardIndex}`),
    );
    expect(shardedBodies).toHaveLength(baseline.length);

    // Every body must preserve exact order, volume, and bounding box
    for (let i = 0; i < baseline.length; i += 1) {
      const baseTess = adapter.tessellateSolid(`base_${i}`, baseline[i]!.shape, baseline[i]!.nameTable);
      const shardTess = adapter.tessellateSolid(`shard_${i}`, shardedBodies[i]!.shape, shardedBodies[i]!.nameTable);
      expect(shardTess.volume).toBeCloseTo(baseTess.volume, 1);
      expect(shardTess.faces.length).toBe(baseTess.faces.length);
      const baseBox = adapter.bbox(baseline[i]!.shape);
      const shardBox = adapter.bbox(shardedBodies[i]!.shape);
      expect(shardBox.min.x).toBeCloseTo(baseBox.min.x, 2);
      expect(shardBox.min.y).toBeCloseTo(baseBox.min.y, 2);
      expect(shardBox.min.z).toBeCloseTo(baseBox.min.z, 2);
      expect(shardBox.max.x).toBeCloseTo(baseBox.max.x, 2);
      expect(shardBox.max.y).toBeCloseTo(baseBox.max.y, 2);
      expect(shardBox.max.z).toBeCloseTo(baseBox.max.z, 2);
    }
  });

  it('returns null for single-body STEP files', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const box = adapter.createBox('single', 10, 10, 10).shape;
    const stepText = adapter.exportShapesToFile([box], 'single.step', { unit: 'mm' }) as string;
    expect(splitStepIntoShards(stepText, 4)).toBeNull();
  });

  it('hydrates prebuilt shard results into importCache and tessCache so regenerateDocument skips parse and tessellation', async () => {
    const shardAdapter = new SMLibKernelAdapter();
    await shardAdapter.init();
    const mainAdapter = new SMLibKernelAdapter();
    await mainAdapter.init();

    const shapes = [
      shardAdapter.createBox('b1', 10, 10, 10).shape,
      shardAdapter.createCylinder('c1', [30, 0, 0], [0, 0, 1], 5, 12).shape,
      shardAdapter.createBox('b2', 8, 6, 14).shape,
    ];
    const stepText = shardAdapter.exportShapesToFile(shapes, 'pool.step', {
      unit: 'mm',
      assembly: true,
    }) as string;
    const b64 = Buffer.from(stepText).toString('base64');

    const plan = splitStepIntoShards(stepText, 2)!;
    expect(plan).not.toBeNull();

    // Simulate shard workers building, serializing, and tessellating each shard
    const prebuilt = plan.shards.flatMap((shard) => {
      const items = shardAdapter.importBodiesFromData(shard.bytes, 'pool.step', `shard_${shard.shardIndex}`);
      return items.map((item, idx) => {
        const ser = shardAdapter.serializeShapeBrep(item.shape)!;
        const tess = shardAdapter.tessellateSolid(`__shard_${shard.shardIndex}_${idx}`, item.shape, item.nameTable);
        return { smbBytes: ser.smbBytes, faceNames: ser.faceNames, tess };
      });
    });

    const hydratedCount = mainAdapter.hydratePrebuiltImport(b64, 'pool.step', prebuilt);
    expect(hydratedCount).toBe(3);

    const parseSpy = vi.spyOn(mainAdapter, 'importBodiesFromData');
    const tessSpy = vi.spyOn(
      mainAdapter as unknown as { tessellateFacesIncremental: (...args: unknown[]) => unknown },
      'tessellateFacesIncremental',
    );

    let doc = createNewDocument('ParallelStepTest');
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.import',
      version: 1,
      params: { body: 'body_imp', filename: 'pool.step', dataBase64: b64 },
    });

    const res = regenerateDocument(doc, mainAdapter);
    expect(res.solids).toHaveLength(3);
    expect(res.solids.map((s) => s.bodyId)).toEqual(['body_imp', 'body_imp#2', 'body_imp#3']);
    // Must reuse prebuilt handles & meshes without re-parsing STEP or re-tessellating WASM faces!
    expect(parseSpy).not.toHaveBeenCalled();
    expect(tessSpy).not.toHaveBeenCalled();

    parseSpy.mockRestore();
    tessSpy.mockRestore();
  });

  it('detects rigid instances across arbitrary rotation+translation and hydrates them without re-deserializing SMB', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const mainAdapter = new SMLibKernelAdapter();
    await mainAdapter.init();

    // Create an asymmetric L-shaped / non-cube box so rotation is unambiguous
    const proto = adapter.createBox('proto', 20, 10, 6);
    const moved = adapter.transformBody(proto.shape, {
      tx: 45,
      ty: -22,
      tz: 11,
      rxDeg: 30,
      ryDeg: -65,
      rzDeg: 40,
      pivot: [3, -2, 1],
    });
    const different = adapter.createBox('diff', 20, 12, 6);

    const m16 = adapter.detectRigidInstanceTransform(proto.shape, moved.shape);
    expect(m16).not.toBeNull();
    expect(m16).toHaveLength(16);
    expect(adapter.detectRigidInstanceTransform(proto.shape, different.shape)).toBeNull();

    const ser = adapter.serializeShapeBrep(proto.shape)!;
    const protoTess = adapter.tessellateSolid('__p0', proto.shape, proto.nameTable);
    const instTess = adapter.rigidTransformTessellated(protoTess, m16!, moved.nameTable);
    instTess.bodyId = '__p1';

    const hydrated = mainAdapter.hydratePrebuiltImport('dummy_b64_inst', 'inst.step', [
      { kind: 'smb', smbBytes: ser.smbBytes, faceNames: ser.faceNames, tess: protoTess },
      { kind: 'instance', protoIdx: 0, matrix: m16!, tess: instTess },
    ]);
    expect(hydrated).toBe(2);

    const cachedBodies = mainAdapter.importBodiesFromBase64('dummy_b64_inst', 'inst.step', 'f1');
    expect(cachedBodies).toHaveLength(2);
    const expectedBox = adapter.bbox(moved.shape);
    const hydratedBox = mainAdapter.bbox(cachedBodies[1]!.shape);
    expect(hydratedBox.min.x).toBeCloseTo(expectedBox.min.x, 2);
    expect(hydratedBox.min.y).toBeCloseTo(expectedBox.min.y, 2);
    expect(hydratedBox.min.z).toBeCloseTo(expectedBox.min.z, 2);
    expect(hydratedBox.max.x).toBeCloseTo(expectedBox.max.x, 2);
    expect(hydratedBox.max.y).toBeCloseTo(expectedBox.max.y, 2);
    expect(hydratedBox.max.z).toBeCloseTo(expectedBox.max.z, 2);
  });
});
