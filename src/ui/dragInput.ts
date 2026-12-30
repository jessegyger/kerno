/**
 * Dragging an arrow focuses and selects the input that arrow changes,
 * so the next key replaces the value.
 */
import { formatUserLength } from '../core/expressions/units';
import { useExtrudeStore } from '../solid/session';
import { useFilletStore } from '../solid/filletSession';
import { useHoleStore } from '../solid/holeSession';
import { useShellStore } from '../solid/shellSession';
import { useDraftStore } from '../solid/draftSession';
import { useSphereStore } from '../solid/sphereSession';
import { useChamferStore } from '../solid/chamferSession';
import { useSectionAnalysisStore } from '../solid/sectionAnalysisSession';
import { useRevolveStore } from '../solid/revolveSession';
import { useLoftStore } from '../solid/loftSession';
import { useConstructionPlaneStore } from '../construction/constructionPlaneSession';

export type MoveDragInputId =
  | 'move-active'
  | 'move-tx'
  | 'move-ty'
  | 'move-tz'
  | 'move-rx'
  | 'move-ry'
  | 'move-rz';

export type DragInputId =
  | 'fillet-radius'
  | 'fillet-radius-end'
  | 'shell-thickness'
  | 'scale-factor'
  | 'scale-distance'
  | 'scale-sx'
  | 'scale-sy'
  | 'scale-sz'
  | 'draft-angle'
  | 'draft-angle2'
  | 'sphere-diameter'
  | 'cylinder-diameter'
  | 'cylinder-height'
  | 'torus-diameter'
  | 'torus-thickness'
  | 'box-length'
  | 'box-width'
  | 'box-height'
  | 'coil-diameter'
  | 'coil-height'
  | 'coil-section'
  | 'coil-angle'
  | 'pipe-section'
  | 'pipe-length'
  | 'thread-length'
  | 'thread-offset'
  | 'solid-text-depth'
  | 'sweep-distance'
  | 'hole-depth'
  | 'hole-diameter'
  | 'chamfer-d1'
  | 'chamfer-d2'
  | 'extrude-distance'
  | 'extrude-distance-2'
  | 'revolve-angle-1'
  | 'revolve-angle-2'
  | 'loft-twist'
  | 'sketch-offset'
  | `plugin-${string}`
  | 'sketch-offset-2'
  | 'sketch-fillet-radius'
  | 'sketch-fillet-d2'
  | 'sketch-chamfer-d1'
  | 'sketch-chamfer-d2'
  | 'sketch-pattern-d1'
  | 'sketch-pattern-d2'
  | 'sketch-pattern-circ-angle'
  | 'sketch-pattern-path-distance'
  | 'solid-pattern-rect-d1'
  | 'solid-pattern-rect-d2'
  | 'solid-pattern-circ-angle'
  | 'solid-pattern-path-distance'
  | 'section-offset'
  | 'construction-offset-distance'
  | 'construction-angle-deg'
  | 'construction-path-distance'
  | 'construction-tangent-angle'
  | 'asset-width'
  | 'asset-height'
  | 'asset-scale'
  | 'asset-x'
  | 'asset-y'
  | 'asset-angle'
  | MoveDragInputId;

export interface SelectableField {
  focus: () => void;
  select: () => void;
}

/**
 * Skip programmatic auto-focus only on devices with no hover (phones and tablets
 * without a mouse/trackpad), so the on-screen keyboard does not slide up. A
 * touchscreen laptop with a trackpad still reports hover and keeps instant focus.
 */
export function shouldAutoFocusInput(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return !window.matchMedia('(hover: none)').matches;
}

export type TouchInputVisualState = 'select' | 'editing';
type ArmedTouchInputListener = (input: HTMLInputElement | null, state: TouchInputVisualState) => void;

let armedTouchInput: HTMLInputElement | null = null;
const armedTouchInputListeners = new Set<ArmedTouchInputListener>();
let armedInputStyleInjected = false;
let armedMeasureCtx: CanvasRenderingContext2D | null | undefined;
let armedSyncRaf = 0;

function measureArmedTextWidth(field: HTMLInputElement): number {
  const text = field.value;
  if (!text) return 0;
  if (armedMeasureCtx === undefined && typeof document !== 'undefined') {
    try {
      armedMeasureCtx = document.createElement('canvas').getContext('2d');
    } catch {
      armedMeasureCtx = null;
    }
  }
  const cs =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(field)
      : null;
  if (armedMeasureCtx && cs) {
    const font =
      cs.font ||
      `${cs.fontWeight || '500'} ${cs.fontSize || '12px'} ${cs.fontFamily || 'sans-serif'}`;
    armedMeasureCtx.font = font;
    const w = armedMeasureCtx.measureText(text).width;
    if (Number.isFinite(w) && w > 0) return Math.ceil(w);
  }
  return Math.ceil(text.length * 7.2);
}

function syncArmedInputHighlight(field: HTMLInputElement): void {
  const cs =
    typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(field)
      : null;
  const padRight = cs ? parseFloat(cs.paddingRight) || 0 : 4;
  const padLeft = cs ? parseFloat(cs.paddingLeft) || 0 : 6;
  const textAlign = cs?.textAlign || 'right';
  const textW = measureArmedTextWidth(field);
  const innerW = Math.max(0, field.clientWidth - padLeft - padRight);
  const hlW = textW > 0 ? Math.min(textW + 4, innerW > 0 ? innerW + 2 : textW + 4) : 0;

  let selectPos: string;
  let caretPos: string;
  if (textAlign === 'center') {
    selectPos = 'center center';
    caretPos = `calc(50% + ${Math.round(textW / 2) + 1}px) center`;
  } else if (textAlign === 'left' || textAlign === 'start') {
    selectPos = `left ${Math.max(0, padLeft - 2)}px center`;
    caretPos = `left ${Math.round(padLeft + textW + 1)}px center`;
  } else {
    selectPos = `right ${Math.max(0, padRight - 2)}px center`;
    caretPos = `right ${Math.max(1, padRight - 1)}px center`;
  }

  field.style.setProperty('--gcad-armed-w', `${hlW}px`);
  field.style.setProperty('--gcad-armed-pos', selectPos);
  field.style.setProperty('--gcad-armed-caret-pos', caretPos);
}

function clearArmedInputProps(field: HTMLInputElement): void {
  field.removeAttribute('data-gcad-armed');
  field.style.removeProperty('--gcad-armed-w');
  field.style.removeProperty('--gcad-armed-pos');
  field.style.removeProperty('--gcad-armed-caret-pos');
}

function ensureArmedInputStyle(): void {
  if (armedInputStyleInjected || typeof document === 'undefined') return;
  armedInputStyleInjected = true;
  if (document.querySelector('style[data-gcad-armed-input-style]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-gcad-armed-input-style', '1');
  style.textContent = `
    label:has(input[data-gcad-armed]) {
      border-color: var(--gcad-accent) !important;
      box-shadow: 0 0 0 1px var(--gcad-accent);
    }
    input[data-gcad-armed="select"]:not(:focus) {
      background-image: linear-gradient(
        color-mix(in srgb, var(--gcad-accent) 34%, transparent),
        color-mix(in srgb, var(--gcad-accent) 34%, transparent)
      ) !important;
      background-repeat: no-repeat !important;
      background-size: var(--gcad-armed-w, 0px) 1.35em !important;
      background-position: var(--gcad-armed-pos, right 2px center) !important;
    }
    input[data-gcad-armed="editing"]:not(:focus) {
      background-image: linear-gradient(var(--gcad-accent), var(--gcad-accent)) !important;
      background-repeat: no-repeat !important;
      background-size: 1.5px 1.25em !important;
      background-position: var(--gcad-armed-caret-pos, right 3px center) !important;
    }
  `;
  document.head?.appendChild(style);
}

export function getArmedTouchInput(): HTMLInputElement | null {
  if (armedTouchInput && typeof document !== 'undefined' && !document.contains(armedTouchInput)) {
    armedTouchInput = null;
  }
  return armedTouchInput;
}

export function clearArmedTouchInput(): void {
  if (armedSyncRaf && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(armedSyncRaf);
    armedSyncRaf = 0;
  }
  if (armedTouchInput) {
    clearArmedInputProps(armedTouchInput);
    armedTouchInput = null;
  }
  for (const listener of armedTouchInputListeners) listener(null, 'select');
}

/**
 * Highlights and arms a numeric input on touch/tablet devices without calling
 * `.focus()` (which would pop up the OS virtual keyboard), and notifies the
 * floating keypad so the next digit tap replaces the existing value.
 */
export function armTouchInput(
  field: SelectableField | null | undefined,
  state: TouchInputVisualState = 'select',
): void {
  if (typeof HTMLInputElement === 'undefined' || !(field instanceof HTMLInputElement)) return;
  ensureArmedInputStyle();
  if (armedTouchInput && armedTouchInput !== field) {
    clearArmedInputProps(armedTouchInput);
  }
  armedTouchInput = field;
  field.setAttribute('data-gcad-armed', state);
  syncArmedInputHighlight(field);
  if (typeof requestAnimationFrame === 'function') {
    if (armedSyncRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(armedSyncRaf);
    }
    armedSyncRaf = requestAnimationFrame(() => {
      armedSyncRaf = 0;
      if (armedTouchInput === field && document.contains(field)) {
        syncArmedInputHighlight(field);
      }
    });
  }
  for (const listener of armedTouchInputListeners) listener(field, state);
}

export function subscribeArmedTouchInput(listener: ArmedTouchInputListener): () => void {
  armedTouchInputListeners.add(listener);
  return () => armedTouchInputListeners.delete(listener);
}

let pendingAutoFocusRaf = 0;

export function autoFocusSelect(field: SelectableField | null | undefined): void {
  if (!field) return;
  if (!shouldAutoFocusInput()) {
    armTouchInput(field, 'select');
    return;
  }
  const alreadyFocused =
    typeof document !== 'undefined' && (document.activeElement as unknown) === field;
  if (!alreadyFocused) {
    field.focus();
  }
  field.select();
  // A controlled number field re-renders with the drag value after this call, which
  // can collapse the selection to the caret. Re-assert it after that render so a
  // drag-release followed by typing replaces the value instead of appending to it.
  if (typeof requestAnimationFrame === 'function') {
    if (pendingAutoFocusRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingAutoFocusRaf);
    }
    pendingAutoFocusRaf = requestAnimationFrame(() => {
      pendingAutoFocusRaf = 0;
      if (typeof document === 'undefined' || (document.activeElement as unknown) !== field) {
        field.focus();
      }
      field.select();
    });
  }
}

const pendingMouseSelect = new WeakSet<HTMLInputElement>();

/**
 * Selects all text when an unfocused input is clicked or focused so typing replaces
 * the existing number instead of appending to it, while letting subsequent clicks
 * inside an already-focused field position the caret normally.
 */
export function handleSelectAllMouseDown(target: HTMLInputElement): void {
  if (typeof document !== 'undefined' && document.activeElement !== target) {
    pendingMouseSelect.add(target);
  } else {
    pendingMouseSelect.delete(target);
  }
}

export function handleSelectAllFocus(target: HTMLInputElement): void {
  const initialValue = target.value;
  target.select();
  // On mobile/tablet touch & stylus taps, Chrome can collapse the selection to a caret
  // right after focus fires; re-select on the next frame if nothing was typed yet.
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (
        typeof document !== 'undefined' &&
        document.activeElement === target &&
        target.value === initialValue &&
        target.selectionStart === target.selectionEnd &&
        target.value.length > 0
      ) {
        target.select();
      }
    });
  }
}

export function handleSelectAllMouseUp(
  target: HTMLInputElement,
  preventDefault: () => void,
): void {
  if (!pendingMouseSelect.has(target)) return;
  pendingMouseSelect.delete(target);
  preventDefault();
}

const listeners = new Map<DragInputId, Set<() => void>>();

export function requestDragFocus(id: DragInputId) {
  for (const listener of listeners.get(id) ?? []) listener();
}

export function bindDraggedInput(id: DragInputId, field: () => SelectableField | null): () => void {
  const listener = () => {
    autoFocusSelect(field());
  };
  let set = listeners.get(id);
  if (!set) {
    set = new Set();
    listeners.set(id, set);
  }
  set.add(listener);
  return () => set!.delete(listener);
}

/**
 * A click on an existing fillet's round sets the fillet being dragged to that radius.
 * The field stays focused so the next key replaces the value.
 */
export function snapFilletRadius(radiusMm: number) {
  if (!(radiusMm > 0) || !useFilletStore.getState().active) return;
  useFilletStore.getState().armRadius();
  requestDragFocus('fillet-radius');
  useFilletStore.getState().setRadius(formatUserLength(radiusMm), 'snap');
}

/** Pointer down on a fillet, extrude, offset, sketch fillet/chamfer, pattern, or move arrow. The id is the input that arrow changes. */
export function grabDragArrow(
  tool:
    | 'fillet'
    | 'fillet-end'
    | 'shell-thickness'
    | 'scale-factor'
    | 'scale-distance'
    | 'scale-sx'
    | 'scale-sy'
    | 'scale-sz'
    | 'draft-angle'
    | 'draft-angle2'
    | 'sphere-diameter'
  | 'cylinder-diameter'
  | 'cylinder-height'
  | 'torus-diameter'
  | 'torus-thickness'
  | 'box-length'
  | 'box-width'
  | 'box-height'
  | 'coil-diameter'
  | 'coil-height'
  | 'coil-section'
  | 'coil-angle'
  | 'pipe-section'
  | 'pipe-length'
  | 'thread-length'
  | 'thread-offset'
  | 'solid-text-depth'
  | 'sweep-distance'
    | 'hole-depth'
    | 'hole-diameter'
    | 'chamfer-d1'
    | 'chamfer-d2'
    | 'extrude'
    | 'extrude-2'
    | 'revolve-angle-1'
    | 'revolve-angle-2'
    | 'loft-twist'
    | 'sketch-offset'
  | `plugin-${string}`
    | 'sketch-offset-2'
    | 'sketch-fillet-radius'
    | 'sketch-fillet-d2'
    | 'sketch-chamfer-d1'
    | 'sketch-chamfer-d2'
    | 'sketch-pattern-d1'
    | 'sketch-pattern-d2'
    | 'sketch-pattern-circ-angle'
    | 'sketch-pattern-path-distance'
    | 'solid-pattern-rect-d1'
    | 'solid-pattern-rect-d2'
    | 'solid-pattern-circ-angle'
    | 'solid-pattern-path-distance'
    | 'section-offset'
    | 'construction-offset-distance'
    | 'construction-angle-deg'
    | 'construction-path-distance'
    | 'construction-tangent-angle'
    | MoveDragInputId,
) {
  if (tool === 'construction-offset-distance') {
    useConstructionPlaneStore.getState().armOffsetDistance();
    requestDragFocus('construction-offset-distance');
    return;
  }
  if (tool === 'construction-angle-deg') {
    useConstructionPlaneStore.getState().armAngleValue();
    requestDragFocus('construction-angle-deg');
    return;
  }
  if (tool === 'construction-path-distance') {
    useConstructionPlaneStore.getState().armPathDistance();
    requestDragFocus('construction-path-distance');
    return;
  }
  if (tool === 'construction-tangent-angle') {
    useConstructionPlaneStore.getState().armTangentAngle();
    requestDragFocus('construction-tangent-angle');
    return;
  }
  if (tool === 'section-offset') {
    useSectionAnalysisStore.getState().armOffset();
    requestDragFocus('section-offset');
    return;
  }
  if (tool === 'fillet') {
    useFilletStore.getState().armRadius();
    requestDragFocus('fillet-radius');
    return;
  }
  if (tool === 'fillet-end') {
    useFilletStore.getState().armRadiusEnd();
    requestDragFocus('fillet-radius-end');
    return;
  }
  if (tool === 'shell-thickness') {
    useShellStore.getState().armThickness();
    requestDragFocus('shell-thickness');
    return;
  }
  if (tool === 'draft-angle') {
    useDraftStore.getState().armAngle();
    requestDragFocus('draft-angle');
    return;
  }
  if (tool === 'draft-angle2') {
    useDraftStore.getState().armAngle2();
    requestDragFocus('draft-angle2');
    return;
  }
  if (tool === 'sphere-diameter') {
    useSphereStore.getState().armDiameter();
    requestDragFocus('sphere-diameter');
    return;
  }
  if (
    tool === 'cylinder-diameter' ||
    tool === 'cylinder-height' ||
    tool === 'torus-diameter' ||
    tool === 'torus-thickness' ||
    tool === 'box-length' ||
    tool === 'box-width' ||
    tool === 'box-height' ||
    tool === 'coil-diameter' ||
    tool === 'coil-height' ||
    tool === 'coil-section' ||
    tool === 'coil-angle' ||
    tool === 'pipe-section' ||
    tool === 'pipe-length' ||
    tool === 'sweep-distance'
  ) {
    requestDragFocus(tool);
    return;
  }
  if (tool === 'hole-depth') {
    useHoleStore.getState().armDepth();
    requestDragFocus('hole-depth');
    return;
  }
  if (tool === 'hole-diameter') {
    useHoleStore.getState().armDiameter();
    requestDragFocus('hole-diameter');
    return;
  }
  if (tool === 'chamfer-d1' || tool === 'chamfer-d2') {
    useChamferStore.getState().armDistances();
    requestDragFocus(tool);
    return;
  }
  if (tool === 'extrude' || tool === 'extrude-2') {
    useExtrudeStore.getState().armDistance();
    requestDragFocus(tool === 'extrude-2' ? 'extrude-distance-2' : 'extrude-distance');
    return;
  }
  if (tool === 'revolve-angle-1') {
    useRevolveStore.getState().armAngle();
    requestDragFocus('revolve-angle-1');
    return;
  }
  if (tool === 'revolve-angle-2') {
    useRevolveStore.getState().armAngle2();
    requestDragFocus('revolve-angle-2');
    return;
  }
  if (tool === 'loft-twist') {
    const idx = useLoftStore.getState().activeSectionIndex;
    if (idx !== null) useLoftStore.getState().armTwist(idx);
    requestDragFocus('loft-twist');
    return;
  }
  requestDragFocus(tool);
}
