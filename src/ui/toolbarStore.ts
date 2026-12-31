import { create } from 'zustand';
import {
  applyToolHudLayout,
  exportToolHudLayout,
  sanitizeToolHudLayout,
  type ToolHudLayoutSnapshot,
} from './toolDockStore';
import {
  applyFusionRibbonLayout,
  exportFusionRibbonLayout,
  sanitizeFusionRibbonLayout,
  type FusionRibbonLayoutSnapshot,
} from './fusionRibbonLayout';
import {
  avoidDesignBarTopOverlap,
  TIMELINE_HEIGHT_PX,
  type ChromeInsets,
  type DesignBarBounds,
} from './chromeLayout';
import { useSettingsStore } from './settingsStore';
import { useTouchKeysStore } from './touchKeysStore';
import { detectDeviceKind } from './deviceLayout';
import {
  normalizeShortcut,
  parseKeybindingEntry,
  serializeKeybindingList,
  type KeybindingMap,
} from './keybindings';

export type ToolbarMenuId = 'sketch' | 'constraints' | 'solid' | 'primitives' | 'construction' | 'plugins' | 'file';
export type TouchKeyId = 'esc' | 'x' | 'del' | 'numpad' | 'enter' | 's' | 'shift';

export type ToolbarItem =
  | { kind: 'menu'; menuId: ToolbarMenuId }
  | { kind: 'tool'; toolId: string }
  | { kind: 'divider'; id: string }
  | { kind: 'key'; keyId: TouchKeyId };

export type ToolbarDockEdge = 'top' | 'bottom' | 'left' | 'right' | 'float';
export type ToolbarOrientation = 'horizontal' | 'vertical';
export type WorkflowPreset = 'minimal' | 'fusion';

export type FusionDropdownPlacement = 'bottom' | 'inline' | 'topbar';

export interface FusionRibbonStyle {
  /** Show tool text labels under icons on desktop/tablet (default true). */
  showLabels: boolean;
  /** Tool label font size in px (default 10, range 6..24). */
  labelSize: number;
  /** Gap between tool icons in px (default 2, range 0..32). */
  iconSpacing: number;
  /** Ribbon background opacity percent (default 100, range 0..100). */
  opacity: number;
  /** Where category dropdowns (Sketch, Create, Shapes, etc.) appear: below groups, inline with tools, or compact in the top bar. */
  dropdownPlacement: FusionDropdownPlacement;
  /** When dropdownPlacement is 'inline', keep tools grouped with invisible-until-hovered drag-to-expand handles (default false = free-form). */
  inlineGrouped: boolean;
  /** When dropdownPlacement is 'topbar', show category names next to the icons (default false). */
  topbarShowLabels: boolean;
  /** When dropdownPlacement is 'topbar', allow dragging each dropdown freely anywhere along the top bar (default false = centered row). */
  topbarFreeMove: boolean;
}

export const DEFAULT_FUSION_RIBBON_STYLE: FusionRibbonStyle = {
  showLabels: true,
  labelSize: 10,
  iconSpacing: 2,
  opacity: 100,
  dropdownPlacement: 'bottom',
  inlineGrouped: false,
  topbarShowLabels: false,
  topbarFreeMove: false,
};

export function sanitizeFusionRibbonStyle(raw: unknown): FusionRibbonStyle {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_FUSION_RIBBON_STYLE };
  const obj = raw as Record<string, unknown>;
  const showLabels = typeof obj.showLabels === 'boolean' ? obj.showLabels : DEFAULT_FUSION_RIBBON_STYLE.showLabels;
  const labelSize =
    typeof obj.labelSize === 'number' && Number.isFinite(obj.labelSize)
      ? Math.round(Math.min(24, Math.max(6, obj.labelSize)))
      : DEFAULT_FUSION_RIBBON_STYLE.labelSize;
  const iconSpacing =
    typeof obj.iconSpacing === 'number' && Number.isFinite(obj.iconSpacing)
      ? Math.round(Math.min(32, Math.max(0, obj.iconSpacing)))
      : DEFAULT_FUSION_RIBBON_STYLE.iconSpacing;
  const opacity =
    typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)
      ? Math.round(Math.min(100, Math.max(0, obj.opacity)))
      : DEFAULT_FUSION_RIBBON_STYLE.opacity;
  const dropdownPlacement: FusionDropdownPlacement =
    obj.dropdownPlacement === 'inline' || obj.dropdownPlacement === 'topbar' || obj.dropdownPlacement === 'bottom'
      ? obj.dropdownPlacement
      : obj.inlineDropdowns === true
        ? 'inline'
        : DEFAULT_FUSION_RIBBON_STYLE.dropdownPlacement;
  const inlineGrouped =
    typeof obj.inlineGrouped === 'boolean' ? obj.inlineGrouped : DEFAULT_FUSION_RIBBON_STYLE.inlineGrouped;
  const topbarShowLabels =
    typeof obj.topbarShowLabels === 'boolean' ? obj.topbarShowLabels : DEFAULT_FUSION_RIBBON_STYLE.topbarShowLabels;
  const topbarFreeMove =
    typeof obj.topbarFreeMove === 'boolean' ? obj.topbarFreeMove : DEFAULT_FUSION_RIBBON_STYLE.topbarFreeMove;
  return { showLabels, labelSize, iconSpacing, opacity, dropdownPlacement, inlineGrouped, topbarShowLabels, topbarFreeMove };
}

export interface ToolbarInstance {
  id: string;
  items: ToolbarItem[];
  dock: ToolbarDockEdge;
  x: number;
  y: number;
  centered?: boolean;
  orientation: ToolbarOrientation;
  /** Optional per-toolbar button size override (px); falls back to global `buttonSize` when unset. */
  buttonSize?: number;
}

export interface WorkspaceProfilePayload {
  version: 1;
  buttonSize: number;
  workflowPreset: WorkflowPreset;
  toolbars: ToolbarInstance[];
  /** Custom keybinding overrides (commandId -> single shortcut string or list of bindings). */
  keybindings: KeybindingMap;
  /** Fusion 360 Ribbon visual customization (labels, text size, icon spacing, opacity). */
  fusionRibbonStyle?: FusionRibbonStyle;
  /** Fusion 360 Ribbon layout snapshot (position, docked/locked, pinned tools, inline & top-bar order/positions). */
  fusionRibbonLayout?: FusionRibbonLayoutSnapshot;
  /** Saved per-tool HUD window positions and corner-resized dimensions. */
  toolHudLayout?: ToolHudLayoutSnapshot;
}

export interface ToolbarRect {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
  start: number;
  end: number;
}

export interface ResolvedToolbarPosition {
  left: number;
  top: number;
  orientation: ToolbarOrientation;
}

export interface SnappedToolbarResult {
  dock: ToolbarDockEdge;
  x: number;
  y: number;
  centered: boolean;
  orientation: ToolbarOrientation;
  left: number;
  top: number;
  snapGuide: SnapGuide | null;
}

export const MIN_TOOLBAR_BUTTON_SIZE = 16;
export const MAX_TOOLBAR_BUTTON_SIZE = 140;
export const DEFAULT_TOOLBAR_BUTTON_SIZE = 38;
export const DEFAULT_PHONE_TOOLBAR_BUTTON_SIZE = 32;

export function defaultButtonSizeForDevice(): number {
  return detectDeviceKind() === 'phone' ? DEFAULT_PHONE_TOOLBAR_BUTTON_SIZE : DEFAULT_TOOLBAR_BUTTON_SIZE;
}

const STORAGE_KEY = 'gcad:toolbars:v1';
const PRIMITIVES_MIGRATION_KEY = 'gcad:toolbars:migratedPrimitives:v1';
const CLOUD_SAVED_KEY = 'gcad:toolbars:cloudSaved:v1';
const CENTER_SNAP_PX = 16;
const MAGNET_SNAP_PX = 16;
const VIEWPORT_PAD = 6;

const VALID_MENU_IDS = new Set<ToolbarMenuId>(['sketch', 'solid', 'primitives', 'constraints', 'construction', 'plugins', 'file']);
const VALID_TOUCH_KEY_IDS = new Set<TouchKeyId>(['esc', 'x', 'del', 'numpad', 'enter', 's', 'shift']);
const VALID_DOCKS = new Set<ToolbarDockEdge>(['top', 'bottom', 'left', 'right', 'float']);

let idCounter = 1;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter}`;
}

export function clampButtonSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TOOLBAR_BUTTON_SIZE;
  return Math.round(Math.min(MAX_TOOLBAR_BUTTON_SIZE, Math.max(MIN_TOOLBAR_BUTTON_SIZE, size)));
}

export function defaultMainToolbar(): ToolbarInstance {
  return {
    id: 'main',
    items: [
      { kind: 'menu', menuId: 'sketch' },
      { kind: 'menu', menuId: 'solid' },
      { kind: 'menu', menuId: 'primitives' },
      { kind: 'menu', menuId: 'constraints' },
      { kind: 'menu', menuId: 'construction' },
      { kind: 'menu', menuId: 'plugins' },
      { kind: 'divider', id: 'div_default_file' },
      { kind: 'menu', menuId: 'file' },
    ],
    dock: 'top',
    x: 0,
    y: 0,
    centered: true,
    orientation: 'horizontal',
  };
}

export function defaultWorkspaceProfile(): WorkspaceProfilePayload {
  return {
    version: 1,
    buttonSize: defaultButtonSizeForDevice(),
    workflowPreset: 'minimal',
    toolbars: [defaultMainToolbar()],
    keybindings: {},
    fusionRibbonStyle: { ...DEFAULT_FUSION_RIBBON_STYLE },
  };
}

export function sanitizeToolbarItem(raw: unknown): ToolbarItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind === 'menu' && typeof obj.menuId === 'string' && VALID_MENU_IDS.has(obj.menuId as ToolbarMenuId)) {
    return { kind: 'menu', menuId: obj.menuId as ToolbarMenuId };
  }
  if (obj.kind === 'tool' && typeof obj.toolId === 'string' && obj.toolId.trim()) {
    return { kind: 'tool', toolId: obj.toolId.trim().slice(0, 80) };
  }
  if (obj.kind === 'key' && typeof obj.keyId === 'string' && VALID_TOUCH_KEY_IDS.has(obj.keyId as TouchKeyId)) {
    return { kind: 'key', keyId: obj.keyId as TouchKeyId };
  }
  if (obj.kind === 'divider') {
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 80) : nextId('div');
    return { kind: 'divider', id };
  }
  return null;
}

export function sanitizeWorkspaceProfile(raw: unknown): WorkspaceProfilePayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== undefined && obj.version !== 1) return null;
  const rawBars = Array.isArray(obj.toolbars) ? obj.toolbars : null;
  if (!rawBars || rawBars.length === 0) return null;

  const toolbars: ToolbarInstance[] = [];
  const seenIds = new Set<string>();
  for (const rawBar of rawBars) {
    if (!rawBar || typeof rawBar !== 'object') continue;
    const b = rawBar as Record<string, unknown>;
    const id = typeof b.id === 'string' && b.id.trim() ? b.id.trim().slice(0, 80) : nextId('bar');
    if (seenIds.has(id)) continue;
    const rawItems = Array.isArray(b.items) ? b.items : [];
    const items: ToolbarItem[] = [];
    for (const rawItem of rawItems) {
      const item = sanitizeToolbarItem(rawItem);
      if (item) items.push(item);
    }
    if (items.length === 0) continue;
    const dock: ToolbarDockEdge =
      typeof b.dock === 'string' && VALID_DOCKS.has(b.dock as ToolbarDockEdge)
        ? (b.dock as ToolbarDockEdge)
        : 'float';
    const orientation: ToolbarOrientation =
      dock === 'left' || dock === 'right'
        ? 'vertical'
        : dock === 'top' || dock === 'bottom'
          ? 'horizontal'
          : b.orientation === 'vertical'
            ? 'vertical'
            : 'horizontal';
    seenIds.add(id);
    toolbars.push({
      id,
      items,
      dock,
      x: typeof b.x === 'number' && Number.isFinite(b.x) ? Math.round(b.x) : 0,
      y: typeof b.y === 'number' && Number.isFinite(b.y) ? Math.round(b.y) : 0,
      centered: Boolean(b.centered),
      orientation,
      ...(typeof b.buttonSize === 'number' && Number.isFinite(b.buttonSize)
        ? { buttonSize: clampButtonSize(b.buttonSize) }
        : {}),
    });
  }
  if (toolbars.length === 0) return null;

  const keybindings: KeybindingMap = {};
  if (obj.keybindings && typeof obj.keybindings === 'object') {
    for (const [k, v] of Object.entries(obj.keybindings as Record<string, unknown>)) {
      const cleanKey = k.trim().slice(0, 80);
      if (!cleanKey) continue;
      if (typeof v === 'string') {
        keybindings[cleanKey] = v.trim().slice(0, 40);
      } else if (Array.isArray(v)) {
        const items = v
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim().slice(0, 40))
          .filter(Boolean)
          .slice(0, 6);
        keybindings[cleanKey] = serializeKeybindingList(items);
      }
    }
  }

  const toolHudLayout = sanitizeToolHudLayout(obj.toolHudLayout);
  const fusionRibbonStyle = sanitizeFusionRibbonStyle(obj.fusionRibbonStyle);
  const fusionRibbonLayout = sanitizeFusionRibbonLayout(obj.fusionRibbonLayout);

  return {
    version: 1,
    buttonSize:
      typeof obj.buttonSize === 'number' ? clampButtonSize(obj.buttonSize) : DEFAULT_TOOLBAR_BUTTON_SIZE,
    workflowPreset: obj.workflowPreset === 'fusion' ? 'fusion' : 'minimal',
    toolbars,
    keybindings,
    fusionRibbonStyle,
    ...(fusionRibbonLayout ? { fusionRibbonLayout } : {}),
    ...(toolHudLayout ? { toolHudLayout } : {}),
  };
}

function loadProfileFromStorage(key: string): WorkspaceProfilePayload | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return sanitizeWorkspaceProfile(JSON.parse(raw));
  } catch {
    return null;
  }
}

function saveProfileToStorage(key: string, profile: WorkspaceProfilePayload | null): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (profile === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(profile));
  } catch {
    // Ignore quota / privacy mode errors
  }
}

export function resolveToolbarPosition(
  bar: ToolbarInstance,
  size: { width: number; height: number },
  vw: number,
  vh: number,
  chrome: Pick<ChromeInsets, 'toolbarTop'>,
  designBarBounds?: DesignBarBounds | null,
): ResolvedToolbarPosition {
  const topFloor = Math.max(VIEWPORT_PAD, chrome.toolbarTop);
  const bottomCeil = Math.max(topFloor + size.height, vh - TIMELINE_HEIGHT_PX - VIEWPORT_PAD);
  const maxLeft = Math.max(VIEWPORT_PAD, vw - size.width - VIEWPORT_PAD);
  const maxTop = Math.max(topFloor, bottomCeil - size.height);

  const clampX = (x: number) => Math.round(Math.min(maxLeft, Math.max(VIEWPORT_PAD, x)));
  const clampY = (y: number) => Math.round(Math.min(maxTop, Math.max(topFloor, y)));

  if (bar.dock === 'top') {
    const idealLeft = bar.centered ? Math.round((vw - size.width) / 2) : clampX(bar.x);
    if (designBarBounds) {
      const placed = avoidDesignBarTopOverlap({
        vw,
        measuredW: size.width,
        topFloor,
        idealLeft,
        bounds: designBarBounds,
      });
      return { left: clampX(placed.left), top: clampY(placed.top), orientation: 'horizontal' };
    }
    return { left: clampX(idealLeft), top: topFloor, orientation: 'horizontal' };
  }
  if (bar.dock === 'bottom') {
    const left = bar.centered ? Math.round((vw - size.width) / 2) : bar.x;
    return { left: clampX(left), top: maxTop, orientation: 'horizontal' };
  }
  if (bar.dock === 'left') {
    const top = bar.centered ? Math.round((vh - size.height) / 2) : bar.y;
    return { left: VIEWPORT_PAD, top: clampY(top), orientation: 'vertical' };
  }
  if (bar.dock === 'right') {
    const top = bar.centered ? Math.round((vh - size.height) / 2) : bar.y;
    return { left: maxLeft, top: clampY(top), orientation: 'vertical' };
  }
  const floatLeft = clampX(bar.x);
  const floatTop = clampY(bar.y);
  if (designBarBounds && floatTop < designBarBounds.bottom + 4 && floatLeft < designBarBounds.right + 6) {
    const placed = avoidDesignBarTopOverlap({
      vw,
      measuredW: size.width,
      topFloor: floatTop,
      idealLeft: floatLeft,
      bounds: designBarBounds,
    });
    return { left: clampX(placed.left), top: clampY(placed.top), orientation: bar.orientation };
  }
  return {
    left: floatLeft,
    top: floatTop,
    orientation: bar.orientation,
  };
}

const WALL_ENTER_PX = 34;
const WALL_EXIT_PX = 54;

/**
 * Computes edge docking, sticky auto-orientation, and magnetic snapping to other toolbars
 * while dragging a toolbar by its grip handle.
 *
 * Wall docking is evaluated strictly from the pointer position (with hysteresis) so
 * flipping between horizontal and vertical dimensions can never cause feedback oscillation.
 * Leaving a wall keeps the current orientation so you can drop the toolbar anywhere.
 */
export function snapToolbarDrag(
  dragId: string,
  rawLeft: number,
  rawTop: number,
  dragSize: { width: number; height: number },
  otherRects: ToolbarRect[],
  vw: number,
  vh: number,
  chrome: Pick<ChromeInsets, 'toolbarTop'>,
  currentOrientation: ToolbarOrientation,
  opts?: {
    pointer?: { x: number; y: number };
    previousDock?: ToolbarDockEdge;
    flippedSize?: { width: number; height: number };
  },
): SnappedToolbarResult {
  const topFloor = Math.max(VIEWPORT_PAD, chrome.toolbarTop);
  const bottomLimit = Math.max(topFloor + 48, vh - TIMELINE_HEIGHT_PX - VIEWPORT_PAD);

  const px = opts?.pointer ? opts.pointer.x : rawLeft + dragSize.width / 2;
  const py = opts?.pointer ? opts.pointer.y : rawTop + dragSize.height / 2;
  const prevDock = opts?.previousDock ?? 'float';

  const leftThresh = prevDock === 'left' ? WALL_EXIT_PX : WALL_ENTER_PX;
  const rightThresh = prevDock === 'right' ? WALL_EXIT_PX : WALL_ENTER_PX;
  const topThresh = prevDock === 'top' ? WALL_EXIT_PX : WALL_ENTER_PX;
  const bottomThresh = prevDock === 'bottom' ? WALL_EXIT_PX : WALL_ENTER_PX;

  const dLeft = px - VIEWPORT_PAD;
  const dRight = vw - VIEWPORT_PAD - px;
  const dTop = py - topFloor;
  const dBottom = bottomLimit - py;

  const candidates: { edge: ToolbarDockEdge; dist: number; orient: ToolbarOrientation }[] = [];
  if (dLeft <= leftThresh) candidates.push({ edge: 'left', dist: dLeft, orient: 'vertical' });
  if (dRight <= rightThresh) candidates.push({ edge: 'right', dist: dRight, orient: 'vertical' });
  if (dTop <= topThresh) candidates.push({ edge: 'top', dist: dTop, orient: 'horizontal' });
  if (dBottom <= bottomThresh) candidates.push({ edge: 'bottom', dist: dBottom, orient: 'horizontal' });

  let dock: ToolbarDockEdge = 'float';
  let orientation: ToolbarOrientation = currentOrientation;

  if (candidates.length > 0) {
    candidates.sort((a, b) => a.dist - b.dist);
    dock = candidates[0].edge;
    orientation = candidates[0].orient;
  }

  const effectiveSize =
    orientation !== currentOrientation && opts?.flippedSize ? opts.flippedSize : dragSize;
  const bottomCeil = Math.max(topFloor + effectiveSize.height, bottomLimit);

  let left = rawLeft;
  let top = rawTop;
  let centered = false;
  let snapGuide: SnapGuide | null = null;

  if (dock === 'top') {
    top = topFloor;
  } else if (dock === 'bottom') {
    top = Math.max(topFloor, bottomCeil - effectiveSize.height);
  } else if (dock === 'left') {
    left = VIEWPORT_PAD;
  } else if (dock === 'right') {
    left = Math.max(VIEWPORT_PAD, vw - effectiveSize.width - VIEWPORT_PAD);
  }

  // Magnetic snapping to other toolbars (edge-to-edge + axis alignment)
  const MAGNET_GAP = 6;
  let bestDist = MAGNET_SNAP_PX + 1;
  let snappedLeft = left;
  let snappedTop = top;
  let snappedGuide: SnapGuide | null = null;

  for (const other of otherRects) {
    if (other.id === dragId) continue;

    // Horizontal overlap check for top/bottom magnetic docking
    const horizOverlap =
      Math.min(left + dragSize.width, other.left + other.width) - Math.max(left, other.left) > -24;
    if (horizOverlap && dock !== 'top' && dock !== 'bottom') {
      // Snap below other
      const belowTop = other.top + other.height + MAGNET_GAP;
      const distBelow = Math.abs(top - belowTop);
      if (distBelow < bestDist) {
        bestDist = distBelow;
        snappedTop = belowTop;
        snappedLeft =
          Math.abs(left - other.left) <= MAGNET_SNAP_PX
            ? other.left
            : Math.abs(left + dragSize.width - (other.left + other.width)) <= MAGNET_SNAP_PX
              ? other.left + other.width - dragSize.width
              : left;
        snappedGuide = {
          axis: 'y',
          pos: other.top + other.height + MAGNET_GAP / 2,
          start: Math.min(snappedLeft, other.left),
          end: Math.max(snappedLeft + dragSize.width, other.left + other.width),
        };
      }
      // Snap above other
      const aboveTop = other.top - dragSize.height - MAGNET_GAP;
      const distAbove = Math.abs(top - aboveTop);
      if (distAbove < bestDist) {
        bestDist = distAbove;
        snappedTop = aboveTop;
        snappedLeft =
          Math.abs(left - other.left) <= MAGNET_SNAP_PX
            ? other.left
            : Math.abs(left + dragSize.width - (other.left + other.width)) <= MAGNET_SNAP_PX
              ? other.left + other.width - dragSize.width
              : left;
        snappedGuide = {
          axis: 'y',
          pos: other.top - MAGNET_GAP / 2,
          start: Math.min(snappedLeft, other.left),
          end: Math.max(snappedLeft + dragSize.width, other.left + other.width),
        };
      }
    }

    // Vertical overlap check for left/right magnetic docking
    const vertOverlap =
      Math.min(top + dragSize.height, other.top + other.height) - Math.max(top, other.top) > -24;
    if (vertOverlap && dock !== 'left' && dock !== 'right') {
      // Snap right of other
      const rightLeft = other.left + other.width + MAGNET_GAP;
      const distRight = Math.abs(left - rightLeft);
      if (distRight < bestDist) {
        bestDist = distRight;
        snappedLeft = rightLeft;
        snappedTop =
          Math.abs(top - other.top) <= MAGNET_SNAP_PX
            ? other.top
            : Math.abs(top + dragSize.height - (other.top + other.height)) <= MAGNET_SNAP_PX
              ? other.top + other.height - dragSize.height
              : top;
        snappedGuide = {
          axis: 'x',
          pos: other.left + other.width + MAGNET_GAP / 2,
          start: Math.min(snappedTop, other.top),
          end: Math.max(snappedTop + dragSize.height, other.top + other.height),
        };
      }
      // Snap left of other
      const leftLeft = other.left - dragSize.width - MAGNET_GAP;
      const distLeft = Math.abs(left - leftLeft);
      if (distLeft < bestDist) {
        bestDist = distLeft;
        snappedLeft = leftLeft;
        snappedTop =
          Math.abs(top - other.top) <= MAGNET_SNAP_PX
            ? other.top
            : Math.abs(top + dragSize.height - (other.top + other.height)) <= MAGNET_SNAP_PX
              ? other.top + other.height - dragSize.height
              : top;
        snappedGuide = {
          axis: 'x',
          pos: other.left - MAGNET_GAP / 2,
          start: Math.min(snappedTop, other.top),
          end: Math.max(snappedTop + dragSize.height, other.top + other.height),
        };
      }
    }
  }

  if (snappedGuide) {
    left = snappedLeft;
    top = snappedTop;
    snapGuide = snappedGuide;
  } else if (dock === 'top' || dock === 'bottom') {
    const centerLeft = Math.round((vw - effectiveSize.width) / 2);
    if (Math.abs(left - centerLeft) <= CENTER_SNAP_PX) {
      left = centerLeft;
      centered = true;
    }
  }

  const maxLeft = Math.max(VIEWPORT_PAD, vw - effectiveSize.width - VIEWPORT_PAD);
  const maxTop = Math.max(topFloor, bottomCeil - effectiveSize.height);
  left = Math.round(Math.min(maxLeft, Math.max(VIEWPORT_PAD, left)));
  top = Math.round(Math.min(maxTop, Math.max(topFloor, top)));

  return {
    dock,
    x: left,
    y: top,
    centered,
    orientation,
    left,
    top,
    snapGuide,
  };
}

interface ToolbarStoreState {
  toolbars: ToolbarInstance[];
  buttonSize: number;
  workflowPreset: WorkflowPreset;
  fusionRibbonStyle: FusionRibbonStyle;
  keybindings: KeybindingMap;
  customizing: boolean;
  /** Profile fetched from cloud; never auto-applied until the user clicks Apply. */
  cloudProfile: WorkspaceProfilePayload | null;
  /** Last profile explicitly saved to cloud by the user. */
  cloudSavedProfile: WorkspaceProfilePayload | null;

  setCustomizing: (on: boolean) => void;
  toggleCustomizing: () => void;
  setButtonSize: (size: number) => void;
  setToolbarButtonSize: (toolbarId: string, size: number | null) => void;
  setWorkflowPreset: (preset: WorkflowPreset) => void;
  setFusionRibbonStyle: (patch: Partial<FusionRibbonStyle>) => void;
  resetFusionRibbonStyle: () => void;
  setKeybinding: (toolId: string, shortcut: string) => void;
  setKeybindings: (actionId: string, bindings: readonly string[]) => void;
  addKeybinding: (actionId: string, binding: string, currentBindings?: readonly string[]) => void;
  removeKeybinding: (actionId: string, binding: string, currentBindings?: readonly string[]) => void;
  resetKeybinding: (toolId: string) => void;
  resetAllKeybindings: () => void;
  applyKeybindingsPreset: (preset: KeybindingMap) => void;

  moveToolbar: (
    id: string,
    next: { dock: ToolbarDockEdge; x: number; y: number; orientation: ToolbarOrientation; centered?: boolean },
  ) => void;
  rotateToolbar: (id: string) => void;
  pinToolToMain: (toolId: string) => void;
  popOutTool: (toolId: string, pos?: { x: number; y: number }) => string;
  popOutItem: (item: ToolbarItem, pos?: { x: number; y: number }) => string;
  tearOffMenu: (menuId: ToolbarMenuId, toolIds: string[], pos?: { x: number; y: number }) => string | null;
  addDivider: (toolbarId: string, index?: number) => void;
  insertItem: (toolbarId: string, item: ToolbarItem, index?: number) => void;
  moveItem: (fromToolbarId: string, fromIndex: number, toToolbarId: string, toIndex: number) => void;
  tearOffItem: (fromToolbarId: string, fromIndex: number, pos: { x: number; y: number }) => void;
  removeItem: (toolbarId: string, index: number) => void;
  removeToolbar: (toolbarId: string) => void;
  resetToolbars: () => void;

  exportWorkspaceProfile: () => WorkspaceProfilePayload;
  importWorkspaceProfile: (raw: unknown) => { ok: true } | { ok: false; error: string };
  setCloudProfile: (profile: WorkspaceProfilePayload | null) => void;
  applyCloudProfile: () => boolean;
  markCurrentSavedToCloud: () => WorkspaceProfilePayload;
}

function persistLocal(
  state: Pick<ToolbarStoreState, 'toolbars' | 'buttonSize' | 'workflowPreset' | 'keybindings' | 'fusionRibbonStyle'>,
) {
  saveProfileToStorage(STORAGE_KEY, {
    version: 1,
    buttonSize: state.buttonSize,
    workflowPreset: state.workflowPreset,
    toolbars: state.toolbars,
    keybindings: state.keybindings,
    fusionRibbonStyle: state.fusionRibbonStyle,
  });
}

function cascadePosition(existing: ToolbarInstance[]): { x: number; y: number } {
  const count = existing.length;
  return {
    x: 160 + ((count - 1) % 6) * 28,
    y: 96 + ((count - 1) % 6) * 44,
  };
}

function migratePrimitivesMenu(profile: WorkspaceProfilePayload): WorkspaceProfilePayload {
  if (typeof window === 'undefined' || !window.localStorage) return profile;
  try {
    if (window.localStorage.getItem(PRIMITIVES_MIGRATION_KEY)) return profile;
    window.localStorage.setItem(PRIMITIVES_MIGRATION_KEY, '1');
  } catch {
    return profile;
  }
  const hasPrimitives = profile.toolbars.some((bar) =>
    bar.items.some((item) => item.kind === 'menu' && item.menuId === 'primitives'),
  );
  if (hasPrimitives) return profile;
  const nextToolbars = profile.toolbars.map((bar, barIdx) => {
    const isPrimary = bar.id === 'main' || (barIdx === 0 && !profile.toolbars.some((b) => b.id === 'main'));
    if (!isPrimary) return bar;
    const solidIdx = bar.items.findIndex((item) => item.kind === 'menu' && item.menuId === 'solid');
    const insertAt = solidIdx >= 0 ? solidIdx + 1 : Math.min(2, bar.items.length);
    const items = bar.items.slice();
    items.splice(insertAt, 0, { kind: 'menu', menuId: 'primitives' });
    return { ...bar, items };
  });
  const migrated = { ...profile, toolbars: nextToolbars };
  saveProfileToStorage(STORAGE_KEY, migrated);
  return migrated;
}

const PLUGINS_MENU_MIGRATION_KEY = 'kerno:toolbar-plugins-menu-migrated:v1';

function migratePluginsMenu(profile: WorkspaceProfilePayload): WorkspaceProfilePayload {
  if (typeof window === 'undefined' || !window.localStorage) return profile;
  try {
    if (window.localStorage.getItem(PLUGINS_MENU_MIGRATION_KEY)) return profile;
    window.localStorage.setItem(PLUGINS_MENU_MIGRATION_KEY, '1');
  } catch {
    return profile;
  }
  const hasPlugins = profile.toolbars.some((bar) =>
    bar.items.some((item) => item.kind === 'menu' && item.menuId === 'plugins'),
  );
  if (hasPlugins) return profile;
  const nextToolbars = profile.toolbars.map((bar, barIdx) => {
    const isPrimary = bar.id === 'main' || (barIdx === 0 && !profile.toolbars.some((b) => b.id === 'main'));
    if (!isPrimary) return bar;
    const constructionIdx = bar.items.findIndex((item) => item.kind === 'menu' && item.menuId === 'construction');
    const dividerIdx = bar.items.findIndex((item) => item.kind === 'divider');
    const insertAt = constructionIdx >= 0 ? constructionIdx + 1 : dividerIdx >= 0 ? dividerIdx : bar.items.length;
    const items = bar.items.slice();
    items.splice(insertAt, 0, { kind: 'menu', menuId: 'plugins' });
    return { ...bar, items };
  });
  const migrated = { ...profile, toolbars: nextToolbars };
  saveProfileToStorage(STORAGE_KEY, migrated);
  return migrated;
}

const rawInitialLocal = loadProfileFromStorage(STORAGE_KEY);
const initialLocal = rawInitialLocal
  ? migratePluginsMenu(migratePrimitivesMenu(rawInitialLocal))
  : defaultWorkspaceProfile();
const initialCloudSaved = loadProfileFromStorage(CLOUD_SAVED_KEY);

export const useToolbarStore = create<ToolbarStoreState>((set, get) => ({
  toolbars: initialLocal.toolbars,
  buttonSize: initialLocal.buttonSize,
  workflowPreset: initialLocal.workflowPreset,
  fusionRibbonStyle: sanitizeFusionRibbonStyle(initialLocal.fusionRibbonStyle),
  keybindings: initialLocal.keybindings,
  customizing: false,
  cloudProfile: initialCloudSaved,
  cloudSavedProfile: initialCloudSaved,

  setCustomizing: (customizing) => set({ customizing }),
  toggleCustomizing: () => set((s) => ({ customizing: !s.customizing })),

  setFusionRibbonStyle: (patch) => {
    const next = sanitizeFusionRibbonStyle({ ...get().fusionRibbonStyle, ...patch });
    set({ fusionRibbonStyle: next });
    persistLocal({ ...get(), fusionRibbonStyle: next });
  },

  resetFusionRibbonStyle: () => {
    const next = { ...DEFAULT_FUSION_RIBBON_STYLE };
    set({ fusionRibbonStyle: next });
    persistLocal({ ...get(), fusionRibbonStyle: next });
  },

  setButtonSize: (size) => {
    const buttonSize = clampButtonSize(size);
    set({ buttonSize });
    persistLocal({ ...get(), buttonSize });
  },

  setToolbarButtonSize: (toolbarId, size) => {
    const toolbars = get().toolbars.map((bar) => {
      if (bar.id !== toolbarId) return bar;
      const next: ToolbarInstance = { ...bar };
      if (size === null) {
        delete next.buttonSize;
      } else {
        next.buttonSize = clampButtonSize(size);
      }
      return next;
    });
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  setWorkflowPreset: (workflowPreset) => {
    set({ workflowPreset });
    persistLocal({ ...get(), workflowPreset });
  },

  setKeybinding: (toolId, shortcut) => {
    const keybindings: KeybindingMap = { ...get().keybindings, [toolId]: shortcut.trim() };
    set({ keybindings });
    persistLocal({ ...get(), keybindings });
  },

  setKeybindings: (actionId, bindings) => {
    const keybindings: KeybindingMap = {
      ...get().keybindings,
      [actionId]: serializeKeybindingList(bindings),
    };
    set({ keybindings });
    persistLocal({ ...get(), keybindings });
  },

  addKeybinding: (actionId, binding, currentBindings) => {
    const norm = normalizeShortcut(binding);
    if (!norm) return;
    const base =
      currentBindings !== undefined
        ? parseKeybindingEntry([...currentBindings])
        : parseKeybindingEntry(get().keybindings[actionId]);
    if (base.includes(norm)) return;
    const next = [...base, norm].slice(0, 6);
    const keybindings: KeybindingMap = {
      ...get().keybindings,
      [actionId]: serializeKeybindingList(next),
    };
    set({ keybindings });
    persistLocal({ ...get(), keybindings });
  },

  removeKeybinding: (actionId, binding, currentBindings) => {
    const norm = normalizeShortcut(binding);
    const base =
      currentBindings !== undefined
        ? parseKeybindingEntry([...currentBindings])
        : parseKeybindingEntry(get().keybindings[actionId]);
    const next = base.filter((b) => b !== norm);
    const keybindings: KeybindingMap = {
      ...get().keybindings,
      [actionId]: serializeKeybindingList(next),
    };
    set({ keybindings });
    persistLocal({ ...get(), keybindings });
  },

  resetKeybinding: (toolId) => {
    const keybindings = { ...get().keybindings };
    delete keybindings[toolId];
    set({ keybindings });
    persistLocal({ ...get(), keybindings });
  },

  resetAllKeybindings: () => {
    set({ keybindings: {} });
    persistLocal({ ...get(), keybindings: {} });
  },

  applyKeybindingsPreset: (preset) => {
    const keybindings = { ...preset };
    set({ keybindings });
    persistLocal({ ...get(), keybindings });
  },

  moveToolbar: (id, next) => {
    const toolbars = get().toolbars.map((bar) =>
      bar.id === id
        ? {
            ...bar,
            dock: next.dock,
            x: Math.round(next.x),
            y: Math.round(next.y),
            orientation: next.orientation,
            centered: Boolean(next.centered),
          }
        : bar,
    );
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  rotateToolbar: (id) => {
    const toolbars = get().toolbars.map((bar) => {
      if (bar.id !== id) return bar;
      const orientation: ToolbarOrientation = bar.orientation === 'horizontal' ? 'vertical' : 'horizontal';
      return {
        ...bar,
        dock: 'float' as const,
        centered: false,
        orientation,
      };
    });
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  pinToolToMain: (toolId) => {
    const current = get().toolbars;
    const targetId = current.some((b) => b.id === 'main') ? 'main' : current[0]?.id;
    if (!targetId) return;
    const toolbars = current.map((bar) => {
      if (bar.id !== targetId) return bar;
      if (bar.items.some((it) => it.kind === 'tool' && it.toolId === toolId)) return bar;
      return { ...bar, items: [...bar.items, { kind: 'tool' as const, toolId }] };
    });
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  popOutTool: (toolId, pos) => {
    return get().popOutItem({ kind: 'tool', toolId }, pos);
  },

  popOutItem: (item, pos) => {
    const current = get().toolbars;
    const coords = pos ?? cascadePosition(current);
    const id = nextId('bar');
    const nextBar: ToolbarInstance = {
      id,
      items: [item],
      dock: 'float',
      x: Math.round(coords.x),
      y: Math.round(coords.y),
      centered: false,
      orientation: 'horizontal',
    };
    const toolbars = [...current, nextBar];
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
    return id;
  },

  tearOffMenu: (_menuId, toolIds, pos) => {
    const unique = Array.from(new Set(toolIds.filter((t) => typeof t === 'string' && t.trim())));
    if (unique.length === 0) return null;
    const current = get().toolbars;
    const coords = pos ?? cascadePosition(current);
    const id = nextId('bar');
    const nextBar: ToolbarInstance = {
      id,
      items: unique.map((toolId) => ({ kind: 'tool' as const, toolId })),
      dock: 'float',
      x: Math.round(coords.x),
      y: Math.round(coords.y),
      centered: false,
      orientation: 'horizontal',
    };
    const toolbars = [...current, nextBar];
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
    return id;
  },

  addDivider: (toolbarId, index) => {
    const divider: ToolbarItem = { kind: 'divider', id: nextId('div') };
    const toolbars = get().toolbars.map((bar) => {
      if (bar.id !== toolbarId) return bar;
      const items = [...bar.items];
      const at = index === undefined ? items.length : Math.max(0, Math.min(items.length, index));
      items.splice(at, 0, divider);
      return { ...bar, items };
    });
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  insertItem: (toolbarId, item, index) => {
    const toolbars = get().toolbars.map((bar) => {
      if (bar.id !== toolbarId) return bar;
      const items = [...bar.items];
      const at = index === undefined ? items.length : Math.max(0, Math.min(items.length, index));
      items.splice(at, 0, item);
      return { ...bar, items };
    });
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  moveItem: (fromToolbarId, fromIndex, toToolbarId, toIndex) => {
    const current = get().toolbars;
    const src = current.find((b) => b.id === fromToolbarId);
    const dst = current.find((b) => b.id === toToolbarId);
    if (!src || !dst || fromIndex < 0 || fromIndex >= src.items.length) return;
    const item = src.items[fromIndex];

    let toolbars: ToolbarInstance[];
    if (fromToolbarId === toToolbarId) {
      const items = [...src.items];
      items.splice(fromIndex, 1);
      const adjusted = toIndex > fromIndex ? toIndex - 1 : toIndex;
      const clamped = Math.max(0, Math.min(items.length, adjusted));
      items.splice(clamped, 0, item);
      toolbars = current.map((b) => (b.id === fromToolbarId ? { ...b, items } : b));
    } else {
      toolbars = current
        .map((b) => {
          if (b.id === fromToolbarId) {
            const items = [...b.items];
            items.splice(fromIndex, 1);
            return { ...b, items };
          }
          if (b.id === toToolbarId) {
            const items = [...b.items];
            const clamped = Math.max(0, Math.min(items.length, toIndex));
            items.splice(clamped, 0, item);
            return { ...b, items };
          }
          return b;
        })
        .filter((b) => b.items.length > 0);
    }
    if (toolbars.length === 0) toolbars = [defaultMainToolbar()];
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  tearOffItem: (fromToolbarId, fromIndex, pos) => {
    const current = get().toolbars;
    const src = current.find((b) => b.id === fromToolbarId);
    if (!src || fromIndex < 0 || fromIndex >= src.items.length) return;
    const item = src.items[fromIndex];
    if (item.kind === 'divider') return;

    const newBar: ToolbarInstance = {
      id: nextId('bar'),
      items: [item],
      dock: 'float',
      x: Math.round(pos.x),
      y: Math.round(pos.y),
      centered: false,
      orientation: 'horizontal',
    };
    const remaining = current
      .map((b) => {
        if (b.id !== fromToolbarId) return b;
        const items = [...b.items];
        items.splice(fromIndex, 1);
        return { ...b, items };
      })
      .filter((b) => b.items.length > 0);

    const toolbars = [...remaining, newBar];
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  removeItem: (toolbarId, index) => {
    const current = get().toolbars;
    const next = current
      .map((b) => {
        if (b.id !== toolbarId) return b;
        if (index < 0 || index >= b.items.length) return b;
        const items = [...b.items];
        items.splice(index, 1);
        return { ...b, items };
      })
      .filter((b) => b.items.length > 0);
    const toolbars = next.length > 0 ? next : [defaultMainToolbar()];
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  removeToolbar: (toolbarId) => {
    const next = get().toolbars.filter((b) => b.id !== toolbarId);
    const toolbars = next.length > 0 ? next : [defaultMainToolbar()];
    set({ toolbars });
    persistLocal({ ...get(), toolbars });
  },

  resetToolbars: () => {
    const def = defaultWorkspaceProfile();
    set({
      toolbars: def.toolbars,
      buttonSize: def.buttonSize,
      workflowPreset: def.workflowPreset,
    });
    persistLocal({ ...get(), toolbars: def.toolbars, buttonSize: def.buttonSize, workflowPreset: def.workflowPreset });
    useSettingsStore.getState().setTouchKeys('auto');
    useTouchKeysStore.getState().resetLayout();
  },

  exportWorkspaceProfile: () => {
    const s = get();
    return {
      version: 1,
      buttonSize: s.buttonSize,
      workflowPreset: s.workflowPreset,
      toolbars: s.toolbars.map((b) => ({ ...b, items: [...b.items] })),
      keybindings: { ...s.keybindings },
      fusionRibbonStyle: { ...s.fusionRibbonStyle },
      fusionRibbonLayout: exportFusionRibbonLayout(),
      toolHudLayout: exportToolHudLayout(),
    };
  },

  importWorkspaceProfile: (raw) => {
    const sanitized = sanitizeWorkspaceProfile(raw);
    if (!sanitized) {
      return { ok: false, error: 'Invalid layout file. Expected a Kerno workspace layout JSON.' };
    }
    const fusionRibbonStyle = sanitizeFusionRibbonStyle(sanitized.fusionRibbonStyle);
    set({
      toolbars: sanitized.toolbars,
      buttonSize: sanitized.buttonSize,
      workflowPreset: sanitized.workflowPreset,
      keybindings: sanitized.keybindings,
      fusionRibbonStyle,
    });
    if (sanitized.fusionRibbonLayout) {
      applyFusionRibbonLayout(sanitized.fusionRibbonLayout);
    }
    if (sanitized.toolHudLayout) {
      applyToolHudLayout(sanitized.toolHudLayout);
    }
    persistLocal({ ...sanitized, fusionRibbonStyle });
    return { ok: true };
  },

  setCloudProfile: (profile) => {
    const clean = profile ? sanitizeWorkspaceProfile(profile) : null;
    set({ cloudProfile: clean });
  },

  applyCloudProfile: () => {
    const profile = get().cloudProfile;
    if (!profile) return false;
    const fusionRibbonStyle = sanitizeFusionRibbonStyle(profile.fusionRibbonStyle);
    set({
      toolbars: profile.toolbars.map((b) => ({ ...b, items: [...b.items] })),
      buttonSize: profile.buttonSize,
      workflowPreset: profile.workflowPreset,
      keybindings: { ...profile.keybindings },
      fusionRibbonStyle,
    });
    if (profile.fusionRibbonLayout) {
      applyFusionRibbonLayout(profile.fusionRibbonLayout);
    }
    if (profile.toolHudLayout) {
      applyToolHudLayout(profile.toolHudLayout);
    }
    persistLocal({ ...profile, fusionRibbonStyle });
    return true;
  },

  markCurrentSavedToCloud: () => {
    const profile = get().exportWorkspaceProfile();
    set({ cloudSavedProfile: profile, cloudProfile: profile });
    saveProfileToStorage(CLOUD_SAVED_KEY, profile);
    return profile;
  },
}));

/**
 * Returns the workspace profile slice for cloud preference sync.
 * Only includes a profile once the user explicitly saves their layout to the cloud
 * (or preserves the already-synced cloud profile without auto-overwriting it).
 */
export function readWorkspaceSyncSlice(): WorkspaceProfilePayload | undefined {
  const s = useToolbarStore.getState();
  return s.cloudSavedProfile ?? s.cloudProfile ?? undefined;
}
