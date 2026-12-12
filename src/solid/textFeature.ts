import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode } from '../core/document/types';
import { ExprInputSchema } from '../core/expressions/parameters';
import { completeTopoRef, TopoRefSchema } from '../core/naming/topoRef';

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);
const UvSchema = z.tuple([z.number(), z.number()]);

const BodySurfaceMeshSchema = z.object({
  positions: z.array(z.number()),
  normals: z.array(z.number()),
  indices: z.array(z.number()),
});

const SurfaceTextFrameSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('plane'),
    origin: Vec3Schema,
    uDir: Vec3Schema,
    vDir: Vec3Schema,
    normal: Vec3Schema,
    bodyMesh: BodySurfaceMeshSchema.optional(),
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
    bodyMesh: BodySurfaceMeshSchema.optional(),
  }),
  z.object({
    kind: z.literal('sphere'),
    center: Vec3Schema,
    radius: z.number().positive(),
    origin: Vec3Schema,
    uDir: Vec3Schema,
    vDir: Vec3Schema,
    outward: z.number(),
    bodyMesh: BodySurfaceMeshSchema.optional(),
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
    bodyMesh: BodySurfaceMeshSchema.optional(),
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
  wrapMode: z.enum(['curved', 'view', 'flat', 'plane']).default('flat'),
  viewFrame: ViewPlaneFrameSchema.optional(),
  text: SolidTextPayloadSchema,
  depth: ExprInputSchema,
  representation: z.enum(['brep', 'mesh']).optional(),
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
    const representation =
      params.representation ??
      (existing?.params.representation === 'mesh' ? 'mesh' : 'brep');
    const nextParams: Record<string, unknown> = {
      bodyId: params.bodyId,
      face: faceRef,
      frame: params.frame,
      wrapMode: params.wrapMode ?? 'flat',
      ...(params.viewFrame ? { viewFrame: params.viewFrame } : {}),
      text: params.text,
      depth: params.depth,
      ...(representation === 'mesh' ? { representation: 'mesh' } : {}),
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

const SetFeatureRepresentationSchema = z.object({
  id: z.string().min(1),
  representation: z.enum(['brep', 'mesh']),
  faceAppearanceAnchors: z
    .record(z.string(), z.record(z.string(), z.tuple([z.number(), z.number(), z.number()])))
    .optional(),
});

globalCommandRegistry.register({
  type: 'feature.setRepresentation',
  version: 1,
  description:
    'Switches a supported feature (such as solid.text or profile solid.extrude) between exact B-Rep and fast Mesh representation.',
  schema: SetFeatureRepresentationSchema,
  execute: (doc, params) => {
    const existing = doc.features.find((f) => f.id === params.id);
    if (!existing) throw new Error(`Feature '${params.id}' not found.`);
    const isProfileExtrude =
      existing.type === 'solid.extrude' &&
      Array.isArray(existing.params.profiles) &&
      existing.params.profiles.length > 0;
    if (existing.type !== 'solid.text' && !isProfileExtrude) {
      throw new Error(`Feature type '${existing.type}' does not support mesh representation.`);
    }
    const current = existing.params.representation === 'mesh' ? 'mesh' : 'brep';
    if (current === params.representation && !params.faceAppearanceAnchors) return doc;
    const features = doc.features.map((f) => {
      if (f.id !== params.id) return f;
      const nextParams = { ...f.params };
      if (params.representation === 'mesh') {
        nextParams.representation = 'mesh';
      } else {
        delete nextParams.representation;
      }
      return { ...f, params: nextParams };
    });
    let faceAppearanceAnchors = doc.faceAppearanceAnchors;
    if (params.faceAppearanceAnchors) {
      const merged: Record<string, Record<string, [number, number, number]>> = {
        ...(doc.faceAppearanceAnchors ?? {}),
      };
      for (const [bodyId, map] of Object.entries(params.faceAppearanceAnchors)) {
        merged[bodyId] = { ...(merged[bodyId] ?? {}), ...map };
      }
      faceAppearanceAnchors = merged;
    }
    return {
      ...doc,
      features,
      ...(faceAppearanceAnchors ? { faceAppearanceAnchors } : {}),
    };
  },
});
