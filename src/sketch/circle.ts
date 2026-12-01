/** Center-and-radius, 2-point diameter, or 3-point perimeter circle on the sketch. */
export type CircleMode = 'center' | 'twoPoint' | 'threePoint';

/** Fit a circle through three distinct non-collinear 2D points. */
export function circleFrom3Points(
  a: [number, number],
  b: [number, number],
  c: [number, number],
): { center: [number, number]; radius: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-8) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const center: [number, number] = [ux, uy];
  const radius = Math.hypot(center[0] - a[0], center[1] - a[1]);
  if (radius < 1e-4 || !Number.isFinite(radius)) return null;
  return { center, radius };
}

/**
 * Calculate circle parameters (center, radius, diameter) based on mode,
 * committed draft points, and current cursor.
 */
export function fitCircle(
  mode: CircleMode,
  draft: [number, number][],
  cursor: [number, number],
): { center: [number, number]; radius: number; diameter: number } | null {
  if (mode === 'center') {
    if (draft.length < 1) return null;
    const center = draft[0];
    const radius = Math.hypot(cursor[0] - center[0], cursor[1] - center[1]);
    if (radius < 1e-4) return null;
    return { center, radius, diameter: radius * 2 };
  }
  if (mode === 'twoPoint') {
    if (draft.length < 1) return null;
    const a = draft[0];
    const b = cursor;
    const diameter = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const radius = diameter / 2;
    if (radius < 1e-4) return null;
    const center: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return { center, radius, diameter };
  }
  if (mode === 'threePoint') {
    if (draft.length < 2) return null;
    const fitted = circleFrom3Points(draft[0], draft[1], cursor);
    if (!fitted) return null;
    return { center: fitted.center, radius: fitted.radius, diameter: fitted.radius * 2 };
  }
  return null;
}

/**
 * Generate 2D points along the circumference of a circle.
 * Default 48 segments provides a smooth outline and fast tessellation.
 */
export function circlePolygonPoints(
  center: [number, number],
  radius: number,
  segments = 48,
): [number, number][] {
  if (radius < 1e-4) return [];
  const points: [number, number][] = [];
  const count = Math.max(12, segments);
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2;
    points.push([
      center[0] + Math.cos(angle) * radius,
      center[1] + Math.sin(angle) * radius,
    ]);
  }
  return points;
}

/** Get live diameter for HUD display. */
export function circleLiveDiameter(
  mode: CircleMode,
  draft: [number, number][],
  cursor: [number, number],
): number {
  const fitted = fitCircle(mode, draft, cursor);
  if (fitted) return fitted.diameter;
  if (draft.length >= 1) {
    return Math.hypot(cursor[0] - draft[0][0], cursor[1] - draft[0][1]);
  }
  return 0;
}

/** Fit a circle from all points in a loop if they all lie on a circle. */
export function detectCircle(uv: [number, number][]): { center: [number, number]; radius: number } | null {
  if (uv.length < 8) return null;
  let su = 0;
  let sv = 0;
  for (const [u, v] of uv) {
    su += u;
    sv += v;
  }
  const cu = su / uv.length;
  const cv = sv / uv.length;
  let rSum = 0;
  const rs: number[] = [];
  for (const [u, v] of uv) {
    const r = Math.hypot(u - cu, v - cv);
    rs.push(r);
    rSum += r;
  }
  const avgR = rSum / uv.length;
  if (avgR < 1e-4) return null;
  for (const r of rs) {
    if (Math.abs(r - avgR) > 0.05 * avgR && Math.abs(r - avgR) > 0.05) return null;
  }
  return { center: [cu, cv], radius: avgR };
}

/** Check if a loop contains circular arcs or is a full circle. */
export function hasArcsOrCircle(uv: [number, number][]): boolean {
  if (detectCircle(uv) != null) return true;
  const N = uv.length;
  if (N < 6) return false;
  for (let i = 0; i < N; i++) {
    const p0 = uv[i];
    const p1 = uv[(i + 1) % N];
    const p2 = uv[(i + 2) % N];
    const seg1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const seg2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const circle = circleFrom3Points(p0, p1, p2);
    if (circle && circle.radius >= 0.2 && circle.radius <= 1e5 && seg1 <= 0.45 * circle.radius && seg2 <= 0.45 * circle.radius) {
      let count = 3;
      while (i + count < N) {
        const prev = uv[(i + count - 1) % N];
        const curr = uv[(i + count) % N];
        const seg = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
        if (seg > 0.45 * circle.radius) break;
        const dist = Math.abs(Math.hypot(curr[0] - circle.center[0], curr[1] - circle.center[1]) - circle.radius);
        if (dist > 0.08 * circle.radius && dist > 0.08) break;
        count++;
      }
      if (count >= 6) return true;
    }
  }
  return false;
}

/** Find all circular arcs (or full circle) in a loop. */
export function findArcsInLoop(uv: [number, number][]): { center: [number, number]; radius: number }[] {
  const full = detectCircle(uv);
  if (full) return [full];
  const N = uv.length;
  if (N < 6) return [];
  const arcs: { center: [number, number]; radius: number }[] = [];
  for (let i = 0; i < N; i++) {
    const p0 = uv[i];
    const p1 = uv[(i + 1) % N];
    const p2 = uv[(i + 2) % N];
    const seg1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const seg2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const circle = circleFrom3Points(p0, p1, p2);
    if (circle && circle.radius >= 0.2 && circle.radius <= 1e5 && seg1 <= 0.45 * circle.radius && seg2 <= 0.45 * circle.radius) {
      let count = 3;
      while (i + count < N) {
        const prev = uv[(i + count - 1) % N];
        const curr = uv[(i + count) % N];
        const seg = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
        if (seg > 0.45 * circle.radius) break;
        const dist = Math.abs(Math.hypot(curr[0] - circle.center[0], curr[1] - circle.center[1]) - circle.radius);
        if (dist > 0.08 * circle.radius && dist > 0.08) break;
        count++;
      }
      if (count >= 6) {
        const exists = arcs.some(
          (a) =>
            Math.abs(a.radius - circle.radius) <= 0.1 * circle.radius &&
            Math.hypot(a.center[0] - circle.center[0], a.center[1] - circle.center[1]) <= 0.1 * circle.radius,
        );
        if (!exists) arcs.push(circle);
        i += count - 1;
      }
    }
  }
  return arcs;
}
