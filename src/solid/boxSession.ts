import { create } from 'zustand';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import type { FeatureNode } from '../core/document/types';
import {
  parameterContext,
  toLengthExpression,
  userLengthMm,
  type ExpressionInput,
} from '../core/expressions/parameters';
import type { TopoRef } from '../core/naming/topoRef';
import { useKernelStore } from '../kernel/client';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { formatUserLength } from '../core/expressions/units';
import { requestDragFocus } from '../ui/dragInput';
import type { SphereHoverCenter, SphereHoverPlane } from './sphereSession';
import { boxWorldCenter } from './box';
import type { PrimitiveOperation, PrimitivePlane, Vec3 } from './sphere';
import { clearHeldPrimitivePreview, holdPrimitivePreview } from './primitivePreviewHold';

export type BoxStep = 'pick-plane' | 'pick-corner1' | 'pick-corner2' | 'size';

export type BoxHoverPlane = SphereHoverPlane;
export type BoxHoverCorner = SphereHoverCenter;

const DEFAULT_LENGTH = '40';
const DEFAULT_WIDTH = '40';
const DEFAULT_HEIGHT = '40';

export interface BoxState {
  active: boolean;
  editingId: string | null;
  step: BoxStep;
  plane: PrimitivePlane | null;
  faceRef: TopoRef | null;
  cornerUv: [number, number] | null;
  corner: Vec3 | null;
  hoverPlane: BoxHoverPlane | null;
  hoverCorner: BoxHoverCorner | null;
  length: string;
  lengthTyped: boolean;
  width: string;
  widthTyped: boolean;
  height: string;
  heightTyped: boolean;
  operation: PrimitiveOperation;
  operationChosen: boolean;
  bodyId: string | null;
  showOriginPicker: boolean;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setHoverPlane: (hover: BoxHoverPlane | null) => void;
  setHoverCorner: (hover: BoxHoverCorner | null) => void;
  pickPlane: (plane: PrimitivePlane, faceRef?: TopoRef | null) => void;
  pickCorner1: (uv: [number, number], worldPoint: Vec3) => void;
  previewFootprint: (lengthMmVal: number, widthMmVal: number) => void;
  confirmFootprint: (lengthMmVal?: number, widthMmVal?: number) => void;
  repickPlane: () => void;
  repickCorner: () => void;
  setLength: (value: string, source?: 'type' | 'drag') => void;
  setWidth: (value: string, source?: 'type' | 'drag') => void;
  setHeight: (value: string, source?: 'type' | 'drag') => void;
  setOperation: (op: PrimitiveOperation) => void;
  commit: () => boolean;
}

export function parseBoxDimMm(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const doc = useDocumentStore.getState().document;
    const mm = userLengthMm(trimmed, parameterContext(doc));
    return Number.isFinite(mm) && Math.abs(mm) > 1e-4 ? mm : null;
  } catch {
    return null;
  }
}

export function boxOverlapsAnySolid(
  corner: Vec3,
  plane: PrimitivePlane,
  length: number,
  width: number,
  height: number,
  solids: { faces: { positions: Float32Array; indices: Uint32Array }[] }[],
): boolean {
  const absL = Math.abs(length);
  const absW = Math.abs(width);
  const absH = Math.abs(height);
  if (!(absL > 0) || !(absW > 0) || !(absH > 0) || solids.length === 0) return false;

  const center = boxWorldCenter(corner, plane, length, width, height);
  const margin = Math.min(0.1, absL * 0.05, absW * 0.05, absH * 0.05);
  const hx = absL * 0.5 - margin;
  const hy = absW * 0.5 - margin;
  const hz = absH * 0.5 - margin;
  if (!(hx > 0) || !(hy > 0) || !(hz > 0)) return false;

  const [cx, cy, cz] = center;
  const [xx, xy, xz] = plane.x;
  const [yx, yy, yz] = plane.y;
  const [zx, zy, zz] = plane.normal;

  // World AABB of the oriented box
  const ex = Math.abs(xx) * hx + Math.abs(yx) * hy + Math.abs(zx) * hz;
  const ey = Math.abs(xy) * hx + Math.abs(yy) * hy + Math.abs(zy) * hz;
  const ez = Math.abs(xz) * hx + Math.abs(yz) * hy + Math.abs(zz) * hz;

  for (const solid of solids) {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let hasVerts = false;
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
        hasVerts = true;
      }
    }
    if (!hasVerts) continue;
    if (
      maxX < cx - ex || minX > cx + ex ||
      maxY < cy - ey || minY > cy + ey ||
      maxZ < cz - ez || minZ > cz + ez
    ) {
      continue;
    }

    // Test solid triangle vertices/midpoints/centroids inside oriented box
    for (const face of solid.faces) {
      const pos = face.positions;
      const idx = face.indices;
      for (let i = 0; i < idx.length; i += 3) {
        const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
        const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
        const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
        const cx0 = pos[ic], cy0 = pos[ic + 1], cz0 = pos[ic + 2];
        const samples = [
          [ax, ay, az],
          [bx, by, bz],
          [cx0, cy0, cz0],
          [(ax + bx + cx0) / 3, (ay + by + cy0) / 3, (az + bz + cz0) / 3],
          [(ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5],
          [(bx + cx0) * 0.5, (by + cy0) * 0.5, (bz + cz0) * 0.5],
          [(cx0 + ax) * 0.5, (cy0 + ay) * 0.5, (cz0 + az) * 0.5],
        ];
        for (const [px, py, pz] of samples) {
          const rx = px - cx, ry = py - cy, rz = pz - cz;
          if (
            Math.abs(rx * xx + ry * xy + rz * xz) < hx &&
            Math.abs(rx * yx + ry * yy + rz * yz) < hy &&
            Math.abs(rx * zx + ry * zy + rz * zz) < hz
          ) {
            return true;
          }
        }
      }
    }

    // Also test box center inside solid via +X ray parity (handles small box wholly inside large solid)
    if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY && cz >= minZ && cz <= maxZ) {
      let crossings = 0;
      for (const face of solid.faces) {
        const pos = face.positions;
        const idx = face.indices;
        for (let i = 0; i < idx.length; i += 3) {
          const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
          if (
            rayPlusXHitsTri(
              cx, cy, cz,
              pos[ia], pos[ia + 1], pos[ia + 2],
              pos[ib], pos[ib + 1], pos[ib + 2],
              pos[ic], pos[ic + 1], pos[ic + 2],
            )
          ) {
            crossings += 1;
          }
        }
      }
      if ((crossings & 1) === 1) return true;
    }
  }
  return false;
}

function rayPlusXHitsTri(
  ox: number, oy: number, oz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): boolean {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const py = -e2z, pz = e2y;
  const det = e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-9) return false;
  const invDet = 1 / det;
  const tx = ox - ax, ty = oy - ay, tz = oz - az;
  const u = (ty * py + tz * pz) * invDet;
  if (u < 0 || u > 1) return false;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = qx * invDet;
  if (v < 0 || u + v > 1) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > 1e-5;
}

function autoBoxOperation(
  corner: Vec3 | null,
  plane: PrimitivePlane | null,
  lengthStr: string,
  widthStr: string,
  heightStr: string,
  operationChosen: boolean,
  currentOp: PrimitiveOperation,
): PrimitiveOperation {
  if (operationChosen || !corner || !plane) return currentOp;
  const l = parseBoxDimMm(lengthStr);
  const w = parseBoxDimMm(widthStr);
  const h = parseBoxDimMm(heightStr);
  if (!l || !w || !h) return 'new_body';
  const solids = useKernelStore.getState().solids;
  if (boxOverlapsAnySolid(corner, plane, l, w, h, solids)) {
    return 'cut';
  }
  if (plane.kind === 'face' && plane.body && h > 0) {
    return 'join';
  }
  return 'new_body';
}

export const useBoxStore = create<BoxState>((set, get) => ({
  active: false,
  editingId: null,
  step: 'pick-plane',
  plane: null,
  faceRef: null,
  cornerUv: null,
  corner: null,
  hoverPlane: null,
  hoverCorner: null,
  length: DEFAULT_LENGTH,
  lengthTyped: false,
  width: DEFAULT_WIDTH,
  widthTyped: false,
  height: DEFAULT_HEIGHT,
  heightTyped: false,
  operation: 'new_body',
  operationChosen: false,
  bodyId: null,
  showOriginPicker: true,
  error: null,

  open: () => {
    clearHeldPrimitivePreview();
    activateTool('box');
    set({
      active: true,
      editingId: null,
      step: 'pick-plane',
      plane: null,
      faceRef: null,
      cornerUv: null,
      corner: null,
      hoverPlane: null,
      hoverCorner: null,
      length: DEFAULT_LENGTH,
      lengthTyped: false,
      width: DEFAULT_WIDTH,
      widthTyped: false,
      height: DEFAULT_HEIGHT,
      heightTyped: false,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      showOriginPicker: true,
      error: null,
    });
  },

  edit: (feature) => {
    activateTool('box');
    rollBeforeFeature(feature.id);
    const params = feature.params as {
      length?: ExpressionInput;
      width?: ExpressionInput;
      height?: ExpressionInput;
      corner?: Vec3;
      cornerUv?: [number, number];
      plane?: PrimitivePlane;
      operation?: PrimitiveOperation;
      body?: string;
    };
    const storedFaceRef =
      feature.refs.face && !Array.isArray(feature.refs.face) && feature.refs.face.kind === 'topo'
        ? (feature.refs.face as TopoRef)
        : null;
    const readExpr = (raw: ExpressionInput | undefined, fallback: string) =>
      typeof raw === 'number'
        ? formatUserLength(raw)
        : typeof raw === 'string'
          ? raw
          : raw && typeof raw === 'object' && 'expr' in raw
            ? String((raw as { expr: unknown }).expr)
            : raw && typeof raw === 'object' && 'raw' in raw
              ? String((raw as { raw: unknown }).raw)
              : fallback;
    const corner: Vec3 = Array.isArray(params.corner) ? params.corner : [0, 0, 0];
    const plane: PrimitivePlane = params.plane ?? {
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
    const cornerUv: [number, number] = Array.isArray(params.cornerUv) ? params.cornerUv : [0, 0];

    set({
      active: true,
      editingId: feature.id,
      step: 'size',
      plane,
      faceRef: storedFaceRef,
      cornerUv,
      corner,
      hoverPlane: null,
      hoverCorner: null,
      length: readExpr(params.length, DEFAULT_LENGTH),
      lengthTyped: false,
      width: readExpr(params.width, DEFAULT_WIDTH),
      widthTyped: false,
      height: readExpr(params.height, DEFAULT_HEIGHT),
      heightTyped: false,
      operation: params.operation ?? 'new_body',
      operationChosen: true,
      bodyId: typeof params.body === 'string' ? params.body : plane.body ?? null,
      showOriginPicker: false,
      error: null,
    });
  },

  close: () => {
    const wasActive = get().active;
    if (get().editingId) resumeFeatureTip();
    set({
      active: false,
      editingId: null,
      step: 'pick-plane',
      plane: null,
      faceRef: null,
      cornerUv: null,
      corner: null,
      hoverPlane: null,
      hoverCorner: null,
      length: DEFAULT_LENGTH,
      lengthTyped: false,
      width: DEFAULT_WIDTH,
      widthTyped: false,
      height: DEFAULT_HEIGHT,
      heightTyped: false,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      showOriginPicker: false,
      error: null,
    });
    if (wasActive) deactivateTool('box');
  },

  setHoverPlane: (hoverPlane) => {
    const cur = get().hoverPlane;
    if (cur === hoverPlane) return;
    if (
      cur &&
      hoverPlane &&
      cur.kind === hoverPlane.kind &&
      ((cur.kind === 'datum' && hoverPlane.kind === 'datum' && cur.datum === hoverPlane.datum) ||
        (cur.kind === 'construction' && hoverPlane.kind === 'construction' && cur.id === hoverPlane.id) ||
        (cur.kind === 'face' && hoverPlane.kind === 'face' && cur.key === hoverPlane.key))
    ) {
      return;
    }
    set({ hoverPlane });
  },

  setHoverCorner: (hoverCorner) => set({ hoverCorner }),

  pickPlane: (plane, faceRef = null) => {
    set((s) => ({
      plane,
      faceRef,
      step: 'pick-corner1',
      hoverPlane: null,
      hoverCorner: null,
      showOriginPicker: false,
      bodyId: plane.body ?? null,
      operation: s.operationChosen ? s.operation : 'new_body',
      error: null,
    }));
  },

  pickCorner1: (uv, worldPoint) => {
    set({
      cornerUv: uv,
      corner: worldPoint,
      step: 'pick-corner2',
      hoverCorner: null,
      lengthTyped: false,
      widthTyped: false,
      error: null,
    });
    queueMicrotask(() => requestDragFocus('box-length'));
  },

  previewFootprint: (lengthMmVal, widthMmVal) => {
    const s = get();
    if (s.step !== 'pick-corner2') return;
    if (Math.abs(lengthMmVal) < 0.5 || Math.abs(widthMmVal) < 0.5) return;
    set({
      ...(s.lengthTyped ? {} : { length: formatUserLength(lengthMmVal) }),
      ...(s.widthTyped ? {} : { width: formatUserLength(widthMmVal) }),
      error: null,
    });
  },

  confirmFootprint: (lengthMmVal, widthMmVal) => {
    const s = get();
    const nextL =
      lengthMmVal !== undefined && Math.abs(lengthMmVal) >= 0.5
        ? formatUserLength(lengthMmVal)
        : s.length;
    const nextW =
      widthMmVal !== undefined && Math.abs(widthMmVal) >= 0.5
        ? formatUserLength(widthMmVal)
        : s.width;
    if (!parseBoxDimMm(nextL) || !parseBoxDimMm(nextW)) {
      set({ error: 'Enter or click a non-zero length and width.' });
      return;
    }
    const nextOp = autoBoxOperation(
      s.corner,
      s.plane,
      nextL,
      nextW,
      s.height,
      s.operationChosen,
      s.operation,
    );
    set({
      length: nextL,
      width: nextW,
      step: 'size',
      heightTyped: false,
      operation: nextOp,
      error: null,
    });
    queueMicrotask(() => requestDragFocus('box-height'));
  },

  repickPlane: () => {
    set({
      step: 'pick-plane',
      plane: null,
      faceRef: null,
      cornerUv: null,
      corner: null,
      hoverPlane: null,
      hoverCorner: null,
      showOriginPicker: true,
      error: null,
    });
  },

  repickCorner: () => {
    if (!get().plane) {
      get().repickPlane();
      return;
    }
    set({
      step: 'pick-corner1',
      cornerUv: null,
      corner: null,
      hoverCorner: null,
      error: null,
    });
  },

  setLength: (value, source = 'type') => {
    const s = get();
    const nextOp =
      s.step === 'size'
        ? autoBoxOperation(s.corner, s.plane, value, s.width, s.height, s.operationChosen, s.operation)
        : s.operation;
    set({ length: value, lengthTyped: source === 'type', operation: nextOp, error: null });
  },

  setWidth: (value, source = 'type') => {
    const s = get();
    const nextOp =
      s.step === 'size'
        ? autoBoxOperation(s.corner, s.plane, s.length, value, s.height, s.operationChosen, s.operation)
        : s.operation;
    set({ width: value, widthTyped: source === 'type', operation: nextOp, error: null });
  },

  setHeight: (value, source = 'type') => {
    const s = get();
    const nextOp = autoBoxOperation(
      s.corner,
      s.plane,
      s.length,
      s.width,
      value,
      s.operationChosen,
      s.operation,
    );
    set({ height: value, heightTyped: source === 'type', operation: nextOp, error: null });
  },

  setOperation: (operation) => {
    set({ operation, operationChosen: true, error: null });
  },

  commit: () => {
    const s = get();
    if (!s.active) return false;
    if (s.step === 'pick-plane' || !s.plane) {
      set({ error: 'Select a plane or planar face first.' });
      return false;
    }
    if (s.step === 'pick-corner1' || !s.corner) {
      set({ error: 'Click the first corner on the plane.' });
      return false;
    }
    if (s.step === 'pick-corner2') {
      s.confirmFootprint();
      return false;
    }
    const l = parseBoxDimMm(s.length);
    const w = parseBoxDimMm(s.width);
    const h = parseBoxDimMm(s.height);
    if (!l || !w || !h) {
      set({ error: 'Length, width, and height must all be non-zero.' });
      return false;
    }

    const docStore = useDocumentStore.getState();
    const ctx = parameterContext(docStore.document);
    const lExpr = toLengthExpression(s.length.trim() || formatUserLength(l), ctx);
    const wExpr = toLengthExpression(s.width.trim() || formatUserLength(w), ctx);
    const hExpr = toLengthExpression(s.height.trim() || formatUserLength(h), ctx);

    if (s.editingId) {
      const featureId = s.editingId;
      docStore.dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: featureId,
          params: {
            length: lExpr,
            width: wExpr,
            height: hExpr,
            corner: s.corner,
            ...(s.cornerUv ? { cornerUv: s.cornerUv } : {}),
            plane: s.plane,
            operation: s.operation,
            ...(s.bodyId ? { body: s.bodyId } : {}),
          },
        },
        meta: { source: 'ui', label: 'Edit Box' },
      });
      resumeFeatureTip();
    } else {
      docStore.dispatch({
        type: 'solid.box',
        version: 1,
        params: {
          length: lExpr,
          width: wExpr,
          height: hExpr,
          corner: s.corner,
          ...(s.cornerUv ? { cornerUv: s.cornerUv } : {}),
          plane: s.plane,
          ...(s.faceRef ? { faceRef: s.faceRef } : {}),
          operation: s.operation,
          ...(s.bodyId ? { body: s.bodyId } : {}),
        },
        meta: { source: 'ui', label: 'Box' },
      });
    }

    holdPrimitivePreview('box');
    s.close();
    return true;
  },
}));

registerToolSession({
  id: 'box',
  section: 'Primitives',
  isActive: () => useBoxStore.getState().active,
  close: () => useBoxStore.getState().close(),
});
