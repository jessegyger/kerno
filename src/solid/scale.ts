/**
 * Solid Scale command (`solid.scale`).
 * Scales one or more solids uniformly or non-uniformly (X/Y/Z) about their
 * bounding-box center, the world origin, or a custom point.
 */
import { z } from 'zod';
import { FeatureNode } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';

export type ScaleMode = 'uniform' | 'nonUniform';
export type ScaleAnchor = 'center' | 'origin' | 'point';

const ScaleSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  bodies: z.array(z.string().min(1)).min(1, 'Select at least one body to scale.'),
  mode: z.enum(['uniform', 'nonUniform']).optional(),
  factor: ExprInputSchema.optional(),
  sx: ExprInputSchema.optional(),
  sy: ExprInputSchema.optional(),
  sz: ExprInputSchema.optional(),
  anchor: z.enum(['center', 'origin', 'point']).optional(),
  point: z.tuple([z.number(), z.number(), z.number()]).optional(),
});

globalCommandRegistry.register({
  type: 'solid.scale',
  version: 1,
  description:
    'Scales one or more solid bodies uniformly (factor) or non-uniformly (sx, sy, sz) around body center, world origin, or a custom point.',
  schema: ScaleSchema,
  execute: (doc, params) => {
    const mode: ScaleMode = params.mode === 'nonUniform' ? 'nonUniform' : 'uniform';
    const anchor: ScaleAnchor = params.anchor ?? 'center';
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.scale',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.scale', 'Scale '),
      suppressed: false,
      params: {
        bodies: [...new Set(params.bodies)],
        mode,
        factor: toExpression(params.factor ?? '1', 'scalar'),
        sx: toExpression(params.sx ?? '1', 'scalar'),
        sy: toExpression(params.sy ?? '1', 'scalar'),
        sz: toExpression(params.sz ?? '1', 'scalar'),
        anchor,
        ...(anchor === 'point' && params.point ? { point: params.point } : {}),
      },
      refs: {},
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
