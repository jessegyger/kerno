/**
 * Lower-left AI chat. One button opens a floating window.
 * Drag the header to move it. Drag the corner to resize it.
 * Keys and models live in the app Settings dialog, not here.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Brain, Camera, Check, ChevronDown, ChevronUp, CircleStop, Copy, Crosshair, Eraser, ImagePlus, Minus, Settings2, Sparkles, X } from 'lucide-react';
import { useT } from '../../i18n';
import { useDocumentStore } from '../../core/commands/store';
import { useKernelStore } from '../../kernel/client';
import { useDesignStore } from '../../session/designStore';
import { useSelectionStore } from '../../session/selection';
import { useSketchStore } from '../../sketch/store';
import { captureAiViewport } from '../../viewport/thumbnailCapture';
import { browserBodyRows } from '../browserBodies';
import { useSettingsStore } from '../settingsStore';
import { cssVar } from '../theme';
import { Z_SURFACE_BASE, raiseSurface, releaseSurface, useSurfaceZIndex } from '../windowFocus';
import { useAiStore } from './aiStore';
import { mcpEndpointUrl, useMcpStore } from './mcpBridge';
import {
  MAX_AI_IMAGES,
  extractImageFiles,
  nextAiImageId,
  prepareImageBlob,
  providerSupportsImages,
  toImageDataUrl,
  type AiImageAttachment,
} from './images';
import { AI_PROVIDER_IDS, PROVIDER_LABEL, type AiProviderId } from './providers';
import { AI_THINKING_LEVELS, chatTarget, type AiThinkingLevel } from './settings';

const SHORT_THINKING_KEY: Record<
  AiThinkingLevel,
  | 'paf.aiChat.shortThinking.off'
  | 'paf.aiChat.shortThinking.minimal'
  | 'paf.aiChat.shortThinking.low'
  | 'paf.aiChat.shortThinking.medium'
  | 'paf.aiChat.shortThinking.high'
  | 'paf.aiChat.shortThinking.xhigh'
> = {
  off: 'paf.aiChat.shortThinking.off',
  minimal: 'paf.aiChat.shortThinking.minimal',
  low: 'paf.aiChat.shortThinking.low',
  medium: 'paf.aiChat.shortThinking.medium',
  high: 'paf.aiChat.shortThinking.high',
  xhigh: 'paf.aiChat.shortThinking.xhigh',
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
  for (const selector of ['[aria-label="CAD tools"]', '[aria-label="Designs"]', '[aria-label="Browser"]']) {
    const el = document.querySelector(selector);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    obstacles.push({ x: rect.left, y: rect.top, w: rect.width, h: rect.height });
  }
  return { width, height, timelineTop, obstacles };
}

export function AiChat() {
  const t = useT();
  const open = useAiStore((s) => s.open);
  const surfaceId = 'window:ai-chat';
  const surfaceZ = useSurfaceZIndex(surfaceId, Z_SURFACE_BASE + 20);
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
  const listed = useAiStore((s) => s.listed);
  const listNote = useAiStore((s) => s.listNote);
  const lines = useAiStore((s) => s.lines);
  const draft = useAiStore((s) => s.draft);
  const draftImages = useAiStore((s) => s.draftImages);
  const setChatMode = useAiStore((s) => s.setChatMode);
  const running = useAiStore((s) => s.running);
  const startedAt = useAiStore((s) => s.startedAt);
  const activity = useAiStore((s) => s.activity);
  const pills = useAiStore((s) => s.contextPills);
  const mcpEnabled = useMcpStore((s) => s.enabled);
  const mcpToken = useMcpStore((s) => s.token);
  const mcpStatus = useMcpStore((s) => s.status);
  const mcpUrl = mcpToken ? mcpEndpointUrl(mcpToken) : '';
  const [copiedMcpUrl, setCopiedMcpUrl] = useState(false);
  const copyMcpTimerRef = useRef<number | null>(null);
  const copyMcpUrl = () => {
    if (!mcpUrl) return;
    const markCopied = () => {
      setCopiedMcpUrl(true);
      if (copyMcpTimerRef.current) window.clearTimeout(copyMcpTimerRef.current);
      copyMcpTimerRef.current = window.setTimeout(() => setCopiedMcpUrl(false), 1800);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(mcpUrl).then(markCopied).catch(() => {
        const ta = document.createElement('textarea');
        ta.value = mcpUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); markCopied(); } catch { /* ignore */ }
        document.body.removeChild(ta);
      });
    } else {
      const ta = document.createElement('textarea');
      ta.value = mcpUrl;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); markCopied(); } catch { /* ignore */ }
      document.body.removeChild(ta);
    }
  };
  const mcpAgentListening = useMcpStore((s) => s.agentListening);
  const mcpAgentName = useMcpStore((s) => s.agentName);
  const mcpLastError = useMcpStore((s) => s.lastError);
  const mcpBusy = useMcpStore((s) => s.busy);
  const mcpWaiting = useMcpStore((s) => s.waitingForReply);
  const mcpActivity = useMcpStore((s) => s.activity);
  const mcpBusySince = useMcpStore((s) => s.busySince);
  const toggleOpen = useAiStore((s) => s.toggleOpen);
  const collapse = useAiStore((s) => s.collapse);
  const setDraft = useAiStore((s) => s.setDraft);
  const addDraftImages = useAiStore((s) => s.addDraftImages);
  const removeDraftImage = useAiStore((s) => s.removeDraftImage);
  const setContextPills = useAiStore((s) => s.setContextPills);
  const setPicking = useAiStore((s) => s.setPicking);
  const setProvider = useAiStore((s) => s.setProvider);
  const setModel = useAiStore((s) => s.setModel);
  const refreshModels = useAiStore((s) => s.refreshModels);
  const send = useAiStore((s) => s.send);
  const clearChat = useAiStore((s) => s.clearChat);
  const stop = useAiStore((s) => s.stop);
  const setThinking = useAiStore((s) => s.setThinking);
  const setThinkingLevel = useAiStore((s) => s.setThinkingLevel);
  const picking = settings.picking;
  const activeTarget = chatTarget(settings);
  const activeProvider: AiProviderId = activeTarget?.provider ?? settings.provider;
  const activeModel = settings.models[activeProvider]?.trim() ?? '';
  const configuredProviders = AI_PROVIDER_IDS.filter((id) => settings.keys[id].trim().length > 0);
  const mcpRelayConnected = mcpEnabled && mcpStatus === 'connected';
  const mcpAgentLive = mcpRelayConnected && (mcpAgentListening || mcpBusy);
  const usingMcp = mcpEnabled;
  const visionSupported = usingMcp || providerSupportsImages(activeProvider);
  const anyRunning = running || mcpBusy;
  const effectiveStartedAt = startedAt ?? mcpBusySince;
  const effectiveActivity = activity || mcpActivity || (mcpWaiting ? t('paf.aiChat.waitingMcp') : null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dragOver, setDragOver] = useState(false);
  const [capturingView, setCapturingView] = useState(false);
  const [attachNote, setAttachNote] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<AiImageAttachment | null>(null);
  const [dismissedPeek, setDismissedPeek] = useState(false);

  useEffect(() => {
    setDismissedPeek(false);
  }, [lines.length, anyRunning]);

  useEffect(() => {
    if (!attachNote) return;
    const id = window.setTimeout(() => setAttachNote(null), 3500);
    return () => window.clearTimeout(id);
  }, [attachNote]);

  useEffect(() => {
    if (!lightboxImage) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setLightboxImage(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxImage]);

  useEffect(() => {
    if (!open) return;
    const state = useAiStore.getState();
    for (const pid of AI_PROVIDER_IDS) {
      if (!state.settings.keys[pid].trim()) continue;
      if (state.listed[pid] === undefined && state.listNote[pid] !== 'Checking models…') {
        void refreshModels(pid);
      }
    }
  }, [open, activeProvider, refreshModels]);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target) || menuBtnRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [menuOpen]);

  useEffect(() => {
    if (!open) setMenuOpen(false);
  }, [open]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!anyRunning || effectiveStartedAt == null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [anyRunning, effectiveStartedAt]);
  const elapsed = anyRunning && effectiveStartedAt != null ? formatElapsed(now - effectiveStartedAt) : '';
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
    const observed = new Set<Element>();
    const observer = new ResizeObserver(read);
    const observeAll = () => {
      for (const el of [
        document.body,
        document.querySelector('[aria-label="Browser"]'),
        document.querySelector('[aria-label="CAD tools"]'),
        document.querySelector('[aria-label="Designs"]'),
        document.querySelector('[aria-label="Timeline"]'),
      ]) {
        if (el && !observed.has(el)) {
          observed.add(el);
          observer.observe(el);
        }
      }
    };
    observeAll();
    const mutation = new MutationObserver(() => {
      observeAll();
      read();
    });
    mutation.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', read);
    window.addEventListener('gcad:chrome', read);
    return () => {
      observer.disconnect();
      mutation.disconnect();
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
    const sync = () => {
      const doc = useDocumentStore.getState().document;
      const kernel = useKernelStore.getState();
      const bodyNames: Record<string, string> = {};
      for (const row of browserBodyRows(doc.bodies, kernel.solids, kernel.generation, doc.bodyOrder)) {
        bodyNames[row.id] = row.name;
      }
      setContextPills(pillsForComposer(useSelectionStore.getState().items, bodyNames));
    };
    sync();
    return useSelectionStore.subscribe(sync);
  }, [open, picking, setContextPills]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!open || !el || !stick.current) return;
    pinning.current = true;
    el.scrollTop = el.scrollHeight;
    pinning.current = false;
  }, [lines, effectiveActivity, open, anyRunning]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = '0px';
    const limit = open ? Math.max(30, Math.min(140, frame.h - 110)) : 140;
    const next = Math.min(limit, Math.max(30, field.scrollHeight));
    field.style.height = `${next}px`;
    field.style.overflowY = field.scrollHeight > limit ? 'auto' : 'hidden';
  }, [draft, open, frame.h]);

  const aiEnabled = settings.enabled || mcpEnabled;
  const designId = useDesignStore((s) => s.activeId);
  const drawerOpen = useDesignStore((s) => s.drawerOpen);
  const drawerWidth = useDesignStore((s) => s.drawerWidth);
  const sketchId = useSketchStore((s) => s.sketchId);
  const drawerBump = drawerOpen && chrome.width - drawerWidth >= 380 ? drawerWidth : 0;
  const rawButton = placeAiSparkle(chrome.timelineTop);
  let buttonX = rawButton.x + drawerBump;
  for (const obs of chrome.obstacles) {
    if (
      obs.y + obs.h > rawButton.y - 4 &&
      obs.y < rawButton.y + rawButton.h + 4 &&
      obs.x < buttonX + rawButton.w &&
      obs.x + obs.w > buttonX
    ) {
      buttonX = Math.max(buttonX, Math.ceil(obs.x + obs.w + 8));
    }
  }
  const button = {
    ...rawButton,
    x: Math.min(buttonX, Math.max(8, chrome.width - rawButton.w - 8)),
  };
  const reply = open || dismissedPeek ? '' : mcpBusy && effectiveActivity ? effectiveActivity : peekReply(lines);
  const closed = open ? null : placeAiClosed(button, chrome.width, { reply: reply.length > 0, working: anyRunning });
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
      10 + drawerBump,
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
      if (lightboxImage) setLightboxImage(null);
      else if (menuOpen) setMenuOpen(false);
      else collapse();
    }
  };

  const dragFrame = (
    event: ReactPointerEvent,
    mode: 'move' | 'resize',
    edges: { right: boolean; bottom: boolean } = { right: true, bottom: true },
  ) => {
    if (mode === 'move' && (event.target as HTMLElement).closest('button, select, input')) return;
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

  const attachImageBlobs = async (blobs: Blob[]) => {
    if (blobs.length === 0) return;
    const currentCount = useAiStore.getState().draftImages.length;
    const remaining = Math.max(0, MAX_AI_IMAGES - currentCount);
    if (remaining <= 0) {
      setAttachNote(t('paf.aiChat.upToImages', { max: MAX_AI_IMAGES }));
      return;
    }
    const batch = blobs.slice(0, remaining);
    const prepared: AiImageAttachment[] = [];
    for (const blob of batch) {
      try {
        const name = blob instanceof File ? blob.name : undefined;
        prepared.push(await prepareImageBlob(blob, name));
      } catch {
        setAttachNote(t('paf.aiChat.readImageErr'));
      }
    }
    if (prepared.length > 0) {
      addDraftImages(prepared);
      if (blobs.length > remaining) {
        setAttachNote(t('paf.aiChat.keptImages', { count: prepared.length, max: MAX_AI_IMAGES }));
      }
      inputRef.current?.focus();
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = extractImageFiles(event.target.files);
    event.target.value = '';
    if (files.length > 0) void attachImageBlobs(files);
  };

  const handlePaste = (event: ClipboardEvent<HTMLElement>) => {
    const files = extractImageFiles(event.clipboardData?.items ?? event.clipboardData?.files ?? null);
    if (files.length === 0) return;
    event.preventDefault();
    void attachImageBlobs(files);
  };

  const hasDraggedFiles = (dt: DataTransfer | null): boolean =>
    Boolean(dt && Array.from(dt.types).includes('Files'));

  const handleDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragOver(true);
  };

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    if (!hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const files = extractImageFiles(event.dataTransfer.items ?? event.dataTransfer.files);
    if (files.length === 0) {
      setAttachNote(t('paf.aiChat.dropImageErr'));
      return;
    }
    void attachImageBlobs(files);
  };

  const captureCurrentViewport = async () => {
    if (capturingView || running) return;
    if (useAiStore.getState().draftImages.length >= MAX_AI_IMAGES) {
      setAttachNote(t('paf.aiChat.upToImages', { max: MAX_AI_IMAGES }));
      return;
    }
    setCapturingView(true);
    try {
      const snap = await captureAiViewport('current');
      if (!snap) {
        setAttachNote(t('paf.aiChat.viewportCaptureUnavail'));
        return;
      }
      addDraftImages([
        {
          id: nextAiImageId(),
          mimeType: snap.mimeType,
          data: snap.data,
          width: snap.width,
          height: snap.height,
          name: 'viewport.jpg',
        },
      ]);
      inputRef.current?.focus();
    } finally {
      setCapturingView(false);
    }
  };

  const mcpCannotSend = usingMcp && !mcpAgentLive;
  const canSend = !mcpCannotSend && (draft.trim().length > 0 || draftImages.length > 0);
  const imagesFull = draftImages.length >= MAX_AI_IMAGES;

  if (!aiEnabled) return null;

  return (
    <>
      <style>{`
        @keyframes gcad-kernel-spin { to { transform: rotate(360deg); } }
        @keyframes gcad-ai-pulse { 0%, 100% { transform: scale(1); opacity: 0.55; } 50% { transform: scale(1.16); opacity: 1; } }
        @keyframes gcad-ai-mcp-ring {
          0%, 100% { box-shadow: 0 0 0 1px rgba(34, 197, 94, 0.45), 0 0 8px rgba(34, 197, 94, 0.25); }
          50% { box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.65), 0 0 16px rgba(34, 197, 94, 0.5); }
        }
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
      {!open && anyRunning && closed?.timer && (
        <div role="timer" aria-label={t('paf.aiChat.elapsedAria', { elapsed })} style={closedChip(closed.timer)}>
          {elapsed}
        </div>
      )}
      {!open && (running || mcpWaiting) && closed?.stop && (
        <button type="button" aria-label={t('paf.aiChat.stop')} title={t('paf.aiChat.stop')} onClick={() => stop()} style={closedStop(closed.stop)}>
          <CircleStop size={15} />
        </button>
      )}
      {!open && (
        <button
          type="button"
          aria-label={mcpAgentLive ? t('paf.aiChat.chatAriaMcp') : t('paf.aiChat.chatAria')}
          title={
            mcpBusy
              ? effectiveActivity ?? t('paf.aiChat.mcpWorkingTitle')
              : mcpAgentLive
                ? mcpAgentName
                  ? t('paf.aiChat.mcpListeningNamedTitle', { name: mcpAgentName })
                  : t('paf.aiChat.mcpListeningTitle')
                : mcpRelayConnected
                  ? t('paf.aiChat.mcpReadyTitle')
                  : t('paf.aiChat.chatAria')
          }
          onClick={() => {
            setDismissedPeek(false);
            toggleOpen();
          }}
          style={{
            ...launcherStyle(spark),
            ...(mcpAgentLive
              ? {
                  color: '#22c55e',
                  borderColor: 'rgba(34, 197, 94, 0.65)',
                  boxShadow: '0 0 0 1px rgba(34, 197, 94, 0.25), 0 4px 12px rgba(0, 0, 0, 0.28)',
                }
              : {}),
            ...(anyRunning
              ? {
                  animation: mcpAgentLive
                    ? 'gcad-ai-mcp-ring 1.3s ease-in-out infinite'
                    : 'gcad-ai-pulse 1.4s ease-in-out infinite',
                }
              : {}),
          }}
        >
          <span
            style={{
              display: 'inline-flex',
              ...(anyRunning ? { animation: 'gcad-ai-pulse 1.3s ease-in-out infinite' } : {}),
            }}
          >
            <Sparkles size={16} />
          </span>
        </button>
      )}
      {open && (
        <section
          aria-label={t('paf.aiChat.chatAria')}
          onKeyDown={onPanelKey}
          onPaste={handlePaste}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onPointerDownCapture={raiseAi}
          style={{
            ...panelStyle(frame),
            zIndex: surfaceZ,
            ...(dragOver ? { borderColor: cssVar('accent') } : {}),
          }}
        >
          {dragOver && (
            <div aria-hidden style={dropOverlay}>
              <div style={dropBadge}>
                <ImagePlus size={16} />
                <span>{t('paf.aiChat.dropBadge', { max: MAX_AI_IMAGES })}</span>
              </div>
            </div>
          )}
          <header
            onPointerDown={(event) => dragFrame(event, 'move')}
            style={headerStyle}
            title={t('paf.aiChat.dragToMove')}
          >
            <span
              style={{
                ...(anyRunning ? sparkPulse : sparkIdle),
                ...(mcpAgentLive ? { color: '#22c55e' } : {}),
              }}
              aria-hidden
            >
              <Sparkles size={13} />
            </span>
            {usingMcp ? (
              <div
                style={mcpHeaderBanner}
                title={
                  mcpBusy
                    ? effectiveActivity ?? t('paf.aiChat.mcpWorkingTitle')
                    : mcpAgentLive
                      ? mcpAgentName
                        ? t('paf.aiChat.mcpBannerNamedTitle', { name: mcpAgentName })
                        : t('paf.aiChat.mcpBannerListeningTitle')
                      : mcpRelayConnected
                        ? t('paf.aiChat.mcpBannerReadyTitle')
                        : t('paf.aiChat.mcpBannerConnectingTitle')
                }
              >
                <span style={mcpHeaderTitle}>{t('paf.aiChat.mcpLive')}</span>
                <span
                  style={{
                    ...mcpStatusPill,
                    ...(mcpAgentLive
                      ? {
                          color: '#22c55e',
                          borderColor: 'rgba(34, 197, 94, 0.45)',
                          background: 'rgba(34, 197, 94, 0.12)',
                        }
                      : mcpStatus === 'error'
                        ? {
                            color: '#ef4444',
                            borderColor: 'rgba(239, 68, 68, 0.45)',
                            background: 'rgba(239, 68, 68, 0.12)',
                          }
                        : {
                            color: '#eab308',
                            borderColor: 'rgba(234, 179, 8, 0.4)',
                            background: 'rgba(234, 179, 8, 0.1)',
                          }),
                  }}
                >
                  <span
                    aria-hidden
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: mcpAgentLive ? '#22c55e' : mcpStatus === 'error' ? '#ef4444' : '#eab308',
                    }}
                  />
                  {mcpBusy
                    ? t('paf.aiChat.working')
                    : mcpAgentLive
                      ? t('paf.aiChat.listening')
                      : mcpStatus === 'error'
                        ? t('paf.aiChat.attention')
                        : mcpRelayConnected
                          ? t('paf.aiChat.noAgent')
                          : t('paf.aiChat.connecting')}
                </span>
              </div>
            ) : (
              <>
                {(() => {
                  const providersToShow = configuredProviders.length > 0 ? configuredProviders : [activeProvider];
                  const multi = providersToShow.length > 1;
                  const optionsFor = (pid: AiProviderId): string[] => {
                    const raw = listed[pid] ?? [];
                    const saved = settings.models[pid]?.trim() ?? '';
                    if (saved && !raw.includes(saved)) return [saved, ...raw];
                    return raw;
                  };
                  const activeOpts = optionsFor(activeProvider);
                  const isLoading = listNote[activeProvider] === 'Checking models…';
                  const hasAnyOption = providersToShow.some((pid) => optionsFor(pid).length > 0);
                  const selectValue = multi
                    ? `${activeProvider}::${activeModel || activeOpts[0] || ''}`
                    : activeModel || activeOpts[0] || '';
                  return (
                    <select
                      aria-label={t('paf.aiChat.aiModelAria')}
                      title={
                        activeModel
                          ? `${PROVIDER_LABEL[activeProvider]} · ${activeModel}`
                          : t('paf.aiChat.selectProviderModel', { provider: PROVIDER_LABEL[activeProvider] })
                      }
                      disabled={running || !hasAnyOption}
                      value={selectValue}
                      onPointerDown={(event) => event.stopPropagation()}
                      onChange={(event) => {
                        const val = event.target.value;
                        if (!val) return;
                        setChatMode('provider');
                        if (multi) {
                          const sep = val.indexOf('::');
                          if (sep <= 0) return;
                          const pid = val.slice(0, sep) as AiProviderId;
                          const mid = val.slice(sep + 2);
                          if (pid !== settings.provider) setProvider(pid);
                          if (mid) setModel(pid, mid);
                        } else {
                          setModel(activeProvider, val);
                        }
                      }}
                      style={headerModelSelect}
                    >
                      {!hasAnyOption ? (
                        <option value="">
                          {isLoading
                            ? t('paf.aiChat.loadingModels')
                            : t('paf.aiChat.providerNoModel', { provider: PROVIDER_LABEL[activeProvider] })}
                        </option>
                      ) : multi ? (
                        <>
                          {activeOpts.length === 0 && (
                            <option value={`${activeProvider}::`} disabled>
                              {isLoading
                                ? t('paf.aiChat.loadingProvider', { provider: PROVIDER_LABEL[activeProvider] })
                                : t('paf.aiChat.providerNoModel', { provider: PROVIDER_LABEL[activeProvider] })}
                            </option>
                          )}
                          {providersToShow.map((pid) => {
                            const opts = optionsFor(pid);
                            if (opts.length === 0) return null;
                            return (
                              <optgroup key={pid} label={PROVIDER_LABEL[pid]}>
                                {opts.map((id) => (
                                  <option key={`${pid}::${id}`} value={`${pid}::${id}`}>
                                    {id}
                                  </option>
                                ))}
                              </optgroup>
                            );
                          })}
                        </>
                      ) : (
                        activeOpts.map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))
                      )}
                    </select>
                  );
                })()}
                <select
                  aria-label={t('paf.ai.thinkingLevel')}
                  title={t('paf.ai.thinkingLevel')}
                  value={settings.thinkingLevel}
                  onPointerDown={(event) => event.stopPropagation()}
                  onChange={(event) => setThinkingLevel(event.target.value as AiThinkingLevel)}
                  style={{
                    ...thinkingSelect,
                    height: 24,
                    color: settings.thinking ? cssVar('accent') : cssVar('text-muted'),
                  }}
                >
                  {AI_THINKING_LEVELS.map((level) => (
                    <option key={level} value={level}>
                      {t(SHORT_THINKING_KEY[level])}
                    </option>
                  ))}
                </select>
              </>
            )}
            {elapsed && (
              <span role="timer" aria-label={t('paf.aiChat.elapsedAria', { elapsed })} style={headerElapsed}>
                {elapsed}
              </span>
            )}
            <button
              ref={menuBtnRef}
              type="button"
              aria-label={t('paf.aiChat.optionsAria')}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              title={t('paf.aiChat.optionsTitle')}
              onClick={() => setMenuOpen((v) => !v)}
              style={{
                ...iconBtn,
                color: menuOpen ? cssVar('accent') : cssVar('text'),
                background: menuOpen ? `color-mix(in srgb, ${cssVar('accent')} 14%, transparent)` : 'transparent',
              }}
            >
              <Settings2 size={14} />
            </button>
            <button
              type="button"
              aria-label={t('paf.aiChat.minimizeAria')}
              title={t('paf.aiChat.minimizeTitle')}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                setMenuOpen(false);
                setDismissedPeek(false);
                collapse();
              }}
              style={iconBtn}
            >
              <Minus size={13} />
            </button>
            <button
              type="button"
              aria-label={t('paf.aiChat.closeAria')}
              title={t('common.close')}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                setMenuOpen(false);
                setDismissedPeek(true);
                collapse();
              }}
              style={iconBtn}
            >
              <X size={14} />
            </button>
          </header>
          {menuOpen && (
            <div ref={menuRef} role="menu" aria-label={t('paf.aiChat.optionsAria')} style={headerMenu}>
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={picking}
                onClick={() => setPicking(!picking)}
                style={menuRowBtn}
              >
                <Crosshair size={13} style={{ color: picking ? cssVar('accent') : cssVar('text-muted'), flexShrink: 0 }} />
                <span style={{ flex: 1, textAlign: 'left' }}>{t('paf.aiChat.pickObjects')}</span>
                <span style={menuBadge(picking)}>{picking ? t('common.on') : t('common.off')}</span>
              </button>
              {!usingMcp && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={settings.thinking}
                  onClick={() => setThinking(!settings.thinking)}
                  style={menuRowBtn}
                >
                  <Brain size={13} style={{ color: settings.thinking ? cssVar('accent') : cssVar('text-muted'), flexShrink: 0 }} />
                  <span style={{ flex: 1, textAlign: 'left' }}>{t('paf.aiChat.thinking')}</span>
                  <span style={menuBadge(settings.thinking)}>{settings.thinking ? t('common.on') : t('common.off')}</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                disabled={running}
                onClick={() => {
                  clearChat();
                  useSelectionStore.getState().clear();
                  setMenuOpen(false);
                }}
                style={{ ...menuRowBtn, opacity: running ? 0.45 : 1 }}
              >
                <Eraser size={13} style={{ color: cssVar('text-muted'), flexShrink: 0 }} />
                <span style={{ flex: 1, textAlign: 'left' }}>{t('paf.aiChat.clearChat')}</span>
              </button>
              <div style={menuDivider} />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  useSettingsStore.getState().openSettings('ai');
                }}
                style={menuRowBtn}
              >
                <Settings2 size={13} style={{ color: cssVar('text-muted'), flexShrink: 0 }} />
                <span style={{ flex: 1, textAlign: 'left' }}>{t('paf.aiChat.aiSettings')}</span>
              </button>
            </div>
          )}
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
                    {line.images && line.images.length > 0 && (
                      <div style={bubbleImageRow}>
                        {line.images.map((img) => (
                          <button
                            key={img.id}
                            type="button"
                            title={
                              img.name
                                ? t('paf.aiChat.imgEnlargeNamed', {
                                    name: img.name,
                                    w: img.width ?? '',
                                    h: img.height ?? '',
                                  })
                                : t('paf.aiChat.clickEnlarge')
                            }
                            onClick={() => setLightboxImage(img)}
                            style={bubbleImageBtn}
                          >
                            <img src={toImageDataUrl(img)} alt={img.name ?? t('paf.aiChat.attachedRefAlt')} style={bubbleImageImg} />
                          </button>
                        ))}
                      </div>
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
                !effectiveActivity &&
                (!lastLine || lastLine.role === 'user' || (!lastLine.thinking && !lastLine.text));
              if (!waitingForReply) return null;
              return (
                <div style={assistantRow}>
                  <div role="status" aria-label={t('paf.aiChat.waitingModelAria')} style={activityBubble}>
                    <span style={spinner} />
                  </div>
                </div>
              );
            })()}
            {effectiveActivity && (
              <div style={assistantRow}>
                <div role="status" style={activityBubble}>
                  <span style={spinner} />
                  <span>{effectiveActivity}</span>
                </div>
              </div>
            )}
          </div>
          <form
            style={composer}
            onSubmit={(event) => {
              event.preventDefault();
              if (canSend) void send();
            }}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={handleFileChange}
              style={{ display: 'none' }}
            />
            {pills.length > 0 && (
              <div style={pillBar}>
                {pills.map((pill) => (
                  <span key={pillKey(pill)} style={pillChrome(pill.kind)}>
                    {displayPill(pill)}
                    <button
                      type="button"
                      aria-label={t('paf.aiChat.removeItem', { name: displayPill(pill) })}
                      onClick={() => removePill(pill)}
                      style={pillRemove}
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {draftImages.length > 0 && (
              <div style={draftImageStrip}>
                {draftImages.map((img) => (
                  <div key={img.id} style={draftImageThumb}>
                    <button
                      type="button"
                      title={
                        img.name
                          ? t('paf.aiChat.imgPreviewNamed', {
                              name: img.name,
                              w: img.width ?? '',
                              h: img.height ?? '',
                            })
                          : t('paf.aiChat.clickPreview')
                      }
                      onClick={() => setLightboxImage(img)}
                      style={draftImagePreviewBtn}
                    >
                      <img src={toImageDataUrl(img)} alt={img.name ?? t('paf.aiChat.refImageAlt')} style={draftImageImg} />
                    </button>
                    <button
                      type="button"
                      aria-label={t('paf.aiChat.removeItem', { name: img.name ?? 'image' })}
                      title={t('paf.aiChat.removeImage')}
                      onClick={() => removeDraftImage(img.id)}
                      style={draftImageRemove}
                    >
                      <X size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {draftImages.length > 0 && !visionSupported && (
              <div role="status" style={visionWarning}>
                {t('paf.aiChat.textOnlyWarn', { provider: PROVIDER_LABEL[activeProvider] })}
              </div>
            )}
            {usingMcp && !mcpAgentLive && (
              <div role="status" style={mcpStatusBox}>
                <div style={{ ...visionWarning, flex: 1, minWidth: 0 }}>
                  {mcpStatus === 'error'
                    ? mcpLastError ?? t('paf.aiChat.mcpErrFallback')
                    : mcpRelayConnected
                      ? t('paf.aiChat.mcpNoAgent')
                      : t('paf.aiChat.mcpConnectingRelay')}
                </div>
                {mcpUrl && (
                  <button
                    type="button"
                    onClick={copyMcpUrl}
                    title={t('paf.aiChat.copyMcpUrlTitle')}
                    aria-label={t('paf.aiChat.copyMcpToken')}
                    style={mcpCopyBtn(copiedMcpUrl)}
                  >
                    {copiedMcpUrl ? <Check size={11} /> : <Copy size={11} />}
                    <span>{copiedMcpUrl ? t('common.copied') : t('paf.aiChat.copyMcpToken')}</span>
                  </button>
                )}
              </div>
            )}
            {attachNote && (
              <div role="status" style={attachNoteStyle}>
                {attachNote}
              </div>
            )}
            <div style={composerRow}>
              <button
                type="button"
                aria-label={t('paf.aiChat.attachImageAria')}
                title={
                  imagesFull
                    ? t('paf.aiChat.limitImagesTitle', { max: MAX_AI_IMAGES })
                    : t('paf.aiChat.attachImageTitle')
                }
                disabled={running || imagesFull}
                onClick={() => fileInputRef.current?.click()}
                style={{ ...composerIconBtn, opacity: running || imagesFull ? 0.45 : 1 }}
              >
                <ImagePlus size={14} />
              </button>
              <button
                type="button"
                aria-label={t('paf.aiChat.captureViewportAria')}
                title={
                  imagesFull
                    ? t('paf.aiChat.limitImagesTitle', { max: MAX_AI_IMAGES })
                    : t('paf.aiChat.captureViewportTitle')
                }
                disabled={running || capturingView || imagesFull}
                onClick={() => void captureCurrentViewport()}
                style={{ ...composerIconBtn, opacity: running || capturingView || imagesFull ? 0.45 : 1 }}
              >
                <Camera size={14} />
              </button>
              <textarea
                ref={inputRef}
                className="gcad-scroll"
                aria-label={t('paf.aiChat.messageAria')}
                rows={1}
                value={draft}
                placeholder={
                  usingMcp
                    ? mcpAgentLive
                      ? t('paf.aiChat.placeholderMcpLive')
                      : t('paf.aiChat.placeholderMcpWait')
                    : t('paf.aiChat.placeholderAsk')
                }
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    if (canSend) void send();
                  }
                }}
                style={textareaStyle}
              />
              {running || mcpWaiting ? (
                <button type="button" aria-label={t('paf.aiChat.stop')} title={t('paf.aiChat.stop')} onClick={() => stop()} style={stopActionBtn}>
                  <CircleStop size={14} />
                </button>
              ) : (
                <button
                  type="submit"
                  aria-label={t('paf.aiChat.send')}
                  disabled={!canSend}
                  style={{ ...sendBtn, opacity: canSend ? 1 : 0.45, cursor: canSend ? 'pointer' : 'default' }}
                >
                  {t('paf.aiChat.send')}
                </button>
              )}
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
            aria-label={t('paf.aiChat.resizeAria')}
            title={t('paf.aiChat.dragResizeTitle')}
            onPointerDown={(event) => dragFrame(event, 'resize', { right: true, bottom: true })}
            style={resizeHandle}
          >
            <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden>
              <path d="M10.5 2 L2 10.5 M10.5 6 L6 10.5 M10.5 9.5 L9.5 10.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          </div>
        </section>
      )}
      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('paf.aiChat.imagePreviewAria')}
          onClick={() => setLightboxImage(null)}
          style={lightboxBackdrop}
        >
          <div onClick={(event) => event.stopPropagation()} style={lightboxCard}>
            <div style={lightboxHeader}>
              <span style={lightboxTitle}>
                {lightboxImage.name ?? t('paf.aiChat.refImageAlt')} · {lightboxImage.width}×{lightboxImage.height}
              </span>
              <button
                type="button"
                aria-label={t('paf.aiChat.closePreviewAria')}
                onClick={() => setLightboxImage(null)}
                style={iconBtn}
              >
                <X size={15} />
              </button>
            </div>
            <img
              src={toImageDataUrl(lightboxImage)}
              alt={lightboxImage.name ?? t('paf.aiChat.refImageAlt')}
              style={lightboxImg}
            />
          </div>
        </div>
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
  const t = useT();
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
          {live ? t('paf.aiChat.thinkingLive') : t('paf.aiChat.thinking')}
        </span>
        {long && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? t('paf.aiChat.collapseThinking') : t('paf.aiChat.expandThinking')}
            onClick={() => setOpen((value) => !value)}
            style={thinkingToggle}
          >
            <ChevronDown size={14} style={{ transform: open ? 'rotate(180deg)' : undefined }} />
          </button>
        )}
      </div>
      <div
        ref={bodyRef}
        className="gcad-scroll"
        onScroll={open ? onBodyScroll : undefined}
        style={!long ? thinkingFull : open ? thinkingOpen : thinkingClamp}
      >
        <div>{text}</div>
      </div>
      {open && long && atBottom && (
        <button type="button" aria-label={t('paf.aiChat.collapseThinking')} onClick={() => setOpen(false)} style={thinkingFooter}>
          <ChevronUp size={14} />
        </button>
      )}
    </div>
  );
}

function pillChrome(kind: AiPill['kind']): CSSProperties {
  const tone =
    kind === 'body' || kind === 'face'
      ? cssVar('palette-solid')
      : kind === 'edge'
        ? cssVar('palette-construction')
        : cssVar('palette-sketch');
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
  if (pill.kind === 'body') return `body:${pill.bodyId}`;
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
  fontSize: 11.5,
  fontVariantNumeric: 'tabular-nums',
  color: cssVar('text-muted'),
  flexShrink: 0,
};

const headerModelSelect: CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: 24,
  padding: '0 6px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 12,
  fontWeight: 500,
  textOverflow: 'ellipsis',
  overflow: 'hidden',
  cursor: 'pointer',
};

const mcpHeaderBanner: CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: 'flex',
  alignItems: 'center',
  gap: 7,
  overflow: 'hidden',
};

const mcpHeaderTitle: CSSProperties = {
  fontSize: 12.5,
  fontWeight: 600,
  color: cssVar('text'),
  letterSpacing: '0.01em',
  whiteSpace: 'nowrap',
};

const mcpStatusPill: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 20,
  padding: '0 7px',
  borderRadius: 999,
  border: `1px solid ${cssVar('border')}`,
  fontSize: 11,
  fontWeight: 600,
  whiteSpace: 'nowrap',
};

const stopActionBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 30,
  height: 30,
  padding: 0,
  borderRadius: 7,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  cursor: 'pointer',
  flexShrink: 0,
};

const headerMenu: CSSProperties = {
  position: 'absolute',
  top: 34,
  right: 6,
  minWidth: 190,
  padding: 4,
  borderRadius: 8,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('chrome'),
  boxShadow: cssVar('shadow'),
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  zIndex: 10,
};

const menuRowBtn: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  height: 28,
  padding: '0 8px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 12,
  cursor: 'pointer',
};

const menuDivider: CSSProperties = {
  height: 1,
  margin: '2px 4px',
  background: cssVar('border'),
};

function menuBadge(active: boolean): CSSProperties {
  return {
    fontSize: 10.5,
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: 999,
    background: active ? `color-mix(in srgb, ${cssVar('accent')} 18%, transparent)` : cssVar('section-bg'),
    color: active ? cssVar('accent') : cssVar('text-muted'),
  };
}

function closedChip(box: Box): CSSProperties {
  return {
    position: 'absolute',
    left: box.x,
    top: box.y,
    width: box.w,
    height: box.h,
    zIndex: Z_SURFACE_BASE - 2,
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
    zIndex: Z_SURFACE_BASE - 1,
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
    zIndex: Z_SURFACE_BASE - 2,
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
    zIndex: Z_SURFACE_BASE - 2,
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
  gap: 5,
  height: 34,
  padding: '0 5px 0 8px',
  borderBottom: `1px solid ${cssVar('border')}`,
  flex: 'none',
  zIndex: 2,
  cursor: 'grab',
  touchAction: 'none',
  userSelect: 'none',
};

const edgeRight: CSSProperties = {
  position: 'absolute',
  top: 34,
  right: 0,
  width: 8,
  bottom: 16,
  cursor: 'ew-resize',
  touchAction: 'none',
  zIndex: 2,
};

const edgeBottom: CSSProperties = {
  position: 'absolute',
  left: 0,
  right: 16,
  bottom: 0,
  height: 6,
  cursor: 'ns-resize',
  touchAction: 'none',
  zIndex: 2,
};

const resizeHandle: CSSProperties = {
  position: 'absolute',
  right: 2,
  bottom: 2,
  width: 16,
  height: 16,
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
  marginRight: 6,
  padding: '8px 4px 6px 8px',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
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
  gap: 4,
  flex: 'none',
  zIndex: 1,
  padding: '4px 16px 4px 6px',
  borderTop: `1px solid ${cssVar('border')}`,
};

const composerRow: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-end',
  gap: 5,
  width: '100%',
};

const thinkingSelect: CSSProperties = {
  height: 22,
  padding: '0 4px',
  borderRadius: 5,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  font: 'inherit',
  fontSize: 11,
  fontWeight: 500,
  cursor: 'pointer',
};

const textareaStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  boxSizing: 'border-box',
  resize: 'none',
  minHeight: 30,
  maxHeight: 140,
  overflow: 'hidden',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 12.5,
  lineHeight: 1.35,
  padding: '5px 8px',
  userSelect: 'text',
  WebkitUserSelect: 'text',
};

const sendBtn: CSSProperties = {
  height: 30,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('accent'),
  color: cssVar('accent-text'),
  font: 'inherit',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  flexShrink: 0,
};

const composerIconBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 30,
  padding: 0,
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  cursor: 'pointer',
  flexShrink: 0,
};

const draftImageStrip: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
  padding: '2px 0',
};

const draftImageThumb: CSSProperties = {
  position: 'relative',
  width: 48,
  height: 48,
  borderRadius: 6,
  overflow: 'hidden',
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('section-bg'),
  flexShrink: 0,
};

const draftImagePreviewBtn: CSSProperties = {
  display: 'block',
  width: '100%',
  height: '100%',
  padding: 0,
  border: 'none',
  background: 'transparent',
  cursor: 'pointer',
};

const draftImageImg: CSSProperties = {
  width: '100%',
  height: '100%',
  objectFit: 'cover',
  display: 'block',
};

const draftImageRemove: CSSProperties = {
  position: 'absolute',
  top: 2,
  right: 2,
  width: 16,
  height: 16,
  padding: 0,
  border: 'none',
  borderRadius: 999,
  background: 'rgba(15, 17, 21, 0.78)',
  color: '#ffffff',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

const bubbleImageRow: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
};

const bubbleImageBtn: CSSProperties = {
  padding: 0,
  border: `1px solid ${cssVar('border-strong')}`,
  borderRadius: 6,
  overflow: 'hidden',
  background: cssVar('chrome'),
  cursor: 'pointer',
  lineHeight: 0,
};

const bubbleImageImg: CSSProperties = {
  display: 'block',
  maxWidth: 112,
  maxHeight: 84,
  objectFit: 'cover',
};

const visionWarning: CSSProperties = {
  fontSize: 11,
  lineHeight: 1.35,
  color: cssVar('palette-construction'),
  padding: '2px 2px',
};

const mcpStatusBox: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
};

function mcpCopyBtn(copied: boolean): CSSProperties {
  return {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 20,
    padding: '0 7px',
    borderRadius: 4,
    border: `1px solid ${copied ? cssVar('accent-border') : cssVar('border')}`,
    background: copied ? cssVar('accent-soft') : cssVar('surface'),
    color: copied ? cssVar('accent') : cssVar('text'),
    fontSize: 10.5,
    fontWeight: 600,
    cursor: 'pointer',
  };
}

const attachNoteStyle: CSSProperties = {
  fontSize: 11,
  lineHeight: 1.35,
  color: cssVar('text-muted'),
  padding: '0 2px',
};

const dropOverlay: CSSProperties = {
  position: 'absolute',
  inset: 0,
  zIndex: 25,
  background: `color-mix(in srgb, ${cssVar('chrome')} 82%, transparent)`,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  pointerEvents: 'none',
};

const dropBadge: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  padding: '10px 14px',
  borderRadius: 10,
  border: `1.5px dashed ${cssVar('accent')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 12.5,
  fontWeight: 600,
  boxShadow: cssVar('shadow'),
};

const lightboxBackdrop: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 9999,
  background: 'rgba(10, 12, 16, 0.78)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 24,
};

const lightboxCard: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  maxWidth: '90vw',
  maxHeight: '90vh',
  borderRadius: 10,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('chrome'),
  boxShadow: cssVar('shadow'),
  overflow: 'hidden',
};

const lightboxHeader: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  padding: '6px 8px 6px 12px',
  borderBottom: `1px solid ${cssVar('border')}`,
};

const lightboxTitle: CSSProperties = {
  fontSize: 12,
  color: cssVar('text-muted'),
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};

const lightboxImg: CSSProperties = {
  display: 'block',
  maxWidth: '88vw',
  maxHeight: 'calc(88vh - 40px)',
  objectFit: 'contain',
};
