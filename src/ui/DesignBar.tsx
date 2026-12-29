/**
 * The design's identity and minimalist top-left tab strip:
 * `[Grid] [ Tab 1* × ][ Tab 2 × ] [▾] [+] [Save / Cloud badge]`
 *
 * Lives on the canvas while the drawer is closed, and `DesignIdentity` lives inside
 * the drawer's own header while it is open.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  Cloud,
  CloudOff,
  CloudUpload,
  PanelLeft,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Save,
  X,
} from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { designById, validateDesignName } from '../core/io/designLibrary';
import { CLOUD_SYNC_BUILD_ENABLED } from '../cloud/plans';
import { useCloudStore } from '../cloud/cloudStore';
import { useDesignStore } from '../session/designStore';
import { useT } from '../i18n';
import { cssVar, cssVarName } from './theme';
import { publishDesignBarBounds, useChromeInsets } from './chromeLayout';
import { raiseSurface, releaseSurface, useSurfaceZIndex } from './windowFocus';

export function DesignBar() {
  const t = useT();
  const drawerOpen = useDesignStore((s) => s.drawerOpen);
  const drawerWidth = useDesignStore((s) => s.drawerWidth);
  const toggleDrawer = useDesignStore((s) => s.toggleDrawer);
  const openTabIds = useDesignStore((s) => s.openTabIds);
  const activeId = useDesignStore((s) => s.activeId);
  const chrome = useChromeInsets();
  const drawerBump = drawerOpen && !chrome.phone ? drawerWidth : 0;
  const barRef = useRef<HTMLDivElement>(null);
  const surfaceId = 'chrome:designbar';
  const surfaceZ = useSurfaceZIndex(surfaceId);
  const drawerZ = useSurfaceZIndex('chrome:design-drawer');
  const raiseDesignBar = () => raiseSurface(surfaceId);
  useLayoutEffect(() => {
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [surfaceId]);

  useEffect(() => {
    const el = barRef.current;
    if (!el || chrome.phone) {
      publishDesignBarBounds(null);
      return;
    }
    const publish = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        publishDesignBarBounds({ right: rect.right, bottom: rect.bottom });
      }
    };
    publish();
    const rafId = window.requestAnimationFrame(publish);
    const timer = window.setTimeout(publish, 180);
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    el.addEventListener('transitionend', publish);
    window.addEventListener('resize', publish);
    window.addEventListener('gcad:chrome', publish);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timer);
      observer.disconnect();
      el.removeEventListener('transitionend', publish);
      window.removeEventListener('resize', publish);
      window.removeEventListener('gcad:chrome', publish);
    };
  }, [chrome.phone, chrome.designTop, drawerOpen, drawerWidth, openTabIds, activeId]);

  const tabStripLeft = drawerBump > 0 ? drawerBump + 6 : 34;

  return (
    <>
      {/* Pinned Designs drawer toggle — stays in the exact same spot so click opens and click again closes */}
      <button
        type="button"
        className="gcad-design-lib"
        aria-label={drawerOpen ? t('common.close') : t('designBar.designs')}
        aria-pressed={drawerOpen}
        title={drawerOpen ? t('common.close') : t('designBar.designs')}
        onClick={() => toggleDrawer()}
        onPointerDownCapture={raiseDesignBar}
        style={{
          position: 'fixed',
          top: `calc(var(--gcad-docked-ribbon-bottom, 0px) + ${chrome.designTop}px)`,
          left: 6,
          zIndex: Math.max(surfaceZ, drawerZ) + 1,
          width: 24,
          height: 24,
          padding: 0,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          border: `1px solid ${drawerOpen ? cssVar('accent-border') : cssVar('border')}`,
          borderRadius: 6,
          background: drawerOpen ? cssVar('accent-soft') : cssVar('section-bg'),
          color: drawerOpen ? cssVar('accent') : cssVar('text'),
          cursor: 'pointer',
          pointerEvents: 'auto',
          transition: 'background 120ms ease, border-color 120ms ease, color 120ms ease',
        }}
      >
        {drawerOpen ? (
          <PanelLeftClose size={14} strokeWidth={1.8} aria-hidden="true" />
        ) : (
          <PanelLeft size={14} strokeWidth={1.8} aria-hidden="true" />
        )}
      </button>

      <div
        ref={barRef}
        onPointerDownCapture={raiseDesignBar}
        style={{
          ...bar,
          zIndex: surfaceZ,
          top: `calc(var(--gcad-docked-ribbon-bottom, 0px) + ${chrome.designTop}px)`,
          left: tabStripLeft,
          transition: 'left 140ms ease',
          maxWidth: chrome.phone
            ? 'calc(100vw - 88px)'
            : drawerBump > 0
              ? `max(160px, calc(100vw - ${drawerBump + 64}px))`
              : 'calc(100vw - 96px)',
        }}
      >
        <DesignTabStrip phone={chrome.phone} />
      </div>
    </>
  );
}

function DesignTabStrip({ phone }: { phone: boolean }) {
  const t = useT();
  const activeDocName = useDocumentStore((s) => s.document.name);
  const index = useDesignStore((s) => s.index);
  const activeId = useDesignStore((s) => s.activeId);
  const openTabIds = useDesignStore((s) => s.openTabIds);
  const dirtyTabIds = useDesignStore((s) => s.dirtyTabIds);
  const status = useDesignStore((s) => s.status);
  const openDesign = useDesignStore((s) => s.openDesign);
  const newDesign = useDesignStore((s) => s.newDesign);
  const requestCloseTab = useDesignStore((s) => s.requestCloseTab);
  const reorderTabs = useDesignStore((s) => s.reorderTabs);
  const renameActive = useDesignStore((s) => s.renameActive);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState(activeDocName);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [hasOverflow, setHasOverflow] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);
  const overflowWrapRef = useRef<HTMLDivElement>(null);

  const tabIds = openTabIds.length > 0 ? openTabIds : activeId ? [activeId] : [];

  useEffect(() => {
    if (!editingId) setDraft(activeDocName);
  }, [activeDocName, editingId]);

  useEffect(() => {
    if (!editingId) return;
    if (editingId !== activeId) {
      setEditingId(null);
      return;
    }
    const inputEl = inputRef.current;
    if (!inputEl) return;
    inputEl.focus();
    inputEl.select();
  }, [editingId, activeId]);

  // Keep active tab scrolled into view & detect horizontal overflow for the compact `▾` menu.
  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [activeId, tabIds.length]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      setHasOverflow(el.scrollWidth > el.clientWidth + 2);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [tabIds.length, activeDocName, phone]);

  // Close overflow dropdown on outside pointer down or Escape.
  useEffect(() => {
    if (!overflowOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (overflowWrapRef.current && !overflowWrapRef.current.contains(event.target as Node)) {
        setOverflowOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOverflowOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [overflowOpen]);

  const liveError = editingId ? validateDesignName(index, draft, editingId) : null;

  const beginRename = (id: string, currentName: string) => {
    if (id !== activeId) return;
    settledRef.current = false;
    setDraft(currentName);
    setEditingId(id);
  };

  const cancelRename = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    setEditingId(null);
    setDraft(activeDocName);
  };

  const commitRename = () => {
    if (settledRef.current) return;
    if (liveError) return;
    settledRef.current = true;
    const message = renameActive(draft);
    if (message) {
      settledRef.current = false;
      return;
    }
    setEditingId(null);
  };

  const nameForTab = (id: string) =>
    id === activeId ? activeDocName : designById(index, id)?.name ?? t('chrA.designBar.untitled');

  return (
    <div style={stripRow} data-save-state={status} data-design-id={activeId ?? ''}>
      <style>{`
        .gcad-design-lib, .gcad-tab-icon-btn {
          width: 24px;
          height: 24px;
          padding: 0;
          flex: none;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border: 1px solid var(${cssVarName('border')});
          border-radius: 6px;
          background: var(${cssVarName('section-bg')});
          color: var(${cssVarName('text-muted')});
          cursor: pointer;
          pointer-events: auto;
          transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
        }
        .gcad-design-lib { color: var(${cssVarName('text')}); }
        .gcad-design-lib:hover, .gcad-tab-icon-btn:hover {
          background: var(${cssVarName('hover-fill')});
          border-color: var(${cssVarName('accent-border')});
          color: var(${cssVarName('accent')});
        }
        .gcad-design-lib:active, .gcad-tab-icon-btn:active { background: var(${cssVarName('accent-soft')}); }
        .gcad-design-lib[aria-pressed="true"], .gcad-tab-icon-btn[aria-expanded="true"] {
          background: var(${cssVarName('accent-soft')});
          border-color: var(${cssVarName('accent-border')});
          color: var(${cssVarName('accent')});
        }
        .gcad-tab-scroll::-webkit-scrollbar { display: none; }
        .gcad-design-tab {
          height: 24px;
          min-width: 56px;
          max-width: 164px;
          padding: 0 3px 0 6px;
          flex: 0 1 auto;
          display: inline-flex;
          align-items: center;
          gap: 2px;
          border-radius: 6px 6px 0 0;
          border: 1px solid var(${cssVarName('border')});
          border-bottom: 1px solid var(${cssVarName('border-strong')});
          background: var(${cssVarName('chrome')});
          color: var(${cssVarName('text-muted')});
          font-size: 11px;
          font-weight: 500;
          cursor: pointer;
          pointer-events: auto;
          transition: background 120ms ease, border-color 120ms ease, color 120ms ease, opacity 120ms ease;
          position: relative;
          box-sizing: border-box;
        }
        .gcad-design-tab:hover {
          background: var(${cssVarName('hover-fill')});
          border-color: var(${cssVarName('border-strong')});
          color: var(${cssVarName('text')});
        }
        .gcad-design-tab[data-active="true"] {
          background: var(${cssVarName('viewport-bg')});
          border-color: var(${cssVarName('border-strong')});
          border-bottom-color: var(${cssVarName('viewport-bg')});
          box-shadow: inset 0 2px 0 var(${cssVarName('accent')});
          color: var(${cssVarName('text')});
          font-weight: 600;
          z-index: 2;
        }
        .gcad-design-tab[data-dragging="true"] {
          opacity: 0.5;
        }
        .gcad-tab-close {
          width: 15px;
          height: 15px;
          padding: 0;
          flex: none;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border: none;
          border-radius: 4px;
          background: transparent;
          color: var(${cssVarName('text-muted')});
          cursor: pointer;
          opacity: 0.45;
          transition: opacity 100ms ease, background 100ms ease, color 100ms ease;
        }
        .gcad-design-tab[data-active="true"] .gcad-tab-close,
        .gcad-design-tab:hover .gcad-tab-close,
        .gcad-tab-close:focus-visible {
          opacity: 0.8;
        }
        .gcad-tab-close:hover {
          opacity: 1 !important;
          background: var(${cssVarName('hover-fill')});
          color: var(${cssVarName('text')});
        }
        .gcad-overflow-row:hover {
          background: var(${cssVarName('hover-fill')});
        }
      `}</style>

      <div
        ref={scrollRef}
        className="gcad-tab-scroll"
        role="tablist"
        aria-label={t('chrA.designBar.openDesigns')}
        style={tabScroll}
        onWheel={(event) => {
          const el = scrollRef.current;
          if (!el || el.scrollWidth <= el.clientWidth) return;
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
            el.scrollLeft += event.deltaY;
            event.preventDefault();
          }
        }}
      >
        {tabIds.map((id) => {
          const isActive = id === activeId;
          const isDirty = Boolean(dirtyTabIds[id]);
          const tabName = nameForTab(id);
          const isEditing = editingId === id;
          const isDragging = draggingId === id;

          return (
            <div
              key={id}
              ref={isActive ? activeTabRef : undefined}
              role="tab"
              aria-selected={isActive}
              data-active={isActive ? 'true' : 'false'}
              data-tab-id={id}
              data-dirty={isDirty ? 'true' : 'false'}
              data-dragging={isDragging ? 'true' : 'false'}
              draggable={!isEditing && tabIds.length > 1}
              className="gcad-design-tab"
              title={`${tabName}${isDirty ? ' *' : ''}`}
              onDragStart={(event) => {
                if (isEditing) {
                  event.preventDefault();
                  return;
                }
                setDraggingId(id);
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', id);
              }}
              onDragOver={(event) => {
                if (!draggingId || draggingId === id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                reorderTabs(draggingId, id);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDraggingId(null);
              }}
              onDragEnd={() => {
                setDraggingId(null);
              }}
              onClick={() => {
                if (!isActive) void openDesign(id);
              }}
              onMouseDown={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  void requestCloseTab(id);
                }
              }}
              onDoubleClick={() => {
                if (isActive && !isEditing) beginRename(id, tabName);
              }}
            >
              {!isEditing && isActive ? <TabStatusIcon id={id} /> : null}

              {isEditing ? (
                <span
                  style={editWrap}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                >
                  <input
                    ref={inputRef}
                    value={draft}
                    aria-label={t('chrA.designBar.designName')}
                    aria-invalid={liveError ? true : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={() => {
                      if (liveError) cancelRename();
                      else commitRename();
                    }}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        if (!liveError) commitRename();
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        cancelRename();
                      }
                    }}
                    style={{
                      ...tabInput,
                      borderColor: liveError ? cssVar('danger-border') : cssVar('accent-border'),
                    }}
                  />
                  {liveError ? (
                    <span role="alert" style={floatingErrorText}>
                      {liveError}
                    </span>
                  ) : null}
                </span>
              ) : (
                <span style={tabLabelWrap}>
                  <span style={tabLabel}>{tabName}</span>
                  {isDirty ? (
                    <span aria-label={t('chrA.designBar.unsavedChanges')} style={dirtyStar}>
                      *
                    </span>
                  ) : null}
                </span>
              )}

              {!isEditing ? (
                <button
                  type="button"
                  className="gcad-tab-close"
                  aria-label={t('chrA.designBar.closeTab', { name: tabName })}
                  title={t('chrA.designBar.closeTab', { name: tabName })}
                  onClick={(event) => {
                    event.stopPropagation();
                    void requestCloseTab(id);
                  }}
                >
                  <X size={11} strokeWidth={2} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {hasOverflow || (phone && tabIds.length > 1) ? (
        <div ref={overflowWrapRef} style={{ position: 'relative', flex: 'none', pointerEvents: 'auto' }}>
          <button
            type="button"
            className="gcad-tab-icon-btn"
            aria-label={t('chrA.designBar.allOpenTabs', { count: tabIds.length })}
            aria-expanded={overflowOpen}
            title={t('chrA.designBar.allOpenTabs', { count: tabIds.length })}
            onClick={() => setOverflowOpen((prev) => !prev)}
          >
            <ChevronDown size={13} strokeWidth={1.9} aria-hidden="true" />
          </button>
          {overflowOpen ? (
            <div role="menu" className="gcad-scroll" style={overflowMenu}>
              {tabIds.map((id) => {
                const isActive = id === activeId;
                const isDirty = Boolean(dirtyTabIds[id]);
                const tabName = nameForTab(id);
                return (
                  <div
                    key={id}
                    role="menuitem"
                    className="gcad-overflow-row"
                    style={{
                      ...overflowRow,
                      color: isActive ? cssVar('accent') : cssVar('text'),
                      fontWeight: isActive ? 600 : 500,
                    }}
                    onClick={() => {
                      setOverflowOpen(false);
                      if (!isActive) void openDesign(id);
                    }}
                  >
                    <span style={tabLabel}>
                      {tabName}
                      {isDirty ? <span style={dirtyStar}>*</span> : null}
                    </span>
                    <button
                      type="button"
                      aria-label={t('chrA.designBar.closeTab', { name: tabName })}
                      style={overflowCloseBtn}
                      onClick={(event) => {
                        event.stopPropagation();
                        setOverflowOpen(false);
                        void requestCloseTab(id);
                      }}
                    >
                      <X size={11} strokeWidth={2} />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <button
        type="button"
        className="gcad-tab-icon-btn"
        aria-label={t('designBar.newDesignTab')}
        title={t('designBar.newDesign')}
        onClick={() => void newDesign()}
      >
        <Plus size={13} strokeWidth={2} aria-hidden="true" />
      </button>
    </div>
  );
}

function TabStatusIcon({ id }: { id: string }) {
  const t = useT();
  const configured = useCloudStore((s) => s.configured);
  const user = useCloudStore((s) => s.user);
  const isOnline = useCloudStore((s) => s.isOnline);
  const cloudDesigns = useCloudStore((s) => s.cloudDesigns);
  const designSyncStatus = useCloudStore((s) => s.designSyncStatus);
  const designSyncError = useCloudStore((s) => s.designSyncError);
  const flushDesignSync = useCloudStore((s) => s.flushDesignSync);
  const toggleDesignCloudSync = useCloudStore((s) => s.toggleDesignCloudSync);

  const index = useDesignStore((s) => s.index);
  const dirtyTabIds = useDesignStore((s) => s.dirtyTabIds);
  const saveStatus = useDesignStore((s) => s.status);
  const saveStatusMessage = useDesignStore((s) => s.statusMessage);
  const isNamed = useDesignStore((s) => s.isNamed);
  const openNamePrompt = useDesignStore((s) => s.openNamePrompt);
  const forceSave = useDesignStore((s) => s.forceSave);

  const isDirty = Boolean(dirtyTabIds[id]);
  const summary = designById(index, id);
  const cloudCopy = cloudDesigns.find((d) => d.id === id);
  const cloudAvailable = CLOUD_SYNC_BUILD_ENABLED && Boolean(configured || user) && Boolean(user);
  const isSyncedDesign = Boolean(cloudAvailable && (summary?.cloudSynced || cloudCopy));

  if (saveStatus === 'error') {
    return (
      <span
        role="status"
        aria-label={t('chrA.designBar.saveError')}
        title={saveStatusMessage ?? t('chrA.designBar.notSaved')}
        style={{ ...tabIconBtnStyle, color: cssVar('danger'), cursor: 'default' }}
      >
        <AlertCircle size={11} />
      </span>
    );
  }

  if (isDirty) {
    return (
      <button
        type="button"
        aria-label={t('chrA.designBar.saveDesign')}
        onClick={(event) => {
          event.stopPropagation();
          if (!isNamed(id)) openNamePrompt();
          else void forceSave(id);
        }}
        title={
          isSyncedDesign
            ? t('chrA.designBar.unsavedCloudTitle')
            : t('chrA.designBar.unsavedLocalTitle')
        }
        style={{ ...tabIconBtnStyle, color: cssVar('accent') }}
      >
        <Save size={11} />
      </button>
    );
  }

  if (!cloudAvailable) {
    if (saveStatus === 'saved') {
      return (
        <span role="status" aria-label={t('chrA.designBar.saved')} title={t('chrA.designBar.saved')} style={{ ...tabIconBtnStyle, color: cssVar('accent'), cursor: 'default' }}>
          <Check size={11} />
        </span>
      );
    }
    return null;
  }

  const state = designSyncStatus[id];
  const errorMsg = designSyncError[id];

  if (!isSyncedDesign) {
    return (
      <button
        type="button"
        aria-label={t('chrA.designBar.syncToCloud')}
        onClick={(event) => {
          event.stopPropagation();
          void toggleDesignCloudSync(id);
        }}
        title={t('chrA.designBar.syncToCloudTitle')}
        style={{ ...tabIconBtnStyle, color: cssVar('text-muted'), opacity: 0.72 }}
      >
        <CloudUpload size={11} />
      </button>
    );
  }

  if (!isOnline) {
    return (
      <span
        role="status"
        aria-label={t('chrA.designBar.offline')}
        title={t('chrA.designBar.offlineTitle')}
        style={{ ...tabIconBtnStyle, color: cssVar('text-muted'), cursor: 'default' }}
      >
        <CloudOff size={11} />
      </span>
    );
  }

  if (state === 'error') {
    return (
      <button
        type="button"
        aria-label={t('chrA.designBar.cloudSyncFailed')}
        onClick={(event) => {
          event.stopPropagation();
          void flushDesignSync(id, { forceThumb: true });
        }}
        title={errorMsg ? t('chrA.designBar.cloudSyncErrorDetail', { error: errorMsg }) : t('chrA.designBar.cloudSyncError')}
        style={{ ...tabIconBtnStyle, color: cssVar('danger') }}
      >
        <AlertCircle size={11} />
      </button>
    );
  }

  if (state === 'syncing' || state === 'pending') {
    return (
      <span
        role="status"
        aria-label={t('chrA.designBar.syncingToCloud')}
        title={t('chrA.designBar.uploadingCloud')}
        style={{ ...tabIconBtnStyle, color: cssVar('accent'), cursor: 'default' }}
      >
        <RefreshCw size={11} />
      </span>
    );
  }

  const syncedAtIso = cloudCopy?.updatedAt ?? summary?.cloudSyncedAt;
  const syncedTime = syncedAtIso ? formatTimeOfDay(syncedAtIso) : null;

  return (
    <button
      type="button"
      aria-label={t('chrA.designBar.cloudSaved')}
      onClick={(event) => {
        event.stopPropagation();
        void flushDesignSync(id, { forceUpload: true });
      }}
      title={
        syncedTime
          ? t('chrA.designBar.cloudSavedAt', { time: syncedTime })
          : t('chrA.designBar.cloudSavedForce')
      }
      style={{ ...tabIconBtnStyle, color: cssVar('accent'), opacity: 0.85 }}
    >
      <Cloud size={11} />
    </button>
  );
}

function formatTimeOfDay(iso: string): string | null {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

const tabIconBtnStyle: React.CSSProperties = {
  width: 15,
  height: 15,
  padding: 0,
  flex: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  cursor: 'pointer',
  pointerEvents: 'auto',
};

/**
 * Used inside `DesignDrawer`'s header when the drawer is open.
 */
export function DesignIdentity() {
  const t = useT();
  const name = useDocumentStore((s) => s.document.name);
  const index = useDesignStore((s) => s.index);
  const activeId = useDesignStore((s) => s.activeId);
  const dirtyTabIds = useDesignStore((s) => s.dirtyTabIds);
  const status = useDesignStore((s) => s.status);
  const statusMessage = useDesignStore((s) => s.statusMessage);
  const drawerOpen = useDesignStore((s) => s.drawerOpen);
  const toggleDrawer = useDesignStore((s) => s.toggleDrawer);
  const renameActive = useDesignStore((s) => s.renameActive);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);

  useEffect(() => {
    if (!editing) setDraft(name);
  }, [name, editing]);

  useEffect(() => {
    if (!editing) return;
    const inputEl = inputRef.current;
    if (!inputEl) return;
    inputEl.focus();
    inputEl.select();
  }, [editing]);

  const liveError = editing ? validateDesignName(index, draft, activeId) : null;
  const isDirty = Boolean(activeId && dirtyTabIds[activeId]);

  const begin = () => {
    if (editing) return;
    settledRef.current = false;
    setDraft(name);
    setEditing(true);
  };

  const cancel = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    setEditing(false);
    setDraft(name);
  };

  const commit = () => {
    if (settledRef.current) return;
    if (liveError) return;
    settledRef.current = true;
    const message = renameActive(draft);
    if (message) {
      settledRef.current = false;
      return;
    }
    setEditing(false);
  };

  return (
    <div style={identity} data-save-state={status} data-design-id={activeId ?? ''}>
      <style>{`
        .gcad-design-lib {
          width: 24px;
          height: 24px;
          padding: 0;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border: 1px solid var(${cssVarName('border')});
          border-radius: 6px;
          background: var(${cssVarName('section-bg')});
          color: var(${cssVarName('text')});
          cursor: pointer;
          pointer-events: auto;
          transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
        }
        .gcad-design-lib:hover {
          background: var(${cssVarName('hover-fill')});
          border-color: var(${cssVarName('accent-border')});
          color: var(${cssVarName('accent')});
        }
        .gcad-design-lib:active { background: var(${cssVarName('accent-soft')}); }
        .gcad-design-lib[aria-pressed="true"] {
          background: var(${cssVarName('accent-soft')});
          border-color: var(${cssVarName('accent-border')});
          color: var(${cssVarName('accent')});
        }
        .gcad-design-name:hover { background: var(${cssVarName('hover-fill')}); }
      `}</style>
      <button
        type="button"
        className="gcad-design-lib"
        aria-label={t('designBar.designs')}
        aria-pressed={drawerOpen}
        title={t('designBar.designs')}
        onClick={() => toggleDrawer()}
      >
        {drawerOpen ? (
          <PanelLeftClose size={14} strokeWidth={1.8} aria-hidden="true" />
        ) : (
          <PanelLeft size={14} strokeWidth={1.8} aria-hidden="true" />
        )}
      </button>

      {editing ? (
        <span style={editWrap}>
          <input
            ref={inputRef}
            value={draft}
            aria-label={t('chrA.designBar.designName')}
            aria-invalid={liveError ? true : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (liveError) cancel();
              else commit();
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') {
                event.preventDefault();
                if (!liveError) commit();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                cancel();
              }
            }}
            style={{ ...input, borderColor: liveError ? cssVar('danger-border') : cssVar('accent-border') }}
          />
          {liveError ? (
            <span role="alert" style={errorText}>
              {liveError}
            </span>
          ) : null}
        </span>
      ) : (
        <button
          type="button"
          className="gcad-design-name"
          aria-label={t('chrA.designBar.doubleClickRenameAria', { name })}
          title={t('chrA.designBar.doubleClickRename')}
          onDoubleClick={begin}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === 'F2') {
              event.preventDefault();
              event.stopPropagation();
              begin();
            }
          }}
          style={nameButton}
        >
          {name}
          {isDirty ? <span style={dirtyStar}>*</span> : null}
        </button>
      )}

      <SaveState status={status} message={statusMessage} />
    </div>
  );
}

function SaveState({
  status,
  message,
}: {
  status: 'clean' | 'pending' | 'saved' | 'error';
  message: string | null;
}) {
  const t = useT();
  if (status === 'error') {
    return (
      <span
        role="status"
        aria-label={t('chrA.designBar.notSaved')}
        title={message ?? t('chrA.designBar.notSaved')}
        style={{ ...dot, background: cssVar('danger') }}
      />
    );
  }
  if (status === 'saved') {
    return (
      <span role="status" aria-label={t('chrA.designBar.saved')} title={t('chrA.designBar.saved')} style={savedMark}>
        <Check size={12} />
      </span>
    );
  }
  return null;
}

const bar: React.CSSProperties = {
  position: 'absolute',
  top: 6,
  left: 6,
  zIndex: 85,
  pointerEvents: 'none',
  userSelect: 'none',
  color: cssVar('text'),
};

const stripRow: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 3,
  maxWidth: '100%',
  pointerEvents: 'none',
};

const tabScroll: React.CSSProperties = {
  display: 'flex',
  alignItems: 'flex-end',
  gap: 1,
  minWidth: 0,
  overflowX: 'auto',
  scrollbarWidth: 'none',
  pointerEvents: 'auto',
};

const tabLabelWrap: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  minWidth: 0,
  overflow: 'hidden',
};

const tabLabel: React.CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const dirtyStar: React.CSSProperties = {
  flex: 'none',
  marginLeft: 1,
  color: cssVar('accent'),
  fontWeight: 700,
};

const tabInput: React.CSSProperties = {
  width: 132,
  height: 20,
  padding: '0 4px',
  borderRadius: 4,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 11.5,
  fontWeight: 600,
  fontFamily: 'inherit',
  outline: 'none',
};

const floatingErrorText: React.CSSProperties = {
  position: 'absolute',
  top: 26,
  left: 0,
  zIndex: 90,
  whiteSpace: 'nowrap',
  padding: '2px 6px',
  borderRadius: 5,
  border: `1px solid ${cssVar('danger-border')}`,
  background: cssVar('surface-solid'),
  fontSize: 10,
  lineHeight: 1.25,
  color: cssVar('danger'),
  boxShadow: cssVar('shadow'),
};

const overflowMenu: React.CSSProperties = {
  position: 'absolute',
  top: 28,
  right: 0,
  zIndex: 95,
  minWidth: 184,
  maxWidth: 260,
  maxHeight: 280,
  overflowY: 'auto',
  padding: 4,
  borderRadius: 8,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface-solid'),
  boxShadow: cssVar('shadow'),
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
};

const overflowRow: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  height: 26,
  padding: '0 6px 0 8px',
  borderRadius: 5,
  fontSize: 11.5,
  cursor: 'pointer',
};

const overflowCloseBtn: React.CSSProperties = {
  width: 18,
  height: 18,
  padding: 0,
  flex: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: 'none',
  borderRadius: 4,
  background: 'transparent',
  color: cssVar('text-muted'),
  cursor: 'pointer',
};

const identity: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  pointerEvents: 'none',
  color: cssVar('text'),
};

const nameButton: React.CSSProperties = {
  height: 24,
  maxWidth: 220,
  padding: '0 6px',
  border: 'none',
  borderRadius: 5,
  background: 'transparent',
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'inherit',
  textAlign: 'left',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  cursor: 'text',
  pointerEvents: 'auto',
};

const editWrap: React.CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 2,
  pointerEvents: 'auto',
};

const input: React.CSSProperties = {
  width: 180,
  height: 24,
  padding: '0 5px',
  borderRadius: 5,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'inherit',
  outline: 'none',
};

const errorText: React.CSSProperties = {
  maxWidth: 220,
  padding: '0 2px',
  fontSize: 10,
  lineHeight: 1.25,
  color: cssVar('danger'),
};

const dot: React.CSSProperties = {
  width: 6,
  height: 6,
  flex: 'none',
  borderRadius: 3,
};

const savedMark: React.CSSProperties = {
  display: 'inline-flex',
  flex: 'none',
  color: cssVar('text-muted'),
  opacity: 0.9,
};
