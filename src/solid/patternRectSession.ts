import { create } from 'zustand';
import '../core/commands/coreCommands';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import { mintId } from '../core/document/edit';
import type { FeatureNode, GeomSignature } from '../core/document/types';
import { parameterContext } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import './patternRect';
import {
  patternRectFeatureRefs,
  type PatternAxisRef,
  type PatternFaceTarget,
  type PatternObjectType,
  type PatternOperation,
  type RectPatternDirection,
  type RectPatternSpacing,
} from './patternRect';
import { patternRectPreviewDocument } from './patternRectPreview';
import { evalPatternCount, stripAxisSignature } from './patternShared';

export type PatternRectMode = 'distance' | 'points' | 'first';
export type PatternRectStepType = 'total' | 'spacing';
export type PatternRectPickStep =
  | 'objects'
  | 'axis1'
  | 'axis2'
  | 'axis1Start'
  | 'axis1End'
  | 'axis2Start'
  | 'axis2End';

export type Vec3 = [number, number, number];

export interface PatternFaceSelection {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  at: Vec3;
  normal: Vec3;
  signature?: GeomSignature;
}

export interface PatternHoveredFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  at: Vec3;
}

export interface PatternHoveredEdge {
  bodyId: string;
  edgeName: string;
}

function stringIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function sameFacePick(a: PatternFaceSelection, b: PatternFaceSelection): boolean {
  if (a.bodyId !== b.bodyId) return false;
  if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
  if (a.faceName && b.faceName && a.faceName !== b.faceName) return false;
  return Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) < 1e-3;
}

function sameHoveredFace(a: PatternHoveredFace | null, b: PatternHoveredFace | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.bodyId !== b.bodyId) return false;
  if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
  if (a.faceName !== b.faceName) return false;
  return Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1], a.at[2] - b.at[2]) < 1e-3;
}

function matchPickToken(bodyId: string, faceName: string, at: Vec3): string | undefined {
  const solids = useKernelStore.getState().solids;
  const solid = solids.find((s) => s.bodyId === bodyId);
  if (!solid) return undefined;
  let bestToken: string | undefined;
  let bestDist = Infinity;
  for (const f of solid.faces) {
    if (faceName && f.faceName && f.faceName !== faceName) continue;
    const c = f.signature?.centroid;
    if (!c) continue;
    const d = Math.hypot(c[0] - at[0], c[1] - at[1], c[2] - at[2]);
    if (d < bestDist) {
      bestDist = d;
      bestToken = f.pickToken;
    }
  }
  return bestToken;
}

function toFaceTargets(faces: PatternFaceSelection[]): PatternFaceTarget[] {
  return faces.map((f) => ({
    body: f.bodyId,
    faceName: f.faceName,
    at: f.at,
    ...(f.signature ? { signature: f.signature } : {}),
  }));
}

function exprString(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && raw.trim()) return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return fallback;
}

function formatMm(v: number): string {
  const r = Math.round(v * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
}

/**
 * Projects all vertices of the currently selected bodies (or faces) onto unit axis `u`
 * measured from `origin`, returning `{ min, max, span }`.
 */
function selectionExtentsAlongAxis(
  state: Pick<PatternRectSession, 'type' | 'bodyIds' | 'faces'>,
  origin: Vec3,
  u: Vec3,
): { min: number; max: number; span: number } | null {
  const solids = useKernelStore.getState().solids;
  let min = Infinity;
  let max = -Infinity;

  const scanPositions = (positions: Float32Array) => {
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const t =
        (positions[i] - origin[0]) * u[0] +
        (positions[i + 1] - origin[1]) * u[1] +
        (positions[i + 2] - origin[2]) * u[2];
      if (t < min) min = t;
      if (t > max) max = t;
    }
  };

  if (state.type === 'bodies') {
    const picked = new Set(state.bodyIds);
    for (const solid of solids) {
      if (!picked.has(solid.bodyId)) continue;
      for (const face of solid.faces) {
        scanPositions(face.positions);
      }
    }
  } else {
    for (const f of state.faces) {
      const solid = solids.find((s) => s.bodyId === f.bodyId);
      const face = solid?.faces.find((sf) => sf.faceName === f.faceName);
      if (face) scanPositions(face.positions);
    }
  }

  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return { min, max, span: Math.max(0, max - min) };
}

/**
 * Computes the total translation from copy 0 to the last copy in "Between Points" mode.
 * Matches Sketch Rectangular Pattern: if the original sits at margin `ext.min` inside `start`,
 * the last copy lands at the same margin inside `end` (`deltaLast = L - ext.min - ext.max`),
 * so when the original starts at `start`, the last copy ends right at `end`.
 */
function betweenPointsDistance(
  state: Pick<PatternRectSession, 'type' | 'bodyIds' | 'faces'>,
  start: Vec3,
  end: Vec3,
): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const dz = end[2] - start[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-4) return 0;
  const u: Vec3 = [dx / len, dy / len, dz / len];
  const ext = selectionExtentsAlongAxis(state, start, u);
  if (!ext) return len;
  // When the original lies inside [start, end] (with tolerance), use symmetric-margin between-points.
  if (ext.min >= -0.5 && ext.max <= len + 0.5) {
    const deltaLast = len - ext.min - ext.max;
    if (Math.abs(deltaLast) > 1e-3) return deltaLast;
  }
  // Fallback when original is outside [start, end] or centered: fit span inside [start, end].
  return len > ext.span + 1e-3 ? len - ext.span : len;
}

interface PatternRectSession {
  active: boolean;
  editingId: string | null;
  mode: PatternRectMode;
  stepType: PatternRectStepType;
  type: PatternObjectType;
  pick: PatternRectPickStep;
  operation: PatternOperation;
  bodyIds: string[];
  faces: PatternFaceSelection[];
  axis1: PatternAxisRef;
  count1: string;
  distance1: string;
  spacingType1: RectPatternSpacing;
  directionType1: RectPatternDirection;
  axis2: PatternAxisRef | null;
  count2: string;
  distance2: string;
  spacingType2: RectPatternSpacing;
  directionType2: RectPatternDirection;
  axis1Start: Vec3 | null;
  axis1End: Vec3 | null;
  axis2Start: Vec3 | null;
  axis2End: Vec3 | null;
  snapIndicator: { kind: 'endpoint' | 'midpoint' | 'center'; point: Vec3; label?: string } | null;
  hoveredBodyId: string | null;
  hoveredFace: PatternHoveredFace | null;
  hoveredEdge: PatternHoveredEdge | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setMode: (mode: PatternRectMode) => void;
  setStepType: (stepType: PatternRectStepType) => void;
  setType: (type: PatternObjectType) => void;
  setPick: (pick: PatternRectPickStep) => void;
  setOperation: (operation: PatternOperation) => void;
  setAxis1: (axis: PatternAxisRef) => void;
  setAxis2: (axis: PatternAxisRef | null) => void;
  setCount1: (count: string) => void;
  setDistance1: (distance: string) => void;
  setSpacingType1: (spacingType: RectPatternSpacing) => void;
  setDirectionType1: (directionType: RectPatternDirection) => void;
  setCount2: (count: string) => void;
  setDistance2: (distance: string) => void;
  setSpacingType2: (spacingType: RectPatternSpacing) => void;
  setDirectionType2: (directionType: RectPatternDirection) => void;
  pickPoint: (pt: Vec3) => void;
  clearAxis1Points: () => void;
  clearAxis2Points: () => void;
  setSnapIndicator: (
    snap: { kind: 'endpoint' | 'midpoint' | 'center'; point: Vec3; label?: string } | null,
  ) => void;
  setHoveredBody: (bodyId: string | null) => void;
  setHoveredFace: (face: PatternHoveredFace | null) => void;
  setHoveredEdge: (edge: PatternHoveredEdge | null) => void;
  setError: (error: string | null) => void;
  toggleBodyPick: (bodyId: string) => void;
  toggleFacePick: (face: PatternFaceSelection) => void;
  clearObjects: () => void;
  syncPreview: () => void;
  commit: () => void;
}

function defaultState() {
  return {
    active: false,
    editingId: null as string | null,
    mode: 'distance' as PatternRectMode,
    stepType: 'total' as PatternRectStepType,
    type: 'bodies' as PatternObjectType,
    pick: 'objects' as PatternRectPickStep,
    operation: 'newBody' as PatternOperation,
    bodyIds: [] as string[],
    faces: [] as PatternFaceSelection[],
    axis1: { kind: 'datum', axis: 'x' } as PatternAxisRef,
    count1: '3',
    distance1: '30',
    spacingType1: 'extent' as RectPatternSpacing,
    directionType1: 'oneSide' as RectPatternDirection,
    axis2: null as PatternAxisRef | null,
    count2: '1',
    distance2: '0',
    spacingType2: 'extent' as RectPatternSpacing,
    directionType2: 'oneSide' as RectPatternDirection,
    axis1Start: null as Vec3 | null,
    axis1End: null as Vec3 | null,
    axis2Start: null as Vec3 | null,
    axis2End: null as Vec3 | null,
    snapIndicator: null as {
      kind: 'endpoint' | 'midpoint' | 'center';
      point: Vec3;
      label?: string;
    } | null,
    hoveredBodyId: null as string | null,
    hoveredFace: null as PatternHoveredFace | null,
    hoveredEdge: null as PatternHoveredEdge | null,
    error: null as string | null,
  };
}

export const usePatternRectStore = create<PatternRectSession>((set, get) => ({
  ...defaultState(),

  open: () => {
    if (get().editingId) {
      get().close();
    } else if (get().active) {
      return;
    }
    activateTool('patternRect3d', 'Solid');
    set({
      ...defaultState(),
      active: true,
    });
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
  },

  edit: (feature) => {
    activateTool('patternRect3d', 'Solid');
    const patternType: PatternObjectType = feature.params.type === 'faces' ? 'faces' : 'bodies';
    const operation: PatternOperation = feature.params.operation === 'join' ? 'join' : 'newBody';
    const bodyIds = patternType === 'bodies' ? stringIds(feature.params.bodies) : [];

    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      deactivateTool('patternRect3d');
      set(defaultState());
      resumeFeatureTip();
      return;
    }

    const rawFaces =
      patternType === 'faces' && Array.isArray(feature.params.faces)
        ? (feature.params.faces as { body?: string; faceName?: string; at?: Vec3 }[])
        : [];
    const faceRefs = Array.isArray(feature.refs.faces) ? feature.refs.faces : [];
    const faces: PatternFaceSelection[] = [];
    rawFaces.forEach((item, idx) => {
      if (!item?.body || !Array.isArray(item.at) || item.at.length !== 3) return;
      const refEntry = faceRefs[idx];
      const signature = refEntry && refEntry.kind === 'topo' ? refEntry.signature : undefined;
      faces.push({
        bodyId: item.body,
        faceName: item.faceName ?? '',
        pickToken: matchPickToken(item.body, item.faceName ?? '', item.at),
        at: [item.at[0], item.at[1], item.at[2]],
        normal: [0, 0, 1],
        ...(signature ? { signature } : {}),
      });
    });

    const axis1 =
      (feature.params.axis1 as PatternAxisRef | undefined) ?? ({ kind: 'datum', axis: 'x' } as PatternAxisRef);
    const axis2 = (feature.params.axis2 as PatternAxisRef | undefined) ?? null;
    const sp1: RectPatternSpacing = feature.params.spacingType1 === 'extent' ? 'extent' : 'spacing';
    const sp2: RectPatternSpacing = feature.params.spacingType2 === 'extent' ? 'extent' : 'spacing';

    set({
      ...defaultState(),
      active: true,
      editingId: feature.id,
      mode: 'distance',
      stepType: sp1 === 'extent' ? 'total' : 'spacing',
      type: patternType,
      pick: 'objects',
      operation,
      bodyIds,
      faces,
      axis1,
      count1: exprString(feature.params.count1, '3'),
      distance1: exprString(feature.params.distance1, '30'),
      spacingType1: sp1,
      directionType1: feature.params.directionType1 === 'symmetric' ? 'symmetric' : 'oneSide',
      axis2,
      count2: exprString(feature.params.count2, '1'),
      distance2: exprString(feature.params.distance2, '0'),
      spacingType2: sp2,
      directionType2: feature.params.directionType2 === 'symmetric' ? 'symmetric' : 'oneSide',
    });
    if (!(held && atTip)) get().syncPreview();
  },

  close: () => {
    const editingId = get().editingId;
    deactivateTool('patternRect3d');
    if (editingId) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    set(defaultState());
  },

  setMode: (mode) => {
    const s = get();
    if (s.mode === mode) return;
    const hasObjects = s.type === 'bodies' ? s.bodyIds.length > 0 : s.faces.length > 0;
    const spacingType: RectPatternSpacing =
      mode === 'points' ? 'extent' : mode === 'first' ? 'spacing' : s.stepType === 'total' ? 'extent' : 'spacing';
    set({
      mode,
      spacingType1: spacingType,
      spacingType2: spacingType,
      pick: mode === 'distance' ? 'objects' : hasObjects ? 'axis1Start' : 'objects',
      snapIndicator: null,
      hoveredBodyId: null,
      hoveredFace: null,
      hoveredEdge: null,
      error: null,
    });
    get().syncPreview();
  },

  setStepType: (stepType) => {
    const sp: RectPatternSpacing = stepType === 'total' ? 'extent' : 'spacing';
    set({ stepType, spacingType1: sp, spacingType2: sp, error: null });
    get().syncPreview();
  },

  setType: (type) => {
    if (get().type === type) return;
    set({
      type,
      pick: 'objects',
      operation: type === 'faces' ? 'join' : 'newBody',
      bodyIds: [],
      faces: [],
      hoveredBodyId: null,
      hoveredFace: null,
      hoveredEdge: null,
      error: null,
    });
    get().syncPreview();
  },

  setPick: (pick) =>
    set({
      pick,
      snapIndicator: null,
      hoveredBodyId: null,
      hoveredFace: null,
      hoveredEdge: null,
      error: null,
    }),

  setOperation: (operation) => {
    if (get().operation === operation) return;
    set({ operation, error: null });
    get().syncPreview();
  },

  setAxis1: (axis1) => {
    set({ axis1, error: null });
    get().syncPreview();
  },

  setAxis2: (axis2) => {
    set({ axis2, error: null });
    get().syncPreview();
  },

  setCount1: (count1) => {
    set({ count1, error: null });
    get().syncPreview();
  },

  setDistance1: (distance1) => {
    const s = get();
    // In First Point mode, typing a new spacing scales axis1End along the vector
    if (s.mode === 'first' && s.axis1Start && s.axis1End) {
      const n = Number(distance1);
      const dx = s.axis1End[0] - s.axis1Start[0];
      const dy = s.axis1End[1] - s.axis1Start[1];
      const dz = s.axis1End[2] - s.axis1Start[2];
      const len = Math.hypot(dx, dy, dz);
      if (Number.isFinite(n) && len > 1e-6) {
        const nextEnd: Vec3 = [
          s.axis1Start[0] + (dx / len) * Math.max(0, n),
          s.axis1Start[1] + (dy / len) * Math.max(0, n),
          s.axis1Start[2] + (dz / len) * Math.max(0, n),
        ];
        set({ distance1, axis1End: nextEnd, error: null });
        get().syncPreview();
        return;
      }
    }
    set({ distance1, error: null });
    get().syncPreview();
  },

  setSpacingType1: (spacingType1) => {
    set({ spacingType1, stepType: spacingType1 === 'extent' ? 'total' : 'spacing', error: null });
    get().syncPreview();
  },

  setDirectionType1: (directionType1) => {
    set({ directionType1, error: null });
    get().syncPreview();
  },

  setCount2: (count2) => {
    const s = get();
    const n = Number(count2);
    const shouldSeedDist = Number.isFinite(n) && n >= 2 && (Number(s.distance2) === 0 || !s.distance2.trim());
    set({
      count2,
      ...(shouldSeedDist && s.mode === 'distance' ? { distance2: '30' } : {}),
      error: null,
    });
    get().syncPreview();
  },

  setDistance2: (distance2) => {
    const s = get();
    const n = Number(distance2);
    const bumpCount =
      Number.isFinite(n) && Math.abs(n) > 1e-3 && (Number(s.count2) <= 1 || !s.count2.trim());
    if (s.mode === 'first' && s.axis2Start && s.axis2End) {
      const dx = s.axis2End[0] - s.axis2Start[0];
      const dy = s.axis2End[1] - s.axis2Start[1];
      const dz = s.axis2End[2] - s.axis2Start[2];
      const len = Math.hypot(dx, dy, dz);
      if (Number.isFinite(n) && len > 1e-6) {
        const nextEnd: Vec3 = [
          s.axis2Start[0] + (dx / len) * Math.max(0, n),
          s.axis2Start[1] + (dy / len) * Math.max(0, n),
          s.axis2Start[2] + (dz / len) * Math.max(0, n),
        ];
        set({
          distance2,
          axis2End: nextEnd,
          ...(bumpCount ? { count2: '2' } : {}),
          error: null,
        });
        get().syncPreview();
        return;
      }
    }
    set({ distance2, ...(bumpCount ? { count2: '2' } : {}), error: null });
    get().syncPreview();
  },

  setSpacingType2: (spacingType2) => {
    set({ spacingType2, error: null });
    get().syncPreview();
  },

  setDirectionType2: (directionType2) => {
    set({ directionType2, error: null });
    get().syncPreview();
  },

  pickPoint: (pt) => {
    const s = get();
    if (s.pick === 'axis1Start') {
      set({ axis1Start: pt, axis1End: null, pick: 'axis1End', error: null });
      return;
    }
    if (s.pick === 'axis1End' && s.axis1Start) {
      const len = Math.hypot(
        pt[0] - s.axis1Start[0],
        pt[1] - s.axis1Start[1],
        pt[2] - s.axis1Start[2],
      );
      if (len < 1e-4) {
        set({ error: 'Pick an end point away from the start point.' });
        return;
      }
      const dist = s.mode === 'points' ? betweenPointsDistance(s, s.axis1Start, pt) : len;
      const nextCount1 = Number(s.count1) < 2 ? '3' : s.count1;
      set({
        axis1End: pt,
        axis1: {
          kind: 'edge',
          body: s.bodyIds[0] || s.faces[0]?.bodyId || 'body_main',
          edgeName: 'picked_axis1',
          start: s.axis1Start,
          end: pt,
        },
        distance1: formatMm(dist),
        count1: nextCount1,
        spacingType1: s.mode === 'points' ? 'extent' : 'spacing',
        pick: 'objects',
        error: null,
      });
      get().syncPreview();
      return;
    }
    if (s.pick === 'axis2Start') {
      set({ axis2Start: pt, axis2End: null, pick: 'axis2End', error: null });
      return;
    }
    if (s.pick === 'axis2End' && s.axis2Start) {
      const len = Math.hypot(
        pt[0] - s.axis2Start[0],
        pt[1] - s.axis2Start[1],
        pt[2] - s.axis2Start[2],
      );
      if (len < 1e-4) {
        set({ error: 'Pick an end point away from the start point.' });
        return;
      }
      const dist = s.mode === 'points' ? betweenPointsDistance(s, s.axis2Start, pt) : len;
      const nextCount2 = Number(s.count2) < 2 ? '2' : s.count2;
      set({
        axis2End: pt,
        axis2: {
          kind: 'edge',
          body: s.bodyIds[0] || s.faces[0]?.bodyId || 'body_main',
          edgeName: 'picked_axis2',
          start: s.axis2Start,
          end: pt,
        },
        distance2: formatMm(dist),
        count2: nextCount2,
        spacingType2: s.mode === 'points' ? 'extent' : 'spacing',
        pick: 'objects',
        error: null,
      });
      get().syncPreview();
    }
  },

  clearAxis1Points: () => {
    set({
      axis1Start: null,
      axis1End: null,
      distance1: '0',
      pick: 'axis1Start',
      error: null,
    });
    get().syncPreview();
  },

  clearAxis2Points: () => {
    set({
      axis2Start: null,
      axis2End: null,
      axis2: null,
      count2: '1',
      distance2: '0',
      pick: 'axis2Start',
      error: null,
    });
    get().syncPreview();
  },

  setSnapIndicator: (snapIndicator) => set({ snapIndicator }),

  setHoveredBody: (hoveredBodyId) => {
    if (get().hoveredBodyId === hoveredBodyId) return;
    set({ hoveredBodyId });
  },

  setHoveredFace: (hoveredFace) => {
    if (sameHoveredFace(get().hoveredFace, hoveredFace)) return;
    set({ hoveredFace });
  },

  setHoveredEdge: (hoveredEdge) => {
    const cur = get().hoveredEdge;
    if (cur?.bodyId === hoveredEdge?.bodyId && cur?.edgeName === hoveredEdge?.edgeName) return;
    set({ hoveredEdge });
  },

  setError: (error) => set({ error }),

  toggleBodyPick: (bodyId) => {
    const { type, bodyIds } = get();
    if (type !== 'bodies') return;
    const next = bodyIds.includes(bodyId)
      ? bodyIds.filter((id) => id !== bodyId)
      : [...bodyIds, bodyId];
    set({ bodyIds: next, error: null });
    get().syncPreview();
  },

  toggleFacePick: (face) => {
    const { type, faces } = get();
    if (type !== 'faces') return;
    const exists = faces.some((f) => sameFacePick(f, face));
    const next = exists ? faces.filter((f) => !sameFacePick(f, face)) : [...faces, face];
    set({ faces: next, error: null });
    get().syncPreview();
  },

  clearObjects: () => {
    set({ bodyIds: [], faces: [], error: null });
    get().syncPreview();
  },

  syncPreview: () => {
    const s = get();
    // Bodies mode uses instant 60fps Three.js cloned preview in Viewport.tsx (0ms lag).
    // Faces mode runs B-Rep preview in the worker so bosses/holes appear live.
    if (!s.active || s.type !== 'faces' || s.faces.length === 0) {
      if (!useKernelStore.getState().previewCommitHeld) {
        useKernelStore.getState().clearPreview();
      }
      return;
    }
    const doc = useDocumentStore.getState().document;
    useKernelStore.getState().regeneratePreview(
      patternRectPreviewDocument(doc, {
        type: 'faces',
        bodies: [],
        faces: toFaceTargets(s.faces),
        axis1: s.axis1,
        count1: s.count1.trim() || '1',
        distance1: s.distance1.trim() || '0',
        spacingType1: s.spacingType1,
        directionType1: s.directionType1,
        ...(s.axis2 ? { axis2: s.axis2 } : {}),
        count2: s.count2.trim() || '1',
        distance2: s.distance2.trim() || '0',
        spacingType2: s.spacingType2,
        directionType2: s.directionType2,
        operation: s.operation,
      }),
    );
  },

  commit: () => {
    const state = get();
    const hasObjects = state.type === 'bodies' ? state.bodyIds.length > 0 : state.faces.length > 0;
    if (!hasObjects) {
      set({
        error:
          state.type === 'bodies'
            ? 'Select at least one body to pattern.'
            : 'Select at least one face to pattern.',
      });
      return;
    }

    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    const c1 = evalPatternCount(state.count1, ctx, 1);
    const c2 = evalPatternCount(state.count2, ctx, 1);
    if (c1 * c2 < 2) {
      set({ error: 'Set at least one direction quantity to 2 or more.' });
      return;
    }

    const faceTargets = state.type === 'faces' ? toFaceTargets(state.faces) : [];
    const params = {
      type: state.type,
      bodies: state.type === 'bodies' ? state.bodyIds : [],
      faces: faceTargets.map((f) => ({ body: f.body, faceName: f.faceName, at: f.at })),
      axis1: stripAxisSignature(state.axis1),
      count1: state.count1.trim() || '3',
      distance1: state.distance1.trim() || '30',
      spacingType1: state.spacingType1,
      directionType1: state.directionType1,
      ...(state.axis2 ? { axis2: stripAxisSignature(state.axis2) } : {}),
      count2: state.count2.trim() || '1',
      distance2: state.distance2.trim() || '0',
      spacingType2: state.spacingType2,
      directionType2: state.directionType2,
      operation: state.operation,
    };
    const refs = patternRectFeatureRefs(
      state.type,
      state.type === 'bodies' ? state.bodyIds : [],
      faceTargets,
      state.axis1,
      state.axis2 ?? undefined,
    );

    const editingId = state.editingId;
    const existingOutputs = editingId
      ? doc.features.find((f) => f.id === editingId)?.outputs?.bodies ?? []
      : [];
    const sourceCount =
      state.type === 'bodies' ? state.bodyIds.length : new Set(faceTargets.map((f) => f.body)).size;
    const outputCount = state.operation === 'newBody' ? sourceCount * (c1 * c2 - 1) : 0;
    const outputBodies =
      outputCount > 0
        ? Array.from({ length: outputCount }, (_, idx) => existingOutputs[idx] || mintId('body_'))
        : [];

    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: {
            id: editingId,
            params,
            refs,
            outputs: { bodies: outputBodies },
          },
          meta: { source: 'ui' as const, label: 'Edit Rectangular Pattern' },
        }
      : {
          type: 'solid.patternRect' as const,
          version: 1,
          params: {
            ...params,
            ...(outputBodies.length > 0 ? { outputBodies } : {}),
          },
          meta: { source: 'ui' as const, label: 'Rectangular Pattern' },
        };

    const snapshot = { ...state };
    runAcceptedCommand(
      cmd,
      () => {
        if (useKernelStore.getState().previewSolids?.length) {
          useKernelStore.getState().holdPreview();
        } else {
          useKernelStore.getState().clearPreview();
        }
        deactivateTool('patternRect3d');
        set(defaultState());
        try {
          useDocumentStore.getState().dispatch(cmd);
          if (editingId) resumeFeatureTip();
        } catch (err) {
          useKernelStore.setState({ previewCommitHeld: false });
          activateTool('patternRect3d', 'Solid');
          set({
            ...snapshot,
            active: true,
            hoveredBodyId: null,
            hoveredFace: null,
            hoveredEdge: null,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
      (message) => set({ error: message }),
    );
  },
}));

registerToolSession({
  id: 'patternRect3d',
  section: 'Solid',
  isActive: () => usePatternRectStore.getState().active || !!usePatternRectStore.getState().editingId,
  close: () => usePatternRectStore.getState().close(),
});
