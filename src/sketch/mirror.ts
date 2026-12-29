import { mintId } from '../core/document/edit';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm, toExpression } from '../core/expressions/parameters';
import { arcPolygonPoints } from './arc';
import type { SketchConstraint } from './constraints';
import {
  lineUv,
  type SketchArc,
  type SketchCircle,
  type SketchLine,
  type SketchRecord,
  type SketchSpline,
} from './model';
import { sampleSplinePoints } from './spline';
import type { ProjectedEdgeGeom } from './projectEdge';

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

/** Reflect a 2D point across the infinite line passing through `a` and `b`. */
export function reflectPoint2D(
  p: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number],
): [number, number] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return [p[0], p[1]];
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq;
  const cx = a[0] + t * dx;
  const cy = a[1] + t * dy;
  return [2 * cx - p[0], 2 * cy - p[1]];
}

function lineEndpoints(
  line: SketchLine,
  solved: Record<string, number[]> | undefined,
  ctx: EvalContext,
): { start: [number, number]; end: [number, number] } {
  const s = solved?.[line.id];
  if (s && s.length >= 4) {
    return { start: [s[0], s[1]], end: [s[2], s[3]] };
  }
  return lineUv(line, ctx);
}

function circleGeometry(
  circle: SketchCircle,
  solved: Record<string, number[]> | undefined,
  ctx: EvalContext,
): { center: [number, number]; radius: number } {
  const s = solved?.[circle.id];
  if (s && s.length >= 3) {
    return { center: [s[0], s[1]], radius: s[2] };
  }
  return {
    center: [circle.center[0], circle.center[1]],
    radius: lengthMm(circle.radius, ctx),
  };
}

function arcPoints(
  arc: SketchArc,
  solved: Record<string, number[]> | undefined,
): { start: [number, number]; end: [number, number]; mid: [number, number] } {
  const p1 = arc.p1 ? solved?.[arc.p1] : undefined;
  const p2 = arc.p2 ? solved?.[arc.p2] : undefined;
  return {
    start: p1 && p1.length >= 2 ? [p1[0], p1[1]] : [arc.start[0], arc.start[1]],
    end: p2 && p2.length >= 2 ? [p2[0], p2[1]] : [arc.end[0], arc.end[1]],
    mid: [arc.mid[0], arc.mid[1]],
  };
}

/** Compute new mirrored sketch entities and symmetric constraints across `axisLineId`, leaving originals untouched. */
export function mirrorSketchEntities(
  sketch: SketchRecord,
  entityIds: readonly string[],
  axisLineId: string,
  ctx: EvalContext,
): {
  lines: SketchLine[];
  circles: SketchCircle[];
  arcs: SketchArc[];
  splines: SketchSpline[];
  constraints: SketchConstraint[];
} | null {
  const axisLine = sketch.lines.find((line) => line.id === axisLineId);
  if (!axisLine) return null;

  const { start: axA, end: axB } = lineEndpoints(axisLine, sketch.solved, ctx);
  if (Math.hypot(axB[0] - axA[0], axB[1] - axA[1]) < 1e-6) return null;

  const selected = new Set(entityIds);
  selected.delete(axisLineId);
  if (selected.size === 0) return { lines: [], circles: [], arcs: [], splines: [], constraints: [] };

  const lines: SketchLine[] = [];
  const circles: SketchCircle[] = [];
  const arcs: SketchArc[] = [];
  const splines: SketchSpline[] = [];
  const constraints: SketchConstraint[] = [];

  for (const line of sketch.lines) {
    if (!selected.has(line.id)) continue;
    const { start, end } = lineEndpoints(line, sketch.solved, ctx);
    const rStart = reflectPoint2D(start, axA, axB);
    const rEnd = reflectPoint2D(end, axA, axB);
    const dx = rEnd[0] - rStart[0];
    const dy = rEnd[1] - rStart[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const angDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    const newId = mintId('line_');
    lines.push({
      id: newId,
      start: [round6(rStart[0]), round6(rStart[1])],
      length: toExpression(`${round6(len)} mm`, 'length'),
      angle: toExpression(`${round6(angDeg)} deg`, 'angle'),
      ...(line.construction ? { construction: true } : {}),
    });
    constraints.push({
      id: mintId('con_'),
      kind: 'symmetric',
      refs: [line.id, newId, axisLineId],
    });
  }

  for (const circle of sketch.circles) {
    if (!selected.has(circle.id)) continue;
    const { center, radius } = circleGeometry(circle, sketch.solved, ctx);
    if (radius < 1e-6) continue;
    const rCenter = reflectPoint2D(center, axA, axB);
    const newId = mintId('cir_');
    circles.push({
      id: newId,
      center: [round6(rCenter[0]), round6(rCenter[1])],
      radius: toExpression(`${round6(radius)} mm`, 'length'),
      ...(circle.construction ? { construction: true } : {}),
    });
    constraints.push({
      id: mintId('con_'),
      kind: 'symmetric',
      refs: [circle.id, newId, axisLineId],
    });
  }

  for (const arc of sketch.arcs) {
    if (!selected.has(arc.id)) continue;
    const { start, end, mid } = arcPoints(arc, sketch.solved);
    const rStart = reflectPoint2D(start, axA, axB);
    const rEnd = reflectPoint2D(end, axA, axB);
    const rMid = reflectPoint2D(mid, axA, axB);
    const newId = mintId('arc_');
    arcs.push({
      id: newId,
      start: [round6(rStart[0]), round6(rStart[1])],
      end: [round6(rEnd[0]), round6(rEnd[1])],
      mid: [round6(rMid[0]), round6(rMid[1])],
      ...(arc.construction ? { construction: true } : {}),
    });
    constraints.push({
      id: mintId('con_'),
      kind: 'symmetric',
      refs: [arc.id, newId, axisLineId],
    });
  }

  for (const spline of sketch.splines) {
    if (!selected.has(spline.id)) continue;
    const rPoints = spline.points.map((pt) => {
      const rp = reflectPoint2D(pt, axA, axB);
      return [round6(rp[0]), round6(rp[1])] as [number, number];
    });
    const newId = mintId('sp_');
    splines.push({
      id: newId,
      points: rPoints,
      ...(spline.closed ? { closed: true } : {}),
      ...(spline.construction ? { construction: true } : {}),
    });
  }

  return { lines, circles, arcs, splines, constraints };
}

export type MirrorPreviewShape =
  | { kind: 'line'; a: [number, number]; b: [number, number] }
  | { kind: 'circle'; center: [number, number]; radius: number }
  | { kind: 'arc'; center: [number, number]; radius: number; startAng: number; endAng: number }
  | { kind: 'polyline'; points: [number, number][] };

/** Compute lightweight 2D preview shapes for the viewport while Mirror is active. */
export function computeMirrorPreview(
  sketch: SketchRecord,
  entityIds: readonly string[],
  axisLineId: string | null,
  ctx: EvalContext,
  extraSolidEdges?: readonly { geom: ProjectedEdgeGeom }[],
  solidAxis?: { a: [number, number]; b: [number, number] } | null,
): MirrorPreviewShape[] {
  let axA: [number, number];
  let axB: [number, number];
  if (axisLineId) {
    const axisLine = sketch.lines.find((line) => line.id === axisLineId);
    if (!axisLine) return [];
    const ends = lineEndpoints(axisLine, sketch.solved, ctx);
    axA = ends.start;
    axB = ends.end;
  } else if (solidAxis) {
    axA = solidAxis.a;
    axB = solidAxis.b;
  } else {
    return [];
  }
  if (Math.hypot(axB[0] - axA[0], axB[1] - axA[1]) < 1e-6) return [];

  const selected = new Set(entityIds);
  if (axisLineId) selected.delete(axisLineId);
  const solidList = extraSolidEdges ?? [];
  if (selected.size === 0 && solidList.length === 0) return [];

  const out: MirrorPreviewShape[] = [];

  for (const line of sketch.lines) {
    if (!selected.has(line.id)) continue;
    const { start, end } = lineEndpoints(line, sketch.solved, ctx);
    out.push({
      kind: 'line',
      a: reflectPoint2D(start, axA, axB),
      b: reflectPoint2D(end, axA, axB),
    });
  }

  for (const circle of sketch.circles) {
    if (!selected.has(circle.id)) continue;
    const { center, radius } = circleGeometry(circle, sketch.solved, ctx);
    if (radius < 1e-6) continue;
    out.push({
      kind: 'circle',
      center: reflectPoint2D(center, axA, axB),
      radius,
    });
  }

  for (const arc of sketch.arcs) {
    if (!selected.has(arc.id)) continue;
    const { start, end, mid } = arcPoints(arc, sketch.solved);
    const rStart = reflectPoint2D(start, axA, axB);
    const rEnd = reflectPoint2D(end, axA, axB);
    const rMid = reflectPoint2D(mid, axA, axB);
    const pts = arcPolygonPoints(rStart, rEnd, rMid, 36);
    if (pts.length >= 2) {
      out.push({ kind: 'polyline', points: pts });
    } else {
      out.push({ kind: 'line', a: rStart, b: rEnd });
    }
  }

  for (const spline of sketch.splines) {
    if (!selected.has(spline.id)) continue;
    const rPoints = spline.points.map((pt) => reflectPoint2D(pt, axA, axB));
    const poly = sampleSplinePoints(rPoints, Boolean(spline.closed), 16);
    if (poly.length >= 2) {
      out.push({ kind: 'polyline', points: poly });
    }
  }

  for (const solid of solidList) {
    const g = solid.geom;
    if (g.kind === 'line') {
      out.push({
        kind: 'line',
        a: reflectPoint2D(g.a, axA, axB),
        b: reflectPoint2D(g.b, axA, axB),
      });
    } else if (g.kind === 'circle') {
      if (g.radius >= 1e-6) {
        out.push({
          kind: 'circle',
          center: reflectPoint2D(g.center, axA, axB),
          radius: g.radius,
        });
      }
    } else if (g.kind === 'arc') {
      const rStart = reflectPoint2D(g.start, axA, axB);
      const rEnd = reflectPoint2D(g.end, axA, axB);
      const rMid = reflectPoint2D(g.mid, axA, axB);
      const pts = arcPolygonPoints(rStart, rEnd, rMid, 36);
      if (pts.length >= 2) {
        out.push({ kind: 'polyline', points: pts });
      } else {
        out.push({ kind: 'line', a: rStart, b: rEnd });
      }
    }
  }

  return out;
}
