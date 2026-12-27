import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { createNewDocument, type GeomSignature } from '../core/document/types';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { topoEdgeRef } from '../solid/fillet';
import '../solid/fillet';
import { useKernelStore } from './client';
import { clearFailedEditWatches, watchForUndoCount } from './failedEdit';
import { runAcceptedCommand, setCommitProbe } from './commitGate';

const blank: GeomSignature = {
  entity: 'edge',
  geomType: 'line',
  frame: [0, 0, 0],
  centroid: [0, 0, 0],
  size: 0,
  bbox: [0, 0, 0, 0, 0, 0],
  neighborNames: [],
};

const filletCmd = {
  type: 'solid.fillet',
  version: 1,
  params: { radius: '3mm', edges: [topoEdgeRef('body_main', 'E{faceA | faceB}', blank)] },
  meta: { source: 'test' as const, label: 'Fillet' },
};

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('runAcceptedCommand', () => {
  beforeEach(() => {
    clearFailedEditWatches();
    useDocumentStore.getState().reset(createNewDocument('Part'));
    useKernelStore.setState({
      commitError: null,
      previewSolids: [{ bodyId: 'body_main' }] as never,
      previewError: 'stale',
      previewCommitHeld: true,
    });
  });

  afterEach(() => {
    setCommitProbe(null);
  });

  it('applies immediately when nothing can probe', () => {
    let applied = false;
    runAcceptedCommand(filletCmd, () => {
      applied = true;
    }, () => {
      throw new Error('should not cancel');
    });
    expect(applied).toBe(true);
  });

  it('does not dispatch when the probe reports an error', async () => {
    setCommitProbe(async (doc) => ({
      features: doc.features.map((feature) => ({
        id: feature.id,
        status: 'error',
        statusMessage: 'Radius is too large.',
      })),
    }));
    let applied = false;
    let cancelled = false;
    runAcceptedCommand(
      filletCmd,
      () => {
        applied = true;
        useDocumentStore.getState().dispatch(filletCmd);
      },
      () => {
        cancelled = true;
      },
    );
    expect(applied).toBe(false);
    await flush();
    expect(applied).toBe(false);
    expect(cancelled).toBe(true);
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
    expect(useKernelStore.getState().commitError).toBe('Radius is too large.');
    expect(useKernelStore.getState().previewSolids).toBeNull();
    expect(useKernelStore.getState().previewError).toBeNull();
    expect(useKernelStore.getState().previewCommitHeld).toBe(false);
  });

  it('dispatches when the probe accepts the edit', async () => {
    setCommitProbe(async (doc) => ({
      features: doc.features.map((feature) => ({ id: feature.id, status: 'ok' })),
    }));
    let cancelled = false;
    runAcceptedCommand(
      filletCmd,
      () => {
        useDocumentStore.getState().dispatch(filletCmd);
      },
      () => {
        cancelled = true;
      },
    );
    await flush();
    expect(cancelled).toBe(false);
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
    expect(useDocumentStore.getState().document.features[0].type).toBe('solid.fillet');
    expect(useKernelStore.getState().commitError).toBeNull();
  });

  it('ignores a second Enter while a probe is in flight', async () => {
    const gate: { release: (() => void) | null } = { release: null };
    setCommitProbe(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve({ features: [], error: 'no' });
        }),
    );
    let first = 0;
    let second = 0;
    runAcceptedCommand(filletCmd, () => {
      first += 1;
    }, () => {
      first += 1;
    });
    runAcceptedCommand(filletCmd, () => {
      second += 1;
    }, () => {
      second += 1;
    });
    expect(second).toBe(0);
    gate.release?.();
    await flush();
    expect(first).toBe(1);
    expect(second).toBe(0);
  });

  it('reuses the exact probed feature id on dispatch and shows regenerating while probing', async () => {
    useKernelStore.setState({ status: 'ready', progress: null, progressDetail: null });
    let probedId: string | null = null;
    const gate: { release: (() => void) | null } = { release: null };
    setCommitProbe(
      (doc) =>
        new Promise((resolve) => {
          probedId = doc.features[0]?.id ?? null;
          gate.release = () =>
            resolve({
              features: doc.features.map((feature) => ({ id: feature.id, status: 'ok' })),
            });
        }),
    );
    const freshCmd = {
      type: 'solid.fillet',
      version: 1,
      params: { radius: '3mm', edges: [topoEdgeRef('body_main', 'E{faceA | faceB}', blank)] },
      meta: { source: 'test' as const, label: 'Fillet' },
    };
    runAcceptedCommand(
      freshCmd,
      () => {
        useDocumentStore.getState().dispatch(freshCmd);
      },
      () => {
        throw new Error('should not cancel');
      },
    );
    expect(useKernelStore.getState().status).toBe('regenerating');
    expect(useKernelStore.getState().progressDetail).toBeNull();
    gate.release?.();
    await flush();
    expect(probedId).toBeTruthy();
    expect(useDocumentStore.getState().document.features[0].id).toBe(probedId);
  });

  it('restores ready status when a probe rejects', async () => {
    useKernelStore.setState({ status: 'ready', progress: null, progressDetail: null });
    setCommitProbe(async () => ({ features: [], error: 'Failed' }));
    const freshCmd = {
      type: 'solid.fillet',
      version: 1,
      params: { radius: '3mm', edges: [topoEdgeRef('body_main', 'E{faceA | faceB}', blank)] },
      meta: { source: 'test' as const, label: 'Fillet' },
    };
    runAcceptedCommand(freshCmd, () => {}, () => {});
    expect(useKernelStore.getState().status).toBe('regenerating');
    await flush();
    expect(useKernelStore.getState().status).toBe('ready');
  });
});

describe('dispatch watch', () => {
  beforeEach(() => {
    clearFailedEditWatches();
    useDocumentStore.getState().reset(createNewDocument('Part'));
  });

  it('remembers a solid feature so a later rebuild can undo it', () => {
    useDocumentStore.getState().dispatch(filletCmd);
    const undoCount = useDocumentStore.getState().undoStack.length;
    const id = useDocumentStore.getState().document.features[0].id;
    expect(watchForUndoCount(undoCount)?.ids).toEqual([id]);
  });

  it('does not watch a sketch', () => {
    const sketch = createNewDocument('Part');
    sketch.features = [
      {
        id: 'sk',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch 1',
        suppressed: false,
        params: { entities: {} },
        refs: {},
      },
    ];
    useDocumentStore.getState().reset(sketch);
    clearFailedEditWatches();
    useDocumentStore.getState().dispatch({
      type: 'feature.update',
      version: 1,
      params: { id: 'sk', params: { entities: { a: 1 } } },
      meta: { source: 'test', label: 'Sketch' },
    });
    expect(watchForUndoCount(useDocumentStore.getState().undoStack.length)).toBeNull();
  });
});

describe('worker preview preemption and commit-probe cancellation', () => {
  const origWorker = (globalThis as { Worker?: unknown }).Worker;

  afterEach(() => {
    delete (globalThis as { Worker?: unknown }).Worker;
    useKernelStore.setState({ commitProbing: false, previewBusy: false });
    useKernelStore.getState().cancelRegen();
    if (origWorker !== undefined) {
      (globalThis as { Worker?: unknown }).Worker = origWorker;
    }
    setCommitProbe(null);
  });

  it('cancelling during commitProbing terminates the hung probe without undoing prior features or locking up subsequent commits', async () => {
    // Dispatch one already-committed feature so canUndo is true before probing the next edit.
    useDocumentStore.getState().reset(createNewDocument('Part'));
    useDocumentStore.getState().dispatch(filletCmd);
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
    expect(useDocumentStore.getState().canUndo).toBe(true);

    const instances: Array<{
      terminated: boolean;
      posted: unknown[];
      onmessage: ((e: { data: unknown }) => void) | null;
    }> = [];
    class MockWorker {
      terminated = false;
      posted: unknown[] = [];
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror: ((err: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      constructor() {
        instances.push(this);
        queueMicrotask(() => {
          if (!this.terminated) this.onmessage?.({ data: { type: 'WORKER_READY' } });
        });
      }
      postMessage(msg: unknown) {
        this.posted.push(msg);
      }
      terminate() {
        this.terminated = true;
      }
    }
    (globalThis as { Worker?: unknown }).Worker = MockWorker;
    useKernelStore.setState({ status: 'ready', commitError: null, errorMessage: null });

    const secondCmd = {
      type: 'solid.fillet',
      version: 1,
      params: { radius: '20mm', edges: [topoEdgeRef('body_main', 'E{faceA | faceB}', blank)] },
      meta: { source: 'test' as const, label: 'Fillet 2' },
    };

    let firstApplied = false;
    let firstCancelled = false;
    runAcceptedCommand(
      secondCmd,
      () => {
        firstApplied = true;
      },
      () => {
        firstCancelled = true;
      },
    );
    await flush();
    expect(useKernelStore.getState().commitProbing).toBe(true);
    expect(instances).toHaveLength(1);

    // User clicks Stop while commitProbing is stuck in the worker:
    useKernelStore.getState().cancelRegen();
    await flush();

    // Must NOT undo the earlier committed feature, must NOT fire failCommit banner, and must unlock commitGate!
    expect(instances[0]!.terminated).toBe(true);
    expect(firstApplied).toBe(false);
    expect(firstCancelled).toBe(false);
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
    expect(useKernelStore.getState().commitProbing).toBe(false);
    expect(useKernelStore.getState().status).toBe('ready');

    // Subsequent commit must NOT be blocked by a stuck `busy = true` flag!
    setCommitProbe(async (doc) => ({
      features: doc.features.map((f) => ({ id: f.id, status: 'ok' })),
    }));
    let secondApplied = false;
    runAcceptedCommand(
      secondCmd,
      () => {
        secondApplied = true;
        useDocumentStore.getState().dispatch(secondCmd);
      },
      () => {
        throw new Error('subsequent commit should not fail');
      },
    );
    await flush();
    expect(secondApplied).toBe(true);
    expect(useDocumentStore.getState().document.features).toHaveLength(2);
  });

  it('coalesces normal warm Forge previews without kill-looping cold boots, and preempts genuinely stuck previews', async () => {
    const instances: Array<{
      terminated: boolean;
      posted: Array<{ type?: string; generation?: number; preview?: boolean }>;
      onmessage: ((e: { data: unknown }) => void) | null;
    }> = [];
    class MockWorker {
      terminated = false;
      posted: Array<{ type?: string; generation?: number; preview?: boolean }> = [];
      onmessage: ((e: { data: unknown }) => void) | null = null;
      onerror: ((err: ErrorEvent) => void) | null = null;
      onmessageerror: (() => void) | null = null;
      constructor() {
        instances.push(this);
        queueMicrotask(() => {
          if (!this.terminated) this.onmessage?.({ data: { type: 'WORKER_READY' } });
        });
      }
      postMessage(msg: { type?: string; generation?: number; preview?: boolean }) {
        this.posted.push(msg);
      }
      terminate() {
        this.terminated = true;
      }
    }
    (globalThis as { Worker?: unknown }).Worker = MockWorker;
    useKernelStore.setState({ status: 'ready', computeBackend: 'local' });

    const nowSpy = { offset: 0 };
    const origNow = performance.now.bind(performance);
    performance.now = () => origNow() + nowSpy.offset;
    try {
      const doc1 = createNewDocument('Preview1');
      const doc2 = createNewDocument('Preview2');
      const doc3 = createNewDocument('Preview3');

      // 1. Cold-boot guard: while WASM has not completed its first call yet, dragging at 300ms
      //    or even 2000ms must NOT kill-loop the booting worker — it coalesces instead.
      useKernelStore.getState().regeneratePreview(doc1);
      await flush();
      expect(instances).toHaveLength(1);
      expect(instances[0]!.terminated).toBe(false);

      nowSpy.offset += 2000;
      useKernelStore.getState().regeneratePreview(doc2);
      await flush();
      expect(instances[0]!.terminated).toBe(false);
      expect(instances).toHaveLength(1);

      // Complete the first preview (and its coalesced doc2) so worker 0 is now WASM-warm:
      const firstPreviewMsg = instances[0]!.posted.find((m) => m.type === 'REGEN_DOCUMENT' && m.preview === true);
      instances[0]!.onmessage?.({
        data: {
          type: 'REGEN_RESULT',
          preview: true,
          generation: firstPreviewMsg!.generation,
          solids: [],
          features: [],
          solveTimeMs: 40,
        },
      });
      await flush();
      const secondPreviewMsg = instances[0]!.posted
        .filter((m) => m.type === 'REGEN_DOCUMENT' && m.preview === true)
        .at(-1);
      instances[0]!.onmessage?.({
        data: {
          type: 'REGEN_RESULT',
          preview: true,
          generation: secondPreviewMsg!.generation,
          solids: [],
          features: [],
          solveTimeMs: 228,
          usedForge: true,
        },
      });
      await flush();

      // 2. Warm normal Forge frame (300ms < 1800ms): must NOT kill the warm worker.
      useKernelStore.getState().regeneratePreview(doc1);
      await flush();
      nowSpy.offset += 300;
      useKernelStore.getState().regeneratePreview(doc2);
      await flush();
      expect(instances[0]!.terminated).toBe(false);
      expect(instances).toHaveLength(1);

      // 3. Warm genuinely stuck preview (>1800ms): terminates Worker 0 and silently recycles Worker 1.
      nowSpy.offset += 1600;
      useKernelStore.getState().regeneratePreview(doc3);
      await flush();
      expect(instances[0]!.terminated).toBe(true);
      expect(instances).toHaveLength(2);
      expect(useKernelStore.getState().status).toBe('ready');
      expect(instances[1]!.posted.some((m) => m.type === 'REGEN_DOCUMENT' && m.preview === true)).toBe(true);

      // 4. Warm Worker 1, then verify clearPreview preempts a slow (>600ms) preview:
      const w1First = instances[1]!.posted.find((m) => m.type === 'REGEN_DOCUMENT' && m.preview === true);
      instances[1]!.onmessage?.({
        data: {
          type: 'REGEN_RESULT',
          preview: true,
          generation: w1First!.generation,
          solids: [],
          features: [],
          solveTimeMs: 120,
        },
      });
      await flush();
      useKernelStore.getState().regeneratePreview(doc1);
      await flush();
      nowSpy.offset += 700;
      useKernelStore.getState().clearPreview();
      expect(instances[1]!.terminated).toBe(true);
      expect(useKernelStore.getState().previewBusy).toBe(false);
    } finally {
      performance.now = origNow;
    }
  });
});
