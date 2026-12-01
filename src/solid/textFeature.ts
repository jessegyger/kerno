import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode } from '../core/document/types';
import { ExprInputSchema } from '../core/expressions/parameters';
import { completeTopoRef, TopoRefSchema } from '../core/naming/topoRef';

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
const UvSchema = z.tuple([z.number(), z.number()]);

const SurfaceTextFrameSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('plane'),
    origin: Vec3Schema,
    uDir: Vec3Schema,
    vDir: Vec3Schema,
    normal: Vec3Schema,
  }),
  z.object({
    kind: z.literal('cylinder'),
    center: Vec3Schema,
    axis: Vec3Schema,
    radius: z.number().positive(),
    origin: Vec3Schema,
    uDir: Vec3Schema,
    vDir: Vec3Schema,
    outward: z.number(),
  }),
  z.object({
    kind: z.literal('sphere'),
    center: Vec3Schema,
    radius: z.number().positive(),
    origin: Vec3Schema,
    uDir: Vec3Schema,
    vDir: Vec3Schema,
    outward: z.number(),
  }),
  z.object({
    kind: z.literal('mesh'),
    origin: Vec3Schema,
    uDir: Vec3Schema,
    vDir: Vec3Schema,
    normal: Vec3Schema,
    positions: z.array(z.number()),
    normals: z.array(z.number()),
    indices: z.array(z.number()),
  }),
]);

const SolidTextPayloadSchema = z.object({
  id: z.string().optional(),
  origin: UvSchema,
  content: z.string().min(1),
  fontId: z.string().default('inter'),
  fontFamily: z.string().default('Inter'),
  fontUrl: z.string().min(1),
  sizeMm: z.number().positive(),
  bold: z.boolean().default(false),
  italic: z.boolean().default(false),
  tracking: z.number().default(0),
  lineHeight: z.number().positive().default(1.2),
  scaleY: z.number().positive().default(1),
  angle: z.number().default(0),
  contours: z.array(z.array(UvSchema)),
  bbox: z.object({ min: UvSchema, max: UvSchema }),
});

const ViewPlaneFrameSchema = z.object({
  origin: Vec3Schema,
  uDir: Vec3Schema,
  vDir: Vec3Schema,
  normal: Vec3Schema,
});

const SolidTextSchema = z.object({
  id: z.string().optional(),
  bodyId: z.string().min(1),
  face: TopoRefSchema,
  frame: SurfaceTextFrameSchema,
  wrapMode: z.enum(['curved', 'view', 'flat']).default('flat'),
  viewFrame: ViewPlaneFrameSchema.optional(),
  text: SolidTextPayloadSchema,
  depth: ExprInputSchema,
});

globalCommandRegistry.register({
  type: 'solid.text',
  version: 1,
  description:
    'Embosses (positive depth) or engraves/cuts (negative depth) text projected onto a planar or curved solid face.',
  schema: SolidTextSchema,
  execute: (doc, params) => {
    const id = params.id || mintId('txt3d_');
    const existing = doc.features.find((f) => f.id === id);
    const faceRef = completeTopoRef(params.face as Parameters<typeof completeTopoRef>[0]);
    const nextParams: Record<string, unknown> = {
      bodyId: params.bodyId,
      face: faceRef,
      frame: params.frame,
      wrapMode: params.wrapMode ?? 'flat',
      ...(params.viewFrame ? { viewFrame: params.viewFrame } : {}),
      text: params.text,
      depth: params.depth,
    };
    if (existing) {
      const features = doc.features.map((f) =>
        f.id === id ? { ...f, params: nextParams, refs: { face: faceRef } } : f,
      );
      return { ...doc, features };
    }
    const feature: FeatureNode = {
      id,
      type: 'solid.text',
      typeVersion: 1,
      name: nextDisplayName(doc, 'Text', 'solid.text'),
      suppressed: false,
      params: nextParams,
      refs: { face: faceRef },
      status: 'ok',
    };
    return insertFeature(doc, feature);
  },
});
