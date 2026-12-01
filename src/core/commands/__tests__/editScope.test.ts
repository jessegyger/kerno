import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../store';
import { runEditTool } from '../editScope';
import '../../../sketch/commands';

describe('edit scope', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    runEditTool('edit.cancel', {});
  });

  it('keeps each command as its own undo until a scope is committed', () => {
    const dispatch = (plane: 'xy' | 'xz') =>
      useDocumentStore.getState().dispatch({
        type: 'sketch.create',
        version: 1,
        params: { plane },
        meta: { source: 'ai' },
      });
    dispatch('xy');
    dispatch('xz');
    expect(useDocumentStore.getState().undoStack).toHaveLength(2);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
  });

  it('commits a multi-feature build as one undo step', () => {
    runEditTool('edit.begin', { label: 'box' });
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { plane: 'xy' },
      meta: { source: 'ai' },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { plane: 'xz' },
      meta: { source: 'ai' },
    });
    expect(runEditTool('edit.commit', {})?.output).toMatch(/one undo step/);
    expect(useDocumentStore.getState().undoStack).toHaveLength(1);
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
  });

  it('undoes the last step from the tool', () => {
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { plane: 'xy', name: 'Only' },
      meta: { source: 'test' },
    });
    expect(runEditTool('edit.undo', {})?.output).toMatch(/Undid 1/);
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
  });
});
