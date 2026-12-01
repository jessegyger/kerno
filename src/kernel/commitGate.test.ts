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
