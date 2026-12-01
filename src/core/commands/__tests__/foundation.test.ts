import { beforeEach, describe, expect, it } from 'vitest';
import { gcadBridge } from '../bridge';
import { MemoryJournalStorage, recoverDocument, replayJournal } from '../journal';
import { globalObservationRegistry, globalQueryRegistry } from '../queries';
import {
  getDocumentJournal,
  parseDocumentHistory,
  serializeDocumentHistory,
  setDocumentJournal,
  setDocumentPersister,
  useDocumentStore,
} from '../store';
import { createNewDocument } from '../../document/types';
import '../coreCommands';
import '../../../sketch/commands';
import '../../../solid/extrude';
import '../../../solid/fillet';

function containsEmptyObjectSchema(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object') return false;
  if (Array.isArray(schema)) return schema.some(containsEmptyObjectSchema);
  const obj = schema as Record<string, unknown>;
  if (Object.keys(obj).length === 0) return true;
  return Object.entries(obj).some(([key, val]) => {
    if (key === 'properties' && obj.type === 'object') {
      return Object.values((val ?? {}) as Record<string, unknown>).some(containsEmptyObjectSchema);
    }
    return containsEmptyObjectSchema(val);
  });
}

describe('queries, observations, journal, and in-page bridge', () => {
  let journal: MemoryJournalStorage;

  beforeEach(() => {
    journal = new MemoryJournalStorage();
    setDocumentJournal(journal);
    useDocumentStore.getState().reset(createNewDocument('Foundation Test'));
  });

  it('exports valid schemas for all queries and observations without empty {} schemas', () => {
    const queries = globalQueryRegistry.exportSchemas();
    const observations = globalObservationRegistry.exportSchemas();

    expect(queries.map((q) => q.name).sort()).toEqual([
      'measure.inspect',
      'model.features',
      'model.names',
      'model.summary',
      'param.list',
      'sketch.list',
    ]);
    expect(observations.map((o) => o.name)).toEqual(['regen.diagnostics']);

    for (const entry of [...queries, ...observations]) {
      expect(containsEmptyObjectSchema(entry.parameters), entry.name).toBe(false);
    }
  });

  it('journals committed commands and sketch.reveal, but never movePlayhead, visibility, dryRun, queries, or observations', () => {
    const store = useDocumentStore.getState();

    store.dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_1', plane: 'xy' },
      meta: { source: 'ui', label: 'Create Sketch' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', plane: 'xy', start: [0, 0], length: '10 mm', angle: '0 deg' },
      meta: { source: 'ui', label: 'Add Line' },
    });

    // Non-journaled view/navigation actions
    store.movePlayhead(0);
    store.movePlayhead(null);
    store.setFeatureVisible('sk_1', false);

    // sketch.reveal IS journaled and undoable
    store.dispatch({
      type: 'sketch.reveal',
      version: 1,
      params: { id: 'sk_1' },
      meta: { source: 'ui', label: 'Reveal Sketch' },
    });

    // dryRun, queries, and observations do not journal or push undo
    const undoCountBefore = useDocumentStore.getState().undoStack.length;
    const dry = store.dryRun({
      type: 'param.set',
      version: 1,
      params: { name: 'W', expr: '25 mm', unitKind: 'length' },
    });
    expect(dry.ok).toBe(true);
    expect(gcadBridge.callQuery<{ features: unknown[] }>('model.features').features).toHaveLength(1);
    expect(gcadBridge.callObservation<{ status: string }>('regen.diagnostics').status).toBeDefined();
    expect(useDocumentStore.getState().undoStack.length).toBe(undoCountBefore);

    const entries = journal.readAll();
    expect(entries).toHaveLength(3);
    expect(entries.map((e) => e.commands[0].type)).toEqual(['sketch.create', 'sketch.addLine', 'sketch.reveal']);
    expect(entries[0].source).toBe('ui');

    // Replay builds the same features without movePlayhead/visibility side effects
    const replayed = replayJournal(entries, undefined, { rollbackIndex: 0 });
    expect(replayed.features).toHaveLength(1);
    expect(replayed.features[0].visible).toBeUndefined();
    expect(replayed.rollbackIndex).toBe(0);
    expect(getDocumentJournal()).toBe(journal);
  });

  it('recovers from a saved document plus post-save journal entries', () => {
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'param.set',
      version: 1,
      params: { name: 'A', expr: '10 mm', unitKind: 'length' },
      meta: { source: 'ui', label: 'Set A' },
    });
    const saved = structuredClone(useDocumentStore.getState().document);
    saved.rollbackIndex = 0;
    journal.clear();

    store.dispatch({
      type: 'param.set',
      version: 1,
      params: { name: 'B', expr: '20 mm', unitKind: 'length' },
      meta: { source: 'ui', label: 'Set B' },
    });

    const recovered = recoverDocument(saved, journal.readAll());
    expect(Object.values(recovered.parameters).map((p) => p.name).sort()).toEqual(['A', 'B']);
    expect(recovered.rollbackIndex).toBe(0);
  });

  it('in-page bridge runs AI transactions as a single undo step and supports dryRun', () => {
    expect(gcadBridge.listTools().length).toBeGreaterThanOrEqual(11);
    expect(gcadBridge.listQueries()).toHaveLength(6);
    expect(gcadBridge.listObservations()).toHaveLength(1);

    const dryRes = gcadBridge.callCommand({
      type: 'param.set',
      params: { name: 'Dry', expr: '5 mm', unitKind: 'length' },
      dryRun: true,
    });
    expect(dryRes.ok).toBe(true);
    expect(Object.keys(useDocumentStore.getState().document.parameters)).toHaveLength(0);
    expect(useDocumentStore.getState().undoStack).toHaveLength(0);

    const txnRes = gcadBridge.callCommand({
      label: 'AI Sketch',
      commands: [
        { type: 'sketch.create', params: { id: 'sk_ai', plane: 'xy' } },
        { type: 'sketch.addLine', params: { sketch: 'sk_ai', plane: 'xy', start: [0, 0], length: '15 mm', angle: '0 deg' } },
      ],
    });
    expect(txnRes.ok).toBe(true);
    expect(useDocumentStore.getState().undoStack).toHaveLength(1);
    expect(journal.readAll().at(-1)?.source).toBe('ai');

    const listed = gcadBridge.callQuery<{ features: Array<{ id: string }> }>('model.features');
    expect(listed.features.map((f) => f.id)).toEqual(['sk_ai']);

    // Single undo removes the entire AI transaction
    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
  });

  it('rewinds the journal on undo and restores it on redo', () => {
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'param.set',
      version: 1,
      params: { name: 'P1', expr: '10 mm', unitKind: 'length' },
      meta: { source: 'ui', label: 'P1' },
    });
    store.dispatch({
      type: 'param.set',
      version: 1,
      params: { name: 'P2', expr: '20 mm', unitKind: 'length' },
      meta: { source: 'ui', label: 'P2' },
    });
    expect(journal.readAll()).toHaveLength(2);

    store.undo();
    expect(journal.readAll()).toHaveLength(1);
    const recoveredAfterUndo = recoverDocument(null, journal.readAll());
    expect(Object.values(recoveredAfterUndo.parameters).map((p) => p.name)).toEqual(['P1']);

    store.redo();
    expect(journal.readAll()).toHaveLength(2);
    const recoveredAfterRedo = recoverDocument(null, journal.readAll());
    expect(Object.values(recoveredAfterRedo.parameters).map((p) => p.name).sort()).toEqual(['P1', 'P2']);
  });

  it('updates an existing variable by name and validates names, expressions, and cycles', () => {
    const first = gcadBridge.callCommand({
      type: 'param.set',
      params: { name: 'width', expr: '40 mm', unitKind: 'length' },
    });
    expect(first.ok).toBe(true);
    const paramsAfterCreate = Object.values(useDocumentStore.getState().document.parameters);
    expect(paramsAfterCreate).toHaveLength(1);
    const widthId = paramsAfterCreate[0]!.id;

    // Updating by name (case-insensitive) without id or unitKind reuses the same parameter
    const updated = gcadBridge.callCommand({
      type: 'param.set',
      params: { name: 'Width', expr: '55 mm' },
    });
    expect(updated.ok).toBe(true);
    const paramsAfterUpdate = Object.values(useDocumentStore.getState().document.parameters);
    expect(paramsAfterUpdate).toHaveLength(1);
    expect(paramsAfterUpdate[0]!.id).toBe(widthId);
    expect(paramsAfterUpdate[0]!.unitKind).toBe('length');
    expect(paramsAfterUpdate[0]!.expr).toEqual({ expr: '55 mm', unit: 'length' });

    // Dependent variable works
    const derived = gcadBridge.callCommand({
      type: 'param.set',
      params: { name: 'double_width', expr: 'Width * 2', unitKind: 'length' },
    });
    expect(derived.ok).toBe(true);

    // Circular reference is rejected
    const cycle = gcadBridge.callCommand({
      type: 'param.set',
      params: { name: 'Width', expr: 'double_width + 1 mm' },
    });
    expect(cycle.ok).toBe(false);

    // Reserved name, bad unit, and missing unitKind on new variable are rejected
    expect(gcadBridge.callCommand({ type: 'param.set', params: { name: 'pi', expr: '3 mm', unitKind: 'length' } }).ok).toBe(false);
    expect(gcadBridge.callCommand({ type: 'param.set', params: { name: 'angle', expr: '30 deg', unitKind: 'length' } }).ok).toBe(false);
    expect(gcadBridge.callCommand({ type: 'param.set', params: { name: 'depth', expr: '10 mm' } }).ok).toBe(false);
  });

  it('does not trigger persistence on reset, and round-trips undo/redo history cleanly', () => {
    const persisted: string[] = [];
    setDocumentPersister((doc, opts) => {
      if (!opts?.onlyIfDirty) persisted.push(doc.id);
    });
    try {
      const store = useDocumentStore.getState();
      const loaded = createNewDocument('LoadedPart');
      store.reset(loaded);
      expect(persisted).toHaveLength(0);

      store.dispatch({
        type: 'param.set',
        version: 1,
        params: { name: 'w', expr: '12 mm', unitKind: 'length' },
        meta: { source: 'ui', label: 'Set w' },
      });
      expect(persisted).toHaveLength(1);

      const snapshotDoc = useDocumentStore.getState().document;
      const serialized = serializeDocumentHistory(
        snapshotDoc,
        useDocumentStore.getState().undoStack,
        useDocumentStore.getState().redoStack,
      );
      const parsed = parseDocumentHistory(serialized, snapshotDoc);
      expect(parsed).not.toBeNull();
      expect(parsed!.undoStack).toHaveLength(1);

      // Simulate reopening / page refresh with restored history
      useDocumentStore.getState().reset(createNewDocument('Other'));
      expect(useDocumentStore.getState().canUndo).toBe(false);
      useDocumentStore.getState().reset(snapshotDoc, parsed);
      expect(useDocumentStore.getState().canUndo).toBe(true);
      expect(persisted).toHaveLength(1);

      // Mismatched modified timestamp rejects stale history
      const stale = parseDocumentHistory(serialized, {
        ...snapshotDoc,
        metadata: { ...snapshotDoc.metadata, modified: '2099-01-01T00:00:00Z' },
      });
      expect(stale).toBeNull();
    } finally {
      setDocumentPersister(null);
    }
  });
});
