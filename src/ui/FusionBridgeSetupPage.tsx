/**
 * Fusion bridge setup, shown inside Kerno Settings and My Fusion Library → Settings.
 * The script and manifest are imported directly from fusion/FusionKernoBridge so
 * 1-Click Install, Download, and Copy can never drift out of sync with the repo.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import bridgeManifest from '../../fusion/FusionKernoBridge/FusionKernoBridge.manifest?raw';
import bridgeScript from '../../fusion/FusionKernoBridge/FusionKernoBridge.py?raw';
import { useT } from '../i18n';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { cssVar } from './theme';

export const BUNDLED_BRIDGE_BUILD =
  bridgeScript.match(/^BRIDGE_BUILD\s*=\s*['"]([^'"]+)['"]/m)?.[1] ?? '';

function downloadTextFile(name: string, text: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const FUSION_BRIDGE_STEPS = [
  'Install the add-in: use "Install in Fusion 360" above (local Kerno), or download/copy FusionKernoBridge.py and FusionKernoBridge.manifest into %APPDATA%\\Autodesk\\Autodesk Fusion 360\\API\\AddIns\\FusionKernoBridge (Windows) or ~/Library/Application Support/Autodesk/Autodesk Fusion 360/API/AddIns/FusionKernoBridge (Mac).',
  'If you previously had the older GCAD Bridge (FusionGcadBridge) installed, stop or remove it so both add-ins do not fight over port 8765.',
  'Restart Fusion 360 once so it discovers the new FusionKernoBridge folder.',
  'In Fusion 360, open Utilities → Add-Ins → Scripts and Add-Ins → Add-Ins tab, select Kerno Bridge, click Run, and tick Run on Startup.',
  'In Kerno, open My Fusion Library → Import from Fusion and click Connect. That is when mycad.space may ask the browser for local device access; cold page loads never probe the Bridge.',
  'Future updates require no Fusion restart: click "Update in Fusion 360" (or overwrite FusionKernoBridge.py) and the built-in watcher reloads automatically in ~2 seconds.',
] as const;

const FUSION_BRIDGE_STEP_KEYS = [
  'paf.fusionBridge.step1',
  'paf.fusionBridge.step2',
  'paf.fusionBridge.step3',
  'paf.fusionBridge.step4',
  'paf.fusionBridge.step5',
  'paf.fusionBridge.step6',
] as const;

const FILES: { name: string; whereKey: 'paf.fusionBridge.filePyDesc' | 'paf.fusionBridge.fileManifestDesc'; text: string }[] = [
  {
    name: 'FusionKernoBridge.py',
    whereKey: 'paf.fusionBridge.filePyDesc',
    text: bridgeScript,
  },
  {
    name: 'FusionKernoBridge.manifest',
    whereKey: 'paf.fusionBridge.fileManifestDesc',
    text: bridgeManifest,
  },
];

interface AddInStatus {
  available: boolean;
  supported: boolean;
  installed: boolean;
  upToDate: boolean;
  legacyInstalled: boolean;
  targetDir: string;
}

export function FusionBridgeSetupSection({
  collapsibleInstructions = false,
}: {
  collapsibleInstructions?: boolean;
} = {}) {
  const t = useT();
  const connected = useFusionLibraryStore((s) => s.connected);
  const liveBridgeBuild = useFusionLibraryStore((s) => s.bridgeBuild);
  const [status, setStatus] = useState<AddInStatus | null>(null);
  const [removeLegacy, setRemoveLegacy] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showInstructions, setShowInstructions] = useState(!collapsibleInstructions);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof fetch !== 'function') return;
    let cancelled = false;
    void fetch('/__kerno_fusion_lib/addin-status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && data.ok && data.available) {
          setStatus(data as AddInStatus);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleInstall = async () => {
    setInstalling(true);
    setErrorMsg(null);
    setResultMsg(null);
    try {
      const resp = await fetch('/__kerno_fusion_lib/install-addin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ removeLegacy }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || t('paf.fusionBridge.installFailed'));
      }
      setStatus(data as AddInStatus);
      setResultMsg(data.message || t('paf.fusionBridge.installedDefault'));
      window.setTimeout(() => {
        void useFusionLibraryStore.getState().connect();
      }, 2500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div aria-label={t('paf.fusionBridge.title')} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ fontSize: 13.5, fontWeight: 600, color: cssVar('text') }}>{t('paf.fusionBridge.title')}</div>
      <div style={{ fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.45, marginTop: -8 }}>
        {t('paf.fusionBridge.subtitle')}
      </div>

      {/* Hosted / Remote Bridge Version Status (shown on mycad.space where local Vite installer isn't present) */}
      {!status?.supported && (() => {
        const isUpToDate = Boolean(connected && BUNDLED_BRIDGE_BUILD && liveBridgeBuild === BUNDLED_BRIDGE_BUILD);
        const needsUpdate = Boolean(connected && BUNDLED_BRIDGE_BUILD && liveBridgeBuild && liveBridgeBuild !== BUNDLED_BRIDGE_BUILD);
        const borderColor = isUpToDate
          ? '#22c55e'
          : needsUpdate
            ? cssVar('palette-construction')
            : cssVar('border');
        const bgColor = needsUpdate
          ? `color-mix(in srgb, ${cssVar('palette-construction')} 14%, ${cssVar('section-bg')})`
          : isUpToDate
            ? 'rgba(34, 197, 94, 0.08)'
            : cssVar('section-bg');
        return (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              padding: 13,
              borderRadius: 9,
              border: `1px solid ${borderColor}`,
              background: bgColor,
            }}
          >
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 600,
                  color: needsUpdate ? cssVar('palette-construction') : cssVar('text'),
                }}
              >
                {isUpToDate
                  ? t('paf.fusionBridge.upToDateTitle')
                  : needsUpdate
                    ? t('paf.fusionBridge.updateAvailTitle')
                    : connected
                      ? t('paf.fusionBridge.connectedTitle')
                      : t('paf.fusionBridge.notConnectedTitle')}
              </div>
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 2 }}>
                {isUpToDate
                  ? t('paf.fusionBridge.runningBuild', { build: liveBridgeBuild ?? '' })
                  : needsUpdate
                    ? t('paf.fusionBridge.runningBuildLatest', {
                        build: liveBridgeBuild ?? '',
                        latest: BUNDLED_BRIDGE_BUILD,
                      })
                    : connected
                      ? t('paf.fusionBridge.connectedDesc')
                      : t('paf.fusionBridge.notConnectedDesc')}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
              {isUpToDate ? (
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: '#22c55e',
                    padding: '4px 10px',
                    borderRadius: 99,
                    border: '1px solid rgba(34, 197, 94, 0.5)',
                  }}
                >
                  {t('paf.fusionBridge.upToDateBadge')}
                </span>
              ) : needsUpdate ? (
                <button
                  type="button"
                  onClick={() => downloadTextFile('FusionKernoBridge.py', bridgeScript)}
                  style={{
                    ...copyBtnStyle,
                    height: 30,
                    padding: '0 12px',
                    border: `1px solid ${cssVar('palette-construction')}`,
                    background: `color-mix(in srgb, ${cssVar('palette-construction')} 22%, transparent)`,
                    color: cssVar('palette-construction'),
                  }}
                >
                  {t('paf.fusionBridge.downloadUpdatedPy')}
                </button>
              ) : null}
            </div>
          </div>
        );
      })()}

      {/* 1-Click Local Installer (shown when running Kerno locally) */}
      {status?.supported && (() => {
        const needsUpdate = status.installed && !status.upToDate;
        const borderColor = status.upToDate
          ? 'rgba(34, 197, 94, 0.5)'
          : needsUpdate
            ? cssVar('palette-construction')
            : cssVar('accent-border-strong');
        const bgColor = needsUpdate
          ? `color-mix(in srgb, ${cssVar('palette-construction')} 14%, ${cssVar('section-bg')})`
          : status.upToDate
            ? 'rgba(34, 197, 94, 0.1)'
            : cssVar('section-bg');
        return (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              padding: 14,
              borderRadius: 9,
              border: `1px solid ${borderColor}`,
              background: bgColor,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    color: needsUpdate ? cssVar('palette-construction') : cssVar('text'),
                  }}
                >
                  {status.upToDate
                    ? t('paf.fusionBridge.upToDateTitle')
                    : needsUpdate
                      ? t('paf.fusionBridge.updateAvailTitle')
                      : t('paf.fusionBridge.oneClickInstall')}
                </div>
                <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 2, wordBreak: 'break-all' }}>
                  {status.targetDir}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                {status.upToDate ? (
                  <>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: '#22c55e',
                        background: 'rgba(34, 197, 94, 0.12)',
                        padding: '4px 10px',
                        borderRadius: 99,
                        border: '1px solid rgba(34, 197, 94, 0.5)',
                      }}
                    >
                      {t('paf.fusionBridge.upToDateBadge')}
                    </span>
                    <button
                      type="button"
                      disabled={installing}
                      onClick={() => void handleInstall()}
                      style={{ ...secondaryBtnStyle, fontSize: 11.5, opacity: installing ? 0.6 : 0.8 }}
                      title={t('paf.fusionBridge.reinstallTitle')}
                    >
                      {installing ? t('paf.fusionBridge.updating') : t('paf.fusionBridge.reinstall')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={installing}
                    onClick={() => void handleInstall()}
                    style={{
                      ...copyBtnStyle,
                      height: 32,
                      padding: '0 14px',
                      opacity: installing ? 0.6 : 1,
                      ...(needsUpdate
                        ? {
                            border: `1px solid ${cssVar('palette-construction')}`,
                            background: `color-mix(in srgb, ${cssVar('palette-construction')} 22%, transparent)`,
                            color: cssVar('palette-construction'),
                          }
                        : {}),
                    }}
                  >
                    {installing
                      ? t('paf.fusionBridge.updating')
                      : needsUpdate
                        ? t('paf.fusionBridge.updateInFusion')
                        : t('paf.fusionBridge.installInFusion')}
                  </button>
                )}
              </div>
            </div>

            {status.legacyInstalled && (
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12,
                  color: cssVar('palette-construction'),
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={removeLegacy}
                  onChange={(e) => setRemoveLegacy(e.target.checked)}
                />
                <span>
                  {t('paf.fusionBridge.legacyBefore')}
                  <strong>FusionGcadBridge</strong>
                  {t('paf.fusionBridge.legacyAfter')}
                </span>
              </label>
            )}

            {resultMsg && (
              <div style={{ fontSize: 12, color: '#22c55e', lineHeight: 1.45 }}>
                {resultMsg}
              </div>
            )}
            {errorMsg && (
              <div style={{ fontSize: 12, color: cssVar('danger'), lineHeight: 1.45 }}>
                {errorMsg}
              </div>
            )}
          </div>
        );
      })()}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ fontSize: 12.5, fontWeight: 600, color: cssVar('text') }}>
          {t('paf.fusionBridge.manualHeading')}
        </div>
        {collapsibleInstructions && (
          <button
            type="button"
            onClick={() => setShowInstructions((v) => !v)}
            style={secondaryBtnStyle}
          >
            {showInstructions ? t('paf.fusionBridge.hideInstructions') : t('paf.fusionBridge.showInstructions')}
          </button>
        )}
      </div>

      {showInstructions && (
        <>
          <ol style={stepsStyle}>
            {FUSION_BRIDGE_STEP_KEYS.map((stepKey) => (
              <li key={stepKey} style={{ margin: '0 0 8px', lineHeight: 1.45 }}>
                {t(stepKey)}
              </li>
            ))}
          </ol>

          {FILES.map((file) => (
            <FileBlock key={file.name} name={file.name} where={t(file.whereKey)} text={file.text} />
          ))}
        </>
      )}
    </div>
  );
}

function FileBlock({ name, where, text }: { name: string; where: string; text: string }) {
  const t = useT();
  const [note, setNote] = useState<'idle' | 'copied' | 'selected'>('idle');
  const areaRef = useRef<HTMLTextAreaElement>(null);

  const handleDownload = () => {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section style={blockStyle}>
      <div style={blockHeadStyle}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>{name}</div>
          <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2, lineHeight: 1.4 }}>{where}</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
          <button
            type="button"
            aria-label={t('paf.fusionBridge.downloadFileAria', { name })}
            onClick={handleDownload}
            style={secondaryBtnStyle}
          >
            {t('paf.fusionBridge.download')}
          </button>
          <button
            type="button"
            aria-label={t('paf.fusionBridge.copyFileAria', { name })}
            onClick={() => {
              void copyText(text, areaRef.current).then((result) => {
                setNote(result);
                window.setTimeout(() => setNote('idle'), 1600);
              });
            }}
            style={copyBtnStyle}
          >
            {note === 'copied'
              ? t('common.copied')
              : note === 'selected'
                ? t('paf.fusionBridge.selected')
                : t('common.copy')}
          </button>
        </div>
      </div>
      <textarea ref={areaRef} readOnly value={text} aria-label={name} spellCheck={false} style={scriptStyle} />
    </section>
  );
}

async function copyText(text: string, area: HTMLTextAreaElement | null): Promise<'copied' | 'selected'> {
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    if (area) {
      area.focus();
      area.select();
    }
    return 'selected';
  }
}

const stepsStyle: CSSProperties = {
  margin: 0,
  paddingLeft: 20,
  fontSize: 12.5,
  color: cssVar('text'),
};

const blockStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
};

const blockHeadStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: 12,
};

const copyBtnStyle: CSSProperties = {
  height: 28,
  padding: '0 12px',
  borderRadius: 7,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  flex: 'none',
};

const secondaryBtnStyle: CSSProperties = {
  height: 28,
  padding: '0 11px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  flex: 'none',
};

const scriptStyle: CSSProperties = {
  width: '100%',
  height: 200,
  resize: 'vertical',
  boxSizing: 'border-box',
  margin: 0,
  padding: 12,
  borderRadius: 8,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 11.5,
  lineHeight: 1.45,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  whiteSpace: 'pre',
  overflow: 'auto',
};
