/**
 * Solid Align command (`solid.align`). Aligns a solid body onto a target face,
 * cylinder axis, edge, or vertex, storing both the exact rigid transform and
 * the From/To alignment metadata so editing reopens the Align dialog.
 */
import { z } from 'zod';
import { FeatureNode } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';

const AlignSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  body: z.string().min(1),
  bodies: z.array(z.string().min(1)).optional(),
  tx: ExprInputSchema.default('0 mm'),
  ty: ExprInputSchema.default('0 mm'),
  tz: ExprInputSchema.default('0 mm'),
  rx: ExprInputSchema.default('0 deg'),
  ry: ExprInputSchema.default('0 deg'),
  rz: ExprInputSchema.default('0 deg'),
  pivot: z.tuple([z.number(), z.number(), z.number()]).optional(),
  from: z.any().optional(),
  to: z.any().optional(),
  flip: z.boolean().optional(),
  angleDeg: z.number().optional(),
});

globalCommandRegistry.register({
  type: 'solid.align',
  version: 1,
  description: 'Aligns a solid body onto a target face, cylinder, edge, or vertex.',
  schema: AlignSchema,
  execute: (doc, params) => {
    const bodyIds = params.bodies && params.bodies.length > 0 ? params.bodies : [params.body];
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.align',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.align', 'Align'),
      suppressed: false,
      params: {
        body: params.body,
        bodies: bodyIds,
        tx: toExpression(params.tx ?? '0 mm'),
        ty: toExpression(params.ty ?? '0 mm'),
        tz: toExpression(params.tz ?? '0 mm'),
        rx: toExpression(params.rx ?? '0 deg'),
        ry: toExpression(params.ry ?? '0 deg'),
        rz: toExpression(params.rz ?? '0 deg'),
        ...(params.pivot ? { pivot: params.pivot } : {}),
        ...(params.from ? { from: params.from } : {}),
        ...(params.to ? { to: params.to } : {}),
        ...(params.flip !== undefined ? { flip: params.flip } : {}),
        ...(params.angleDeg !== undefined ? { angleDeg: params.angleDeg } : {}),
      },
      refs: {},
      status: 'ok',
      outputs: { bodies: bodyIds },
    };
    return insertFeature(doc, feat);
  },
});
