/** Catmull-Rom 1D interpolation between p1 and p2 with neighbor control points p0 and p3. */
export function catmullRom1d(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/** Sample a Catmull-Rom spline in 2D sketch coordinates. */
export function sampleSplinePoints(
  points: readonly [number, number][],
  closed = false,
  samplesPerSeg = 16,
): [number, number][] {
  const n = points.length;
  if (n < 2) return points.map((p) => [p[0], p[1]]);
  if (n === 2 && !closed) return [[points[0][0], points[0][1]], [points[1][0], points[1][1]]];
  const at = (i: number): [number, number] => {
    if (closed) return points[((i % n) + n) % n];
    return points[Math.max(0, Math.min(n - 1, i))];
  };
  const segCount = closed ? n : n - 1;
  const out: [number, number][] = [];
  for (let i = 0; i < segCount; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let s = 0; s < samplesPerSeg; s++) {
      const t = s / samplesPerSeg;
      out.push([
        catmullRom1d(p0[0], p1[0], p2[0], p3[0], t),
        catmullRom1d(p0[1], p1[1], p2[1], p3[1], t),
      ]);
    }
  }
  const end = closed ? at(0) : at(n - 1);
  out.push([end[0], end[1]]);
  return out;
}

/** Chords returned as [start, end] segments from sampled spline polyline. */
export function splineSegments(
  points: readonly [number, number][],
  closed = false,
  samplesPerSeg = 16,
): Array<[[number, number], [number, number]]> {
  const poly = sampleSplinePoints(points, closed, samplesPerSeg);
  const segs: Array<[[number, number], [number, number]]> = [];
  for (let i = 0; i < poly.length - 1; i++) {
    segs.push([poly[i], poly[i + 1]]);
  }
  return segs;
}

function pointToSegDist(
  p: readonly [number, number],
  a: readonly [number, number],
  b: readonly [number, number],
): { dist: number; t: number; proj: [number, number] } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-12) {
    return { dist: Math.hypot(p[0] - a[0], p[1] - a[1]), t: 0, proj: [a[0], a[1]] };
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  const proj: [number, number] = [a[0] + dx * t, a[1] + dy * t];
  return { dist: Math.hypot(p[0] - proj[0], p[1] - proj[1]), t, proj };
}

/** Distance from a 2D sketch point to a Catmull-Rom spline polyline. */
export function distanceToSpline(
  points: readonly [number, number][],
  uv: readonly [number, number],
  closed = false,
  samplesPerSeg = 16,
): number {
  const poly = sampleSplinePoints(points, closed, samplesPerSeg);
  if (poly.length === 0) return Infinity;
  if (poly.length === 1) return Math.hypot(uv[0] - poly[0][0], uv[1] - poly[0][1]);
  let best = Infinity;
  for (let i = 0; i < poly.length - 1; i++) {
    const d = pointToSegDist(uv, poly[i], poly[i + 1]).dist;
    if (d < best) best = d;
  }
  return best;
}

/**
 * Finds the best chord insertion index for adding a new fit point onto an existing spline.
 * Returns `insertIndex` in `[1, points.length]` and the projected/clamped UV point.
 */
export function nearestSplineInsert(
  points: readonly [number, number][],
  uv: readonly [number, number],
  closed = false,
): { insertIndex: number; point: [number, number] } | null {
  const n = points.length;
  if (n < 2) return null;
  const segCount = closed ? n : n - 1;
  let bestDist = Infinity;
  let bestIndex = 1;
  let bestPoint: [number, number] = [uv[0], uv[1]];

  const samplesPerSeg = 16;
  const at = (i: number): [number, number] => {
    if (closed) return points[((i % n) + n) % n];
    return points[Math.max(0, Math.min(n - 1, i))];
  };

  for (let i = 0; i < segCount; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    let prev: [number, number] = [p1[0], p1[1]];
    for (let s = 1; s <= samplesPerSeg; s++) {
      const t = s / samplesPerSeg;
      const cur: [number, number] = [
        catmullRom1d(p0[0], p1[0], p2[0], p3[0], t),
        catmullRom1d(p0[1], p1[1], p2[1], p3[1], t),
      ];
      const hit = pointToSegDist(uv, prev, cur);
      if (hit.dist < bestDist) {
        bestDist = hit.dist;
        bestIndex = i + 1;
        // Clamp away from exact endpoints when projecting onto chord
        const chordHit = pointToSegDist(uv, p1, p2);
        const clampedT = Math.max(0.05, Math.min(0.95, chordHit.t));
        const dx = p2[0] - p1[0];
        const dy = p2[1] - p1[1];
        // Prefer the user's clicked UV unless right on top of a fit point, so double-click places the fit point right on the curve where clicked
        bestPoint =
          Math.hypot(hit.proj[0] - p1[0], hit.proj[1] - p1[1]) < 1e-3 ||
          Math.hypot(hit.proj[0] - p2[0], hit.proj[1] - p2[1]) < 1e-3
            ? [p1[0] + dx * clampedT, p1[1] + dy * clampedT]
            : [hit.proj[0], hit.proj[1]];
      }
      prev = cur;
    }
  }
  return { insertIndex: bestIndex, point: bestPoint };
}

/** Tolerance in sketch UV units for snapping/closing a draft spline onto its start point. */
export function splineCloseTolerance(points: readonly [number, number][]): number {
  if (points.length < 3) return 0;
  let totalChord = 0;
  for (let i = 1; i < points.length; i++) {
    totalChord += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  const avgChord = totalChord / (points.length - 1);
  return Math.max(0.25, Math.min(avgChord * 0.12, 1.5));
}

