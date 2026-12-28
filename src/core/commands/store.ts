/**
 * Reactive Document Store with Immer Patches for Undo / Redo
 */
import { create } from 'zustand';
import { produceWithPatches, applyPatches, Patch, enablePatches, enableMapSet } from 'immer';
import { DocumentModel, createNewDocument } from '../document/types';
import { applyResolvedSketches } from '../document/resolvedSketches';
import { withFeatureVisible } from '../document/edit';
import { Command, Transaction, globalCommandRegistry } from './registry';
import type { JournalEntry, JournalStorage } from './journal';
import { armFailedEditWatch, clearFailedEditWatches, kernelTouchedIds, noteUserEdit } from '../../kernel/failedEdit';

let activeJournal: JournalStorage | null = null;

export interface DocumentPersistOptions {
  /** Skip queueing if the document has not been edited in this session (e.g. derived sketch solve cache). */
  onlyIfDirty?: boolean;
  /** Only persist undo/redo history metadata without marking the model dirty or bumping cloud sync. */
  historyOnly?: boolean;
}

/**
 * The design library installs this. Every document change reaches storage through it.
 * Injected rather than imported so the store stays below the library in the graph.
 */
let persistDocument: ((doc: DocumentModel, opts?: DocumentPersistOptions) => void) | null = null;

export function setDocumentPersister(
  persist: ((doc: DocumentModel, opts?: DocumentPersistOptions) => void) | null,
): void {
  persistDocument = persist;
}

function persistSnapshot(doc: DocumentModel, opts?: DocumentPersistOptions): void {
  persistDocument?.(doc, opts);
}

export function setDocumentJournal(journal: JournalStorage | null): void {
  activeJournal = journal;
}

export function getDocumentJournal(): JournalStorage | null {
  return activeJournal;
}

// Initialize Immer plugins
enablePatches();
enableMapSet();

/** The clock lives here, once, so a command replay does not depend on when the handler ran. */
function stampModified(current: DocumentModel, updated: DocumentModel): DocumentModel {
  if (updated === current) return updated;
  return {
    ...updated,
    metadata: { ...updated.metadata, modified: new Date().toISOString() },
  };
}

/**
 * Applies a shallow/structural diff from `target` onto an Immer `draft` of `current`
 * so `produceWithPatches` emits minimal per-feature/per-key patches instead of
 * `{ op: 'replace', path: [], value: ENTIRE_DOCUMENT }` (which previously stored two
 * full copies of multi-megabyte sketches on every single undo step).
 */
function applyDocDiffToDraft(
  draft: DocumentModel,
  current: DocumentModel,
  target: DocumentModel,
): void {
  if (target === current) return;

  // Diff `features` array minimally (append / pop / splice / per-index replace)
  if (current.features !== target.features) {
    const prevF = current.features;
    const nextF = target.features;
    let commonPrefix = 0;
    const minLen = Math.min(prevF.length, nextF.length);
    while (commonPrefix < minLen && prevF[commonPrefix] === nextF[commonPrefix]) {
      commonPrefix += 1;
    }
    if (prevF.length === nextF.length) {
      for (let i = commonPrefix; i < nextF.length; i += 1) {
        if (prevF[i] !== nextF[i]) draft.features[i] = nextF[i];
      }
    } else if (commonPrefix === prevF.length && nextF.length > prevF.length) {
      // Pure append (the common case for adding sketches/features)
      for (let i = prevF.length; i < nextF.length; i += 1) {
        draft.features.push(nextF[i]);
      }
    } else if (commonPrefix === nextF.length && prevF.length > nextF.length) {
      // Pure tail pop
      draft.features.splice(nextF.length, prevF.length - nextF.length);
    } else {
      // General splice between commonPrefix and commonSuffix
      let prevEnd = prevF.length;
      let nextEnd = nextF.length;
      while (prevEnd > commonPrefix && nextEnd > commonPrefix && prevF[prevEnd - 1] === nextF[nextEnd - 1]) {
        prevEnd -= 1;
        nextEnd -= 1;
      }
      draft.features.splice(commonPrefix, prevEnd - commonPrefix, ...nextF.slice(commonPrefix, nextEnd));
    }
  }

  // Diff record-typed top-level maps by key
  const diffRecord = <T>(
    prevRec: Record<string, T> | undefined,
    nextRec: Record<string, T> | undefined,
    draftRec: Record<string, T> | undefined,
    assignTop: (v: Record<string, T> | undefined) => void,
    preserveOrder = false,
  ) => {
    if (prevRec === nextRec) return;
    if (!prevRec || !nextRec || !draftRec) {
      assignTop(nextRec);
      return;
    }
    if (preserveOrder) {
      const prevKeys = Object.keys(prevRec);
      const nextKeys = Object.keys(nextRec);
      const orderChanged =
        prevKeys.length === nextKeys.length &&
        prevKeys.some((key, index) => nextKeys[index] !== key);
      if (orderChanged) {
        assignTop(nextRec);
        return;
      }
    }
    for (const key of Object.keys(prevRec)) {
      if (!(key in nextRec)) delete draftRec[key];
    }
    for (const key of Object.keys(nextRec)) {
      if (prevRec[key] !== nextRec[key]) draftRec[key] = nextRec[key];
    }
  };

  diffRecord(current.bodies, target.bodies, draft.bodies, (v) => {
    draft.bodies = v ?? {};
  });
  diffRecord(
    current.parameters,
    target.parameters,
    draft.parameters,
    (v) => {
      draft.parameters = v ?? {};
    },
    true,
  );
  diffRecord(current.metadata as unknown as Record<string, unknown>, target.metadata as unknown as Record<string, unknown>, draft.metadata as unknown as Record<string, unknown>, (v) => {
    if (v) draft.metadata = v as unknown as DocumentModel['metadata'];
  });

  // Diff any remaining top-level keys (e.g. rollbackIndex, units, printProfiles, etc.)
  const handled = new Set(['features', 'bodies', 'parameters', 'metadata']);
  const prevAny = current as unknown as Record<string, unknown>;
  const nextAny = target as unknown as Record<string, unknown>;
  const draftAny = draft as unknown as Record<string, unknown>;
  for (const key of Object.keys(prevAny)) {
    if (handled.has(key)) continue;
    if (!(key in nextAny)) delete draftAny[key];
  }
  for (const key of Object.keys(nextAny)) {
    if (handled.has(key)) continue;
    if (prevAny[key] !== nextAny[key]) draftAny[key] = nextAny[key];
  }
}

export interface UndoRedoStep {
  label: string;
  patches: Patch[];
  inversePatches: Patch[];
  journalEntry?: JournalEntry;
}

const MAX_PERSISTED_HISTORY_STEPS = 100;

export interface PersistedDocumentHistory {
  version: 1;
  documentId: string;
  modified: string;
  undoStack: UndoRedoStep[];
  redoStack: UndoRedoStep[];
}

export function serializeDocumentHistory(
  doc: DocumentModel,
  undoStack: UndoRedoStep[],
  redoStack: UndoRedoStep[],
): string {
  const maxUndo = Math.max(0, MAX_PERSISTED_HISTORY_STEPS - Math.min(redoStack.length, MAX_PERSISTED_HISTORY_STEPS));
  const payload: PersistedDocumentHistory = {
    version: 1,
    documentId: doc.id,
    modified: doc.metadata.modified,
    undoStack: undoStack.slice(-maxUndo),
    redoStack: redoStack.slice(0, MAX_PERSISTED_HISTORY_STEPS),
  };
  return JSON.stringify(payload);
}

function isUndoStepLike(value: unknown): value is UndoRedoStep {
  if (!value || typeof value !== 'object') return false;
  const step = value as Record<string, unknown>;
  return (
    typeof step.label === 'string' &&
    Array.isArray(step.patches) &&
    Array.isArray(step.inversePatches)
  );
}

export function parseDocumentHistory(
  raw: string,
  doc: DocumentModel,
): { undoStack: UndoRedoStep[]; redoStack: UndoRedoStep[] } | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedDocumentHistory>;
    if (
      !parsed ||
      parsed.version !== 1 ||
      parsed.documentId !== doc.id ||
      parsed.modified !== doc.metadata.modified ||
      !Array.isArray(parsed.undoStack) ||
      !Array.isArray(parsed.redoStack)
    ) {
      return null;
    }
    const undoStack = parsed.undoStack.filter(isUndoStepLike);
    const redoStack = parsed.redoStack.filter(isUndoStepLike);
    if (undoStack.length !== parsed.undoStack.length || redoStack.length !== parsed.redoStack.length) {
      return null;
    }
    return { undoStack, redoStack };
  } catch {
    return null;
  }
}

export type DocumentStoreAction = 'dispatch' | 'undo' | 'redo' | 'reset';

export interface DocumentState {
  document: DocumentModel;
  lastAction: DocumentStoreAction;
  /** Incremented on every `reset()` so document opens/reloads always trigger a fresh kernel regen and view fit check. */
  resetNonce: number;
  canUndo: boolean;
  canRedo: boolean;
  undoStack: UndoRedoStep[];
  redoStack: UndoRedoStep[];
  
  // Actions
  dispatch: (cmd: Command, label?: string) => void;
  dispatchTransaction: (txn: Transaction) => void;
  dryRun: (cmdOrTxn: Command | Transaction) => { ok: true; doc: DocumentModel } | { ok: false; doc: DocumentModel; error: string };
  /** Slide the timeline playhead. This is navigation, not an undo step. */
  movePlayhead: (index: number | null) => void;
  /** Show or hide a feature in the view. This is not an undo step. */
  setFeatureVisible: (id: string, visible: boolean) => void;
  /** Show or hide several features in one change. This is not an undo step. */
  setFeaturesVisible: (ids: readonly string[], visible: boolean) => void;
  /** Show or hide a body in the view. This is not an undo step. */
  setBodyVisible: (id: string, visible: boolean) => void;
  /** Show or hide several bodies in one change. This is not an undo step. */
  setBodiesVisible: (ids: readonly string[], visible: boolean) => void;
  /** Show or hide an analysis layer in the view. This is not an undo step. */
  setAnalysisVisible: (id: string, visible: boolean) => void;
  undo: () => void;
  redo: () => void;
  /** Undo up to `count` steps in a single document update. */
  undoMany: (count: number) => void;
  /** Redo up to `count` steps in a single document update. */
  redoMany: (count: number) => void;
  /** Fold every undo step from `mark` onward into one step. Each command stayed one step until this. */
  collapseUndoSince: (mark: number, label: string) => number;
  /** Drop every undo step from `mark` onward and restore the document. */
  discardUndoSince: (mark: number) => void;
  /** Sync solved downstream sketch params computed during kernel rebuild without pushing an undo step. */
  syncResolvedSketches: (resolved: Record<string, Record<string, unknown>>) => DocumentModel | null;
  reset: (
    doc?: DocumentModel,
    history?: { undoStack: UndoRedoStep[]; redoStack: UndoRedoStep[] } | null,
  ) => void;
}

export const useDocumentStore = create<DocumentState>((set, get) => ({
  document: createNewDocument('Kerno Part'),
  lastAction: 'reset',
  resetNonce: 0,
  canUndo: false,
  canRedo: false,
  undoStack: [],
  redoStack: [],

  dispatch: (cmd: Command, label?: string) => {
    noteUserEdit();
    const currentDoc = get().document;
    const stepLabel = label || cmd.meta?.label || cmd.type;

    const updated = globalCommandRegistry.execute(currentDoc, cmd);
    const stamped = stampModified(currentDoc, updated);
    const [nextDoc, patches, inversePatches] = produceWithPatches(currentDoc, (draft) => {
      applyDocDiffToDraft(draft as DocumentModel, currentDoc, stamped);
    });

    const journalEntry: JournalEntry = {
      label: stepLabel,
      commands: [cmd],
      ...(cmd.meta?.source ? { source: cmd.meta.source } : {}),
      timestamp: nextDoc.metadata.modified,
    };

    set((state) => ({
      document: nextDoc,
      lastAction: 'dispatch',
      undoStack: [...state.undoStack, { label: stepLabel, patches, inversePatches, journalEntry }],
      redoStack: [],
      canUndo: true,
      canRedo: false,
    }));

    const touched = kernelTouchedIds(currentDoc, nextDoc);
    if (touched.length > 0) {
      armFailedEditWatch({ ids: touched, undoCount: get().undoStack.length });
    }

    persistSnapshot(nextDoc);
    if (activeJournal) {
      void activeJournal.append(journalEntry);
    }
  },

  dispatchTransaction: (txn: Transaction) => {
    noteUserEdit();
    const currentDoc = get().document;

    let cur = currentDoc;
    for (const cmd of txn.commands) {
      cur = globalCommandRegistry.execute(cur, cmd);
    }
    const stamped = stampModified(currentDoc, cur);
    const [nextDoc, patches, inversePatches] = produceWithPatches(currentDoc, (draft) => {
      applyDocDiffToDraft(draft as DocumentModel, currentDoc, stamped);
    });

    const source = txn.commands.find((c) => c.meta?.source)?.meta?.source;
    const journalEntry: JournalEntry = {
      label: txn.label,
      commands: txn.commands,
      ...(source ? { source } : {}),
      timestamp: nextDoc.metadata.modified,
    };

    set((state) => ({
      document: nextDoc,
      lastAction: 'dispatch',
      undoStack: [...state.undoStack, { label: txn.label, patches, inversePatches, journalEntry }],
      redoStack: [],
      canUndo: true,
      canRedo: false,
    }));

    const touched = kernelTouchedIds(currentDoc, nextDoc);
    if (touched.length > 0) {
      armFailedEditWatch({ ids: touched, undoCount: get().undoStack.length });
    }

    persistSnapshot(nextDoc);
    if (activeJournal) {
      void activeJournal.append(journalEntry);
    }
  },

  dryRun: (cmdOrTxn) => globalCommandRegistry.dryRun(get().document, cmdOrTxn),

  movePlayhead: (index) => {
    set((state) => {
      if (state.document.rollbackIndex === index) return state;
      const document = { ...state.document, rollbackIndex: index };
      persistSnapshot(document);
      return { document };
    });
  },

  setFeatureVisible: (id, visible) => {
    set((state) => {
      const document = withFeatureVisible(state.document, id, visible);
      if (document === state.document) return state;
      persistSnapshot(document);
      return { document };
    });
  },

  setFeaturesVisible: (ids, visible) => {
    set((state) => {
      let document = state.document;
      for (const id of ids) document = withFeatureVisible(document, id, visible);
      if (document === state.document) return state;
      persistSnapshot(document);
      return { document };
    });
  },

  setBodyVisible: (id, visible) => {
    set((state) => {
      const existing = state.document.bodies[id];
      if (existing && existing.visible === visible) return state;
      if (!existing && visible) return state;
      const body = existing ?? {
        id,
        name: id,
        color: '#ded8ce',
        visible,
        opacity: 1,
      };
      const document = {
        ...state.document,
        bodies: { ...state.document.bodies, [id]: { ...body, visible } },
      };
      persistSnapshot(document);
      return { document };
    });
  },

  setBodiesVisible: (ids, visible) => {
    set((state) => {
      let changed = false;
      const bodies = { ...state.document.bodies };
      for (const id of ids) {
        const existing = bodies[id];
        if (existing && existing.visible === visible) continue;
        if (!existing && visible) continue;
        changed = true;
        const body = existing ?? { id, name: id, color: '#ded8ce', visible, opacity: 1 };
        bodies[id] = { ...body, visible };
      }
      if (!changed) return state;
      const document = { ...state.document, bodies };
      persistSnapshot(document);
      return { document };
    });
  },

  setAnalysisVisible: (id, visible) => {
    set((state) => {
      const list = state.document.analyses ?? [];
      const index = list.findIndex((item) => item.id === id);
      if (index < 0 || list[index].visible === visible) return state;
      const next = list.slice();
      next[index] = { ...next[index], visible };
      const document = {
        ...state.document,
        analyses: next,
      };
      persistSnapshot(document);
      return { document };
    });
  },

  undo: () => {
    get().undoMany(1);
  },

  undoMany: (count: number) => {
    const { undoStack, redoStack, document } = get();
    const n = Math.min(Math.max(0, Math.floor(count)), undoStack.length);
    if (n === 0) return;

    const currentRollback = document.rollbackIndex;
    let restored = document;
    for (let i = 0; i < n; i += 1) {
      const step = undoStack[undoStack.length - 1 - i];
      restored = applyPatches(restored, step.inversePatches);
    }
    const nextRollback =
      currentRollback === null
        ? null
        : currentRollback >= restored.features.length
          ? null
          : currentRollback;
    const prevDoc =
      restored.rollbackIndex === nextRollback
        ? restored
        : { ...restored, rollbackIndex: nextRollback };
    const nextUndo = undoStack.slice(0, undoStack.length - n);
    const undoneSteps = undoStack.slice(undoStack.length - n);

    set({
      document: prevDoc,
      lastAction: 'undo',
      undoStack: nextUndo,
      redoStack: [...undoneSteps, ...redoStack],
      canUndo: nextUndo.length > 0,
      canRedo: true,
    });

    persistSnapshot(prevDoc);
    if (activeJournal && undoneSteps.some((s) => !!s.journalEntry)) {
      const entries = nextUndo.map((s) => s.journalEntry).filter((e): e is JournalEntry => !!e);
      void activeJournal.replaceAll(entries);
    }
  },

  redo: () => {
    get().redoMany(1);
  },

  redoMany: (count: number) => {
    const { undoStack, redoStack, document } = get();
    const n = Math.min(Math.max(0, Math.floor(count)), redoStack.length);
    if (n === 0) return;

    const currentRollback = document.rollbackIndex;
    let restored = document;
    const redoneSteps = redoStack.slice(0, n);
    for (const step of redoneSteps) {
      restored = applyPatches(restored, step.patches);
    }
    const nextRollback =
      currentRollback === null
        ? null
        : currentRollback >= restored.features.length
          ? null
          : currentRollback;
    const nextDoc =
      restored.rollbackIndex === nextRollback
        ? restored
        : { ...restored, rollbackIndex: nextRollback };

    set({
      document: nextDoc,
      lastAction: 'redo',
      undoStack: [...undoStack, ...redoneSteps],
      redoStack: redoStack.slice(n),
      canUndo: true,
      canRedo: redoStack.length > n,
    });

    persistSnapshot(nextDoc);
    if (activeJournal) {
      for (const step of redoneSteps) {
        if (step.journalEntry) void activeJournal.append(step.journalEntry);
      }
    }
  },

  collapseUndoSince: (mark, label) => {
    const { undoStack } = get();
    if (mark < 0 || mark > undoStack.length) return 0;
    const kept = undoStack.slice(0, mark);
    const steps = undoStack.slice(mark);
    if (steps.length === 0) return 0;
    const combined: UndoRedoStep = {
      label,
      patches: steps.flatMap((step) => step.patches),
      inversePatches: [...steps].reverse().flatMap((step) => step.inversePatches),
      journalEntry: {
        label,
        commands: steps.flatMap((step) => step.journalEntry?.commands ?? []),
        source: 'ai',
        timestamp: new Date().toISOString(),
      },
    };
    const next = [...kept, combined];
    set({ undoStack: next, canUndo: true });
    persistSnapshot(get().document, { historyOnly: true });
    if (activeJournal) {
      const entries = next.map((step) => step.journalEntry).filter((entry): entry is JournalEntry => !!entry);
      void activeJournal.replaceAll(entries);
    }
    return steps.length;
  },

  discardUndoSince: (mark) => {
    const { undoStack, document } = get();
    if (mark < 0 || mark >= undoStack.length) return;
    const steps = undoStack.slice(mark);
    let doc = document;
    for (let index = steps.length - 1; index >= 0; index -= 1) {
      doc = applyPatches(doc, steps[index].inversePatches);
    }
    const next = undoStack.slice(0, mark);
    set({
      document: doc,
      lastAction: 'undo',
      undoStack: next,
      redoStack: [],
      canUndo: next.length > 0,
      canRedo: false,
    });
    persistSnapshot(doc);
    if (activeJournal) {
      const entries = next.map((step) => step.journalEntry).filter((entry): entry is JournalEntry => !!entry);
      void activeJournal.replaceAll(entries);
    }
  },

  syncResolvedSketches: (resolved) => {
    const nextDoc = applyResolvedSketches(get().document, resolved);
    if (!nextDoc) return null;
    set({ document: nextDoc });
    persistSnapshot(nextDoc, { onlyIfDirty: true });
    return nextDoc;
  },

  reset: (doc?: DocumentModel, history?: { undoStack: UndoRedoStep[]; redoStack: UndoRedoStep[] } | null) => {
    clearFailedEditWatches();
    const nextDoc = doc || createNewDocument('Kerno Part');
    const undoStack = history?.undoStack ? [...history.undoStack] : [];
    const redoStack = history?.redoStack ? [...history.redoStack] : [];
    set((state) => ({
      document: nextDoc,
      lastAction: 'reset',
      resetNonce: state.resetNonce + 1,
      undoStack,
      redoStack,
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
    }));
  },
}));
