/**
 * The unified design library drawer: lists all designs (this device + cloud)
 * in one place with sync status, conflict safety, and cloud version history.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Box,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  FolderOpen,
  History,
  LayoutGrid,
  List,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  Trash2,
  X,
} from 'lucide-react';
import {
  readDesignThumbnail,
  sortedDesigns,
  type DesignSummary,
} from '../core/io/designLibrary';
import {
  CLOUD_SYNC_BUILD_ENABLED,
  formatBytes,
  type CloudDesignSummary,
  type CloudDesignVersionSummary,
} from '../cloud/plans';
import { useCloudStore, type DesignCloudSyncState } from '../cloud/cloudStore';
import { useComparatorStore } from '../measure/comparatorSession';
import { insertSavedDesignIntoWorkspace } from '../session/assetStore';
import { useDesignStore } from '../session/designStore';
import { toast } from './Toast';
import { useDeviceKind } from './deviceLayout';
import { menuDividerStyle, MenuItem, menuPanelStyle } from './Menu';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import { TIMELINE_HEIGHT_PX } from './chromeLayout';
import { raiseSurface, releaseSurface, useSurfaceZIndex } from './windowFocus';
const HEADER_HEIGHT = 44;

interface PendingDelete {
  id: string;
  name: string;
  cloudSynced: boolean;
  x: number;
  y: number;
}

interface PendingRename {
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
  x: number;
  y: number;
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
  const thumbTick = useDesignStore((s) => s.thumbTick);
  const toggleDrawer = useDesignStore((s) => s.toggleDrawer);
  const setView = useDesignStore((s) => s.setView);
  const setDrawerWidth = useDesignStore((s) => s.setDrawerWidth);
  const newDesign = useDesignStore((s) => s.newDesign);
  const openDesign = useDesignStore((s) => s.openDesign);
  const deleteDesign = useDesignStore((s) => s.deleteDesign);
  const duplicateDesign = useDesignStore((s) => s.duplicateDesign);
  const renameDesign = useDesignStore((s) => s.renameDesign);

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
  const [contextMenu, setContextMenu] = useState<DesignContextTarget | null>(null);
  const [historyModal, setHistoryModal] = useState<VersionHistoryModalState | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const renameRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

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
      if (contextMenu) {
        event.preventDefault();
        event.stopImmediatePropagation();
        setContextMenu(null);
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
  }, [open, pendingDelete, pendingRename, contextMenu, historyModal]);

  useEffect(() => {
    if (!pendingDelete && !pendingRename && !contextMenu) return;
    const onPointer = (event: PointerEvent) => {
      if (pendingDelete && !confirmRef.current?.contains(event.target as Node)) {
        setPendingDelete(null);
      }
      if (pendingRename && !renameRef.current?.contains(event.target as Node)) {
        setPendingRename(null);
      }
      if (contextMenu && !menuRef.current?.contains(event.target as Node)) {
        setContextMenu(null);
      }
    };
    window.addEventListener('pointerdown', onPointer, true);
    return () => window.removeEventListener('pointerdown', onPointer, true);
  }, [pendingDelete, pendingRename, contextMenu]);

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

  const askDeleteAt = (entry: UnifiedDesignEntry, x: number, y: number) => {
    setAlsoDeleteCloud(false);
    setPendingDelete({
      id: entry.id,
      name: entry.name,
      cloudSynced: Boolean(user && (entry.local?.cloudSynced || entry.cloud)),
      x,
      y,
    });
  };

  const askDelete = (entry: UnifiedDesignEntry, event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    askDeleteAt(entry, rect.left + rect.width / 2, rect.bottom + 6);
  };

  const openContextMenu = (event: React.MouseEvent, entry: UnifiedDesignEntry) => {
    event.preventDefault();
    event.stopPropagation();
    setPendingDelete(null);
    setContextMenu({ entry, x: event.clientX, y: event.clientY });
  };

  const isTouch = device !== 'desktop';
  // Touch and narrow windows also close the account row. Opening a design
  // or starting a new one closes this pane on every screen size.
  const shouldAutoClose = isTouch || viewportWidth < 768;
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
    toggleDrawer(false);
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
          <span style={{ fontSize: 12, fontWeight: 600, color: cssVar('text'), flex: 1, minWidth: 0 }}>
            Designs
          </span>
        )}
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
      </header>

      <button
        type="button"
        className="gcad-new-design"
        onClick={() => {
          toggleDrawer(false);
          void newDesign();
        }}
        style={newDesignBtnStyle}
      >
        <Plus size={14} />
        <span>New design</span>
      </button>

      <div className="gcad-scroll" style={scrollArea}>
        {unifiedEntries.length === 0 ? (
          <p style={empty}>No designs yet.</p>
        ) : view === 'grid' ? (
          <div style={grid}>
            {unifiedEntries.map((entry) => (
              <UnifiedDesignCard
                key={entry.id}
                entry={entry}
                layout="grid"
                active={entry.id === activeId}
                busy={openingId === entry.id}
                thumbSrc={thumbSrcFor(entry, pictures[entry.id])}
                cloudAvailable={cloudAvailable && Boolean(user)}
                syncState={designSyncStatus[entry.id]}
                syncError={designSyncError[entry.id]}
                onOpen={() => void openUnifiedEntry(entry)}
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
              />
            ))}
          </div>
        ) : (
          <div style={list}>
            {unifiedEntries.map((entry) => (
              <UnifiedDesignCard
                key={entry.id}
                entry={entry}
                layout="list"
                active={entry.id === activeId}
                busy={openingId === entry.id}
                thumbSrc={thumbSrcFor(entry, pictures[entry.id])}
                cloudAvailable={cloudAvailable && Boolean(user)}
                syncState={designSyncStatus[entry.id]}
                syncError={designSyncError[entry.id]}
                onOpen={() => void openUnifiedEntry(entry)}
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
              />
            ))}
          </div>
        )}
      </div>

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
            Delete <strong>{pendingDelete.name}</strong>?
          </p>
          <p style={confirmHint}>
            {pendingDelete.cloudSynced
              ? 'Deletes the copy in this browser.'
              : 'This cannot be undone.'}
          </p>
          {pendingDelete.cloudSynced ? (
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
                const id = pendingDelete.id;
                const deleteCloud = pendingDelete.cloudSynced && alsoDeleteCloud;
                setPendingDelete(null);
                void (async () => {
                  if (deleteCloud) await deleteFromCloudOnly(id);
                  await deleteDesign(id);
                })();
              }}
              style={dangerButton}
            >
              Delete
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
          <p style={confirmText}>Rename design</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (pendingRename.saving) return;
              const targetId = pendingRename.id;
              const nextName = pendingRename.draft;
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
          aria-label={`Actions for ${contextMenu.entry.name}`}
          style={{
            ...menuPanelStyle,
            position: 'fixed',
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 210)),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 240)),
            zIndex: 95,
          }}
        >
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

function UnifiedDesignCard({
  entry,
  layout,
  active,
  busy,
  thumbSrc,
  cloudAvailable,
  syncState,
  syncError,
  onOpen,
  onCopy,
  onToggleCloud,
  onDelete,
  onContextMenu,
}: {
  entry: UnifiedDesignEntry;
  layout: 'grid' | 'list';
  active: boolean;
  busy: boolean;
  thumbSrc: string | null;
  cloudAvailable: boolean;
  syncState: DesignCloudSyncState | undefined;
  syncError: string | undefined;
  onOpen: () => void;
  onCopy: () => void;
  onToggleCloud: () => void;
  onDelete: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu: (event: React.MouseEvent) => void;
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

  if (layout === 'grid') {
    return (
      <div className="gcad-design-card" style={cardWrap} onContextMenu={onContextMenu}>
        <div style={card(active)}>
          <button
            type="button"
            disabled={busy}
            aria-label={isCloudOnly ? `Open ${entry.name} from cloud` : entry.name}
            aria-current={active ? 'true' : undefined}
            title={entry.name}
            onClick={onOpen}
            style={cardMainButton}
          >
            <span style={thumbBox}>{picture}</span>
            <span style={cardName}>{label}</span>
          </button>
          <div style={cardFooter}>
            <span style={cardWhen}>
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
    <div className="gcad-design-card" style={{ ...rowWrap, ...row(active) }} onContextMenu={onContextMenu}>
      <button
        type="button"
        disabled={busy}
        aria-label={isCloudOnly ? `Open ${entry.name} from cloud` : entry.name}
        aria-current={active ? 'true' : undefined}
        title={entry.name}
        onClick={onOpen}
        style={rowMainButton}
      >
        <span style={rowThumb}>{picture}</span>
        <span style={rowText}>
          <span style={rowName}>{label}</span>
          <span style={rowWhen}>
            {formatWhen(entry.modified)}
            {isCloudOnly && entry.cloud ? ` · In cloud` : ''}
            {remoteAhead ? ` · Update ready` : ''}
          </span>
        </span>
      </button>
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
  top: 0,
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
  gap: 3,
  height: HEADER_HEIGHT,
  padding: '0 6px 0 36px',
  borderBottom: `1px solid ${cssVar('divider')}`,
  flex: 'none',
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

const newDesignBtnStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  height: 34,
  margin: '8px 8px 4px',
  padding: '0 10px',
  flex: 'none',
  border: `1px solid ${cssVar('accent-border-strong')}`,
  borderRadius: 7,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 12.5,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
  transition: 'filter 120ms ease',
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

function card(active: boolean): React.CSSProperties {
  return {
    width: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
    padding: 4,
    border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
    borderRadius: 7,
    background: active ? cssVar('accent-soft') : cssVar('section-bg'),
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

function row(active: boolean): React.CSSProperties {
  return {
    width: '100%',
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    height: 40,
    padding: '0 6px',
    border: `1px solid ${active ? cssVar('accent-border') : 'transparent'}`,
    borderRadius: 6,
    background: active ? cssVar('accent-soft') : 'transparent',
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
