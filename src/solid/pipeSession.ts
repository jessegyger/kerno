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
import { useKernelStore } from '../kernel/client';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { formatSketchMm } from '../sketch/snaps';
import { requestDragFocus } from '../ui/dragInput';
import { clearHeldPrimitivePreview, holdPrimitivePreview } from './primitivePreviewHold';
import type { PipePathSpec, PipeSection } from './pipe';
import './pipe';
import type { PrimitiveOperation, Vec3 } from './sphere';

export type PipeStep = 'pick-path' | 'size';

const DEFAULT_SECTION_SIZE = '10';
const DEFAULT_WALL_THICKNESS = '2';

export interface PipeState {
  active: boolean;
  editingId: string | null;
  step: PipeStep;
  path: PipePathSpec | null;
  hoverPath: PipePathSpec | null;
  sectionSize: string;
  sectionTyped: boolean;
  distance: string;
  flip: boolean;
  section: PipeSection;
  hollow: boolean;
  wallThickness: string;
  operation: PrimitiveOperation;
  operationChosen: boolean;
  bodyId: string | null;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setHoverPath: (hover: PipePathSpec | null) => void;
  pickPath: (path: PipePathSpec) => void;
  repickPath: () => void;
  setSectionSize: (value: string, source?: 'type' | 'drag') => void;
  setDistance: (value: string, source?: 'type' | 'drag') => void;
  toggleFlip: () => void;
  setSection: (section: PipeSection) => void;
  setHollow: (hollow: boolean) => void;
  setWallThickness: (value: string) => void;
  setOperation: (op: PrimitiveOperation) => void;
  commit: () => boolean;
}

export function parsePipeDistance(text: string): number {
  const n = Number.parseFloat(text.trim());
  if (!Number.isFinite(n)) return 1;
  return Math.max(0.01, Math.min(1, n));
}

export function parsePipePositiveMm(text: string): number | null {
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

function pipeOverlapsAnySolid(
  path: PipePathSpec | null,
  radius: number,
  solids: { faces: { positions: Float32Array; indices: Uint32Array }[] }[],
): boolean {
  if (!path || path.points.length < 2 || !(radius > 0) || solids.length === 0) return false;
  if (path.kind === 'edge') return true;
  const pts = path.points;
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
    const step = Math.max(1, Math.floor(pts.length / 16));
    for (let i = 0; i < pts.length; i += step) {
      const [px, py, pz] = pts[i];
      if (
        px > minX - radius * 0.5 && px < maxX + radius * 0.5 &&
        py > minY - radius * 0.5 && py < maxY + radius * 0.5 &&
        pz > minZ - radius * 0.5 && pz < maxZ + radius * 0.5
      ) {
        return true;
      }
    }
  }
  return false;
}

function autoPipeOperation(
  path: PipePathSpec | null,
  sectionSizeStr: string,
  operationChosen: boolean,
  currentOp: PrimitiveOperation,
): PrimitiveOperation {
  if (operationChosen || !path) return currentOp;
  const size = parsePipePositiveMm(sectionSizeStr);
  if (!size) return 'new_body';
  const solids = useKernelStore.getState().solids;
  return pipeOverlapsAnySolid(path, size * 0.5, solids) ? 'cut' : 'new_body';
}

export const usePipeStore = create<PipeState>((set, get) => ({
  active: false,
  editingId: null,
  step: 'pick-path',
  path: null,
  hoverPath: null,
  sectionSize: DEFAULT_SECTION_SIZE,
  sectionTyped: false,
  distance: '1',
  flip: false,
  section: 'circular',
  hollow: false,
  wallThickness: DEFAULT_WALL_THICKNESS,
  operation: 'new_body',
  operationChosen: false,
  bodyId: null,
  error: null,

  open: () => {
    clearHeldPrimitivePreview();
    activateTool('pipe');
    set({
      active: true,
      editingId: null,
      step: 'pick-path',
      path: null,
      hoverPath: null,
      sectionSize: DEFAULT_SECTION_SIZE,
      sectionTyped: false,
      section: 'circular',
      hollow: false,
      wallThickness: DEFAULT_WALL_THICKNESS,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      error: null,
    });
  },

  edit: (feature) => {
    activateTool('pipe');
    rollBeforeFeature(feature.id);
    const params = feature.params as {
      path?: PipePathSpec;
      sectionSize?: ExpressionInput;
      distance?: number;
      flip?: boolean;
      section?: PipeSection;
      hollow?: boolean;
      wallThickness?: ExpressionInput;
      operation?: PrimitiveOperation;
      body?: string;
    };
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

    set({
      active: true,
      editingId: feature.id,
      step: params.path ? 'size' : 'pick-path',
      path: params.path ?? null,
      hoverPath: null,
      sectionSize: readExpr(params.sectionSize, DEFAULT_SECTION_SIZE),
      sectionTyped: false,
      distance: String(params.distance ?? 1),
      flip: Boolean(params.flip),
      section: params.section ?? 'circular',
      hollow: Boolean(params.hollow),
      wallThickness: readExpr(params.wallThickness, DEFAULT_WALL_THICKNESS),
      operation: params.operation ?? 'new_body',
      operationChosen: true,
      bodyId: typeof params.body === 'string' ? params.body : params.path?.bodyId ?? null,
      error: null,
    });
  },

  close: () => {
    const wasActive = get().active;
    if (get().editingId) resumeFeatureTip();
    set({
      active: false,
      editingId: null,
      step: 'pick-path',
      path: null,
      hoverPath: null,
      sectionSize: DEFAULT_SECTION_SIZE,
      sectionTyped: false,
      section: 'circular',
      hollow: false,
      wallThickness: DEFAULT_WALL_THICKNESS,
      operation: 'new_body',
      operationChosen: false,
      bodyId: null,
      error: null,
    });
    if (wasActive) deactivateTool('pipe');
  },

  setHoverPath: (hoverPath) => {
    const cur = get().hoverPath;
    if (cur === hoverPath) return;
    if (
      cur &&
      hoverPath &&
      cur.kind === hoverPath.kind &&
      cur.sketchId === hoverPath.sketchId &&
      cur.edgeName === hoverPath.edgeName &&
      cur.bodyId === hoverPath.bodyId &&
      cur.points.length === hoverPath.points.length &&
      (cur.itemIds?.join(',') ?? '') === (hoverPath.itemIds?.join(',') ?? '')
    ) {
      return;
    }
    set({ hoverPath });
  },

  pickPath: (path) => {
    const s = get();
    const nextOp = autoPipeOperation(path, s.sectionSize, s.operationChosen, s.operation);
    set({
      path,
      hoverPath: null,
      step: 'size',
      sectionTyped: false,
      distance: '1',
      flip: false,
      bodyId: path.bodyId ?? null,
      operation: nextOp,
      error: null,
    });
    queueMicrotask(() => requestDragFocus('pipe-section'));
  },

  repickPath: () => {
    set({
      step: 'pick-path',
      path: null,
      hoverPath: null,
      distance: '1',
      flip: false,
      error: null,
    });
  },

  setSectionSize: (value, source = 'type') => {
    const s = get();
    const nextOp =
      s.step === 'size'
        ? autoPipeOperation(s.path, value, s.operationChosen, s.operation)
        : s.operation;
    set({ sectionSize: value, sectionTyped: source === 'type', operation: nextOp, error: null });
  },

  setDistance: (distance, _source = 'type') => set({ distance, error: null }),
  toggleFlip: () => set((s) => ({ flip: !s.flip, error: null })),

  setSection: (section) => set({ section, error: null }),
  setHollow: (hollow) => set({ hollow, error: null }),
  setWallThickness: (wallThickness) => set({ wallThickness, error: null }),
  setOperation: (operation) => set({ operation, operationChosen: true, error: null }),

  commit: () => {
    const s = get();
    if (!s.active) return false;
    if (!s.path || s.path.segments.length === 0) {
      set({ error: 'Select a sketch curve or solid edge as the pipe path first.' });
      return false;
    }
    const sec = parsePipePositiveMm(s.sectionSize);
    if (!sec) {
      set({ error: 'Enter a section size greater than 0.' });
      return false;
    }
    let wall = 0;
    if (s.hollow) {
      const parsedWall = parsePipePositiveMm(s.wallThickness);
      if (!parsedWall || parsedWall * 2 >= sec * 0.96) {
        set({ error: `Wall thickness must be > 0 and less than ${formatSketchMm(sec * 0.48)} mm.` });
        return false;
      }
      wall = parsedWall;
    }

    const docStore = useDocumentStore.getState();
    const secExpr = toExpression(s.sectionSize.trim() || formatSketchMm(sec), 'length');
    const distVal = parsePipeDistance(s.distance);
    const wallExpr = toExpression(
      s.hollow ? s.wallThickness.trim() || formatSketchMm(wall) : '2 mm',
      'length',
    );

    if (s.editingId) {
      docStore.dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: s.editingId,
          params: {
            path: s.path,
            sectionSize: secExpr,
            distance: distVal,
            flip: s.flip,
            section: s.section,
            hollow: s.hollow,
            wallThickness: wallExpr,
            operation: s.operation,
            ...(s.bodyId ? { body: s.bodyId } : {}),
          },
        },
        meta: { source: 'ui', label: 'Edit Pipe' },
      });
      resumeFeatureTip();
    } else {
      docStore.dispatch({
        type: 'solid.pipe',
        version: 1,
        params: {
          path: s.path,
          sectionSize: secExpr,
          distance: distVal,
          flip: s.flip,
          section: s.section,
          hollow: s.hollow,
          wallThickness: wallExpr,
          operation: s.operation,
          ...(s.bodyId ? { body: s.bodyId } : {}),
        },
        meta: { source: 'ui', label: 'Pipe' },
      });
    }

    holdPrimitivePreview('pipe');
    s.close();
    return true;
  },
}));

registerToolSession({
  id: 'pipe',
  section: 'Primitives',
  isActive: () => usePipeStore.getState().active,
  close: () => usePipeStore.getState().close(),
});

export function totalPathLength(points: Vec3[], closed = false): number {
  if (points.length < 2) return 0;
  let sum = 0;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return sum;
}

export function trimPolylineByLength(
  points: Vec3[],
  closed: boolean,
  maxLength?: number,
): { points: Vec3[]; closed: boolean } {
  if (points.length < 2) return { points, closed };
  const total = totalPathLength(points, closed);
  if (typeof maxLength !== 'number' || !Number.isFinite(maxLength) || maxLength <= 0) {
    return { points, closed };
  }
  if (maxLength >= total - 0.01) {
    if (!closed && maxLength > total + 0.01) {
      const a = points[points.length - 2];
      const b = points[points.length - 1];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz);
      if (len > 1e-6) {
        const extra = maxLength - total;
        return {
          points: [
            ...points,
            [b[0] + (dx / len) * extra, b[1] + (dy / len) * extra, b[2] + (dz / len) * extra],
          ],
          closed: false,
        };
      }
    }
    return { points, closed };
  }
  const out: Vec3[] = [points[0]];
  let acc = 0;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (d < 1e-6) continue;
    if (acc + d >= maxLength) {
      const t = Math.max(0, Math.min(1, (maxLength - acc) / d));
      if (t > 1e-4) {
        out.push([
          a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t,
          a[2] + (b[2] - a[2]) * t,
        ]);
      }
      return { points: out, closed: false };
    }
    acc += d;
    out.push(b);
  }
  return { points: out, closed: false };
}

export function applyPipeStartOffset(
  points: Vec3[],
  closed: boolean,
  startOffset = 0,
): Vec3[] {
  if (closed || points.length < 2 || Math.abs(startOffset) <= 0.01) return points;
  if (startOffset < -0.01) {
    const a = points[0];
    const b = points[1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return points;
    const extra = -startOffset;
    return [
      [a[0] - (dx / len) * extra, a[1] - (dy / len) * extra, a[2] - (dz / len) * extra],
      ...points,
    ];
  }
  // startOffset > 0: trim from the start of the polyline
  let skip = startOffset;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (d < 1e-6) continue;
    if (skip < d - 1e-4) {
      const t = skip / d;
      const startPt: Vec3 = [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
      ];
      return [startPt, ...points.slice(i + 1)];
    }
    skip -= d;
  }
  return points.slice(-2);
}

export function pipeStartFrame(points: Vec3[]): {
  origin: [number, number, number];
  tangent: [number, number, number];
  normal: [number, number, number];
} | null {
  if (points.length < 2) return null;
  const a = points[0];
  const b = points[1];
  let tx = a[0] - b[0];
  let ty = a[1] - b[1];
  let tz = a[2] - b[2];
  const tLen = Math.hypot(tx, ty, tz) || 1;
  tx /= tLen;
  ty /= tLen;
  tz /= tLen;
  const refX = Math.abs(tz) < 0.9 ? 0 : 1;
  const refY = 0;
  const refZ = Math.abs(tz) < 0.9 ? 1 : 0;
  let nx = ty * refZ - tz * refY;
  let ny = tz * refX - tx * refZ;
  let nz = tx * refY - ty * refX;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;
  return { origin: [a[0], a[1], a[2]], tangent: [tx, ty, tz], normal: [nx, ny, nz] };
}

export function pipeEndFrame(points: Vec3[]): {
  origin: [number, number, number];
  tangent: [number, number, number];
  normal: [number, number, number];
} | null {
  if (points.length < 2) return null;
  const a = points[points.length - 2];
  const b = points[points.length - 1];
  let tx = b[0] - a[0];
  let ty = b[1] - a[1];
  let tz = b[2] - a[2];
  const tLen = Math.hypot(tx, ty, tz) || 1;
  tx /= tLen;
  ty /= tLen;
  tz /= tLen;

  const refX = Math.abs(tz) < 0.9 ? 0 : 1;
  const refY = 0;
  const refZ = Math.abs(tz) < 0.9 ? 1 : 0;
  let nx = ty * refZ - tz * refY;
  let ny = tz * refX - tx * refZ;
  let nz = tx * refY - ty * refX;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  return {
    origin: [b[0], b[1], b[2]],
    tangent: [tx, ty, tz],
    normal: [nx, ny, nz],
  };
}

export function pipeMidpointFrame(points: Vec3[]): {
  origin: [number, number, number];
  normal: [number, number, number];
  tangent: [number, number, number];
} | null {
  if (points.length < 2) return null;
  const midIdx = Math.floor((points.length - 1) / 2);
  const a = points[midIdx];
  const b = points[Math.min(points.length - 1, midIdx + 1)];
  const origin: [number, number, number] = [
    (a[0] + b[0]) * 0.5,
    (a[1] + b[1]) * 0.5,
    (a[2] + b[2]) * 0.5,
  ];
  let tx = b[0] - a[0];
  let ty = b[1] - a[1];
  let tz = b[2] - a[2];
  const tLen = Math.hypot(tx, ty, tz) || 1;
  tx /= tLen;
  ty /= tLen;
  tz /= tLen;

  // Pick a clean perpendicular radial direction for the section size arrow
  const refX = Math.abs(tz) < 0.9 ? 0 : 1;
  const refY = 0;
  const refZ = Math.abs(tz) < 0.9 ? 1 : 0;
  let nx = ty * refZ - tz * refY;
  let ny = tz * refX - tx * refZ;
  let nz = tx * refY - ty * refX;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  return {
    origin,
    normal: [nx, ny, nz],
    tangent: [tx, ty, tz],
  };
}
