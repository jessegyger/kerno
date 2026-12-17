/**
 * Solid Box primitive command (`solid.box`).
 * Fusion-style 2-step primitive: placed on a plane at a base corner, sized by
 * signed Length (along plane.x), Width (along plane.y), and Height (along plane.normal),
 * with New Body / Join / Cut / Intersect boolean operation.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode, Ref } from '../core/document/types';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';
import { TopoRefSchema, type TopoRef } from '../core/naming/topoRef';
import {
  PrimitivePlaneSchema,
  worldCenterFromPlane,
  type PrimitiveOperation,
  type PrimitivePlane,
  type Vec3,
} from './sphere';

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

const BoxSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  length: ExprInputSchema,
  width: ExprInputSchema,
  height: ExprInputSchema,
  corner: Vec3Schema.optional(),
  cornerUv: z.tuple([z.number(), z.number()]).optional(),
  plane: PrimitivePlaneSchema.optional(),
  faceRef: TopoRefSchema.optional(),
  operation: z.enum(['new_body', 'join', 'cut', 'intersect']).optional(),
  body: z.string().optional(),
  targets: z.array(z.string()).optional(),
});

export type BoxParamsInput = z.infer<typeof BoxSchema>;
export type { PrimitiveOperation, PrimitivePlane, Vec3 };

export function boxWorldCenter(
  corner: Vec3,
  plane: PrimitivePlane,
  length: number,
  width: number,
  height: number,
): Vec3 {
  return [
    corner[0] + plane.x[0] * (length * 0.5) + plane.y[0] * (width * 0.5) + plane.normal[0] * (height * 0.5),
    corner[1] + plane.x[1] * (length * 0.5) + plane.y[1] * (width * 0.5) + plane.normal[1] * (height * 0.5),
    corner[2] + plane.x[2] * (length * 0.5) + plane.y[2] * (width * 0.5) + plane.normal[2] * (height * 0.5),
  ];
}

globalCommandRegistry.register({
  type: 'solid.box',
  version: 1,
  description:
    'Creates a box primitive starting at a base corner on a plane with signed length (X), width (Y), and height (Z/normal) in millimetres. Supports New Body, Join, Cut, and Intersect operations.',
  schema: BoxSchema,
  execute: (doc, params) => {
    const corner: Vec3 =
      params.corner ??
      (params.plane && params.cornerUv
        ? worldCenterFromPlane(params.plane, params.cornerUv)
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
      type: 'solid.box',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.box', 'Box '),
      suppressed: false,
      params: {
        length: toExpression(params.length, 'length'),
        width: toExpression(params.width, 'length'),
        height: toExpression(params.height, 'length'),
        corner,
        ...(params.cornerUv ? { cornerUv: params.cornerUv } : {}),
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
