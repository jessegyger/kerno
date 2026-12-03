import { useEffect, type CSSProperties } from 'react';
import { CheckCircle2, Download, Power, RefreshCw, RotateCw } from 'lucide-react';
import { KERNEL_VERSION } from './BuildStamp';
import { cssVar } from './theme';
import { AUTO_CHECK_INTERVAL_OPTIONS, useUpdateStore } from './updateStore';

function formatTimestamp(ms: number | null): string {
  if (!ms) return 'Never';
  try {
    return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return 'Just now';
  }
}

export function AboutSettingsPanel() {
  const localAvailable = useUpdateStore((s) => s.localAvailable);
  const statusLoaded = useUpdateStore((s) => s.statusLoaded);
  const canUpdate = useUpdateStore((s) => s.canUpdate);
  const version = useUpdateStore((s) => s.version);
  const branch = useUpdateStore((s) => s.branch);
  const currentCommit = useUpdateStore((s) => s.currentCommit);
  const dirty = useUpdateStore((s) => s.dirty);
  const autoCheckUpdates = useUpdateStore((s) => s.autoCheckUpdates);
  const setAutoCheckUpdates = useUpdateStore((s) => s.setAutoCheckUpdates);
  const autoCheckIntervalMinutes = useUpdateStore((s) => s.autoCheckIntervalMinutes);
  const setAutoCheckIntervalMinutes = useUpdateStore((s) => s.setAutoCheckIntervalMinutes);

  const checking = useUpdateStore((s) => s.checking);
  const applying = useUpdateStore((s) => s.applying);
  const restarting = useUpdateStore((s) => s.restarting);
  const stopping = useUpdateStore((s) => s.stopping);
  const stopped = useUpdateStore((s) => s.stopped);

  const updateAvailable = useUpdateStore((s) => s.updateAvailable);
  const behindCount = useUpdateStore((s) => s.behindCount);
  const remoteCommit = useUpdateStore((s) => s.remoteCommit);
  const remoteSummary = useUpdateStore((s) => s.remoteSummary);
  const needsRestart = useUpdateStore((s) => s.needsRestart);
  const depsInstalled = useUpdateStore((s) => s.depsInstalled);
  const lastCheckedAt = useUpdateStore((s) => s.lastCheckedAt);
  const error = useUpdateStore((s) => s.error);

  const fetchStatus = useUpdateStore((s) => s.fetchStatus);
  const checkForUpdates = useUpdateStore((s) => s.checkForUpdates);
  const applyUpdate = useUpdateStore((s) => s.applyUpdate);
  const restartApp = useUpdateStore((s) => s.restartApp);
  const stopServer = useUpdateStore((s) => s.stopServer);

  useEffect(() => {
    if (!statusLoaded) {
      void fetchStatus();
    }
  }, [statusLoaded, fetchStatus]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 680 }}>
      {/* About Kerno */}
      <div style={cardStyle}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, minWidth: 0 }}>
            <img
              src="/favicon.svg"
              alt="Kerno K logo"
              width={76}
              height={76}
              style={{
                display: 'block',
                width: 76,
                height: 76,
                flexShrink: 0,
                borderRadius: 14,
              }}
            />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
              <img
                src="/brand/kerno-wordmark.svg?v=1"
                alt="Kerno"
                width={172}
                height={54}
                style={{ display: 'block', maxWidth: '100%', height: 'auto' }}
              />
              <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
                Version {version} · {KERNEL_VERSION}
              </div>
            </div>
          </div>
          {localAvailable && currentCommit ? (
            <div
              style={{
                padding: '4px 9px',
                borderRadius: 999,
                fontSize: 11,
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                background: cssVar('bg-elevated'),
                border: `1px solid ${cssVar('border')}`,
                color: cssVar('text-muted'),
                alignSelf: 'flex-start',
              }}
            >
              {branch || 'main'}@{currentCommit}
            </div>
          ) : null}
        </div>
        <div style={{ fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.5 }}>
          Open-source, browser-first parametric 3D CAD powered by the Kernos WebAssembly kernel. Native format:{' '}
          <code>.krno</code> (also opens <code>.gcad</code>).
        </div>
      </div>

      {/* Software Updates */}
      <div style={cardStyle}>
        <div style={{ fontSize: 13.5, fontWeight: 700, color: cssVar('text') }}>Software Updates</div>

        {!statusLoaded ? (
          <div style={{ fontSize: 12, color: cssVar('text-muted') }}>Checking local server status…</div>
        ) : !localAvailable ? (
          <div style={{ fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.5 }}>
            You are running the hosted web build — updates are deployed automatically. Reload your browser tab to
            pick up the latest release.
          </div>
        ) : (
          <>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                fontSize: 12.5,
                color: cssVar('text'),
              }}
            >
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 9,
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  checked={autoCheckUpdates}
                  onChange={(e) => setAutoCheckUpdates(e.target.checked)}
                  style={{ width: 15, height: 15, accentColor: cssVar('accent'), cursor: 'pointer' }}
                />
                <span>Automatically check for updates every</span>
              </label>
              <select
                aria-label="Automatic update check interval"
                value={autoCheckIntervalMinutes}
                disabled={!autoCheckUpdates}
                onChange={(e) => setAutoCheckIntervalMinutes(Number(e.target.value))}
                style={{
                  height: 28,
                  padding: '0 8px',
                  borderRadius: 6,
                  border: `1px solid ${cssVar('border-strong')}`,
                  background: cssVar('input-bg'),
                  color: cssVar('text'),
                  fontSize: 12,
                  cursor: autoCheckUpdates ? 'pointer' : 'not-allowed',
                  opacity: autoCheckUpdates ? 1 : 0.55,
                }}
              >
                {AUTO_CHECK_INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.minutes} value={opt.minutes}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                disabled={checking || applying || restarting || !canUpdate}
                onClick={() => void checkForUpdates()}
                style={secondaryBtnStyle}
              >
                <RefreshCw size={13} />
                <span>{checking ? 'Checking…' : 'Check for Updates'}</span>
              </button>

              {updateAvailable && !needsRestart ? (
                <button
                  type="button"
                  disabled={applying || restarting}
                  onClick={() => void applyUpdate()}
                  style={primaryBtnStyle}
                >
                  <Download size={13} />
                  <span>
                    {applying
                      ? 'Updating…'
                      : `Update Now (${behindCount} new ${behindCount === 1 ? 'commit' : 'commits'})`}
                  </span>
                </button>
              ) : null}

              {lastCheckedAt ? (
                <span style={{ fontSize: 11.5, color: cssVar('text-muted') }}>
                  Last checked: {formatTimestamp(lastCheckedAt)}
                </span>
              ) : null}
            </div>

            {dirty ? (
              <div style={warnBoxStyle}>
                Local uncommitted changes detected in this repository. Commit or stash them before applying an
                update.
              </div>
            ) : null}

            {error ? <div style={errorBoxStyle}>{error}</div> : null}

            {needsRestart ? (
              <div style={restartBoxStyle}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: cssVar('text') }}>
                    Update installed ({currentCommit}){depsInstalled ? ' + dependencies updated' : ''}
                  </div>
                  <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
                    Restart Kerno now to load the latest changes?
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  <button
                    type="button"
                    disabled={restarting}
                    onClick={() => void restartApp()}
                    style={primaryBtnStyle}
                  >
                    <RotateCw size={13} />
                    <span>{restarting ? 'Restarting…' : 'Restart Now'}</span>
                  </button>
                </div>
              </div>
            ) : updateAvailable ? (
              <div style={infoBoxStyle}>
                <div style={{ fontWeight: 600, color: cssVar('text') }}>
                  Update available: {behindCount} new {behindCount === 1 ? 'commit' : 'commits'} ({remoteCommit})
                </div>
                {remoteSummary ? (
                  <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 2 }}>
                    Latest: “{remoteSummary}”
                  </div>
                ) : null}
              </div>
            ) : lastCheckedAt && !checking && !error ? (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12,
                  color: cssVar('text-muted'),
                }}
              >
                <CheckCircle2 size={14} style={{ color: '#22c55e' }} />
                <span>Kerno is up to date.</span>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Local Launcher & Server Control */}
      {localAvailable ? (
        <div style={cardStyle}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: cssVar('text') }}>Local App Launchers</div>
          <div style={{ fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.55 }}>
            Double-click <strong>Start Kerno.command</strong> (macOS) or <strong>Start Kerno.bat</strong> (Windows)
            in your Kerno folder to launch the app, and <strong>Stop Kerno</strong> to shut it down.{' '}
            <strong>Install Kerno</strong> and <strong>Uninstall Kerno</strong> scripts are included in the same
            folder.
          </div>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              disabled={restarting || stopping || stopped}
              onClick={() => void restartApp()}
              style={secondaryBtnStyle}
            >
              <RotateCw size={13} />
              <span>{restarting ? 'Restarting…' : 'Restart Local Server'}</span>
            </button>
            <button
              type="button"
              disabled={stopping || stopped || restarting}
              onClick={() => void stopServer()}
              style={dangerBtnStyle}
            >
              <Power size={13} />
              <span>{stopped ? 'Server Stopped' : stopping ? 'Stopping…' : 'Stop Local Server'}</span>
            </button>
            {stopped ? (
              <span style={{ fontSize: 12, color: cssVar('text-muted') }}>
                Local server stopped. Double-click Start Kerno to launch again.
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

const cardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 14,
  borderRadius: 10,
  background: cssVar('section-bg'),
  border: `1px solid ${cssVar('border')}`,
};

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 32,
  padding: '0 12px',
  borderRadius: 7,
  border: `1px solid ${cssVar('accent-border-strong')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 32,
  padding: '0 12px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('bg-elevated'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};

const dangerBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 32,
  padding: '0 12px',
  borderRadius: 7,
  border: `1px solid ${cssVar('danger-border')}`,
  background: 'transparent',
  color: cssVar('danger'),
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};

const infoBoxStyle: CSSProperties = {
  padding: '9px 11px',
  borderRadius: 8,
  background: cssVar('accent-soft'),
  border: `1px solid ${cssVar('accent-border')}`,
  fontSize: 12,
};

const restartBoxStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  flexWrap: 'wrap',
  padding: '10px 12px',
  borderRadius: 8,
  background: cssVar('accent-soft'),
  border: `1px solid ${cssVar('accent-border-strong')}`,
};

const warnBoxStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 8,
  background: 'rgba(245, 158, 11, 0.12)',
  border: '1px solid rgba(245, 158, 11, 0.35)',
  color: cssVar('text'),
  fontSize: 12,
};

const errorBoxStyle: CSSProperties = {
  padding: '8px 10px',
  borderRadius: 8,
  background: 'rgba(239, 68, 68, 0.12)',
  border: `1px solid ${cssVar('danger-border')}`,
  color: cssVar('danger'),
  fontSize: 12,
};
