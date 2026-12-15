import React, { useEffect, useState } from 'react';
import { ExternalLink, History } from 'lucide-react';
import { cssVar } from './theme';
import { STAMP_BOTTOM } from './chromeLayout';
import { ToolHudShell } from './ToolHudShell';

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

      <button
        type="button"
        title="Click to view recent changes"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          position: 'absolute',
          right: 12,
          bottom: STAMP_BOTTOM,
          zIndex: 10,
          pointerEvents: 'auto',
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
    </>
  );
};
