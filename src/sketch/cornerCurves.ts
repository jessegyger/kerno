import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm } from '../core/expressions/parameters';
import { fitArc } from './arc';
import type { SketchRecord } from './model';
import { lineUv } from './model';
import { catmullRom1d, sampleSplinePoints } from './spline';

export type Uv = [number, number];

const TAU = Math.PI * 2;
export const CORNER_END_TOL_MM = 0.15;
export const CORNER_NODE_TOL_MM = 0.12;
export const CORNER_MIN_SETBACK_MM = 0.02;
export const CORNER_MIN_REMAINING_MM = 0.05;

export function dist2(a: Uv, b: Uv): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

export function cross2(a: Uv, b: Uv): number {
  return a[0] * b[1] - a[1] * b[0];
}

export function dot2(a: Uv, b: Uv): number {
  return a[0] * b[0] + a[1] * b[1];
}

export function norm2(v: Uv): Uv | null {
  const len = Math.hypot(v[0], v[1]);
  if (len <= 1e-9) return null;
  return [v[0] / len, v[1] / len];
}

export function addScaled(p: Uv, u: Uv, s: number): Uv {
  return [p[0] + u[0] * s, p[1] + u[1] * s];
}

export function normAngle(a: number): number {
  let out = a % TAU;
  if (out < 0) out += TAU;
  return out;
}

export type ResolvedSketchCurve =
  | {
      kind: 'line';
      id: string;
      a: Uv;
      b: Uv;
      p1Id: string;
      p2Id: string;
      length: number;
      construction: boolean;
    }
  | {
      kind: 'arc';
      id: string;
      center: Uv;
      radius: number;
      startAng: number;
      endAng: number;
      a: Uv;
      b: Uv;
      p1Id: string;
      p2Id: string;
      centerId: string;
      length: number;
      construction: boolean;
    }
  | {
      kind: 'circle';
      id: string;
      center: Uv;
      radius: number;
      centerId: string;
      length: number;
      construction: boolean;
    }
  | {
      kind: 'spline';
      id: string;
      points: Uv[];
      ptIds: string[];
      closed: boolean;
      poly: Uv[];
      cumLen: number[];
      length: number;
      construction: boolean;
    };

export function resolveSketchCurves(
  sketch: SketchRecord,
  ctx: EvalContext,
  includeConstruction = false,
): ResolvedSketchCurve[] {
  const out: ResolvedSketchCurve[] = [];

  for (const line of sketch.lines) {
    const ent = sketch.entities[line.id];
    const construction = line.construction === true || ent?.construction === true;
    if (!includeConstruction && construction) continue;
    const p1Id = ent?.kind === 'line' ? ent.p1 : line.p1 ?? `${line.id}_p1`;
    const p2Id = ent?.kind === 'line' ? ent.p2 : line.p2 ?? `${line.id}_p2`;
    let a: Uv | null = null;
    let b: Uv | null = null;
    const s1 = sketch.solved[p1Id];
    const s2 = sketch.solved[p2Id];
    if (s1 && s1.length >= 2 && s2 && s2.length >= 2 && Number.isFinite(s1[0]) && Number.isFinite(s2[0])) {
      a = [s1[0], s1[1]];
      b = [s2[0], s2[1]];
    } else {
      try {
        const uv = lineUv(line, ctx);
        a = uv.start;
        b = uv.end;
      } catch {
        continue;
      }
    }
    const len = a && b ? dist2(a, b) : 0;
    if (!a || !b || len <= 1e-5) continue;
    out.push({ kind: 'line', id: line.id, a, b, p1Id, p2Id, length: len, construction });
  }

  for (const arc of sketch.arcs) {
    const ent = sketch.entities[arc.id];
    const construction = arc.construction === true || ent?.construction === true;
    if (!includeConstruction && construction) continue;
    const p1Id = ent?.kind === 'arc' ? ent.p1 : arc.p1 ?? `${arc.id}_p1`;
    const p2Id = ent?.kind === 'arc' ? ent.p2 : arc.p2 ?? `${arc.id}_p2`;
    const centerId = ent?.kind === 'arc' ? ent.center : arc.centerId ?? `${arc.id}_c`;

    let center: Uv;
    let radius: number;
    let startAng: number;
    let endAng: number;
    const solvedArc = sketch.solved[arc.id];
    if (
      solvedArc &&
      solvedArc.length >= 5 &&
      solvedArc[2] > 1e-5 &&
      Number.isFinite(solvedArc[0]) &&
      Number.isFinite(solvedArc[1]) &&
      Number.isFinite(solvedArc[3]) &&
      Number.isFinite(solvedArc[4])
    ) {
      center = [solvedArc[0], solvedArc[1]];
      radius = solvedArc[2];
      startAng = solvedArc[3];
      endAng = solvedArc[4];
    } else {
      const fitted = fitArc(arc.start, arc.end, arc.mid);
      if (!fitted || fitted.radius <= 1e-5) continue;
      center = fitted.center;
      radius = fitted.radius;
      startAng = fitted.startAng;
      endAng = fitted.endAng;
    }
    const sweep = Math.abs(endAng - startAng);
    if (sweep <= 1e-4) continue;
    const a: Uv = [center[0] + radius * Math.cos(startAng), center[1] + radius * Math.sin(startAng)];
    const b: Uv = [center[0] + radius * Math.cos(endAng), center[1] + radius * Math.sin(endAng)];
    out.push({
      kind: 'arc',
      id: arc.id,
      center,
      radius,
      startAng,
      endAng,
      a,
      b,
      p1Id,
      p2Id,
      centerId,
      length: radius * sweep,
      construction,
    });
  }

  for (const circle of sketch.circles) {
    const ent = sketch.entities[circle.id];
    const construction = circle.construction === true || ent?.construction === true;
    if (!includeConstruction && construction) continue;
    const centerId = ent?.kind === 'circle' ? ent.center : circle.centerId ?? `${circle.id}_c`;
    const sc = sketch.solved[centerId];
    const scSelf = sketch.solved[circle.id];
    let center: Uv = circle.center;
    if (sc && sc.length >= 2 && Number.isFinite(sc[0]) && Number.isFinite(sc[1])) {
      center = [sc[0], sc[1]];
    }
    let radius = 0;
    try {
      radius = lengthMm(circle.radius, ctx);
    } catch {
      radius = scSelf && scSelf.length >= 3 ? scSelf[2] : 0;
    }
    if (!Number.isFinite(radius) || radius <= 1e-5) continue;
    out.push({
      kind: 'circle',
      id: circle.id,
      center,
      radius,
      centerId,
      length: TAU * radius,
      construction,
    });
  }

  for (const spline of sketch.splines) {
    const ent = sketch.entities[spline.id];
    const construction = spline.construction === true || ent?.construction === true;
    if (!includeConstruction && construction) continue;
    const entPtIds = ent?.kind === 'spline' ? ent.ptIds : undefined;
    const ptIds: string[] = [];
    const points: Uv[] = [];
    for (let i = 0; i < spline.points.length; i += 1) {
      const pid = spline.ptIds?.[i] ?? entPtIds?.[i] ?? `${spline.id}_pt_${i}`;
      ptIds.push(pid);
      const sp = sketch.solved[pid];
      if (sp && sp.length >= 2 && Number.isFinite(sp[0]) && Number.isFinite(sp[1])) {
        points.push([sp[0], sp[1]]);
      } else {
        points.push([spline.points[i][0], spline.points[i][1]]);
      }
    }
    if (points.length < 2) continue;
    const closed = Boolean(spline.closed && points.length >= 3);
    const poly =
      points.length === 2 && !closed
        ? (() => {
            const pts: Uv[] = [];
            const steps = 24;
            for (let i = 0; i <= steps; i += 1) {
              const t = i / steps;
              pts.push([
                points[0][0] + (points[1][0] - points[0][0]) * t,
                points[0][1] + (points[1][1] - points[0][1]) * t,
              ]);
            }
            return pts;
          })()
        : sampleSplinePoints(points, closed, 32);
    if (poly.length < 2) continue;
    const cumLen: number[] = [0];
    for (let i = 1; i < poly.length; i += 1) {
      cumLen.push(cumLen[i - 1] + dist2(poly[i - 1], poly[i]));
    }
    const totalLen = cumLen[cumLen.length - 1];
    if (totalLen <= 1e-5) continue;
    out.push({
      kind: 'spline',
      id: spline.id,
      points,
      ptIds,
      closed,
      poly,
      cumLen,
      length: totalLen,
      construction,
    });
  }

  return out;
}

export function curveStartPoint(c: ResolvedSketchCurve): Uv | null {
  if (c.kind === 'line' || c.kind === 'arc') return c.a;
  if (c.kind === 'spline' && !c.closed) return c.poly[0];
  return null;
}

export function curveEndPoint(c: ResolvedSketchCurve): Uv | null {
  if (c.kind === 'line' || c.kind === 'arc') return c.b;
  if (c.kind === 'spline' && !c.closed) return c.poly[c.poly.length - 1];
  return null;
}

export function curveStartPtId(c: ResolvedSketchCurve): string | null {
  if (c.kind === 'line' || c.kind === 'arc') return c.p1Id;
  if (c.kind === 'spline' && !c.closed) return c.ptIds[0] ?? null;
  return null;
}

export function curveEndPtId(c: ResolvedSketchCurve): string | null {
  if (c.kind === 'line' || c.kind === 'arc') return c.p2Id;
  if (c.kind === 'spline' && !c.closed) return c.ptIds[c.ptIds.length - 1] ?? null;
  return null;
}

export function evalSplinePolyAtS(
  poly: Uv[],
  cumLen: number[],
  s: number,
  closed: boolean,
): { pt: Uv; tangent: Uv } {
  const total = cumLen[cumLen.length - 1];
  const clamped = closed ? ((s % total) + total) % total : Math.max(0, Math.min(total, s));
  let lo = 0;
  let hi = cumLen.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumLen[mid] <= clamped) lo = mid;
    else hi = mid - 1;
  }
  const s0 = cumLen[lo];
  const s1 = cumLen[lo + 1];
  const span = Math.max(1e-9, s1 - s0);
  const f = Math.max(0, Math.min(1, (clamped - s0) / span));
  const p0 = poly[lo];
  const p1 = poly[lo + 1];
  const pt: Uv = [p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f];
  const segDir = norm2([p1[0] - p0[0], p1[1] - p0[1]]) ?? [1, 0];
  // Smooth tangent across nearby segments to minimize polyline kinks
  const prevIdx = lo > 0 ? lo - 1 : closed ? poly.length - 2 : 0;
  const nextIdx = lo + 2 < poly.length ? lo + 1 : closed ? 0 : lo;
  const tPrev = norm2([poly[prevIdx + 1][0] - poly[prevIdx][0], poly[prevIdx + 1][1] - poly[prevIdx][1]]) ?? segDir;
  const tNext = norm2([poly[nextIdx + 1][0] - poly[nextIdx][0], poly[nextIdx + 1][1] - poly[nextIdx][1]]) ?? segDir;
  let tangent: Uv;
  if (f < 0.5) {
    const w = 0.5 + f;
    tangent = norm2([tPrev[0] * (1 - w) + segDir[0] * w, tPrev[1] * (1 - w) + segDir[1] * w]) ?? segDir;
  } else {
    const w = f - 0.5;
    tangent = norm2([segDir[0] * (1 - w) + tNext[0] * w, segDir[1] * (1 - w) + tNext[1] * w]) ?? segDir;
  }
  return { pt, tangent };
}

export function evalCurveAtS(c: ResolvedSketchCurve, s: number): { pt: Uv; tangent: Uv } {
  if (c.kind === 'line') {
    const u = norm2([c.b[0] - c.a[0], c.b[1] - c.a[1]]) ?? [1, 0];
    return { pt: addScaled(c.a, u, s), tangent: u };
  }
  if (c.kind === 'arc') {
    const ccwSign = c.endAng >= c.startAng ? 1 : -1;
    const ang = c.startAng + ccwSign * (s / c.radius);
    return {
      pt: [c.center[0] + c.radius * Math.cos(ang), c.center[1] + c.radius * Math.sin(ang)],
      tangent: [-ccwSign * Math.sin(ang), ccwSign * Math.cos(ang)],
    };
  }
  if (c.kind === 'circle') {
    const ang = s / c.radius;
    return {
      pt: [c.center[0] + c.radius * Math.cos(ang), c.center[1] + c.radius * Math.sin(ang)],
      tangent: [-Math.sin(ang), Math.cos(ang)],
    };
  }
  return evalSplinePolyAtS(c.poly, c.cumLen, s, c.closed);
}

export function closestSOnCurve(c: ResolvedSketchCurve, p: Uv): { s: number; pt: Uv; dist: number } {
  if (c.kind === 'line') {
    const dx = c.b[0] - c.a[0];
    const dy = c.b[1] - c.a[1];
    const l2 = dx * dx + dy * dy;
    if (l2 <= 1e-12) return { s: 0, pt: c.a, dist: dist2(p, c.a) };
    const t = Math.max(0, Math.min(1, ((p[0] - c.a[0]) * dx + (p[1] - c.a[1]) * dy) / l2));
    const pt: Uv = [c.a[0] + dx * t, c.a[1] + dy * t];
    return { s: t * c.length, pt, dist: dist2(p, pt) };
  }
  if (c.kind === 'circle') {
    const ang = normAngle(Math.atan2(p[1] - c.center[1], p[0] - c.center[0]));
    const pt: Uv = [c.center[0] + c.radius * Math.cos(ang), c.center[1] + c.radius * Math.sin(ang)];
    return { s: ang * c.radius, pt, dist: dist2(p, pt) };
  }
  if (c.kind === 'arc') {
    const ang = Math.atan2(p[1] - c.center[1], p[0] - c.center[0]);
    const sweep = c.endAng - c.startAng;
    const absSweep = Math.abs(sweep);
    const isCcw = sweep >= 0;
    let delta = isCcw ? ang - c.startAng : c.startAng - ang;
    while (delta < 0) delta += TAU;
    while (delta >= TAU) delta -= TAU;
    let t = 0;
    if (delta <= absSweep) {
      t = delta / absSweep;
    } else {
      const distStart = TAU - delta;
      const distEnd = delta - absSweep;
      t = distEnd <= distStart ? 1 : 0;
    }
    const clampedAng = c.startAng + sweep * t;
    const pt: Uv = [c.center[0] + c.radius * Math.cos(clampedAng), c.center[1] + c.radius * Math.sin(clampedAng)];
    return { s: t * c.length, pt, dist: dist2(p, pt) };
  }
  let bestDist = Infinity;
  let bestS = 0;
  let bestPt: Uv = c.poly[0];
  for (let i = 0; i < c.poly.length - 1; i += 1) {
    const a = c.poly[i];
    const b = c.poly[i + 1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 <= 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
    const proj: Uv = [a[0] + dx * t, a[1] + dy * t];
    const d = dist2(p, proj);
    if (d < bestDist) {
      bestDist = d;
      bestPt = proj;
      bestS = c.cumLen[i] + (c.cumLen[i + 1] - c.cumLen[i]) * t;
    }
  }
  return { s: bestS, pt: bestPt, dist: bestDist };
}

function angleInArcRange(
  ang: number,
  startAng: number,
  endAng: number,
  angTol: number,
): { ok: boolean; t: number } {
  const sweep = endAng - startAng;
  const absSweep = Math.abs(sweep);
  if (absSweep < 1e-6) return { ok: false, t: 0 };
  const isCcw = sweep >= 0;
  let delta = isCcw ? ang - startAng : startAng - ang;
  while (delta < 0) delta += TAU;
  while (delta >= TAU) delta -= TAU;
  if (delta <= absSweep + angTol) {
    return { ok: true, t: Math.max(0, Math.min(1, delta / absSweep)) };
  }
  if (TAU - delta <= angTol) {
    return { ok: true, t: 0 };
  }
  return { ok: false, t: 0 };
}

function intersectSegSeg(
  a1: Uv,
  b1: Uv,
  a2: Uv,
  b2: Uv,
  tol1: number,
  tol2: number,
): { pt: Uv; s1: number; s2: number } | null {
  const len1 = dist2(a1, b1);
  const len2 = dist2(a2, b2);
  const d1 = norm2([b1[0] - a1[0], b1[1] - a1[1]]);
  const d2 = norm2([b2[0] - a2[0], b2[1] - a2[1]]);
  if (!d1 || !d2) return null;
  const denom = cross2(d1, d2);
  if (Math.abs(denom) <= 1e-5) return null;
  const diff: Uv = [a2[0] - a1[0], a2[1] - a1[1]];
  const s1 = cross2(diff, d2) / denom;
  const s2 = cross2(diff, d1) / denom;
  if (s1 < -tol1 || s1 > len1 + tol1 || s2 < -tol2 || s2 > len2 + tol2) return null;
  return {
    pt: addScaled(a1, d1, s1),
    s1: Math.max(0, Math.min(len1, s1)),
    s2: Math.max(0, Math.min(len2, s2)),
  };
}

function intersectLineWithCircle(
  a: Uv,
  b: Uv,
  center: Uv,
  radius: number,
  segTol: number,
): Array<{ pt: Uv; sLine: number; ang: number }> {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len <= 1e-9) return [];
  const ux = dx / len;
  const uy = dy / len;
  const fx = a[0] - center[0];
  const fy = a[1] - center[1];
  const B = fx * ux + fy * uy;
  const C = fx * fx + fy * fy - radius * radius;
  let disc = B * B - C;
  if (disc < -1e-4) return [];
  if (disc < 0) disc = 0;
  const sq = Math.sqrt(disc);
  const roots = sq < 1e-7 ? [-B] : [-B - sq, -B + sq];
  const out: Array<{ pt: Uv; sLine: number; ang: number }> = [];
  for (const s of roots) {
    if (s < -segTol || s > len + segTol) continue;
    const pt: Uv = [a[0] + ux * s, a[1] + uy * s];
    const ang = Math.atan2(pt[1] - center[1], pt[0] - center[0]);
    out.push({ pt, sLine: Math.max(0, Math.min(len, s)), ang });
  }
  return out;
}

function intersectCircleWithCircle(
  c1: Uv,
  r1: number,
  c2: Uv,
  r2: number,
): Array<{ pt: Uv; ang1: number; ang2: number }> {
  const dx = c2[0] - c1[0];
  const dy = c2[1] - c1[1];
  const d = Math.hypot(dx, dy);
  if (d <= 1e-7) return [];
  if (d > r1 + r2 + 1e-4 || d < Math.abs(r1 - r2) - 1e-4) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  let h2 = r1 * r1 - a * a;
  if (h2 < -1e-4) return [];
  if (h2 < 0) h2 = 0;
  const h = Math.sqrt(h2);
  const ux = dx / d;
  const uy = dy / d;
  const px = c1[0] + a * ux;
  const py = c1[1] + a * uy;
  const pts: Uv[] =
    h < 1e-6
      ? [[px, py]]
      : [
          [px - h * uy, py + h * ux],
          [px + h * uy, py - h * ux],
        ];
  return pts.map((pt) => ({
    pt,
    ang1: Math.atan2(pt[1] - c1[1], pt[0] - c1[0]),
    ang2: Math.atan2(pt[1] - c2[1], pt[0] - c2[0]),
  }));
}

export interface CornerCandidate {
  vertex: Uv;
  s1: number;
  s2: number;
  viaEndpoint: boolean;
}

function arePointsCoincidentLinked(sketch: SketchRecord, ptA: string, ptB: string): boolean {
  if (ptA === ptB) return true;
  for (const con of Object.values(sketch.constraints)) {
    if (con.kind !== 'coincident') continue;
    if (con.refs.includes(ptA) && con.refs.includes(ptB)) return true;
  }
  return false;
}

export function findCurveCornerCandidates(
  sketch: SketchRecord,
  c1: ResolvedSketchCurve,
  c2: ResolvedSketchCurve,
): CornerCandidate[] {
  const raw: CornerCandidate[] = [];

  // 1. Open curve endpoint meets open curve endpoint
  const ends1: Array<{ pt: Uv; ptId: string | null; s: number }> = [];
  const ends2: Array<{ pt: Uv; ptId: string | null; s: number }> = [];
  const s1Start = curveStartPoint(c1);
  const s1End = curveEndPoint(c1);
  if (s1Start) ends1.push({ pt: s1Start, ptId: curveStartPtId(c1), s: 0 });
  if (s1End) ends1.push({ pt: s1End, ptId: curveEndPtId(c1), s: c1.length });
  const s2Start = curveStartPoint(c2);
  const s2End = curveEndPoint(c2);
  if (s2Start) ends2.push({ pt: s2Start, ptId: curveStartPtId(c2), s: 0 });
  if (s2End) ends2.push({ pt: s2End, ptId: curveEndPtId(c2), s: c2.length });

  for (const e1 of ends1) {
    for (const e2 of ends2) {
      const d = dist2(e1.pt, e2.pt);
      const linked = e1.ptId && e2.ptId && arePointsCoincidentLinked(sketch, e1.ptId, e2.ptId);
      if (d <= CORNER_END_TOL_MM || (linked && d <= 0.5)) {
        raw.push({
          vertex: [(e1.pt[0] + e2.pt[0]) * 0.5, (e1.pt[1] + e2.pt[1]) * 0.5],
          s1: e1.s,
          s2: e2.s,
          viaEndpoint: true,
        });
      }
    }
  }

  // 2. Analytic / polyline curve-curve intersections
  const pushHit = (vertex: Uv, s1: number, s2: number) => {
    for (const ex of raw) {
      if (dist2(ex.vertex, vertex) <= 0.08) return;
    }
    raw.push({ vertex, s1, s2, viaEndpoint: false });
  };

  if (c1.kind === 'line' && c2.kind === 'line') {
    const hit = intersectSegSeg(c1.a, c1.b, c2.a, c2.b, CORNER_END_TOL_MM, CORNER_END_TOL_MM);
    if (hit) pushHit(hit.pt, hit.s1, hit.s2);
  } else if (c1.kind === 'line' && (c2.kind === 'arc' || c2.kind === 'circle')) {
    const hits = intersectLineWithCircle(c1.a, c1.b, c2.center, c2.radius, CORNER_END_TOL_MM);
    for (const h of hits) {
      if (c2.kind === 'circle') {
        pushHit(h.pt, h.sLine, normAngle(h.ang) * c2.radius);
      } else {
        const angTol = CORNER_END_TOL_MM / Math.max(1e-3, c2.radius);
        const inRange = angleInArcRange(h.ang, c2.startAng, c2.endAng, angTol);
        if (inRange.ok) pushHit(h.pt, h.sLine, inRange.t * c2.length);
      }
    }
  } else if ((c1.kind === 'arc' || c1.kind === 'circle') && c2.kind === 'line') {
    const hits = intersectLineWithCircle(c2.a, c2.b, c1.center, c1.radius, CORNER_END_TOL_MM);
    for (const h of hits) {
      if (c1.kind === 'circle') {
        pushHit(h.pt, normAngle(h.ang) * c1.radius, h.sLine);
      } else {
        const angTol = CORNER_END_TOL_MM / Math.max(1e-3, c1.radius);
        const inRange = angleInArcRange(h.ang, c1.startAng, c1.endAng, angTol);
        if (inRange.ok) pushHit(h.pt, inRange.t * c1.length, h.sLine);
      }
    }
  } else if ((c1.kind === 'arc' || c1.kind === 'circle') && (c2.kind === 'arc' || c2.kind === 'circle')) {
    const hits = intersectCircleWithCircle(c1.center, c1.radius, c2.center, c2.radius);
    for (const h of hits) {
      let s1: number | null = null;
      let s2: number | null = null;
      if (c1.kind === 'circle') s1 = normAngle(h.ang1) * c1.radius;
      else {
        const in1 = angleInArcRange(h.ang1, c1.startAng, c1.endAng, CORNER_END_TOL_MM / Math.max(1e-3, c1.radius));
        if (in1.ok) s1 = in1.t * c1.length;
      }
      if (c2.kind === 'circle') s2 = normAngle(h.ang2) * c2.radius;
      else {
        const in2 = angleInArcRange(h.ang2, c2.startAng, c2.endAng, CORNER_END_TOL_MM / Math.max(1e-3, c2.radius));
        if (in2.ok) s2 = in2.t * c2.length;
      }
      if (s1 !== null && s2 !== null) pushHit(h.pt, s1, s2);
    }
  } else {
    // At least one spline: sample polyline intersections
    const segsOf = (c: ResolvedSketchCurve): Array<{ a: Uv; b: Uv; sA: number; sB: number }> => {
      if (c.kind === 'line') return [{ a: c.a, b: c.b, sA: 0, sB: c.length }];
      if (c.kind === 'spline') {
        const arr: Array<{ a: Uv; b: Uv; sA: number; sB: number }> = [];
        for (let i = 0; i < c.poly.length - 1; i += 1) {
          arr.push({ a: c.poly[i], b: c.poly[i + 1], sA: c.cumLen[i], sB: c.cumLen[i + 1] });
        }
        return arr;
      }
      return [];
    };

    if (c1.kind === 'spline' && (c2.kind === 'arc' || c2.kind === 'circle')) {
      for (let i = 0; i < c1.poly.length - 1; i += 1) {
        const a = c1.poly[i];
        const b = c1.poly[i + 1];
        const tol = i === 0 || i === c1.poly.length - 2 ? CORNER_END_TOL_MM : 1e-4;
        const hits = intersectLineWithCircle(a, b, c2.center, c2.radius, tol);
        for (const h of hits) {
          const segLen = Math.max(1e-9, c1.cumLen[i + 1] - c1.cumLen[i]);
          const frac = dist2(a, b) > 1e-9 ? h.sLine / dist2(a, b) : 0;
          const s1 = c1.cumLen[i] + segLen * frac;
          if (c2.kind === 'circle') {
            pushHit(h.pt, s1, normAngle(h.ang) * c2.radius);
          } else {
            const in2 = angleInArcRange(h.ang, c2.startAng, c2.endAng, CORNER_END_TOL_MM / Math.max(1e-3, c2.radius));
            if (in2.ok) pushHit(h.pt, s1, in2.t * c2.length);
          }
        }
      }
    } else if ((c1.kind === 'arc' || c1.kind === 'circle') && c2.kind === 'spline') {
      for (let i = 0; i < c2.poly.length - 1; i += 1) {
        const a = c2.poly[i];
        const b = c2.poly[i + 1];
        const tol = i === 0 || i === c2.poly.length - 2 ? CORNER_END_TOL_MM : 1e-4;
        const hits = intersectLineWithCircle(a, b, c1.center, c1.radius, tol);
        for (const h of hits) {
          const segLen = Math.max(1e-9, c2.cumLen[i + 1] - c2.cumLen[i]);
          const frac = dist2(a, b) > 1e-9 ? h.sLine / dist2(a, b) : 0;
          const s2 = c2.cumLen[i] + segLen * frac;
          if (c1.kind === 'circle') {
            pushHit(h.pt, normAngle(h.ang) * c1.radius, s2);
          } else {
            const in1 = angleInArcRange(h.ang, c1.startAng, c1.endAng, CORNER_END_TOL_MM / Math.max(1e-3, c1.radius));
            if (in1.ok) pushHit(h.pt, in1.t * c1.length, s2);
          }
        }
      }
    } else {
      const segs1 = segsOf(c1);
      const segs2 = segsOf(c2);
      for (let i = 0; i < segs1.length; i += 1) {
        const sA1 = segs1[i];
        const tol1 = i === 0 || i === segs1.length - 1 ? CORNER_END_TOL_MM : 1e-4;
        for (let j = 0; j < segs2.length; j += 1) {
          const sA2 = segs2[j];
          const tol2 = j === 0 || j === segs2.length - 1 ? CORNER_END_TOL_MM : 1e-4;
          const hit = intersectSegSeg(sA1.a, sA1.b, sA2.a, sA2.b, tol1, tol2);
          if (hit) {
            const l1 = Math.max(1e-9, dist2(sA1.a, sA1.b));
            const l2 = Math.max(1e-9, dist2(sA2.a, sA2.b));
            const s1 = sA1.sA + (sA1.sB - sA1.sA) * (hit.s1 / l1);
            const s2 = sA2.sA + (sA2.sB - sA2.sA) * (hit.s2 / l2);
            pushHit(hit.pt, s1, s2);
          }
        }
      }
    }
  }

  // 3. T-junction fallback: open endpoint touching interior of the other curve within tolerance
  for (const e1 of ends1) {
    const close = closestSOnCurve(c2, e1.pt);
    if (close.dist <= CORNER_END_TOL_MM) {
      pushHit(close.pt, e1.s, close.s);
    }
  }
  for (const e2 of ends2) {
    const close = closestSOnCurve(c1, e2.pt);
    if (close.dist <= CORNER_END_TOL_MM) {
      pushHit(close.pt, close.s, e2.s);
    }
  }

  return raw;
}

export interface CurveLeg {
  curve: ResolvedSketchCurve;
  vertex: Uv;
  sAtVertex: number;
  keepDir: 1 | -1;
  trimEnd: 'p1' | 'p2' | 'closed';
  trimPtId: string;
  avail: number;
  t0: Uv;
  n0: Uv;
  /** For arc/circle: angle at vertex (radians). */
  ang0?: number;
  /** For arc/circle: +1 if increasing s goes CCW, -1 if CW. */
  angStepSign?: 1 | -1;
  /** For arc/circle: +1 if corner interior normal points away from circle center, -1 if toward center. */
  centerSideSign?: 1 | -1;
  /** For spline: pre-sampled points starting at vertex along keepDir up to avail. */
  splineSamples?: { pts: Uv[]; cumS: number[]; normals: Uv[] };
}

function chooseKeepSide(
  curve: ResolvedSketchCurve,
  sAtVertex: number,
  clickUv: Uv | undefined,
): { keepDir: 1 | -1; trimEnd: 'p1' | 'p2' | 'closed'; trimPtId: string; avail: number } {
  const L = curve.length;
  if (curve.kind === 'circle' || (curve.kind === 'spline' && curve.closed)) {
    let keepDir: 1 | -1 = 1;
    if (clickUv) {
      const clickS = closestSOnCurve(curve, clickUv).s;
      const dPlus = ((clickS - sAtVertex) % L + L) % L;
      const dMinus = L - dPlus;
      keepDir = dPlus <= dMinus ? 1 : -1;
    }
    return {
      keepDir,
      trimEnd: 'closed',
      trimPtId: curve.kind === 'circle' ? curve.centerId : curve.ptIds[0] ?? curve.id,
      avail: Math.max(0, L - CORNER_MIN_REMAINING_MM),
    };
  }

  const p1Id = curve.kind === 'spline' ? curve.ptIds[0] ?? `${curve.id}_pt_0` : curve.p1Id;
  const p2Id =
    curve.kind === 'spline' ? curve.ptIds[curve.ptIds.length - 1] ?? `${curve.id}_pt_end` : curve.p2Id;

  if (sAtVertex <= CORNER_END_TOL_MM) {
    return { keepDir: 1, trimEnd: 'p1', trimPtId: p1Id, avail: Math.max(0, L - sAtVertex) };
  }
  if (L - sAtVertex <= CORNER_END_TOL_MM) {
    return { keepDir: -1, trimEnd: 'p2', trimPtId: p2Id, avail: Math.max(0, sAtVertex) };
  }

  // Interior crossing: pick side matching clickUv if available, otherwise longer side
  if (clickUv) {
    const clickS = closestSOnCurve(curve, clickUv).s;
    if (clickS >= sAtVertex) {
      return { keepDir: 1, trimEnd: 'p1', trimPtId: p1Id, avail: Math.max(0, L - sAtVertex) };
    }
    return { keepDir: -1, trimEnd: 'p2', trimPtId: p2Id, avail: Math.max(0, sAtVertex) };
  }
  if (sAtVertex <= L - sAtVertex) {
    return { keepDir: 1, trimEnd: 'p1', trimPtId: p1Id, avail: Math.max(0, L - sAtVertex) };
  }
  return { keepDir: -1, trimEnd: 'p2', trimPtId: p2Id, avail: Math.max(0, sAtVertex) };
}

function buildSplineSamples(
  curve: Extract<ResolvedSketchCurve, { kind: 'spline' }>,
  sAtVertex: number,
  keepDir: 1 | -1,
  avail: number,
  t0: Uv,
  n0: Uv,
): { pts: Uv[]; cumS: number[]; normals: Uv[] } {
  const perpSign: 1 | -1 = cross2(t0, n0) >= 0 ? 1 : -1;
  const step = Math.max(0.15, Math.min(0.6, avail / 64));
  const steps = Math.max(8, Math.min(180, Math.ceil(avail / step)));
  const pts: Uv[] = [];
  const cumS: number[] = [];
  const normals: Uv[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const s = (avail * i) / steps;
    const rawS = sAtVertex + keepDir * s;
    const ev = evalCurveAtS(curve, rawS);
    const tang: Uv = [ev.tangent[0] * keepDir, ev.tangent[1] * keepDir];
    const nrm: Uv = [-perpSign * tang[1], perpSign * tang[0]];
    pts.push(ev.pt);
    cumS.push(s);
    normals.push(nrm);
  }
  return { pts, cumS, normals };
}

export function buildCurveLegPair(
  c1: ResolvedSketchCurve,
  c2: ResolvedSketchCurve,
  candidate: CornerCandidate,
  clickUv1?: Uv,
  clickUv2?: Uv,
): { leg1: CurveLeg; leg2: CurveLeg; vertex: Uv; theta: number; halfTheta: number; bisector: Uv } | null {
  const side1 = chooseKeepSide(c1, candidate.s1, clickUv1);
  const side2 = chooseKeepSide(c2, candidate.s2, clickUv2);
  if (side1.avail <= CORNER_END_TOL_MM || side2.avail <= CORNER_END_TOL_MM) return null;

  const ev1 = evalCurveAtS(c1, candidate.s1);
  const ev2 = evalCurveAtS(c2, candidate.s2);
  const t1: Uv = [ev1.tangent[0] * side1.keepDir, ev1.tangent[1] * side1.keepDir];
  const t2: Uv = [ev2.tangent[0] * side2.keepDir, ev2.tangent[1] * side2.keepDir];

  const dotVal = Math.max(-1, Math.min(1, dot2(t1, t2)));
  const theta = Math.acos(dotVal);
  if (theta <= 1e-3 || theta >= Math.PI - 1e-3) return null;
  const halfTheta = theta * 0.5;
  const bisector = norm2([t1[0] + t2[0], t1[1] + t2[1]]);
  if (!bisector) return null;

  const perp1A: Uv = [-t1[1], t1[0]];
  const n1: Uv = dot2(perp1A, t2) >= 0 ? perp1A : [t1[1], -t1[0]];
  const perp2A: Uv = [-t2[1], t2[0]];
  const n2: Uv = dot2(perp2A, t1) >= 0 ? perp2A : [t2[1], -t2[0]];

  const makeLeg = (
    curve: ResolvedSketchCurve,
    sAtVertex: number,
    side: ReturnType<typeof chooseKeepSide>,
    t0: Uv,
    n0: Uv,
  ): CurveLeg => {
    const leg: CurveLeg = {
      curve,
      vertex: candidate.vertex,
      sAtVertex,
      keepDir: side.keepDir,
      trimEnd: side.trimEnd,
      trimPtId: side.trimPtId,
      avail: side.avail,
      t0,
      n0,
    };
    if (curve.kind === 'arc' || curve.kind === 'circle') {
      const ang0 = Math.atan2(candidate.vertex[1] - curve.center[1], candidate.vertex[0] - curve.center[0]);
      const baseCcw: 1 | -1 = curve.kind === 'circle' ? 1 : curve.endAng >= curve.startAng ? 1 : -1;
      const angStepSign: 1 | -1 = side.keepDir * baseCcw >= 0 ? 1 : -1;
      const radialOut: Uv = [Math.cos(ang0), Math.sin(ang0)];
      const centerSideSign: 1 | -1 = dot2(n0, radialOut) >= 0 ? 1 : -1;
      leg.ang0 = ang0;
      leg.angStepSign = angStepSign;
      leg.centerSideSign = centerSideSign;
    } else if (curve.kind === 'spline') {
      leg.splineSamples = buildSplineSamples(curve, sAtVertex, side.keepDir, side.avail, t0, n0);
    }
    return leg;
  };

  return {
    leg1: makeLeg(c1, candidate.s1, side1, t1, n1),
    leg2: makeLeg(c2, candidate.s2, side2, t2, n2),
    vertex: candidate.vertex,
    theta,
    halfTheta,
    bisector,
  };
}

export function evalLegAtS(leg: CurveLeg, s: number): { pt: Uv; tangent: Uv; normal: Uv } {
  const clamped = Math.max(0, Math.min(leg.avail, s));
  if (leg.curve.kind === 'line') {
    return {
      pt: addScaled(leg.vertex, leg.t0, clamped),
      tangent: leg.t0,
      normal: leg.n0,
    };
  }
  if (leg.curve.kind === 'arc' || leg.curve.kind === 'circle') {
    const r = leg.curve.radius;
    const ang = leg.ang0! + leg.angStepSign! * (clamped / r);
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    return {
      pt: [leg.curve.center[0] + r * cos, leg.curve.center[1] + r * sin],
      tangent: [-leg.angStepSign! * sin, leg.angStepSign! * cos],
      normal: [leg.centerSideSign! * cos, leg.centerSideSign! * sin],
    };
  }
  const sp = leg.splineSamples!;
  const total = sp.cumS[sp.cumS.length - 1];
  const sC = Math.max(0, Math.min(total, clamped));
  let lo = 0;
  let hi = sp.cumS.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (sp.cumS[mid] <= sC) lo = mid;
    else hi = mid - 1;
  }
  const span = Math.max(1e-9, sp.cumS[lo + 1] - sp.cumS[lo]);
  const f = (sC - sp.cumS[lo]) / span;
  const p0 = sp.pts[lo];
  const p1 = sp.pts[lo + 1];
  const pt: Uv = [p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f];
  const n0 = sp.normals[lo];
  const n1 = sp.normals[lo + 1];
  const normal = norm2([n0[0] + (n1[0] - n0[0]) * f, n0[1] + (n1[1] - n0[1]) * f]) ?? n0;
  const tangent = norm2([p1[0] - p0[0], p1[1] - p0[1]]) ?? leg.t0;
  return { pt, tangent, normal };
}

function legArcLenAtAngle(leg: CurveLeg, ang: number): number {
  const r = (leg.curve as Extract<ResolvedSketchCurve, { kind: 'arc' | 'circle' }>).radius;
  let delta = leg.angStepSign! > 0 ? ang - leg.ang0! : leg.ang0! - ang;
  while (delta < 0) delta += TAU;
  while (delta >= TAU) delta -= TAU;
  return delta * r;
}

function refineSplinePoint(
  leg: CurveLeg,
  center: Uv,
  sGuess: number,
  radius: number,
): { s: number; pt: Uv } {
  let lo = Math.max(0, sGuess - 1.5);
  let hi = Math.min(leg.avail, sGuess + 1.5);
  for (let iter = 0; iter < 14; iter += 1) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    const d1 = Math.abs(dist2(evalLegAtS(leg, m1).pt, center) - radius);
    const d2 = Math.abs(dist2(evalLegAtS(leg, m2).pt, center) - radius);
    if (d1 < d2) hi = m2;
    else lo = m1;
  }
  const s = (lo + hi) * 0.5;
  return { s, pt: evalLegAtS(leg, s).pt };
}

export interface SolvedFilletCorner {
  center: Uv;
  s1: number;
  s2: number;
  t1: Uv;
  t2: Uv;
}

export function solveFilletLegs(leg1: CurveLeg, leg2: CurveLeg, radius: number): SolvedFilletCorner | null {
  if (!Number.isFinite(radius) || radius <= CORNER_MIN_SETBACK_MM) return null;

  // 1. Line + Line (exact closed-form)
  if (leg1.curve.kind === 'line' && leg2.curve.kind === 'line') {
    const dotVal = Math.max(-1, Math.min(1, dot2(leg1.t0, leg2.t0)));
    const halfTheta = Math.acos(dotVal) * 0.5;
    const tanHalf = Math.tan(halfTheta);
    const sinHalf = Math.sin(halfTheta);
    if (tanHalf <= 1e-6 || sinHalf <= 1e-6) return null;
    const s = radius / tanHalf;
    if (s > leg1.avail - CORNER_MIN_REMAINING_MM || s > leg2.avail - CORNER_MIN_REMAINING_MM) return null;
    const bisector = norm2([leg1.t0[0] + leg2.t0[0], leg1.t0[1] + leg2.t0[1]]);
    if (!bisector) return null;
    const center = addScaled(leg1.vertex, bisector, radius / sinHalf);
    return {
      center,
      s1: s,
      s2: s,
      t1: addScaled(leg1.vertex, leg1.t0, s),
      t2: addScaled(leg2.vertex, leg2.t0, s),
    };
  }

  // 2. Line + Arc/Circle
  const solveLineCircle = (
    lineLeg: CurveLeg,
    circLeg: CurveLeg,
    lineFirst: boolean,
  ): SolvedFilletCorner | null => {
    const circ = circLeg.curve as Extract<ResolvedSketchCurve, { kind: 'arc' | 'circle' }>;
    const rOff = circ.radius + circLeg.centerSideSign! * radius;
    if (rOff <= 1e-4) return null;
    const rayStart = addScaled(lineLeg.vertex, lineLeg.n0, radius);
    const fx = rayStart[0] - circ.center[0];
    const fy = rayStart[1] - circ.center[1];
    const B = fx * lineLeg.t0[0] + fy * lineLeg.t0[1];
    const C = fx * fx + fy * fy - rOff * rOff;
    let disc = B * B - C;
    if (disc < -1e-5) return null;
    if (disc < 0) disc = 0;
    const sq = Math.sqrt(disc);
    const roots = sq < 1e-7 ? [-B] : [-B - sq, -B + sq];
    let best: SolvedFilletCorner | null = null;
    let bestScore = Infinity;
    for (const sL of roots) {
      if (sL <= 1e-4 || sL > lineLeg.avail - CORNER_MIN_REMAINING_MM) continue;
      const center = addScaled(rayStart, lineLeg.t0, sL);
      const ang = Math.atan2(center[1] - circ.center[1], center[0] - circ.center[0]);
      const sC = legArcLenAtAngle(circLeg, ang);
      if (sC <= 1e-4 || sC > circLeg.avail - CORNER_MIN_REMAINING_MM) continue;
      const tL = addScaled(lineLeg.vertex, lineLeg.t0, sL);
      const tC: Uv = [circ.center[0] + circ.radius * Math.cos(ang), circ.center[1] + circ.radius * Math.sin(ang)];
      const score = sL + sC;
      if (score < bestScore) {
        bestScore = score;
        best = lineFirst
          ? { center, s1: sL, s2: sC, t1: tL, t2: tC }
          : { center, s1: sC, s2: sL, t1: tC, t2: tL };
      }
    }
    return best;
  };

  if (leg1.curve.kind === 'line' && (leg2.curve.kind === 'arc' || leg2.curve.kind === 'circle')) {
    return solveLineCircle(leg1, leg2, true);
  }
  if ((leg1.curve.kind === 'arc' || leg1.curve.kind === 'circle') && leg2.curve.kind === 'line') {
    return solveLineCircle(leg2, leg1, false);
  }

  // 3. Arc/Circle + Arc/Circle
  if (
    (leg1.curve.kind === 'arc' || leg1.curve.kind === 'circle') &&
    (leg2.curve.kind === 'arc' || leg2.curve.kind === 'circle')
  ) {
    const c1 = leg1.curve;
    const c2 = leg2.curve;
    const r1Off = c1.radius + leg1.centerSideSign! * radius;
    const r2Off = c2.radius + leg2.centerSideSign! * radius;
    if (r1Off <= 1e-4 || r2Off <= 1e-4) return null;
    const hits = intersectCircleWithCircle(c1.center, r1Off, c2.center, r2Off);
    let best: SolvedFilletCorner | null = null;
    let bestScore = Infinity;
    for (const h of hits) {
      const s1 = legArcLenAtAngle(leg1, h.ang1);
      const s2 = legArcLenAtAngle(leg2, h.ang2);
      if (s1 <= 1e-4 || s1 > leg1.avail - CORNER_MIN_REMAINING_MM) continue;
      if (s2 <= 1e-4 || s2 > leg2.avail - CORNER_MIN_REMAINING_MM) continue;
      const t1: Uv = [c1.center[0] + c1.radius * Math.cos(h.ang1), c1.center[1] + c1.radius * Math.sin(h.ang1)];
      const t2: Uv = [c2.center[0] + c2.radius * Math.cos(h.ang2), c2.center[1] + c2.radius * Math.sin(h.ang2)];
      const score = s1 + s2;
      if (score < bestScore) {
        bestScore = score;
        best = { center: h.pt, s1, s2, t1, t2 };
      }
    }
    return best;
  }

  // 4. At least one Spline: intersect offset curves
  const offsetPoly = (leg: CurveLeg): Array<{ a: Uv; b: Uv; sA: number; sB: number }> => {
    const sp = leg.splineSamples!;
    const segs: Array<{ a: Uv; b: Uv; sA: number; sB: number }> = [];
    for (let i = 0; i < sp.pts.length - 1; i += 1) {
      const a = addScaled(sp.pts[i], sp.normals[i], radius);
      const b = addScaled(sp.pts[i + 1], sp.normals[i + 1], radius);
      segs.push({ a, b, sA: sp.cumS[i], sB: sp.cumS[i + 1] });
    }
    return segs;
  };

  let best: SolvedFilletCorner | null = null;
  let bestScore = Infinity;

  if (leg1.curve.kind === 'spline' && leg2.curve.kind === 'line') {
    const lStart = addScaled(leg2.vertex, leg2.n0, radius);
    const lEnd = addScaled(lStart, leg2.t0, leg2.avail);
    for (const seg of offsetPoly(leg1)) {
      const hit = intersectSegSeg(seg.a, seg.b, lStart, lEnd, 1e-4, 1e-4);
      if (!hit) continue;
      const lSeg = Math.max(1e-9, dist2(seg.a, seg.b));
      const s1Guess = seg.sA + (seg.sB - seg.sA) * (hit.s1 / lSeg);
      const s2 = hit.s2;
      if (s1Guess <= 1e-4 || s1Guess > leg1.avail - CORNER_MIN_REMAINING_MM) continue;
      if (s2 <= 1e-4 || s2 > leg2.avail - CORNER_MIN_REMAINING_MM) continue;
      const ref1 = refineSplinePoint(leg1, hit.pt, s1Guess, radius);
      if (ref1.s + s2 < bestScore) {
        bestScore = ref1.s + s2;
        best = { center: hit.pt, s1: ref1.s, s2, t1: ref1.pt, t2: addScaled(leg2.vertex, leg2.t0, s2) };
      }
    }
  } else if (leg1.curve.kind === 'line' && leg2.curve.kind === 'spline') {
    const lStart = addScaled(leg1.vertex, leg1.n0, radius);
    const lEnd = addScaled(lStart, leg1.t0, leg1.avail);
    for (const seg of offsetPoly(leg2)) {
      const hit = intersectSegSeg(lStart, lEnd, seg.a, seg.b, 1e-4, 1e-4);
      if (!hit) continue;
      const s1 = hit.s1;
      const lSeg = Math.max(1e-9, dist2(seg.a, seg.b));
      const s2Guess = seg.sA + (seg.sB - seg.sA) * (hit.s2 / lSeg);
      if (s1 <= 1e-4 || s1 > leg1.avail - CORNER_MIN_REMAINING_MM) continue;
      if (s2Guess <= 1e-4 || s2Guess > leg2.avail - CORNER_MIN_REMAINING_MM) continue;
      const ref2 = refineSplinePoint(leg2, hit.pt, s2Guess, radius);
      if (s1 + ref2.s < bestScore) {
        bestScore = s1 + ref2.s;
        best = { center: hit.pt, s1, s2: ref2.s, t1: addScaled(leg1.vertex, leg1.t0, s1), t2: ref2.pt };
      }
    }
  } else if (leg1.curve.kind === 'spline' && (leg2.curve.kind === 'arc' || leg2.curve.kind === 'circle')) {
    const rOff = leg2.curve.radius + leg2.centerSideSign! * radius;
    if (rOff <= 1e-4) return null;
    for (const seg of offsetPoly(leg1)) {
      const hits = intersectLineWithCircle(seg.a, seg.b, leg2.curve.center, rOff, 1e-4);
      const lSeg = Math.max(1e-9, dist2(seg.a, seg.b));
      for (const h of hits) {
        const s1Guess = seg.sA + (seg.sB - seg.sA) * (h.sLine / lSeg);
        const s2 = legArcLenAtAngle(leg2, h.ang);
        if (s1Guess <= 1e-4 || s1Guess > leg1.avail - CORNER_MIN_REMAINING_MM) continue;
        if (s2 <= 1e-4 || s2 > leg2.avail - CORNER_MIN_REMAINING_MM) continue;
        const ref1 = refineSplinePoint(leg1, h.pt, s1Guess, radius);
        const t2: Uv = [
          leg2.curve.center[0] + leg2.curve.radius * Math.cos(h.ang),
          leg2.curve.center[1] + leg2.curve.radius * Math.sin(h.ang),
        ];
        if (ref1.s + s2 < bestScore) {
          bestScore = ref1.s + s2;
          best = { center: h.pt, s1: ref1.s, s2, t1: ref1.pt, t2 };
        }
      }
    }
  } else if ((leg1.curve.kind === 'arc' || leg1.curve.kind === 'circle') && leg2.curve.kind === 'spline') {
    const rOff = leg1.curve.radius + leg1.centerSideSign! * radius;
    if (rOff <= 1e-4) return null;
    for (const seg of offsetPoly(leg2)) {
      const hits = intersectLineWithCircle(seg.a, seg.b, leg1.curve.center, rOff, 1e-4);
      const lSeg = Math.max(1e-9, dist2(seg.a, seg.b));
      for (const h of hits) {
        const s1 = legArcLenAtAngle(leg1, h.ang);
        const s2Guess = seg.sA + (seg.sB - seg.sA) * (h.sLine / lSeg);
        if (s1 <= 1e-4 || s1 > leg1.avail - CORNER_MIN_REMAINING_MM) continue;
        if (s2Guess <= 1e-4 || s2Guess > leg2.avail - CORNER_MIN_REMAINING_MM) continue;
        const ref2 = refineSplinePoint(leg2, h.pt, s2Guess, radius);
        const t1: Uv = [
          leg1.curve.center[0] + leg1.curve.radius * Math.cos(h.ang),
          leg1.curve.center[1] + leg1.curve.radius * Math.sin(h.ang),
        ];
        if (s1 + ref2.s < bestScore) {
          bestScore = s1 + ref2.s;
          best = { center: h.pt, s1, s2: ref2.s, t1, t2: ref2.pt };
        }
      }
    }
  } else if (leg1.curve.kind === 'spline' && leg2.curve.kind === 'spline') {
    const segs1 = offsetPoly(leg1);
    const segs2 = offsetPoly(leg2);
    for (const seg1 of segs1) {
      for (const seg2 of segs2) {
        const hit = intersectSegSeg(seg1.a, seg1.b, seg2.a, seg2.b, 1e-4, 1e-4);
        if (!hit) continue;
        const l1 = Math.max(1e-9, dist2(seg1.a, seg1.b));
        const l2 = Math.max(1e-9, dist2(seg2.a, seg2.b));
        const s1Guess = seg1.sA + (seg1.sB - seg1.sA) * (hit.s1 / l1);
        const s2Guess = seg2.sA + (seg2.sB - seg2.sA) * (hit.s2 / l2);
        if (s1Guess <= 1e-4 || s1Guess > leg1.avail - CORNER_MIN_REMAINING_MM) continue;
        if (s2Guess <= 1e-4 || s2Guess > leg2.avail - CORNER_MIN_REMAINING_MM) continue;
        const ref1 = refineSplinePoint(leg1, hit.pt, s1Guess, radius);
        const ref2 = refineSplinePoint(leg2, hit.pt, s2Guess, radius);
        if (ref1.s + ref2.s < bestScore) {
          bestScore = ref1.s + ref2.s;
          best = { center: hit.pt, s1: ref1.s, s2: ref2.s, t1: ref1.pt, t2: ref2.pt };
        }
      }
    }
  }

  return best;
}

export function estimateMaxFilletRadius(leg1: CurveLeg, leg2: CurveLeg, halfTheta: number): number {
  if (leg1.curve.kind === 'line' && leg2.curve.kind === 'line') {
    const tanHalf = Math.tan(halfTheta);
    return Math.max(0.05, Math.min(leg1.avail - CORNER_MIN_REMAINING_MM, leg2.avail - CORNER_MIN_REMAINING_MM) * tanHalf);
  }
  let hi = Math.max(0.1, Math.min(leg1.avail, leg2.avail) * 1.5);
  if ((leg1.curve.kind === 'arc' || leg1.curve.kind === 'circle') && leg1.centerSideSign === -1) {
    hi = Math.min(hi, leg1.curve.radius - 0.05);
  }
  if ((leg2.curve.kind === 'arc' || leg2.curve.kind === 'circle') && leg2.centerSideSign === -1) {
    hi = Math.min(hi, leg2.curve.radius - 0.05);
  }
  if (hi <= 0.05) return 0.05;
  let lo = 0.05;
  if (!solveFilletLegs(leg1, leg2, lo)) return 0.05;
  if (solveFilletLegs(leg1, leg2, hi)) return hi;
  for (let i = 0; i < 14; i += 1) {
    const mid = (lo + hi) * 0.5;
    if (solveFilletLegs(leg1, leg2, mid)) lo = mid;
    else hi = mid;
  }
  return Math.max(0.05, lo);
}

/**
 * Computes trimmed spline points from arc-length range `[trimStartS, length - trimEndS]`,
 * preserving interior control points and adding a midpoint sample on cut segments so the
 * Catmull-Rom curve faithfully matches the untrimmed shape.
 */
export function buildTrimmedOpenSplinePoints(
  spline: Extract<ResolvedSketchCurve, { kind: 'spline' }>,
  trimStartS: number,
  trimEndS: number,
  startPt: Uv,
  endPt: Uv,
): { points: Uv[]; ptIds: string[] } {
  const n = spline.points.length;
  const origPtIds = spline.ptIds;
  if (n <= 2 && !spline.closed) {
    return {
      points: [startPt, endPt],
      ptIds: [origPtIds[0] ?? `${spline.id}_pt_0`, origPtIds[n - 1] ?? `${spline.id}_pt_1`],
    };
  }
  // Find arc-length of each original control point
  const ctrlS: number[] = [];
  if (!spline.closed) {
    // 32 samples per segment in sampleSplinePoints
    const samplesPerSeg = 32;
    for (let i = 0; i < n; i += 1) {
      const idx = Math.min(spline.cumLen.length - 1, i * samplesPerSeg);
      ctrlS.push(spline.cumLen[idx]);
    }
  } else {
    const samplesPerSeg = 32;
    for (let i = 0; i < n; i += 1) {
      ctrlS.push(spline.cumLen[i * samplesPerSeg]);
    }
  }

  const sMin = trimStartS;
  const sMax = spline.length - trimEndS;
  const pts: Uv[] = [];
  const ptIds: string[] = [];

  if (trimStartS <= 1e-4) {
    pts.push(spline.points[0]);
    ptIds.push(origPtIds[0] ?? `${spline.id}_pt_0`);
  } else {
    pts.push(startPt);
    ptIds.push(origPtIds[0] ?? `${spline.id}_pt_0`);
  }

  const interiorIndices: number[] = [];
  for (let i = 1; i < n - 1; i += 1) {
    if (ctrlS[i] > sMin + 0.15 && ctrlS[i] < sMax - 0.15) {
      interiorIndices.push(i);
    }
  }

  // Optional stabilizing sample near trimmed start if span to next kept point is large
  const firstNextS = interiorIndices.length > 0 ? ctrlS[interiorIndices[0]] : sMax;
  if (trimStartS > 1e-4 && firstNextS - sMin > 1.0) {
    const midS = (sMin + firstNextS) * 0.5;
    pts.push(evalCurveAtS(spline, midS).pt);
    ptIds.push(`${spline.id}_pt_t0_${Math.round(midS * 100)}`);
  }

  for (const idx of interiorIndices) {
    pts.push(spline.points[idx]);
    ptIds.push(origPtIds[idx] ?? `${spline.id}_pt_${idx}`);
  }

  // Optional stabilizing sample near trimmed end
  const lastPrevS = interiorIndices.length > 0 ? ctrlS[interiorIndices[interiorIndices.length - 1]] : sMin;
  if (trimEndS > 1e-4 && sMax - lastPrevS > 1.0 && !(trimStartS > 1e-4 && interiorIndices.length === 0)) {
    const midS = (lastPrevS + sMax) * 0.5;
    pts.push(evalCurveAtS(spline, midS).pt);
    ptIds.push(`${spline.id}_pt_t1_${Math.round(midS * 100)}`);
  }

  if (trimEndS <= 1e-4) {
    pts.push(spline.points[n - 1]);
    ptIds.push(origPtIds[n - 1] ?? `${spline.id}_pt_${n - 1}`);
  } else {
    pts.push(endPt);
    ptIds.push(origPtIds[n - 1] ?? `${spline.id}_pt_${n - 1}`);
  }

  return { points: pts, ptIds };
}

export function buildTrimmedClosedSplinePoints(
  spline: Extract<ResolvedSketchCurve, { kind: 'spline' }>,
  sAtVertex: number,
  keepDir: 1 | -1,
  setback: number,
  tPt: Uv,
  vPt: Uv,
): { points: Uv[]; ptIds: string[] } {
  const L = spline.length;
  const keptSpan = Math.max(0.2, L - setback);
  const segCount = Math.max(6, Math.min(48, Math.ceil(keptSpan / 1.5)));
  const pts: Uv[] = [];
  const ptIds: string[] = [];
  for (let i = 0; i <= segCount; i += 1) {
    const d = setback + (keptSpan * i) / segCount;
    const pt = i === 0 ? tPt : i === segCount ? vPt : evalCurveAtS(spline, sAtVertex + keepDir * d).pt;
    pts.push(pt);
    ptIds.push(i === 0 ? spline.ptIds[0] ?? `${spline.id}_pt_0` : `${spline.id}_pt_open_${i}`);
  }
  return { points: pts, ptIds };
}

export function sampleLegSpanPolyline(leg: CurveLeg, sFrom: number, sTo: number, steps = 28): Uv[] {
  const out: Uv[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const s = sFrom + ((sTo - sFrom) * i) / steps;
    out.push(evalLegAtS(leg, s).pt);
  }
  return out;
}

export function evalCatmullRomPoint(points: readonly Uv[], closed: boolean, segIdx: number, t: number): Uv {
  const n = points.length;
  const at = (i: number): Uv => {
    if (closed) return points[((i % n) + n) % n];
    return points[Math.max(0, Math.min(n - 1, i))];
  };
  const p0 = at(segIdx - 1);
  const p1 = at(segIdx);
  const p2 = at(segIdx + 1);
  const p3 = at(segIdx + 2);
  return [catmullRom1d(p0[0], p1[0], p2[0], p3[0], t), catmullRom1d(p0[1], p1[1], p2[1], p3[1], t)];
}
