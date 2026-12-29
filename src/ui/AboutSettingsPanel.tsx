import { useEffect, useState, type CSSProperties } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Download, Power, RefreshCw, RotateCw } from 'lucide-react';
import { KERNEL_VERSION } from './BuildStamp';
import { useT } from '../i18n';
import { cssVar } from './theme';
import { AUTO_CHECK_INTERVAL_OPTIONS, useUpdateStore } from './updateStore';

const THIRD_PARTY_CREDITS: ReadonlyArray<{
  name: string;
  license: string;
  url: string;
  note: string;
}> = [
  {
    name: 'NVIDIA USD BRep / SMLib',
    license: 'Apache-2.0',
    url: 'https://github.com/NVIDIA-Omniverse/usd-brep',
    note: 'NURBS B-Rep solid modeling kernel (Copyright NVIDIA Corporation & Affiliates)',
  },
  {
    name: 'Kernos / smlibwasm',
    license: 'MIT + Apache-2.0 + OFL-1.1',
    url: 'https://github.com/jessegyger/kernos',
    note: 'WebAssembly kernel build & Forge (fork of AWV Informatik AG smlibpy; includes Lato OFL-1.1 & Brotli MIT)',
  },
  {
    name: 'PlaneGCS (@salusoft89/planegcs)',
    license: 'LGPL-2.1-or-later',
    url: 'https://github.com/Salusoft89/planegcs',
    note: 'FreeCAD 2D geometric constraint solver loaded unmodified as a separate replaceable WASM module',
  },
  {
    name: 'Rapier3D (@dimforge/rapier3d-compat)',
    license: 'Apache-2.0',
    url: 'https://github.com/dimforge/rapier',
    note: 'Interactive rigid-body physics & fit-test simulation',
  },
  {
    name: 'Manifold (manifold-3d)',
    license: 'Apache-2.0',
    url: 'https://github.com/elalish/manifold',
    note: 'Watertight mesh booleans & 3D print mesh operations',
  },
  {
    name: 'Three.js & three-mesh-bvh',
    license: 'MIT',
    url: 'https://github.com/mrdoob/three.js',
    note: '3D WebGL viewport & BVH raycast picking',
  },
  {
    name: 'clipper-lib',
    license: 'BSL-1.0',
    url: 'https://github.com/junmer/clipper-lib',
    note: '2D polygon offsetting & clipping',
  },
  {
    name: 'opentype.js',
    license: 'MIT',
    url: 'https://github.com/opentypejs/opentype.js',
    note: 'Font glyph outline parsing for 2D & 3D text',
  },
  {
    name: 'Comlink, React, Zustand, Immer, Zod, Lucide',
    license: 'Apache-2.0 / MIT / ISC',
    url: 'https://github.com/jessegyger/kerno/blob/main/THIRD_PARTY_NOTICES.md',
    note: 'Worker RPC, UI framework, state, validation, and icons',
  },
];

function formatTimestamp(ms: number | null): string {
  if (!ms) return 'Never';
  try {
    return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return 'Just now';
  }
}

export function AboutSettingsPanel() {
  const t = useT();
  const [licensesOpen, setLicensesOpen] = useState(false);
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <img
              src="/brand/kerno-wordmark.svg?v=1"
              alt="Kerno"
              width={172}
              height={54}
              style={{ display: 'block', maxWidth: '100%', height: 'auto' }}
            />
            <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
              {t('settings.about.version', { version, kernel: KERNEL_VERSION })}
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
          {t('settings.about.tagline')}
        </div>
      </div>

      {/* Software Updates */}
      <div style={cardStyle}>
        <div style={{ fontSize: 13.5, fontWeight: 700, color: cssVar('text') }}>{t('settings.about.updatesTitle')}</div>

        {!statusLoaded ? (
          <div style={{ fontSize: 12, color: cssVar('text-muted') }}>{t('settings.about.checkingStatus')}</div>
        ) : !localAvailable ? (
          <div style={{ fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.5 }}>
            {t('settings.about.hostedUpdates')}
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
                <span>{t('settings.about.autoCheck')}</span>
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
                <span>{checking ? t('settings.about.checking') : t('settings.about.checkUpdates')}</span>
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
                      ? t('settings.about.updating')
                      : t('settings.about.updateNow', { count: behindCount })}
                  </span>
                </button>
              ) : null}

              {lastCheckedAt ? (
                <span style={{ fontSize: 11.5, color: cssVar('text-muted') }}>
                  {t('settings.about.lastChecked', { time: formatTimestamp(lastCheckedAt) })}
                </span>
              ) : null}
            </div>

            {dirty ? (
              <div style={warnBoxStyle}>
                {t('settings.about.dirtyWarn')}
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
                    {t('settings.about.restartPrompt')}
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
                    <span>{restarting ? t('settings.net.restarting') : t('settings.about.restartNow')}</span>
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
                <span>{t('settings.about.upToDate')}</span>
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Local Launcher & Server Control */}
      {localAvailable ? (
        <div style={cardStyle}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: cssVar('text') }}>{t('settings.about.launchersTitle')}</div>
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
              <span>{restarting ? t('settings.net.restarting') : t('settings.about.restartLocal')}</span>
            </button>
            <button
              type="button"
              disabled={stopping || stopped || restarting}
              onClick={() => void stopServer()}
              style={dangerBtnStyle}
            >
              <Power size={13} />
              <span>
                {stopped
                  ? t('settings.about.serverStopped')
                  : stopping
                    ? t('settings.about.stopping')
                    : t('settings.about.stopLocal')}
              </span>
            </button>
            {stopped ? (
              <span style={{ fontSize: 12, color: cssVar('text-muted') }}>
                Local server stopped. Double-click Start Kerno to launch again.
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Open-Source Licenses & Notices */}
      <div style={cardStyle}>
        <button
          type="button"
          onClick={() => setLicensesOpen((open) => !open)}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: 0,
            border: 'none',
            background: 'transparent',
            color: cssVar('text'),
            fontSize: 13.5,
            fontWeight: 700,
            cursor: 'pointer',
            textAlign: 'left',
          }}
        >
          <span>{t('settings.about.licensesTitle')}</span>
          {licensesOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        <div style={{ fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.55 }}>
          Kerno CAD is licensed under the{' '}
          <a
            href="https://github.com/jessegyger/kerno/blob/main/LICENSE"
            target="_blank"
            rel="noreferrer"
            style={linkStyle}
          >
            Apache License 2.0
          </a>{' '}
          (Copyright 2026 Jesse Gyger). Source code:{' '}
          <a href="https://github.com/jessegyger/kerno" target="_blank" rel="noreferrer" style={linkStyle}>
            github.com/jessegyger/kerno
          </a>
          .
        </div>
        {licensesOpen ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 2 }}>
            {THIRD_PARTY_CREDITS.map((item) => (
              <div
                key={item.name}
                style={{
                  padding: '8px 10px',
                  borderRadius: 7,
                  background: cssVar('bg-elevated'),
                  border: `1px solid ${cssVar('border')}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <a href={item.url} target="_blank" rel="noreferrer" style={{ ...linkStyle, fontWeight: 600 }}>
                    {item.name}
                  </a>
                  <span
                    style={{
                      fontSize: 11,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      color: cssVar('text-muted'),
                    }}
                  >
                    {item.license}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45 }}>{item.note}</div>
              </div>
            ))}
            <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.5 }}>
              Full notices, LGPL-2.1 compliance details, and replacement instructions for PlaneGCS are in{' '}
              <a
                href="https://github.com/jessegyger/kerno/blob/main/THIRD_PARTY_NOTICES.md"
                target="_blank"
                rel="noreferrer"
                style={linkStyle}
              >
                THIRD_PARTY_NOTICES.md
              </a>{' '}
              and{' '}
              <a
                href="https://github.com/jessegyger/kerno/blob/main/NOTICE"
                target="_blank"
                rel="noreferrer"
                style={linkStyle}
              >
                NOTICE
              </a>
              .
            </div>
          </div>
        ) : null}
      </div>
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

const linkStyle: CSSProperties = {
  color: cssVar('accent'),
  textDecoration: 'none',
};
