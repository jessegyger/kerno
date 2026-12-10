/**
 * Lower-left AI chat. One button opens a floating window.
 * Drag the header to move it. Drag the corner to resize it.
 * Keys and models live in the app Settings dialog, not here.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Brain, ChevronDown, ChevronUp, CircleStop, Crosshair, Eraser, Settings2, Sparkles, X } from 'lucide-react';
import { useDesignStore } from '../../session/designStore';
import { useSelectionStore } from '../../session/selection';
import { useSketchStore } from '../../sketch/store';
import { useSettingsStore } from '../settingsStore';
import { cssVar } from '../theme';
import { raiseSurface, releaseSurface, useSurfaceZIndex } from '../windowFocus';
import { useAiStore } from './aiStore';
import { AI_THINKING_LEVELS, type AiThinkingLevel } from './settings';

const SHORT_THINKING_LABEL: Record<AiThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Min',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'Max',
};
import {
  chatSticks,
  thinkingTailOffset,
  clampChatFrame,
  resizedChatFrame,
  formatElapsed,
  placeAiClosed,
  placeAiSparkle,
  placeAiError,
  placeAiPanel,
  type Box,
} from './layout';
import { peekReply } from './threads';
import { displayPill, pillsForComposer, samePill, selectionWithoutPill, type AiPill } from './pills';

function measureChrome(): { width: number; height: number; timelineTop: number; obstacles: Box[] } {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const timeline = document.querySelector('[aria-label="Timeline"]');
  const top = timeline?.getBoundingClientRect().top;
  const timelineTop = top && top > 0 ? top : height - 32;
  const obstacles: Box[] = [];
  for (const selector of ['[aria-label="Browser"]', '[aria-label="CAD tools"]', '[aria-label="Designs"]']) {
    const el = document.querySelector(selector);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    obstacles.push({ x: rect.left, y: rect.top, w: rect.width, h: rect.height });
  }
  return { width, height, timelineTop, obstacles };
}

export function AiChat() {
  const open = useAiStore((s) => s.open);
  const surfaceId = 'window:ai-chat';
  const surfaceZ = useSurfaceZIndex(surfaceId);
  const raiseAi = () => raiseSurface(surfaceId);
  useLayoutEffect(() => {
    if (!open) {
      releaseSurface(surfaceId);
      return;
    }
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [open, surfaceId]);
  const settings = useAiStore((s) => s.settings);
  const lines = useAiStore((s) => s.lines);
  const draft = useAiStore((s) => s.draft);
  const running = useAiStore((s) => s.running);
  const startedAt = useAiStore((s) => s.startedAt);
  const activity = useAiStore((s) => s.activity);
  const pills = useAiStore((s) => s.contextPills);
  const toggleOpen = useAiStore((s) => s.toggleOpen);
  const collapse = useAiStore((s) => s.collapse);
  const setDraft = useAiStore((s) => s.setDraft);
  const setContextPills = useAiStore((s) => s.setContextPills);
  const setPicking = useAiStore((s) => s.setPicking);
  const send = useAiStore((s) => s.send);
  const clearChat = useAiStore((s) => s.clearChat);
  const stop = useAiStore((s) => s.stop);
  const setThinking = useAiStore((s) => s.setThinking);
  const setThinkingLevel = useAiStore((s) => s.setThinkingLevel);
  const picking = settings.picking;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || startedAt == null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [running, startedAt]);
  const elapsed = running && startedAt != null ? formatElapsed(now - startedAt) : '';
  const liveThinkingId = liveThinkingLine(lines, running && !activity);
  const [chrome, setChrome] = useState(() =>
    typeof window === 'undefined'
      ? { width: 1280, height: 800, timelineTop: 768, obstacles: [] as Box[] }
      : measureChrome(),
  );
  const placed = useRef(false);
  const chromeRef = useRef(chrome);
  chromeRef.current = chrome;
  const [frame, setFrame] = useState<Box>(() =>
    placeAiPanel(
      typeof window === 'undefined' ? 1280 : window.innerWidth,
      typeof window === 'undefined' ? 768 : window.innerHeight - 32,
      [],
    ),
  );
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const pinning = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const read = () => setChrome(measureChrome());
    read();
    const observer = new ResizeObserver(read);
    observer.observe(document.body);
    window.addEventListener('resize', read);
    window.addEventListener('gcad:chrome', read);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', read);
      window.removeEventListener('gcad:chrome', read);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      placed.current = false;
      return;
    }
    if (placed.current) {
      setFrame((current) => clampChatFrame(current, chrome.width, chrome.height, chrome.timelineTop));
      return;
    }
    setFrame(placeAiPanel(chrome.width, chrome.timelineTop, chrome.obstacles));
  }, [open, chrome]);

  useEffect(() => {
    if (!open || !picking) return;
    const sync = () => setContextPills(pillsForComposer(useSelectionStore.getState().items));
    sync();
    return useSelectionStore.subscribe(sync);
  }, [open, picking, setContextPills]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!open || !el || !stick.current) return;
    pinning.current = true;
    el.scrollTop = el.scrollHeight;
    pinning.current = false;
  }, [lines, activity, open, running]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = '0px';
    const limit = open ? Math.max(36, Math.min(160, frame.h - 96)) : 160;
    const next = Math.min(limit, Math.max(36, field.scrollHeight));
    field.style.height = `${next}px`;
    field.style.overflowY = field.scrollHeight > limit ? 'auto' : 'hidden';
  }, [draft, open, frame.h]);

  const aiEnabled = settings.enabled;
  const designId = useDesignStore((s) => s.activeId);
  const drawerOpen = useDesignStore((s) => s.drawerOpen);
  const drawerWidth = useDesignStore((s) => s.drawerWidth);
  const sketchId = useSketchStore((s) => s.sketchId);
  const drawerBump = drawerOpen && chrome.width - drawerWidth >= 380 ? drawerWidth : 0;
  const rawButton = placeAiSparkle(chrome.timelineTop);
  const button = drawerBump > 0 ? { ...rawButton, x: rawButton.x + drawerBump } : rawButton;
  const reply = open ? '' : peekReply(lines);
  const closed = open ? null : placeAiClosed(button, chrome.width, { reply: reply.length > 0, working: running });
  const spark = closed?.button ?? button;
  const block = open ? frame : spark;

  useEffect(() => {
    const root = document.documentElement;
    if (!aiEnabled) {
      const bottom = Math.max(8, chrome.height - chrome.timelineTop + 8);
      root.style.setProperty('--gcad-ai-error-left', `${Math.round(10 + drawerBump)}px`);
      root.style.setProperty('--gcad-ai-error-bottom', `${Math.round(bottom)}px`);
      return () => {
        root.style.removeProperty('--gcad-ai-error-left');
        root.style.removeProperty('--gcad-ai-error-bottom');
      };
    }
    const error = placeAiError(
      block,
      chrome.width,
      chrome.height,
      chrome.timelineTop,
      !open && closed?.line && reply ? closed.line : null,
    );
    root.style.setProperty('--gcad-ai-error-left', `${Math.round(error.left)}px`);
    root.style.setProperty('--gcad-ai-error-bottom', `${Math.round(error.bottom)}px`);
    return () => {
      root.style.removeProperty('--gcad-ai-error-left');
      root.style.removeProperty('--gcad-ai-error-bottom');
    };
  }, [aiEnabled, drawerBump, block.x, block.y, block.w, block.h, chrome.width, chrome.height, chrome.timelineTop, open, reply, closed?.line?.x, closed?.line?.y, closed?.line?.w]);

  useEffect(() => {
    useAiStore.getState().bindChat(designId, sketchId);
  }, [designId, sketchId]);

  const removePill = (pill: AiPill) => {
    useSelectionStore.setState((state) => ({ items: selectionWithoutPill(state.items, pill) }));
    if (!picking) setContextPills(pills.filter((item) => !samePill(item, pill)));
  };

  const onPanelKey = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement | null;
    const field =
      !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
    if (!field || event.key === 'Enter' || event.key === 'Escape') event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      collapse();
    }
  };

  const dragFrame = (
    event: ReactPointerEvent,
    mode: 'move' | 'resize',
    edges: { right: boolean; bottom: boolean } = { right: true, bottom: true },
  ) => {
    if (mode === 'move' && (event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = frame;
    placed.current = true;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const view = chromeRef.current;
      const next =
        mode === 'move'
          ? clampChatFrame(
              { ...origin, x: origin.x + dx, y: origin.y + dy },
              view.width,
              view.height,
              view.timelineTop,
            )
          : resizedChatFrame(origin, dx, dy, view.width, view.height, edges, view.timelineTop);
      setFrame(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  if (!aiEnabled) return null;

  return (
    <>
      <style>{`
        @keyframes gcad-kernel-spin { to { transform: rotate(360deg); } }
        @keyframes gcad-ai-pulse { 0%, 100% { transform: scale(1); opacity: 0.45; } 50% { transform: scale(1.2); opacity: 1; } }
        @keyframes gcad-think-swipe {
          0% { transform: translateX(-130%); opacity: 0; }
          8% { opacity: 1; }
          24% { transform: translateX(340%); opacity: 0; }
          100% { transform: translateX(340%); opacity: 0; }
        }
        .gcad-think-swipe {
          position: absolute;
          top: 0;
          bottom: 0;
          left: 0;
          width: 42%;
          pointer-events: none;
          background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--gcad-palette-analysis) 55%, transparent), transparent);
          animation: gcad-think-swipe 4.8s ease-in-out infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .gcad-think-swipe { animation: none; }
        }
      `}</style>
      {!open && reply && closed?.line && closed.line.w > 24 && (
        <div aria-live="polite" style={peekStyle(closed.line)}>
          {reply}
        </div>
      )}
      {!open && running && closed?.timer && (
        <div role="timer" aria-label={`Elapsed ${elapsed}`} style={closedChip(closed.timer)}>
          {elapsed}
        </div>
      )}
      {!open && running && closed?.stop && (
        <button type="button" aria-label="Stop" title="Stop" onClick={() => stop()} style={closedStop(closed.stop)}>
          <CircleStop size={15} />
        </button>
      )}
      {!open && (
        <button
          type="button"
          aria-label="AI chat"
          title="AI chat"
          onClick={toggleOpen}
          style={{
            ...launcherStyle(spark),
            ...(running ? { animation: 'gcad-ai-pulse 1.4s ease-in-out infinite' } : {}),
          }}
        >
          <Sparkles size={16} />
        </button>
      )}
      {open && (
        <section
          aria-label="AI chat"
          onKeyDown={onPanelKey}
          onPointerDownCapture={raiseAi}
          style={{ ...panelStyle(frame), zIndex: surfaceZ }}
        >
          <header
            onPointerDown={(event) => dragFrame(event, 'move')}
            style={headerStyle}
            title="Drag to move"
          >
            <span style={running ? sparkPulse : sparkIdle} aria-hidden>
              <Sparkles size={14} />
            </span>
            <strong style={{ fontSize: 13, fontWeight: 600 }}>AI</strong>
            {elapsed && (
              <span role="timer" aria-label={`Elapsed ${elapsed}`} style={headerElapsed}>
                {elapsed}
              </span>
            )}
            <span style={{ flex: 1 }} />
            {running && (
              <button type="button" aria-label="Stop" title="Stop" onClick={() => stop()} style={stopBtn}>
                <CircleStop size={14} />
              </button>
            )}
            <button
              type="button"
              aria-label={settings.thinking ? 'Thinking on' : 'Thinking off'}
              aria-pressed={settings.thinking}
              title={settings.thinking ? `Thinking: ${SHORT_THINKING_LABEL[settings.thinkingLevel]}` : 'Thinking off'}
              onClick={() => setThinking(!settings.thinking)}
              style={{ ...iconBtn, color: settings.thinking ? cssVar('accent') : cssVar('text-muted') }}
            >
              <Brain size={14} />
            </button>
            <select
              aria-label="Thinking level"
              title="Thinking level"
              value={settings.thinkingLevel}
              onPointerDown={(event) => event.stopPropagation()}
              onChange={(event) => setThinkingLevel(event.target.value as AiThinkingLevel)}
              style={{
                height: 22,
                padding: '0 4px',
                borderRadius: 5,
                border: `1px solid ${cssVar('border')}`,
                background: cssVar('input-bg'),
                color: settings.thinking ? cssVar('accent') : cssVar('text-muted'),
                fontSize: 11,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {AI_THINKING_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {SHORT_THINKING_LABEL[level]}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Clear chat"
              title="Clear this chat"
              disabled={running}
              onClick={() => {
                clearChat();
                useSelectionStore.getState().clear();
              }}
              style={{ ...iconBtn, opacity: running ? 0.4 : 1 }}
            >
              <Eraser size={14} />
            </button>
            <button
              type="button"
              aria-label="Pick faces, edges, and sketch lines"
              aria-pressed={picking}
              title="Pick faces, edges, and sketch lines. Shift or Ctrl adds. Drag to marquee."
              onClick={() => setPicking(!picking)}
              style={{ ...iconBtn, color: picking ? cssVar('accent') : cssVar('text-muted') }}
            >
              <Crosshair size={14} />
            </button>
            <button
              type="button"
              aria-label="AI settings"
              title="Settings"
              onClick={() => useSettingsStore.getState().openSettings('ai')}
              style={iconBtn}
            >
              <Settings2 size={14} />
            </button>
            <button type="button" aria-label="Close AI chat" title="Close" onClick={collapse} style={iconBtn}>
              <X size={14} />
            </button>
          </header>
          <div
            ref={scroller}
            className="gcad-scroll"
            aria-live="polite"
            onScroll={() => {
              if (pinning.current) return;
              const el = scroller.current;
              if (!el) return;
              stick.current = chatSticks(el.scrollTop, el.scrollHeight, el.clientHeight);
            }}
            style={messageScroll}
          >
            {lines.map((line) => {
              if (line.role === 'assistant' && !line.text && !line.thinking) return null;
              return (
                <div key={line.id} style={messageRow}>
                  <div style={line.role === 'user' ? userBubble : assistantBubble}>
                    {line.pills && line.pills.length > 0 && (
                      <span style={pillRow}>
                        {line.pills.map((pill) => (
                          <span key={pillKey(pill)} style={pillChrome(pill.kind)}>
                            {displayPill(pill)}
                          </span>
                        ))}
                      </span>
                    )}
                    {line.thinking ? <ThinkingBlock text={line.thinking} live={line.id === liveThinkingId} /> : null}
                    {line.text ? <span style={messageText}>{line.text}</span> : null}
                  </div>
                </div>
              );
            })}
            {(() => {
              const lastLine = lines[lines.length - 1];
              const waitingForReply =
                running &&
                !activity &&
                (!lastLine || lastLine.role === 'user' || (!lastLine.thinking && !lastLine.text));
              if (!waitingForReply) return null;
              return (
                <div style={assistantRow}>
                  <div role="status" aria-label="Waiting for the model" style={activityBubble}>
                    <span style={spinner} />
                  </div>
                </div>
              );
            })()}
            {activity && (
              <div style={assistantRow}>
                <div role="status" style={activityBubble}>
                  <span style={spinner} />
                  <span>{activity}</span>
                </div>
              </div>
            )}
          </div>
          <form
            style={composer}
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            {pills.length > 0 && (
              <div style={pillBar}>
                {pills.map((pill) => (
                  <span key={pillKey(pill)} style={pillChrome(pill.kind)}>
                    {displayPill(pill)}
                    <button
                      type="button"
                      aria-label={`Remove ${displayPill(pill)}`}
                      onClick={() => removePill(pill)}
                      style={pillRemove}
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div style={composerRow}>
            <textarea
              ref={inputRef}
              aria-label="Message"
              rows={1}
              value={draft}
              placeholder="Ask for a design or a change"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              style={textareaStyle}
            />
            <button type="submit" aria-label="Send" disabled={running || draft.trim().length === 0} style={sendBtn}>
              Send
            </button>
            </div>
          </form>
          <div
            aria-hidden
            onPointerDown={(event) => dragFrame(event, 'resize', { right: true, bottom: false })}
            style={edgeRight}
          />
          <div
            aria-hidden
            onPointerDown={(event) => dragFrame(event, 'resize', { right: false, bottom: true })}
            style={edgeBottom}
          />
          <div
            role="separator"
            aria-label="Resize AI chat"
            title="Drag to resize"
            onPointerDown={(event) => dragFrame(event, 'resize', { right: true, bottom: true })}
            style={resizeHandle}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
              <path d="M12 2 L2 12 M12 6 L6 12 M12 10 L10 12" fill="none" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </div>
        </section>
      )}
    </>
  );
}

function liveThinkingLine(lines: Array<{ id: string; role: string; text: string; thinking?: string }>, active: boolean): string | null {
  if (!active) return null;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line || line.role !== 'assistant') continue;
    return line.thinking && !line.text ? line.id : null;
  }
  return null;
}

function ThinkingBlock({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const long = text.split('\n').length > 5 || text.length > 240;

  useLayoutEffect(() => {
    const el = bodyRef.current;
    const inner = el?.firstElementChild;
    if (!el || !(inner instanceof HTMLElement)) return;
    if (!long || open) inner.style.transform = '';
    if (!long) return;
    if (!open) {
      pinned.current = true;
      const offset = thinkingTailOffset(inner.offsetHeight, el.clientHeight);
      inner.style.transform = offset > 0 ? `translateY(-${offset}px)` : '';
      return;
    }
    if (pinned.current) {
      el.scrollTop = el.scrollHeight;
      setAtBottom((current) => (current ? current : true));
    }
  }, [text, open, long]);

  const onBodyScroll = () => {
    const el = bodyRef.current;
    if (!el || !open) return;
    const next = chatSticks(el.scrollTop, el.scrollHeight, el.clientHeight);
    pinned.current = next;
    setAtBottom((current) => (current === next ? current : next));
  };

  return (
    <div style={thinkingBlock}>
      <div style={thinkingTitleRow}>
        {live && <span aria-hidden className="gcad-think-swipe" />}
        <span style={thinkingTitle}>
          {live && <span aria-hidden style={thinkingSpinner} />}
          {live ? 'Thinking…' : 'Thinking'}
        </span>
        {long && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? 'Collapse thinking' : 'Expand thinking'}
            onClick={() => setOpen((value) => !value)}
            style={thinkingToggle}
          >
            <ChevronDown size={14} style={{ transform: open ? 'rotate(180deg)' : undefined }} />
          </button>
        )}
      </div>
      <div
        ref={bodyRef}
        onScroll={open ? onBodyScroll : undefined}
        style={!long ? thinkingFull : open ? thinkingOpen : thinkingClamp}
      >
        <div>{text}</div>
      </div>
      {open && long && atBottom && (
        <button type="button" aria-label="Collapse thinking" onClick={() => setOpen(false)} style={thinkingFooter}>
          <ChevronUp size={14} />
        </button>
      )}
    </div>
  );
}

function pillChrome(kind: AiPill['kind']): CSSProperties {
  const tone =
    kind === 'face' ? cssVar('palette-solid') : kind === 'edge' ? cssVar('palette-construction') : cssVar('palette-sketch');
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    maxWidth: '100%',
    height: 22,
    padding: '0 6px',
    borderRadius: 999,
    border: `1px solid color-mix(in srgb, ${tone} 50%, transparent)`,
    background: `color-mix(in srgb, ${tone} 16%, transparent)`,
    color: tone,
    fontSize: 11,
    lineHeight: 1,
  };
}

function pillKey(pill: AiPill): string {
  if (pill.kind === 'face') return `face:${pill.bodyId}:${pill.faceName}:${pill.token ?? ''}`;
  if (pill.kind === 'edge') return `edge:${pill.bodyId}:${pill.edgeName}`;
  return `line:${pill.sketchId}:${pill.lineId}`;
}

const sparkIdle: CSSProperties = {
  display: 'inline-flex',
};

const sparkPulse: CSSProperties = {
  display: 'inline-flex',
  animation: 'gcad-ai-pulse 1.4s ease-in-out infinite',
};

const headerElapsed: CSSProperties = {
  fontSize: 12,
  fontVariantNumeric: 'tabular-nums',
  color: cssVar('text-muted'),
};

const stopBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 26,
  height: 26,
  padding: 0,
  borderRadius: 6,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  cursor: 'pointer',
};

function closedChip(box: Box): CSSProperties {
  return {
    position: 'absolute',
    left: box.x,
    top: box.y,
    width: box.w,
    height: box.h,
    zIndex: 206,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    background: cssVar('chrome'),
    color: cssVar('text'),
    border: `1px solid ${cssVar('border-strong')}`,
    boxShadow: cssVar('shadow'),
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    pointerEvents: 'none',
  };
}

function closedStop(box: Box): CSSProperties {
  return {
    ...closedChip(box),
    pointerEvents: 'auto',
    cursor: 'pointer',
    padding: 0,
    zIndex: 207,
  };
}

const iconBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 26,
  height: 26,
  padding: 0,
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: cssVar('text'),
  cursor: 'pointer',
};

function launcherStyle(box: Box): CSSProperties {
  return {
    position: 'absolute',
    left: box.x,
    top: box.y,
    width: box.w,
    height: box.h,
    zIndex: 206,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 0,
    borderRadius: 10,
    border: `1px solid ${cssVar('border-strong')}`,
    background: cssVar('chrome'),
    color: cssVar('text'),
    boxShadow: cssVar('shadow'),
    cursor: 'pointer',
  };
}

function panelStyle(box: Box): CSSProperties {
  return {
    position: 'absolute',
    left: box.x,
    top: box.y,
    width: box.w,
    height: box.h,
    zIndex: 70,
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    borderRadius: 12,
    border: `1px solid ${cssVar('border-strong')}`,
    background: cssVar('chrome'),
    color: cssVar('text'),
    boxShadow: cssVar('shadow'),
  };
}

function peekStyle(box: Box): CSSProperties {
  return {
    position: 'absolute',
    left: box.x,
    top: box.y,
    width: box.w,
    height: box.h,
    zIndex: 206,
    pointerEvents: 'none',
    display: 'block',
    lineHeight: `${box.h}px`,
    padding: '0 10px',
    borderRadius: 999,
    background: cssVar('chrome'),
    border: `1px solid ${cssVar('border')}`,
    boxShadow: cssVar('shadow'),
    color: cssVar('text'),
    fontSize: 12.5,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  };
}

const spinner: CSSProperties = {
  width: 11,
  height: 11,
  borderRadius: '50%',
  border: `2px solid ${cssVar('border-strong')}`,
  borderTopColor: cssVar('accent'),
  animation: 'gcad-kernel-spin 0.75s linear infinite',
  flexShrink: 0,
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  height: 36,
  padding: '0 6px 0 10px',
  borderBottom: `1px solid ${cssVar('border')}`,
  flex: 'none',
  zIndex: 2,
  cursor: 'grab',
  touchAction: 'none',
  userSelect: 'none',
};

const edgeRight: CSSProperties = {
  position: 'absolute',
  top: 36,
  right: 0,
  width: 8,
  bottom: 18,
  cursor: 'ew-resize',
  touchAction: 'none',
  zIndex: 2,
};

const edgeBottom: CSSProperties = {
  position: 'absolute',
  left: 0,
  right: 18,
  bottom: 0,
  height: 8,
  cursor: 'ns-resize',
  touchAction: 'none',
  zIndex: 2,
};

const resizeHandle: CSSProperties = {
  position: 'absolute',
  right: 2,
  bottom: 2,
  width: 22,
  height: 22,
  display: 'inline-flex',
  alignItems: 'flex-end',
  justifyContent: 'flex-end',
  color: cssVar('text-muted'),
  cursor: 'nwse-resize',
  touchAction: 'none',
  zIndex: 3,
};

const messageScroll: CSSProperties = {
  flex: 1,
  overflow: 'auto',
  marginRight: 12,
  padding: '10px 4px 8px 10px',
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  userSelect: 'text',
  WebkitUserSelect: 'text',
  minHeight: 0,
};

const messageRow: CSSProperties = {
  display: 'flex',
  width: '100%',
};

const assistantRow: CSSProperties = messageRow;

const userBubble: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '8px 10px',
  borderRadius: 8,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  gap: 6,
};

const assistantBubble: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '8px 10px',
  borderRadius: 8,
  background: 'transparent',
  color: cssVar('text'),
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  gap: 6,
};

const activityBubble: CSSProperties = {
  ...assistantBubble,
  flexDirection: 'row',
  alignItems: 'center',
  color: cssVar('text-muted'),
  fontSize: 12,
};

const messageText: CSSProperties = {
  fontSize: 12.5,
  lineHeight: 1.4,
  whiteSpace: 'pre-wrap',
  userSelect: 'text',
  WebkitUserSelect: 'text',
};

const thinkingBlock: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  padding: '6px 8px',
  borderRadius: 8,
  background: cssVar('section-bg'),
  border: `1px solid ${cssVar('border')}`,
};

const thinkingInk = cssVar('palette-analysis');
const thinkingTitleRow: CSSProperties = {
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  overflow: 'hidden',
  fontSize: 11,
  fontWeight: 600,
  color: thinkingInk,
};

const thinkingTitle: CSSProperties = {
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
};

const thinkingSpinner: CSSProperties = {
  width: 9,
  height: 9,
  borderRadius: '50%',
  border: `1.5px solid ${cssVar('border-strong')}`,
  borderTopColor: thinkingInk,
  animation: 'gcad-spin 0.8s linear infinite',
  flexShrink: 0,
};

const thinkingToggle: CSSProperties = {
  position: 'relative',
  border: 'none',
  background: 'transparent',
  color: thinkingInk,
  display: 'inline-flex',
  alignItems: 'center',
  cursor: 'pointer',
  padding: 0,
};

const thinkingFooter: CSSProperties = {
  alignSelf: 'center',
  border: 'none',
  background: 'transparent',
  color: thinkingInk,
  display: 'inline-flex',
  alignItems: 'center',
  cursor: 'pointer',
  padding: 0,
};

const thinkingFull: CSSProperties = {
  fontSize: 12.5,
  lineHeight: 1.45,
  color: cssVar('text-muted'),
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
};

const thinkingClamp: CSSProperties = {
  ...thinkingFull,
  maxHeight: 'calc(1.45em * 5)',
  overflow: 'hidden',
};

const thinkingOpen: CSSProperties = {
  ...thinkingFull,
  maxHeight: 240,
  overflow: 'auto',
};

const pillBar: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'flex-start',
  gap: 6,
  width: '100%',
  flex: 'none',
};

const pillRow: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
  width: '100%',
};

const pillRemove: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 16,
  height: 16,
  padding: 0,
  border: 'none',
  borderRadius: 999,
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
};

const composer: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  gap: 6,
  flex: 'none',
  zIndex: 1,
  padding: '8px 22px 12px 8px',
  borderTop: `1px solid ${cssVar('border')}`,
};

const composerRow: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-end',
  gap: 6,
  width: '100%',
};

const textareaStyle: CSSProperties = {
  flex: 1,
  resize: 'none',
  minHeight: 36,
  maxHeight: 160,
  overflow: 'hidden',
  borderRadius: 8,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 13,
  lineHeight: 1.35,
  padding: '6px 8px',
  userSelect: 'text',
  WebkitUserSelect: 'text',
};

const sendBtn: CSSProperties = {
  height: 32,
  padding: '0 10px',
  borderRadius: 8,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('accent'),
  color: cssVar('accent-text'),
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};
