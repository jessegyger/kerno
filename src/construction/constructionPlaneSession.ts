import { create } from 'zustand';
import '../core/commands/coreCommands';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import type { FeatureNode } from '../core/document/types';
import {
  angleDeg,
  lengthMm,
  parameterContext,
  toExpression,
  type ExpressionInput,
} from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { pickedFaceOf, useSelectionStore } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import type { PlaneId } from '../sketch/placement';
import { formatSketchMm } from '../sketch/snaps';
import { isPlanarFace } from '../viewport/facePullMesh';
import {
  anglePlaneFeatureRefs,
  BUILTIN_AXIS_LINES,
  defaultRefNormalForAxis,
  midplaneFeatureRefs,
  offsetPlaneFeatureRefs,
  parseConstructionPlaneBounds,
  planeAlongPathFeatureRefs,
  type AlongPathRef,
  type AnglePlaneAxisRef,
  type AnglePlaneRefPlane,
  type ConstructionPlaneBounds,
  type OffsetPlaneBaseRef,
  type Vec3,
} from './planes';

export interface ConstructionHoveredFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  origin: Vec3;
  normal: Vec3;
}

export interface ConstructionHoveredEdge {
  bodyId: string;
  edgeName: string;
  start: Vec3;
  end: Vec3;
}

export interface ConstructionHoveredSketchLine {
  sketchId: string;
  lineId: string;
  start: Vec3;
  end: Vec3;
}

export function parseConstructionOffsetMm(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed === '+' || trimmed === '.') return 0;
  try {
    const doc = useDocumentStore.getState().document;
    const val = lengthMm(trimmed, parameterContext(doc));
    if (Number.isFinite(val)) return val;
  } catch {}
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : 0;
}

export function parseConstructionAngleDeg(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed === '+' || trimmed === '.') return 0;
  try {
    const doc = useDocumentStore.getState().document;
    const val = angleDeg(trimmed, parameterContext(doc));
    if (Number.isFinite(val)) return val;
  } catch {}
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : 0;
}

export function parseConstructionPathRatio(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0.5;
  const num = Number.parseFloat(trimmed);
  if (!Number.isFinite(num)) return 0.5;
  return Math.max(0, Math.min(1, num));
}

interface ConstructionPlaneSession {
  active: boolean;
  tool: 'offset' | 'angle' | 'midplane' | 'alongPath';
  editingId: string | null;

  offsetBase: OffsetPlaneBaseRef | null;
  offsetDistance: string;
  offsetDistanceTyped: boolean;
  offsetFlipped: boolean;

  angleAxis: AnglePlaneAxisRef | null;
  angleRefPlane: AnglePlaneRefPlane | null;
  angleValue: string;
  angleTyped: boolean;
  angleRefPicking: boolean;

  midplane1: OffsetPlaneBaseRef | null;
  midplane2: OffsetPlaneBaseRef | null;
  midplanePick: 1 | 2;

  pathRef: AlongPathRef | null;
  pathDistance: string;
  pathDistanceTyped: boolean;
  hoveredPath: AlongPathRef | null;

  hoveredFace: ConstructionHoveredFace | null;
  hoveredDatum: PlaneId | null;
  hoveredDatumAxis: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z' | null;
  hoveredEdge: ConstructionHoveredEdge | null;
  hoveredSketchLine: ConstructionHoveredSketchLine | null;
  hoveredConstructionId: string | null;
  previewBounds: ConstructionPlaneBounds | null;
  showOriginPicker: boolean;
  error: string | null;

  openOffset: () => void;
  openAngle: () => void;
  openMidplane: () => void;
  openAlongPath: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;

  toggleOriginPicker: () => void;
  setShowOriginPicker: (show: boolean) => void;

  setOffsetBase: (base: OffsetPlaneBaseRef | null) => void;
  setOffsetWorldPlane: (plane: PlaneId) => void;
  setOffsetDistance: (distance: string, source?: 'drag' | 'type' | 'snap') => void;
  armOffsetDistance: () => void;
  flipOffset: () => void;

  setAngleAxis: (axis: AnglePlaneAxisRef | null, candidateNormals?: Vec3[]) => void;
  setAngleWorldAxis: (id: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z') => void;
  setAngleRefPlane: (refPlane: AnglePlaneRefPlane | null) => void;
  setAngleRefPicking: (picking: boolean) => void;
  setAngleValue: (angle: string, source?: 'drag' | 'type' | 'snap') => void;
  armAngleValue: () => void;

  setMidplaneSide: (slot: 1 | 2, ref: OffsetPlaneBaseRef | null) => void;
  pickMidplaneRef: (ref: OffsetPlaneBaseRef) => void;
  setMidplanePick: (slot: 1 | 2) => void;
  setMidplaneWorldPlane: (plane: PlaneId) => void;

  setPathRef: (path: AlongPathRef | null) => void;
  setPathDistance: (distance: string, source?: 'drag' | 'type' | 'snap') => void;
  armPathDistance: () => void;
  setHoveredPath: (hover: AlongPathRef | null) => void;

  setHoveredFace: (face: ConstructionHoveredFace | null) => void;
  setHoveredDatum: (datum: PlaneId | null) => void;
  setHoveredDatumAxis: (axis: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z' | null) => void;
  setHoveredEdge: (edge: ConstructionHoveredEdge | null) => void;
  setHoveredSketchLine: (line: ConstructionHoveredSketchLine | null) => void;
  setHoveredConstructionId: (id: string | null) => void;
  setPreviewBounds: (bounds: ConstructionPlaneBounds | null) => void;
  clearHovers: () => void;

  commit: () => void;
}

function resetState() {
  return {
    active: false,
    tool: 'offset' as const,
    editingId: null as string | null,
    offsetBase: null as OffsetPlaneBaseRef | null,
    offsetDistance: '0',
    offsetDistanceTyped: false,
    offsetFlipped: false,
    angleAxis: null as AnglePlaneAxisRef | null,
    angleRefPlane: null as AnglePlaneRefPlane | null,
    angleValue: '0',
    angleTyped: false,
    angleRefPicking: false,
    midplane1: null as OffsetPlaneBaseRef | null,
    midplane2: null as OffsetPlaneBaseRef | null,
    midplanePick: 1 as 1 | 2,
    pathRef: null as AlongPathRef | null,
    pathDistance: '0.5',
    pathDistanceTyped: false,
    hoveredPath: null as AlongPathRef | null,
    hoveredFace: null as ConstructionHoveredFace | null,
    hoveredDatum: null as PlaneId | null,
    hoveredDatumAxis: null as 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z' | null,
    hoveredEdge: null as ConstructionHoveredEdge | null,
    hoveredSketchLine: null as ConstructionHoveredSketchLine | null,
    hoveredConstructionId: null as string | null,
    previewBounds: null as ConstructionPlaneBounds | null,
    showOriginPicker: false,
    error: null as string | null,
  };
}

function initialFaceFromSelection(): OffsetPlaneBaseRef | null {
  const picked = pickedFaceOf(useSelectionStore.getState().items);
  if (!picked) return null;
  const solids = useKernelStore.getState().solids;
  const solid = solids.find((s) => s.bodyId === picked.bodyId);
  const face = solid?.faces.find((f) =>
    picked.pickToken && f.pickToken
      ? f.pickToken === picked.pickToken
      : f.faceName === picked.faceName,
  );
  if (face && !isPlanarFace(face)) return null;
  return {
    kind: 'face',
    body: picked.bodyId,
    faceName: picked.faceName,
    origin: [...picked.origin] as Vec3,
    normal: [...picked.normal] as Vec3,
    ...(picked.ref ? { faceRef: picked.ref } : {}),
  };
}

function formatExprInput(raw: unknown, fallback = '0'): string {
  if (!raw) return fallback;
  if (typeof raw === 'number') return String(raw);
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'object' && 'expr' in raw && typeof (raw as { expr?: unknown }).expr === 'string') {
    const expr = (raw as { expr: string }).expr.trim();
    return expr.replace(/\s*(mm|deg)$/i, '') || fallback;
  }
  return fallback;
}

export const useConstructionPlaneStore = create<ConstructionPlaneSession>((set, get) => ({
  ...resetState(),

  openOffset: () => {
    const prev = get();
    if (prev.editingId) {
      prev.close();
    } else if (prev.active && prev.tool === 'offset') {
      return;
    }
    activateTool('offsetPlane', 'Construction');
    const prePicked = initialFaceFromSelection();
    set({
      ...resetState(),
      active: true,
      tool: 'offset',
      offsetBase: prePicked,
    });
  },

  openAngle: () => {
    const prev = get();
    if (prev.editingId) {
      prev.close();
    } else if (prev.active && prev.tool === 'angle') {
      return;
    }
    activateTool('planeAtAngle', 'Construction');
    set({
      ...resetState(),
      active: true,
      tool: 'angle',
    });
  },

  openMidplane: () => {
    const prev = get();
    if (prev.editingId) {
      prev.close();
    } else if (prev.active && prev.tool === 'midplane') {
      return;
    }
    activateTool('midplane', 'Construction');
    const prePicked = initialFaceFromSelection();
    set({
      ...resetState(),
      active: true,
      tool: 'midplane',
      midplane1: prePicked,
      midplanePick: prePicked ? 2 : 1,
    });
  },

  openAlongPath: () => {
    activateTool('planeAlongPath', 'Construction');
    set({
      ...resetState(),
      active: true,
      tool: 'alongPath',
    });
  },

  edit: (feature) => {
    const isAngle = feature.type === 'construction.anglePlane';
    const isOffset = feature.type === 'construction.offsetPlane';
    const isMidplane = feature.type === 'construction.midplane';
    const isAlongPath = feature.type === 'construction.planeAlongPath';
    if (!isAngle && !isOffset && !isMidplane && !isAlongPath) return;
    if (!rollBeforeFeature(feature.id)) {
      resumeFeatureTip();
      return;
    }
    activateTool(
      isAngle ? 'planeAtAngle' : isMidplane ? 'midplane' : isAlongPath ? 'planeAlongPath' : 'offsetPlane',
      'Construction',
    );
    const existingBounds = parseConstructionPlaneBounds(feature.params.bounds) ?? null;
    if (isAlongPath) {
      const path = (feature.params.path as AlongPathRef | undefined) ?? null;
      const dist = String(feature.params.distance ?? 0.5);
      set({
        ...resetState(),
        active: true,
        tool: 'alongPath',
        editingId: feature.id,
        pathRef: path ? structuredClone(path) : null,
        pathDistance: dist,
        previewBounds: existingBounds,
      });
    } else if (isOffset) {
      const base = (feature.params.base as OffsetPlaneBaseRef | undefined) ?? null;
      const dist = formatExprInput(feature.params.distance, '0');
      const flipped = Boolean(feature.params.flipped);
      set({
        ...resetState(),
        active: true,
        tool: 'offset',
        editingId: feature.id,
        offsetBase: base ? structuredClone(base) : null,
        offsetDistance: dist,
        offsetFlipped: flipped,
        previewBounds: existingBounds,
      });
    } else if (isMidplane) {
      const plane1 = (feature.params.plane1 as OffsetPlaneBaseRef | undefined) ?? null;
      const plane2 = (feature.params.plane2 as OffsetPlaneBaseRef | undefined) ?? null;
      set({
        ...resetState(),
        active: true,
        tool: 'midplane',
        editingId: feature.id,
        midplane1: plane1 ? structuredClone(plane1) : null,
        midplane2: plane2 ? structuredClone(plane2) : null,
        midplanePick: plane1 && !plane2 ? 2 : 1,
        previewBounds: existingBounds,
      });
    } else {
      const axis = (feature.params.axis as AnglePlaneAxisRef | undefined) ?? null;
      const refPlane = (feature.params.refPlane as AnglePlaneRefPlane | undefined) ?? null;
      const angle = formatExprInput(feature.params.angle, '0');
      set({
        ...resetState(),
        active: true,
        tool: 'angle',
        editingId: feature.id,
        angleAxis: axis ? structuredClone(axis) : null,
        angleRefPlane: refPlane ? structuredClone(refPlane) : null,
        angleValue: angle,
        previewBounds: existingBounds,
      });
    }
  },

  close: () => {
    const wasEditing = get().editingId !== null;
    const t = get().tool;
    const toolId = t === 'angle' ? 'planeAtAngle' : t === 'midplane' ? 'midplane' : 'offsetPlane';
    deactivateTool(toolId);
    set(resetState());
    if (wasEditing) resumeFeatureTip();
  },

  toggleOriginPicker: () => set((s) => ({ showOriginPicker: !s.showOriginPicker })),

  setShowOriginPicker: (show) => set({ showOriginPicker: show }),

  setOffsetBase: (base) => {
    set({
      offsetBase: base,
      offsetDistanceTyped: false,
      error: null,
    });
  },

  setOffsetWorldPlane: (plane) => {
    set({
      offsetBase: { kind: 'datum', id: `dat_plane_${plane}` },
      offsetDistanceTyped: false,
      showOriginPicker: false,
      error: null,
    });
  },

  setOffsetDistance: (distance, source = 'drag') => {
    if (source === 'drag' && get().offsetDistanceTyped) return;
    set({ offsetDistance: distance, offsetDistanceTyped: source === 'type', error: null });
  },

  armOffsetDistance: () => set({ offsetDistanceTyped: false }),

  flipOffset: () => set((s) => ({ offsetFlipped: !s.offsetFlipped, error: null })),

  setAngleAxis: (axis, candidateNormals) => {
    if (!axis) {
      set({ angleAxis: null, angleRefPlane: null, angleRefPicking: false, error: null });
      return;
    }
    let dir: Vec3 = [1, 0, 0];
    if (axis.kind === 'datumAxis') {
      dir = BUILTIN_AXIS_LINES[axis.id].dir;
    } else {
      const dx = axis.end[0] - axis.start[0];
      const dy = axis.end[1] - axis.start[1];
      const dz = axis.end[2] - axis.start[2];
      const len = Math.hypot(dx, dy, dz) || 1;
      dir = [dx / len, dy / len, dz / len];
    }
    const autoNormal = defaultRefNormalForAxis(dir, candidateNormals);
    set({
      angleAxis: axis,
      angleRefPlane: { kind: 'auto', normal: autoNormal },
      angleRefPicking: false,
      angleTyped: false,
      error: null,
    });
  },

  setAngleWorldAxis: (id) => {
    get().setAngleAxis({ kind: 'datumAxis', id });
    set({ showOriginPicker: false });
  },

  setAngleRefPlane: (refPlane) => {
    set({ angleRefPlane: refPlane, angleRefPicking: false, showOriginPicker: false, error: null });
  },

  setAngleRefPicking: (picking) => set((s) => ({ angleRefPicking: picking && s.angleAxis !== null, showOriginPicker: false, error: null })),

  setAngleValue: (angle, source = 'drag') => {
    if (source === 'drag' && get().angleTyped) return;
    set({ angleValue: angle, angleTyped: source === 'type', error: null });
  },

  armAngleValue: () => set({ angleTyped: false }),

  setMidplaneSide: (slot, ref) => {
    if (slot === 1) set({ midplane1: ref, ...(ref === null ? { midplanePick: 1 as const } : {}), error: null });
    else set({ midplane2: ref, ...(ref === null ? { midplanePick: 2 as const } : {}), error: null });
  },

  pickMidplaneRef: (ref) => {
    const { midplanePick, midplane1, midplane2 } = get();
    if (midplanePick === 1) {
      set({
        midplane1: ref,
        midplanePick: midplane2 ? 1 : 2,
        error: null,
      });
    } else {
      set({
        midplane2: ref,
        midplanePick: midplane1 ? 2 : 1,
        error: null,
      });
    }
  },

  setMidplanePick: (midplanePick) => set({ midplanePick, error: null }),

  setMidplaneWorldPlane: (plane) => {
    get().pickMidplaneRef({ kind: 'datum', id: `dat_plane_${plane}` });
    set({ showOriginPicker: false });
  },

  setHoveredFace: (hoveredFace) => {
    const prev = get().hoveredFace;
    if (
      prev?.bodyId === hoveredFace?.bodyId &&
      prev?.faceName === hoveredFace?.faceName &&
      prev?.pickToken === hoveredFace?.pickToken
    ) {
      return;
    }
    set({ hoveredFace });
  },

  setHoveredDatum: (hoveredDatum) => {
    if (get().hoveredDatum !== hoveredDatum) set({ hoveredDatum });
  },

  setHoveredDatumAxis: (hoveredDatumAxis) => {
    if (get().hoveredDatumAxis !== hoveredDatumAxis) set({ hoveredDatumAxis });
  },

  setHoveredEdge: (hoveredEdge) => {
    const prev = get().hoveredEdge;
    if (prev?.bodyId === hoveredEdge?.bodyId && prev?.edgeName === hoveredEdge?.edgeName) return;
    set({ hoveredEdge });
  },

  setHoveredSketchLine: (hoveredSketchLine) => {
    const prev = get().hoveredSketchLine;
    if (
      prev?.sketchId === hoveredSketchLine?.sketchId &&
      prev?.lineId === hoveredSketchLine?.lineId
    ) {
      return;
    }
    set({ hoveredSketchLine });
  },

  setHoveredConstructionId: (hoveredConstructionId) => {
    if (get().hoveredConstructionId !== hoveredConstructionId) set({ hoveredConstructionId });
  },

  setPreviewBounds: (previewBounds) => set({ previewBounds }),

  setPathRef: (pathRef) =>
    set({
      pathRef,
      hoveredPath: null,
      pathDistanceTyped: false,
      error: null,
    }),

  setPathDistance: (pathDistance, source = 'type') =>
    set({
      pathDistance,
      pathDistanceTyped: source === 'type',
      error: null,
    }),

  armPathDistance: () => set({ pathDistanceTyped: false }),

  setHoveredPath: (hoveredPath) => {
    const prev = get().hoveredPath;
    if (prev === hoveredPath) return;
    if (
      prev &&
      hoveredPath &&
      prev.kind === hoveredPath.kind &&
      prev.sketchId === hoveredPath.sketchId &&
      prev.edgeName === hoveredPath.edgeName &&
      prev.bodyId === hoveredPath.bodyId &&
      prev.points.length === hoveredPath.points.length
    ) {
      return;
    }
    set({ hoveredPath });
  },

  clearHovers: () =>
    set({
      hoveredFace: null,
      hoveredDatum: null,
      hoveredDatumAxis: null,
      hoveredEdge: null,
      hoveredSketchLine: null,
      hoveredConstructionId: null,
      hoveredPath: null,
    }),

  commit: () => {
    const state = get();
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);

    if (state.tool === 'offset') {
      if (!state.offsetBase) {
        set({ error: 'Select a planar face or plane to offset from.' });
        return;
      }
      const rawDist = state.offsetDistance.trim() || '0';
      let distMm = 0;
      try {
        distMm = lengthMm(rawDist, ctx);
      } catch (err) {
        set({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      if (!Number.isFinite(distMm)) {
        set({ error: 'Invalid offset distance.' });
        return;
      }
      const distanceInput: ExpressionInput = toExpression(
        Number.isFinite(Number(rawDist)) ? formatSketchMm(distMm) : rawDist,
        'length',
      );
      const { editingId, offsetBase, offsetFlipped, previewBounds } = state;
      const cmd = editingId
        ? {
            type: 'feature.update' as const,
            version: 1,
            params: {
              id: editingId,
              params: {
                base: offsetBase,
                distance: distanceInput,
                flipped: offsetFlipped,
                ...(previewBounds ? { bounds: previewBounds } : {}),
              },
              refs: offsetPlaneFeatureRefs(offsetBase),
            },
            meta: { source: 'ui' as const, label: 'Edit Offset Plane' },
          }
        : {
            type: 'construction.offsetPlane.create' as const,
            version: 1,
            params: {
              base: offsetBase,
              distance: distanceInput,
              flipped: offsetFlipped,
              ...(previewBounds ? { bounds: previewBounds } : {}),
            },
            meta: { source: 'ui' as const, label: 'Offset Plane' },
          };
      runAcceptedCommand(cmd, () => {
        deactivateTool('offsetPlane');
        set(resetState());
        useSelectionStore.getState().clear();
        try {
          useDocumentStore.getState().dispatch(cmd);
          if (editingId) resumeFeatureTip();
        } catch (err) {
          activateTool('offsetPlane', 'Construction');
          set({
            ...resetState(),
            active: true,
            tool: 'offset',
            editingId,
            offsetBase,
            offsetDistance: state.offsetDistance,
            offsetFlipped,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }, (message) => set({ error: message }));
      return;
    }

    if (state.tool === 'midplane') {
      if (!state.midplane1 || !state.midplane2) {
        set({ error: 'Select two planar faces or planes.' });
        return;
      }
      const { editingId, midplane1, midplane2, previewBounds } = state;
      const cmd = editingId
        ? {
            type: 'feature.update' as const,
            version: 1,
            params: {
              id: editingId,
              params: {
                plane1: midplane1,
                plane2: midplane2,
                ...(previewBounds ? { bounds: previewBounds } : {}),
              },
              refs: midplaneFeatureRefs(midplane1, midplane2),
            },
            meta: { source: 'ui' as const, label: 'Edit Midplane' },
          }
        : {
            type: 'construction.midplane.create' as const,
            version: 1,
            params: {
              plane1: midplane1,
              plane2: midplane2,
              ...(previewBounds ? { bounds: previewBounds } : {}),
            },
            meta: { source: 'ui' as const, label: 'Midplane' },
          };
      runAcceptedCommand(cmd, () => {
        deactivateTool('midplane');
        set(resetState());
        useSelectionStore.getState().clear();
        try {
          useDocumentStore.getState().dispatch(cmd);
          if (editingId) resumeFeatureTip();
        } catch (err) {
          activateTool('midplane', 'Construction');
          set({
            ...resetState(),
            active: true,
            tool: 'midplane',
            editingId,
            midplane1,
            midplane2,
            midplanePick: 2,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }, (message) => set({ error: message }));
      return;
    }

    // Plane along path
    if (state.tool === 'alongPath') {
      if (!state.pathRef || state.pathRef.points.length < 2) {
        set({ error: 'Select a sketch curve or solid edge.' });
        return;
      }
      const ratio = parseConstructionPathRatio(state.pathDistance);
      const { editingId, pathRef, previewBounds } = state;
      const cmd = editingId
        ? {
            type: 'feature.update' as const,
            version: 1,
            params: {
              id: editingId,
              params: {
                path: pathRef,
                distance: ratio,
                ...(previewBounds ? { bounds: previewBounds } : {}),
              },
              refs: planeAlongPathFeatureRefs(pathRef),
            },
            meta: { source: 'ui' as const, label: 'Edit Plane Along Path' },
          }
        : {
            type: 'construction.planeAlongPath.create' as const,
            version: 1,
            params: {
              path: pathRef,
              distance: ratio,
              ...(previewBounds ? { bounds: previewBounds } : {}),
            },
            meta: { source: 'ui' as const, label: 'Plane Along Path' },
          };
      runAcceptedCommand(
        cmd,
        () => {
          deactivateTool('planeAlongPath');
          set(resetState());
          useSelectionStore.getState().clear();
          try {
            useDocumentStore.getState().dispatch(cmd);
            if (editingId) resumeFeatureTip();
          } catch (err) {
            activateTool('planeAlongPath', 'Construction');
            set({
              ...resetState(),
              active: true,
              tool: 'alongPath',
              editingId,
              pathRef,
              pathDistance: String(ratio),
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
        (message) => set({ error: message }),
      );
      return;
    }

    // Angle plane
    if (!state.angleAxis) {
      set({ error: 'Select a linear edge, sketch line, or axis.' });
      return;
    }
    const rawAngle = state.angleValue.trim() || '0';
    let degVal = 0;
    try {
      degVal = angleDeg(rawAngle, ctx);
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    if (!Number.isFinite(degVal)) {
      set({ error: 'Invalid angle.' });
      return;
    }
    const angleInput: ExpressionInput = toExpression(rawAngle, 'angle');
    const { editingId, angleAxis, angleRefPlane, previewBounds } = state;
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: {
            id: editingId,
            params: {
              axis: angleAxis,
              ...(angleRefPlane ? { refPlane: angleRefPlane } : {}),
              angle: angleInput,
              ...(previewBounds ? { bounds: previewBounds } : {}),
            },
            refs: anglePlaneFeatureRefs(angleAxis, angleRefPlane ?? undefined),
          },
          meta: { source: 'ui' as const, label: 'Edit Plane at Angle' },
        }
      : {
          type: 'construction.anglePlane.create' as const,
          version: 1,
          params: {
            axis: angleAxis,
            ...(angleRefPlane ? { refPlane: angleRefPlane } : {}),
            angle: angleInput,
            ...(previewBounds ? { bounds: previewBounds } : {}),
          },
          meta: { source: 'ui' as const, label: 'Plane at Angle' },
        };
    runAcceptedCommand(cmd, () => {
      deactivateTool('planeAtAngle');
      set(resetState());
      useSelectionStore.getState().clear();
      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        activateTool('planeAtAngle', 'Construction');
        set({
          ...resetState(),
          active: true,
          tool: 'angle',
          editingId,
          angleAxis,
          angleRefPlane,
          angleValue: state.angleValue,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'offsetPlane',
  section: 'Construction',
  isActive: () => {
    const s = useConstructionPlaneStore.getState();
    return s.active && s.tool === 'offset';
  },
  close: () => {
    const s = useConstructionPlaneStore.getState();
    if (s.active && s.tool === 'offset') s.close();
  },
});

registerToolSession({
  id: 'planeAtAngle',
  section: 'Construction',
  isActive: () => {
    const s = useConstructionPlaneStore.getState();
    return s.active && s.tool === 'angle';
  },
  close: () => {
    const s = useConstructionPlaneStore.getState();
    if (s.active && s.tool === 'angle') s.close();
  },
});

registerToolSession({
  id: 'midplane',
  section: 'Construction',
  isActive: () => {
    const s = useConstructionPlaneStore.getState();
    return s.active && s.tool === 'midplane';
  },
  close: () => {
    const s = useConstructionPlaneStore.getState();
    if (s.active && s.tool === 'midplane') s.close();
  },
});

registerToolSession({
  id: 'planeAlongPath',
  section: 'Construction',
  isActive: () => {
    const s = useConstructionPlaneStore.getState();
    return s.active && s.tool === 'alongPath';
  },
  close: () => {
    const s = useConstructionPlaneStore.getState();
    if (s.active && s.tool === 'alongPath') s.close();
  },
});
