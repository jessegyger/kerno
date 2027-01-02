/**
 * Sketch commands. The mouse and a machine call send the same objects.
 */
import { z } from 'zod';
import { DocumentModel, FeatureNode } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName, withFeatureVisible } from '../core/document/edit';
import { asExprString, ExprInputSchema, lengthMm, parameterContext, toExpression } from '../core/expressions/parameters';
import { globalCommandRegistry } from '../core/commands/registry';
import { TopoRefSchema } from '../core/naming/topoRef';
import {
  dimensionFromInput,
  emptyOutlineState,
  reflectPoint,
  resolveOutline,
  segmentOf,
  type OutlineConstraint,
  type OutlineSegmentRef,
  type OutlineState,
} from './outlineEdit';
import { sketchParamsFromOutline } from './outlineProfile';
import {
  AXIS_U_ID,
  AXIS_V_ID,
  CONSTRAINT_KINDS,
  DIMENSION_KINDS,
  ORIGIN_POINT_ID,
  type ConstraintKind,
  type ConstraintSense,
  type SketchConstraint,
  type SketchDimension,
  type SketchEntity,
} from './constraints';
import {
  angleRadians,
  findSketch,
  hydrateSketchGeometry,
  lineUv,
  lineWorld,
  SketchArc,
  SketchCircle,
  SketchEllipse,
  SketchHost,
  SketchLine,
  SketchParams,
  SketchRecord,
  SketchSpline,
  SketchSvgGroup,
} from './model';
import { clampPolygonSides, polygonVertices } from './polygon';
import { SketchPlacement } from './placement';
import { computeOffsetForMode } from './offset';
import {
  adoptOffsetDimension,
  breakOffsetsForReplace,
  buildOffsetRelation,
  deleteOffsetRelation,
  offsetMemberIds,
  offsetsAfterDimensionRemoval,
  prepareOffsetDrag,
  OFFSET_CONSTRAINT_PREFIX,
  unhookOffsetRelation,
} from './offsetRelation';
import {
  assertCornerConsumers,
  cornersRemovedBy,
  deleteCornerRelation,
  prepareCornerDrag,
  upsertCornerRelation,
} from './cornerRelation';
import {
  assertMirrorConsumers,
  deleteMirrorRelation,
  mirrorsRemovedBy,
  prepareMirrorDrag,
  unhookMirrorRelation,
  upsertMirrorRelation,
} from './mirrorRelation';
import {
  deletePatternRelation,
  preparePatternDrag,
  solveAndRebuildSketch,
  unhookPatternRelation,
  updatePatternRelation,
} from './patternRelation';
import { applySketchMoveCopy } from './sketchMove';
import { applySketchPatternRect } from './patternRect';
import { applySketchPatternCirc } from './patternCirc';
import { applySketchPatternPath } from './patternPath';
import type { DragTarget } from './solver';
import { propagateSketchEntityLinks } from './externalRefs';
import type { PlaneId } from './store';

const PLANE = z.enum(['xy', 'xz', 'yz']);

const DATUM: Record<PlaneId, string> = {
  xy: 'dat_plane_xy',
  xz: 'dat_plane_xz',
  yz: 'dat_plane_yz',
};

const Vec3 = z.tuple([z.number(), z.number(), z.number()]);

export const ExternalSketchRefSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('topoEdge'),
    topo: TopoRefSchema,
    part: z.enum(['center', 'start', 'end', 'mid', 'whole']),
  }),
  z.object({
    kind: z.literal('sketchEntity'),
    sketchId: z.string(),
    entityId: z.string(),
    part: z.enum(['center', 'p1', 'p2', 'mid']).optional(),
  }),
]);

export const ConstraintSenseSchema = z.object({
  tangentInside: z.boolean().optional(),
  angleSupplement: z.boolean().optional(),
  sideSign: z.union([z.literal(1), z.literal(-1)]).optional(),
  angleSense: z.union([z.literal(1), z.literal(-1)]).optional(),
  rev1: z.boolean().optional(),
  rev2: z.boolean().optional(),
  arcCcw: z.boolean().optional(),
  fixedCoords: z
    .record(z.string(), z.union([z.tuple([z.number(), z.number()]), z.number()]))
    .optional(),
  externalRef: ExternalSketchRefSchema.optional(),
});

export const InlineConstraintSchema = z.object({
  id: z.string().optional(),
  kind: z.enum(CONSTRAINT_KINDS),
  refs: z.array(z.string()).min(1),
  inferred: z.boolean().optional(),
  sense: ConstraintSenseSchema.optional(),
});

export const InlineDimensionSchema = z.object({
  id: z.string().optional(),
  kind: z.enum(DIMENSION_KINDS),
  refs: z.array(z.string()).min(1),
  expr: ExprInputSchema,
  driving: z.boolean().optional(),
  sense: ConstraintSenseSchema.optional(),
  textPos: z.tuple([z.number(), z.number()]).optional(),
});

function inferConstraintSense(
  kind: ConstraintKind,
  refs: string[],
  entities: SketchParams['entities'],
  solved: SketchParams['solved'],
): ConstraintSense | undefined {
  if (!entities || !solved) return undefined;
  if (kind === 'tangent' && refs.length >= 2) {
    const e0 = entities[refs[0]];
    const e1 = entities[refs[1]];
    if (
      (e0?.kind === 'circle' || e0?.kind === 'arc') &&
      (e1?.kind === 'circle' || e1?.kind === 'arc')
    ) {
      const c0 = solved[e0.center];
      const c1 = solved[e1.center];
      const r0 = solved[e0.id]?.[2] ?? e0.radius;
      const r1 = solved[e1.id]?.[2] ?? e1.radius;
      if (c0 && c1) {
        const d = Math.hypot(c1[0] - c0[0], c1[1] - c0[1]);
        const extDist = Math.abs(d - (r0 + r1));
        const intDist = Math.abs(d - Math.abs(r0 - r1));
        return { tangentInside: intDist < extDist };
      }
    }
  }
  return undefined;
}

function updateSketchFeatureWithSolve(
  doc: DocumentModel,
  feature: FeatureNode,
  rawParams: SketchParams,
  dragTargets?: DragTarget[],
): DocumentModel {
  const ctx = parameterContext(doc);
  // The original solves first. Patterns, fillets, mirrors, then offsets rebuild from that result.
  const { params: withOffsets, result } = solveAndRebuildSketch(feature, rawParams, ctx, dragTargets);
  const features = doc.features.slice();
  const index = features.findIndex((f) => f.id === feature.id);
  features[index] = {
    ...feature,
    params: {
      ...feature.params,
      ...withOffsets,
      preSolved: false,
    },
    status: result.status === 'conflict' ? 'warning' : 'ok',
    statusMessage:
      result.status === 'conflict'
        ? `Conflicting constraints: ${result.conflicting.join(', ')}`
        : undefined,
  };
  return propagateSketchEntityLinks(
    {
      ...doc,
      features,
    },
    feature.id,
    ctx,
  );
}

const XyPoint = z.tuple([z.number(), z.number()]);

function isXyPoint(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'number' && typeof value[1] === 'number';
}

/** A rectangle may arrive as one loop of points, or as a list of loops. */
function coerceOutline(value: unknown): unknown {
  if (Array.isArray(value) && value.length > 0 && value.every(isXyPoint)) return [value];
  return value;
}

const OutlineSchema = z.preprocess(
  coerceOutline,
  z.array(z.array(XyPoint).min(3)).min(1),
);

const OutlineCurveSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('line'), a: z.tuple([z.number(), z.number()]), b: z.tuple([z.number(), z.number()]) }),
  z.object({ kind: z.literal('circle'), center: z.tuple([z.number(), z.number()]), radius: z.number().positive() }),
  z.object({
    kind: z.literal('arc'),
    start: z.tuple([z.number(), z.number()]),
    mid: z.tuple([z.number(), z.number()]),
    end: z.tuple([z.number(), z.number()]),
    center: z.tuple([z.number(), z.number()]),
    radius: z.number().positive(),
  }),
  z.object({
    kind: z.literal('polyline'),
    points: z.array(z.tuple([z.number(), z.number()])).min(2),
    closed: z.boolean().optional(),
  }),
]);

const CreateSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  plane: PLANE,
  planeDatumId: z.string().optional(),
  placement: z
    .object({
      origin: Vec3,
      x: Vec3,
      y: Vec3,
      normal: Vec3,
    })
    .optional(),
  outline: OutlineSchema.optional(),
  outlineCurves: z.array(z.array(OutlineCurveSchema)).optional(),
  /**
   * Dimensions on an outline loop, by vertex index. The loop stays the profile.
   * a and b are vertex indexes. expr is "20", "20 mm", or { expr, unit }.
   */
  outlineDimensions: z
    .array(
      z.object({
        loop: z.number().int().nonnegative(),
        kind: z.enum(['distance', 'horizontalDistance', 'verticalDistance']),
        a: z.number().int().nonnegative(),
        b: z.number().int().nonnegative(),
        expr: ExprInputSchema,
      }),
    )
    .optional(),
  /** Constraints on an outline loop, by segment index. Segment i joins vertex i to vertex i + 1. */
  outlineConstraints: z
    .array(
      z.object({
        loop: z.number().int().nonnegative(),
        kind: z.enum(['horizontal', 'vertical', 'equal', 'perpendicular', 'parallel', 'fix']),
        segments: z.array(z.number().int().nonnegative()).min(1),
      }),
    )
    .optional(),
  host: TopoRefSchema.optional(),
});

const OutlineSegmentSchema = z.object({
  loop: z.number().int().nonnegative(),
  segmentIndex: z.number().int().nonnegative(),
});

globalCommandRegistry.register({
  type: 'sketch.create',
  version: 1,
  description:
    'Creates a sketch on an origin plane or a solid face and puts it on the timeline. Pass outline as one loop of [x, y] points, or as a list of loops, in millimeters on the sketch plane. Example: outline [[[0,0],[30,0],[30,40],[0,40]]]. A rectangle becomes the rectangle tool: four lines, corner constraints, and two driving dimensions, width and height. Do not put a dimension on each line. Any other outline becomes one line per edge, with a driving dimension only on a size that was given. This is the same on a face: host attaches the sketch to that face, and the outline still becomes those lines. outlineDimensions and outlineConstraints set those sizes (loop 0, vertex 0 to 1, segment 0). solid.extrude can omit lines. Lengths accept "20", "20 mm", or {expr, unit}.',
  schema: CreateSchema,
  execute: (doc, params, meta) => {
    const plane = params.plane as PlaneId;
    const placement = params.placement as SketchPlacement | undefined;
    const outline = params.outline as [number, number][][] | undefined;
    const outlineCurves = params.outlineCurves;
    const host = params.host as SketchHost | undefined;
    const ctx = parameterContext(doc);
    let outlineState: OutlineState | undefined;
    let solvedOutline = outline;
    if (outline && outline.length > 0) {
      outlineState = emptyOutlineState(outline);
      outlineState.dimensions = (params.outlineDimensions ?? []).map((dimension) =>
        dimensionFromInput(dimension.loop, dimension.kind, dimension.a, dimension.b, dimension.expr),
      );
      outlineState.constraints = (params.outlineConstraints ?? []) as OutlineConstraint[];
      solvedOutline = resolveOutline(outlineState, ctx);
    }
    const planeDatumId = params.planeDatumId;
    const featId = params.id || mintId('feat_');
    // A face the person clicked stays the face border. A rectangle the model
    // draws on that face is the same rectangle tool as one on the origin plane.
    const faceBorder = Boolean(host) && meta?.source !== 'ai';
    const realProfile =
      !faceBorder && outline && outline.length > 0
        ? sketchParamsFromOutline(plane, featId, outline, outlineState?.dimensions ?? [], placement, ctx)
        : null;
    const feat: FeatureNode = {
      id: featId,
      type: 'sketch',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'sketch', 'Sketch'),
      suppressed: false,
      params: (realProfile ?? {
        plane,
        lines: [] as SketchParams['lines'],
        ...(placement ? { placement } : {}),
        ...(solvedOutline && solvedOutline.length > 0 ? { outline: solvedOutline } : {}),
        ...(outlineCurves && outlineCurves.length > 0 ? { outlineCurves } : {}),
        ...(outlineState ? { outlineState } : {}),
      }) as unknown as Record<string, unknown>,
      refs: {
        ...(planeDatumId
          ? { plane: { kind: 'datum', id: planeDatumId } }
          : placement
            ? {}
            : { plane: { kind: 'datum', id: DATUM[plane] } }),
        ...(host ? { host } : {}),
      },
      status: 'ok',
    };
    const inserted = insertFeature(doc, feat);
    if (!realProfile) return inserted;
    return updateSketchFeatureWithSolve(inserted, feat, realProfile);
  },
});

const AddLineSchema = z.object({
  sketch: z.string(),
  id: z.string().optional(),
  plane: PLANE,
  start: z.tuple([z.number(), z.number()]),
  length: ExprInputSchema,
  angle: ExprInputSchema,
  construction: z.boolean().optional(),
  implicitHost: z.boolean().optional(),
  constraints: z.array(InlineConstraintSchema).optional(),
  dimensions: z.array(InlineDimensionSchema).optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addLine',
  version: 1,
  description: 'Adds one line to a sketch. Length and angle are expressions. Start is millimeters on the sketch plane.',
  schema: AddLineSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.plane !== params.plane) {
      throw new Error(`Sketch ${found.sketch.name} is on the ${found.sketch.plane} plane.`);
    }
    const ctx = parameterContext(doc);
    const lineId = params.id || mintId('ln_');
    const line: SketchLine = {
      id: lineId,
      start: [params.start[0], params.start[1]],
      length: toExpression(params.length, 'length'),
      angle: toExpression(params.angle, 'angle'),
      ...(params.construction ? { construction: true } : {}),
      ...(params.implicitHost ? { implicitHost: true } : {}),
      p1: `${lineId}_p1`,
      p2: `${lineId}_p2`,
    };
    const ends = lineWorld(found.sketch.plane, line, ctx, found.sketch.placement);
    const length = Math.hypot(ends.end[0] - ends.start[0], ends.end[1] - ends.start[1], ends.end[2] - ends.start[2]);
    if (length <= 0) throw new Error('Line length must be greater than zero.');

    const nextConstraints: Record<string, SketchConstraint> = { ...found.sketch.constraints };
    for (const c of params.constraints ?? []) {
      const cid = c.id || mintId('con_');
      nextConstraints[cid] = {
        id: cid,
        kind: c.kind,
        refs: c.refs,
        ...(c.inferred ? { inferred: true } : {}),
        ...(c.sense ? { sense: c.sense } : {}),
      };
    }

    const nextDimensions: Record<string, SketchDimension> = { ...found.sketch.dimensions };
    for (const d of params.dimensions ?? []) {
      const did = d.id || mintId('dim_');
      const unit = d.kind === 'angle' ? 'angle' : 'length';
      nextDimensions[did] = {
        id: did,
        kind: d.kind,
        refs: d.refs,
        expr: toExpression(d.expr, unit),
        driving: d.driving !== false,
        ...(d.sense ? { sense: d.sense } : {}),
      };
    }

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: [...found.sketch.lines, line],
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const AddPointSchema = z.object({
  sketch: z.string(),
  id: z.string().optional(),
  plane: PLANE,
  uv: z.tuple([z.number(), z.number()]),
  construction: z.boolean().optional(),
  virtual: z.boolean().optional(),
  constraints: z.array(InlineConstraintSchema).optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addPoint',
  version: 1,
  description: 'Adds a point entity (such as a center point) to a sketch with optional constraints.',
  schema: AddPointSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.plane !== params.plane) {
      throw new Error(`Sketch ${found.sketch.name} is on the ${found.sketch.plane} plane.`);
    }
    const ptId = params.id || mintId('pt_');
    const nextEntities: Record<string, SketchEntity> = {
      ...found.sketch.entities,
      [ptId]: {
        id: ptId,
        kind: 'point',
        x: params.uv[0],
        y: params.uv[1],
        ...(params.construction ? { construction: true } : {}),
        ...(params.virtual ? { virtual: true } : {}),
      },
    };
    const nextSolved: Record<string, number[]> = {
      ...found.sketch.solved,
      [ptId]: [params.uv[0], params.uv[1]],
    };
    const nextConstraints: Record<string, SketchConstraint> = { ...found.sketch.constraints };
    for (const c of params.constraints ?? []) {
      const cid = c.id || mintId('con_');
      nextConstraints[cid] = {
        id: cid,
        kind: c.kind,
        refs: c.refs,
        ...(c.inferred ? { inferred: true } : {}),
        ...(c.sense ? { sense: c.sense } : {}),
      };
    }

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: nextEntities,
      constraints: nextConstraints,
      dimensions: found.sketch.dimensions,
      solved: nextSolved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const AddCircleSchema = z.object({
  sketch: z.string(),
  id: z.string().optional(),
  plane: PLANE,
  center: z.tuple([z.number(), z.number()]),
  radius: ExprInputSchema,
  construction: z.boolean().optional(),
  implicitHost: z.boolean().optional(),
  constraints: z.array(InlineConstraintSchema).optional(),
  dimensions: z.array(InlineDimensionSchema).optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addCircle',
  version: 1,
  description: 'Adds a true circle to a sketch. Center is plane coordinates in millimeters, radius is an expression.',
  schema: AddCircleSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.plane !== params.plane) {
      throw new Error(`Sketch ${found.sketch.name} is on the ${found.sketch.plane} plane.`);
    }
    const ctx = parameterContext(doc);
    const r = lengthMm(params.radius, ctx);
    if (r <= 0) throw new Error('Circle radius must be greater than zero.');

    const circleId = params.id || mintId('cir_');
    const circle: SketchCircle = {
      id: circleId,
      center: [params.center[0], params.center[1]],
      radius: toExpression(params.radius, 'length'),
      ...(params.construction ? { construction: true } : {}),
      ...(params.implicitHost ? { implicitHost: true } : {}),
      centerId: `${circleId}_c`,
    };

    const nextConstraints: Record<string, SketchConstraint> = { ...found.sketch.constraints };
    for (const c of params.constraints ?? []) {
      const cid = c.id || mintId('con_');
      nextConstraints[cid] = {
        id: cid,
        kind: c.kind,
        refs: c.refs,
        ...(c.inferred ? { inferred: true } : {}),
        ...(c.sense ? { sense: c.sense } : {}),
      };
    }

    const nextDimensions: Record<string, SketchDimension> = { ...found.sketch.dimensions };
    for (const d of params.dimensions ?? []) {
      const did = d.id || mintId('dim_');
      const unit = d.kind === 'angle' ? 'angle' : 'length';
      nextDimensions[did] = {
        id: did,
        kind: d.kind,
        refs: d.refs,
        expr: toExpression(d.expr, unit),
        driving: d.driving !== false,
        ...(d.sense ? { sense: d.sense } : {}),
      };
    }

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: [...found.sketch.circles, circle],
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const AddEllipseSchema = z.object({
  sketch: z.string(),
  id: z.string().optional(),
  plane: PLANE,
  start: z.tuple([z.number(), z.number()]),
  end: z.tuple([z.number(), z.number()]),
  minor: ExprInputSchema,
  construction: z.boolean().optional(),
  constraints: z.array(InlineConstraintSchema).optional(),
  dimensions: z.array(InlineDimensionSchema).optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addEllipse',
  version: 1,
  description:
    'Adds an ellipse to a sketch. Start and end are the major axis in plane coordinates in millimeters; minor is the half width across it, as an expression.',
  schema: AddEllipseSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.plane !== params.plane) {
      throw new Error(`Sketch ${found.sketch.name} is on the ${found.sketch.plane} plane.`);
    }
    const ctx = parameterContext(doc);
    const b = lengthMm(params.minor, ctx);
    if (b <= 0) throw new Error('Ellipse minor radius must be greater than zero.');
    const axisStart: [number, number] = [params.start[0], params.start[1]];
    const axisEnd: [number, number] = [params.end[0], params.end[1]];
    if (Math.hypot(axisEnd[0] - axisStart[0], axisEnd[1] - axisStart[1]) <= 1e-6) {
      throw new Error('Ellipse major axis must have a length.');
    }

    const ellipseId = params.id || mintId('ell_');
    const ellipse: SketchEllipse = {
      id: ellipseId,
      start: axisStart,
      end: axisEnd,
      minor: toExpression(params.minor, 'length'),
      ...(params.construction ? { construction: true } : {}),
      p1: `${ellipseId}_p1`,
      p2: `${ellipseId}_p2`,
    };

    const nextConstraints: Record<string, SketchConstraint> = { ...found.sketch.constraints };
    for (const c of params.constraints ?? []) {
      const cid = c.id || mintId('con_');
      nextConstraints[cid] = {
        id: cid,
        kind: c.kind,
        refs: c.refs,
        ...(c.inferred ? { inferred: true } : {}),
        ...(c.sense ? { sense: c.sense } : {}),
      };
    }

    const nextDimensions: Record<string, SketchDimension> = { ...found.sketch.dimensions };
    for (const d of params.dimensions ?? []) {
      const did = d.id || mintId('dim_');
      const unit = d.kind === 'angle' ? 'angle' : 'length';
      nextDimensions[did] = {
        id: did,
        kind: d.kind,
        refs: d.refs,
        expr: toExpression(d.expr, unit),
        driving: d.driving !== false,
        ...(d.sense ? { sense: d.sense } : {}),
      };
    }

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      ellipses: [...found.sketch.ellipses, ellipse],
      entities: found.sketch.entities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const AddArcSchema = z.object({
  sketch: z.string(),
  id: z.string().optional(),
  plane: PLANE,
  start: z.tuple([z.number(), z.number()]),
  end: z.tuple([z.number(), z.number()]),
  mid: z.tuple([z.number(), z.number()]),
  construction: z.boolean().optional(),
  implicitHost: z.boolean().optional(),
  constraints: z.array(InlineConstraintSchema).optional(),
  dimensions: z.array(InlineDimensionSchema).optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addArc',
  version: 1,
  description: 'Adds a 3-point circular arc to a sketch. Start, end, and mid/peak are plane coordinates in millimeters.',
  schema: AddArcSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.plane !== params.plane) {
      throw new Error(`Sketch ${found.sketch.name} is on the ${found.sketch.plane} plane.`);
    }
    const chord = Math.hypot(params.end[0] - params.start[0], params.end[1] - params.start[1]);
    if (chord < 1e-6) throw new Error('Arc start and end points must be distinct.');

    const arcId = params.id || mintId('arc_');
    const arc: SketchArc = {
      id: arcId,
      start: [params.start[0], params.start[1]],
      end: [params.end[0], params.end[1]],
      mid: [params.mid[0], params.mid[1]],
      ...(params.construction ? { construction: true } : {}),
      ...(params.implicitHost ? { implicitHost: true } : {}),
      p1: `${arcId}_p1`,
      p2: `${arcId}_p2`,
      centerId: `${arcId}_c`,
    };

    const nextConstraints: Record<string, SketchConstraint> = { ...found.sketch.constraints };
    for (const c of params.constraints ?? []) {
      const cid = c.id || mintId('con_');
      nextConstraints[cid] = {
        id: cid,
        kind: c.kind,
        refs: c.refs,
        ...(c.inferred ? { inferred: true } : {}),
        ...(c.sense ? { sense: c.sense } : {}),
      };
    }

    const nextDimensions: Record<string, SketchDimension> = { ...found.sketch.dimensions };
    for (const d of params.dimensions ?? []) {
      const did = d.id || mintId('dim_');
      const unit = d.kind === 'angle' ? 'angle' : 'length';
      nextDimensions[did] = {
        id: did,
        kind: d.kind,
        refs: d.refs,
        expr: toExpression(d.expr, unit),
        driving: d.driving !== false,
        ...(d.sense ? { sense: d.sense } : {}),
      };
    }

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: [...found.sketch.arcs, arc],
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const RemoveLinesSchema = z.object({
  sketch: z.string(),
  lines: z.array(z.string()).min(1),
});

globalCommandRegistry.register({
  type: 'sketch.removeLines',
  version: 1,
  description: 'Removes sketch lines, circles, arcs, or splines by id.',
  schema: RemoveLinesSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const drop = new Set(params.lines);
    const lines = found.sketch.lines.filter((line) => !drop.has(line.id));
    const circles = found.sketch.circles.filter((circle) => !drop.has(circle.id));
    const arcs = found.sketch.arcs.filter((arc) => !drop.has(arc.id));
    const splines = found.sketch.splines.filter((spline) => !drop.has(spline.id));
    if (
      lines.length === found.sketch.lines.length &&
      circles.length === found.sketch.circles.length &&
      arcs.length === found.sketch.arcs.length &&
      splines.length === found.sketch.splines.length
    ) return doc;

    const ctx = parameterContext(doc);
    const hydrated = hydrateSketchGeometry(
      lines,
      circles,
      arcs,
      found.sketch.entities,
      found.sketch.constraints,
      found.sketch.dimensions,
      found.sketch.solved,
      ctx,
      splines,
    );
    const nextEntities = { ...hydrated.entities };
    const nextConstraints = { ...hydrated.constraints };
    const nextDimensions = { ...hydrated.dimensions };
    const nextSolved = { ...hydrated.solved };
    const isDatum = (r: string) => r === ORIGIN_POINT_ID || r === AXIS_U_ID || r === AXIS_V_ID;
    const droppedPoints = new Set<string>();
    for (const [id, ent] of Object.entries(nextEntities)) {
      if (ent.kind !== 'point' || ent.ownerId) continue;
      if (ent.virtual) {
        const pocCount = Object.values(nextConstraints).filter(
          (c) => c.kind === 'pointOnCurve' && c.refs.includes(id),
        ).length;
        if (pocCount < 2) droppedPoints.add(id);
      } else if (ent.construction) {
        const hadPriorRef =
          Object.values(found.sketch.constraints).some((c) => c.refs.includes(id)) ||
          Object.values(found.sketch.dimensions).some((d) => d.refs.includes(id));
        const hasNonDatumRef =
          Object.values(nextConstraints).some(
            (c) => c.refs.includes(id) && c.refs.some((r) => r !== id && !isDatum(r)),
          ) ||
          Object.values(nextDimensions).some(
            (d) => d.refs.includes(id) && d.refs.some((r) => r !== id && !isDatum(r)),
          );
        if (hadPriorRef && !hasNonDatumRef) droppedPoints.add(id);
      }
    }
    if (droppedPoints.size > 0) {
      for (const pid of droppedPoints) {
        delete nextEntities[pid];
        delete nextSolved[pid];
      }
      for (const [cid, c] of Object.entries(nextConstraints)) {
        if (c.refs.some((r) => droppedPoints.has(r))) delete nextConstraints[cid];
      }
      for (const [did, d] of Object.entries(nextDimensions)) {
        if (d.refs.some((r) => droppedPoints.has(r))) delete nextDimensions[did];
      }
    }
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines,
      circles,
      arcs,
      splines,
      entities: nextEntities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: nextSolved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const AddConstraintSchema = z.object({
  sketch: z.string(),
  id: z.string().optional(),
  kind: z.enum(CONSTRAINT_KINDS),
  refs: z.array(z.string()).min(1),
  inferred: z.boolean().optional(),
  sense: ConstraintSenseSchema.optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addConstraint',
  version: 1,
  description: 'Adds a geometric constraint (coincident, midpoint, horizontal, vertical, parallel, perpendicular, tangent, concentric, collinear, equal, fix, pointOnCurve, symmetric) to a sketch and solves it.',
  schema: AddConstraintSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const cid = params.id || mintId('con_');
    const sense =
      params.sense ??
      inferConstraintSense(params.kind, params.refs, found.sketch.entities, found.sketch.solved);
    const constraint: SketchConstraint = {
      id: cid,
      kind: params.kind,
      refs: params.refs,
      ...(params.inferred ? { inferred: true } : {}),
      ...(sense ? { sense } : {}),
    };
    const nextConstraints: Record<string, SketchConstraint> = {
      ...found.sketch.constraints,
      [cid]: constraint,
    };
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: nextConstraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const AddConstraintsBatchSchema = z.object({
  sketch: z.string(),
  skipSolve: z.boolean().optional(),
  constraints: z
    .array(
      z.object({
        id: z.string().optional(),
        kind: z.enum(CONSTRAINT_KINDS),
        refs: z.array(z.string()).min(1),
        inferred: z.boolean().optional(),
        sense: ConstraintSenseSchema.optional(),
      }),
    )
    .optional(),
  dimensions: z
    .array(
      z.object({
        id: z.string().optional(),
        kind: z.enum(DIMENSION_KINDS),
        refs: z.array(z.string()).min(1),
        expr: ExprInputSchema,
        driving: z.boolean().optional(),
        sense: ConstraintSenseSchema.optional(),
        textPos: z.tuple([z.number(), z.number()]).optional(),
      }),
    )
    .optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addConstraintsBatch',
  version: 1,
  description: 'Adds a batch of geometric constraints and dimensions to a sketch and solves once.',
  schema: AddConstraintsBatchSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const nextConstraints: Record<string, SketchConstraint> = { ...found.sketch.constraints };
    for (const item of params.constraints ?? []) {
      const cid = item.id || mintId('con_');
      const sense =
        item.sense ??
        inferConstraintSense(item.kind, item.refs, found.sketch.entities, found.sketch.solved);
      nextConstraints[cid] = {
        id: cid,
        kind: item.kind,
        refs: item.refs,
        ...(item.inferred ? { inferred: true } : {}),
        ...(sense ? { sense } : {}),
      };
    }
    const nextDimensions: Record<string, SketchDimension> = { ...found.sketch.dimensions };
    for (const item of params.dimensions ?? []) {
      const did = item.id || mintId('dim_');
      const unit = item.kind === 'angle' ? 'angle' : 'length';
      nextDimensions[did] = {
        id: did,
        kind: item.kind,
        refs: item.refs,
        expr: toExpression(item.expr, unit),
        driving: item.driving !== false,
        ...(item.sense ? { sense: item.sense } : {}),
        ...(item.textPos ? { textPos: item.textPos } : {}),
      };
    }
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    if (params.skipSolve) {
      const features = doc.features.slice();
      const index = features.findIndex((f) => f.id === found.feature.id);
      features[index] = {
        ...found.feature,
        params: {
          ...found.feature.params,
          ...rawParams,
          preSolved: true,
        },
        status: 'ok',
        statusMessage: undefined,
      };
      return { ...doc, features };
    }
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const RemoveConstraintSchema = z.object({
  sketch: z.string(),
  ids: z.array(z.string()).min(1),
});

globalCommandRegistry.register({
  type: 'sketch.removeConstraint',
  version: 1,
  description: 'Removes one or more geometric constraints or dimensions from a sketch by id.',
  schema: RemoveConstraintSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    // An offset mark is not a stored constraint. Deleting it unhooks the offset:
    // the curves stay, the distance lock goes, and the freed loop keeps its corners.
    let currentDoc = doc;
    let current = found;
    let unhooked = false;
    for (const id of params.ids) {
      if (!id.startsWith(OFFSET_CONSTRAINT_PREFIX)) continue;
      const relationId = id.slice(OFFSET_CONSTRAINT_PREFIX.length);
      if (!current.sketch.offsets?.some((relation) => relation.id === relationId)) continue;
      const raw = unhookOffsetRelation(current.sketch, relationId);
      currentDoc = updateSketchFeatureWithSolve(currentDoc, current.feature, raw);
      const next = findSketch(currentDoc, params.sketch);
      if (!next) return currentDoc;
      current = next;
      unhooked = true;
    }
    const drop = new Set(params.ids.filter((id) => !id.startsWith(OFFSET_CONSTRAINT_PREFIX)));
    const nextConstraints: Record<string, SketchConstraint> = {};
    let removedAny = false;
    for (const [id, con] of Object.entries(current.sketch.constraints)) {
      if (drop.has(id)) {
        removedAny = true;
      } else {
        nextConstraints[id] = con;
      }
    }
    const nextDimensions: Record<string, SketchDimension> = {};
    for (const [id, dim] of Object.entries(current.sketch.dimensions)) {
      if (drop.has(id)) {
        removedAny = true;
      } else {
        nextDimensions[id] = dim;
      }
    }
    if (!removedAny) return unhooked ? currentDoc : doc;

    const keptOffsets = offsetsAfterDimensionRemoval(
      current.sketch.offsets,
      current.sketch.dimensions,
      drop,
      parameterContext(currentDoc),
    );
    const rawParams: SketchParams = {
      plane: current.sketch.plane,
      lines: current.sketch.lines,
      circles: current.sketch.circles,
      arcs: current.sketch.arcs,
      splines: current.sketch.splines,
      entities: current.sketch.entities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: current.sketch.solved,
      ...(keptOffsets ? { offsets: keptOffsets } : {}),
      ...(current.sketch.placement ? { placement: current.sketch.placement } : {}),
      ...(current.sketch.outline.length ? { outline: current.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(currentDoc, current.feature, rawParams);
  },
});

const AddDimensionSchema = z.object({
  sketch: z.string(),
  id: z.string().optional(),
  kind: z.enum(DIMENSION_KINDS),
  refs: z.array(z.string()).min(1),
  expr: ExprInputSchema,
  driving: z.boolean().optional(),
  sense: ConstraintSenseSchema.optional(),
  textPos: z.tuple([z.number(), z.number()]).optional(),
  trimmedLine: z.boolean().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addDimension',
  version: 1,
  description: 'Adds or updates a driving or reference dimension constraint on a sketch.',
  schema: AddDimensionSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const did = params.id || mintId('dim_');
    const existing = found.sketch.dimensions[did];
    const unit = params.kind === 'angle' ? 'angle' : 'length';
    const nextSense = params.sense ?? existing?.sense;
    const nextTextPos = params.textPos ?? existing?.textPos;
    const drafted: SketchDimension = {
      id: did,
      kind: params.kind,
      refs: params.refs,
      expr: toExpression(params.expr, unit),
      driving: params.driving !== false,
      ...(existing?.offset ? { offset: true } : {}),
      ...(params.trimmedLine || existing?.trimmedLine ? { trimmedLine: true } : {}),
      ...(nextSense ? { sense: nextSense } : {}),
      ...(nextTextPos ? { textPos: nextTextPos } : {}),
    };
    const adopted = adoptOffsetDimension(found.sketch, drafted, parameterContext(doc));
    const dim = adopted.dimension;
    const nextDimensions: Record<string, SketchDimension> = {
      ...found.sketch.dimensions,
      [did]: dim,
    };
    const isTextPosOnlyUpdate =
      Boolean(existing) &&
      !adopted.offsets &&
      existing.kind === dim.kind &&
      existing.driving === dim.driving &&
      existing.sense === dim.sense &&
      Boolean(existing.offset) === Boolean(dim.offset) &&
      Boolean(existing.trimmedLine) === Boolean(dim.trimmedLine) &&
      existing.expr.expr === dim.expr.expr &&
      existing.expr.unit === dim.expr.unit &&
      existing.refs.length === dim.refs.length &&
      existing.refs.every((r, idx) => r === dim.refs[idx]);
    if (isTextPosOnlyUpdate) {
      const features = doc.features.slice();
      const index = features.findIndex((f) => f.id === found.feature.id);
      features[index] = {
        ...found.feature,
        params: {
          ...found.feature.params,
          dimensions: nextDimensions,
        },
      };
      return { ...doc, features };
    }
    const offsets = adopted.offsets ?? found.sketch.offsets;
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: nextDimensions,
      solved: found.sketch.solved,
      ...(offsets?.length ? { offsets } : {}),
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const MoveEntitiesSchema = z.object({
  sketch: z.string(),
  targets: z
    .array(
      z.object({
        pointId: z.string(),
        x: z.number(),
        y: z.number(),
        lockAxes: z.enum(['xy', 'x', 'y']).optional(),
      }),
    )
    .min(1),
  warmSolved: z.record(z.string(), z.array(z.number())).optional(),
});

function refsAnchorUv(
  refs: string[],
  entities: Record<string, import('./constraints').SketchEntity> | undefined,
  solved: Record<string, number[]> | undefined,
): [number, number] | null {
  if (!solved || refs.length === 0) return null;
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (const id of refs) {
    if (id === '__origin__') {
      count += 1;
      continue;
    }
    const ent = entities?.[id];
    const s = solved[id];
    if (ent?.kind === 'line') {
      const p1 = solved[ent.p1];
      const p2 = solved[ent.p2];
      if (p1 && p2 && p1.length >= 2 && p2.length >= 2) {
        sx += (p1[0] + p2[0]) / 2;
        sy += (p1[1] + p2[1]) / 2;
        count += 1;
        continue;
      }
      if (s && s.length >= 4) {
        sx += (s[0] + s[2]) / 2;
        sy += (s[1] + s[3]) / 2;
        count += 1;
        continue;
      }
    }
    if (s && s.length >= 2) {
      sx += s[0];
      sy += s[1];
      count += 1;
    } else if (ent?.kind === 'point') {
      sx += ent.x;
      sy += ent.y;
      count += 1;
    }
  }
  return count > 0 ? [sx / count, sy / count] : null;
}

export function translateDimensionsOnMove(
  entities: Record<string, import('./constraints').SketchEntity> | undefined,
  prevSolved: Record<string, number[]> | undefined,
  nextSolved: Record<string, number[]> | undefined,
  dimensions: Record<string, SketchDimension> | undefined,
): Record<string, SketchDimension> | undefined {
  if (!dimensions || !prevSolved || !nextSolved) return dimensions;
  let changed = false;
  const out: Record<string, SketchDimension> = {};
  for (const [id, dim] of Object.entries(dimensions)) {
    if (!dim.textPos) {
      out[id] = dim;
      continue;
    }
    const prevAnchor = refsAnchorUv(dim.refs, entities, prevSolved);
    const nextAnchor = refsAnchorUv(dim.refs, entities, nextSolved);
    if (!prevAnchor || !nextAnchor) {
      out[id] = dim;
      continue;
    }
    const dx = nextAnchor[0] - prevAnchor[0];
    const dy = nextAnchor[1] - prevAnchor[1];
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) {
      out[id] = dim;
      continue;
    }
    changed = true;
    out[id] = {
      ...dim,
      textPos: [dim.textPos[0] + dx, dim.textPos[1] + dy],
    };
  }
  return changed ? out : dimensions;
}

globalCommandRegistry.register({
  type: 'sketch.moveEntities',
  version: 1,
  description: 'Drags or moves sketch points/entities while maintaining all active geometric and dimensional constraints.',
  schema: MoveEntitiesSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const ctx = parameterContext(doc);
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: params.warmSolved ?? found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
      ...(found.sketch.offsets?.length ? { offsets: found.sketch.offsets } : {}),
      ...(found.sketch.patterns?.length ? { patterns: found.sketch.patterns } : {}),
      ...(found.sketch.cornerRelations?.length ? { cornerRelations: found.sketch.cornerRelations } : {}),
      ...(found.sketch.mirrors?.length ? { mirrors: found.sketch.mirrors } : {}),
    };
    const withMirrors = prepareMirrorDrag(
      rawParams,
      params.targets.map((target) => target.pointId),
    );
    const withCorners = prepareCornerDrag(
      withMirrors,
      params.targets.map((target) => target.pointId),
    );
    const withOffsets = prepareOffsetDrag(
      withCorners,
      params.targets.map((target) => target.pointId),
    );
    const detached = preparePatternDrag(withOffsets, params.targets);
    const targets = params.targets.map((target) => ({
      ...target,
      pointId: detached.pointMap.get(target.pointId) ?? target.pointId,
    }));
    const { params: regenerated } = solveAndRebuildSketch(found.feature, detached.params, ctx, targets);
    const nextDimensions = translateDimensionsOnMove(
      found.sketch.entities,
      found.sketch.solved,
      regenerated.solved,
      found.sketch.dimensions,
    );
    const features = doc.features.slice();
    const index = features.findIndex((f) => f.id === found.feature.id);
    features[index] = {
      ...found.feature,
      params: {
        ...found.feature.params,
        ...regenerated,
        ...(nextDimensions ? { dimensions: nextDimensions } : {}),
      },
    };
    return {
      ...doc,
      features,
    };
  },
});

const ToggleConstructionSchema = z.object({
  sketch: z.string(),
  entities: z.array(z.string()).min(1),
  construction: z.boolean().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.toggleConstruction',
  version: 1,
  description: 'Toggles or sets the construction flag on sketch entities (lines, circles, arcs). Construction geometry is dotted and never forms profile regions.',
  schema: ToggleConstructionSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const targets = new Set(params.entities);
    const flip = (cur?: boolean) => (params.construction !== undefined ? params.construction : !cur);

    const nextLines = found.sketch.lines.map((line) => {
      if (!targets.has(line.id)) return line;
      const isConst = flip(line.construction || found.sketch.entities[line.id]?.construction);
      return {
        ...line,
        ...(isConst ? { construction: true } : { construction: undefined }),
      };
    });
    const nextCircles = found.sketch.circles.map((circle) => {
      if (!targets.has(circle.id)) return circle;
      const isConst = flip(circle.construction || found.sketch.entities[circle.id]?.construction);
      return {
        ...circle,
        ...(isConst ? { construction: true } : { construction: undefined }),
      };
    });
    const nextArcs = found.sketch.arcs.map((arc) => {
      if (!targets.has(arc.id)) return arc;
      const isConst = flip(arc.construction || found.sketch.entities[arc.id]?.construction);
      return {
        ...arc,
        ...(isConst ? { construction: true } : { construction: undefined }),
      };
    });
    const nextSplines = found.sketch.splines.map((spline) => {
      if (!targets.has(spline.id)) return spline;
      const isConst = flip(spline.construction || found.sketch.entities[spline.id]?.construction);
      return {
        ...spline,
        ...(isConst ? { construction: true } : { construction: undefined }),
      };
    });
    const nextEntities = { ...found.sketch.entities };
    for (const id of targets) {
      if (nextEntities[id]) {
        const isConst = flip(nextEntities[id].construction);
        nextEntities[id] = {
          ...nextEntities[id],
          ...(isConst ? { construction: true } : { construction: undefined }),
        };
      }
    }

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: nextLines,
      circles: nextCircles,
      arcs: nextArcs,
      splines: nextSplines,
      entities: nextEntities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const RevealSchema = z.object({
  id: z.string(),
});

globalCommandRegistry.register({
  type: 'sketch.reveal',
  version: 1,
  description: 'Shows a hidden sketch because it is being edited. Undo hides it and leaves the sketch.',
  schema: RevealSchema,
  execute: (doc, params) => withFeatureVisible(doc, params.id, true),
});

const ReplaceGeometrySchema = z.object({
  sketch: z.string(),
  lines: z.array(z.any()),
  circles: z.array(z.any()),
  arcs: z.array(z.any()),
  splines: z.array(z.any()).optional(),
  constraints: z.record(z.any()),
  dimensions: z.record(z.any()),
});

globalCommandRegistry.register({
  type: 'sketch.replaceGeometry',
  version: 1,
  description: 'Replaces sketch geometry and pruned constraint/dimension refs (used by Trim and Extend).',
  schema: ReplaceGeometrySchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) return doc;
    const ctx = parameterContext(doc);
    const nextLines = params.lines as SketchLine[];
    const nextCircles = params.circles as SketchCircle[];
    const nextArcs = params.arcs as SketchArc[];
    const nextOffsets = breakOffsetsForReplace(
      found.sketch,
      { lines: nextLines, circles: nextCircles, arcs: nextArcs },
      ctx,
    );
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: nextLines,
      circles: nextCircles,
      arcs: nextArcs,
      splines: (params.splines as SketchSpline[] | undefined) ?? found.sketch.splines,
      entities: {},
      constraints: params.constraints as Record<string, SketchConstraint>,
      dimensions: params.dimensions as Record<string, SketchDimension>,
      solved: {},
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
      ...(nextOffsets?.length ? { offsets: nextOffsets } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const MirrorSchema = z
  .object({
    sketch: z.string(),
    entities: z.array(z.union([z.string().min(1), OutlineSegmentSchema])).min(1),
    axisLineId: z.string().optional(),
    axis: OutlineSegmentSchema.optional(),
    /** Set when editing an existing mirror. The same recipe is replaced. */
    mirrorId: z.string().optional(),
  })
  .refine((value) => !!value.axisLineId || !!value.axis, {
    message: 'Mirror needs an axis line id or an outline segment {loop, segmentIndex}.',
  });

globalCommandRegistry.register({
  type: 'sketch.mirror',
  version: 1,
  description:
    'Mirrors sketch entities across a straight line or an outline segment, keeping the originals. entities may be line ids or {loop, segmentIndex}. The mirrored outline loop stays editable and remains a profile.',
  schema: MirrorSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const ctx = parameterContext(doc);
    const segmentEntities = params.entities.filter(isOutlineSegment);
    const lineEntities = params.entities.filter((entity): entity is string => typeof entity === 'string');
    let outlineState = found.sketch.outlineState;
    let outline = found.sketch.outline;
    if (segmentEntities.length > 0 || params.axis) {
      outlineState = editableOutline(found.sketch);
      const resolved = resolveOutline(outlineState, ctx);
      let axisA: [number, number];
      let axisB: [number, number];
      if (params.axis) {
        const segment = segmentOf(resolved[params.axis.loop] ?? [], params.axis.segmentIndex);
        if (!segment) throw new Error(`Outline segment ${params.axis.loop}:${params.axis.segmentIndex} is not on that sketch.`);
        [axisA, axisB] = segment;
      } else {
        const axisLine = found.sketch.lines.find((line) => line.id === params.axisLineId);
        if (!axisLine) throw new Error(`Mirror axis '${params.axisLineId}' must be a valid straight line in sketch '${found.sketch.name}'.`);
        const ends = lineUv(axisLine, ctx);
        axisA = ends.start;
        axisB = ends.end;
      }
      const loops = new Set(segmentEntities.map((entity) => entity.loop));
      if (loops.size === 0) throw new Error('Pass {loop, segmentIndex} for each outline loop to mirror.');
      for (const loop of loops) {
        const source = outlineState.source[loop];
        if (!source) throw new Error(`Outline loop ${loop} is not on that sketch.`);
        outlineState.source.push(source.map((point) => reflectPoint(point, axisA, axisB)));
      }
      outline = resolveOutline(outlineState, ctx);
    }
    if (lineEntities.length === 0 || !params.axisLineId) {
      if (!outlineState) return doc;
      const rawParams: SketchParams = {
        plane: found.sketch.plane,
        lines: found.sketch.lines,
        circles: found.sketch.circles,
        arcs: found.sketch.arcs,
        splines: found.sketch.splines,
        entities: found.sketch.entities,
        constraints: found.sketch.constraints,
        dimensions: found.sketch.dimensions,
        solved: found.sketch.solved,
        ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
        outline,
        outlineState,
      };
      return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
    }
    const axisLine = found.sketch.lines.find((line) => line.id === params.axisLineId);
    if (!axisLine) {
      throw new Error(`Mirror axis '${params.axisLineId}' must be a valid straight line in sketch '${found.sketch.name}'.`);
    }
    const curveIds = [...new Set(lineEntities.filter((id) => id !== params.axisLineId))];
    if (curveIds.length === 0) return doc;
    if (params.mirrorId && !(found.sketch.mirrors ?? []).some((item) => item.id === params.mirrorId)) {
      throw new Error(`No mirror '${params.mirrorId}' in '${found.sketch.name}'.`);
    }
    const relation = {
      id: params.mirrorId ?? mintId('mir_'),
      curveIds,
      axisLineId: params.axisLineId,
    };
    const sketchParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(outline.length ? { outline } : {}),
      ...(outlineState ? { outlineState } : {}),
      ...(found.sketch.patterns?.length ? { patterns: found.sketch.patterns } : {}),
      ...(found.sketch.cornerRelations?.length ? { cornerRelations: found.sketch.cornerRelations } : {}),
      ...(found.sketch.mirrors?.length ? { mirrors: found.sketch.mirrors } : {}),
    };
    const removed = mirrorsRemovedBy(sketchParams, relation);
    const mirrors = upsertMirrorRelation(found.sketch.mirrors ?? [], relation);
    assertMirrorConsumers(doc, found.sketch.id, removed, found.sketch.patterns, found.sketch.cornerRelations, mirrors);
    return updateSketchFeatureWithSolve(doc, found.feature, { ...sketchParams, mirrors });
  },
});

function assertOffsetConsumers(
  doc: DocumentModel,
  sketchId: string,
  sketch: SketchRecord,
  removed: readonly string[],
): void {
  if (removed.length === 0) return;
  const gone = new Set(removed);
  for (const pattern of sketch.patterns ?? []) {
    if (pattern.sourceIds.some((id) => gone.has(id))) {
      throw new Error('A pattern uses geometry this edit removed.');
    }
  }
  for (const mirror of sketch.mirrors ?? []) {
    if (mirror.curveIds.some((id) => gone.has(id)) || gone.has(mirror.axisLineId)) {
      throw new Error('A mirror uses geometry this edit removed.');
    }
  }
  for (const corner of sketch.cornerRelations ?? []) {
    if (corner.corners.some((pick) => gone.has(pick.line1Id) || gone.has(pick.line2Id))) {
      throw new Error('A fillet or chamfer uses geometry this edit removed.');
    }
  }
  const index = doc.features.findIndex((feature) => feature.id === sketchId);
  for (let i = index + 1; i < doc.features.length; i += 1) {
    const feature = doc.features[i];
    const blob = JSON.stringify(feature.params ?? {});
    for (const id of gone) {
      if (!blob.includes(`"${id}"`)) continue;
      throw new Error(`${feature.name || feature.type} uses geometry this edit removed.`);
    }
  }
}

const OffsetSchema = z.object({
  sketch: z.string(),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('curves'), ids: z.array(z.string()).min(1) }),
    z.object({ kind: z.literal('outline'), index: z.number().int().min(0) }),
    z.object({
      kind: z.literal('segment'),
      loop: z.number().int().nonnegative(),
      segmentIndex: z.number().int().nonnegative(),
    }),
    z.object({ kind: z.literal('loop'), index: z.number().int().nonnegative() }),
  ]),
  mode: z.enum(['oneSide', 'symmetric', 'twoSides']).optional(),
  distance: ExprInputSchema,
  distance2: ExprInputSchema.optional(),
  distanceExpr: z.string().optional(),
  distanceExpr2: z.string().optional(),
  dimensioned: z.boolean().optional(),
  /** Set when editing an existing offset. The same recipe is replaced. */
  offsetId: z.string().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.offset',
  version: 1,
  description:
    'Offsets sketch curves, an outline loop, or one outline segment. target {kind:"segment", loop, segmentIndex} or {kind:"loop", index} edits the outline in place so it stays the profile. target {kind:"curves", ids} still offsets line ids. distance accepts "2", "2 mm", or {expr, unit}. Positive distance grows the loop.',
  schema: OffsetSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const ctx = parameterContext(doc);
    const mode = params.mode ?? 'oneSide';
    const distance = lengthMm(params.distance, ctx);
    const distance2 = lengthMm(params.distance2 ?? params.distance, ctx);
    if (params.target.kind === 'segment' || params.target.kind === 'loop') {
      const outlineState = editableOutline(found.sketch);
      outlineState.offsets.push({
        loop: params.target.kind === 'segment' ? params.target.loop : params.target.index,
        ...(params.target.kind === 'segment' ? { segmentIndex: params.target.segmentIndex } : {}),
        distance,
      });
      const rawParams: SketchParams = {
        plane: found.sketch.plane,
        lines: found.sketch.lines,
        circles: found.sketch.circles,
        arcs: found.sketch.arcs,
        splines: found.sketch.splines,
        entities: found.sketch.entities,
        constraints: found.sketch.constraints,
        dimensions: found.sketch.dimensions,
        solved: found.sketch.solved,
        ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
        outline: resolveOutline(outlineState, ctx),
        outlineState,
      };
      return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
    }
    const offset = computeOffsetForMode(
      found.sketch,
      params.target,
      mode,
      distance,
      distance2,
      ctx,
    );
    if (!offset) return doc;
    if (
      offset.lines.length === 0 &&
      offset.circles.length === 0 &&
      offset.arcs.length === 0 &&
      (offset.splines?.length ?? 0) === 0
    ) {
      return doc;
    }
    // A dimensioned offset gets a relation: one dimension drives it and the geometry
    // rebuilds from its source after every edit. Eyeballed arrow drags (dimensioned: false)
    // create unconstrained offset geometry without adding a driving offset dimension.
    const exprFromInput = (input: unknown, evaluated: number): string | undefined => {
      if (typeof input === 'number') return undefined;
      const text = asExprString(input as string | { expr: string; unit: 'length' }).trim();
      if (!text) return undefined;
      if (evaluated < 0 && text.startsWith('-')) {
        const inner = text.slice(1).trim();
        if (/^[A-Za-z0-9_.]+$/.test(inner)) return inner;
      }
      return text;
    };
    const expr1 = params.distanceExpr ?? exprFromInput(params.distance, distance);
    const expr2 =
      params.distanceExpr2 ??
      (params.distance2 !== undefined ? exprFromInput(params.distance2, distance2) : expr1);
    const previous = params.offsetId
      ? (found.sketch.offsets ?? []).find((item) => item.id === params.offsetId)
      : undefined;
    if (params.offsetId && !previous) {
      throw new Error(`No offset '${params.offsetId}' in '${found.sketch.name}'.`);
    }
    const relationId = previous?.id ?? mintId('off_');
    const relationBuild =
      params.dimensioned !== false &&
      (params.target.kind === 'curves' || params.target.kind === 'outline')
        ? buildOffsetRelation({
            relationId,
            mode,
            sourceIds: params.target.kind === 'curves' ? params.target.ids : [],
            ...(params.target.kind === 'outline' ? { outlineIndex: params.target.index } : {}),
            distance1: distance,
            distance2: distance2,
            ...(expr1 ? { expr1 } : {}),
            ...(expr2 ? { expr2 } : {}),
            sketch: found.sketch,
            result: offset,
            ctx,
          })
        : null;
    if (previous && !relationBuild) throw new Error('That offset could not be rebuilt.');
    if (relationBuild) {
      const prefix = `ofl_${relationId}_`;
      const freshIds = new Set(
        [...relationBuild.lines, ...relationBuild.arcs, ...relationBuild.circles].map((curve) => curve.id),
      );
      const removed = previous
        ? [
            ...found.sketch.lines.filter((line) => line.id.startsWith(prefix) && !freshIds.has(line.id)),
            ...found.sketch.arcs.filter((arc) => arc.id.startsWith(prefix) && !freshIds.has(arc.id)),
            ...found.sketch.circles.filter((circle) => circle.id.startsWith(prefix) && !freshIds.has(circle.id)),
          ].map((curve) => curve.id)
        : [];
      assertOffsetConsumers(doc, found.feature.id, found.sketch, removed);
      const keptBroken = (previous?.brokenIds ?? []).filter((id) => freshIds.has(id));
      const relation = keptBroken.length > 0 ? { ...relationBuild.relation, brokenIds: keptBroken } : relationBuild.relation;
      const nextDimensions: Record<string, SketchDimension> = { ...found.sketch.dimensions };
      if (previous?.dimensionId) delete nextDimensions[previous.dimensionId];
      if (previous?.dimension2Id) delete nextDimensions[previous.dimension2Id];
      for (const dim of relationBuild.dimensions) nextDimensions[dim.id] = dim;
      const rawParams: SketchParams = {
        plane: found.sketch.plane,
        lines: [...found.sketch.lines.filter((line) => !previous || !line.id.startsWith(prefix)), ...relationBuild.lines],
        circles: [
          ...found.sketch.circles.filter((circle) => !previous || !circle.id.startsWith(prefix)),
          ...relationBuild.circles,
        ],
        arcs: [...found.sketch.arcs.filter((arc) => !previous || !arc.id.startsWith(prefix)), ...relationBuild.arcs],
        splines: found.sketch.splines,
        entities: found.sketch.entities,
        constraints: found.sketch.constraints,
        dimensions: nextDimensions,
        solved: found.sketch.solved,
        offsets: previous
          ? (found.sketch.offsets ?? []).map((item) => (item.id === previous.id ? relation : item))
          : [...(found.sketch.offsets ?? []), relation],
        ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
        ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
      };
      return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
    }
    const nextConstraints: Record<string, SketchConstraint> = {
      ...found.sketch.constraints,
    };
    for (const con of offset.constraints) {
      nextConstraints[con.id] = con;
    }
    const nextDimensions: Record<string, SketchDimension> = {
      ...found.sketch.dimensions,
    };
    for (const dim of offset.dimensions) {
      nextDimensions[dim.id] = dim;
    }
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: [...found.sketch.lines, ...offset.lines],
      circles: [...found.sketch.circles, ...offset.circles],
      arcs: [...found.sketch.arcs, ...offset.arcs],
      splines: [...found.sketch.splines, ...(offset.splines ?? [])],
      entities: found.sketch.entities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const SketchDeleteOffsetSchema = z.object({
  sketch: z.string(),
  offsetId: z.string(),
});

globalCommandRegistry.register({
  type: 'sketch.unhookOffset',
  version: 1,
  description:
    'Turns one sketch offset into ordinary lines. The curves stay where they are and the recipe is removed. Other offsets, patterns, fillets, chamfers, and mirrors stay linked.',
  schema: SketchDeleteOffsetSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const rawParams = unhookOffsetRelation(found.sketch, params.offsetId);
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

globalCommandRegistry.register({
  type: 'sketch.deleteOffset',
  version: 1,
  description:
    'Removes a sketch offset and the curves it generated. A later feature that still needs one of those curves is refused and the model stays as it was.',
  schema: SketchDeleteOffsetSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const relation = (found.sketch.offsets ?? []).find((item) => item.id === params.offsetId);
    if (!relation) throw new Error(`No offset '${params.offsetId}' in '${found.sketch.name}'.`);
    assertOffsetConsumers(doc, found.feature.id, found.sketch, offsetMemberIds(found.sketch, relation));
    const rawParams = deleteOffsetRelation(found.sketch, params.offsetId);
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const GenerateOutlinesSchema = z.object({
  sketch: z.string(),
});

function subtractOutlineOverlaps(
  a: [number, number],
  b: [number, number],
  existing: [[number, number], [number, number]][],
): [[number, number], [number, number]][] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return [];
  const ux = dx / len;
  const uy = dy / len;
  const cuts: [number, number][] = [];
  for (const [c, d] of existing) {
    const cdx = d[0] - c[0];
    const cdy = d[1] - c[1];
    const clen = Math.hypot(cdx, cdy);
    if (clen < 1e-4) continue;
    if (Math.abs((ux * cdx + uy * cdy) / clen) < 0.999) continue;
    const wx = c[0] - a[0];
    const wy = c[1] - a[1];
    const s0 = wx * ux + wy * uy;
    const perp = Math.hypot(wx - s0 * ux, wy - s0 * uy);
    if (perp > 1e-3) continue;
    const s1 = (d[0] - a[0]) * ux + (d[1] - a[1]) * uy;
    const lo = Math.max(0, Math.min(s0, s1));
    const hi = Math.min(len, Math.max(s0, s1));
    if (hi - lo > 1e-4) cuts.push([lo, hi]);
  }
  if (cuts.length === 0) return [[a, b]];
  cuts.sort((p, q) => p[0] - q[0]);
  const out: [[number, number], [number, number]][] = [];
  let cur = 0;
  for (const [lo, hi] of cuts) {
    if (lo - cur > 1e-4) {
      out.push([
        [a[0] + ux * cur, a[1] + uy * cur],
        [a[0] + ux * lo, a[1] + uy * lo],
      ]);
    }
    cur = Math.max(cur, hi);
  }
  if (len - cur > 1e-4) {
    out.push([[a[0] + ux * cur, a[1] + uy * cur], b]);
  }
  return out;
}

globalCommandRegistry.register({
  type: 'sketch.generateOutlines',
  version: 1,
  description: 'Generates editable normal sketch lines from the sketch face outline without duplicating existing segments.',
  schema: GenerateOutlinesSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.outline.length === 0) return doc;
    const ctx = parameterContext(doc);
    const existing: [[number, number], [number, number]][] = [];
    for (const line of found.sketch.lines) {
      try {
        const ends = lineUv(line, ctx);
        existing.push([ends.start, ends.end]);
      } catch {
        // Ignore malformed/unresolvable line
      }
    }
    const added: SketchLine[] = [];
    for (const loop of found.sketch.outline) {
      if (loop.length < 2) continue;
      for (let i = 0; i < loop.length; i += 1) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        for (const [sa, sb] of subtractOutlineOverlaps(a, b, existing)) {
          const segLen = Math.hypot(sb[0] - sa[0], sb[1] - sa[1]);
          if (segLen < 1e-4) continue;
          const deg = (Math.atan2(sb[1] - sa[1], sb[0] - sa[0]) * 180) / Math.PI;
          const id = mintId('ln_');
          added.push({
            id,
            start: [sa[0], sa[1]],
            length: toExpression(`${Number(segLen.toFixed(6))} mm`, 'length'),
            angle: toExpression(`${Number(deg.toFixed(6))} deg`, 'angle'),
            p1: `${id}_p1`,
            p2: `${id}_p2`,
          });
          existing.push([sa, sb]);
        }
      }
    }
    if (added.length === 0) return doc;
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: [...found.sketch.lines, ...added],
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const LineCornerSchema = z.object({
  line1Id: z.string(),
  line2Id: z.string(),
  swapped: z.boolean().optional(),
  clickUv1: z.tuple([z.number(), z.number()]).optional(),
  clickUv2: z.tuple([z.number(), z.number()]).optional(),
  anchorUv: z.tuple([z.number(), z.number()]).optional(),
});

const CornerPickSchema = z.union([LineCornerSchema, OutlineSegmentSchema]);

function isOutlineSegment(value: unknown): value is OutlineSegmentRef {
  if (!value || typeof value !== 'object') return false;
  const segment = value as Partial<OutlineSegmentRef>;
  return typeof segment.loop === 'number' && typeof segment.segmentIndex === 'number';
}

function isLineCorner(value: unknown): value is {
  line1Id: string;
  line2Id: string;
  swapped?: boolean;
  clickUv1?: [number, number];
  clickUv2?: [number, number];
  anchorUv?: [number, number];
} {
  return !!value && typeof value === 'object' && typeof (value as { line1Id?: unknown }).line1Id === 'string';
}

function editableOutline(sketch: { outline: [number, number][][]; outlineState?: OutlineState }): OutlineState {
  if (sketch.outlineState) {
    const state = sketch.outlineState;
    return {
      source: state.source.map((loop) => loop.map((point) => [point[0], point[1]] as [number, number])),
      dimensions: [...state.dimensions],
      constraints: [...state.constraints],
      offsets: [...state.offsets],
      chamfers: [...state.chamfers],
      fillets: [...state.fillets],
    };
  }
  if (sketch.outline.length === 0) {
    throw new Error('That sketch has no outline loop. Pass line ids, or create the sketch with an outline.');
  }
  return emptyOutlineState(sketch.outline);
}

const SketchFilletSchema = z.object({
  sketch: z.string(),
  corners: z.array(CornerPickSchema).min(1),
  /** "2", "2 mm", 2, or { expr, unit }. */
  radius: ExprInputSchema,
  filletType: z.enum(['constant', 'twoDistances', 'chordLength']).optional(),
  distance2: ExprInputSchema.optional(),
  continuity: z.enum(['circular', 'G2', 'G3', 'print', 'custom']).optional(),
  fullness: z.number().min(0.1).max(2.5).optional(),
  skew: z.number().min(-0.85).max(0.85).optional(),
  printFlip: z.boolean().optional(),
  printAngle: z.number().min(15).max(75).optional(),
  /** Set when editing an existing fillet. The same recipe is replaced. */
  cornerId: z.string().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.fillet',
  version: 1,
  description:
    'Fillets sketch corners. Pass line ids, or {loop, segmentIndex} for an outline corner (the corner at the end of that segment). The outline stays the profile and stays editable. radius accepts "2", "2 mm", or {expr, unit}.',
  schema: SketchFilletSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const ctx = parameterContext(doc);
    const radius = lengthMm(params.radius, ctx);
    const outlineCorners = params.corners.filter(isOutlineSegment);
    const lineCorners = params.corners.filter(isLineCorner);
    let outlineState = found.sketch.outlineState;
    let outline = found.sketch.outline;
    if (outlineCorners.length > 0) {
      outlineState = editableOutline(found.sketch);
      for (const corner of outlineCorners) {
        outlineState.fillets.push({ loop: corner.loop, segmentIndex: corner.segmentIndex, distance1: radius });
      }
      outline = resolveOutline(outlineState, ctx);
    }
    if (lineCorners.length === 0) {
      const rawParams: SketchParams = {
        plane: found.sketch.plane,
        lines: found.sketch.lines,
        circles: found.sketch.circles,
        arcs: found.sketch.arcs,
        splines: found.sketch.splines,
        entities: found.sketch.entities,
        constraints: found.sketch.constraints,
        dimensions: found.sketch.dimensions,
        solved: found.sketch.solved,
        ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
        outline,
        ...(outlineState ? { outlineState } : {}),
      };
      return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
    }
    const relationId = params.cornerId ?? mintId('fil_');
    const distance2 =
      params.filletType === 'twoDistances' && params.distance2 !== undefined
        ? lengthMm(params.distance2, ctx)
        : undefined;
    const relation = {
      id: relationId,
      kind: 'fillet' as const,
      corners: lineCorners.map((corner) => ({
        line1Id: corner.line1Id,
        line2Id: corner.line2Id,
        ...(corner.swapped ? { swapped: true } : {}),
      })),
      radius,
      ...(params.filletType && params.filletType !== 'constant' ? { filletType: params.filletType } : {}),
      ...(distance2 !== undefined ? { distance2 } : {}),
      ...(params.continuity && params.continuity !== 'circular' ? { continuity: params.continuity } : {}),
      ...(params.continuity === 'custom' && typeof params.fullness === 'number' ? { fullness: params.fullness } : {}),
      ...(params.continuity === 'custom' && typeof params.skew === 'number' && Math.abs(params.skew) > 1e-3
        ? { skew: params.skew }
        : {}),
      ...(params.continuity === 'print' && params.printFlip ? { printFlip: true } : {}),
      ...(params.continuity === 'print' &&
      typeof params.printAngle === 'number' &&
      Math.abs(params.printAngle - 45) > 0.05
        ? { printAngle: params.printAngle }
        : {}),
    };
    const removed = cornersRemovedBy(found.sketch, relation);
    const cornerRelations = upsertCornerRelation(found.sketch, relation);
    assertCornerConsumers(doc, found.sketch.id, removed, found.sketch.patterns, cornerRelations);
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      outline,
      ...(outlineState ? { outlineState } : {}),
      ...(found.sketch.patterns?.length ? { patterns: found.sketch.patterns } : {}),
      cornerRelations,
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const SketchChamferSchema = z.object({
  sketch: z.string(),
  corners: z.array(CornerPickSchema).min(1),
  mode: z.enum(['equal', 'twoDistance']),
  distance1: ExprInputSchema,
  distance2: ExprInputSchema.optional(),
  /** Set when editing an existing chamfer. The same recipe is replaced. */
  cornerId: z.string().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.chamfer',
  version: 1,
  description:
    'Chamfers sketch corners in equal or two-distance mode. Pass line ids, or {loop, segmentIndex} for an outline corner. The outline stays the profile. Distances accept "2", "2 mm", or {expr, unit}.',
  schema: SketchChamferSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const ctx = parameterContext(doc);
    const distance1 = lengthMm(params.distance1, ctx);
    const distance2 = lengthMm(params.mode === 'equal' ? params.distance1 : params.distance2 ?? params.distance1, ctx);
    const outlineCorners = params.corners.filter(isOutlineSegment);
    const lineCorners = params.corners.filter(isLineCorner);
    let outlineState = found.sketch.outlineState;
    let outline = found.sketch.outline;
    if (outlineCorners.length > 0) {
      outlineState = editableOutline(found.sketch);
      for (const corner of outlineCorners) {
        outlineState.chamfers.push({
          loop: corner.loop,
          segmentIndex: corner.segmentIndex,
          distance1,
          distance2,
        });
      }
      outline = resolveOutline(outlineState, ctx);
    }
    if (lineCorners.length === 0) {
      const rawParams: SketchParams = {
        plane: found.sketch.plane,
        lines: found.sketch.lines,
        circles: found.sketch.circles,
        arcs: found.sketch.arcs,
        splines: found.sketch.splines,
        entities: found.sketch.entities,
        constraints: found.sketch.constraints,
        dimensions: found.sketch.dimensions,
        solved: found.sketch.solved,
        ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
        outline,
        ...(outlineState ? { outlineState } : {}),
      };
      return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
    }
    const relationId = params.cornerId ?? mintId('chm_');
    const relation = {
      id: relationId,
      kind: 'chamfer' as const,
      corners: lineCorners.map((corner) => ({
        line1Id: corner.line1Id,
        line2Id: corner.line2Id,
        ...(corner.swapped ? { swapped: true } : {}),
      })),
      mode: params.mode,
      distance1,
      ...(params.mode === 'twoDistance' ? { distance2 } : {}),
    };
    const removed = cornersRemovedBy(found.sketch, relation);
    const cornerRelations = upsertCornerRelation(found.sketch, relation);
    assertCornerConsumers(doc, found.sketch.id, removed, found.sketch.patterns, cornerRelations);
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      outline,
      ...(outlineState ? { outlineState } : {}),
      ...(found.sketch.patterns?.length ? { patterns: found.sketch.patterns } : {}),
      cornerRelations,
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const AddSplineSchema = z.object({
  sketch: z.string(),
  id: z.string().optional(),
  plane: PLANE,
  points: z.array(z.tuple([z.number(), z.number()])).min(2),
  closed: z.boolean().optional(),
  construction: z.boolean().optional(),
  ptIds: z.array(z.string()).optional(),
  constraints: z.array(InlineConstraintSchema).optional(),
  dimensions: z.array(InlineDimensionSchema).optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addSpline',
  version: 1,
  description: 'Adds a Catmull-Rom fit-point spline (open or closed) to a sketch.',
  schema: AddSplineSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.plane !== params.plane) {
      throw new Error(`Sketch ${found.sketch.name} is on the ${found.sketch.plane} plane.`);
    }
    const minPts = params.closed ? 3 : 2;
    if (params.points.length < minPts) {
      throw new Error(`Spline requires at least ${minPts} points.`);
    }
    const splineId = params.id || mintId('sp_');
    const ptIds =
      params.ptIds && params.ptIds.length === params.points.length
        ? params.ptIds
        : params.points.map((_, i) => `${splineId}_pt_${i}`);
    const spline: SketchSpline = {
      id: splineId,
      points: params.points.map((p) => [p[0], p[1]] as [number, number]),
      ...(params.closed ? { closed: true } : {}),
      ...(params.construction ? { construction: true } : {}),
      ptIds,
    };

    const nextConstraints: Record<string, SketchConstraint> = { ...found.sketch.constraints };
    for (const c of params.constraints ?? []) {
      const cid = c.id || mintId('con_');
      nextConstraints[cid] = {
        id: cid,
        kind: c.kind,
        refs: c.refs,
        ...(c.inferred ? { inferred: true } : {}),
        ...(c.sense ? { sense: c.sense } : {}),
      };
    }

    const nextDimensions: Record<string, SketchDimension> = { ...found.sketch.dimensions };
    for (const d of params.dimensions ?? []) {
      const did = d.id || mintId('dim_');
      const unit = d.kind === 'angle' ? 'angle' : 'length';
      nextDimensions[did] = {
        id: did,
        kind: d.kind,
        refs: d.refs,
        expr: toExpression(d.expr, unit),
        driving: d.driving !== false,
        ...(d.sense ? { sense: d.sense } : {}),
      };
    }

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: [...found.sketch.splines, spline],
      entities: found.sketch.entities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const AddCurvesBatchSchema = z.object({
  sketch: z.string(),
  plane: z.enum(['xy', 'xz', 'yz']),
  lines: z
    .array(
      z.object({
        id: z.string().optional(),
        start: XyPoint,
        length: z.union([z.number(), z.string()]),
        angle: z.union([z.number(), z.string()]),
        construction: z.boolean().optional(),
      }),
    )
    .optional(),
  circles: z
    .array(
      z.object({
        id: z.string().optional(),
        center: XyPoint,
        radius: z.union([z.number(), z.string()]),
        construction: z.boolean().optional(),
      }),
    )
    .optional(),
  arcs: z
    .array(
      z.object({
        id: z.string().optional(),
        start: XyPoint,
        end: XyPoint,
        mid: XyPoint,
        construction: z.boolean().optional(),
      }),
    )
    .optional(),
  splines: z
    .array(
      z.object({
        id: z.string().optional(),
        points: z.array(XyPoint).min(2),
        closed: z.boolean().optional(),
        construction: z.boolean().optional(),
        ptIds: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addCurvesBatch',
  version: 1,
  description: 'Adds a batch of lines, circles, arcs, and splines to a sketch and solves once.',
  schema: AddCurvesBatchSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.plane !== params.plane) {
      throw new Error(`Sketch ${found.sketch.name} is on the ${found.sketch.plane} plane.`);
    }
    const ctx = parameterContext(doc);
    const nextLines = found.sketch.lines.slice();
    for (const item of params.lines ?? []) {
      const lineId = item.id || mintId('ln_');
      const line: SketchLine = {
        id: lineId,
        start: [item.start[0], item.start[1]],
        length: toExpression(item.length, 'length'),
        angle: toExpression(item.angle, 'angle'),
        ...(item.construction ? { construction: true } : {}),
        p1: `${lineId}_p1`,
        p2: `${lineId}_p2`,
      };
      const ends = lineWorld(found.sketch.plane, line, ctx, found.sketch.placement);
      const len = Math.hypot(ends.end[0] - ends.start[0], ends.end[1] - ends.start[1], ends.end[2] - ends.start[2]);
      if (len <= 0) throw new Error('Line length must be greater than zero.');
      nextLines.push(line);
    }
    const nextCircles = found.sketch.circles.slice();
    for (const item of params.circles ?? []) {
      const r = lengthMm(item.radius, ctx);
      if (r <= 0) throw new Error('Circle radius must be greater than zero.');
      const circleId = item.id || mintId('cir_');
      nextCircles.push({
        id: circleId,
        center: [item.center[0], item.center[1]],
        radius: toExpression(item.radius, 'length'),
        ...(item.construction ? { construction: true } : {}),
        centerId: `${circleId}_c`,
      });
    }
    const nextArcs = found.sketch.arcs.slice();
    for (const item of params.arcs ?? []) {
      const chord = Math.hypot(item.end[0] - item.start[0], item.end[1] - item.start[1]);
      if (chord < 1e-6) throw new Error('Arc start and end points must be distinct.');
      const arcId = item.id || mintId('arc_');
      nextArcs.push({
        id: arcId,
        start: [item.start[0], item.start[1]],
        end: [item.end[0], item.end[1]],
        mid: [item.mid[0], item.mid[1]],
        ...(item.construction ? { construction: true } : {}),
        p1: `${arcId}_p1`,
        p2: `${arcId}_p2`,
        centerId: `${arcId}_c`,
      });
    }
    const nextSplines = found.sketch.splines.slice();
    for (const item of params.splines ?? []) {
      const minPts = item.closed ? 3 : 2;
      if (item.points.length < minPts) throw new Error(`Spline requires at least ${minPts} points.`);
      const splineId = item.id || mintId('sp_');
      const ptIds =
        item.ptIds && item.ptIds.length === item.points.length
          ? item.ptIds
          : item.points.map((_, i) => `${splineId}_pt_${i}`);
      nextSplines.push({
        id: splineId,
        points: item.points.map((p) => [p[0], p[1]] as [number, number]),
        ...(item.closed ? { closed: true } : {}),
        ...(item.construction ? { construction: true } : {}),
        ptIds,
      });
    }
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: nextLines,
      circles: nextCircles,
      arcs: nextArcs,
      splines: nextSplines,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const InsertSplinePointSchema = z.object({
  sketch: z.string(),
  splineId: z.string(),
  index: z.number().int().min(0),
  point: z.tuple([z.number(), z.number()]),
  pointId: z.string().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.insertSplinePoint',
  version: 1,
  description: 'Inserts a new fit point into an existing spline at the given index.',
  schema: InsertSplinePointSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const target = found.sketch.splines.find((s) => s.id === params.splineId);
    if (!target) throw new Error(`No spline named '${params.splineId}'.`);
    const ent = found.sketch.entities[target.id];
    const curPtIds =
      ent?.kind === 'spline'
        ? ent.ptIds.slice()
        : target.ptIds?.slice() ?? target.points.map((_, i) => `${target.id}_pt_${i}`);
    const idx = Math.max(0, Math.min(target.points.length, params.index));
    const newPtId = params.pointId || mintId(`${target.id}_pt_`);
    const nextPoints = target.points.slice();
    nextPoints.splice(idx, 0, [params.point[0], params.point[1]]);
    curPtIds.splice(idx, 0, newPtId);
    const nextHandles = target.handles ? target.handles.slice() : undefined;
    if (nextHandles) nextHandles.splice(idx, 0, null);
    const updatedSpline: SketchSpline = {
      ...target,
      points: nextPoints,
      ptIds: curPtIds,
      ...(nextHandles ? { handles: nextHandles } : {}),
    };
    const nextSplines = found.sketch.splines.map((s) => (s.id === target.id ? updatedSpline : s));
    const ctx = parameterContext(doc);
    const hydrated = hydrateSketchGeometry(
      found.sketch.lines,
      found.sketch.circles,
      found.sketch.arcs,
      found.sketch.entities,
      found.sketch.constraints,
      found.sketch.dimensions,
      found.sketch.solved,
      ctx,
      nextSplines,
    );
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: nextSplines,
      entities: hydrated.entities,
      constraints: hydrated.constraints,
      dimensions: hydrated.dimensions,
      solved: hydrated.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const DeleteSplinePointSchema = z.object({
  sketch: z.string(),
  splineId: z.string(),
  pointId: z.string(),
});

globalCommandRegistry.register({
  type: 'sketch.deleteSplinePoint',
  version: 1,
  description: 'Deletes a fit point from a spline while preserving the minimum required point count.',
  schema: DeleteSplinePointSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const target = found.sketch.splines.find((s) => s.id === params.splineId);
    if (!target) return doc;
    const minPts = target.closed ? 3 : 2;
    if (target.points.length <= minPts) return doc;
    const ent = found.sketch.entities[target.id];
    const curPtIds =
      ent?.kind === 'spline'
        ? ent.ptIds.slice()
        : target.ptIds?.slice() ?? target.points.map((_, i) => `${target.id}_pt_${i}`);
    const idx = curPtIds.indexOf(params.pointId);
    if (idx < 0) return doc;
    const nextPoints = target.points.filter((_, i) => i !== idx);
    const nextPtIds = curPtIds.filter((_, i) => i !== idx);
    const nextHandles = target.handles ? target.handles.filter((_, i) => i !== idx) : undefined;
    const updatedSpline: SketchSpline = {
      ...target,
      points: nextPoints,
      ptIds: nextPtIds,
      ...(nextHandles && nextHandles.some((h) => h !== null) ? { handles: nextHandles } : { handles: undefined }),
    };
    if (!updatedSpline.handles) delete updatedSpline.handles;
    const nextSplines = found.sketch.splines.map((s) => (s.id === target.id ? updatedSpline : s));
    const ctx = parameterContext(doc);
    const hydrated = hydrateSketchGeometry(
      found.sketch.lines,
      found.sketch.circles,
      found.sketch.arcs,
      found.sketch.entities,
      found.sketch.constraints,
      found.sketch.dimensions,
      found.sketch.solved,
      ctx,
      nextSplines,
    );
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: nextSplines,
      entities: hydrated.entities,
      constraints: hydrated.constraints,
      dimensions: hydrated.dimensions,
      solved: hydrated.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const SetSplineHandleSchema = z.object({
  sketch: z.string(),
  splineId: z.string(),
  index: z.number().int().min(0),
  tangent: z.tuple([z.number(), z.number()]).nullable(),
});

globalCommandRegistry.register({
  type: 'sketch.setSplineHandle',
  version: 1,
  description: 'Sets or resets the tangent handle vector at a spline fit point.',
  schema: SetSplineHandleSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const target = found.sketch.splines.find((s) => s.id === params.splineId);
    if (!target) throw new Error(`No spline named '${params.splineId}'.`);
    if (params.index < 0 || params.index >= target.points.length) {
      throw new Error(`Spline fit point index ${params.index} out of range.`);
    }
    const nextHandles: ([number, number] | null)[] = target.handles
      ? target.handles.slice()
      : target.points.map(() => null);
    while (nextHandles.length < target.points.length) nextHandles.push(null);
    nextHandles[params.index] = params.tangent
      ? [Number(params.tangent[0].toFixed(6)), Number(params.tangent[1].toFixed(6))]
      : null;
    const hasAny = nextHandles.some((h) => h !== null);
    const updatedSpline: SketchSpline = {
      ...target,
      ...(hasAny ? { handles: nextHandles } : {}),
    };
    if (!hasAny) delete updatedSpline.handles;
    const nextSplines = found.sketch.splines.map((s) => (s.id === target.id ? updatedSpline : s));
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: nextSplines,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const AddPolygonSchema = z.object({
  sketch: z.string(),
  plane: PLANE,
  center: z.tuple([z.number(), z.number()]),
  radius: ExprInputSchema,
  sides: z.number().int().min(3).max(64),
  angle: ExprInputSchema.optional(),
  mode: z.enum(['inscribed', 'circumscribed']).optional(),
  construction: z.boolean().optional(),
  circleId: z.string().optional(),
  lineIds: z.array(z.string()).optional(),
  constraints: z.array(InlineConstraintSchema).optional(),
  dimensions: z.array(InlineDimensionSchema).optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addPolygon',
  version: 1,
  description: 'Adds a regular inscribed or circumscribed polygon with a construction circle and constraints.',
  schema: AddPolygonSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.plane !== params.plane) {
      throw new Error(`Sketch ${found.sketch.name} is on the ${found.sketch.plane} plane.`);
    }
    const ctx = parameterContext(doc);
    const radius = lengthMm(params.radius, ctx);
    if (radius <= 1e-4) throw new Error('Polygon radius must be greater than zero.');
    const angleRad = params.angle !== undefined ? angleRadians(params.angle, ctx) : 0;
    const sides = clampPolygonSides(params.sides);
    const mode = params.mode ?? 'inscribed';
    const cirId = params.circleId || mintId('cir_');
    const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

    const verts = polygonVertices(params.center, radius, sides, angleRad, mode);
    const lineIds = Array.from({ length: sides }, (_, i) => params.lineIds?.[i] || mintId('ln_'));

    const circle: SketchCircle = {
      id: cirId,
      center: [round6(params.center[0]), round6(params.center[1])],
      radius: toExpression(params.radius, 'length'),
      construction: true,
      centerId: `${cirId}_c`,
    };

    const newLines: SketchLine[] = [];
    for (let i = 0; i < sides; i += 1) {
      const a = verts[i];
      const b = verts[(i + 1) % sides];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const angDeg = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      newLines.push({
        id: lineIds[i],
        start: [round6(a[0]), round6(a[1])],
        length: toExpression(`${round6(len)} mm`, 'length'),
        angle: toExpression(`${round6(angDeg)} deg`, 'angle'),
        ...(params.construction ? { construction: true } : {}),
        p1: `${lineIds[i]}_p1`,
        p2: `${lineIds[i]}_p2`,
      });
    }

    const nextConstraints: Record<string, SketchConstraint> = { ...found.sketch.constraints };
    const addCon = (kind: ConstraintKind, refs: string[], inferred = true, hidden = true) => {
      const cid = mintId('con_');
      nextConstraints[cid] = {
        id: cid,
        kind,
        refs,
        ...(inferred ? { inferred: true } : {}),
        ...(hidden ? { hidden: true } : {}),
      };
    };

    for (let i = 0; i < sides; i += 1) {
      const next = (i + 1) % sides;
      addCon('coincident', [`${lineIds[i]}_p2`, `${lineIds[next]}_p1`]);
      if (i > 0) {
        addCon('equal', [lineIds[0], lineIds[i]]);
      }
      if (mode === 'inscribed') {
        addCon('pointOnCurve', [`${lineIds[i]}_p1`, cirId]);
      } else {
        addCon('tangent', [lineIds[i], cirId]);
      }
    }

    for (const c of params.constraints ?? []) {
      const cid = c.id || mintId('con_');
      nextConstraints[cid] = {
        id: cid,
        kind: c.kind,
        refs: c.refs,
        ...(c.inferred ? { inferred: true } : {}),
        ...(c.sense ? { sense: c.sense } : {}),
      };
    }

    const nextDimensions: Record<string, SketchDimension> = { ...found.sketch.dimensions };
    for (const d of params.dimensions ?? []) {
      const did = d.id || mintId('dim_');
      const unit = d.kind === 'angle' ? 'angle' : 'length';
      nextDimensions[did] = {
        id: did,
        kind: d.kind,
        refs: d.refs,
        expr: toExpression(d.expr, unit),
        driving: d.driving !== false,
        ...(d.sense ? { sense: d.sense } : {}),
      };
    }

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: [...found.sketch.lines, ...newLines],
      circles: [...found.sketch.circles, circle],
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: nextConstraints,
      dimensions: nextDimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const SketchMoveCopySchema = z.object({
  sketch: z.string(),
  entityIds: z.array(z.string()).min(1),
  pivot: z.tuple([z.number(), z.number()]),
  tx: z.number(),
  ty: z.number(),
  angle: z.number(),
  copy: z.boolean().default(false),
});

globalCommandRegistry.register({
  type: 'sketch.moveCopy',
  version: 1,
  description: 'Moves or copies selected sketch curves in the sketch plane with optional rotation around a pivot.',
  schema: SketchMoveCopySchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const ctx = parameterContext(doc);
    const applied = applySketchMoveCopy(
      found.sketch,
      { ...params, copy: Boolean(params.copy) },
      ctx,
    );
    return updateSketchFeatureWithSolve(
      doc,
      found.feature,
      applied.params,
      applied.dragTargets && applied.dragTargets.length > 0 ? applied.dragTargets : undefined,
    );
  },
});

const SketchPatternAnchorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('point'), pointId: z.string() }),
  z.object({ kind: z.literal('midpoint'), lineId: z.string() }),
  z.object({ kind: z.literal('line'), lineId: z.string() }),
  z.object({
    kind: z.literal('outlineVertex'),
    loopIndex: z.number().int().min(0),
    vertexIndex: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal('outlineMidpoint'),
    loopIndex: z.number().int().min(0),
    segmentIndex: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal('outlineEdge'),
    loopIndex: z.number().int().min(0),
    segmentIndex: z.number().int().min(0),
    t: z.number().optional(),
  }),
]);

const SketchPatternRectSchema = z.object({
  sketch: z.string(),
  entityIds: z.array(z.string()).min(1),
  mode: z.enum(['distance', 'points', 'first']),
  count1: z.number().int().min(1).max(100),
  distance1: z.number(),
  dir1: z.tuple([z.number(), z.number()]).optional(),
  count2: z.number().int().min(1).max(100),
  distance2: z.number(),
  dir2: z.tuple([z.number(), z.number()]).optional(),
  stepType: z.enum(['total', 'spacing']).optional(),
  axis1Start: z.tuple([z.number(), z.number()]).nullable().optional(),
  axis1End: z.tuple([z.number(), z.number()]).nullable().optional(),
  axis2Start: z.tuple([z.number(), z.number()]).nullable().optional(),
  axis2End: z.tuple([z.number(), z.number()]).nullable().optional(),
  axis1StartRef: SketchPatternAnchorSchema.nullable().optional(),
  axis1EndRef: SketchPatternAnchorSchema.nullable().optional(),
  axis2StartRef: SketchPatternAnchorSchema.nullable().optional(),
  axis2EndRef: SketchPatternAnchorSchema.nullable().optional(),
  patternId: z.string().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.patternRect',
  version: 1,
  description: 'Creates a rectangular grid of copies of selected sketch entities in Distance, Between Points, or First Point mode.',
  schema: SketchPatternRectSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const ctx = parameterContext(doc);
    if (params.patternId && !(found.sketch.patterns ?? []).some((item) => item.id === params.patternId)) {
      throw new Error(`No pattern '${params.patternId}' in '${found.sketch.name}'.`);
    }
    const applied = applySketchPatternRect(
      found.sketch,
      params.entityIds,
      {
        mode: params.mode,
        count1: params.count1,
        distance1: params.distance1,
        dir1: params.dir1,
        count2: params.count2,
        distance2: params.distance2,
        dir2: params.dir2,
        stepType: params.stepType,
        axis1Start: params.axis1Start,
        axis1End: params.axis1End,
        axis2Start: params.axis2Start,
        axis2End: params.axis2End,
        axis1StartRef: params.axis1StartRef,
        axis1EndRef: params.axis1EndRef,
        axis2StartRef: params.axis2StartRef,
        axis2EndRef: params.axis2EndRef,
      },
      ctx,
      params.patternId,
    );
    return updateSketchFeatureWithSolve(doc, found.feature, applied.params);
  },
});

const SketchPatternCircSchema = z.object({
  sketch: z.string(),
  entityIds: z.array(z.string()).min(1),
  center: z.tuple([z.number(), z.number()]),
  count: z.number().int().min(1).max(100),
  type: z.enum(['full', 'partial', 'symmetric']),
  angle: z.number(),
  flip: z.boolean().optional(),
  patternId: z.string().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.patternCirc',
  version: 1,
  description: 'Creates a circular pattern of selected sketch entities around a center point.',
  schema: SketchPatternCircSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const ctx = parameterContext(doc);
    if (params.patternId && !(found.sketch.patterns ?? []).some((item) => item.id === params.patternId)) {
      throw new Error(`No pattern '${params.patternId}' in '${found.sketch.name}'.`);
    }
    const applied = applySketchPatternCirc(
      found.sketch,
      params.entityIds,
      {
        center: params.center,
        count: params.count,
        type: params.type,
        angle: params.angle,
        flip: params.flip,
      },
      ctx,
      params.patternId,
    );
    return updateSketchFeatureWithSolve(doc, found.feature, applied.params);
  },
});

const SketchPatternPathSchema = z.object({
  sketch: z.string(),
  entityIds: z.array(z.string()).min(1),
  pathPoints: z.array(z.tuple([z.number(), z.number()])).min(2),
  pathClosed: z.boolean().optional(),
  count: z.number().int().min(1).max(100),
  distance: z.number(),
  spacingType: z.enum(['extent', 'spacing']).default('extent'),
  directionType: z.enum(['oneSide', 'symmetric']).default('oneSide'),
  orientation: z.enum(['identical', 'keepOrientation', 'pathDirection']).default('pathDirection'),
  startPoint: z.number().min(0).max(1).default(0),
  flip: z.boolean().optional(),
  patternId: z.string().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.patternPath',
  version: 1,
  description: 'Creates a pattern of selected sketch entities along a 2D path curve.',
  schema: SketchPatternPathSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const ctx = parameterContext(doc);
    if (params.patternId && !(found.sketch.patterns ?? []).some((item) => item.id === params.patternId)) {
      throw new Error(`No pattern '${params.patternId}' in '${found.sketch.name}'.`);
    }
    const applied = applySketchPatternPath(
      found.sketch,
      params.entityIds,
      {
        path: { points: params.pathPoints, closed: Boolean(params.pathClosed) },
        count: params.count,
        distance: params.distance,
        spacingType: params.spacingType ?? 'extent',
        directionType: params.directionType ?? 'oneSide',
        orientation: params.orientation ?? 'pathDirection',
        startPoint: params.startPoint ?? 0,
        flip: params.flip,
      },
      ctx,
      params.patternId,
    );
    return updateSketchFeatureWithSolve(doc, found.feature, applied.params);
  },
});

const SketchDeleteCornerSchema = z.object({
  sketch: z.string(),
  cornerId: z.string(),
});

globalCommandRegistry.register({
  type: 'sketch.deleteCorner',
  version: 1,
  description:
    'Removes a sketch fillet or chamfer. The corners come back. A copy arc that was broken out stays. A later pattern, fillet, or extrude that still needs a removed curve is refused.',
  schema: SketchDeleteCornerSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const rawParams = deleteCornerRelation(doc, found.sketch, params.cornerId);
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const SketchDeleteMirrorSchema = z.object({
  sketch: z.string(),
  mirrorId: z.string(),
});

globalCommandRegistry.register({
  type: 'sketch.deleteMirror',
  version: 1,
  description:
    'Removes a sketch mirror. Linked copies go with it. A copy that was broken out stays. A later pattern, fillet, or extrude that still needs a removed curve is refused.',
  schema: SketchDeleteMirrorSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const rawParams = deleteMirrorRelation(doc, found.sketch, params.mirrorId);
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const SketchDeletePatternSchema = z.object({
  sketch: z.string(),
  patternId: z.string(),
});

globalCommandRegistry.register({
  type: 'sketch.unhookPattern',
  version: 1,
  description:
    'Turns one sketch pattern into ordinary geometry. The lines stay where they are and the recipe is removed. Other patterns, fillets, chamfers, and mirrors stay linked. A copy that was already broken out is unchanged.',
  schema: SketchDeletePatternSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const rawParams = unhookPatternRelation(found.sketch, params.patternId);
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

globalCommandRegistry.register({
  type: 'sketch.unhookMirror',
  version: 1,
  description:
    'Turns one sketch mirror into ordinary geometry. The lines stay where they are and the recipe is removed. Other mirrors, patterns, fillets, and chamfers stay linked. A copy that was already broken out is unchanged.',
  schema: SketchDeleteMirrorSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const rawParams = unhookMirrorRelation(found.sketch, params.mirrorId);
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

globalCommandRegistry.register({
  type: 'sketch.deletePattern',
  version: 1,
  description: 'Removes a linked sketch pattern. Linked copies go with it. A curve that was broken out stays, and a later pattern rebuilds from whatever sources remain.',
  schema: SketchDeletePatternSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const rawParams = deletePatternRelation(found.sketch, params.patternId);
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const SketchUpdatePatternSchema = z.object({
  sketch: z.string(),
  patternId: z.string(),
  count1: z.number().optional(),
  spacing1: z.number().optional(),
  count2: z.number().optional(),
  spacing2: z.number().optional(),
  count: z.number().optional(),
  angle: z.number().optional(),
  flip: z.boolean().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.updatePattern',
  version: 1,
  description: 'Edits the count, spacing, or angle of a linked sketch pattern and rebuilds its copies from the original.',
  schema: SketchUpdatePatternSchema,
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const relations = found.sketch.patterns ?? [];
    const index = relations.findIndex((relation) => relation.id === params.patternId);
    if (index < 0) throw new Error(`No pattern '${params.patternId}' in '${found.sketch.name}'.`);
    const next = relations.slice();
    next[index] = updatePatternRelation(relations[index]!, {
      count1: params.count1,
      spacing1: params.spacing1,
      count2: params.count2,
      spacing2: params.spacing2,
      count: params.count,
      angle: params.angle,
      flip: params.flip,
    });
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: found.sketch.lines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length ? { outline: found.sketch.outline } : {}),
      ...(found.sketch.offsets?.length ? { offsets: found.sketch.offsets } : {}),
      patterns: next,
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const UvPointSchema = z.tuple([z.number(), z.number()]);

const SketchTextItemSchema = z.object({
  id: z.string().optional(),
  origin: UvPointSchema,
  content: z.string().min(1),
  fontId: z.string().default('inter'),
  fontFamily: z.string().default('Inter'),
  fontUrl: z.string().min(1),
  sizeMm: z.number().positive(),
  bold: z.boolean().default(false),
  italic: z.boolean().default(false),
  tracking: z.number().default(0),
  lineHeight: z.number().positive().default(1.2),
  scaleY: z.number().positive().default(1),
  angle: z.number().default(0),
  contours: z.array(z.array(UvPointSchema)),
  bbox: z.object({ min: UvPointSchema, max: UvPointSchema }),
  construction: z.boolean().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addText',
  version: 1,
  description: 'Adds a parametric text box with glyph contours to a sketch.',
  schema: z.object({
    sketch: z.string(),
    text: SketchTextItemSchema,
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const id = params.text.id || mintId('txt_');
    const nextText = { ...params.text, id };
    const features = doc.features.slice();
    const index = features.findIndex((f) => f.id === found.feature.id);
    features[index] = {
      ...found.feature,
      params: {
        ...found.feature.params,
        texts: [...(found.sketch.texts ?? []), nextText],
      },
    };
    return { ...doc, features };
  },
});

globalCommandRegistry.register({
  type: 'sketch.updateText',
  version: 1,
  description: 'Updates an existing text box in a sketch (content, font, size, spacing, rotation, or position).',
  schema: z.object({
    sketch: z.string(),
    textId: z.string().min(1),
    patch: SketchTextItemSchema.partial(),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const existingIndex = (found.sketch.texts ?? []).findIndex((item) => item.id === params.textId);
    if (existingIndex < 0) throw new Error(`No text '${params.textId}' in '${found.sketch.name}'.`);
    const nextTexts = (found.sketch.texts ?? []).slice();
    nextTexts[existingIndex] = { ...nextTexts[existingIndex]!, ...params.patch, id: params.textId };
    const features = doc.features.slice();
    const index = features.findIndex((f) => f.id === found.feature.id);
    features[index] = {
      ...found.feature,
      params: {
        ...found.feature.params,
        texts: nextTexts,
      },
    };
    return { ...doc, features };
  },
});

globalCommandRegistry.register({
  type: 'sketch.deleteText',
  version: 1,
  description: 'Removes a text box from a sketch.',
  schema: z.object({
    sketch: z.string(),
    textId: z.string().min(1),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const nextTexts = (found.sketch.texts ?? []).filter((item) => item.id !== params.textId);
    if (nextTexts.length === (found.sketch.texts ?? []).length) return doc;
    const features = doc.features.slice();
    const index = features.findIndex((f) => f.id === found.feature.id);
    features[index] = {
      ...found.feature,
      params: {
        ...found.feature.params,
        texts: nextTexts,
      },
    };
    return { ...doc, features };
  },
});

const PolylineBatchItemSchema = z.object({
  points: z.array(z.tuple([z.number(), z.number()])).min(2),
  closed: z.boolean().default(false),
});

const SvgGroupMetaSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  assetId: z.string().nullable().optional(),
  center: z.tuple([z.number(), z.number()]),
  widthMm: z.number().positive(),
  heightMm: z.number().positive(),
  angleDeg: z.number(),
  naturalWidthMm: z.number().positive(),
  naturalHeightMm: z.number().positive(),
  initialPolylines: z.array(PolylineBatchItemSchema).optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addPolylines',
  version: 1,
  description:
    'Adds a batch of editable sketch lines from polylines (e.g. placed SVG paths) so segments can be individually deleted, trimmed, or extruded.',
  schema: z.object({
    sketch: z.string(),
    plane: PLANE,
    polylines: z.array(PolylineBatchItemSchema).min(1),
    construction: z.boolean().optional(),
    group: SvgGroupMetaSchema.optional(),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    if (found.sketch.plane !== params.plane) {
      throw new Error(`Sketch ${found.sketch.name} is on the ${found.sketch.plane} plane.`);
    }
    const round6 = (n: number) => {
      const r = Math.round(n * 1e6) / 1e6;
      return Object.is(r, -0) ? 0 : r;
    };
    const newLines: SketchLine[] = [];
    for (const poly of params.polylines) {
      const pts = poly.points;
      const segCount = poly.closed ? pts.length : pts.length - 1;
      if (segCount < 1) continue;
      for (let i = 0; i < segCount; i += 1) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len <= 1e-4) continue;
        const angDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
        const lineId = mintId('ln_');
        newLines.push({
          id: lineId,
          start: [round6(a[0]), round6(a[1])],
          length: toExpression(`${round6(len)} mm`, 'length'),
          angle: toExpression(`${round6(angDeg)} deg`, 'angle'),
          ...(params.construction ? { construction: true } : {}),
          p1: `${lineId}_p1`,
          p2: `${lineId}_p2`,
        });
      }
    }
    if (newLines.length === 0) {
      throw new Error('No line segments long enough to place.');
    }
    const nextSvgs: SketchSvgGroup[] | undefined = params.group
      ? [
          ...(found.sketch.svgs ?? []),
          {
            id: params.group.id || mintId('svg_'),
            name: params.group.name,
            ...(params.group.assetId !== undefined ? { assetId: params.group.assetId } : {}),
            center: params.group.center,
            widthMm: params.group.widthMm,
            heightMm: params.group.heightMm,
            angleDeg: params.group.angleDeg,
            naturalWidthMm: params.group.naturalWidthMm,
            naturalHeightMm: params.group.naturalHeightMm,
            ...(params.group.initialPolylines
              ? {
                  initialPolylines: params.group.initialPolylines.map((p) => ({
                    points: p.points,
                    closed: Boolean(p.closed),
                  })),
                }
              : {}),
            lineIds: newLines.map((l) => l.id),
          },
        ]
      : found.sketch.svgs;
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: [...found.sketch.lines, ...newLines],
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      ellipses: found.sketch.ellipses,
      entities: found.sketch.entities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: found.sketch.solved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length > 0 ? { outline: found.sketch.outline } : {}),
      ...(found.sketch.outlineState ? { outlineState: found.sketch.outlineState } : {}),
      ...(found.sketch.offsets ? { offsets: found.sketch.offsets } : {}),
      ...(found.sketch.texts ? { texts: found.sketch.texts } : {}),
      ...(found.sketch.canvases ? { canvases: found.sketch.canvases } : {}),
      ...(nextSvgs ? { svgs: nextSvgs } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

const SketchCanvasSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  dataUrl: z.string().min(1),
  pixelWidth: z.number().nonnegative(),
  pixelHeight: z.number().nonnegative(),
  center: z.tuple([z.number(), z.number()]),
  widthMm: z.number().positive(),
  heightMm: z.number().positive(),
  angleDeg: z.number(),
  opacity: z.number().min(0.05).max(1).default(0.65),
  flipX: z.boolean().optional(),
  flipY: z.boolean().optional(),
});

globalCommandRegistry.register({
  type: 'sketch.addCanvas',
  version: 1,
  description: 'Places a reference image canvas onto a sketch plane for tracing.',
  schema: z.object({
    sketch: z.string(),
    canvas: SketchCanvasSchema,
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const id = params.canvas.id || mintId('cnv_');
    const nextCanvas = { ...params.canvas, id };
    const features = doc.features.slice();
    const index = features.findIndex((f) => f.id === found.feature.id);
    features[index] = {
      ...found.feature,
      params: {
        ...found.feature.params,
        canvases: [...(found.sketch.canvases ?? []), nextCanvas],
      },
    };
    return { ...doc, features };
  },
});

globalCommandRegistry.register({
  type: 'sketch.updateCanvas',
  version: 1,
  description: 'Updates position, size, rotation, opacity, or flip of a reference image canvas.',
  schema: z.object({
    sketch: z.string(),
    canvasId: z.string().min(1),
    patch: SketchCanvasSchema.partial(),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const list = found.sketch.canvases ?? [];
    const existingIndex = list.findIndex((c) => c.id === params.canvasId);
    if (existingIndex < 0) throw new Error(`No canvas '${params.canvasId}' in '${found.sketch.name}'.`);
    const nextCanvases = list.slice();
    nextCanvases[existingIndex] = { ...nextCanvases[existingIndex]!, ...params.patch, id: params.canvasId };
    const features = doc.features.slice();
    const index = features.findIndex((f) => f.id === found.feature.id);
    features[index] = {
      ...found.feature,
      params: {
        ...found.feature.params,
        canvases: nextCanvases,
      },
    };
    return { ...doc, features };
  },
});

globalCommandRegistry.register({
  type: 'sketch.deleteCanvas',
  version: 1,
  description: 'Removes a reference image canvas from a sketch.',
  schema: z.object({
    sketch: z.string(),
    canvasId: z.string().min(1),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const nextCanvases = (found.sketch.canvases ?? []).filter((c) => c.id !== params.canvasId);
    if (nextCanvases.length === (found.sketch.canvases ?? []).length) return doc;
    const features = doc.features.slice();
    const index = features.findIndex((f) => f.id === found.feature.id);
    features[index] = {
      ...found.feature,
      params: {
        ...found.feature.params,
        canvases: nextCanvases,
      },
    };
    return { ...doc, features };
  },
});

globalCommandRegistry.register({
  type: 'sketch.updateSvgGroup',
  version: 1,
  description:
    'Repositions, scales, stretches, or rotates a placed SVG group’s surviving sketch lines inside a sketch.',
  schema: z.object({
    sketch: z.string(),
    groupId: z.string().min(1),
    patch: z.object({
      center: z.tuple([z.number(), z.number()]),
      widthMm: z.number().positive(),
      heightMm: z.number().positive(),
      angleDeg: z.number(),
    }),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const list = found.sketch.svgs ?? [];
    const gi = list.findIndex((g) => g.id === params.groupId);
    if (gi < 0) throw new Error(`No SVG placement '${params.groupId}' in '${found.sketch.name}'.`);
    const prev = list[gi]!;
    const ctx = parameterContext(doc);

    const oldRad = (prev.angleDeg * Math.PI) / 180;
    const oc = Math.cos(oldRad);
    const os = Math.sin(oldRad);
    const oldW = Math.max(prev.widthMm, 1e-4);
    const oldH = Math.max(prev.heightMm, 1e-4);

    const newRad = (params.patch.angleDeg * Math.PI) / 180;
    const nc = Math.cos(newRad);
    const ns = Math.sin(newRad);
    const newW = Math.max(params.patch.widthMm, 1e-4);
    const newH = Math.max(params.patch.heightMm, 1e-4);

    const remapPt = ([ux, uy]: [number, number]): [number, number] => {
      const dx = ux - prev.center[0];
      const dy = uy - prev.center[1];
      const lx = dx * oc + dy * os;
      const ly = -dx * os + dy * oc;
      const nx = (lx / oldW) * newW;
      const ny = (ly / oldH) * newH;
      return [
        params.patch.center[0] + nx * nc - ny * ns,
        params.patch.center[1] + nx * ns + ny * nc,
      ];
    };

    const round6 = (n: number) => {
      const r = Math.round(n * 1e6) / 1e6;
      return Object.is(r, -0) ? 0 : r;
    };

    const targetIds = new Set(prev.lineIds);
    const survivingIds: string[] = [];
    const nextEntities = { ...found.sketch.entities };
    const nextSolved = { ...found.sketch.solved };

    const nextLines: SketchLine[] = found.sketch.lines.map((line) => {
      if (!targetIds.has(line.id)) return line;
      survivingIds.push(line.id);
      const uv = lineUv(line, ctx);
      const a = remapPt(uv.start);
      const b = remapPt(uv.end);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.max(Math.hypot(dx, dy), 1e-4);
      const angDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      const ra: [number, number] = [round6(a[0]), round6(a[1])];
      const rb: [number, number] = [round6(b[0]), round6(b[1])];

      const p1Id = line.p1 ?? `${line.id}_p1`;
      const p2Id = line.p2 ?? `${line.id}_p2`;
      if (nextEntities[p1Id]?.kind === 'point') {
        nextEntities[p1Id] = { ...nextEntities[p1Id], x: ra[0], y: ra[1] };
      }
      if (nextEntities[p2Id]?.kind === 'point') {
        nextEntities[p2Id] = { ...nextEntities[p2Id], x: rb[0], y: rb[1] };
      }
      if (nextSolved[p1Id]) nextSolved[p1Id] = ra;
      if (nextSolved[p2Id]) nextSolved[p2Id] = rb;

      return {
        ...line,
        start: ra,
        length: toExpression(`${round6(len)} mm`, 'length'),
        angle: toExpression(`${round6(angDeg)} deg`, 'angle'),
      };
    });

    const nextSvgs = list.slice();
    nextSvgs[gi] = {
      ...prev,
      center: params.patch.center,
      widthMm: params.patch.widthMm,
      heightMm: params.patch.heightMm,
      angleDeg: params.patch.angleDeg,
      lineIds: survivingIds,
    };

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: nextLines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      ellipses: found.sketch.ellipses,
      entities: nextEntities,
      constraints: found.sketch.constraints,
      dimensions: found.sketch.dimensions,
      solved: nextSolved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length > 0 ? { outline: found.sketch.outline } : {}),
      ...(found.sketch.outlineState ? { outlineState: found.sketch.outlineState } : {}),
      ...(found.sketch.offsets ? { offsets: found.sketch.offsets } : {}),
      ...(found.sketch.texts ? { texts: found.sketch.texts } : {}),
      ...(found.sketch.canvases ? { canvases: found.sketch.canvases } : {}),
      svgs: nextSvgs,
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

globalCommandRegistry.register({
  type: 'sketch.unlinkSvgGroup',
  version: 1,
  description: 'Detaches an SVG group metadata wrapper so its lines remain plain independent sketch lines.',
  schema: z.object({
    sketch: z.string(),
    groupId: z.string().min(1),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const nextSvgs = (found.sketch.svgs ?? []).filter((g) => g.id !== params.groupId);
    if (nextSvgs.length === (found.sketch.svgs ?? []).length) return doc;
    const features = doc.features.slice();
    const index = features.findIndex((f) => f.id === found.feature.id);
    features[index] = {
      ...found.feature,
      params: {
        ...found.feature.params,
        svgs: nextSvgs,
      },
    };
    return { ...doc, features };
  },
});

function removeLinesFromSketch(sketch: SketchRecord, targetIds: Set<string>) {
  const removedPointIds = new Set<string>();
  const keptLines = sketch.lines.filter((line) => {
    if (!targetIds.has(line.id)) return true;
    removedPointIds.add(line.p1 ?? `${line.id}_p1`);
    removedPointIds.add(line.p2 ?? `${line.id}_p2`);
    return false;
  });

  const usedPointIds = new Set<string>();
  for (const l of keptLines) {
    usedPointIds.add(l.p1 ?? `${l.id}_p1`);
    usedPointIds.add(l.p2 ?? `${l.id}_p2`);
  }
  for (const c of sketch.circles) usedPointIds.add(c.centerId ?? `${c.id}_c`);
  for (const a of sketch.arcs) {
    usedPointIds.add(a.p1 ?? `${a.id}_p1`);
    usedPointIds.add(a.p2 ?? `${a.id}_p2`);
    if (a.centerId) usedPointIds.add(a.centerId);
  }
  for (const sp of sketch.splines) {
    for (let i = 0; i < sp.points.length; i += 1) usedPointIds.add(`${sp.id}_p${i}`);
  }
  for (const e of sketch.ellipses) {
    usedPointIds.add(e.p1 ?? `${e.id}_p1`);
    usedPointIds.add(e.p2 ?? `${e.id}_p2`);
  }

  const deadEntityIds = new Set<string>(targetIds);
  for (const pid of removedPointIds) {
    if (!usedPointIds.has(pid)) deadEntityIds.add(pid);
  }

  const nextEntities = { ...sketch.entities };
  const nextSolved = { ...sketch.solved };
  for (const id of deadEntityIds) {
    delete nextEntities[id];
    delete nextSolved[id];
  }
  const nextConstraints: typeof sketch.constraints = {};
  for (const [cid, c] of Object.entries(sketch.constraints)) {
    if (!c.refs.some((r) => deadEntityIds.has(r))) nextConstraints[cid] = c;
  }
  const nextDimensions: typeof sketch.dimensions = {};
  for (const [did, d] of Object.entries(sketch.dimensions)) {
    if (!d.refs.some((r) => deadEntityIds.has(r))) nextDimensions[did] = d;
  }
  return { nextLines: keptLines, nextEntities, nextSolved, nextConstraints, nextDimensions };
}

globalCommandRegistry.register({
  type: 'sketch.deleteSvgGroup',
  version: 1,
  description: 'Deletes a placed SVG group and all of its surviving sketch lines.',
  schema: z.object({
    sketch: z.string(),
    groupId: z.string().min(1),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const list = found.sketch.svgs ?? [];
    const target = list.find((g) => g.id === params.groupId);
    if (!target) return doc;

    const pruned = removeLinesFromSketch(found.sketch, new Set(target.lineIds));
    const nextSvgs = list.filter((g) => g.id !== params.groupId);
    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: pruned.nextLines,
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      ellipses: found.sketch.ellipses,
      entities: pruned.nextEntities,
      constraints: pruned.nextConstraints,
      dimensions: pruned.nextDimensions,
      solved: pruned.nextSolved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length > 0 ? { outline: found.sketch.outline } : {}),
      ...(found.sketch.outlineState ? { outlineState: found.sketch.outlineState } : {}),
      ...(found.sketch.offsets ? { offsets: found.sketch.offsets } : {}),
      ...(found.sketch.texts ? { texts: found.sketch.texts } : {}),
      ...(found.sketch.canvases ? { canvases: found.sketch.canvases } : {}),
      svgs: nextSvgs,
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});

globalCommandRegistry.register({
  type: 'sketch.resetSvgGroup',
  version: 1,
  description:
    'Restores a placed SVG group back to its original lines and natural aspect ratio at its current width and center.',
  schema: z.object({
    sketch: z.string(),
    groupId: z.string().min(1),
    polylines: z.array(PolylineBatchItemSchema).optional(),
    widthMm: z.number().positive().optional(),
    heightMm: z.number().positive().optional(),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const list = found.sketch.svgs ?? [];
    const gi = list.findIndex((g) => g.id === params.groupId);
    if (gi < 0) throw new Error(`No SVG placement '${params.groupId}' in '${found.sketch.name}'.`);
    const prev = list[gi]!;

    const srcPolylines = params.polylines ?? prev.initialPolylines;
    if (!srcPolylines || srcPolylines.length === 0) {
      throw new Error('Original SVG geometry is not available for this placement.');
    }

    const round6 = (n: number) => {
      const r = Math.round(n * 1e6) / 1e6;
      return Object.is(r, -0) ? 0 : r;
    };

    const pruned = removeLinesFromSketch(found.sketch, new Set(prev.lineIds));
    const natW = Math.max(params.widthMm ?? prev.naturalWidthMm, 1e-4);
    const natH = Math.max(params.heightMm ?? prev.naturalHeightMm, 1e-4);
    const targetW = Math.max(prev.widthMm, 0.5);
    const targetH = Math.max(targetW * (natH / natW), 0.5);
    const sx = targetW / natW;
    const sy = targetH / natH;
    const hw = natW * 0.5;
    const hh = natH * 0.5;
    const [cx, cy] = prev.center;

    const freshLines: SketchLine[] = [];
    for (const poly of srcPolylines) {
      const pts = poly.points;
      const segCount = poly.closed ? pts.length : pts.length - 1;
      if (segCount < 1) continue;
      for (let i = 0; i < segCount; i += 1) {
        const ra = pts[i]!;
        const rb = pts[(i + 1) % pts.length]!;
        const a: [number, number] = [cx + (ra[0] - hw) * sx, cy + (ra[1] - hh) * sy];
        const b: [number, number] = [cx + (rb[0] - hw) * sx, cy + (rb[1] - hh) * sy];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len <= 1e-4) continue;
        const angDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
        const lineId = mintId('ln_');
        freshLines.push({
          id: lineId,
          start: [round6(a[0]), round6(a[1])],
          length: toExpression(`${round6(len)} mm`, 'length'),
          angle: toExpression(`${round6(angDeg)} deg`, 'angle'),
          p1: `${lineId}_p1`,
          p2: `${lineId}_p2`,
        });
      }
    }
    if (freshLines.length === 0) {
      throw new Error('Reset SVG produced no line segments.');
    }

    const nextSvgs = list.slice();
    nextSvgs[gi] = {
      ...prev,
      widthMm: targetW,
      heightMm: targetH,
      angleDeg: 0,
      naturalWidthMm: natW,
      naturalHeightMm: natH,
      initialPolylines: srcPolylines.map((p) => ({
        points: p.points,
        closed: Boolean(p.closed),
      })),
      lineIds: freshLines.map((l) => l.id),
    };

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: [...pruned.nextLines, ...freshLines],
      circles: found.sketch.circles,
      arcs: found.sketch.arcs,
      splines: found.sketch.splines,
      ellipses: found.sketch.ellipses,
      entities: pruned.nextEntities,
      constraints: pruned.nextConstraints,
      dimensions: pruned.nextDimensions,
      solved: pruned.nextSolved,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length > 0 ? { outline: found.sketch.outline } : {}),
      ...(found.sketch.outlineState ? { outlineState: found.sketch.outlineState } : {}),
      ...(found.sketch.offsets ? { offsets: found.sketch.offsets } : {}),
      ...(found.sketch.texts ? { texts: found.sketch.texts } : {}),
      ...(found.sketch.canvases ? { canvases: found.sketch.canvases } : {}),
      svgs: nextSvgs,
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});





globalCommandRegistry.register({
  type: 'sketch.scaleSketch',
  version: 1,
  description: 'Uniformly scales all geometry, canvases, SVGs, and length dimensions in a sketch around a 2D anchor point.',
  schema: z.object({
    sketch: z.string(),
    factor: z.number().positive(),
    anchor: z.tuple([z.number(), z.number()]).optional(),
  }),
  execute: (doc, params) => {
    const found = findSketch(doc, params.sketch);
    if (!found) throw new Error(`No sketch named '${params.sketch}'.`);
    const factor = params.factor;
    if (!Number.isFinite(factor) || factor <= 1e-6 || factor > 1e6) {
      throw new Error('Scale factor must be a positive finite number.');
    }
    const anchor: [number, number] = params.anchor ?? [0, 0];
    const ctx = parameterContext(doc);
    const round6 = (n: number) => {
      const r = Math.round(n * 1e6) / 1e6;
      return Object.is(r, -0) ? 0 : r;
    };
    const scalePt = ([x, y]: [number, number]): [number, number] => [
      round6(anchor[0] + (x - anchor[0]) * factor),
      round6(anchor[1] + (y - anchor[1]) * factor),
    ];

    const nextLines = found.sketch.lines.map((line) => {
      const p1 = scalePt(line.start);
      const len = lengthMm(line.length, ctx) * factor;
      return {
        ...line,
        start: p1,
        length: { expr: `${round6(len)} mm`, unit: 'length' as const },
      };
    });

    const nextCircles = found.sketch.circles.map((cir) => ({
      ...cir,
      center: scalePt(cir.center),
      radius: { expr: `${round6(lengthMm(cir.radius, ctx) * factor)} mm`, unit: 'length' as const },
    }));

    const nextArcs = found.sketch.arcs.map((arc) => ({
      ...arc,
      start: scalePt(arc.start),
      end: scalePt(arc.end),
      mid: scalePt(arc.mid),
    }));

    const nextSplines = found.sketch.splines.map((sp) => ({
      ...sp,
      points: sp.points.map((pt) => scalePt(pt)),
      ...(sp.handles
        ? {
            handles: sp.handles.map((h) =>
              h ? ([round6(h[0] * factor), round6(h[1] * factor)] as [number, number]) : null,
            ),
          }
        : {}),
    }));

    const nextEllipses = found.sketch.ellipses.map((el) => ({
      ...el,
      start: scalePt(el.start),
      end: scalePt(el.end),
      minor: { expr: `${round6(lengthMm(el.minor, ctx) * factor)} mm`, unit: 'length' as const },
    }));

    const nextCanvases = found.sketch.canvases?.map((c) => ({
      ...c,
      center: scalePt(c.center),
      widthMm: round6(Math.max(0.05, c.widthMm * factor)),
      heightMm: round6(Math.max(0.05, c.heightMm * factor)),
    }));

    const nextSvgs = found.sketch.svgs?.map((g) => ({
      ...g,
      center: scalePt(g.center),
      widthMm: round6(Math.max(0.05, g.widthMm * factor)),
      heightMm: round6(Math.max(0.05, g.heightMm * factor)),
    }));

    const nextEntities: typeof found.sketch.entities = {};
    for (const [id, ent] of Object.entries(found.sketch.entities)) {
      if (ent.kind === 'point') {
        const [sx, sy] = scalePt([ent.x, ent.y]);
        nextEntities[id] = { ...ent, x: sx, y: sy };
      } else if (ent.kind === 'circle') {
        nextEntities[id] = { ...ent, radius: round6(ent.radius * factor) };
      } else {
        nextEntities[id] = ent;
      }
    }

    const nextDimensions: typeof found.sketch.dimensions = {};
    for (const [id, dim] of Object.entries(found.sketch.dimensions)) {
      if (dim.kind !== 'angle' && dim.expr) {
        try {
          const val = lengthMm(dim.expr, ctx) * factor;
          nextDimensions[id] = {
            ...dim,
            expr: { expr: `${round6(val)} mm`, unit: 'length' as const },
          };
          continue;
        } catch {
          // Keep original dimension if expression cannot be evaluated.
        }
      }
      nextDimensions[id] = dim;
    }

    const rawParams: SketchParams = {
      plane: found.sketch.plane,
      lines: nextLines,
      circles: nextCircles,
      arcs: nextArcs,
      splines: nextSplines,
      ellipses: nextEllipses,
      entities: nextEntities,
      constraints: found.sketch.constraints,
      dimensions: nextDimensions,
      ...(found.sketch.placement ? { placement: found.sketch.placement } : {}),
      ...(found.sketch.outline.length > 0 ? { outline: found.sketch.outline } : {}),
      ...(found.sketch.outlineState ? { outlineState: found.sketch.outlineState } : {}),
      ...(found.sketch.offsets ? { offsets: found.sketch.offsets } : {}),
      ...(found.sketch.texts ? { texts: found.sketch.texts } : {}),
      ...(nextCanvases ? { canvases: nextCanvases } : {}),
      ...(nextSvgs ? { svgs: nextSvgs } : {}),
    };
    return updateSketchFeatureWithSolve(doc, found.feature, rawParams);
  },
});
