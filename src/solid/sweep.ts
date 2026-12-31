/**
 * Solid Sweep command (`solid.sweep`).
 * Sweeps a closed sketch profile or planar face along a selected sketch path or 3D solid edge.
 * Supports distance ratio (0.01..1), twist angle (degrees), and New Body / Join / Cut / Intersect.
 */
import { z } from 'zod';
import { globalCommandRegistry } from '../core/commands/registry';
import { insertFeature, mintId, nextDisplayName } from '../core/document/edit';
import type { DocumentModel, FeatureNode, Ref } from '../core/document/types';
import { TopoRefSchema, type TopoRef } from '../core/naming/topoRef';
import { PipePathSpecSchema, type PipePathSpec } from './pipe';
import type { PrimitiveOperation, Vec3 } from './sphere';

const UvSchema = z.tuple([z.number(), z.number()]);
const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

export const SweepProfileFrameSchema = z.object({
  origin: Vec3Schema,
  x: Vec3Schema,
  y: Vec3Schema,
  normal: Vec3Schema,
});

export type SweepProfileFrame = z.infer<typeof SweepProfileFrameSchema>;

export const SweepProfileSpecSchema = z.object({
  kind: z.enum(['sketch', 'face']),
  sketchId: z.string().optional(),
  loopKey: z.string().optional(),
  bodyId: z.string().optional(),
  faceName: z.string().optional(),
  faceRef: TopoRefSchema.optional(),
  frame: SweepProfileFrameSchema.optional(),
  uv: z.array(UvSchema),
  holes: z.array(z.array(UvSchema)).optional(),
  label: z.string().optional(),
});

export type SweepProfileSpec = z.infer<typeof SweepProfileSpecSchema>;

export function datumSweepFrame(plane: 'xy' | 'xz' | 'yz'): SweepProfileFrame {
  if (plane === 'xz') {
    return { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], normal: [0, -1, 0] };
  }
  if (plane === 'yz') {
    return { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], normal: [1, 0, 0] };
  }
  return { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] };
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/**
 * Resolves the 3D plane frame for a sweep profile, falling back to the sketch's
 * placement or datum in the document for designs saved before `profile.frame` existed.
 */
export function resolveSweepProfileFrame(
  doc: DocumentModel,
  profile: SweepProfileSpec,
): SweepProfileFrame | undefined {
  if (profile.frame) return profile.frame;
  if (profile.kind === 'sketch' && profile.sketchId) {
    const sketch = doc.features.find((f) => f.id === profile.sketchId);
    if (sketch) {
      const placement = sketch.params?.placement as SweepProfileFrame | undefined;
      if (
        placement &&
        Array.isArray(placement.origin) &&
        Array.isArray(placement.x) &&
        Array.isArray(placement.y) &&
        Array.isArray(placement.normal)
      ) {
        return placement;
      }
      const planeRef = sketch.refs?.plane;
      if (planeRef && !Array.isArray(planeRef) && planeRef.kind === 'datum') {
        const datum = doc.datums[planeRef.id];
        if (datum && datum.kind === 'plane') {
          if (planeRef.id === 'dat_plane_xy') return datumSweepFrame('xy');
          if (planeRef.id === 'dat_plane_xz') return datumSweepFrame('xz');
          if (planeRef.id === 'dat_plane_yz') return datumSweepFrame('yz');
          const n = normalize3(datum.direction);
          const rawUp: Vec3 = datum.up
            ? normalize3(datum.up)
            : Math.abs(n[2]) > 0.92
              ? [0, n[2] >= 0 ? 1 : -1, 0]
              : [0, 0, 1];
          const dot = rawUp[0] * n[0] + rawUp[1] * n[1] + rawUp[2] * n[2];
          const up = normalize3([rawUp[0] - n[0] * dot, rawUp[1] - n[1] * dot, rawUp[2] - n[2] * dot]);
          const x = normalize3(cross3(up, n));
          const y = normalize3(cross3(n, x));
          return { origin: [...datum.origin] as Vec3, x, y, normal: n };
        }
      }
      const p = sketch.params?.plane;
      if (p === 'xy' || p === 'xz' || p === 'yz') return datumSweepFrame(p);
    }
  }
  return undefined;
}

export function parseSweepDistance(text: string): number {
  const n = Number.parseFloat(text.trim());
  if (!Number.isFinite(n)) return 1;
  return Math.max(0.01, Math.min(1, n));
}

export function parseSweepTwistDeg(text: string): number {
  const n = Number.parseFloat(text.trim().replace(/°$/, ''));
  return Number.isFinite(n) ? n : 0;
}

export function parseSweepTaperDeg(text: string): number {
  const n = Number.parseFloat(text.trim().replace(/°$/, ''));
  return Number.isFinite(n) ? Math.max(-60, Math.min(60, n)) : 0;
}

const SweepSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  profile: SweepProfileSpecSchema,
  path: PipePathSpecSchema,
  distance: z.union([z.number(), z.string()]).optional(),
  twist: z.union([z.number(), z.string()]).optional(),
  taperAngle: z.union([z.number(), z.string()]).optional(),
  operation: z.enum(['new_body', 'join', 'cut', 'intersect']).optional(),
  body: z.string().optional(),
});

export type SweepParamsInput = z.infer<typeof SweepSchema>;
export type { PipePathSpec, PrimitiveOperation };

globalCommandRegistry.register({
  type: 'solid.sweep',
  version: 1,
  description:
    'Sweeps a closed sketch profile or planar face along a selected sketch curve or 3D solid edge, with optional distance ratio (0..1), twist angle, and boolean operation.',
  schema: SweepSchema,
  execute: (doc, params) => {
    const refs: Record<string, Ref | Ref[]> = {};
    if (params.profile.faceRef) {
      refs.profile = params.profile.faceRef as TopoRef;
    } else if (params.profile.sketchId) {
      refs.profile = { kind: 'feature', id: params.profile.sketchId };
    }
    if (params.path.edgeRef) {
      refs.path = params.path.edgeRef as TopoRef;
    } else if (params.path.sketchId) {
      refs.path = { kind: 'feature', id: params.path.sketchId };
    }

    const rawDist =
      params.distance === undefined
        ? 1
        : typeof params.distance === 'number'
          ? params.distance
          : Number.parseFloat(String(params.distance));
    const distance = Number.isFinite(rawDist) ? Math.max(0.01, Math.min(1, rawDist)) : 1;

    const rawTwist =
      params.twist === undefined
        ? 0
        : typeof params.twist === 'number'
          ? params.twist
          : Number.parseFloat(String(params.twist));
    const twist = Number.isFinite(rawTwist) ? rawTwist : 0;

    const rawTaper =
      params.taperAngle === undefined
        ? 0
        : typeof params.taperAngle === 'number'
          ? params.taperAngle
          : Number.parseFloat(String(params.taperAngle));
    const taperAngle = Number.isFinite(rawTaper) ? Math.max(-60, Math.min(60, rawTaper)) : 0;

    const operation = params.operation ?? 'new_body';
    const featId = params.id || mintId('feat_');
    const feat: FeatureNode = {
      id: featId,
      type: 'solid.sweep',
      typeVersion: 1,
      name: params.name || nextDisplayName(doc, 'solid.sweep', 'Sweep '),
      suppressed: false,
      params: {
        profile: params.profile,
        path: params.path,
        distance,
        twist,
        taperAngle,
        operation,
        ...(params.body ? { body: params.body } : {}),
      },
      refs,
      status: 'ok',
    };
    const bodyId = operation === 'new_body' || !params.body ? `body_${featId}` : null;
    const nextDoc =
      bodyId && !doc.bodies[bodyId]
        ? {
            ...doc,
            bodies: {
              ...doc.bodies,
              [bodyId]: {
                id: bodyId,
                name: nextDisplayName(doc, 'body', 'Body'),
                color: '#ded8ce',
                visible: true,
                opacity: 1,
              },
            },
          }
        : doc;
    return insertFeature(nextDoc, feat);
  },
});
