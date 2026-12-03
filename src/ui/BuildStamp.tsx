import React, { useEffect, useState } from 'react';
import { cssVar } from './theme';
import { STAMP_BOTTOM } from './chromeLayout';

declare const __BUILD_TIME__: number | undefined;
declare const __KERNEL_VERSION__: string | undefined;

const INITIAL_BUILD_MS = typeof __BUILD_TIME__ === 'number' ? __BUILD_TIME__ : Date.now();
export const KERNEL_VERSION = typeof __KERNEL_VERSION__ === 'string' && __KERNEL_VERSION__.length > 0
  ? __KERNEL_VERSION__.replace(/\.(tgz|tar\.gz)$/i, '')
  : 'Kernos';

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

export const BuildStamp: React.FC = () => {
  const [buildMs, setBuildMs] = useState(INITIAL_BUILD_MS);
  const [kernelVersion, setKernelVersion] = useState(KERNEL_VERSION);
  const [now, setNow] = useState(() => Date.now());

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
    <div
      style={{
        position: 'absolute',
        right: 12,
        bottom: STAMP_BOTTOM,
        zIndex: 10,
        pointerEvents: 'none',
        userSelect: 'none',
        fontSize: 11,
        lineHeight: 1.2,
        color: cssVar('text-muted'),
        opacity: 0.85,
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      {kernelVersion} · {formatRelative(now - buildMs)}
    </div>
  );
};
