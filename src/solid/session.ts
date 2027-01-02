import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { mintId } from '../core/document/edit';
import { DocumentModel, FeatureNode } from '../core/document/types';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { angleDeg, asExprString, type ExpressionInput, lengthMm, parameterContext, toExpression, toLengthExpression, userLengthMm } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { documentLoops, documentLoopsForEdit, interiorPoint, loopLineKey, pointInRegion } from '../sketch/loops';
import { useSketchStore } from '../sketch/store';
import { featureIdOf, PickedFace, pickedFacesOf, regionKeysOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { ExtrudeProfile, inferredProfileTargetBodyId, lastSolidBodyId } from './extrude';
import { FACE_PULL_PREVIEW_ID } from './filletPreview';
import { inferExtrudeOperation } from './infer';
import { ExtrudeOperation, ExtrudeSpan } from './span';
import { canSketchEdgeMove, ExtrudeFaceBinding, findFaceBinding, solveSketchForFaceDrag } from './sketchFaceLink';

export type FacePullMode = 'push-pull' | 'extrude' | 'slide';
export type FaceOffsetType = 'auto' | 'constrained' | 'new-offset';

/**
 * True when exactly two planar faces on the same body are opposing outer/inner walls
 * of a thin shell or rib (`wallThickness < 45%` of the body's span along their normal),
 * so Push/Pull can default to `Move Wall` (`faceMode: 'slide'`) instead of thickening
 * both sides in opposite directions.
 */
export function isOpposingThinWallPair(
  faces: readonly PickedFace[],
  solids: readonly {
    bodyId: string;
    faces: readonly { positions: Float32Array }[];
  }[],
): boolean {
  if (faces.length !== 2) return false;
  const f0 = faces[0]!;
  const f1 = faces[1]!;
  if (f0.bodyId !== f1.bodyId) return false;
  const [n0x, n0y, n0z] = f0.normal;
  const [n1x, n1y, n1z] = f1.normal;
  if (n0x * n1x + n0y * n1y + n0z * n1z > -0.98) return false;
  const wallThickness =
    (f0.origin[0] - f1.origin[0]) * n0x +
    (f0.origin[1] - f1.origin[1]) * n0y +
    (f0.origin[2] - f1.origin[2]) * n0z;
  if (wallThickness <= 0.05) return false;
  const solid = solids.find((s) => s.bodyId === f0.bodyId);
  if (!solid) return false;
  let minAlong = Infinity;
  let maxAlong = -Infinity;
  for (const sf of solid.faces) {
    const pos = sf.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const a = pos[i]! * n0x + pos[i + 1]! * n0y + pos[i + 2]! * n0z;
      if (a < minAlong) minAlong = a;
      if (a > maxAlong) maxAlong = a;
    }
  }
  const span = maxAlong - minAlong;
  return Number.isFinite(span) && wallThickness < span * 0.45;
}

/**
 * Resolve which face binding is actively driving the current face pull:
 * - `extrude` mode never drives an earlier sketch (always extrudes straight off the face).
 * - `new-offset` always creates a tip-level Kernos B-Rep Offset Face.
 * - `constrained` strictly drives the originating sketch curve or cap depth (updating dimensions if present).
 * - `auto` drives the originating sketch/cap only when that feature is still at the tip of the body's
 *   timeline and (for sketch curves) free to move without violating locked dimensions or constraints;
 *   otherwise it automatically breaks away (`null`) to a tip-level Offset Face.
 */
export function effectiveFaceBinding(state: {
  pullMode: FacePullMode;
  offsetType: FaceOffsetType;
  faceBinding: ExtrudeFaceBinding | null;
  sketchFreeToMove: boolean;
  bindingAtTip?: boolean;
}): ExtrudeFaceBinding | null {
  if (state.pullMode === 'extrude' || state.pullMode === 'slide') return null;
  if (state.offsetType === 'new-offset') return null;
  const binding = state.faceBinding;
  if (!binding) return null;
  if (state.offsetType === 'constrained') return binding;
  if (state.bindingAtTip === false) return null;
  if (binding.kind === 'sketch-curve') {
    return state.sketchFreeToMove ? binding : null;
  }
  return binding;
}

function isBindingAtBodyTip(doc: DocumentModel, binding: ExtrudeFaceBinding, bodyId: string): boolean {
  const limit =
    doc.rollbackIndex !== null && doc.rollbackIndex !== undefined
      ? Math.min(doc.rollbackIndex, doc.features.length)
      : doc.features.length;
  const idx = doc.features.findIndex((f) => f.id === binding.featureId);
  if (idx < 0 || idx >= limit) return false;
  for (let i = idx + 1; i < limit; i += 1) {
    const later = doc.features[i];
    if (!later || later.suppressed) continue;
    if (!featureTouchesBody(later, bodyId)) continue;
    // Allow same-sketch through/pocket cuts (e.g. a hole drawn in the same sketch as the base block)
    // to stay coupled to the tip sketch; any other downstream feature (chamfer, fillet, draft, later
    // extrude/cut/combine, etc.) means Auto should create a tip-level New Offset instead of jumping back.
    if (
      binding.kind === 'sketch-curve' &&
      later.type === 'solid.extrude' &&
      later.params?.operation === 'cut'
    ) {
      const profs = (later.params?.profiles as ExtrudeProfile[] | undefined) ?? [];
      if (profs.length > 0 && profs.every((p) => p.sketch === binding.sketchId)) {
        continue;
      }
    }
    return false;
  }
  return true;
}

function resolveFaceBindingState(
  doc: DocumentModel,
  faces: PickedFace[],
): { faceBinding: ExtrudeFaceBinding | null; sketchFreeToMove: boolean; bindingAtTip: boolean } {
  if (faces.length !== 1) return { faceBinding: null, sketchFreeToMove: false, bindingAtTip: false };
  const faceBinding = findFaceBinding(doc, faces[0]);
  if (!faceBinding) {
    return { faceBinding: null, sketchFreeToMove: false, bindingAtTip: false };
  }
  const bindingAtTip = isBindingAtBodyTip(doc, faceBinding, faces[0].bodyId);
  if (faceBinding.kind !== 'sketch-curve') {
    return { faceBinding, sketchFreeToMove: false, bindingAtTip };
  }
  const sketchFreeToMove = canSketchEdgeMove(faceBinding, parameterContext(doc));
  return { faceBinding, sketchFreeToMove, bindingAtTip };
}
import { findOwningFilletFeature, useFilletStore } from './filletSession';
import { computeDocumentRecipeHash } from '../session/meshCache';
import '../core/commands/coreCommands';
import './extrude';

interface ExtrudeSession {
  active: boolean;
  /** Set while Edit Feature has rolled the playhead back to this extrude. */
  editingId: string | null;
  /** Hidden sketches this edit still has to draw, so the arrow has a profile. */
  editSketchIds: string[];
  distance: string;
  distance2: string;
  taper: string;
  taper2: string;
  span: ExtrudeSpan;
  operation: ExtrudeOperation;
  /** True after a Join / Cut / New click. Dragging no longer changes the mode. */
  operationLocked: boolean;
  /** Empty distance, flipped so the arrow points opposite the outward normal. */
  reversed: boolean;
  /** The distance field has a typed number. Dragging does not replace it. */
  distanceTyped: boolean;
  /** Face push-pull. Null while a sketch loop is the target. The first of `faces`. */
  face: PickedFace | null;
  /** Every face this pull moves. One drag distance applies to each, along its own normal. */
  faces: PickedFace[];
  /** Optional "To Object" snap target face (Fusion-style): keeps profile extrudes flush with this face. */
  toFace: PickedFace | null;
  /** 2 after Two Sides is clicked, so that distance field takes focus. */
  pendingFocus: 1 | 2 | null;
  /** Association between picked solid face and underlying sketch curve or cap depth */
  faceBinding: ExtrudeFaceBinding | null;
  /** Whether a picked solid face is in Push/Pull (Offset) or straight Extrude mode. */
  pullMode: FacePullMode;
  /** Push/Pull offset strategy: Auto (sketch if free, else tip offset), Constrained (strict sketch), or New Offset (tip B-Rep). */
  offsetType: FaceOffsetType;
  /** True when the bound sketch curve can move freely without violating locked dimensions/constraints. */
  sketchFreeToMove: boolean;
  /** True when the bound originating feature has no downstream features modifying this body. */
  bindingAtTip: boolean;
  /** When `open()` on a cap face jumped into `edit(Extrude1)`, remember that face so the user can 1-click switch to a new Push/Pull or Extrude on it. */
  editOriginFace: PickedFace | null;
  /** True while editing a tip extrude/push-pull before any parameter changes; holds the already-rendered solid on screen with zero flash or re-solve. */
  editHeldUnchanged: boolean;
  /** Persist this profile extrude in fast Mesh mode (manifold-3d) instead of SMLib B-Rep. */
  meshMode: boolean;
  /** Snap 3D arrow drags along Print Up to exact multiples of the assigned printer's layer height. */
  layerSnap: boolean;
  error: string | null;
  open: (initialPullMode?: FacePullMode) => void;
  close: () => void;
  /** Exit cap-face Edit Extrude and start a fresh Push/Pull (New Offset) or Extrude on the same face. */
  branchFromEdit: (mode: FacePullMode) => void;
  /** A new arrow grab. The live distance replaces a number that was typed. */
  armDistance: () => void;
  setDistance: (value: string, source?: 'drag' | 'type' | 'snap', snapTarget?: PickedFace | null) => void;
  setDistance2: (value: string) => void;
  setTaper: (value: string) => void;
  setTaper2: (value: string) => void;
  setSpan: (span: ExtrudeSpan) => void;
  setOperation: (operation: ExtrudeOperation) => void;
  setPullMode: (mode: FacePullMode) => void;
  setOffsetType: (offsetType: FaceOffsetType) => void;
  setMeshMode: (on: boolean) => void;
  setLayerSnap: (on: boolean) => void;
  nudgeOperation: (signed: number, cutsMaterial?: boolean) => void;
  setFace: (face: PickedFace | null) => void;
  /** Reposition the 3D arrow handle on a selected face without clearing distance or ref. */
  repositionFaceOrigin: (origin: [number, number, number], targetFace?: PickedFace) => void;
  /** Shift-click adds a face, or takes it away when it is already in the pull. */
  toggleFace: (face: PickedFace) => void;
  flip: () => void;
  /** Roll back to this extrude and show its arrow again. */
  edit: (feature: FeatureNode) => void;
  commit: () => void;
}

export const useExtrudeStore = create<ExtrudeSession>((set, get) => ({
  active: false,
  editingId: null,
  editSketchIds: [],
  distance: '',
  distance2: '',
  taper: '0',
  taper2: '0',
  span: 'one',
  operation: 'new',
  operationLocked: false,
  reversed: false,
  distanceTyped: false,
  face: null,
  faces: [],
  toFace: null,
  pendingFocus: null,
  faceBinding: null,
  pullMode: 'push-pull',
  offsetType: 'auto',
  sketchFreeToMove: false,
  bindingAtTip: false,
  editOriginFace: null,
  editHeldUnchanged: false,
  meshMode: false,
  layerSnap: false,
  error: null,

  open: (initialPullMode = 'push-pull') => {
    if (get().editingId) get().close();
    else if (get().active) {
      if (get().pullMode !== initialPullMode) get().setPullMode(initialPullMode);
      return;
    }
    const doc = useDocumentStore.getState().document;
    const loops = documentLoops(doc);
    const session = useSketchStore.getState();
    let selected = regionKeysOf(useSelectionStore.getState().items).filter((key) => loops.some((loop) => loop.key === key));
    const sketchLoops =
      session.mode === 'sketch' && session.sketchId ? loops.filter((loop) => loop.sketchId === session.sketchId) : [];
    if (selected.length === 0 && sketchLoops.length === 1) {
      useSelectionStore.getState().clickRegion(sketchLoops[0].key, false);
      selected = [sketchLoops[0].key];
    }
    const picked = pickedFacesOf(useSelectionStore.getState().items);
    if (selected.length === 0 && sketchLoops.length === 0 && picked.length > 0) {
      const owningFillet = findOwningFilletFeature(picked[0].faceName, doc, undefined, picked[0].bodyId);
      if (
        owningFillet &&
        picked.every((pf) => findOwningFilletFeature(pf.faceName, doc, undefined, pf.bodyId)?.id === owningFillet.id)
      ) {
        useFilletStore.getState().edit(owningFillet);
        return;
      }
    }
    activateTool('extrude', 'Solid');
    let faces = selected.length === 0 && sketchLoops.length === 0 ? picked.map(copyFace) : [];
    if (initialPullMode === 'extrude' && selected.length === 0 && faces.length === 0 && sketchLoops.length === 0 && loops.length === 1) {
      useSelectionStore.getState().clickRegion(loops[0].key, false);
      selected = [loops[0].key];
      faces = [];
    }
    const face = faces[0] ?? null;
    if (initialPullMode === 'push-pull' && selected.length === 0 && sketchLoops.length === 0 && faces.length === 1 && face) {
      const existingExtrude = findEditableExtrudeForFace(doc, face);
      if (existingExtrude) {
        get().edit(existingExtrude);
        set({ editOriginFace: copyFace(face) });
        return;
      }
    }
    const { faceBinding, sketchFreeToMove, bindingAtTip } = resolveFaceBindingState(doc, faces);
    const autoSlide =
      initialPullMode === 'push-pull' &&
      isOpposingThinWallPair(faces, useKernelStore.getState().solids);
    set({
      active: true,
      editingId: null,
      editSketchIds: [],
      distance: '',
      distance2: '',
      taper: '0',
      taper2: '0',
      span: 'one',
      operation: lastSolidBodyId(doc) ? 'join' : 'new',
      operationLocked: false,
      reversed: false,
      distanceTyped: false,
      face,
      faces,
      meshMode: false,
      toFace: null,
      pendingFocus: null,
      faceBinding,
      pullMode: autoSlide ? 'slide' : initialPullMode,
      offsetType: 'auto',
      sketchFreeToMove,
      bindingAtTip,
      editOriginFace: null,
      editHeldUnchanged: false,
      error: null,
    });
  },

  branchFromEdit: (mode) => {
    const originFace = get().editOriginFace;
    if (!originFace) return;
    get().close();
    const doc = useDocumentStore.getState().document;
    const face = copyFace(originFace);
    useSelectionStore.getState().clearRegions();
    useSelectionStore.getState().setFace(face);
    activateTool('extrude', 'Solid');
    const { faceBinding, sketchFreeToMove, bindingAtTip } = resolveFaceBindingState(doc, [face]);
    set({
      active: true,
      editingId: null,
      editSketchIds: [],
      distance: '',
      distance2: '',
      taper: '0',
      taper2: '0',
      span: 'one',
      operation: lastSolidBodyId(doc) ? 'join' : 'new',
      operationLocked: false,
      reversed: false,
      distanceTyped: false,
      face,
      faces: [face],
      toFace: null,
      pendingFocus: null,
      faceBinding,
      pullMode: mode,
      offsetType: mode === 'push-pull' ? 'new-offset' : 'auto',
      sketchFreeToMove,
      bindingAtTip,
      editOriginFace: null,
      editHeldUnchanged: false,
      error: null,
    });
  },

  close: () => {
    const editing = get().editingId;
    const face = get().face;
    const wasHeld = get().editHeldUnchanged;
    deactivateTool('extrude');
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({
      active: false,
      meshMode: false,
      error: null,
      editingId: null,
      editSketchIds: [],
      face: null,
      faces: [],
      toFace: null,
      pendingFocus: null,
      faceBinding: null,
      pullMode: 'push-pull',
      offsetType: 'auto',
      sketchFreeToMove: false,
      bindingAtTip: false,
      editOriginFace: null,
      editHeldUnchanged: false,
    });
    if (editing) resumeFeatureTip();
    const ks = useKernelStore.getState();
    if ((face || wasHeld || ks.previewEditHeld) && !ks.previewCommitHeld) ks.clearPreview();
  },

  edit: (feature) => {
    activateTool('extrude', 'Solid');
    const profiles = storedProfiles(feature);
    set({ active: false, editingId: feature.id, editSketchIds: [], editHeldUnchanged: false });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (held && !atTip && profiles.length > 0) {
      // Mid-timeline sketch-profile extrude uses a procedural preview on top of the rolled-back solid:
      // hold only until rollback finishes so the procedural mesh takes over in the same frame.
      useKernelStore.getState().holdPreview();
    }
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      set({ active: false, editingId: null, editSketchIds: [], editHeldUnchanged: false, error: null });
      resumeFeatureTip();
      return;
    }
    const doc = useDocumentStore.getState().document;
    const sketchIds = [...new Set(profiles.flatMap((profile) => (profile.sketches?.length ? profile.sketches : [profile.sketch])))];
    const loops = sketchIds.length > 0 ? documentLoopsForEdit(doc, sketchIds) : documentLoops(doc, true);
    const keys: string[] = [];
    for (const profile of profiles) {
      const want = loopLineKey(profile.lines);
      const matches = loops.filter(
        (loop) => (loop.sketchId === profile.sketch || loop.sketchIds.includes(profile.sketch)) && loopLineKey(loop.lineIds) === want,
      );
      const inside = profile.at ? matches.filter((loop) => pointInRegion(profile.at!, loop)) : [];
      const match =
        inside.length > 0
          ? inside.reduce((best, item) => (Math.abs(polygonArea(item.uv)) < Math.abs(polygonArea(best.uv)) ? item : best))
          : matches[0];
      if (match && !keys.includes(match.key)) keys.push(match.key);
    }
    useSelectionStore.getState().setRegions(keys);
    const rawDistance = asExprString((feature.params.distance as ExpressionInput | undefined) ?? '');
    const distance = /^\s*-?\d+(?:\.\d+)?\s*mm\s*$/i.test(rawDistance)
      ? rawDistance.replace(/\s*mm\s*$/i, '').trim()
      : rawDistance;
    const span = asSpan(feature.params.span);
    const op = asOperation(feature.params.operation);
    let parsedDist = 0;
    try {
      parsedDist = distance.trim() ? lengthMm(distance, parameterContext(doc)) : 0;
    } catch {
      parsedDist = 0;
    }
    const pulled = profiles.length === 0 ? facesFromFeature(feature) : [];
    const storedToFaceRaw = feature.params.toFace as { body?: string; face?: string } | undefined;
    const storedToFaceRef =
      feature.refs.toFace && !Array.isArray(feature.refs.toFace) && feature.refs.toFace.kind === 'topo'
        ? feature.refs.toFace
        : undefined;
    const restoredToFace: PickedFace | null =
      span === 'one' && storedToFaceRaw?.body && storedToFaceRef
        ? (() => {
            const pose = facePose(storedToFaceRaw.body, storedToFaceRaw.face ?? '', [0, 0, 0], storedToFaceRef.signature);
            return {
              bodyId: storedToFaceRaw.body,
              faceName: storedToFaceRaw.face ?? '',
              origin: pose.origin,
              normal: pose.normal,
              ref: storedToFaceRef,
            };
          })()
        : null;
    set({
      active: true,
      editingId: feature.id,
      editSketchIds: sketchIds,
      distance,
      distance2: span === 'two' ? asExprString((feature.params.distance2 as ExpressionInput | undefined) ?? '0') : '',
      taper: feature.params.taper !== undefined ? asExprString(feature.params.taper as ExpressionInput) : '0',
      taper2:
        span === 'two' && feature.params.taper2 !== undefined
          ? asExprString(feature.params.taper2 as ExpressionInput)
          : '0',
      span,
      operation: op,
      // Face pull/push edits unlock Join/Cut flipping when dragged across 0, except positive cuts into another body.
      operationLocked: profiles.length > 0 || (op === 'cut' && parsedDist > 1e-6),
      reversed: distance.trim().startsWith('-'),
      distanceTyped: false,
      meshMode: feature.params.representation === 'mesh',
      face: pulled[0] ?? null,
      faces: pulled,
      toFace: restoredToFace,
      pendingFocus: null,
      ...resolveFaceBindingState(useDocumentStore.getState().document, pulled),
      pullMode:
        feature.params.faceMode === 'extrude'
          ? 'extrude'
          : feature.params.faceMode === 'slide'
            ? 'slide'
            : 'push-pull',
      offsetType: 'new-offset',
      editHeldUnchanged: held && atTip,
      error: null,
    });
  },

  armDistance: () => set({ distanceTyped: false }),

  setDistance: (distance, source = 'drag', snapTarget) => {
    const prev = get();
    if (source === 'drag' && prev.distanceTyped) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const nextToFace = source === 'snap' ? (snapTarget ? copyFace(snapTarget) : null) : null;
    let nextOp = prev.operation;
    if (source === 'type' && prev.face && !prev.operationLocked) {
      try {
        const signed = userLengthMm(distance, parameterContext(useDocumentStore.getState().document));
        if (Math.abs(signed) > 1e-6) {
          const hasBody = !!lastSolidBodyId(useDocumentStore.getState().document);
          nextOp = inferExtrudeOperation(hasBody, true, signed, false);
        }
      } catch {
        // Incomplete typed expression (e.g. "-") keeps current operation until valid.
      }
    }
    set({
      distance,
      operation: nextOp,
      reversed: false,
      error: null,
      distanceTyped: source === 'type',
      toFace: nextToFace,
      editHeldUnchanged: false,
    });
  },
  setDistance2: (distance2) => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ distance2, error: null, editHeldUnchanged: false });
  },
  setTaper: (taper) => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ taper, error: null, editHeldUnchanged: false });
  },
  setTaper2: (taper2) => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ taper2, error: null, editHeldUnchanged: false });
  },
  setOperation: (operation) => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ operation, operationLocked: true, error: null, editHeldUnchanged: false });
  },
  setPullMode: (pullMode) => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const prev = get();
    const nextOp =
      pullMode === 'push-pull' && prev.operation === 'new' ? 'join' : prev.operation;
    set({ pullMode, operation: nextOp, error: null, editHeldUnchanged: false });
  },
  setOffsetType: (offsetType) => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ offsetType, error: null, editHeldUnchanged: false });
  },
  setMeshMode: (meshMode) => {
    set({ meshMode, error: null, editHeldUnchanged: false });
  },
  setLayerSnap: (layerSnap) => {
    set({ layerSnap });
  },
  nudgeOperation: (signed, cutsMaterial = false) => {
    if (get().operationLocked) return;
    const hasBody = !!lastSolidBodyId(useDocumentStore.getState().document);
    const next = inferExtrudeOperation(hasBody, !!get().face, signed, cutsMaterial);
    if (get().operation !== next) set({ operation: next, editHeldUnchanged: false });
  },
  setFace: (face) => {
    if (face) useSelectionStore.getState().clearRegions();
    const doc = useDocumentStore.getState().document;
    const next = face ? [copyFace(face)] : [];
    const { faceBinding, sketchFreeToMove, bindingAtTip } = resolveFaceBindingState(doc, next);
    set({ face: next[0] ?? null, faces: next, toFace: null, faceBinding, sketchFreeToMove, bindingAtTip, editHeldUnchanged: false, error: null });
  },
  repositionFaceOrigin: (origin, targetFace) => {
    const prev = get();
    const current = sessionFaces(prev);
    if (current.length === 0) return;
    const projectToBasePlane = (base: PickedFace, pt: [number, number, number]): [number, number, number] => {
      const n = base.normal;
      const nLen = Math.hypot(n[0], n[1], n[2]);
      if (nLen < 1e-9) return [pt[0], pt[1], pt[2]];
      const nx = n[0] / nLen;
      const ny = n[1] / nLen;
      const nz = n[2] / nLen;
      // Project onto the original (pre-extrude) face plane so clicking an already-extruded
      // preview cap never double-adds `distance` to the 3D arrow height.
      const along =
        (pt[0] - base.origin[0]) * nx +
        (pt[1] - base.origin[1]) * ny +
        (pt[2] - base.origin[2]) * nz;
      return [pt[0] - nx * along, pt[1] - ny * along, pt[2] - nz * along];
    };
    if (current.length === 1) {
      const base = current[0]!;
      const updated: PickedFace = {
        ...copyFace(base),
        origin: projectToBasePlane(base, origin),
      };
      set({ face: updated, faces: [updated] });
      return;
    }
    const idx = targetFace ? current.findIndex((item) => samePickedFace(item, targetFace)) : 0;
    if (idx < 0) return;
    const primary = current[0]!;
    const hit = current[idx]!;
    // Keep drag sign consistent on opposite-normal multi-face pulls (only move arrow onto same-normal faces).
    const dot =
      primary.normal[0] * hit.normal[0] +
      primary.normal[1] * hit.normal[1] +
      primary.normal[2] * hit.normal[2];
    if (dot < 0.99) return;
    const updatedHit: PickedFace = {
      ...copyFace(hit),
      origin: projectToBasePlane(hit, origin),
    };
    const next = current.map((item) => copyFace(item));
    next.splice(idx, 1);
    next.unshift(updatedHit);
    set({ face: next[0]!, faces: next });
  },
  toggleFace: (face) => {
    const prev = get();
    const current = sessionFaces(prev);
    const next = current.some((item) => samePickedFace(item, face))
      ? current.filter((item) => !samePickedFace(item, face))
      : [...current, copyFace(face)];
    const doc = useDocumentStore.getState().document;
    const { faceBinding, sketchFreeToMove, bindingAtTip } = resolveFaceBindingState(doc, next);
    const wallPair = isOpposingThinWallPair(next, useKernelStore.getState().solids);
    const nextPullMode: FacePullMode = wallPair
      ? prev.pullMode === 'extrude'
        ? 'extrude'
        : 'slide'
      : prev.pullMode === 'slide'
        ? 'push-pull'
        : prev.pullMode;
    useSelectionStore.getState().setFace(null);
    for (const item of next) useSelectionStore.getState().clickFace(item, true);
    set({
      face: next[0] ?? null,
      faces: next,
      toFace: null,
      faceBinding,
      sketchFreeToMove,
      bindingAtTip,
      pullMode: nextPullMode,
      editHeldUnchanged: false,
      error: null,
    });
  },
  setSpan: (span) => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    if (span === 'two') set({ span, distance2: '', toFace: null, error: null, pendingFocus: 2, editHeldUnchanged: false });
    else set({ span, ...(span !== 'one' ? { toFace: null } : {}), error: null, pendingFocus: null, editHeldUnchanged: false });
  },

  flip: () => {
    const distance = get().distance.trim();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    if (!distance || distance === '0' || distance === '-0' || distance === '-') {
      set({ reversed: !get().reversed, distance: '', distanceTyped: false, toFace: null, editHeldUnchanged: false, error: null });
      return;
    }
    set({
      reversed: false,
      distance: distance.startsWith('-') ? distance.slice(1) : `-${distance}`,
      distanceTyped: false,
      editHeldUnchanged: false,
      toFace: null,
      error: null,
    });
  },

  commit: () => {
    const state = get();
    const doc = useDocumentStore.getState().document;
    const selected = new Set(regionKeysOf(useSelectionStore.getState().items));
    const profileLoops = state.editingId ? documentLoopsForEdit(doc, state.editSketchIds) : documentLoops(doc);
    const profiles = profileLoops
      .filter((loop) => selected.has(loop.key))
      .map((loop) => ({
        sketch: loop.sketchId,
        sketches: loop.sketchIds,
        lines: loop.lineIds,
        plane: loop.plane,
        ...(loop.placement ? { placement: loop.placement } : {}),
        at: interiorPoint(loop),
      }));
    const faces = profiles.length === 0 ? sessionFaces(state) : [];
    const face = faces[0] ?? null;
    if (!state.editingId && profiles.length === 0 && faces.length === 0) {
      set({ error: 'Click a closed loop, or a face.' });
      return;
    }
    let distance = 0;
    let distance2 = 0;
    let taperVal = 0;
    let taper2Val = 0;
    const written = state.distance.trim();
    if (!written) {
      set({ error: 'Drag the arrow or type a distance.' });
      return;
    }
    const taperText = state.taper.trim() || '0';
    const taper2Text = state.span === 'two' ? state.taper2.trim() || '0' : '0';
    const angleExpr = (raw: string) => (/[a-z]/i.test(raw) ? raw : `${raw} deg`);
    const ctx = parameterContext(doc);
    const writtenExpr = toLengthExpression(written, ctx);
    const written2Expr = toLengthExpression(state.span === 'two' ? state.distance2 || '0' : '0', ctx);
    const taperEnabled = profiles.length > 0 || state.pullMode === 'extrude';
    try {
      distance = userLengthMm(written, ctx);
      distance2 = state.span === 'two' ? userLengthMm(state.distance2 || '0', ctx) : 0;
      if (taperEnabled) {
        taperVal = angleDeg(angleExpr(taperText), ctx);
        taper2Val = state.span === 'two' ? angleDeg(angleExpr(taper2Text), ctx) : taperVal;
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (taperEnabled && (Math.abs(taperVal) >= 89 || Math.abs(taper2Val) >= 89)) {
      set({ error: 'Taper angle must be between -89° and 89°.' });
      return;
    }
    const reach = state.span === 'two' ? Math.abs(distance) + Math.abs(distance2) : Math.abs(distance);
    if (reach < 1e-9) {
      if (!state.editingId) {
        set({ error: 'Distance must not be zero.' });
        return;
      }
      const id = state.editingId;
      useKernelStore.setState({ previewCommitHeld: false });
      try {
        useDocumentStore.getState().dispatch({
          type: 'feature.delete',
          version: 1,
          params: { id },
          meta: { source: 'ui', label: 'Delete Extrude' },
        });
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      useSelectionStore.getState().clearRegions();
      useSelectionStore.getState().setFace(null);
      if (featureIdOf(useSelectionStore.getState().items) === id) {
        useSelectionStore.getState().clearFeature();
      }
      deactivateTool('extrude');
      set({
        active: false,
        editingId: null,
        editSketchIds: [],
        face: null,
        faces: [],
        pendingFocus: null,
        faceBinding: null,
        error: null,
      });
      resumeFeatureTip();
      return;
    }
    if (faces.length > 0) useKernelStore.getState().holdPreview();
    if (state.editingId) {
      const id = state.editingId;
      const idx = doc.features.findIndex((feature) => feature.id === id);
      const current = idx >= 0 ? doc.features[idx] : undefined;
      const prevBody = current && typeof current.params.body === 'string' ? current.params.body : undefined;
      const earlierOwned = (bodyId: string | undefined) =>
        !!bodyId &&
        idx > 0 &&
        doc.features.slice(0, idx).some((f) => {
          if (f.suppressed) return false;
          if (f.type === 'solid.box') return bodyId === 'body_main';
          return (
            f.params.body === bodyId ||
            f.params.copyBody === bodyId ||
            !!f.outputs?.bodies?.includes(bodyId)
          );
        });
      let nextBody = prevBody;
      let nextOutputs: { bodies: string[] } | undefined;
      if (profiles.length > 0 && current) {
        if (state.operation === 'new') {
          if (!prevBody || earlierOwned(prevBody)) {
            nextBody = mintId('body_');
          }
          nextOutputs = nextBody ? { bodies: [nextBody] } : undefined;
        } else {
          const priorDoc = { ...doc, features: doc.features.slice(0, Math.max(0, idx)), rollbackIndex: null };
          const prior = inferredProfileTargetBodyId(priorDoc, profiles, state.toFace ? { body: state.toFace.bodyId } : null);
          if (prior && (!prevBody || !earlierOwned(prevBody))) {
            nextBody = prior;
            nextOutputs = { bodies: [prior] };
          }
        }
      }
      const toFaceActive = state.span === 'one' && profiles.length > 0 && state.toFace?.ref ? state.toFace : null;
      const params: Record<string, unknown> = {
        distance: writtenExpr,
        distance2: written2Expr,
        ...(profiles.length > 0
          ? {
              taper: Math.abs(taperVal) > 1e-4 ? toExpression(angleExpr(taperText), 'angle') : undefined,
              taper2:
                state.span === 'two' && Math.abs(taper2Val) > 1e-4
                  ? toExpression(angleExpr(taper2Text), 'angle')
                  : undefined,
            }
          : {
              faceMode:
                state.pullMode === 'extrude'
                  ? 'extrude'
                  : state.pullMode === 'slide'
                    ? 'slide'
                    : undefined,
              taper:
                state.pullMode === 'extrude' && Math.abs(taperVal) > 1e-4
                  ? toExpression(angleExpr(taperText), 'angle')
                  : undefined,
            }),
        span: state.span,
        operation: state.operation,
        toFace: toFaceActive ? { body: toFaceActive.bodyId, face: toFaceActive.faceName } : undefined,
        ...(nextBody && nextBody !== prevBody ? { body: nextBody } : {}),
      };
      if (profiles.length > 0) {
        params.profiles = profiles;
        params.representation = state.meshMode ? 'mesh' : undefined;
      }
      const cmd = {
        type: 'feature.update' as const,
        version: 1,
        params: {
          id,
          params,
          ...(toFaceActive?.ref ? { refs: { toFace: toFaceActive.ref } } : {}),
          ...(nextOutputs ? { outputs: nextOutputs } : {}),
        },
        meta: { source: 'ui' as const, label: 'Edit Extrude' },
      };
      runAcceptedCommand(cmd, () => {
        resumeFeatureTip();
        try {
          useDocumentStore.getState().dispatch(cmd);
        } catch (err) {
          useKernelStore.setState({ previewCommitHeld: false });
          set({ error: err instanceof Error ? err.message : String(err) });
          return;
        }
        useSelectionStore.getState().clearRegions();
        useSelectionStore.getState().setFace(null);
        set({ active: false, editingId: null, editSketchIds: [], face: null, faces: [], toFace: null, pendingFocus: null, faceBinding: null, error: null });
      }, (message) => set({ error: message }));
      return;
    }
    if (!face && state.operation === 'cut' && !lastSolidBodyId(doc)) {
      set({ error: 'Cut needs a body.' });
      return;
    }

    // Push/Pull in Auto (when free) or Constrained mode: drive the originating sketch directly
    // through the constraint solver so sketch constraints are obeyed without timeline bloat.
    const activeBinding = faces.length === 1 ? effectiveFaceBinding(state) : null;
    if (
      face &&
      faces.length === 1 &&
      activeBinding?.kind === 'sketch-curve' &&
      !(state.operation === 'cut' && distance > 0)
    ) {
      let solvedParams: Record<string, unknown>;
      try {
        const solved = solveSketchForFaceDrag(activeBinding, distance, ctx, {
          allowDimensionEdit: state.offsetType === 'constrained',
          slideAlongAdjacent: true,
        });
        if (solved.result.status !== 'ok' && solved.result.status !== 'redundant') {
          useKernelStore.setState({ previewCommitHeld: false });
          set({ error: 'Sketch constraints prevented this move. Switch to New Offset to break away.' });
          return;
        }
        solvedParams = solved.solvedParams as unknown as Record<string, unknown>;
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      const sketchCmd = {
        type: 'feature.update' as const,
        version: 1,
        params: {
          id: activeBinding.sketchId,
          params: solvedParams,
        },
        meta: { source: 'ui' as const, label: 'Push / Pull (Constrained)' },
      };
      runAcceptedCommand(sketchCmd, () => {
        try {
          useDocumentStore.getState().dispatch(sketchCmd);
        } catch (err) {
          useKernelStore.setState({ previewCommitHeld: false });
          set({ error: err instanceof Error ? err.message : String(err) });
          return;
        }
        useSelectionStore.getState().clearRegions();
        useSelectionStore.getState().setFace(null);
        deactivateTool('extrude');
        set({
          active: false,
          editingId: null,
          editSketchIds: [],
          face: null,
          faces: [],
          toFace: null,
          pendingFocus: null,
          faceBinding: null,
          pullMode: 'push-pull',
          offsetType: 'auto',
          sketchFreeToMove: false,
          bindingAtTip: false,
          error: null,
        });
      }, (message) => set({ error: message }));
      return;
    }

    // Push/Pull in Auto or Constrained mode on an extrude cap face: update the originating
    // Extrude's distance directly in place (clean timeline, no duplicate feature), while still
    // letting the user switch to `Extrude` (new boss/cut/body off that face) or `New Offset`.
    if (
      face &&
      faces.length === 1 &&
      activeBinding?.kind === 'cap' &&
      activeBinding.span === 'one' &&
      !(state.operation === 'cut' && distance > 0)
    ) {
      const originFeat = doc.features.find((f) => f.id === activeBinding.featureId);
      const movingCapSuffix = activeBinding.initialDistance < 0 ? '.cap.start' : '.cap.end';
      const isOriginMovingCap =
        originFeat &&
        originFeat.type === 'solid.extrude' &&
        asOperation(originFeat.params.operation) !== 'cut' &&
        face.faceName.startsWith(`${originFeat.id}/`) &&
        face.faceName.includes(movingCapSuffix);
      if (isOriginMovingCap) {
        const nextDist =
          activeBinding.initialDistance >= 0
            ? activeBinding.initialDistance + distance
            : activeBinding.initialDistance - distance;
        if (Math.abs(nextDist) > 1e-4) {
          const capCmd = {
            type: 'feature.update' as const,
            version: 1,
            params: {
              id: originFeat.id,
              params: {
                distance: toLengthExpression(`${nextDist.toFixed(4)} mm`, ctx),
              },
            },
            meta: { source: 'ui' as const, label: 'Edit Extrude Distance' },
          };
          runAcceptedCommand(capCmd, () => {
            try {
              useDocumentStore.getState().dispatch(capCmd);
            } catch (err) {
              useKernelStore.setState({ previewCommitHeld: false });
              set({ error: err instanceof Error ? err.message : String(err) });
              return;
            }
            useSelectionStore.getState().clearRegions();
            useSelectionStore.getState().setFace(null);
            deactivateTool('extrude');
            set({
              active: false,
              editingId: null,
              editSketchIds: [],
              face: null,
              faces: [],
              toFace: null,
              pendingFocus: null,
              faceBinding: null,
              pullMode: 'push-pull',
              offsetType: 'auto',
              sketchFreeToMove: false,
              bindingAtTip: false,
              error: null,
            });
          }, (message) => set({ error: message }));
          return;
        }
      }
    }

    const toFaceActive = state.span === 'one' && profiles.length > 0 && state.toFace?.ref ? state.toFace : null;
    const faceOperation: ExtrudeOperation =
      state.pullMode === 'extrude' ? state.operation : state.operation === 'cut' ? 'cut' : 'join';
    const faceModeParam =
      state.pullMode === 'extrude'
        ? { faceMode: 'extrude' as const }
        : state.pullMode === 'slide'
          ? { faceMode: 'slide' as const }
          : {};
    const faceTaperParam =
      state.pullMode === 'extrude' && Math.abs(taperVal) > 1e-4 ? { taper: angleExpr(taperText) } : {};
    const cmd = {
      type: 'solid.extrude' as const,
      version: 1,
      params: faces.length > 1
        ? {
            faces: faces.map((item) => ({
              body: item.bodyId,
              face: item.faceName,
              at: [item.origin[0], item.origin[1], item.origin[2]] as [number, number, number],
            })),
            ...(faces.every((item) => item.ref) ? { faceRefs: faces.map((item) => item.ref!) } : {}),
            distance: writtenExpr.expr,
            distance2: '0',
            span: 'one' as const,
            operation: faceOperation,
            ...faceModeParam,
            ...faceTaperParam,
            ...(faceOperation !== 'new' ? { body: faces[0].bodyId } : {}),
          }
        : face
          ? {
              face: { body: face.bodyId, face: face.faceName },
              ...(face.ref ? { faceRef: face.ref } : {}),
              distance: writtenExpr.expr,
              distance2: '0',
              span: 'one' as const,
              operation: faceOperation,
              ...faceModeParam,
              ...faceTaperParam,
              ...(faceOperation !== 'new' ? { body: face.bodyId } : {}),
            }
          : {
              profiles,
              ...(toFaceActive?.ref
                ? {
                    toFace: { body: toFaceActive.bodyId, face: toFaceActive.faceName },
                    toFaceRef: toFaceActive.ref,
                  }
                : {}),
              distance: writtenExpr.expr,
              distance2: written2Expr.expr,
              ...(Math.abs(taperVal) > 1e-4 ? { taper: angleExpr(taperText) } : {}),
              ...(state.span === 'two' && Math.abs(taper2Val) > 1e-4 ? { taper2: angleExpr(taper2Text) } : {}),
              span: state.span,
              operation: state.operation,
              ...(state.meshMode ? { representation: 'mesh' as const } : {}),
            },
      meta: { source: 'ui' as const, label: face ? (state.pullMode === 'extrude' ? 'Extrude' : 'Push / Pull') : 'Extrude' },
    };
    runAcceptedCommand(cmd, () => {
      try {
        useDocumentStore.getState().dispatch(cmd);
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      useSelectionStore.getState().clearRegions();
      useSelectionStore.getState().setFace(null);
      if (profiles.length > 0) useSketchStore.getState().finishSketch();
      deactivateTool('extrude');
      set({ active: false, editingId: null, editSketchIds: [], face: null, faces: [], toFace: null, pendingFocus: null, faceBinding: null, error: null });
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'extrude',
  section: 'Solid',
  isActive: () => useExtrudeStore.getState().active,
  close: () => useExtrudeStore.getState().close(),
});

function storedProfiles(feature: FeatureNode): ExtrudeProfile[] {
  const raw = feature.params.profiles;
  if (!Array.isArray(raw)) return [];
  const profiles: ExtrudeProfile[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const profile = item as ExtrudeProfile;
    if (typeof profile.sketch !== 'string' || !Array.isArray(profile.lines) || profile.lines.length === 0) continue;
    profiles.push(profile);
  }
  return profiles;
}

function asSpan(value: unknown): ExtrudeSpan {
  return value === 'symmetric' || value === 'two' ? value : 'one';
}

function asOperation(value: unknown): ExtrudeOperation {
  return value === 'cut' || value === 'new' || value === 'join' ? value : 'join';
}

function copyFace(face: PickedFace): PickedFace {
  return {
    ...face,
    origin: [face.origin[0], face.origin[1], face.origin[2]],
    normal: [face.normal[0], face.normal[1], face.normal[2]],
  };
}

/** Parallel or opposite normals: one axis, whether or not the faces share a plane. */
export function facesShareAxis(a: [number, number, number], b: [number, number, number]): boolean {
  const aLength = Math.hypot(a[0], a[1], a[2]);
  const bLength = Math.hypot(b[0], b[1], b[2]);
  if (aLength < 1e-9 || bLength < 1e-9) return false;
  return Math.abs((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (aLength * bLength)) >= 0.999;
}

export function samePickedFace(a: PickedFace, b: PickedFace): boolean {
  if (a.bodyId !== b.bodyId) return false;
  if (a.faceName && b.faceName) return a.faceName === b.faceName;
  if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
  return Math.hypot(a.origin[0] - b.origin[0], a.origin[1] - b.origin[1], a.origin[2] - b.origin[2]) < 0.5;
}

function sessionFaces(state: { faces?: PickedFace[]; face: PickedFace | null }): PickedFace[] {
  if (state.faces && state.faces.length > 0) return state.faces;
  return state.face ? [state.face] : [];
}

function polygonArea(uv: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < uv.length; i += 1) {
    const a = uv[i];
    const b = uv[(i + 1) % uv.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

/** A drag preview of the face pull. The same feature the commit writes, on a copy of the part. */
export function facePullPreviewDocument(
  doc: DocumentModel,
  face: PickedFace,
  distance: string,
  operation: ExtrudeOperation,
  editingId: string | null,
): DocumentModel {
  const pull = {
    face: { body: face.bodyId, face: face.faceName },
    distance,
    distance2: '0',
    span: 'one' as const,
    operation: operation === 'cut' ? 'cut' : 'join',
    body: face.bodyId,
  };
  if (editingId) {
    return {
      ...doc,
      rollbackIndex: null,
      features: doc.features.map((feature) =>
        feature.id === editingId ? { ...feature, params: { ...feature.params, ...pull } } : feature,
      ),
    };
  }
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...doc.features,
      {
        id: FACE_PULL_PREVIEW_ID,
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Preview Pull',
        suppressed: false,
        params: pull,
        refs: face.ref ? { face: face.ref } : {},
      },
    ],
  };
}

function facesFromFeature(feature: FeatureNode): PickedFace[] {
  const listed = feature.params.faces;
  if (Array.isArray(listed) && listed.length > 0) {
    const stored = feature.refs.faces;
    const refs = Array.isArray(stored) ? stored : [];
    const faces: PickedFace[] = [];
    listed.forEach((item, index) => {
      if (!item || typeof item !== 'object') return;
      const raw = item as { body?: unknown; face?: unknown; at?: unknown };
      if (typeof raw.body !== 'string') return;
      const faceName = typeof raw.face === 'string' ? raw.face : '';
      const at = Array.isArray(raw.at) && raw.at.length >= 3 ? raw.at : null;
      const origin: [number, number, number] = at
        ? [Number(at[0]), Number(at[1]), Number(at[2])]
        : [0, 0, 0];
      const ref = refs[index];
      const topo = ref && !Array.isArray(ref) && ref.kind === 'topo' ? ref : undefined;
      const pose = facePose(raw.body, faceName, origin);
      faces.push({
        bodyId: raw.body,
        faceName,
        origin: pose.origin,
        normal: pose.normal,
        ...(topo ? { ref: topo } : {}),
      });
    });
    if (faces.length > 0) return faces;
  }
  const one = faceFromFeature(feature);
  return one ? [one] : [];
}

function facePose(
  bodyId: string,
  faceName: string,
  fallback: [number, number, number],
  refSignature?: { centroid?: readonly number[]; frame?: readonly number[]; geomType?: string },
): { origin: [number, number, number]; normal: [number, number, number] } {
  const kernelState = useKernelStore.getState();
  const doc = useDocumentStore.getState().document;
  const solidsStale =
    kernelState.status === 'regenerating' ||
    kernelState.status === 'loading_model' ||
    (kernelState.displayRecipeHash !== null && kernelState.displayRecipeHash !== computeDocumentRecipeHash(doc));
  if (!solidsStale) {
    const solid = kernelState.solids.find((item) => item.bodyId === bodyId);
    const mesh = matchFaceMesh(solid, faceName, refSignature, fallback);
    if (mesh && mesh.positions.length >= 3) {
      return averagedPose(mesh.positions, mesh.normals);
    }
  }
  const sigOrigin: [number, number, number] =
    refSignature?.centroid && refSignature.centroid.length >= 3
      ? [Number(refSignature.centroid[0]), Number(refSignature.centroid[1]), Number(refSignature.centroid[2])]
      : fallback;
  const sigNormal: [number, number, number] =
    refSignature?.frame && refSignature.frame.length >= 6
      ? unitNormal([Number(refSignature.frame[3]), Number(refSignature.frame[4]), Number(refSignature.frame[5])])
      : [0, 0, 1];
  return { origin: sigOrigin, normal: sigNormal };
}

function unitNormal(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 1e-8 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
}

function matchFaceMesh(
  solid: ReturnType<typeof useKernelStore.getState>['solids'][number] | undefined,
  faceName: string,
  refSignature?: { centroid?: readonly number[]; frame?: readonly number[]; geomType?: string },
  fallbackOrigin?: [number, number, number],
) {
  if (!solid) return undefined;
  if (faceName.length > 0) {
    const byName = solid.faces.find((item) => item.faceName === faceName);
    if (byName) return byName;
  }
  const targetOrigin: [number, number, number] | null =
    refSignature?.centroid && refSignature.centroid.length >= 3
      ? [Number(refSignature.centroid[0]), Number(refSignature.centroid[1]), Number(refSignature.centroid[2])]
      : fallbackOrigin ?? null;
  if (!targetOrigin) return undefined;
  const targetNormal: [number, number, number] | null =
    refSignature?.frame && refSignature.frame.length >= 6
      ? unitNormal([Number(refSignature.frame[3]), Number(refSignature.frame[4]), Number(refSignature.frame[5])])
      : null;

  let best: (typeof solid.faces)[number] | undefined;
  let bestScore = Infinity;
  for (const cand of solid.faces) {
    if (cand.positions.length < 3) continue;
    if (refSignature?.geomType && cand.geomType && cand.geomType !== refSignature.geomType) continue;
    const pose = cand.signature?.centroid
      ? { origin: cand.signature.centroid, normal: averagedPose(cand.positions, cand.normals).normal }
      : averagedPose(cand.positions, cand.normals);
    const dist = Math.hypot(
      pose.origin[0] - targetOrigin[0],
      pose.origin[1] - targetOrigin[1],
      pose.origin[2] - targetOrigin[2],
    );
    const nDot = targetNormal
      ? pose.normal[0] * targetNormal[0] + pose.normal[1] * targetNormal[1] + pose.normal[2] * targetNormal[2]
      : 1;
    if (targetNormal && nDot < 0.7) continue;
    const score = dist + (1 - Math.max(-1, Math.min(1, nDot))) * 25;
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }
  return best;
}

function averagedPose(positions: ArrayLike<number>, normals: ArrayLike<number>): { origin: [number, number, number]; normal: [number, number, number] } {
  let x = 0;
  let y = 0;
  let z = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const count = positions.length / 3;
  for (let i = 0; i < positions.length; i += 3) {
    x += positions[i];
    y += positions[i + 1];
    z += positions[i + 2];
    nx += normals[i] ?? 0;
    ny += normals[i + 1] ?? 0;
    nz += normals[i + 2] ?? 0;
  }
  const length = Math.hypot(nx, ny, nz) || 1;
  return {
    origin: [x / count, y / count, z / count],
    normal: [nx / length, ny / length, nz / length],
  };
}

function faceFromFeature(feature: FeatureNode): PickedFace | null {
  const stored = feature.refs.face;
  const ref = stored && !Array.isArray(stored) && stored.kind === 'topo' ? stored : undefined;
  const pulled = feature.params.face as { body?: unknown; face?: unknown } | undefined;
  const bodyId = ref?.body ?? (typeof pulled?.body === 'string' ? pulled.body : '');
  const faceName = ref?.name ?? (typeof pulled?.face === 'string' ? pulled.face : '');
  if (!bodyId || (!faceName && !ref)) return null;
  const pose = facePose(bodyId, faceName, [0, 0, 0], ref?.signature);
  return {
    bodyId,
    faceName,
    ...(ref ? { ref } : {}),
    origin: pose.origin,
    normal: pose.normal,
  };
}

function refTouchesBody(ref: unknown, bodyId: string): boolean {
  if (!ref || typeof ref !== 'object') return false;
  if (Array.isArray(ref)) return ref.some((item) => refTouchesBody(item, bodyId));
  const rec = ref as { kind?: unknown; id?: unknown; body?: unknown };
  if (rec.kind === 'body' && rec.id === bodyId) return true;
  if (rec.kind === 'topo' && rec.body === bodyId) return true;
  return false;
}

export function featureTouchesBody(feature: FeatureNode, bodyId: string): boolean {
  if (!bodyId) return false;
  if (feature.type === 'sketch' || feature.type.startsWith('construction.')) return false;
  if (feature.outputs?.bodies?.includes(bodyId)) return true;
  if (
    feature.params?.body === bodyId ||
    feature.params?.bodyId === bodyId ||
    feature.params?.copyBody === bodyId ||
    feature.params?.targetBody === bodyId
  ) {
    return true;
  }
  if (Array.isArray(feature.params?.bodies) && feature.params.bodies.includes(bodyId)) return true;
  if (Array.isArray(feature.params?.targetBodies) && feature.params.targetBodies.includes(bodyId)) return true;
  if (Array.isArray(feature.params?.toolBodies) && feature.params.toolBodies.includes(bodyId)) return true;
  const faceParam = feature.params?.face as { body?: unknown } | undefined;
  if (faceParam?.body === bodyId) return true;
  const facesParam = feature.params?.faces as { body?: unknown }[] | undefined;
  if (Array.isArray(facesParam) && facesParam.some((item) => item?.body === bodyId)) return true;
  const edgesParam = feature.params?.edges as { body?: unknown; bodyId?: unknown }[] | undefined;
  if (Array.isArray(edgesParam) && edgesParam.some((item) => item?.body === bodyId || item?.bodyId === bodyId)) return true;
  const verticesParam = feature.params?.vertices as { body?: unknown; bodyId?: unknown }[] | undefined;
  if (Array.isArray(verticesParam) && verticesParam.some((item) => item?.body === bodyId || item?.bodyId === bodyId)) return true;
  const spotsParam = feature.params?.spots as { body?: unknown }[] | undefined;
  if (Array.isArray(spotsParam) && spotsParam.some((item) => item?.body === bodyId)) return true;
  if (feature.refs) {
    for (const refVal of Object.values(feature.refs)) {
      if (refTouchesBody(refVal, bodyId)) return true;
    }
  }
  // Boolean-capable solid features (cut/join/intersect) without an explicit target body
  // can modify any existing solid they overlap.
  const op = feature.params?.operation;
  if (
    feature.type.startsWith('solid.') &&
    (op === 'cut' || op === 'join' || op === 'intersect') &&
    !feature.params?.body &&
    !(Array.isArray(feature.params?.targetBodies) && feature.params.targetBodies.length > 0) &&
    !(feature.outputs?.bodies && feature.outputs.bodies.length > 0)
  ) {
    return true;
  }
  return false;
}

/**
 * When re-extruding a face created or offset by the latest active `solid.extrude` on that body,
 * edit that extrude feature in place rather than stacking duplicate extrude features.
 */
function findEditableExtrudeForFace(doc: DocumentModel, face: PickedFace): FeatureNode | null {
  const limit = doc.rollbackIndex !== null && doc.rollbackIndex !== undefined
    ? Math.min(doc.rollbackIndex, doc.features.length)
    : doc.features.length;
  for (let i = limit - 1; i >= 0; i -= 1) {
    const f = doc.features[i];
    if (!f || f.suppressed || !featureTouchesBody(f, face.bodyId)) continue;
    if (f.type !== 'solid.extrude') return null;

    const profiles = storedProfiles(f);
    if (profiles.length > 0) {
      const span = asSpan(f.params.span);
      const op = asOperation(f.params.operation);
      let depth = 0;
      try {
        depth = lengthMm(f.params.distance as ExpressionInput, parameterContext(doc));
      } catch {
        depth = 0;
      }
      const movingCapSuffix = depth < 0 ? '.cap.start' : '.cap.end';
      if (
        span === 'one' &&
        op !== 'cut' &&
        face.faceName.startsWith(`${f.id}/`) &&
        face.faceName.includes(movingCapSuffix)
      ) {
        return f;
      }
      return null;
    }

    const pulled = f.params.face as { body?: unknown; face?: unknown } | undefined;
    const fRef = f.refs?.face && !Array.isArray(f.refs.face) && f.refs.face.kind === 'topo'
      ? f.refs.face
      : undefined;
    const fBody = fRef?.body ?? (typeof pulled?.body === 'string' ? pulled.body : '');
    if (fBody !== face.bodyId) return null;

    const fName = fRef?.name ?? (typeof pulled?.face === 'string' ? pulled.face : '');
    if (face.faceName.length > 0 && fName.length > 0) {
      return face.faceName === fName ? f : null;
    }

    const sig = fRef?.signature;
    if (!sig || sig.frame.length < 6 || sig.centroid.length < 3) return null;
    const fn = unitNormal([sig.frame[3], sig.frame[4], sig.frame[5]]);
    const nDot = face.normal[0] * fn[0] + face.normal[1] * fn[1] + face.normal[2] * fn[2];
    if (nDot < 0.99) return null;
    const fc = face.ref?.signature?.centroid;
    const fOrigin: readonly number[] = fc && fc.length >= 3 ? fc : face.origin;
    const dx = fOrigin[0] - sig.centroid[0];
    const dy = fOrigin[1] - sig.centroid[1];
    const dz = fOrigin[2] - sig.centroid[2];
    const along = dx * fn[0] + dy * fn[1] + dz * fn[2];
    const perpSq = dx * dx + dy * dy + dz * dz - along * along;
    return perpSq <= 0.5 * 0.5 ? f : null;
  }
  return null;
}
