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

export interface VertexTargetRef {
  body: string;
  point: [number, number, number];
  tipAxis: [number, number, number];
  cutAxis?: [number, number, number];
  concave?: boolean;
  edgeDirs?: [number, number, number][];
  edgeLengths?: number[];
  edgeDistances?: number[];
  /**
   * Transient (non-persisted) 3D polylines for curved converging edges, oriented starting at
   * `point`, so viewport setback handles and dot drags ride along curved edges instead of
   * shooting off along the straight tangent ray. Straight edges use `null`.
   */
  edgePolylines?: ([number, number, number][] | null)[];
}

export type VertexFilletStyle = 'dome' | 'smooth';
export type FilletType = 'constant' | 'twoDistances' | 'chordLength' | 'variable';
export type FilletContinuity = 'circular' | 'G2' | 'G3' | 'custom' | 'print';
export type FilletCornerFlavor = 'patch' | 'mitre' | 'setback';
export type ConcentricWallRef = 'outer' | 'inner';

const FilletSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    radius: ExprInputSchema,
    filletType: z.enum(['constant', 'twoDistances', 'chordLength', 'variable']).optional(),
    distance2: ExprInputSchema.optional(),
    swapped: z.union([z.boolean(), z.array(z.boolean())]).optional(),
    radiusEnd: ExprInputSchema.optional(),
    continuity: z.enum(['circular', 'G2', 'G3', 'custom', 'print']).optional(),
    printFlip: z.boolean().optional(),
    printAngle: z.number().min(15).max(75).optional(),
    fullness: z.number().min(0.1).max(2.5).optional(),
    skew: z.number().min(-0.85).max(0.85).optional(),
    cornerFlavor: z.enum(['patch', 'mitre', 'setback']).optional(),
    concentricWall: z.boolean().optional(),
    concentricWallRef: z.enum(['outer', 'inner']).optional(),
    tangentChain: z.boolean().optional(),
    edges: z.array(TopoEdgeSchema).default([]),
    vertices: z.array(VertexTargetSchema).optional(),
    vertexStyle: z.enum(['dome', 'smooth']).optional(),
  })
  .refine((data) => data.edges.length > 0 || (data.vertices?.length ?? 0) > 0, {
    message: 'Fillet needs at least one edge or vertex.',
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
    const edges = (params.edges ?? []).map((edge) => ({
      ...edge,
      kind: 'topo' as const,
      signature: edge.signature as GeomSignature,
    }));
    const featParams: Record<string, unknown> = { radius: toExpression(params.radius, 'length') };
    if (params.filletType && params.filletType !== 'constant') {
      featParams.filletType = params.filletType;
    }
    if (params.filletType === 'twoDistances' && params.distance2 !== undefined) {
      featParams.distance2 = toExpression(params.distance2, 'length');
    }
    if (params.filletType === 'twoDistances' && params.swapped) {
      if (Array.isArray(params.swapped)) {
        if (params.swapped.some(Boolean)) featParams.swapped = params.swapped.map(Boolean);
      } else {
        featParams.swapped = true;
      }
    }
    if (params.filletType === 'variable' && params.radiusEnd !== undefined) {
      featParams.radiusEnd = toExpression(params.radiusEnd, 'length');
    }
    if (params.continuity && params.continuity !== 'circular') {
      featParams.continuity = params.continuity;
    }
    if (params.continuity === 'print' && params.printFlip) {
      featParams.printFlip = true;
    }
    if (params.continuity === 'print' && typeof params.printAngle === 'number' && Number.isFinite(params.printAngle) && Math.abs(params.printAngle - 45) > 0.05) {
      featParams.printAngle = params.printAngle;
    }
    if (params.continuity === 'custom' && typeof params.fullness === 'number' && Number.isFinite(params.fullness)) {
      featParams.fullness = params.fullness;
    }
    if (params.continuity === 'custom' && typeof params.skew === 'number' && Number.isFinite(params.skew) && Math.abs(params.skew) > 1e-3) {
      featParams.skew = params.skew;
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
    if (params.tangentChain === false) {
      featParams.tangentChain = false;
    }
    if (params.vertices && params.vertices.length > 0) {
      featParams.vertices = params.vertices;
      featParams.vertexStyle = params.vertexStyle ?? 'dome';
    }
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.fillet',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.fillet', 'Fillet '),
      suppressed: false,
      params: featParams,
      refs: { edges },
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
