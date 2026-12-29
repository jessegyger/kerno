/**
 * Moveable, dockable shortcut & numpad toolbar for tablet, phone, and pen use without a keyboard.
 * Integrates with the toolbar docking/snapping & customize system (snapToolbarDrag / resolveToolbarPosition)
 * while staying local-only per device so desktop & MacBook layouts remain untouched.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowBigUp,
  Calculator,
  CornerDownLeft,
  Delete,
  GripHorizontal,
  GripVertical,
  Plus,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useTouchShiftStore } from './touchShiftStore';
import { tTool, useT } from '../i18n';
import { usePrintStore } from '../print/printStore';
import { useAssetStore } from '../session/assetStore';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { useSketchStore } from '../sketch/store';
import { useToolCoordinator } from '../session/toolCoordinator';
import { useChromeInsets } from './chromeLayout';
import { useDeviceKind } from './deviceLayout';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';
import {
  Z_MENU,
  raiseSurface,
  raiseSurfaceAbove,
  releaseSurface,
  useSurfaceZIndex,
} from './windowFocus';
import {
  MAX_TOOLBAR_BUTTON_SIZE,
  MIN_TOOLBAR_BUTTON_SIZE,
  resolveToolbarPosition,
  snapToolbarDrag,
  useToolbarStore,
  type ToolbarDockEdge,
  type ToolbarInstance,
  type ToolbarOrientation,
  type ToolbarRect,
} from './toolbarStore';

import {
  defaultTouchKeyItems,
  findActiveToolForm,
  reorderTouchKeyItems,
  TOUCH_KEY_SPECS,
  triggerTouchKeyAction,
  useTouchKeysStore,
  type TouchKeyBarItem,
  type TouchKeySpec,
} from './touchKeysStore';
import {
  armTouchInput,
  clearArmedTouchInput,
  getArmedTouchInput,
  shouldAutoFocusInput,
  subscribeArmedTouchInput,
} from './dragInput';
import type { ToolbarItem, TouchKeyId } from './toolbarStore';
import { ToolbarAddPicker } from './ToolbarAddPicker';
import { buildAllToolbarToolsById, useCanUndoRedo } from './toolbarCatalog';

export { defaultTouchKeyItems, reorderTouchKeyItems, type TouchKeyBarItem };

function toToolbarItem(entry: TouchKeyBarItem): ToolbarItem {
  if (entry.kind === 'key') return { kind: 'key', keyId: entry.id };
  if (entry.kind === 'tool') return { kind: 'tool', toolId: entry.toolId };
  return { kind: 'divider', id: entry.id };
}

function isEditableTextInput(el: Element | null): el is HTMLInputElement {
  return (
    el instanceof HTMLInputElement &&
    el.type !== 'checkbox' &&
    el.type !== 'radio' &&
    el.type !== 'hidden' &&
    el.type !== 'file' &&
    el.type !== 'range' &&
    !el.disabled &&
    !el.readOnly
  );
}

/** Find all visible, editable text/number inputs inside active tool HUD forms. */
function findHudTextInputs(): HTMLInputElement[] {
  if (typeof document === 'undefined') return [];
  const selector =
    'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="file"]):not([type="range"]):not([disabled]):not([readonly])';
  const toolForms = Array.from(
    document.querySelectorAll<HTMLFormElement>('form[data-window-variant="tool"]'),
  );
  const visibleOf = (list: HTMLInputElement[]) =>
    list.filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
  if (toolForms.length > 0) {
    const toolInputs = visibleOf(
      toolForms.flatMap((form) => Array.from(form.querySelectorAll<HTMLInputElement>(selector))),
    );
    if (toolInputs.length > 0) return toolInputs;
  }
  return visibleOf(Array.from(document.querySelectorAll<HTMLInputElement>(`form ${selector}`)));
}

function resolveTargetInput(preferred: HTMLInputElement | null): HTMLInputElement | null {
  const armed = getArmedTouchInput();
  if (armed && isEditableTextInput(armed)) {
    const rect = armed.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return armed;
  }
  if (preferred && document.contains(preferred) && isEditableTextInput(preferred)) {
    const rect = preferred.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return preferred;
  }
  const active = document.activeElement;
  if (isEditableTextInput(active)) {
    return active;
  }
  return findHudTextInputs()[0] ?? null;
}

export interface NumpadEditSession {
  input: HTMLInputElement | null;
  lastValue: string | null;
}

/**
 * Determines whether the next numpad character should overwrite the whole field
 * instead of appending to the end:
 * - The field was freshly armed (new tool, Tab, arrow drag, focusin, or numpad open), OR
 * - The field is not the one currently being edited by the numpad, OR
 * - The field's value changed externally since the last numpad key (e.g. moving a line
 *   endpoint, starting the next line segment, or dragging a 3D arrow), OR
 * - The entire non-empty value is selected.
 */
export function shouldNumpadReplaceAll(
  session: NumpadEditSession,
  target: HTMLInputElement,
  armedInput: HTMLInputElement | null,
): boolean {
  if (armedInput === target) return true;
  if (session.input !== target) return true;
  if (session.lastValue !== target.value) return true;
  const start = target.selectionStart;
  const end = target.selectionEnd;
  if (
    typeof start === 'number' &&
    typeof end === 'number' &&
    target.value.length > 0 &&
    start === 0 &&
    end === target.value.length
  ) {
    return true;
  }
  return false;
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
  const t = useT();
  const touchKeys = useSettingsStore((s) => s.touchKeys);
  const setTouchKeys = useSettingsStore((s) => s.setTouchKeys);
  const resetAllToolbars = useToolbarStore((s) => s.resetToolbars);
  const globalButtonSize = useToolbarStore((s) => s.buttonSize);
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

  const layout = useTouchKeysStore((s) => s.layout);
  const updateLayout = useTouchKeysStore((s) => s.setLayout);
  const setBarButtonSize = useTouchKeysStore((s) => s.setButtonSize);
  const buttonSize = layout.buttonSize ?? globalButtonSize;
  const removeTouchKeyItem = useTouchKeysStore((s) => s.removeItem);
  const reorderTouchKeyItem = useTouchKeysStore((s) => s.reorderItem);
  const togglePinTool = useTouchKeysStore((s) => s.togglePinTool);
  const numpadOpen = useTouchKeysStore((s) => s.numpadOpen);
  const setNumpadOpen = useTouchKeysStore((s) => s.setNumpadOpen);
  const numpadAnchorRect = useTouchKeysStore((s) => s.numpadAnchorRect);
  const setNumpadAnchorRect = useTouchKeysStore((s) => s.setNumpadAnchorRect);
  const touchShiftHeld = useTouchShiftStore((s) => s.held);
  const touchShiftLocked = useTouchShiftStore((s) => s.locked);
  const externalDropIndex = useTouchKeysStore((s) => s.externalDropIndex);
  const setExternalToolbarDrop = useTouchKeysStore((s) => s.setExternalToolbarDrop);
  const insertToolbarItem = useToolbarStore((s) => s.insertItem);
  const popOutToolbarItem = useToolbarStore((s) => s.popOutItem);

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
  const [itemReorder, setItemReorder] = useState<{
    fromIndex: number;
    dropIndex: number | null;
    targetToolbarId: string | null;
    x: number;
    y: number;
    tornOff: boolean;
  } | null>(null);
  const [toolPickerOpen, setToolPickerOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  const barRef = useRef<HTMLDivElement>(null);
  const numpadRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<HTMLDivElement>(null);
  const lastFocusedInputRef = useRef<HTMLInputElement | null>(null);
  const freshTargetInputRef = useRef<HTMLInputElement | null>(null);
  const numpadSessionRef = useRef<NumpadEditSession>({ input: null, lastValue: null });
  const suppressClickUntilRef = useRef<number>(0);
  const suppressContextUntilRef = useRef<number>(0);
  const isBarDraggingRef = useRef<boolean>(false);
  const isItemReorderingRef = useRef<boolean>(false);

  const { canUndo, canRedo } = useCanUndoRedo();
  const allToolsById = useMemo(() => buildAllToolbarToolsById(), []);

  useEffect(() => {
    const onResize = () => setViewport({ vw: window.innerWidth, vh: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Allow any toolbar hosting an `S` key button to open the Command Palette
  useEffect(() => {
    const onToggle = () => onTogglePalette();
    window.addEventListener('gcad:toggle-palette', onToggle);
    return () => window.removeEventListener('gcad:toggle-palette', onToggle);
  }, [onTogglePalette]);

  // Remember the last focused or armed HUD input so numpad taps target it cleanly
  // and overwrite on the first digit.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (target instanceof Element && isEditableTextInput(target)) {
        lastFocusedInputRef.current = target;
        freshTargetInputRef.current = target;
        numpadSessionRef.current = { input: null, lastValue: null };
        if (!shouldAutoFocusInput() && target.closest('form')) {
          armTouchInput(target, 'select');
        }
      }
    };
    const unsubArmed = subscribeArmedTouchInput((input, state) => {
      if (!input) {
        freshTargetInputRef.current = null;
        numpadSessionRef.current = { input: null, lastValue: null };
        return;
      }
      if (state === 'select') {
        lastFocusedInputRef.current = input;
        freshTargetInputRef.current = input;
        numpadSessionRef.current = { input: null, lastValue: null };
      }
    });
    window.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.removeEventListener('focusin', onFocusIn, true);
      unsubArmed();
    };
  }, []);

  // On touch/tablet devices, automatically highlight and arm the first visible tool
  // input when a tool HUD opens or when the floating numpad opens, without popping up
  // the OS soft keyboard.
  useEffect(() => {
    if (shouldAutoFocusInput()) return;
    const raf = window.requestAnimationFrame(() => {
      if (getArmedTouchInput()) return;
      const first = findHudTextInputs()[0] ?? null;
      if (first) armTouchInput(first, 'select');
    });
    return () => window.cancelAnimationFrame(raf);
  }, [numpadOpen, activeToolId, sketchMode, sketchTool]);

  // While the floating 123 numpad is open, prevent plain HUD <input> elements from
  // popping up the OS virtual keyboard when tapped to switch fields.
  useEffect(() => {
    if (!numpadOpen) return;
    const overridden = new Set<HTMLInputElement>();
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element) || !isEditableTextInput(target)) return;
      if (!target.closest('form') || target.inputMode === 'none') return;
      if (!target.hasAttribute('data-gcad-prev-inputmode')) {
        target.setAttribute('data-gcad-prev-inputmode', target.getAttribute('inputmode') ?? '');
      }
      target.inputMode = 'none';
      overridden.add(target);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      for (const el of overridden) {
        const prev = el.getAttribute('data-gcad-prev-inputmode');
        el.removeAttribute('data-gcad-prev-inputmode');
        if (prev) el.setAttribute('inputmode', prev);
        else el.removeAttribute('inputmode');
      }
    };
  }, [numpadOpen]);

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
    if (!contextMenu) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (contextMenu && !ctxRef.current?.contains(t)) setContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  const barVisible =
    (touchKeys === 'on' || (touchKeys === 'auto' && device !== 'desktop')) &&
    !settingsOpen &&
    !assetsOpen &&
    !fusionLibraryOpen &&
    !printActive;

  const surfaceId = 'toolbar:touch-keys';
  const surfaceZ = useSurfaceZIndex(surfaceId);
  useLayoutEffect(() => {
    if (!barVisible) return;
    raiseSurface(surfaceId);
    return () => releaseSurface(surfaceId);
  }, [surfaceId, barVisible]);

  if (!barVisible && !numpadOpen) return null;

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

  const beginDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    options?: { openMenuOnTap?: boolean },
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    const captureEl = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const dragThreshold = event.pointerType === 'mouse' ? 6 : 8;
    let moved = false;
    try {
      captureEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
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
      if (!moved) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < dragThreshold) return;
        moved = true;
        isBarDraggingRef.current = true;
      }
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
      if (moved) {
        updateLayout({
          ...layout,
          dock: lastSnapped.dock,
          x: lastSnapped.x,
          y: lastSnapped.y,
          centered: lastSnapped.centered,
          orientation: lastSnapped.orientation,
        });
      } else if (options?.openMenuOnTap && ev.type !== 'pointercancel') {
        setContextMenu({
          x: Math.min(viewport.vw - 200, Math.max(8, ev.clientX)),
          y: Math.min(viewport.vh - 200, Math.max(8, ev.clientY)),
        });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // Drag any shortcut key, divider, or pinned tool to reorder within this bar,
  // move it onto ANY other CAD toolbar, or tear it off onto the canvas.
  const beginItemReorder = (fromIndex: number, event: ReactPointerEvent) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const pointerId = event.pointerId;
    const captureEl = event.currentTarget as HTMLElement;
    const startX = event.clientX;
    const startY = event.clientY;
    const sourceEntry = layout.items[fromIndex];
    if (!sourceEntry) return;
    const isShiftEntry = sourceEntry.kind === 'key' && sourceEntry.id === 'shift';
    const isPenPointer = event.pointerType === 'pen';
    const pressStartMs = performance.now();
    let shiftWasLocked = false;

    if (isShiftEntry && !customizing) {
      event.stopPropagation();
      event.preventDefault();
      shiftWasLocked = useTouchShiftStore.getState().locked;
      if (!isPenPointer && !shiftWasLocked) {
        useTouchShiftStore.getState().setHeld(true);
      }
    }

    let started = false;
    let targetToolbarId: string | null = 'touch-keys';
    let dropIndex: number | null = fromIndex;
    let tornOff = false;

    const hitTestAllToolbars = (
      x: number,
      y: number,
    ): { toolbarId: string; index: number } | null => {
      // Check TouchKeysBar itself first
      const selfEl = barRef.current;
      if (selfEl) {
        const rect = selfEl.getBoundingClientRect();
        const pad = 16;
        if (x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad) {
          const nodes = Array.from(selfEl.querySelectorAll<HTMLElement>('[data-touchkey-idx]'));
          let index = nodes.length;
          for (let i = 0; i < nodes.length; i += 1) {
            const r = nodes[i]!.getBoundingClientRect();
            const mid = isVertical ? r.top + r.height / 2 : r.left + r.width / 2;
            if ((isVertical ? y : x) < mid) {
              index = i;
              break;
            }
          }
          return { toolbarId: 'touch-keys', index };
        }
      }
      // Check all SketchToolbar toolbars
      const allBars = Array.from(document.querySelectorAll<HTMLElement>('[data-toolbar-id]'));
      for (const barEl of allBars) {
        const id = barEl.dataset.toolbarId;
        if (!id || id === 'touch-keys') continue;
        const rect = barEl.getBoundingClientRect();
        const pad = 12;
        if (x < rect.left - pad || x > rect.right + pad || y < rect.top - pad || y > rect.bottom + pad) {
          continue;
        }
        const vertical = barEl.dataset.toolbarOrientation === 'vertical';
        const nodes = Array.from(barEl.querySelectorAll<HTMLElement>('[data-tb-item-idx]'));
        let index = nodes.length;
        for (let i = 0; i < nodes.length; i += 1) {
          const r = nodes[i]!.getBoundingClientRect();
          const mid = vertical ? r.top + r.height / 2 : r.left + r.width / 2;
          if ((vertical ? y : x) < mid) {
            index = i;
            break;
          }
        }
        return { toolbarId: id, index };
      }
      return null;
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!started) {
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        const threshold = isShiftEntry && !customizing ? 14 : customizing ? 6 : 8;
        if (dist < threshold) return;
        // If another finger is actively aiming with Shift, keep holding Shift instead of dragging the button.
        if (isShiftEntry && !customizing && useTouchShiftStore.getState().crosshair) return;
        if (isShiftEntry) useTouchShiftStore.getState().setHeld(false);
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
      const hit = hitTestAllToolbars(ev.clientX, ev.clientY);
      if (hit) {
        targetToolbarId = hit.toolbarId;
        dropIndex = hit.index;
        tornOff = false;
        setExternalToolbarDrop(hit.toolbarId === 'touch-keys' ? null : { toolbarId: hit.toolbarId, index: hit.index });
      } else {
        targetToolbarId = null;
        dropIndex = null;
        tornOff = sourceEntry.kind !== 'divider';
        setExternalToolbarDrop(null);
      }
      setItemReorder({
        fromIndex,
        dropIndex,
        targetToolbarId,
        x: ev.clientX,
        y: ev.clientY,
        tornOff,
      });
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (isShiftEntry) {
        const wasUsed = useTouchShiftStore.getState().usedWhileHeld;
        const heldMs = performance.now() - pressStartMs;
        useTouchShiftStore.getState().setHeld(false);
        if (!started && !customizing && ev.type !== 'pointercancel') {
          if (isPenPointer) {
            useTouchShiftStore.getState().toggleLocked();
          } else if (shiftWasLocked) {
            useTouchShiftStore.getState().unlock();
          } else if (!wasUsed && heldMs < 260) {
            useTouchShiftStore.getState().setLocked(true);
          }
        }
      }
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
      setExternalToolbarDrop(null);

      if (targetToolbarId === 'touch-keys' && dropIndex !== null) {
        reorderTouchKeyItem(fromIndex, dropIndex);
      } else if (targetToolbarId && dropIndex !== null) {
        insertToolbarItem(targetToolbarId, toToolbarItem(sourceEntry), dropIndex);
        if (layout.items.length > 1) {
          removeTouchKeyItem(fromIndex);
        }
      } else if (tornOff && sourceEntry.kind !== 'divider') {
        popOutToolbarItem(toToolbarItem(sourceEntry), { x: ev.clientX - 20, y: ev.clientY - 20 });
        if (layout.items.length > 1) {
          removeTouchKeyItem(fromIndex);
        }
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
    const form = (target?.closest?.('form') as HTMLFormElement | null) ?? findActiveToolForm();
    if (form) {
      form.requestSubmit();
      freshTargetInputRef.current = null;
      numpadSessionRef.current = { input: null, lastValue: null };
      if (!shouldAutoFocusInput()) clearArmedTouchInput();
      return;
    }
    blurNonFormInput();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  };

  const triggerKey = (spec: TouchKeySpec) => {
    triggerTouchKeyAction(spec.id, {
      onEnter: triggerEnter,
      onPalette: onTogglePalette,
      onNumpad: () => {
        const opening = !numpadOpen;
        const target = resolveTargetInput(lastFocusedInputRef.current);
        if (target && opening) {
          lastFocusedInputRef.current = target;
          freshTargetInputRef.current = target;
          numpadSessionRef.current = { input: null, lastValue: null };
          if (!shouldAutoFocusInput()) {
            armTouchInput(target, 'select');
          }
        }
        if (opening) setNumpadAnchorRect(null);
        setNumpadOpen(opening);
      },
    });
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
      numpadSessionRef.current = { input: null, lastValue: null };
      if (!shouldAutoFocusInput()) {
        armTouchInput(next, 'select');
      } else {
        next.focus();
        next.select();
      }
      // Notify focus listeners (e.g. LineToolHud focused='length'|'angle')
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
    const replaceAll =
      action.kind === 'char' &&
      shouldNumpadReplaceAll(numpadSessionRef.current, target, freshTargetInputRef.current);
    const nextValue = applyNumpadEdit(target, action, replaceAll);
    numpadSessionRef.current = { input: target, lastValue: nextValue };
    freshTargetInputRef.current = null;
    if (!shouldAutoFocusInput()) {
      armTouchInput(target, 'editing');
    }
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

  const computeAnchorNumpadPos = (
    rect: { left: number; top: number; width: number; height: number },
    popW: number,
    popH: number,
  ): { left: number; top: number } => {
    const gap = 8;
    let px: number;
    let py: number;
    if (rect.left - popW - gap >= 8) {
      // Place cleanly to the left of a right-docked tool HUD
      px = rect.left - popW - gap;
      py = rect.top;
    } else if (rect.left + rect.width + popW + gap <= viewport.vw - 8) {
      // Place cleanly to the right of a left-docked tool HUD
      px = rect.left + rect.width + gap;
      py = rect.top;
    } else if (rect.top - popH - gap >= 48) {
      // Narrow phone bottom-docked tool: place directly above the tool HUD
      px = rect.left + Math.round((rect.width - popW) / 2);
      py = rect.top - popH - gap;
    } else {
      // Place directly below the tool HUD
      px = rect.left + Math.round((rect.width - popW) / 2);
      py = rect.top + rect.height + gap;
    }
    return {
      left: Math.round(Math.max(8, Math.min(viewport.vw - popW - 8, px))),
      top: Math.round(Math.max(8, Math.min(viewport.vh - popH - 42, py))),
    };
  };

  const defaultNumpadPos = numpadOpen
    ? numpadAnchorRect
      ? computeAnchorNumpadPos(numpadAnchorRect, 196, 224)
      : computePopoverPos(196, 224)
    : null;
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

  const draggedEntry = itemReorder ? layout.items[itemReorder.fromIndex] ?? null : null;

  return (
    <>
      {barVisible ? (
      <div
        ref={barRef}
        role="toolbar"
        data-toolbar-id="touch-keys"
        data-toolbar-dock={layout.dock}
        data-toolbar-orientation={orientation}
        aria-label={t('ws.touchKeys.toolbarAria')}
        aria-orientation={orientation}
        className="gcad-touch-keys"
        onPointerDownCapture={() => raiseSurfaceAbove(surfaceId, 'chrome:browser')}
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
          zIndex: dragState ? surfaceZ + 1 : surfaceZ,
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
          border: `1px solid ${dragState || itemReorder || externalDropIndex !== null || customizing ? cssVar('accent-border') : cssVar('border-strong')}`,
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
          aria-label={t('ws.touchKeys.gripAria')}
          title={t('ws.touchKeys.gripTitle')}
          onPointerDown={(event) => beginDrag(event, { openMenuOnTap: true })}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: isVertical ? Math.max(24, buttonSize - 4) : 24,
            height: isVertical ? 24 : Math.max(24, buttonSize - 4),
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
          const showInternalDrop =
            itemReorder !== null &&
            itemReorder.targetToolbarId === 'touch-keys' &&
            itemReorder.dropIndex === idx &&
            itemReorder.fromIndex !== idx &&
            itemReorder.fromIndex + 1 !== idx;
          const showExternalDrop = externalDropIndex === idx;
          const showDropBefore = showInternalDrop || showExternalDrop;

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
                title={t('ws.touchKeys.dividerTitle')}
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
                      ? { width: Math.max(14, Math.round(buttonSize * 0.62)), height: 1, background: cssVar('divider'), flex: 'none' }
                      : { width: 1, height: Math.max(14, Math.round(buttonSize * 0.62)), background: cssVar('divider'), flex: 'none' }
                  }
                />
              </div>
            );
          }

          if (entry.kind === 'key') {
            const spec = TOUCH_KEY_SPECS[entry.id];
            const isShift = spec.kind === 'shift';
            const active = isShift
              ? touchShiftHeld || touchShiftLocked
              : spec.kind === 'numpad'
                ? numpadOpen
                : isToolIdActive(spec.toolId);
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
                  aria-pressed={spec.kind === 'tool' || spec.kind === 'numpad' || isShift ? active : undefined}
                  title={t('ws.touchKeys.keyDragHint', { title: spec.title })}
                  onMouseDown={(e) => e.preventDefault()}
                  onContextMenu={isShift ? (e) => e.preventDefault() : undefined}
                  onPointerDown={(e) => beginItemReorder(idx, e)}
                  onClick={() => {
                    if (isShift) return;
                    if (performance.now() < suppressClickUntilRef.current) return;
                    triggerKey(spec);
                  }}
                  style={{
                    ...keyBtnStyle({ active, isEsc, isPalette, isEnter, isShift, isVertical, buttonSize }),
                    position: 'relative',
                    touchAction: 'none',
                    WebkitTouchCallout: 'none',
                  }}
                >
                  {isShift ? (
                    <>
                      <ArrowBigUp
                        size={Math.max(11, Math.round(19 * (buttonSize / 38)))}
                        strokeWidth={2.2}
                        fill={active ? 'currentColor' : 'none'}
                      />
                      {touchShiftLocked ? (
                        <span
                          aria-hidden="true"
                          style={{
                            position: 'absolute',
                            top: 3,
                            right: 3,
                            width: 5,
                            height: 5,
                            borderRadius: '50%',
                            background: cssVar('accent'),
                            boxShadow: `0 0 6px ${cssVar('accent')}`,
                          }}
                        />
                      ) : null}
                    </>
                  ) : spec.kind === 'numpad' ? (
                    <Calculator size={Math.max(10, Math.round(16 * (buttonSize / 38)))} strokeWidth={2} />
                  ) : isEnter ? (
                    <CornerDownLeft size={Math.max(11, Math.round(19 * (buttonSize / 38)))} strokeWidth={2.4} />
                  ) : (
                    spec.label
                  )}
                </button>
              </div>
            );
          }

          const catalogEntry = allToolsById.get(entry.toolId);
          if (!catalogEntry) return null;
          const { tool, color } = catalogEntry;
          const localizedLabel = tTool(tool.id, tool.label);
          const active = isToolIdActive(tool.id);
          const isHistoryDisabled =
            (tool.id === 'edit:undo' && !canUndo) ||
            (tool.id === 'edit:redo' && !canRedo);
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
                aria-label={localizedLabel}
                aria-pressed={active}
                aria-disabled={!customizing && isHistoryDisabled ? true : undefined}
                title={
                  tool.shortcut
                    ? t('ws.touchKeys.toolDragShortcut', { label: localizedLabel, shortcut: tool.shortcut })
                    : t('ws.touchKeys.toolDrag', { label: localizedLabel })
                }
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => beginItemReorder(idx, e)}
                onClick={() => {
                  if (performance.now() < suppressClickUntilRef.current) return;
                  if (isHistoryDisabled) return;
                  blurNonFormInput();
                  tool.start();
                }}
                style={{
                  ...keyBtnStyle({ active, isEsc: false, isPalette: false, isEnter: false, isVertical, buttonSize }),
                  color: active ? cssVar('accent') : color,
                  opacity: !customizing && isHistoryDisabled ? 0.36 : 1,
                  cursor: !customizing && isHistoryDisabled ? 'default' : 'pointer',
                  touchAction: 'none',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    transform: buttonSize === 38 ? undefined : `scale(${(buttonSize / 38).toFixed(3)})`,
                  }}
                >
                  {tool.icon}
                </span>
              </button>
              {customizing ? (
                <button
                  type="button"
                  aria-label={t('ws.touchKeys.removeTool', { label: localizedLabel })}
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
        {(itemReorder !== null &&
          itemReorder.targetToolbarId === 'touch-keys' &&
          itemReorder.dropIndex !== null &&
          itemReorder.dropIndex >= layout.items.length &&
          itemReorder.fromIndex !== layout.items.length - 1) ||
        (externalDropIndex !== null && externalDropIndex >= layout.items.length) ? (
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
            aria-label={t('ws.touchKeys.addToolAria')}
            title={t('ws.touchKeys.addToolTitle')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setToolPickerOpen((v) => !v)}
            style={{
              ...keyBtnStyle({ active: toolPickerOpen, isEsc: false, isPalette: false, isEnter: false, isVertical, buttonSize }),
              borderStyle: 'dashed',
            }}
          >
            <Plus size={15} />
          </button>
        ) : null}
      </div>
      ) : null}

      {/* Floating ghost preview while dragging an item out of TouchKeysBar onto another toolbar or canvas */}
      {itemReorder && itemReorder.targetToolbarId !== 'touch-keys' && draggedEntry ? (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: itemReorder.x + 12,
            top: itemReorder.y + 12,
            zIndex: 208,
            pointerEvents: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 10px',
            borderRadius: 8,
            border: `1px solid ${cssVar('accent-border')}`,
            background: cssVar('chrome'),
            color: cssVar('text'),
            boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          <span>
            {draggedEntry.kind === 'key'
              ? TOUCH_KEY_SPECS[draggedEntry.id].label
              : draggedEntry.kind === 'tool'
                ? (() => {
                    const entryTool = allToolsById.get(draggedEntry.toolId)?.tool;
                    return entryTool ? tTool(entryTool.id, entryTool.label) : draggedEntry.toolId;
                  })()
                : t('ws.touchKeys.divider')}
          </span>
          <span style={{ fontSize: 10, color: cssVar('text-muted') }}>
            {itemReorder.targetToolbarId ? t('ws.touchKeys.dropToMove') : t('ws.touchKeys.popOut')}
          </span>
        </div>
      ) : null}

      {/* Compact Floating Numpad Popover */}
      {numpadOpen && numpadPos ? (
        <div
          ref={numpadRef}
          role="dialog"
          aria-label={t('ws.touchKeys.floatingNumpadAria')}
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
            zIndex: 207,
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
            title={t('ws.touchKeys.numpadDragTitle')}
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
              {t('ws.touchKeys.numpad')}
            </span>
            <button
              type="button"
              aria-label={t('ws.touchKeys.closeNumpadAria')}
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
              {t('ws.touchKeys.clr')}
            </button>
            <button
              type="button"
              onClick={() => handleNumpadAction({ kind: 'tab' })}
              title={t('ws.touchKeys.tabTitle')}
              style={numpadFooterBtn(false)}
            >
              {t('ws.touchKeys.tab')}
            </button>
            <button
              type="button"
              onClick={() => handleNumpadAction({ kind: 'enter' })}
              style={numpadFooterBtn(true)}
            >
              <CornerDownLeft size={14} strokeWidth={2.4} />
              <span>{t('common.ok')}</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Shared Add Toolbar Buttons Picker */}
      {toolPickerOpen && pickerPos ? (
        <ToolbarAddPicker
          anchor={{
            left: pickerPos.left,
            top: pickerPos.top,
            right: pickerPos.left + 32,
            bottom: pickerPos.top,
          }}
          hasKey={(keyId: TouchKeyId) =>
            layout.items.some((item) => item.kind === 'key' && item.id === keyId)
          }
          hasTool={isToolPinned}
          onToggleKey={(keyId: TouchKeyId) => {
            const idx = layout.items.findIndex((item) => item.kind === 'key' && item.id === keyId);
            if (idx >= 0) {
              if (layout.items.length > 1) removeTouchKeyItem(idx);
            } else {
              useTouchKeysStore.getState().insertItem({ kind: 'key', id: keyId }, layout.items.length);
            }
          }}
          onToggleTool={(toolId) => togglePinTool(toolId)}
          onClose={() => setToolPickerOpen(false)}
        />
      ) : null}

      {/* Right-click / long-press toolbar options menu */}
      {contextMenu ? (
        <div
          ref={ctxRef}
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: Math.min(viewport.vw - 224, Math.max(8, contextMenu.x)),
            top: Math.min(viewport.vh - 240, Math.max(8, contextMenu.y)),
            minWidth: 210,
            zIndex: Z_MENU,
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
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 8px 6px',
              borderBottom: `1px solid ${cssVar('divider')}`,
              marginBottom: 2,
            }}
          >
            <span style={{ fontSize: 11, fontWeight: 600, color: cssVar('text-muted') }}>{t('ws.touchKeys.size')}</span>
            <input
              type="range"
              aria-label={t('ws.touchKeys.sizeAria')}
              min={MIN_TOOLBAR_BUTTON_SIZE}
              max={MAX_TOOLBAR_BUTTON_SIZE}
              step={1}
              value={buttonSize}
              onChange={(e) => setBarButtonSize(Number(e.target.value))}
              style={{ flex: 1, minWidth: 78, accentColor: cssVar('accent'), cursor: 'pointer' }}
            />
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: cssVar('text'),
                fontVariantNumeric: 'tabular-nums',
                minWidth: 28,
                textAlign: 'right',
              }}
            >
              {buttonSize}
            </span>
            {layout.buttonSize !== undefined ? (
              <button
                type="button"
                title={t('ws.touchKeys.followGlobalSize')}
                onClick={() => setBarButtonSize(null)}
                style={{
                  padding: '2px 5px',
                  borderRadius: 5,
                  border: `1px solid ${cssVar('border')}`,
                  background: cssVar('section-bg'),
                  color: cssVar('text-muted'),
                  fontSize: 10,
                  cursor: 'pointer',
                }}
              >
                {t('common.auto')}
              </button>
            ) : null}
          </div>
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
            <span>{customizing ? t('ws.touchKeys.finishCustomizing') : t('ws.touchKeys.customizeToolbars')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              updateLayout({
                ...layout,
                dock: isVertical ? 'bottom' : 'right',
                x: 0,
                y: 0,
                centered: true,
                orientation: isVertical ? 'horizontal' : 'vertical',
              });
            }}
            style={ctxItemStyle}
          >
            <RotateCw size={13} />
            <span>{isVertical ? t('ws.touchKeys.flipHorizontal') : t('ws.touchKeys.flipVertical')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              setTouchKeys('off');
            }}
            style={{ ...ctxItemStyle, color: '#ef4444' }}
          >
            <Trash2 size={13} />
            <span>{t('ws.touchKeys.removeToolbar')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              resetAllToolbars();
            }}
            style={ctxItemStyle}
          >
            <RotateCcw size={13} />
            <span>{t('ws.touchKeys.resetAllToolbars')}</span>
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
  isShift = false,
  isVertical,
  buttonSize,
}: {
  active: boolean;
  isEsc: boolean;
  isPalette: boolean;
  isEnter: boolean;
  isShift?: boolean;
  isVertical: boolean;
  buttonSize: number;
}): CSSProperties {
  const scale = buttonSize / 38;
  const side = Math.max(18, Math.round(34 * scale));
  const wide = Math.max(20, Math.round(38 * scale));
  const largeLen = Math.max(28, Math.round(54 * scale));
  const isLarge = isEnter || isShift;
  return {
    width: isLarge && !isVertical ? largeLen : wide,
    height: isLarge && isVertical ? largeLen : side,
    padding: 0,
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Math.max(5, Math.min(12, Math.round(7 * scale))),
    border: `1px solid ${
      active
        ? cssVar('accent-border-strong')
        : isEnter
          ? cssVar('accent-border-strong')
          : isShift || isPalette
            ? cssVar('accent-border')
            : isEsc
              ? cssVar('danger-border')
              : cssVar('border')
    }`,
    background: active
      ? cssVar('accent-soft')
      : isEnter
        ? `color-mix(in srgb, ${cssVar('accent')} 18%, ${cssVar('section-bg')})`
        : isShift || isPalette
          ? `color-mix(in srgb, ${cssVar('accent')} 10%, transparent)`
          : cssVar('section-bg'),
    color: active
      ? cssVar('accent')
      : isEnter
        ? cssVar('accent')
        : isEsc
          ? cssVar('danger')
          : isShift || isPalette
            ? cssVar('accent')
            : cssVar('text'),
    fontSize: Math.max(9, Math.min(22, Math.round(12 * scale))),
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
