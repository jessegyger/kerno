/**
 * Moveable, dockable shortcut & numpad toolbar for tablet, phone, and pen use without a keyboard.
 * Integrates with the toolbar docking/snapping & customize system (snapToolbarDrag / resolveToolbarPosition)
 * while staying local-only per device so desktop & MacBook layouts remain untouched.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Calculator,
  CornerDownLeft,
  Delete,
  GripHorizontal,
  GripVertical,
  Plus,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { usePrintStore } from '../print/printStore';
import { useAssetStore } from '../session/assetStore';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { sketchSections, sketchToolForKey, type SketchToolDef } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { useToolCoordinator } from '../session/toolCoordinator';
import { useChromeInsets } from './chromeLayout';
import { useDeviceKind } from './deviceLayout';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import {
  resolveToolbarPosition,
  snapToolbarDrag,
  useToolbarStore,
  type ToolbarDockEdge,
  type ToolbarInstance,
  type ToolbarOrientation,
  type ToolbarRect,
} from './toolbarStore';

export type CoreKeyId = 'esc' | 'x' | 'del' | 'numpad' | 'enter' | 's';

interface KeySpec {
  id: CoreKeyId;
  label: string;
  title: string;
  keyChar?: string;
  kind: 'esc' | 'tool' | 'del' | 'numpad' | 'enter' | 'palette';
  toolId?: string;
}

export type TouchKeyBarItem =
  | { kind: 'key'; id: CoreKeyId }
  | { kind: 'tool'; toolId: string }
  | { kind: 'divider'; id: string };

const CORE_KEYS_BY_ID: Record<CoreKeyId, KeySpec> = {
  esc: { id: 'esc', label: 'Esc', title: 'Escape / Cancel current tool', kind: 'esc' },
  x: { id: 'x', label: 'X', title: 'Toggle Construction (X)', keyChar: 'x', kind: 'tool', toolId: 'sketch.construction' },
  del: { id: 'del', label: 'Del', title: 'Delete selected item', kind: 'del' },
  numpad: { id: 'numpad', label: '123', title: 'Toggle floating numpad (enter numbers without OS keyboard)', kind: 'numpad' },
  enter: { id: 'enter', label: '↵', title: 'Confirm / Apply (Enter)', kind: 'enter' },
  s: { id: 's', label: 'S', title: 'Command Search (S)', kind: 'palette' },
};

const CORE_KEY_IDS: readonly CoreKeyId[] = ['esc', 'x', 'del', 'numpad', 'enter', 's'];

function isCoreKeyId(v: unknown): v is CoreKeyId {
  return typeof v === 'string' && (CORE_KEY_IDS as readonly string[]).includes(v);
}

export function defaultTouchKeyItems(): TouchKeyBarItem[] {
  return [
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

interface TouchKeysLayout {
  dock: ToolbarDockEdge;
  x: number;
  y: number;
  centered: boolean;
  orientation: ToolbarOrientation;
  items: TouchKeyBarItem[];
}

const STORAGE_KEY = 'gcad:touchKeysBar:v1';

function defaultTouchKeysLayout(): TouchKeysLayout {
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
    const seenKeys = new Set<CoreKeyId>();
    for (const raw of parsed.items) {
      if (!raw || typeof raw !== 'object') continue;
      if (raw.kind === 'key' && isCoreKeyId(raw.id) && !seenKeys.has(raw.id)) {
        seenKeys.add(raw.id);
        valid.push({ kind: 'key', id: raw.id });
      } else if (raw.kind === 'tool' && typeof raw.toolId === 'string') {
        valid.push({ kind: 'tool', toolId: raw.toolId });
      } else if (raw.kind === 'divider' && typeof raw.id === 'string') {
        valid.push({ kind: 'divider', id: raw.id });
      }
    }
    // Ensure all core keys remain present if a new core key is ever added
    for (const id of CORE_KEY_IDS) {
      if (!seenKeys.has(id)) valid.push({ kind: 'key', id });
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
    return {
      dock: validDock,
      x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : 0,
      y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : 0,
      centered: typeof parsed.centered === 'boolean' ? parsed.centered : true,
      orientation: validOrient,
      items: parseSavedItems(parsed),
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

/** Find all visible, editable text/number inputs inside active tool HUD forms. */
function findHudTextInputs(): HTMLInputElement[] {
  if (typeof document === 'undefined') return [];
  const all = Array.from(
    document.querySelectorAll<HTMLInputElement>(
      'form input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="file"]):not([disabled])',
    ),
  );
  return all.filter((el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
}

function resolveTargetInput(preferred: HTMLInputElement | null): HTMLInputElement | null {
  if (preferred && document.contains(preferred) && !preferred.disabled) {
    const rect = preferred.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return preferred;
  }
  const active = document.activeElement;
  if (
    active instanceof HTMLInputElement &&
    active.type !== 'checkbox' &&
    active.type !== 'radio' &&
    active.type !== 'file' &&
    !active.disabled
  ) {
    return active;
  }
  return findHudTextInputs()[0] ?? null;
}

/**
 * Sets an `<input>` value through the native HTMLInputElement prototype setter and
 * dispatches an `input` event so React controlled inputs update immediately without
 * needing to pop open the tablet/phone soft keyboard.
 */
export function applyNumpadEdit(
  input: HTMLInputElement,
  action: { kind: 'char'; char: string } | { kind: 'backspace' } | { kind: 'clear' },
  replaceAll: boolean,
): string {
  const current = input.value;
  const selStart = input.selectionStart;
  const selEnd = input.selectionEnd;
  const hasSelection =
    typeof selStart === 'number' && typeof selEnd === 'number' && selEnd > selStart;

  let next = current;
  let nextCursor = current.length;

  if (action.kind === 'clear') {
    next = '';
    nextCursor = 0;
  } else if (action.kind === 'backspace') {
    if (replaceAll) {
      next = '';
      nextCursor = 0;
    } else if (hasSelection) {
      next = current.slice(0, selStart) + current.slice(selEnd);
      nextCursor = selStart;
    } else if (typeof selStart === 'number' && selStart > 0 && selStart <= current.length) {
      next = current.slice(0, selStart - 1) + current.slice(selStart);
      nextCursor = selStart - 1;
    } else {
      next = current.slice(0, -1);
      nextCursor = next.length;
    }
  } else {
    const ch = action.char;
    if (replaceAll) {
      next = ch === '.' ? '0.' : ch;
      nextCursor = next.length;
    } else if (hasSelection) {
      next = current.slice(0, selStart) + ch + current.slice(selEnd);
      nextCursor = selStart + ch.length;
    } else if (typeof selStart === 'number' && selStart >= 0 && selStart <= current.length) {
      next = current.slice(0, selStart) + ch + current.slice(selStart);
      nextCursor = selStart + ch.length;
    } else {
      next = current + ch;
      nextCursor = next.length;
    }
  }

  const nativeSetter =
    typeof HTMLInputElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      : undefined;
  if (nativeSetter && typeof HTMLInputElement !== 'undefined' && input instanceof HTMLInputElement) {
    nativeSetter.call(input, next);
  } else {
    input.value = next;
  }
  try {
    input.setSelectionRange(nextCursor, nextCursor);
  } catch {
    // Some input types do not support selectionRange.
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return next;
}

export function TouchKeysBar({
  onTogglePalette,
}: {
  onTogglePalette: () => void;
}) {
  const touchKeys = useSettingsStore((s) => s.touchKeys);
  const device = useDeviceKind();
  const chrome = useChromeInsets();
  const settingsOpen = useSettingsStore((s) => s.open);
  const assetsOpen = useAssetStore((s) => s.open);
  const fusionLibraryOpen = useFusionLibraryStore((s) => s.open);
  const printActive = usePrintStore((s) => s.active);

  const customizing = useToolbarStore((s) => s.customizing);
  const setCustomizing = useToolbarStore((s) => s.setCustomizing);

  const sketchMode = useSketchStore((s) => s.mode);
  const sketchTool = useSketchStore((s) => s.tool);
  const constraintTool = useSketchStore((s) => s.constraintTool);
  const activeToolId = useToolCoordinator((s) => s.activeToolId);

  const [layout, setLayout] = useState<TouchKeysLayout>(() => loadTouchKeysLayout());
  const [dragState, setDragState] = useState<{
    left: number;
    top: number;
    orientation: ToolbarOrientation;
  } | null>(null);
  const [measured, setMeasured] = useState<{ width: number; height: number }>({ width: 46, height: 280 });
  const [viewport, setViewport] = useState(() => ({
    vw: typeof window !== 'undefined' ? window.innerWidth : 1024,
    vh: typeof window !== 'undefined' ? window.innerHeight : 768,
  }));
  const [numpadOpen, setNumpadOpen] = useState(false);
  const [numpadCustomPos, setNumpadCustomPos] = useState<{ left: number; top: number } | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.localStorage.getItem('gcad:touchKeysNumpadPos:v1');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { left?: unknown; top?: unknown };
      if (typeof parsed.left === 'number' && typeof parsed.top === 'number') {
        return { left: parsed.left, top: parsed.top };
      }
    } catch {
      // ignore
    }
    return null;
  });
  const [numpadDragging, setNumpadDragging] = useState(false);
  const [itemReorder, setItemReorder] = useState<{ fromIndex: number; dropIndex: number } | null>(null);
  const [toolPickerOpen, setToolPickerOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  const barRef = useRef<HTMLDivElement>(null);
  const numpadRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<HTMLDivElement>(null);
  const lastFocusedInputRef = useRef<HTMLInputElement | null>(null);
  const freshTargetInputRef = useRef<HTMLInputElement | null>(null);
  const suppressClickUntilRef = useRef<number>(0);
  const suppressContextUntilRef = useRef<number>(0);
  const isBarDraggingRef = useRef<boolean>(false);
  const isItemReorderingRef = useRef<boolean>(false);

  const allToolsById = useMemo(() => {
    const map = new Map<string, SketchToolDef>();
    for (const sec of sketchSections()) {
      for (const tool of sec.tools) {
        map.set(tool.id, tool);
      }
    }
    return map;
  }, []);

  const toolSections = useMemo(() => sketchSections(), []);

  useEffect(() => {
    const onResize = () => setViewport({ vw: window.innerWidth, vh: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Remember the last focused HUD input so numpad taps target it cleanly.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement &&
        target.type !== 'checkbox' &&
        target.type !== 'radio' &&
        target.type !== 'file' &&
        !target.disabled
      ) {
        lastFocusedInputRef.current = target;
        freshTargetInputRef.current = target;
      }
    };
    window.addEventListener('focusin', onFocusIn, true);
    return () => window.removeEventListener('focusin', onFocusIn, true);
  }, []);

  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const w = Math.round(r.width);
        const h = Math.round(r.height);
        setMeasured((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [layout.orientation, layout.items.length, customizing]);

  useEffect(() => {
    if (!contextMenu && !toolPickerOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (contextMenu && !ctxRef.current?.contains(t)) setContextMenu(null);
      if (toolPickerOpen && !pickerRef.current?.contains(t) && !barRef.current?.contains(t)) {
        setToolPickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setToolPickerOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu, toolPickerOpen]);

  const visible =
    (touchKeys === 'on' || (touchKeys === 'auto' && device !== 'desktop')) &&
    !settingsOpen &&
    !assetsOpen &&
    !fusionLibraryOpen &&
    !printActive;

  if (!visible) return null;

  const updateLayout = (next: TouchKeysLayout) => {
    setLayout(next);
    saveTouchKeysLayout(next);
  };

  const pseudoBar: ToolbarInstance = {
    id: 'touch-keys',
    items: [],
    dock: layout.dock,
    x: layout.x,
    y: layout.y,
    centered: layout.centered,
    orientation: layout.orientation,
  };

  const resolved = resolveToolbarPosition(pseudoBar, measured, viewport.vw, viewport.vh, chrome, null);
  const orientation = dragState ? dragState.orientation : resolved.orientation;
  const isVertical = orientation === 'vertical';
  const left = dragState ? dragState.left : resolved.left;
  const top = dragState ? dragState.top : resolved.top;

  const isContextSuppressed = () =>
    isBarDraggingRef.current ||
    isItemReorderingRef.current ||
    performance.now() < suppressContextUntilRef.current;

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    isBarDraggingRef.current = true;
    suppressContextUntilRef.current = performance.now() + 800;
    setContextMenu(null);
    setToolPickerOpen(false);

    const el = barRef.current;
    if (!el) {
      isBarDraggingRef.current = false;
      return;
    }
    const startRect = el.getBoundingClientRect();
    let offsetX = event.clientX - startRect.left;
    let offsetY = event.clientY - startRect.top;

    // Collect other toolbar rects so this bar magnetically snaps alongside them.
    const otherRects: ToolbarRect[] = [];
    document.querySelectorAll<HTMLElement>('[data-toolbar-id]').forEach((node) => {
      const id = node.dataset.toolbarId;
      if (!id || id === 'touch-keys') return;
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        otherRects.push({ id, left: r.left, top: r.top, width: r.width, height: r.height });
      }
    });

    const initialSize = { width: startRect.width, height: startRect.height };
    const swappedSize = { width: startRect.height, height: startRect.width };
    let activeOrientation: ToolbarOrientation = orientation;
    let activeDock: ToolbarDockEdge = layout.dock;

    let lastSnapped = snapToolbarDrag(
      'touch-keys',
      startRect.left,
      startRect.top,
      initialSize,
      otherRects,
      window.innerWidth,
      window.innerHeight,
      chrome,
      activeOrientation,
      {
        pointer: { x: event.clientX, y: event.clientY },
        previousDock: activeDock,
        flippedSize: swappedSize,
      },
    );

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      suppressContextUntilRef.current = performance.now() + 800;
      const curSize = activeOrientation === orientation ? initialSize : swappedSize;
      const flippedSize = activeOrientation === orientation ? swappedSize : initialSize;
      const nextSnapped = snapToolbarDrag(
        'touch-keys',
        ev.clientX - offsetX,
        ev.clientY - offsetY,
        curSize,
        otherRects,
        window.innerWidth,
        window.innerHeight,
        chrome,
        activeOrientation,
        {
          pointer: { x: ev.clientX, y: ev.clientY },
          previousDock: activeDock,
          flippedSize,
        },
      );
      if (nextSnapped.orientation !== activeOrientation) {
        activeOrientation = nextSnapped.orientation;
        offsetX = activeOrientation === 'vertical' ? Math.round(flippedSize.width / 2) : 14;
        offsetY = activeOrientation === 'vertical' ? 14 : Math.round(flippedSize.height / 2);
      }
      activeDock = nextSnapped.dock;
      lastSnapped = nextSnapped;
      setDragState({
        left: lastSnapped.left,
        top: lastSnapped.top,
        orientation: lastSnapped.orientation,
      });
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      isBarDraggingRef.current = false;
      suppressContextUntilRef.current = performance.now() + 500;
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setDragState(null);
      updateLayout({
        ...layout,
        dock: lastSnapped.dock,
        x: lastSnapped.x,
        y: lastSnapped.y,
        centered: lastSnapped.centered,
        orientation: lastSnapped.orientation,
      });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Drag any shortcut key, divider, or pinned tool along the bar to reorder it.
  const beginItemReorder = (fromIndex: number, event: ReactPointerEvent) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const pointerId = event.pointerId;
    const captureEl = event.currentTarget as HTMLElement;
    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;
    let dropIndex = fromIndex;

    const computeDropIndex = (x: number, y: number): number => {
      const el = barRef.current;
      if (!el) return fromIndex;
      const nodes = Array.from(el.querySelectorAll<HTMLElement>('[data-touchkey-idx]'));
      for (let i = 0; i < nodes.length; i += 1) {
        const r = nodes[i]!.getBoundingClientRect();
        const mid = isVertical ? r.top + r.height / 2 : r.left + r.width / 2;
        if ((isVertical ? y : x) < mid) return i;
      }
      return nodes.length;
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!started) {
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (dist < (customizing ? 6 : 8)) return;
        started = true;
        isItemReorderingRef.current = true;
        suppressClickUntilRef.current = performance.now() + 400;
        suppressContextUntilRef.current = performance.now() + 1000;
        setContextMenu(null);
        try {
          captureEl.setPointerCapture(pointerId);
        } catch {
          // ignore
        }
      }
      suppressContextUntilRef.current = performance.now() + 800;
      dropIndex = computeDropIndex(ev.clientX, ev.clientY);
      setItemReorder({ fromIndex, dropIndex });
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (!started) return;
      isItemReorderingRef.current = false;
      suppressClickUntilRef.current = performance.now() + 300;
      suppressContextUntilRef.current = performance.now() + 500;
      setItemReorder(null);
      const nextItems = reorderTouchKeyItems(layout.items, fromIndex, dropIndex);
      if (nextItems !== layout.items) {
        updateLayout({ ...layout, items: nextItems });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const blurNonFormInput = () => {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')
    ) {
      active.blur();
    }
  };

  const triggerEnter = () => {
    const target = resolveTargetInput(lastFocusedInputRef.current);
    const form = target?.closest?.('form') as HTMLFormElement | null;
    if (form) {
      form.requestSubmit();
      freshTargetInputRef.current = null;
      return;
    }
    blurNonFormInput();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  };

  const triggerKey = (spec: KeySpec) => {
    if (spec.kind === 'esc') {
      if (numpadOpen) {
        setNumpadOpen(false);
        return;
      }
      blurNonFormInput();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      return;
    }
    if (spec.kind === 'numpad') {
      const target = resolveTargetInput(lastFocusedInputRef.current);
      if (target) {
        lastFocusedInputRef.current = target;
        freshTargetInputRef.current = target;
      }
      setNumpadOpen((v) => !v);
      return;
    }
    if (spec.kind === 'palette') {
      blurNonFormInput();
      onTogglePalette();
      return;
    }
    if (spec.kind === 'del') {
      blurNonFormInput();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
      return;
    }
    if (spec.kind === 'enter') {
      triggerEnter();
      return;
    }
    if (spec.kind === 'tool' && spec.keyChar) {
      blurNonFormInput();
      sketchToolForKey(spec.keyChar)?.start();
    }
  };

  const handleNumpadAction = (
    action: { kind: 'char'; char: string } | { kind: 'backspace' } | { kind: 'clear' } | { kind: 'tab' } | { kind: 'enter' },
  ) => {
    if (action.kind === 'enter') {
      triggerEnter();
      return;
    }
    const inputs = findHudTextInputs();
    if (action.kind === 'tab') {
      if (inputs.length === 0) return;
      const cur = resolveTargetInput(lastFocusedInputRef.current);
      const curIdx = cur ? inputs.indexOf(cur) : -1;
      const next = inputs[(curIdx + 1) % inputs.length]!;
      lastFocusedInputRef.current = next;
      freshTargetInputRef.current = next;
      // Notify focus listeners (e.g. LineToolHud focused='length'|'angle') without forcing soft keyboard if readOnly isn't needed
      next.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
      try {
        next.setSelectionRange(0, next.value.length);
      } catch {
        // ignore
      }
      return;
    }
    const target = resolveTargetInput(lastFocusedInputRef.current);
    if (!target) return;
    lastFocusedInputRef.current = target;
    const isFresh = freshTargetInputRef.current === target;
    applyNumpadEdit(target, action, isFresh && action.kind === 'char');
    freshTargetInputRef.current = null;
  };

  const isToolIdActive = (toolId?: string): boolean => {
    if (!toolId) return false;
    if (toolId === 'move' && sketchMode === 'draw' && sketchTool === 'sketchMove') return true;
    if (toolId === 'dimension.distance' && constraintTool === 'distance') return true;
    if (sketchMode === 'draw' && sketchTool === toolId) return true;
    return activeToolId === toolId;
  };

  const isToolPinned = (toolId: string): boolean =>
    layout.items.some((item) => item.kind === 'tool' && item.toolId === toolId);

  const togglePinTool = (toolId: string) => {
    const exists = isToolPinned(toolId);
    const nextItems: TouchKeyBarItem[] = exists
      ? layout.items.filter((item) => !(item.kind === 'tool' && item.toolId === toolId))
      : [...layout.items, { kind: 'tool', toolId }];
    updateLayout({ ...layout, items: nextItems });
  };

  // Compute smart popover position beside the bar, clamped inside viewport.
  const computePopoverPos = (popW: number, popH: number): { left: number; top: number } => {
    const barW = measured.width;
    const barH = measured.height;
    let px = left - popW - 8;
    let py = top + Math.round((barH - popH) / 2);
    if (isVertical) {
      if (left < viewport.vw / 2) {
        px = left + barW + 8;
      } else {
        px = left - popW - 8;
      }
    } else {
      px = left + Math.round((barW - popW) / 2);
      py = top > viewport.vh / 2 ? top - popH - 8 : top + barH + 8;
    }
    return {
      left: Math.max(8, Math.min(viewport.vw - popW - 8, px)),
      top: Math.max(8, Math.min(viewport.vh - popH - 42, py)),
    };
  };

  const defaultNumpadPos = numpadOpen ? computePopoverPos(196, 224) : null;
  const numpadPos = numpadOpen
    ? numpadCustomPos
      ? {
          left: Math.max(8, Math.min(viewport.vw - 196 - 8, numpadCustomPos.left)),
          top: Math.max(8, Math.min(viewport.vh - 224 - 42, numpadCustomPos.top)),
        }
      : defaultNumpadPos
    : null;
  const pickerPos = toolPickerOpen ? computePopoverPos(240, 300) : null;

  const beginNumpadDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if ((event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    event.stopPropagation();
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    const el = numpadRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const offsetX = event.clientX - rect.left;
    const offsetY = event.clientY - rect.top;
    let lastPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
    setNumpadDragging(true);

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const nextLeft = Math.round(Math.max(8, Math.min(window.innerWidth - rect.width - 8, ev.clientX - offsetX)));
      const nextTop = Math.round(Math.max(8, Math.min(window.innerHeight - rect.height - 42, ev.clientY - offsetY)));
      lastPos = { left: nextLeft, top: nextTop };
      setNumpadCustomPos(lastPos);
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      try {
        if (captureEl.hasPointerCapture(pointerId)) captureEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setNumpadDragging(false);
      try {
        window.localStorage.setItem('gcad:touchKeysNumpadPos:v1', JSON.stringify(lastPos));
      } catch {
        // ignore
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <>
      <div
        ref={barRef}
        role="toolbar"
        data-toolbar-id="touch-keys"
        data-toolbar-dock={layout.dock}
        data-toolbar-orientation={orientation}
        aria-label="Shortcut keys"
        aria-orientation={orientation}
        className="gcad-touch-keys"
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (isContextSuppressed()) return;
          setContextMenu({
            x: Math.min(viewport.vw - 200, Math.max(8, e.clientX)),
            y: Math.min(viewport.vh - 180, Math.max(8, e.clientY)),
          });
        }}
        style={{
          position: 'fixed',
          left,
          top,
          zIndex: dragState ? 105 : 78,
          display: 'inline-flex',
          flexDirection: isVertical ? 'column' : 'row',
          alignItems: 'center',
          gap: 5,
          padding: isVertical ? '5px 4px' : '4px 5px',
          maxWidth: isVertical ? undefined : 'calc(100vw - 16px)',
          maxHeight: isVertical ? 'calc(100vh - 110px)' : undefined,
          overflowY: isVertical ? 'auto' : 'visible',
          overflowX: isVertical ? 'visible' : 'auto',
          scrollbarWidth: 'none',
          borderRadius: 11,
          background: cssVar('chrome'),
          border: `1px solid ${dragState || itemReorder || customizing ? cssVar('accent-border') : cssVar('border-strong')}`,
          boxShadow: dragState ? '0 10px 28px rgba(0,0,0,0.35)' : cssVar('shadow'),
          userSelect: 'none',
          touchAction: 'none',
        }}
      >
        <style>{`.gcad-touch-keys::-webkit-scrollbar { display: none; }`}</style>

        {/* Moveable toolbar grip handle */}
        <div
          role="button"
          tabIndex={-1}
          aria-label="Move shortcut keys toolbar"
          title="Drag to move or dock shortcut bar (right-click for options)"
          onPointerDown={beginDrag}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: isVertical ? 34 : 20,
            height: isVertical ? 20 : 34,
            color: cssVar('text-faint'),
            cursor: dragState ? 'grabbing' : 'grab',
            borderRadius: 5,
            flexShrink: 0,
            touchAction: 'none',
            opacity: dragState ? 0.95 : 0.7,
          }}
        >
          {isVertical ? <GripHorizontal size={14} /> : <GripVertical size={14} />}
        </div>

        {layout.items.map((entry, idx) => {
          const isBeingDragged = itemReorder?.fromIndex === idx;
          const showDropBefore =
            itemReorder !== null &&
            itemReorder.dropIndex === idx &&
            itemReorder.fromIndex !== idx &&
            itemReorder.fromIndex + 1 !== idx;

          const dropBar = showDropBefore ? (
            <div
              aria-hidden
              style={
                isVertical
                  ? {
                      width: 30,
                      height: 3,
                      borderRadius: 2,
                      background: cssVar('accent'),
                      boxShadow: `0 0 8px ${cssVar('accent')}`,
                      flex: 'none',
                    }
                  : {
                      width: 3,
                      height: 30,
                      borderRadius: 2,
                      background: cssVar('accent'),
                      boxShadow: `0 0 8px ${cssVar('accent')}`,
                      flex: 'none',
                    }
              }
            />
          ) : null;

          if (entry.kind === 'divider') {
            return (
              <div
                key={`div:${entry.id}:${idx}`}
                data-touchkey-idx={idx}
                onPointerDown={(e) => beginItemReorder(idx, e)}
                title="Drag to reorder divider"
                style={{
                  display: 'inline-flex',
                  flexDirection: isVertical ? 'column' : 'row',
                  alignItems: 'center',
                  gap: 4,
                  padding: isVertical ? '3px 4px' : '4px 3px',
                  cursor: itemReorder ? 'grabbing' : 'grab',
                  touchAction: 'none',
                  opacity: isBeingDragged ? 0.45 : 1,
                  flex: 'none',
                }}
              >
                {dropBar}
                <div
                  aria-hidden
                  style={
                    isVertical
                      ? { width: 24, height: 1, background: cssVar('divider'), flex: 'none' }
                      : { width: 1, height: 24, background: cssVar('divider'), flex: 'none' }
                  }
                />
              </div>
            );
          }

          if (entry.kind === 'key') {
            const spec = CORE_KEYS_BY_ID[entry.id];
            const active =
              spec.kind === 'numpad' ? numpadOpen : isToolIdActive(spec.toolId);
            const isEsc = spec.kind === 'esc';
            const isPalette = spec.kind === 'palette';
            const isEnter = spec.kind === 'enter';
            return (
              <div
                key={`key:${spec.id}`}
                data-touchkey-idx={idx}
                style={{
                  display: 'inline-flex',
                  flexDirection: isVertical ? 'column' : 'row',
                  alignItems: 'center',
                  gap: 4,
                  flex: 'none',
                  opacity: isBeingDragged ? 0.45 : 1,
                }}
              >
                {dropBar}
                <button
                  type="button"
                  aria-label={spec.title}
                  aria-pressed={spec.kind === 'tool' || spec.kind === 'numpad' ? active : undefined}
                  title={`${spec.title} (drag to reorder)`}
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerDown={(e) => beginItemReorder(idx, e)}
                  onClick={() => {
                    if (performance.now() < suppressClickUntilRef.current) return;
                    triggerKey(spec);
                  }}
                  style={{
                    ...keyBtnStyle({ active, isEsc, isPalette, isEnter, isVertical }),
                    touchAction: 'none',
                  }}
                >
                  {spec.kind === 'numpad' ? (
                    <Calculator size={16} strokeWidth={2} />
                  ) : isEnter ? (
                    <CornerDownLeft size={19} strokeWidth={2.4} />
                  ) : (
                    spec.label
                  )}
                </button>
              </div>
            );
          }

          const tool = allToolsById.get(entry.toolId);
          if (!tool) return null;
          const active = isToolIdActive(tool.id);
          return (
            <div
              key={`tool:${tool.id}:${idx}`}
              data-touchkey-idx={idx}
              style={{
                position: 'relative',
                display: 'inline-flex',
                flexDirection: isVertical ? 'column' : 'row',
                alignItems: 'center',
                gap: 4,
                flex: 'none',
                opacity: isBeingDragged ? 0.45 : 1,
              }}
            >
              {dropBar}
              <button
                type="button"
                aria-label={tool.label}
                aria-pressed={active}
                title={tool.shortcut ? `${tool.label} (${tool.shortcut}) — drag to reorder` : `${tool.label} — drag to reorder`}
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => beginItemReorder(idx, e)}
                onClick={() => {
                  if (performance.now() < suppressClickUntilRef.current) return;
                  blurNonFormInput();
                  tool.start();
                }}
                style={{
                  ...keyBtnStyle({ active, isEsc: false, isPalette: false, isEnter: false, isVertical }),
                  touchAction: 'none',
                }}
              >
                {tool.icon}
              </button>
              {customizing ? (
                <button
                  type="button"
                  aria-label={`Remove ${tool.label}`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePinTool(tool.id);
                  }}
                  style={{
                    position: 'absolute',
                    top: -4,
                    right: -4,
                    width: 15,
                    height: 15,
                    padding: 0,
                    borderRadius: '50%',
                    border: `1px solid ${cssVar('chrome')}`,
                    background: cssVar('danger'),
                    color: '#fff',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <X size={9} />
                </button>
              ) : null}
            </div>
          );
        })}

        {/* End-of-bar drop slot indicator */}
        {itemReorder !== null &&
        itemReorder.dropIndex >= layout.items.length &&
        itemReorder.fromIndex !== layout.items.length - 1 ? (
          <div
            aria-hidden
            style={
              isVertical
                ? {
                    width: 30,
                    height: 3,
                    borderRadius: 2,
                    background: cssVar('accent'),
                    boxShadow: `0 0 8px ${cssVar('accent')}`,
                    flex: 'none',
                  }
                : {
                    width: 3,
                    height: 30,
                    borderRadius: 2,
                    background: cssVar('accent'),
                    boxShadow: `0 0 8px ${cssVar('accent')}`,
                    flex: 'none',
                  }
            }
          />
        ) : null}

        {customizing ? (
          <button
            type="button"
            aria-label="Add tool icon to shortcut bar"
            title="Pin a CAD tool icon onto this bar"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setToolPickerOpen((v) => !v)}
            style={{
              ...keyBtnStyle({ active: toolPickerOpen, isEsc: false, isPalette: false, isEnter: false, isVertical }),
              borderStyle: 'dashed',
            }}
          >
            <Plus size={15} />
          </button>
        ) : null}
      </div>

      {/* Compact Floating Numpad Popover */}
      {numpadOpen && numpadPos ? (
        <div
          ref={numpadRef}
          role="dialog"
          aria-label="Floating numpad"
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
          onMouseDown={(e) => e.preventDefault()}
          style={{
            position: 'fixed',
            left: numpadPos.left,
            top: numpadPos.top,
            width: 196,
            zIndex: 112,
            padding: 8,
            borderRadius: 11,
            background: cssVar('chrome'),
            border: `1px solid ${numpadDragging ? cssVar('accent-border') : cssVar('border-strong')}`,
            boxShadow: numpadDragging ? '0 10px 28px rgba(0,0,0,0.35)' : cssVar('shadow'),
            userSelect: 'none',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div
            onPointerDown={beginNumpadDrag}
            onDoubleClick={() => {
              setNumpadCustomPos(null);
              try {
                window.localStorage.removeItem('gcad:touchKeysNumpadPos:v1');
              } catch {
                // ignore
              }
            }}
            title="Drag to move numpad (double-click to reset)"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '2px 2px 4px',
              borderBottom: `1px solid ${cssVar('border')}`,
              cursor: numpadDragging ? 'grabbing' : 'grab',
              touchAction: 'none',
            }}
          >
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.07em',
                textTransform: 'uppercase',
                color: cssVar('text-muted'),
              }}
            >
              <GripHorizontal size={12} style={{ opacity: 0.7 }} />
              Numpad
            </span>
            <button
              type="button"
              aria-label="Close numpad"
              onClick={() => setNumpadOpen(false)}
              style={{
                width: 22,
                height: 22,
                padding: 0,
                border: 'none',
                borderRadius: 5,
                background: 'transparent',
                color: cssVar('text-muted'),
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={13} />
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
            {([
              { label: '7', action: { kind: 'char', char: '7' } },
              { label: '8', action: { kind: 'char', char: '8' } },
              { label: '9', action: { kind: 'char', char: '9' } },
              { label: '⌫', action: { kind: 'backspace' }, muted: true },
              { label: '4', action: { kind: 'char', char: '4' } },
              { label: '5', action: { kind: 'char', char: '5' } },
              { label: '6', action: { kind: 'char', char: '6' } },
              { label: '-', action: { kind: 'char', char: '-' }, muted: true },
              { label: '1', action: { kind: 'char', char: '1' } },
              { label: '2', action: { kind: 'char', char: '2' } },
              { label: '3', action: { kind: 'char', char: '3' } },
              { label: '+', action: { kind: 'char', char: '+' }, muted: true },
              { label: '0', action: { kind: 'char', char: '0' } },
              { label: '.', action: { kind: 'char', char: '.' } },
              { label: '/', action: { kind: 'char', char: '/' }, muted: true },
              { label: '*', action: { kind: 'char', char: '*' }, muted: true },
            ] as const).map((k) => (
              <button
                key={k.label}
                type="button"
                onClick={() => handleNumpadAction(k.action)}
                style={{
                  height: 34,
                  padding: 0,
                  borderRadius: 7,
                  border: `1px solid ${cssVar('border')}`,
                  background: 'muted' in k && k.muted ? cssVar('bg-elevated') : cssVar('section-bg'),
                  color: cssVar('text'),
                  fontSize: 13.5,
                  fontWeight: 600,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                {k.label === '⌫' ? <Delete size={15} /> : k.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.6fr', gap: 5 }}>
            <button
              type="button"
              onClick={() => handleNumpadAction({ kind: 'clear' })}
              style={numpadFooterBtn(false)}
            >
              Clr
            </button>
            <button
              type="button"
              onClick={() => handleNumpadAction({ kind: 'tab' })}
              title="Jump to next input field"
              style={numpadFooterBtn(false)}
            >
              Tab
            </button>
            <button
              type="button"
              onClick={() => handleNumpadAction({ kind: 'enter' })}
              style={numpadFooterBtn(true)}
            >
              <CornerDownLeft size={14} strokeWidth={2.4} />
              <span>OK</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Pin Tool Icon Picker */}
      {toolPickerOpen && pickerPos ? (
        <div
          ref={pickerRef}
          role="dialog"
          aria-label="Pin tool icons to shortcut bar"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: pickerPos.left,
            top: pickerPos.top,
            width: 240,
            maxHeight: 300,
            overflowY: 'auto',
            zIndex: 114,
            padding: 8,
            borderRadius: 10,
            background: cssVar('chrome'),
            border: `1px solid ${cssVar('border-strong')}`,
            boxShadow: cssVar('shadow'),
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: cssVar('text') }}>Pin Tool Icons</span>
            <button
              type="button"
              aria-label="Close tool picker"
              onClick={() => setToolPickerOpen(false)}
              style={{
                border: 'none',
                background: 'transparent',
                color: cssVar('text-muted'),
                cursor: 'pointer',
                padding: 2,
              }}
            >
              <X size={13} />
            </button>
          </div>
          {toolSections.map((sec) => (
            <div key={sec.section} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span
                style={{
                  fontSize: 9.5,
                  fontWeight: 700,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: cssVar('text-muted'),
                }}
              >
                {sec.section}
              </span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {sec.tools.map((tool) => {
                  const pinned = isToolPinned(tool.id);
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      title={tool.label}
                      onClick={() => togglePinTool(tool.id)}
                      style={{
                        width: 32,
                        height: 32,
                        padding: 0,
                        borderRadius: 6,
                        border: `1px solid ${pinned ? cssVar('accent-border-strong') : cssVar('border')}`,
                        background: pinned ? cssVar('accent-soft') : cssVar('section-bg'),
                        color: pinned ? cssVar('accent') : cssVar('text'),
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      {tool.icon}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* Right-click / long-press toolbar options menu */}
      {contextMenu ? (
        <div
          ref={ctxRef}
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: contextMenu.x,
            top: contextMenu.y,
            minWidth: 185,
            zIndex: 118,
            padding: 4,
            borderRadius: 9,
            background: cssVar('chrome'),
            border: `1px solid ${cssVar('border-strong')}`,
            boxShadow: cssVar('shadow'),
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              setToolPickerOpen(true);
            }}
            style={ctxItemStyle}
          >
            <Plus size={13} />
            <span>Pin / Unpin Tool Icons…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              updateLayout({
                ...layout,
                dock: 'float',
                x: left,
                y: top,
                centered: false,
                orientation: isVertical ? 'horizontal' : 'vertical',
              });
            }}
            style={ctxItemStyle}
          >
            <RotateCw size={13} />
            <span>{isVertical ? 'Flip to Horizontal' : 'Flip to Vertical'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              setCustomizing(!customizing);
            }}
            style={ctxItemStyle}
          >
            <SlidersHorizontal size={13} />
            <span>{customizing ? 'Finish Customizing' : 'Customize Toolbars…'}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              updateLayout(defaultTouchKeysLayout());
            }}
            style={ctxItemStyle}
          >
            <RotateCcw size={13} />
            <span>Reset Bar Position &amp; Order</span>
          </button>
        </div>
      ) : null}
    </>
  );
}

function keyBtnStyle({
  active,
  isEsc,
  isPalette,
  isEnter,
  isVertical,
}: {
  active: boolean;
  isEsc: boolean;
  isPalette: boolean;
  isEnter: boolean;
  isVertical: boolean;
}): CSSProperties {
  return {
    width: isEnter && !isVertical ? 56 : 38,
    height: isEnter && isVertical ? 54 : 34,
    padding: 0,
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 7,
    border: `1px solid ${
      active
        ? cssVar('accent-border-strong')
        : isEnter
          ? cssVar('accent-border-strong')
          : isPalette
            ? cssVar('accent-border')
            : isEsc
              ? cssVar('danger-border')
              : cssVar('border')
    }`,
    background: active
      ? cssVar('accent-soft')
      : isEnter
        ? `color-mix(in srgb, ${cssVar('accent')} 18%, ${cssVar('section-bg')})`
        : isPalette
          ? `color-mix(in srgb, ${cssVar('accent')} 10%, transparent)`
          : cssVar('section-bg'),
    color: active
      ? cssVar('accent')
      : isEnter
        ? cssVar('accent')
        : isEsc
          ? cssVar('danger')
          : isPalette
            ? cssVar('accent')
            : cssVar('text'),
    fontSize: 12,
    fontWeight: 700,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    lineHeight: 1,
    cursor: 'pointer',
  };
}

function numpadFooterBtn(primary: boolean): CSSProperties {
  return {
    height: 34,
    padding: '0 6px',
    borderRadius: 7,
    border: `1px solid ${primary ? cssVar('accent-border-strong') : cssVar('border')}`,
    background: primary ? cssVar('accent-soft') : cssVar('bg-elevated'),
    color: primary ? cssVar('accent') : cssVar('text'),
    fontSize: 12,
    fontWeight: 700,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    cursor: 'pointer',
  };
}

const ctxItemStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '6px 9px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  textAlign: 'left',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};
