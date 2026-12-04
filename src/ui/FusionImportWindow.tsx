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
  CornerDownLeft,
  Layers,
  Maximize2,
  Minus,
  Play,
  SkipForward,
  Square,
} from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { useDesignStore } from '../session/designStore';
import { importReport, stepReport, useFusionImportStore, type ImportStep } from '../fusion/importSession';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { ToolHudShell } from './ToolHudShell';
import { cssVar } from './theme';

function statusColor(status: ImportStep['status']): string {
  if (status === 'error') return cssVar('danger');
  if (status === 'warning' || status === 'unsupported') return cssVar('palette-construction');
  if (status === 'applied') return cssVar('palette-solid');
  if (status === 'skipped') return cssVar('text-muted');
  return cssVar('text-disabled');
}

function statusLabel(status: ImportStep['status']): string {
  if (status === 'applied') return 'done';
  if (status === 'warning') return 'warn';
  if (status === 'error') return 'error';
  if (status === 'skipped') return 'skipped';
  if (status === 'unsupported') return 'no Kerno match';
  return 'next';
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
}: {
  id: string;
  text: string;
  copied: string | null;
  copy: (key: string, text: string) => void;
}) {
  const done = copied === id;
  const failed = copied === `failed:${id}`;
  return (
    <button
      type="button"
      title={failed ? 'Copy failed. Your browser blocked the clipboard.' : 'Copy for AI'}
      onClick={() => copy(id, text)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: 24,
        padding: '0 7px',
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
      {done ? 'Copied' : failed ? 'Copy failed' : 'Copy'}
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
  const bad = step.status === 'error' || step.status === 'warning' || step.status === 'unsupported';
  const copyable = bad || step.status === 'skipped';
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '22px 1fr auto',
        gap: 8,
        alignItems: 'start',
        padding: '4px 7px',
        borderRadius: 6,
        background: active ? cssVar('accent-soft') : 'transparent',
        border: `1px solid ${active ? cssVar('accent-border') : 'transparent'}`,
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 11.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {step.label}
          </span>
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
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingTop: 1 }}>
        {canJump && !isCurrentTip ? (
          <button
            type="button"
            onClick={onJump}
            title={`Jump timeline to ${step.label} (step ${step.index + 1})`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 3,
              height: 20,
              padding: '0 6px',
              borderRadius: 4,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('surface-raised'),
              color: cssVar('text-muted'),
              fontSize: 10,
              fontWeight: 600,
              cursor: 'pointer',
              flex: 'none',
            }}
          >
            <CornerDownLeft size={10} />
            Jump
          </button>
        ) : null}
        {copyable && step.message ? (
          <CopyButton
            id={`step-${step.index}`}
            text={stepReport(useFusionImportStore.getState(), step.index)}
            copied={copied}
            copy={copy}
          />
        ) : null}
        <span
          title={statusLabel(step.status)}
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
          {statusLabel(step.status)}
        </span>
      </div>
    </div>
  );
}

export function FusionImportWindow() {
  const activeDesignId = useDesignStore((s) => s.activeId);
  const docId = useDocumentStore((s) => s.document.id);

  const open = useFusionImportStore((s) => s.open);
  const minimized = useFusionImportStore((s) => s.minimized);
  const manifest = useFusionImportStore((s) => s.manifest);
  const steps = useFusionImportStore((s) => s.steps);
  const cursor = useFusionImportStore((s) => s.cursor);
  const started = useFusionImportStore((s) => s.started);
  const busy = useFusionImportStore((s) => s.busy);
  const error = useFusionImportStore((s) => s.error);
  const log = useFusionImportStore((s) => s.log);

  const openWindow = useFusionImportStore((s) => s.openWindow);
  const closeWindow = useFusionImportStore((s) => s.closeWindow);
  const minimizeWindow = useFusionImportStore((s) => s.minimizeWindow);
  const restoreWindow = useFusionImportStore((s) => s.restoreWindow);
  const startImport = useFusionImportStore((s) => s.startImport);
  const next = useFusionImportStore((s) => s.next);
  const prev = useFusionImportStore((s) => s.prev);
  const jumpTo = useFusionImportStore((s) => s.jumpTo);
  const skip = useFusionImportStore((s) => s.skip);
  const runAuto = useFusionImportStore((s) => s.runAuto);
  const stopAuto = useFusionImportStore((s) => s.stopAuto);
  const autoRunning = useFusionImportStore((s) => s.autoRunning);
  const startOver = useFusionImportStore((s) => s.startOver);
  const syncWithDesign = useFusionImportStore((s) => s.syncWithDesign);

  const [copied, copy] = useCopy();
  const [issuesOpen, setIssuesOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep Sketch Walker bound to the active design: restore on return/refresh,
  // and close when closing or switching away to a design without a saved walk.
  useEffect(() => {
    if (activeDesignId && docId !== activeDesignId) return;
    syncWithDesign(activeDesignId);
  }, [activeDesignId, docId, syncWithDesign]);

  // Keep the row being played in view.
  useEffect(() => {
    if (!open) return;
    const host = listRef.current;
    if (!host) return;
    const row = host.querySelector(`[data-step="${cursor}"]`) as HTMLElement | null;
    row?.scrollIntoView({ block: 'nearest' });
  }, [cursor, open]);

  const currentStep = steps[cursor];
  const finished = Boolean(manifest && started && steps.length > 0 && cursor >= steps.length);
  const appliedCount = steps.filter((s) => s.status === 'applied' || s.status === 'warning').length;
  const retry = currentStep?.status === 'error';
  const issueSteps = steps.filter(
    (s) => s.status === 'error' || s.status === 'warning' || s.status === 'unsupported' || s.status === 'skipped',
  );
  const title = manifest ? `Sketch Walker · ${manifest.source.designName}` : 'Sketch Walker';

  // When minimized (or closed while this design still has an active walk), show a compact 1-line
  // pill so you can always see status and reopen Sketch Walker in one click without restarting.
  if (!open || minimized) {
    if (!manifest) return null;
    return (
      <div
        style={{
          position: 'fixed',
          left: 12,
          bottom: 44,
          zIndex: 80,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          padding: '5px 10px',
          borderRadius: 8,
          background: cssVar('chrome'),
          border: `1px solid ${finished ? 'rgba(34, 197, 94, 0.5)' : cssVar('border-strong')}`,
          boxShadow: cssVar('shadow'),
          fontSize: 11.5,
          color: cssVar('text'),
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <Layers size={13} style={{ color: finished ? '#22c55e' : cssVar('palette-analysis'), flex: 'none' }} />
        <span style={{ fontWeight: 600 }}>{manifest.source.designName}</span>
        <span style={{ color: cssVar('text-muted'), fontVariantNumeric: 'tabular-nums' }}>
          {finished
            ? `Finished · ${appliedCount}/${steps.length}`
            : currentStep
              ? `Step ${cursor + 1}/${steps.length} · ${currentStep.label}`
              : `${cursor}/${steps.length}`}
        </span>
        {finished ? <CheckCircle2 size={13} style={{ color: '#22c55e', flex: 'none' }} /> : null}
        <button
          type="button"
          onClick={() => (open ? restoreWindow() : openWindow())}
          title="Expand Sketch Walker"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            height: 22,
            padding: '0 7px',
            borderRadius: 5,
            border: `1px solid ${cssVar('border')}`,
            background: cssVar('surface-raised'),
            color: cssVar('text'),
            fontSize: 11,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <Maximize2 size={11} />
          Open
        </button>
      </div>
    );
  }

  const openLibrary = () => {
    void useFusionLibraryStore.getState().openPage();
  };

  return (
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
      zIndex={80}
      independentPosition
      forceVertical
      onClose={closeWindow}
      closeLabel="Close Sketch Walker"
      closeTitle="Close Sketch Walker"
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
                title="Undo the last step"
              >
                <ChevronLeft size={12} /> Prev
              </ToolbarButton>
              <ToolbarButton
                onClick={() => void next()}
                disabled={busy || autoRunning || !started || !currentStep}
                primary={!autoRunning && started && Boolean(currentStep)}
                title={retry ? 'Run this step again' : 'Run the next Fusion step'}
              >
                <Play size={11} /> {retry ? 'Retry' : 'Next'}
              </ToolbarButton>
              {autoRunning ? (
                <ToolbarButton onClick={() => stopAuto()} title="Stop after this step">
                  <Square size={10} /> Stop
                </ToolbarButton>
              ) : (
                <ToolbarButton
                  onClick={() => void runAuto()}
                  disabled={busy || !started || !currentStep}
                  title="Apply steps until one fails"
                >
                  <Play size={11} /> Run
                </ToolbarButton>
              )}
              <ToolbarButton onClick={() => void skip()} disabled={busy || !started || !currentStep} title="Leave this step out">
                <SkipForward size={11} /> Skip
              </ToolbarButton>
              <ToolbarButton
                onClick={() => void startOver()}
                disabled={busy}
                title="Start again from step 1 in a brand new design. This one is left alone."
              >
                Start over
              </ToolbarButton>
              <span
                style={{
                  fontSize: 11,
                  color: cssVar('text-muted'),
                  fontVariantNumeric: 'tabular-nums',
                  paddingLeft: 2,
                }}
              >
                {started ? `${Math.min(cursor + 1, steps.length)} / ${steps.length}` : `${steps.length} steps`}
              </span>
              <span style={{ flex: 1 }} />
              {busy ? <span style={{ fontSize: 10.5, color: cssVar('palette-analysis') }}>working…</span> : null}
              <CopyButton
                id="report"
                text={importReport({ manifest, steps, cursor })}
                copied={copied}
                copy={copy}
              />
              <ToolbarButton onClick={openLibrary} title="Open My Fusion Library to pick another design">
                <Boxes size={11} /> Library
              </ToolbarButton>
              <ToolbarButton onClick={minimizeWindow} title="Minimize Sketch Walker to a 1-line bar">
                <Minus size={11} />
              </ToolbarButton>
            </div>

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
                    Warnings / Skipped ({issueSteps.length})
                  </span>
                  <span style={{ flex: 1 }} />
                  <span style={{ fontSize: 10, color: cssVar('text-muted'), fontWeight: 500 }}>
                    {issuesOpen ? 'Hide' : 'Expand to inspect & copy'}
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
                        active={step.index === cursor}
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
                    active={index === cursor}
                    canJump={started && !busy && !autoRunning}
                    isCurrentTip={index === cursor - 1}
                    onJump={() => void jumpTo(index)}
                    copied={copied}
                    copy={copy}
                  />
                </div>
              ))}
              {steps.length === 0 ? (
                <div style={{ padding: 10, fontSize: 11.5, color: cssVar('text-muted') }}>This design has no timeline steps.</div>
              ) : null}
            </div>

            {!started ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                <ToolbarButton onClick={() => void startImport()} disabled={busy} primary title="Make a new design and apply the parameters">
                  Start in a new design
                </ToolbarButton>
                <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>
                  Creates a new design named “{manifest.source.designName}”.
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
            <div style={{ fontSize: 12, fontWeight: 600, color: cssVar('text') }}>No design loaded</div>
            <div style={{ fontSize: 11, color: cssVar('text-muted'), maxWidth: 360, lineHeight: 1.45 }}>
              Select a design in My Fusion Library and click <strong>Open in Sketch Walker</strong> to rebuild its sketches and timeline step by step.
            </div>
            <ToolbarButton onClick={openLibrary} primary>
              <Boxes size={12} /> Open My Fusion Library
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

        {finished ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 8px',
              borderRadius: 6,
              background: 'rgba(34, 197, 94, 0.12)',
              border: '1px solid rgba(34, 197, 94, 0.45)',
              color: '#22c55e',
              fontSize: 11,
              fontWeight: 600,
              flex: 'none',
            }}
          >
            <CheckCircle2 size={13} style={{ flex: 'none' }} />
            <span>
              Finished · {appliedCount} / {steps.length} steps built
              {issueSteps.length > 0 ? ` (${issueSteps.length} warning${issueSteps.length === 1 ? '' : 's'} / skipped)` : ''}
            </span>
          </div>
        ) : log.length > 0 ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              flex: 'none',
              fontSize: 10.5,
              color: cssVar('text-muted'),
              overflow: 'hidden',
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                flex: 'none',
                background: log[0].level === 'error' ? cssVar('danger') : log[0].level === 'warn' ? cssVar('palette-construction') : cssVar('text-disabled'),
              }}
            />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{log[0].title}</span>
            {log[0].detail ? (
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>— {log[0].detail}</span>
            ) : null}
          </div>
        ) : null}
      </div>
    </ToolHudShell>
  );
}
