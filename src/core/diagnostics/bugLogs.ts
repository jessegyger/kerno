/**
 * Lightweight runtime diagnostics & ring-buffer log collector for bug reports.
 *
 * Captures recent console warnings/errors, uncaught exceptions, unhandled promise
 * rejections, and toast messages while scrubbing common secret/token patterns so
 * API keys or auth headers are never included in bug reports.
 */

export type BugLogLevel = 'warn' | 'error' | 'uncaught' | 'rejection' | 'toast';

export interface BugLogEntry {
  at: string;
  level: BugLogLevel;
  message: string;
}

export interface BugDiagnosticsSettings {
  themeMode: string;
  themeOverrideCount: number;
  projection: string;
  displayUnit: string;
  touchKeys: string;
  quickActions: string;
  autoLookAtSketch: boolean;
  showGroundGrid: boolean;
  gridSnap: boolean;
  workflowPreset: string;
  toolbarButtonSize: number;
  toolbars: Array<{
    id: string;
    dock: string;
    orientation: string;
    itemCount: number;
  }>;
  graphics: Record<string, unknown>;
  navigation: {
    preset: string;
    orbitMode: string;
    orbit: string;
    orbitAlt: string;
    pan: string;
    panAlt: string;
    dragZoom: string;
    reverseZoom: boolean;
  };
  customKeybindings: Record<string, string | string[]>;
}

export interface BugDiagnosticsSnapshot {
  capturedAt: string;
  appVersion: string;
  kernelVersion: string;
  geometryEpoch: number;
  urlPath: string;
  online: boolean;
  os: string;
  browser: string;
  userAgent: string;
  language: string;
  viewport: { width: number; height: number; dpr: number };
  screen: { width: number; height: number };
  hardware: {
    cpuCores: number | null;
    deviceMemoryGb: number | null;
    maxTouchPoints: number;
    coarsePointer: boolean;
    jsHeapUsedMb: number | null;
    jsHeapTotalMb: number | null;
    jsHeapLimitMb: number | null;
    webglRenderer: string | null;
    webglVendor: string | null;
  };
  cad: {
    designName: string;
    featureCount: number;
    bodyCount: number;
    sketchCount: number;
    activeTool: string | null;
    kernelStatus: string;
    kernelError: string | null;
    kernelMemoryMb: number | null;
    computeBackend: string;
    activeSketchId: string | null;
    featureIssues: Array<{
      id: string;
      name: string;
      type: string;
      status: string;
      message?: string;
    }>;
    recentPerf: Array<{
      engine: string;
      op: string;
      ms: number;
      detail?: string;
    }>;
  };
  settings?: BugDiagnosticsSettings;
  recentToasts: BugLogEntry[];
  recentLogs: BugLogEntry[];
}

const MAX_LOG_ENTRIES = 60;
const MAX_TOAST_ENTRIES = 20;
const MAX_LINE_LEN = 500;

const logBuffer: BugLogEntry[] = [];
const toastBuffer: BugLogEntry[] = [];
let installed = false;
let cachedWebglInfo: { renderer: string | null; vendor: string | null } | null = null;

/** Redact API keys, Bearer tokens, JWTs, and common secrets from log lines. */
export function sanitizeLogText(input: string): string {
  let out = input
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|xai-[A-Za-z0-9_-]{12,}|whsec_[A-Za-z0-9_-]{12,})\b/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]')
    .replace(/(api[_-]?key|authorization|token|secret|password)\s*[:=]\s*(['"]?)[^\s,'"]{8,}\2/gi, '$1=[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim();
  if (out.length > MAX_LINE_LEN) {
    out = `${out.slice(0, MAX_LINE_LEN - 1)}…`;
  }
  return out;
}

function formatLogArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) {
    const stackLine = arg.stack?.split('\n').slice(0, 3).join(' | ');
    return stackLine || `${arg.name}: ${arg.message}`;
  }
  if (typeof arg === 'number' || typeof arg === 'boolean' || arg === null || arg === undefined) {
    return String(arg);
  }
  try {
    return JSON.stringify(arg);
  } catch {
    return Object.prototype.toString.call(arg);
  }
}

function pushBounded(target: BugLogEntry[], entry: BugLogEntry, limit: number): void {
  target.push(entry);
  if (target.length > limit) {
    target.splice(0, target.length - limit);
  }
}

export function recordBugLog(level: BugLogLevel, message: string): void {
  const clean = sanitizeLogText(message);
  if (!clean) return;
  const entry: BugLogEntry = {
    at: new Date().toISOString(),
    level,
    message: clean,
  };
  if (level === 'toast') {
    pushBounded(toastBuffer, entry, MAX_TOAST_ENTRIES);
  } else {
    pushBounded(logBuffer, entry, MAX_LOG_ENTRIES);
  }
}

export function getRecentBugLogs(): BugLogEntry[] {
  return [...logBuffer];
}

export function getRecentToastLogs(): BugLogEntry[] {
  return [...toastBuffer];
}

/** Test helper to reset captured logs. */
export function clearBugLogs(): void {
  logBuffer.length = 0;
  toastBuffer.length = 0;
}

/**
 * Installs console.warn/console.error + window error/rejection capture once.
 * Safe to call multiple times (idempotent) and safe in Node/SSR environments.
 */
export function installBugLogCapture(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);

  console.warn = (...args: unknown[]) => {
    try {
      recordBugLog('warn', args.map(formatLogArg).join(' '));
    } catch {
      // Never break console logging
    }
    origWarn(...args);
  };

  console.error = (...args: unknown[]) => {
    try {
      recordBugLog('error', args.map(formatLogArg).join(' '));
    } catch {
      // Never break console logging
    }
    origError(...args);
  };

  window.addEventListener('error', (event: ErrorEvent) => {
    const loc = event.filename ? ` (${event.filename.split('/').pop()}:${event.lineno}:${event.colno})` : '';
    const detail = event.error instanceof Error ? formatLogArg(event.error) : event.message || 'Uncaught error';
    recordBugLog('uncaught', `${detail}${loc}`);
  });

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    recordBugLog('rejection', formatLogArg(event.reason ?? 'Unhandled promise rejection'));
  });
}

export function parseOsFromUserAgent(ua: string, platform?: string): string {
  const s = ua || '';
  if (/iPad/i.test(s) || (/Macintosh/i.test(s) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)) {
    const m = s.match(/OS (\d+[_\d]*)/);
    return `iPadOS${m ? ` ${m[1].replace(/_/g, '.')}` : ''}`;
  }
  if (/iPhone/i.test(s)) {
    const m = s.match(/iPhone OS (\d+[_\d]*)/);
    return `iOS${m ? ` ${m[1].replace(/_/g, '.')}` : ''}`;
  }
  if (/Android/i.test(s)) {
    const m = s.match(/Android\s+([\d.]+)/);
    return `Android${m ? ` ${m[1]}` : ''}`;
  }
  if (/Windows NT/i.test(s)) {
    const m = s.match(/Windows NT\s+([\d.]+)/);
    const ver = m?.[1];
    if (ver === '10.0') return 'Windows 10/11';
    return `Windows${ver ? ` (${ver})` : ''}`;
  }
  if (/Mac OS X/i.test(s)) {
    const m = s.match(/Mac OS X\s+(\d+[_\d.]*)/);
    return `macOS${m ? ` ${m[1].replace(/_/g, '.')}` : ''}`;
  }
  if (/CrOS/i.test(s)) return 'ChromeOS';
  if (/Linux/i.test(s)) return 'Linux';
  return platform || 'Unknown OS';
}

export function parseBrowserFromUserAgent(ua: string): string {
  const s = ua || '';
  const edg = s.match(/Edg(?:A|iOS)?\/([\d.]+)/);
  if (edg) return `Edge ${edg[1]}`;
  const opr = s.match(/(?:OPR|Opera)\/([\d.]+)/);
  if (opr) return `Opera ${opr[1]}`;
  const fx = s.match(/(?:Firefox|FxiOS)\/([\d.]+)/);
  if (fx) return `Firefox ${fx[1]}`;
  const crios = s.match(/CriOS\/([\d.]+)/);
  if (crios) return `Chrome (iOS) ${crios[1]}`;
  const chrome = s.match(/Chrome\/([\d.]+)/);
  if (chrome) return `Chrome ${chrome[1]}`;
  const safari = s.match(/Version\/([\d.]+).*Safari\//);
  if (safari) return `Safari ${safari[1]}`;
  if (/Safari\//.test(s)) return 'Safari';
  return 'Unknown Browser';
}

function readWebglInfo(): { renderer: string | null; vendor: string | null } {
  if (cachedWebglInfo) return cachedWebglInfo;
  cachedWebglInfo = { renderer: null, vendor: null };
  if (typeof document === 'undefined') return cachedWebglInfo;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) return cachedWebglInfo;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const vendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    cachedWebglInfo = {
      renderer: typeof renderer === 'string' && renderer.trim() ? renderer.trim().slice(0, 140) : null,
      vendor: typeof vendor === 'string' && vendor.trim() ? vendor.trim().slice(0, 140) : null,
    };
    const lose = gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
  } catch {
    // Ignore restricted WebGL contexts
  }
  return cachedWebglInfo;
}

export interface CollectDiagnosticsInput {
  appVersion: string;
  kernelVersion: string;
  geometryEpoch: number;
  designName: string;
  featureCount: number;
  bodyCount: number;
  sketchCount: number;
  activeTool: string | null;
  kernelStatus: string;
  kernelError: string | null;
  kernelMemoryMb: number | null;
  computeBackend: string;
  activeSketchId: string | null;
  featureIssues: Array<{
    id: string;
    name: string;
    type: string;
    status: string;
    message?: string;
  }>;
  recentPerf: Array<{
    engine: string;
    op: string;
    ms: number;
    detail?: string;
  }>;
  settings?: BugDiagnosticsSettings;
}

export function collectBugDiagnostics(input: CollectDiagnosticsInput): BugDiagnosticsSnapshot {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;
  const ua = nav?.userAgent ?? '';
  const navExtra = nav as (Navigator & { deviceMemory?: number }) | undefined;
  const perfExtra = (typeof performance !== 'undefined' ? performance : undefined) as
    | (Performance & {
        memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
      })
    | undefined;
  const mem = perfExtra?.memory;
  const toMb = (bytes: number | undefined): number | null =>
    typeof bytes === 'number' && Number.isFinite(bytes) ? Math.round((bytes / (1024 * 1024)) * 10) / 10 : null;
  const webgl = readWebglInfo();

  return {
    capturedAt: new Date().toISOString(),
    appVersion: input.appVersion,
    kernelVersion: input.kernelVersion,
    geometryEpoch: input.geometryEpoch,
    urlPath: win?.location?.pathname ?? '/',
    online: nav?.onLine ?? true,
    os: parseOsFromUserAgent(ua, nav?.platform),
    browser: parseBrowserFromUserAgent(ua),
    userAgent: ua.slice(0, 260),
    language: nav?.language ?? 'en',
    viewport: {
      width: win?.innerWidth ?? 0,
      height: win?.innerHeight ?? 0,
      dpr: typeof win?.devicePixelRatio === 'number' ? Math.round(win.devicePixelRatio * 100) / 100 : 1,
    },
    screen: {
      width: win?.screen?.width ?? 0,
      height: win?.screen?.height ?? 0,
    },
    hardware: {
      cpuCores: typeof nav?.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : null,
      deviceMemoryGb: typeof navExtra?.deviceMemory === 'number' ? navExtra.deviceMemory : null,
      maxTouchPoints: typeof nav?.maxTouchPoints === 'number' ? nav.maxTouchPoints : 0,
      coarsePointer: Boolean(win?.matchMedia?.('(pointer: coarse)').matches),
      jsHeapUsedMb: toMb(mem?.usedJSHeapSize),
      jsHeapTotalMb: toMb(mem?.totalJSHeapSize),
      jsHeapLimitMb: toMb(mem?.jsHeapSizeLimit),
      webglRenderer: webgl.renderer,
      webglVendor: webgl.vendor,
    },
    cad: {
      designName: input.designName.slice(0, 120),
      featureCount: input.featureCount,
      bodyCount: input.bodyCount,
      sketchCount: input.sketchCount,
      activeTool: input.activeTool,
      kernelStatus: input.kernelStatus,
      kernelError: input.kernelError ? sanitizeLogText(input.kernelError) : null,
      kernelMemoryMb:
        typeof input.kernelMemoryMb === 'number' && Number.isFinite(input.kernelMemoryMb)
          ? Math.round(input.kernelMemoryMb * 10) / 10
          : null,
      computeBackend: input.computeBackend,
      activeSketchId: input.activeSketchId,
      featureIssues: input.featureIssues.slice(0, 25).map((f) => ({
        ...f,
        message: f.message ? sanitizeLogText(f.message) : undefined,
      })),
      recentPerf: input.recentPerf.slice(0, 12).map((p) => ({
        engine: p.engine,
        op: p.op.slice(0, 80),
        ms: Math.round(p.ms * 10) / 10,
        ...(p.detail ? { detail: p.detail.slice(0, 120) } : {}),
      })),
    },
    ...(input.settings ? { settings: input.settings } : {}),
    recentToasts: getRecentToastLogs(),
    recentLogs: getRecentBugLogs(),
  };
}
