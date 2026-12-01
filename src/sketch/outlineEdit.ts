/**
 * An outline loop stays the profile. Dimensions, constraints, fillets, chamfers,
 * and offsets address it by loop and vertex or segment index. They do not turn it into line ids.
 */
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm, toExpression, type ExpressionInput } from '../core/expressions/parameters';
import type { Expression } from '../core/document/types';

export interface OutlineSegmentRef {
  loop: number;
  segmentIndex: number;
}

export interface OutlineDimension {
  loop: number;
  kind: 'distance' | 'horizontalDistance' | 'verticalDistance';
  /** Vertex indexes on that loop. */
  a: number;
  b: number;
  expr: Expression;
}

export interface OutlineConstraint {
  loop: number;
  kind: 'horizontal' | 'vertical' | 'equal' | 'perpendicular' | 'parallel' | 'fix';
  segments: number[];
}

export interface OutlineOffset {
  loop: number;
  /** Omit to offset the whole loop. */
  segmentIndex?: number;
  distance: number;
}

export interface OutlineCorner {
  loop: number;
  /** The corner at the end of this segment: vertex (segmentIndex + 1). */
  segmentIndex: number;
  distance1: number;
  distance2?: number;
}

export interface OutlineState {
  /** The loop as created, before edits. Segment indexes always refer to this. */
  source: [number, number][][];
  dimensions: OutlineDimension[];
  constraints: OutlineConstraint[];
  offsets: OutlineOffset[];
  chamfers: OutlineCorner[];
  fillets: OutlineCorner[];
}

export function emptyOutlineState(source: [number, number][][]): OutlineState {
  return {
    source: source.map((loop) => loop.map((point) => [point[0], point[1]] as [number, number])),
    dimensions: [],
    constraints: [],
    offsets: [],
    chamfers: [],
    fillets: [],
  };
}

export function dimensionFromInput(
  loop: number,
  kind: OutlineDimension['kind'],
  a: number,
  b: number,
  expr: ExpressionInput,
): OutlineDimension {
  return { loop, kind, a, b, expr: toExpression(expr, 'length') };
}

function signedArea(points: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const next = points[(i + 1) % points.length];
    area += points[i][0] * next[1] - next[0] * points[i][1];
  }
  return area / 2;
}

function unit(x: number, y: number): [number, number] {
  const length = Math.hypot(x, y);
  if (length < 1e-9) return [0, 0];
  return [x / length, y / length];
}

function segmentEnd(count: number, segmentIndex: number): number {
  return (segmentIndex + 1) % count;
}

function applyConstraints(points: [number, number][], constraints: OutlineConstraint[], loop: number): void {
  const count = points.length;
  for (const constraint of constraints) {
    if (constraint.loop !== loop || constraint.segments.length === 0) continue;
    const index = constraint.segments[0];
    if (index < 0 || index >= count) continue;
    const end = segmentEnd(count, index);
    if (constraint.kind === 'horizontal') points[end][1] = points[index][1];
    if (constraint.kind === 'vertical') points[end][0] = points[index][0];
    if (constraint.kind === 'fix') {
      // The vertex stays where the dimension pass left it.
    }
    if (constraint.kind === 'equal' && constraint.segments.length > 1) {
      const other = constraint.segments[1];
      if (other < 0 || other >= count) continue;
      const otherEnd = segmentEnd(count, other);
      const length = Math.hypot(points[end][0] - points[index][0], points[end][1] - points[index][1]);
      const dir = unit(points[otherEnd][0] - points[other][0], points[otherEnd][1] - points[other][1]);
      points[otherEnd][0] = points[other][0] + dir[0] * length;
      points[otherEnd][1] = points[other][1] + dir[1] * length;
    }
    if ((constraint.kind === 'perpendicular' || constraint.kind === 'parallel') && constraint.segments.length > 1) {
      const other = constraint.segments[1];
      if (other < 0 || other >= count) continue;
      const otherEnd = segmentEnd(count, other);
      const base = unit(points[end][0] - points[index][0], points[end][1] - points[index][1]);
      const dir = constraint.kind === 'parallel' ? base : [-base[1], base[0]];
      const length = Math.hypot(points[otherEnd][0] - points[other][0], points[otherEnd][1] - points[other][1]) || 1;
      const sign =
        dir[0] * (points[otherEnd][0] - points[other][0]) + dir[1] * (points[otherEnd][1] - points[other][1]) < 0 ? -1 : 1;
      points[otherEnd][0] = points[other][0] + dir[0] * length * sign;
      points[otherEnd][1] = points[other][1] + dir[1] * length * sign;
    }
  }
}

function applyDimensions(
  points: [number, number][],
  dimensions: OutlineDimension[],
  loop: number,
  ctx: EvalContext,
): void {
  const count = points.length;
  for (const dimension of dimensions) {
    if (dimension.loop !== loop) continue;
    if (dimension.a < 0 || dimension.b < 0 || dimension.a >= count || dimension.b >= count) continue;
    const length = lengthMm(dimension.expr, ctx);
    const start = points[dimension.a];
    const end = points[dimension.b];
    if (dimension.kind === 'horizontalDistance') {
      const sign = Math.sign(end[0] - start[0]) || 1;
      end[0] = start[0] + sign * length;
    } else if (dimension.kind === 'verticalDistance') {
      const sign = Math.sign(end[1] - start[1]) || 1;
      end[1] = start[1] + sign * length;
    } else {
      const dir = unit(end[0] - start[0], end[1] - start[1]);
      const away = dir[0] === 0 && dir[1] === 0 ? [1, 0] : dir;
      end[0] = start[0] + away[0] * length;
      end[1] = start[1] + away[1] * length;
    }
  }
}

function offsetLine(points: [number, number][], index: number, distance: number, outward: number): {
  origin: [number, number];
  dir: [number, number];
} | null {
  const count = points.length;
  const end = segmentEnd(count, index);
  const dx = points[end][0] - points[index][0];
  const dy = points[end][1] - points[index][1];
  const dir = unit(dx, dy);
  if (dir[0] === 0 && dir[1] === 0) return null;
  const normal = unit(dy * outward, -dx * outward);
  return {
    origin: [points[index][0] + normal[0] * distance, points[index][1] + normal[1] * distance],
    dir,
  };
}

function lineIntersection(
  a: { origin: [number, number]; dir: [number, number] },
  b: { origin: [number, number]; dir: [number, number] },
): [number, number] | null {
  const cross = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
  if (Math.abs(cross) < 1e-8) return null;
  const dx = b.origin[0] - a.origin[0];
  const dy = b.origin[1] - a.origin[1];
  const t = (dx * b.dir[1] - dy * b.dir[0]) / cross;
  return [a.origin[0] + a.dir[0] * t, a.origin[1] + a.dir[1] * t];
}

function offsetLoop(points: [number, number][], distance: number, segmentIndex?: number): [number, number][] {
  const count = points.length;
  const area = signedArea(points);
  const outward = area >= 0 ? 1 : -1;
  if (segmentIndex !== undefined) {
    const next = points.map((point) => [point[0], point[1]] as [number, number]);
    if (segmentIndex < 0 || segmentIndex >= count) return next;
    const line = offsetLine(points, segmentIndex, distance, outward);
    if (!line) return next;
    const end = segmentEnd(count, segmentIndex);
    const shift: [number, number] = [line.origin[0] - points[segmentIndex][0], line.origin[1] - points[segmentIndex][1]];
    next[segmentIndex][0] += shift[0];
    next[segmentIndex][1] += shift[1];
    next[end][0] += shift[0];
    next[end][1] += shift[1];
    return next;
  }
  const lines = points.map((_, index) => offsetLine(points, index, distance, outward));
  return points.map((point, index) => {
    const previous = lines[(index - 1 + count) % count];
    const current = lines[index];
    if (!previous || !current) return [point[0], point[1]] as [number, number];
    return lineIntersection(previous, current) ?? [point[0], point[1]];
  });
}

function replaceCorner(
  points: [number, number][],
  vertex: number,
  inserted: [number, number][],
): [number, number][] {
  const count = points.length;
  const index = ((vertex % count) + count) % count;
  const out: [number, number][] = [];
  for (let i = 0; i < count; i += 1) {
    if (i === index) out.push(...inserted);
    else out.push(points[i]);
  }
  return out;
}

function cornerVectors(points: [number, number][], vertex: number): {
  previous: [number, number];
  next: [number, number];
  length1: number;
  length2: number;
} | null {
  const count = points.length;
  if (count < 3) return null;
  const index = ((vertex % count) + count) % count;
  const prev = points[(index - 1 + count) % count];
  const current = points[index];
  const next = points[(index + 1) % count];
  const length1 = Math.hypot(prev[0] - current[0], prev[1] - current[1]);
  const length2 = Math.hypot(next[0] - current[0], next[1] - current[1]);
  if (length1 < 1e-6 || length2 < 1e-6) return null;
  return {
    previous: unit(prev[0] - current[0], prev[1] - current[1]),
    next: unit(next[0] - current[0], next[1] - current[1]),
    length1,
    length2,
  };
}

export function chamferCorner(points: [number, number][], vertex: number, distance1: number, distance2: number): [number, number][] | null {
  const arms = cornerVectors(points, vertex);
  if (!arms || distance1 <= 0 || distance2 <= 0) return null;
  if (distance1 >= arms.length1 - 1e-4 || distance2 >= arms.length2 - 1e-4) return null;
  const count = points.length;
  const index = ((vertex % count) + count) % count;
  const current = points[index];
  const a: [number, number] = [current[0] + arms.previous[0] * distance1, current[1] + arms.previous[1] * distance1];
  const b: [number, number] = [current[0] + arms.next[0] * distance2, current[1] + arms.next[1] * distance2];
  return replaceCorner(points, vertex, [a, b]);
}

export function filletCorner(points: [number, number][], vertex: number, radius: number): [number, number][] | null {
  const arms = cornerVectors(points, vertex);
  if (!arms || radius <= 0) return null;
  const dot = Math.min(1, Math.max(-1, arms.previous[0] * arms.next[0] + arms.previous[1] * arms.next[1]));
  const turn = Math.acos(dot);
  if (turn < 1e-3 || Math.abs(Math.PI - turn) < 1e-3) return null;
  const trim = radius / Math.tan(turn / 2);
  if (trim >= arms.length1 - 1e-4 || trim >= arms.length2 - 1e-4) return null;
  const count = points.length;
  const index = ((vertex % count) + count) % count;
  const current = points[index];
  const a: [number, number] = [current[0] + arms.previous[0] * trim, current[1] + arms.previous[1] * trim];
  const b: [number, number] = [current[0] + arms.next[0] * trim, current[1] + arms.next[1] * trim];
  const bisector = unit(arms.previous[0] + arms.next[0], arms.previous[1] + arms.next[1]);
  const centerDist = radius / Math.sin(turn / 2);
  const center: [number, number] = [current[0] + bisector[0] * centerDist, current[1] + bisector[1] * centerDist];
  const start = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const end = Math.atan2(b[1] - center[1], b[0] - center[0]);
  let sweep = end - start;
  while (sweep <= -Math.PI) sweep += Math.PI * 2;
  while (sweep > Math.PI) sweep -= Math.PI * 2;
  const steps = 4;
  const arc: [number, number][] = [a];
  for (let step = 1; step < steps; step += 1) {
    const angle = start + (sweep * step) / steps;
    arc.push([center[0] + Math.cos(angle) * radius, center[1] + Math.sin(angle) * radius]);
  }
  arc.push(b);
  return replaceCorner(points, vertex, arc);
}

function applyCorners(points: [number, number][], state: OutlineState, loop: number): [number, number][] {
  let current = points;
  let shift = 0;
  const ordered = [
    ...state.chamfers.filter((corner) => corner.loop === loop).map((corner) => ({ ...corner, kind: 'chamfer' as const })),
    ...state.fillets.filter((corner) => corner.loop === loop).map((corner) => ({ ...corner, kind: 'fillet' as const })),
  ].sort((a, b) => a.segmentIndex - b.segmentIndex || (a.kind === 'chamfer' ? -1 : 1));
  for (const corner of ordered) {
    const vertex = segmentEnd(points.length, corner.segmentIndex) + shift;
    const next =
      corner.kind === 'chamfer'
        ? chamferCorner(current, vertex, corner.distance1, corner.distance2 ?? corner.distance1)
        : filletCorner(current, vertex, corner.distance1);
    if (!next) {
      throw new Error(
        `Could not ${corner.kind} loop ${loop} at segment ${corner.segmentIndex}. The distance does not fit that corner.`,
      );
    }
    shift += next.length - current.length;
    current = next;
  }
  return current;
}

/** Rebuild the extrusion outline from the stored source and its edits. */
export function resolveOutline(state: OutlineState, ctx: EvalContext = { variables: {} }): [number, number][][] {
  return state.source.map((source, loop) => {
    let points = source.map((point) => [point[0], point[1]] as [number, number]);
    applyConstraints(points, state.constraints, loop);
    applyDimensions(points, state.dimensions, loop, ctx);
    for (const offset of state.offsets) {
      if (offset.loop !== loop) continue;
      points = offsetLoop(points, offset.distance, offset.segmentIndex);
    }
    points = applyCorners(points, state, loop);
    return points;
  });
}

export function reflectPoint(point: [number, number], a: [number, number], b: [number, number]): [number, number] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = dx * dx + dy * dy;
  if (length < 1e-9) return [point[0], point[1]];
  const t = ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length;
  const foot: [number, number] = [a[0] + t * dx, a[1] + t * dy];
  return [foot[0] * 2 - point[0], foot[1] * 2 - point[1]];
}

export function segmentOf(loop: [number, number][], segmentIndex: number): [[number, number], [number, number]] | null {
  if (segmentIndex < 0 || segmentIndex >= loop.length) return null;
  return [loop[segmentIndex], loop[segmentEnd(loop.length, segmentIndex)]];
}
