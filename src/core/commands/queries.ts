/**
 * Read-only Query and Observation registries.
 * Neither mutates the document, pushes undo/redo, or appends to the command journal.
 */
import { z } from 'zod';
import { DocumentModel } from '../document/types';
import { zodToJsonSchema, validationSentence } from './registry';
import type { TessellatedSolid } from '../../kernel/adapter';
import type { WorkerRegenResponse } from '../../kernel/worker';
import {
  resolveSketchCurveToMeasure,
  resolveSketchPointToMeasure,
  resolveSolidEdgeToMeasure,
  resolveSolidFaceToMeasure,
} from '../../measure/measureEntities';
import { measurePair, measureSingle, type MeasureEntity, type MeasureResult } from '../../measure/measureMath';
import { sideDirection } from '../naming/names';
import { documentLoops, loopNestingDepths } from '../../sketch/loops';

export interface QueryContext {
  doc: DocumentModel;
  solids: TessellatedSolid[];
}

export interface ObservationContext {
  status: string;
  solveTimeMs: number;
  errorMessage: string | null;
  features: WorkerRegenResponse['features'];
}

export interface ReadHandler<Ctx, P, R> {
  name: string;
  description: string;
  schema: z.ZodType<P>;
  execute: (ctx: Ctx, params: P) => R;
}

export class ReadRegistry<Ctx> {
  private handlers = new Map<string, ReadHandler<Ctx, any, any>>();

  public register<P, R>(handler: ReadHandler<Ctx, P, R>): void {
    if (this.handlers.has(handler.name)) {
      throw new Error(`Read handler '${handler.name}' is already registered.`);
    }
    this.handlers.set(handler.name, handler);
  }

  public get(name: string): ReadHandler<Ctx, any, any> | undefined {
    return this.handlers.get(name);
  }

  public execute<P, R>(ctx: Ctx, name: string, params: P): R {
    const handler = this.handlers.get(name);
    if (!handler) {
      throw new Error(`Unknown read handler '${name}'.`);
    }
    const parsed = handler.schema.safeParse(params);
    if (!parsed.success) throw new Error(validationSentence(parsed.error));
    const validated = parsed.data;
    return handler.execute(ctx, validated) as R;
  }

  public exportSchemas(): Array<{ name: string; description: string; parameters: unknown }> {
    const out: Array<{ name: string; description: string; parameters: unknown }> = [];
    for (const [name, handler] of this.handlers.entries()) {
      out.push({
        name,
        description: handler.description,
        parameters: zodToJsonSchema(handler.schema),
      });
    }
    return out;
  }
}

export const globalQueryRegistry = new ReadRegistry<QueryContext>();
export const globalObservationRegistry = new ReadRegistry<ObservationContext>();

globalQueryRegistry.register({
  name: 'model.features',
  description: 'Lists timeline features and the current rollback index without mutating the document.',
  schema: z.object({
    includeSuppressed: z.boolean().optional(),
  }),
  execute: ({ doc }, { includeSuppressed }) => ({
    rollbackIndex: doc.rollbackIndex,
    features: (includeSuppressed ?? true)
      ? doc.features
      : doc.features.filter((feature) => !feature.suppressed),
  }),
});

globalQueryRegistry.register({
  name: 'param.list',
  description: 'Lists all parametric variables in the document.',
  schema: z.object({}),
  execute: ({ doc }) => Object.values(doc.parameters),
});

function directionFromName(name: string, frame: number[]): string | null {
  const named = name.match(/side\.(pos|neg)([XYZ])(?:\.|$)/);
  if (named) return `${named[1] === 'pos' ? '+' : '-'}${named[2]}`;
  if (frame.length >= 6) return sideDirection([frame[3], frame[4], frame[5]]);
  return null;
}

function namedEntities(table: Map<string, { signature: { frame: number[]; centroid: [number, number, number]; bbox: number[]; neighborNames: string[]; size: number; geomType: string } }>) {
  return [...table.entries()].map(([name, entity]) => ({
    name,
    direction: directionFromName(name, entity.signature.frame),
    signature: {
      frame: entity.signature.frame,
      centroid: entity.signature.centroid,
      bbox: entity.signature.bbox,
      neighborNames: entity.signature.neighborNames,
      size: entity.signature.size,
      geomType: entity.signature.geomType,
    },
  }));
}

globalQueryRegistry.register({
  name: 'model.names',
  description:
    'Returns face and edge names with their signatures (frame, centroid, bbox, neighborNames). Axis-aligned sides include a direction such as +X. side.posX is the +X face. A stable name is enough for later tools; omit the signature when you pass that name.',
  schema: z.object({
    bodyId: z.string().optional(),
  }),
  execute: ({ solids }, { bodyId }) => {
    const selected = bodyId ? solids.filter((solid) => solid.bodyId === bodyId) : solids;
    return selected.map((solid) => ({
      bodyId: solid.bodyId,
      faces: namedEntities(solid.nameTable.faces),
      edges: namedEntities(solid.nameTable.edges),
    }));
  },
});

function solidBounds(solid: { faces: { positions: Float32Array }[] }): [number, number, number, number, number, number] | null {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const face of solid.faces) {
    const positions = face.positions;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      minX = Math.min(minX, positions[i]);
      minY = Math.min(minY, positions[i + 1]);
      minZ = Math.min(minZ, positions[i + 2]);
      maxX = Math.max(maxX, positions[i]);
      maxY = Math.max(maxY, positions[i + 1]);
      maxZ = Math.max(maxZ, positions[i + 2]);
    }
  }
  if (!Number.isFinite(minX)) return null;
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

globalQueryRegistry.register({
  name: 'model.summary',
  description:
    'Per solid body: bounding box, volume in mm³, face count, and whether the body is valid and watertight. Read this after a build instead of guessing.',
  schema: z.object({
    bodyId: z.string().optional(),
  }),
  execute: ({ doc, solids }, { bodyId }) => {
    const selected = bodyId ? solids.filter((solid) => solid.bodyId === bodyId) : solids;
    return {
      bodies: selected.map((solid) => {
        const bbox = solidBounds(solid);
        const volume = solid.volume;
        const faceCount = solid.faces.length;
        const valid = faceCount > 0 && Number.isFinite(volume);
        return {
          bodyId: solid.bodyId,
          bbox,
          volume,
          faceCount,
          valid,
          watertight: valid && Math.abs(volume) > 1e-4,
        };
      }),
      ...(doc.analyses && doc.analyses.length > 0 ? { sections: doc.analyses } : {}),
    };
  },
});

globalQueryRegistry.register({
  name: 'sketch.list',
  description:
    'Lists every sketch id, name, plane, line ids, closed loop count, and profiles (with hole counts and insideHole flags). Nested inner loops are already subtracted as holes from their enclosing outer profile: to extrude a hollow shape, omit lines or pass only the outer profile lines (do not also include insideHole profiles).',
  schema: z.object({}),
  execute: ({ doc }) => {
    const allLoops = documentLoops(doc, true);
    return {
      sketches: doc.features
        .filter((feature) => feature.type === 'sketch')
        .map((feature) => {
          const lines = Array.isArray(feature.params.lines) ? feature.params.lines : [];
          const outline = Array.isArray(feature.params.outline) ? feature.params.outline : [];
          const sketchLoops = allLoops.filter((loop) => loop.sketchId === feature.id);
          const depths = loopNestingDepths(sketchLoops);
          const loopLineIds = sketchLoops
            .map((loop) => loop.lineIds)
            .filter((ids) => ids.length > 0);
          const profiles = sketchLoops
            .map((loop, index) => ({
              index,
              lines: loop.lineIds,
              holes: loop.holes.length,
              ...(depths[index]! % 2 === 1 ? { insideHole: true } : {}),
            }))
            .filter((item) => item.lines.length > 0);
          return {
            id: feature.id,
            name: feature.name,
            plane: feature.params.plane ?? null,
            lineIds: lines
              .map((line) => (line && typeof line === 'object' && 'id' in line ? String(line.id) : ''))
              .filter((id) => id.length > 0),
            loops: sketchLoops.length > 0 ? sketchLoops.length : outline.length,
            ...(loopLineIds.length > 0 ? { loopLineIds } : {}),
            ...(profiles.length > 0 ? { profiles } : {}),
          };
        }),
    };
  },
});

globalObservationRegistry.register({
  name: 'regen.diagnostics',
  description: 'Returns the latest kernel regeneration status and per-feature diagnostic reports.',
  schema: z.object({
    featureId: z.string().optional(),
  }),
  execute: (obs, { featureId }) => ({
    status: obs.status,
    solveTimeMs: obs.solveTimeMs,
    errorMessage: obs.errorMessage,
    features: featureId
      ? obs.features.filter((feature) => feature.id === featureId)
      : obs.features,
  }),
});

const measureTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('point'), point: z.tuple([z.number(), z.number(), z.number()]) }),
  z.object({ kind: z.literal('sketchPoint'), sketchId: z.string(), pointId: z.string() }),
  z.object({ kind: z.literal('sketchCurve'), sketchId: z.string(), lineId: z.string() }),
  z.object({ kind: z.literal('edge'), bodyId: z.string(), edgeName: z.string() }),
  z.object({ kind: z.literal('face'), bodyId: z.string(), faceName: z.string(), pickToken: z.string().optional() }),
]);

function resolveQueryTarget(
  ctx: QueryContext,
  target: z.infer<typeof measureTargetSchema>,
): MeasureEntity | null {
  if (target.kind === 'point') {
    return {
      kind: 'point',
      id: `pt:${target.point.join(',')}`,
      label: 'Point',
      source: 'origin',
      point: target.point,
    };
  }
  if (target.kind === 'sketchPoint') {
    return resolveSketchPointToMeasure(ctx.doc, target.sketchId, target.pointId);
  }
  if (target.kind === 'sketchCurve') {
    return resolveSketchCurveToMeasure(ctx.doc, target.sketchId, target.lineId);
  }
  if (target.kind === 'edge') {
    return resolveSolidEdgeToMeasure(ctx.doc, ctx.solids, target.bodyId, target.edgeName);
  }
  const solid = ctx.solids.find((s) => s.bodyId === target.bodyId);
  const face = solid?.faces.find((f) =>
    target.pickToken && f.pickToken ? f.pickToken === target.pickToken : f.faceName === target.faceName,
  );
  if (!face) return null;
  const n: [number, number, number] =
    face.normals.length >= 3 ? [face.normals[0], face.normals[1], face.normals[2]] : [0, 0, 1];
  const o: [number, number, number] =
    face.positions.length >= 3 ? [face.positions[0], face.positions[1], face.positions[2]] : [0, 0, 0];
  return resolveSolidFaceToMeasure(
    ctx.doc,
    ctx.solids,
    target.bodyId,
    target.faceName,
    target.pickToken,
    o,
    n,
  );
}

function entityCentroid(entity: MeasureEntity): [number, number, number] {
  if (entity.kind === 'point') return entity.point;
  if (entity.kind === 'line') {
    return [
      (entity.a[0] + entity.b[0]) / 2,
      (entity.a[1] + entity.b[1]) / 2,
      (entity.a[2] + entity.b[2]) / 2,
    ];
  }
  if (entity.kind === 'circle') return entity.center;
  if (entity.kind === 'curve') {
    const mid = entity.points[Math.floor(entity.points.length / 2)] ?? [0, 0, 0];
    return [mid[0], mid[1], mid[2]];
  }
  return entity.centroid;
}

function readableVisuals(result: MeasureResult): MeasureResult {
  return {
    ...result,
    visuals: result.visuals.map((visual) => {
      const same =
        visual.p1[0] === visual.p2[0] && visual.p1[1] === visual.p2[1] && visual.p1[2] === visual.p2[2];
      if (!same) return visual;
      return { ...visual, p2: [visual.p1[0] + 1, visual.p1[1], visual.p1[2]] as [number, number, number] };
    }),
  };
}

function measureReading(entity: MeasureEntity, result: MeasureResult) {
  const numeric = Number(result.primaryCopyValue);
  return {
    value: Number.isFinite(numeric) ? numeric : null,
    unit: result.summaryTitle.toLowerCase().includes('angle') ? 'deg' : 'mm',
    centroid: entityCentroid(entity),
    summary: result.summaryTitle,
    label: result.primaryValue,
    result: readableVisuals(result),
  };
}

globalQueryRegistry.register({
  name: 'measure.inspect',
  description:
    'Measures one entity or the distance between two. The result includes a numeric value and a centroid. It does not use a zero-length p1==p2 segment.',
  schema: z.object({
    first: measureTargetSchema,
    second: measureTargetSchema.optional(),
  }),
  execute: (ctx, { first, second }) => {
    const a = resolveQueryTarget(ctx, first);
    if (!a) return { ok: false as const, error: 'First measurement target could not be resolved.' };
    if (!second) {
      return { ok: true as const, entityCount: 1, ...measureReading(a, measureSingle(a)) };
    }
    const b = resolveQueryTarget(ctx, second);
    if (!b) return { ok: false as const, error: 'Second measurement target could not be resolved.' };
    const pair = measurePair(a, b);
    const mid = entityCentroid(a);
    const other = entityCentroid(b);
    return {
      ok: true as const,
      entityCount: 2,
      ...measureReading(a, pair),
      centroid: [
        (mid[0] + other[0]) / 2,
        (mid[1] + other[1]) / 2,
        (mid[2] + other[2]) / 2,
      ] as [number, number, number],
    };
  },
});
