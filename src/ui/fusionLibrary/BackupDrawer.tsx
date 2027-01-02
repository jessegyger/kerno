import React, { useState, type CSSProperties } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  HardDrive,
  Loader2,
  Play,
  Plug,
  RefreshCw,
  Settings,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { CLOUD_SYNC_BUILD_ENABLED, formatBytes } from '../../cloud/plans';
import { useCloudStore } from '../../cloud/cloudStore';
import {
  LIBRARY_FORMAT_META,
  type LibraryExportFormat,
} from '../../fusion/bridge';
import { useFusionLibraryStore } from '../../fusion/fusionLibraryStore';
import { cssVar } from '../theme';
import type { LibrarySummaryCounts } from './helpers';

const PRIMARY_FORMATS: LibraryExportFormat[] = ['step', 'f3d'];
const EXTRA_FORMATS: LibraryExportFormat[] = ['stl', 'iges', 'sat', 'smt'];

const actionBtn = (primary = false): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  height: 32,
  padding: '0 12px',
  borderRadius: 7,
  border: `1px solid ${primary ? cssVar('accent-border-strong') : cssVar('border')}`,
  background: primary ? cssVar('accent-soft') : cssVar('surface-raised'),
  color: primary ? cssVar('accent') : cssVar('text'),
  fontSize: 12,
  fontWeight: primary ? 650 : 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
});

interface Props {
  open: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onPickLocalFolder: () => void;
  counts: LibrarySummaryCounts;
  missingBackupKeys: string[];
  missingDumpKeys: string[];
  failedKeys: string[];
  unsyncedCloudKeys: string[];
  missingFromLocalCloudKeys: string[];
  isJobRunning: boolean;
}

export const BackupDrawer: React.FC<Props> = ({
  open,
  onClose,
  onOpenSettings,
  onPickLocalFolder,
  counts,
  missingBackupKeys,
  missingDumpKeys,
  failedKeys,
  unsyncedCloudKeys,
  missingFromLocalCloudKeys,
  isJobRunning,
}) => {
  const connected = useFusionLibraryStore((s) => s.connected);
  const connecting = useFusionLibraryStore((s) => s.connecting);
  const library = useFusionLibraryStore((s) => s.library);
  const formats = useFusionLibraryStore((s) => s.formats);
  const overwrite = useFusionLibraryStore((s) => s.overwrite);
  const autoCloudSync = useFusionLibraryStore((s) => s.autoCloudSync);
  const cloudUsage = useFusionLibraryStore((s) => s.cloudUsage);
  const cloudSyncJob = useFusionLibraryStore((s) => s.cloudSyncJob);
  const linkedFolderActive = useFusionLibraryStore((s) => s.linkedFolderActive);
  const linkedFolderName = useFusionLibraryStore((s) => s.linkedFolderName);
  const refreshingLibrary = useFusionLibraryStore((s) => s.refreshingLibrary);
  const hiddenFromScanKeys = useFusionLibraryStore((s) => s.hiddenFromScanKeys);

  const connect = useFusionLibraryStore((s) => s.connect);
  const restoreHiddenDesigns = useFusionLibraryStore((s) => s.restoreHiddenDesigns);
  const scanAllDesigns = useFusionLibraryStore((s) => s.scanAllDesigns);
  const refreshLibrary = useFusionLibraryStore((s) => s.refreshLibrary);
  const refreshCloudLibrary = useFusionLibraryStore((s) => s.refreshCloudLibrary);
  const changeBridgeLibraryDir = useFusionLibraryStore((s) => s.changeBridgeLibraryDir);
  const openLibraryFolder = useFusionLibraryStore((s) => s.openLibraryFolder);
  const exportKeys = useFusionLibraryStore((s) => s.exportKeys);
  const cancelActiveJob = useFusionLibraryStore((s) => s.cancelActiveJob);
  const toggleFormat = useFusionLibraryStore((s) => s.toggleFormat);
  const setOverwrite = useFusionLibraryStore((s) => s.setOverwrite);
  const setAutoCloudSync = useFusionLibraryStore((s) => s.setAutoCloudSync);
  const syncKeysToCloud = useFusionLibraryStore((s) => s.syncKeysToCloud);
  const downloadKeysFromCloud = useFusionLibraryStore((s) => s.downloadKeysFromCloud);
  const cancelCloudSync = useFusionLibraryStore((s) => s.cancelCloudSync);

  const cloudUser = useCloudStore((s) => s.user);
  const isProCloud = Boolean(CLOUD_SYNC_BUILD_ENABLED && cloudUser?.tier === 'pro');

  const [showAdvancedFormats, setShowAdvancedFormats] = useState(false);

  if (!open) return null;

  const activeFormats: LibraryExportFormat[] = formats.length > 0 ? formats : ['step', 'f3d'];

  return (
    <div
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 60,
        background: 'rgba(0, 0, 0, 0.42)',
        display: 'flex',
        justifyContent: 'flex-end',
        backdropFilter: 'blur(2px)',
      }}
    >
      <div
        className="gcad-scroll"
        style={{
          width: 'min(410px, 94vw)',
          height: '100%',
          background: cssVar('surface-solid'),
          borderLeft: `1px solid ${cssVar('border-strong')}`,
          boxShadow: '-12px 0 36px rgba(0, 0, 0, 0.4)',
          display: 'flex',
          flexDirection: 'column',
          overflowY: 'auto',
        }}
      >
        {/* Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '13px 16px',
            borderBottom: `1px solid ${cssVar('border')}`,
            flex: 'none',
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 700, color: cssVar('text') }}>
            Backup & Sync
          </div>
          <button
            type="button"
            aria-label="Close Backup & Sync"
            onClick={onClose}
            style={{
              width: 28,
              height: 28,
              borderRadius: 7,
              border: `1px solid ${cssVar('border')}`,
              background: 'transparent',
              color: cssVar('text-muted'),
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <X size={15} />
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* 1. Fusion 360 Bridge Connection */}
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('section-bg'),
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: connected ? '#22c55e' : '#ef4444',
                  }}
                />
                <span style={{ fontSize: 12.5, fontWeight: 650, color: cssVar('text') }}>
                  {connected ? 'Fusion 360 Bridge Connected' : 'Fusion 360 Bridge Offline'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  fontSize: 11.5,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <Settings size={12} />
                Setup
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              {!connected ? (
                <button
                  type="button"
                  style={{ ...actionBtn(true), flex: 1 }}
                  disabled={connecting}
                  onClick={() => void connect()}
                >
                  {connecting ? <Loader2 size={13} style={{ animation: 'kerno-flib-spin 1s linear infinite' }} /> : <Plug size={13} />}
                  Connect to Fusion 360
                </button>
              ) : (
                <button
                  type="button"
                  style={{ ...actionBtn(false), flex: 1 }}
                  disabled={isJobRunning}
                  onClick={() => void scanAllDesigns()}
                >
                  <RefreshCw size={13} />
                  Scan Fusion Hub for Designs
                </button>
              )}
            </div>
          </div>

          {/* 2. Two-Stage Backup Workflow */}
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('section-bg'),
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: cssVar('text') }}>
                Library Backup Progress
              </div>
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 3 }}>
                <strong>{counts.backedUp}</strong> / {counts.total} backed up ·{' '}
                <strong>{counts.withF3d}</strong> F3D ·{' '}
                <strong>{counts.withDump}</strong> dumps
              </div>
            </div>

            {/* Stage 1: Fast Backup (Resumable & Self-Healing) */}
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                border: `1px solid ${cssVar('accent-border')}`,
                background: cssVar('surface'),
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 650, color: cssVar('text') }}>
                Step 1 · Fast Full Backup (Resumable & Self-Healing)
              </div>
              <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                Grabs <strong>STEP + F3D + instant 3D previews & thumbnails</strong> atomically without rolling back timelines. Safe to stop or resume anytime — skips valid files already on disk, heals partial designs
                {counts.partialBackups > 0 ? (
                  <> (<strong style={{ color: '#f59e0b' }}>{counts.partialBackups} partial</strong>)</>
                ) : null}
                , and auto-skips crashed/failed designs
                {failedKeys.length > 0 ? (
                  <> (<strong style={{ color: cssVar('danger') }}>{failedKeys.length} failed</strong>)</>
                ) : null}.
              </div>
              <button
                type="button"
                style={{ ...actionBtn(true), width: '100%' }}
                disabled={!connected || isJobRunning || missingBackupKeys.length === 0}
                onClick={() => {
                  onClose();
                  void exportKeys(missingBackupKeys, {
                    formats: activeFormats,
                    walkTimeline: false,
                    overwrite,
                  });
                }}
              >
                <Play size={13} />
                {missingBackupKeys.length > 0
                  ? counts.partialBackups > 0
                    ? `Resume & Heal ${missingBackupKeys.length} Design${missingBackupKeys.length === 1 ? '' : 's'}`
                    : `Back Up ${missingBackupKeys.length} Missing Design${missingBackupKeys.length === 1 ? '' : 's'}`
                  : 'All Active Designs Backed Up'}
              </button>
              {failedKeys.length > 0 && (
                <button
                  type="button"
                  style={{ ...actionBtn(false), width: '100%', height: 28, fontSize: 11.5 }}
                  disabled={!connected || isJobRunning}
                  onClick={() => {
                    onClose();
                    void exportKeys(failedKeys, {
                      formats: activeFormats,
                      walkTimeline: false,
                      overwrite: false,
                    });
                  }}
                >
                  <RefreshCw size={12} />
                  Retry {failedKeys.length} Failed Design{failedKeys.length === 1 ? '' : 's'}
                </button>
              )}
            </div>

            {/* Stage 2: Parametric Dumps */}
            <div
              style={{
                padding: 10,
                borderRadius: 8,
                border: `1px solid ${cssVar('border')}`,
                background: cssVar('surface'),
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 650, color: cssVar('text') }}>
                Step 2 · Fill In Parametric Dumps (Sketches & Timelines)
              </div>
              <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                Skips STEP & F3D files already on disk and only pulls `dump.json` + sketches for designs that don't have one yet (or need an update).
              </div>
              <button
                type="button"
                style={{ ...actionBtn(false), width: '100%' }}
                disabled={!connected || isJobRunning || missingDumpKeys.length === 0}
                onClick={() => {
                  onClose();
                  void exportKeys(missingDumpKeys, {
                    formats: [],
                    walkTimeline: true,
                    overwrite: true,
                  });
                }}
              >
                <GitBranch size={13} />
                {missingDumpKeys.length > 0
                  ? `Pull ${missingDumpKeys.length} Missing Dump${missingDumpKeys.length === 1 ? '' : 's'}`
                  : 'All Dumps Up to Date'}
              </button>
            </div>

            {isJobRunning && (
              <button
                type="button"
                onClick={() => void cancelActiveJob()}
                style={{
                  ...actionBtn(false),
                  borderColor: cssVar('danger-border'),
                  background: cssVar('danger-bg'),
                  color: cssVar('danger'),
                  width: '100%',
                }}
              >
                <Square size={12} />
                Stop Running Export
              </button>
            )}

            {/* Collapsible Format Options */}
            <div>
              <button
                type="button"
                onClick={() => setShowAdvancedFormats((v) => !v)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  border: 'none',
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  fontSize: 11.5,
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {showAdvancedFormats ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                Backup formats ({activeFormats.map((f) => f.toUpperCase()).join(', ')})
              </button>
              {showAdvancedFormats && (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {[...PRIMARY_FORMATS, ...EXTRA_FORMATS].map((fmt) => {
                      const on = formats.includes(fmt);
                      return (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => toggleFormat(fmt)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            height: 26,
                            padding: '0 8px',
                            borderRadius: 6,
                            border: `1px solid ${on ? cssVar('accent-border-strong') : cssVar('border')}`,
                            background: on ? cssVar('accent-soft') : cssVar('surface'),
                            color: on ? cssVar('accent') : cssVar('text-muted'),
                            fontSize: 11,
                            fontWeight: on ? 650 : 500,
                            cursor: 'pointer',
                          }}
                        >
                          {on && <Check size={11} />}
                          {LIBRARY_FORMAT_META[fmt].label}
                        </button>
                      );
                    })}
                  </div>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      fontSize: 11.5,
                      color: cssVar('text-muted'),
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={overwrite}
                      onChange={(e) => setOverwrite(e.target.checked)}
                    />
                    Overwrite files already on disk
                  </label>
                </div>
              )}
            </div>
          </div>

          {/* 3. Local Disk & Folder Sync (Always visible) */}
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('section-bg'),
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700 }}>
                <HardDrive size={14} style={{ color: cssVar('accent') }} />
                Local Folder Sync
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenSettings();
                }}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  fontSize: 11,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                }}
              >
                <Settings size={11} />
                All Settings
              </button>
            </div>
            <div
              title={library.libraryDir || linkedFolderName || '~/kerno-fusion-library'}
              style={{
                fontSize: 11,
                color: cssVar('text-muted'),
                padding: '6px 8px',
                borderRadius: 6,
                border: `1px solid ${cssVar('border')}`,
                background: cssVar('surface'),
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontFamily: 'monospace',
              }}
            >
              {library.libraryDir || (linkedFolderActive && linkedFolderName ? linkedFolderName : '~/kerno-fusion-library')}
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                style={{ ...actionBtn(false), flex: 1, height: 29, fontSize: 11.5 }}
                disabled={refreshingLibrary}
                onClick={() => void refreshLibrary()}
              >
                <RefreshCw size={12} style={refreshingLibrary ? { animation: 'kerno-flib-spin 1s linear infinite' } : undefined} />
                Re-sync Disk
              </button>
              <button
                type="button"
                style={{ ...actionBtn(false), flex: 1, height: 29, fontSize: 11.5 }}
                onClick={() => {
                  if (connected) void changeBridgeLibraryDir();
                  else onPickLocalFolder();
                }}
              >
                <FolderOpen size={12} />
                Change Folder
              </button>
              <button
                type="button"
                title="Open library folder in Explorer / Finder"
                style={{ ...actionBtn(false), height: 29, padding: '0 9px', fontSize: 11.5 }}
                onClick={() => void openLibraryFolder()}
              >
                <ExternalLink size={12} />
              </button>
            </div>
          </div>

          {/* 4. Cloud Vault Sync (always shown so sync status is never mysteriously missing) */}
          <div
            style={{
              padding: 12,
              borderRadius: 10,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('section-bg'),
              display: 'flex',
              flexDirection: 'column',
              gap: 9,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 700 }}>
                <Cloud size={14} style={{ color: '#818cf8' }} />
                Cloud Vault Sync
              </div>
              {CLOUD_SYNC_BUILD_ENABLED && cloudUsage && (
                <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
                  {formatBytes(cloudUsage.totalBytes)} / {formatBytes(cloudUsage.maxBytes)}
                </span>
              )}
            </div>
            {CLOUD_SYNC_BUILD_ENABLED ? (
              isProCloud ? (
                <>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 7,
                      fontSize: 11.5,
                      color: cssVar('text-muted'),
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={autoCloudSync}
                      onChange={(e) => setAutoCloudSync(e.target.checked)}
                    />
                    Auto-sync newly backed up designs to Cloud Vault
                  </label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      style={{ ...actionBtn(false), flex: 1, height: 29, fontSize: 11.5 }}
                      disabled={Boolean(cloudSyncJob?.active) || unsyncedCloudKeys.length === 0}
                      onClick={() => void syncKeysToCloud(unsyncedCloudKeys)}
                    >
                      <Upload size={12} />
                      Upload ({unsyncedCloudKeys.length})
                    </button>
                    <button
                      type="button"
                      style={{ ...actionBtn(false), flex: 1, height: 29, fontSize: 11.5 }}
                      disabled={Boolean(cloudSyncJob?.active) || missingFromLocalCloudKeys.length === 0}
                      onClick={() => void downloadKeysFromCloud(missingFromLocalCloudKeys)}
                    >
                      <Download size={12} />
                      Download ({missingFromLocalCloudKeys.length})
                    </button>
                    <button
                      type="button"
                      title="Refresh Cloud Vault index"
                      style={{ ...actionBtn(false), height: 29, padding: '0 9px', fontSize: 11.5 }}
                      onClick={() => void refreshCloudLibrary()}
                    >
                      <RefreshCw size={12} />
                    </button>
                  </div>
                  {cloudSyncJob?.active && (
                    <button
                      type="button"
                      onClick={() => cancelCloudSync()}
                      style={{
                        ...actionBtn(false),
                        borderColor: cssVar('danger-border'),
                        color: cssVar('danger'),
                      }}
                    >
                      <Square size={12} />
                      Cancel Cloud Sync ({cloudSyncJob.done}/{cloudSyncJob.total})
                    </button>
                  )}
                </>
              ) : (
                <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                  Sign in with a Pro account to sync your Fusion Library across devices via Cloud Vault. Local disk backup always works free offline.
                </div>
              )
            ) : (
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                Running local self-hosted Kerno — all backups sync directly to your local folder above. Cloud Vault cross-device sync activates automatically on <strong>mycad.space</strong>.
              </div>
            )}
          </div>

          {hiddenFromScanKeys.length > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '9px 12px',
                borderRadius: 10,
                border: `1px solid ${cssVar('border')}`,
                background: cssVar('section-bg'),
                fontSize: 11.5,
                color: cssVar('text-muted'),
              }}
            >
              <span>
                {hiddenFromScanKeys.length} removed/hidden design{hiddenFromScanKeys.length === 1 ? '' : 's'}
              </span>
              <button
                type="button"
                onClick={() => restoreHiddenDesigns()}
                style={{ ...actionBtn(false), height: 26, padding: '0 9px', fontSize: 11 }}
              >
                Restore All
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
