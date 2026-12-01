import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { hideFeatures, insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { BodyMeta, DocumentModel, FeatureNode } from '../core/document/types';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';
import { TopoRef, TopoRefSchema } from '../core/naming/topoRef';
import { ExtrudeProfile, lastSolidBodyId, loopsForProfiles } from './extrude';
import type { RevolveAxisRef, RevolveOperation, RevolveSpan } from './revolveMath';

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

const PlacementSchema = z.object({
  origin: Vec3Schema,
  x: Vec3Schema,
  y: Vec3Schema,
  normal: Vec3Schema,
});

const ProfileSchema = z.object({
  sketch: z.string(),
  lines: z.array(z.string()).min(1),
  sketches: z.array(z.string()).optional(),
  plane: z.enum(['xy', 'xz', 'yz']).optional(),
  placement: PlacementSchema.optional(),
  at: z.tuple([z.number(), z.number()]).optional(),
});

const FaceSchema = z.object({
  body: z.string(),
  face: z.string(),
  origin: Vec3Schema.optional(),
  normal: Vec3Schema.optional(),
});

const AxisSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('datum'),
    id: z.string(),
  }),
  z.object({
    kind: z.literal('edge'),
    body: z.string(),
    edgeName: z.string(),
    start: Vec3Schema,
    end: Vec3Schema,
    edgeRef: TopoRefSchema.optional(),
  }),
  z.object({
    kind: z.literal('sketchLine'),
    sketchId: z.string(),
    lineId: z.string(),
    start: Vec3Schema,
    end: Vec3Schema,
  }),
  z.object({
    kind: z.literal('cylinderFace'),
    body: z.string(),
    faceName: z.string(),
    origin: Vec3Schema,
    dir: Vec3Schema,
    faceRef: TopoRefSchema.optional(),
  }),
]);

const RevolveSchema = z
  .object({
    profiles: z.array(ProfileSchema).optional(),
    face: FaceSchema.optional(),
    faceRef: TopoRefSchema.optional(),
    axis: AxisSchema,
    axisRef: TopoRefSchema.optional(),
    angle: ExprInputSchema.optional(),
    angle2: ExprInputSchema.optional(),
    span: z.enum(['one', 'two']).optional(),
    operation: z.enum(['join', 'cut', 'intersect', 'new']).optional(),
    body: z.string().optional(),
    id: z.string().optional(),
    name: z.string().optional(),
  })
  .refine((value) => (value.profiles && value.profiles.length > 0) || !!value.face, {
    message: 'Revolve needs a closed profile or a face.',
  });

function intentProfile(profile: ExtrudeProfile): ExtrudeProfile {
  return {
    sketch: profile.sketch,
    lines: [...profile.lines],
    ...(profile.sketches?.length ? { sketches: [...profile.sketches] } : {}),
    ...(profile.plane ? { plane: profile.plane } : {}),
    ...(profile.placement ? { placement: profile.placement } : {}),
    ...(profile.at ? { at: [profile.at[0], profile.at[1]] as [number, number] } : {}),
  };
}

function withBody(doc: DocumentModel, id: string): Record<string, BodyMeta> {
  if (doc.bodies[id]) return doc.bodies;
  return {
    ...doc.bodies,
    [id]: { id, name: nextDisplayName(doc, 'body', 'Body'), color: '#ded8ce', visible: true, opacity: 1 },
  };
}

globalCommandRegistry.register({
  type: 'solid.revolve',
  version: 1,
  description:
    'Revolves closed sketch profiles or a planar solid face around an axis. angle and angle2 are in degrees (default 360 deg on one side). span is one or two. operation is new, join, cut, or intersect.',
  schema: RevolveSchema,
  execute: (doc, params) => {
    const face = params.face as
      | { body: string; face: string; origin?: [number, number, number]; normal?: [number, number, number] }
      | undefined;
    const faceRef = params.faceRef as TopoRef | undefined;
    const axis = params.axis as RevolveAxisRef;
    const axisRef = params.axisRef as TopoRef | undefined;
    const profiles = (params.profiles as ExtrudeProfile[] | undefined) ?? [];
    if (!face) loopsForProfiles(doc, profiles);

    const operation = ((params.operation as RevolveOperation | undefined) ??
      (face ? 'join' : 'new')) as RevolveOperation;
    const span = ((params.span as RevolveSpan | undefined) ?? 'one') as RevolveSpan;
    const existing = lastSolidBodyId(doc);
    if (!face && (operation === 'cut' || operation === 'intersect') && !existing && !params.body) {
      throw new Error(`${operation === 'cut' ? 'Cut' : 'Intersect'} needs a body.`);
    }
    const minted = mintId('body_');
    const body = face
      ? face.body
      : params.body || (operation === 'new' ? minted : existing || minted);

    const refs: FeatureNode['refs'] = {};
    if (faceRef) refs.face = faceRef;
    if (axisRef) refs.axis = axisRef;

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.revolve',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.revolve', 'Revolve'),
      suppressed: false,
      params: {
        ...(profiles.length ? { profiles: profiles.map(intentProfile) } : {}),
        ...(face ? { face } : {}),
        axis,
        angle: toExpression(params.angle ?? '360 deg', 'angle'),
        angle2: toExpression(params.angle2 ?? '0 deg', 'angle'),
        span,
        operation,
        body,
      },
      refs,
      status: 'ok',
      outputs: { bodies: [body] },
    };

    const hide = new Set(
      profiles.flatMap((profile) => (profile.sketches?.length ? profile.sketches : [profile.sketch])),
    );
    const hidden = hideFeatures(doc, hide);
    const nextBodies = operation === 'cut' || operation === 'intersect' ? hidden.bodies : withBody(hidden, body);
    return insertFeature({ ...hidden, bodies: nextBodies }, feat);
  },
});
