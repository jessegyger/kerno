import { create } from 'zustand';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import { runAcceptedCommand } from '../kernel/commitGate';
import { type DocumentModel, FeatureNode } from '../core/document/types';
import {
  angleDeg,
  asExprString,
  type ExpressionInput,
  parameterContext,
  toExpression,
} from '../core/expressions/parameters';
import { isParametricExpr } from '../sketch/model';
import type { TopoRef } from '../core/naming/topoRef';
import {
  PickedFace,
  pickedFaceOf,
  regionKeysOf,
  useSelectionStore,
} from '../session/selection';
import {
  activateTool,
  deactivateTool,
  registerToolSession,
} from '../session/toolCoordinator';
import {
  documentLoops,
  documentLoopsForEdit,
  interiorPoint,
  loopLineKey,
  pointInRegion,
} from '../sketch/loops';
import { useSketchStore } from '../sketch/store';
import { type ExtrudeProfile, lastSolidBodyId } from './extrude';
import {
  inferRevolveOperation,
  type RevolveAxisRef,
  type RevolveOperation,
  type RevolveSpan,
  revolveSweepRange,
  type Vec3,
} from './revolveMath';
import './revolve';

export type RevolvePickStep = 'profiles' | 'axis';

export interface RevolveHoveredEdge {
  bodyId: string;
  edgeName: string;
  start: Vec3;
  end: Vec3;
}

export interface RevolveHoveredSketchLine {
  sketchId: string;
  lineId: string;
  start: Vec3;
  end: Vec3;
}

export interface RevolveHoveredCylinderFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  origin: Vec3;
  dir: Vec3;
}

interface RevolveSession {
  active: boolean;
  editingId: string | null;
  editSketchIds: string[];
  pick: RevolvePickStep;
  face: PickedFace | null;
  axis: RevolveAxisRef | null;
  span: RevolveSpan;
  angle: string;
  angle2: string;
  angleTyped: boolean;
  angle2Typed: boolean;
  operation: RevolveOperation;
  operationLocked: boolean;
  error: string | null;

  hoveredEdge: RevolveHoveredEdge | null;
  hoveredSketchLine: RevolveHoveredSketchLine | null;
  hoveredDatumAxis: string | null;
  hoveredCylinderFace: RevolveHoveredCylinderFace | null;
  showOriginAxes: boolean;

  open: () => void;
  close: () => void;
  edit: (feature: FeatureNode) => void;
  setPick: (pick: RevolvePickStep) => void;
  setFace: (face: PickedFace | null) => void;
  setAxis: (axis: RevolveAxisRef | null) => void;
  setShowOriginAxes: (show: boolean) => void;
  toggleOriginAxes: () => void;
  setSpan: (span: RevolveSpan) => void;
  armAngle: () => void;
  armAngle2: () => void;
  setAngle: (value: string, source?: 'drag' | 'type' | 'snap') => void;
  setAngle2: (value: string, source?: 'drag' | 'type' | 'snap') => void;
  flip: () => void;
  setOperation: (operation: RevolveOperation) => void;
  nudgeOperation: (cutsMaterial: boolean) => void;
  setHoveredEdge: (edge: RevolveHoveredEdge | null) => void;
  setHoveredSketchLine: (line: RevolveHoveredSketchLine | null) => void;
  setHoveredDatumAxis: (axisId: string | null) => void;
  setHoveredCylinderFace: (cyl: RevolveHoveredCylinderFace | null) => void;
  clearHovers: () => void;
  commit: () => void;
}

function polygonArea(uv: [number, number][]): number {
  let twice = 0;
  for (let i = 0; i < uv.length; i++) {
    const p = uv[i];
    const q = uv[(i + 1) % uv.length];
    twice += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(twice) * 0.5;
}

function storedProfiles(feature: FeatureNode): ExtrudeProfile[] {
  const profiles = Array.isArray(feature.params.profiles)
    ? feature.params.profiles
    : [];
  return profiles.map((profile) => {
    const raw = profile as {
      sketch?: string;
      lines?: string[];
      sketches?: string[];
      plane?: string;
      placement?: ExtrudeProfile['placement'];
      at?: unknown;
    };
    return {
      sketch: String(raw.sketch ?? ''),
      lines: Array.isArray(raw.lines) ? raw.lines.map(String) : [],
      ...(Array.isArray(raw.sketches)
        ? { sketches: raw.sketches.map(String) }
        : {}),
      ...(raw.plane === 'xy' || raw.plane === 'xz' || raw.plane === 'yz'
        ? { plane: raw.plane }
        : {}),
      ...(raw.placement && typeof raw.placement === 'object'
        ? { placement: raw.placement }
        : {}),
      ...(Array.isArray(raw.at) &&
      raw.at.length >= 2 &&
      Number.isFinite(Number(raw.at[0])) &&
      Number.isFinite(Number(raw.at[1]))
        ? { at: [Number(raw.at[0]), Number(raw.at[1])] as [number, number] }
        : {}),
    };
  });
}

function faceFromFeature(feature: FeatureNode): PickedFace | null {
  const ref =
    feature.refs.face && !Array.isArray(feature.refs.face) && feature.refs.face.kind === 'topo'
      ? (feature.refs.face as TopoRef)
      : undefined;
  const raw = feature.params.face as
    | { body?: string; face?: string; origin?: Vec3; normal?: Vec3 }
    | undefined;
  if (!raw?.body || typeof raw.face !== 'string') return null;
  const sigNormal: Vec3 =
    ref?.signature.frame && ref.signature.frame.length >= 9
      ? [ref.signature.frame[6], ref.signature.frame[7], ref.signature.frame[8]]
      : [0, 0, 1];
  return {
    bodyId: raw.body,
    faceName: raw.face,
    origin: raw.origin ?? ref?.signature.centroid ?? [0, 0, 0],
    normal: raw.normal ?? sigNormal,
    outline: [],
    ...(ref ? { ref } : {}),
  };
}

function sketchHostBodyId(doc: DocumentModel, sketchIds: readonly string[]): string | null {
  for (const sid of sketchIds) {
    const feat = doc.features.find((f) => f.id === sid && f.type === 'sketch');
    if (!feat) continue;
    for (const ref of [feat.refs?.host, feat.refs?.plane]) {
      if (ref && !Array.isArray(ref) && ref.kind === 'topo' && ref.body) {
        return ref.body;
      }
    }
    const hostFace = feat.params.hostFace as { body?: string } | undefined;
    if (hostFace && typeof hostFace.body === 'string' && hostFace.body.length > 0) {
      return hostFace.body;
    }
  }
  return null;
}

function asRevolveOperation(value: unknown): RevolveOperation {
  if (value === 'join' || value === 'cut' || value === 'intersect') return value;
  return 'new';
}

function asRevolveSpan(value: unknown): RevolveSpan {
  return value === 'two' ? 'two' : 'one';
}

function parseDegreesOr(text: string, fallback: number): number {
  try {
    const doc = useDocumentStore.getState().document;
    return angleDeg(text.trim() || String(fallback), parameterContext(doc));
  } catch {
    const n = parseFloat(text);
    return Number.isFinite(n) ? n : fallback;
  }
}

/** A typed angle stays an expression. A plain number is stored in degrees. */
function storedAngle(text: string, fallback: string): string {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  if (isParametricExpr(trimmed) || /\b(deg|rad|turn|grad)\b/i.test(trimmed)) return trimmed;
  return `${trimmed} deg`;
}

export const useRevolveStore = create<RevolveSession>((set, get) => ({
  active: false,
  editingId: null,
  editSketchIds: [],
  pick: 'profiles',
  face: null,
  axis: null,
  span: 'one',
  angle: '90',
  angle2: '90',
  angleTyped: false,
  angle2Typed: false,
  operation: 'new',
  operationLocked: false,
  error: null,

  hoveredEdge: null,
  hoveredSketchLine: null,
  hoveredDatumAxis: null,
  hoveredCylinderFace: null,
  showOriginAxes: false,

  open: () => {
    if (get().editingId) get().close();
    else if (get().active) return;
    activateTool('revolve', 'Solid');
    const doc = useDocumentStore.getState().document;
    const loops = documentLoops(doc);
    const session = useSketchStore.getState();
    let selected = regionKeysOf(useSelectionStore.getState().items).filter((key) =>
      loops.some((loop) => loop.key === key),
    );
    const sketchLoops =
      session.mode === 'sketch' && session.sketchId
        ? loops.filter((loop) => loop.sketchId === session.sketchId)
        : [];
    if (selected.length === 0 && sketchLoops.length === 1) {
      useSelectionStore.getState().clickRegion(sketchLoops[0].key, false);
      selected = [sketchLoops[0].key];
    }
    const picked = pickedFaceOf(useSelectionStore.getState().items);
    let face = selected.length === 0 && sketchLoops.length === 0 ? picked : null;
    if (selected.length === 0 && !face && sketchLoops.length === 0 && loops.length === 1) {
      useSelectionStore.getState().clickRegion(loops[0].key, false);
      selected = [loops[0].key];
      face = null;
    }
    const hasProfile = selected.length > 0 || !!face;
    const hasBody = !!lastSolidBodyId(doc);
    const selectedSketchIds = selected
      .map((key) => loops.find((l) => l.key === key)?.sketchId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    const hostedBody = face?.bodyId ?? sketchHostBodyId(doc, selectedSketchIds);
    set({
      active: true,
      editingId: null,
      editSketchIds: [],
      pick: hasProfile ? 'axis' : 'profiles',
      face: face ? { ...face, origin: [...face.origin], normal: [...face.normal] } : null,
      axis: null,
      span: 'one',
      angle: '90',
      angle2: '90',
      angleTyped: false,
      angle2Typed: false,
      operation: (face || hostedBody) && hasBody ? 'join' : 'new',
      operationLocked: false,
      error: null,
      hoveredEdge: null,
      hoveredSketchLine: null,
      hoveredDatumAxis: null,
      hoveredCylinderFace: null,
      showOriginAxes: false,
    });
  },

  close: () => {
    const editing = get().editingId;
    deactivateTool('revolve');
    set({
      active: false,
      editingId: null,
      editSketchIds: [],
      pick: 'profiles',
      face: null,
      axis: null,
      error: null,
      hoveredEdge: null,
      hoveredSketchLine: null,
      hoveredDatumAxis: null,
      hoveredCylinderFace: null,
      showOriginAxes: false,
    });
    if (editing) resumeFeatureTip();
  },

  edit: (feature) => {
    activateTool('revolve', 'Solid');
    const profiles = storedProfiles(feature);
    set({ active: false, editingId: feature.id, editSketchIds: [] });
    if (!rollBeforeFeature(feature.id)) {
      deactivateTool('revolve');
      set({ active: false, editingId: null, editSketchIds: [], error: null });
      resumeFeatureTip();
      return;
    }
    const doc = useDocumentStore.getState().document;
    const loops = documentLoops(doc, true);
    const keys: string[] = [];
    for (const profile of profiles) {
      const want = loopLineKey(profile.lines);
      const matches = loops.filter(
        (loop) =>
          (loop.sketchId === profile.sketch || loop.sketchIds.includes(profile.sketch)) &&
          loopLineKey(loop.lineIds) === want,
      );
      const inside = profile.at ? matches.filter((loop) => pointInRegion(profile.at!, loop)) : [];
      const match =
        inside.length > 0
          ? inside.reduce((best, item) =>
              Math.abs(polygonArea(item.uv)) < Math.abs(polygonArea(best.uv)) ? item : best,
            )
          : matches[0];
      if (match && !keys.includes(match.key)) keys.push(match.key);
    }
    useSelectionStore.getState().setRegions(keys);
    const sketchIds = [
      ...new Set(
        profiles.flatMap((profile) =>
          profile.sketches?.length ? profile.sketches : [profile.sketch],
        ),
      ),
    ];
    const span = asRevolveSpan(feature.params.span);
    const angleRaw = asExprString((feature.params.angle as ExpressionInput | undefined) ?? '360 deg');
    const angle2Raw = asExprString((feature.params.angle2 as ExpressionInput | undefined) ?? '0 deg');
    const angleClean = angleRaw.replace(/\s*deg\s*$/i, '').trim() || '360';
    const angle2Clean = angle2Raw.replace(/\s*deg\s*$/i, '').trim() || '90';
    const targetFace = profiles.length === 0 ? faceFromFeature(feature) : null;
    const axis = (feature.params.axis as RevolveAxisRef | undefined) ?? null;

    set({
      active: true,
      editingId: feature.id,
      editSketchIds: sketchIds,
      pick: axis ? 'axis' : 'profiles',
      face: targetFace,
      axis,
      span,
      angle: angleClean,
      angle2: span === 'two' ? angle2Clean : '90',
      angleTyped: false,
      angle2Typed: false,
      operation: asRevolveOperation(feature.params.operation),
      operationLocked: true,
      error: null,
      hoveredEdge: null,
      hoveredSketchLine: null,
      hoveredDatumAxis: null,
      hoveredCylinderFace: null,
      showOriginAxes: false,
    });
  },

  setPick: (pick) => set({ pick, error: null }),

  setShowOriginAxes: (show) =>
    set((s) => ({
      showOriginAxes: show,
      pick: show ? 'axis' : s.pick,
      hoveredDatumAxis: show ? s.hoveredDatumAxis : null,
    })),

  toggleOriginAxes: () =>
    set((s) => {
      const next = !s.showOriginAxes;
      return {
        showOriginAxes: next,
        pick: next ? 'axis' : s.pick,
        hoveredDatumAxis: next ? s.hoveredDatumAxis : null,
      };
    }),

  setFace: (face) => {
    if (face) useSelectionStore.getState().clearRegions();
    const doc = useDocumentStore.getState().document;
    const hasBody = !!lastSolidBodyId(doc);
    let hostedBody: string | null = face?.bodyId ?? null;
    if (!hostedBody && hasBody) {
      const selKeys = regionKeysOf(useSelectionStore.getState().items);
      if (selKeys.length > 0) {
        const loops = documentLoops(doc);
        const sids = selKeys
          .map((k) => loops.find((l) => l.key === k)?.sketchId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        hostedBody = sketchHostBodyId(doc, sids);
      }
    }
    set((s) => ({
      face,
      error: null,
      operation: s.operationLocked ? s.operation : (face || hostedBody) && hasBody ? 'join' : 'new',
    }));
  },

  setAxis: (axis) =>
    set({
      axis,
      error: null,
      hoveredEdge: null,
      hoveredSketchLine: null,
      hoveredDatumAxis: null,
      hoveredCylinderFace: null,
    }),

  setSpan: (span) => {
    const cur = get();
    if (cur.span === span) return;
    if (span === 'two') {
      const a1 = Math.abs(parseDegreesOr(cur.angle, 360));
      if (a1 >= 359) {
        set({
          span,
          angle: '90',
          angle2: '90',
          angleTyped: false,
          angle2Typed: false,
          error: null,
        });
      } else {
        const clamped1 = Math.max(0, Math.min(360, a1));
        const a2 = Math.min(90, Math.max(15, 360 - clamped1));
        set({
          span,
          angle: String(Math.round(clamped1 * 100) / 100),
          angle2: String(Math.round(a2 * 100) / 100),
          angleTyped: false,
          angle2Typed: false,
          error: null,
        });
      }
      return;
    }
    const a1 = parseDegreesOr(cur.angle, 360);
    set({
      span,
      angle: Math.abs(a1) < 1e-4 ? '360' : cur.angle,
      angleTyped: false,
      error: null,
    });
  },

  armAngle: () => set({ angleTyped: false }),
  armAngle2: () => set({ angle2Typed: false }),

  setAngle: (value, source = 'drag') => {
    if (source === 'drag' && get().angleTyped) return;
    set({ angle: value, error: null, angleTyped: source === 'type' });
  },

  setAngle2: (value, source = 'drag') => {
    if (source === 'drag' && get().angle2Typed) return;
    set({ angle2: value, error: null, angle2Typed: source === 'type' });
  },

  flip: () => {
    const state = get();
    if (state.span === 'two') {
      set({
        angle: state.angle2,
        angle2: state.angle,
        angleTyped: false,
        angle2Typed: false,
        error: null,
      });
      return;
    }
    const trimmed = state.angle.trim();
    if (!trimmed || trimmed === '0' || trimmed === '-0') {
      set({ angle: '-90', angleTyped: false, error: null });
      return;
    }
    set({
      angle: trimmed.startsWith('-') ? trimmed.slice(1) : `-${trimmed}`,
      angleTyped: false,
      error: null,
    });
  },

  setOperation: (operation) => set({ operation, operationLocked: true, error: null }),

  nudgeOperation: (cutsMaterial) => {
    if (get().operationLocked) return;
    const doc = useDocumentStore.getState().document;
    const hasBody = !!lastSolidBodyId(doc);
    let hasHost = !!get().face;
    if (!hasHost && hasBody) {
      const selKeys = regionKeysOf(useSelectionStore.getState().items);
      if (selKeys.length > 0) {
        const loops = documentLoops(doc);
        const sids = selKeys
          .map((k) => loops.find((l) => l.key === k)?.sketchId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        hasHost = !!sketchHostBodyId(doc, sids);
      }
    }
    const next = inferRevolveOperation(hasBody, hasHost, cutsMaterial);
    if (get().operation !== next) set({ operation: next });
  },

  setHoveredEdge: (hoveredEdge) => set({ hoveredEdge }),
  setHoveredSketchLine: (hoveredSketchLine) => set({ hoveredSketchLine }),
  setHoveredDatumAxis: (hoveredDatumAxis) => set({ hoveredDatumAxis }),
  setHoveredCylinderFace: (hoveredCylinderFace) => set({ hoveredCylinderFace }),
  clearHovers: () =>
    set({
      hoveredEdge: null,
      hoveredSketchLine: null,
      hoveredDatumAxis: null,
      hoveredCylinderFace: null,
    }),

  commit: () => {
    const state = get();
    const doc = useDocumentStore.getState().document;
    const selected = new Set(regionKeysOf(useSelectionStore.getState().items));
    const profileLoops = state.editingId
      ? documentLoopsForEdit(doc, state.editSketchIds)
      : documentLoops(doc);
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
    const face = profiles.length === 0 ? state.face : null;

    if (!state.editingId && profiles.length === 0 && !face) {
      set({ error: 'Select a closed sketch profile or planar face.' });
      return;
    }
    if (!state.axis) {
      set({ error: 'Select an axis to revolve around.', pick: 'axis' });
      return;
    }

    let angleVal = 360;
    let angle2Val = 0;
    try {
      const ctx = parameterContext(doc);
      angleVal = angleDeg(state.angle.trim() || '0', ctx);
      angle2Val = state.span === 'two' ? angleDeg(state.angle2.trim() || '0', ctx) : 0;
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }

    const { sweepAngleDeg } = revolveSweepRange(state.span, angleVal, angle2Val);
    if (Math.abs(sweepAngleDeg) < 1e-4) {
      set({ error: 'Revolve angle must not be zero.' });
      return;
    }

    const axisRef =
      state.axis.kind === 'edge'
        ? state.axis.edgeRef
        : state.axis.kind === 'cylinderFace'
          ? state.axis.faceRef
          : undefined;

    if (state.editingId) {
      const existing = doc.features.find((f) => f.id === state.editingId);
      const existingBody =
        typeof existing?.params.body === 'string' ? existing.params.body : undefined;
      const body =
        face?.bodyId ||
        (state.operation === 'new'
          ? existingBody && existing?.params.operation === 'new'
            ? existingBody
            : undefined
          : lastSolidBodyId(doc) || existingBody);

      const nextRefs: FeatureNode['refs'] = {};
      if (face?.ref) nextRefs.face = face.ref;
      if (axisRef) nextRefs.axis = axisRef;
      const cmd = {
        type: 'feature.update' as const,
        version: 1,
        params: {
          id: state.editingId,
          params: {
            ...(profiles.length > 0
              ? { profiles }
              : existing?.params.profiles && !face
                ? { profiles: existing.params.profiles }
                : {}),
            ...(face
              ? {
                  face: {
                    body: face.bodyId,
                    face: face.faceName,
                    origin: face.origin,
                    normal: face.normal,
                  },
                }
              : { face: undefined }),
            axis: state.axis,
            angle: toExpression(storedAngle(state.angle, '360 deg'), 'angle'),
            angle2: toExpression(
              state.span === 'two' ? storedAngle(state.angle2, '0 deg') : '0 deg',
              'angle',
            ),
            span: state.span,
            operation: state.operation,
            ...(body ? { body } : {}),
          },
          refs: nextRefs,
        },
        meta: { source: 'ui' as const, label: 'Edit Revolve' },
      };
      runAcceptedCommand(cmd, () => {
        try {
          useDocumentStore.getState().dispatch(cmd);
        } catch (err) {
          set({ error: err instanceof Error ? err.message : String(err) });
          return;
        }
        if (useSketchStore.getState().mode === 'sketch') {
          useSketchStore.getState().finishSketch();
        }
        useSelectionStore.getState().clear();
        get().close();
      }, (message) => set({ error: message }));
      return;
    }

    const profileHostBody =
      !face && state.operation !== 'new'
        ? sketchHostBodyId(
            doc,
            profiles.map((p) => p.sketch).filter((id) => id.length > 0),
          )
        : null;
    const commitBody = face?.bodyId ?? profileHostBody ?? undefined;
    const cmd = {
      type: 'solid.revolve' as const,
      version: 1,
      params: {
        ...(profiles.length > 0 ? { profiles } : {}),
        ...(face
          ? {
              face: {
                body: face.bodyId,
                face: face.faceName,
                origin: face.origin,
                normal: face.normal,
              },
            }
          : {}),
        ...(face?.ref ? { faceRef: face.ref } : {}),
        axis: state.axis,
        ...(axisRef ? { axisRef } : {}),
        angle: storedAngle(state.angle, '360 deg'),
        angle2: state.span === 'two' ? storedAngle(state.angle2, '0 deg') : '0 deg',
        span: state.span,
        operation: state.operation,
        ...(commitBody ? { body: commitBody } : {}),
      },
      meta: { source: 'ui' as const, label: 'Revolve' },
    };
    runAcceptedCommand(cmd, () => {
      try {
        useDocumentStore.getState().dispatch(cmd);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }

      if (useSketchStore.getState().mode === 'sketch') {
        useSketchStore.getState().finishSketch();
      }
      useSelectionStore.getState().clear();
      get().close();
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'revolve',
  section: 'Solid',
  isActive: () => useRevolveStore.getState().active,
  close: () => useRevolveStore.getState().close(),
});
