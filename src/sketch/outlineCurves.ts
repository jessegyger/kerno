import { arcPolygonPoints } from './arc';
import { circlePolygonPoints } from './circle';

/** Exact analytic 2D boundary curve of a projected solid face, in sketch UV coordinates. */
export type SketchOutlineCurve =
  | { kind: 'line'; a: [number, number]; b: [number, number] }
  | { kind: 'circle'; center: [number, number]; radius: number }
  | {
      kind: 'arc';
      start: [number, number];
      mid: [number, number];
      end: [number, number];
      center: [number, number];
      radius: number;
    }
  | { kind: 'polyline'; points: [number, number][]; closed?: boolean };

const CIRCLE_POLY_SEGMENTS = 64;

function samePt(a: [number, number], b: [number, number], eps = 1e-5): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= eps;
}

/**
 * Derive a clean, uniform Float64 polygon loop from exact analytic B-Rep outline curves.
 * Keeps every polygon-based consumer (offset, pattern, trim, outlineEdit, legacy fallback)
 * working with exact Float64 coordinates instead of display-mesh triangles.
 */
export function outlineLoopFromCurves(curves: readonly SketchOutlineCurve[]): [number, number][] {
  if (curves.length === 0) return [];
  if (curves.length === 1) {
    const only = curves[0]!;
    if (only.kind === 'circle') {
      return circlePolygonPoints(only.center, only.radius, CIRCLE_POLY_SEGMENTS);
    }
    if (only.kind === 'polyline') {
      return only.points.map(([u, v]) => [u, v] as [number, number]);
    }
  }
  const pts: [number, number][] = [];
  const pushPt = (p: [number, number]) => {
    if (pts.length === 0 || !samePt(pts[pts.length - 1]!, p, 1e-5)) {
      pts.push([p[0], p[1]]);
    }
  };
  for (const c of curves) {
    if (c.kind === 'line') {
      pushPt(c.a);
      pushPt(c.b);
    } else if (c.kind === 'arc') {
      const poly = arcPolygonPoints(c.start, c.end, c.mid, CIRCLE_POLY_SEGMENTS);
      for (const p of poly) pushPt(p);
    } else if (c.kind === 'circle') {
      const poly = circlePolygonPoints(c.center, c.radius, CIRCLE_POLY_SEGMENTS);
      for (const p of poly) pushPt(p);
    } else if (c.kind === 'polyline') {
      for (const p of c.points) pushPt(p);
    }
  }
  if (pts.length >= 2 && samePt(pts[0]!, pts[pts.length - 1]!, 1e-4)) {
    pts.pop();
  }
  return pts;
}

export function outlineLoopsFromCurves(curveLoops: readonly SketchOutlineCurve[][]): [number, number][][] {
  const out: [number, number][][] = [];
  for (const loop of curveLoops) {
    const pts = outlineLoopFromCurves(loop);
    if (pts.length >= 3) out.push(pts);
  }
  return out;
}

export function shiftOutlineCurves(
  curveLoops: readonly SketchOutlineCurve[][],
  du: number,
  dv: number,
): SketchOutlineCurve[][] {
  if (Math.abs(du) <= 1e-9 && Math.abs(dv) <= 1e-9) {
    return curveLoops.map((loop) => loop.slice());
  }
  const s = (p: [number, number]): [number, number] => [p[0] + du, p[1] + dv];
  return curveLoops.map((loop) =>
    loop.map((c): SketchOutlineCurve => {
      if (c.kind === 'line') return { kind: 'line', a: s(c.a), b: s(c.b) };
      if (c.kind === 'circle') return { kind: 'circle', center: s(c.center), radius: c.radius };
      if (c.kind === 'arc') {
        return {
          kind: 'arc',
          start: s(c.start),
          mid: s(c.mid),
          end: s(c.end),
          center: s(c.center),
          radius: c.radius,
        };
      }
      return {
        kind: 'polyline',
        points: c.points.map(s),
        ...(c.closed ? { closed: true } : {}),
      };
    }),
  );
}

function isPt2(v: unknown): v is [number, number] {
  return Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number';
}

export function readOutlineCurves(value: unknown): SketchOutlineCurve[][] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const loops: SketchOutlineCurve[][] = [];
  for (const rawLoop of value) {
    if (!Array.isArray(rawLoop) || rawLoop.length === 0) continue;
    const curves: SketchOutlineCurve[] = [];
    for (const raw of rawLoop) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      if (item.kind === 'line' && isPt2(item.a) && isPt2(item.b)) {
        curves.push({ kind: 'line', a: [item.a[0], item.a[1]], b: [item.b[0], item.b[1]] });
      } else if (
        item.kind === 'circle' &&
        isPt2(item.center) &&
        typeof item.radius === 'number' &&
        Number.isFinite(item.radius) &&
        item.radius > 1e-6
      ) {
        curves.push({
          kind: 'circle',
          center: [item.center[0], item.center[1]],
          radius: item.radius,
        });
      } else if (
        item.kind === 'arc' &&
        isPt2(item.start) &&
        isPt2(item.mid) &&
        isPt2(item.end) &&
        isPt2(item.center) &&
        typeof item.radius === 'number' &&
        Number.isFinite(item.radius) &&
        item.radius > 1e-6
      ) {
        curves.push({
          kind: 'arc',
          start: [item.start[0], item.start[1]],
          mid: [item.mid[0], item.mid[1]],
          end: [item.end[0], item.end[1]],
          center: [item.center[0], item.center[1]],
          radius: item.radius,
        });
      } else if (item.kind === 'polyline' && Array.isArray(item.points)) {
        const pts: [number, number][] = [];
        for (const p of item.points) {
          if (isPt2(p)) pts.push([p[0], p[1]]);
        }
        if (pts.length >= 2) {
          curves.push({
            kind: 'polyline',
            points: pts,
            ...(item.closed ? { closed: true } : {}),
          });
        }
      }
    }
    if (curves.length > 0) loops.push(curves);
  }
  return loops.length > 0 ? loops : undefined;
}
