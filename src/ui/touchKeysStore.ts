import { create } from 'zustand';
import { sketchToolForKey } from '../sketch/registry';
import type { ToolbarDockEdge, ToolbarOrientation, TouchKeyId } from './toolbarStore';

export interface TouchKeySpec {
  id: TouchKeyId;
  label: string;
  title: string;
  keyChar?: string;
  kind: 'esc' | 'tool' | 'del' | 'numpad' | 'enter' | 'palette' | 'shift';
  toolId?: string;
}

export type TouchKeyBarItem =
  | { kind: 'key'; id: TouchKeyId }
  | { kind: 'tool'; toolId: string }
  | { kind: 'divider'; id: string };

export const TOUCH_KEY_SPECS: Record<TouchKeyId, TouchKeySpec> = {
  esc: { id: 'esc', label: 'Esc', title: 'Escape / Cancel current tool', kind: 'esc' },
  x: { id: 'x', label: 'X', title: 'Toggle Construction (X)', keyChar: 'x', kind: 'tool', toolId: 'sketch.construction' },
  del: { id: 'del', label: 'Del', title: 'Delete selected item', kind: 'del' },
  numpad: { id: 'numpad', label: '123', title: 'Toggle floating numpad (enter numbers without OS keyboard)', kind: 'numpad' },
  enter: { id: 'enter', label: '↵', title: 'Confirm / Apply (Enter)', kind: 'enter' },
  s: { id: 's', label: 'S', title: 'Command Search (S)', kind: 'palette' },
  shift: {
    id: 'shift',
    label: '⇧',
    title: 'Hold Shift: 1-finger precision crosshair aim (lift to click) or 2-finger orbit',
    kind: 'shift',
  },
};

const CORE_KEY_IDS: readonly TouchKeyId[] = ['esc', 'x', 'del', 'numpad', 'enter', 's', 'shift'];

function isTouchKeyId(v: unknown): v is TouchKeyId {
  return typeof v === 'string' && (CORE_KEY_IDS as readonly string[]).includes(v);
}

export function defaultTouchKeyItems(): TouchKeyBarItem[] {
  return [
    { kind: 'key', id: 'shift' },
    { kind: 'key', id: 'esc' },
    { kind: 'key', id: 'x' },
    { kind: 'key', id: 'del' },
    { kind: 'divider', id: 'div-core' },
    { kind: 'key', id: 'numpad' },
    { kind: 'key', id: 'enter' },
    { kind: 'key', id: 's' },
  ];
}

/** Reorder an item from `fromIndex` to insertion slot `toIndex` (0..items.length). */
export function reorderTouchKeyItems<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex < 0 || fromIndex >= items.length) return [...items];
  const clampedTo = Math.max(0, Math.min(items.length, toIndex));
  if (clampedTo === fromIndex || clampedTo === fromIndex + 1) return [...items];
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  const insertAt = clampedTo > fromIndex ? clampedTo - 1 : clampedTo;
  next.splice(insertAt, 0, moved!);
  return next;
}

export interface TouchKeysLayout {
  dock: ToolbarDockEdge;
  x: number;
  y: number;
  centered: boolean;
  orientation: ToolbarOrientation;
  items: TouchKeyBarItem[];
  /** Optional per-toolbar button size override (px); falls back to global toolbar size when unset. */
  buttonSize?: number;
}

const STORAGE_KEY = 'gcad:touchKeysBar:v1';

function clampTouchKeysButtonSize(size: number): number {
  if (!Number.isFinite(size)) return 38;
  // Matches MIN_TOOLBAR_BUTTON_SIZE / MAX_TOOLBAR_BUTTON_SIZE in toolbarStore.ts
  return Math.round(Math.min(80, Math.max(20, size)));
}

export function defaultTouchKeysLayout(): TouchKeysLayout {
  return {
    dock: 'right',
    x: 0,
    y: 0,
    centered: true,
    orientation: 'vertical',
    items: defaultTouchKeyItems(),
  };
}

function parseSavedItems(parsed: Partial<TouchKeysLayout> & { pinnedToolIds?: unknown }): TouchKeyBarItem[] {
  if (Array.isArray(parsed.items) && parsed.items.length > 0) {
    const valid: TouchKeyBarItem[] = [];
    for (const raw of parsed.items) {
      if (!raw || typeof raw !== 'object') continue;
      if (raw.kind === 'key' && isTouchKeyId(raw.id)) {
        valid.push({ kind: 'key', id: raw.id });
      } else if (raw.kind === 'tool' && typeof raw.toolId === 'string') {
        valid.push({ kind: 'tool', toolId: raw.toolId });
      } else if (raw.kind === 'divider' && typeof raw.id === 'string') {
        valid.push({ kind: 'divider', id: raw.id });
      }
    }
    if (valid.length > 0) return valid;
  }
  const base = defaultTouchKeyItems();
  const legacyPinned = Array.isArray(parsed.pinnedToolIds)
    ? parsed.pinnedToolIds.filter((id): id is string => typeof id === 'string')
    : [];
  if (legacyPinned.length > 0) {
    base.push({ kind: 'divider', id: 'div-pinned' });
    for (const toolId of legacyPinned) {
      base.push({ kind: 'tool', toolId });
    }
  }
  return base;
}

const SHIFT_MIGRATED_KEY = 'gcad:touchKeysShiftMigrated:v1';

function loadTouchKeysLayout(): TouchKeysLayout {
  if (typeof window === 'undefined') return defaultTouchKeysLayout();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultTouchKeysLayout();
    const parsed = JSON.parse(raw) as Partial<TouchKeysLayout> & { pinnedToolIds?: unknown };
    const validDock: ToolbarDockEdge =
      parsed.dock === 'left' ||
      parsed.dock === 'right' ||
      parsed.dock === 'top' ||
      parsed.dock === 'bottom' ||
      parsed.dock === 'float'
        ? parsed.dock
        : 'right';
    const validOrient: ToolbarOrientation =
      parsed.orientation === 'horizontal' || parsed.orientation === 'vertical'
        ? parsed.orientation
        : validDock === 'top' || validDock === 'bottom'
          ? 'horizontal'
          : 'vertical';
    const items = parseSavedItems(parsed);
    if (!window.localStorage.getItem(SHIFT_MIGRATED_KEY)) {
      window.localStorage.setItem(SHIFT_MIGRATED_KEY, '1');
      if (!items.some((item) => item.kind === 'key' && item.id === 'shift')) {
        items.unshift({ kind: 'key', id: 'shift' });
      }
    }
    return {
      dock: validDock,
      x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : 0,
      y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : 0,
      centered: typeof parsed.centered === 'boolean' ? parsed.centered : true,
      orientation: validOrient,
      items,
      ...(typeof parsed.buttonSize === 'number' && Number.isFinite(parsed.buttonSize)
        ? { buttonSize: clampTouchKeysButtonSize(parsed.buttonSize) }
        : {}),
    };
  } catch {
    return defaultTouchKeysLayout();
  }
}

function saveTouchKeysLayout(layout: TouchKeysLayout): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Ignore storage quota errors.
  }
}

export interface NumpadAnchorRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TouchKeysStoreState {
  layout: TouchKeysLayout;
  numpadOpen: boolean;
  /** Optional anchor rect (e.g. an active ToolHudShell) so the numpad opens right beside the tool. */
  numpadAnchorRect: NumpadAnchorRect | null;
  /** Live drop-slot index inside TouchKeysBar while another toolbar drags an item over it. */
  externalDropIndex: number | null;
  /** Live drop target inside a SketchToolbar bar while TouchKeysBar drags an item over it. */
  externalToolbarDrop: { toolbarId: string; index: number } | null;

  setLayout: (next: TouchKeysLayout) => void;
  setButtonSize: (size: number | null) => void;
  insertItem: (item: TouchKeyBarItem, index?: number) => void;
  removeItem: (index: number) => void;
  reorderItem: (fromIndex: number, toIndex: number) => void;
  togglePinTool: (toolId: string) => void;
  resetLayout: () => void;
  setNumpadOpen: (open: boolean) => void;
  setNumpadAnchorRect: (rect: NumpadAnchorRect | null) => void;
  toggleNumpad: () => void;
  setExternalDropIndex: (idx: number | null) => void;
  setExternalToolbarDrop: (target: { toolbarId: string; index: number } | null) => void;
}

export const useTouchKeysStore = create<TouchKeysStoreState>((set, get) => ({
  layout: loadTouchKeysLayout(),
  numpadOpen: false,
  numpadAnchorRect: null,
  externalDropIndex: null,
  externalToolbarDrop: null,

  setLayout: (next) => {
    saveTouchKeysLayout(next);
    set({ layout: next });
  },

  setButtonSize: (size) => {
    const cur = get().layout;
    const next: TouchKeysLayout = { ...cur };
    if (size === null) {
      delete next.buttonSize;
    } else {
      next.buttonSize = clampTouchKeysButtonSize(size);
    }
    saveTouchKeysLayout(next);
    set({ layout: next });
  },

  insertItem: (item, index) => {
    const cur = get().layout;
    const nextItems = [...cur.items];
    // Avoid duplicating the exact same key or tool already on the bar
    const dupIdx = nextItems.findIndex((existing) =>
      item.kind === 'key'
        ? existing.kind === 'key' && existing.id === item.id
        : item.kind === 'tool'
          ? existing.kind === 'tool' && existing.toolId === item.toolId
          : false,
    );
    let insertAt = index === undefined ? nextItems.length : Math.max(0, Math.min(nextItems.length, index));
    if (dupIdx >= 0) {
      nextItems.splice(dupIdx, 1);
      if (dupIdx < insertAt) insertAt -= 1;
    }
    nextItems.splice(insertAt, 0, item);
    const next = { ...cur, items: nextItems };
    saveTouchKeysLayout(next);
    set({ layout: next });
  },

  removeItem: (index) => {
    const cur = get().layout;
    if (index < 0 || index >= cur.items.length || cur.items.length <= 1) return;
    const nextItems = cur.items.filter((_, i) => i !== index);
    const next = { ...cur, items: nextItems };
    saveTouchKeysLayout(next);
    set({ layout: next });
  },

  reorderItem: (fromIndex, toIndex) => {
    const cur = get().layout;
    const nextItems = reorderTouchKeyItems(cur.items, fromIndex, toIndex);
    const next = { ...cur, items: nextItems };
    saveTouchKeysLayout(next);
    set({ layout: next });
  },

  togglePinTool: (toolId) => {
    const cur = get().layout;
    const exists = cur.items.some((item) => item.kind === 'tool' && item.toolId === toolId);
    const nextItems: TouchKeyBarItem[] = exists
      ? cur.items.filter((item) => !(item.kind === 'tool' && item.toolId === toolId))
      : [...cur.items, { kind: 'tool', toolId }];
    const next = { ...cur, items: nextItems };
    saveTouchKeysLayout(next);
    set({ layout: next });
  },

  resetLayout: () => {
    const next = defaultTouchKeysLayout();
    saveTouchKeysLayout(next);
    set({ layout: next });
  },

  setNumpadOpen: (numpadOpen) => set({ numpadOpen }),
  setNumpadAnchorRect: (numpadAnchorRect) => set({ numpadAnchorRect }),
  toggleNumpad: () => set((s) => ({ numpadOpen: !s.numpadOpen })),
  setExternalDropIndex: (externalDropIndex) => set({ externalDropIndex }),
  setExternalToolbarDrop: (externalToolbarDrop) => set({ externalToolbarDrop }),
}));

function blurNonFormInput(): void {
  if (typeof document === 'undefined') return;
  const active = document.activeElement as HTMLElement | null;
  if (
    active &&
    (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')
  ) {
    active.blur();
  }
}

/** Finds the topmost open CAD tool `<form>` so toolbar Enter submits even if no input is focused. */
export function findActiveToolForm(): HTMLFormElement | null {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement as HTMLElement | null;
  const activeForm = active?.closest?.('form') as HTMLFormElement | null;
  if (activeForm) return activeForm;
  const forms = Array.from(
    document.querySelectorAll<HTMLFormElement>('form[data-window-variant="tool"]'),
  );
  if (forms.length === 0) return null;
  let best = forms[forms.length - 1]!;
  let bestZ = -Infinity;
  for (const f of forms) {
    const z = Number.parseInt(window.getComputedStyle(f).zIndex || '0', 10);
    const score = Number.isFinite(z) ? z : 0;
    if (score >= bestZ) {
      bestZ = score;
      best = f;
    }
  }
  return best;
}

/** Shared action runner for shortcut key buttons on ANY toolbar (TouchKeysBar or SketchToolbar). */
export function triggerTouchKeyAction(
  keyId: TouchKeyId,
  opts?: {
    onEnter?: () => void;
    onPalette?: () => void;
    onNumpad?: () => void;
  },
): void {
  const spec = TOUCH_KEY_SPECS[keyId];
  if (spec.kind === 'shift') return;
  if (spec.kind === 'esc') {
    if (useTouchKeysStore.getState().numpadOpen) {
      useTouchKeysStore.getState().setNumpadOpen(false);
      return;
    }
    blurNonFormInput();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    return;
  }
  if (spec.kind === 'numpad') {
    if (opts?.onNumpad) {
      opts.onNumpad();
    } else {
      useTouchKeysStore.getState().toggleNumpad();
    }
    return;
  }
  if (spec.kind === 'palette') {
    blurNonFormInput();
    if (opts?.onPalette) {
      opts.onPalette();
    } else {
      window.dispatchEvent(new CustomEvent('gcad:toggle-palette'));
    }
    return;
  }
  if (spec.kind === 'del') {
    blurNonFormInput();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
    return;
  }
  if (spec.kind === 'enter') {
    if (opts?.onEnter) {
      opts.onEnter();
      return;
    }
    const form = findActiveToolForm();
    if (form) {
      form.requestSubmit();
      return;
    }
    blurNonFormInput();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    return;
  }
  if (spec.kind === 'tool' && spec.keyChar) {
    blurNonFormInput();
    sketchToolForKey(spec.keyChar)?.start();
  }
}
