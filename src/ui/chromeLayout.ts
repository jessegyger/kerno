/**
 * Phone-width chrome and live top-bar collision avoidance.
 * Pixel 7 is about 412 CSS pixels wide.
 */
import { useEffect, useState } from 'react';

export const PHONE_LAYOUT_MAX_PX = 640;

/** Design name row, from its top to the next row. */
export const DESIGN_BLOCK_PX = 26;
/** Toolbar pill: 38px buttons plus the pill padding and border. */
export const TOOLBAR_BLOCK_PX = 44;
/** Timeline bar height. The build stamp sits just above it. */
export const TIMELINE_HEIGHT_PX = 32;
export const STAMP_GAP_PX = 6;

export const TIMELINE_BOTTOM = 'env(safe-area-inset-bottom, 0px)';
export const STAMP_BOTTOM = `calc(${TIMELINE_HEIGHT_PX + STAMP_GAP_PX}px + env(safe-area-inset-bottom, 0px))`;
export const BUSY_BOTTOM = `calc(${TIMELINE_HEIGHT_PX + 24}px + env(safe-area-inset-bottom, 0px))`;
export const ERROR_BOTTOM = `calc(${TIMELINE_HEIGHT_PX + 8}px + env(safe-area-inset-bottom, 0px))`;
export const HUD_BOTTOM = `calc(${TIMELINE_HEIGHT_PX + 12}px + env(safe-area-inset-bottom, 0px))`;
export const DRAWER_BOTTOM = `calc(${TIMELINE_HEIGHT_PX}px + env(safe-area-inset-bottom, 0px))`;
/**
 * Lower-middle toast. Two HUD rows (46px each) sit above the timeline's
 * 12px gap, then an 8px gap, so the toast stays off the top toolbar.
 */
export const TOAST_BOTTOM_PX = TIMELINE_HEIGHT_PX + 12 + 46 * 2 + 8;
export const TOAST_BOTTOM = `calc(${TOAST_BOTTOM_PX}px + env(safe-area-inset-bottom, 0px))`;

export interface ChromeInsets {
  phone: boolean;
  designTop: number;
  toolbarTop: number;
  /** Browser starts under the toolbar, not underneath it. */
  browserTop: number;
  /** View cube, clear of the toolbar. The world origin stays at the view center. */
  viewCubeMarginX: number;
  viewCubeMarginY: number;
}

const DESKTOP: ChromeInsets = {
  phone: false,
  designTop: 6,
  toolbarTop: 6,
  browserTop: 36,
  viewCubeMarginX: 84,
  viewCubeMarginY: 82,
};

export function chromeInsets(width: number): ChromeInsets {
  if (!(width <= PHONE_LAYOUT_MAX_PX)) return DESKTOP;
  const designTop = 6;
  const toolbarTop = designTop + DESIGN_BLOCK_PX + 6;
  const browserTop = toolbarTop + TOOLBAR_BLOCK_PX + 8;
  return {
    phone: true,
    designTop,
    toolbarTop,
    browserTop,
    viewCubeMarginX: 72,
    // The cube is about 54px. Keep its top edge below the toolbar pill.
    viewCubeMarginY: toolbarTop + TOOLBAR_BLOCK_PX + 40,
  };
}

export interface DesignBarBounds {
  right: number;
  bottom: number;
}

let currentDesignBarBounds: DesignBarBounds | null = null;

/** Publishes the live right/bottom edge of the DesignBar tabs strip so top toolbars never overlap it. */
export function publishDesignBarBounds(bounds: DesignBarBounds | null): void {
  const prev = currentDesignBarBounds;
  if (
    prev === bounds ||
    (prev && bounds && Math.abs(prev.right - bounds.right) < 1 && Math.abs(prev.bottom - bounds.bottom) < 1)
  ) {
    return;
  }
  currentDesignBarBounds = bounds;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('gcad:chrome'));
  }
}

export function getDesignBarBounds(): DesignBarBounds | null {
  return currentDesignBarBounds;
}

export function useDesignBarBounds(): DesignBarBounds | null {
  const [bounds, setBounds] = useState<DesignBarBounds | null>(() => currentDesignBarBounds);
  useEffect(() => {
    const sync = () => setBounds(currentDesignBarBounds);
    sync();
    window.addEventListener('gcad:chrome', sync);
    return () => window.removeEventListener('gcad:chrome', sync);
  }, []);
  return bounds;
}

/**
 * Resolves a top-docked centered toolbar's `(left, top)` so the DesignBar tabs never cover it:
 * 1. Centered at `topFloor` if it clears `bounds.right + gap`.
 * 2. Shifted right to `bounds.right + gap` if it still fits within `vw - rightClearance` (bumping the ViewCube down if needed).
 * 3. Dropped below the tabs (`bounds.bottom + 4`) centered horizontally if there isn't room to shift right.
 */
export function avoidDesignBarTopOverlap(opts: {
  vw: number;
  measuredW: number;
  topFloor: number;
  idealLeft: number;
  bounds: DesignBarBounds | null | undefined;
  rightClearance?: number;
  gap?: number;
}): { left: number; top: number } {
  const { vw, measuredW, topFloor, idealLeft, bounds, rightClearance = 6, gap = 6 } = opts;
  if (!bounds || bounds.right <= 0) {
    return { left: idealLeft, top: topFloor };
  }
  if (idealLeft >= bounds.right + gap) {
    return { left: idealLeft, top: topFloor };
  }
  const shiftedLeft = Math.ceil(bounds.right + gap);
  if (shiftedLeft + measuredW <= vw - rightClearance) {
    return { left: shiftedLeft, top: topFloor };
  }
  const centeredBelow = Math.round(Math.max(6, Math.min(vw - measuredW - 6, (vw - measuredW) / 2)));
  return {
    left: centeredBelow,
    top: Math.max(topFloor, Math.ceil(bounds.bottom + 4)),
  };
}

let currentTopRightToolbarBottom = 0;

/** Publishes the bottom edge of any top-row toolbar overlapping the top-right ViewCube zone so the ViewCube auto-bumps below it. */
export function publishTopRightToolbarBottom(bottom: number | null): void {
  const next = bottom !== null && Number.isFinite(bottom) && bottom > 0 ? Math.ceil(bottom) : 0;
  if (next === currentTopRightToolbarBottom) return;
  currentTopRightToolbarBottom = next;
  if (typeof document !== 'undefined') {
    if (next === 0) document.documentElement.style.removeProperty('--gcad-topright-toolbar-bottom');
    else document.documentElement.style.setProperty('--gcad-topright-toolbar-bottom', `${next}px`);
    window.dispatchEvent(new Event('gcad:chrome'));
  }
}

export function topRightToolbarClearance(): number {
  return currentTopRightToolbarBottom;
}

let currentToolbarBottom: number | null = null;
let currentDockedRibbonBottom: number | null = null;

/** Computes Browser and ViewCube clearance for a floating top ribbon on tablet/desktop. */
export function computeFloatingRibbonClearance(opts: {
  rect: { left: number; right: number; top: number; bottom: number; width: number; height: number };
  vw: number;
  drawerBump?: number;
}): { toolbarBottom: number | null; topRightBottom: number | null } {
  const { rect, vw, drawerBump = 0 } = opts;
  if (rect.width <= 0 || rect.height <= 0) {
    return { toolbarBottom: null, topRightBottom: null };
  }
  const overlapsBrowser = rect.top < 160 && rect.left < drawerBump + 220;
  const overlapsViewCube = rect.top < 150 && rect.right > vw - 144;
  return {
    toolbarBottom: overlapsBrowser ? Math.ceil(rect.bottom + 8) : null,
    topRightBottom: overlapsViewCube ? Math.ceil(rect.bottom + 8) : null,
  };
}

/**
 * The world origin is the center of the canvas. On a phone that center has to
 * sit in the open view, under the toolbar, which means the canvas is the
 * visible viewport and not a taller 100vh page.
 */
/** The toolbar's bottom edge, plus a gap. The browser and the view cube stay under it. */
export function publishToolbarBottom(bottom: number | null): void {
  const next = bottom !== null && Number.isFinite(bottom) && bottom > 0 ? Math.ceil(bottom) : null;
  if (next === currentToolbarBottom) return;
  currentToolbarBottom = next;
  if (typeof document === 'undefined') return;
  if (next === null) document.documentElement.style.removeProperty('--gcad-toolbar-bottom');
  else document.documentElement.style.setProperty('--gcad-toolbar-bottom', `${next}px`);
  window.dispatchEvent(new Event('gcad:chrome'));
}

export function publishDockedRibbonBottom(bottom: number | null): void {
  const next = bottom !== null && Number.isFinite(bottom) && bottom > 0 ? Math.ceil(bottom) : null;
  if (next === currentDockedRibbonBottom) return;
  currentDockedRibbonBottom = next;
  if (typeof document === 'undefined') return;
  if (next === null) document.documentElement.style.removeProperty('--gcad-docked-ribbon-bottom');
  else document.documentElement.style.setProperty('--gcad-docked-ribbon-bottom', `${next}px`);
  window.dispatchEvent(new Event('gcad:chrome'));
}

export function dockedRibbonClearance(): number {
  if (currentDockedRibbonBottom !== null) return currentDockedRibbonBottom;
  if (typeof document === 'undefined') return 0;
  const raw = document.documentElement.style.getPropertyValue('--gcad-docked-ribbon-bottom');
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function toolbarClearance(fallback: number): number {
  if (currentToolbarBottom !== null) return currentToolbarBottom;
  if (typeof document === 'undefined') return fallback;
  const raw = document.documentElement.style.getPropertyValue('--gcad-toolbar-bottom');
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function originClearsToolbar(width: number, height: number): boolean {
  const chrome = chromeInsets(width);
  const toolbarBottom = chrome.toolbarTop + TOOLBAR_BLOCK_PX;
  return height / 2 > toolbarBottom + 24;
}

export function useChromeInsets(): ChromeInsets {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 1280 : window.innerWidth));
  useEffect(() => {
    const read = () => setWidth(window.innerWidth);
    read();
    window.addEventListener('resize', read);
    window.visualViewport?.addEventListener('resize', read);
    return () => {
      window.removeEventListener('resize', read);
      window.visualViewport?.removeEventListener('resize', read);
    };
  }, []);
  return chromeInsets(width);
}
