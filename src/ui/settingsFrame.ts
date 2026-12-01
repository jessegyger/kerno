/** Size and position of the Settings window only. Other tool boxes do not use this. */

export type SettingsFrame = { x: number; y: number; w: number; h: number };
export type SettingsSize = { w: number; h: number };
export type SettingsEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw' | 'move';

export const SETTINGS_FRAME_KEY = 'gcad:settings-frame:v1';
export const SETTINGS_RESIZE_EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;

const MIN_W = 560;
const MIN_H = 420;
const DEFAULT_W = 920;
const DEFAULT_H = 720;

export function defaultSettingsFrame(viewport: SettingsSize): SettingsFrame {
  const w = Math.min(DEFAULT_W, Math.max(1, viewport.w - 32));
  const h = Math.min(DEFAULT_H, Math.max(1, viewport.h - 32));
  return clampSettingsFrame(
    {
      x: Math.round((viewport.w - w) / 2),
      y: Math.round((viewport.h - h) / 2),
      w,
      h,
    },
    viewport,
  );
}

export function clampSettingsFrame(frame: SettingsFrame, viewport: SettingsSize): SettingsFrame {
  const minW = Math.min(MIN_W, Math.max(1, viewport.w));
  const minH = Math.min(MIN_H, Math.max(1, viewport.h));
  const w = Math.round(Math.max(minW, Math.min(viewport.w, frame.w)));
  const h = Math.round(Math.max(minH, Math.min(viewport.h, frame.h)));
  const x = Math.round(Math.max(0, Math.min(viewport.w - w, frame.x)));
  const y = Math.round(Math.max(0, Math.min(viewport.h - h, frame.y)));
  return { x, y, w, h };
}

/**
 * Edges and corners resize. A sideways drag on the top or bottom edge, or an
 * up-down drag on the left or right edge, moves the whole window.
 */
export function dragSettingsFrame(
  start: SettingsFrame,
  dx: number,
  dy: number,
  edge: SettingsEdge,
  viewport: SettingsSize,
): SettingsFrame {
  const minW = Math.min(MIN_W, Math.max(1, viewport.w));
  const minH = Math.min(MIN_H, Math.max(1, viewport.h));
  if (edge === 'move') {
    return clampSettingsFrame({ ...start, x: start.x + dx, y: start.y + dy }, viewport);
  }

  let x = start.x;
  let y = start.y;
  let w = start.w;
  let h = start.h;
  const right = start.x + start.w;
  const bottom = start.y + start.h;

  if (edge === 'n' || edge === 's') x = start.x + dx;
  if (edge === 'e' || edge === 'w') y = start.y + dy;
  if (edge.includes('e')) w = Math.max(minW, start.w + dx);
  if (edge.includes('s')) h = Math.max(minH, start.h + dy);
  if (edge.includes('w')) {
    const nextX = Math.min(right - minW, start.x + dx);
    x = nextX;
    w = right - nextX;
  }
  if (edge.includes('n')) {
    const nextY = Math.min(bottom - minH, start.y + dy);
    y = nextY;
    h = bottom - nextY;
  }
  return clampSettingsFrame({ x, y, w, h }, viewport);
}

export function readSettingsFrame(raw: string | null, viewport: SettingsSize): SettingsFrame {
  const fallback = defaultSettingsFrame(viewport);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<SettingsFrame>;
    const x = parsed.x;
    const y = parsed.y;
    const w = parsed.w;
    const h = parsed.h;
    if (typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number') {
      return fallback;
    }
    if (![x, y, w, h].every((n) => Number.isFinite(n))) return fallback;
    return clampSettingsFrame({ x, y, w, h }, viewport);
  } catch {
    return fallback;
  }
}

export function writeSettingsFrame(frame: SettingsFrame): string {
  return JSON.stringify({ x: frame.x, y: frame.y, w: frame.w, h: frame.h });
}

export function loadSettingsFrame(viewport: SettingsSize): SettingsFrame {
  if (typeof window === 'undefined' || !window.localStorage) return defaultSettingsFrame(viewport);
  try {
    return readSettingsFrame(window.localStorage.getItem(SETTINGS_FRAME_KEY), viewport);
  } catch {
    return defaultSettingsFrame(viewport);
  }
}

export function saveSettingsFrame(frame: SettingsFrame): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SETTINGS_FRAME_KEY, writeSettingsFrame(frame));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}
