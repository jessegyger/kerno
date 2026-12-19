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
  | 'sketch-offset-2'
  | 'sketch-fillet-radius'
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

export function autoFocusSelect(field: SelectableField | null | undefined): void {
  if (!field || !shouldAutoFocusInput()) return;
  field.focus();
  field.select();
  // A controlled number field re-renders with the drag value after this call, which
  // can collapse the selection to the caret. Re-assert it after that render so a
  // drag-release followed by typing replaces the value instead of appending to it.
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      field.focus();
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
  target.select();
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
    | 'sketch-offset-2'
    | 'sketch-fillet-radius'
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
