import { describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';

describe('document store undoMany / redoMany', () => {
  it('jumps back and forward multiple steps in a single update', () => {
    const store = useDocumentStore.getState();
    store.reset();

    for (let i = 1; i <= 5; i += 1) {
      useDocumentStore.getState().dispatch(
        {
          type: 'param.set',
          version: 1,
          params: { name: `p${i}`, expr: `${i * 10} mm`, unitKind: 'length' },
          meta: { source: 'ui', label: `Set p${i}` },
        },
        `Set p${i}`,
      );
    }

    expect(useDocumentStore.getState().undoStack.map((s) => s.label)).toEqual([
      'Set p1',
      'Set p2',
      'Set p3',
      'Set p4',
      'Set p5',
    ]);
    expect(Object.keys(useDocumentStore.getState().document.parameters)).toHaveLength(5);

    // Jump 3 steps back in one call
    useDocumentStore.getState().undoMany(3);
    expect(useDocumentStore.getState().undoStack.map((s) => s.label)).toEqual(['Set p1', 'Set p2']);
    expect(useDocumentStore.getState().redoStack.map((s) => s.label)).toEqual([
      'Set p3',
      'Set p4',
      'Set p5',
    ]);
    expect(
      Object.values(useDocumentStore.getState().document.parameters)
        .map((p) => p.name)
        .sort(),
    ).toEqual(['p1', 'p2']);

    // Jump 2 steps forward in one call
    useDocumentStore.getState().redoMany(2);
    expect(useDocumentStore.getState().undoStack.map((s) => s.label)).toEqual([
      'Set p1',
      'Set p2',
      'Set p3',
      'Set p4',
    ]);
    expect(useDocumentStore.getState().redoStack.map((s) => s.label)).toEqual(['Set p5']);
    expect(
      Object.values(useDocumentStore.getState().document.parameters)
        .map((p) => p.name)
        .sort(),
    ).toEqual(['p1', 'p2', 'p3', 'p4']);

    // Clamps cleanly beyond stack bounds
    useDocumentStore.getState().undoMany(99);
    expect(useDocumentStore.getState().undoStack).toHaveLength(0);
    expect(useDocumentStore.getState().redoStack).toHaveLength(5);
    expect(useDocumentStore.getState().canUndo).toBe(false);
    expect(useDocumentStore.getState().canRedo).toBe(true);
  });
});
