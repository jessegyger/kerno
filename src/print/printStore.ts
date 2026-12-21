/**
 * 3D print plate session: which bodies are on the plate, how each one is turned
 * and placed, the bed size, mesh quality, and the STL/3MF export.
 *
 * This is a session state, not a document one. Nothing here edits the design, so
 * preparing a plate is not an undo step and closing the dialog leaves the model
 * exactly as it was.
 */
import * as THREE from 'three';
import { create } from 'zustand';
import { useDocumentStore } from '../core/commands/store';
import { downloadBytes, sanitizeFileName } from '../core/io/fileActions';
import { exportMeshBuffersToBinaryStl } from '../core/io/stl';
import { exportPlatesTo3mf, zipStore, type ThreeMfObject } from '../core/io/threeMf';
import {
  applyBrushDabsToMesh,
  createBrushSession,
  decodePaintRuns,
  encodePaintRuns,
  findSamePlaneTriangles,
  floodFillTriangles,
  floodFillTrianglesOnPlane,
  normalizeHexColor,
  stepBrushSession,
  type BrushDab,
  type BrushSession,
  type PaintBrushMode,
  type PaintPlaneMode,
  type PlaneSpec,
  type PrintPaintColor,
  type PrintPaintTool,
} from './printPaint';
import { requestPrintMeshes, useKernelStore } from '../kernel/client';
import { closeAllTools } from '../session/toolCoordinator';
import { browserBodyRows } from '../ui/browserBodies';
import { useToastStore } from '../ui/Toast';
import { readPrintLayout, writePrintLayout, serializePrintLayout, type PrintLayout } from './printLayout';
import { PRINT_QUALITIES, meshCentre, mirrorMesh, printMeshesFromSolids, type MirrorPlane, type PrintFormat, type PrintMesh, type PrintQuality } from './printMesh';
import {
  DEFAULT_PLATE,
  autoOrientQuaternion,
  footprintHull2D,
  layFlatQuaternion,
  placeOnPlate,
  quaternionFromTuple,
  quaternionToTuple,
  rotateQuaternion,
  smartArrangeOnPlate,
  transformPositions,
  type PlateSize,
  type PrintPlate,
} from './printMath';
import { closestFilamentColor } from '../core/appearance/presets';
import { resolveFaceAppearance } from '../core/appearance/faceSelect';
import { NO_PRINT_PROFILE_ID, resolveBodyPrintProfile } from './printProfiles';

export type { PrintFormat } from './printMesh';
export type { PrintPlate } from './printMath';

export const DEFAULT_PLATE_ID = 'plate-1';

function defaultPlates(size: PlateSize = DEFAULT_PLATE): PrintPlate[] {
  return [{ id: DEFAULT_PLATE_ID, name: 'Plate 1', size: { ...size } }];
}

export interface PrintBody {
  bodyId: string;
  /** Design body id used to tessellate/reload meshes. Undefined for legacy literals where bodyId === sourceBodyId. */
  sourceBodyId?: string;
  /** Plate id the part sits on (defaults to first/active plate when omitted). */
  plateId?: string;
  name: string;
  color: string;
  visible: boolean;
  /** On the build plate. */
  selected: boolean;
  quaternion: [number, number, number, number];
  /** Footprint centre on the plate, mm. */
  position: [number, number];
  /** Translation that drops the turned body onto the plate. */
  offset: [number, number, number];
  width: number;
  depth: number;
  height?: number;
  triangles: number;
  /** Model-space mirror planes, replayed on the base mesh in order. */
  mirrors: MirrorPlane[];
}

export type {
  PaintBrushMode,
  PaintPlaneMode,
  PlaneSpec,
  PrintPaintColor,
  PrintPaintTool,
} from './printPaint';

export interface PrintClipboardItem {
  sourceBodyId: string;
  plateId?: string;
  name: string;
  color: string;
  visible: boolean;
  quaternion: [number, number, number, number];
  position: [number, number];
  mirrors: MirrorPlane[];
  paintSlots?: Uint16Array;
  meshOverride?: PrintMesh;
}

/** The part of the session that undo and redo restore. Meshes are re-derived
 * from the current base tessellation and each body's mirrors. */
interface PrintSnapshot {
  bodies: PrintBody[];
  selectedIds: string[];
  plates: PrintPlate[];
  activePlateId: string;
  plate: PlateSize;
  format: PrintFormat;
  formatChosen: boolean;
  paintColors: PrintPaintColor[];
  activePaintColorId: string | null;
  pendingPaintColor: string;
  paintSlots: Record<string, Uint16Array>;
  meshOverrides: Record<string, PrintMesh>;
}

interface PrintState {
  active: boolean;
  bodies: PrintBody[];
  /** Rows picked in the body list. Shift/Ctrl adds to this set. */
  selectedIds: string[];
  plates: PrintPlate[];
  activePlateId: string;
  plate: PlateSize;
  quality: PrintQuality;
  format: PrintFormat;
  /** Whether export writes just a single plate or every plate into 3MF. */
  exportScope: 'active' | 'all';
  /** Specific plate id when `exportScope === 'active'`, or null to follow active plate. */
  exportPlateId: string | null;
  /** The user chose the format, so selection no longer switches it. */
  formatChosen: boolean;
  /** A face click will lay a body on the bed. */
  layOnFace: boolean;
  /** The mirror tool is open: pick an axis or a face. */
  mirrorMode: boolean;
  /** A face click will mirror by that face's plane. */
  mirrorFace: boolean;
  /** The Move / Rotate gizmo is showing for the selected part. */
  moveMode: boolean;
  /** Active color-painting tool in the viewport (`null` when painting is off). */
  paintTool: PrintPaintTool | null;
  /** Brush diameter in mm on the surface. */
  paintBrushSize: number;
  /** Brush style: smooth interpolated `draw` (default) or coarse `triangles`. */
  paintBrushMode: PaintBrushMode;
  /** Same-plane fill mode: `all` matching faces at once, or `drag` to sweep individually. */
  paintPlaneMode: PaintPlaneMode;
  /** Sharp-edge threshold in degrees for Smart Flood Fill. */
  paintEdgeAngle: number;
  /** Number of edge boundaries beyond the clicked face to expand flood fill (0..5). */
  paintFloodExpand: number;
  /** Saved project colors; index + 1 is the triangle slot number. */
  paintColors: PrintPaintColor[];
  /** Selected saved color id, or null when picking a fresh color. */
  activePaintColorId: string | null;
  /** Color shown in the new-color picker before its first paint use. */
  pendingPaintColor: string;
  /** Per-body painted triangle slot arrays (0 = unpainted, 1..N = paintColors). */
  paintSlots: Record<string, Uint16Array>;
  /** Brushed meshes refined beyond base tessellation. */
  meshOverrides: Record<string, PrintMesh>;
  /** Bumped whenever paint colors or painted triangles change. */
  paintRev: number;
  meshes: Record<string, PrintMesh>;
  /** Untouched meshes from the kernel; mirrors replay on these. */
  baseMeshes: Record<string, PrintMesh>;
  loading: boolean;
  loadProgress: number | null;
  loadDetail: string | null;
  error: string | null;
  note: string | null;
  /** Place all was pressed before the meshes arrived; lay out once they do. */
  arrangePending: boolean;
  past: PrintSnapshot[];
  future: PrintSnapshot[];
  clipboard: PrintClipboardItem[];

  open: (opts?: { onlyBodyId?: string }) => void;
  close: () => void;
  addPlate: () => string;
  renamePlate: (plateId: string, name: string) => void;
  selectPlate: (plateId: string) => void;
  removePlate: (plateId: string) => void;
  selectBody: (id: string | null, additive?: boolean, switchPlate?: boolean) => void;
  toggleBody: (id: string) => void;
  /** Put one body on the chosen (or active) plate at target or centre. */
  placeBody: (id: string, plateId?: string, target?: [number, number]) => void;
  /** Put every body on the active plate and lay them out in a centred grid. */
  placeAll: () => void;
  clearPlate: (plateId?: string) => void;
  /** Take bodies off the plate without deleting them from the design. Copies are removed. */
  removeFromPlate: (ids: string[]) => void;
  /** Snapshot selected parts onto the print-plate clipboard. */
  copyBodies: (ids: string[]) => number;
  /** Paste copies of the clipboard parts onto the plate. */
  pasteClipboard: (target?: [number, number], targetPlateId?: string) => string[];
  /** Duplicate parts directly onto the plate without changing the clipboard. */
  duplicateBodies: (ids: string[]) => string[];
  /** Drag a body to a new footprint centre (mm on the plate), optionally transferring plates. */
  moveBody: (id: string, x: number, y: number, plateId?: string) => void;
  /** Move several bodies together, in plate millimetres. */
  moveBodies: (ids: string[], dx: number, dy: number) => void;
  /** Turn bodies. With a pivot and more than one body, a Z turn orbits the group. */
  rotateBodies: (
    ids: string[],
    axis: 'x' | 'y' | 'z',
    degrees: number,
    pivot?: [number, number],
  ) => void;
  /** Set a body's absolute rotation from Euler angles in degrees. */
  setBodyEuler: (id: string, rx: number, ry: number, rz: number) => void;
  /** Back to upright; a single body also returns to the middle of the plate. */
  resetBodies: (ids: string[]) => void;
  /** Reflect selected parts across their own model X, Y or Z plane. */
  mirrorBodies: (ids: string[], axis: 'x' | 'y' | 'z') => void;
  /** Reflect one body across a plane through its centre, using a clicked face's normal. */
  mirrorBodyByFace: (id: string, worldNormal: [number, number, number]) => void;
  setMirrorMode: (on: boolean) => void;
  startMirrorFace: () => void;
  cancelMirrorFace: () => void;
  undo: () => void;
  redo: () => void;
  startLayOnFace: () => void;
  cancelLayOnFace: () => void;
  setMoveMode: (on: boolean) => void;
  layBodyOnFace: (id: string, worldNormal: [number, number, number]) => void;
  rotateBody: (id: string, axis: 'x' | 'y' | 'z', degrees: number) => void;
  resetBody: (id: string) => void;
  arrange: (plateId?: string, opts?: { autoOrient?: boolean }) => void;
  setPlate: (plate: Partial<PlateSize>) => void;
  setQuality: (quality: PrintQuality) => void;
  setFormat: (format: PrintFormat) => void;
  setExportScope: (scope: 'active' | 'all', plateId?: string | null) => void;
  setPaintTool: (tool: PrintPaintTool | null) => void;
  setPaintBrushSize: (mm: number) => void;
  setPaintBrushMode: (mode: PaintBrushMode) => void;
  setPaintPlaneMode: (mode: PaintPlaneMode) => void;
  setPaintEdgeAngle: (deg: number) => void;
  setPaintFloodExpand: (steps: number) => void;
  setPendingPaintColor: (hex: string) => void;
  selectSavedPaintColor: (id: string) => void;
  addSavedPaintColor: (hex: string, name?: string) => string;
  updateSavedPaintColor: (id: string, hex: string, name?: string) => void;
  removeSavedPaintColor: (id: string) => void;
  pickTriangleColor: (bodyId: string, triangleIndex: number) => void;
  floodPaintBody: (bodyId: string, startTri: number, erase?: boolean) => number;
  planePaintBody: (bodyId: string, startTri: number, erase?: boolean) => number;
  beginPlaneSweep: () => void;
  planeSweepStep: (
    bodyId: string,
    startTri: number,
    lockedPlane: PlaneSpec,
    erase?: boolean,
  ) => number;
  beginBrushStroke: (bodyId?: string) => void;
  paintBrushStep: (bodyId: string, dabs: BrushDab[], erase?: boolean) => boolean;
  endBrushStroke: () => void;
  applyBrushDabs: (bodyId: string, dabs: BrushDab[], erase?: boolean) => boolean;
  fillWholeBody: (bodyId: string, erase?: boolean) => void;
  fillPlateBodies: (erase?: boolean) => void;
  clearBodyPaint: (bodyId?: string) => void;
  /** Re-tessellate the plate at the current quality. */
  loadMeshes: () => Promise<void>;
  exportPlate: (overridePlateId?: string) => Promise<void>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Re-place every body that has a mesh at its current footprint centre. */
function replaceAll(state: PrintState): PrintBody[] {
  return state.bodies.map((body) => {
    const mesh = state.meshes[body.bodyId];
    if (!mesh) return body;
    const q = quaternionFromTuple(body.quaternion);
    const placement = placeOnPlate(mesh, q, body.position[0], body.position[1]);
    return {
      ...body,
      offset: [placement.x, placement.y, placement.z],
      width: placement.width,
      depth: placement.depth,
      height: placement.height,
      triangles: Math.floor(mesh.indices.length / 3),
    };
  });
}

function plateIdOf(
  body: PrintBody,
  state: Pick<PrintState, 'plates' | 'activePlateId'>,
): string {
  if (body.plateId && state.plates.some((p) => p.id === body.plateId)) return body.plateId;
  return state.plates[0]?.id ?? state.activePlateId ?? DEFAULT_PLATE_ID;
}

function plateSizeFor(
  state: Pick<PrintState, 'plates' | 'activePlateId' | 'plate'>,
  plateId: string,
): PlateSize {
  if (plateId === state.activePlateId) return state.plate;
  return state.plates.find((p) => p.id === plateId)?.size ?? state.plate;
}

function selectedCount(
  bodies: PrintBody[],
  state?: Pick<PrintState, 'plates' | 'activePlateId'>,
  plateId?: string,
): number {
  if (!state) return bodies.filter((body) => body.selected).length;
  const targetId = plateId ?? state.activePlateId;
  return bodies.filter((body) => body.selected && plateIdOf(body, state) === targetId).length;
}

function nextPlateMeta(plates: readonly PrintPlate[]): { id: string; name: string } {
  const usedIds = new Set(plates.map((p) => p.id));
  const usedNames = new Set(plates.map((p) => p.name));
  let n = plates.length + 1;
  while (usedIds.has(`plate-${n}`) || usedNames.has(`Plate ${n}`)) n += 1;
  return { id: `plate-${n}`, name: `Plate ${n}` };
}

function axisVector(axis: 'x' | 'y' | 'z'): THREE.Vector3 {
  return new THREE.Vector3(
    axis === 'x' ? 1 : 0,
    axis === 'y' ? 1 : 0,
    axis === 'z' ? 1 : 0,
  );
}

/** Whether a footprint fits wholly on the bed. */
export function fitsPlate(width: number, depth: number, plate: PlateSize): boolean {
  return width <= plate.width + 0.01 && depth <= plate.depth + 0.01;
}

/** Move a footprint centre back inside the bed when it would overhang. */
export function clampCentre(
  x: number,
  y: number,
  width: number,
  depth: number,
  plate: PlateSize,
): [number, number] {
  const cx =
    width <= plate.width
      ? Math.min(Math.max(x, width / 2), plate.width - width / 2)
      : plate.width / 2;
  const cy =
    depth <= plate.depth
      ? Math.min(Math.max(y, depth / 2), plate.depth - depth / 2)
      : plate.depth / 2;
  return [cx, cy];
}

/** A body at a new turn and footprint centre, kept on the plate and re-dropped. */
function placedBody(
  body: PrintBody,
  mesh: PrintMesh | undefined,
  quaternion: [number, number, number, number],
  x: number,
  y: number,
  plate: PlateSize,
): PrintBody {
  const q = quaternionFromTuple(quaternion);
  const first = mesh ? placeOnPlate(mesh, q, x, y) : null;
  const width = first?.width ?? body.width;
  const depth = first?.depth ?? body.depth;
  const [cx, cy] = clampCentre(x, y, width, depth, plate);
  const placement = mesh && (cx !== x || cy !== y) ? placeOnPlate(mesh, q, cx, cy) : first;
  const next: PrintBody = { ...body, quaternion, position: [cx, cy] };
  if (mesh && placement) {
    next.offset = [placement.x, placement.y, placement.z];
    next.width = placement.width;
    next.depth = placement.depth;
    next.height = placement.height;
    next.triangles = Math.floor(mesh.indices.length / 3);
  }
  return next;
}

function noteFor(
  bodies: PrintBody[],
  plate: PlateSize,
  state?: Pick<PrintState, 'plates' | 'activePlateId' | 'plate'>,
): string | null {
  for (const body of bodies) {
    const size = state ? plateSizeFor(state, plateIdOf(body, state)) : plate;
    const note = offPlateNote(body, size);
    if (note) return note;
  }
  return null;
}

function snapshotOf(state: PrintState): PrintSnapshot {
  const clonedSlots: Record<string, Uint16Array> = {};
  for (const [id, arr] of Object.entries(state.paintSlots)) {
    clonedSlots[id] = Uint16Array.from(arr);
  }
  return {
    bodies: state.bodies,
    selectedIds: state.selectedIds,
    plates: state.plates,
    activePlateId: state.activePlateId,
    plate: state.plate,
    format: state.format,
    formatChosen: state.formatChosen,
    paintColors: state.paintColors.map((c) => ({ ...c })),
    activePaintColorId: state.activePaintColorId,
    pendingPaintColor: state.pendingPaintColor,
    paintSlots: clonedSlots,
    meshOverrides: { ...state.meshOverrides },
  };
}

/** The state before a change, ready to be pushed as one undo step. */
function historyOf(state: PrintState): Pick<PrintState, 'past' | 'future'> {
  return { past: [...state.past.slice(-59), snapshotOf(state)], future: [] };
}

function sourceIdOf(body: PrintBody): string {
  return body.sourceBodyId ?? body.bodyId;
}

function isCopyBody(body: PrintBody): boolean {
  return body.sourceBodyId !== undefined && body.sourceBodyId !== body.bodyId;
}

let copySeq = 1;

function nextCopyId(sourceBodyId: string, usedIds: Set<string>): string {
  while (usedIds.has(`${sourceBodyId}__copy_${copySeq}`)) {
    copySeq += 1;
  }
  const id = `${sourceBodyId}__copy_${copySeq}`;
  copySeq += 1;
  return id;
}

function nextCopyName(name: string, usedNames: Set<string>): string {
  const base = name.replace(/\s+\(\d+\)$/, '');
  let index = 2;
  while (usedNames.has(`${base} (${index})`)) index += 1;
  return `${base} (${index})`;
}

interface Box2D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function boxFor(cx: number, cy: number, width: number, depth: number): Box2D {
  return {
    minX: cx - width / 2,
    maxX: cx + width / 2,
    minY: cy - depth / 2,
    maxY: cy + depth / 2,
  };
}

function insidePlate(cx: number, cy: number, width: number, depth: number, plate: PlateSize): boolean {
  if (width > plate.width || depth > plate.depth) return false;
  return (
    cx >= width / 2 - 0.01 &&
    cx <= plate.width - width / 2 + 0.01 &&
    cy >= depth / 2 - 0.01 &&
    cy <= plate.depth - depth / 2 + 0.01
  );
}

function overlapsOccupied(
  cx: number,
  cy: number,
  width: number,
  depth: number,
  occupied: Box2D[],
  gap = 4,
): boolean {
  const minX = cx - width / 2 - gap;
  const maxX = cx + width / 2 + gap;
  const minY = cy - depth / 2 - gap;
  const maxY = cy + depth / 2 + gap;
  for (const box of occupied) {
    if (minX < box.maxX && maxX > box.minX && minY < box.maxY && maxY > box.minY) {
      return true;
    }
  }
  return false;
}

function findFreePastePosition(
  originX: number,
  originY: number,
  width: number,
  depth: number,
  occupied: Box2D[],
  plate: PlateSize,
): [number, number] {
  if (width <= 0 || depth <= 0) {
    const [cx, cy] = clampCentre(originX + 12, originY + 12, width, depth, plate);
    return [cx, cy];
  }
  const stepX = Math.max(width + 6, 12);
  const stepY = Math.max(depth + 6, 12);
  if (insidePlate(originX, originY, width, depth, plate) && !overlapsOccupied(originX, originY, width, depth, occupied)) {
    return [originX, originY];
  }
  const candidates: [number, number][] = [];
  for (let ring = 1; ring <= 6; ring += 1) {
    candidates.push(
      [originX + ring * stepX, originY],
      [originX - ring * stepX, originY],
      [originX, originY + ring * stepY],
      [originX, originY - ring * stepY],
    );
    for (let ix = -ring; ix <= ring; ix += 1) {
      for (let iy = -ring; iy <= ring; iy += 1) {
        if (Math.abs(ix) === 0 || Math.abs(iy) === 0) continue;
        if (Math.abs(ix) + Math.abs(iy) > ring + 1) continue;
        candidates.push([originX + ix * stepX, originY + iy * stepY]);
      }
    }
  }
  for (const [cx, cy] of candidates) {
    if (insidePlate(cx, cy, width, depth, plate) && !overlapsOccupied(cx, cy, width, depth, occupied)) {
      return [cx, cy];
    }
  }
  // Scan the plate if local rings are crowded.
  const scanStepX = Math.max(width / 2, 10);
  const scanStepY = Math.max(depth / 2, 10);
  for (let cy = depth / 2 + 4; cy <= plate.depth - depth / 2 - 4; cy += scanStepY) {
    for (let cx = width / 2 + 4; cx <= plate.width - width / 2 - 4; cx += scanStepX) {
      if (!overlapsOccupied(cx, cy, width, depth, occupied)) return [cx, cy];
    }
  }
  const [fx, fy] = clampCentre(originX + 12, originY + 12, width, depth, plate);
  if (Math.hypot(fx - originX, fy - originY) > 1) return [fx, fy];
  return clampCentre(originX - 12, originY - 12, width, depth, plate);
}

function findGroupShift(
  items: { cx: number; cy: number; width: number; depth: number }[],
  occupied: Box2D[],
  plate: PlateSize,
): [number, number] {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    minX = Math.min(minX, item.cx - item.width / 2);
    maxX = Math.max(maxX, item.cx + item.width / 2);
    minY = Math.min(minY, item.cy - item.depth / 2);
    maxY = Math.max(maxY, item.cy + item.depth / 2);
  }
  const spanW = Math.max(maxX - minX, 10);
  const spanD = Math.max(maxY - minY, 10);
  const stepX = spanW + 6;
  const stepY = spanD + 6;
  const shifts: [number, number][] = [];
  for (let ring = 1; ring <= 4; ring += 1) {
    shifts.push(
      [ring * stepX, 0],
      [-ring * stepX, 0],
      [0, ring * stepY],
      [0, -ring * stepY],
    );
  }
  for (const [dx, dy] of shifts) {
    const ok = items.every(
      (item) =>
        insidePlate(item.cx + dx, item.cy + dy, item.width, item.depth, plate) &&
        !overlapsOccupied(item.cx + dx, item.cy + dy, item.width, item.depth, occupied),
    );
    if (ok) return [dx, dy];
  }
  return [12, 12];
}

function findBaseMesh(state: PrintState, sourceBodyId: string): PrintMesh | undefined {
  if (state.baseMeshes[sourceBodyId]) return state.baseMeshes[sourceBodyId];
  const match = state.bodies.find((body) => sourceIdOf(body) === sourceBodyId && state.baseMeshes[body.bodyId]);
  return match ? state.baseMeshes[match.bodyId] : undefined;
}

function effectiveMeshes(
  bodies: PrintBody[],
  base: Record<string, PrintMesh>,
  overrides: Record<string, PrintMesh> = {},
): Record<string, PrintMesh> {
  const meshes: Record<string, PrintMesh> = {};
  for (const body of bodies) {
    const overridden = overrides[body.bodyId];
    if (overridden) {
      meshes[body.bodyId] = overridden.bodyId === body.bodyId ? overridden : { ...overridden, bodyId: body.bodyId };
      continue;
    }
    const raw = base[body.bodyId] ?? base[sourceIdOf(body)];
    if (!raw) continue;
    const mesh = raw.bodyId === body.bodyId ? raw : { ...raw, bodyId: body.bodyId };
    meshes[body.bodyId] = mirrorMesh(mesh, body.mirrors);
  }
  return meshes;
}

/** Lay the on-plate bodies for targetPlateId out on the bed (0°/90°, falling back to ±45° polygon nesting). No history of its own. */
function bodyDocumentPrintQuaternion(
  doc: ReturnType<typeof useDocumentStore.getState>['document'],
  sourceBodyId: string,
): [number, number, number, number] | null {
  const bn = doc.bodies[sourceBodyId]?.printOrientation?.bottomNormal;
  if (!bn) return null;
  const len = Math.hypot(bn[0], bn[1], bn[2]);
  if (len < 1e-6) return null;
  const q = layFlatQuaternion(
    new THREE.Quaternion(),
    new THREE.Vector3(bn[0] / len, bn[1] / len, bn[2] / len),
  );
  return quaternionToTuple(q);
}

function arrangeBodies(
  state: PrintState,
  bodies: PrintBody[],
  plate: PlateSize,
  targetPlateId = state.activePlateId,
  autoOrient = false,
): { bodies: PrintBody[]; note: string | null } {
  const doc = useDocumentStore.getState().document;
  const baseQuats = new Map<string, [number, number, number, number]>();
  const items = bodies
    .filter((body) => body.selected && plateIdOf(body, state) === targetPlateId && state.meshes[body.bodyId])
    .map((body) => {
      const mesh = state.meshes[body.bodyId];
      // Respect explicit Print Orientation from the design: Auto-Place must never flip it off its chosen bottom face.
      const customQuat = bodyDocumentPrintQuaternion(doc, body.sourceBodyId ?? body.bodyId);
      const baseQuat = autoOrient
        ? (customQuat ?? autoOrientQuaternion(mesh, plate.height))
        : body.quaternion;
      baseQuats.set(body.bodyId, baseQuat);
      return { bodyId: body.bodyId, hull: footprintHull2D(mesh, baseQuat) };
    });
  if (items.length === 0) return { bodies, note: null };
  const arranged = smartArrangeOnPlate(items, plate);
  const next = bodies.map((body) => {
    if (plateIdOf(body, state) !== targetPlateId) return body;
    const mesh = state.meshes[body.bodyId];
    const centre = arranged.positions.get(body.bodyId);
    const baseQuat = baseQuats.get(body.bodyId);
    if (!mesh || !centre || !baseQuat) return body;
    const extraZ = arranged.anglesDeg.get(body.bodyId) ?? 0;
    const finalQuat =
      Math.abs(extraZ) > 1e-6
        ? quaternionToTuple(rotateQuaternion(quaternionFromTuple(baseQuat), 'z', extraZ))
        : baseQuat;
    return placedBody(body, mesh, finalQuat, centre.x, centre.y, plate);
  });
  const overflowNames = arranged.overflow
    .map((id) => next.find((body) => body.bodyId === id)?.name)
    .filter((name): name is string => Boolean(name));
  return {
    bodies: next,
    note:
      overflowNames.length > 0
        ? `Does not fit the plate: ${overflowNames.join(', ')}. Make the plate bigger or split the part.`
        : noteFor(next.filter((b) => b.selected && plateIdOf(b, state) === targetPlateId), plate),
  };
}

/** Newer quality requests win over older ones that arrive late. */
let loadSeq = 0;

/** A part that pokes past the bed gets a visible note instead of silently hanging over. */
function offPlateNote(body: PrintBody, plate: PlateSize): string | null {
  if (!fitsPlate(body.width, body.depth, plate)) {
    return `${body.name} is ${body.width.toFixed(1)} × ${body.depth.toFixed(1)} mm and does not fit the ${plate.width} × ${plate.depth} mm plate.`;
  }
  const halfW = body.width / 2;
  const halfD = body.depth / 2;
  const outX = body.position[0] - halfW < -0.01 || body.position[0] + halfW > plate.width + 0.01;
  const outY = body.position[1] - halfD < -0.01 || body.position[1] + halfD > plate.depth + 0.01;
  return outX || outY
    ? `${body.name} hangs off the plate. Arrange it, turn it, or use a bigger plate.`
    : null;
}

function snapshotClipboardItems(
  bodies: PrintBody[],
  ids: string[],
  state?: Pick<PrintState, 'plates' | 'activePlateId' | 'paintSlots' | 'meshOverrides'>,
): PrintClipboardItem[] {
  const wanted = new Set(ids);
  return bodies
    .filter((body) => wanted.has(body.bodyId))
    .map((body) => ({
      sourceBodyId: sourceIdOf(body),
      plateId: state ? plateIdOf(body, state) : body.plateId,
      name: body.name,
      color: body.color,
      visible: body.visible,
      quaternion: [...body.quaternion] as [number, number, number, number],
      position: [...body.position] as [number, number],
      mirrors: body.mirrors.map((plane) => [...plane] as MirrorPlane),
      paintSlots: state?.paintSlots[body.bodyId]
        ? Uint16Array.from(state.paintSlots[body.bodyId])
        : undefined,
      meshOverride: state?.meshOverrides[body.bodyId],
    }));
}

function spawnCopies(
  state: PrintState,
  items: PrintClipboardItem[],
  target?: [number, number],
  explicitPlateId?: string,
): {
  newIds: string[];
  patch: Partial<PrintState>;
} {
  if (items.length === 0) return { newIds: [], patch: {} };
  const targetPlateId = explicitPlateId ?? state.activePlateId;
  const targetPlateSize = plateSizeFor(state, targetPlateId);
  const usedIds = new Set(state.bodies.map((body) => body.bodyId));
  const usedNames = new Set(state.bodies.map((body) => body.name));
  const occupied: Box2D[] = state.bodies
    .filter(
      (body) =>
        body.selected &&
        plateIdOf(body, state) === targetPlateId &&
        body.width > 0 &&
        body.depth > 0,
    )
    .map((body) => boxFor(body.position[0], body.position[1], body.width, body.depth));

  const nextBaseMeshes = { ...state.baseMeshes };
  const nextMeshes = { ...state.meshes };
  const nextPaintSlots = { ...state.paintSlots };
  const nextOverrides = { ...state.meshOverrides };

  const prepared = items.map((item) => {
    const copyId = nextCopyId(item.sourceBodyId, usedIds);
    usedIds.add(copyId);
    const copyName = nextCopyName(item.name, usedNames);
    usedNames.add(copyName);

    const sourceBase = findBaseMesh(state, item.sourceBodyId);
    const baseForCopy = sourceBase ? { ...sourceBase, bodyId: copyId } : undefined;
    const effective = item.meshOverride
      ? { ...item.meshOverride, bodyId: copyId }
      : baseForCopy
        ? mirrorMesh(baseForCopy, item.mirrors)
        : undefined;
    if (baseForCopy) nextBaseMeshes[copyId] = baseForCopy;
    if (effective) nextMeshes[copyId] = effective;
    if (item.meshOverride) nextOverrides[copyId] = { ...item.meshOverride, bodyId: copyId };
    if (item.paintSlots) nextPaintSlots[copyId] = Uint16Array.from(item.paintSlots);

    const q = quaternionFromTuple(item.quaternion);
    const measured = effective ? placeOnPlate(effective, q, 0, 0) : null;
    const width = measured?.width ?? 0;
    const depth = measured?.depth ?? 0;
    const hasPos = item.position[0] > 0 || item.position[1] > 0;
    const baseX = hasPos ? item.position[0] : targetPlateSize.width / 2;
    const baseY = hasPos ? item.position[1] : targetPlateSize.depth / 2;

    return { item, copyId, copyName, effective, width, depth, baseX, baseY };
  });

  const newBodies: PrintBody[] = [];
  if (prepared.length === 1) {
    const entry = prepared[0];
    const [cx, cy] = target
      ? clampCentre(target[0], target[1], entry.width, entry.depth, targetPlateSize)
      : findFreePastePosition(
          entry.baseX,
          entry.baseY,
          entry.width,
          entry.depth,
          occupied,
          targetPlateSize,
        );
    const template: PrintBody = {
      bodyId: entry.copyId,
      sourceBodyId: entry.item.sourceBodyId,
      plateId: targetPlateId,
      name: entry.copyName,
      color: entry.item.color,
      visible: entry.item.visible,
      selected: true,
      quaternion: [...entry.item.quaternion] as [number, number, number, number],
      position: [cx, cy],
      offset: [0, 0, 0],
      width: entry.width,
      depth: entry.depth,
      triangles: entry.effective ? Math.floor(entry.effective.indices.length / 3) : 0,
      mirrors: entry.item.mirrors.map((plane) => [...plane] as MirrorPlane),
    };
    newBodies.push(placedBody(template, entry.effective, template.quaternion, cx, cy, targetPlateSize));
  } else {
    let dx = 12;
    let dy = 12;
    if (target) {
      const avgX = prepared.reduce((sum, entry) => sum + entry.baseX, 0) / prepared.length;
      const avgY = prepared.reduce((sum, entry) => sum + entry.baseY, 0) / prepared.length;
      dx = target[0] - avgX;
      dy = target[1] - avgY;
    } else {
      [dx, dy] = findGroupShift(
        prepared.map((entry) => ({
          cx: entry.baseX,
          cy: entry.baseY,
          width: entry.width,
          depth: entry.depth,
        })),
        occupied,
        targetPlateSize,
      );
    }
    for (const entry of prepared) {
      const cx = entry.baseX + dx;
      const cy = entry.baseY + dy;
      const template: PrintBody = {
        bodyId: entry.copyId,
        sourceBodyId: entry.item.sourceBodyId,
        plateId: targetPlateId,
        name: entry.copyName,
        color: entry.item.color,
        visible: entry.item.visible,
        selected: true,
        quaternion: [...entry.item.quaternion] as [number, number, number, number],
        position: [cx, cy],
        offset: [0, 0, 0],
        width: entry.width,
        depth: entry.depth,
        triangles: entry.effective ? Math.floor(entry.effective.indices.length / 3) : 0,
        mirrors: entry.item.mirrors.map((plane) => [...plane] as MirrorPlane),
      };
      newBodies.push(placedBody(template, entry.effective, template.quaternion, cx, cy, targetPlateSize));
    }
  }

  const bodies = [...state.bodies, ...newBodies];
  const newIds = newBodies.map((body) => body.bodyId);
  const count = selectedCount(bodies, { ...state, activePlateId: targetPlateId }, targetPlateId);
  return {
    newIds,
    patch: {
      ...historyOf(state),
      bodies,
      selectedIds: newIds,
      activePlateId: targetPlateId,
      plate: targetPlateSize,
      baseMeshes: nextBaseMeshes,
      meshes: nextMeshes,
      paintSlots: nextPaintSlots,
      meshOverrides: nextOverrides,
      paintRev: state.paintRev + 1,
      format: state.formatChosen ? state.format : count > 1 ? '3mf' : 'stl',
      error: null,
      note: noteFor(newBodies, targetPlateSize),
    },
  };
}

let paintColorSeq = 1;
let pendingPaintRuns: Record<string, [number, number][]> = {};
let autoOrientPendingIds = new Set<string>();
let activeBrushSession: BrushSession | null = null;

function nextPaintColorId(used: Set<string>): string {
  while (used.has(`color-${paintColorSeq}`)) paintColorSeq += 1;
  const id = `color-${paintColorSeq}`;
  paintColorSeq += 1;
  return id;
}

function ensureActiveColorSlot(state: PrintState): {
  slot: number;
  paintColors: PrintPaintColor[];
  activePaintColorId: string;
} {
  if (state.activePaintColorId) {
    const idx = state.paintColors.findIndex((c) => c.id === state.activePaintColorId);
    if (idx !== -1) {
      return {
        slot: idx + 1,
        paintColors: state.paintColors,
        activePaintColorId: state.activePaintColorId,
      };
    }
  }
  const hex = normalizeHexColor(state.pendingPaintColor, '#e11d48');
  const existingIdx = state.paintColors.findIndex((c) => c.color.toLowerCase() === hex);
  if (existingIdx !== -1) {
    return {
      slot: existingIdx + 1,
      paintColors: state.paintColors,
      activePaintColorId: state.paintColors[existingIdx].id,
    };
  }
  const usedIds = new Set(state.paintColors.map((c) => c.id));
  const id = nextPaintColorId(usedIds);
  const nextEntry: PrintPaintColor = {
    id,
    name: `Color ${state.paintColors.length + 1}`,
    color: hex,
  };
  const nextPalette = [...state.paintColors, nextEntry];
  return {
    slot: nextPalette.length,
    paintColors: nextPalette,
    activePaintColorId: id,
  };
}

export const usePrintStore = create<PrintState>((set, get) => ({
  active: false,
  bodies: [],
  selectedIds: [],
  plates: defaultPlates(),
  activePlateId: DEFAULT_PLATE_ID,
  plate: { ...DEFAULT_PLATE },
  quality: 'standard',
  format: 'stl',
  exportScope: 'active',
  exportPlateId: null,
  formatChosen: false,
  layOnFace: false,
  mirrorMode: false,
  mirrorFace: false,
  moveMode: false,
  paintTool: null,
  paintBrushSize: 4,
  paintBrushMode: 'draw',
  paintPlaneMode: 'all',
  paintEdgeAngle: 28,
  paintFloodExpand: 0,
  paintColors: [],
  activePaintColorId: null,
  pendingPaintColor: '#e11d48',
  paintSlots: {},
  meshOverrides: {},
  paintRev: 0,
  meshes: {},
  baseMeshes: {},
  loading: false,
  loadProgress: null,
  loadDetail: null,
  error: null,
  note: null,
  arrangePending: false,
  past: [],
  future: [],
  clipboard: [],

  open: (opts) => {
    const solids = useKernelStore.getState().solids;
    const doc = useDocumentStore.getState().document;
    if (solids.length === 0) {
      useToastStore.getState().show('No solids to print yet');
      return;
    }
    closeAllTools();
    const onlyBodyId = opts?.onlyBodyId;
    const layout = onlyBodyId ? null : readPrintLayout(doc.id);
    const docProfiles = doc.printProfiles ?? [];
    const savedPlateSize = layout?.plate ?? { ...DEFAULT_PLATE };
    const plates: PrintPlate[] =
      docProfiles.length > 0
        ? docProfiles.map((dp) => ({
            id: `profile-${dp.id}`,
            name: dp.printer.name,
            printProfileId: dp.id,
            size: {
              width: dp.printer.bedX,
              depth: dp.printer.bedY,
              height: dp.printer.bedZ,
            },
          }))
        : layout?.plates && layout.plates.length > 0
          ? layout.plates.map((entry) => ({
              id: entry.id,
              name: entry.name,
              size: { ...entry.size },
            }))
          : defaultPlates(savedPlateSize);

    const onlyBodyProfilePlateId =
      onlyBodyId && docProfiles.length > 0
        ? (() => {
            const resolved = resolveBodyPrintProfile(doc, onlyBodyId);
            return resolved ? `profile-${resolved.profile.id}` : undefined;
          })()
        : undefined;
    const defaultProfilePlateId =
      docProfiles.length > 0
        ? `profile-${(docProfiles.find((p) => p.isDefault) ?? docProfiles[0]!).id}`
        : undefined;
    const activePlate =
      (onlyBodyProfilePlateId ? plates.find((p) => p.id === onlyBodyProfilePlateId) : undefined) ??
      (layout?.activePlateId ? plates.find((p) => p.id === layout.activePlateId) : undefined) ??
      (defaultProfilePlateId ? plates.find((p) => p.id === defaultProfilePlateId) : undefined) ??
      plates[0];
    const validPlateIds = new Set(plates.map((p) => p.id));

    const rows = browserBodyRows(doc.bodies, solids, useKernelStore.getState().generation);
    const rowMap = new Map(rows.map((row) => [row.id, row]));
    const hasSavedSelection = Boolean(
      layout?.bodies && Object.values(layout.bodies).some((b) => b.selected),
    );
    const plateAssignmentChanged =
      docProfiles.length > 0 &&
      rows.some((row) => {
        const resolved = resolveBodyPrintProfile(doc, row.id);
        const expectedPlateId = resolved ? `profile-${resolved.profile.id}` : activePlate.id;
        return layout?.bodies?.[row.id]?.plateId !== expectedPlateId;
      });
    const shouldAutoPlace = Boolean(onlyBodyId) || !hasSavedSelection || plateAssignmentChanged;
    autoOrientPendingIds = new Set<string>();

    const bodyFilamentColor = (bodyId: string): string => {
      const meta = doc.bodies[bodyId];
      if (meta?.appearance?.color) return closestFilamentColor(meta.appearance.color).color;
      return meta?.color ?? '#d8d2c8';
    };

    const bodies: PrintBody[] = rows.map((row) => {
      const saved = layout?.bodies[row.id];
      const resolvedProfile = docProfiles.length > 0 ? resolveBodyPrintProfile(doc, row.id) : null;
      const profilePlateId = resolvedProfile ? `profile-${resolvedProfile.profile.id}` : null;
      const plateId =
        profilePlateId && validPlateIds.has(profilePlateId)
          ? profilePlateId
          : saved?.plateId && validPlateIds.has(saved.plateId)
            ? saved.plateId
            : activePlate.id;
      const isNonPrinted = doc.bodies[row.id]?.printProfileId === NO_PRINT_PROFILE_ID;
      const selected = onlyBodyId
        ? row.id === onlyBodyId
        : hasSavedSelection
          ? saved?.selected === true && !isNonPrinted
          : row.visible && !isNonPrinted;
      const customQuat = bodyDocumentPrintQuaternion(doc, row.id);
      if (shouldAutoPlace && selected && !customQuat) {
        autoOrientPendingIds.add(row.id);
      }
      return {
        bodyId: row.id,
        sourceBodyId: row.id,
        plateId,
        name: row.name,
        color: bodyFilamentColor(row.id),
        visible: row.visible,
        selected,
        quaternion: customQuat ?? (shouldAutoPlace ? [0, 0, 0, 1] : (saved?.quaternion ?? [0, 0, 0, 1])),
        position: shouldAutoPlace ? [0, 0] : (saved?.position ?? [0, 0]),
        offset: [0, 0, 0],
        width: 0,
        depth: 0,
        triangles: 0,
        mirrors: saved?.mirrors ?? [],
      };
    });
    if (layout?.bodies) {
      for (const [bodyId, saved] of Object.entries(layout.bodies)) {
        if (!saved.sourceBodyId || saved.sourceBodyId === bodyId) continue;
        const sourceRow = rowMap.get(saved.sourceBodyId);
        if (!sourceRow) continue;
        const plateId =
          saved.plateId && validPlateIds.has(saved.plateId) ? saved.plateId : activePlate.id;
        bodies.push({
          bodyId,
          sourceBodyId: saved.sourceBodyId,
          plateId,
          name: saved.name ?? `${sourceRow.name} (copy)`,
          color: bodyFilamentColor(sourceRow.id),
          visible: sourceRow.visible,
          selected: saved.selected,
          quaternion: saved.quaternion,
          position: saved.position,
          offset: [0, 0, 0],
          width: 0,
          depth: 0,
          triangles: 0,
          mirrors: saved.mirrors,
        });
      }
    }
    layoutDocId = doc.id;
    const onActivePlate = bodies.filter(
      (body) => body.selected && (body.plateId ?? activePlate.id) === activePlate.id,
    ).length;
    pendingPaintRuns = {};
    if (layout?.bodies) {
      for (const [bodyId, saved] of Object.entries(layout.bodies)) {
        if (saved.paintRuns && saved.paintRuns.length > 0) {
          pendingPaintRuns[bodyId] = saved.paintRuns;
        }
      }
    }
    const restoredColors = (layout?.paintColors ?? []).map((c) => ({ ...c }));
    set({
      active: true,
      bodies,
      selectedIds: onlyBodyId
        ? [onlyBodyId]
        : (layout?.selectedIds ?? []).filter((id) => bodies.some((body) => body.bodyId === id)),
      plates,
      activePlateId: activePlate.id,
      plate: { ...activePlate.size },
      quality: layout?.quality ?? 'standard',
      format: layout?.formatChosen ? layout.format : onActivePlate > 1 ? '3mf' : 'stl',
      exportScope: 'active',
      exportPlateId: null,
      formatChosen: layout?.formatChosen ?? false,
      layOnFace: false,
      mirrorMode: false,
      mirrorFace: false,
      moveMode: false,
      paintTool: null,
      paintBrushSize: 4,
      paintBrushMode: 'draw',
      paintPlaneMode: 'all',
      paintEdgeAngle: 28,
      paintFloodExpand: 0,
      paintColors: restoredColors,
      activePaintColorId: restoredColors[0]?.id ?? null,
      pendingPaintColor: restoredColors[0]?.color ?? '#e11d48',
      paintSlots: {},
      meshOverrides: {},
      paintRev: 0,
      meshes: {},
      baseMeshes: {},
      loading: true,
      error: null,
      note: null,
      arrangePending: shouldAutoPlace,
      past: [],
      future: [],
      clipboard: [],
    });
    lastSavedLayout = layout ? serializePrintLayout(layout) : '';
    void get().loadMeshes();
  },

  close: () => {
    if (get().active) persistLayout(get());
    pendingPaintRuns = {};
    activeBrushSession = null;
    set({
      active: false,
      bodies: [],
      selectedIds: [],
      plates: defaultPlates(),
      activePlateId: DEFAULT_PLATE_ID,
      exportPlateId: null,
      layOnFace: false,
      mirrorMode: false,
      mirrorFace: false,
      moveMode: false,
      paintTool: null,
      paintColors: [],
      activePaintColorId: null,
      paintSlots: {},
      meshOverrides: {},
      paintRev: 0,
      meshes: {},
      baseMeshes: {},
      loading: false,
      error: null,
      note: null,
      arrangePending: false,
      past: [],
      future: [],
      clipboard: [],
    });
  },

  addPlate: () => {
    const state = get();
    const { id, name } = nextPlateMeta(state.plates);
    const nextPlate: PrintPlate = { id, name, size: { ...state.plate } };
    const plates = [...state.plates, nextPlate];
    set({
      ...historyOf(state),
      plates,
      activePlateId: id,
      exportPlateId: null,
      plate: { ...nextPlate.size },
      selectedIds: [],
      format: state.formatChosen ? state.format : 'stl',
      error: null,
      note: null,
    });
    return id;
  },

  renamePlate: (plateId, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const state = get();
    const existing = state.plates.find((p) => p.id === plateId);
    if (!existing || existing.name === trimmed) return;
    set({
      ...historyOf(state),
      plates: state.plates.map((p) => (p.id === plateId ? { ...p, name: trimmed } : p)),
    });
  },

  selectPlate: (plateId) => {
    const state = get();
    const found = state.plates.find((p) => p.id === plateId);
    if (!found || state.activePlateId === plateId) return;
    const onPlate = selectedCount(state.bodies, { plates: state.plates, activePlateId: plateId }, plateId);
    set({
      activePlateId: found.id,
      exportPlateId: null,
      plate: { ...found.size },
      format: state.formatChosen ? state.format : onPlate > 1 ? '3mf' : 'stl',
      error: null,
    });
  },

  removePlate: (plateId) => {
    const state = get();
    if (state.plates.length <= 1) return;
    const idx = state.plates.findIndex((p) => p.id === plateId);
    if (idx === -1) return;
    const plates = state.plates.filter((p) => p.id !== plateId);
    const nextActive =
      state.activePlateId === plateId
        ? plates[Math.max(0, idx - 1)]
        : state.plates.find((p) => p.id === state.activePlateId) ?? plates[0];
    const nextMeshes = { ...state.meshes };
    const nextSlots = { ...state.paintSlots };
    const nextOverrides = { ...state.meshOverrides };
    const removedIds = new Set<string>();
    const bodies: PrintBody[] = [];
    for (const body of state.bodies) {
      const onDeletedPlate = plateIdOf(body, state) === plateId;
      if (onDeletedPlate && isCopyBody(body)) {
        removedIds.add(body.bodyId);
        delete nextMeshes[body.bodyId];
        delete nextSlots[body.bodyId];
        delete nextOverrides[body.bodyId];
      } else if (onDeletedPlate) {
        removedIds.add(body.bodyId);
        bodies.push({ ...body, selected: false, plateId: nextActive.id });
      } else {
        bodies.push(body);
      }
    }
    const count = selectedCount(
      bodies,
      { plates, activePlateId: nextActive.id },
      nextActive.id,
    );
    set({
      ...historyOf(state),
      plates,
      activePlateId: nextActive.id,
      plate: { ...nextActive.size },
      bodies,
      selectedIds: state.selectedIds.filter((id) => !removedIds.has(id)),
      meshes: nextMeshes,
      paintSlots: nextSlots,
      meshOverrides: nextOverrides,
      paintRev: state.paintRev + 1,
      exportPlateId: state.exportPlateId === plateId ? null : state.exportPlateId,
      format: state.formatChosen ? state.format : count > 1 ? '3mf' : 'stl',
      error: null,
      note: null,
    });
  },

  selectBody: (id, additive = false, switchPlate = true) => {
    const state = get();
    if (!id) {
      set({ selectedIds: [] });
      return;
    }
    if (!additive) {
      const body = state.bodies.find((item) => item.bodyId === id);
      if (switchPlate && body && body.selected) {
        const bodyPlateId = plateIdOf(body, state);
        if (bodyPlateId !== state.activePlateId) {
          const targetPlate = state.plates.find((p) => p.id === bodyPlateId);
          if (targetPlate) {
            const count = selectedCount(
              state.bodies,
              { plates: state.plates, activePlateId: targetPlate.id },
              targetPlate.id,
            );
            set({
              selectedIds: [id],
              activePlateId: targetPlate.id,
              plate: { ...targetPlate.size },
              format: state.formatChosen ? state.format : count > 1 ? '3mf' : 'stl',
            });
            return;
          }
        }
      }
      set({ selectedIds: [id] });
      return;
    }
    set({
      selectedIds: state.selectedIds.includes(id)
        ? state.selectedIds.filter((item) => item !== id)
        : [...state.selectedIds, id],
    });
  },

  toggleBody: (id) => {
    const state = get();
    const body = state.bodies.find((item) => item.bodyId === id);
    if (!body) return;
    if (!body.selected) {
      get().placeBody(id);
      return;
    }
    if (isCopyBody(body)) {
      const bodies = state.bodies.filter((item) => item.bodyId !== id);
      const nextMeshes = { ...state.meshes };
      const nextSlots = { ...state.paintSlots };
      const nextOverrides = { ...state.meshOverrides };
      delete nextMeshes[id];
      delete nextSlots[id];
      delete nextOverrides[id];
      const count = selectedCount(bodies, state);
      set({
        ...historyOf(state),
        bodies,
        selectedIds: state.selectedIds.filter((item) => item !== id),
        meshes: nextMeshes,
        paintSlots: nextSlots,
        meshOverrides: nextOverrides,
        paintRev: state.paintRev + 1,
        format: state.formatChosen ? state.format : count > 1 ? '3mf' : 'stl',
        error: null,
        note: noteFor(bodies.filter((item) => item.selected), state.plate, state),
      });
      return;
    }
    const bodies = state.bodies.map((item) =>
      item.bodyId === id ? { ...item, selected: false } : item,
    );
    const count = selectedCount(bodies, state);
    set({
      ...historyOf(state),
      bodies,
      format: state.formatChosen ? state.format : count > 1 ? '3mf' : 'stl',
      error: null,
      note: null,
    });
  },

  placeBody: (id, plateId, target) => {
    const state = get();
    const body = state.bodies.find((item) => item.bodyId === id);
    if (!body) return;
    const targetPlateId =
      plateId && state.plates.some((p) => p.id === plateId) ? plateId : state.activePlateId;
    const targetSize = plateSizeFor(state, targetPlateId);
    const tx = target ? target[0] : targetSize.width / 2;
    const ty = target ? target[1] : targetSize.depth / 2;
    const next = placedBody(
      { ...body, selected: true, plateId: targetPlateId },
      state.meshes[id],
      body.quaternion,
      tx,
      ty,
      targetSize,
    );
    const bodies = state.bodies.map((item) => (item.bodyId === id ? next : item));
    const count = selectedCount(bodies, { ...state, activePlateId: targetPlateId }, targetPlateId);
    const needsLoad = !state.baseMeshes[sourceIdOf(body)];
    set({
      ...historyOf(state),
      bodies,
      activePlateId: targetPlateId,
      plate: { ...targetSize },
      selectedIds: [id],
      format: state.formatChosen ? state.format : count > 1 ? '3mf' : 'stl',
      error: null,
      note: offPlateNote(next, targetSize),
      ...(needsLoad ? { loading: true } : {}),
    });
    if (needsLoad) void get().loadMeshes();
  },

  placeAll: () => {
    const state = get();
    const targetPlateId = state.activePlateId;
    const targetSize = plateSizeFor(state, targetPlateId);
    const bodies = state.bodies.map((body) =>
      body.selected ? body : { ...body, selected: true, plateId: targetPlateId },
    );
    const arranged = arrangeBodies(state, bodies, targetSize, targetPlateId);
    const count = selectedCount(arranged.bodies, state, targetPlateId);
    const needsLoad = arranged.bodies.some(
      (body) => body.selected && !state.baseMeshes[sourceIdOf(body)],
    );
    set({
      ...historyOf(state),
      bodies: arranged.bodies,
      format: state.formatChosen ? state.format : count > 1 ? '3mf' : 'stl',
      error: null,
      // Without meshes there is nothing to measure yet; measure and lay out on load.
      arrangePending: arranged.bodies.some(
        (body) => body.selected && plateIdOf(body, state) === targetPlateId && !state.meshes[body.bodyId],
      ),
      note: arranged.note,
      ...(needsLoad ? { loading: true } : {}),
    });
    if (needsLoad) void get().loadMeshes();
  },

  clearPlate: (plateId) => {
    const state = get();
    const targetPlateId = plateId ?? state.activePlateId;
    const nextMeshes = { ...state.meshes };
    const nextSlots = { ...state.paintSlots };
    const nextOverrides = { ...state.meshOverrides };
    const removedIds = new Set<string>();
    const bodies: PrintBody[] = [];
    for (const body of state.bodies) {
      const onTarget = plateIdOf(body, state) === targetPlateId;
      if (onTarget && isCopyBody(body)) {
        removedIds.add(body.bodyId);
        delete nextMeshes[body.bodyId];
        delete nextSlots[body.bodyId];
        delete nextOverrides[body.bodyId];
      } else if (onTarget && body.selected) {
        removedIds.add(body.bodyId);
        bodies.push({ ...body, selected: false });
      } else {
        bodies.push(body);
      }
    }
    set({
      ...historyOf(state),
      bodies,
      selectedIds: state.selectedIds.filter((id) => !removedIds.has(id)),
      meshes: nextMeshes,
      paintSlots: nextSlots,
      meshOverrides: nextOverrides,
      paintRev: state.paintRev + 1,
      format: state.formatChosen ? state.format : 'stl',
      error: null,
      note: null,
    });
  },

  removeFromPlate: (ids) => {
    const state = get();
    const wanted = new Set(ids);
    const nextMeshes = { ...state.meshes };
    const nextSlots = { ...state.paintSlots };
    const nextOverrides = { ...state.meshOverrides };
    const removedCopies = new Set<string>();
    const bodies: PrintBody[] = [];
    for (const body of state.bodies) {
      if (wanted.has(body.bodyId) && isCopyBody(body)) {
        removedCopies.add(body.bodyId);
        delete nextMeshes[body.bodyId];
        delete nextSlots[body.bodyId];
        delete nextOverrides[body.bodyId];
      } else if (wanted.has(body.bodyId)) {
        bodies.push({ ...body, selected: false });
      } else {
        bodies.push(body);
      }
    }
    const count = selectedCount(bodies, state);
    set({
      ...historyOf(state),
      bodies,
      selectedIds: state.selectedIds.filter((id) => !removedCopies.has(id)),
      meshes: nextMeshes,
      paintSlots: nextSlots,
      meshOverrides: nextOverrides,
      paintRev: state.paintRev + 1,
      format: state.formatChosen ? state.format : count > 1 ? '3mf' : 'stl',
      error: null,
      note: noteFor(bodies.filter((body) => body.selected), state.plate, state),
    });
  },

  copyBodies: (ids) => {
    const state = get();
    const items = snapshotClipboardItems(state.bodies, ids, state);
    if (items.length === 0) return 0;
    set({ clipboard: items });
    return items.length;
  },

  pasteClipboard: (target, targetPlateId) => {
    const state = get();
    if (state.clipboard.length === 0) return [];
    const { newIds, patch } = spawnCopies(state, state.clipboard, target, targetPlateId);
    set(patch);
    return newIds;
  },

  duplicateBodies: (ids) => {
    const state = get();
    const items = snapshotClipboardItems(state.bodies, ids, state);
    if (items.length === 0) return [];
    const first = state.bodies.find((b) => b.bodyId === items[0]?.sourceBodyId || ids.includes(b.bodyId));
    const plateId = first ? plateIdOf(first, state) : state.activePlateId;
    const { newIds, patch } = spawnCopies(state, items, undefined, plateId);
    set(patch);
    return newIds;
  },

  moveBody: (id, x, y, plateId) => {
    const state = get();
    const body = state.bodies.find((item) => item.bodyId === id);
    if (!body) return;
    const targetPlateId =
      plateId && state.plates.some((p) => p.id === plateId)
        ? plateId
        : plateIdOf(body, state);
    const targetSize = plateSizeFor(state, targetPlateId);
    const next = placedBody(
      { ...body, plateId: targetPlateId },
      state.meshes[id],
      body.quaternion,
      x,
      y,
      targetSize,
    );
    const bodies = state.bodies.map((item) => (item.bodyId === id ? next : item));
    const count = selectedCount(bodies, { ...state, activePlateId: targetPlateId }, targetPlateId);
    set({
      ...historyOf(state),
      bodies,
      activePlateId: targetPlateId,
      plate: { ...targetSize },
      format: state.formatChosen ? state.format : count > 1 ? '3mf' : 'stl',
      note: offPlateNote(next, targetSize),
    });
  },

  moveBodies: (ids, dx, dy) => {
    const state = get();
    const wanted = new Set(ids);
    const bodies = state.bodies.map((body) =>
      wanted.has(body.bodyId)
        ? placedBody(
            body,
            state.meshes[body.bodyId],
            body.quaternion,
            body.position[0] + dx,
            body.position[1] + dy,
            plateSizeFor(state, plateIdOf(body, state)),
          )
        : body,
    );
    set({
      ...historyOf(state),
      bodies,
      note: noteFor(bodies.filter((body) => wanted.has(body.bodyId)), state.plate, state),
    });
  },

  startLayOnFace: () =>
    set({
      layOnFace: true,
      moveMode: false,
      mirrorMode: false,
      mirrorFace: false,
      paintTool: null,
      error: null,
    }),
  cancelLayOnFace: () => set({ layOnFace: false }),
  setMoveMode: (moveMode) =>
    set({
      moveMode,
      layOnFace: moveMode ? false : get().layOnFace,
      mirrorMode: moveMode ? false : get().mirrorMode,
      mirrorFace: moveMode ? false : get().mirrorFace,
      paintTool: moveMode ? null : get().paintTool,
    }),

  layBodyOnFace: (id, worldNormal) => {
    const state = get();
    const body = state.bodies.find((item) => item.bodyId === id);
    const mesh = state.meshes[id];
    if (!body || !mesh) return;
    const targetSize = plateSizeFor(state, plateIdOf(body, state));
    const q = layFlatQuaternion(
      quaternionFromTuple(body.quaternion),
      new THREE.Vector3(worldNormal[0], worldNormal[1], worldNormal[2]),
    );
    const next = placedBody(
      { ...body, quaternion: quaternionToTuple(q) },
      mesh,
      quaternionToTuple(q),
      body.position[0],
      body.position[1],
      targetSize,
    );
    set({
      ...historyOf(state),
      layOnFace: false,
      bodies: state.bodies.map((item) => (item.bodyId === id ? next : item)),
      note: offPlateNote(next, targetSize),
    });
  },

  rotateBodies: (ids, axis, degrees, pivot) => {
    const state = get();
    const wanted = new Set(ids);
    const group = ids.length > 1;
    const rad = (degrees * Math.PI) / 180;
    const delta = new THREE.Quaternion().setFromAxisAngle(axisVector(axis), rad);
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const bodies = state.bodies.map((body) => {
      if (!wanted.has(body.bodyId)) return body;
      const targetSize = plateSizeFor(state, plateIdOf(body, state));
      const q = delta.clone().multiply(quaternionFromTuple(body.quaternion));
      let x = body.position[0];
      let y = body.position[1];
      // A group turn about Z spins the arrangement; the other axes tip each part.
      if (axis === 'z' && group && pivot) {
        const dx = x - pivot[0];
        const dy = y - pivot[1];
        x = pivot[0] + dx * cos - dy * sin;
        y = pivot[1] + dx * sin + dy * cos;
      }
      return placedBody(body, state.meshes[body.bodyId], quaternionToTuple(q), x, y, targetSize);
    });
    set({
      ...historyOf(state),
      bodies,
      note: noteFor(bodies.filter((body) => wanted.has(body.bodyId)), state.plate, state),
      error: null,
    });
  },

  rotateBody: (id, axis, degrees) => get().rotateBodies([id], axis, degrees),

  setBodyEuler: (id, rx, ry, rz) => {
    const state = get();
    const body = state.bodies.find((item) => item.bodyId === id);
    if (!body) return;
    const targetSize = plateSizeFor(state, plateIdOf(body, state));
    const q = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        (rx * Math.PI) / 180,
        (ry * Math.PI) / 180,
        (rz * Math.PI) / 180,
        'XYZ',
      ),
    );
    const next = placedBody(
      body,
      state.meshes[id],
      quaternionToTuple(q),
      body.position[0],
      body.position[1],
      targetSize,
    );
    set({
      ...historyOf(state),
      bodies: state.bodies.map((item) => (item.bodyId === id ? next : item)),
      note: offPlateNote(next, targetSize),
      error: null,
    });
  },

  resetBodies: (ids) => {
    const state = get();
    const wanted = new Set(ids);
    const single = ids.length === 1;
    const bodies = state.bodies.map((body) => {
      if (!wanted.has(body.bodyId)) return body;
      const targetSize = plateSizeFor(state, plateIdOf(body, state));
      return placedBody(
        body,
        state.meshes[body.bodyId],
        [0, 0, 0, 1],
        single ? targetSize.width / 2 : body.position[0],
        single ? targetSize.depth / 2 : body.position[1],
        targetSize,
      );
    });
    set({ ...historyOf(state), bodies, error: null, note: noteFor(bodies.filter((b) => b.selected), state.plate, state) });
  },

  resetBody: (id) => get().resetBodies([id]),

  mirrorBodies: (ids, axis) => {
    const state = get();
    const wanted = new Set(ids);
    const normal = axisVector(axis);
    let meshes = state.meshes;
    const meshOverrides = { ...state.meshOverrides };
    const bodies = state.bodies.map((body) => {
      if (!wanted.has(body.bodyId)) return body;
      const base = state.baseMeshes[body.bodyId] ?? findBaseMesh(state, sourceIdOf(body));
      const current = state.meshes[body.bodyId];
      if (!base || !current) return body;
      // The plane is in the space the current (possibly mirrored) mesh lives in.
      const centre = meshCentre(current);
      const plane: MirrorPlane = [
        normal.x,
        normal.y,
        normal.z,
        normal.x * centre[0] + normal.y * centre[1] + normal.z * centre[2],
      ];
      const planes = [...body.mirrors, plane];
      const overridden = state.meshOverrides[body.bodyId];
      const effective = overridden ? mirrorMesh(overridden, [plane]) : mirrorMesh(base, planes);
      if (overridden) meshOverrides[body.bodyId] = effective;
      meshes = { ...meshes, [body.bodyId]: effective };
      const targetSize = plateSizeFor(state, plateIdOf(body, state));
      const next = placedBody(
        body,
        effective,
        body.quaternion,
        body.position[0],
        body.position[1],
        targetSize,
      );
      return { ...next, mirrors: planes };
    });
    set({
      ...historyOf(state),
      bodies,
      meshes,
      meshOverrides,
      error: null,
      note: noteFor(bodies.filter((body) => wanted.has(body.bodyId)), state.plate, state),
    });
  },

  mirrorBodyByFace: (id, worldNormal) => {
    const state = get();
    const body = state.bodies.find((item) => item.bodyId === id);
    const base = state.baseMeshes[id] ?? (body ? findBaseMesh(state, sourceIdOf(body)) : undefined);
    const current = state.meshes[id];
    if (!body || !base || !current) return;
    const inverse = quaternionFromTuple(body.quaternion).invert();
    const normal = new THREE.Vector3(...worldNormal).applyQuaternion(inverse).normalize();
    // The face supplies the direction; the plane runs through the part's centre so
    // the mirror happens in place instead of reflecting it across its own surface.
    const centre = meshCentre(current);
    const plane: MirrorPlane = [
      normal.x,
      normal.y,
      normal.z,
      normal.x * centre[0] + normal.y * centre[1] + normal.z * centre[2],
    ];
    const planes = [...body.mirrors, plane];
    const overridden = state.meshOverrides[id];
    const effective = overridden ? mirrorMesh(overridden, [plane]) : mirrorMesh(base, planes);
    const meshOverrides = overridden
      ? { ...state.meshOverrides, [id]: effective }
      : state.meshOverrides;
    const targetSize = plateSizeFor(state, plateIdOf(body, state));
    const next = placedBody(
      { ...body, mirrors: planes },
      effective,
      body.quaternion,
      body.position[0],
      body.position[1],
      targetSize,
    );
    set({
      ...historyOf(state),
      bodies: state.bodies.map((item) => (item.bodyId === id ? next : item)),
      meshes: { ...state.meshes, [id]: effective },
      meshOverrides,
      mirrorFace: false,
      mirrorMode: false,
      error: null,
      note: offPlateNote(next, targetSize),
    });
  },

  setMirrorMode: (on) =>
    set({
      mirrorMode: on,
      mirrorFace: false,
      moveMode: false,
      layOnFace: false,
      paintTool: on ? null : get().paintTool,
      error: null,
    }),
  startMirrorFace: () =>
    set({
      mirrorMode: true,
      mirrorFace: true,
      moveMode: false,
      layOnFace: false,
      paintTool: null,
      error: null,
    }),
  cancelMirrorFace: () => set({ mirrorFace: false }),

  undo: () => {
    const state = get();
    const entry = state.past[state.past.length - 1];
    if (!entry) return;
    set({
      ...entry,
      past: state.past.slice(0, -1),
      future: [snapshotOf(state), ...state.future].slice(0, 60),
      note: null,
      error: null,
      layOnFace: false,
      mirrorFace: false,
      paintRev: state.paintRev + 1,
    });
    // Restore the geometry for the restored mirrors / brush refinements, at current tessellation.
    const meshes = effectiveMeshes(get().bodies, get().baseMeshes, get().meshOverrides);
    set({ meshes });
    const bodies = replaceAll(get());
    const after = get();
    set({ bodies, note: noteFor(bodies.filter((b) => b.selected), after.plate, after) });
  },

  redo: () => {
    const state = get();
    const entry = state.future[0];
    if (!entry) return;
    set({
      ...entry,
      past: [...state.past, snapshotOf(state)].slice(-60),
      future: state.future.slice(1),
      note: null,
      error: null,
      layOnFace: false,
      mirrorFace: false,
      paintRev: state.paintRev + 1,
    });
    const meshes = effectiveMeshes(get().bodies, get().baseMeshes, get().meshOverrides);
    set({ meshes });
    const bodies = replaceAll(get());
    const after = get();
    set({ bodies, note: noteFor(bodies.filter((b) => b.selected), after.plate, after) });
  },

  arrange: (plateId, opts) => {
    const state = get();
    const targetPlateId = plateId ?? state.activePlateId;
    const targetSize = plateSizeFor(state, targetPlateId);
    const arranged = arrangeBodies(state, state.bodies, targetSize, targetPlateId, Boolean(opts?.autoOrient));
    set({ ...historyOf(state), bodies: arranged.bodies, note: arranged.note });
  },

  setPlate: (patch) => {
    const state = get();
    const plate = { ...state.plate, ...patch };
    const plates = state.plates.map((entry) =>
      entry.id === state.activePlateId ? { ...entry, size: { ...plate } } : entry,
    );
    const arranged = arrangeBodies(state, state.bodies, plate, state.activePlateId);
    set({
      ...historyOf(state),
      plate,
      plates,
      bodies: arranged.bodies,
      note: arranged.note,
    });
  },

  setQuality: (quality) => {
    if (get().quality === quality) return;
    // New tessellation: old snapshots & triangle paint indices belonged to the old mesh.
    set({
      quality,
      meshes: {},
      meshOverrides: {},
      paintSlots: {},
      paintRev: get().paintRev + 1,
      loading: true,
      error: null,
      past: [],
      future: [],
    });
    void get().loadMeshes();
  },

  setFormat: (format) => {
    const state = get();
    set({
      ...historyOf(state),
      format,
      formatChosen: true,
      exportScope: format === 'stl' && state.plates.length > 1 ? 'active' : state.exportScope,
    });
  },

  setExportScope: (exportScope, plateId) => {
    const state = get();
    const nextPlateId = exportScope === 'all' ? null : plateId === undefined ? state.exportPlateId : plateId;
    if (exportScope === 'all' && state.format === 'stl') {
      set({ exportScope, exportPlateId: null, format: '3mf', formatChosen: true });
      return;
    }
    set({ exportScope, exportPlateId: nextPlateId });
  },

  setPaintTool: (paintTool) =>
    set((state) => ({
      paintTool,
      ...(paintTool
        ? {
            selectedIds: [],
            moveMode: false,
            layOnFace: false,
            mirrorMode: false,
            mirrorFace: false,
            error: null,
          }
        : {}),
      ...(paintTool && !state.activePaintColorId && state.paintColors.length > 0
        ? { activePaintColorId: state.paintColors[0].id }
        : {}),
    })),

  setPaintBrushSize: (mm) =>
    set({ paintBrushSize: Math.max(0.5, Math.min(40, Number.isFinite(mm) ? mm : 4)) }),

  setPaintBrushMode: (paintBrushMode) => set({ paintBrushMode }),

  setPaintPlaneMode: (paintPlaneMode) => set({ paintPlaneMode }),

  setPaintEdgeAngle: (deg) =>
    set({ paintEdgeAngle: Math.max(1, Math.min(89, Number.isFinite(deg) ? deg : 28)) }),

  setPaintFloodExpand: (steps) =>
    set({ paintFloodExpand: Math.max(0, Math.min(5, Math.round(Number.isFinite(steps) ? steps : 0))) }),

  setPendingPaintColor: (hex) => {
    const normalized = normalizeHexColor(hex, '#e11d48');
    set({ pendingPaintColor: normalized, activePaintColorId: null });
  },

  selectSavedPaintColor: (id) => {
    const state = get();
    const found = state.paintColors.find((c) => c.id === id);
    if (!found) return;
    set({
      activePaintColorId: found.id,
      pendingPaintColor: found.color,
      paintTool:
        state.paintTool === 'erase' || state.paintTool === 'eyedropper'
          ? 'fill'
          : state.paintTool,
    });
  },

  addSavedPaintColor: (hex, name) => {
    const state = get();
    const normalized = normalizeHexColor(hex, '#e11d48');
    const existing = state.paintColors.find((c) => c.color.toLowerCase() === normalized);
    if (existing) {
      set({ activePaintColorId: existing.id, pendingPaintColor: existing.color });
      return existing.id;
    }
    const usedIds = new Set(state.paintColors.map((c) => c.id));
    const id = nextPaintColorId(usedIds);
    const entry: PrintPaintColor = {
      id,
      name: (name && name.trim()) || `Color ${state.paintColors.length + 1}`,
      color: normalized,
    };
    set({
      ...historyOf(state),
      paintColors: [...state.paintColors, entry],
      activePaintColorId: id,
      pendingPaintColor: normalized,
      paintRev: state.paintRev + 1,
    });
    return id;
  },

  updateSavedPaintColor: (id, hex, name) => {
    const state = get();
    const normalized = normalizeHexColor(hex, '#e11d48');
    const existing = state.paintColors.find((c) => c.id === id);
    if (!existing) return;
    const nextName = name !== undefined ? name.trim() || existing.name : existing.name;
    if (existing.color === normalized && existing.name === nextName) return;
    set({
      ...historyOf(state),
      paintColors: state.paintColors.map((c) =>
        c.id === id ? { ...c, color: normalized, name: nextName } : c,
      ),
      ...(state.activePaintColorId === id ? { pendingPaintColor: normalized } : {}),
      paintRev: state.paintRev + 1,
    });
  },

  removeSavedPaintColor: (id) => {
    const state = get();
    const idx = state.paintColors.findIndex((c) => c.id === id);
    if (idx === -1) return;
    const removedSlot = idx + 1;
    const nextColors = state.paintColors.filter((c) => c.id !== id);
    const nextSlots: Record<string, Uint16Array> = {};
    for (const [bodyId, arr] of Object.entries(state.paintSlots)) {
      const remapped = new Uint16Array(arr.length);
      let anyLeft = false;
      for (let i = 0; i < arr.length; i += 1) {
        const s = arr[i];
        if (s === removedSlot) remapped[i] = 0;
        else if (s > removedSlot) {
          remapped[i] = s - 1;
          anyLeft = true;
        } else {
          remapped[i] = s;
          if (s > 0) anyLeft = true;
        }
      }
      if (anyLeft) nextSlots[bodyId] = remapped;
    }
    const nextActiveId =
      state.activePaintColorId === id
        ? nextColors[Math.min(idx, nextColors.length - 1)]?.id ?? null
        : state.activePaintColorId;
    set({
      ...historyOf(state),
      paintColors: nextColors,
      paintSlots: nextSlots,
      activePaintColorId: nextActiveId,
      paintRev: state.paintRev + 1,
    });
  },

  pickTriangleColor: (bodyId, triangleIndex) => {
    const state = get();
    const slot = state.paintSlots[bodyId]?.[triangleIndex] ?? 0;
    if (slot > 0 && slot <= state.paintColors.length) {
      const chosen = state.paintColors[slot - 1];
      set({
        activePaintColorId: chosen.id,
        pendingPaintColor: chosen.color,
      });
      return;
    }
    const body = state.bodies.find((b) => b.bodyId === bodyId);
    if (body) {
      const id = get().addSavedPaintColor(body.color, body.name);
      set({ activePaintColorId: id, pendingPaintColor: normalizeHexColor(body.color) });
    }
  },

  floodPaintBody: (bodyId, startTri, erase = false) => {
    const state = get();
    const mesh = state.meshes[bodyId];
    if (!mesh) return 0;
    const triCount = Math.floor(mesh.indices.length / 3);
    if (startTri < 0 || startTri >= triCount) return 0;
    const prevSlots = state.paintSlots[bodyId];
    const tris = floodFillTriangles(
      mesh.positions,
      mesh.indices,
      startTri,
      state.paintEdgeAngle,
      prevSlots,
      undefined,
      undefined,
      state.paintFloodExpand,
    );
    if (tris.length === 0) return 0;
    const ensured = erase ? null : ensureActiveColorSlot(state);
    const targetSlot = ensured ? ensured.slot : 0;
    const nextArr = prevSlots ? Uint16Array.from(prevSlots) : new Uint16Array(triCount);
    let dirty = false;
    for (const t of tris) {
      if (nextArr[t] !== targetSlot) {
        nextArr[t] = targetSlot;
        dirty = true;
      }
    }
    if (!dirty) return 0;
    set({
      ...historyOf(state),
      ...(ensured
        ? {
            paintColors: ensured.paintColors,
            activePaintColorId: ensured.activePaintColorId,
            pendingPaintColor: ensured.paintColors[ensured.slot - 1].color,
          }
        : {}),
      paintSlots: { ...state.paintSlots, [bodyId]: nextArr },
      paintRev: state.paintRev + 1,
      format: !state.formatChosen && targetSlot > 0 ? '3mf' : state.format,
    });
    return tris.length;
  },

  planePaintBody: (bodyId, startTri, erase = false) => {
    const state = get();
    const mesh = state.meshes[bodyId];
    if (!mesh) return 0;
    const triCount = Math.floor(mesh.indices.length / 3);
    if (startTri < 0 || startTri >= triCount) return 0;
    const prevSlots = state.paintSlots[bodyId];
    const tris = findSamePlaneTriangles(mesh.positions, mesh.indices, startTri, {
      currentSlots: prevSlots,
    });
    if (tris.length === 0) return 0;
    const ensured = erase ? null : ensureActiveColorSlot(state);
    const targetSlot = ensured ? ensured.slot : 0;
    const nextArr = prevSlots ? Uint16Array.from(prevSlots) : new Uint16Array(triCount);
    let dirty = false;
    for (const t of tris) {
      if (nextArr[t] !== targetSlot) {
        nextArr[t] = targetSlot;
        dirty = true;
      }
    }
    if (!dirty) return 0;
    set({
      ...historyOf(state),
      ...(ensured
        ? {
            paintColors: ensured.paintColors,
            activePaintColorId: ensured.activePaintColorId,
            pendingPaintColor: ensured.paintColors[ensured.slot - 1].color,
          }
        : {}),
      paintSlots: { ...state.paintSlots, [bodyId]: nextArr },
      paintRev: state.paintRev + 1,
      format: !state.formatChosen && targetSlot > 0 ? '3mf' : state.format,
    });
    return tris.length;
  },

  beginPlaneSweep: () => {
    set({ ...historyOf(get()) });
  },

  planeSweepStep: (bodyId, startTri, lockedPlane, erase = false) => {
    const state = get();
    const mesh = state.meshes[bodyId];
    if (!mesh) return 0;
    const triCount = Math.floor(mesh.indices.length / 3);
    if (startTri < 0 || startTri >= triCount) return 0;
    const prevSlots = state.paintSlots[bodyId];
    const ensured = erase ? null : ensureActiveColorSlot(state);
    const targetSlot = ensured ? ensured.slot : 0;
    if ((prevSlots?.[startTri] ?? 0) === targetSlot) return 0;
    const tris = floodFillTrianglesOnPlane(mesh.positions, mesh.indices, startTri, lockedPlane, {
      currentSlots: prevSlots,
    });
    if (tris.length === 0) return 0;
    const nextArr = prevSlots ? Uint16Array.from(prevSlots) : new Uint16Array(triCount);
    let dirty = false;
    for (const t of tris) {
      if (nextArr[t] !== targetSlot) {
        nextArr[t] = targetSlot;
        dirty = true;
      }
    }
    if (!dirty) return 0;
    set({
      ...(ensured
        ? {
            paintColors: ensured.paintColors,
            activePaintColorId: ensured.activePaintColorId,
            pendingPaintColor: ensured.paintColors[ensured.slot - 1].color,
          }
        : {}),
      paintSlots: { ...state.paintSlots, [bodyId]: nextArr },
      paintRev: state.paintRev + 1,
      format: !state.formatChosen && targetSlot > 0 ? '3mf' : state.format,
    });
    return tris.length;
  },

  beginBrushStroke: (bodyId) => {
    const state = get();
    activeBrushSession =
      bodyId && state.meshes[bodyId]
        ? createBrushSession(state.meshes[bodyId], state.paintSlots[bodyId])
        : null;
    set({ ...historyOf(state) });
  },

  paintBrushStep: (bodyId, dabs, erase = false) => {
    const state = get();
    const mesh = state.meshes[bodyId];
    if (!mesh || dabs.length === 0) return false;
    const ensured = erase ? null : ensureActiveColorSlot(state);
    const targetSlot = ensured ? ensured.slot : 0;
    const radius = Math.max(state.paintBrushSize / 2, 0.15);
    const subdivide = state.paintBrushMode === 'draw';
    let session = activeBrushSession;
    if (!session || session.bodyId !== bodyId) {
      session = createBrushSession(mesh, state.paintSlots[bodyId]);
      if (activeBrushSession !== null || state.paintTool === 'brush' || state.paintTool === 'erase') {
        activeBrushSession = session;
      }
    }
    const result = stepBrushSession(session, dabs, radius, targetSlot, { subdivide });
    if (!result.changed) return false;
    const nextMeshes = result.mesh
      ? { ...state.meshes, [bodyId]: result.mesh }
      : state.meshes;
    const nextOverrides = result.mesh
      ? { ...state.meshOverrides, [bodyId]: result.mesh }
      : state.meshOverrides;
    const nextTriCount = result.paintSlots.length;
    const nextBodies = result.mesh
      ? state.bodies.map((b) => (b.bodyId === bodyId ? { ...b, triangles: nextTriCount } : b))
      : state.bodies;
    set({
      ...(ensured
        ? {
            paintColors: ensured.paintColors,
            activePaintColorId: ensured.activePaintColorId,
            pendingPaintColor: ensured.paintColors[ensured.slot - 1].color,
          }
        : {}),
      meshes: nextMeshes,
      meshOverrides: nextOverrides,
      bodies: nextBodies,
      paintSlots: { ...state.paintSlots, [bodyId]: result.paintSlots },
      paintRev: state.paintRev + 1,
      format: !state.formatChosen && targetSlot > 0 ? '3mf' : state.format,
    });
    return true;
  },

  endBrushStroke: () => {
    activeBrushSession = null;
  },

  applyBrushDabs: (bodyId, dabs, erase = false) => {
    const state = get();
    const mesh = state.meshes[bodyId];
    if (!mesh || dabs.length === 0) return false;
    get().beginBrushStroke();
    const ensured = erase ? null : ensureActiveColorSlot(state);
    const targetSlot = ensured ? ensured.slot : 0;
    const radius = Math.max(state.paintBrushSize / 2, 0.15);
    const result = applyBrushDabsToMesh(mesh, state.paintSlots[bodyId], dabs, radius, targetSlot, {
      subdivide: state.paintBrushMode === 'draw',
    });
    if (!result.changed) {
      const after = get();
      if (after.past.length > 0) set({ past: after.past.slice(0, -1) });
      return false;
    }
    const nextMeshes = result.subdivided
      ? { ...state.meshes, [bodyId]: result.mesh }
      : state.meshes;
    const nextOverrides = result.subdivided
      ? { ...state.meshOverrides, [bodyId]: result.mesh }
      : state.meshOverrides;
    const nextTriCount = result.paintSlots.length;
    const nextBodies = result.subdivided
      ? state.bodies.map((b) => (b.bodyId === bodyId ? { ...b, triangles: nextTriCount } : b))
      : state.bodies;
    set({
      ...(ensured
        ? {
            paintColors: ensured.paintColors,
            activePaintColorId: ensured.activePaintColorId,
            pendingPaintColor: ensured.paintColors[ensured.slot - 1].color,
          }
        : {}),
      meshes: nextMeshes,
      meshOverrides: nextOverrides,
      bodies: nextBodies,
      paintSlots: { ...state.paintSlots, [bodyId]: result.paintSlots },
      paintRev: state.paintRev + 1,
      format: !state.formatChosen && targetSlot > 0 ? '3mf' : state.format,
    });
    return true;
  },

  fillWholeBody: (bodyId, erase = false) => {
    const state = get();
    const mesh = state.meshes[bodyId];
    if (!mesh) return;
    if (erase) {
      get().clearBodyPaint(bodyId);
      return;
    }
    const triCount = Math.floor(mesh.indices.length / 3);
    const ensured = ensureActiveColorSlot(state);
    const targetSlot = ensured.slot;
    const nextArr = new Uint16Array(triCount);
    nextArr.fill(targetSlot);
    set({
      ...historyOf(state),
      paintColors: ensured.paintColors,
      activePaintColorId: ensured.activePaintColorId,
      pendingPaintColor: ensured.paintColors[ensured.slot - 1].color,
      paintSlots: { ...state.paintSlots, [bodyId]: nextArr },
      paintRev: state.paintRev + 1,
      format: !state.formatChosen && targetSlot > 0 ? '3mf' : state.format,
    });
  },

  fillPlateBodies: (erase = false) => {
    const state = get();
    const onPlate = state.bodies.filter(
      (body) =>
        body.selected &&
        plateIdOf(body, state) === state.activePlateId &&
        state.meshes[body.bodyId],
    );
    if (onPlate.length === 0) return;
    if (erase) {
      const nextSlots = { ...state.paintSlots };
      const nextOverrides = { ...state.meshOverrides };
      let hadOverride = false;
      for (const body of onPlate) {
        delete nextSlots[body.bodyId];
        if (nextOverrides[body.bodyId]) {
          delete nextOverrides[body.bodyId];
          hadOverride = true;
        }
      }
      const nextMeshes = hadOverride
        ? effectiveMeshes(state.bodies, state.baseMeshes, nextOverrides)
        : state.meshes;
      set({
        ...historyOf(state),
        paintSlots: nextSlots,
        meshOverrides: nextOverrides,
        meshes: nextMeshes,
        paintRev: state.paintRev + 1,
      });
      return;
    }
    const ensured = ensureActiveColorSlot(state);
    const targetSlot = ensured.slot;
    const nextSlots = { ...state.paintSlots };
    for (const body of onPlate) {
      const triCount = Math.floor(state.meshes[body.bodyId].indices.length / 3);
      const nextArr = new Uint16Array(triCount);
      nextArr.fill(targetSlot);
      nextSlots[body.bodyId] = nextArr;
    }
    set({
      ...historyOf(state),
      paintColors: ensured.paintColors,
      activePaintColorId: ensured.activePaintColorId,
      pendingPaintColor: ensured.paintColors[ensured.slot - 1].color,
      paintSlots: nextSlots,
      paintRev: state.paintRev + 1,
      format: !state.formatChosen && targetSlot > 0 ? '3mf' : state.format,
    });
  },

  clearBodyPaint: (bodyId) => {
    const state = get();
    if (bodyId) {
      const nextSlots = { ...state.paintSlots };
      delete nextSlots[bodyId];
      const nextOverrides = { ...state.meshOverrides };
      const hadOverride = Boolean(nextOverrides[bodyId]);
      delete nextOverrides[bodyId];
      const nextMeshes = hadOverride
        ? effectiveMeshes(state.bodies, state.baseMeshes, nextOverrides)
        : state.meshes;
      set({
        ...historyOf(state),
        paintSlots: nextSlots,
        meshOverrides: nextOverrides,
        meshes: nextMeshes,
        paintRev: state.paintRev + 1,
      });
      return;
    }
    const hadOverrides = Object.keys(state.meshOverrides).length > 0;
    const nextMeshes = hadOverrides
      ? effectiveMeshes(state.bodies, state.baseMeshes, {})
      : state.meshes;
    set({
      ...historyOf(state),
      paintSlots: {},
      meshOverrides: {},
      meshes: nextMeshes,
      paintRev: state.paintRev + 1,
    });
  },

  exportPlate: async (overridePlateId) => {
    const state = get();
    if (state.loading) return;
    const doc = useDocumentStore.getState().document;
    const multiAll =
      !overridePlateId &&
      state.format === '3mf' &&
      state.exportScope === 'all' &&
      state.plates.length > 1;
    const hasAnyPaint = (list: PrintBody[]) =>
      list.some((body) => state.paintSlots[body.bodyId]?.some((slot) => slot > 0));
    const buildPalette = (list: PrintBody[]) => {
      const filamentColors: string[] = [];
      const slotByHex = new Map<string, number>();
      const registerHex = (rawHex: string): number => {
        const hex = normalizeHexColor(rawHex, '#d8d2c8');
        const existing = slotByHex.get(hex);
        if (existing) return existing;
        const next = filamentColors.length + 1;
        filamentColors.push(hex);
        slotByHex.set(hex, next);
        return next;
      };
      const extruderByBodyId = new Map<string, number>();
      for (const body of list) {
        extruderByBodyId.set(body.bodyId, registerHex(body.color || '#d8d2c8'));
      }
      const paintExtruders =
        hasAnyPaint(list) && state.paintColors.length > 0
          ? state.paintColors.map((swatch) => registerHex(swatch.color))
          : undefined;
      return { filamentColors, extruderByBodyId, paintExtruders };
    };
    const buildExportStem = (list: readonly { name: string }[], plateName?: string) => {
      const fallback = sanitizeFileName(doc.name, 'part');
      if (list.length === 1) {
        return sanitizeFileName(list[0].name, fallback);
      }
      if (list.length === 2) {
        return `${sanitizeFileName(list[0].name, 'part')}_${sanitizeFileName(list[1].name, 'part')}`;
      }
      if (plateName && !/^Plate \d+$/i.test(plateName.trim())) {
        return sanitizeFileName(plateName, fallback);
      }
      return `${sanitizeFileName(list[0].name, fallback)}+${list.length - 1}`;
    };
    const toThreeMfObject = (
      body: PrintBody,
      pSize: PlateSize,
      palette?: ReturnType<typeof buildPalette>,
    ): ThreeMfObject => {
      const mesh = state.meshes[body.bodyId];
      const positions = transformPositions(
        mesh.positions,
        quaternionFromTuple(body.quaternion),
        body.offset[0] - pSize.width / 2,
        body.offset[1] - pSize.depth / 2,
        body.offset[2],
      );
      const slots = state.paintSlots[body.bodyId];
      const hasSlots = Boolean(slots && slots.some((s) => s > 0));
      const extruder = palette?.extruderByBodyId.get(body.bodyId);
      return {
        name: body.name,
        positions,
        indices: mesh.indices,
        ...(extruder ? { extruder } : {}),
        ...(hasSlots ? { paintSlots: slots } : {}),
        ...(hasSlots && palette?.paintExtruders ? { paintExtruders: palette.paintExtruders } : {}),
      };
    };

    if (multiAll) {
      const zipFiles: { name: string; data: Uint8Array }[] = [];
      const usedNames = new Set<string>();
      let totalBodies = 0;
      for (let i = 0; i < state.plates.length; i += 1) {
        const p = state.plates[i];
        const pSize = plateSizeFor(state, p.id);
        const pBodies = state.bodies.filter(
          (body) => body.selected && plateIdOf(body, state) === p.id && state.meshes[body.bodyId],
        );
        if (pBodies.length === 0) continue;
        totalBodies += pBodies.length;
        const platePalette = buildPalette(pBodies);
        const plateObjects = pBodies.map((body) => toThreeMfObject(body, pSize, platePalette));
        const plate3mf = exportPlatesTo3mf(
          [
            {
              name: p.name,
              size: { width: pSize.width, depth: pSize.depth, height: pSize.height },
              objects: plateObjects,
            },
          ],
          p.name || doc.name,
          { filamentColors: platePalette.filamentColors },
        );
        const baseName = sanitizeFileName(p.name, `Plate_${i + 1}`);
        let entryName = `${baseName}.3mf`;
        let suffix = 2;
        while (usedNames.has(entryName.toLowerCase())) {
          entryName = `${baseName}_${suffix}.3mf`;
          suffix += 1;
        }
        usedNames.add(entryName.toLowerCase());
        zipFiles.push({ name: entryName, data: plate3mf });
      }
      if (zipFiles.length === 0) {
        set({ error: 'Put at least one body on a plate first.' });
        return;
      }
      const stem = `${sanitizeFileName(doc.name, 'plates')}_plates`;
      try {
        const bytes = zipStore(zipFiles);
        downloadBytes(bytes, `${stem}.zip`, 'application/zip');
        useToastStore
          .getState()
          .show(
            `Exported ${totalBodies} ${totalBodies === 1 ? 'body' : 'bodies'} across ${zipFiles.length} ${zipFiles.length === 1 ? 'plate' : 'plates'} as ZIP of 3MFs`,
          );
        set({ error: null });
      } catch (err) {
        set({ error: messageOf(err) });
      }
      return;
    }

    const targetPlateId =
      overridePlateId && state.plates.some((p) => p.id === overridePlateId)
        ? overridePlateId
        : state.exportPlateId && state.plates.some((p) => p.id === state.exportPlateId)
          ? state.exportPlateId
          : state.activePlateId;
    const selected = state.bodies.filter(
      (body) =>
        body.selected &&
        plateIdOf(body, state) === targetPlateId &&
        state.meshes[body.bodyId],
    );
    if (selected.length === 0) {
      set({ error: 'Put at least one body on this plate first.' });
      return;
    }
    const targetPlate = state.plates.find((p) => p.id === targetPlateId);
    const stem = buildExportStem(selected, targetPlate?.name);
    const targetSize = plateSizeFor(state, targetPlateId);
    const palette = buildPalette(selected);
    const objects = selected.map((body) => toThreeMfObject(body, targetSize, palette));
    try {
      if (state.format === '3mf') {
        const bytes = exportPlatesTo3mf(
          [
            {
              name: targetPlate?.name ?? 'Plate 1',
              size: { width: targetSize.width, depth: targetSize.depth, height: targetSize.height },
              objects,
            },
          ],
          doc.name,
          { filamentColors: palette.filamentColors, includePlateConfig: true },
        );
        downloadBytes(bytes, `${stem}.3mf`, 'model/3mf');
        useToastStore
          .getState()
          .show(`Exported ${objects.length} ${objects.length === 1 ? 'body' : 'bodies'} as 3MF`);
      } else {
        const bytes = exportMeshBuffersToBinaryStl(objects);
        downloadBytes(bytes, `${stem}.stl`, 'model/stl');
        useToastStore.getState().show('Exported the plate as STL');
      }
      set({ error: null });
    } catch (err) {
      set({ error: messageOf(err) });
    }
  },

  /** Load the plate meshes at the current quality (selected bodies only; hidden bodies load on demand). */
  loadMeshes: async () => {
    const doc = useDocumentStore.getState().document;
    const selectedBodies = get().bodies.filter((b) => b.selected);
    const sourceIds = Array.from(
      new Set((selectedBodies.length > 0 ? selectedBodies : get().bodies).map(sourceIdOf)),
    );
    if (sourceIds.length === 0) {
      set({ loading: false, error: null });
      return;
    }
    const quality = get().quality;
    const seq = ++loadSeq;
    const apply = (list: PrintMesh[]) => {
      const bySource: Record<string, PrintMesh> = { ...get().baseMeshes };
      for (const mesh of list) bySource[mesh.bodyId] = mesh;
      const base: Record<string, PrintMesh> = { ...bySource };
      for (const body of get().bodies) {
        const src = bySource[sourceIdOf(body)];
        if (src) {
          base[body.bodyId] = body.bodyId === src.bodyId ? src : { ...src, bodyId: body.bodyId };
        }
      }
      // Mirrors are replayed on the fresh base mesh, so a quality change keeps them.
      const meshes = effectiveMeshes(get().bodies, base, get().meshOverrides);
      const nextPaintSlots = { ...get().paintSlots };
      const nextPaintColors = get().paintColors.map((c) => ({ ...c }));
      let inheritedFacePaint = false;

      if (Object.keys(pendingPaintRuns).length > 0) {
        for (const [bodyId, runs] of Object.entries(pendingPaintRuns)) {
          const mesh = meshes[bodyId];
          if (!mesh) continue;
          const triCount = Math.floor(mesh.indices.length / 3);
          const totalRuns = runs.reduce((sum, [, count]) => sum + count, 0);
          if (totalRuns === triCount) {
            nextPaintSlots[bodyId] = decodePaintRuns(runs, triCount);
          }
        }
        pendingPaintRuns = {};
      }

      // Carry over CAD face appearances mapped to their closest 3D filament colors
      const faceApps = doc.faceAppearances;
      if (faceApps) {
        const ensureFilamentSlot = (hex: string, name: string): number => {
          const norm = normalizeHexColor(hex) ?? hex.toLowerCase();
          const existingIdx = nextPaintColors.findIndex((c) => c.color.toLowerCase() === norm);
          if (existingIdx >= 0) return existingIdx + 1;
          nextPaintColors.push({
            id: `cad_${norm.slice(1)}_${nextPaintColors.length + 1}`,
            name,
            color: norm,
          });
          return nextPaintColors.length;
        };
        for (const body of get().bodies) {
          const srcFaces = faceApps[sourceIdOf(body)];
          const mesh = meshes[body.bodyId];
          if (!srcFaces || !mesh?.faceRanges?.length) continue;
          const triCount = Math.floor(mesh.indices.length / 3);
          let slots: Uint16Array | null = nextPaintSlots[body.bodyId]
            ? new Uint16Array(nextPaintSlots[body.bodyId])
            : null;
          for (const range of mesh.faceRanges) {
            let rangeBbox: { min: [number, number, number]; max: [number, number, number] } | null = null;
            if (!srcFaces[range.faceName] && range.triCount > 0) {
              let minX = Infinity, minY = Infinity, minZ = Infinity;
              let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
              const startI = range.triStart * 3;
              const endI = Math.min(mesh.indices.length, (range.triStart + range.triCount) * 3);
              for (let i = startI; i < endI; i += 1) {
                const vi = mesh.indices[i]! * 3;
                const x = mesh.positions[vi]!;
                const y = mesh.positions[vi + 1]!;
                const z = mesh.positions[vi + 2]!;
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (z < minZ) minZ = z;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
                if (z > maxZ) maxZ = z;
              }
              if (minX <= maxX) rangeBbox = { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
            }
            const spec = resolveFaceAppearance(
              srcFaces,
              range.faceName,
              rangeBbox
                ? {
                    bbox: rangeBbox,
                    positions: mesh.positions,
                    indices: mesh.indices,
                    triStart: range.triStart,
                    triCount: range.triCount,
                  }
                : null,
              doc.faceAppearanceAnchors?.[sourceIdOf(body)],
            )?.spec;
            if (!spec) continue;
            const filament = closestFilamentColor(spec.color);
            const slotIdx = ensureFilamentSlot(filament.color, filament.name);
            if (!slots) slots = new Uint16Array(triCount);
            const end = Math.min(triCount, range.triStart + range.triCount);
            slots.fill(slotIdx, range.triStart, end);
            inheritedFacePaint = true;
          }
          if (slots) nextPaintSlots[body.bodyId] = slots;
        }
      }

      // Auto-orient newly placed bodies onto their flattest zero-overhang face
      let orientedBodies = get().bodies;
      if (autoOrientPendingIds.size > 0) {
        const activeMaxZ = get().plate.height;
        orientedBodies = orientedBodies.map((body) => {
          if (!autoOrientPendingIds.has(body.bodyId)) return body;
          const mesh = meshes[body.bodyId];
          if (!mesh) return body;
          return { ...body, quaternion: autoOrientQuaternion(mesh, activeMaxZ) };
        });
        autoOrientPendingIds.clear();
      }

      set({
        bodies: orientedBodies,
        baseMeshes: base,
        meshes,
        paintColors: nextPaintColors,
        activePaintColorId: get().activePaintColorId ?? nextPaintColors[0]?.id ?? null,
        paintSlots: nextPaintSlots,
        paintRev: get().paintRev + 1,
        format: !get().formatChosen && inheritedFacePaint ? '3mf' : get().format,
        loading: false,
        loadProgress: null,
        loadDetail: null,
        error: null,
      });
      // Measure every body at its stored place; no layout is invented here.
      const measured = replaceAll(get());
      const after = get();
      set({ bodies: measured, note: noteFor(measured.filter((b) => b.selected), after.plate, after) });
      if (after.arrangePending) {
        let nextBodies = after.bodies;
        let lastNote: string | null = null;
        for (const p of after.plates) {
          const size = p.id === after.activePlateId ? after.plate : p.size;
          const res = arrangeBodies(after, nextBodies, size, p.id);
          nextBodies = res.bodies;
          if (p.id === after.activePlateId || res.note) {
            lastNote = res.note ?? lastNote;
          }
        }
        set({ arrangePending: false, bodies: nextBodies, note: lastNote });
      }
    };
    // Always request watertight print meshes from the worker (even at Standard
    // quality) so adjacent curved CAD faces share exact seam vertices and export
    // as a manifold, crack-free 3MF/STL mesh. In headless test environments
    // without Web Workers, fall back synchronously to the cached kernel solids.
    try {
      if (typeof Worker === 'undefined' && quality === 'standard') {
        const kernel = useKernelStore.getState();
        if (kernel.solids.length > 0) {
          const cached = printMeshesFromSolids(kernel.solids, sourceIds);
          if (cached) {
            apply(cached);
            return;
          }
        }
      }
      set({ loadProgress: 0.05, loadDetail: 'Preparing meshes…' });
      const meshes = await requestPrintMeshes(
        doc,
        sourceIds,
        PRINT_QUALITIES[quality],
        (progress, detail) => {
          if (!get().active || seq !== loadSeq) return;
          set({ loadProgress: progress, loadDetail: detail });
        },
      );
      // A newer quality request wins; a closed dialog keeps the result out.
      if (!get().active || seq !== loadSeq || get().quality !== quality) return;
      apply(meshes);
    } catch (err) {
      if (!get().active || seq !== loadSeq) return;
      // Fallback for headless test environments without a Web Worker: use cached kernel solids.
      const kernel = useKernelStore.getState();
      if (quality === 'standard' && kernel.solids.length > 0) {
        const cached = printMeshesFromSolids(kernel.solids, sourceIds);
        if (cached) {
          apply(cached);
          return;
        }
      }
      set({ loading: false, loadProgress: null, loadDetail: null, error: messageOf(err) });
    }
  },
}));

/* -------------------------------------------------------------------------- */
/* Per-design layout persistence                                               */
/* -------------------------------------------------------------------------- */

let layoutDocId: string | null = null;
let lastSavedLayout = '';
let saveTimer: number | undefined;

function layoutOf(state: PrintState): PrintLayout {
  const bodies: PrintLayout['bodies'] = {};
  for (const body of state.bodies) {
    const copy = isCopyBody(body);
    const pid = plateIdOf(body, state);
    const runs = encodePaintRuns(state.paintSlots[body.bodyId]);
    bodies[body.bodyId] = {
      selected: body.selected,
      quaternion: body.quaternion,
      position: body.position,
      mirrors: body.mirrors,
      ...(state.plates.length > 1 || pid !== DEFAULT_PLATE_ID ? { plateId: pid } : {}),
      ...(copy ? { sourceBodyId: sourceIdOf(body), name: body.name } : {}),
      ...(runs ? { paintRuns: runs } : {}),
    };
  }
  const hasCustomFirstPlate = state.plates[0] && state.plates[0].name !== 'Plate 1';
  return {
    version: 1,
    plate: state.plate,
    ...(state.plates.length > 1 || hasCustomFirstPlate
      ? {
          plates: state.plates.map((p) => ({ id: p.id, name: p.name, size: p.size })),
          activePlateId: state.activePlateId,
        }
      : {}),
    quality: state.quality,
    format: state.format,
    formatChosen: state.formatChosen,
    selectedIds: state.selectedIds,
    ...(state.paintColors.length > 0 ? { paintColors: state.paintColors } : {}),
    bodies,
  };
}

function persistLayout(state: PrintState): void {
  if (!layoutDocId || !state.active) return;
  const layout = layoutOf(state);
  const json = serializePrintLayout(layout);
  if (json === lastSavedLayout) return;
  lastSavedLayout = json;
  writePrintLayout(layoutDocId, layout);
}

/**
 * Save the layout shortly after it changes. Meshes, loading flags and errors are
 * not part of the layout, so rebuilding the plate never rewrites storage.
 */
usePrintStore.subscribe((state) => {
  if (!state.active || typeof window === 'undefined') return;
  const json = serializePrintLayout(layoutOf(state));
  if (json === lastSavedLayout) return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => persistLayout(usePrintStore.getState()), 350);
});
