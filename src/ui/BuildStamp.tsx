import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { cssVar } from './theme';
import { STAMP_BOTTOM } from './chromeLayout';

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

export const BuildStamp: React.FC = () => {
  const [buildMs, setBuildMs] = useState(INITIAL_BUILD_MS);
  const [kernelVersion, setKernelVersion] = useState(KERNEL_VERSION);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  return (
    <div
      ref={rootRef}
      style={{
        position: 'absolute',
        right: 12,
        bottom: STAMP_BOTTOM,
        zIndex: open ? 80 : 10,
        pointerEvents: 'auto',
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      {open ? (
        <div
          role="dialog"
          aria-label="Recent changes"
          style={{
            position: 'absolute',
            right: 0,
            bottom: 24,
            width: 360,
            maxWidth: 'calc(100vw - 24px)',
            maxHeight: 360,
            display: 'flex',
            flexDirection: 'column',
            borderRadius: 10,
            background: cssVar('bg-elevated'),
            border: `1px solid ${cssVar('border-strong')}`,
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.35)',
            color: cssVar('text'),
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              padding: '10px 12px',
              borderBottom: `1px solid ${cssVar('border')}`,
              flex: 'none',
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: cssVar('text') }}>What&apos;s New</div>
              <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
                {kernelVersion} · updated {formatRelative(now - buildMs)}
              </div>
            </div>
            <button
              type="button"
              aria-label="Close changelog"
              onClick={() => setOpen(false)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 24,
                height: 24,
                borderRadius: 6,
                border: 'none',
                background: 'transparent',
                color: cssVar('text-muted'),
                cursor: 'pointer',
              }}
            >
              <X size={14} />
            </button>
          </div>

          <div
            className="gcad-scroll"
            style={{
              overflowY: 'auto',
              padding: '8px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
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
                    background: cssVar('section-bg'),
                    border: `1px solid ${cssVar('border')}`,
                    textDecoration: 'none',
                    color: cssVar('text'),
                  }}
                >
                  <div style={{ fontSize: 12, lineHeight: 1.35, color: cssVar('text') }}>{entry.message}</div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      fontSize: 10.5,
                      color: cssVar('text-muted'),
                    }}
                  >
                    <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{entry.sha}</span>
                    <span>{formatCommitDate(entry.date, now)}</span>
                  </div>
                </a>
              ))
            ) : (
              <div style={{ fontSize: 12, color: cssVar('text-muted'), padding: '8px 4px', lineHeight: 1.45 }}>
                View the latest updates and commit history on GitHub.
              </div>
            )}
          </div>

          <div
            style={{
              padding: '8px 12px',
              borderTop: `1px solid ${cssVar('border')}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flex: 'none',
              background: cssVar('section-bg'),
            }}
          >
            <a
              href="https://github.com/jessegyger/kerno/commits/main"
              target="_blank"
              rel="noreferrer"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                fontWeight: 600,
                color: cssVar('accent'),
                textDecoration: 'none',
              }}
            >
              <span>Full changelog on GitHub</span>
              <ExternalLink size={12} />
            </a>
          </div>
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
          fontFamily: 'inherit',
        }}
      >
        {kernelVersion} · {formatRelative(now - buildMs)}
      </button>
    </div>
  );
};
