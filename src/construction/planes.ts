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
      pickToken?: string;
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

export type PlanePointRef =
  | { kind: 'origin'; point: Vec3; label?: string }
  | { kind: 'vertex'; body: string; point: Vec3; label?: string }
  | { kind: 'edgePoint'; body: string; edgeName: string; point: Vec3; label?: string }
  | { kind: 'sketchPoint'; sketchId: string; point: Vec3; label?: string }
  | { kind: 'point'; point: Vec3; label?: string };

export interface TangentFaceRef {
  kind: 'cylinder';
  body: string;
  faceName: string;
  cylOrigin: Vec3;
  cylAxis: Vec3;
  radius: number;
  /** Unit radial direction at angle = 0° (perpendicular to cylAxis). */
  refRadial: Vec3;
  /** Point along the cylinder axis near where the user clicked. */
  axisAnchor: Vec3;
  faceRef?: TopoRef;
}

export interface PlaneFrame {
  origin: Vec3;
  x: Vec3;
  y: Vec3;
  normal: Vec3;
}

export type ConstructionPlaneFeatureType =
  | 'construction.offsetPlane'
  | 'construction.anglePlane'
  | 'construction.midplane'
  | 'construction.planeAlongPath'
  | 'construction.planeTwoEdges'
  | 'construction.planeThreePoints'
  | 'construction.planeTangent';

export interface ResolvedConstructionPlane extends PlaneFrame {
  id: string;
  name: string;
  type: ConstructionPlaneFeatureType;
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

export function isConstructionPlaneType(type: string): type is ConstructionPlaneFeatureType {
  return (
    type === 'construction.offsetPlane' ||
    type === 'construction.anglePlane' ||
    type === 'construction.midplane' ||
    type === 'construction.planeAlongPath' ||
    type === 'construction.planeTwoEdges' ||
    type === 'construction.planeThreePoints' ||
    type === 'construction.planeTangent'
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

export function computeTwoEdgesPlaneFrame(
  s1: Vec3,
  e1: Vec3,
  s2: Vec3,
  e2: Vec3,
): { frame: PlaneFrame } | { error: string } {
  const len1 = Math.hypot(e1[0] - s1[0], e1[1] - s1[1], e1[2] - s1[2]);
  const len2 = Math.hypot(e2[0] - s2[0], e2[1] - s2[1], e2[2] - s2[2]);
  if (len1 < 1e-6 || len2 < 1e-6) {
    return { error: 'Selected edges must have non-zero length.' };
  }
  const d1 = normalize3(sub3(e1, s1));
  const d2 = normalize3(sub3(e2, s2));
  const m1: Vec3 = [(s1[0] + e1[0]) * 0.5, (s1[1] + e1[1]) * 0.5, (s1[2] + e1[2]) * 0.5];
  const m2: Vec3 = [(s2[0] + e2[0]) * 0.5, (s2[1] + e2[1]) * 0.5, (s2[2] + e2[2]) * 0.5];

  const c = cross3(d1, d2);
  const cLen = Math.hypot(c[0], c[1], c[2]);

  if (cLen < 1e-4) {
    // Parallel edges: need non-zero perpendicular separation
    const diff = sub3(m2, m1);
    const proj = dot3(diff, d1);
    const perp = sub3(diff, [d1[0] * proj, d1[1] * proj, d1[2] * proj]);
    const sep = Math.hypot(perp[0], perp[1], perp[2]);
    if (sep < 1e-4) {
      return { error: 'Selected edges are collinear — pick two parallel (offset) or intersecting edges.' };
    }
    const y = normalize3(perp);
    const normal = normalize3(cross3(d1, y));
    const origin: Vec3 = [(m1[0] + m2[0]) * 0.5, (m1[1] + m2[1]) * 0.5, (m1[2] + m2[2]) * 0.5];
    return { frame: { origin, x: d1, y: normalize3(cross3(normal, d1)), normal } };
  }

  const normal: Vec3 = [c[0] / cLen, c[1] / cLen, c[2] / cLen];
  const skewDist = Math.abs(dot3(sub3(s2, s1), normal));
  if (skewDist > 0.25) {
    return { error: 'Selected edges are skew (non-coplanar) — pick two intersecting or parallel edges.' };
  }

  // Compute closest approach / intersection point on the two lines
  const r = sub3(s1, s2);
  const b = dot3(d1, d2);
  const k = dot3(d1, r);
  const f = dot3(d2, r);
  const denom = 1 - b * b;
  let origin: Vec3;
  if (Math.abs(denom) > 1e-8) {
    const t1 = (b * f - k) / denom;
    const t2 = (f - b * k) / denom;
    const p1 = addScaled3(s1, d1, t1);
    const p2 = addScaled3(s2, d2, t2);
    const mid: Vec3 = [(m1[0] + m2[0]) * 0.5, (m1[1] + m2[1]) * 0.5, (m1[2] + m2[2]) * 0.5];
    const inter: Vec3 = [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5, (p1[2] + p2[2]) * 0.5];
    const edgeSpan = Math.max(len1, len2, Math.hypot(m2[0] - m1[0], m2[1] - m1[1], m2[2] - m1[2]), 10);
    const interDist = Math.hypot(inter[0] - mid[0], inter[1] - mid[1], inter[2] - mid[2]);
    if (interDist > edgeSpan * 3) {
      const dOff = dot3(sub3(mid, s1), normal);
      origin = sub3(mid, [normal[0] * dOff, normal[1] * dOff, normal[2] * dOff]);
    } else {
      origin = inter;
    }
  } else {
    origin = [(m1[0] + m2[0]) * 0.5, (m1[1] + m2[1]) * 0.5, (m1[2] + m2[2]) * 0.5];
  }
  const y = normalize3(cross3(normal, d1));
  return { frame: { origin, x: d1, y, normal } };
}

export function computeThreePointsPlaneFrame(
  p1: Vec3,
  p2: Vec3,
  p3: Vec3,
): { frame: PlaneFrame } | { error: string } {
  const v1 = sub3(p2, p1);
  const v2 = sub3(p3, p1);
  const len1 = Math.hypot(v1[0], v1[1], v1[2]);
  const len2 = Math.hypot(v2[0], v2[1], v2[2]);
  if (len1 < 1e-4 || len2 < 1e-4) {
    return { error: 'Pick three distinct points.' };
  }
  const c = cross3(v1, v2);
  const cLen = Math.hypot(c[0], c[1], c[2]);
  if (cLen < 1e-4 * len1 * len2) {
    return { error: 'Selected points are collinear — pick three points that form a triangle.' };
  }
  const normal: Vec3 = [c[0] / cLen, c[1] / cLen, c[2] / cLen];
  const x = normalize3(v1);
  const y = normalize3(cross3(normal, x));
  const origin: Vec3 = [
    (p1[0] + p2[0] + p3[0]) / 3,
    (p1[1] + p2[1] + p3[1]) / 3,
    (p1[2] + p2[2] + p3[2]) / 3,
  ];
  return { frame: { origin, x, y, normal } };
}

export function computeTangentPlaneFrame(
  cylOrigin: Vec3,
  cylAxis: Vec3,
  radius: number,
  refRadial: Vec3,
  axisAnchor: Vec3,
  angleDegValue: number,
): PlaneFrame {
  const axis = normalize3(cylAxis);
  const t = dot3(sub3(axisAnchor, cylOrigin), axis);
  const centerOnAxis = addScaled3(cylOrigin, axis, t);

  const rd = dot3(refRadial, axis);
  let r0 = sub3(refRadial, [axis[0] * rd, axis[1] * rd, axis[2] * rd]);
  if (Math.hypot(r0[0], r0[1], r0[2]) < 1e-6) {
    const ortho = orthonormalFrameFromNormal(axis);
    r0 = ortho.x;
  } else {
    r0 = normalize3(r0);
  }
  const u = normalize3(cross3(axis, r0));
  const rad = ((Number.isFinite(angleDegValue) ? angleDegValue : 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const radial = normalize3([
    r0[0] * cos + u[0] * sin,
    r0[1] * cos + u[1] * sin,
    r0[2] * cos + u[2] * sin,
  ]);
  const r = Math.max(0, Math.abs(radius));
  const origin = addScaled3(centerOnAxis, radial, r);
  const x = axis;
  const y = normalize3(cross3(radial, x));
  return { origin, x, y, normal: radial };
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
  if (feature.type === 'construction.planeTwoEdges') {
    const edge1 = feature.params.edge1 as AnglePlaneAxisRef | undefined;
    const edge2 = feature.params.edge2 as AnglePlaneAxisRef | undefined;
    if (!edge1 || !edge2) return null;
    const l1 = resolveAngleAxisLine(doc, edge1, ctx);
    const l2 = resolveAngleAxisLine(doc, edge2, ctx);
    if (!l1 || !l2) return null;
    const res = computeTwoEdgesPlaneFrame(l1.start, l1.end, l2.start, l2.end);
    return 'frame' in res ? res.frame : null;
  }
  if (feature.type === 'construction.planeThreePoints') {
    const p1 = feature.params.point1 as PlanePointRef | undefined;
    const p2 = feature.params.point2 as PlanePointRef | undefined;
    const p3 = feature.params.point3 as PlanePointRef | undefined;
    if (!p1?.point || !p2?.point || !p3?.point) return null;
    const res = computeThreePointsPlaneFrame(p1.point, p2.point, p3.point);
    return 'frame' in res ? res.frame : null;
  }
  if (feature.type === 'construction.planeTangent') {
    const face = feature.params.face as TangentFaceRef | undefined;
    if (!face) return null;
    const angle = angleDeg((feature.params.angle as ExpressionInput | undefined) ?? '0', ctx);
    return computeTangentPlaneFrame(
      face.cylOrigin,
      face.cylAxis,
      face.radius,
      face.refRadial,
      face.axisAnchor,
      angle,
    );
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
    if (!isConstructionPlaneType(feature.type)) {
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
    pickToken: z.string().optional(),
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

const CreatePlaneTwoEdgesSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  edge1: AnglePlaneAxisSchema,
  edge2: AnglePlaneAxisSchema,
  bounds: BoundsSchema.optional(),
});

export function planeTwoEdgesFeatureRefs(
  edge1: AnglePlaneAxisRef,
  edge2: AnglePlaneAxisRef,
): Record<string, { kind: 'topo'; body: string; name: string; signature: TopoRef['signature']; policy: TopoRef['policy'] } | { kind: 'feature'; id: string }> {
  const refs: Record<string, { kind: 'topo'; body: string; name: string; signature: TopoRef['signature']; policy: TopoRef['policy'] } | { kind: 'feature'; id: string }> = {};
  if (edge1.kind === 'edge' && edge1.edgeRef) refs.edge1 = edge1.edgeRef;
  else if (edge1.kind === 'sketchLine') refs.edge1 = { kind: 'feature', id: edge1.sketchId };
  if (edge2.kind === 'edge' && edge2.edgeRef) refs.edge2 = edge2.edgeRef;
  else if (edge2.kind === 'sketchLine') refs.edge2 = { kind: 'feature', id: edge2.sketchId };
  return refs;
}

globalCommandRegistry.register({
  type: 'construction.planeTwoEdges.create',
  version: 1,
  description: 'Creates a construction plane through two intersecting or parallel linear edges, sketch lines, or axes.',
  schema: CreatePlaneTwoEdgesSchema,
  execute: (doc, params) => {
    const id = params.id || mintId('pln_');
    const name = params.name || nextConstructionPlaneName(doc);
    const edge1 = params.edge1 as AnglePlaneAxisRef;
    const edge2 = params.edge2 as AnglePlaneAxisRef;
    const bounds = parseConstructionPlaneBounds(params.bounds);
    const feature: FeatureNode = {
      id,
      type: 'construction.planeTwoEdges',
      typeVersion: 1,
      name,
      suppressed: false,
      params: {
        edge1,
        edge2,
        ...(bounds ? { bounds } : {}),
      },
      refs: planeTwoEdgesFeatureRefs(edge1, edge2),
      status: 'ok',
    };
    const withFeature = insertFeature(doc, feature);
    return syncConstructionDatumsInDoc(withFeature);
  },
});

export const PlanePointRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('origin'), point: Vec3Schema, label: z.string().optional() }),
  z.object({ kind: z.literal('vertex'), body: z.string().min(1), point: Vec3Schema, label: z.string().optional() }),
  z.object({
    kind: z.literal('edgePoint'),
    body: z.string().min(1),
    edgeName: z.string().min(1),
    point: Vec3Schema,
    label: z.string().optional(),
  }),
  z.object({ kind: z.literal('sketchPoint'), sketchId: z.string().min(1), point: Vec3Schema, label: z.string().optional() }),
  z.object({ kind: z.literal('point'), point: Vec3Schema, label: z.string().optional() }),
]);

const CreatePlaneThreePointsSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  point1: PlanePointRefSchema,
  point2: PlanePointRefSchema,
  point3: PlanePointRefSchema,
  bounds: BoundsSchema.optional(),
});

globalCommandRegistry.register({
  type: 'construction.planeThreePoints.create',
  version: 1,
  description: 'Creates a construction plane through three non-collinear 3D points.',
  schema: CreatePlaneThreePointsSchema,
  execute: (doc, params) => {
    const id = params.id || mintId('pln_');
    const name = params.name || nextConstructionPlaneName(doc);
    const bounds = parseConstructionPlaneBounds(params.bounds);
    const feature: FeatureNode = {
      id,
      type: 'construction.planeThreePoints',
      typeVersion: 1,
      name,
      suppressed: false,
      params: {
        point1: params.point1,
        point2: params.point2,
        point3: params.point3,
        ...(bounds ? { bounds } : {}),
      },
      refs: {},
      status: 'ok',
    };
    const withFeature = insertFeature(doc, feature);
    return syncConstructionDatumsInDoc(withFeature);
  },
});

export const TangentFaceRefSchema = z.object({
  kind: z.literal('cylinder'),
  body: z.string().min(1),
  faceName: z.string().min(1),
  cylOrigin: Vec3Schema,
  cylAxis: Vec3Schema,
  radius: z.number().positive(),
  refRadial: Vec3Schema,
  axisAnchor: Vec3Schema,
  faceRef: TopoRefSchema.optional(),
});

const CreatePlaneTangentSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  face: TangentFaceRefSchema,
  angle: ExprInputSchema.default('0 deg'),
  bounds: BoundsSchema.optional(),
});

export function planeTangentFeatureRefs(
  face: TangentFaceRef,
): Record<string, { kind: 'topo'; body: string; name: string; signature: TopoRef['signature']; policy: TopoRef['policy'] }> {
  const refs: Record<string, { kind: 'topo'; body: string; name: string; signature: TopoRef['signature']; policy: TopoRef['policy'] }> = {};
  if (face.faceRef) refs.face = face.faceRef;
  return refs;
}

globalCommandRegistry.register({
  type: 'construction.planeTangent.create',
  version: 1,
  description: 'Creates a construction plane tangent to a cylindrical face at a specified angle.',
  schema: CreatePlaneTangentSchema,
  execute: (doc, params) => {
    const id = params.id || mintId('pln_');
    const name = params.name || nextConstructionPlaneName(doc);
    const face = params.face as TangentFaceRef;
    const bounds = parseConstructionPlaneBounds(params.bounds);
    const feature: FeatureNode = {
      id,
      type: 'construction.planeTangent',
      typeVersion: 1,
      name,
      suppressed: false,
      params: {
        face,
        angle: toExpression(params.angle ?? '0 deg'),
        ...(bounds ? { bounds } : {}),
      },
      refs: planeTangentFeatureRefs(face),
      status: 'ok',
    };
    const withFeature = insertFeature(doc, feature);
    return syncConstructionDatumsInDoc(withFeature);
  },
});
