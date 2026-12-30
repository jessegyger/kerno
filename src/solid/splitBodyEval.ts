import { BUILTIN_DATUMS, type DocumentModel, type FeatureNode } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import { arcPolygonPoints } from '../sketch/arc';
import { findSketch, lineUv, readSketch } from '../sketch/model';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import { sampleSplinePoints } from '../sketch/spline';
import type { SplitBodyToolRef } from './splitBody';

const DATUM_FRAMES: Record<
  PlaneId,
  {
    origin: [number, number, number];
    x: [number, number, number];
    y: [number, number, number];
    normal: [number, number, number];
  }
> = {
  xy: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
  xz: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], normal: [0, -1, 0] },
  yz: { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], normal: [1, 0, 0] },
};

function readBodyIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function frameForSketch(plane: PlaneId, placement?: SketchPlacement | null) {
  if (placement) {
    return {
      origin: placement.origin,
      x: placement.x,
      y: placement.y,
      normal: placement.normal,
    };
  }
  return DATUM_FRAMES[plane];
}

function uvToWorld(
  uv: [number, number],
  frame: { origin: [number, number, number]; x: [number, number, number]; y: [number, number, number] },
): [number, number, number] {
  return [
    frame.origin[0] + frame.x[0] * uv[0] + frame.y[0] * uv[1],
    frame.origin[1] + frame.x[1] * uv[0] + frame.y[1] * uv[1],
    frame.origin[2] + frame.x[2] * uv[0] + frame.y[2] * uv[1],
  ];
}

function dist2(a: [number, number], b: [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function connectOpenChains(segments: [number, number][][]): [number, number][][] {
  if (segments.length <= 1) return segments;
  const remaining = segments.map((s) => s.slice());
  const chains: [number, number][][] = [];
  const tol = 0.05;

  while (remaining.length > 0) {
    const chain = remaining.shift()!;
    let grew = true;
    while (grew) {
      grew = false;
      const head = chain[0];
      const tail = chain[chain.length - 1];
      for (let i = 0; i < remaining.length; i++) {
        const seg = remaining[i];
        const sHead = seg[0];
        const sTail = seg[seg.length - 1];
        if (dist2(tail, sHead) <= tol) {
          chain.push(...seg.slice(1));
          remaining.splice(i, 1);
          grew = true;
          break;
        }
        if (dist2(tail, sTail) <= tol) {
          chain.push(...seg.slice(0, -1).reverse());
          remaining.splice(i, 1);
          grew = true;
          break;
        }
        if (dist2(head, sTail) <= tol) {
          chain.unshift(...seg.slice(0, -1));
          remaining.splice(i, 1);
          grew = true;
          break;
        }
        if (dist2(head, sHead) <= tol) {
          chain.unshift(...seg.slice(1).reverse());
          remaining.splice(i, 1);
          grew = true;
          break;
        }
      }
    }
    chains.push(chain);
  }
  return chains;
}

export function resolveSketchChains3d(
  doc: DocumentModel,
  tool: Extract<SplitBodyToolRef, { kind: 'sketchCurve' }>,
  ctx: EvalContext,
): { chains3d: [number, number, number][][]; normal: [number, number, number] } {
  const found = findSketch(doc, tool.sketchId);
  if (!found) throw new Error(`Splitting sketch '${tool.sketchId}' was not found.`);
  const sketch = readSketch(found.feature);
  if (!sketch) throw new Error(`Splitting sketch '${tool.sketchId}' is invalid.`);

  const frame = frameForSketch(sketch.plane, sketch.placement ?? tool.placement);
  const uvPolylines: [number, number][][] = [];

  for (const id of tool.lineIds) {
    const line = sketch.lines.find((l) => l.id === id);
    if (line) {
      const uv = lineUv(line, ctx);
      uvPolylines.push([uv.start, uv.end]);
      continue;
    }
    const arc = sketch.arcs.find((a) => a.id === id);
    if (arc) {
      const pts = arcPolygonPoints(arc.start, arc.end, arc.mid, 48);
      if (pts.length >= 2) uvPolylines.push(pts);
      continue;
    }
    const spline = sketch.splines.find((s) => s.id === id);
    if (spline) {
      const pts = sampleSplinePoints(spline.points, Boolean(spline.closed), 16);
      if (pts.length >= 2) uvPolylines.push(pts);
      continue;
    }
  }

  if (uvPolylines.length === 0) {
    throw new Error('Splitting sketch curve was not found.');
  }

  const connected = connectOpenChains(uvPolylines);
  const chains3d = connected.map((chain) => chain.map((uv) => uvToWorld(uv, frame)));
  return { chains3d, normal: frame.normal };
}

registerFeatureEvaluator('solid.splitBody', (adapter, doc, feature: FeatureNode, bodies: BuiltBody[], ctx) => {
  const targetIds = readBodyIds(feature.params.targetBodies);
  if (targetIds.length === 0) {
    throw new Error('Split Body needs at least one target body.');
  }

  const byId = new Map(bodies.map((b) => [b.bodyId, b]));
  const targets = targetIds.map((id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`Target body '${id}' was not found.`);
    return found;
  });

  const rawTool = feature.params.tool as SplitBodyToolRef | undefined;
  if (!rawTool || typeof rawTool !== 'object' || !('kind' in rawTool)) {
    throw new Error('Split Body needs a splitting plane or tool.');
  }
  const extendTool = feature.params.extendTool !== false;

  let adapterTool: Parameters<typeof adapter.splitBodies>[0]['tool'];
  let warningMessage: string | undefined;

  if (rawTool.kind === 'datum' || rawTool.kind === 'constructionPlane') {
    const datum = doc.datums[rawTool.id] ?? BUILTIN_DATUMS[rawTool.id];
    if (datum && datum.kind === 'plane') {
      adapterTool = {
        kind: 'plane',
        origin: datum.origin,
        normal: datum.direction,
      };
    } else if (
      rawTool.kind === 'constructionPlane' &&
      rawTool.origin &&
      rawTool.normal
    ) {
      adapterTool = {
        kind: 'plane',
        origin: rawTool.origin,
        normal: rawTool.normal,
      };
    } else {
      throw new Error(`Splitting plane '${rawTool.id}' was not found.`);
    }
  } else if (rawTool.kind === 'face') {
    const toolBody = byId.get(rawTool.body);
    if (!toolBody) {
      if (extendTool && rawTool.origin && rawTool.normal) {
        adapterTool = {
          kind: 'plane',
          origin: rawTool.origin,
          normal: rawTool.normal,
        };
      } else {
        throw new Error(`Splitting face body '${rawTool.body}' was not found.`);
      }
    } else {
      let faceName = rawTool.faceName;
      let at: [number, number, number] = rawTool.origin;
      if (rawTool.faceRef) {
        const resolved = resolveTopoRef(
          rawTool.faceRef.name,
          rawTool.faceRef.signature,
          rawTool.faceRef.policy,
          toolBody.nameTable,
        );
        if (resolved.status === 'error' || resolved.entities.length === 0) {
          throw new Error(
            resolved.message ||
              `Reference lost: splitting face '${rawTool.faceRef.name}' could not be resolved after regeneration. Pick again.`,
          );
        }
        if (resolved.status === 'warning' && resolved.message) {
          warningMessage = resolved.message;
        }
        faceName = resolved.entities[0].name;
        at = resolved.entities[0].signature.centroid;
      }
      adapterTool = {
        kind: 'face',
        shape: toolBody.shape,
        faceName,
        at,
      };
    }
  } else if (rawTool.kind === 'sketchCurve') {
    const resolved = resolveSketchChains3d(doc, rawTool, ctx);
    adapterTool = {
      kind: 'sketchSheet',
      chains3d: resolved.chains3d,
      normal: resolved.normal,
    };
  } else {
    throw new Error('Unsupported splitting tool.');
  }

  const splitPieces = adapter.splitBodies({
    featureId: feature.id,
    targets: targets.map((t) => ({ id: t.bodyId, shape: t.shape })),
    existingBodyIds: bodies.map((b) => b.bodyId),
    extendTool,
    tool: adapterTool,
  });

  const piecesBySource = new Map<string, typeof splitPieces>();
  for (const piece of splitPieces) {
    const list = piecesBySource.get(piece.sourceBodyId) ?? [];
    list.push(piece);
    piecesBySource.set(piece.sourceBodyId, list);
  }

  const targetSet = new Set(targetIds);
  const next: BuiltBody[] = [];
  const touched: string[] = [];

  for (const body of bodies) {
    if (!targetSet.has(body.bodyId)) {
      next.push(body);
      continue;
    }
    const pieces = piecesBySource.get(body.bodyId) ?? [];
    for (const piece of pieces) {
      next.push({
        bodyId: piece.id,
        shape: piece.shape,
        nameTable: piece.nameTable,
      });
      if (piece.wasSplit) {
        touched.push(piece.id);
      }
    }
  }

  return {
    kind: 'solid',
    bodies: next,
    touched,
    ...(warningMessage ? { status: 'warning' as const, statusMessage: warningMessage } : {}),
  };
});
