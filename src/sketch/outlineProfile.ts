/**
 * An outline becomes the same geometry the sketch tools would draw.
 * An axis-aligned rectangle is the rectangle tool: four lines, horizontal and
 * vertical constraints, coincident corners, and two driving dimensions (width
 * and height). Anything else is one line per edge. A face-border sketch keeps
 * its outline.
 */
import type { DocumentModel, Expression, FeatureNode } from '../core/document/types';
import { mintId } from '../core/document/edit';
import { lengthMm, parameterContext, toExpression } from '../core/expressions/parameters';
import type { EvalContext } from '../core/expressions/evaluator';
import type { OutlineDimension } from './outlineEdit';
import { outlineEdgeId } from './loops';
import { readSketch, type SketchLine, type SketchParams } from './model';
import type { SketchConstraint, SketchDimension } from './constraints';

const AXIS = 1e-3;

export interface OutlineGeometry {
  lines: SketchLine[];
  constraints: Record<string, SketchConstraint>;
  dimensions: Record<string, SketchDimension>;
  /** Line ids of each closed profile, in outline order. */
  lineLoops: string[][];
  /** `face:sketch:loop:point` from the outline this geometry replaced. */
  edgeMap: Record<string, string>;
}

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function mm(n: number): Expression {
  return toExpression(`${round6(Math.abs(n))} mm`, 'length');
}

function deg(n: number): Expression {
  return toExpression(`${round6(n)} deg`, 'angle');
}

/** Drop a repeated closing point so each vertex is a corner. */
function openLoop(points: [number, number][]): [number, number][] {
  if (points.length > 3) {
    const first = points[0];
    const last = points[points.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < AXIS) return points.slice(0, -1);
  }
  return points;
}

function nearly(a: number, b: number): boolean {
  return Math.abs(a - b) <= AXIS;
}

function samePoint(a: [number, number], b: [number, number]): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= AXIS;
}

interface Segment {
  start: [number, number];
  end: [number, number];
  length: number;
  angle: number;
}

function segment(start: [number, number], end: [number, number]): Segment | null {
  const du = end[0] - start[0];
  const dv = end[1] - start[1];
  const length = Math.hypot(du, dv);
  if (length < AXIS) return null;
  return {
    start: [round6(start[0]), round6(start[1])],
    end: [round6(end[0]), round6(end[1])],
    length,
    angle: (Math.atan2(dv, du) * 180) / Math.PI,
  };
}

function axisAlignedRectangle(points: [number, number][]): { width: number; height: number; corners: [number, number][] } | null {
  if (points.length !== 4) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point[0]);
    minY = Math.min(minY, point[1]);
    maxX = Math.max(maxX, point[0]);
    maxY = Math.max(maxY, point[1]);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  if (width < AXIS || height < AXIS) return null;
  const corners: [number, number][] = [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ];
  for (const corner of corners) {
    if (!points.some((point) => samePoint(point, corner))) return null;
  }
  for (let i = 0; i < points.length; i += 1) {
    const edge = segment(points[i], points[(i + 1) % points.length]);
    if (!edge) return null;
    const horizontal = nearly(edge.start[1], edge.end[1]);
    const vertical = nearly(edge.start[0], edge.end[0]);
    if (horizontal === vertical) return null;
  }
  return { width, height, corners };
}

/**
 * A size the caller named on this loop. Width is a horizontal distance.
 * Height is a vertical distance. A plain distance follows the edge it names.
 */
function exprForAxis(
  dimensions: OutlineDimension[],
  loop: number,
  points: [number, number][],
  axis: 'x' | 'y',
): Expression | null {
  for (const dimension of dimensions) {
    if (dimension.loop !== loop) continue;
    const a = points[dimension.a];
    const b = points[dimension.b];
    if (!a || !b) continue;
    const du = Math.abs(b[0] - a[0]);
    const dv = Math.abs(b[1] - a[1]);
    if (axis === 'x' && dimension.kind === 'horizontalDistance') return dimension.expr;
    if (axis === 'y' && dimension.kind === 'verticalDistance') return dimension.expr;
    if (dimension.kind === 'distance' && axis === 'x' && du > AXIS && dv <= AXIS) return dimension.expr;
    if (dimension.kind === 'distance' && axis === 'y' && dv > AXIS && du <= AXIS) return dimension.expr;
  }
  return null;
}

function exprForSegment(
  dimensions: OutlineDimension[],
  loop: number,
  aIndex: number,
  bIndex: number,
): Expression | null {
  for (const dimension of dimensions) {
    if (dimension.loop !== loop) continue;
    const matches =
      (dimension.a === aIndex && dimension.b === bIndex) || (dimension.a === bIndex && dimension.b === aIndex);
    if (matches) return dimension.expr;
  }
  return null;
}

function pushConstraint(
  into: Record<string, SketchConstraint>,
  kind: SketchConstraint['kind'],
  refs: string[],
): void {
  const id = mintId('con_');
  into[id] = { id, kind, refs, inferred: true };
}

function pushDistance(
  into: Record<string, SketchDimension>,
  lineId: string,
  expr: Expression,
): void {
  const id = mintId('dim_');
  into[id] = { id, kind: 'distance', refs: [lineId], expr, driving: true };
}

function makeLine(edge: Segment): SketchLine {
  const id = mintId('ln_');
  return {
    id,
    start: edge.start,
    length: mm(edge.length),
    angle: deg(edge.angle),
    p1: `${id}_p1`,
    p2: `${id}_p2`,
  };
}

function exprText(value: Expression | string): string {
  return typeof value === 'string' ? value : value.expr;
}

function covers(line: SketchLine, start: [number, number], end: [number, number]): boolean {
  const length = Number.parseFloat(exprText(line.length));
  const angle = Number.parseFloat(exprText(line.angle));
  if (!Number.isFinite(length) || !Number.isFinite(angle)) return false;
  const rad = (angle * Math.PI) / 180;
  const tip: [number, number] = [line.start[0] + Math.cos(rad) * length, line.start[1] + Math.sin(rad) * length];
  return (samePoint(line.start, start) && samePoint(tip, end)) || (samePoint(line.start, end) && samePoint(tip, start));
}

function mapRectangleSides(
  sketchId: string,
  loopIndex: number,
  points: [number, number][],
  lines: SketchLine[],
  edgeMap: Record<string, string>,
): void {
  if (lines.length !== 4) return;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point[0]);
    minY = Math.min(minY, point[1]);
    maxX = Math.max(maxX, point[0]);
    maxY = Math.max(maxY, point[1]);
  }
  for (let point = 0; point < points.length; point += 1) {
    const start = points[point];
    const end = points[(point + 1) % points.length];
    const horizontal = nearly(start[1], end[1]);
    const vertical = nearly(start[0], end[0]);
    const midX = (start[0] + end[0]) / 2;
    const midY = (start[1] + end[1]) / 2;
    const line = horizontal && nearly(midY, minY)
      ? lines[0]
      : vertical && nearly(midX, maxX)
        ? lines[1]
        : horizontal && nearly(midY, maxY)
          ? lines[2]
          : vertical && nearly(midX, minX)
            ? lines[3]
            : undefined;
    if (line) edgeMap[outlineEdgeId(sketchId, loopIndex, point)] = line.id;
  }
}

function mapEdges(
  sketchId: string,
  loopIndex: number,
  points: [number, number][],
  lines: SketchLine[],
  edgeMap: Record<string, string>,
): void {
  for (let point = 0; point < points.length; point += 1) {
    const start = points[point];
    const end = points[(point + 1) % points.length];
    const line = lines.find((item) => covers(item, start, end));
    if (line) edgeMap[outlineEdgeId(sketchId, loopIndex, point)] = line.id;
  }
}

function drivenLength(expr: Expression, fallback: number, ctx: EvalContext): number {
  try {
    const value = Math.abs(lengthMm(expr, ctx));
    return value > AXIS ? value : fallback;
  } catch {
    return fallback;
  }
}

function rectangleLoop(
  points: [number, number][],
  loop: number,
  dimensions: OutlineDimension[],
  rect: { width: number; height: number; corners: [number, number][] },
  ctx: EvalContext,
): { lines: SketchLine[]; constraints: Record<string, SketchConstraint>; dimensions: Record<string, SketchDimension> } {
  const constraints: Record<string, SketchConstraint> = {};
  const dims: Record<string, SketchDimension> = {};
  const widthExpr = exprForAxis(dimensions, loop, points, 'x') ?? mm(rect.width);
  const heightExpr = exprForAxis(dimensions, loop, points, 'y') ?? mm(rect.height);
  const width = drivenLength(widthExpr, rect.width, ctx);
  const height = drivenLength(heightExpr, rect.height, ctx);
  const origin = rect.corners[0];
  const corners: [number, number][] = [
    [origin[0], origin[1]],
    [origin[0] + width, origin[1]],
    [origin[0] + width, origin[1] + height],
    [origin[0], origin[1] + height],
  ];
  const lines: SketchLine[] = [];
  for (let i = 0; i < corners.length; i += 1) {
    const edge = segment(corners[i], corners[(i + 1) % corners.length]);
    if (!edge) continue;
    const line = makeLine(edge);
    lines.push(line);
    pushConstraint(constraints, i % 2 === 0 ? 'horizontal' : 'vertical', [line.id]);
    if (i > 0) {
      const previous = lines[i - 1];
      pushConstraint(constraints, 'coincident', [`${previous.id}_p2`, `${line.id}_p1`]);
    }
  }
  if (lines.length === 4) {
    pushConstraint(constraints, 'coincident', [`${lines[3].id}_p2`, `${lines[0].id}_p1`]);
    // Width on the bottom line and height on the side line. The opposite
    // sides follow from the horizontal, vertical, and coincident constraints.
    pushDistance(dims, lines[0].id, widthExpr);
    pushDistance(dims, lines[1].id, heightExpr);
  }
  return { lines, constraints, dimensions: dims };
}

function lineLoop(
  points: [number, number][],
  loop: number,
  dimensions: OutlineDimension[],
): { lines: SketchLine[]; constraints: Record<string, SketchConstraint>; dimensions: Record<string, SketchDimension> } {
  const constraints: Record<string, SketchConstraint> = {};
  const dims: Record<string, SketchDimension> = {};
  const lines: SketchLine[] = [];
  const explicit = dimensions.some((dimension) => dimension.loop === loop);
  for (let i = 0; i < points.length; i += 1) {
    const edge = segment(points[i], points[(i + 1) % points.length]);
    if (!edge) continue;
    const line = makeLine(edge);
    lines.push(line);
    if (lines.length > 1) {
      const previous = lines[lines.length - 2];
      pushConstraint(constraints, 'coincident', [`${previous.id}_p2`, `${line.id}_p1`]);
    }
    const specified = exprForSegment(dimensions, loop, i, (i + 1) % points.length);
    if (explicit) {
      if (specified) pushDistance(dims, line.id, specified);
    } else {
      pushDistance(dims, line.id, mm(edge.length));
    }
  }
  if (lines.length >= 3) {
    pushConstraint(constraints, 'coincident', [`${lines[lines.length - 1].id}_p2`, `${lines[0].id}_p1`]);
  }
  return { lines, constraints, dimensions: dims };
}

/** Turn outline loops into sketch lines. A rectangle gets width and height only. */
export function geometryFromOutline(
  sketchId: string,
  loops: [number, number][][],
  dimensions: OutlineDimension[] = [],
  ctx: EvalContext = { variables: {} },
): OutlineGeometry | null {
  const lines: SketchLine[] = [];
  const constraints: Record<string, SketchConstraint> = {};
  const dims: Record<string, SketchDimension> = {};
  const lineLoops: string[][] = [];
  const edgeMap: Record<string, string> = {};
  loops.forEach((raw, loopIndex) => {
    const points = openLoop(raw);
    if (points.length < 3) return;
    const rect = axisAlignedRectangle(points);
    const built = rect
      ? rectangleLoop(points, loopIndex, dimensions, rect, ctx)
      : lineLoop(points, loopIndex, dimensions);
    if (built.lines.length < 3) return;
    lines.push(...built.lines);
    Object.assign(constraints, built.constraints);
    Object.assign(dims, built.dimensions);
    lineLoops.push(built.lines.map((line) => line.id));
    if (rect) mapRectangleSides(sketchId, loopIndex, points, built.lines, edgeMap);
    else mapEdges(sketchId, loopIndex, raw, built.lines, edgeMap);
  });
  if (lineLoops.length === 0) return null;
  return { lines, constraints, dimensions: dims, lineLoops, edgeMap };
}

export function readLineLoops(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  const loops: string[][] = [];
  for (const loop of value) {
    if (!Array.isArray(loop)) continue;
    const ids = loop.filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (ids.length >= 3) loops.push(ids);
  }
  return loops;
}

function withoutOutline(params: Record<string, unknown>, geometry: OutlineGeometry): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...params,
    lines: geometry.lines,
    constraints: geometry.constraints,
    dimensions: geometry.dimensions,
    lineLoops: geometry.lineLoops,
  };
  delete next.outline;
  delete next.outlineState;
  return next;
}

function rewriteProfiles(feature: FeatureNode, edgeMap: Record<string, string>): FeatureNode {
  const profiles = feature.params.profiles;
  if (!Array.isArray(profiles) || profiles.length === 0) return feature;
  let changed = false;
  const nextProfiles = profiles.map((profile) => {
    if (!profile || typeof profile !== 'object' || !Array.isArray((profile as { lines?: unknown }).lines)) return profile;
    const lines = (profile as { lines: unknown[] }).lines.map((id) => {
      if (typeof id === 'string' && edgeMap[id]) {
        changed = true;
        return edgeMap[id];
      }
      return id;
    });
    return { ...(profile as Record<string, unknown>), lines };
  });
  if (!changed) return feature;
  return { ...feature, params: { ...feature.params, profiles: nextProfiles } };
}

/**
 * Saved outline sketches open as lines. A face border stays an outline.
 * Extrude profiles that named outline edges now name the lines that replaced them.
 */
export function materializeOutlineSketches(doc: DocumentModel): DocumentModel {
  const edgeMap: Record<string, string> = {};
  let changed = false;
  const features = doc.features.map((feature) => {
    const sketch = readSketch(feature);
    if (!sketch || sketch.host || sketch.outline.length === 0) return feature;
    if (sketch.lines.length > 0) {
      if (!('outline' in feature.params) && !('outlineState' in feature.params)) return feature;
      const params: Record<string, unknown> = { ...feature.params };
      delete params.outline;
      delete params.outlineState;
      changed = true;
      return { ...feature, params };
    }
    const built = geometryFromOutline(
      sketch.id,
      sketch.outline,
      sketch.outlineState?.dimensions ?? [],
      parameterContext(doc),
    );
    if (!built) return feature;
    Object.assign(edgeMap, built.edgeMap);
    changed = true;
    return { ...feature, params: withoutOutline(feature.params, built) };
  });
  const rewritten = Object.keys(edgeMap).length
    ? features.map((feature) => (feature.type === 'solid.extrude' ? rewriteProfiles(feature, edgeMap) : feature))
    : features;
  if (!changed) return doc;
  return { ...doc, features: rewritten };
}

/** Params a new sketch stores when an outline is real geometry. */
export function sketchParamsFromOutline(
  plane: SketchParams['plane'],
  sketchId: string,
  loops: [number, number][][],
  dimensions: OutlineDimension[],
  placement?: SketchParams['placement'],
  ctx: EvalContext = { variables: {} },
): SketchParams | null {
  const built = geometryFromOutline(sketchId, loops, dimensions, ctx);
  if (!built) return null;
  return {
    plane,
    lines: built.lines,
    constraints: built.constraints,
    dimensions: built.dimensions,
    lineLoops: built.lineLoops,
    ...(placement ? { placement } : {}),
  };
}
