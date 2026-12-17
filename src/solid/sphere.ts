/**
 * Solid Sphere primitive command (`solid.sphere`).
 * Fusion-style primitive: placed on a plane (origin datum, construction plane, or planar face)
 * at a center point, sized by diameter, with New Body / Join / Cut / Intersect boolean operation.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode, Ref } from '../core/document/types';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';
import { TopoRefSchema, type TopoRef } from '../core/naming/topoRef';

export type Vec3 = [number, number, number];
export type PrimitiveOperation = 'new_body' | 'join' | 'cut' | 'intersect';

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

export const PrimitivePlaneSchema = z.object({
  kind: z.enum(['datum', 'construction', 'face']),
  datum: z.enum(['xy', 'xz', 'yz']).optional(),
  constructionId: z.string().optional(),
  body: z.string().optional(),
  faceName: z.string().optional(),
  origin: Vec3Schema,
  x: Vec3Schema,
  y: Vec3Schema,
  normal: Vec3Schema,
});

export type PrimitivePlane = z.infer<typeof PrimitivePlaneSchema>;

const SphereSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  diameter: ExprInputSchema,
  center: Vec3Schema.optional(),
  centerUv: z.tuple([z.number(), z.number()]).optional(),
  plane: PrimitivePlaneSchema.optional(),
  faceRef: TopoRefSchema.optional(),
  operation: z.enum(['new_body', 'join', 'cut', 'intersect']).optional(),
  body: z.string().optional(),
  targets: z.array(z.string()).optional(),
});

export type SphereParamsInput = z.infer<typeof SphereSchema>;

export function worldCenterFromPlane(plane: PrimitivePlane, uv: [number, number]): Vec3 {
  return [
    plane.origin[0] + plane.x[0] * uv[0] + plane.y[0] * uv[1],
    plane.origin[1] + plane.x[1] * uv[0] + plane.y[1] * uv[1],
    plane.origin[2] + plane.x[2] * uv[0] + plane.y[2] * uv[1],
  ];
}

globalCommandRegistry.register({
  type: 'solid.sphere',
  version: 1,
  description:
    'Creates a sphere primitive centered at a point (or at centerUv on a plane) with the given diameter (in millimetres, e.g. "40 mm" or an expression). Supports New Body, Join, Cut, and Intersect operations.',
  schema: SphereSchema,
  execute: (doc, params) => {
    const center: Vec3 =
      params.center ??
      (params.plane && params.centerUv
        ? worldCenterFromPlane(params.plane, params.centerUv)
        : params.plane
          ? params.plane.origin
          : [0, 0, 0]);

    const refs: Record<string, Ref | Ref[]> = {};
    if (params.faceRef) {
      refs.face = params.faceRef as TopoRef;
    } else if (params.plane?.kind === 'datum' && params.plane.datum) {
      refs.plane = { kind: 'datum', id: `dat_plane_${params.plane.datum}` };
    } else if (params.plane?.kind === 'construction' && params.plane.constructionId) {
      refs.plane = { kind: 'datum', id: params.plane.constructionId };
    }

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.sphere',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.sphere', 'Sphere '),
      suppressed: false,
      params: {
        diameter: toExpression(params.diameter, 'length'),
        center,
        ...(params.centerUv ? { centerUv: params.centerUv } : {}),
        ...(params.plane ? { plane: params.plane } : {}),
        operation: params.operation ?? 'new_body',
        ...(params.body ? { body: params.body } : {}),
        ...(params.targets && params.targets.length > 0 ? { targets: params.targets } : {}),
      },
      refs,
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
