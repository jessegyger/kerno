/**
 * Reactive state and auto-mirroring controller for the optional real-disk
 * local folder linked via the File System Access API.
 */
import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { serializeGcad } from '../core/document/format';
import {
  readAssetIndex,
  readAssetOriginalBytes,
  readAssetThumbnail,
  readAssetVariantSvg,
} from '../core/io/assetLibrary';
import { readDesignJson } from '../core/io/designLibrary';
import {
  clearSavedLocalFolderHandle,
  isLocalFolderSupported,
  loadSavedLocalFolderHandle,
  pickLocalFolderHandle,
  queryLocalFolderPermission,
  readLibraryFromLocalFolder,
  requestLocalFolderPermission,
  syncLibraryToLocalFolder,
} from '../core/io/localFolderSync';
import { importAssetFromArchive, useAssetStore } from './assetStore';
import { useDesignStore } from './designStore';

export type LocalFolderStatus =
  | 'unlinked'
  | 'needs-permission'
  | 'connected'
  | 'syncing'
  | 'error';

export interface LocalFolderMigrationSummary {
  folderName: string;
  restoredDesigns: number;
  restoredAssets: number;
  syncedDesigns: number;
  syncedAssets: number;
  folderCount: number;
}

interface LocalFolderState {
  supported: boolean;
  status: LocalFolderStatus;
  folderName: string | null;
  lastSyncedAt: string | null;
  lastCounts: { designs: number; folders: number; assets: number } | null;
  error: string | null;

  init: () => Promise<void>;
  linkFolder: () => Promise<LocalFolderMigrationSummary | null>;
  reconnectFolder: () => Promise<LocalFolderMigrationSummary | null>;
  syncNow: () => Promise<void>;
  unlinkFolder: () => Promise<void>;
}

let activeHandle: FileSystemDirectoryHandle | null = null;
let mirrorTimer: number | null = null;
let syncInFlight: Promise<void> | null = null;
let initialized = false;
let suppressAutoMirror = false;

if (typeof window !== 'undefined') {
  window.addEventListener('kerno:library-changed', () => {
    if (!suppressAutoMirror) scheduleLocalFolderMirror();
  });
}

async function ensureFolderPathInDesignStore(segments: string[]): Promise<string | null> {
  let parentId: string | null = null;
  for (const seg of segments) {
    const folders = useDesignStore.getState().index.folders ?? [];
    const existing = folders.find(
      (f) =>
        (f.parentId ?? null) === parentId &&
        f.name.trim().toLowerCase() === seg.trim().toLowerCase(),
    );
    if (existing) {
      parentId = existing.id;
    } else {
      const created = await useDesignStore.getState().createFolder(seg, parentId);
      parentId = created.id;
    }
  }
  return parentId;
}

async function runTwoWaySync(
  handle: FileSystemDirectoryHandle,
  opts?: { restoreFirst?: boolean },
): Promise<LocalFolderMigrationSummary> {
  let restoredDesigns = 0;
  let restoredAssets = 0;

  if (opts?.restoreFirst) {
    suppressAutoMirror = true;
    try {
      const parsed = await readLibraryFromLocalFolder(handle);
      for (const segs of parsed.folderPaths) {
        await ensureFolderPathInDesignStore(segs);
      }
      for (const item of parsed.designs) {
        const folderId = await ensureFolderPathInDesignStore(item.folderPath);
        const res = await useDesignStore.getState().importDesignToLibrary(item.doc, folderId);
        if (!res.skippedDuplicate) restoredDesigns += 1;
      }
      for (const asset of parsed.assets) {
        const res = await importAssetFromArchive(asset);
        if (!res.skippedDuplicate) restoredAssets += 1;
      }
    } finally {
      suppressAutoMirror = false;
    }
  }

  const designState = useDesignStore.getState();
  const assetStore = useAssetStore.getState();
  const assetIndex = assetStore.ready ? assetStore.index : await readAssetIndex();

  const synced = await syncLibraryToLocalFolder(
    handle,
    designState.index,
    async (id) => {
      if (id === designState.activeId) {
        return serializeGcad(useDocumentStore.getState().document);
      }
      return readDesignJson(id);
    },
    assetIndex && assetIndex.assets.length > 0
      ? {
          index: assetIndex,
          readOriginalBytes: readAssetOriginalBytes,
          readThumbnailBytes: async (id) => {
            const blob = await readAssetThumbnail(id);
            return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
          },
          readVariantSvg: readAssetVariantSvg,
        }
      : null,
  );

  return {
    folderName: handle.name,
    restoredDesigns,
    restoredAssets,
    syncedDesigns: synced.designCount,
    syncedAssets: synced.assetCount,
    folderCount: synced.folderCount,
  };
}

/**
 * Debounced background mirror to the linked local folder. Safe to call after
 * any design save, folder mutation, or asset change; no-op when unlinked.
 */
export function scheduleLocalFolderMirror(delayMs = 1200): void {
  if (!activeHandle) return;
  const status = useLocalFolderStore.getState().status;
  if (status !== 'connected' && status !== 'syncing') return;
  if (mirrorTimer !== null) window.clearTimeout(mirrorTimer);
  mirrorTimer = window.setTimeout(() => {
    mirrorTimer = null;
    void useLocalFolderStore.getState().syncNow();
  }, delayMs);
}

export const useLocalFolderStore = create<LocalFolderState>((set, get) => ({
  supported: isLocalFolderSupported(),
  status: 'unlinked',
  folderName: null,
  lastSyncedAt: null,
  lastCounts: null,
  error: null,

  init: async () => {
    if (initialized) return;
    initialized = true;
    const supported = isLocalFolderSupported();
    if (!supported) {
      set({ supported: false, status: 'unlinked' });
      return;
    }
    const saved = await loadSavedLocalFolderHandle();
    if (!saved) {
      set({ supported: true, status: 'unlinked', folderName: null });
      return;
    }
    activeHandle = saved;
    const perm = await queryLocalFolderPermission(saved);
    if (perm === 'granted') {
      set({ supported: true, status: 'connected', folderName: saved.name, error: null });
      // Silently restore any new disk files and mirror OPFS in background
      void (async () => {
        try {
          set({ status: 'syncing' });
          const summary = await runTwoWaySync(saved, { restoreFirst: true });
          set({
            status: 'connected',
            lastSyncedAt: new Date().toISOString(),
            lastCounts: {
              designs: summary.syncedDesigns,
              folders: summary.folderCount,
              assets: summary.syncedAssets,
            },
            error: null,
          });
        } catch (err) {
          set({
            status: 'error',
            error: err instanceof Error ? err.message : 'Local folder sync failed.',
          });
        }
      })();
    } else {
      set({
        supported: true,
        status: 'needs-permission',
        folderName: saved.name,
        error: null,
      });
    }
  },

  linkFolder: async () => {
    const handle = await pickLocalFolderHandle();
    if (!handle) return null;
    activeHandle = handle;
    set({ status: 'syncing', folderName: handle.name, error: null });
    try {
      const summary = await runTwoWaySync(handle, { restoreFirst: true });
      set({
        status: 'connected',
        folderName: handle.name,
        lastSyncedAt: new Date().toISOString(),
        lastCounts: {
          designs: summary.syncedDesigns,
          folders: summary.folderCount,
          assets: summary.syncedAssets,
        },
        error: null,
      });
      return summary;
    } catch (err) {
      set({
        status: 'error',
        error: err instanceof Error ? err.message : 'Could not sync to local folder.',
      });
      throw err;
    }
  },

  reconnectFolder: async () => {
    const handle = activeHandle ?? (await loadSavedLocalFolderHandle());
    if (!handle) return get().linkFolder();
    activeHandle = handle;
    const perm = await requestLocalFolderPermission(handle);
    if (perm !== 'granted') {
      set({
        status: 'needs-permission',
        folderName: handle.name,
        error: 'Permission was not granted for that folder.',
      });
      return null;
    }
    set({ status: 'syncing', folderName: handle.name, error: null });
    try {
      const summary = await runTwoWaySync(handle, { restoreFirst: true });
      set({
        status: 'connected',
        folderName: handle.name,
        lastSyncedAt: new Date().toISOString(),
        lastCounts: {
          designs: summary.syncedDesigns,
          folders: summary.folderCount,
          assets: summary.syncedAssets,
        },
        error: null,
      });
      return summary;
    } catch (err) {
      set({
        status: 'error',
        error: err instanceof Error ? err.message : 'Could not sync to local folder.',
      });
      throw err;
    }
  },

  syncNow: async () => {
    if (!activeHandle) return;
    if (syncInFlight) return syncInFlight;
    const handle = activeHandle;
    const run = (async () => {
      set({ status: 'syncing', error: null });
      try {
        const summary = await runTwoWaySync(handle, { restoreFirst: false });
        set({
          status: 'connected',
          lastSyncedAt: new Date().toISOString(),
          lastCounts: {
            designs: summary.syncedDesigns,
            folders: summary.folderCount,
            assets: summary.syncedAssets,
          },
          error: null,
        });
      } catch (err) {
        set({
          status: 'error',
          error: err instanceof Error ? err.message : 'Could not write to local folder.',
        });
      } finally {
        syncInFlight = null;
      }
    })();
    syncInFlight = run;
    return run;
  },

  unlinkFolder: async () => {
    if (mirrorTimer !== null) {
      window.clearTimeout(mirrorTimer);
      mirrorTimer = null;
    }
    activeHandle = null;
    await clearSavedLocalFolderHandle();
    set({
      status: 'unlinked',
      folderName: null,
      lastSyncedAt: null,
      lastCounts: null,
      error: null,
    });
  },
}));
