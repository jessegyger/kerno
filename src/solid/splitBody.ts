/**
 * Solid Split Body command (`solid.splitBody`).
 * Splits target body/bodies across a datum plane, planar solid face,
 * construction plane, or sketch curve into independent manifold solid bodies.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { FeatureNode, Ref } from '../core/document/types';
import type { TopoRef } from '../core/naming/topoRef';
import { TopoRefSchema } from '../core/naming/topoRef';
import type { PlaneId, SketchPlacement } from '../sketch/placement';

const Vec3 = z.tuple([z.number(), z.number(), z.number()]);

const PlacementSchema = z.object({
  origin: Vec3,
  x: Vec3,
  y: Vec3,
  normal: Vec3,
});

const DatumToolSchema = z.object({
  kind: z.literal('datum'),
  id: z.string().min(1),
});

const FaceToolSchema = z.object({
  kind: z.literal('face'),
  body: z.string().min(1),
  faceName: z.string(),
  origin: Vec3,
  normal: Vec3,
  faceRef: TopoRefSchema.optional(),
});

const SketchCurveToolSchema = z.object({
  kind: z.literal('sketchCurve'),
  sketchId: z.string().min(1),
  lineIds: z.array(z.string().min(1)).min(1),
  plane: z.enum(['xy', 'xz', 'yz']),
  placement: PlacementSchema.nullable().optional(),
});

const ConstructionPlaneToolSchema = z.object({
  kind: z.literal('constructionPlane'),
  id: z.string().min(1),
  origin: Vec3.optional(),
  normal: Vec3.optional(),
});

export const SplitToolSchema = z.discriminatedUnion('kind', [
  DatumToolSchema,
  FaceToolSchema,
  SketchCurveToolSchema,
  ConstructionPlaneToolSchema,
]);

export type SplitBodyToolRef =
  | { kind: 'datum'; id: string }
  | {
      kind: 'face';
      body: string;
      faceName: string;
      origin: [number, number, number];
      normal: [number, number, number];
      faceRef?: TopoRef;
    }
  | {
      kind: 'sketchCurve';
      sketchId: string;
      lineIds: string[];
      plane: PlaneId;
      placement?: SketchPlacement | null;
    }
  | {
      kind: 'constructionPlane';
      id: string;
      origin?: [number, number, number];
      normal?: [number, number, number];
    };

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

const SplitBodySchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  targetBodies: z.array(z.string().min(1)).min(1, 'Split Body needs at least one target body.'),
  tool: SplitToolSchema,
  extendTool: z.boolean().default(true),
});

export function datumIdForPlane(plane: PlaneId): string {
  if (plane === 'xy') return 'dat_plane_xy';
  if (plane === 'xz') return 'dat_plane_xz';
  return 'dat_plane_yz';
}

export function planeForDatumId(id: string): PlaneId | null {
  if (id === 'dat_plane_xy') return 'xy';
  if (id === 'dat_plane_xz') return 'xz';
  if (id === 'dat_plane_yz') return 'yz';
  return null;
}

export function splitToolRefs(tool: SplitBodyToolRef): Ref | Ref[] {
  if (tool.kind === 'datum' || tool.kind === 'constructionPlane') {
    return { kind: 'datum', id: tool.id };
  }
  if (tool.kind === 'face') {
    return tool.faceRef ?? { kind: 'body', id: tool.body };
  }
  return tool.lineIds.map((entity) => ({
    kind: 'sketchEntity' as const,
    sketch: tool.sketchId,
    entity,
  }));
}

globalCommandRegistry.register({
  type: 'solid.splitBody',
  version: 1,
  description: 'Splits one or more target solid bodies across a plane, planar face, or sketch curve.',
  schema: SplitBodySchema,
  execute: (doc, params) => {
    const targetBodies = dedupeIds(params.targetBodies);
    const tool = params.tool as SplitBodyToolRef;
    const extendTool = params.extendTool !== false;

    const feat: FeatureNode = {
      id: params.id || mintId('feat_'),
      type: 'solid.splitBody',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.splitBody', 'Split Body '),
      suppressed: false,
      params: {
        targetBodies,
        tool,
        extendTool,
      },
      refs: {
        targetBodies: targetBodies.map((id) => ({ kind: 'body' as const, id })),
        tool: splitToolRefs(tool),
      },
      status: 'ok',
    };
    return insertFeature(doc, feat);
  },
});
