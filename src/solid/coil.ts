/**
 * Solid Coil primitive command (`solid.coil`).
 * Fusion-style 2-step helical coil: placed on a plane at a base center, sized by
 * ring diameter, signed height, revolutions, section size, and section shape
 * (circular / square / triangular), with New Body / Join / Cut / Intersect.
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

export type CoilSection = 'circular' | 'square' | 'triangular';
const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

const CoilSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  diameter: ExprInputSchema,
  height: ExprInputSchema,
  revolutions: z.union([z.number(), z.string()]),
  sectionSize: ExprInputSchema,
  section: z.enum(['circular', 'square', 'triangular']).optional(),
  angle: z.union([z.number(), z.string()]).optional(),
  center: Vec3Schema.optional(),
  centerUv: z.tuple([z.number(), z.number()]).optional(),
  plane: PrimitivePlaneSchema.optional(),
  faceRef: TopoRefSchema.optional(),
  operation: z.enum(['new_body', 'join', 'cut', 'intersect']).optional(),
  body: z.string().optional(),
  targets: z.array(z.string()).optional(),
});

export type CoilParamsInput = z.infer<typeof CoilSchema>;
export type { PrimitiveOperation, PrimitivePlane, Vec3 };

globalCommandRegistry.register({
  type: 'solid.coil',
  version: 1,
  description:
    'Creates a helical coil primitive starting at a base center on a plane with diameter, signed height, revolutions, section size (wire diameter/width), and section shape (circular, square, triangular). Supports New Body, Join, Cut, and Intersect.',
  schema: CoilSchema,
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

    const revNum =
      typeof params.revolutions === 'number'
        ? params.revolutions
        : Number.parseFloat(String(params.revolutions));
    const angleNum =
      params.angle === undefined
        ? 0
        : typeof params.angle === 'number'
          ? params.angle
          : Number.parseFloat(String(params.angle));

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.coil',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.coil', 'Coil '),
      suppressed: false,
      params: {
        diameter: toExpression(params.diameter, 'length'),
        height: toExpression(params.height, 'length'),
        revolutions: Number.isFinite(revNum) && revNum > 0 ? revNum : 3,
        sectionSize: toExpression(params.sectionSize, 'length'),
        section: params.section ?? 'circular',
        angle: Number.isFinite(angleNum) ? Math.max(-60, Math.min(60, angleNum)) : 0,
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
