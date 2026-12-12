/** 3-point arc on the sketch: start point, end point, and point on arc (peak/radius). */

export type ArcMode = 'threePoint' | 'center';

export interface FittedArc {
  center: [number, number];
  radius: number;
  startAng: number;
  endAng: number;
}

/** Peak of the arc: chord midpoint offset along the side the cursor is on. */
export function arcPeakPoint(
  a: [number, number],
  b: [number, number],
  cursor: [number, number],
): [number, number] | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6) return null;
  const nx = -dy / chord;
  const ny = dx / chord;
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  let h = (cursor[0] - mx) * nx + (cursor[1] - my) * ny;
  if (Math.abs(h) < 0.05) h = h >= 0 ? 0.05 : -0.05;
  return [mx + nx * h, my + ny * h];
}

/** Fit an analytic circular arc passing through points a, c, b in that order. */
export function fitArc(
  a: [number, number],
  b: [number, number],
  c: [number, number],
): FittedArc | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-10) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const center: [number, number] = [ux, uy];
  const radius = Math.hypot(center[0] - a[0], center[1] - a[1]);
  if (radius < 1e-6 || !Number.isFinite(radius)) return null;

  const tau = Math.PI * 2;
  const wrap = (ang: number) => {
    const t = ang % tau;
    return t < 0 ? t + tau : t;
  };
  const startAng = wrap(Math.atan2(a[1] - uy, a[0] - ux));
  const midAng = wrap(Math.atan2(c[1] - uy, c[0] - ux));
  const endAng = wrap(Math.atan2(b[1] - uy, b[0] - ux));
  const ccw = (from: number, to: number) => {
    let delta = to - from;
    if (delta < 0) delta += tau;
    return delta;
  };
  const sweepEnd = ccw(startAng, endAng);
  const sweepMid = ccw(startAng, midAng);
  if (sweepMid <= sweepEnd + 1e-4) {
    return { center, radius, startAng, endAng: startAng + sweepEnd };
  }
  return { center, radius, startAng, endAng: startAng - (tau - sweepEnd) };
}

/**
 * Generate 2D points along the arc from start to end through peak c.
 * Default 48 segments ensures smooth curves and seamless extrusion into cylinders.
 */
export function arcPolygonPoints(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  segments = 48,
): [number, number][] {
  const fitted = fitArc(a, b, c);
  if (!fitted) return [a, c, b];
  const { center, radius, startAng, endAng } = fitted;
  const sweep = endAng - startAng;
  const count = Math.max(8, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * Math.max(12, segments)));
  const points: [number, number][] = [];
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const ang = startAng + sweep * t;
    points.push([
      center[0] + Math.cos(ang) * radius,
      center[1] + Math.sin(ang) * radius,
    ]);
  }
  return points;
}

/** Get live radius for HUD display while dragging an arc peak. */
export function arcLiveRadius(
  a: [number, number],
  b: [number, number],
  cursor: [number, number],
): number {
  const peak = arcPeakPoint(a, b, cursor) ?? cursor;
  const fitted = fitArc(a, b, peak);
  if (fitted) return fitted.radius;
  return Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
}

/**
 * True geometric midpoint of the arc curve: bisector of the swept angle, on the radius.
 * `solvedArc` is `[cx, cy, r, startAng, endAng, ccwSign?]`.
 * Uses `start + (end - start) / 2` so CW arcs (end < start) stay on the swept side — no flip.
 */
export function arcRadiusHandleUv(solvedArc: number[]): [number, number] | null {
  if (solvedArc.length < 5) return null;
  const [cx, cy, r, startAng, endAng] = solvedArc;
  if (!(r > 1e-9) || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  if (!Number.isFinite(startAng) || !Number.isFinite(endAng)) return null;
  const midAng = startAng + (endAng - startAng) * 0.5;
  return [cx + Math.cos(midAng) * r, cy + Math.sin(midAng) * r];
}

/** Sample an arc from solved center/radius/angles (same parameterization as the radius handle). */
export function arcPolygonFromSolved(solvedArc: number[], segments = 48): [number, number][] | null {
  if (solvedArc.length < 5) return null;
  const [cx, cy, r, startAng, endAng] = solvedArc;
  if (!(r > 1e-9) || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  if (!Number.isFinite(startAng) || !Number.isFinite(endAng)) return null;
  const sweep = endAng - startAng;
  const count = Math.max(8, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * Math.max(12, segments)));
  const points: [number, number][] = [];
  for (let i = 0; i <= count; i++) {
    const ang = startAng + sweep * (i / count);
    points.push([cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]);
  }
  return points;
}

/**
 * Perpendicular distance up from the chord center (midpoint) to the peak of the arc.
 */
export function arcLiveHeight(
  a: [number, number],
  b: [number, number],
  cursor: [number, number],
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6) return 0;
  const nx = -dy / chord;
  const ny = dx / chord;
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  return (cursor[0] - mx) * nx + (cursor[1] - my) * ny;
}

export interface ArcTangentSeg {
  a: [number, number];
  b: [number, number];
}

export interface ArcTangentCurve {
  center: [number, number];
  a: [number, number];
  b: [number, number];
  mid: [number, number];
  radius: number;
  closed?: boolean;
}

export interface ArcPeakTangentSnap {
  uv: [number, number];
  radius: number;
  height: number;
  targets: Array<
    | { kind: 'line'; a: [number, number]; b: [number, number] }
    | {
        kind: 'arc';
        center: [number, number];
        a: [number, number];
        b: [number, number];
        mid: [number, number];
        radius: number;
        closed?: boolean;
      }
  >;
}

/**
 * Snap the 3rd (bulge/peak) point of a 3-point arc to exact tangency against any
 * sketch line, host body edge, or arc/circle meeting endpoint `a` or `b`.
 */
export function snapArcPeakTangent(
  a: [number, number],
  b: [number, number],
  cursor: [number, number],
  segments: readonly ArcTangentSeg[],
  arcs: readonly ArcTangentCurve[],
  tol: number,
): ArcPeakTangentSnap | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-5 || !(tol > 0)) return null;

  const mx = (a[0] + b[0]) * 0.5;
  const my = (a[1] + b[1]) * 0.5;
  const nx = -dy / chord;
  const ny = dx / chord;
  const hCur = (cursor[0] - mx) * nx + (cursor[1] - my) * ny;
  const side = hCur >= 0 ? 1 : -1;
  const endTol = Math.max(1e-2, chord * 1e-4);

  const nearPt = (p: [number, number], q: [number, number]) =>
    Math.hypot(p[0] - q[0], p[1] - q[1]) <= endTol;

  interface Candidate {
    hTan: number;
    radius: number;
    err: number;
    target: ArcPeakTangentSnap['targets'][number];
  }
  const candidates: Candidate[] = [];

  const testDirection = (
    endPt: [number, number],
    dirX: number,
    dirY: number,
    target: ArcPeakTangentSnap['targets'][number],
  ) => {
    const len = Math.hypot(dirX, dirY);
    if (len < 1e-6) return;
    const ux = dirX / len;
    const uy = dirY / len;
    // Circle center C(t) = M + t*n is tangent to direction u at endPt iff (C(t) - endPt) · u = 0
    const denom = nx * ux + ny * uy;
    if (Math.abs(denom) < 1e-3) return;
    const t = -((mx - endPt[0]) * ux + (my - endPt[1]) * uy) / denom;
    const radius = Math.hypot(chord * 0.5, t);
    if (!Number.isFinite(radius) || radius < 1e-4 || radius > chord * 20) return;
    const hTan = t + side * radius;
    if (hTan * side <= 1e-4) return;
    const err = Math.abs(hCur - hTan);
    if (err <= tol) {
      candidates.push({ hTan, radius, err, target });
    }
  };

  for (const seg of segments) {
    const sLen = Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]);
    if (sLen < 1e-5) continue;
    // Skip the chord itself if an existing edge connects a <-> b directly
    if ((nearPt(seg.a, a) && nearPt(seg.b, b)) || (nearPt(seg.a, b) && nearPt(seg.b, a))) continue;
    const target: ArcPeakTangentSnap['targets'][number] = { kind: 'line', a: seg.a, b: seg.b };
    if (nearPt(seg.a, a) || nearPt(seg.b, a)) {
      testDirection(a, seg.b[0] - seg.a[0], seg.b[1] - seg.a[1], target);
    }
    if (nearPt(seg.a, b) || nearPt(seg.b, b)) {
      testDirection(b, seg.b[0] - seg.a[0], seg.b[1] - seg.a[1], target);
    }
  }

  for (const arc of arcs) {
    if (arc.radius < 1e-4) continue;
    const target: ArcPeakTangentSnap['targets'][number] = {
      kind: 'arc',
      center: arc.center,
      a: arc.a,
      b: arc.b,
      mid: arc.mid,
      radius: arc.radius,
      closed: arc.closed,
    };
    const testArcEnd = (endPt: [number, number]) => {
      const rx = endPt[0] - arc.center[0];
      const ry = endPt[1] - arc.center[1];
      if (Math.abs(Math.hypot(rx, ry) - arc.radius) > endTol) return;
      if (!arc.closed && !nearPt(endPt, arc.a) && !nearPt(endPt, arc.b)) return;
      testDirection(endPt, -ry, rx, target);
    };
    testArcEnd(a);
    testArcEnd(b);
  }

  if (candidates.length === 0) return null;
  candidates.sort((c1, c2) => c1.err - c2.err);
  const best = candidates[0]!;
  const targets: ArcPeakTangentSnap['targets'] = [];
  for (const c of candidates) {
    if (Math.abs(c.hTan - best.hTan) <= Math.max(1e-2, tol * 0.15)) {
      targets.push(c.target);
    }
  }
  return {
    uv: [mx + nx * best.hTan, my + ny * best.hTan],
    radius: best.radius,
    height: best.hTan,
    targets,
  };
}
