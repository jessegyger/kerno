/**
 * Solid Sweep command (`solid.sweep`).
 * Sweeps a closed sketch profile or planar face along a selected sketch path or 3D solid edge.
 * Supports distance ratio (0.01..1), twist angle (degrees), and New Body / Join / Cut / Intersect.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode, Ref } from '../core/document/types';
import { TopoRefSchema, type TopoRef } from '../core/naming/topoRef';
import { PipePathSpecSchema, type PipePathSpec } from './pipe';
import type { PrimitiveOperation } from './sphere';

const UvSchema = z.tuple([z.number(), z.number()]);

export const SweepProfileSpecSchema = z.object({
  kind: z.enum(['sketch', 'face']),
  sketchId: z.string().optional(),
  loopKey: z.string().optional(),
  bodyId: z.string().optional(),
  faceName: z.string().optional(),
  faceRef: TopoRefSchema.optional(),
  uv: z.array(UvSchema),
  holes: z.array(z.array(UvSchema)).optional(),
  label: z.string().optional(),
});

export type SweepProfileSpec = z.infer<typeof SweepProfileSpecSchema>;

const SweepSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  profile: SweepProfileSpecSchema,
  path: PipePathSpecSchema,
  distance: z.union([z.number(), z.string()]).optional(),
  twist: z.union([z.number(), z.string()]).optional(),
  taperAngle: z.union([z.number(), z.string()]).optional(),
  operation: z.enum(['new_body', 'join', 'cut', 'intersect']).optional(),
  body: z.string().optional(),
});

export type SweepParamsInput = z.infer<typeof SweepSchema>;
export type { PipePathSpec, PrimitiveOperation };

globalCommandRegistry.register({
  type: 'solid.sweep',
  version: 1,
  description:
    'Sweeps a closed sketch profile or planar face along a selected sketch curve or 3D solid edge, with optional distance ratio (0..1), twist angle, and boolean operation.',
  schema: SweepSchema,
  execute: (doc, params) => {
    const refs: Record<string, Ref | Ref[]> = {};
    if (params.profile.faceRef) {
      refs.profile = params.profile.faceRef as TopoRef;
    } else if (params.profile.sketchId) {
      refs.profile = { kind: 'feature', id: params.profile.sketchId };
    }
    if (params.path.edgeRef) {
      refs.path = params.path.edgeRef as TopoRef;
    } else if (params.path.sketchId) {
      refs.path = { kind: 'feature', id: params.path.sketchId };
    }

    const rawDist =
      params.distance === undefined
        ? 1
        : typeof params.distance === 'number'
          ? params.distance
          : Number.parseFloat(String(params.distance));
    const distance = Number.isFinite(rawDist) ? Math.max(0.01, Math.min(1, rawDist)) : 1;

    const rawTwist =
      params.twist === undefined
        ? 0
        : typeof params.twist === 'number'
          ? params.twist
          : Number.parseFloat(String(params.twist));
    const twist = Number.isFinite(rawTwist) ? rawTwist : 0;

    const rawTaper =
      params.taperAngle === undefined
        ? 0
        : typeof params.taperAngle === 'number'
          ? params.taperAngle
          : Number.parseFloat(String(params.taperAngle));
    const taperAngle = Number.isFinite(rawTaper) ? Math.max(-60, Math.min(60, rawTaper)) : 0;

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.sweep',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.sweep', 'Sweep '),
      suppressed: false,
      params: {
        profile: params.profile,
        path: params.path,
        distance,
        twist,
        taperAngle,
        operation: params.operation ?? 'new_body',
        ...(params.body ? { body: params.body } : {}),
      },
      refs,
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
