import { afterEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import { computeDocumentRecipeHash } from '../session/meshCache';
import type { TessellatedSolid } from './adapter';
import { guardModelRaycast, kernelAcceptsModelEdits, useKernelStore } from './client';
import '../solid/import';
import '../solid/box';

function picture(): TessellatedSolid {
  return {
    bodyId: 'body_main',
    faces: [],
    edges: [],
    volume: 0,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
  };
}

describe('display picture', () => {
  afterEach(() => {
    useKernelStore.setState({
      solids: [],
      features: [],
      hydratedFromCache: false,
      displayRecipeHash: null,
      status: 'idle',
      previewSolids: null,
      errorMessage: null,
    });
  });

  it('shows the saved mesh and keeps edits off until a different drawing is rebuilt', () => {
    const doc = createNewDocument('Part');
    const hash = computeDocumentRecipeHash(doc);
    useKernelStore.getState().showDisplayPicture([picture()], hash);

    expect(useKernelStore.getState().hydratedFromCache).toBe(true);
    expect(useKernelStore.getState().features).toEqual([]);
    expect(useKernelStore.getState().displayRecipeHash).toBe(hash);
    expect(kernelAcceptsModelEdits()).toBe(false);

    useKernelStore.getState().regenerate(doc);
    expect(useKernelStore.getState().hydratedFromCache).toBe(true);
    expect(useKernelStore.getState().solids).toHaveLength(1);

    const changed = { ...doc, units: { ...doc.units, length: 'in' as const } };
    useKernelStore.getState().regenerate(changed);
    expect(useKernelStore.getState().hydratedFromCache).toBe(false);
    expect(useKernelStore.getState().solids).toEqual([]);
    expect(kernelAcceptsModelEdits()).toBe(true);
  });

  it('guardModelRaycast blocks picking while hydratedFromCache is true and resumes once false without rebuilding the mesh', () => {
    const doc = createNewDocument('Tab Part');
    const hash = computeDocumentRecipeHash(doc);
    useKernelStore.getState().showDisplayPicture([picture()], hash);

    let hits = 0;
    const fakeMesh = guardModelRaycast({
      raycast: (_raycaster: unknown, intersects: unknown[]) => {
        hits += 1;
        intersects.push({ distance: 1 });
      },
    });

    const before: unknown[] = [];
    fakeMesh.raycast({}, before);
    expect(hits).toBe(0);
    expect(before).toHaveLength(0);

    // Simulate REGEN_DOCUMENT completing with reusedCachedSolids: true (same mesh object, hydratedFromCache flips false).
    useKernelStore.setState({ hydratedFromCache: false, status: 'ready' });

    const after: unknown[] = [];
    fakeMesh.raycast({}, after);
    expect(hits).toBe(1);
    expect(after).toHaveLength(1);
  });

  it('clears stale solids when switching designs and reverts pending solid.import on cancelRegen', () => {
    const doc = createNewDocument('Euro Coin Card');
    useDocumentStore.getState().reset(doc);
    useKernelStore.getState().showDisplayPicture([picture()], computeDocumentRecipeHash(doc));
    expect(useKernelStore.getState().solids).toHaveLength(1);

    useKernelStore.getState().clearForDocumentSwitch();
    expect(useKernelStore.getState().solids).toEqual([]);
    expect(useKernelStore.getState().hydratedFromCache).toBe(false);
    expect(useKernelStore.getState().status).toBe('loading_model');

    useDocumentStore.getState().dispatch({
      type: 'solid.import',
      version: 1,
      params: { filename: 'huge.step', dataBase64: 'AAAA', name: 'Import Huge' },
    });
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
    useKernelStore.getState().cancelRegen();
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
    expect(useKernelStore.getState().errorMessage).toContain('reverted');

    // Non-import commands also revert cleanly when Stop is clicked during a hung rebuild.
    useDocumentStore.getState().dispatch({
      type: 'solid.box',
      version: 1,
      params: { length: '10 mm', width: '10 mm', height: '10 mm' },
    });
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
    useKernelStore.getState().cancelRegen();
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
    expect(useKernelStore.getState().errorMessage).toContain('reverted');
  });

  it('ignores sub-micron float drift in syncResolvedSketches to prevent endless rebuild loops', () => {
    const doc = createNewDocument('Wheel');
    doc.features.push({
      id: 'sk_1',
      type: 'sketch',
      typeVersion: 1,
      name: 'Sketch 1',
      suppressed: false,
      params: { x: 10.0, arr: [1.0, 2.0] },
      refs: {},
    });
    useDocumentStore.getState().reset(doc);
    const unchanged = useDocumentStore.getState().syncResolvedSketches({
      sk_1: { arr: [1.0 + 1e-10, 2.0 - 1e-10], x: 10.0 + 1e-11 },
    });
    expect(unchanged).toBeNull();
  });

  it('queues early worker messages until WORKER_READY and keeps only the latest pending regen', async () => {
    const { WorkerPostQueue } = await import('./workerQueue');
    const queue = new WorkerPostQueue();
    const sent: unknown[] = [];
    const mockWorker = { postMessage: (msg: unknown) => sent.push(msg) };

    queue.post(mockWorker, { type: 'REGEN_DOCUMENT', generation: 1 }, 'regen');
    queue.post(mockWorker, { type: 'PROBE_DOCUMENT', requestId: 1 });
    queue.post(mockWorker, { type: 'REGEN_DOCUMENT', generation: 2 }, 'regen');
    expect(sent).toEqual([]);

    queue.markReady(mockWorker);
    expect(sent).toEqual([
      { type: 'PROBE_DOCUMENT', requestId: 1 },
      { type: 'REGEN_DOCUMENT', generation: 2 },
    ]);

    queue.post(mockWorker, { type: 'REGEN_DOCUMENT', generation: 3 }, 'regen');
    expect(sent).toHaveLength(3);
  });
});
