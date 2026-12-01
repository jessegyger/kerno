/** A drag rectangle in pixels. Right-to-left is a crossing box. */
export interface Marquee {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export function marqueeBounds(box: Marquee) {
  return {
    left: Math.min(box.x0, box.x1),
    right: Math.max(box.x0, box.x1),
    top: Math.min(box.y0, box.y1),
    bottom: Math.max(box.y0, box.y1),
    crossing: box.x1 < box.x0,
  };
}

export function pointSegmentDistance(px: number, py: number, a: ScreenPoint, b: ScreenPoint): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-8) return Math.hypot(px - a.x, py - a.y);
  const t = Math.max(0, Math.min(1, ((px - a.x) * abx + (py - a.y) * aby) / len2));
  return Math.hypot(px - (a.x + abx * t), py - (a.y + aby * t));
}

function inside(x: number, y: number, left: number, right: number, top: number, bottom: number): boolean {
  return x >= left && x <= right && y >= top && y <= bottom;
}

function crosses(a: ScreenPoint, b: ScreenPoint, c: ScreenPoint, d: ScreenPoint): boolean {
  const side = (p: ScreenPoint, q: ScreenPoint, r: ScreenPoint) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const ab = side(a, b, c) * side(a, b, d);
  const cd = side(c, d, a) * side(c, d, b);
  return ab < 0 && cd < 0;
}

/**
 * Left-to-right keeps a stroke only when every point is inside.
 * Right-to-left keeps a stroke that touches the box.
 */
export function strokeInMarquee(points: ScreenPoint[], box: Marquee): boolean {
  if (points.length < 2) return false;
  const { left, right, top, bottom, crossing } = marqueeBounds(box);
  const contains = (p: ScreenPoint) => inside(p.x, p.y, left, right, top, bottom);
  if (!crossing) return points.every(contains);
  if (points.some(contains)) return true;
  const edges: [ScreenPoint, ScreenPoint][] = [
    [{ x: left, y: top }, { x: right, y: top }],
    [{ x: right, y: top }, { x: right, y: bottom }],
    [{ x: right, y: bottom }, { x: left, y: bottom }],
    [{ x: left, y: bottom }, { x: left, y: top }],
  ];
  for (let i = 1; i < points.length; i += 1) {
    for (const [c, d] of edges) {
      if (crosses(points[i - 1], points[i], c, d)) return true;
    }
  }
  return false;
}

/** Closest stroke under the pointer, with the hit parameter on that polyline. */
export interface NearestStrokeHit<T> {
  item: T;
  /** Index of the segment start in `points` (hit lies on points[seg]→points[seg+1]). */
  seg: number;
  /** 0..1 along that segment. */
  t: number;
  dist: number;
}

function pointSegmentHit(
  px: number,
  py: number,
  a: ScreenPoint,
  b: ScreenPoint,
): { dist: number; t: number } {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-8) return { dist: Math.hypot(px - a.x, py - a.y), t: 0 };
  const t = Math.max(0, Math.min(1, ((px - a.x) * abx + (py - a.y) * aby) / len2));
  return { dist: Math.hypot(px - (a.x + abx * t), py - (a.y + aby * t)), t };
}

/** The closest stroke within `maxPx`, including where on the polyline. */
export function nearestStrokeHit<T>(
  px: number,
  py: number,
  strokes: { item: T; points: ScreenPoint[] }[],
  maxPx: number,
): NearestStrokeHit<T> | null {
  let best: NearestStrokeHit<T> | null = null;
  let bestDist = maxPx;
  for (const stroke of strokes) {
    const pts = stroke.points;
    if (pts.length < 2) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (px < minX - bestDist || px > maxX + bestDist || py < minY - bestDist || py > maxY + bestDist) {
      continue;
    }
    for (let i = 1; i < pts.length; i += 1) {
      const hit = pointSegmentHit(px, py, pts[i - 1], pts[i]);
      if (hit.dist <= bestDist) {
        bestDist = hit.dist;
        best = { item: stroke.item, seg: i - 1, t: hit.t, dist: hit.dist };
      }
    }
  }
  return best;
}

/** The closest stroke within `maxPx`, or null. */
export function nearestStroke<T>(
  px: number,
  py: number,
  strokes: { item: T; points: ScreenPoint[] }[],
  maxPx: number,
): T | null {
  return nearestStrokeHit(px, py, strokes, maxPx)?.item ?? null;
}

export interface PlaneOriginNormal {
  origin: { x: number; y: number; z: number };
  normal: { x: number; y: number; z: number };
}

/** True when every world point of a curve lies within `tolMm` of the sketch plane. */
export function isWorldCurveOnPlane(
  points: readonly { x: number; y: number; z: number }[],
  frame: PlaneOriginNormal,
  tolMm = 0.15,
): boolean {
  if (points.length === 0) return false;
  for (const pt of points) {
    const dist = Math.abs(
      (pt.x - frame.origin.x) * frame.normal.x +
        (pt.y - frame.origin.y) * frame.normal.y +
        (pt.z - frame.origin.z) * frame.normal.z,
    );
    if (dist > tolMm) return false;
  }
  return true;
}

/**
 * Pick the best visible constraint/dimension curve at `(px, py)`:
 * - Only accepts sketch lines belonging to `targetSketchId`
 * - Only accepts solid edges lying on `targetFrame` (never below-plane or vertical edges)
 * - Breaks near-ties (< 1.5 px) in favor of an already-projected sketch line, otherwise picks truly closest.
 */
export function pickBestConstraintCurve<
  T extends { kind: 'line'; sketchId: string } | { kind: 'edge'; bodyId: string; edgeName: string },
>(
  px: number,
  py: number,
  maxPx: number,
  curves: readonly {
    item: T;
    worldPoints: readonly { x: number; y: number; z: number }[];
    screenPoints: ScreenPoint[];
  }[],
  targetSketchId: string | null,
  targetFrame: PlaneOriginNormal | null,
): { item: T; screenPoints: ScreenPoint[]; worldPoints: [number, number, number][] } | null {
  const lineCands: { item: T; screenPoints: ScreenPoint[]; worldPoints: [number, number, number][] }[] = [];
  const edgeCands: { item: T; screenPoints: ScreenPoint[]; worldPoints: [number, number, number][] }[] = [];

  for (const c of curves) {
    if (c.screenPoints.length < 2) continue;
    let span2 = 0;
    for (let i = 1; i < c.screenPoints.length; i += 1) {
      const dx = c.screenPoints[i].x - c.screenPoints[i - 1].x;
      const dy = c.screenPoints[i].y - c.screenPoints[i - 1].y;
      span2 += dx * dx + dy * dy;
    }
    if (span2 < 1) continue;

    if (c.item.kind === 'line') {
      if (targetSketchId && c.item.sketchId !== targetSketchId) continue;
      lineCands.push({
        item: c.item,
        screenPoints: c.screenPoints,
        worldPoints: c.worldPoints.map((p) => [p.x, p.y, p.z]),
      });
    } else {
      if (targetFrame && !isWorldCurveOnPlane(c.worldPoints, targetFrame)) continue;
      edgeCands.push({
        item: c.item,
        screenPoints: c.screenPoints,
        worldPoints: c.worldPoints.map((p) => [p.x, p.y, p.z]),
      });
    }
  }

  const lineHit = nearestStrokeHit(
    px,
    py,
    lineCands.map((c, idx) => ({ item: idx, points: c.screenPoints })),
    maxPx,
  );
  const edgeHit = nearestStrokeHit(
    px,
    py,
    edgeCands.map((c, idx) => ({ item: idx, points: c.screenPoints })),
    maxPx,
  );
  if (lineHit && edgeHit) {
    return edgeHit.dist + 1.5 < lineHit.dist
      ? edgeCands[edgeHit.item]
      : lineCands[lineHit.item];
  }
  if (lineHit) return lineCands[lineHit.item];
  if (edgeHit) return edgeCands[edgeHit.item];
  return null;
}
