/**
 * Fusion Import window.
 *
 * A resizable panel that sits above the timeline, the way the Comparator does.
 * Top half: the Fusion bridge and the designs it can see. Once a design is exported:
 * one row per Fusion step, one button per step, and a copy button on anything that
 * went wrong so it can go straight into a chat.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  Copy,
  Minus,
  Play,
  RefreshCw,
  Search,
  SkipForward,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { clampChatFrame, type Box } from './ai/layout';
import { cssVar } from './theme';
import { hudCloseBtnStyle } from './hudStyles';
import { importReport, stepReport, useFusionImportStore, type ImportStep } from '../fusion/importSession';
import type { FusionDesignSummary } from '../fusion/bridge';

const MIN_W = 420;
const MIN_H = 220;

function chrome() {
  const width = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const height = typeof window === 'undefined' ? 800 : window.innerHeight;
  const timeline = document.querySelector('[aria-label="Timeline"]');
  const rect = timeline?.getBoundingClientRect();
  const timelineTop = rect && rect.top > 0 ? rect.top : height - 32;
  return { width, height, timelineTop };
}

function defaultFrame(): Box {
  const { width, timelineTop } = chrome();
  const w = Math.min(760, Math.max(MIN_W, width - 40));
  const h = Math.min(360, Math.max(MIN_H, timelineTop - 60));
  return clampChatFrame({ x: Math.round((width - w) / 2), y: timelineTop - h - 10, w, h }, width, window.innerHeight, timelineTop);
}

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
  if (status === 'unsupported') return 'no gcad match';
  return 'next';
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
    const done = () => {
      setCopied(key);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(null), 1400);
    };
    void navigator.clipboard?.writeText(text).then(done, () => setCopied('failed'));
  };
  return [copied, copy];
}

function CopyButton({ id, text, copied, copy }: { id: string; text: string; copied: string | null; copy: (key: string, text: string) => void }) {
  const done = copied === id;
  const failed = copied === 'failed';
  return (
    <button
      type="button"
      title={failed ? 'Copy failed. Your browser blocked the clipboard.' : 'Copy for AI'}
      onClick={() => copy(id, text)}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: 22,
        padding: '0 7px',
        borderRadius: 5,
        border: `1px solid ${done ? cssVar('accent-border') : cssVar('border')}`,
        background: done ? cssVar('accent-soft') : 'transparent',
        color: done ? cssVar('accent') : cssVar('text-muted'),
        fontSize: 10.5,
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

function Button({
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
        gap: 5,
        height: 26,
        padding: '0 10px',
        borderRadius: 5,
        border: `1px solid ${primary ? cssVar('accent') : cssVar('border')}`,
        background: primary ? cssVar('accent') : cssVar('section-bg'),
        color: primary ? cssVar('accent-text') : cssVar('text'),
        fontSize: 11.5,
        fontWeight: 600,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.45 : 1,
        whiteSpace: 'nowrap',
        flex: 'none',
      }}
    >
      {children}
    </button>
  );
}

function formatShortDate(raw?: string | null): string {
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function DesignRow({
  design,
  selected,
  onSelect,
  onOpen,
}: {
  design: FusionDesignSummary;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
}) {
  const createdLabel = formatShortDate(design.created);
  return (
    <button
      type="button"
      onClick={onSelect}
      onDoubleClick={onOpen}
      title={
        createdLabel
          ? `Click to select, double-click to import · Created ${createdLabel}`
          : 'Click to select, double-click to import'
      }
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        textAlign: 'left',
        padding: '5px 8px',
        borderRadius: 5,
        border: `1px solid ${selected ? cssVar('accent-border') : 'transparent'}`,
        background: selected ? cssVar('accent-soft') : 'transparent',
        color: cssVar('text'),
        fontSize: 12,
        cursor: 'pointer',
      }}
    >
      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{design.name}</span>
      {design.open ? (
        <span
          style={{
            fontSize: 9,
            fontWeight: 700,
            letterSpacing: '0.04em',
            textTransform: 'uppercase',
            padding: '1px 4px',
            borderRadius: 3,
            color: cssVar('palette-solid'),
            border: `1px solid ${cssVar('palette-solid')}`,
            flex: 'none',
          }}
        >
          open
        </span>
      ) : null}
      {createdLabel ? (
        <span
          style={{ fontSize: 10, color: cssVar('text-muted'), flex: 'none' }}
          title={`Created ${design.created}`}
        >
          Created {createdLabel}
        </span>
      ) : null}
      {design.project ? (
        <span style={{ fontSize: 10, color: cssVar('text-muted'), flex: 'none' }}>{design.project}</span>
      ) : null}
    </button>
  );
}

function StepRow({
  step,
  active,
  copied,
  copy,
}: {
  step: ImportStep;
  active: boolean;
  copied: string | null;
  copy: (key: string, text: string) => void;
}) {
  const bad = step.status === 'error' || step.status === 'warning' || step.status === 'unsupported';
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '22px 1fr auto',
        gap: 8,
        alignItems: 'start',
        padding: '4px 8px',
        borderRadius: 5,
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
          <span style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {step.label}
          </span>
          <span style={{ fontSize: 10, color: cssVar('text-muted'), flex: 'none' }}>{step.type}</span>
        </div>
        {step.message ? (
          <div
            style={{
              fontSize: 11,
              lineHeight: 1.35,
              marginTop: 2,
              color: bad ? statusColor(step.status) : cssVar('text-muted'),
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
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
        {bad && step.message ? (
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
  const open = useFusionImportStore((s) => s.open);
  const minimized = useFusionImportStore((s) => s.minimized);
  const bridgeUrl = useFusionImportStore((s) => s.bridgeUrl);
  const bridgeToken = useFusionImportStore((s) => s.bridgeToken);
  const bridge = useFusionImportStore((s) => s.bridge);
  const bridgeMessage = useFusionImportStore((s) => s.bridgeMessage);
  const designs = useFusionImportStore((s) => s.designs);
  const designsError = useFusionImportStore((s) => s.designsError);
  const designsTruncated = useFusionImportStore((s) => s.designsTruncated);
  const designsCached = useFusionImportStore((s) => s.designsCached);
  const loadingDesigns = useFusionImportStore((s) => s.loadingDesigns);
  const selectedId = useFusionImportStore((s) => s.selectedId);
  const job = useFusionImportStore((s) => s.job);
  const manifest = useFusionImportStore((s) => s.manifest);
  const steps = useFusionImportStore((s) => s.steps);
  const cursor = useFusionImportStore((s) => s.cursor);
  const started = useFusionImportStore((s) => s.started);
  const busy = useFusionImportStore((s) => s.busy);
  const error = useFusionImportStore((s) => s.error);
  const log = useFusionImportStore((s) => s.log);

  const closeWindow = useFusionImportStore((s) => s.closeWindow);
  const minimizeWindow = useFusionImportStore((s) => s.minimizeWindow);
  const restoreWindow = useFusionImportStore((s) => s.restoreWindow);
  const setBridgeUrl = useFusionImportStore((s) => s.setBridgeUrl);
  const setBridgeTokenValue = useFusionImportStore((s) => s.setBridgeTokenValue);
  const checkBridge = useFusionImportStore((s) => s.checkBridge);
  const loadDesigns = useFusionImportStore((s) => s.loadDesigns);
  const selectDesign = useFusionImportStore((s) => s.selectDesign);
  const exportSelected = useFusionImportStore((s) => s.exportSelected);
  const loadManifestText = useFusionImportStore((s) => s.loadManifestText);
  const startImport = useFusionImportStore((s) => s.startImport);
  const next = useFusionImportStore((s) => s.next);
  const prev = useFusionImportStore((s) => s.prev);
  const skip = useFusionImportStore((s) => s.skip);
  const runAuto = useFusionImportStore((s) => s.runAuto);
  const stopAuto = useFusionImportStore((s) => s.stopAuto);
  const autoRunning = useFusionImportStore((s) => s.autoRunning);
  const startOver = useFusionImportStore((s) => s.startOver);
  const clearManifest = useFusionImportStore((s) => s.clearManifest);
  const forget = useFusionImportStore((s) => s.forget);
  const saveManifestFile = useFusionImportStore((s) => s.saveManifestFile);

  const [frame, setFrame] = useState<Box>(defaultFrame);
  const [urlDraft, setUrlDraft] = useState(bridgeUrl);
  const [tokenDraft, setTokenDraft] = useState(bridgeToken);
  const [copied, copy] = useCopy();
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => setUrlDraft(bridgeUrl), [bridgeUrl]);

  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const view = chrome();
      setFrame((current) => clampChatFrame(current, view.width, view.height, view.timelineTop));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);

  // Keep the row being played in view.
  useEffect(() => {
    if (!open || minimized) return;
    const host = listRef.current;
    if (!host) return;
    const row = host.querySelector(`[data-step="${cursor}"]`) as HTMLElement | null;
    row?.scrollIntoView({ block: 'nearest' });
  }, [cursor, open, minimized]);

  const loading = useMemo(() => job?.state === 'running' || job?.state === 'queued', [job]);

  // A quiet pulse, so a click that takes a second does not look like a dead button.
  const [pulse, setPulse] = useState(false);
  useEffect(() => {
    if (!loading) {
      setPulse(false);
      return;
    }
    const id = window.setInterval(() => setPulse((value) => !value), 400);
    return () => window.clearInterval(id);
  }, [loading]);

  const selectedDesign = designs.find((design) => design.id === selectedId) ?? null;

  if (!open) return null;

  const dragFrame = (event: React.PointerEvent, mode: 'move' | 'resize', edges = { right: true, bottom: false }) => {
    if (mode === 'move' && (event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = frame;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const view = chrome();
      const nextFrame =
        mode === 'move'
          ? { ...origin, x: origin.x + dx, y: origin.y + dy }
          : {
              ...origin,
              w: Math.max(MIN_W, edges.right ? origin.w + dx : origin.w),
              h: origin.h,
            };
      setFrame(clampChatFrame(nextFrame, view.width, view.height, view.timelineTop));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // The panel is bottom-docked: its height comes from the top edge.
  const dragTop = (event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const origin = frame;
    const move = (ev: PointerEvent) => {
      const dy = ev.clientY - startY;
      const view = chrome();
      setFrame(
        clampChatFrame(
          { ...origin, y: origin.y + dy, h: Math.max(MIN_H, origin.h - dy) },
          view.width,
          view.height,
          view.timelineTop,
        ),
      );
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  if (minimized) {
    return (
      <div
        role="region"
        aria-label="Fusion Import minimized"
        style={{
          position: 'fixed',
          left: 12,
          top: Math.max(8, chrome().timelineTop - 46),
          height: 34,
          zIndex: 80,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '0 6px 0 9px',
          borderRadius: 9,
          background: cssVar('chrome'),
          border: `1px solid ${cssVar('border-strong')}`,
          boxShadow: cssVar('shadow'),
          color: cssVar('text'),
        }}
      >
        <button
          type="button"
          onClick={restoreWindow}
          style={{
            border: 'none',
            background: 'transparent',
            color: 'inherit',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: 0,
            cursor: 'pointer',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          <Upload size={13} color={cssVar('palette-analysis')} />
          {manifest ? `${manifest.source.designName} · ${cursor}/${steps.length}` : 'Fusion Import'}
        </button>
        <button type="button" aria-label="Close Fusion Import" onClick={closeWindow} style={{ ...hudCloseBtnStyle, width: 22, height: 22 }}>
          <X size={12} />
        </button>
      </div>
    );
  }

  const currentStep = steps[cursor];
  const retry = currentStep?.status === 'error';

  return (
    <section
      aria-label="Fusion Import"
      data-fusion-import-window="true"
      style={{
        position: 'fixed',
        left: frame.x,
        top: frame.y,
        width: frame.w,
        height: frame.h,
        zIndex: 80,
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 10,
        background: cssVar('surface-solid'),
        border: `1px solid ${cssVar('border-strong')}`,
        boxShadow: cssVar('shadow'),
        color: cssVar('text'),
        overflow: 'hidden',
      }}
    >
      {/* Top edge is the height handle, because the window is docked at the bottom. */}
      <div
        role="separator"
        aria-label="Resize height"
        onPointerDown={dragTop}
        style={{ position: 'absolute', top: 0, left: 10, right: 10, height: 6, cursor: 'ns-resize', zIndex: 6 }}
      />
      <div
        role="separator"
        aria-label="Resize width"
        onPointerDown={(event) => dragFrame(event, 'resize')}
        style={{ position: 'absolute', top: 10, right: 0, bottom: 10, width: 6, cursor: 'ew-resize', zIndex: 6 }}
      />

      <header
        onPointerDown={(event) => dragFrame(event, 'move')}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          height: 34,
          padding: '0 8px 0 10px',
          background: cssVar('chrome'),
          borderBottom: `1px solid ${cssVar('border-muted')}`,
          cursor: 'move',
          userSelect: 'none',
          flex: 'none',
        }}
      >
        <Upload size={14} color={cssVar('palette-analysis')} style={{ flex: 'none' }} />
        <strong style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap' }}>Fusion Import</strong>
        {manifest ? (
          <span
            style={{
              fontSize: 10.5,
              padding: '1px 5px',
              borderRadius: 4,
              background: cssVar('section-bg'),
              border: `1px solid ${cssVar('border')}`,
              color: cssVar('text-muted'),
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
            }}
            title={manifest.source.designName}
          >
            {manifest.source.designName}
          </span>
        ) : null}
        <span
          style={{
            width: 7,
            height: 7,
            borderRadius: 4,
            flex: 'none',
            background:
              bridge === 'online' ? cssVar('palette-solid') : bridge === 'offline' ? cssVar('danger') : cssVar('text-disabled'),
          }}
          title={bridgeMessage}
        />
        <span style={{ flex: 1 }} />
        <button
          type="button"
          aria-label="Minimize Fusion Import"
          title="Minimize"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={minimizeWindow}
          style={{ ...hudCloseBtnStyle, width: 24, height: 24 }}
        >
          <Minus size={13} />
        </button>
        <button
          type="button"
          aria-label="Close Fusion Import"
          title="Close"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={closeWindow}
          style={{ ...hudCloseBtnStyle, width: 24, height: 24 }}
        >
          <X size={13} />
        </button>
      </header>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: 8, gap: 8 }}>
        {/* Bridge */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
          <input
            value={urlDraft}
            onChange={(event) => setUrlDraft(event.target.value)}
            onBlur={() => setBridgeUrl(urlDraft)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              setBridgeUrl(urlDraft);
              void checkBridge();
            }}
            spellCheck={false}
            aria-label="Fusion bridge address"
            style={{
              width: 168,
              height: 26,
              padding: '0 8px',
              borderRadius: 5,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('input-bg'),
              color: cssVar('text'),
              fontSize: 11.5,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              flex: 'none',
            }}
          />
          <input
            value={tokenDraft}
            onChange={(event) => setTokenDraft(event.target.value)}
            onBlur={() => setBridgeTokenValue(tokenDraft)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              setBridgeTokenValue(tokenDraft);
              void checkBridge();
            }}
            spellCheck={false}
            placeholder="token from token.txt"
            aria-label="Fusion bridge token"
            title="The add-in writes this to token.txt in the FusionGcadBridge folder, and prints it in Fusion's Text Commands."
            style={{
              width: 150,
              height: 26,
              padding: '0 8px',
              borderRadius: 5,
              border: `1px solid ${tokenDraft ? cssVar('border') : cssVar('danger-border')}`,
              background: cssVar('input-bg'),
              color: cssVar('text'),
              fontSize: 11.5,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              flex: 'none',
            }}
          />
          <Button onClick={() => void checkBridge()} disabled={bridge === 'checking'} title="Ask the Fusion add-in whether it is running">
            <RefreshCw size={12} /> {bridge === 'checking' ? 'Checking…' : 'Connect'}
          </Button>
          <span
            style={{
              fontSize: 11,
              color: bridge === 'offline' ? cssVar('danger') : cssVar('text-muted'),
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
              flex: 1,
              userSelect: 'text',
            }}
            title={bridgeMessage}
          >
            {bridgeMessage}
          </span>
          {bridgeMessage !== 'Not checked yet.' ? (
            <CopyButton
              id="bridge"
              text={[
                'Fusion Import bridge',
                `Address: ${bridgeUrl}`,
                `State: ${bridge}`,
                `Message: ${bridgeMessage}`,
                ...log.slice(0, 6).map((entry) => `${entry.level}: ${entry.title}${entry.detail ? ` — ${entry.detail}` : ''}`),
              ].join('\n')}
              copied={copied}
              copy={copy}
            />
          ) : null}
        </div>

        {manifest ? (
          <>
            {/* Player */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 8px',
                borderRadius: 6,
                background: cssVar('section-bg'),
                border: `1px solid ${cssVar('border')}`,
                flex: 'none',
              }}
            >
              <Button
                onClick={() => void prev()}
                disabled={busy || !started || cursor === 0}
                title="Undo the last step"
              >
                <ChevronLeft size={13} /> Previous
              </Button>
              <Button
                onClick={() => void next()}
                disabled={busy || autoRunning || !started || !currentStep}
                title={retry ? 'Run this step again' : 'Run the next Fusion step'}
              >
                <Play size={12} /> {retry ? 'Retry' : 'Next'}
              </Button>
              {autoRunning ? (
                <Button onClick={() => stopAuto()} title="Stop after this step">
                  <Square size={11} /> Stop
                </Button>
              ) : (
                <Button
                  onClick={() => void runAuto()}
                  disabled={busy || !started || !currentStep}
                  title="Apply steps until one fails, so you do not have to press Next for each one"
                >
                  <Play size={12} /> Run
                </Button>
              )}
              <Button onClick={() => void skip()} disabled={busy || !started || !currentStep} title="Leave this step out">
                <SkipForward size={12} /> Skip
              </Button>
              <Button
                onClick={() => void startOver()}
                disabled={busy}
                title="Start again from step 1 in a brand new design. This one is left alone."
              >
                Start over
              </Button>
              <span style={{ fontSize: 11.5, color: cssVar('text-muted'), fontVariantNumeric: 'tabular-nums' }}>
                {started ? `${Math.min(cursor + 1, steps.length)} of ${steps.length}` : `${steps.length} steps`}
              </span>
              <span style={{ flex: 1 }} />
              {busy ? <span style={{ fontSize: 11, color: cssVar('accent') }}>working…</span> : null}
              <CopyButton
                id="report"
                text={importReport({ manifest, steps, cursor })}
                copied={copied}
                copy={copy}
              />
              <Button onClick={saveManifestFile} title="Save the exported manifest as a file">
                Save
              </Button>
              <Button onClick={clearManifest} title="Load a different design">
                Designs
              </Button>
              <Button onClick={forget} title="This design stops resuming this import">
                Forget
              </Button>
            </div>

            {/* Steps */}
            <div
              ref={listRef}
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                border: `1px solid ${cssVar('border')}`,
                borderRadius: 6,
                padding: 4,
              }}
            >
              {steps.map((step, index) => (
                <div key={`${step.stepId}-${index}`} data-step={index}>
                  <StepRow step={step} active={index === cursor} copied={copied} copy={copy} />
                </div>
              ))}
              {steps.length === 0 ? (
                <div style={{ padding: 10, fontSize: 11.5, color: cssVar('text-muted') }}>This design has no timeline steps.</div>
              ) : null}
            </div>

            {!started ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
                <Button onClick={() => void startImport()} disabled={busy} primary title="Make a new design and apply the parameters">
                  Start in a new design
                </Button>
                <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
                  This makes a new design named “{manifest.source.designName}”. Nothing is written to the part you have open.
                </span>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {/* Designs */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none', flexWrap: 'wrap' }}>
              <Button
                onClick={() => void loadDesigns()}
                disabled={loadingDesigns}
                title="Documents that are open in Fusion right now. This answers at once."
              >
                <RefreshCw size={12} /> {loadingDesigns ? 'Listing…' : 'Open designs'}
              </Button>
              <Button
                onClick={() => void loadDesigns({ hub: true, refresh: designsTruncated })}
                disabled={loadingDesigns}
                title="Also search your Fusion projects. This makes Fusion busy for a few seconds."
              >
                <Search size={12} /> {loadingDesigns ? 'Searching…' : designsTruncated ? 'Search more' : 'Search hub'}
              </Button>
              {designsCached ? (
                <span style={{ fontSize: 10.5, color: cssVar('text-muted'), flex: 'none' }} title="The hub was searched less than two minutes ago">
                  from the last search
                </span>
              ) : null}
              <span style={{ flex: 1 }} />
              <Button onClick={() => fileRef.current?.click()} title="Load a manifest JSON that was saved from Fusion">
                Open manifest file
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file) return;
                  void file.text().then((text) => loadManifestText(text));
                }}
              />
            </div>

            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                border: `1px solid ${cssVar('border')}`,
                borderRadius: 6,
                padding: 4,
              }}
            >
              {designs.length === 0 ? (
                <div style={{ padding: 10, fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.5 }}>
                  {designsError ? (
                    <>
                      <AlertTriangle size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                      {designsError}
                    </>
                  ) : (
                    <>
                      Nothing listed yet. Press <strong>Open designs</strong> for the documents open in Fusion, or{' '}
                      <strong>Search hub</strong> for everything in your projects. Only sketches, extrudes, fillets, and
                      chamfers come across.
                    </>
                  )}
                </div>
              ) : (
                designs.map((design) => (
                  <DesignRow
                    key={design.id}
                    design={design}
                    selected={design.id === selectedId}
                    onSelect={() => selectDesign(design.id)}
                    onOpen={() => {
                      selectDesign(design.id);
                      void exportSelected();
                    }}
                  />
                ))
              )}
            </div>

            {/* The one action. It used to be a small button pushed off the right edge. */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 6,
                background: cssVar('section-bg'),
                border: `1px solid ${cssVar('border')}`,
                flex: 'none',
              }}
            >
              <span style={{ fontSize: 11.5, color: cssVar('text-muted'), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {selectedDesign ? (
                  <>
                    Selected: <strong style={{ color: cssVar('text') }}>{selectedDesign.name}</strong>
                  </>
                ) : (
                  'Pick a design above.'
                )}
              </span>
              <span style={{ flex: 1 }} />
              {loading ? <span style={{ fontSize: 10.5, color: cssVar('accent') }}>{pulse ? '●' : '○'} reading the timeline…</span> : null}
              <Button
                onClick={() => void exportSelected()}
                disabled={busy || !selectedId}
                primary
                title="Walk this design's timeline in Fusion and send it here"
              >
                <Upload size={12} /> {loading ? 'Reading…' : 'Import this design'}
              </Button>
            </div>

            {error || designsError ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '5px 8px',
                  borderRadius: 5,
                  background: cssVar('danger-soft'),
                  border: `1px solid ${cssVar('danger-border')}`,
                  color: cssVar('danger'),
                  fontSize: 11,
                  flex: 'none',
                }}
              >
                <span style={{ flex: 1, whiteSpace: 'pre-wrap', wordBreak: 'break-word', userSelect: 'text' }}>
                  {error ?? designsError}
                </span>
                <CopyButton
                  id="error"
                  text={[
                    'Fusion Import error',
                    `Address: ${bridgeUrl}`,
                    `Bridge: ${bridge} — ${bridgeMessage}`,
                    `Error: ${error ?? designsError}`,
                    designsTruncated ? 'The hub listing stopped at its time budget; designs may be missing.' : '',
                    ...log.slice(0, 8).map((entry) => `${entry.level}: ${entry.title}${entry.detail ? ` — ${entry.detail}` : ''}`),
                  ]
                    .filter(Boolean)
                    .join('\n')}
                  copied={copied}
                  copy={copy}
                />
              </div>
            ) : null}
          </>
        )}

        {log.length > 0 ? (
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
    </section>
  );
}
