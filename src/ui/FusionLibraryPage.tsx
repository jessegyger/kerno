/**
 * Floating / Maximizable My Fusion Library window:
 * - Connects to Fusion 360 Bridge to scan ALL saved Fusion designs & export STEP + extra formats
 * - Persists files & rich metadata locally (%LOCALAPPDATA%\gcad-fusion-library\ + OPFS browser cache)
 * - Draggable & 8-edge resizable (almost full-screen 96vw x 92vh by default, or Maximize to full viewport above everything)
 * - Closes only via upper-right X button (no Escape or click-off close)
 * - Expandable left browser with List & Thumbnail Grid views, Select All, Date Created sort, styled scrollbars,
 *   exact CAD viewport Orbit/Pan/Zoom via CadCameraController, and automatic STEP thumbnail capture
 */
import React, { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowDownUp,
  ArrowLeft,
  Box,
  Boxes,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Crosshair,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  GitBranch,
  Layers,
  LayoutGrid,
  List,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { FusionImportFromFusionTab } from './FusionImportFromFusionTab';
import { FusionLibrarySettingsTab } from './FusionLibrarySettingsTab';
import { BUNDLED_BRIDGE_BUILD } from './FusionBridgeSetupPage';
import { FusionSketchesCard } from './FusionSketchesCard';
import { CLOUD_SYNC_BUILD_ENABLED, formatBytes } from '../cloud/plans';
import { useCloudStore } from '../cloud/cloudStore';
import { designById } from '../core/io/designLibrary';
import { useDesignStore } from '../session/designStore';
import {
  type LibraryDesignEntry,
  type LibraryDesignMeta,
} from '../fusion/bridge';
import { CURRENT_DUMP_VERSION, isDumpOutdated } from '../fusion/fusionLibraryStorage';
import { clearWalkResult } from '../fusion/walkResultsStore';
import {
  buildMergedFusionDesigns,
  sortAndFilterLibraryDesigns,
  useFusionLibraryStore,
  type LibraryFilter,
  type LibrarySort,
} from '../fusion/fusionLibraryStore';
import {
  assessLibraryImport,
  isLocalCloudCacheComplete,
} from '../fusion/libraryImportStatus';
import { isDirectoryLinkSupported } from '../fusion/fusionLibraryStorage';
import { sanitizeFileName } from '../core/io/fileActions';
import {
  computeSolidBounds,
  matchBodiesToSolidIndices,
  partitionInitialSolidIndices,
  sortLibraryBodyIndices,
  type BodyListSort,
} from '../fusion/bodyMatch';
import { decodePreviewMeshArchive, encodePreviewMeshArchive } from '../fusion/previewMeshCodec';
import type { TessellatedSolid } from '../kernel/client';
import { previewImportFileViaPreviewWorker } from '../kernel/previewClient';
import { bytesToBase64 } from '../session/assetStore';
import { useDeviceKind } from './deviceLayout';
import { registerPaletteAction } from './paletteActions';
import {
  Part3dPreview,
  renderSolidsToPngBlob,
  renderSolidThumbDataUrl,
} from './PartPreviewCanvas';
import { FusionLibraryIcon } from './menuChromeIcons';
import { cssVar } from './theme';

registerPaletteAction({
  id: 'file.fusionLibrary',
  label: 'My Fusion Library…',
  section: 'File',
  keywords: ['fusion', 'library', 'step', 'archive', 'export', 'batch', 'scan'],
  icon: <FusionLibraryIcon size={14} />,
  run: () => void useFusionLibraryStore.getState().openPage(),
});

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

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
  if (typeof window === 'undefined') return { x: 24, y: 18, w: 1400, h: 860 };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(680, Math.min(1820, Math.round(vw * 0.96)));
  const h = Math.max(480, Math.round(vh * 0.92));
  const x = Math.max(6, Math.round((vw - w) / 2));
  const y = Math.max(6, Math.round((vh - h) / 2));
  return { x, y, w, h };
}

const btnStyle = (primary = false, danger = false): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 11px',
  borderRadius: 6,
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  border: `1px solid ${
    danger
      ? cssVar('danger-border')
      : primary
        ? cssVar('accent-border-strong')
        : cssVar('border')
  }`,
  background: danger
    ? cssVar('danger-soft')
    : primary
      ? cssVar('accent')
      : cssVar('surface'),
  color: danger
    ? cssVar('danger')
    : primary
      ? cssVar('accent-text')
      : cssVar('text'),
  whiteSpace: 'nowrap',
});

const winIconBtnStyle: CSSProperties = {
  width: 32,
  height: 32,
  borderRadius: 8,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface'),
  color: cssVar('text'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flex: 'none',
};

const chipStyle = (active: boolean): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '4px 9px',
  borderRadius: 999,
  fontSize: 11.5,
  fontWeight: active ? 600 : 500,
  cursor: 'pointer',
  border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
  background: active ? cssVar('accent-soft') : cssVar('section-bg'),
  color: active ? cssVar('text') : cssVar('text-muted'),
  whiteSpace: 'nowrap',
});

const cardStyle: CSSProperties = {
  background: cssVar('section-bg'),
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 8,
  padding: 12,
};

function formatShortDate(raw?: string | null): string {
  if (!raw) return '—';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatYearsSince(ms: number): string {
  const years = Math.max(0, (Date.now() - ms) / (365.2425 * 24 * 60 * 60 * 1000));
  if (years < 1) {
    const months = Math.max(1, Math.round(years * 12));
    return `${months} mo`;
  }
  return `${years.toFixed(1)} yrs`;
}

function readStoredWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= min && parsed <= max) return parsed;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export function FusionLibraryPage() {
  const open = useFusionLibraryStore((s) => s.open);
  const closePage = useFusionLibraryStore((s) => s.closePage);
  const bridgeUrl = useFusionLibraryStore((s) => s.bridgeUrl);
  const token = useFusionLibraryStore((s) => s.token);
  const connected = useFusionLibraryStore((s) => s.connected);
  const bridgeBuild = useFusionLibraryStore((s) => s.bridgeBuild);
  const statusMessage = useFusionLibraryStore((s) => s.statusMessage);
  const errorMessage = useFusionLibraryStore((s) => s.errorMessage);
  const library = useFusionLibraryStore((s) => s.library);
  const search = useFusionLibraryStore((s) => s.search);
  const filter = useFusionLibraryStore((s) => s.filter);
  const walkResults = useFusionLibraryStore((s) => s.walkResults);
  const sortBy = useFusionLibraryStore((s) => s.sortBy);
  const sortDir = useFusionLibraryStore((s) => s.sortDir);
  const projectFilter = useFusionLibraryStore((s) => s.projectFilter);
  const selectedKeys = useFusionLibraryStore((s) => s.selectedKeys);
  const activeKey = useFusionLibraryStore((s) => s.activeKey);
  const activeMeta = useFusionLibraryStore((s) => s.activeMeta);
  const activeSolids = useFusionLibraryStore((s) => s.activeSolids);
  const activeSolidBboxes = useFusionLibraryStore((s) => s.activeSolidBboxes);
  const tessellatedSolidIndices = useFusionLibraryStore((s) => s.tessellatedSolidIndices);
  const previewLoading = useFusionLibraryStore((s) => s.previewLoading);
  const previewProgress = useFusionLibraryStore((s) => s.previewProgress);
  const previewError = useFusionLibraryStore((s) => s.previewError);
  const thumbs = useFusionLibraryStore((s) => s.thumbs);
  const formats = useFusionLibraryStore((s) => s.formats);
  const walkTimeline = useFusionLibraryStore((s) => s.walkTimeline);
  const job = useFusionLibraryStore((s) => s.job);
  const refreshingLibrary = useFusionLibraryStore((s) => s.refreshingLibrary);
  const refreshLibrary = useFusionLibraryStore((s) => s.refreshLibrary);
  const thumbBatchProgress = useFusionLibraryStore((s) => s.thumbBatchProgress);

  const setBridgeUrl = useFusionLibraryStore((s) => s.setBridgeUrl);
  const setToken = useFusionLibraryStore((s) => s.setToken);
  const setSearch = useFusionLibraryStore((s) => s.setSearch);
  const setFilter = useFusionLibraryStore((s) => s.setFilter);
  const setSort = useFusionLibraryStore((s) => s.setSort);
  const setProjectFilter = useFusionLibraryStore((s) => s.setProjectFilter);
  const toggleSelectKey = useFusionLibraryStore((s) => s.toggleSelectKey);
  const selectKeys = useFusionLibraryStore((s) => s.selectKeys);
  const clearSelection = useFusionLibraryStore((s) => s.clearSelection);
  const connect = useFusionLibraryStore((s) => s.connect);
  const scanAllDesigns = useFusionLibraryStore((s) => s.scanAllDesigns);
  const exportKeys = useFusionLibraryStore((s) => s.exportKeys);
  const cancelActiveJob = useFusionLibraryStore((s) => s.cancelActiveJob);
  const selectDesign = useFusionLibraryStore((s) => s.selectDesign);
  const cancelPreview = useFusionLibraryStore((s) => s.cancelPreview);
  const ensureSolidsTessellated = useFusionLibraryStore((s) => s.ensureSolidsTessellated);
  const loadFileBytes = useFusionLibraryStore((s) => s.loadFileBytes);
  const prioritizeThumbs = useFusionLibraryStore((s) => s.prioritizeThumbs);
  const saveThumbnail = useFusionLibraryStore((s) => s.saveThumbnail);
  const savePreviewMesh = useFusionLibraryStore((s) => s.savePreviewMesh);
  const setThumbBatchProgress = useFusionLibraryStore((s) => s.setThumbBatchProgress);
  const downloadFile = useFusionLibraryStore((s) => s.downloadFile);
  const downloadBodyFile = useFusionLibraryStore((s) => s.downloadBodyFile);
  const openInFusionImport = useFusionLibraryStore((s) => s.openInFusionImport);
  const openInFusionApp = useFusionLibraryStore((s) => s.openInFusionApp);
  const insertStepIntoWorkspace = useFusionLibraryStore((s) => s.insertStepIntoWorkspace);
  const createNewDesignWithVisible = useFusionLibraryStore((s) => s.createNewDesignWithVisible);
  const insertBodyIntoWorkspace = useFusionLibraryStore((s) => s.insertBodyIntoWorkspace);
  const deleteDesigns = useFusionLibraryStore((s) => s.deleteDesigns);
  const importLocalFolder = useFusionLibraryStore((s) => s.importLocalFolder);
  const linkedFolderName = useFusionLibraryStore((s) => s.linkedFolderName);
  const linkedFolderActive = useFusionLibraryStore((s) => s.linkedFolderActive);
  const linkedFolderNeedsPermission = useFusionLibraryStore((s) => s.linkedFolderNeedsPermission);
  const linkLocalLibraryFolder = useFusionLibraryStore((s) => s.linkLocalLibraryFolder);
  const reconnectLocalLibraryFolder = useFusionLibraryStore((s) => s.reconnectLocalLibraryFolder);
  const unlinkLocalLibraryFolder = useFusionLibraryStore((s) => s.unlinkLocalLibraryFolder);
  const clearBrowserLibraryCache = useFusionLibraryStore((s) => s.clearBrowserLibraryCache);
  const changeBridgeLibraryDir = useFusionLibraryStore((s) => s.changeBridgeLibraryDir);
  const openLibraryFolder = useFusionLibraryStore((s) => s.openLibraryFolder);
  const clearMessages = useFusionLibraryStore((s) => s.clearMessages);
  const cloudPanelOpen = useFusionLibraryStore((s) => s.cloudPanelOpen);
  const cloudLoading = useFusionLibraryStore((s) => s.cloudLoading);
  const cloudError = useFusionLibraryStore((s) => s.cloudError);
  const cloudR2Configured = useFusionLibraryStore((s) => s.cloudR2Configured);
  const cloudDesigns = useFusionLibraryStore((s) => s.cloudDesigns);
  const cloudUsage = useFusionLibraryStore((s) => s.cloudUsage);
  const cloudSyncJob = useFusionLibraryStore((s) => s.cloudSyncJob);
  const autoCloudSync = useFusionLibraryStore((s) => s.autoCloudSync);
  const setCloudPanelOpen = useFusionLibraryStore((s) => s.setCloudPanelOpen);
  const setAutoCloudSync = useFusionLibraryStore((s) => s.setAutoCloudSync);
  const refreshCloudLibrary = useFusionLibraryStore((s) => s.refreshCloudLibrary);
  const syncKeysToCloud = useFusionLibraryStore((s) => s.syncKeysToCloud);
  const downloadKeysFromCloud = useFusionLibraryStore((s) => s.downloadKeysFromCloud);
  const resumeIncompleteImport = useFusionLibraryStore((s) => s.resumeIncompleteImport);
  const deleteKeysFromCloud = useFusionLibraryStore((s) => s.deleteKeysFromCloud);
  const cancelCloudSync = useFusionLibraryStore((s) => s.cancelCloudSync);

  const cloudUser = useCloudStore((s) => s.user);
  const cloudConfigured = useCloudStore((s) => s.configured);
  const cloudAllowance = useCloudStore((s) => s.allowance);
  const openAuthModal = useCloudStore((s) => s.openAuthModal);
  const cloudAvailable = CLOUD_SYNC_BUILD_ENABLED && (cloudConfigured || Boolean(cloudUser));
  const isProCloud = Boolean(cloudAvailable && cloudUser && cloudAllowance.fusionLibraryEnabled);

  const device = useDeviceKind();
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>(() => ({
    w: typeof window === 'undefined' ? 1280 : window.innerWidth,
    h: typeof window === 'undefined' ? 800 : window.innerHeight,
  }));
  const [mobileTab, setMobileTab] = useState<'browse' | 'preview' | 'details'>('browse');
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);

  const workspaceActiveId = useDesignStore((s) => s.activeId);
  const workspaceIndex = useDesignStore((s) => s.index);
  const activeWorkspaceDesignName =
    (workspaceActiveId && designById(workspaceIndex, workspaceActiveId)?.name) || 'Current Design';

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const browserScrollRef = useRef<HTMLDivElement | null>(null);
  const leftPaneRef = useRef<HTMLElement | null>(null);
  const rightPaneRef = useRef<HTMLElement | null>(null);
  const [renderLimit, setRenderLimit] = useState(60);
  const thumbCancelRef = useRef(false);
  const bodyRowRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const selectionAnchorKeyRef = useRef<string | null>(null);

  const [showConnPanel, setShowConnPanel] = useState(false);
  const [copiedFolderPath, setCopiedFolderPath] = useState(false);
  const [savingShot, setSavingShot] = useState(false);
  const canLinkFolder = isDirectoryLinkSupported();
  const handlePickLocalFolder = () => {
    void linkLocalLibraryFolder();
  };
  const isWindowsHost =
    typeof navigator !== 'undefined' && /Win/i.test(navigator.platform || navigator.userAgent || '');
  const localLibraryFolderPath =
    library.libraryDir || (isWindowsHost ? '%USERPROFILE%\\kerno-fusion-library' : '~/kerno-fusion-library');
  const copyLibraryFolderPath = () => {
    try {
      void navigator.clipboard?.writeText(localLibraryFolderPath);
      setCopiedFolderPath(true);
      window.setTimeout(() => setCopiedFolderPath(false), 1800);
    } catch {
      // Ignore clipboard failure.
    }
  };
  const [maximized, setMaximized] = useState(false);
  const [winRect, setWinRect] = useState<WindowRect>(() => defaultWindowRect());
  const [browserView, setBrowserView] = useState<'list' | 'grid'>(() => {
    try {
      return window.localStorage.getItem('gcad.fusionLib.view') === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });
  const [leftWidth, setLeftWidth] = useState(() =>
    readStoredWidth('gcad.fusionLib.leftWidth', 440, 280, 1200),
  );
  const [rightWidth, setRightWidth] = useState(() =>
    readStoredWidth('gcad.fusionLib.rightWidth', 450, 300, 680),
  );
  const [leftExpanded, setLeftExpanded] = useState(false);
  const [selectedBodyIdx, setSelectedBodyIdx] = useState<number | null>(null);
  const [hiddenBodyIndices, setHiddenBodyIndices] = useState<Set<number>>(() => new Set());
  const [isolatedBodyIdx, setIsolatedBodyIdx] = useState<number | null>(null);
  const [openBodyMenuIdx, setOpenBodyMenuIdx] = useState<number | null>(null);
  const [openHeaderDlMenu, setOpenHeaderDlMenu] = useState(false);
  const [openCenterMoreMenu, setOpenCenterMoreMenu] = useState(false);
  const [openPullActionsMenu, setOpenPullActionsMenu] = useState(false);
  const [openExportOpts, setOpenExportOpts] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const [bodyThumbs, setBodyThumbs] = useState<Record<string, string>>({});
  const [bodySort, setBodySort] = useState<BodyListSort>(() => {
    try {
      const saved = window.localStorage.getItem('gcad.fusionLib.bodySort');
      if (
        saved === 'default' ||
        saved === 'faces-desc' ||
        saved === 'named-first' ||
        saved === 'name-asc' ||
        saved === 'volume-desc'
      ) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'default';
  });
  const [activeTab, setActiveTab] = useState<'library' | 'import' | 'settings'>('library');
  const [showStorageCard, setShowStorageCard] = useState(() => {
    try {
      return window.localStorage.getItem('gcad.fusionLib.showStorage') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    setSelectedBodyIdx(null);
    setIsolatedBodyIdx(null);
    setHiddenBodyIndices(new Set());
    setOpenBodyMenuIdx(null);
    setOpenHeaderDlMenu(false);
    bodyRowRefs.current = {};
  }, [activeKey]);

  useEffect(() => {
    if (!activeKey || !activeSolids || activeSolids.length === 0 || typeof document === 'undefined') {
      return;
    }
    let cancelled = false;
    let rafId = 0;
    const pending: number[] = [];
    activeSolids.forEach((s, sIdx) => {
      const thumbKey = `${activeKey}:${sIdx}`;
      if ((s.faces.length > 0 || s.edges.length > 0) && !bodyThumbs[thumbKey]) {
        pending.push(sIdx);
      }
    });
    if (pending.length === 0) return;

    let cursor = 0;
    const stepBatch = () => {
      if (cancelled) return;
      const updates: Record<string, string> = {};
      const end = Math.min(cursor + 4, pending.length);
      for (; cursor < end; cursor += 1) {
        const sIdx = pending[cursor]!;
        const solid = activeSolids[sIdx];
        if (!solid) continue;
        const url = renderSolidThumbDataUrl(solid);
        if (url) updates[`${activeKey}:${sIdx}`] = url;
      }
      if (Object.keys(updates).length > 0 && !cancelled) {
        setBodyThumbs((prev) => ({ ...prev, ...updates }));
      }
      if (cursor < pending.length && !cancelled) {
        rafId = window.requestAnimationFrame(stepBatch);
      }
    };
    rafId = window.requestAnimationFrame(stepBatch);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [activeKey, activeSolids]);

  useEffect(() => {
    const bodies = activeMeta?.bodies;
    if (!bodies) return;
    const initHidden = new Set<number>();
    bodies.forEach((b, idx) => {
      if (b.visible === false) initHidden.add(idx);
    });
    setHiddenBodyIndices(initHidden);
  }, [activeKey, activeMeta?.bodies]);

  useEffect(() => {
    if (
      openBodyMenuIdx === null &&
      !openHeaderDlMenu &&
      !openCenterMoreMenu &&
      !openPullActionsMenu &&
      !openExportOpts &&
      !contextMenu &&
      !mobileActionsOpen
    ) {
      return;
    }
    const closeMenus = () => {
      setOpenBodyMenuIdx(null);
      setOpenHeaderDlMenu(false);
      setOpenCenterMoreMenu(false);
      setOpenPullActionsMenu(false);
      setOpenExportOpts(false);
      setContextMenu(null);
      setMobileActionsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenus();
    };
    window.addEventListener('pointerdown', closeMenus);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', closeMenus);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    openBodyMenuIdx,
    openHeaderDlMenu,
    openCenterMoreMenu,
    openPullActionsMenu,
    openExportOpts,
    contextMenu,
    mobileActionsOpen,
  ]);

  useEffect(() => {
    const onWinResize = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setViewportSize((cur) => (cur.w === vw && cur.h === vh ? cur : { w: vw, h: vh }));
      setWinRect((r) => {
        const w = Math.min(r.w, vw - 12);
        const h = Math.min(r.h, vh - 12);
        const x = Math.max(6, Math.min(r.x, vw - w - 6));
        const y = Math.max(6, Math.min(r.y, vh - h - 6));
        return { x, y, w, h };
      });
    };
    onWinResize();
    window.addEventListener('resize', onWinResize);
    window.addEventListener('orientationchange', onWinResize);
    return () => {
      window.removeEventListener('resize', onWinResize);
      window.removeEventListener('orientationchange', onWinResize);
    };
  }, []);

  useEffect(() => {
    if (open && isProCloud) {
      void refreshCloudLibrary({ silent: true });
    }
  }, [open, isProCloud, refreshCloudLibrary]);

  // Auto-connect to the local Fusion Bridge when opening My Fusion Library (never on cold page load).
  const autoConnectTriedRef = useRef(false);
  useEffect(() => {
    if (!open) {
      autoConnectTriedRef.current = false;
      return;
    }
    if (connected || useFusionLibraryStore.getState().connecting || autoConnectTriedRef.current) return;
    autoConnectTriedRef.current = true;
    void connect();
  }, [open, connected, connect]);

  const mergedDesigns = useMemo(
    () => buildMergedFusionDesigns(library.designs, cloudDesigns),
    [library.designs, cloudDesigns],
  );

  const oldestCreatedDesign = useMemo(() => {
    let oldest: { entry: LibraryDesignEntry; ms: number } | null = null;
    for (const d of Object.values(mergedDesigns)) {
      if (!d.created) continue;
      const ms = Date.parse(d.created);
      if (Number.isNaN(ms) || ms <= 0) continue;
      if (!oldest || ms < oldest.ms) oldest = { entry: d, ms };
    }
    return oldest;
  }, [mergedDesigns]);

  const projects = useMemo(() => {
    const set = new Set<string>();
    for (const d of Object.values(mergedDesigns)) {
      if (d.project) set.add(d.project);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [mergedDesigns]);

  const visibleDesigns = useMemo(
    () =>
      sortAndFilterLibraryDesigns(mergedDesigns, {
        search,
        filter,
        projectFilter,
        sortBy,
        sortDir,
        cloudDesigns,
        walkResults,
      }),
    [mergedDesigns, cloudDesigns, walkResults, search, filter, projectFilter, sortBy, sortDir],
  );

  const isDesignExported = (d: LibraryDesignEntry): boolean =>
    Boolean(d.hasStep || d.hasDump || d.hasManifest || d.hasPreviewMesh || cloudDesigns[d.key]);

  const importAssessmentFor = (d: LibraryDesignEntry) =>
    assessLibraryImport(d, cloudDesigns[d.key] ?? null);

  const visibleExportedDesigns = useMemo(
    () => visibleDesigns.filter((d) => isDesignExported(d)),
    [visibleDesigns, cloudDesigns],
  );

  const incompleteImportCount = useMemo(
    () =>
      Object.values(mergedDesigns).filter((d) => assessLibraryImport(d, cloudDesigns[d.key]).incomplete)
        .length,
    [mergedDesigns, cloudDesigns],
  );

  const needsUpdateKeys = useMemo(
    () =>
      Object.values(mergedDesigns)
        .filter((d) => Boolean(d.needsUpdate || isDumpOutdated(d)))
        .map((d) => d.key),
    [mergedDesigns],
  );

  const walkCleanCount = useMemo(
    () => Object.values(mergedDesigns).filter((d) => walkResults[d.key]?.status === 'clean').length,
    [mergedDesigns, walkResults],
  );

  const walkIssuesCount = useMemo(
    () =>
      Object.values(mergedDesigns).filter((d) => {
        const st = walkResults[d.key]?.status;
        return st === 'warnings' || st === 'errors';
      }).length,
    [mergedDesigns, walkResults],
  );

  const matchingUnexportedDesigns = useMemo(() => {
    if (!search.trim()) return [];
    return visibleDesigns.filter((d) => !isDesignExported(d)).slice(0, 25);
  }, [visibleDesigns, cloudDesigns, search]);

  const displayedDesigns = useMemo(
    () => visibleExportedDesigns.slice(0, renderLimit),
    [visibleExportedDesigns, renderLimit],
  );

  useEffect(() => {
    setRenderLimit(60);
  }, [search, filter, projectFilter, browserView]);

  const allKeys = useMemo(() => Object.keys(mergedDesigns), [mergedDesigns]);
  const visibleKeys = useMemo(() => visibleExportedDesigns.map((d) => d.key), [visibleExportedDesigns]);
  const selectedKeySet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const cloudSyncedCount = useMemo(() => Object.keys(cloudDesigns).length, [cloudDesigns]);
  const unsyncedExportedKeys = useMemo(
    () =>
      Object.values(library.designs)
        .filter((d) => {
          const hasLocalExport = d.hasStep || Object.keys(d.files ?? {}).length > 1;
          if (!hasLocalExport) return false;
          const cloud = cloudDesigns[d.key];
          if (!cloud) return true;
          const localExportTime = d.exportedAt || '';
          const cloudExportTime = cloud.exportedAt || '';
          if (localExportTime && cloudExportTime && localExportTime > cloudExportTime) return true;
          if (d.hasManifest && !cloud.files?.some((f) => f.filename === 'manifest.json')) return true;
          if (d.hasThumb && !cloud.files?.some((f) => f.filename === 'thumb.png')) return true;
          return d.totalBytes > cloud.totalBytes;
        })
        .map((d) => d.key),
    [library.designs, cloudDesigns],
  );
  const unsyncedExportedSet = useMemo(() => new Set(unsyncedExportedKeys), [unsyncedExportedKeys]);
  const missingLocalCloudKeys = useMemo(
    () =>
      Object.keys(cloudDesigns).filter((k) => {
        const local = library.designs[k];
        const cloud = cloudDesigns[k];
        if (!local || Object.keys(local.files ?? {}).length === 0) return true;
        // Partial / truncated downloads also need Resume Download.
        return !isLocalCloudCacheComplete(local, cloud);
      }),
    [cloudDesigns, library.designs],
  );

  const fullySyncedCloudCount = useMemo(
    () =>
      Object.keys(cloudDesigns).filter((k) =>
        isLocalCloudCacheComplete(library.designs[k], cloudDesigns[k]),
      ).length,
    [cloudDesigns, library.designs],
  );

  const tessellatedSolidSet = useMemo(
    () => new Set(tessellatedSolidIndices),
    [tessellatedSolidIndices],
  );

  const solidBounds = useMemo(
    () => (activeSolids ? computeSolidBounds(activeSolids, activeSolidBboxes) : []),
    [activeSolids, activeSolidBboxes],
  );

  const stepIncludesAllBodies = useMemo(() => {
    if (!activeMeta?.bodies || !activeSolids) return false;
    return (
      Boolean(activeMeta.allBodiesExported) ||
      activeSolids.length >= activeMeta.bodies.length
    );
  }, [activeMeta?.allBodiesExported, activeMeta?.bodies, activeSolids]);

  const bodySolidIndices = useMemo(() => {
    if (!activeMeta?.bodies || solidBounds.length === 0) return [] as (number | null)[];
    return matchBodiesToSolidIndices(activeMeta.bodies, solidBounds, stepIncludesAllBodies);
  }, [activeMeta?.bodies, solidBounds, stepIncludesAllBodies]);

  const highlightedSolidIndex = useMemo(() => {
    if (selectedBodyIdx === null) return null;
    return bodySolidIndices[selectedBodyIdx] ?? null;
  }, [selectedBodyIdx, bodySolidIndices]);

  const hiddenSolidIndices = useMemo(() => {
    const out = new Set<number>();
    if (!activeSolids || activeSolids.length === 0) return out;
    if (isolatedBodyIdx !== null) {
      const keepSolidIdx = bodySolidIndices[isolatedBodyIdx];
      for (let sIdx = 0; sIdx < activeSolids.length; sIdx += 1) {
        if (sIdx !== keepSolidIdx) out.add(sIdx);
      }
      return out;
    }
    hiddenBodyIndices.forEach((bIdx) => {
      const sIdx = bodySolidIndices[bIdx];
      if (sIdx !== null && sIdx !== undefined) out.add(sIdx);
    });
    return out;
  }, [activeSolids, isolatedBodyIdx, hiddenBodyIndices, bodySolidIndices]);

  const visibleSolidIndicesForImport = useMemo(() => {
    if (!activeSolids || activeSolids.length === 0) return undefined;
    const indices: number[] = [];
    for (let i = 0; i < activeSolids.length; i += 1) {
      if (!hiddenSolidIndices.has(i)) indices.push(i);
    }
    return indices;
  }, [activeSolids, hiddenSolidIndices]);

  const missingManifestKeys = useMemo(
    () =>
      Object.values(library.designs)
        .filter((d) => d.hasStep && !d.hasManifest)
        .map((d) => d.key),
    [library.designs],
  );

  const activeEntry: LibraryDesignEntry | null = activeKey
    ? mergedDesigns[activeKey] ?? activeMeta
    : null;

  const activeImportStatus = activeEntry ? importAssessmentFor(activeEntry) : null;

  const isJobRunning = job?.state === 'queued' || job?.state === 'running';

  // Prioritize thumbnails currently visible in the browser scroll viewport (Grid or List view)
  // so scrolling/sorting loads visible items immediately without waiting for off-screen rows.
  useEffect(() => {
    if (!open) return;
    const root = browserScrollRef.current;
    const currentThumbs = useFusionLibraryStore.getState().thumbs;
    const topVisibleMissing = visibleDesigns
      .slice(0, 24)
      .map((d) => d.key)
      .filter((k) => !currentThumbs[k]);
    if (topVisibleMissing.length > 0) {
      prioritizeThumbs(topVisibleMissing);
    }
    if (!root || typeof IntersectionObserver === 'undefined') return;

    let rafId: number | null = null;
    const pendingKeys = new Set<string>();
    const flush = () => {
      rafId = null;
      if (pendingKeys.size === 0) return;
      const batch = Array.from(pendingKeys);
      pendingKeys.clear();
      prioritizeThumbs(batch);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        const liveThumbs = useFusionLibraryStore.getState().thumbs;
        let added = false;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const key = (entry.target as HTMLElement).dataset.thumbKey;
          if (key && !liveThumbs[key]) {
            pendingKeys.add(key);
            added = true;
          }
        }
        if (added && rafId === null) {
          rafId = window.requestAnimationFrame(flush);
        }
      },
      { root, rootMargin: '240px 0px', threshold: 0.01 },
    );

    const nodes = root.querySelectorAll<HTMLElement>('[data-thumb-key]');
    nodes.forEach((el) => observer.observe(el));

    return () => {
      observer.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [open, browserView, visibleDesigns, prioritizeThumbs]);

  if (!open) return null;

  const startWindowMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (maximized || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a, [role="button"]')) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = winRect;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const onMove = (ev: PointerEvent) => {
      const nextX = Math.max(
        180 - startRect.w,
        Math.min(vw - 180, Math.round(startRect.x + (ev.clientX - startX))),
      );
      const nextY = Math.max(
        0,
        Math.min(vh - 48, Math.round(startRect.y + (ev.clientY - startY))),
      );
      setWinRect({ ...startRect, x: nextX, y: nextY });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startWindowResize = (dir: ResizeDir, e: React.PointerEvent<HTMLDivElement>) => {
    if (maximized || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = winRect;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minW = Math.min(680, vw);
    const minH = Math.min(480, vh);
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      let { x, y, w, h } = startRect;
      if (dir.includes('e')) w = Math.max(minW, Math.min(vw - x, Math.round(startRect.w + dx)));
      if (dir.includes('s')) h = Math.max(minH, Math.min(vh - y, Math.round(startRect.h + dy)));
      if (dir.includes('w')) {
        const right = startRect.x + startRect.w;
        const clampedX = Math.max(0, Math.min(right - minW, Math.round(startRect.x + dx)));
        x = clampedX;
        w = right - clampedX;
      }
      if (dir.includes('n')) {
        const bottom = startRect.y + startRect.h;
        const clampedY = Math.max(0, Math.min(bottom - minH, Math.round(startRect.y + dy)));
        y = clampedY;
        h = bottom - clampedY;
      }
      setWinRect({ x, y, w, h });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startResizeLeft = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setLeftExpanded(false);
    const startX = e.clientX;
    const startW = leftPaneRef.current?.getBoundingClientRect().width || leftWidth;
    const maxW = Math.max(520, Math.round((maximized ? window.innerWidth : winRect.w) * 0.72));
    let latest = startW;
    const onMove = (ev: PointerEvent) => {
      latest = Math.max(280, Math.min(maxW, Math.round(startW + (ev.clientX - startX))));
      if (leftPaneRef.current) leftPaneRef.current.style.width = `${latest}px`;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setLeftWidth(latest);
      try {
        window.localStorage.setItem('gcad.fusionLib.leftWidth', String(latest));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startResizeRight = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = rightPaneRef.current?.getBoundingClientRect().width || rightWidth;
    let latest = startW;
    const onMove = (ev: PointerEvent) => {
      latest = Math.max(300, Math.min(680, Math.round(startW - (ev.clientX - startX))));
      if (rightPaneRef.current) rightPaneRef.current.style.width = `${latest}px`;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setRightWidth(latest);
      try {
        window.localStorage.setItem('gcad.fusionLib.rightWidth', String(latest));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const handleCaptureScreenshot = async () => {
    if (!activeEntry || !canvasRef.current) return;
    setSavingShot(true);
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvasRef.current?.toBlob((b) => resolve(b), 'image/png'),
      );
      if (blob) {
        await saveThumbnail(activeEntry.key, blob);
      }
    } finally {
      setSavingShot(false);
    }
  };

  const handleBatchThumbnails = async () => {
    const candidates = Object.values(library.designs).filter(
      (d) => (d.hasStep || d.hasPreviewMesh) && !d.hasThumb && !thumbs[d.key],
    );
    if (candidates.length === 0) return;
    thumbCancelRef.current = false;
    setThumbBatchProgress({ done: 0, total: candidates.length });
    for (let i = 0; i < candidates.length; i += 1) {
      if (thumbCancelRef.current) break;
      const item = candidates[i]!;
      setThumbBatchProgress({
        done: i,
        total: candidates.length,
        currentName: item.name,
      });
      try {
        let itemMeta: LibraryDesignMeta | null = null;
        if (item.files?.['meta.json'] || connected) {
          try {
            const metaBytes = await loadFileBytes(item.key, 'meta.json');
            itemMeta = JSON.parse(new TextDecoder().decode(metaBytes)) as LibraryDesignMeta;
          } catch {
            itemMeta = null;
          }
        }
        let solids: TessellatedSolid[] | null = null;
        let cachedBboxes: ReturnType<typeof computeSolidBounds> | null = null;
        const expectedTag = `${item.exportedAt ?? ''}:${item.stepBytes}`;
        if (item.hasPreviewMesh || item.files?.['preview.gmesh']) {
          try {
            const gmeshBytes = await loadFileBytes(item.key, 'preview.gmesh');
            const decoded = decodePreviewMeshArchive(gmeshBytes);
            if (
              decoded &&
              decoded.solids.some((s) => s.faces.length > 0 || s.edges.length > 0) &&
              (!item.exportedAt || !decoded.tag || decoded.tag === expectedTag)
            ) {
              solids = decoded.solids;
              cachedBboxes = computeSolidBounds(decoded.solids, decoded.solidBboxes);
            }
          } catch {
            solids = null;
          }
        }
        if (!solids && item.hasStep) {
          const bytes = await loadFileBytes(item.key, 'model.step');
          solids = await previewImportFileViaPreviewWorker(
            `${sanitizeFileName(item.name)}.step`,
            bytesToBase64(bytes),
            {
              metaBodies: itemMeta?.bodies,
              allBodiesExported: Boolean(itemMeta?.allBodiesExported ?? item.allBodiesExported),
            },
          );
        }
        if (solids && solids.length > 0) {
          const solidBounds = cachedBboxes ?? computeSolidBounds(solids);
          const { initialVisibleIndices } = partitionInitialSolidIndices(
            itemMeta?.bodies,
            solidBounds,
            Boolean(itemMeta?.allBodiesExported ?? item.allBodiesExported),
          );
          const visibleSolids =
            initialVisibleIndices.length > 0
              ? initialVisibleIndices
                  .map((sIdx) => solids![sIdx])
                  .filter((s): s is TessellatedSolid => Boolean(s))
              : [];
          const blob = await renderSolidsToPngBlob(visibleSolids.length > 0 ? visibleSolids : solids);
          if (blob) {
            await saveThumbnail(item.key, blob);
          }
          if (!item.hasPreviewMesh && !item.files?.['preview.gmesh']) {
            const tessSet = new Set<number>();
            solids.forEach((s, idx) => {
              if (s.faces.length > 0 || s.edges.length > 0) tessSet.add(idx);
            });
            if (tessSet.size > 0) {
              const gmesh = encodePreviewMeshArchive({
                tag: expectedTag,
                fromFusion: false,
                solids,
                tessellatedIndices: tessSet,
              });
              await savePreviewMesh(item.key, gmesh);
            }
          }
        }
      } catch {
        // Skip broken STEP without halting thumbnail generation.
      }
      setThumbBatchProgress({
        done: i + 1,
        total: candidates.length,
        currentName: item.name,
      });
    }
    setThumbBatchProgress(null);
  };

  const setViewMode = (mode: 'list' | 'grid') => {
    setBrowserView(mode);
    try {
      window.localStorage.setItem('gcad.fusionLib.view', mode);
    } catch {
      // ignore
    }
  };

  const handleItemSelectionClick = (
    entryKey: string,
    opts: { shiftKey: boolean; ctrlOrMeta: boolean; fromCheckbox?: boolean },
  ) => {
    const clickedIdx = visibleKeys.indexOf(entryKey);

    if (opts.shiftKey) {
      const anchorKey = selectionAnchorKeyRef.current ?? activeKey;
      const anchorIdx = anchorKey ? visibleKeys.indexOf(anchorKey) : -1;
      if (anchorIdx !== -1 && clickedIdx !== -1) {
        const start = Math.min(anchorIdx, clickedIdx);
        const end = Math.max(anchorIdx, clickedIdx);
        const rangeKeys = visibleKeys.slice(start, end + 1);
        if (opts.fromCheckbox) {
          const currentlyChecked = selectedKeySet.has(entryKey);
          if (currentlyChecked) {
            const rangeSet = new Set(rangeKeys);
            selectKeys(selectedKeys.filter((k) => !rangeSet.has(k)));
          } else {
            selectKeys([...selectedKeys, ...rangeKeys]);
          }
        } else if (opts.ctrlOrMeta) {
          selectKeys([...selectedKeys, ...rangeKeys]);
        } else {
          selectKeys(rangeKeys);
        }
        selectionAnchorKeyRef.current = entryKey;
        return;
      }
    }

    if (opts.fromCheckbox || opts.ctrlOrMeta) {
      toggleSelectKey(entryKey);
      selectionAnchorKeyRef.current = entryKey;
      return;
    }

    selectionAnchorKeyRef.current = entryKey;
    void selectDesign(entryKey);
    if (singlePane) {
      setMobileTab('preview');
    }
  };
  const fileEntries = activeEntry
    ? Object.values(activeEntry.files ?? {}).filter((f) => f.filename !== 'preview.gmesh')
    : [];
  const f3dFileSize = activeEntry?.files?.['model.f3d']?.size ?? 0;

  const compactMode = device !== 'desktop' || viewportSize.w < 1000;
  const isTwoPaneSplit = compactMode && device === 'tablet' && viewportSize.w >= 900;
  const singlePane = compactMode && !isTwoPaneSplit;
  const showBrowsePane = !singlePane || mobileTab === 'browse';
  const showPreviewPane = !compactMode || (isTwoPaneSplit ? mobileTab !== 'details' : mobileTab === 'preview');
  const showDetailsPane = !compactMode || mobileTab === 'details';

  const effectiveLeftWidth = compactMode
    ? isTwoPaneSplit
      ? Math.min(360, Math.max(270, Math.round(viewportSize.w * 0.36)))
      : '100%'
    : leftExpanded
      ? Math.max(540, Math.round((maximized ? window.innerWidth : winRect.w) * 0.62))
      : leftWidth;

  const dialogRectStyle: CSSProperties =
    compactMode || maximized
      ? {
          position: 'fixed',
          inset: 0,
          width: '100vw',
          height: '100dvh',
          borderRadius: 0,
        }
      : {
          position: 'fixed',
          left: winRect.x,
          top: winRect.y,
          width: winRect.w,
          height: winRect.h,
          borderRadius: 12,
        };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 250,
        background: 'rgba(0, 0, 0, 0.25)',
        overscrollBehavior: 'contain',
      }}
    >
      <style>{`
        .gcad-flib-resizer:hover > div { background: var(--gcad-accent) !important; opacity: 0.75; }
        .gcad-flib-chips::-webkit-scrollbar { display: none; }
      `}</style>

      {/* Hidden folder picker for offline %LOCALAPPDATA%\gcad-fusion-library import */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void importLocalFolder(e.target.files);
          }
          e.target.value = '';
        }}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="My Fusion Library"
        style={{
          ...dialogRectStyle,
          background: cssVar('surface-solid'),
          color: cssVar('text'),
          border: compactMode || maximized ? 'none' : `1px solid ${cssVar('border-strong')}`,
          boxShadow: cssVar('shadow'),
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          fontFamily: 'inherit',
        }}
      >
        {!compactMode &&
          !maximized &&
          WIN_RESIZE_HANDLES.map((h) => (
            <div
              key={h.dir}
              aria-hidden
              onPointerDown={(e) => startWindowResize(h.dir, e)}
              style={{
                position: 'absolute',
                zIndex: 25,
                ...h.style,
              }}
            />
          ))}

        {/* Window Title Header */}
        {compactMode ? (
          <header
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: 'calc(10px + env(safe-area-inset-top, 0px)) 12px 10px',
              background: cssVar('chrome'),
              borderBottom: `1px solid ${cssVar('border')}`,
              userSelect: 'none',
              flex: 'none',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0, flex: 1 }}>
                <Boxes size={18} style={{ color: cssVar('accent'), flex: 'none' }} />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 15,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    My Fusion Library
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      color: cloudError ? cssVar('danger') : cssVar('text-muted'),
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {cloudLoading
                      ? 'Loading cloud designs…'
                      : cloudError
                        ? cloudError
                        : `${allKeys.length} design${allKeys.length === 1 ? '' : 's'} · ${cloudSyncedCount} cloud${library.totalBytes > 0 ? ` · ${formatBytes(library.totalBytes)}` : ''}`}
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                <button
                  type="button"
                  aria-label="Refresh library"
                  disabled={refreshingLibrary}
                  onClick={() => void refreshLibrary()}
                  style={{
                    ...winIconBtnStyle,
                    width: 36,
                    height: 36,
                    opacity: refreshingLibrary ? 0.55 : 1,
                  }}
                  title="Refresh library from PC / Fusion Bridge"
                >
                  <RefreshCw size={15} />
                </button>
                {cloudAvailable && (
                  <button
                    type="button"
                    style={{
                      ...chipStyle(Boolean(cloudPanelOpen || cloudSyncJob?.active || isProCloud)),
                      height: 36,
                      padding: '0 10px',
                      fontSize: 12,
                      ...(cloudError
                        ? {
                            border: `1px solid ${cssVar('danger-border')}`,
                            color: cssVar('danger'),
                          }
                        : {}),
                    }}
                    onClick={() => setCloudPanelOpen(!cloudPanelOpen)}
                    title="Cloud Vault & sync"
                  >
                    <Cloud size={14} />
                    <span>
                      {cloudSyncJob?.active
                        ? `${cloudSyncJob.done}/${cloudSyncJob.total}`
                        : isProCloud
                          ? `${cloudSyncedCount}`
                          : 'Cloud'}
                    </span>
                  </button>
                )}

                <div style={{ position: 'relative' }} onPointerDown={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    aria-label="Library actions"
                    aria-expanded={mobileActionsOpen}
                    onClick={() => setMobileActionsOpen((v) => !v)}
                    style={{ ...winIconBtnStyle, width: 36, height: 36 }}
                    title="Library tools & Bridge"
                  >
                    <MoreHorizontal size={17} />
                  </button>
                  {mobileActionsOpen && (
                    <div
                      role="menu"
                      style={{
                        position: 'absolute',
                        top: 'calc(100% + 6px)',
                        right: 0,
                        zIndex: 80,
                        width: 240,
                        background: cssVar('surface-solid'),
                        border: `1px solid ${cssVar('border-strong')}`,
                        borderRadius: 10,
                        boxShadow: cssVar('shadow'),
                        padding: 6,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      {cloudAvailable &&
                        (isProCloud ? (
                          <button
                            type="button"
                            style={{ ...btnStyle(false), width: '100%', justifyContent: 'flex-start', height: 36 }}
                            disabled={cloudLoading}
                            onClick={() => {
                              setMobileActionsOpen(false);
                              void refreshCloudLibrary();
                            }}
                          >
                            <RefreshCw size={14} />
                            {cloudLoading ? 'Refreshing Cloud…' : 'Refresh Cloud Library'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            style={{ ...btnStyle(true), width: '100%', justifyContent: 'flex-start', height: 36 }}
                            onClick={() => {
                              setMobileActionsOpen(false);
                              openAuthModal('pro');
                            }}
                          >
                            <Cloud size={14} />
                            {cloudUser ? 'Upgrade to Pro' : 'Sign In for Cloud Sync'}
                          </button>
                        ))}
                      <button
                        type="button"
                        style={{ ...btnStyle(false), width: '100%', justifyContent: 'flex-start', height: 36 }}
                        onClick={() => {
                          setMobileActionsOpen(false);
                          handlePickLocalFolder();
                        }}
                      >
                        <FolderOpen size={14} />
                        {canLinkFolder
                          ? linkedFolderActive && linkedFolderName
                            ? `Folder: ${linkedFolderName}`
                            : 'Use Local Folder…'
                          : 'Load Local Folder…'}
                      </button>
                      <button
                        type="button"
                        style={{ ...btnStyle(false), width: '100%', justifyContent: 'flex-start', height: 36 }}
                        onClick={() => {
                          setMobileActionsOpen(false);
                          setShowConnPanel((v) => !v);
                        }}
                      >
                        <Plug size={14} />
                        {connected ? 'Bridge Connected' : 'Bridge Settings'}
                      </button>
                      {connected && (
                        <>
                          <button
                            type="button"
                            style={{ ...btnStyle(true), width: '100%', justifyContent: 'flex-start', height: 36 }}
                            disabled={isJobRunning}
                            onClick={() => {
                              setMobileActionsOpen(false);
                              void scanAllDesigns();
                            }}
                          >
                            <RefreshCw size={14} />
                            Scan All Fusion Designs
                          </button>
                          <button
                            type="button"
                            style={{ ...btnStyle(false), width: '100%', justifyContent: 'flex-start', height: 36 }}
                            disabled={
                              Boolean(thumbBatchProgress) ||
                              Object.values(library.designs).every(
                                (d) => (!d.hasStep && !d.hasPreviewMesh) || d.hasThumb || Boolean(thumbs[d.key]),
                              )
                            }
                            onClick={() => {
                              setMobileActionsOpen(false);
                              void handleBatchThumbnails();
                            }}
                          >
                            <Camera size={14} />
                            Render Missing Thumbnails
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  aria-label="Close My Fusion Library"
                  title="Close"
                  onClick={closePage}
                  style={{ ...winIconBtnStyle, width: 36, height: 36 }}
                >
                  <X size={17} />
                </button>
              </div>
            </div>

            {/* Mobile / Tablet 3-Section Tab Bar (Library / Import from Fusion / Settings) */}
            <div
              role="tablist"
              aria-label="Fusion Library sections"
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1.25fr 1fr',
                gap: 4,
                padding: 3,
                borderRadius: 9,
                background: cssVar('section-bg'),
                border: `1px solid ${cssVar('border')}`,
              }}
            >
              {(
                [
                  { id: 'library', label: 'Library' },
                  { id: 'import', label: 'Import from Fusion' },
                  { id: 'settings', label: 'Settings' },
                ] as const
              ).map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setActiveTab(tab.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 5,
                      height: 32,
                      padding: '0 8px',
                      borderRadius: 6,
                      border: `1px solid ${isActive ? cssVar('accent-border-strong') : 'transparent'}`,
                      background: isActive ? cssVar('accent-soft') : 'transparent',
                      color: isActive ? cssVar('accent') : cssVar('text-muted'),
                      fontSize: 12,
                      fontWeight: isActive ? 700 : 600,
                      fontFamily: 'inherit',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {tab.id === 'settings' && <Settings size={13} style={{ flex: 'none' }} />}
                    {tab.id === 'import' && (
                      <span
                        title={connected ? 'Fusion Bridge connected' : 'Fusion Bridge not connected'}
                        style={{
                          width: 7,
                          height: 7,
                          borderRadius: '50%',
                          flex: 'none',
                          background: isJobRunning
                            ? cssVar('accent')
                            : connected
                              ? '#22c55e'
                              : '#ef4444',
                        }}
                      />
                    )}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Mobile / Tablet Library Sub-View Bar (only shown on the Library tab) */}
            {activeTab === 'library' && (
            <div
              role="tablist"
              aria-label="Fusion Library views"
              style={{
                display: 'grid',
                gridTemplateColumns: singlePane ? '1fr 1fr 1fr' : '1fr 1fr',
                gap: 4,
                padding: 3,
                borderRadius: 9,
                background: cssVar('section-bg'),
                border: `1px solid ${cssVar('border')}`,
              }}
            >
              {singlePane && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mobileTab === 'browse'}
                  onClick={() => setMobileTab('browse')}
                  style={{
                    height: 32,
                    borderRadius: 6,
                    border: 'none',
                    background: mobileTab === 'browse' ? cssVar('accent-soft') : 'transparent',
                    color: mobileTab === 'browse' ? cssVar('accent') : cssVar('text-muted'),
                    fontSize: 12.5,
                    fontWeight: mobileTab === 'browse' ? 700 : 600,
                    fontFamily: 'inherit',
                    cursor: 'pointer',
                  }}
                >
                  Designs ({visibleDesigns.length})
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={isTwoPaneSplit ? mobileTab !== 'details' : mobileTab === 'preview'}
                onClick={() => setMobileTab('preview')}
                style={{
                  height: 32,
                  borderRadius: 6,
                  border: 'none',
                  background: (isTwoPaneSplit ? mobileTab !== 'details' : mobileTab === 'preview')
                    ? cssVar('accent-soft')
                    : 'transparent',
                  color: (isTwoPaneSplit ? mobileTab !== 'details' : mobileTab === 'preview')
                    ? cssVar('accent')
                    : cssVar('text-muted'),
                  fontSize: 12.5,
                  fontWeight: (isTwoPaneSplit ? mobileTab !== 'details' : mobileTab === 'preview') ? 700 : 600,
                  fontFamily: 'inherit',
                  cursor: 'pointer',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  padding: '0 8px',
                }}
              >
                3D Preview
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mobileTab === 'details'}
                onClick={() => setMobileTab('details')}
                style={{
                  height: 32,
                  borderRadius: 6,
                  border: 'none',
                  background: mobileTab === 'details' ? cssVar('accent-soft') : 'transparent',
                  color: mobileTab === 'details' ? cssVar('accent') : cssVar('text-muted'),
                  fontSize: 12.5,
                  fontWeight: mobileTab === 'details' ? 700 : 600,
                  fontFamily: 'inherit',
                  cursor: 'pointer',
                  padding: '0 8px',
                }}
              >
                Details{activeMeta?.bodyCount ? ` (${activeMeta.bodyCount})` : ''}
              </button>
            </div>
            )}
          </header>
        ) : (
          <header
            onPointerDown={startWindowMove}
            onDoubleClick={(e) => {
              const target = e.target as HTMLElement | null;
              if (target?.closest('button, input, select')) return;
              setMaximized((v) => !v);
            }}
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr auto 1fr',
              alignItems: 'center',
              gap: 8,
              padding: '7px 12px',
              background: cssVar('chrome'),
              borderBottom: `1px solid ${cssVar('border')}`,
              cursor: maximized ? 'default' : 'move',
              userSelect: 'none',
            }}
          >
            <div
              style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 'none' }}
              title={library.libraryDir ? `Local folder: ${library.libraryDir}` : undefined}
            >
              <Boxes size={18} style={{ color: cssVar('accent'), flex: 'none' }} />
              <div style={{ fontSize: 14.5, fontWeight: 700, whiteSpace: 'nowrap' }}>
                My Fusion Library
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 11,
                  background: cssVar('section-bg'),
                  border: `1px solid ${cssVar('border')}`,
                  borderRadius: 99,
                  padding: '2px 10px',
                  whiteSpace: 'nowrap',
                }}
              >
                <span>
                  <strong style={{ color: cssVar('text') }}>{library.designCount}</strong>{' '}
                  <span style={{ color: cssVar('text-muted') }}>designs</span>
                </span>
                {library.totalBytes > 0 && (
                  <span style={{ color: cssVar('accent'), fontWeight: 600 }}>
                    {formatBytes(library.totalBytes)}
                  </span>
                )}
                {oldestCreatedDesign && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('library');
                      void selectDesign(oldestCreatedDesign.entry.key);
                    }}
                    title={`First design: "${oldestCreatedDesign.entry.name}" — created ${formatShortDate(oldestCreatedDesign.entry.created)} (${formatYearsSince(oldestCreatedDesign.ms)} ago). Click to view.`}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      padding: 0,
                      cursor: 'pointer',
                      color: cssVar('text-muted'),
                      fontSize: 'inherit',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                    }}
                  >
                    <span>· First:</span>
                    <strong style={{ color: cssVar('text') }}>
                      {formatShortDate(oldestCreatedDesign.entry.created)}
                    </strong>
                  </button>
                )}
              </div>
            </div>

            {/* Clean 3-Tab Navigation */}
            <div
              role="tablist"
              aria-label="Fusion Library sections"
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: 3,
                borderRadius: 9,
                background: cssVar('section-bg'),
                border: `1px solid ${cssVar('border')}`,
              }}
            >
              {(
                [
                  { id: 'library', label: 'Library' },
                  { id: 'import', label: 'Import from Fusion' },
                  { id: 'settings', label: 'Settings' },
                ] as const
              ).map((tab) => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    onClick={() => setActiveTab(tab.id)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      height: 28,
                      padding: '0 12px',
                      borderRadius: 6,
                      border: `1px solid ${isActive ? cssVar('accent-border-strong') : 'transparent'}`,
                      background: isActive ? cssVar('accent-soft') : 'transparent',
                      color: isActive ? cssVar('accent') : cssVar('text-muted'),
                      fontSize: 12,
                      fontWeight: isActive ? 600 : 500,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tab.id === 'settings' && <Settings size={13} />}
                    {tab.id === 'import' && (
                      <span
                        title={connected ? 'Fusion Bridge connected' : 'Fusion Bridge not connected'}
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
                    )}
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {/* Minimal Right Window Controls + Bridge Update + Refresh + Compact Cloud Status Dropdown */}
            <div
              onPointerDown={(e) => e.stopPropagation()}
              style={{ display: 'flex', alignItems: 'center', gap: 6, justifySelf: 'end', position: 'relative' }}
            >
              {connected && BUNDLED_BRIDGE_BUILD && bridgeBuild && bridgeBuild !== BUNDLED_BRIDGE_BUILD && (
                <button
                  type="button"
                  onClick={() => setActiveTab('settings')}
                  title={`Kerno Bridge update available: running ${bridgeBuild}, latest is ${BUNDLED_BRIDGE_BUILD}. Click to update.`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    height: 30,
                    padding: '0 10px',
                    borderRadius: 7,
                    border: '1px solid rgba(249, 115, 22, 0.55)',
                    background: 'rgba(249, 115, 22, 0.16)',
                    color: '#f97316',
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <Download size={13} />
                  <span>Bridge Update Available</span>
                </button>
              )}
              <button
                type="button"
                aria-label="Refresh library"
                disabled={refreshingLibrary}
                onClick={() => void refreshLibrary()}
                style={{
                  ...btnStyle(false),
                  height: 30,
                  padding: '0 10px',
                  opacity: refreshingLibrary ? 0.55 : 1,
                }}
                title="Refresh library from local PC / Fusion Bridge"
              >
                <RefreshCw size={13} />
                <span>{refreshingLibrary ? 'Refreshing…' : 'Refresh'}</span>
              </button>
              {cloudAvailable && (() => {
                const isSyncing = Boolean(cloudSyncJob?.active);
                const hasIncompleteDownloads = missingLocalCloudKeys.length > 0 && fullySyncedCloudCount < cloudSyncedCount;
                const allSynced =
                  isProCloud &&
                  unsyncedExportedKeys.length === 0 &&
                  cloudSyncedCount > 0 &&
                  missingLocalCloudKeys.length === 0 &&
                  incompleteImportCount === 0;
                const hasUnsynced = isProCloud && unsyncedExportedKeys.length > 0;
                const pillColor = cloudError
                  ? cssVar('danger')
                  : isSyncing
                    ? cssVar('accent')
                    : allSynced
                      ? '#22c55e'
                      : hasIncompleteDownloads || incompleteImportCount > 0 || hasUnsynced
                        ? cssVar('palette-construction')
                        : cssVar('text-muted');
                const pillBg = cloudError
                  ? cssVar('danger-soft')
                  : isSyncing
                    ? cssVar('accent-soft')
                    : allSynced
                      ? 'rgba(34, 197, 94, 0.1)'
                      : hasIncompleteDownloads || incompleteImportCount > 0 || hasUnsynced
                        ? `color-mix(in srgb, ${cssVar('palette-construction')} 12%, transparent)`
                        : cssVar('section-bg');
                const pillBorder = cloudError
                  ? cssVar('danger-border')
                  : isSyncing
                    ? cssVar('accent-border-strong')
                    : allSynced
                      ? 'rgba(34, 197, 94, 0.4)'
                      : hasIncompleteDownloads || incompleteImportCount > 0 || hasUnsynced
                        ? `color-mix(in srgb, ${cssVar('palette-construction')} 45%, transparent)`
                        : cssVar('border');
                const pillLabel = isSyncing
                  ? `Syncing ${cloudSyncJob!.done}/${cloudSyncJob!.total}`
                  : cloudError
                    ? 'Cloud error'
                    : !isProCloud
                      ? 'Cloud'
                      : allSynced
                        ? `All synced (${cloudSyncedCount})`
                        : incompleteImportCount > 0
                          ? `${incompleteImportCount} incomplete`
                          : hasIncompleteDownloads
                            ? `${missingLocalCloudKeys.length} to download`
                          : hasUnsynced
                            ? `${unsyncedExportedKeys.length} unsynced`
                            : `Cloud (${cloudSyncedCount})`;

                return (
                  <div style={{ position: 'relative' }}>
                    <button
                      type="button"
                      onClick={() => setCloudPanelOpen(!cloudPanelOpen)}
                      title="Cloud sync status & options"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        height: 28,
                        padding: '0 9px',
                        borderRadius: 7,
                        border: `1px solid ${pillBorder}`,
                        background: pillBg,
                        color: pillColor,
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {allSynced ? <Check size={12} /> : <Cloud size={12} />}
                      <span>{pillLabel}</span>
                      <ChevronDown size={11} style={{ opacity: 0.75 }} />
                    </button>

                    {cloudPanelOpen && (
                      <div
                        style={{
                          position: 'absolute',
                          top: 'calc(100% + 6px)',
                          right: 0,
                          width: 285,
                          zIndex: 90,
                          borderRadius: 10,
                          background: cssVar('surface-solid'),
                          border: `1px solid ${cssVar('border-strong')}`,
                          boxShadow: cssVar('shadow'),
                          padding: 12,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                          color: cssVar('text'),
                          fontSize: 12,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <Cloud size={14} style={{ color: pillColor }} />
                            Cloud Sync
                          </span>
                          {isProCloud && cloudUsage && (
                            <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
                              {formatBytes(cloudUsage.totalBytes)} / {formatBytes(cloudUsage.maxBytes)}
                            </span>
                          )}
                        </div>

                        {isProCloud ? (
                          <>
                            <label
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                padding: '7px 9px',
                                borderRadius: 7,
                                border: `1px solid ${autoCloudSync ? cssVar('accent-border-strong') : cssVar('border')}`,
                                background: autoCloudSync ? cssVar('accent-soft') : cssVar('section-bg'),
                                cursor: 'pointer',
                                fontSize: 12,
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={autoCloudSync}
                                onChange={(e) => setAutoCloudSync(e.target.checked)}
                              />
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 600, fontSize: 12 }}>Auto-sync new exports</div>
                                <div style={{ fontSize: 10.5, color: cssVar('text-muted') }}>
                                  {autoCloudSync ? 'New imports upload automatically' : 'Stay local until you sync manually'}
                                </div>
                              </div>
                            </label>

                            {isSyncing && cloudSyncJob ? (
                              <div
                                style={{
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 5,
                                  padding: '7px 9px',
                                  borderRadius: 7,
                                  background: cssVar('section-bg'),
                                  border: `1px solid ${cssVar('border')}`,
                                  fontSize: 11,
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {cloudSyncJob.currentName || 'Syncing…'}
                                  </span>
                                  <span style={{ color: cssVar('text-muted'), flex: 'none' }}>
                                    {cloudSyncJob.done}/{cloudSyncJob.total}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={cancelCloudSync}
                                  style={{ ...btnStyle(false), height: 24, fontSize: 11, alignSelf: 'flex-end' }}
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                {unsyncedExportedKeys.length > 0 ? (
                                  <button
                                    type="button"
                                    style={{ ...btnStyle(true), width: '100%', justifyContent: 'center' }}
                                    onClick={() => void syncKeysToCloud(unsyncedExportedKeys)}
                                  >
                                    <Upload size={13} />
                                    Sync All Unsynced ({unsyncedExportedKeys.length})
                                  </button>
                                ) : incompleteImportCount > 0 || missingLocalCloudKeys.length > 0 ? (
                                  <div
                                    style={{
                                      display: 'flex',
                                      flexDirection: 'column',
                                      gap: 6,
                                      fontSize: 11.5,
                                      color: cssVar('palette-construction'),
                                      padding: '4px 6px',
                                    }}
                                  >
                                    <div>
                                      {incompleteImportCount > 0
                                        ? `${incompleteImportCount} design(s) incomplete — not marked green until verified.`
                                        : `${missingLocalCloudKeys.length} cloud design(s) need download.`}
                                    </div>
                                    {missingLocalCloudKeys.length > 0 && (
                                      <button
                                        type="button"
                                        style={{ ...btnStyle(false), width: '100%', justifyContent: 'center' }}
                                        disabled={Boolean(cloudSyncJob?.active)}
                                        onClick={() => void downloadKeysFromCloud(missingLocalCloudKeys)}
                                      >
                                        <Download size={12} />
                                        Resume Incomplete Downloads ({missingLocalCloudKeys.length})
                                      </button>
                                    )}
                                  </div>
                                ) : (
                                  <div
                                    style={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 6,
                                      fontSize: 11.5,
                                      color: '#22c55e',
                                      padding: '4px 6px',
                                    }}
                                  >
                                    <Check size={13} />
                                    All exported designs are synced ({cloudSyncedCount})
                                  </div>
                                )}

                                {activeEntry && library.designs[activeEntry.key] && (
                                  <button
                                    type="button"
                                    style={{ ...btnStyle(false), width: '100%', justifyContent: 'center' }}
                                    onClick={() =>
                                      void (cloudDesigns[activeEntry.key]
                                        ? deleteKeysFromCloud([activeEntry.key])
                                        : syncKeysToCloud([activeEntry.key]))
                                    }
                                  >
                                    {cloudDesigns[activeEntry.key] ? (
                                      <>
                                        <Trash2 size={12} />
                                        Remove “{activeEntry.name}” from Cloud
                                      </>
                                    ) : (
                                      <>
                                        <Upload size={12} />
                                        Sync “{activeEntry.name}” Only
                                      </>
                                    )}
                                  </button>
                                )}

                                {missingLocalCloudKeys.length > 0 && (
                                  <button
                                    type="button"
                                    style={{ ...btnStyle(false), width: '100%', justifyContent: 'center' }}
                                    onClick={() => void downloadKeysFromCloud(missingLocalCloudKeys)}
                                  >
                                    <Download size={12} />
                                    Pull Missing from Cloud ({missingLocalCloudKeys.length})
                                  </button>
                                )}
                              </div>
                            )}
                          </>
                        ) : (
                          <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                            Pro plan includes 2 GB cloud sync for your Fusion 360 Library across devices.
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              <button
                type="button"
                aria-label={maximized ? 'Restore window size' : 'Maximize window'}
                title={maximized ? 'Restore window size' : 'Maximize to full screen'}
                onClick={() => setMaximized((v) => !v)}
                style={{ ...winIconBtnStyle, width: 28, height: 28 }}
              >
                {maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              </button>

              <button
                type="button"
                aria-label="Close My Fusion Library"
                title="Close"
                onClick={closePage}
                style={{ ...winIconBtnStyle, width: 28, height: 28 }}
              >
                <X size={15} />
              </button>
            </div>
          </header>
        )}

        {/* Collapsible Connection Config Bar */}
        {showConnPanel && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 16px',
              background: cssVar('surface-solid'),
              borderBottom: `1px solid ${cssVar('border')}`,
              fontSize: 12,
              flexWrap: 'wrap',
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: cssVar('text-muted') }}>Bridge URL</span>
              <input
                value={bridgeUrl}
                onChange={(e) => setBridgeUrl(e.target.value)}
                style={{
                  width: 190,
                  padding: '4px 8px',
                  borderRadius: 5,
                  border: `1px solid ${cssVar('border')}`,
                  background: cssVar('input-bg'),
                  color: cssVar('text'),
                  fontSize: 12,
                }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ color: cssVar('text-muted') }}>Bridge Token (from token.txt)</span>
              <input
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="optional"
                style={{
                  width: 170,
                  padding: '4px 8px',
                  borderRadius: 5,
                  border: `1px solid ${cssVar('border')}`,
                  background: cssVar('input-bg'),
                  color: cssVar('text'),
                  fontSize: 12,
                }}
              />
            </label>
            <button type="button" style={btnStyle(true)} onClick={() => void connect()}>
              Connect Now
            </button>
            <button type="button" style={btnStyle(false)} onClick={() => void openLibraryFolder()}>
              <ExternalLink size={12} />
              Open Folder
            </button>
            {connected && (
              <button
                type="button"
                style={btnStyle(false)}
                onClick={() => void changeBridgeLibraryDir()}
                title="Pick a custom folder where Fusion 360 Bridge saves & reads exported designs (e.g. Documents/kerno-fusion-library)"
              >
                <FolderOpen size={12} />
                Change Bridge Folder…
              </button>
            )}
            <button
              type="button"
              style={btnStyle(false)}
              onClick={copyLibraryFolderPath}
              title={`Copy folder path: ${localLibraryFolderPath}`}
            >
              {copiedFolderPath ? <Check size={12} /> : <Copy size={12} />}
              {copiedFolderPath ? 'Copied Path' : 'Copy Path'}
            </button>
            <code
              style={{
                color: cssVar('text-muted'),
                fontSize: 11,
                background: cssVar('bg-elevated'),
                padding: '2px 6px',
                borderRadius: 4,
                border: `1px solid ${cssVar('border-muted')}`,
              }}
            >
              {localLibraryFolderPath}
            </code>
            {linkedFolderActive && linkedFolderName && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: cssVar('success'), fontSize: 11.5 }}>
                Linked: <strong>{linkedFolderName}</strong>
                <button
                  type="button"
                  style={{ ...btnStyle(false), padding: '2px 7px', fontSize: 11 }}
                  onClick={() => void unlinkLocalLibraryFolder()}
                >
                  Unlink
                </button>
              </span>
            )}
            <button
              type="button"
              style={btnStyle(false)}
              onClick={() => void clearBrowserLibraryCache()}
              title="Delete only the browser's hidden OPFS cache copy (never deletes your real kerno-fusion-library / gcad-fusion-library folder on disk)"
            >
              <Trash2 size={12} />
              Clear Browser Cache
            </button>
            {bridgeBuild && (
              <span style={{ color: cssVar('text-muted') }}>Build: {bridgeBuild}</span>
            )}
          </div>
        )}

        {/* One-click reconnect bar when a previously linked disk folder needs browser permission after reload */}
        {linkedFolderNeedsPermission && linkedFolderName && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '7px 16px',
              background: cssVar('accent-soft'),
              borderBottom: `1px solid ${cssVar('border')}`,
              fontSize: 12,
              flexWrap: 'wrap',
            }}
          >
            <span>
              Shared local folder <strong>{linkedFolderName}</strong> is saved — click to reconnect directly on disk (zero copying).
            </span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                style={{ ...btnStyle(true), padding: '4px 10px', fontSize: 11.5 }}
                onClick={() => void reconnectLocalLibraryFolder()}
              >
                <FolderOpen size={13} />
                Reconnect Folder
              </button>
              <button
                type="button"
                style={{ ...btnStyle(false), padding: '4px 8px', fontSize: 11.5 }}
                onClick={() => void unlinkLocalLibraryFolder()}
              >
                Unlink
              </button>
            </div>
          </div>
        )}

        {/* Closable / Re-openable Opt-In Cloud Sync Panel & Progress Tracker (mobile/compact view; desktop uses header dropdown) */}
        {compactMode && cloudAvailable && cloudPanelOpen && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: '10px 16px',
              background: cssVar('surface-solid'),
              borderBottom: `1px solid ${cssVar('border')}`,
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Cloud size={15} style={{ color: cssVar('accent') }} />
                <strong>Fusion Library Cloud Vault</strong>
                {isProCloud && (
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '2px 8px',
                      borderRadius: 999,
                      cursor: 'pointer',
                      border: `1px solid ${autoCloudSync ? cssVar('accent-border-strong') : cssVar('border')}`,
                      background: autoCloudSync ? cssVar('accent-soft') : cssVar('section-bg'),
                      color: autoCloudSync ? cssVar('text') : cssVar('text-muted'),
                      fontSize: 11.5,
                      fontWeight: autoCloudSync ? 600 : 500,
                    }}
                    title="When enabled, every new Fusion export, thumbnail, and 3D cache you create syncs to your Pro Cloud Vault automatically (existing files stay local until uploaded)"
                  >
                    <input
                      type="checkbox"
                      checked={autoCloudSync}
                      onChange={(e) => setAutoCloudSync(e.target.checked)}
                    />
                    Auto-sync new exports
                  </label>
                )}
                <span style={{ color: cssVar('text-muted'), fontSize: 11.5 }}>
                  {autoCloudSync && isProCloud
                    ? unsyncedExportedKeys.length > 0
                      ? `Auto-sync ON · click "Upload Unsynced Exported (${unsyncedExportedKeys.length})" once to upload older exports`
                      : 'Auto-sync ON · future exports, thumbnails & 3D caches sync automatically'
                    : 'Opt-in only · nothing uploads unless you sync it or turn Auto-sync on'}
                </span>
                {isProCloud && cloudUsage && (
                  <span
                    style={{
                      fontSize: 11.5,
                      padding: '2px 8px',
                      borderRadius: 999,
                      border: `1px solid ${cssVar('border')}`,
                      background: cssVar('section-bg'),
                      color: cssVar('text'),
                    }}
                  >
                    {formatBytes(cloudUsage.totalBytes)} / {formatBytes(cloudUsage.maxBytes)} ({cloudUsage.designCount} designs)
                  </span>
                )}
                {isProCloud && !cloudR2Configured && (
                  <span style={{ fontSize: 11, color: cssVar('danger') }}>
                    R2 bucket unbound: max 1.5 MB per file until R2 is bound
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {isProCloud ? (
                  <>
                    <button
                      type="button"
                      style={btnStyle(true)}
                      disabled={Boolean(cloudSyncJob?.active) || selectedKeys.length === 0}
                      onClick={() => void syncKeysToCloud(selectedKeys)}
                      title="Upload selected designs to your private Pro cloud vault"
                    >
                      <Upload size={13} />
                      Upload Selected ({selectedKeys.length})
                    </button>
                    {activeEntry && library.designs[activeEntry.key] && (
                      <button
                        type="button"
                        style={btnStyle(false)}
                        disabled={Boolean(cloudSyncJob?.active)}
                        onClick={() => void syncKeysToCloud([activeEntry.key])}
                        title="Upload the currently viewed design"
                      >
                        <Upload size={13} />
                        Sync Active
                      </button>
                    )}
                    <button
                      type="button"
                      style={btnStyle(false)}
                      disabled={Boolean(cloudSyncJob?.active) || unsyncedExportedKeys.length === 0}
                      onClick={() => void syncKeysToCloud(unsyncedExportedKeys)}
                      title="Upload all exported local designs that are new or updated since last cloud sync"
                    >
                      <Cloud size={13} />
                      Upload Unsynced Exported ({unsyncedExportedKeys.length})
                    </button>
                    <button
                      type="button"
                      style={btnStyle(false)}
                      disabled={Boolean(cloudSyncJob?.active) || missingLocalCloudKeys.length === 0}
                      onClick={() => void downloadKeysFromCloud(missingLocalCloudKeys)}
                      title="Download cloud designs missing on this computer into browser offline cache"
                    >
                      <Download size={13} />
                      Download Missing ({missingLocalCloudKeys.length})
                    </button>
                    {selectedKeys.some((k) => Boolean(cloudDesigns[k])) && (
                      <button
                        type="button"
                        style={{ ...btnStyle(false), color: cssVar('danger'), border: `1px solid ${cssVar('danger-border')}` }}
                        disabled={Boolean(cloudSyncJob?.active)}
                        onClick={() =>
                          void deleteKeysFromCloud(selectedKeys.filter((k) => Boolean(cloudDesigns[k])))
                        }
                        title="Remove selected designs from Cloud storage to free quota (keeps local files)"
                      >
                        <Trash2 size={13} />
                        Remove Selected from Cloud
                      </button>
                    )}
                    <button
                      type="button"
                      style={btnStyle(false)}
                      disabled={cloudLoading}
                      onClick={() => void refreshCloudLibrary()}
                      title="Refresh cloud synced index & quota"
                    >
                      <RefreshCw size={13} />
                      {cloudLoading ? 'Checking…' : 'Refresh'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    style={btnStyle(true)}
                    onClick={() => openAuthModal('pro')}
                  >
                    <Cloud size={13} />
                    {cloudUser ? 'Upgrade to Pro' : 'Sign In & Upgrade to Pro'}
                  </button>
                )}

                <button
                  type="button"
                  style={winIconBtnStyle}
                  onClick={() => setCloudPanelOpen(false)}
                  title="Close panel (active sync keeps running in background — click the top Cloud pill anytime to check progress)"
                  aria-label="Close Cloud Sync Panel"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            {isProCloud && cloudUsage && cloudUsage.maxBytes > 0 && (
              <div
                style={{
                  width: '100%',
                  height: 5,
                  borderRadius: 999,
                  background: cssVar('section-bg'),
                  border: `1px solid ${cssVar('border')}`,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${Math.min(100, (cloudUsage.totalBytes / cloudUsage.maxBytes) * 100)}%`,
                    height: '100%',
                    background:
                      cloudUsage.totalBytes / cloudUsage.maxBytes > 0.9
                        ? cssVar('danger')
                        : cssVar('accent'),
                    transition: 'width 180ms ease',
                  }}
                />
              </div>
            )}

            {cloudSyncJob && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '6px 10px',
                  borderRadius: 6,
                  background: cssVar('section-bg'),
                  border: `1px solid ${
                    cloudSyncJob.error
                      ? cssVar('danger-border')
                      : cloudSyncJob.active
                        ? cssVar('accent-border-strong')
                        : cssVar('border')
                  }`,
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 11.5 }}>
                    <span style={{ fontWeight: 600, color: cloudSyncJob.error ? cssVar('danger') : cssVar('text') }}>
                      {cloudSyncJob.error
                        ? `Sync failed: ${cloudSyncJob.error}`
                        : cloudSyncJob.active
                          ? `${cloudSyncJob.mode === 'download' ? 'Downloading' : 'Uploading'} ${cloudSyncJob.currentName}${
                              cloudSyncJob.currentFile ? ` · ${cloudSyncJob.currentFile}` : ''
                            }`
                          : cloudSyncJob.finishedMessage || 'Cloud sync finished.'}
                    </span>
                    <span style={{ color: cssVar('text-muted'), flex: 'none' }}>
                      {cloudSyncJob.done}/{cloudSyncJob.total} · {formatBytes(cloudSyncJob.bytesTransferred)} transferred · {cloudSyncJob.skippedFiles} unchanged skipped
                    </span>
                  </div>
                  <div
                    style={{
                      marginTop: 4,
                      width: '100%',
                      height: 4,
                      borderRadius: 999,
                      background: cssVar('chrome'),
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        width: `${Math.round(
                          (cloudSyncJob.done / Math.max(1, cloudSyncJob.total)) * 100,
                        )}%`,
                        height: '100%',
                        background: cloudSyncJob.error ? cssVar('danger') : cssVar('accent'),
                        transition: 'width 150ms ease',
                      }}
                    />
                  </div>
                </div>
                {cloudSyncJob.active && (
                  <button
                    type="button"
                    style={{ ...btnStyle(false), padding: '3px 8px', color: cssVar('danger') }}
                    onClick={cancelCloudSync}
                  >
                    <Square size={11} />
                    Stop
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Import from Fusion 360 */}
        {activeTab === 'import' && (
          <FusionImportFromFusionTab
            onOpenSettings={() => setActiveTab('settings')}
            onOpenInLibrary={(key) => {
              void selectDesign(key);
              setActiveTab('library');
            }}
          />
        )}

        {/* Tab 3: Library & Bridge Settings */}
        {activeTab === 'settings' && (
          <FusionLibrarySettingsTab
            onPickLocalFolder={handlePickLocalFolder}
            onBatchThumbnails={() => void handleBatchThumbnails()}
            thumbBatchProgress={thumbBatchProgress}
            cloudAvailable={cloudAvailable}
            onOpenCloudPanel={() => {
              setActiveTab('library');
              setCloudPanelOpen(true);
            }}
          />
        )}

        {/* Tab 1: Main Resizable 3-Pane Library Body */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: activeTab === 'library' ? 'flex' : 'none',
            flexDirection: 'row',
          }}
        >
          {/* LEFT PANE: Expandable Search / Filter / Sort / List & Thumbnail Grid */}
          <section
            ref={leftPaneRef}
            style={{
              width: effectiveLeftWidth,
              flex: singlePane ? 1 : 'none',
              display: showBrowsePane ? 'flex' : 'none',
              flexDirection: 'column',
              minHeight: 0,
              minWidth: 0,
              background: cssVar('surface'),
            }}
          >
            <div
              style={{
                padding: compactMode ? '8px 10px' : '7px 10px',
                borderBottom: `1px solid ${cssVar('border')}`,
                display: 'flex',
                flexDirection: 'column',
                gap: compactMode ? 6 : 5,
              }}
            >
              <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                <div
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: compactMode ? '8px 11px' : '7px 11px',
                    borderRadius: 8,
                    border: `1px solid ${cssVar('border-strong')}`,
                    background: cssVar('input-bg'),
                  }}
                >
                  <Search size={15} style={{ color: cssVar('text-muted'), flex: 'none' }} />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search designs, projects, folders…"
                    style={{
                      border: 'none',
                      outline: 'none',
                      background: 'transparent',
                      color: cssVar('text'),
                      fontSize: 13,
                      width: '100%',
                      minWidth: 0,
                    }}
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: cssVar('text-muted'),
                        cursor: 'pointer',
                      }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                {/* List vs Thumbnail Grid + Expand Left Pane */}
                <button
                  type="button"
                  style={{
                    ...btnStyle(browserView === 'list'),
                    padding: compactMode ? '7px 10px' : '4px 7px',
                  }}
                  onClick={() => setViewMode('list')}
                  title="List view"
                >
                  <List size={13} />
                </button>
                <button
                  type="button"
                  style={{
                    ...btnStyle(browserView === 'grid'),
                    padding: compactMode ? '7px 10px' : '4px 7px',
                  }}
                  onClick={() => setViewMode('grid')}
                  title="Thumbnail grid view"
                >
                  <LayoutGrid size={13} />
                </button>
                {!compactMode && (
                  <button
                    type="button"
                    style={{ ...btnStyle(leftExpanded), padding: '4px 7px' }}
                    onClick={() => setLeftExpanded((v) => !v)}
                    title={leftExpanded ? 'Restore left pane width' : 'Expand left design browser'}
                  >
                    {leftExpanded ? <PanelLeftClose size={13} /> : <PanelLeftOpen size={13} />}
                  </button>
                )}
              </div>

              {compactMode && (
                <div
                  className="gcad-flib-chips"
                  style={{
                    display: 'flex',
                    gap: 6,
                    flexWrap: 'nowrap',
                    overflowX: 'auto',
                    WebkitOverflowScrolling: 'touch',
                    paddingBottom: 2,
                  }}
                >
                  {(
                    [
                      ['all', 'All'],
                      ['has-step', 'Has STEP'],
                      ['has-manifest', 'Has Timeline'],
                      ['no-manifest', `Need Timeline${missingManifestKeys.length > 0 ? ` (${missingManifestKeys.length})` : ''}`],
                      ['not-exported', 'Not Exported'],
                      ['needs-update', `Needs Update${needsUpdateKeys.length > 0 ? ` (${needsUpdateKeys.length})` : ''}`],
                      ['walk-clean', `Walk Clean${walkCleanCount > 0 ? ` (${walkCleanCount})` : ''}`],
                      ['walk-issues', `Walk Issues${walkIssuesCount > 0 ? ` (${walkIssuesCount})` : ''}`],
                      ['incomplete', `Incomplete (${incompleteImportCount})`],
                      ['cloud-synced', `Cloud (${cloudSyncedCount})`],
                      ['open', 'Open'],
                      ['errors', 'Errors'],
                    ] as [LibraryFilter, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      style={{
                        ...chipStyle(filter === id),
                        flex: 'none',
                        padding: '5px 10px',
                        fontSize: 12,
                      }}
                      onClick={() => setFilter(id)}
                    >
                      {label}
                    </button>
                  ))}
                  {needsUpdateKeys.length > 0 && connected ? (
                    <button
                      type="button"
                      disabled={job?.state === 'running'}
                      title={`Re-export ${needsUpdateKeys.length} outdated design(s) to current export schema v${CURRENT_DUMP_VERSION}`}
                      onClick={() =>
                        void exportKeys(needsUpdateKeys, {
                          formats: [],
                          walkTimeline: true,
                          overwrite: true,
                        })
                      }
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        flex: 'none',
                        padding: '5px 10px',
                        borderRadius: 999,
                        border: '1px solid rgba(245, 158, 11, 0.55)',
                        background: 'rgba(245, 158, 11, 0.16)',
                        color: '#f59e0b',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: job?.state === 'running' ? 'wait' : 'pointer',
                      }}
                    >
                      <RotateCcw size={11} />
                      Update Outdated ({needsUpdateKeys.length})
                    </button>
                  ) : null}
                </div>
              )}

              <div style={{ display: 'flex', gap: 5, alignItems: 'center', minWidth: 0 }}>
                {!compactMode && (
                  <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value as LibraryFilter)}
                    aria-label="Filter designs"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      padding: '3px 5px',
                      borderRadius: 5,
                      border: `1px solid ${filter !== 'all' ? cssVar('accent-border-strong') : cssVar('border')}`,
                      background: cssVar('input-bg'),
                      color: cssVar('text'),
                      fontSize: 11,
                    }}
                  >
                    <option value="all">Filter: All</option>
                    <option value="has-step">Has STEP</option>
                    <option value="has-manifest">Has Timeline</option>
                    <option value="no-manifest">
                      Need Timeline{missingManifestKeys.length > 0 ? ` (${missingManifestKeys.length})` : ''}
                    </option>
                    <option value="not-exported">Not Exported</option>
                    <option value="needs-update">
                      Needs Update{needsUpdateKeys.length > 0 ? ` (${needsUpdateKeys.length})` : ''}
                    </option>
                    <option value="walk-clean">
                      Walk Clean{walkCleanCount > 0 ? ` (${walkCleanCount})` : ''}
                    </option>
                    <option value="walk-issues">
                      Walk Issues{walkIssuesCount > 0 ? ` (${walkIssuesCount})` : ''}
                    </option>
                    <option value="incomplete">Incomplete ({incompleteImportCount})</option>
                    <option value="cloud-synced">Cloud ({cloudSyncedCount})</option>
                    <option value="open">Open</option>
                    <option value="errors">Errors</option>
                  </select>
                )}

                <select
                  value={projectFilter}
                  onChange={(e) => setProjectFilter(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: compactMode ? '6px 8px' : '3px 5px',
                    borderRadius: 5,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('input-bg'),
                    color: cssVar('text'),
                    fontSize: compactMode ? 12 : 11,
                  }}
                >
                  <option value="all">All Projects ({projects.length})</option>
                  {projects.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>

                <select
                  value={sortBy}
                  onChange={(e) => setSort(e.target.value as LibrarySort)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    padding: compactMode ? '6px 8px' : '3px 5px',
                    borderRadius: 5,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('input-bg'),
                    color: cssVar('text'),
                    fontSize: compactMode ? 12 : 11,
                  }}
                >
                  <option value="name">Sort: Name</option>
                  <option value="created">Sort: Date Created</option>
                  <option value="updated">Sort: Date Updated</option>
                  <option value="step-size">Sort: STEP Size</option>
                  <option value="total-size">Sort: Total Size</option>
                  <option value="body-count">Sort: Bodies</option>
                  <option value="project">Sort: Project</option>
                  <option value="cloud-synced">Sort: Cloud Synced</option>
                </select>

                <button
                  type="button"
                  style={{ ...btnStyle(false), padding: compactMode ? '6px 9px' : '3px 6px', fontSize: 11, flex: 'none' }}
                  onClick={() => setSort(sortBy)}
                  title={`Sort order: ${sortDir === 'asc' ? 'Ascending' : 'Descending'}`}
                >
                  <ArrowDownUp size={11} />
                  {sortDir === 'asc' ? '↑' : '↓'}
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: cssVar('text-muted'), paddingTop: 2 }}>
                <span>
                  {visibleExportedDesigns.length} exported design{visibleExportedDesigns.length === 1 ? '' : 's'}
                  {matchingUnexportedDesigns.length > 0 ? ` · ${matchingUnexportedDesigns.length} in Fusion` : ''}
                </span>
                {selectedKeys.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <button
                      type="button"
                      style={{ ...btnStyle(false), padding: '2px 6px', fontSize: 10.5 }}
                      onClick={clearSelection}
                    >
                      Clear ({selectedKeys.length})
                    </button>
                    <button
                      type="button"
                      style={{ ...btnStyle(false, true), padding: '2px 6px', fontSize: 10.5, gap: 3 }}
                      onClick={() => void deleteDesigns(selectedKeys)}
                    >
                      <Trash2 size={11} />
                      Delete
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Scrollable Design List or Thumbnail Grid */}
            <div
              ref={browserScrollRef}
              className="gcad-scroll"
              onScroll={(e) => {
                const el = e.currentTarget;
                if (renderLimit < visibleExportedDesigns.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
                  setRenderLimit((cur) => Math.min(visibleExportedDesigns.length, cur + 60));
                }
              }}
              style={{ flex: 1, overflowY: 'auto', padding: compactMode ? 10 : 8 }}
            >
              {visibleExportedDesigns.length === 0 && matchingUnexportedDesigns.length === 0 ? (
                <div
                  style={{
                    padding: 24,
                    textAlign: 'center',
                    fontSize: 12.5,
                    color: cssVar('text-muted'),
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 10,
                  }}
                >
                  {cloudAvailable && cloudLoading && allKeys.length === 0 ? (
                    <>
                      <RefreshCw size={22} style={{ color: cssVar('accent') }} />
                      <div>Loading your Pro cloud Fusion library…</div>
                    </>
                  ) : cloudAvailable && cloudError && allKeys.length === 0 ? (
                    <>
                      <div style={{ color: cssVar('danger'), fontWeight: 600 }}>
                        Could not load Cloud Fusion Library
                      </div>
                      <div style={{ fontSize: 12, maxWidth: 320 }}>{cloudError}</div>
                      <button
                        type="button"
                        style={btnStyle(true)}
                        onClick={() => void refreshCloudLibrary()}
                      >
                        <RefreshCw size={13} />
                        Retry Cloud
                      </button>
                    </>
                  ) : allKeys.length === 0 ? (
                    <>
                      <div>
                        {cloudAvailable && !cloudUser
                          ? 'Sign in to view your synced Fusion designs from Cloud, or load a local folder on desktop.'
                          : !cloudAvailable
                            ? 'No Fusion designs loaded yet. Scan with Fusion 360 open, or load a local folder.'
                            : cloudUser && !isProCloud
                              ? 'Cloud Fusion Library requires Pro, or scan from Fusion 360 / load a local folder on desktop.'
                              : 'No Fusion designs loaded yet. Upload designs from your desktop library to Pro Cloud, scan with Fusion 360 open, or load a local folder.'}
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                        {cloudAvailable && !cloudUser && (
                          <button
                            type="button"
                            style={btnStyle(true)}
                            onClick={() => openAuthModal()}
                          >
                            <Cloud size={13} />
                            Sign In
                          </button>
                        )}
                        <button
                          type="button"
                          style={btnStyle(true)}
                          onClick={() => setActiveTab('import')}
                        >
                          <RefreshCw size={13} />
                          Import from Fusion
                        </button>
                        <button
                          type="button"
                          style={btnStyle(false)}
                          onClick={() => setActiveTab('settings')}
                        >
                          <Settings size={13} />
                          Library Settings
                        </button>
                      </div>
                      <div style={{ fontSize: 11.5, color: cssVar('text-muted'), maxWidth: 340, lineHeight: 1.45 }}>
                        Current folder: <code style={{ fontSize: 11, color: cssVar('text') }}>{localLibraryFolderPath}</code>
                      </div>
                    </>
                  ) : !search.trim() && filter === 'all' && projectFilter === 'all' ? (
                    <>
                      <div>
                        No designs exported to your library yet ({allKeys.length} found in Fusion 360).
                      </div>
                      <div style={{ fontSize: 11.5, color: cssVar('text-muted'), maxWidth: 320, lineHeight: 1.45 }}>
                        Export designs from the <strong style={{ color: cssVar('text') }}>Import from Fusion</strong> tab, or search above to find and export any Fusion design on demand.
                      </div>
                      <button
                        type="button"
                        style={btnStyle(true)}
                        onClick={() => setActiveTab('import')}
                      >
                        <RefreshCw size={13} />
                        Open Import from Fusion
                      </button>
                    </>
                  ) : (
                    <>
                      <div>No designs match your current search or filter.</div>
                      <button
                        type="button"
                        style={btnStyle(false)}
                        onClick={() => {
                          setSearch('');
                          setProjectFilter('all');
                          setFilter('all');
                        }}
                      >
                        Reset Filters
                      </button>
                    </>
                  )}
                </div>
              ) : browserView === 'grid' ? (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: compactMode
                      ? viewportSize.w < 500
                        ? 'repeat(2, minmax(0, 1fr))'
                        : 'repeat(auto-fill, minmax(150px, 1fr))'
                      : 'repeat(auto-fill, minmax(156px, 1fr))',
                    gap: compactMode ? 10 : 8,
                  }}
                >
                  {displayedDesigns.map((entry) => {
                    const isActive = activeKey === entry.key;
                    const isChecked = selectedKeys.includes(entry.key);
                    const thumbUrl = thumbs[entry.key];
                    const isCloudSynced = Boolean(cloudDesigns[entry.key]);
                    const isCloudOnly = isCloudSynced && !library.designs[entry.key];
                    const importStatus = importAssessmentFor(entry);
                    const cloudCacheComplete = isLocalCloudCacheComplete(
                      library.designs[entry.key],
                      cloudDesigns[entry.key],
                    );
                    return (
                      <div
                        key={entry.key}
                        data-thumb-key={!thumbUrl ? entry.key : undefined}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setContextMenu({
                            key: entry.key,
                            x: Math.min(e.clientX, Math.max(12, window.innerWidth - 230)),
                            y: Math.min(e.clientY, Math.max(12, window.innerHeight - 230)),
                          });
                        }}
                        onClick={(e) => {
                          if (e.shiftKey || e.ctrlKey || e.metaKey) {
                            e.preventDefault();
                            window.getSelection()?.removeAllRanges();
                          }
                          handleItemSelectionClick(entry.key, {
                            shiftKey: e.shiftKey,
                            ctrlOrMeta: e.ctrlKey || e.metaKey,
                          });
                        }}
                        style={{
                          position: 'relative',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          padding: 8,
                          borderRadius: 8,
                          cursor: 'pointer',
                          userSelect: 'none',
                          border: `1px solid ${
                            isActive
                              ? cssVar('accent-border-strong')
                              : isChecked
                                ? cssVar('accent-border-strong')
                                : importStatus.incomplete
                                  ? `color-mix(in srgb, ${cssVar('palette-construction')} 55%, transparent)`
                                  : cssVar('border')
                          }`,
                          background: isActive ? cssVar('accent-soft') : cssVar('section-bg'),
                        }}
                      >
                        <div style={{ position: 'relative', aspectRatio: '4 / 3', width: '100%' }}>
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleItemSelectionClick(entry.key, {
                                shiftKey: e.shiftKey,
                                ctrlOrMeta: e.ctrlKey || e.metaKey,
                                fromCheckbox: true,
                              });
                            }}
                            onChange={() => {}}
                            style={{ position: 'absolute', top: 6, left: 6, zIndex: 2 }}
                            title="Check item (Shift+Click for range, Ctrl+Click to toggle anywhere on card)"
                          />
                          {isProCloud && !isCloudOnly && unsyncedExportedSet.has(entry.key) ? (
                            <button
                              type="button"
                              disabled={Boolean(cloudSyncJob?.active)}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (cloudSyncJob?.active) return;
                                void syncKeysToCloud([entry.key]);
                              }}
                              title={`Upload "${entry.name}" to Pro Cloud Vault`}
                              style={{
                                position: 'absolute',
                                top: 6,
                                right: 6,
                                zIndex: 3,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                padding: '2px 7px',
                                borderRadius: 999,
                                fontSize: 10,
                                fontWeight: 600,
                                background: 'rgba(15, 23, 42, 0.88)',
                                color: cssVar('palette-construction'),
                                border: `1px solid color-mix(in srgb, ${cssVar('palette-construction')} 55%, transparent)`,
                                cursor: cloudSyncJob?.active ? 'wait' : 'pointer',
                              }}
                            >
                              <Cloud size={10} />
                              Sync
                            </button>
                          ) : (importStatus.incomplete || isCloudSynced) && (
                            <span
                              style={{
                                position: 'absolute',
                                top: 6,
                                right: 6,
                                zIndex: 2,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                padding: '2px 6px',
                                borderRadius: 999,
                                fontSize: 10,
                                fontWeight: 600,
                                background: importStatus.incomplete
                                  ? `color-mix(in srgb, ${cssVar('palette-construction')} 18%, transparent)`
                                  : isCloudOnly
                                    ? 'rgba(15, 23, 42, 0.85)'
                                    : cloudCacheComplete
                                      ? 'rgba(34, 197, 94, 0.14)'
                                      : cssVar('accent-soft'),
                                color: importStatus.incomplete
                                  ? cssVar('palette-construction')
                                  : cloudCacheComplete && !isCloudOnly
                                    ? '#16a34a'
                                    : cssVar('accent'),
                                border: `1px solid ${
                                  importStatus.incomplete
                                    ? `color-mix(in srgb, ${cssVar('palette-construction')} 45%, transparent)`
                                    : cloudCacheComplete && !isCloudOnly
                                      ? 'rgba(34, 197, 94, 0.45)'
                                      : cssVar('accent-border-strong')
                                }`,
                              }}
                              title={
                                importStatus.incomplete
                                  ? importStatus.reasons.join(' · ')
                                  : isCloudOnly
                                    ? 'Stored in Pro Cloud Vault (click to preview cached 3D mesh)'
                                    : cloudCacheComplete
                                      ? 'Fully synced to Pro Cloud Vault'
                                      : 'Cloud vault has this design; local cache is incomplete'
                              }
                            >
                              {importStatus.incomplete ? (
                                <RotateCcw size={10} />
                              ) : (
                                <Cloud size={10} />
                              )}
                              {importStatus.incomplete
                                ? 'Incomplete'
                                : isCloudOnly
                                  ? 'Cloud'
                                  : cloudCacheComplete
                                    ? 'Synced'
                                    : 'Partial'}
                            </span>
                          )}
                          <div
                            style={{
                              width: '100%',
                              height: '100%',
                              borderRadius: 6,
                              background: '#14161b',
                              border: `1px solid ${cssVar('border')}`,
                              overflow: 'hidden',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {thumbUrl ? (
                              <img
                                src={thumbUrl}
                                alt={entry.name}
                                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                              />
                            ) : (
                              <Box
                                size={26}
                                style={{
                                  color: entry.hasStep ? cssVar('accent') : cssVar('text-faint'),
                                }}
                              />
                            )}
                          </div>
                        </div>

                        <div
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={entry.name}
                        >
                          {entry.name}
                        </div>
                        <div
                          style={{
                            fontSize: 10.5,
                            color: cssVar('text-muted'),
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {entry.project || 'Fusion Hub'}
                        </div>
                        <div
                          style={{
                            fontSize: 10,
                            color: entry.created ? cssVar('text-muted') : cssVar('text-faint'),
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={
                            entry.created
                              ? `Created ${new Date(entry.created).toLocaleString()}`
                              : 'Re-scan from Fusion to fetch date created'
                          }
                        >
                          Created {entry.created ? formatShortDate(entry.created) : '—'}
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            gap: 4,
                            fontSize: 10.5,
                            color: entry.hasStep ? cssVar('accent') : cssVar('text-faint'),
                          }}
                        >
                          <span>
                            {entry.hasStep ? formatBytes(entry.stepBytes) : 'Not exported'}
                            {entry.files?.['model.f3d'] ? ' · F3D ✓' : ''}
                          </span>
                          <span>
                            {entry.bodyCount > 0
                              ? `${entry.bodyCount} ${entry.bodyCount === 1 ? 'body' : 'bodies'}`
                              : ''}
                          </span>
                        </div>
                        {importStatus.incomplete && (
                          <button
                            type="button"
                            disabled={isJobRunning || Boolean(cloudSyncJob?.active)}
                            onClick={(e) => {
                              e.stopPropagation();
                              void resumeIncompleteImport(entry.key);
                            }}
                            title={importStatus.reasons.join(' · ')}
                            style={{
                              ...btnStyle(false),
                              height: 26,
                              fontSize: 10.5,
                              width: '100%',
                              justifyContent: 'center',
                              borderColor: `color-mix(in srgb, ${cssVar('palette-construction')} 45%, transparent)`,
                              color: cssVar('palette-construction'),
                              background: `color-mix(in srgb, ${cssVar('palette-construction')} 10%, transparent)`,
                            }}
                          >
                            <RotateCcw size={11} />
                            {importStatus.actionLabel || 'Resume'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                displayedDesigns.map((entry) => {
                  const isActive = activeKey === entry.key;
                  const isChecked = selectedKeys.includes(entry.key);
                  const thumbUrl = thumbs[entry.key];
                  const isCloudSynced = Boolean(cloudDesigns[entry.key]);
                  const isCloudOnly = isCloudSynced && !library.designs[entry.key];
                  const importStatus = importAssessmentFor(entry);
                  const cloudCacheComplete = isLocalCloudCacheComplete(
                    library.designs[entry.key],
                    cloudDesigns[entry.key],
                  );
                  return (
                    <div
                      key={entry.key}
                      data-thumb-key={!thumbUrl ? entry.key : undefined}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setContextMenu({
                          key: entry.key,
                          x: Math.min(e.clientX, Math.max(12, window.innerWidth - 230)),
                          y: Math.min(e.clientY, Math.max(12, window.innerHeight - 230)),
                        });
                      }}
                      onClick={(e) => {
                        if (e.shiftKey || e.ctrlKey || e.metaKey) {
                          e.preventDefault();
                          window.getSelection()?.removeAllRanges();
                        }
                        handleItemSelectionClick(entry.key, {
                          shiftKey: e.shiftKey,
                          ctrlOrMeta: e.ctrlKey || e.metaKey,
                        });
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 9px',
                        marginBottom: 4,
                        borderRadius: 7,
                        cursor: 'pointer',
                        userSelect: 'none',
                        border: `1px solid ${
                          isActive
                            ? cssVar('accent-border-strong')
                            : isChecked
                              ? cssVar('accent-border-strong')
                              : importStatus.incomplete
                                ? `color-mix(in srgb, ${cssVar('palette-construction')} 55%, transparent)`
                                : 'transparent'
                        }`,
                        background: isActive ? cssVar('accent-soft') : cssVar('section-bg'),
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleItemSelectionClick(entry.key, {
                            shiftKey: e.shiftKey,
                            ctrlOrMeta: e.ctrlKey || e.metaKey,
                            fromCheckbox: true,
                          });
                        }}
                        onChange={() => {}}
                        title="Check item (Shift+Click for range, Ctrl+Click anywhere on row)"
                      />

                      <div
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 6,
                          background: '#14161b',
                          border: `1px solid ${cssVar('border')}`,
                          overflow: 'hidden',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flex: 'none',
                        }}
                      >
                        {thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt={entry.name}
                            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                          />
                        ) : (
                          <Box
                            size={18}
                            style={{
                              color: entry.hasStep ? cssVar('accent') : cssVar('text-faint'),
                            }}
                          />
                        )}
                      </div>

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 12.5,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {entry.name}
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: cssVar('text-muted'),
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {entry.project || (entry.isOpen ? 'Open Document' : 'Fusion Hub')}
                          {entry.folder ? ` / ${entry.folder}` : ''}
                        </div>
                        <div style={{ display: 'flex', gap: 5, marginTop: 3, flexWrap: 'wrap', fontSize: 10.5 }}>
                          {entry.hasStep ? (
                            <span style={{ color: cssVar('accent'), fontWeight: 600 }}>
                              STEP {formatBytes(entry.stepBytes)}
                            </span>
                          ) : (
                            <span style={{ color: cssVar('text-faint') }}>
                              Not exported
                              {typeof entry.fileSizeBytes === 'number' && entry.fileSizeBytes > 0
                                ? ` (${formatBytes(entry.fileSizeBytes)})`
                                : ''}
                            </span>
                          )}
                          {entry.files?.['model.f3d'] && (
                            <span
                              style={{ color: cssVar('accent'), fontWeight: 600 }}
                              title={`Full Fusion native archive saved (${formatBytes(entry.files['model.f3d'].size)})`}
                            >
                              · F3D ✓
                            </span>
                          )}
                          {entry.bodyCount > 0 && (
                            <span style={{ color: cssVar('text-muted') }}>
                              · {entry.bodyCount} {entry.bodyCount === 1 ? 'body' : 'bodies'}
                            </span>
                          )}
                          {entry.timelineCount > 0 ? (
                            <span style={{ color: cssVar('text') }}>
                              · {entry.timelineCount} {entry.timelineCount === 1 ? 'step' : 'steps'}
                            </span>
                          ) : entry.hasManifest ? (
                            <span style={{ color: cssVar('text') }}>· Timeline</span>
                          ) : null}
                          {Array.isArray(entry.sizeMm) && entry.sizeMm.length === 3 && (
                            <span
                              style={{ color: cssVar('text-muted') }}
                              title="Overall 3D bounding box (X × Y × Z mm)"
                            >
                              · {Math.round(entry.sizeMm[0])}×{Math.round(entry.sizeMm[1])}×{Math.round(entry.sizeMm[2])} mm
                            </span>
                          )}
                          <span
                            style={{ color: entry.created ? cssVar('text-muted') : cssVar('text-faint') }}
                            title={
                              entry.created
                                ? `Created ${new Date(entry.created).toLocaleString()}`
                                : 'Re-scan from Fusion to fetch date created'
                            }
                          >
                            · Created {entry.created ? formatShortDate(entry.created) : '—'}
                          </span>
                          {isProCloud && !isCloudOnly && unsyncedExportedSet.has(entry.key) && (
                            <button
                              type="button"
                              disabled={Boolean(cloudSyncJob?.active)}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (cloudSyncJob?.active) return;
                                void syncKeysToCloud([entry.key]);
                              }}
                              title={`Upload "${entry.name}" to Pro Cloud Vault`}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                padding: '0 6px',
                                borderRadius: 4,
                                background: `color-mix(in srgb, ${cssVar('palette-construction')} 16%, transparent)`,
                                border: `1px solid color-mix(in srgb, ${cssVar('palette-construction')} 45%, transparent)`,
                                color: cssVar('palette-construction'),
                                fontSize: 10.5,
                                fontWeight: 600,
                                cursor: cloudSyncJob?.active ? 'wait' : 'pointer',
                              }}
                            >
                              <Cloud size={9} />
                              Sync
                            </button>
                          )}
                          {(entry.needsUpdate || isDumpOutdated(entry)) && (
                            <button
                              type="button"
                              disabled={!connected || job?.state === 'running'}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!connected || job?.state === 'running') return;
                                void exportKeys([entry.key], {
                                  formats: [],
                                  walkTimeline: true,
                                  overwrite: true,
                                });
                              }}
                              title={
                                connected
                                  ? isDumpOutdated(entry)
                                    ? `Click to re-export "${entry.name}" to schema v${CURRENT_DUMP_VERSION}`
                                    : `Click to re-export "${entry.name}" (updated in Fusion v${entry.version})`
                                  : 'Connect Kerno Bridge to update this export'
                              }
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                padding: '0 6px',
                                borderRadius: 4,
                                background: 'rgba(245, 158, 11, 0.16)',
                                border: '1px solid rgba(245, 158, 11, 0.45)',
                                color: '#f59e0b',
                                fontSize: 10.5,
                                fontWeight: 600,
                                cursor: connected && job?.state !== 'running' ? 'pointer' : 'default',
                              }}
                            >
                              <RotateCcw size={9} />
                              {isDumpOutdated(entry) ? `Needs update (v${CURRENT_DUMP_VERSION})` : `Updated in Fusion (v${entry.version})`}
                            </button>
                          )}
                          {entry.lastError && (
                            <span style={{ color: cssVar('danger') }}>· Error</span>
                          )}
                          {(() => {
                            const wr = walkResults[entry.key];
                            if (!wr) return null;
                            if (wr.status === 'clean') {
                              const pctStr =
                                wr.minMatchPct != null
                                  ? ` · ${wr.minMatchPct >= 99.95 ? '100%' : `${wr.minMatchPct.toFixed(1)}%`}`
                                  : '';
                              return (
                                <span
                                  title={`Walked cleanly: ${wr.applied}/${wr.total} steps, 0 warnings, 0 errors${pctStr}`}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 3,
                                    padding: '0 6px',
                                    borderRadius: 4,
                                    background: 'rgba(34, 197, 94, 0.16)',
                                    border: '1px solid rgba(34, 197, 94, 0.45)',
                                    color: '#22c55e',
                                    fontSize: 10.5,
                                    fontWeight: 600,
                                  }}
                                >
                                  ✓ Walk{pctStr || ' 100%'}
                                </span>
                              );
                            }
                            if (wr.status === 'warnings') {
                              const parts: string[] = [];
                              if (wr.warnings > 0) parts.push(`${wr.warnings} warn`);
                              if (wr.unsupported > 0) parts.push(`${wr.unsupported} skip`);
                              return (
                                <span
                                  title={`Walked ${wr.applied}/${wr.total} steps (${parts.join(', ')})`}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 3,
                                    padding: '0 6px',
                                    borderRadius: 4,
                                    background: 'rgba(245, 158, 11, 0.16)',
                                    border: '1px solid rgba(245, 158, 11, 0.45)',
                                    color: '#f59e0b',
                                    fontSize: 10.5,
                                    fontWeight: 600,
                                  }}
                                >
                                  ⚠ Walk · {parts.join(', ')}
                                </span>
                              );
                            }
                            return (
                              <span
                                title={
                                  wr.errorMessage
                                    ? `Step ${wr.errorStep ?? '?'}: ${wr.errorMessage}`
                                    : `Walk failed at Step ${wr.errorStep ?? '?'}`
                                }
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 3,
                                  padding: '0 6px',
                                  borderRadius: 4,
                                  background: 'rgba(239, 68, 68, 0.16)',
                                  border: '1px solid rgba(239, 68, 68, 0.45)',
                                  color: '#ef4444',
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                }}
                              >
                                ✕ Walk Err{wr.errorStep ? ` (Step ${wr.errorStep})` : ''}
                              </span>
                            );
                          })()}
                          {importStatus.incomplete && (
                            <span
                              style={{ color: cssVar('palette-construction'), fontWeight: 600 }}
                              title={importStatus.reasons.join(' · ')}
                            >
                              · Incomplete
                            </span>
                          )}
                          {isCloudSynced && !importStatus.incomplete && (
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 3,
                                color:
                                  cloudCacheComplete && !isCloudOnly
                                    ? '#16a34a'
                                    : cssVar('accent'),
                                fontWeight: 600,
                              }}
                              title={
                                isCloudOnly
                                  ? 'Stored in Cloud Vault (click to preview, or download offline)'
                                  : cloudCacheComplete
                                    ? 'Fully synced to Pro Cloud Vault'
                                    : 'Cloud vault has this design; local cache is incomplete'
                              }
                            >
                              · <Cloud size={10} />{' '}
                              {isCloudOnly ? 'In Cloud' : cloudCacheComplete ? 'Synced' : 'Partial'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div style={{ textAlign: 'right', fontSize: 11, color: cssVar('text-muted'), flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                        <div>{entry.totalBytes > 0 ? formatBytes(entry.totalBytes) : '—'}</div>
                        {(importStatus.incomplete || entry.lastError) && (
                          <button
                            type="button"
                            disabled={
                              isJobRunning ||
                              Boolean(cloudSyncJob?.active) ||
                              (importStatus.action === 'export' && !connected && !cloudDesigns[entry.key])
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              void resumeIncompleteImport(entry.key);
                            }}
                            style={{
                              border: `1px solid ${
                                entry.lastError && !importStatus.incomplete
                                  ? cssVar('danger-border')
                                  : `color-mix(in srgb, ${cssVar('palette-construction')} 45%, transparent)`
                              }`,
                              background:
                                entry.lastError && !importStatus.incomplete
                                  ? cssVar('danger-soft')
                                  : `color-mix(in srgb, ${cssVar('palette-construction')} 12%, transparent)`,
                              color:
                                entry.lastError && !importStatus.incomplete
                                  ? cssVar('danger')
                                  : cssVar('palette-construction'),
                              borderRadius: 4,
                              padding: '1px 6px',
                              fontSize: 10.5,
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                            }}
                            title={
                              importStatus.incomplete
                                ? importStatus.reasons.join(' · ')
                                : 'Retry exporting this design'
                            }
                          >
                            <RotateCcw size={10} />
                            {importStatus.actionLabel || 'Retry'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {renderLimit < visibleExportedDesigns.length && (
                <div style={{ padding: '10px 0', textAlign: 'center' }}>
                  <button
                    type="button"
                    style={btnStyle(false)}
                    onClick={() => setRenderLimit((cur) => Math.min(visibleExportedDesigns.length, cur + 80))}
                  >
                    Show more ({visibleExportedDesigns.length - renderLimit} remaining)
                  </button>
                </div>
              )}

              {/* Hybrid search results: un-exported Fusion designs matching the current search */}
              {matchingUnexportedDesigns.length > 0 && (
                <div style={{ marginTop: 14, paddingTop: 10, borderTop: `1px solid ${cssVar('border')}` }}>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: cssVar('text-muted'),
                      marginBottom: 6,
                      padding: '0 4px',
                    }}
                  >
                    Also in Fusion 360 (not imported yet — {matchingUnexportedDesigns.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {matchingUnexportedDesigns.map((entry) => (
                      <div
                        key={entry.key}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          padding: '6px 9px',
                          borderRadius: 7,
                          border: `1px dashed ${cssVar('border')}`,
                          background: cssVar('section-bg'),
                        }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: cssVar('text'),
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {entry.name}
                          </div>
                          <div
                            style={{
                              fontSize: 10.5,
                              color: cssVar('text-muted'),
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {[entry.project, entry.folderPath || entry.folder].filter(Boolean).join(' / ') || 'Fusion 360'}
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flex: 'none' }}>
                          <button
                            type="button"
                            aria-label={`Open ${entry.name} in Fusion 360`}
                            disabled={!connected || isJobRunning}
                            onClick={() => void openInFusionApp(entry.key)}
                            title={
                              connected
                                ? `Open "${entry.name}" in Fusion 360`
                                : 'Connect Kerno Bridge to open in Fusion 360'
                            }
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              width: 24,
                              height: 24,
                              borderRadius: 5,
                              border: `1px solid ${cssVar('border')}`,
                              background: cssVar('chrome'),
                              color: cssVar('text-muted'),
                              cursor: !connected || isJobRunning ? 'not-allowed' : 'pointer',
                              opacity: !connected || isJobRunning ? 0.45 : 1,
                              padding: 0,
                              flex: 'none',
                            }}
                          >
                            <ExternalLink size={12} />
                          </button>
                          <button
                            type="button"
                            disabled={!connected || isJobRunning}
                            style={{ ...btnStyle(true), padding: '3px 8px', fontSize: 11, flex: 'none' }}
                            onClick={() => void exportKeys([entry.key])}
                            title={
                              connected
                                ? `Import "${entry.name}" from Fusion 360 into Kerno`
                                : 'Connect Kerno Bridge to import'
                            }
                          >
                            <Download size={11} />
                            Import
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Left Pane Resizer */}
          {!compactMode && (
          <div
            className="gcad-flib-resizer"
            onPointerDown={startResizeLeft}
            style={{
              width: 7,
              cursor: 'col-resize',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderLeft: `1px solid ${cssVar('border')}`,
              flex: 'none',
            }}
            title="Drag to resize design browser"
          >
            <div style={{ width: 2, height: 36, borderRadius: 1, background: cssVar('border') }} />
          </div>
          )}

          {/* CENTER PANE: Interactive 3D STEP Viewer + Quick Actions */}
          <section
            style={{
              flex: 1,
              minWidth: compactMode ? 0 : 260,
              display: showPreviewPane ? 'flex' : 'none',
              flexDirection: 'column',
              minHeight: 0,
              padding: compactMode ? '8px 10px' : '8px 14px 12px',
              gap: compactMode ? 8 : 8,
              background: cssVar('app-bg'),
            }}
          >
            {!activeEntry ? (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: cssVar('text-muted'),
                  gap: 10,
                  fontSize: 13,
                  textAlign: 'center',
                  padding: 16,
                }}
              >
                <Boxes size={36} style={{ opacity: 0.45 }} />
                <div>
                  Select any Fusion design{singlePane ? '' : ' on the left'} to inspect its 3D STEP, bodies, file sizes, and timeline.
                </div>
                {singlePane && (
                  <button
                    type="button"
                    style={btnStyle(true)}
                    onClick={() => setMobileTab('browse')}
                  >
                    <ArrowLeft size={14} />
                    Browse Designs
                  </button>
                )}
              </div>
            ) : (
              <>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: compactMode ? 8 : 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: '1 1 200px' }}>
                    {singlePane && (
                      <button
                        type="button"
                        style={{ ...btnStyle(false), padding: '6px 9px', flex: 'none' }}
                        onClick={() => setMobileTab('browse')}
                        title="Back to design list"
                        aria-label="Back to design list"
                      >
                        <ArrowLeft size={14} />
                      </button>
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: compactMode ? 17 : 19,
                            fontWeight: 700,
                            lineHeight: 1.2,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {activeEntry.name}
                        </div>
                        <button
                          type="button"
                          aria-label="Open in Fusion 360"
                          title={connected ? `Open "${activeEntry.name}" in Fusion 360` : 'Connect Kerno Bridge to open in Fusion 360'}
                          disabled={!connected || isJobRunning}
                          onClick={() => void openInFusionApp(activeEntry.key)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: 20,
                            height: 20,
                            borderRadius: 5,
                            border: `1px solid ${cssVar('border')}`,
                            background: cssVar('chrome'),
                            color: cssVar('text-muted'),
                            cursor: !connected || isJobRunning ? 'not-allowed' : 'pointer',
                            opacity: !connected || isJobRunning ? 0.45 : 1,
                            padding: 0,
                            flex: 'none',
                          }}
                        >
                          <ExternalLink size={11} />
                        </button>
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: cssVar('text-muted'),
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {activeEntry.folderPath || activeEntry.project || 'Fusion Design'}
                        {activeEntry.version ? ` · v${activeEntry.version}` : ''}
                        {activeEntry.bodyCount > 0 || activeEntry.sketchCount > 0
                          ? ` · ${activeEntry.bodyCount}b · ${activeEntry.sketchCount}sk · ${activeEntry.featureCount}feat`
                          : ''}
                        {activeEntry.created ? ` · Created ${formatShortDate(activeEntry.created)}` : ''}
                        {activeEntry.updated ? ` · Updated ${formatShortDate(activeEntry.updated)}` : ''}
                      </div>
                    </div>
                  </div>

                  {activeImportStatus?.incomplete && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        flexWrap: 'wrap',
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: `1px solid color-mix(in srgb, ${cssVar('palette-construction')} 45%, transparent)`,
                        background: `color-mix(in srgb, ${cssVar('palette-construction')} 10%, transparent)`,
                        color: cssVar('palette-construction'),
                        fontSize: 12,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: '1 1 180px' }}>
                        <div style={{ fontWeight: 700 }}>Import incomplete</div>
                        <div style={{ opacity: 0.9, marginTop: 2 }}>
                          {activeImportStatus.reasons[0]}
                          {activeImportStatus.reasons.length > 1
                            ? ` (+${activeImportStatus.reasons.length - 1} more)`
                            : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={isJobRunning || Boolean(cloudSyncJob?.active)}
                        onClick={() => void resumeIncompleteImport(activeEntry.key)}
                        style={{
                          ...btnStyle(false),
                          borderColor: `color-mix(in srgb, ${cssVar('palette-construction')} 50%, transparent)`,
                          color: cssVar('palette-construction'),
                          background: cssVar('surface-solid'),
                        }}
                        title={activeImportStatus.reasons.join(' · ')}
                      >
                        <RotateCcw size={13} />
                        {activeImportStatus.actionLabel || 'Resume'}
                      </button>
                    </div>
                  )}

                  <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                    {activeEntry.hasStep ? (
                      <>
                        <button
                          type="button"
                          style={{ ...btnStyle(true), padding: '4px 10px', fontSize: 11.5 }}
                          onClick={() =>
                            void createNewDesignWithVisible(
                              activeEntry.key,
                              visibleSolidIndicesForImport,
                            )
                          }
                          title={`Create a new Kerno design from the visible STEP bodies of "${activeEntry.name}"`}
                        >
                          <Plus size={13} />
                          New Design Visible
                          {activeSolids && visibleSolidIndicesForImport
                            ? ` ${visibleSolidIndicesForImport.length}/${activeSolids.length}`
                            : ''}
                        </button>
                        <button
                          type="button"
                          style={{ ...btnStyle(false), padding: '4px 10px', fontSize: 11.5 }}
                          onClick={() =>
                            void createNewDesignWithVisible(activeEntry.key, undefined)
                          }
                          title={`Create a new Kerno design with all STEP bodies of "${activeEntry.name}"`}
                        >
                          <Plus size={13} />
                          New Design All Bodies
                        </button>
                      </>
                    ) : (
                      (activeEntry.hasManifest || Boolean(library.designs[activeEntry.key])) && (
                        <button
                          type="button"
                          style={{ ...btnStyle(true), padding: '4px 9px', fontSize: 11.5 }}
                          disabled={isJobRunning && !activeEntry.hasManifest}
                          onClick={() => void openInFusionImport(activeEntry.key)}
                          title={
                            activeEntry.hasManifest
                              ? `Create a new design named "${activeEntry.name}" using timeline walk`
                              : `Walk "${activeEntry.name}" from Fusion and open Sketch Walker`
                          }
                        >
                          <GitBranch size={13} />
                          Timeline Walk{activeEntry.hasManifest ? '' : ' (Walk)'}
                        </button>
                      )
                    )}

                    <div
                      style={{ position: 'relative' }}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        style={{ ...btnStyle(false), padding: '4px 8px', fontSize: 11.5 }}
                        aria-expanded={openCenterMoreMenu}
                        onClick={() => {
                          setOpenHeaderDlMenu(false);
                          setOpenCenterMoreMenu((v) => !v);
                        }}
                        title="Add to active design, timeline walk, and more actions"
                      >
                        More
                        <ChevronDown size={12} />
                      </button>
                      {openCenterMoreMenu && (
                        <div
                          role="menu"
                          style={{
                            position: 'absolute',
                            top: 'calc(100% + 4px)',
                            right: 0,
                            zIndex: 45,
                            minWidth: 255,
                            background: cssVar('surface-solid'),
                            border: `1px solid ${cssVar('border-strong')}`,
                            borderRadius: 8,
                            boxShadow: cssVar('shadow'),
                            padding: 4,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 2,
                          }}
                        >
                          {activeEntry.hasStep && (
                            <>
                              <button
                                type="button"
                                role="menuitem"
                                style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                                onClick={() => {
                                  setOpenCenterMoreMenu(false);
                                  void insertStepIntoWorkspace(
                                    activeEntry.key,
                                    visibleSolidIndicesForImport,
                                  );
                                }}
                              >
                                <Layers size={13} />
                                Add Visible to &ldquo;{activeWorkspaceDesignName}&rdquo;
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                                onClick={() => {
                                  setOpenCenterMoreMenu(false);
                                  void insertStepIntoWorkspace(activeEntry.key, undefined);
                                }}
                              >
                                <Layers size={13} />
                                Add All Bodies to &ldquo;{activeWorkspaceDesignName}&rdquo;
                              </button>
                              <div style={{ height: 1, background: cssVar('border'), margin: '3px 4px' }} />
                            </>
                          )}
                          {activeEntry.hasStep && (
                            <>
                              <button
                                type="button"
                                style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                                onClick={() => {
                                  setOpenCenterMoreMenu(false);
                                  void createNewDesignWithVisible(activeEntry.key);
                                }}
                                title={`Create a new design named "${activeEntry.name}" with all solid bodies`}
                              >
                                <Plus size={13} />
                                New Design (All Solids)
                              </button>
                              <button
                                type="button"
                                style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                                onClick={() => {
                                  setOpenCenterMoreMenu(false);
                                  void insertStepIntoWorkspace(activeEntry.key);
                                }}
                                title={`Insert all bodies directly into "${activeWorkspaceDesignName}"`}
                              >
                                <Layers size={13} />
                                {`Add All to "${activeWorkspaceDesignName}"`}
                              </button>
                            </>
                          )}
                          {(activeEntry.hasManifest || Boolean(library.designs[activeEntry.key])) && (
                            <button
                              type="button"
                              style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                              disabled={isJobRunning && !activeEntry.hasManifest}
                              onClick={() => {
                                setOpenCenterMoreMenu(false);
                                void openInFusionImport(activeEntry.key);
                              }}
                            >
                              <GitBranch size={13} />
                              New Design Timeline Walk{activeEntry.hasManifest ? '' : ' (Walk)'}
                            </button>
                          )}
                          {activeSolids &&
                            activeSolids.some((s) => s.faces.length > 0 || s.edges.length > 0) && (
                            <button
                              type="button"
                              style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                              disabled={savingShot}
                              onClick={() => {
                                setOpenCenterMoreMenu(false);
                                void handleCaptureScreenshot();
                              }}
                            >
                              <Camera size={13} />
                              {savingShot ? 'Saving Screenshot…' : 'Save Screenshot'}
                            </button>
                          )}
                          {isProCloud && (
                            <button
                              type="button"
                              style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                              disabled={Boolean(cloudSyncJob?.active)}
                              onClick={() => {
                                setOpenCenterMoreMenu(false);
                                if (!library.designs[activeEntry.key] && cloudDesigns[activeEntry.key]) {
                                  void downloadKeysFromCloud([activeEntry.key]);
                                } else {
                                  void syncKeysToCloud([activeEntry.key]);
                                }
                              }}
                            >
                              <Cloud size={13} />
                              {!library.designs[activeEntry.key] && cloudDesigns[activeEntry.key]
                                ? 'Download Offline from Cloud'
                                : cloudDesigns[activeEntry.key]
                                  ? 'Re-sync to Cloud'
                                  : 'Sync to Cloud'}
                            </button>
                          )}
                          {(!compactMode || connected) && (
                            activeEntry.lastError ? (
                              <button
                                type="button"
                                style={{ ...btnStyle(false, true), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                                disabled={isJobRunning}
                                onClick={() => {
                                  setOpenCenterMoreMenu(false);
                                  void exportKeys([activeEntry.key], { overwrite: true });
                                }}
                              >
                                <RotateCcw size={13} />
                                Retry Export
                              </button>
                            ) : (activeEntry.hasStep || fileEntries.length > 0) && (
                              <button
                                type="button"
                                style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                                disabled={isJobRunning}
                                onClick={() => {
                                  setOpenCenterMoreMenu(false);
                                  void exportKeys([activeEntry.key], {
                                    formats,
                                    walkTimeline,
                                    overwrite: true,
                                  });
                                }}
                              >
                                <RotateCcw size={13} />
                                Re-export
                              </button>
                            )
                          )}
                          {connected && (
                            <button
                              type="button"
                              style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                              onClick={() => {
                                setOpenCenterMoreMenu(false);
                                void openInFusionApp(activeEntry.key);
                              }}
                            >
                              <ExternalLink size={13} />
                              Open in Fusion
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    flex: 1,
                    minHeight: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    ...cardStyle,
                    padding: 12,
                    gap: 8,
                  }}
                >
                  {(() => {
                    const hasAnyRenderedSolid = Boolean(
                      activeSolids?.some((s) => s.faces.length > 0 || s.edges.length > 0),
                    );
                    const pct = Math.max(0, Math.min(100, previewProgress?.percent ?? 8));
                    const progressText =
                      previewProgress?.phase === 'parsing'
                        ? previewProgress.currentName || 'Parsing STEP geometry…'
                        : previewProgress?.phase === 'lazy_body'
                          ? `Loading hidden body ${previewProgress.done + 1}/${Math.max(1, previewProgress.total)}${previewProgress.currentName ? `: ${previewProgress.currentName}` : '…'}`
                          : previewProgress?.phase === 'tessellating'
                            ? `Tessellating body ${Math.min(previewProgress.done + 1, Math.max(1, previewProgress.total))}/${Math.max(1, previewProgress.total)}${previewProgress.currentName ? `: ${previewProgress.currentName}` : '…'}`
                            : 'Tessellating STEP geometry for 3D preview…';

                    if (previewLoading && !hasAnyRenderedSolid) {
                      return (
                        <div
                          style={{
                            flex: 1,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 12,
                            padding: 24,
                            color: cssVar('text-muted'),
                          }}
                        >
                          <div style={{ fontSize: 13, fontWeight: 500, color: cssVar('text'), textAlign: 'center' }}>
                            {progressText}
                          </div>
                          <div
                            style={{
                              width: '100%',
                              maxWidth: 360,
                              height: 8,
                              borderRadius: 999,
                              background: cssVar('surface-solid'),
                              border: `1px solid ${cssVar('border')}`,
                              overflow: 'hidden',
                            }}
                          >
                            <div
                              style={{
                                width: `${pct}%`,
                                height: '100%',
                                background: cssVar('accent'),
                                transition: 'width 160ms ease-out',
                              }}
                            />
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11.5 }}>
                            <span>{pct}%</span>
                            <button
                              type="button"
                              style={{ ...btnStyle(false), padding: '3px 10px', fontSize: 11.5 }}
                              onClick={() => cancelPreview()}
                            >
                              <Square size={11} />
                              Stop Preview
                            </button>
                          </div>
                        </div>
                      );
                    }

                    if (activeSolids) {
                      return (
                        <>
                          {previewLoading && (
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 10,
                                padding: '6px 10px',
                                borderRadius: 6,
                                background: cssVar('surface-solid'),
                                border: `1px solid ${cssVar('border')}`,
                                fontSize: 11.5,
                                flex: 'none',
                              }}
                            >
                              <span
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                  color: cssVar('text'),
                                }}
                                title={progressText}
                              >
                                {progressText}
                              </span>
                              <div
                                style={{
                                  width: 110,
                                  height: 6,
                                  borderRadius: 999,
                                  background: cssVar('section-bg'),
                                  border: `1px solid ${cssVar('border')}`,
                                  overflow: 'hidden',
                                  flex: 'none',
                                }}
                              >
                                <div
                                  style={{
                                    width: `${pct}%`,
                                    height: '100%',
                                    background: cssVar('accent'),
                                    transition: 'width 160ms ease-out',
                                  }}
                                />
                              </div>
                              <span style={{ color: cssVar('text-muted'), fontSize: 11, flex: 'none' }}>
                                {pct}%
                              </span>
                              <button
                                type="button"
                                style={{ ...btnStyle(false), padding: '2px 7px', fontSize: 11 }}
                                onClick={() => cancelPreview()}
                              >
                                <Square size={10} />
                                Stop
                              </button>
                            </div>
                          )}
                          {!previewLoading && !hasAnyRenderedSolid ? (
                            <div
                              style={{
                                flex: 1,
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 8,
                                color: cssVar('text-muted'),
                                textAlign: 'center',
                                padding: 24,
                                fontSize: 13,
                              }}
                            >
                              <EyeOff size={32} style={{ opacity: 0.45 }} />
                              <div>
                                All bodies start hidden in Fusion — click the Eye icon on any body on the right to load &amp; view it.
                              </div>
                            </div>
                          ) : (
                            <Part3dPreview
                              solids={activeSolids}
                              designKey={activeEntry.key}
                              canvasRef={canvasRef}
                              fillHeight
                              highlightedSolidIndex={highlightedSolidIndex}
                              hiddenSolidIndices={hiddenSolidIndices}
                              onSelectSolid={(solidIdx) => {
                                if (solidIdx === null) {
                                  setSelectedBodyIdx(null);
                                  return;
                                }
                                const bIdx = bodySolidIndices.indexOf(solidIdx);
                                if (bIdx >= 0) {
                                  setSelectedBodyIdx(bIdx);
                                  bodyRowRefs.current[bIdx]?.scrollIntoView({
                                    block: 'nearest',
                                    behavior: 'smooth',
                                  });
                                }
                              }}
                            />
                          )}
                        </>
                      );
                    }

                    if (previewError) {
                      return (
                        <div
                          style={{
                            flex: 1,
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 10,
                            color: cssVar('danger'),
                            fontSize: 12.5,
                            textAlign: 'center',
                            padding: 20,
                            maxWidth: 460,
                            margin: '0 auto',
                          }}
                        >
                          <div>Could not render STEP preview: {previewError}</div>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                            {!connected && (
                              <button
                                type="button"
                                style={btnStyle(true)}
                                onClick={() => void connect().then((ok) => { if (ok) void selectDesign(activeEntry.key); })}
                              >
                                <Plug size={14} />
                                Reconnect Bridge &amp; Retry
                              </button>
                            )}
                            <button
                              type="button"
                              style={btnStyle(false)}
                              onClick={handlePickLocalFolder}
                            >
                              <FolderOpen size={14} />
                              {canLinkFolder ? 'Use Local Folder…' : 'Load Local Folder…'}
                            </button>
                            <button
                              type="button"
                              style={btnStyle(false)}
                              onClick={() => void downloadFile(activeEntry.key, 'model.step')}
                            >
                              <Download size={14} />
                              Download STEP Anyway
                            </button>
                          </div>
                        </div>
                      );
                    }

                    return null;
                  })()}
                  {!previewLoading && !activeSolids && !previewError && (
                    <div
                      style={{
                        flex: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 12,
                        color: cssVar('text-muted'),
                        textAlign: 'center',
                        padding: 24,
                      }}
                    >
                      <Box size={40} style={{ opacity: 0.4 }} />
                      <div style={{ fontSize: 13, maxWidth: 380 }}>
                        No STEP file has been exported for <strong>{activeEntry.name}</strong> yet.
                        Run a spot export to pull its STEP, body list, and file sizes onto your PC.
                      </div>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                        <button
                          type="button"
                          style={btnStyle(true)}
                          disabled={isJobRunning}
                          onClick={() =>
                            void exportKeys([activeEntry.key], {
                              formats: ['step'],
                              walkTimeline: false,
                              overwrite: true,
                            })
                          }
                        >
                          <Play size={14} />
                          Spot Export STEP + Info
                        </button>
                        <button
                          type="button"
                          style={btnStyle(false)}
                          disabled={isJobRunning}
                          onClick={() =>
                            void exportKeys([activeEntry.key], {
                              formats,
                              walkTimeline: true,
                              overwrite: true,
                            })
                          }
                        >
                          <GitBranch size={14} />
                          Export Formats + Walk Timeline
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>

          {/* Right Pane Resizer */}
          {!compactMode && (
          <div
            className="gcad-flib-resizer"
            onPointerDown={startResizeRight}
            style={{
              width: 7,
              cursor: 'col-resize',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              borderRight: `1px solid ${cssVar('border')}`,
              flex: 'none',
            }}
            title="Drag to resize inspector"
          >
            <div style={{ width: 2, height: 36, borderRadius: 1, background: cssVar('border') }} />
          </div>
          )}

          {/* RIGHT PANE: Sizes, Saved Files, Timeline Pull, Bodies & Parameters */}
          <aside
            ref={rightPaneRef}
            className="gcad-scroll"
            style={{
              width: compactMode ? (isTwoPaneSplit ? undefined : '100%') : rightWidth,
              flex: compactMode ? 1 : 'none',
              display: showDetailsPane ? 'flex' : 'none',
              flexDirection: 'column',
              minWidth: 0,
              minHeight: 0,
              overflowY: 'auto',
              background: cssVar('surface'),
              padding: compactMode ? 12 : 12,
              gap: 12,
            }}
          >
            {!activeEntry ? (
              compactMode && (
                <div
                  style={{
                    flex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: cssVar('text-muted'),
                    gap: 10,
                    fontSize: 13,
                    textAlign: 'center',
                    padding: 20,
                  }}
                >
                  <div>Select a design to view saved files, dimensions, bodies, and parameters.</div>
                  {singlePane && (
                    <button
                      type="button"
                      style={btnStyle(true)}
                      onClick={() => setMobileTab('browse')}
                    >
                      <ArrowLeft size={14} />
                      Browse Designs
                    </button>
                  )}
                </div>
              )
            ) : (
              <>
                <div style={{ ...cardStyle, padding: 10 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: cssVar('text-muted'), marginBottom: 2 }}>
                    PARAMETRIC REBUILD
                  </div>
                  <div style={{ fontSize: 11, color: cssVar('text-faint'), marginBottom: 8, lineHeight: 1.35 }}>
                    Recreate this design&apos;s sketches and timeline history step by step in Kerno.
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 }}>
                    <button
                      type="button"
                      style={{
                        ...btnStyle(true),
                        flex: 1,
                        minWidth: 0,
                        justifyContent: 'center',
                        padding: '5px 9px',
                        fontSize: 11.5,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      disabled={isJobRunning && !activeEntry.hasManifest}
                      onClick={() => void openInFusionImport(activeEntry.key)}
                      title="Open this design in the Sketch Walker to rebuild sketches and solids step by step"
                    >
                      <Play size={13} style={{ flex: 'none' }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {activeEntry.hasManifest || activeEntry.hasDump ? 'Open in Sketch Walker' : 'Walk in Sketch Walker'}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Collapsible File Sizes Card */}
                <div style={cardStyle}>
                  <div
                    onClick={() => {
                      const next = !showStorageCard;
                      setShowStorageCard(next);
                      try {
                        window.localStorage.setItem('gcad.fusionLib.showStorage', next ? '1' : '0');
                      } catch {
                        // ignore
                      }
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      cursor: 'pointer',
                      userSelect: 'none',
                      marginBottom: showStorageCard ? 8 : 0,
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: cssVar('text-muted'),
                        }}
                      >
                        {showStorageCard ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <span>FILES</span>
                      </div>
                      <div
                        style={{
                          fontSize: 10.5,
                          color: cssVar('text-faint'),
                          marginTop: 2,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {fileEntries.length > 0
                          ? `${fileEntries.length} file${fileEntries.length === 1 ? '' : 's'} · ${formatBytes(activeEntry.totalBytes || 0)}`
                          : 'No files saved yet'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 5, alignItems: 'center', flex: 'none' }}>
                      {activeEntry.hasStep && f3dFileSize === 0 && (
                        <button
                          type="button"
                          style={{ ...btnStyle(false), padding: '4px 8px', fontSize: 11 }}
                          disabled={isJobRunning}
                          onClick={(e) => {
                            e.stopPropagation();
                            void exportKeys([activeEntry.key], {
                              formats: ['f3d'],
                              walkTimeline: false,
                              overwrite: false,
                            });
                          }}
                          title="Pull the native .f3d Fusion archive backup for this design"
                        >
                          <Plus size={12} />
                          Pull .f3d
                        </button>
                      )}
                    </div>
                  </div>
                  {showStorageCard && fileEntries.length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        borderTop: `1px solid ${cssVar('border')}`,
                        paddingTop: 8,
                      }}
                    >
                      {fileEntries.map((f) => (
                        <div
                          key={f.filename}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            fontSize: 11.5,
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                            <Check size={11} style={{ color: cssVar('accent'), flex: 'none' }} />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {f.filename}
                            </span>
                          </span>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none' }}>
                            <span style={{ color: cssVar('text-muted'), fontSize: 11 }}>{formatBytes(f.size)}</span>
                            <button
                              type="button"
                              aria-label={`Download ${f.filename}`}
                              title={`Download ${f.filename}`}
                              onClick={() => void downloadFile(activeEntry.key, f.filename)}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: 22,
                                height: 22,
                                borderRadius: 5,
                                border: `1px solid ${cssVar('border')}`,
                                background: cssVar('chrome'),
                                color: cssVar('text-muted'),
                                cursor: 'pointer',
                                padding: 0,
                              }}
                            >
                              <Download size={11} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Collapsible 2D Sketch Previews */}
                <FusionSketchesCard
                  designKey={activeEntry.key}
                  hasDump={activeEntry.hasDump}
                  hasManifest={activeEntry.hasManifest}
                  cardStyle={cardStyle}
                />

                {/* Bodies Breakdown (Mini Previews, Sort, Glow-Only Click, Show/Hide, Isolate, Import, Download .STEP/.STL) */}
                {activeMeta?.bodies && activeMeta.bodies.length > 0 && (() => {
                  const bodies = activeMeta.bodies;
                  const hiddenInFusionCount = bodies.filter((b) => b.visible === false).length;
                  const missingFromOldStep =
                    activeEntry.hasStep && hiddenInFusionCount > 0 && !stepIncludesAllBodies;
                  const unrenderedHiddenSolidIndices = activeEntry.hasStep
                    ? bodies
                        .map((b, idx) => (b.visible === false ? bodySolidIndices[idx] ?? null : null))
                        .filter(
                          (sIdx): sIdx is number =>
                            sIdx !== null && sIdx !== undefined && !tessellatedSolidSet.has(sIdx),
                        )
                    : [];
                  const sortedBodyIndices = sortLibraryBodyIndices(bodies, bodySort);
                  return (
                    <div style={cardStyle}>
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          marginBottom: 8,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 6,
                            height: 24,
                          }}
                        >
                          <div
                            style={{
                              fontSize: 11.5,
                              fontWeight: 600,
                              color: cssVar('text-muted'),
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            BODIES ({bodies.length}
                            {hiddenInFusionCount > 0 ? ` · ${hiddenInFusionCount} hidden in Fusion` : ''})
                          </div>
                          <select
                            aria-label="Sort bodies"
                            value={bodySort}
                            onChange={(e) => {
                              const next = e.target.value as BodyListSort;
                              setBodySort(next);
                              try {
                                window.localStorage.setItem('gcad.fusionLib.bodySort', next);
                              } catch {
                                // ignore
                              }
                            }}
                            style={{
                              padding: '2px 6px',
                              borderRadius: 4,
                              border: `1px solid ${cssVar('border')}`,
                              background: cssVar('surface'),
                              color: cssVar('text'),
                              fontSize: 10.5,
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                            title="Sort bodies list"
                          >
                            <option value="default">Sort: Fusion Order</option>
                            <option value="faces-desc">Sort: Most Faces</option>
                            <option value="named-first">Sort: Named (non-Body#) First</option>
                            <option value="name-asc">Sort: Name A–Z</option>
                            <option value="volume-desc">Sort: Largest Volume</option>
                          </select>
                        </div>
                        {/* Fixed-height action slot so Show All / Clear highlight / Un-isolate never shift the body list down */}
                        <div
                          style={{
                            display: 'flex',
                            gap: 6,
                            alignItems: 'center',
                            height: 22,
                            overflow: 'hidden',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {isolatedBodyIdx !== null && (
                            <button
                              type="button"
                              onClick={() => setIsolatedBodyIdx(null)}
                              style={{
                                border: `1px solid ${cssVar('accent-border')}`,
                                background: cssVar('accent-soft'),
                                color: cssVar('text'),
                                borderRadius: 4,
                                padding: '2px 7px',
                                fontSize: 10.5,
                                cursor: 'pointer',
                              }}
                            >
                              Un-isolate
                            </button>
                          )}
                          {stepIncludesAllBodies && unrenderedHiddenSolidIndices.length > 0 && (
                            <button
                              type="button"
                              disabled={previewLoading}
                              onClick={() =>
                                void ensureSolidsTessellated(activeEntry.key, unrenderedHiddenSolidIndices)
                              }
                              style={{
                                border: `1px solid ${cssVar('accent-border')}`,
                                background: cssVar('accent-soft'),
                                color: cssVar('text'),
                                borderRadius: 4,
                                padding: '2px 7px',
                                fontSize: 10.5,
                                cursor: 'pointer',
                              }}
                              title="Pre-render thumbnails and 3D cache for all hidden bodies without unhiding them"
                            >
                              Cache Hidden Previews ({unrenderedHiddenSolidIndices.length})
                            </button>
                          )}
                          {stepIncludesAllBodies && hiddenBodyIndices.size > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setHiddenBodyIndices(new Set());
                                const toLoad = bodySolidIndices.filter(
                                  (sIdx): sIdx is number =>
                                    sIdx !== null && sIdx !== undefined && !tessellatedSolidSet.has(sIdx),
                                );
                                if (toLoad.length > 0) {
                                  void ensureSolidsTessellated(activeEntry.key, toLoad);
                                }
                              }}
                              style={{
                                border: `1px solid ${cssVar('border')}`,
                                background: cssVar('surface'),
                                color: cssVar('text'),
                                borderRadius: 4,
                                padding: '2px 7px',
                                fontSize: 10.5,
                                cursor: 'pointer',
                              }}
                              title="Load & show all bodies (including ones hidden in Fusion)"
                            >
                              Show All ({bodies.length})
                            </button>
                          )}
                          {stepIncludesAllBodies && hiddenBodyIndices.size === 0 && hiddenInFusionCount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const next = new Set<number>();
                                bodies.forEach((b, i) => {
                                  if (b.visible === false) next.add(i);
                                });
                                setHiddenBodyIndices(next);
                              }}
                              style={{
                                border: `1px solid ${cssVar('border')}`,
                                background: cssVar('surface'),
                                color: cssVar('text-muted'),
                                borderRadius: 4,
                                padding: '2px 7px',
                                fontSize: 10.5,
                                cursor: 'pointer',
                              }}
                            >
                              Match Fusion
                            </button>
                          )}
                          {selectedBodyIdx !== null && (
                            <button
                              type="button"
                              onClick={() => setSelectedBodyIdx(null)}
                              style={{
                                border: 'none',
                                background: 'transparent',
                                color: cssVar('accent'),
                                fontSize: 11,
                                cursor: 'pointer',
                              }}
                            >
                              Clear highlight
                            </button>
                          )}
                        </div>
                      </div>

                      {missingFromOldStep && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '6px 8px',
                            marginBottom: 8,
                            borderRadius: 6,
                            background: cssVar('accent-soft'),
                            border: `1px solid ${cssVar('accent-border')}`,
                            fontSize: 11,
                          }}
                        >
                          <span>
                            Old STEP missed {hiddenInFusionCount} hidden bod{hiddenInFusionCount === 1 ? 'y' : 'ies'}.
                          </span>
                          <button
                            type="button"
                            disabled={isJobRunning}
                            onClick={() => void exportKeys([activeEntry.key], { overwrite: true })}
                            style={{
                              border: `1px solid ${cssVar('accent-border-strong')}`,
                              background: cssVar('accent'),
                              color: cssVar('accent-text'),
                              borderRadius: 4,
                              padding: '3px 8px',
                              fontSize: 10.5,
                              fontWeight: 600,
                              cursor: 'pointer',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            Re-export All Bodies
                          </button>
                        </div>
                      )}

                      <div
                        style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                      >
                        {sortedBodyIndices.map((idx) => {
                          const b = bodies[idx]!;
                          const wasHiddenInFusion = b.visible === false;
                          const matchedIdx = bodySolidIndices[idx] ?? null;
                          const inStep = activeEntry.hasStep && matchedIdx !== null;
                          const isHiddenNow =
                            !inStep ||
                            (isolatedBodyIdx !== null ? isolatedBodyIdx !== idx : hiddenBodyIndices.has(idx));
                          const isSelected = selectedBodyIdx === idx;
                          const isIsolated = isolatedBodyIdx === idx;
                          const menuOpen = openBodyMenuIdx === idx;
                          const miniThumbUrl =
                            inStep && matchedIdx !== null ? bodyThumbs[`${activeEntry.key}:${matchedIdx}`] : undefined;
                          return (
                            <div
                              key={`${b.name}-${idx}`}
                              ref={(el) => {
                                bodyRowRefs.current[idx] = el;
                              }}
                              onClick={() => {
                                if (isSelected) {
                                  setSelectedBodyIdx(null);
                                  return;
                                }
                                setSelectedBodyIdx(idx);
                                if (inStep) {
                                  if (isolatedBodyIdx !== null && isolatedBodyIdx !== idx) {
                                    setIsolatedBodyIdx(null);
                                  }
                                  if (!tessellatedSolidSet.has(matchedIdx!)) {
                                    void ensureSolidsTessellated(activeEntry.key, [matchedIdx!]);
                                  }
                                }
                              }}
                              style={{
                                position: 'relative',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                padding: '6px 8px',
                                borderRadius: 6,
                                cursor: 'pointer',
                                opacity: isHiddenNow && !isSelected ? 0.65 : 1,
                                background: isSelected ? cssVar('accent-soft') : cssVar('surface-solid'),
                                border: `1px solid ${
                                  isSelected ? cssVar('accent-border-strong') : cssVar('border')
                                }`,
                                fontSize: 11.5,
                              }}
                            >
                              <div
                                style={{
                                  width: 38,
                                  height: 38,
                                  borderRadius: 5,
                                  background: '#14161b',
                                  border: `1px solid ${isSelected ? cssVar('accent-border') : cssVar('border')}`,
                                  overflow: 'hidden',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  flex: 'none',
                                }}
                                title={miniThumbUrl ? b.name : 'Body preview'}
                              >
                                {miniThumbUrl ? (
                                  <img
                                    src={miniThumbUrl}
                                    alt={b.name}
                                    style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                                  />
                                ) : (
                                  <Box
                                    size={15}
                                    style={{
                                      color: inStep ? cssVar('text-muted') : cssVar('text-faint'),
                                    }}
                                  />
                                )}
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                                <span
                                  style={{
                                    fontWeight: 600,
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                  title={b.name}
                                >
                                  {b.name}
                                  {wasHiddenInFusion && (
                                    <span style={{ fontWeight: 400, color: cssVar('text-faint'), marginLeft: 5, fontSize: 10 }}>
                                      {!inStep
                                        ? '(hidden · re-export to pull)'
                                        : isSelected && isHiddenNow
                                          ? '(glow preview · stays hidden)'
                                          : isHiddenNow && !tessellatedSolidSet.has(matchedIdx!)
                                            ? '(hidden · click to preview)'
                                            : '(hidden in Fusion)'}
                                    </span>
                                  )}
                                </span>
                                <div
                                  style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {inStep && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const willShow = isHiddenNow;
                                          setIsolatedBodyIdx(null);
                                          setHiddenBodyIndices((prev) => {
                                            const next = new Set(prev);
                                            if (next.has(idx)) next.delete(idx);
                                            else next.add(idx);
                                            return next;
                                          });
                                          if (willShow && !tessellatedSolidSet.has(matchedIdx!)) {
                                            void ensureSolidsTessellated(activeEntry.key, [matchedIdx!]);
                                          }
                                        }}
                                        style={{
                                          border: `1px solid ${cssVar('border')}`,
                                          background: isHiddenNow ? cssVar('surface') : cssVar('accent-soft'),
                                          color: cssVar('text'),
                                          borderRadius: 4,
                                          padding: '2px 5px',
                                          cursor: 'pointer',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                        }}
                                        title={isHiddenNow ? 'Show & render this body in preview' : 'Hide this body in preview'}
                                      >
                                        {isHiddenNow ? <EyeOff size={11} /> : <Eye size={11} />}
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() => {
                                          const nextIsolated = isolatedBodyIdx === idx ? null : idx;
                                          setIsolatedBodyIdx(nextIsolated);
                                          setSelectedBodyIdx(idx);
                                          if (nextIsolated === idx && !tessellatedSolidSet.has(matchedIdx!)) {
                                            void ensureSolidsTessellated(activeEntry.key, [matchedIdx!]);
                                          }
                                        }}
                                        style={{
                                          border: `1px solid ${isIsolated ? cssVar('accent-border-strong') : cssVar('border')}`,
                                          background: isIsolated ? cssVar('accent') : cssVar('surface'),
                                          color: isIsolated ? cssVar('accent-text') : cssVar('text'),
                                          borderRadius: 4,
                                          padding: '2px 5px',
                                          cursor: 'pointer',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                        }}
                                        title={isIsolated ? 'Exit isolate view' : 'Isolate just this body'}
                                      >
                                        <Crosshair size={11} />
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() =>
                                          void insertBodyIntoWorkspace(activeEntry.key, matchedIdx!, b.name)
                                        }
                                        style={{
                                          border: `1px solid ${cssVar('border')}`,
                                          background: cssVar('surface'),
                                          color: cssVar('text'),
                                          borderRadius: 4,
                                          padding: '2px 5px',
                                          fontSize: 10.5,
                                          cursor: 'pointer',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 2,
                                        }}
                                        title={`Import just "${b.name}" into your Kerno design`}
                                      >
                                        <Plus size={11} />
                                      </button>

                                      <div style={{ position: 'relative' }}>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setOpenBodyMenuIdx((cur) => (cur === idx ? null : idx))
                                          }
                                          style={{
                                            border: `1px solid ${cssVar('border')}`,
                                            background: cssVar('surface'),
                                            color: cssVar('text'),
                                            borderRadius: 4,
                                            padding: '2px 5px',
                                            fontSize: 10.5,
                                            cursor: 'pointer',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 2,
                                          }}
                                          title="Download just this body as STEP or STL"
                                        >
                                          <Download size={10} />
                                          <ChevronDown size={10} />
                                        </button>
                                        {menuOpen && (
                                          <div
                                            style={{
                                              position: 'absolute',
                                              right: 0,
                                              top: 'calc(100% + 3px)',
                                              zIndex: 45,
                                              minWidth: 140,
                                              background: cssVar('surface-solid'),
                                              border: `1px solid ${cssVar('border-strong')}`,
                                              borderRadius: 6,
                                              boxShadow: cssVar('shadow'),
                                              padding: 3,
                                              display: 'flex',
                                              flexDirection: 'column',
                                              gap: 2,
                                            }}
                                          >
                                            <button
                                              type="button"
                                              style={{ ...btnStyle(false), border: 'none', padding: '4px 8px', fontSize: 11, justifyContent: 'flex-start' }}
                                              onClick={() => {
                                                setOpenBodyMenuIdx(null);
                                                void downloadBodyFile(activeEntry.key, matchedIdx!, b.name, 'step');
                                              }}
                                            >
                                              Download .STEP
                                            </button>
                                            <button
                                              type="button"
                                              style={{ ...btnStyle(false), border: 'none', padding: '4px 8px', fontSize: 11, justifyContent: 'flex-start' }}
                                              onClick={() => {
                                                setOpenBodyMenuIdx(null);
                                                void downloadBodyFile(activeEntry.key, matchedIdx!, b.name, 'stl');
                                              }}
                                            >
                                              Download .STL
                                            </button>
                                            <button
                                              type="button"
                                              style={{ ...btnStyle(false), border: 'none', padding: '4px 8px', fontSize: 11, justifyContent: 'flex-start' }}
                                              onClick={() => {
                                                setOpenBodyMenuIdx(null);
                                                void insertBodyIntoWorkspace(activeEntry.key, matchedIdx!, b.name);
                                              }}
                                            >
                                              Insert Body in Kerno
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    </>
                                  )}
                                </div>
                              </div>
                              <div style={{ color: cssVar('text-muted'), fontSize: 11, marginTop: 2 }}>
                                {b.faceCount ?? 0} faces ·{' '}
                                {b.bboxMm
                                  ? `${b.bboxMm.size[0].toFixed(1)} × ${b.bboxMm.size[1].toFixed(1)} × ${b.bboxMm.size[2].toFixed(1)} mm`
                                  : 'No bounding box'}
                                {typeof b.volumeMm3 === 'number'
                                  ? ` · ${(b.volumeMm3 / 1000).toFixed(2)} cm³`
                                  : ''}
                                {b.component && b.component !== activeEntry.name ? ` · ${b.component}` : ''}
                              </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}

                {/* User Parameters */}
                {activeMeta?.parameters && activeMeta.parameters.length > 0 && (
                  <div style={cardStyle}>
                    <div style={{ fontSize: 11.5, fontWeight: 600, color: cssVar('text-muted'), marginBottom: 8 }}>
                      USER PARAMETERS ({activeMeta.parameters.length})
                    </div>
                    <div
                      style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5 }}
                    >
                      {activeMeta.parameters.map((p) => (
                        <div
                          key={p.name}
                          style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}
                        >
                          <span style={{ fontWeight: 500 }}>{p.name}</span>
                          <span style={{ color: cssVar('text-muted') }}>
                            {p.expression}
                            {p.unit ? ` ${p.unit}` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Errors & Warnings */}
                {(activeEntry.lastError || (activeEntry.warnings && activeEntry.warnings.length > 0)) && (
                  <div
                    style={{
                      ...cardStyle,
                      borderColor: activeEntry.lastError ? cssVar('danger-border') : cssVar('border'),
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 6,
                      }}
                    >
                      <div
                        style={{
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: activeEntry.lastError ? cssVar('danger') : cssVar('text-muted'),
                        }}
                      >
                        {activeEntry.lastError ? 'LAST EXPORT ERROR' : 'WARNINGS'}
                      </div>
                      {activeEntry.lastError && (
                        <button
                          type="button"
                          style={{ ...btnStyle(false, true), padding: '3px 8px', fontSize: 11 }}
                          disabled={isJobRunning}
                          onClick={() =>
                            void exportKeys([activeEntry.key], { overwrite: true })
                          }
                        >
                          <RotateCcw size={11} />
                          Retry Export
                        </button>
                      )}
                    </div>
                    {activeEntry.lastError && (
                      <div style={{ fontSize: 11.5, color: cssVar('danger'), marginBottom: 6 }}>
                        {activeEntry.lastError}
                      </div>
                    )}
                    {activeEntry.warnings?.map((w, i) => (
                      <div key={i} style={{ fontSize: 11, color: cssVar('text-muted'), marginTop: 2 }}>
                        • {w}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </aside>
        </div>

        {/* Bottom Status & Notification Strip (moved out of top chrome to maximize workspace height) */}
        {(job || errorMessage || statusMessage || thumbBatchProgress) && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '6px 14px',
              background: errorMessage ? cssVar('danger-soft') : cssVar('accent-soft'),
              borderTop: `1px solid ${errorMessage ? cssVar('danger-border') : cssVar('accent-border')}`,
              fontSize: 12,
              flex: 'none',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
              {job && (isJobRunning || job.kind === 'export') && (
                <div
                  style={{
                    width: 140,
                    height: 7,
                    borderRadius: 4,
                    background: cssVar('surface-solid'),
                    overflow: 'hidden',
                    flex: 'none',
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: `${job.total > 0 ? Math.min(100, Math.round((job.step / job.total) * 100)) : 20}%`,
                      background: cssVar('accent'),
                      transition: 'width 200ms ease',
                    }}
                  />
                </div>
              )}
              <span style={{ whiteSpace: 'normal', lineHeight: 1.4, wordBreak: 'break-word' }}>
                {errorMessage ||
                  (thumbBatchProgress
                    ? `Generating screenshots ${thumbBatchProgress.done}/${thumbBatchProgress.total}: ${thumbBatchProgress.currentName ?? ''}`
                    : isJobRunning
                      ? job?.message
                      : statusMessage || job?.message)}
                {job?.errors && job.errors.length > 0 && (
                  <span style={{ color: cssVar('danger'), marginLeft: 8 }}>
                    ({job.errors.length} error{job.errors.length === 1 ? '' : 's'})
                  </span>
                )}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
              {isJobRunning && !errorMessage && (
                <button
                  type="button"
                  style={{ ...btnStyle(false, true), padding: '3px 9px', fontSize: 11.5 }}
                  onClick={() => void cancelActiveJob()}
                >
                  <Square size={11} />
                  {job?.cancelled ? 'Stopping…' : 'Stop'}
                </button>
              )}
              {thumbBatchProgress && (
                <button
                  type="button"
                  style={{ ...btnStyle(false, true), padding: '3px 9px', fontSize: 11.5 }}
                  onClick={() => {
                    thumbCancelRef.current = true;
                  }}
                >
                  <Square size={11} />
                  Stop Screenshots
                </button>
              )}
              {(!isJobRunning || Boolean(errorMessage) || Boolean(job?.cancelled)) && !thumbBatchProgress && (
                <button
                  type="button"
                  style={{ ...btnStyle(false), padding: '3px 8px', fontSize: 11.5 }}
                  onClick={clearMessages}
                >
                  Dismiss
                </button>
              )}
            </div>
          </div>
        )}

        {/* Right-click context menu on a single design row/card (does not disturb checkboxes) */}
        {contextMenu && (() => {
          const target = mergedDesigns[contextMenu.key];
          if (!target) return null;
          const isLocal = Boolean(library.designs[target.key]);
          const isCloudSynced = Boolean(cloudDesigns[target.key]);
          const hasLocalFiles = Boolean(target.hasStep || Object.keys(target.files ?? {}).length > 0);
          return (
            <div
              role="menu"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                left: contextMenu.x,
                top: contextMenu.y,
                zIndex: 320,
                minWidth: 215,
                maxWidth: 260,
                background: cssVar('surface-solid'),
                border: `1px solid ${cssVar('border-strong')}`,
                borderRadius: 8,
                boxShadow: cssVar('shadow'),
                padding: 5,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              <div
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: cssVar('text-muted'),
                  padding: '4px 8px 6px',
                  borderBottom: `1px solid ${cssVar('border')}`,
                  marginBottom: 2,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={target.name}
              >
                {target.name}
              </div>

              <button
                type="button"
                role="menuitem"
                style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                onClick={() => {
                  setContextMenu(null);
                  void selectDesign(target.key);
                }}
              >
                <Eye size={13} />
                Open 3D Preview
              </button>

              {(target.hasManifest || target.hasDump || isLocal) && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={isJobRunning && !target.hasManifest && !target.hasDump}
                  style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                  onClick={() => {
                    setContextMenu(null);
                    void openInFusionImport(target.key);
                  }}
                >
                  <GitBranch size={13} />
                  Walk in New Design
                </button>
              )}

              {walkResults[target.key] && (
                <button
                  type="button"
                  role="menuitem"
                  style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                  onClick={() => {
                    setContextMenu(null);
                    clearWalkResult(target.key);
                  }}
                >
                  <X size={13} />
                  Clear Walk Score
                </button>
              )}

              <button
                type="button"
                role="menuitem"
                disabled={isJobRunning}
                style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                onClick={() => {
                  setContextMenu(null);
                  void openInFusionApp(target.key);
                }}
              >
                <ExternalLink size={13} />
                Open in Fusion
              </button>

              {selectedKeys.length > 0 && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isJobRunning}
                    style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                    onClick={() => {
                      setContextMenu(null);
                      void exportKeys(selectedKeys);
                    }}
                  >
                    <Play size={13} />
                    Export Selected ({selectedKeys.length})
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isJobRunning}
                    style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                    onClick={() => {
                      setContextMenu(null);
                      void exportKeys(selectedKeys, {
                        formats: [],
                        walkTimeline: true,
                        overwrite: false,
                      });
                    }}
                    title="Pull only timeline manifests (manifest.json) for checked designs without re-exporting STEP/F3D"
                  >
                    <GitBranch size={13} />
                    Grab Timelines Only ({selectedKeys.length})
                  </button>
                </>
              )}

              {isLocal && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={isJobRunning}
                  style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                  onClick={() => {
                    setContextMenu(null);
                    void exportKeys([target.key], { overwrite: true });
                  }}
                >
                  <RotateCcw size={13} />
                  {hasLocalFiles ? 'Re-export from Fusion' : 'Export from Fusion'}
                </button>
              )}

              {isProCloud && isLocal && hasLocalFiles && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={Boolean(cloudSyncJob?.active)}
                  style={{ ...btnStyle(false), border: 'none', justifyContent: 'flex-start', width: '100%' }}
                  onClick={() => {
                    setContextMenu(null);
                    void syncKeysToCloud([target.key]);
                  }}
                >
                  <Cloud size={13} />
                  {isCloudSynced ? 'Update Cloud Copy' : 'Upload to Cloud'}
                </button>
              )}

              <div style={{ height: 1, background: cssVar('border'), margin: '3px 4px' }} />
              <button
                type="button"
                role="menuitem"
                style={{
                  ...btnStyle(false, true),
                  border: 'none',
                  background: 'transparent',
                  justifyContent: 'flex-start',
                  width: '100%',
                }}
                onClick={() => {
                  setContextMenu(null);
                  void deleteDesigns([target.key]);
                }}
              >
                <Trash2 size={13} />
                {isCloudSynced ? 'Delete (PC & Cloud)' : 'Delete'}
              </button>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
