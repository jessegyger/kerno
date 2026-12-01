/**
 * A topo ref is the kernel's name plus the geometric signature.
 * An unnamed face keeps an empty name. A copied face keeps the kernel name.
 */
import { z } from 'zod';
import { GeomSignature, Ref, SplitPolicy } from '../document/types';

export const GeomSignatureSchema = z.object({
  entity: z.enum(['face', 'edge', 'vertex']),
  geomType: z.string(),
  frame: z.array(z.number()),
  centroid: z.tuple([z.number(), z.number(), z.number()]),
  size: z.number(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]),
  neighborNames: z.array(z.string()),
});

const TopoRefInput = z
  .object({
    kind: z.literal('topo'),
    body: z.string(),
    name: z.string(),
    /** Omit this when `name` is a stable face or edge name. */
    signature: GeomSignatureSchema.optional(),
    policy: z.enum(['all', 'best', 'ask']).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.name && !value.signature) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'An unnamed face needs a signature. A stable name does not.',
      });
    }
  });

export const TopoRefSchema = TopoRefInput.transform((value) =>
  completeTopoRef({ ...value, signature: value.signature as GeomSignature | undefined }),
);

export type TopoRef = Extract<Ref, { kind: 'topo' }>;

function entityForName(name: string): GeomSignature['entity'] {
  if (name.startsWith('E{')) return 'edge';
  if (name.startsWith('V{')) return 'vertex';
  return 'face';
}

/** A stable name is enough. The blank signature does not pull the match off that name. */
export function completeTopoRef(input: {
  kind: 'topo';
  body: string;
  name: string;
  signature?: GeomSignature;
  policy?: SplitPolicy;
}): TopoRef {
  const entity = input.signature?.entity ?? entityForName(input.name);
  return {
    kind: 'topo',
    body: input.body,
    name: input.name,
    policy: input.policy ?? 'best',
    signature: input.signature ?? {
      entity,
      geomType: entity === 'edge' ? 'line' : entity === 'vertex' ? 'point' : 'plane',
      frame: [0, 0, 0],
      centroid: [0, 0, 0],
      size: 0,
      bbox: [0, 0, 0, 0, 0, 0],
      neighborNames: [],
    },
  };
}

export function topoFaceRef(
  body: string,
  name: string,
  signature: GeomSignature,
  policy: SplitPolicy = 'best',
): TopoRef {
  return { kind: 'topo', body, name, signature, policy };
}

/** A stand-in signature when a click has a place and the mesh has not reported one. */
export function signatureFromOrigin(origin: [number, number, number]): GeomSignature {
  return {
    entity: 'face',
    geomType: 'plane',
    frame: [origin[0], origin[1], origin[2]],
    centroid: [origin[0], origin[1], origin[2]],
    size: 0,
    bbox: [origin[0], origin[1], origin[2], origin[0], origin[1], origin[2]],
    neighborNames: [],
  };
}
