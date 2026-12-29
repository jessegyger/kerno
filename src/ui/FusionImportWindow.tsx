/**
 * Sketch Walker window.
 *
 * Uses the shared ToolHudShell engine (independent floating/dockable position,
 * full 8-way edge & corner resizing, and theme-matched chrome/scrollbars).
 * Tied to the active design: closes when you leave a walked design and resumes
 * at the exact step you left off on when you return or refresh.
 */
import { useEffect, useRef, useState } from 'react';
import type React from 'react';
import {
  AlertTriangle,
  Boxes,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Layers,
  Loader2,
  Play,
  SkipForward,
  Square,
  Zap,
} from 'lucide-react';
import { useT } from '../i18n';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { useDesignStore } from '../session/designStore';
import { importReport, stepReport, useFusionImportStore, type ImportStep } from '../fusion/importSession';
import { newlySupportedStepsNeedingReexport } from '../fusion/manifest';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { ToolHudShell } from './ToolHudShell';
import { TrayPill, WindowTrayPortal } from './windowTray';
import { cssVar } from './theme';

function statusColor(status: ImportStep['status']): string {
  if (status === 'error') return cssVar('danger');
  if (status === 'warning' || status === 'unsupported') return cssVar('palette-construction');
  if (status === 'applied') return cssVar('palette-solid');
  if (status === 'skipped') return cssVar('text-muted');
  return cssVar('text-disabled');
}

function statusLabelKey(status: ImportStep['status']) {
  if (status === 'applied') return 'paf.walker.status.applied' as const;
  if (status === 'warning') return 'paf.walker.status.warning' as const;
  if (status === 'error') return 'paf.walker.status.error' as const;
  if (status === 'skipped') return 'paf.walker.status.skipped' as const;
  if (status === 'unsupported') return 'paf.walker.status.unsupported' as const;
  return 'paf.walker.status.pending' as const;
}

function fallbackCopyText(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function useCopy(): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const copy = (key: string, text: string) => {
    const scheduleClear = (ms: number) => {
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(null), ms);
    };
    const succeed = () => {
      setCopied(key);
      scheduleClear(1400);
    };
    const fail = () => {
      if (fallbackCopyText(text)) {
        succeed();
        return;
      }
      setCopied(`failed:${key}`);
      scheduleClear(2000);
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(text).then(succeed, fail);
    } else {
      fail();
    }
  };
  return [copied, copy];
}

function CopyButton({
  id,
  text,
  copied,
  copy,
  iconOnly = false,
}: {
  id: string;
  text: string;
  copied: string | null;
  copy: (key: string, text: string) => void;
  iconOnly?: boolean;
}) {
  const t = useT();
  const done = copied === id;
  const failed = copied === `failed:${id}`;
  return (
    <button
      type="button"
      aria-label={done ? t('common.copied') : failed ? t('paf.walker.copyFailed') : t('paf.walker.copyForAi')}
      title={
        done
          ? t('paf.walker.copiedExcl')
          : failed
            ? t('paf.walker.copyBlockedTitle')
            : t('paf.walker.copyForAi')
      }
      onClick={() => copy(id, text)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        height: 24,
        width: iconOnly ? 24 : undefined,
        padding: iconOnly ? 0 : '0 7px',
        borderRadius: 6,
        border: `1px solid ${done ? cssVar('accent-border') : cssVar('border')}`,
        background: done ? cssVar('accent-soft') : cssVar('surface-raised'),
        color: done ? cssVar('accent') : cssVar('text-muted'),
        fontSize: 11,
        fontWeight: 600,
        cursor: 'pointer',
        flex: 'none',
      }}
    >
      {done ? <Check size={11} /> : <Copy size={11} />}
      {iconOnly ? null : done ? t('common.copied') : failed ? t('paf.walker.copyFailed') : t('common.copy')}
    </button>
  );
}

function ToolbarButton({
  children,
  onClick,
  disabled,
  primary,
  title,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        height: 24,
        padding: '0 8px',
        borderRadius: 6,
        border: `1px solid ${primary ? cssVar('palette-analysis') : cssVar('border')}`,
        background: primary ? cssVar('palette-analysis') : cssVar('surface-raised'),
        color: primary ? cssVar('accent-text') : cssVar('text'),
        fontSize: 11,
        fontWeight: 600,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.42 : 1,
        whiteSpace: 'nowrap',
        flex: 'none',
      }}
    >
      {children}
    </button>
  );
}

function StepRow({
  step,
  active,
  canJump,
  isCurrentTip,
  onJump,
  copied,
  copy,
}: {
  step: ImportStep;
  active: boolean;
  canJump: boolean;
  isCurrentTip: boolean;
  onJump: () => void;
  copied: string | null;
  copy: (key: string, text: string) => void;
}) {
  const t = useT();
  const bad = step.status === 'error' || step.status === 'warning' || step.status === 'unsupported';
  const copyable = bad || step.status === 'skipped';
  const clickable = canJump && !isCurrentTip;
  const [hovered, setHovered] = useState(false);
  return (
    <div
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      title={clickable ? t('paf.walker.jumpStepTitle', { label: step.label, step: step.index + 1 }) : undefined}
      onMouseEnter={clickable ? () => setHovered(true) : undefined}
      onMouseLeave={clickable ? () => setHovered(false) : undefined}
      onClick={
        clickable
          ? () => {
              const sel = window.getSelection?.();
              if (sel && sel.toString().length > 0) return;
              onJump();
            }
          : undefined
      }
      onKeyDown={
        clickable
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onJump();
              }
            }
          : undefined
      }
      style={{
        display: 'grid',
        gridTemplateColumns: '22px 1fr auto',
        gap: 8,
        alignItems: 'start',
        padding: '4px 7px',
        borderRadius: 6,
        background: active
          ? cssVar('accent-soft')
          : hovered && clickable
            ? cssVar('surface-raised')
            : 'transparent',
        border: `1px solid ${
          active
            ? cssVar('accent-border')
            : hovered && clickable
              ? cssVar('border')
              : 'transparent'
        }`,
        cursor: clickable ? 'pointer' : 'default',
        transition: 'background 90ms ease, border-color 90ms ease',
      }}
    >
      <span
        style={{
          fontSize: 10,
          fontVariantNumeric: 'tabular-nums',
          color: cssVar('text-muted'),
          paddingTop: 2,
          textAlign: 'right',
        }}
      >
        {step.index + 1}
      </span>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span style={{ fontSize: 11.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {step.label}
          </span>
          {step.component ? (
            <span
              style={{
                fontSize: 9.5,
                color: cssVar('accent'),
                opacity: 0.85,
                background: 'rgba(243, 220, 162, 0.1)',
                borderRadius: 4,
                padding: '0 4px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                maxWidth: 110,
                flex: '0 1 auto',
              }}
              title={t('paf.walker.componentTitle', { name: step.component })}
            >
              {step.component}
            </span>
          ) : null}
          <span style={{ fontSize: 10, color: cssVar('text-muted'), flex: 'none' }}>{step.type}</span>
        </div>
        {step.message ? (
          <div
            style={{
              fontSize: 10.5,
              lineHeight: 1.35,
              marginTop: 2,
              color: bad ? statusColor(step.status) : cssVar('text-muted'),
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              userSelect: 'text',
              WebkitUserSelect: 'text',
              cursor: 'text',
            }}
          >
            {step.message}
          </div>
        ) : null}
        {!step.message && step.note ? (
          <div style={{ fontSize: 10.5, marginTop: 2, color: cssVar('text-muted'), lineHeight: 1.35 }}>{step.note}</div>
        ) : null}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 5, paddingTop: 1 }}>
        {copyable && step.message ? (
          <span onClick={(e) => e.stopPropagation()}>
            <CopyButton
              id={`step-${step.index}`}
              text={stepReport(useFusionImportStore.getState(), step.index)}
              copied={copied}
              copy={copy}
            />
          </span>
        ) : null}
        {typeof step.matchPct === 'number' ? (
          <span
            title={step.matchDetail ?? t('paf.walker.solidMatchTitle', { pct: step.matchPct.toFixed(1) })}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              height: 18,
              padding: '0 5px',
              borderRadius: 4,
              fontSize: 9.5,
              fontWeight: 700,
              fontVariantNumeric: 'tabular-nums',
              background:
                step.matchPct >= 99.5
                  ? 'rgba(34, 197, 94, 0.14)'
                  : step.matchPct >= 95
                    ? 'rgba(245, 158, 11, 0.16)'
                    : 'rgba(239, 68, 68, 0.16)',
              color:
                step.matchPct >= 99.5
                  ? '#22c55e'
                  : step.matchPct >= 95
                    ? '#f59e0b'
                    : '#ef4444',
              flex: 'none',
            }}
          >
            {step.matchPct >= 99.95 ? '100%' : `${step.matchPct.toFixed(1)}%`}
          </span>
        ) : null}
        <span
          title={t(statusLabelKey(step.status))}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            height: 18,
            padding: '0 6px',
            borderRadius: 4,
            color: statusColor(step.status),
            fontSize: 9.5,
            fontWeight: 700,
            letterSpacing: '0.03em',
            textTransform: 'uppercase',
            flex: 'none',
          }}
        >
          {t(statusLabelKey(step.status))}
        </span>
      </div>
    </div>
  );
}

export function FusionImportWindow() {
  const t = useT();
  const activeDesignId = useDesignStore((s) => s.activeId);
  const docId = useDocumentStore((s) => s.document.id);

  const open = useFusionImportStore((s) => s.open);
  const manifest = useFusionImportStore((s) => s.manifest);
  const steps = useFusionImportStore((s) => s.steps);
  const cursor = useFusionImportStore((s) => s.cursor);
  const started = useFusionImportStore((s) => s.started);
  const busy = useFusionImportStore((s) => s.busy);
  const error = useFusionImportStore((s) => s.error);
  const log = useFusionImportStore((s) => s.log);

  const openWindow = useFusionImportStore((s) => s.openWindow);
  const closeWindow = useFusionImportStore((s) => s.closeWindow);
  const startImport = useFusionImportStore((s) => s.startImport);
  const next = useFusionImportStore((s) => s.next);
  const prev = useFusionImportStore((s) => s.prev);
  const jumpTo = useFusionImportStore((s) => s.jumpTo);
  const skip = useFusionImportStore((s) => s.skip);
  const runAuto = useFusionImportStore((s) => s.runAuto);
  const stopAuto = useFusionImportStore((s) => s.stopAuto);
  const autoRunning = useFusionImportStore((s) => s.autoRunning);
  const startOver = useFusionImportStore((s) => s.startOver);
  const fastMode = useFusionImportStore((s) => s.fastMode);
  const setFastMode = useFusionImportStore((s) => s.setFastMode);
  const stepVerify = useFusionImportStore((s) => s.stepVerify);
  const stepVerifying = useFusionImportStore((s) => s.stepVerifying);
  const [runMenuOpen, setRunMenuOpen] = useState(false);
  const runMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!runMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (runMenuRef.current && !runMenuRef.current.contains(e.target as Node)) {
        setRunMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [runMenuOpen]);
  const forget = useFusionImportStore((s) => s.forget);
  const syncWithDesign = useFusionImportStore((s) => s.syncWithDesign);
  const sourceLibraryKey = useFusionImportStore((s) => s.sourceLibraryKey);
  const bridgeConnected = useFusionLibraryStore((s) => s.connected);
  const libraryJobRunning = useFusionLibraryStore((s) => s.job?.state === 'running');
  const libraryExportItem = useFusionLibraryStore((s) =>
    sourceLibraryKey ? s.exportItems.find((it) => it.key === sourceLibraryKey) ?? null : null,
  );

  const [copied, copy] = useCopy();
  const [issuesOpen, setIssuesOpen] = useState(false);
  useEffect(() => {
    if (!stepVerify && !stepVerifying) return;
    const container = listRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [stepVerify, stepVerifying]);

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [confirmUnlinkOpen, setConfirmUnlinkOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep Sketch Walker bound to the active design: restore on return/refresh,
  // and close when closing or switching away to a design without a saved walk.
  useEffect(() => {
    if (activeDesignId && docId !== activeDesignId) return;
    syncWithDesign(activeDesignId);
  }, [activeDesignId, docId, syncWithDesign]);

  const activeIndex = started && cursor > 0 ? cursor - 1 : cursor;

  // Keep the row currently shown in view.
  useEffect(() => {
    if (!open) return;
    const host = listRef.current;
    if (!host) return;
    const row = host.querySelector(`[data-step="${activeIndex}"]`) as HTMLElement | null;
    row?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const currentStep = steps[cursor];
  const kernelProgress = useKernelStore((s) => s.progress);
  const kernelProgressDetail = useKernelStore((s) => s.progressDetail);
  const [busyElapsedSec, setBusyElapsedSec] = useState(0);
  useEffect(() => {
    if (!busy) {
      setBusyElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setBusyElapsedSec(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [busy, cursor]);
  const finished = Boolean(manifest && started && steps.length > 0 && cursor >= steps.length);
  const appliedCount = steps.filter((s) => s.status === 'applied' || s.status === 'warning').length;
  const retry = currentStep?.status === 'error';
  const hasError = Boolean(error) || retry;
  const issueSteps = steps.filter(
    (s) => s.status === 'error' || s.status === 'warning' || s.status === 'unsupported' || s.status === 'skipped',
  );
  const title = manifest
    ? t('paf.walker.titleWithName', { name: manifest.source.designName })
    : t('paf.walker.title');
  const statusDetail = hasError
    ? currentStep
      ? t('paf.walker.statusErrorStep', { step: cursor + 1, label: currentStep.label })
      : t('common.error')
    : finished
      ? t('paf.walker.statusFinished', { applied: appliedCount, total: steps.length })
      : currentStep
        ? t('paf.walker.statusStep', { step: cursor + 1, total: steps.length, label: currentStep.label })
        : `${cursor}/${steps.length}`;

  // A closed walk keeps a pill in the bottom tray so its status is one click away.
  // Minimizing the open window is handled by ToolHudShell with the same tray pill.
  if (!open) {
    if (!manifest) return null;
    return (
      <WindowTrayPortal>
        <TrayPill
          title={manifest.source.designName}
          detail={statusDetail}
          icon={<Layers size={13} />}
          accent={cssVar('palette-analysis')}
          done={finished}
          error={hasError}
          onRestore={openWindow}
          restoreLabel={t('paf.walker.restoreLabel', { name: manifest.source.designName })}
        />
      </WindowTrayPortal>
    );
  }

  const openLibrary = () => {
    void useFusionLibraryStore.getState().openPage();
  };

  const handleCloseClick = () => {
    if (manifest && started) {
      setConfirmUnlinkOpen(true);
      return;
    }
    closeWindow();
  };

  return (
    <>
    <ToolHudShell
      category="analysis"
      title={title}
      toolId="sketch-walker"
      icon={<Layers size={13} />}
      as="div"
      verticalWidth={560}
      defaultHeight={235}
      minWidth={380}
      minHeight={160}
      variant="panel"
      titleMeta={
        manifest ? (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 10.5,
              fontWeight: 600,
              color: cssVar('text-muted'),
              fontVariantNumeric: 'tabular-nums',
              whiteSpace: 'nowrap',
              marginLeft: 4,
            }}
          >
            {started ? `${Math.min(cursor + 1, steps.length)} / ${steps.length}` : t('paf.walker.stepsCount', { count: steps.length })}
            <span style={{ display: 'inline-flex', width: 12, height: 12, alignItems: 'center', justifyContent: 'center' }}>
              {busy || autoRunning ? (
                <>
                  <style>{`@keyframes kernoWalkerSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}</style>
                  <Loader2
                    size={12}
                    style={{
                      color: cssVar('palette-analysis'),
                      animation: 'kernoWalkerSpin 0.8s linear infinite',
                    }}
                  />
                </>
              ) : null}
            </span>
          </span>
        ) : undefined
      }
      minimizedSummary={statusDetail}
      minimizedDone={finished}
      minimizedError={hasError}
      onClose={handleCloseClick}
      closeLabel={t('paf.walker.closeLabel')}
      closeTitle={t('paf.walker.closeTitle')}
      dataTestId="sketch-walker-window"
    >
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          width: '100%',
        }}
      >
        {manifest ? (
          <>
            {/* Styled player toolbar */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                padding: '5px 6px',
                borderRadius: 7,
                background: cssVar('section-bg'),
                border: `1px solid ${cssVar('border')}`,
                flex: 'none',
                flexWrap: 'wrap',
              }}
            >
              <ToolbarButton
                onClick={() => void prev()}
                disabled={busy || !started || cursor === 0}
                title={t('paf.walker.prevTitle')}
              >
                <ChevronLeft size={12} /> {t('paf.walker.prev')}
              </ToolbarButton>
              {autoRunning ? (
                <ToolbarButton onClick={() => stopAuto()} primary title={t('paf.walker.stopTitle')}>
                  <Square size={10} /> {t('paf.walker.stop')}
                </ToolbarButton>
              ) : (
                <div ref={runMenuRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'stretch' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setRunMenuOpen(false);
                      void runAuto();
                    }}
                    disabled={busy || !started || !currentStep}
                    title={
                      fastMode
                        ? t('paf.walker.fastRunTitle')
                        : t('paf.walker.runAutoTitle')
                    }
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      height: 24,
                      padding: '0 7px',
                      borderRadius: '5px 0 0 5px',
                      border: `1px solid ${started && Boolean(currentStep) ? cssVar('palette-analysis') : cssVar('border')}`,
                      borderRight: 'none',
                      background:
                        started && Boolean(currentStep)
                          ? cssVar('palette-analysis')
                          : cssVar('surface-raised'),
                      color: started && Boolean(currentStep) ? '#fff' : cssVar('text'),
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: busy || !started || !currentStep ? 'default' : 'pointer',
                      opacity: busy || !started || !currentStep ? 0.5 : 1,
                    }}
                  >
                    {fastMode ? <Zap size={11} /> : <Play size={11} />}{' '}
                    {fastMode ? t('paf.walker.fast') : t('paf.walker.run')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setRunMenuOpen((v) => !v)}
                    disabled={busy || !started || !currentStep}
                    title={t('paf.walker.runModeTitle')}
                    aria-label={t('paf.walker.runModeAria')}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: 24,
                      width: 18,
                      padding: 0,
                      borderRadius: '0 5px 5px 0',
                      border: `1px solid ${started && Boolean(currentStep) ? cssVar('palette-analysis') : cssVar('border')}`,
                      borderLeft: '1px solid rgba(255,255,255,0.22)',
                      background:
                        started && Boolean(currentStep)
                          ? cssVar('palette-analysis')
                          : cssVar('surface-raised'),
                      color: started && Boolean(currentStep) ? '#fff' : cssVar('text'),
                      cursor: busy || !started || !currentStep ? 'default' : 'pointer',
                      opacity: busy || !started || !currentStep ? 0.5 : 1,
                    }}
                  >
                    <ChevronDown size={11} />
                  </button>
                  {runMenuOpen ? (
                    <div
                      style={{
                        position: 'absolute',
                        top: 'calc(100% + 4px)',
                        left: 0,
                        zIndex: 50,
                        minWidth: 165,
                        padding: 4,
                        borderRadius: 6,
                        background: cssVar('surface'),
                        border: `1px solid ${cssVar('border-strong')}`,
                        boxShadow: '0 6px 18px rgba(0,0,0,0.35)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setFastMode(false);
                          setRunMenuOpen(false);
                          void runAuto();
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '5px 8px',
                          border: 'none',
                          borderRadius: 4,
                          background: !fastMode ? cssVar('section-bg') : 'transparent',
                          color: cssVar('text'),
                          fontSize: 11,
                          fontWeight: !fastMode ? 600 : 500,
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <Play size={11} /> {t('paf.walker.runWatch')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFastMode(true);
                          setRunMenuOpen(false);
                          void runAuto();
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '5px 8px',
                          border: 'none',
                          borderRadius: 4,
                          background: fastMode ? cssVar('section-bg') : 'transparent',
                          color: cssVar('text'),
                          fontSize: 11,
                          fontWeight: fastMode ? 600 : 500,
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <Zap size={11} /> {t('paf.walker.fastRunEnd')}
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
              <ToolbarButton
                onClick={() => void next()}
                disabled={busy || autoRunning || !started || !currentStep}
                title={retry ? t('paf.walker.retryTitle') : t('paf.walker.nextTitle')}
              >
                {retry ? t('paf.walker.retry') : t('paf.walker.next')} <ChevronRight size={12} />
              </ToolbarButton>
              <ToolbarButton onClick={() => void skip()} disabled={busy || !started || !currentStep} title={t('paf.walker.skipTitle')}>
                <SkipForward size={11} /> {t('paf.walker.skip')}
              </ToolbarButton>
              <ToolbarButton
                onClick={() => void startOver()}
                disabled={busy}
                title={t('paf.walker.startOverTitle')}
              >
                {t('paf.walker.startOver')}
              </ToolbarButton>
              <span style={{ flex: 1 }} />
              <CopyButton
                id="report"
                text={importReport({ manifest, steps, cursor })}
                copied={copied}
                copy={copy}
                iconOnly
              />
              <ToolbarButton onClick={openLibrary} title={t('paf.walker.libraryTitle')}>
                <Boxes size={11} /> {t('paf.walker.library')}
              </ToolbarButton>
            </div>

            {/* Surgical re-export notice: only shown when this design has old unsupported steps
                for features that Kerno now supports (automatically driven by SUPPORTED_FUSION_FEATURE_TYPES). */}
            {(() => {
              const reexportTypes = newlySupportedStepsNeedingReexport(manifest);
              if (reexportTypes.length === 0) return null;
              const canOneClickReexport = Boolean(bridgeConnected && sourceLibraryKey);
              return (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: '6px 9px',
                    borderRadius: 7,
                    border: '1px solid rgba(249, 115, 22, 0.5)',
                    background: 'rgba(249, 115, 22, 0.12)',
                    color: cssVar('text'),
                    fontSize: 11,
                    lineHeight: 1.35,
                    flex: 'none',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <AlertTriangle size={13} style={{ color: '#f97316', flexShrink: 0 }} />
                      <span>
                        {t('paf.walker.reexportBefore')}
                        <strong>{reexportTypes.join(', ')}</strong>
                        {t('paf.walker.reexportAfter')}
                      </span>
                    </span>
                    <button
                      type="button"
                      disabled={canOneClickReexport && libraryJobRunning}
                      onClick={() => {
                        if (canOneClickReexport && sourceLibraryKey) {
                          const key = sourceLibraryKey;
                          const wasLibOpen = useFusionLibraryStore.getState().open;
                          openLibrary();
                          void (async () => {
                            const lib = useFusionLibraryStore.getState();
                            if (!lib.library.designs[key]) {
                              await lib.refreshLibrary().catch(() => {});
                            }
                            await useFusionLibraryStore.getState().exportKeys([key], {
                              formats: [],
                              walkTimeline: true,
                              overwrite: true,
                            });
                            const afterJob = useFusionLibraryStore.getState().job;
                            const succeeded = Boolean(afterJob && afterJob.state === 'done' && (afterJob.failed ?? 0) === 0);
                            const st = useFusionImportStore.getState();
                            if (succeeded && st.sourceLibraryKey === key && !st.busy) {
                              const wasStarted = st.started;
                              try {
                                let bytes: Uint8Array;
                                try {
                                  bytes = await useFusionLibraryStore.getState().loadFileBytes(key, 'dump.json');
                                } catch {
                                  bytes = await useFusionLibraryStore.getState().loadFileBytes(key, 'manifest.json');
                                }
                                st.loadManifestText(new TextDecoder().decode(bytes), key);
                                if (wasStarted) {
                                  await useFusionImportStore.getState().startImport();
                                }
                              } catch {
                                if (wasStarted) await st.startOver();
                              }
                              if (!wasLibOpen) {
                                useFusionLibraryStore.getState().closePage();
                              }
                            }
                          })();
                        } else {
                          openLibrary();
                        }
                      }}
                      style={{
                        flexShrink: 0,
                        padding: '3px 9px',
                        borderRadius: 5,
                        border: '1px solid rgba(249, 115, 22, 0.55)',
                        background: 'rgba(249, 115, 22, 0.2)',
                        color: '#f97316',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: canOneClickReexport && libraryJobRunning ? 'wait' : 'pointer',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {canOneClickReexport
                        ? libraryJobRunning
                          ? t('paf.walker.reexporting')
                          : t('paf.walker.reexport')
                        : t('paf.walker.openLibrary')}
                    </button>
                  </div>
                  {libraryJobRunning && libraryExportItem ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: cssVar('text-muted') }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {libraryExportItem.message || t('paf.walker.exportingInFusion')}
                        </span>
                        <span style={{ fontVariantNumeric: 'tabular-nums', flexShrink: 0, marginLeft: 8 }}>
                          {Math.round(libraryExportItem.percent)}%
                        </span>
                      </div>
                      <div style={{ height: 4, borderRadius: 2, background: 'rgba(249, 115, 22, 0.2)', overflow: 'hidden' }}>
                        <div
                          style={{
                            height: '100%',
                            width: `${Math.max(4, Math.min(100, libraryExportItem.percent))}%`,
                            background: '#f97316',
                            transition: 'width 200ms ease',
                          }}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })()}

            {/* Collapsible Walk Details dropdown (active body + Kerno vs Fusion fidelity breakdown) */}
            {(() => {
              const shownIdx = started && cursor > 0 ? cursor - 1 : cursor;
              const shownStep = steps[shownIdx];
              const namesForStep = (step: ImportStep | undefined): string[] => {
                if (!step) return [];
                const expNames = (manifest.stepExpectations?.[step.stepId] ?? manifest.stepExpectations?.[step.label])
                  ?.map((b) => b.name)
                  .filter((n): n is string => Boolean(n && n.trim()));
                if (expNames && expNames.length > 0) return [...new Set(expNames)];
                const hintNames = (manifest.bodyHints?.[step.stepId] ?? manifest.bodyHints?.[step.label])
                  ?.map((b) => b.name)
                  .filter((n): n is string => Boolean(n && n.trim()));
                if (hintNames && hintNames.length > 0) return [...new Set(hintNames)];
                return [];
              };
              let bodyNames = namesForStep(shownStep);
              if (bodyNames.length === 0 && shownIdx > 0) {
                for (let k = shownIdx - 1; k >= 0; k -= 1) {
                  const prevNames = namesForStep(steps[k]);
                  if (prevNames.length > 0) {
                    bodyNames = prevNames;
                    break;
                  }
                }
              }
              const pct = shownStep?.matchPct;
              const pctColor =
                pct == null
                  ? cssVar('text-muted')
                  : pct >= 99.5
                    ? cssVar('palette-construct')
                    : pct >= 95
                      ? cssVar('palette-construction')
                      : cssVar('error-text');
              const warnCount = steps.filter((s) => s.status === 'warning').length;
              const skipCount = steps.filter((s) => s.status === 'unsupported' || s.status === 'skipped').length;
              const errCount = steps.filter((s) => s.status === 'error').length;
              return (
                <div
                  style={{
                    border: `1px solid ${cssVar('border')}`,
                    borderRadius: 7,
                    background: cssVar('section-bg'),
                    flex: 'none',
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setDetailsOpen((v) => !v)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      width: '100%',
                      padding: '4px 8px',
                      border: 'none',
                      background: 'transparent',
                      color: cssVar('text-primary'),
                      fontSize: 11,
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                  >
                    {detailsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span style={{ fontWeight: 600, flex: 'none' }}>
                      {shownStep ? t('paf.walker.stepNum', { step: shownIdx + 1 }) : t('paf.walker.walkDetails')}
                    </span>
                    <span
                      title={
                        [
                          bodyNames.length > 0 ? bodyNames.join(', ') : null,
                          shownStep?.matchDetail ?? null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || undefined
                      }
                      style={{
                        color: cssVar('text-secondary'),
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      {bodyNames.length > 0 ? `· ${bodyNames.join(', ')}` : ''}
                      {shownStep?.matchDetail ? ` · ${shownStep.matchDetail}` : ''}
                    </span>
                    {pct != null ? (
                      <span
                        style={{
                          color: pctColor,
                          fontWeight: 600,
                          fontVariantNumeric: 'tabular-nums',
                          flex: 'none',
                        }}
                      >
                        {pct >= 99.95 ? '100%' : `${pct.toFixed(1)}%`}
                      </span>
                    ) : null}
                  </button>
                  {detailsOpen ? (
                    <div
                      style={{
                        borderTop: `1px solid ${cssVar('border')}`,
                        padding: '6px 10px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        fontSize: 11,
                        color: cssVar('text-secondary'),
                      }}
                    >
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ color: cssVar('text-primary') }}>
                          {shownStep
                            ? t('paf.walker.stepLabelHeader', { step: shownIdx + 1, label: shownStep.label })
                            : t('paf.walker.notStarted')}
                        </strong>
                        {shownStep ? (
                          <span style={{ color: cssVar('text-muted') }}>({shownStep.type})</span>
                        ) : null}
                      </div>
                      <div>
                        <span style={{ color: cssVar('text-muted') }}>
                          {bodyNames.length > 1 ? t('paf.walker.activeBodies') : t('paf.walker.activeBody')}
                        </span>
                        <span style={{ color: cssVar('text-primary'), fontWeight: 600 }}>
                          {bodyNames.length > 0 ? bodyNames.join(', ') : t('paf.walker.noneYet')}
                        </span>
                      </div>
                      {shownStep?.matchDetail ? (
                        <div style={{ fontVariantNumeric: 'tabular-nums', color: cssVar('text-primary') }}>
                          <span style={{ color: cssVar('text-muted') }}>{t('paf.walker.solidCheck')}</span>
                          {shownStep.matchDetail}
                        </div>
                      ) : null}
                      <div style={{ fontSize: 10.5, color: cssVar('text-muted'), fontVariantNumeric: 'tabular-nums' }}>
                        {t('paf.walker.statsSummary', {
                          applied: appliedCount,
                          total: steps.length,
                          warn: warnCount,
                          skip: skipCount,
                          err: errCount,
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })()}

            {/* Collapsible Warnings / Skipped / Errors summary so issues stay easy to inspect & copy */}
            {issueSteps.length > 0 ? (
              <div
                style={{
                  border: `1px solid ${cssVar('border')}`,
                  borderRadius: 7,
                  background: cssVar('section-bg'),
                  flex: 'none',
                  overflow: 'hidden',
                }}
              >
                <button
                  type="button"
                  onClick={() => setIssuesOpen((v) => !v)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    width: '100%',
                    padding: '4px 8px',
                    border: 'none',
                    background: 'transparent',
                    color: cssVar('palette-construction'),
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  {issuesOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <AlertTriangle size={11} />
                  <span>
                    {t('paf.walker.warningsSkipped', { count: issueSteps.length })}
                  </span>
                  <span style={{ flex: 1 }} />
                  <span style={{ fontSize: 10, color: cssVar('text-muted'), fontWeight: 500 }}>
                    {issuesOpen ? t('paf.walker.hide') : t('paf.walker.expandInspect')}
                  </span>
                </button>
                {issuesOpen ? (
                  <div
                    className="gcad-tool-hud-scroll"
                    style={{
                      maxHeight: 150,
                      overflowY: 'auto',
                      borderTop: `1px solid ${cssVar('border')}`,
                      background: cssVar('input-bg'),
                      padding: 4,
                    }}
                  >
                    {issueSteps.map((step) => (
                      <StepRow
                        key={`issue-${step.stepId}-${step.index}`}
                        step={step}
                        active={step.index === activeIndex}
                        canJump={started && !busy && !autoRunning}
                        isCurrentTip={step.index === cursor - 1}
                        onJump={() => void jumpTo(step.index)}
                        copied={copied}
                        copy={copy}
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Steps */}
            <div
              ref={listRef}
              className="gcad-tool-hud-scroll"
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                border: `1px solid ${cssVar('border')}`,
                borderRadius: 7,
                background: cssVar('input-bg'),
                padding: 4,
              }}
            >
              {steps.map((step, index) => (
                <div key={`${step.stepId}-${index}`} data-step={index}>
                  <StepRow
                    step={step}
                    active={index === activeIndex}
                    canJump={started && !busy && !autoRunning}
                    isCurrentTip={index === cursor - 1}
                    onJump={() => void jumpTo(index)}
                    copied={copied}
                    copy={copy}
                  />
                </div>
              ))}
              {stepVerifying || stepVerify ? (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    marginTop: 4,
                    padding: '4px 8px',
                    borderRadius: 5,
                    background: cssVar('section-bg'),
                    border: `1px solid ${cssVar('border')}`,
                    fontSize: 11,
                  }}
                >
                  {stepVerifying ? (
                    <>
                      <Loader2
                        size={11}
                        style={{
                          color: cssVar('palette-analysis'),
                          animation: 'kernoWalkerSpin 0.8s linear infinite',
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ fontWeight: 600, color: cssVar('text-primary'), flex: 'none' }}>STEP</span>
                      <span style={{ color: cssVar('text-muted'), fontSize: 10.5 }}>
                        {t('paf.walker.comparing')}
                      </span>
                    </>
                  ) : stepVerify ? (
                    <>
                      <CheckCircle2
                        size={11}
                        style={{
                          color:
                            stepVerify.iouPct >= 99.5
                              ? '#22c55e'
                              : stepVerify.iouPct >= 95
                                ? '#f59e0b'
                                : '#ef4444',
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ fontWeight: 600, color: cssVar('text-primary'), flex: 'none' }}>STEP</span>
                      <span
                        title={stepVerify.summary}
                        style={{
                          color: cssVar('text-muted'),
                          fontSize: 10.5,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {stepVerify.summary}
                      </span>
                      <span style={{ flex: 1 }} />
                      <span
                        title={stepVerify.summary}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          height: 18,
                          padding: '0 5px',
                          borderRadius: 4,
                          fontSize: 9.5,
                          fontWeight: 700,
                          fontVariantNumeric: 'tabular-nums',
                          background:
                            stepVerify.iouPct >= 99.5
                              ? 'rgba(34, 197, 94, 0.14)'
                              : stepVerify.iouPct >= 95
                                ? 'rgba(245, 158, 11, 0.16)'
                                : 'rgba(239, 68, 68, 0.16)',
                          color:
                            stepVerify.iouPct >= 99.5
                              ? '#22c55e'
                              : stepVerify.iouPct >= 95
                                ? '#f59e0b'
                                : '#ef4444',
                          flex: 'none',
                        }}
                      >
                        {stepVerify.iouPct >= 99.95 ? '100%' : `${stepVerify.iouPct.toFixed(1)}%`}
                      </span>
                    </>
                  ) : null}
                </div>
              ) : null}
              {steps.length === 0 ? (
                <div style={{ padding: 10, fontSize: 11.5, color: cssVar('text-muted') }}>{t('paf.walker.noTimelineSteps')}</div>
              ) : null}
            </div>

            {!started ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                <ToolbarButton onClick={() => void startImport()} disabled={busy} primary title={t('paf.walker.startNewTitle')}>
                  {t('paf.walker.startNew')}
                </ToolbarButton>
                <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>
                  {t('paf.walker.createsNamed', { name: manifest.source.designName })}
                </span>
              </div>
            ) : null}
          </>
        ) : (
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              padding: 16,
              textAlign: 'center',
              border: `1px solid ${cssVar('border')}`,
              borderRadius: 7,
              background: cssVar('input-bg'),
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 600, color: cssVar('text') }}>{t('paf.walker.noDesignLoaded')}</div>
            <div style={{ fontSize: 11, color: cssVar('text-muted'), maxWidth: 360, lineHeight: 1.45 }}>
              {t('paf.walker.noDesignBefore')}
              <strong>{t('paf.walker.noDesignBtn')}</strong>
              {t('paf.walker.noDesignAfter')}
            </div>
            <ToolbarButton onClick={openLibrary} primary>
              <Boxes size={12} /> {t('paf.walker.openMyFusionLibrary')}
            </ToolbarButton>
          </div>
        )}

        {error ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '5px 8px',
              borderRadius: 6,
              background: cssVar('danger-soft'),
              border: `1px solid ${cssVar('danger-border')}`,
              color: cssVar('danger'),
              fontSize: 11,
              flex: 'none',
            }}
          >
            <span style={{ flex: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-word', userSelect: 'text' }}>
              {error}
            </span>
            <CopyButton
              id="error"
              text={[
                'Sketch Walker error',
                `Error: ${error}`,
                ...log.slice(0, 8).map((entry) => `${entry.level}: ${entry.title}${entry.detail ? ` — ${entry.detail}` : ''}`),
              ].join('\n')}
              copied={copied}
              copy={copy}
            />
          </div>
        ) : null}

        {manifest ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              padding: '5px 8px',
              borderRadius: 6,
              border: `1px solid ${finished ? 'rgba(34, 197, 94, 0.45)' : cssVar('border')}`,
              background: finished ? 'rgba(34, 197, 94, 0.10)' : cssVar('section-bg'),
              flex: 'none',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11,
                color: finished ? '#22c55e' : cssVar('text-secondary'),
                minWidth: 0,
              }}
            >
              {finished ? (
                <CheckCircle2 size={13} style={{ flex: 'none', color: '#22c55e' }} />
              ) : (
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    flex: 'none',
                    background: busy
                      ? cssVar('palette-analysis')
                      : hasError
                        ? cssVar('danger')
                        : issueSteps.length > 0
                          ? cssVar('palette-construction')
                          : '#22c55e',
                  }}
                />
              )}
              <span
                style={{
                  fontWeight: 700,
                  fontVariantNumeric: 'tabular-nums',
                  color: finished ? '#22c55e' : cssVar('text-primary'),
                  flex: 'none',
                }}
              >
                {finished
                  ? t('paf.walker.appliedSteps', { applied: appliedCount, total: steps.length })
                  : started
                    ? t('paf.walker.stepOfTotal', { step: Math.min(cursor + 1, steps.length), total: steps.length })
                    : t('paf.walker.zeroSteps', { total: steps.length })}
              </span>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>
                {busy
                  ? `· ${currentStep ? currentStep.label : t('paf.walker.updatingModel')}${kernelProgressDetail ? ` · ${kernelProgressDetail}` : ''}`
                  : finished
                    ? issueSteps.length === 0
                      ? t('paf.walker.finished')
                      : issueSteps.length === 1
                        ? t('paf.walker.finishedIssuesOne')
                        : t('paf.walker.finishedIssuesMany', { count: issueSteps.length })
                    : log.length > 0
                      ? `· ${log[0].title}${log[0].detail ? ` — ${log[0].detail}` : ''}`
                      : t('paf.walker.ready')}
              </span>
              {busy ? (
                <span
                  style={{
                    fontVariantNumeric: 'tabular-nums',
                    flex: 'none',
                    color: cssVar('palette-analysis'),
                    fontWeight: 600,
                    fontSize: 10.5,
                  }}
                >
                  {`${Math.round(Math.max(0.05, Math.min(1, kernelProgress || 0.1)) * 100)}%`}
                  {busyElapsedSec > 0 ? ` · ${busyElapsedSec}s` : ''}
                </span>
              ) : null}
            </div>
            <div
              style={{
                height: 4,
                borderRadius: 2,
                background: 'rgba(148, 163, 184, 0.2)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${
                    busy
                      ? Math.max(6, Math.min(100, Math.round((kernelProgress || 0.12) * 100)))
                      : steps.length > 0
                        ? Math.round((Math.min(cursor, steps.length) / steps.length) * 100)
                        : 0
                  }%`,
                  background: finished ? '#22c55e' : cssVar('palette-analysis'),
                  borderRadius: 2,
                  transition: 'width 200ms ease',
                }}
              />
            </div>
          </div>
        ) : null}
      </div>
    </ToolHudShell>
    {confirmUnlinkOpen && manifest ? (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('paf.walker.finishDialogAria')}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (e.target === e.currentTarget) setConfirmUnlinkOpen(false);
        }}
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 9999,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'rgba(0, 0, 0, 0.55)',
          backdropFilter: 'blur(3px)',
          padding: 16,
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 420,
            borderRadius: 12,
            background: cssVar('surface-raised'),
            border: `1px solid ${cssVar('border-strong')}`,
            boxShadow: '0 20px 50px rgba(0, 0, 0, 0.45)',
            padding: 18,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            color: cssVar('text'),
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Layers size={16} style={{ color: cssVar('accent'), flexShrink: 0 }} />
            <div style={{ fontSize: 14, fontWeight: 600 }}>{t('paf.walker.finishDialogTitle')}</div>
          </div>
          <div style={{ fontSize: 12.5, color: cssVar('text-muted'), lineHeight: 1.5 }}>
            {t('paf.walker.finishBodyBefore')}
            <strong style={{ color: cssVar('text') }}>{manifest.source.designName}</strong>
            {t('paf.walker.finishBodyAfter')}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <ToolbarButton onClick={() => setConfirmUnlinkOpen(false)}>{t('common.cancel')}</ToolbarButton>
            <ToolbarButton
              onClick={() => {
                setConfirmUnlinkOpen(false);
                closeWindow();
              }}
              title={t('paf.walker.keepInTrayTitle')}
            >
              {t('paf.walker.keepInTray')}
            </ToolbarButton>
            <ToolbarButton
              primary
              onClick={() => {
                setConfirmUnlinkOpen(false);
                forget();
              }}
              title={t('paf.walker.finishUnlinkTitle')}
            >
              {t('paf.walker.finishUnlink')}
            </ToolbarButton>
          </div>
        </div>
      </div>
    ) : null}
    </>
  );
}
