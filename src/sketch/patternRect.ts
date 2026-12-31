import { mintId } from '../core/document/edit';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm } from '../core/expressions/parameters';
import {
  lineUv,
  SketchArc,
  SketchCircle,
  SketchLine,
  SketchParams,
  SketchRecord,
  SketchSpline,
} from './model';
import { arcPolygonPoints } from './arc';
import { circlePolygonPoints } from './circle';
import { sampleSplinePoints } from './spline';
import type { SketchPatternAnchor, SketchPatternRelation } from './model';
import { commitPattern, isPatternCopyId, originalSourceIds } from './patternRelation';
import type { SketchMovePreview } from './sketchMove';

export type PatternMode = 'distance' | 'points' | 'first';
export type PatternStepType = 'total' | 'spacing';
export type PatternPickMode =
  | 'objects'
  | 'axis1Dir'
  | 'axis2Dir'
  | 'axis1Start'
  | 'axis1End'
  | 'axis2Start'
  | 'axis2End';

export interface PatternPointPick {
  uv: [number, number];
  lineId?: string;
  anchor?: SketchPatternAnchor;
}

export interface PatternRectParams {
  mode: PatternMode;
  count1: number;
  distance1: number;
  dir1?: [number, number];
  count2: number;
  distance2: number;
  dir2?: [number, number];
  stepType?: PatternStepType;
  axis1Start?: [number, number] | null;
  axis1End?: [number, number] | null;
  axis2Start?: [number, number] | null;
  axis2End?: [number, number] | null;
  axis1StartRef?: SketchPatternAnchor | null;
  axis1EndRef?: SketchPatternAnchor | null;
  axis2StartRef?: SketchPatternAnchor | null;
  axis2EndRef?: SketchPatternAnchor | null;
}

export interface PatternAxisInfo {
  start: [number, number];
  end: [number, number];
  margin: number;
  gap: number;
  span: number;
}

/** Stored rectangular pattern: counts include the original, spacing is the step length. */
export interface RectPatternAxes {
  count1: number;
  spacing1: number;
  dir1: [number, number];
  count2: number;
  spacing2: number;
  dir2: [number, number];
}

export function idleRectAxes(): RectPatternAxes {
  return { count1: 1, spacing1: 0, dir1: [1, 0], count2: 1, spacing2: 0, dir2: [0, 1] };
}

function axisFromStepList(
  steps: [number, number][],
  fallbackDir: [number, number],
): { count: number; spacing: number; dir: [number, number] } {
  if (steps.length < 2) return { count: 1, spacing: 0, dir: fallbackDir };
  const dx = steps[1][0] - steps[0][0];
  const dy = steps[1][1] - steps[0][1];
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) return { count: 1, spacing: 0, dir: fallbackDir };
  return { count: steps.length, spacing: length, dir: [dx / length, dy / length] };
}

export function axesFromStepLists(
  list1: [number, number][],
  list2: [number, number][],
): RectPatternAxes {
  const a1 = axisFromStepList(list1, [1, 0]);
  const a2 = axisFromStepList(list2, [0, 1]);
  return {
    count1: a1.count,
    spacing1: a1.spacing,
    dir1: a1.dir,
    count2: a2.count,
    spacing2: a2.spacing,
    dir2: a2.dir,
  };
}

/** Copy translations from stored counts, spacings, and directions. Skips the original at (0, 0). */
export function offsetsFromAxes(axes: RectPatternAxes): [number, number][] {
  const count1 = Math.max(1, Math.min(100, Math.round(axes.count1 || 1)));
  const count2 = Math.max(1, Math.min(100, Math.round(axes.count2 || 1)));
  const spacing1 = Number.isFinite(axes.spacing1) ? axes.spacing1 : 0;
  const spacing2 = Number.isFinite(axes.spacing2) ? axes.spacing2 : 0;
  const len1 = Math.hypot(axes.dir1[0], axes.dir1[1]) || 1;
  const len2 = Math.hypot(axes.dir2[0], axes.dir2[1]) || 1;
  const d1x = axes.dir1[0] / len1;
  const d1y = axes.dir1[1] / len1;
  const d2x = axes.dir2[0] / len2;
  const d2y = axes.dir2[1] / len2;
  const offsets: [number, number][] = [];
  for (let i = 0; i < count1; i += 1) {
    for (let j = 0; j < count2; j += 1) {
      if (i === 0 && j === 0) continue;
      const du = i * spacing1 * d1x + j * spacing2 * d2x;
      const dv = i * spacing1 * d1y + j * spacing2 * d2y;
      if (Math.hypot(du, dv) < 1e-6) continue;
      offsets.push([round6(du), round6(dv)]);
    }
  }
  return offsets;
}

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

function solvedPt(
  sketch: SketchRecord,
  ptId: string | undefined,
  fallback: [number, number],
): [number, number] {
  if (ptId) {
    const s = sketch.solved[ptId];
    if (s && s.length >= 2) return [s[0], s[1]];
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

function liveSplinePoints(
  sketch: SketchRecord,
  spline: SketchSpline,
): [number, number][] {
  const ent = sketch.entities[spline.id];
  const ptIds =
    ent?.kind === 'spline'
      ? ent.ptIds
      : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
  return spline.points.map((pt, i) => solvedPt(sketch, ptIds[i], pt));
}

function shiftUv(uv: [number, number], du: number, dv: number): [number, number] {
  return [round6(uv[0] + du), round6(uv[1] + dv)];
}

function outlineSegmentEndpoints(
  sketch: SketchRecord,
  loopIndex: number,
  segmentIndex: number,
): [[number, number], [number, number]] | null {
  const loop = sketch.outline?.[loopIndex];
  if (!loop || loop.length < 2 || segmentIndex < 0 || segmentIndex >= loop.length) return null;
  const a = loop[segmentIndex];
  const b = loop[(segmentIndex + 1) % loop.length];
  if (!a || !b) return null;
  return [a, b];
}

function projectParallelLineSpan(
  startUv: [number, number],
  seg1: [[number, number], [number, number]],
  seg2: [[number, number], [number, number]],
): { start: [number, number]; end: [number, number] } | null {
  const [a1, b1] = seg1;
  const [a2, b2] = seg2;
  const d1x = b1[0] - a1[0];
  const d1y = b1[1] - a1[1];
  const len1 = Math.hypot(d1x, d1y);
  const d2x = b2[0] - a2[0];
  const d2y = b2[1] - a2[1];
  const len2 = Math.hypot(d2x, d2y);
  if (len1 <= 1e-6 || len2 <= 1e-6) return null;
  const u1x = d1x / len1;
  const u1y = d1y / len1;
  const u2x = d2x / len2;
  const u2y = d2y / len2;
  if (Math.abs(u1x * u2x + u1y * u2y) <= 0.998) return null;
  const nx = -u1y;
  const ny = u1x;
  const t1 = (startUv[0] - a1[0]) * u1x + (startUv[1] - a1[1]) * u1y;
  const startOnLine1: [number, number] = [
    round6(a1[0] + u1x * t1),
    round6(a1[1] + u1y * t1),
  ];
  const signedPerp = (a2[0] - startOnLine1[0]) * nx + (a2[1] - startOnLine1[1]) * ny;
  if (Math.abs(signedPerp) <= 1e-4) return null;
  const endPerp: [number, number] = [
    round6(startOnLine1[0] + nx * signedPerp),
    round6(startOnLine1[1] + ny * signedPerp),
  ];
  return { start: startOnLine1, end: endPerp };
}

function lineEndpointsForPick(
  sketch: SketchRecord,
  pick: PatternPointPick,
  ctx: EvalContext,
): { key: string; seg: [[number, number], [number, number]] } | null {
  if (pick.lineId) {
    const l = sketch.lines.find((item) => item.id === pick.lineId);
    if (l) return { key: `line:${l.id}`, seg: liveLineEndpoints(sketch, l, ctx) };
  }
  const anchor = pick.anchor;
  if (anchor?.kind === 'line') {
    const l = sketch.lines.find((item) => item.id === anchor.lineId);
    if (l) return { key: `line:${l.id}`, seg: liveLineEndpoints(sketch, l, ctx) };
  }
  if (anchor?.kind === 'outlineEdge') {
    const seg = outlineSegmentEndpoints(sketch, anchor.loopIndex, anchor.segmentIndex);
    if (seg) return { key: `outline:${anchor.loopIndex}:${anchor.segmentIndex}`, seg };
  }
  if (!pick.anchor) {
    const loops = sketch.outline ?? [];
    let best: { key: string; seg: [[number, number], [number, number]] } | null = null;
    let bestDist = 5e-3;
    for (let li = 0; li < loops.length; li += 1) {
      const loop = loops[li]!;
      if (loop.length < 2) continue;
      for (let si = 0; si < loop.length; si += 1) {
        const a = loop[si]!;
        const b = loop[(si + 1) % loop.length]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const lenSq = dx * dx + dy * dy;
        if (lenSq <= 1e-12) continue;
        const t = Math.max(0, Math.min(1, ((pick.uv[0] - a[0]) * dx + (pick.uv[1] - a[1]) * dy) / lenSq));
        const d = Math.hypot(a[0] + dx * t - pick.uv[0], a[1] + dy * t - pick.uv[1]);
        if (d <= bestDist) {
          bestDist = d;
          best = { key: `outline:${li}:${si}`, seg: [a, b] };
        }
      }
    }
    if (best) return best;
  }
  return null;
}

/**
 * Resolves a start/end pick pair. When both picks land on two parallel straight
 * lines (sketch lines or host face outline edges), projects the end point
 * perpendicularly from `start` onto the second line so selecting opposite sides
 * of a rectangle never tilts diagonally.
 */
export function resolveTwoPickSpan(
  sketch: SketchRecord | null,
  startPick: PatternPointPick,
  endPick: PatternPointPick,
  ctx: EvalContext,
): { start: [number, number]; end: [number, number] } {
  if (sketch) {
    const sLine = lineEndpointsForPick(sketch, startPick, ctx);
    const eLine = lineEndpointsForPick(sketch, endPick, ctx);
    if (sLine && eLine && sLine.key !== eLine.key) {
      const projected = projectParallelLineSpan(startPick.uv, sLine.seg, eLine.seg);
      if (projected) return projected;
    }
  }
  return { start: startPick.uv, end: endPick.uv };
}

function sourceOwnedPointIds(sketch: SketchRecord, sourceIds: readonly string[]): Set<string> {
  const excluded = new Set<string>();
  const src = new Set(sourceIds);
  for (const line of sketch.lines) {
    if (!src.has(line.id)) continue;
    if (line.p1) excluded.add(line.p1);
    if (line.p2) excluded.add(line.p2);
    excluded.add(`${line.id}_p1`);
    excluded.add(`${line.id}_p2`);
  }
  for (const circle of sketch.circles) {
    if (!src.has(circle.id)) continue;
    if (circle.centerId) excluded.add(circle.centerId);
    excluded.add(`${circle.id}_c`);
  }
  for (const arc of sketch.arcs) {
    if (!src.has(arc.id)) continue;
    if (arc.p1) excluded.add(arc.p1);
    if (arc.p2) excluded.add(arc.p2);
    if (arc.centerId) excluded.add(arc.centerId);
    excluded.add(`${arc.id}_p1`);
    excluded.add(`${arc.id}_p2`);
    excluded.add(`${arc.id}_c`);
  }
  for (const spline of sketch.splines) {
    if (!src.has(spline.id)) continue;
    for (const pid of spline.ptIds ?? []) excluded.add(pid);
  }
  return excluded;
}

/**
 * Finds a live sketch point (endpoint/center) or line midpoint matching `uv`,
 * ignoring points owned by `excludeSourceIds` or pattern copies.
 */
export function findBetweenPointAnchor(
  sketch: SketchRecord,
  uv: [number, number],
  ctx: EvalContext,
  excludeSourceIds: readonly string[],
  preferKind?: 'point' | 'midpoint',
  tol = 1e-3,
): SketchPatternAnchor | undefined {
  const excludedCurves = new Set(excludeSourceIds);
  const excludedPoints = sourceOwnedPointIds(sketch, excludeSourceIds);

  const matchMidpoint = (): SketchPatternAnchor | undefined => {
    let bestId: string | null = null;
    let bestDist = tol;
    for (const line of sketch.lines) {
      if (excludedCurves.has(line.id) || isPatternCopyId(line.id)) continue;
      const [a, b] = liveLineEndpoints(sketch, line, ctx);
      const mx = (a[0] + b[0]) / 2;
      const my = (a[1] + b[1]) / 2;
      const d = Math.hypot(mx - uv[0], my - uv[1]);
      if (d <= bestDist) {
        bestDist = d;
        bestId = line.id;
      }
    }
    return bestId ? { kind: 'midpoint', lineId: bestId } : undefined;
  };

  const matchPoint = (): SketchPatternAnchor | undefined => {
    let bestId: string | null = null;
    let bestDist = tol;
    const consider = (pointId: string | undefined, fallback: [number, number]) => {
      if (!pointId || excludedPoints.has(pointId) || isPatternCopyId(pointId)) return;
      const pt = solvedPt(sketch, pointId, fallback);
      const d = Math.hypot(pt[0] - uv[0], pt[1] - uv[1]);
      if (d <= bestDist) {
        bestDist = d;
        bestId = pointId;
      }
    };
    for (const line of sketch.lines) {
      if (excludedCurves.has(line.id) || isPatternCopyId(line.id)) continue;
      const [a, b] = liveLineEndpoints(sketch, line, ctx);
      consider(line.p1 ?? `${line.id}_p1`, a);
      consider(line.p2 ?? `${line.id}_p2`, b);
    }
    for (const circle of sketch.circles) {
      if (excludedCurves.has(circle.id) || isPatternCopyId(circle.id)) continue;
      const geo = liveCircle(sketch, circle, ctx);
      consider(circle.centerId ?? `${circle.id}_c`, geo.center);
    }
    for (const arc of sketch.arcs) {
      if (excludedCurves.has(arc.id) || isPatternCopyId(arc.id)) continue;
      const geo = liveArc(sketch, arc);
      consider(arc.p1 ?? `${arc.id}_p1`, geo.start);
      consider(arc.p2 ?? `${arc.id}_p2`, geo.end);
      if (arc.centerId) consider(arc.centerId, geo.mid);
    }
    for (const spline of sketch.splines) {
      if (excludedCurves.has(spline.id) || isPatternCopyId(spline.id)) continue;
      const pts = liveSplinePoints(sketch, spline);
      const ptIds = spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
      for (let i = 0; i < pts.length; i += 1) {
        consider(ptIds[i], pts[i]);
      }
    }
    return bestId ? { kind: 'point', pointId: bestId } : undefined;
  };

  const outlineTol = Math.max(tol, 5e-3);

  const matchOutlineVertex = (): SketchPatternAnchor | undefined => {
    const loops = sketch.outline ?? [];
    let best: { loopIndex: number; vertexIndex: number } | null = null;
    let bestDist = outlineTol;
    for (let li = 0; li < loops.length; li += 1) {
      const loop = loops[li]!;
      for (let vi = 0; vi < loop.length; vi += 1) {
        const pt = loop[vi]!;
        const d = Math.hypot(pt[0] - uv[0], pt[1] - uv[1]);
        if (d <= bestDist) {
          bestDist = d;
          best = { loopIndex: li, vertexIndex: vi };
        }
      }
    }
    return best ? { kind: 'outlineVertex', loopIndex: best.loopIndex, vertexIndex: best.vertexIndex } : undefined;
  };

  const matchOutlineMidpoint = (): SketchPatternAnchor | undefined => {
    const loops = sketch.outline ?? [];
    let best: { loopIndex: number; segmentIndex: number } | null = null;
    let bestDist = outlineTol;
    for (let li = 0; li < loops.length; li += 1) {
      const loop = loops[li]!;
      if (loop.length < 2) continue;
      for (let si = 0; si < loop.length; si += 1) {
        const a = loop[si]!;
        const b = loop[(si + 1) % loop.length]!;
        const mx = (a[0] + b[0]) * 0.5;
        const my = (a[1] + b[1]) * 0.5;
        const d = Math.hypot(mx - uv[0], my - uv[1]);
        if (d <= bestDist) {
          bestDist = d;
          best = { loopIndex: li, segmentIndex: si };
        }
      }
    }
    return best ? { kind: 'outlineMidpoint', loopIndex: best.loopIndex, segmentIndex: best.segmentIndex } : undefined;
  };

  const matchOutlineEdge = (): SketchPatternAnchor | undefined => {
    const loops = sketch.outline ?? [];
    let best: { loopIndex: number; segmentIndex: number; t: number } | null = null;
    let bestDist = outlineTol;
    for (let li = 0; li < loops.length; li += 1) {
      const loop = loops[li]!;
      if (loop.length < 2) continue;
      for (let si = 0; si < loop.length; si += 1) {
        const a = loop[si]!;
        const b = loop[(si + 1) % loop.length]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const lenSq = dx * dx + dy * dy;
        if (lenSq <= 1e-12) continue;
        const rawT = ((uv[0] - a[0]) * dx + (uv[1] - a[1]) * dy) / lenSq;
        const t = Math.max(0, Math.min(1, rawT));
        const px = a[0] + dx * t;
        const py = a[1] + dy * t;
        const d = Math.hypot(px - uv[0], py - uv[1]);
        if (d <= bestDist) {
          bestDist = d;
          best = { loopIndex: li, segmentIndex: si, t: round6(t) };
        }
      }
    }
    return best
      ? { kind: 'outlineEdge', loopIndex: best.loopIndex, segmentIndex: best.segmentIndex, t: best.t }
      : undefined;
  };

  if (preferKind === 'midpoint') {
    return matchMidpoint() ?? matchOutlineMidpoint() ?? matchPoint() ?? matchOutlineVertex() ?? matchOutlineEdge();
  }
  if (preferKind === 'point') {
    return matchPoint() ?? matchOutlineVertex() ?? matchOutlineEdge();
  }
  return matchPoint() ?? matchMidpoint() ?? matchOutlineVertex() ?? matchOutlineMidpoint() ?? matchOutlineEdge();
}

export function resolveBetweenPointsAnchor(
  sketch: SketchRecord,
  uv: [number, number],
  anchor: SketchPatternAnchor | null | undefined,
  ctx: EvalContext,
): [number, number] {
  if (!anchor) return uv;
  if (anchor.kind === 'point') {
    const s = sketch.solved[anchor.pointId];
    if (s && s.length >= 2 && Number.isFinite(s[0]) && Number.isFinite(s[1])) {
      return [s[0], s[1]];
    }
    const ent = sketch.entities[anchor.pointId];
    if (ent?.kind === 'point' && Number.isFinite(ent.x) && Number.isFinite(ent.y)) {
      return [ent.x, ent.y];
    }
    return uv;
  }
  if (anchor.kind === 'midpoint') {
    const line = sketch.lines.find((l) => l.id === anchor.lineId);
    if (!line) return uv;
    const [a, b] = liveLineEndpoints(sketch, line, ctx);
    return [round6((a[0] + b[0]) / 2), round6((a[1] + b[1]) / 2)];
  }
  if (anchor.kind === 'outlineVertex') {
    const loop = sketch.outline?.[anchor.loopIndex];
    if (!loop || loop.length === 0) return uv;
    const pt = loop[anchor.vertexIndex];
    // Guard against tessellation vertex-count shifts (e.g. changing display mesh quality):
    // if the indexed vertex jumped away from `uv` while another vertex still sits right at `uv`,
    // keep the geometric vertex instead of jumping to an unrelated arc sample.
    if (!pt || Math.hypot(pt[0] - uv[0], pt[1] - uv[1]) > 0.5) {
      let best: [number, number] | null = null;
      let bestDist = 0.05;
      for (let i = 0; i < loop.length; i += 1) {
        const d = Math.hypot(loop[i][0] - uv[0], loop[i][1] - uv[1]);
        if (d < bestDist) {
          bestDist = d;
          best = loop[i];
        }
      }
      if (best) return [round6(best[0]), round6(best[1])];
    }
    return pt ? [round6(pt[0]), round6(pt[1])] : uv;
  }
  if (anchor.kind === 'outlineMidpoint') {
    const seg = outlineSegmentEndpoints(sketch, anchor.loopIndex, anchor.segmentIndex);
    if (!seg) return uv;
    return [round6((seg[0][0] + seg[1][0]) * 0.5), round6((seg[0][1] + seg[1][1]) * 0.5)];
  }
  if (anchor.kind === 'outlineEdge') {
    const seg = outlineSegmentEndpoints(sketch, anchor.loopIndex, anchor.segmentIndex);
    if (!seg) return uv;
    const t = typeof anchor.t === 'number' && Number.isFinite(anchor.t) ? anchor.t : 0.5;
    return [
      round6(seg[0][0] + (seg[1][0] - seg[0][0]) * t),
      round6(seg[0][1] + (seg[1][1] - seg[0][1]) * t),
    ];
  }
  return uv;
}

export function resolveBetweenAxisPair(
  sketch: SketchRecord,
  start: [number, number] | null | undefined,
  end: [number, number] | null | undefined,
  startRef: SketchPatternAnchor | null | undefined,
  endRef: SketchPatternAnchor | null | undefined,
  ctx: EvalContext,
): { start: [number, number] | null; end: [number, number] | null } {
  if (!start || !end) return { start: start ?? null, end: end ?? null };
  const startIsLineLike = startRef?.kind === 'line' || startRef?.kind === 'outlineEdge';
  const endIsLineLike = endRef?.kind === 'line' || endRef?.kind === 'outlineEdge';
  if (startIsLineLike && endIsLineLike) {
    const startUv = resolveBetweenPointsAnchor(sketch, start, startRef, ctx);
    const endUv = resolveBetweenPointsAnchor(sketch, end, endRef, ctx);
    const resolved = resolveTwoPickSpan(
      sketch,
      {
        uv: startUv,
        ...(startRef.kind === 'line' ? { lineId: startRef.lineId } : {}),
        anchor: startRef,
      },
      {
        uv: endUv,
        ...(endRef.kind === 'line' ? { lineId: endRef.lineId } : {}),
        anchor: endRef,
      },
      ctx,
    );
    return { start: resolved.start, end: resolved.end };
  }
  return {
    start: resolveBetweenPointsAnchor(sketch, start, startRef, ctx),
    end: resolveBetweenPointsAnchor(sketch, end, endRef, ctx),
  };
}

/**
 * Projects selected sketch curves onto a unit axis `u` relative to `origin`
 * and returns `{ min, max, span }`.
 */
export function curveExtentsAlongAxis(
  sketch: SketchRecord,
  entityIds: string[],
  origin: [number, number],
  u: [number, number],
  ctx: EvalContext,
): { min: number; max: number; span: number } | null {
  const selected = new Set(entityIds);
  let min = Infinity;
  let max = -Infinity;
  const include = (pt: [number, number]) => {
    const t = (pt[0] - origin[0]) * u[0] + (pt[1] - origin[1]) * u[1];
    if (t < min) min = t;
    if (t > max) max = t;
  };

  for (const line of sketch.lines) {
    if (!selected.has(line.id)) continue;
    const [a, b] = liveLineEndpoints(sketch, line, ctx);
    include(a);
    include(b);
  }
  for (const circle of sketch.circles) {
    if (!selected.has(circle.id)) continue;
    const { center, radius } = liveCircle(sketch, circle, ctx);
    const tc = (center[0] - origin[0]) * u[0] + (center[1] - origin[1]) * u[1];
    if (tc - radius < min) min = tc - radius;
    if (tc + radius > max) max = tc + radius;
  }
  for (const arc of sketch.arcs) {
    if (!selected.has(arc.id)) continue;
    const { start, end, mid } = liveArc(sketch, arc);
    const pts = arcPolygonPoints(start, end, mid, 24);
    for (const p of pts) include(p);
  }
  for (const spline of sketch.splines) {
    if (!selected.has(spline.id)) continue;
    const pts = liveSplinePoints(sketch, spline);
    const sampled = sampleSplinePoints(pts, Boolean(spline.closed), 20);
    for (const p of sampled) include(p);
    for (const p of pts) include(p);
  }
  for (const text of sketch.texts ?? []) {
    if (!selected.has(text.id)) continue;
    include(text.bbox.min);
    include(text.bbox.max);
    for (const loop of text.contours) {
      for (const point of loop) include(point);
    }
  }

  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return { min, max, span: max - min };
}

/**
 * Bounding-box center of the selected sketch entities for placing Distance arrows.
 */
export function computePatternSelectionOrigin(
  sketch: SketchRecord,
  entityIds: string[],
  ctx: EvalContext,
): [number, number] {
  const selected = new Set(entityIds);
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  const include = (u: number, v: number) => {
    if (u < minU) minU = u;
    if (v < minV) minV = v;
    if (u > maxU) maxU = u;
    if (v > maxV) maxV = v;
  };

  for (const line of sketch.lines) {
    if (!selected.has(line.id)) continue;
    const [a, b] = liveLineEndpoints(sketch, line, ctx);
    include(a[0], a[1]);
    include(b[0], b[1]);
  }
  for (const circle of sketch.circles) {
    if (!selected.has(circle.id)) continue;
    const { center, radius } = liveCircle(sketch, circle, ctx);
    include(center[0] - radius, center[1] - radius);
    include(center[0] + radius, center[1] + radius);
  }
  for (const arc of sketch.arcs) {
    if (!selected.has(arc.id)) continue;
    const { start, end, mid } = liveArc(sketch, arc);
    for (const p of arcPolygonPoints(start, end, mid, 16)) {
      include(p[0], p[1]);
    }
  }
  for (const spline of sketch.splines) {
    if (!selected.has(spline.id)) continue;
    for (const p of liveSplinePoints(sketch, spline)) {
      include(p[0], p[1]);
    }
  }
  for (const text of sketch.texts ?? []) {
    if (!selected.has(text.id)) continue;
    include(text.bbox.min[0], text.bbox.min[1]);
    include(text.bbox.max[0], text.bbox.max[1]);
  }

  if (!Number.isFinite(minU)) return [0, 0];
  return [round6((minU + maxU) / 2), round6((minV + maxV) / 2)];
}

/**
 * Distance mode lays its two arrows on the sketch U and V axes. The first arrow
 * the user drags becomes Axis 1, so the HUD fields follow that direction.
 */
export function patternDistanceDirs(swapped: boolean): {
  dir1: [number, number];
  dir2: [number, number];
} {
  return swapped
    ? { dir1: [0, 1], dir2: [1, 0] }
    : { dir1: [1, 0], dir2: [0, 1] };
}

/**
 * Directions the open rectangular pattern is using. An edit reopens on the
 * stored directions, including a downward axis, instead of the default +U/+V.
 */
export function activePatternDistanceDirs(
  editDirs: { dir1: [number, number]; dir2: [number, number] } | null | undefined,
  swapped: boolean,
): { dir1: [number, number]; dir2: [number, number] } {
  return editDirs ?? patternDistanceDirs(swapped);
}

/**
 * First Point mode: each axis is one translation, picked as a point on the
 * original and the same point on the second copy. The original is instance 1,
 * so the two picks set the spacing and the direction. An axis with no pick pair
 * adds nothing; with both pairs the copies form a (possibly sheared) grid.
 */
function firstPointAxisLists(params: PatternRectParams): {
  list1: [number, number][];
  list2: [number, number][];
} {
  const axisStep = (
    start: [number, number] | null | undefined,
    end: [number, number] | null | undefined,
    count: number,
  ): { dx: number; dy: number; count: number } | null => {
    if (!start || !end) return null;
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    if (Math.hypot(dx, dy) < 1e-4) return null;
    return { dx, dy, count: Math.max(1, Math.round(count || 1)) };
  };
  const steps = (
    axis: { dx: number; dy: number; count: number } | null,
  ): [number, number][] => {
    if (!axis) return [[0, 0]];
    const list: [number, number][] = [];
    for (let k = 0; k < axis.count; k += 1) {
      list.push([k * axis.dx, k * axis.dy]);
    }
    return list;
  };

  const first = axisStep(params.axis1Start, params.axis1End, params.count1);
  const second = axisStep(params.axis2Start, params.axis2End, params.count2);
  if (!first && !second) return { list1: [[0, 0]], list2: [[0, 0]] };
  return { list1: steps(first), list2: steps(second) };
}

export function computePatternAxisOffsets(
  sketch: SketchRecord,
  entityIds: string[],
  params: PatternRectParams,
  ctx: EvalContext,
): {
  offsets: [number, number][];
  axis1Info: PatternAxisInfo | null;
  axis2Info: PatternAxisInfo | null;
  axes: RectPatternAxes;
} {
  if (entityIds.length === 0) {
    return { offsets: [], axis1Info: null, axis2Info: null, axes: idleRectAxes() };
  }

  if (params.mode === 'points') {
    const computeBetweenAxis = (
      start: [number, number] | null | undefined,
      end: [number, number] | null | undefined,
      count: number,
    ): {
      steps: [number, number][];
      info: PatternAxisInfo | null;
    } => {
      if (!start || !end) return { steps: [], info: null };
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      const L = Math.hypot(dx, dy);
      if (L < 1e-4) return { steps: [], info: null };
      const u: [number, number] = [dx / L, dy / L];
      const ext = curveExtentsAlongAxis(sketch, entityIds, start, u, ctx);
      if (!ext) return { steps: [], info: null };
      const c = Math.max(1, Math.round(count || 1));
      const deltaLast = L - ext.min - ext.max;
      const margin = deltaLast >= 0 ? ext.min : L - ext.max;
      const stepMag = c > 1 ? Math.abs(deltaLast) / (c - 1) : 0;
      const gap = stepMag - ext.span;
      const info: PatternAxisInfo = {
        start,
        end,
        margin: round6(margin),
        gap: round6(gap),
        span: round6(ext.span),
      };
      if (c < 2 || Math.abs(deltaLast) < 1e-4) {
        return { steps: [], info };
      }
      const steps: [number, number][] = [];
      for (let k = 0; k < c; k += 1) {
        const s = (k * deltaLast) / (c - 1);
        steps.push([s * u[0], s * u[1]]);
      }
      return { steps, info };
    };

    const a1 = computeBetweenAxis(params.axis1Start, params.axis1End, params.count1);
    const a2 = computeBetweenAxis(params.axis2Start, params.axis2End, params.count2);

    const has1 = a1.steps.length >= 2;
    const has2 = a2.steps.length >= 2;
    const list1: [number, number][] = has1 ? a1.steps : [[0, 0]];
    const list2: [number, number][] = has2 ? a2.steps : [[0, 0]];
    const axes = axesFromStepLists(list1, list2);
    if (!has1 && !has2) {
      return { offsets: [], axis1Info: a1.info, axis2Info: a2.info, axes };
    }
    return { offsets: offsetsFromAxes(axes), axis1Info: a1.info, axis2Info: a2.info, axes };
  }

  if (params.mode === 'first') {
    const lists = firstPointAxisLists(params);
    const axes = axesFromStepLists(lists.list1, lists.list2);
    return { offsets: offsetsFromAxes(axes), axis1Info: null, axis2Info: null, axes };
  }

  // Distance mode
  const rawD1 = params.dir1 ?? [1, 0];
  const len1 = Math.hypot(rawD1[0], rawD1[1]) || 1;
  const u1: [number, number] = [rawD1[0] / len1, rawD1[1] / len1];

  const rawD2 = params.dir2 ?? [0, 1];
  const len2 = Math.hypot(rawD2[0], rawD2[1]) || 1;
  const u2: [number, number] = [rawD2[0] / len2, rawD2[1] / len2];

  const c1 = Math.max(1, Math.round(params.count1 || 1));
  const c2 = Math.max(1, Math.round(params.count2 || 1));
  const isTotal = (params.stepType ?? 'total') === 'total';
  const step1 = isTotal && c1 > 1 ? params.distance1 / (c1 - 1) : params.distance1;
  const step2 = isTotal && c2 > 1 ? params.distance2 / (c2 - 1) : params.distance2;

  const has1 = c1 > 1 && Math.abs(step1) > 1e-4;
  const has2 = c2 > 1 && Math.abs(step2) > 1e-4;
  const list1: [number, number][] = has1
    ? Array.from({ length: c1 }, (_, i) => [i * step1 * u1[0], i * step1 * u1[1]] as [number, number])
    : [[0, 0]];
  const list2: [number, number][] = has2
    ? Array.from({ length: c2 }, (_, j) => [j * step2 * u2[0], j * step2 * u2[1]] as [number, number])
    : [[0, 0]];
  const axes = axesFromStepLists(list1, list2);
  if (!has1 && !has2) {
    return { offsets: [], axis1Info: null, axis2Info: null, axes };
  }
  return { offsets: offsetsFromAxes(axes), axis1Info: null, axis2Info: null, axes };
}

export function computePatternRectPreview(
  sketch: SketchRecord,
  entityIds: string[],
  params: PatternRectParams,
  ctx: EvalContext,
): {
  preview: SketchMovePreview;
  origin: [number, number];
  axis1Info: PatternAxisInfo | null;
  axis2Info: PatternAxisInfo | null;
} {
  const origin = computePatternSelectionOrigin(sketch, entityIds, ctx);
  const { offsets, axis1Info, axis2Info } = computePatternAxisOffsets(
    sketch,
    entityIds,
    params,
    ctx,
  );
  const preview: SketchMovePreview = {
    lines: [],
    circles: [],
    arcs: [],
    splines: [],
  };
  if (offsets.length === 0) {
    return { preview, origin, axis1Info, axis2Info };
  }

  const selected = new Set(entityIds);
  const srcLines = sketch.lines
    .filter((l) => selected.has(l.id))
    .map((l) => ({ line: l, pts: liveLineEndpoints(sketch, l, ctx) }));
  const srcCircles = sketch.circles
    .filter((c) => selected.has(c.id))
    .map((c) => ({ circle: c, geo: liveCircle(sketch, c, ctx) }));
  const srcArcs = sketch.arcs
    .filter((a) => selected.has(a.id))
    .map((a) => ({ arc: a, geo: liveArc(sketch, a) }));
  const srcSplines = sketch.splines
    .filter((s) => selected.has(s.id))
    .map((s) => ({ spline: s, pts: liveSplinePoints(sketch, s) }));
  const srcTexts = (sketch.texts ?? []).filter((text) => selected.has(text.id));

  for (const [du, dv] of offsets) {
    for (const { line, pts } of srcLines) {
      preview.lines.push({
        start: shiftUv(pts[0], du, dv),
        end: shiftUv(pts[1], du, dv),
        construction: line.construction,
      });
    }
    for (const { circle, geo } of srcCircles) {
      preview.circles.push({
        center: shiftUv(geo.center, du, dv),
        radius: geo.radius,
        construction: circle.construction,
      });
    }
    for (const { arc, geo } of srcArcs) {
      preview.arcs.push({
        start: shiftUv(geo.start, du, dv),
        end: shiftUv(geo.end, du, dv),
        mid: shiftUv(geo.mid, du, dv),
        construction: arc.construction,
      });
    }
    for (const { spline, pts } of srcSplines) {
      preview.splines.push({
        points: pts.map((p) => shiftUv(p, du, dv)),
        closed: spline.closed,
        construction: spline.construction,
      });
    }
    for (const text of srcTexts) {
      preview.texts ??= [];
      preview.texts.push({
        contours: text.contours.map((loop) => loop.map((point) => shiftUv(point, du, dv))),
        ...(text.construction ? { construction: true } : {}),
      });
    }
  }

  return { preview, origin, axis1Info, axis2Info };
}

export function applySketchPatternRect(
  sketch: SketchRecord,
  entityIds: string[],
  params: PatternRectParams,
  ctx: EvalContext,
  patternId?: string,
): { params: SketchParams; createdIds: string[] } {
  const frame = computePatternAxisOffsets(sketch, entityIds, params, ctx);
  const sourceIds = originalSourceIds(sketch, entityIds);
  if (frame.offsets.length === 0 || sourceIds.length === 0) {
    return {
      params: {
        plane: sketch.plane,
        lines: sketch.lines,
        circles: sketch.circles,
        arcs: sketch.arcs,
        splines: sketch.splines,
        entities: sketch.entities,
        constraints: sketch.constraints,
        dimensions: sketch.dimensions,
        solved: sketch.solved,
        ...(sketch.placement ? { placement: sketch.placement } : {}),
        ...(sketch.outline.length ? { outline: sketch.outline } : {}),
        ...(sketch.patterns?.length ? { patterns: sketch.patterns } : {}),
        ...(sketch.texts?.length ? { texts: sketch.texts } : {}),
      },
      createdIds: [],
    };
  }
  const previous = patternId ? sketch.patterns?.find((item) => item.id === patternId) : undefined;
  const hasAxis1Points = Boolean(params.axis1Start && params.axis1End);
  const hasAxis2Points = Boolean(params.axis2Start && params.axis2End);
  const isPointsMode = params.mode === 'points' && (hasAxis1Points || hasAxis2Points);
  const resolveRef = (
    uv: [number, number] | null | undefined,
    explicit: SketchPatternAnchor | null | undefined,
  ): SketchPatternAnchor | undefined => {
    if (!uv) return undefined;
    if (explicit) return explicit;
    return findBetweenPointAnchor(sketch, uv, ctx, sourceIds, undefined, 1e-3);
  };
  const axis1StartRef =
    isPointsMode && hasAxis1Points ? resolveRef(params.axis1Start, params.axis1StartRef) : undefined;
  const axis1EndRef =
    isPointsMode && hasAxis1Points ? resolveRef(params.axis1End, params.axis1EndRef) : undefined;
  const axis2StartRef =
    isPointsMode && hasAxis2Points ? resolveRef(params.axis2Start, params.axis2StartRef) : undefined;
  const axis2EndRef =
    isPointsMode && hasAxis2Points ? resolveRef(params.axis2End, params.axis2EndRef) : undefined;
  const relation: SketchPatternRelation = {
    id: patternId ?? mintId('pat_'),
    kind: 'rect',
    sourceIds,
    count1: isPointsMode
      ? hasAxis1Points
        ? Math.max(1, Math.round(params.count1 || 1))
        : 1
      : frame.axes.count1,
    spacing1: frame.axes.spacing1,
    dir1: frame.axes.dir1,
    count2: isPointsMode
      ? hasAxis2Points
        ? Math.max(1, Math.round(params.count2 || 1))
        : 1
      : frame.axes.count2,
    spacing2: frame.axes.spacing2,
    dir2: frame.axes.dir2,
    ...(isPointsMode
      ? {
          rectMode: 'points' as const,
          ...(params.axis1Start && params.axis1End
            ? {
                axis1Start: params.axis1Start,
                axis1End: params.axis1End,
                ...(axis1StartRef ? { axis1StartRef } : {}),
                ...(axis1EndRef ? { axis1EndRef } : {}),
              }
            : {}),
          ...(params.axis2Start && params.axis2End
            ? {
                axis2Start: params.axis2Start,
                axis2End: params.axis2End,
                ...(axis2StartRef ? { axis2StartRef } : {}),
                ...(axis2EndRef ? { axis2EndRef } : {}),
              }
            : {}),
        }
      : {}),
    ...(previous?.brokenIds?.length ? { brokenIds: previous.brokenIds } : {}),
  };
  return commitPattern(sketch, relation, ctx);
}

export { circlePolygonPoints };
