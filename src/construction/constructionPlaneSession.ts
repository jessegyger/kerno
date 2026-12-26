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
  computeThreePointsPlaneFrame,
  computeTwoEdgesPlaneFrame,
  defaultRefNormalForAxis,
  midplaneFeatureRefs,
  offsetPlaneFeatureRefs,
  parseConstructionPlaneBounds,
  planeAlongPathFeatureRefs,
  planeTangentFeatureRefs,
  planeTwoEdgesFeatureRefs,
  resolveAngleAxisLine,
  type AlongPathRef,
  type AnglePlaneAxisRef,
  type AnglePlaneRefPlane,
  type ConstructionPlaneBounds,
  type OffsetPlaneBaseRef,
  type PlanePointRef,
  type TangentFaceRef,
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

export type QuickPlaneKind =
  | 'offset'
  | 'midplane'
  | 'angle'
  | 'alongPath'
  | 'twoEdges'
  | 'threePoints'
  | 'tangent';

export interface QuickPlaneReturn {
  /** Human label shown in the plane HUD title while creating a nested plane, e.g. "Mirror". */
  label: string;
  /** Called with the new datum plane ID on OK, or null if the user cancelled with × / Esc. */
  onComplete: (planeId: string | null) => void;
}

interface ConstructionPlaneSession {
  active: boolean;
  tool: QuickPlaneKind;
  editingId: string | null;
  returnTo: QuickPlaneReturn | null;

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

  twoEdge1: AnglePlaneAxisRef | null;
  twoEdge2: AnglePlaneAxisRef | null;
  twoEdgePick: 1 | 2;

  point1: PlanePointRef | null;
  point2: PlanePointRef | null;
  point3: PlanePointRef | null;
  pointPick: 1 | 2 | 3;
  hoveredPoint: PlanePointRef | null;

  tangentFace: TangentFaceRef | null;
  tangentAngle: string;
  tangentAngleTyped: boolean;
  hoveredTangentFace: TangentFaceRef | null;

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
  openTwoEdges: () => void;
  openThreePoints: () => void;
  openTangent: () => void;
  openQuickPlane: (kind: QuickPlaneKind, returnTo: QuickPlaneReturn) => void;
  edit: (feature: FeatureNode) => void;
  close: (options?: { external?: boolean }) => void;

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

  setTwoEdge: (slot: 1 | 2, ref: AnglePlaneAxisRef | null) => void;
  pickTwoEdge: (ref: AnglePlaneAxisRef) => void;
  setTwoEdgePick: (slot: 1 | 2) => void;
  setTwoEdgeWorldAxis: (id: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z') => void;

  setThreePoint: (slot: 1 | 2 | 3, ref: PlanePointRef | null) => void;
  pickThreePoint: (ref: PlanePointRef) => void;
  setPointPick: (slot: 1 | 2 | 3) => void;
  setHoveredPoint: (point: PlanePointRef | null) => void;

  setTangentFace: (face: TangentFaceRef | null, initialAngleDeg?: number) => void;
  setTangentAngle: (angle: string, source?: 'drag' | 'type' | 'snap') => void;
  armTangentAngle: () => void;
  rotateTangent90: () => void;
  flipTangentAngle: () => void;
  setHoveredTangentFace: (face: TangentFaceRef | null) => void;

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

function toolIdForPlaneKind(tool: QuickPlaneKind): string {
  return tool === 'angle'
    ? 'planeAtAngle'
    : tool === 'midplane'
      ? 'midplane'
      : tool === 'alongPath'
        ? 'planeAlongPath'
        : tool === 'twoEdges'
          ? 'planeTwoEdges'
          : tool === 'threePoints'
            ? 'planeThreePoints'
            : tool === 'tangent'
              ? 'planeTangent'
              : 'offsetPlane';
}

function findCreatedPlaneId(beforeIds: ReadonlySet<string>): string | null {
  const datums = useDocumentStore.getState().document.datums;
  for (const [id, datum] of Object.entries(datums)) {
    if (!beforeIds.has(id) && datum?.kind === 'plane') return id;
  }
  return null;
}

function resetState() {
  return {
    active: false,
    tool: 'offset' as QuickPlaneKind,
    editingId: null as string | null,
    returnTo: null as QuickPlaneReturn | null,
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
    twoEdge1: null as AnglePlaneAxisRef | null,
    twoEdge2: null as AnglePlaneAxisRef | null,
    twoEdgePick: 1 as 1 | 2,
    point1: null as PlanePointRef | null,
    point2: null as PlanePointRef | null,
    point3: null as PlanePointRef | null,
    pointPick: 1 as 1 | 2 | 3,
    hoveredPoint: null as PlanePointRef | null,
    tangentFace: null as TangentFaceRef | null,
    tangentAngle: '0',
    tangentAngleTyped: false,
    hoveredTangentFace: null as TangentFaceRef | null,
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
    ...(picked.pickToken ? { pickToken: picked.pickToken } : {}),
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
    const prev = get();
    if (prev.editingId) {
      prev.close();
    } else if (prev.active && prev.tool === 'alongPath') {
      return;
    }
    activateTool('planeAlongPath', 'Construction');
    set({
      ...resetState(),
      active: true,
      tool: 'alongPath',
    });
  },

  openTwoEdges: () => {
    const prev = get();
    if (prev.editingId) {
      prev.close();
    } else if (prev.active && prev.tool === 'twoEdges') {
      return;
    }
    activateTool('planeTwoEdges', 'Construction');
    set({
      ...resetState(),
      active: true,
      tool: 'twoEdges',
    });
  },

  openThreePoints: () => {
    const prev = get();
    if (prev.editingId) {
      prev.close();
    } else if (prev.active && prev.tool === 'threePoints') {
      return;
    }
    activateTool('planeThreePoints', 'Construction');
    set({
      ...resetState(),
      active: true,
      tool: 'threePoints',
    });
  },

  openTangent: () => {
    const prev = get();
    if (prev.editingId) {
      prev.close();
    } else if (prev.active && prev.tool === 'tangent') {
      return;
    }
    activateTool('planeTangent', 'Construction');
    set({
      ...resetState(),
      active: true,
      tool: 'tangent',
    });
  },

  openQuickPlane: (kind, returnTo) => {
    const toolId = toolIdForPlaneKind(kind);
    activateTool(toolId, 'Construction');
    set({
      ...resetState(),
      active: true,
      tool: kind,
      returnTo,
    });
  },

  edit: (feature) => {
    const isAngle = feature.type === 'construction.anglePlane';
    const isOffset = feature.type === 'construction.offsetPlane';
    const isMidplane = feature.type === 'construction.midplane';
    const isAlongPath = feature.type === 'construction.planeAlongPath';
    const isTwoEdges = feature.type === 'construction.planeTwoEdges';
    const isThreePoints = feature.type === 'construction.planeThreePoints';
    const isTangent = feature.type === 'construction.planeTangent';
    if (!isAngle && !isOffset && !isMidplane && !isAlongPath && !isTwoEdges && !isThreePoints && !isTangent) return;
    if (!rollBeforeFeature(feature.id)) {
      resumeFeatureTip();
      return;
    }
    const toolId = isAngle
      ? 'planeAtAngle'
      : isMidplane
        ? 'midplane'
        : isAlongPath
          ? 'planeAlongPath'
          : isTwoEdges
            ? 'planeTwoEdges'
            : isThreePoints
              ? 'planeThreePoints'
              : isTangent
                ? 'planeTangent'
                : 'offsetPlane';
    activateTool(toolId, 'Construction');
    const existingBounds = parseConstructionPlaneBounds(feature.params.bounds) ?? null;
    if (isTwoEdges) {
      const edge1 = (feature.params.edge1 as AnglePlaneAxisRef | undefined) ?? null;
      const edge2 = (feature.params.edge2 as AnglePlaneAxisRef | undefined) ?? null;
      set({
        ...resetState(),
        active: true,
        tool: 'twoEdges',
        editingId: feature.id,
        twoEdge1: edge1 ? structuredClone(edge1) : null,
        twoEdge2: edge2 ? structuredClone(edge2) : null,
        twoEdgePick: edge1 && !edge2 ? 2 : 1,
        previewBounds: existingBounds,
      });
    } else if (isThreePoints) {
      const p1 = (feature.params.point1 as PlanePointRef | undefined) ?? null;
      const p2 = (feature.params.point2 as PlanePointRef | undefined) ?? null;
      const p3 = (feature.params.point3 as PlanePointRef | undefined) ?? null;
      set({
        ...resetState(),
        active: true,
        tool: 'threePoints',
        editingId: feature.id,
        point1: p1 ? structuredClone(p1) : null,
        point2: p2 ? structuredClone(p2) : null,
        point3: p3 ? structuredClone(p3) : null,
        pointPick: !p1 ? 1 : !p2 ? 2 : 3,
        previewBounds: existingBounds,
      });
    } else if (isTangent) {
      const face = (feature.params.face as TangentFaceRef | undefined) ?? null;
      const angle = formatExprInput(feature.params.angle, '0');
      set({
        ...resetState(),
        active: true,
        tool: 'tangent',
        editingId: feature.id,
        tangentFace: face ? structuredClone(face) : null,
        tangentAngle: angle,
        previewBounds: existingBounds,
      });
    } else if (isAlongPath) {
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

  close: (options) => {
    const wasEditing = get().editingId !== null;
    const returnTo = get().returnTo;
    const toolId = toolIdForPlaneKind(get().tool);
    deactivateTool(toolId);
    set(resetState());
    if (wasEditing) resumeFeatureTip();
    if (returnTo && !options?.external) {
      returnTo.onComplete(null);
    }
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

  setTwoEdge: (slot, ref) => {
    if (slot === 1) {
      set({ twoEdge1: ref, twoEdgePick: ref ? 2 : 1, error: null });
    } else {
      set({ twoEdge2: ref, twoEdgePick: ref ? 2 : 2, error: null });
    }
  },

  pickTwoEdge: (ref) => {
    const s = get();
    if (s.twoEdgePick === 1 || !s.twoEdge1) {
      set({ twoEdge1: ref, twoEdgePick: 2, error: null });
    } else {
      set({ twoEdge2: ref, twoEdgePick: 2, error: null });
    }
  },

  setTwoEdgePick: (twoEdgePick) => set({ twoEdgePick, error: null }),

  setTwoEdgeWorldAxis: (id) => {
    const ref: AnglePlaneAxisRef = { kind: 'datumAxis', id };
    get().pickTwoEdge(ref);
  },

  setThreePoint: (slot, ref) => {
    if (slot === 1) set({ point1: ref, pointPick: ref ? 2 : 1, error: null });
    else if (slot === 2) set({ point2: ref, pointPick: ref ? 3 : 2, error: null });
    else set({ point3: ref, pointPick: 3, error: null });
  },

  pickThreePoint: (ref) => {
    const s = get();
    if (s.pointPick === 1 || !s.point1) {
      set({ point1: ref, pointPick: 2, error: null });
    } else if (s.pointPick === 2 || !s.point2) {
      set({ point2: ref, pointPick: 3, error: null });
    } else {
      set({ point3: ref, pointPick: 3, error: null });
    }
  },

  setPointPick: (pointPick) => set({ pointPick, error: null }),

  setHoveredPoint: (hoveredPoint) => {
    const prev = get().hoveredPoint;
    if (prev === hoveredPoint) return;
    if (
      prev &&
      hoveredPoint &&
      Math.abs(prev.point[0] - hoveredPoint.point[0]) < 1e-4 &&
      Math.abs(prev.point[1] - hoveredPoint.point[1]) < 1e-4 &&
      Math.abs(prev.point[2] - hoveredPoint.point[2]) < 1e-4
    ) {
      return;
    }
    set({ hoveredPoint });
  },

  setTangentFace: (tangentFace, initialAngleDeg = 0) =>
    set({
      tangentFace,
      tangentAngle: String(initialAngleDeg),
      tangentAngleTyped: false,
      hoveredTangentFace: null,
      error: null,
    }),

  setTangentAngle: (tangentAngle, source = 'drag') => {
    if (source === 'drag' && get().tangentAngleTyped) return;
    set({ tangentAngle, tangentAngleTyped: source === 'type', error: null });
  },

  armTangentAngle: () => set({ tangentAngleTyped: false }),

  rotateTangent90: () => {
    const cur = parseConstructionAngleDeg(get().tangentAngle);
    const next = ((Math.round((cur + 90) * 100) / 100) % 360 + 360) % 360;
    set({ tangentAngle: String(next), tangentAngleTyped: false, error: null });
  },

  flipTangentAngle: () => {
    const cur = parseConstructionAngleDeg(get().tangentAngle);
    const next = ((Math.round((cur + 180) * 100) / 100) % 360 + 360) % 360;
    set({ tangentAngle: String(next), tangentAngleTyped: false, error: null });
  },

  setHoveredTangentFace: (hoveredTangentFace) => {
    const prev = get().hoveredTangentFace;
    if (prev === hoveredTangentFace) return;
    if (
      prev &&
      hoveredTangentFace &&
      prev.body === hoveredTangentFace.body &&
      prev.faceName === hoveredTangentFace.faceName &&
      Math.abs(prev.refRadial[0] - hoveredTangentFace.refRadial[0]) < 1e-3 &&
      Math.abs(prev.refRadial[1] - hoveredTangentFace.refRadial[1]) < 1e-3 &&
      Math.abs(prev.refRadial[2] - hoveredTangentFace.refRadial[2]) < 1e-3
    ) {
      return;
    }
    set({ hoveredTangentFace });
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
      hoveredPoint: null,
      hoveredTangentFace: null,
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
        const returnTo = state.returnTo;
        const beforeDatums = returnTo
          ? new Set(Object.keys(useDocumentStore.getState().document.datums))
          : null;
        deactivateTool('offsetPlane');
        set(resetState());
        useSelectionStore.getState().clear();
        try {
          useDocumentStore.getState().dispatch(cmd);
          if (editingId) resumeFeatureTip();
          if (returnTo && beforeDatums) returnTo.onComplete(findCreatedPlaneId(beforeDatums));
        } catch (err) {
          activateTool('offsetPlane', 'Construction');
          set({
            ...resetState(),
            active: true,
            tool: 'offset',
            editingId,
            returnTo,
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
        const returnTo = state.returnTo;
        const beforeDatums = returnTo
          ? new Set(Object.keys(useDocumentStore.getState().document.datums))
          : null;
        deactivateTool('midplane');
        set(resetState());
        useSelectionStore.getState().clear();
        try {
          useDocumentStore.getState().dispatch(cmd);
          if (editingId) resumeFeatureTip();
          if (returnTo && beforeDatums) returnTo.onComplete(findCreatedPlaneId(beforeDatums));
        } catch (err) {
          activateTool('midplane', 'Construction');
          set({
            ...resetState(),
            active: true,
            tool: 'midplane',
            editingId,
            returnTo,
            midplane1,
            midplane2,
            midplanePick: 2,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }, (message) => set({ error: message }));
      return;
    }

    // Plane through two edges
    if (state.tool === 'twoEdges') {
      if (!state.twoEdge1 || !state.twoEdge2) {
        set({ error: 'Select two linear edges, sketch lines, or axes.' });
        return;
      }
      const l1 = resolveAngleAxisLine(doc, state.twoEdge1, ctx);
      const l2 = resolveAngleAxisLine(doc, state.twoEdge2, ctx);
      if (!l1 || !l2) {
        set({ error: 'Could not resolve one of the selected edges.' });
        return;
      }
      const check = computeTwoEdgesPlaneFrame(l1.start, l1.end, l2.start, l2.end);
      if ('error' in check) {
        set({ error: check.error });
        return;
      }
      const { editingId, twoEdge1, twoEdge2, previewBounds } = state;
      const cmd = editingId
        ? {
            type: 'feature.update' as const,
            version: 1,
            params: {
              id: editingId,
              params: {
                edge1: twoEdge1,
                edge2: twoEdge2,
                ...(previewBounds ? { bounds: previewBounds } : {}),
              },
              refs: planeTwoEdgesFeatureRefs(twoEdge1, twoEdge2),
            },
            meta: { source: 'ui' as const, label: 'Edit Plane Through Two Edges' },
          }
        : {
            type: 'construction.planeTwoEdges.create' as const,
            version: 1,
            params: {
              edge1: twoEdge1,
              edge2: twoEdge2,
              ...(previewBounds ? { bounds: previewBounds } : {}),
            },
            meta: { source: 'ui' as const, label: 'Plane Through Two Edges' },
          };
      runAcceptedCommand(
        cmd,
        () => {
          const returnTo = state.returnTo;
          const beforeDatums = returnTo
            ? new Set(Object.keys(useDocumentStore.getState().document.datums))
            : null;
          deactivateTool('planeTwoEdges');
          set(resetState());
          useSelectionStore.getState().clear();
          try {
            useDocumentStore.getState().dispatch(cmd);
            if (editingId) resumeFeatureTip();
            if (returnTo && beforeDatums) returnTo.onComplete(findCreatedPlaneId(beforeDatums));
          } catch (err) {
            activateTool('planeTwoEdges', 'Construction');
            set({
              ...resetState(),
              active: true,
              tool: 'twoEdges',
              editingId,
              returnTo,
              twoEdge1,
              twoEdge2,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
        (message) => set({ error: message }),
      );
      return;
    }

    // Plane through three points
    if (state.tool === 'threePoints') {
      if (!state.point1 || !state.point2 || !state.point3) {
        set({ error: 'Select three non-collinear points.' });
        return;
      }
      const check = computeThreePointsPlaneFrame(state.point1.point, state.point2.point, state.point3.point);
      if ('error' in check) {
        set({ error: check.error });
        return;
      }
      const { editingId, point1, point2, point3, previewBounds } = state;
      const cmd = editingId
        ? {
            type: 'feature.update' as const,
            version: 1,
            params: {
              id: editingId,
              params: {
                point1,
                point2,
                point3,
                ...(previewBounds ? { bounds: previewBounds } : {}),
              },
              refs: {},
            },
            meta: { source: 'ui' as const, label: 'Edit Plane Through Three Points' },
          }
        : {
            type: 'construction.planeThreePoints.create' as const,
            version: 1,
            params: {
              point1,
              point2,
              point3,
              ...(previewBounds ? { bounds: previewBounds } : {}),
            },
            meta: { source: 'ui' as const, label: 'Plane Through Three Points' },
          };
      runAcceptedCommand(
        cmd,
        () => {
          const returnTo = state.returnTo;
          const beforeDatums = returnTo
            ? new Set(Object.keys(useDocumentStore.getState().document.datums))
            : null;
          deactivateTool('planeThreePoints');
          set(resetState());
          useSelectionStore.getState().clear();
          try {
            useDocumentStore.getState().dispatch(cmd);
            if (editingId) resumeFeatureTip();
            if (returnTo && beforeDatums) returnTo.onComplete(findCreatedPlaneId(beforeDatums));
          } catch (err) {
            activateTool('planeThreePoints', 'Construction');
            set({
              ...resetState(),
              active: true,
              tool: 'threePoints',
              editingId,
              returnTo,
              point1,
              point2,
              point3,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
        (message) => set({ error: message }),
      );
      return;
    }

    // Tangent plane
    if (state.tool === 'tangent') {
      if (!state.tangentFace) {
        set({ error: 'Select a cylindrical face.' });
        return;
      }
      const rawAngle = state.tangentAngle.trim() || '0';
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
      const { editingId, tangentFace, previewBounds } = state;
      const cmd = editingId
        ? {
            type: 'feature.update' as const,
            version: 1,
            params: {
              id: editingId,
              params: {
                face: tangentFace,
                angle: angleInput,
                ...(previewBounds ? { bounds: previewBounds } : {}),
              },
              refs: planeTangentFeatureRefs(tangentFace),
            },
            meta: { source: 'ui' as const, label: 'Edit Tangent Plane' },
          }
        : {
            type: 'construction.planeTangent.create' as const,
            version: 1,
            params: {
              face: tangentFace,
              angle: angleInput,
              ...(previewBounds ? { bounds: previewBounds } : {}),
            },
            meta: { source: 'ui' as const, label: 'Tangent Plane' },
          };
      runAcceptedCommand(
        cmd,
        () => {
          const returnTo = state.returnTo;
          const beforeDatums = returnTo
            ? new Set(Object.keys(useDocumentStore.getState().document.datums))
            : null;
          deactivateTool('planeTangent');
          set(resetState());
          useSelectionStore.getState().clear();
          try {
            useDocumentStore.getState().dispatch(cmd);
            if (editingId) resumeFeatureTip();
            if (returnTo && beforeDatums) returnTo.onComplete(findCreatedPlaneId(beforeDatums));
          } catch (err) {
            activateTool('planeTangent', 'Construction');
            set({
              ...resetState(),
              active: true,
              tool: 'tangent',
              editingId,
              returnTo,
              tangentFace,
              tangentAngle: state.tangentAngle,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
        (message) => set({ error: message }),
      );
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
          const returnTo = state.returnTo;
          const beforeDatums = returnTo
            ? new Set(Object.keys(useDocumentStore.getState().document.datums))
            : null;
          deactivateTool('planeAlongPath');
          set(resetState());
          useSelectionStore.getState().clear();
          try {
            useDocumentStore.getState().dispatch(cmd);
            if (editingId) resumeFeatureTip();
            if (returnTo && beforeDatums) returnTo.onComplete(findCreatedPlaneId(beforeDatums));
          } catch (err) {
            activateTool('planeAlongPath', 'Construction');
            set({
              ...resetState(),
              active: true,
              tool: 'alongPath',
              editingId,
              returnTo,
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
      const returnTo = state.returnTo;
      const beforeDatums = returnTo
        ? new Set(Object.keys(useDocumentStore.getState().document.datums))
        : null;
      deactivateTool('planeAtAngle');
      set(resetState());
      useSelectionStore.getState().clear();
      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
        if (returnTo && beforeDatums) returnTo.onComplete(findCreatedPlaneId(beforeDatums));
      } catch (err) {
        activateTool('planeAtAngle', 'Construction');
        set({
          ...resetState(),
          active: true,
          tool: 'angle',
          editingId,
          returnTo,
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
    if (s.active && s.tool === 'offset') s.close({ external: true });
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
    if (s.active && s.tool === 'angle') s.close({ external: true });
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
    if (s.active && s.tool === 'midplane') s.close({ external: true });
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
    if (s.active && s.tool === 'alongPath') s.close({ external: true });
  },
});

registerToolSession({
  id: 'planeTwoEdges',
  section: 'Construction',
  isActive: () => {
    const s = useConstructionPlaneStore.getState();
    return s.active && s.tool === 'twoEdges';
  },
  close: () => {
    const s = useConstructionPlaneStore.getState();
    if (s.active && s.tool === 'twoEdges') s.close({ external: true });
  },
});

registerToolSession({
  id: 'planeThreePoints',
  section: 'Construction',
  isActive: () => {
    const s = useConstructionPlaneStore.getState();
    return s.active && s.tool === 'threePoints';
  },
  close: () => {
    const s = useConstructionPlaneStore.getState();
    if (s.active && s.tool === 'threePoints') s.close({ external: true });
  },
});

registerToolSession({
  id: 'planeTangent',
  section: 'Construction',
  isActive: () => {
    const s = useConstructionPlaneStore.getState();
    return s.active && s.tool === 'tangent';
  },
  close: () => {
    const s = useConstructionPlaneStore.getState();
    if (s.active && s.tool === 'tangent') s.close({ external: true });
  },
});
