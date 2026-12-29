/**
 * Reactive state and auto-mirroring controller for the optional real-disk
 * local folder linked via the File System Access API.
 */
import { create } from 'zustand';
import { apiGetCloudDesign } from '../cloud/client';
import { useCloudStore } from '../cloud/cloudStore';
import { localCopyDocumentJson } from '../cloud/localCopy';
import { CLOUD_SYNC_BUILD_ENABLED } from '../cloud/plans';
import { useDocumentStore } from '../core/commands/store';
import { serializeGcad } from '../core/document/format';
import {
  readAssetIndex,
  readAssetOriginalBytes,
  readAssetThumbnail,
  readAssetVariantSvg,
} from '../core/io/assetLibrary';
import {
  readDesignJson,
  readDesignThumbnail,
  withDesign,
  writeDesignJson,
  writeDesignThumbnail,
  writeLibraryIndex,
  type DesignSummary,
} from '../core/io/designLibrary';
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
import { applyBackupPreferences, readBackupPreferences, useDesignStore } from './designStore';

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
  syncNow: (opts?: { includeCloud?: boolean }) => Promise<void>;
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

/**
 * Downloads any cloud-only designs and cloud-only assets into local OPFS once
 * (when signed in) so Export ZIP and Link Local Disk Folder back up 100% of
 * the user's library across devices. Already-local items are skipped.
 */
export async function hydrateCloudLibraryForBackup(): Promise<{
  downloadedDesigns: number;
  downloadedAssets: number;
}> {
  if (!CLOUD_SYNC_BUILD_ENABLED) return { downloadedDesigns: 0, downloadedAssets: 0 };
  const cloudState = useCloudStore.getState();
  if (!cloudState.user) return { downloadedDesigns: 0, downloadedAssets: 0 };

  let downloadedDesigns = 0;
  let downloadedAssets = 0;

  suppressAutoMirror = true;
  try {
    // 1. Download cloud-only designs without switching the active viewport tab
    const localDesignIds = new Set(useDesignStore.getState().index.designs.map((d) => d.id));
    const missingCloudDesigns = cloudState.cloudDesigns.filter((c) => !localDesignIds.has(c.id));
    for (const remote of missingCloudDesigns) {
      try {
        const res = await apiGetCloudDesign(remote.id);
        const json = localCopyDocumentJson(remote.id, res.documentJson);
        await writeDesignJson(remote.id, json);
        let hasThumb = false;
        if (remote.hasThumbnail && typeof fetch !== 'undefined') {
          try {
            const thumbResp = await fetch(
              `/api/sync/designs/${encodeURIComponent(remote.id)}/thumbnail?v=${remote.version}`,
              { credentials: 'include' },
            );
            if (thumbResp.ok) {
              const thumbBlob = await thumbResp.blob();
              if (thumbBlob.size > 0) {
                await writeDesignThumbnail(remote.id, thumbBlob);
                hasThumb = true;
              }
            }
          } catch {
            // Non-fatal
          }
        }
        const syncedFolderId = useDesignStore.getState().cloudFolderAssignments[remote.id] ?? null;
        const localSummary: DesignSummary = {
          id: remote.id,
          name: remote.name,
          created: remote.created,
          modified: remote.modified,
          named: remote.named,
          thumbnail: hasThumb,
          ...(syncedFolderId ? { folderId: syncedFolderId } : {}),
          ...(remote.camera ? { camera: remote.camera } : {}),
          cloudSynced: true,
          cloudVersion: remote.version,
          cloudSyncedHash: remote.contentHash,
          cloudSyncedAt: remote.updatedAt,
        };
        useDesignStore.setState((state) => ({
          index: {
            ...withDesign(state.index, localSummary),
            activeId: state.activeId,
            openTabIds: state.openTabIds,
          },
          thumbTick: state.thumbTick + (hasThumb ? 1 : 0),
        }));
        downloadedDesigns += 1;
      } catch {
        // Non-fatal: skip individual failed cloud design and continue backing up the rest
      }
    }
    if (downloadedDesigns > 0) {
      await writeLibraryIndex(useDesignStore.getState().index).catch(() => undefined);
    }

    // 2. Refresh cloud assets list and download any cloud-only assets into OPFS
    const assetStore = useAssetStore.getState();
    if (!assetStore.ready) await assetStore.init();
    await useAssetStore.getState().refreshCloudAssets().catch(() => undefined);
    const localAssetIds = new Set(useAssetStore.getState().index.assets.map((a) => a.id));
    const missingCloudAssets = useAssetStore
      .getState()
      .cloudAssets.filter((c) => !localAssetIds.has(c.id));
    for (const remoteAsset of missingCloudAssets) {
      try {
        await useAssetStore.getState().downloadCloudAsset(remoteAsset);
        downloadedAssets += 1;
      } catch {
        // Non-fatal: continue with remaining assets
      }
    }
  } finally {
    suppressAutoMirror = false;
  }

  return { downloadedDesigns, downloadedAssets };
}

async function runTwoWaySync(
  handle: FileSystemDirectoryHandle,
  opts?: { restoreFirst?: boolean; includeCloud?: boolean },
): Promise<LocalFolderMigrationSummary> {
  let restoredDesigns = 0;
  let restoredAssets = 0;

  if (opts?.includeCloud !== false) {
    await hydrateCloudLibraryForBackup();
  }

  if (opts?.restoreFirst) {
    suppressAutoMirror = true;
    try {
      const parsed = await readLibraryFromLocalFolder(handle);
      for (const segs of parsed.folderPaths) {
        await ensureFolderPathInDesignStore(segs);
      }
      for (const item of parsed.designs) {
        const folderId = await ensureFolderPathInDesignStore(item.folderPath);
        const res = await useDesignStore
          .getState()
          .importDesignToLibrary(item.doc, folderId, item.thumbnailBytes);
        if (!res.skippedDuplicate) restoredDesigns += 1;
      }
      for (const asset of parsed.assets) {
        const res = await importAssetFromArchive(asset);
        if (!res.skippedDuplicate) restoredAssets += 1;
      }
      if (parsed.settings) {
        applyBackupPreferences(parsed.settings);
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
    async (id) => {
      const blob = await readDesignThumbnail(id);
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    },
    readBackupPreferences,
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
    void useLocalFolderStore.getState().syncNow({ includeCloud: false });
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
    // Wait for designStore OPFS index to finish loading before checking/syncing the local folder
    if (!useDesignStore.getState().ready) {
      await new Promise<void>((resolve) => {
        const unsub = useDesignStore.subscribe((state) => {
          if (state.ready) {
            unsub();
            resolve();
          }
        });
        if (useDesignStore.getState().ready) {
          unsub();
          resolve();
        }
      });
    }
    const saved = await loadSavedLocalFolderHandle();
    if (!saved) {
      set({ supported: true, status: 'unlinked', folderName: null });
      return;
    }
    activeHandle = saved;
    const perm = await queryLocalFolderPermission(saved);
    if (perm === 'granted') {
      const hasLocalDesigns = useDesignStore
        .getState()
        .index.designs.some((d) => !d.ephemeral);
      set({
        supported: true,
        status: 'connected',
        folderName: saved.name,
        lastCounts: {
          designs: useDesignStore.getState().index.designs.filter((d) => !d.ephemeral).length,
          folders: (useDesignStore.getState().index.folders ?? []).length,
          assets: useAssetStore.getState().index.assets.length,
        },
        error: null,
      });
      // Only auto-restore on startup if OPFS is empty (e.g. after clearing browser history).
      // Otherwise stay quietly connected without rewriting or duplicating on every refresh.
      if (!hasLocalDesigns) {
        void (async () => {
          try {
            set({ status: 'syncing' });
            const summary = await runTwoWaySync(saved, { restoreFirst: true, includeCloud: false });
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
      }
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

  syncNow: async (opts) => {
    if (!activeHandle) return;
    if (syncInFlight) return syncInFlight;
    const handle = activeHandle;
    const run = (async () => {
      set({ status: 'syncing', error: null });
      try {
        const summary = await runTwoWaySync(handle, {
          restoreFirst: false,
          includeCloud: opts?.includeCloud ?? true,
        });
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
