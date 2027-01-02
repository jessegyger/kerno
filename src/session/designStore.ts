/**
 * The design library as the app sees it: which design is open, when it was last
 * written, and the drawer that lists the others.
 *
 * Auto-save is the rule. Every document change lands in `queueWrite`, which trails
 * the last change by a moment and then writes one design file. Ctrl+S only asks for
 * that write now. Nothing here waits for a user to press save.
 */
import { create } from 'zustand';
import {
  parseDocumentHistory,
  serializeDocumentHistory,
  setDocumentPersister,
  useDocumentStore,
  type DocumentPersistOptions,
  type UndoRedoStep,
} from '../core/commands/store';
import type { TessellatedSolid } from '../kernel/adapter';
import { parseGcad, serializeGcad } from '../core/document/format';
import {
  writeDocumentDisplayMesh,
} from '../core/io/displayMesh';
import {
  compressSidecarBytes,
  maybeDecompressSidecarBytes,
  readCheckpointPrefixKeys,
} from '../core/io/brepCheckpoint';
import { computePrefixKeys } from '../core/document/recipe';
import { mintId } from '../core/document/edit';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import {
  EMPTY_LIBRARY,
  LIBRARY_INDEX_VERSION,
  copyDesignCheckpoint,
  copyDesignDisplayMesh,
  copyDesignName,
  createFolderInIndex,
  deleteDesignDraft,
  deleteDesignFiles,
  deleteFolderInIndex,
  designById,
  looksUnnamed,
  moveDesignToFolderInIndex,
  moveFolderToParentInIndex,
  nextDesignName,
  readDesignCheckpoint,
  readDesignDisplayMesh,
  readDesignDraft,
  readDesignHistory,
  readDesignJson,
  readDesignThumbnail,
  readLibraryIndex,
  renameFolderInIndex,
  requestPersistentStorage,
  storageAvailable,
  updateDesign,
  validateDesignName,
  withDesign,
  withoutDesign,
  writeDesignCheckpoint,
  writeDesignDisplayMesh,
  writeDesignDraft,
  writeDesignHistory,
  writeDesignJson,
  writeDesignThumbnail,
  writeLibraryIndex,
  type DesignFolder,
  type DesignSummary,
  type LibraryIndex,
} from '../core/io/designLibrary';
import { closeAllTools } from './toolCoordinator';
import { useSelectionStore } from './selection';
import { useSketchStore } from '../sketch/store';
import {
  clearDocumentSnapshot,
  clearViewState,
  loadCameraFor,
  loadDocumentSnapshot,
  loadSketchFor,
  saveCameraFor,
  saveSketchFor,
  type PersistedCameraState,
  type PersistedSketchSession,
} from './viewPersistence';
import { captureThumbnail } from '../viewport/thumbnailCapture';
import { loadOpfsSnapshot } from '../core/commands/journal';
import { registerSidecarsPersistedHandler, useKernelStore } from '../kernel/client';
import { computeDocumentRecipeHash } from './meshCache';
import { loadDisplayPicture } from './displayPicture';
import { registerCloudHostBridge, useCloudStore } from '../cloud/cloudStore';
import { usePluginStore } from '../plugins/registry';
import type { CloudPreferencesPayload } from '../cloud/plans';
import { localCopyDocumentJson } from '../cloud/localCopy';
import { toast } from '../ui/Toast';
import { isColorMode } from '../ui/theme';
import { readWorkspaceSyncSlice, sanitizeWorkspaceProfile, useToolbarStore } from '../ui/toolbarStore';
import { useAppearanceStore } from '../ui/appearanceSession';
import { usePrintProfileStore } from './printProfileStore';
import { useThemeStore } from '../ui/themeStore';
import { useSettingsStore } from '../ui/settingsStore';
import { applyAiCloudPreferences, readAiSyncSlice } from '../ui/ai/aiStore';

export type SaveStatus = 'clean' | 'pending' | 'saved' | 'error';
export type DesignView = 'grid' | 'list';

const DRAWER_VIEW_KEY = 'gcad:designView:v1';
const DRAWER_WIDTH_KEY = 'gcad:designWidth:v1';
const DEFAULT_DRAWER_WIDTH = 268;
const MIN_DRAWER_WIDTH = 180;
function maxDrawerWidth(): number {
  return typeof window !== 'undefined' ? Math.max(560, window.innerWidth - 120) : 1600;
}

/** Trailing write delay. Long enough to swallow a drag, short enough to feel instant. */
const WRITE_DELAY = 300;
/** A thumbnail waits for the picture to stop changing. */
const THUMBNAIL_DELAY = 1500;
/** How long "Saved" stays up before the bar goes quiet. */
const SAVED_HOLD = 1600;

interface DesignState {
  ready: boolean;
  index: LibraryIndex;
  activeId: string | null;
  /** Ordered list of open design tabs shown in the top-left tab strip and persisted across refreshes. */
  openTabIds: string[];
  /** Tabs with unsaved edits since their last explicit Save (shown with `*`). */
  dirtyTabIds: Record<string, true>;
  /** Non-null when closing a dirty tab and awaiting Save / Don't Save / Cancel confirmation. */
  closePromptId: string | null;
  status: SaveStatus;
  statusMessage: string | null;
  drawerOpen: boolean;
  /** The name of the design being opened; the old design is hidden behind a veil. */
  switching: string | null;
  /** Design ID currently being opened, so repeated clicks never restart an in-flight load. */
  switchingId: string | null;
  view: DesignView;
  drawerWidth: number;
  /** Bumped when a thumbnail is written, so an open drawer reloads the picture. */
  thumbTick: number;
  /** The first save on an unnamed design asks for a name first. */
  namePrompt: boolean;

  init: () => Promise<void>;
  toggleDrawer: (open?: boolean) => void;
  setView: (view: DesignView) => void;
  setDrawerWidth: (width: number) => void;
  newDesign: (preferredName?: string, options?: { ephemeral?: boolean }) => Promise<void>;
  openDesign: (id: string, opts?: { force?: boolean; preserveFile?: boolean }) => Promise<void>;
  /** Close a tab: immediate if clean, or opens the Save / Don't Save / Cancel modal if dirty. */
  requestCloseTab: (id: string) => Promise<void>;
  cancelCloseTab: () => void;
  /** Save (with optional name if unnamed) and close the prompted tab. Returns validation error or null. */
  confirmCloseTabSave: (id: string, name?: string) => Promise<string | null>;
  /** Discard unsaved edits and close the prompted tab. */
  confirmCloseTabDiscard: (id: string) => Promise<void>;
  /** Reorder open tabs (e.g. via drag-and-drop) and persist the new order. */
  reorderTabs: (fromId: string, toId: string) => void;
  deleteDesign: (id: string) => Promise<void>;
  /** Copies a design as `Name (copy)` (or `nameOverride`) and leaves the open one alone. */
  duplicateDesign: (id: string, nameOverride?: string) => Promise<void>;
  /** A `.gcad` file opened from disk becomes a new design with a fresh document id. */
  importDocument: (json: string, fallbackName?: string) => Promise<void>;
  /** Returns an error to show under the field, or null when the rename landed. */
  renameActive: (name: string) => string | null;
  /** Rename any local design (active, open tab, or closed) and persist/sync it. */
  renameDesign: (id: string, name: string) => Promise<string | null>;
  isNamed: (id?: string | null) => boolean;
  openNamePrompt: () => void;
  closeNamePrompt: () => void;
  /** Renames, then saves. Returns an error to show in the prompt, or null. */
  saveNamePrompt: (name: string) => string | null;
  /** Explicit save (Ctrl+S): writes committed local `.gcad`, clears `*` & draft, and syncs to cloud if enabled. */
  forceSave: (targetId?: string) => Promise<void>;
  /** Currently open folder in the Designs drawer (`null` = root). */
  activeFolderId: string | null;
  /** Cloud-synced folder assignments for designs (including cloud-only designs not yet local). */
  cloudFolderAssignments: Record<string, string>;
  setActiveFolder: (folderId: string | null) => void;
  createFolder: (name?: string, parentId?: string | null) => Promise<DesignFolder>;
  renameFolder: (folderId: string, name: string) => Promise<void>;
  deleteFolder: (folderId: string) => Promise<void>;
  moveDesignToFolder: (designId: string, folderId: string | null) => Promise<void>;
  moveFolderToParent: (folderId: string, parentId: string | null) => Promise<void>;
  /** Add an imported design document directly into the library (optionally inside a folder). */
  importDesignToLibrary: (
    doc: DocumentModel,
    folderId?: string | null,
    thumbnailBytes?: Uint8Array | null,
  ) => Promise<{ summary: DesignSummary; skippedDuplicate: boolean }>;
  /** Remove exact content-duplicate local designs (keeping the original / cloud-synced copy). */
  deduplicateLocalDesigns: () => Promise<number>;
}

export const useDesignStore = create<DesignState>((set, get) => ({
  ready: false,
  index: { ...EMPTY_LIBRARY, designs: [] },
  activeId: null,
  activeFolderId: null,
  cloudFolderAssignments: {},
  openTabIds: [],
  dirtyTabIds: {},
  closePromptId: null,
  status: 'clean',
  statusMessage: null,
  drawerOpen: false,
  switching: null,
  switchingId: null,
  view: 'grid',
  drawerWidth: DEFAULT_DRAWER_WIDTH,
  thumbTick: 0,
  namePrompt: false,

  init: async () => {
    if (get().ready) return;
    registerDesignCloudBridge();
    set({ view: readViewPref(), drawerWidth: readWidthPref() });
    void requestPersistentStorage();

    let index = await readLibraryIndex();
    if (!index) index = await adoptLegacyDocument();
    if (!index) index = await createFirstDesign();
    if (index.designs.length === 0) index = await createFirstDesign();

    const wantFresh =
      typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('fresh');
    if (wantFresh) {
      try {
        window.sessionStorage.removeItem('kerno.fusionWalker.pendingAfterReload');
        const url = new URL(window.location.href);
        url.searchParams.delete('fresh');
        window.history.replaceState(null, '', url.toString());
      } catch {
        // ignore
      }
      const blank = createNewDocument('Untitled');
      const created: DesignSummary = {
        id: blank.id,
        name: blank.name,
        created: blank.metadata.created,
        modified: blank.metadata.modified,
        thumbnail: false,
      };
      index = {
        ...index,
        activeId: blank.id,
        designs: [created, ...index.designs],
        openTabIds: [...(index.openTabIds ?? []), blank.id],
      };
      await writeLibraryIndex(index).catch(() => {});
    }

    const opened = designById(index, index.activeId) ?? index.designs[0];
    if (!opened) {
      set({ status: 'error', statusMessage: 'The design library could not be read.' });
      return;
    }

    const designIds = new Set(index.designs.map((d) => d.id));
    const persistedTabs = (index.openTabIds ?? []).filter((tabId) => designIds.has(tabId));
    const openTabIds = persistedTabs.includes(opened.id)
      ? persistedTabs
      : [...persistedTabs, opened.id];

    const [draftJson, historyJson] = await Promise.all([
      readDesignDraft(opened.id).catch(() => null),
      readDesignHistory(opened.id).catch(() => null),
    ]);
    const parsedDraft = draftJson ? safeParse(draftJson) : null;
    const json = parsedDraft ? null : await readDesignJson(opened.id).catch(() => null);
    const parsedSaved = json ? safeParse(json) : null;
    const parsed = parsedDraft ?? parsedSaved;
    const doc = parsed ?? createNewDocument(opened.name);
    const restoredHistory =
      parsed && historyJson ? parseDocumentHistory(historyJson, doc) : null;
    const loadError =
      json && !parsed ? `${opened.name} could not be read, so a blank part is open.` : null;

    // Check other open tabs for un-committed local crash-recovery drafts so their `*` restores immediately.
    const dirtyTabIds: Record<string, true> = {};
    if (parsedDraft) {
      dirtyTabIds[opened.id] = true;
      dirtyContentIds.add(opened.id);
    }
    await Promise.all(
      openTabIds
        .filter((tabId) => tabId !== opened.id)
        .map(async (tabId) => {
          const otherDraft = await readDesignDraft(tabId).catch(() => null);
          if (otherDraft) {
            dirtyTabIds[tabId] = true;
            dirtyContentIds.add(tabId);
          }
        }),
    );

    // Preserve any cloud-synced folders & assignments that arrived via applyCloudPreferences while OPFS was loading.
    const arrivedFolders = get().index.folders;
    const arrivedAssignments = get().cloudFolderAssignments;
    const mergedFolders =
      arrivedFolders && arrivedFolders.length > 0 ? arrivedFolders : index.folders;
    const mergedFolderIds = new Set((mergedFolders ?? []).map((f) => f.id));
    const mergedDesigns =
      arrivedFolders && arrivedFolders.length > 0
        ? index.designs.map((d) => {
            const assigned = arrivedAssignments[d.id];
            if (assigned && mergedFolderIds.has(assigned)) return { ...d, folderId: assigned };
            return d;
          })
        : index.designs;
    const nextIndex: LibraryIndex = {
      ...index,
      ...(mergedFolders && mergedFolders.length > 0 ? { folders: mergedFolders } : {}),
      designs: mergedDesigns,
      activeId: opened.id,
      openTabIds,
    };
    set({
      ready: true,
      index: nextIndex,
      activeId: opened.id,
      openTabIds,
      dirtyTabIds,
      status: loadError ? 'error' : 'clean',
      statusMessage: loadError,
    });

    const picture = await loadDisplayPicture(doc);
    useDocumentStore.getState().reset(doc, restoredHistory);
    if (picture) {
      useKernelStore
        .getState()
        .showDisplayPicture(picture.solids, picture.hash, picture.includesHidden);
    } else {
      useKernelStore.getState().clearForDocumentSwitch();
    }
    setDocumentPersister((changed, opts) => queueWrite(changed, opts));
    window.addEventListener('gcad:model-ready', () => {
      const state = useDesignStore.getState();
      if (!state.activeId || switching) return;
      const summary = designById(state.index, state.activeId);
      if (pendingThumbnailId === state.activeId || !summary?.thumbnail) {
        pendingThumbnailId = null;
        scheduleThumbnail(450);
      }
    });
    // Start cleanly in normal 3D model view at the saved camera rather than trapping in sketch-edit mode.
    saveSketchFor(opened.id, null);
    window.addEventListener('pagehide', flushOnHide);
    window.addEventListener('beforeunload', flushOnHide);
  },

  toggleDrawer: (open) => {
    const next = open ?? !get().drawerOpen;
    set({ drawerOpen: next });
  },

  setView: (view) => {
    set({ view });
    writePreference(DRAWER_VIEW_KEY, view);
    useCloudStore.getState().schedulePrefsSync();
  },

  setDrawerWidth: (width) => {
    const clamped = Math.round(Math.min(maxDrawerWidth(), Math.max(MIN_DRAWER_WIDTH, width)));
    if (clamped === get().drawerWidth) return;
    set({ drawerWidth: clamped });
    writePreference(DRAWER_WIDTH_KEY, String(clamped));
    useCloudStore.getState().schedulePrefsSync();
  },

  newDesign: async (preferredName, options) => {
    const prevId = get().activeId;
    const trimmed = preferredName?.trim();
    let name: string;
    if (trimmed) {
      const taken = new Set(get().index.designs.map((d) => d.name.trim().toLowerCase()));
      if (!taken.has(trimmed.toLowerCase())) {
        name = trimmed;
      } else {
        let suffix = 2;
        while (taken.has(`${trimmed} (${suffix})`.toLowerCase())) suffix += 1;
        name = `${trimmed} (${suffix})`;
      }
    } else {
      name = nextDesignName(get().index);
    }
    const isEphemeral = options?.ephemeral ?? !trimmed;
    set({ switching: name });
    try {
      captureSketchSession();
      captureActiveTabSession();
      if (prevId && (dirtyThumbIds.has(prevId) || pendingThumbnailId === prevId)) {
        await flushThumbnail();
      }
      leaveTransientState();
      await flush();
      const doc = createNewDocument(name);
      const activeFolderId = get().activeFolderId;
      const summary: DesignSummary = {
        ...summaryOf(doc, false, Boolean(trimmed) && !isEphemeral),
        ...(isEphemeral ? { ephemeral: true } : {}),
        ...(activeFolderId ? { folderId: activeFolderId } : {}),
      };
      const openTabIds = [...get().openTabIds.filter((tabId) => tabId !== doc.id), doc.id];
      const index: LibraryIndex = { ...withDesign(get().index, summary), activeId: doc.id, openTabIds };
      pending = null;
      pendingHistoryOnly = null;
      set({ index, activeId: doc.id, openTabIds, status: 'clean', statusMessage: null });
      await persistIndex(index);
      if (activeFolderId) useCloudStore.getState().schedulePrefsSync();
      await writeDesignJson(doc.id, serializeGcad(doc)).catch((error) => reportError(error));
      useKernelStore.getState().clearForDocumentSwitch();
      useDocumentStore.getState().reset(doc);
      clearViewState();
      window.dispatchEvent(new CustomEvent('gcad:reset-view'));
    } finally {
      set({ switching: null });
    }
  },

  openDesign: async (id, opts) => {
    if (get().switchingId !== null && !opts?.force) {
      return;
    }
    if (id === get().activeId && !opts?.force) {
      return;
    }
    const prevId = get().activeId;
    const source = designById(get().index, id);
    // A cloud refresh just wrote this file. Do not flush the open copy back over it.
    const replacingOpenFile = opts?.preserveFile === true && prevId === id;
    const cachedSession = !opts?.preserveFile ? tabSessions.get(id) ?? null : null;
    if (!cachedSession) {
      set({ switching: source?.name ?? 'design', switchingId: id });
    } else {
      set({ switchingId: id });
    }
    try {
      // Remember and photograph the design we are leaving before the sketch closes.
      if (!replacingOpenFile) {
        captureSketchSession();
        captureActiveTabSession();
        if (prevId && (dirtyThumbIds.has(prevId) || pendingThumbnailId === prevId)) {
          await flushThumbnail();
        }
      }
      leaveTransientState();
      if (replacingOpenFile) {
        pending = null;
        pendingHistoryOnly = null;
        tabSessions.delete(id);
        if (writeTimer !== null) {
          window.clearTimeout(writeTimer);
          writeTimer = null;
        }
      }
      await flush();

      let doc: DocumentModel | null = null;
      let restoredHistory: { undoStack: UndoRedoStep[]; redoStack: UndoRedoStep[] } | null = null;
      let cachedSolids: TessellatedSolid[] | null = null;
      let cachedHash: string | null = null;
      let hasDraft = Boolean(get().dirtyTabIds[id]);

      if (cachedSession) {
        doc = cachedSession.doc;
        restoredHistory = {
          undoStack: cachedSession.undoStack,
          redoStack: cachedSession.redoStack,
        };
        cachedSolids = cachedSession.solids;
        cachedHash = cachedSession.displayRecipeHash;
      } else {
        const [draftJson, historyJson] = await Promise.all([
          opts?.preserveFile ? Promise.resolve(null) : readDesignDraft(id).catch(() => null),
          readDesignHistory(id).catch(() => null),
        ]);
        const parsedDraft = draftJson ? safeParse(draftJson) : null;
        const json = parsedDraft ? null : await readDesignJson(id);
        const parsedSaved = json ? safeParse(json) : null;
        doc = parsedDraft ?? parsedSaved;
        if (parsedDraft) {
          hasDraft = true;
          dirtyContentIds.add(id);
        } else if (opts?.preserveFile) {
          hasDraft = false;
        }
        if (!doc) {
          set({ status: 'error', statusMessage: 'That design could not be opened.' });
          return;
        }
        restoredHistory = historyJson ? parseDocumentHistory(historyJson, doc) : null;
      }

      const picture =
        cachedSolids && cachedHash
          ? { solids: cachedSolids, hash: cachedHash, includesHidden: true }
          : await loadDisplayPicture(doc);

      pending = null;
      pendingHistoryOnly = null;
      const openTabIds = get().openTabIds.includes(id) ? get().openTabIds : [...get().openTabIds, id];
      const nextDirty = { ...get().dirtyTabIds };
      if (hasDraft) nextDirty[id] = true;
      else delete nextDirty[id];

      const index: LibraryIndex = { ...updateDesign(get().index, id, {}), activeId: id, openTabIds };
      set({ index, activeId: id, openTabIds, dirtyTabIds: nextDirty, status: 'clean', statusMessage: null });
      void persistIndex(index);
      useDocumentStore.getState().reset(doc, restoredHistory);
      if (picture) {
        useKernelStore
          .getState()
          .showDisplayPicture(picture.solids, picture.hash, picture.includesHidden);
      } else {
        useKernelStore.getState().clearForDocumentSwitch();
      }
      // Open cleanly in normal 3D model view on the saved camera instead of dropping inside a sketch.
      saveSketchFor(id, null);
      const savedCam = loadCameraFor(id);
      if (!replacingOpenFile || !savedCam) {
        applyDesignView(savedCam);
      }
    } finally {
      set({ switching: null, switchingId: null });
    }
  },

  requestCloseTab: async (id) => {
    if (get().dirtyTabIds[id]) {
      set({ closePromptId: id });
      return;
    }
    const summary = designById(get().index, id);
    if (summary?.ephemeral) {
      await deleteDesignFiles(id).catch(() => undefined);
      const nextIndex = withoutDesign(get().index, id);
      set({ index: nextIndex });
    }
    await closeTabNow(id);
  },

  cancelCloseTab: () => set({ closePromptId: null }),

  confirmCloseTabSave: async (id, name) => {
    const state = get();
    const summary = designById(state.index, id);
    if (name !== undefined && !summary?.named) {
      const trimmed = name.trim();
      const err = validateDesignName(state.index, trimmed, id);
      if (err) return err;
      if (state.activeId === id) {
        if (useDocumentStore.getState().document.name !== trimmed) {
          useDocumentStore.getState().dispatch({
            type: 'doc.rename',
            version: 1,
            params: { name: trimmed },
            meta: { source: 'ui', label: 'Rename Design' },
          });
        }
      } else {
        const sess = tabSessions.get(id);
        if (sess) {
          sess.doc = { ...sess.doc, name: trimmed, metadata: { ...sess.doc.metadata, modified: new Date().toISOString() } };
        }
      }
      const nextIndex = updateDesign(get().index, id, { name: trimmed, named: true });
      set({ index: nextIndex });
    }
    set({ closePromptId: null });
    await get().forceSave(id);
    await closeTabNow(id);
    return null;
  },

  confirmCloseTabDiscard: async (id) => {
    const state = get();
    const summary = designById(state.index, id);
    if (pending?.id === id) {
      pending = null;
      if (writeTimer !== null) {
        window.clearTimeout(writeTimer);
        writeTimer = null;
      }
    }
    if (pendingHistoryOnly?.id === id) pendingHistoryOnly = null;
    await deleteDesignDraft(id).catch(() => undefined);
    dirtyContentIds.delete(id);
    dirtyThumbIds.delete(id);
    tabSessions.delete(id);
    const nextDirty = { ...get().dirtyTabIds };
    delete nextDirty[id];
    set({ dirtyTabIds: nextDirty, closePromptId: null });

    // If this was a brand-new never-saved Untitled with no committed features, drop it cleanly from the library.
    let dropEmptyUntitled = false;
    if (summary && summary.named === false) {
      const savedJson = await readDesignJson(id).catch(() => null);
      const savedDoc = savedJson ? safeParse(savedJson) : null;
      if (!savedDoc || savedDoc.features.length === 0) {
        dropEmptyUntitled = true;
      }
    }

    if (dropEmptyUntitled) {
      await deleteDesignFiles(id).catch(() => undefined);
      const nextIndex = withoutDesign(get().index, id);
      set({ index: nextIndex });
    }
    await closeTabNow(id);
  },

  reorderTabs: (fromId, toId) => {
    if (fromId === toId) return;
    const tabs = get().openTabIds;
    const fromIdx = tabs.indexOf(fromId);
    const toIdx = tabs.indexOf(toId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const nextTabs = tabs.slice();
    const [moved] = nextTabs.splice(fromIdx, 1);
    nextTabs.splice(toIdx, 0, moved);
    const nextIndex: LibraryIndex = { ...get().index, openTabIds: nextTabs };
    set({ index: nextIndex, openTabIds: nextTabs });
    void persistIndex(nextIndex);
  },

  deleteDesign: async (id) => {
    if (pending?.id === id) pending = null;
    if (pendingHistoryOnly?.id === id) pendingHistoryOnly = null;
    await flush();
    await deleteDesignFiles(id).catch(() => undefined);
    tabSessions.delete(id);
    dirtyContentIds.delete(id);
    dirtyThumbIds.delete(id);
    const nextDirty = { ...get().dirtyTabIds };
    delete nextDirty[id];
    const nextTabs = get().openTabIds.filter((tabId) => tabId !== id);
    const next = { ...withoutDesign(get().index, id), openTabIds: nextTabs };
    set({
      index: next,
      openTabIds: nextTabs,
      dirtyTabIds: nextDirty,
      ...(get().closePromptId === id ? { closePromptId: null } : {}),
    });

    if (get().activeId !== id) {
      await persistIndex(next);
      notifyLibraryDiskDirty();
      return;
    }

    const nextOpenId = nextTabs[nextTabs.length - 1];
    if (nextOpenId) {
      set({ activeId: null });
      await persistIndex(next);
      await get().openDesign(nextOpenId);
      return;
    }

    const survivor = next.designs.slice().sort((a, b) => (a.modified < b.modified ? 1 : -1))[0];
    if (!survivor) {
      set({ activeId: null });
      await get().newDesign();
      return;
    }
    set({ activeId: null });
    await persistIndex(next);
    await get().openDesign(survivor.id);
  },

  duplicateDesign: async (id, nameOverride) => {
    const source = designById(get().index, id);
    if (!source) return;
    const json =
      id === get().activeId
        ? serializeGcad(useDocumentStore.getState().document)
        : tabSessions.has(id)
          ? serializeGcad(tabSessions.get(id)!.doc)
          : await readDesignJson(id);
    const parsed = json ? safeParse(json) : null;
    if (!parsed) {
      set({ status: 'error', statusMessage: 'That design could not be copied.' });
      return;
    }
    const now = new Date().toISOString();
    const doc: DocumentModel = {
      ...parsed,
      id: mintId('doc_'),
      name: nameOverride?.trim() || copyDesignName(get().index, source.name),
      metadata: { ...parsed.metadata, created: now, modified: now },
    };
    // The copy opens on the same view and shows the same picture as its source.
    const camera = loadCameraFor(id);
    if (camera) saveCameraFor(doc.id, camera);
    let summary: DesignSummary = {
      ...summaryOf(doc, false, true),
      ...(source.folderId ? { folderId: source.folderId } : {}),
    };
    const index: LibraryIndex = { ...withDesign(get().index, summary), activeId: get().activeId, openTabIds: get().openTabIds };
    set({ index });
    await persistIndex(index);
    notifyLibraryDiskDirty();
    if (source.folderId) useCloudStore.getState().schedulePrefsSync();
    await writeDesignJson(doc.id, serializeGcad(doc)).catch((error) => reportError(error));
    const kernel = useKernelStore.getState();
    if (
      id === get().activeId &&
      !kernel.hydratedFromCache &&
      kernel.displayRecipeHash === computeDocumentRecipeHash(doc)
    ) {
      await writeDocumentDisplayMesh(doc, kernel.solids).catch(() => undefined);
    } else {
      await copyDesignDisplayMesh(id, doc.id).catch(() => undefined);
    }
    await copyDesignCheckpoint(id, doc.id).catch(() => undefined);
    const picture = await readDesignThumbnail(id).catch(() => null);
    if (picture) {
      await writeDesignThumbnail(doc.id, picture).catch(() => undefined);
      summary = { ...summary, thumbnail: true };
      const next = updateDesign(get().index, doc.id, { thumbnail: true });
      set((state) => ({ index: next, thumbTick: state.thumbTick + 1 }));
      await persistIndex(next);
    }
  },

  importDocument: async (json, fallbackName) => {
    const parsed = safeParse(json);
    if (!parsed) {
      set({ status: 'error', statusMessage: 'That file is not a readable .krno or .gcad document.' });
      return;
    }
    const parsedName = parsed.name.trim();
    const fileName = fallbackName?.trim() ?? '';
    const base =
      fileName && !looksUnnamed(fileName)
        ? fileName
        : parsedName && !looksUnnamed(parsedName)
          ? parsedName
          : fileName || parsedName || 'Imported';
    set({ switching: nextDesignName(get().index, base) });
    try {
      captureSketchSession();
      captureActiveTabSession();
      const prevId = get().activeId;
      const prevSummary = prevId ? designById(get().index, prevId) : undefined;
      const prevDoc = useDocumentStore.getState().document;
      const replaceBlankPrev =
        Boolean(prevId) &&
        Boolean(prevSummary?.ephemeral) &&
        !get().dirtyTabIds[prevId!] &&
        prevDoc.id === prevId &&
        prevDoc.features.length === 0;
      if (prevId && !replaceBlankPrev && (dirtyThumbIds.has(prevId) || pendingThumbnailId === prevId)) {
        await flushThumbnail();
      }
      leaveTransientState();
      if (!replaceBlankPrev) {
        await flush();
      }
      const baseIndex = replaceBlankPrev && prevId ? withoutDesign(get().index, prevId) : get().index;
      if (replaceBlankPrev && prevId) {
        await deleteDesignFiles(prevId).catch(() => undefined);
      }
      // A fresh document id: importing the same file twice must not overwrite the first.
      const doc: DocumentModel = { ...parsed, id: mintId('doc_'), name: nextDesignName(baseIndex, base) };
      const currentTabs = get().openTabIds;
      const openTabIds =
        replaceBlankPrev && prevId && currentTabs.includes(prevId)
          ? currentTabs.map((tabId) => (tabId === prevId ? doc.id : tabId))
          : [...currentTabs.filter((tabId) => tabId !== doc.id && (!replaceBlankPrev || tabId !== prevId)), doc.id];
      const index: LibraryIndex = { ...withDesign(baseIndex, summaryOf(doc, false, true)), activeId: doc.id, openTabIds };
      pending = null;
      pendingHistoryOnly = null;
      pendingThumbnailId = doc.id;
      set({ index, activeId: doc.id, openTabIds, status: 'saved', statusMessage: null });
      scheduleClean();
      await persistIndex(index);
      await writeDesignJson(doc.id, serializeGcad(doc)).catch((error) => reportError(error));
      useKernelStore.getState().clearForDocumentSwitch();
      useDocumentStore.getState().reset(doc);
      applyDesignView(null);
    } finally {
      set({ switching: null });
    }
  },

  renameActive: (name) => {
    const id = get().activeId;
    if (!id) return 'No design is open.';
    const trimmed = name.trim();
    const error = validateDesignName(get().index, trimmed, id);
    if (error) return error;
    if (useDocumentStore.getState().document.name !== trimmed) {
      useDocumentStore.getState().dispatch({
        type: 'doc.rename',
        version: 1,
        params: { name: trimmed },
        meta: { source: 'ui', label: 'Rename Design' },
      });
    }
    // Naming it counts even when the text did not change: it is no longer "Untitled".
    const index = updateDesign(get().index, id, { name: trimmed, named: true, ephemeral: false });
    set({ index });
    void persistIndex({ ...index, activeId: id, openTabIds: get().openTabIds });
    return null;
  },

  renameDesign: async (id, name) => {
    const trimmed = name.trim();
    const error = validateDesignName(get().index, trimmed, id);
    if (error) return error;

    if (id === get().activeId) {
      const err = get().renameActive(trimmed);
      if (err) return err;
      await get().forceSave(id);
      return null;
    }

    const now = new Date().toISOString();
    const sess = tabSessions.get(id);
    if (sess) {
      sess.doc = {
        ...sess.doc,
        name: trimmed,
        metadata: { ...sess.doc.metadata, modified: now },
      };
    } else {
      const draftJson = await readDesignDraft(id).catch(() => null);
      const savedJson = draftJson ? null : await readDesignJson(id).catch(() => null);
      const parsed = draftJson ? safeParse(draftJson) : savedJson ? safeParse(savedJson) : null;
      if (!parsed) return 'That design could not be renamed.';
      const updated: DocumentModel = {
        ...parsed,
        name: trimmed,
        metadata: { ...parsed.metadata, modified: now },
      };
      await writeDesignJson(id, serializeGcad(updated)).catch((e) => reportError(e));
      if (draftJson) {
        await deleteDesignDraft(id).catch(() => undefined);
      }
    }

    const index = updateDesign(get().index, id, {
      name: trimmed,
      named: true,
      ephemeral: false,
      modified: now,
    });
    set({ index });
    await persistIndex({ ...index, activeId: get().activeId, openTabIds: get().openTabIds });
    notifyLibraryDiskDirty();
    await get().forceSave(id);
    return null;
  },

  isNamed: (id) => {
    const targetId = id ?? get().activeId;
    if (!targetId) return false;
    return designById(get().index, targetId)?.named === true;
  },

  openNamePrompt: () => set({ namePrompt: true }),

  closeNamePrompt: () => set({ namePrompt: false }),

  saveNamePrompt: (name) => {
    const error = get().renameActive(name);
    if (error) return error;
    set({ namePrompt: false });
    void get().forceSave();
    return null;
  },

  forceSave: async (targetId) => {
    const id = targetId ?? get().activeId;
    if (!id) return;
    const isActive = id === get().activeId;
    if (isActive) captureSketchSession();
    await flush();
    let doc: DocumentModel | null = null;
    let historyJson: string | null = null;
    if (isActive) {
      doc = useDocumentStore.getState().document;
      historyJson = captureCurrentHistoryJson(doc);
    } else {
      const sess = tabSessions.get(id);
      if (sess) {
        doc = sess.doc;
        historyJson = serializeDocumentHistory(sess.doc, sess.undoStack, sess.redoStack);
      } else {
        const draftJson = await readDesignDraft(id).catch(() => null);
        const savedJson = draftJson ? null : await readDesignJson(id).catch(() => null);
        doc = draftJson ? safeParse(draftJson) : savedJson ? safeParse(savedJson) : null;
      }
    }
    if (!doc) return;
    await enqueue(() => commitSavedDocument(doc!, historyJson));
    if (isActive) {
      await flushThumbnail();
    }
  },

  setActiveFolder: (folderId) => {
    if (folderId === null) {
      set({ activeFolderId: null });
      return;
    }
    const exists = (get().index.folders ?? []).some((f) => f.id === folderId);
    set({ activeFolderId: exists ? folderId : null });
  },

  createFolder: async (name, parentId) => {
    const resolvedParent = parentId !== undefined ? parentId : get().activeFolderId;
    const { index: next, folder } = createFolderInIndex(get().index, name ?? '', resolvedParent);
    set({ index: next });
    await persistIndex({ ...next, activeId: get().activeId, openTabIds: get().openTabIds });
    notifyLibraryDiskDirty();
    useCloudStore.getState().schedulePrefsSync();
    return folder;
  },

  renameFolder: async (folderId, name) => {
    const next = renameFolderInIndex(get().index, folderId, name);
    if (next === get().index) return;
    set({ index: next });
    await persistIndex({ ...next, activeId: get().activeId, openTabIds: get().openTabIds });
    notifyLibraryDiskDirty();
    useCloudStore.getState().schedulePrefsSync();
  },

  deleteFolder: async (folderId) => {
    const target = (get().index.folders ?? []).find((f) => f.id === folderId);
    const next = deleteFolderInIndex(get().index, folderId);
    if (next === get().index) return;
    const promotedParent = target?.parentId ?? null;
    const nextCloudAssignments: Record<string, string> = {};
    for (const [did, fid] of Object.entries(get().cloudFolderAssignments)) {
      if (fid === folderId) {
        if (promotedParent) nextCloudAssignments[did] = promotedParent;
      } else {
        nextCloudAssignments[did] = fid;
      }
    }
    const nextActiveFolder =
      get().activeFolderId === folderId ? promotedParent : get().activeFolderId;
    set({
      index: next,
      activeFolderId: nextActiveFolder,
      cloudFolderAssignments: nextCloudAssignments,
    });
    await persistIndex({ ...next, activeId: get().activeId, openTabIds: get().openTabIds });
    notifyLibraryDiskDirty();
    useCloudStore.getState().schedulePrefsSync();
    void useCloudStore.getState().flushPrefsSync().catch(() => undefined);
  },

  moveDesignToFolder: async (designId, folderId) => {
    const next = moveDesignToFolderInIndex(get().index, designId, folderId);
    const nextCloudAssignments = { ...get().cloudFolderAssignments };
    if (folderId) nextCloudAssignments[designId] = folderId;
    else delete nextCloudAssignments[designId];
    const localChanged = next !== get().index;
    set({
      ...(localChanged ? { index: next } : {}),
      cloudFolderAssignments: nextCloudAssignments,
    });
    if (localChanged) {
      await persistIndex({ ...next, activeId: get().activeId, openTabIds: get().openTabIds });
      notifyLibraryDiskDirty();
    }
    useCloudStore.getState().schedulePrefsSync();
  },

  moveFolderToParent: async (folderId, parentId) => {
    const next = moveFolderToParentInIndex(get().index, folderId, parentId);
    if (next === get().index) return;
    set({ index: next });
    await persistIndex({ ...next, activeId: get().activeId, openTabIds: get().openTabIds });
    notifyLibraryDiskDirty();
    useCloudStore.getState().schedulePrefsSync();
  },

  importDesignToLibrary: async (doc, folderId, thumbnailBytes) => {
    const now = new Date().toISOString();
    const resolvedFolderId = folderId !== undefined ? folderId : get().activeFolderId;
    const baseName = doc.name.trim() || 'Imported Design';

    // Bulletproof duplicate check:
    // 1) Same doc.id already in library, OR
    // 2) Identical semantic content (ignoring id, name, and metadata timestamps)
    const contentFingerprint = (model: DocumentModel): string =>
      JSON.stringify({ ...model, id: '', name: '', metadata: null });
    const incomingFp = contentFingerprint(doc);
    for (const existing of get().index.designs) {
      if (existing.ephemeral) continue;
      if (existing.id === doc.id) {
        if (!existing.thumbnail && thumbnailBytes && thumbnailBytes.byteLength > 0) {
          const copy = new Uint8Array(thumbnailBytes.byteLength);
          copy.set(thumbnailBytes);
          await writeDesignThumbnail(existing.id, new Blob([copy], { type: 'image/png' })).catch(() => undefined);
          const patched = updateDesign(get().index, existing.id, { thumbnail: true });
          set((s) => ({ index: patched, thumbTick: s.thumbTick + 1 }));
          await persistIndex({ ...patched, activeId: get().activeId, openTabIds: get().openTabIds });
        }
        return { summary: existing, skippedDuplicate: true };
      }
      const existingDoc =
        existing.id === get().activeId
          ? useDocumentStore.getState().document
          : (() => {
              const sess = tabSessions.get(existing.id);
              return sess ? sess.doc : null;
            })();
      const resolvedExisting =
        existingDoc ??
        (await readDesignJson(existing.id)
          .then((txt) => (txt ? safeParse(txt) : null))
          .catch(() => null));
      if (resolvedExisting && contentFingerprint(resolvedExisting) === incomingFp) {
        // Backfill missing thumbnail on an existing duplicate if the archive has one
        if (!existing.thumbnail && thumbnailBytes && thumbnailBytes.byteLength > 0) {
          const copy = new Uint8Array(thumbnailBytes.byteLength);
          copy.set(thumbnailBytes);
          await writeDesignThumbnail(existing.id, new Blob([copy], { type: 'image/png' })).catch(() => undefined);
          const patched = updateDesign(get().index, existing.id, { thumbnail: true });
          set((s) => ({ index: patched, thumbTick: s.thumbTick + 1 }));
          await persistIndex({ ...patched, activeId: get().activeId, openTabIds: get().openTabIds });
        }
        return { summary: existing, skippedDuplicate: true };
      }
    }

    const taken = new Set(get().index.designs.map((d) => d.name.trim().toLowerCase()));
    let uniqueName = baseName;
    if (taken.has(uniqueName.toLowerCase())) {
      let suffix = 2;
      while (taken.has(`${baseName} (${suffix})`.toLowerCase())) suffix += 1;
      uniqueName = `${baseName} (${suffix})`;
    }
    const freshDoc: DocumentModel = {
      ...doc,
      id: mintId('doc_'),
      name: uniqueName,
      metadata: {
        ...doc.metadata,
        created: doc.metadata?.created || now,
        modified: now,
      },
    };
    let hasThumb = false;
    if (thumbnailBytes && thumbnailBytes.byteLength > 0) {
      const copy = new Uint8Array(thumbnailBytes.byteLength);
      copy.set(thumbnailBytes);
      await writeDesignThumbnail(freshDoc.id, new Blob([copy], { type: 'image/png' })).catch(() => undefined);
      hasThumb = true;
    }
    const summary: DesignSummary = {
      ...summaryOf(freshDoc, hasThumb, true),
      ...(resolvedFolderId ? { folderId: resolvedFolderId } : {}),
    };
    const nextIndex: LibraryIndex = {
      ...withDesign(get().index, summary),
      activeId: get().activeId,
      openTabIds: get().openTabIds,
    };
    set((s) => ({ index: nextIndex, thumbTick: s.thumbTick + (hasThumb ? 1 : 0) }));
    await writeDesignJson(freshDoc.id, serializeGcad(freshDoc));
    await persistIndex(nextIndex);
    if (resolvedFolderId) useCloudStore.getState().schedulePrefsSync();
    return { summary, skippedDuplicate: false };
  },

  deduplicateLocalDesigns: async () => {
    const contentFingerprint = (model: DocumentModel): string =>
      JSON.stringify({ ...model, id: '', name: '', metadata: null });
    const groups = new Map<string, DesignSummary[]>();
    for (const d of get().index.designs) {
      if (d.ephemeral) continue;
      const doc =
        d.id === get().activeId
          ? useDocumentStore.getState().document
          : (() => {
              const sess = tabSessions.get(d.id);
              return sess ? sess.doc : null;
            })();
      const resolved =
        doc ??
        (await readDesignJson(d.id)
          .then((txt) => (txt ? safeParse(txt) : null))
          .catch(() => null));
      if (!resolved) continue;
      const fp = contentFingerprint(resolved);
      const list = groups.get(fp);
      if (list) list.push(d);
      else groups.set(fp, [d]);
    }

    const toDelete: string[] = [];
    const activeId = get().activeId;
    for (const list of groups.values()) {
      if (list.length <= 1) continue;
      // Pick the best survivor: active > cloudSynced > non-" (N)" name > has thumbnail > shortest name > oldest
      const sorted = list.slice().sort((a, b) => {
        const score = (x: DesignSummary): number =>
          (x.id === activeId ? 1000 : 0) +
          (x.cloudSynced ? 500 : 0) +
          (/\(\d+\)$/.test(x.name.trim()) ? 0 : 200) +
          (x.thumbnail ? 50 : 0) +
          (x.folderId ? 20 : 0);
        const diff = score(b) - score(a);
        if (diff !== 0) return diff;
        if (a.name.length !== b.name.length) return a.name.length - b.name.length;
        return a.created < b.created ? -1 : 1;
      });
      for (let i = 1; i < sorted.length; i += 1) {
        toDelete.push(sorted[i]!.id);
      }
    }

    for (const id of toDelete) {
      await get().deleteDesign(id);
    }
    return toDelete.length;
  },
}));

/* ------------------------------------------------------------- module state */

interface TabSession {
  doc: DocumentModel;
  undoStack: UndoRedoStep[];
  redoStack: UndoRedoStep[];
  solids: TessellatedSolid[] | null;
  displayRecipeHash: string | null;
}

const MAX_HOT_TAB_MESHES = 6;
/** Per-tab live document, undo/redo stacks, and LRU-bounded tessellated meshes for 1-frame tab switches. */
const tabSessions = new Map<string, TabSession>();

let pending: DocumentModel | null = null;
let pendingHistoryOnly: { id: string; json: string } | null = null;
let writeTimer: number | null = null;
let thumbnailTimer: number | null = null;
let cleanTimer: number | null = null;
let queue: Promise<void> = Promise.resolve();
/** True while a design switch is reading files, so no thumbnail lands on the wrong card. */
let switching = false;
let pendingThumbnailId: string | null = null;
/** Design IDs modified by user actions in this session (prevents saving/syncing on view/orbit/open). */
const dirtyContentIds = new Set<string>();
const dirtyThumbIds = new Set<string>();

function captureActiveTabSession(): void {
  const activeId = useDesignStore.getState().activeId;
  if (!activeId) return;
  const docState = useDocumentStore.getState();
  if (docState.document.id !== activeId) return;
  const kernel = useKernelStore.getState();
  const recipeHash = computeDocumentRecipeHash(docState.document);
  const hasMatchingSolids =
    kernel.solids.length > 0 && kernel.displayRecipeHash === recipeHash;
  // Refresh LRU order by deleting and re-inserting.
  tabSessions.delete(activeId);
  tabSessions.set(activeId, {
    doc: docState.document,
    undoStack: docState.undoStack,
    redoStack: docState.redoStack,
    solids: hasMatchingSolids ? kernel.solids : null,
    displayRecipeHash: hasMatchingSolids ? recipeHash : null,
  });
  // Cap hot in-RAM meshes to protect iPad Safari memory while keeping lightweight docs & undo stacks.
  let hotMeshCount = 0;
  for (const sess of tabSessions.values()) {
    if (sess.solids) hotMeshCount += 1;
  }
  if (hotMeshCount > MAX_HOT_TAB_MESHES) {
    for (const [id, sess] of tabSessions.entries()) {
      if (id === activeId || !sess.solids) continue;
      sess.solids = null;
      sess.displayRecipeHash = null;
      hotMeshCount -= 1;
      if (hotMeshCount <= MAX_HOT_TAB_MESHES) break;
    }
  }
}

async function closeTabNow(id: string): Promise<void> {
  const state = useDesignStore.getState();
  const idx = state.openTabIds.indexOf(id);
  const remaining = state.openTabIds.filter((tabId) => tabId !== id);
  tabSessions.delete(id);

  if (state.activeId !== id) {
    const nextIndex: LibraryIndex = { ...state.index, openTabIds: remaining };
    useDesignStore.setState({ index: nextIndex, openTabIds: remaining });
    await persistIndex(nextIndex);
    return;
  }

  // Closing the active tab: switch to an adjacent open tab, or open a fresh blank Untitled tab.
  if (remaining.length > 0) {
    const nextActiveId = remaining[Math.min(Math.max(0, idx), remaining.length - 1)];
    const nextIndex: LibraryIndex = { ...state.index, openTabIds: remaining };
    useDesignStore.setState({ index: nextIndex, openTabIds: remaining });
    await useDesignStore.getState().openDesign(nextActiveId);
    return;
  }

  const nextIndex: LibraryIndex = { ...state.index, activeId: null, openTabIds: [] };
  useDesignStore.setState({ index: nextIndex, activeId: null, openTabIds: [] });
  await useDesignStore.getState().newDesign();
}

function captureCurrentHistoryJson(doc: DocumentModel): string | null {
  const docState = useDocumentStore.getState();
  if (docState.document.id !== doc.id) return null;
  return serializeDocumentHistory(doc, docState.undoStack, docState.redoStack);
}

function enqueue(task: () => Promise<void>): Promise<void> {
  queue = queue.then(task, task);
  return queue;
}

function queueWrite(doc: DocumentModel, opts?: DocumentPersistOptions): void {
  if (!useDesignStore.getState().ready) return;
  if (opts?.onlyIfDirty && !dirtyContentIds.has(doc.id)) return;
  if (opts?.historyOnly) {
    const json = captureCurrentHistoryJson(doc);
    if (!json) return;
    pendingHistoryOnly = { id: doc.id, json };
    if (writeTimer === null) {
      writeTimer = window.setTimeout(() => {
        writeTimer = null;
        void flush();
      }, WRITE_DELAY);
    }
    return;
  }
  dirtyContentIds.add(doc.id);
  dirtyThumbIds.add(doc.id);
  pending = doc;
  pendingHistoryOnly = null;
  clearTimer(cleanTimer);
  cleanTimer = null;
  const prevDirty = useDesignStore.getState().dirtyTabIds;
  if (!prevDirty[doc.id]) {
    useDesignStore.setState({
      dirtyTabIds: { ...prevDirty, [doc.id]: true },
      status: 'pending',
    });
  } else {
    useDesignStore.setState({ status: 'pending' });
  }
  if (writeTimer !== null) window.clearTimeout(writeTimer);
  writeTimer = window.setTimeout(() => {
    writeTimer = null;
    void flush();
  }, WRITE_DELAY);
  scheduleThumbnail();
}

/** Write whatever local recovery draft is queued now. Never overwrites committed `.gcad` or uploads to cloud. */
export function flush(): Promise<void> {
  if (writeTimer !== null) {
    window.clearTimeout(writeTimer);
    writeTimer = null;
  }
  const doc = pending;
  const histOnly = pendingHistoryOnly;
  pending = null;
  pendingHistoryOnly = null;
  if (!doc) {
    if (!histOnly) return queue;
    return enqueue(async () => {
      await writeDesignHistory(histOnly.id, histOnly.json).catch(() => undefined);
    });
  }
  const historyJson = captureCurrentHistoryJson(doc);
  return enqueue(() => writeDraftDocument(doc, historyJson));
}

async function writeDraftDocument(doc: DocumentModel, preCapturedHistoryJson?: string | null): Promise<void> {
  const id = doc.id;
  if (!id) return;
  dirtyContentIds.add(id);
  try {
    if (!storageAvailable()) return;
    const historyJson = preCapturedHistoryJson ?? captureCurrentHistoryJson(doc);
    await writeDesignDraft(id, serializeGcad(doc));
    if (historyJson) {
      await writeDesignHistory(id, historyJson).catch(() => undefined);
    }
    await persistCurrentDisplayMesh(doc);
    if (!pending && useDesignStore.getState().status === 'pending') {
      useDesignStore.setState({ status: 'clean' });
    }
  } catch (error) {
    reportError(error);
  }
}

/** Explicit save (Ctrl+S or Save modal): writes committed `.gcad`, clears `*` & draft, and syncs to cloud if enabled. */
async function commitSavedDocument(doc: DocumentModel, preCapturedHistoryJson?: string | null): Promise<void> {
  const id = doc.id;
  if (!id) return;
  try {
    if (!storageAvailable()) throw new Error('Browser storage is not available.');
    const historyJson = preCapturedHistoryJson ?? captureCurrentHistoryJson(doc);
    await writeDesignJson(id, serializeGcad(doc));
    notifyLibraryDiskDirty();
    await deleteDesignDraft(id).catch(() => undefined);
    if (historyJson) {
      await writeDesignHistory(id, historyJson).catch(() => undefined);
    }
    await persistCurrentDisplayMesh(doc);
    const camera = loadCameraFor(id);
    const state = useDesignStore.getState();
    const index: LibraryIndex = {
      ...updateDesign(state.index, id, {
        name: doc.name,
        modified: doc.metadata.modified,
        ephemeral: false,
        ...(camera ? { camera } : {}),
      }),
      activeId: state.activeId ?? id,
      openTabIds: state.openTabIds,
    };
    await writeLibraryIndex(index);
    dirtyContentIds.delete(id);
    const nextDirty = { ...useDesignStore.getState().dirtyTabIds };
    delete nextDirty[id];
    const cloudNow = useCloudStore.getState();
    const savedSummary = designById(index, id);
    if (cloudNow.user) {
      if (savedSummary?.cloudSynced) {
        void cloudNow.flushDesignSync(id);
      } else if (
        cloudNow.autoSyncAll &&
        savedSummary &&
        !savedSummary.ephemeral &&
        cloudNow.usage.designCount < cloudNow.allowance.maxDesigns
      ) {
        void cloudNow.toggleDesignCloudSync(id);
      }
    }
    if (pending && pending.id === id) {
      useDesignStore.setState({ index, status: 'pending' });
      return;
    }
    useDesignStore.setState({ index, dirtyTabIds: nextDirty, status: 'saved', statusMessage: null });
    scheduleClean();
  } catch (error) {
    reportError(error);
  }
}

/** The picture is stored only when it is the rebuilt model of this drawing. */
async function persistCurrentDisplayMesh(doc: DocumentModel): Promise<void> {
  const kernel = useKernelStore.getState();
  if (kernel.hydratedFromCache) return;
  if (kernel.displayRecipeHash !== computeDocumentRecipeHash(doc)) return;
  try {
    await writeDocumentDisplayMesh(doc, kernel.solids);
  } catch {
    // The drawing is already saved. A missing picture only means the next open rebuilds.
  }
}

function reportError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  useDesignStore.setState({ status: 'error', statusMessage: message });
}

function scheduleClean(): void {
  if (typeof window === 'undefined') return;
  if (cleanTimer !== null) window.clearTimeout(cleanTimer);
  cleanTimer = window.setTimeout(() => {
    cleanTimer = null;
    if (useDesignStore.getState().status === 'saved') {
      useDesignStore.setState({ status: 'clean' });
    }
  }, SAVED_HOLD);
}

function scheduleThumbnail(delay = THUMBNAIL_DELAY): void {
  if (!useDesignStore.getState().ready) return;
  if (thumbnailTimer !== null) window.clearTimeout(thumbnailTimer);
  thumbnailTimer = window.setTimeout(() => {
    thumbnailTimer = null;
    void flushThumbnail();
  }, delay);
}

/** Photograph the viewport and store it as this design's thumbnail. */
export function flushThumbnail(): Promise<void> {
  if (thumbnailTimer !== null) {
    window.clearTimeout(thumbnailTimer);
    thumbnailTimer = null;
  }
  if (!useDesignStore.getState().ready || switching) return queue;
  const store = useDesignStore.getState();
  const id = store.activeId;
  if (!id) return queue;
  // An empty part or a model still loading/rebuilding in the kernel would photograph as a blank
  // canvas and overwrite an existing valid thumbnail. Wait until solids are actually ready.
  const currentDoc = useDocumentStore.getState().document;
  const kernel = useKernelStore.getState();
  const hasSolidFeatures = currentDoc.features.some(
    (f) => Boolean(f) && !f.suppressed && f.type !== 'sketch',
  );
  if (
    hasSolidFeatures &&
    (kernel.solids.length === 0 ||
      kernel.status === 'loading_worker' ||
      kernel.status === 'loading_model' ||
      kernel.status === 'regenerating')
  ) {
    pendingThumbnailId = id;
    return queue;
  }
  if (
    currentDoc.features.length === 0 &&
    !designById(store.index, id)?.thumbnail
  ) {
    return queue;
  }
  switching = true;
  return enqueue(async () => {
    try {
      const blob = await captureThumbnail();
      if (!blob) return;
      dirtyThumbIds.delete(id);
      await writeDesignThumbnail(id, blob);
      const store = useDesignStore.getState();
      if (store.activeId !== id) return;
      const camera = loadCameraFor(id);
      const index = updateDesign(store.index, id, {
        thumbnail: true,
        ...(camera ? { camera } : {}),
      });
      await writeLibraryIndex({ ...index, activeId: id, openTabIds: store.openTabIds });
      useDesignStore.setState((state) => ({ index, thumbTick: state.thumbTick + 1 }));
      notifyLibraryDiskDirty();
    } catch (error) {
      reportError(error);
    } finally {
      switching = false;
    }
  });
}

function waitForPaintSettled(extraMs = 180): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(() => {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => resolve());
      });
    }, extraMs);
  });
}

/**
 * Re-capture viewport thumbnails for one or more designs.
 * Temporarily opens any non-active design, waits for `gcad:model-ready` + paint,
 * photographs it, and restores the user's previous active tab and tab strip afterward.
 */
export async function refreshDesignThumbnails(
  targets: { id: string; name: string }[],
  onProgress?: (done: number, total: number, name: string) => void,
): Promise<number> {
  if (targets.length === 0) return 0;
  const initial = useDesignStore.getState();
  const prevActiveId = initial.activeId;
  const prevOpenTabs = [...initial.openTabIds];
  let captured = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    onProgress?.(i, targets.length, target.name);

    const alreadyActive = useDesignStore.getState().activeId === target.id;
    if (!alreadyActive) {
      // Subscribe to `gcad:model-ready` BEFORE opening so we never miss a fast cached/rebuild event.
      let modelReadyFired = false;
      let resolveModelReady: (() => void) | null = null;
      const modelReadyPromise = new Promise<void>((resolve) => {
        resolveModelReady = resolve;
      });
      const onModelReady = () => {
        if (useDesignStore.getState().activeId !== target.id) return;
        modelReadyFired = true;
        window.removeEventListener('gcad:model-ready', onModelReady);
        resolveModelReady?.();
      };
      window.addEventListener('gcad:model-ready', onModelReady);

      await useCloudStore.getState().openUnifiedDesign(target.id, target.name);

      if (!modelReadyFired) {
        const doc = useDocumentStore.getState().document;
        const hasSolidFeatures = doc.features.some(
          (f) => Boolean(f) && !f.suppressed && f.type !== 'sketch',
        );
        const kernel = useKernelStore.getState();
        const alreadyRendered =
          !hasSolidFeatures ||
          (kernel.status === 'ready' && kernel.solids.length > 0) ||
          kernel.status === 'error';

        if (!alreadyRendered) {
          await Promise.race([
            modelReadyPromise,
            new Promise<void>((resolve) => window.setTimeout(resolve, 15000)),
          ]);
        }
      }
      window.removeEventListener('gcad:model-ready', onModelReady);
      await waitForPaintSettled(220);
    } else {
      await waitForPaintSettled(60);
    }

    // Force-capture a fresh thumbnail for this design.
    dirtyThumbIds.add(target.id);
    await flushThumbnail();
    if (designById(useDesignStore.getState().index, target.id)?.thumbnail) {
      captured += 1;
    }
  }

  onProgress?.(targets.length, targets.length, '');

  // Restore the user's previous active tab and tab strip so batch-capturing doesn't leave extra tabs open.
  const after = useDesignStore.getState();
  if (prevActiveId && after.activeId !== prevActiveId && designById(after.index, prevActiveId)) {
    await after.openDesign(prevActiveId, { force: true });
  }
  const finalState = useDesignStore.getState();
  const restoredTabs = prevOpenTabs.filter((tid) => Boolean(designById(finalState.index, tid)));
  if (finalState.activeId && !restoredTabs.includes(finalState.activeId)) {
    restoredTabs.push(finalState.activeId);
  }
  if (restoredTabs.length > 0) {
    useDesignStore.setState({ openTabIds: restoredTabs });
    await writeLibraryIndex({
      ...finalState.index,
      activeId: finalState.activeId,
      openTabIds: restoredTabs,
    }).catch(() => undefined);
  }

  return captured;
}

function flushOnHide(): void {
  captureSketchSession();
  void flush();
  if (useCloudStore.getState().user) {
    void useCloudStore.getState().flushAllSync({ keepalive: true });
  }
}

/**
 * Remember whether this design was left inside a sketch, so opening it again puts
 * you back in that sketch instead of dropping you out to the model.
 */
function captureSketchSession(docId = useDesignStore.getState().activeId): void {
  if (!docId) return;
  const sketch = useSketchStore.getState();
  const inSketch = sketch.mode === 'sketch' || sketch.mode === 'draw';
  const session: PersistedSketchSession | null =
    inSketch && sketch.sketchId ? { sketchId: sketch.sketchId, gridSnap: sketch.gridSnap } : null;
  saveSketchFor(docId, session);
}

/**
 * A design switch must not carry over a half-finished sketch, an open tool, or a
 * selection of ids that the next document does not have. Runs before the queued
 * write is flushed, so anything it queues still belongs to the outgoing design.
 */
function leaveTransientState(): void {
  closeAllTools();
  const sketch = useSketchStore.getState();
  if (sketch.sketchId || sketch.mode !== 'idle') sketch.finishSketch();
  useSelectionStore.getState().clearCurves();
  useSelectionStore.getState().clearFeature();
  useKernelStore.setState({ commitError: null, previewError: null });
}

/* ------------------------------------------------------------------ helpers */

function summaryOf(doc: DocumentModel, thumbnail: boolean, named = true): DesignSummary {
  const camera = loadCameraFor(doc.id);
  return {
    id: doc.id,
    name: doc.name,
    created: doc.metadata.created,
    modified: doc.metadata.modified,
    thumbnail,
    named,
    ...(camera ? { camera } : {}),
  };
}

function notifyLibraryDiskDirty(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('kerno:library-changed'));
  }
}

async function persistIndex(index: LibraryIndex): Promise<void> {
  try {
    await writeLibraryIndex(index);
  } catch (error) {
    reportError(error);
  }
}

function safeParse(json: string): DocumentModel | null {
  try {
    return parseGcad(json);
  } catch {
    return null;
  }
}

function applyDesignView(camera: PersistedCameraState | null): void {
  if (typeof window === 'undefined') return;
  if (camera) {
    window.dispatchEvent(new CustomEvent('gcad:apply-design-view', { detail: { camera } }));
  } else {
    window.dispatchEvent(new CustomEvent('gcad:reset-view'));
  }
}

/**
 * Before the library existed the app kept one anonymous autosave. Adopt it so an
 * existing part shows up in the drawer instead of disappearing on update.
 */
async function adoptLegacyDocument(): Promise<LibraryIndex | null> {
  const legacy = loadDocumentSnapshot() ?? (await loadOpfsSnapshot().catch(() => null));
  if (!legacy) return null;
  const doc = safeParse(legacy);
  if (!doc) return null;
  const index: LibraryIndex = {
    version: LIBRARY_INDEX_VERSION,
    activeId: doc.id,
    designs: [summaryOf(doc, false)],
  };
  await writeDesignJson(doc.id, serializeGcad(doc)).catch(() => undefined);
  await writeLibraryIndex(index).catch(() => undefined);
  // The library owns the document now; keep the old single-slot copy from
  // coming back as a duplicate design if the library is ever emptied.
  clearDocumentSnapshot();
  return index;
}

async function createFirstDesign(): Promise<LibraryIndex> {
  const doc = createNewDocument(nextDesignName(EMPTY_LIBRARY));
  const index: LibraryIndex = {
    version: LIBRARY_INDEX_VERSION,
    activeId: doc.id,
    designs: [summaryOf(doc, false, false)],
  };
  await writeDesignJson(doc.id, serializeGcad(doc)).catch(() => undefined);
  await writeLibraryIndex(index).catch(() => undefined);
  return index;
}

function readViewPref(): DesignView {
  try {
    return window.localStorage.getItem(DRAWER_VIEW_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

function readWidthPref(): number {
  try {
    const raw = Number(window.localStorage.getItem(DRAWER_WIDTH_KEY));
    if (Number.isFinite(raw) && raw > 0) {
      return Math.min(maxDrawerWidth(), Math.max(MIN_DRAWER_WIDTH, Math.round(raw)));
    }
  } catch {
    // Fall through to the default width.
  }
  return DEFAULT_DRAWER_WIDTH;
}

function writePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Preferences are not worth an error state.
  }
}

function clearTimer(timer: number | null): void {
  if (timer !== null) window.clearTimeout(timer);
}

function registerDesignCloudBridge(): void {
  registerCloudHostBridge({
    readLocalPayload: async (id) => {
      const store = useDesignStore.getState();
      const summary = designById(store.index, id);
      if (!summary) return null;

      let documentJson: string | null = null;
      let name = summary.name;
      let modified = summary.modified;
      let sketchSession: PersistedSketchSession | null = loadSketchFor(id);

      if (id === store.activeId) {
        const liveDoc = pending ?? useDocumentStore.getState().document;
        documentJson = serializeGcad(liveDoc);
        name = liveDoc.name;
        modified = liveDoc.metadata.modified;
        const sketch = useSketchStore.getState();
        const inSketch = sketch.mode === 'sketch' || sketch.mode === 'draw';
        sketchSession =
          inSketch && sketch.sketchId ? { sketchId: sketch.sketchId, gridSnap: sketch.gridSnap } : null;
      } else {
        documentJson = await readDesignJson(id).catch(() => null);
      }

      if (!documentJson) return null;
      const camera = loadCameraFor(id) ?? summary.camera ?? null;
      const thumbnailBlob = await readDesignThumbnail(id).catch(() => null);

      return {
        id: summary.id,
        name,
        created: summary.created,
        modified,
        named: summary.named !== false,
        camera,
        sketchSession,
        documentJson,
        thumbnailBlob,
        cloudVersion: summary.cloudVersion ?? null,
        cloudSyncedHash: summary.cloudSyncedHash ?? null,
        hasLocalDirtyEdits: dirtyContentIds.has(id) || pending?.id === id,
      };
    },

    readLocalSidecars: async (id) => {
      const [meshRaw, ckptRaw] = await Promise.all([
        readDesignDisplayMesh(id).catch(() => null),
        readDesignCheckpoint(id).catch(() => null),
      ]);
      const compressIfNeeded = async (bytes: Uint8Array | null): Promise<Uint8Array | null> => {
        if (!bytes || bytes.byteLength === 0) return null;
        if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return bytes;
        return await compressSidecarBytes(bytes).catch(() => bytes);
      };
      const [meshBytes, checkpointBytes] = await Promise.all([
        compressIfNeeded(meshRaw),
        compressIfNeeded(ckptRaw),
      ]);
      return { meshBytes, checkpointBytes };
    },

    hasLocalSidecars: async (id) => {
      const [mesh, ckpt] = await Promise.all([
        readDesignDisplayMesh(id).catch(() => null),
        readDesignCheckpoint(id).catch(() => null),
      ]);
      let hasCheckpoint = Boolean(ckpt && ckpt.byteLength > 0);
      if (hasCheckpoint && ckpt) {
        try {
          const liveDoc = useDocumentStore.getState().document;
          let targetDoc: DocumentModel | null = liveDoc.id === id ? liveDoc : null;
          if (!targetDoc) {
            const json = await readDesignJson(id).catch(() => null);
            targetDoc = json ? safeParse(json) : null;
          }
          if (targetDoc && targetDoc.features.length > 0 && targetDoc.rollbackIndex === null) {
            const keys = computePrefixKeys(targetDoc, targetDoc.features.length);
            const tipKey = keys[keys.length - 1];
            if (tipKey) {
              const plain = await maybeDecompressSidecarBytes(ckpt);
              const ckptKeys = readCheckpointPrefixKeys(plain);
              // Treat a stale/corrupt local checkpoint that does not cover the current tip
              // as missing so cloud sync can pull a fresher checkpoint if one exists.
              hasCheckpoint = Boolean(ckptKeys && ckptKeys.has(tipKey));
            }
          }
        } catch {
          hasCheckpoint = false;
        }
      }
      return {
        hasMesh: Boolean(mesh && mesh.byteLength > 0),
        hasCheckpoint,
      };
    },

    hydrateMissingSidecars: async (id, sidecars) => {
      let installedMesh = false;
      let installedCkpt = false;
      if (sidecars.meshBytes && sidecars.meshBytes.byteLength > 0) {
        const rawMesh = await maybeDecompressSidecarBytes(sidecars.meshBytes).catch(() => null);
        if (
          rawMesh &&
          rawMesh.byteLength >= 4 &&
          rawMesh[0] === 0x47 &&
          rawMesh[1] === 0x43 &&
          rawMesh[2] === 0x4d &&
          rawMesh[3] === 0x31
        ) {
          await writeDesignDisplayMesh(id, rawMesh).catch(() => undefined);
          installedMesh = true;
        }
      }
      if (sidecars.checkpointBytes && sidecars.checkpointBytes.byteLength > 0) {
        const ckpt = sidecars.checkpointBytes;
        const isGzip = ckpt.byteLength >= 2 && ckpt[0] === 0x1f && ckpt[1] === 0x8b;
        const isRawCkpt =
          ckpt.byteLength >= 4 &&
          ckpt[0] === 0x47 &&
          ckpt[1] === 0x43 &&
          ckpt[2] === 0x42 &&
          ckpt[3] === 0x31;
        if (isGzip || isRawCkpt) {
          await writeDesignCheckpoint(id, ckpt).catch(() => undefined);
          installedCkpt = true;
        }
      }
      if (id !== useDesignStore.getState().activeId) return;
      const liveDoc = useDocumentStore.getState().document;
      if (liveDoc.id !== id) return;
      const kernel = useKernelStore.getState();
      if (installedMesh && (kernel.solids.length === 0 || !kernel.hydratedFromCache) && kernel.status !== 'ready') {
        const picture = await loadDisplayPicture(liveDoc).catch(() => null);
        if (picture && useKernelStore.getState().status !== 'ready') {
          useKernelStore
            .getState()
            .showDisplayPicture(picture.solids, picture.hash, picture.includesHidden);
        }
      }
      if (installedCkpt && useKernelStore.getState().status !== 'ready') {
        useKernelStore.getState().restartRegen(liveDoc);
      }
    },

    markLocalCloudState: async (id, patch) => {
      const store = useDesignStore.getState();
      const next = updateDesign(store.index, id, patch);
      useDesignStore.setState({ index: next });
      await persistIndex({ ...next, activeId: store.activeId });
    },

    reconcileCloudList: async (cloudDesigns) => {
      const store = useDesignStore.getState();
      const priorDesigns = new Map(store.index.designs.map((d) => [d.id, d]));
      const remoteMap = new Map(cloudDesigns.map((d) => [d.id, d]));
      const autoSyncAll = useCloudStore.getState().autoSyncAll;
      const deletedRemotelyIds: string[] = [];
      let changed = false;

      const nextDesigns = store.index.designs.map((local) => {
        const remote = remoteMap.get(local.id);
        if (remote) {
          // Mark as cloud-linked, but keep this device's known `cloudVersion` intact
          // until this device actually downloads or acknowledges the new revision.
          if (!local.cloudSynced) {
            changed = true;
            return {
              ...local,
              cloudSynced: true,
            };
          }
          return local;
        }
        if (local.cloudSynced) {
          if (autoSyncAll && !dirtyContentIds.has(local.id) && pending?.id !== local.id) {
            deletedRemotelyIds.push(local.id);
          }
          changed = true;
          return {
            ...local,
            cloudSynced: false,
            cloudVersion: undefined,
            cloudSyncedHash: undefined,
            cloudSyncedAt: undefined,
          };
        }
        return local;
      });

      if (changed) {
        const nextIndex = { ...store.index, designs: nextDesigns };
        useDesignStore.setState({ index: nextIndex });
        await persistIndex(nextIndex);
      }

      // When Auto-Sync Everything is ON, propagate remote cloud deletions cleanly
      for (const deletedId of deletedRemotelyIds) {
        await useDesignStore.getState().deleteDesign(deletedId);
      }

      // If the currently open design has a newer revision on another machine:
      // - Auto-refresh when this device has no un-synced local edits;
      // - Ask cleanly via the conflict modal if this device also has local edits.
      const activeId = useDesignStore.getState().activeId;
      if (activeId) {
        const priorActive = priorDesigns.get(activeId);
        const remoteActive = remoteMap.get(activeId);
        if (priorActive && remoteActive) {
          const remoteChanged =
            remoteActive.version > (priorActive.cloudVersion ?? 0) &&
            remoteActive.contentHash !== priorActive.cloudSyncedHash;
          if (remoteChanged) {
            const hasLocalEdits = dirtyContentIds.has(activeId) || pending?.id === activeId || writeTimer !== null;
            if (hasLocalEdits) {
              useCloudStore.getState().reportConflict({
                designId: activeId,
                localName: priorActive.name,
                localModified: priorActive.modified,
                remoteDesign: remoteActive,
              });
            } else {
              void useCloudStore.getState().openCloudDesign(activeId, remoteActive.name).then(() => {
                notifyLibraryDiskDirty();
                toast(`Updated "${remoteActive.name}" from another device`, { ms: 2600 });
              });
            }
          } else if (!pending && writeTimer === null) {
            void useCloudStore.getState().pullMissingSidecars(activeId);
          }
        }
      }
    },

    getLocalPreferences: () => {
      const theme = useThemeStore.getState();
      const settings = useSettingsStore.getState();
      const design = useDesignStore.getState();
      let updatedAt = '';
      try {
        updatedAt = window.localStorage.getItem('gcad:cloud:prefsUpdatedAt:v1') ?? '';
      } catch {
        // Ignore
      }
      const cleanOverrides: Record<string, string> = {};
      for (const [k, v] of Object.entries(theme.overrides)) {
        if (typeof v === 'string') cleanOverrides[k] = v;
      }
      const folderList = design.index.folders ?? [];
      const folderIdSet = new Set(folderList.map((f) => f.id));
      const assignments: Record<string, string> = {};
      for (const [did, fid] of Object.entries(design.cloudFolderAssignments)) {
        if (folderIdSet.has(fid)) assignments[did] = fid;
      }
      for (const d of design.index.designs) {
        if (d.folderId && folderIdSet.has(d.folderId)) {
          assignments[d.id] = d.folderId;
        } else {
          delete assignments[d.id];
        }
      }
      return {
        updatedAt: updatedAt || new Date().toISOString(),
        theme: {
          mode: theme.mode,
          overrides: cleanOverrides,
        },
        projection: settings.projection,
        drawerView: design.view,
        drawerWidth: design.drawerWidth,
        gridSnap: useSketchStore.getState().gridSnap,
        ai: readAiSyncSlice(),
        workspace: readWorkspaceSyncSlice(),
        savedAppearanceColors: useAppearanceStore.getState().savedColors,
        viewCube: settings.viewCube,
        designFolders: {
          folders: folderList,
          assignments,
        },
        printProfiles: {
          printers: usePrintProfileStore.getState().printers as unknown as Record<string, unknown>[],
          materials: usePrintProfileStore.getState().materials as unknown as Record<string, unknown>[],
        },
        plugins: {
          records: usePluginStore.getState().exportCloudPlugins(),
        },
        autoSyncAll: useCloudStore.getState().autoSyncAll,
      };
    },

    applyCloudPreferences: (prefs) => {
      if (prefs.theme && isColorMode(prefs.theme.mode)) {
        useThemeStore
          .getState()
          .applyThemeState(prefs.theme.mode, { ...(prefs.theme.overrides ?? {}) });
      }
      if (
        prefs.projection === 'isometric' ||
        prefs.projection === 'perspective' ||
        prefs.projection === 'perspective-ortho'
      ) {
        useSettingsStore.getState().applyProjection(prefs.projection);
      }
      if (prefs.drawerView === 'grid' || prefs.drawerView === 'list') {
        useDesignStore.setState({ view: prefs.drawerView });
        writePreference(DRAWER_VIEW_KEY, prefs.drawerView);
      }
      if (typeof prefs.drawerWidth === 'number' && Number.isFinite(prefs.drawerWidth)) {
        const clamped = Math.round(
          Math.min(maxDrawerWidth(), Math.max(MIN_DRAWER_WIDTH, prefs.drawerWidth)),
        );
        useDesignStore.setState({ drawerWidth: clamped });
        writePreference(DRAWER_WIDTH_KEY, String(clamped));
      }
      if (typeof prefs.gridSnap === 'boolean') {
        useSketchStore.setState({ gridSnap: prefs.gridSnap });
      }
      if (prefs.ai) applyAiCloudPreferences(prefs.ai);
      if (prefs.workspace) {
        const clean = sanitizeWorkspaceProfile(prefs.workspace);
        if (clean) useToolbarStore.getState().setCloudProfile(clean);
      }
      if (Array.isArray(prefs.savedAppearanceColors)) {
        useAppearanceStore.getState().setSavedColorsFromCloud(prefs.savedAppearanceColors);
      }
      if (prefs.viewCube) {
        useSettingsStore.getState().applyViewCube(prefs.viewCube);
      }
      if (prefs.printProfiles && typeof prefs.printProfiles === 'object') {
        usePrintProfileStore.getState().applyCloudLibrary(prefs.printProfiles);
      }
      if (prefs.plugins && typeof prefs.plugins === 'object') {
        usePluginStore.getState().applyCloudPlugins(prefs.plugins);
      }
      if (typeof prefs.autoSyncAll === 'boolean') {
        useCloudStore.setState({ autoSyncAll: prefs.autoSyncAll });
        try {
          window.localStorage.setItem('gcad:cloud:autoSyncAll:v1', prefs.autoSyncAll ? '1' : '0');
        } catch {
          // ignore
        }
      }
      if (prefs.designFolders && typeof prefs.designFolders === 'object') {
        const incomingFolders = Array.isArray(prefs.designFolders.folders)
          ? prefs.designFolders.folders.filter((f) => {
              const lower = typeof f?.name === 'string' ? f.name.trim().toLowerCase() : '';
              return lower !== '_thumbs' && lower !== '_assets';
            })
          : [];
        const incomingAssignments =
          prefs.designFolders.assignments && typeof prefs.designFolders.assignments === 'object'
            ? prefs.designFolders.assignments
            : {};
        const folderIds = new Set(incomingFolders.map((f) => f.id));
        const cleanAssignments: Record<string, string> = {};
        for (const [did, fid] of Object.entries(incomingAssignments)) {
          if (typeof fid === 'string' && folderIds.has(fid)) {
            cleanAssignments[did] = fid;
          }
        }
        useDesignStore.setState((state) => {
          const nextDesigns = state.index.designs.map((d) => {
            const assigned = cleanAssignments[d.id] ?? null;
            if ((d.folderId ?? null) === assigned) return d;
            return { ...d, folderId: assigned };
          });
          const nextIndex: LibraryIndex = {
            ...state.index,
            folders: incomingFolders,
            designs: nextDesigns,
          };
          const nextActiveFolder =
            state.activeFolderId && folderIds.has(state.activeFolderId)
              ? state.activeFolderId
              : null;
          return {
            index: nextIndex,
            activeFolderId: nextActiveFolder,
            cloudFolderAssignments: cleanAssignments,
          };
        });
        void persistIndex(useDesignStore.getState().index);
      }
    },

    installCloudDesignLocally: async (summary, documentJson, thumbnailBlob, sidecars) => {
      let json: string;
      try {
        json = localCopyDocumentJson(summary.id, documentJson);
      } catch {
        throw new Error('Cloud design file could not be parsed.');
      }
      await writeDesignJson(summary.id, json);
      if (thumbnailBlob) {
        await writeDesignThumbnail(summary.id, thumbnailBlob).catch(() => undefined);
      }
      if (sidecars?.meshBytes && sidecars.meshBytes.byteLength > 0) {
        const rawMesh = await maybeDecompressSidecarBytes(sidecars.meshBytes).catch(() => null);
        if (
          rawMesh &&
          rawMesh.byteLength >= 4 &&
          rawMesh[0] === 0x47 &&
          rawMesh[1] === 0x43 &&
          rawMesh[2] === 0x4d &&
          rawMesh[3] === 0x31
        ) {
          await writeDesignDisplayMesh(summary.id, rawMesh).catch(() => undefined);
        }
      }
      if (sidecars?.checkpointBytes && sidecars.checkpointBytes.byteLength > 0) {
        const ckpt = sidecars.checkpointBytes;
        const isGzip = ckpt.byteLength >= 2 && ckpt[0] === 0x1f && ckpt[1] === 0x8b;
        const isRawCkpt =
          ckpt.byteLength >= 4 &&
          ckpt[0] === 0x47 &&
          ckpt[1] === 0x43 &&
          ckpt[2] === 0x42 &&
          ckpt[3] === 0x31;
        if (isGzip || isRawCkpt) {
          await writeDesignCheckpoint(summary.id, ckpt).catch(() => undefined);
        }
      }
      const hasActiveLocalCam =
        summary.id === useDesignStore.getState().activeId && Boolean(loadCameraFor(summary.id));
      if (summary.camera && !hasActiveLocalCam) saveCameraFor(summary.id, summary.camera);
      saveSketchFor(summary.id, summary.sketchSession ?? null);

      dirtyContentIds.delete(summary.id);
      dirtyThumbIds.delete(summary.id);
      useDesignStore.setState((state) => {
        const existing = designById(state.index, summary.id);
        const syncedFolderId =
          state.cloudFolderAssignments[summary.id] ?? existing?.folderId ?? null;
        const localSummary: DesignSummary = {
          ...(existing ?? {}),
          id: summary.id,
          name: summary.name,
          created: summary.created,
          modified: summary.modified,
          named: summary.named,
          thumbnail: Boolean(thumbnailBlob) || Boolean(existing?.thumbnail),
          ...(syncedFolderId ? { folderId: syncedFolderId } : {}),
          ...(summary.camera ? { camera: summary.camera } : {}),
          cloudSynced: true,
          cloudVersion: summary.version,
          cloudSyncedHash: summary.contentHash,
          cloudSyncedAt: summary.updatedAt,
        };
        return {
          index: {
            ...withDesign(state.index, localSummary),
            activeId: state.activeId,
          },
          thumbTick: state.thumbTick + (thumbnailBlob ? 1 : 0),
        };
      });
      await persistIndex(useDesignStore.getState().index);
    },

    openInstalledDesign: async (id) => {
      await useDesignStore.getState().openDesign(id, { force: true, preserveFile: true });
    },

    openLocalDesign: async (id) => {
      await useDesignStore.getState().openDesign(id);
    },

    duplicateConflictCopy: async (id) => {
      const store = useDesignStore.getState();
      const source = designById(store.index, id);
      const base = `${source?.name ?? 'Design'} (conflict copy)`;
      await store.duplicateDesign(id, nextDesignName(store.index, base));
      return null;
    },

    setOpeningDesign: (name) => {
      useDesignStore.setState({ switching: name });
    },

    listUnsyncedLocalDesignIds: () => {
      return useDesignStore
        .getState()
        .index.designs.filter((d) => !d.ephemeral && !d.cloudSynced)
        .map((d) => d.id);
    },

    syncAllUnsyncedAssets: async () => {
      const mod = await import('./assetStore');
      return mod.syncAllUnsyncedAssetsToCloud();
    },
  });

  registerSidecarsPersistedHandler((id) => {
    void (async () => {
      if (pending?.id === id || writeTimer !== null) {
        await flush().catch(() => undefined);
      }
      const design = designById(useDesignStore.getState().index, id);
      if (design?.cloudSynced) {
        await useCloudStore.getState().flushDesignSync(id).catch(() => undefined);
      }
    })();
  });
}

/**
 * Reads global UI/workspace settings for `kerno-settings.json` inside a library
 * ZIP backup (theme, projection, drawer prefs, toolbar layout, ViewCube, swatches).
 * Strictly strips AI API keys so backups never leak secrets.
 */
export function readBackupPreferences(): Record<string, unknown> {
  const theme = useThemeStore.getState();
  const settings = useSettingsStore.getState();
  const design = useDesignStore.getState();
  const cleanOverrides: Record<string, string> = {};
  for (const [k, v] of Object.entries(theme.overrides)) {
    if (typeof v === 'string') cleanOverrides[k] = v;
  }
  const aiSlice = readAiSyncSlice();
  const safeAi = aiSlice
    ? { ...aiSlice, syncApiKeys: false, apiKeys: undefined }
    : undefined;
  return {
    version: 1,
    theme: { mode: theme.mode, overrides: cleanOverrides },
    projection: settings.projection,
    drawerView: design.view,
    drawerWidth: design.drawerWidth,
    gridSnap: useSketchStore.getState().gridSnap,
    ...(safeAi ? { ai: safeAi } : {}),
    workspace: useToolbarStore.getState().exportWorkspaceProfile(),
    savedAppearanceColors: useAppearanceStore.getState().savedColors,
    viewCube: settings.viewCube,
    plugins: {
      records: usePluginStore.getState().exportCloudPlugins(),
    },
  };
}

/**
 * Restores global UI/workspace settings from `kerno-settings.json` inside a
 * library ZIP backup (ignoring API keys and designFolders, which are restored from ZIP structure).
 */
export function applyBackupPreferences(raw: Record<string, unknown>): void {
  const prefs = raw as Partial<CloudPreferencesPayload>;
  if (prefs.theme && isColorMode(prefs.theme.mode)) {
    useThemeStore
      .getState()
      .applyThemeState(prefs.theme.mode, { ...(prefs.theme.overrides ?? {}) });
  }
  if (
    prefs.projection === 'isometric' ||
    prefs.projection === 'perspective' ||
    prefs.projection === 'perspective-ortho'
  ) {
    useSettingsStore.getState().applyProjection(prefs.projection);
  }
  if (prefs.drawerView === 'grid' || prefs.drawerView === 'list') {
    useDesignStore.setState({ view: prefs.drawerView });
    writePreference(DRAWER_VIEW_KEY, prefs.drawerView);
  }
  if (typeof prefs.drawerWidth === 'number' && Number.isFinite(prefs.drawerWidth)) {
    const clamped = Math.round(
      Math.min(maxDrawerWidth(), Math.max(MIN_DRAWER_WIDTH, prefs.drawerWidth)),
    );
    useDesignStore.setState({ drawerWidth: clamped });
    writePreference(DRAWER_WIDTH_KEY, String(clamped));
  }
  if (typeof prefs.gridSnap === 'boolean') {
    useSketchStore.setState({ gridSnap: prefs.gridSnap });
  }
  if (prefs.ai) {
    applyAiCloudPreferences({ ...prefs.ai, syncApiKeys: false, apiKeys: undefined });
  }
  if (prefs.workspace) {
    const clean = sanitizeWorkspaceProfile(prefs.workspace);
    if (clean) useToolbarStore.getState().setCloudProfile(clean);
  }
  if (Array.isArray(prefs.savedAppearanceColors)) {
    useAppearanceStore.getState().setSavedColorsFromCloud(prefs.savedAppearanceColors);
  }
  if (prefs.viewCube) {
    useSettingsStore.getState().applyViewCube(prefs.viewCube);
  }
  if (prefs.plugins && typeof prefs.plugins === 'object') {
    usePluginStore.getState().applyCloudPlugins(prefs.plugins);
  }
}
