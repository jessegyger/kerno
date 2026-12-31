import type { Face, Part } from '@classcad/smlibwasm';
import { makeFaceName } from '../core/naming/names';
import { MEET_PLANE_MM } from '../solid/meet';
import { fuseTouchingParts } from './combine';
import { batchNameFacesOnPart, mergeSmoothSplits } from './mergeCoplanar';
import { resolveFaceOnPart } from './mirror';

export type PatternObjectType = 'bodies' | 'faces';
export type PatternOperation = 'join' | 'newBody';
export type RectPatternSpacing = 'extent' | 'spacing';
export type RectPatternDirection = 'oneSide' | 'symmetric';
export type CircPatternType = 'full' | 'partial' | 'symmetric';
export type PathPatternSpacing = 'extent' | 'spacing';
export type PathPatternDirection = 'oneSide' | 'symmetric';
export type PathPatternOrientation = 'identical' | 'keepOrientation' | 'pathDirection';
export type PatternDatumAxis = 'x' | 'y' | 'z';

export type Vec3 = [number, number, number];

export interface PathPatternTransform {
  /** Reference point on the path for the original instance (s0). */
  origin: Vec3;
  /** Target point on the path for this copy (si). */
  target: Vec3;
  /** Translation delta (target - origin). */
  translation: Vec3;
  /** Unit rotation axis (about origin before translating to target) for pathDirection. */
  rotAxis: Vec3;
  /** Rotation angle in degrees for pathDirection (0 when identical). */
  rotAngleDeg: number;
}

export interface PathPatternMathInput {
  points: Vec3[];
  closed?: boolean;
  count: number;
  distance: number;
  spacingType: PathPatternSpacing;
  directionType: PathPatternDirection;
  orientation: PathPatternOrientation;
  /** World-space center of the source object(s), used by 'keepOrientation' to preserve path offset without rotating the object. */
  objectCenter?: Vec3;
  /** Normalized start position along the path [0..1], default 0. */
  startPoint?: number;
  /** Reverse direction along the path. */
  flip?: boolean;
}

export interface PatternFaceRefSpec {
  faceName?: string;
  at?: Vec3;
}

export interface ResolvedAxis3d {
  origin: Vec3;
  direction: Vec3;
}

const MIN_DELTA_VOL = 1e-6;
const MAX_PATTERN_COUNT = 100;

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

export function normalizeVec3(v: Vec3, fallback: Vec3 = [1, 0, 0]): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len < 1e-9) return fallback;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function datumAxisVector(axis: PatternDatumAxis): ResolvedAxis3d {
  if (axis === 'y') return { origin: [0, 0, 0], direction: [0, 1, 0] };
  if (axis === 'z') return { origin: [0, 0, 0], direction: [0, 0, 1] };
  return { origin: [0, 0, 0], direction: [1, 0, 0] };
}

/** Picks a clean unit vector orthogonal to `dir`, preferring +Y for X, +X for Y/Z. */
export function defaultOrthogonalDir(dir: Vec3): Vec3 {
  const u = normalizeVec3(dir, [1, 0, 0]);
  const hint: Vec3 =
    Math.abs(u[2]) > 0.9
      ? [1, 0, 0]
      : Math.abs(u[0]) > 0.9
        ? [0, 1, 0]
        : [0, 0, 1];
  const cx = u[1] * hint[2] - u[2] * hint[1];
  const cy = u[2] * hint[0] - u[0] * hint[2];
  const cz = u[0] * hint[1] - u[1] * hint[0];
  const len = Math.hypot(cx, cy, cz);
  if (len < 1e-6) return [0, 1, 0];
  // For X=[1,0,0] with hint=[0,1,0], cross is +Z; prefer +Y when u is horizontal along X
  if (Math.abs(u[2]) < 1e-3 && Math.abs(u[0]) > 0.9) return [0, 1, 0];
  if (Math.abs(u[2]) < 1e-3 && Math.abs(u[1]) > 0.9) return [1, 0, 0];
  return [cx / len, cy / len, cz / len];
}

/** Picks a clean unit vector orthogonal to both `dir1` and `dir2` (cross product). */
export function defaultThirdOrthogonalDir(dir1: Vec3, dir2: Vec3): Vec3 {
  const u1 = normalizeVec3(dir1, [1, 0, 0]);
  const u2 = normalizeVec3(dir2, defaultOrthogonalDir(u1));
  const cx = u1[1] * u2[2] - u1[2] * u2[1];
  const cy = u1[2] * u2[0] - u1[0] * u2[2];
  const cz = u1[0] * u2[1] - u1[1] * u2[0];
  const len = Math.hypot(cx, cy, cz);
  if (len < 1e-6) return defaultOrthogonalDir(u1);
  return [cx / len, cy / len, cz / len];
}

function axisOffsets1D(
  count: number,
  distance: number,
  spacingType: RectPatternSpacing,
  directionType: RectPatternDirection,
): number[] {
  const c = Math.max(1, Math.min(MAX_PATTERN_COUNT, Math.round(count || 1)));
  if (c <= 1 || !Number.isFinite(distance) || Math.abs(distance) < 1e-6) {
    return [0];
  }
  const step = spacingType === 'extent' ? distance / (c - 1) : distance;
  if (directionType === 'symmetric') {
    const out = [0];
    for (let idx = 0; idx < c - 1; idx += 1) {
      const ring = Math.floor(idx / 2) + 1;
      const sign = idx % 2 === 0 ? 1 : -1;
      out.push(sign * ring * step);
    }
    return out;
  }
  const out: number[] = [];
  for (let i = 0; i < c; i += 1) {
    out.push(i * step);
  }
  return out;
}

export interface RectPatternMathInput {
  dir1: Vec3;
  count1: number;
  distance1: number;
  spacingType1: RectPatternSpacing;
  directionType1: RectPatternDirection;
  dir2?: Vec3;
  count2?: number;
  distance2?: number;
  spacingType2?: RectPatternSpacing;
  directionType2?: RectPatternDirection;
  dir3?: Vec3;
  count3?: number;
  distance3?: number;
  spacingType3?: RectPatternSpacing;
  directionType3?: RectPatternDirection;
}

/**
 * Computes all copy translation vectors [dx, dy, dz] for a 1D, 2D, or 3D rectangular pattern.
 * Skips the original instance at [0, 0, 0].
 */
export function computeRectPatternTranslations(input: RectPatternMathInput): Vec3[] {
  const u1 = normalizeVec3(input.dir1, [1, 0, 0]);
  const u2 = input.dir2 ? normalizeVec3(input.dir2, defaultOrthogonalDir(u1)) : defaultOrthogonalDir(u1);
  const u3 = input.dir3
    ? normalizeVec3(input.dir3, defaultThirdOrthogonalDir(u1, u2))
    : defaultThirdOrthogonalDir(u1, u2);
  const off1 = axisOffsets1D(input.count1, input.distance1, input.spacingType1, input.directionType1);
  const off2 = axisOffsets1D(
    input.count2 ?? 1,
    input.distance2 ?? 0,
    input.spacingType2 ?? 'spacing',
    input.directionType2 ?? 'oneSide',
  );
  const off3 = axisOffsets1D(
    input.count3 ?? 1,
    input.distance3 ?? 0,
    input.spacingType3 ?? 'spacing',
    input.directionType3 ?? 'oneSide',
  );

  const out: Vec3[] = [];
  for (let i = 0; i < off1.length; i += 1) {
    for (let j = 0; j < off2.length; j += 1) {
      for (let k = 0; k < off3.length; k += 1) {
        if (i === 0 && j === 0 && k === 0) continue;
        const s1 = off1[i];
        const s2 = off2[j];
        const s3 = off3[k];
        const dx = round6(s1 * u1[0] + s2 * u2[0] + s3 * u3[0]);
        const dy = round6(s1 * u1[1] + s2 * u2[1] + s3 * u3[1]);
        const dz = round6(s1 * u1[2] + s2 * u2[2] + s3 * u3[2]);
        if (Math.hypot(dx, dy, dz) < 1e-6) continue;
        out.push([dx, dy, dz]);
      }
    }
  }
  return out;
}

/**
 * Computes copy rotation angles in degrees around the pattern axis.
 * Skips the original instance at 0 deg.
 */
export function computeCircPatternAnglesDeg(
  count: number,
  type: CircPatternType,
  angleDeg: number,
  flip = false,
): number[] {
  const c = Math.max(1, Math.min(MAX_PATTERN_COUNT, Math.round(count || 1)));
  if (c < 2) return [];
  const dir = flip ? -1 : 1;

  if (type === 'full') {
    const step = (dir * 360) / c;
    const out: number[] = [];
    for (let k = 1; k < c; k += 1) {
      out.push(round6(k * step));
    }
    return out;
  }

  const sweep = Number.isFinite(angleDeg) ? angleDeg : 0;
  if (Math.abs(sweep) < 1e-6) return [];
  const total = dir * sweep;
  const step = total / (c - 1);

  if (type === 'partial') {
    const out: number[] = [];
    for (let k = 1; k < c; k += 1) {
      out.push(round6(k * step));
    }
    return out;
  }

  // Symmetric: distribute copies symmetrically on both sides of the original.
  const out: number[] = [];
  for (let idx = 0; idx < c - 1; idx += 1) {
    const ring = Math.floor(idx / 2) + 1;
    const sign = idx % 2 === 0 ? 1 : -1;
    out.push(round6(sign * ring * step));
  }
  return out;
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function rotateVecAroundAxis(v: Vec3, axis: Vec3, angleRad: number): Vec3 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const axv = cross3(axis, v);
  const ad = dot3(axis, v);
  return [
    v[0] * c + axv[0] * s + axis[0] * ad * (1 - c),
    v[1] * c + axv[1] * s + axis[1] * ad * (1 - c),
    v[2] * c + axv[2] * s + axis[2] * ad * (1 - c),
  ];
}

function parallelTransport(v: Vec3, tFrom: Vec3, tTo: Vec3): Vec3 {
  const d = Math.max(-1, Math.min(1, dot3(tFrom, tTo)));
  if (d > 1 - 1e-9) return v;
  if (d < -1 + 1e-9) return [-v[0], -v[1], -v[2]];
  const axis = normalizeVec3(cross3(tFrom, tTo), [0, 0, 1]);
  const angle = Math.acos(d);
  return normalizeVec3(rotateVecAroundAxis(v, axis, angle), v);
}

interface PathFrame3d {
  point: Vec3;
  tangent: Vec3;
  normal: Vec3;
  binormal: Vec3;
}

interface PreparedPath {
  pts: Vec3[];
  closed: boolean;
  segCount: number;
  cumLen: number[];
  totalLength: number;
  planarB: Vec3 | null;
  segTangents: Vec3[];
  segStartTan: Vec3[];
  segEndTan: Vec3[];
  segNormals: Vec3[];
  segBinormals: Vec3[];
}

export function pathPolylineLength(points: Vec3[], closed = false): number {
  if (points.length < 2) return 0;
  const segCount = closed ? points.length : points.length - 1;
  let total = 0;
  for (let i = 0; i < segCount; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    total += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return total;
}

/**
 * Samples a world-space point and unit tangent along a 3D polyline at arc-length `s` (in mm).
 */
export function samplePathPointAndTangent(
  points: Vec3[],
  closed: boolean,
  s: number,
): { point: Vec3; tangent: Vec3; normal: Vec3; totalLength: number } | null {
  const prep = preparePath(points, closed);
  if (!prep) return null;
  const f = samplePreparedPath(prep, s);
  return { point: f.point, tangent: f.tangent, normal: f.normal, totalLength: prep.totalLength };
}

function detectPlanarNormal(pts: Vec3[], segCount: number): Vec3 | null {
  if (segCount < 2) return null;
  let refTan: Vec3 | null = null;
  let planeNorm: Vec3 | null = null;
  for (let i = 0; i < segCount; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (l < 1e-6) continue;
    const t: Vec3 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l, (b[2] - a[2]) / l];
    if (!refTan) {
      refTan = t;
      continue;
    }
    const c = cross3(refTan, t);
    const cl = Math.hypot(c[0], c[1], c[2]);
    if (cl > 1e-4) {
      planeNorm = [c[0] / cl, c[1] / cl, c[2] / cl];
      break;
    }
  }
  if (!planeNorm) return null;
  const origin = pts[0];
  for (let i = 1; i < pts.length; i += 1) {
    const p = pts[i];
    const off = Math.abs(
      (p[0] - origin[0]) * planeNorm[0] +
        (p[1] - origin[1]) * planeNorm[1] +
        (p[2] - origin[2]) * planeNorm[2],
    );
    if (off > 1e-2) return null;
  }
  return planeNorm;
}

function preparePath(points: Vec3[], closed: boolean): PreparedPath | null {
  if (points.length < 2) return null;
  // Clean consecutive duplicates while preserving closing wrap
  const pts: Vec3[] = [points[0]];
  for (let i = 1; i < points.length; i += 1) {
    const prev = pts[pts.length - 1];
    const cur = points[i];
    if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]) > 1e-6) {
      pts.push(cur);
    }
  }
  if (closed && pts.length > 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) <= 1e-5) {
      pts.pop();
    }
  }
  if (pts.length < 2) return null;

  const segCount = closed ? pts.length : pts.length - 1;
  const cumLen: number[] = [0];
  const segTangents: Vec3[] = [];
  for (let i = 0; i < segCount; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const l = Math.hypot(dx, dy, dz);
    cumLen.push(cumLen[i] + l);
    segTangents.push(l > 1e-9 ? [dx / l, dy / l, dz / l] : segTangents[i - 1] ?? [1, 0, 0]);
  }
  const totalLength = cumLen[segCount];
  if (totalLength < 1e-6) return null;

  // Build rotation-minimizing (parallel-transport) frames per segment.
  const planarB = detectPlanarNormal(pts, segCount);
  const segNormals: Vec3[] = [];
  const segBinormals: Vec3[] = [];

  const t0 = segTangents[0];
  let b0: Vec3;
  let n0: Vec3;
  if (planarB) {
    b0 = planarB;
    n0 = normalizeVec3(cross3(b0, t0), defaultOrthogonalDir(t0));
    b0 = normalizeVec3(cross3(t0, n0), planarB);
  } else {
    n0 = defaultOrthogonalDir(t0);
    b0 = normalizeVec3(cross3(t0, n0), [0, 0, 1]);
  }
  segNormals.push(n0);
  segBinormals.push(b0);

  for (let i = 1; i < segCount; i += 1) {
    const ti = segTangents[i];
    if (planarB) {
      const ni = normalizeVec3(cross3(planarB, ti), segNormals[i - 1]);
      const bi = normalizeVec3(cross3(ti, ni), planarB);
      segNormals.push(ni);
      segBinormals.push(bi);
    } else {
      const ni = parallelTransport(segNormals[i - 1], segTangents[i - 1], ti);
      const bi = normalizeVec3(cross3(ti, ni), segBinormals[i - 1]);
      segNormals.push(ni);
      segBinormals.push(bi);
    }
  }

  // Smooth vertex-interpolated tangents along curved segments (circles, arcs, splines)
  // while keeping sharp corners (> ~31 deg) crisp.
  const SMOOTH_COS = 0.85;
  const segStartTan: Vec3[] = new Array(segCount);
  const segEndTan: Vec3[] = new Array(segCount);
  for (let i = 0; i < segCount; i += 1) {
    const ti = segTangents[i]!;
    // Start tangent of segment i
    if (i > 0 || closed) {
      const prev = segTangents[(i - 1 + segCount) % segCount]!;
      if (dot3(prev, ti) > SMOOTH_COS) {
        segStartTan[i] = normalizeVec3([prev[0] + ti[0], prev[1] + ti[1], prev[2] + ti[2]], ti);
      } else {
        segStartTan[i] = ti;
      }
    } else if (segCount >= 2 && dot3(ti, segTangents[1]!) > SMOOTH_COS) {
      // Exact analytical end tangent reflection on an open smooth curve/arc
      const t1 = segTangents[1]!;
      const tJoin = normalizeVec3([ti[0] + t1[0], ti[1] + t1[1], ti[2] + t1[2]], ti);
      const d = dot3(tJoin, ti);
      segStartTan[i] = normalizeVec3(
        [2 * d * ti[0] - tJoin[0], 2 * d * ti[1] - tJoin[1], 2 * d * ti[2] - tJoin[2]],
        ti,
      );
    } else {
      segStartTan[i] = ti;
    }

    // End tangent of segment i
    if (i < segCount - 1 || closed) {
      const next = segTangents[(i + 1) % segCount]!;
      if (dot3(ti, next) > SMOOTH_COS) {
        segEndTan[i] = normalizeVec3([ti[0] + next[0], ti[1] + next[1], ti[2] + next[2]], ti);
      } else {
        segEndTan[i] = ti;
      }
    } else if (segCount >= 2 && dot3(segTangents[i - 1]!, ti) > SMOOTH_COS) {
      const tPrev = segTangents[i - 1]!;
      const tJoin = normalizeVec3([tPrev[0] + ti[0], tPrev[1] + ti[1], tPrev[2] + ti[2]], ti);
      const d = dot3(tJoin, ti);
      segEndTan[i] = normalizeVec3(
        [2 * d * ti[0] - tJoin[0], 2 * d * ti[1] - tJoin[1], 2 * d * ti[2] - tJoin[2]],
        ti,
      );
    } else {
      segEndTan[i] = ti;
    }
  }

  return {
    pts,
    closed,
    segCount,
    cumLen,
    totalLength,
    planarB,
    segTangents,
    segStartTan,
    segEndTan,
    segNormals,
    segBinormals,
  };
}

function frameOnSegment(prep: PreparedPath, seg: number, u: number, point: Vec3): PathFrame3d {
  const tA = prep.segStartTan[seg]!;
  const tB = prep.segEndTan[seg]!;
  const tangent = normalizeVec3(
    [tA[0] + (tB[0] - tA[0]) * u, tA[1] + (tB[1] - tA[1]) * u, tA[2] + (tB[2] - tA[2]) * u],
    prep.segTangents[seg]!,
  );
  if (prep.planarB) {
    const normal = normalizeVec3(cross3(prep.planarB, tangent), prep.segNormals[seg]!);
    const binormal = normalizeVec3(cross3(tangent, normal), prep.planarB);
    return { point, tangent, normal, binormal };
  }
  const normal = parallelTransport(prep.segNormals[seg]!, prep.segTangents[seg]!, tangent);
  const binormal = normalizeVec3(cross3(tangent, normal), prep.segBinormals[seg]!);
  return { point, tangent, normal, binormal };
}

function samplePreparedPath(prep: PreparedPath, rawS: number): PathFrame3d {
  const { pts, closed, segCount, cumLen, totalLength } = prep;
  let s = rawS;
  if (closed) {
    s = ((s % totalLength) + totalLength) % totalLength;
  } else if (s < 0) {
    const f0 = frameOnSegment(prep, 0, 0, pts[0]!);
    const t0 = f0.tangent;
    const p0 = pts[0]!;
    return {
      ...f0,
      point: [p0[0] + t0[0] * s, p0[1] + t0[1] * s, p0[2] + t0[2] * s],
    };
  } else if (s > totalLength) {
    const last = segCount - 1;
    const pEnd = pts[pts.length - 1]!;
    const fEnd = frameOnSegment(prep, last, 1, pEnd);
    const tLast = fEnd.tangent;
    const extra = s - totalLength;
    return {
      ...fEnd,
      point: [pEnd[0] + tLast[0] * extra, pEnd[1] + tLast[1] * extra, pEnd[2] + tLast[2] * extra],
    };
  }

  // Binary search for segment containing s
  let lo = 0;
  let hi = segCount - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumLen[mid + 1] < s) lo = mid + 1;
    else hi = mid;
  }
  const seg = lo;
  const segLen = cumLen[seg + 1] - cumLen[seg];
  const u = segLen > 1e-9 ? Math.max(0, Math.min(1, (s - cumLen[seg]) / segLen)) : 0;
  const a = pts[seg]!;
  const b = pts[(seg + 1) % pts.length]!;
  const point: Vec3 = [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
  ];
  return frameOnSegment(prep, seg, u, point);
}

/**
 * Extracts exact axis-angle (in degrees) of the rotation matrix R = [T1 N1 B1] * [T0 N0 B0]^T.
 */
function rotationBetweenFrames(f0: PathFrame3d, f1: PathFrame3d): { axis: Vec3; angleDeg: number } {
  // R_ij = T1_i*T0_j + N1_i*N0_j + B1_i*B0_j
  const r00 = f1.tangent[0] * f0.tangent[0] + f1.normal[0] * f0.normal[0] + f1.binormal[0] * f0.binormal[0];
  const r01 = f1.tangent[0] * f0.tangent[1] + f1.normal[0] * f0.normal[1] + f1.binormal[0] * f0.binormal[1];
  const r02 = f1.tangent[0] * f0.tangent[2] + f1.normal[0] * f0.normal[2] + f1.binormal[0] * f0.binormal[2];
  const r10 = f1.tangent[1] * f0.tangent[0] + f1.normal[1] * f0.normal[0] + f1.binormal[1] * f0.binormal[0];
  const r11 = f1.tangent[1] * f0.tangent[1] + f1.normal[1] * f0.normal[1] + f1.binormal[1] * f0.binormal[1];
  const r12 = f1.tangent[1] * f0.tangent[2] + f1.normal[1] * f0.normal[2] + f1.binormal[1] * f0.binormal[2];
  const r20 = f1.tangent[2] * f0.tangent[0] + f1.normal[2] * f0.normal[0] + f1.binormal[2] * f0.binormal[0];
  const r21 = f1.tangent[2] * f0.tangent[1] + f1.normal[2] * f0.normal[1] + f1.binormal[2] * f0.binormal[1];
  const r22 = f1.tangent[2] * f0.tangent[2] + f1.normal[2] * f0.normal[2] + f1.binormal[2] * f0.binormal[2];

  const trace = r00 + r11 + r22;
  const cosAngle = Math.max(-1, Math.min(1, (trace - 1) * 0.5));
  const angleRad = Math.acos(cosAngle);
  const angleDeg = round6((angleRad * 180) / Math.PI);
  if (Math.abs(angleDeg) < 1e-5) {
    return { axis: [0, 0, 1], angleDeg: 0 };
  }

  let ax = r21 - r12;
  let ay = r02 - r20;
  let az = r10 - r01;
  const len = Math.hypot(ax, ay, az);
  if (len > 1e-6) {
    return { axis: [ax / len, ay / len, az / len], angleDeg };
  }
  // 180-degree rotation fallback: extract axis from largest diagonal entry of (R + I)/2
  const xx = Math.max(0, (r00 + 1) * 0.5);
  const yy = Math.max(0, (r11 + 1) * 0.5);
  const zz = Math.max(0, (r22 + 1) * 0.5);
  if (xx >= yy && xx >= zz) {
    ax = Math.sqrt(xx);
    ay = ax > 1e-6 ? r01 / (2 * ax) : 0;
    az = ax > 1e-6 ? r02 / (2 * ax) : 0;
  } else if (yy >= xx && yy >= zz) {
    ay = Math.sqrt(yy);
    ax = ay > 1e-6 ? r01 / (2 * ay) : 0;
    az = ay > 1e-6 ? r12 / (2 * ay) : 0;
  } else {
    az = Math.sqrt(zz);
    ax = az > 1e-6 ? r02 / (2 * az) : 0;
    ay = az > 1e-6 ? r12 / (2 * az) : 0;
  }
  return { axis: normalizeVec3([ax, ay, az], f0.binormal), angleDeg: 180 };
}

/**
 * Computes rigid copy transforms along a 3D path polyline (open or closed).
 * Skips the original instance at startPoint.
 */
export function computePathPatternTransforms(input: PathPatternMathInput): PathPatternTransform[] {
  const prep = preparePath(input.points, Boolean(input.closed));
  if (!prep) return [];

  const c = Math.max(1, Math.min(MAX_PATTERN_COUNT, Math.round(input.count || 1)));
  if (c <= 1 || !Number.isFinite(input.distance) || Math.abs(input.distance) < 1e-6) {
    return [];
  }

  const totalLen = prep.totalLength;
  const startRatio = Math.max(0, Math.min(1, Number.isFinite(input.startPoint) ? input.startPoint! : 0));
  const s0 = startRatio * totalLen;
  const sign = input.flip ? -1 : 1;

  // On a closed path in extent mode where distance covers the full loop, distribute evenly
  // around the loop (totalLen / c) so the last copy doesn't overlap the original.
  const fullClosedLoop =
    prep.closed &&
    input.spacingType === 'extent' &&
    input.directionType === 'oneSide' &&
    Math.abs(Math.abs(input.distance) - totalLen) <= Math.max(1e-2, totalLen * 1e-3);

  const step =
    input.spacingType === 'extent'
      ? fullClosedLoop
        ? input.distance / c
        : input.distance / (c - 1)
      : input.distance;

  const offsets: number[] = [];
  if (input.directionType === 'symmetric') {
    for (let idx = 0; idx < c - 1; idx += 1) {
      const ring = Math.floor(idx / 2) + 1;
      const side = idx % 2 === 0 ? 1 : -1;
      offsets.push(sign * side * ring * step);
    }
  } else {
    for (let k = 1; k < c; k += 1) {
      offsets.push(sign * k * step);
    }
  }

  const f0 = samplePreparedPath(prep, s0);
  const out: PathPatternTransform[] = [];
  for (const ds of offsets) {
    const fi = samplePreparedPath(prep, s0 + ds);
    const tx = round6(fi.point[0] - f0.point[0]);
    const ty = round6(fi.point[1] - f0.point[1]);
    const tz = round6(fi.point[2] - f0.point[2]);
    if (input.orientation === 'pathDirection') {
      const rot = rotationBetweenFrames(f0, fi);
      if (Math.hypot(tx, ty, tz) < 1e-6 && Math.abs(rot.angleDeg) < 1e-5) continue;
      out.push({
        origin: f0.point,
        target: fi.point,
        translation: [tx, ty, tz],
        rotAxis: rot.axis,
        rotAngleDeg: rot.angleDeg,
      });
    } else if (input.orientation === 'keepOrientation' && input.objectCenter) {
      const rot = rotationBetweenFrames(f0, fi);
      const off0: Vec3 = [
        input.objectCenter[0] - f0.point[0],
        input.objectCenter[1] - f0.point[1],
        input.objectCenter[2] - f0.point[2],
      ];
      const offI =
        Math.abs(rot.angleDeg) < 1e-5
          ? off0
          : rotateVecAroundAxis(off0, rot.axis, (rot.angleDeg * Math.PI) / 180);
      const dx = round6(fi.point[0] + offI[0] - input.objectCenter[0]);
      const dy = round6(fi.point[1] + offI[1] - input.objectCenter[1]);
      const dz = round6(fi.point[2] + offI[2] - input.objectCenter[2]);
      if (Math.hypot(dx, dy, dz) < 1e-6) continue;
      out.push({
        origin: f0.point,
        target: fi.point,
        translation: [dx, dy, dz],
        rotAxis: [0, 0, 1],
        rotAngleDeg: 0,
      });
    } else {
      if (Math.hypot(tx, ty, tz) < 1e-6) continue;
      out.push({
        origin: f0.point,
        target: fi.point,
        translation: [tx, ty, tz],
        rotAxis: [0, 0, 1],
        rotAngleDeg: 0,
      });
    }
  }
  return out;
}

function boxesNear(
  a: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
  b: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
  pad: number,
): boolean {
  return (
    a.min.x <= b.max.x + pad &&
    b.min.x <= a.max.x + pad &&
    a.min.y <= b.max.y + pad &&
    b.min.y <= a.max.y + pad &&
    a.min.z <= b.max.z + pad &&
    b.min.z <= a.max.z + pad
  );
}

function namePatternFaces(part: Part, featureId: string, prefix: string, tag: string): Part {
  const allFaces = [...part.faces()];
  const entries = allFaces
    .map((face, index) => {
      const c = face.center();
      return {
        face,
        index,
        at: [c.x, c.y, c.z] as Vec3,
        area: face.area,
        geomType: face.geomType,
      };
    })
    .sort((a, b) => {
      const dx = Math.round((a.at[0] - b.at[0]) * 1e4);
      if (dx !== 0) return dx;
      const dy = Math.round((a.at[1] - b.at[1]) * 1e4);
      if (dy !== 0) return dy;
      const dz = Math.round((a.at[2] - b.at[2]) * 1e4);
      if (dz !== 0) return dz;
      if (Math.abs(a.area - b.area) > 1e-4) return a.area - b.area;
      return a.geomType.localeCompare(b.geomType);
    });

  const faces: Face[] = [];
  const names: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    faces.push(entries[i].face);
    names.push(makeFaceName(featureId, `${prefix}.${tag}.${i}`));
  }
  return batchNameFacesOnPart(part, faces, names);
}

function removeFeatureFaces(part: Part, selected: Face[]): Part {
  try {
    return part.removeFaces(selected);
  } catch (primaryErr) {
    let allFillets: Face[] = [];
    try {
      allFillets = [...part.faces().fillets()];
    } catch {
      allFillets = [];
    }
    const filletSet = selected.filter((f) => allFillets.some((rf) => rf.equals(f)));
    if (filletSet.length > 0 && filletSet.length < selected.length) {
      try {
        const noFillet = part.removeFillets(filletSet);
        const nonFillets = selected.filter((f) => !filletSet.includes(f));
        const noFilletFaces = [...noFillet.faces()];
        const remaining: Face[] = [];
        for (const orig of nonFillets) {
          const oc = orig.center();
          const match = noFilletFaces
            .filter((f) => f.geomType === orig.geomType)
            .sort((a, b) => a.distanceTo(oc) - b.distanceTo(oc))[0];
          if (match && !remaining.some((r) => r.equals(match))) {
            remaining.push(match);
          }
        }
        if (remaining.length > 0) {
          return noFillet.removeFaces(remaining);
        }
      } catch {
        // Fall through to helpful error below.
      }
    }
    const detail = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    throw new Error(
      `Could not pattern selected faces: select all faces of the feature (e.g., side and cap of a boss, or wall and floor of a pocket). (${detail})`,
    );
  }
}

function applyPatternedBodies(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    prefix: string;
    operation: PatternOperation;
    sources: { id: string; part: Part }[];
    allBodies: { id: string; part: Part }[];
    outputIds?: string[];
    transforms: ((part: Part) => Part)[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  if (options.sources.length === 0) {
    throw new Error('Pattern needs at least one body.');
  }
  const working = options.allBodies.map((b) => ({ id: b.id, part: b.part }));
  const touched: string[] = [];
  if (options.transforms.length === 0) {
    return { bodies: working, touched };
  }

  let flatIdx = 0;

  if (options.operation === 'newBody') {
    options.sources.forEach((src, srcIdx) => {
      options.transforms.forEach((xform, copyIdx) => {
        const copy = namePatternFaces(
          xform(src.part),
          options.featureId,
          options.prefix,
          `${srcIdx}.${copyIdx}`,
        );
        const outId = options.outputIds?.[flatIdx] || `body_${options.featureId}_${flatIdx}`;
        flatIdx += 1;
        const existingIdx = working.findIndex((b) => b.id === outId);
        if (existingIdx >= 0) working[existingIdx] = { id: outId, part: copy };
        else working.push({ id: outId, part: copy });
        if (!touched.includes(outId)) touched.push(outId);
      });
    });
    return { bodies: working, touched };
  }

  // Join mode: fuse each copy into its touching/overlapping target (prioritizing source body),
  // or keep as a separate body if disjoint from all existing bodies.
  options.sources.forEach((src, srcIdx) => {
    options.transforms.forEach((xform, copyIdx) => {
      const copy = namePatternFaces(
        xform(src.part),
        options.featureId,
        options.prefix,
        `${srcIdx}.${copyIdx}`,
      );
      const copyBox = copy.bbox();
      const candidateIndices: number[] = [];
      const srcIdxInWorking = working.findIndex((b) => b.id === src.id);
      if (srcIdxInWorking >= 0) candidateIndices.push(srcIdxInWorking);
      for (let i = 0; i < working.length; i += 1) {
        if (i !== srcIdxInWorking) candidateIndices.push(i);
      }

      let connected = false;
      for (const cIdx of candidateIndices) {
        const candidate = working[cIdx];
        if (!boxesNear(candidate.part.bbox(), copyBox, MEET_PLANE_MM + 0.05)) continue;
        try {
          const res = fuseTouchingParts(smlib, candidate.part, copy);
          if (res.connected) {
            working[cIdx] = { id: candidate.id, part: res.part };
            if (!touched.includes(candidate.id)) touched.push(candidate.id);
            connected = true;
            break;
          }
        } catch {
          // Continue checking other candidates if this pair failed to fuse.
        }
      }

      if (!connected) {
        const outId = options.outputIds?.[flatIdx] || `body_${options.featureId}_${flatIdx}`;
        const existingIdx = working.findIndex((b) => b.id === outId);
        if (existingIdx >= 0) working[existingIdx] = { id: outId, part: copy };
        else working.push({ id: outId, part: copy });
        if (!touched.includes(outId)) touched.push(outId);
      }
      flatIdx += 1;
    });
  });

  return { bodies: working, touched };
}

function applyPatternedFaces(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    prefix: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; part: Part }[];
    outputIds?: string[];
    transforms: ((part: Part) => Part)[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  if (options.faceGroups.length === 0) {
    throw new Error('Pattern faces needs at least one selected face.');
  }
  const working = options.allBodies.map((b) => ({ id: b.id, part: b.part }));
  const touched: string[] = [];
  if (options.transforms.length === 0) {
    return { bodies: working, touched };
  }

  let flatIdx = 0;

  options.faceGroups.forEach((group, gIdx) => {
    const hostIdx = working.findIndex((b) => b.id === group.bodyId);
    if (hostIdx < 0) {
      throw new Error(`Target body '${group.bodyId}' was not found.`);
    }
    const hostPart = working[hostIdx].part;
    const selected: Face[] = [];
    for (const ref of group.faces) {
      const face = resolveFaceOnPart(hostPart, ref);
      if (face && !selected.some((existing) => existing.equals(face))) {
        selected.push(face);
      }
    }
    if (selected.length === 0) {
      throw new Error('Could not find the selected faces on that body anymore. Pick again.');
    }

    const clean = removeFeatureFaces(hostPart, selected);
    const added = hostPart.cut(clean);
    const removed = clean.cut(hostPart);
    const hasAdded = [...added.faces()].length > 0 && added.volume > MIN_DELTA_VOL;
    const hasRemoved = [...removed.faces()].length > 0 && removed.volume > MIN_DELTA_VOL;

    if (!hasAdded && !hasRemoved) {
      throw new Error('Selected faces produced no patternable geometry.');
    }

    let current = hostPart;
    let hostModified = false;

    options.transforms.forEach((xform, copyIdx) => {
      const copyAdded = hasAdded
        ? namePatternFaces(xform(added), options.featureId, options.prefix, `fa.${gIdx}.${copyIdx}`)
        : null;
      const copyRemoved = hasRemoved
        ? namePatternFaces(xform(removed), options.featureId, options.prefix, `fr.${gIdx}.${copyIdx}`)
        : null;

      if (options.operation === 'newBody') {
        if (copyAdded) {
          const outId = options.outputIds?.[flatIdx] || `body_${options.featureId}_${flatIdx}`;
          const existingIdx = working.findIndex((b) => b.id === outId);
          if (existingIdx >= 0) working[existingIdx] = { id: outId, part: copyAdded };
          else working.push({ id: outId, part: copyAdded });
          if (!touched.includes(outId)) touched.push(outId);
          flatIdx += 1;
        }
        // Holes, pockets, and cutouts (`copyRemoved`) must always cut into the host body
        // rather than creating floating solid plugs inside the part.
        if (copyRemoved) {
          current = mergeSmoothSplits(current.cut(copyRemoved));
          hostModified = true;
        }
        return;
      }

      if (copyAdded) {
        const res = fuseTouchingParts(smlib, current, copyAdded);
        if (res.connected) {
          current = res.part;
          hostModified = true;
        } else {
          let bridgedOther = false;
          const addedBox = copyAdded.bbox();
          for (let i = 0; i < working.length; i += 1) {
            if (i === hostIdx) continue;
            if (!boxesNear(working[i].part.bbox(), addedBox, MEET_PLANE_MM + 0.05)) continue;
            try {
              const otherRes = fuseTouchingParts(smlib, working[i].part, copyAdded);
              if (otherRes.connected) {
                working[i] = { id: working[i].id, part: otherRes.part };
                if (!touched.includes(working[i].id)) touched.push(working[i].id);
                bridgedOther = true;
                break;
              }
            } catch {
              // Try next candidate
            }
          }
          if (!bridgedOther) {
            const outId = options.outputIds?.[flatIdx] || `body_${options.featureId}_${flatIdx}`;
            working.push({ id: outId, part: copyAdded });
            if (!touched.includes(outId)) touched.push(outId);
          }
        }
      }

      if (copyRemoved) {
        current = mergeSmoothSplits(current.cut(copyRemoved));
        hostModified = true;
      }
      flatIdx += 1;
    });

    if (hostModified) {
      working[hostIdx] = { id: working[hostIdx].id, part: current };
      if (!touched.includes(working[hostIdx].id)) touched.push(working[hostIdx].id);
    }
  });

  return { bodies: working, touched };
}

export function patternRectBodiesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    sources: { id: string; part: Part }[];
    allBodies: { id: string; part: Part }[];
    translations: Vec3[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const transforms = options.translations.map(
    ([dx, dy, dz]) =>
      (part: Part) =>
        part.translate(dx, dy, dz),
  );
  return applyPatternedBodies(smlib, {
    featureId: options.featureId,
    prefix: 'patRect',
    operation: options.operation,
    sources: options.sources,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}

export function patternRectFacesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; part: Part }[];
    translations: Vec3[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const transforms = options.translations.map(
    ([dx, dy, dz]) =>
      (part: Part) =>
        part.translate(dx, dy, dz),
  );
  return applyPatternedFaces(smlib, {
    featureId: options.featureId,
    prefix: 'patRect',
    operation: options.operation,
    faceGroups: options.faceGroups,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}

export function patternCircBodiesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    sources: { id: string; part: Part }[];
    allBodies: { id: string; part: Part }[];
    axis: ResolvedAxis3d;
    anglesDeg: number[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const dir = normalizeVec3(options.axis.direction, [0, 0, 1]);
  const ax = new smlib.Axis(options.axis.origin, dir);
  const transforms = options.anglesDeg.map(
    (deg) =>
      (part: Part) =>
        part.rotate(ax, deg),
  );
  return applyPatternedBodies(smlib, {
    featureId: options.featureId,
    prefix: 'patCirc',
    operation: options.operation,
    sources: options.sources,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}

export function patternCircFacesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; part: Part }[];
    axis: ResolvedAxis3d;
    anglesDeg: number[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const dir = normalizeVec3(options.axis.direction, [0, 0, 1]);
  const ax = new smlib.Axis(options.axis.origin, dir);
  const transforms = options.anglesDeg.map(
    (deg) =>
      (part: Part) =>
        part.rotate(ax, deg),
  );
  return applyPatternedFaces(smlib, {
    featureId: options.featureId,
    prefix: 'patCirc',
    operation: options.operation,
    faceGroups: options.faceGroups,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}

function buildPathPartTransforms(
  smlib: typeof import('@classcad/smlibwasm'),
  specs: PathPatternTransform[],
): ((part: Part) => Part)[] {
  return specs.map((spec) => (part: Part) => {
    if (Math.abs(spec.rotAngleDeg) < 1e-5) {
      return part.translate(spec.translation[0], spec.translation[1], spec.translation[2]);
    }
    const ax = new smlib.Axis([0, 0, 0], normalizeVec3(spec.rotAxis, [0, 0, 1]));
    return part
      .translate(-spec.origin[0], -spec.origin[1], -spec.origin[2])
      .rotate(ax, spec.rotAngleDeg)
      .translate(spec.target[0], spec.target[1], spec.target[2]);
  });
}

export function patternPathBodiesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    sources: { id: string; part: Part }[];
    allBodies: { id: string; part: Part }[];
    transforms: PathPatternTransform[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const transforms = buildPathPartTransforms(smlib, options.transforms);
  return applyPatternedBodies(smlib, {
    featureId: options.featureId,
    prefix: 'patPath',
    operation: options.operation,
    sources: options.sources,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}

export function patternPathFacesParts(
  smlib: typeof import('@classcad/smlibwasm'),
  options: {
    featureId: string;
    operation: PatternOperation;
    faceGroups: { bodyId: string; faces: PatternFaceRefSpec[] }[];
    allBodies: { id: string; part: Part }[];
    transforms: PathPatternTransform[];
    outputIds?: string[];
  },
): { bodies: { id: string; part: Part }[]; touched: string[] } {
  const transforms = buildPathPartTransforms(smlib, options.transforms);
  return applyPatternedFaces(smlib, {
    featureId: options.featureId,
    prefix: 'patPath',
    operation: options.operation,
    faceGroups: options.faceGroups,
    allBodies: options.allBodies,
    outputIds: options.outputIds,
    transforms,
  });
}
