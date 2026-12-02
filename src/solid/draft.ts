/**
 * Solid Draft command (`solid.draft`).
 * Applies Fixed Plane or Parting Line draft to faces of a solid body.
 */
import { z } from 'zod';
import { FeatureNode, GeomSignature, Ref } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';
import { signatureFromOrigin } from '../core/naming/topoRef';

export type DraftType = 'fixedPlane' | 'partingLine';
export type DraftAngleMode = 'relative' | 'absolute';
export type DraftDirectionMode = 'oneSide' | 'twoSides' | 'symmetric';
export type DraftPartingLineType = 'move' | 'fixed';

export type DraftPlaneSource =
  | { kind: 'datum'; id: string }
  | { kind: 'plane'; origin: [number, number, number]; normal: [number, number, number] }
  | { kind: 'face'; body: string; name: string };

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

const GeomSignatureSchema = z.object({
  entity: z.enum(['face', 'edge', 'vertex']),
  geomType: z.string(),
  frame: z.array(z.number()),
  centroid: Vec3Schema,
  size: z.number(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]),
  neighborNames: z.array(z.string()),
});

const TopoRefSchema = z.object({
  kind: z.literal('topo'),
  body: z.string(),
  name: z.string(),
  signature: GeomSignatureSchema.optional(),
  policy: z.enum(['all', 'best', 'ask']).optional(),
});

const PlaneSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('datum'), id: z.string() }),
  z.object({ kind: z.literal('plane'), origin: Vec3Schema, normal: Vec3Schema }),
  z.object({ kind: z.literal('face'), body: z.string(), name: z.string() }),
]);

const DraftSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  draftType: z.enum(['fixedPlane', 'partingLine']).optional(),
  body: z.string(),
  pullPlane: PlaneSourceSchema,
  pullFace: TopoRefSchema.optional(),
  partingTool: PlaneSourceSchema.optional(),
  partingFace: TopoRefSchema.optional(),
  faces: z.array(TopoRefSchema).min(1),
  fixedEdges: z.array(TopoRefSchema).optional(),
  flipPullDirection: z.boolean().optional(),
  angleMode: z.enum(['relative', 'absolute']).optional(),
  direction: z.enum(['oneSide', 'twoSides', 'symmetric']).optional(),
  angle: ExprInputSchema,
  angle2: ExprInputSchema.optional(),
  tangentChain: z.boolean().optional(),
  partingLineType: z.enum(['move', 'fixed']).optional(),
});

export type DraftTopoRef = Extract<Ref, { kind: 'topo' }>;

function toTopoRef(item: z.infer<typeof TopoRefSchema>): DraftTopoRef {
  return {
    kind: 'topo',
    body: item.body,
    name: item.name,
    signature: (item.signature as GeomSignature | undefined) ?? signatureFromOrigin([0, 0, 0]),
    policy: item.policy ?? 'best',
  };
}

globalCommandRegistry.register({
  type: 'solid.draft',
  version: 1,
  description:
    'Applies draft (taper) to faces of a solid body using Fixed Plane or Parting Line mode, supporting Relative/Absolute angles, One Side / Two Sides / Symmetric draft, Tangent Chain, and Fixed Edges.',
  schema: DraftSchema,
  execute: (doc, params) => {
    const draftType: DraftType = params.draftType ?? 'fixedPlane';
    const direction: DraftDirectionMode = params.direction ?? 'oneSide';
    const angleMode: DraftAngleMode = params.angleMode ?? 'relative';
    const partingLineType: DraftPartingLineType = params.partingLineType ?? 'move';
    const refs: Record<string, Ref | Ref[]> = {
      faces: params.faces.map(toTopoRef),
    };
    if (params.pullFace) refs.pullFace = toTopoRef(params.pullFace);
    if (params.partingFace) refs.partingFace = toTopoRef(params.partingFace);
    if (params.fixedEdges && params.fixedEdges.length > 0) {
      refs.fixedEdges = params.fixedEdges.map(toTopoRef);
    }

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.draft',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.draft', 'Draft '),
      suppressed: false,
      params: {
        draftType,
        body: params.body,
        pullPlane: params.pullPlane,
        ...(params.partingTool ? { partingTool: params.partingTool } : {}),
        flipPullDirection: params.flipPullDirection === true,
        angleMode,
        direction,
        angle: toExpression(params.angle, 'angle'),
        ...(params.angle2 !== undefined ? { angle2: toExpression(params.angle2, 'angle') } : {}),
        tangentChain: params.tangentChain !== false,
        partingLineType,
      },
      refs,
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
