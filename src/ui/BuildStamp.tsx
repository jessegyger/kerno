import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, History, Package, RefreshCw } from 'lucide-react';
import { cssVar } from './theme';
import { STAMP_BOTTOM } from './chromeLayout';
import { ToolHudShell } from './ToolHudShell';
import { Z_MENU } from './windowFocus';

export interface ChangelogEntry {
  sha: string;
  date: string;
  message: string;
}

declare const __BUILD_TIME__: number | undefined;
declare const __KERNEL_VERSION__: string | undefined;
declare const __BUILD_CHANGELOG__: ChangelogEntry[] | undefined;

const INITIAL_BUILD_MS = typeof __BUILD_TIME__ === 'number' ? __BUILD_TIME__ : Date.now();
export const KERNEL_VERSION =
  typeof __KERNEL_VERSION__ === 'string' && __KERNEL_VERSION__.length > 0
    ? __KERNEL_VERSION__.replace(/\.(tgz|tar\.gz)$/i, '')
    : 'Kernos';
const BUILD_CHANGELOG: ChangelogEntry[] = Array.isArray(__BUILD_CHANGELOG__) ? __BUILD_CHANGELOG__ : [];

function formatRelative(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec} second${sec === 1 ? '' : 's'} ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  const days = Math.floor(hr / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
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
  const [buildMs, setBuildMs] = useState(INITIAL_BUILD_MS);
  const [kernelVersion, setKernelVersion] = useState(KERNEL_VERSION);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [updatePopoverOpen, setUpdatePopoverOpen] = useState(false);
  const updateRef = useRef<HTMLDivElement>(null);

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
          title="What's New"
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
          closeLabel="Close changelog"
          closeTitle="Close changelog"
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
            <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>
              {kernelVersion} · updated {formatRelative(now - buildMs)}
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
            {BUILD_CHANGELOG.length > 0 ? (
              BUILD_CHANGELOG.map((entry) => (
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
              ))
            ) : (
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), padding: '8px 4px', lineHeight: 1.45 }}>
                View the latest updates and commit history on GitHub.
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
          zIndex: updatePopoverOpen ? Z_MENU : 10,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          pointerEvents: 'auto',
        }}
      >
        {updateAvailable ? (
          <div ref={updateRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            {updatePopoverOpen ? (
              <div
                role="dialog"
                aria-label="Update available"
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  position: 'absolute',
                  right: 0,
                  bottom: 'calc(100% + 8px)',
                  width: 196,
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
                  <span>Update available</span>
                </div>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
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
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  <RefreshCw size={12} />
                  <span>Restart &amp; Update</span>
                </button>
              </div>
            ) : null}
            <button
              type="button"
              title="Update available — click to restart & update"
              aria-label="Update available"
              aria-expanded={updatePopoverOpen}
              onClick={() => setUpdatePopoverOpen((v) => !v)}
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

        <button
          type="button"
          title="Click to view recent changes"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          style={{
            padding: '2px 5px',
            margin: '-2px -5px',
            borderRadius: 5,
            border: 'none',
            background: open ? cssVar('section-bg') : 'transparent',
            userSelect: 'none',
            fontSize: 11,
            lineHeight: 1.2,
            color: open ? cssVar('text') : cssVar('text-muted'),
            opacity: open ? 1 : 0.85,
            cursor: 'pointer',
            fontFamily: 'system-ui, -apple-system, sans-serif',
          }}
        >
          {kernelVersion} · {formatRelative(now - buildMs)}
        </button>
      </div>
    </>
  );
};
