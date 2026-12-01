import { mintId } from '../core/document/edit';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm } from '../core/expressions/parameters';
import { arcPolygonPoints } from './arc';
import { circlePolygonPoints } from './circle';
import {
  lineUv,
  SketchArc,
  SketchCircle,
  SketchLine,
  SketchParams,
  SketchRecord,
  SketchSpline,
} from './model';
import type { SketchPatternRelation } from './model';
import { commitPattern, originalSourceIds } from './patternRelation';
import { computePatternSelectionOrigin } from './patternRect';
import type { SketchMovePreview } from './sketchMove';

export type PatternCircType = 'full' | 'partial' | 'symmetric';
export type PatternCircPick = 'objects' | 'center';

export interface PatternCircParams {
  center: [number, number];
  count: number;
  type: PatternCircType;
  angle: number;
  flip?: boolean;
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

export function rotateUvAround(
  uv: [number, number],
  center: [number, number],
  rad: number,
): [number, number] {
  const dx = uv[0] - center[0];
  const dy = uv[1] - center[1];
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    round6(center[0] + dx * c - dy * s),
    round6(center[1] + dx * s + dy * c),
  ];
}

/**
 * Computes copy rotation angles in radians relative to the original (0 rad).
 */
export function computePatternCircAngles(
  count: number,
  type: PatternCircType,
  angleDeg: number,
  flip = false,
): number[] {
  const c = Math.max(1, Math.min(100, Math.round(count || 1)));
  if (c < 2) return [];
  const dir = flip ? -1 : 1;

  if (type === 'full') {
    const step = (dir * (Math.PI * 2)) / c;
    const out: number[] = [];
    for (let k = 1; k < c; k += 1) {
      out.push(k * step);
    }
    return out;
  }

  const sweepDeg = Number.isFinite(angleDeg) ? angleDeg : 0;
  const totalRad = (dir * sweepDeg * Math.PI) / 180;
  if (Math.abs(totalRad) < 1e-6) return [];

  if (type === 'partial') {
    const step = totalRad / (c - 1);
    const out: number[] = [];
    for (let k = 1; k < c; k += 1) {
      out.push(k * step);
    }
    return out;
  }

  // Symmetric: distribute copies symmetrically on both sides of the original.
  const step = totalRad / (c - 1);
  const out: number[] = [];
  for (let idx = 0; idx < c - 1; idx += 1) {
    const ring = Math.floor(idx / 2) + 1;
    const sign = idx % 2 === 0 ? 1 : -1;
    out.push(sign * ring * step);
  }
  return out;
}

export function computePatternCircPreview(
  sketch: SketchRecord,
  entityIds: string[],
  params: PatternCircParams,
  ctx: EvalContext,
): {
  preview: SketchMovePreview;
  selectionOrigin: [number, number];
  angles: number[];
} {
  const selectionOrigin = computePatternSelectionOrigin(sketch, entityIds, ctx);
  const angles = computePatternCircAngles(
    params.count,
    params.type,
    params.angle,
    Boolean(params.flip),
  );
  const preview: SketchMovePreview = {
    lines: [],
    circles: [],
    arcs: [],
    splines: [],
  };
  if (entityIds.length === 0 || angles.length === 0) {
    return { preview, selectionOrigin, angles };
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

  for (const rad of angles) {
    for (const { line, pts } of srcLines) {
      preview.lines.push({
        start: rotateUvAround(pts[0], params.center, rad),
        end: rotateUvAround(pts[1], params.center, rad),
        construction: line.construction,
      });
    }
    for (const { circle, geo } of srcCircles) {
      preview.circles.push({
        center: rotateUvAround(geo.center, params.center, rad),
        radius: geo.radius,
        construction: circle.construction,
      });
    }
    for (const { arc, geo } of srcArcs) {
      preview.arcs.push({
        start: rotateUvAround(geo.start, params.center, rad),
        end: rotateUvAround(geo.end, params.center, rad),
        mid: rotateUvAround(geo.mid, params.center, rad),
        construction: arc.construction,
      });
    }
    for (const { spline, pts } of srcSplines) {
      preview.splines.push({
        points: pts.map((p) => rotateUvAround(p, params.center, rad)),
        closed: spline.closed,
        construction: spline.construction,
      });
    }
    for (const text of srcTexts) {
      preview.texts ??= [];
      preview.texts.push({
        contours: text.contours.map((loop) => loop.map((point) => rotateUvAround(point, params.center, rad))),
        ...(text.construction ? { construction: true } : {}),
      });
    }
  }

  return { preview, selectionOrigin, angles };
}

export function applySketchPatternCirc(
  sketch: SketchRecord,
  entityIds: string[],
  params: PatternCircParams,
  ctx: EvalContext,
  patternId?: string,
): { params: SketchParams; createdIds: string[] } {
  const sourceIds = originalSourceIds(sketch, entityIds);
  const angles = computePatternCircAngles(params.count, params.type, params.angle, Boolean(params.flip));
  if (angles.length === 0 || sourceIds.length === 0) {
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
  const relation: SketchPatternRelation = {
    id: patternId ?? mintId('pat_'),
    kind: 'circ',
    sourceIds,
    count: Math.max(1, Math.min(100, Math.round(params.count || 1))),
    angle: params.angle,
    center: params.center,
    circType: params.type,
    ...(params.flip ? { flip: true } : {}),
    ...(previous?.brokenIds?.length ? { brokenIds: previous.brokenIds } : {}),
  };
  return commitPattern(sketch, relation, ctx);
}

export { arcPolygonPoints, circlePolygonPoints };
