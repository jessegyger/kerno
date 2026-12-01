import type { DocumentModel, FeatureNode } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import type { PrimitiveOperation, Vec3 } from './sphere';
import type { PipePathSegment, PipePathSpec, PipeSection } from './pipe';
import './pipe';

function pathLength3d(points: Vec3[], closed: boolean): number {
  if (points.length < 2) return 0;
  let sum = 0;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return sum;
}

function reversePipeSegments(segments: PipePathSegment[]): PipePathSegment[] {
  return segments
    .slice()
    .reverse()
    .map((seg) => {
      if (seg.kind === 'line') return { kind: 'line', a: seg.b, b: seg.a };
      if (seg.kind === 'arc') return { kind: 'arc', a: seg.b, mid: seg.mid, b: seg.a };
      if (seg.kind === 'spline') return { kind: 'spline', points: seg.points.slice().reverse(), closed: seg.closed };
      if (seg.kind === 'polyline') return { kind: 'polyline', points: seg.points.slice().reverse(), closed: seg.closed };
      return seg;
    });
}

registerFeatureEvaluator('solid.pipe', (adapter, _doc: DocumentModel, feature: FeatureNode, bodies: BuiltBody[], ctx) => {
  const path = feature.params.path as PipePathSpec | undefined;
  if (!path || !Array.isArray(path.segments) || path.segments.length === 0) {
    throw new Error('Pipe requires a valid path.');
  }

  const sectionSize = lengthMm((feature.params.sectionSize as ExpressionInput | undefined) ?? '10mm', ctx);
  const flip = Boolean(feature.params.flip);
  const rawDist = feature.params.distance !== undefined ? Number(feature.params.distance) : undefined;
  const totalLen = pathLength3d(path.points, Boolean(path.closed));
  const lengthLimit =
    rawDist !== undefined && Number.isFinite(rawDist) && rawDist < 0.999 && totalLen > 1e-4
      ? Math.max(0.01, Math.min(1, rawDist)) * totalLen
      : feature.params.length !== undefined
        ? lengthMm(feature.params.length as ExpressionInput, ctx)
        : undefined;
  const section = (feature.params.section as PipeSection | undefined) ?? 'circular';
  const hollow = Boolean(feature.params.hollow);
  const wallThickness = hollow
    ? lengthMm((feature.params.wallThickness as ExpressionInput | undefined) ?? '2mm', ctx)
    : 0;

  if (!(sectionSize > 0)) throw new Error('Pipe section size must be greater than zero.');
  if (lengthLimit !== undefined && !(lengthLimit > 0)) {
    throw new Error('Pipe length must be greater than zero.');
  }
  if (hollow && (!(wallThickness > 0) || wallThickness * 2 >= sectionSize * 0.96)) {
    throw new Error('Wall thickness must be greater than 0 and less than half the section size.');
  }

  const operation = (feature.params.operation as PrimitiveOperation | undefined) ?? 'new_body';
  const segments = flip ? reversePipeSegments(path.segments) : path.segments;
  const built = adapter.createPipe(
    feature.id,
    segments,
    sectionSize,
    section,
    hollow,
    wallThickness,
    lengthLimit,
    0,
  );
  const pipeTool = built.shape;

  const requested =
    typeof feature.params.body === 'string' && feature.params.body
      ? feature.params.body
      : path.bodyId ?? '';
  const hostIndex = bodies.findIndex((b) => b.bodyId === requested);
  const next = bodies.slice();
  const touched: string[] = [];

  if (operation === 'cut') {
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, pipeTool)) continue;
      const cut = adapter.cut(next[i].shape, pipeTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: cut,
        nameTable: adapter.index(cut),
      };
      touched.push(next[i].bodyId);
    }
    if (touched.length === 0) {
      if (hostIndex >= 0) {
        const cut = adapter.cut(next[hostIndex].shape, pipeTool);
        next[hostIndex] = {
          bodyId: next[hostIndex].bodyId,
          shape: cut,
          nameTable: adapter.index(cut),
        };
        touched.push(next[hostIndex].bodyId);
      } else {
        throw new Error('Cut does not intersect any body.');
      }
    }
    return { kind: 'solid', bodies: next, touched };
  }

  if (operation === 'intersect') {
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, pipeTool)) continue;
      const common = adapter.intersect(next[i].shape, pipeTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: common,
        nameTable: adapter.index(common),
      };
      touched.push(next[i].bodyId);
    }
    if (touched.length === 0) {
      throw new Error('Intersect does not overlap any body.');
    }
    return { kind: 'solid', bodies: next, touched };
  }

  if (operation === 'join') {
    if (hostIndex >= 0) {
      const joined = adapter.joinTouching(next[hostIndex].shape, pipeTool);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: joined,
        nameTable: adapter.index(joined),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId] };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, pipeTool)) continue;
      const joined = adapter.joinTouching(next[i].shape, pipeTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: joined,
        nameTable: adapter.index(joined),
      };
      return { kind: 'solid', bodies: next, touched: [next[i].bodyId] };
    }
  }

  const bodyId = requested && operation !== 'new_body' ? requested : `body_${feature.id}`;
  const added = next.filter((body) => body.bodyId !== bodyId);
  added.push({
    bodyId,
    shape: pipeTool,
    nameTable: built.nameTable,
  });
  return { kind: 'solid', bodies: added, touched: [bodyId] };
});
