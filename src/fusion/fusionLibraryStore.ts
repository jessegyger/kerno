/**
 * Zustand store for My Fusion Library:
 * - Connects to FusionKernoBridge (127.0.0.1:8765) for full hub scanning & multi-format exports
 * - Persists files & metadata locally on disk (bridge -> ~/kerno-fusion-library/)
 *   AND mirrors into browser OPFS (`fusion-library/`) for completely offline browsing & import.
 */

import { create } from 'zustand';
import {
  bridgeHealth,
  bridgeLibrary,
  bridgeLibraryCancel,
  bridgeLibraryDelete,
  bridgeLibraryExport,
  bridgeLibraryFile,
  bridgeLibraryJob,
  bridgeLibraryOpenFolder,
  bridgeLibraryOpenInFusion,
  bridgeLibraryPickDir,
  bridgeLibrarySavePreviewMesh,
  bridgeLibrarySaveThumbnail,
  bridgeLibraryScan,
  bridgeLibrarySetDir,
  DEFAULT_BRIDGE_URL,
  LIBRARY_FORMAT_META,
  setBridgeToken,
  type LibraryDesignEntry,
  type LibraryDesignMeta,
  type LibraryExportFormat,
  type LibraryIndex,
  type LibraryJob,
} from './bridge';
import {
  allowLocalBridgeAccess,
  isLocalBridgeAccessAllowed,
  isPrivateNetworkBridgeUrl,
} from './localBridgeAccess';
import { loadWalkResults, syncWalkResultsFromLibrary, type LibraryWalkRecord } from './walkResultsStore';
import {
  clearOpfsLibraryCache,
  deleteOpfsLibraryDesign,
  emptyLibraryIndex,
  getLocalDiskThumbUrl,
  importLibraryFolderFiles,
  isDirectoryLinkSupported,
  pickLinkedLibraryDir,
  isLocalDiskLibraryAvailable,
  openLocalDiskLibraryDir,
  pickLocalDiskLibraryDir,
  readLocalDiskLibraryIndex,
  readOpfsLibraryFile,
  readOpfsLibraryIndex,
  reconnectLinkedLibraryDir,
  recomputeLibraryIndex,
  setLocalDiskLibraryDir,
  tryAutoActivateLinkedLibraryDir,
  unlinkLibraryDir,
  writeOpfsLibraryFile,
  writeOpfsLibraryIndex,
} from './fusionLibraryStorage';
import { useFusionImportStore } from './importSession';
import {
  assessLibraryImport,
  verifyDownloadedCloudFile,
} from './libraryImportStatus';
import {
  cloudSummaryToLibraryEntry,
  deleteCloudFusionDesign,
  downloadCloudFusionFile,
  fetchCloudFusionLibrary,
  isCloudSyncableFilename,
  putCloudFusionFile,
  putCloudFusionMeta,
  sha256Bytes,
  wipeCloudFusionLibrary,
} from '../cloud/fusionLibraryCloud';
import {
  type CloudFusionDesignSummary,
  type CloudFusionLibraryUsage,
  type FusionLibraryCloudFilename,
} from '../cloud/plans';
import { useCloudStore } from '../cloud/cloudStore';
import { useDesignStore } from '../session/designStore';
import { computeDocumentRecipeHash } from '../session/meshCache';
import { useDocumentStore } from '../core/commands/store';
import { downloadBytes, sanitizeFileName } from '../core/io/fileActions';
import { exportSolidsToBinaryStl } from '../core/io/stl';
import {
  boundsFromRawBbox,
  computeSolidBounds,
  partitionInitialSolidIndices,
  type RawBbox,
} from './bodyMatch';
import {
  decodePreviewMeshArchive,
  encodePreviewMeshArchive,
} from './previewMeshCodec';
import {
  exportImportedBodyFile,
  useKernelStore,
  type TessellatedSolid,
} from '../kernel/client';
import {
  abortActivePreview,
  createEmptyPlaceholder,
  isPreviewAbortError,
  openStepPreviewStreaming,
  tessellateStepIndicesStreaming,
  type PreviewProgressInfo,
} from '../kernel/previewClient';
import { bytesToBase64 } from '../session/assetStore';
import { closeAllTools } from '../session/toolCoordinator';

const BRIDGE_URL_KEY = 'gcad.fusion.libraryBridgeUrl';
const BRIDGE_TOKEN_KEY = 'gcad.fusion.token';
const AUTO_CLOUD_SYNC_KEY = 'gcad.fusionLib.autoCloudSync';
const WALK_TIMELINE_KEY = 'gcad.fusionLib.walkTimeline';
const HIDDEN_SCAN_KEYS_KEY = 'gcad.fusionLib.hiddenScanKeys';
const DEFAULT_LIBRARY_BRIDGE_URL = 'http://127.0.0.1:8766';

function readStoredKeyList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
  } catch {
    return [];
  }
}

function writeStoredKeyList(key: string, values: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(new Set(values))));
  } catch {
    // ignore storage quota errors
  }
}

function clearExportedFields(entry: LibraryDesignEntry): LibraryDesignEntry {
  return {
    ...entry,
    files: {},
    stepBytes: 0,
    metaBytes: 0,
    totalBytes: 0,
    hasStep: false,
    hasManifest: false,
    hasDump: false,
    hasThumb: false,
    hasPreviewMesh: false,
    exportedAt: null,
    manifestAt: null,
    dumpAt: null,
    dumpVersion: null,
    exportedVersion: undefined,
    exportedUpdated: undefined,
    needsUpdate: false,
    lastError: null,
    warnings: [],
  };
}

const LAN_BRIDGE_PROXY_PATH = '/__kerno_fusion_bridge';

function lanBridgeProxyUrl(): string | null {
  if (typeof window === 'undefined' || !window.location?.origin) return null;
  const host = window.location.hostname || '';
  if (!host || host === 'mycad.space' || host.endsWith('.mycad.space')) return null;
  if (!window.location.origin.startsWith('http')) return null;
  return `${window.location.origin}${LAN_BRIDGE_PROXY_PATH}`;
}

function isRemoteLanClient(): boolean {
  if (typeof window === 'undefined' || !window.location?.hostname) return false;
  const host = window.location.hostname;
  return (
    host !== 'localhost' &&
    host !== '127.0.0.1' &&
    host !== '::1' &&
    host !== 'mycad.space' &&
    !host.endsWith('.mycad.space')
  );
}

function readStoredLibraryUrl(): string {
  const proxy = lanBridgeProxyUrl();
  try {
    const raw = localStorage.getItem(BRIDGE_URL_KEY)?.trim() || '';
    if (isRemoteLanClient() && proxy && (!raw || raw.startsWith('http://127.0.0.1') || raw.startsWith('http://localhost'))) {
      return proxy;
    }
    if (!raw || raw === DEFAULT_BRIDGE_URL || raw === 'http://localhost:8765') {
      return DEFAULT_LIBRARY_BRIDGE_URL;
    }
    return raw;
  } catch {
    return isRemoteLanClient() && proxy ? proxy : DEFAULT_LIBRARY_BRIDGE_URL;
  }
}

function readStored(key: string, fallback = ''): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string): void {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Private browsing or node test.
  }
}

function bytesToDataUrl(bytes: Uint8Array, mime = 'image/png'): string {
  const b64 = bytesToBase64(bytes);
  return `data:${mime};base64,${b64}`;
}

function bytesToThumbUrl(bytes: Uint8Array, mime = 'image/png'): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return URL.createObjectURL(new Blob([copy], { type: mime }));
  }
  return bytesToDataUrl(bytes, mime);
}

async function blobToBase64(blob: Blob): Promise<{ bytes: Uint8Array; base64: string }> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { bytes, base64: bytesToBase64(bytes) };
}

export type LibraryFilter =
  | 'all'
  | 'has-step'
  | 'has-manifest'
  | 'no-manifest'
  | 'not-exported'
  | 'needs-update'
  | 'walk-clean'
  | 'walk-issues'
  | 'incomplete'
  | 'errors'
  | 'open'
  | 'cloud-synced';

export type LibrarySort =
  | 'name'
  | 'created'
  | 'updated'
  | 'step-size'
  | 'total-size'
  | 'body-count'
  | 'project'
  | 'cloud-synced';

export interface FusionCloudSyncJob {
  active: boolean;
  mode: 'upload' | 'download' | 'delete';
  done: number;
  total: number;
  currentKey: string | null;
  currentName: string;
  currentFile?: string;
  bytesTransferred: number;
  uploadedFiles: number;
  skippedFiles: number;
  downloadedFiles: number;
  cancelled: boolean;
  error: string | null;
  finishedMessage: string | null;
}

export interface ExportProgressItem {
  key: string;
  name: string;
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  percent: number;
  message: string;
  startedAt?: number;
  finishedAt?: number;
}

export interface FusionLibraryState {
  ready: boolean;
  open: boolean;
  bridgeUrl: string;
  token: string;
  connected: boolean;
  connecting: boolean;
  bridgeBuild: string | null;
  statusMessage: string | null;
  errorMessage: string | null;

  library: LibraryIndex;
  walkResults: Record<string, LibraryWalkRecord>;
  search: string;
  filter: LibraryFilter;
  sortBy: LibrarySort;
  sortDir: 'asc' | 'desc';
  projectFilter: string;

  selectedKeys: string[];
  hiddenFromScanKeys: string[];
  activeKey: string | null;
  activeMeta: LibraryDesignMeta | null;
  loadingDetail: boolean;
  activeSolids: TessellatedSolid[] | null;
  activeSolidBboxes: (RawBbox | null)[] | null;
  tessellatedSolidIndices: number[];
  previewLoading: boolean;
  previewProgress: PreviewProgressInfo | null;
  previewError: string | null;
  thumbs: Record<string, string>;

  formats: LibraryExportFormat[];
  walkTimeline: boolean;
  overwrite: boolean;
  job: LibraryJob | null;
  exportItems: ExportProgressItem[];
  refreshingLibrary: boolean;
  thumbBatchProgress: { done: number; total: number; currentName?: string } | null;

  cloudPanelOpen: boolean;
  cloudLoading: boolean;
  cloudError: string | null;
  cloudR2Configured: boolean;
  cloudDesigns: Record<string, CloudFusionDesignSummary>;
  cloudUsage: CloudFusionLibraryUsage | null;
  cloudSyncJob: FusionCloudSyncJob | null;
  autoCloudSync: boolean;

  linkedFolderName: string | null;
  linkedFolderActive: boolean;
  linkedFolderNeedsPermission: boolean;

  openPage: () => Promise<void>;
  closePage: () => void;
  setCloudPanelOpen: (open: boolean) => void;
  setAutoCloudSync: (enabled: boolean) => void;
  refreshCloudLibrary: (opts?: { silent?: boolean }) => Promise<void>;
  syncKeysToCloud: (keys: string[]) => Promise<void>;
  downloadKeysFromCloud: (keys: string[]) => Promise<void>;
  /** Finish an incomplete import (resume download / upload / export / update). */
  resumeIncompleteImport: (key: string) => Promise<void>;
  deleteKeysFromCloud: (keys: string[]) => Promise<void>;
  wipeCloudLibrary: () => Promise<void>;
  cancelCloudSync: () => void;
  setBridgeUrl: (url: string) => void;
  setToken: (token: string) => void;
  setSearch: (search: string) => void;
  setFilter: (filter: LibraryFilter) => void;
  setSort: (sortBy: LibrarySort) => void;
  setProjectFilter: (project: string) => void;
  toggleFormat: (fmt: LibraryExportFormat) => void;
  setWalkTimeline: (walk: boolean) => void;
  setOverwrite: (overwrite: boolean) => void;

  toggleSelectKey: (key: string) => void;
  selectKeys: (keys: string[]) => void;
  clearSelection: () => void;

  connect: (opts?: { silent?: boolean }) => Promise<boolean>;
  refreshFromBridge: () => Promise<void>;
  refreshLibrary: () => Promise<void>;
  scanAllDesigns: () => Promise<void>;
  exportKeys: (
    keys: string[],
    overrideOpts?: {
      formats?: LibraryExportFormat[];
      walkTimeline?: boolean;
      overwrite?: boolean;
    },
  ) => Promise<void>;
  cancelActiveJob: () => Promise<void>;
  selectDesign: (key: string | null) => Promise<void>;
  cancelPreview: () => void;
  ensureSolidsTessellated: (key: string, solidIndices: number[]) => Promise<void>;

  loadFileBytes: (key: string, filename: string) => Promise<Uint8Array>;
  loadThumb: (key: string) => Promise<string | null>;
  prioritizeThumbs: (keys: string[]) => void;
  saveThumbnail: (key: string, blob: Blob) => Promise<void>;
  savePreviewMesh: (key: string, meshBytes: Uint8Array) => Promise<void>;
  setThumbBatchProgress: (
    progress: { done: number; total: number; currentName?: string } | null,
  ) => void;
  downloadFile: (key: string, filename: string) => Promise<void>;
  downloadAllDesignFiles: (key: string) => Promise<void>;
  downloadBodyFile: (
    key: string,
    bodyIndex: number,
    bodyName: string,
    format: 'step' | 'stl',
  ) => Promise<void>;
  openInFusionImport: (key: string) => Promise<void>;
  openInFusionApp: (key: string) => Promise<void>;
  insertStepIntoWorkspace: (key: string, visibleSolidIndices?: number[]) => Promise<void>;
  createNewDesignWithVisible: (key: string, visibleSolidIndices?: number[]) => Promise<void>;
  insertBodyIntoWorkspace: (key: string, bodyIndex: number, bodyName: string) => Promise<void>;
  deleteDesigns: (keys: string[]) => Promise<void>;
  removeFromScanList: (keys: string[]) => Promise<void>;
  /** Delete any local files AND remove/hide the design completely from the library list. */
  removeDesignsFromLibrary: (keys: string[]) => Promise<void>;
  /** Un-hide designs previously removed from the library list. */
  restoreHiddenDesigns: () => void;
  importLocalFolder: (files: FileList | File[]) => Promise<void>;
  linkLocalLibraryFolder: () => Promise<void>;
  reconnectLocalLibraryFolder: () => Promise<void>;
  unlinkLocalLibraryFolder: () => Promise<void>;
  clearBrowserLibraryCache: () => Promise<void>;
  changeBridgeLibraryDir: (manualPath?: string) => Promise<void>;
  openLibraryFolder: () => Promise<void>;
  exportAllDesignsToFolder: () => Promise<void>;
  clearMessages: () => void;
}

interface CachedPreviewSession {
  solids: TessellatedSolid[];
  solidBboxes: (RawBbox | null)[];
  tessellatedIndices: Set<number>;
  fromFusion: boolean;
  stepBase64?: string;
}

const MAX_PREVIEW_SESSION_CACHE = 8;
const previewSessionCache = new Map<string, CachedPreviewSession>();

function putPreviewSessionCache(cacheKey: string, entry: CachedPreviewSession): void {
  if (previewSessionCache.has(cacheKey)) previewSessionCache.delete(cacheKey);
  previewSessionCache.set(cacheKey, entry);
  while (previewSessionCache.size > MAX_PREVIEW_SESSION_CACHE) {
    const oldest = previewSessionCache.keys().next().value;
    if (oldest !== undefined) previewSessionCache.delete(oldest);
    else break;
  }
}

let pollTimer: ReturnType<typeof setTimeout> | null = null;

function stopPolling(): void {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function alternateBridgeUrl(url: string): string | null {
  if (url.includes(':8765')) return 'http://127.0.0.1:8766';
  if (url.includes('127.0.0.1')) return url.replace('127.0.0.1', 'localhost');
  if (url.includes('localhost')) return url.replace('localhost', '127.0.0.1');
  return null;
}

let cloudSyncCancelRequested = false;
let exportQueueCancelRequested = false;
let activeBridgeJobId: string | null = null;
let lastExportSubmittedKeys: string[] = [];
let lastExportWasOverwrite = false;
const autoCloudSyncQueue = new Set<string>();
const opfsSyncInFlight = new Set<string>();
const pendingDeletedKeys = new Set<string>();
let cloudRefreshInFlight: Promise<void> | null = null;

export const useFusionLibraryStore = create<FusionLibraryState>((set, get) => {
  function canUseOpfs(): boolean {
    return typeof navigator !== 'undefined' && Boolean(navigator.storage?.getDirectory);
  }

  async function renderThumbnailFromEntry(
    key: string,
    entry: LibraryDesignEntry,
  ): Promise<boolean> {
    if (typeof document === 'undefined') return false;
    let itemMeta: LibraryDesignMeta | null = null;
    if (entry.files?.['meta.json'] || get().connected) {
      try {
        const metaBytes = await get().loadFileBytes(key, 'meta.json');
        itemMeta = JSON.parse(new TextDecoder().decode(metaBytes)) as LibraryDesignMeta;
      } catch {
        itemMeta = null;
      }
    }

    let solids: TessellatedSolid[] | null = null;
    let solidBboxes: (RawBbox | null)[] | null = null;
    const expectedTag = `${entry.exportedAt ?? ''}:${entry.stepBytes}`;

    if (entry.hasPreviewMesh || entry.files?.['preview.gmesh']) {
      try {
        const gmeshBytes = await get().loadFileBytes(key, 'preview.gmesh');
        const decoded = decodePreviewMeshArchive(gmeshBytes);
        if (
          decoded &&
          decoded.solids.some((s) => s.faces.length > 0 || s.edges.length > 0) &&
          (!entry.exportedAt || !decoded.tag || decoded.tag === expectedTag)
        ) {
          solids = decoded.solids;
          solidBboxes = decoded.solidBboxes;
        }
      } catch {
        // Fall back to STEP worker when preview.gmesh is missing or stale.
      }
    }

    if (!solids && entry.hasStep) {
      const bytes = await get().loadFileBytes(key, 'model.step');
      const { previewImportFileViaPreviewWorker } = await import('../kernel/previewClient');
      solids = await previewImportFileViaPreviewWorker(
        `${sanitizeFileName(entry.name || key)}.step`,
        bytesToBase64(bytes),
        {
          metaBodies: itemMeta?.bodies,
          allBodiesExported: Boolean(itemMeta?.allBodiesExported ?? entry.allBodiesExported),
        },
      );
    }

    if (!solids || solids.length === 0) return false;
    const solidBounds = computeSolidBounds(solids, solidBboxes);
    const { initialVisibleIndices } = partitionInitialSolidIndices(
      itemMeta?.bodies,
      solidBounds,
      Boolean(itemMeta?.allBodiesExported ?? entry.allBodiesExported),
    );
    const visibleSolids =
      initialVisibleIndices.length > 0
        ? initialVisibleIndices
            .map((sIdx) => solids![sIdx])
            .filter((s): s is TessellatedSolid => Boolean(s))
        : [];
    const { renderSolidsToPngBlob } = await import('../ui/PartPreviewCanvas');
    const blob = await renderSolidsToPngBlob(visibleSolids.length > 0 ? visibleSolids : solids);
    if (!blob) return false;
    await get().saveThumbnail(key, blob);
    return true;
  }

  async function cacheDesignFilesToOpfs(key: string): Promise<void> {
    if (!canUseOpfs() || !get().connected || opfsSyncInFlight.has(key)) return;
    const entry = get().library.designs[key];
    if (!entry) return;
    opfsSyncInFlight.add(key);
    try {
      for (const fname of ['meta.json', 'preview.gmesh', 'model.step', 'manifest.json', 'thumb.png']) {
        const rec = entry.files?.[fname];
        if (!rec || rec.size <= 0) continue;
        try {
          await get().loadFileBytes(key, fname);
        } catch {
          // Non-fatal; individual files retry on open.
        }
      }
    } finally {
      opfsSyncInFlight.delete(key);
    }
  }

  async function postExportCacheAndScreenshots(
    keys: string[],
    forceThumbRefresh: boolean,
  ): Promise<void> {
    const uniqueKeys = Array.from(new Set(keys)).filter((k) => {
      const entry = get().library.designs[k];
      return Boolean(
        entry &&
          !entry.lastError &&
          (entry.hasStep || entry.hasPreviewMesh || Object.keys(entry.files ?? {}).length > 0),
      );
    });
    if (uniqueKeys.length === 0) return;

    if (canUseOpfs()) {
      for (const k of uniqueKeys) {
        await cacheDesignFilesToOpfs(k);
      }
    }

    if (typeof document === 'undefined') return;
    const thumbTargets = uniqueKeys.filter((k) => {
      const entry = get().library.designs[k];
      if (!entry || (!entry.hasStep && !entry.hasPreviewMesh)) return false;
      return forceThumbRefresh || !entry.hasThumb || !get().thumbs[k];
    });
    if (thumbTargets.length === 0) return;

    set({ thumbBatchProgress: { done: 0, total: thumbTargets.length } });
    for (let i = 0; i < thumbTargets.length; i += 1) {
      const k = thumbTargets[i]!;
      const entry = get().library.designs[k];
      if (!entry) continue;
      set({
        thumbBatchProgress: {
          done: i,
          total: thumbTargets.length,
          currentName: entry.name || k,
        },
      });
      try {
        await renderThumbnailFromEntry(k, entry);
      } catch {
        // Non-fatal; keep remaining screenshots moving.
      }
      set({
        thumbBatchProgress: {
          done: i + 1,
          total: thumbTargets.length,
          currentName: entry.name || k,
        },
      });
    }
    set({ thumbBatchProgress: null });
  }

  async function backfillExportedOpfsFromBridge(index: LibraryIndex): Promise<void> {
    if (!canUseOpfs() || !get().connected) return;
    const candidates = Object.values(index.designs).filter(
      (d) => d.hasStep || d.hasPreviewMesh,
    );
    for (const d of candidates) {
      if (!get().connected || !get().open) break;
      const activeJob = get().job;
      if (activeJob && (activeJob.state === 'queued' || activeJob.state === 'running')) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      await cacheDesignFilesToOpfs(d.key);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  function queueAutoCloudSync(keys: string[]): void {
    if (!get().autoCloudSync || !useCloudStore.getState().allowance.fusionLibraryEnabled) return;
    let added = false;
    for (const k of keys) {
      if (k && !pendingDeletedKeys.has(k) && get().library.designs[k]) {
        autoCloudSyncQueue.add(k);
        added = true;
      }
    }
    if (!added || get().cloudSyncJob?.active) return;
    setTimeout(() => {
      if (!get().autoCloudSync || get().cloudSyncJob?.active || autoCloudSyncQueue.size === 0) return;
      const batch = Array.from(autoCloudSyncQueue);
      autoCloudSyncQueue.clear();
      void get().syncKeysToCloud(batch);
    }, 250);
  }

  async function processSingleExportedItem(key: string, forceThumb: boolean): Promise<void> {
    if (pendingDeletedKeys.has(key)) return;
    const entry = get().library.designs[key];
    if (!entry || entry.lastError) return;
    if (canUseOpfs()) {
      await cacheDesignFilesToOpfs(key);
    }
    if (pendingDeletedKeys.has(key)) return;
    const refreshed = get().library.designs[key];
    if (!refreshed) return;
    if (
      typeof document !== 'undefined' &&
      (refreshed.hasStep || refreshed.hasPreviewMesh) &&
      (forceThumb || !refreshed.hasThumb || !get().thumbs[key])
    ) {
      try {
        await renderThumbnailFromEntry(key, refreshed);
      } catch {
        // Non-fatal; individual screenshot error must never halt batch queue.
      }
    }
    if (!pendingDeletedKeys.has(key) && get().autoCloudSync && useCloudStore.getState().allowance.fusionLibraryEnabled) {
      const finalEntry = get().library.designs[key];
      if (finalEntry && !finalEntry.lastError && Object.keys(finalEntry.files ?? {}).length > 0) {
        queueAutoCloudSync([key]);
      }
    }
  }
  async function prepareVisibleStepInsert(
    key: string,
    visibleSolidIndices?: number[],
  ): Promise<{
    name: string;
    filename: string;
    dataBase64: string;
    instantPreviewSolids: TessellatedSolid[];
  }> {
    const entry =
      get().library.designs[key] ??
      (get().cloudDesigns[key] ? cloudSummaryToLibraryEntry(get().cloudDesigns[key]!) : undefined);
    const bytes = await get().loadFileBytes(key, 'model.step');
    const name = entry?.name || key;
    const filename = `${sanitizeFileName(name)}.step`;
    let dataBase64 = bytesToBase64(bytes);

    const activeSolids = get().activeKey === key ? get().activeSolids : null;
    const activeSolidBboxes = get().activeKey === key ? get().activeSolidBboxes : null;
    const previewIndices =
      visibleSolidIndices && visibleSolidIndices.length > 0
        ? visibleSolidIndices
        : activeSolids?.map((_, idx) => idx) ?? [];
    const instantPreviewSolids: TessellatedSolid[] = activeSolids
      ? previewIndices
          .map((idx) => activeSolids[idx])
          .filter(
            (s): s is TessellatedSolid =>
              Boolean(s && (s.faces.length > 0 || s.edges.length > 0)),
          )
      : [];

    if (visibleSolidIndices) {
      if (visibleSolidIndices.length === 0) {
        throw new Error('All bodies are currently hidden — unhide at least one body to insert.');
      }
      const totalSolids = activeSolids?.length ?? 0;
      if (totalSolids > 0 && visibleSolidIndices.length < totalSolids) {
        const targetBboxes = activeSolidBboxes
          ? visibleSolidIndices.map((idx) => activeSolidBboxes[idx] ?? null)
          : undefined;
        const exported = await exportImportedBodyFile(
          filename,
          dataBase64,
          visibleSolidIndices,
          filename,
          { unit: 'mm' },
          targetBboxes,
        );
        const subsetBytes =
          typeof exported === 'string' ? new TextEncoder().encode(exported) : exported;
        dataBase64 = bytesToBase64(subsetBytes);
      }
    }
    return { name, filename, dataBase64, instantPreviewSolids };
  }

  const thumbInFlight = new Map<string, Promise<string | null>>();
  let thumbPendingBuffer: Record<string, string> = {};
  let thumbFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const thumbHighQueue: string[] = [];
  const thumbNormalQueue: string[] = [];
  const thumbQueuedSet = new Set<string>();
  let thumbQueueRunning = false;
  let cloudThumbBackoffUntil = 0;

  function flushThumbBuffer(): void {
    if (thumbFlushTimer !== null) {
      clearTimeout(thumbFlushTimer);
      thumbFlushTimer = null;
    }
    const pendingKeys = Object.keys(thumbPendingBuffer);
    if (pendingKeys.length === 0) return;
    const batch = thumbPendingBuffer;
    thumbPendingBuffer = {};
    set((s) => {
      let changed = false;
      const next = { ...s.thumbs };
      for (const [k, url] of Object.entries(batch)) {
        if (pendingDeletedKeys.has(k)) continue;
        if (next[k] !== url) {
          next[k] = url;
          changed = true;
        }
      }
      return changed ? { thumbs: next } : s;
    });
  }

  function scheduleThumbFlush(immediate = false): void {
    if (immediate || Object.keys(thumbPendingBuffer).length >= 24) {
      flushThumbBuffer();
      return;
    }
    if (thumbFlushTimer === null) {
      thumbFlushTimer = setTimeout(() => {
        flushThumbBuffer();
      }, 45);
    }
  }

  function canPotentiallyHaveThumb(key: string): boolean {
    if (pendingDeletedKeys.has(key)) return false;
    const localEntry = get().library.designs[key];
    if (localEntry && (localEntry.hasThumb || Boolean(localEntry.files?.['thumb.png']))) {
      return true;
    }
    const cloudEntry = get().cloudDesigns[key];
    return Boolean(cloudEntry?.files?.some((f) => f.filename === 'thumb.png'));
  }

  async function syncThumbForKey(
    key: string,
    opts?: { immediateFlush?: boolean },
  ): Promise<string | null> {
    if (pendingDeletedKeys.has(key)) return null;
    const existing = get().thumbs[key] ?? thumbPendingBuffer[key];
    if (existing) {
      if (opts?.immediateFlush && thumbPendingBuffer[key]) {
        flushThumbBuffer();
      }
      return existing;
    }
    const active = thumbInFlight.get(key);
    if (active) return active;

    // 0. Instant zero-copy browser-cached URL when served directly from local disk.
    const localEntry = get().library.designs[key];
    if (localEntry && (localEntry.hasThumb || Boolean(localEntry.files?.['thumb.png']))) {
      const versionTag =
        localEntry.files?.['thumb.png']?.updatedAt ||
        localEntry.exportedAt ||
        String(localEntry.files?.['thumb.png']?.size ?? '');
      const directUrl = getLocalDiskThumbUrl(key, versionTag);
      if (directUrl) {
        thumbPendingBuffer[key] = directUrl;
        scheduleThumbFlush(false);
        return directUrl;
      }
    }

    const task = (async (): Promise<string | null> => {
      try {
        // 1. Always read from browser OPFS first — instant & completely independent of Fusion 360.
        const bytes = await readOpfsLibraryFile(key, 'thumb.png');
        if (bytes && bytes.byteLength > 0 && !pendingDeletedKeys.has(key)) {
          const url = bytesToThumbUrl(bytes, 'image/png');
          thumbPendingBuffer[key] = url;
          scheduleThumbFlush(Boolean(opts?.immediateFlush));
          return url;
        }
        // 2. If Fusion Bridge is connected and knows about thumb.png locally, mirror to OPFS & show.
        if (get().connected && get().library.designs[key]?.hasThumb) {
          const remote = await bridgeLibraryFile(get().bridgeUrl, key, 'thumb.png');
          if (remote && remote.byteLength > 0 && !pendingDeletedKeys.has(key)) {
            await writeOpfsLibraryFile(key, 'thumb.png', remote).catch(() => {});
            const url = bytesToThumbUrl(remote, 'image/png');
            thumbPendingBuffer[key] = url;
            scheduleThumbFlush(Boolean(opts?.immediateFlush));
            return url;
          }
        }
        // 3. Fall back to Pro Cloud Vault if thumb.png is synced there, caching into OPFS forever.
        const cloudEntry = get().cloudDesigns[key];
        const hasCloudThumb = Boolean(
          cloudEntry?.files?.some((f) => f.filename === 'thumb.png'),
        );
        if (
          hasCloudThumb &&
          useCloudStore.getState().allowance.fusionLibraryEnabled &&
          Date.now() >= cloudThumbBackoffUntil
        ) {
          try {
            const remote = await downloadCloudFusionFile(key, 'thumb.png');
            if (remote && remote.byteLength > 0 && !pendingDeletedKeys.has(key)) {
              await writeOpfsLibraryFile(key, 'thumb.png', remote).catch(() => {});
              const url = bytesToThumbUrl(remote, 'image/png');
              thumbPendingBuffer[key] = url;
              scheduleThumbFlush(Boolean(opts?.immediateFlush));
              return url;
            }
          } catch (cloudErr) {
            const status =
              cloudErr && typeof cloudErr === 'object' && 'status' in cloudErr
                ? Number((cloudErr as { status?: number }).status)
                : 0;
            if (status === 401 || status === 429) {
              cloudThumbBackoffUntil = Date.now() + 60_000;
            }
          }
        }
      } catch {
        // Missing thumbnail is benign.
      }
      return null;
    })().finally(() => {
      thumbInFlight.delete(key);
    });

    thumbInFlight.set(key, task);
    return task;
  }

  function popNextThumbTask(): { key: string; high: boolean } | null {
    while (thumbHighQueue.length > 0) {
      const k = thumbHighQueue.shift()!;
      thumbQueuedSet.delete(k);
      if (!pendingDeletedKeys.has(k) && !get().thumbs[k] && !thumbPendingBuffer[k]) {
        return { key: k, high: true };
      }
    }
    while (thumbNormalQueue.length > 0) {
      const k = thumbNormalQueue.shift()!;
      thumbQueuedSet.delete(k);
      if (!pendingDeletedKeys.has(k) && !get().thumbs[k] && !thumbPendingBuffer[k]) {
        return { key: k, high: false };
      }
    }
    return null;
  }

  function startThumbQueueDrain(): void {
    if (thumbQueueRunning) return;
    thumbQueueRunning = true;
    const workerCount = 16;
    const runWorker = async () => {
      while (get().open || thumbHighQueue.length > 0) {
        const next = popNextThumbTask();
        if (!next) break;
        // Batch-flush instead of forcing a full React re-render per single thumbnail.
        await syncThumbForKey(next.key, { immediateFlush: false });
      }
    };
    void Promise.all(Array.from({ length: workerCount }, () => runWorker())).finally(() => {
      thumbQueueRunning = false;
      flushThumbBuffer();
      if (get().open && (thumbHighQueue.length > 0 || thumbNormalQueue.length > 0)) {
        startThumbQueueDrain();
      }
    });
  }

  function enqueueThumbHydration(keys: string[], priority: 'high' | 'normal' = 'normal'): void {
    const thumbs = get().thumbs;
    if (priority === 'high') {
      // Push visible viewport keys in reverse so unshift preserves display order at the front.
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i]!;
        if (thumbs[key] || thumbPendingBuffer[key] || !canPotentiallyHaveThumb(key)) continue;
        const normalIdx = thumbNormalQueue.indexOf(key);
        if (normalIdx >= 0) thumbNormalQueue.splice(normalIdx, 1);
        if (!thumbHighQueue.includes(key)) {
          thumbHighQueue.unshift(key);
          thumbQueuedSet.add(key);
        }
      }
    } else {
      for (const key of keys) {
        if (thumbs[key] || thumbPendingBuffer[key] || !canPotentiallyHaveThumb(key)) continue;
        if (!thumbQueuedSet.has(key)) {
          thumbNormalQueue.push(key);
          thumbQueuedSet.add(key);
        }
      }
    }
    if (thumbHighQueue.length > 0 || thumbNormalQueue.length > 0) {
      startThumbQueueDrain();
    }
  }

  function hydrateAllMissingThumbsSorted(): void {
    const state = get();
    const merged = buildMergedFusionDesigns(state.library.designs, state.cloudDesigns);
    const sortedVisible = sortAndFilterLibraryDesigns(merged, {
      search: state.search,
      filter: state.filter,
      projectFilter: state.projectFilter,
      sortBy: state.sortBy,
      sortDir: state.sortDir,
      cloudDesigns: state.cloudDesigns,
    });
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const d of sortedVisible) {
      ordered.push(d.key);
      seen.add(d.key);
    }
    for (const k of Object.keys(merged)) {
      if (!seen.has(k)) ordered.push(k);
    }
    // Clear stale normal-priority backlog so current UI sort order leads from the top.
    for (const k of thumbNormalQueue) {
      if (!thumbHighQueue.includes(k)) thumbQueuedSet.delete(k);
    }
    thumbNormalQueue.length = 0;
    enqueueThumbHydration(ordered, 'normal');
  }

  const MAX_HEAVY_FUSION_WAIT_MS = 20 * 60_000;

  function formatWaitElapsed(ms: number): string {
    const secs = Math.max(1, Math.round(ms / 1000));
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return mins > 0 ? `${mins}m ${rem}s` : `${secs}s`;
  }

  async function pollLibraryJob(jobId: string): Promise<void> {
    if (activeBridgeJobId === jobId) {
      stopPolling();
      return;
    }
    stopPolling();
    let consecutiveOffline = 0;
    let busySince: number | null = null;
    const step = async (): Promise<void> => {
      if (activeBridgeJobId === jobId) {
        stopPolling();
        return;
      }
      if (!get().open && get().job?.id !== jobId) return;
      try {
        const job = await bridgeLibraryJob(get().bridgeUrl, jobId);
        consecutiveOffline = 0;
        busySince = null;
        set(() => ({
          job,
          errorMessage: null,
          ...(job.library ? { library: recomputeLibraryIndex(job.library) } : {}),
        }));
        if (job.library) {
          const normalized = recomputeLibraryIndex(job.library);
          await writeOpfsLibraryIndex(normalized).catch(() => {});
          for (const entry of Object.values(normalized.designs)) {
            if (entry.hasThumb && !get().thumbs[entry.key]) {
              void syncThumbForKey(entry.key);
            }
          }
        }
        const activeKey = get().activeKey;
        if (
          job.kind === 'export' &&
          (job.state === 'done' || (job.state === 'cancelled' && (job.completed ?? 0) > 0))
        ) {
          const updatedDesigns = job.library?.designs ?? get().library.designs;
          const submitted = [...lastExportSubmittedKeys];
          const wasOverwrite = lastExportWasOverwrite;
          if (submitted.length > 0) {
            const exportedKeySet = new Set(submitted);
            lastExportSubmittedKeys = [];
            lastExportWasOverwrite = false;
            set((s) => ({
              selectedKeys: s.selectedKeys.filter((k) => {
                if (!exportedKeySet.has(k)) return true;
                return Boolean(updatedDesigns[k]?.lastError);
              }),
            }));
            if (get().autoCloudSync && useCloudStore.getState().allowance.fusionLibraryEnabled) {
              const keysToSync = Array.from(exportedKeySet).filter((k) => {
                const entry = updatedDesigns[k];
                return Boolean(entry && !entry.lastError && Object.keys(entry.files ?? {}).length > 0);
              });
              queueAutoCloudSync(keysToSync);
            }
          }
          if (job.library) {
            for (const entryKey of Object.keys(job.library.designs ?? {})) {
              for (const cacheK of Array.from(previewSessionCache.keys())) {
                if (cacheK.startsWith(`${entryKey}:`)) {
                  previewSessionCache.delete(cacheK);
                }
              }
            }
          } else {
            previewSessionCache.clear();
          }
          const keysToCacheAndThumb =
            submitted.length > 0
              ? submitted
              : Object.values(updatedDesigns)
                  .filter((d) => (d.hasStep || d.hasPreviewMesh) && !d.hasThumb && !d.lastError)
                  .map((d) => d.key);
          void postExportCacheAndScreenshots(keysToCacheAndThumb, wasOverwrite);
          if (activeKey && (submitted.length === 0 || submitted.includes(activeKey))) {
            void get().selectDesign(activeKey);
          }
        }
        if (job.state === 'queued' || job.state === 'running') {
          pollTimer = setTimeout(() => void step(), 700);
        } else {
          set({
            statusMessage: job.message,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isBusyTimeout =
          msg.includes('did not answer') || msg.includes('HTTP 503') || msg.includes('reloading');
        if (isBusyTimeout && get().job?.id === jobId) {
          if (busySince === null) busySince = Date.now();
          const elapsed = Date.now() - busySince;
          if (elapsed < MAX_HEAVY_FUSION_WAIT_MS) {
            set({
              statusMessage: `Fusion is crunching a heavy design — still waiting (${formatWaitElapsed(elapsed)})…`,
            });
            pollTimer = setTimeout(() => void step(), 2000);
            return;
          }
        } else {
          consecutiveOffline += 1;
          if (consecutiveOffline < 6 && get().job?.id === jobId) {
            set({
              statusMessage: `Waiting for Fusion Bridge (${consecutiveOffline}/6)…`,
            });
            pollTimer = setTimeout(() => void step(), 2000);
            return;
          }
        }
        stopPolling();
        set((s) => ({
          errorMessage: msg,
          job:
            s.job && (s.job.state === 'queued' || s.job.state === 'running')
              ? { ...s.job, state: 'failed', message: msg }
              : s.job,
        }));
      }
    };
    await step();
  }

  return {
    ready: false,
    open: false,
    bridgeUrl: readStoredLibraryUrl(),
    token: readStored(BRIDGE_TOKEN_KEY, ''),
    connected: false,
    connecting: false,
    bridgeBuild: null,
    statusMessage: null,
    errorMessage: null,

    library: emptyLibraryIndex(),
    walkResults: loadWalkResults(),
    search: '',
    filter: 'all',
    sortBy: 'updated',
    sortDir: 'desc',
    projectFilter: 'all',

    selectedKeys: [],
    hiddenFromScanKeys: readStoredKeyList(HIDDEN_SCAN_KEYS_KEY),
    activeKey: null,
    activeMeta: null,
    loadingDetail: false,
    activeSolids: null,
    activeSolidBboxes: null,
    tessellatedSolidIndices: [],
    previewLoading: false,
    previewProgress: null,
    previewError: null,
    thumbs: {},

    formats: ['step', 'f3d'],
    walkTimeline: readStored(WALK_TIMELINE_KEY, '1') !== '0',
    overwrite: false,
    job: null,
    exportItems: [],
    refreshingLibrary: false,
    thumbBatchProgress: null,

    cloudPanelOpen: false,
    cloudLoading: false,
    cloudError: null,
    cloudR2Configured: true,
    cloudDesigns: {},
    cloudUsage: null,
    cloudSyncJob: null,
    autoCloudSync: readStored(AUTO_CLOUD_SYNC_KEY, '0') === '1',

    linkedFolderName: null,
    linkedFolderActive: false,
    linkedFolderNeedsPermission: false,

    setCloudPanelOpen: (cloudPanelOpen) => set({ cloudPanelOpen }),

    setAutoCloudSync: (enabled) => {
      if (enabled && !useCloudStore.getState().allowance.fusionLibraryEnabled) {
        useCloudStore.getState().openAuthModal('pro');
        return;
      }
      writeStored(AUTO_CLOUD_SYNC_KEY, enabled ? '1' : '0');
      set({ autoCloudSync: enabled });
    },

    openPage: async () => {
      closeAllTools();
      set({ open: true, errorMessage: null });
      const linked = await tryAutoActivateLinkedLibraryDir();
      set({
        linkedFolderName: linked.name,
        linkedFolderActive: linked.active,
        linkedFolderNeedsPermission: linked.needsPermission,
      });
      if (!get().ready || linked.active) {
        const cached = await readOpfsLibraryIndex();
        if (cached) {
          set({ library: cached, ready: true });
        } else {
          set({ ready: true });
        }
      }
      // Immediately hydrate cached OPFS thumbnails (and any known cloud thumbnails)
      // WITHOUT waiting on or requiring Fusion 360 to be running.
      hydrateAllMissingThumbsSorted();
      // Start read-only cloud index refresh immediately in parallel (never wait for offline bridge timeouts first).
      const cloudPromise = useCloudStore.getState().allowance.fusionLibraryEnabled
        ? get().refreshCloudLibrary({ silent: true })
        : Promise.resolve();
      // Silent reconnect when local bridge access is allowed OR when the configured bridgeUrl
      // is a same-origin proxy (`/__kerno_fusion_bridge`, which never triggers browser Local
      // Network prompts). Probing 127.0.0.1 from public mycad.space still waits for Connect.
      const connectPromise =
        isLocalBridgeAccessAllowed() ||
        Boolean(lanBridgeProxyUrl()) ||
        !isPrivateNetworkBridgeUrl(get().bridgeUrl)
          ? get().connect({ silent: true })
          : Promise.resolve(false);
      await Promise.allSettled([connectPromise, cloudPromise]);
      const activeKey = get().activeKey;
      if (!activeKey) {
        const firstExported = Object.values(get().library.designs).find(
          (d) => d.hasStep || d.hasDump || d.hasManifest || d.hasPreviewMesh,
        );
        const firstKey =
          firstExported?.key ??
          Object.keys(get().cloudDesigns)[0] ??
          null;
        if (firstKey) {
          void get().selectDesign(firstKey);
        }
      }
    },

    closePage: () => {
      abortActivePreview('Library window closed.');
      set({ open: false, previewLoading: false, previewProgress: null });
    },

    setBridgeUrl: (url) => {
      writeStored(BRIDGE_URL_KEY, url.trim() || DEFAULT_BRIDGE_URL);
      set({ bridgeUrl: url.trim() || DEFAULT_BRIDGE_URL });
    },

    setToken: (token) => {
      const clean = token.trim();
      writeStored(BRIDGE_TOKEN_KEY, clean);
      setBridgeToken(clean);
      set({ token: clean });
    },

    setSearch: (search) => {
      set({ search });
      if (get().open) hydrateAllMissingThumbsSorted();
    },
    setFilter: (filter) => {
      set({ filter });
      if (get().open) hydrateAllMissingThumbsSorted();
    },
    setProjectFilter: (projectFilter) => {
      set({ projectFilter });
      if (get().open) hydrateAllMissingThumbsSorted();
    },
    setSort: (sortBy) => {
      set((s) => {
        if (s.sortBy === sortBy) {
          return { sortBy, sortDir: s.sortDir === 'asc' ? 'desc' : 'asc' };
        }
        const defaultDesc =
          sortBy === 'updated' ||
          sortBy === 'created' ||
          sortBy === 'step-size' ||
          sortBy === 'total-size' ||
          sortBy === 'body-count' ||
          sortBy === 'cloud-synced';
        return { sortBy, sortDir: defaultDesc ? 'desc' : 'asc' };
      });
      if (get().open) hydrateAllMissingThumbsSorted();
    },

    toggleFormat: (fmt) =>
      set((s) => {
        const exists = s.formats.includes(fmt);
        const next = exists ? s.formats.filter((f) => f !== fmt) : [...s.formats, fmt];
        return { formats: next.length > 0 ? next : ['step'] };
      }),

    setWalkTimeline: (walkTimeline) => {
      writeStored(WALK_TIMELINE_KEY, walkTimeline ? '1' : '0');
      set({ walkTimeline });
    },
    setOverwrite: (overwrite) => set({ overwrite }),

    toggleSelectKey: (key) =>
      set((s) => ({
        selectedKeys: s.selectedKeys.includes(key)
          ? s.selectedKeys.filter((k) => k !== key)
          : [...s.selectedKeys, key],
      })),

    selectKeys: (keys) => set({ selectedKeys: Array.from(new Set(keys)) }),
    clearSelection: () => set({ selectedKeys: [] }),

    connect: async (opts) => {
      // Explicit Connect unlocks private-network Bridge probes for this tab session.
      // Silent reconnects must not be the first probe from a public origin (mycad.space),
      // but local/LAN Vite dev servers talk to the same-origin proxy with zero browser prompt.
      const sameOriginProxy = Boolean(lanBridgeProxyUrl());
      if (!opts?.silent) {
        allowLocalBridgeAccess();
      } else if (!isLocalBridgeAccessAllowed() && !sameOriginProxy) {
        set({ connecting: false, connected: false });
        return false;
      }
      const configured = get().bridgeUrl || DEFAULT_LIBRARY_BRIDGE_URL;
      setBridgeToken(get().token);
      set({ connecting: true, ...(!opts?.silent ? { errorMessage: null } : {}) });
      const proxy = lanBridgeProxyUrl();
      const rawCandidates: string[] = [];
      if (isRemoteLanClient() && proxy) {
        // On a tablet / MacBook connected over LAN, always try the Vite host proxy first
        // since 127.0.0.1 points to the tablet itself, not the PC running Fusion 360.
        rawCandidates.push(proxy);
      }
      if (configured === DEFAULT_LIBRARY_BRIDGE_URL) {
        rawCandidates.push(DEFAULT_LIBRARY_BRIDGE_URL, DEFAULT_BRIDGE_URL);
      } else {
        rawCandidates.push(configured);
      }
      if (proxy && !rawCandidates.includes(proxy)) {
        rawCandidates.push(proxy);
      }
      const candidates = Array.from(new Set(rawCandidates));
      let lastErr: unknown = null;
      for (const base of candidates) {
        try {
          const health = await bridgeHealth(base);
          if (base !== get().bridgeUrl) {
            writeStored(BRIDGE_URL_KEY, base);
          }
          set({
            bridgeUrl: base,
            connected: true,
            connecting: false,
            bridgeBuild: health.build ?? null,
            errorMessage: null,
            ...(!opts?.silent
              ? { statusMessage: `Connected to Kerno Bridge (${base.includes(LAN_BRIDGE_PROXY_PATH) ? 'LAN Host' : base} · ${health.build ?? health.version}).` }
              : {}),
          });
          await get().refreshFromBridge();
          return true;
        } catch (err) {
          lastErr = err;
        }
      }
      set({
        connected: false,
        connecting: false,
        ...(!opts?.silent
          ? { errorMessage: lastErr instanceof Error ? lastErr.message : String(lastErr) }
          : {}),
      });
      return false;
    },

    refreshLibrary: async () => {
      if (get().refreshingLibrary) return;
      set({ refreshingLibrary: true, errorMessage: null });
      try {
        const cached = await readOpfsLibraryIndex();
        if (cached) {
          set({ library: cached, ready: true });
        }
        if (get().connected) {
          await get().refreshFromBridge();
        } else if (
          isLocalBridgeAccessAllowed() ||
          Boolean(lanBridgeProxyUrl()) ||
          !isPrivateNetworkBridgeUrl(get().bridgeUrl)
        ) {
          await get().connect({ silent: true });
        }
        if (useCloudStore.getState().allowance.fusionLibraryEnabled) {
          await get().refreshCloudLibrary({ silent: true });
        }
        hydrateAllMissingThumbsSorted();
        const activeKey = get().activeKey;
        if (activeKey && get().library.designs[activeKey]) {
          void get().selectDesign(activeKey);
        }
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      } finally {
        set({ refreshingLibrary: false });
      }
    },

    refreshFromBridge: async () => {
      const state = await bridgeLibrary(get().bridgeUrl);
      const normalized = recomputeLibraryIndex(state.library);
      await writeOpfsLibraryIndex(normalized).catch(() => {});
      const managedByExportLoop = Boolean(
        activeBridgeJobId && state.activeJob && state.activeJob.id === activeBridgeJobId,
      );
      set({
        library: normalized,
        ...(state.activeJob && !managedByExportLoop ? { job: state.activeJob } : {}),
      });
      if (
        state.activeJob &&
        !managedByExportLoop &&
        (state.activeJob.state === 'queued' || state.activeJob.state === 'running')
      ) {
        void pollLibraryJob(state.activeJob.id);
      }
      // Preload existing thumbnails in sorted order via deduplicated OPFS-first queue.
      hydrateAllMissingThumbsSorted();
      // Gently pre-cache exported STEP / 3D preview meshes into browser OPFS so designs work offline without Fusion.
      void backfillExportedOpfsFromBridge(normalized);
    },

    scanAllDesigns: async () => {
      set({ errorMessage: null, statusMessage: 'Starting full Fusion hub scan…' });
      try {
        if (!get().connected) {
          const ok = await get().connect();
          if (!ok) return;
        }
        const { jobId } = await bridgeLibraryScan(get().bridgeUrl, { includeOpen: true });
        await pollLibraryJob(jobId);
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    exportKeys: async (keys, overrideOpts) => {
      const uniqueKeys = Array.from(new Set(keys)).filter(Boolean);
      if (uniqueKeys.length === 0) {
        set({ errorMessage: 'Select at least one design to export.' });
        return;
      }
      set({ errorMessage: null });
      try {
        if (!get().connected) {
          const ok = await get().connect();
          if (!ok) return;
        }
        const formats = overrideOpts?.formats ?? get().formats;
        const walkTimeline = overrideOpts?.walkTimeline ?? get().walkTimeline;
        const overwrite = overrideOpts?.overwrite ?? get().overwrite;
        lastExportSubmittedKeys = [...uniqueKeys];
        lastExportWasOverwrite = Boolean(overwrite);
        exportQueueCancelRequested = false;

        const batchJobId = `batch-${Date.now().toString(36)}`;
        let completed = 0;
        let failed = 0;
        const batchErrors: NonNullable<LibraryJob['errors']> = [];
        const bgItemTasks: Promise<void>[] = [];

        const initialItems: ExportProgressItem[] = uniqueKeys.map((k) => ({
          key: k,
          name: get().library.designs[k]?.name || k,
          state: 'queued',
          percent: 0,
          message: 'Queued',
        }));
        set({ exportItems: initialItems });

        const updateExportItem = (key: string, patch: Partial<ExportProgressItem>) => {
          set((s) => ({
            exportItems: s.exportItems.map((it) => (it.key === key ? { ...it, ...patch } : it)),
          }));
        };

        const runSingleItem = async (
          baseUrl: string,
          itemKey: string,
          designId: string,
          displayName: string,
          itemIdx: number,
          retryOnReload = true,
        ): Promise<LibraryJob> => {
          const itemStartedAt = Date.now();
          updateExportItem(itemKey, {
            state: 'running',
            percent: 3,
            message: 'Starting in Fusion…',
            startedAt: itemStartedAt,
          });
          const { jobId } = await bridgeLibraryExport(baseUrl, {
            designIds: [designId],
            formats,
            walkTimeline,
            overwrite,
          });
          stopPolling();
          activeBridgeJobId = jobId;
          let consecutiveHardOffline = 0;
          let busySince: number | null = null;
          let lastReportedPct = 3;
          try {
            for (;;) {
              try {
                const j = await bridgeLibraryJob(baseUrl, jobId);
                consecutiveHardOffline = 0;
                busySince = null;
                if (j.state !== 'queued' && j.state !== 'running') {
                  const stoppedZombie = Boolean(
                    j.errors?.some((e) => e.error.includes('Fusion bridge stopped')) ||
                      j.message?.includes('Fusion bridge stopped'),
                  );
                  if (stoppedZombie && retryOnReload) {
                    const alt = alternateBridgeUrl(baseUrl) ?? baseUrl;
                    if (alt !== baseUrl) {
                      writeStored(BRIDGE_URL_KEY, alt);
                      set({ bridgeUrl: alt });
                    }
                    return await runSingleItem(alt, itemKey, designId, displayName, itemIdx, false);
                  }
                  return j;
                }
                const elapsedSec = Math.max(0, Math.floor((Date.now() - itemStartedAt) / 1000));
                const rawPct =
                  typeof j.itemPercent === 'number' && Number.isFinite(j.itemPercent)
                    ? Math.max(3, Math.min(98, Math.round(j.itemPercent)))
                    : Math.min(85, Math.max(lastReportedPct, Math.round(5 + 80 * (1 - Math.exp(-elapsedSec / 25)))));
                lastReportedPct = Math.max(lastReportedPct, rawPct);
                const stageMsg =
                  j.itemMessage ||
                  (j.message && !j.message.startsWith('Exporting ') ? j.message : 'Working in Fusion…');
                updateExportItem(itemKey, {
                  state: 'running',
                  percent: lastReportedPct,
                  message: stageMsg,
                });
                set((s) => ({
                  ...(s.job
                    ? {
                        job: {
                          ...s.job,
                          itemPercent: lastReportedPct,
                          itemMessage: stageMsg,
                          message:
                            uniqueKeys.length > 1
                              ? `Exporting ${itemIdx + 1} of ${uniqueKeys.length}: ${displayName} — ${stageMsg}`
                              : `${displayName} — ${stageMsg}`,
                        },
                      }
                    : {}),
                }));
                await new Promise((r) => setTimeout(r, 450));
              } catch (pollErr) {
                const msg = pollErr instanceof Error ? pollErr.message : String(pollErr);
                if (
                  retryOnReload &&
                  (msg.includes('job is gone') || msg.includes('reloading') || msg.includes('HTTP 503'))
                ) {
                  await new Promise((r) => setTimeout(r, 2000));
                  if (!exportQueueCancelRequested) {
                    return await runSingleItem(baseUrl, itemKey, designId, displayName, itemIdx, false);
                  }
                }
                const isBusyTimeout =
                  msg.includes('did not answer') || msg.includes('HTTP 503') || msg.includes('reloading');
                if (isBusyTimeout && !exportQueueCancelRequested) {
                  if (busySince === null) busySince = Date.now();
                  const elapsed = Date.now() - busySince;
                  if (elapsed < MAX_HEAVY_FUSION_WAIT_MS) {
                    const waited = formatWaitElapsed(elapsed);
                    const elapsedSec = Math.max(0, Math.floor((Date.now() - itemStartedAt) / 1000));
                    lastReportedPct = Math.min(
                      90,
                      Math.max(lastReportedPct, Math.round(10 + 78 * (1 - Math.exp(-elapsedSec / 35)))),
                    );
                    updateExportItem(itemKey, {
                      state: 'running',
                      percent: lastReportedPct,
                      message: `Fusion is crunching… (${waited})`,
                    });
                    set((s) => ({
                      statusMessage: `Fusion is crunching a heavy design (${displayName}) — still waiting (${waited})…`,
                      ...(s.job
                        ? {
                            job: {
                              ...s.job,
                              itemPercent: lastReportedPct,
                              itemMessage: `Fusion is crunching… (${waited})`,
                              message: `Fusion is crunching "${displayName}" (${waited})…`,
                            },
                          }
                        : {}),
                    }));
                    await new Promise((r) => setTimeout(r, 2000));
                    continue;
                  }
                } else if (
                  msg.includes('Fusion is not answering') &&
                  consecutiveHardOffline < 3 &&
                  !exportQueueCancelRequested
                ) {
                  consecutiveHardOffline += 1;
                  await new Promise((r) => setTimeout(r, 2000));
                  continue;
                }
                throw pollErr;
              }
            }
          } finally {
            if (activeBridgeJobId === jobId) activeBridgeJobId = null;
          }
        };

        for (let i = 0; i < uniqueKeys.length; i += 1) {
          if (exportQueueCancelRequested) break;
          const key = uniqueKeys[i]!;
          const entry = get().library.designs[key];
          const designId = entry?.designId ?? key;
          const name = entry?.name || key;

          set({
            job: {
              id: batchJobId,
              kind: 'export',
              state: 'running',
              cancelled: exportQueueCancelRequested,
              step: i,
              total: uniqueKeys.length,
              completed,
              failed,
              currentDesignId: designId,
              currentName: name,
              message: `Exporting ${i + 1} of ${uniqueKeys.length}: ${name}`,
              errors: [...batchErrors],
            },
          });

          try {
            const finished = await runSingleItem(get().bridgeUrl, key, designId, name, i);
            if (finished.library) {
              const normalized = recomputeLibraryIndex(finished.library);
              await writeOpfsLibraryIndex(normalized).catch(() => {});
              set({ library: normalized });
            }

            if (finished.state === 'cancelled') {
              updateExportItem(key, { state: 'cancelled', message: 'Stopped', finishedAt: Date.now() });
              exportQueueCancelRequested = true;
              break;
            }

            const updatedEntry = get().library.designs[key];
            const itemErrMsg =
              updatedEntry?.lastError ||
              finished.errors?.[0]?.error ||
              (finished.state === 'failed' ? finished.message : null);

            if (itemErrMsg) {
              failed += 1;
              batchErrors.push({ key, name, error: itemErrMsg });
              updateExportItem(key, { state: 'failed', percent: 100, message: itemErrMsg, finishedAt: Date.now() });
            } else {
              completed += 1;
              updateExportItem(key, { state: 'done', percent: 100, message: 'Done', finishedAt: Date.now() });
              for (const cacheK of Array.from(previewSessionCache.keys())) {
                if (cacheK.startsWith(`${key}:`)) previewSessionCache.delete(cacheK);
              }
              // Immediately uncheck this item & start OPFS cache + screenshot in parallel
              // right as Fusion moves on to the next item!
              set((s) => ({
                selectedKeys: s.selectedKeys.filter((k) => k !== key),
              }));
              bgItemTasks.push(processSingleExportedItem(key, Boolean(overwrite)));
              if (get().activeKey === key) {
                void get().selectDesign(key);
              }
            }
          } catch (itemErr) {
            const msg = itemErr instanceof Error ? itemErr.message : String(itemErr);
            updateExportItem(key, { state: 'failed', percent: 100, message: msg, finishedAt: Date.now() });
            const looksOffline =
              msg.includes('Fusion is not answering') || msg.includes('did not answer');
            if (looksOffline) {
              // Give Bridge 2s to recover; only halt the whole batch if Fusion truly exited/crashed.
              await new Promise((r) => setTimeout(r, 2000));
              let healthAlive = false;
              let healthErrMsg = '';
              try {
                await bridgeHealth(get().bridgeUrl);
                healthAlive = true;
              } catch (hErr) {
                healthErrMsg = hErr instanceof Error ? hErr.message : String(hErr);
              }
              if (!healthAlive && healthErrMsg.includes('Fusion is not answering')) {
                failed += 1;
                batchErrors.push({ key, name, error: msg });
                set({ connected: false, errorMessage: msg });
                break;
              }
            }
            failed += 1;
            batchErrors.push({ key, name, error: msg });
            const curLib = get().library;
            const prevEntry = curLib.designs[key];
            if (prevEntry) {
              const withErr = recomputeLibraryIndex({
                ...curLib,
                designs: {
                  ...curLib.designs,
                  [key]: { ...prevEntry, lastError: msg },
                },
              });
              set({ library: withErr });
              await writeOpfsLibraryIndex(withErr).catch(() => {});
            }
          }
        }

        if (bgItemTasks.length > 0) {
          set((s) => ({
            statusMessage: `Finishing remaining screenshot(s)…`,
            ...(s.job ? { job: { ...s.job, step: completed + failed } } : {}),
          }));
          await Promise.allSettled(bgItemTasks);
        }

        const wasCancelled = exportQueueCancelRequested;
        const summaryMsg = wasCancelled
          ? `Stopped after ${completed}/${uniqueKeys.length} design(s)${failed > 0 ? ` (${failed} skipped with error)` : ''}.`
          : `Finished ${completed}/${uniqueKeys.length} design(s)${failed > 0 ? ` (${failed} skipped with error)` : ''}.`;
        lastExportSubmittedKeys = [];
        lastExportWasOverwrite = false;
        activeBridgeJobId = null;
        exportQueueCancelRequested = false;

        set({
          job: {
            id: batchJobId,
            kind: 'export',
            state: wasCancelled ? 'cancelled' : 'done',
            cancelled: wasCancelled,
            step: completed + failed,
            total: uniqueKeys.length,
            completed,
            failed,
            message: summaryMsg,
            errors: [...batchErrors],
          },
          statusMessage: summaryMsg,
          ...(failed > 0 && batchErrors[batchErrors.length - 1]
            ? { errorMessage: `${batchErrors.length} design(s) failed & were skipped (latest: ${batchErrors[batchErrors.length - 1]!.name} — ${batchErrors[batchErrors.length - 1]!.error}).` }
            : {}),
        });
      } catch (err) {
        activeBridgeJobId = null;
        exportQueueCancelRequested = false;
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    cancelActiveJob: async () => {
      const job = get().job;
      if (!job) return;
      const alreadyRequested = Boolean(job.cancelled);
      exportQueueCancelRequested = true;
      const targetBridgeId = activeBridgeJobId || job.id;
      try {
        if (targetBridgeId && !targetBridgeId.startsWith('batch-')) {
          await bridgeLibraryCancel(get().bridgeUrl, targetBridgeId);
        }
        // If Stop is clicked again OR the job is still stuck at "Starting…" (Fusion minimized/idle),
        // unlock the UI cleanly instead of hanging forever waiting for Fusion's UI pump.
        if (alreadyRequested || (job.itemPercent ?? 0) <= 5) {
          stopPolling();
          activeBridgeJobId = null;
          set((s) => ({
            statusMessage: 'Export stopped.',
            job: s.job ? { ...s.job, state: 'cancelled', cancelled: true, message: 'Stopped.' } : null,
          }));
          return;
        }
        set((s) => ({
          statusMessage: 'Stop requested — click Stop again to force-clear if Fusion is idle.',
          ...(s.job ? { job: { ...s.job, cancelled: true } } : {}),
        }));
      } catch (err) {
        // If the job is already gone on the bridge or connection dropped, unlock UI cleanly.
        stopPolling();
        activeBridgeJobId = null;
        set((s) => ({
          errorMessage: err instanceof Error ? err.message : String(err),
          job: s.job ? { ...s.job, state: 'cancelled', message: 'Stopped.' } : null,
        }));
      }
    },

    cancelPreview: () => {
      abortActivePreview('Preview stopped by user.');
      set({
        previewLoading: false,
        previewProgress: null,
      });
    },

    ensureSolidsTessellated: async (key, solidIndices) => {
      if (solidIndices.length === 0) return;
      const entry =
        get().library.designs[key] ??
        (get().cloudDesigns[key] ? cloudSummaryToLibraryEntry(get().cloudDesigns[key]!) : undefined);
      if (!entry?.hasStep) return;
      const cacheKey = `${key}:${entry.exportedAt ?? ''}:${entry.stepBytes}`;
      let session = previewSessionCache.get(cacheKey);
      const missing = session
        ? solidIndices.filter((idx) => !session!.tessellatedIndices.has(idx))
        : solidIndices;
      if (missing.length === 0) return;

      const meta = get().activeKey === key ? get().activeMeta : null;
      const stepName = `${sanitizeFileName(entry.name || key)}.step`;
      let stepBase64 = session?.stepBase64;
      if (!stepBase64) {
        const bytes = await get().loadFileBytes(key, 'model.step');
        if (get().activeKey !== key) return;
        stepBase64 = bytesToBase64(bytes);
        if (session) session.stepBase64 = stepBase64;
      }

      const namesBySolidIndex: Record<number, string> = {};
      const targetStepIndices = missing;
      if (meta?.bodies && session) {
        const solidBounds = session.solidBboxes.map((b) => boundsFromRawBbox(b));
        const { bodyToSolid } = partitionInitialSolidIndices(
          meta.bodies,
          solidBounds,
          Boolean(meta.allBodiesExported),
        );
        meta.bodies.forEach((b, bIdx) => {
          const sIdx = bodyToSolid[bIdx];
          if (sIdx !== null && sIdx !== undefined) {
            namesBySolidIndex[sIdx] = b.name;
          }
        });
      }

      set({
        previewLoading: true,
        previewProgress: {
          phase: 'lazy_body',
          done: 0,
          total: targetStepIndices.length,
          percent: 5,
          currentName:
            namesBySolidIndex[targetStepIndices[0]!] ?? `Body ${targetStepIndices[0]! + 1}`,
        },
        previewError: null,
      });

      try {
        await tessellateStepIndicesStreaming({
          cacheKey,
          filename: stepName,
          dataBase64: stepBase64,
          indices: targetStepIndices,
          namesBySolidIndex,
          onProgress: (progress) => {
            if (get().activeKey === key) set({ previewProgress: progress });
          },
          onSolid: (solidIndex, solid) => {
            session = previewSessionCache.get(cacheKey);
            const destIdx = solidIndex;
            if (session) {
              while (session.solids.length <= destIdx) {
                session.solids.push(createEmptyPlaceholder(session.solids.length));
              }
              session.solids[destIdx] = solid;
              session.tessellatedIndices.add(destIdx);
            }
            if (get().activeKey === key && session) {
              set({
                activeSolids: [...session.solids],
                tessellatedSolidIndices: Array.from(session.tessellatedIndices),
              });
            }
          },
        });
        const latest = previewSessionCache.get(cacheKey) ?? session;
        if (latest && latest.tessellatedIndices.size > 0) {
          const encoded = encodePreviewMeshArchive({
            tag: `${entry.exportedAt ?? ''}:${entry.stepBytes}`,
            fromFusion: latest.fromFusion,
            solids: latest.solids,
            solidBboxes: latest.solidBboxes,
            tessellatedIndices: latest.tessellatedIndices,
          });
          void get().savePreviewMesh(key, encoded);
        }
        if (get().activeKey === key) {
          set({ previewLoading: false, previewProgress: null, previewError: null });
        }
      } catch (err) {
        if (isPreviewAbortError(err)) return;
        if (get().activeKey === key) {
          set({
            previewLoading: false,
            previewProgress: null,
            previewError: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },

    selectDesign: async (key) => {
      abortActivePreview('Switched to another design.');
      if (!key) {
        set({
          activeKey: null,
          activeMeta: null,
          activeSolids: null,
          activeSolidBboxes: null,
          tessellatedSolidIndices: [],
          previewLoading: false,
          previewProgress: null,
          previewError: null,
        });
        return;
      }
      const entry =
        get().library.designs[key] ??
        (get().cloudDesigns[key] ? cloudSummaryToLibraryEntry(get().cloudDesigns[key]!) : undefined);
      let resolvedMeta: LibraryDesignMeta | null = entry ? { ...entry } : null;
      set({
        activeKey: key,
        activeMeta: resolvedMeta,
        loadingDetail: true,
        activeSolids: null,
        activeSolidBboxes: null,
        tessellatedSolidIndices: [],
        previewLoading: Boolean(entry?.hasStep),
        previewProgress: entry?.hasStep
          ? {
              phase: 'parsing',
              done: 0,
              total: 1,
              percent: 2,
              currentName: 'Checking cached 3D preview…',
            }
          : null,
        previewError: null,
      });

      if (entry?.hasThumb) {
        void syncThumbForKey(key, { immediateFlush: true });
      }

      // Load full meta.json if present (bodies + parameters) BEFORE parsing STEP so we know which bodies are hidden.
      try {
        const hasCloudMeta = Boolean(
          get().cloudDesigns[key]?.files?.some((f) => f.filename === 'meta.json'),
        );
        if (entry?.files?.['meta.json'] || hasCloudMeta) {
          const metaBytes = await get().loadFileBytes(key, 'meta.json');
          const parsed = JSON.parse(new TextDecoder().decode(metaBytes)) as LibraryDesignMeta;
          resolvedMeta = parsed;
          if (get().activeKey === key) {
            set({ activeMeta: parsed, loadingDetail: false });
          }
        } else if (get().activeKey === key) {
          set({ loadingDetail: false });
        }
      } catch {
        if (get().activeKey === key) {
          set({ loadingDetail: false });
        }
      }

      if (get().activeKey !== key) return;

      // Helper to auto-generate missing left-pane thumbnail using ONLY visible solids.
      const maybeGenerateThumb = (
        allSolids: TessellatedSolid[],
        visibleIndices: number[],
      ) => {
        if (entry?.hasThumb || get().thumbs[key] || typeof document === 'undefined') return;
        const visibleSolids =
          visibleIndices.length > 0
            ? visibleIndices
                .map((idx) => allSolids[idx])
                .filter((s): s is TessellatedSolid => Boolean(s))
            : allSolids;
        if (visibleSolids.length === 0) return;
        void (async () => {
          try {
            const { renderSolidsToPngBlob } = await import('../ui/PartPreviewCanvas');
            const blob = await renderSolidsToPngBlob(visibleSolids);
            if (blob) await get().saveThumbnail(key, blob);
          } catch {
            // Ignore WebGL unavailability in headless environments.
          }
        })();
      };

      // Load and display cached preview.gmesh first (~50ms), or fall back to STEP streaming & cache it persistently.
      const hasPreviewGmesh = Boolean(entry?.hasPreviewMesh || entry?.files?.['preview.gmesh']);
      if (entry?.hasStep || hasPreviewGmesh) {
        try {
          const expectedTag = `${entry.exportedAt ?? ''}:${entry.stepBytes}`;
          const cacheKey = `${key}:${expectedTag}`;
          const stepName = `${sanitizeFileName(entry.name || key)}.step`;
          let session = previewSessionCache.get(cacheKey);

          // Try loading persistent preview.gmesh (OPFS or Fusion Bridge disk) if not in memory yet.
          if (!session) {
            try {
              const gmeshBytes = entry.hasPreviewMesh || entry.files?.['preview.gmesh']
                ? await get().loadFileBytes(key, 'preview.gmesh')
                : await readOpfsLibraryFile(key, 'preview.gmesh');
              if (get().activeKey !== key) return;
              if (gmeshBytes) {
                const decoded = decodePreviewMeshArchive(gmeshBytes);
                const tagMatches =
                  decoded &&
                  (!entry.exportedAt || !decoded.tag || decoded.tag === expectedTag);
                if (decoded && tagMatches && decoded.solids.length > 0) {
                  session = {
                    solids: decoded.solids,
                    solidBboxes: decoded.solidBboxes,
                    tessellatedIndices: decoded.tessellatedIndices,
                    fromFusion: decoded.fromFusion,
                  };
                  putPreviewSessionCache(cacheKey, session);
                }
              }
            } catch {
              // Missing or stale preview.gmesh cleanly falls back to STEP tessellation.
            }
          }

          if (session) {
            const solidBounds = session.solidBboxes.map((b) => boundsFromRawBbox(b));
            const { initialVisibleIndices } = partitionInitialSolidIndices(
              resolvedMeta?.bodies,
              solidBounds,
              Boolean(resolvedMeta?.allBodiesExported ?? entry.allBodiesExported),
            );
            const missingInitial = initialVisibleIndices.filter(
              (idx) => !session!.tessellatedIndices.has(idx),
            );
            set({
              activeSolids: [...session.solids],
              activeSolidBboxes: session.solidBboxes,
              tessellatedSolidIndices: Array.from(session.tessellatedIndices),
            });
            if (missingInitial.length === 0 || !entry.hasStep) {
              set({ previewLoading: false, previewProgress: null, previewError: null });
              maybeGenerateThumb(session.solids, initialVisibleIndices);
              return;
            }
            let stepBase64 = session.stepBase64;
            if (!stepBase64) {
              const stepBytes = await get().loadFileBytes(key, 'model.step');
              if (get().activeKey !== key) return;
              stepBase64 = bytesToBase64(stepBytes);
              session.stepBase64 = stepBase64;
            }
            const namesBySolidIndex: Record<number, string> = {};
            if (resolvedMeta?.bodies) {
              const { bodyToSolid } = partitionInitialSolidIndices(
                resolvedMeta.bodies,
                solidBounds,
                Boolean(resolvedMeta.allBodiesExported ?? entry.allBodiesExported),
              );
              resolvedMeta.bodies.forEach((b, bIdx) => {
                const sIdx = bodyToSolid[bIdx];
                if (sIdx !== null && sIdx !== undefined) namesBySolidIndex[sIdx] = b.name;
              });
            }
            await tessellateStepIndicesStreaming({
              cacheKey,
              filename: stepName,
              dataBase64: stepBase64,
              indices: missingInitial,
              namesBySolidIndex,
              onProgress: (progress) => {
                if (get().activeKey === key) set({ previewProgress: progress });
              },
              onSolid: (solidIndex, solid) => {
                session!.solids[solidIndex] = solid;
                session!.tessellatedIndices.add(solidIndex);
                if (get().activeKey === key) {
                  set({
                    activeSolids: [...session!.solids],
                    tessellatedSolidIndices: Array.from(session!.tessellatedIndices),
                  });
                }
              },
            });
            if (session.tessellatedIndices.size > 0) {
              const encoded = encodePreviewMeshArchive({
                tag: expectedTag,
                fromFusion: session.fromFusion,
                solids: session.solids,
                solidBboxes: session.solidBboxes,
                tessellatedIndices: session.tessellatedIndices,
              });
              void get().savePreviewMesh(key, encoded);
            }
            if (get().activeKey === key) {
              set({ previewLoading: false, previewProgress: null, previewError: null });
            }
            maybeGenerateThumb(session.solids, initialVisibleIndices);
            return;
          }

          if (!entry.hasStep) {
            if (get().activeKey === key) {
              set({
                previewLoading: false,
                previewProgress: null,
                activeSolids: null,
                activeSolidBboxes: null,
                tessellatedSolidIndices: [],
              });
            }
            return;
          }

          if (get().activeKey === key) {
            set({
              previewProgress: {
                phase: 'parsing',
                done: 0,
                total: 1,
                percent: 2,
                currentName: 'Loading model.step…',
              },
            });
          }
          const stepBytes = await get().loadFileBytes(key, 'model.step');
          if (get().activeKey !== key) return;
          const stepBase64 = bytesToBase64(stepBytes);

          let capturedInitialIndices: number[] = [];
          const solids = await openStepPreviewStreaming({
            cacheKey,
            filename: stepName,
            dataBase64: stepBase64,
            metaBodies: resolvedMeta?.bodies,
            allBodiesExported: Boolean(resolvedMeta?.allBodiesExported ?? entry.allBodiesExported),
            onProgress: (progress) => {
              if (get().activeKey === key) set({ previewProgress: progress });
            },
            onParsed: (parsed) => {
              capturedInitialIndices = parsed.initialIndices;
              const placeholders: TessellatedSolid[] = Array.from(
                { length: parsed.totalSolids },
                (_, idx) => createEmptyPlaceholder(idx),
              );
              const created: CachedPreviewSession = {
                solids: placeholders,
                solidBboxes: parsed.solidBboxes,
                tessellatedIndices: new Set<number>(),
                fromFusion: false,
                stepBase64,
              };
              session = created;
              putPreviewSessionCache(cacheKey, created);
              if (get().activeKey === key) {
                set({
                  activeSolids: [...placeholders],
                  activeSolidBboxes: parsed.solidBboxes,
                  tessellatedSolidIndices: [],
                });
              }
            },
            onSolid: (solidIndex, solid) => {
              const current = previewSessionCache.get(cacheKey) ?? session;
              if (!current) return;
              while (current.solids.length <= solidIndex) {
                current.solids.push(createEmptyPlaceholder(current.solids.length));
              }
              current.solids[solidIndex] = solid;
              current.tessellatedIndices.add(solidIndex);
              if (get().activeKey === key) {
                set({
                  activeSolids: [...current.solids],
                  tessellatedSolidIndices: Array.from(current.tessellatedIndices),
                });
              }
            },
          });

          const latestSession: CachedPreviewSession | undefined =
            previewSessionCache.get(cacheKey) ?? session;
          if (latestSession) {
            latestSession.solids = solids;
            putPreviewSessionCache(cacheKey, latestSession);
            if (latestSession.tessellatedIndices.size > 0) {
              const encoded = encodePreviewMeshArchive({
                tag: expectedTag,
                fromFusion: false,
                solids: latestSession.solids,
                solidBboxes: latestSession.solidBboxes,
                tessellatedIndices: latestSession.tessellatedIndices,
              });
              void get().savePreviewMesh(key, encoded);
            }
          }

          if (get().activeKey === key) {
            set({
              activeSolids: [...solids],
              previewLoading: false,
              previewProgress: null,
              previewError: null,
            });
          }

          maybeGenerateThumb(solids, capturedInitialIndices);
        } catch (err) {
          if (isPreviewAbortError(err)) return;
          if (get().activeKey === key) {
            set({
              activeSolids: null,
              activeSolidBboxes: null,
              tessellatedSolidIndices: [],
              previewLoading: false,
              previewProgress: null,
              previewError: err instanceof Error ? err.message : String(err),
            });
          }
        }
      } else {
        set({
          previewLoading: false,
          previewProgress: null,
          activeSolids: null,
          activeSolidBboxes: null,
          tessellatedSolidIndices: [],
        });
      }
    },

    loadFileBytes: async (key, filename) => {
      const entry = get().library.designs[key];
      const expectedSize = entry?.files?.[filename]?.size;
      const cached = await readOpfsLibraryFile(key, filename);
      if (cached) {
        let freshEnough = !get().connected || !expectedSize || cached.byteLength === expectedSize;
        if (freshEnough && get().connected && filename === 'meta.json' && entry?.exportedAt) {
          try {
            const parsed = JSON.parse(new TextDecoder().decode(cached)) as Partial<LibraryDesignMeta>;
            if (
              parsed.exportedAt !== entry.exportedAt ||
              Boolean(parsed.allBodiesExported) !== Boolean(entry.allBodiesExported)
            ) {
              freshEnough = false;
            }
          } catch {
            freshEnough = false;
          }
        }
        if (freshEnough && get().connected && filename === 'preview.gmesh' && entry?.exportedAt) {
          try {
            const decoded = decodePreviewMeshArchive(cached);
            const expectedTag = `${entry.exportedAt}:${entry.stepBytes}`;
            if (!decoded || (decoded.tag && decoded.tag !== expectedTag)) {
              freshEnough = false;
            }
          } catch {
            freshEnough = false;
          }
        }
        if (freshEnough) return cached;
      }
      if (get().connected) {
        try {
          const remote = await bridgeLibraryFile(get().bridgeUrl, key, filename);
          await writeOpfsLibraryFile(key, filename, remote).catch(() => {});
          return remote;
        } catch (bridgeErr) {
          const errMsg = bridgeErr instanceof Error ? bridgeErr.message : String(bridgeErr);
          const bridgeLost = errMsg.includes('Fusion is not answering');
          if (bridgeLost) {
            set({ connected: false });
          }
          if (cached) return cached;
          const cloudEntry = get().cloudDesigns[key];
          if (
            isCloudSyncableFilename(filename) &&
            cloudEntry?.files?.some((f) => f.filename === filename) &&
            useCloudStore.getState().allowance.fusionLibraryEnabled
          ) {
            const cloudBytes = await downloadCloudFusionFile(key, filename);
            await writeOpfsLibraryFile(key, filename, cloudBytes).catch(() => {});
            return cloudBytes;
          }
          if (bridgeLost) {
            throw new Error(
              `${filename} isn't cached in this browser yet and Fusion Bridge isn't reachable. Connect Fusion Bridge once (or click "Load Local Folder…" / download from Cloud Vault) to cache it — once cached, it opens offline without Fusion.`,
            );
          }
          throw bridgeErr;
        }
      }
      const cloudEntry = get().cloudDesigns[key];
      if (
        isCloudSyncableFilename(filename) &&
        cloudEntry?.files?.some((f) => f.filename === filename) &&
        useCloudStore.getState().allowance.fusionLibraryEnabled
      ) {
        const cloudBytes = await downloadCloudFusionFile(key, filename);
        await writeOpfsLibraryFile(key, filename, cloudBytes).catch(() => {});
        return cloudBytes;
      }
      if (cached) return cached;
      throw new Error(
        `${filename} isn't cached in this browser yet and Fusion Bridge is offline. Connect Fusion Bridge once (or click "Load Local Folder…" / download from Cloud Vault) to cache it for offline use.`,
      );
    },

    loadThumb: async (key) => {
      const existing = get().thumbs[key] ?? thumbPendingBuffer[key];
      if (existing) {
        if (thumbPendingBuffer[key]) flushThumbBuffer();
        return existing;
      }
      await syncThumbForKey(key, { immediateFlush: true });
      return get().thumbs[key] ?? null;
    },

    prioritizeThumbs: (keys) => {
      if (keys.length === 0) return;
      enqueueThumbHydration(keys, 'high');
    },

    saveThumbnail: async (key, blob) => {
      const { bytes, base64 } = await blobToBase64(blob);
      await writeOpfsLibraryFile(key, 'thumb.png', bytes).catch(() => {});
      const dataUrl = `data:image/png;base64,${base64}`;
      let nextLibrary = get().library;
      let syncedBridge = false;
      if (get().connected) {
        try {
          const res = await bridgeLibrarySaveThumbnail(get().bridgeUrl, key, base64);
          if (res.library) {
            nextLibrary = recomputeLibraryIndex(res.library);
            await writeOpfsLibraryIndex(nextLibrary).catch(() => {});
            syncedBridge = true;
          }
        } catch {
          // Local OPFS + UI thumbnail update still succeeds even if Bridge disconnects.
        }
      }
      if (!syncedBridge) {
        const prev = nextLibrary.designs[key];
        if (prev) {
          const updated: LibraryDesignEntry = {
            ...prev,
            hasThumb: true,
            files: {
              ...prev.files,
              'thumb.png': {
                filename: 'thumb.png',
                size: bytes.byteLength,
                mime: 'image/png',
                updatedAt: new Date().toISOString(),
              },
            },
          };
          nextLibrary = recomputeLibraryIndex({
            ...nextLibrary,
            designs: { ...nextLibrary.designs, [key]: updated },
          });
          await writeOpfsLibraryIndex(nextLibrary).catch(() => {});
        }
      }
      delete thumbPendingBuffer[key];
      set((s) => ({
        library: nextLibrary,
        thumbs: { ...s.thumbs, [key]: dataUrl },
        ...(s.activeKey === key && nextLibrary.designs[key]
          ? {
              activeMeta: {
                ...(s.activeMeta ?? nextLibrary.designs[key]!),
                ...nextLibrary.designs[key],
              },
            }
          : {}),
      }));
      queueAutoCloudSync([key]);
    },

    savePreviewMesh: async (key, meshBytes) => {
      await writeOpfsLibraryFile(key, 'preview.gmesh', meshBytes).catch(() => {});
      let nextLibrary = get().library;
      let syncedRemotely = false;
      if (get().connected) {
        try {
          const res = await bridgeLibrarySavePreviewMesh(
            get().bridgeUrl,
            key,
            bytesToBase64(meshBytes),
          );
          if (res.library) {
            nextLibrary = recomputeLibraryIndex(res.library);
            await writeOpfsLibraryIndex(nextLibrary).catch(() => {});
            syncedRemotely = true;
          }
        } catch {
          // Local OPFS save still keeps previews instant even if bridge is busy/offline.
        }
      }
      if (!syncedRemotely) {
        const prev = nextLibrary.designs[key];
        if (prev) {
          const updated: LibraryDesignEntry = {
            ...prev,
            hasPreviewMesh: true,
            files: {
              ...prev.files,
              'preview.gmesh': {
                filename: 'preview.gmesh',
                size: meshBytes.byteLength,
                mime: 'application/octet-stream',
                updatedAt: new Date().toISOString(),
              },
            },
          };
          nextLibrary = recomputeLibraryIndex({
            ...nextLibrary,
            designs: { ...nextLibrary.designs, [key]: updated },
          });
          await writeOpfsLibraryIndex(nextLibrary).catch(() => {});
        }
      }
      set((s) => ({
        library: nextLibrary,
        ...(s.activeKey === key && nextLibrary.designs[key]
          ? {
              activeMeta: {
                ...(s.activeMeta ?? nextLibrary.designs[key]!),
                ...nextLibrary.designs[key],
              },
            }
          : {}),
      }));
      queueAutoCloudSync([key]);
    },

    setThumbBatchProgress: (thumbBatchProgress) => set({ thumbBatchProgress }),

    downloadFile: async (key, filename) => {
      try {
        const bytes = await get().loadFileBytes(key, filename);
        const entry =
          get().library.designs[key] ??
          (get().cloudDesigns[key] ? cloudSummaryToLibraryEntry(get().cloudDesigns[key]!) : undefined);
        const stem = sanitizeFileName(entry?.name || key);
        let outName = filename;
        for (const meta of Object.values(LIBRARY_FORMAT_META)) {
          if (meta.filename === filename) {
            outName = `${stem}.${meta.ext}`;
            break;
          }
        }
        if (filename === 'meta.json') outName = `${stem}.meta.json`;
        if (filename === 'manifest.json') outName = `${stem}.manifest.json`;
        if (filename === 'thumb.png') outName = `${stem}.png`;
        const mime = entry?.files?.[filename]?.mime ?? 'application/octet-stream';
        downloadBytes(bytes, outName, mime);
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    downloadAllDesignFiles: async (key) => {
      try {
        const entry =
          get().library.designs[key] ??
          (get().cloudDesigns[key] ? cloudSummaryToLibraryEntry(get().cloudDesigns[key]!) : undefined);
        const files = Object.keys(entry?.files ?? {}).filter((f) => f !== 'preview.gmesh');
        if (files.length === 0) {
          throw new Error('No saved files found for this design yet.');
        }
        for (const filename of files) {
          await get().downloadFile(key, filename);
        }
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    downloadBodyFile: async (key, bodyIndex, bodyName, format) => {
      try {
        set({ errorMessage: null });
        const entry =
          get().library.designs[key] ??
          (get().cloudDesigns[key] ? cloudSummaryToLibraryEntry(get().cloudDesigns[key]!) : undefined);
        const designStem = sanitizeFileName(entry?.name || key);
        const bodyStem = sanitizeFileName(bodyName || `body-${bodyIndex + 1}`);
        const outBase = `${designStem}_${bodyStem}`;

        if (format === 'stl') {
          await get().ensureSolidsTessellated(key, [bodyIndex]);
          const solids = get().activeKey === key ? get().activeSolids : null;
          let targetSolid = solids?.[bodyIndex];
          if (!targetSolid || (targetSolid.faces.length === 0 && targetSolid.edges.length === 0)) {
            const stepBytes = await get().loadFileBytes(key, 'model.step');
            const loaded = await tessellateStepIndicesStreaming({
              cacheKey: `${key}:${entry?.exportedAt ?? ''}:${entry?.stepBytes ?? stepBytes.byteLength}`,
              filename: `${designStem}.step`,
              dataBase64: bytesToBase64(stepBytes),
              indices: [bodyIndex],
              namesBySolidIndex: { [bodyIndex]: bodyName },
            });
            targetSolid = loaded.get(bodyIndex);
          }
          if (!targetSolid) {
            throw new Error(`Could not match "${bodyName}" in STEP geometry.`);
          }
          const stlBytes = exportSolidsToBinaryStl([targetSolid]);
          downloadBytes(stlBytes, `${outBase}.stl`, 'model/stl');
          return;
        }

        const stepBytes = await get().loadFileBytes(key, 'model.step');
        const stepName = `${designStem}.step`;
        const dataBase64 = bytesToBase64(stepBytes);
        const solidBboxes = get().activeKey === key ? get().activeSolidBboxes : null;
        const targetBbox = solidBboxes?.[bodyIndex] ?? null;
        const exported = await exportImportedBodyFile(
          stepName,
          dataBase64,
          bodyIndex,
          `${outBase}.step`,
          { unit: 'mm' },
          targetBbox ? [targetBbox] : undefined,
        );
        const outBytes =
          typeof exported === 'string' ? new TextEncoder().encode(exported) : exported;
        downloadBytes(outBytes, `${outBase}.step`, 'application/step');
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    openInFusionImport: async (key) => {
      try {
        set({ errorMessage: null });
        const entry =
          get().library.designs[key] ??
          (get().cloudDesigns[key] ? cloudSummaryToLibraryEntry(get().cloudDesigns[key]!) : undefined);
        if (!entry?.hasManifest) {
          if (!get().library.designs[key]) {
            throw new Error('This cloud design has no saved timeline manifest.');
          }
          if (!get().connected) {
            const ok = await get().connect();
            if (!ok) return;
          }
          set({ statusMessage: `Walking sketches & timeline for "${entry?.name ?? key}"…` });
          await get().exportKeys([key], {
            formats: [],
            walkTimeline: true,
            overwrite: true,
          });
          if (!get().library.designs[key]?.hasManifest) {
            throw new Error(
              get().errorMessage || `Could not read timeline manifest for "${entry?.name ?? key}".`,
            );
          }
        }
        let bytes: Uint8Array;
        try {
          bytes = await get().loadFileBytes(key, 'dump.json');
        } catch {
          bytes = await get().loadFileBytes(key, 'manifest.json');
        }
        const text = new TextDecoder().decode(bytes);
        useFusionImportStore.getState().loadManifestText(text, key);
        const importError = useFusionImportStore.getState().error;
        if (importError) {
          throw new Error(importError);
        }
        closeAllTools();
        set({ open: false });
        useFusionImportStore.getState().openWindow();
        await useFusionImportStore.getState().startImport();
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    openInFusionApp: async (key) => {
      try {
        set({ errorMessage: null });
        const entry =
          get().library.designs[key] ??
          (get().cloudDesigns[key] ? cloudSummaryToLibraryEntry(get().cloudDesigns[key]!) : undefined);
        if (!get().connected) {
          const ok = await get().connect();
          if (!ok) return;
        }
        const label = entry?.name || key;
        set({
          statusMessage: `Opening "${label}" in Fusion 360 (huge mesh-to-BRep designs can take several minutes)…`,
        });
        const res = await bridgeLibraryOpenInFusion(get().bridgeUrl, {
          ...(entry?.designId ? { designId: entry.designId } : {}),
          key,
        });
        set((s) => {
          const prev = s.library.designs[key];
          if (!prev) {
            return {
              statusMessage: res.alreadyOpen
                ? `"${res.name || label}" is open in Fusion 360.`
                : `Opened "${res.name || label}" in Fusion 360.`,
            };
          }
          return {
            library: {
              ...s.library,
              designs: {
                ...s.library.designs,
                [key]: { ...prev, isOpen: true },
              },
            },
            statusMessage: res.alreadyOpen
              ? `"${res.name || label}" is open in Fusion 360.`
              : `Opened "${res.name || label}" in Fusion 360.`,
          };
        });
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    insertStepIntoWorkspace: async (key, visibleSolidIndices) => {
      try {
        set({ errorMessage: null });
        const { name, filename, dataBase64, instantPreviewSolids } = await prepareVisibleStepInsert(
          key,
          visibleSolidIndices,
        );
        closeAllTools();
        set({ open: false });
        const prevSolids = useKernelStore.getState().solids;
        useDocumentStore.getState().dispatch({
          type: 'solid.import',
          version: 1,
          params: {
            filename,
            dataBase64,
            name: `Import ${name}`,
          },
        });
        if (instantPreviewSolids.length > 0) {
          const nextDoc = useDocumentStore.getState().document;
          const nextHash = computeDocumentRecipeHash(nextDoc);
          useKernelStore
            .getState()
            .showDisplayPicture([...prevSolids, ...instantPreviewSolids], nextHash);
        }
        void useDesignStore.getState().forceSave();
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    createNewDesignWithVisible: async (key, visibleSolidIndices) => {
      try {
        set({ errorMessage: null });
        const { name, filename, dataBase64, instantPreviewSolids } = await prepareVisibleStepInsert(
          key,
          visibleSolidIndices,
        );
        closeAllTools();
        set({ open: false });
        await useDesignStore.getState().newDesign(name);
        useDocumentStore.getState().dispatch({
          type: 'solid.import',
          version: 1,
          params: {
            filename,
            dataBase64,
            name,
          },
        });
        if (instantPreviewSolids.length > 0) {
          const nextDoc = useDocumentStore.getState().document;
          const nextHash = computeDocumentRecipeHash(nextDoc);
          useKernelStore.getState().showDisplayPicture(instantPreviewSolids, nextHash);
        }
        void useDesignStore.getState().forceSave();
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    insertBodyIntoWorkspace: async (key, bodyIndex, bodyName) => {
      try {
        set({ errorMessage: null });
        const entry = get().library.designs[key];
        const stepBytes = await get().loadFileBytes(key, 'model.step');
        const designStem = sanitizeFileName(entry?.name || key);
        const bodyStem = sanitizeFileName(bodyName || `body-${bodyIndex + 1}`);
        const stepFilename = `${designStem}.step`;
        const singleStepFilename = `${bodyStem}.step`;
        const solidBboxes = get().activeKey === key ? get().activeSolidBboxes : null;
        const targetBbox = solidBboxes?.[bodyIndex] ?? null;
        const exported = await exportImportedBodyFile(
          stepFilename,
          bytesToBase64(stepBytes),
          bodyIndex,
          singleStepFilename,
          { unit: 'mm' },
          targetBbox ? [targetBbox] : undefined,
        );
        const outBytes =
          typeof exported === 'string' ? new TextEncoder().encode(exported) : exported;
        closeAllTools();
        set({ open: false });
        useDocumentStore.getState().dispatch({
          type: 'solid.import',
          version: 1,
          params: {
            filename: singleStepFilename,
            dataBase64: bytesToBase64(outBytes),
            name: bodyName || bodyStem,
          },
        });
        void useDesignStore.getState().forceSave();
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    deleteDesigns: async (keys) => {
      const uniqueKeys = Array.from(new Set(keys)).filter(Boolean);
      if (uniqueKeys.length === 0) return;
      const keySet = new Set(uniqueKeys);
      for (const k of uniqueKeys) {
        pendingDeletedKeys.add(k);
        autoCloudSyncQueue.delete(k);
        delete thumbPendingBuffer[k];
        thumbQueuedSet.delete(k);
        for (const cacheK of Array.from(previewSessionCache.keys())) {
          if (cacheK.startsWith(`${k}:`)) previewSessionCache.delete(cacheK);
        }
      }

      const hadCloudKeys = uniqueKeys.filter((k) => Boolean(get().cloudDesigns[k]));
      const preservedCatalogStubs: Record<string, LibraryDesignEntry> = {};

      // Update UI immediately so deleting a single item (even during a background sync) feels instant.
      // Keep scanned Fusion catalog entries (with a designId) as Not Imported so the Import from Fusion
      // scan list stays independent from Library deletions.
      set((s) => {
        const localCopy = { ...s.library.designs };
        const cloudCopy = { ...s.cloudDesigns };
        const thumbsCopy = { ...s.thumbs };
        for (const k of uniqueKeys) {
          const existing = localCopy[k];
          if (existing?.designId) {
            const stub = clearExportedFields(existing);
            localCopy[k] = stub;
            preservedCatalogStubs[k] = stub;
          } else {
            delete localCopy[k];
          }
          delete cloudCopy[k];
          delete thumbsCopy[k];
        }
        const nextLocal = recomputeLibraryIndex({ ...s.library, designs: localCopy });
        return {
          library: nextLocal,
          cloudDesigns: cloudCopy,
          thumbs: thumbsCopy,
          selectedKeys: s.selectedKeys.filter((k) => !keySet.has(k)),
          ...(s.activeKey && keySet.has(s.activeKey)
            ? {
                activeKey: null,
                activeMeta: null,
                activeSolids: null,
                activeSolidBboxes: null,
                tessellatedSolidIndices: [],
                previewProgress: null,
              }
            : {}),
          statusMessage: `Removing ${uniqueKeys.length} design(s) from library…`,
        };
      });

      try {
        for (const k of uniqueKeys) {
          await deleteOpfsLibraryDesign(k).catch(() => {});
        }
        let nextLibrary = get().library;
        if (get().connected) {
          try {
            const res = await bridgeLibraryDelete(get().bridgeUrl, uniqueKeys, { keepInCatalog: true });
            const mergedDesigns = { ...res.library.designs };
            // If an older Bridge removed the scanned catalog entry on disk, keep the Not Imported stub locally.
            for (const [k, stub] of Object.entries(preservedCatalogStubs)) {
              if (!mergedDesigns[k]) {
                mergedDesigns[k] = stub;
              }
            }
            nextLibrary = recomputeLibraryIndex({ ...res.library, designs: mergedDesigns });
          } catch {
            // Keep local deletion even if Bridge went offline.
          }
        }
        await writeOpfsLibraryIndex(nextLibrary).catch(() => {});

        let removedFromCloud = 0;
        if (hadCloudKeys.length > 0 && useCloudStore.getState().allowance.fusionLibraryEnabled) {
          for (const k of hadCloudKeys) {
            try {
              await deleteCloudFusionDesign(k);
              removedFromCloud += 1;
            } catch {
              // Report cleanly if cloud deletion failed.
            }
          }
          if (removedFromCloud > 0 && !get().cloudSyncJob?.active) {
            void get().refreshCloudLibrary({ silent: true });
          }
        }

        set({
          library: nextLibrary,
          statusMessage:
            removedFromCloud > 0
              ? `Deleted ${uniqueKeys.length} design(s) from Library & Cloud.`
              : `Removed ${uniqueKeys.length} design(s) from Library.`,
        });
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      } finally {
        setTimeout(() => {
          for (const k of uniqueKeys) pendingDeletedKeys.delete(k);
        }, 5000);
      }
    },

    removeFromScanList: async (keys) => {
      const uniqueKeys = Array.from(new Set(keys)).filter(Boolean);
      if (uniqueKeys.length === 0) return;
      const keySet = new Set(uniqueKeys);
      const state = get();

      const unexportedKeys: string[] = [];
      const exportedKeys: string[] = [];
      for (const k of uniqueKeys) {
        const entry = state.library.designs[k];
        const isExported = Boolean(
          entry?.hasStep ||
            entry?.hasDump ||
            entry?.hasManifest ||
            entry?.hasPreviewMesh ||
            state.cloudDesigns[k],
        );
        if (isExported) {
          exportedKeys.push(k);
        } else {
          unexportedKeys.push(k);
        }
      }

      const nextHidden =
        exportedKeys.length > 0
          ? Array.from(new Set([...state.hiddenFromScanKeys, ...exportedKeys]))
          : state.hiddenFromScanKeys;
      if (exportedKeys.length > 0) {
        writeStoredKeyList(HIDDEN_SCAN_KEYS_KEY, nextHidden);
      }

      set((s) => {
        const localCopy = { ...s.library.designs };
        for (const k of unexportedKeys) {
          delete localCopy[k];
        }
        return {
          library: recomputeLibraryIndex({ ...s.library, designs: localCopy }),
          hiddenFromScanKeys: nextHidden,
          selectedKeys: s.selectedKeys.filter((k) => !keySet.has(k)),
          statusMessage: `Removed ${uniqueKeys.length} design(s) from Fusion scan list.`,
        };
      });

      if (unexportedKeys.length > 0) {
        try {
          let nextLibrary = get().library;
          if (get().connected) {
            try {
              const res = await bridgeLibraryDelete(get().bridgeUrl, unexportedKeys, {
                keepInCatalog: false,
              });
              nextLibrary = recomputeLibraryIndex(res.library);
            } catch {
              // Keep local removal even if Bridge went offline.
            }
          }
          await writeOpfsLibraryIndex(nextLibrary).catch(() => {});
          set({ library: nextLibrary });
        } catch (err) {
          set({ errorMessage: err instanceof Error ? err.message : String(err) });
        }
      }
    },

    removeDesignsFromLibrary: async (keys) => {
      const uniqueKeys = Array.from(new Set(keys)).filter(Boolean);
      if (uniqueKeys.length === 0) return;
      const keySet = new Set(uniqueKeys);
      const state = get();
      const nextHidden = Array.from(new Set([...state.hiddenFromScanKeys, ...uniqueKeys]));
      writeStoredKeyList(HIDDEN_SCAN_KEYS_KEY, nextHidden);

      // Delete any backed-up local files first (if present)
      const withLocalFiles = uniqueKeys.filter((k) => {
        const entry = state.library.designs[k];
        return Boolean(
          entry &&
            (entry.hasStep ||
              entry.hasDump ||
              entry.hasManifest ||
              entry.hasPreviewMesh ||
              Object.keys(entry.files ?? {}).length > 0),
        );
      });
      if (withLocalFiles.length > 0) {
        await get().deleteDesigns(withLocalFiles);
      }

      set((s) => {
        const localCopy = { ...s.library.designs };
        for (const k of uniqueKeys) {
          delete localCopy[k];
        }
        return {
          library: recomputeLibraryIndex({ ...s.library, designs: localCopy }),
          hiddenFromScanKeys: nextHidden,
          selectedKeys: s.selectedKeys.filter((k) => !keySet.has(k)),
          ...(s.activeKey && keySet.has(s.activeKey)
            ? { activeKey: null, activeMeta: null, activeSolids: null, activeSolidBboxes: null }
            : {}),
          statusMessage: `Removed ${uniqueKeys.length} design${uniqueKeys.length === 1 ? '' : 's'} from your library.`,
        };
      });

      try {
        let nextLibrary = get().library;
        if (get().connected) {
          try {
            const res = await bridgeLibraryDelete(get().bridgeUrl, uniqueKeys, {
              keepInCatalog: false,
            });
            nextLibrary = recomputeLibraryIndex(res.library);
          } catch {
            // Keep local removal even if Bridge is offline.
          }
        }
        await writeOpfsLibraryIndex(nextLibrary).catch(() => {});
        set({ library: nextLibrary });
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    restoreHiddenDesigns: () => {
      writeStoredKeyList(HIDDEN_SCAN_KEYS_KEY, []);
      set({
        hiddenFromScanKeys: [],
        statusMessage: 'Restored hidden designs. Re-scan Fusion Hub to bring back any removed cloud entries.',
      });
    },

    importLocalFolder: async (files) => {
      try {
        set({ statusMessage: 'Reading folder into browser library cache…', errorMessage: null });
        const result = await importLibraryFolderFiles(files, get().library);
        set({
          library: result.index,
          statusMessage: `Loaded ${result.importedDesigns} design(s) (${result.importedFiles} file(s)) from disk into offline browser cache.`,
        });
        hydrateAllMissingThumbsSorted();
        const firstKey = Object.keys(result.index.designs)[0] ?? null;
        if (!get().activeKey && firstKey) {
          void get().selectDesign(firstKey);
        }
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    linkLocalLibraryFolder: async () => {
      try {
        set({ errorMessage: null });
        if (!isDirectoryLinkSupported()) {
          const origin = typeof window !== 'undefined' ? window.location.origin : '';
          set({
            errorMessage:
              `Direct zero-copy folder linking is disabled by this browser on ${origin || 'this page'}. Open Kerno on http://localhost (or https://mycad.space) in Chrome/Edge so it can read your folder in place without duplicating files into browser cache.`,
          });
          return;
        }
        const picked = await pickLinkedLibraryDir();
        if (!picked) return;
        set({
          linkedFolderName: picked.name,
          linkedFolderActive: true,
          linkedFolderNeedsPermission: false,
          statusMessage: `Linking "${picked.name}" directly on disk (no copying or uploading)…`,
        });
        const idx = await readOpfsLibraryIndex();
        const nextLib = idx ?? emptyLibraryIndex();
        const count = Object.keys(nextLib.designs).length;
        set({
          library: nextLib,
          thumbs: {},
          activeKey: null,
          activeMeta: null,
          activeSolids: null,
          statusMessage:
            count > 0
              ? `Linked "${picked.name}" directly on disk (${count} design(s) — zero copy, no upload). Link this same folder in both mycad.space and local Kerno to share one library.`
              : `Linked folder "${picked.name}" directly on disk. Point Fusion Bridge here (or export designs into it) to share one library across mycad.space and local Kerno.`,
        });
        hydrateAllMissingThumbsSorted();
        const firstKey = Object.keys(nextLib.designs)[0] ?? null;
        if (firstKey) {
          void get().selectDesign(firstKey);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/system files|not allowed|SecurityError/i.test(msg)) {
          set({
            errorMessage:
              'Chrome blocks linking directly inside AppData / system folders. Move or point your library to a normal folder like Documents\\kerno-fusion-library (or D:\\kerno-fusion-library), then link it here.',
          });
          return;
        }
        set({ errorMessage: msg });
      }
    },

    reconnectLocalLibraryFolder: async () => {
      try {
        set({ errorMessage: null });
        const res = await reconnectLinkedLibraryDir();
        if (!res.granted) {
          set({
            linkedFolderActive: false,
            linkedFolderNeedsPermission: true,
            statusMessage: 'Folder permission was not granted. Click Reconnect Folder or pick another folder.',
          });
          return;
        }
        const idx = await readOpfsLibraryIndex();
        const nextLib = idx ?? emptyLibraryIndex();
        const count = Object.keys(nextLib.designs).length;
        set({
          linkedFolderName: res.name,
          linkedFolderActive: true,
          linkedFolderNeedsPermission: false,
          library: nextLib,
          thumbs: {},
          statusMessage: `Reconnected "${res.name}" directly on disk (${count} design(s) — zero copy).`,
        });
        hydrateAllMissingThumbsSorted();
        const firstKey = Object.keys(nextLib.designs)[0] ?? null;
        if (!get().activeKey && firstKey) {
          void get().selectDesign(firstKey);
        }
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    unlinkLocalLibraryFolder: async () => {
      try {
        await unlinkLibraryDir();
        const cached = await readOpfsLibraryIndex();
        set({
          linkedFolderName: null,
          linkedFolderActive: false,
          linkedFolderNeedsPermission: false,
          library: cached ?? emptyLibraryIndex(),
          thumbs: {},
          statusMessage: 'Unlinked local folder (using browser cache).',
        });
        hydrateAllMissingThumbsSorted();
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    clearBrowserLibraryCache: async () => {
      try {
        set({ errorMessage: null });
        await clearOpfsLibraryCache();
        if (!get().linkedFolderActive && !get().connected) {
          set({
            library: emptyLibraryIndex(),
            thumbs: {},
            activeKey: null,
            activeMeta: null,
            activeSolids: null,
            statusMessage:
              'Cleared duplicate browser cache (OPFS). Your real folder on disk was NOT touched.',
          });
        } else {
          set({
            statusMessage:
              'Cleared duplicate browser cache (OPFS). Your real folder on disk and linked folder were NOT touched.',
          });
        }
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    changeBridgeLibraryDir: async (manualPath?: string) => {
      try {
        set({ errorMessage: null });
        if (await isLocalDiskLibraryAvailable()) {
          const res =
            typeof manualPath === 'string'
              ? await setLocalDiskLibraryDir(manualPath)
              : await pickLocalDiskLibraryDir();
          if (!res || ('cancelled' in res && res.cancelled)) return;
          const nextLib = (await readLocalDiskLibraryIndex()) ?? emptyLibraryIndex();
          nextLib.libraryDir = res.libraryDir;
          set({
            library: nextLib,
            thumbs: {},
            statusMessage: `Fusion Library folder set to: ${res.libraryDir}`,
          });
          hydrateAllMissingThumbsSorted();
          return;
        }
        if (!get().connected) {
          set({ errorMessage: 'Connect Fusion Bridge first to change where Fusion exports designs.' });
          return;
        }
        const res =
          typeof manualPath === 'string'
            ? await bridgeLibrarySetDir(get().bridgeUrl, manualPath)
            : await bridgeLibraryPickDir(get().bridgeUrl);
        if ('cancelled' in res && res.cancelled) return;
        const nextLib = res.library
          ? recomputeLibraryIndex({ ...emptyLibraryIndex(), ...res.library })
          : get().library;
        if (res.libraryDir) nextLib.libraryDir = res.libraryDir;
        set({
          library: nextLib,
          thumbs: {},
          statusMessage: res.libraryDir
            ? `Fusion Bridge now saves & reads designs in: ${res.libraryDir}`
            : 'Updated Fusion Bridge library folder.',
        });
        await writeOpfsLibraryIndex(nextLib);
        hydrateAllMissingThumbsSorted();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Unknown path|404/i.test(msg)) {
          set({
            errorMessage:
              'Update FusionKernoBridge.py from Settings → Fusion bridge and restart the add-in in Fusion 360 to pick a custom Bridge folder.',
          });
          return;
        }
        set({ errorMessage: msg });
      }
    },

    openLibraryFolder: async () => {
      const isWindows =
        typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || navigator.userAgent || '');
      const defaultDir = isWindows ? '%USERPROFILE%\\kerno-fusion-library' : '~/kerno-fusion-library';
      const knownDir = get().library.libraryDir || defaultDir;
      const copyPath = async (): Promise<boolean> => {
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(knownDir);
            return true;
          }
        } catch {
          // Clipboard may be unavailable without user gesture / insecure context.
        }
        return false;
      };
      try {
        set({ errorMessage: null });
        if (await isLocalDiskLibraryAvailable()) {
          if (await openLocalDiskLibraryDir()) {
            set({ statusMessage: `Opened local library folder: ${knownDir}` });
            return;
          }
        }
        if (get().connected) {
          try {
            const res = await bridgeLibraryOpenFolder(get().bridgeUrl);
            const dir = res.libraryDir || knownDir;
            set({
              statusMessage: dir ? `Opened local library folder: ${dir}` : 'Opened local library folder.',
            });
            return;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (/Unknown path|404/i.test(msg)) {
              const copied = await copyPath();
              set({
                statusMessage: copied
                  ? `Copied your local designs folder (${knownDir}) — paste into File Explorer / Finder. Update FusionKernoBridge.py (Settings → Fusion bridge) and restart the add-in to open it in one click.`
                  : `Your local designs folder is ${knownDir}. Update FusionKernoBridge.py (Settings → Fusion bridge) and restart the add-in to open it in one click.`,
              });
              return;
            }
            throw err;
          }
        }
        const copied = await copyPath();
        set({
          statusMessage: copied
            ? `Copied folder path (${knownDir}) — paste into File Explorer / Finder, or connect Fusion Bridge to open it automatically.`
            : `Local Fusion Library folder: ${knownDir} (connect Fusion Bridge to open it automatically).`,
        });
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    exportAllDesignsToFolder: async () => {
      try {
        set({ errorMessage: null });
        const merged = buildMergedFusionDesigns(get().library.designs, get().cloudDesigns);
        const entries = Object.values(merged).filter((d) => Object.keys(d.files ?? {}).length > 0);
        if (entries.length === 0) {
          set({ errorMessage: 'No exported designs available to save yet.' });
          return;
        }

        const mergedIndex: LibraryIndex = {
          ...get().library,
          designs: merged,
          designCount: Object.keys(merged).length,
          exportedCount: entries.length,
        };
        const indexBytes = new TextEncoder().encode(JSON.stringify(mergedIndex, null, 2));

        type DirHandle = {
          getDirectoryHandle: (name: string, opts?: { create?: boolean }) => Promise<DirHandle>;
          getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<{
            createWritable: () => Promise<{ write: (data: Uint8Array) => Promise<void>; close: () => Promise<void> }>;
          }>;
        };
        const picker = (window as unknown as { showDirectoryPicker?: (opts?: { mode?: string }) => Promise<DirHandle> })
          .showDirectoryPicker;

        if (typeof picker === 'function') {
          let rootDir: DirHandle;
          try {
            rootDir = await picker({ mode: 'readwrite' });
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') return;
            throw err;
          }
          set({ statusMessage: `Exporting 0/${entries.length} designs to folder…` });
          const idxFh = await rootDir.getFileHandle('library.json', { create: true });
          const idxW = await idxFh.createWritable();
          await idxW.write(indexBytes);
          await idxW.close();

          const designsDir = await rootDir.getDirectoryHandle('designs', { create: true });
          let exportedDesigns = 0;
          let exportedFiles = 0;
          for (let i = 0; i < entries.length; i += 1) {
            const entry = entries[i]!;
            set({ statusMessage: `Exporting ${i + 1}/${entries.length}: ${entry.name}…` });
            const keyDir = await designsDir.getDirectoryHandle(entry.key, { create: true });
            const filenames = Object.keys(entry.files ?? {});
            let wroteAny = false;
            for (const filename of filenames) {
              try {
                const bytes = await get().loadFileBytes(entry.key, filename);
                const fh = await keyDir.getFileHandle(filename, { create: true });
                const w = await fh.createWritable();
                await w.write(bytes);
                await w.close();
                exportedFiles += 1;
                wroteAny = true;
              } catch {
                // Skip unavailable optional file and continue exporting the rest.
              }
            }
            if (wroteAny) exportedDesigns += 1;
          }
          set({
            statusMessage: `Exported ${exportedDesigns} design(s) (${exportedFiles} files) to folder. Click "Use Folder…" on any local Kerno instance to read it directly with zero copying.`,
          });
          return;
        }

        // Fallback for browsers without showDirectoryPicker (Safari/Firefox): build a single .zip archive.
        const { zipStore } = await import('../core/io/threeMf');
        const zipFiles: { name: string; data: Uint8Array }[] = [
          { name: 'kerno-fusion-library/library.json', data: indexBytes },
        ];
        let exportedDesigns = 0;
        for (let i = 0; i < entries.length; i += 1) {
          const entry = entries[i]!;
          set({ statusMessage: `Packing ${i + 1}/${entries.length}: ${entry.name}…` });
          const filenames = Object.keys(entry.files ?? {});
          let wroteAny = false;
          for (const filename of filenames) {
            try {
              const bytes = await get().loadFileBytes(entry.key, filename);
              zipFiles.push({ name: `kerno-fusion-library/designs/${entry.key}/${filename}`, data: bytes });
              wroteAny = true;
            } catch {
              // Skip unavailable file.
            }
          }
          if (wroteAny) exportedDesigns += 1;
        }
        const zipBytes = zipStore(zipFiles);
        const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'kerno-fusion-library.zip';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        set({
          statusMessage: `Downloaded kerno-fusion-library.zip (${exportedDesigns} design(s)). Unzip it and pick the folder with "Use Folder…" on local Kerno.`,
        });
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    refreshCloudLibrary: async (opts) => {
      if (!useCloudStore.getState().allowance.fusionLibraryEnabled) {
        set({ cloudDesigns: {}, cloudUsage: null, cloudError: null });
        return;
      }
      if (cloudRefreshInFlight) {
        await cloudRefreshInFlight;
        return;
      }
      set({ cloudLoading: true, cloudError: null });
      cloudRefreshInFlight = (async () => {
        try {
          const res = await fetchCloudFusionLibrary();
          const map: Record<string, CloudFusionDesignSummary> = {};
          for (const d of res.designs) {
            map[d.key] = d;
          }
          set({
            cloudDesigns: map,
            cloudUsage: res.usage,
            cloudR2Configured: res.r2Configured,
            cloudLoading: false,
            cloudError: null,
          });
          cloudThumbBackoffUntil = 0;
          // Hydrate ALL missing thumbnails (OPFS first, then Cloud Vault) in current UI sort order.
          if (get().open) {
            hydrateAllMissingThumbsSorted();
            if (!get().activeKey) {
              const firstCloudKey = res.designs[0]?.key ?? null;
              if (firstCloudKey) {
                void get().selectDesign(firstCloudKey);
              }
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const hasLocal = Object.keys(get().library.designs).length > 0;
          set({
            cloudLoading: false,
            cloudError: msg,
            ...(!opts?.silent || !hasLocal ? { errorMessage: msg } : {}),
          });
        } finally {
          cloudRefreshInFlight = null;
        }
      })();
      await cloudRefreshInFlight;
    },

    cancelCloudSync: () => {
      cloudSyncCancelRequested = true;
      set((s) => ({
        cloudSyncJob: s.cloudSyncJob ? { ...s.cloudSyncJob, cancelled: true } : null,
      }));
    },

    syncKeysToCloud: async (keys) => {
      if (!useCloudStore.getState().allowance.fusionLibraryEnabled) {
        useCloudStore.getState().openAuthModal('pro');
        return;
      }
      const uniqueKeys = Array.from(new Set(keys)).filter((k) => Boolean(get().library.designs[k]));
      if (uniqueKeys.length === 0) {
        set({ errorMessage: 'Select at least one local design to upload to cloud.' });
        return;
      }
      if (get().cloudSyncJob?.active) return;

      cloudSyncCancelRequested = false;
      set({
        errorMessage: null,
        cloudSyncJob: {
          active: true,
          mode: 'upload',
          done: 0,
          total: uniqueKeys.length,
          currentKey: uniqueKeys[0] ?? null,
          currentName: get().library.designs[uniqueKeys[0]!]?.name || uniqueKeys[0]!,
          bytesTransferred: 0,
          uploadedFiles: 0,
          skippedFiles: 0,
          downloadedFiles: 0,
          cancelled: false,
          error: null,
          finishedMessage: null,
        },
      });

      let bytesTransferred = 0;
      let uploadedFiles = 0;
      let skippedFiles = 0;
      let done = 0;

      try {
        for (const key of uniqueKeys) {
          if (cloudSyncCancelRequested || pendingDeletedKeys.has(key)) continue;
          const entry = get().library.designs[key];
          if (!entry) {
            done += 1;
            continue;
          }
          set((s) => ({
            cloudSyncJob: s.cloudSyncJob
              ? {
                  ...s.cloudSyncJob,
                  done,
                  currentKey: key,
                  currentName: entry.name || key,
                  currentFile: 'meta.json',
                }
              : null,
          }));

          // Load full metadata if available locally/via bridge so bodies & parameters travel cleanly.
          let parsedMeta: LibraryDesignMeta | null = null;
          let metaBytes: Uint8Array | null = null;
          if (entry.files?.['meta.json'] || get().connected) {
            try {
              metaBytes = await get().loadFileBytes(key, 'meta.json');
              parsedMeta = JSON.parse(new TextDecoder().decode(metaBytes)) as LibraryDesignMeta;
            } catch {
              parsedMeta = null;
            }
          }

          await putCloudFusionMeta(key, entry, parsedMeta);

          const existingCloud = get().cloudDesigns[key];
          const cloudFileMap = new Map(
            (existingCloud?.files ?? []).map((f) => [f.filename, f]),
          );
          const nextCloudFiles = [...(existingCloud?.files ?? [])];

          const candidateNames = Array.from(
            new Set([
              ...Object.keys(entry.files ?? {}),
              ...(metaBytes ? ['meta.json'] : []),
            ]),
          ).filter((n): n is FusionLibraryCloudFilename => isCloudSyncableFilename(n));

          for (const filename of candidateNames) {
            if (cloudSyncCancelRequested || pendingDeletedKeys.has(key)) break;
            set((s) => ({
              cloudSyncJob: s.cloudSyncJob
                ? { ...s.cloudSyncJob, currentFile: filename }
                : null,
            }));

            const fileBytes =
              filename === 'meta.json' && metaBytes
                ? metaBytes
                : await get().loadFileBytes(key, filename);
            if (fileBytes.byteLength === 0) continue;

            const hash = await sha256Bytes(fileBytes);
            const prevCloudFile = cloudFileMap.get(filename);
            if (
              prevCloudFile &&
              prevCloudFile.contentHash === hash &&
              prevCloudFile.sizeBytes === fileBytes.byteLength
            ) {
              skippedFiles += 1;
              continue;
            }

            const uploaded = await putCloudFusionFile(key, filename, fileBytes, hash);
            if (uploaded.unchanged) {
              skippedFiles += 1;
            } else {
              uploadedFiles += 1;
              bytesTransferred += fileBytes.byteLength;
            }
            const fileRecord = {
              filename,
              sizeBytes: fileBytes.byteLength,
              contentHash: uploaded.contentHash || hash,
              updatedAt: new Date().toISOString(),
            };
            const idx = nextCloudFiles.findIndex((f) => f.filename === filename);
            if (idx >= 0) nextCloudFiles[idx] = fileRecord;
            else nextCloudFiles.push(fileRecord);
          }

          if (pendingDeletedKeys.has(key) || !get().library.designs[key]) {
            await deleteCloudFusionDesign(key).catch(() => {});
            done += 1;
            continue;
          }
          done += 1;
          const totalEntryBytes = nextCloudFiles.reduce((acc, f) => acc + f.sizeBytes, 0);
          const updatedSummary: CloudFusionDesignSummary = {
            key,
            designId: entry.designId || '',
            name: entry.name || key,
            project: entry.project || '',
            folderPath: entry.folderPath || entry.folder || '',
            version: entry.version || '',
            updated: entry.updated || '',
            exportedAt: entry.exportedAt ?? null,
            bodyCount: entry.bodyCount ?? 0,
            totalBytes: totalEntryBytes,
            metaJson: parsedMeta ? JSON.stringify(parsedMeta) : existingCloud?.metaJson ?? null,
            files: nextCloudFiles,
            updatedAt: new Date().toISOString(),
          };
          set((s) => ({
            cloudDesigns: { ...s.cloudDesigns, [key]: updatedSummary },
            cloudSyncJob: s.cloudSyncJob
              ? {
                  ...s.cloudSyncJob,
                  done,
                  bytesTransferred,
                  uploadedFiles,
                  skippedFiles,
                }
              : null,
          }));
        }

        await get().refreshCloudLibrary({ silent: true });
        const cancelled = cloudSyncCancelRequested;
        const msg = cancelled
          ? `Cloud upload stopped (${done}/${uniqueKeys.length} processed, ${uploadedFiles} uploaded, ${skippedFiles} unchanged skipped).`
          : `Synced ${uniqueKeys.length} design(s) to Cloud (${uploadedFiles} file(s) uploaded, ${skippedFiles} unchanged skipped).`;
        set((s) => ({
          statusMessage: msg,
          cloudSyncJob: s.cloudSyncJob
            ? {
                ...s.cloudSyncJob,
                active: false,
                currentFile: undefined,
                cancelled,
                finishedMessage: msg,
              }
            : null,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          errorMessage: msg,
          cloudSyncJob: s.cloudSyncJob
            ? {
                ...s.cloudSyncJob,
                active: false,
                error: msg,
                finishedMessage: null,
              }
            : null,
        }));
      } finally {
        cloudSyncCancelRequested = false;
        if (!get().cloudSyncJob?.error && !get().cloudSyncJob?.cancelled && autoCloudSyncQueue.size > 0) {
          const nextBatch = Array.from(autoCloudSyncQueue);
          autoCloudSyncQueue.clear();
          setTimeout(() => {
            if (get().autoCloudSync && !get().cloudSyncJob?.active) {
              void get().syncKeysToCloud(nextBatch);
            }
          }, 250);
        }
      }
    },

    downloadKeysFromCloud: async (keys) => {
      if (!useCloudStore.getState().allowance.fusionLibraryEnabled) {
        useCloudStore.getState().openAuthModal('pro');
        return;
      }
      const uniqueKeys = Array.from(new Set(keys)).filter((k) => Boolean(get().cloudDesigns[k]));
      if (uniqueKeys.length === 0) {
        set({ errorMessage: 'No cloud-synced designs selected to download.' });
        return;
      }
      if (get().cloudSyncJob?.active) return;

      cloudSyncCancelRequested = false;
      set({
        errorMessage: null,
        cloudSyncJob: {
          active: true,
          mode: 'download',
          done: 0,
          total: uniqueKeys.length,
          currentKey: uniqueKeys[0] ?? null,
          currentName: get().cloudDesigns[uniqueKeys[0]!]?.name || uniqueKeys[0]!,
          bytesTransferred: 0,
          uploadedFiles: 0,
          skippedFiles: 0,
          downloadedFiles: 0,
          cancelled: false,
          error: null,
          finishedMessage: null,
        },
      });

      let bytesTransferred = 0;
      let downloadedFiles = 0;
      let skippedFiles = 0;
      let done = 0;
      let nextLibrary = get().library;

      try {
        for (const key of uniqueKeys) {
          if (cloudSyncCancelRequested) break;
          const cloudEntry = get().cloudDesigns[key];
          if (!cloudEntry) {
            done += 1;
            continue;
          }
          set((s) => ({
            cloudSyncJob: s.cloudSyncJob
              ? {
                  ...s.cloudSyncJob,
                  done,
                  currentKey: key,
                  currentName: cloudEntry.name || key,
                  currentFile: 'checking cache…',
                }
              : null,
          }));

          const baseLocal =
            nextLibrary.designs[key] ?? cloudSummaryToLibraryEntry(cloudEntry);
          const nextFiles = { ...(baseLocal.files ?? {}) };

          for (const cf of cloudEntry.files) {
            if (cloudSyncCancelRequested) break;
            set((s) => ({
              cloudSyncJob: s.cloudSyncJob
                ? { ...s.cloudSyncJob, currentFile: cf.filename }
                : null,
            }));

            const existingOpfs = await readOpfsLibraryFile(key, cf.filename);
            if (existingOpfs && existingOpfs.byteLength === cf.sizeBytes) {
              const localHash = await sha256Bytes(existingOpfs);
              if (localHash === cf.contentHash) {
                skippedFiles += 1;
                if (!nextFiles[cf.filename]) {
                  nextFiles[cf.filename] = {
                    filename: cf.filename,
                    size: existingOpfs.byteLength,
                    mime: cf.filename.endsWith('.png')
                      ? 'image/png'
                      : cf.filename.endsWith('.json')
                        ? 'application/json'
                        : 'application/octet-stream',
                    updatedAt: cf.updatedAt,
                  };
                }
                continue;
              }
            }

            let downloaded: Uint8Array;
            try {
              downloaded = await downloadCloudFusionFile(key, cf.filename);
            } catch (fileErr) {
              // Keep prior verified files; leave this design incomplete for Resume.
              const fileMsg = fileErr instanceof Error ? fileErr.message : String(fileErr);
              set({
                errorMessage: `${cloudEntry.name || key}: ${fileMsg}`,
              });
              break;
            }
            const hash = await sha256Bytes(downloaded);
            const verified = verifyDownloadedCloudFile(
              cf.filename,
              downloaded,
              { sizeBytes: cf.sizeBytes, contentHash: cf.contentHash },
              hash,
            );
            if (!verified.ok) {
              // Do not index truncated bytes as a finished import — leave prior
              // good cache (if any) and surface the failure so Resume can retry.
              set({ errorMessage: `${cloudEntry.name || key}: ${verified.reason}` });
              break;
            }
            await writeOpfsLibraryFile(key, cf.filename, downloaded);
            downloadedFiles += 1;
            bytesTransferred += downloaded.byteLength;
            nextFiles[cf.filename] = {
              filename: cf.filename,
              size: downloaded.byteLength,
              mime: cf.filename.endsWith('.png')
                ? 'image/png'
                : cf.filename.endsWith('.json')
                  ? 'application/json'
                  : 'application/octet-stream',
              updatedAt: cf.updatedAt,
            };
          }

          // Persist whatever verified pieces landed — even when the user stops mid-design —
          // so Resume can continue. Never claim the design is fully imported until
          // assessLibraryImport says every expected cloud file is present.
          const designAssessment = assessLibraryImport(
            { ...baseLocal, files: nextFiles },
            cloudEntry,
          );
          nextLibrary = recomputeLibraryIndex({
            ...nextLibrary,
            designs: {
              ...nextLibrary.designs,
              [key]: {
                ...baseLocal,
                files: nextFiles,
                lastError: designAssessment.complete ? null : baseLocal.lastError ?? null,
              },
            },
          });
          await writeOpfsLibraryIndex(nextLibrary).catch(() => {});
          void syncThumbForKey(key);
          done += 1;
          set((s) => ({
            library: nextLibrary,
            cloudSyncJob: s.cloudSyncJob
              ? {
                  ...s.cloudSyncJob,
                  done,
                  bytesTransferred,
                  downloadedFiles,
                  skippedFiles,
                }
              : null,
          }));
        }

        const cancelled = cloudSyncCancelRequested;
        const incompleteAfter = uniqueKeys.filter((k) => {
          const local = get().library.designs[k];
          const cloud = get().cloudDesigns[k];
          if (!local || !cloud) return false;
          return assessLibraryImport(local, cloud).incomplete;
        });
        const msg = cancelled
          ? `Cloud download stopped (${done}/${uniqueKeys.length} designs, ${downloadedFiles} downloaded, ${skippedFiles} already cached)${
              incompleteAfter.length > 0
                ? ` — ${incompleteAfter.length} still incomplete (use Resume)`
                : ''
            }.`
          : incompleteAfter.length > 0
            ? `Cached ${uniqueKeys.length} cloud design(s); ${incompleteAfter.length} still incomplete (missing pieces — use Resume).`
            : `Cached ${uniqueKeys.length} cloud design(s) offline (${downloadedFiles} file(s) downloaded, ${skippedFiles} already matched).`;
        set((s) => ({
          statusMessage: msg,
          cloudSyncJob: s.cloudSyncJob
            ? {
                ...s.cloudSyncJob,
                active: false,
                currentFile: undefined,
                cancelled,
                finishedMessage: msg,
              }
            : null,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          errorMessage: msg,
          cloudSyncJob: s.cloudSyncJob
            ? {
                ...s.cloudSyncJob,
                active: false,
                error: msg,
                finishedMessage: null,
              }
            : null,
        }));
      } finally {
        cloudSyncCancelRequested = false;
      }
    },

    resumeIncompleteImport: async (key) => {
      const local = get().library.designs[key];
      const cloud = get().cloudDesigns[key] ?? null;
      const entry =
        local ?? (cloud ? cloudSummaryToLibraryEntry(cloud) : null);
      if (!entry) {
        set({ errorMessage: 'Design not found in library or cloud vault.' });
        return;
      }
      const assessment = assessLibraryImport(local ?? entry, cloud);
      if (!assessment.incomplete) {
        set({ statusMessage: `"${entry.name}" is already complete.` });
        return;
      }
      if (assessment.action === 'download') {
        await get().downloadKeysFromCloud([key]);
        return;
      }
      if (assessment.action === 'upload') {
        await get().syncKeysToCloud([key]);
        return;
      }
      // export / update / retry
      await get().exportKeys([key], { overwrite: true });
    },

    deleteKeysFromCloud: async (keys) => {
      if (!useCloudStore.getState().allowance.fusionLibraryEnabled) {
        useCloudStore.getState().openAuthModal('pro');
        return;
      }
      const uniqueKeys = Array.from(new Set(keys)).filter((k) => Boolean(get().cloudDesigns[k]));
      if (uniqueKeys.length === 0) return;
      try {
        const nextCloud = { ...get().cloudDesigns };
        for (const key of uniqueKeys) {
          await deleteCloudFusionDesign(key);
          delete nextCloud[key];
        }
        set({
          cloudDesigns: nextCloud,
          statusMessage: `Removed ${uniqueKeys.length} design(s) from Cloud storage (local copies untouched).`,
        });
        await get().refreshCloudLibrary({ silent: true });
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    wipeCloudLibrary: async () => {
      if (!useCloudStore.getState().allowance.fusionLibraryEnabled) {
        useCloudStore.getState().openAuthModal('pro');
        return;
      }
      try {
        const res = await wipeCloudFusionLibrary();
        set({
          cloudDesigns: {},
          cloudUsage: get().cloudUsage
            ? { ...get().cloudUsage!, designCount: 0, totalBytes: 0 }
            : null,
          statusMessage: `Cleared ${res.deletedDesigns} Fusion Library design(s) from Cloud storage. Your saved Kerno designs and local folder are untouched.`,
          errorMessage: null,
        });
        await get().refreshCloudLibrary({ silent: true });
      } catch (err) {
        set({ errorMessage: err instanceof Error ? err.message : String(err) });
      }
    },

    clearMessages: () => {
      stopPolling();
      set((s) => ({
        statusMessage: null,
        errorMessage: null,
        ...(s.job && (s.job.state !== 'queued' && s.job.state !== 'running' || Boolean(s.errorMessage))
          ? { job: null }
          : {}),
      }));
    },
  };
});

export function buildMergedFusionDesigns(
  localDesigns: Record<string, LibraryDesignEntry>,
  cloudDesigns: Record<string, CloudFusionDesignSummary>,
): Record<string, LibraryDesignEntry> {
  const merged: Record<string, LibraryDesignEntry> = {};
  for (const [key, cloud] of Object.entries(cloudDesigns)) {
    if (!localDesigns[key]) {
      merged[key] = cloudSummaryToLibraryEntry(cloud);
    }
  }
  for (const [key, local] of Object.entries(localDesigns)) {
    merged[key] = local;
  }
  return merged;
}

export function sortAndFilterLibraryDesigns(
  designs: Record<string, LibraryDesignEntry>,
  opts: {
    search: string;
    filter: LibraryFilter;
    projectFilter: string;
    sortBy: LibrarySort;
    sortDir: 'asc' | 'desc';
    cloudDesigns?: Record<string, CloudFusionDesignSummary>;
    walkResults?: Record<string, LibraryWalkRecord>;
  },
): LibraryDesignEntry[] {
  const q = opts.search.trim().toLowerCase();
  const dir = opts.sortDir === 'asc' ? 1 : -1;
  const cloudMap = opts.cloudDesigns ?? {};
  const walkMap = opts.walkResults ?? {};

  const filtered = Object.values(designs).filter((d) => {
    if (opts.projectFilter !== 'all' && (d.project || '') !== opts.projectFilter) {
      return false;
    }
    if (opts.filter === 'has-step' && !d.hasStep) return false;
    if (opts.filter === 'has-manifest' && !d.hasManifest) return false;
    if (opts.filter === 'no-manifest' && !(d.hasStep && !d.hasManifest)) return false;
    if (opts.filter === 'not-exported' && (d.hasStep || Object.keys(d.files ?? {}).length > 0)) {
      return false;
    }
    if (opts.filter === 'needs-update' && !d.needsUpdate) return false;
    if (opts.filter === 'walk-clean' && walkMap[d.key]?.status !== 'clean') return false;
    if (opts.filter === 'walk-issues') {
      const st = walkMap[d.key]?.status;
      if (st !== 'warnings' && st !== 'errors') return false;
    }
    if (opts.filter === 'incomplete' && !assessLibraryImport(d, cloudMap[d.key]).incomplete) {
      return false;
    }
    if (opts.filter === 'errors' && !d.lastError) return false;
    if (opts.filter === 'open' && !d.isOpen) return false;
    if (opts.filter === 'cloud-synced' && !cloudMap[d.key]) return false;
    if (!q) return true;
    const hay = `${d.name} ${d.project ?? ''} ${d.folderPath ?? d.folder ?? ''} ${d.designId}`.toLowerCase();
    return hay.includes(q);
  });

  filtered.sort((a, b) => {
    let cmp = 0;
    switch (opts.sortBy) {
      case 'name':
        cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        break;
      case 'created': {
        const ca = a.created || '';
        const cb = b.created || '';
        if (!ca && !cb) cmp = 0;
        else if (!ca) return 1;
        else if (!cb) return -1;
        else cmp = ca.localeCompare(cb);
        break;
      }
      case 'updated': {
        const ua = a.updated || '';
        const ub = b.updated || '';
        if (!ua && !ub) cmp = 0;
        else if (!ua) return 1;
        else if (!ub) return -1;
        else cmp = ua.localeCompare(ub);
        break;
      }
      case 'step-size':
        cmp = (a.stepBytes || 0) - (b.stepBytes || 0);
        break;
      case 'total-size':
        cmp = (a.totalBytes || 0) - (b.totalBytes || 0);
        break;
      case 'body-count':
        cmp = (a.bodyCount || 0) - (b.bodyCount || 0);
        break;
      case 'project':
        cmp = `${a.project || ''}/${a.name}`.localeCompare(
          `${b.project || ''}/${b.name}`,
          undefined,
          { sensitivity: 'base' },
        );
        break;
      case 'cloud-synced': {
        const ca = cloudMap[a.key] ? 1 : 0;
        const cb = cloudMap[b.key] ? 1 : 0;
        cmp = ca - cb;
        if (cmp === 0) {
          const ta = cloudMap[a.key]?.updatedAt || '';
          const tb = cloudMap[b.key]?.updatedAt || '';
          cmp = ta.localeCompare(tb);
        }
        break;
      }
    }
    if (cmp === 0) cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    return cmp * dir;
  });

  return filtered;
}

if (typeof window !== 'undefined') {
  window.addEventListener('kerno:walk-result-updated', () => {
    useFusionLibraryStore.setState({ walkResults: loadWalkResults() });
  });
  void syncWalkResultsFromLibrary();
  // Auto-connect same-origin LAN bridge proxy (`/__kerno_fusion_bridge`) on page load so
  // remote devices stay connected across refreshes without triggering Local Network prompts.
  const initialBridgeUrl = useFusionLibraryStore.getState().bridgeUrl;
  if (initialBridgeUrl && !isPrivateNetworkBridgeUrl(initialBridgeUrl)) {
    void useFusionLibraryStore.getState().connect({ silent: true });
  }
}
