/**
 * Solid Mirror command (`solid.mirror`).
 * Mirrors solid bodies or face features across a datum plane, planar face, or construction plane.
 */
import { z } from 'zod';
import { cloneBodyAppearances } from '../core/appearance/assignments';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName, uniqueBodyName } from '../core/document/edit';
import { BodyMeta, DocumentModel, FeatureNode, GeomSignature, Ref } from '../core/document/types';
import { GeomSignatureSchema, signatureFromOrigin, topoFaceRef } from '../core/naming/topoRef';
import type { MirrorDatumPlane, MirrorOperation, MirrorType } from '../kernel/mirror';

export type { MirrorDatumPlane, MirrorOperation, MirrorType };

export type MirrorPlaneRef =
  | { kind: 'datum'; datum: MirrorDatumPlane }
  | {
      kind: 'face';
      body: string;
      faceName: string;
      at: [number, number, number];
      normal?: [number, number, number];
      signature?: GeomSignature;
    }
  | {
      kind: 'construction';
      planeId: string;
      origin?: [number, number, number];
      normal?: [number, number, number];
    };

export interface MirrorFaceTarget {
  body: string;
  faceName: string;
  at: [number, number, number];
  signature?: GeomSignature;
}

function dedupeIds(ids: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

const MirrorFaceTargetSchema = z.object({
  body: z.string().min(1),
  faceName: z.string().default(''),
  at: z.tuple([z.number(), z.number(), z.number()]),
  signature: GeomSignatureSchema.optional(),
});

const MirrorPlaneSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('datum'),
    datum: z.enum(['xy', 'yz', 'xz']),
  }),
  z.object({
    kind: z.literal('face'),
    body: z.string().min(1),
    faceName: z.string().default(''),
    at: z.tuple([z.number(), z.number(), z.number()]),
    normal: z.tuple([z.number(), z.number(), z.number()]).optional(),
    signature: GeomSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('construction'),
    planeId: z.string().min(1),
    origin: z.tuple([z.number(), z.number(), z.number()]).optional(),
    normal: z.tuple([z.number(), z.number(), z.number()]).optional(),
  }),
]);

const MirrorSchema = z
  .object({
    id: z.string().optional(),
    name: z.string().optional(),
    type: z.enum(['bodies', 'faces', 'features']).default('bodies'),
    bodies: z.array(z.string().min(1)).default([]),
    faces: z.array(MirrorFaceTargetSchema).default([]),
    features: z.array(z.string().min(1)).default([]),
    body: z.string().min(1).optional(),
    plane: MirrorPlaneSchema,
    operation: z.enum(['join', 'newBody']).default('join'),
    halfMode: z.boolean().optional(),
    halfSide: z.union([z.literal(1), z.literal(-1)]).optional(),
    outputBodies: z.array(z.string().min(1)).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.type === 'bodies' && val.bodies.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Mirror needs at least one body.',
      });
    }
    if (val.type === 'faces' && val.faces.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Mirror faces needs at least one face.',
      });
    }
    if (val.type === 'features' && val.features.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Mirror features needs at least one feature.',
      });
    }
  });

const DATUM_PLANE_ID: Record<MirrorDatumPlane, string> = {
  xy: 'dat_plane_xy',
  xz: 'dat_plane_xz',
  yz: 'dat_plane_yz',
};

export function mirrorPlaneRefRecord(plane: MirrorPlaneRef): Ref {
  if (plane.kind === 'datum') {
    return { kind: 'datum', id: DATUM_PLANE_ID[plane.datum] };
  }
  if (plane.kind === 'construction') {
    return { kind: 'feature', id: plane.planeId };
  }
  return topoFaceRef(plane.body, plane.faceName, plane.signature ?? signatureFromOrigin(plane.at));
}

export function mirrorFeatureRefs(
  type: MirrorType,
  bodies: string[],
  faces: MirrorFaceTarget[],
  plane: MirrorPlaneRef,
  features: string[] = [],
  body?: string,
): Record<string, Ref | Ref[]> {
  const refs: Record<string, Ref | Ref[]> = {
    plane: mirrorPlaneRefRecord(plane),
  };
  if (type === 'bodies') {
    refs.bodies = bodies.map((id) => ({ kind: 'body' as const, id }));
  } else if (type === 'faces') {
    refs.faces = faces.map((f) =>
      topoFaceRef(f.body, f.faceName, f.signature ?? signatureFromOrigin(f.at)),
    );
  } else {
    refs.features = features.map((id) => ({ kind: 'feature' as const, id }));
    if (body) refs.body = { kind: 'body' as const, id: body };
  }
  return refs;
}

function withMirroredOutputBodies(
  doc: DocumentModel,
  sourceIds: string[],
  ids: string[],
): Record<string, BodyMeta> {
  let next = doc.bodies;
  const used = new Set<string>();
  for (const b of Object.values(next)) {
    if (b.id.includes('#') && b.name === b.id) continue;
    used.add(b.name);
  }
  for (let idx = 0; idx < ids.length; idx += 1) {
    const id = ids[idx];
    if (next[id]) continue;
    const sourceId = sourceIds[idx];
    const sourceMeta = sourceId ? next[sourceId] : undefined;
    const sourceName =
      sourceMeta && !(sourceMeta.id.includes('#') && sourceMeta.name === sourceMeta.id)
        ? sourceMeta.name
        : undefined;
    const name = sourceName?.trim()
      ? uniqueBodyName(sourceName, used)
      : nextDisplayName({ ...doc, bodies: next }, 'body', 'Body');
    used.add(name);
    next = {
      ...next,
      [id]: {
        id,
        name,
        color: '#ded8ce',
        visible: true,
        opacity: 1,
      },
    };
  }
  return next;
}

globalCommandRegistry.register({
  type: 'solid.mirror',
  version: 1,
  description: 'Mirrors solid bodies or face features across a datum plane or planar face.',
  schema: MirrorSchema,
  execute: (doc, params) => {
    const mirrorType: MirrorType = params.type ?? 'bodies';
    const operation: MirrorOperation = params.operation ?? 'join';
    const bodies = mirrorType === 'bodies' ? dedupeIds(params.bodies ?? []) : [];
    const faces: MirrorFaceTarget[] =
      mirrorType === 'faces'
        ? (params.faces ?? []).map((f) => ({
            body: f.body,
            faceName: f.faceName ?? '',
            at: f.at,
            ...(f.signature ? { signature: f.signature as GeomSignature } : {}),
          }))
        : [];
    const features = mirrorType === 'features' ? dedupeIds(params.features ?? []) : [];
    const targetBody = mirrorType === 'features' && params.body ? params.body : undefined;

    if (mirrorType === 'bodies' && bodies.length === 0) {
      throw new Error('Mirror needs at least one body.');
    }
    if (mirrorType === 'faces' && faces.length === 0) {
      throw new Error('Mirror faces needs at least one face.');
    }
    if (mirrorType === 'features' && features.length === 0) {
      throw new Error('Mirror features needs at least one feature.');
    }

    const rawPlane = params.plane;
    const plane: MirrorPlaneRef =
      rawPlane.kind === 'face'
        ? {
            kind: 'face',
            body: rawPlane.body,
            faceName: rawPlane.faceName ?? '',
            at: rawPlane.at,
            ...(rawPlane.normal ? { normal: rawPlane.normal } : {}),
            ...(rawPlane.signature ? { signature: rawPlane.signature as GeomSignature } : {}),
          }
        : rawPlane;
    const outputCount =
      operation === 'newBody'
        ? mirrorType === 'bodies'
          ? bodies.length
          : mirrorType === 'faces'
            ? new Set(faces.map((f) => f.body)).size
            : Math.max(1, features.length)
        : 0;
    const outputBodies =
      outputCount > 0
        ? Array.from({ length: outputCount }, (_, idx) => params.outputBodies?.[idx] || mintId('body_'))
        : [];

    const storedPlane: MirrorPlaneRef =
      plane.kind === 'face'
        ? {
            kind: 'face',
            body: plane.body,
            faceName: plane.faceName,
            at: plane.at,
            ...(plane.normal ? { normal: plane.normal } : {}),
          }
        : plane;

    const storedFaces = faces.map((f) => ({
      body: f.body,
      faceName: f.faceName,
      at: f.at,
    }));

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.mirror',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.mirror', 'Mirror '),
      suppressed: false,
      params: {
        type: mirrorType,
        bodies,
        faces: storedFaces,
        ...(features.length > 0 ? { features } : {}),
        ...(targetBody ? { body: targetBody } : {}),
        plane: storedPlane,
        operation,
        ...(mirrorType === 'bodies' && params.halfMode
          ? { halfMode: true, halfSide: params.halfSide === -1 ? -1 : 1 }
          : {}),
      },
      refs: mirrorFeatureRefs(mirrorType, bodies, faces, plane, features, targetBody),
      status: 'ok',
      ...(outputBodies.length > 0 ? { outputs: { bodies: outputBodies } } : {}),
    };

    const nextDoc =
      outputBodies.length > 0
        ? cloneBodyAppearances(
            { ...doc, bodies: withMirroredOutputBodies(doc, bodies, outputBodies) },
            mirrorType === 'bodies'
              ? outputBodies.map((newBodyId, idx) => ({
                  sourceBodyId: bodies[idx] ?? bodies[0] ?? '',
                  newBodyId,
                }))
              : [],
          )
        : doc;
    return insertFeature(nextDoc, feat);
  },
});
