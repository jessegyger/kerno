/**
 * Fillet command. The edge is a topo ref (name + geometric signature).
 * Regen resolves it with resolveTopoRef. The gizmo lives in filletGizmo.ts.
 */
import { z } from 'zod';
import { FeatureNode, GeomSignature, Ref } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';

const GeomSignatureSchema = z.object({
  entity: z.enum(['face', 'edge', 'vertex']),
  geomType: z.string(),
  frame: z.array(z.number()),
  centroid: z.tuple([z.number(), z.number(), z.number()]),
  size: z.number(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]),
  neighborNames: z.array(z.string()),
});

const TopoEdgeSchema = z.object({
  kind: z.literal('topo'),
  body: z.string(),
  name: z.string(),
  signature: GeomSignatureSchema,
  policy: z.enum(['all', 'best', 'ask']),
});

const FilletSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  radius: ExprInputSchema,
  edges: z.array(TopoEdgeSchema).min(1, 'Fillet needs at least one edge.'),
});

export type FilletEdgeRef = Extract<Ref, { kind: 'topo' }>;

export function topoEdgeRef(body: string, name: string, signature: GeomSignature, policy: FilletEdgeRef['policy'] = 'best'): FilletEdgeRef {
  return { kind: 'topo', body, name, signature, policy };
}

globalCommandRegistry.register({
  type: 'solid.fillet',
  version: 1,
  description: 'Rounds specified solid edges by a radius.',
  schema: FilletSchema,
  execute: (doc, params) => {
    const edges = params.edges.map((edge) => ({
      ...edge,
      kind: 'topo' as const,
      signature: edge.signature as GeomSignature,
    }));
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.fillet',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.fillet', 'Fillet '),
      suppressed: false,
      params: { radius: toExpression(params.radius, 'length') },
      refs: { edges },
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
