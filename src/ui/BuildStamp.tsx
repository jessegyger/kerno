import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download, ExternalLink, Flame, History, Package, RefreshCw } from 'lucide-react';
import { AdminBugsSlot } from '../cloud/adminBugsSlot';
import { t as i18nT, useT } from '../i18n';
import { cssVar } from './theme';
import { STAMP_BOTTOM } from './chromeLayout';
import { ToolHudShell } from './ToolHudShell';
import { useSettingsStore } from './settingsStore';
import { useUpdateStore } from './updateStore';
import { Z_MENU } from './windowFocus';

export function clampPopoverAboveAnchor(opts: {
  anchor: { left: number; right: number; top: number };
  popoverWidth: number;
  vw: number;
  vh: number;
  margin?: number;
  gap?: number;
}): { left: number; bottom: number; width: number } {
  const { anchor, popoverWidth, vw, vh, margin = 8, gap = 8 } = opts;
  const width = Math.max(120, Math.min(popoverWidth, Math.max(120, vw - margin * 2)));
  const idealLeft = anchor.right - width;
  const left = Math.round(Math.max(margin, Math.min(vw - width - margin, idealLeft)));
  const rawBottom = vh - anchor.top + gap;
  const bottom = Math.round(Math.max(margin, Math.min(Math.max(margin, vh - 96), rawBottom)));
  return { left, bottom, width };
}

export interface ChangelogEntry {
  sha: string;
  date: string;
  message: string;
}

declare const __BUILD_TIME__: number | undefined;
declare const __APP_VERSION__: string | undefined;
declare const __KERNEL_VERSION__: string | undefined;
declare const __BUILD_CHANGELOG__: ChangelogEntry[] | undefined;

const INITIAL_BUILD_MS = typeof __BUILD_TIME__ === 'number' ? __BUILD_TIME__ : Date.now();
export const APP_VERSION =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.length > 0 ? __APP_VERSION__ : '0.1.0';
export const KERNEL_VERSION =
  typeof __KERNEL_VERSION__ === 'string' && __KERNEL_VERSION__.length > 0
    ? __KERNEL_VERSION__.replace(/\.(tgz|tar\.gz)$/i, '')
    : 'Kernos';
const BUILD_CHANGELOG: ChangelogEntry[] = Array.isArray(__BUILD_CHANGELOG__) ? __BUILD_CHANGELOG__ : [];
const CHANGELOG_PAGE_SIZE = 30;

function kernelNumberOf(label: string): string {
  const m = label.match(/([0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.]+)?)/);
  return m ? m[1] : label;
}

function KernoLogoMark() {
  return (
    <img
      src="/brand/kerno-icon-32.png"
      alt=""
      aria-hidden="true"
      width={14}
      height={14}
      draggable={false}
      style={{
        display: 'block',
        width: 14,
        height: 14,
        borderRadius: 3,
        flexShrink: 0,
      }}
    />
  );
}

function ForgeLogoMark() {
  return (
    <Flame
      size={13}
      strokeWidth={2.2}
      aria-hidden="true"
      style={{ color: '#c084fc', display: 'block', flexShrink: 0 }}
    />
  );
}

function formatRelative(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return i18nT(sec === 1 ? 'ws.stamp.secAgo' : 'ws.stamp.secsAgo', { n: sec });
  const min = Math.floor(sec / 60);
  if (min < 60) return i18nT('ws.stamp.minAgo', { n: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return i18nT(hr === 1 ? 'ws.stamp.hrAgo' : 'ws.stamp.hrsAgo', { n: hr });
  const days = Math.floor(hr / 24);
  return i18nT(days === 1 ? 'ws.stamp.dayAgo' : 'ws.stamp.daysAgo', { n: days });
}

function formatCommitDate(iso: string, nowMs: number): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diff = nowMs - ts;
  if (diff >= 0 && diff < 7 * 86_400_000) return formatRelative(diff);
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return iso.slice(0, 10);
  }
}

const UPDATE_POLL_MS = 3 * 60_000;
const MAIN_BUNDLE_RE = /\/assets\/main-[A-Za-z0-9_-]+\.js/;

function currentMainBundle(): string | null {
  if (typeof document === 'undefined') return null;
  const scripts = document.querySelectorAll('script[type="module"][src]');
  for (const el of scripts) {
    const src = el.getAttribute('src') ?? '';
    const m = src.match(MAIN_BUNDLE_RE);
    if (m) return m[0];
  }
  return null;
}

export const BuildStamp: React.FC = () => {
  const t = useT();
  const showVersionStamp = useSettingsStore((s) => s.showVersionStamp);
  const [buildMs, setBuildMs] = useState(INITIAL_BUILD_MS);
  const [kernelVersion, setKernelVersion] = useState(KERNEL_VERSION);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const [fullChangelog, setFullChangelog] = useState<ChangelogEntry[] | null>(null);
  const [visibleCount, setVisibleCount] = useState(() => BUILD_CHANGELOG.length);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [updatePopoverOpen, setUpdatePopoverOpen] = useState(false);
  const [updatePopoverPos, setUpdatePopoverPos] = useState<{ left: number; bottom: number; width: number } | null>(null);
  const updateRef = useRef<HTMLDivElement>(null);

  const localAvailable = useUpdateStore((s) => s.localAvailable);
  const canLocalUpdate = useUpdateStore((s) => s.canUpdate);
  const autoCheckUpdates = useUpdateStore((s) => s.autoCheckUpdates);
  const autoCheckIntervalMinutes = useUpdateStore((s) => s.autoCheckIntervalMinutes);
  const localUpdateAvailable = useUpdateStore((s) => s.updateAvailable);
  const behindCount = useUpdateStore((s) => s.behindCount);
  const remoteSummary = useUpdateStore((s) => s.remoteSummary);
  const applying = useUpdateStore((s) => s.applying);
  const restarting = useUpdateStore((s) => s.restarting);
  const needsRestart = useUpdateStore((s) => s.needsRestart);
  const localError = useUpdateStore((s) => s.error);
  const fetchLocalStatus = useUpdateStore((s) => s.fetchStatus);
  const checkLocalUpdates = useUpdateStore((s) => s.checkForUpdates);
  const applyLocalUpdate = useUpdateStore((s) => s.applyUpdate);
  const restartLocalApp = useUpdateStore((s) => s.restartApp);

  const showLocalRestart = localAvailable && needsRestart;
  const showLocalUpdate = localAvailable && !needsRestart && localUpdateAvailable;
  const showPackage = updateAvailable || showLocalRestart || showLocalUpdate;

  const syncUpdatePopoverPos = useCallback(() => {
    const el = updateRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    setUpdatePopoverPos(
      clampPopoverAboveAnchor({
        anchor: { left: rect.left, right: rect.right, top: rect.top },
        popoverWidth: 196,
        vw: window.innerWidth,
        vh: window.innerHeight,
      }),
    );
  }, []);

  useLayoutEffect(() => {
    if (!updatePopoverOpen) return;
    syncUpdatePopoverPos();
    window.addEventListener('resize', syncUpdatePopoverPos);
    window.addEventListener('orientationchange', syncUpdatePopoverPos);
    return () => {
      window.removeEventListener('resize', syncUpdatePopoverPos);
      window.removeEventListener('orientationchange', syncUpdatePopoverPos);
    };
  }, [updatePopoverOpen, syncUpdatePopoverPos]);

  const loadOlderCommits = useCallback(() => {
    if (fullChangelog !== null) {
      setVisibleCount((prev) => Math.min(prev + CHANGELOG_PAGE_SIZE, fullChangelog.length));
      return;
    }
    if (loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    void fetch('/changelog.json')
      .then((res) => (res.ok ? res.json() : []))
      .then((data: unknown) => {
        const list = Array.isArray(data)
          ? data.filter(
              (item): item is ChangelogEntry =>
                !!item &&
                typeof item === 'object' &&
                typeof (item as ChangelogEntry).sha === 'string' &&
                typeof (item as ChangelogEntry).message === 'string',
            )
          : [];
        const resolved = list.length > 0 ? list : BUILD_CHANGELOG;
        setFullChangelog(resolved);
        setVisibleCount((prev) => Math.min(prev + CHANGELOG_PAGE_SIZE, resolved.length));
      })
      .catch(() => {
        setFullChangelog(BUILD_CHANGELOG);
      })
      .finally(() => {
        loadingOlderRef.current = false;
        setLoadingOlder(false);
      });
  }, [fullChangelog]);

  const changelogSource = fullChangelog ?? BUILD_CHANGELOG;
  const visibleChangelog = changelogSource.slice(0, visibleCount);
  const hasMoreChangelog = fullChangelog === null ? BUILD_CHANGELOG.length >= 20 : visibleCount < fullChangelog.length;

  const handleChangelogScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (!hasMoreChangelog || loadingOlder) return;
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
      loadOlderCommits();
    }
  };

  useEffect(() => {
    if (import.meta.hot) return;
    const initialBundle = currentMainBundle();
    if (!initialBundle) return;
    let cancelled = false;
    const checkForUpdate = () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      void fetch('/', { cache: 'no-store' })
        .then((res) => (res.ok ? res.text() : ''))
        .then((html) => {
          if (cancelled || !html) return;
          const m = html.match(MAIN_BUNDLE_RE);
          if (m && m[0] !== initialBundle) {
            setUpdateAvailable(true);
          }
        })
        .catch(() => {});
    };
    const intervalId = window.setInterval(checkForUpdate, UPDATE_POLL_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkForUpdate();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    void fetchLocalStatus();
  }, [fetchLocalStatus]);

  useEffect(() => {
    if (!localAvailable || !canLocalUpdate || !autoCheckUpdates) return;
    const intervalMs = Math.max(1, autoCheckIntervalMinutes) * 60 * 1000;
    const initialTimer = window.setTimeout(() => {
      void checkLocalUpdates();
    }, 4_000);
    const interval = window.setInterval(() => {
      void checkLocalUpdates();
    }, intervalMs);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [localAvailable, canLocalUpdate, autoCheckUpdates, autoCheckIntervalMinutes, checkLocalUpdates]);

  useEffect(() => {
    if (!updatePopoverOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (updateRef.current?.contains(event.target as Node)) return;
      setUpdatePopoverOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setUpdatePopoverOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [updatePopoverOpen]);

  useEffect(() => {
    if (!import.meta.hot) return;
    let cancelled = false;
    void fetch('/__kerno_build_time', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { buildMs?: number; kernelVersion?: string } | null) => {
        if (cancelled) return;
        if (typeof data?.buildMs === 'number') {
          setBuildMs(data.buildMs);
          setNow(Date.now());
        }
        if (typeof data?.kernelVersion === 'string' && data.kernelVersion.length > 0) {
          setKernelVersion(data.kernelVersion);
        }
      })
      .catch(() => {});

    const onBuildTime = (payload: unknown) => {
      if (typeof payload === 'number') {
        setBuildMs(payload);
      } else if (payload && typeof payload === 'object') {
        const obj = payload as { buildMs?: number; kernelVersion?: string };
        setBuildMs(typeof obj.buildMs === 'number' ? obj.buildMs : Date.now());
        if (typeof obj.kernelVersion === 'string' && obj.kernelVersion.length > 0) {
          setKernelVersion(obj.kernelVersion);
        }
      } else {
        setBuildMs(Date.now());
      }
      setNow(Date.now());
    };
    import.meta.hot.on('kerno:build-time', onBuildTime);
    import.meta.hot.on('vite:afterUpdate', () => onBuildTime(Date.now()));
    return () => {
      cancelled = true;
      import.meta.hot?.off('kerno:build-time', onBuildTime);
    };
  }, []);

  useEffect(() => {
    const intervalMs = now - buildMs < 60_000 ? 1000 : 15_000;
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [now - buildMs < 60_000]);

  return (
    <>
      {open ? (
        <ToolHudShell
          category="solid"
          title={t('ws.stamp.whatsNew')}
          toolId="changelog"
          icon={<History size={13} />}
          as="div"
          verticalWidth={360}
          defaultHeight={380}
          minWidth={260}
          minHeight={180}
          variant="panel"
          minimizedSummary={kernelVersion}
          onClose={() => setOpen(false)}
          closeLabel={t('ws.stamp.closeChangelog')}
          closeTitle={t('ws.stamp.closeChangelog')}
          dataTestId="changelog-window"
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              paddingBottom: 6,
              borderBottom: `1px solid ${cssVar('border')}`,
              flex: 'none',
            }}
          >
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 10.5,
                lineHeight: 1,
                color: cssVar('text-muted'),
                minWidth: 0,
              }}
            >
              <span
                title={t('ws.stamp.kernoVersionTitle', { version: APP_VERSION })}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, lineHeight: 1 }}
              >
                <KernoLogoMark />
                <span>Kerno {APP_VERSION}</span>
              </span>
              <span style={{ opacity: 0.4, lineHeight: 1 }}>·</span>
              <span
                title={t('ws.stamp.forgeVersionTitle', { version: kernelNumberOf(kernelVersion) })}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, lineHeight: 1 }}
              >
                <ForgeLogoMark />
                <span>Kernos Forge {kernelNumberOf(kernelVersion)}</span>
              </span>
            </span>
            <a
              href="https://github.com/jessegyger/kerno/commits/main"
              target="_blank"
              rel="noreferrer"
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 11,
                fontWeight: 600,
                color: cssVar('accent'),
                textDecoration: 'none',
              }}
            >
              <span>GitHub</span>
              <ExternalLink size={11} />
            </a>
          </div>

          <div
            className="gcad-tool-hud-scroll"
            onPointerDown={(e) => e.stopPropagation()}
            onScroll={handleChangelogScroll}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              paddingTop: 6,
            }}
          >
            {visibleChangelog.length > 0 ? (
              <>
                {visibleChangelog.map((entry) => (
                  <a
                    key={entry.sha}
                    href={`https://github.com/jessegyger/kerno/commit/${entry.sha}`}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                      padding: '6px 8px',
                      borderRadius: 7,
                      background: cssVar('surface-raised'),
                      border: `1px solid ${cssVar('border')}`,
                      textDecoration: 'none',
                      color: cssVar('text'),
                    }}
                  >
                    <div style={{ fontSize: 11.5, lineHeight: 1.35, color: cssVar('text') }}>{entry.message}</div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        fontSize: 10,
                        color: cssVar('text-muted'),
                      }}
                    >
                      <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{entry.sha}</span>
                      <span>{formatCommitDate(entry.date, now)}</span>
                    </div>
                  </a>
                ))}
                {hasMoreChangelog ? (
                  <button
                    type="button"
                    onClick={loadOlderCommits}
                    disabled={loadingOlder}
                    style={{
                      marginTop: 2,
                      padding: '6px 8px',
                      borderRadius: 7,
                      background: 'transparent',
                      border: `1px solid ${cssVar('border')}`,
                      color: cssVar('text-muted'),
                      fontSize: 10.5,
                      cursor: loadingOlder ? 'default' : 'pointer',
                    }}
                  >
                    {loadingOlder ? t('ws.stamp.loadingOlder') : t('ws.stamp.loadOlder')}
                  </button>
                ) : fullChangelog && fullChangelog.length > BUILD_CHANGELOG.length ? (
                  <div
                    style={{
                      textAlign: 'center',
                      fontSize: 10,
                      color: cssVar('text-muted'),
                      padding: '4px 0 2px',
                    }}
                  >
                    {t('ws.stamp.showingAllCommits', { count: fullChangelog.length })}
                  </div>
                ) : null}
              </>
            ) : (
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), padding: '8px 4px', lineHeight: 1.45 }}>
                {t('ws.stamp.viewOnGithub')}
              </div>
            )}
          </div>
        </ToolHudShell>
      ) : null}

      <div
        style={{
          position: 'absolute',
          right: 12,
          bottom: STAMP_BOTTOM,
          zIndex: updatePopoverOpen ? Z_MENU : 240,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          pointerEvents: 'auto',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
      >
        {showPackage ? (
          <div ref={updateRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            {updatePopoverOpen ? (
              <div
                role="dialog"
                aria-label={t('ws.stamp.updateAvailable')}
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  position: 'fixed',
                  ...(updatePopoverPos
                    ? {
                        left: updatePopoverPos.left,
                        bottom: updatePopoverPos.bottom,
                        width: updatePopoverPos.width,
                      }
                    : {
                        right: 8,
                        bottom: `calc(${STAMP_BOTTOM} + 28px)`,
                        width: 'min(196px, calc(100vw - 16px))',
                      }),
                  boxSizing: 'border-box',
                  padding: '9px 10px',
                  borderRadius: 9,
                  background: cssVar('surface-solid'),
                  border: `1px solid ${cssVar('border')}`,
                  boxShadow: cssVar('shadow'),
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  zIndex: Z_MENU,
                  fontFamily: 'system-ui, -apple-system, sans-serif',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: cssVar('text') }}>
                  <Package size={13} style={{ color: '#e68a2e', flexShrink: 0 }} />
                  <span>
                    {showLocalRestart
                      ? restarting
                        ? t('ws.stamp.restarting')
                        : t('ws.stamp.updateInstalled')
                      : showLocalUpdate && behindCount > 0
                        ? t('ws.stamp.updateAvailableCount', { count: behindCount })
                        : t('ws.stamp.updateAvailable')}
                  </span>
                </div>
                {localError && (showLocalUpdate || showLocalRestart) ? (
                  <div style={{ fontSize: 11, color: cssVar('danger'), lineHeight: 1.35, wordBreak: 'break-word' }}>
                    {localError}
                  </div>
                ) : null}
                <button
                  type="button"
                  disabled={showLocalRestart ? restarting : showLocalUpdate ? applying : false}
                  title={showLocalUpdate && remoteSummary ? t('ws.stamp.latestSummary', { summary: remoteSummary }) : undefined}
                  onClick={() => {
                    if (showLocalRestart) {
                      void restartLocalApp();
                    } else if (showLocalUpdate) {
                      void applyLocalUpdate();
                    } else {
                      window.location.reload();
                    }
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    width: '100%',
                    padding: '6px 10px',
                    borderRadius: 6,
                    border: 'none',
                    background: '#e68a2e',
                    color: '#ffffff',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: (showLocalRestart ? restarting : showLocalUpdate ? applying : false) ? 'wait' : 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  {showLocalUpdate && !showLocalRestart ? <Download size={12} /> : <RefreshCw size={12} />}
                  <span>
                    {showLocalRestart
                      ? restarting
                        ? t('ws.stamp.restarting')
                        : t('ws.stamp.restartNow')
                      : showLocalUpdate
                        ? applying
                          ? t('ws.stamp.updating')
                          : t('ws.stamp.updateAndRestart')
                        : t('ws.stamp.restartAndUpdate')}
                  </span>
                </button>
              </div>
            ) : null}
            <button
              type="button"
              title={
                showLocalRestart
                  ? t('ws.stamp.installedTitle')
                  : showLocalUpdate && remoteSummary
                    ? t('ws.stamp.availableSummaryTitle', { summary: remoteSummary })
                    : t('ws.stamp.availableClickTitle')
              }
              aria-label={t('ws.stamp.updateAvailable')}
              aria-expanded={updatePopoverOpen}
              onClick={() => {
                setUpdatePopoverOpen((v) => {
                  const next = !v;
                  if (next) syncUpdatePopoverPos();
                  return next;
                });
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 20,
                height: 20,
                padding: 0,
                borderRadius: 5,
                border: 'none',
                background: updatePopoverOpen ? 'rgba(230, 138, 46, 0.18)' : 'transparent',
                color: '#e68a2e',
                cursor: 'pointer',
              }}
            >
              <Package size={13} />
            </button>
          </div>
        ) : null}

        {showVersionStamp ? (
          <button
            type="button"
            title={t('ws.stamp.viewWhatsNewTitle')}
            aria-expanded={open}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpen((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '2px 6px',
              margin: '-2px -6px',
              borderRadius: 5,
              border: 'none',
              outline: 'none',
              background: open ? cssVar('section-bg') : 'transparent',
              userSelect: 'none',
              WebkitUserSelect: 'none',
              fontSize: 11,
              lineHeight: 1,
              color: open ? cssVar('text') : cssVar('text-muted'),
              opacity: open ? 1 : 0.9,
              cursor: 'pointer',
              fontFamily: 'system-ui, -apple-system, sans-serif',
            }}
          >
            <span
              title={t('ws.stamp.kernoVersionTitle', { version: APP_VERSION })}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, lineHeight: 1 }}
            >
              <KernoLogoMark />
              <span style={{ display: 'inline-block', lineHeight: 1 }}>{APP_VERSION}</span>
            </span>
            <span style={{ opacity: 0.4, lineHeight: 1 }}>·</span>
            <span
              title={t('ws.stamp.forgeVersionTitle', { version: kernelNumberOf(kernelVersion) })}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, lineHeight: 1 }}
            >
              <ForgeLogoMark />
              <span style={{ display: 'inline-block', lineHeight: 1 }}>{kernelNumberOf(kernelVersion)}</span>
            </span>
            <span style={{ opacity: 0.4, lineHeight: 1 }}>·</span>
            <span
              title={t('ws.stamp.lastUpdatedTitle')}
              style={{ display: 'inline-block', lineHeight: 1 }}
            >
              {formatRelative(now - buildMs)}
            </span>
          </button>
        ) : null}
        <AdminBugsSlot />
      </div>
    </>
  );
};
