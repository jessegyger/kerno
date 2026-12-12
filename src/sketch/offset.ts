import * as ClipperModule from 'clipper-lib';
import type ClipperLibType from 'clipper-lib';
import { mintId } from '../core/document/edit';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm, toExpression } from '../core/expressions/parameters';
import { arcPolygonPoints, fitArc } from './arc';
import type { SketchConstraint, SketchDimension } from './constraints';
import { lineUv, SketchArc, SketchCircle, SketchLine, SketchRecord, SketchSpline } from './model';
import { distanceToSpline, sampleSplinePoints } from './spline';
import { formatSketchMm } from './snaps';

export type Uv = [number, number];

export type OffsetMode = 'oneSide' | 'symmetric' | 'twoSides';

export type OffsetTarget =
  | { kind: 'curves'; ids: string[] }
  | { kind: 'outline'; index: number };

export interface OffsetFrame {
  origin: Uv;
  axis: Uv;
}

export type OffsetPreviewShape =
  | { kind: 'line'; a: Uv; b: Uv }
  | { kind: 'circle'; center: Uv; radius: number }
  | { kind: 'polyline'; points: Uv[] };

export interface OffsetResult {
  lines: SketchLine[];
  circles: SketchCircle[];
  arcs: SketchArc[];
  splines?: SketchSpline[];
  constraints: SketchConstraint[];
  dimensions: SketchDimension[];
  preview: OffsetPreviewShape[];
}

const CHAIN_TOL = 0.08;
const MIN_RADIUS_OR_DIM = 0.05;
const OUTLINE_BIAS_MM = 2.0;

function dist2(a: Uv, b: Uv): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function mid2(a: Uv, b: Uv): Uv {
  return [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
}

function signedPolyArea2(poly: Uv[]): number {
  let area2 = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return area2;
}

function distPointToSegment(p: Uv, a: Uv, b: Uv): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return dist2(p, a);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function angleInArcSweep(ang: number, startAng: number, endAng: number, ccw: boolean): boolean {
  const tau = Math.PI * 2;
  const norm = (v: number) => ((v % tau) + tau) % tau;
  const s = norm(startAng);
  const e = norm(endAng);
  const a = norm(ang);
  if (ccw) {
    const span = norm(e - s);
    const rel = norm(a - s);
    return span <= 1e-6 || rel <= span + 1e-4;
  }
  const span = norm(s - e);
  const rel = norm(s - a);
  return span <= 1e-6 || rel <= span + 1e-4;
}

interface WireItem {
  id: string;
  kind: 'line' | 'arc';
  construction: boolean;
  a: Uv;
  b: Uv;
  p1Id?: string;
  p2Id?: string;
  // Arc-only
  mid?: Uv;
  center?: Uv;
  radius?: number;
  startAng?: number;
  endAng?: number;
  ccw?: boolean;
}

function extractWireItems(sketch: SketchRecord, ctx: EvalContext): WireItem[] {
  const out: WireItem[] = [];
  for (const line of sketch.lines) {
    try {
      const uv = lineUv(line, ctx);
      if (dist2(uv.start, uv.end) > 1e-4) {
        out.push({
          id: line.id,
          kind: 'line',
          construction: Boolean(line.construction),
          a: uv.start,
          b: uv.end,
          p1Id: line.p1 ?? `${line.id}_p1`,
          p2Id: line.p2 ?? `${line.id}_p2`,
        });
      }
    } catch {
      // ignore invalid
    }
  }
  for (const arc of sketch.arcs) {
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (!fitted || fitted.radius <= 1e-4) continue;
    const ccw = fitted.endAng > fitted.startAng;
    out.push({
      id: arc.id,
      kind: 'arc',
      construction: Boolean(arc.construction),
      a: arc.start,
      b: arc.end,
      p1Id: arc.p1 ?? `${arc.id}_p1`,
      p2Id: arc.p2 ?? `${arc.id}_p2`,
      mid: arc.mid,
      center: fitted.center,
      radius: fitted.radius,
      startAng: fitted.startAng,
      endAng: fitted.endAng,
      ccw,
    });
  }
  return out;
}

function reverseWireItem(item: WireItem): WireItem {
  if (item.kind === 'line') {
    return { ...item, a: item.b, b: item.a, p1Id: item.p2Id, p2Id: item.p1Id };
  }
  return {
    ...item,
    a: item.b,
    b: item.a,
    p1Id: item.p2Id,
    p2Id: item.p1Id,
    startAng: item.endAng,
    endAng: item.startAng,
    ccw: !item.ccw,
  };
}

function pointsMeet(ptA: Uv, ptB: Uv): boolean {
  return dist2(ptA, ptB) <= CHAIN_TOL;
}

function pointsCoincident(
  sketch: SketchRecord,
  ptA: Uv,
  idA: string | undefined,
  ptB: Uv,
  idB: string | undefined,
): boolean {
  if (pointsMeet(ptA, ptB)) return true;
  if (!idA || !idB) return false;
  return Object.values(sketch.constraints).some(
    (c) => c.kind === 'coincident' && c.refs.includes(idA) && c.refs.includes(idB),
  );
}

/**
 * A closed loop only closes where the endpoints actually touch.
 * A fillet or chamfer keeps the old corner coincident on the trimmed
 * endpoints, which are no longer in the same place. Treating that
 * constraint as a joint skips the bevel or arc and leaves a sharp corner.
 */
function loopEndsMeet(tail: WireItem, head: WireItem): boolean {
  return pointsMeet(tail.b, head.a);
}

interface OrientedChain {
  items: WireItem[];
  closed: boolean;
}

function buildChainForSeed(
  sketch: SketchRecord,
  items: WireItem[],
  seedId: string,
): OrientedChain | null {
  const byId = new Map(items.map((it) => [it.id, it]));
  const seed = byId.get(seedId);
  if (!seed) return null;

  const used = new Set<string>([seed.id]);
  const deque: WireItem[] = [seed];

  // Grow forward from tail
  let grew = true;
  while (grew) {
    grew = false;
    const tail = deque[deque.length - 1];
    // Stop if the tail already touches the head. A leftover coincident
    // constraint is not enough: the bevel or arc still has to be walked.
    if (deque.length >= 2 && loopEndsMeet(tail, deque[0])) {
      break;
    }
    let best: WireItem | null = null;
    let bestD = Infinity;
    for (const cand of items) {
      if (used.has(cand.id) || cand.construction !== seed.construction) continue;
      if (pointsCoincident(sketch, tail.b, tail.p2Id, cand.a, cand.p1Id)) {
        const d = dist2(tail.b, cand.a);
        if (d < bestD) {
          bestD = d;
          best = cand;
        }
      } else if (pointsCoincident(sketch, tail.b, tail.p2Id, cand.b, cand.p2Id)) {
        const d = dist2(tail.b, cand.b);
        if (d < bestD) {
          bestD = d;
          best = reverseWireItem(cand);
        }
      }
    }
    if (best) {
      used.add(best.id);
      deque.push(best);
      grew = true;
    }
  }

  // Check if closed
  const isClosedNow = () => {
    if (deque.length < 2) return false;
    const head = deque[0];
    const tail = deque[deque.length - 1];
    if (!loopEndsMeet(tail, head)) return false;
    // A 2-line back-and-forth isn't a valid closed loop; 2+ with at least one arc or 3+ lines is valid.
    if (deque.length === 2 && deque.every((it) => it.kind === 'line')) return false;
    return true;
  };

  if (!isClosedNow()) {
    // Grow backward from head
    let grewBack = true;
    while (grewBack) {
      grewBack = false;
      const head = deque[0];
      if (isClosedNow()) break;
      let best: WireItem | null = null;
      let bestD = Infinity;
      for (const cand of items) {
        if (used.has(cand.id) || cand.construction !== seed.construction) continue;
        if (pointsCoincident(sketch, cand.b, cand.p2Id, head.a, head.p1Id)) {
          const d = dist2(cand.b, head.a);
          if (d < bestD) {
            bestD = d;
            best = cand;
          }
        } else if (pointsCoincident(sketch, cand.a, cand.p1Id, head.a, head.p1Id)) {
          const d = dist2(cand.a, head.a);
          if (d < bestD) {
            bestD = d;
            best = reverseWireItem(cand);
          }
        }
      }
      if (best) {
        used.add(best.id);
        deque.unshift(best);
        grewBack = true;
      }
    }
  }

  const closed = isClosedNow();
  if (closed) {
    const poly = chainSamplePolygon(deque);
    if (signedPolyArea2(poly) < 0) {
      const reversed = deque.slice().reverse().map(reverseWireItem);
      return { items: reversed, closed: true };
    }
  }
  return { items: deque, closed };
}

function chainSamplePolygon(items: WireItem[]): Uv[] {
  const poly: Uv[] = [];
  for (const it of items) {
    if (it.kind === 'line') {
      poly.push(it.a);
    } else if (it.mid) {
      const pts = arcPolygonPoints(it.a, it.b, it.mid, 8);
      for (let i = 0; i < pts.length - 1; i += 1) {
        poly.push(pts[i]);
      }
    } else {
      poly.push(it.a);
    }
  }
  return poly;
}

function fitCircleLoop(loop: Uv[]): { center: Uv; radius: number } | null {
  if (loop.length < 12) return null;
  let sx = 0;
  let sy = 0;
  for (const p of loop) {
    sx += p[0];
    sy += p[1];
  }
  const cx = sx / loop.length;
  const cy = sy / loop.length;
  let sr = 0;
  const rs: number[] = [];
  for (const p of loop) {
    const r = Math.hypot(p[0] - cx, p[1] - cy);
    rs.push(r);
    sr += r;
  }
  const meanR = sr / loop.length;
  if (meanR < 0.1) return null;
  const tol = Math.max(0.05, meanR * 0.01);
  for (const r of rs) {
    if (Math.abs(r - meanR) > tol) return null;
  }
  return { center: [cx, cy], radius: meanR };
}

function wireItemDistance(item: WireItem, uv: Uv): number {
  if (item.kind === 'line') {
    return distPointToSegment(uv, item.a, item.b);
  }
  if (
    item.center &&
    item.radius != null &&
    item.startAng != null &&
    item.endAng != null &&
    item.ccw != null
  ) {
    const ang = Math.atan2(uv[1] - item.center[1], uv[0] - item.center[0]);
    if (angleInArcSweep(ang, item.startAng, item.endAng, item.ccw)) {
      return Math.abs(dist2(uv, item.center) - item.radius);
    }
  }
  return Math.min(dist2(uv, item.a), dist2(uv, item.b));
}

/** Pick a sketch curve/chain or solid face outline loop near `uv`. */
export function pickOffsetTarget(
  sketch: SketchRecord,
  uv: Uv,
  tolMm: number,
  ctx: EvalContext,
): OffsetTarget | null {
  let bestTarget: OffsetTarget | null = null;
  let bestScore = tolMm;

  const wireItems = extractWireItems(sketch, ctx);
  for (const item of wireItems) {
    const d = wireItemDistance(item, uv);
    if (d < bestScore) {
      bestScore = d;
      const chain = buildChainForSeed(sketch, wireItems, item.id);
      bestTarget = {
        kind: 'curves',
        ids: chain ? chain.items.map((it) => it.id) : [item.id],
      };
    }
  }

  for (const circle of sketch.circles) {
    try {
      const r = lengthMm(circle.radius, ctx);
      if (r <= 1e-5) continue;
      const d = Math.abs(dist2(uv, circle.center) - r);
      if (d < bestScore) {
        bestScore = d;
        bestTarget = { kind: 'curves', ids: [circle.id] };
      }
    } catch {
      // ignore invalid
    }
  }

  for (const spline of sketch.splines) {
    if (spline.points.length < (spline.closed ? 3 : 2)) continue;
    const d = distanceToSpline(spline.points, uv, Boolean(spline.closed), 16);
    if (d < bestScore) {
      bestScore = d;
      bestTarget = { kind: 'curves', ids: [spline.id] };
    }
  }

  // Solid face outline loops (slightly biased so overlapping sketch wires win)
  for (let i = 0; i < sketch.outline.length; i += 1) {
    const loop = sketch.outline[i];
    if (loop.length < 3) continue;
    let minD = Infinity;
    for (let j = 0; j < loop.length; j += 1) {
      const d = distPointToSegment(uv, loop[j], loop[(j + 1) % loop.length]);
      if (d < minD) minD = d;
    }
    if (minD <= tolMm && minD + OUTLINE_BIAS_MM < bestScore + OUTLINE_BIAS_MM) {
      // Only beat a sketch curve if significantly closer, or if no sketch curve was hit.
      const effectiveScore = bestTarget?.kind === 'curves' ? minD + OUTLINE_BIAS_MM : minD;
      if (effectiveScore < bestScore) {
        bestScore = effectiveScore;
        bestTarget = { kind: 'outline', index: i };
      }
    }
  }

  return bestTarget;
}

/** Build an OffsetTarget (chaining connected curves) from a known curve ID. */
export function pickOffsetTargetForCurveId(
  sketch: SketchRecord,
  curveId: string,
  ctx: EvalContext,
): OffsetTarget | null {
  const circle = sketch.circles.find((c) => c.id === curveId);
  if (circle) {
    try {
      const r = lengthMm(circle.radius, ctx);
      if (r > 1e-5) return { kind: 'curves', ids: [circle.id] };
    } catch {
      return null;
    }
  }
  const spline = sketch.splines.find((s) => s.id === curveId);
  if (spline && spline.points.length >= (spline.closed ? 3 : 2)) {
    return { kind: 'curves', ids: [spline.id] };
  }
  const wireItems = extractWireItems(sketch, ctx);
  if (!wireItems.some((it) => it.id === curveId)) return null;
  const chain = buildChainForSeed(sketch, wireItems, curveId);
  return {
    kind: 'curves',
    ids: chain ? chain.items.map((it) => it.id) : [curveId],
  };
}

function orientLoopCcw(loop: Uv[]): Uv[] {
  return signedPolyArea2(loop) >= 0 ? loop.slice() : loop.slice().reverse();
}

function loopFrame(loop: Uv[]): OffsetFrame | null {
  if (loop.length < 3) return null;
  const ccw = orientLoopCcw(loop);
  const circle = fitCircleLoop(ccw);
  if (circle) {
    return {
      origin: [circle.center[0] + circle.radius, circle.center[1]],
      axis: [1, 0],
    };
  }
  let bestIdx = 0;
  let bestLen = -1;
  for (let i = 0; i < ccw.length; i += 1) {
    const d = dist2(ccw[i], ccw[(i + 1) % ccw.length]);
    if (d > bestLen) {
      bestLen = d;
      bestIdx = i;
    }
  }
  if (bestLen <= 1e-6) return null;
  const a = ccw[bestIdx];
  const b = ccw[(bestIdx + 1) % ccw.length];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  // For CCW polygon, outward normal is (dy/len, -dx/len)
  return {
    origin: mid2(a, b),
    axis: [dy / len, -dx / len],
  };
}

function resolveOrderedChain(
  sketch: SketchRecord,
  ids: string[],
  ctx: EvalContext,
): OrientedChain | null {
  if (ids.length === 0) return null;
  const allWire = extractWireItems(sketch, ctx);
  const selectedSet = new Set(ids);
  const filtered = allWire.filter((it) => selectedSet.has(it.id));
  if (filtered.length === 0) return null;
  return buildChainForSeed(sketch, filtered, ids[0]);
}

function wireItemFrame(item: WireItem, outwardNormalForCcwLoop: boolean): OffsetFrame | null {
  if (item.kind === 'line') {
    const dx = item.b[0] - item.a[0];
    const dy = item.b[1] - item.a[1];
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) return null;
    // Outward normal for CCW loop is (dy/len, -dx/len); left-hand normal for open chain is (-dy/len, dx/len)
    const axis: Uv = outwardNormalForCcwLoop ? [dy / len, -dx / len] : [-dy / len, dx / len];
    return { origin: mid2(item.a, item.b), axis };
  }
  if (item.center && item.radius != null && item.radius > 1e-6) {
    const rim = item.mid ?? mid2(item.a, item.b);
    const rx = rim[0] - item.center[0];
    const ry = rim[1] - item.center[1];
    const rLen = Math.hypot(rx, ry);
    if (rLen > 1e-6) {
      return { origin: rim, axis: [rx / rLen, ry / rLen] };
    }
  }
  return null;
}

function splineFrame(spline: SketchSpline): OffsetFrame | null {
  if (spline.points.length < 2) return null;
  const poly = sampleSplinePoints(spline.points, Boolean(spline.closed), 8);
  const ring = spline.closed && poly.length > 1 ? poly.slice(0, -1) : poly;
  if (ring.length < 2) return null;
  // For closed spline, orient CCW so +signedMm always expands outward
  const ccwSign = spline.closed && signedPolyArea2(ring) < 0 ? -1 : 1;
  const a = poly[0];
  const b = poly[1];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) return null;
  const nx = (spline.closed ? (dy / len) * ccwSign : -dy / len);
  const ny = (spline.closed ? (-dx / len) * ccwSign : dx / len);
  return { origin: mid2(a, b), axis: [nx, ny] };
}

function offsetSplineGeometry(spline: SketchSpline, signedMm: number): OffsetResult | null {
  const pts = spline.points;
  const n = pts.length;
  if (n < (spline.closed ? 3 : 2)) return null;
  let ccwSign = 1;
  if (spline.closed) {
    const poly = sampleSplinePoints(pts, true, 8);
    const ring = poly.length > 1 ? poly.slice(0, -1) : poly;
    if (ring.length >= 3 && signedPolyArea2(ring) < 0) ccwSign = -1;
  }
  const offsetPts: Uv[] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = spline.closed ? pts[(i - 1 + n) % n] : i > 0 ? pts[i - 1] : pts[0];
    const curr = pts[i];
    const next = spline.closed ? pts[(i + 1) % n] : i < n - 1 ? pts[i + 1] : pts[n - 1];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) {
      offsetPts.push([curr[0], curr[1]]);
      continue;
    }
    const nx = spline.closed ? (dy / len) * ccwSign : -dy / len;
    const ny = spline.closed ? (-dx / len) * ccwSign : dx / len;
    offsetPts.push([curr[0] + nx * signedMm, curr[1] + ny * signedMm]);
  }
  const id = mintId('sp_');
  const nextSpline: SketchSpline = {
    id,
    points: offsetPts,
    ...(spline.closed ? { closed: true } : {}),
    ptIds: offsetPts.map((_, idx) => `${id}_pt_${idx}`),
  };
  const out = emptyResult();
  out.splines!.push(nextSpline);
  const previewPoly = sampleSplinePoints(offsetPts, Boolean(spline.closed), 48);
  if (previewPoly.length >= 2) {
    out.preview.push({ kind: 'polyline', points: previewPoly });
  }
  return out;
}

/** Project `near` onto the nearest point of a wire item (for arrow placement). */
function projectToWireItem(item: WireItem, near: Uv): Uv {
  if (item.kind === 'line') {
    const dx = item.b[0] - item.a[0];
    const dy = item.b[1] - item.a[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-12) return [item.a[0], item.a[1]];
    const t = Math.max(0, Math.min(1, ((near[0] - item.a[0]) * dx + (near[1] - item.a[1]) * dy) / lenSq));
    return [item.a[0] + t * dx, item.a[1] + t * dy];
  }
  if (item.center && item.radius != null && item.radius > 1e-6) {
    const rx = near[0] - item.center[0];
    const ry = near[1] - item.center[1];
    const rLen = Math.hypot(rx, ry);
    if (rLen > 1e-6) {
      const rim: Uv = [
        item.center[0] + (rx / rLen) * item.radius,
        item.center[1] + (ry / rLen) * item.radius,
      ];
      if (
        item.startAng != null &&
        item.endAng != null &&
        item.ccw != null &&
        angleInArcSweep(Math.atan2(ry, rx), item.startAng, item.endAng, item.ccw)
      ) {
        return rim;
      }
    }
  }
  return dist2(near, item.a) <= dist2(near, item.b) ? [item.a[0], item.a[1]] : [item.b[0], item.b[1]];
}

function loopFrameNear(loop: Uv[], near: Uv): OffsetFrame | null {
  if (loop.length < 3) return null;
  const ccw = orientLoopCcw(loop);
  let bestIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i < ccw.length; i += 1) {
    const d = distPointToSegment(near, ccw[i], ccw[(i + 1) % ccw.length]);
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  const a = ccw[bestIdx];
  const b = ccw[(bestIdx + 1) % ccw.length];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const lenSq = dx * dx + dy * dy;
  const t = Math.max(0, Math.min(1, ((near[0] - a[0]) * dx + (near[1] - a[1]) * dy) / lenSq));
  return {
    origin: [a[0] + t * dx, a[1] + t * dy],
    axis: [dy / len, -dx / len],
  };
}

/**
 * Computes the anchor origin & outward/positive unit normal for the offset drag arrow.
 * When `nearUv` is set (the click that picked the target), the arrow sits on the
 * nearest point of that geometry so it appears where the user interacted.
 */
export function computeOffsetFrame(
  sketch: SketchRecord,
  target: OffsetTarget,
  ctx: EvalContext,
  nearUv: Uv | null = null,
): OffsetFrame | null {
  if (target.kind === 'outline') {
    const loop = sketch.outline[target.index];
    if (!loop) return null;
    if (nearUv) return loopFrameNear(loop, nearUv);
    return loopFrame(loop);
  }
  if (target.ids.length === 1) {
    const circle = sketch.circles.find((c) => c.id === target.ids[0]);
    if (circle) {
      try {
        const r = lengthMm(circle.radius, ctx);
        if (r > 1e-5) {
          if (nearUv) {
            const rx = nearUv[0] - circle.center[0];
            const ry = nearUv[1] - circle.center[1];
            const rLen = Math.hypot(rx, ry);
            if (rLen > 1e-6) {
              return {
                origin: [circle.center[0] + (rx / rLen) * r, circle.center[1] + (ry / rLen) * r],
                axis: [rx / rLen, ry / rLen],
              };
            }
          }
          return { origin: [circle.center[0] + r, circle.center[1]], axis: [1, 0] };
        }
      } catch {
        return null;
      }
    }
    const spline = sketch.splines.find((s) => s.id === target.ids[0]);
    if (spline) {
      const frame = splineFrame(spline);
      if (!frame || !nearUv) return frame;
      // Keep the spline normal; slide the origin to the nearest sampled point.
      const poly = sampleSplinePoints(spline.points, Boolean(spline.closed), 24);
      if (poly.length < 2) return frame;
      let best = poly[0];
      let bestD = Infinity;
      for (const p of poly) {
        const d = dist2(nearUv, p);
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
      return { origin: [best[0], best[1]], axis: frame.axis };
    }
  }
  const chain = resolveOrderedChain(sketch, target.ids, ctx);
  if (!chain || chain.items.length === 0) return null;

  let best = chain.items[0];
  if (nearUv) {
    // Prefer the curve the user actually clicked, not the longest chain member.
    let bestD = Infinity;
    for (const it of chain.items) {
      const d = wireItemDistance(it, nearUv);
      if (d < bestD) {
        bestD = d;
        best = it;
      }
    }
    const frame = wireItemFrame(best, chain.closed);
    if (!frame) return null;
    return { origin: projectToWireItem(best, nearUv), axis: frame.axis };
  }

  // Fallback: longest line (or longest chord) when no click anchor is known.
  let bestLen = -1;
  for (const it of chain.items) {
    const d = dist2(it.a, it.b);
    if (d > bestLen) {
      bestLen = d;
      best = it;
    }
  }
  return wireItemFrame(best, chain.closed);
}

type OffsetRaw =
  | { kind: 'line'; sourceId?: string; a: Uv; b: Uv; nx: number; ny: number }
  | {
      kind: 'arc';
      sourceId?: string;
      a: Uv;
      b: Uv;
      center: Uv;
      radius: number;
      ccw: boolean;
    };

function intersectLineLine(a1: Uv, a2: Uv, b1: Uv, b2: Uv): Uv | null {
  const dax = a2[0] - a1[0];
  const day = a2[1] - a1[1];
  const dbx = b2[0] - b1[0];
  const dby = b2[1] - b1[1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) <= 1e-8) return null;
  const dx = b1[0] - a1[0];
  const dy = b1[1] - a1[1];
  const t = (dx * dby - dy * dbx) / denom;
  return [a1[0] + t * dax, a1[1] + t * day];
}

function intersectLineCircle(a: Uv, b: Uv, center: Uv, r: number): Uv[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return [];
  const fx = a[0] - center[0];
  const fy = a[1] - center[1];
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - r * r;
  const disc = B * B - 4 * lenSq * C;
  if (disc < -1e-6) return [];
  const sqrtD = Math.sqrt(Math.max(0, disc));
  const t1 = (-B - sqrtD) / (2 * lenSq);
  const t2 = (-B + sqrtD) / (2 * lenSq);
  const pts: Uv[] = [[a[0] + t1 * dx, a[1] + t1 * dy]];
  if (sqrtD > 1e-6) pts.push([a[0] + t2 * dx, a[1] + t2 * dy]);
  return pts;
}

function intersectCircleCircle(c1: Uv, r1: number, c2: Uv, r2: number): Uv[] {
  const dx = c2[0] - c1[0];
  const dy = c2[1] - c1[1];
  const d = Math.hypot(dx, dy);
  if (d <= 1e-8 || d > r1 + r2 + 1e-5 || d < Math.abs(r1 - r2) - 1e-5) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const hSq = Math.max(0, r1 * r1 - a * a);
  const h = Math.sqrt(hSq);
  const px = c1[0] + (a * dx) / d;
  const py = c1[1] + (a * dy) / d;
  if (h <= 1e-6) return [[px, py]];
  return [
    [px + (h * -dy) / d, py + (h * dx) / d],
    [px - (h * -dy) / d, py - (h * dx) / d],
  ];
}

function closestPoint(pts: Uv[], hint: Uv): Uv | null {
  let best: Uv | null = null;
  let bestD = Infinity;
  for (const p of pts) {
    const d = dist2(p, hint);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

function intersectOffsetRaws(cur: OffsetRaw, next: OffsetRaw, hint: Uv, signedMm: number): Uv | null {
  if (cur.kind === 'line' && next.kind === 'line') {
    const hit = intersectLineLine(cur.a, cur.b, next.a, next.b);
    if (!hit) return null;
    if (dist2(hit, hint) > Math.abs(signedMm) * 6 + 0.5) return null;
    return hit;
  }
  if (cur.kind === 'line' && next.kind === 'arc') {
    return closestPoint(intersectLineCircle(cur.a, cur.b, next.center, next.radius), hint);
  }
  if (cur.kind === 'arc' && next.kind === 'line') {
    return closestPoint(intersectLineCircle(next.a, next.b, cur.center, cur.radius), hint);
  }
  if (cur.kind === 'arc' && next.kind === 'arc') {
    return closestPoint(intersectCircleCircle(cur.center, cur.radius, next.center, next.radius), hint);
  }
  return null;
}

function arcRimPoint(center: Uv, radius: number, a: Uv, b: Uv, ccw: boolean): Uv {
  const startAng = Math.atan2(a[1] - center[1], a[0] - center[0]);
  const endAng = Math.atan2(b[1] - center[1], b[0] - center[0]);
  const tau = Math.PI * 2;
  let sweep = ccw ? endAng - startAng : startAng - endAng;
  sweep = ((sweep % tau) + tau) % tau;
  if (sweep < 1e-6) sweep = tau;
  const midAng = startAng + (ccw ? 1 : -1) * (sweep * 0.5);
  return [center[0] + radius * Math.cos(midAng), center[1] + radius * Math.sin(midAng)];
}

function makeLineEntity(
  id: string,
  a: Uv,
  b: Uv,
): SketchLine {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.max(1e-4, Math.hypot(dx, dy));
  const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  return {
    id,
    start: [a[0], a[1]],
    length: toExpression(`${formatSketchMm(len)} mm`, 'length'),
    angle: toExpression(`${ang.toFixed(6)} deg`, 'angle'),
    p1: `${id}_p1`,
    p2: `${id}_p2`,
  };
}

function makeArcEntity(id: string, a: Uv, b: Uv, mid: Uv): SketchArc {
  return {
    id,
    start: [a[0], a[1]],
    end: [b[0], b[1]],
    mid: [mid[0], mid[1]],
    p1: `${id}_p1`,
    p2: `${id}_p2`,
    centerId: `${id}_c`,
  };
}

function emptyResult(): OffsetResult {
  return { lines: [], circles: [], arcs: [], splines: [], constraints: [], dimensions: [], preview: [] };
}

function buildEntitiesFromRaws(
  raws: OffsetRaw[],
  closed: boolean,
  signedMm: number,
  addSourceLinks: boolean,
): OffsetResult | null {
  if (raws.length === 0) return null;

  // Compute corner joints
  const joined: Array<OffsetRaw & { startPt: Uv; endPt: Uv }> = raws.map((r) => ({
    ...r,
    startPt: r.a,
    endPt: r.b,
  }));

  const count = joined.length;
  const jointCount = closed ? count : count - 1;
  const bevelLines: Array<{ insertAfterIdx: number; a: Uv; b: Uv }> = [];

  for (let i = 0; i < jointCount; i += 1) {
    const cur = joined[i];
    const next = joined[(i + 1) % count];
    const hint = mid2(cur.b, next.a);
    const hit = intersectOffsetRaws(cur, next, hint, signedMm);
    if (hit) {
      cur.endPt = hit;
      next.startPt = hit;
    } else if (dist2(cur.b, next.a) > 1e-4) {
      // Miter spike or parallel jump: bridge with a bevel segment
      bevelLines.push({ insertAfterIdx: i, a: cur.b, b: next.a });
    }
  }

  // Assemble final segments in order
  const finalSegs: Array<{
    kind: 'line' | 'arc';
    sourceId?: string;
    a: Uv;
    b: Uv;
    center?: Uv;
    radius?: number;
    ccw?: boolean;
  }> = [];

  for (let i = 0; i < joined.length; i += 1) {
    const cur = joined[i];
    if (dist2(cur.startPt, cur.endPt) > 1e-4) {
      if (cur.kind === 'line') {
        finalSegs.push({ kind: 'line', sourceId: cur.sourceId, a: cur.startPt, b: cur.endPt });
      } else {
        finalSegs.push({
          kind: 'arc',
          sourceId: cur.sourceId,
          a: cur.startPt,
          b: cur.endPt,
          center: cur.center,
          radius: cur.radius,
          ccw: cur.ccw,
        });
      }
    }
    const bevel = bevelLines.find((bv) => bv.insertAfterIdx === i);
    if (bevel && dist2(bevel.a, bevel.b) > 1e-4) {
      finalSegs.push({ kind: 'line', a: bevel.a, b: bevel.b });
    }
  }

  if (finalSegs.length === 0) return null;
  if (closed) {
    const poly: Uv[] = [];
    for (const s of finalSegs) {
      poly.push(s.a);
      if (s.kind === 'arc' && s.center && s.radius != null && s.ccw != null) {
        poly.push(arcRimPoint(s.center, s.radius, s.a, s.b, s.ccw));
      }
    }
    if (Math.abs(signedPolyArea2(poly)) < 0.05) return null;
  }

  const out = emptyResult();
  const createdEndpoints: Array<{ p1Id: string; p2Id: string }> = [];

  for (const seg of finalSegs) {
    if (seg.kind === 'line') {
      const id = mintId('line_');
      const line = makeLineEntity(id, seg.a, seg.b);
      out.lines.push(line);
      out.preview.push({ kind: 'line', a: seg.a, b: seg.b });
      createdEndpoints.push({ p1Id: line.p1!, p2Id: line.p2! });
      if (addSourceLinks && seg.sourceId) {
        out.constraints.push({
          id: mintId('con_'),
          kind: 'parallel',
          refs: [seg.sourceId, id],
        });
      }
    } else if (seg.center && seg.radius != null && seg.ccw != null) {
      const id = mintId('arc_');
      const rim = arcRimPoint(seg.center, seg.radius, seg.a, seg.b, seg.ccw);
      const arc = makeArcEntity(id, seg.a, seg.b, rim);
      out.arcs.push(arc);
      out.preview.push({ kind: 'polyline', points: arcPolygonPoints(seg.a, seg.b, rim, 48) });
      createdEndpoints.push({ p1Id: arc.p1!, p2Id: arc.p2! });
      if (addSourceLinks && seg.sourceId) {
        out.constraints.push({
          id: mintId('con_'),
          kind: 'concentric',
          refs: [seg.sourceId, id],
        });
      }
    }
  }

  // Coincident constraints at every shared corner
  const cornerCount = closed ? createdEndpoints.length : createdEndpoints.length - 1;
  for (let i = 0; i < cornerCount; i += 1) {
    const cur = createdEndpoints[i];
    const next = createdEndpoints[(i + 1) % createdEndpoints.length];
    out.constraints.push({
      id: mintId('con_'),
      kind: 'coincident',
      refs: [cur.p2Id, next.p1Id],
    });
  }

  return out;
}

function getClipperLib(): typeof ClipperLibType | null {
  const mod = ClipperModule as unknown as {
    Clipper?: unknown;
    ClipperOffset?: unknown;
    default?: { Clipper?: unknown; ClipperOffset?: unknown; default?: { Clipper?: unknown; ClipperOffset?: unknown } };
  };
  if (mod?.ClipperOffset) return mod as unknown as typeof ClipperLibType;
  if (mod?.default?.ClipperOffset) return mod.default as unknown as typeof ClipperLibType;
  if (mod?.default?.default?.ClipperOffset) return mod.default.default as unknown as typeof ClipperLibType;
  const g = (globalThis as unknown as {
    ClipperLib?: typeof ClipperLibType;
    self?: { ClipperLib?: typeof ClipperLibType };
  });
  if (g.ClipperLib?.ClipperOffset) return g.ClipperLib;
  if (g.self?.ClipperLib?.ClipperOffset) return g.self.ClipperLib;
  return null;
}

const CLIPPER_SCALE = 1e5;

/**
 * Cleanly offset a closed CCW polygon loop via ClipperOffset (`jtMiter`), resolving
 * all global self-intersections and merging overlapping concave notches into clean
 * non-crossing loops (matching Fusion 360's sketch offset behavior).
 */
function clipperOffsetLoop(ccw: Uv[], signedMm: number): Uv[][] | null {
  const ClipperLib = getClipperLib();
  if (!ClipperLib) return null;
  const path: ClipperLibType.Path = ccw.map(([x, y]) => ({
    X: Math.round(x * CLIPPER_SCALE),
    Y: Math.round(y * CLIPPER_SCALE),
  }));
  // Keep miter limit high enough for sharp corners (e.g. 45°–90°) while still
  // preventing needle spikes on near-0° acute cusps.
  const co = new ClipperLib.ClipperOffset(4.0, 0.02 * CLIPPER_SCALE);
  co.AddPath(path, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const solution: ClipperLibType.Paths = [];
  co.Execute(solution, signedMm * CLIPPER_SCALE);
  if (solution.length === 0) return [];
  const loops: Uv[][] = [];
  for (const sol of solution) {
    if (sol.length < 3) continue;
    const pts: Uv[] = [];
    for (const p of sol) {
      const uv: Uv = [p.X / CLIPPER_SCALE, p.Y / CLIPPER_SCALE];
      if (pts.length === 0 || dist2(pts[pts.length - 1], uv) > 1e-4) {
        pts.push(uv);
      }
    }
    if (pts.length >= 2 && dist2(pts[0], pts[pts.length - 1]) <= 1e-4) {
      pts.pop();
    }
    if (pts.length >= 3 && Math.abs(signedPolyArea2(pts)) > 1e-4) {
      loops.push(orientLoopCcw(pts));
    }
  }
  return loops;
}

/** Remove redundant collinear interior vertices from a closed polygon loop. */
function mergeCollinearVertices(poly: Uv[], distTol = 0.004): Uv[] {
  let pts = poly.slice();
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    const next: Uv[] = [];
    const n = pts.length;
    for (let i = 0; i < n; i += 1) {
      const prev = pts[(i - 1 + n) % n];
      const cur = pts[i];
      const fwd = pts[(i + 1) % n];
      const ux = cur[0] - prev[0];
      const uy = cur[1] - prev[1];
      const vx = fwd[0] - cur[0];
      const vy = fwd[1] - cur[1];
      const lu = Math.hypot(ux, uy);
      const lv = Math.hypot(vx, vy);
      if (lu <= 1e-6 || lv <= 1e-6) {
        changed = true;
        continue;
      }
      const dot = (ux * vx + uy * vy) / (lu * lv);
      if (dot > 0.99985 && distPointToSegment(cur, prev, fwd) <= distTol) {
        changed = true;
        continue;
      }
      next.push(cur);
    }
    pts = next;
  }
  return pts;
}

type FittedPrimitive =
  | { kind: 'line'; a: Uv; b: Uv }
  | { kind: 'arc'; a: Uv; b: Uv; mid: Uv };

/**
 * Fit a closed polygon loop into clean merged `SketchLine`s and true 3-point `SketchArc`s
 * so tessellated face outlines don't explode into hundreds of tiny segments and points.
 */
function fitPrimitivesFromLoop(poly: Uv[]): FittedPrimitive[] {
  const pts = mergeCollinearVertices(poly);
  const n = pts.length;
  if (n < 3) return [];

  // Identify sharp corner vertices (deflection > 32° or adjacent to a long straight edge > 4× chord).
  const isCorner: boolean[] = new Array(n).fill(false);
  const edgeLen: number[] = new Array(n);
  for (let i = 0; i < n; i += 1) {
    edgeLen[i] = dist2(pts[i], pts[(i + 1) % n]);
  }
  const cosSharp = Math.cos((32 * Math.PI) / 180);
  for (let i = 0; i < n; i += 1) {
    const prev = pts[(i - 1 + n) % n];
    const cur = pts[i];
    const next = pts[(i + 1) % n];
    const lPrev = edgeLen[(i - 1 + n) % n];
    const lNext = edgeLen[i];
    if (lPrev <= 1e-6 || lNext <= 1e-6) {
      isCorner[i] = true;
      continue;
    }
    const ux = (cur[0] - prev[0]) / lPrev;
    const uy = (cur[1] - prev[1]) / lPrev;
    const vx = (next[0] - cur[0]) / lNext;
    const vy = (next[1] - cur[1]) / lNext;
    const dot = ux * vx + uy * vy;
    // Also mark transitions between a long straight edge and a short tessellated arc chord.
    const ratio = Math.max(lPrev, lNext) / Math.min(lPrev, lNext);
    if (dot < cosSharp || ratio > 2.2) {
      isCorner[i] = true;
    }
  }

  // Find a corner index to start walking from (so we don't split an arc across index 0).
  const startIdx = isCorner.indexOf(true);
  const ordered: Uv[] =
    startIdx > 0 ? [...pts.slice(startIdx), ...pts.slice(0, startIdx)] : pts.slice();
  const orderedCorners: boolean[] =
    startIdx > 0 ? [...isCorner.slice(startIdx), ...isCorner.slice(0, startIdx)] : isCorner.slice();

  const tryFitArcRun = (run: Uv[]): { a: Uv; b: Uv; mid: Uv } | null => {
    if (run.length < 4) return null;
    const a = run[0];
    const b = run[run.length - 1];
    const mid = run[Math.floor(run.length / 2)];
    if (dist2(a, b) <= 1e-4) return null;
    const fitted = fitArc(a, b, mid);
    if (!fitted || !Number.isFinite(fitted.radius) || fitted.radius < 0.05 || fitted.radius > 5000) {
      return null;
    }
    const sweep = Math.abs(fitted.endAng - fitted.startAng);
    if (sweep < (6 * Math.PI) / 180 || sweep > Math.PI * 1.95) return null;
    const tol = Math.max(0.025, fitted.radius * 0.008);
    // Verify every vertex in the run lies on the fitted circle and turns monotonically.
    const ccw = fitted.endAng > fitted.startAng;
    let prevSign = 0;
    for (let k = 0; k < run.length; k += 1) {
      const r = dist2(run[k], fitted.center);
      if (Math.abs(r - fitted.radius) > tol) return null;
      if (k > 0 && k < run.length - 1) {
        const ax = run[k][0] - run[k - 1][0];
        const ay = run[k][1] - run[k - 1][1];
        const bx = run[k + 1][0] - run[k][0];
        const by = run[k + 1][1] - run[k][1];
        const cross = ax * by - ay * bx;
        if (Math.abs(cross) > 1e-6) {
          const sign = cross > 0 ? 1 : -1;
          if (prevSign !== 0 && sign !== prevSign) return null;
          prevSign = sign;
        }
      }
    }
    // Check chord midpoints stay close to the arc as well (guards against wrong-way arcs).
    if ((ccw && prevSign < 0) || (!ccw && prevSign > 0)) return null;
    return { a, b, mid: arcRimPoint(fitted.center, fitted.radius, a, b, ccw) };
  };

  const primitives: FittedPrimitive[] = [];
  let i = 0;
  while (i < n) {
    // Walk to the next corner (or end of loop)
    let j = i + 1;
    while (j < n && !orderedCorners[j]) {
      j += 1;
    }
    const endVertex = j < n ? ordered[j] : ordered[0];
    const run: Uv[] = [];
    for (let k = i; k < j; k += 1) run.push(ordered[k]);
    run.push(endVertex);

    if (run.length === 2) {
      primitives.push({ kind: 'line', a: run[0], b: run[1] });
    } else {
      const wholeArc = tryFitArcRun(run);
      if (wholeArc) {
        primitives.push({ kind: 'arc', a: wholeArc.a, b: wholeArc.b, mid: wholeArc.mid });
      } else {
        // Greedy arc sub-fitting along smooth runs (e.g. S-curves or compound fillets)
        let s = 0;
        while (s < run.length - 1) {
          let bestEnd = -1;
          let bestArc: { a: Uv; b: Uv; mid: Uv } | null = null;
          for (let e = run.length - 1; e >= s + 3; e -= 1) {
            const cand = tryFitArcRun(run.slice(s, e + 1));
            if (cand) {
              bestEnd = e;
              bestArc = cand;
              break;
            }
          }
          if (bestArc && bestEnd > s) {
            primitives.push({ kind: 'arc', a: bestArc.a, b: bestArc.b, mid: bestArc.mid });
            s = bestEnd;
          } else {
            primitives.push({ kind: 'line', a: run[s], b: run[s + 1] });
            s += 1;
          }
        }
      }
    }
    i = j;
  }

  return primitives;
}

function buildOffsetResultFromLoops(loops: Uv[][]): OffsetResult | null {
  if (loops.length === 0) return null;
  const out = emptyResult();
  for (const loop of loops) {
    const circle = fitCircleLoop(loop);
    if (circle && circle.radius >= MIN_RADIUS_OR_DIM) {
      const id = mintId('cir_');
      out.circles.push({
        id,
        center: [circle.center[0], circle.center[1]],
        radius: toExpression(`${formatSketchMm(circle.radius)} mm`, 'length'),
        centerId: `${id}_c`,
      });
      out.preview.push({ kind: 'circle', center: circle.center, radius: circle.radius });
      continue;
    }

    const primitives = fitPrimitivesFromLoop(loop);
    if (primitives.length === 0) continue;

    const created: { p1Id: string; p2Id: string }[] = [];
    for (const prim of primitives) {
      if (prim.kind === 'line') {
        if (dist2(prim.a, prim.b) <= 1e-4) continue;
        const id = mintId('line_');
        const ent = makeLineEntity(id, prim.a, prim.b);
        out.lines.push(ent);
        out.preview.push({ kind: 'line', a: prim.a, b: prim.b });
        created.push({ p1Id: ent.p1 ?? `${id}_p1`, p2Id: ent.p2 ?? `${id}_p2` });
      } else {
        const id = mintId('arc_');
        const ent = makeArcEntity(id, prim.a, prim.b, prim.mid);
        out.arcs.push(ent);
        out.preview.push({ kind: 'polyline', points: arcPolygonPoints(prim.a, prim.b, prim.mid, 36) });
        created.push({ p1Id: ent.p1 ?? `${id}_p1`, p2Id: ent.p2 ?? `${id}_p2` });
      }
    }
    for (let i = 0; i < created.length; i += 1) {
      const cur = created[i];
      const next = created[(i + 1) % created.length];
      out.constraints.push({
        id: mintId('con_'),
        kind: 'coincident',
        refs: [cur.p2Id, next.p1Id],
      });
    }
  }
  return out.lines.length + out.circles.length + out.arcs.length > 0 ? out : null;
}

function expandPolygonLoop(loop: Uv[], signedMm: number): OffsetResult | null {
  const ccw = orientLoopCcw(loop);
  if (ccw.length < 3) return null;

  const circle = fitCircleLoop(ccw);
  if (circle) {
    const newR = circle.radius + signedMm;
    if (newR < MIN_RADIUS_OR_DIM) return null;
    const id = mintId('cir_');
    const c: SketchCircle = {
      id,
      center: [circle.center[0], circle.center[1]],
      radius: toExpression(`${formatSketchMm(newR)} mm`, 'length'),
      centerId: `${id}_c`,
    };
    const out = emptyResult();
    out.circles.push(c);
    out.preview.push({ kind: 'circle', center: circle.center, radius: newR });
    return out;
  }

  // Primary path: ClipperOffset resolves all concave self-intersections & merges notches
  // cleanly, and fitPrimitivesFromLoop turns smooth chord runs back into real SketchArcs.
  const clipped = clipperOffsetLoop(ccw, signedMm);
  if (clipped !== null) {
    return buildOffsetResultFromLoops(clipped);
  }

  // Fallback when Clipper is unavailable in a minimal runtime.
  const raws: OffsetRaw[] = [];
  for (let i = 0; i < ccw.length; i += 1) {
    const a = ccw[i];
    const b = ccw[(i + 1) % ccw.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len <= 1e-6) continue;
    const nx = dy / len;
    const ny = -dx / len;
    raws.push({
      kind: 'line',
      a: [a[0] + nx * signedMm, a[1] + ny * signedMm],
      b: [b[0] + nx * signedMm, b[1] + ny * signedMm],
      nx,
      ny,
    });
  }
  return buildEntitiesFromRaws(raws, true, signedMm, false);
}

/**
 * Computes offset sketch geometry (lines, circles, arcs, constraints) and viewport preview
 * for a selected sketch curve/chain/loop or solid face outline loop.
 */
export function computeOffsetGeometry(
  sketch: SketchRecord,
  target: OffsetTarget,
  signedMm: number,
  ctx: EvalContext,
): OffsetResult | null {
  if (!Number.isFinite(signedMm) || Math.abs(signedMm) < 1e-4) return null;

  if (target.kind === 'outline') {
    const loop = sketch.outline[target.index];
    if (!loop) return null;
    return expandPolygonLoop(loop, signedMm);
  }

  if (target.ids.length === 1) {
    const circle = sketch.circles.find((c) => c.id === target.ids[0]);
    if (circle) {
      try {
        const r = lengthMm(circle.radius, ctx);
        const newR = r + signedMm;
        if (newR < MIN_RADIUS_OR_DIM) return null;
        const id = mintId('cir_');
        const out = emptyResult();
        out.circles.push({
          id,
          center: [circle.center[0], circle.center[1]],
          radius: toExpression(`${formatSketchMm(newR)} mm`, 'length'),
          centerId: `${id}_c`,
        });
        out.constraints.push({
          id: mintId('con_'),
          kind: 'concentric',
          refs: [circle.id, id],
        });
        out.preview.push({ kind: 'circle', center: circle.center, radius: newR });
        return out;
      } catch {
        return null;
      }
    }
    const spline = sketch.splines.find((s) => s.id === target.ids[0]);
    if (spline) return offsetSplineGeometry(spline, signedMm);
  }

  const chain = resolveOrderedChain(sketch, target.ids, ctx);
  if (!chain || chain.items.length === 0) return null;

  // Single disconnected line or arc
  if (chain.items.length === 1 && !chain.closed) {
    const it = chain.items[0];
    if (it.kind === 'line') {
      const dx = it.b[0] - it.a[0];
      const dy = it.b[1] - it.a[1];
      const len = Math.hypot(dx, dy);
      if (len <= 1e-6) return null;
      const nx = -dy / len;
      const ny = dx / len;
      const na: Uv = [it.a[0] + nx * signedMm, it.a[1] + ny * signedMm];
      const nb: Uv = [it.b[0] + nx * signedMm, it.b[1] + ny * signedMm];
      const id = mintId('line_');
      const out = emptyResult();
      out.lines.push(makeLineEntity(id, na, nb));
      out.constraints.push({
        id: mintId('con_'),
        kind: 'parallel',
        refs: [it.id, id],
      });
      out.preview.push({ kind: 'line', a: na, b: nb });
      return out;
    }
    if (it.center && it.radius != null && it.ccw != null) {
      const newR = it.radius + signedMm;
      if (newR < MIN_RADIUS_OR_DIM) return null;
      const scale = newR / it.radius;
      const na: Uv = [
        it.center[0] + (it.a[0] - it.center[0]) * scale,
        it.center[1] + (it.a[1] - it.center[1]) * scale,
      ];
      const nb: Uv = [
        it.center[0] + (it.b[0] - it.center[0]) * scale,
        it.center[1] + (it.b[1] - it.center[1]) * scale,
      ];
      const rim = arcRimPoint(it.center, newR, na, nb, it.ccw);
      const id = mintId('arc_');
      const out = emptyResult();
      out.arcs.push(makeArcEntity(id, na, nb, rim));
      out.constraints.push({
        id: mintId('con_'),
        kind: 'concentric',
        refs: [it.id, id],
      });
      out.preview.push({ kind: 'polyline', points: arcPolygonPoints(na, nb, rim, 48) });
      return out;
    }
  }

  // Multi-segment closed loop or open connected chain
  const raws: OffsetRaw[] = [];
  for (const it of chain.items) {
    if (it.kind === 'line') {
      const dx = it.b[0] - it.a[0];
      const dy = it.b[1] - it.a[1];
      const len = Math.hypot(dx, dy);
      if (len <= 1e-6) continue;
      // Closed CCW loop -> outward normal (dy, -dx)/len; open chain -> left-hand normal (-dy, dx)/len
      const nx = chain.closed ? dy / len : -dy / len;
      const ny = chain.closed ? -dx / len : dx / len;
      raws.push({
        kind: 'line',
        sourceId: it.id,
        a: [it.a[0] + nx * signedMm, it.a[1] + ny * signedMm],
        b: [it.b[0] + nx * signedMm, it.b[1] + ny * signedMm],
        nx,
        ny,
      });
    } else if (it.center && it.radius != null && it.ccw != null) {
      let newR: number;
      if (chain.closed) {
        // Loop is oriented CCW: CCW arcs curve around an interior center (+signedMm expands outward),
        // while CW arcs curve around an exterior center (-signedMm expands outward).
        newR = it.ccw ? it.radius + signedMm : it.radius - signedMm;
      } else {
        // For open chain with left-hand normal: CCW arc turns left (center is on left), so +signed shrinks radius
        newR = it.ccw ? it.radius - signedMm : it.radius + signedMm;
      }
      if (newR < MIN_RADIUS_OR_DIM) return null;
      const scale = newR / it.radius;
      const na: Uv = [
        it.center[0] + (it.a[0] - it.center[0]) * scale,
        it.center[1] + (it.a[1] - it.center[1]) * scale,
      ];
      const nb: Uv = [
        it.center[0] + (it.b[0] - it.center[0]) * scale,
        it.center[1] + (it.b[1] - it.center[1]) * scale,
      ];
      raws.push({
        kind: 'arc',
        sourceId: it.id,
        a: na,
        b: nb,
        center: it.center,
        radius: newR,
        ccw: it.ccw,
      });
    }
  }

  return buildEntitiesFromRaws(raws, chain.closed, signedMm, true);
}

function mergeOffsetResults(parts: (OffsetResult | null)[]): OffsetResult | null {
  const valid = parts.filter((p): p is OffsetResult => p !== null);
  if (valid.length === 0) return null;
  const out = emptyResult();
  for (const part of valid) {
    out.lines.push(...part.lines);
    out.circles.push(...part.circles);
    out.arcs.push(...part.arcs);
    if (part.splines?.length) out.splines!.push(...part.splines);
    out.constraints.push(...part.constraints);
    out.dimensions.push(...part.dimensions);
    out.preview.push(...part.preview);
  }
  return out;
}

/**
 * Computes offset geometry for oneSide, symmetric (+d and -d), or twoSides (+d1 and -d2).
 */
export function computeOffsetForMode(
  sketch: SketchRecord,
  target: OffsetTarget,
  mode: OffsetMode,
  signedMm1: number,
  signedMm2: number,
  ctx: EvalContext,
): OffsetResult | null {
  if (mode === 'oneSide') {
    return computeOffsetGeometry(sketch, target, signedMm1, ctx);
  }
  if (mode === 'symmetric') {
    return mergeOffsetResults([
      computeOffsetGeometry(sketch, target, signedMm1, ctx),
      computeOffsetGeometry(sketch, target, -signedMm1, ctx),
    ]);
  }
  return mergeOffsetResults([
    computeOffsetGeometry(sketch, target, signedMm1, ctx),
    computeOffsetGeometry(sketch, target, -signedMm2, ctx),
  ]);
}

