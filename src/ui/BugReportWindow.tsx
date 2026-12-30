import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bug,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Film,
  FlaskConical,
  Inbox,
  Loader2,
  Lock,
  LogIn,
  MessageSquare,
  Monitor,
  Paperclip,
  Pen,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AdminTriagePanel } from '../cloud/adminBugsSlot';
import {
  BUG_DESCRIPTION_MAX_CHARS,
  BUG_KRNO_MAX_BYTES,
  BUG_MAX_SCREENSHOTS,
  BUG_MAX_VIDEOS,
  BUG_REPORT_CLOUD_ENABLED,
  BUG_SCREENSHOT_MAX_BYTES,
  BUG_VIDEO_MAX_BYTES,
  fetchMyBugReports,
  markMyBugReportsSeen,
  notifyBugReportSubmitted,
  submitBugFollowup,
  submitBugReport,
  type BugReportKind,
  type MyBugReportItem,
} from '../cloud/bugReport';
import { CLOUD_SYNC_BUILD_ENABLED, formatBytes } from '../cloud/plans';
import { useCloudStore } from '../cloud/cloudStore';
import { useDocumentStore } from '../core/commands/store';
import {
  collectBugDiagnostics,
  type BugDiagnosticsSnapshot,
} from '../core/diagnostics/bugLogs';
import { serializeGcad } from '../core/document/format';
import { sanitizeFileName } from '../core/io/fileActions';
import { t as i18nT, useT } from '../i18n';
import { useKernelStore } from '../kernel/client';
import { GEOMETRY_EPOCH } from '../kernel/geometryVersion';
import { usePerfLogStore } from '../session/perfLogStore';
import { useToolCoordinator } from '../session/toolCoordinator';
import { useSketchStore } from '../sketch/store';
import { captureAiViewport, captureLiveViewport } from '../viewport/thumbnailCapture';
import { APP_VERSION, KERNEL_VERSION } from './BuildStamp';
import { useBugReportStore } from './bugReportStore';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import { useThemeStore } from './themeStore';
import { useToolbarStore } from './toolbarStore';
import { useToastStore } from './Toast';
import { ToolHudShell } from './ToolHudShell';
import {
  bakeAnnotatedScreenshot,
  ScreenshotAnnotatorModal,
  type AnnotationStroke,
} from './ScreenshotAnnotatorModal';

interface CapturedScreenshot {
  id: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  dataBase64: string;
  dataUrl: string;
  /** Unannotated base image so users can re-open and continue editing/undoing strokes. */
  originalDataUrl: string;
  strokes: AnnotationStroke[];
  width: number;
  height: number;
  bytes: number;
  source: 'screen' | 'viewport' | 'paste' | 'upload';
}

interface CapturedVideo {
  id: string;
  mimeType: 'video/webm' | 'video/mp4' | 'video/quicktime';
  dataBase64: string;
  objectUrl: string;
  bytes: number;
  durationSec: number | null;
  source: 'tab' | 'canvas' | 'upload';
}

const MAX_SCREENSHOT_DIM = 1600;
const JPEG_QUALITY = 0.85;
const MAX_VIDEO_SECONDS = 15;
// ~1.8 Mbps keeps 15s clips around 2–3.4 MB (well under the 8 MB limit) while keeping UI text and 3D edges crisp
const VIDEO_BITRATE_BPS = 1_800_000;

let shotSeq = 0;
function nextShotId(): string {
  shotSeq += 1;
  return `shot_${Date.now()}_${shotSeq}`;
}

let vidSeq = 0;
function nextVideoId(): string {
  vidSeq += 1;
  return `vid_${Date.now()}_${vidSeq}`;
}

function waitFrames(count = 2): Promise<void> {
  return new Promise((resolve) => {
    let left = count;
    const tick = () => {
      left -= 1;
      if (left <= 0) {
        window.setTimeout(resolve, 45);
      } else {
        window.requestAnimationFrame(tick);
      }
    };
    window.requestAnimationFrame(tick);
  });
}

function estimateBase64Bytes(b64: string): number {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  return Math.floor((clean.length * 3) / 4);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file.'));
    reader.readAsDataURL(blob);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode image.'));
    img.src = src;
  });
}

function encodeCanvasToScreenshot(
  canvas: HTMLCanvasElement,
  sourceKind: CapturedScreenshot['source'],
): CapturedScreenshot | null {
  let quality = JPEG_QUALITY;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  let dataBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  let bytes = estimateBase64Bytes(dataBase64);

  while (bytes > BUG_SCREENSHOT_MAX_BYTES && quality > 0.35) {
    quality = Math.max(0.35, quality - 0.15);
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    dataBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    bytes = estimateBase64Bytes(dataBase64);
  }
  if (bytes > BUG_SCREENSHOT_MAX_BYTES) return null;

  return {
    id: nextShotId(),
    mimeType: 'image/jpeg',
    dataBase64,
    dataUrl,
    originalDataUrl: dataUrl,
    strokes: [],
    width: canvas.width,
    height: canvas.height,
    bytes,
    source: sourceKind,
  };
}

function reencodeSourceToJpeg(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  sourceKind: CapturedScreenshot['source'],
): CapturedScreenshot | null {
  if (srcW <= 0 || srcH <= 0) return null;
  const scale = Math.min(1, MAX_SCREENSHOT_DIM / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#101114';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0, w, h);
  return encodeCanvasToScreenshot(canvas, sourceKind);
}

async function captureImageBlobToScreenshot(
  blob: Blob,
  sourceKind: CapturedScreenshot['source'],
): Promise<CapturedScreenshot | null> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await loadImage(objectUrl);
    return reencodeSourceToJpeg(img, img.naturalWidth, img.naturalHeight, sourceKind);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Captures the ENTIRE Kerno screen — live 3D WebGL viewport (including 3D arrows/gizmos)
 * composited with the full HTML UI (toolbars, Browser, Timeline, active tool HUDs, live
 * distance/angle input values, error messages, and toasts) — on every device (iPad, iPhone,
 * Safari, Chrome, Edge, Firefox) with zero browser permission prompts.
 */
async function captureFullAppScreenshot(): Promise<CapturedScreenshot | null> {
  const winW = Math.max(1, Math.round(window.innerWidth));
  const winH = Math.max(1, Math.round(window.innerHeight));
  const scale = Math.min(window.devicePixelRatio || 1, MAX_SCREENSHOT_DIM / Math.max(winW, winH), 1.5);
  const outW = Math.max(1, Math.round(winW * scale));
  const outH = Math.max(1, Math.round(winH * scale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return null;

  // Base background matching active viewport theme
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--gcad-viewport-bg').trim() || '#101114';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, outW, outH);

  // Layer 1: Live 3D WebGL viewport WITH 3D gizmos/arrows/overlays at exact canvas rect
  const glCanvas = document.querySelector<HTMLCanvasElement>('[data-kerno-webgl-canvas="true"]');
  const glRect = glCanvas?.getBoundingClientRect();
  const live3d =
    (await captureLiveViewport({ includeOverlays: true, maxDim: MAX_SCREENSHOT_DIM })) ??
    (await captureAiViewport('current'));

  if (live3d) {
    try {
      const img = await loadImage(`data:${live3d.mimeType};base64,${live3d.data}`);
      if (glRect && glRect.width > 0 && glRect.height > 0) {
        ctx.drawImage(
          img,
          glRect.left * scale,
          glRect.top * scale,
          glRect.width * scale,
          glRect.height * scale,
        );
      } else {
        ctx.drawImage(img, 0, 0, outW, outH);
      }
    } catch {
      // Proceed to render UI overlay even if 3D decode failed
    }
  }

  // Layer 2: Full HTML UI (top ribbon / compact toolbar, Browser, Timeline, tool HUDs, live input text, errors)
  try {
    const { default: html2canvas } = await import('html2canvas-pro');
    const uiCanvas = await html2canvas(document.body, {
      backgroundColor: null,
      scale,
      width: winW,
      height: winH,
      windowWidth: winW,
      windowHeight: winH,
      x: window.scrollX,
      y: window.scrollY,
      logging: false,
      useCORS: true,
      allowTaint: false,
      ignoreElements: (el) => {
        if (!(el instanceof Element)) return false;
        if (el.hasAttribute('data-bug-report-ignore')) return true;
        const tag = el.tagName;
        if (tag === 'NOSCRIPT' || tag === 'SCRIPT' || tag === 'TEMPLATE') return true;
        return false;
      },
      onclone: (clonedDoc) => {
        // Remove <noscript> (which renders its raw fallback text at (0,0) in html2canvas's scriptless iframe)
        clonedDoc.querySelectorAll('noscript, script, template').forEach((n) => n.remove());
        const makeTransparent = (el: HTMLElement | null) => {
          if (!el) return;
          el.style.setProperty('background', 'transparent', 'important');
          el.style.setProperty('background-color', 'transparent', 'important');
          el.style.setProperty('background-image', 'none', 'important');
        };
        makeTransparent(clonedDoc.documentElement);
        makeTransparent(clonedDoc.body);
        const clonedGl = clonedDoc.querySelector<HTMLElement>('[data-kerno-webgl-canvas="true"]');
        if (clonedGl) {
          let ancestor: HTMLElement | null = clonedGl.parentElement;
          while (ancestor) {
            makeTransparent(ancestor);
            ancestor = ancestor.parentElement;
          }
          clonedGl.remove();
        } else {
          const root = clonedDoc.getElementById('root');
          makeTransparent(root);
          if (root?.firstElementChild instanceof HTMLElement) {
            makeTransparent(root.firstElementChild);
          }
        }
      },
    });
    ctx.drawImage(uiCanvas, 0, 0, outW, outH);
  } catch {
    // If DOM compositor fails unexpectedly and we have no 3D layer either, abort cleanly
    if (!live3d) return null;
  }

  return encodeCanvasToScreenshot(outCanvas, 'screen');
}

function pickSupportedVideoMime(): { recorderMime: string; uploadMime: 'video/webm' | 'video/mp4' } | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  const candidates: Array<{ recorderMime: string; uploadMime: 'video/webm' | 'video/mp4' }> = [
    { recorderMime: 'video/webm;codecs=vp8', uploadMime: 'video/webm' },
    { recorderMime: 'video/webm;codecs=vp9', uploadMime: 'video/webm' },
    { recorderMime: 'video/webm', uploadMime: 'video/webm' },
    { recorderMime: 'video/mp4;codecs=avc1.42E01E', uploadMime: 'video/mp4' },
    { recorderMime: 'video/mp4', uploadMime: 'video/mp4' },
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.recorderMime)) return c;
    } catch {
      // continue
    }
  }
  return null;
}

function buildDiagnosticsSnapshot(): BugDiagnosticsSnapshot {
  const doc = useDocumentStore.getState().document;
  const kernel = useKernelStore.getState();
  const perfEntries = usePerfLogStore.getState().entries;
  const activeTool = useToolCoordinator.getState().activeToolId;
  const sketchState = useSketchStore.getState();
  const featureById = new Map(doc.features.map((f) => [f.id, f]));
  const featureIssues = kernel.features
    .filter((f) => f.status === 'error' || f.status === 'warning')
    .map((f) => {
      const node = featureById.get(f.id);
      return {
        id: f.id,
        name: node?.name ?? f.id,
        type: node?.type ?? 'unknown',
        status: f.status,
        message: f.statusMessage,
      };
    });
  const sketchCount = doc.features.filter((f) => f.type === 'sketch').length;
  const activeSketchId = sketchState.sketchId ?? null;
  const settingsState = useSettingsStore.getState();
  const toolbarState = useToolbarStore.getState();
  const themeState = useThemeStore.getState();
  const navCfg = settingsState.navigation;
  const customKeybindings: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(toolbarState.keybindings ?? {})) {
    if (typeof v === 'string' && v.trim()) {
      customKeybindings[k] = v;
    } else if (Array.isArray(v) && v.length > 0) {
      customKeybindings[k] = v.filter((entry): entry is string => typeof entry === 'string');
    }
  }

  return collectBugDiagnostics({
    appVersion: APP_VERSION,
    kernelVersion: KERNEL_VERSION,
    geometryEpoch: GEOMETRY_EPOCH,
    designName: doc.name,
    featureCount: doc.features.length,
    bodyCount: kernel.solids.length,
    sketchCount,
    activeTool,
    kernelStatus: kernel.status,
    kernelError: kernel.errorMessage,
    kernelMemoryMb: kernel.memoryUsedMb > 0 ? kernel.memoryUsedMb : null,
    computeBackend: kernel.computeBackend,
    activeSketchId,
    featureIssues,
    recentPerf: perfEntries.slice(0, 12).map((e) => ({
      engine: e.engine,
      op: e.op,
      ms: e.ms,
      detail: e.detail,
    })),
    settings: {
      themeMode: themeState.mode,
      themeOverrideCount: Object.keys(themeState.overrides ?? {}).length,
      projection: settingsState.projection,
      displayUnit: settingsState.displayUnit,
      touchKeys: settingsState.touchKeys,
      quickActions: settingsState.quickActions,
      autoLookAtSketch: settingsState.autoLookAtSketch,
      showGroundGrid: settingsState.showGroundGrid,
      gridSnap: sketchState.gridSnap,
      workflowPreset: toolbarState.workflowPreset,
      toolbarButtonSize: toolbarState.buttonSize,
      toolbars: toolbarState.toolbars.slice(0, 10).map((tb) => ({
        id: tb.id,
        dock: tb.dock,
        orientation: tb.orientation,
        itemCount: tb.items.length,
      })),
      graphics: { ...settingsState.graphicsQuality },
      navigation: {
        preset: navCfg.preset,
        orbitMode: navCfg.orbitMode,
        orbit: navCfg.orbit,
        orbitAlt: navCfg.orbitAlt,
        pan: navCfg.pan,
        panAlt: navCfg.panAlt,
        dragZoom: navCfg.dragZoom,
        reverseZoom: navCfg.reverseZoom,
      },
      customKeybindings,
    },
  });
}

function downloadJsonFile(obj: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sourceLabel(src: CapturedScreenshot['source']): string {
  if (src === 'screen') return i18nT('ws.bug.sourceScreen');
  if (src === 'viewport') return i18nT('ws.bug.sourceViewport');
  if (src === 'paste') return i18nT('ws.bug.sourcePaste');
  return i18nT('ws.bug.sourceUpload');
}

function formatReportAge(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso.slice(0, 10);
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return i18nT('ws.bug.ageJustNow');
  const min = Math.floor(diffSec / 60);
  if (min < 60) return i18nT('ws.bug.ageMin', { n: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return i18nT('ws.bug.ageHr', { n: hr });
  const days = Math.floor(hr / 24);
  if (days < 14) return i18nT('ws.bug.ageDay', { n: days });
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return iso.slice(0, 10);
  }
}

export const BugReportWindow: React.FC = () => {
  const t = useT();
  const open = useBugReportStore((s) => s.open);
  const activeTab = useBugReportStore((s) => s.activeTab);
  const adminOpenCount = useBugReportStore((s) => s.adminOpenCount);
  const setActiveTab = useBugReportStore((s) => s.setActiveTab);
  const hiddenForCapture = useBugReportStore((s) => s.hiddenForCapture);
  const closeBugReport = useBugReportStore((s) => s.closeBugReport);
  const setHiddenForCapture = useBugReportStore((s) => s.setHiddenForCapture);

  const user = useCloudStore((s) => s.user);
  const openAuthModal = useCloudStore((s) => s.openAuthModal);
  const doc = useDocumentStore((s) => s.document);
  const showToast = useToastStore((s) => s.show);

  const [kind, setKind] = useState<BugReportKind>('bug');
  const [description, setDescription] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [attachKrno, setAttachKrno] = useState(false);
  const [allowPublicTest, setAllowPublicTest] = useState(false);
  const [screenshots, setScreenshots] = useState<CapturedScreenshot[]>([]);
  const [lightbox, setLightbox] = useState<{ list: 'main' | 'followup'; index: number } | null>(null);
  const [videos, setVideos] = useState<CapturedVideo[]>([]);
  const [recording, setRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [capturing, setCapturing] = useState<'screen' | 'viewport' | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [confirmNoKrno, setConfirmNoKrno] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [copiedDiag, setCopiedDiag] = useState(false);
  const [diagSnapshot, setDiagSnapshot] = useState<BugDiagnosticsSnapshot | null>(null);

  // My Reports state (cloud-only)
  const [myReports, setMyReports] = useState<MyBugReportItem[]>([]);
  const [myUnreadCount, setMyUnreadCount] = useState(0);
  const [loadingMine, setLoadingMine] = useState(false);
  const [myFilter, setMyFilter] = useState<'all' | 'open' | 'resolved'>('all');
  const [expandedReportId, setExpandedReportId] = useState<string | null>(null);
  const [highlightedUnreadIds, setHighlightedUnreadIds] = useState<Set<string>>(() => new Set());
  const [followupTargetId, setFollowupTargetId] = useState<string | null>(null);
  const [followupText, setFollowupText] = useState('');
  const [followupShots, setFollowupShots] = useState<CapturedScreenshot[]>([]);
  const [followupVideos, setFollowupVideos] = useState<CapturedVideo[]>([]);
  const [sendingFollowup, setSendingFollowup] = useState(false);
  const [followupError, setFollowupError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const followupFileInputRef = useRef<HTMLInputElement>(null);
  const touchTapStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastTouchFireAtRef = useRef<number>(0);

  /**
   * Ensures tapping Send / Submit on mobile while the virtual keyboard is open triggers
   * immediately on the FIRST tap instead of being swallowed by textarea blur / viewport shift.
   */
  const firstTapProps = useCallback(
    (action: () => void, disabled = false) => ({
      onMouseDown: (e: React.MouseEvent) => {
        if (!disabled) e.preventDefault();
      },
      onPointerDown: (e: React.PointerEvent) => {
        if (disabled) return;
        if (e.pointerType === 'touch' || e.pointerType === 'pen') {
          e.preventDefault();
          touchTapStartRef.current = { x: e.clientX, y: e.clientY };
        }
      },
      onPointerUp: (e: React.PointerEvent) => {
        if (disabled) return;
        if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
        const start = touchTapStartRef.current;
        touchTapStartRef.current = null;
        if (!start || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 14) return;
        lastTouchFireAtRef.current = Date.now();
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        action();
      },
      onClick: () => {
        if (disabled) return;
        if (Date.now() - lastTouchFireAtRef.current < 450) return;
        action();
      },
    }),
    [],
  );
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const recordingTimerRef = useRef<number | null>(null);
  const recordingStartedAtRef = useRef<number>(0);

  const loadMyReports = useCallback(async (markSeenIfUnread: boolean) => {
    if (!BUG_REPORT_CLOUD_ENABLED) return;
    setLoadingMine(true);
    try {
      const res = await fetchMyBugReports();
      if (!res) return;
      setMyReports(res.reports);
      setMyUnreadCount(res.unreadCount);
      if (markSeenIfUnread && res.unreadCount > 0) {
        const unreadIds = res.reports.filter((r) => r.unread).map((r) => r.id);
        setHighlightedUnreadIds(new Set(unreadIds));
        void markMyBugReportsSeen(unreadIds).then((ok) => {
          if (ok) setMyUnreadCount(0);
        });
      }
    } finally {
      setLoadingMine(false);
    }
  }, []);

  const videosRef = useRef<CapturedVideo[]>([]);
  videosRef.current = videos;

  const appendVideo = useCallback((next: CapturedVideo) => {
    setVideos((prev) => {
      if (prev.length >= BUG_MAX_VIDEOS) {
        URL.revokeObjectURL(next.objectUrl);
        setSubmitError(i18nT('ws.bug.maxVideosError', { max: BUG_MAX_VIDEOS }));
        return prev;
      }
      return [...prev, next];
    });
  }, []);

  const removeVideo = useCallback((videoId: string) => {
    setVideos((prev) => {
      const target = prev.find((v) => v.id === videoId);
      if (target?.objectUrl) URL.revokeObjectURL(target.objectUrl);
      return prev.filter((v) => v.id !== videoId);
    });
  }, []);

  const clearVideos = useCallback(() => {
    setVideos((prev) => {
      for (const v of prev) {
        if (v.objectUrl) URL.revokeObjectURL(v.objectUrl);
      }
      return [];
    });
  }, []);

  useEffect(() => {
    return () => {
      if (recordingTimerRef.current !== null) window.clearInterval(recordingTimerRef.current);
      if (recordingStreamRef.current) {
        for (const t of recordingStreamRef.current.getTracks()) t.stop();
      }
      for (const v of videosRef.current) {
        if (v.objectUrl) URL.revokeObjectURL(v.objectUrl);
      }
    };
  }, []);

  // Auto-reset the "Submitted" confirmation state whenever the window closes
  // so reopening always lands directly on a fresh report form.
  useEffect(() => {
    if (!open && submittedId) {
      setDescription('');
      setScreenshots([]);
      clearVideos();
      setAttachKrno(false);
      setAllowPublicTest(false);
      setConfirmNoKrno(false);
      setSubmitError(null);
      setSubmittedId(null);
    }
  }, [open, submittedId, clearVideos]);

  // Refresh diagnostics snapshot & My Reports whenever window opens or tab/user changes
  useEffect(() => {
    if (!open) return;
    setDiagSnapshot(buildDiagnosticsSnapshot());
    setSubmitError(null);
    setConfirmNoKrno(false);
    if (BUG_REPORT_CLOUD_ENABLED) {
      void loadMyReports(activeTab === 'mine');
    }
  }, [open, activeTab, user?.id, loadMyReports]);

  // Compute serialized .krno size only while window is open
  const krnoInfo = useMemo(() => {
    if (!open) {
      return { filename: 'design.krno', json: '', bytes: 0, hasContent: false, tooLarge: false };
    }
    const json = serializeGcad(doc);
    const bytes = new TextEncoder().encode(json).byteLength;
    const stem = sanitizeFileName(doc.name, 'design');
    const filename = stem.toLowerCase().endsWith('.krno') ? stem : `${stem}.krno`;
    return {
      filename,
      json,
      bytes,
      hasContent: doc.features.length > 0,
      tooLarge: bytes > BUG_KRNO_MAX_BYTES,
    };
  }, [open, doc]);

  const appendScreenshot = useCallback(
    (shot: CapturedScreenshot) => {
      setScreenshots((prev) => {
        if (prev.length >= BUG_MAX_SCREENSHOTS) {
          setSubmitError(i18nT('ws.bug.maxShotsError', { max: BUG_MAX_SCREENSHOTS }));
          return prev;
        }
        return [...prev, shot];
      });
    },
    [],
  );

  // Support Ctrl+V image paste while the Bug Report window is open
  useEffect(() => {
    if (!open) return;
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (!file) continue;
          event.preventDefault();
          void captureImageBlobToScreenshot(file, 'paste')
            .then((shot) => {
              if (shot) {
                appendScreenshot(shot);
                setSubmitError(null);
                showToast(i18nT('ws.bug.screenshotPasted'));
              } else {
                setSubmitError(i18nT('ws.bug.pastedTooLarge'));
              }
            })
            .catch(() => {
              setSubmitError(i18nT('ws.bug.pastedReadError'));
            });
          return;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, appendScreenshot, showToast]);

  const handleSaveAnnotations = useCallback(
    (list: 'main' | 'followup', shotId: string, nextStrokes: AnnotationStroke[]) => {
      const sourceList = list === 'followup' ? followupShots : screenshots;
      const setList = list === 'followup' ? setFollowupShots : setScreenshots;
      const target = sourceList.find((s) => s.id === shotId);
      if (!target) return;
      if (nextStrokes.length === 0) {
        const cleanBase64 = target.originalDataUrl.slice(target.originalDataUrl.indexOf(',') + 1);
        setList((prev) =>
          prev.map((s) =>
            s.id === shotId
              ? {
                  ...s,
                  strokes: [],
                  dataUrl: s.originalDataUrl,
                  dataBase64: cleanBase64,
                  bytes: estimateBase64Bytes(cleanBase64),
                }
              : s,
          ),
        );
        return;
      }
      void bakeAnnotatedScreenshot(target.originalDataUrl, nextStrokes).then((canvas) => {
        if (!canvas) return;
        const encoded = encodeCanvasToScreenshot(canvas, target.source);
        if (!encoded) {
          if (list === 'followup') setFollowupError(i18nT('ws.bug.annotatedTooLarge'));
          else setSubmitError(i18nT('ws.bug.annotatedTooLarge'));
          return;
        }
        setList((prev) =>
          prev.map((s) =>
            s.id === shotId
              ? {
                  ...s,
                  mimeType: encoded.mimeType,
                  dataBase64: encoded.dataBase64,
                  dataUrl: encoded.dataUrl,
                  bytes: encoded.bytes,
                  strokes: nextStrokes,
                }
              : s,
          ),
        );
      });
    },
    [screenshots, followupShots],
  );

  const handleCaptureFullScreen = useCallback(async () => {
    if (screenshots.length >= BUG_MAX_SCREENSHOTS) {
      setSubmitError(i18nT('ws.bug.maxShotsFirstError', { max: BUG_MAX_SCREENSHOTS }));
      return;
    }
    setCapturing('screen');
    setSubmitError(null);
    setLightbox(null);
    setHiddenForCapture(true);
    try {
      await waitFrames(2);
      const shot = await captureFullAppScreenshot();
      if (shot) {
        appendScreenshot(shot);
        showToast(i18nT('ws.bug.capturedFullScreen'));
      } else {
        setSubmitError(i18nT('ws.bug.captureScreenFailed'));
      }
    } catch {
      setSubmitError(i18nT('ws.bug.captureScreenError'));
    } finally {
      setHiddenForCapture(false);
      setCapturing(null);
    }
  }, [screenshots.length, setHiddenForCapture, appendScreenshot, showToast]);

  const handleCaptureViewport = useCallback(async () => {
    if (screenshots.length >= BUG_MAX_SCREENSHOTS) {
      setSubmitError(i18nT('ws.bug.maxShotsFirstError', { max: BUG_MAX_SCREENSHOTS }));
      return;
    }
    setCapturing('viewport');
    setSubmitError(null);
    try {
      const snap =
        (await captureLiveViewport({ includeOverlays: false, maxDim: MAX_SCREENSHOT_DIM })) ??
        (await captureAiViewport('current'));
      if (!snap) {
        setSubmitError(i18nT('ws.bug.viewportUnavailable'));
        return;
      }
      const dataUrl = `data:${snap.mimeType};base64,${snap.data}`;
      const bytes = estimateBase64Bytes(snap.data);
      if (bytes > BUG_SCREENSHOT_MAX_BYTES) {
        const res = await fetch(dataUrl);
        const reencoded = await captureImageBlobToScreenshot(await res.blob(), 'viewport');
        if (!reencoded) {
          setSubmitError(i18nT('ws.bug.viewportTooLarge'));
          return;
        }
        appendScreenshot(reencoded);
      } else {
        appendScreenshot({
          id: nextShotId(),
          mimeType: snap.mimeType,
          dataBase64: snap.data,
          dataUrl,
          originalDataUrl: dataUrl,
          strokes: [],
          width: snap.width,
          height: snap.height,
          bytes,
          source: 'viewport',
        });
      }
      showToast(i18nT('ws.bug.capturedViewport'));
    } catch {
      setSubmitError(i18nT('ws.bug.captureViewportError'));
    } finally {
      setCapturing(null);
    }
  }, [screenshots.length, appendScreenshot, showToast]);

  const stopRecording = useCallback(() => {
    if (recordingTimerRef.current !== null) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
    if (recordingStreamRef.current) {
      for (const track of recordingStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      recordingStreamRef.current = null;
    }
  }, []);

  const handleStartRecording = useCallback(async () => {
    if (videos.length >= BUG_MAX_VIDEOS) {
      setSubmitError(i18nT('ws.bug.maxVideosFirstError', { max: BUG_MAX_VIDEOS }));
      return;
    }
    const codec = pickSupportedVideoMime();
    if (!codec) {
      setSubmitError(i18nT('ws.bug.recordingUnsupported'));
      return;
    }

    setSubmitError(null);
    setLightbox(null);
    setHiddenForCapture(true);

    let stream: MediaStream | null = null;
    let source: 'tab' | 'canvas' = 'tab';

    try {
      await waitFrames(2);
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getDisplayMedia) {
        const constraints: MediaStreamConstraints & { preferCurrentTab?: boolean } = {
          video: {
            displaySurface: 'browser',
            frameRate: { ideal: 20, max: 24 },
            width: { ideal: 1600, max: 1920 },
            height: { ideal: 1000, max: 1200 },
          } as MediaTrackConstraints,
          audio: false,
          preferCurrentTab: true,
        };
        stream = await navigator.mediaDevices.getDisplayMedia(constraints);
        source = 'tab';
      } else {
        // iPad/iPhone Safari fallback: record the live 3D canvas
        const glCanvas = document.querySelector<HTMLCanvasElement>('[data-kerno-webgl-canvas="true"]');
        if (glCanvas && typeof glCanvas.captureStream === 'function') {
          stream = glCanvas.captureStream(20);
          source = 'canvas';
          showToast(i18nT('ws.bug.recordingCanvasToast'), 3200);
        }
      }
    } catch (err) {
      setHiddenForCapture(false);
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        setSubmitError(i18nT('ws.bug.recordingCancelled'));
      } else {
        setSubmitError(i18nT('ws.bug.recordingStartError'));
      }
      return;
    }

    if (!stream) {
      setHiddenForCapture(false);
      setSubmitError(i18nT('ws.bug.recordingUnavailable'));
      return;
    }

    recordingStreamRef.current = stream;
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, {
        mimeType: codec.recorderMime,
        videoBitsPerSecond: VIDEO_BITRATE_BPS,
      });
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch {
        for (const t of stream.getTracks()) t.stop();
        recordingStreamRef.current = null;
        setHiddenForCapture(false);
        setSubmitError(i18nT('ws.bug.recorderInitError'));
        return;
      }
    }

    recorderRef.current = recorder;
    recordingStartedAtRef.current = Date.now();
    setRecording(true);
    setRecordingSec(0);

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const finish = () => {
      setRecording(false);
      setHiddenForCapture(false);
      if (recordingTimerRef.current !== null) {
        window.clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
      if (recordingStreamRef.current) {
        for (const t of recordingStreamRef.current.getTracks()) {
          try {
            t.stop();
          } catch {
            // ignore
          }
        }
        recordingStreamRef.current = null;
      }
      recorderRef.current = null;
    };

    recorder.onstop = () => {
      const durationSec = Math.max(1, Math.round((Date.now() - recordingStartedAtRef.current) / 1000));
      finish();
      const blob = new Blob(chunks, { type: codec.uploadMime });
      if (blob.size === 0) {
        setSubmitError(i18nT('ws.bug.recordingEmpty'));
        return;
      }
      if (blob.size > BUG_VIDEO_MAX_BYTES) {
        setSubmitError(i18nT('ws.bug.recordingTooLarge', { size: formatBytes(blob.size) }));
        return;
      }
      void blobToBase64(blob)
        .then((dataBase64) => {
          appendVideo({
            id: nextVideoId(),
            mimeType: codec.uploadMime,
            dataBase64,
            objectUrl: URL.createObjectURL(blob),
            bytes: blob.size,
            durationSec,
            source,
          });
          showToast(i18nT('ws.bug.attachedClipToast', { sec: durationSec, size: formatBytes(blob.size) }));
        })
        .catch(() => {
          setSubmitError(i18nT('ws.bug.encodeVideoError'));
        });
    };

    for (const track of stream.getVideoTracks()) {
      track.addEventListener('ended', () => stopRecording(), { once: true });
    }

    recorder.start(500);
    recordingTimerRef.current = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - recordingStartedAtRef.current) / 1000);
      setRecordingSec(elapsed);
      if (elapsed >= MAX_VIDEO_SECONDS) {
        stopRecording();
      }
    }, 250);
  }, [videos.length, setHiddenForCapture, showToast, appendVideo, stopRecording]);

  const handleUploadFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      setSubmitError(null);
      let addedImages = 0;
      let addedVideos = 0;
      let remainingSlots = Math.max(0, BUG_MAX_SCREENSHOTS - screenshots.length);
      let remainingVideoSlots = Math.max(0, BUG_MAX_VIDEOS - videos.length);

      for (const file of Array.from(fileList)) {
        if (file.type.startsWith('image/')) {
          if (remainingSlots <= 0) {
            setSubmitError(i18nT('ws.bug.maxShotsSimpleError', { max: BUG_MAX_SCREENSHOTS }));
            continue;
          }
          try {
            const shot = await captureImageBlobToScreenshot(file, 'upload');
            if (shot) {
              appendScreenshot(shot);
              addedImages += 1;
              remainingSlots -= 1;
            } else {
              setSubmitError(i18nT('ws.bug.imageTooLarge', { name: file.name }));
            }
          } catch {
            setSubmitError(i18nT('ws.bug.imageReadError', { name: file.name }));
          }
        } else if (
          file.type === 'video/mp4' ||
          file.type === 'video/webm' ||
          file.type === 'video/quicktime' ||
          /\.(mp4|webm|mov)$/i.test(file.name)
        ) {
          if (remainingVideoSlots <= 0) {
            setSubmitError(i18nT('ws.bug.maxVideosSimpleError', { max: BUG_MAX_VIDEOS }));
            continue;
          }
          if (file.size > BUG_VIDEO_MAX_BYTES) {
            setSubmitError(i18nT('ws.bug.videoTooLarge', { name: file.name, size: formatBytes(file.size) }));
            continue;
          }
          const mimeType: CapturedVideo['mimeType'] =
            file.type === 'video/webm' || /\.webm$/i.test(file.name)
              ? 'video/webm'
              : file.type === 'video/quicktime' || /\.mov$/i.test(file.name)
                ? 'video/quicktime'
                : 'video/mp4';
          try {
            const dataBase64 = await blobToBase64(file);
            appendVideo({
              id: nextVideoId(),
              mimeType,
              dataBase64,
              objectUrl: URL.createObjectURL(file),
              bytes: file.size,
              durationSec: null,
              source: 'upload',
            });
            addedVideos += 1;
            remainingVideoSlots -= 1;
          } catch {
            setSubmitError(i18nT('ws.bug.videoReadError', { name: file.name }));
          }
        } else {
          setSubmitError(i18nT('ws.bug.unsupportedFile', { name: file.name }));
        }
      }
      if (addedImages > 0 && addedVideos > 0) {
        const img = i18nT(addedImages === 1 ? 'ws.bug.shotOne' : 'ws.bug.shotMany', { n: addedImages });
        const vid = i18nT(addedVideos === 1 ? 'ws.bug.vidOne' : 'ws.bug.vidMany', { n: addedVideos });
        showToast(i18nT('ws.bug.attachedBothToast', { img, vid }));
      } else if (addedImages > 0) {
        const shots = i18nT(addedImages === 1 ? 'ws.bug.shotOne' : 'ws.bug.shotMany', { n: addedImages });
        showToast(i18nT('ws.bug.attachedShotsToast', { shots }));
      } else if (addedVideos > 0) {
        const clips = i18nT(addedVideos === 1 ? 'ws.bug.clipOne' : 'ws.bug.clipMany', { n: addedVideos });
        showToast(i18nT('ws.bug.attachedClipsToast', { clips }));
      }
    },
    [screenshots.length, videos.length, appendScreenshot, appendVideo, showToast],
  );

  const executeSubmit = useCallback(
    async (includeKrno: boolean) => {
      const trimmed = description.trim();
      if (!trimmed) {
        setSubmitError(i18nT('ws.bug.describeBugError'));
        textareaRef.current?.focus();
        return;
      }
      if (trimmed.length > BUG_DESCRIPTION_MAX_CHARS) {
        setSubmitError(i18nT('ws.bug.maxCharsError', { max: BUG_DESCRIPTION_MAX_CHARS }));
        return;
      }
      const trimmedEmail = contactEmail.trim();
      if (!user && trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        setSubmitError(i18nT('ws.bug.invalidEmailError'));
        return;
      }
      if (includeKrno && krnoInfo.tooLarge) {
        setSubmitError(i18nT('ws.bug.krnoTooLargeError', { size: formatBytes(krnoInfo.bytes) }));
        return;
      }

      setSubmitting(true);
      setSubmitError(null);
      setConfirmNoKrno(false);
      const freshDiag = buildDiagnosticsSnapshot();
      setDiagSnapshot(freshDiag);

      try {
        const res = await submitBugReport({
          kind,
          description: trimmed,
          contactEmail: !user && trimmedEmail ? trimmedEmail : undefined,
          website: honeypot || undefined,
          diagnostics: freshDiag,
          screenshots: screenshots.map((s) => ({
            mimeType: s.mimeType,
            dataBase64: s.dataBase64,
            label: sourceLabel(s.source),
          })),
          videos: videos.map((v) => ({
            mimeType: v.mimeType,
            dataBase64: v.dataBase64,
          })),
          krno: includeKrno ? { filename: krnoInfo.filename, json: krnoInfo.json } : null,
          allowPublicTest: includeKrno ? allowPublicTest : false,
        });
        if (!res.ok) {
          setSubmitError(res.error || i18nT('ws.bug.submitFailedError'));
          return;
        }
        setSubmittedId(res.id ?? 'submitted');
        notifyBugReportSubmitted();
        void loadMyReports(false);
        showToast(kind === 'feature' ? i18nT('ws.bug.featureSubmittedToast') : i18nT('ws.bug.bugSubmittedToast'));
      } catch {
        setSubmitError(i18nT('ws.bug.networkError'));
      } finally {
        setSubmitting(false);
      }
    },
    [kind, description, contactEmail, user, honeypot, screenshots, videos, krnoInfo, allowPublicTest, showToast, loadMyReports],
  );

  const handleSubmitClick = () => {
    const trimmed = description.trim();
    if (!trimmed) {
      setSubmitError(
        kind === 'feature'
          ? t('ws.bug.describeFeatureError')
          : t('ws.bug.describeBugError'),
      );
      textareaRef.current?.focus();
      return;
    }
    if (kind === 'bug' && !attachKrno && krnoInfo.hasContent && !krnoInfo.tooLarge && !confirmNoKrno) {
      setSubmitError(null);
      setConfirmNoKrno(true);
      return;
    }
    void executeSubmit(attachKrno);
  };

  const resetFollowupComposer = useCallback(() => {
    setFollowupTargetId(null);
    setFollowupText('');
    setFollowupShots([]);
    setFollowupVideos((prev) => {
      for (const v of prev) {
        if (v.objectUrl) URL.revokeObjectURL(v.objectUrl);
      }
      return [];
    });
    setFollowupError(null);
  }, []);

  const handleFollowupCapture = useCallback(
    async (mode: 'screen' | 'viewport', remainingShots: number) => {
      if (remainingShots <= 0) {
        setFollowupError(i18nT('ws.bug.maxShotsPerReport', { max: BUG_MAX_SCREENSHOTS }));
        return;
      }
      setFollowupError(null);
      setCapturing(mode);
      if (mode === 'screen') setHiddenForCapture(true);
      try {
        if (mode === 'screen') await waitFrames(2);
        let shot: CapturedScreenshot | null = null;
        if (mode === 'screen') {
          shot = await captureFullAppScreenshot();
        } else {
          const snap =
            (await captureLiveViewport({ includeOverlays: false, maxDim: MAX_SCREENSHOT_DIM })) ??
            (await captureAiViewport('current'));
          if (snap) {
            const dataUrl = `data:${snap.mimeType};base64,${snap.data}`;
            const bytes = estimateBase64Bytes(snap.data);
            shot =
              bytes > BUG_SCREENSHOT_MAX_BYTES
                ? await captureImageBlobToScreenshot(await (await fetch(dataUrl)).blob(), 'viewport')
                : {
                    id: nextShotId(),
                    mimeType: snap.mimeType,
                    dataBase64: snap.data,
                    dataUrl,
                    originalDataUrl: dataUrl,
                    strokes: [],
                    width: snap.width,
                    height: snap.height,
                    bytes,
                    source: 'viewport',
                  };
          }
        }
        if (shot) {
          setFollowupShots((prev) => [...prev, shot!]);
        } else {
          setFollowupError(i18nT('ws.bug.captureFailed'));
        }
      } catch {
        setFollowupError(i18nT('ws.bug.captureFailedAlt'));
      } finally {
        if (mode === 'screen') setHiddenForCapture(false);
        setCapturing(null);
      }
    },
    [setHiddenForCapture],
  );

  const handleFollowupUpload = useCallback(
    async (fileList: FileList | null, remainingShots: number, remainingVideos: number) => {
      if (!fileList || fileList.length === 0) return;
      setFollowupError(null);
      let remShots = remainingShots;
      let remVids = remainingVideos;
      for (const file of Array.from(fileList)) {
        if (file.type.startsWith('image/')) {
          if (remShots <= 0) {
            setFollowupError(i18nT('ws.bug.atMostShots', { max: BUG_MAX_SCREENSHOTS }));
            continue;
          }
          try {
            const shot = await captureImageBlobToScreenshot(file, 'upload');
            if (shot) {
              setFollowupShots((prev) => [...prev, shot]);
              remShots -= 1;
            } else {
              setFollowupError(i18nT('ws.bug.fileExceeds2mb', { name: file.name }));
            }
          } catch {
            setFollowupError(i18nT('ws.bug.couldNotReadFile', { name: file.name }));
          }
        } else if (
          file.type === 'video/mp4' ||
          file.type === 'video/webm' ||
          file.type === 'video/quicktime' ||
          /\.(mp4|webm|mov)$/i.test(file.name)
        ) {
          if (remVids <= 0) {
            setFollowupError(i18nT('ws.bug.atMostVideos', { max: BUG_MAX_VIDEOS }));
            continue;
          }
          if (file.size > BUG_VIDEO_MAX_BYTES) {
            setFollowupError(i18nT('ws.bug.fileExceeds8mb', { name: file.name }));
            continue;
          }
          const mimeType: CapturedVideo['mimeType'] =
            file.type === 'video/webm' || /\.webm$/i.test(file.name)
              ? 'video/webm'
              : file.type === 'video/quicktime' || /\.mov$/i.test(file.name)
                ? 'video/quicktime'
                : 'video/mp4';
          try {
            const dataBase64 = await blobToBase64(file);
            setFollowupVideos((prev) => [
              ...prev,
              {
                id: nextVideoId(),
                mimeType,
                dataBase64,
                objectUrl: URL.createObjectURL(file),
                bytes: file.size,
                durationSec: null,
                source: 'upload',
              },
            ]);
            remVids -= 1;
          } catch {
            setFollowupError(i18nT('ws.bug.videoReadError', { name: file.name }));
          }
        }
      }
    },
    [],
  );

  const handleSendFollowup = useCallback(
    async (item: MyBugReportItem) => {
      const msg = followupText.trim();
      if (!msg && followupShots.length === 0 && followupVideos.length === 0) {
        setFollowupError(i18nT('ws.bug.followupEmptyError'));
        return;
      }
      setSendingFollowup(true);
      setFollowupError(null);
      try {
        const res = await submitBugFollowup(item.id, {
          message: msg || undefined,
          screenshots: followupShots.map((s) => ({
            mimeType: s.mimeType,
            dataBase64: s.dataBase64,
            label: sourceLabel(s.source),
          })),
          videos: followupVideos.map((v) => ({
            mimeType: v.mimeType,
            dataBase64: v.dataBase64,
          })),
        });
        if (!res.ok) {
          setFollowupError(res.error || i18nT('ws.bug.followupSendError'));
          return;
        }
        if (res.report) {
          setMyReports((prev) => prev.map((r) => (r.id === item.id ? res.report! : r)));
        } else {
          void loadMyReports(false);
        }
        resetFollowupComposer();
        showToast(i18nT('ws.bug.followupAddedToast'));
      } finally {
        setSendingFollowup(false);
      }
    },
    [followupText, followupShots, followupVideos, loadMyReports, resetFollowupComposer, showToast],
  );

  const handleReset = () => {
    setDescription('');
    setScreenshots([]);
    clearVideos();
    setAttachKrno(false);
    setAllowPublicTest(false);
    setConfirmNoKrno(false);
    setSubmitError(null);
    setSubmittedId(null);
    setDiagSnapshot(buildDiagnosticsSnapshot());
  };

  const handleDownloadBundle = () => {
    const freshDiag = buildDiagnosticsSnapshot();
    setDiagSnapshot(freshDiag);
    downloadJsonFile(
      {
        description: description.trim(),
        contactEmail: user ? user.email : contactEmail.trim() || null,
        diagnostics: freshDiag,
        ...(attachKrno && !krnoInfo.tooLarge
          ? { krnoFilename: krnoInfo.filename, krnoJson: krnoInfo.json, allowPublicTest }
          : {}),
        ...(screenshots.length > 0 ? { screenshots: screenshots.map((s) => s.dataUrl) } : {}),
      },
      `kerno-bug-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`,
    );
    showToast(t('ws.bug.downloadedBundleToast'));
  };

  const handleOpenGithubIssue = () => {
    const d = diagSnapshot ?? buildDiagnosticsSnapshot();
    const body = [
      '### What happened',
      description.trim() || '_Describe the issue here_',
      '',
      '### Environment',
      `- **Kerno:** ${d.appVersion} (${d.kernelVersion}, epoch ${d.geometryEpoch})`,
      `- **OS / Browser:** ${d.os} · ${d.browser}`,
      `- **Viewport:** ${d.viewport.width}×${d.viewport.height} @${d.viewport.dpr}x`,
      d.hardware.deviceMemoryGb ? `- **Memory:** ${d.hardware.deviceMemoryGb} GB` : null,
      d.hardware.webglRenderer ? `- **GPU:** ${d.hardware.webglRenderer}` : null,
      `- **Design:** ${d.cad.featureCount} features, ${d.cad.bodyCount} bodies`,
      '',
      '_Tip: Drag-and-drop your `.krno` file, screenshots, or diagnostic bundle here if helpful._',
    ]
      .filter((line): line is string => line !== null)
      .join('\n');
    const url = `https://github.com/jessegyger/Kerno/issues/new?title=${encodeURIComponent(
      description.trim().slice(0, 80) || 'Bug report',
    )}&body=${encodeURIComponent(body)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleCopyDiag = () => {
    const d = diagSnapshot ?? buildDiagnosticsSnapshot();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(JSON.stringify(d, null, 2)).then(() => {
        setCopiedDiag(true);
        window.setTimeout(() => setCopiedDiag(false), 1500);
      });
    }
  };

  if (!open) return null;

  const diag = diagSnapshot;
  const errorCount = diag?.cad.featureIssues.filter((f) => f.status === 'error').length ?? 0;
  const warningCount = diag?.cad.featureIssues.filter((f) => f.status === 'warning').length ?? 0;
  const timelineDiagSummary =
    errorCount > 0 && warningCount > 0
      ? `${errorCount} err · ${warningCount} warn`
      : errorCount > 0
        ? `${errorCount} err`
        : warningCount > 0
          ? `${warningCount} warn`
          : '0 err';
  const logCount = (diag?.recentLogs.length ?? 0) + (diag?.recentToasts.length ?? 0);
  const activeLightboxList = lightbox?.list === 'followup' ? followupShots : screenshots;
  const activeLightboxShot = lightbox !== null ? activeLightboxList[lightbox.index] ?? null : null;
  const mediaSummary = submittedId
    ? t('ws.bug.sent')
    : screenshots.length > 0 || videos.length > 0
      ? [
          screenshots.length > 0 ? t('ws.bug.imgCount', { n: screenshots.length }) : null,
          videos.length > 0
            ? t(videos.length === 1 ? 'ws.bug.clipCountOne' : 'ws.bug.clipCountMany', { n: videos.length })
            : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : t('ws.bug.draft');

  return (
    <>
      {/* Floating recording control pill while capturing a short bug clip */}
      {recording ? (
        <div
          data-bug-report-ignore="true"
          style={{
            position: 'fixed',
            top: 12,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 10040,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 10,
            padding: '7px 12px',
            borderRadius: 999,
            background: 'rgba(18, 20, 24, 0.94)',
            border: '1px solid rgba(248, 113, 113, 0.55)',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.5)',
            color: '#f8fafc',
            fontSize: 12,
            fontWeight: 600,
            fontFamily: 'system-ui, -apple-system, sans-serif',
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: '#ef4444',
              boxShadow: '0 0 8px rgba(239, 68, 68, 0.9)',
            }}
          />
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>
            REC 0:{String(recordingSec).padStart(2, '0')} / 0:{String(MAX_VIDEO_SECONDS).padStart(2, '0')}
          </span>
          <button
            type="button"
            onClick={stopRecording}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '4px 9px',
              borderRadius: 999,
              border: 'none',
              background: '#ef4444',
              color: '#fff',
              fontSize: 11.5,
              fontWeight: 700,
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            <Square size={10} fill="currentColor" />
            <span>{t('ws.bug.recStop')}</span>
          </button>
        </div>
      ) : null}

      <div
        data-bug-report-ignore="true"
        style={{ display: hiddenForCapture ? 'none' : 'contents' }}
      >
        <ToolHudShell
          category="solid"
          title={
            activeTab === 'triage' && BUG_REPORT_CLOUD_ENABLED && user?.isAdmin && AdminTriagePanel
              ? `Bug Triage${adminOpenCount != null ? ` (${adminOpenCount} open)` : ''}`
              : activeTab === 'mine' && BUG_REPORT_CLOUD_ENABLED
                ? t('ws.bug.myReports')
                : kind === 'feature'
                  ? t('ws.bug.featureRequest')
                  : t('gear.reportBug')
          }
          toolId="bug-report"
          icon={kind === 'feature' && activeTab === 'new' ? <Sparkles size={13} /> : <Bug size={13} />}
          as="div"
          variant="panel"
          verticalWidth={activeTab === 'triage' ? 448 : 400}
          defaultHeight={560}
          minWidth={300}
          minHeight={320}
          zIndex={600}
          hideNumpad
          minimizedSummary={mediaSummary}
          onClose={closeBugReport}
          closeLabel={t('ws.bug.closeReporter')}
          closeTitle={t('ws.bug.closeReporter')}
          dataTestId="bug-report-window"
        >
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              paddingBottom: 7,
              marginBottom: 2,
              borderBottom: `1px solid ${cssVar('border')}`,
              flex: 'none',
            }}
          >
            <button
              type="button"
              onClick={() => {
                if (submittedId) handleReset();
                setKind('bug');
                setActiveTab('new');
                setConfirmNoKrno(false);
                setSubmitError(null);
              }}
              style={{
                flex: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                padding: '5px 6px',
                borderRadius: 7,
                border: `1px solid ${
                  activeTab === 'new' && kind === 'bug'
                    ? 'rgba(248, 113, 113, 0.65)'
                    : cssVar('border')
                }`,
                background:
                  activeTab === 'new' && kind === 'bug'
                    ? 'rgba(239, 68, 68, 0.22)'
                    : cssVar('surface-raised'),
                color:
                  activeTab === 'new' && kind === 'bug' ? '#fca5a5' : cssVar('text-muted'),
                fontSize: 11,
                fontWeight: activeTab === 'new' && kind === 'bug' ? 700 : 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                fontFamily: 'inherit',
              }}
            >
              <Bug size={11} />
              <span>{t('gear.reportBug')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (submittedId) handleReset();
                setKind('feature');
                setActiveTab('new');
                setConfirmNoKrno(false);
                setSubmitError(null);
              }}
              style={{
                flex: 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                padding: '5px 6px',
                borderRadius: 7,
                border: `1px solid ${
                  activeTab === 'new' && kind === 'feature'
                    ? 'rgba(192, 132, 252, 0.65)'
                    : cssVar('border')
                }`,
                background:
                  activeTab === 'new' && kind === 'feature'
                    ? 'rgba(168, 85, 247, 0.24)'
                    : cssVar('surface-raised'),
                color:
                  activeTab === 'new' && kind === 'feature' ? '#d8b4fe' : cssVar('text-muted'),
                fontSize: 11,
                fontWeight: activeTab === 'new' && kind === 'feature' ? 700 : 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                fontFamily: 'inherit',
              }}
            >
              <Sparkles size={11} />
              <span>{t('ws.bug.featureRequest')}</span>
            </button>
            {BUG_REPORT_CLOUD_ENABLED && user?.isAdmin && AdminTriagePanel ? (
              <button
                type="button"
                onClick={() => setActiveTab('triage')}
                style={{
                  flex: 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  padding: '5px 6px',
                  borderRadius: 7,
                  border: `1px solid ${activeTab === 'triage' ? cssVar('accent') : cssVar('border')}`,
                  background: activeTab === 'triage' ? cssVar('accent') : cssVar('surface-raised'),
                  color: activeTab === 'triage' ? cssVar('accent-text') : cssVar('text-muted'),
                  fontSize: 11,
                  fontWeight: activeTab === 'triage' ? 700 : 500,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  fontFamily: 'inherit',
                }}
              >
                <Inbox size={11} />
                <span>Triage{adminOpenCount != null ? ` (${adminOpenCount})` : ''}</span>
              </button>
            ) : BUG_REPORT_CLOUD_ENABLED ? (
              <button
                type="button"
                onClick={() => setActiveTab('mine')}
                style={{
                  flex: 1,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  padding: '5px 6px',
                  borderRadius: 7,
                  border: `1px solid ${activeTab === 'mine' ? cssVar('accent') : cssVar('border')}`,
                  background: activeTab === 'mine' ? cssVar('accent') : cssVar('surface-raised'),
                  color: activeTab === 'mine' ? cssVar('accent-text') : cssVar('text-muted'),
                  fontSize: 11,
                  fontWeight: activeTab === 'mine' ? 700 : 500,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  fontFamily: 'inherit',
                }}
              >
                <Inbox size={11} />
                <span>{t('ws.bug.myReports')}{myReports.length > 0 ? ` (${myReports.length})` : ''}</span>
                {myUnreadCount > 0 ? (
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: '#22c55e',
                      boxShadow: '0 0 6px rgba(34, 197, 94, 0.85)',
                      flexShrink: 0,
                    }}
                  />
                ) : null}
              </button>
            ) : null}
          </div>

          {BUG_REPORT_CLOUD_ENABLED && user?.isAdmin && AdminTriagePanel && activeTab === 'triage' ? (
            <AdminTriagePanel onClose={closeBugReport} />
          ) : (
          <div
            className="gcad-tool-hud-scroll"
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') e.stopPropagation();
            }}
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              overflowX: 'hidden',
              paddingRight: 2,
              paddingBottom: 12,
              WebkitOverflowScrolling: 'touch',
              scrollbarWidth: 'thin',
              scrollbarColor: `${cssVar('border-strong')} transparent`,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Anti-bot honeypot (invisible to real users) */}
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: -9999,
                top: -9999,
                width: 1,
                height: 1,
                overflow: 'hidden',
              }}
            >
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/mp4,video/webm,video/quicktime"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                void handleUploadFiles(e.target.files);
                e.currentTarget.value = '';
              }}
            />

            {BUG_REPORT_CLOUD_ENABLED && activeTab === 'mine' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(() => {
                  const openCnt = myReports.filter((r) => r.status === 'open').length;
                  const resolvedCnt = myReports.filter((r) => r.status !== 'open').length;
                  const visibleReports = myReports.filter((r) => {
                    if (myFilter === 'open') return r.status === 'open';
                    if (myFilter === 'resolved') return r.status !== 'open';
                    return true;
                  });
                  return (
                    <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {(
                      [
                        { id: 'all', label: t('ws.bug.filterAll', { count: myReports.length }) },
                        { id: 'open', label: t('ws.bug.filterOpen', { count: openCnt }) },
                        { id: 'resolved', label: t('ws.bug.filterResolved', { count: resolvedCnt }) },
                      ] as const
                    ).map((f) => {
                      const active = myFilter === f.id;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setMyFilter(f.id)}
                          style={{
                            padding: '2.5px 8px',
                            borderRadius: 999,
                            border: `1px solid ${active ? cssVar('accent') : cssVar('border')}`,
                            background: active ? cssVar('accent') : cssVar('surface-raised'),
                            color: active ? cssVar('accent-text') : cssVar('text-muted'),
                            fontSize: 10,
                            fontWeight: active ? 700 : 500,
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                          }}
                        >
                          {f.label}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    disabled={loadingMine}
                    onClick={() => void loadMyReports(true)}
                    title={t('ws.bug.refreshReportsTitle')}
                    style={secondaryBtnStyle(loadingMine)}
                  >
                    <RefreshCw size={11} />
                  </button>
                </div>

                {loadingMine && myReports.length === 0 ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 14, fontSize: 12, color: cssVar('text-muted') }}>
                    <Loader2 size={14} />
                    <span>{t('ws.bug.loadingReports')}</span>
                  </div>
                ) : visibleReports.length === 0 ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      textAlign: 'center',
                      gap: 8,
                      padding: '24px 12px',
                      borderRadius: 8,
                      background: cssVar('surface-raised'),
                      border: `1px solid ${cssVar('border')}`,
                    }}
                  >
                    <Inbox size={24} style={{ color: cssVar('text-faint') }} />
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: cssVar('text') }}>
                      {myReports.length > 0
                        ? t('ws.bug.noFilteredReports', {
                            filter: myFilter === 'open' ? t('ws.bug.filterOpenWord') : t('ws.bug.filterResolvedWord'),
                          })
                        : t('ws.bug.noReportsYet')}
                    </div>
                    <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                      {myReports.length > 0
                        ? t('ws.bug.switchFilterHint')
                        : user
                          ? t('ws.bug.signedInEmptyHint')
                          : t('ws.bug.signedOutEmptyHint')}
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                      {!user && CLOUD_SYNC_BUILD_ENABLED && myReports.length === 0 ? (
                        <button
                          type="button"
                          onClick={() => openAuthModal('signin')}
                          style={secondaryBtnStyle()}
                        >
                          <LogIn size={11.5} />
                          <span>{t('ws.bug.signIn')}</span>
                        </button>
                      ) : null}
                      {myReports.length === 0 ? (
                        <button
                          type="button"
                          onClick={() => setActiveTab('new')}
                          style={primaryBtnStyle()}
                        >
                          <Bug size={11.5} />
                          <span>{t('gear.reportBug')}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : (
                  visibleReports.map((item) => {
                    const isExpanded = expandedReportId === item.id;
                    const isNew = item.unread || highlightedUnreadIds.has(item.id);
                    const statusBadge =
                      item.status === 'fixed'
                        ? {
                            label: t('ws.bug.statusFixed'),
                            bg: 'rgba(34, 197, 94, 0.18)',
                            color: '#86efac',
                            border: 'rgba(74, 222, 128, 0.42)',
                          }
                        : item.status === 'closed'
                          ? {
                              label: t('ws.bug.statusClosed'),
                              bg: 'rgba(148, 163, 184, 0.16)',
                              color: '#cbd5e1',
                              border: 'rgba(148, 163, 184, 0.32)',
                            }
                          : {
                              label: t('ws.bug.statusOpen'),
                              bg: 'rgba(251, 191, 36, 0.15)',
                              color: '#fde68a',
                              border: 'rgba(251, 191, 36, 0.35)',
                            };

                    return (
                      <div
                        key={item.id}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 7,
                          padding: '9px 10px',
                          borderRadius: 8,
                          background: cssVar('surface-raised'),
                          border: `1px solid ${
                            isNew
                              ? 'rgba(74, 222, 128, 0.5)'
                              : item.status === 'fixed'
                                ? 'rgba(74, 222, 128, 0.25)'
                                : cssVar('border')
                          }`,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                            <span
                              style={{
                                padding: '1px 6px',
                                borderRadius: 999,
                                fontSize: 9.5,
                                fontWeight: 700,
                                textTransform: 'uppercase',
                                background:
                                  item.kind === 'feature'
                                    ? 'rgba(168, 85, 247, 0.2)'
                                    : 'rgba(239, 68, 68, 0.16)',
                                color: item.kind === 'feature' ? '#d8b4fe' : '#fca5a5',
                                border:
                                  item.kind === 'feature'
                                    ? '1px solid rgba(192, 132, 252, 0.42)'
                                    : '1px solid rgba(248, 113, 113, 0.35)',
                              }}
                            >
                              {item.kind === 'feature' ? t('ws.bug.badgeFeature') : t('ws.bug.badgeBug')}
                            </span>
                            <span
                              style={{
                                padding: '1px 7px',
                                borderRadius: 999,
                                fontSize: 10,
                                fontWeight: 700,
                                background: statusBadge.bg,
                                color: statusBadge.color,
                                border: `1px solid ${statusBadge.border}`,
                              }}
                            >
                              {statusBadge.label}
                            </span>
                            {isNew ? (
                              <span
                                style={{
                                  padding: '1px 6px',
                                  borderRadius: 999,
                                  fontSize: 9.5,
                                  fontWeight: 700,
                                  background: '#22c55e',
                                  color: '#052e16',
                                }}
                              >
                                {t('ws.bug.badgeUpdated')}
                              </span>
                            ) : null}
                            <span
                              style={{
                                fontSize: 10,
                                color: cssVar('text-faint'),
                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              }}
                            >
                              {item.id.slice(0, 10)}
                            </span>
                          </div>
                          <span style={{ fontSize: 10, color: cssVar('text-faint') }}>
                            {formatReportAge(item.createdAt)}
                          </span>
                        </div>

                        <div
                          onClick={() => setExpandedReportId(isExpanded ? null : item.id)}
                          title={isExpanded ? t('ws.bug.clickCollapse') : t('ws.bug.clickExpand')}
                          style={{
                            fontSize: 11.5,
                            lineHeight: 1.4,
                            color: cssVar('text'),
                            whiteSpace: isExpanded ? 'pre-wrap' : 'normal',
                            display: '-webkit-box',
                            WebkitLineClamp: isExpanded ? 100 : 3,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                            wordBreak: 'break-word',
                            cursor: 'pointer',
                          }}
                        >
                          {item.description}
                        </div>

                        {item.screenshotCount > 0 || item.hasVideo || item.hasKrno ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 10, color: cssVar('text-faint') }}>
                            {item.screenshotCount > 0 ? (
                              <span style={diagChipStyle()}>
                                {t(item.screenshotCount === 1 ? 'ws.bug.shotOne' : 'ws.bug.shotMany', {
                                  n: item.screenshotCount,
                                })}
                              </span>
                            ) : null}
                            {item.hasVideo ? (
                              <span style={diagChipStyle()}>
                                {(item.videoCount ?? 1) > 1
                                  ? t('ws.bug.videoClipsCount', { count: item.videoCount ?? 1 })
                                  : t('ws.bug.videoClipSingle')}
                              </span>
                            ) : null}
                            {item.hasKrno ? (
                              <span style={diagChipStyle()}>{item.krnoName || '.krno'}</span>
                            ) : null}
                          </div>
                        ) : null}

                        {item.publicReply ? (
                          <div
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 4,
                              padding: '7px 9px',
                              borderRadius: 7,
                              background:
                                item.status === 'fixed'
                                  ? 'rgba(34, 197, 94, 0.12)'
                                  : 'rgba(243, 220, 162, 0.1)',
                              border: `1px solid ${
                                item.status === 'fixed'
                                  ? 'rgba(74, 222, 128, 0.35)'
                                  : cssVar('accent-border')
                              }`,
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 6,
                                fontSize: 10.5,
                                fontWeight: 700,
                                color: item.status === 'fixed' ? '#86efac' : cssVar('accent'),
                              }}
                            >
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <MessageSquare size={11} />
                                <span>{t('ws.bug.replyFromKerno')}</span>
                              </span>
                              {item.publicUpdatedAt ? (
                                <span style={{ fontWeight: 500, fontSize: 9.5, opacity: 0.8 }}>
                                  {formatReportAge(item.publicUpdatedAt)}
                                </span>
                              ) : null}
                            </div>
                            <div
                              style={{
                                fontSize: 11.5,
                                lineHeight: 1.45,
                                color: cssVar('text'),
                                whiteSpace: 'pre-wrap',
                                wordBreak: 'break-word',
                                userSelect: 'text',
                              }}
                            >
                              {item.publicReply}
                            </div>
                          </div>
                        ) : item.status === 'fixed' ? (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '6px 8px',
                              borderRadius: 7,
                              background: 'rgba(34, 197, 94, 0.1)',
                              border: '1px solid rgba(74, 222, 128, 0.3)',
                              fontSize: 11,
                              color: '#86efac',
                            }}
                          >
                            <CheckCircle2 size={12.5} style={{ flexShrink: 0 }} />
                            <span>{t('ws.bug.markedFixedNote')}</span>
                          </div>
                        ) : null}

                        {/* Reporter follow-up history */}
                        {item.followups && item.followups.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {item.followups.map((fu, fIdx) => (
                              <div
                                key={`${fu.createdAt}_${fIdx}`}
                                style={{
                                  padding: '5px 8px',
                                  borderRadius: 6,
                                  background: cssVar('surface-solid'),
                                  border: `1px solid ${cssVar('border')}`,
                                  fontSize: 11,
                                  color: cssVar('text'),
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 2,
                                }}
                              >
                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: cssVar('text-faint') }}>
                                  <span>{t('ws.bug.followupLabel')}</span>
                                  <span>{formatReportAge(fu.createdAt)}</span>
                                </div>
                                {fu.message ? (
                                  <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{fu.message}</div>
                                ) : null}
                                {(fu.addedScreenshots ?? 0) > 0 || (fu.addedVideos ?? 0) > 0 ? (
                                  <div style={{ fontSize: 10, color: cssVar('text-muted') }}>
                                    {[
                                      fu.addedScreenshots
                                        ? `+${t(fu.addedScreenshots === 1 ? 'ws.bug.shotOne' : 'ws.bug.shotMany', { n: fu.addedScreenshots })}`
                                        : null,
                                      fu.addedVideos
                                        ? `+${t(fu.addedVideos === 1 ? 'ws.bug.clipCountOne' : 'ws.bug.clipCountMany', { n: fu.addedVideos })}`
                                        : null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </div>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        ) : null}

                        {/* Inline follow-up composer */}
                        {followupTargetId === item.id ? (() => {
                          const remShots = Math.max(0, BUG_MAX_SCREENSHOTS - item.screenshotCount - followupShots.length);
                          const existingVidCount = item.videoCount ?? (item.hasVideo ? 1 : 0);
                          const remVids = Math.max(0, BUG_MAX_VIDEOS - existingVidCount - followupVideos.length);
                          return (
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 6,
                                padding: 7,
                                borderRadius: 7,
                                background: cssVar('surface-solid'),
                                border: `1px solid ${cssVar('accent-border')}`,
                              }}
                            >
                              <input
                                ref={followupFileInputRef}
                                type="file"
                                accept="image/*,video/mp4,video/webm,video/quicktime"
                                multiple
                                style={{ display: 'none' }}
                                onChange={(e) => {
                                  void handleFollowupUpload(e.target.files, remShots, remVids);
                                  e.currentTarget.value = '';
                                }}
                              />
                              <textarea
                                rows={2}
                                maxLength={2000}
                                value={followupText}
                                onChange={(e) => setFollowupText(e.target.value)}
                                placeholder={t('ws.bug.followupPlaceholder')}
                                style={{
                                  width: '100%',
                                  boxSizing: 'border-box',
                                  resize: 'vertical',
                                  padding: '6px 7px',
                                  borderRadius: 6,
                                  border: `1px solid ${cssVar('border-strong')}`,
                                  background: cssVar('surface-raised'),
                                  color: cssVar('text'),
                                  fontSize: 11.5,
                                  fontFamily: 'inherit',
                                  outline: 'none',
                                }}
                              />
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                <button
                                  type="button"
                                  disabled={Boolean(capturing) || remShots <= 0}
                                  onClick={() => void handleFollowupCapture('screen', remShots)}
                                  style={{ ...secondaryBtnStyle(Boolean(capturing) || remShots <= 0), padding: '3px 6px', fontSize: 10 }}
                                >
                                  <Monitor size={10.5} />
                                  <span>{t('ws.bug.btnScreen')}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(capturing) || remShots <= 0}
                                  onClick={() => void handleFollowupCapture('viewport', remShots)}
                                  style={{ ...secondaryBtnStyle(Boolean(capturing) || remShots <= 0), padding: '3px 6px', fontSize: 10 }}
                                >
                                  <Camera size={10.5} />
                                  <span>{t('ws.bug.btn3d')}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(capturing) || (remShots <= 0 && remVids <= 0)}
                                  onClick={() => followupFileInputRef.current?.click()}
                                  style={{ ...secondaryBtnStyle(Boolean(capturing) || (remShots <= 0 && remVids <= 0)), padding: '3px 6px', fontSize: 10 }}
                                >
                                  <Upload size={10.5} />
                                  <span>{t('ws.bug.btnUpload')}</span>
                                </button>
                              </div>
                              {followupShots.length > 0 ? (
                                <div
                                  style={{
                                    display: 'flex',
                                    gap: 6,
                                    overflowX: 'auto',
                                    paddingBottom: 2,
                                    scrollbarWidth: 'thin',
                                    scrollbarColor: `${cssVar('border-strong')} transparent`,
                                  }}
                                >
                                  {followupShots.map((shot, idx) => (
                                    <div
                                      key={shot.id}
                                      style={{
                                        position: 'relative',
                                        flexShrink: 0,
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: 2,
                                        padding: 4,
                                        borderRadius: 7,
                                        background: cssVar('surface-raised'),
                                        border: `1px solid ${shot.strokes.length > 0 ? cssVar('accent-border') : cssVar('border')}`,
                                      }}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => setLightbox({ list: 'followup', index: idx })}
                                        title={t('ws.bug.tapToDraw', {
                                          source: sourceLabel(shot.source),
                                          w: shot.width,
                                          h: shot.height,
                                          size: formatBytes(shot.bytes),
                                        })}
                                        style={{
                                          position: 'relative',
                                          padding: 0,
                                          border: `1px solid ${cssVar('border-strong')}`,
                                          borderRadius: 4,
                                          overflow: 'hidden',
                                          cursor: 'pointer',
                                          background: '#101114',
                                        }}
                                      >
                                        <img
                                          src={shot.dataUrl}
                                          alt={t('ws.bug.followupShotAlt', { n: idx + 1 })}
                                          style={{ display: 'block', width: 92, height: 58, objectFit: 'cover' }}
                                        />
                                        <span
                                          style={{
                                            position: 'absolute',
                                            right: 3,
                                            bottom: 3,
                                            height: 16,
                                            padding: '0 4px',
                                            borderRadius: 4,
                                            background: shot.strokes.length > 0 ? '#ef4444' : 'rgba(0,0,0,0.72)',
                                            color: '#fff',
                                            fontSize: 9,
                                            fontWeight: 600,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 2,
                                          }}
                                        >
                                          <Pen size={8.5} />
                                          <span>{shot.strokes.length > 0 ? shot.strokes.length : t('ws.bug.draw')}</span>
                                        </span>
                                      </button>
                                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                                        <span style={{ fontSize: 9.5, color: cssVar('text-muted') }}>
                                          {sourceLabel(shot.source)}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setFollowupShots((prev) => prev.filter((x) => x.id !== shot.id));
                                            setLightbox((cur) =>
                                              cur?.list === 'followup' && cur.index === idx
                                                ? null
                                                : cur?.list === 'followup' && cur.index > idx
                                                  ? { ...cur, index: cur.index - 1 }
                                                  : cur,
                                            );
                                          }}
                                          title={t('ws.bug.removeScreenshot')}
                                          aria-label={t('ws.bug.removeScreenshot')}
                                          style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            width: 16,
                                            height: 16,
                                            padding: 0,
                                            borderRadius: 4,
                                            border: 'none',
                                            background: 'transparent',
                                            color: cssVar('text-muted'),
                                            cursor: 'pointer',
                                          }}
                                        >
                                          <X size={11} />
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                              {followupVideos.length > 0 ? (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 10, color: cssVar('text-muted') }}>
                                  {followupVideos.map((v, idx) => (
                                    <span key={v.id} style={{ ...diagChipStyle(), display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                      <span>{t('ws.bug.clipNumber', { n: idx + 1 })} · {formatBytes(v.bytes)}</span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setFollowupVideos((prev) => {
                                            const t = prev.find((x) => x.id === v.id);
                                            if (t?.objectUrl) URL.revokeObjectURL(t.objectUrl);
                                            return prev.filter((x) => x.id !== v.id);
                                          })
                                        }
                                        style={{ border: 'none', background: 'transparent', color: 'inherit', padding: 0, cursor: 'pointer', display: 'inline-flex' }}
                                      >
                                        <X size={10} />
                                      </button>
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                              {followupError ? (
                                <div style={{ fontSize: 10.5, color: cssVar('danger') }}>{followupError}</div>
                              ) : null}
                              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 5 }}>
                                <button
                                  type="button"
                                  disabled={sendingFollowup}
                                  onClick={resetFollowupComposer}
                                  style={{ ...secondaryBtnStyle(sendingFollowup), padding: '3px 7px', fontSize: 10.5 }}
                                >
                                  {t('common.cancel')}
                                </button>
                                <button
                                  type="button"
                                  disabled={sendingFollowup}
                                  {...firstTapProps(() => void handleSendFollowup(item), sendingFollowup)}
                                  style={{ ...primaryBtnStyle(sendingFollowup), padding: '3px 9px', fontSize: 10.5 }}
                                >
                                  {sendingFollowup ? <Loader2 size={10.5} /> : <Send size={10.5} />}
                                  <span>{sendingFollowup ? t('ws.bug.sending') : t('ws.bug.send')}</span>
                                </button>
                              </div>
                            </div>
                          );
                        })() : (
                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              onClick={() => {
                                resetFollowupComposer();
                                setFollowupTargetId(item.id);
                              }}
                              style={{ ...secondaryBtnStyle(), padding: '2.5px 7px', fontSize: 10 }}
                            >
                              <Plus size={10} />
                              <span>{t('ws.bug.addInfoMedia')}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                    </>
                  );
                })()}
              </div>
            ) : submittedId ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  gap: 10,
                  padding: '28px 14px',
                }}
              >
                <CheckCircle2 size={32} style={{ color: '#4ade80' }} />
                <div style={{ fontSize: 14, fontWeight: 700, color: cssVar('text') }}>
                  {kind === 'feature' ? t('ws.bug.submittedFeatureTitle') : t('ws.bug.submittedBugTitle')}
                </div>
                <div style={{ fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                  {t('ws.bug.submittedThanks')}
                </div>
                <div
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontSize: 11,
                    padding: '3px 8px',
                    borderRadius: 6,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${cssVar('border')}`,
                    color: cssVar('text-muted'),
                  }}
                >
                  ID: {submittedId}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 8 }}>
                  {BUG_REPORT_CLOUD_ENABLED ? (
                    <button
                      type="button"
                      onClick={() => {
                        handleReset();
                        setActiveTab('mine');
                      }}
                      style={secondaryBtnStyle()}
                    >
                      <Inbox size={12} />
                      <span>{t('ws.bug.myReports')}</span>
                    </button>
                  ) : null}
                  <button type="button" onClick={handleReset} style={secondaryBtnStyle()}>
                    {t('ws.bug.reportAnother')}
                  </button>
                  <button type="button" onClick={closeBugReport} style={primaryBtnStyle()}>
                    {t('common.done')}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Reporter identity */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${cssVar('border')}`,
                  }}
                >
                  {user ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span style={{ fontSize: 11, color: cssVar('text-muted') }}>{t('ws.bug.reportingAs')}</span>
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: cssVar('text'),
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={`${user.name} (${user.email})`}
                      >
                        {user.name ? `${user.name} · ` : ''}
                        {user.email}
                      </span>
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: cssVar('text-muted') }}>
                          {t('ws.bug.notSignedIn')}
                        </span>
                        {CLOUD_SYNC_BUILD_ENABLED ? (
                          <button
                            type="button"
                            onClick={() => openAuthModal('signin')}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '2px 7px',
                              borderRadius: 5,
                              border: `1px solid ${cssVar('accent-border')}`,
                              background: 'transparent',
                              color: cssVar('accent'),
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer',
                              fontFamily: 'inherit',
                            }}
                          >
                            <LogIn size={11} />
                            <span>{t('ws.bug.signIn')}</span>
                          </button>
                        ) : (
                          <span style={{ fontSize: 10.5, color: cssVar('text-faint') }}>
                            {t('ws.bug.anonymousWelcome')}
                          </span>
                        )}
                      </div>
                      <input
                        type="email"
                        value={contactEmail}
                        onChange={(e) => setContactEmail(e.target.value)}
                        placeholder={t('ws.bug.emailPlaceholder')}
                        maxLength={254}
                        style={{
                          width: '100%',
                          boxSizing: 'border-box',
                          padding: '6px 8px',
                          borderRadius: 6,
                          border: `1px solid ${cssVar('border-strong')}`,
                          background: cssVar('surface-solid'),
                          color: cssVar('text'),
                          fontSize: 12,
                          outline: 'none',
                          fontFamily: 'inherit',
                        }}
                      />
                    </>
                  )}
                </div>

                {/* Problem description */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <label
                      htmlFor="kerno-bug-description"
                      style={{ fontSize: 11.5, fontWeight: 600, color: cssVar('text') }}
                    >
                      {kind === 'feature' ? t('ws.bug.featurePrompt') : t('ws.bug.bugPrompt')}
                    </label>
                    <span
                      style={{
                        fontSize: 10.5,
                        color:
                          description.length > BUG_DESCRIPTION_MAX_CHARS - 200
                            ? '#fbbf24'
                            : cssVar('text-faint'),
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {description.length} / {BUG_DESCRIPTION_MAX_CHARS}
                    </span>
                  </div>
                  <textarea
                    id="kerno-bug-description"
                    ref={textareaRef}
                    rows={4}
                    maxLength={BUG_DESCRIPTION_MAX_CHARS}
                    value={description}
                    onChange={(e) => {
                      setDescription(e.target.value);
                      if (submitError) setSubmitError(null);
                    }}
                    placeholder={
                      kind === 'feature'
                        ? t('ws.bug.featurePlaceholder')
                        : t('ws.bug.bugPlaceholder')
                    }
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      resize: 'vertical',
                      minHeight: 80,
                      maxHeight: 220,
                      padding: '8px 9px',
                      borderRadius: 8,
                      border: `1px solid ${cssVar('border-strong')}`,
                      background: cssVar('surface-solid'),
                      color: cssVar('text'),
                      fontSize: 12,
                      lineHeight: 1.45,
                      outline: 'none',
                      fontFamily: 'inherit',
                      scrollbarWidth: 'thin',
                      scrollbarColor: `${cssVar('border-strong')} transparent`,
                    }}
                  />
                </div>

                {/* Screenshots & short video clip section */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 7,
                    padding: '8px 10px',
                    borderRadius: 8,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${cssVar('border')}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 11.5, fontWeight: 600, color: cssVar('text') }}>
                      {t('ws.bug.mediaHeader', {
                        shots: screenshots.length,
                        maxShots: BUG_MAX_SCREENSHOTS,
                        clips: videos.length,
                        maxClips: BUG_MAX_VIDEOS,
                      })}
                    </span>
                    <span style={{ fontSize: 10, color: cssVar('text-faint'), display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      <ClipboardPaste size={10} />
                      {t('ws.bug.ctrlVPastes')}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                    <button
                      type="button"
                      disabled={Boolean(capturing) || recording || screenshots.length >= BUG_MAX_SCREENSHOTS}
                      onClick={() => void handleCaptureFullScreen()}
                      title={t('ws.bug.fullScreenTitle')}
                      style={secondaryBtnStyle(Boolean(capturing) || recording || screenshots.length >= BUG_MAX_SCREENSHOTS)}
                    >
                      {capturing === 'screen' ? <Loader2 size={12} /> : <Monitor size={12} />}
                      <span>{t('ws.bug.fullScreen')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(capturing) || recording || screenshots.length >= BUG_MAX_SCREENSHOTS}
                      onClick={() => void handleCaptureViewport()}
                      title={t('ws.bug.3dOnlyTitle')}
                      style={secondaryBtnStyle(Boolean(capturing) || recording || screenshots.length >= BUG_MAX_SCREENSHOTS)}
                    >
                      {capturing === 'viewport' ? <Loader2 size={12} /> : <Camera size={12} />}
                      <span>{t('ws.bug.3dOnly')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(capturing) || recording || videos.length >= BUG_MAX_VIDEOS}
                      onClick={() => void handleStartRecording()}
                      title={t('ws.bug.recordClipTitle', { sec: MAX_VIDEO_SECONDS, max: BUG_MAX_VIDEOS })}
                      style={secondaryBtnStyle(Boolean(capturing) || recording || videos.length >= BUG_MAX_VIDEOS)}
                    >
                      <Film size={12} />
                      <span>{videos.length > 0 ? t('ws.bug.addClip') : t('ws.bug.recordClip')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(capturing) || recording}
                      onClick={() => fileInputRef.current?.click()}
                      title={t('ws.bug.uploadTitle', { maxShots: BUG_MAX_SCREENSHOTS, maxClips: BUG_MAX_VIDEOS })}
                      style={secondaryBtnStyle(Boolean(capturing) || recording)}
                    >
                      <Upload size={12} />
                      <span>{t('ws.bug.btnUpload')}</span>
                    </button>
                  </div>

                  {/* Multi-screenshot strip */}
                  {screenshots.length > 0 ? (
                    <div
                      style={{
                        display: 'flex',
                        gap: 6,
                        overflowX: 'auto',
                        paddingBottom: 2,
                        scrollbarWidth: 'thin',
                        scrollbarColor: `${cssVar('border-strong')} transparent`,
                      }}
                    >
                      {screenshots.map((shot, idx) => (
                        <div
                          key={shot.id}
                          style={{
                            position: 'relative',
                            flexShrink: 0,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 2,
                            padding: 4,
                            borderRadius: 7,
                            background: cssVar('surface-solid'),
                            border: `1px solid ${shot.strokes.length > 0 ? cssVar('accent-border') : cssVar('border')}`,
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => setLightbox({ list: 'main', index: idx })}
                            title={t('ws.bug.clickToDraw', {
                              source: sourceLabel(shot.source),
                              w: shot.width,
                              h: shot.height,
                              size: formatBytes(shot.bytes),
                            })}
                            style={{
                              position: 'relative',
                              padding: 0,
                              border: `1px solid ${cssVar('border-strong')}`,
                              borderRadius: 4,
                              overflow: 'hidden',
                              cursor: 'pointer',
                              background: '#101114',
                            }}
                          >
                            <img
                              src={shot.dataUrl}
                              alt={t('ws.bug.shotAlt', { n: idx + 1 })}
                              style={{ display: 'block', width: 92, height: 58, objectFit: 'cover' }}
                            />
                            <span
                              style={{
                                position: 'absolute',
                                right: 3,
                                bottom: 3,
                                height: 16,
                                padding: '0 4px',
                                borderRadius: 4,
                                background: shot.strokes.length > 0 ? '#ef4444' : 'rgba(0,0,0,0.72)',
                                color: '#fff',
                                fontSize: 9,
                                fontWeight: 600,
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                              }}
                            >
                              <Pen size={8.5} />
                              <span>{shot.strokes.length > 0 ? shot.strokes.length : t('ws.bug.draw')}</span>
                            </span>
                          </button>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                            <span style={{ fontSize: 9.5, color: cssVar('text-muted') }}>
                              {sourceLabel(shot.source)}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setScreenshots((prev) => prev.filter((s) => s.id !== shot.id));
                                setLightbox((cur) =>
                                  cur?.list === 'main' && cur.index === idx
                                    ? null
                                    : cur?.list === 'main' && cur.index > idx
                                      ? { ...cur, index: cur.index - 1 }
                                      : cur,
                                );
                              }}
                              title={t('ws.bug.removeScreenshot')}
                              aria-label={t('ws.bug.removeScreenshot')}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: 16,
                                height: 16,
                                padding: 0,
                                borderRadius: 4,
                                border: 'none',
                                background: 'transparent',
                                color: cssVar('text-muted'),
                                cursor: 'pointer',
                              }}
                            >
                              <X size={11} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {/* Attached video clips (up to 3) */}
                  {videos.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {videos.map((clip, idx) => (
                        <div
                          key={clip.id}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5,
                            padding: 6,
                            borderRadius: 7,
                            background: cssVar('surface-solid'),
                            border: `1px solid ${cssVar('border')}`,
                          }}
                        >
                          <video
                            src={clip.objectUrl}
                            controls
                            playsInline
                            muted
                            style={{
                              width: '100%',
                              maxHeight: 140,
                              borderRadius: 5,
                              background: '#000',
                              objectFit: 'contain',
                              display: 'block',
                            }}
                          />
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                            <span style={{ fontSize: 10.5, color: cssVar('text-muted') }}>
                              {t('ws.bug.clipNumber', { n: idx + 1 })}
                              {clip.durationSec ? ` (${clip.durationSec}s)` : ''} · {formatBytes(clip.bytes)}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeVideo(clip.id)}
                              style={{
                                ...secondaryBtnStyle(),
                                padding: '2px 6px',
                                fontSize: 10,
                              }}
                            >
                              <Trash2 size={10.5} />
                              <span>{t('ws.bug.remove')}</span>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* Opt-in .krno attachment + optional public regression test opt-in */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    borderRadius: 8,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${attachKrno ? cssVar('accent-border') : cssVar('border')}`,
                    opacity: krnoInfo.tooLarge ? 0.6 : 1,
                    overflow: 'hidden',
                  }}
                >
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 8,
                      padding: '8px 10px',
                      cursor: krnoInfo.tooLarge ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={attachKrno}
                      disabled={krnoInfo.tooLarge}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setAttachKrno(checked);
                        if (checked) setConfirmNoKrno(false);
                        else setAllowPublicTest(false);
                      }}
                      style={{ marginTop: 2, accentColor: cssVar('accent') }}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: cssVar('text'),
                        }}
                      >
                        <Paperclip size={11.5} style={{ color: cssVar('accent'), flexShrink: 0 }} />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {t('ws.bug.attachFile', { filename: krnoInfo.filename })}
                        </span>
                        <span style={{ fontSize: 10.5, fontWeight: 500, color: cssVar('text-muted'), flexShrink: 0 }}>
                          ({formatBytes(krnoInfo.bytes)})
                        </span>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 10.5,
                          color: cssVar('text-muted'),
                          marginTop: 2,
                          lineHeight: 1.35,
                        }}
                      >
                        {krnoInfo.tooLarge ? (
                          t('ws.bug.krnoTooLargeHint')
                        ) : (
                          <>
                            <Lock size={10} style={{ flexShrink: 0, color: cssVar('text-faint') }} />
                            <span>{t('ws.bug.krnoPrivateHint')}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </label>

                  {attachKrno && !krnoInfo.tooLarge ? (
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                        padding: '7px 10px 8px 26px',
                        borderTop: `1px solid ${cssVar('border')}`,
                        background: allowPublicTest ? 'rgba(34, 197, 94, 0.08)' : 'rgba(255, 255, 255, 0.015)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={allowPublicTest}
                        onChange={(e) => setAllowPublicTest(e.target.checked)}
                        style={{ marginTop: 2, accentColor: '#22c55e' }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            fontSize: 11,
                            fontWeight: 600,
                            color: cssVar('text'),
                          }}
                        >
                          <FlaskConical
                            size={11}
                            style={{ color: allowPublicTest ? '#4ade80' : cssVar('text-muted'), flexShrink: 0 }}
                          />
                          <span>{t('ws.bug.allowPublicTest')}</span>
                          <span style={{ fontSize: 9.5, fontWeight: 500, color: cssVar('text-faint') }}>
                            {t('ws.bug.optional')}
                          </span>
                        </div>
                        <div style={{ fontSize: 10, color: cssVar('text-muted'), marginTop: 2, lineHeight: 1.38 }}>
                          {t('ws.bug.allowPublicTestDesc')}
                        </div>
                      </div>
                    </label>
                  ) : null}
                </div>

                {/* Diagnostics & logs collapsible preview */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    borderRadius: 8,
                    background: cssVar('surface-raised'),
                    border: `1px solid ${cssVar('border')}`,
                    overflow: 'hidden',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setShowDiagnostics((v) => !v)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      width: '100%',
                      padding: '7px 10px',
                      border: 'none',
                      background: 'transparent',
                      color: cssVar('text-muted'),
                      fontSize: 11,
                      cursor: 'pointer',
                      textAlign: 'left',
                      fontFamily: 'inherit',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                      {showDiagnostics ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      <FileCode2 size={11.5} />
                      <span style={{ fontWeight: 600, color: cssVar('text') }}>{t('ws.bug.diagLogs')}</span>
                    </span>
                    <span
                      style={{
                        fontSize: 10,
                        color: cssVar('text-faint'),
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {diag
                        ? `${diag.os} · ${diag.browser.split(' ')[0]} · ${timelineDiagSummary} · ${t('ws.bug.diagLogsCount', { n: logCount })}`
                        : t('ws.bug.autoAttached')}
                    </span>
                  </button>
                  {showDiagnostics && diag ? (
                    <div
                      style={{
                        borderTop: `1px solid ${cssVar('border')}`,
                        padding: '8px 10px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 4,
                          fontSize: 10,
                          color: cssVar('text-muted'),
                        }}
                      >
                        <span style={diagChipStyle()}>Kerno {diag.appVersion}</span>
                        <span style={diagChipStyle()}>{diag.kernelVersion}</span>
                        <span style={diagChipStyle()}>Epoch {diag.geometryEpoch}</span>
                        <span style={diagChipStyle()}>{diag.os}</span>
                        <span style={diagChipStyle()}>{diag.browser}</span>
                        {diag.hardware.deviceMemoryGb ? (
                          <span style={diagChipStyle()}>{diag.hardware.deviceMemoryGb} GB RAM</span>
                        ) : null}
                        {diag.hardware.jsHeapUsedMb !== null ? (
                          <span style={diagChipStyle()}>
                            Heap {diag.hardware.jsHeapUsedMb}
                            {diag.hardware.jsHeapLimitMb ? `/${diag.hardware.jsHeapLimitMb}` : ''} MB
                          </span>
                        ) : null}
                        {diag.hardware.cpuCores ? (
                          <span style={diagChipStyle()}>{diag.hardware.cpuCores} cores</span>
                        ) : null}
                        {diag.hardware.webglRenderer ? (
                          <span style={diagChipStyle()}>{diag.hardware.webglRenderer}</span>
                        ) : null}
                        <span style={diagChipStyle()}>
                          {diag.viewport.width}×{diag.viewport.height} @{diag.viewport.dpr}x
                        </span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          onClick={handleCopyDiag}
                          style={{
                            ...secondaryBtnStyle(),
                            padding: '3px 7px',
                            fontSize: 10.5,
                          }}
                        >
                          <Copy size={10.5} />
                          <span>{copiedDiag ? t('common.copied') : t('ws.bug.copyJson')}</span>
                        </button>
                      </div>
                      <pre
                        style={{
                          margin: 0,
                          maxHeight: 140,
                          overflow: 'auto',
                          padding: 7,
                          borderRadius: 6,
                          background: cssVar('surface-solid'),
                          border: `1px solid ${cssVar('border')}`,
                          color: cssVar('text-muted'),
                          fontSize: 10,
                          lineHeight: 1.35,
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          scrollbarWidth: 'thin',
                          scrollbarColor: `${cssVar('border-strong')} transparent`,
                        }}
                      >
                        {JSON.stringify(diag, null, 2)}
                      </pre>
                    </div>
                  ) : null}
                </div>

                {/* Inline reminder if submitting without .krno attached */}
                {confirmNoKrno ? (
                  <div
                    role="alert"
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                      padding: '9px 10px',
                      borderRadius: 8,
                      background: 'rgba(245, 158, 11, 0.12)',
                      border: '1px solid rgba(245, 158, 11, 0.42)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                      <AlertTriangle size={14} style={{ color: '#fbbf24', flexShrink: 0, marginTop: 1 }} />
                      <div style={{ fontSize: 11.5, color: cssVar('text'), lineHeight: 1.4 }}>
                        <strong>{t('ws.bug.attachConfirmTitle', { filename: krnoInfo.filename })}</strong>{' '}
                        {t('ws.bug.attachConfirmBody', { size: formatBytes(krnoInfo.bytes) })}
                      </div>
                    </div>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 6,
                        paddingLeft: 21,
                        fontSize: 10.5,
                        color: cssVar('text-muted'),
                        cursor: 'pointer',
                        lineHeight: 1.35,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={allowPublicTest}
                        onChange={(e) => setAllowPublicTest(e.target.checked)}
                        style={{ marginTop: 2, accentColor: '#22c55e' }}
                      />
                      <span>
                        {t('ws.bug.attachConfirmPublic')}
                      </span>
                    </label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setConfirmNoKrno(false)}
                        style={secondaryBtnStyle(submitting)}
                      >
                        {t('ws.bug.back')}
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void executeSubmit(false)}
                        style={secondaryBtnStyle(submitting)}
                      >
                        {t('ws.bug.submitWithoutFile')}
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => {
                          setAttachKrno(true);
                          void executeSubmit(true);
                        }}
                        style={primaryBtnStyle(submitting)}
                      >
                        <Paperclip size={12} />
                        <span>{t('ws.bug.attachAndSubmit')}</span>
                      </button>
                    </div>
                  </div>
                ) : null}

                {submitError ? (
                  <div
                    role="alert"
                    style={{
                      padding: '7px 10px',
                      borderRadius: 7,
                      background: 'rgba(239, 68, 68, 0.12)',
                      border: `1px solid ${cssVar('danger-border')}`,
                      color: cssVar('danger'),
                      fontSize: 11.5,
                      lineHeight: 1.35,
                    }}
                  >
                    {submitError}
                  </div>
                ) : null}

                {/* Footer actions */}
                {!confirmNoKrno ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      paddingTop: 2,
                    }}
                  >
                    {BUG_REPORT_CLOUD_ENABLED ? (
                      <>
                        <button
                          type="button"
                          onClick={handleDownloadBundle}
                          title={t('ws.bug.saveJsonTitle')}
                          style={secondaryBtnStyle(submitting)}
                        >
                          <Download size={12} />
                          <span>{t('ws.bug.saveJson')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={submitting}
                          {...firstTapProps(handleSubmitClick, submitting)}
                          style={
                            kind === 'feature'
                              ? {
                                  ...primaryBtnStyle(submitting),
                                  border: '1px solid rgba(192, 132, 252, 0.75)',
                                  background: '#9333ea',
                                  color: '#faf5ff',
                                }
                              : primaryBtnStyle(submitting)
                          }
                        >
                          {submitting ? <Loader2 size={12} /> : <Send size={12} />}
                          <span>
                            {submitting
                              ? t('ws.bug.submitting')
                              : kind === 'feature'
                                ? t('ws.bug.submitFeature')
                                : t('ws.bug.submitBug')}
                          </span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" onClick={handleDownloadBundle} style={secondaryBtnStyle()}>
                          <Download size={12} />
                          <span>{t('ws.bug.downloadBundle')}</span>
                        </button>
                        <button type="button" onClick={handleOpenGithubIssue} style={primaryBtnStyle()}>
                          <ExternalLink size={12} />
                          <span>{t('ws.bug.openGithubIssue')}</span>
                        </button>
                      </>
                    )}
                  </div>
                ) : null}
              </>
            )}
            </div>
          </div>
          )}
        </ToolHudShell>
      </div>

      {/* Full-screen screenshot annotator & preview modal */}
      {activeLightboxShot && lightbox !== null ? (
        <ScreenshotAnnotatorModal
          originalDataUrl={activeLightboxShot.originalDataUrl}
          initialStrokes={activeLightboxShot.strokes}
          index={lightbox.index}
          total={activeLightboxList.length}
          metaLabel={`${sourceLabel(activeLightboxShot.source)} · ${activeLightboxShot.width}×${activeLightboxShot.height} · ${formatBytes(activeLightboxShot.bytes)}`}
          onSave={(nextStrokes) => handleSaveAnnotations(lightbox.list, activeLightboxShot.id, nextStrokes)}
          onRemove={() => {
            const removeId = activeLightboxShot.id;
            if (lightbox.list === 'followup') {
              setFollowupShots((prev) => prev.filter((s) => s.id !== removeId));
            } else {
              setScreenshots((prev) => prev.filter((s) => s.id !== removeId));
            }
            setLightbox(null);
          }}
          onNavigate={
            activeLightboxList.length > 1
              ? (delta) =>
                  setLightbox({
                    ...lightbox,
                    index: (lightbox.index + delta + activeLightboxList.length) % activeLightboxList.length,
                  })
              : undefined
          }
          onClose={() => setLightbox(null)}
        />
      ) : null}
    </>
  );
};

function primaryBtnStyle(disabled = false): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    padding: '6px 11px',
    borderRadius: 7,
    border: `1px solid ${cssVar('accent')}`,
    background: cssVar('accent'),
    color: cssVar('accent-text'),
    fontSize: 11.5,
    fontWeight: 600,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.55 : 1,
    fontFamily: 'inherit',
  };
}

function secondaryBtnStyle(disabled = false): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    padding: '5px 8px',
    borderRadius: 7,
    border: `1px solid ${cssVar('border-strong')}`,
    background: cssVar('surface-solid'),
    color: cssVar('text'),
    fontSize: 11,
    fontWeight: 500,
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.5 : 1,
    fontFamily: 'inherit',
  };
}

function diagChipStyle(): React.CSSProperties {
  return {
    padding: '2px 6px',
    borderRadius: 5,
    background: cssVar('surface-solid'),
    border: `1px solid ${cssVar('border')}`,
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  };
}
