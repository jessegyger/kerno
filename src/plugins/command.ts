/**
 * Generic document command for declarative plugin features (`plugin.feature`).
 *
 * Every plugin feature is a first-class timeline node with full Undo/Redo,
 * `.krno` serialization, expression evaluation, and optional topological face refs.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode, Ref } from '../core/document/types';
import { TopoRefSchema, type TopoRef } from '../core/naming/topoRef';

const PluginFeatureSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  pluginId: z.string().min(1),
  pluginVersion: z.string().optional(),
  pluginName: z.string().optional(),
  values: z.record(z.string(), z.unknown()),
  faceRefs: z.record(z.string(), TopoRefSchema).optional(),
  facesRefs: z.record(z.string(), z.array(TopoRefSchema)).optional(),
  edgesRefs: z.record(z.string(), z.array(TopoRefSchema)).optional(),
  body: z.string().optional(),
  renderMode: z.enum(['brep', 'mesh']).optional(),
});

export type PluginFeatureCommandParams = z.infer<typeof PluginFeatureSchema>;

globalCommandRegistry.register({
  type: 'plugin.feature',
  version: 1,
  description:
    'Creates or updates a parametric feature produced by a declarative Kerno plugin.',
  schema: PluginFeatureSchema,
  execute: (doc, params) => {
    const refs: Record<string, Ref | Ref[]> = {};
    if (params.faceRefs) {
      for (const [key, ref] of Object.entries(params.faceRefs)) {
        refs[`face:${key}`] = ref as TopoRef;
      }
    }
    if (params.facesRefs) {
      for (const [key, list] of Object.entries(params.facesRefs)) {
        refs[`faces:${key}`] = list as TopoRef[];
      }
    }
    if (params.edgesRefs) {
      for (const [key, list] of Object.entries(params.edgesRefs)) {
        refs[`edges:${key}`] = list as TopoRef[];
      }
    }
    const baseLabel = params.pluginName ? `${params.pluginName} ` : 'Plugin ';
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'plugin.feature',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'plugin.feature', baseLabel),
      suppressed: false,
      params: {
        pluginId: params.pluginId,
        pluginVersion: params.pluginVersion ?? '1.0.0',
        pluginName: params.pluginName ?? params.pluginId,
        values: params.values,
        ...(params.body ? { body: params.body } : {}),
        ...(params.renderMode === 'mesh' ? { renderMode: 'mesh' } : {}),
      },
      refs,
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
