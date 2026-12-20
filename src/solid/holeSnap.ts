/**
 * Where a hole can land while it is dragged.
 * A point, a sketch point, a point along a sketch, or a line midpoint.
 * The nearest one inside the magnet wins. A point beats a spot along a line.
 */
import type { DocumentModel } from '../core/document/types';
import { sketchById } from '../sketch/model';
import { fromPlaneUv } from '../viewport/planes';

export type HoleSnapKind = 'point' | 'sketchPoint' | 'midpoint' | 'center' | 'onSketch';

export interface HoleSnapPoint {
  at: [number, number, number];
  kind: Exclude<HoleSnapKind, 'onSketch'>;
}

export interface HoleSnapSegment {
  a: [number, number, number];
  b: [number, number, number];
}

export interface HoleSnapHit {
  at: [number, number, number];
  kind: HoleSnapKind;
}

function dist(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function closestOnSegment(
  point: [number, number, number],
  segment: HoleSnapSegment,
): [number, number, number] {
  const ab = [segment.b[0] - segment.a[0], segment.b[1] - segment.a[1], segment.b[2] - segment.a[2]];
  const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  if (len2 < 1e-12) return [segment.a[0], segment.a[1], segment.a[2]];
  const ap = [point[0] - segment.a[0], point[1] - segment.a[1], point[2] - segment.a[2]];
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / len2));
  return [segment.a[0] + ab[0] * t, segment.a[1] + ab[1] * t, segment.a[2] + ab[2] * t];
}

/** Snap `candidate` to the nearest hole target within `maxDist` millimetres. */
export function snapHolePoint(
  candidate: [number, number, number],
  points: HoleSnapPoint[],
  segments: HoleSnapSegment[],
  maxDist: number,
): HoleSnapHit | null {
  let best: HoleSnapHit | null = null;
  let bestDist = maxDist;
  for (const point of points) {
    const d = dist(candidate, point.at);
    if (d <= bestDist) {
      bestDist = d;
      best = { at: [point.at[0], point.at[1], point.at[2]], kind: point.kind };
    }
  }
  if (best) return best;
  for (const segment of segments) {
    const at = closestOnSegment(candidate, segment);
    const d = dist(candidate, at);
    if (d <= bestDist) {
      bestDist = d;
      best = { at, kind: 'onSketch' };
    }
  }
  return best;
}

/** Keep a dragged point on an axis through `origin`, then snap along that line. */
export function snapHoleAlongAxis(
  candidate: [number, number, number],
  origin: [number, number, number],
  axis: [number, number, number],
  points: HoleSnapPoint[],
  segments: HoleSnapSegment[],
  maxDist: number,
): HoleSnapHit {
  const len = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const dir: [number, number, number] = [axis[0] / len, axis[1] / len, axis[2] / len];
  const delta: [number, number, number] = [
    candidate[0] - origin[0],
    candidate[1] - origin[1],
    candidate[2] - origin[2],
  ];
  const travel = delta[0] * dir[0] + delta[1] * dir[1] + delta[2] * dir[2];
  const onAxis: [number, number, number] = [
    origin[0] + dir[0] * travel,
    origin[1] + dir[1] * travel,
    origin[2] + dir[2] * travel,
  ];
  const hit = snapHolePoint(onAxis, points, segments, maxDist);
  return hit ?? { at: onAxis, kind: 'point' };
}

function uvOf(sketch: NonNullable<ReturnType<typeof sketchById>>, id: string): [number, number] | null {
  const solved = sketch.solved[id];
  if (solved && solved.length >= 2) return [solved[0], solved[1]];
  const entity = sketch.entities[id];
  if (entity?.kind === 'point') return [entity.x, entity.y];
  return null;
}

/** Sketch points, line ends, midpoints, and the lines a hole can slide along. */
export function collectSketchHoleSnaps(doc: DocumentModel): { points: HoleSnapPoint[]; segments: HoleSnapSegment[] } {
  const points: HoleSnapPoint[] = [];
  const segments: HoleSnapSegment[] = [];
  for (const feature of doc.features) {
    if (feature.type !== 'sketch') continue;
    const sketch = sketchById(doc, feature.id);
    if (!sketch) continue;
    const world = (uv: [number, number]): [number, number, number] => {
      const at = fromPlaneUv(uv, sketch.plane, sketch.placement);
      return [at.x, at.y, at.z];
    };
    for (const entity of Object.values(sketch.entities)) {
      if (entity.kind === 'point' && !entity.ownerId) {
        const uv = uvOf(sketch, entity.id);
        if (uv) points.push({ at: world(uv), kind: 'sketchPoint' });
      }
      if (entity.kind !== 'line') continue;
      const a = uvOf(sketch, entity.p1);
      const b = uvOf(sketch, entity.p2);
      if (!a || !b) continue;
      const aw = world(a);
      const bw = world(b);
      points.push({ at: aw, kind: 'point' });
      points.push({ at: bw, kind: 'point' });
      points.push({
        at: [(aw[0] + bw[0]) / 2, (aw[1] + bw[1]) / 2, (aw[2] + bw[2]) / 2],
        kind: 'midpoint',
      });
      segments.push({ a: aw, b: bw });
    }
  }
  return { points, segments };
}
