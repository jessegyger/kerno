import React, { useEffect, useState } from 'react';
import { t as i18nT, useT } from '../i18n';
import { type KernelClientState, useKernelStore } from '../kernel/client';
import { cssVar } from './theme';
import { BUSY_BOTTOM } from './chromeLayout';

const PHASE_DETAILS = new Set(['kernel', 'Restoring', 'Rebuilding']);

export function kernelBusyLabel(
  status: KernelClientState['status'],
  hydratedFromCache = false,
  detail?: string | null,
  previewBusy = false,
): string | null {
  if (status === 'ready' || status === 'error' || status === 'idle') {
    if (hydratedFromCache && status !== 'error') {
      if (detail === 'kernel') return i18nT('ws.busy.loadingKernel');
      if (detail === 'Restoring' || detail?.startsWith('Restoring ')) return i18nT('ws.busy.restoring');
      if (detail === 'Rebuilding') return i18nT('ws.busy.updatingModel');
      return i18nT('ws.busy.preparingKernel');
    }
    if (status === 'ready' && previewBusy) {
      return i18nT('ws.busy.updatingPreview');
    }
    return null;
  }
  if (status === 'loading_worker' || detail === 'kernel') return i18nT('ws.busy.loadingKernel');
  if (detail === 'Restoring' || detail?.startsWith('Restoring ')) return i18nT('ws.busy.restoring');
  if (detail === 'Rebuilding') return i18nT('ws.busy.updatingModel');
  if (hydratedFromCache) {
    if (detail) return i18nT('ws.busy.updatingModel');
    return i18nT('ws.busy.preparingKernel');
  }
  if (status === 'loading_model') return i18nT('ws.busy.loadingModel');
  if (status === 'regenerating') return i18nT('ws.busy.updatingModel');
  return null;
}

export const KernelBusyIndicator: React.FC = () => {
  const t = useT();
  const status = useKernelStore((s) => s.status);
  const hydratedFromCache = useKernelStore((s) => s.hydratedFromCache);
  const previewBusy = useKernelStore((s) => s.previewBusy);
  const progress = useKernelStore((s) => s.progress);
  const progressDetail = useKernelStore((s) => s.progressDetail);
  const cancelRegen = useKernelStore((s) => s.cancelRegen);
  const cancelPreview = useKernelStore((s) => s.cancelPreview);
  const [showStop, setShowStop] = useState(false);
  const [visible, setVisible] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const label = kernelBusyLabel(status, hydratedFromCache, progressDetail, previewBusy);
  const busy = label !== null;
  const isPreviewOnly = status === 'ready' && !hydratedFromCache && previewBusy;
  const isFastRegen = (status === 'regenerating' && !hydratedFromCache) || isPreviewOnly;
  const stepDetail = !isPreviewOnly && progressDetail && !PHASE_DETAILS.has(progressDetail) ? progressDetail : null;
  const isParsingStep = Boolean(
    stepDetail &&
      (stepDetail.startsWith('Parsing') ||
        stepDetail.startsWith('Preparing') ||
        stepDetail.startsWith('Analyzing') ||
        stepDetail.startsWith('Starting')),
  );

  useEffect(() => {
    if (!busy) {
      setElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedSec(0);
    const interval = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [busy]);

  useEffect(() => {
    if (!busy) {
      setVisible(false);
      return;
    }
    if (!isFastRegen) {
      setVisible(true);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), 350);
    return () => window.clearTimeout(timer);
  }, [busy, isFastRegen]);

  useEffect(() => {
    if (!busy) {
      setShowStop(false);
      return;
    }
    const timer = window.setTimeout(() => setShowStop(true), 1200);
    return () => window.clearTimeout(timer);
  }, [busy]);

  if (!label || !visible) return null;

  const pct = Math.max(4, Math.min(100, Math.round((progress ?? 0.06) * 100)));

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      style={{
        position: 'fixed',
        right: 12,
        bottom: BUSY_BOTTOM,
        zIndex: 340,
        pointerEvents: 'none',
        userSelect: 'none',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        minWidth: 184,
        width: 'auto',
        maxWidth: 'min(320px, calc(100vw - 24px))',
        boxSizing: 'border-box',
        padding: '5px 10px',
        borderRadius: 8,
        background: cssVar('surface'),
        border: `1px solid ${cssVar('border')}`,
        boxShadow: cssVar('shadow'),
        backdropFilter: 'blur(8px)',
        color: cssVar('text'),
        fontSize: 10.5,
        fontWeight: 500,
        lineHeight: 1.2,
        fontFamily: 'system-ui, -apple-system, sans-serif',
      }}
    >
      <style>{`@keyframes gcad-kernel-spin { to { transform: rotate(360deg); } } @keyframes gcad-kernel-shimmer { 0% { transform: translateX(-100%); } 100% { transform: translateX(350%); } }`}</style>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, whiteSpace: 'nowrap' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <span
            aria-hidden="true"
            style={{
              width: 10,
              height: 10,
              borderRadius: '50%',
              border: `1.5px solid ${cssVar('border-strong')}`,
              borderTopColor: cssVar('accent'),
              animation: 'gcad-kernel-spin 0.75s linear infinite',
              flexShrink: 0,
            }}
          />
          <span>{label}</span>
        </span>
        <span style={{ fontSize: 9.5, color: cssVar('text-muted'), fontVariantNumeric: 'tabular-nums', display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          {!isPreviewOnly && elapsedSec >= 2 ? (
            <span>{elapsedSec >= 60 ? `${Math.floor(elapsedSec / 60)}m ${String(elapsedSec % 60).padStart(2, '0')}s` : `${elapsedSec}s`}</span>
          ) : null}
          {!isPreviewOnly && <span>{`${pct}%`}</span>}
          {showStop && (
            <button
              type="button"
              onClick={isPreviewOnly ? cancelPreview : cancelRegen}
              style={{
                pointerEvents: 'auto',
                cursor: 'pointer',
                border: `1px solid ${cssVar('border-strong')}`,
                background: cssVar('surface-solid'),
                color: cssVar('danger'),
                borderRadius: 4,
                padding: '1px 5px',
                fontSize: 9.5,
                fontWeight: 600,
              }}
              title={isPreviewOnly ? t('ws.busy.stopPreviewTitle') : t('ws.busy.stopRegenTitle')}
            >
              {t('ws.busy.stop')}
            </button>
          )}
        </span>
      </div>
      {stepDetail ? (
        <div
          style={{
            fontSize: 9.5,
            color: cssVar('text-muted'),
            fontVariantNumeric: 'tabular-nums',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
          title={stepDetail}
        >
          {stepDetail}
        </div>
      ) : null}
      {!isPreviewOnly && (
        <div
          aria-hidden="true"
          style={{
            position: 'relative',
            width: '100%',
            height: 4,
            borderRadius: 999,
            background: cssVar('border-strong'),
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${pct}%`,
              height: '100%',
              borderRadius: 999,
              background: cssVar('accent'),
              transition: 'width 120ms ease-out',
            }}
          />
          {isParsingStep ? (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                width: '32%',
                borderRadius: 999,
                background: `linear-gradient(90deg, transparent, color-mix(in srgb, ${cssVar('accent')} 75%, white), transparent)`,
                animation: 'gcad-kernel-shimmer 1.3s ease-in-out infinite',
              }}
            />
          ) : null}
        </div>
      )}
    </div>
  );
};
