/**
 * Solid Shell command (`solid.shell`).
 * Hollows one solid to a wall thickness. Openings are the faces left open.
 * No openings hollows the solid closed.
 */
import { z } from 'zod';
import { FeatureNode, GeomSignature, Ref } from '../core/document/types';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import { globalCommandRegistry } from '../core/commands/registry';
import { ExprInputSchema, toExpression } from '../core/expressions/parameters';
import { signatureFromOrigin } from '../core/naming/topoRef';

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

const ShellSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  thickness: ExprInputSchema,
  body: z.string(),
  openings: z.array(TopoFaceSchema).optional(),
});

export type ShellFaceRef = Extract<Ref, { kind: 'topo' }>;

function faceRef(face: z.infer<typeof TopoFaceSchema>): ShellFaceRef {
  return {
    kind: 'topo',
    body: face.body,
    name: face.name,
    signature: (face.signature as GeomSignature | undefined) ?? signatureFromOrigin([0, 0, 0]),
    policy: face.policy ?? 'best',
  };
}

globalCommandRegistry.register({
  type: 'solid.shell',
  version: 1,
  description:
    'Hollows a solid to a wall thickness. thickness is the wall, in millimetres ("2", "2 mm", or {expr, unit}). body is the solid. openings are the faces left open; omit them to hollow the solid closed. Walls grow inward.',
  schema: ShellSchema,
  execute: (doc, params) => {
    const openings = (params.openings ?? []).map(faceRef);
    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.shell',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.shell', 'Shell '),
      suppressed: false,
      params: {
        thickness: toExpression(params.thickness, 'length'),
        body: params.body,
      },
      refs: { openings },
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
