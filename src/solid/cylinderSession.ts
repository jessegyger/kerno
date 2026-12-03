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
import './cylinder';
import type { PrimitiveOperation, PrimitivePlane, Vec3 } from './sphere';
import { clearHeldPrimitivePreview, holdPrimitivePreview } from './primitivePreviewHold';

export type CylinderStep = 'pick-plane' | 'pick-center' | 'pick-diameter' | 'size';

export type CylinderHoverPlane = SphereHoverPlane;
export type CylinderHoverCenter = SphereHoverCenter;

const DEFAULT_DIAMETER = '40';
const DEFAULT_HEIGHT = '40';

export interface CylinderState {
  active: boolean;
  editingId: string | null;
  step: CylinderStep;
  plane: PrimitivePlane | null;
  faceRef: TopoRef | null;
  centerUv: [number, number] | null;
  center: Vec3 | null;
  hoverPlane: CylinderHoverPlane | null;
  hoverCenter: CylinderHoverCenter | null;
  diameter: string;
  diameterTyped: boolean;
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
  setHoverPlane: (hover: CylinderHoverPlane | null) => void;
  setHoverCenter: (hover: CylinderHoverCenter | null) => void;
  pickPlane: (plane: PrimitivePlane, faceRef?: TopoRef | null) => void;
  pickCenter: (uv: [number, number], worldPoint: Vec3) => void;
  previewDiameter: (mm: number) => void;
  confirmDiameter: (mm?: number) => void;
  repickPlane: () => void;
  repickCenter: () => void;
  setDiameter: (value: string, source?: 'type' | 'drag') => void;
  setHeight: (value: string, source?: 'type' | 'drag') => void;
  setOperation: (op: PrimitiveOperation) => void;
  commit: () => boolean;
}

export function parseCylinderDiameterMm(text: string): number | null {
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

export function parseCylinderHeightMm(text: string): number | null {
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

/**
 * Fast overlap check: returns true when the finite cylinder `(center, normal, radius, height)`
 * actually penetrates any existing solid (with a small grazing margin so merely starting on a
 * face and extruding outward doesn't trigger Cut, while dragging inward or clipping another
 * body immediately flips to Cut).
 */
export function cylinderOverlapsAnySolid(
  center: Vec3,
  normal: Vec3,
  radius: number,
  height: number,
  solids: { faces: { positions: Float32Array; indices: Uint32Array }[] }[],
): boolean {
  const absH = Math.abs(height);
  if (!(radius > 0) || !(absH > 0) || solids.length === 0) return false;
  const nLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nx = normal[0] / nLen;
  const ny = normal[1] / nLen;
  const nz = normal[2] / nLen;
  const margin = Math.min(0.1, radius * 0.02, absH * 0.05);
  const lo = Math.min(0, height) + margin;
  const hi = Math.max(0, height) - margin;
  if (!(hi > lo)) return false;
  const rEff = radius - margin;
  if (!(rEff > 0)) return false;
  const rEffSq = rEff * rEff;
  const [cx, cy, cz] = center;

  // Build world AABB of the cylinder for fast reject.
  const ax = Math.sqrt(Math.max(0, 1 - nx * nx)) * rEff;
  const ay = Math.sqrt(Math.max(0, 1 - ny * ny)) * rEff;
  const az = Math.sqrt(Math.max(0, 1 - nz * nz)) * rEff;
  const p0x = cx + nx * lo, p0y = cy + ny * lo, p0z = cz + nz * lo;
  const p1x = cx + nx * hi, p1y = cy + ny * hi, p1z = cz + nz * hi;
  const cMinX = Math.min(p0x, p1x) - ax;
  const cMaxX = Math.max(p0x, p1x) + ax;
  const cMinY = Math.min(p0y, p1y) - ay;
  const cMaxY = Math.max(p0y, p1y) + ay;
  const cMinZ = Math.min(p0z, p1z) - az;
  const cMaxZ = Math.max(p0z, p1z) + az;

  // Sample points along the cylinder core (axis + 8 perimeter points at 3 heights)
  // AND check solid vertices/triangle centroids against the cylinder SDF.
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
    if (maxX < cMinX || minX > cMaxX || maxY < cMinY || minY > cMaxY || maxZ < cMinZ || minZ > cMaxZ) {
      continue;
    }

    // Check if any solid triangle vertex or centroid lies inside the cylinder,
    // OR if the cylinder's midpoint lies inside the solid's AABB & crosses a face.
    for (const face of solid.faces) {
      const pos = face.positions;
      const idx = face.indices;
      for (let i = 0; i < idx.length; i += 3) {
        const ia = idx[i] * 3;
        const ib = idx[i + 1] * 3;
        const ic = idx[i + 2] * 3;
        const ax0 = pos[ia], ay0 = pos[ia + 1], az0 = pos[ia + 2];
        const bx0 = pos[ib], by0 = pos[ib + 1], bz0 = pos[ib + 2];
        const cx0 = pos[ic], cy0 = pos[ic + 1], cz0 = pos[ic + 2];

        // Check vertices + centroid + edge midpoints
        const samples = [
          [ax0, ay0, az0],
          [bx0, by0, bz0],
          [cx0, cy0, cz0],
          [(ax0 + bx0 + cx0) / 3, (ay0 + by0 + cy0) / 3, (az0 + bz0 + cz0) / 3],
          [(ax0 + bx0) * 0.5, (ay0 + by0) * 0.5, (az0 + bz0) * 0.5],
          [(bx0 + cx0) * 0.5, (by0 + cy0) * 0.5, (bz0 + cz0) * 0.5],
          [(cx0 + ax0) * 0.5, (cy0 + ay0) * 0.5, (cz0 + az0) * 0.5],
        ];
        for (const [px, py, pz] of samples) {
          const rx = px - cx, ry = py - cy, rz = pz - cz;
          const h = rx * nx + ry * ny + rz * nz;
          if (h < lo || h > hi) continue;
          const dx = rx - nx * h;
          const dy = ry - ny * h;
          const dz = rz - nz * h;
          if (dx * dx + dy * dy + dz * dz < rEffSq) return true;
        }
      }
    }

    // Also handle a small cylinder wholly inside a big box face: test cylinder mid-axis point
    // against the solid's faces via simple X-ray parity.
    const midH = (lo + hi) * 0.5;
    const mx = cx + nx * midH;
    const my = cy + ny * midH;
    const mz = cz + nz * midH;
    if (mx >= minX && mx <= maxX && my >= minY && my <= maxY && mz >= minZ && mz <= maxZ) {
      let crossings = 0;
      for (const face of solid.faces) {
        const pos = face.positions;
        const idx = face.indices;
        for (let i = 0; i < idx.length; i += 3) {
          const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
          if (
            rayPlusXHitsTriangle(
              mx, my, mz,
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

function rayPlusXHitsTriangle(
  ox: number, oy: number, oz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): boolean {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  // dir = (1, 0, 0) -> p = dir x e2 = (0, -e2z, e2y)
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

function autoOperationFor(
  center: Vec3 | null,
  plane: PrimitivePlane | null,
  diameterStr: string,
  heightStr: string,
  operationChosen: boolean,
  currentOp: PrimitiveOperation,
): PrimitiveOperation {
  if (operationChosen || !center || !plane) return currentOp;
  const d = parseCylinderDiameterMm(diameterStr);
  const h = parseCylinderHeightMm(heightStr);
  if (!d || !h) return 'new_body';
  const solids = useKernelStore.getState().solids;
  if (cylinderOverlapsAnySolid(center, plane.normal, d / 2, h, solids)) {
    return 'cut';
  }
  if (plane.kind === 'face' && plane.body && h > 0) {
    return 'join';
  }
  return 'new_body';
}

export const useCylinderStore = create<CylinderState>((set, get) => ({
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
  height: DEFAULT_HEIGHT,
  heightTyped: false,
  operation: 'new_body',
  operationChosen: false,
  bodyId: null,
  showOriginPicker: true,
  error: null,

  open: () => {
    clearHeldPrimitivePreview();
    activateTool('cylinder');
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
    activateTool('cylinder');
    rollBeforeFeature(feature.id);
    const params = feature.params as {
      diameter?: ExpressionInput;
      height?: ExpressionInput;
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
    const rawH = params.height;
    const height =
      typeof rawH === 'number'
        ? formatUserLength(rawH)
        : typeof rawH === 'string'
          ? rawH
          : rawH && typeof rawH === 'object' && 'expr' in rawH
            ? String((rawH as { expr: unknown }).expr)
            : rawH && typeof rawH === 'object' && 'raw' in rawH
              ? String((rawH as { raw: unknown }).raw)
              : DEFAULT_HEIGHT;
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
      height,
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
      centerUv: null,
      center: null,
      hoverPlane: null,
      hoverCenter: null,
      diameter: DEFAULT_DIAMETER,
      diameterTyped: false,
      height: DEFAULT_HEIGHT,
      heightTyped: false,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      showOriginPicker: false,
      error: null,
    });
    if (wasActive) deactivateTool('cylinder');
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
    queueMicrotask(() => requestDragFocus('cylinder-diameter'));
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
    const valid = parseCylinderDiameterMm(nextDiam);
    if (!valid || valid <= 0) {
      set({ error: 'Enter or click a diameter greater than 0.' });
      return;
    }
    const nextOp = autoOperationFor(
      s.center,
      s.plane,
      nextDiam,
      s.height,
      s.operationChosen,
      s.operation,
    );
    set({
      diameter: nextDiam,
      step: 'size',
      heightTyped: false,
      operation: nextOp,
      error: null,
    });
    queueMicrotask(() => requestDragFocus('cylinder-height'));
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
        ? autoOperationFor(s.center, s.plane, value, s.height, s.operationChosen, s.operation)
        : s.operation;
    set({
      diameter: value,
      diameterTyped: source === 'type',
      operation: nextOp,
      error: null,
    });
  },

  setHeight: (value, source = 'type') => {
    const s = get();
    const nextOp = autoOperationFor(
      s.center,
      s.plane,
      s.diameter,
      value,
      s.operationChosen,
      s.operation,
    );
    set({
      height: value,
      heightTyped: source === 'type',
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
    const diamMm = parseCylinderDiameterMm(s.diameter);
    if (!diamMm || diamMm <= 0) {
      set({ error: 'Enter a diameter greater than 0.' });
      return false;
    }
    const heightMm = parseCylinderHeightMm(s.height);
    if (!heightMm) {
      set({ error: 'Enter a non-zero height.' });
      return false;
    }

    const docStore = useDocumentStore.getState();
    const ctx = parameterContext(docStore.document);
    const diamExpr = toLengthExpression(s.diameter.trim() || formatUserLength(diamMm), ctx);
    const heightExpr = toLengthExpression(s.height.trim() || formatUserLength(heightMm), ctx);

    if (s.editingId) {
      const featureId = s.editingId;
      docStore.dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: featureId,
          params: {
            diameter: diamExpr,
            height: heightExpr,
            center: s.center,
            ...(s.centerUv ? { centerUv: s.centerUv } : {}),
            plane: s.plane,
            operation: s.operation,
            ...(s.bodyId ? { body: s.bodyId } : {}),
          },
        },
        meta: { source: 'ui', label: 'Edit Cylinder' },
      });
      resumeFeatureTip();
    } else {
      docStore.dispatch({
        type: 'solid.cylinder',
        version: 1,
        params: {
          diameter: diamExpr,
          height: heightExpr,
          center: s.center,
          ...(s.centerUv ? { centerUv: s.centerUv } : {}),
          plane: s.plane,
          ...(s.faceRef ? { faceRef: s.faceRef } : {}),
          operation: s.operation,
          ...(s.bodyId ? { body: s.bodyId } : {}),
        },
        meta: { source: 'ui', label: 'Cylinder' },
      });
    }

    holdPrimitivePreview('cylinder');
    s.close();
    return true;
  },
}));

registerToolSession({
  id: 'cylinder',
  section: 'Primitives',
  isActive: () => useCylinderStore.getState().active,
  close: () => useCylinderStore.getState().close(),
});
