import { mintId } from '../core/document/edit';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm } from '../core/expressions/parameters';
import {
  lineUv,
  SketchArc,
  SketchCircle,
  SketchLine,
  SketchParams,
  SketchPatternRelation,
  SketchRecord,
  SketchSpline,
} from './model';
import { commitPattern, originalSourceIds } from './patternRelation';
import { computePatternSelectionOrigin } from './patternRect';
import type { SketchMovePreview } from './sketchMove';

export type SketchPathSpacing = 'extent' | 'spacing';
export type SketchPathDirection = 'oneSide' | 'symmetric';
export type SketchPathOrientation = 'identical' | 'keepOrientation' | 'pathDirection';
export type SketchPatternPathPick = 'objects' | 'path';

export interface SketchPathSpec {
  points: [number, number][];
  closed?: boolean;
  sourceKind?: 'sketch' | 'edge';
  sketchId?: string;
  itemIds?: string[];
  bodyId?: string;
  edgeNames?: string[];
}

export interface SketchPatternPathParams {
  path: SketchPathSpec;
  count: number;
  distance: number;
  spacingType: SketchPathSpacing;
  directionType: SketchPathDirection;
  orientation: SketchPathOrientation;
  startPoint?: number;
  flip?: boolean;
}

export interface SketchPathInstanceTransform {
  key: string;
  origin: [number, number];
  target: [number, number];
  spin: number;
  map: (uv: [number, number]) => [number, number];
}

const MAX_COUNT = 100;

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

function norm2(v: [number, number], fallback: [number, number] = [1, 0]): [number, number] {
  const l = Math.hypot(v[0], v[1]);
  if (!Number.isFinite(l) || l < 1e-9) return fallback;
  return [v[0] / l, v[1] / l];
}

function dot2(a: [number, number], b: [number, number]): number {
  return a[0] * b[0] + a[1] * b[1];
}

function rot2(v: [number, number], rad: number): [number, number] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
}

export function pathLength2d(points: [number, number][], closed = false): number {
  if (points.length < 2) return 0;
  const segCount = closed ? points.length : points.length - 1;
  let total = 0;
  for (let i = 0; i < segCount; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

interface PreparedPath2d {
  pts: [number, number][];
  closed: boolean;
  segCount: number;
  cumLen: number[];
  totalLength: number;
  segTan: [number, number][];
  segStartTan: [number, number][];
  segEndTan: [number, number][];
}

function preparePath2d(points: [number, number][], closed: boolean): PreparedPath2d | null {
  if (points.length < 2) return null;
  const pts: [number, number][] = [points[0]!];
  for (let i = 1; i < points.length; i += 1) {
    const prev = pts[pts.length - 1]!;
    const cur = points[i]!;
    if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) > 1e-6) {
      pts.push(cur);
    }
  }
  if (closed && pts.length > 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-5) {
      pts.pop();
    }
  }
  if (pts.length < 2) return null;

  const segCount = closed ? pts.length : pts.length - 1;
  const cumLen: number[] = [0];
  const segTan: [number, number][] = [];
  for (let i = 0; i < segCount; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy);
    cumLen.push(cumLen[i]! + l);
    segTan.push(l > 1e-9 ? [dx / l, dy / l] : segTan[i - 1] ?? [1, 0]);
  }
  const totalLength = cumLen[segCount]!;
  if (totalLength < 1e-6) return null;

  const SMOOTH_COS = 0.85;
  const segStartTan: [number, number][] = new Array(segCount);
  const segEndTan: [number, number][] = new Array(segCount);
  for (let i = 0; i < segCount; i += 1) {
    const ti = segTan[i]!;
    if (i > 0 || closed) {
      const prev = segTan[(i - 1 + segCount) % segCount]!;
      segStartTan[i] =
        dot2(prev, ti) > SMOOTH_COS ? norm2([prev[0] + ti[0], prev[1] + ti[1]], ti) : ti;
    } else if (segCount >= 2 && dot2(ti, segTan[1]!) > SMOOTH_COS) {
      const t1 = segTan[1]!;
      const tJoin = norm2([ti[0] + t1[0], ti[1] + t1[1]], ti);
      const d = dot2(tJoin, ti);
      segStartTan[i] = norm2([2 * d * ti[0] - tJoin[0], 2 * d * ti[1] - tJoin[1]], ti);
    } else {
      segStartTan[i] = ti;
    }

    if (i < segCount - 1 || closed) {
      const next = segTan[(i + 1) % segCount]!;
      segEndTan[i] =
        dot2(ti, next) > SMOOTH_COS ? norm2([ti[0] + next[0], ti[1] + next[1]], ti) : ti;
    } else if (segCount >= 2 && dot2(segTan[i - 1]!, ti) > SMOOTH_COS) {
      const tPrev = segTan[i - 1]!;
      const tJoin = norm2([tPrev[0] + ti[0], tPrev[1] + ti[1]], ti);
      const d = dot2(tJoin, ti);
      segEndTan[i] = norm2([2 * d * ti[0] - tJoin[0], 2 * d * ti[1] - tJoin[1]], ti);
    } else {
      segEndTan[i] = ti;
    }
  }

  return { pts, closed, segCount, cumLen, totalLength, segTan, segStartTan, segEndTan };
}

export function samplePathFrame2d(
  points: [number, number][],
  closed: boolean,
  rawS: number,
): { point: [number, number]; tangent: [number, number]; angleRad: number; totalLength: number } | null {
  const prep = preparePath2d(points, closed);
  if (!prep) return null;
  const f = samplePrepared2d(prep, rawS);
  return { ...f, totalLength: prep.totalLength };
}

function samplePrepared2d(
  prep: PreparedPath2d,
  rawS: number,
): { point: [number, number]; tangent: [number, number]; angleRad: number } {
  const { pts, closed, segCount, cumLen, totalLength, segStartTan, segEndTan, segTan } = prep;
  let s = rawS;
  if (closed) {
    s = ((s % totalLength) + totalLength) % totalLength;
  } else if (s < 0) {
    const t0 = segStartTan[0]!;
    const p0 = pts[0]!;
    return {
      point: [p0[0] + t0[0] * s, p0[1] + t0[1] * s],
      tangent: t0,
      angleRad: Math.atan2(t0[1], t0[0]),
    };
  } else if (s > totalLength) {
    const last = segCount - 1;
    const tEnd = segEndTan[last]!;
    const pEnd = pts[pts.length - 1]!;
    const extra = s - totalLength;
    return {
      point: [pEnd[0] + tEnd[0] * extra, pEnd[1] + tEnd[1] * extra],
      tangent: tEnd,
      angleRad: Math.atan2(tEnd[1], tEnd[0]),
    };
  }

  let lo = 0;
  let hi = segCount - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumLen[mid + 1]! < s) lo = mid + 1;
    else hi = mid;
  }
  const seg = lo;
  const segLen = cumLen[seg + 1]! - cumLen[seg]!;
  const u = segLen > 1e-9 ? Math.max(0, Math.min(1, (s - cumLen[seg]!) / segLen)) : 0;
  const a = pts[seg]!;
  const b = pts[(seg + 1) % pts.length]!;
  const point: [number, number] = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  const tA = segStartTan[seg]!;
  const tB = segEndTan[seg]!;
  const tangent = norm2([tA[0] + (tB[0] - tA[0]) * u, tA[1] + (tB[1] - tA[1]) * u], segTan[seg]!);
  return { point, tangent, angleRad: Math.atan2(tangent[1], tangent[0]) };
}

export function computeSketchPathTransforms2d(
  params: SketchPatternPathParams,
  objectCenter?: [number, number],
): SketchPathInstanceTransform[] {
  const prep = preparePath2d(params.path.points, Boolean(params.path.closed));
  if (!prep) return [];
  const c = Math.max(1, Math.min(MAX_COUNT, Math.round(params.count || 1)));
  if (c <= 1 || !Number.isFinite(params.distance) || Math.abs(params.distance) < 1e-6) {
    return [];
  }

  const totalLen = prep.totalLength;
  const startRatio = Math.max(0, Math.min(1, Number.isFinite(params.startPoint) ? params.startPoint! : 0));
  const s0 = startRatio * totalLen;
  const sign = params.flip ? -1 : 1;

  const fullClosedLoop =
    prep.closed &&
    params.spacingType === 'extent' &&
    params.directionType === 'oneSide' &&
    Math.abs(Math.abs(params.distance) - totalLen) <= Math.max(1e-2, totalLen * 1e-3);

  const step =
    params.spacingType === 'extent'
      ? fullClosedLoop
        ? params.distance / c
        : params.distance / (c - 1)
      : params.distance;

  const offsets: number[] = [];
  if (params.directionType === 'symmetric') {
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

  const f0 = samplePrepared2d(prep, s0);
  const out: SketchPathInstanceTransform[] = [];
  offsets.forEach((ds, idx) => {
    const fi = samplePrepared2d(prep, s0 + ds);
    const dAngle = fi.angleRad - f0.angleRad;
    if (params.orientation === 'pathDirection') {
      const p0 = f0.point;
      const pi = fi.point;
      out.push({
        key: `p${idx + 1}`,
        origin: p0,
        target: pi,
        spin: dAngle,
        map: (uv) => {
          const r = rot2([uv[0] - p0[0], uv[1] - p0[1]], dAngle);
          return [round6(pi[0] + r[0]), round6(pi[1] + r[1])];
        },
      });
    } else if (params.orientation === 'keepOrientation' && objectCenter) {
      const off0: [number, number] = [objectCenter[0] - f0.point[0], objectCenter[1] - f0.point[1]];
      const offI = rot2(off0, dAngle);
      const dx = round6(fi.point[0] + offI[0] - objectCenter[0]);
      const dy = round6(fi.point[1] + offI[1] - objectCenter[1]);
      out.push({
        key: `p${idx + 1}`,
        origin: f0.point,
        target: fi.point,
        spin: 0,
        map: (uv) => [round6(uv[0] + dx), round6(uv[1] + dy)],
      });
    } else {
      const dx = round6(fi.point[0] - f0.point[0]);
      const dy = round6(fi.point[1] - f0.point[1]);
      out.push({
        key: `p${idx + 1}`,
        origin: f0.point,
        target: fi.point,
        spin: 0,
        map: (uv) => [round6(uv[0] + dx), round6(uv[1] + dy)],
      });
    }
  });
  return out;
}

function solvedPt(
  sketch: SketchRecord,
  ptId: string | undefined,
  fallback: [number, number],
): [number, number] {
  if (ptId) {
    const s = sketch.solved[ptId];
    if (s && s.length >= 2) return [s[0]!, s[1]!];
    const ent = sketch.entities[ptId];
    if (ent?.kind === 'point') return [ent.x, ent.y];
  }
  return fallback;
}

function liveLineEndpoints(
  sketch: SketchRecord,
  line: SketchLine,
  ctx: EvalContext,
): [[number, number], [number, number]] {
  const fallback = lineUv(line, ctx);
  const p1 = solvedPt(sketch, line.p1 ?? `${line.id}_p1`, fallback.start);
  const p2 = solvedPt(sketch, line.p2 ?? `${line.id}_p2`, fallback.end);
  return [p1, p2];
}

function liveCircle(
  sketch: SketchRecord,
  circle: SketchCircle,
  ctx: EvalContext,
): { center: [number, number]; radius: number } {
  const center = solvedPt(sketch, circle.centerId ?? `${circle.id}_c`, circle.center);
  const solvedR = sketch.solved[circle.id]?.[2];
  let radius = typeof solvedR === 'number' && Number.isFinite(solvedR) ? solvedR : NaN;
  if (!Number.isFinite(radius)) {
    try {
      radius = lengthMm(circle.radius, ctx);
    } catch {
      radius = Number(circle.radius) || 1;
    }
  }
  return { center, radius };
}

function liveArc(
  sketch: SketchRecord,
  arc: SketchArc,
): { start: [number, number]; end: [number, number]; mid: [number, number] } {
  const start = solvedPt(sketch, arc.p1 ?? `${arc.id}_p1`, arc.start);
  const end = solvedPt(sketch, arc.p2 ?? `${arc.id}_p2`, arc.end);
  return { start, end, mid: arc.mid };
}

function liveSplinePoints(sketch: SketchRecord, spline: SketchSpline): [number, number][] {
  const ent = sketch.entities[spline.id];
  const ptIds =
    ent?.kind === 'spline'
      ? ent.ptIds
      : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
  return spline.points.map((pt, i) => solvedPt(sketch, ptIds[i], pt));
}

export function previewSketchPatternPath(
  sketch: SketchRecord,
  entityIds: string[],
  params: SketchPatternPathParams,
  ctx: EvalContext,
): SketchMovePreview {
  const selected = new Set(entityIds);
  const objectCenter = computePatternSelectionOrigin(sketch, entityIds, ctx) ?? undefined;
  const transforms = computeSketchPathTransforms2d(params, objectCenter);
  const lines: SketchMovePreview['lines'] = [];
  const circles: SketchMovePreview['circles'] = [];
  const arcs: SketchMovePreview['arcs'] = [];
  const splines: SketchMovePreview['splines'] = [];
  if (selected.size === 0 || transforms.length === 0) return { lines, circles, arcs, splines };

  for (const tr of transforms) {
    for (const line of sketch.lines) {
      if (!selected.has(line.id)) continue;
      const [p1, p2] = liveLineEndpoints(sketch, line, ctx);
      lines.push({
        start: tr.map(p1),
        end: tr.map(p2),
        ...(line.construction ? { construction: true } : {}),
      });
    }
    for (const circle of sketch.circles) {
      if (!selected.has(circle.id)) continue;
      const { center, radius } = liveCircle(sketch, circle, ctx);
      circles.push({
        center: tr.map(center),
        radius,
        ...(circle.construction ? { construction: true } : {}),
      });
    }
    for (const arc of sketch.arcs) {
      if (!selected.has(arc.id)) continue;
      const { start, end, mid } = liveArc(sketch, arc);
      arcs.push({
        start: tr.map(start),
        end: tr.map(end),
        mid: tr.map(mid),
        ...(arc.construction ? { construction: true } : {}),
      });
    }
    for (const spline of sketch.splines) {
      if (!selected.has(spline.id)) continue;
      const pts = liveSplinePoints(sketch, spline).map(tr.map);
      if (pts.length >= 2) {
        splines.push({
          points: pts,
          ...(spline.closed ? { closed: true } : {}),
          ...(spline.construction ? { construction: true } : {}),
        });
      }
    }
  }
  return { lines, circles, arcs, splines };
}

export function applySketchPatternPath(
  sketch: SketchRecord,
  entityIds: string[],
  params: SketchPatternPathParams,
  ctx: EvalContext,
  existingRelationId?: string,
): { params: SketchParams; createdIds: string[]; relationId: string } {
  const sourceIds = originalSourceIds(sketch, entityIds);
  const relationId = existingRelationId ?? mintId('pat_');
  const relation: SketchPatternRelation = {
    id: relationId,
    kind: 'path',
    sourceIds,
    count: Math.max(1, Math.min(MAX_COUNT, Math.round(params.count || 1))),
    pathPoints: params.path.points,
    ...(params.path.closed ? { pathClosed: true } : {}),
    pathDistance: Number.isFinite(params.distance) ? params.distance : 0,
    pathSpacing: params.spacingType,
    pathDirection: params.directionType,
    pathOrientation: params.orientation,
    pathStartPoint: Number.isFinite(params.startPoint) ? Math.max(0, Math.min(1, params.startPoint!)) : 0,
    ...(params.flip ? { flip: true } : {}),
  };
  const committed = commitPattern(sketch, relation, ctx);
  return {
    params: committed.params,
    createdIds: committed.createdIds,
    relationId,
  };
}
