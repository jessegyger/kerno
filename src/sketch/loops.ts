/**
 * Closed regions of a sketch.
 * A line shared by two regions belongs to both. Nested regions stay separate:
 * the pointer hits the smallest one that contains it.
 */
import type { DocumentModel, FeatureNode } from '../core/document/types';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { arcPolygonPoints, fitArc } from './arc';
import { circlePolygonPoints } from './circle';
import { ellipsePolygonPoints } from './ellipse';
import { lineUv, readSketch } from './model';
import { playheadLimit, sketchSuppressedAtPlayhead } from './visibility';
import { sampleSplinePoints } from './spline';
import { coplanarKey, samePlacement, SketchPlacement } from './placement';
import { classifyTextContours } from './text';
import type { PlaneId } from './store';
import { fromPlaneUv, toPlaneUv } from '../viewport/planes';

export interface SketchLoop {
  key: string;
  sketchId: string;
  /** Every sketch that contributed an edge, including a face outline. */
  sketchIds: string[];
  plane: PlaneId;
  placement: SketchPlacement | null;
  /** Line ids in walk order. */
  lineIds: string[];
  /** Plane coordinates, millimeters. The first point is not repeated. */
  uv: [number, number][];
  /**
   * Line id of the edge that leaves each point of `uv`.
   * A face outline id is a solid edge that closes the loop.
   */
  edgeIds?: string[];
  /** Inner boundaries. The region is the outside of these and the inside of `uv`. */
  holes: [number, number][][];
  /** Curve id for each nested hole when a single sketch entity (e.g. circle) forms it. */
  holeLineIds?: (string | undefined)[];
}

const WELD = 0.02;

/** Edge id `documentLoops` gives one side of a sketch outline. The extrude stores these, not the points. */
export function outlineEdgeId(sketchId: string, loopIndex: number, point: number): string {
  return `face:${sketchId}:${loopIndex}:${point}`;
}

export function outlineEdgeIds(sketchId: string, loopIndex: number, pointCount: number): string[] {
  return Array.from({ length: pointCount }, (_, point) => outlineEdgeId(sketchId, loopIndex, point));
}

/** A sketch whose only geometry is a face border. Regen rebuilds the polygon from this outline. */
export function outlineSketchFeature(
  id: string,
  outline: [number, number][][],
  plane: PlaneId,
  placement?: SketchPlacement | null,
  host?: import('./model').SketchHost | null,
): FeatureNode {
  return {
    id,
    type: 'sketch',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: {
      plane,
      lines: [],
      ...(placement ? { placement } : {}),
      outline,
    },
    refs: host ? { host } : {},
  };
}

/** Profile fields an extrude keeps: which outline edges, and the frame of that sketch. */
export function outlineProfileRef(
  sketchId: string,
  loopIndex: number,
  pointCount: number,
  plane: PlaneId,
  placement?: SketchPlacement | null,
) {
  return {
    sketch: sketchId,
    lines: outlineEdgeIds(sketchId, loopIndex, pointCount),
    plane,
    ...(placement ? { placement } : {}),
  };
}

interface Seg {
  sketchId: string;
  lineId: string;
  a: [number, number];
  b: [number, number];
  /** Face-border identity. One id for the host face, not one id per outline point. */
  boundaryId?: string;
  /** True when vertex `a` is an interior tessellation sample of a curve (not a true corner/endpoint). */
  aInterior?: boolean;
  /** True when vertex `b` is an interior tessellation sample of a curve (not a true corner/endpoint). */
  bInterior?: boolean;
}

interface DeferredArc {
  sketchId: string;
  lineId: string;
  start: [number, number];
  end: [number, number];
  mid: [number, number];
  boundaryId?: string;
}

interface CircleCandidate {
  sketchId: string;
  lineId: string;
  center: [number, number];
  radius: number;
  uv: [number, number][];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  boundaryId?: string;
}

interface PolyStats {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  area: number;
}

const polyStatsCache = new WeakMap<[number, number][], PolyStats>();

function polyStats(poly: [number, number][]): PolyStats {
  const cached = polyStatsCache.get(poly);
  if (cached) return cached;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let twice = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (a[0] < minX) minX = a[0];
    if (a[0] > maxX) maxX = a[0];
    if (a[1] < minY) minY = a[1];
    if (a[1] > maxY) maxY = a[1];
    twice += a[0] * b[1] - b[0] * a[1];
  }
  const stats = { minX, minY, maxX, maxY, area: Math.abs(twice) / 2 };
  polyStatsCache.set(poly, stats);
  return stats;
}

/** Walk order, rotated so the lowest entity id is the start. Consecutive repeats collapse. */
export function boundaryCycle(ids: readonly string[]): string {
  const kept: string[] = [];
  for (const id of ids) {
    if (!id) continue;
    if (kept.length > 0 && kept[kept.length - 1] === id) continue;
    kept.push(id);
  }
  if (kept.length > 1 && kept[0] === kept[kept.length - 1]) kept.pop();
  if (kept.length === 0) return '';
  let start = 0;
  for (let i = 1; i < kept.length; i += 1) {
    if (kept[i] < kept[start]) start = i;
  }
  return [...kept.slice(start), ...kept.slice(0, start)].join(',');
}

const textContoursCache = new WeakMap<readonly [number, number][][], ReturnType<typeof classifyTextContours>>();

function cachedClassifyTextContours(contours: [number, number][][]): ReturnType<typeof classifyTextContours> {
  let res = textContoursCache.get(contours);
  if (!res) {
    res = classifyTextContours(contours);
    textContoursCache.set(contours, res);
  }
  return res;
}

interface CachedGroupLoops {
  features: FeatureNode[];
  paramsRef: unknown;
  loops: SketchLoop[];
}

const groupLoopsCache: CachedGroupLoops[] = [];
const MAX_GROUP_LOOPS_CACHE = 64;

function lookupGroupLoops(features: FeatureNode[], paramsRef: unknown): SketchLoop[] | null {
  for (let i = groupLoopsCache.length - 1; i >= 0; i--) {
    const entry = groupLoopsCache[i];
    if (entry.paramsRef !== paramsRef || entry.features.length !== features.length) continue;
    let same = true;
    for (let j = 0; j < features.length; j++) {
      if (entry.features[j] !== features[j]) {
        same = false;
        break;
      }
    }
    if (same) return entry.loops;
  }
  return null;
}

function storeGroupLoops(features: FeatureNode[], paramsRef: unknown, loops: SketchLoop[]): void {
  if (groupLoopsCache.length >= MAX_GROUP_LOOPS_CACHE) groupLoopsCache.shift();
  groupLoopsCache.push({ features, paramsRef, loops });
}

export function documentLoops(doc: DocumentModel, includeHidden = false): SketchLoop[] {
  const limit = playheadLimit(doc);
  const ctx = parameterContext(doc);
  // First bucket active sketch features by coplanar plane key so unchanged coplanar groups
  // hit the cache in O(1) without re-sampling splines or re-running planar face walking.
  const featureBuckets = new Map<
    string,
    {
      plane: PlaneId;
      placement: SketchPlacement | null;
      items: { feature: FeatureNode; sketch: NonNullable<ReturnType<typeof readSketch>> }[];
    }
  >();
  for (let i = 0; i < limit; i++) {
    const feature = doc.features[i];
    if (!feature || feature.suppressed) continue;
    if (!includeHidden && sketchSuppressedAtPlayhead(doc, i)) continue;
    const sketch = readSketch(feature);
    if (!sketch) continue;
    const key = coplanarKey(sketch.plane, sketch.placement);
    let bucket = featureBuckets.get(key);
    if (!bucket) {
      bucket = { plane: sketch.plane, placement: sketch.placement, items: [] };
      featureBuckets.set(key, bucket);
    }
    bucket.items.push({ feature, sketch });
  }

  const loops: SketchLoop[] = [];
  for (const bucket of featureBuckets.values()) {
    const bucketFeatures = bucket.items.map((it) => it.feature);
    const cached = lookupGroupLoops(bucketFeatures, doc.parameters);
    if (cached) {
      loops.push(...cached);
      continue;
    }
    const group = {
      plane: bucket.plane,
      placement: bucket.placement,
      segs: [] as Seg[],
      circles: [] as CircleCandidate[],
      arcs: [] as DeferredArc[],
      endpoints: [] as [number, number][],
    };
    for (const { sketch } of bucket.items) {
    const sameFrame = samePlacement(sketch.placement, group.placement);
    const into = (uv: [number, number]) => rebaseUv(uv, sketch.plane, sketch.placement, group.placement);
    for (const line of sketch.lines) {
      if (line.construction || sketch.entities[line.id]?.construction) continue;
      try {
        const uv = lineUv(line, ctx);
        const a = into(uv.start);
        const b = into(uv.end);
        group.segs.push({
          sketchId: sketch.id,
          lineId: line.id,
          a,
          b,
        });
        group.endpoints.push(a, b);
      } catch {
        // A bad expression does not close a region.
      }
    }
    const hasEditedOutlineState = Boolean(
      sketch.outlineState &&
        (sketch.outlineState.dimensions.length > 0 ||
          sketch.outlineState.fillets.length > 0 ||
          sketch.outlineState.chamfers.length > 0 ||
          sketch.outlineState.offsets.length > 0),
    );
    const useExactOutlineCurves = Boolean(
      !hasEditedOutlineState && sketch.outlineCurves && sketch.outlineCurves.length > 0,
    );
    if (useExactOutlineCurves) {
      sketch.outlineCurves!.forEach((curveLoop, loopIndex) => {
        const boundaryId = sketch.host
          ? `host:${sketch.host.body}:${sketch.host.name}`
          : `face:${sketch.id}:${loopIndex}`;
        curveLoop.forEach((curve, curveIndex) => {
          const lineId = outlineEdgeId(sketch.id, loopIndex, curveIndex);
          if (curve.kind === 'line') {
            const a = into(curve.a);
            const b = into(curve.b);
            group.segs.push({
              sketchId: sketch.id,
              lineId,
              a,
              b,
              boundaryId,
            });
            group.endpoints.push(a, b);
          } else if (curve.kind === 'circle') {
            const r = curve.radius;
            if (!(r > 1e-6)) return;
            const poly = circlePolygonPoints(curve.center, r, 64);
            const uv = sameFrame ? poly : poly.map(into);
            const center = sameFrame ? curve.center : into(curve.center);
            if (!sameFrame && signedArea(uv) < 0) uv.reverse();
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            for (const p of uv) {
              if (p[0] < minX) minX = p[0];
              if (p[0] > maxX) maxX = p[0];
              if (p[1] < minY) minY = p[1];
              if (p[1] > maxY) maxY = p[1];
            }
            group.circles.push({
              sketchId: sketch.id,
              lineId,
              center,
              radius: r,
              uv,
              minX,
              minY,
              maxX,
              maxY,
              boundaryId,
            });
          } else if (curve.kind === 'arc') {
            const start = into(curve.start);
            const end = into(curve.end);
            const mid = into(curve.mid);
            group.arcs.push({
              sketchId: sketch.id,
              lineId,
              start,
              end,
              mid,
              boundaryId,
            });
            group.endpoints.push(start, end);
          } else if (curve.kind === 'polyline' && curve.points.length >= 2) {
            const pts = curve.points.map(into);
            const count = curve.closed ? pts.length : pts.length - 1;
            if (!curve.closed) {
              group.endpoints.push(pts[0]!, pts[pts.length - 1]!);
            }
            for (let k = 0; k < count; k += 1) {
              const a = pts[k]!;
              const b = pts[(k + 1) % pts.length]!;
              group.segs.push({
                sketchId: sketch.id,
                lineId,
                a,
                b,
                boundaryId,
                aInterior: Boolean(curve.closed) || k > 0,
                bInterior: Boolean(curve.closed) || k + 1 < count,
              });
            }
          }
        });
      });
    } else {
      sketch.outline.forEach((loop, loopIndex) => {
        const boundaryId = sketch.host
          ? `host:${sketch.host.body}:${sketch.host.name}`
          : `face:${sketch.id}:${loopIndex}`;
        for (let point = 0; point < loop.length; point += 1) {
          const a = into(loop[point]);
          const b = into(loop[(point + 1) % loop.length]);
          group.segs.push({
            sketchId: sketch.id,
            lineId: outlineEdgeId(sketch.id, loopIndex, point),
            a,
            b,
            boundaryId,
          });
          group.endpoints.push(a);
        }
      });
    }
    for (const circle of sketch.circles) {
      if (circle.construction || sketch.entities[circle.id]?.construction) continue;
      try {
        const r = lengthMm(circle.radius, ctx);
        if (r <= 0) continue;
        const poly = circlePolygonPoints(circle.center, r, 64);
        const uv = sameFrame ? poly : poly.map(into);
        const center = sameFrame ? circle.center : into(circle.center);
        if (!sameFrame && signedArea(uv) < 0) uv.reverse();
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const p of uv) {
          if (p[0] < minX) minX = p[0];
          if (p[0] > maxX) maxX = p[0];
          if (p[1] < minY) minY = p[1];
          if (p[1] > maxY) maxY = p[1];
        }
        group.circles.push({
          sketchId: sketch.id,
          lineId: circle.id,
          center,
          radius: r,
          uv,
          minX,
          minY,
          maxX,
          maxY,
        });
      } catch {}
    }
    for (const ellipse of sketch.ellipses) {
      if (ellipse.construction || sketch.entities[ellipse.id]?.construction) continue;
      try {
        const poly = ellipsePolygonPoints(ellipse.start, ellipse.end, lengthMm(ellipse.minor, ctx), 64);
        if (poly.length < 3) continue;
        for (let point = 0; point < poly.length; point += 1) {
          const a = into(poly[point]);
          const b = into(poly[(point + 1) % poly.length]);
          group.segs.push({
            sketchId: sketch.id,
            lineId: ellipse.id,
            a,
            b,
            aInterior: true,
            bInterior: true,
          });
        }
      } catch {}
    }
    for (const arc of sketch.arcs) {
      if (arc.construction || sketch.entities[arc.id]?.construction) continue;
      const start = into(arc.start);
      const end = into(arc.end);
      const mid = into(arc.mid);
      group.arcs.push({
        sketchId: sketch.id,
        lineId: arc.id,
        start,
        end,
        mid,
      });
      group.endpoints.push(start, end);
    }
    for (const spline of sketch.splines) {
      if (spline.construction || sketch.entities[spline.id]?.construction) continue;
      if (spline.points.length < (spline.closed ? 3 : 2)) continue;
      try {
        const spanCount = Math.max(1, spline.closed ? spline.points.length : spline.points.length - 1);
        const stepsPerSpan = Math.max(2, Math.min(16, Math.floor(160 / spanCount)));
        const poly = sampleSplinePoints(spline.points, Boolean(spline.closed), stepsPerSpan, spline.handles);
        if (!spline.closed && poly.length >= 2) {
          group.endpoints.push(into(poly[0]), into(poly[poly.length - 1]));
        }
        for (let point = 0; point < poly.length - 1; point += 1) {
          const a = into(poly[point]);
          const b = into(poly[point + 1]);
          group.segs.push({
            sketchId: sketch.id,
            lineId: spline.id,
            a,
            b,
            aInterior: Boolean(spline.closed) || point > 0,
            bInterior: Boolean(spline.closed) || point + 1 < poly.length - 1,
          });
        }
      } catch {}
    }
    }
    const straightSegs = group.segs.slice();
    let minExplicitLen = Infinity;
    for (const seg of straightSegs) {
      if (seg.aInterior || seg.bInterior) continue;
      const len = Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]);
      if (len > 1e-5 && len < minExplicitLen) minExplicitLen = len;
    }
    const weldTol = minExplicitLen < WELD ? Math.max(1e-4, minExplicitLen * 0.25) : WELD;
    for (const arc of group.arcs) {
      emitSplitArcSegments(arc, group.endpoints, straightSegs, group.segs, weldTol, group.circles);
    }
    const groupLoops = closedLoopsFromGroup(
      group.plane,
      group.segs,
      group.circles,
      group.placement,
      group.endpoints,
      straightSegs,
      group.arcs,
      weldTol,
    );
    storeGroupLoops(bucketFeatures, doc.parameters, groupLoops);
    loops.push(...groupLoops);
  }
  for (let i = 0; i < limit; i++) {
    const feature = doc.features[i];
    if (!feature || feature.suppressed || feature.type !== 'sketch') continue;
    if (!includeHidden && sketchSuppressedAtPlayhead(doc, i)) continue;
    const sketch = readSketch(feature);
    if (!sketch || !sketch.texts || sketch.texts.length === 0) continue;
    for (const text of sketch.texts) {
      if (text.construction) continue;
      const regions = cachedClassifyTextContours(text.contours);
      regions.forEach((region, index) => {
        loops.push({
          key: `text:${sketch.id}:${text.id}:${index}`,
          sketchId: sketch.id,
          sketchIds: [sketch.id],
          plane: sketch.plane,
          placement: sketch.placement,
          lineIds: [text.id],
          uv: region.uv,
          holes: region.holes,
        });
      });
    }
  }
  return loops;
}

/** Move a point from one frame on this plane into another. Same-frame points stay put. */
function rebaseUv(
  uv: [number, number],
  plane: PlaneId,
  from: SketchPlacement | null,
  to: SketchPlacement | null,
): [number, number] {
  if (samePlacement(from, to)) return uv;
  const world = fromPlaneUv(uv, plane, from);
  return toPlaneUv(world, plane, to);
}

export function loopAt(
  loops: SketchLoop[],
  plane: PlaneId,
  uv: [number, number],
  placement?: SketchPlacement | null,
): SketchLoop | null {
  let best: SketchLoop | null = null;
  let bestArea = Infinity;
  for (const loop of loops) {
    if (loop.plane !== plane || !samePlacement(loop.placement, placement) || !pointInRegion(uv, loop)) continue;
    const area =
      polyStats(loop.uv).area - loop.holes.reduce((sum, hole) => sum + polyStats(hole).area, 0);
    if (area < bestArea) {
      best = loop;
      bestArea = area;
    }
  }
  return best;
}

export function pointInPolygon(p: [number, number], poly: [number, number][]): boolean {
  if (poly.length < 3) return false;
  const stats = polyStats(poly);
  if (p[0] < stats.minX - WELD || p[0] > stats.maxX + WELD || p[1] < stats.minY - WELD || p[1] > stats.maxY + WELD) {
    return false;
  }
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const hit = a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1] + 0) + a[0];
    if (Math.hypot(p[0] - a[0], p[1] - a[1]) <= WELD) return true;
    if (pointOnSegment(p, a, b) != null && distanceToSegment(p, a, b) <= WELD) return true;
    if (hit) inside = !inside;
  }
  return inside;
}

export function pointInRegion(p: [number, number], loop: Pick<SketchLoop, 'uv' | 'holes'>): boolean {
  if (!pointInPolygon(p, loop.uv)) return false;
  return !loop.holes.some((hole) => pointInPolygon(p, hole));
}

/**
 * Even-odd nesting depth for each loop in a sketch (0 = outermost region, 1 = hole interior,
 * 2 = island inside a hole, etc.). Two adjacent side-by-side regions both get depth 0 because
 * neither contains every vertex of the other.
 */
export function loopNestingDepths(loops: readonly Pick<SketchLoop, 'uv'>[]): number[] {
  const areas = loops.map((loop) => polyStats(loop.uv).area);
  return loops.map((inner, i) => {
    if (inner.uv.length < 3) return 0;
    let depth = 0;
    for (let j = 0; j < loops.length; j += 1) {
      if (i === j) continue;
      const outer = loops[j];
      if (outer.uv.length < 3 || areas[j] <= areas[i] + 1e-3) continue;
      if (inner.uv.every((p) => pointInPolygon(p, outer.uv))) {
        depth += 1;
      }
    }
    return depth;
  });
}

function closedLoopsFromGroup(
  plane: PlaneId,
  segs: Seg[],
  circles: CircleCandidate[],
  placement: SketchPlacement | null,
  endpoints: readonly [number, number][] = [],
  straightSegs: readonly Seg[] = segs,
  arcs: readonly DeferredArc[] = [],
  weldTol = WELD,
): SketchLoop[] {
  if (circles.length === 0) {
    return closedLoops(plane, segs, placement, weldTol);
  }
  const n = circles.length;
  const disjoint = new Uint8Array(n);
  disjoint.fill(1);
  for (let i = 0; i < n; i++) {
    const c = circles[i];
    if (c.radius <= 0.25 || polyStats(c.uv).area <= 0.05) {
      disjoint[i] = 0;
    }
  }
  const padCircle = WELD * 2;
  for (let i = 0; i < n; i++) {
    const ci = circles[i];
    for (let j = i + 1; j < n; j++) {
      const cj = circles[j];
      if (
        ci.maxX + padCircle < cj.minX ||
        ci.minX - padCircle > cj.maxX ||
        ci.maxY + padCircle < cj.minY ||
        ci.minY - padCircle > cj.maxY
      ) {
        continue;
      }
      const d = Math.hypot(ci.center[0] - cj.center[0], ci.center[1] - cj.center[1]);
      const tol = padCircle + 0.002 * Math.max(ci.radius, cj.radius);
      if (d <= ci.radius + cj.radius + tol && d >= Math.abs(ci.radius - cj.radius) - tol) {
        disjoint[i] = 0;
        disjoint[j] = 0;
      }
    }
  }
  if (segs.length > 0) {
    const segMinX = new Float64Array(segs.length);
    const segMinY = new Float64Array(segs.length);
    const segMaxX = new Float64Array(segs.length);
    const segMaxY = new Float64Array(segs.length);
    for (let s = 0; s < segs.length; s++) {
      const { a, b } = segs[s];
      segMinX[s] = a[0] < b[0] ? a[0] : b[0];
      segMaxX[s] = a[0] > b[0] ? a[0] : b[0];
      segMinY[s] = a[1] < b[1] ? a[1] : b[1];
      segMaxY[s] = a[1] > b[1] ? a[1] : b[1];
    }
    for (let i = 0; i < n; i++) {
      if (!disjoint[i]) continue;
      const ci = circles[i];
      const cMinX = ci.minX - WELD;
      const cMaxX = ci.maxX + WELD;
      const cMinY = ci.minY - WELD;
      const cMaxY = ci.maxY + WELD;
      const rLimit = ci.radius + WELD;
      const rInner = ci.radius * 0.998 - WELD;
      for (let s = 0; s < segs.length; s++) {
        if (segMaxX[s] < cMinX || segMinX[s] > cMaxX || segMaxY[s] < cMinY || segMinY[s] > cMaxY) {
          continue;
        }
        const seg = segs[s];
        if (distanceToSegment(ci.center, seg.a, seg.b) <= rLimit) {
          const da = Math.hypot(seg.a[0] - ci.center[0], seg.a[1] - ci.center[1]);
          const db = Math.hypot(seg.b[0] - ci.center[0], seg.b[1] - ci.center[1]);
          if (Math.max(da, db) >= rInner) {
            disjoint[i] = 0;
            break;
          }
        }
      }
    }
  }

  let hasNonDisjoint = false;
  for (let i = 0; i < n; i++) {
    if (!disjoint[i]) {
      hasNonDisjoint = true;
      break;
    }
  }
  const combinedSegs = hasNonDisjoint ? segs.slice() : segs;
  const usedKeys = new Set<string>();
  const fastLoops: SketchLoop[] = [];
  for (let i = 0; i < n; i++) {
    const c = circles[i];
    if (!disjoint[i]) {
      emitSplitCircleSegments(c, endpoints, straightSegs, combinedSegs, arcs);
    } else {
      let key = `${c.sketchId}|${c.boundaryId ?? c.lineId}`;
      if (usedKeys.has(key)) {
        let suffix = 2;
        while (usedKeys.has(`${key}~${suffix}`)) suffix += 1;
        key = `${key}~${suffix}`;
      }
      usedKeys.add(key);
      fastLoops.push({
        key,
        sketchId: c.sketchId,
        sketchIds: [c.sketchId],
        plane,
        placement,
        lineIds: [c.lineId],
        uv: c.uv,
        edgeIds: Array(c.uv.length).fill(c.lineId),
        holes: [],
      });
    }
  }
  const generalLoops = closedLoopsRaw(plane, combinedSegs, placement, usedKeys, weldTol);
  if (fastLoops.length === 0) return nestHoles(generalLoops);
  if (generalLoops.length === 0) return nestHoles(fastLoops);
  return nestHoles([...generalLoops, ...fastLoops]);
}

export function closedLoops(
  plane: PlaneId,
  segments: Seg[],
  placement: SketchPlacement | null = null,
  weldTol = WELD,
): SketchLoop[] {
  return nestHoles(closedLoopsRaw(plane, segments, placement, new Set<string>(), weldTol));
}

function circleCircleIntersections(
  c1: readonly [number, number],
  r1: number,
  c2: readonly [number, number],
  r2: number,
): [number, number][] {
  const dx = c2[0] - c1[0];
  const dy = c2[1] - c1[1];
  const d = Math.hypot(dx, dy);
  if (!(d > 1e-6)) return [];
  if (d > r1 + r2 + 1e-4 || d < Math.abs(r1 - r2) - 1e-4) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const hSq = r1 * r1 - a * a;
  if (hSq < -1e-4) return [];
  const px = c1[0] + (a * dx) / d;
  const py = c1[1] + (a * dy) / d;
  if (hSq <= 1e-10) return [[px, py]];
  const h = Math.sqrt(hSq);
  const rx = (-dy * h) / d;
  const ry = (dx * h) / d;
  return [
    [px + rx, py + ry],
    [px - rx, py - ry],
  ];
}

function pointOnArcSpan(
  pt: readonly [number, number],
  fitted: { center: [number, number]; startAng: number; endAng: number },
): boolean {
  const sweep = fitted.endAng - fitted.startAng;
  let ang = Math.atan2(pt[1] - fitted.center[1], pt[0] - fitted.center[0]);
  if (sweep > 0) {
    while (ang < fitted.startAng - 1e-4) ang += Math.PI * 2;
    while (ang > fitted.startAng + Math.PI * 2) ang -= Math.PI * 2;
    return ang >= fitted.startAng - 1e-4 && ang <= fitted.endAng + 1e-4;
  }
  while (ang > fitted.startAng + 1e-4) ang -= Math.PI * 2;
  while (ang < fitted.startAng - Math.PI * 2) ang += Math.PI * 2;
  return ang <= fitted.startAng + 1e-4 && ang >= fitted.endAng - 1e-4;
}

function emitSplitCircleSegments(
  circle: CircleCandidate,
  endpoints: readonly [number, number][],
  straightSegs: readonly Seg[],
  outSegs: Seg[],
  arcs: readonly DeferredArc[] = [],
): void {
  const twoPi = Math.PI * 2;
  // Precompute co-circular arcs that already cover part of this circle so we never emit
  // duplicate chords with a different tessellation density on the exact same arc span.
  const overlappingArcs: Array<{ startAng: number; sweep: number }> = [];
  for (const arc of arcs) {
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (!fitted) continue;
    if (
      Math.hypot(fitted.center[0] - circle.center[0], fitted.center[1] - circle.center[1]) <= 0.01 &&
      Math.abs(fitted.radius - circle.radius) <= 0.01
    ) {
      const lo = Math.min(fitted.startAng, fitted.endAng);
      const sweep = Math.abs(fitted.endAng - fitted.startAng);
      const ccwStart = ((lo % twoPi) + twoPi) % twoPi;
      overlappingArcs.push({ startAng: ccwStart, sweep });
    }
  }
  const coveredByArc = (ang: number): boolean => {
    const a = ((ang % twoPi) + twoPi) % twoPi;
    for (const oa of overlappingArcs) {
      const rel = ((a - oa.startAng) % twoPi + twoPi) % twoPi;
      if (rel > 1e-3 && rel < oa.sweep - 1e-3) return true;
    }
    return false;
  };
  const rawSplits: { ang: number; pt: [number, number] }[] = [];
  const addSplit = (pt: [number, number]) => {
    const ang = ((Math.atan2(pt[1] - circle.center[1], pt[0] - circle.center[0]) % twoPi) + twoPi) % twoPi;
    rawSplits.push({ ang, pt });
  };
  for (const pt of endpoints) {
    if (Math.abs(Math.hypot(pt[0] - circle.center[0], pt[1] - circle.center[1]) - circle.radius) <= 0.01) {
      addSplit(pt);
    }
  }
  const [cx, cy] = circle.center;
  const r = circle.radius;
  for (const seg of straightSegs) {
    if (seg.aInterior || seg.bInterior) continue;
    const dx = seg.b[0] - seg.a[0];
    const dy = seg.b[1] - seg.a[1];
    const lenSq = dx * dx + dy * dy;
    if (!(lenSq > 1e-8)) continue;
    const fx = seg.a[0] - cx;
    const fy = seg.a[1] - cy;
    const tClose = Math.max(0, Math.min(1, -(fx * dx + fy * dy) / lenSq));
    const closeX = seg.a[0] + tClose * dx;
    const closeY = seg.a[1] + tClose * dy;
    const closeDist = Math.hypot(closeX - cx, closeY - cy);
    if (Math.abs(closeDist - r) <= 0.01) {
      addSplit([closeX, closeY]);
      continue;
    }
    if (closeDist < r) {
      const bCoef = 2 * (fx * dx + fy * dy);
      const cCoef = fx * fx + fy * fy - r * r;
      const disc = bCoef * bCoef - 4 * lenSq * cCoef;
      if (disc >= 0) {
        const s = Math.sqrt(disc);
        for (const tRaw of [(-bCoef - s) / (2 * lenSq), (-bCoef + s) / (2 * lenSq)]) {
          if (tRaw >= -1e-4 && tRaw <= 1 + 1e-4) {
            const t = Math.max(0, Math.min(1, tRaw));
            addSplit([seg.a[0] + t * dx, seg.a[1] + t * dy]);
          }
        }
      }
    }
  }
  for (const arc of arcs) {
    if (arc.sketchId !== circle.sketchId) continue;
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (!fitted) continue;
    if (
      Math.hypot(fitted.center[0] - cx, fitted.center[1] - cy) <= 0.01 &&
      Math.abs(fitted.radius - r) <= 0.01
    ) {
      continue;
    }
    for (const pt of circleCircleIntersections(circle.center, r, fitted.center, fitted.radius)) {
      if (pointOnArcSpan(pt, fitted)) addSplit(pt);
    }
  }
  rawSplits.sort((a, b) => a.ang - b.ang);
  const splits: { ang: number; pt: [number, number] }[] = [];
  for (const s of rawSplits) {
    if (splits.length === 0 || s.ang - splits[splits.length - 1].ang > 1e-4) {
      splits.push(s);
    }
  }
  if (splits.length > 1 && twoPi - splits[splits.length - 1].ang + splits[0].ang <= 1e-4) {
    splits.pop();
  }

  if (splits.length === 0) {
    for (let point = 0; point < circle.uv.length; point += 1) {
      outSegs.push({
        sketchId: circle.sketchId,
        lineId: circle.lineId,
        a: circle.uv[point],
        b: circle.uv[(point + 1) % circle.uv.length],
        ...(circle.boundaryId ? { boundaryId: circle.boundaryId } : {}),
        aInterior: true,
        bInterior: true,
      });
    }
    return;
  }

  for (let k = 0; k < splits.length; k += 1) {
    const cur = splits[k];
    const next = splits[(k + 1) % splits.length];
    const dAng = splits.length === 1 ? twoPi : (next.ang - cur.ang + twoPi) % twoPi;
    if (dAng <= 1e-4) continue;
    if (coveredByArc(cur.ang + dAng * 0.5)) continue;
    const steps = Math.max(4, Math.ceil((dAng / twoPi) * 64));
    let prev = cur.pt;
    for (let j = 1; j <= steps; j += 1) {
      const pt: [number, number] =
        j === steps
          ? next.pt
          : [
              circle.center[0] + Math.cos(cur.ang + (dAng * j) / steps) * circle.radius,
              circle.center[1] + Math.sin(cur.ang + (dAng * j) / steps) * circle.radius,
            ];
      outSegs.push({
        sketchId: circle.sketchId,
        lineId: circle.lineId,
        a: prev,
        b: pt,
        ...(circle.boundaryId ? { boundaryId: circle.boundaryId } : {}),
        aInterior: j - 1 > 0,
        bInterior: j < steps,
      });
      prev = pt;
    }
  }
}

function emitSplitArcSegments(
  arc: DeferredArc,
  endpoints: readonly [number, number][],
  straightSegs: readonly Seg[],
  outSegs: Seg[],
  weldTol = WELD,
  circles: readonly CircleCandidate[] = [],
): void {
  const pushPoly = (poly: [number, number][]) => {
    for (let point = 0; point < poly.length - 1; point += 1) {
      outSegs.push({
        sketchId: arc.sketchId,
        lineId: arc.lineId,
        a: poly[point],
        b: poly[point + 1],
        ...(arc.boundaryId ? { boundaryId: arc.boundaryId } : {}),
        aInterior: point > 0,
        bInterior: point + 1 < poly.length - 1,
      });
    }
  };

  try {
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (!fitted) {
      pushPoly(arcPolygonPoints(arc.start, arc.end, arc.mid, 48));
      return;
    }
    const { center, radius, startAng, endAng } = fitted;
    const sweep = endAng - startAng;
    const maxSagitta = Math.max(1e-4, weldTol * 0.25);
    const arcSegs =
      weldTol < WELD && radius > maxSagitta
        ? Math.min(2048, Math.max(48, Math.ceil((Math.PI * 2) / (2 * Math.sqrt((2 * maxSagitta) / radius)))))
        : 48;
    const splits: { ang: number; pt: [number, number] }[] = [];
    const tryAddSplit = (pt: [number, number]) => {
      if (
        Math.hypot(pt[0] - arc.start[0], pt[1] - arc.start[1]) <= 1e-3 ||
        Math.hypot(pt[0] - arc.end[0], pt[1] - arc.end[1]) <= 1e-3
      ) {
        return;
      }
      let ang = Math.atan2(pt[1] - center[1], pt[0] - center[0]);
      if (sweep > 0) {
        while (ang < startAng - 1e-6) ang += Math.PI * 2;
        while (ang > startAng + Math.PI * 2) ang -= Math.PI * 2;
        if (ang <= startAng + 1e-3 || ang >= endAng - 1e-3) return;
      } else {
        while (ang > startAng + 1e-6) ang -= Math.PI * 2;
        while (ang < startAng - Math.PI * 2) ang += Math.PI * 2;
        if (ang >= startAng - 1e-3 || ang <= endAng + 1e-3) return;
      }
      splits.push({ ang, pt });
    };
    const arcEndpointTol = Math.min(0.01, weldTol);
    for (const pt of endpoints) {
      if (Math.abs(Math.hypot(pt[0] - center[0], pt[1] - center[1]) - radius) <= arcEndpointTol) {
        tryAddSplit(pt);
      }
    }
    // Also split at exact analytical line-arc intersections when a straight segment has an
    // endpoint near the arc (within 0.05 mm, e.g. just inside the arc's chord sagitta),
    // radiates from the arc's center, or passes through the arc's center as a same-sketch
    // centerline/diameter divider.
    const [cx, cy] = center;
    const centerTol = Math.max(0.25, radius * 0.05);
    for (const seg of straightSegs) {
      if (seg.aInterior || seg.bInterior) continue;
      const dx = seg.b[0] - seg.a[0];
      const dy = seg.b[1] - seg.a[1];
      const lenSq = dx * dx + dy * dy;
      if (!(lenSq > 1e-8)) continue;
      const fx = seg.a[0] - cx;
      const fy = seg.a[1] - cy;
      const distA = Math.hypot(fx, fy);
      const distB = Math.hypot(seg.b[0] - cx, seg.b[1] - cy);
      const nearArc = Math.abs(distA - radius) <= 0.05 || Math.abs(distB - radius) <= 0.05;
      const fromCenter = distA <= centerTol || distB <= centerTol;
      const tClose = Math.max(0, Math.min(1, -(fx * dx + fy * dy) / lenSq));
      const throughCenter =
        seg.sketchId === arc.sketchId &&
        Math.hypot(fx + tClose * dx, fy + tClose * dy) <= centerTol;
      if (!nearArc && !fromCenter && !throughCenter && !arc.boundaryId) continue;
      const bCoef = 2 * (fx * dx + fy * dy);
      const cCoef = fx * fx + fy * fy - radius * radius;
      const disc = bCoef * bCoef - 4 * lenSq * cCoef;
      if (disc >= 0) {
        const s = Math.sqrt(disc);
        const tTol = nearArc || fromCenter ? 1e-4 : 0;
        for (const tRaw of [(-bCoef - s) / (2 * lenSq), (-bCoef + s) / (2 * lenSq)]) {
          if (tRaw >= -tTol && tRaw <= 1 + tTol) {
            const t = Math.max(0, Math.min(1, tRaw));
            tryAddSplit([seg.a[0] + t * dx, seg.a[1] + t * dy]);
          }
        }
      }
    }
    for (const c of circles) {
      if (c.sketchId !== arc.sketchId) continue;
      if (
        Math.hypot(c.center[0] - cx, c.center[1] - cy) <= 0.01 &&
        Math.abs(c.radius - radius) <= 0.01
      ) {
        continue;
      }
      for (const pt of circleCircleIntersections(center, radius, c.center, c.radius)) {
        tryAddSplit(pt);
      }
    }

    if (splits.length === 0) {
      pushPoly(arcPolygonPoints(arc.start, arc.end, arc.mid, arcSegs));
      return;
    }

    splits.sort((a, b) => (sweep > 0 ? a.ang - b.ang : b.ang - a.ang));
    const unique: { ang: number; pt: [number, number] }[] = [];
    for (const s of splits) {
      if (unique.length === 0 || Math.abs(s.ang - unique[unique.length - 1].ang) > 1e-3) {
        unique.push(s);
      }
    }

    const waypoints: { ang: number; pt: [number, number] }[] = [
      { ang: startAng, pt: arc.start },
      ...unique,
      { ang: endAng, pt: arc.end },
    ];
    for (let k = 0; k < waypoints.length - 1; k += 1) {
      const w0 = waypoints[k];
      const w1 = waypoints[k + 1];
      const midAng = (w0.ang + w1.ang) * 0.5;
      const pMid: [number, number] = [
        center[0] + Math.cos(midAng) * radius,
        center[1] + Math.sin(midAng) * radius,
      ];
      const poly = arcPolygonPoints(w0.pt, w1.pt, pMid, arcSegs);
      if (poly.length >= 2) {
        poly[0] = w0.pt;
        poly[poly.length - 1] = w1.pt;
      }
      pushPoly(poly);
    }
  } catch {}
}

function closedLoopsRaw(
  plane: PlaneId,
  segments: Seg[],
  placement: SketchPlacement | null,
  usedKeys: Set<string>,
  weldTol = WELD,
): SketchLoop[] {
  const pieces = splitSegments(
    segments.filter((seg) => {
      const minLen = seg.aInterior || seg.bInterior ? 1e-4 : weldTol;
      return Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]) > minLen;
    }),
    weldTol,
  );
  if (pieces.length < 3) return [];

  const verts: [number, number][] = [];
  const vertInterior: boolean[] = [];
  const buckets = new Map<string, number[]>();
  const weld = (p: [number, number], isInterior: boolean) => {
    const gx = Math.floor(p[0] / weldTol);
    const gy = Math.floor(p[1] / weldTol);
    let best = -1;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = buckets.get(`${gx + dx}:${gy + dy}`);
        if (!list) continue;
        for (const i of list) {
          const tol = isInterior || vertInterior[i] ? 1e-4 : weldTol;
          if ((best < 0 || i < best) && Math.hypot(verts[i][0] - p[0], verts[i][1] - p[1]) <= tol) {
            best = i;
          }
        }
      }
    }
    if (best >= 0) {
      if (!isInterior) vertInterior[best] = false;
      return best;
    }
    const idx = verts.length;
    verts.push(p);
    vertInterior.push(isInterior);
    const key = `${gx}:${gy}`;
    const list = buckets.get(key);
    if (list) list.push(idx);
    else buckets.set(key, [idx]);
    return idx;
  };

  interface Out {
    to: number;
    lineIds: string[];
    sketchIds: string[];
    boundaryId?: string;
    angle: number;
  }
  const edges: { from: number; to: number; lineIds: string[]; sketchIds: string[]; boundaryId?: string }[] = [];
  const edgeMap = new Map<string, number>();
  for (const seg of pieces) {
    const from = weld(seg.a, Boolean(seg.aInterior));
    const to = weld(seg.b, Boolean(seg.bInterior));
    if (from === to) continue;
    const edgeKey = from < to ? `${from}:${to}` : `${to}:${from}`;
    const foundIdx = edgeMap.get(edgeKey);
    if (foundIdx != null) {
      const found = edges[foundIdx];
      if (!found.lineIds.includes(seg.lineId)) found.lineIds.push(seg.lineId);
      if (!found.sketchIds.includes(seg.sketchId)) found.sketchIds.push(seg.sketchId);
      if (seg.boundaryId && !found.boundaryId) found.boundaryId = seg.boundaryId;
      continue;
    }
    edgeMap.set(edgeKey, edges.length);
    edges.push({ from, to, lineIds: [seg.lineId], sketchIds: [seg.sketchId], boundaryId: seg.boundaryId });
  }
  // Peel off degree-1 dead-end vertices (dangling lines) so they never break closed loops.
  const deg = new Int32Array(verts.length);
  const vertEdges: number[][] = Array.from({ length: verts.length }, () => []);
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    deg[e.from] += 1;
    deg[e.to] += 1;
    vertEdges[e.from].push(ei);
    vertEdges[e.to].push(ei);
  }
  const deadEdge = new Uint8Array(edges.length);
  const peelQueue: number[] = [];
  for (let v = 0; v < verts.length; v++) {
    if (deg[v] === 1) peelQueue.push(v);
  }
  while (peelQueue.length > 0) {
    const v = peelQueue.pop()!;
    if (deg[v] !== 1) continue;
    for (const ei of vertEdges[v]) {
      if (deadEdge[ei]) continue;
      const e = edges[ei];
      deadEdge[ei] = 1;
      deg[e.from] -= 1;
      deg[e.to] -= 1;
      const other = e.from === v ? e.to : e.from;
      if (deg[other] === 1) peelQueue.push(other);
    }
  }

  const adj: Out[][] = Array.from({ length: verts.length }, () => []);
  for (let ei = 0; ei < edges.length; ei++) {
    if (deadEdge[ei]) continue;
    const edge = edges[ei];
    adj[edge.from].push({
      to: edge.to,
      lineIds: edge.lineIds,
      sketchIds: edge.sketchIds,
      boundaryId: edge.boundaryId,
      angle: Math.atan2(verts[edge.to][1] - verts[edge.from][1], verts[edge.to][0] - verts[edge.from][0]),
    });
    adj[edge.to].push({
      to: edge.from,
      lineIds: edge.lineIds,
      sketchIds: edge.sketchIds,
      boundaryId: edge.boundaryId,
      angle: Math.atan2(verts[edge.from][1] - verts[edge.to][1], verts[edge.from][0] - verts[edge.to][0]),
    });
  }
  for (const list of adj) list.sort((a, b) => a.angle - b.angle || a.lineIds[0].localeCompare(b.lineIds[0]));

  const halfId = (from: number, to: number) => `${from}>${to}`;
  const nextOf = (from: number, to: number): Out | null => {
    const list = adj[to];
    const back = list.findIndex((item) => item.to === from);
    if (back < 0 || list.length < 2) return null;
    // Interior stays on the left: the next edge is the one just clockwise of the way back.
    return list[(back - 1 + list.length) % list.length];
  };

  const used = new Set<string>();
  const failed = new Set<string>();
  const loops: SketchLoop[] = [];
  for (let from = 0; from < adj.length; from++) {
    for (const start of adj[from]) {
      const startId = halfId(from, start.to);
      if (used.has(startId) || failed.has(startId)) continue;
      const walk: { from: number; to: number; lineIds: string[]; sketchIds: string[]; boundaryId?: string }[] = [];
      let curFrom = from;
      let cur = start;
      let closed = false;
      for (let guard = 0; guard < edges.length * 2 + 2; guard++) {
        const id = halfId(curFrom, cur.to);
        if (guard > 0 && id === startId) {
          closed = true;
          break;
        }
        walk.push({ from: curFrom, to: cur.to, lineIds: cur.lineIds, sketchIds: cur.sketchIds, boundaryId: cur.boundaryId });
        const nxt = nextOf(curFrom, cur.to);
        if (!nxt || nxt.to === curFrom) break;
        curFrom = cur.to;
        cur = nxt;
      }
      if (!closed || walk.length < 3) {
        failed.add(startId);
        continue;
      }
      const uv = walk.map((step) => verts[step.from]);
      const area = signedArea(uv);
      if (area <= 0.05) {
        // Every half-edge on this closed face traces the exact same cycle with the same area.
        for (const step of walk) failed.add(halfId(step.from, step.to));
        continue;
      }
      for (const step of walk) used.add(halfId(step.from, step.to));
      const lineIds = [...new Set(walk.flatMap((step) => step.lineIds))];
      const sketchIds = [...new Set(walk.flatMap((step) => step.sketchIds))];
      const sketchId = sketchIds[0] ?? 'sketch';
      const edgeIds = walk.map((step) => step.lineIds.find((id) => id.startsWith('face:')) ?? step.lineIds[0]);
      const cycleIds = walk.map((step) => {
        const own = step.lineIds.find((id) => !id.startsWith('face:'));
        return own ?? step.boundaryId ?? '';
      });
      let key = `${sketchIds.join('+')}|${boundaryCycle(cycleIds)}`;
      if (usedKeys.has(key)) {
        let n = 2;
        while (usedKeys.has(`${key}~${n}`)) n += 1;
        key = `${key}~${n}`;
      }
      usedKeys.add(key);
      loops.push({ key, sketchId, sketchIds, plane, placement, lineIds, uv, edgeIds, holes: [] });
    }
  }
  return loops;
}

function pointOnPolygonBoundary(p: [number, number], poly: [number, number][]): boolean {
  for (let i = 0; i < poly.length; i += 1) {
    if (distanceToSegment(p, poly[i], poly[(i + 1) % poly.length]) <= 1e-4) return true;
  }
  return false;
}

function nestHoles(loops: SketchLoop[]): SketchLoop[] {
  const n = loops.length;
  if (n <= 1) return loops;
  const stats = loops.map((loop) => polyStats(loop.uv));
  const containsMat = new Uint8Array(n * n);
  for (let i = 0; i < n; i++) {
    const outerStats = stats[i];
    const outerUv = loops[i].uv;
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const innerStats = stats[j];
      if (innerStats.area >= outerStats.area - 0.05) continue;
      if (
        innerStats.minX < outerStats.minX - WELD ||
        innerStats.maxX > outerStats.maxX + WELD ||
        innerStats.minY < outerStats.minY - WELD ||
        innerStats.maxY > outerStats.maxY + WELD
      ) {
        continue;
      }
      if (loops[j].uv.every((point) => pointInPolygon(point, outerUv))) {
        // An adjacent polygon sitting in a concave notch can have every vertex on
        // `outerUv`'s boundary while its interior lies completely outside `outerUv`.
        // Verify an interior point of `loops[j]` is strictly inside `outerUv`.
        const probe = interiorPoint({ uv: loops[j].uv, holes: [] });
        if (pointInPolygon(probe, outerUv) && !pointOnPolygonBoundary(probe, outerUv)) {
          containsMat[i * n + j] = 1;
        }
      }
    }
  }
  return loops.map((loop, i) => {
    const holes: [number, number][][] = [];
    const holeLineIds: (string | undefined)[] = [];
    for (let j = 0; j < n; j++) {
      if (!containsMat[i * n + j]) continue;
      let hasMid = false;
      for (let k = 0; k < n; k++) {
        if (k !== i && k !== j && containsMat[i * n + k] && containsMat[k * n + j]) {
          hasMid = true;
          break;
        }
      }
      if (!hasMid) {
        holes.push(loops[j].uv);
        const ids = loops[j].lineIds;
        holeLineIds.push(ids.length === 1 && !ids[0].startsWith('face:') ? ids[0] : undefined);
      }
    }
    return { ...loop, holes, ...(holeLineIds.some(Boolean) ? { holeLineIds } : {}) };
  });
}

function splitSegments(segments: Seg[], weldTol = WELD): Seg[] {
  const n = segments.length;
  if (n === 0) return [];
  const minX = new Float64Array(n);
  const minY = new Float64Array(n);
  const maxX = new Float64Array(n);
  const maxY = new Float64Array(n);
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const { a, b } = segments[i];
    minX[i] = a[0] < b[0] ? a[0] : b[0];
    maxX[i] = a[0] > b[0] ? a[0] : b[0];
    minY[i] = a[1] < b[1] ? a[1] : b[1];
    maxY[i] = a[1] > b[1] ? a[1] : b[1];
    order[i] = i;
  }
  order.sort((ia, ib) => minX[ia] - minX[ib]);

  const extra: [number, number][] = [];
  for (let oi = 0; oi < n; oi++) {
    const i = order[oi];
    const iMaxX = maxX[i] + 1e-6;
    const iMinY = minY[i] - 1e-6;
    const iMaxY = maxY[i] + 1e-6;
    for (let oj = oi + 1; oj < n; oj++) {
      const j = order[oj];
      if (minX[j] > iMaxX) break;
      if (maxY[j] < iMinY || minY[j] > iMaxY) continue;
      const hit = segmentCross(segments[i].a, segments[i].b, segments[j].a, segments[j].b);
      if (hit) extra.push(hit);
    }
  }

  const points: [number, number][] = [];
  for (const seg of segments) {
    if (!seg.aInterior) points.push(seg.a);
    if (!seg.bInterior) points.push(seg.b);
  }
  for (const p of extra) points.push(p);
  points.sort((a, b) => a[0] - b[0]);

  const pad = weldTol + 1e-4;
  const out: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const seg = segments[i];
    const loX = minX[i] - pad;
    const hiX = maxX[i] + pad;
    const loY = minY[i] - pad;
    const hiY = maxY[i] + pad;
    let lo = 0;
    let hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (points[mid][0] < loX) lo = mid + 1;
      else hi = mid;
    }
    const cuts: number[] = [];
    for (let pi = lo; pi < points.length; pi++) {
      const p = points[pi];
      if (p[0] > hiX) break;
      if (p[1] < loY || p[1] > hiY) continue;
      const t = pointOnSegment(p, seg.a, seg.b, weldTol);
      if (t != null) cuts.push(t);
    }
    cuts.sort((a, b) => a - b);
    const ts = [0, ...cuts.filter((t, k) => k === 0 || t - cuts[k - 1] > 1e-4), 1];
    for (let k = 0; k < ts.length - 1; k++) {
      out.push({
        sketchId: seg.sketchId,
        lineId: seg.lineId,
        a: lerp(seg.a, seg.b, ts[k]),
        b: lerp(seg.a, seg.b, ts[k + 1]),
        ...(seg.boundaryId ? { boundaryId: seg.boundaryId } : {}),
        aInterior: k === 0 ? seg.aInterior : false,
        bInterior: k === ts.length - 2 ? seg.bInterior : false,
      });
    }
  }
  return out;
}

function segmentCross(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number],
): [number, number] | null {
  const r: [number, number] = [b[0] - a[0], b[1] - a[1]];
  const s: [number, number] = [d[0] - c[0], d[1] - c[1]];
  const denom = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(denom) < 1e-12) return null;
  const q: [number, number] = [c[0] - a[0], c[1] - a[1]];
  const t = (q[0] * s[1] - q[1] * s[0]) / denom;
  const u = (q[0] * r[1] - q[1] * r[0]) / denom;
  const lenR = Math.hypot(r[0], r[1]);
  const lenS = Math.hypot(s[0], s[1]);
  const minT = lenR > 1e-6 ? Math.min(0.002, 1e-3 / lenR) : 0.002;
  const minU = lenS > 1e-6 ? Math.min(0.002, 1e-3 / lenS) : 0.002;
  if (t <= minT || t >= 1 - minT || u <= minU || u >= 1 - minU) return null;
  return [a[0] + t * r[0], a[1] + t * r[1]];
}

function pointOnSegment(p: [number, number], a: [number, number], b: [number, number], tol = WELD): number | null {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-12) return null;
  const t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2;
  const segLen = Math.sqrt(len2);
  const minT = Math.min(0.002, 1e-3 / segLen);
  if (t <= minT || t >= 1 - minT) return null;
  if (distanceToSegment(p, a, b) > tol) return null;
  return t;
}

function distanceToSegment(p: [number, number], a: [number, number], b: [number, number]): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2));
  return Math.hypot(p[0] - (a[0] + t * abx), p[1] - (a[1] + t * aby));
}

function lerp(a: [number, number], b: [number, number], t: number): [number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function loopLineKey(lineIds: string[]): string {
  return boundaryCycle(lineIds);
}

/**
 * Returns interior sample points inside `uv` outside all `holes`.
 * Handles centroids that fall inside holes or concave pockets, plus arbitrarily thin rings/walls.
 */
export function regionSamples(
  uv: [number, number][],
  holes: [number, number][][],
  maxSamples = 8,
): [number, number][] {
  if (uv.length < 3) return [];
  const region = { uv, holes };
  const out: [number, number][] = [];
  const keep = (point: [number, number]): boolean => {
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) return false;
    if (!pointInRegion(point, region)) return false;
    out.push(point);
    return out.length >= maxSamples;
  };

  const center = loopCentroid(uv);
  if (keep(center)) return out;

  // Radial spokes at increasing fractions toward the outer boundary (catches concentric rings).
  const spokeStep = Math.max(1, Math.ceil(uv.length / 8));
  for (const frac of [0.35, 0.72, 0.9, 0.96]) {
    for (let i = 0; i < uv.length; i += spokeStep) {
      const p: [number, number] = [
        center[0] * (1 - frac) + uv[i][0] * frac,
        center[1] * (1 - frac) + uv[i][1] * frac,
      ];
      if (keep(p)) return out;
    }
  }

  // Fallback for thin walls, eccentric holes, and concave shapes:
  // step slightly inward along outer edge normals and bisect outer-to-hole chords.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of uv) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const span = Math.max(Math.hypot(maxX - minX, maxY - minY), 1e-3);
  const ccw = signedArea(uv) >= 0 ? 1 : -1;
  const edgeStep = Math.max(1, Math.ceil(uv.length / 12));
  const depths = [span * 0.001, span * 0.005, span * 0.02, span * 0.06, span * 0.15];
  for (const depth of depths) {
    for (let i = 0; i < uv.length; i += edgeStep) {
      const a = uv[i];
      const b = uv[(i + 1) % uv.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-8) continue;
      const midX = (a[0] + b[0]) * 0.5;
      const midY = (a[1] + b[1]) * 0.5;
      const nx = (-ccw * dy) / len;
      const ny = (ccw * dx) / len;
      if (keep([midX + nx * depth, midY + ny * depth])) return out;
    }
  }

  for (const hole of holes) {
    if (hole.length === 0) continue;
    const hStep = Math.max(1, Math.ceil(hole.length / 6));
    for (let j = 0; j < hole.length; j += hStep) {
      const hp = hole[j];
      // Find closest outer vertex to bisect the gap cleanly
      let bestU = uv[0];
      let bestD = Infinity;
      for (const up of uv) {
        const d = (up[0] - hp[0]) ** 2 + (up[1] - hp[1]) ** 2;
        if (d < bestD) {
          bestD = d;
          bestU = up;
        }
      }
      if (keep([(hp[0] + bestU[0]) * 0.5, (hp[1] + bestU[1]) * 0.5])) return out;
    }
  }

  return out;
}

/** A point in the region. Guaranteed to avoid holes or concave pockets whenever possible. */
export function interiorPoint(loop: Pick<SketchLoop, 'uv' | 'holes'>): [number, number] {
  return regionSamples(loop.uv, loop.holes, 1)[0] ?? loopCentroid(loop.uv);
}

export function loopCentroid(uv: [number, number][]): [number, number] {
  let twice = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < uv.length; i++) {
    const p = uv[i];
    const q = uv[(i + 1) % uv.length];
    const cross = p[0] * q[1] - q[0] * p[1];
    twice += cross;
    cx += (p[0] + q[0]) * cross;
    cy += (p[1] + q[1]) * cross;
  }
  if (Math.abs(twice) < 1e-9 || uv.length === 0) {
    const sum = uv.reduce<[number, number]>((acc, p) => [acc[0] + p[0], acc[1] + p[1]], [0, 0]);
    return [sum[0] / Math.max(uv.length, 1), sum[1] / Math.max(uv.length, 1)];
  }
  return [cx / (3 * twice), cy / (3 * twice)];
}

/**
 * Curves of the closed loop that contains `curveId`.
 * A line shared by two regions belongs to the smaller one.
 * An open line is not in a loop, and this returns null.
 */
export function closedLoopMemberIds(doc: DocumentModel, sketchId: string, curveId: string): string[] | null {
  const loops = documentLoops(doc, true).filter((loop) => {
    const ids = loop.sketchIds.length > 0 ? loop.sketchIds : [loop.sketchId];
    return ids.includes(sketchId) && loop.lineIds.includes(curveId);
  });
  if (loops.length === 0) return null;
  let best = loops[0];
  let bestArea = polyStats(best.uv).area;
  for (const loop of loops.slice(1)) {
    const area = polyStats(loop.uv).area;
    if (area < bestArea - 1e-6) {
      best = loop;
      bestArea = area;
    }
  }
  const ids = [...new Set(best.lineIds.filter((id) => id.length > 0 && !id.startsWith('face:') && !id.startsWith('host:')))];
  return ids.length > 0 ? ids : null;
}

/** Loops on screen, plus hidden sketches a feature edit has to show so its arrow has a profile. */
export function documentLoopsForEdit(doc: DocumentModel, sketchIds: readonly string[]): SketchLoop[] {
  const visible = documentLoops(doc);
  if (sketchIds.length === 0) return visible;
  const extra = documentLoops(doc, true).filter(
    (loop) => sketchIds.includes(loop.sketchId) && !visible.some((item) => item.key === loop.key),
  );
  return extra.length === 0 ? visible : [...visible, ...extra];
}

function signedArea(poly: [number, number][]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

/**
 * Find every closed loop nested inside `target` on the same sketch plane
 * (e.g. circles inside a rectangle, or nested rings).
 *
 * Uses `target.uv` (its outer boundary) rather than `pointInRegion` so that
 * holes belonging to `target` are included as inner loops.
 */
export function findInnerLoops(
  target: SketchLoop,
  allLoops: readonly SketchLoop[],
): SketchLoop[] {
  if (target.uv.length < 3) return [];
  const targetArea = Math.abs(signedArea(target.uv));
  if (targetArea < 1e-6) return [];

  const inner: SketchLoop[] = [];
  for (const candidate of allLoops) {
    if (candidate.key === target.key) continue;
    if (candidate.uv.length < 3) continue;
    if (candidate.plane !== target.plane) continue;
    if (!samePlacement(candidate.placement, target.placement)) continue;

    const candArea = Math.abs(signedArea(candidate.uv));
    if (candArea < 1e-6 || candArea >= targetArea - 1e-6) continue;

    let cx = 0;
    let cy = 0;
    let insideCount = 0;
    for (const pt of candidate.uv) {
      cx += pt[0];
      cy += pt[1];
      if (pointInPolygon(pt, target.uv)) insideCount += 1;
    }
    const n = candidate.uv.length;
    const centroidInside = pointInPolygon([cx / n, cy / n], target.uv);
    if (insideCount > n * 0.5 && (centroidInside || insideCount >= n - 1)) {
      inner.push(candidate);
    }
  }
  return inner;
}

