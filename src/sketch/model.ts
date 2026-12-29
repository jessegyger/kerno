import type { DocumentModel, Expression, FeatureNode, GeomSignature } from '../core/document/types';
import { TopoRef } from '../core/naming/topoRef';
import { EvalContext, evaluateExpression } from '../core/expressions/evaluator';
import { asExprString, type ExpressionInput, lengthMm, parameterContext, toExpression } from '../core/expressions/parameters';
import { fromPlaneUv, toPlaneUv } from '../viewport/planes';
import { SketchPlacement, type PlaneId } from './placement';
import { playheadLimit, sketchSuppressedAtPlayhead } from './visibility';
import type { Pt } from './store';
import type { OutlineState } from './outlineEdit';
import { readOutlineCurves, type SketchOutlineCurve } from './outlineCurves';
export type { SketchOutlineCurve } from './outlineCurves';
import type { SketchText } from './text';
import * as THREE from 'three';

import { arcPolygonFromSolved, arcPolygonPoints, arcRadiusHandleUv, fitArc } from './arc';
import { circlePolygonPoints } from './circle';
import { ellipsePolygonPoints } from './ellipse';
import { sampleSplinePoints, type SplineHandle } from './spline';
import {
  CONSTRAINT_KINDS,
  DIMENSION_KINDS,
  type ConstraintKind,
  type DimensionKind,
  type SketchArcEntity,
  type SketchCircleEntity,
  type SketchConstraint,
  type SketchDimension,
  type SketchEllipseEntity,
  type SketchEntity,
  type SketchLineEntity,
  type SketchPointEntity,
  type SketchSplineEntity,
} from './constraints';
import { buildWarmStart, type DragTarget, getSketchSolver, type SolveResult } from './solver';

export type {
  ConstraintKind,
  DimensionKind,
  SketchArcEntity,
  SketchCircleEntity,
  SketchConstraint,
  SketchDimension,
  SketchEllipseEntity,
  SketchEntity,
  SketchLineEntity,
  SketchPointEntity,
  SketchSplineEntity,
};

/** One saved line. Start is plane coordinates in millimeters. Length and angle are expressions. */
export interface SketchLine {
  id: string;
  start: [number, number];
  length: Expression | string;
  angle: Expression | string;
  construction?: boolean;
  /** Invisible parametric link to a 3D host solid edge (never double-drawn on top of the solid). */
  implicitHost?: boolean;
  p1?: string;
  p2?: string;
}

export interface SketchCircle {
  id: string;
  center: [number, number];
  radius: Expression | string;
  construction?: boolean;
  implicitHost?: boolean;
  centerId?: string;
}

export interface SketchArc {
  id: string;
  start: [number, number];
  end: [number, number];
  mid: [number, number];
  construction?: boolean;
  implicitHost?: boolean;
  p1?: string;
  p2?: string;
  centerId?: string;
}

export interface SketchSpline {
  id: string;
  points: [number, number][];
  closed?: boolean;
  construction?: boolean;
  handles?: SplineHandle[];
  ptIds?: string[];
}

/** Major axis as a line, then a minor radius picked off that line. */
export interface SketchEllipse {
  id: string;
  /** Major axis start. */
  start: [number, number];
  /** Major axis end. */
  end: [number, number];
  /** Half the width across the axis, in millimeters. */
  minor: Expression | string;
  construction?: boolean;
  p1?: string;
  p2?: string;
}

/** The solid face this sketch sits on. The same topo ref the kernel resolves. */
export type SketchHost = TopoRef;

/** Live sketch geometry anchor for a rectangular Between Points pick. */
export type SketchPatternAnchor =
  | { kind: 'point'; pointId: string }
  | { kind: 'midpoint'; lineId: string }
  | { kind: 'line'; lineId: string }
  | { kind: 'outlineVertex'; loopIndex: number; vertexIndex: number }
  | { kind: 'outlineMidpoint'; loopIndex: number; segmentIndex: number }
  | { kind: 'outlineEdge'; loopIndex: number; segmentIndex: number; t?: number };

/**
 * One sketch pattern kept as a relation.
 * The source curves are the original. Copies are rebuilt from them after every solve.
 * Sketches patterned before this record existed have no entry and stay loose copies.
 */
export interface SketchPatternRelation {
  id: string;
  kind: 'rect' | 'circ' | 'path';
  /** Curves that stay the original. Constraints stay on these. */
  sourceIds: string[];
  /** Rectangular: instances along direction 1, including the original. */
  count1?: number;
  /** Step between neighbors along direction 1, in millimeters. */
  spacing1?: number;
  dir1?: [number, number];
  count2?: number;
  spacing2?: number;
  dir2?: [number, number];
  /**
   * Rectangular Between Points mode: when `'points'`, copies recompute dynamically
   * from the live parent geometry between the stored axis start/end points on every solve/drag.
   */
  rectMode?: 'points';
  axis1Start?: [number, number];
  axis1End?: [number, number];
  axis2Start?: [number, number];
  axis2End?: [number, number];
  axis1StartRef?: SketchPatternAnchor;
  axis1EndRef?: SketchPatternAnchor;
  axis2StartRef?: SketchPatternAnchor;
  axis2EndRef?: SketchPatternAnchor;
  /** Circular: instances around `center`, including the original. */
  count?: number;
  /** Sweep in degrees. A full circle uses 360 and spaces copies by the count. */
  angle?: number;
  center?: [number, number];
  circType?: 'full' | 'partial' | 'symmetric';
  flip?: boolean;
  /** Path pattern fields (kind === 'path'). */
  pathPoints?: [number, number][];
  pathClosed?: boolean;
  pathDistance?: number;
  pathSpacing?: 'extent' | 'spacing';
  pathDirection?: 'oneSide' | 'symmetric';
  pathOrientation?: 'identical' | 'keepOrientation' | 'pathDirection';
  pathStartPoint?: number;
  /**
   * Copy curves the user edited. They stay as ordinary sketch geometry and
   * are not rebuilt when the original changes.
   */
  brokenIds?: string[];
}

/** Sharp spline saved by a fillet or chamfer so the next solve can put that curve back. */
export interface SketchCornerSnap {
  id: string;
  points: [number, number][];
  closed?: boolean;
  ptIds?: string[];
}

/**
 * One sketch fillet or chamfer kept as a recipe.
 * The corners and the radius or distances are stored. The arc or bevel is rebuilt
 * after the sketch solves and after patterns rebuild. A fillet on a pattern's
 * original is rebuilt on every linked copy. Sketches filleted before this record
 * existed have no entry, and that baked geometry stays as it is.
 */
export type SketchFilletType = 'constant' | 'twoDistances' | 'chordLength';
export type SketchFilletContinuity = 'circular' | 'G2' | 'G3' | 'print' | 'custom';

export interface SketchCornerRelation {
  id: string;
  kind: 'fillet' | 'chamfer';
  corners: Array<{ line1Id: string; line2Id: string; swapped?: boolean }>;
  radius?: number;
  filletType?: SketchFilletType;
  continuity?: SketchFilletContinuity;
  fullness?: number;
  skew?: number;
  printFlip?: boolean;
  printAngle?: number;
  mode?: 'equal' | 'twoDistance';
  distance1?: number;
  distance2?: number;
  /** Generated arcs or bevels the user edited. They stay and are not rebuilt. */
  brokenIds?: string[];
  snaps?: SketchCornerSnap[];
}

/**
 * One sketch mirror kept as a recipe.
 * The curves and the mirror line are stored. The copies are rebuilt after the
 * sketch solves, after patterns rebuild, and after fillets and chamfers.
 * A mirror of a pattern's original is rebuilt on every linked copy.
 * Sketches mirrored before this record existed have no entry, and that baked
 * geometry stays as it is.
 */
export interface SketchMirrorRelation {
  id: string;
  curveIds: string[];
  axisLineId: string;
  /** Generated copies the user edited. They stay and are not rebuilt. */
  brokenIds?: string[];
}

/**
 * One sketch offset, kept as a constraint.
 * The child stays a fixed distance from the parent. A dimension may drive that
 * distance; deleting the dimension leaves the distance where it was.
 */
export interface SketchOffsetRelation {
  id: string;
  mode: 'oneSide' | 'symmetric' | 'twoSides';
  /** Curves the offset was taken from. Geometry is rebuilt from these. */
  sourceIds: string[];
  /** Face outline loop index when the offset was created from a sketch outline. */
  outlineIndex?: number;
  /** Driving dimension for side 1, when one is placed. Its sign is `sense1`. */
  dimensionId?: string;
  /** Shared offset distance in millimetres. Used when side 1 has no dimension. */
  distance?: number;
  sense1: 1 | -1;
  /** Two-sides only: the second side's dimension and side. */
  dimension2Id?: string;
  /** Shared distance for side 2, in millimetres. */
  distance2?: number;
  sense2?: 1 | -1;
  /** An offset of one pattern or mirror copy that was dragged out of the recipe. */
  brokenIds?: string[];
}

/** Reference image underlay placed on a sketch plane for tracing. */
export interface SketchImageCanvas {
  id: string;
  name: string;
  dataUrl: string;
  pixelWidth: number;
  pixelHeight: number;
  center: [number, number];
  widthMm: number;
  heightMm: number;
  angleDeg: number;
  opacity: number;
  flipX?: boolean;
  flipY?: boolean;
}

/** Placed SVG vector group mapped to editable SketchLine entities so its box transform can be reopened. */
export interface SketchSvgGroup {
  id: string;
  name: string;
  assetId?: string | null;
  center: [number, number];
  widthMm: number;
  heightMm: number;
  angleDeg: number;
  naturalWidthMm: number;
  naturalHeightMm: number;
  initialPolylines?: { points: [number, number][]; closed: boolean }[];
  lineIds: string[];
}

export interface SketchParams {
  plane: PlaneId;
  lines: SketchLine[];
  circles?: SketchCircle[];
  arcs?: SketchArc[];
  splines?: SketchSpline[];
  ellipses?: SketchEllipse[];
  entities?: Record<string, SketchEntity>;
  constraints?: Record<string, SketchConstraint>;
  dimensions?: Record<string, SketchDimension>;
  solved?: Record<string, number[]>;
  placement?: SketchPlacement;
  /** Face boundary, in sketch coordinates, so a sketch on a face can extrude the border. */
  outline?: [number, number][][];
  /** Exact analytic B-Rep boundary curves for each projected face outline loop (parallel to `outline`). */
  outlineCurves?: SketchOutlineCurve[][];
  /** Dimensions and corner edits that rebuild `outline`. Segment indexes refer to `source`. */
  outlineState?: OutlineState;
  /**
   * Closed profiles built from an outline, in the order the outline was given.
   * Each entry is the line ids of one loop. Extrude uses these when lines are omitted.
   */
  lineLoops?: string[][];
  /** The solid face this sketch was drawn on. A full-face loop pulls that face. */
  host?: SketchHost;
  /** Offsets that rebuild themselves from their source curves. */
  offsets?: SketchOffsetRelation[];
  /** Patterns that rebuild their copies from one original. */
  patterns?: SketchPatternRelation[];
  /** Fillets and chamfers that rebuild after the sketch solves and patterns rebuild. */
  cornerRelations?: SketchCornerRelation[];
  /** Mirrors that rebuild after fillets and chamfers, in the order they were made. */
  mirrors?: SketchMirrorRelation[];
  /** Parametric text boxes whose glyph contours form extrudable profiles. */
  texts?: SketchText[];
  /** Reference image canvases laid onto this sketch plane. */
  canvases?: SketchImageCanvas[];
  /** Placed SVG groups linking editable lines back to their placement box. */
  svgs?: SketchSvgGroup[];
}

export interface SketchRecord {
  id: string;
  name: string;
  plane: PlaneId;
  lines: SketchLine[];
  circles: SketchCircle[];
  arcs: SketchArc[];
  splines: SketchSpline[];
  ellipses: SketchEllipse[];
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  dimensions: Record<string, SketchDimension>;
  solved: Record<string, number[]>;
  placement: SketchPlacement | null;
  outline: [number, number][][];
  outlineCurves?: SketchOutlineCurve[][];
  outlineState?: OutlineState;
  host: SketchHost | null;
  offsets?: SketchOffsetRelation[];
  patterns?: SketchPatternRelation[];
  cornerRelations?: SketchCornerRelation[];
  mirrors?: SketchMirrorRelation[];
  texts?: SketchText[];
  canvases?: SketchImageCanvas[];
  svgs?: SketchSvgGroup[];
}

const PLANES: PlaneId[] = ['xy', 'xz', 'yz'];

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

/** True when an expression references a named parameter rather than a plain numeric literal. */
export function isParametricExpr(expr: ExpressionInput): boolean {
  const text = asExprString(expr).trim();
  const stripped = text.replace(/\b(mm|cm|m|in|ft|deg|rad|pi|PI)\b/g, '');
  return /[a-zA-Z_]/.test(stripped);
}

export function angleRadians(expr: ExpressionInput, ctx: EvalContext): number {
  const text = asExprString(expr);
  const quantity = evaluateExpression(text, ctx);
  const angle = quantity.dim.angle === 1 && quantity.dim.length === 0;
  const scalar = quantity.dim.length === 0 && quantity.dim.angle === 0;
  if (!angle && !scalar) throw new Error(`Expected an angle, got '${text}'`);
  if (!Number.isFinite(quantity.value)) throw new Error(`Angle '${text}' is not a finite number`);
  return angle ? quantity.value : (quantity.value * Math.PI) / 180;
}

/** The two plane-coordinate ends of a stored line, in millimeters. */
export function lineUv(line: SketchLine, ctx: EvalContext): { start: [number, number]; end: [number, number] } {
  const length = lengthMm(line.length, ctx);
  const angle = angleRadians(line.angle, ctx);
  return {
    start: [line.start[0], line.start[1]],
    end: [line.start[0] + Math.cos(angle) * length, line.start[1] + Math.sin(angle) * length],
  };
}

function safeLineUv(
  line: SketchLine,
  ctx: EvalContext,
  fallbackSolved?: number[],
): { start: [number, number]; end: [number, number] } {
  try {
    return lineUv(line, ctx);
  } catch {
    if (fallbackSolved && fallbackSolved.length >= 4) {
      return {
        start: [fallbackSolved[0], fallbackSolved[1]],
        end: [fallbackSolved[2], fallbackSolved[3]],
      };
    }
    return {
      start: [line.start[0], line.start[1]],
      end: [line.start[0] + 10, line.start[1]],
    };
  }
}

function safeCircleRadius(circle: SketchCircle, ctx: EvalContext, fallbackSolved?: number[]): number {
  try {
    const r = lengthMm(circle.radius, ctx);
    return r > 1e-6 ? r : 1;
  } catch {
    return fallbackSolved?.[2] && fallbackSolved[2] > 1e-6 ? fallbackSolved[2] : 10;
  }
}

function safeEllipseMinor(ellipse: SketchEllipse, ctx: EvalContext, fallbackSolved?: number[]): number {
  try {
    const b = lengthMm(ellipse.minor, ctx);
    return b > 1e-6 ? b : 1;
  } catch {
    return fallbackSolved?.[4] && fallbackSolved[4] > 1e-6 ? fallbackSolved[4] : 5;
  }
}

/** Major axis ends and the minor radius of one stored ellipse, in millimeters. */
export function ellipseUv(
  ellipse: SketchEllipse,
  ctx: EvalContext,
): { start: [number, number]; end: [number, number]; minor: number } {
  return {
    start: [ellipse.start[0], ellipse.start[1]],
    end: [ellipse.end[0], ellipse.end[1]],
    minor: lengthMm(ellipse.minor, ctx),
  };
}

function readConstraints(raw: unknown): Record<string, SketchConstraint> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, SketchConstraint> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue;
    const c = val as Partial<SketchConstraint>;
    const id = typeof c.id === 'string' ? c.id : key;
    if (!c.kind || !CONSTRAINT_KINDS.includes(c.kind as ConstraintKind) || !Array.isArray(c.refs)) continue;
    out[id] = {
      id,
      kind: c.kind as ConstraintKind,
      refs: c.refs.filter((r): r is string => typeof r === 'string'),
      ...(c.sense && typeof c.sense === 'object' ? { sense: c.sense } : {}),
      ...(c.inferred ? { inferred: true } : {}),
      ...(c.hidden ? { hidden: true } : {}),
    };
  }
  return out;
}

function readDimensions(raw: unknown): Record<string, SketchDimension> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, SketchDimension> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue;
    const d = val as Partial<SketchDimension>;
    const id = typeof d.id === 'string' ? d.id : key;
    if (!d.kind || !DIMENSION_KINDS.includes(d.kind as DimensionKind) || !Array.isArray(d.refs) || !isExpressionLike(d.expr)) {
      continue;
    }
    const unit = d.kind === 'angle' ? 'angle' : 'length';
    const textPos =
      Array.isArray(d.textPos) &&
      d.textPos.length === 2 &&
      typeof d.textPos[0] === 'number' &&
      typeof d.textPos[1] === 'number'
        ? ([d.textPos[0], d.textPos[1]] as [number, number])
        : undefined;
    out[id] = {
      id,
      kind: d.kind as DimensionKind,
      refs: d.refs.filter((r): r is string => typeof r === 'string'),
      expr: toExpression(d.expr, unit),
      driving: d.driving !== false,
      ...(d.offset ? { offset: true } : {}),
      ...(d.trimmedLine ? { trimmedLine: true } : {}),
      ...(d.sense && typeof d.sense === 'object' ? { sense: d.sense } : {}),
      ...(textPos ? { textPos } : {}),
    };
  }
  return out;
}

function readSolved(raw: unknown): Record<string, number[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number[]> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(val)) continue;
    const nums = val.map(Number);
    if (nums.every((n) => Number.isFinite(n))) {
      out[key] = nums;
    }
  }
  return out;
}

function readRawEntities(raw: unknown): Record<string, SketchEntity> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, SketchEntity> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object') continue;
    const ent = val as Partial<SketchEntity>;
    const id = typeof ent.id === 'string' ? ent.id : key;
    if (ent.kind === 'point' && typeof ent.x === 'number' && typeof ent.y === 'number') {
      out[id] = {
        id,
        kind: 'point',
        x: ent.x,
        y: ent.y,
        ...(ent.fixed ? { fixed: true } : {}),
        ...(ent.construction ? { construction: true } : {}),
        ...(ent.virtual ? { virtual: true } : {}),
        ...(ent.ownerId ? { ownerId: ent.ownerId } : {}),
      };
    } else if (ent.kind === 'line' && typeof ent.p1 === 'string' && typeof ent.p2 === 'string') {
      out[id] = {
        id,
        kind: 'line',
        p1: ent.p1,
        p2: ent.p2,
        ...(ent.construction ? { construction: true } : {}),
      };
    } else if (ent.kind === 'circle' && typeof ent.center === 'string' && typeof ent.radius === 'number') {
      out[id] = {
        id,
        kind: 'circle',
        center: ent.center,
        radius: ent.radius,
        ...(ent.construction ? { construction: true } : {}),
      };
    } else if (
      ent.kind === 'arc' &&
      typeof ent.p1 === 'string' &&
      typeof ent.p2 === 'string' &&
      typeof ent.center === 'string'
    ) {
      out[id] = {
        id,
        kind: 'arc',
        p1: ent.p1,
        p2: ent.p2,
        center: ent.center,
        radius: typeof ent.radius === 'number' ? ent.radius : 10,
        startAngle: typeof ent.startAngle === 'number' ? ent.startAngle : 0,
        endAngle: typeof ent.endAngle === 'number' ? ent.endAngle : Math.PI / 2,
        ccw: ent.ccw !== false,
        ...(ent.construction ? { construction: true } : {}),
      };
    } else if (ent.kind === 'spline' && Array.isArray((ent as SketchSplineEntity).ptIds)) {
      const sp = ent as SketchSplineEntity;
      out[id] = {
        id,
        kind: 'spline',
        ptIds: sp.ptIds.filter((pid): pid is string => typeof pid === 'string'),
        ...(sp.closed ? { closed: true } : {}),
        ...(sp.construction ? { construction: true } : {}),
      };
    }
  }
  return out;
}

/**
 * Hydrates `entities`, `constraints`, `dimensions`, and `solved` from `lines`, `circles`, `arcs`, `splines`
 * and any existing persisted entity/constraint maps.
 */
export function hydrateSketchGeometry(
  lines: SketchLine[],
  circles: SketchCircle[],
  arcs: SketchArc[],
  rawEntities?: Record<string, SketchEntity>,
  rawConstraints?: Record<string, SketchConstraint>,
  rawDimensions?: Record<string, SketchDimension>,
  rawSolved?: Record<string, number[]>,
  ctx: EvalContext = { variables: {} },
  splines: SketchSpline[] = [],
  ellipses: SketchEllipse[] = [],
): {
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  dimensions: Record<string, SketchDimension>;
  solved: Record<string, number[]>;
} {
  const existingEntities = rawEntities ? { ...rawEntities } : {};
  const entities: Record<string, SketchEntity> = {};
  const solved: Record<string, number[]> = rawSolved ? { ...rawSolved } : {};

  // Keep standalone points (not owned by a removed curve)
  const activeCurveIds = new Set<string>([
    ...lines.map((l) => l.id),
    ...circles.map((c) => c.id),
    ...arcs.map((a) => a.id),
    ...splines.map((s) => s.id),
    ...ellipses.map((e) => e.id),
  ]);
  for (const [id, ent] of Object.entries(existingEntities)) {
    if (ent.kind === 'point' && (!ent.ownerId || activeCurveIds.has(ent.ownerId))) {
      entities[id] = { ...ent };
      if (!solved[id]) solved[id] = [ent.x, ent.y];
    }
  }

  for (const line of lines) {
    const prevLine = existingEntities[line.id] as SketchLineEntity | undefined;
    const p1Id = prevLine?.kind === 'line' ? prevLine.p1 : line.p1 ?? `${line.id}_p1`;
    const p2Id = prevLine?.kind === 'line' ? prevLine.p2 : line.p2 ?? `${line.id}_p2`;
    const ends = safeLineUv(line, ctx, solved[line.id]);
    const prevP1 = entities[p1Id] as SketchPointEntity | undefined;
    const prevP2 = entities[p2Id] as SketchPointEntity | undefined;
    const x1 = ends.start[0];
    const y1 = ends.start[1];
    const x2 = ends.end[0];
    const y2 = ends.end[1];

    entities[p1Id] = {
      id: p1Id,
      kind: 'point',
      x: x1,
      y: y1,
      ...(prevP1?.fixed ? { fixed: true } : {}),
      ownerId: line.id,
    };
    entities[p2Id] = {
      id: p2Id,
      kind: 'point',
      x: x2,
      y: y2,
      ...(prevP2?.fixed ? { fixed: true } : {}),
      ownerId: line.id,
    };
    const isConst = line.construction === true || prevLine?.construction === true;
    entities[line.id] = {
      id: line.id,
      kind: 'line',
      p1: p1Id,
      p2: p2Id,
      ...(isConst ? { construction: true } : {}),
    };
    solved[p1Id] = [x1, y1];
    solved[p2Id] = [x2, y2];
    solved[line.id] = [x1, y1, x2, y2];
  }

  for (const circle of circles) {
    const prevCir = existingEntities[circle.id] as SketchCircleEntity | undefined;
    const cId = prevCir?.kind === 'circle' ? prevCir.center : circle.centerId ?? `${circle.id}_c`;
    const prevC = entities[cId] as SketchPointEntity | undefined;
    const cx = circle.center[0];
    const cy = circle.center[1];
    const r = safeCircleRadius(circle, ctx, solved[circle.id]);
    const isConst = circle.construction === true || prevCir?.construction === true;

    entities[cId] = {
      id: cId,
      kind: 'point',
      x: cx,
      y: cy,
      ...(prevC?.fixed ? { fixed: true } : {}),
      ownerId: circle.id,
    };
    entities[circle.id] = {
      id: circle.id,
      kind: 'circle',
      center: cId,
      radius: r,
      ...(isConst ? { construction: true } : {}),
    };
    solved[cId] = [cx, cy];
    solved[circle.id] = [cx, cy, r];
  }

  for (const ellipse of ellipses) {
    const prevEll = existingEntities[ellipse.id] as SketchEllipseEntity | undefined;
    const p1Id = prevEll?.kind === 'ellipse' ? prevEll.p1 : ellipse.p1 ?? `${ellipse.id}_p1`;
    const p2Id = prevEll?.kind === 'ellipse' ? prevEll.p2 : ellipse.p2 ?? `${ellipse.id}_p2`;
    const prevP1 = entities[p1Id] as SketchPointEntity | undefined;
    const prevP2 = entities[p2Id] as SketchPointEntity | undefined;
    const x1 = ellipse.start[0];
    const y1 = ellipse.start[1];
    const x2 = ellipse.end[0];
    const y2 = ellipse.end[1];
    const b = safeEllipseMinor(ellipse, ctx, solved[ellipse.id]);
    const isConst = ellipse.construction === true || prevEll?.construction === true;

    entities[p1Id] = {
      id: p1Id,
      kind: 'point',
      x: x1,
      y: y1,
      ...(prevP1?.fixed ? { fixed: true } : {}),
      ownerId: ellipse.id,
    };
    entities[p2Id] = {
      id: p2Id,
      kind: 'point',
      x: x2,
      y: y2,
      ...(prevP2?.fixed ? { fixed: true } : {}),
      ownerId: ellipse.id,
    };
    entities[ellipse.id] = {
      id: ellipse.id,
      kind: 'ellipse',
      p1: p1Id,
      p2: p2Id,
      minor: b,
      ...(isConst ? { construction: true } : {}),
    };
    solved[p1Id] = [x1, y1];
    solved[p2Id] = [x2, y2];
    solved[ellipse.id] = [x1, y1, x2, y2, b];
  }

  for (const arc of arcs) {
    const prevArc = existingEntities[arc.id] as SketchArcEntity | undefined;
    const p1Id = prevArc?.kind === 'arc' ? prevArc.p1 : arc.p1 ?? `${arc.id}_p1`;
    const p2Id = prevArc?.kind === 'arc' ? prevArc.p2 : arc.p2 ?? `${arc.id}_p2`;
    const cId = prevArc?.kind === 'arc' ? prevArc.center : arc.centerId ?? `${arc.id}_c`;
    const prevP1 = entities[p1Id] as SketchPointEntity | undefined;
    const prevP2 = entities[p2Id] as SketchPointEntity | undefined;
    const prevC = entities[cId] as SketchPointEntity | undefined;
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    const prevSolved = solved[arc.id];
    const prevP1Solved = solved[p1Id];
    const prevP2Solved = solved[p2Id];
    const canUsePrevSolved =
      prevSolved &&
      prevSolved.length >= 6 &&
      prevP1Solved &&
      prevP2Solved &&
      Math.hypot(prevP1Solved[0] - arc.start[0], prevP1Solved[1] - arc.start[1]) < 1e-4 &&
      Math.hypot(prevP2Solved[0] - arc.end[0], prevP2Solved[1] - arc.end[1]) < 1e-4;
    const cx = canUsePrevSolved ? prevSolved[0] : fitted ? fitted.center[0] : prevSolved?.[0] ?? (arc.start[0] + arc.end[0]) / 2;
    const cy = canUsePrevSolved ? prevSolved[1] : fitted ? fitted.center[1] : prevSolved?.[1] ?? (arc.start[1] + arc.end[1]) / 2;
    const r = canUsePrevSolved
      ? prevSolved[2]
      : fitted
        ? fitted.radius
        : prevSolved?.[2] ?? Math.max(1e-4, Math.hypot(arc.end[0] - arc.start[0], arc.end[1] - arc.start[1]) / 2);
    const startAng = canUsePrevSolved ? prevSolved[3] : fitted ? fitted.startAng : prevSolved?.[3] ?? 0;
    const endAng = canUsePrevSolved ? prevSolved[4] : fitted ? fitted.endAng : prevSolved?.[4] ?? Math.PI;
    const ccw = canUsePrevSolved ? prevSolved[5] >= 0 : fitted ? fitted.endAng >= fitted.startAng : prevArc?.ccw ?? true;
    const isConst = arc.construction === true || prevArc?.construction === true;

    entities[p1Id] = {
      id: p1Id,
      kind: 'point',
      x: arc.start[0],
      y: arc.start[1],
      ...(prevP1?.fixed ? { fixed: true } : {}),
      ownerId: arc.id,
    };
    entities[p2Id] = {
      id: p2Id,
      kind: 'point',
      x: arc.end[0],
      y: arc.end[1],
      ...(prevP2?.fixed ? { fixed: true } : {}),
      ownerId: arc.id,
    };
    entities[cId] = {
      id: cId,
      kind: 'point',
      x: cx,
      y: cy,
      ...(prevC?.fixed ? { fixed: true } : {}),
      ownerId: arc.id,
    };
    entities[arc.id] = {
      id: arc.id,
      kind: 'arc',
      p1: p1Id,
      p2: p2Id,
      center: cId,
      radius: r,
      startAngle: startAng,
      endAngle: endAng,
      ccw,
      ...(isConst ? { construction: true } : {}),
    };
    solved[p1Id] = [arc.start[0], arc.start[1]];
    solved[p2Id] = [arc.end[0], arc.end[1]];
    solved[cId] = [cx, cy];
    solved[arc.id] = [cx, cy, r, startAng, endAng, ccw ? 1 : -1];
  }

  for (const spline of splines) {
    const prevSpline = existingEntities[spline.id] as SketchSplineEntity | undefined;
    const prevPtIds = prevSpline?.kind === 'spline' ? prevSpline.ptIds : undefined;
    const ptIds: string[] = [];
    for (let i = 0; i < spline.points.length; i++) {
      const pt = spline.points[i];
      const pid = spline.ptIds?.[i] ?? prevPtIds?.[i] ?? `${spline.id}_pt_${i}`;
      const prevPt = entities[pid] as SketchPointEntity | undefined;
      ptIds.push(pid);
      entities[pid] = {
        id: pid,
        kind: 'point',
        x: pt[0],
        y: pt[1],
        ...(prevPt?.fixed ? { fixed: true } : {}),
        ownerId: spline.id,
      };
      solved[pid] = [pt[0], pt[1]];
    }
    const isConst = spline.construction === true || prevSpline?.construction === true;
    entities[spline.id] = {
      id: spline.id,
      kind: 'spline',
      ptIds,
      ...(spline.closed ? { closed: true } : {}),
      ...(isConst ? { construction: true } : {}),
    };
    solved[spline.id] = spline.points.flatMap((p) => [p[0], p[1]]);
  }

  // Drop owned points no longer referenced by their owning curve (e.g., deleted spline fit points)
  const referencedPointIds = new Set<string>();
  for (const ent of Object.values(entities)) {
    if (ent.kind === 'line') {
      referencedPointIds.add(ent.p1);
      referencedPointIds.add(ent.p2);
    } else if (ent.kind === 'circle') {
      referencedPointIds.add(ent.center);
    } else if (ent.kind === 'arc') {
      referencedPointIds.add(ent.p1);
      referencedPointIds.add(ent.p2);
      referencedPointIds.add(ent.center);
    } else if (ent.kind === 'spline') {
      for (const pid of ent.ptIds) referencedPointIds.add(pid);
    } else if (ent.kind === 'ellipse') {
      referencedPointIds.add(ent.p1);
      referencedPointIds.add(ent.p2);
    }
  }
  for (const [id, ent] of Object.entries(entities)) {
    if (ent.kind === 'point' && ent.ownerId && !referencedPointIds.has(id)) {
      delete entities[id];
      delete solved[id];
    }
  }

  // Filter out constraints/dimensions referencing deleted entities
  const validRef = (ref: string) =>
    ref === 'pt_origin' || ref === 'axis_u' || ref === 'axis_v' || ref in entities;

  const constraints: Record<string, SketchConstraint> = {};
  if (rawConstraints) {
    for (const [id, con] of Object.entries(rawConstraints)) {
      if (con.refs.length > 0 && con.refs.every(validRef)) {
        constraints[id] = con;
      }
    }
  }

  const dimensions: Record<string, SketchDimension> = {};
  if (rawDimensions) {
    for (const [id, dim] of Object.entries(rawDimensions)) {
      if (dim.refs.length > 0 && dim.refs.every(validRef)) {
        dimensions[id] = dim;
      }
    }
  }

  return {
    entities,
    constraints,
    dimensions,
    solved: buildWarmStart(entities, solved),
  };
}

/**
 * Applies solved coordinates back onto `lines`, `circles`, `arcs`, `entities`, and `solved`.
 */
export function applySolvedToSketchParams(
  params: SketchParams,
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>,
  dimensions: Record<string, SketchDimension>,
  solved: Record<string, number[]>,
  ctx: EvalContext = { variables: {} },
): SketchParams {
  const nextEntities: Record<string, SketchEntity> = {};
  for (const [id, ent] of Object.entries(entities)) {
    if (ent.kind === 'point') {
      const pt = solved[id];
      nextEntities[id] = {
        ...ent,
        x: pt ? round6(pt[0]) : ent.x,
        y: pt ? round6(pt[1]) : ent.y,
      };
    } else if (ent.kind === 'circle') {
      const cir = solved[id];
      nextEntities[id] = {
        ...ent,
        radius: cir && cir[2] > 1e-5 ? round6(cir[2]) : ent.radius,
      };
    } else if (ent.kind === 'arc') {
      const a = solved[id];
      nextEntities[id] = {
        ...ent,
        radius: a && a[2] > 1e-5 ? round6(a[2]) : ent.radius,
        startAngle: a && Number.isFinite(a[3]) ? a[3] : ent.startAngle,
        endAngle: a && Number.isFinite(a[4]) ? a[4] : ent.endAngle,
        ccw: a && a.length >= 6 ? a[5] >= 0 : ent.ccw,
      };
    } else {
      nextEntities[id] = { ...ent };
    }
  }

  const nextLines: SketchLine[] = params.lines.map((line) => {
    const ent = nextEntities[line.id] as SketchLineEntity | undefined;
    const p1 = ent ? solved[ent.p1] : undefined;
    const p2 = ent ? solved[ent.p2] : undefined;
    const isConst = line.construction === true || ent?.construction === true;
    if (!p1 || !p2) {
      return {
        ...line,
        ...(isConst ? { construction: true } : { construction: undefined }),
      };
    }
    const oldEnds = safeLineUv(line, ctx);
    const moved =
      Math.hypot(p1[0] - oldEnds.start[0], p1[1] - oldEnds.start[1]) > 1e-6 ||
      Math.hypot(p2[0] - oldEnds.end[0], p2[1] - oldEnds.end[1]) > 1e-6;
    if (!moved) {
      return {
        ...line,
        ...(isConst ? { construction: true } : {}),
        ...(ent ? { p1: ent.p1, p2: ent.p2 } : {}),
      };
    }
    const du = p2[0] - p1[0];
    const dv = p2[1] - p1[1];
    const len = Math.max(1e-4, Math.hypot(du, dv));
    const ang = (Math.atan2(dv, du) * 180) / Math.PI;
    return {
      ...line,
      start: [round6(p1[0]), round6(p1[1])],
      length: isParametricExpr(line.length) ? line.length : toExpression(`${round6(len)} mm`, 'length'),
      angle: isParametricExpr(line.angle) ? line.angle : toExpression(`${round6(ang)} deg`, 'angle'),
      ...(isConst ? { construction: true } : {}),
      ...(ent ? { p1: ent.p1, p2: ent.p2 } : {}),
    };
  });

  const nextCircles: SketchCircle[] = (params.circles ?? []).map((circle) => {
    const ent = nextEntities[circle.id] as SketchCircleEntity | undefined;
    const c = ent ? solved[ent.center] : undefined;
    const s = solved[circle.id];
    const isConst = circle.construction === true || ent?.construction === true;
    if (!c && !s) {
      return {
        ...circle,
        ...(isConst ? { construction: true } : {}),
      };
    }
    const cx = c ? c[0] : s ? s[0] : circle.center[0];
    const cy = c ? c[1] : s ? s[1] : circle.center[1];
    const r = s && s[2] > 1e-5 ? s[2] : ent?.radius ?? safeCircleRadius(circle, ctx);
    const oldR = safeCircleRadius(circle, ctx);
    const moved =
      Math.hypot(cx - circle.center[0], cy - circle.center[1]) > 1e-6 ||
      Math.abs(r - oldR) > 1e-6;
    return {
      ...circle,
      center: moved ? [round6(cx), round6(cy)] : circle.center,
      radius: !moved || isParametricExpr(circle.radius) ? circle.radius : toExpression(`${round6(r)} mm`, 'length'),
      ...(isConst ? { construction: true } : {}),
      ...(ent ? { centerId: ent.center } : {}),
    };
  });

  const nextEllipses: SketchEllipse[] = (params.ellipses ?? []).map((ellipse) => {
    const ent = nextEntities[ellipse.id] as SketchEllipseEntity | undefined;
    const p1 = ent ? solved[ent.p1] : undefined;
    const p2 = ent ? solved[ent.p2] : undefined;
    const s = solved[ellipse.id];
    const isConst = ellipse.construction === true || ent?.construction === true;
    if (!p1 || !p2) {
      return {
        ...ellipse,
        ...(isConst ? { construction: true } : {}),
      };
    }
    const minor = s && s[4] > 1e-5 ? s[4] : ent?.minor ?? safeEllipseMinor(ellipse, ctx);
    const moved =
      Math.hypot(p1[0] - ellipse.start[0], p1[1] - ellipse.start[1]) > 1e-6 ||
      Math.hypot(p2[0] - ellipse.end[0], p2[1] - ellipse.end[1]) > 1e-6 ||
      Math.abs(minor - safeEllipseMinor(ellipse, ctx)) > 1e-6;
    return {
      ...ellipse,
      start: moved ? [round6(p1[0]), round6(p1[1])] : ellipse.start,
      end: moved ? [round6(p2[0]), round6(p2[1])] : ellipse.end,
      minor:
        !moved || isParametricExpr(ellipse.minor)
          ? ellipse.minor
          : toExpression(`${round6(minor)} mm`, 'length'),
      ...(isConst ? { construction: true } : {}),
      ...(ent ? { p1: ent.p1, p2: ent.p2 } : {}),
    };
  });

  const nextArcs: SketchArc[] = (params.arcs ?? []).map((arc) => {
    const ent = nextEntities[arc.id] as SketchArcEntity | undefined;
    const p1 = ent ? solved[ent.p1] : undefined;
    const p2 = ent ? solved[ent.p2] : undefined;
    const s = solved[arc.id];
    const isConst = arc.construction === true || ent?.construction === true;
    if (!p1 || !p2 || !s || s.length < 5) {
      return {
        ...arc,
        ...(isConst ? { construction: true } : {}),
      };
    }
    const handle = arcRadiusHandleUv(s);
    const mid: [number, number] = handle
      ? [round6(handle[0]), round6(handle[1])]
      : arc.mid;
    const endsMoved =
      Math.hypot(p1[0] - arc.start[0], p1[1] - arc.start[1]) > 1e-6 ||
      Math.hypot(p2[0] - arc.end[0], p2[1] - arc.end[1]) > 1e-6;
    const midMoved = Math.hypot(mid[0] - arc.mid[0], mid[1] - arc.mid[1]) > 1e-6;
    if (!endsMoved && !midMoved) {
      return {
        ...arc,
        ...(isConst ? { construction: true } : {}),
        ...(ent ? { p1: ent.p1, p2: ent.p2, centerId: ent.center } : {}),
      };
    }
    return {
      ...arc,
      start: [round6(p1[0]), round6(p1[1])],
      end: [round6(p2[0]), round6(p2[1])],
      mid,
      ...(isConst ? { construction: true } : {}),
      ...(ent ? { p1: ent.p1, p2: ent.p2, centerId: ent.center } : {}),
    };
  });

  const nextSplines: SketchSpline[] = (params.splines ?? []).map((spline) => {
    const ent = nextEntities[spline.id] as SketchSplineEntity | undefined;
    const isConst = spline.construction === true || ent?.construction === true;
    const ptIds = ent?.ptIds ?? spline.ptIds;
    if (!ptIds || ptIds.length !== spline.points.length) {
      return {
        ...spline,
        ...(isConst ? { construction: true } : {}),
      };
    }
    const nextPts: [number, number][] = ptIds.map((pid, idx) => {
      const p = solved[pid];
      return p ? [round6(p[0]), round6(p[1])] : spline.points[idx];
    });
    return {
      ...spline,
      points: nextPts,
      ...(isConst ? { construction: true } : {}),
      ptIds,
    };
  });

  const cleanSolved: Record<string, number[]> = {};
  for (const [k, arr] of Object.entries(solved)) {
    cleanSolved[k] = arr.map(round6);
  }

  return {
    ...params,
    lines: nextLines,
    circles: nextCircles,
    arcs: nextArcs,
    splines: nextSplines,
    // A command that does not speak about ellipses keeps the ones already stored:
    // the feature params are spread over this result, so omitting the key leaves them be.
    ...(params.ellipses ? { ellipses: nextEllipses } : {}),
    entities: nextEntities,
    constraints,
    dimensions,
    solved: cleanSolved,
  };
}

/**
 * Solves a sketch's constraints & dimensions (with optional live drag targets)
 * and returns updated SketchParams plus the SolveResult.
 */
export function solveSketchParams(
  params: SketchParams,
  ctx: EvalContext = { variables: {} },
  dragTargets?: DragTarget[],
): { params: SketchParams; result: SolveResult } {
  const hydrated = hydrateSketchGeometry(
    params.lines,
    params.circles ?? [],
    params.arcs ?? [],
    params.entities ? readRawEntities(params.entities) : undefined,
    params.constraints ? readConstraints(params.constraints) : undefined,
    params.dimensions ? readDimensions(params.dimensions) : undefined,
    params.solved ? readSolved(params.solved) : undefined,
    ctx,
    params.splines ?? [],
    params.ellipses ?? [],
  );

  // Also include any parametric expressions on lines/circles as implicit driving dimensions
  // during solve so document parameter updates propagate through the solver.
  const combinedDimensions: Record<string, SketchDimension> = { ...hydrated.dimensions };
  for (const line of params.lines) {
    if (isParametricExpr(line.length)) {
      const id = `__line_len_${line.id}`;
      if (!Object.values(combinedDimensions).some((d) => d.kind === 'distance' && d.refs.length === 1 && d.refs[0] === line.id)) {
        combinedDimensions[id] = {
          id,
          kind: 'distance',
          refs: [line.id],
          expr: toExpression(line.length, 'length'),
          driving: true,
        };
      }
    }
  }
  for (const circle of params.circles ?? []) {
    if (isParametricExpr(circle.radius)) {
      const id = `__cir_rad_${circle.id}`;
      if (!Object.values(combinedDimensions).some((d) => (d.kind === 'radius' || d.kind === 'diameter') && d.refs[0] === circle.id)) {
        combinedDimensions[id] = {
          id,
          kind: 'radius',
          refs: [circle.id],
          expr: toExpression(circle.radius, 'length'),
          driving: true,
        };
      }
    }
  }

  const solver = getSketchSolver();
  const hasWork =
    (dragTargets && dragTargets.length > 0) ||
    Object.keys(hydrated.constraints).length > 0 ||
    Object.keys(combinedDimensions).length > 0;

  const evalLengthMm = (expr: Expression | string) => lengthMm(expr, ctx);
  const evalAngleRad = (expr: Expression | string) => angleRadians(expr, ctx);

  const result: SolveResult = hasWork
    ? dragTargets && dragTargets.length > 0
      ? solver.solveDrag(
          {
            entities: hydrated.entities,
            constraints: hydrated.constraints,
            dimensions: combinedDimensions,
            solved: hydrated.solved,
            evalLengthMm,
            evalAngleRad,
          },
          dragTargets,
        )
      : solver.solve({
          entities: hydrated.entities,
          constraints: hydrated.constraints,
          dimensions: combinedDimensions,
          solved: hydrated.solved,
          evalLengthMm,
          evalAngleRad,
        })
    : {
        status: 'ok',
        dof: 0,
        solved: hydrated.solved,
        conflicting: [],
        redundant: [],
      };

  const nextParams = applySolvedToSketchParams(
    params,
    hydrated.entities,
    hydrated.constraints,
    hydrated.dimensions,
    result.solved,
    ctx,
  );

  return { params: nextParams, result };
}

export function readSketch(feature: FeatureNode): SketchRecord | null {
  if (feature.type !== 'sketch') return null;
  const params = feature.params as Partial<SketchParams>;
  if (!params || !PLANES.includes(params.plane as PlaneId) || !Array.isArray(params.lines)) return null;
  const lines = readLines(params.lines);
  const circles = readCircles(params.circles);
  const arcs = readArcs(params.arcs);
  const splines = readSplines(params.splines);
  const ellipses = readEllipses(params.ellipses);
  const hydrated = hydrateSketchGeometry(
    lines,
    circles,
    arcs,
    readRawEntities(params.entities),
    readConstraints(params.constraints),
    readDimensions(params.dimensions),
    readSolved(params.solved),
    { variables: {} },
    splines,
    ellipses,
  );
  return {
    id: feature.id,
    name: feature.name,
    plane: params.plane as PlaneId,
    lines,
    circles,
    arcs,
    splines,
    ellipses,
    entities: hydrated.entities,
    constraints: hydrated.constraints,
    dimensions: hydrated.dimensions,
    solved: hydrated.solved,
    placement: readPlacement(params.placement),
    outline: readOutline(params.outline),
    outlineCurves: readOutlineCurves(params.outlineCurves),
    outlineState: readOutlineState(params.outlineState),
    host: readHost(feature.refs.host),
    offsets: readOffsets(params.offsets),
    patterns: readPatterns(params.patterns),
    cornerRelations: readCornerRelations(params.cornerRelations),
    mirrors: readMirrorRelations(params.mirrors),
    texts: readTexts(params.texts),
    canvases: readCanvases(params.canvases),
    svgs: readSvgGroups(params.svgs),
  };
}

function readCanvases(value: unknown): SketchImageCanvas[] {
  if (!Array.isArray(value)) return [];
  const out: SketchImageCanvas[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Partial<SketchImageCanvas>;
    if (
      typeof c.id !== 'string' ||
      typeof c.dataUrl !== 'string' ||
      !Array.isArray(c.center) ||
      c.center.length < 2 ||
      typeof c.widthMm !== 'number' ||
      typeof c.heightMm !== 'number'
    ) {
      continue;
    }
    out.push({
      id: c.id,
      name: typeof c.name === 'string' ? c.name : 'Reference Image',
      dataUrl: c.dataUrl,
      pixelWidth: typeof c.pixelWidth === 'number' ? c.pixelWidth : 0,
      pixelHeight: typeof c.pixelHeight === 'number' ? c.pixelHeight : 0,
      center: [Number(c.center[0]), Number(c.center[1])],
      widthMm: c.widthMm,
      heightMm: c.heightMm,
      angleDeg: typeof c.angleDeg === 'number' ? c.angleDeg : 0,
      opacity: typeof c.opacity === 'number' ? c.opacity : 0.65,
      ...(c.flipX ? { flipX: true } : {}),
      ...(c.flipY ? { flipY: true } : {}),
    });
  }
  return out;
}

function readSvgGroups(value: unknown): SketchSvgGroup[] {
  if (!Array.isArray(value)) return [];
  const out: SketchSvgGroup[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const g = item as Partial<SketchSvgGroup>;
    if (
      typeof g.id !== 'string' ||
      !Array.isArray(g.center) ||
      g.center.length < 2 ||
      typeof g.widthMm !== 'number' ||
      typeof g.heightMm !== 'number' ||
      !Array.isArray(g.lineIds)
    ) {
      continue;
    }
    out.push({
      id: g.id,
      name: typeof g.name === 'string' ? g.name : 'SVG Placement',
      ...(typeof g.assetId === 'string' || g.assetId === null ? { assetId: g.assetId } : {}),
      center: [Number(g.center[0]), Number(g.center[1])],
      widthMm: g.widthMm,
      heightMm: g.heightMm,
      angleDeg: typeof g.angleDeg === 'number' ? g.angleDeg : 0,
      naturalWidthMm: typeof g.naturalWidthMm === 'number' ? g.naturalWidthMm : g.widthMm,
      naturalHeightMm: typeof g.naturalHeightMm === 'number' ? g.naturalHeightMm : g.heightMm,
      ...(Array.isArray(g.initialPolylines) ? { initialPolylines: g.initialPolylines } : {}),
      lineIds: g.lineIds.filter((id): id is string => typeof id === 'string'),
    });
  }
  return out;
}

function readTexts(value: unknown): SketchText[] {
  if (!Array.isArray(value)) return [];
  const out: SketchText[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Partial<SketchText>;
    if (
      typeof t.id !== 'string' ||
      !Array.isArray(t.origin) ||
      t.origin.length < 2 ||
      typeof t.content !== 'string' ||
      typeof t.fontUrl !== 'string' ||
      typeof t.sizeMm !== 'number' ||
      !Array.isArray(t.contours)
    ) {
      continue;
    }
    out.push({
      id: t.id,
      origin: [Number(t.origin[0]), Number(t.origin[1])],
      content: t.content,
      fontId: typeof t.fontId === 'string' ? t.fontId : 'inter',
      fontFamily: typeof t.fontFamily === 'string' ? t.fontFamily : 'Inter',
      fontUrl: t.fontUrl,
      sizeMm: t.sizeMm,
      bold: Boolean(t.bold),
      italic: Boolean(t.italic),
      tracking: typeof t.tracking === 'number' ? t.tracking : 0,
      lineHeight: typeof t.lineHeight === 'number' ? t.lineHeight : 1.2,
      scaleY: typeof t.scaleY === 'number' ? t.scaleY : 1,
      angle: typeof t.angle === 'number' ? t.angle : 0,
      contours: t.contours,
      bbox: t.bbox ?? { min: [t.origin[0]!, t.origin[1]!], max: [t.origin[0]!, t.origin[1]!] },
      ...(t.construction ? { construction: true } : {}),
    });
  }
  return out;
}

function readVec2(value: unknown, fallback: [number, number]): [number, number] {
  if (!Array.isArray(value) || value.length < 2) return fallback;
  const u = Number(value[0]);
  const v = Number(value[1]);
  if (!Number.isFinite(u) || !Number.isFinite(v)) return fallback;
  return [u, v];
}

function readCount(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(100, Math.round(n)));
}

function readPatterns(value: unknown): SketchPatternRelation[] {
  if (!Array.isArray(value)) return [];
  const out: SketchPatternRelation[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rel = item as Partial<SketchPatternRelation>;
    if (typeof rel.id !== 'string' || (rel.kind !== 'rect' && rel.kind !== 'circ' && rel.kind !== 'path')) continue;
    if (!Array.isArray(rel.sourceIds)) continue;
    const sourceIds = rel.sourceIds.filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (sourceIds.length === 0) continue;
    const brokenIds = Array.isArray(rel.brokenIds)
      ? rel.brokenIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    const broken = brokenIds.length > 0 ? { brokenIds } : {};
    if (rel.kind === 'rect') {
      const readOptVec2 = (v: unknown): [number, number] | undefined => {
        if (!Array.isArray(v) || v.length < 2) return undefined;
        const x = Number(v[0]);
        const y = Number(v[1]);
        return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : undefined;
      };
      const readOptAnchor = (v: unknown): SketchPatternAnchor | undefined => {
        if (!v || typeof v !== 'object') return undefined;
        const rec = v as Partial<SketchPatternAnchor>;
        if (rec.kind === 'point' && typeof rec.pointId === 'string' && rec.pointId.length > 0) {
          return { kind: 'point', pointId: rec.pointId };
        }
        if (
          (rec.kind === 'midpoint' || rec.kind === 'line') &&
          typeof rec.lineId === 'string' &&
          rec.lineId.length > 0
        ) {
          return { kind: rec.kind, lineId: rec.lineId };
        }
        if (
          rec.kind === 'outlineVertex' &&
          typeof rec.loopIndex === 'number' &&
          Number.isInteger(rec.loopIndex) &&
          rec.loopIndex >= 0 &&
          typeof rec.vertexIndex === 'number' &&
          Number.isInteger(rec.vertexIndex) &&
          rec.vertexIndex >= 0
        ) {
          return { kind: 'outlineVertex', loopIndex: rec.loopIndex, vertexIndex: rec.vertexIndex };
        }
        if (
          rec.kind === 'outlineMidpoint' &&
          typeof rec.loopIndex === 'number' &&
          Number.isInteger(rec.loopIndex) &&
          rec.loopIndex >= 0 &&
          typeof rec.segmentIndex === 'number' &&
          Number.isInteger(rec.segmentIndex) &&
          rec.segmentIndex >= 0
        ) {
          return { kind: 'outlineMidpoint', loopIndex: rec.loopIndex, segmentIndex: rec.segmentIndex };
        }
        if (
          rec.kind === 'outlineEdge' &&
          typeof rec.loopIndex === 'number' &&
          Number.isInteger(rec.loopIndex) &&
          rec.loopIndex >= 0 &&
          typeof rec.segmentIndex === 'number' &&
          Number.isInteger(rec.segmentIndex) &&
          rec.segmentIndex >= 0
        ) {
          const t = typeof rec.t === 'number' && Number.isFinite(rec.t) ? rec.t : undefined;
          return {
            kind: 'outlineEdge',
            loopIndex: rec.loopIndex,
            segmentIndex: rec.segmentIndex,
            ...(t !== undefined ? { t } : {}),
          };
        }
        return undefined;
      };
      const axis1Start = readOptVec2(rel.axis1Start);
      const axis1End = readOptVec2(rel.axis1End);
      const axis2Start = readOptVec2(rel.axis2Start);
      const axis2End = readOptVec2(rel.axis2End);
      const axis1StartRef = readOptAnchor(rel.axis1StartRef);
      const axis1EndRef = readOptAnchor(rel.axis1EndRef);
      const axis2StartRef = readOptAnchor(rel.axis2StartRef);
      const axis2EndRef = readOptAnchor(rel.axis2EndRef);
      const hasPoints =
        rel.rectMode === 'points' &&
        Boolean((axis1Start && axis1End) || (axis2Start && axis2End));
      out.push({
        id: rel.id,
        kind: 'rect',
        sourceIds,
        count1: readCount(rel.count1, 1),
        spacing1: Number.isFinite(Number(rel.spacing1)) ? Number(rel.spacing1) : 0,
        dir1: readVec2(rel.dir1, [1, 0]),
        count2: readCount(rel.count2, 1),
        spacing2: Number.isFinite(Number(rel.spacing2)) ? Number(rel.spacing2) : 0,
        dir2: readVec2(rel.dir2, [0, 1]),
        ...(hasPoints
          ? {
              rectMode: 'points' as const,
              ...(axis1Start && axis1End
                ? {
                    axis1Start,
                    axis1End,
                    ...(axis1StartRef ? { axis1StartRef } : {}),
                    ...(axis1EndRef ? { axis1EndRef } : {}),
                  }
                : {}),
              ...(axis2Start && axis2End
                ? {
                    axis2Start,
                    axis2End,
                    ...(axis2StartRef ? { axis2StartRef } : {}),
                    ...(axis2EndRef ? { axis2EndRef } : {}),
                  }
                : {}),
            }
          : {}),
        ...broken,
      });
      continue;
    }
    if (rel.kind === 'path') {
      const rawPts = Array.isArray(rel.pathPoints) ? rel.pathPoints : [];
      const pathPoints: [number, number][] = [];
      for (const pt of rawPts) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const x = Number(pt[0]);
        const y = Number(pt[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) pathPoints.push([x, y]);
      }
      if (pathPoints.length < 2) continue;
      out.push({
        id: rel.id,
        kind: 'path',
        sourceIds,
        count: readCount(rel.count, 1),
        pathPoints,
        ...(rel.pathClosed ? { pathClosed: true } : {}),
        pathDistance: Number.isFinite(Number(rel.pathDistance)) ? Number(rel.pathDistance) : 0,
        pathSpacing: rel.pathSpacing === 'spacing' ? 'spacing' : 'extent',
        pathDirection: rel.pathDirection === 'symmetric' ? 'symmetric' : 'oneSide',
        pathOrientation:
          rel.pathOrientation === 'keepOrientation'
            ? 'keepOrientation'
            : rel.pathOrientation === 'identical'
              ? 'identical'
              : 'pathDirection',
        pathStartPoint: Number.isFinite(Number(rel.pathStartPoint))
          ? Math.max(0, Math.min(1, Number(rel.pathStartPoint)))
          : 0,
        ...(rel.flip ? { flip: true } : {}),
        ...broken,
      });
      continue;
    }
    const center = readVec2(rel.center, [NaN, NaN]);
    if (!Number.isFinite(center[0]) || !Number.isFinite(center[1])) continue;
    const circType = rel.circType === 'partial' || rel.circType === 'symmetric' || rel.circType === 'full' ? rel.circType : 'full';
    out.push({
      id: rel.id,
      kind: 'circ',
      sourceIds,
      count: readCount(rel.count, 1),
      angle: Number.isFinite(Number(rel.angle)) ? Number(rel.angle) : 360,
      center,
      circType,
      ...(rel.flip ? { flip: true } : {}),
      ...broken,
    });
  }
  return out;
}

function readCornerRelations(value: unknown): SketchCornerRelation[] {
  if (!Array.isArray(value)) return [];
  const out: SketchCornerRelation[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rel = item as Partial<SketchCornerRelation>;
    if (typeof rel.id !== 'string' || (rel.kind !== 'fillet' && rel.kind !== 'chamfer')) continue;
    if (!Array.isArray(rel.corners)) continue;
    const corners = rel.corners.flatMap((corner) => {
      if (!corner || typeof corner !== 'object') return [];
      const row = corner as { line1Id?: unknown; line2Id?: unknown; swapped?: unknown };
      if (typeof row.line1Id !== 'string' || typeof row.line2Id !== 'string') return [];
      if (!row.line1Id || !row.line2Id) return [];
      return [{
        line1Id: row.line1Id,
        line2Id: row.line2Id,
        ...(row.swapped === true ? { swapped: true } : {}),
      }];
    });
    if (corners.length === 0) continue;
    const brokenIds = Array.isArray(rel.brokenIds)
      ? rel.brokenIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    const snaps = Array.isArray(rel.snaps)
      ? rel.snaps.flatMap((snap) => {
          if (!snap || typeof snap !== 'object') return [];
          const row = snap as Partial<SketchCornerSnap>;
          if (typeof row.id !== 'string' || !Array.isArray(row.points)) return [];
          const points: [number, number][] = [];
          for (const point of row.points) {
            if (!Array.isArray(point) || point.length < 2) continue;
            const u = Number(point[0]);
            const v = Number(point[1]);
            if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
            points.push([u, v]);
          }
          if (points.length < 2) return [];
          return [{
            id: row.id,
            points,
            ...(row.closed ? { closed: true } : {}),
            ...(Array.isArray(row.ptIds) ? { ptIds: row.ptIds.filter((id): id is string => typeof id === 'string') } : {}),
          }];
        })
      : [];
    out.push({
      id: rel.id,
      kind: rel.kind,
      corners,
      ...(rel.kind === 'fillet' && Number.isFinite(Number(rel.radius)) ? { radius: Number(rel.radius) } : {}),
      ...(rel.kind === 'fillet' &&
      (rel.filletType === 'constant' || rel.filletType === 'twoDistances' || rel.filletType === 'chordLength')
        ? { filletType: rel.filletType }
        : {}),
      ...(rel.kind === 'fillet' && Number.isFinite(Number(rel.distance2)) ? { distance2: Number(rel.distance2) } : {}),
      ...(rel.kind === 'fillet' &&
      (rel.continuity === 'circular' ||
        rel.continuity === 'G2' ||
        rel.continuity === 'G3' ||
        rel.continuity === 'print' ||
        rel.continuity === 'custom')
        ? { continuity: rel.continuity }
        : {}),
      ...(rel.kind === 'fillet' && Number.isFinite(Number(rel.fullness)) ? { fullness: Number(rel.fullness) } : {}),
      ...(rel.kind === 'fillet' && Number.isFinite(Number(rel.skew)) ? { skew: Number(rel.skew) } : {}),
      ...(rel.kind === 'fillet' && rel.printFlip === true ? { printFlip: true } : {}),
      ...(rel.kind === 'fillet' && Number.isFinite(Number(rel.printAngle)) ? { printAngle: Number(rel.printAngle) } : {}),
      ...(rel.kind === 'chamfer' && (rel.mode === 'equal' || rel.mode === 'twoDistance') ? { mode: rel.mode } : {}),
      ...(rel.kind === 'chamfer' && Number.isFinite(Number(rel.distance1)) ? { distance1: Number(rel.distance1) } : {}),
      ...(rel.kind === 'chamfer' && Number.isFinite(Number(rel.distance2)) ? { distance2: Number(rel.distance2) } : {}),
      ...(brokenIds.length > 0 ? { brokenIds } : {}),
      ...(snaps.length > 0 ? { snaps } : {}),
    });
  }
  return out;
}

function readMirrorRelations(value: unknown): SketchMirrorRelation[] {
  if (!Array.isArray(value)) return [];
  const out: SketchMirrorRelation[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rel = item as Partial<SketchMirrorRelation>;
    if (typeof rel.id !== 'string' || typeof rel.axisLineId !== 'string' || !rel.axisLineId) continue;
    if (!Array.isArray(rel.curveIds)) continue;
    const curveIds = rel.curveIds.filter((id): id is string => typeof id === 'string' && id.length > 0);
    if (curveIds.length === 0) continue;
    const brokenIds = Array.isArray(rel.brokenIds)
      ? rel.brokenIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    out.push({
      id: rel.id,
      curveIds,
      axisLineId: rel.axisLineId,
      ...(brokenIds.length > 0 ? { brokenIds } : {}),
    });
  }
  return out;
}

function readOffsets(value: unknown): SketchOffsetRelation[] {
  if (!Array.isArray(value)) return [];
  const out: SketchOffsetRelation[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rel = item as Partial<SketchOffsetRelation>;
    const dimensionId = typeof rel.dimensionId === 'string' && rel.dimensionId.length > 0 ? rel.dimensionId : undefined;
    const distance = typeof rel.distance === 'number' && Number.isFinite(rel.distance) ? Math.abs(rel.distance) : undefined;
    const distance2 = typeof rel.distance2 === 'number' && Number.isFinite(rel.distance2) ? Math.abs(rel.distance2) : undefined;
    if (
      typeof rel.id !== 'string' ||
      (rel.mode !== 'oneSide' && rel.mode !== 'symmetric' && rel.mode !== 'twoSides') ||
      !Array.isArray(rel.sourceIds) ||
      (!dimensionId && distance == null)
    ) {
      continue;
    }
    const brokenIds = Array.isArray(rel.brokenIds)
      ? rel.brokenIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    out.push({
      id: rel.id,
      mode: rel.mode,
      sourceIds: rel.sourceIds.filter((id): id is string => typeof id === 'string'),
      ...(typeof rel.outlineIndex === 'number' && Number.isInteger(rel.outlineIndex) && rel.outlineIndex >= 0
        ? { outlineIndex: rel.outlineIndex }
        : {}),
      ...(dimensionId ? { dimensionId } : {}),
      ...(distance != null ? { distance } : {}),
      sense1: rel.sense1 === -1 ? -1 : 1,
      ...(typeof rel.dimension2Id === 'string' && rel.dimension2Id.length > 0 ? { dimension2Id: rel.dimension2Id } : {}),
      ...(distance2 != null ? { distance2 } : {}),
      ...(rel.sense2 === -1 || rel.sense2 === 1 ? { sense2: rel.sense2 } : {}),
      ...(brokenIds.length > 0 ? { brokenIds } : {}),
    });
  }
  return out;
}

function readLines(value: unknown): SketchLine[] {
  if (!Array.isArray(value)) return [];
  const out: SketchLine[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const l = item as Partial<SketchLine>;
    if (
      typeof l.id !== 'string' ||
      !Array.isArray(l.start) ||
      l.start.length < 2 ||
      !isExpressionLike(l.length) ||
      !isExpressionLike(l.angle)
    ) {
      continue;
    }
    out.push({
      id: l.id,
      start: [Number(l.start[0]), Number(l.start[1])],
      length: l.length,
      angle: l.angle,
      ...(l.construction ? { construction: true } : {}),
      ...(l.implicitHost ? { implicitHost: true } : {}),
      ...(typeof l.p1 === 'string' ? { p1: l.p1 } : {}),
      ...(typeof l.p2 === 'string' ? { p2: l.p2 } : {}),
    });
  }
  return out;
}

function readArcs(value: unknown): SketchArc[] {
  if (!Array.isArray(value)) return [];
  const out: SketchArc[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Partial<SketchArc>;
    if (
      typeof a.id !== 'string' ||
      !Array.isArray(a.start) || a.start.length < 2 ||
      !Array.isArray(a.end) || a.end.length < 2 ||
      !Array.isArray(a.mid) || a.mid.length < 2
    ) continue;
    out.push({
      id: a.id,
      start: [Number(a.start[0]), Number(a.start[1])],
      end: [Number(a.end[0]), Number(a.end[1])],
      mid: [Number(a.mid[0]), Number(a.mid[1])],
      ...(a.construction ? { construction: true } : {}),
      ...(a.implicitHost ? { implicitHost: true } : {}),
      ...(typeof a.p1 === 'string' ? { p1: a.p1 } : {}),
      ...(typeof a.p2 === 'string' ? { p2: a.p2 } : {}),
      ...(typeof a.centerId === 'string' ? { centerId: a.centerId } : {}),
    });
  }
  return out;
}

function isExpressionLike(value: unknown): value is Expression | string {
  return (
    typeof value === 'string' ||
    (!!value && typeof value === 'object' && typeof (value as { expr?: unknown }).expr === 'string')
  );
}

function readCircles(value: unknown): SketchCircle[] {
  if (!Array.isArray(value)) return [];
  const out: SketchCircle[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Partial<SketchCircle>;
    if (typeof c.id !== 'string' || !Array.isArray(c.center) || c.center.length < 2 || !isExpressionLike(c.radius)) continue;
    out.push({
      id: c.id,
      center: [Number(c.center[0]), Number(c.center[1])],
      radius: c.radius,
      ...(c.construction ? { construction: true } : {}),
      ...(c.implicitHost ? { implicitHost: true } : {}),
      ...(typeof c.centerId === 'string' ? { centerId: c.centerId } : {}),
    });
  }
  return out;
}

function readEllipses(value: unknown): SketchEllipse[] {
  if (!Array.isArray(value)) return [];
  const out: SketchEllipse[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Partial<SketchEllipse>;
    if (
      typeof e.id !== 'string' ||
      !Array.isArray(e.start) ||
      e.start.length < 2 ||
      !Array.isArray(e.end) ||
      e.end.length < 2 ||
      !isExpressionLike(e.minor)
    ) {
      continue;
    }
    out.push({
      id: e.id,
      start: [Number(e.start[0]), Number(e.start[1])],
      end: [Number(e.end[0]), Number(e.end[1])],
      minor: e.minor,
      ...(e.construction ? { construction: true } : {}),
      ...(typeof e.p1 === 'string' && e.p1 ? { p1: e.p1 } : {}),
      ...(typeof e.p2 === 'string' && e.p2 ? { p2: e.p2 } : {}),
    });
  }
  return out;
}

function readSplines(value: unknown): SketchSpline[] {
  if (!Array.isArray(value)) return [];
  const out: SketchSpline[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<SketchSpline>;
    if (typeof s.id !== 'string' || !Array.isArray(s.points)) continue;
    const pts: [number, number][] = [];
    for (const p of s.points) {
      if (!Array.isArray(p) || p.length < 2) continue;
      const u = Number(p[0]);
      const v = Number(p[1]);
      if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
      pts.push([u, v]);
    }
    const minPts = s.closed ? 3 : 2;
    if (pts.length < minPts) continue;
    let handles: SplineHandle[] | undefined;
    if (Array.isArray(s.handles) && s.handles.length === pts.length) {
      const parsed: SplineHandle[] = s.handles.map((h) => {
        if (Array.isArray(h) && h.length >= 2) {
          const hx = Number(h[0]);
          const hy = Number(h[1]);
          if (Number.isFinite(hx) && Number.isFinite(hy)) return [hx, hy];
        }
        return null;
      });
      if (parsed.some((h) => h !== null)) handles = parsed;
    }
    out.push({
      id: s.id,
      points: pts,
      ...(s.closed ? { closed: true } : {}),
      ...(s.construction ? { construction: true } : {}),
      ...(handles ? { handles } : {}),
      ...(Array.isArray(s.ptIds) && s.ptIds.length === pts.length && s.ptIds.every((id) => typeof id === 'string')
        ? { ptIds: s.ptIds }
        : {}),
    });
  }
  return out;
}

function readHost(value: unknown): SketchHost | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Partial<SketchHost>;
  if (row.kind !== 'topo' || typeof row.body !== 'string' || !row.body || typeof row.name !== 'string') return null;
  if (!row.signature || typeof row.signature !== 'object') return null;
  const signature = row.signature as GeomSignature;
  if (!Array.isArray(signature.centroid) || signature.centroid.length < 3) return null;
  const policy = row.policy === 'all' || row.policy === 'ask' ? row.policy : 'best';
  return { kind: 'topo', body: row.body, name: row.name, signature, policy };
}

function readOutlineState(value: unknown): OutlineState | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const state = value as Partial<OutlineState>;
  if (!Array.isArray(state.source)) return undefined;
  const source = readOutline(state.source);
  if (source.length === 0) return undefined;
  return {
    source,
    dimensions: Array.isArray(state.dimensions) ? state.dimensions : [],
    constraints: Array.isArray(state.constraints) ? state.constraints : [],
    offsets: Array.isArray(state.offsets) ? state.offsets : [],
    chamfers: Array.isArray(state.chamfers) ? state.chamfers : [],
    fillets: Array.isArray(state.fillets) ? state.fillets : [],
  };
}

function readOutline(value: unknown): [number, number][][] {
  if (!Array.isArray(value)) return [];
  const loops: [number, number][][] = [];
  for (const loop of value) {
    if (!Array.isArray(loop)) continue;
    const uv: [number, number][] = [];
    for (const point of loop) {
      if (!Array.isArray(point) || point.length < 2) continue;
      const u = point[0];
      const v = point[1];
      if (typeof u !== 'number' || typeof v !== 'number' || !Number.isFinite(u) || !Number.isFinite(v)) continue;
      uv.push([u, v]);
    }
    if (uv.length >= 3) loops.push(uv);
  }
  return loops;
}

function readPlacement(value: unknown): SketchPlacement | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<SketchPlacement>;
  const ok = (item: unknown): item is [number, number, number] =>
    Array.isArray(item) && item.length === 3 && item.every((n) => typeof n === 'number' && Number.isFinite(n));
  if (!ok(row.origin) || !ok(row.x) || !ok(row.y) || !ok(row.normal)) return null;
  return {
    origin: [row.origin[0], row.origin[1], row.origin[2]],
    x: [row.x[0], row.x[1], row.x[2]],
    y: [row.y[0], row.y[1], row.y[2]],
    normal: [row.normal[0], row.normal[1], row.normal[2]],
  };
}

export function sketchById(doc: DocumentModel, id: string): SketchRecord | null {
  const feature = doc.features.find((item) => item.id === id);
  return feature ? readSketch(feature) : null;
}

export function findSketch(doc: DocumentModel, idOrName: string): { feature: FeatureNode; sketch: SketchRecord } | null {
  const feature = doc.features.find(
    (item) => item.type === 'sketch' && (item.id === idOrName || item.name === idOrName),
  );
  if (!feature) return null;
  const sketch = readSketch(feature);
  return sketch ? { feature, sketch } : null;
}

/** The two world ends of a stored line. */
export function lineWorld(
  plane: PlaneId,
  line: SketchLine,
  ctx: EvalContext,
  placement?: SketchPlacement | null,
): { start: Pt; end: Pt } {
  const uv = lineUv(line, ctx);
  const start = fromPlaneUv(uv.start, plane, placement);
  const end = fromPlaneUv(uv.end, plane, placement);
  return {
    start: [start.x, start.y, start.z],
    end: [end.x, end.y, end.z],
  };
}

/** Start, length, and angle for the segment between two clicks. */
export function lineCommandParams(
  plane: PlaneId,
  from: Pt,
  to: Pt,
  placement?: SketchPlacement | null,
): { start: [number, number]; length: string; angle: string } | null {
  const a = toPlaneUv(new THREE.Vector3(...from), plane, placement);
  const b = toPlaneUv(new THREE.Vector3(...to), plane, placement);
  const du = b[0] - a[0];
  const dv = b[1] - a[1];
  const length = Math.hypot(du, dv);
  if (length < 1e-4) return null;
  const angle = (Math.atan2(dv, du) * 180) / Math.PI;
  return {
    start: [round6(a[0]), round6(a[1])],
    length: `${round6(length)} mm`,
    angle: `${round6(angle)} deg`,
  };
}

export interface DrawnLine {
  featureId: string;
  lineId: string;
  plane: PlaneId;
  placement: SketchPlacement | null;
  points: Pt[];
  isCircle?: boolean;
  isArc?: boolean;
  isSpline?: boolean;
  isText?: boolean;
  construction?: boolean;
}

/** Stored segments the timeline still shows, tagged with their sketch. */
export function sketchInk(doc: DocumentModel, plane?: PlaneId, shown?: ReadonlySet<string>): DrawnLine[] {
  const limit = playheadLimit(doc);
  const ctx = parameterContext(doc);
  const lines: DrawnLine[] = [];
  for (let i = 0; i < limit; i++) {
    const feature = doc.features[i];
    if (!feature || feature.suppressed) continue;
    if (sketchSuppressedAtPlayhead(doc, i) && !shown?.has(feature.id)) continue;
    const sketch = readSketch(feature);
    if (!sketch || (plane && sketch.plane !== plane)) continue;
    for (const line of sketch.lines) {
      if (line.implicitHost) continue;
      try {
        const ends = lineWorld(sketch.plane, line, ctx, sketch.placement);
        const isConst = line.construction === true || sketch.entities[line.id]?.construction === true;
        lines.push({
          featureId: feature.id,
          lineId: line.id,
          plane: sketch.plane,
          placement: sketch.placement,
          points: [ends.start, ends.end],
          ...(isConst ? { construction: true } : {}),
        });
      } catch {
        // A bad expression stays in the file and simply does not draw.
      }
    }
    for (const circle of sketch.circles) {
      if (circle.implicitHost) continue;
      try {
        const r = lengthMm(circle.radius, ctx);
        if (r <= 0) continue;
        const poly = circlePolygonPoints(circle.center, r, 64);
        const world: Pt[] = poly.map((uv) => {
          const p = fromPlaneUv(uv, sketch.plane, sketch.placement);
          return [p.x, p.y, p.z] as Pt;
        });
        world.push(world[0]);
        const isConst = circle.construction === true || sketch.entities[circle.id]?.construction === true;
        lines.push({
          featureId: feature.id,
          lineId: circle.id,
          plane: sketch.plane,
          placement: sketch.placement,
          points: world,
          isCircle: true,
          ...(isConst ? { construction: true } : {}),
        });
      } catch {
      }
    }
    for (const arc of sketch.arcs) {
      if (arc.implicitHost) continue;
      try {
        // Prefer solved angles so the curve and radius handle share one midpoint (no fitArc flip).
        const solvedArc = sketch.solved[arc.id];
        const fromSolved = solvedArc ? arcPolygonFromSolved(solvedArc, 48) : null;
        const poly = fromSolved ?? arcPolygonPoints(arc.start, arc.end, arc.mid, 48);
        const world: Pt[] = poly.map((uv) => {
          const p = fromPlaneUv(uv, sketch.plane, sketch.placement);
          return [p.x, p.y, p.z] as Pt;
        });
        const isConst = arc.construction === true || sketch.entities[arc.id]?.construction === true;
        lines.push({
          featureId: feature.id,
          lineId: arc.id,
          plane: sketch.plane,
          placement: sketch.placement,
          points: world,
          isArc: true,
          ...(isConst ? { construction: true } : {}),
        });
      } catch {
      }
    }
    for (const ellipse of sketch.ellipses) {
      try {
        const uv = ellipseUv(ellipse, ctx);
        const poly = ellipsePolygonPoints(uv.start, uv.end, uv.minor, 64);
        if (poly.length < 3) continue;
        const world: Pt[] = poly.map((p) => {
          const pt = fromPlaneUv(p, sketch.plane, sketch.placement);
          return [pt.x, pt.y, pt.z] as Pt;
        });
        world.push(world[0]);
        const isConst = ellipse.construction === true || sketch.entities[ellipse.id]?.construction === true;
        lines.push({
          featureId: feature.id,
          lineId: ellipse.id,
          plane: sketch.plane,
          placement: sketch.placement,
          points: world,
          ...(isConst ? { construction: true } : {}),
        });
      } catch {
      }
    }
    for (const spline of sketch.splines) {
      try {
        const poly = sampleSplinePoints(spline.points, Boolean(spline.closed), 16, spline.handles);
        const world: Pt[] = poly.map((uv) => {
          const p = fromPlaneUv(uv, sketch.plane, sketch.placement);
          return [p.x, p.y, p.z] as Pt;
        });
        const isConst = spline.construction === true || sketch.entities[spline.id]?.construction === true;
        lines.push({
          featureId: feature.id,
          lineId: spline.id,
          plane: sketch.plane,
          placement: sketch.placement,
          points: world,
          isSpline: true,
          ...(isConst ? { construction: true } : {}),
        });
      } catch {
      }
    }
    for (const text of sketch.texts ?? []) {
      const isConst = text.construction === true;
      for (let ci = 0; ci < text.contours.length; ci += 1) {
        const ring = text.contours[ci]!;
        if (ring.length < 3) continue;
        const world: Pt[] = ring.map((uv) => {
          const p = fromPlaneUv(uv, sketch.plane, sketch.placement);
          return [p.x, p.y, p.z] as Pt;
        });
        world.push(world[0]!);
        lines.push({
          featureId: feature.id,
          lineId: text.id,
          plane: sketch.plane,
          placement: sketch.placement,
          points: world,
          isText: true,
          ...(isConst ? { construction: true } : {}),
        });
      }
    }
  }
  return lines;
}

/** Blue lines on screen: every stored segment that the timeline still shows. */
export function sketchStrokes(doc: DocumentModel, plane?: PlaneId): Pt[][] {
  return sketchInk(doc, plane).map((line) => line.points);
}

export function samePoint(a: Pt, b: Pt, epsilon = 0.02): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= epsilon;
}
