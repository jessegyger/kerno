/**
 * Solid Thread command (`solid.thread`).
 * Applies an internal or external thread to a cylindrical face, or a
 * phase-locked interlocking mating pair (external shaft + internal hole)
 * with 3D-print radial clearance and lead-in/lead-out chamfers.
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
  /** Optional custom radial clearance override (mm). */
  clearance: ExprInputSchema.optional(),
  /** How mating clearance is distributed: split 50/50, keep shaft exact, or keep hole exact. */
  clearanceBias: z.enum(['split', 'shaft', 'hole']).optional(),
  /** Optional custom radial tooth depth override (mm). */
  depth: ExprInputSchema.optional(),
  profile: z.enum(THREAD_PROFILES).optional(),
  /** When false, regen leaves BREP unchanged; export/print force realization. */
  modeled: z.boolean().optional(),
  fullLength: z.boolean().optional(),
  length: ExprInputSchema.optional(),
  offset: ExprInputSchema.optional(),
  /** Measure offset/length from the opposite end of the cylinder (`tMax` down). */
  flipEnd: z.boolean().optional(),
  /** 45° lead-in chamfer at the start of the thread (strictly inside thread span). */
  leadIn: z.boolean().optional(),
  /** 45° lead-out chamfer at the end of the thread (strictly inside thread span). */
  leadOut: z.boolean().optional(),
  /** Extend radial clearance along the unthreaded shank when partial length is used. */
  shankClearance: z.boolean().optional(),
  body: z.string(),
  face: TopoFaceSchema,
  /** Optional second coaxial mating body & cylindrical face threaded in lockstep. */
  mateBody: z.string().optional(),
  mateFace: TopoFaceSchema.optional(),
  /** Optional multi-face selection (multiple bolts, holes, or mated pairs in one feature). */
  faces: z.array(TopoFaceSchema).optional(),
  /** Optional solid body IDs to automatically cut & internally thread matching holes into from external shafts. */
  cutIntoBodies: z.array(z.string()).optional(),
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
    'Applies an internal or external thread on a cylindrical face (or a phase-locked mating shaft + hole pair). Supports 3D-print radial clearance presets (exact/snug/standard/loose or custom), printable 45°/50°/60° flanks, lead-in/lead-out chamfers, and custom pitch.',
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
      modeled: params.modeled ?? true,
      fullLength: params.fullLength !== false,
      flipEnd: params.flipEnd === true,
      leadIn: params.leadIn === true,
      leadOut: params.leadOut === true,
      shankClearance: params.shankClearance === true,
      body: params.body,
    };
    if (params.pitch != null) featParams.pitch = params.pitch;
    if (params.clearance !== undefined) {
      featParams.clearance = toExpression(params.clearance, 'length');
    }
    if (params.clearanceBias && params.clearanceBias !== 'split') {
      featParams.clearanceBias = params.clearanceBias;
    }
    if (params.depth !== undefined) {
      featParams.depth = toExpression(params.depth, 'length');
    }
    if (params.fullLength === false && params.length !== undefined) {
      featParams.length = toExpression(params.length, 'length');
    }
    if (params.offset !== undefined) featParams.offset = toExpression(params.offset, 'length');
    if (params.mateBody) featParams.mateBody = params.mateBody;
    if (params.cutIntoBodies && params.cutIntoBodies.length > 0) {
      featParams.cutIntoBodies = [...new Set(params.cutIntoBodies.filter(Boolean))];
    }

    const refs: Record<string, Ref | Ref[]> = { face };
    if (params.mateFace) {
      refs.mateFace = storedFace(params.mateFace);
    }
    if (params.faces && params.faces.length > 0) {
      refs.faces = params.faces.map(storedFace);
    }

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.thread',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.thread', 'Thread '),
      suppressed: false,
      params: featParams,
      refs,
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});

/**
 * Clone a document with deferred threads forced to modeled B-Rep geometry.
 * Used by 3D Print & export so manufacturing formats get 100% exact B-Rep helices
 * identical to `modeled: true`. When `onlyBodies` is provided, only those bodies
 * (plus any upstream source bodies copied onto them via `solid.move (copy: true)`)
 * are threaded, skipping hidden bodies for fast 3D Print prep.
 */
export function documentWithRealizedThreads(
  doc: DocumentModel,
  onlyBodies?: readonly string[],
): DocumentModel {
  let targetSet: Set<string> | null = null;
  if (onlyBodies && onlyBodies.length > 0) {
    targetSet = new Set(onlyBodies);
    // Walk backwards through `solid.move (copy: true)` so if a copied body is wanted,
    // its source body is also realized before the copy runs.
    for (let i = doc.features.length - 1; i >= 0; i -= 1) {
      const f = doc.features[i];
      if (!f || f.suppressed || f.type !== 'solid.move' || f.params.copy !== true || f.params.target === 'faces') {
        continue;
      }
      const rawBodies = Array.isArray(f.params.bodies)
        ? f.params.bodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
        : [];
      const primaryBody = typeof f.params.body === 'string' && f.params.body ? f.params.body : '';
      const srcIds = rawBodies.length > 0 ? rawBodies : primaryBody ? [primaryBody] : [];
      const rawCopyBodies = Array.isArray(f.params.copyBodies)
        ? f.params.copyBodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
        : [];
      const fallbackOut = f.outputs?.bodies ?? [];
      const singleCopy =
        typeof f.params.copyBody === 'string' && f.params.copyBody
          ? f.params.copyBody
          : fallbackOut[0] || `body_${f.id}`;
      srcIds.forEach((srcId, idx) => {
        const outId = rawCopyBodies[idx] ?? fallbackOut[idx] ?? (idx === 0 ? singleCopy : `body_${f.id}_${idx}`);
        if (outId && targetSet!.has(outId)) {
          targetSet!.add(srcId);
        }
      });
    }
  }

  let changed = false;
  const isDuplicatingFeature = (f: FeatureNode) =>
    !f.suppressed &&
    ((f.type === 'solid.move' && f.params.copy === true && f.params.target !== 'faces') ||
      f.type === 'solid.mirror' ||
      f.type.startsWith('solid.pattern'));

  const realized: FeatureNode[] = [];
  const pendingDeferred: FeatureNode[] = [];
  for (const feature of doc.features) {
    if (feature.type === 'solid.thread' && !feature.suppressed && feature.params.modeled !== true) {
      changed = true;
      pendingDeferred.push({
        ...feature,
        params: {
          ...feature.params,
          modeled: true,
          ...(targetSet ? { _onlyBodies: Array.from(targetSet) } : {}),
        },
      });
      continue;
    }
    // Flush deferred threads right BEFORE any body-duplicating feature (Move/Copy, Pattern, Mirror)
    // so copies inherit the real modeled threads, while letting downstream smooth-face edits
    // (like Q Push/Pull, Fillet, Chamfer) finish cleanly on the unthreaded cylinder first!
    if (pendingDeferred.length > 0 && isDuplicatingFeature(feature)) {
      realized.push(...pendingDeferred);
      pendingDeferred.length = 0;
    }
    realized.push(feature);
  }
  if (pendingDeferred.length > 0) {
    realized.push(...pendingDeferred);
  }
  if (!changed) return doc;
  return { ...doc, features: realized };
}
