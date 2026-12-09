/**
 * Solid Circular Pattern command (`solid.patternCirc`).
 * Patterns solid bodies or face features around a 3D axis.
 */
import { z } from 'zod';
import { cloneBodyAppearances } from '../core/appearance/assignments';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode, GeomSignature, Ref } from '../core/document/types';
import { parameterContext } from '../core/expressions/parameters';
import { signatureFromOrigin, topoFaceRef } from '../core/naming/topoRef';
import type {
  CircPatternType,
  PatternObjectType,
  PatternOperation,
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
  CircPatternType,
  PatternAxisRef,
  PatternFaceTarget,
  PatternObjectType,
  PatternOperation,
};

const PatternCircSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    type: z.enum(['bodies', 'faces']).default('bodies'),
    bodies: z.array(z.string().min(1)).default([]),
    faces: z.array(PatternFaceTargetSchema).default([]),
    axis: PatternAxisSchema,
    count: ExprValueSchema.default(4),
    patternType: z.enum(['full', 'partial', 'symmetric']).default('full'),
    angle: ExprValueSchema.default('360 deg'),
    flip: z.boolean().default(false),
    operation: z.enum(['join', 'newBody']).default('newBody'),
    outputBodies: z.array(z.string().min(1)).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.type === 'bodies' && val.bodies.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Circular pattern needs at least one body.',
      });
    }
    if (val.type === 'faces' && val.faces.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Circular pattern faces needs at least one face.',
      });
    }
  });

export function patternCircFeatureRefs(
  type: PatternObjectType,
  bodies: string[],
  faces: PatternFaceTarget[],
  axis: PatternAxisRef,
): Record<string, Ref | Ref[]> {
  const refs: Record<string, Ref | Ref[]> = {
    axis: patternAxisRefRecord(axis),
  };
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
  type: 'solid.patternCirc',
  version: 1,
  description: 'Patterns solid bodies or face features radially around a 3D axis.',
  schema: PatternCircSchema,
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
      throw new Error('Circular pattern needs at least one body.');
    }
    if (patternType === 'faces' && faces.length === 0) {
      throw new Error('Circular pattern faces needs at least one face.');
    }

    const axis = params.axis as PatternAxisRef;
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

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.patternCirc',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.patternCirc', 'Circ Pattern '),
      suppressed: false,
      params: {
        type: patternType,
        bodies,
        faces: storedFaces,
        axis: stripAxisSignature(axis),
        count: params.count,
        patternType: params.patternType,
        angle: params.angle,
        flip: params.flip,
        operation,
      },
      refs: patternCircFeatureRefs(patternType, bodies, faces, axis),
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
