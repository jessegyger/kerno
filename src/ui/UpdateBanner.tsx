import { useEffect, useState } from 'react';
import { Download, RotateCw, X } from 'lucide-react';
import { STAMP_BOTTOM } from './chromeLayout';
import { cssVar } from './theme';
import { useUpdateStore } from './updateStore';

const INITIAL_CHECK_DELAY_MS = 4_000;

export function UpdateBanner() {
  const autoCheckUpdates = useUpdateStore((s) => s.autoCheckUpdates);
  const autoCheckIntervalMinutes = useUpdateStore((s) => s.autoCheckIntervalMinutes);
  const localAvailable = useUpdateStore((s) => s.localAvailable);
  const canUpdate = useUpdateStore((s) => s.canUpdate);
  const updateAvailable = useUpdateStore((s) => s.updateAvailable);
  const behindCount = useUpdateStore((s) => s.behindCount);
  const remoteCommit = useUpdateStore((s) => s.remoteCommit);
  const remoteSummary = useUpdateStore((s) => s.remoteSummary);
  const applying = useUpdateStore((s) => s.applying);
  const restarting = useUpdateStore((s) => s.restarting);
  const needsRestart = useUpdateStore((s) => s.needsRestart);
  const error = useUpdateStore((s) => s.error);
  const dismissedCommit = useUpdateStore((s) => s.dismissedCommit);

  const fetchStatus = useUpdateStore((s) => s.fetchStatus);
  const checkForUpdates = useUpdateStore((s) => s.checkForUpdates);
  const applyUpdate = useUpdateStore((s) => s.applyUpdate);
  const restartApp = useUpdateStore((s) => s.restartApp);
  const dismissBanner = useUpdateStore((s) => s.dismissBanner);

  const [restartDeferred, setRestartDeferred] = useState(false);

  // Probe whether we're running on a local Vite server
  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  // Automatic background update check on startup + configured interval when enabled
  useEffect(() => {
    if (!localAvailable || !canUpdate || !autoCheckUpdates) return;
    const intervalMs = Math.max(1, autoCheckIntervalMinutes) * 60 * 1000;
    const initialTimer = window.setTimeout(() => {
      void checkForUpdates();
    }, INITIAL_CHECK_DELAY_MS);
    const interval = window.setInterval(() => {
      void checkForUpdates();
    }, intervalMs);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [localAvailable, canUpdate, autoCheckUpdates, autoCheckIntervalMinutes, checkForUpdates]);

  // Re-show restart prompt whenever a fresh update finishes installing
  useEffect(() => {
    if (needsRestart) setRestartDeferred(false);
  }, [needsRestart]);

  if (!localAvailable) return null;

  const showRestartPrompt = needsRestart && !restartDeferred;
  const showUpdatePill =
    !showRestartPrompt &&
    updateAvailable &&
    dismissedCommit !== (remoteCommit || '__dismissed__');

  if (!showRestartPrompt && !showUpdatePill) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        left: 12,
        bottom: STAMP_BOTTOM,
        marginBottom: 22,
        zIndex: 92,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        maxWidth: 'calc(100vw - 24px)',
        padding: '6px 8px 6px 10px',
        borderRadius: 10,
        background: cssVar('chrome'),
        border: `1px solid ${cssVar('accent-border-strong')}`,
        boxShadow: cssVar('shadow'),
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: 12,
        color: cssVar('text'),
      }}
    >
      {showRestartPrompt ? (
        <>
          <RotateCw size={14} style={{ color: cssVar('accent'), flexShrink: 0 }} />
          <span style={{ fontWeight: 600 }}>
            {restarting ? 'Restarting Kerno…' : 'Update installed — restart Kerno?'}
          </span>
          <button
            type="button"
            disabled={restarting}
            onClick={() => void restartApp()}
            style={{
              height: 26,
              padding: '0 10px',
              borderRadius: 6,
              border: `1px solid ${cssVar('accent-border-strong')}`,
              background: cssVar('accent-soft'),
              color: cssVar('accent'),
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {restarting ? 'Restarting…' : 'Restart Now'}
          </button>
          <button
            type="button"
            disabled={restarting}
            onClick={() => setRestartDeferred(true)}
            style={{
              height: 26,
              padding: '0 8px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border')}`,
              background: 'transparent',
              color: cssVar('text-muted'),
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            Later
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            disabled={applying}
            title={remoteSummary ? `Latest: ${remoteSummary}` : 'Click to download and install update'}
            onClick={() => void applyUpdate()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 26,
              padding: '0 10px',
              borderRadius: 6,
              border: `1px solid ${cssVar('accent-border-strong')}`,
              background: cssVar('accent-soft'),
              color: cssVar('accent'),
              fontSize: 12,
              fontWeight: 700,
              cursor: applying ? 'wait' : 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            <Download size={13} />
            <span>
              {applying
                ? 'Updating…'
                : `Update Available${behindCount > 0 ? ` (${behindCount})` : ''}`}
            </span>
          </button>
          {error ? (
            <span style={{ fontSize: 11, color: cssVar('danger'), maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {error}
            </span>
          ) : null}
          <button
            type="button"
            aria-label="Dismiss update notification"
            onClick={dismissBanner}
            style={{
              width: 22,
              height: 22,
              padding: 0,
              border: 'none',
              borderRadius: 5,
              background: 'transparent',
              color: cssVar('text-muted'),
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={13} />
          </button>
        </>
      )}
    </div>
  );
}
