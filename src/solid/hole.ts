/**
 * Solid Hole command (`solid.hole`).
 * Drops a clearance, counterbore, countersink, or heat-set hole on a face or a sketch point.
 * The kernel primitives are Hole, CounterBoreHole, and CounterSinkHole. Heat-set is a Hole.
 */
import { z } from 'zod';
import { FeatureNode, GeomSignature, Ref } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';
import { signatureFromOrigin } from '../core/naming/topoRef';
import { DRILL_POINTS, HOLE_KINDS, HOLE_SIZES, OFFSET_MODES, TAP_TYPES, THREADS } from './holePresets';

const GeomSignatureSchema = z.object({
  entity: z.enum(['face', 'edge', 'vertex']),
  geomType: z.string(),
  frame: z.array(z.number()),
  centroid: z.tuple([z.number(), z.number(), z.number()]),
  size: z.number(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]),
  neighborNames: z.array(z.string()),
});

const TopoFaceSchema = z.object({
  kind: z.literal('topo'),
  body: z.string(),
  name: z.string(),
  signature: GeomSignatureSchema.optional(),
  policy: z.enum(['all', 'best', 'ask']).optional(),
});

const Vec3 = z.tuple([z.number(), z.number(), z.number()]);

const HoleSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  size: z.enum(HOLE_SIZES),
  kind: z.enum(HOLE_KINDS),
  depthMode: z.enum(['blind', 'through']).optional(),
  depth: ExprInputSchema.optional(),
  /** Pilot diameter. Omitted means the preset diameter for `size` and `kind`. */
  diameter: ExprInputSchema.optional(),
  /** Optional custom counterbore / countersink head diameter. */
  headDiameter: ExprInputSchema.optional(),
  /** Optional custom counterbore depth. */
  headDepth: ExprInputSchema.optional(),
  /** Optional custom countersink included angle in degrees. */
  countersinkAngle: z.number().finite().positive().lt(180).optional(),
  /** Optional UI metadata so re-editing restores the exact preset selection. */
  purpose: z.enum(['clearance', 'selftap', 'tap', 'insert', 'pressfit', 'custom']).optional(),
  tap: z.enum(TAP_TYPES).optional(),
  thread: z.enum(THREADS).optional(),
  offsetMode: z.enum(OFFSET_MODES).optional(),
  /** Distance from the face to where the hole starts, when offsetMode is offset. */
  offset: ExprInputSchema.optional(),
  drillPoint: z.enum(DRILL_POINTS).optional(),
  /** Optional 3D-print support-free horizontal hole roof ('off' | 'peak' | 'flat'). */
  teardrop: z.enum(['off', 'peak', 'flat']).optional(),
  /** Smooth teardrop arch peak amount (0 = original circle, 1 = full 45° teardrop point). */
  teardropPeak: z.number().finite().min(0).max(1).optional(),
  reversed: z.boolean().optional(),
  body: z.string(),
  placement: z.enum(['face', 'sketchPoint', 'onSketch']),
  /** One hole, or a hole at every spot. */
  placementMode: z.enum(['single', 'multiple']).optional(),
  at: Vec3,
  normal: Vec3,
  /** True when the user dragged the hole off its initial sketch point/line anchor. */
  movedFromSketch: z.boolean().optional(),
  face: TopoFaceSchema.optional(),
  sketchId: z.string().optional(),
  pointId: z.string().optional(),
  lineId: z.string().optional(),
  /** 0 at the line start, 1 at the line end. 0.5 is the midpoint. */
  t: z.number().optional(),
  spots: z
    .array(
      z.object({
        at: Vec3,
        normal: Vec3,
        movedFromSketch: z.boolean().optional(),
        body: z.string().optional(),
        placement: z.enum(['face', 'sketchPoint', 'onSketch']).optional(),
        faceName: z.string().optional(),
        sketchId: z.string().optional(),
        pointId: z.string().optional(),
        lineId: z.string().optional(),
        t: z.number().optional(),
      }),
    )
    .optional(),
});

export type HoleFaceRef = Extract<Ref, { kind: 'topo' }>;

function storedFace(face: z.infer<typeof TopoFaceSchema> | undefined): HoleFaceRef | null {
  if (!face) return null;
  return {
    kind: 'topo',
    body: face.body,
    name: face.name,
    signature: (face.signature as GeomSignature | undefined) ?? signatureFromOrigin(face.signature?.centroid ?? [0, 0, 0]),
    policy: face.policy ?? 'best',
  };
}

globalCommandRegistry.register({
  type: 'solid.hole',
  version: 1,
  description:
    'Cuts a standard hole into a solid. size is M2, M3, M4, or M5. kind is clearance, counterbore, countersink, or heatset. placement is face or sketchPoint. at is the point on the face or the sketch point, in millimetres, and normal is the face outward normal. depthMode through cuts through the solid; blind uses depth. reversed drills along the outward normal. Clearance, counterbore, and countersink use the kernel hole primitives. Heat-set uses Hole at the insert pilot diameter.',
  schema: HoleSchema,
  execute: (doc, params) => {
    const depthMode = params.depthMode ?? (params.kind === 'heatset' ? 'blind' : 'through');
    const face = params.placement === 'face' ? storedFace(params.face) : null;
    if (params.placement === 'face' && !face) throw new Error('Hole needs a face.');
    if (params.placement === 'sketchPoint' && (!params.sketchId || !params.pointId)) {
      throw new Error('Hole needs a sketch point.');
    }
    if (params.placement === 'onSketch' && (!params.sketchId || !params.lineId)) {
      throw new Error('Hole needs a sketch line.');
    }
    const featParams: Record<string, unknown> = {
      size: params.size,
      kind: params.kind,
      depthMode,
      reversed: Boolean(params.reversed),
      body: params.body,
      placement: params.placement,
      at: params.at,
      normal: params.normal,
    };
    if (depthMode === 'blind' && params.depth !== undefined) {
      featParams.depth = toExpression(params.depth, 'length');
    }
    if (params.diameter !== undefined) featParams.diameter = toExpression(params.diameter, 'length');
    if (params.headDiameter !== undefined) featParams.headDiameter = toExpression(params.headDiameter, 'length');
    if (params.headDepth !== undefined) featParams.headDepth = toExpression(params.headDepth, 'length');
    if (params.countersinkAngle !== undefined) featParams.countersinkAngle = params.countersinkAngle;
    if (params.purpose) featParams.purpose = params.purpose;
    if (params.tap) featParams.tap = params.tap;
    if (params.thread) featParams.thread = params.thread;
    if (params.offsetMode) featParams.offsetMode = params.offsetMode;
    if (params.offsetMode === 'offset' && params.offset !== undefined) {
      featParams.offset = toExpression(params.offset, 'length');
    }
    if (params.movedFromSketch) featParams.movedFromSketch = true;
    if (params.drillPoint) featParams.drillPoint = params.drillPoint;
    if (params.teardrop && params.teardrop !== 'off') {
      featParams.teardrop = params.teardrop;
      if (params.teardropPeak !== undefined) featParams.teardropPeak = params.teardropPeak;
    }
    if (params.placementMode) featParams.placementMode = params.placementMode;
    if (params.spots && params.spots.length > 0) featParams.spots = params.spots;
    if (params.placement === 'sketchPoint') {
      featParams.sketchId = params.sketchId;
      featParams.pointId = params.pointId;
    }
    if (params.placement === 'onSketch') {
      featParams.sketchId = params.sketchId;
      featParams.lineId = params.lineId;
      featParams.t = params.t ?? 0.5;
    }
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.hole',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.hole', 'Hole '),
      suppressed: false,
      params: featParams,
      refs: face ? { face } : {},
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
