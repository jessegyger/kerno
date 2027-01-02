import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/extrude';
import '../solid/fillet';
import '../solid/move';
import '../kernel/features';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import {
  decodeBrepCheckpoint,
  decodeBrepCheckpointWithStamp,
  encodeBrepCheckpoint,
  readCheckpointPrefixKeys,
} from '../core/io/brepCheckpoint';
import { topoEdgeRef } from '../solid/fillet';
import { SMLibKernelAdapter } from './adapter';
import { currentGeometryStamp, KERNOS_PACKAGE_VERSION } from './geometryVersion';
import { computePrefixKeys, regenerateDocument } from './regen';

function buildBoxWithStore() {
  const store = useDocumentStore.getState();
  store.reset(createNewDocument('Checkpoint Box'));

  store.dispatch({
    type: 'sketch.create',
    version: 1,
    params: { id: 'sk1', plane: 'xy' },
  });
  store.dispatch({
    type: 'sketch.addLine',
    version: 1,
    params: { sketch: 'sk1', plane: 'xy', id: 'l1', start: [0, 0], length: '20', angle: '0' },
  });
  store.dispatch({
    type: 'sketch.addLine',
    version: 1,
    params: { sketch: 'sk1', plane: 'xy', id: 'l2', start: [20, 0], length: '10', angle: '90' },
  });
  store.dispatch({
    type: 'sketch.addLine',
    version: 1,
    params: { sketch: 'sk1', plane: 'xy', id: 'l3', start: [20, 10], length: '20', angle: '180' },
  });
  store.dispatch({
    type: 'sketch.addLine',
    version: 1,
    params: { sketch: 'sk1', plane: 'xy', id: 'l4', start: [0, 10], length: '10', angle: '270' },
  });
  store.dispatch({
    type: 'solid.extrude',
    version: 1,
    params: {
      profiles: [{ sketch: 'sk1', lines: ['l1', 'l2', 'l3', 'l4'], plane: 'xy' }],
      distance: '10',
      span: 'one',
      operation: 'new',
    },
  });

  return useDocumentStore.getState().document;
}

describe('B-Rep checkpoint hydration in SMLibKernelAdapter', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset(createNewDocument('Checkpoint Test'));
  });

  it('restores exact face names, NameTable entries, and skips upstream rebuilds', async () => {
    const adapter1 = new SMLibKernelAdapter();
    await adapter1.init();

    const doc = buildBoxWithStore();
    const res1 = regenerateDocument(doc, adapter1);
    expect(res1.solids).toHaveLength(1);
    const originalVolume = res1.solids[0].volume;
    const originalFaceNames = Array.from(res1.solids[0].nameTable.faces.keys()).sort();
    expect(originalFaceNames.length).toBe(6);

    const keys = computePrefixKeys(doc, doc.features.length);
    const tipKey = keys[doc.features.length - 1];
    const snapshot = adapter1.exportPrefixCheckpoint(tipKey, doc.features.length - 1);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.bodies).toHaveLength(1);
    expect(snapshot!.bodies[0].faceNames.filter(Boolean).length).toBe(6);

    const encoded = encodeBrepCheckpoint([snapshot!]);
    const decoded = decodeBrepCheckpoint(encoded);
    expect(decoded).not.toBeNull();

    // Hydrate into a brand new kernel adapter instance (simulating page reload or cloud open)
    const adapter2 = new SMLibKernelAdapter();
    await adapter2.init();
    const loaded = adapter2.hydratePrefixCheckpoints(decoded!);
    expect(loaded).toBe(1);

    // Rebuilding the same document hits the hydrated checkpoint directly and matches geometry & names
    const res2 = regenerateDocument(doc, adapter2);
    expect(res2.solids).toHaveLength(1);
    expect(res2.solids[0].volume).toBeCloseTo(originalVolume, 4);
    expect(Array.from(res2.solids[0].nameTable.faces.keys()).sort()).toEqual(originalFaceNames);

    // Appending a downstream fillet on a named edge works cleanly on top of the hydrated B-Rep
    const solid2 = res2.solids[0];
    const edgeEntry = Array.from(solid2.nameTable.edges.values())[0];
    expect(edgeEntry).toBeTruthy();

    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'solid.fillet',
      version: 1,
      params: {
        radius: '1.5',
        edges: [topoEdgeRef(solid2.bodyId, edgeEntry.name, edgeEntry.signature, 'best')],
      },
    });
    const docWithFillet = useDocumentStore.getState().document;
    const res3 = regenerateDocument(docWithFillet, adapter2, undefined, { captureCheckpoint: true });
    expect(res3.solids).toHaveLength(1);
    expect(res3.solids[0].volume).toBeLessThan(originalVolume);
    expect(res3.features[res3.features.length - 1]?.status).toBe('ok');
  });

  it('aligns checkpoint prefixKeys when a sketch evaluator updates params during regen', async () => {
    const adapter1 = new SMLibKernelAdapter();
    await adapter1.init();

    const baseDoc = buildBoxWithStore();
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk2', plane: 'xy' } });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk2', plane: 'xy', id: 'l5', start: [2, 2], length: '6', angle: '0' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk2', plane: 'xy', id: 'l6', start: [8, 2], length: '4', angle: '90' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk2', plane: 'xy', id: 'l7', start: [8, 6], length: '6', angle: '180' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk2', plane: 'xy', id: 'l8', start: [2, 6], length: '4', angle: '270' },
    });
    store.dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk2', lines: ['l5', 'l6', 'l7', 'l8'], plane: 'xy' }],
        distance: '5',
        span: 'one',
        operation: 'join',
      },
    });

    const doc = useDocumentStore.getState().document;
    expect(doc.features.length).toBeGreaterThanOrEqual(4);
    const preSyncDoc = {
      ...doc,
      features: doc.features.map((f) =>
        f.type === 'sketch' ? { ...f, params: { ...f.params, solved: { points: {}, stale: true } } } : f,
      ),
    };

    const res1 = regenerateDocument(preSyncDoc, adapter1, undefined, { captureCheckpoint: true });
    expect(Object.keys(res1.resolvedSketches ?? {}).length).toBeGreaterThan(0);
    expect(res1.checkpointBytes?.byteLength).toBeGreaterThan(0);
    expect(baseDoc.features.length).toBeGreaterThan(0);

    const { applyResolvedSketches } = await import('../core/document/resolvedSketches');
    const syncedDoc = applyResolvedSketches(preSyncDoc, res1.resolvedSketches) ?? preSyncDoc;

    const adapter2 = new SMLibKernelAdapter();
    await adapter2.init();
    const decoded = decodeBrepCheckpoint(res1.checkpointBytes!)!;
    expect(adapter2.hydratePrefixCheckpoints(decoded)).toBeGreaterThan(0);

    const featureDetails: string[] = [];
    const res2 = regenerateDocument(syncedDoc, adapter2, (p, detail) => {
      if (p < 0.8 && detail) featureDetails.push(detail);
    });
    expect(featureDetails).toEqual([]);
    expect(res2.solids).toHaveLength(1);
    expect(res2.solids[0].volume).toBeCloseTo(res1.solids[0].volume, 4);

    // Reopening the original on-disk preSyncDoc (when syncResolvedSketches did not mark dirty)
    // must ALSO hit the hydrated checkpoint with 0 steps computed.
    const adapter3 = new SMLibKernelAdapter();
    await adapter3.init();
    expect(adapter3.hydratePrefixCheckpoints(decoded)).toBeGreaterThan(0);
    const preSyncDetails: string[] = [];
    const res3 = regenerateDocument(preSyncDoc, adapter3, (p, detail) => {
      if (p < 0.8 && detail) preSyncDetails.push(detail);
    });
    expect(preSyncDetails).toEqual([]);
    expect(res3.solids).toHaveLength(1);
    expect(res3.solids[0].volume).toBeCloseTo(res1.solids[0].volume, 4);
  });

  it('checkpoints and hydrates valid parts even when part.check() reports non-fatal tolerance notes, and skips warmImportCache on tip hit', async () => {
    const adapter1 = new SMLibKernelAdapter();
    await adapter1.init();

    const doc = buildBoxWithStore();
    const res1 = regenerateDocument(doc, adapter1);
    expect(res1.solids).toHaveLength(1);

    const keys = computePrefixKeys(doc, doc.features.length);
    const tipKey = keys[doc.features.length - 1];
    const cached = adapter1.getPrefixCache(tipKey)!;
    expect(cached).not.toBeNull();

    // Simulate an imported STEP body whose B-Rep is valid (isValid() === true)
    // but whose check() reports pedantic edge-tolerance warnings (e.g. offset 0.0109 vs 0.01).
    const part = (cached.bodies[0].shape as any).__part ?? cached.bodies[0].shape;
    const origCheck = part.check.bind(part);
    part.check = () => [{ category: 'values', test: 'Tolerance', message: 'Edge tolerance relative to brep tolerance' }];
    let snapshot;
    try {
      snapshot = adapter1.exportPrefixCheckpoint(tipKey, doc.features.length - 1);
    } finally {
      part.check = origCheck;
    }
    expect(snapshot).not.toBeNull();
    expect(snapshot!.bodies).toHaveLength(1);

    const encoded = encodeBrepCheckpoint([snapshot!]);
    const decoded = decodeBrepCheckpoint(encoded)!;

    const adapter2 = new SMLibKernelAdapter();
    await adapter2.init();
    expect(adapter2.hydratePrefixCheckpoints(decoded)).toBe(1);

    // Reopening on a tip hit must NOT call warmImportCache (avoids re-parsing STEP files).
    let warmCalls = 0;
    const origWarm = adapter2.warmImportCache.bind(adapter2);
    adapter2.warmImportCache = (...args: Parameters<typeof origWarm>) => {
      warmCalls += 1;
      return origWarm(...args);
    };
    const featureDetails: string[] = [];
    const res2 = regenerateDocument(doc, adapter2, (p, detail) => {
      if (p < 0.8 && detail) featureDetails.push(detail);
    });
    expect(warmCalls).toBe(0);
    expect(featureDetails).toEqual([]);
    expect(res2.solids).toHaveLength(1);
    expect(res2.solids[0].volume).toBeCloseTo(res1.solids[0].volume, 4);
  });

  it('rejects stale GCB1 v1 checkpoints after version bump to v2', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = buildBoxWithStore();
    regenerateDocument(doc, adapter);
    const keys = computePrefixKeys(doc, doc.features.length);
    const tipKey = keys[doc.features.length - 1];
    const snap = adapter.exportPrefixCheckpoint(tipKey, doc.features.length - 1)!;
    const encoded = encodeBrepCheckpoint([snap]);
    expect(decodeBrepCheckpoint(encoded)).not.toBeNull();

    // Downgrade header version byte from 2 -> 1 to simulate a stale pre-fix checkpoint.
    const staleV1 = new Uint8Array(encoded);
    new DataView(staleV1.buffer).setUint32(4, 1, true);
    expect(decodeBrepCheckpoint(staleV1)).toBeNull();
  });

  it('stamps rebuild checkpoints with the running Kernos version, or an inherited stale stamp', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = buildBoxWithStore();

    const fresh = regenerateDocument(doc, adapter, undefined, { captureCheckpoint: true, forceCheckpoint: true });
    expect(decodeBrepCheckpointWithStamp(fresh.checkpointBytes!)?.stamp).toEqual(currentGeometryStamp());
    expect(KERNOS_PACKAGE_VERSION).toMatch(/^\d+\.\d+\.\d+/);

    const adapter2 = new SMLibKernelAdapter();
    await adapter2.init();
    const inherited = regenerateDocument(doc, adapter2, undefined, {
      captureCheckpoint: true,
      forceCheckpoint: true,
      checkpointStamp: { kernosVersion: '0.6.1', geometryEpoch: null },
    });
    expect(decodeBrepCheckpointWithStamp(inherited.checkpointBytes!)?.stamp).toEqual({
      kernosVersion: '0.6.1',
      geometryEpoch: null,
    });
  });

  it('skips redundant tessellation on full checkpoint hit when skipTessellateIfCacheHit is set', async () => {
    const adapter1 = new SMLibKernelAdapter();
    await adapter1.init();
    const doc = buildBoxWithStore();
    regenerateDocument(doc, adapter1);
    const keys = computePrefixKeys(doc, doc.features.length);
    const snap = adapter1.exportPrefixCheckpoint(keys[doc.features.length - 1], doc.features.length - 1)!;
    const encoded = encodeBrepCheckpoint([snap]);

    const adapter2 = new SMLibKernelAdapter();
    await adapter2.init();
    const hydrated = adapter2.hydratePrefixCheckpoints(decodeBrepCheckpoint(encoded)!);
    expect(hydrated).toBe(1);

    let tessCalls = 0;
    const origTess = adapter2.tessellateSolid.bind(adapter2);
    adapter2.tessellateSolid = (...args) => {
      tessCalls += 1;
      return origTess(...args);
    };

    const res = regenerateDocument(doc, adapter2, undefined, {
      captureCheckpoint: true,
      skipTessellateIfCacheHit: true,
    });
    expect(tessCalls).toBe(0);
    expect(res.reusedCachedSolids).toBe(true);
    expect(res.solids).toEqual([]);
    expect(res.hydratedBodyNameTables).toHaveLength(1);
    expect(res.hydratedBodyNameTables![0]!.nameTable.faces.size).toBeGreaterThan(0);
    expect(res.checkpointBytes).toBeUndefined();
    expect(res.features.length).toBe(doc.features.length);
  });

  it('skips redundant tessellation on partial checkpoint + downstream move when skipTessellateIfCacheHit is set', async () => {
    const adapter1 = new SMLibKernelAdapter();
    await adapter1.init();
    const baseDoc = buildBoxWithStore();
    const baseRes = regenerateDocument(baseDoc, adapter1);
    const baseBodyId = baseRes.solids[0]!.bodyId;
    const baseKeys = computePrefixKeys(baseDoc, baseDoc.features.length);
    const baseSnap = adapter1.exportPrefixCheckpoint(
      baseKeys[baseDoc.features.length - 1]!,
      baseDoc.features.length - 1,
    )!;
    const encodedBase = encodeBrepCheckpoint([baseSnap]);

    // Add a downstream Move feature whose checkpoint was not yet persisted on disk.
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'solid.move',
      version: 1,
      params: { body: baseBodyId, tx: '5 mm', ty: '0 mm', tz: '0 mm', rx: '0 deg', ry: '0 deg', rz: '90 deg' },
    });
    const movedDoc = useDocumentStore.getState().document;

    const adapter2 = new SMLibKernelAdapter();
    await adapter2.init();
    const hydrated = adapter2.hydratePrefixCheckpoints(decodeBrepCheckpoint(encodedBase)!);
    expect(hydrated).toBe(1);

    let tessCalls = 0;
    const origTess = adapter2.tessellateSolid.bind(adapter2);
    adapter2.tessellateSolid = (...args) => {
      tessCalls += 1;
      return origTess(...args);
    };

    const res = regenerateDocument(movedDoc, adapter2, undefined, {
      captureCheckpoint: true,
      skipTessellateIfCacheHit: true,
    });
    expect(res.computedSteps).toBe(1);
    expect(tessCalls).toBe(0);
    expect(res.reusedCachedSolids).toBe(true);
    expect(res.solids).toEqual([]);
    expect(res.hydratedBodyNameTables).toHaveLength(1);
    // Still builds and returns the new tip checkpoint so the next refresh is an instant tip hit.
    expect(res.checkpointBytes?.byteLength).toBeGreaterThan(0);
  });

  it('tessellates only missing hidden bodies on refresh and only modified bodies on 1-body edits', async () => {
    const store = useDocumentStore.getState();
    store.reset(createNewDocument('Two Body Assembly'));
    store.dispatch({
      type: 'solid.box',
      version: 1,
      params: { length: '20 mm', width: '20 mm', height: '20 mm' },
    });
    store.dispatch({
      type: 'solid.box',
      version: 1,
      params: { length: '10 mm', width: '10 mm', height: '10 mm', origin: [40, 0, 0] },
    });
    const baseDoc = useDocumentStore.getState().document;

    const adapter1 = new SMLibKernelAdapter();
    await adapter1.init();
    const initial = regenerateDocument(baseDoc, adapter1);
    expect(initial.solids).toHaveLength(2);
    const [bodyA, bodyB] = initial.solids.map((s) => s.bodyId);
    const keys = computePrefixKeys(baseDoc, baseDoc.features.length);
    const snap = adapter1.exportPrefixCheckpoint(keys[baseDoc.features.length - 1]!, baseDoc.features.length - 1)!;
    const encoded = encodeBrepCheckpoint([snap]);

    // Cold worker after refresh: only bodyA was in the OPFS display mesh (bodyB was hidden).
    const adapter2 = new SMLibKernelAdapter();
    await adapter2.init();
    expect(adapter2.hydratePrefixCheckpoints(decodeBrepCheckpoint(encoded)!)).toBe(1);

    const tessellatedOnRefresh: string[] = [];
    const origTess = adapter2.tessellateSolid.bind(adapter2);
    adapter2.tessellateSolid = (bodyId, ...rest) => {
      tessellatedOnRefresh.push(bodyId);
      return origTess(bodyId, ...rest);
    };

    const refreshRes = regenerateDocument(baseDoc, adapter2, undefined, {
      skipTessellateIfCacheHit: true,
      knownBodyIds: new Set([bodyA]),
    });
    expect(tessellatedOnRefresh).toEqual([bodyB]);
    expect(refreshRes.preservedBodyIds).toEqual([bodyA]);
    expect(refreshRes.solids.map((s) => s.bodyId)).toEqual([bodyB]);
    expect(refreshRes.solidOrder).toEqual([bodyA, bodyB]);

    // Now simulate editing ONLY bodyB (Move) with preserveIfSameShape populated from the live handles:
    // bodyA's tessCache is still completely cold, yet it must NOT be tessellated!
    const preserveIfSameShape = new Map(refreshRes.builtBodies!.map((b) => [b.bodyId, b.shape]));
    store.dispatch({
      type: 'solid.move',
      version: 1,
      params: { body: bodyB, tx: '10 mm', ty: '0 mm', tz: '0 mm', rx: '0 deg', ry: '0 deg', rz: '0 deg' },
    });
    const movedDoc = useDocumentStore.getState().document;

    const tessellatedOnEdit: string[] = [];
    adapter2.tessellateSolid = (bodyId, ...rest) => {
      tessellatedOnEdit.push(bodyId);
      return origTess(bodyId, ...rest);
    };

    const editRes = regenerateDocument(movedDoc, adapter2, undefined, {
      preserveIfSameShape,
    });
    expect(tessellatedOnEdit).toEqual([bodyB]);
    expect(editRes.preservedBodyIds).toEqual([bodyA]);
    expect(editRes.solids.map((s) => s.bodyId)).toEqual([bodyB]);
    expect(editRes.solidOrder).toEqual([bodyA, bodyB]);
  });

  it('produces identical prefix keys regardless of JSON property order across cloud/export round-trips', () => {
    const doc = buildBoxWithStore();
    const reversedDoc = {
      ...doc,
      parameters: Object.fromEntries(Object.entries(doc.parameters).reverse()),
      datums: Object.fromEntries(Object.entries(doc.datums).reverse()),
      features: doc.features.map((f) => ({
        ...f,
        params: Object.fromEntries(Object.entries(f.params).reverse()),
      })),
    };
    expect(computePrefixKeys(doc, doc.features.length)).toEqual(
      computePrefixKeys(reversedDoc, reversedDoc.features.length),
    );
  });

  it('extracts checkpoint prefix keys via fast header scan and honors forceCheckpoint on RAM hits', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = buildBoxWithStore();

    // First regen populates RAM prefixCache without capturing a checkpoint.
    const res1 = regenerateDocument(doc, adapter, undefined, { captureCheckpoint: false });
    expect(res1.checkpointBytes).toBeUndefined();

    // Second regen hits RAM cache (computedSteps === 0), yet forceCheckpoint still persists tip.
    const res2 = regenerateDocument(doc, adapter, undefined, {
      captureCheckpoint: true,
      forceCheckpoint: true,
    });
    expect(res2.computedSteps).toBe(0);
    expect(res2.checkpointBytes?.byteLength).toBeGreaterThan(0);

    const keys = computePrefixKeys(doc, doc.features.length);
    const tipKey = keys[keys.length - 1]!;
    const scannedKeys = readCheckpointPrefixKeys(res2.checkpointBytes!);
    expect(scannedKeys).not.toBeNull();
    expect(scannedKeys!.has(tipKey)).toBe(true);
  });

  it('refuses to hydrate checkpoints that contain feature error reports', async () => {
    const adapter1 = new SMLibKernelAdapter();
    await adapter1.init();
    const doc = buildBoxWithStore();
    regenerateDocument(doc, adapter1);
    const keys = computePrefixKeys(doc, doc.features.length);
    const tipKey = keys[keys.length - 1]!;
    const snap = adapter1.exportPrefixCheckpoint(tipKey, doc.features.length - 1)!;
    const erroredSnap = {
      ...snap,
      reports: snap.reports.map((r, i) =>
        i === snap.reports.length - 1 ? { ...r, status: 'error' as const, statusMessage: 'stale error' } : r,
      ),
    };

    const adapter2 = new SMLibKernelAdapter();
    await adapter2.init();
    expect(adapter2.hydratePrefixCheckpoints([erroredSnap])).toBe(0);
    expect(adapter2.getPrefixCache(tipKey)).toBeNull();
  });
});


