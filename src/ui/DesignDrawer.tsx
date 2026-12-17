/**
 * The unified design library drawer: lists all designs (this device + cloud)
 * in one place with sync status, conflict safety, and cloud version history.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Box,
  Camera,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  Download,
  Folder,
  FolderCheck,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Trash2,
  Unlink,
  Upload,
  X,
} from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { serializeGcad } from '../core/document/format';
import {
  readAssetIndex,
  readAssetOriginalBytes,
  readAssetThumbnail,
  readAssetVariantSvg,
} from '../core/io/assetLibrary';
import {
  folderBreadcrumbPath,
  folderDesignCounts,
  isFolderDescendantOf,
  readDesignJson,
  readDesignThumbnail,
  sortedDesigns,
  type DesignFolder,
  type DesignSummary,
} from '../core/io/designLibrary';
import {
  buildLibraryArchiveZip,
  parseLibraryArchiveZip,
  parseLooseDesignText,
} from '../core/io/libraryArchive';
import {
  CLOUD_SYNC_BUILD_ENABLED,
  formatBytes,
  type CloudDesignSummary,
  type CloudDesignVersionSummary,
} from '../cloud/plans';
import { useCloudStore, type DesignCloudSyncState } from '../cloud/cloudStore';
import { useComparatorStore } from '../measure/comparatorSession';
import {
  importAssetFromArchive,
  insertSavedDesignIntoWorkspace,
  insertSavedDesignsIntoWorkspace,
  useAssetStore,
} from '../session/assetStore';
import {
  applyBackupPreferences,
  readBackupPreferences,
  refreshDesignThumbnails,
  useDesignStore,
} from '../session/designStore';
import {
  hydrateCloudLibraryForBackup,
  useLocalFolderStore,
} from '../session/localFolderStore';
import { toast } from './Toast';
import { useDeviceKind } from './deviceLayout';
import { menuDividerStyle, MenuItem, menuPanelStyle } from './Menu';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import { shouldAutoCloseDesignDrawer } from './browserBackGuard';
import { TIMELINE_HEIGHT_PX } from './chromeLayout';
import { raiseSurface, releaseSurface, useSurfaceZIndex } from './windowFocus';
const HEADER_HEIGHT = 36;

interface PendingDelete {
  kind: 'design' | 'folder' | 'multi-design';
  id: string;
  name: string;
  cloudSynced: boolean;
  folder?: DesignFolder;
  entries?: UnifiedDesignEntry[];
  itemCount?: number;
  parentName?: string;
  x: number;
  y: number;
}

interface PendingRename {
  kind: 'design' | 'folder';
  id: string;
  originalName: string;
  draft: string;
  error: string | null;
  saving: boolean;
  x: number;
  y: number;
}

interface UnifiedDesignEntry {
  id: string;
  name: string;
  modified: string;
  local: DesignSummary | null;
  cloud: CloudDesignSummary | null;
}

interface DesignContextTarget {
  entry: UnifiedDesignEntry;
  /** All designs targeted by this menu (length > 1 when right-clicking within a multi-selection). */
  entries: UnifiedDesignEntry[];
  x: number;
  y: number;
}

interface FolderContextTarget {
  folder: DesignFolder;
  x: number;
  y: number;
}

type DragPayload =
  | { kind: 'design'; id: string; ids: string[] }
  | { kind: 'folder'; id: string };

const DRAG_DESIGN_MIME = 'application/x-kerno-design';
const DRAG_FOLDER_MIME = 'application/x-kerno-folder';
const STORAGE_WARNING_DISMISSED_KEY = 'kerno:dismissLocalStorageWarning:v1';

function readStorageWarningDismissed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_WARNING_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

interface VersionHistoryModalState {
  designId: string;
  designName: string;
  loading: boolean;
  versions: CloudDesignVersionSummary[];
  restoringVersion: number | null;
  error: string | null;
}

export function DesignDrawer() {
  const open = useDesignStore((s) => s.drawerOpen);
  const surfaceId = 'chrome:design-drawer';
  const surfaceZ = useSurfaceZIndex(surfaceId);
  const raiseDrawer = () => raiseSurface(surfaceId);
  useLayoutEffect(() => {
    if (!open) {
      releaseSurface(surfaceId);
      return;
    }
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [open, surfaceId]);
  const view = useDesignStore((s) => s.view);
  const width = useDesignStore((s) => s.drawerWidth);
  const index = useDesignStore((s) => s.index);
  const activeId = useDesignStore((s) => s.activeId);
  const switching = useDesignStore((s) => s.switching);
  const switchingId = useDesignStore((s) => s.switchingId);
  const thumbTick = useDesignStore((s) => s.thumbTick);
  const toggleDrawer = useDesignStore((s) => s.toggleDrawer);
  const setView = useDesignStore((s) => s.setView);
  const setDrawerWidth = useDesignStore((s) => s.setDrawerWidth);
  const newDesign = useDesignStore((s) => s.newDesign);
  const openDesign = useDesignStore((s) => s.openDesign);
  const deleteDesign = useDesignStore((s) => s.deleteDesign);
  const duplicateDesign = useDesignStore((s) => s.duplicateDesign);
  const renameDesign = useDesignStore((s) => s.renameDesign);
  const activeFolderId = useDesignStore((s) => s.activeFolderId);
  const cloudFolderAssignments = useDesignStore((s) => s.cloudFolderAssignments);
  const setActiveFolder = useDesignStore((s) => s.setActiveFolder);
  const createFolder = useDesignStore((s) => s.createFolder);
  const renameFolder = useDesignStore((s) => s.renameFolder);
  const deleteFolder = useDesignStore((s) => s.deleteFolder);
  const moveDesignToFolder = useDesignStore((s) => s.moveDesignToFolder);
  const moveFolderToParent = useDesignStore((s) => s.moveFolderToParent);
  const importDesignToLibrary = useDesignStore((s) => s.importDesignToLibrary);
  const deduplicateLocalDesigns = useDesignStore((s) => s.deduplicateLocalDesigns);

  const localFolderSupported = useLocalFolderStore((s) => s.supported);
  const localFolderStatus = useLocalFolderStore((s) => s.status);
  const localFolderName = useLocalFolderStore((s) => s.folderName);
  const localFolderLastSyncedAt = useLocalFolderStore((s) => s.lastSyncedAt);
  const localFolderCounts = useLocalFolderStore((s) => s.lastCounts);
  const localFolderError = useLocalFolderStore((s) => s.error);
  const initLocalFolder = useLocalFolderStore((s) => s.init);
  const linkLocalFolder = useLocalFolderStore((s) => s.linkFolder);
  const reconnectLocalFolder = useLocalFolderStore((s) => s.reconnectFolder);
  const syncLocalFolderNow = useLocalFolderStore((s) => s.syncNow);
  const unlinkLocalFolder = useLocalFolderStore((s) => s.unlinkFolder);
  const [localFolderMenuOpen, setLocalFolderMenuOpen] = useState(false);
  const localFolderMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void initLocalFolder();
  }, [initLocalFolder]);

  const configured = useCloudStore((s) => s.configured);
  const user = useCloudStore((s) => s.user);
  const usage = useCloudStore((s) => s.usage);
  const allowance = useCloudStore((s) => s.allowance);
  const cloudDesigns = useCloudStore((s) => s.cloudDesigns);
  const designSyncStatus = useCloudStore((s) => s.designSyncStatus);
  const designSyncError = useCloudStore((s) => s.designSyncError);
  const openAuthModal = useCloudStore((s) => s.openAuthModal);
  const toggleDesignCloudSync = useCloudStore((s) => s.toggleDesignCloudSync);
  const deleteFromCloudOnly = useCloudStore((s) => s.deleteFromCloudOnly);
  const openUnifiedDesign = useCloudStore((s) => s.openUnifiedDesign);
  const listDesignVersions = useCloudStore((s) => s.listDesignVersions);
  const restoreDesignVersion = useCloudStore((s) => s.restoreDesignVersion);
  const autoSyncAll = useCloudStore((s) => s.autoSyncAll);

  const cloudAvailable = CLOUD_SYNC_BUILD_ENABLED && (configured || Boolean(user));
  const device = useDeviceKind();
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === 'undefined' ? 1280 : window.innerWidth,
  );
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [pendingRename, setPendingRename] = useState<PendingRename | null>(null);
  const [alsoDeleteCloud, setAlsoDeleteCloud] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null);
  const [thumbRefreshProgress, setThumbRefreshProgress] = useState<{
    done: number;
    total: number;
    name: string;
  } | null>(null);
  const [inlineRename, setInlineRename] = useState<{
    kind: 'design' | 'folder';
    id: string;
    draft: string;
    saving: boolean;
  } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [contextMenu, setContextMenu] = useState<DesignContextTarget | null>(null);
  const [folderContextMenu, setFolderContextMenu] = useState<FolderContextTarget | null>(null);
  const [showMoveSubmenu, setShowMoveSubmenu] = useState(false);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [draggingIds, setDraggingIds] = useState<Set<string>>(() => new Set());
  const [pendingWorkspaceDrop, setPendingWorkspaceDrop] = useState<{
    entries: UnifiedDesignEntry[];
    x: number;
    y: number;
  } | null>(null);
  const [archiveBusy, setArchiveBusy] = useState<'export' | 'import' | null>(null);
  const [storageWarningDismissed, setStorageWarningDismissed] = useState<boolean>(
    readStorageWarningDismissed,
  );
  const dragPayloadRef = useRef<DragPayload | null>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const workspaceDropRef = useRef<HTMLDivElement>(null);
  const [historyModal, setHistoryModal] = useState<VersionHistoryModalState | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const renameRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const folderMenuRef = useRef<HTMLDivElement>(null);
  const newFolderBtnRef = useRef<HTMLButtonElement>(null);
  const libraryImportInputRef = useRef<HTMLInputElement>(null);

  const folders = useMemo(() => index.folders ?? [], [index.folders]);
  const folderById = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);
  const breadcrumbs = useMemo(
    () => folderBreadcrumbPath(folders, activeFolderId),
    [folders, activeFolderId],
  );
  const allFolderOptions = useMemo(() => {
    const out: { id: string; label: string; depth: number }[] = [];
    const visit = (parentId: string | null, depth: number) => {
      const children = folders
        .filter((f) => (f.parentId ?? null) === parentId)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      for (const child of children) {
        out.push({ id: child.id, label: child.name, depth });
        visit(child.id, depth + 1);
      }
    };
    visit(null, 0);
    return out;
  }, [folders]);

  const localDesigns = useMemo(() => sortedDesigns(index), [index]);
  const unifiedEntries = useMemo<UnifiedDesignEntry[]>(() => {
    const cloudMap = new Map(cloudDesigns.map((c) => [c.id, c]));
    const seen = new Set<string>();
    const out: UnifiedDesignEntry[] = [];
    for (const local of localDesigns) {
      if (local.ephemeral) continue;
      seen.add(local.id);
      const cloud = cloudAvailable ? cloudMap.get(local.id) ?? null : null;
      const modified =
        cloud && cloud.modified > local.modified ? cloud.modified : local.modified;
      out.push({
        id: local.id,
        name: cloud && cloud.modified > local.modified ? cloud.name : local.name,
        modified,
        local,
        cloud,
      });
    }
    if (cloudAvailable) {
      for (const cloud of cloudDesigns) {
        if (seen.has(cloud.id)) continue;
        out.push({
          id: cloud.id,
          name: cloud.name,
          modified: cloud.modified,
          local: null,
          cloud,
        });
      }
    }
    out.sort((a, b) => (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0));
    return out;
  }, [localDesigns, cloudDesigns, cloudAvailable]);

  const isSearching = searchQuery.trim().length > 0;

  const visibleFolders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? folders.filter((f) => f.name.toLowerCase().includes(q))
      : folders.filter((f) => (f.parentId ?? null) === activeFolderId);
    return list
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [folders, activeFolderId, searchQuery]);

  const folderIdForEntry = (entry: UnifiedDesignEntry): string | null => {
    const raw = entry.local?.folderId ?? cloudFolderAssignments[entry.id] ?? null;
    return raw && folderById.has(raw) ? raw : null;
  };

  const folderCounts = useMemo(
    () =>
      folderDesignCounts(
        folders,
        unifiedEntries.map((e) => ({
          folderId: e.local?.folderId ?? cloudFolderAssignments[e.id] ?? null,
        })),
      ),
    [folders, unifiedEntries, cloudFolderAssignments],
  );

  // Set of folder IDs containing the currently active open design (including ancestors).
  const activeDesignFolderAncestorIds = useMemo(() => {
    const out = new Set<string>();
    if (!activeId) return out;
    const activeEntry = unifiedEntries.find((e) => e.id === activeId);
    let cursor = activeEntry
      ? activeEntry.local?.folderId ?? cloudFolderAssignments[activeEntry.id] ?? null
      : null;
    while (cursor && !out.has(cursor)) {
      const f = folderById.get(cursor);
      if (!f) break;
      out.add(f.id);
      cursor = f.parentId ?? null;
    }
    return out;
  }, [activeId, unifiedEntries, cloudFolderAssignments, folderById]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      return unifiedEntries.filter((e) => e.name.toLowerCase().includes(q));
    }
    return unifiedEntries.filter((e) => {
      const raw = e.local?.folderId ?? cloudFolderAssignments[e.id] ?? null;
      const effectiveFid = raw && folderById.has(raw) ? raw : null;
      return effectiveFid === activeFolderId;
    });
  }, [unifiedEntries, searchQuery, activeFolderId, folderById, cloudFolderAssignments]);

  const selectedDesignEntries = useMemo(
    () => unifiedEntries.filter((e) => selectedIds.has(e.id)),
    [unifiedEntries, selectedIds],
  );

  const designKey = localDesigns
    .map((design) => `${design.id}:${design.thumbnail ? 1 : 0}:${design.modified}`)
    .join('|');
  const pictures = useThumbnails(localDesigns, designKey, open, thumbTick);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (historyModal) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setHistoryModal(null);
        return;
      }
      if (localFolderMenuOpen) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setLocalFolderMenuOpen(false);
        return;
      }
      if (folderContextMenu) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setFolderContextMenu(null);
        return;
      }
      if (contextMenu) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setContextMenu(null);
        setShowMoveSubmenu(false);
        return;
      }
      if (pendingWorkspaceDrop) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setPendingWorkspaceDrop(null);
        return;
      }
      if (pendingRename) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setPendingRename(null);
        return;
      }
      if (!pendingDelete) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setPendingDelete(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, pendingDelete, pendingRename, contextMenu, folderContextMenu, localFolderMenuOpen, historyModal]);

  useEffect(() => {
    if (
      !pendingDelete &&
      !pendingRename &&
      !contextMenu &&
      !folderContextMenu &&
      !localFolderMenuOpen &&
      !pendingWorkspaceDrop
    ) {
      return;
    }
    const onPointer = (event: PointerEvent) => {
      if (pendingDelete && !confirmRef.current?.contains(event.target as Node)) {
        setPendingDelete(null);
      }
      if (pendingRename && !renameRef.current?.contains(event.target as Node)) {
        setPendingRename(null);
      }
      if (contextMenu && !menuRef.current?.contains(event.target as Node)) {
        setContextMenu(null);
        setShowMoveSubmenu(false);
      }
      if (folderContextMenu && !folderMenuRef.current?.contains(event.target as Node)) {
        setFolderContextMenu(null);
      }
      if (localFolderMenuOpen && !localFolderMenuRef.current?.contains(event.target as Node)) {
        setLocalFolderMenuOpen(false);
      }
      if (pendingWorkspaceDrop && !workspaceDropRef.current?.contains(event.target as Node)) {
        setPendingWorkspaceDrop(null);
      }
    };
    window.addEventListener('pointerdown', onPointer, true);
    return () => window.removeEventListener('pointerdown', onPointer, true);
  }, [
    pendingDelete,
    pendingRename,
    contextMenu,
    folderContextMenu,
    localFolderMenuOpen,
    pendingWorkspaceDrop,
  ]);

  // Allow dragging 1 or more designs out of the Designs drawer onto the 3D workspace.
  useEffect(() => {
    if (!open) return;
    const isOutsideDrawer = (target: EventTarget | null) =>
      !(target instanceof Node) || !drawerRef.current?.contains(target);
    const onWindowDragOver = (event: DragEvent) => {
      const payload = dragPayloadRef.current;
      if (!payload || payload.kind !== 'design') return;
      if (!isOutsideDrawer(event.target)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onWindowDrop = (event: DragEvent) => {
      const payload = dragPayloadRef.current;
      if (!payload || payload.kind !== 'design') return;
      if (!isOutsideDrawer(event.target)) return;
      event.preventDefault();
      const droppedIds = payload.ids;
      dragPayloadRef.current = null;
      setDragOverTarget(null);
      setDraggingIds(new Set());
      const entryById = new Map(unifiedEntries.map((e) => [e.id, e]));
      const entries = droppedIds
        .map((id) => entryById.get(id))
        .filter((e): e is UnifiedDesignEntry => Boolean(e));
      if (entries.length === 0) return;
      setPendingWorkspaceDrop({
        entries,
        x: event.clientX,
        y: event.clientY,
      });
    };
    window.addEventListener('dragover', onWindowDragOver);
    window.addEventListener('drop', onWindowDrop);
    return () => {
      window.removeEventListener('dragover', onWindowDragOver);
      window.removeEventListener('drop', onWindowDrop);
    };
  }, [open, unifiedEntries]);

  if (!open) return null;

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const move = (moveEvent: PointerEvent) => {
      setDrawerWidth(startWidth + (moveEvent.clientX - startX));
    };
    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const selectDesignEntry = (entryId: string, event: React.MouseEvent) => {
    const isToggle = event.ctrlKey || event.metaKey;
    const isRange = event.shiftKey;
    if (isRange && lastSelectedId) {
      const idsInView = filteredEntries.map((e) => e.id);
      const startIdx = idsInView.indexOf(lastSelectedId);
      const endIdx = idsInView.indexOf(entryId);
      if (startIdx !== -1 && endIdx !== -1) {
        const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        setSelectedIds((prev) => {
          const next = new Set<string>(
            isToggle ? Array.from(prev).filter((k) => !k.startsWith('folder:')) : [],
          );
          for (let i = lo; i <= hi; i++) next.add(idsInView[i]);
          return next;
        });
        return;
      }
    }
    if (isToggle) {
      setSelectedIds((prev) => {
        const next = new Set<string>(Array.from(prev).filter((k) => !k.startsWith('folder:')));
        if (next.has(entryId)) next.delete(entryId);
        else next.add(entryId);
        return next;
      });
      setLastSelectedId(entryId);
      return;
    }
    setSelectedIds(new Set([entryId]));
    setLastSelectedId(entryId);
  };

  const selectFolderEntry = (folderId: string) => {
    setSelectedIds(new Set([`folder:${folderId}`]));
    setLastSelectedId(null);
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setLastSelectedId(null);
  };

  const askDeleteAt = (entry: UnifiedDesignEntry, x: number, y: number) => {
    const isSynced = Boolean(user && (entry.local?.cloudSynced || entry.cloud));
    setAlsoDeleteCloud(Boolean(isSynced && autoSyncAll));
    setPendingDelete({
      kind: 'design',
      id: entry.id,
      name: entry.name,
      cloudSynced: isSynced,
      x,
      y,
    });
  };

  const askDeleteMultipleAt = (entries: UnifiedDesignEntry[], x: number, y: number) => {
    if (entries.length === 0) return;
    if (entries.length === 1) {
      askDeleteAt(entries[0], x, y);
      return;
    }
    const anySynced = Boolean(user && entries.some((e) => e.local?.cloudSynced || e.cloud));
    setAlsoDeleteCloud(Boolean(anySynced && autoSyncAll));
    setPendingDelete({
      kind: 'multi-design',
      id: entries[0].id,
      name: `${entries.length} designs`,
      cloudSynced: anySynced,
      entries,
      itemCount: entries.length,
      x,
      y,
    });
  };

  const handleOpenMultiple = async (entries: UnifiedDesignEntry[]) => {
    if (entries.length === 0 || openingId !== null || switching !== null || switchingId !== null) return;
    for (const entry of entries) {
      setOpeningId(entry.id);
      try {
        await openUnifiedDesign(entry.id, entry.name);
      } finally {
        setOpeningId(null);
      }
    }
  };

  const handleRefreshThumbnails = async (entries: UnifiedDesignEntry[]) => {
    if (entries.length === 0 || thumbRefreshProgress !== null) return;
    const targets = entries.map((e) => ({ id: e.id, name: e.name }));
    setThumbRefreshProgress({ done: 0, total: targets.length, name: targets[0].name });
    if (targets.length > 1) {
      toast(`Capturing thumbnails for ${targets.length} designs…`, { ms: 2600 });
    }
    try {
      const captured = await refreshDesignThumbnails(targets, (done, total, name) => {
        setThumbRefreshProgress({ done, total, name });
      });
      toast(
        targets.length === 1
          ? captured > 0
            ? `Refreshed thumbnail for "${targets[0].name}"`
            : `Could not capture thumbnail for "${targets[0].name}"`
          : `Refreshed ${captured} of ${targets.length} thumbnails`,
        { ms: 2800 },
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Thumbnail refresh failed', {
        kind: 'error',
        ms: 3400,
      });
    } finally {
      setThumbRefreshProgress(null);
    }
  };

  const askDelete = (entry: UnifiedDesignEntry, event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    askDeleteAt(entry, rect.left + rect.width / 2, rect.bottom + 6);
  };

  const askDeleteFolderAt = (folder: DesignFolder, x: number, y: number) => {
    const parentName = folder.parentId
      ? folderById.get(folder.parentId)?.name ?? 'My Designs'
      : 'My Designs';
    setPendingDelete({
      kind: 'folder',
      id: folder.id,
      name: folder.name,
      cloudSynced: false,
      folder,
      itemCount: folderCounts.get(folder.id) ?? 0,
      parentName,
      x,
      y,
    });
  };

  const askDeleteFolder = (folder: DesignFolder, event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    askDeleteFolderAt(folder, rect.left + rect.width / 2, rect.bottom + 6);
  };

  const openContextMenu = (event: React.MouseEvent, entry: UnifiedDesignEntry) => {
    event.preventDefault();
    event.stopPropagation();
    setPendingDelete(null);
    setFolderContextMenu(null);
    setShowMoveSubmenu(false);
    const inSelection = selectedIds.has(entry.id) && selectedDesignEntries.length > 1;
    const targets = inSelection ? selectedDesignEntries : [entry];
    if (!inSelection) {
      setSelectedIds(new Set([entry.id]));
      setLastSelectedId(entry.id);
    }
    setContextMenu({ entry, entries: targets, x: event.clientX, y: event.clientY });
  };

  const openFolderContextMenu = (event: React.MouseEvent, folder: DesignFolder) => {
    event.preventDefault();
    event.stopPropagation();
    setPendingDelete(null);
    setContextMenu(null);
    setShowMoveSubmenu(false);
    setFolderContextMenu({ folder, x: event.clientX, y: event.clientY });
  };

  const handleCreateFolder = async () => {
    if (searchQuery) setSearchQuery('');
    const created = await createFolder(undefined, activeFolderId);
    const rect = newFolderBtnRef.current?.getBoundingClientRect();
    setPendingRename({
      kind: 'folder',
      id: created.id,
      originalName: created.name,
      draft: created.name,
      error: null,
      saving: false,
      x: rect ? rect.left - 180 : 40,
      y: rect ? rect.bottom + 6 : 100,
    });
  };

  const handleDeleteFolder = async (folder: DesignFolder) => {
    const parentName = folder.parentId
      ? folderById.get(folder.parentId)?.name ?? 'My Designs'
      : 'My Designs';
    await deleteFolder(folder.id);
    toast(`Removed folder "${folder.name}" — items moved to ${parentName}`, { ms: 2600 });
  };

  const handleLinkLocalFolder = async () => {
    try {
      const res = await linkLocalFolder();
      if (!res) return;
      const parts: string[] = [];
      if (res.syncedDesigns > 0) {
        parts.push(`${res.syncedDesigns} ${res.syncedDesigns === 1 ? 'design' : 'designs'}`);
      }
      if (res.syncedAssets > 0) {
        parts.push(`${res.syncedAssets} ${res.syncedAssets === 1 ? 'asset' : 'assets'}`);
      }
      const restoredNote =
        res.restoredDesigns + res.restoredAssets > 0
          ? ` · restored ${res.restoredDesigns} designs, ${res.restoredAssets} assets from disk`
          : '';
      toast(
        `Linked "${res.folderName}" — saved ${parts.join(' & ') || 'library'} to disk${restoredNote}`,
        { ms: 3800 },
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not link local folder.', {
        kind: 'error',
        ms: 3800,
      });
    }
  };

  const handleReconnectLocalFolder = async () => {
    try {
      const res = await reconnectLocalFolder();
      if (!res) return;
      toast(`Reconnected "${res.folderName}" — library synced to disk`, { ms: 3000 });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not reconnect local folder.', {
        kind: 'error',
        ms: 3600,
      });
    }
  };

  const handleExportLibrary = async () => {
    if (archiveBusy) return;
    setArchiveBusy('export');
    try {
      await hydrateCloudLibraryForBackup();
      const currentIndex = useDesignStore.getState().index;
      const currentActiveId = useDesignStore.getState().activeId;
      const assetStore = useAssetStore.getState();
      const assetIndex = assetStore.ready ? assetStore.index : await readAssetIndex();
      const result = await buildLibraryArchiveZip(
        currentIndex,
        async (id) => {
          if (id === currentActiveId) {
            return serializeGcad(useDocumentStore.getState().document);
          }
          return readDesignJson(id);
        },
        new Date(),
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
        readBackupPreferences(),
      );
      if (result.designCount === 0 && result.folderCount === 0 && result.assetCount === 0) {
        toast('No saved designs or assets to export yet.', { ms: 2400 });
        return;
      }
      const copy = new Uint8Array(result.bytes.byteLength);
      copy.set(result.bytes);
      const blob = new Blob([copy], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      const summaryParts: string[] = [];
      if (result.designCount > 0) {
        summaryParts.push(`${result.designCount} ${result.designCount === 1 ? 'design' : 'designs'}`);
      }
      if (result.folderCount > 0) {
        summaryParts.push(`${result.folderCount} ${result.folderCount === 1 ? 'folder' : 'folders'}`);
      }
      if (result.assetCount > 0) {
        summaryParts.push(`${result.assetCount} ${result.assetCount === 1 ? 'asset' : 'assets'}`);
      }
      toast(`Exported ${summaryParts.join(', ')}`, { ms: 3200 });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not export library.', {
        kind: 'error',
        ms: 3600,
      });
    } finally {
      setArchiveBusy(null);
    }
  };

  const ensureFolderPath = async (segments: string[], baseParentId: string | null): Promise<string | null> => {
    let parentId = baseParentId;
    for (const seg of segments) {
      const currentFolders = useDesignStore.getState().index.folders ?? [];
      const existing = currentFolders.find(
        (f) => (f.parentId ?? null) === parentId && f.name.trim().toLowerCase() === seg.trim().toLowerCase(),
      );
      if (existing) {
        parentId = existing.id;
      } else {
        const created = await createFolder(seg, parentId);
        parentId = created.id;
      }
    }
    return parentId;
  };

  const handleImportLibraryFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || archiveBusy) return;
    setArchiveBusy('import');
    let importedDesigns = 0;
    let importedAssets = 0;
    let duplicateCount = 0;
    let createdFolders = 0;
    let skippedCount = 0;
    const initialFolderCount = (useDesignStore.getState().index.folders ?? []).length;
    try {
      const files = Array.from(fileList);
      for (const file of files) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.zip')) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const parsed = await parseLibraryArchiveZip(bytes);
          skippedCount += parsed.skipped.length;
          for (const pathSegs of parsed.folderPaths) {
            await ensureFolderPath(pathSegs, activeFolderId);
          }
          for (const item of parsed.designs) {
            const targetFolderId = await ensureFolderPath(item.folderPath, activeFolderId);
            const res = await importDesignToLibrary(item.doc, targetFolderId, item.thumbnailBytes);
            if (res.skippedDuplicate) duplicateCount += 1;
            else importedDesigns += 1;
          }
          for (const asset of parsed.assets) {
            const res = await importAssetFromArchive(asset);
            if (res.skippedDuplicate) duplicateCount += 1;
            else importedAssets += 1;
          }
          if (parsed.settings) {
            applyBackupPreferences(parsed.settings);
          }
        } else if (lower.endsWith('.krno') || lower.endsWith('.gcad')) {
          try {
            const text = await file.text();
            const doc = parseLooseDesignText(text, file.name);
            const res = await importDesignToLibrary(doc, activeFolderId);
            if (res.skippedDuplicate) duplicateCount += 1;
            else importedDesigns += 1;
          } catch {
            skippedCount += 1;
          }
        } else {
          skippedCount += 1;
        }
      }
      createdFolders = Math.max(
        0,
        (useDesignStore.getState().index.folders ?? []).length - initialFolderCount,
      );
      if (importedDesigns > 0 || createdFolders > 0 || importedAssets > 0) {
        const parts: string[] = [];
        if (importedDesigns > 0) {
          parts.push(`${importedDesigns} ${importedDesigns === 1 ? 'design' : 'designs'}`);
        }
        if (createdFolders > 0) {
          parts.push(`${createdFolders} ${createdFolders === 1 ? 'folder' : 'folders'}`);
        }
        if (importedAssets > 0) {
          parts.push(`${importedAssets} ${importedAssets === 1 ? 'asset' : 'assets'}`);
        }
        const notes: string[] = [];
        if (duplicateCount > 0) notes.push(`${duplicateCount} already up to date`);
        if (skippedCount > 0) notes.push(`${skippedCount} skipped`);
        const suffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';
        toast(`Imported ${parts.join(', ')}${suffix}`, { ms: 3400 });
      } else if (duplicateCount > 0) {
        toast(
          `Already up to date (${duplicateCount} unchanged ${duplicateCount === 1 ? 'item' : 'items'} skipped)`,
          { ms: 3200 },
        );
      } else {
        toast('No valid .krno, .gcad, or library .zip files found.', {
          kind: 'error',
          ms: 3400,
        });
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not import library.', {
        kind: 'error',
        ms: 3800,
      });
    } finally {
      setArchiveBusy(null);
      if (libraryImportInputRef.current) libraryImportInputRef.current.value = '';
    }
  };

  const canDropPayloadInto = (payload: DragPayload | null, targetFolderId: string | null): boolean => {
    if (!payload) return false;
    if (payload.kind === 'design') {
      return payload.ids.some((did) => {
        const design = index.designs.find((d) => d.id === did);
        const currentFid = design?.folderId ?? cloudFolderAssignments[did] ?? null;
        return currentFid !== targetFolderId;
      });
    }
    const folder = folderById.get(payload.id);
    if (!folder) return false;
    if (folder.id === targetFolderId) return false;
    if ((folder.parentId ?? null) === targetFolderId) return false;
    if (targetFolderId && isFolderDescendantOf(folders, targetFolderId, folder.id)) return false;
    return true;
  };

  const handleDragStartDesign = (event: React.DragEvent, id: string) => {
    const draggedIds =
      selectedIds.has(id) && selectedDesignEntries.length > 1
        ? selectedDesignEntries.map((e) => e.id)
        : [id];
    dragPayloadRef.current = { kind: 'design', id, ids: draggedIds };
    setDraggingIds(new Set(draggedIds));
    event.dataTransfer.effectAllowed = 'copyMove';
    try {
      event.dataTransfer.setData(DRAG_DESIGN_MIME, JSON.stringify(draggedIds));
      event.dataTransfer.setData('text/plain', id);
      if (draggedIds.length > 1) {
        const ghost = document.createElement('div');
        ghost.style.position = 'fixed';
        ghost.style.top = '-999px';
        ghost.style.left = '-999px';
        ghost.style.padding = '7px 12px';
        ghost.style.borderRadius = '8px';
        ghost.style.background = '#1e293b';
        ghost.style.color = '#f8fafc';
        ghost.style.border = '1.5px solid #3b82f6';
        ghost.style.boxShadow =
          '4px 4px 0 -1px #1e293b, 4px 4px 0 0.5px rgba(59,130,246,0.7), 0 8px 20px rgba(0,0,0,0.45)';
        ghost.style.fontSize = '12px';
        ghost.style.fontWeight = '600';
        ghost.style.fontFamily = 'system-ui, -apple-system, sans-serif';
        ghost.style.whiteSpace = 'nowrap';
        ghost.textContent = `Moving ${draggedIds.length} designs`;
        document.body.appendChild(ghost);
        event.dataTransfer.setDragImage(ghost, 20, 18);
        window.requestAnimationFrame(() => ghost.remove());
      }
    } catch {
      // ignore restricted dataTransfer
    }
  };

  const handleDragStartFolder = (event: React.DragEvent, id: string) => {
    dragPayloadRef.current = { kind: 'folder', id };
    event.dataTransfer.effectAllowed = 'move';
    try {
      event.dataTransfer.setData(DRAG_FOLDER_MIME, id);
      event.dataTransfer.setData('text/plain', id);
    } catch {
      // ignore
    }
  };

  const handleDragEnd = () => {
    dragPayloadRef.current = null;
    setDragOverTarget(null);
    setDraggingIds(new Set());
  };

  const handleDragOverTarget = (
    event: React.DragEvent,
    targetKey: string,
    targetFolderId: string | null,
  ) => {
    if (!canDropPayloadInto(dragPayloadRef.current, targetFolderId)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverTarget !== targetKey) setDragOverTarget(targetKey);
  };

  const handleDropInto = (event: React.DragEvent, targetFolderId: string | null) => {
    event.preventDefault();
    event.stopPropagation();
    const payload =
      dragPayloadRef.current ??
      (() => {
        const rawDesign = event.dataTransfer.getData(DRAG_DESIGN_MIME);
        if (rawDesign) {
          try {
            const parsed = JSON.parse(rawDesign);
            if (Array.isArray(parsed) && parsed.length > 0) {
              return { kind: 'design' as const, id: String(parsed[0]), ids: parsed.map(String) };
            }
          } catch {
            // fallback to plain single id
          }
          return { kind: 'design' as const, id: rawDesign, ids: [rawDesign] };
        }
        const folderId = event.dataTransfer.getData(DRAG_FOLDER_MIME);
        if (folderId) return { kind: 'folder' as const, id: folderId };
        return null;
      })();
    dragPayloadRef.current = null;
    setDragOverTarget(null);
    if (!payload || !canDropPayloadInto(payload, targetFolderId)) return;
    if (payload.kind === 'design') {
      const idsToMove = payload.ids;
      void (async () => {
        for (const did of idsToMove) {
          await moveDesignToFolder(did, targetFolderId);
        }
        if (idsToMove.length > 1) {
          const destName = targetFolderId
            ? folderById.get(targetFolderId)?.name ?? 'folder'
            : 'My Designs';
          toast(`Moved ${idsToMove.length} designs to ${destName}`, { ms: 2400 });
          clearSelection();
        }
      })();
    } else {
      void moveFolderToParent(payload.id, targetFolderId);
    }
  };

  const isTouch = device !== 'desktop';
  // Phones, tablets, portrait tablets, and narrow windows auto-close the drawer so
  // the 3D viewport isn't covered; wide desktop screens keep the drawer open beside the canvas.
  const shouldAutoClose = shouldAutoCloseDesignDrawer(
    device,
    viewportWidth,
    typeof window !== 'undefined' ? window.innerHeight : undefined,
  );
  const effectiveWidth = isTouch
    ? Math.min(width, Math.max(240, viewportWidth - 12))
    : width;

  const confirmLayout = pendingDelete
    ? (() => {
        const left = Math.max(8, Math.min(pendingDelete.x - 110, window.innerWidth - 236));
        const top = Math.max(8, Math.min(pendingDelete.y, window.innerHeight - 144));
        return {
          left,
          top,
          caret: Math.min(Math.max(pendingDelete.x - left - 5, 12), 216 - 12),
        };
      })()
    : null;

  const quotaRatio = Math.min(1, usage.designCount / Math.max(1, allowance.maxDesigns));

  const openUnifiedEntry = async (entry: UnifiedDesignEntry) => {
    if (openingId !== null || switching !== null || switchingId !== null) return;
    if (entry.id === activeId) {
      if (shouldAutoClose) toggleDrawer(false);
      return;
    }
    if (shouldAutoClose) toggleDrawer(false);
    if (!cloudAvailable || !user) {
      void openDesign(entry.id);
      return;
    }
    setOpeningId(entry.id);
    try {
      await openUnifiedDesign(entry.id, entry.name);
    } finally {
      setOpeningId(null);
    }
  };

  const commitInlineRename = async () => {
    if (!inlineRename || inlineRename.saving) return;
    const { kind, id, draft } = inlineRename;
    const trimmed = draft.trim();
    if (kind === 'folder') {
      const existingFolder = folderById.get(id);
      if (!trimmed || (existingFolder && trimmed === existingFolder.name)) {
        setInlineRename(null);
        return;
      }
      setInlineRename((prev) => (prev ? { ...prev, saving: true } : null));
      await renameFolder(id, trimmed);
      setInlineRename(null);
      return;
    }
    const existing = unifiedEntries.find((e) => e.id === id);
    if (!trimmed || (existing && trimmed === existing.name)) {
      setInlineRename(null);
      return;
    }
    setInlineRename((prev) => (prev ? { ...prev, saving: true } : null));
    const err = await renameDesign(id, trimmed);
    if (err) {
      toast(err, { kind: 'error', ms: 3000 });
      setInlineRename((prev) => (prev ? { ...prev, saving: false } : null));
    } else {
      setInlineRename(null);
    }
  };

  const openVersionHistory = async (entry: UnifiedDesignEntry) => {
    setHistoryModal({
      designId: entry.id,
      designName: entry.name,
      loading: true,
      versions: [],
      restoringVersion: null,
      error: null,
    });
    try {
      const versions = await listDesignVersions(entry.id);
      setHistoryModal((prev) =>
        prev && prev.designId === entry.id ? { ...prev, loading: false, versions } : prev,
      );
    } catch (err) {
      setHistoryModal((prev) =>
        prev && prev.designId === entry.id
          ? {
              ...prev,
              loading: false,
              error: err instanceof Error ? err.message : 'Could not load version history.',
            }
          : prev,
      );
    }
  };

  return (
    <aside
      ref={drawerRef}
      role="dialog"
      aria-label="Designs"
      onPointerDownCapture={raiseDrawer}
      style={{
        ...panel,
        zIndex: surfaceZ,
        width: effectiveWidth,
      }}
    >
      <style>{`
        .gcad-design-card:hover .gcad-design-act,
        .gcad-design-card:focus-within .gcad-design-act { opacity: 1; }
        .gcad-design-act:hover { background: var(--gcad-hover-fill); color: var(--gcad-text); }
        .gcad-cloud-cta:hover { border-color: var(--gcad-accent-border-strong); background: var(--gcad-accent-soft); }
        .gcad-new-design:hover { filter: brightness(1.08); }
        /* No hover on a tablet: keep all actions reachable. */
        @media (hover: none) { .gcad-design-act { opacity: 1; } }
        @keyframes gcad-confirm-in {
          from { opacity: 0; transform: translateY(-3px); }
          to { opacity: 1; transform: none; }
        }
      `}</style>

      <header style={header}>
        {cloudAvailable ? (
          <button
            type="button"
            className="gcad-cloud-cta"
            onClick={() => {
              if (shouldAutoClose) toggleDrawer(false);
              if (user) useSettingsStore.getState().openSettings('account');
              else openAuthModal();
            }}
            title={user ? 'Open Cloud & Account Settings' : 'Sign in for cloud sync'}
            style={headerAccountBtnStyle}
          >
            {user ? (
              <>
                {user.avatarUrl ? (
                  <img src={user.avatarUrl} alt="" style={miniAvatarStyle} />
                ) : (
                  <span style={miniAvatarFallbackStyle}>
                    <Cloud size={11} />
                  </span>
                )}
                <span style={slimAccountMain}>
                  <span style={slimAccountTopRow}>
                    <span style={accountNameStyle}>{user.name || user.email}</span>
                    <span style={quotaSummaryText}>
                      {usage.designCount}/{allowance.maxDesigns}
                    </span>
                  </span>
                  <span style={quotaTrackStyle}>
                    <span style={{ ...quotaFillStyle, display: 'block', width: `${Math.round(quotaRatio * 100)}%` }} />
                  </span>
                </span>
              </>
            ) : (
              <>
                <span style={miniAvatarFallbackStyle}>
                  <Cloud size={11} />
                </span>
                <span style={{ flex: 1, minWidth: 0, textAlign: 'left', fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  Sign in
                </span>
              </>
            )}
          </button>
        ) : (
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              color: cssVar('text'),
              flex: '1 1 56px',
              minWidth: 56,
              whiteSpace: 'nowrap',
            }}
          >
            Designs
          </span>
        )}
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
            marginLeft: 'auto',
          }}
        >
          <button
            type="button"
            className="gcad-new-design"
            title="New design"
            aria-label="New design"
            onClick={() => {
              if (shouldAutoClose) toggleDrawer(false);
              void newDesign();
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              height: isTouch ? 28 : 24,
              padding: '0 8px',
              borderRadius: 6,
              border: `1px solid ${cssVar('accent-border-strong')}`,
              background: cssVar('accent-soft'),
              color: cssVar('accent'),
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              flexShrink: 0,
              fontFamily: 'inherit',
              whiteSpace: 'nowrap',
            }}
          >
            <Plus size={12} />
            <span>New</span>
          </button>
          <button
            type="button"
            aria-label="Thumbnails"
            aria-pressed={view === 'grid'}
            title="Thumbnails"
            onClick={() => setView('grid')}
            style={{ ...toggleButton(view === 'grid'), ...(isTouch ? { width: 28, height: 28 } : null) }}
          >
            <LayoutGrid size={isTouch ? 14 : 13} />
          </button>
          <button
            type="button"
            aria-label="List"
            aria-pressed={view === 'list'}
            title="List"
            onClick={() => setView('list')}
            style={{ ...toggleButton(view === 'list'), ...(isTouch ? { width: 28, height: 28 } : null) }}
          >
            <List size={isTouch ? 14 : 13} />
          </button>
          <button
            type="button"
            aria-label="Close designs"
            title="Close"
            onClick={() => toggleDrawer(false)}
            style={{ ...toggleButton(false), ...(isTouch ? { width: 28, height: 28 } : null) }}
          >
            <X size={isTouch ? 15 : 13} />
          </button>
        </div>
      </header>

      <div
        style={{
          margin: '8px 10px 6px',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          flexShrink: 0,
        }}
      >
        <div
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 8px',
            borderRadius: 7,
            border: `1px solid ${cssVar('border')}`,
            background: cssVar('input-bg'),
          }}
        >
          <Search size={13} color={cssVar('text-muted')} style={{ flexShrink: 0 }} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.stopPropagation();
                setSearchQuery('');
              }
            }}
            placeholder="Search designs…"
            aria-label="Search designs"
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              color: cssVar('text'),
              fontSize: 12,
              fontFamily: 'inherit',
            }}
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setSearchQuery('')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                border: 'none',
                background: 'transparent',
                color: cssVar('text-muted'),
                cursor: 'pointer',
                padding: 1,
              }}
            >
              <X size={12} />
            </button>
          ) : null}
        </div>
        <button
          ref={newFolderBtnRef}
          type="button"
          className="gcad-cloud-cta"
          title="New folder"
          aria-label="New folder"
          onClick={() => void handleCreateFolder()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: isTouch ? 32 : 28,
            height: isTouch ? 32 : 28,
            borderRadius: 7,
            border: `1px solid ${cssVar('border')}`,
            background: cssVar('section-bg'),
            color: cssVar('text-secondary'),
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <FolderPlus size={14} />
        </button>
      </div>

      {activeFolderId && !isSearching ? (
        <nav
          aria-label="Folder path"
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 2,
            margin: '0 10px 6px',
            padding: '4px 6px',
            borderRadius: 6,
            background: cssVar('section-bg'),
            border: `1px solid ${cssVar('border-subtle')}`,
            fontSize: 11.5,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={() => setActiveFolder(null)}
            onDragOver={(e) => handleDragOverTarget(e, 'crumb:root', null)}
            onDragLeave={() => {
              if (dragOverTarget === 'crumb:root') setDragOverTarget(null);
            }}
            onDrop={(e) => handleDropInto(e, null)}
            title="Drop here to move to root"
            style={{
              ...crumbBtnStyle(false, dragOverTarget === 'crumb:root'),
            }}
          >
            My Designs
          </button>
          {breadcrumbs.map((crumb, idx) => {
            const isCurrent = idx === breadcrumbs.length - 1;
            const dropKey = `crumb:${crumb.id}`;
            return (
              <React.Fragment key={crumb.id}>
                <ChevronRight size={11} color={cssVar('text-muted')} style={{ flexShrink: 0 }} />
                <button
                  type="button"
                  onClick={() => {
                    if (!isCurrent) setActiveFolder(crumb.id);
                  }}
                  onDragOver={(e) => {
                    if (!isCurrent) handleDragOverTarget(e, dropKey, crumb.id);
                  }}
                  onDragLeave={() => {
                    if (dragOverTarget === dropKey) setDragOverTarget(null);
                  }}
                  onDrop={(e) => {
                    if (!isCurrent) handleDropInto(e, crumb.id);
                  }}
                  style={crumbBtnStyle(isCurrent, dragOverTarget === dropKey)}
                >
                  {crumb.name}
                </button>
              </React.Fragment>
            );
          })}
        </nav>
      ) : null}

      {localFolderStatus === 'unlinked' && !storageWarningDismissed ? (
        <div
          role="note"
          style={{
            margin: '0 10px 6px',
            padding: '7px 8px',
            borderRadius: 7,
            border: '1px solid rgba(245, 158, 11, 0.45)',
            background: 'rgba(245, 158, 11, 0.12)',
            color: cssVar('text'),
            fontSize: 11,
            lineHeight: 1.4,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
            <AlertTriangle
              size={13}
              color="#f59e0b"
              style={{ flexShrink: 0, marginTop: 1 }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong style={{ color: '#f59e0b' }}>Local browser storage:</strong> Clearing browser
              site data deletes unsynced designs.{' '}
              {localFolderSupported
                ? 'Link a folder on your PC to auto-save & migrate your library to disk, or use Export ZIP.'
                : 'Use Export ZIP below to back up your library.'}
            </div>
            <button
              type="button"
              aria-label="Dismiss storage warning"
              title="Dismiss"
              onClick={() => setStorageWarningDismissed(true)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                border: 'none',
                background: 'transparent',
                color: cssVar('text-muted'),
                cursor: 'pointer',
                padding: 1,
                flexShrink: 0,
              }}
            >
              <X size={12} />
            </button>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: localFolderSupported ? 'space-between' : 'flex-end',
              gap: 6,
              marginTop: 6,
            }}
          >
            {localFolderSupported ? (
              <button
                type="button"
                onClick={() => void handleLinkLocalFolder()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  border: '1px solid rgba(245, 158, 11, 0.55)',
                  background: 'rgba(245, 158, 11, 0.2)',
                  color: '#f59e0b',
                  borderRadius: 5,
                  padding: '3px 8px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                }}
              >
                <HardDrive size={11} />
                <span>Link Local Folder</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setStorageWarningDismissed(true);
                try {
                  window.localStorage.setItem(STORAGE_WARNING_DISMISSED_KEY, '1');
                } catch {
                  // ignore storage errors
                }
              }}
              style={{
                border: 'none',
                background: 'transparent',
                color: cssVar('text-muted'),
                fontSize: 10.5,
                fontWeight: 500,
                cursor: 'pointer',
                padding: '1px 2px',
                fontFamily: 'inherit',
                textDecoration: 'underline',
              }}
            >
              Don&apos;t show again
            </button>
          </div>
        </div>
      ) : null}

      <div
        className="gcad-scroll"
        style={scrollArea}
        onClick={(e) => {
          if (e.target === e.currentTarget && selectedIds.size > 0) clearSelection();
        }}
      >
        {visibleFolders.length === 0 && filteredEntries.length === 0 ? (
          <p style={empty}>
            {isSearching
              ? 'No matching designs or folders.'
              : activeFolderId
                ? 'This folder is empty. Drag designs here or click + New.'
                : 'No designs yet.'}
          </p>
        ) : view === 'grid' ? (
          <div style={grid}>
            {visibleFolders.map((folder) => (
              <FolderCard
                key={folder.id}
                folder={folder}
                layout="grid"
                itemCount={folderCounts.get(folder.id) ?? 0}
                containsActive={activeDesignFolderAncestorIds.has(folder.id)}
                selected={selectedIds.has(`folder:${folder.id}`)}
                isTouch={isTouch}
                inlineRenameDraft={
                  inlineRename?.kind === 'folder' && inlineRename.id === folder.id
                    ? inlineRename.draft
                    : null
                }
                dragOver={dragOverTarget === `folder:${folder.id}`}
                onSelect={() => selectFolderEntry(folder.id)}
                onOpen={() => {
                  if (isSearching) setSearchQuery('');
                  setActiveFolder(folder.id);
                }}
                onStartInlineRename={() => {
                  setInlineRename({ kind: 'folder', id: folder.id, draft: folder.name, saving: false });
                }}
                onInlineRenameChange={(next) =>
                  setInlineRename((prev) =>
                    prev && prev.kind === 'folder' && prev.id === folder.id ? { ...prev, draft: next } : prev,
                  )
                }
                onInlineRenameCommit={() => void commitInlineRename()}
                onInlineRenameCancel={() => setInlineRename(null)}
                onRename={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setPendingRename({
                    kind: 'folder',
                    id: folder.id,
                    originalName: folder.name,
                    draft: folder.name,
                    error: null,
                    saving: false,
                    x: rect.left,
                    y: rect.bottom + 6,
                  });
                }}
                onDelete={(e) => {
                  e.stopPropagation();
                  askDeleteFolder(folder, e);
                }}
                onContextMenu={(e) => openFolderContextMenu(e, folder)}
                onDragStart={(e) => handleDragStartFolder(e, folder.id)}
                onDragEnd={handleDragEnd}
                onDragOver={(e) => handleDragOverTarget(e, `folder:${folder.id}`, folder.id)}
                onDragLeave={() => {
                  if (dragOverTarget === `folder:${folder.id}`) setDragOverTarget(null);
                }}
                onDrop={(e) => handleDropInto(e, folder.id)}
              />
            ))}
            {filteredEntries.map((entry) => (
              <UnifiedDesignCard
                key={entry.id}
                entry={entry}
                layout="grid"
                active={entry.id === activeId}
                selected={selectedIds.has(entry.id)}
                dragging={draggingIds.has(entry.id)}
                canInlineRename={selectedIds.size === 1 && selectedIds.has(entry.id)}
                busy={openingId === entry.id || switchingId === entry.id}
                anyLoading={
                  openingId !== null ||
                  switching !== null ||
                  switchingId !== null ||
                  thumbRefreshProgress !== null
                }
                isTouch={isTouch}
                inlineRenameDraft={
                  inlineRename?.kind === 'design' && inlineRename.id === entry.id
                    ? inlineRename.draft
                    : null
                }
                thumbSrc={thumbSrcFor(entry, pictures[entry.id])}
                cloudAvailable={cloudAvailable && Boolean(user)}
                syncState={designSyncStatus[entry.id]}
                syncError={designSyncError[entry.id]}
                folderBadge={
                  isSearching && folderIdForEntry(entry)
                    ? folderById.get(folderIdForEntry(entry)!)?.name ?? null
                    : null
                }
                onSelect={(e) => selectDesignEntry(entry.id, e)}
                onOpen={() => void openUnifiedEntry(entry)}
                onStartInlineRename={() => {
                  if (!entry.local) return;
                  setInlineRename({ kind: 'design', id: entry.id, draft: entry.name, saving: false });
                }}
                onInlineRenameChange={(next) =>
                  setInlineRename((prev) =>
                    prev && prev.kind === 'design' && prev.id === entry.id ? { ...prev, draft: next } : prev,
                  )
                }
                onInlineRenameCommit={() => void commitInlineRename()}
                onInlineRenameCancel={() => setInlineRename(null)}
                onCopy={() => void duplicateDesign(entry.id)}
                onToggleCloud={() => {
                  if (entry.local) void toggleDesignCloudSync(entry.id);
                  else void openUnifiedEntry(entry);
                }}
                onDelete={(e) => {
                  e.stopPropagation();
                  if (entry.local) {
                    askDelete(entry, e);
                  } else {
                    void deleteFromCloudOnly(entry.id);
                  }
                }}
                onContextMenu={(e) => openContextMenu(e, entry)}
                onDragStart={(e) => handleDragStartDesign(e, entry.id)}
                onDragEnd={handleDragEnd}
              />
            ))}
          </div>
        ) : (
          <div style={list}>
            {visibleFolders.map((folder) => (
              <FolderCard
                key={folder.id}
                folder={folder}
                layout="list"
                itemCount={folderCounts.get(folder.id) ?? 0}
                containsActive={activeDesignFolderAncestorIds.has(folder.id)}
                selected={selectedIds.has(`folder:${folder.id}`)}
                isTouch={isTouch}
                inlineRenameDraft={
                  inlineRename?.kind === 'folder' && inlineRename.id === folder.id
                    ? inlineRename.draft
                    : null
                }
                dragOver={dragOverTarget === `folder:${folder.id}`}
                onSelect={() => selectFolderEntry(folder.id)}
                onOpen={() => {
                  if (isSearching) setSearchQuery('');
                  setActiveFolder(folder.id);
                }}
                onStartInlineRename={() => {
                  setInlineRename({ kind: 'folder', id: folder.id, draft: folder.name, saving: false });
                }}
                onInlineRenameChange={(next) =>
                  setInlineRename((prev) =>
                    prev && prev.kind === 'folder' && prev.id === folder.id ? { ...prev, draft: next } : prev,
                  )
                }
                onInlineRenameCommit={() => void commitInlineRename()}
                onInlineRenameCancel={() => setInlineRename(null)}
                onRename={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setPendingRename({
                    kind: 'folder',
                    id: folder.id,
                    originalName: folder.name,
                    draft: folder.name,
                    error: null,
                    saving: false,
                    x: rect.left,
                    y: rect.bottom + 6,
                  });
                }}
                onDelete={(e) => {
                  e.stopPropagation();
                  askDeleteFolder(folder, e);
                }}
                onContextMenu={(e) => openFolderContextMenu(e, folder)}
                onDragStart={(e) => handleDragStartFolder(e, folder.id)}
                onDragEnd={handleDragEnd}
                onDragOver={(e) => handleDragOverTarget(e, `folder:${folder.id}`, folder.id)}
                onDragLeave={() => {
                  if (dragOverTarget === `folder:${folder.id}`) setDragOverTarget(null);
                }}
                onDrop={(e) => handleDropInto(e, folder.id)}
              />
            ))}
            {filteredEntries.map((entry) => (
              <UnifiedDesignCard
                key={entry.id}
                entry={entry}
                layout="list"
                active={entry.id === activeId}
                selected={selectedIds.has(entry.id)}
                dragging={draggingIds.has(entry.id)}
                canInlineRename={selectedIds.size === 1 && selectedIds.has(entry.id)}
                busy={openingId === entry.id || switchingId === entry.id}
                anyLoading={
                  openingId !== null ||
                  switching !== null ||
                  switchingId !== null ||
                  thumbRefreshProgress !== null
                }
                isTouch={isTouch}
                inlineRenameDraft={
                  inlineRename?.kind === 'design' && inlineRename.id === entry.id
                    ? inlineRename.draft
                    : null
                }
                thumbSrc={thumbSrcFor(entry, pictures[entry.id])}
                cloudAvailable={cloudAvailable && Boolean(user)}
                syncState={designSyncStatus[entry.id]}
                syncError={designSyncError[entry.id]}
                folderBadge={
                  isSearching && folderIdForEntry(entry)
                    ? folderById.get(folderIdForEntry(entry)!)?.name ?? null
                    : null
                }
                onSelect={(e) => selectDesignEntry(entry.id, e)}
                onOpen={() => void openUnifiedEntry(entry)}
                onStartInlineRename={() => {
                  if (!entry.local) return;
                  setInlineRename({ kind: 'design', id: entry.id, draft: entry.name, saving: false });
                }}
                onInlineRenameChange={(next) =>
                  setInlineRename((prev) =>
                    prev && prev.kind === 'design' && prev.id === entry.id ? { ...prev, draft: next } : prev,
                  )
                }
                onInlineRenameCommit={() => void commitInlineRename()}
                onInlineRenameCancel={() => setInlineRename(null)}
                onCopy={() => void duplicateDesign(entry.id)}
                onToggleCloud={() => {
                  if (entry.local) void toggleDesignCloudSync(entry.id);
                  else void openUnifiedEntry(entry);
                }}
                onDelete={(e) => {
                  e.stopPropagation();
                  if (entry.local) {
                    askDelete(entry, e);
                  } else {
                    void deleteFromCloudOnly(entry.id);
                  }
                }}
                onContextMenu={(e) => openContextMenu(e, entry)}
                onDragStart={(e) => handleDragStartDesign(e, entry.id)}
                onDragEnd={handleDragEnd}
              />
            ))}
          </div>
        )}
      </div>

      <footer
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          padding: '7px 10px',
          borderTop: `1px solid ${cssVar('border-subtle')}`,
          flexShrink: 0,
        }}
      >
        <input
          ref={libraryImportInputRef}
          type="file"
          accept=".zip,.krno,.gcad"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => void handleImportLibraryFiles(e.target.files)}
        />
        {localFolderSupported ? (
          <div ref={localFolderMenuRef} style={{ position: 'relative', flex: 1, minWidth: 0 }}>
            {localFolderMenuOpen && localFolderStatus !== 'unlinked' ? (
              <div
                role="dialog"
                aria-label="Local folder sync details"
                style={{
                  position: 'absolute',
                  left: 0,
                  right: -132,
                  bottom: 'calc(100% + 6px)',
                  zIndex: 60,
                  borderRadius: 8,
                  border: `1px solid ${cssVar('border-strong')}`,
                  background: cssVar('surface-solid'),
                  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.35)',
                  padding: '9px 10px',
                  fontSize: 11.5,
                  color: cssVar('text'),
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                  <FolderCheck
                    size={14}
                    color={
                      localFolderStatus === 'connected' || localFolderStatus === 'syncing'
                        ? '#22c55e'
                        : '#f59e0b'
                    }
                    style={{ flexShrink: 0 }}
                  />
                  <span
                    style={{
                      fontWeight: 600,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      flex: 1,
                    }}
                    title={localFolderName ?? undefined}
                  >
                    {localFolderName || 'Local Folder'}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.4, marginBottom: 8 }}>
                  {localFolderStatus === 'syncing'
                    ? 'Saving designs, folders & assets to disk…'
                    : localFolderStatus === 'needs-permission'
                      ? 'Browser needs permission to resume writing to this folder.'
                      : localFolderStatus === 'error'
                        ? localFolderError || 'Could not write to this folder.'
                        : (
                          <>
                            <span style={{ color: '#22c55e', fontWeight: 600 }}>Saved on disk</span>
                            {localFolderLastSyncedAt ? ` · ${formatWhen(localFolderLastSyncedAt)}` : ''}
                            {localFolderCounts ? (
                              <div style={{ marginTop: 2 }}>
                                {localFolderCounts.designs}{' '}
                                {localFolderCounts.designs === 1 ? 'design' : 'designs'}
                                {localFolderCounts.folders > 0
                                  ? ` · ${localFolderCounts.folders} ${localFolderCounts.folders === 1 ? 'folder' : 'folders'}`
                                  : ''}
                                {localFolderCounts.assets > 0
                                  ? ` · ${localFolderCounts.assets} ${localFolderCounts.assets === 1 ? 'asset' : 'assets'}`
                                  : ''}
                              </div>
                            ) : null}
                          </>
                        )}
                  <div style={{ fontSize: 10, opacity: 0.75, marginTop: 3 }}>
                    Auto-mirrors `.krno` files, folders &amp; `_assets/` directly to disk.
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {localFolderStatus === 'needs-permission' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setLocalFolderMenuOpen(false);
                        void handleReconnectLocalFolder();
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        height: 26,
                        borderRadius: 6,
                        border: '1px solid rgba(245, 158, 11, 0.55)',
                        background: 'rgba(245, 158, 11, 0.18)',
                        color: '#f59e0b',
                        fontSize: 11.5,
                        fontWeight: 600,
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      <RefreshCw size={12} />
                      <span>Reconnect Folder</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={localFolderStatus === 'syncing'}
                      onClick={() => {
                        void syncLocalFolderNow().then(() => {
                          toast(`Saved to "${localFolderName}" on disk`, { ms: 2200 });
                        });
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        height: 26,
                        padding: '0 8px',
                        borderRadius: 6,
                        border: `1px solid ${cssVar('border')}`,
                        background: cssVar('section-bg'),
                        color: cssVar('text'),
                        fontSize: 11.5,
                        fontWeight: 500,
                        cursor: localFolderStatus === 'syncing' ? 'wait' : 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      <RefreshCw size={12} />
                      <span>{localFolderStatus === 'syncing' ? 'Saving…' : 'Save to Disk Now'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={localFolderStatus === 'syncing'}
                    onClick={() => {
                      setLocalFolderMenuOpen(false);
                      void deduplicateLocalDesigns().then((removed) => {
                        if (removed > 0) {
                          toast(`Removed ${removed} duplicate ${removed === 1 ? 'copy' : 'copies'}`, { ms: 3000 });
                          void syncLocalFolderNow({ includeCloud: false });
                        } else {
                          toast('No duplicate designs found', { ms: 2200 });
                        }
                      });
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      height: 26,
                      padding: '0 8px',
                      borderRadius: 6,
                      border: `1px solid ${cssVar('border')}`,
                      background: cssVar('section-bg'),
                      color: cssVar('text-secondary'),
                      fontSize: 11,
                      fontWeight: 500,
                      cursor: localFolderStatus === 'syncing' ? 'wait' : 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    <Trash2 size={11} />
                    <span>Remove Duplicate Copies</span>
                  </button>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      type="button"
                      onClick={() => {
                        setLocalFolderMenuOpen(false);
                        void handleLinkLocalFolder();
                      }}
                      style={{
                        flex: 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 5,
                        height: 26,
                        padding: '0 8px',
                        borderRadius: 6,
                        border: `1px solid ${cssVar('border')}`,
                        background: cssVar('section-bg'),
                        color: cssVar('text-secondary'),
                        fontSize: 11,
                        fontWeight: 500,
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      <FolderOpen size={11} />
                      <span>Change Folder…</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const prevName = localFolderName;
                        setLocalFolderMenuOpen(false);
                        void unlinkLocalFolder();
                        toast(`Unlinked "${prevName}" (files kept on disk)`, { ms: 2600 });
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 4,
                        height: 26,
                        padding: '0 8px',
                        borderRadius: 6,
                        border: `1px solid ${cssVar('border')}`,
                        background: cssVar('section-bg'),
                        color: cssVar('text-muted'),
                        fontSize: 11,
                        fontWeight: 500,
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      <Unlink size={11} />
                      <span>Unlink</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : null}

            {localFolderStatus === 'unlinked' ? (
              <button
                type="button"
                className="gcad-cloud-cta"
                onClick={() => void handleLinkLocalFolder()}
                title="Choose a folder on your PC to automatically save designs, folders & assets"
                style={{
                  width: '100%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  height: isTouch ? 30 : 26,
                  padding: '0 8px',
                  borderRadius: 6,
                  border: `1px solid ${cssVar('border')}`,
                  background: cssVar('section-bg'),
                  color: cssVar('text'),
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                }}
              >
                <HardDrive size={12} color={cssVar('accent')} style={{ flexShrink: 0 }} />
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>Link Disk Folder</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setLocalFolderMenuOpen((v) => !v)}
                aria-expanded={localFolderMenuOpen}
                title={
                  localFolderStatus === 'connected'
                    ? `Saving locally to "${localFolderName}" on disk (click for options)`
                    : `Local folder: ${localFolderName}`
                }
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 5,
                  height: isTouch ? 30 : 26,
                  padding: '0 8px',
                  borderRadius: 6,
                  border:
                    localFolderStatus === 'connected' || localFolderStatus === 'syncing'
                      ? '1px solid rgba(34, 197, 94, 0.4)'
                      : '1px solid rgba(245, 158, 11, 0.5)',
                  background:
                    localFolderStatus === 'connected' || localFolderStatus === 'syncing'
                      ? 'rgba(34, 197, 94, 0.1)'
                      : 'rgba(245, 158, 11, 0.12)',
                  color: cssVar('text'),
                  fontSize: 11,
                  fontWeight: 500,
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  textAlign: 'left',
                }}
              >
                <FolderCheck
                  size={12}
                  color={
                    localFolderStatus === 'connected' || localFolderStatus === 'syncing'
                      ? '#22c55e'
                      : '#f59e0b'
                  }
                  style={{ flexShrink: 0 }}
                />
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {localFolderStatus === 'syncing'
                    ? 'Saving…'
                    : localFolderStatus === 'needs-permission'
                      ? `Reconnect ${localFolderName}`
                      : localFolderStatus === 'error'
                        ? `Error: ${localFolderName}`
                        : `${localFolderName} · On disk`}
                </span>
                {localFolderMenuOpen ? (
                  <ChevronDown size={11} style={{ opacity: 0.7, flexShrink: 0 }} />
                ) : (
                  <ChevronUp size={11} style={{ opacity: 0.7, flexShrink: 0 }} />
                )}
              </button>
            )}
          </div>
        ) : null}

        <button
          type="button"
          className="gcad-cloud-cta"
          disabled={archiveBusy !== null}
          onClick={() => void handleExportLibrary()}
          title="Export entire library (designs, folders & assets) as ZIP"
          aria-label="Export library as ZIP"
          style={{
            ...(localFolderSupported ? { flexShrink: 0, padding: '0 6px' } : { flex: 1, padding: '0 8px' }),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 3,
            height: isTouch ? 30 : 26,
            borderRadius: 6,
            border: `1px solid ${cssVar('border')}`,
            background: cssVar('section-bg'),
            color: cssVar('text-secondary'),
            fontSize: 10.5,
            fontWeight: 500,
            cursor: archiveBusy ? 'wait' : 'pointer',
            fontFamily: 'inherit',
            whiteSpace: 'nowrap',
          }}
        >
          <Download size={11} />
          <span>{archiveBusy === 'export' ? '…' : 'Export'}</span>
        </button>
        <button
          type="button"
          className="gcad-cloud-cta"
          disabled={archiveBusy !== null}
          onClick={() => libraryImportInputRef.current?.click()}
          title="Import a library .zip backup or .krno / .gcad files"
          aria-label="Import library or design files"
          style={{
            ...(localFolderSupported ? { flexShrink: 0, padding: '0 6px' } : { flex: 1, padding: '0 8px' }),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 3,
            height: isTouch ? 30 : 26,
            borderRadius: 6,
            border: `1px solid ${cssVar('border')}`,
            background: cssVar('section-bg'),
            color: cssVar('text-secondary'),
            fontSize: 10.5,
            fontWeight: 500,
            cursor: archiveBusy ? 'wait' : 'pointer',
            fontFamily: 'inherit',
            whiteSpace: 'nowrap',
          }}
        >
          <Upload size={11} />
          <span>{archiveBusy === 'import' ? '…' : 'Import'}</span>
        </button>
      </footer>

      {pendingWorkspaceDrop ? (
        <div
          ref={workspaceDropRef}
          role="dialog"
          aria-label="Drop designs onto workspace"
          style={{
            ...confirmPanel,
            width: 248,
            left: Math.max(8, Math.min(pendingWorkspaceDrop.x - 124, window.innerWidth - 260)),
            top: Math.max(8, Math.min(pendingWorkspaceDrop.y - 12, window.innerHeight - 170)),
            animation: 'gcad-confirm-in 120ms ease-out',
          }}
        >
          <p style={confirmText}>
            {pendingWorkspaceDrop.entries.length === 1 ? (
              <>
                Drop <strong>{pendingWorkspaceDrop.entries[0].name}</strong>
              </>
            ) : (
              <>
                Drop <strong>{pendingWorkspaceDrop.entries.length} designs</strong>
              </>
            )}
          </p>
          <p style={confirmHint}>Insert into this design or open in new tabs?</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <button
              type="button"
              autoFocus
              onClick={() => {
                const targets = pendingWorkspaceDrop.entries;
                setPendingWorkspaceDrop(null);
                const localTargets = targets.filter((t) => Boolean(t.local));
                if (localTargets.length === 0) {
                  toast('Download cloud-only designs first before inserting.', {
                    kind: 'error',
                    ms: 3000,
                  });
                  return;
                }
                toast(
                  localTargets.length === 1
                    ? `Inserting "${localTargets[0].name}"…`
                    : `Inserting ${localTargets.length} designs…`,
                  { ms: 2200 },
                );
                void (async () => {
                  const { inserted, errors } = await insertSavedDesignsIntoWorkspace(
                    localTargets.map((t) => ({ id: t.id, name: t.name })),
                  );
                  for (const err of errors) {
                    toast(err, { kind: 'error', ms: 3800 });
                  }
                  if (inserted > 0) {
                    toast(
                      inserted === 1
                        ? `Inserted "${localTargets[0].name}" into current design`
                        : `Inserted ${inserted} designs into current design`,
                      { ms: 2600 },
                    );
                  }
                })();
              }}
              style={{
                ...cancelButton,
                background: cssVar('accent'),
                color: '#ffffff',
                borderColor: cssVar('accent'),
                fontWeight: 600,
                textAlign: 'center',
              }}
            >
              Insert into Current Design
            </button>
            <button
              type="button"
              onClick={() => {
                const targets = pendingWorkspaceDrop.entries;
                setPendingWorkspaceDrop(null);
                if (targets.length === 1) {
                  void openUnifiedEntry(targets[0]);
                } else {
                  void handleOpenMultiple(targets);
                }
              }}
              style={{ ...cancelButton, textAlign: 'center' }}
            >
              {pendingWorkspaceDrop.entries.length === 1
                ? 'Open in New Tab'
                : `Open ${pendingWorkspaceDrop.entries.length} in New Tabs`}
            </button>
            <button
              type="button"
              onClick={() => setPendingWorkspaceDrop(null)}
              style={{
                ...cancelButton,
                background: 'transparent',
                borderColor: 'transparent',
                color: cssVar('text-secondary'),
                textAlign: 'center',
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {pendingDelete && confirmLayout ? (
        <div
          ref={confirmRef}
          role="alertdialog"
          aria-label={`Delete ${pendingDelete.name}?`}
          style={{
            ...confirmPanel,
            left: confirmLayout.left,
            top: confirmLayout.top,
            animation: 'gcad-confirm-in 120ms ease-out',
          }}
        >
          <span
            aria-hidden
            style={{
              position: 'absolute',
              top: -5,
              left: confirmLayout.caret,
              width: 9,
              height: 9,
              background: cssVar('surface-solid'),
              borderLeft: `1px solid ${cssVar('border-strong')}`,
              borderTop: `1px solid ${cssVar('border-strong')}`,
              transform: 'rotate(45deg)',
            }}
          />
          <p style={confirmText}>
            {pendingDelete.kind === 'folder' ? (
              <>
                Remove folder <strong>{pendingDelete.name}</strong>?
              </>
            ) : (
              <>
                Delete <strong>{pendingDelete.name}</strong>?
              </>
            )}
          </p>
          <p style={confirmHint}>
            {pendingDelete.kind === 'folder'
              ? (pendingDelete.itemCount ?? 0) > 0
                ? `Moves ${pendingDelete.itemCount} ${pendingDelete.itemCount === 1 ? 'design' : 'designs'} to ${pendingDelete.parentName ?? 'My Designs'}. No designs are deleted.`
                : 'Folder is empty.'
              : pendingDelete.kind === 'multi-design'
                ? pendingDelete.cloudSynced
                  ? `Deletes ${pendingDelete.itemCount ?? 0} designs from this browser.`
                  : 'This cannot be undone.'
                : pendingDelete.cloudSynced
                  ? 'Deletes the copy in this browser.'
                  : 'This cannot be undone.'}
          </p>
          {(pendingDelete.kind === 'design' || pendingDelete.kind === 'multi-design') &&
          pendingDelete.cloudSynced ? (
            <label style={confirmCheckLabel}>
              <input
                type="checkbox"
                checked={alsoDeleteCloud}
                onChange={(e) => setAlsoDeleteCloud(e.target.checked)}
              />
              <span>Also remove from cloud</span>
            </label>
          ) : null}
          <div style={confirmRow}>
            <button
              type="button"
              autoFocus
              onClick={() => {
                const target = pendingDelete;
                const deleteCloud = target.cloudSynced && alsoDeleteCloud;
                setPendingDelete(null);
                if (target.kind === 'folder' && target.folder) {
                  void handleDeleteFolder(target.folder);
                  return;
                }
                if (target.kind === 'multi-design' && target.entries) {
                  const targets = target.entries;
                  clearSelection();
                  void (async () => {
                    for (const entry of targets) {
                      if (deleteCloud && (entry.cloud || entry.local?.cloudSynced)) {
                        await deleteFromCloudOnly(entry.id);
                      }
                      if (entry.local) {
                        await deleteDesign(entry.id);
                      } else if (entry.cloud) {
                        await deleteFromCloudOnly(entry.id);
                      }
                    }
                    toast(`Deleted ${targets.length} designs`, { ms: 2400 });
                  })();
                  return;
                }
                void (async () => {
                  if (deleteCloud) await deleteFromCloudOnly(target.id);
                  await deleteDesign(target.id);
                })();
              }}
              style={dangerButton}
            >
              {pendingDelete.kind === 'folder' ? 'Remove' : 'Delete'}
            </button>
            <button type="button" onClick={() => setPendingDelete(null)} style={cancelButton}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {pendingRename ? (
        <div
          ref={renameRef}
          role="dialog"
          aria-label={`Rename ${pendingRename.originalName}`}
          style={{
            ...confirmPanel,
            width: 248,
            left: Math.max(8, Math.min(pendingRename.x, window.innerWidth - 264)),
            top: Math.max(8, Math.min(pendingRename.y, window.innerHeight - 160)),
          }}
        >
          <p style={confirmText}>
            {pendingRename.kind === 'folder' ? 'Rename folder' : 'Rename design'}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (pendingRename.saving) return;
              const targetId = pendingRename.id;
              const targetKind = pendingRename.kind;
              const nextName = pendingRename.draft;
              if (targetKind === 'folder') {
                if (!nextName.trim()) {
                  setPendingRename((prev) =>
                    prev ? { ...prev, error: 'Folder name cannot be empty.' } : null,
                  );
                  return;
                }
                setPendingRename(null);
                void renameFolder(targetId, nextName);
                return;
              }
              setPendingRename((prev) => (prev ? { ...prev, saving: true, error: null } : null));
              void (async () => {
                const err = await renameDesign(targetId, nextName);
                if (err) {
                  setPendingRename((prev) => (prev ? { ...prev, saving: false, error: err } : null));
                } else {
                  setPendingRename(null);
                }
              })();
            }}
          >
            <input
              type="text"
              autoFocus
              aria-label="Design name"
              value={pendingRename.draft}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) =>
                setPendingRename((prev) =>
                  prev ? { ...prev, draft: e.target.value, error: null } : null,
                )
              }
              style={{
                width: '100%',
                boxSizing: 'border-box',
                height: 30,
                padding: '0 8px',
                borderRadius: 6,
                border: `1px solid ${pendingRename.error ? cssVar('danger') : cssVar('border-strong')}`,
                background: cssVar('section-bg'),
                color: cssVar('text'),
                fontSize: 12,
                outline: 'none',
                marginBottom: pendingRename.error ? 4 : 8,
              }}
            />
            {pendingRename.error ? (
              <p
                style={{
                  margin: '0 0 8px',
                  fontSize: 11,
                  color: cssVar('danger'),
                }}
              >
                {pendingRename.error}
              </p>
            ) : null}
            <div style={confirmRow}>
              <button
                type="submit"
                disabled={pendingRename.saving}
                style={{
                  ...cancelButton,
                  background: cssVar('accent'),
                  color: '#ffffff',
                  borderColor: cssVar('accent'),
                  fontWeight: 600,
                }}
              >
                {pendingRename.saving ? 'Saving…' : 'Rename'}
              </button>
              <button
                type="button"
                onClick={() => setPendingRename(null)}
                style={cancelButton}
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {contextMenu ? (
        <div
          ref={menuRef}
          role="menu"
          aria-label={
            contextMenu.entries.length > 1
              ? `Actions for ${contextMenu.entries.length} selected designs`
              : `Actions for ${contextMenu.entry.name}`
          }
          style={{
            ...menuPanelStyle,
            position: 'fixed',
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 220)),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 280)),
            zIndex: 95,
          }}
        >
          {contextMenu.entries.length > 1 ? (
            <>
              <MenuItem
                disabled={openingId !== null || switching !== null || switchingId !== null}
                onClick={() => {
                  const targets = contextMenu.entries;
                  setContextMenu(null);
                  void handleOpenMultiple(targets);
                }}
              >
                <FolderOpen size={13} />
                Open {contextMenu.entries.length} Designs
              </MenuItem>
              <MenuItem
                disabled={thumbRefreshProgress !== null}
                onClick={() => {
                  const targets = contextMenu.entries;
                  setContextMenu(null);
                  void handleRefreshThumbnails(targets);
                }}
              >
                <Camera size={13} />
                Refresh {contextMenu.entries.length} Thumbnails
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem onClick={() => setShowMoveSubmenu((prev) => !prev)}>
                <FolderInput size={13} />
                <span style={{ flex: 1 }}>Move {contextMenu.entries.length} to folder…</span>
                <ChevronRight
                  size={12}
                  style={{
                    transform: showMoveSubmenu ? 'rotate(90deg)' : undefined,
                    transition: 'transform 120ms ease',
                    opacity: 0.7,
                  }}
                />
              </MenuItem>
              {showMoveSubmenu ? (
                <div
                  style={{
                    maxHeight: 160,
                    overflowY: 'auto',
                    margin: '2px 4px 4px',
                    padding: '2px 0',
                    borderRadius: 6,
                    background: cssVar('section-bg'),
                    border: `1px solid ${cssVar('border-subtle')}`,
                  }}
                >
                  <MenuItem
                    onClick={() => {
                      const targets = contextMenu.entries;
                      setContextMenu(null);
                      setShowMoveSubmenu(false);
                      void (async () => {
                        for (const item of targets) {
                          await moveDesignToFolder(item.id, null);
                        }
                        toast(`Moved ${targets.length} designs to My Designs`, { ms: 2400 });
                        clearSelection();
                      })();
                    }}
                  >
                    <span style={{ fontSize: 11.5 }}>My Designs (Root)</span>
                  </MenuItem>
                  {allFolderOptions.map((opt) => (
                    <MenuItem
                      key={opt.id}
                      onClick={() => {
                        const targets = contextMenu.entries;
                        setContextMenu(null);
                        setShowMoveSubmenu(false);
                        void (async () => {
                          for (const item of targets) {
                            await moveDesignToFolder(item.id, opt.id);
                          }
                          toast(`Moved ${targets.length} designs to ${opt.label}`, { ms: 2400 });
                          clearSelection();
                        })();
                      }}
                    >
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          paddingLeft: opt.depth * 10,
                          fontSize: 11.5,
                        }}
                      >
                        <Folder size={11} style={{ opacity: 0.75, flexShrink: 0 }} />
                        <span>{opt.label}</span>
                      </span>
                    </MenuItem>
                  ))}
                </div>
              ) : null}
              <MenuItem
                danger
                onClick={() => {
                  const target = contextMenu;
                  setContextMenu(null);
                  askDeleteMultipleAt(target.entries, target.x, target.y);
                }}
              >
                <Trash2 size={13} />
                Delete {contextMenu.entries.length} Designs…
              </MenuItem>
            </>
          ) : (
            <>
              <MenuItem
                onClick={() => {
                  const entry = contextMenu.entry;
                  setContextMenu(null);
                  void openUnifiedEntry(entry);
                }}
              >
                <FolderOpen size={13} />
                Open Design
              </MenuItem>
              <MenuItem
                disabled={thumbRefreshProgress !== null}
                onClick={() => {
                  const entry = contextMenu.entry;
                  setContextMenu(null);
                  void handleRefreshThumbnails([entry]);
                }}
              >
                <Camera size={13} />
                Refresh Thumbnail
              </MenuItem>
              {contextMenu.entry.local ? (
                <MenuItem
                  onClick={() => {
                    const entry = contextMenu.entry;
                    setContextMenu(null);
                    toast(`Inserting "${entry.name}"…`, { ms: 2000 });
                    void insertSavedDesignIntoWorkspace(entry.id, entry.name)
                      .then(() => {
                        toast(`Inserted "${entry.name}" into current design`, { ms: 2600 });
                      })
                      .catch((err: unknown) => {
                        toast(err instanceof Error ? err.message : String(err), { kind: 'error', ms: 4200 });
                      });
                  }}
                >
                  <Plus size={13} />
                  Insert into Current Design
                </MenuItem>
              ) : null}
          <MenuItem
            onClick={() => {
              const entry = contextMenu.entry;
              setContextMenu(null);
              void useComparatorStore.getState().openSavedDesign(entry.id, entry.name);
            }}
          >
            <Scale size={13} />
            Open in Comparator
          </MenuItem>
          {cloudAvailable && user && (contextMenu.entry.cloud || contextMenu.entry.local?.cloudSynced) ? (
            <MenuItem
              onClick={() => {
                const entry = contextMenu.entry;
                setContextMenu(null);
                void openVersionHistory(entry);
              }}
            >
              <History size={13} />
              Cloud Version History…
            </MenuItem>
          ) : null}
          <div style={menuDividerStyle} />
          {contextMenu.entry.local ? (
            <>
              <MenuItem
                onClick={() => {
                  const target = contextMenu;
                  setContextMenu(null);
                  setPendingDelete(null);
                  setPendingRename({
                    kind: 'design',
                    id: target.entry.id,
                    originalName: target.entry.name,
                    draft: target.entry.name,
                    error: null,
                    saving: false,
                    x: target.x,
                    y: target.y,
                  });
                }}
              >
                <Pencil size={13} />
                Rename
              </MenuItem>
              {folders.length > 0 || contextMenu.entry.local.folderId ? (
                <>
                  <MenuItem
                    onClick={() => setShowMoveSubmenu((prev) => !prev)}
                  >
                    <FolderInput size={13} />
                    <span style={{ flex: 1 }}>Move to folder…</span>
                    <ChevronRight
                      size={12}
                      style={{
                        transform: showMoveSubmenu ? 'rotate(90deg)' : undefined,
                        transition: 'transform 120ms ease',
                        opacity: 0.7,
                      }}
                    />
                  </MenuItem>
                  {showMoveSubmenu ? (
                    <div
                      style={{
                        maxHeight: 160,
                        overflowY: 'auto',
                        margin: '2px 4px 4px',
                        padding: '2px 0',
                        borderRadius: 6,
                        background: cssVar('section-bg'),
                        border: `1px solid ${cssVar('border-subtle')}`,
                      }}
                    >
                      <MenuItem
                        disabled={!contextMenu.entry.local.folderId}
                        onClick={() => {
                          const id = contextMenu.entry.id;
                          setContextMenu(null);
                          setShowMoveSubmenu(false);
                          void moveDesignToFolder(id, null);
                        }}
                      >
                        <span style={{ fontSize: 11.5 }}>My Designs (Root)</span>
                      </MenuItem>
                      {allFolderOptions.map((opt) => {
                        const isHere = contextMenu.entry.local?.folderId === opt.id;
                        return (
                          <MenuItem
                            key={opt.id}
                            disabled={isHere}
                            onClick={() => {
                              const id = contextMenu.entry.id;
                              setContextMenu(null);
                              setShowMoveSubmenu(false);
                              void moveDesignToFolder(id, opt.id);
                            }}
                          >
                            <span
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 5,
                                paddingLeft: opt.depth * 10,
                                fontSize: 11.5,
                              }}
                            >
                              <Folder size={11} style={{ opacity: 0.75, flexShrink: 0 }} />
                              <span>{opt.label}</span>
                            </span>
                          </MenuItem>
                        );
                      })}
                    </div>
                  ) : null}
                </>
              ) : null}
              <MenuItem
                onClick={() => {
                  const entry = contextMenu.entry;
                  setContextMenu(null);
                  void duplicateDesign(entry.id);
                }}
              >
                <Copy size={13} />
                Make a Copy
              </MenuItem>
              <MenuItem
                danger
                onClick={() => {
                  const target = contextMenu;
                  setContextMenu(null);
                  askDeleteAt(target.entry, target.x, target.y);
                }}
              >
                <Trash2 size={13} />
                Delete
              </MenuItem>
            </>
          ) : (
            <MenuItem
              danger
              onClick={() => {
                const entry = contextMenu.entry;
                setContextMenu(null);
                void deleteFromCloudOnly(entry.id);
              }}
            >
              <Trash2 size={13} />
              Remove from Cloud
            </MenuItem>
          )}
            </>
          )}
        </div>
      ) : null}

      {folderContextMenu ? (
        <div
          ref={folderMenuRef}
          role="menu"
          aria-label={`Actions for folder ${folderContextMenu.folder.name}`}
          style={{
            ...menuPanelStyle,
            position: 'fixed',
            left: Math.max(8, Math.min(folderContextMenu.x, window.innerWidth - 200)),
            top: Math.max(8, Math.min(folderContextMenu.y, window.innerHeight - 170)),
            zIndex: 95,
          }}
        >
          <MenuItem
            onClick={() => {
              const folder = folderContextMenu.folder;
              setFolderContextMenu(null);
              if (isSearching) setSearchQuery('');
              setActiveFolder(folder.id);
            }}
          >
            <FolderOpen size={13} />
            Open Folder
          </MenuItem>
          <MenuItem
            onClick={() => {
              const target = folderContextMenu;
              setFolderContextMenu(null);
              setPendingRename({
                kind: 'folder',
                id: target.folder.id,
                originalName: target.folder.name,
                draft: target.folder.name,
                error: null,
                saving: false,
                x: target.x,
                y: target.y,
              });
            }}
          >
            <Pencil size={13} />
            Rename
          </MenuItem>
          {folderContextMenu.folder.parentId ? (
            <MenuItem
              onClick={() => {
                const folder = folderContextMenu.folder;
                setFolderContextMenu(null);
                void moveFolderToParent(folder.id, null);
              }}
            >
              <FolderInput size={13} />
              Move to Root
            </MenuItem>
          ) : null}
          <div style={menuDividerStyle} />
          <MenuItem
            danger
            onClick={() => {
              const folder = folderContextMenu.folder;
              const x = folderContextMenu.x;
              const y = folderContextMenu.y;
              setFolderContextMenu(null);
              askDeleteFolderAt(folder, x, y);
            }}
          >
            <Trash2 size={13} />
            Remove Folder
          </MenuItem>
        </div>
      ) : null}

      {historyModal ? (
        <div
          style={historyBackdropStyle}
          onPointerDown={(e) => {
            if (e.target === e.currentTarget) setHistoryModal(null);
          }}
        >
          <div role="dialog" aria-modal="true" aria-label="Cloud version history" style={historyDialogStyle}>
            <div style={historyHeaderStyle}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13.5, fontWeight: 700, color: cssVar('text') }}>
                  Cloud Version History
                </div>
                <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 1 }}>
                  {historyModal.designName} · last 10 snapshots
                </div>
              </div>
              <button
                type="button"
                aria-label="Close version history"
                onClick={() => setHistoryModal(null)}
                style={toggleButton(false)}
              >
                <X size={14} />
              </button>
            </div>
            <div className="gcad-scroll" style={historyBodyStyle}>
              {historyModal.loading ? (
                <p style={empty}>Loading snapshots…</p>
              ) : historyModal.error ? (
                <p style={{ ...empty, color: cssVar('danger') }}>{historyModal.error}</p>
              ) : historyModal.versions.length === 0 ? (
                <p style={empty}>No snapshots recorded yet.</p>
              ) : (
                historyModal.versions.map((ver) => (
                  <div key={ver.version} style={historyRowStyle}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: cssVar('text') }}>
                        Version v{ver.version}{' '}
                        {ver.current ? (
                          <span style={{ color: cssVar('accent'), fontSize: 10.5 }}>(Current)</span>
                        ) : null}
                      </div>
                      <div style={{ fontSize: 10.5, color: cssVar('text-muted'), marginTop: 1 }}>
                        {new Date(ver.modified).toLocaleString()} · {formatBytes(ver.sizeBytes)}
                      </div>
                    </div>
                    {!ver.current ? (
                      <button
                        type="button"
                        disabled={historyModal.restoringVersion !== null}
                        onClick={() => {
                          const targetId = historyModal.designId;
                          setHistoryModal((prev) =>
                            prev ? { ...prev, restoringVersion: ver.version } : prev,
                          );
                          void restoreDesignVersion(targetId, ver.version).finally(() => {
                            setHistoryModal(null);
                          });
                        }}
                        style={restoreBtnStyle}
                      >
                        <RotateCcw size={11} />
                        <span>{historyModal.restoringVersion === ver.version ? 'Restoring…' : 'Restore'}</span>
                      </button>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}

      <div
        role="separator"
        aria-label="Resize designs"
        aria-orientation="vertical"
        onPointerDown={startResize}
        style={resizer}
      />
    </aside>
  );
}

function thumbSrcFor(entry: UnifiedDesignEntry, localUrl: string | undefined): string | null {
  if (localUrl) return localUrl;
  if (entry.cloud?.hasThumbnail) {
    return `/api/sync/designs/${encodeURIComponent(entry.id)}/thumbnail?v=${entry.cloud.version}`;
  }
  return null;
}

function crumbBtnStyle(active: boolean, dragOver: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '2px 5px',
    borderRadius: 4,
    border: dragOver ? `1px solid ${cssVar('accent')}` : '1px solid transparent',
    background: dragOver ? cssVar('accent-soft') : 'transparent',
    color: dragOver ? cssVar('accent') : active ? cssVar('text') : cssVar('text-muted'),
    fontSize: 11.5,
    fontWeight: active ? 600 : 500,
    cursor: active ? 'default' : 'pointer',
    fontFamily: 'inherit',
    maxWidth: 110,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  };
}

function FolderCard({
  folder,
  layout,
  itemCount,
  containsActive,
  selected,
  isTouch,
  inlineRenameDraft,
  dragOver,
  onSelect,
  onOpen,
  onStartInlineRename,
  onInlineRenameChange,
  onInlineRenameCommit,
  onInlineRenameCancel,
  onRename,
  onDelete,
  onContextMenu,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  folder: DesignFolder;
  layout: 'grid' | 'list';
  itemCount: number;
  containsActive: boolean;
  selected: boolean;
  isTouch: boolean;
  inlineRenameDraft: string | null;
  dragOver: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onStartInlineRename: () => void;
  onInlineRenameChange: (next: string) => void;
  onInlineRenameCommit: () => void;
  onInlineRenameCancel: () => void;
  onRename: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onDelete: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu: (event: React.MouseEvent) => void;
  onDragStart: (event: React.DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (event: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (event: React.DragEvent) => void;
}) {
  const countLabel =
    itemCount === 0 ? 'Empty' : itemCount === 1 ? '1 design' : `${itemCount} designs`;
  const isRenaming = inlineRenameDraft !== null;
  const renameTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (renameTimerRef.current !== null) window.clearTimeout(renameTimerRef.current);
    },
    [],
  );
  const cancelPendingRename = () => {
    if (renameTimerRef.current !== null) {
      window.clearTimeout(renameTimerRef.current);
      renameTimerRef.current = null;
    }
  };
  const titleHint = isTouch
    ? folder.name
    : `${folder.name} — Double-click to open · Click name when selected to rename`;

  const handleMainClick = () => {
    if (isRenaming) return;
    if (isTouch) {
      onOpen();
      return;
    }
    onSelect();
  };

  const handleMainDoubleClick = () => {
    cancelPendingRename();
    if (isRenaming || isTouch) return;
    onOpen();
  };

  const handleMainKeyDown = (event: React.KeyboardEvent) => {
    if (isRenaming) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen();
    } else if (event.key === 'F2') {
      event.preventDefault();
      cancelPendingRename();
      onStartInlineRename();
    }
  };

  const handleNameClick = (event: React.MouseEvent) => {
    if (isTouch || isRenaming) return;
    if (event.detail >= 2) {
      cancelPendingRename();
      return;
    }
    if (selected) {
      event.stopPropagation();
      cancelPendingRename();
      renameTimerRef.current = window.setTimeout(() => {
        renameTimerRef.current = null;
        onStartInlineRename();
      }, 320);
    }
  };

  const renderName = (style: React.CSSProperties) => {
    if (isRenaming) {
      return (
        <input
          type="text"
          value={inlineRenameDraft}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onChange={(e) => onInlineRenameChange(e.target.value)}
          onBlur={() => onInlineRenameCommit()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              onInlineRenameCommit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onInlineRenameCancel();
            }
          }}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            height: 20,
            padding: '0 4px',
            borderRadius: 4,
            border: `1px solid ${cssVar('accent')}`,
            background: cssVar('input-bg'),
            color: cssVar('text'),
            fontSize: 11.5,
            fontWeight: 500,
            fontFamily: 'inherit',
            outline: 'none',
          }}
          aria-label={`Rename folder ${folder.name}`}
        />
      );
    }
    return (
      <span
        onClick={handleNameClick}
        style={{
          ...style,
          color: containsActive ? OPEN_GREEN_TEXT : style.color,
          cursor: !isTouch && selected ? 'text' : undefined,
        }}
        title={!isTouch && selected ? 'Click to rename' : folder.name}
      >
        {folder.name}
      </span>
    );
  };

  const openBadge = containsActive ? (
    <span
      style={{
        display: 'inline-block',
        padding: '1px 5px',
        borderRadius: 4,
        background: OPEN_GREEN_BORDER,
        color: '#ffffff',
        fontSize: 9,
        fontWeight: 700,
        letterSpacing: '0.03em',
        textTransform: 'uppercase',
        lineHeight: 1.35,
        pointerEvents: 'none',
        flexShrink: 0,
      }}
      title="Contains the currently open design"
    >
      Open
    </span>
  ) : null;

  const renameBtn = (
    <button
      type="button"
      className="gcad-design-act"
      aria-label={`Rename ${folder.name}`}
      title="Rename folder"
      onClick={onRename}
      style={actionButton}
    >
      <Pencil size={11} />
    </button>
  );

  const deleteBtn = (
    <button
      type="button"
      className="gcad-design-act"
      aria-label={`Remove folder ${folder.name}`}
      title="Remove folder (keeps designs)"
      onClick={onDelete}
      style={actionButton}
    >
      <X size={12} />
    </button>
  );

  if (layout === 'grid') {
    const baseCard = card(containsActive, selected);
    return (
      <div
        className="gcad-design-card"
        style={cardWrap}
        draggable={!isRenaming}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onContextMenu={onContextMenu}
      >
        <div
          style={{
            ...baseCard,
            borderColor: dragOver ? cssVar('accent') : baseCard.borderColor,
            background: dragOver ? cssVar('accent-soft') : baseCard.background,
            boxShadow: dragOver ? `0 0 0 1px ${cssVar('accent')}` : baseCard.boxShadow,
          }}
        >
          <div
            role="button"
            tabIndex={0}
            aria-label={`Open folder ${folder.name}`}
            aria-selected={selected}
            title={titleHint}
            onClick={handleMainClick}
            onDoubleClick={handleMainDoubleClick}
            onKeyDown={handleMainKeyDown}
            style={cardMainButton}
          >
            <span
              style={{
                ...thumbBox,
                background: dragOver ? 'transparent' : cssVar('surface-subtle'),
              }}
            >
              <Folder
                size={26}
                color={cssVar('accent')}
                style={{ opacity: dragOver || containsActive ? 1 : 0.82 }}
              />
              {openBadge ? (
                <span style={{ position: 'absolute', top: 5, left: 5 }}>{openBadge}</span>
              ) : null}
            </span>
            {renderName(cardName)}
          </div>
          <div style={cardFooter}>
            <span style={cardWhen}>{countLabel}</span>
            <span style={cardFooterActions}>{renameBtn}</span>
          </div>
        </div>
        <div style={cardActions}>{deleteBtn}</div>
      </div>
    );
  }

  const baseRow = row(containsActive, selected);
  return (
    <div
      className="gcad-design-card"
      style={{
        ...rowWrap,
        ...baseRow,
        borderColor: dragOver ? cssVar('accent') : baseRow.borderColor,
        background: dragOver ? cssVar('accent-soft') : baseRow.background,
      }}
      draggable={!isRenaming}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onContextMenu={onContextMenu}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={`Open folder ${folder.name}`}
        aria-selected={selected}
        title={titleHint}
        onClick={handleMainClick}
        onDoubleClick={handleMainDoubleClick}
        onKeyDown={handleMainKeyDown}
        style={rowMainButton}
      >
        <span style={rowThumb}>
          <Folder size={15} color={cssVar('accent')} />
        </span>
        <span style={rowText}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
            {renderName(rowName)}
            {openBadge}
          </span>
          <span style={rowWhen}>{countLabel}</span>
        </span>
      </div>
      <div style={rowActions}>
        {renameBtn}
        {deleteBtn}
      </div>
    </div>
  );
}

function UnifiedDesignCard({
  entry,
  layout,
  active,
  selected,
  dragging,
  canInlineRename,
  busy,
  anyLoading,
  isTouch,
  inlineRenameDraft,
  thumbSrc,
  cloudAvailable,
  syncState,
  syncError,
  folderBadge,
  onSelect,
  onOpen,
  onStartInlineRename,
  onInlineRenameChange,
  onInlineRenameCommit,
  onInlineRenameCancel,
  onCopy,
  onToggleCloud,
  onDelete,
  onContextMenu,
  onDragStart,
  onDragEnd,
}: {
  entry: UnifiedDesignEntry;
  layout: 'grid' | 'list';
  active: boolean;
  selected: boolean;
  dragging: boolean;
  canInlineRename: boolean;
  busy: boolean;
  anyLoading: boolean;
  isTouch: boolean;
  inlineRenameDraft: string | null;
  thumbSrc: string | null;
  cloudAvailable: boolean;
  syncState: DesignCloudSyncState | undefined;
  syncError: string | undefined;
  folderBadge: string | null;
  onSelect: (event: React.MouseEvent) => void;
  onOpen: () => void;
  onStartInlineRename: () => void;
  onInlineRenameChange: (next: string) => void;
  onInlineRenameCommit: () => void;
  onInlineRenameCancel: () => void;
  onCopy: () => void;
  onToggleCloud: () => void;
  onDelete: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu: (event: React.MouseEvent) => void;
  onDragStart?: (event: React.DragEvent) => void;
  onDragEnd?: () => void;
}) {
  const isCloudOnly = !entry.local && Boolean(entry.cloud);
  const isSynced = Boolean(cloudAvailable && (entry.local?.cloudSynced || entry.cloud));
  const remoteAhead = Boolean(
    entry.cloud &&
      entry.local &&
      entry.cloud.version > (entry.local.cloudVersion ?? 0) &&
      entry.cloud.contentHash !== entry.local.cloudSyncedHash,
  );
  const label = busy ? `Loading ${entry.name}…` : entry.name;

  const cloudBtn = cloudAvailable ? (
    <button
      type="button"
      className="gcad-design-act"
      aria-label={
        isCloudOnly
          ? `Download ${entry.name} from cloud`
          : isSynced
            ? `Remove ${entry.name} from cloud`
            : `Sync ${entry.name} to cloud`
      }
      title={
        isCloudOnly
          ? 'In cloud — click to open and download'
          : remoteAhead
            ? 'Newer revision in cloud — click card to pull or click icon to remove cloud link'
            : !isSynced
              ? 'Sync to cloud'
              : syncState === 'error'
                ? `${syncError ?? 'Cloud sync error'} — click to manage`
                : syncState === 'syncing' || syncState === 'pending'
                  ? 'Syncing to cloud…'
                  : 'Synced to cloud — click to remove from cloud'
      }
      onClick={(event) => {
        event.stopPropagation();
        onToggleCloud();
      }}
      style={{
        ...actionButton,
        ...(isSynced || isCloudOnly
          ? {
              opacity: 1,
              color: cssVar(syncState === 'error' ? 'danger' : 'accent'),
              borderColor: cssVar(syncState === 'error' ? 'danger-border' : 'accent-border'),
            }
          : null),
      }}
    >
      {isCloudOnly || remoteAhead ? (
        <CloudDownload size={12} />
      ) : !isSynced ? (
        <CloudUpload size={12} />
      ) : syncState === 'error' ? (
        <AlertCircle size={12} />
      ) : syncState === 'syncing' || syncState === 'pending' ? (
        <RefreshCw size={12} />
      ) : (
        <Cloud size={12} />
      )}
    </button>
  ) : null;

  const copyBtn = entry.local ? (
    <button
      type="button"
      className="gcad-design-act"
      aria-label={`Copy ${entry.name}`}
      title="Make a copy"
      onClick={(event) => {
        event.stopPropagation();
        onCopy();
      }}
      style={actionButton}
    >
      <Copy size={12} />
    </button>
  ) : null;

  const deleteBtn = (
    <button
      type="button"
      className="gcad-design-act"
      aria-label={isCloudOnly ? `Remove ${entry.name} from cloud` : `Delete ${entry.name}`}
      title={isCloudOnly ? 'Remove from cloud' : 'Delete'}
      onClick={onDelete}
      style={actionButton}
    >
      {isCloudOnly ? <Trash2 size={11} /> : <X size={12} />}
    </button>
  );

  const picture = thumbSrc ? (
    <img src={thumbSrc} alt="" style={thumbImage} draggable={false} />
  ) : (
    <Box size={layout === 'grid' ? 18 : 13} style={{ opacity: 0.35 }} />
  );

  const isRenamingInline = inlineRenameDraft !== null;
  const renameTimerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (renameTimerRef.current !== null) window.clearTimeout(renameTimerRef.current);
    },
    [],
  );
  const cancelPendingRename = () => {
    if (renameTimerRef.current !== null) {
      window.clearTimeout(renameTimerRef.current);
      renameTimerRef.current = null;
    }
  };

  const handleCardClick = (event: React.MouseEvent) => {
    if (isRenamingInline) return;
    if (anyLoading) return;
    if (isTouch) {
      onOpen();
    } else {
      onSelect(event);
    }
  };

  const handleCardDoubleClick = () => {
    cancelPendingRename();
    if (isRenamingInline || anyLoading || isTouch) return;
    onOpen();
  };

  const handleNameClick = (event: React.MouseEvent) => {
    if (isTouch || isRenamingInline || anyLoading || !entry.local) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.detail >= 2) {
      cancelPendingRename();
      return;
    }
    if (canInlineRename) {
      event.stopPropagation();
      cancelPendingRename();
      renameTimerRef.current = window.setTimeout(() => {
        renameTimerRef.current = null;
        onStartInlineRename();
      }, 320);
    }
  };

  const inlineInput = isRenamingInline ? (
    <input
      type="text"
      autoFocus
      value={inlineRenameDraft}
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={(e) => onInlineRenameChange(e.target.value)}
      onBlur={() => onInlineRenameCommit()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          onInlineRenameCommit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onInlineRenameCancel();
        }
      }}
      style={{
        width: '100%',
        boxSizing: 'border-box',
        height: 20,
        padding: '0 4px',
        borderRadius: 4,
        border: `1px solid ${cssVar('accent')}`,
        background: cssVar('input-bg'),
        color: cssVar('text'),
        fontSize: 11.5,
        fontWeight: 500,
        fontFamily: 'inherit',
        outline: 'none',
      }}
    />
  ) : null;

  const openBadge = active ? (
    <span
      style={{
        position: 'absolute',
        top: 5,
        left: 5,
        padding: '1px 5px',
        borderRadius: 4,
        background: OPEN_GREEN_BORDER,
        color: '#ffffff',
        fontSize: 9,
        fontWeight: 700,
        letterSpacing: '0.03em',
        textTransform: 'uppercase',
        lineHeight: 1.35,
        pointerEvents: 'none',
      }}
    >
      Open
    </span>
  ) : null;

  if (layout === 'grid') {
    return (
      <div
        className="gcad-design-card"
        style={{
          ...cardWrap,
          opacity: dragging ? 0.45 : 1,
          transform: dragging ? 'scale(0.97)' : undefined,
          transition: 'opacity 120ms ease, transform 120ms ease',
        }}
        draggable={Boolean(onDragStart) && !isRenamingInline}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onContextMenu={onContextMenu}
      >
        <div style={card(active, selected)}>
          <div
            role="button"
            tabIndex={0}
            aria-label={isCloudOnly ? `Open ${entry.name} from cloud` : entry.name}
            aria-current={active ? 'true' : undefined}
            title={isTouch ? entry.name : `${entry.name} (double-click to open)`}
            onClick={handleCardClick}
            onDoubleClick={handleCardDoubleClick}
            onKeyDown={(e) => {
              if (isRenamingInline) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                onOpen();
              } else if (e.key === 'F2' && entry.local) {
                e.preventDefault();
                onStartInlineRename();
              }
            }}
            style={{
              ...cardMainButton,
              position: 'relative',
              cursor: busy ? 'wait' : anyLoading ? 'default' : 'pointer',
              opacity: anyLoading && !busy && !active ? 0.65 : 1,
            }}
          >
            <span style={{ ...thumbBox, position: 'relative' }}>
              {picture}
              {openBadge}
            </span>
            {inlineInput ?? (
              <span
                style={{
                  ...cardName,
                  color: active ? OPEN_GREEN_TEXT : cssVar('text'),
                  fontWeight: active ? 600 : 500,
                  cursor: !isTouch && selected && entry.local ? 'text' : undefined,
                }}
                onClick={handleNameClick}
                title={
                  !isTouch && selected && entry.local
                    ? 'Click name to rename'
                    : entry.name
                }
              >
                {label}
              </span>
            )}
          </div>
          <div style={cardFooter}>
            <span style={cardWhen}>
              {folderBadge ? `${folderBadge} · ` : ''}
              {formatWhen(entry.modified)}
              {isCloudOnly && entry.cloud ? ` · ${formatBytes(entry.cloud.sizeBytes)}` : ''}
            </span>
            <span style={cardFooterActions}>
              {cloudBtn}
              {copyBtn}
            </span>
          </div>
        </div>
        <div style={cardActions}>{deleteBtn}</div>
      </div>
    );
  }

  return (
    <div
      className="gcad-design-card"
      style={{
        ...rowWrap,
        ...row(active, selected),
        opacity: dragging ? 0.45 : 1,
        transform: dragging ? 'scale(0.98)' : undefined,
        transition: 'opacity 120ms ease, transform 120ms ease',
      }}
      draggable={Boolean(onDragStart) && !isRenamingInline}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onContextMenu={onContextMenu}
    >
      <div
        role="button"
        tabIndex={0}
        aria-label={isCloudOnly ? `Open ${entry.name} from cloud` : entry.name}
        aria-current={active ? 'true' : undefined}
        title={isTouch ? entry.name : `${entry.name} (double-click to open)`}
        onClick={handleCardClick}
        onDoubleClick={handleCardDoubleClick}
        onKeyDown={(e) => {
          if (isRenamingInline) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            onOpen();
          } else if (e.key === 'F2' && entry.local) {
            e.preventDefault();
            onStartInlineRename();
          }
        }}
        style={{
          ...rowMainButton,
          cursor: busy ? 'wait' : anyLoading ? 'default' : 'pointer',
          opacity: anyLoading && !busy && !active ? 0.65 : 1,
        }}
      >
        <span style={rowThumb}>{picture}</span>
        <span style={rowText}>
          {inlineInput ?? (
            <span
              style={{
                ...rowName,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                color: active ? OPEN_GREEN_TEXT : cssVar('text'),
                fontWeight: active ? 600 : 500,
                cursor: !isTouch && selected && entry.local ? 'text' : undefined,
              }}
              onClick={handleNameClick}
              title={
                !isTouch && selected && entry.local
                  ? 'Click name to rename'
                  : entry.name
              }
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {label}
              </span>
              {active ? (
                <span
                  style={{
                    padding: '0 4px',
                    borderRadius: 3,
                    background: OPEN_GREEN_BORDER,
                    color: '#ffffff',
                    fontSize: 8.5,
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    flexShrink: 0,
                    lineHeight: 1.45,
                  }}
                >
                  Open
                </span>
              ) : null}
            </span>
          )}
          <span style={rowWhen}>
            {folderBadge ? `${folderBadge} · ` : ''}
            {formatWhen(entry.modified)}
            {isCloudOnly && entry.cloud ? ` · In cloud` : ''}
            {remoteAhead ? ` · Update ready` : ''}
          </span>
        </span>
      </div>
      <div style={rowActions}>
        {cloudBtn}
        {copyBtn}
        {deleteBtn}
      </div>
    </div>
  );
}

/**
 * Thumbnail blobs are read once per picture and cached as object URLs.
 * A new thumbnail (the tick moves) clears the cache so the card shows the new view.
 */
function useThumbnails(
  designs: DesignSummary[],
  designKey: string,
  enabled: boolean,
  tick: number,
): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const cache = useRef<Map<string, string>>(new Map());
  const lastTick = useRef(tick);

  useEffect(() => {
    if (lastTick.current === tick) return;
    lastTick.current = tick;
    for (const url of cache.current.values()) URL.revokeObjectURL(url);
    cache.current.clear();
    setUrls({});
  }, [tick]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      const next: Record<string, string> = {};
      let added = false;
      for (const design of designs) {
        if (!design.thumbnail) continue;
        const cached = cache.current.get(design.id);
        if (cached) {
          next[design.id] = cached;
          continue;
        }
        const blob = await readDesignThumbnail(design.id).catch(() => null);
        if (cancelled) return;
        if (!blob) continue;
        const url = URL.createObjectURL(blob);
        cache.current.set(design.id, url);
        next[design.id] = url;
        added = true;
      }
      if (!cancelled && added) setUrls(next);
    };
    void load();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, designKey, tick]);

  useEffect(
    () => () => {
      for (const url of cache.current.values()) URL.revokeObjectURL(url);
      cache.current.clear();
    },
    [],
  );

  return urls;
}

function formatWhen(iso: string): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${Math.max(1, minutes)} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? '' : 's'} ago`;
  return new Date(then).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const panel: React.CSSProperties = {
  position: 'absolute',
  left: 0,
  top: 'var(--gcad-docked-ribbon-bottom, 0px)',
  bottom: `calc(${TIMELINE_HEIGHT_PX}px + env(safe-area-inset-bottom, 0px))`,
  zIndex: 85,
  display: 'flex',
  flexDirection: 'column',
  background: cssVar('chrome'),
  borderRight: `1px solid ${cssVar('border-strong')}`,
  boxShadow: '10px 0 24px rgba(0, 0, 0, 0.28)',
  color: cssVar('text'),
  userSelect: 'none',
};

const header: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 4,
  rowGap: 4,
  minHeight: HEADER_HEIGHT,
  padding: '6px 8px 6px 36px',
  borderBottom: `1px solid ${cssVar('divider')}`,
  flex: 'none',
  boxSizing: 'border-box',
};

function toggleButton(on: boolean): React.CSSProperties {
  return {
    width: 24,
    height: 24,
    padding: 0,
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: 'none',
    borderRadius: 5,
    background: on ? cssVar('accent-soft') : 'transparent',
    color: on ? cssVar('accent') : cssVar('text-muted'),
    cursor: 'pointer',
  };
}

const headerAccountBtnStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  flex: 1,
  minWidth: 0,
  height: 28,
  padding: '0 7px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  fontFamily: 'inherit',
  cursor: 'pointer',
  transition: 'background 120ms ease, border-color 120ms ease',
};

const slimAccountMain: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
  minWidth: 0,
  flex: 1,
};

const slimAccountTopRow: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 6,
  minWidth: 0,
};

const quotaSummaryText: React.CSSProperties = {
  fontSize: 10,
  color: cssVar('text-muted'),
  flex: 'none',
  whiteSpace: 'nowrap',
};

const miniAvatarStyle: React.CSSProperties = {
  width: 20,
  height: 20,
  borderRadius: '50%',
  objectFit: 'cover',
  flex: 'none',
};

const miniAvatarFallbackStyle: React.CSSProperties = {
  width: 20,
  height: 20,
  borderRadius: '50%',
  background: cssVar('accent-soft'),
  border: `1px solid ${cssVar('accent-border')}`,
  color: cssVar('accent'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: 'none',
};

const accountNameStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: cssVar('text'),
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
};

const quotaTrackStyle: React.CSSProperties = {
  height: 2.5,
  borderRadius: 2,
  background: cssVar('border-muted'),
  overflow: 'hidden',
};

const quotaFillStyle: React.CSSProperties = {
  height: '100%',
  borderRadius: 2,
  background: cssVar('accent'),
  transition: 'width 180ms ease',
};

const scrollArea: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  overflowX: 'hidden',
  padding: '4px 8px 10px',
  scrollbarWidth: 'thin',
};

const empty: React.CSSProperties = {
  margin: '10px 4px',
  fontSize: 12,
  color: cssVar('text-muted'),
};

const grid: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))',
  gap: 8,
};

const cardWrap: React.CSSProperties = {
  position: 'relative',
  minWidth: 0,
};

const OPEN_GREEN_BORDER = '#2e8b57';
const OPEN_GREEN_TINT = 'rgba(46, 139, 87, 0.14)';
const OPEN_GREEN_RING = 'rgba(46, 139, 87, 0.30)';
const OPEN_GREEN_TEXT = '#3fa36c';

function card(active: boolean, selected = false): React.CSSProperties {
  return {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    padding: 4,
    border: selected
      ? `1.5px solid ${cssVar('accent')}`
      : active
        ? `1.5px solid ${OPEN_GREEN_BORDER}`
        : `1px solid ${cssVar('border')}`,
    borderRadius: 7,
    background: selected
      ? 'rgba(59, 130, 246, 0.16)'
      : active
        ? OPEN_GREEN_TINT
        : cssVar('section-bg'),
    boxShadow: selected
      ? `0 0 0 1px ${cssVar('accent-border')}`
      : active
        ? `0 0 0 1px ${OPEN_GREEN_RING}`
        : undefined,
    color: 'inherit',
    boxSizing: 'border-box',
  };
}

const cardMainButton: React.CSSProperties = {
  width: '100%',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  fontFamily: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  minWidth: 0,
  outline: 'none',
};

const cardActions: React.CSSProperties = {
  position: 'absolute',
  top: 6,
  right: 6,
  display: 'flex',
  gap: 3,
};

const cardFooter: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 4,
  minWidth: 0,
  marginTop: 1,
};

const cardFooterActions: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  flex: 'none',
};

const thumbBox: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  aspectRatio: '16 / 10',
  borderRadius: 5,
  overflow: 'hidden',
  background: cssVar('viewport-bg'),
  color: cssVar('text-muted'),
};

const thumbImage: React.CSSProperties = {
  width: '100%',
  height: '100%',
  objectFit: 'cover',
  display: 'block',
};

const cardName: React.CSSProperties = {
  width: '100%',
  fontSize: 11,
  fontWeight: 600,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const cardWhen: React.CSSProperties = {
  fontSize: 10,
  color: cssVar('text-muted'),
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
  flex: 1,
};

const list: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
};

const rowWrap: React.CSSProperties = {
  position: 'relative',
  minWidth: 0,
};

function row(active: boolean, selected = false): React.CSSProperties {
  return {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    height: 40,
    padding: '0 6px',
    border: selected
      ? `1.5px solid ${cssVar('accent')}`
      : active
        ? `1.5px solid ${OPEN_GREEN_BORDER}`
        : '1px solid transparent',
    borderRadius: 6,
    background: selected
      ? 'rgba(59, 130, 246, 0.16)'
      : active
        ? OPEN_GREEN_TINT
        : 'transparent',
    boxShadow: selected
      ? `0 0 0 1px ${cssVar('accent-border')}`
      : active
        ? `0 0 0 1px ${OPEN_GREEN_RING}`
        : undefined,
    color: 'inherit',
    boxSizing: 'border-box',
  };
}

const rowMainButton: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flex: 1,
  minWidth: 0,
  height: '100%',
  padding: 0,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  fontFamily: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  outline: 'none',
};

const rowActions: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  flex: 'none',
};

const rowThumb: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 46,
  height: 28,
  flex: 'none',
  borderRadius: 4,
  overflow: 'hidden',
  background: cssVar('viewport-bg'),
  color: cssVar('text-muted'),
};

const rowText: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  flex: 1,
};

const rowName: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const rowWhen: React.CSSProperties = {
  fontSize: 10,
  color: cssVar('text-muted'),
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const actionButton: React.CSSProperties = {
  width: 20,
  height: 20,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 5,
  background: cssVar('chrome'),
  color: cssVar('text-muted'),
  cursor: 'pointer',
  opacity: 0.75,
  transition: 'opacity 120ms ease, background 120ms ease',
};

const confirmPanel: React.CSSProperties = {
  position: 'fixed',
  zIndex: 95,
  width: 228,
  padding: '10px 12px 11px',
  borderRadius: 8,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface-solid'),
  color: cssVar('text'),
  boxShadow: cssVar('shadow'),
};

const confirmText: React.CSSProperties = {
  margin: '0 0 2px',
  fontSize: 12,
  lineHeight: 1.35,
};

const confirmHint: React.CSSProperties = {
  margin: '0 0 9px',
  fontSize: 10,
  color: cssVar('text-muted'),
};

const confirmRow: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 6,
};

const dangerButton: React.CSSProperties = {
  height: 24,
  padding: '0 10px',
  borderRadius: 5,
  border: `1px solid ${cssVar('danger-border')}`,
  background: cssVar('danger-soft'),
  color: cssVar('danger'),
  fontSize: 11,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
};

const cancelButton: React.CSSProperties = {
  height: 24,
  padding: '0 10px',
  borderRadius: 5,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 11,
  fontFamily: 'inherit',
  cursor: 'pointer',
};

const resizer: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  right: -3,
  bottom: 0,
  width: 7,
  cursor: 'col-resize',
  touchAction: 'none',
};

const confirmCheckLabel: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  margin: '0 0 9px',
  fontSize: 11,
  color: cssVar('text'),
  cursor: 'pointer',
};

const historyBackdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 230,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
  background: 'rgba(0, 0, 0, 0.45)',
};

const historyDialogStyle: React.CSSProperties = {
  width: 'min(400px, 100%)',
  maxHeight: 'min(480px, 80vh)',
  display: 'flex',
  flexDirection: 'column',
  borderRadius: 10,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface-solid'),
  color: cssVar('text'),
  boxShadow: cssVar('shadow'),
  overflow: 'hidden',
};

const historyHeaderStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  padding: '12px 14px',
  borderBottom: `1px solid ${cssVar('divider')}`,
};

const historyBodyStyle: React.CSSProperties = {
  flex: 1,
  overflowY: 'auto',
  padding: 10,
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
};

const historyRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  padding: '8px 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
};

const restoreBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 26,
  padding: '0 9px',
  borderRadius: 6,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 11,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
  flex: 'none',
};
