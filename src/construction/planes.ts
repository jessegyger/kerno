/**
 * Construction planes: Offset Plane and Plane at Angle.
 * Pure 3D plane math, document resolution, and command registrations.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId } from '../core/document/edit';
import type { DatumFeature, DocumentModel, FeatureNode } from '../core/document/types';
import {
  angleDeg,
  ExprInputSchema,
  lengthMm,
  parameterContext,
  toExpression,
  type ExpressionInput,
} from '../core/expressions/parameters';
import { TopoRefSchema, type TopoRef } from '../core/naming/topoRef';
import type { EvalContext } from '../core/expressions/evaluator';
import { findSketch, lineWorld, type SketchParams } from '../sketch/model';
import { syncPlacementToPlane } from '../sketch/placement';

export type Vec3 = [number, number, number];
export type ConstructionPlaneBounds = [number, number, number, number]; // [minU, maxU, minV, maxV]

export function parseConstructionPlaneBounds(raw: unknown): ConstructionPlaneBounds | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) return undefined;
  const nums = raw.map((n) => Number(n));
  if (!nums.every((n) => Number.isFinite(n))) return undefined;
  const [minU, maxU, minV, maxV] = nums;
  if (maxU - minU < 4 || maxV - minV < 4) return undefined;
  return [minU, maxU, minV, maxV];
}

export function defaultConstructionPlaneBounds(
  frame: PlaneFrame,
  boxCenter: Vec3,
  boxEmpty: boolean,
  span: number,
): ConstructionPlaneBounds {
  const half = span * 0.5;
  if (boxEmpty) return [-half, half, -half, half];
  const delta = sub3(boxCenter, frame.origin);
  const d = dot3(delta, frame.normal);
  const proj = sub3(delta, [frame.normal[0] * d, frame.normal[1] * d, frame.normal[2] * d]);
  const cu = dot3(proj, frame.x);
  const cv = dot3(proj, frame.y);
  return [cu - half, cu + half, cv - half, cv + half];
}

export type OffsetPlaneBaseRef =
  | { kind: 'datum'; id: 'dat_plane_xy' | 'dat_plane_xz' | 'dat_plane_yz' }
  | {
      kind: 'construction';
      planeId: string;
      origin?: Vec3;
      normal?: Vec3;
      up?: Vec3;
    }
  | {
      kind: 'face';
      body: string;
      faceName: string;
      origin: Vec3;
      normal: Vec3;
      faceRef?: TopoRef;
    };

export type AnglePlaneAxisRef =
  | { kind: 'datumAxis'; id: 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z' }
  | {
      kind: 'edge';
      body: string;
      edgeName: string;
      start: Vec3;
      end: Vec3;
      edgeRef?: TopoRef;
    }
  | {
      kind: 'sketchLine';
      sketchId: string;
      lineId: string;
      start: Vec3;
      end: Vec3;
    };

export type AnglePlaneRefPlane =
  | { kind: 'auto'; normal: Vec3 }
  | { kind: 'datum'; id: 'dat_plane_xy' | 'dat_plane_xz' | 'dat_plane_yz' }
  | { kind: 'construction'; planeId: string; normal?: Vec3 }
  | {
      kind: 'face';
      body: string;
      faceName: string;
      origin: Vec3;
      normal: Vec3;
      faceRef?: TopoRef;
    };

export interface AlongPathRef {
  kind: 'sketch' | 'edge' | 'custom';
  sketchId?: string;
  itemIds?: string[];
  bodyId?: string;
  edgeName?: string;
  edgeNames?: string[];
  edgeRef?: TopoRef;
  points: Vec3[];
  closed?: boolean;
}

export interface PlaneFrame {
  origin: Vec3;
  x: Vec3;
  y: Vec3;
  normal: Vec3;
}

export interface ResolvedConstructionPlane extends PlaneFrame {
  id: string;
  name: string;
  type:
    | 'construction.offsetPlane'
    | 'construction.anglePlane'
    | 'construction.midplane'
    | 'construction.planeAlongPath';
  feature: FeatureNode;
  visible: boolean;
  bounds?: ConstructionPlaneBounds;
}

export const BUILTIN_PLANE_FRAMES: Record<'dat_plane_xy' | 'dat_plane_xz' | 'dat_plane_yz', PlaneFrame> = {
  dat_plane_xy: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
  dat_plane_xz: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], normal: [0, -1, 0] },
  dat_plane_yz: { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], normal: [1, 0, 0] },
};

export const BUILTIN_AXIS_LINES: Record<'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z', { start: Vec3; end: Vec3; dir: Vec3; label: string }> = {
  dat_axis_x: { start: [-15, 0, 0], end: [15, 0, 0], dir: [1, 0, 0], label: 'X Axis' },
  dat_axis_y: { start: [0, -15, 0], end: [0, 15, 0], dir: [0, 1, 0], label: 'Y Axis' },
  dat_axis_z: { start: [0, 0, -15], end: [0, 0, 15], dir: [0, 0, 1], label: 'Z Axis' },
};

export function isConstructionPlaneType(type: string): boolean {
  return (
    type === 'construction.offsetPlane' ||
    type === 'construction.anglePlane' ||
    type === 'construction.midplane' ||
    type === 'construction.planeAlongPath'
  );
}

export function computePlaneAlongPathFrame(
  points: Vec3[],
  closed: boolean,
  ratio: number,
): PlaneFrame {
  if (points.length < 2) {
    return { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] };
  }
  const tClamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0.5));
  const segCount = closed ? points.length : points.length - 1;
  let total = 0;
  for (let i = 0; i < segCount; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  const target = tClamped * total;
  let acc = 0;
  let origin: Vec3 = [...points[0]];
  let tangent: Vec3 = normalize3(sub3(points[1], points[0]));

  for (let i = 0; i < segCount; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (len < 1e-6) continue;
    const dir = normalize3(sub3(b, a));
    if (acc + len >= target || i === segCount - 1) {
      const localT = Math.max(0, Math.min(1, (target - acc) / len));
      origin = [
        a[0] + (b[0] - a[0]) * localT,
        a[1] + (b[1] - a[1]) * localT,
        a[2] + (b[2] - a[2]) * localT,
      ];
      tangent = dir;
      break;
    }
    acc += len;
  }

  const ortho = orthonormalFrameFromNormal(tangent);
  return { origin, x: ortho.x, y: ortho.y, normal: ortho.normal };
}

export function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function addScaled3(a: Vec3, b: Vec3, s: number): Vec3 {
  return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
}

export function orthonormalFrameFromNormal(normalInput: Vec3, upHint?: Vec3): { x: Vec3; y: Vec3; normal: Vec3 } {
  const n = normalize3(normalInput);
  let up: Vec3;
  if (upHint) {
    const d = dot3(upHint, n);
    const proj: Vec3 = [upHint[0] - n[0] * d, upHint[1] - n[1] * d, upHint[2] - n[2] * d];
    if (Math.hypot(proj[0], proj[1], proj[2]) > 1e-6) {
      up = normalize3(proj);
      const x = normalize3(cross3(up, n));
      const y = normalize3(cross3(n, x));
      return { x, y, normal: n };
    }
  }
  const rawUp: Vec3 = Math.abs(n[2]) > 0.92 ? [0, n[2] >= 0 ? 1 : -1, 0] : [0, 0, 1];
  const d = dot3(rawUp, n);
  const proj: Vec3 = [rawUp[0] - n[0] * d, rawUp[1] - n[1] * d, rawUp[2] - n[2] * d];
  up = Math.hypot(proj[0], proj[1], proj[2]) > 1e-6 ? normalize3(proj) : [1, 0, 0];
  const x = normalize3(cross3(up, n));
  const y = normalize3(cross3(n, x));
  return { x, y, normal: n };
}

export function computeOffsetPlaneFrame(
  baseOrigin: Vec3,
  baseNormal: Vec3,
  distanceMm: number,
  flipped = false,
  baseUp?: Vec3,
): PlaneFrame {
  const unitBase = normalize3(baseNormal);
  const clean = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v);
  const normal: Vec3 = flipped
    ? [clean(-unitBase[0]), clean(-unitBase[1]), clean(-unitBase[2])]
    : [clean(unitBase[0]), clean(unitBase[1]), clean(unitBase[2])];
  const origin = addScaled3(baseOrigin, normal, distanceMm);
  const ortho = orthonormalFrameFromNormal(normal, baseUp);
  return {
    origin: [clean(origin[0]), clean(origin[1]), clean(origin[2])],
    x: ortho.x,
    y: ortho.y,
    normal: [clean(ortho.normal[0]), clean(ortho.normal[1]), clean(ortho.normal[2])],
  };
}

export function defaultRefNormalForAxis(axisDirInput: Vec3, candidateNormals?: Vec3[]): Vec3 {
  const axisDir = normalize3(axisDirInput);
  if (candidateNormals) {
    for (const cand of candidateNormals) {
      const n = normalize3(cand);
      const proj: Vec3 = [
        n[0] - axisDir[0] * dot3(n, axisDir),
        n[1] - axisDir[1] * dot3(n, axisDir),
        n[2] - axisDir[2] * dot3(n, axisDir),
      ];
      if (Math.hypot(proj[0], proj[1], proj[2]) > 1e-4) {
        return normalize3(proj);
      }
    }
  }
  const hints: Vec3[] = [
    [0, 0, 1],
    [0, -1, 0],
    [1, 0, 0],
  ];
  for (const h of hints) {
    const proj: Vec3 = [
      h[0] - axisDir[0] * dot3(h, axisDir),
      h[1] - axisDir[1] * dot3(h, axisDir),
      h[2] - axisDir[2] * dot3(h, axisDir),
    ];
    if (Math.hypot(proj[0], proj[1], proj[2]) > 0.25) {
      return normalize3(proj);
    }
  }
  return [0, 0, 1];
}

export function computeAnglePlaneFrame(
  axisStart: Vec3,
  axisEnd: Vec3,
  refNormalInput: Vec3,
  angleDegVal: number,
): PlaneFrame {
  const delta = sub3(axisEnd, axisStart);
  const len = Math.hypot(delta[0], delta[1], delta[2]);
  const axisDir: Vec3 = len > 1e-9 ? [delta[0] / len, delta[1] / len, delta[2] / len] : [1, 0, 0];

  const d = dot3(refNormalInput, axisDir);
  const proj: Vec3 = [
    refNormalInput[0] - axisDir[0] * d,
    refNormalInput[1] - axisDir[1] * d,
    refNormalInput[2] - axisDir[2] * d,
  ];
  const n0 = Math.hypot(proj[0], proj[1], proj[2]) > 1e-6
    ? normalize3(proj)
    : defaultRefNormalForAxis(axisDir);

  const rad = (angleDegVal * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const axN0 = cross3(axisDir, n0);
  const normal = normalize3([
    n0[0] * c + axN0[0] * s,
    n0[1] * c + axN0[1] * s,
    n0[2] * c + axN0[2] * s,
  ]);

  const x = axisDir;
  const y = normalize3(cross3(normal, axisDir));
  const origin: Vec3 = [
    (axisStart[0] + axisEnd[0]) / 2,
    (axisStart[1] + axisEnd[1]) / 2,
    (axisStart[2] + axisEnd[2]) / 2,
  ];
  return { origin, x, y, normal };
}

export function computeMidplaneFrame(
  origin1: Vec3,
  normal1Input: Vec3,
  origin2: Vec3,
  normal2Input: Vec3,
): PlaneFrame {
  const clean = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v);
  const n1 = normalize3(normal1Input);
  const n2 = normalize3(normal2Input);
  const d = dot3(n1, n2);

  if (Math.abs(d) >= 0.9999) {
    // Parallel (same or opposing normals): plane passes halfway between the two planes,
    // with origin centered between the two reference origins.
    const origin: Vec3 = [
      clean((origin1[0] + origin2[0]) * 0.5),
      clean((origin1[1] + origin2[1]) * 0.5),
      clean((origin1[2] + origin2[2]) * 0.5),
    ];
    const ortho = orthonormalFrameFromNormal(n1);
    return {
      origin,
      x: [clean(ortho.x[0]), clean(ortho.x[1]), clean(ortho.x[2])],
      y: [clean(ortho.y[0]), clean(ortho.y[1]), clean(ortho.y[2])],
      normal: [clean(ortho.normal[0]), clean(ortho.normal[1]), clean(ortho.normal[2])],
    };
  }

  // Non-parallel planes: find point on intersection line closest to midpoint, then choose
  // the angle-bisector plane that lies between origin1 and origin2.
  const mid: Vec3 = [
    (origin1[0] + origin2[0]) * 0.5,
    (origin1[1] + origin2[1]) * 0.5,
    (origin1[2] + origin2[2]) * 0.5,
  ];
  const d1 = dot3(sub3(origin1, mid), n1);
  const d2 = dot3(sub3(origin2, mid), n2);
  const denom = 1 - d * d;
  const a = (d1 - d * d2) / denom;
  const b = (d2 - d * d1) / denom;
  const linePt = addScaled3(addScaled3(mid, n1, a), n2, b);

  const diffVec = sub3(n1, n2);
  const sumVec = addScaled3(n1, n2, 1);
  const cand1 = normalize3(diffVec);
  const cand2 = normalize3(sumVec);

  const s1 = dot3(sub3(origin1, linePt), cand1) * dot3(sub3(origin2, linePt), cand1);
  const s2 = dot3(sub3(origin1, linePt), cand2) * dot3(sub3(origin2, linePt), cand2);

  let chosenNormal: Vec3;
  if (s1 < -1e-9 || s2 < -1e-9) {
    chosenNormal = s1 <= s2 ? cand1 : cand2;
  } else {
    chosenNormal = d >= 0 ? cand2 : cand1;
  }

  const ortho = orthonormalFrameFromNormal(chosenNormal);
  return {
    origin: [clean(linePt[0]), clean(linePt[1]), clean(linePt[2])],
    x: [clean(ortho.x[0]), clean(ortho.x[1]), clean(ortho.x[2])],
    y: [clean(ortho.y[0]), clean(ortho.y[1]), clean(ortho.y[2])],
    normal: [clean(ortho.normal[0]), clean(ortho.normal[1]), clean(ortho.normal[2])],
  };
}

export function resolveOffsetBaseFrame(
  doc: DocumentModel,
  base: OffsetPlaneBaseRef,
  resolvedPlanes?: Map<string, PlaneFrame>,
): PlaneFrame | null {
  if (base.kind === 'datum') {
    const builtin = BUILTIN_PLANE_FRAMES[base.id];
    if (builtin) return builtin;
    const d = doc.datums[base.id];
    if (d && d.kind === 'plane') {
      const ortho = orthonormalFrameFromNormal(d.direction, d.up);
      return { origin: [...d.origin], ...ortho };
    }
    return null;
  }
  if (base.kind === 'construction') {
    const resolved = resolvedPlanes?.get(base.planeId);
    if (resolved) return resolved;
    const d = doc.datums[base.planeId];
    if (d && d.kind === 'plane') {
      const ortho = orthonormalFrameFromNormal(d.direction, d.up);
      return { origin: [...d.origin], ...ortho };
    }
    if (base.origin && base.normal) {
      const ortho = orthonormalFrameFromNormal(base.normal, base.up);
      return { origin: [...base.origin], ...ortho };
    }
    return null;
  }
  const ortho = orthonormalFrameFromNormal(base.normal);
  return { origin: [...base.origin], ...ortho };
}

export function resolveAngleAxisLine(
  doc: DocumentModel,
  axis: AnglePlaneAxisRef,
  ctx?: EvalContext,
): { start: Vec3; end: Vec3; dir: Vec3 } | null {
  if (axis.kind === 'datumAxis') {
    const info = BUILTIN_AXIS_LINES[axis.id];
    if (!info) return null;
    return { start: [...info.start], end: [...info.end], dir: [...info.dir] };
  }
  if (axis.kind === 'sketchLine') {
    const found = findSketch(doc, axis.sketchId);
    if (found) {
      const line = found.sketch.lines.find((l) => l.id === axis.lineId);
      if (line) {
        const evalCtx = ctx ?? parameterContext(doc);
        const ends = lineWorld(found.sketch.plane, line, evalCtx, found.sketch.placement);
        const dir = normalize3(sub3(ends.end, ends.start));
        return { start: ends.start, end: ends.end, dir };
      }
    }
    return {
      start: [...axis.start],
      end: [...axis.end],
      dir: normalize3(sub3(axis.end, axis.start)),
    };
  }
  return {
    start: [...axis.start],
    end: [...axis.end],
    dir: normalize3(sub3(axis.end, axis.start)),
  };
}

export function resolveAngleRefNormal(
  doc: DocumentModel,
  refPlane: AnglePlaneRefPlane | undefined,
  axisDir: Vec3,
  resolvedPlanes?: Map<string, PlaneFrame>,
): Vec3 {
  if (!refPlane) return defaultRefNormalForAxis(axisDir);
  if (refPlane.kind === 'datum') {
    const builtin = BUILTIN_PLANE_FRAMES[refPlane.id];
    if (builtin) return defaultRefNormalForAxis(axisDir, [builtin.normal]);
  }
  if (refPlane.kind === 'construction') {
    const resolved = resolvedPlanes?.get(refPlane.planeId);
    if (resolved) return defaultRefNormalForAxis(axisDir, [resolved.normal]);
    const d = doc.datums[refPlane.planeId];
    if (d && d.kind === 'plane') return defaultRefNormalForAxis(axisDir, [d.direction]);
    if (refPlane.normal) return defaultRefNormalForAxis(axisDir, [refPlane.normal]);
  }
  if (refPlane.kind === 'face') {
    return defaultRefNormalForAxis(axisDir, [refPlane.normal]);
  }
  if (refPlane.kind === 'auto') {
    return defaultRefNormalForAxis(axisDir, [refPlane.normal]);
  }
  return defaultRefNormalForAxis(axisDir);
}

export function evaluateConstructionFeatureFrame(
  doc: DocumentModel,
  feature: FeatureNode,
  resolvedPlanes: Map<string, PlaneFrame>,
  ctx: EvalContext,
): PlaneFrame | null {
  if (feature.type === 'construction.offsetPlane') {
    const base = feature.params.base as OffsetPlaneBaseRef | undefined;
    if (!base) return null;
    const baseFrame = resolveOffsetBaseFrame(doc, base, resolvedPlanes);
    if (!baseFrame) return null;
    const distance = lengthMm((feature.params.distance as ExpressionInput | undefined) ?? '0', ctx);
    const flipped = Boolean(feature.params.flipped);
    return computeOffsetPlaneFrame(baseFrame.origin, baseFrame.normal, distance, flipped, baseFrame.y);
  }
  if (feature.type === 'construction.anglePlane') {
    const axis = feature.params.axis as AnglePlaneAxisRef | undefined;
    if (!axis) return null;
    const line = resolveAngleAxisLine(doc, axis, ctx);
    if (!line) return null;
    const refPlane = feature.params.refPlane as AnglePlaneRefPlane | undefined;
    const refNormal = resolveAngleRefNormal(doc, refPlane, line.dir, resolvedPlanes);
    const angle = angleDeg((feature.params.angle as ExpressionInput | undefined) ?? '0', ctx);
    return computeAnglePlaneFrame(line.start, line.end, refNormal, angle);
  }
  if (feature.type === 'construction.midplane') {
    const plane1 = feature.params.plane1 as OffsetPlaneBaseRef | undefined;
    const plane2 = feature.params.plane2 as OffsetPlaneBaseRef | undefined;
    if (!plane1 || !plane2) return null;
    const f1 = resolveOffsetBaseFrame(doc, plane1, resolvedPlanes);
    const f2 = resolveOffsetBaseFrame(doc, plane2, resolvedPlanes);
    if (!f1 || !f2) return null;
    return computeMidplaneFrame(f1.origin, f1.normal, f2.origin, f2.normal);
  }
  if (feature.type === 'construction.planeAlongPath') {
    const path = feature.params.path as AlongPathRef | undefined;
    if (!path || !Array.isArray(path.points) || path.points.length < 2) return null;
    const rawDist = Number(feature.params.distance ?? 0.5);
    const ratio = Number.isFinite(rawDist) ? Math.max(0, Math.min(1, rawDist)) : 0.5;
    return computePlaneAlongPathFrame(path.points, Boolean(path.closed), ratio);
  }
  return null;
}

export function resolveDocumentConstructionPlanes(
  doc: DocumentModel,
  options?: { includeRolledBack?: boolean },
): ResolvedConstructionPlane[] {
  const ctx = parameterContext(doc);
  const resolvedMap = new Map<string, PlaneFrame>();
  const out: ResolvedConstructionPlane[] = [];
  const limit =
    !options?.includeRolledBack && doc.rollbackIndex !== null
      ? doc.rollbackIndex
      : doc.features.length;

  for (let i = 0; i < doc.features.length; i += 1) {
    const feature = doc.features[i];
    if (!feature || i >= limit || feature.suppressed) continue;
    if (
      feature.type !== 'construction.offsetPlane' &&
      feature.type !== 'construction.anglePlane' &&
      feature.type !== 'construction.midplane' &&
      feature.type !== 'construction.planeAlongPath'
    ) {
      continue;
    }

    // Prefer live kernel-evaluated datum when present if it matches, or evaluate from params.
    const frame = evaluateConstructionFeatureFrame(doc, feature, resolvedMap, ctx);
    if (!frame) continue;
    resolvedMap.set(feature.id, frame);
    const bounds = parseConstructionPlaneBounds(feature.params.bounds);
    out.push({
      id: feature.id,
      name: feature.name,
      type: feature.type,
      feature,
      origin: frame.origin,
      x: frame.x,
      y: frame.y,
      normal: frame.normal,
      visible: feature.visible !== false,
      ...(bounds ? { bounds } : {}),
    });
  }
  return out;
}

export function nextConstructionPlaneName(doc: DocumentModel): string {
  const used = new Set<string>();
  for (const f of doc.features) {
    if (isConstructionPlaneType(f.type)) used.add(f.name);
  }
  for (const d of Object.values(doc.datums)) {
    if (!d.builtIn && d.kind === 'plane') used.add(d.name);
  }
  let n = 1;
  while (used.has(`Plane${n}`)) n += 1;
  return `Plane${n}`;
}

export function syncConstructionDatumsInDoc(doc: DocumentModel): DocumentModel {
  const nextDatums: Record<string, DatumFeature> = {};
  for (const [id, d] of Object.entries(doc.datums)) {
    if (d.builtIn) nextDatums[id] = d;
  }
  const resolved = resolveDocumentConstructionPlanes(doc, { includeRolledBack: true });
  for (const plane of resolved) {
    nextDatums[plane.id] = {
      id: plane.id,
      name: plane.name,
      kind: 'plane',
      origin: plane.origin,
      direction: plane.normal,
      up: plane.y,
      builtIn: false,
      visible: plane.visible,
    };
  }

  // Keep any sketch hosted on a construction plane datum synced to its frame.
  let featuresChanged = false;
  const nextFeatures = doc.features.map((feat) => {
    if (feat.type !== 'sketch') return feat;
    const planeRef = feat.refs.plane;
    if (!planeRef || Array.isArray(planeRef) || planeRef.kind !== 'datum') return feat;
    const datum = nextDatums[planeRef.id];
    if (!datum || datum.builtIn || datum.kind !== 'plane') return feat;
    const sp = feat.params as unknown as SketchParams | undefined;
    if (!sp) return feat;
    const synced = syncPlacementToPlane(sp.placement, sp.plane, datum.origin, datum.direction);
    if (!synced.changed) return feat;
    featuresChanged = true;
    return {
      ...feat,
      params: {
        ...feat.params,
        plane: synced.plane,
        placement: synced.placement,
      },
    };
  });

  return {
    ...doc,
    datums: nextDatums,
    ...(featuresChanged ? { features: nextFeatures } : {}),
  };
}

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
const BoundsSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);

export const OffsetPlaneBaseSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('datum'),
    id: z.enum(['dat_plane_xy', 'dat_plane_xz', 'dat_plane_yz']),
  }),
  z.object({
    kind: z.literal('construction'),
    planeId: z.string().min(1),
    origin: Vec3Schema.optional(),
    normal: Vec3Schema.optional(),
    up: Vec3Schema.optional(),
  }),
  z.object({
    kind: z.literal('face'),
    body: z.string().min(1),
    faceName: z.string(),
    origin: Vec3Schema,
    normal: Vec3Schema,
    faceRef: TopoRefSchema.optional(),
  }),
]);

export const AnglePlaneAxisSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('datumAxis'),
    id: z.enum(['dat_axis_x', 'dat_axis_y', 'dat_axis_z']),
  }),
  z.object({
    kind: z.literal('edge'),
    body: z.string().min(1),
    edgeName: z.string(),
    start: Vec3Schema,
    end: Vec3Schema,
    edgeRef: TopoRefSchema.optional(),
  }),
  z.object({
    kind: z.literal('sketchLine'),
    sketchId: z.string().min(1),
    lineId: z.string().min(1),
    start: Vec3Schema,
    end: Vec3Schema,
  }),
]);

export const AnglePlaneRefPlaneSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('auto'),
    normal: Vec3Schema,
  }),
  z.object({
    kind: z.literal('datum'),
    id: z.enum(['dat_plane_xy', 'dat_plane_xz', 'dat_plane_yz']),
  }),
  z.object({
    kind: z.literal('construction'),
    planeId: z.string().min(1),
    normal: Vec3Schema.optional(),
  }),
  z.object({
    kind: z.literal('face'),
    body: z.string().min(1),
    faceName: z.string(),
    origin: Vec3Schema,
    normal: Vec3Schema,
    faceRef: TopoRefSchema.optional(),
  }),
]);

export function offsetPlaneFeatureRefs(base: OffsetPlaneBaseRef): FeatureNode['refs'] {
  if (base.kind === 'datum') return { base: { kind: 'datum', id: base.id } };
  if (base.kind === 'construction') return { base: { kind: 'datum', id: base.planeId } };
  if (base.faceRef) return { base: base.faceRef };
  return {};
}

export function anglePlaneFeatureRefs(
  axis: AnglePlaneAxisRef,
  refPlane?: AnglePlaneRefPlane,
): FeatureNode['refs'] {
  const refs: FeatureNode['refs'] = {};
  if (axis.kind === 'datumAxis') refs.axis = { kind: 'datum', id: axis.id };
  else if (axis.kind === 'edge' && axis.edgeRef) refs.axis = axis.edgeRef;
  else if (axis.kind === 'sketchLine') {
    refs.axis = { kind: 'sketchEntity', sketch: axis.sketchId, entity: axis.lineId };
  }
  if (refPlane) {
    if (refPlane.kind === 'datum') refs.refPlane = { kind: 'datum', id: refPlane.id };
    else if (refPlane.kind === 'construction') refs.refPlane = { kind: 'datum', id: refPlane.planeId };
    else if (refPlane.kind === 'face' && refPlane.faceRef) refs.refPlane = refPlane.faceRef;
  }
  return refs;
}

export function midplaneFeatureRefs(
  plane1: OffsetPlaneBaseRef,
  plane2: OffsetPlaneBaseRef,
): FeatureNode['refs'] {
  const refs: FeatureNode['refs'] = {};
  if (plane1.kind === 'datum') refs.plane1 = { kind: 'datum', id: plane1.id };
  else if (plane1.kind === 'construction') refs.plane1 = { kind: 'datum', id: plane1.planeId };
  else if (plane1.faceRef) refs.plane1 = plane1.faceRef;

  if (plane2.kind === 'datum') refs.plane2 = { kind: 'datum', id: plane2.id };
  else if (plane2.kind === 'construction') refs.plane2 = { kind: 'datum', id: plane2.planeId };
  else if (plane2.faceRef) refs.plane2 = plane2.faceRef;
  return refs;
}

const CreateOffsetPlaneSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  base: OffsetPlaneBaseSchema,
  distance: ExprInputSchema,
  flipped: z.boolean().optional(),
  bounds: BoundsSchema.optional(),
});

globalCommandRegistry.register({
  type: 'construction.offsetPlane.create',
  version: 1,
  description: 'Creates a construction plane offset from a planar face, origin plane, or construction plane.',
  schema: CreateOffsetPlaneSchema,
  execute: (doc, params) => {
    const id = params.id || mintId('pln_');
    const name = params.name || nextConstructionPlaneName(doc);
    const base = params.base as OffsetPlaneBaseRef;
    const distance = toExpression(params.distance, 'length');
    const flipped = Boolean(params.flipped);
    const bounds = parseConstructionPlaneBounds(params.bounds);
    const feature: FeatureNode = {
      id,
      type: 'construction.offsetPlane',
      typeVersion: 1,
      name,
      suppressed: false,
      params: {
        base,
        distance,
        flipped,
        ...(bounds ? { bounds } : {}),
      },
      refs: offsetPlaneFeatureRefs(base),
      status: 'ok',
    };
    const withFeature = insertFeature(doc, feature);
    return syncConstructionDatumsInDoc(withFeature);
  },
});

const CreateAnglePlaneSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  axis: AnglePlaneAxisSchema,
  refPlane: AnglePlaneRefPlaneSchema.optional(),
  angle: ExprInputSchema,
  bounds: BoundsSchema.optional(),
});

globalCommandRegistry.register({
  type: 'construction.anglePlane.create',
  version: 1,
  description: 'Creates a construction plane passing through an edge, sketch line, or axis at an angle.',
  schema: CreateAnglePlaneSchema,
  execute: (doc, params) => {
    const id = params.id || mintId('pln_');
    const name = params.name || nextConstructionPlaneName(doc);
    const axis = params.axis as AnglePlaneAxisRef;
    const refPlane = params.refPlane as AnglePlaneRefPlane | undefined;
    const angle = toExpression(params.angle, 'angle');
    const bounds = parseConstructionPlaneBounds(params.bounds);
    const feature: FeatureNode = {
      id,
      type: 'construction.anglePlane',
      typeVersion: 1,
      name,
      suppressed: false,
      params: {
        axis,
        ...(refPlane ? { refPlane } : {}),
        angle,
        ...(bounds ? { bounds } : {}),
      },
      refs: anglePlaneFeatureRefs(axis, refPlane),
      status: 'ok',
    };
    const withFeature = insertFeature(doc, feature);
    return syncConstructionDatumsInDoc(withFeature);
  },
});

const CreateMidplaneSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  plane1: OffsetPlaneBaseSchema,
  plane2: OffsetPlaneBaseSchema,
  bounds: BoundsSchema.optional(),
});

globalCommandRegistry.register({
  type: 'construction.midplane.create',
  version: 1,
  description: 'Creates a construction midplane between two planar faces, origin planes, or construction planes.',
  schema: CreateMidplaneSchema,
  execute: (doc, params) => {
    const id = params.id || mintId('pln_');
    const name = params.name || nextConstructionPlaneName(doc);
    const plane1 = params.plane1 as OffsetPlaneBaseRef;
    const plane2 = params.plane2 as OffsetPlaneBaseRef;
    const bounds = parseConstructionPlaneBounds(params.bounds);
    const feature: FeatureNode = {
      id,
      type: 'construction.midplane',
      typeVersion: 1,
      name,
      suppressed: false,
      params: {
        plane1,
        plane2,
        ...(bounds ? { bounds } : {}),
      },
      refs: midplaneFeatureRefs(plane1, plane2),
      status: 'ok',
    };
    const withFeature = insertFeature(doc, feature);
    return syncConstructionDatumsInDoc(withFeature);
  },
});

const AlongPathRefSchema = z.object({
  kind: z.enum(['sketch', 'edge', 'custom']),
  sketchId: z.string().optional(),
  itemIds: z.array(z.string()).optional(),
  bodyId: z.string().optional(),
  edgeName: z.string().optional(),
  edgeNames: z.array(z.string()).optional(),
  edgeRef: TopoRefSchema.optional(),
  points: z.array(z.tuple([z.number(), z.number(), z.number()])),
  closed: z.boolean().optional(),
});

const CreatePlaneAlongPathSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  path: AlongPathRefSchema,
  distance: z.union([z.number(), z.string()]).default(0.5),
  bounds: BoundsSchema.optional(),
});

export function planeAlongPathFeatureRefs(path: AlongPathRef): Record<string, { kind: 'topo'; body: string; name: string; signature: TopoRef['signature']; policy: TopoRef['policy'] } | { kind: 'feature'; id: string }> {
  const refs: Record<string, { kind: 'topo'; body: string; name: string; signature: TopoRef['signature']; policy: TopoRef['policy'] } | { kind: 'feature'; id: string }> = {};
  if (path.edgeRef) {
    refs.path = path.edgeRef;
  } else if (path.sketchId) {
    refs.path = { kind: 'feature', id: path.sketchId };
  }
  return refs;
}

globalCommandRegistry.register({
  type: 'construction.planeAlongPath.create',
  version: 1,
  description: 'Creates a construction plane perpendicular to a sketch curve or solid edge at a proportional distance (0 to 1) along the path.',
  schema: CreatePlaneAlongPathSchema,
  execute: (doc, params) => {
    const id = params.id || mintId('pln_');
    const name = params.name || nextConstructionPlaneName(doc);
    const path = params.path as AlongPathRef;
    const rawDist = typeof params.distance === 'number' ? params.distance : Number.parseFloat(String(params.distance));
    const distance = Number.isFinite(rawDist) ? Math.max(0, Math.min(1, rawDist)) : 0.5;
    const bounds = parseConstructionPlaneBounds(params.bounds);
    const feature: FeatureNode = {
      id,
      type: 'construction.planeAlongPath',
      typeVersion: 1,
      name,
      suppressed: false,
      params: {
        path,
        distance,
        ...(bounds ? { bounds } : {}),
      },
      refs: planeAlongPathFeatureRefs(path),
      status: 'ok',
    };
    const withFeature = insertFeature(doc, feature);
    return syncConstructionDatumsInDoc(withFeature);
  },
});
