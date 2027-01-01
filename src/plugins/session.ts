/**
 * Generic interactive session for any declarative Kerno plugin (`src/plugins/session.ts`).
 *
 * Supports Kerno's full native multi-step placement workflow:
 *   1. `plane` input -> Origin XY/XZ/YZ 3D cards, construction planes, or solid faces
 *   2. `point` input -> on-plane point pick with Origin/vertex snapping & crosshair cursor
 *   3. `size` -> live 3D B-Rep preview + multi-axis 3D drag arrows (`x`, `y`, `normal`)
 */
import * as THREE from 'three';
import { create } from 'zustand';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import { mintId } from '../core/document/edit';
import { BUILTIN_DATUMS, type DocumentModel, type FeatureNode } from '../core/document/types';
import { datumIdForPlane, planeForDatumId, splitToolRefs, type SplitBodyToolRef } from '../solid/splitBody';
import type { DraftPlaneSource } from '../solid/draft';
import {
  angleDeg as evalAngleDeg,
  lengthMm as evalLengthMm,
  parameterContext,
  toExpression,
  toLengthExpression,
  userLengthMm,
  type ExpressionInput,
} from '../core/expressions/parameters';
import type { TopoRef } from '../core/naming/topoRef';
import { useKernelStore } from '../kernel/client';
import { pickedFaceOf, regionKeysOf, useSelectionStore } from '../session/selection';
import type { CircleMode, TangentCurve2D } from '../sketch/circle';
import { documentLoops, interiorPoint, loopLineKey, pointInRegion } from '../sketch/loops';
import { useSketchStore } from '../sketch/store';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { lastSolidBodyId } from '../solid/extrude';
import {
  loftFeatureParams,
  loftSectionRefKey,
  storedLoftSections,
  type LoftEndCondition,
  type LoftSectionInput,
} from '../solid/loft';
import { buildMoveMatrix, computeAlignTransform, type AlignPick } from '../solid/alignMath';
import { inferRevolveOperation, type RevolveAxisRef } from '../solid/revolveMath';
import { datumSweepFrame } from '../solid/sweep';
import { findSketch } from '../sketch/model';
import { PLUGIN_PREVIEW_ID } from '../solid/filletPreview';
import { clearHeldPrimitivePreview, holdPrimitivePreview } from '../solid/primitivePreviewHold';
import type { PrimitivePlane } from '../solid/sphere';
import type { SphereHoverCenter, SphereHoverPlane } from '../solid/primitivePick';
import { clearPrimitiveHelperLines, setPrimitiveHelperLines } from '../solid/primitiveSnap';
import { formatUserLength } from '../core/expressions/units';
import { requestDragFocus } from '../ui/dragInput';
import './command';
import { matchesPluginCondition } from './condition';
import {
  fastPreviewOverlapsAnySolid,
  fastPreviewTouchesAnySolid,
  tryBuildFastPluginPreview,
} from './fastPreview';
import { defaultPluginInputValues } from './loader';
import { evaluateSketchPlugin } from './sketchPluginEval';
import type {
  KernoPluginDef,
  PluginAngleInputDef,
  PluginAxisValue,
  PluginBodyValue,
  PluginEdgeValue,
  PluginFaceValue,
  PluginLengthInputDef,
  PluginNumberInputDef,
  PluginPathValue,
  PluginPlaneValue,
  PluginPointPairValue,
  PluginPointValue,
  PluginProfileValue,
  PluginVec3,
} from './types';

const PREVIEW_FEATURE_ID = PLUGIN_PREVIEW_ID;

/** Lookup callback registered by `src/plugins/registry.ts` to avoid circular imports. */
let pluginDefLookup: (id: string) => KernoPluginDef | null = () => null;

export function setPluginDefLookup(fn: (id: string) => KernoPluginDef | null): void {
  pluginDefLookup = fn;
}

export function getPluginDefById(id: string): KernoPluginDef | null {
  return pluginDefLookup(id);
}

export type PluginCircleDrawMode = CircleMode;

export type PluginPickMode =
  | { kind: 'plane'; inputId: string }
  | { kind: 'point'; inputId: string; planeInputId?: string }
  | { kind: 'pointPair'; inputId: string; stage: 'start' | 'end' }
  | { kind: 'axis'; inputId: string }
  | { kind: 'footprint'; pointInputId: string; planeInputId?: string; xInputId: string; yInputId: string }
  | {
      kind: 'circle-footprint';
      pointInputId: string;
      planeInputId?: string;
      diameterInputId: string;
      points: PluginVec3[];
      tangentCurves: TangentCurve2D[];
    }
  | { kind: 'face'; inputId: string }
  | { kind: 'faces'; inputId: string; sameBody?: boolean }
  | { kind: 'edges'; inputId: string }
  | { kind: 'body'; inputId: string }
  | { kind: 'bodies'; inputId: string }
  | { kind: 'features'; inputId: string }
  | { kind: 'path'; inputId: string }
  | { kind: 'profile'; inputId: string }
  | { kind: 'alignPick'; inputId: string }
  | { kind: 'helper-line'; returnPickMode: PluginPickMode; planeInputId?: string; startPoint: PluginVec3 | null }
  | null;

export interface PluginToolState {
  active: boolean;
  pluginId: string | null;
  editingId: string | null;
  editingLegacyType: 'solid.box' | 'solid.sphere' | 'solid.cylinder' | 'solid.torus' | 'solid.coil' | 'solid.pipe' | 'solid.shell' | 'solid.splitBody' | 'solid.mirror' | 'solid.scale' | 'solid.draft' | 'solid.combine' | 'solid.patternRect' | 'solid.patternCirc' | 'solid.patternPath' | 'solid.sweep' | 'solid.revolve' | 'solid.loft' | 'solid.align' | null;
  values: Record<string, unknown>;
  pickMode: PluginPickMode;
  circleMode: PluginCircleDrawMode;
  hoverPlane: SphereHoverPlane | null;
  hoverPoint: SphereHoverCenter | null;
  hoverPath: PluginPathValue | null;
  hoverBodyId: string | null;
  hoverFeatureId: string | null;
  hoverEdge: { body: string; name: string } | null;
  hoverDatumAxis: 'x' | 'y' | 'z' | null;
  hoverAxisLine: {
    kind: 'edge' | 'sketchLine';
    bodyId?: string;
    edgeName?: string;
    sketchId?: string;
    lineId?: string;
    start: PluginVec3;
    end: PluginVec3;
  } | null;
  hoveredTangentCurve: TangentCurve2D | null;
  helperLines: { a: PluginVec3; b: PluginVec3 }[];
  showOriginPicker: boolean;
  operationChosen: boolean;
  renderMode: 'brep' | 'mesh';
  /** Which gizmo-bound length input is currently active (receives click-a-face distance snap). */
  activeGizmoInputId: string | null;
  /** Active ordered section index for Loft (lights up its 3D twist ring). */
  activeLoftSectionIndex: number | null;
  /** Hovered Align entity (face / cylinder / edge / vertex) for reticle preview. */
  hoverAlignPick: AlignPick | null;
  error: string | null;

  open: (pluginId: string) => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setRenderMode: (mode: 'brep' | 'mesh') => void;
  setValue: (inputId: string, value: unknown, source?: 'type' | 'drag') => void;
  setActiveGizmoInputId: (inputId: string | null) => void;
  setHoverPlane: (hover: SphereHoverPlane | null) => void;
  setHoverPoint: (hover: SphereHoverCenter | null) => void;
  setHoverPath: (hover: PluginPathValue | null) => void;
  setHoverBodyId: (bodyId: string | null) => void;
  setHoverFeatureId: (featureId: string | null) => void;
  setHoverEdge: (edge: { body: string; name: string } | null) => void;
  setHoverDatumAxis: (axis: 'x' | 'y' | 'z' | null) => void;
  setHoverAxisLine: (line: PluginToolState['hoverAxisLine']) => void;
  setHoveredTangentCurve: (curve: TangentCurve2D | null) => void;
  startPickingPath: (inputId: string) => void;
  pickPath: (path: PluginPathValue) => void;
  clearPath: (inputId: string) => void;
  startPickingProfile: (inputId: string) => void;
  pickProfile: (profile: PluginProfileValue, additive?: boolean) => void;
  clearProfile: (inputId: string) => void;
  setActiveLoftSection: (index: number | null) => void;
  moveLoftSection: (index: number, delta: -1 | 1) => void;
  removeLoftSection: (index: number) => void;
  setLoftSectionTwist: (index: number, twist: string) => void;
  startPickingAlign: (inputId: string) => void;
  pickAlign: (pick: AlignPick) => void;
  clearAlignPick: (inputId: string) => void;
  setHoverAlignPick: (pick: AlignPick | null) => void;
  rotateAlign90: () => void;
  nudgeRevolveOperation: (cutsMaterial: boolean) => void;
  startPickingPlane: (inputId: string) => void;
  pickPlane: (plane: PrimitivePlane, faceRef?: TopoRef | null, inputIdOverride?: string) => void;
  clearPlane: (inputId: string) => void;
  toggleOriginPicker: () => void;
  cyclePickStep: () => boolean;
  restoreWithPlane: (
    pluginId: string,
    prevValues: Record<string, unknown>,
    planeInputId: string,
    plane: PrimitivePlane,
  ) => void;
  startPickingPoint: (inputId: string, planeInputId?: string) => void;
  pickPoint: (uv: [number, number], point: PluginVec3) => void;
  startPickingPointPair: (inputId: string) => void;
  pickPointPair: (point: PluginVec3) => void;
  clearPointPair: (inputId: string) => void;
  startPickingAxis: (inputId: string) => void;
  pickAxis: (axis: PluginAxisValue) => void;
  setDatumAxis: (inputId: string, datum: 'x' | 'y' | 'z') => void;
  clearAxis: (inputId: string) => void;
  previewFootprint: (xMm: number, yMm: number) => void;
  confirmFootprint: (xMm?: number, yMm?: number) => void;
  previewCircleFootprint: (diameterMm: number, centerOverride?: { point: PluginVec3; uv: [number, number] }) => void;
  advanceCircleFootprint: (point: PluginVec3) => void;
  pickTangentCurve: (curve: TangentCurve2D, pointInputId: string, planeInputId?: string) => void;
  confirmCircleFootprint: (diameterMm?: number, centerOverride?: { point: PluginVec3; uv: [number, number] }) => void;
  setCircleMode: (mode: PluginCircleDrawMode) => void;
  clearPoint: (inputId: string) => void;
  startPickingFace: (inputId: string) => void;
  pickFace: (face: PluginFaceValue) => void;
  clearFace: (inputId: string) => void;
  startPickingFaces: (inputId: string, sameBody?: boolean) => void;
  toggleFace: (inputId: string, face: PluginFaceValue, sameBody?: boolean) => void;
  clearFaces: (inputId: string) => void;
  startPickingEdges: (inputId: string) => void;
  toggleEdge: (inputId: string, edge: PluginEdgeValue) => void;
  clearEdges: (inputId: string) => void;
  startPickingBody: (inputId: string) => void;
  pickBody: (inputId: string, body: PluginBodyValue) => void;
  clearBody: (inputId: string) => void;
  startPickingBodies: (inputId: string) => void;
  toggleBody: (inputId: string, body: PluginBodyValue) => void;
  setBodies: (inputId: string, bodyIds: string[], additive?: boolean) => void;
  clearBodies: (inputId: string) => void;
  startPickingFeatures: (inputId: string) => void;
  toggleFeature: (inputId: string, featureId: string) => void;
  clearFeatures: (inputId: string) => void;
  pickSketchCurvePlane: (
    sketchId: string,
    lineId: string,
    plane: 'xy' | 'xz' | 'yz',
    placement: { origin: PluginVec3; x: PluginVec3; y: PluginVec3; normal: PluginVec3 } | null | undefined,
    additive: boolean,
  ) => void;
  startHelperLine: (planeInputId?: string) => void;
  placeHelperLinePoint: (point: PluginVec3) => void;
  cancelHelperLine: () => boolean;
  clearHelperLines: () => void;
  commit: () => boolean;
}

export function getActivePluginDef(
  state: Pick<PluginToolState, 'active' | 'pluginId'>,
): KernoPluginDef | null {
  if (!state.active || !state.pluginId) return null;
  return pluginDefLookup(state.pluginId);
}

export function getPluginGizmoArrowInputs(
  def: KernoPluginDef | null,
  values?: Record<string, unknown>,
): (PluginLengthInputDef | PluginNumberInputDef)[] {
  if (!def) return [];
  const out: (PluginLengthInputDef | PluginNumberInputDef)[] = [];
  for (const inp of def.inputs) {
    if ((inp.type === 'length' || inp.type === 'number') && inp.gizmo) {
      if (values && !isPluginInputVisible(inp, values)) continue;
      out.push(inp);
    }
  }
  // When a Reference Face distance arrow (`scale-distance`) is active, show only that arrow
  // instead of overlapping with the default bounding-box scale arrows.
  const distArrow = out.find((i) => i.gizmo === 'scale-distance');
  if (distArrow) return [distArrow];
  return out;
}

export function getPluginAngleGizmoInput(
  def: KernoPluginDef | null,
  values?: Record<string, unknown>,
): PluginAngleInputDef | null {
  if (!def) return null;
  for (const inp of def.inputs) {
    if (inp.type === 'angle' && inp.gizmo === 'angle') {
      if (values && !isPluginInputVisible(inp, values)) continue;
      return inp;
    }
  }
  return null;
}

export function getPluginSecondAngleGizmoInput(
  def: KernoPluginDef | null,
  values?: Record<string, unknown>,
): PluginAngleInputDef | null {
  if (!def) return null;
  for (const inp of def.inputs) {
    if (inp.type === 'angle' && inp.gizmo === 'angle2') {
      if (values && !isPluginInputVisible(inp, values)) continue;
      return inp;
    }
  }
  return null;
}

export function parsePluginLengthMm(raw: unknown): number | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  try {
    const doc = useDocumentStore.getState().document;
    const mm = userLengthMm(text, parameterContext(doc));
    return Number.isFinite(mm) ? mm : null;
  } catch {
    return null;
  }
}

function shouldAutoShowOrigin(def: KernoPluginDef | null, pickMode: PluginPickMode): boolean {
  if (!def || pickMode?.kind !== 'plane') return false;
  const planeInp = def.inputs.find((i) => i.id === pickMode.inputId && i.type === 'plane');
  // Split Body (`overlay: 'cut'`) keeps Origin planes off by default so they don't obstruct face picking;
  // other tools (Primitives, Mirror, etc.) show Origin planes immediately when picking a plane.
  return !(planeInp && planeInp.type === 'plane' && planeInp.overlay === 'cut');
}

function samePluginPlane(a: PluginPlaneValue, b: PluginPlaneValue): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'datum') return a.datum === b.datum;
  if (a.kind === 'construction') return a.constructionId === b.constructionId;
  if (a.kind === 'face') {
    if (a.body !== b.body) return false;
    if (a.faceName && b.faceName && a.faceName !== b.faceName) return false;
    return Math.hypot(a.origin[0] - b.origin[0], a.origin[1] - b.origin[1], a.origin[2] - b.origin[2]) < 1e-2;
  }
  if (a.kind === 'sketchCurve') {
    return a.sketchId === b.sketchId && JSON.stringify(a.lineIds ?? []) === JSON.stringify(b.lineIds ?? []);
  }
  return false;
}

function planeInputHasValue(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return Boolean(v);
}

export function activePluginPlane(
  def: KernoPluginDef,
  values: Record<string, unknown>,
  planeInputId?: string,
): PrimitivePlane | null {
  const unwrap = (raw: unknown): PluginPlaneValue | null =>
    Array.isArray(raw) ? ((raw[0] as PluginPlaneValue | undefined) ?? null) : ((raw as PluginPlaneValue | null | undefined) ?? null);
  if (planeInputId) {
    const p = unwrap(values[planeInputId]);
    if (p && p.kind !== 'sketchCurve' && Array.isArray(p.origin) && Array.isArray(p.normal)) return p as PrimitivePlane;
  }
  for (const inp of def.inputs) {
    if (inp.type === 'plane') {
      const p = unwrap(values[inp.id]);
      if (p && p.kind !== 'sketchCurve' && Array.isArray(p.origin) && Array.isArray(p.normal)) return p as PrimitivePlane;
    }
  }
  return null;
}

export function isPluginInputVisible(
  inp: KernoPluginDef['inputs'][number],
  values: Record<string, unknown>,
): boolean {
  if ('visibleWhen' in inp && inp.visibleWhen) {
    return matchesPluginCondition(inp.visibleWhen, values);
  }
  return true;
}

export function pluginScaleBodiesBoxAndAnchor(
  values: Record<string, unknown>,
  solids: readonly { bodyId?: string; faces: readonly { positions: Float32Array }[] }[],
): {
  min: [number, number, number];
  max: [number, number, number];
  anchor: [number, number, number];
} | null {
  const rawBodies = Array.isArray(values.bodies)
    ? (values.bodies as Array<{ bodyId?: string } | string>)
    : [];
  const bodyIds = rawBodies
    .map((b) => (typeof b === 'string' ? b : b?.bodyId ?? ''))
    .filter(Boolean);
  if (bodyIds.length === 0) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let found = false;
  for (const s of solids) {
    if (!s.bodyId || !bodyIds.includes(s.bodyId)) continue;
    for (const face of s.faces) {
      const pos = face.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const x = pos[i]!;
        const y = pos[i + 1]!;
        const z = pos[i + 2]!;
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
  const anchorMode = String(values.anchor ?? 'center');
  const ptVal = values.point as PluginPointValue | null | undefined;
  let anchor: [number, number, number];
  if (anchorMode === 'origin') {
    anchor = [0, 0, 0];
  } else if (anchorMode === 'point' && ptVal && Array.isArray(ptVal.point)) {
    anchor = ptVal.point;
  } else {
    anchor = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ], anchor };
}

export function bodyValueForSolidId(bodyId: string): PluginBodyValue {
  const solid = useKernelStore.getState().solids.find((s) => s.bodyId === bodyId);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  if (solid) {
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const x = pos[i]!;
        const y = pos[i + 1]!;
        const z = pos[i + 2]!;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
  }
  const origin: PluginVec3 = Number.isFinite(minX)
    ? [(minX + maxX) * 0.5, (minY + maxY) * 0.5, maxZ]
    : [0, 0, 0];
  return {
    bodyId,
    origin,
    normal: [0, 0, 1],
    x: [1, 0, 0],
    y: [0, 1, 0],
  };
}

export function activePluginGizmoFrame(
  def: KernoPluginDef,
  values: Record<string, unknown>,
): { origin: PluginVec3; x: PluginVec3; y: PluginVec3; normal: PluginVec3 } {
  const plane = activePluginPlane(def, values);
  const pointVals: PluginPointValue[] = [];
  for (const inp of def.inputs) {
    if (!isPluginInputVisible(inp, values)) continue;
    if (inp.type === 'point') {
      const pt = values[inp.id] as PluginPointValue | null | undefined;
      if (pt && Array.isArray(pt.point)) {
        pointVals.push(pt);
      }
    }
  }
  if (plane) {
    // When a plugin has two visible on-plane points (e.g. 2-Point Slot), center the gizmo
    // frame at their midpoint with X aligned from p1 -> p2 and Y perpendicular on the plane.
    if (pointVals.length >= 2) {
      const a = pointVals[0]!.point;
      const b = pointVals[1]!.point;
      const mid: PluginVec3 = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-5) {
        const x: PluginVec3 = [dx / len, dy / len, dz / len];
        const n = plane.normal;
        const yRaw: PluginVec3 = [
          n[1] * x[2] - n[2] * x[1],
          n[2] * x[0] - n[0] * x[2],
          n[0] * x[1] - n[1] * x[0],
        ];
        const yLen = Math.hypot(yRaw[0], yRaw[1], yRaw[2]) || 1;
        const y: PluginVec3 = [yRaw[0] / yLen, yRaw[1] / yLen, yRaw[2] / yLen];
        return { origin: mid, x, y, normal: plane.normal };
      }
      return { origin: mid, x: plane.x, y: plane.y, normal: plane.normal };
    }
    const pointVal = pointVals[0] ?? null;
    return {
      origin: pointVal ? pointVal.point : plane.origin,
      x: plane.x,
      y: plane.y,
      normal: plane.normal,
    };
  }
  for (const inp of def.inputs) {
    if (!isPluginInputVisible(inp, values)) continue;
    if (inp.type === 'face') {
      const f = values[inp.id] as PluginFaceValue | null | undefined;
      if (f && Array.isArray(f.origin) && Array.isArray(f.normal)) {
        return { origin: f.origin, x: f.x, y: f.y, normal: f.normal };
      }
    }
    if (inp.type === 'faces') {
      const list = values[inp.id] as PluginFaceValue[] | null | undefined;
      const f = Array.isArray(list) ? list[0] : null;
      if (f && Array.isArray(f.origin) && Array.isArray(f.normal)) {
        return { origin: f.origin, x: f.x, y: f.y, normal: f.normal };
      }
    }
    if (inp.type === 'body') {
      const b = values[inp.id] as PluginBodyValue | null | undefined;
      if (b && Array.isArray(b.origin) && Array.isArray(b.normal)) {
        return { origin: b.origin, x: b.x, y: b.y, normal: b.normal };
      }
    }
  }
  return { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] };
}

function nextRequiredPickMode(
  def: KernoPluginDef,
  values: Record<string, unknown>,
): PluginPickMode {
  for (const inp of def.inputs) {
    if (!isPluginInputVisible(inp, values)) continue;
    if (inp.type === 'plane' && !inp.optional && !planeInputHasValue(values[inp.id])) {
      return { kind: 'plane', inputId: inp.id };
    }
    if (inp.type === 'point' && !inp.optional && !values[inp.id]) {
      return { kind: 'point', inputId: inp.id, planeInputId: inp.on };
    }
    if (inp.type === 'face' && !inp.optional && !values[inp.id]) {
      return { kind: 'face', inputId: inp.id };
    }
    if (inp.type === 'faces' && !inp.optional) {
      const list = values[inp.id];
      if (!Array.isArray(list) || list.length === 0) {
        return { kind: 'faces', inputId: inp.id, sameBody: inp.sameBody };
      }
    }
    if (inp.type === 'edges' && !inp.optional) {
      const list = values[inp.id];
      if (!Array.isArray(list) || list.length === 0) {
        return { kind: 'edges', inputId: inp.id };
      }
    }
    if (inp.type === 'body' && !inp.optional && !values[inp.id]) {
      return { kind: 'body', inputId: inp.id };
    }
    if (inp.type === 'bodies' && !inp.optional) {
      const list = values[inp.id];
      if (!Array.isArray(list) || list.length === 0) {
        return { kind: 'bodies', inputId: inp.id };
      }
    }
    if (inp.type === 'features' && !inp.optional) {
      const list = values[inp.id];
      if (!Array.isArray(list) || list.length === 0) {
        return { kind: 'features', inputId: inp.id };
      }
    }
    if (inp.type === 'path' && !inp.optional && !values[inp.id]) {
      return { kind: 'path', inputId: inp.id };
    }
    if (inp.type === 'profile' && !inp.optional) {
      const val = values[inp.id];
      if (inp.multiple ? !Array.isArray(val) || val.length === 0 : !val) {
        return { kind: 'profile', inputId: inp.id };
      }
    }
    if (inp.type === 'alignPick' && !inp.optional && !values[inp.id]) {
      return { kind: 'alignPick', inputId: inp.id };
    }
    if (inp.type === 'axis' && !inp.optional && !values[inp.id]) {
      return { kind: 'axis', inputId: inp.id };
    }
  }
  return null;
}

function serializePluginValues(
  def: KernoPluginDef,
  values: Record<string, unknown>,
): {
  stored: Record<string, unknown>;
  faceRefs: Record<string, TopoRef>;
  facesRefs: Record<string, TopoRef[]>;
  edgesRefs: Record<string, TopoRef[]>;
} {
  const stored: Record<string, unknown> = {};
  const faceRefs: Record<string, TopoRef> = {};
  const facesRefs: Record<string, TopoRef[]> = {};
  const edgesRefs: Record<string, TopoRef[]> = {};
  for (const inp of def.inputs) {
    const raw = values[inp.id];
    if (inp.type === 'length') {
      stored[inp.id] = toExpression(String(raw ?? inp.default ?? '20'), 'length');
    } else if (inp.type === 'angle') {
      stored[inp.id] = toExpression(String(raw ?? inp.default ?? '0'), 'angle');
    } else if (inp.type === 'face') {
      const f = raw as PluginFaceValue | null | undefined;
      if (f) {
        stored[inp.id] = {
          bodyId: f.bodyId,
          faceName: f.faceName,
          ...(f.pickToken ? { pickToken: f.pickToken } : {}),
          origin: f.origin,
          normal: f.normal,
          x: f.x,
          y: f.y,
        };
        if (f.faceRef) faceRefs[inp.id] = f.faceRef;
      } else {
        stored[inp.id] = null;
      }
    } else if (inp.type === 'faces') {
      const list = Array.isArray(raw) ? (raw as PluginFaceValue[]) : [];
      stored[inp.id] = list.map((f) => ({
        bodyId: f.bodyId,
        faceName: f.faceName,
        ...(f.pickToken ? { pickToken: f.pickToken } : {}),
        origin: f.origin,
        normal: f.normal,
        x: f.x,
        y: f.y,
      }));
      const refsList = list.map((f) => f.faceRef).filter((r): r is TopoRef => Boolean(r));
      if (refsList.length > 0) facesRefs[inp.id] = refsList;
    } else if (inp.type === 'edges') {
      const list = Array.isArray(raw) ? (raw as PluginEdgeValue[]) : [];
      stored[inp.id] = list.map((e) => ({
        bodyId: e.bodyId,
        edgeName: e.edgeName,
      }));
      const refsList = list.map((e) => e.ref).filter((r): r is TopoRef => Boolean(r));
      if (refsList.length > 0) edgesRefs[inp.id] = refsList;
    } else if (inp.type === 'plane') {
      const packPlane = (p: PluginPlaneValue) => ({
        kind: p.kind,
        ...(p.datum ? { datum: p.datum } : {}),
        ...(p.constructionId ? { constructionId: p.constructionId } : {}),
        ...(p.body ? { body: p.body } : {}),
        ...(p.faceName ? { faceName: p.faceName } : {}),
        origin: p.origin,
        x: p.x,
        y: p.y,
        normal: p.normal,
        ...(p.kind === 'sketchCurve'
          ? {
              sketchId: p.sketchId,
              lineIds: p.lineIds ?? [],
              sketchPlane: p.sketchPlane,
              sketchPlacement: p.sketchPlacement ?? null,
            }
          : {}),
      });
      if (Array.isArray(raw)) {
        const list = raw as PluginPlaneValue[];
        stored[inp.id] = list.map(packPlane);
        list.forEach((p, idx) => {
          if (p.faceRef) faceRefs[`${inp.id}:${idx}`] = p.faceRef;
        });
      } else {
        const p = raw as PluginPlaneValue | null | undefined;
        if (p) {
          stored[inp.id] = packPlane(p);
          if (p.faceRef) faceRefs[inp.id] = p.faceRef;
        } else {
          stored[inp.id] = null;
        }
      }
    } else if (inp.type === 'point') {
      const pt = raw as PluginPointValue | null | undefined;
      stored[inp.id] = pt ? { point: pt.point, uv: pt.uv } : null;
    } else {
      stored[inp.id] = raw;
    }
  }
  return { stored, faceRefs, facesRefs, edgesRefs };
}

export function hydrateValuesFromFeature(
  def: KernoPluginDef,
  feature: FeatureNode,
): Record<string, unknown> {
  const defaults = defaultPluginInputValues(def);
  const saved =
    feature.params.values && typeof feature.params.values === 'object'
      ? (feature.params.values as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = { ...defaults };
  for (const inp of def.inputs) {
    const raw = saved[inp.id];
    if (raw === undefined) continue;
    if (inp.type === 'length' || inp.type === 'angle') {
      if (typeof raw === 'object' && raw !== null && 'expr' in raw) {
        out[inp.id] = String((raw as { expr: string }).expr);
      } else {
        out[inp.id] = String(raw);
      }
    } else if (inp.type === 'face' || inp.type === 'plane') {
      if (inp.type === 'plane' && Array.isArray(raw)) {
        out[inp.id] = (raw as Record<string, unknown>[]).map((obj, idx) => {
          const refEntry = feature.refs[`face:${inp.id}:${idx}`];
          const faceRef =
            refEntry && !Array.isArray(refEntry) && refEntry.kind === 'topo'
              ? (refEntry as TopoRef)
              : undefined;
          return { ...obj, ...(faceRef ? { faceRef } : {}) };
        });
      } else {
        const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
        const refEntry = feature.refs[`face:${inp.id}`];
        const faceRef =
          refEntry && !Array.isArray(refEntry) && refEntry.kind === 'topo'
            ? (refEntry as TopoRef)
            : undefined;
        out[inp.id] = obj ? { ...obj, ...(faceRef ? { faceRef } : {}) } : null;
      }
    } else if (inp.type === 'faces') {
      const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
      const refEntry = feature.refs[`faces:${inp.id}`];
      const refList = Array.isArray(refEntry) ? refEntry : refEntry ? [refEntry] : [];
      out[inp.id] = list.map((obj, idx) => {
        const r = refList[idx];
        const faceRef = r && r.kind === 'topo' ? (r as TopoRef) : undefined;
        return { ...obj, ...(faceRef ? { faceRef } : {}) };
      });
    } else if (inp.type === 'edges') {
      const list = Array.isArray(raw) ? (raw as Record<string, unknown>[]) : [];
      const refEntry = feature.refs[`edges:${inp.id}`];
      const refList = Array.isArray(refEntry) ? refEntry : refEntry ? [refEntry] : [];
      out[inp.id] = list.map((obj, idx) => {
        const r = refList[idx];
        const ref = r && r.kind === 'topo' ? (r as TopoRef) : undefined;
        return { ...obj, ...(ref ? { ref } : {}) };
      });
    } else {
      out[inp.id] = raw;
    }
  }
  return out;
}

function buildPreviewDoc(
  doc: DocumentModel,
  def: KernoPluginDef,
  values: Record<string, unknown>,
  editingId: string | null,
): DocumentModel | null {
  for (const inp of def.inputs) {
    if (!isPluginInputVisible(inp, values)) continue;
    if ((inp.type === 'face' || inp.type === 'body' || inp.type === 'point' || inp.type === 'path') && !inp.optional && !values[inp.id]) {
      return null;
    }
    if (inp.type === 'plane' && !inp.optional && !planeInputHasValue(values[inp.id])) {
      return null;
    }
    if (inp.type === 'faces' && !inp.optional) {
      const list = values[inp.id];
      if (!Array.isArray(list) || list.length === 0) return null;
    }
    if (inp.type === 'bodies' && !inp.optional) {
      const list = values[inp.id];
      if (!Array.isArray(list) || list.length === 0) return null;
    }
    if (inp.type === 'features' && !inp.optional) {
      const list = values[inp.id];
      if (!Array.isArray(list) || list.length === 0) return null;
    }
  }
  const { stored, faceRefs, facesRefs, edgesRefs } = serializePluginValues(def, values);
  const refs: Record<string, TopoRef | TopoRef[]> = {};
  for (const [k, ref] of Object.entries(faceRefs)) {
    refs[`face:${k}`] = ref;
  }
  for (const [k, list] of Object.entries(facesRefs)) {
    refs[`faces:${k}`] = list;
  }
  for (const [k, list] of Object.entries(edgesRefs)) {
    refs[`edges:${k}`] = list;
  }
  const previewFeature: FeatureNode = {
    id: editingId ?? PREVIEW_FEATURE_ID,
    type: 'plugin.feature',
    typeVersion: 1,
    name: def.name,
    suppressed: false,
    params: {
      pluginId: def.id,
      pluginVersion: def.version ?? '1.0.0',
      pluginName: def.name,
      values: stored,
    },
    refs,
    status: 'ok',
  };

  const limit =
    doc.rollbackIndex !== null && doc.rollbackIndex !== undefined
      ? Math.min(doc.rollbackIndex, doc.features.length)
      : doc.features.length;
  const prefix = doc.features.slice(0, limit).filter((f) => f.id !== editingId);
  return {
    ...doc,
    features: [...prefix, previewFeature],
    rollbackIndex: null,
  };
}

let previewTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePluginPreview(): void {
  if (previewTimer) clearTimeout(previewTimer);
  const stateNow = usePluginToolStore.getState();
  const defNow = getActivePluginDef(stateNow);
  const inFootprint =
    stateNow.pickMode?.kind === 'footprint' || stateNow.pickMode?.kind === 'circle-footprint';
  if (
    !defNow ||
    defNow.livePreview === false ||
    inFootprint ||
    nextRequiredPickMode(defNow, stateNow.values) !== null
  ) {
    useKernelStore.getState().clearPreview();
    return;
  }
  const docNow = useDocumentStore.getState().document;
  // If the plugin can render via fast main-thread Three.js primitives, skip the WASM worker!
  if (tryBuildFastPluginPreview(defNow, stateNow.values, docNow) !== null) {
    useKernelStore.getState().clearPreview();
    return;
  }
  previewTimer = setTimeout(() => {
    previewTimer = null;
    const state = usePluginToolStore.getState();
    const def = getActivePluginDef(state);
    if (!def || nextRequiredPickMode(def, state.values) !== null) return;
    const doc = useDocumentStore.getState().document;
    const previewDoc = buildPreviewDoc(doc, def, state.values, state.editingId);
    if (previewDoc) {
      useKernelStore.getState().regeneratePreview(previewDoc);
    } else {
      useKernelStore.getState().clearPreview();
    }
  }, 45);
}

function maybeAutoOperation(
  def: KernoPluginDef,
  values: Record<string, unknown>,
  operationChosen: boolean,
): Record<string, unknown> {
  if (operationChosen) return values;
  const opInput = def.inputs.find(
    (i) =>
      i.id === 'operation' &&
      i.type === 'select' &&
      i.options.some((o) => o.value === 'cut') &&
      i.options.some((o) => o.value === 'new_body'),
  );
  if (!opInput || opInput.type !== 'select') return values;
  const hasJoin = opInput.options.some((o) => o.value === 'join');
  const solids = useKernelStore.getState().solids;
  if (solids.length === 0) return values;
  const doc = useDocumentStore.getState().document;
  const fastScene = tryBuildFastPluginPreview(def, values, doc);
  if (!fastScene) return values;
  // Multi-body / multi-color plugins (e.g. QR Code plaques) default to `new_body`
  // so their colored bodies aren't silently merged into the host body on placement.
  if (fastScene.primitive.kind === 'multi-mesh') return values;
  const overlaps = fastPreviewOverlapsAnySolid(fastScene, solids);
  let desired: string;
  if (overlaps) {
    desired = 'cut';
  } else if (hasJoin && fastPreviewTouchesAnySolid(fastScene, solids)) {
    desired = 'join';
  } else {
    desired = 'new_body';
  }
  if (values.operation === desired) return values;
  return { ...values, operation: desired };
}

function formatSnappedLength(mm: number): string {
  if (!Number.isFinite(mm)) return '0';
  const clean4 = Math.round(mm * 1e4) / 1e4;
  if (Math.abs(mm - clean4) < 1e-7) return formatUserLength(clean4);
  // Preserve 1e-7 mm precision for snapped geometry so coplanar faces stay well within
  // SMLib's 1e-6 mm merge tolerance and never leave a micro-step seam on Join!
  const exact = Math.round(mm * 1e7) / 1e7;
  return Object.is(exact, -0) ? '0' : String(exact);
}

export const usePluginToolStore = create<PluginToolState>((set, get) => ({
  active: false,
  pluginId: null,
  editingId: null,
  editingLegacyType: null,
  values: {},
  pickMode: null,
  circleMode: 'center',
  hoverPlane: null,
  hoverPoint: null,
  hoverPath: null,
  hoverBodyId: null,
  hoverFeatureId: null,
  hoverEdge: null,
  hoverDatumAxis: null,
  hoverAxisLine: null,
  hoveredTangentCurve: null,
  helperLines: [],
  showOriginPicker: false,
  operationChosen: false,
  renderMode: 'brep',
  activeGizmoInputId: null,
  activeLoftSectionIndex: null,
  hoverAlignPick: null,
  error: null,

  setRenderMode: (renderMode) => set({ renderMode }),

  open: (pluginId) => {
    const def = pluginDefLookup(pluginId);
    if (!def) return;
    if (get().active) get().close();
    clearHeldPrimitivePreview('plugin');
    clearPrimitiveHelperLines();
    activateTool('pluginTool', def.category || 'Primitives');
    const values = defaultPluginInputValues(def);
    if (def.id === 'revolve') {
      const doc = useDocumentStore.getState().document;
      const loops = documentLoops(doc);
      const skSession = useSketchStore.getState();
      let selKeys = regionKeysOf(useSelectionStore.getState().items).filter((key) =>
        loops.some((l) => l.key === key),
      );
      const skLoops =
        skSession.mode === 'sketch' && skSession.sketchId
          ? loops.filter((l) => l.sketchId === skSession.sketchId)
          : [];
      if (selKeys.length === 0 && skLoops.length === 1) {
        useSelectionStore.getState().clickRegion(skLoops[0]!.key, false);
        selKeys = [skLoops[0]!.key];
      }
      const pickedFace = selKeys.length === 0 && skLoops.length === 0 ? pickedFaceOf(useSelectionStore.getState().items) : null;
      if (selKeys.length === 0 && !pickedFace && skLoops.length === 0 && loops.length === 1) {
        useSelectionStore.getState().clickRegion(loops[0]!.key, false);
        selKeys = [loops[0]!.key];
      }
      const seededProfiles: PluginProfileValue[] = [];
      for (const key of selKeys) {
        const loop = loops.find((l) => l.key === key);
        if (!loop) continue;
        const frame = loop.placement
          ? {
              origin: [...loop.placement.origin] as PluginVec3,
              x: [...loop.placement.x] as PluginVec3,
              y: [...loop.placement.y] as PluginVec3,
              normal: [...loop.placement.normal] as PluginVec3,
            }
          : datumSweepFrame(loop.plane);
        seededProfiles.push({
          kind: 'sketch',
          sketchId: loop.sketchId,
          loopKey: loop.key,
          frame,
          uv: loop.uv,
          holes: loop.holes,
          label: 'Sketch Profile',
        });
      }
      if (seededProfiles.length === 0 && pickedFace && pickedFace.outline && pickedFace.outline.length > 0 && pickedFace.outline[0]!.length >= 3) {
        seededProfiles.push({
          kind: 'face',
          bodyId: pickedFace.bodyId,
          faceName: pickedFace.faceName,
          ...(pickedFace.ref ? { faceRef: pickedFace.ref } : {}),
          frame: {
            origin: [...pickedFace.origin] as PluginVec3,
            x: [1, 0, 0],
            y: [0, 1, 0],
            normal: [...pickedFace.normal] as PluginVec3,
          },
          uv: pickedFace.outline[0]!,
          holes: pickedFace.outline.slice(1),
          label: 'Face',
        });
      }
      values.profiles = seededProfiles;
      const hasBody = !!lastSolidBodyId(doc);
      values.operation = (pickedFace && hasBody) ? 'join' : 'new';
    }
    let activeLoftSectionIndex: number | null = null;
    if (def.id === 'loft') {
      const doc = useDocumentStore.getState().document;
      const loops = documentLoops(doc);
      const selKeys = regionKeysOf(useSelectionStore.getState().items);
      const seeded: PluginProfileValue[] = [];
      for (const key of selKeys) {
        const loop = loops.find((l) => l.key === key);
        if (!loop) continue;
        const frame = loop.placement
          ? {
              origin: [...loop.placement.origin] as PluginVec3,
              x: [...loop.placement.x] as PluginVec3,
              y: [...loop.placement.y] as PluginVec3,
              normal: [...loop.placement.normal] as PluginVec3,
            }
          : datumSweepFrame(loop.plane);
        seeded.push({
          kind: 'sketch',
          sketchId: loop.sketchId,
          loopKey: loop.key,
          frame,
          uv: loop.uv,
          holes: loop.holes,
          label: findSketch(doc, loop.sketchId)?.sketch.name ?? 'Profile',
          twist: '0',
        });
      }
      values.sections = seeded;
      activeLoftSectionIndex = seeded.length > 0 ? seeded.length - 1 : null;
    }
    if (def.kind === 'sketch') {
      const skState = useSketchStore.getState();
      const planeInp = def.inputs.find((i) => i.type === 'plane');
      if (planeInp && skState.sketchId && skState.plane) {
        const frame = skState.placement
          ? {
              origin: [...skState.placement.origin] as PluginVec3,
              x: [...skState.placement.x] as PluginVec3,
              y: [...skState.placement.y] as PluginVec3,
              normal: [...skState.placement.normal] as PluginVec3,
            }
          : datumSweepFrame(skState.plane);
        values[planeInp.id] = {
          kind: 'datum',
          datum: skState.plane,
          ...frame,
        } satisfies PluginPlaneValue;
      }
    }
    const pickMode = def.id === 'loft' ? { kind: 'profile' as const, inputId: 'sections' } : nextRequiredPickMode(def, values);
    const defaultGizmo = getPluginGizmoArrowInputs(def).find((i) => i.gizmo === 'normal' || i.gizmo === 'arrow') ?? getPluginGizmoArrowInputs(def)[0] ?? null;
    set({
      active: true,
      pluginId: def.id,
      editingId: null,
      editingLegacyType: null,
      values,
      pickMode,
      hoverPlane: null,
      hoverPoint: null,
      hoverPath: null,
      hoverEdge: null,
      hoverAlignPick: null,
      hoveredTangentCurve: null,
      helperLines: [],
      showOriginPicker: pickMode?.kind === 'plane',
      operationChosen: false,
      renderMode: def.meshMode === 'default' ? 'mesh' : 'brep',
      activeGizmoInputId: defaultGizmo?.id ?? null,
      activeLoftSectionIndex,
      error: null,
    });
    schedulePluginPreview();
  },

  edit: (feature) => {
    let pluginId = typeof feature.params.pluginId === 'string' ? feature.params.pluginId : '';
    let legacyType: 'solid.box' | 'solid.sphere' | 'solid.cylinder' | 'solid.torus' | 'solid.coil' | 'solid.pipe' | 'solid.shell' | 'solid.splitBody' | 'solid.mirror' | 'solid.scale' | 'solid.draft' | 'solid.combine' | 'solid.patternRect' | 'solid.patternCirc' | 'solid.patternPath' | 'solid.sweep' | 'solid.revolve' | 'solid.loft' | 'solid.align' | null = null;
    if (!pluginId && feature.type === 'solid.box') {
      pluginId = 'box';
      legacyType = 'solid.box';
    } else if (!pluginId && feature.type === 'solid.sphere') {
      pluginId = 'sphere';
      legacyType = 'solid.sphere';
    } else if (!pluginId && feature.type === 'solid.cylinder') {
      pluginId = 'cylinder';
      legacyType = 'solid.cylinder';
    } else if (!pluginId && feature.type === 'solid.torus') {
      pluginId = 'torus';
      legacyType = 'solid.torus';
    } else if (!pluginId && feature.type === 'solid.coil') {
      pluginId = 'coil';
      legacyType = 'solid.coil';
    } else if (!pluginId && feature.type === 'solid.pipe') {
      pluginId = 'pipe';
      legacyType = 'solid.pipe';
    } else if (!pluginId && feature.type === 'solid.shell') {
      pluginId = 'shell';
      legacyType = 'solid.shell';
    } else if (!pluginId && feature.type === 'solid.splitBody') {
      pluginId = 'split-body';
      legacyType = 'solid.splitBody';
    } else if (!pluginId && feature.type === 'solid.mirror') {
      pluginId = 'mirror';
      legacyType = 'solid.mirror';
    } else if (!pluginId && feature.type === 'solid.scale') {
      pluginId = 'scale';
      legacyType = 'solid.scale';
    } else if (!pluginId && feature.type === 'solid.draft') {
      pluginId = 'draft';
      legacyType = 'solid.draft';
    } else if (!pluginId && feature.type === 'solid.combine') {
      pluginId = 'combine';
      legacyType = 'solid.combine';
    } else if (!pluginId && feature.type === 'solid.patternRect') {
      pluginId = 'pattern-rect';
      legacyType = 'solid.patternRect';
    } else if (!pluginId && feature.type === 'solid.patternCirc') {
      pluginId = 'pattern-circ';
      legacyType = 'solid.patternCirc';
    } else if (!pluginId && feature.type === 'solid.patternPath') {
      pluginId = 'pattern-path';
      legacyType = 'solid.patternPath';
    } else if (!pluginId && feature.type === 'solid.sweep') {
      pluginId = 'sweep';
      legacyType = 'solid.sweep';
    } else if (!pluginId && feature.type === 'solid.revolve') {
      pluginId = 'revolve';
      legacyType = 'solid.revolve';
    } else if (!pluginId && feature.type === 'solid.loft') {
      pluginId = 'loft';
      legacyType = 'solid.loft';
    } else if (!pluginId && feature.type === 'solid.align') {
      pluginId = 'align';
      legacyType = 'solid.align';
    }
    if (pluginId === 'sample-box') pluginId = 'box';
    const def = pluginDefLookup(pluginId);
    if (!def) return;
    if (get().active) get().close();
    clearHeldPrimitivePreview('plugin');
    activateTool('pluginTool', def.category || 'Primitives');
    useKernelStore.getState().holdSolidsForEdit();
    rollBeforeFeature(feature.id);
    const exprStr = (raw: unknown, fallback: string) =>
      typeof raw === 'object' && raw !== null && 'expr' in raw
        ? String((raw as { expr: string }).expr)
        : String(raw ?? fallback);
    const defaultPlane: PluginPlaneValue = {
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
    const values =
      legacyType === 'solid.box'
        ? {
            plane: feature.params.plane ?? defaultPlane,
            corner: {
              point: Array.isArray(feature.params.corner) ? feature.params.corner : [0, 0, 0],
              uv: Array.isArray(feature.params.cornerUv) ? feature.params.cornerUv : [0, 0],
            },
            length: exprStr(feature.params.length, '40'),
            width: exprStr(feature.params.width, '40'),
            height: exprStr(feature.params.height, '40'),
            operation: String(feature.params.operation ?? 'new_body'),
          }
        : legacyType === 'solid.sphere'
          ? {
              plane: feature.params.plane ?? defaultPlane,
              center: {
                point: Array.isArray(feature.params.center) ? feature.params.center : [0, 0, 0],
                uv: Array.isArray(feature.params.centerUv) ? feature.params.centerUv : [0, 0],
              },
              diameter: exprStr(feature.params.diameter, '40'),
              placement: 'center',
              operation: String(feature.params.operation ?? 'new_body'),
            }
          : legacyType === 'solid.cylinder'
            ? {
                plane: feature.params.plane ?? defaultPlane,
                center: {
                  point: Array.isArray(feature.params.center) ? feature.params.center : [0, 0, 0],
                  uv: Array.isArray(feature.params.centerUv) ? feature.params.centerUv : [0, 0],
                },
                diameter: exprStr(feature.params.diameter, '40'),
                height: exprStr(feature.params.height, '40'),
                operation: String(feature.params.operation ?? 'new_body'),
              }
            : legacyType === 'solid.torus'
              ? {
                  plane: feature.params.plane ?? defaultPlane,
                  center: {
                    point: Array.isArray(feature.params.center) ? feature.params.center : [0, 0, 0],
                    uv: Array.isArray(feature.params.centerUv) ? feature.params.centerUv : [0, 0],
                  },
                  diameter: exprStr(feature.params.diameter, '40'),
                  thickness: exprStr(feature.params.thickness, '10'),
                  operation: String(feature.params.operation ?? 'new_body'),
                }
              : legacyType === 'solid.coil'
                ? {
                    plane: feature.params.plane ?? defaultPlane,
                    center: {
                      point: Array.isArray(feature.params.center) ? feature.params.center : [0, 0, 0],
                      uv: Array.isArray(feature.params.centerUv) ? feature.params.centerUv : [0, 0],
                    },
                    diameter: exprStr(feature.params.diameter, '40'),
                    height: exprStr(feature.params.height, '40'),
                    revolutions: Number(feature.params.revolutions ?? 3) || 3,
                    sectionSize: exprStr(feature.params.sectionSize, '5'),
                    section: String(feature.params.section ?? 'circular'),
                    angle: String(feature.params.angle ?? '0'),
                    operation: String(feature.params.operation ?? 'new_body'),
                  }
                : legacyType === 'solid.pipe'
                  ? {
                      path: feature.params.path ?? null,
                      sectionSize: exprStr(feature.params.sectionSize, '10'),
                      distance: Number(feature.params.distance ?? 1) || 1,
                      flip: Boolean(feature.params.flip),
                      section: String(feature.params.section ?? 'circular'),
                      hollow: Boolean(feature.params.hollow),
                      wallThickness: exprStr(feature.params.wallThickness, '2'),
                      operation: String(feature.params.operation ?? 'new_body'),
                    }
                  : legacyType === 'solid.shell'
                    ? (() => {
                        const rawRefs = Array.isArray(feature.refs.openings)
                          ? feature.refs.openings
                          : feature.refs.openings
                            ? [feature.refs.openings]
                            : [];
                        const hydratedFaces = rawRefs
                          .filter((r): r is TopoRef => r.kind === 'topo')
                          .map((r) => ({
                            bodyId: r.body,
                            faceName: r.name,
                            origin: r.signature.centroid as PluginVec3,
                            normal: [0, 0, 1] as PluginVec3,
                            x: [1, 0, 0] as PluginVec3,
                            y: [0, 1, 0] as PluginVec3,
                            faceRef: r,
                          }));
                        const bodyParam = typeof feature.params.body === 'string' ? feature.params.body : '';
                        const isBodyMode = hydratedFaces.length === 0 && Boolean(bodyParam);
                        return {
                          mode: isBodyMode ? 'body' : 'faces',
                          faces: hydratedFaces,
                          body: isBodyMode ? bodyValueForSolidId(bodyParam) : null,
                          thickness: exprStr(feature.params.thickness, '2'),
                        };
                      })()
                    : legacyType === 'solid.splitBody'
                      ? (() => {
                          const rawTargets = Array.isArray(feature.params.targetBodies)
                            ? (feature.params.targetBodies as string[]).filter((s) => typeof s === 'string' && s)
                            : [];
                          const rawTool = feature.params.tool as SplitBodyToolRef | undefined;
                          let planeVal: PluginPlaneValue | null = null;
                          if (rawTool?.kind === 'datum') {
                            const d = planeForDatumId(rawTool.id) ?? 'xy';
                            const dat = BUILTIN_DATUMS[rawTool.id];
                            const n: PluginVec3 = dat ? dat.direction : d === 'xz' ? [0, -1, 0] : d === 'yz' ? [1, 0, 0] : [0, 0, 1];
                            planeVal = {
                              kind: 'datum',
                              datum: d,
                              origin: dat ? dat.origin : [0, 0, 0],
                              x: d === 'yz' ? [0, 1, 0] : [1, 0, 0],
                              y: d === 'xy' ? [0, 1, 0] : [0, 0, 1],
                              normal: n,
                            };
                          } else if (rawTool?.kind === 'constructionPlane') {
                            planeVal = {
                              kind: 'construction',
                              constructionId: rawTool.id,
                              origin: rawTool.origin ?? [0, 0, 0],
                              x: [1, 0, 0],
                              y: [0, 1, 0],
                              normal: rawTool.normal ?? [0, 0, 1],
                            };
                          } else if (rawTool?.kind === 'face') {
                            planeVal = {
                              kind: 'face',
                              body: rawTool.body,
                              faceName: rawTool.faceName,
                              origin: rawTool.origin,
                              x: [1, 0, 0],
                              y: [0, 1, 0],
                              normal: rawTool.normal,
                              ...(rawTool.faceRef ? { faceRef: rawTool.faceRef } : {}),
                            };
                          } else if (rawTool?.kind === 'sketchCurve') {
                            planeVal = {
                              kind: 'sketchCurve',
                              sketchId: rawTool.sketchId,
                              lineIds: rawTool.lineIds,
                              sketchPlane: rawTool.plane,
                              sketchPlacement: rawTool.placement ?? null,
                              origin: rawTool.placement?.origin ?? [0, 0, 0],
                              x: rawTool.placement?.x ?? [1, 0, 0],
                              y: rawTool.placement?.y ?? [0, 1, 0],
                              normal: rawTool.placement?.normal ?? [0, 0, 1],
                            };
                          }
                          return {
                            bodies: rawTargets.map((bid) => bodyValueForSolidId(bid)),
                            plane: planeVal ? [planeVal] : [],
                            extendTool: feature.params.extendTool !== false,
                          };
                        })()
                    : legacyType === 'solid.mirror'
                      ? (() => {
                          const rawType = String(feature.params.type ?? 'bodies');
                          const rawBodies = Array.isArray(feature.params.bodies)
                            ? (feature.params.bodies as string[]).filter((s) => typeof s === 'string' && s)
                            : [];
                          const rawFeats = Array.isArray(feature.params.features)
                            ? (feature.params.features as string[]).filter((s) => typeof s === 'string' && s)
                            : [];
                          const rawPlane = feature.params.plane as
                            | { kind?: string; datum?: 'xy' | 'xz' | 'yz'; planeId?: string; body?: string; faceName?: string; at?: PluginVec3; origin?: PluginVec3; normal?: PluginVec3 }
                            | undefined;
                          let planeVal: PluginPlaneValue | null = null;
                          if (rawPlane?.kind === 'datum') {
                            const d = rawPlane.datum ?? 'xy';
                            planeVal = {
                              kind: 'datum',
                              datum: d,
                              origin: [0, 0, 0],
                              x: d === 'yz' ? [0, 1, 0] : [1, 0, 0],
                              y: d === 'xy' ? [0, 1, 0] : [0, 0, 1],
                              normal: d === 'xz' ? [0, -1, 0] : d === 'yz' ? [1, 0, 0] : [0, 0, 1],
                            };
                          } else if (rawPlane?.kind === 'construction' && rawPlane.planeId) {
                            planeVal = {
                              kind: 'construction',
                              constructionId: rawPlane.planeId,
                              origin: rawPlane.origin ?? [0, 0, 0],
                              x: [1, 0, 0],
                              y: [0, 1, 0],
                              normal: rawPlane.normal ?? [0, 0, 1],
                            };
                          } else if (rawPlane?.kind === 'face' && rawPlane.body) {
                            planeVal = {
                              kind: 'face',
                              body: rawPlane.body,
                              faceName: rawPlane.faceName ?? '',
                              origin: rawPlane.at ?? [0, 0, 0],
                              x: [1, 0, 0],
                              y: [0, 1, 0],
                              normal: rawPlane.normal ?? [0, 0, 1],
                            };
                          }
                          return {
                            type: rawType,
                            bodies: rawBodies.map((bid) => bodyValueForSolidId(bid)),
                            faces: [],
                            features: rawFeats,
                            plane: planeVal,
                            halfMode: Boolean(feature.params.halfMode),
                            halfSide: feature.params.halfSide === -1 ? '-1' : '1',
                            operation: feature.params.operation === 'newBody' ? 'newBody' : 'join',
                          };
                        })()
                    : legacyType === 'solid.scale'
                      ? (() => {
                          const rawBodies = Array.isArray(feature.params.bodies)
                            ? (feature.params.bodies as string[]).filter((s) => typeof s === 'string' && s)
                            : [];
                          const rawPt = Array.isArray(feature.params.point) && feature.params.point.length === 3
                            ? (feature.params.point as PluginVec3)
                            : null;
                          const numVal = (raw: unknown, fb: number) => {
                            const s = exprStr(raw, String(fb));
                            const n = Number.parseFloat(s);
                            return Number.isFinite(n) && n > 0 ? n : fb;
                          };
                          return {
                            mode: feature.params.mode === 'nonUniform' ? 'nonUniform' : 'uniform',
                            bodies: rawBodies.map((bid) => bodyValueForSolidId(bid)),
                            anchor: feature.params.anchor === 'origin' ? 'origin' : feature.params.anchor === 'point' ? 'point' : 'center',
                            point: rawPt ? { point: rawPt, uv: [0, 0] as [number, number] } : null,
                            factor: numVal(feature.params.factor, 1),
                            sx: numVal(feature.params.sx, 1),
                            sy: numVal(feature.params.sy, 1),
                            sz: numVal(feature.params.sz, 1),
                          };
                        })()
                    : legacyType === 'solid.draft'
                      ? (() => {
                          const docNow = useDocumentStore.getState().document;
                          const toPluginPlane = (
                            src: DraftPlaneSource | undefined,
                            faceRefRaw: unknown,
                          ): PluginPlaneValue | null => {
                            if (!src) return null;
                            if (src.kind === 'datum') {
                              const dPlane = planeForDatumId(src.id);
                              if (dPlane) {
                                const info = BUILTIN_DATUMS[src.id];
                                return {
                                  kind: 'datum',
                                  datum: dPlane,
                                  origin: info?.origin ?? [0, 0, 0],
                                  x: dPlane === 'yz' ? [0, 1, 0] : [1, 0, 0],
                                  y: dPlane === 'xy' ? [0, 1, 0] : [0, 0, 1],
                                  normal: info?.direction ?? [0, 0, 1],
                                };
                              }
                              const datum = docNow.datums[src.id];
                              if (datum && datum.kind === 'plane') {
                                return {
                                  kind: 'construction',
                                  constructionId: src.id,
                                  origin: [...datum.origin] as PluginVec3,
                                  x: [1, 0, 0],
                                  y: [0, 1, 0],
                                  normal: [...datum.direction] as PluginVec3,
                                };
                              }
                              return null;
                            }
                            if (src.kind === 'plane') {
                              return {
                                kind: 'datum',
                                datum: 'xy',
                                origin: [...src.origin] as PluginVec3,
                                x: [1, 0, 0],
                                y: [0, 1, 0],
                                normal: [...src.normal] as PluginVec3,
                              };
                            }
                            const singleRef = Array.isArray(faceRefRaw) ? faceRefRaw[0] : faceRefRaw;
                            const topo = singleRef && typeof singleRef === 'object' && (singleRef as TopoRef).kind === 'topo' ? (singleRef as TopoRef) : undefined;
                            const frame = topo?.signature.frame ?? [];
                            const normal: PluginVec3 = frame.length >= 6 ? [frame[3]!, frame[4]!, frame[5]!] : [0, 0, 1];
                            const origin: PluginVec3 = topo ? [topo.signature.centroid[0], topo.signature.centroid[1], topo.signature.centroid[2]] : [0, 0, 0];
                            return {
                              kind: 'face',
                              body: src.body,
                              faceName: src.name,
                              origin,
                              x: [1, 0, 0],
                              y: [0, 1, 0],
                              normal,
                              ...(topo ? { faceRef: topo } : {}),
                            };
                          };
                          const rawFaces = feature.refs.faces;
                          const faceList = Array.isArray(rawFaces) ? rawFaces : rawFaces ? [rawFaces] : [];
                          const faces: PluginFaceValue[] = faceList
                            .filter((r): r is TopoRef => Boolean(r && r.kind === 'topo'))
                            .map((r) => {
                              const fr = r.signature.frame;
                              const normal: PluginVec3 = fr.length >= 6 ? [fr[3]!, fr[4]!, fr[5]!] : [0, 0, 1];
                              return {
                                bodyId: r.body,
                                faceName: r.name,
                                origin: [r.signature.centroid[0], r.signature.centroid[1], r.signature.centroid[2]],
                                normal,
                                x: [1, 0, 0],
                                y: [0, 1, 0],
                                faceRef: r,
                              };
                            });
                          const rawEdges = feature.refs.fixedEdges;
                          const edgeList = Array.isArray(rawEdges) ? rawEdges : rawEdges ? [rawEdges] : [];
                          const fixedEdges: PluginEdgeValue[] = edgeList
                            .filter((r): r is TopoRef => Boolean(r && r.kind === 'topo'))
                            .map((r) => ({ bodyId: r.body, edgeName: r.name, ref: r }));
                          return {
                            draftType: feature.params.draftType === 'partingLine' ? 'partingLine' : 'fixedPlane',
                            pullPlane: toPluginPlane(feature.params.pullPlane as DraftPlaneSource | undefined, feature.refs.pullFace),
                            partingTool: toPluginPlane(feature.params.partingTool as DraftPlaneSource | undefined, feature.refs.partingFace),
                            faces,
                            fixedEdges,
                            angleMode: feature.params.angleMode === 'absolute' ? 'absolute' : 'relative',
                            partingLineType: feature.params.partingLineType === 'fixed' ? 'fixed' : 'move',
                            direction:
                              feature.params.direction === 'twoSides'
                                ? 'twoSides'
                                : feature.params.direction === 'symmetric'
                                  ? 'symmetric'
                                  : 'oneSide',
                            angle: exprStr(feature.params.angle, '5').replace(/\s*deg$/i, ''),
                            angle2: exprStr(feature.params.angle2 ?? feature.params.angle, '5').replace(/\s*deg$/i, ''),
                            flipPullDirection: feature.params.flipPullDirection === true,
                            tangentChain: feature.params.tangentChain !== false,
                          };
                        })()
                    : legacyType === 'solid.combine'
                      ? (() => {
                          const rawTargets = Array.isArray(feature.params.targetBodies ?? feature.params.targetBodyIds)
                            ? ((feature.params.targetBodies ?? feature.params.targetBodyIds) as string[]).filter(
                                (s) => typeof s === 'string' && s,
                              )
                            : [];
                          const rawTools = Array.isArray(feature.params.toolBodies)
                            ? (feature.params.toolBodies as string[]).filter((s) => typeof s === 'string' && s)
                            : [];
                          const op =
                            feature.params.operation === 'cut' || feature.params.operation === 'intersect'
                              ? feature.params.operation
                              : 'join';
                          const rawClr = feature.params.clearance;
                          const clrStr = rawClr !== undefined ? exprStr(rawClr, '0.2').replace(/\s*mm$/i, '') : '0.2';
                          const clrNum = Number.parseFloat(clrStr);
                          const clearanceEnabled = op === 'cut' && rawClr !== undefined && Number.isFinite(clrNum) && Math.abs(clrNum) > 1e-6;
                          const clearanceScope = clearanceEnabled && feature.params.clearanceScope === 'faces' ? 'faces' : 'all';
                          const rawFaces = feature.refs?.clearanceFaces;
                          const faceList = Array.isArray(rawFaces) ? rawFaces : rawFaces ? [rawFaces] : [];
                          const clearanceFaces: PluginFaceValue[] = clearanceEnabled && clearanceScope === 'faces'
                            ? faceList
                                .filter((r): r is TopoRef => Boolean(r && r.kind === 'topo' && rawTools.includes(r.body)))
                                .map((r) => ({
                                  bodyId: r.body,
                                  faceName: r.name,
                                  origin: [r.signature.centroid[0], r.signature.centroid[1], r.signature.centroid[2]],
                                  normal: r.signature.frame.length >= 6 ? [r.signature.frame[3]!, r.signature.frame[4]!, r.signature.frame[5]!] : [0, 0, 1],
                                  x: [1, 0, 0],
                                  y: [0, 1, 0],
                                  faceRef: r,
                                }))
                            : [];
                          return {
                            target: rawTargets[0] ? bodyValueForSolidId(rawTargets[0]) : null,
                            tools: rawTools.map((bid) => bodyValueForSolidId(bid)),
                            operation: op,
                            keepTools: feature.params.keepTools === true,
                            clearanceEnabled,
                            clearance: clearanceEnabled ? clrStr : '0.2',
                            clearanceScope,
                            clearanceFaces,
                          };
                        })()
                    : legacyType === 'solid.patternRect'
                      ? (() => {
                          const rawBodies = Array.isArray(feature.params.bodies)
                            ? (feature.params.bodies as string[]).filter((s) => typeof s === 'string' && s)
                            : [];
                          const rawFaces = feature.refs?.faces;
                          const faceList = Array.isArray(rawFaces) ? rawFaces : rawFaces ? [rawFaces] : [];
                          const faces: PluginFaceValue[] = faceList
                            .filter((r): r is TopoRef => Boolean(r && r.kind === 'topo'))
                            .map((r) => ({
                              bodyId: r.body,
                              faceName: r.name,
                              origin: [r.signature.centroid[0], r.signature.centroid[1], r.signature.centroid[2]],
                              normal: r.signature.frame.length >= 6 ? [r.signature.frame[3]!, r.signature.frame[4]!, r.signature.frame[5]!] : [0, 0, 1],
                              x: [1, 0, 0],
                              y: [0, 1, 0],
                              faceRef: r,
                            }));
                          const c1 = Math.max(1, Math.round(Number(exprStr(feature.params.count1, '3')) || 3));
                          const c2 = Math.max(1, Math.round(Number(exprStr(feature.params.count2, '1')) || 1));
                          return {
                            type: feature.params.type === 'faces' ? 'faces' : 'bodies',
                            bodies: rawBodies.map((bid) => bodyValueForSolidId(bid)),
                            faces,
                            mode: 'distance',
                            stepType: feature.params.spacingType1 === 'spacing' ? 'spacing' : 'total',
                            count1: c1,
                            distance1: exprStr(feature.params.distance1, '30').replace(/\s*mm$/i, ''),
                            count2: c2,
                            distance2: exprStr(feature.params.distance2, '0').replace(/\s*mm$/i, ''),
                            axis1: null,
                            axis2: null,
                            operation: feature.params.operation === 'join' ? 'join' : 'newBody',
                          };
                        })()
                    : legacyType === 'solid.patternCirc'
                      ? (() => {
                          const rawBodies = Array.isArray(feature.params.bodies)
                            ? (feature.params.bodies as unknown[]).filter((x): x is string => typeof x === 'string' && x.length > 0)
                            : [];
                          const rawFaceRefs = Array.isArray(feature.refs.faces)
                            ? (feature.refs.faces as TopoRef[]).filter((r) => r?.kind === 'topo')
                            : [];
                          const faces: PluginFaceValue[] = rawFaceRefs.map((r) => ({
                            bodyId: r.body,
                            faceName: r.name,
                            origin: r.signature.centroid,
                            normal: r.signature.frame.length >= 6 ? [r.signature.frame[3]!, r.signature.frame[4]!, r.signature.frame[5]!] : [0, 0, 1],
                            x: [1, 0, 0],
                            y: [0, 1, 0],
                            faceRef: r,
                          }));
                          const c = Math.max(2, Math.round(Number(exprStr(feature.params.count, '4')) || 4));
                          const rawAxis = feature.params.axis as { kind?: string; axis?: 'x' | 'y' | 'z'; start?: PluginVec3; end?: PluginVec3; at?: PluginVec3; normal?: PluginVec3 } | undefined;
                          let axisVal: PluginAxisValue | null = null;
                          if (rawAxis?.kind === 'datum' && rawAxis.axis) {
                            const d = rawAxis.axis;
                            axisVal = { kind: 'datum', datum: d, label: d.toUpperCase(), origin: [0, 0, 0], direction: d === 'x' ? [1, 0, 0] : d === 'y' ? [0, 1, 0] : [0, 0, 1] };
                          } else if ((rawAxis?.kind === 'edge' || rawAxis?.kind === 'sketchLine') && rawAxis.start && rawAxis.end) {
                            const dx = rawAxis.end[0] - rawAxis.start[0], dy = rawAxis.end[1] - rawAxis.start[1], dz = rawAxis.end[2] - rawAxis.start[2];
                            const len = Math.hypot(dx, dy, dz) || 1;
                            axisVal = { kind: rawAxis.kind, label: rawAxis.kind === 'edge' ? 'Edge' : 'Line', origin: rawAxis.start, direction: [dx / len, dy / len, dz / len] };
                          } else if (rawAxis?.kind === 'face' && rawAxis.at && rawAxis.normal) {
                            axisVal = { kind: 'face', label: 'Face', origin: rawAxis.at, direction: rawAxis.normal };
                          }
                          return {
                            type: feature.params.type === 'faces' ? 'faces' : 'bodies',
                            bodies: rawBodies.map((bid) => bodyValueForSolidId(bid)),
                            faces,
                            axis: axisVal,
                            center: null,
                            patternType: feature.params.patternType === 'partial' ? 'partial' : feature.params.patternType === 'symmetric' ? 'symmetric' : 'full',
                            count: c,
                            angle: exprStr(feature.params.angle, '180').replace(/\s*(deg|°)$/i, ''),
                            flip: feature.params.flip === true,
                            operation: feature.params.operation === 'join' ? 'join' : 'newBody',
                          };
                        })()
                    : legacyType === 'solid.patternPath'
                      ? (() => {
                          const rawBodies = Array.isArray(feature.params.bodies)
                            ? (feature.params.bodies as unknown[]).filter((x): x is string => typeof x === 'string' && x.length > 0)
                            : [];
                          const rawFaceRefs = Array.isArray(feature.refs.faces)
                            ? (feature.refs.faces as TopoRef[]).filter((r) => r?.kind === 'topo')
                            : [];
                          const faces: PluginFaceValue[] = rawFaceRefs.map((r) => ({
                            bodyId: r.body,
                            faceName: r.name,
                            origin: r.signature.centroid,
                            normal: r.signature.frame.length >= 6 ? [r.signature.frame[3]!, r.signature.frame[4]!, r.signature.frame[5]!] : [0, 0, 1],
                            x: [1, 0, 0],
                            y: [0, 1, 0],
                            faceRef: r,
                          }));
                          const rawPath = feature.params.path as PluginPathValue | undefined;
                          const c = Math.max(2, Math.round(Number(exprStr(feature.params.count, '4')) || 4));
                          const rawStart = typeof feature.params.startPoint === 'number' ? feature.params.startPoint : 0;
                          const startPoint = Number.isFinite(rawStart) ? Math.max(0, Math.min(1, rawStart)) : 0;
                          return {
                            type: feature.params.type === 'faces' ? 'faces' : 'bodies',
                            bodies: rawBodies.map((bid) => bodyValueForSolidId(bid)),
                            faces,
                            path: rawPath && Array.isArray(rawPath.points) && rawPath.points.length >= 2 ? rawPath : null,
                            tangentChain: true,
                            count: c,
                            distance: exprStr(feature.params.distance, '40').replace(/\s*mm$/i, ''),
                            spacingType: feature.params.spacingType === 'spacing' ? 'spacing' : 'extent',
                            directionType: feature.params.directionType === 'symmetric' ? 'symmetric' : 'oneSide',
                            orientation:
                              feature.params.orientation === 'pathDirection'
                                ? 'pathDirection'
                                : feature.params.orientation === 'keepOrientation'
                                  ? 'keepOrientation'
                                  : 'identical',
                            startPoint,
                            flip: feature.params.flip === true,
                            operation: feature.params.operation === 'join' ? 'join' : 'newBody',
                          };
                        })()
                    : legacyType === 'solid.sweep'
                      ? {
                          profile: (feature.params.profile as PluginProfileValue | undefined) ?? null,
                          path: (feature.params.path as PluginPathValue | undefined) ?? null,
                          distance: Number(feature.params.distance ?? 1) || 1,
                          twist: String(feature.params.twist ?? 0).replace(/°$/, ''),
                          taperAngle: String(feature.params.taperAngle ?? 0).replace(/°$/, ''),
                          operation: String(feature.params.operation ?? 'new_body'),
                        }
                    : legacyType === 'solid.revolve'
                      ? (() => {
                          const docNow = useDocumentStore.getState().document;
                          const loops = documentLoops(docNow, true);
                          const rawProfs = Array.isArray(feature.params.profiles)
                            ? (feature.params.profiles as Array<{ sketch?: string; lines?: string[]; at?: [number, number] }>)
                            : [];
                          const keys: string[] = [];
                          const profVals: PluginProfileValue[] = [];
                          for (const rp of rawProfs) {
                            const want = loopLineKey(Array.isArray(rp.lines) ? rp.lines.map(String) : []);
                            const matches = loops.filter(
                              (l) => (l.sketchId === rp.sketch || l.sketchIds.includes(String(rp.sketch ?? ''))) && loopLineKey(l.lineIds) === want,
                            );
                            const inside = rp.at ? matches.filter((l) => pointInRegion(rp.at!, l)) : [];
                            const match = inside[0] ?? matches[0];
                            if (match && !keys.includes(match.key)) {
                              keys.push(match.key);
                              const frame = match.placement
                                ? {
                                    origin: [...match.placement.origin] as PluginVec3,
                                    x: [...match.placement.x] as PluginVec3,
                                    y: [...match.placement.y] as PluginVec3,
                                    normal: [...match.placement.normal] as PluginVec3,
                                  }
                                : datumSweepFrame(match.plane);
                              profVals.push({
                                kind: 'sketch',
                                sketchId: match.sketchId,
                                loopKey: match.key,
                                frame,
                                uv: match.uv,
                                holes: match.holes,
                                label: 'Sketch Profile',
                              });
                            }
                          }
                          useSelectionStore.getState().setRegions(keys);
                          const rawAxis = feature.params.axis as RevolveAxisRef | undefined;
                          let axisVal: PluginAxisValue | null = null;
                          if (rawAxis?.kind === 'datum') {
                            const d = rawAxis.id === 'dat_axis_x' ? 'x' : rawAxis.id === 'dat_axis_y' ? 'y' : 'z';
                            axisVal = {
                              kind: 'datum',
                              datum: d,
                              label: d.toUpperCase(),
                              origin: [0, 0, 0],
                              direction: d === 'x' ? [1, 0, 0] : d === 'y' ? [0, 1, 0] : [0, 0, 1],
                            };
                          } else if (rawAxis?.kind === 'edge' || rawAxis?.kind === 'sketchLine') {
                            const dx = rawAxis.end[0] - rawAxis.start[0];
                            const dy = rawAxis.end[1] - rawAxis.start[1];
                            const dz = rawAxis.end[2] - rawAxis.start[2];
                            const len = Math.hypot(dx, dy, dz) || 1;
                            axisVal = {
                              kind: rawAxis.kind,
                              label: rawAxis.kind === 'edge' ? 'Edge' : 'Line',
                              origin: rawAxis.start,
                              direction: [dx / len, dy / len, dz / len],
                              ...(rawAxis.kind === 'edge' ? { body: rawAxis.body, edgeName: rawAxis.edgeName } : { sketchId: rawAxis.sketchId, lineId: rawAxis.lineId }),
                            };
                          } else if (rawAxis?.kind === 'cylinderFace') {
                            axisVal = {
                              kind: 'face',
                              label: 'Cyl Axis',
                              origin: rawAxis.origin,
                              direction: rawAxis.dir,
                              body: rawAxis.body,
                              faceName: rawAxis.faceName,
                            };
                          }
                          const span = feature.params.span === 'two' ? 'two' : 'one';
                          const angleStr = exprStr(feature.params.angle, '360').replace(/\s*(deg|°)$/i, '').trim() || '360';
                          const angle2Str = exprStr(feature.params.angle2, '90').replace(/\s*(deg|°)$/i, '').trim() || '90';
                          const op =
                            feature.params.operation === 'join' ||
                            feature.params.operation === 'cut' ||
                            feature.params.operation === 'intersect'
                              ? feature.params.operation
                              : 'new';
                          return {
                            profiles: profVals,
                            axis: axisVal,
                            span,
                            angle: angleStr,
                            flip: false,
                            angle2: span === 'two' ? angle2Str : '90',
                            operation: op,
                          };
                        })()
                    : legacyType === 'solid.loft'
                      ? (() => {
                          const docNow = useDocumentStore.getState().document;
                          const loops = documentLoops(docNow, true);
                          const storedSecs = storedLoftSections(feature);
                          const sections: PluginProfileValue[] = [];
                          const regionKeys: string[] = [];
                          storedSecs.forEach((sec, idx) => {
                            const twist = sec.twist !== undefined ? exprStr(sec.twist, '0').replace(/\s*(deg|°)$/i, '').trim() || '0' : '0';
                            if (sec.kind === 'face') {
                              const stored = feature.refs[loftSectionRefKey(idx)];
                              const ref = stored && !Array.isArray(stored) && stored.kind === 'topo' ? (stored as TopoRef) : undefined;
                              sections.push({
                                kind: 'face',
                                bodyId: sec.body,
                                faceName: sec.face,
                                ...(ref ? { faceRef: ref } : {}),
                                frame: {
                                  origin: sec.origin ?? ref?.signature.centroid ?? [0, 0, 0],
                                  x: [1, 0, 0],
                                  y: [0, 1, 0],
                                  normal: sec.normal ?? [0, 0, 1],
                                },
                                uv: [[0, 0], [1, 0], [1, 1]],
                                label: 'Face',
                                twist,
                              });
                            } else {
                              const want = loopLineKey(sec.lines);
                              const matches = loops.filter(
                                (l) => (l.sketchId === sec.sketch || l.sketchIds.includes(sec.sketch)) && loopLineKey(l.lineIds) === want,
                              );
                              const inside = sec.at ? matches.filter((l) => pointInRegion(sec.at!, l)) : [];
                              const match = inside[0] ?? matches[0];
                              if (match) {
                                regionKeys.push(match.key);
                                const frame = match.placement
                                  ? {
                                      origin: [...match.placement.origin] as PluginVec3,
                                      x: [...match.placement.x] as PluginVec3,
                                      y: [...match.placement.y] as PluginVec3,
                                      normal: [...match.placement.normal] as PluginVec3,
                                    }
                                  : datumSweepFrame(match.plane);
                                sections.push({
                                  kind: 'sketch',
                                  sketchId: match.sketchId,
                                  loopKey: match.key,
                                  frame,
                                  uv: match.uv,
                                  holes: match.holes,
                                  label: findSketch(docNow, match.sketchId)?.sketch.name ?? 'Profile',
                                  twist,
                                });
                              }
                            }
                          });
                          useSelectionStore.getState().setRegions(regionKeys);
                          const op =
                            feature.params.operation === 'join' ||
                            feature.params.operation === 'cut' ||
                            feature.params.operation === 'intersect'
                              ? feature.params.operation
                              : 'new';
                          return {
                            sections,
                            start: feature.params.start === 'direction' || feature.params.start === 'tangent' ? feature.params.start : 'free',
                            end: feature.params.end === 'direction' || feature.params.end === 'tangent' ? feature.params.end : 'free',
                            closed: Boolean(feature.params.closed),
                            ruled: feature.params.transition === 'ruled',
                            operation: op,
                          };
                        })()
                    : legacyType === 'solid.align'
                      ? (() => {
                          const savedFrom = (feature.params.from as AlignPick | undefined) ?? null;
                          const savedTo = (feature.params.to as AlignPick | undefined) ?? null;
                          const savedFlip = feature.params.flip === true;
                          const savedAngle =
                            typeof feature.params.angleDeg === 'number' && Number.isFinite(feature.params.angleDeg)
                              ? feature.params.angleDeg
                              : 0;
                          return {
                            from: savedFrom,
                            to: savedTo,
                            flip: savedFlip,
                            angle: String(savedAngle),
                            capturePosition: true,
                          };
                        })()
                    : hydrateValuesFromFeature(def, feature);
    const defaultGizmo = getPluginGizmoArrowInputs(def).find((i) => i.gizmo === 'normal' || i.gizmo === 'arrow') ?? getPluginGizmoArrowInputs(def)[0] ?? null;
    set({
      active: true,
      pluginId: def.id,
      editingId: feature.id,
      editingLegacyType: legacyType,
      values,
      pickMode:
        def.id === 'loft'
          ? { kind: 'profile', inputId: 'sections' }
          : def.id === 'align'
            ? { kind: 'alignPick', inputId: (values as Record<string, unknown>).from ? 'to' : 'from' }
            : null,
      hoverPlane: null,
      hoverPoint: null,
      hoverAlignPick: null,
      showOriginPicker: false,
      operationChosen: true,
      renderMode: feature.params.renderMode === 'mesh' ? 'mesh' : 'brep',
      activeGizmoInputId: defaultGizmo?.id ?? null,
      error: null,
    });
    schedulePluginPreview();
  },

  close: () => {
    if (previewTimer) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }
    const editing = get().editingId;
    clearHeldPrimitivePreview('plugin');
    clearPrimitiveHelperLines();
    useKernelStore.getState().clearPreview();
    clearPrimitiveHelperLines();
    set({
      active: false,
      pluginId: null,
      editingId: null,
      editingLegacyType: null,
      values: {},
      pickMode: null,
      hoverPlane: null,
      hoverPoint: null,
      hoverPath: null,
      hoverEdge: null,
      hoverAlignPick: null,
      hoveredTangentCurve: null,
      helperLines: [],
      showOriginPicker: false,
      activeGizmoInputId: null,
      error: null,
    });
    deactivateTool('pluginTool');
    if (editing) resumeFeatureTip();
  },

  setValue: (inputId, value, source) => {
    const state = get();
    const def = getActivePluginDef(state);
    const nextOpChosen = inputId === 'operation' ? true : state.operationChosen;
    let nextValues: Record<string, unknown> = { ...state.values, [inputId]: value };
    let nextPick = state.pickMode;
    if (def) {
      if (def.id === 'loft' && (inputId === 'start' || inputId === 'end' || inputId === 'closed' || inputId === 'ruled')) {
        const secs = Array.isArray(nextValues.sections) ? (nextValues.sections as PluginProfileValue[]) : [];
        const isClosed = Boolean(nextValues.closed) && secs.length >= 3;
        const isRuled = Boolean(nextValues.ruled);
        const fixEnd = (val: unknown, sec: PluginProfileValue | undefined): 'free' | 'direction' | 'tangent' => {
          if (isClosed || isRuled) return 'free';
          if (val === 'tangent' && sec?.kind !== 'face') return 'free';
          return val === 'direction' || val === 'tangent' ? val : 'free';
        };
        nextValues = {
          ...nextValues,
          closed: isClosed,
          start: fixEnd(nextValues.start, secs[0]),
          end: fixEnd(nextValues.end, secs[secs.length - 1]),
        };
      }
      // If a select/boolean changed visibility of placement inputs (e.g. Shell Faces ↔ Body, Mirror Bodies ↔ Faces ↔ Features),
      // clear any selection inputs that became hidden, auto-select sole body when entering body mode, and recompute pickMode cleanly.
      const changedDef = def.inputs.find((i) => i.id === inputId);
      if (changedDef && (changedDef.type === 'select' || changedDef.type === 'boolean')) {
        for (const inp of def.inputs) {
          const visible = isPluginInputVisible(inp, nextValues);
          if (!visible) {
            if (inp.type === 'bodies' || inp.type === 'faces' || inp.type === 'features') {
              nextValues = { ...nextValues, [inp.id]: [] };
            } else if (inp.type === 'body' || inp.type === 'face' || inp.type === 'point') {
              nextValues = { ...nextValues, [inp.id]: null };
            }
          } else if (inp.type === 'body' && !nextValues[inp.id]) {
            const solids = useKernelStore.getState().solids;
            if (solids.length === 1) {
              nextValues = { ...nextValues, [inp.id]: bodyValueForSolidId(solids[0]!.bodyId) };
            }
          }
        }
        // Switching Scale Origin -> Point resets scale to 1 and enters 3D point picking immediately.
        if (inputId === 'anchor' && value === 'point' && def.inputs.some((i) => i.id === 'point' && i.type === 'point')) {
          if ('factor' in nextValues) nextValues.factor = 1;
          if ('sx' in nextValues) nextValues.sx = 1;
          if ('sy' in nextValues) nextValues.sy = 1;
          if ('sz' in nextValues) nextValues.sz = 1;
          if ('deltaDistance' in nextValues) nextValues.deltaDistance = '0';
          nextPick = { kind: 'point', inputId: 'point' };
        } else if (def.id === 'combine' && inputId === 'clearanceScope' && value === 'faces') {
          nextPick = { kind: 'faces', inputId: 'clearanceFaces' };
        } else if (def.id === 'loft') {
          nextPick = { kind: 'profile', inputId: 'sections' };
        } else if (def.id === 'align') {
          nextPick = state.pickMode ?? { kind: 'alignPick', inputId: nextValues.from ? 'to' : 'from' };
        } else {
          nextPick = nextRequiredPickMode(def, nextValues);
        }
      }

      if (def.id === 'pattern-rect' && inputId === 'mode') {
        const hasObjs =
          nextValues.type === 'faces'
            ? Array.isArray(nextValues.faces) && nextValues.faces.length > 0
            : Array.isArray(nextValues.bodies) && nextValues.bodies.length > 0;
        const a1 = nextValues.axis1 as PluginPointPairValue | null | undefined;
        if (value !== 'distance' && hasObjs && !(a1?.start && a1?.end)) {
          nextPick = { kind: 'pointPair', inputId: 'axis1', stage: a1?.start ? 'end' : 'start' };
        } else if (value === 'distance' && nextPick?.kind === 'pointPair') {
          nextPick = null;
        }
      }
      if (def.id === 'pattern-rect' && inputId === 'distance2') {
        const d2 = parsePluginLengthMm(value) ?? 0;
        const c2 = Number(nextValues.count2 ?? 1);
        if (Math.abs(d2) > 1e-4 && (!Number.isFinite(c2) || c2 < 2)) {
          nextValues = { ...nextValues, count2: 2 };
        }
      }
      if (def.id === 'pattern-rect' && inputId === 'distance3') {
        const d3 = parsePluginLengthMm(value) ?? 0;
        const c3 = Number(nextValues.count3 ?? 1);
        if (Math.abs(d3) > 1e-4 && (!Number.isFinite(c3) || c3 < 2)) {
          nextValues = { ...nextValues, count3: 2 };
        }
      }
      if (def.id === 'pattern-rect' && inputId === 'showAxis3') {
        if (value === true) {
          const c3 = Number(nextValues.count3 ?? 1);
          const d3 = parsePluginLengthMm(nextValues.distance3) ?? 0;
          nextValues = {
            ...nextValues,
            count3: !Number.isFinite(c3) || c3 < 2 ? 2 : c3,
            ...(nextValues.mode === 'distance' && Math.abs(d3) < 1e-4 ? { distance3: '20' } : {}),
          };
          if (nextValues.mode !== 'distance') {
            nextPick = { kind: 'pointPair', inputId: 'axis3', stage: 'start' };
          }
        } else {
          nextValues = {
            ...nextValues,
            count3: 1,
            distance3: '0',
            axis3: null,
            axis3Dir: null,
          };
          if (
            (nextPick?.kind === 'pointPair' && nextPick.inputId === 'axis3') ||
            (nextPick?.kind === 'axis' && nextPick.inputId === 'axis3Dir')
          ) {
            nextPick = null;
          }
        }
      }
      if (def.id === 'pattern-path' && inputId === 'type' && value === 'faces') {
        nextValues = { ...nextValues, operation: 'join' };
      }
      if (def.id === 'revolve' && inputId === 'flip') {
        if (nextValues.span === 'two') {
          const a1 = String(nextValues.angle ?? '90');
          const a2 = String(nextValues.angle2 ?? '90');
          nextValues = { ...nextValues, angle: a2, angle2: a1, flip: false };
        } else {
          const trimmed = String(nextValues.angle ?? '90').trim();
          const flipped =
            !trimmed || trimmed === '0' || trimmed === '-0'
              ? '-90'
              : trimmed.startsWith('-')
                ? trimmed.slice(1)
                : `-${trimmed}`;
          nextValues = { ...nextValues, angle: flipped, flip: false };
        }
      }
      if (def.id === 'revolve' && inputId === 'span') {
        const curA = Number.parseFloat(String(nextValues.angle ?? '90'));
        const absA = Number.isFinite(curA) ? Math.abs(curA) : 90;
        if (value === 'two') {
          if (absA >= 359) {
            nextValues = { ...nextValues, angle: '90', angle2: '90' };
          } else {
            const c1 = Math.max(0, Math.min(360, absA));
            const a2 = Math.min(90, Math.max(15, 360 - c1));
            nextValues = {
              ...nextValues,
              angle: String(Math.round(c1 * 100) / 100),
              angle2: String(Math.round(a2 * 100) / 100),
            };
          }
        } else if (absA < 1e-4) {
          nextValues = { ...nextValues, angle: '360' };
        }
      }
      if (def.id === 'pattern-circ' && inputId === 'diameter') {
        const newDia = parsePluginLengthMm(value);
        const ax = nextValues.axis as PluginAxisValue | null | undefined;
        const ctr = nextValues.center as PluginPointValue | null | undefined;
        if (newDia !== null && newDia > 0.01 && ax?.isPlanarFace && ctr?.point) {
          const solids = useKernelStore.getState().solids;
          const bodyCenter = (() => {
            let minX = Infinity, minY = Infinity, minZ = Infinity;
            let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
            if (nextValues.type === 'faces') {
              const fList = Array.isArray(nextValues.faces) ? (nextValues.faces as PluginFaceValue[]) : [];
              for (const f of fList) {
                const s = solids.find((sol) => sol.bodyId === f.bodyId);
                const face = s?.faces.find((sf) =>
                  f.pickToken ? sf.pickToken === f.pickToken : Boolean(f.faceName) && sf.faceName === f.faceName,
                );
                if (!face) continue;
                for (let i = 0; i + 2 < face.positions.length; i += 3) {
                  const x = face.positions[i]!, y = face.positions[i + 1]!, z = face.positions[i + 2]!;
                  if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
                  if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
                }
              }
            } else {
              const bList = Array.isArray(nextValues.bodies) ? (nextValues.bodies as PluginBodyValue[]) : [];
              const ids = new Set(bList.map((b) => b.bodyId));
              for (const s of solids) {
                if (!ids.has(s.bodyId)) continue;
                for (const face of s.faces) {
                  for (let i = 0; i + 2 < face.positions.length; i += 3) {
                    const x = face.positions[i]!, y = face.positions[i + 1]!, z = face.positions[i + 2]!;
                    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
                    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
                  }
                }
              }
            }
            if (!Number.isFinite(minX)) return null;
            return [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5] as PluginVec3;
          })();
          if (bodyCenter) {
            const n = ax.direction;
            const dx = ctr.point[0] - bodyCenter[0];
            const dy = ctr.point[1] - bodyCenter[1];
            const dz = ctr.point[2] - bodyCenter[2];
            const alongN = dx * n[0] + dy * n[1] + dz * n[2];
            const rx = dx - alongN * n[0];
            const ry = dy - alongN * n[1];
            const rz = dz - alongN * n[2];
            const rLen = Math.hypot(rx, ry, rz);
            if (rLen > 1e-4) {
              const newR = newDia * 0.5;
              const projBx = bodyCenter[0] + alongN * n[0];
              const projBy = bodyCenter[1] + alongN * n[1];
              const projBz = bodyCenter[2] + alongN * n[2];
              const nextPt: PluginVec3 = [
                projBx + (rx / rLen) * newR,
                projBy + (ry / rLen) * newR,
                projBz + (rz / rLen) * newR,
              ];
              nextValues = { ...nextValues, center: { point: nextPt, uv: ctr.uv } satisfies PluginPointValue };
            }
          }
        }
      }
      const refFaceVal = nextValues.refFace as PluginFaceValue | null | undefined;
      if (refFaceVal && Array.isArray(refFaceVal.origin) && Array.isArray(refFaceVal.normal)) {
        const boxAnchor = pluginScaleBodiesBoxAndAnchor(nextValues, useKernelStore.getState().solids);
        if (boxAnchor) {
          const baseDist =
            (refFaceVal.origin[0] - boxAnchor.anchor[0]) * refFaceVal.normal[0] +
            (refFaceVal.origin[1] - boxAnchor.anchor[1]) * refFaceVal.normal[1] +
            (refFaceVal.origin[2] - boxAnchor.anchor[2]) * refFaceVal.normal[2];
          if (Math.abs(baseDist) > 1e-4) {
            const domAxis: 'sx' | 'sy' | 'sz' =
              Math.abs(refFaceVal.normal[0]) >= Math.abs(refFaceVal.normal[1]) &&
              Math.abs(refFaceVal.normal[0]) >= Math.abs(refFaceVal.normal[2])
                ? 'sx'
                : Math.abs(refFaceVal.normal[1]) >= Math.abs(refFaceVal.normal[2])
                  ? 'sy'
                  : 'sz';
            if (inputId === 'deltaDistance') {
              const delta = parsePluginLengthMm(value) ?? 0;
              const nextFactor = Math.max(0.01, Math.round(((baseDist + delta) / baseDist) * 10000) / 10000);
              if (nextValues.mode === 'nonUniform') {
                nextValues[domAxis] = nextFactor;
              } else {
                nextValues.factor = nextFactor;
              }
            } else if (inputId === 'factor' || inputId === domAxis) {
              const f = Math.max(0.01, Number(value) || 1);
              nextValues.deltaDistance = formatSnappedLength(baseDist * (f - 1));
            }
          }
        }
      }
      if (inputId !== 'operation' && nextPick === null) {
        nextValues = maybeAutoOperation(def, nextValues, nextOpChosen);
      }
    }
    set({
      values: nextValues,
      pickMode: nextPick,
      hoverBodyId: null,
      hoverFeatureId: null,
      operationChosen: nextOpChosen,
      ...(source === 'drag' ? { activeGizmoInputId: inputId } : {}),
      error: null,
    });
    if (source === 'drag') {
      requestDragFocus(`plugin-${inputId}`);
    }
    if (nextPick === null) {
      schedulePluginPreview();
    } else {
      useKernelStore.getState().clearPreview();
    }
  },

  setActiveGizmoInputId: (activeGizmoInputId) => set({ activeGizmoInputId }),

  setHoverPlane: (hoverPlane) => set({ hoverPlane }),
  setHoverPoint: (hoverPoint) => set({ hoverPoint }),
  setHoverPath: (hoverPath) => set({ hoverPath }),
  setHoverBodyId: (hoverBodyId) => set({ hoverBodyId }),
  setHoverFeatureId: (hoverFeatureId) => set({ hoverFeatureId }),
  setHoverEdge: (hoverEdge) => set({ hoverEdge }),
  setHoverDatumAxis: (hoverDatumAxis) => set({ hoverDatumAxis }),
  setHoverAxisLine: (hoverAxisLine) => {
    const prev = get().hoverAxisLine;
    if (prev === hoverAxisLine) return;
    if (
      prev &&
      hoverAxisLine &&
      prev.kind === hoverAxisLine.kind &&
      prev.bodyId === hoverAxisLine.bodyId &&
      prev.edgeName === hoverAxisLine.edgeName &&
      prev.sketchId === hoverAxisLine.sketchId &&
      prev.lineId === hoverAxisLine.lineId
    ) {
      return;
    }
    set({ hoverAxisLine });
  },
  setHoveredTangentCurve: (hoveredTangentCurve) => set({ hoveredTangentCurve }),

  toggleOriginPicker: () => {
    set((s) => {
      const nextShow = !s.showOriginPicker;
      if (nextShow) {
        const def = getActivePluginDef(s);
        const axisInp = def?.inputs.find((i) => i.type === 'axis' && isPluginInputVisible(i, s.values));
        const hasPlane = def?.inputs.some((i) => i.type === 'plane' && isPluginInputVisible(i, s.values));
        if (axisInp && !hasPlane) {
          return { showOriginPicker: true, pickMode: { kind: 'axis', inputId: axisInp.id } };
        }
      }
      return { showOriginPicker: nextShow };
    });
  },

  cyclePickStep: () => {
    const state = get();
    if (!state.active) return false;
    const def = getActivePluginDef(state);
    if (!def) return false;
    const steps: PluginPickMode[] = [];
    for (const inp of def.inputs) {
      if (!isPluginInputVisible(inp, state.values)) continue;
      if (inp.type === 'bodies') steps.push({ kind: 'bodies', inputId: inp.id });
      else if (inp.type === 'body') steps.push({ kind: 'body', inputId: inp.id });
      else if (inp.type === 'features') steps.push({ kind: 'features', inputId: inp.id });
      else if (inp.type === 'faces') steps.push({ kind: 'faces', inputId: inp.id, sameBody: inp.sameBody });
      else if (inp.type === 'axis') steps.push({ kind: 'axis', inputId: inp.id });
      else if (inp.type === 'edges') steps.push({ kind: 'edges', inputId: inp.id });
      else if (inp.type === 'face') steps.push({ kind: 'face', inputId: inp.id });
      else if (inp.type === 'plane') steps.push({ kind: 'plane', inputId: inp.id });
      else if (inp.type === 'point') steps.push({ kind: 'point', inputId: inp.id, planeInputId: inp.on });
      else if (inp.type === 'path') steps.push({ kind: 'path', inputId: inp.id });
      else if (inp.type === 'profile') steps.push({ kind: 'profile', inputId: inp.id });
    }
    if (steps.length < 2) return false;
    const curIdx = state.pickMode
      ? steps.findIndex(
          (st) =>
            st &&
            state.pickMode &&
            st.kind === state.pickMode.kind &&
            'inputId' in st &&
            'inputId' in state.pickMode &&
            st.inputId === state.pickMode.inputId,
        )
      : -1;
    const nextStep = steps[(curIdx + 1) % steps.length]!;
    set({
      pickMode: nextStep,
      hoverPlane: null,
      hoverPoint: null,
      hoverPath: null,
      hoverBodyId: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextStep),
      error: null,
    });
    return true;
  },

  restoreWithPlane: (pluginId, prevValues, planeInputId, plane) => {
    const def = pluginDefLookup(pluginId);
    if (!def) return;
    if (get().active) get().close();
    clearHeldPrimitivePreview('plugin');
    clearPrimitiveHelperLines();
    activateTool('pluginTool', def.category || 'Primitives');
    const planeVal: PluginPlaneValue = {
      kind: plane.kind,
      datum: plane.datum,
      constructionId: plane.constructionId,
      body: plane.body,
      faceName: plane.faceName,
      origin: plane.origin,
      x: plane.x,
      y: plane.y,
      normal: plane.normal,
    };
    const planeDef = def.inputs.find((i) => i.id === planeInputId && i.type === 'plane');
    let nextPlaneField: unknown = planeVal;
    if (planeDef && planeDef.type === 'plane' && planeDef.multiple) {
      const prevRaw = prevValues[planeInputId];
      const prevList = Array.isArray(prevRaw)
        ? (prevRaw as PluginPlaneValue[])
        : prevRaw
          ? [prevRaw as PluginPlaneValue]
          : [];
      nextPlaneField = prevList.some((p) => samePluginPlane(p, planeVal))
        ? prevList
        : [...prevList, planeVal];
    }
    const nextValues: Record<string, unknown> = {
      ...defaultPluginInputValues(def),
      ...prevValues,
      [planeInputId]: nextPlaneField,
    };
    const nextPick = nextRequiredPickMode(def, nextValues);
    const resolvedValues =
      nextPick === null ? maybeAutoOperation(def, nextValues, get().operationChosen) : nextValues;
    const defaultGizmo =
      getPluginGizmoArrowInputs(def).find((i) => i.gizmo === 'normal' || i.gizmo === 'arrow') ??
      getPluginGizmoArrowInputs(def)[0] ??
      null;
    set({
      active: true,
      pluginId: def.id,
      editingId: null,
      editingLegacyType: null,
      values: resolvedValues,
      pickMode: nextPick,
      hoverPlane: null,
      hoverPoint: null,
      hoverPath: null,
      hoverBodyId: null,
      hoveredTangentCurve: null,
      helperLines: [],
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      operationChosen: false,
      activeGizmoInputId: defaultGizmo?.id ?? null,
      error: null,
    });
    if (nextPick === null) {
      schedulePluginPreview();
    }
  },

  startPickingPath: (inputId) => {
    set({
      pickMode: { kind: 'path', inputId },
      hoverPath: null,
      showOriginPicker: false,
      error: null,
    });
    useKernelStore.getState().clearPreview();
  },

  pickPath: (path) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def || state.pickMode?.kind !== 'path') return;
    const inputId = state.pickMode.inputId;
    let nextPath: PluginPathValue | null = path;
    let keepPickingPath = false;
    if (def.id === 'pattern-path') {
      const existing = state.values[inputId] as PluginPathValue | null | undefined;
      const samePt3 = (a: PluginVec3, b: PluginVec3, tol = 0.15) =>
        Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= tol;
      const matchesPath = (a: PluginPathValue, b: PluginPathValue) => {
        if (a.kind === 'edge' && b.kind === 'edge' && a.bodyId === b.bodyId && a.edgeNames?.length && b.edgeNames?.length) {
          return b.edgeNames.every((e) => a.edgeNames!.includes(e));
        }
        if (a.kind === 'sketch' && b.kind === 'sketch' && a.sketchId === b.sketchId && a.itemIds?.length && b.itemIds?.length) {
          return b.itemIds.every((id) => a.itemIds!.includes(id));
        }
        return false;
      };
      if (existing && matchesPath(existing, path)) {
        nextPath = null;
        keepPickingPath = true;
      } else if (existing && !existing.closed && !path.closed && existing.points.length >= 2 && path.points.length >= 2) {
        const pStart = existing.points[0]!;
        const pEnd = existing.points[existing.points.length - 1]!;
        const qStart = path.points[0]!;
        const qEnd = path.points[path.points.length - 1]!;
        let combinedPts: PluginVec3[] | null = null;
        if (samePt3(pEnd, qStart)) {
          combinedPts = [...existing.points, ...path.points.slice(1)];
        } else if (samePt3(pEnd, qEnd)) {
          combinedPts = [...existing.points, ...path.points.slice(0, -1).reverse()];
        } else if (samePt3(pStart, qEnd)) {
          combinedPts = [...path.points.slice(0, -1), ...existing.points];
        } else if (samePt3(pStart, qStart)) {
          combinedPts = [...path.points.slice(1).reverse(), ...existing.points];
        }
        if (combinedPts) {
          const closed = combinedPts.length > 3 && samePt3(combinedPts[0]!, combinedPts[combinedPts.length - 1]!);
          const sameEdge = existing.kind === 'edge' && path.kind === 'edge' && existing.bodyId === path.bodyId;
          const sameSketch = existing.kind === 'sketch' && path.kind === 'sketch' && existing.sketchId === path.sketchId;
          nextPath = {
            ...existing,
            kind: sameEdge ? 'edge' : sameSketch ? 'sketch' : existing.kind,
            ...(sameSketch ? { itemIds: [...new Set([...(existing.itemIds ?? []), ...(path.itemIds ?? [])])] } : {}),
            ...(sameEdge ? { edgeNames: [...new Set([...(existing.edgeNames ?? []), ...(path.edgeNames ?? [])])] } : {}),
            points: combinedPts,
            closed,
          };
          keepPickingPath = !closed;
        }
      }
    }
    let nextValues: Record<string, unknown> = { ...state.values, [inputId]: nextPath };
    if (def.id === 'pattern-path' && !nextPath) {
      nextValues = { ...nextValues, distance: '0' };
    }
    const nextPick = keepPickingPath
      ? { kind: 'path' as const, inputId }
      : nextRequiredPickMode(def, nextValues);
    if (nextPick === null) {
      nextValues = maybeAutoOperation(def, nextValues, state.operationChosen);
    }
    set({
      values: nextValues,
      pickMode: nextPick,
      hoverPath: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  clearPath: (inputId) => {
    const state = get();
    const def = getActivePluginDef(state);
    const nextValues = {
      ...state.values,
      [inputId]: null,
      ...(def?.id === 'pattern-path' ? { distance: '0' } : {}),
    };
    set({
      values: nextValues,
      pickMode: { kind: 'path', inputId },
      hoverPath: null,
      error: null,
    });
    useKernelStore.getState().clearPreview();
  },

  startPickingProfile: (inputId) => {
    set({
      pickMode: { kind: 'profile', inputId },
      hoverPath: null,
      hoverPlane: null,
      showOriginPicker: false,
      error: null,
    });
  },

  pickProfile: (profile, additive = false) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def || state.pickMode?.kind !== 'profile') return;
    const inputId = state.pickMode.inputId;
    const inpDef = def.inputs.find((i) => i.id === inputId && i.type === 'profile');
    let nextVal: unknown = profile;
    let keepPicking = false;
    let nextLoftIdx = state.activeLoftSectionIndex;
    let extraVals: Record<string, unknown> = {};
    if (def.id === 'loft') {
      const prev = Array.isArray(state.values[inputId])
        ? (state.values[inputId] as PluginProfileValue[])
        : [];
      const doc = useDocumentStore.getState().document;
      const sameSec = (a: PluginProfileValue, b: PluginProfileValue) => {
        if (a.kind !== b.kind) return false;
        if (a.kind === 'sketch') return Boolean(a.loopKey && a.loopKey === b.loopKey);
        if (a.bodyId !== b.bodyId) return false;
        if (a.pickToken && b.pickToken) return a.pickToken === b.pickToken;
        return a.faceName === b.faceName;
      };
      const existingIdx = prev.findIndex((p) => sameSec(p, profile));
      const labeled: PluginProfileValue = {
        ...profile,
        label:
          profile.kind === 'sketch' && profile.sketchId
            ? (findSketch(doc, profile.sketchId)?.sketch.name ?? profile.label ?? 'Profile')
            : (profile.label ?? 'Face'),
        twist: profile.twist ?? '0',
      };
      const nextList =
        existingIdx >= 0 ? prev.filter((_, i) => i !== existingIdx) : [...prev, labeled];
      const sel = useSelectionStore.getState();
      sel.setRegions(nextList.filter((p) => p.kind === 'sketch' && p.loopKey).map((p) => p.loopKey!));
      sel.setFace(null);
      for (const p of nextList) {
        if (p.kind === 'face' && p.bodyId && p.faceName) {
          sel.clickFace(
            {
              bodyId: p.bodyId,
              faceName: p.faceName,
              ...(p.pickToken ? { pickToken: p.pickToken } : {}),
              origin: p.frame?.origin ?? [0, 0, 0],
              normal: p.frame?.normal ?? [0, 0, 1],
              outline: [p.uv, ...(p.holes ?? [])],
              ...(p.faceRef ? { ref: p.faceRef } : {}),
            },
            true,
          );
        }
      }
      nextVal = nextList;
      keepPicking = true;
      nextLoftIdx = nextList.length > 0 ? nextList.length - 1 : null;
      const closed = Boolean(state.values.closed) && nextList.length >= 3;
      const ruled = Boolean(state.values.ruled);
      const fixEnd = (val: unknown, sec: PluginProfileValue | undefined): LoftEndCondition => {
        if (closed || ruled) return 'free';
        if (val === 'tangent' && sec?.kind !== 'face') return 'free';
        return val === 'direction' || val === 'tangent' ? val : 'free';
      };
      const hasBody = !!lastSolidBodyId(doc);
      extraVals = {
        closed,
        start: fixEnd(state.values.start, nextList[0]),
        end: fixEnd(state.values.end, nextList[nextList.length - 1]),
        ...(!state.operationChosen
          ? { operation: hasBody && nextList.some((p) => p.kind === 'face') ? 'join' : 'new' }
          : {}),
      };
    } else if (inpDef && inpDef.type === 'profile' && inpDef.multiple) {
      const prev = Array.isArray(state.values[inputId])
        ? (state.values[inputId] as PluginProfileValue[])
        : [];
      if (profile.kind === 'face') {
        useSelectionStore.getState().clearRegions();
        nextVal = [profile];
      } else {
        const key = profile.loopKey ?? '';
        const prevSketches = prev.filter((p) => p.kind === 'sketch');
        const exists = key ? prevSketches.some((p) => p.loopKey === key) : false;
        const nextList = exists
          ? prevSketches.filter((p) => p.loopKey !== key)
          : additive
            ? [...prevSketches, profile]
            : [profile];
        useSelectionStore.getState().setRegions(nextList.map((p) => p.loopKey).filter((k): k is string => Boolean(k)));
        nextVal = nextList;
        keepPicking = nextList.length === 0 || (additive && nextList.length > 0);
      }
    }
    const nextValues = { ...state.values, ...extraVals, [inputId]: nextVal };
    const nextPick = keepPicking
      ? { kind: 'profile' as const, inputId }
      : nextRequiredPickMode(def, nextValues);
    set({
      values: nextValues,
      pickMode: nextPick,
      activeLoftSectionIndex: nextLoftIdx,
      hoverPath: null,
      hoverPlane: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    if (def.id !== 'loft' || (Array.isArray(nextVal) && nextVal.length >= 2)) {
      schedulePluginPreview();
    } else {
      useKernelStore.getState().clearPreview();
    }
  },

  clearProfile: (inputId) => {
    const state = get();
    const def = getActivePluginDef(state);
    const inpDef = def?.inputs.find((i) => i.id === inputId && i.type === 'profile');
    const isMulti = Boolean(inpDef && inpDef.type === 'profile' && inpDef.multiple);
    if (isMulti) {
      useSelectionStore.getState().clearRegions();
      useSelectionStore.getState().setFace(null);
    }
    set({
      values: { ...state.values, [inputId]: isMulti ? [] : null },
      pickMode: { kind: 'profile', inputId },
      activeLoftSectionIndex: null,
      hoverPath: null,
      error: null,
    });
    useKernelStore.getState().clearPreview();
  },

  setActiveLoftSection: (index) => set({ activeLoftSectionIndex: index }),

  moveLoftSection: (index, delta) => {
    const state = get();
    const list = Array.isArray(state.values.sections) ? [...(state.values.sections as PluginProfileValue[])] : [];
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target]!, list[index]!];
    const nextIdx =
      state.activeLoftSectionIndex === index
        ? target
        : state.activeLoftSectionIndex === target
          ? index
          : state.activeLoftSectionIndex;
    set({
      values: { ...state.values, sections: list },
      activeLoftSectionIndex: nextIdx,
      error: null,
    });
    if (list.length >= 2) schedulePluginPreview();
  },

  removeLoftSection: (index) => {
    const state = get();
    const prev = Array.isArray(state.values.sections) ? (state.values.sections as PluginProfileValue[]) : [];
    const nextList = prev.filter((_, i) => i !== index);
    const sel = useSelectionStore.getState();
    sel.setRegions(nextList.filter((p) => p.kind === 'sketch' && p.loopKey).map((p) => p.loopKey!));
    sel.setFace(null);
    const nextIdx =
      nextList.length === 0
        ? null
        : state.activeLoftSectionIndex === index
          ? Math.min(index, nextList.length - 1)
          : state.activeLoftSectionIndex !== null && state.activeLoftSectionIndex > index
            ? state.activeLoftSectionIndex - 1
            : state.activeLoftSectionIndex;
    set({
      values: { ...state.values, sections: nextList, closed: Boolean(state.values.closed) && nextList.length >= 3 },
      activeLoftSectionIndex: nextIdx,
      error: null,
    });
    if (nextList.length >= 2) schedulePluginPreview();
    else useKernelStore.getState().clearPreview();
  },

  setLoftSectionTwist: (index, twist) => {
    const state = get();
    const prev = Array.isArray(state.values.sections) ? (state.values.sections as PluginProfileValue[]) : [];
    if (index < 0 || index >= prev.length) return;
    const nextList = prev.map((p, i) => (i === index ? { ...p, twist } : p));
    set({
      values: { ...state.values, sections: nextList },
      activeLoftSectionIndex: index,
      error: null,
    });
    if (nextList.length >= 2) schedulePluginPreview();
  },

  startPickingAlign: (inputId) => {
    set({
      pickMode: { kind: 'alignPick', inputId },
      hoverAlignPick: null,
      showOriginPicker: false,
      error: null,
    });
  },

  pickAlign: (pick) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def) return;
    const slot = state.pickMode?.kind === 'alignPick' ? state.pickMode.inputId : 'from';
    const curFrom = state.values.from as AlignPick | null | undefined;
    const curTo = state.values.to as AlignPick | null | undefined;
    if (slot === 'from') {
      if (curTo && curTo.bodyId === pick.bodyId && pick.bodyId !== '__origin__') {
        set({
          values: { ...state.values, from: pick, to: null },
          pickMode: { kind: 'alignPick', inputId: 'to' },
          error: null,
        });
        return;
      }
      set({
        values: { ...state.values, from: pick },
        pickMode: { kind: 'alignPick', inputId: 'to' },
        error: null,
      });
      return;
    }
    if (curFrom && pick.bodyId === curFrom.bodyId && pick.bodyId !== '__origin__') {
      set({ error: 'Pick a To target on a different body.' });
      return;
    }
    set({
      values: { ...state.values, to: pick },
      pickMode: { kind: 'alignPick', inputId: 'to' },
      error: null,
    });
  },

  clearAlignPick: (inputId) => {
    const state = get();
    set({
      values: { ...state.values, [inputId]: null },
      pickMode: { kind: 'alignPick', inputId },
      error: null,
    });
  },

  setHoverAlignPick: (hoverAlignPick) => set({ hoverAlignPick }),

  rotateAlign90: () => {
    const state = get();
    const cur = Number.parseFloat(String(state.values.angle ?? '0')) || 0;
    const next = (((Math.round(cur) + 90) % 360) + 360) % 360;
    set({
      values: { ...state.values, angle: String(next) },
      error: null,
    });
  },

  nudgeRevolveOperation: (cutsMaterial) => {
    const state = get();
    if (!state.active || state.pluginId !== 'revolve' || state.operationChosen) return;
    const doc = useDocumentStore.getState().document;
    const hasBody = !!lastSolidBodyId(doc);
    const profs = Array.isArray(state.values.profiles) ? (state.values.profiles as PluginProfileValue[]) : [];
    const hasHost = profs.some((p) => p.kind === 'face' && Boolean(p.bodyId));
    const next = inferRevolveOperation(hasBody, hasHost, cutsMaterial);
    if (state.values.operation !== next) {
      set({ values: { ...state.values, operation: next } });
    }
  },

  startPickingPlane: (inputId) => {
    const def = getActivePluginDef(get());
    set({
      pickMode: { kind: 'plane', inputId },
      hoverPlane: null,
      hoverPoint: null,
      showOriginPicker: shouldAutoShowOrigin(def, { kind: 'plane', inputId }),
      error: null,
    });
  },

  pickPlane: (plane, faceRef, inputIdOverride) => {
    const state = get();
    const def = getActivePluginDef(state);
    const planeInputId =
      inputIdOverride ?? (state.pickMode?.kind === 'plane' ? state.pickMode.inputId : null);
    if (!def || !planeInputId) return;
    const val: PluginPlaneValue = {
      kind: plane.kind,
      ...(plane.datum ? { datum: plane.datum } : {}),
      ...(plane.constructionId ? { constructionId: plane.constructionId } : {}),
      ...(plane.body ? { body: plane.body } : {}),
      ...(plane.faceName ? { faceName: plane.faceName } : {}),
      origin: plane.origin,
      x: plane.x,
      y: plane.y,
      normal: plane.normal,
      ...(faceRef ? { faceRef } : {}),
    };
    const planeDef = def.inputs.find((i) => i.id === planeInputId && i.type === 'plane');
    const isMulti = Boolean(planeDef && planeDef.type === 'plane' && planeDef.multiple);
    let nextPlaneField: unknown = val;
    if (isMulti) {
      const prevRaw = state.values[planeInputId];
      const prevList = Array.isArray(prevRaw)
        ? (prevRaw as PluginPlaneValue[])
        : prevRaw
          ? [prevRaw as PluginPlaneValue]
          : [];
      const exists = prevList.some((p) => samePluginPlane(p, val));
      nextPlaneField = exists
        ? prevList.filter((p) => !samePluginPlane(p, val))
        : [...prevList, val];
    }
    // Clear any point inputs that depend on this plane so the user places a fresh point on the new plane
    const nextValues: Record<string, unknown> = { ...state.values, [planeInputId]: nextPlaneField };
    for (const inp of def.inputs) {
      if (inp.type === 'point' && (!inp.on || inp.on === planeInputId)) {
        nextValues[inp.id] = null;
      }
    }
    const nextPick = nextRequiredPickMode(def, nextValues);
    clearPrimitiveHelperLines();
    set({
      values: nextValues,
      pickMode: nextPick,
      hoverPlane: null,
      hoverPoint: null,
      hoverPath: null,
      hoverEdge: null,
      hoverAlignPick: null,
      hoveredTangentCurve: null,
      helperLines: [],
      showOriginPicker: isMulti
        ? state.showOriginPicker
        : nextPick?.kind === 'plane' && def.inputs[0]?.type === 'plane',
      error: null,
    });
    schedulePluginPreview();
  },

  clearPlane: (inputId) => {
    const state = get();
    const def = getActivePluginDef(state);
    const planeDef = def?.inputs.find((i) => i.id === inputId && i.type === 'plane');
    const isMulti = Boolean(planeDef && planeDef.type === 'plane' && planeDef.multiple);
    const nextValues: Record<string, unknown> = { ...state.values, [inputId]: isMulti ? [] : null };
    if (def) {
      for (const inp of def.inputs) {
        if (inp.type === 'point' && (!inp.on || inp.on === inputId)) {
          nextValues[inp.id] = null;
        }
      }
    }
    clearPrimitiveHelperLines();
    set({
      values: nextValues,
      pickMode: { kind: 'plane', inputId },
      hoverPlane: null,
      hoverPoint: null,
      hoverPath: null,
      hoverEdge: null,
      hoverAlignPick: null,
      hoveredTangentCurve: null,
      helperLines: [],
      showOriginPicker: def?.inputs[0]?.type === 'plane' ? true : state.showOriginPicker,
      error: null,
    });
    schedulePluginPreview();
  },

  startPickingPoint: (inputId, planeInputId) => {
    set({
      pickMode: { kind: 'point', inputId, planeInputId },
      hoverPlane: null,
      hoverPoint: null,
      showOriginPicker: false,
      error: null,
    });
  },

  startPickingPointPair: (inputId) => {
    const cur = get().values[inputId] as PluginPointPairValue | null | undefined;
    const stage: 'start' | 'end' = cur?.start && !cur?.end ? 'end' : 'start';
    set({
      pickMode: { kind: 'pointPair', inputId, stage },
      hoverPlane: null,
      hoverPoint: null,
      showOriginPicker: false,
      error: null,
    });
  },

  pickPointPair: (point) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def || state.pickMode?.kind !== 'pointPair') return;
    const { inputId, stage } = state.pickMode;
    const cur = state.values[inputId] as PluginPointPairValue | null | undefined;
    if (stage === 'start') {
      const nextVal: PluginPointPairValue = { start: point, end: null };
      set({
        values: { ...state.values, [inputId]: nextVal },
        pickMode: { kind: 'pointPair', inputId, stage: 'end' },
        hoverPoint: null,
        error: null,
      });
      schedulePluginPreview();
      return;
    }
    const start = cur?.start ?? point;
    const nextVal: PluginPointPairValue = { start, end: point };
    const nextValues: Record<string, unknown> = { ...state.values, [inputId]: nextVal };
    if (def.id === 'pattern-rect') {
      const dx = point[0] - start[0];
      const dy = point[1] - start[1];
      const dz = point[2] - start[2];
      const len = Math.hypot(dx, dy, dz);
      let effectiveDist = len;
      if (nextValues.mode === 'points' && len > 1e-4) {
        // Compute exact symmetric-margin Between Points distance from selected body/face vertices
        const u: PluginVec3 = [dx / len, dy / len, dz / len];
        const solids = useKernelStore.getState().solids;
        let min = Infinity;
        let max = -Infinity;
        const scan = (positions: Float32Array) => {
          for (let i = 0; i + 2 < positions.length; i += 3) {
            const t =
              (positions[i]! - start[0]) * u[0] +
              (positions[i + 1]! - start[1]) * u[1] +
              (positions[i + 2]! - start[2]) * u[2];
            if (t < min) min = t;
            if (t > max) max = t;
          }
        };
        if (nextValues.type === 'faces') {
          const faceList = Array.isArray(nextValues.faces) ? (nextValues.faces as PluginFaceValue[]) : [];
          for (const f of faceList) {
            const solid = solids.find((s) => s.bodyId === f.bodyId);
            const face = solid?.faces.find((sf) =>
              f.pickToken ? sf.pickToken === f.pickToken : Boolean(f.faceName) && sf.faceName === f.faceName,
            );
            if (face) scan(face.positions);
          }
        } else {
          const bodyList = Array.isArray(nextValues.bodies) ? (nextValues.bodies as PluginBodyValue[]) : [];
          const picked = new Set(bodyList.map((b) => b.bodyId));
          for (const solid of solids) {
            if (!picked.has(solid.bodyId)) continue;
            for (const face of solid.faces) scan(face.positions);
          }
        }
        if (Number.isFinite(min) && Number.isFinite(max)) {
          const span = Math.max(0, max - min);
          if (min >= -0.5 && max <= len + 0.5) {
            const deltaLast = len - min - max;
            if (Math.abs(deltaLast) > 1e-3) effectiveDist = deltaLast;
          } else if (len > span + 1e-3) {
            effectiveDist = len - span;
          }
        }
      }
      const fmtDist = String(Math.round(effectiveDist * 100) / 100);
      if (inputId === 'axis3') {
        const c3 = Number(nextValues.count3 ?? 1);
        if (!Number.isFinite(c3) || c3 < 2) nextValues.count3 = 2;
        if (len > 1e-4) nextValues.distance3 = fmtDist;
      } else if (inputId === 'axis2') {
        const c2 = Number(nextValues.count2 ?? 1);
        if (!Number.isFinite(c2) || c2 < 2) nextValues.count2 = 2;
        if (len > 1e-4) nextValues.distance2 = fmtDist;
      } else if (inputId === 'axis1') {
        if (len > 1e-4) nextValues.distance1 = fmtDist;
      }
    }
    let nextPickMode: PluginPickMode = null;
    if (def.id === 'pattern-rect' && inputId === 'axis1') {
      const a2 = nextValues.axis2 as PluginPointPairValue | null | undefined;
      if (!(a2?.start && a2?.end)) {
        nextPickMode = { kind: 'pointPair', inputId: 'axis2', stage: 'start' };
      }
    }
    set({
      values: nextValues,
      pickMode: nextPickMode,
      hoverPoint: null,
      error: null,
    });
    schedulePluginPreview();
  },

  clearPointPair: (inputId) => {
    const state = get();
    const def = getActivePluginDef(state);
    const nextValues: Record<string, unknown> = { ...state.values, [inputId]: null };
    if (def?.id === 'pattern-rect' && inputId === 'axis2') {
      nextValues.count2 = 1;
      nextValues.distance2 = '0';
    }
    set({
      values: nextValues,
      pickMode: { kind: 'pointPair', inputId, stage: 'start' },
      hoverPoint: null,
      error: null,
    });
    schedulePluginPreview();
  },

  startPickingAxis: (inputId) => {
    set({
      pickMode: { kind: 'axis', inputId },
      hoverPlane: null,
      hoverPoint: null,
      hoverEdge: null,
      showOriginPicker: false,
      error: null,
    });
  },

  pickAxis: (axis) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def || state.pickMode?.kind !== 'axis') return;
    const inputId = state.pickMode.inputId;
    const nextValues: Record<string, unknown> = { ...state.values, [inputId]: axis };
    if (def.id === 'pattern-rect') {
      if (inputId === 'axis1Dir') nextValues.axis1 = null;
      if (inputId === 'axis2Dir') {
        nextValues.axis2 = null;
        const c2 = Number(nextValues.count2 ?? 1);
        if (!Number.isFinite(c2) || c2 < 2) nextValues.count2 = 2;
      }
      if (inputId === 'axis3Dir') {
        nextValues.axis3 = null;
        const c3 = Number(nextValues.count3 ?? 1);
        if (!Number.isFinite(c3) || c3 < 2) nextValues.count3 = 2;
      }
    }
    let nextPick: PluginPickMode = null;
    if (def.id === 'pattern-circ' && inputId === 'axis') {
      nextValues.center = null;
      if (axis.isPlanarFace) {
        nextPick = { kind: 'point', inputId: 'center' };
      }
    }
    set({
      values: nextValues,
      pickMode: nextPick,
      hoverEdge: null,
      showOriginPicker: false,
      error: null,
    });
    schedulePluginPreview();
  },

  setDatumAxis: (inputId, datum) => {
    const state = get();
    const def = getActivePluginDef(state);
    const dir: PluginVec3 = datum === 'x' ? [1, 0, 0] : datum === 'y' ? [0, 1, 0] : [0, 0, 1];
    const axis: PluginAxisValue = { kind: 'datum', datum, label: datum.toUpperCase(), origin: [0, 0, 0], direction: dir };
    const nextValues: Record<string, unknown> = { ...state.values, [inputId]: axis };
    if (def?.id === 'pattern-rect') {
      if (inputId === 'axis1Dir') nextValues.axis1 = null;
      if (inputId === 'axis2Dir') nextValues.axis2 = null;
    }
    set({
      values: nextValues,
      pickMode: state.pickMode?.kind === 'axis' && state.pickMode.inputId === inputId ? null : state.pickMode,
      hoverEdge: null,
      error: null,
    });
    schedulePluginPreview();
  },

  clearAxis: (inputId) => {
    const state = get();
    const def = getActivePluginDef(state);
    const nextValues: Record<string, unknown> = { ...state.values, [inputId]: null };
    if (def?.id === 'pattern-circ' && inputId === 'axis') {
      nextValues.center = null;
    }
    set({
      values: nextValues,
      pickMode: inputId === 'axis2Dir' || inputId === 'axis3Dir' ? null : { kind: 'axis', inputId },
      hoverEdge: null,
      error: null,
    });
    schedulePluginPreview();
  },

  pickPoint: (uv, point) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def || state.pickMode?.kind !== 'point') return;
    const pointInputId = state.pickMode.inputId;
    const pointDef = def.inputs.find((i) => i.id === pointInputId && i.type === 'point');
    const nextValues: Record<string, unknown> = {
      ...state.values,
      [pointInputId]: { point, uv } satisfies PluginPointValue,
    };
    if (def.id === 'pattern-circ' && pointInputId === 'center') {
      const ax = state.values.axis as PluginAxisValue | null | undefined;
      if (ax?.isPlanarFace) {
        const solids = useKernelStore.getState().solids;
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        if (state.values.type === 'faces') {
          const fList = Array.isArray(state.values.faces) ? (state.values.faces as PluginFaceValue[]) : [];
          for (const f of fList) {
            const s = solids.find((sol) => sol.bodyId === f.bodyId);
            const face = s?.faces.find((sf) => sf.faceName === f.faceName);
            if (!face) continue;
            for (let i = 0; i + 2 < face.positions.length; i += 3) {
              const x = face.positions[i]!, y = face.positions[i + 1]!, z = face.positions[i + 2]!;
              if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
              if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
            }
          }
        } else {
          const bList = Array.isArray(state.values.bodies) ? (state.values.bodies as PluginBodyValue[]) : [];
          const ids = new Set(bList.map((b) => b.bodyId));
          for (const s of solids) {
            if (!ids.has(s.bodyId)) continue;
            for (const face of s.faces) {
              for (let i = 0; i + 2 < face.positions.length; i += 3) {
                const x = face.positions[i]!, y = face.positions[i + 1]!, z = face.positions[i + 2]!;
                if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
                if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
              }
            }
          }
        }
        if (Number.isFinite(minX)) {
          const bx = (minX + maxX) * 0.5;
          const by = (minY + maxY) * 0.5;
          const bz = (minZ + maxZ) * 0.5;
          const n = ax.direction;
          const dx = point[0] - bx, dy = point[1] - by, dz = point[2] - bz;
          const alongN = dx * n[0] + dy * n[1] + dz * n[2];
          const r = Math.hypot(dx - alongN * n[0], dy - alongN * n[1], dz - alongN * n[2]);
          nextValues.diameter = String(Math.round(r * 2 * 100) / 100);
        }
      }
    }
    if (pointDef && pointDef.type === 'point' && pointDef.footprint) {
      if ('diameter' in pointDef.footprint) {
        nextValues[pointDef.footprint.diameter] = '0';
        set({
          values: nextValues,
          pickMode: {
            kind: 'circle-footprint',
            pointInputId,
            planeInputId: pointDef.on,
            diameterInputId: pointDef.footprint.diameter,
            points: [point],
            tangentCurves: [],
          },
          hoverPoint: null,
          showOriginPicker: false,
          error: null,
        });
        useKernelStore.getState().clearPreview();
        return;
      }
      // Zero out x/y while entering footprint drag so it never flashes the default +40x+40
      // box in the opposite quadrant before the pointer moves.
      nextValues[pointDef.footprint.x] = '0';
      nextValues[pointDef.footprint.y] = '0';
      set({
        values: nextValues,
        pickMode: {
          kind: 'footprint',
          pointInputId,
          planeInputId: pointDef.on,
          xInputId: pointDef.footprint.x,
          yInputId: pointDef.footprint.y,
        },
        hoverPoint: null,
        showOriginPicker: false,
        error: null,
      });
      useKernelStore.getState().clearPreview();
      return;
    }
    const nextPick = nextRequiredPickMode(def, nextValues);
    const resolvedValues =
      nextPick === null ? maybeAutoOperation(def, nextValues, state.operationChosen) : nextValues;
    set({
      values: resolvedValues,
      pickMode: nextPick,
      hoverPoint: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  previewFootprint: (xMm, yMm) => {
    const state = get();
    if (state.pickMode?.kind !== 'footprint') return;
    const { xInputId, yInputId } = state.pickMode;
    set((s) => ({
      values: {
        ...s.values,
        [xInputId]: formatSnappedLength(xMm),
        [yInputId]: formatSnappedLength(yMm),
      },
      error: null,
    }));
  },

  confirmFootprint: (xMm, yMm) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def || state.pickMode?.kind !== 'footprint') return;
    const { xInputId, yInputId } = state.pickMode;
    const nextValues: Record<string, unknown> = { ...state.values };
    const xDef = def.inputs.find((i) => i.id === xInputId);
    const yDef = def.inputs.find((i) => i.id === yInputId);
    const fallbackX = xDef && 'default' in xDef ? String(xDef.default ?? '40') : '40';
    const fallbackY = yDef && 'default' in yDef ? String(yDef.default ?? '40') : '40';
    if (typeof xMm === 'number' && Number.isFinite(xMm) && Math.abs(xMm) > 1e-4) {
      nextValues[xInputId] = formatSnappedLength(xMm);
    } else if (!(Math.abs(parsePluginLengthMm(nextValues[xInputId]) ?? 0) > 1e-4)) {
      nextValues[xInputId] = fallbackX;
    }
    if (typeof yMm === 'number' && Number.isFinite(yMm) && Math.abs(yMm) > 1e-4) {
      nextValues[yInputId] = formatSnappedLength(yMm);
    } else if (!(Math.abs(parsePluginLengthMm(nextValues[yInputId]) ?? 0) > 1e-4)) {
      nextValues[yInputId] = fallbackY;
    }
    const nextPick = nextRequiredPickMode(def, nextValues);
    const resolvedValues =
      nextPick === null ? maybeAutoOperation(def, nextValues, state.operationChosen) : nextValues;
    set({
      values: resolvedValues,
      pickMode: nextPick,
      hoverPoint: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  previewCircleFootprint: (diameterMm, centerOverride) => {
    const state = get();
    if (state.pickMode?.kind !== 'circle-footprint') return;
    const { diameterInputId, pointInputId } = state.pickMode;
    set((s) => ({
      values: {
        ...s.values,
        ...(centerOverride ? { [pointInputId]: centerOverride satisfies PluginPointValue } : {}),
        [diameterInputId]: formatSnappedLength(Math.abs(diameterMm)),
      },
      error: null,
    }));
  },

  advanceCircleFootprint: (point) => {
    const state = get();
    if (state.pickMode?.kind !== 'circle-footprint') return;
    set({
      pickMode: {
        ...state.pickMode,
        points: [...state.pickMode.points, point],
      },
      error: null,
    });
  },

  pickTangentCurve: (curve, pointInputId, planeInputId) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def) return;
    if (state.pickMode?.kind === 'circle-footprint') {
      set({
        pickMode: {
          ...state.pickMode,
          tangentCurves: [...state.pickMode.tangentCurves, curve],
        },
        error: null,
      });
      return;
    }
    const pointDef = def.inputs.find((i) => i.id === pointInputId && i.type === 'point');
    if (!pointDef || pointDef.type !== 'point' || !pointDef.footprint || !('diameter' in pointDef.footprint)) {
      return;
    }
    set({
      values: { ...state.values, [pointDef.footprint.diameter]: '0' },
      pickMode: {
        kind: 'circle-footprint',
        pointInputId,
        planeInputId: planeInputId ?? pointDef.on,
        diameterInputId: pointDef.footprint.diameter,
        points: [],
        tangentCurves: [curve],
      },
      hoverPoint: null,
      showOriginPicker: false,
      error: null,
    });
    useKernelStore.getState().clearPreview();
  },

  confirmCircleFootprint: (diameterMm, centerOverride) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def || state.pickMode?.kind !== 'circle-footprint') return;
    const { diameterInputId, pointInputId } = state.pickMode;
    const nextValues: Record<string, unknown> = { ...state.values };
    if (centerOverride) {
      nextValues[pointInputId] = centerOverride satisfies PluginPointValue;
    }
    const dDef = def.inputs.find((i) => i.id === diameterInputId);
    const fallbackD = dDef && 'default' in dDef ? String(dDef.default ?? '40') : '40';
    if (typeof diameterMm === 'number' && Number.isFinite(diameterMm) && Math.abs(diameterMm) > 1e-4) {
      nextValues[diameterInputId] = formatSnappedLength(Math.abs(diameterMm));
    } else if (!(Math.abs(parsePluginLengthMm(nextValues[diameterInputId]) ?? 0) > 1e-4)) {
      nextValues[diameterInputId] = fallbackD;
    }
    const nextPick = nextRequiredPickMode(def, nextValues);
    const resolvedValues =
      nextPick === null ? maybeAutoOperation(def, nextValues, state.operationChosen) : nextValues;
    set({
      values: resolvedValues,
      pickMode: nextPick,
      hoverPoint: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  setCircleMode: (circleMode) => {
    const state = get();
    // If switching circle mode mid-draw, reset to picking the first point cleanly
    if (state.pickMode?.kind === 'circle-footprint') {
      const { pointInputId, planeInputId } = state.pickMode;
      set({
        circleMode,
        values: { ...state.values, [pointInputId]: null },
        pickMode: { kind: 'point', inputId: pointInputId, planeInputId },
        hoverPoint: null,
        error: null,
      });
      return;
    }
    set({ circleMode });
  },

  clearPoint: (inputId) => {
    const state = get();
    const def = getActivePluginDef(state);
    const inp = def?.inputs.find((i) => i.id === inputId && i.type === 'point');
    const planeInputId = inp && inp.type === 'point' ? inp.on : undefined;
    set((s) => ({
      values: { ...s.values, [inputId]: null },
      pickMode: { kind: 'point', inputId, planeInputId },
      hoverPoint: null,
      showOriginPicker: false,
      error: null,
    }));
    schedulePluginPreview();
  },

  startPickingFace: (inputId) => {
    set((s) => ({
      pickMode:
        s.pickMode?.kind === 'face' && s.pickMode.inputId === inputId
          ? null
          : { kind: 'face', inputId },
      hoverPlane: null,
      hoverPoint: null,
      showOriginPicker: false,
      error: null,
    }));
  },

  pickFace: (face) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def || state.pickMode?.kind !== 'face') return;
    const inputId = state.pickMode.inputId;
    const nextValues: Record<string, unknown> = { ...state.values, [inputId]: face };
    // For Scale Reference Face: preserve current visual scale by initializing `deltaDistance`.
    if (inputId === 'refFace' && 'deltaDistance' in nextValues) {
      const boxAnchor = pluginScaleBodiesBoxAndAnchor(nextValues, useKernelStore.getState().solids);
      if (boxAnchor) {
        const baseDist =
          (face.origin[0] - boxAnchor.anchor[0]) * face.normal[0] +
          (face.origin[1] - boxAnchor.anchor[1]) * face.normal[1] +
          (face.origin[2] - boxAnchor.anchor[2]) * face.normal[2];
        const curFactor =
          nextValues.mode === 'nonUniform'
            ? Math.abs(face.normal[0]) >= Math.abs(face.normal[1]) &&
              Math.abs(face.normal[0]) >= Math.abs(face.normal[2])
              ? Number(nextValues.sx ?? 1) || 1
              : Math.abs(face.normal[1]) >= Math.abs(face.normal[2])
                ? Number(nextValues.sy ?? 1) || 1
                : Number(nextValues.sz ?? 1) || 1
            : Number(nextValues.factor ?? 1) || 1;
        nextValues.deltaDistance = formatSnappedLength(baseDist * (curFactor - 1));
      }
    }
    const nextPick = nextRequiredPickMode(def, nextValues);
    set({
      values: nextValues,
      pickMode: nextPick,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  clearFace: (inputId) => {
    set((s) => ({
      values: { ...s.values, [inputId]: null },
      error: null,
    }));
    schedulePluginPreview();
  },

  startPickingFaces: (inputId, sameBody) => {
    set({
      pickMode: { kind: 'faces', inputId, sameBody },
      showOriginPicker: false,
      error: null,
    });
  },

  toggleFace: (inputId, face, sameBody) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def) return;
    if (def.id === 'combine' && inputId === 'clearanceFaces') {
      const toolList = Array.isArray(state.values.tools) ? (state.values.tools as PluginBodyValue[]) : [];
      if (!toolList.some((t) => t.bodyId === face.bodyId)) {
        set({ error: 'Pick clearance faces on the selected tool bodies.' });
        return;
      }
    }
    if (def.id === 'draft' && state.values.pullPlane && typeof state.values.pullPlane === 'object') {
      const pp = state.values.pullPlane as PluginPlaneValue;
      const pLen = Math.hypot(pp.normal[0], pp.normal[1], pp.normal[2]) || 1;
      const fLen = Math.hypot(face.normal[0], face.normal[1], face.normal[2]) || 1;
      const dot =
        (pp.normal[0] * face.normal[0] +
          pp.normal[1] * face.normal[1] +
          pp.normal[2] * face.normal[2]) /
        (pLen * fLen);
      if (Math.abs(dot) > 0.985) {
        set({ error: 'Cannot draft a face parallel to the pull plane — pick a side face.' });
        return;
      }
    }
    const prev = Array.isArray(state.values[inputId])
      ? (state.values[inputId] as PluginFaceValue[])
      : [];
    const sameFace = (a: PluginFaceValue, b: PluginFaceValue) =>
      a.bodyId === b.bodyId &&
      (a.pickToken && b.pickToken ? a.pickToken === b.pickToken : a.faceName === b.faceName);
    const exists = prev.some((f) => sameFace(f, face));
    let nextList: PluginFaceValue[];
    if (exists) {
      nextList = prev.filter((f) => !sameFace(f, face));
    } else if (sameBody && prev.length > 0 && prev[0]!.bodyId !== face.bodyId) {
      nextList = [face];
    } else {
      nextList = [...prev, face];
    }
    const nextValues = { ...state.values, [inputId]: nextList };
    const reqNext = nextRequiredPickMode(def, nextValues);
    // Keep multi-face picking active while other required inputs (e.g. Mirror Plane) are still empty
    // so users can select multiple faces in a row without getting kicked into Plane picking after face #1.
    const nextPick =
      nextList.length === 0
        ? { kind: 'faces' as const, inputId, sameBody }
        : reqNext === null
          ? null
          : state.pickMode?.kind === 'faces'
            ? { kind: 'faces' as const, inputId, sameBody }
            : reqNext;
    set({
      values: nextValues,
      pickMode: nextPick,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  clearFaces: (inputId) => {
    const state = get();
    const def = getActivePluginDef(state);
    const inp = def?.inputs.find((i) => i.id === inputId);
    set({
      values: { ...state.values, [inputId]: [] },
      pickMode: { kind: 'faces', inputId, sameBody: inp?.type === 'faces' ? inp.sameBody : undefined },
      error: null,
    });
    useKernelStore.getState().clearPreview();
  },

  startPickingEdges: (inputId) => {
    set({
      pickMode: { kind: 'edges', inputId },
      hoverEdge: null,
      showOriginPicker: false,
      error: null,
    });
  },

  toggleEdge: (inputId, edge) => {
    const state = get();
    const prev = Array.isArray(state.values[inputId])
      ? (state.values[inputId] as PluginEdgeValue[])
      : [];
    const exists = prev.some((e) => e.bodyId === edge.bodyId && e.edgeName === edge.edgeName);
    const nextList = exists
      ? prev.filter((e) => !(e.bodyId === edge.bodyId && e.edgeName === edge.edgeName))
      : [...prev, edge];
    set({
      values: { ...state.values, [inputId]: nextList },
      error: null,
    });
    schedulePluginPreview();
  },

  clearEdges: (inputId) => {
    set((s) => ({
      values: { ...s.values, [inputId]: [] },
      hoverEdge: null,
      error: null,
    }));
    schedulePluginPreview();
  },

  startPickingBody: (inputId) => {
    set({
      pickMode: { kind: 'body', inputId },
      hoverBodyId: null,
      showOriginPicker: false,
      error: null,
    });
  },

  pickBody: (inputId, body) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def) return;
    if (def.id === 'combine' && inputId === 'target') {
      const curTools = Array.isArray(state.values.tools) ? (state.values.tools as PluginBodyValue[]) : [];
      if (curTools.some((t) => t.bodyId === body.bodyId)) {
        set({ error: 'That body is already selected as a tool body.' });
        return;
      }
    }
    const nextValues = { ...state.values, [inputId]: body };
    const nextPick =
      def.id === 'combine' && inputId === 'target'
        ? { kind: 'bodies' as const, inputId: 'tools' }
        : nextRequiredPickMode(def, nextValues);
    set({
      values: nextValues,
      pickMode: nextPick,
      hoverBodyId: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  clearBody: (inputId) => {
    const state = get();
    set({
      values: { ...state.values, [inputId]: null },
      pickMode: { kind: 'body', inputId },
      hoverBodyId: null,
      error: null,
    });
    useKernelStore.getState().clearPreview();
  },

  startPickingBodies: (inputId) => {
    set({
      pickMode: { kind: 'bodies', inputId },
      hoverBodyId: null,
      showOriginPicker: false,
      error: null,
    });
  },

  toggleBody: (inputId, body) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def) return;
    if (def.id === 'combine' && inputId === 'tools') {
      const curTarget = state.values.target as PluginBodyValue | null | undefined;
      if (curTarget?.bodyId === body.bodyId) {
        set({ error: 'That body is already selected as the target body.' });
        return;
      }
    }
    const prev = Array.isArray(state.values[inputId])
      ? (state.values[inputId] as PluginBodyValue[])
      : [];
    const exists = prev.some((b) => b.bodyId === body.bodyId);
    const nextList = exists
      ? prev.filter((b) => b.bodyId !== body.bodyId)
      : [...prev, body];
    const nextValues: Record<string, unknown> = { ...state.values, [inputId]: nextList };
    if (def.id === 'combine' && inputId === 'tools' && exists) {
      const curFaces = Array.isArray(state.values.clearanceFaces)
        ? (state.values.clearanceFaces as PluginFaceValue[])
        : [];
      nextValues.clearanceFaces = curFaces.filter((f) => f.bodyId !== body.bodyId);
    }
    // Auto-advance to the next required step (e.g. Splitting Tool) when picking the sole body in the scene,
    // or stay in multi-body picking when multiple bodies exist so users can keep toggling bodies.
    const soleBody = useKernelStore.getState().solids.length <= 1;
    const nextPick =
      nextList.length === 0
        ? { kind: 'bodies' as const, inputId }
        : soleBody
          ? nextRequiredPickMode(def, nextValues)
          : { kind: 'bodies' as const, inputId };
    set({
      values: nextValues,
      pickMode: nextPick,
      hoverBodyId: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  setBodies: (inputId, bodyIds, additive = false) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def) return;
    const targetId =
      def.id === 'combine' && inputId === 'tools'
        ? ((state.values.target as PluginBodyValue | null | undefined)?.bodyId ?? null)
        : null;
    const prev = Array.isArray(state.values[inputId])
      ? (state.values[inputId] as PluginBodyValue[])
      : [];
    const seen = new Set<string>(additive ? prev.map((b) => b.bodyId) : []);
    const nextList: PluginBodyValue[] = additive ? [...prev] : [];
    for (const bid of bodyIds) {
      if (!bid || bid === targetId || seen.has(bid)) continue;
      seen.add(bid);
      nextList.push(bodyValueForSolidId(bid));
    }
    const nextValues: Record<string, unknown> = { ...state.values, [inputId]: nextList };
    set({
      values: nextValues,
      pickMode: { kind: 'bodies', inputId },
      hoverBodyId: null,
      error: null,
    });
    schedulePluginPreview();
  },

  clearBodies: (inputId) => {
    const state = get();
    set({
      values: { ...state.values, [inputId]: [] },
      pickMode: { kind: 'bodies', inputId },
      hoverBodyId: null,
      error: null,
    });
    useKernelStore.getState().clearPreview();
  },

  startPickingFeatures: (inputId) => {
    set({
      pickMode: { kind: 'features', inputId },
      hoverFeatureId: null,
      showOriginPicker: false,
      error: null,
    });
  },

  toggleFeature: (inputId, featureId) => {
    if (!featureId) return;
    const state = get();
    const def = getActivePluginDef(state);
    if (!def) return;
    const prev = Array.isArray(state.values[inputId])
      ? (state.values[inputId] as string[])
      : [];
    const exists = prev.includes(featureId);
    const nextList = exists ? prev.filter((id) => id !== featureId) : [...prev, featureId];
    const nextValues = { ...state.values, [inputId]: nextList };
    const nextPick =
      nextList.length === 0
        ? { kind: 'features' as const, inputId }
        : state.pickMode?.kind === 'features' && !nextRequiredPickMode(def, nextValues)
          ? null
          : state.pickMode;
    set({
      values: nextValues,
      pickMode: nextPick,
      hoverFeatureId: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  clearFeatures: (inputId) => {
    const state = get();
    set({
      values: { ...state.values, [inputId]: [] },
      pickMode: { kind: 'features', inputId },
      hoverFeatureId: null,
      error: null,
    });
    useKernelStore.getState().clearPreview();
  },

  pickSketchCurvePlane: (sketchId, lineId, plane, placement, additive) => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def || state.pickMode?.kind !== 'plane') return;
    const inputId = state.pickMode.inputId;
    const current = state.values[inputId] as PluginPlaneValue | null | undefined;
    let lineIds: string[] = [lineId];
    if (additive && current?.kind === 'sketchCurve' && current.sketchId === sketchId && Array.isArray(current.lineIds)) {
      const exists = current.lineIds.includes(lineId);
      lineIds = exists ? current.lineIds.filter((id) => id !== lineId) : [...current.lineIds, lineId];
    }
    const nextPlane: PluginPlaneValue | null =
      lineIds.length === 0
        ? null
        : {
            kind: 'sketchCurve',
            sketchId,
            lineIds,
            sketchPlane: plane,
            sketchPlacement: placement ?? null,
            origin: placement?.origin ?? [0, 0, 0],
            x: placement?.x ?? [1, 0, 0],
            y: placement?.y ?? [0, 1, 0],
            normal: placement?.normal ?? [0, 0, 1],
          };
    const nextValues = { ...state.values, [inputId]: nextPlane };
    const nextPick = nextRequiredPickMode(def, nextValues);
    set({
      values: nextValues,
      pickMode: nextPick,
      hoverPlane: null,
      showOriginPicker: shouldAutoShowOrigin(def, nextPick),
      error: null,
    });
    schedulePluginPreview();
  },

  startHelperLine: (planeInputId) => {
    const state = get();
    if (!state.active) return;
    if (state.pickMode?.kind === 'helper-line') {
      // Toggle off back to previous pick mode
      set({
        pickMode: state.pickMode.returnPickMode,
        hoverPoint: null,
        error: null,
      });
      return;
    }
    const def = getActivePluginDef(state);
    const plane = def ? activePluginPlane(def, state.values, planeInputId) : null;
    if (!plane) return;
    // Remember what pick mode to return to (if already in size mode, stay in point pick or size)
    const fallbackPointInput = def?.inputs.find((i) => i.type === 'point');
    const returnPickMode: PluginPickMode =
      state.pickMode ??
      (fallbackPointInput && fallbackPointInput.type === 'point' && !state.values[fallbackPointInput.id]
        ? { kind: 'point', inputId: fallbackPointInput.id, planeInputId: fallbackPointInput.on }
        : null);
    set({
      pickMode: {
        kind: 'helper-line',
        returnPickMode,
        planeInputId,
        startPoint: null,
      },
      hoverPlane: null,
      hoverPoint: null,
      showOriginPicker: false,
      error: null,
    });
  },

  placeHelperLinePoint: (point) => {
    const state = get();
    if (state.pickMode?.kind !== 'helper-line') return;
    if (!state.pickMode.startPoint) {
      set({
        pickMode: { ...state.pickMode, startPoint: point },
        error: null,
      });
      return;
    }
    const a = state.pickMode.startPoint;
    const dist = Math.hypot(point[0] - a[0], point[1] - a[1], point[2] - a[2]);
    if (dist < 1e-4) return;
    const nextLines = [...state.helperLines, { a, b: point }];
    setPrimitiveHelperLines(nextLines);
    set({
      helperLines: nextLines,
      pickMode: state.pickMode.returnPickMode,
      hoverPoint: null,
      error: null,
    });
  },

  cancelHelperLine: () => {
    const state = get();
    if (state.pickMode?.kind !== 'helper-line') return false;
    set({
      pickMode: state.pickMode.returnPickMode,
      hoverPoint: null,
      error: null,
    });
    return true;
  },

  clearHelperLines: () => {
    clearPrimitiveHelperLines();
    set({ helperLines: [] });
  },

  commit: () => {
    const state = get();
    const def = getActivePluginDef(state);
    if (!def) return false;

    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);

    for (const inp of def.inputs) {
      if (!isPluginInputVisible(inp, state.values)) continue;
      const raw = state.values[inp.id];
      if ((inp.type === 'face' || inp.type === 'body' || inp.type === 'point' || inp.type === 'path' || inp.type === 'axis' || inp.type === 'alignPick') && !inp.optional && !raw) {
        if (inp.type === 'alignPick') {
          set({
            error: inp.id === 'from' ? 'Select a From face, edge, or corner first.' : 'Select a To target.',
          });
        } else {
          set({ error: `Pick ${inp.label} first.` });
        }
        return false;
      }
      if (inp.type === 'profile' && !inp.optional) {
        if (def.id === 'loft' && (!Array.isArray(raw) || raw.length < 2)) {
          set({ error: 'Loft needs at least two profiles.' });
          return false;
        }
        const missing = inp.multiple ? !Array.isArray(raw) || raw.length === 0 : !raw;
        if (missing) {
          set({ error: `Pick ${inp.label} first.` });
          return false;
        }
      }
      if (inp.type === 'plane' && !inp.optional && !planeInputHasValue(raw)) {
        set({ error: `Pick ${inp.label} first.` });
        return false;
      }
      if (inp.type === 'faces' && !inp.optional && (!Array.isArray(raw) || raw.length === 0)) {
        set({ error: `Pick at least one face for ${inp.label}.` });
        return false;
      }
      if (inp.type === 'edges' && !inp.optional && (!Array.isArray(raw) || raw.length === 0)) {
        set({ error: `Pick at least one edge for ${inp.label}.` });
        return false;
      }
      if (inp.type === 'bodies' && !inp.optional && (!Array.isArray(raw) || raw.length === 0)) {
        set({ error: `Pick at least one body for ${inp.label}.` });
        return false;
      }
      if (inp.type === 'features' && !inp.optional && (!Array.isArray(raw) || raw.length === 0)) {
        set({ error: `Pick at least one feature for ${inp.label}.` });
        return false;
      }
      if (inp.type === 'length') {
        try {
          const mm = userLengthMm(String(raw ?? inp.default ?? '20') as ExpressionInput, ctx);
          if (!Number.isFinite(mm)) throw new Error('invalid');
          if (inp.min !== undefined && mm < inp.min) {
            set({ error: `${inp.label} must be at least ${inp.min} mm.` });
            return false;
          }
        } catch {
          set({ error: `Invalid expression for "${inp.label}".` });
          return false;
        }
      }
    }

    if (def.id === 'draft' && state.values.draftType === 'partingLine') {
      const hasParting = Boolean(state.values.partingTool);
      const hasEdges = Array.isArray(state.values.fixedEdges) && state.values.fixedEdges.length > 0;
      if (!hasParting && !hasEdges) {
        set({ error: 'Select a Parting Tool or Fixed Edges.' });
        return false;
      }
    }

    // Sketch plugins (`kind: 'sketch'`) emit native editable 2D curves directly into the active (or newly created) sketch.
    if (def.kind === 'sketch') {
      const curves = evaluateSketchPlugin(def, state.values, doc);
      if (!curves) {
        set({ error: `Plugin "${def.name}" produced no sketch curves.` });
        return false;
      }
      const skState = useSketchStore.getState();
      let targetSketchId = skState.sketchId;
      let targetPlane: 'xy' | 'xz' | 'yz' = skState.plane ?? 'xy';
      if (!targetSketchId) {
        const pickedPlane = activePluginPlane(def, state.values);
        const newSketchId = mintId('feat_');
        targetPlane =
          pickedPlane && pickedPlane.kind === 'datum' && pickedPlane.datum
            ? pickedPlane.datum
            : 'xy';
        const placement =
          pickedPlane && pickedPlane.kind !== 'datum'
            ? {
                origin: pickedPlane.origin,
                x: pickedPlane.x,
                y: pickedPlane.y,
                normal: pickedPlane.normal,
              }
            : undefined;
        useDocumentStore.getState().dispatch({
          type: 'sketch.create',
          version: 1,
          params: {
            id: newSketchId,
            plane: targetPlane,
            ...(placement ? { placement } : {}),
            ...(pickedPlane?.kind === 'face' && pickedPlane.body && pickedPlane.faceName
              ? { host: { body: pickedPlane.body, face: pickedPlane.faceName } }
              : {}),
          },
          meta: { source: 'ui', label: def.name },
        });
        targetSketchId = newSketchId;
        useSketchStore.getState().openSketch(newSketchId, true);
      }

      const batchLines = curves.lines.map((ln) => {
        const dx = ln.end[0] - ln.start[0];
        const dy = ln.end[1] - ln.start[1];
        const len = Math.hypot(dx, dy);
        const angDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
        return {
          start: ln.start,
          length: `${Math.round(len * 1e6) / 1e6} mm`,
          angle: `${Math.round(angDeg * 1e6) / 1e6} deg`,
          ...(ln.construction ? { construction: true } : {}),
        };
      });
      const batchCircles = curves.circles.map((c) => ({
        center: c.center,
        radius: `${Math.round(c.radius * 1e6) / 1e6} mm`,
        ...(c.construction ? { construction: true } : {}),
      }));
      const batchArcs = curves.arcs.map((a) => ({
        start: a.start,
        mid: a.mid,
        end: a.end,
        ...(a.construction ? { construction: true } : {}),
      }));
      const batchSplines = curves.splines.map((s) => ({
        points: s.points,
        ...(s.closed ? { closed: true } : {}),
        ...(s.construction ? { construction: true } : {}),
      }));

      useDocumentStore.getState().dispatch({
        type: 'sketch.addCurvesBatch',
        version: 1,
        params: {
          sketch: targetSketchId,
          plane: targetPlane,
          ...(batchLines.length > 0 ? { lines: batchLines } : {}),
          ...(batchCircles.length > 0 ? { circles: batchCircles } : {}),
          ...(batchArcs.length > 0 ? { arcs: batchArcs } : {}),
          ...(batchSplines.length > 0 ? { splines: batchSplines } : {}),
        },
        meta: { source: 'ui', label: def.name },
      });

      clearPrimitiveHelperLines();
      set({
        active: false,
        pluginId: null,
        editingId: null,
        editingLegacyType: null,
        values: {},
        pickMode: null,
        hoverPlane: null,
        hoverPoint: null,
        hoverPath: null,
        hoverBodyId: null,
        hoverFeatureId: null,
        hoverEdge: null,
        hoverAlignPick: null,
        hoveredTangentCurve: null,
        helperLines: [],
        showOriginPicker: false,
        operationChosen: false,
        activeGizmoInputId: null,
        activeLoftSectionIndex: null,
        error: null,
      });
      deactivateTool('plugin');
      useKernelStore.getState().clearPreview();
      return true;
    }

    const { stored, faceRefs, facesRefs, edgesRefs } = serializePluginValues(def, state.values);
    const editingId = state.editingId;

    if (previewTimer) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }

    useKernelStore.getState().holdPreview();
    holdPrimitivePreview('plugin');

    if (editingId) {
      resumeFeatureTip();
      if (state.editingLegacyType === 'solid.sphere') {
        const planeVal = state.values.plane as PluginPlaneValue | null;
        const centerVal = state.values.center as PluginPointValue | null;
        const refs: Record<string, TopoRef> = {};
        if (faceRefs.plane) refs.face = faceRefs.plane;
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              diameter: toLengthExpression(String(state.values.diameter ?? '40')),
              center: centerVal?.point ?? [0, 0, 0],
              ...(centerVal?.uv ? { centerUv: centerVal.uv } : {}),
              ...(planeVal ? { plane: stored.plane } : {}),
              operation: String(state.values.operation ?? 'new_body'),
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.cylinder') {
        const planeVal = state.values.plane as PluginPlaneValue | null;
        const centerVal = state.values.center as PluginPointValue | null;
        const refs: Record<string, TopoRef> = {};
        if (faceRefs.plane) refs.face = faceRefs.plane;
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              diameter: toLengthExpression(String(state.values.diameter ?? '40')),
              height: toLengthExpression(String(state.values.height ?? '40')),
              center: centerVal?.point ?? [0, 0, 0],
              ...(centerVal?.uv ? { centerUv: centerVal.uv } : {}),
              ...(planeVal ? { plane: stored.plane } : {}),
              operation: String(state.values.operation ?? 'new_body'),
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.torus') {
        const planeVal = state.values.plane as PluginPlaneValue | null;
        const centerVal = state.values.center as PluginPointValue | null;
        const refs: Record<string, TopoRef> = {};
        if (faceRefs.plane) refs.face = faceRefs.plane;
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              diameter: toLengthExpression(String(state.values.diameter ?? '40')),
              thickness: toLengthExpression(String(state.values.thickness ?? '10')),
              center: centerVal?.point ?? [0, 0, 0],
              ...(centerVal?.uv ? { centerUv: centerVal.uv } : {}),
              ...(planeVal ? { plane: stored.plane } : {}),
              operation: String(state.values.operation ?? 'new_body'),
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.coil') {
        const planeVal = state.values.plane as PluginPlaneValue | null;
        const centerVal = state.values.center as PluginPointValue | null;
        const refs: Record<string, TopoRef> = {};
        if (faceRefs.plane) refs.face = faceRefs.plane;
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              diameter: toLengthExpression(String(state.values.diameter ?? '40')),
              height: toLengthExpression(String(state.values.height ?? '40')),
              revolutions: Math.max(0.25, Math.min(100, Number(state.values.revolutions ?? 3) || 3)),
              sectionSize: toLengthExpression(String(state.values.sectionSize ?? '5')),
              section: String(state.values.section ?? 'circular'),
              angle: Math.max(-60, Math.min(60, Number.parseFloat(String(state.values.angle ?? '0')) || 0)),
              center: centerVal?.point ?? [0, 0, 0],
              ...(centerVal?.uv ? { centerUv: centerVal.uv } : {}),
              ...(planeVal ? { plane: stored.plane } : {}),
              operation: String(state.values.operation ?? 'new_body'),
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.pipe') {
        const pathVal = state.values.path as PluginPathValue | null;
        const refs: Record<string, TopoRef | { kind: 'feature'; id: string }> = {};
        if (pathVal?.edgeRef) refs.edge = pathVal.edgeRef;
        else if (pathVal?.sketchId) refs.sketch = { kind: 'feature', id: pathVal.sketchId };
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              path: pathVal,
              sectionSize: toLengthExpression(String(state.values.sectionSize ?? '10')),
              distance: Math.max(0.01, Math.min(1, Number(state.values.distance ?? 1) || 1)),
              flip: Boolean(state.values.flip),
              section: String(state.values.section ?? 'circular'),
              hollow: Boolean(state.values.hollow),
              wallThickness: toLengthExpression(String(state.values.wallThickness ?? '2')),
              operation: String(state.values.operation ?? 'new_body'),
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.shell') {
        const isBodyMode = state.values.mode === 'body';
        const bodyVal = state.values.body as PluginBodyValue | null | undefined;
        const facesVal = Array.isArray(state.values.faces)
          ? (state.values.faces as PluginFaceValue[])
          : [];
        const bodyId = isBodyMode ? (bodyVal?.bodyId ?? '') : (facesVal[0]?.bodyId ?? '');
        const openings = isBodyMode
          ? []
          : facesVal.map((f) => f.faceRef).filter((r): r is TopoRef => Boolean(r));
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              thickness: toLengthExpression(String(state.values.thickness ?? '2')),
              ...(bodyId ? { body: bodyId } : {}),
            },
            refs: { openings },
          },
        });
      } else if (state.editingLegacyType === 'solid.splitBody') {
        const targetIds = Array.isArray(state.values.bodies)
          ? (state.values.bodies as PluginBodyValue[]).map((b) => b.bodyId).filter(Boolean)
          : [];
        const pVal = Array.isArray(state.values.plane)
          ? ((state.values.plane[0] as PluginPlaneValue | undefined) ?? null)
          : (state.values.plane as PluginPlaneValue | null | undefined);
        let legacyTool: SplitBodyToolRef | null = null;
        if (pVal?.kind === 'datum') {
          legacyTool = { kind: 'datum', id: datumIdForPlane(pVal.datum ?? 'xy') };
        } else if (pVal?.kind === 'construction' && pVal.constructionId) {
          legacyTool = {
            kind: 'constructionPlane',
            id: pVal.constructionId,
            origin: pVal.origin,
            normal: pVal.normal,
          };
        } else if (pVal?.kind === 'face' && pVal.body) {
          legacyTool = {
            kind: 'face',
            body: pVal.body,
            faceName: pVal.faceName ?? '',
            origin: pVal.origin,
            normal: pVal.normal,
            ...(pVal.faceRef ? { faceRef: pVal.faceRef } : {}),
          };
        } else if (pVal?.kind === 'sketchCurve' && pVal.sketchId && pVal.lineIds?.length) {
          legacyTool = {
            kind: 'sketchCurve',
            sketchId: pVal.sketchId,
            lineIds: pVal.lineIds,
            plane: pVal.sketchPlane ?? 'xy',
            ...(pVal.sketchPlacement ? { placement: pVal.sketchPlacement } : {}),
          };
        }
        if (legacyTool && targetIds.length > 0) {
          useDocumentStore.getState().dispatch({
            type: 'feature.update',
            version: 1,
            params: {
              id: editingId,
              params: {
                targetBodies: targetIds,
                tool: legacyTool,
                extendTool: state.values.extendTool !== false,
              },
              refs: {
                targetBodies: targetIds.map((id) => ({ kind: 'body' as const, id })),
                tool: splitToolRefs(legacyTool),
              },
            },
          });
        }
      } else if (state.editingLegacyType === 'solid.scale') {
        const rawBodies = Array.isArray(state.values.bodies)
          ? (state.values.bodies as PluginBodyValue[]).map((b) => b.bodyId).filter(Boolean)
          : [];
        const anchor =
          state.values.anchor === 'origin'
            ? 'origin'
            : state.values.anchor === 'point'
              ? 'point'
              : 'center';
        const ptVal = state.values.point as PluginPointValue | null | undefined;
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              bodies: rawBodies,
              mode: state.values.mode === 'nonUniform' ? 'nonUniform' : 'uniform',
              factor: toExpression(String(state.values.factor ?? '1'), 'scalar'),
              sx: toExpression(String(state.values.sx ?? '1'), 'scalar'),
              sy: toExpression(String(state.values.sy ?? '1'), 'scalar'),
              sz: toExpression(String(state.values.sz ?? '1'), 'scalar'),
              anchor,
              ...(anchor === 'point' && ptVal?.point ? { point: ptVal.point } : {}),
            },
          },
        });
      } else if (state.editingLegacyType === 'solid.draft') {
        const pullPlaneVal = state.values.pullPlane as PluginPlaneValue | null | undefined;
        const partingVal = state.values.partingTool as PluginPlaneValue | null | undefined;
        const faceList = Array.isArray(state.values.faces) ? (state.values.faces as PluginFaceValue[]) : [];
        const edgeList = Array.isArray(state.values.fixedEdges) ? (state.values.fixedEdges as PluginEdgeValue[]) : [];
        const toDraftPlane = (p: PluginPlaneValue | null | undefined): DraftPlaneSource | undefined => {
          if (!p) return undefined;
          if (p.kind === 'datum') return { kind: 'datum', id: datumIdForPlane(p.datum ?? 'xy') };
          if (p.kind === 'construction' && p.constructionId) return { kind: 'datum', id: p.constructionId };
          if (p.kind === 'face' && p.body) return { kind: 'face', body: p.body, name: p.faceName ?? '' };
          return { kind: 'plane', origin: p.origin, normal: p.normal };
        };
        const draftType = state.values.draftType === 'partingLine' ? 'partingLine' : 'fixedPlane';
        const direction =
          state.values.direction === 'twoSides'
            ? 'twoSides'
            : state.values.direction === 'symmetric'
              ? 'symmetric'
              : 'oneSide';
        const angleExpr = (raw: unknown) => {
          const t = String(raw ?? '5').trim();
          return toExpression(/[a-z]/i.test(t) ? t : `${t || '0'} deg`, 'angle');
        };
        const refs: Record<string, TopoRef | TopoRef[]> = {
          faces: faceList.map((f) => f.faceRef).filter((r): r is TopoRef => Boolean(r)),
        };
        if (pullPlaneVal?.faceRef) refs.pullFace = pullPlaneVal.faceRef;
        if (partingVal?.faceRef) refs.partingFace = partingVal.faceRef;
        if (draftType === 'partingLine' && edgeList.length > 0) {
          refs.fixedEdges = edgeList.map((e) => e.ref).filter((r): r is TopoRef => Boolean(r));
        }
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              draftType,
              body: faceList[0]?.bodyId ?? '',
              pullPlane: toDraftPlane(pullPlaneVal),
              ...(partingVal ? { partingTool: toDraftPlane(partingVal) } : {}),
              flipPullDirection: Boolean(state.values.flipPullDirection),
              angleMode: state.values.angleMode === 'absolute' ? 'absolute' : 'relative',
              direction,
              angle: angleExpr(state.values.angle),
              ...(direction === 'twoSides' ? { angle2: angleExpr(state.values.angle2 ?? state.values.angle) } : {}),
              tangentChain: state.values.tangentChain !== false,
              partingLineType: state.values.partingLineType === 'fixed' ? 'fixed' : 'move',
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.combine') {
        const targetVal = state.values.target as PluginBodyValue | null | undefined;
        const toolList = Array.isArray(state.values.tools) ? (state.values.tools as PluginBodyValue[]) : [];
        const op =
          state.values.operation === 'cut' || state.values.operation === 'intersect'
            ? state.values.operation
            : 'join';
        const clearanceEnabled = op === 'cut' && Boolean(state.values.clearanceEnabled);
        const clearanceScope = clearanceEnabled && state.values.clearanceScope === 'faces' ? 'faces' : 'all';
        const faceList = Array.isArray(state.values.clearanceFaces)
          ? (state.values.clearanceFaces as PluginFaceValue[])
          : [];
        const refs: Record<string, TopoRef | TopoRef[]> = {};
        if (clearanceEnabled && clearanceScope === 'faces' && faceList.length > 0) {
          refs.clearanceFaces = faceList.map((f) => f.faceRef).filter((r): r is TopoRef => Boolean(r));
        }
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              operation: op,
              targetBodies: targetVal?.bodyId ? [targetVal.bodyId] : [],
              toolBodies: toolList.map((b) => b.bodyId).filter(Boolean),
              keepTools: Boolean(state.values.keepTools),
              ...(clearanceEnabled
                ? {
                    clearance: toLengthExpression(String(state.values.clearance ?? '0.2')),
                    clearanceScope,
                  }
                : {}),
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.patternRect') {
        const rawBodies = Array.isArray(state.values.bodies)
          ? (state.values.bodies as PluginBodyValue[]).map((b) => b.bodyId).filter(Boolean)
          : [];
        const faceList = Array.isArray(state.values.faces)
          ? (state.values.faces as PluginFaceValue[])
          : [];
        const mode = String(state.values.mode ?? 'distance');
        const spacingType = mode === 'points' ? 'extent' : mode === 'first' ? 'spacing' : state.values.stepType === 'spacing' ? 'spacing' : 'extent';
        const refs: Record<string, TopoRef | TopoRef[]> = {};
        if (state.values.type === 'faces' && faceList.length > 0) {
          refs.faces = faceList.map((f) => f.faceRef).filter((r): r is TopoRef => Boolean(r));
        }
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              type: state.values.type === 'faces' ? 'faces' : 'bodies',
              bodies: rawBodies,
              faces: faceList.map((f) => ({ body: f.bodyId, faceName: f.faceName, at: f.origin })),
              count1: String(Math.max(1, Math.round(Number(state.values.count1) || 1))),
              distance1: `${String(state.values.distance1 ?? '30').replace(/\s*mm$/i, '')} mm`,
              spacingType1: spacingType,
              directionType1: 'oneSide',
              count2: String(Math.max(1, Math.round(Number(state.values.count2) || 1))),
              distance2: `${String(state.values.distance2 ?? '0').replace(/\s*mm$/i, '')} mm`,
              spacingType2: spacingType,
              directionType2: 'oneSide',
              operation: state.values.operation === 'join' ? 'join' : 'newBody',
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.patternCirc') {
        const rawBodies = Array.isArray(state.values.bodies)
          ? (state.values.bodies as PluginBodyValue[]).map((b) => b.bodyId).filter(Boolean)
          : [];
        const faceList = Array.isArray(state.values.faces)
          ? (state.values.faces as PluginFaceValue[])
          : [];
        const ax = state.values.axis as PluginAxisValue | null | undefined;
        const ctr = state.values.center as PluginPointValue | null | undefined;
        const axOrigin = ax?.isPlanarFace && ctr?.point ? ctr.point : (ax?.origin ?? [0, 0, 0]);
        const axDir = ax?.direction ?? [0, 0, 1];
        const axisParam =
          ax?.kind === 'datum' && ax.datum
            ? { kind: 'datum', axis: ax.datum }
            : {
                kind: 'edge',
                body: ax?.body ?? '',
                edgeName: ax?.edgeName ?? '',
                start: axOrigin,
                end: [axOrigin[0] + axDir[0], axOrigin[1] + axDir[1], axOrigin[2] + axDir[2]],
              };
        const refs: Record<string, TopoRef | TopoRef[]> = {};
        if (state.values.type === 'faces' && faceList.length > 0) {
          refs.faces = faceList.map((f) => f.faceRef).filter((r): r is TopoRef => Boolean(r));
        }
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              type: state.values.type === 'faces' ? 'faces' : 'bodies',
              bodies: rawBodies,
              faces: faceList.map((f) => ({ body: f.bodyId, faceName: f.faceName, at: f.origin })),
              axis: axisParam,
              count: String(Math.max(2, Math.round(Number(state.values.count) || 4))),
              patternType: state.values.patternType === 'partial' ? 'partial' : state.values.patternType === 'symmetric' ? 'symmetric' : 'full',
              angle: `${String(state.values.angle ?? '180').replace(/\s*(deg|°)$/i, '')} deg`,
              flip: Boolean(state.values.flip),
              operation: state.values.operation === 'join' ? 'join' : 'newBody',
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.patternPath') {
        const rawBodies = Array.isArray(state.values.bodies)
          ? (state.values.bodies as PluginBodyValue[]).map((b) => b.bodyId).filter(Boolean)
          : [];
        const faceList = Array.isArray(state.values.faces)
          ? (state.values.faces as PluginFaceValue[])
          : [];
        const pathVal = state.values.path as PluginPathValue | null | undefined;
        const storedPath = pathVal
          ? {
              kind: pathVal.kind,
              ...(pathVal.sketchId ? { sketchId: pathVal.sketchId } : {}),
              ...(pathVal.itemIds ? { itemIds: pathVal.itemIds } : {}),
              ...(pathVal.bodyId ? { bodyId: pathVal.bodyId } : {}),
              ...(pathVal.edgeName ? { edgeName: pathVal.edgeName } : {}),
              ...(pathVal.edgeNames ? { edgeNames: pathVal.edgeNames } : {}),
              points: pathVal.points,
              ...(pathVal.closed ? { closed: true } : {}),
            }
          : null;
        const refs: Record<string, TopoRef | TopoRef[]> = {};
        if (state.values.type === 'faces' && faceList.length > 0) {
          refs.faces = faceList.map((f) => f.faceRef).filter((r): r is TopoRef => Boolean(r));
        }
        const rawStart = Number(state.values.startPoint ?? 0);
        const startPoint = Number.isFinite(rawStart) ? Math.max(0, Math.min(1, rawStart)) : 0;
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              type: state.values.type === 'faces' ? 'faces' : 'bodies',
              bodies: rawBodies,
              faces: faceList.map((f) => ({ body: f.bodyId, faceName: f.faceName, at: f.origin })),
              path: storedPath,
              count: String(Math.max(2, Math.round(Number(state.values.count) || 4))),
              distance: `${String(state.values.distance ?? '0').replace(/\s*mm$/i, '')} mm`,
              spacingType: state.values.spacingType === 'spacing' ? 'spacing' : 'extent',
              directionType: state.values.directionType === 'symmetric' ? 'symmetric' : 'oneSide',
              orientation:
                state.values.orientation === 'pathDirection'
                  ? 'pathDirection'
                  : state.values.orientation === 'keepOrientation'
                    ? 'keepOrientation'
                    : 'identical',
              startPoint,
              flip: Boolean(state.values.flip),
              operation: state.values.operation === 'join' ? 'join' : 'newBody',
            },
            refs,
          },
        });
      } else if (state.editingLegacyType === 'solid.sweep') {
        const profile = state.values.profile as PluginProfileValue | null | undefined;
        const path = state.values.path as PluginPathValue | null | undefined;
        const rawDist = Number(state.values.distance ?? 1);
        const distance = Number.isFinite(rawDist) ? Math.max(0.01, Math.min(1, rawDist)) : 1;
        const rawTwist = Number.parseFloat(String(state.values.twist ?? '0').replace(/°$/, ''));
        const twist = Number.isFinite(rawTwist) ? rawTwist : 0;
        const rawTaper = Number.parseFloat(String(state.values.taperAngle ?? '0').replace(/°$/, ''));
        const taperAngle = Number.isFinite(rawTaper) ? Math.max(-60, Math.min(60, rawTaper)) : 0;
        const bodyId = profile?.bodyId ?? path?.bodyId ?? null;
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              profile,
              path,
              distance,
              twist,
              taperAngle,
              operation: String(state.values.operation ?? 'new_body'),
              ...(bodyId ? { body: bodyId } : {}),
            },
          },
          meta: { source: 'ui', label: 'Edit Sweep' },
        });
      } else if (state.editingLegacyType === 'solid.revolve') {
        const docNow = useDocumentStore.getState().document;
        const profList = Array.isArray(state.values.profiles)
          ? (state.values.profiles as PluginProfileValue[])
          : [];
        const loops = documentLoops(docNow, true);
        const sketchProfiles = profList
          .filter((p) => p.kind === 'sketch' && p.loopKey)
          .map((p) => loops.find((l) => l.key === p.loopKey))
          .filter((l): l is NonNullable<typeof l> => Boolean(l))
          .map((l) => ({
            sketch: l.sketchId,
            sketches: l.sketchIds,
            lines: l.lineIds,
            plane: l.plane,
            ...(l.placement ? { placement: l.placement } : {}),
            at: interiorPoint(l),
          }));
        const faceProf = sketchProfiles.length === 0 ? profList.find((p) => p.kind === 'face') : undefined;
        const ax = state.values.axis as PluginAxisValue | null | undefined;
        const axDir = ax?.direction ?? [0, 0, 1];
        const axOrigin = ax?.origin ?? [0, 0, 0];
        const axisParam: RevolveAxisRef | undefined = !ax
          ? undefined
          : ax.kind === 'datum' && ax.datum
            ? { kind: 'datum', id: ax.datum === 'x' ? 'dat_axis_x' : ax.datum === 'y' ? 'dat_axis_y' : 'dat_axis_z' }
            : ax.kind === 'sketchLine' && ax.sketchId && ax.lineId
              ? {
                  kind: 'sketchLine',
                  sketchId: ax.sketchId,
                  lineId: ax.lineId,
                  start: axOrigin,
                  end: [axOrigin[0] + axDir[0], axOrigin[1] + axDir[1], axOrigin[2] + axDir[2]],
                }
              : ax.kind === 'face' && ax.body && ax.faceName
                ? {
                    kind: 'cylinderFace',
                    body: ax.body,
                    faceName: ax.faceName,
                    origin: axOrigin,
                    dir: axDir,
                  }
                : {
                    kind: 'edge',
                    body: ax.body ?? '',
                    edgeName: ax.edgeName ?? '',
                    start: axOrigin,
                    end: [axOrigin[0] + axDir[0], axOrigin[1] + axDir[1], axOrigin[2] + axDir[2]],
                  };
        const span = state.values.span === 'two' ? 'two' : 'one';
        const op =
          state.values.operation === 'join' ||
          state.values.operation === 'cut' ||
          state.values.operation === 'intersect'
            ? state.values.operation
            : 'new';
        const nextRefs: FeatureNode['refs'] = {};
        if (faceProf?.faceRef) nextRefs.face = faceProf.faceRef;
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              ...(sketchProfiles.length > 0 ? { profiles: sketchProfiles } : {}),
              ...(faceProf
                ? {
                    face: {
                      body: faceProf.bodyId,
                      face: faceProf.faceName,
                      origin: faceProf.frame?.origin ?? [0, 0, 0],
                      normal: faceProf.frame?.normal ?? [0, 0, 1],
                    },
                  }
                : { face: undefined }),
              axis: axisParam,
              angle: toExpression(`${String(state.values.angle ?? '360').replace(/\s*(deg|°)$/i, '')} deg`, 'angle'),
              angle2: toExpression(
                span === 'two' ? `${String(state.values.angle2 ?? '0').replace(/\s*(deg|°)$/i, '')} deg` : '0 deg',
                'angle',
              ),
              span,
              operation: op,
            },
            refs: nextRefs,
          },
          meta: { source: 'ui', label: 'Edit Revolve' },
        });
      } else if (state.editingLegacyType === 'solid.loft') {
        const docNow = useDocumentStore.getState().document;
        const loops = documentLoops(docNow, true);
        const secList = Array.isArray(state.values.sections)
          ? (state.values.sections as PluginProfileValue[])
          : [];
        const sections: LoftSectionInput[] = [];
        for (const p of secList) {
          const twistStr = p.twist && p.twist.trim() && p.twist.trim() !== '0' ? `${p.twist.trim().replace(/\s*(deg|°)$/i, '')} deg` : undefined;
          if (p.kind === 'face' && p.bodyId && p.faceName) {
            sections.push({
              kind: 'face',
              body: p.bodyId,
              face: p.faceName,
              origin: p.frame?.origin ?? [0, 0, 0],
              normal: p.frame?.normal ?? [0, 0, 1],
              ...(p.faceRef ? { faceRef: p.faceRef } : {}),
              ...(twistStr ? { twist: twistStr } : {}),
            });
          } else if (p.kind === 'sketch' && p.loopKey) {
            const loop = loops.find((l) => l.key === p.loopKey);
            if (loop) {
              sections.push({
                kind: 'profile',
                sketch: loop.sketchId,
                ...(loop.sketchIds.length > 1 ? { sketches: [...loop.sketchIds] } : {}),
                lines: [...loop.lineIds],
                plane: loop.plane,
                ...(loop.placement ? { placement: loop.placement } : {}),
                at: interiorPoint(loop),
                ...(twistStr ? { twist: twistStr } : {}),
              });
            }
          }
        }
        const op =
          state.values.operation === 'join' ||
          state.values.operation === 'cut' ||
          state.values.operation === 'intersect'
            ? state.values.operation
            : 'new';
        const existingFeat = doc.features.find((f) => f.id === editingId);
        const existingBody = typeof existingFeat?.params?.body === 'string' ? existingFeat.params.body : undefined;
        const { params, refs } = loftFeatureParams(doc, {
          sections,
          start: state.values.start === 'direction' || state.values.start === 'tangent' ? state.values.start : 'free',
          end: state.values.end === 'direction' || state.values.end === 'tangent' ? state.values.end : 'free',
          closed: Boolean(state.values.closed) && sections.length >= 3,
          transition: state.values.ruled ? 'ruled' : 'smooth',
          operation: op,
          ...(existingBody ? { body: existingBody } : {}),
        });
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: { id: editingId, params, refs },
          meta: { source: 'ui', label: 'Edit Loft' },
        });
      } else if (state.editingLegacyType === 'solid.align') {
        const fromPick = state.values.from as AlignPick | null | undefined;
        const toPick = state.values.to as AlignPick | null | undefined;
        const flip = Boolean(state.values.flip);
        const angleVal = Number.parseFloat(String(state.values.angle ?? '0')) || 0;
        const transform = fromPick && toPick ? computeAlignTransform(fromPick, toPick, { flip, angleDeg: angleVal }) : null;
        if (!transform) {
          set({ error: !fromPick ? 'Select a From face, edge, or corner first.' : 'Select a To target.' });
          return false;
        }
        const cleanZero = (n: number) => (Math.abs(n) < 1e-6 ? 0 : Math.round(n * 1e6) / 1e6);
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            patch: {
              body: transform.bodyId,
              bodies: [transform.bodyId],
              tx: `${cleanZero(transform.tx)} mm`,
              ty: `${cleanZero(transform.ty)} mm`,
              tz: `${cleanZero(transform.tz)} mm`,
              rx: `${cleanZero(transform.rxDeg)} deg`,
              ry: `${cleanZero(transform.ryDeg)} deg`,
              rz: `${cleanZero(transform.rzDeg)} deg`,
              pivot: transform.pivot,
              from: fromPick,
              to: toPick,
              flip,
              angleDeg: angleVal,
            },
          },
          meta: { source: 'ui', label: 'Edit Align' },
        });
      } else if (state.editingLegacyType === 'solid.box') {
        const planeVal = state.values.plane as PluginPlaneValue | null;
        const cornerVal = state.values.corner as PluginPointValue | null;
        const refs: Record<string, TopoRef> = {};
        if (faceRefs.plane) refs.face = faceRefs.plane;
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              length: toLengthExpression(String(state.values.length ?? '40')),
              width: toLengthExpression(String(state.values.width ?? '40')),
              height: toLengthExpression(String(state.values.height ?? '40')),
              corner: cornerVal?.point ?? [0, 0, 0],
              ...(cornerVal?.uv ? { cornerUv: cornerVal.uv } : {}),
              ...(planeVal ? { plane: stored.plane } : {}),
              operation: String(state.values.operation ?? 'new_body'),
            },
            refs,
          },
        });
      } else {
        const refs: Record<string, TopoRef | TopoRef[]> = {};
        for (const [k, ref] of Object.entries(faceRefs)) {
          refs[`face:${k}`] = ref;
        }
        for (const [k, list] of Object.entries(facesRefs)) {
          refs[`faces:${k}`] = list;
        }
        for (const [k, list] of Object.entries(edgesRefs)) {
          refs[`edges:${k}`] = list;
        }
        const previewApps = tryBuildFastPluginPreview(def, state.values, doc)?.bodyAppearances;
        const bodyAppearances = previewApps?.map((a) => ({
          bodyId: a.id ? `body_${editingId}_${a.id}` : `body_${editingId}`,
          ...(a.name ? { name: a.name } : {}),
          color: a.color,
          material: '3d-printed',
        }));
        useDocumentStore.getState().dispatch({
          type: 'feature.update',
          version: 1,
          params: {
            id: editingId,
            params: {
              pluginId: def.id,
              pluginVersion: def.version ?? '1.0.0',
              pluginName: def.name,
              values: stored,
              renderMode: state.renderMode === 'mesh' ? 'mesh' : undefined,
              bodyAppearances: bodyAppearances && bodyAppearances.length > 0 ? bodyAppearances : undefined,
            },
            refs,
          },
        });
      }
    } else {
      let foldedAlign = false;
      if (def.id === 'align' && state.values.capturePosition === false && doc.features.length > 0) {
        const fromPick = state.values.from as AlignPick | null | undefined;
        const toPick = state.values.to as AlignPick | null | undefined;
        const flip = Boolean(state.values.flip);
        const angleVal = Number.parseFloat(String(state.values.angle ?? '0')) || 0;
        const transform = fromPick && toPick ? computeAlignTransform(fromPick, toPick, { flip, angleDeg: angleVal }) : null;
        if (transform) {
          const tip = doc.features[doc.features.length - 1]!;
          const tipBodies = Array.isArray(tip.params.bodies)
            ? (tip.params.bodies as unknown[]).filter((b): b is string => typeof b === 'string' && b.length > 0)
            : typeof tip.params.body === 'string' && tip.params.body
              ? [tip.params.body]
              : [];
          if (
            (tip.type === 'solid.move' || tip.type === 'solid.align') &&
            !tip.suppressed &&
            tip.params.target !== 'faces' &&
            tip.params.copy !== true &&
            tipBodies.length === 1 &&
            tipBodies[0] === transform.bodyId
          ) {
            const prevPivot: [number, number, number] =
              Array.isArray(tip.params.pivot) && tip.params.pivot.length === 3
                ? [Number(tip.params.pivot[0]) || 0, Number(tip.params.pivot[1]) || 0, Number(tip.params.pivot[2]) || 0]
                : [0, 0, 0];
            const prevMat = buildMoveMatrix({
              pivot: prevPivot,
              tx: evalLengthMm((tip.params.tx as ExpressionInput | undefined) ?? '0 mm', ctx),
              ty: evalLengthMm((tip.params.ty as ExpressionInput | undefined) ?? '0 mm', ctx),
              tz: evalLengthMm((tip.params.tz as ExpressionInput | undefined) ?? '0 mm', ctx),
              rxDeg: evalAngleDeg((tip.params.rx as ExpressionInput | undefined) ?? '0 deg', ctx),
              ryDeg: evalAngleDeg((tip.params.ry as ExpressionInput | undefined) ?? '0 deg', ctx),
              rzDeg: evalAngleDeg((tip.params.rz as ExpressionInput | undefined) ?? '0 deg', ctx),
            });
            const combined = new THREE.Matrix4().copy(transform.matrix).multiply(prevMat);
            const rotOnly = new THREE.Matrix4().extractRotation(combined);
            const euler = new THREE.Euler().setFromRotationMatrix(rotOnly, 'ZYX');
            const pos = new THREE.Vector3().setFromMatrixPosition(combined);
            const cleanZero = (n: number) => (Math.abs(n) < 1e-6 ? 0 : Math.round(n * 1e6) / 1e6);
            const RAD_TO_DEG = 180 / Math.PI;
            useDocumentStore.getState().dispatch({
              type: 'feature.update',
              version: 1,
              params: {
                id: tip.id,
                patch: {
                  tx: `${cleanZero(pos.x)} mm`,
                  ty: `${cleanZero(pos.y)} mm`,
                  tz: `${cleanZero(pos.z)} mm`,
                  rx: `${cleanZero(euler.x * RAD_TO_DEG)} deg`,
                  ry: `${cleanZero(euler.y * RAD_TO_DEG)} deg`,
                  rz: `${cleanZero(euler.z * RAD_TO_DEG)} deg`,
                  pivot: [0, 0, 0],
                },
              },
              meta: { source: 'ui', label: 'Align' },
            });
            foldedAlign = true;
          }
        }
      }
      if (!foldedAlign) {
        const newFeatureId = mintId('feat_');
        const previewApps = tryBuildFastPluginPreview(def, state.values, doc)?.bodyAppearances;
        const bodyAppearances = previewApps?.map((a) => ({
          bodyId: a.id ? `body_${newFeatureId}_${a.id}` : `body_${newFeatureId}`,
          ...(a.name ? { name: a.name } : {}),
          color: a.color,
          material: '3d-printed',
        }));
        useDocumentStore.getState().dispatch({
          type: 'plugin.feature',
          version: 1,
          params: {
            id: newFeatureId,
            pluginId: def.id,
            pluginVersion: def.version ?? '1.0.0',
            pluginName: def.name,
            values: stored,
            ...(state.renderMode === 'mesh' ? { renderMode: 'mesh' } : {}),
            ...(bodyAppearances && bodyAppearances.length > 0 ? { bodyAppearances } : {}),
            ...(Object.keys(faceRefs).length > 0 ? { faceRefs } : {}),
            ...(Object.keys(facesRefs).length > 0 ? { facesRefs } : {}),
            ...(Object.keys(edgesRefs).length > 0 ? { edgesRefs } : {}),
          },
        });
      }
      if (def.id === 'align') useSelectionStore.getState().clearBodies();
    }

    clearPrimitiveHelperLines();
    set({
      active: false,
      pluginId: null,
      editingId: null,
      editingLegacyType: null,
      values: {},
      pickMode: null,
      hoverPlane: null,
      hoverPoint: null,
      hoverPath: null,
      hoverEdge: null,
      hoverAlignPick: null,
      hoveredTangentCurve: null,
      helperLines: [],
      showOriginPicker: false,
      activeGizmoInputId: null,
      error: null,
    });
    deactivateTool('pluginTool');
    return true;
  },
}));

registerToolSession({
  id: 'pluginTool',
  section: 'Primitives',
  isActive: () => usePluginToolStore.getState().active,
  close: () => usePluginToolStore.getState().close(),
});
