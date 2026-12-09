/**
 * Solid Rectangular Pattern command (`solid.patternRect`).
 * Patterns solid bodies or face features along one or two 3D directions.
 */
import { z } from 'zod';
import { cloneBodyAppearances } from '../core/appearance/assignments';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode, GeomSignature, Ref } from '../core/document/types';
import { parameterContext } from '../core/expressions/parameters';
import { signatureFromOrigin, topoFaceRef } from '../core/naming/topoRef';
import type {
  PatternObjectType,
  PatternOperation,
  RectPatternDirection,
  RectPatternSpacing,
} from '../kernel/pattern';
import {
  dedupeIds,
  evalPatternCount,
  ExprValueSchema,
  PatternAxisSchema,
  PatternFaceTargetSchema,
  patternAxisRefRecord,
  stripAxisSignature,
  withPatternOutputBodies,
  type PatternAxisRef,
  type PatternFaceTarget,
} from './patternShared';

export type {
  PatternAxisRef,
  PatternFaceTarget,
  PatternObjectType,
  PatternOperation,
  RectPatternDirection,
  RectPatternSpacing,
};

const PatternRectSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    type: z.enum(['bodies', 'faces']).default('bodies'),
    bodies: z.array(z.string().min(1)).default([]),
    faces: z.array(PatternFaceTargetSchema).default([]),
    axis1: PatternAxisSchema.default({ kind: 'datum', axis: 'x' }),
    count1: ExprValueSchema.default(3),
    distance1: ExprValueSchema.default('30 mm'),
    spacingType1: z.enum(['extent', 'spacing']).default('extent'),
    directionType1: z.enum(['oneSide', 'symmetric']).default('oneSide'),
    axis2: PatternAxisSchema.optional(),
    count2: ExprValueSchema.default(1),
    distance2: ExprValueSchema.default('30 mm'),
    spacingType2: z.enum(['extent', 'spacing']).default('extent'),
    directionType2: z.enum(['oneSide', 'symmetric']).default('oneSide'),
    operation: z.enum(['join', 'newBody']).default('newBody'),
    outputBodies: z.array(z.string().min(1)).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.type === 'bodies' && val.bodies.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Rectangular pattern needs at least one body.',
      });
    }
    if (val.type === 'faces' && val.faces.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Rectangular pattern faces needs at least one face.',
      });
    }
  });

export function patternRectFeatureRefs(
  type: PatternObjectType,
  bodies: string[],
  faces: PatternFaceTarget[],
  axis1: PatternAxisRef,
  axis2?: PatternAxisRef,
): Record<string, Ref | Ref[]> {
  const refs: Record<string, Ref | Ref[]> = {
    axis1: patternAxisRefRecord(axis1),
  };
  if (axis2) {
    refs.axis2 = patternAxisRefRecord(axis2);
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
  type: 'solid.patternRect',
  version: 1,
  description: 'Patterns solid bodies or face features in a 3D rectangular grid along one or two directions.',
  schema: PatternRectSchema,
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
      throw new Error('Rectangular pattern needs at least one body.');
    }
    if (patternType === 'faces' && faces.length === 0) {
      throw new Error('Rectangular pattern faces needs at least one face.');
    }

    const axis1 = params.axis1 as PatternAxisRef;
    const axis2 = params.axis2 as PatternAxisRef | undefined;

    const ctx = parameterContext(doc);
    const c1 = evalPatternCount(params.count1, ctx, 3);
    const c2 = evalPatternCount(params.count2, ctx, 1);
    const copiesPerSource = Math.max(0, c1 * c2 - 1);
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

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.patternRect',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.patternRect', 'Rect Pattern '),
      suppressed: false,
      params: {
        type: patternType,
        bodies,
        faces: storedFaces,
        axis1: stripAxisSignature(axis1),
        count1: params.count1,
        distance1: params.distance1,
        spacingType1: params.spacingType1,
        directionType1: params.directionType1,
        ...(axis2 ? { axis2: stripAxisSignature(axis2) } : {}),
        count2: params.count2,
        distance2: params.distance2,
        spacingType2: params.spacingType2,
        directionType2: params.directionType2,
        operation,
      },
      refs: patternRectFeatureRefs(patternType, bodies, faces, axis1, axis2),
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
