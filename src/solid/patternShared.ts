/**
 * Shared schemas, types, and axis/body helpers for solid pattern features
 * (`solid.patternRect` and `solid.patternCirc`).
 */
import { z } from 'zod';
import { nextDisplayName, uniqueBodyName } from '../core/document/edit';
import type { BodyMeta, DocumentModel, GeomSignature, Ref } from '../core/document/types';
import { evaluateExpression } from '../core/expressions/evaluator';
import type { EvalContext } from '../core/expressions/evaluator';
import { GeomSignatureSchema, signatureFromOrigin, topoFaceRef } from '../core/naming/topoRef';
import { datumAxisVector, normalizeVec3, type PatternDatumAxis, type ResolvedAxis3d, type Vec3 } from '../kernel/pattern';
import { lineWorld, readSketch } from '../sketch/model';

export const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

export const ExprValueSchema = z.union([z.string(), z.number()]);

export const PatternFaceTargetSchema = z.object({
  body: z.string().min(1),
  faceName: z.string().default(''),
  at: Vec3Schema,
  signature: GeomSignatureSchema.optional(),
});

export interface PatternFaceTarget {
  body: string;
  faceName: string;
  at: Vec3;
  signature?: GeomSignature;
}

export interface PatternFaceSelection {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  at: Vec3;
  normal: Vec3;
  signature?: GeomSignature;
}

export interface PatternHoveredFace {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  at: Vec3;
}

export interface PatternHoveredEdge {
  bodyId: string;
  edgeName: string;
}

export const PatternAxisSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('datum'),
    axis: z.enum(['x', 'y', 'z']),
  }),
  z.object({
    kind: z.literal('edge'),
    body: z.string().min(1),
    edgeName: z.string().default(''),
    start: Vec3Schema,
    end: Vec3Schema,
  }),
  z.object({
    kind: z.literal('face'),
    body: z.string().min(1),
    faceName: z.string().default(''),
    at: Vec3Schema,
    normal: Vec3Schema,
    axisOrigin: Vec3Schema.optional(),
    axisDir: Vec3Schema.optional(),
    signature: GeomSignatureSchema.optional(),
  }),
  z.object({
    kind: z.literal('sketchLine'),
    sketchId: z.string().min(1),
    lineId: z.string().min(1),
    start: Vec3Schema,
    end: Vec3Schema,
  }),
]);

export type PatternAxisRef =
  | { kind: 'datum'; axis: PatternDatumAxis }
  | { kind: 'edge'; body: string; edgeName: string; start: Vec3; end: Vec3 }
  | {
      kind: 'face';
      body: string;
      faceName: string;
      at: Vec3;
      normal: Vec3;
      axisOrigin?: Vec3;
      axisDir?: Vec3;
      signature?: GeomSignature;
    }
  | { kind: 'sketchLine'; sketchId: string; lineId: string; start: Vec3; end: Vec3 };

const DATUM_AXIS_ID: Record<PatternDatumAxis, string> = {
  x: 'dat_axis_x',
  y: 'dat_axis_y',
  z: 'dat_axis_z',
};

export function dedupeIds(ids: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function patternAxisRefRecord(axis: PatternAxisRef): Ref {
  if (axis.kind === 'datum') {
    return { kind: 'datum', id: DATUM_AXIS_ID[axis.axis] };
  }
  if (axis.kind === 'sketchLine') {
    return { kind: 'sketchEntity', sketch: axis.sketchId, entity: axis.lineId };
  }
  if (axis.kind === 'face') {
    return topoFaceRef(axis.body, axis.faceName, axis.signature ?? signatureFromOrigin(axis.at));
  }
  return { kind: 'body', id: axis.body };
}

export function stripAxisSignature(axis: PatternAxisRef): PatternAxisRef {
  if (axis.kind === 'face') {
    return {
      kind: 'face',
      body: axis.body,
      faceName: axis.faceName,
      at: axis.at,
      normal: axis.normal,
      ...(axis.axisOrigin ? { axisOrigin: axis.axisOrigin } : {}),
      ...(axis.axisDir ? { axisDir: axis.axisDir } : {}),
    };
  }
  return axis;
}

export function resolvePatternAxis3d(
  doc: DocumentModel,
  axis: PatternAxisRef | undefined,
  ctx: EvalContext,
  fallback: PatternDatumAxis = 'x',
): ResolvedAxis3d {
  if (!axis || typeof axis !== 'object') {
    return datumAxisVector(fallback);
  }
  if (axis.kind === 'datum') {
    return datumAxisVector(axis.axis);
  }
  if (axis.kind === 'edge') {
    const dir: Vec3 = [
      axis.end[0] - axis.start[0],
      axis.end[1] - axis.start[1],
      axis.end[2] - axis.start[2],
    ];
    return {
      origin: axis.start,
      direction: normalizeVec3(dir, datumAxisVector(fallback).direction),
    };
  }
  if (axis.kind === 'face') {
    if (axis.axisOrigin && axis.axisDir) {
      return {
        origin: axis.axisOrigin,
        direction: normalizeVec3(axis.axisDir, datumAxisVector(fallback).direction),
      };
    }
    return {
      origin: axis.at,
      direction: normalizeVec3(axis.normal, datumAxisVector(fallback).direction),
    };
  }
  if (axis.kind === 'sketchLine') {
    const feat = doc.features.find((f) => f.id === axis.sketchId && f.type === 'sketch');
    if (feat) {
      const sk = readSketch(feat);
      const line = sk?.lines.find((l) => l.id === axis.lineId);
      if (sk && line) {
        const w = lineWorld(sk.plane, line, ctx, sk.placement);
        const dir: Vec3 = [
          w.end[0] - w.start[0],
          w.end[1] - w.start[1],
          w.end[2] - w.start[2],
        ];
        if (Math.hypot(dir[0], dir[1], dir[2]) > 1e-6) {
          return { origin: w.start, direction: normalizeVec3(dir) };
        }
      }
    }
    const dir: Vec3 = [
      axis.end[0] - axis.start[0],
      axis.end[1] - axis.start[1],
      axis.end[2] - axis.start[2],
    ];
    return {
      origin: axis.start,
      direction: normalizeVec3(dir, datumAxisVector(fallback).direction),
    };
  }
  return datumAxisVector(fallback);
}

export function evalPatternCount(raw: string | number | undefined, ctx: EvalContext, fallback = 2): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(1, Math.min(100, Math.round(raw)));
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const res = evaluateExpression(raw.trim(), ctx);
      if (Number.isFinite(res.value)) {
        return Math.max(1, Math.min(100, Math.round(res.value)));
      }
    } catch {
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.max(1, Math.min(100, Math.round(n)));
    }
  }
  return fallback;
}

export function withPatternOutputBodies(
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
  const sourceCount = Math.max(1, sourceIds.length);
  const perSource = Math.max(1, Math.ceil(ids.length / sourceCount));
  for (let idx = 0; idx < ids.length; idx += 1) {
    const id = ids[idx];
    if (next[id]) continue;
    const sourceId = sourceIds[Math.floor(idx / perSource)];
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
