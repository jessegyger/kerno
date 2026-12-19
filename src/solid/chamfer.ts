/**
 * Solid Chamfer command (`solid.chamfer`). The edge is a topo ref (name + geometric signature).
 * Regen resolves it with resolveTopoRef. Supports equal-distance and two-distance modes.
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

export type ChamferMode = 'equal' | 'twoDistance';
export type ChamferCornerFlavor = 'patch' | 'mitre' | 'setback';

const VertexTargetSchema = z.object({
  body: z.string(),
  point: z.tuple([z.number(), z.number(), z.number()]),
  tipAxis: z.tuple([z.number(), z.number(), z.number()]),
  cutAxis: z.tuple([z.number(), z.number(), z.number()]).optional(),
  concave: z.boolean().optional(),
  edgeDirs: z.array(z.tuple([z.number(), z.number(), z.number()])).optional(),
  edgeLengths: z.array(z.number()).optional(),
  edgeDistances: z.array(z.number()).optional(),
});

const ChamferSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    mode: z.enum(['equal', 'twoDistance']).default('equal'),
    distance1: ExprInputSchema,
    distance2: ExprInputSchema.optional(),
    edges: z.array(TopoEdgeSchema).default([]),
    vertices: z.array(VertexTargetSchema).optional(),
    swapped: z.array(z.boolean()).optional(),
    cornerFlavor: z.enum(['patch', 'mitre', 'setback']).optional(),
    concentricWall: z.boolean().optional(),
    concentricWallRef: z.enum(['outer', 'inner']).optional(),
  })
  .refine((data) => data.edges.length > 0 || (data.vertices?.length ?? 0) > 0, {
    message: 'Chamfer needs at least one edge or vertex.',
  });

export type ChamferEdgeRef = Extract<Ref, { kind: 'topo' }>;

export function chamferEdgeRef(
  body: string,
  name: string,
  signature: GeomSignature,
  policy: ChamferEdgeRef['policy'] = 'best',
): ChamferEdgeRef {
  return { kind: 'topo', body, name, signature, policy };
}

/**
 * Parses `E{faceA | faceB}` into its two canonical face names sorted consistently
 * with `makeEdgeName` (`Array.prototype.sort()`).
 */
export function canonicalEdgeFaceNames(edgeName: string): [string, string] | null {
  const match = edgeName.match(/^E\{([^|]+)\s*\|\s*([^}~]+)/);
  if (!match) return null;
  const a = match[1].trim();
  const b = match[2].trim();
  return a <= b ? [a, b] : [b, a];
}

globalCommandRegistry.register({
  type: 'solid.chamfer',
  version: 1,
  description: 'Bevels specified solid edges in equal-distance or two-distance mode.',
  schema: ChamferSchema,
  execute: (doc, params) => {
    const mode: ChamferMode = params.mode ?? 'equal';
    const edges = (params.edges ?? []).map((edge) => ({
      ...edge,
      kind: 'topo' as const,
      signature: edge.signature as GeomSignature,
    }));
    const featParams: Record<string, unknown> = {
      mode,
      distance1: toExpression(params.distance1, 'length'),
    };
    if (mode === 'twoDistance' && params.distance2 !== undefined) {
      featParams.distance2 = toExpression(params.distance2, 'length');
    }
    if (mode === 'twoDistance' && params.swapped && params.swapped.some(Boolean)) {
      featParams.swapped = edges.map((_, i) => Boolean(params.swapped?.[i]));
    }
    if (params.vertices && params.vertices.length > 0) {
      featParams.vertices = params.vertices;
    }
    if (params.cornerFlavor && params.cornerFlavor !== 'patch') {
      featParams.cornerFlavor = params.cornerFlavor;
    }
    if (params.concentricWall) {
      featParams.concentricWall = true;
      if (params.concentricWallRef === 'inner') {
        featParams.concentricWallRef = 'inner';
      }
    }
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.chamfer',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.chamfer', 'Chamfer '),
      suppressed: false,
      params: featParams,
      refs: { edges },
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
