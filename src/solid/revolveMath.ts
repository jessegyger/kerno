import type { DocumentModel } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import type { TopoRef } from '../core/naming/topoRef';
import { lineWorld, type SketchParams } from '../sketch/model';
import { regionSamples } from '../sketch/loops';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import type { SweepFace } from './infer';

export type RevolveOperation = 'join' | 'cut' | 'intersect' | 'new';
export type RevolveSpan = 'one' | 'two';
export type Vec3 = [number, number, number];

export type RevolveAxisRef =
  | { kind: 'datum'; id: string }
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
    }
  | {
      kind: 'cylinderFace';
      body: string;
      faceName: string;
      origin: Vec3;
      dir: Vec3;
      faceRef?: TopoRef;
    };

export interface ResolvedAxisLine {
  origin: Vec3;
  dir: Vec3;
  start: Vec3;
  end: Vec3;
}

const DATUM_AXIS_DIR: Record<string, Vec3> = {
  dat_axis_x: [1, 0, 0],
  dat_axis_y: [0, 1, 0],
  dat_axis_z: [0, 0, 1],
};

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(v: Vec3, k: number): Vec3 {
  return [v[0] * k, v[1] * k, v[2] * k];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

export function resolveRevolveAxisLine(
  doc: DocumentModel,
  axis: RevolveAxisRef,
  ctx: EvalContext,
): ResolvedAxisLine | null {
  if (axis.kind === 'datum') {
    const datum = doc.datums[axis.id];
    const dir = normalize3(
      datum?.direction ?? DATUM_AXIS_DIR[axis.id] ?? [0, 1, 0],
    );
    const origin: Vec3 = datum?.origin ?? [0, 0, 0];
    return {
      origin,
      dir,
      start: add3(origin, scale3(dir, -50)),
      end: add3(origin, scale3(dir, 50)),
    };
  }
  if (axis.kind === 'sketchLine') {
    const feature = doc.features.find(
      (f) => f.type === 'sketch' && f.id === axis.sketchId,
    );
    if (feature) {
      const params = feature.params as unknown as SketchParams;
      const line = params.lines?.find((l) => l.id === axis.lineId);
      if (line) {
        try {
          const plane = (params.plane ?? 'xy') as PlaneId;
          const seg = lineWorld(plane, line, ctx, params.placement);
          const diff = sub3(seg.end, seg.start);
          if (Math.hypot(diff[0], diff[1], diff[2]) > 1e-9) {
            return {
              origin: seg.start,
              dir: normalize3(diff),
              start: seg.start,
              end: seg.end,
            };
          }
        } catch {
          // Fall back to stored endpoints
        }
      }
    }
    const diff = sub3(axis.end, axis.start);
    if (Math.hypot(diff[0], diff[1], diff[2]) < 1e-9) return null;
    return {
      origin: axis.start,
      dir: normalize3(diff),
      start: axis.start,
      end: axis.end,
    };
  }
  if (axis.kind === 'edge') {
    const diff = sub3(axis.end, axis.start);
    if (Math.hypot(diff[0], diff[1], diff[2]) < 1e-9) return null;
    return {
      origin: axis.start,
      dir: normalize3(diff),
      start: axis.start,
      end: axis.end,
    };
  }
  if (axis.kind === 'cylinderFace') {
    const dir = normalize3(axis.dir);
    return {
      origin: axis.origin,
      dir,
      start: add3(axis.origin, scale3(dir, -50)),
      end: add3(axis.origin, scale3(dir, 50)),
    };
  }
  return null;
}

/**
 * Signed revolve sweep range.
 * For `one`, angleDeg can be signed (-360..360), defaulting to 360.
 * For `two`, side 1 sweeps +a1 and side 2 sweeps -a2, so start = -a2, sweep = a1 + a2 (up to 360).
 */
export function revolveSweepRange(
  span: RevolveSpan,
  angleDeg: number,
  angle2Deg = 0,
): { startAngleDeg: number; sweepAngleDeg: number } {
  if (span === 'two') {
    const a1 = Math.max(0, Math.min(360, Number.isFinite(angleDeg) ? angleDeg : 0));
    const a2 = Math.max(0, Math.min(360 - a1, Number.isFinite(angle2Deg) ? angle2Deg : 0));
    const total = a1 + a2;
    if (total >= 359.99) {
      return { startAngleDeg: 0, sweepAngleDeg: 360 };
    }
    return { startAngleDeg: -a2, sweepAngleDeg: total };
  }
  const raw = Number.isFinite(angleDeg) ? angleDeg : 0;
  const clamped = Math.max(-360, Math.min(360, raw));
  if (Math.abs(clamped) >= 359.99) {
    return { startAngleDeg: 0, sweepAngleDeg: clamped < 0 ? -360 : 360 };
  }
  return { startAngleDeg: 0, sweepAngleDeg: clamped };
}

export function planeParallelToAxis(planeNormal: Vec3, axisDir: Vec3, tol = 1e-3): boolean {
  const n = normalize3(planeNormal);
  const d = normalize3(axisDir);
  return Math.abs(dot3(n, d)) <= tol;
}

export function computeRevolveGizmoFrame(
  profileCenter: Vec3,
  axisOrigin: Vec3,
  axisDir: Vec3,
): { origin: Vec3; u: Vec3; v: Vec3; normal: Vec3 } {
  const normal = normalize3(axisDir);
  const rel = sub3(profileCenter, axisOrigin);
  const proj = dot3(rel, normal);
  const gizmoOrigin = add3(axisOrigin, scale3(normal, proj));
  const radial = sub3(profileCenter, gizmoOrigin);
  const radialLen = Math.hypot(radial[0], radial[1], radial[2]);
  let u: Vec3;
  if (radialLen > 1e-4) {
    u = scale3(radial, 1 / radialLen);
  } else {
    const hint: Vec3 = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const ortho = sub3(hint, scale3(normal, dot3(hint, normal)));
    u = normalize3(ortho);
  }
  const v = normalize3(cross3(normal, u));
  return { origin: gizmoOrigin, u, v, normal };
}

export function rotatePointAroundAxis(
  point: Vec3,
  axisOrigin: Vec3,
  axisDir: Vec3,
  angleRad: number,
): Vec3 {
  const k = normalize3(axisDir);
  const p = sub3(point, axisOrigin);
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const kxp = cross3(k, p);
  const kdp = dot3(k, p);
  const rot: Vec3 = [
    p[0] * cos + kxp[0] * sin + k[0] * kdp * (1 - cos),
    p[1] * cos + kxp[1] * sin + k[1] * kdp * (1 - cos),
    p[2] * cos + kxp[2] * sin + k[2] * kdp * (1 - cos),
  ];
  return add3(axisOrigin, rot);
}

/**
 * Sketch defaults to New Body.
 * Solid face defaults to Cut when the revolve passes into/through existing solids, otherwise Join.
 */
export function inferRevolveOperation(
  hasBody: boolean,
  isSolidFaceProfile: boolean,
  cutsMaterial: boolean,
): RevolveOperation {
  if (!isSolidFaceProfile) return 'new';
  if (!hasBody) return 'new';
  return cutsMaterial ? 'cut' : 'join';
}

export interface RevolveSampleLoop {
  origin: Vec3;
  xAxis: Vec3;
  yAxis: Vec3;
  uv: [number, number][];
  holes: [number, number][][];
}

export function frameAxesForPlane(
  plane: PlaneId,
  placement: SketchPlacement | null | undefined,
): { origin: Vec3; xAxis: Vec3; yAxis: Vec3; normal: Vec3 } {
  if (placement) {
    const normal = normalize3(placement.normal);
    const xAxis = normalize3(placement.x);
    const yAxis = normalize3(cross3(normal, xAxis));
    return { origin: placement.origin, xAxis, yAxis, normal };
  }
  if (plane === 'xz') {
    return { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1], normal: [0, -1, 0] };
  }
  if (plane === 'yz') {
    return { origin: [0, 0, 0], xAxis: [0, 1, 0], yAxis: [0, 0, 1], normal: [1, 0, 0] };
  }
  return { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] };
}

export function planeUvFromWorldOutline(
  outline: Vec3[],
  origin: Vec3,
  normal: Vec3,
): { origin: Vec3; xAxis: Vec3; yAxis: Vec3; uv: [number, number][] } | null {
  if (outline.length < 3) return null;
  const n = normalize3(normal);
  const hint: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const xAxis = normalize3(sub3(hint, scale3(n, dot3(hint, n))));
  const yAxis = normalize3(cross3(n, xAxis));
  const uv: [number, number][] = outline.map((pt) => {
    const rel = sub3(pt, origin);
    return [dot3(rel, xAxis), dot3(rel, yAxis)];
  });
  return { origin, xAxis, yAxis, uv };
}

/**
 * True when revolving `loops` from `startAngleDeg` by `sweepAngleDeg` around `(axisOrigin, axisDir)`
 * enters the interior of any existing solid mesh.
 */
export function revolveHitsSolid(
  faces: SweepFace[],
  axisOrigin: Vec3,
  axisDir: Vec3,
  loops: RevolveSampleLoop[],
  startAngleDeg: number,
  sweepAngleDeg: number,
): boolean {
  if (faces.length === 0 || loops.length === 0 || Math.abs(sweepAngleDeg) < 1e-3) return false;
  const startRad = (startAngleDeg * Math.PI) / 180;
  const sweepRad = (sweepAngleDeg * Math.PI) / 180;
  const steps = Math.max(10, Math.ceil(Math.abs(sweepAngleDeg) / 12));

  for (const loop of loops) {
    for (const uv of regionSamples(loop.uv, loop.holes)) {
      const p0 = add3(
        loop.origin,
        add3(scale3(loop.xAxis, uv[0]), scale3(loop.yAxis, uv[1])),
      );
      let prevPt = rotatePointAroundAxis(p0, axisOrigin, axisDir, startRad + sweepRad * 0.02);
      if (insideSolid(faces, prevPt)) return true;
      for (let s = 1; s <= steps; s += 1) {
        const frac = s / steps;
        const nextFrac = Math.min(0.98, frac);
        const pt = rotatePointAroundAxis(p0, axisOrigin, axisDir, startRad + sweepRad * nextFrac);
        if (insideSolid(faces, pt)) return true;
        if (segmentHitsSolid(faces, prevPt, pt)) return true;
        prevPt = pt;
      }
    }
  }
  return false;
}

function insideSolid(faces: SweepFace[], point: Vec3): boolean {
  const dir: Vec3 = [1, 0.0013, 0.0021];
  let hits = 0;
  for (const face of faces) {
    const pos = face.positions;
    const idx = face.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const t = rayTriangle(point, dir, pos, idx[i], idx[i + 1], idx[i + 2]);
      if (t != null && t > 1e-5) hits += 1;
    }
  }
  return hits % 2 === 1;
}

function segmentHitsSolid(faces: SweepFace[], a: Vec3, b: Vec3): boolean {
  const diff = sub3(b, a);
  const len = Math.hypot(diff[0], diff[1], diff[2]);
  if (len < 1e-5) return false;
  const dir: Vec3 = [diff[0] / len, diff[1] / len, diff[2] / len];
  for (const face of faces) {
    const pos = face.positions;
    const idx = face.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const t = rayTriangle(a, dir, pos, idx[i], idx[i + 1], idx[i + 2]);
      if (t != null && t > 1e-4 && t < len - 1e-4) return true;
    }
  }
  return false;
}

function rayTriangle(
  origin: Vec3,
  dir: Vec3,
  pos: ArrayLike<number>,
  ia: number,
  ib: number,
  ic: number,
): number | null {
  const ax = pos[ia * 3];
  const ay = pos[ia * 3 + 1];
  const az = pos[ia * 3 + 2];
  const bx = pos[ib * 3];
  const by = pos[ib * 3 + 1];
  const bz = pos[ib * 3 + 2];
  const cx = pos[ic * 3];
  const cy = pos[ic * 3 + 1];
  const cz = pos[ic * 3 + 2];
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const px = dir[1] * e2z - dir[2] * e2y;
  const py = dir[2] * e2x - dir[0] * e2z;
  const pz = dir[0] * e2y - dir[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-10) return null;
  const inv = 1 / det;
  const sx = origin[0] - ax;
  const sy = origin[1] - ay;
  const sz = origin[2] - az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return null;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv;
  if (v < 0 || u + v > 1) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 ? t : null;
}
