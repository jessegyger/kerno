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
import { formatSketchMm } from '../sketch/snaps';
import { requestDragFocus } from '../ui/dragInput';
import type { SphereHoverCenter, SphereHoverPlane } from './sphereSession';
import { clearHeldPrimitivePreview, holdPrimitivePreview } from './primitivePreviewHold';
import type { CoilSection } from './coil';
import './coil';
import type { PrimitiveOperation, PrimitivePlane, Vec3 } from './sphere';

export type CoilStep = 'pick-plane' | 'pick-center' | 'pick-diameter' | 'size';

export type CoilHoverPlane = SphereHoverPlane;
export type CoilHoverCenter = SphereHoverCenter;

const DEFAULT_DIAMETER = '40';
const DEFAULT_HEIGHT = '40';
const DEFAULT_REVOLUTIONS = '3';
const DEFAULT_SECTION_SIZE = '5';
const DEFAULT_ANGLE = '0';

export interface CoilState {
  active: boolean;
  editingId: string | null;
  step: CoilStep;
  plane: PrimitivePlane | null;
  faceRef: TopoRef | null;
  centerUv: [number, number] | null;
  center: Vec3 | null;
  hoverPlane: CoilHoverPlane | null;
  hoverCenter: CoilHoverCenter | null;
  diameter: string;
  diameterTyped: boolean;
  height: string;
  heightTyped: boolean;
  revolutions: string;
  sectionSize: string;
  section: CoilSection;
  angle: string;
  operation: PrimitiveOperation;
  operationChosen: boolean;
  bodyId: string | null;
  showOriginPicker: boolean;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setHoverPlane: (hover: CoilHoverPlane | null) => void;
  setHoverCenter: (hover: CoilHoverCenter | null) => void;
  pickPlane: (plane: PrimitivePlane, faceRef?: TopoRef | null) => void;
  pickCenter: (uv: [number, number], worldPoint: Vec3) => void;
  previewDiameter: (mm: number) => void;
  confirmDiameter: (mm?: number) => void;
  repickPlane: () => void;
  repickCenter: () => void;
  setDiameter: (value: string, source?: 'type' | 'drag') => void;
  setHeight: (value: string, source?: 'type' | 'drag') => void;
  setRevolutions: (value: string) => void;
  setSectionSize: (value: string, source?: 'type' | 'drag') => void;
  setSection: (section: CoilSection) => void;
  setAngle: (value: string, source?: 'type' | 'drag') => void;
  setOperation: (op: PrimitiveOperation) => void;
  commit: () => boolean;
}

export function parseCoilPositiveMm(text: string): number | null {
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

export function parseCoilSignedMm(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const doc = useDocumentStore.getState().document;
    const mm = lengthMm(trimmed, parameterContext(doc));
    return Number.isFinite(mm) && Math.abs(mm) > 1e-4 ? mm : null;
  } catch {
    return null;
  }
}

export function parseCoilRevolutions(text: string): number | null {
  const n = Number.parseFloat(text.trim());
  return Number.isFinite(n) && n >= 0.25 && n <= 100 ? n : null;
}

export function parseCoilAngleDeg(text: string): number | null {
  const trimmed = text.trim().replace(/°$/, '');
  if (!trimmed) return 0;
  const n = Number.parseFloat(trimmed);
  return Number.isFinite(n) && n >= -60 && n <= 60 ? n : null;
}

function coilOverlapsAnySolid(
  center: Vec3,
  plane: PrimitivePlane,
  radius: number,
  height: number,
  sectionR: number,
  solids: { faces: { positions: Float32Array; indices: Uint32Array }[] }[],
): boolean {
  const absH = Math.abs(height);
  if (!(radius > 0) || !(absH > 0) || !(sectionR > 0) || solids.length === 0) return false;
  const [cx, cy, cz] = center;
  const [nx, ny, nz] = plane.normal;
  const outerR = radius + sectionR;
  const lo = Math.min(0, height) - sectionR;
  const hi = Math.max(0, height) + sectionR;
  const pad = outerR + absH;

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
      maxX < cx - pad || minX > cx + pad ||
      maxY < cy - pad || minY > cy + pad ||
      maxZ < cz - pad || minZ > cz + pad
    ) {
      continue;
    }

    // Check if any solid vertex/centroid falls inside the annular envelope of the coil
    const rMin = Math.max(0, radius - sectionR * 0.9);
    const rMax = radius + sectionR * 0.9;
    const hLo = lo + sectionR * 0.25;
    const hHi = hi - sectionR * 0.25;
    for (const face of solid.faces) {
      const pos = face.positions;
      for (let i = 0; i < pos.length; i += 3) {
        const rx = pos[i] - cx, ry = pos[i + 1] - cy, rz = pos[i + 2] - cz;
        const h = rx * nx + ry * ny + rz * nz;
        if (h < hLo || h > hHi) continue;
        const r = Math.hypot(rx - nx * h, ry - ny * h, rz - nz * h);
        if (r >= rMin && r <= rMax) return true;
      }
    }

    // Check 12 sample points along the helix against solid AABB (fast thread-cut trigger)
    const [xx, xy, xz] = plane.x;
    const [yx, yy, yz] = plane.y;
    for (let k = 1; k <= 11; k += 1) {
      const t = k / 12;
      const a = t * Math.PI * 6;
      const px = cx + xx * Math.cos(a) * radius + yx * Math.sin(a) * radius + nx * height * t;
      const py = cy + xy * Math.cos(a) * radius + yy * Math.sin(a) * radius + ny * height * t;
      const pz = cz + xz * Math.cos(a) * radius + yz * Math.sin(a) * radius + nz * height * t;
      if (px > minX + 0.05 && px < maxX - 0.05 && py > minY + 0.05 && py < maxY - 0.05 && pz > minZ + 0.05 && pz < maxZ - 0.05) {
        return true;
      }
    }
  }
  return false;
}

function autoCoilOperation(
  center: Vec3 | null,
  plane: PrimitivePlane | null,
  diameterStr: string,
  heightStr: string,
  sectionSizeStr: string,
  operationChosen: boolean,
  currentOp: PrimitiveOperation,
): PrimitiveOperation {
  if (operationChosen || !center || !plane) return currentOp;
  const d = parseCoilPositiveMm(diameterStr);
  const h = parseCoilSignedMm(heightStr);
  const sec = parseCoilPositiveMm(sectionSizeStr);
  if (!d || !h || !sec) return 'new_body';
  const solids = useKernelStore.getState().solids;
  return coilOverlapsAnySolid(center, plane, d / 2, h, sec / 2, solids) ? 'cut' : 'new_body';
}

export const useCoilStore = create<CoilState>((set, get) => ({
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
  revolutions: DEFAULT_REVOLUTIONS,
  sectionSize: DEFAULT_SECTION_SIZE,
  section: 'circular',
  angle: DEFAULT_ANGLE,
  operation: 'new_body',
  operationChosen: false,
  bodyId: null,
  showOriginPicker: true,
  error: null,

  open: () => {
    clearHeldPrimitivePreview();
    activateTool('coil');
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
      revolutions: DEFAULT_REVOLUTIONS,
      sectionSize: DEFAULT_SECTION_SIZE,
      section: 'circular',
      angle: DEFAULT_ANGLE,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      showOriginPicker: true,
      error: null,
    });
  },

  edit: (feature) => {
    activateTool('coil');
    rollBeforeFeature(feature.id);
    const params = feature.params as {
      diameter?: ExpressionInput;
      height?: ExpressionInput;
      revolutions?: number;
      sectionSize?: ExpressionInput;
      section?: CoilSection;
      angle?: number;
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
    const readExpr = (raw: ExpressionInput | undefined, fallback: string) =>
      typeof raw === 'number'
        ? formatSketchMm(raw)
        : typeof raw === 'string'
          ? raw
          : raw && typeof raw === 'object' && 'expr' in raw
            ? String((raw as { expr: unknown }).expr)
            : raw && typeof raw === 'object' && 'raw' in raw
              ? String((raw as { raw: unknown }).raw)
              : fallback;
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
      diameter: readExpr(params.diameter, DEFAULT_DIAMETER),
      diameterTyped: false,
      height: readExpr(params.height, DEFAULT_HEIGHT),
      heightTyped: false,
      revolutions: String(params.revolutions ?? DEFAULT_REVOLUTIONS),
      sectionSize: readExpr(params.sectionSize, DEFAULT_SECTION_SIZE),
      section: params.section ?? 'circular',
      angle: String(params.angle ?? DEFAULT_ANGLE),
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
      revolutions: DEFAULT_REVOLUTIONS,
      sectionSize: DEFAULT_SECTION_SIZE,
      section: 'circular',
      angle: DEFAULT_ANGLE,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      showOriginPicker: false,
      error: null,
    });
    if (wasActive) deactivateTool('coil');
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
    queueMicrotask(() => requestDragFocus('coil-diameter'));
  },

  previewDiameter: (mm) => {
    if (!(mm > 0)) return;
    const s = get();
    if (s.step !== 'pick-diameter' || s.diameterTyped) return;
    set({ diameter: formatSketchMm(mm), error: null });
  },

  confirmDiameter: (mm) => {
    const s = get();
    const nextDiam = mm && mm > 0 ? formatSketchMm(mm) : s.diameter;
    const d = parseCoilPositiveMm(nextDiam);
    if (!d) {
      set({ error: 'Enter or click a diameter greater than 0.' });
      return;
    }
    const nextOp = autoCoilOperation(
      s.center,
      s.plane,
      nextDiam,
      s.height,
      s.sectionSize,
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
    queueMicrotask(() => requestDragFocus('coil-height'));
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
        ? autoCoilOperation(s.center, s.plane, value, s.height, s.sectionSize, s.operationChosen, s.operation)
        : s.operation;
    set({ diameter: value, diameterTyped: source === 'type', operation: nextOp, error: null });
  },

  setHeight: (value, source = 'type') => {
    const s = get();
    const nextOp = autoCoilOperation(
      s.center,
      s.plane,
      s.diameter,
      value,
      s.sectionSize,
      s.operationChosen,
      s.operation,
    );
    set({ height: value, heightTyped: source === 'type', operation: nextOp, error: null });
  },

  setRevolutions: (revolutions) => set({ revolutions, error: null }),

  setSectionSize: (value, _source = 'type') => {
    const s = get();
    const nextOp = autoCoilOperation(
      s.center,
      s.plane,
      s.diameter,
      s.height,
      value,
      s.operationChosen,
      s.operation,
    );
    set({ sectionSize: value, operation: nextOp, error: null });
  },

  setSection: (section) => set({ section, error: null }),

  setAngle: (angle, _source = 'type') => set({ angle, error: null }),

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
    const d = parseCoilPositiveMm(s.diameter);
    const h = parseCoilSignedMm(s.height);
    const rev = parseCoilRevolutions(s.revolutions);
    const sec = parseCoilPositiveMm(s.sectionSize);
    const angleDeg = parseCoilAngleDeg(s.angle);
    if (!d || !h || !rev || !sec || angleDeg === null) {
      set({ error: 'Enter valid diameter, height, revolutions, section size, and angle (-60° to 60°).' });
      return false;
    }
    const pitch = Math.abs(h) / rev;
    if (sec >= pitch * 0.98) {
      set({ error: `Section size must be smaller than pitch (${formatSketchMm(pitch)} mm).` });
      return false;
    }
    if (sec >= d * 0.98) {
      set({ error: 'Section size must be smaller than diameter.' });
      return false;
    }

    const docStore = useDocumentStore.getState();
    const diamExpr = toExpression(s.diameter.trim() || formatSketchMm(d), 'length');
    const heightExpr = toExpression(s.height.trim() || formatSketchMm(h), 'length');
    const secExpr = toExpression(s.sectionSize.trim() || formatSketchMm(sec), 'length');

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
            revolutions: rev,
            sectionSize: secExpr,
            section: s.section,
            angle: angleDeg,
            center: s.center,
            ...(s.centerUv ? { centerUv: s.centerUv } : {}),
            plane: s.plane,
            operation: s.operation,
            ...(s.bodyId ? { body: s.bodyId } : {}),
          },
        },
        meta: { source: 'ui', label: 'Edit Coil' },
      });
      resumeFeatureTip();
    } else {
      docStore.dispatch({
        type: 'solid.coil',
        version: 1,
        params: {
          diameter: diamExpr,
          height: heightExpr,
          revolutions: rev,
          sectionSize: secExpr,
          section: s.section,
          angle: angleDeg,
          center: s.center,
          ...(s.centerUv ? { centerUv: s.centerUv } : {}),
          plane: s.plane,
          ...(s.faceRef ? { faceRef: s.faceRef } : {}),
          operation: s.operation,
          ...(s.bodyId ? { body: s.bodyId } : {}),
        },
        meta: { source: 'ui', label: 'Coil' },
      });
    }

    holdPrimitivePreview('coil');
    s.close();
    return true;
  },
}));

registerToolSession({
  id: 'coil',
  section: 'Primitives',
  isActive: () => useCoilStore.getState().active,
  close: () => useCoilStore.getState().close(),
});
