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
import './torus';
import type { PrimitiveOperation, PrimitivePlane, Vec3 } from './sphere';
import { clearHeldPrimitivePreview, holdPrimitivePreview } from './primitivePreviewHold';

export type TorusStep = 'pick-plane' | 'pick-center' | 'pick-diameter' | 'size';

export type TorusHoverPlane = SphereHoverPlane;
export type TorusHoverCenter = SphereHoverCenter;

const DEFAULT_DIAMETER = '40';
const DEFAULT_THICKNESS = '10';

export interface TorusState {
  active: boolean;
  editingId: string | null;
  step: TorusStep;
  plane: PrimitivePlane | null;
  faceRef: TopoRef | null;
  centerUv: [number, number] | null;
  center: Vec3 | null;
  hoverPlane: TorusHoverPlane | null;
  hoverCenter: TorusHoverCenter | null;
  diameter: string;
  diameterTyped: boolean;
  thickness: string;
  thicknessTyped: boolean;
  operation: PrimitiveOperation;
  operationChosen: boolean;
  bodyId: string | null;
  showOriginPicker: boolean;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setHoverPlane: (hover: TorusHoverPlane | null) => void;
  setHoverCenter: (hover: TorusHoverCenter | null) => void;
  pickPlane: (plane: PrimitivePlane, faceRef?: TopoRef | null) => void;
  pickCenter: (uv: [number, number], worldPoint: Vec3) => void;
  previewDiameter: (mm: number) => void;
  confirmDiameter: (mm?: number) => void;
  repickPlane: () => void;
  repickCenter: () => void;
  setDiameter: (value: string, source?: 'type' | 'drag') => void;
  setThickness: (value: string, source?: 'type' | 'drag') => void;
  setOperation: (op: PrimitiveOperation) => void;
  commit: () => boolean;
}

export function parseTorusLengthMm(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const doc = useDocumentStore.getState().document;
    const mm = userLengthMm(trimmed, parameterContext(doc));
    return Number.isFinite(mm) && mm > 0 ? mm : null;
  } catch {
    return null;
  }
}

/**
 * Fast overlap check: returns true when the torus `(center, normal, majorR, minorR)`
 * penetrates any existing solid (so placing/dragging a torus into a body auto-selects Cut).
 */
export function torusOverlapsAnySolid(
  center: Vec3,
  plane: PrimitivePlane,
  majorR: number,
  minorR: number,
  solids: { faces: { positions: Float32Array; indices: Uint32Array }[] }[],
): boolean {
  if (!(majorR > 0) || !(minorR > 0) || solids.length === 0) return false;
  const nLen = Math.hypot(plane.normal[0], plane.normal[1], plane.normal[2]) || 1;
  const nx = plane.normal[0] / nLen;
  const ny = plane.normal[1] / nLen;
  const nz = plane.normal[2] / nLen;
  const [cx, cy, cz] = center;
  const outerR = majorR + minorR;
  const margin = Math.min(0.08, minorR * 0.05);
  const minorEff = Math.max(0.01, minorR - margin);
  const minorEffSq = minorEff * minorEff;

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
      maxX < cx - outerR || minX > cx + outerR ||
      maxY < cy - outerR || minY > cy + outerR ||
      maxZ < cz - outerR || minZ > cz + outerR
    ) {
      continue;
    }

    // Check solid vertices/edge midpoints/centroids against torus SDF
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
          const h = rx * nx + ry * ny + rz * nz;
          if (Math.abs(h) > minorEff) continue;
          const dx = rx - nx * h, dy = ry - ny * h, dz = rz - nz * h;
          const rad = Math.hypot(dx, dy, dz);
          const dr = rad - majorR;
          if (dr * dr + h * h < minorEffSq) return true;
        }
      }
    }

    // Also test 8 points along the torus ring (at +/- minorEff*0.5 along normal) against solid AABB
    // via ray-parity so a torus sitting on a large flat face immediately detects overlap.
    const ux = plane.x[0], uy = plane.x[1], uz = plane.x[2];
    const vx = plane.y[0], vy = plane.y[1], vz = plane.y[2];
    const zOff = minorEff * 0.5;
    for (let k = 0; k < 8; k += 1) {
      const a = (k / 8) * Math.PI * 2;
      const ca = Math.cos(a) * majorR;
      const sa = Math.sin(a) * majorR;
      for (const sgn of [-1, 1]) {
        const px = cx + ux * ca + vx * sa + nx * zOff * sgn;
        const py = cy + uy * ca + vy * sa + ny * zOff * sgn;
        const pz = cz + uz * ca + vz * sa + nz * zOff * sgn;
        if (px < minX || px > maxX || py < minY || py > maxY || pz < minZ || pz > maxZ) continue;
        let crossings = 0;
        for (const face of solid.faces) {
          const pos = face.positions;
          const idx = face.indices;
          for (let i = 0; i < idx.length; i += 3) {
            const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
            if (
              rayPlusXHitsTri(
                px, py, pz,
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

function autoTorusOperation(
  center: Vec3 | null,
  plane: PrimitivePlane | null,
  diameterStr: string,
  thicknessStr: string,
  operationChosen: boolean,
  currentOp: PrimitiveOperation,
): PrimitiveOperation {
  if (operationChosen || !center || !plane) return currentOp;
  const d = parseTorusLengthMm(diameterStr);
  const t = parseTorusLengthMm(thicknessStr);
  if (!d || !t) return 'new_body';
  const solids = useKernelStore.getState().solids;
  return torusOverlapsAnySolid(center, plane, d / 2, t / 2, solids) ? 'cut' : 'new_body';
}

export const useTorusStore = create<TorusState>((set, get) => ({
  active: false,
  editingId: null,
  step: 'pick-plane',
  plane: null,
  faceRef: null,
  centerUv: null,
  center: null,
  hoverPlane: null,
  hoverCenter: null,
  diameter: DEFAULT_DIAMETER,
  diameterTyped: false,
  thickness: DEFAULT_THICKNESS,
  thicknessTyped: false,
  operation: 'new_body',
  operationChosen: false,
  bodyId: null,
  showOriginPicker: true,
  error: null,

  open: () => {
    clearHeldPrimitivePreview();
    activateTool('torus');
    set({
      active: true,
      editingId: null,
      step: 'pick-plane',
      plane: null,
      faceRef: null,
      centerUv: null,
      center: null,
      hoverPlane: null,
      hoverCenter: null,
      diameter: DEFAULT_DIAMETER,
      diameterTyped: false,
      thickness: DEFAULT_THICKNESS,
      thicknessTyped: false,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      showOriginPicker: true,
      error: null,
    });
  },

  edit: (feature) => {
    activateTool('torus');
    rollBeforeFeature(feature.id);
    const params = feature.params as {
      diameter?: ExpressionInput;
      thickness?: ExpressionInput;
      center?: Vec3;
      centerUv?: [number, number];
      plane?: PrimitivePlane;
      operation?: PrimitiveOperation;
      body?: string;
    };
    const storedFaceRef =
      feature.refs.face && !Array.isArray(feature.refs.face) && feature.refs.face.kind === 'topo'
        ? (feature.refs.face as TopoRef)
        : null;
    const rawDiam = params.diameter;
    const diameter =
      typeof rawDiam === 'number'
        ? formatUserLength(rawDiam)
        : typeof rawDiam === 'string'
          ? rawDiam
          : rawDiam && typeof rawDiam === 'object' && 'expr' in rawDiam
            ? String((rawDiam as { expr: unknown }).expr)
            : rawDiam && typeof rawDiam === 'object' && 'raw' in rawDiam
              ? String((rawDiam as { raw: unknown }).raw)
              : DEFAULT_DIAMETER;
    const rawThick = params.thickness;
    const thickness =
      typeof rawThick === 'number'
        ? formatUserLength(rawThick)
        : typeof rawThick === 'string'
          ? rawThick
          : rawThick && typeof rawThick === 'object' && 'expr' in rawThick
            ? String((rawThick as { expr: unknown }).expr)
            : rawThick && typeof rawThick === 'object' && 'raw' in rawThick
              ? String((rawThick as { raw: unknown }).raw)
              : DEFAULT_THICKNESS;
    const center: Vec3 = Array.isArray(params.center) ? params.center : [0, 0, 0];
    const plane: PrimitivePlane = params.plane ?? {
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
    const centerUv: [number, number] = Array.isArray(params.centerUv) ? params.centerUv : [0, 0];

    set({
      active: true,
      editingId: feature.id,
      step: 'size',
      plane,
      faceRef: storedFaceRef,
      centerUv,
      center,
      hoverPlane: null,
      hoverCenter: null,
      diameter,
      diameterTyped: false,
      thickness,
      thicknessTyped: false,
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
      centerUv: null,
      center: null,
      hoverPlane: null,
      hoverCenter: null,
      diameter: DEFAULT_DIAMETER,
      diameterTyped: false,
      thickness: DEFAULT_THICKNESS,
      thicknessTyped: false,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      showOriginPicker: false,
      error: null,
    });
    if (wasActive) deactivateTool('torus');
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

  setHoverCenter: (hoverCenter) => set({ hoverCenter }),

  pickPlane: (plane, faceRef = null) => {
    set((s) => ({
      plane,
      faceRef,
      step: 'pick-center',
      hoverPlane: null,
      hoverCenter: null,
      showOriginPicker: false,
      bodyId: plane.body ?? null,
      operation: s.operationChosen ? s.operation : 'new_body',
      error: null,
    }));
  },

  pickCenter: (uv, worldPoint) => {
    set({
      centerUv: uv,
      center: worldPoint,
      step: 'pick-diameter',
      hoverCenter: null,
      diameterTyped: false,
      error: null,
    });
    queueMicrotask(() => requestDragFocus('torus-diameter'));
  },

  previewDiameter: (mm) => {
    if (!(mm > 0)) return;
    const s = get();
    if (s.step !== 'pick-diameter' || s.diameterTyped) return;
    set({ diameter: formatUserLength(mm), error: null });
  },

  confirmDiameter: (mm) => {
    const s = get();
    const nextDiam = mm && mm > 0 ? formatUserLength(mm) : s.diameter;
    const diamVal = parseTorusLengthMm(nextDiam);
    if (!diamVal || diamVal <= 0) {
      set({ error: 'Enter or click a diameter greater than 0.' });
      return;
    }
    // Keep default thickness sensible relative to chosen diameter (< diameter).
    const curThick = parseTorusLengthMm(s.thickness) ?? 10;
    const safeThick =
      curThick >= diamVal
        ? formatUserLength(Math.max(1, Math.round(diamVal * 0.25 * 2) / 2))
        : s.thickness;
    const nextOp = autoTorusOperation(
      s.center,
      s.plane,
      nextDiam,
      safeThick,
      s.operationChosen,
      s.operation,
    );
    set({
      diameter: nextDiam,
      thickness: safeThick,
      step: 'size',
      thicknessTyped: false,
      operation: nextOp,
      error: null,
    });
    queueMicrotask(() => requestDragFocus('torus-thickness'));
  },

  repickPlane: () => {
    set({
      step: 'pick-plane',
      plane: null,
      faceRef: null,
      centerUv: null,
      center: null,
      hoverPlane: null,
      hoverCenter: null,
      showOriginPicker: true,
      error: null,
    });
  },

  repickCenter: () => {
    if (!get().plane) {
      get().repickPlane();
      return;
    }
    set({
      step: 'pick-center',
      centerUv: null,
      center: null,
      hoverCenter: null,
      error: null,
    });
  },

  setDiameter: (value, source = 'type') => {
    const s = get();
    const nextOp =
      s.step === 'size'
        ? autoTorusOperation(s.center, s.plane, value, s.thickness, s.operationChosen, s.operation)
        : s.operation;
    set({
      diameter: value,
      diameterTyped: source === 'type',
      operation: nextOp,
      error: null,
    });
  },

  setThickness: (value, source = 'type') => {
    const s = get();
    const nextOp = autoTorusOperation(
      s.center,
      s.plane,
      s.diameter,
      value,
      s.operationChosen,
      s.operation,
    );
    set({
      thickness: value,
      thicknessTyped: source === 'type',
      operation: nextOp,
      error: null,
    });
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
    if (s.step === 'pick-center' || !s.center) {
      set({ error: 'Click a center point on the plane.' });
      return false;
    }
    if (s.step === 'pick-diameter') {
      s.confirmDiameter();
      return false;
    }
    const diamMm = parseTorusLengthMm(s.diameter);
    if (!diamMm || diamMm <= 0) {
      set({ error: 'Enter a diameter greater than 0.' });
      return false;
    }
    const thickMm = parseTorusLengthMm(s.thickness);
    if (!thickMm || thickMm <= 0) {
      set({ error: 'Enter a thickness greater than 0.' });
      return false;
    }
    if (thickMm >= diamMm) {
      set({ error: 'Thickness must be smaller than the diameter.' });
      return false;
    }

    const docStore = useDocumentStore.getState();
    const ctx = parameterContext(docStore.document);
    const diamExpr = toLengthExpression(s.diameter.trim() || formatUserLength(diamMm), ctx);
    const thickExpr = toLengthExpression(s.thickness.trim() || formatUserLength(thickMm), ctx);

    if (s.editingId) {
      const featureId = s.editingId;
      docStore.dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: featureId,
          params: {
            diameter: diamExpr,
            thickness: thickExpr,
            center: s.center,
            ...(s.centerUv ? { centerUv: s.centerUv } : {}),
            plane: s.plane,
            operation: s.operation,
            ...(s.bodyId ? { body: s.bodyId } : {}),
          },
        },
        meta: { source: 'ui', label: 'Edit Torus' },
      });
      resumeFeatureTip();
    } else {
      docStore.dispatch({
        type: 'solid.torus',
        version: 1,
        params: {
          diameter: diamExpr,
          thickness: thickExpr,
          center: s.center,
          ...(s.centerUv ? { centerUv: s.centerUv } : {}),
          plane: s.plane,
          ...(s.faceRef ? { faceRef: s.faceRef } : {}),
          operation: s.operation,
          ...(s.bodyId ? { body: s.bodyId } : {}),
        },
        meta: { source: 'ui', label: 'Torus' },
      });
    }

    holdPrimitivePreview('torus');
    s.close();
    return true;
  },
}));

registerToolSession({
  id: 'torus',
  section: 'Primitives',
  isActive: () => useTorusStore.getState().active,
  close: () => useTorusStore.getState().close(),
});
