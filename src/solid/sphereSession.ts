import { create } from 'zustand';
import { resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useDocumentStore } from '../core/commands/store';
import type { FeatureNode } from '../core/document/types';
import {
  lengthMm,
  parameterContext,
  toExpression,
  type ExpressionInput,
} from '../core/expressions/parameters';
import type { TopoRef } from '../core/naming/topoRef';
import { useKernelStore } from '../kernel/client';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import type { PlaneId } from '../sketch/placement';
import { formatSketchMm } from '../sketch/snaps';
import { requestDragFocus } from '../ui/dragInput';
import './sphere';
import type { PrimitiveOperation, PrimitivePlane, Vec3 } from './sphere';
import { spherePreviewDocument } from './spherePreview';

function syncSphereKernelPreview(state: {
  active: boolean;
  step: SphereStep;
  center: Vec3 | null;
  centerUv: [number, number] | null;
  plane: PrimitivePlane | null;
  faceRef: TopoRef | null;
  diameter: string;
  operation: PrimitiveOperation;
  bodyId: string | null;
}): void {
  const ks = useKernelStore.getState();
  if (
    !state.active ||
    state.step !== 'size' ||
    !state.center ||
    (state.operation !== 'cut' && state.operation !== 'intersect')
  ) {
    if (ks.previewSolids || ks.previewError) ks.clearPreview();
    return;
  }
  const mm = parseSphereDiameterMm(state.diameter);
  if (!mm || mm <= 0) {
    if (ks.previewSolids || ks.previewError) ks.clearPreview();
    return;
  }
  ks.regeneratePreview(
    spherePreviewDocument(useDocumentStore.getState().document, {
      diameter: state.diameter.trim() || formatSketchMm(mm),
      center: state.center,
      centerUv: state.centerUv,
      plane: state.plane,
      faceRef: state.faceRef,
      operation: state.operation,
      body: state.bodyId,
    }),
  );
}

export type SphereStep = 'pick-plane' | 'pick-center' | 'size';

export type SphereHoverPlane =
  | { kind: 'datum'; datum: PlaneId }
  | { kind: 'construction'; id: string }
  | { kind: 'face'; key: string };

export interface SphereHoverCenter {
  point: Vec3;
  uv: [number, number];
  snappedOrigin: boolean;
}

const DEFAULT_DIAMETER = '40';

export interface SphereState {
  active: boolean;
  editingId: string | null;
  step: SphereStep;
  plane: PrimitivePlane | null;
  faceRef: TopoRef | null;
  centerUv: [number, number] | null;
  center: Vec3 | null;
  hoverPlane: SphereHoverPlane | null;
  hoverCenter: SphereHoverCenter | null;
  diameter: string;
  diameterTyped: boolean;
  diameterArmed: boolean;
  operation: PrimitiveOperation;
  operationChosen: boolean;
  bodyId: string | null;
  showOriginPicker: boolean;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setHoverPlane: (hover: SphereHoverPlane | null) => void;
  setHoverCenter: (hover: SphereHoverCenter | null) => void;
  pickPlane: (plane: PrimitivePlane, faceRef?: TopoRef | null) => void;
  pickCenter: (uv: [number, number], worldPoint: Vec3) => void;
  repickPlane: () => void;
  repickCenter: () => void;
  setDiameter: (value: string, source?: 'type' | 'drag') => void;
  armDiameter: () => void;
  setOperation: (op: PrimitiveOperation) => void;
  commit: () => boolean;
}

export function parseSphereDiameterMm(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const doc = useDocumentStore.getState().document;
    const mm = lengthMm(trimmed, parameterContext(doc));
    return Number.isFinite(mm) && mm > 0 ? mm : null;
  } catch {
    return null;
  }
}

/**
 * Returns true when a sphere at `center` with `radius` actually penetrates/clips
 * any existing solid body (with a small grazing margin so merely touching doesn't trigger Cut).
 */
export function sphereOverlapsAnySolid(
  center: Vec3,
  radius: number,
  solids: { faces: { positions: Float32Array; indices: Uint32Array }[] }[],
): boolean {
  if (!(radius > 0) || solids.length === 0) return false;
  const margin = Math.min(0.05, radius * 0.02);
  const rEff = radius - margin;
  if (!(rEff > 0)) return false;
  const rEffSq = rEff * rEff;
  const [cx, cy, cz] = center;

  for (const solid of solids) {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let hasVerts = false;

    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i];
        const y = pos[i + 1];
        const z = pos[i + 2];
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

    // Fast AABB distance reject
    const qx = Math.max(minX, Math.min(cx, maxX));
    const qy = Math.max(minY, Math.min(cy, maxY));
    const qz = Math.max(minZ, Math.min(cz, maxZ));
    const aabbDistSq = (cx - qx) ** 2 + (cy - qy) ** 2 + (cz - qz) ** 2;
    if (aabbDistSq >= rEffSq) continue;

    // If center is inside the AABB, or any triangle vertex/centroid is within rEff, check faces
    for (const face of solid.faces) {
      const pos = face.positions;
      const idx = face.indices;
      for (let i = 0; i < idx.length; i += 3) {
        const ia = idx[i] * 3;
        const ib = idx[i + 1] * 3;
        const ic = idx[i + 2] * 3;
        if (
          pointTriangleDistSq(
            cx,
            cy,
            cz,
            pos[ia],
            pos[ia + 1],
            pos[ia + 2],
            pos[ib],
            pos[ib + 1],
            pos[ib + 2],
            pos[ic],
            pos[ic + 1],
            pos[ic + 2],
          ) < rEffSq
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function pointTriangleDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx);
    const dy = py - (ay + v * aby);
    const dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx);
    const dy = py - (ay + w * acy);
    const dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = px - (bx + w * (cx - bx));
    const dy = py - (by + w * (cy - by));
    const dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

export const useSphereStore = create<SphereState>((set, get) => ({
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
  diameterArmed: false,
  operation: 'new_body',
  operationChosen: false,
  bodyId: null,
  showOriginPicker: false,
  error: null,

  open: () => {
    activateTool('sphere', 'Primitives');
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
      diameterArmed: false,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      showOriginPicker: true,
      error: null,
    });
  },

  edit: (feature) => {
    activateTool('sphere', 'Primitives');
    rollBeforeFeature(feature.id);
    const params = feature.params as {
      diameter?: ExpressionInput;
      center?: Vec3;
      centerUv?: [number, number];
      plane?: PrimitivePlane;
      operation?: PrimitiveOperation;
      body?: string;
    };
    const rawDiam = params.diameter;
    const rawExpr =
      rawDiam !== undefined ? toExpression(rawDiam, 'length').expr : DEFAULT_DIAMETER;
    const diameter = rawExpr.replace(/\s*mm$/i, '');
    const storedFaceRef =
      feature.refs.face && !Array.isArray(feature.refs.face) && feature.refs.face.kind === 'topo'
        ? (feature.refs.face as TopoRef)
        : null;
    const plane: PrimitivePlane = params.plane ?? {
      kind: 'datum',
      datum: 'xy',
      origin: [0, 0, 0],
      x: [1, 0, 0],
      y: [0, 1, 0],
      normal: [0, 0, 1],
    };
    const center: Vec3 = Array.isArray(params.center) ? params.center : [0, 0, 0];
    const centerUv: [number, number] = Array.isArray(params.centerUv)
      ? params.centerUv
      : [0, 0];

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
      diameterArmed: false,
      operation: params.operation ?? 'new_body',
      operationChosen: true,
      bodyId: typeof params.body === 'string' ? params.body : plane.body ?? null,
      showOriginPicker: false,
      error: null,
    });
    syncSphereKernelPreview(get());
  },

  close: () => {
    const wasActive = get().active;
    if (get().editingId) resumeFeatureTip();
    const ks = useKernelStore.getState();
    if (!ks.previewCommitHeld && (ks.previewSolids || ks.previewError)) {
      ks.clearPreview();
    }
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
      diameterArmed: false,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      showOriginPicker: false,
      error: null,
    });
    if (wasActive) deactivateTool('sphere');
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
    const s = get();
    const solids = useKernelStore.getState().solids;
    const diam = parseSphereDiameterMm(s.diameter) ?? 40;
    const autoOp: PrimitiveOperation = sphereOverlapsAnySolid(worldPoint, diam / 2, solids)
      ? 'cut'
      : 'new_body';
    set({
      centerUv: uv,
      center: worldPoint,
      step: 'size',
      hoverCenter: null,
      diameterArmed: true,
      diameterTyped: false,
      operation: s.operationChosen ? s.operation : autoOp,
      error: null,
    });
    queueMicrotask(() => requestDragFocus('sphere-diameter'));
    syncSphereKernelPreview(get());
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
    syncSphereKernelPreview(get());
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
    syncSphereKernelPreview(get());
  },

  setDiameter: (value, source = 'type') => {
    const s = get();
    let nextOp = s.operation;
    if (!s.operationChosen && s.center) {
      const mm = parseSphereDiameterMm(value);
      if (mm && mm > 0) {
        const solids = useKernelStore.getState().solids;
        nextOp = sphereOverlapsAnySolid(s.center, mm / 2, solids) ? 'cut' : 'new_body';
      } else {
        nextOp = 'new_body';
      }
    }
    set({
      diameter: value,
      diameterTyped: source === 'type',
      operation: nextOp,
      error: null,
    });
    syncSphereKernelPreview(get());
  },

  armDiameter: () => set({ diameterArmed: true }),

  setOperation: (operation) => {
    set({ operation, operationChosen: true, error: null });
    syncSphereKernelPreview(get());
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
    const mm = parseSphereDiameterMm(s.diameter);
    if (!mm || mm <= 0) {
      set({ error: 'Enter a diameter greater than 0.' });
      return false;
    }
    const docStore = useDocumentStore.getState();
    const expr = toExpression(s.diameter.trim() || formatSketchMm(mm), 'length');
    const ks = useKernelStore.getState();
    if (ks.previewSolids && ks.previewSolids.length > 0 && !ks.previewError) {
      ks.holdPreview();
    }

    if (s.editingId) {
      const featureId = s.editingId;
      docStore.dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: featureId,
          params: {
            diameter: expr,
            center: s.center,
            ...(s.centerUv ? { centerUv: s.centerUv } : {}),
            plane: s.plane,
            operation: s.operation,
            ...(s.bodyId ? { body: s.bodyId } : {}),
          },
        },
        meta: { source: 'ui', label: 'Edit Sphere' },
      });
      resumeFeatureTip();
    } else {
      docStore.dispatch({
        type: 'solid.sphere',
        version: 1,
        params: {
          diameter: expr,
          center: s.center,
          ...(s.centerUv ? { centerUv: s.centerUv } : {}),
          plane: s.plane,
          ...(s.faceRef ? { faceRef: s.faceRef } : {}),
          operation: s.operation,
          ...(s.bodyId ? { body: s.bodyId } : {}),
        },
        meta: { source: 'ui', label: 'Sphere' },
      });
    }

    s.close();
    return true;
  },
}));

registerToolSession({
  id: 'sphere',
  section: 'Primitives',
  isActive: () => useSphereStore.getState().active,
  close: () => useSphereStore.getState().close(),
});
