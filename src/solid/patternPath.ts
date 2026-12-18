/**
 * Solid Pattern Along Path command (`solid.patternPath`).
 * Patterns solid bodies or face features along a 3D path (sketch curve/chain/spline or solid edge/chain).
 */
import { z } from 'zod';
import { cloneBodyAppearances } from '../core/appearance/assignments';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode, GeomSignature, Ref } from '../core/document/types';
import { parameterContext } from '../core/expressions/parameters';
import { GeomSignatureSchema, signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import type {
  PathPatternDirection,
  PathPatternOrientation,
  PathPatternSpacing,
  PatternObjectType,
  PatternOperation,
  Vec3,
} from '../kernel/pattern';
import {
  dedupeIds,
  evalPatternCount,
  ExprValueSchema,
  PatternFaceTargetSchema,
  Vec3Schema,
  withPatternOutputBodies,
  type PatternFaceTarget,
} from './patternShared';

export type {
  PathPatternDirection,
  PathPatternOrientation,
  PathPatternSpacing,
  PatternFaceTarget,
  PatternObjectType,
  PatternOperation,
};

const TopoEdgeRefSchema = z.object({
  kind: z.literal('topo'),
  body: z.string().min(1),
  name: z.string(),
  signature: GeomSignatureSchema,
  policy: z.enum(['all', 'best', 'ask']),
});

export const PatternPathRefSchema = z.object({
  kind: z.enum(['sketch', 'edge', 'custom']),
  sketchId: z.string().optional(),
  itemIds: z.array(z.string()).optional(),
  bodyId: z.string().optional(),
  edgeName: z.string().optional(),
  edgeNames: z.array(z.string()).optional(),
  edgeRef: TopoEdgeRefSchema.optional(),
  points: z.array(Vec3Schema).min(2),
  closed: z.boolean().optional(),
});

export interface PatternPathRef {
  kind: 'sketch' | 'edge' | 'custom';
  sketchId?: string;
  itemIds?: string[];
  bodyId?: string;
  edgeName?: string;
  edgeNames?: string[];
  edgeRef?: TopoRef;
  points: Vec3[];
  closed?: boolean;
}

const PatternPathSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    type: z.enum(['bodies', 'faces']).default('bodies'),
    bodies: z.array(z.string().min(1)).default([]),
    faces: z.array(PatternFaceTargetSchema).default([]),
    path: PatternPathRefSchema,
    count: ExprValueSchema.default(4),
    distance: ExprValueSchema.default('40 mm'),
    spacingType: z.enum(['extent', 'spacing']).default('extent'),
    directionType: z.enum(['oneSide', 'symmetric']).default('oneSide'),
    orientation: z.enum(['identical', 'keepOrientation', 'pathDirection']).default('pathDirection'),
    startPoint: z.number().min(0).max(1).default(0),
    flip: z.boolean().default(false),
    operation: z.enum(['join', 'newBody']).default('newBody'),
    outputBodies: z.array(z.string().min(1)).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.type === 'bodies' && val.bodies.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Pattern along path needs at least one body.',
      });
    }
    if (val.type === 'faces' && val.faces.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Pattern along path faces needs at least one face.',
      });
    }
  });

export function patternPathFeatureRefs(
  type: PatternObjectType,
  bodies: string[],
  faces: PatternFaceTarget[],
  path: PatternPathRef,
): Record<string, Ref | Ref[]> {
  const refs: Record<string, Ref | Ref[]> = {};
  if (path.edgeRef) {
    refs.path = path.edgeRef;
  } else if (path.sketchId) {
    refs.path = { kind: 'feature', id: path.sketchId };
  } else if (path.bodyId) {
    refs.path = { kind: 'body', id: path.bodyId };
  }
  if (type === 'bodies') {
    refs.bodies = bodies.map((id) => ({ kind: 'body' as const, id }));
  } else {
    refs.faces = faces.map((f) =>
      topoFaceRef(f.body, f.faceName, f.signature ?? signatureFromOrigin(f.at)),
    );
  }
  return refs;
}

globalCommandRegistry.register({
  type: 'solid.patternPath',
  version: 1,
  description:
    'Patterns solid bodies or face features along a 3D path (sketch curve/chain/spline or solid edge/chain).',
  schema: PatternPathSchema,
  execute: (doc, params) => {
    const patternType: PatternObjectType = params.type ?? 'bodies';
    const operation: PatternOperation = params.operation ?? 'newBody';
    const bodies = patternType === 'bodies' ? dedupeIds(params.bodies ?? []) : [];
    const faces: PatternFaceTarget[] =
      patternType === 'faces'
        ? (params.faces ?? []).map((f) => ({
            body: f.body,
            faceName: f.faceName ?? '',
            at: f.at,
            ...(f.signature ? { signature: f.signature as GeomSignature } : {}),
          }))
        : [];

    if (patternType === 'bodies' && bodies.length === 0) {
      throw new Error('Pattern along path needs at least one body.');
    }
    if (patternType === 'faces' && faces.length === 0) {
      throw new Error('Pattern along path faces needs at least one face.');
    }

    const path = params.path as PatternPathRef;
    const ctx = parameterContext(doc);
    const count = evalPatternCount(params.count, ctx, 4);
    const copiesPerSource = Math.max(0, count - 1);
    const sourceCount =
      patternType === 'bodies' ? bodies.length : new Set(faces.map((f) => f.body)).size;
    const outputCount = operation === 'newBody' ? sourceCount * copiesPerSource : 0;
    const outputBodies =
      outputCount > 0
        ? Array.from({ length: outputCount }, (_, idx) => params.outputBodies?.[idx] || mintId('body_'))
        : [];

    const storedFaces = faces.map((f) => ({
      body: f.body,
      faceName: f.faceName,
      at: f.at,
    }));

    const storedPath: PatternPathRef = {
      kind: path.kind,
      ...(path.sketchId ? { sketchId: path.sketchId } : {}),
      ...(path.itemIds ? { itemIds: path.itemIds } : {}),
      ...(path.bodyId ? { bodyId: path.bodyId } : {}),
      ...(path.edgeName ? { edgeName: path.edgeName } : {}),
      ...(path.edgeNames ? { edgeNames: path.edgeNames } : {}),
      points: path.points,
      ...(path.closed ? { closed: true } : {}),
    };

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.patternPath',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.patternPath', 'Path Pattern '),
      suppressed: false,
      params: {
        type: patternType,
        bodies,
        faces: storedFaces,
        path: storedPath,
        count: params.count,
        distance: params.distance,
        spacingType: params.spacingType,
        directionType: params.directionType,
        orientation: params.orientation,
        startPoint: params.startPoint,
        flip: params.flip,
        operation,
      },
      refs: patternPathFeatureRefs(patternType, bodies, faces, path),
      status: 'ok',
      ...(outputBodies.length > 0 ? { outputs: { bodies: outputBodies } } : {}),
    };

    const perSource = Math.max(1, Math.ceil(outputBodies.length / Math.max(1, bodies.length)));
    const nextDoc =
      outputBodies.length > 0
        ? cloneBodyAppearances(
            { ...doc, bodies: withPatternOutputBodies(doc, bodies, outputBodies) },
            patternType === 'bodies'
              ? outputBodies.map((newBodyId, idx) => ({
                  sourceBodyId: bodies[Math.floor(idx / perSource)] ?? bodies[0] ?? '',
                  newBodyId,
                }))
              : [],
          )
        : doc;
    return insertFeature(nextDoc, feat);
  },
});
