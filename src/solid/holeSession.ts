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
  COUNTERSINK_ANGLE,
  HEATSET_INSERTS,
  HOLE_DEFAULT_DIAMETER_MM,
  HOLE_SIZES,
  PRESSFIT_ITEMS,
  TAP_DRILL_TABLE,
  clearanceDiameter,
  explicitPresetDepth,
  formatMmShort,
  heatsetInsertFor,
  holePreset,
  pilotDiameter,
  pressFitDiameter,
  roundMm,
  selfTapDiameter,
  suggestedHoleDiameter,
  type ClearanceFit,
  type DrillPoint,
  type HoleKind,
  type HolePurpose,
  type HoleSize,
  type OffsetMode,
  type PressFit,
  type SelfTapFit,
  type TapStandard,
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
      movedFromSketch?: boolean;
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
      movedFromSketch?: boolean;
    };

export interface HoleArrow {
  origin: Vec3;
  direction: Vec3;
  travel: number;
}

export type HolePlacementMode = 'single' | 'multiple';
export type HoleTeardropMode = 'off' | 'peak' | 'flat';

interface HoleSession {
  active: boolean;
  editingId: string | null;
  purpose: HolePurpose;
  size: HoleSize;
  kind: HoleKind;
  clearanceFit: ClearanceFit;
  selfTapFit: SelfTapFit;
  tapStandard: TapStandard;
  tapEntryId: string;
  insertId: string;
  pressItemId: string;
  pressFit: PressFit;
  /** 3D-print diametral compensation in mm (added to calculated diameter). */
  printTol: string;
  depthMode: 'blind' | 'through';
  depth: string;
  depthTyped: boolean;
  /** False until the user types or drags a depth. Presets must not guess past that. */
  depthTouched: boolean;
  /** Pilot diameter in millimetres, as typed text. The resize arrow edits this. */
  diameter: string;
  diameterTyped: boolean;
  /** False until the user picks a preset/size/chart or types/drags diameter. */
  diameterPicked: boolean;
  /** Live hover snap reticle while picking where to place a hole. */
  hoverSnap: { at: Vec3; normal: Vec3; kind: 'point' | 'sketchPoint' | 'midpoint' | 'center' | 'onSketch' | 'face' } | null;
  /** Optional custom head overrides for counterbore / countersink. Empty string = preset. */
  headDiameter: string;
  headDepth: string;
  countersinkAngle: string;
  /** See-through body ghosting toggle (matches Thread tool). */
  xray: boolean;
  /** Expandable drill & tap chart inside the HUD. */
  chartOpen: boolean;
  tap: TapType;
  thread: ThreadChoice;
  offsetMode: OffsetMode;
  offset: string;
  drillPoint: DrillPoint;
  /** Support-free horizontal hole roof ('off' | 'peak' | 'flat'). */
  teardrop: HoleTeardropMode;
  /** Smooth curved teardrop arch height in [0, 1] (0 = original circle, 1 = full 45° peak). */
  teardropPeak: number;
  reversed: boolean;
  placementMode: HolePlacementMode;
  spots: HolePlacement[];
  activeSpot: number;
  placement: HolePlacement | null;
  /** Depth arrow. Hidden for a through hole. */
  arrow: HoleArrow | null;
  /** Radius arrow in the face plane. */
  diameterArrow: HoleArrow | null;
  /** While a move or size drag is down, the viewport draws a see-through sleeve instead of a B-rep. */
  previewDrag: boolean;
  /** Which drag handle is currently active, so we can smartly ghost depth drags. */
  dragHandle: 'depth' | 'diameter' | 'move' | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setPurpose: (purpose: HolePurpose) => void;
  setSize: (size: HoleSize) => void;
  setKind: (kind: HoleKind) => void;
  setClearanceFit: (fit: ClearanceFit) => void;
  setSelfTapFit: (fit: SelfTapFit) => void;
  setTapStandard: (standard: TapStandard) => void;
  setTapEntryId: (id: string) => void;
  setInsertId: (id: string) => void;
  setPressItemId: (id: string) => void;
  setPressFit: (fit: PressFit) => void;
  setPrintTol: (tol: string) => void;
  setHeadDiameter: (value: string) => void;
  setHeadDepth: (value: string) => void;
  setCountersinkAngle: (value: string) => void;
  setXray: (xray: boolean) => void;
  toggleXray: () => void;
  setChartOpen: (open: boolean) => void;
  applyChartEntry: (diameterMm: number, opts?: { depthMm?: number; blind?: boolean; kind?: HoleKind; purpose?: HolePurpose; size?: HoleSize }) => void;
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
  setTeardrop: (mode: HoleTeardropMode) => void;
  setTeardropPeak: (peak: number) => void;
  setPlacementMode: (mode: HolePlacementMode) => void;
  removeLastSpot: () => void;
  clearSpots: () => void;
  toggleReversed: () => void;
  placeOnFace: (face: PickedFace) => void;
  placeOnSketchPoint: (sketchId: string, pointId: string, uv?: [number, number]) => void;
  placeOnSketchCurve: (sketchId: string, lineId: string, t: number) => void;
  moveActive: (at: Vec3) => void;
  setPreviewDrag: (dragging: boolean, handle?: 'depth' | 'diameter' | 'move' | null) => void;
  setHoverSnap: (snap: HoleSession['hoverSnap']) => void;
  commit: () => void;
  syncPreview: () => void;
}

function parseTolMm(text: string): number {
  const n = Number(text.trim());
  return Number.isFinite(n) ? n : 0;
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

function optionalLengthText(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (/[a-z]/i.test(trimmed)) return trimmed;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || !(num > 0)) return undefined;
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
      spots.push({ kind: 'onSketch', bodyId, at, normal, sketchId: rec.sketchId, lineId: rec.lineId, t });
      continue;
    }
    if (rec.placement === 'sketchPoint' && typeof rec.sketchId === 'string' && typeof rec.pointId === 'string') {
      spots.push({ kind: 'sketchPoint', bodyId, at, normal, sketchId: rec.sketchId, pointId: rec.pointId });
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
    return { at: spot.at, normal: spot.normal, body: spot.bodyId, placement: spot.kind, faceName: spot.faceName };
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
      ...(spot.movedFromSketch ? { movedFromSketch: true } : {}),
    };
  }
  return {
    at: spot.at,
    normal: spot.normal,
    body: spot.bodyId,
    placement: spot.kind,
    sketchId: spot.sketchId,
    pointId: spot.pointId,
    ...(spot.movedFromSketch ? { movedFromSketch: true } : {}),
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

function computePresetDiameter(state: Pick<HoleSession, 'purpose' | 'size' | 'kind' | 'clearanceFit' | 'selfTapFit' | 'tapEntryId' | 'insertId' | 'pressItemId' | 'pressFit' | 'printTol'>): number {
  const tol = parseTolMm(state.printTol);
  if (state.purpose === 'selftap') {
    return selfTapDiameter(state.size, state.selfTapFit, tol);
  }
  if (state.purpose === 'tap') {
    const entry = TAP_DRILL_TABLE.find((item) => item.id === state.tapEntryId) ?? TAP_DRILL_TABLE[2];
    return Math.max(0.2, roundMm(entry.tapDrillMm + tol));
  }
  if (state.purpose === 'insert' || state.kind === 'heatset') {
    const ins = HEATSET_INSERTS.find((item) => item.id === state.insertId) ?? heatsetInsertFor(state.size);
    return Math.max(0.2, roundMm(ins.pilotMm + tol));
  }
  if (state.purpose === 'pressfit') {
    const item = PRESSFIT_ITEMS.find((p) => p.id === state.pressItemId) ?? PRESSFIT_ITEMS[2];
    return pressFitDiameter(item.nominalOdMm, state.pressFit, tol);
  }
  return clearanceDiameter(state.size, state.clearanceFit, tol);
}

function autoDiameterForBody(bodyId: string): number | null {
  const solid = useKernelStore.getState().solids.find((s) => s.bodyId === bodyId);
  if (!solid || !solid.faces.length) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const face of solid.faces) {
    const pos = face.positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const x = pos[i]!;
      const y = pos[i + 1]!;
      const z = pos[i + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) return null;
  const dims = [maxX - minX, maxY - minY, maxZ - minZ].filter((d) => d > 0.1).sort((a, b2) => b2 - a);
  if (dims.length === 0) return null;
  // Use the smaller face extent (second-largest axis) so thin plates still get sensible holes.
  const ref = dims.length >= 2 ? dims[1]! : dims[0]!;
  return suggestedHoleDiameter(ref);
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
  purpose: 'clearance',
  size: 'M3',
  kind: 'clearance',
  clearanceFit: 'medium',
  selfTapFit: 'tight',
  tapStandard: 'metric-coarse',
  tapEntryId: 'M3x0.5',
  insertId: 'M3-5.7',
  pressItemId: 'dowel-5',
  pressFit: 'snug',
  printTol: '0',
  depthMode: 'through',
  depth: '10',
  depthTyped: false,
  depthTouched: false,
  diameter: String(HOLE_DEFAULT_DIAMETER_MM),
  diameterTyped: false,
  diameterPicked: false,
  hoverSnap: null,
  headDiameter: '',
  headDepth: '',
  countersinkAngle: String(COUNTERSINK_ANGLE),
  xray: false,
  chartOpen: false,
  tap: 'none',
  thread: 'none',
  offsetMode: 'none',
  offset: '2',
  drillPoint: 'flat',
  teardrop: 'off',
  teardropPeak: 0.2,
  reversed: false,
  placementMode: 'single',
  spots: [],
  activeSpot: 0,
  placement: null,
  arrow: null,
  diameterArrow: null,
  previewDrag: false,
  dragHandle: null,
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
    const autoDia = placement ? autoDiameterForBody(placement.bodyId) : null;
    const next = {
      active: true,
      editingId: null as string | null,
      purpose: autoDia != null ? ('custom' as HolePurpose) : ('clearance' as HolePurpose),
      size: 'M3' as HoleSize,
      kind: 'clearance' as HoleKind,
      clearanceFit: 'medium' as ClearanceFit,
      selfTapFit: 'tight' as SelfTapFit,
      tapStandard: 'metric-coarse' as TapStandard,
      tapEntryId: 'M3x0.5',
      insertId: 'M3-5.7',
      pressItemId: 'dowel-5',
      pressFit: 'snug' as PressFit,
      printTol: '0',
      depthMode: 'through' as const,
      depth: '10',
      depthTyped: false,
      depthTouched: false,
      diameter: autoDia != null ? String(autoDia) : String(HOLE_DEFAULT_DIAMETER_MM),
      diameterTyped: false,
      diameterPicked: false,
      hoverSnap: null as HoleSession['hoverSnap'],
      headDiameter: '',
      headDepth: '',
      countersinkAngle: String(COUNTERSINK_ANGLE),
      xray: false,
      chartOpen: false,
      tap: 'none' as const,
      thread: 'none' as const,
      offsetMode: 'none' as const,
      offset: '2',
      drillPoint: 'flat' as const,
      teardrop: 'off' as HoleTeardropMode,
      teardropPeak: 0.2,
      reversed: false,
      placementMode: 'single' as const,
      spots,
      activeSpot: 0,
      placement,
      previewDrag: false,
      dragHandle: null,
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
    const rawSize = feature.params.size as HoleSize;
    const size: HoleSize = HOLE_SIZES.includes(rawSize) ? rawSize : 'M3';
    const kind = (feature.params.kind as HoleKind) || 'clearance';
    const rawPurpose = feature.params.purpose as HolePurpose | undefined;
    const tap: TapType = feature.params.tap === 'straight' || feature.params.tap === 'bottoming' ? feature.params.tap : 'none';
    const thread: ThreadChoice = feature.params.thread === 'coarse' || feature.params.thread === 'fine' ? feature.params.thread : 'none';
    const purpose: HolePurpose =
      rawPurpose && ['clearance', 'selftap', 'tap', 'insert', 'pressfit', 'custom'].includes(rawPurpose)
        ? rawPurpose
        : kind === 'heatset'
          ? 'insert'
          : tap !== 'none' || thread !== 'none'
            ? 'tap'
            : 'clearance';
    const depthMode = feature.params.depthMode === 'blind' ? 'blind' : 'through';
    const depth = asExprString((feature.params.depth as ExpressionInput | undefined) ?? String(holePreset(size, kind).defaultDepth));
    const offsetMode: OffsetMode = feature.params.offsetMode === 'offset' ? 'offset' : 'none';
    const offset = asExprString((feature.params.offset as ExpressionInput | undefined) ?? '2');
    const drillPoint: DrillPoint = feature.params.drillPoint === '118' || feature.params.drillPoint === '135' ? feature.params.drillPoint : 'flat';
    const teardrop: HoleTeardropMode =
      feature.params.teardrop === 'peak' || feature.params.teardrop === 'flat' ? feature.params.teardrop : 'off';
    const teardropPeak =
      typeof feature.params.teardropPeak === 'number' && Number.isFinite(feature.params.teardropPeak)
        ? Math.max(0, Math.min(1, feature.params.teardropPeak))
        : 0.2;
    const diameter = asExprString(
      (feature.params.diameter as ExpressionInput | undefined) ?? String(holePreset(size, kind).diameter),
    );
    const headDiameter = feature.params.headDiameter != null ? asExprString(feature.params.headDiameter as ExpressionInput) : '';
    const headDepth = feature.params.headDepth != null ? asExprString(feature.params.headDepth as ExpressionInput) : '';
    const countersinkAngle = typeof feature.params.countersinkAngle === 'number'
      ? String(feature.params.countersinkAngle)
      : String(COUNTERSINK_ANGLE);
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
        dragHandle: null,
        error: null,
      });
      resumeFeatureTip();
      return;
    }
    const next = {
      active: true,
      editingId: feature.id,
      purpose,
      size,
      kind,
      clearanceFit: 'medium' as ClearanceFit,
      tapStandard: thread === 'fine' ? ('metric-fine' as TapStandard) : ('metric-coarse' as TapStandard),
      tapEntryId: TAP_DRILL_TABLE.find((e) => e.label.startsWith(`${size}×`))?.id ?? 'M3x0.5',
      insertId: heatsetInsertFor(size).id,
      depthMode: depthMode as 'blind' | 'through',
      depth,
      depthTyped: false,
      depthTouched: true,
      diameter,
      diameterTyped: false,
      diameterPicked: true,
      hoverSnap: null as HoleSession['hoverSnap'],
      headDiameter,
      headDepth,
      countersinkAngle,
      xray: offsetMode === 'offset',
      chartOpen: false,
      tap,
      thread,
      offsetMode,
      offset,
      drillPoint,
      teardrop,
      teardropPeak,
      reversed: feature.params.reversed === true,
      placementMode,
      spots,
      activeSpot: Math.max(0, spots.length - 1),
      placement: spots[spots.length - 1] ?? placement,
      previewDrag: false,
      dragHandle: null,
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
    set({
      active: false,
      editingId: null,
      placement: null,
      spots: [],
      arrow: null,
      diameterArrow: null,
      previewDrag: false,
      dragHandle: null,
      xray: false,
      chartOpen: false,
      hoverSnap: null,
      error: null,
    });
  },

  setPurpose: (purpose) => {
    const state = get();
    const kind: HoleKind =
      purpose === 'insert'
        ? 'heatset'
        : state.kind === 'heatset'
          ? 'clearance'
          : state.kind;
    if (purpose === 'custom') {
      publish(set, get, { purpose, kind, tap: 'none', thread: 'none', diameterPicked: true, error: null });
      return;
    }
    const diameter = formatMmShort(computePresetDiameter({ ...state, purpose, kind }));
    const patch: Partial<HoleSession> = {
      purpose,
      kind,
      diameter,
      diameterTyped: false,
      diameterPicked: true,
      headDiameter: '',
      headDepth: '',
      tap: purpose === 'tap' ? (state.tap === 'none' ? 'straight' : state.tap) : 'none',
      thread: purpose === 'tap' ? (state.tapStandard === 'metric-fine' ? 'fine' : 'coarse') : 'none',
      error: null,
    };
    if (purpose === 'insert') {
      const ins = HEATSET_INSERTS.find((item) => item.id === state.insertId) ?? heatsetInsertFor(state.size);
      patch.insertId = ins.id;
      patch.size = ins.size;
      if (!state.depthTouched) {
        patch.depthMode = 'blind';
        patch.depth = formatMmShort(ins.depthMm);
      }
    } else if (purpose === 'pressfit') {
      const item = PRESSFIT_ITEMS.find((p) => p.id === state.pressItemId) ?? PRESSFIT_ITEMS[2];
      if (!state.depthTouched) {
        patch.depthMode = 'blind';
        patch.depth = formatMmShort(item.depthMm);
      }
    } else if (purpose === 'tap') {
      const entry = TAP_DRILL_TABLE.find((e) => e.id === state.tapEntryId) ?? TAP_DRILL_TABLE[2];
      if (entry.standard === 'unc' || entry.standard === 'unf') {
        patch.countersinkAngle = '82';
      }
    }
    publish(set, get, patch);
  },

  setSize: (size) => {
    const state = get();
    const preset = holePreset(size, state.kind);
    const explicit = explicitPresetDepth(size, state.kind);
    const applyDepth = explicit != null && !state.depthTouched;
    const isTap = state.purpose === 'tap';
    const nextDiameter = state.purpose === 'selftap'
      ? selfTapDiameter(size, state.selfTapFit, parseTolMm(state.printTol))
      : isTap
        ? Math.max(0.2, roundMm(pilotDiameter(size, state.kind, state.tap === 'none' ? 'straight' : state.tap, state.thread) + parseTolMm(state.printTol)))
        : state.kind === 'heatset' || state.purpose === 'insert'
          ? Math.max(0.2, roundMm(preset.diameter + parseTolMm(state.printTol)))
          : clearanceDiameter(size, state.clearanceFit, parseTolMm(state.printTol));
    const insertMatch = state.kind === 'heatset' || state.purpose === 'insert' ? heatsetInsertFor(size) : null;
    publish(set, get, {
      size,
      diameter: formatMmShort(nextDiameter),
      diameterTyped: false,
      diameterPicked: true,
      headDiameter: '',
      headDepth: '',
      ...(insertMatch ? { insertId: insertMatch.id } : {}),
      ...(applyDepth ? { depth: String(explicit), depthMode: 'blind' as const } : {}),
      error: null,
    });
  },

  setKind: (kind) => {
    const state = get();
    const purpose: HolePurpose = kind === 'heatset' ? 'insert' : state.purpose === 'insert' ? 'clearance' : state.purpose;
    const patch: Partial<HoleSession> = {
      kind,
      purpose,
      headDiameter: '',
      headDepth: '',
      error: null,
    };
    if (kind === 'heatset' && state.kind !== 'heatset') {
      const ins = heatsetInsertFor(state.size);
      patch.insertId = ins.id;
      patch.diameter = formatMmShort(Math.max(0.2, roundMm(ins.pilotMm + parseTolMm(state.printTol))));
      patch.diameterTyped = false;
    } else if (kind !== 'heatset' && state.kind === 'heatset') {
      patch.diameter = formatMmShort(clearanceDiameter(state.size, state.clearanceFit, parseTolMm(state.printTol)));
      patch.diameterTyped = false;
    }
    publish(set, get, patch);
  },

  setClearanceFit: (clearanceFit) => {
    const state = get();
    const diameter = formatMmShort(clearanceDiameter(state.size, clearanceFit, parseTolMm(state.printTol)));
    publish(set, get, { clearanceFit, purpose: 'clearance', diameter, diameterTyped: false, error: null });
  },

  setSelfTapFit: (selfTapFit) => {
    const state = get();
    const diameter = formatMmShort(selfTapDiameter(state.size, selfTapFit, parseTolMm(state.printTol)));
    publish(set, get, { selfTapFit, purpose: 'selftap', diameter, diameterTyped: false, error: null });
  },

  setTapStandard: (tapStandard) => {
    const state = get();
    const matching = TAP_DRILL_TABLE.filter((e) => e.standard === tapStandard);
    const first = matching.find((e) => e.label.startsWith(`${state.size}×`)) ?? matching[0];
    if (!first) return;
    const diameter = formatMmShort(Math.max(0.2, roundMm(first.tapDrillMm + parseTolMm(state.printTol))));
    publish(set, get, {
      tapStandard,
      tapEntryId: first.id,
      purpose: 'tap',
      tap: state.tap === 'none' ? 'straight' : state.tap,
      thread: tapStandard === 'metric-fine' ? 'fine' : 'coarse',
      diameter,
      diameterTyped: false,
      countersinkAngle: tapStandard === 'unc' || tapStandard === 'unf' ? '82' : '90',
      error: null,
    });
  },

  setTapEntryId: (tapEntryId) => {
    const state = get();
    const entry = TAP_DRILL_TABLE.find((e) => e.id === tapEntryId);
    if (!entry) return;
    const diameter = formatMmShort(Math.max(0.2, roundMm(entry.tapDrillMm + parseTolMm(state.printTol))));
    const sizeMatch = HOLE_SIZES.find((s) => entry.label.startsWith(`${s}×`));
    publish(set, get, {
      tapEntryId: entry.id,
      tapStandard: entry.standard,
      ...(sizeMatch ? { size: sizeMatch } : {}),
      purpose: 'tap',
      tap: state.tap === 'none' ? 'straight' : state.tap,
      thread: entry.standard === 'metric-fine' ? 'fine' : 'coarse',
      diameter,
      diameterTyped: false,
      headDiameter: '',
      headDepth: '',
      countersinkAngle: entry.standard === 'unc' || entry.standard === 'unf' ? '82' : '90',
      error: null,
    });
  },

  setInsertId: (insertId) => {
    const state = get();
    const ins = HEATSET_INSERTS.find((item) => item.id === insertId);
    if (!ins) return;
    const diameter = formatMmShort(Math.max(0.2, roundMm(ins.pilotMm + parseTolMm(state.printTol))));
    publish(set, get, {
      insertId: ins.id,
      size: ins.size,
      purpose: 'insert',
      kind: 'heatset',
      diameter,
      diameterTyped: false,
      depthMode: 'blind',
      depth: formatMmShort(ins.depthMm),
      error: null,
    });
  },

  setPressItemId: (pressItemId) => {
    const state = get();
    const item = PRESSFIT_ITEMS.find((p) => p.id === pressItemId);
    if (!item) return;
    const diameter = formatMmShort(pressFitDiameter(item.nominalOdMm, state.pressFit, parseTolMm(state.printTol)));
    publish(set, get, {
      pressItemId: item.id,
      purpose: 'pressfit',
      kind: state.kind === 'heatset' ? 'clearance' : state.kind,
      diameter,
      diameterTyped: false,
      ...(state.depthTouched ? {} : { depthMode: 'blind' as const, depth: formatMmShort(item.depthMm) }),
      error: null,
    });
  },

  setPressFit: (pressFit) => {
    const state = get();
    const item = PRESSFIT_ITEMS.find((p) => p.id === state.pressItemId) ?? PRESSFIT_ITEMS[2];
    const diameter = formatMmShort(pressFitDiameter(item.nominalOdMm, pressFit, parseTolMm(state.printTol)));
    publish(set, get, { pressFit, purpose: 'pressfit', diameter, diameterTyped: false, error: null });
  },

  setPrintTol: (printTol) => {
    const state = get();
    if (state.purpose === 'custom') {
      publish(set, get, { printTol, error: null });
      return;
    }
    const diameter = formatMmShort(computePresetDiameter({ ...state, printTol }));
    publish(set, get, { printTol, diameter, diameterTyped: false, error: null });
  },

  setHeadDiameter: (headDiameter) => publish(set, get, { headDiameter, error: null }),
  setHeadDepth: (headDepth) => publish(set, get, { headDepth, error: null }),
  setCountersinkAngle: (countersinkAngle) => publish(set, get, { countersinkAngle, error: null }),

  setXray: (xray) => set({ xray }),
  toggleXray: () => set((s) => ({ xray: !s.xray })),
  setChartOpen: (chartOpen) => set({ chartOpen }),

  applyChartEntry: (diameterMm, opts) => {
    const state = get();
    const nextDia = formatMmShort(Math.max(0.2, roundMm(diameterMm + parseTolMm(state.printTol))));
    const patch: Partial<HoleSession> = {
      diameter: nextDia,
      diameterTyped: true,
      purpose: opts?.purpose ?? 'custom',
      kind: opts?.kind ?? (state.kind === 'heatset' ? 'clearance' : state.kind),
      ...(opts?.size ? { size: opts.size } : {}),
      ...(opts?.depthMm ? { depth: formatMmShort(opts.depthMm), depthMode: 'blind' as const } : {}),
      ...(opts?.blind ? { depthMode: 'blind' as const } : {}),
      error: null,
    };
    publish(set, get, patch);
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
    publish(set, get, { diameter, diameterTyped: source === 'type', diameterPicked: true, error: null });
  },

  setTap: (tap) => {
    const state = get();
    const thread: ThreadChoice = tap === 'none' ? 'none' : state.thread === 'none' ? 'coarse' : state.thread;
    const depthMode = tap === 'bottoming' ? 'blind' : state.depthMode;
    const purpose: HolePurpose = tap === 'none' && thread === 'none' ? (state.kind === 'heatset' ? 'insert' : 'clearance') : 'tap';
    const nextDia = tap === 'none'
      ? clearanceDiameter(state.size, state.clearanceFit, parseTolMm(state.printTol))
      : Math.max(0.2, roundMm(pilotDiameter(state.size, state.kind, tap, thread) + parseTolMm(state.printTol)));
    publish(set, get, {
      tap,
      thread,
      purpose,
      depthMode,
      ...(state.diameterTyped ? {} : { diameter: formatMmShort(nextDia) }),
      error: null,
    });
  },

  setThread: (thread) => {
    const state = get();
    const tap: TapType = thread === 'none' ? 'none' : state.tap === 'none' ? 'straight' : state.tap;
    const purpose: HolePurpose = tap === 'none' && thread === 'none' ? (state.kind === 'heatset' ? 'insert' : 'clearance') : 'tap';
    const nextDia = thread === 'none'
      ? clearanceDiameter(state.size, state.clearanceFit, parseTolMm(state.printTol))
      : Math.max(0.2, roundMm(pilotDiameter(state.size, state.kind, tap, thread) + parseTolMm(state.printTol)));
    publish(set, get, {
      thread,
      tap,
      purpose,
      ...(state.diameterTyped ? {} : { diameter: formatMmShort(nextDia) }),
      error: null,
    });
  },

  setOffsetMode: (offsetMode) => {
    const state = get();
    const offset = offsetMode === 'offset' && !(Number(state.offset) > 0) ? '2' : state.offset;
    // Automatically enable X-Ray when offsetting below the face so the hole never disappears.
    const xray = offsetMode === 'offset' ? true : state.xray;
    publish(set, get, { offsetMode, offset, xray, error: null });
  },

  setOffset: (offset, source = 'type') => {
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    publish(set, get, { offset, offsetMode: 'offset', xray: true, error: null });
    void source;
  },

  setDrillPoint: (drillPoint) => {
    const state = get();
    const depthMode = drillPoint === 'flat' ? state.depthMode : 'blind';
    publish(set, get, { drillPoint, depthMode, error: null });
  },

  setTeardrop: (teardrop) => {
    publish(set, get, { teardrop, error: null });
  },

  setTeardropPeak: (rawPeak) => {
    const teardropPeak = Math.round(Math.max(0, Math.min(1, rawPeak)) * 100) / 100;
    publish(set, get, { teardropPeak, error: null });
  },

  setPlacementMode: (placementMode) => {
    const state = get();
    if (state.placementMode === placementMode) return;
    const spots = placementMode === 'single' && state.spots.length > 1
      ? [state.spots[state.activeSpot] ?? state.spots[state.spots.length - 1]]
      : state.spots;
    publish(set, get, { placementMode, spots, activeSpot: 0, error: null });
  },

  removeLastSpot: () => {
    const state = get();
    if (state.spots.length === 0) return;
    const spots = state.spots.slice(0, -1);
    const activeSpot = Math.max(0, spots.length - 1);
    publish(set, get, { spots, activeSpot, placement: spots[activeSpot] ?? null, error: null });
  },

  clearSpots: () => {
    publish(set, get, { spots: [], activeSpot: 0, placement: null, error: null });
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
    // Auto-scale starting diameter to the solid on the first placement if user hasn't picked a preset/size yet.
    const autoDia = !state.diameterPicked && !state.diameterTyped && state.spots.length === 0
      ? autoDiameterForBody(placement.bodyId)
      : null;
    // Keep the host face out of the selection so its highlight does not cover the hole.
    useSelectionStore.getState().setFace(null);
    publish(set, get, {
      spots,
      activeSpot: spots.length - 1,
      placement,
      hoverSnap: null,
      ...(autoDia != null ? { diameter: String(autoDia), purpose: 'custom' as HolePurpose } : {}),
      error: null,
    });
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
    const moved =
      current.kind === 'sketchPoint' || current.kind === 'onSketch'
        ? { ...current, at: [at[0], at[1], at[2]] as Vec3, movedFromSketch: true }
        : { ...current, at: [at[0], at[1], at[2]] as Vec3 };
    const spots = state.spots.slice();
    spots[index] = moved;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    publish(set, get, { spots, activeSpot: index, placement: moved, error: null });
  },

  setHoverSnap: (hoverSnap) => {
    const prev = get().hoverSnap;
    if (prev === hoverSnap) return;
    if (
      prev &&
      hoverSnap &&
      prev.kind === hoverSnap.kind &&
      Math.hypot(prev.at[0] - hoverSnap.at[0], prev.at[1] - hoverSnap.at[1], prev.at[2] - hoverSnap.at[2]) < 1e-4
    ) {
      return;
    }
    set({ hoverSnap });
  },

  setPreviewDrag: (previewDrag, handle = null) => {
    const nextHandle = previewDrag ? handle : null;
    if (get().previewDrag === previewDrag && get().dragHandle === nextHandle) return;
    if (previewDrag && !useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    publish(set, get, { previewDrag, dragHandle: nextHandle });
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
    const csAngle = Number(state.countersinkAngle);
    const headDia = state.kind === 'counterbore' || state.kind === 'countersink' ? optionalLengthText(state.headDiameter) : undefined;
    const headDep = state.kind === 'counterbore' ? optionalLengthText(state.headDepth) : undefined;
    const angle = state.kind === 'countersink' && Number.isFinite(csAngle) && csAngle > 0 && csAngle < 180 ? csAngle : undefined;
    useKernelStore.getState().regeneratePreview(
      holePreviewDocument(useDocumentStore.getState().document, {
        size: state.size,
        kind: state.kind,
        depthMode: state.depthMode,
        depth: state.depthMode === 'blind' ? lengthText(state.depth) : undefined,
        diameter: lengthText(state.diameter),
        headDiameter: headDia,
        headDepth: headDep,
        countersinkAngle: angle,
        tap: state.tap,
        thread: state.thread,
        offsetMode: state.offsetMode,
        offset: state.offsetMode === 'offset' ? lengthText(state.offset) : undefined,
        drillPoint: state.drillPoint,
        teardrop: state.teardrop,
        teardropPeak: state.teardropPeak,
        reversed: state.reversed,
        placementMode: state.placementMode,
        spots: state.spots.map(spotRecord),
        body: placement.bodyId,
        placement: placement.kind,
        at: placement.at,
        normal: placement.normal,
        movedFromSketch: placement.kind !== 'face' && placement.movedFromSketch ? true : undefined,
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
    const csAngle = Number(state.countersinkAngle);
    const headDiaText = state.kind === 'counterbore' || state.kind === 'countersink' ? optionalLengthText(state.headDiameter) : undefined;
    const headDepText = state.kind === 'counterbore' ? optionalLengthText(state.headDepth) : undefined;
    const angleVal = state.kind === 'countersink' && Number.isFinite(csAngle) && csAngle > 0 && csAngle < 180 ? csAngle : undefined;
    const shared = {
      size: state.size,
      kind: state.kind,
      purpose: state.purpose,
      depthMode: state.depthMode,
      reversed: state.reversed,
      body: placement.bodyId,
      placement: placement.kind,
      at: placement.at,
      normal: placement.normal,
      ...(placement.kind !== 'face' && placement.movedFromSketch ? { movedFromSketch: true } : {}),
      diameter: lengthText(state.diameter),
      ...(headDiaText ? { headDiameter: headDiaText } : {}),
      ...(headDepText ? { headDepth: headDepText } : {}),
      ...(angleVal != null ? { countersinkAngle: angleVal } : {}),
      tap: state.tap,
      thread: state.thread,
      offsetMode: state.offsetMode,
      drillPoint: state.drillPoint,
      ...(state.teardrop !== 'off' ? { teardrop: state.teardrop, teardropPeak: state.teardropPeak } : {}),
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
      purpose: state.purpose,
      depthMode: state.depthMode,
      diameter: toExpression(lengthText(state.diameter), 'length'),
      headDiameter: headDiaText ? toExpression(headDiaText, 'length') : undefined,
      headDepth: headDepText ? toExpression(headDepText, 'length') : undefined,
      countersinkAngle: angleVal,
      tap: state.tap,
      thread: state.thread,
      offsetMode: state.offsetMode,
      offset: state.offsetMode === 'offset' ? toExpression(lengthText(state.offset), 'length') : undefined,
      drillPoint: state.drillPoint,
      teardrop: state.teardrop !== 'off' ? state.teardrop : undefined,
      teardropPeak: state.teardrop !== 'off' ? state.teardropPeak : undefined,
      reversed: state.reversed,
      placementMode: state.placementMode,
      spots: state.spots.map(spotRecord),
      body: placement.bodyId,
      placement: placement.kind,
      at: placement.at,
      normal: placement.normal,
      movedFromSketch: placement.kind !== 'face' && placement.movedFromSketch ? true : undefined,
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
      set({
        active: false,
        editingId: null,
        placement: null,
        spots: [],
        arrow: null,
        diameterArrow: null,
        previewDrag: false,
        dragHandle: null,
        xray: false,
        chartOpen: false,
        hoverSnap: null,
        error: null,
      });
      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        activateTool('hole', 'Solid');
        set({
          active: true,
          editingId,
          purpose: state.purpose,
          size: state.size,
          kind: state.kind,
          clearanceFit: state.clearanceFit,
          selfTapFit: state.selfTapFit,
          tapStandard: state.tapStandard,
          tapEntryId: state.tapEntryId,
          insertId: state.insertId,
          pressItemId: state.pressItemId,
          pressFit: state.pressFit,
          printTol: state.printTol,
          depthMode: state.depthMode,
          depth: state.depth,
          depthTyped: state.depthTyped,
          depthTouched: state.depthTouched,
          diameter: state.diameter,
          diameterTyped: state.diameterTyped,
          headDiameter: state.headDiameter,
          headDepth: state.headDepth,
          countersinkAngle: state.countersinkAngle,
          xray: state.xray,
          chartOpen: state.chartOpen,
          tap: state.tap,
          thread: state.thread,
          offsetMode: state.offsetMode,
          offset: state.offset,
          drillPoint: state.drillPoint,
          teardrop: state.teardrop,
          teardropPeak: state.teardropPeak,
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
