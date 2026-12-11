import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { FeatureNode } from '../core/document/types';
import {
  asExprString,
  type ExpressionInput,
  parameterContext,
  toExpression,
  userLengthMm,
} from '../core/expressions/parameters';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { bodyIdsOf, pickedFacesOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import type { SnapKind } from '../sketch/snaps';
import type { ScaleAnchor, ScaleMode } from './scale';

export interface ScaleSnapHover {
  point: [number, number, number];
  kind: SnapKind;
}

export type ScalePickStep = 'bodies' | 'anchorPoint' | 'refFace' | 'snapTarget';

export interface ScaleRefFace {
  bodyId: string;
  faceName: string;
  point: [number, number, number];
  normal: [number, number, number];
  /** Signed distance along `normal` from the start point to `point` (mm). */
  baseDist: number;
}

export interface ScaleArrowSpec {
  id: number;
  origin: [number, number, number];
  direction: [number, number, number];
  normal: [number, number, number];
  travel: number;
  /** Extent used to map arrow drag distance to scale factor. */
  baseExtent: number;
  kind: 'factor' | 'distance' | 'sx' | 'sy' | 'sz';
  color?: string;
  hotColor?: string;
}

export interface ScaleHoldTransform {
  bodies: string[];
  sx: number;
  sy: number;
  sz: number;
  anchorPt: [number, number, number];
  startGeneration: number;
}

interface ScaleSession {
  active: boolean;
  editingId: string | null;
  pickStep: ScalePickStep;
  bodies: string[];
  hoveredBodyId: string | null;
  mode: ScaleMode;
  factor: string;
  sx: string;
  sy: string;
  sz: string;
  anchor: ScaleAnchor;
  anchorPoint: [number, number, number] | null;
  refFace: ScaleRefFace | null;
  hoveredFace: { bodyId: string; faceName: string; pickToken?: string } | null;
  deltaDistance: string;
  hoveredSnap: ScaleSnapHover | null;
  dragging: boolean;
  holdingTransform: ScaleHoldTransform | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: (options?: { keepRollback?: boolean }) => void;
  setPickStep: (step: ScalePickStep) => void;
  toggleBody: (bodyId: string) => void;
  setBodies: (bodies: string[]) => void;
  clearBodies: () => void;
  setHoveredBody: (bodyId: string | null) => void;
  setHoveredFace: (face: { bodyId: string; faceName: string; pickToken?: string } | null) => void;
  setMode: (mode: ScaleMode) => void;
  setFactor: (val: string, source?: 'type' | 'drag') => void;
  setAxisFactor: (axis: 'sx' | 'sy' | 'sz', val: string, source?: 'type' | 'drag') => void;
  setAnchor: (anchor: ScaleAnchor) => void;
  setAnchorPoint: (pt: [number, number, number]) => void;
  clearAnchorPoint: () => void;
  setRefFace: (face: {
    bodyId: string;
    faceName: string;
    point: [number, number, number];
    normal: [number, number, number];
  }) => void;
  clearRefFace: () => void;
  setDeltaDistance: (val: string, source?: 'type' | 'drag') => void;
  snapRefFaceToPoint: (targetPt: [number, number, number]) => void;
  setHoveredSnap: (snap: ScaleSnapHover | null) => void;
  setDragging: (dragging: boolean) => void;
  commit: () => Promise<void>;
}

let previewTimer: ReturnType<typeof setTimeout> | null = null;

function clearPreviewTimer() {
  if (previewTimer !== null) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export type ScaleSolidLike = {
  bodyId?: string;
  faces: readonly { positions: Float32Array }[];
};

/** Combined bounding box of the selected bodies (or null if none found). */
export function selectedBodiesBbox(
  bodyIds: string[],
  solids: readonly ScaleSolidLike[],
): { min: [number, number, number]; max: [number, number, number] } | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let found = false;
  for (const solid of solids) {
    if (!solid.bodyId || !bodyIds.includes(solid.bodyId)) continue;
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i];
        const y = pos[i + 1];
        const z = pos[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
        found = true;
      }
    }
  }
  if (!found) return null;
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

/** Resolve the 3D start point (anchor) for scaling. */
export function resolveScaleAnchorPoint(
  state: Pick<ScaleSession, 'anchor' | 'anchorPoint' | 'bodies'>,
  solids: readonly ScaleSolidLike[],
): [number, number, number] {
  if (state.anchor === 'origin') return [0, 0, 0];
  if (state.anchor === 'point' && state.anchorPoint) return state.anchorPoint;
  const box = selectedBodiesBbox(state.bodies, solids);
  if (!box) return [0, 0, 0];
  return [
    (box.min[0] + box.max[0]) * 0.5,
    (box.min[1] + box.max[1]) * 0.5,
    (box.min[2] + box.max[2]) * 0.5,
  ];
}

/** Compute all 3D drag arrow placements for the active Scale session. */
export function computeScaleArrowSpecs(
  state: Pick<
    ScaleSession,
    'active' | 'bodies' | 'mode' | 'factor' | 'sx' | 'sy' | 'sz' | 'anchor' | 'anchorPoint' | 'refFace' | 'deltaDistance'
  >,
  solids: readonly ScaleSolidLike[],
): ScaleArrowSpec[] {
  if (!state.active || state.bodies.length === 0) return [];
  const [sx, sy, sz] = resolveScaleFactors(state);
  const anchorPt = resolveScaleAnchorPoint(state, solids);

  if (state.refFace) {
    const rf = state.refFace;
    const delta = parseSignedMm(state.deltaDistance);
    // Keep the arrow riding on the scaled face laterally while keeping its base plane exact along rf.normal.
    const scaledPt: [number, number, number] = [
      anchorPt[0] + sx * (rf.point[0] - anchorPt[0]),
      anchorPt[1] + sy * (rf.point[1] - anchorPt[1]),
      anchorPt[2] + sz * (rf.point[2] - anchorPt[2]),
    ];
    const shiftAlongN =
      (scaledPt[0] - rf.point[0]) * rf.normal[0] +
      (scaledPt[1] - rf.point[1]) * rf.normal[1] +
      (scaledPt[2] - rf.point[2]) * rf.normal[2];
    const origin: [number, number, number] = [
      scaledPt[0] - shiftAlongN * rf.normal[0],
      scaledPt[1] - shiftAlongN * rf.normal[1],
      scaledPt[2] - shiftAlongN * rf.normal[2],
    ];
    return [
      {
        id: 1,
        origin,
        direction: rf.normal,
        normal: rf.normal,
        travel: delta,
        baseExtent: Math.max(1, Math.abs(rf.baseDist)),
        kind: 'distance',
      },
    ];
  }

  const box = selectedBodiesBbox(state.bodies, solids);
  if (!box) return [];
  const rawCx = (box.min[0] + box.max[0]) * 0.5;
  const rawCy = (box.min[1] + box.max[1]) * 0.5;
  const rawCz = (box.min[2] + box.max[2]) * 0.5;
  const scaledCx = anchorPt[0] + sx * (rawCx - anchorPt[0]);
  const scaledCy = anchorPt[1] + sy * (rawCy - anchorPt[1]);
  const scaledCz = anchorPt[2] + sz * (rawCz - anchorPt[2]);

  if (state.mode === 'nonUniform') {
    const axes: Array<{
      id: number;
      idx: 0 | 1 | 2;
      kind: 'sx' | 'sy' | 'sz';
      scale: number;
      color: string;
      hotColor: string;
    }> = [
      { id: 1, idx: 0, kind: 'sx', scale: sx, color: '#ef4444', hotColor: '#f87171' },
      { id: 2, idx: 1, kind: 'sy', scale: sy, color: '#22c55e', hotColor: '#4ade80' },
      { id: 3, idx: 2, kind: 'sz', scale: sz, color: '#3b82f6', hotColor: '#60a5fa' },
    ];
    const centers: [number, number, number] = [scaledCx, scaledCy, scaledCz];
    return axes.map(({ id, idx, kind, scale, color, hotColor }) => {
      const posDist = box.max[idx] - anchorPt[idx];
      const negDist = anchorPt[idx] - box.min[idx];
      const dirSign = posDist >= negDist ? 1 : -1;
      const faceDist = Math.max(posDist, negDist);
      const baseExtent = Math.max(1, faceDist);
      const origin: [number, number, number] = [centers[0], centers[1], centers[2]];
      origin[idx] = dirSign > 0 ? box.max[idx] : box.min[idx];
      const direction: [number, number, number] = [0, 0, 0];
      direction[idx] = dirSign;
      return {
        id,
        origin,
        direction,
        normal: direction,
        travel: (scale - 1) * baseExtent,
        baseExtent,
        kind,
        color,
        hotColor,
      };
    });
  }

  const posZ = box.max[2] - anchorPt[2];
  const negZ = anchorPt[2] - box.min[2];
  const dirZ = posZ >= negZ ? 1 : -1;
  const baseZ = Math.max(1, Math.max(posZ, negZ));
  const dirVec: [number, number, number] = [0, 0, dirZ];
  return [
    {
      id: 1,
      origin: [scaledCx, scaledCy, dirZ > 0 ? box.max[2] : box.min[2]],
      direction: dirVec,
      normal: dirVec,
      travel: (sz - 1) * baseZ,
      baseExtent: baseZ,
      kind: 'factor',
    },
  ];
}

/** Compute the primary 3D drag arrow placement for the active Scale session. */
export function computeScaleArrowSpec(
  state: Pick<
    ScaleSession,
    'active' | 'bodies' | 'mode' | 'factor' | 'sx' | 'sy' | 'sz' | 'anchor' | 'anchorPoint' | 'refFace' | 'deltaDistance'
  >,
  solids: readonly ScaleSolidLike[],
): ScaleArrowSpec | null {
  return computeScaleArrowSpecs(state, solids)[0] ?? null;
}

function parseSignedMm(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const num = Number(trimmed);
  if (Number.isFinite(num)) return num;
  try {
    const v = userLengthMm(trimmed, parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

function dominantAxis(normal: [number, number, number]): 'sx' | 'sy' | 'sz' | null {
  const ax = Math.abs(normal[0]);
  const ay = Math.abs(normal[1]);
  const az = Math.abs(normal[2]);
  if (ax > 0.98) return 'sx';
  if (ay > 0.98) return 'sy';
  if (az > 0.98) return 'sz';
  return null;
}

/** Resolve [sx, sy, sz] numeric scale factors for live 60fps preview. */
export function resolveScaleFactors(
  state: Pick<ScaleSession, 'mode' | 'factor' | 'sx' | 'sy' | 'sz'>,
): [number, number, number] {
  if (state.mode === 'nonUniform') {
    const sx = Number(state.sx);
    const sy = Number(state.sy);
    const sz = Number(state.sz);
    return [
      Number.isFinite(sx) && sx > 1e-3 ? sx : 1,
      Number.isFinite(sy) && sy > 1e-3 ? sy : 1,
      Number.isFinite(sz) && sz > 1e-3 ? sz : 1,
    ];
  }
  const f = Number(state.factor);
  const valid = Number.isFinite(f) && f > 1e-3 ? f : 1;
  return [valid, valid, valid];
}

function schedulePreview(_state: ScaleSession, _immediate = false) {
  // Live scaling is rendered synchronously at 60fps via an exact affine Three.js matrix transform
  // on solidGroupRef/edgeRef/curveOutlineRef in Viewport.tsx; commit() runs the real NURBS solid.scale.
  clearPreviewTimer();
}

export const useScaleStore = create<ScaleSession>((set, get) => ({
  active: false,
  editingId: null,
  pickStep: 'bodies',
  bodies: [],
  hoveredBodyId: null,
  mode: 'uniform',
  factor: '1',
  sx: '1',
  sy: '1',
  sz: '1',
  anchor: 'center',
  anchorPoint: null,
  refFace: null,
  hoveredFace: null,
  deltaDistance: '0',
  hoveredSnap: null,
  dragging: false,
  holdingTransform: null,
  error: null,

  open: () => {
    if (get().editingId) get().close();
    else if (get().active) return;

    activateTool('scale', 'Solid');
    const selItems = useSelectionStore.getState().items;
    const preSet = new Set<string>();
    for (const id of bodyIdsOf(selItems)) preSet.add(id);
    for (const pf of pickedFacesOf(selItems)) preSet.add(pf.bodyId);
    const solids = useKernelStore.getState().solids;
    const initialBodies = [...preSet].filter((id) => solids.some((s) => s.bodyId === id));
    set({
      active: true,
      editingId: null,
      pickStep: 'bodies',
      bodies: initialBodies,
      hoveredBodyId: null,
      mode: 'uniform',
      factor: '1',
      sx: '1',
      sy: '1',
      sz: '1',
      anchor: 'center',
      anchorPoint: null,
      refFace: null,
      hoveredFace: null,
      deltaDistance: '0',
      hoveredSnap: null,
      dragging: false,
      holdingTransform: null,
      error: null,
    });
  },

  edit: (feature) => {
    if (feature.type !== 'solid.scale') return;
    if (get().active) get().close({ keepRollback: true });
    activateTool('scale', 'Solid');
    rollBeforeFeature(feature.id);
    const rawBodies = Array.isArray(feature.params.bodies)
      ? (feature.params.bodies as unknown[]).filter((b): b is string => typeof b === 'string')
      : [];
    const mode: ScaleMode = feature.params.mode === 'nonUniform' ? 'nonUniform' : 'uniform';
    const anchor: ScaleAnchor =
      feature.params.anchor === 'origin'
        ? 'origin'
        : feature.params.anchor === 'point'
          ? 'point'
          : 'center';
    const anchorPoint =
      anchor === 'point' &&
      Array.isArray(feature.params.point) &&
      feature.params.point.length === 3
        ? (feature.params.point as [number, number, number])
        : null;
    set({
      active: true,
      editingId: feature.id,
      pickStep: 'bodies',
      bodies: rawBodies,
      hoveredBodyId: null,
      mode,
      factor: asExprString((feature.params.factor as ExpressionInput | undefined) ?? '1'),
      sx: asExprString((feature.params.sx as ExpressionInput | undefined) ?? '1'),
      sy: asExprString((feature.params.sy as ExpressionInput | undefined) ?? '1'),
      sz: asExprString((feature.params.sz as ExpressionInput | undefined) ?? '1'),
      anchor,
      anchorPoint,
      refFace: null,
      hoveredFace: null,
      deltaDistance: '0',
      hoveredSnap: null,
      dragging: false,
      holdingTransform: null,
      error: null,
    });
    schedulePreview(get());
  },

  close: (options) => {
    clearPreviewTimer();
    const wasEditing = get().editingId !== null;
    useKernelStore.getState().clearPreview();
    if (get().active) deactivateTool('scale');
    set({
      active: false,
      editingId: null,
      pickStep: 'bodies',
      bodies: [],
      hoveredBodyId: null,
      anchorPoint: null,
      refFace: null,
      hoveredFace: null,
      deltaDistance: '0',
      hoveredSnap: null,
      dragging: false,
      holdingTransform: null,
      error: null,
    });
    if (wasEditing && !options?.keepRollback) {
      resumeFeatureTip();
    }
  },

  setPickStep: (pickStep) => {
    if (pickStep === 'anchorPoint') {
      // Reset scale back to 1 when entering point-pick mode so the user always picks on the true unscaled body.
      set({
        pickStep,
        factor: '1',
        sx: '1',
        sy: '1',
        sz: '1',
        deltaDistance: '0',
        hoveredBodyId: null,
        hoveredFace: null,
        hoveredSnap: null,
        error: null,
      });
      return;
    }
    set({ pickStep, hoveredBodyId: null, hoveredFace: null, hoveredSnap: null, error: null });
  },

  toggleBody: (bodyId) => {
    const prev = get().bodies;
    const bodies = prev.includes(bodyId) ? prev.filter((id) => id !== bodyId) : [...prev, bodyId];
    set({ bodies, error: null });
    schedulePreview(get());
  },

  setBodies: (bodies) => {
    set({ bodies: [...new Set(bodies)], error: null });
    schedulePreview(get());
  },

  clearBodies: () => {
    set({ bodies: [], refFace: null, deltaDistance: '0', error: null });
    schedulePreview(get());
  },

  setHoveredBody: (hoveredBodyId) => {
    if (get().hoveredBodyId === hoveredBodyId) return;
    set({ hoveredBodyId });
  },

  setHoveredFace: (hoveredFace) => {
    const cur = get().hoveredFace;
    if (
      cur?.bodyId === hoveredFace?.bodyId &&
      cur?.faceName === hoveredFace?.faceName &&
      cur?.pickToken === hoveredFace?.pickToken
    ) {
      return;
    }
    set({ hoveredFace });
  },

  setMode: (mode) => {
    set({ mode, error: null });
    schedulePreview(get());
  },

  setFactor: (factor, source = 'type') => {
    const rf = get().refFace;
    let deltaDistance = get().deltaDistance;
    if (rf) {
      const f = Number(factor);
      if (Number.isFinite(f) && f > 0) {
        deltaDistance = String(round3((f - 1) * rf.baseDist));
      }
    }
    set({ factor, deltaDistance, error: null });
    schedulePreview(get(), source === 'drag');
  },

  setAxisFactor: (axis, val, source = 'type') => {
    const rf = get().refFace;
    let deltaDistance = get().deltaDistance;
    if (rf && get().mode === 'nonUniform' && dominantAxis(rf.normal) === axis) {
      const f = Number(val);
      if (Number.isFinite(f) && f > 0) {
        deltaDistance = String(round3((f - 1) * rf.baseDist));
      }
    }
    set({ [axis]: val, deltaDistance, error: null } as Partial<ScaleSession>);
    schedulePreview(get(), source === 'drag');
  },

  setAnchor: (anchor) => {
    const nextPickStep: ScalePickStep = anchor === 'point' ? 'anchorPoint' : 'bodies';
    if (anchor === 'point') {
      // Reset scale to 1 when switching to Point origin so the user picks on the unscaled body.
      set({
        anchor,
        pickStep: nextPickStep,
        factor: '1',
        sx: '1',
        sy: '1',
        sz: '1',
        deltaDistance: '0',
        hoveredBodyId: null,
        hoveredFace: null,
        hoveredSnap: null,
        error: null,
      });
      schedulePreview(get());
      return;
    }
    set({ anchor, pickStep: nextPickStep, error: null });
    // Recompute refFace baseDist if a reference face is active
    const rf = get().refFace;
    if (rf) {
      const anchorPt = resolveScaleAnchorPoint(get(), useKernelStore.getState().solids);
      const baseDist =
        (rf.point[0] - anchorPt[0]) * rf.normal[0] +
        (rf.point[1] - anchorPt[1]) * rf.normal[1] +
        (rf.point[2] - anchorPt[2]) * rf.normal[2];
      if (Math.abs(baseDist) >= 1e-4) {
        set({ refFace: { ...rf, baseDist } });
      }
    }
    schedulePreview(get());
  },

  setAnchorPoint: (pt) => {
    const state = get();
    const rounded: [number, number, number] = [round3(pt[0]), round3(pt[1]), round3(pt[2])];
    const rf = state.refFace;
    let nextRefFace = rf;
    let nextFactor = state.factor;
    if (rf) {
      const baseDist =
        (rf.point[0] - rounded[0]) * rf.normal[0] +
        (rf.point[1] - rounded[1]) * rf.normal[1] +
        (rf.point[2] - rounded[2]) * rf.normal[2];
      if (Math.abs(baseDist) >= 1e-4) {
        nextRefFace = { ...rf, baseDist };
        const deltaMm = parseSignedMm(state.deltaDistance);
        const s = (baseDist + deltaMm) / baseDist;
        if (Number.isFinite(s) && s > 0.005) {
          nextFactor = String(round4(s));
        }
      } else {
        nextRefFace = null;
      }
    }
    set({
      anchor: 'point',
      anchorPoint: rounded,
      refFace: nextRefFace,
      factor: nextFactor,
      pickStep: nextRefFace ? 'snapTarget' : 'bodies',
      hoveredSnap: null,
      hoveredFace: null,
      error: null,
    });
    schedulePreview(get());
  },

  clearAnchorPoint: () => {
    set({ anchor: 'center', anchorPoint: null, pickStep: 'bodies', error: null });
    schedulePreview(get());
  },

  setRefFace: (face) => {
    const state = get();
    const solids = useKernelStore.getState().solids;
    const nextBodies = state.bodies.length > 0 ? state.bodies : [face.bodyId];
    const anchorPt = resolveScaleAnchorPoint({ ...state, bodies: nextBodies }, solids);
    const baseDist =
      (face.point[0] - anchorPt[0]) * face.normal[0] +
      (face.point[1] - anchorPt[1]) * face.normal[1] +
      (face.point[2] - anchorPt[2]) * face.normal[2];
    if (Math.abs(baseDist) < 1e-4) {
      set({
        error: 'Reference face passes through the start point. Pick another face or move the start point.',
      });
      return;
    }
    const axis = state.mode === 'nonUniform' ? dominantAxis(face.normal) : null;
    const rawScale = axis ? Number(state[axis]) : Number(state.factor);
    const curDelta = Number.isFinite(rawScale) && rawScale > 0 ? round3((rawScale - 1) * baseDist) : 0;
    set({
      bodies: nextBodies,
      refFace: { ...face, baseDist },
      deltaDistance: String(curDelta),
      pickStep: 'snapTarget',
      hoveredFace: null,
      hoveredSnap: null,
      error: null,
    });
  },

  clearRefFace: () => {
    set({
      refFace: null,
      hoveredFace: null,
      deltaDistance: '0',
      pickStep: 'bodies',
      hoveredSnap: null,
      error: null,
    });
  },

  setDeltaDistance: (val, source = 'type') => {
    const state = get();
    const rf = state.refFace;
    if (!rf) {
      set({ deltaDistance: val });
      return;
    }
    const deltaMm = parseSignedMm(val);
    const scale = (rf.baseDist + deltaMm) / rf.baseDist;
    if (!Number.isFinite(scale) || scale <= 0.005) {
      set({
        deltaDistance: val,
        error: 'Distance collapses body past the start point.',
      });
      return;
    }
    const scaleStr = String(round4(scale));
    const axis = state.mode === 'nonUniform' ? dominantAxis(rf.normal) : null;
    if (axis) {
      set({
        deltaDistance: val,
        [axis]: scaleStr,
        error: null,
      } as Partial<ScaleSession>);
    } else {
      set({
        deltaDistance: val,
        factor: scaleStr,
        error: null,
      });
    }
    schedulePreview(get(), source === 'drag');
  },

  snapRefFaceToPoint: (targetPt) => {
    const rf = get().refFace;
    if (!rf) return;
    const deltaMm =
      (targetPt[0] - rf.point[0]) * rf.normal[0] +
      (targetPt[1] - rf.point[1]) * rf.normal[1] +
      (targetPt[2] - rf.point[2]) * rf.normal[2];
    get().setDeltaDistance(String(round3(deltaMm)), 'drag');
    // Keep snapTarget active so clicking another face/point immediately re-snaps without selecting that body!
    set({ hoveredSnap: null });
  },

  setHoveredSnap: (hoveredSnap) => {
    const cur = get().hoveredSnap;
    if (
      cur &&
      hoveredSnap &&
      cur.kind === hoveredSnap.kind &&
      Math.hypot(
        cur.point[0] - hoveredSnap.point[0],
        cur.point[1] - hoveredSnap.point[1],
        cur.point[2] - hoveredSnap.point[2],
      ) < 1e-4
    ) {
      return;
    }
    if (!cur && !hoveredSnap) return;
    set({ hoveredSnap });
  },

  setDragging: (dragging) => set({ dragging }),

  commit: async () => {
    const s = get();
    if (!s.active) return;
    if (s.bodies.length === 0) {
      set({ error: 'Select at least one body to scale.' });
      return;
    }
    const factorExpr = s.factor.trim() || '1';
    const sxExpr = s.sx.trim() || '1';
    const syExpr = s.sy.trim() || '1';
    const szExpr = s.sz.trim() || '1';
    clearPreviewTimer();

    const editingId = s.editingId;
    const pointParam = s.anchor === 'point' && s.anchorPoint ? { point: s.anchorPoint } : {};
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1 as const,
          params: {
            id: editingId,
            params: {
              bodies: s.bodies,
              mode: s.mode,
              factor: toExpression(factorExpr, 'scalar'),
              sx: toExpression(sxExpr, 'scalar'),
              sy: toExpression(syExpr, 'scalar'),
              sz: toExpression(szExpr, 'scalar'),
              anchor: s.anchor,
              ...pointParam,
            },
          },
          meta: { source: 'ui' as const, label: 'Edit Scale' },
        }
      : {
          type: 'solid.scale' as const,
          version: 1 as const,
          params: {
            bodies: s.bodies,
            mode: s.mode,
            factor: factorExpr,
            sx: sxExpr,
            sy: syExpr,
            sz: szExpr,
            anchor: s.anchor,
            ...pointParam,
          },
          meta: { source: 'ui' as const, label: 'Scale' },
        };

    runAcceptedCommand(
      cmd,
      () => {
        const [sx, sy, sz] = resolveScaleFactors(s);
        const isIdentity = Math.abs(sx - 1) < 1e-5 && Math.abs(sy - 1) < 1e-5 && Math.abs(sz - 1) < 1e-5;
        const kernelState = useKernelStore.getState();
        const hold: ScaleHoldTransform | null = isIdentity
          ? null
          : {
              bodies: s.bodies.slice(),
              sx,
              sy,
              sz,
              anchorPt: resolveScaleAnchorPoint(s, kernelState.solids),
              startGeneration: kernelState.generation,
            };
        deactivateTool('scale');
        set({
          active: false,
          editingId: null,
          pickStep: 'bodies',
          bodies: [],
          hoveredBodyId: null,
          anchorPoint: null,
          refFace: null,
          deltaDistance: '0',
          hoveredSnap: null,
          dragging: false,
          holdingTransform: hold,
          error: null,
        });
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      },
      (msg) => {
        set({ error: msg });
      },
    );
  },
}));

registerToolSession({
  id: 'scale',
  section: 'Solid',
  isActive: () => useScaleStore.getState().active,
  close: () => useScaleStore.getState().close(),
});

// Release the held 60fps scale matrix the instant the committed NURBS B-Rep rebuild arrives.
useKernelStore.subscribe((state) => {
  const hold = useScaleStore.getState().holdingTransform;
  if (!hold) return;
  if (state.generation > hold.startGeneration && state.status !== 'regenerating') {
    useScaleStore.setState({ holdingTransform: null });
  }
});
