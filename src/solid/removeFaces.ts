/**
 * Solid Remove Faces command (`solid.removeFaces`). Defeatures selected faces (e.g. holes) from a solid body.
 */
import { z } from 'zod';
import { FeatureNode } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';

const RemoveFaceTargetSchema = z.object({
  body: z.string().min(1),
  faceName: z.string().default(''),
  at: z.tuple([z.number(), z.number(), z.number()]),
});

const RemoveFacesSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  body: z.string().min(1),
  faces: z.array(RemoveFaceTargetSchema).min(1, 'Remove faces needs at least one face.'),
});

globalCommandRegistry.register({
  type: 'solid.removeFaces',
  version: 1,
  description: 'Removes selected faces (such as holes) from a solid body and heals the gap.',
  schema: RemoveFacesSchema,
  execute: (doc, params) => {
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.removeFaces',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.removeFaces', 'Delete Hole '),
      suppressed: false,
      params: {
        body: params.body,
        faces: (params.faces ?? []).map((f) => ({
          body: f.body,
          faceName: f.faceName ?? '',
          at: [f.at[0], f.at[1], f.at[2]],
        })),
      },
      refs: {},
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});

const HealFacesSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  body: z.string().min(1),
  faces: z.array(RemoveFaceTargetSchema).default([]),
});

globalCommandRegistry.register({
  type: 'solid.healFaces',
  version: 1,
  description: 'Heals unwanted seams by merging coplanar planar and coaxial cylindrical faces on a solid body.',
  schema: HealFacesSchema,
  execute: (doc, params) => {
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.healFaces',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.healFaces', 'Heal Faces '),
      suppressed: false,
      params: {
        body: params.body,
        faces: (params.faces ?? []).map((f) => ({
          body: f.body,
          faceName: f.faceName ?? '',
          at: [f.at[0], f.at[1], f.at[2]],
        })),
      },
      refs: {},
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
