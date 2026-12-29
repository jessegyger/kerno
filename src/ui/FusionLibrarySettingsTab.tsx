import React, { useEffect, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  Cloud,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Loader2,
  Plug,
  Trash2,
  X,
} from 'lucide-react';
import { useT } from '../i18n';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { isDirectoryLinkSupported, isLocalDiskLibraryAvailable } from '../fusion/fusionLibraryStorage';
import { FusionBridgeSetupSection } from './FusionBridgeSetupPage';
import { cssVar } from './theme';

interface Props {
  onPickLocalFolder: () => void;
  onBatchThumbnails: () => void;
  thumbBatchProgress: { done: number; total: number } | null;
  cloudAvailable: boolean;
  onOpenCloudPanel: () => void;
}

export const FusionLibrarySettingsTab: React.FC<Props> = ({
  onPickLocalFolder,
  onBatchThumbnails,
  thumbBatchProgress,
  cloudAvailable,
  onOpenCloudPanel,
}) => {
  const t = useT();
  const {
    bridgeUrl,
    token,
    connected,
    connecting,
    bridgeBuild,
    library,
    cloudDesigns,
    linkedFolderActive,
    linkedFolderName,
    statusMessage,
    errorMessage,
    setBridgeUrl,
    setToken,
    connect,
    changeBridgeLibraryDir,
    openLibraryFolder,
    exportAllDesignsToFolder,
    clearBrowserLibraryCache,
    wipeCloudLibrary,
  } = useFusionLibraryStore();

  const [manualDir, setManualDir] = useState(library.libraryDir ?? '');
  const [localDiskAvailable, setLocalDiskAvailable] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [confirmWipeOpen, setConfirmWipeOpen] = useState(false);
  const [wipingCloud, setWipingCloud] = useState(false);
  const [wipeDoneMsg, setWipeDoneMsg] = useState<string | null>(null);
  const canLinkFolder = isDirectoryLinkSupported();
  const designCount = Object.keys(library.designs).length;
  const cloudDesignCount = Object.keys(cloudDesigns).length;

  useEffect(() => {
    setManualDir(library.libraryDir ?? '');
  }, [library.libraryDir]);

  useEffect(() => {
    void isLocalDiskLibraryAvailable().then((ok) => setLocalDiskAvailable(ok));
  }, []);

  const dirEdited = manualDir.trim() !== '' && manualDir.trim() !== (library.libraryDir ?? '').trim();

  return (
    <div className="gcad-scroll" style={{ flex: 1, overflowY: 'auto', padding: 20 }}>
      <div style={{ maxWidth: 820, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {(statusMessage || errorMessage) && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: 8,
              border: `1px solid ${errorMessage ? cssVar('danger-border') : cssVar('border')}`,
              background: errorMessage ? cssVar('danger-bg') : cssVar('section-bg'),
              color: errorMessage ? cssVar('danger') : cssVar('text'),
              fontSize: 12.5,
            }}
          >
            {errorMessage || statusMessage}
          </div>
        )}

        {/* 1. Local Library Folder */}
        <section style={cardStyle}>
          <div style={cardHeaderStyle}>
            <HardDrive size={16} style={{ color: cssVar('accent') }} />
            <div>
              <div style={cardTitleStyle}>{t('paf.fusionSettings.localFolderTitle')}</div>
              <div style={cardSubStyle}>
                {t('paf.fusionSettings.localFolderSub')}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              value={manualDir}
              onChange={(e) => setManualDir(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && dirEdited) {
                  void changeBridgeLibraryDir(manualDir.trim());
                }
              }}
              placeholder="~/kerno-fusion-library"
              style={{ ...inputStyle, flex: '1 1 320px' }}
            />
            {dirEdited && (
              <button
                type="button"
                onClick={() => void changeBridgeLibraryDir(manualDir.trim())}
                style={primaryBtnStyle}
              >
                {t('paf.fusionSettings.savePath')}
              </button>
            )}
            <button
              type="button"
              disabled={pickingFolder}
              onClick={() => {
                if (pickingFolder) return;
                if (localDiskAvailable || connected) {
                  setPickingFolder(true);
                  void changeBridgeLibraryDir().finally(() => setPickingFolder(false));
                } else if (canLinkFolder) {
                  onPickLocalFolder();
                }
              }}
              style={{ ...primaryBtnStyle, opacity: pickingFolder ? 0.6 : 1 }}
            >
              <FolderOpen size={14} />
              {pickingFolder ? t('paf.fusionSettings.waitingPicker') : t('paf.fusionSettings.chooseFolder')}
            </button>
            <button type="button" onClick={() => void openLibraryFolder()} style={secondaryBtnStyle}>
              <ExternalLink size={14} />
              {t('paf.fusionSettings.openInExplorer')}
            </button>
          </div>

          {!localDiskAvailable && !connected && canLinkFolder && linkedFolderActive && linkedFolderName && (
            <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
              {t('paf.fusionSettings.activeBrowserFolder')}
              <strong style={{ color: cssVar('text') }}>{linkedFolderName}</strong>
            </div>
          )}
        </section>

        {/* 2. Fusion 360 Bridge Connection */}
        <section style={cardStyle}>
          <div style={cardHeaderStyle}>
            <Plug size={16} style={{ color: connected ? '#22c55e' : '#ef4444' }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...cardTitleStyle, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span>{t('paf.fusionSettings.bridgeTitle')}</span>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    fontSize: 11,
                    fontWeight: 600,
                    padding: '2px 8px',
                    borderRadius: 99,
                    color: connected ? '#22c55e' : '#ef4444',
                    background: connected ? 'rgba(34, 197, 94, 0.12)' : 'rgba(239, 68, 68, 0.12)',
                    border: `1px solid ${connected ? 'rgba(34, 197, 94, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: connected ? '#22c55e' : '#ef4444',
                    }}
                  />
                  {connected ? t('paf.fusionSettings.connected') : t('paf.fusionSettings.notConnected')}
                </span>
                {connected && bridgeBuild && (
                  <span style={{ fontSize: 11, fontWeight: 400, color: cssVar('text-muted') }}>
                    {bridgeBuild}
                  </span>
                )}
              </div>
              <div style={cardSubStyle}>
                {t('paf.fusionSettings.bridgeSub')}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              value={bridgeUrl}
              onChange={(e) => setBridgeUrl(e.target.value)}
              placeholder="http://127.0.0.1:8765"
              style={{ ...inputStyle, flex: '1 1 220px' }}
            />
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={t('paf.fusionSettings.tokenPlaceholder')}
              style={{ ...inputStyle, flex: '1 1 200px' }}
            />
            <button
              type="button"
              disabled={connecting}
              onClick={() => void connect()}
              style={primaryBtnStyle}
            >
              <Plug size={14} />
              {connecting
                ? t('paf.fusionSettings.connecting')
                : connected
                  ? t('paf.fusionSettings.reconnect')
                  : t('paf.fusionSettings.connect')}
            </button>
          </div>
        </section>

        {/* 3. Library Maintenance & Cloud */}
        <section style={cardStyle}>
          <div style={cardHeaderStyle}>
            <Download size={16} style={{ color: cssVar('accent') }} />
            <div>
              <div style={cardTitleStyle}>{t('paf.fusionSettings.maintenanceTitle')}</div>
              <div style={cardSubStyle}>
                {t('paf.fusionSettings.maintenanceSub')}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={Boolean(thumbBatchProgress)}
              onClick={onBatchThumbnails}
              style={secondaryBtnStyle}
            >
              <Camera size={14} />
              {thumbBatchProgress
                ? t('paf.fusionSettings.renderingThumbs', {
                    done: thumbBatchProgress.done,
                    total: thumbBatchProgress.total,
                  })
                : t('paf.fusionSettings.renderMissingThumbs')}
            </button>

            <button
              type="button"
              disabled={designCount === 0}
              onClick={() => void exportAllDesignsToFolder()}
              style={secondaryBtnStyle}
            >
              <Download size={14} />
              {t('paf.fusionSettings.exportBackup')}
            </button>

            {cloudAvailable && (
              <>
                <button type="button" onClick={onOpenCloudPanel} style={secondaryBtnStyle}>
                  <Cloud size={14} />
                  {t('paf.fusionSettings.cloudVault')}
                </button>
                <button
                  type="button"
                  disabled={cloudDesignCount === 0 || wipingCloud}
                  onClick={() => {
                    setWipeDoneMsg(null);
                    setConfirmWipeOpen(true);
                  }}
                  style={{
                    ...secondaryBtnStyle,
                    color: cloudDesignCount > 0 && !wipingCloud ? cssVar('danger') : cssVar('text-muted'),
                    opacity: cloudDesignCount === 0 || wipingCloud ? 0.5 : 1,
                    cursor: cloudDesignCount === 0 || wipingCloud ? 'default' : 'pointer',
                  }}
                  title={t('paf.fusionSettings.clearCloudTitle')}
                >
                  {wipingCloud ? (
                    <Loader2 size={14} style={{ animation: 'gcad-spin 1s linear infinite' }} />
                  ) : (
                    <Trash2 size={14} />
                  )}
                  {wipingCloud
                    ? t('paf.fusionSettings.clearingCloud')
                    : t('paf.fusionSettings.clearCloudCount', { count: cloudDesignCount })}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => void clearBrowserLibraryCache()}
              style={secondaryBtnStyle}
              title={t('paf.fusionSettings.clearCacheTitle')}
            >
              <Trash2 size={14} />
              {t('paf.fusionSettings.clearCache')}
            </button>
          </div>

          {wipingCloud && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '9px 12px',
                borderRadius: 8,
                background: cssVar('chrome'),
                border: `1px solid ${cssVar('border-strong')}`,
                fontSize: 12,
                color: cssVar('text'),
              }}
            >
              <Loader2 size={14} style={{ animation: 'gcad-spin 1s linear infinite', color: cssVar('accent'), flex: 'none' }} />
              <span>
                {t('paf.fusionSettings.wipingBanner')}
              </span>
            </div>
          )}

          {!wipingCloud && wipeDoneMsg && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '9px 12px',
                borderRadius: 8,
                background: 'rgba(34, 197, 94, 0.1)',
                border: '1px solid rgba(34, 197, 94, 0.35)',
                fontSize: 12,
                color: cssVar('text'),
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <Check size={14} style={{ color: '#22c55e', flex: 'none' }} />
                {wipeDoneMsg}
              </span>
              <button
                type="button"
                aria-label={t('paf.fusionSettings.dismiss')}
                onClick={() => setWipeDoneMsg(null)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                  padding: 2,
                  display: 'inline-flex',
                }}
              >
                <X size={13} />
              </button>
            </div>
          )}
        </section>

        {/* 4. Add-In Installation & Updates (1-Click Update always visible; manual instructions collapsible) */}
        <section style={cardStyle}>
          <FusionBridgeSetupSection collapsibleInstructions />
        </section>
      </div>

      {confirmWipeOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('paf.fusionSettings.confirmWipeAria')}
          onClick={() => !wipingCloud && setConfirmWipeOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 200,
            background: 'rgba(0, 0, 0, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 420,
              borderRadius: 12,
              background: cssVar('surface-solid'),
              border: `1px solid ${cssVar('border-strong')}`,
              boxShadow: cssVar('shadow'),
              padding: 18,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              color: cssVar('text'),
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <AlertTriangle size={18} style={{ color: cssVar('danger'), flex: 'none' }} />
              <div style={{ fontSize: 14, fontWeight: 600, flex: 1 }}>
                {t('paf.fusionSettings.confirmWipeTitle')}
              </div>
              <button
                type="button"
                aria-label={t('common.cancel')}
                onClick={() => setConfirmWipeOpen(false)}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                  padding: 2,
                  display: 'inline-flex',
                }}
              >
                <X size={15} />
              </button>
            </div>

            <div style={{ fontSize: 12.5, lineHeight: 1.5, color: cssVar('text-muted') }}>
              {t('paf.fusionSettings.confirmWipeBodyBefore')}
              <strong style={{ color: cssVar('text') }}>{cloudDesignCount}</strong>
              {cloudDesignCount === 1
                ? t('paf.fusionSettings.confirmWipeBodyMidOne')
                : t('paf.fusionSettings.confirmWipeBodyMidMany')}
              <strong style={{ color: cssVar('text') }}>mycad.space Cloud</strong>
              {t('paf.fusionSettings.confirmWipeBodyAfter')}
            </div>
            <div
              style={{
                fontSize: 12,
                lineHeight: 1.45,
                padding: '8px 10px',
                borderRadius: 7,
                background: cssVar('section-bg'),
                border: `1px solid ${cssVar('border')}`,
                color: cssVar('text-muted'),
              }}
            >
              {t('paf.fusionSettings.confirmWipeSafeBefore')}
              <strong>{t('paf.fusionSettings.confirmWipeSafeNot')}</strong>
              {t('paf.fusionSettings.confirmWipeSafeAfter')}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button
                type="button"
                onClick={() => setConfirmWipeOpen(false)}
                style={secondaryBtnStyle}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const countBefore = cloudDesignCount;
                  setConfirmWipeOpen(false);
                  setWipingCloud(true);
                  setWipeDoneMsg(null);
                  void wipeCloudLibrary()
                    .then(() => {
                      const err = useFusionLibraryStore.getState().errorMessage;
                      if (!err) {
                        setWipeDoneMsg(
                          countBefore === 1
                            ? t('paf.fusionSettings.wipedOne')
                            : t('paf.fusionSettings.wipedMany', { count: countBefore }),
                        );
                      }
                    })
                    .finally(() => setWipingCloud(false));
                }}
                style={{
                  ...secondaryBtnStyle,
                  background: cssVar('danger'),
                  borderColor: cssVar('danger'),
                  color: '#fff',
                  fontWeight: 600,
                }}
              >
                <Trash2 size={13} />
                {t('paf.fusionSettings.clearCloudBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const cardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  padding: 16,
  borderRadius: 10,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
};

const cardHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 10,
};

const cardTitleStyle: CSSProperties = {
  fontSize: 13.5,
  fontWeight: 600,
  color: cssVar('text'),
};

const cardSubStyle: CSSProperties = {
  fontSize: 12,
  color: cssVar('text-muted'),
  marginTop: 2,
  lineHeight: 1.4,
};

const inputStyle: CSSProperties = {
  height: 34,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 12.5,
  boxSizing: 'border-box',
};

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 34,
  padding: '0 13px',
  borderRadius: 7,
  border: `1px solid ${cssVar('accent-border-strong')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 12.5,
  fontWeight: 600,
  cursor: 'pointer',
};

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 32,
  padding: '0 11px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
};
