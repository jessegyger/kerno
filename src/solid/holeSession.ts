import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { type ExpressionInput, asExprString, lengthMm, parameterContext, toExpression } from '../core/expressions/parameters';
import { FeatureNode, type Ref } from '../core/document/types';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import { pickedFacesOf, useSelectionStore, type PickedFace } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { sketchById } from '../sketch/model';
import { frameVectors, fromPlaneUv } from '../viewport/planes';
import { lastSolidBodyId } from './extrude';
import './hole';
import type { HoleFaceRef } from './hole';
import {
  HOLE_DEFAULT_DIAMETER_MM,
  explicitPresetDepth,
  holePreset,
  type DrillPoint,
  type HoleKind,
  type HoleSize,
  type OffsetMode,
  type TapType,
  type ThreadChoice,
} from './holePresets';
import { holePreviewDocument } from './holePreview';

type Vec3 = [number, number, number];

export type HolePlacement =
  | {
      kind: 'face';
      bodyId: string;
      faceName: string;
      at: Vec3;
      normal: Vec3;
      ref: HoleFaceRef;
    }
  | {
      kind: 'sketchPoint';
      bodyId: string;
      at: Vec3;
      normal: Vec3;
      sketchId: string;
      pointId: string;
    }
  | {
      kind: 'onSketch';
      bodyId: string;
      at: Vec3;
      normal: Vec3;
      sketchId: string;
      lineId: string;
      /** 0 at the line start, 1 at the line end. */
      t: number;
    };

export interface HoleArrow {
  origin: Vec3;
  direction: Vec3;
  travel: number;
}

export type HolePlacementMode = 'single' | 'multiple';

interface HoleSession {
  active: boolean;
  editingId: string | null;
  size: HoleSize;
  kind: HoleKind;
  depthMode: 'blind' | 'through';
  depth: string;
  depthTyped: boolean;
  /** False until the user types or drags a depth. Presets must not guess past that. */
  depthTouched: boolean;
  /** Pilot diameter in millimetres, as typed text. The resize arrow edits this. */
  diameter: string;
  diameterTyped: boolean;
  tap: TapType;
  thread: ThreadChoice;
  offsetMode: OffsetMode;
  offset: string;
  drillPoint: DrillPoint;
  reversed: boolean;
  placementMode: HolePlacementMode;
  spots: HolePlacement[];
  activeSpot: number;
  placement: HolePlacement | null;
  /** Depth arrow. Hidden for a through hole. */
  arrow: HoleArrow | null;
  /** Radius arrow in the face plane. */
  diameterArrow: HoleArrow | null;
  /** While a move or size drag is down, the viewport draws a mesh instead of a B-rep. */
  previewDrag: boolean;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setSize: (size: HoleSize) => void;
  setKind: (kind: HoleKind) => void;
  setDepthMode: (mode: 'blind' | 'through') => void;
  setDepth: (depth: string, source?: 'drag' | 'type') => void;
  armDepth: () => void;
  setDiameter: (diameter: string, source?: 'drag' | 'type') => void;
  armDiameter: () => void;
  setTap: (tap: TapType) => void;
  setThread: (thread: ThreadChoice) => void;
  setOffsetMode: (mode: OffsetMode) => void;
  setOffset: (offset: string, source?: 'drag' | 'type') => void;
  setDrillPoint: (point: DrillPoint) => void;
  setPlacementMode: (mode: HolePlacementMode) => void;
  toggleReversed: () => void;
  placeOnFace: (face: PickedFace) => void;
  placeOnSketchPoint: (sketchId: string, pointId: string, uv?: [number, number]) => void;
  placeOnSketchCurve: (sketchId: string, lineId: string, t: number) => void;
  moveActive: (at: Vec3) => void;
  setPreviewDrag: (dragging: boolean) => void;
  commit: () => void;
  syncPreview: () => void;
}

function soleBodyId(): string | null {
  const solids = useKernelStore.getState().solids.filter((solid) => solid.bodyId);
  if (solids.length > 1) return null;
  if (solids.length === 1) return solids[0].bodyId;
  return lastSolidBodyId(useDocumentStore.getState().document);
}

function lengthText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '0mm';
  if (/[a-z]/i.test(trimmed)) return trimmed;
  return `${trimmed}mm`;
}

function asVec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const coords = [Number(value[0]), Number(value[1]), Number(value[2])];
  if (coords.some((coord) => !Number.isFinite(coord))) return null;
  return [coords[0], coords[1], coords[2]];
}

function oneTopo(ref: Ref | Ref[] | undefined): TopoRef | null {
  const item = Array.isArray(ref) ? ref[0] : ref;
  if (!item || item.kind !== 'topo') return null;
  return item;
}

function unitOr(v: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-8) return fallback;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function faceAxes(normal: Vec3): { u: Vec3; v: Vec3 } {
  const n = unitOr(normal, [0, 0, 1]);
  const hint: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const cx = hint[1] * n[2] - hint[2] * n[1];
  const cy = hint[2] * n[0] - hint[0] * n[2];
  const cz = hint[0] * n[1] - hint[1] * n[0];
  const u = unitOr([cx, cy, cz], [1, 0, 0]);
  const vx = n[1] * u[2] - n[2] * u[1];
  const vy = n[2] * u[0] - n[0] * u[2];
  const vz = n[0] * u[1] - n[1] * u[0];
  return { u, v: unitOr([vx, vy, vz], [0, 1, 0]) };
}

export function holeFaceAxes(normal: Vec3): { u: Vec3; v: Vec3 } {
  return faceAxes(normal);
}

function computeArrow(state: {
  active: boolean;
  placement: HolePlacement | null;
  reversed: boolean;
  depthMode: 'blind' | 'through';
  depth: string;
  size: HoleSize;
  kind: HoleKind;
}): HoleArrow | null {
  if (!state.active || !state.placement || state.depthMode === 'through') return null;
  const outward = unitOr(state.placement.normal, [0, 0, 1]);
  const direction = state.reversed ? outward : ([-outward[0], -outward[1], -outward[2]] as Vec3);
  let travel = 0;
  try {
    travel = lengthMm(state.depth || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    travel = 0;
  }
  return { origin: state.placement.at, direction, travel: Math.max(travel, 0) };
}

function computeDiameterArrow(state: {
  active: boolean;
  placement: HolePlacement | null;
  diameter: string;
  size: HoleSize;
  kind: HoleKind;
}): HoleArrow | null {
  if (!state.active || !state.placement) return null;
  const { u, v } = faceAxes(state.placement.normal);
  const radial = unitOr([u[0] + v[0], u[1] + v[1], u[2] + v[2]], u);
  let diameter = HOLE_DEFAULT_DIAMETER_MM;
  try {
    const mm = lengthMm(state.diameter || '0', parameterContext(useDocumentStore.getState().document));
    if (mm > 0) diameter = mm;
  } catch {
    diameter = HOLE_DEFAULT_DIAMETER_MM;
  }
  return { origin: state.placement.at, direction: radial, travel: diameter / 2 };
}

function withArrows(state: HoleSession): Pick<HoleSession, 'arrow' | 'diameterArrow' | 'placement'> {
  const placement = state.spots[state.activeSpot] ?? state.spots[state.spots.length - 1] ?? state.placement;
  const next = { ...state, placement };
  return { placement, arrow: computeArrow(next), diameterArrow: computeDiameterArrow(next) };
}

function spotsOf(feature: FeatureNode, fallback: HolePlacement | null): HolePlacement[] {
  const raw = feature.params.spots;
  if (!Array.isArray(raw) || raw.length === 0) return fallback ? [fallback] : [];
  const spots: HolePlacement[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const at = asVec3(rec.at);
    const normal = asVec3(rec.normal);
    const bodyId = typeof rec.body === 'string' ? rec.body : fallback?.bodyId ?? '';
    if (!at || !normal || !bodyId) continue;
    if (rec.placement === 'onSketch' && typeof rec.sketchId === 'string' && typeof rec.lineId === 'string') {
      const t = typeof rec.t === 'number' ? rec.t : 0.5;
      spots.push({
        kind: 'onSketch',
        bodyId,
        at,
        normal,
        sketchId: rec.sketchId,
        lineId: rec.lineId,
        t,
      });
      continue;
    }
    if (rec.placement === 'sketchPoint' && typeof rec.sketchId === 'string' && typeof rec.pointId === 'string') {
      spots.push({
        kind: 'sketchPoint',
        bodyId,
        at,
        normal,
        sketchId: rec.sketchId,
        pointId: rec.pointId,
      });
      continue;
    }
    const faceName = typeof rec.faceName === 'string' ? rec.faceName : fallback?.kind === 'face' ? fallback.faceName : '';
    const ref = fallback?.kind === 'face' && fallback.faceName === faceName
      ? fallback.ref
      : topoFaceRef(bodyId, faceName, signatureFromOrigin(at));
    spots.push({ kind: 'face', bodyId, faceName, at, normal, ref });
  }
  return spots.length > 0 ? spots : fallback ? [fallback] : [];
}

function spotRecord(spot: HolePlacement) {
  if (spot.kind === 'face') {
    return {
      at: spot.at,
      normal: spot.normal,
      body: spot.bodyId,
      placement: spot.kind,
      faceName: spot.faceName,
    };
  }
  if (spot.kind === 'onSketch') {
    return {
      at: spot.at,
      normal: spot.normal,
      body: spot.bodyId,
      placement: spot.kind,
      sketchId: spot.sketchId,
      lineId: spot.lineId,
      t: spot.t,
    };
  }
  return {
    at: spot.at,
    normal: spot.normal,
    body: spot.bodyId,
    placement: spot.kind,
    sketchId: spot.sketchId,
    pointId: spot.pointId,
  };
}

function facePlacement(face: PickedFace): HolePlacement {
  return {
    kind: 'face',
    bodyId: face.bodyId,
    faceName: face.faceName,
    at: [face.origin[0], face.origin[1], face.origin[2]],
    normal: [face.normal[0], face.normal[1], face.normal[2]],
    ref: face.ref ?? topoFaceRef(face.bodyId, face.faceName, signatureFromOrigin(face.origin)),
  };
}

function placementOf(feature: FeatureNode): HolePlacement | null {
  const at = asVec3(feature.params.at);
  const normal = asVec3(feature.params.normal);
  const bodyId = typeof feature.params.body === 'string' ? feature.params.body : '';
  if (!at || !normal || !bodyId) return null;
  if (feature.params.placement === 'onSketch') {
    const sketchId = typeof feature.params.sketchId === 'string' ? feature.params.sketchId : '';
    const lineId = typeof feature.params.lineId === 'string' ? feature.params.lineId : '';
    const t = typeof feature.params.t === 'number' ? feature.params.t : 0.5;
    if (!sketchId || !lineId) return null;
    return { kind: 'onSketch', bodyId, at, normal, sketchId, lineId, t };
  }
  if (feature.params.placement === 'sketchPoint') {
    const sketchId = typeof feature.params.sketchId === 'string' ? feature.params.sketchId : '';
    const pointId = typeof feature.params.pointId === 'string' ? feature.params.pointId : '';
    if (!sketchId || !pointId) return null;
    return { kind: 'sketchPoint', bodyId, at, normal, sketchId, pointId };
  }
  const face = oneTopo(feature.refs.face);
  if (!face) return null;
  return { kind: 'face', bodyId, faceName: face.name, at, normal, ref: face };
}

function publish(
  set: (partial: Partial<HoleSession>) => void,
  get: () => HoleSession,
  patch: Partial<HoleSession>,
) {
  const merged = { ...get(), ...patch };
  const arrows = withArrows(merged);
  set({ ...patch, ...arrows });
  get().syncPreview();
}

export const useHoleStore = create<HoleSession>((set, get) => ({
  active: false,
  editingId: null,
  size: 'M3',
  kind: 'clearance',
  depthMode: 'through',
  depth: '10',
  depthTyped: false,
  depthTouched: false,
  diameter: String(HOLE_DEFAULT_DIAMETER_MM),
  diameterTyped: false,
  tap: 'none',
  thread: 'none',
  offsetMode: 'none',
  offset: '2',
  drillPoint: 'flat',
  reversed: false,
  placementMode: 'single',
  spots: [],
  activeSpot: 0,
  placement: null,
  arrow: null,
  diameterArrow: null,
  previewDrag: false,
  error: null,

  open: () => {
    if (get().editingId) get().close();
    else if (get().active) return;
    activateTool('hole', 'Solid');
    const picked = pickedFacesOf(useSelectionStore.getState().items)[0];
    const placement = picked ? facePlacement(picked) : null;
    // The host face is a tool input, not a selection: leaving it picked draws the
    // through-body highlight film over the hole preview.
    if (picked) useSelectionStore.getState().setFace(null);
    const spots = placement ? [placement] : [];
    const next = {
      active: true,
      editingId: null as string | null,
      size: 'M3' as HoleSize,
      kind: 'clearance' as HoleKind,
      depthMode: 'through' as const,
      depth: '10',
      depthTyped: false,
      depthTouched: false,
      diameter: String(HOLE_DEFAULT_DIAMETER_MM),
      diameterTyped: false,
      tap: 'none' as const,
      thread: 'none' as const,
      offsetMode: 'none' as const,
      offset: '2',
      drillPoint: 'flat' as const,
      reversed: false,
      placementMode: 'single' as const,
      spots,
      activeSpot: 0,
      placement,
      previewDrag: false,
      error: null as string | null,
    };
    set({ ...next, ...withArrows({ ...get(), ...next }) });
    get().syncPreview();
  },

  edit: (feature) => {
    if (feature.type !== 'solid.hole') return;
    const placement = placementOf(feature);
    if (!placement) return;
    activateTool('hole', 'Solid');
    const size = (feature.params.size as HoleSize) || 'M3';
    const kind = (feature.params.kind as HoleKind) || 'clearance';
    const depthMode = feature.params.depthMode === 'blind' ? 'blind' : 'through';
    const depth = asExprString((feature.params.depth as ExpressionInput | undefined) ?? String(holePreset(size, kind).defaultDepth));
    const tap: TapType = feature.params.tap === 'straight' || feature.params.tap === 'bottoming' ? feature.params.tap : 'none';
    const thread: ThreadChoice = feature.params.thread === 'coarse' || feature.params.thread === 'fine' ? feature.params.thread : 'none';
    const offsetMode: OffsetMode = feature.params.offsetMode === 'offset' ? 'offset' : 'none';
    const offset = asExprString((feature.params.offset as ExpressionInput | undefined) ?? '2');
    const drillPoint: DrillPoint = feature.params.drillPoint === '118' || feature.params.drillPoint === '135' ? feature.params.drillPoint : 'flat';
    const diameter = asExprString(
      (feature.params.diameter as ExpressionInput | undefined) ?? String(holePreset(size, kind).diameter),
    );
    const placementMode: HolePlacementMode = feature.params.placementMode === 'multiple' ? 'multiple' : 'single';
    const spots = spotsOf(feature, placement);
    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      deactivateTool('hole');
      set({
        active: false,
        editingId: null,
        placement: null,
        spots: [],
        arrow: null,
        diameterArrow: null,
        previewDrag: false,
        error: null,
      });
      resumeFeatureTip();
      return;
    }
    const next = {
      active: true,
      editingId: feature.id,
      size,
      kind,
      depthMode: depthMode as 'blind' | 'through',
      depth,
      depthTyped: false,
      depthTouched: true,
      diameter,
      diameterTyped: false,
      tap,
      thread,
      offsetMode,
      offset,
      drillPoint,
      reversed: feature.params.reversed === true,
      placementMode,
      spots,
      activeSpot: Math.max(0, spots.length - 1),
      placement: spots[spots.length - 1] ?? placement,
      previewDrag: false,
      error: null as string | null,
    };
    set({ ...next, ...withArrows({ ...get(), ...next }) });
    if (!(held && atTip)) get().syncPreview();
  },

  close: () => {
    const editing = get().editingId;
    deactivateTool('hole');
    if (editing) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ active: false, editingId: null, placement: null, spots: [], arrow: null, diameterArrow: null, previewDrag: false, error: null });
  },

  setSize: (size) => {
    const state = get();
    const preset = holePreset(size, state.kind);
    const explicit = explicitPresetDepth(size, state.kind);
    const applyDepth = explicit != null && !state.depthTouched;
    publish(set, get, {
      size,
      diameter: String(preset.diameter),
      diameterTyped: false,
      ...(applyDepth ? { depth: String(explicit), depthMode: 'blind' as const } : {}),
      error: null,
    });
  },

  setKind: (kind) => {
    publish(set, get, { kind, error: null });
  },

  setDepthMode: (depthMode) => {
    if (get().depthMode === depthMode) return;
    publish(set, get, { depthMode, error: null });
  },

  armDepth: () => set({ depthTyped: false, depthTouched: true }),

  armDiameter: () => set({ diameterTyped: false }),

  setDiameter: (diameter, source = 'drag') => {
    if (source === 'drag' && get().diameterTyped) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    publish(set, get, { diameter, diameterTyped: source === 'type', error: null });
  },

  setTap: (tap) => {
    const state = get();
    const thread: ThreadChoice = tap === 'none' ? 'none' : state.thread === 'none' ? 'coarse' : state.thread;
    const depthMode = tap === 'bottoming' ? 'blind' : state.depthMode;
    publish(set, get, { tap, thread, depthMode, error: null });
  },

  setThread: (thread) => {
    const state = get();
    const tap: TapType = thread === 'none' ? 'none' : state.tap === 'none' ? 'straight' : state.tap;
    publish(set, get, { thread, tap, error: null });
  },

  setOffsetMode: (offsetMode) => {
    const state = get();
    const offset = offsetMode === 'offset' && !(Number(state.offset) > 0) ? '2' : state.offset;
    publish(set, get, { offsetMode, offset, error: null });
  },

  setOffset: (offset, source = 'type') => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    publish(set, get, { offset, offsetMode: 'offset', error: null });
    void source;
  },

  setDrillPoint: (drillPoint) => {
    const state = get();
    const depthMode = drillPoint === 'flat' ? state.depthMode : 'blind';
    publish(set, get, { drillPoint, depthMode, error: null });
  },

  setPlacementMode: (placementMode) => {
    const state = get();
    if (state.placementMode === placementMode) return;
    const spots = placementMode === 'single' && state.spots.length > 1
      ? [state.spots[state.activeSpot] ?? state.spots[state.spots.length - 1]]
      : state.spots;
    publish(set, get, { placementMode, spots, activeSpot: 0, error: null });
  },

  setDepth: (depth, source = 'drag') => {
    if (source === 'drag' && get().depthTyped) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    publish(set, get, {
      depth,
      depthTyped: source === 'type',
      depthTouched: true,
      depthMode: source === 'drag' ? 'blind' : get().depthMode,
      error: null,
    });
  },

  toggleReversed: () => {
    publish(set, get, { reversed: !get().reversed, error: null });
  },

  placeOnFace: (face) => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const placement = facePlacement(face);
    const state = get();
    const spots = state.placementMode === 'multiple' ? [...state.spots, placement] : [placement];
    // Keep the host face out of the selection so its highlight does not cover the hole.
    useSelectionStore.getState().setFace(null);
    publish(set, get, { spots, activeSpot: spots.length - 1, placement, error: null });
  },

  placeOnSketchPoint: (sketchId, pointId, uv) => {
    const sketch = sketchById(useDocumentStore.getState().document, sketchId);
    const entity = sketch?.entities[pointId];
    if (!sketch || !entity || entity.kind !== 'point') {
      set({ error: 'Hole needs a sketch point.' });
      return;
    }
    const solved = sketch.solved[entity.id];
    const local: [number, number] = uv ?? (solved && solved.length >= 2 ? [solved[0], solved[1]] : [entity.x, entity.y]);
    const world = fromPlaneUv(local, sketch.plane, sketch.placement);
    const frame = frameVectors(sketch.plane, sketch.placement);
    const bodyId = sketch.host?.body ?? soleBodyId();
    if (!bodyId) {
      set({ error: 'Select a solid.' });
      return;
    }
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const placement: HolePlacement = {
      kind: 'sketchPoint',
      bodyId,
      at: [world.x, world.y, world.z],
      normal: [frame.normal.x, frame.normal.y, frame.normal.z],
      sketchId,
      pointId,
    };
    const state = get();
    const spots = state.placementMode === 'multiple' ? [...state.spots, placement] : [placement];
    publish(set, get, { spots, activeSpot: spots.length - 1, placement, error: null });
  },

  placeOnSketchCurve: (sketchId, lineId, t) => {
    const sketch = sketchById(useDocumentStore.getState().document, sketchId);
    const entity = sketch?.entities[lineId];
    if (!sketch || !entity || entity.kind !== 'line') {
      set({ error: 'Hole needs a sketch line.' });
      return;
    }
    const end = (id: string): [number, number] | null => {
      const solved = sketch.solved[id];
      if (solved && solved.length >= 2) return [solved[0], solved[1]];
      const point = sketch.entities[id];
      if (point?.kind === 'point') return [point.x, point.y];
      return null;
    };
    const a = end(entity.p1);
    const b = end(entity.p2);
    if (!a || !b) {
      set({ error: 'Hole needs a sketch line.' });
      return;
    }
    const clamped = Math.max(0, Math.min(1, t));
    const world = fromPlaneUv(
      [a[0] + (b[0] - a[0]) * clamped, a[1] + (b[1] - a[1]) * clamped],
      sketch.plane,
      sketch.placement,
    );
    const frame = frameVectors(sketch.plane, sketch.placement);
    const bodyId = sketch.host?.body ?? soleBodyId();
    if (!bodyId) {
      set({ error: 'Select a solid.' });
      return;
    }
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const placement: HolePlacement = {
      kind: 'onSketch',
      bodyId,
      at: [world.x, world.y, world.z],
      normal: [frame.normal.x, frame.normal.y, frame.normal.z],
      sketchId,
      lineId,
      t: clamped,
    };
    const state = get();
    const spots = state.placementMode === 'multiple' ? [...state.spots, placement] : [placement];
    publish(set, get, { spots, activeSpot: spots.length - 1, placement, error: null });
  },

  moveActive: (at) => {
    const state = get();
    if (state.spots.length === 0) return;
    const index = Math.min(state.activeSpot, state.spots.length - 1);
    const current = state.spots[index];
    const moved = { ...current, at: [at[0], at[1], at[2]] as Vec3 };
    const spots = state.spots.slice();
    spots[index] = moved;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    publish(set, get, { spots, activeSpot: index, placement: moved, error: null });
  },

  setPreviewDrag: (previewDrag) => {
    if (get().previewDrag === previewDrag) return;
    if (previewDrag && !useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    publish(set, get, { previewDrag });
  },

  syncPreview: () => {
    const state = get();
    if (state.previewDrag) return;
    if (!state.active || !state.placement) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    if (state.depthMode === 'blind') {
      try {
        const mm = lengthMm(state.depth || '0', parameterContext(useDocumentStore.getState().document));
        if (!(mm > 0)) {
          if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
          return;
        }
      } catch {
        if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
        return;
      }
    }
    const placement = state.placement;
    useKernelStore.getState().regeneratePreview(
      holePreviewDocument(useDocumentStore.getState().document, {
        size: state.size,
        kind: state.kind,
        depthMode: state.depthMode,
        depth: state.depthMode === 'blind' ? lengthText(state.depth) : undefined,
        diameter: lengthText(state.diameter),
        tap: state.tap,
        thread: state.thread,
        offsetMode: state.offsetMode,
        offset: state.offsetMode === 'offset' ? lengthText(state.offset) : undefined,
        drillPoint: state.drillPoint,
        reversed: state.reversed,
        placementMode: state.placementMode,
        spots: state.spots.map(spotRecord),
        body: placement.bodyId,
        placement: placement.kind,
        at: placement.at,
        normal: placement.normal,
        face: placement.kind === 'face' ? placement.ref : undefined,
        sketchId: placement.kind === 'face' ? undefined : placement.sketchId,
        pointId: placement.kind === 'sketchPoint' ? placement.pointId : undefined,
        lineId: placement.kind === 'onSketch' ? placement.lineId : undefined,
        t: placement.kind === 'onSketch' ? placement.t : undefined,
      }),
    );
  },

  commit: () => {
    const state = get();
    if (!state.placement) {
      set({ error: 'Click a face or a sketch point.' });
      return;
    }
    try {
      const diameter = lengthMm(state.diameter || '0', parameterContext(useDocumentStore.getState().document));
      if (!(diameter > 0)) {
        set({ error: 'Hole diameter must be greater than zero.' });
        return;
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (state.depthMode === 'blind') {
      try {
        const mm = lengthMm(state.depth || '0', parameterContext(useDocumentStore.getState().document));
        if (!(mm > 0)) {
          set({ error: 'Hole depth must be greater than zero.' });
          return;
        }
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    const placement = state.placement;
    const editingId = state.editingId;
    const shared = {
      size: state.size,
      kind: state.kind,
      depthMode: state.depthMode,
      reversed: state.reversed,
      body: placement.bodyId,
      placement: placement.kind,
      at: placement.at,
      normal: placement.normal,
      diameter: lengthText(state.diameter),
      tap: state.tap,
      thread: state.thread,
      offsetMode: state.offsetMode,
      drillPoint: state.drillPoint,
      placementMode: state.placementMode,
      spots: state.spots.map(spotRecord),
      ...(state.offsetMode === 'offset' ? { offset: lengthText(state.offset) } : {}),
      ...(state.depthMode === 'blind' ? { depth: lengthText(state.depth) } : {}),
      ...(placement.kind === 'face'
        ? { face: placement.ref }
        : placement.kind === 'sketchPoint'
          ? { sketchId: placement.sketchId, pointId: placement.pointId }
          : { sketchId: placement.sketchId, lineId: placement.lineId, t: placement.t }),
    };
    const nextParams: Record<string, unknown> = {
      size: state.size,
      kind: state.kind,
      depthMode: state.depthMode,
      diameter: toExpression(lengthText(state.diameter), 'length'),
      tap: state.tap,
      thread: state.thread,
      offsetMode: state.offsetMode,
      offset: state.offsetMode === 'offset' ? toExpression(lengthText(state.offset), 'length') : undefined,
      drillPoint: state.drillPoint,
      reversed: state.reversed,
      placementMode: state.placementMode,
      spots: state.spots.map(spotRecord),
      body: placement.bodyId,
      placement: placement.kind,
      at: placement.at,
      normal: placement.normal,
      depth: state.depthMode === 'blind' ? toExpression(lengthText(state.depth), 'length') : undefined,
      sketchId: placement.kind === 'face' ? undefined : placement.sketchId,
      pointId: placement.kind === 'sketchPoint' ? placement.pointId : undefined,
      lineId: placement.kind === 'onSketch' ? placement.lineId : undefined,
      t: placement.kind === 'onSketch' ? placement.t : undefined,
    };
    const refs: Record<string, Ref | Ref[]> = placement.kind === 'face' ? { face: placement.ref } : {};
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: { id: editingId, params: nextParams, refs },
          meta: { source: 'ui' as const, label: 'Edit Hole' },
        }
      : {
          type: 'solid.hole' as const,
          version: 1,
          params: shared,
          meta: { source: 'ui' as const, label: 'Hole' },
        };

    runAcceptedCommand(cmd, () => {
      useKernelStore.getState().holdPreview();
      deactivateTool('hole');
      set({ active: false, editingId: null, placement: null, spots: [], arrow: null, diameterArrow: null, previewDrag: false, error: null });
      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        activateTool('hole', 'Solid');
        set({
          active: true,
          editingId,
          size: state.size,
          kind: state.kind,
          depthMode: state.depthMode,
          depth: state.depth,
          depthTyped: state.depthTyped,
          depthTouched: state.depthTouched,
          diameter: state.diameter,
          diameterTyped: state.diameterTyped,
          tap: state.tap,
          thread: state.thread,
          offsetMode: state.offsetMode,
          offset: state.offset,
          drillPoint: state.drillPoint,
          reversed: state.reversed,
          placementMode: state.placementMode,
          spots: state.spots,
          activeSpot: state.activeSpot,
          placement: state.placement,
          arrow: state.arrow,
          diameterArrow: state.diameterArrow,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'hole',
  section: 'Solid',
  isActive: () => useHoleStore.getState().active || !!useHoleStore.getState().editingId,
  close: () => useHoleStore.getState().close(),
});
