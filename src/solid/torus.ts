/**
 * Solid Torus primitive command (`solid.torus`).
 * Fusion-style 2-step primitive: placed on a plane at a center point, sized by
 * major ring diameter and tube thickness (tube diameter), with New Body / Join / Cut / Intersect.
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

const TorusSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  diameter: ExprInputSchema,
  thickness: ExprInputSchema,
  center: Vec3Schema.optional(),
  centerUv: z.tuple([z.number(), z.number()]).optional(),
  plane: PrimitivePlaneSchema.optional(),
  faceRef: TopoRefSchema.optional(),
  operation: z.enum(['new_body', 'join', 'cut', 'intersect']).optional(),
  body: z.string().optional(),
  targets: z.array(z.string()).optional(),
});

export type TorusParamsInput = z.infer<typeof TorusSchema>;
export type { PrimitiveOperation, PrimitivePlane, Vec3 };

globalCommandRegistry.register({
  type: 'solid.torus',
  version: 1,
  description:
    'Creates a torus primitive centered at a point on a plane with the given major ring diameter and tube thickness (in millimetres). Supports New Body, Join, Cut, and Intersect operations.',
  schema: TorusSchema,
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
      type: 'solid.torus',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.torus', 'Torus '),
      suppressed: false,
      params: {
        diameter: toExpression(params.diameter, 'length'),
        thickness: toExpression(params.thickness, 'length'),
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
