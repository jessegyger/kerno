import React, { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowDownUp,
  ArrowLeft,
  Boxes,
  CheckSquare,
  Cloud,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  HardDriveDownload,
  LayoutGrid,
  Loader2,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SkipForward,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { CLOUD_SYNC_BUILD_ENABLED, formatBytes } from '../../cloud/plans';
import { useCloudStore } from '../../cloud/cloudStore';
import type { LibraryDesignEntry } from '../../fusion/bridge';
import {
  getLocalDiskThumbUrl,
  isDirectoryLinkSupported,
} from '../../fusion/fusionLibraryStorage';
import {
  buildMergedFusionDesigns,
  useFusionLibraryStore,
} from '../../fusion/fusionLibraryStore';
import { decodePreviewMeshArchive, encodePreviewMeshArchive } from '../../fusion/previewMeshCodec';
import { previewImportFileViaPreviewWorker } from '../../kernel/previewClient';
import { bytesToBase64 } from '../../session/assetStore';
import { BUNDLED_BRIDGE_BUILD } from '../FusionBridgeSetupPage';
import { FusionLibrarySettingsTab } from '../FusionLibrarySettingsTab';
import { FusionLibraryIcon } from '../menuChromeIcons';
import { registerPaletteAction } from '../paletteActions';
import { renderSolidsToPngBlob } from '../PartPreviewCanvas';
import { cssVar } from '../theme';
import { BackupDrawer } from './BackupDrawer';
import { DesignGalleryCard, DesignListRow } from './DesignCard';
import { DesignInspector } from './DesignInspector';
import {
  computeLibraryCounts,
  filterAndSortV2Designs,
  getDesignStatus,
  type V2FilterKey,
  type V2SortKey,
} from './helpers';
import { useFusionLibraryVersionStore } from './versionPref';

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type ViewMode = 'gallery' | 'split';

interface WindowRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const WIN_RESIZE_HANDLES: ReadonlyArray<{ dir: ResizeDir; style: CSSProperties }> = [
  { dir: 'n', style: { top: -3, left: 10, right: 10, height: 6, cursor: 'ns-resize' } },
  { dir: 's', style: { bottom: -3, left: 10, right: 10, height: 6, cursor: 'ns-resize' } },
  { dir: 'w', style: { left: -3, top: 10, bottom: 10, width: 6, cursor: 'ew-resize' } },
  { dir: 'e', style: { right: -3, top: 10, bottom: 10, width: 6, cursor: 'ew-resize' } },
  { dir: 'nw', style: { top: -4, left: -4, width: 12, height: 12, cursor: 'nwse-resize' } },
  { dir: 'ne', style: { top: -4, right: -4, width: 12, height: 12, cursor: 'nesw-resize' } },
  { dir: 'sw', style: { bottom: -4, left: -4, width: 12, height: 12, cursor: 'nesw-resize' } },
  { dir: 'se', style: { bottom: -4, right: -4, width: 12, height: 12, cursor: 'nwse-resize' } },
];

function defaultWindowRect(): WindowRect {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
  const w = Math.max(760, Math.min(vw - 24, Math.round(vw * 0.96)));
  const h = Math.max(540, Math.min(vh - 24, Math.round(vh * 0.92)));
  return {
    x: Math.max(8, Math.round((vw - w) / 2)),
    y: Math.max(8, Math.round((vh - h) / 2)),
    w,
    h,
  };
}

const topBtn = (active = false, primary = false): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 30,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${
    primary || active ? cssVar('accent-border-strong') : cssVar('border')
  }`,
  background: primary || active ? cssVar('accent-soft') : cssVar('surface-raised'),
  color: primary || active ? cssVar('accent') : cssVar('text'),
  fontSize: 12,
  fontWeight: primary || active ? 650 : 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flex: 'none',
});

const iconBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 30,
  height: 30,
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface-raised'),
  color: cssVar('text-muted'),
  cursor: 'pointer',
  padding: 0,
  flex: 'none',
};

const filterPill = (active: boolean): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 27,
  padding: '0 10px',
  borderRadius: 999,
  border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
  background: active ? cssVar('accent-soft') : 'transparent',
  color: active ? cssVar('accent') : cssVar('text-muted'),
  fontSize: 11.5,
  fontWeight: active ? 650 : 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flex: 'none',
});

const ctxMenuItem = (danger = false): CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '7px 10px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: danger ? cssVar('danger') : cssVar('text'),
  fontSize: 12,
  textAlign: 'left',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
});

registerPaletteAction({
  id: 'file.fusionLibraryClassicV1',
  label: 'My Fusion Library (Classic V1)…',
  section: 'File',
  keywords: ['fusion', 'library', 'classic', 'v1', 'old'],
  icon: <FusionLibraryIcon size={14} />,
  run: () => {
    useFusionLibraryVersionStore.getState().setVersion('v1');
    void useFusionLibraryStore.getState().openPage();
  },
});

export function FusionLibraryV2() {
  const open = useFusionLibraryStore((s) => s.open);
  const ready = useFusionLibraryStore((s) => s.ready);
  const cloudLoading = useFusionLibraryStore((s) => s.cloudLoading);
  const closePage = useFusionLibraryStore((s) => s.closePage);
  const connected = useFusionLibraryStore((s) => s.connected);
  const connecting = useFusionLibraryStore((s) => s.connecting);
  const bridgeBuild = useFusionLibraryStore((s) => s.bridgeBuild);
  const library = useFusionLibraryStore((s) => s.library);
  const walkResults = useFusionLibraryStore((s) => s.walkResults);
  const hiddenFromScanKeys = useFusionLibraryStore((s) => s.hiddenFromScanKeys);
  const selectedKeys = useFusionLibraryStore((s) => s.selectedKeys);
  const activeKey = useFusionLibraryStore((s) => s.activeKey);
  const activeMeta = useFusionLibraryStore((s) => s.activeMeta);
  const activeSolids = useFusionLibraryStore((s) => s.activeSolids);
  const thumbs = useFusionLibraryStore((s) => s.thumbs);
  const formats = useFusionLibraryStore((s) => s.formats);
  const job = useFusionLibraryStore((s) => s.job);
  const refreshingLibrary = useFusionLibraryStore((s) => s.refreshingLibrary);
  const thumbBatchProgress = useFusionLibraryStore((s) => s.thumbBatchProgress);
  const statusMessage = useFusionLibraryStore((s) => s.statusMessage);
  const errorMessage = useFusionLibraryStore((s) => s.errorMessage);
  const cloudDesigns = useFusionLibraryStore((s) => s.cloudDesigns);
  const cloudSyncJob = useFusionLibraryStore((s) => s.cloudSyncJob);
  const linkedFolderNeedsPermission = useFusionLibraryStore((s) => s.linkedFolderNeedsPermission);
  const linkedFolderName = useFusionLibraryStore((s) => s.linkedFolderName);

  const connect = useFusionLibraryStore((s) => s.connect);
  const refreshLibrary = useFusionLibraryStore((s) => s.refreshLibrary);
  const refreshCloudLibrary = useFusionLibraryStore((s) => s.refreshCloudLibrary);
  const scanAllDesigns = useFusionLibraryStore((s) => s.scanAllDesigns);
  const exportKeys = useFusionLibraryStore((s) => s.exportKeys);
  const cancelActiveJob = useFusionLibraryStore((s) => s.cancelActiveJob);
  const selectDesign = useFusionLibraryStore((s) => s.selectDesign);
  const toggleSelectKey = useFusionLibraryStore((s) => s.toggleSelectKey);
  const selectKeys = useFusionLibraryStore((s) => s.selectKeys);
  const clearSelection = useFusionLibraryStore((s) => s.clearSelection);
  const prioritizeThumbs = useFusionLibraryStore((s) => s.prioritizeThumbs);
  const loadFileBytes = useFusionLibraryStore((s) => s.loadFileBytes);
  const saveThumbnail = useFusionLibraryStore((s) => s.saveThumbnail);
  const savePreviewMesh = useFusionLibraryStore((s) => s.savePreviewMesh);
  const setThumbBatchProgress = useFusionLibraryStore((s) => s.setThumbBatchProgress);
  const openInFusionImport = useFusionLibraryStore((s) => s.openInFusionImport);
  const openInFusionApp = useFusionLibraryStore((s) => s.openInFusionApp);
  const createNewDesignWithVisible = useFusionLibraryStore((s) => s.createNewDesignWithVisible);
  const downloadFile = useFusionLibraryStore((s) => s.downloadFile);
  const deleteDesigns = useFusionLibraryStore((s) => s.deleteDesigns);
  const removeDesignsFromLibrary = useFusionLibraryStore((s) => s.removeDesignsFromLibrary);
  const syncKeysToCloud = useFusionLibraryStore((s) => s.syncKeysToCloud);
  const importLocalFolder = useFusionLibraryStore((s) => s.importLocalFolder);
  const linkLocalLibraryFolder = useFusionLibraryStore((s) => s.linkLocalLibraryFolder);
  const reconnectLocalLibraryFolder = useFusionLibraryStore((s) => s.reconnectLocalLibraryFolder);
  const clearMessages = useFusionLibraryStore((s) => s.clearMessages);

  const setUiVersion = useFusionLibraryVersionStore((s) => s.setVersion);
  const cloudUser = useCloudStore((s) => s.user);
  const isProCloud = Boolean(CLOUD_SYNC_BUILD_ENABLED && cloudUser?.tier === 'pro');
  const canLinkFolder = isDirectoryLinkSupported();

  const [winRect, setWinRect] = useState<WindowRect>(() => defaultWindowRect());
  const [maximized, setMaximized] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const saved = window.localStorage.getItem('kerno.fusionLib.v2.viewMode');
      if (saved === 'gallery' || saved === 'split') return saved;
    } catch {
      // ignore
    }
    return 'gallery';
  });
  const [leftWidth, setLeftWidth] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('kerno.fusionLib.v2.leftWidth'));
      if (Number.isFinite(n) && n >= 240 && n <= 560) return n;
    } catch {
      // ignore
    }
    return 330;
  });
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<V2FilterKey>('all');
  const [projectFilter, setProjectFilter] = useState('all');
  const [sortBy, setSortBy] = useState<V2SortKey>('updated');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [backupDrawerOpen, setBackupDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [jobItemStartedAt, setJobItemStartedAt] = useState<number>(() => Date.now());
  const [elapsedNow, setElapsedNow] = useState<number>(() => Date.now());
  const [skippedBackupKeys, setSkippedBackupKeys] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('kerno.fusionLib.skippedBackupKeys.v1');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  });
  const [contextMenu, setContextMenu] = useState<{
    entry: LibraryDesignEntry;
    x: number;
    y: number;
  } | null>(null);

  const toggleSkipBackupKey = (key: string) => {
    setSkippedBackupKeys((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      try {
        window.localStorage.setItem('kerno.fusionLib.skippedBackupKeys.v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };
  const skippedBackupSet = useMemo(() => new Set(skippedBackupKeys), [skippedBackupKeys]);

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastSelectAnchorRef = useRef<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const isJobRunning = Boolean(job && (job.state === 'queued' || job.state === 'running'));
  const bridgeNeedsUpdate = Boolean(
    connected && BUNDLED_BRIDGE_BUILD && bridgeBuild && bridgeBuild !== BUNDLED_BRIDGE_BUILD,
  );

  // Reset per-item timer when the active exporting design changes, and tick every second while running
  useEffect(() => {
    if (!isJobRunning) return;
    setJobItemStartedAt(Date.now());
    setElapsedNow(Date.now());
  }, [isJobRunning, job?.currentDesignId, job?.step]);

  useEffect(() => {
    if (!isJobRunning) return;
    const id = window.setInterval(() => setElapsedNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isJobRunning]);

  // Persist view mode
  useEffect(() => {
    try {
      window.localStorage.setItem('kerno.fusionLib.v2.viewMode', viewMode);
    } catch {
      // ignore
    }
  }, [viewMode]);

  // Auto-connect to Bridge & refresh Cloud when opened (matching V1 behavior)
  useEffect(() => {
    if (!open) return;
    if (isProCloud) {
      void refreshCloudLibrary({ silent: true });
    }
    const st = useFusionLibraryStore.getState();
    if (!st.connected && !st.connecting) {
      void st.connect({ silent: true });
    }
  }, [open, isProCloud, refreshCloudLibrary]);

  // Merge local + cloud designs into ONE unified list (excluding hidden scan entries)
  const hiddenSet = useMemo(() => new Set(hiddenFromScanKeys), [hiddenFromScanKeys]);
  const allEntries = useMemo(() => {
    const merged = buildMergedFusionDesigns(library.designs, cloudDesigns);
    return Object.values(merged).filter((d) => !hiddenSet.has(d.key));
  }, [library.designs, cloudDesigns, hiddenSet]);

  const projects = useMemo(() => {
    const set = new Set<string>();
    for (const d of allEntries) if (d.project) set.add(d.project);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [allEntries]);

  const counts = useMemo(
    () => computeLibraryCounts(allEntries, cloudDesigns, skippedBackupSet),
    [allEntries, cloudDesigns, skippedBackupSet],
  );

  const filteredEntries = useMemo(
    () =>
      filterAndSortV2Designs(allEntries, {
        search,
        filter,
        projectFilter,
        sortBy,
        sortDir,
        cloudDesigns,
        skippedKeys: skippedBackupSet,
      }),
    [allEntries, search, filter, projectFilter, sortBy, sortDir, cloudDesigns, skippedBackupSet],
  );

  const statusByKey = useMemo(() => {
    const map: Record<string, ReturnType<typeof getDesignStatus>> = {};
    for (const entry of allEntries) {
      map[entry.key] = getDesignStatus(
        entry,
        cloudDesigns[entry.key],
        walkResults[entry.key],
        skippedBackupSet,
      );
    }
    return map;
  }, [allEntries, cloudDesigns, walkResults, skippedBackupSet]);

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);

  const missingBackupKeys = useMemo(
    () =>
      allEntries
        .filter((d) => Boolean(statusByKey[d.key]?.needsBackup))
        .map((d) => d.key),
    [allEntries, statusByKey],
  );

  const failedKeys = useMemo(
    () =>
      allEntries
        .filter((d) => Boolean(statusByKey[d.key]?.hasError))
        .map((d) => d.key),
    [allEntries, statusByKey],
  );

  const missingDumpKeys = useMemo(
    () =>
      allEntries
        .filter((d) => {
          const st = statusByKey[d.key];
          return st && (!st.hasDump || st.dumpOutdated) && !st.hasError && !st.skippedBackup;
        })
        .map((d) => d.key),
    [allEntries, statusByKey],
  );

  const unsyncedCloudKeys = useMemo(
    () =>
      allEntries
        .filter((d) => {
          const st = statusByKey[d.key];
          return st && (st.hasBackup || st.hasDump) && !st.hasCloud;
        })
        .map((d) => d.key),
    [allEntries, statusByKey],
  );

  const missingFromLocalCloudKeys = useMemo(
    () =>
      allEntries
        .filter((d) => Boolean(statusByKey[d.key]?.cloudOnly))
        .map((d) => d.key),
    [allEntries, statusByKey],
  );

  const activeEntry = useMemo(
    () => (activeKey ? allEntries.find((d) => d.key === activeKey) ?? null : null),
    [allEntries, activeKey],
  );

  // Prioritize thumbnails for all visible designs that actually have thumbnails
  useEffect(() => {
    if (!open || filteredEntries.length === 0) return;
    const withThumbs = filteredEntries
      .filter((d) => Boolean(d.hasThumb || d.files?.['thumb.png'] || cloudDesigns[d.key]?.files?.some((f) => f.filename === 'thumb.png')))
      .map((d) => d.key);
    if (withThumbs.length > 0) prioritizeThumbs(withThumbs);
  }, [open, filteredEntries, cloudDesigns, prioritizeThumbs]);

  // Close context menu on outside click / resize
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('pointerdown', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('resize', close);
    };
  }, [contextMenu]);

  // Keyboard navigation: Up/Down/Left/Right through designs, Enter to inspect, Escape to dismiss popovers or return to Gallery
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        if (contextMenu) {
          e.preventDefault();
          setContextMenu(null);
          return;
        }
        if (backupDrawerOpen) {
          e.preventDefault();
          setBackupDrawerOpen(false);
          return;
        }
        if (settingsOpen) {
          e.preventDefault();
          setSettingsOpen(false);
          return;
        }
        if (viewMode === 'split' && !inInput) {
          e.preventDefault();
          setViewMode('gallery');
          return;
        }
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (inInput || settingsOpen || backupDrawerOpen || filteredEntries.length === 0) return;

      const curIdx = activeKey ? filteredEntries.findIndex((d) => d.key === activeKey) : -1;

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (viewMode === 'split' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
        e.preventDefault();

        let nextIdx = curIdx;
        if (viewMode === 'split') {
          if (curIdx < 0) nextIdx = 0;
          else nextIdx = e.key === 'ArrowDown'
            ? Math.min(filteredEntries.length - 1, curIdx + 1)
            : Math.max(0, curIdx - 1);
        } else {
          // Gallery grid navigation: measure columns from DOM rows
          let cols = 1;
          const firstEl = itemRefs.current[filteredEntries[0]!.key];
          if (firstEl) {
            const firstTop = firstEl.getBoundingClientRect().top;
            let count = 0;
            for (const item of filteredEntries) {
              const el = itemRefs.current[item.key];
              if (!el) break;
              if (Math.abs(el.getBoundingClientRect().top - firstTop) < 8) count += 1;
              else break;
            }
            if (count > 0) cols = count;
          }
          if (curIdx < 0) {
            nextIdx = 0;
          } else if (e.key === 'ArrowRight') {
            nextIdx = Math.min(filteredEntries.length - 1, curIdx + 1);
          } else if (e.key === 'ArrowLeft') {
            nextIdx = Math.max(0, curIdx - 1);
          } else if (e.key === 'ArrowDown') {
            nextIdx = Math.min(filteredEntries.length - 1, curIdx + cols);
          } else if (e.key === 'ArrowUp') {
            nextIdx = Math.max(0, curIdx - cols);
          }
        }

        const nextEntry = filteredEntries[nextIdx];
        if (nextEntry && nextEntry.key !== activeKey) {
          void selectDesign(nextEntry.key);
          itemRefs.current[nextEntry.key]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      } else if (e.key === 'Enter' && viewMode === 'gallery' && activeKey) {
        e.preventDefault();
        setViewMode('split');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    open,
    viewMode,
    activeKey,
    filteredEntries,
    contextMenu,
    backupDrawerOpen,
    settingsOpen,
    selectDesign,
  ]);

  if (!open) return null;

  const handleToggleSelect = (key: string, e: React.MouseEvent) => {
    if (e.shiftKey && lastSelectAnchorRef.current) {
      const a = filteredEntries.findIndex((d) => d.key === lastSelectAnchorRef.current);
      const b = filteredEntries.findIndex((d) => d.key === key);
      if (a >= 0 && b >= 0) {
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const range = filteredEntries.slice(lo, hi + 1).map((d) => d.key);
        selectKeys(Array.from(new Set([...selectedKeys, ...range])));
        return;
      }
    }
    lastSelectAnchorRef.current = key;
    toggleSelectKey(key);
  };

  const handleCardClick = (entry: LibraryDesignEntry, e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      handleToggleSelect(entry.key, e);
      return;
    }
    void selectDesign(entry.key);
    if (viewMode === 'gallery') {
      setViewMode('split');
    }
  };

  const handlePickLocalFolder = () => {
    if (canLinkFolder) {
      void linkLocalLibraryFolder();
    } else {
      folderInputRef.current?.click();
    }
  };

  const handleBatchThumbnails = async () => {
    const candidates = allEntries.filter((d) => d.hasStep && !thumbs[d.key] && !d.hasThumb);
    if (candidates.length === 0) return;
    setThumbBatchProgress({ done: 0, total: candidates.length });
    try {
      for (let i = 0; i < candidates.length; i += 1) {
        const entry = candidates[i]!;
        setThumbBatchProgress({ done: i, total: candidates.length, currentName: entry.name });
        try {
          let solids = null;
          if (entry.hasPreviewMesh) {
            try {
              const gmeshBytes = await loadFileBytes(entry.key, 'preview.gmesh');
              const decoded = decodePreviewMeshArchive(gmeshBytes);
              if (decoded && decoded.solids.length > 0) solids = decoded.solids;
            } catch {
              // fall back to STEP
            }
          }
          if (!solids) {
            const stepBytes = await loadFileBytes(entry.key, 'model.step');
            solids = await previewImportFileViaPreviewWorker('model.step', bytesToBase64(stepBytes));
            if (solids.length > 0) {
              const archive = encodePreviewMeshArchive({
                tag: `${entry.exportedAt ?? ''}:${entry.stepBytes ?? stepBytes.byteLength}`,
                fromFusion: false,
                solids,
              });
              await savePreviewMesh(entry.key, archive).catch(() => {});
            }
          }
          if (solids && solids.length > 0) {
            const blob = await renderSolidsToPngBlob(solids);
            if (blob) await saveThumbnail(entry.key, blob);
          }
        } catch {
          // continue batch on individual failure
        }
      }
    } finally {
      setThumbBatchProgress(null);
    }
  };

  // Window drag & resize handlers
  const startWindowDrag = (e: React.PointerEvent) => {
    if (maximized || e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = { ...winRect };
    const onMove = (ev: PointerEvent) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setWinRect({
        ...startRect,
        x: Math.max(4, Math.min(vw - 160, startRect.x + (ev.clientX - startX))),
        y: Math.max(4, Math.min(vh - 80, startRect.y + (ev.clientY - startY))),
      });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startWindowResize = (dir: ResizeDir) => (e: React.PointerEvent) => {
    if (maximized || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = { ...winRect };
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      let { x, y, w, h } = startRect;
      if (dir.includes('e')) w = Math.max(720, startRect.w + dx);
      if (dir.includes('s')) h = Math.max(480, startRect.h + dy);
      if (dir.includes('w')) {
        const nextW = Math.max(720, startRect.w - dx);
        x = startRect.x + (startRect.w - nextW);
        w = nextW;
      }
      if (dir.includes('n')) {
        const nextH = Math.max(480, startRect.h - dy);
        y = startRect.y + (startRect.h - nextH);
        h = nextH;
      }
      setWinRect({ x, y, w, h });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startResizeLeft = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftWidth;
    const onMove = (ev: PointerEvent) => {
      setLeftWidth(Math.max(240, Math.min(560, startW + (ev.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        window.localStorage.setItem('kerno.fusionLib.v2.leftWidth', String(Math.round(leftWidth)));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const activeFormats = formats.length > 0 ? formats : (['step', 'f3d'] as const);
  const windowStyle: CSSProperties = maximized
    ? {
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        borderRadius: 0,
        border: 'none',
      }
    : {
        position: 'fixed',
        left: winRect.x,
        top: winRect.y,
        width: winRect.w,
        height: winRect.h,
        zIndex: 1200,
        borderRadius: 12,
        border: `1px solid ${cssVar('border-strong')}`,
        boxShadow: '0 22px 64px rgba(0, 0, 0, 0.55)',
      };

  return (
    <>
      <style>{`@keyframes kerno-flib-spin { to { transform: rotate(360deg); } }`}</style>
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        style={{ display: 'none' }}
        onChange={(e) => {
          const fl = e.target.files;
          if (fl && fl.length > 0) void importLocalFolder(fl);
          e.target.value = '';
        }}
      />

      <div
        role="dialog"
        aria-label="My Fusion Library"
        style={{
          ...windowStyle,
          display: 'flex',
          flexDirection: 'column',
          background: cssVar('surface'),
          color: cssVar('text'),
          overflow: 'hidden',
        }}
      >
        {/* 8-way resize handles */}
        {!maximized &&
          WIN_RESIZE_HANDLES.map((h) => (
            <div
              key={h.dir}
              onPointerDown={startWindowResize(h.dir)}
              style={{ position: 'absolute', zIndex: 5, ...h.style }}
            />
          ))}

        {/* TOP HEADER BAR */}
        <header
          onPointerDown={startWindowDrag}
          onDoubleClick={(e) => {
            const target = e.target as HTMLElement | null;
            if (target?.closest('button, input, select')) return;
            setMaximized((v) => !v);
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '9px 14px',
            background: cssVar('chrome'),
            borderBottom: `1px solid ${cssVar('border')}`,
            cursor: maximized ? 'default' : 'move',
            userSelect: 'none',
            flex: 'none',
          }}
        >
          {/* Left: Title + Progress Summary + V2/V1 Switcher */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <Boxes size={18} style={{ color: cssVar('accent'), flex: 'none' }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 14.5, fontWeight: 700, whiteSpace: 'nowrap' }}>
                  My Fusion Library
                </span>
                {/* V2 / Classic V1 Switcher */}
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    padding: 2,
                    borderRadius: 7,
                    background: cssVar('section-bg'),
                    border: `1px solid ${cssVar('border-strong')}`,
                  }}
                >
                  <span
                    style={{
                      padding: '2px 7px',
                      borderRadius: 5,
                      fontSize: 10.5,
                      fontWeight: 700,
                      background: cssVar('accent-soft'),
                      color: cssVar('accent'),
                    }}
                  >
                    V2
                  </span>
                  <button
                    type="button"
                    title="Switch to Classic V1 Fusion Library to compare"
                    onClick={() => setUiVersion('v1')}
                    style={{
                      padding: '2px 7px',
                      borderRadius: 5,
                      border: 'none',
                      background: 'transparent',
                      color: cssVar('text-muted'),
                      fontSize: 10.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Classic V1
                  </button>
                </div>
              </div>
              <div
                style={{
                  fontSize: 11,
                  color: cssVar('text-muted'),
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {counts.total} designs ·{' '}
                <span style={{ color: '#22c55e', fontWeight: 600 }}>{counts.backedUp} backed up</span>
                {' · '}
                <span style={{ color: '#c084fc', fontWeight: 600 }}>{counts.withDump} dumps</span>
                {library.totalBytes > 0 ? ` · ${formatBytes(library.totalBytes)}` : ''}
              </div>
            </div>
          </div>

          {/* Center: Gallery vs Split View Toggle */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              padding: 3,
              borderRadius: 9,
              background: cssVar('section-bg'),
              border: `1px solid ${cssVar('border')}`,
            }}
          >
            <button
              type="button"
              onClick={() => {
                setSettingsOpen(false);
                setViewMode('gallery');
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                height: 26,
                padding: '0 11px',
                borderRadius: 6,
                border: `1px solid ${
                  !settingsOpen && viewMode === 'gallery' ? cssVar('accent-border-strong') : 'transparent'
                }`,
                background: !settingsOpen && viewMode === 'gallery' ? cssVar('accent-soft') : 'transparent',
                color: !settingsOpen && viewMode === 'gallery' ? cssVar('accent') : cssVar('text-muted'),
                fontSize: 12,
                fontWeight: !settingsOpen && viewMode === 'gallery' ? 650 : 500,
                cursor: 'pointer',
              }}
            >
              <LayoutGrid size={13} />
              Gallery
            </button>
            <button
              type="button"
              onClick={() => {
                setSettingsOpen(false);
                setViewMode('split');
                if (!activeKey && filteredEntries[0]) {
                  void selectDesign(filteredEntries[0].key);
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                height: 26,
                padding: '0 11px',
                borderRadius: 6,
                border: `1px solid ${
                  !settingsOpen && viewMode === 'split' ? cssVar('accent-border-strong') : 'transparent'
                }`,
                background: !settingsOpen && viewMode === 'split' ? cssVar('accent-soft') : 'transparent',
                color: !settingsOpen && viewMode === 'split' ? cssVar('accent') : cssVar('text-muted'),
                fontSize: 12,
                fontWeight: !settingsOpen && viewMode === 'split' ? 650 : 500,
                cursor: 'pointer',
              }}
            >
              <Columns2 size={13} />
              Inspect & 3D
            </button>
          </div>

          {/* Right: Bridge / Backup / Refresh / Settings / Window Controls */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{ display: 'flex', alignItems: 'center', gap: 6 }}
          >
            {bridgeNeedsUpdate && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                title={`Update Fusion Bridge (${bridgeBuild} → ${BUNDLED_BRIDGE_BUILD})`}
                style={{
                  ...topBtn(false),
                  borderColor: 'rgba(245, 158, 11, 0.45)',
                  color: '#f59e0b',
                }}
              >
                <Download size={13} />
                Bridge Update
              </button>
            )}

            <button
              type="button"
              onClick={() => setBackupDrawerOpen(true)}
              style={topBtn(backupDrawerOpen, isJobRunning)}
              title="Connect Fusion 360, scan designs, run Fast Backup or Pull Dumps, and sync Cloud"
            >
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: isJobRunning
                    ? cssVar('accent')
                    : connected
                      ? '#22c55e'
                      : '#ef4444',
                }}
              />
              {isJobRunning
                ? `Backing up (${job?.completed ?? job?.step ?? 0}/${job?.total ?? 0})`
                : connected
                  ? 'Backup & Sync'
                  : 'Connect Fusion'}
            </button>

            <button
              type="button"
              style={iconBtn}
              disabled={refreshingLibrary}
              title="Refresh library"
              onClick={() => void refreshLibrary()}
            >
              <RefreshCw
                size={14}
                style={refreshingLibrary ? { animation: 'kerno-flib-spin 1s linear infinite' } : undefined}
              />
            </button>

            <button
              type="button"
              style={{
                ...iconBtn,
                borderColor: settingsOpen ? cssVar('accent-border-strong') : cssVar('border'),
                background: settingsOpen ? cssVar('accent-soft') : cssVar('surface-raised'),
                color: settingsOpen ? cssVar('accent') : cssVar('text-muted'),
              }}
              title="Library & Bridge Settings"
              onClick={() => setSettingsOpen((v) => !v)}
            >
              <Settings size={14} />
            </button>

            <button
              type="button"
              style={iconBtn}
              title={maximized ? 'Restore window' : 'Maximize'}
              onClick={() => setMaximized((v) => !v)}
            >
              {maximized ? <Copy size={13} /> : <Square size={13} />}
            </button>

            <button
              type="button"
              style={iconBtn}
              title="Close"
              onClick={() => closePage()}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* One-click reconnect bar if linked local folder needs browser permission */}
        {linkedFolderNeedsPermission && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '7px 14px',
              background: 'rgba(245, 158, 11, 0.1)',
              borderBottom: '1px solid rgba(245, 158, 11, 0.3)',
              fontSize: 12,
              color: '#f59e0b',
              flex: 'none',
            }}
          >
            <span>
              Reconnect local folder <strong>{linkedFolderName || 'Fusion Library'}</strong> to read archived files directly from disk.
            </span>
            <button
              type="button"
              style={topBtn(false, true)}
              onClick={() => void reconnectLocalLibraryFolder()}
            >
              <FolderOpen size={13} />
              Reconnect Folder
            </button>
          </div>
        )}

        {/* SETTINGS VIEW (Full feature parity via FusionLibrarySettingsTab) */}
        {settingsOpen ? (
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '9px 16px',
                borderBottom: `1px solid ${cssVar('border')}`,
                background: cssVar('section-bg'),
                flex: 'none',
              }}
            >
              <button
                type="button"
                style={topBtn(false)}
                onClick={() => setSettingsOpen(false)}
              >
                <ArrowLeft size={13} />
                Back to Library
              </button>
              <span style={{ fontSize: 13, fontWeight: 650 }}>Library, Bridge & Cloud Settings</span>
            </div>
            <FusionLibrarySettingsTab
              onPickLocalFolder={handlePickLocalFolder}
              onBatchThumbnails={() => void handleBatchThumbnails()}
              thumbBatchProgress={thumbBatchProgress}
              cloudAvailable={CLOUD_SYNC_BUILD_ENABLED}
              onOpenCloudPanel={() => {
                setSettingsOpen(false);
                setBackupDrawerOpen(true);
              }}
            />
          </div>
        ) : (
          <>
            {/* UNIFIED SEARCH + FILTER + SORT TOOLBAR */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 14px',
                borderBottom: `1px solid ${cssVar('border')}`,
                background: cssVar('surface'),
                flexWrap: 'wrap',
                flex: 'none',
              }}
            >
              {/* Search box */}
              <div
                style={{
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  flex: '1 1 220px',
                  maxWidth: 320,
                  minWidth: 170,
                }}
              >
                <Search
                  size={13}
                  style={{
                    position: 'absolute',
                    left: 9,
                    color: cssVar('text-faint'),
                    pointerEvents: 'none',
                  }}
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={`Search ${counts.total} designs…`}
                  style={{
                    width: '100%',
                    height: 30,
                    padding: '0 26px 0 28px',
                    borderRadius: 7,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('app-bg'),
                    color: cssVar('text'),
                    fontSize: 12,
                    outline: 'none',
                  }}
                />
                {search && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setSearch('')}
                    style={{
                      position: 'absolute',
                      right: 6,
                      border: 'none',
                      background: 'transparent',
                      color: cssVar('text-faint'),
                      cursor: 'pointer',
                      padding: 2,
                      display: 'inline-flex',
                    }}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              {/* Project Filter */}
              {projects.length > 0 && (
                <select
                  aria-label="Filter by project"
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  style={{
                    height: 30,
                    maxWidth: 180,
                    padding: '0 8px',
                    borderRadius: 7,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('surface-solid'),
                    color: cssVar('text'),
                    fontSize: 12,
                  }}
                >
                  <option value="all" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>
                    All Projects ({projects.length})
                  </option>
                  {projects.map((p) => (
                    <option
                      key={p}
                      value={p}
                      style={{ background: cssVar('surface-solid'), color: cssVar('text') }}
                    >
                      {p}
                    </option>
                  ))}
                </select>
              )}

              {/* Unified Status Filter Pills */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  style={filterPill(filter === 'all')}
                  onClick={() => setFilter('all')}
                >
                  All ({counts.total})
                </button>
                <button
                  type="button"
                  style={filterPill(filter === 'backed-up')}
                  onClick={() => setFilter('backed-up')}
                >
                  Backed Up ({counts.backedUp})
                </button>
                <button
                  type="button"
                  style={filterPill(filter === 'has-dump')}
                  onClick={() => setFilter('has-dump')}
                >
                  Has Dump ({counts.withDump})
                </button>
                {counts.needsBackup > 0 && (
                  <button
                    type="button"
                    style={filterPill(filter === 'needs-backup')}
                    onClick={() => setFilter('needs-backup')}
                  >
                    Needs Backup ({counts.needsBackup})
                  </button>
                )}
                {counts.needsDump > 0 && (
                  <button
                    type="button"
                    style={filterPill(filter === 'needs-dump')}
                    onClick={() => setFilter('needs-dump')}
                  >
                    Needs Dump ({counts.needsDump})
                  </button>
                )}
                {(counts.failedCount > 0 || counts.skippedCount > 0) && (
                  <button
                    type="button"
                    style={{
                      ...filterPill(filter === 'failed'),
                      ...(filter !== 'failed' && counts.failedCount > 0
                        ? { color: cssVar('danger'), borderColor: cssVar('danger-border') }
                        : {}),
                    }}
                    onClick={() => setFilter('failed')}
                  >
                    Failed / Skipped ({counts.failedCount + counts.skippedCount})
                  </button>
                )}
                {counts.openCount > 0 && (
                  <button
                    type="button"
                    style={filterPill(filter === 'open')}
                    onClick={() => setFilter('open')}
                  >
                    Open ({counts.openCount})
                  </button>
                )}
                {CLOUD_SYNC_BUILD_ENABLED && counts.cloudCount > 0 && (
                  <button
                    type="button"
                    style={filterPill(filter === 'cloud')}
                    onClick={() => setFilter('cloud')}
                  >
                    <Cloud size={11} />
                    Cloud ({counts.cloudCount})
                  </button>
                )}
              </div>

              {/* Right-aligned Sort + Select Visible */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginLeft: 'auto' }}>
                <select
                  aria-label="Sort designs"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as V2SortKey)}
                  style={{
                    height: 28,
                    padding: '0 7px',
                    borderRadius: 6,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('surface-solid'),
                    color: cssVar('text'),
                    fontSize: 11.5,
                  }}
                >
                  <option value="updated" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Updated</option>
                  <option value="created" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Created</option>
                  <option value="name" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Name</option>
                  <option value="body-count" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Bodies</option>
                  <option value="total-size" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Size</option>
                  <option value="project" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Project</option>
                </select>
                <button
                  type="button"
                  title={sortDir === 'asc' ? 'Ascending — click to reverse' : 'Descending — click to reverse'}
                  onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                  style={{ ...iconBtn, width: 28, height: 28 }}
                >
                  <ArrowDownUp size={13} />
                </button>
                <button
                  type="button"
                  title={
                    selectedKeys.length > 0
                      ? 'Clear selection'
                      : `Select all ${filteredEntries.length} visible designs`
                  }
                  onClick={() => {
                    if (selectedKeys.length > 0) clearSelection();
                    else selectKeys(filteredEntries.map((d) => d.key));
                  }}
                  style={{
                    ...topBtn(selectedKeys.length > 0),
                    height: 28,
                    padding: '0 8px',
                    fontSize: 11.5,
                  }}
                >
                  <CheckSquare size={12} />
                  {selectedKeys.length > 0 ? `${selectedKeys.length} selected` : 'Select'}
                </button>
              </div>
            </div>

            {/* MAIN CONTENT: GALLERY VIEW OR SPLIT VIEW */}
            <div style={{ flex: 1, minHeight: 0, display: 'flex', position: 'relative', overflow: 'hidden' }}>
              {allEntries.length === 0 && (!ready || refreshingLibrary || cloudLoading) ? (
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 12,
                    padding: 32,
                    textAlign: 'center',
                    color: cssVar('text-muted'),
                  }}
                >
                  <Loader2
                    size={28}
                    style={{ color: cssVar('accent'), animation: 'kerno-flib-spin 1s linear infinite' }}
                  />
                  <div style={{ fontSize: 14, fontWeight: 600, color: cssVar('text') }}>
                    Loading your Fusion Library…
                  </div>
                  <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
                    Reading local archive and syncing index…
                  </div>
                </div>
              ) : filteredEntries.length === 0 ? (
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 12,
                    padding: 32,
                    textAlign: 'center',
                    color: cssVar('text-muted'),
                  }}
                >
                  <Boxes size={42} style={{ opacity: 0.35 }} />
                  <div style={{ fontSize: 15, fontWeight: 650, color: cssVar('text') }}>
                    {allEntries.length === 0
                      ? 'No Fusion designs loaded yet'
                      : 'No designs match your current filter'}
                  </div>
                  <div style={{ fontSize: 12.5, maxWidth: 420, lineHeight: 1.5 }}>
                    {allEntries.length === 0
                      ? 'Connect Fusion 360 Bridge to scan all your projects, or open your local Fusion Library folder.'
                      : 'Try clearing your search or switching back to "All".'}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                    {allEntries.length === 0 ? (
                      <>
                        {connected ? (
                          <button
                            type="button"
                            style={topBtn(false, true)}
                            disabled={isJobRunning}
                            onClick={() => void scanAllDesigns()}
                          >
                            <RefreshCw size={13} />
                            Scan Fusion Hub
                          </button>
                        ) : (
                          <button
                            type="button"
                            style={topBtn(false, true)}
                            disabled={connecting}
                            onClick={() => void connect()}
                          >
                            <Plug size={13} />
                            Connect Fusion Bridge
                          </button>
                        )}
                        <button
                          type="button"
                          style={topBtn(false)}
                          onClick={handlePickLocalFolder}
                        >
                          <FolderOpen size={13} />
                          Open Local Folder
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        style={topBtn(false, true)}
                        onClick={() => {
                          setSearch('');
                          setFilter('all');
                          setProjectFilter('all');
                        }}
                      >
                        Show All Designs ({counts.total})
                      </button>
                    )}
                  </div>
                </div>
              ) : viewMode === 'gallery' ? (
                /* FULL-WINDOW THUMBNAIL GALLERY */
                <div
                  className="gcad-scroll"
                  role="listbox"
                  aria-label="Fusion designs gallery"
                  style={{
                    flex: 1,
                    overflowY: 'auto',
                    padding: selectedKeys.length > 0 ? '14px 16px 76px' : '14px 16px 20px',
                    background: cssVar('app-bg'),
                  }}
                >
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(215px, 1fr))',
                      gap: 12,
                    }}
                  >
                    {filteredEntries.map((entry) => {
                      const directThumb =
                        entry.hasThumb || entry.files?.['thumb.png']
                          ? getLocalDiskThumbUrl(
                              entry.key,
                              entry.files?.['thumb.png']?.updatedAt || entry.exportedAt,
                            )
                          : null;
                      return (
                      <DesignGalleryCard
                        key={entry.key}
                        entry={entry}
                        status={statusByKey[entry.key]!}
                        thumbUrl={thumbs[entry.key] ?? directThumb ?? undefined}
                        active={entry.key === activeKey}
                        selected={selectedSet.has(entry.key)}
                        anySelected={selectedKeys.length > 0}
                        onClick={(e) => handleCardClick(entry, e)}
                        onDoubleClick={() => {
                          void selectDesign(entry.key);
                          setViewMode('split');
                        }}
                        onToggleSelect={(e) => handleToggleSelect(entry.key, e)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setContextMenu({ entry, x: e.clientX, y: e.clientY });
                        }}
                        cardRef={(el) => {
                          itemRefs.current[entry.key] = el;
                        }}
                      />
                      );
                    })}
                  </div>
                </div>
              ) : (
                /* SPLIT VIEW: KEYBOARD-NAVIGABLE LIST + LIVE 3D & SOLIDS INSPECTOR */
                <>
                  <aside
                    className="gcad-scroll"
                    role="listbox"
                    aria-label="Fusion designs list"
                    style={{
                      width: leftWidth,
                      minWidth: 230,
                      flex: 'none',
                      overflowY: 'auto',
                      padding: selectedKeys.length > 0 ? '4px 4px 72px' : '4px',
                      background: cssVar('surface'),
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                    }}
                  >
                    {filteredEntries.map((entry) => {
                      const directThumb =
                        entry.hasThumb || entry.files?.['thumb.png']
                          ? getLocalDiskThumbUrl(
                              entry.key,
                              entry.files?.['thumb.png']?.updatedAt || entry.exportedAt,
                            )
                          : null;
                      return (
                      <DesignListRow
                        key={entry.key}
                        entry={entry}
                        status={statusByKey[entry.key]!}
                        thumbUrl={thumbs[entry.key] ?? directThumb ?? undefined}
                        active={entry.key === activeKey}
                        selected={selectedSet.has(entry.key)}
                        anySelected={selectedKeys.length > 0}
                        onClick={(e) => handleCardClick(entry, e)}
                        onToggleSelect={(e) => handleToggleSelect(entry.key, e)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setContextMenu({ entry, x: e.clientX, y: e.clientY });
                        }}
                        cardRef={(el) => {
                          itemRefs.current[entry.key] = el;
                        }}
                      />
                      );
                    })}
                  </aside>

                  {/* Vertical Resizer */}
                  <div
                    onPointerDown={startResizeLeft}
                    title="Drag to resize list"
                    style={{
                      width: 6,
                      cursor: 'col-resize',
                      borderLeft: `1px solid ${cssVar('border')}`,
                      borderRight: `1px solid ${cssVar('border')}`,
                      background: cssVar('surface'),
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flex: 'none',
                    }}
                  >
                    <div style={{ width: 2, height: 34, borderRadius: 2, background: cssVar('border-strong') }} />
                  </div>

                  {/* Right Live 3D + Solids + Sketches Inspector */}
                  <DesignInspector
                    entry={activeEntry}
                    status={activeEntry ? statusByKey[activeEntry.key] ?? null : null}
                    cloudDesign={activeEntry ? cloudDesigns[activeEntry.key] : undefined}
                    activeMeta={activeMeta}
                    activeSolids={activeSolids}
                    isJobRunning={isJobRunning}
                    onOpenBackupDrawer={() => setBackupDrawerOpen(true)}
                  />
                </>
              )}

              {/* FLOATING MULTI-SELECT BATCH BAR */}
              {selectedKeys.length > 0 && (
                <div
                  style={{
                    position: 'absolute',
                    left: '50%',
                    bottom: 14,
                    transform: 'translateX(-50%)',
                    zIndex: 35,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 7,
                    padding: '7px 12px',
                    borderRadius: 11,
                    border: `1px solid ${cssVar('accent-border-strong')}`,
                    background: cssVar('surface-solid'),
                    boxShadow: '0 12px 34px rgba(0,0,0,0.46)',
                    maxWidth: 'calc(100% - 28px)',
                    flexWrap: 'wrap',
                  }}
                >
                  <span style={{ fontSize: 12, fontWeight: 700, color: cssVar('accent'), marginRight: 2 }}>
                    {selectedKeys.length} selected
                  </span>
                  <button
                    type="button"
                    style={topBtn(false, true)}
                    disabled={!connected || isJobRunning}
                    title="Fast backup: grabs STEP + F3D + instant 3D preview & thumbnail (skips timeline walk)"
                    onClick={() =>
                      void exportKeys(selectedKeys, {
                        formats: [...activeFormats],
                        walkTimeline: false,
                        overwrite: false,
                      })
                    }
                  >
                    <HardDriveDownload size={13} />
                    Fast Backup
                  </button>
                  <button
                    type="button"
                    style={topBtn(false)}
                    disabled={!connected || isJobRunning}
                    title="Pull parametric dumps & sketches only (skips re-exporting STEP & F3D)"
                    onClick={() =>
                      void exportKeys(selectedKeys, {
                        formats: [],
                        walkTimeline: true,
                        overwrite: true,
                      })
                    }
                  >
                    <GitBranch size={13} />
                    Pull Dumps
                  </button>
                  <button
                    type="button"
                    style={topBtn(false)}
                    disabled={!connected || isJobRunning}
                    title="Back up STEP + F3D AND pull full parametric dump"
                    onClick={() =>
                      void exportKeys(selectedKeys, {
                        formats: [...activeFormats],
                        walkTimeline: true,
                        overwrite: false,
                      })
                    }
                  >
                    <Play size={13} />
                    Backup + Dump
                  </button>
                  {isProCloud && (
                    <button
                      type="button"
                      style={topBtn(false)}
                      disabled={Boolean(cloudSyncJob?.active)}
                      onClick={() => void syncKeysToCloud(selectedKeys)}
                    >
                      <Upload size={13} />
                      Sync Cloud
                    </button>
                  )}
                  <button
                    type="button"
                    title="Delete any local files and remove these designs from your library list"
                    style={{
                      ...topBtn(false),
                      borderColor: cssVar('danger-border'),
                      color: cssVar('danger'),
                    }}
                    onClick={() => {
                      const keys = [...selectedKeys];
                      clearSelection();
                      void removeDesignsFromLibrary(keys);
                    }}
                  >
                    <Trash2 size={13} />
                    Remove
                  </button>
                  <button
                    type="button"
                    style={{ ...iconBtn, width: 26, height: 26 }}
                    title="Clear selection"
                    onClick={() => clearSelection()}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}
            </div>
          </>
        )}

        {/* LIVE PROGRESS / STATUS FOOTER STRIP (only shown when active or reporting status/error) */}
        {(isJobRunning || cloudSyncJob?.active || thumbBatchProgress || statusMessage || errorMessage) && (
          <footer
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '6px 14px',
              borderTop: `1px solid ${cssVar('border')}`,
              background: errorMessage ? cssVar('danger-bg') : cssVar('chrome'),
              color: errorMessage ? cssVar('danger') : cssVar('text-muted'),
              fontSize: 11.5,
              flex: 'none',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
              {(isJobRunning || cloudSyncJob?.active || thumbBatchProgress) && (
                <Loader2 size={13} style={{ color: cssVar('accent'), flex: 'none', animation: 'kerno-flib-spin 1s linear infinite' }} />
              )}
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {errorMessage
                  ? errorMessage
                  : isJobRunning && job
                    ? (() => {
                        const secs = Math.max(0, Math.floor((elapsedNow - jobItemStartedAt) / 1000));
                        const mins = Math.floor(secs / 60);
                        const rem = secs % 60;
                        const elapsedLabel = mins > 0 ? `${mins}m ${rem}s` : `${secs}s`;
                        return `${(job.currentName || '').trim() || 'Working…'} — ${job.message || job.state} (${job.completed ?? job.step ?? 0}/${job.total ?? 0}) · ${elapsedLabel}`;
                      })()
                    : cloudSyncJob?.active
                      ? `Cloud ${cloudSyncJob.mode}: ${cloudSyncJob.currentName} (${cloudSyncJob.done}/${cloudSyncJob.total})`
                      : thumbBatchProgress
                        ? `Capturing thumbnails (${thumbBatchProgress.done}/${thumbBatchProgress.total})${thumbBatchProgress.currentName ? ` · ${thumbBatchProgress.currentName}` : ''}`
                        : statusMessage}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
              {isJobRunning && (
                <button
                  type="button"
                  onClick={() => void cancelActiveJob()}
                  style={{
                    ...topBtn(false),
                    height: 24,
                    padding: '0 8px',
                    fontSize: 11,
                    borderColor: cssVar('danger-border'),
                    color: cssVar('danger'),
                  }}
                >
                  <Square size={10} />
                  Stop
                </button>
              )}
              {!isJobRunning && !cloudSyncJob?.active && (statusMessage || errorMessage) && (
                <button
                  type="button"
                  aria-label="Dismiss status"
                  onClick={() => clearMessages()}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'inherit',
                    cursor: 'pointer',
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </footer>
        )}

        {/* BACKUP & SYNC DRAWER */}
        <BackupDrawer
          open={backupDrawerOpen}
          onClose={() => setBackupDrawerOpen(false)}
          onOpenSettings={() => setSettingsOpen(true)}
          onPickLocalFolder={handlePickLocalFolder}
          counts={counts}
          missingBackupKeys={missingBackupKeys}
          missingDumpKeys={missingDumpKeys}
          failedKeys={failedKeys}
          unsyncedCloudKeys={unsyncedCloudKeys}
          missingFromLocalCloudKeys={missingFromLocalCloudKeys}
          isJobRunning={isJobRunning}
        />

        {/* RIGHT-CLICK CONTEXT MENU */}
        {contextMenu && (() => {
          const entry = contextMenu.entry;
          const st = statusByKey[entry.key]!;
          const left = Math.min(contextMenu.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 225);
          const top = Math.min(contextMenu.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 280);
          return (
            <div
              role="menu"
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                left: Math.max(8, left),
                top: Math.max(8, top),
                zIndex: 1300,
                minWidth: 215,
                padding: 4,
                borderRadius: 9,
                border: `1px solid ${cssVar('border-strong')}`,
                background: cssVar('surface-solid'),
                boxShadow: '0 12px 32px rgba(0,0,0,0.48)',
              }}
            >
              <button
                type="button"
                role="menuitem"
                style={ctxMenuItem()}
                onClick={() => {
                  setContextMenu(null);
                  void selectDesign(entry.key);
                  setViewMode('split');
                }}
              >
                <Columns2 size={13} />
                Inspect 3D, Solids & Sketches
              </button>
              {st.hasStep && (
                <button
                  type="button"
                  role="menuitem"
                  style={ctxMenuItem()}
                  onClick={() => {
                    setContextMenu(null);
                    void createNewDesignWithVisible(entry.key, undefined);
                  }}
                >
                  <Plus size={13} />
                  Open in New Kerno Design
                </button>
              )}
              {(st.hasDump || connected) && (
                <button
                  type="button"
                  role="menuitem"
                  style={ctxMenuItem()}
                  onClick={() => {
                    setContextMenu(null);
                    void openInFusionImport(entry.key);
                  }}
                >
                  <GitBranch size={13} />
                  Walk Parametric Timeline
                </button>
              )}
              {connected && (
                <>
                  <div style={{ height: 1, background: cssVar('border'), margin: '4px 6px' }} />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isJobRunning}
                    style={ctxMenuItem()}
                    onClick={() => {
                      setContextMenu(null);
                      void exportKeys([entry.key], {
                        formats: [...activeFormats],
                        walkTimeline: false,
                        overwrite: true,
                      });
                    }}
                  >
                    <HardDriveDownload size={13} />
                    Fast Backup (STEP + F3D)
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isJobRunning}
                    style={ctxMenuItem()}
                    onClick={() => {
                      setContextMenu(null);
                      void exportKeys([entry.key], {
                        formats: [],
                        walkTimeline: true,
                        overwrite: true,
                      });
                    }}
                  >
                    <GitBranch size={13} />
                    Pull Parametric Dump Only
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isJobRunning}
                    style={ctxMenuItem()}
                    onClick={() => {
                      setContextMenu(null);
                      void openInFusionApp(entry.key);
                    }}
                  >
                    <ExternalLink size={13} />
                    Open in Fusion 360
                  </button>
                </>
              )}
              {(st.hasStep || st.hasF3d) && (
                <>
                  <div style={{ height: 1, background: cssVar('border'), margin: '4px 6px' }} />
                  {st.hasStep && (
                    <button
                      type="button"
                      role="menuitem"
                      style={ctxMenuItem()}
                      onClick={() => {
                        setContextMenu(null);
                        void downloadFile(entry.key, 'model.step');
                      }}
                    >
                      <Download size={13} />
                      Download .STEP
                    </button>
                  )}
                  {st.hasF3d && (
                    <button
                      type="button"
                      role="menuitem"
                      style={ctxMenuItem()}
                      onClick={() => {
                        setContextMenu(null);
                        void downloadFile(entry.key, 'model.f3d');
                      }}
                    >
                      <Download size={13} />
                      Download .F3D
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                role="menuitem"
                style={ctxMenuItem()}
                onClick={() => {
                  setContextMenu(null);
                  toggleSkipBackupKey(entry.key);
                }}
              >
                <SkipForward size={13} />
                {st.skippedBackup ? 'Include in Batch Backups' : 'Skip from Batch Backups'}
              </button>
              {(st.hasBackup || st.hasDump) && (
                <>
                  <div style={{ height: 1, background: cssVar('border'), margin: '4px 6px' }} />
                  <button
                    type="button"
                    role="menuitem"
                    style={ctxMenuItem()}
                    onClick={() => {
                      setContextMenu(null);
                      void deleteDesigns([entry.key]);
                    }}
                  >
                    <Trash2 size={13} />
                    Delete Local Files Only
                  </button>
                </>
              )}
              <div style={{ height: 1, background: cssVar('border'), margin: '4px 6px' }} />
              <button
                type="button"
                role="menuitem"
                style={ctxMenuItem(true)}
                onClick={() => {
                  setContextMenu(null);
                  void removeDesignsFromLibrary([entry.key]);
                }}
              >
                <Trash2 size={13} />
                Remove from Library
              </button>
            </div>
          );
        })()}
      </div>
    </>
  );
}
