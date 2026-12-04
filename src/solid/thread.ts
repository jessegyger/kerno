/**
 * Solid Thread command (`solid.thread`).
 * Applies an internal or external thread to a cylindrical face.
 * `modeled: false` keeps a lightweight deferred feature; export/print realize helices.
 */
import { z } from 'zod';
import { FeatureNode, GeomSignature, Ref, type DocumentModel } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';
import { signatureFromOrigin } from '../core/naming/topoRef';
import {
  THREAD_FITS,
  THREAD_HANDS,
  THREAD_PROFILES,
  THREAD_SERIES,
  THREAD_SIDES,
  defaultThreadFit,
  defaultThreadProfile,
  defaultThreadSize,
  threadSizeSpec,
} from './threadPresets';

const GeomSignatureSchema = z.object({
  entity: z.enum(['face', 'edge', 'vertex']),
  geomType: z.string(),
  frame: z.array(z.number()),
  centroid: z.tuple([z.number(), z.number(), z.number()]),
  size: z.number(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]),
  neighborNames: z.array(z.string()),
});

const TopoFaceSchema = z.object({
  kind: z.literal('topo'),
  body: z.string(),
  name: z.string(),
  signature: GeomSignatureSchema.optional(),
  policy: z.enum(['all', 'best', 'ask']).optional(),
});

const ThreadSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  series: z.enum(THREAD_SERIES),
  size: z.string().min(1),
  pitch: z.number().positive().optional(),
  side: z.enum(THREAD_SIDES),
  hand: z.enum(THREAD_HANDS).optional(),
  fit: z.enum(THREAD_FITS).optional(),
  profile: z.enum(THREAD_PROFILES).optional(),
  /** When false, regen leaves BREP unchanged; export/print force realization. */
  modeled: z.boolean().optional(),
  fullLength: z.boolean().optional(),
  length: ExprInputSchema.optional(),
  offset: ExprInputSchema.optional(),
  body: z.string(),
  face: TopoFaceSchema,
});

export type ThreadFaceRef = Extract<Ref, { kind: 'topo' }>;
export type ThreadParamsInput = z.infer<typeof ThreadSchema>;

function storedFace(face: z.infer<typeof TopoFaceSchema>): ThreadFaceRef {
  return {
    kind: 'topo',
    body: face.body,
    name: face.name,
    signature:
      (face.signature as GeomSignature | undefined) ??
      signatureFromOrigin(face.signature?.centroid ?? [0, 0, 0]),
    policy: face.policy ?? 'best',
  };
}

globalCommandRegistry.register({
  type: 'solid.thread',
  version: 1,
  description:
    'Applies an internal or external thread on a cylindrical face. series is metric, unc, unf, or print (3D-print optimized). size is a curated catalog id (M3, 1/4-20, P8, …). modeled false stores a deferred thread realized on STEP/STL/3MF export; modeled true cuts helical geometry during regen.',
  schema: ThreadSchema,
  execute: (doc, params) => {
    const series = params.series;
    const size = params.size || defaultThreadSize(series);
    const catalog = threadSizeSpec(series, size);
    if (!catalog && params.pitch == null) {
      throw new Error(`Unknown thread size '${size}' for series '${series}'.`);
    }
    const face = storedFace(params.face);
    const featParams: Record<string, unknown> = {
      series,
      size,
      side: params.side,
      hand: params.hand ?? 'right',
      fit: params.fit ?? defaultThreadFit(series),
      profile: params.profile ?? defaultThreadProfile(series),
      modeled: params.modeled ?? false,
      fullLength: params.fullLength !== false,
      body: params.body,
    };
    if (params.pitch != null) featParams.pitch = params.pitch;
    if (params.fullLength === false && params.length !== undefined) {
      featParams.length = toExpression(params.length, 'length');
    }
    if (params.offset !== undefined) featParams.offset = toExpression(params.offset, 'length');

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.thread',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.thread', 'Thread '),
      suppressed: false,
      params: featParams,
      refs: { face },
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});

/**
 * Clone a document with deferred threads forced to modeled geometry.
 * Used by export/print so manufacturing formats get real helices without
 * changing the user's interactive `modeled` choice.
 */
export function documentWithRealizedThreads(doc: DocumentModel): DocumentModel {
  let changed = false;
  const features = doc.features.map((feature) => {
    if (feature.type !== 'solid.thread') return feature;
    if (feature.params.modeled === true) return feature;
    changed = true;
    return {
      ...feature,
      params: { ...feature.params, modeled: true },
    };
  });
  if (!changed) return doc;
  return { ...doc, features };
}
