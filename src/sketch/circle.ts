/** Center-and-radius, 2-point diameter, 3-point perimeter, or 2/3-tangent circle on the sketch. */
export type CircleMode = 'center' | 'twoPoint' | 'threePoint' | 'twoTangent' | 'threeTangent';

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

/** 2D primitive used by 2-Tangent and 3-Tangent circle solvers. */
export type TangentCurve2D =
  | { kind: 'line'; id: string; a: [number, number]; b: [number, number] }
  | { kind: 'circle'; id: string; center: [number, number]; radius: number };

function lineNormalOffset(a: [number, number], b: [number, number]): { nx: number; ny: number; d: number } | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-8) return null;
  const nx = -dy / len;
  const ny = dx / len;
  return { nx, ny, d: nx * a[0] + ny * a[1] };
}

function isTangentToCurve(center: [number, number], radius: number, c: TangentCurve2D, tol = 1e-2): boolean {
  if (!Number.isFinite(radius) || radius < 1e-4) return false;
  if (c.kind === 'line') {
    const ln = lineNormalOffset(c.a, c.b);
    if (!ln) return false;
    const dist = Math.abs(ln.nx * center[0] + ln.ny * center[1] - ln.d);
    return Math.abs(dist - radius) <= tol;
  }
  const dc = Math.hypot(center[0] - c.center[0], center[1] - c.center[1]);
  return Math.abs(dc - (c.radius + radius)) <= tol || Math.abs(dc - Math.abs(c.radius - radius)) <= tol;
}

/** Intersect two lines: a1*x + b1*y = c1 and a2*x + b2*y = c2. */
function intersectLines(
  a1: number,
  b1: number,
  c1: number,
  a2: number,
  b2: number,
  c2: number,
): [number, number] | null {
  const det = a1 * b2 - a2 * b1;
  if (Math.abs(det) < 1e-10) return null;
  return [(c1 * b2 - c2 * b1) / det, (a1 * c2 - a2 * c1) / det];
}

/** Intersect line (nx*x + ny*y = d, unit normal) with circle (cx, cy, r). */
function intersectLineCircle(
  nx: number,
  ny: number,
  d: number,
  cx: number,
  cy: number,
  r: number,
): [number, number][] {
  if (r < 0) return [];
  const signedDist = nx * cx + ny * cy - d;
  const disc = r * r - signedDist * signedDist;
  if (disc < -1e-6) return [];
  const px = cx - signedDist * nx;
  const py = cy - signedDist * ny;
  if (disc <= 1e-10) return [[px, py]];
  const h = Math.sqrt(Math.max(0, disc));
  const tx = -ny;
  const ty = nx;
  return [
    [px + tx * h, py + ty * h],
    [px - tx * h, py - ty * h],
  ];
}

/** Intersect two circles (c1, r1) and (c2, r2). */
function intersectCircles(
  c1: [number, number],
  r1: number,
  c2: [number, number],
  r2: number,
): [number, number][] {
  if (r1 < 0 || r2 < 0) return [];
  const dx = c2[0] - c1[0];
  const dy = c2[1] - c1[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-8) return [];
  if (d > r1 + r2 + 1e-6 || d < Math.abs(r1 - r2) - 1e-6) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = r1 * r1 - a * a;
  const px = c1[0] + (a * dx) / d;
  const py = c1[1] + (a * dy) / d;
  if (h2 <= 1e-10) return [[px, py]];
  const h = Math.sqrt(Math.max(0, h2));
  const rx = (-dy * h) / d;
  const ry = (dx * h) / d;
  return [
    [px + rx, py + ry],
    [px - rx, py - ry],
  ];
}

/** Candidate centers of circles of fixed radius `R` tangent to both `c1` and `c2`. */
function twoTangentCandidatesForRadius(
  c1: TangentCurve2D,
  c2: TangentCurve2D,
  R: number,
): [number, number][] {
  if (!Number.isFinite(R) || R < 1e-4) return [];
  const out: [number, number][] = [];
  if (c1.kind === 'line' && c2.kind === 'line') {
    const l1 = lineNormalOffset(c1.a, c1.b);
    const l2 = lineNormalOffset(c2.a, c2.b);
    if (!l1 || !l2) return [];
    for (const s1 of [-1, 1]) {
      for (const s2 of [-1, 1]) {
        const pt = intersectLines(l1.nx, l1.ny, l1.d + s1 * R, l2.nx, l2.ny, l2.d + s2 * R);
        if (pt) out.push(pt);
      }
    }
    return out;
  }
  if (c1.kind === 'line' && c2.kind === 'circle') {
    const l1 = lineNormalOffset(c1.a, c1.b);
    if (!l1) return [];
    const radii = [c2.radius + R, Math.abs(c2.radius - R)];
    for (const s1 of [-1, 1]) {
      for (const cr of radii) {
        out.push(...intersectLineCircle(l1.nx, l1.ny, l1.d + s1 * R, c2.center[0], c2.center[1], cr));
      }
    }
    return out;
  }
  if (c1.kind === 'circle' && c2.kind === 'line') {
    return twoTangentCandidatesForRadius(c2, c1, R);
  }
  if (c1.kind === 'circle' && c2.kind === 'circle') {
    const r1s = [c1.radius + R, Math.abs(c1.radius - R)];
    const r2s = [c2.radius + R, Math.abs(c2.radius - R)];
    for (const ra of r1s) {
      for (const rb of r2s) {
        out.push(...intersectCircles(c1.center, ra, c2.center, rb));
      }
    }
    return out;
  }
  return out;
}

/**
 * Fit a circle tangent to two curves (`c1`, `c2`) using `cursor` to choose the branch
 * and (when `fixedRadius` is null/undefined) to determine the circle size.
 */
export function fitTwoTangentCircle(
  c1: TangentCurve2D,
  c2: TangentCurve2D,
  cursor: [number, number],
  fixedRadius?: number | null,
): { center: [number, number]; radius: number; diameter: number } | null {
  if (fixedRadius != null && Number.isFinite(fixedRadius) && fixedRadius >= 1e-4) {
    const candidates = twoTangentCandidatesForRadius(c1, c2, fixedRadius);
    let best: [number, number] | null = null;
    let bestDist = Infinity;
    for (const center of candidates) {
      if (!isTangentToCurve(center, fixedRadius, c1, Math.max(1e-2, fixedRadius * 1e-3))) continue;
      if (!isTangentToCurve(center, fixedRadius, c2, Math.max(1e-2, fixedRadius * 1e-3))) continue;
      const d = Math.hypot(center[0] - cursor[0], center[1] - cursor[1]);
      if (d < bestDist) {
        bestDist = d;
        best = center;
      }
    }
    if (!best) return null;
    return { center: best, radius: fixedRadius, diameter: fixedRadius * 2 };
  }

  // Analytic Line + Line: project cursor onto the angle bisectors (or midline if parallel)
  if (c1.kind === 'line' && c2.kind === 'line') {
    const l1 = lineNormalOffset(c1.a, c1.b);
    const l2 = lineNormalOffset(c2.a, c2.b);
    if (!l1 || !l2) return null;
    const vertex = intersectLines(l1.nx, l1.ny, l1.d, l2.nx, l2.ny, l2.d);
    if (!vertex) {
      // Parallel lines: fixed radius = half the separation
      const dot = l1.nx * l2.nx + l1.ny * l2.ny;
      const d2Aligned = dot >= 0 ? l2.d : -l2.d;
      const sep = Math.abs(l1.d - d2Aligned);
      const radius = sep / 2;
      if (radius < 1e-4) return null;
      const midD = (l1.d + d2Aligned) / 2;
      const curD = l1.nx * cursor[0] + l1.ny * cursor[1];
      const center: [number, number] = [
        cursor[0] + (midD - curD) * l1.nx,
        cursor[1] + (midD - curD) * l1.ny,
      ];
      return { center, radius, diameter: radius * 2 };
    }
    // Two perpendicular bisector directions
    const bisectors: [number, number][] = [];
    const bx1 = l1.nx + l2.nx;
    const by1 = l1.ny + l2.ny;
    const bl1 = Math.hypot(bx1, by1);
    if (bl1 > 1e-8) bisectors.push([bx1 / bl1, by1 / bl1]);
    const bx2 = l1.nx - l2.nx;
    const by2 = l1.ny - l2.ny;
    const bl2 = Math.hypot(bx2, by2);
    if (bl2 > 1e-8) bisectors.push([bx2 / bl2, by2 / bl2]);

    let best: { center: [number, number]; radius: number; score: number } | null = null;
    for (const [bx, by] of bisectors) {
      const t = (cursor[0] - vertex[0]) * bx + (cursor[1] - vertex[1]) * by;
      const cx = vertex[0] + bx * t;
      const cy = vertex[1] + by * t;
      const radius = Math.abs(l1.nx * cx + l1.ny * cy - l1.d);
      if (radius < 1e-4) continue;
      const score = Math.hypot(cx - cursor[0], cy - cursor[1]);
      if (!best || score < best.score) {
        best = { center: [cx, cy], radius, score };
      }
    }
    if (!best) return null;
    return { center: best.center, radius: best.radius, diameter: best.radius * 2 };
  }

  // Line + Circle or Circle + Circle: estimate radius from cursor distance to both curves, then refine
  const distToCurve = (pt: [number, number], c: TangentCurve2D): number => {
    if (c.kind === 'line') {
      const ln = lineNormalOffset(c.a, c.b);
      return ln ? Math.abs(ln.nx * pt[0] + ln.ny * pt[1] - ln.d) : 0;
    }
    return Math.abs(Math.hypot(pt[0] - c.center[0], pt[1] - c.center[1]) - c.radius);
  };
  const d1 = distToCurve(cursor, c1);
  const d2 = distToCurve(cursor, c2);
  const rApprox = Math.max(0.1, (d1 + d2) / 2);

  type Cand = { center: [number, number]; radius: number; score: number };
  let best: Cand | null = null;
  const pickBetter = (R: number, cur: Cand | null): Cand | null => {
    let next = cur;
    const cands = twoTangentCandidatesForRadius(c1, c2, R);
    for (const center of cands) {
      const score = Math.hypot(center[0] - cursor[0], center[1] - cursor[1]);
      if (!next || score < next.score) {
        next = { center, radius: R, score };
      }
    }
    return next;
  };

  // Coarse search around rApprox + wider range
  const minR = Math.max(0.05, rApprox * 0.25);
  const maxR = Math.max(rApprox * 2.5, rApprox + 10);
  const steps = 28;
  for (let i = 0; i <= steps; i += 1) {
    best = pickBetter(minR + ((maxR - minR) * i) / steps, best);
  }
  // Local golden-section refinement around best radius
  if (best) {
    let lo = Math.max(1e-3, best.radius - (maxR - minR) / steps);
    let hi = best.radius + (maxR - minR) / steps;
    for (let iter = 0; iter < 16; iter += 1) {
      const m1 = lo + (hi - lo) * 0.382;
      const m2 = lo + (hi - lo) * 0.618;
      const scoreAt = (R: number) => {
        let s = Infinity;
        for (const center of twoTangentCandidatesForRadius(c1, c2, R)) {
          const d = Math.hypot(center[0] - cursor[0], center[1] - cursor[1]);
          if (d < s) s = d;
        }
        return s;
      };
      if (scoreAt(m1) < scoreAt(m2)) hi = m2;
      else lo = m1;
    }
    best = pickBetter((lo + hi) / 2, best);
  }
  if (!best) return null;
  return { center: best.center, radius: best.radius, diameter: best.radius * 2 };
}

/**
 * Solve 3x3 linear system A * [x, y, r]^T = rhs.
 */
function solve3x3(
  a00: number, a01: number, a02: number, b0: number,
  a10: number, a11: number, a12: number, b1: number,
  a20: number, a21: number, a22: number, b2: number,
): [number, number, number] | null {
  const det =
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20);
  if (Math.abs(det) < 1e-10) return null;
  const x =
    (b0 * (a11 * a22 - a12 * a21) -
      a01 * (b1 * a22 - a12 * b2) +
      a02 * (b1 * a21 - a11 * b2)) /
    det;
  const y =
    (a00 * (b1 * a22 - a12 * b2) -
      b0 * (a10 * a22 - a12 * a20) +
      a02 * (a10 * b2 - b1 * a20)) /
    det;
  const r =
    (a00 * (a11 * b2 - b1 * a21) -
      a01 * (a10 * b2 - b1 * a20) +
      b0 * (a10 * a21 - a11 * a20)) /
    det;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(r)) return null;
  return [x, y, r];
}

/**
 * Exact Apollonius solver: fit a circle tangent to three curves (any mix of lines, arcs, and circles),
 * picking the valid solution whose center is closest to `hintUv`.
 */
export function fitThreeTangentCircle(
  c1: TangentCurve2D,
  c2: TangentCurve2D,
  c3: TangentCurve2D,
  hintUv: [number, number],
): { center: [number, number]; radius: number; diameter: number } | null {
  const curves = [c1, c2, c3];
  const lines = curves.filter((c): c is Extract<TangentCurve2D, { kind: 'line' }> => c.kind === 'line');
  const circles = curves.filter((c): c is Extract<TangentCurve2D, { kind: 'circle' }> => c.kind === 'circle');
  const solutions: { center: [number, number]; radius: number }[] = [];

  if (lines.length === 3) {
    const lns = lines.map((l) => lineNormalOffset(l.a, l.b));
    if (lns.some((l) => !l)) return null;
    const [l0, l1, l2] = lns as { nx: number; ny: number; d: number }[];
    // 4 distinct sign patterns up to global sign flip
    const signs: [number, number, number][] = [
      [1, 1, 1],
      [1, 1, -1],
      [1, -1, 1],
      [-1, 1, 1],
    ];
    for (const [s0, s1, s2] of signs) {
      const sol = solve3x3(
        l0.nx, l0.ny, -s0, l0.d,
        l1.nx, l1.ny, -s1, l1.d,
        l2.nx, l2.ny, -s2, l2.d,
      );
      if (sol) {
        const [x, y, r] = sol;
        const absR = Math.abs(r);
        if (absR >= 1e-4) solutions.push({ center: [x, y], radius: absR });
      }
    }
  } else {
    // At least one circle. Build 2 linear equations in (x, y, R) + 1 quadratic equation from circles[0].
    // Linear eqs: A_i * x + B_i * y = C_i + D_i * R
    const base = circles[0];
    const [x0, y0] = base.center;
    const r0 = base.radius;

    for (const s0 of [-1, 1]) {
      for (const s1 of [-1, 1]) {
        for (const s2 of [-1, 1]) {
          const linEqs: { A: number; B: number; C: number; D: number }[] = [];
          const otherSigns = [s1, s2];
          let signIdx = 0;

          for (const ln of lines) {
            const p = lineNormalOffset(ln.a, ln.b);
            if (!p) continue;
            const s = otherSigns[signIdx++];
            // p.nx * x + p.ny * y = p.d + s * R
            linEqs.push({ A: p.nx, B: p.ny, C: p.d, D: s });
          }
          for (let ci = 1; ci < circles.length; ci += 1) {
            const oc = circles[ci];
            const s = otherSigns[signIdx++];
            // Subtract (x - x0)^2 + (y - y0)^2 = (R + s0*r0)^2 from (x - xi)^2 + (y - yi)^2 = (R + s*ri)^2
            // 2(x0 - xi)x + 2(y0 - yi)y = (x0^2 + y0^2 - xi^2 - yi^2) + (s^2*ri^2 - s0^2*r0^2) + 2*(s*ri - s0*r0)*R
            const A = 2 * (x0 - oc.center[0]);
            const B = 2 * (y0 - oc.center[1]);
            const C =
              x0 * x0 + y0 * y0 - oc.center[0] * oc.center[0] - oc.center[1] * oc.center[1] +
              (oc.radius * oc.radius - r0 * r0);
            const D = 2 * (s * oc.radius - s0 * r0);
            linEqs.push({ A, B, C, D });
          }

          if (linEqs.length !== 2) continue;
          const [e1, e2] = linEqs;
          const det = e1.A * e2.B - e2.A * e1.B;
          if (Math.abs(det) < 1e-10) continue;

          // x(R) = px + qx * R, y(R) = py + qy * R
          const px = (e1.C * e2.B - e2.C * e1.B) / det;
          const qx = (e1.D * e2.B - e2.D * e1.B) / det;
          const py = (e1.A * e2.C - e2.A * e1.C) / det;
          const qy = (e1.A * e2.D - e2.A * e1.D) / det;

          // Substitute into (x - x0)^2 + (y - y0)^2 = (R + s0*r0)^2
          const dx0 = px - x0;
          const dy0 = py - y0;
          const qa = qx * qx + qy * qy - 1;
          const qb = 2 * (dx0 * qx + dy0 * qy - s0 * r0);
          const qc = dx0 * dx0 + dy0 * dy0 - r0 * r0;

          const roots: number[] = [];
          if (Math.abs(qa) < 1e-10) {
            if (Math.abs(qb) > 1e-10) roots.push(-qc / qb);
          } else {
            const disc = qb * qb - 4 * qa * qc;
            if (disc >= -1e-6) {
              const sq = Math.sqrt(Math.max(0, disc));
              roots.push((-qb + sq) / (2 * qa), (-qb - sq) / (2 * qa));
            }
          }
          for (const R of roots) {
            if (!Number.isFinite(R) || R < 1e-4) continue;
            const cx = px + qx * R;
            const cy = py + qy * R;
            solutions.push({ center: [cx, cy], radius: R });
          }
        }
      }
    }
  }

  let best: { center: [number, number]; radius: number; dist: number } | null = null;
  for (const sol of solutions) {
    const tol = Math.max(1e-2, sol.radius * 1e-3);
    if (!isTangentToCurve(sol.center, sol.radius, c1, tol)) continue;
    if (!isTangentToCurve(sol.center, sol.radius, c2, tol)) continue;
    if (!isTangentToCurve(sol.center, sol.radius, c3, tol)) continue;
    const dist = Math.hypot(sol.center[0] - hintUv[0], sol.center[1] - hintUv[1]);
    if (
      !best ||
      dist < best.dist - 1e-3 ||
      (Math.abs(dist - best.dist) <= 1e-3 && sol.radius < best.radius)
    ) {
      best = { center: sol.center, radius: sol.radius, dist };
    }
  }
  if (!best) return null;
  return { center: best.center, radius: best.radius, diameter: best.radius * 2 };
}
