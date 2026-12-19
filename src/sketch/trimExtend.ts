import { mintId } from '../core/document/edit';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm } from '../core/expressions/parameters';
import { fitArc } from './arc';
import type { SketchConstraint, SketchDimension } from './constraints';
import { lineUv, type SketchArc, type SketchCircle, type SketchLine, type SketchRecord, type SketchSpline } from './model';
import { distanceToSpline, sampleSplinePoints } from './spline';

export interface TrimExtendResult {
  lines: SketchLine[];
  circles: SketchCircle[];
  arcs: SketchArc[];
  splines?: SketchSpline[];
  constraints: Record<string, SketchConstraint>;
  dimensions: Record<string, SketchDimension>;
}

export type TrimExtendPreview =
  | { mode: 'trim' | 'extend'; kind: 'line'; a: [number, number]; b: [number, number] }
  | {
      mode: 'trim' | 'extend';
      kind: 'arc';
      center: [number, number];
      radius: number;
      startAng: number;
      endAng: number;
      ccw: boolean;
    }
  | { mode: 'trim'; kind: 'circle'; center: [number, number]; radius: number }
  | { mode: 'trim'; kind: 'polyline'; points: [number, number][] };

type Uv = [number, number];

const TAU = Math.PI * 2;

function dist2(a: Uv, b: Uv): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function normAngle(a: number): number {
  let out = a % TAU;
  if (out < 0) out += TAU;
  return out;
}

function lineFromEndpoints(id: string, a: Uv, b: Uv, construction?: boolean): SketchLine {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return {
    id,
    start: [Number(a[0].toFixed(6)), Number(a[1].toFixed(6))],
    length: String(Number(len.toFixed(6))),
    angle: `${Number(deg.toFixed(6))} deg`,
    ...(construction ? { construction: true } : {}),
  };
}

function distToSegment(p: Uv, a: Uv, b: Uv): { dist: number; t: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return { dist: dist2(p, a), t: 0 };
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const proj: Uv = [a[0] + t * dx, a[1] + t * dy];
  return { dist: dist2(p, proj), t };
}

function angleInArcSweep(ang: number, startAng: number, endAng: number): { inArc: boolean; t: number } {
  const isCcw = endAng >= startAng;
  const totalSweep = Math.abs(endAng - startAng);
  if (totalSweep < 1e-6) return { inArc: false, t: 0 };
  let delta = isCcw ? ang - startAng : startAng - ang;
  while (delta < 0) delta += TAU;
  while (delta >= TAU) delta -= TAU;
  if (delta <= totalSweep + 1e-4) {
    return { inArc: true, t: Math.max(0, Math.min(1, delta / totalSweep)) };
  }
  if (TAU - delta <= 1e-4) {
    return { inArc: true, t: 0 };
  }
  return { inArc: false, t: 0 };
}

interface ResolvedCurve {
  kind: 'line' | 'circle' | 'arc' | 'spline';
  id: string;
  a?: Uv;
  b?: Uv;
  center?: Uv;
  radius?: number;
  startAng?: number;
  endAng?: number;
  poly?: Uv[];
  splinePts?: Uv[];
  closed?: boolean;
}

function resolveCurves(sketch: SketchRecord, ctx: EvalContext): ResolvedCurve[] {
  const out: ResolvedCurve[] = [];
  const solvedPt = (ptId: string | undefined, fallback: Uv): Uv => {
    if (ptId) {
      const s = sketch.solved[ptId];
      if (s && s.length >= 2 && Number.isFinite(s[0]) && Number.isFinite(s[1])) {
        return [s[0], s[1]];
      }
      const ent = sketch.entities[ptId];
      if (ent?.kind === 'point' && Number.isFinite(ent.x) && Number.isFinite(ent.y)) {
        return [ent.x, ent.y];
      }
    }
    return fallback;
  };
  for (const line of sketch.lines) {
    try {
      const uv = lineUv(line, ctx);
      const a = solvedPt(line.p1 ?? `${line.id}_p1`, uv.start);
      const b = solvedPt(line.p2 ?? `${line.id}_p2`, uv.end);
      if (dist2(a, b) > 1e-5) {
        out.push({ kind: 'line', id: line.id, a, b });
      }
    } catch {
      // ignore invalid
    }
  }
  for (const circle of sketch.circles) {
    try {
      const center = solvedPt(circle.centerId ?? `${circle.id}_c`, circle.center);
      const solvedR = sketch.solved[circle.id]?.[2];
      const r =
        typeof solvedR === 'number' && Number.isFinite(solvedR) && solvedR > 1e-5
          ? solvedR
          : lengthMm(circle.radius, ctx);
      if (r > 1e-5) {
        out.push({ kind: 'circle', id: circle.id, center, radius: r });
      }
    } catch {
      // ignore
    }
  }
  for (const arc of sketch.arcs) {
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (fitted) {
      out.push({
        kind: 'arc',
        id: arc.id,
        a: arc.start,
        b: arc.end,
        center: fitted.center,
        radius: fitted.radius,
        startAng: fitted.startAng,
        endAng: fitted.endAng,
      });
    }
  }
  for (const spline of sketch.splines) {
    if (spline.points.length >= 2) {
      const poly = sampleSplinePoints(spline.points, Boolean(spline.closed), 16);
      out.push({
        kind: 'spline',
        id: spline.id,
        poly,
        splinePts: spline.points,
        closed: Boolean(spline.closed),
      });
    }
  }
  return out;
}

function outlineSegments(sketch: SketchRecord): [Uv, Uv][] {
  const segs: [Uv, Uv][] = [];
  for (const loop of sketch.outline) {
    for (let i = 0; i < loop.length; i += 1) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      if (dist2(a, b) > 1e-5) segs.push([a, b]);
    }
  }
  return segs;
}

function pickCurveAt(curves: ResolvedCurve[], uv: Uv, tolMm: number): ResolvedCurve | null {
  let best: ResolvedCurve | null = null;
  let bestDist = tolMm;
  for (const c of curves) {
    let d = Infinity;
    if (c.kind === 'line' && c.a && c.b) {
      d = distToSegment(uv, c.a, c.b).dist;
    } else if (c.kind === 'circle' && c.center && c.radius != null) {
      d = Math.abs(dist2(uv, c.center) - c.radius);
    } else if (c.kind === 'arc' && c.center && c.radius != null && c.startAng != null && c.endAng != null) {
      const ang = Math.atan2(uv[1] - c.center[1], uv[0] - c.center[0]);
      if (angleInArcSweep(ang, c.startAng, c.endAng).inArc) {
        d = Math.abs(dist2(uv, c.center) - c.radius);
      } else if (c.a && c.b) {
        d = Math.min(dist2(uv, c.a), dist2(uv, c.b));
      }
    } else if (c.kind === 'spline' && c.splinePts) {
      d = distanceToSpline(c.splinePts, uv, Boolean(c.closed), 16);
    }
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

function segmentSegmentCross(a: Uv, b: Uv, c: Uv, d: Uv): { t: number; u: number; pt: Uv } | null {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-10) return null;
  const qpx = c[0] - a[0];
  const qpy = c[1] - a[1];
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  if (t >= -1e-4 && t <= 1 + 1e-4 && u >= -1e-4 && u <= 1 + 1e-4) {
    return { t: Math.max(0, Math.min(1, t)), u: Math.max(0, Math.min(1, u)), pt: [a[0] + t * rx, a[1] + t * ry] };
  }
  return null;
}

function segmentCircleCross(a: Uv, b: Uv, center: Uv, radius: number): { t: number; ang: number; pt: Uv }[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const fx = a[0] - center[0];
  const fy = a[1] - center[1];
  const A = dx * dx + dy * dy;
  if (A < 1e-12) return [];
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - radius * radius;
  const disc = B * B - 4 * A * C;
  if (disc < 0) {
    // Tangent line whose solved distance to center is slightly > radius due to solver/float tolerance:
    // check geometric distance to the segment instead of raw unnormalized discriminant.
    const closest = distToSegment(center, a, b);
    if (Math.abs(closest.dist - radius) <= 1e-2) {
      const pt: Uv = [a[0] + closest.t * dx, a[1] + closest.t * dy];
      const ang = normAngle(Math.atan2(pt[1] - center[1], pt[0] - center[0]));
      return [{ t: closest.t, ang, pt }];
    }
    return [];
  }
  const sq = Math.sqrt(Math.max(0, disc));
  const ts = [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  const hits: { t: number; ang: number; pt: Uv }[] = [];
  for (const t of ts) {
    if (t >= -1e-4 && t <= 1 + 1e-4) {
      const tc = Math.max(0, Math.min(1, t));
      const pt: Uv = [a[0] + tc * dx, a[1] + tc * dy];
      const ang = normAngle(Math.atan2(pt[1] - center[1], pt[0] - center[0]));
      hits.push({ t: tc, ang, pt });
    }
  }
  // If an endpoint sits tangentially on the circle just outside the segment's algebraic roots, include it.
  if (hits.length === 0) {
    const closest = distToSegment(center, a, b);
    if (Math.abs(closest.dist - radius) <= 1e-2) {
      const pt: Uv = [a[0] + closest.t * dx, a[1] + closest.t * dy];
      const ang = normAngle(Math.atan2(pt[1] - center[1], pt[0] - center[0]));
      hits.push({ t: closest.t, ang, pt });
    }
  }
  return hits;
}

function circleCircleCross(c1: Uv, r1: number, c2: Uv, r2: number): { pt: Uv; ang1: number; ang2: number }[] {
  const dx = c2[0] - c1[0];
  const dy = c2[1] - c1[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-6 || d > r1 + r2 + 1e-4 || d < Math.abs(r1 - r2) - 1e-4) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const hSq = Math.max(0, r1 * r1 - a * a);
  const h = Math.sqrt(hSq);
  const ux = dx / d;
  const uy = dy / d;
  const px = c1[0] + a * ux;
  const py = c1[1] + a * uy;
  const pts: Uv[] =
    h < 1e-5
      ? [[px, py]]
      : [
          [px + h * -uy, py + h * ux],
          [px - h * -uy, py - h * ux],
        ];
  return pts.map((pt) => ({
    pt,
    ang1: normAngle(Math.atan2(pt[1] - c1[1], pt[0] - c1[0])),
    ang2: normAngle(Math.atan2(pt[1] - c2[1], pt[0] - c2[0])),
  }));
}

function lineIntersectionTs(target: ResolvedCurve, curves: ResolvedCurve[], outline: [Uv, Uv][]): number[] {
  if (!target.a || !target.b) return [0, 1];
  const ts: number[] = [0, 1];
  for (const other of curves) {
    if (other.id === target.id) continue;
    if (other.kind === 'line' && other.a && other.b) {
      const hit = segmentSegmentCross(target.a, target.b, other.a, other.b);
      if (hit && hit.t > 1e-4 && hit.t < 1 - 1e-4) ts.push(hit.t);
    } else if (other.kind === 'circle' && other.center && other.radius != null) {
      for (const hit of segmentCircleCross(target.a, target.b, other.center, other.radius)) {
        if (hit.t > 1e-4 && hit.t < 1 - 1e-4) ts.push(hit.t);
      }
    } else if (
      other.kind === 'arc' &&
      other.center &&
      other.radius != null &&
      other.startAng != null &&
      other.endAng != null
    ) {
      for (const hit of segmentCircleCross(target.a, target.b, other.center, other.radius)) {
        if (hit.t > 1e-4 && hit.t < 1 - 1e-4 && angleInArcSweep(hit.ang, other.startAng, other.endAng).inArc) {
          ts.push(hit.t);
        }
      }
    }
  }
  for (const [sa, sb] of outline) {
    const hit = segmentSegmentCross(target.a, target.b, sa, sb);
    if (hit && hit.t > 1e-4 && hit.t < 1 - 1e-4) ts.push(hit.t);
  }
  ts.sort((x, y) => x - y);
  const uniq: number[] = [];
  for (const t of ts) {
    if (uniq.length === 0 || t - uniq[uniq.length - 1] > 1e-3) uniq.push(t);
  }
  return uniq;
}

function circleIntersectionAngles(
  targetId: string,
  center: Uv,
  radius: number,
  curves: ResolvedCurve[],
  outline: [Uv, Uv][],
): number[] {
  const angles: number[] = [];
  for (const other of curves) {
    if (other.id === targetId) continue;
    if (other.kind === 'line' && other.a && other.b) {
      for (const hit of segmentCircleCross(other.a, other.b, center, radius)) {
        angles.push(hit.ang);
      }
    } else if (other.kind === 'circle' && other.center && other.radius != null) {
      for (const hit of circleCircleCross(center, radius, other.center, other.radius)) {
        angles.push(hit.ang1);
      }
    } else if (
      other.kind === 'arc' &&
      other.center &&
      other.radius != null &&
      other.startAng != null &&
      other.endAng != null
    ) {
      for (const hit of circleCircleCross(center, radius, other.center, other.radius)) {
        if (angleInArcSweep(hit.ang2, other.startAng, other.endAng).inArc) {
          angles.push(hit.ang1);
        }
      }
    }
  }
  for (const [sa, sb] of outline) {
    for (const hit of segmentCircleCross(sa, sb, center, radius)) {
      angles.push(hit.ang);
    }
  }
  angles.sort((x, y) => x - y);
  const uniq: number[] = [];
  for (const a of angles) {
    if (uniq.length === 0 || (a - uniq[uniq.length - 1] > 1e-3 && TAU - (a - uniq[0]) > 1e-3)) {
      uniq.push(a);
    }
  }
  return uniq;
}

function pruneRefs(
  constraints: Record<string, SketchConstraint>,
  dimensions: Record<string, SketchDimension>,
  deadIds: Set<string>,
): { constraints: Record<string, SketchConstraint>; dimensions: Record<string, SketchDimension> } {
  const nextConstraints: Record<string, SketchConstraint> = {};
  for (const [id, con] of Object.entries(constraints)) {
    if (!con.refs.some((r) => deadIds.has(r))) nextConstraints[id] = con;
  }
  const nextDimensions: Record<string, SketchDimension> = {};
  for (const [id, dim] of Object.entries(dimensions)) {
    if (!dim.refs.some((r) => deadIds.has(r))) nextDimensions[id] = dim;
  }
  return { constraints: nextConstraints, dimensions: nextDimensions };
}

export function trimSketchAt(
  sketch: SketchRecord,
  uv: Uv,
  ctx: EvalContext,
  tolMm = 2.5,
): TrimExtendResult | null {
  const curves = resolveCurves(sketch, ctx);
  const target = pickCurveAt(curves, uv, tolMm);
  if (!target) return null;
  const outline = outlineSegments(sketch);

  if (target.kind === 'line' && target.a && target.b) {
    const orig = sketch.lines.find((l) => l.id === target.id);
    if (!orig) return null;
    const ts = lineIntersectionTs(target, curves, outline);
    const ptAt = (t: number): Uv => [
      target.a![0] + (target.b![0] - target.a![0]) * t,
      target.a![1] + (target.b![1] - target.a![1]) * t,
    ];
    if (ts.length <= 2) {
      const dead = new Set([orig.id, `${orig.id}_p1`, `${orig.id}_p2`]);
      const pruned = pruneRefs(sketch.constraints, sketch.dimensions, dead);
      return {
        lines: sketch.lines.filter((l) => l.id !== orig.id),
        circles: sketch.circles,
        arcs: sketch.arcs,
        splines: sketch.splines,
        ...pruned,
      };
    }
    const tClick = distToSegment(uv, target.a, target.b).t;
    let k = ts.length - 2;
    for (let i = 0; i < ts.length - 1; i += 1) {
      if (tClick <= ts[i + 1] + 1e-4) {
        k = i;
        break;
      }
    }
    const replacement: SketchLine[] = [];
    if (k > 0) {
      replacement.push(
        lineFromEndpoints(k === ts.length - 2 ? orig.id : mintId('ln_'), target.a, ptAt(ts[k]), orig.construction),
      );
    }
    if (k < ts.length - 2) {
      replacement.push(
        lineFromEndpoints(k === 0 ? orig.id : mintId('ln_'), ptAt(ts[k + 1]), target.b, orig.construction),
      );
    }
    const dead = new Set<string>([orig.id]);
    if (k === 0) dead.add(`${orig.id}_p1`);
    else if (k === ts.length - 2) dead.add(`${orig.id}_p2`);
    else {
      dead.add(`${orig.id}_p1`);
      dead.add(`${orig.id}_p2`);
    }
    const pruned = pruneRefs(sketch.constraints, sketch.dimensions, dead);

    // Preserve horizontal / vertical orientation constraints from the original line
    // onto every surviving trimmed segment.
    const origOrientKinds = new Set<'horizontal' | 'vertical'>();
    for (const con of Object.values(sketch.constraints)) {
      if ((con.kind === 'horizontal' || con.kind === 'vertical') && con.refs.includes(orig.id)) {
        origOrientKinds.add(con.kind);
      }
    }
    for (const rep of replacement) {
      for (const kind of origOrientKinds) {
        const cid = mintId('con_');
        pruned.constraints[cid] = { id: cid, kind, refs: [rep.id], inferred: true };
      }
    }

    // Attach coincident constraints at newly created trim endpoints whenever they meet
    // an existing curve endpoint so trimmed corners stay closed during 2D/3D drags.
    const otherEndpoints: { id: string; pt: Uv }[] = [];
    for (const c of curves) {
      if (c.id === orig.id) continue;
      if ((c.kind === 'line' || c.kind === 'arc') && c.a && c.b) {
        otherEndpoints.push({ id: `${c.id}_p1`, pt: c.a });
        otherEndpoints.push({ id: `${c.id}_p2`, pt: c.b });
      }
    }
    const existingCoinc = new Set<string>();
    for (const con of Object.values(pruned.constraints)) {
      if (con.kind === 'coincident' && con.refs.length >= 2) {
        existingCoinc.add(`${con.refs[0]}|${con.refs[1]}`);
        existingCoinc.add(`${con.refs[1]}|${con.refs[0]}`);
      }
    }
    const linkCutEnd = (ptId: string, pt: Uv) => {
      for (const oe of otherEndpoints) {
        if (dist2(pt, oe.pt) <= 1e-3 && !existingCoinc.has(`${ptId}|${oe.id}`)) {
          const cid = mintId('con_');
          pruned.constraints[cid] = { id: cid, kind: 'coincident', refs: [ptId, oe.id], inferred: true };
          existingCoinc.add(`${ptId}|${oe.id}`);
          existingCoinc.add(`${oe.id}|${ptId}`);
          break;
        }
      }
    };
    if (k > 0) {
      const leftSeg = replacement[0]!;
      linkCutEnd(`${leftSeg.id}_p2`, ptAt(ts[k]));
    }
    if (k < ts.length - 2) {
      const rightSeg = replacement[replacement.length - 1]!;
      linkCutEnd(`${rightSeg.id}_p1`, ptAt(ts[k + 1]));
    }

    const nextLines: SketchLine[] = [];
    for (const l of sketch.lines) {
      if (l.id === orig.id) nextLines.push(...replacement);
      else nextLines.push(l);
    }
    return { lines: nextLines, circles: sketch.circles, arcs: sketch.arcs, splines: sketch.splines, ...pruned };
  }

  if (target.kind === 'circle' && target.center && target.radius != null) {
    const orig = sketch.circles.find((c) => c.id === target.id);
    if (!orig) return null;
    const angles = circleIntersectionAngles(orig.id, target.center, target.radius, curves, outline);
    const dead = new Set([orig.id, `${orig.id}_center`]);
    const pruned = pruneRefs(sketch.constraints, sketch.dimensions, dead);
    if (angles.length < 2) {
      return {
        lines: sketch.lines,
        circles: sketch.circles.filter((c) => c.id !== orig.id),
        arcs: sketch.arcs,
        splines: sketch.splines,
        ...pruned,
      };
    }
    const cx = target.center[0];
    const cy = target.center[1];
    const r = target.radius;
    const clickAng = normAngle(Math.atan2(uv[1] - cy, uv[0] - cx));
    const m = angles.length;
    let clickedIdx = 0;
    for (let i = 0; i < m; i += 1) {
      const a0 = angles[i];
      const a1 = angles[(i + 1) % m];
      if (a1 > a0 ? clickAng >= a0 - 1e-4 && clickAng <= a1 + 1e-4 : clickAng >= a0 - 1e-4 || clickAng <= a1 + 1e-4) {
        clickedIdx = i;
        break;
      }
    }
    const newArcs: SketchArc[] = [];
    for (let i = 0; i < m; i += 1) {
      if (i === clickedIdx) continue;
      const a0 = angles[i];
      const a1 = angles[(i + 1) % m];
      let sweep = a1 - a0;
      if (sweep < 0) sweep += TAU;
      if (sweep < 1e-3) continue;
      const aMid = a0 + sweep / 2;
      newArcs.push({
        id: mintId('ar_'),
        start: [cx + r * Math.cos(a0), cy + r * Math.sin(a0)],
        end: [cx + r * Math.cos(a1), cy + r * Math.sin(a1)],
        mid: [cx + r * Math.cos(aMid), cy + r * Math.sin(aMid)],
        ...(orig.construction ? { construction: true } : {}),
      });
    }
    return {
      lines: sketch.lines,
      circles: sketch.circles.filter((c) => c.id !== orig.id),
      arcs: [...sketch.arcs, ...newArcs],
      splines: sketch.splines,
      ...pruned,
    };
  }

  if (target.kind === 'arc' && target.center && target.radius != null && target.startAng != null && target.endAng != null) {
    const orig = sketch.arcs.find((a) => a.id === target.id);
    if (!orig) return null;
    const { center, radius, startAng, endAng } = target;
    const allAngles = circleIntersectionAngles(orig.id, center, radius, curves, outline);
    const isCcw = endAng >= startAng;
    const totalSweep = Math.abs(endAng - startAng);
    const ts: number[] = [0, 1];
    for (const ang of allAngles) {
      const hit = angleInArcSweep(ang, startAng, endAng);
      if (hit.inArc && hit.t > 1e-4 && hit.t < 1 - 1e-4) ts.push(hit.t);
    }
    ts.sort((x, y) => x - y);
    const uniq: number[] = [];
    for (const t of ts) {
      if (uniq.length === 0 || t - uniq[uniq.length - 1] > 1e-3) uniq.push(t);
    }
    const dead = new Set([orig.id, `${orig.id}_p1`, `${orig.id}_p2`, `${orig.id}_center`]);
    const pruned = pruneRefs(sketch.constraints, sketch.dimensions, dead);
    if (uniq.length <= 2) {
      return {
        lines: sketch.lines,
        circles: sketch.circles,
        arcs: sketch.arcs.filter((a) => a.id !== orig.id),
        splines: sketch.splines,
        ...pruned,
      };
    }
    const clickAng = Math.atan2(uv[1] - center[1], uv[0] - center[0]);
    const tClick = angleInArcSweep(clickAng, startAng, endAng).t;
    let k = uniq.length - 2;
    for (let i = 0; i < uniq.length - 1; i += 1) {
      if (tClick <= uniq[i + 1] + 1e-4) {
        k = i;
        break;
      }
    }
    const ptAtT = (t: number): Uv => {
      const ang = isCcw ? startAng + t * totalSweep : startAng - t * totalSweep;
      return [center[0] + radius * Math.cos(ang), center[1] + radius * Math.sin(ang)];
    };
    const replacement: SketchArc[] = [];
    if (k > 0) {
      replacement.push({
        id: k === uniq.length - 2 ? orig.id : mintId('ar_'),
        start: orig.start,
        end: ptAtT(uniq[k]),
        mid: ptAtT(uniq[k] / 2),
        ...(orig.construction ? { construction: true } : {}),
      });
    }
    if (k < uniq.length - 2) {
      replacement.push({
        id: k === 0 ? orig.id : mintId('ar_'),
        start: ptAtT(uniq[k + 1]),
        end: orig.end,
        mid: ptAtT((uniq[k + 1] + 1) / 2),
        ...(orig.construction ? { construction: true } : {}),
      });
    }
    const nextArcs: SketchArc[] = [];
    for (const a of sketch.arcs) {
      if (a.id === orig.id) nextArcs.push(...replacement);
      else nextArcs.push(a);
    }
    return { lines: sketch.lines, circles: sketch.circles, arcs: nextArcs, splines: sketch.splines, ...pruned };
  }

  if (target.kind === 'spline') {
    const orig = sketch.splines.find((s) => s.id === target.id);
    if (!orig) return null;
    const dead = new Set<string>([orig.id]);
    const ent = sketch.entities[orig.id];
    if (ent?.kind === 'spline') {
      for (const pid of ent.ptIds) dead.add(pid);
    }
    for (const pid of orig.ptIds ?? []) dead.add(pid);
    const pruned = pruneRefs(sketch.constraints, sketch.dimensions, dead);
    return {
      lines: sketch.lines,
      circles: sketch.circles,
      arcs: sketch.arcs,
      splines: sketch.splines.filter((s) => s.id !== orig.id),
      ...pruned,
    };
  }

  return null;
}

export function extendSketchAt(
  sketch: SketchRecord,
  uv: Uv,
  ctx: EvalContext,
  tolMm = 2.5,
): TrimExtendResult | null {
  const curves = resolveCurves(sketch, ctx);
  const target = pickCurveAt(curves, uv, tolMm);
  if (!target) return null;
  const outline = outlineSegments(sketch);

  if (target.kind === 'line' && target.a && target.b) {
    const orig = sketch.lines.find((l) => l.id === target.id);
    if (!orig) return null;
    const extendEnd = dist2(uv, target.b) <= dist2(uv, target.a) ? 'b' : 'a';
    const pStart = extendEnd === 'b' ? target.a : target.b;
    const pEnd = extendEnd === 'b' ? target.b : target.a;
    const dx = pEnd[0] - pStart[0];
    const dy = pEnd[1] - pStart[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return null;
    const ux = dx / len;
    const uy = dy / len;
    let bestDist = Infinity;
    let bestPt: Uv | null = null;

    const checkSeg = (c: Uv, d: Uv) => {
      const sx = d[0] - c[0];
      const sy = d[1] - c[1];
      const denom = ux * sy - uy * sx;
      if (Math.abs(denom) < 1e-9) return;
      const qpx = c[0] - pEnd[0];
      const qpy = c[1] - pEnd[1];
      const rayT = (qpx * sy - qpy * sx) / denom;
      const segU = (qpx * uy - qpy * ux) / denom;
      if (rayT > 0.05 && rayT < bestDist && segU >= -1e-4 && segU <= 1 + 1e-4) {
        bestDist = rayT;
        bestPt = [pEnd[0] + ux * rayT, pEnd[1] + uy * rayT];
      }
    };

    const checkCircle = (center: Uv, radius: number, arcFilter?: { startAng: number; endAng: number }) => {
      const fx = pEnd[0] - center[0];
      const fy = pEnd[1] - center[1];
      const B = 2 * (fx * ux + fy * uy);
      const C = fx * fx + fy * fy - radius * radius;
      const disc = B * B - 4 * C;
      if (disc < -1e-7) return;
      const sq = Math.sqrt(Math.max(0, disc));
      for (const rayT of [(-B - sq) / 2, (-B + sq) / 2]) {
        if (rayT > 0.05 && rayT < bestDist) {
          const pt: Uv = [pEnd[0] + ux * rayT, pEnd[1] + uy * rayT];
          if (arcFilter) {
            const ang = Math.atan2(pt[1] - center[1], pt[0] - center[0]);
            if (!angleInArcSweep(ang, arcFilter.startAng, arcFilter.endAng).inArc) continue;
          }
          bestDist = rayT;
          bestPt = pt;
        }
      }
    };

    for (const other of curves) {
      if (other.id === target.id) continue;
      if (other.kind === 'line' && other.a && other.b) checkSeg(other.a, other.b);
      else if (other.kind === 'circle' && other.center && other.radius != null) {
        checkCircle(other.center, other.radius);
      } else if (
        other.kind === 'arc' &&
        other.center &&
        other.radius != null &&
        other.startAng != null &&
        other.endAng != null
      ) {
        checkCircle(other.center, other.radius, { startAng: other.startAng, endAng: other.endAng });
      }
    }
    for (const [sa, sb] of outline) checkSeg(sa, sb);
    if (!bestPt) return null;

    const updated =
      extendEnd === 'b'
        ? lineFromEndpoints(orig.id, target.a, bestPt, orig.construction)
        : lineFromEndpoints(orig.id, bestPt, target.b, orig.construction);
    const dead = new Set([orig.id, extendEnd === 'b' ? `${orig.id}_p2` : `${orig.id}_p1`]);
    const pruned = pruneRefs(sketch.constraints, sketch.dimensions, dead);
    return {
      lines: sketch.lines.map((l) => (l.id === orig.id ? updated : l)),
      circles: sketch.circles,
      arcs: sketch.arcs,
      ...pruned,
    };
  }

  if (target.kind === 'arc' && target.center && target.radius != null && target.startAng != null && target.endAng != null) {
    const orig = sketch.arcs.find((a) => a.id === target.id);
    if (!orig) return null;
    const { center, radius, startAng, endAng } = target;
    const isCcw = endAng >= startAng;
    const totalSweep = Math.abs(endAng - startAng);
    const extendEnd: 'a' | 'b' = dist2(uv, orig.end) <= dist2(uv, orig.start) ? 'b' : 'a';
    const growSign = (extendEnd === 'b' ? 1 : -1) * (isCcw ? 1 : -1);
    const tipAng = extendEnd === 'b' ? endAng : startAng;
    const otherEndAng = extendEnd === 'b' ? startAng : endAng;

    const allAngles = circleIntersectionAngles(orig.id, center, radius, curves, outline);
    const maxStep = Math.max(0.01, TAU - totalSweep);
    let bestStep = Infinity;
    for (const ang of allAngles) {
      let step = growSign > 0 ? ang - tipAng : tipAng - ang;
      while (step < 0) step += TAU;
      while (step >= TAU) step -= TAU;
      if (step > 0.005 && step <= maxStep + 1e-4 && step < bestStep) {
        bestStep = step;
      }
    }
    const dead = new Set([orig.id, `${orig.id}_p1`, `${orig.id}_p2`]);
    const pruned = pruneRefs(sketch.constraints, sketch.dimensions, dead);
    if (!(bestStep < Infinity) || maxStep - bestStep < 1e-2) {
      // Close into a full circle if nothing is closer or if extending back to the other endpoint
      const nextCircle: SketchCircle = {
        id: mintId('ci_'),
        center,
        radius: String(Number(radius.toFixed(6))),
        ...(orig.construction ? { construction: true } : {}),
      };
      return {
        lines: sketch.lines,
        circles: [...sketch.circles, nextCircle],
        arcs: sketch.arcs.filter((a) => a.id !== orig.id),
        ...pruned,
      };
    }
    const newTipAng = tipAng + growSign * bestStep;
    const ptAt = (ang: number): Uv => [center[0] + radius * Math.cos(ang), center[1] + radius * Math.sin(ang)];
    const newStartAng = extendEnd === 'a' ? newTipAng : startAng;
    const newEndAng = extendEnd === 'b' ? newTipAng : endAng;
    let midSweep = isCcw ? newEndAng - newStartAng : newStartAng - newEndAng;
    while (midSweep < 0) midSweep += TAU;
    const midAng = isCcw ? newStartAng + midSweep / 2 : newStartAng - midSweep / 2;
    const updated: SketchArc = {
      ...orig,
      start: extendEnd === 'a' ? ptAt(newTipAng) : orig.start,
      end: extendEnd === 'b' ? ptAt(newTipAng) : orig.end,
      mid: ptAt(midAng),
    };
    void otherEndAng;
    return {
      lines: sketch.lines,
      circles: sketch.circles,
      arcs: sketch.arcs.map((a) => (a.id === orig.id ? updated : a)),
      ...pruned,
    };
  }

  return null;
}

export function previewTrimSketchAt(
  sketch: SketchRecord,
  uv: Uv,
  ctx: EvalContext,
  tolMm = 2.5,
): TrimExtendPreview | null {
  const curves = resolveCurves(sketch, ctx);
  const target = pickCurveAt(curves, uv, tolMm);
  if (!target) return null;
  const outline = outlineSegments(sketch);

  if (target.kind === 'line' && target.a && target.b) {
    const ts = lineIntersectionTs(target, curves, outline);
    const ptAt = (t: number): Uv => [
      target.a![0] + (target.b![0] - target.a![0]) * t,
      target.a![1] + (target.b![1] - target.a![1]) * t,
    ];
    if (ts.length <= 2) {
      return { mode: 'trim', kind: 'line', a: target.a, b: target.b };
    }
    const tClick = distToSegment(uv, target.a, target.b).t;
    let k = ts.length - 2;
    for (let i = 0; i < ts.length - 1; i += 1) {
      if (tClick <= ts[i + 1] + 1e-4) {
        k = i;
        break;
      }
    }
    return { mode: 'trim', kind: 'line', a: ptAt(ts[k]), b: ptAt(ts[k + 1]) };
  }

  if (target.kind === 'circle' && target.center && target.radius != null) {
    const angles = circleIntersectionAngles(target.id, target.center, target.radius, curves, outline);
    if (angles.length < 2) {
      return { mode: 'trim', kind: 'circle', center: target.center, radius: target.radius };
    }
    const clickAng = normAngle(Math.atan2(uv[1] - target.center[1], uv[0] - target.center[0]));
    const m = angles.length;
    let clickedIdx = 0;
    for (let i = 0; i < m; i += 1) {
      const a0 = angles[i];
      const a1 = angles[(i + 1) % m];
      if (a1 > a0 ? clickAng >= a0 - 1e-4 && clickAng <= a1 + 1e-4 : clickAng >= a0 - 1e-4 || clickAng <= a1 + 1e-4) {
        clickedIdx = i;
        break;
      }
    }
    const a0 = angles[clickedIdx];
    let a1 = angles[(clickedIdx + 1) % m];
    if (a1 <= a0) a1 += TAU;
    return {
      mode: 'trim',
      kind: 'arc',
      center: target.center,
      radius: target.radius,
      startAng: a0,
      endAng: a1,
      ccw: true,
    };
  }

  if (target.kind === 'arc' && target.center && target.radius != null && target.startAng != null && target.endAng != null) {
    const { center, radius, startAng, endAng } = target;
    const allAngles = circleIntersectionAngles(target.id, center, radius, curves, outline);
    const isCcw = endAng >= startAng;
    const totalSweep = Math.abs(endAng - startAng);
    const ts: number[] = [0, 1];
    for (const ang of allAngles) {
      const hit = angleInArcSweep(ang, startAng, endAng);
      if (hit.inArc && hit.t > 1e-4 && hit.t < 1 - 1e-4) ts.push(hit.t);
    }
    ts.sort((x, y) => x - y);
    const uniq: number[] = [];
    for (const t of ts) {
      if (uniq.length === 0 || t - uniq[uniq.length - 1] > 1e-3) uniq.push(t);
    }
    if (uniq.length <= 2) {
      return {
        mode: 'trim',
        kind: 'arc',
        center,
        radius,
        startAng,
        endAng,
        ccw: isCcw,
      };
    }
    const clickAng = Math.atan2(uv[1] - center[1], uv[0] - center[0]);
    const tClick = angleInArcSweep(clickAng, startAng, endAng).t;
    let k = uniq.length - 2;
    for (let i = 0; i < uniq.length - 1; i += 1) {
      if (tClick <= uniq[i + 1] + 1e-4) {
        k = i;
        break;
      }
    }
    const angAtT = (t: number) => (isCcw ? startAng + t * totalSweep : startAng - t * totalSweep);
    return {
      mode: 'trim',
      kind: 'arc',
      center,
      radius,
      startAng: angAtT(uniq[k]),
      endAng: angAtT(uniq[k + 1]),
      ccw: isCcw,
    };
  }

  if (target.kind === 'spline' && target.poly && target.poly.length >= 2) {
    return { mode: 'trim', kind: 'polyline', points: target.poly };
  }

  return null;
}

export function previewExtendSketchAt(
  sketch: SketchRecord,
  uv: Uv,
  ctx: EvalContext,
  tolMm = 2.5,
): TrimExtendPreview | null {
  const curves = resolveCurves(sketch, ctx);
  const target = pickCurveAt(curves, uv, tolMm);
  if (!target) return null;
  const outline = outlineSegments(sketch);

  if (target.kind === 'line' && target.a && target.b) {
    const extendEnd = dist2(uv, target.b) <= dist2(uv, target.a) ? 'b' : 'a';
    const pStart = extendEnd === 'b' ? target.a : target.b;
    const pEnd = extendEnd === 'b' ? target.b : target.a;
    const dx = pEnd[0] - pStart[0];
    const dy = pEnd[1] - pStart[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return null;
    const ux = dx / len;
    const uy = dy / len;
    let bestDist = Infinity;
    let bestPt: Uv | null = null;

    const checkSeg = (c: Uv, d: Uv) => {
      const sx = d[0] - c[0];
      const sy = d[1] - c[1];
      const denom = ux * sy - uy * sx;
      if (Math.abs(denom) < 1e-9) return;
      const qpx = c[0] - pEnd[0];
      const qpy = c[1] - pEnd[1];
      const rayT = (qpx * sy - qpy * sx) / denom;
      const segU = (qpx * uy - qpy * ux) / denom;
      if (rayT > 0.05 && rayT < bestDist && segU >= -1e-4 && segU <= 1 + 1e-4) {
        bestDist = rayT;
        bestPt = [pEnd[0] + ux * rayT, pEnd[1] + uy * rayT];
      }
    };

    const checkCircle = (center: Uv, radius: number, arcFilter?: { startAng: number; endAng: number }) => {
      const fx = pEnd[0] - center[0];
      const fy = pEnd[1] - center[1];
      const B = 2 * (fx * ux + fy * uy);
      const C = fx * fx + fy * fy - radius * radius;
      const disc = B * B - 4 * C;
      if (disc < -1e-7) return;
      const sq = Math.sqrt(Math.max(0, disc));
      for (const rayT of [(-B - sq) / 2, (-B + sq) / 2]) {
        if (rayT > 0.05 && rayT < bestDist) {
          const pt: Uv = [pEnd[0] + ux * rayT, pEnd[1] + uy * rayT];
          if (arcFilter) {
            const ang = Math.atan2(pt[1] - center[1], pt[0] - center[0]);
            if (!angleInArcSweep(ang, arcFilter.startAng, arcFilter.endAng).inArc) continue;
          }
          bestDist = rayT;
          bestPt = pt;
        }
      }
    };

    for (const other of curves) {
      if (other.id === target.id) continue;
      if (other.kind === 'line' && other.a && other.b) checkSeg(other.a, other.b);
      else if (other.kind === 'circle' && other.center && other.radius != null) {
        checkCircle(other.center, other.radius);
      } else if (
        other.kind === 'arc' &&
        other.center &&
        other.radius != null &&
        other.startAng != null &&
        other.endAng != null
      ) {
        checkCircle(other.center, other.radius, { startAng: other.startAng, endAng: other.endAng });
      }
    }
    for (const [sa, sb] of outline) checkSeg(sa, sb);
    if (!bestPt) return null;
    return { mode: 'extend', kind: 'line', a: pEnd, b: bestPt };
  }

  if (target.kind === 'arc' && target.center && target.radius != null && target.startAng != null && target.endAng != null) {
    const orig = sketch.arcs.find((a) => a.id === target.id);
    if (!orig) return null;
    const { center, radius, startAng, endAng } = target;
    const isCcw = endAng >= startAng;
    const totalSweep = Math.abs(endAng - startAng);
    const extendEnd: 'a' | 'b' = dist2(uv, orig.end) <= dist2(uv, orig.start) ? 'b' : 'a';
    const growSign = (extendEnd === 'b' ? 1 : -1) * (isCcw ? 1 : -1);
    const tipAng = extendEnd === 'b' ? endAng : startAng;

    const allAngles = circleIntersectionAngles(orig.id, center, radius, curves, outline);
    const maxStep = Math.max(0.01, TAU - totalSweep);
    let bestStep = Infinity;
    for (const ang of allAngles) {
      let step = growSign > 0 ? ang - tipAng : tipAng - ang;
      while (step < 0) step += TAU;
      while (step >= TAU) step -= TAU;
      if (step > 0.005 && step <= maxStep + 1e-4 && step < bestStep) {
        bestStep = step;
      }
    }
    const step = bestStep < Infinity ? bestStep : maxStep;
    const newTipAng = tipAng + growSign * step;
    return {
      mode: 'extend',
      kind: 'arc',
      center,
      radius,
      startAng: tipAng,
      endAng: newTipAng,
      ccw: growSign > 0,
    };
  }

  return null;
}
