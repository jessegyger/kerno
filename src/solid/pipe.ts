/**
 * Solid Pipe primitive command (`solid.pipe`).
 * Sweeps a Circular, Square, or Triangular (solid or hollow) cross-section along
 * a selected sketch path or 3D solid edge. Supports New Body, Join, Cut, and Intersect.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode, Ref } from '../core/document/types';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';
import { TopoRefSchema, type TopoRef } from '../core/naming/topoRef';
import type { PrimitiveOperation, Vec3 } from './sphere';

export type PipeSection = 'circular' | 'square' | 'triangular';

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

export const PipePathSegmentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('line'), a: Vec3Schema, b: Vec3Schema }),
  z.object({ kind: z.literal('arc'), a: Vec3Schema, mid: Vec3Schema, b: Vec3Schema }),
  z.object({ kind: z.literal('circle'), center: Vec3Schema, normal: Vec3Schema, radius: z.number() }),
  z.object({ kind: z.literal('spline'), points: z.array(Vec3Schema), closed: z.boolean().optional() }),
  z.object({ kind: z.literal('polyline'), points: z.array(Vec3Schema), closed: z.boolean().optional() }),
]);

export type PipePathSegment = z.infer<typeof PipePathSegmentSchema>;

export const PipePathSpecSchema = z.object({
  kind: z.enum(['sketch', 'edge', 'custom']),
  sketchId: z.string().optional(),
  itemIds: z.array(z.string()).optional(),
  bodyId: z.string().optional(),
  edgeName: z.string().optional(),
  edgeNames: z.array(z.string()).optional(),
  edgeRef: TopoRefSchema.optional(),
  segments: z.array(PipePathSegmentSchema),
  points: z.array(Vec3Schema),
  closed: z.boolean().optional(),
});

export type PipePathSpec = z.infer<typeof PipePathSpecSchema>;

const PipeSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  path: PipePathSpecSchema,
  sectionSize: ExprInputSchema,
  distance: z.union([z.number(), z.string()]).optional(),
  flip: z.boolean().optional(),
  length: ExprInputSchema.optional(),
  section: z.enum(['circular', 'square', 'triangular']).optional(),
  hollow: z.boolean().optional(),
  wallThickness: ExprInputSchema.optional(),
  operation: z.enum(['new_body', 'join', 'cut', 'intersect']).optional(),
  body: z.string().optional(),
  targets: z.array(z.string()).optional(),
});

export type PipeParamsInput = z.infer<typeof PipeSchema>;
export type { PrimitiveOperation, Vec3 };

globalCommandRegistry.register({
  type: 'solid.pipe',
  version: 1,
  description:
    'Sweeps a circular, square, or triangular (solid or hollow) section along a selected sketch path or 3D solid edge. Supports New Body, Join, Cut, and Intersect.',
  schema: PipeSchema,
  execute: (doc, params) => {
    const refs: Record<string, Ref | Ref[]> = {};
    if (params.path.edgeRef) {
      refs.edge = params.path.edgeRef as TopoRef;
    } else if (params.path.sketchId) {
      refs.sketch = { kind: 'feature', id: params.path.sketchId };
    }

    const rawDist =
      params.distance === undefined
        ? 1
        : typeof params.distance === 'number'
          ? params.distance
          : Number.parseFloat(String(params.distance));
    const distance = Number.isFinite(rawDist) ? Math.max(0.01, Math.min(1, rawDist)) : 1;

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.pipe',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.pipe', 'Pipe '),
      suppressed: false,
      params: {
        path: params.path,
        sectionSize: toExpression(params.sectionSize, 'length'),
        distance,
        flip: Boolean(params.flip),
        ...(params.length !== undefined ? { length: toExpression(params.length, 'length') } : {}),
        section: params.section ?? 'circular',
        hollow: Boolean(params.hollow),
        ...(params.wallThickness !== undefined
          ? { wallThickness: toExpression(params.wallThickness, 'length') }
          : { wallThickness: toExpression('2 mm', 'length') }),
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
