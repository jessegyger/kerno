import { useEffect, useState } from 'react';
import { create } from 'zustand';
import {
  PHONE_LAYOUT_MAX_PX,
  TIMELINE_HEIGHT_PX,
  TOOLBAR_BLOCK_PX,
  chromeInsets,
  dockedRibbonClearance,
  toolbarClearance,
  topRightToolbarClearance,
} from './chromeLayout';
import { type DeviceKind, detectDeviceKind } from './deviceLayout';

export type DockAnchorX = 'left' | 'center' | 'right';
export type DockAnchorY = 'top' | 'bottom';
export type DockOrientation = 'landscape' | 'portrait';
export type DockBucket = `${DeviceKind}:${DockOrientation}`;
export type HudLayoutMode = 'vertical' | 'horizontal';

/**
 * A tool is a short-lived command bar that shares the dock with every other tool.
 * A panel is a larger window (Variables, Performance, Appearance, Sketch Walker) with
 * its own position, size, and minimize/maximize chrome.
 */
export type HudVariant = 'tool' | 'panel';

export interface ToolDockSpec {
  anchorX: DockAnchorX;
  offsetX: number;
  anchorY: DockAnchorY;
  offsetY: number;
  /** Optional explicit layout override; normally inferred from zone position. */
  layoutHint?: HudLayoutMode;
}

export interface DockSize {
  width: number;
  height: number;
}

export interface ResolvedDockPlacement {
  left: number;
  top: number;
  right: number;
  bottom: number;
  pinX: DockAnchorX;
  pinY: DockAnchorY;
  layout: HudLayoutMode;
}

const STORAGE_KEY = 'gcad.toolHudDock.v1';
const VIEWPORT_EDGE_PAD = 8;
const TIMELINE_CLEARANCE = TIMELINE_HEIGHT_PX + 8;
const VERTICAL_DEFAULT_WIDTH = 200;

function readOrientation(vw: number, vh: number): DockOrientation {
  return vw >= vh ? 'landscape' : 'portrait';
}

export function getDockBucket(vw: number, vh: number, deviceKind: DeviceKind): DockBucket {
  return `${deviceKind}:${readOrientation(vw, vh)}`;
}

/**
 * Default placement per screen class:
 * - Desktop & tablet (vw > 640, landscape or portrait): upper-right right below the ViewCube.
 * - Phone-width screens (vw <= 640): bottom-center ribbon above the timeline.
 */
export function defaultToolDockSpec(
  vw: number,
  vh: number,
  _deviceKind?: DeviceKind,
): ToolDockSpec {
  if (vw > PHONE_LAYOUT_MAX_PX) {
    const chrome = chromeInsets(vw);
    const dockedClear = dockedRibbonClearance();
    const topRightClear = topRightToolbarClearance();
    const viewCubeCenterY = Math.max(
      chrome.viewCubeMarginY + dockedClear,
      topRightClear > 0 ? topRightClear + 62 : 0,
    );
    const defaultTop =
      vh < 540
        ? Math.max(8, Math.min(104, chrome.toolbarTop + TOOLBAR_BLOCK_PX + 12))
        : Math.max(132, viewCubeCenterY + 50);
    return {
      anchorX: 'right',
      offsetX: 12,
      anchorY: 'top',
      offsetY: defaultTop,
    };
  }
  return {
    anchorX: 'center',
    offsetX: 0,
    anchorY: 'bottom',
    offsetY: TIMELINE_HEIGHT_PX + 12,
  };
}

export function defaultToolDockSpecForTool(
  toolId: string | undefined,
  vw: number,
  vh: number,
  _deviceKind?: DeviceKind,
): ToolDockSpec | null {
  if (
    toolId === 'perf-log' ||
    toolId === 'changelog' ||
    toolId === 'bug-report' ||
    toolId === 'admin-bugs'
  ) {
    if (vw > PHONE_LAYOUT_MAX_PX && vw >= vh) {
      return {
        anchorX: 'right',
        offsetX: 12,
        anchorY: 'bottom',
        offsetY: TIMELINE_HEIGHT_PX + 28,
        layoutHint: 'vertical',
      };
    }
    return {
      anchorX: 'left',
      offsetX: 12,
      anchorY: 'bottom',
      offsetY: TIMELINE_HEIGHT_PX + 28,
      layoutHint: 'vertical',
    };
  }
  if (toolId === 'appearance') {
    const chrome = chromeInsets(vw);
    const dockedClear = dockedRibbonClearance();
    const topRightClear = topRightToolbarClearance();
    const viewCubeCenterY = Math.max(
      chrome.viewCubeMarginY + dockedClear,
      topRightClear > 0 ? topRightClear + 62 : 0,
    );
    if (vw > PHONE_LAYOUT_MAX_PX) {
      const defaultTop =
        vh < 540
          ? Math.max(8, Math.min(104, chrome.toolbarTop + TOOLBAR_BLOCK_PX + 12))
          : Math.max(132, viewCubeCenterY + 50);
      return {
        anchorX: 'right',
        offsetX: 12,
        anchorY: 'top',
        offsetY: defaultTop,
        layoutHint: 'vertical',
      };
    }
    return {
      anchorX: 'center',
      offsetX: 0,
      anchorY: 'bottom',
      offsetY: TIMELINE_HEIGHT_PX + 12,
      layoutHint: 'vertical',
    };
  }
  return null;
}

/**
 * Where a panel opens when it has never been moved.
 * Perf and Appearance keep their side placements; the rest open centered under the
 * toolbar, away from the shared tool dock, so a panel never lands where tools go.
 */
export function defaultPanelDockSpec(
  toolId: string | undefined,
  vw: number,
  vh: number,
  deviceKind?: DeviceKind,
): ToolDockSpec {
  const specific = defaultToolDockSpecForTool(toolId, vw, vh, deviceKind);
  if (specific) return specific;
  const chrome = chromeInsets(vw);
  return {
    anchorX: 'center',
    offsetX: 0,
    anchorY: 'top',
    // Below the live toolbar, not an assumed 44 px one: a panel must never cover the
    // dropdowns it is meant to sit under.
    offsetY: Math.max(8, toolbarClearance(chrome.toolbarTop + TOOLBAR_BLOCK_PX) + 12),
    layoutHint: 'vertical',
  };
}

/**
 * Zone-based morphing rule:
 * - Narrow viewports (< 540px wide) and short landscape screens (vh < 340) stay in flat
 *   horizontal layout so they never cover the canvas vertically.
 * - Center-top or center-bottom zone on wider screens (middle 44% horizontally, top/bottom 28% vertically)
 *   morphs to a horizontal bar.
 * - Left/right sides and corners morph to a compact vertical rectangular palette.
 */
export function inferHudLayoutFromCenter(
  centerX: number,
  centerY: number,
  vw: number,
  vh: number,
): HudLayoutMode {
  if (vw < 540 || vh < 340) return 'horizontal';
  const nx = centerX / Math.max(1, vw);
  const ny = centerY / Math.max(1, vh);
  const inCenterBandX = nx >= 0.28 && nx <= 0.72;
  const inTopOrBottomBand = ny <= 0.28 || ny >= 0.72;
  if (inCenterBandX && inTopOrBottomBand) return 'horizontal';
  return 'vertical';
}

export function inferHudLayoutFromSpec(
  spec: ToolDockSpec,
  vw: number,
  vh: number,
  estimatedSize?: Partial<DockSize>,
): HudLayoutMode {
  if (vw < 540 || vh < 340) return 'horizontal';
  if (spec.layoutHint) return spec.layoutHint;
  if (spec.anchorX === 'center') return 'horizontal';
  const estW = estimatedSize?.width ?? VERTICAL_DEFAULT_WIDTH;
  const estH = estimatedSize?.height ?? 200;
  const rawLeft = rawLeftFromSpec(spec, vw, estW);
  const rawTop = rawTopFromSpec(spec, vh, estH);
  return inferHudLayoutFromCenter(rawLeft + estW / 2, rawTop + estH / 2, vw, vh);
}

function rawLeftFromSpec(spec: ToolDockSpec, vw: number, panelW: number): number {
  if (spec.anchorX === 'left') return spec.offsetX;
  if (spec.anchorX === 'right') return vw - panelW - spec.offsetX;
  return vw / 2 - panelW / 2 + spec.offsetX;
}

function rawTopFromSpec(spec: ToolDockSpec, vh: number, panelH: number): number {
  if (spec.anchorY === 'top') return spec.offsetY;
  return vh - panelH - spec.offsetY;
}

export interface PanelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * The area a maximized panel may fill: the visible viewport below the top chrome,
 * with a small margin and the timeline left clear.
 */
export function maximizedPanelRect(vw: number, vh: number): PanelRect {
  const chrome = chromeInsets(vw);
  const margin = VIEWPORT_EDGE_PAD;
  const top = Math.max(margin, chrome.toolbarTop + TOOLBAR_BLOCK_PX + margin);
  return {
    left: margin,
    top,
    width: Math.max(240, vw - margin * 2),
    height: Math.max(160, vh - top - TIMELINE_HEIGHT_PX - margin),
  };
}

export function clampDockCoordinates(
  left: number,
  top: number,
  panelW: number,
  panelH: number,
  vw: number,
  vh: number,
): { left: number; top: number } {
  const maxLeft = Math.max(VIEWPORT_EDGE_PAD, vw - panelW - VIEWPORT_EDGE_PAD);
  const maxTop = Math.max(VIEWPORT_EDGE_PAD, vh - panelH - TIMELINE_CLEARANCE);
  return {
    left: Math.round(Math.min(maxLeft, Math.max(VIEWPORT_EDGE_PAD, left))),
    top: Math.round(Math.min(maxTop, Math.max(VIEWPORT_EDGE_PAD, top))),
  };
}

export function computeDockPlacement(
  spec: ToolDockSpec,
  panelSize: DockSize,
  vw: number,
  vh: number,
): ResolvedDockPlacement {
  const layout = inferHudLayoutFromSpec(spec, vw, vh, panelSize);
  const effectiveW = Math.max(120, Math.min(panelSize.width, vw - VIEWPORT_EDGE_PAD * 2));
  const effectiveH = Math.max(40, Math.min(panelSize.height, vh - VIEWPORT_EDGE_PAD * 2));
  const rawLeft = rawLeftFromSpec(spec, vw, effectiveW);
  const rawTop = rawTopFromSpec(spec, vh, effectiveH);
  const clamped = clampDockCoordinates(rawLeft, rawTop, effectiveW, effectiveH, vw, vh);
  const right = Math.max(
    VIEWPORT_EDGE_PAD,
    Math.min(Math.max(VIEWPORT_EDGE_PAD, vw - effectiveW - VIEWPORT_EDGE_PAD), spec.anchorX === 'right' ? spec.offsetX : vw - clamped.left - effectiveW),
  );
  const bottom = Math.max(
    TIMELINE_CLEARANCE,
    Math.min(Math.max(TIMELINE_CLEARANCE, vh - effectiveH - VIEWPORT_EDGE_PAD), spec.anchorY === 'bottom' ? spec.offsetY : vh - clamped.top - effectiveH),
  );
  return {
    ...clamped,
    right: Math.round(right),
    bottom: Math.round(bottom),
    pinX: spec.anchorX,
    pinY: spec.anchorY,
    layout,
  };
}

export function specFromRect(
  left: number,
  top: number,
  panelSize: DockSize,
  vw: number,
  vh: number,
): ToolDockSpec {
  const centerX = left + panelSize.width / 2;
  const centerY = top + panelSize.height / 2;
  const layout = inferHudLayoutFromCenter(centerX, centerY, vw, vh);

  let anchorX: DockAnchorX;
  let offsetX: number;
  if (layout === 'horizontal' && Math.abs(centerX - vw / 2) <= vw * 0.18) {
    anchorX = 'center';
    offsetX = Math.round(centerX - vw / 2);
  } else if (centerX >= vw / 2) {
    anchorX = 'right';
    offsetX = Math.round(Math.max(VIEWPORT_EDGE_PAD, vw - (left + panelSize.width)));
  } else {
    anchorX = 'left';
    offsetX = Math.round(Math.max(VIEWPORT_EDGE_PAD, left));
  }

  let anchorY: DockAnchorY;
  let offsetY: number;
  if (centerY >= vh / 2) {
    anchorY = 'bottom';
    offsetY = Math.round(Math.max(TIMELINE_CLEARANCE, vh - (top + panelSize.height)));
  } else {
    anchorY = 'top';
    offsetY = Math.round(Math.max(VIEWPORT_EDGE_PAD, top));
  }

  return { anchorX, offsetX, anchorY, offsetY, layoutHint: layout };
}

type DockMap = Partial<Record<DockBucket, ToolDockSpec>>;
export type ToolDockMap = Record<string, DockMap>;
export type ToolSizeMap = Record<string, DockSize>;

export interface ToolHudLayoutSnapshot {
  docks: DockMap;
  toolDocks: ToolDockMap;
  toolSizes: ToolSizeMap;
  panelMinimized?: Record<string, boolean>;
}

function isValidSpec(v: unknown): v is ToolDockSpec {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const validX = o.anchorX === 'left' || o.anchorX === 'center' || o.anchorX === 'right';
  const validY = o.anchorY === 'top' || o.anchorY === 'bottom';
  const validHint =
    o.layoutHint === undefined || o.layoutHint === 'vertical' || o.layoutHint === 'horizontal';
  return (
    validX &&
    validY &&
    validHint &&
    typeof o.offsetX === 'number' &&
    Number.isFinite(o.offsetX) &&
    typeof o.offsetY === 'number' &&
    Number.isFinite(o.offsetY)
  );
}

function isValidSize(v: unknown): v is DockSize {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.width === 'number' &&
    Number.isFinite(o.width) &&
    o.width >= 120 &&
    o.width <= 2400 &&
    typeof o.height === 'number' &&
    Number.isFinite(o.height) &&
    o.height >= 40 &&
    o.height <= 2400
  );
}

function sanitizeDockMap(raw: unknown): DockMap {
  if (!raw || typeof raw !== 'object') return {};
  const result: DockMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isValidSpec(v)) {
      result[k as DockBucket] = {
        anchorX: v.anchorX,
        offsetX: Math.round(v.offsetX),
        anchorY: v.anchorY,
        offsetY: Math.round(v.offsetY),
        ...(v.layoutHint ? { layoutHint: v.layoutHint } : {}),
      };
    }
  }
  return result;
}

export function sanitizeToolHudLayout(raw: unknown): ToolHudLayoutSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  // New structured format: { docks, toolDocks, toolSizes, panelMinimized }
  if ('docks' in obj || 'toolDocks' in obj || 'toolSizes' in obj || 'panelMinimized' in obj) {
    const docks = sanitizeDockMap(obj.docks);
    const toolDocks: ToolDockMap = {};
    if (obj.toolDocks && typeof obj.toolDocks === 'object') {
      for (const [toolId, rawMap] of Object.entries(obj.toolDocks as Record<string, unknown>)) {
        const cleanId = toolId.trim().slice(0, 80);
        if (!cleanId) continue;
        const cleanMap = sanitizeDockMap(rawMap);
        if (Object.keys(cleanMap).length > 0) toolDocks[cleanId] = cleanMap;
      }
    }
    const toolSizes: ToolSizeMap = {};
    if (obj.toolSizes && typeof obj.toolSizes === 'object') {
      for (const [toolId, rawSize] of Object.entries(obj.toolSizes as Record<string, unknown>)) {
        const cleanId = toolId.trim().slice(0, 80);
        if (!cleanId || !isValidSize(rawSize)) continue;
        toolSizes[cleanId] = {
          width: Math.round(rawSize.width),
          height: Math.round(rawSize.height),
        };
      }
    }
    const panelMinimized: Record<string, boolean> = {};
    if (obj.panelMinimized && typeof obj.panelMinimized === 'object') {
      for (const [toolId, rawFlag] of Object.entries(obj.panelMinimized as Record<string, unknown>)) {
        const cleanId = toolId.trim().slice(0, 80);
        if (!cleanId || rawFlag !== true) continue;
        panelMinimized[cleanId] = true;
      }
    }
    return { docks, toolDocks, toolSizes, panelMinimized };
  }
  // Legacy flat DockMap format
  const legacyDocks = sanitizeDockMap(obj);
  if (Object.keys(legacyDocks).length > 0) {
    return { docks: legacyDocks, toolDocks: {}, toolSizes: {} };
  }
  return undefined;
}

function loadPersistedLayout(): ToolHudLayoutSnapshot {
  if (typeof window === 'undefined') return { docks: {}, toolDocks: {}, toolSizes: {}, panelMinimized: {} };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { docks: {}, toolDocks: {}, toolSizes: {}, panelMinimized: {} };
    return sanitizeToolHudLayout(JSON.parse(raw)) ?? { docks: {}, toolDocks: {}, toolSizes: {}, panelMinimized: {} };
  } catch {
    return { docks: {}, toolDocks: {}, toolSizes: {}, panelMinimized: {} };
  }
}

function savePersistedLayout(snapshot: ToolHudLayoutSnapshot): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

interface ToolDockStoreState {
  docks: DockMap;
  toolDocks: ToolDockMap;
  toolSizes: ToolSizeMap;
  panelMinimized: Record<string, boolean>;
  setDockForBucket: (bucket: DockBucket, spec: ToolDockSpec) => void;
  resetDockForBucket: (bucket: DockBucket) => void;
  setToolDock: (toolId: string, bucket: DockBucket, spec: ToolDockSpec) => void;
  setToolSize: (toolId: string, size: DockSize) => void;
  clearToolSize: (toolId: string) => void;
  setPanelMinimized: (toolId: string, minimized: boolean) => void;
  resetToolLayout: (toolId: string, bucket: DockBucket) => void;
  applyLayoutSnapshot: (snapshot: ToolHudLayoutSnapshot) => void;
  resetAllToolLayouts: () => void;
}

const initialLayout = loadPersistedLayout();

export const useToolDockStore = create<ToolDockStoreState>((set) => ({
  docks: initialLayout.docks,
  toolDocks: initialLayout.toolDocks,
  toolSizes: initialLayout.toolSizes,
  panelMinimized: initialLayout.panelMinimized ?? {},
  setDockForBucket: (bucket, spec) =>
    set((state) => {
      const next = { ...state.docks, [bucket]: spec };
      savePersistedLayout({ docks: next, toolDocks: state.toolDocks, toolSizes: state.toolSizes, panelMinimized: state.panelMinimized });
      return { docks: next };
    }),
  resetDockForBucket: (bucket) =>
    set((state) => {
      if (!(bucket in state.docks)) return state;
      const next = { ...state.docks };
      delete next[bucket];
      savePersistedLayout({ docks: next, toolDocks: state.toolDocks, toolSizes: state.toolSizes, panelMinimized: state.panelMinimized });
      return { docks: next };
    }),
  setToolDock: (toolId, bucket, spec) =>
    set((state) => {
      const prevForTool = state.toolDocks[toolId] ?? {};
      const nextToolDocks: ToolDockMap = {
        ...state.toolDocks,
        [toolId]: { ...prevForTool, [bucket]: spec },
      };
      savePersistedLayout({ docks: state.docks, toolDocks: nextToolDocks, toolSizes: state.toolSizes, panelMinimized: state.panelMinimized });
      return { toolDocks: nextToolDocks };
    }),
  setToolSize: (toolId, size) =>
    set((state) => {
      const cleanSize: DockSize = { width: Math.round(size.width), height: Math.round(size.height) };
      const nextToolSizes: ToolSizeMap = { ...state.toolSizes, [toolId]: cleanSize };
      savePersistedLayout({ docks: state.docks, toolDocks: state.toolDocks, toolSizes: nextToolSizes, panelMinimized: state.panelMinimized });
      return { toolSizes: nextToolSizes };
    }),
  clearToolSize: (toolId) =>
    set((state) => {
      if (!state.toolSizes[toolId]) return state;
      const nextToolSizes: ToolSizeMap = { ...state.toolSizes };
      delete nextToolSizes[toolId];
      savePersistedLayout({ docks: state.docks, toolDocks: state.toolDocks, toolSizes: nextToolSizes, panelMinimized: state.panelMinimized });
      return { toolSizes: nextToolSizes };
    }),
  setPanelMinimized: (toolId, minimized) =>
    set((state) => {
      const currently = !!state.panelMinimized[toolId];
      if (currently === minimized) return state;
      const nextPanelMinimized: Record<string, boolean> = { ...state.panelMinimized };
      if (minimized) {
        nextPanelMinimized[toolId] = true;
      } else {
        delete nextPanelMinimized[toolId];
      }
      savePersistedLayout({
        docks: state.docks,
        toolDocks: state.toolDocks,
        toolSizes: state.toolSizes,
        panelMinimized: nextPanelMinimized,
      });
      return { panelMinimized: nextPanelMinimized };
    }),
  resetToolLayout: (toolId, bucket) =>
    set((state) => {
      const nextToolDocks = { ...state.toolDocks };
      if (nextToolDocks[toolId]) {
        const perBucket = { ...nextToolDocks[toolId] };
        delete perBucket[bucket];
        if (Object.keys(perBucket).length === 0) {
          delete nextToolDocks[toolId];
        } else {
          nextToolDocks[toolId] = perBucket;
        }
      }
      const nextToolSizes = { ...state.toolSizes };
      delete nextToolSizes[toolId];
      const nextPanelMinimized = { ...state.panelMinimized };
      delete nextPanelMinimized[toolId];
      savePersistedLayout({
        docks: state.docks,
        toolDocks: nextToolDocks,
        toolSizes: nextToolSizes,
        panelMinimized: nextPanelMinimized,
      });
      return { toolDocks: nextToolDocks, toolSizes: nextToolSizes, panelMinimized: nextPanelMinimized };
    }),
  applyLayoutSnapshot: (snapshot) =>
    set(() => {
      const clean = {
        docks: { ...snapshot.docks },
        toolDocks: Object.fromEntries(
          Object.entries(snapshot.toolDocks).map(([k, v]) => [k, { ...v }]),
        ),
        toolSizes: Object.fromEntries(
          Object.entries(snapshot.toolSizes).map(([k, v]) => [k, { ...v }]),
        ),
        panelMinimized: { ...(snapshot.panelMinimized ?? {}) },
      };
      savePersistedLayout(clean);
      return clean;
    }),
  resetAllToolLayouts: () =>
    set(() => {
      const empty = { docks: {}, toolDocks: {}, toolSizes: {}, panelMinimized: {} };
      savePersistedLayout(empty);
      return empty;
    }),
}));

export function exportToolHudLayout(): ToolHudLayoutSnapshot {
  const s = useToolDockStore.getState();
  return {
    docks: { ...s.docks },
    toolDocks: Object.fromEntries(
      Object.entries(s.toolDocks).map(([k, v]) => [k, { ...v }]),
    ),
    toolSizes: Object.fromEntries(
      Object.entries(s.toolSizes).map(([k, v]) => [k, { ...v }]),
    ),
    panelMinimized: { ...s.panelMinimized },
  };
}

export function applyToolHudLayout(snapshot: ToolHudLayoutSnapshot | undefined): void {
  if (!snapshot) return;
  useToolDockStore.getState().applyLayoutSnapshot(snapshot);
}

export function useViewportRect(): { width: number; height: number; deviceKind: DeviceKind } {
  const [state, setState] = useState(() => ({
    width: typeof window === 'undefined' ? 1280 : window.innerWidth,
    height: typeof window === 'undefined' ? 800 : window.innerHeight,
    deviceKind: detectDeviceKind(),
    topRightClear: topRightToolbarClearance(),
    dockedClear: dockedRibbonClearance(),
  }));

  useEffect(() => {
    const update = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      const deviceKind = detectDeviceKind();
      const topRightClear = topRightToolbarClearance();
      const dockedClear = dockedRibbonClearance();
      setState((prev) =>
        prev.width === width &&
        prev.height === height &&
        prev.deviceKind === deviceKind &&
        prev.topRightClear === topRightClear &&
        prev.dockedClear === dockedClear
          ? prev
          : { width, height, deviceKind, topRightClear, dockedClear },
      );
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    window.addEventListener('gcad:chrome', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      window.removeEventListener('gcad:chrome', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, []);

  return state;
}
