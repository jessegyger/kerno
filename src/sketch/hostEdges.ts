/**
 * Solid edges that lie on the sketch plane, as snap targets.
 * Tessellated faces break one edge into short chords. Straight runs grow back to
 * corner-to-corner. A run that lies on a circle becomes one arc: its ends, the middle
 * of that visible arc, and the circle center. A fillet is that kind of arc.
 */
import { circleFrom3Points } from './circle';

export interface UvSeg {
  a: [number, number];
  b: [number, number];
}

const COLLINEAR = 0.9998;

/**
 * How much of a tessellation chord an arc fit may hide, in sketch units (mm).
 * Scaling this with the radius alone lets a straight run pass as an arc metres across:
 * the chords are then dropped as that arc's chords, and the border loses its snap line.
 * A real arc keeps its error under this cap once tessellated; one that does not falls
 * back to its chords, which still snap.
 */
const MAX_FIT_TOL = 0.6;

function fitTol(radius: number, floor: number, scale: number): number {
  return Math.min(Math.max(floor, radius * scale), MAX_FIT_TOL);
}

interface SegMeta {
  dx: number;
  dy: number;
  len: number;
  invLen: number;
}

/** Cap for O(N^2) collinear merging so dense imported STEP files never freeze sketching. */
const MAX_MERGE_SEGMENTS = 1200;

export function mergeCollinearEdges(segments: UvSeg[], tol = 1e-3): UvSeg[] {
  if (segments.length > MAX_MERGE_SEGMENTS) {
    return segments.slice(0, MAX_MERGE_SEGMENTS);
  }
  const used = new Set<number>();
  const meta: SegMeta[] = segments.map((seg) => {
    const dx = seg.b[0] - seg.a[0];
    const dy = seg.b[1] - seg.a[1];
    const len = Math.hypot(dx, dy);
    return { dx, dy, len, invLen: len > 1e-9 ? 1 / len : 0 };
  });
  const out: UvSeg[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    if (used.has(i)) continue;
    out.push(growEdge(segments, meta, i, used, tol));
  }
  return dedupeSegments(out);
}

function growEdge(
  segments: UvSeg[],
  meta: SegMeta[],
  seed: number,
  used: Set<number>,
  tol: number,
): UvSeg {
  const seedA = segments[seed].a;
  const seedB = segments[seed].b;
  const seedMeta = meta[seed];
  const seedLen = seedMeta.len;
  if (seedLen < 1e-9) {
    used.add(seed);
    return { a: seedA, b: seedB };
  }
  const ux = seedMeta.dx * seedMeta.invLen;
  const uy = seedMeta.dy * seedMeta.invLen;
  const tolSq = tol * tol;
  let minT = 0;
  let maxT = seedLen;
  used.add(seed);
  let grew = true;
  let guard = 0;
  while (grew && guard < segments.length + 2) {
    grew = false;
    guard += 1;
    for (let i = 0; i < segments.length; i += 1) {
      if (used.has(i)) continue;
      const m = meta[i];
      if (m.invLen === 0) continue;
      if (Math.abs(ux * (m.dx * m.invLen) + uy * (m.dy * m.invLen)) < COLLINEAR) continue;
      const sa = segments[i].a;
      const sb = segments[i].b;
      const tsa = (sa[0] - seedA[0]) * ux + (sa[1] - seedA[1]) * uy;
      const tsb = (sb[0] - seedA[0]) * ux + (sb[1] - seedA[1]) * uy;
      const perpAx = sa[0] - seedA[0] - tsa * ux;
      const perpAy = sa[1] - seedA[1] - tsa * uy;
      if (perpAx * perpAx + perpAy * perpAy > tolSq) continue;
      const perpBx = sb[0] - seedA[0] - tsb * ux;
      const perpBy = sb[1] - seedA[1] - tsb * uy;
      if (perpBx * perpBx + perpBy * perpBy > tolSq) continue;
      const segMin = Math.min(tsa, tsb);
      const segMax = Math.max(tsa, tsb);
      if (segMin > maxT + tol || segMax < minT - tol) continue;
      used.add(i);
      if (segMin < minT) {
        minT = segMin;
        grew = true;
      }
      if (segMax > maxT) {
        maxT = segMax;
        grew = true;
      }
    }
  }
  return {
    a: [seedA[0] + ux * minT, seedA[1] + uy * minT],
    b: [seedA[0] + ux * maxT, seedA[1] + uy * maxT],
  };
}

function sameEdge(a: UvSeg, b: UvSeg): boolean {
  const near = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-3;
  return (near(a.a, b.a) && near(a.b, b.b)) || (near(a.a, b.b) && near(a.b, b.a));
}

export interface PlaneFrame {
  origin: [number, number, number];
  x: [number, number, number];
  y: [number, number, number];
  normal: [number, number, number];
}

export interface WireEdgeLike {
  points: ArrayLike<number>;
  isSeam?: boolean;
  splitsCoplanar?: boolean;
}

/**
 * Solid B-rep wire edges that lie completely on the sketch plane.
 * Much faster than scanning every face's triangle mesh on dense imported parts.
 */
export function wireEdgesOnPlane(
  edges: readonly WireEdgeLike[],
  frame: PlaneFrame,
  tol = 0.4,
): UvSeg[] {
  const ox = frame.origin[0];
  const oy = frame.origin[1];
  const oz = frame.origin[2];
  const nx = frame.normal[0];
  const ny = frame.normal[1];
  const nz = frame.normal[2];
  const xx = frame.x[0];
  const xy = frame.x[1];
  const xz = frame.x[2];
  const yx = frame.y[0];
  const yy = frame.y[1];
  const yz = frame.y[2];

  const raw: UvSeg[] = [];
  for (const edge of edges) {
    if (edge.isSeam || edge.splitsCoplanar || edge.points.length < 6) continue;
    const pts = edge.points;
    const x0 = pts[0] - ox;
    const y0 = pts[1] - oy;
    const z0 = pts[2] - oz;
    if (Math.abs(x0 * nx + y0 * ny + z0 * nz) > tol) continue;

    let allOnPlane = true;
    for (let i = 3; i + 2 < pts.length; i += 3) {
      const x = pts[i] - ox;
      const y = pts[i + 1] - oy;
      const z = pts[i + 2] - oz;
      if (Math.abs(x * nx + y * ny + z * nz) > tol) {
        allOnPlane = false;
        break;
      }
    }
    if (!allOnPlane) continue;

    let prevU = x0 * xx + y0 * xy + z0 * xz;
    let prevV = x0 * yx + y0 * yy + z0 * yz;
    for (let i = 3; i + 2 < pts.length; i += 3) {
      const x = pts[i] - ox;
      const y = pts[i + 1] - oy;
      const z = pts[i + 2] - oz;
      const u = x * xx + y * xy + z * xz;
      const v = x * yx + y * yy + z * yz;
      if ((u - prevU) * (u - prevU) + (v - prevV) * (v - prevV) >= 1e-8) {
        raw.push({ a: [prevU, prevV], b: [u, v] });
        prevU = u;
        prevV = v;
      }
    }
  }
  return raw;
}

export interface OccluderFaceLike {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}

/**
 * Projects off-plane solid B-rep wire edges onto the sketch plane along `frame.normal`
 * when viewed straight-on, keeping only edges that are not occluded behind opaque faces
 * closer to the camera.
 */
/** Caps for O(E * T) off-plane projection so dense STEP files never lock up the UI thread. */
const MAX_PROJECTED_EDGES = 600;
const MAX_PROJECTED_TRIS = 8000;

export function projectedWireEdges(
  edges: readonly WireEdgeLike[],
  faces: readonly OccluderFaceLike[],
  frame: PlaneFrame,
  camSide: 1 | -1,
  planeTol = 0.4,
): UvSeg[] {
  if (edges.length > MAX_PROJECTED_EDGES) return [];
  let estTris = 0;
  for (const face of faces) {
    estTris += Math.floor(face.indices.length / 3);
    if (estTris > MAX_PROJECTED_TRIS) return [];
  }
  const ox = frame.origin[0];
  const oy = frame.origin[1];
  const oz = frame.origin[2];
  const nx = frame.normal[0];
  const ny = frame.normal[1];
  const nz = frame.normal[2];
  const xx = frame.x[0];
  const xy = frame.x[1];
  const xz = frame.x[2];
  const yx = frame.y[0];
  const yy = frame.y[1];
  const yz = frame.y[2];

  interface TriProj {
    au: number;
    av: number;
    ad: number;
    bu: number;
    bv: number;
    bd: number;
    cu: number;
    cv: number;
    cd: number;
    denom: number;
    minU: number;
    maxU: number;
    minV: number;
    maxV: number;
    maxD: number;
  }

  const tris: TriProj[] = [];
  for (const face of faces) {
    const pos = face.positions;
    const idx = face.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const ia = idx[i] * 3;
      const ib = idx[i + 1] * 3;
      const ic = idx[i + 2] * 3;
      if (ia + 2 >= pos.length || ib + 2 >= pos.length || ic + 2 >= pos.length) continue;

      const ax = pos[ia] - ox;
      const ay = pos[ia + 1] - oy;
      const az = pos[ia + 2] - oz;
      const au = ax * xx + ay * xy + az * xz;
      const av = ax * yx + ay * yy + az * yz;
      const ad = (ax * nx + ay * ny + az * nz) * camSide;

      const bx = pos[ib] - ox;
      const by = pos[ib + 1] - oy;
      const bz = pos[ib + 2] - oz;
      const bu = bx * xx + by * xy + bz * xz;
      const bv = bx * yx + by * yy + bz * yz;
      const bd = (bx * nx + by * ny + bz * nz) * camSide;

      const cx = pos[ic] - ox;
      const cy = pos[ic + 1] - oy;
      const cz = pos[ic + 2] - oz;
      const cu = cx * xx + cy * xy + cz * xz;
      const cv = cx * yx + cy * yy + cz * yz;
      const cd = (cx * nx + cy * ny + cz * nz) * camSide;

      const denom = (bu - au) * (cv - av) - (bv - av) * (cu - au);
      if (Math.abs(denom) <= 1e-4) continue; // Vertical wall triangle viewed edge-on

      tris.push({
        au,
        av,
        ad,
        bu,
        bv,
        bd,
        cu,
        cv,
        cd,
        denom,
        minU: Math.min(au, bu, cu),
        maxU: Math.max(au, bu, cu),
        minV: Math.min(av, bv, cv),
        maxV: Math.max(av, bv, cv),
        maxD: Math.max(ad, bd, cd),
      });
    }
  }

  const isPointOccluded = (u: number, v: number, d: number): boolean => {
    for (let i = 0; i < tris.length; i += 1) {
      const t = tris[i];
      if (t.maxD <= d + 0.45) continue;
      if (u < t.minU || u > t.maxU || v < t.minV || v > t.maxV) continue;
      const w1 = ((u - t.au) * (t.cv - t.av) - (v - t.av) * (t.cu - t.au)) / t.denom;
      const w2 = ((t.bu - t.au) * (v - t.av) - (t.bv - t.av) * (u - t.au)) / t.denom;
      const w0 = 1 - w1 - w2;
      if (w0 > 1e-4 && w1 > 1e-4 && w2 > 1e-4) {
        const triDepth = w0 * t.ad + w1 * t.bd + w2 * t.cd;
        if (triDepth > d + 0.45) return true;
      }
    }
    return false;
  };

  const out: UvSeg[] = [];
  for (const edge of edges) {
    if (edge.isSeam || edge.splitsCoplanar || edge.points.length < 6) continue;
    const pts = edge.points;
    const count = Math.floor(pts.length / 3);
    const uvPts: Array<[number, number, number]> = [];
    let allOnPlane = true;
    let totalUvLen = 0;
    for (let i = 0; i < count; i += 1) {
      const x = pts[i * 3] - ox;
      const y = pts[i * 3 + 1] - oy;
      const z = pts[i * 3 + 2] - oz;
      const d = (x * nx + y * ny + z * nz) * camSide;
      if (Math.abs(d) > planeTol) allOnPlane = false;
      const u = x * xx + y * xy + z * xz;
      const v = x * yx + y * yy + z * yz;
      if (i > 0) {
        const prev = uvPts[i - 1];
        totalUvLen += Math.hypot(u - prev[0], v - prev[1]);
      }
      uvPts.push([u, v, d]);
    }
    if (allOnPlane || totalUvLen < 1e-2) continue;

    let visible = tris.length === 0;
    if (!visible) {
      if (uvPts.length === 2) {
        const [a, b] = uvPts;
        for (const t of [0.25, 0.5, 0.75]) {
          if (!isPointOccluded(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)) {
            visible = true;
            break;
          }
        }
      } else {
        const sampleIndices = [
          Math.floor((uvPts.length - 1) * 0.25),
          Math.floor((uvPts.length - 1) * 0.5),
          Math.floor((uvPts.length - 1) * 0.75),
        ];
        for (const idx of sampleIndices) {
          const p = uvPts[idx];
          if (!isPointOccluded(p[0], p[1], p[2])) {
            visible = true;
            break;
          }
        }
      }
    }
    if (!visible) continue;

    let prev = uvPts[0];
    for (let i = 1; i < uvPts.length; i += 1) {
      const cur = uvPts[i];
      if ((cur[0] - prev[0]) * (cur[0] - prev[0]) + (cur[1] - prev[1]) * (cur[1] - prev[1]) >= 1e-8) {
        out.push({ a: [prev[0], prev[1]], b: [cur[0], cur[1]] });
        prev = cur;
      }
    }
  }
  return out;
}

/**
 * Boundary edges of the triangles that lie on the sketch plane.
 * A side face that only touches the plane along one edge is left out.
 */
export function faceEdgesOnPlane(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  frame: PlaneFrame,
  tol = 0.4,
): UvSeg[] {
  const onPlane = (index: number) => {
    const x = positions[index * 3] - frame.origin[0];
    const y = positions[index * 3 + 1] - frame.origin[1];
    const z = positions[index * 3 + 2] - frame.origin[2];
    return Math.abs(x * frame.normal[0] + y * frame.normal[1] + z * frame.normal[2]) <= tol;
  };
  const uvOf = (index: number): [number, number] => {
    const x = positions[index * 3] - frame.origin[0];
    const y = positions[index * 3 + 1] - frame.origin[1];
    const z = positions[index * 3 + 2] - frame.origin[2];
    return [x * frame.x[0] + y * frame.x[1] + z * frame.x[2], x * frame.y[0] + y * frame.y[1] + z * frame.y[2]];
  };
  const count = new Map<string, { a: number; b: number; n: number }>();
  const keyOf = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    if (!tri.every(onPlane)) continue;
    for (let k = 0; k < 3; k += 1) {
      const a = tri[k];
      const b = tri[(k + 1) % 3];
      if (a === b) continue;
      const key = keyOf(a, b);
      const found = count.get(key);
      if (found) found.n += 1;
      else count.set(key, { a, b, n: 1 });
    }
  }
  const raw: UvSeg[] = [];
  for (const edge of count.values()) {
    if (edge.n !== 1) continue;
    raw.push({ a: uvOf(edge.a), b: uvOf(edge.b) });
  }
  return mergeCollinearEdges(raw);
}

/** One circular body edge on the sketch plane. `mid` is the middle of the visible arc. */
export interface HostArc {
  center: [number, number];
  radius: number;
  a: [number, number];
  b: [number, number];
  mid: [number, number];
  closed: boolean;
}

type Uv = [number, number];
type Chain = { points: Uv[]; closed: boolean };

const distUv = (a: Uv, b: Uv) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function wrap2pi(angle: number): number {
  let a = angle;
  while (a < 0) a += Math.PI * 2;
  while (a >= Math.PI * 2) a -= Math.PI * 2;
  return a;
}

/** How far the path bends at `b`, in radians. 0 is straight. */
function turnAngle(a: Uv, b: Uv, c: Uv): number {
  const d1x = a[0] - b[0];
  const d1y = a[1] - b[1];
  const d2x = c[0] - b[0];
  const d2y = c[1] - b[1];
  const l1 = Math.hypot(d1x, d1y);
  const l2 = Math.hypot(d2x, d2y);
  if (l1 < 1e-9 || l2 < 1e-9) return 0;
  const dot = Math.min(1, Math.max(-1, (d1x * d2x + d1y * d2y) / (l1 * l2)));
  return Math.PI - Math.acos(dot);
}

function turnSign(a: Uv, b: Uv, c: Uv): number {
  const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
  if (Math.abs(cross) < 1e-9) return 0;
  return cross > 0 ? 1 : -1;
}

function bowFromChord(points: Uv[]): number {
  const a = points[0];
  const b = points[points.length - 1];
  let bow = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const p = points[i];
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const len2 = abx * abx + aby * aby;
    if (len2 < 1e-12) {
      bow = Math.max(bow, distUv(p, a));
      continue;
    }
    let t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2;
    t = Math.max(0, Math.min(1, t));
    bow = Math.max(bow, Math.hypot(p[0] - (a[0] + abx * t), p[1] - (a[1] + aby * t)));
  }
  return bow;
}

/** Middle of the arc from `a` to `b` that passes through `via`. */
function midOf(center: Uv, radius: number, a: Uv, b: Uv, via: Uv, closed: boolean): Uv {
  const a0 = Math.atan2(a[1] - center[1], a[0] - center[0]);
  if (closed || distUv(a, b) < 1e-3) {
    return [center[0] + Math.cos(a0 + Math.PI) * radius, center[1] + Math.sin(a0 + Math.PI) * radius];
  }
  let sweep = wrap2pi(Math.atan2(b[1] - center[1], b[0] - center[0]) - a0);
  const viaSweep = wrap2pi(Math.atan2(via[1] - center[1], via[0] - center[0]) - a0);
  if (viaSweep > sweep + 0.03) sweep -= Math.PI * 2;
  const mid = a0 + sweep / 2;
  return [center[0] + Math.cos(mid) * radius, center[1] + Math.sin(mid) * radius];
}

function fitRun(points: Uv[], closed: boolean): HostArc | null {
  if (points.length < 3) return null;
  const p0 = points[0];
  const p1 = points[Math.floor(points.length / 3)] ?? points[1];
  const p2 = points[Math.min(points.length - 1, Math.floor((2 * points.length) / 3))];
  const via = points[Math.floor(points.length / 2)];
  const fit = closed ? circleFrom3Points(p0, p1, p2) : circleFrom3Points(p0, via, points[points.length - 1]);
  if (!fit || fit.radius < 0.15 || fit.radius > 1e6) return null;
  const tol = fitTol(fit.radius, 0.28, 0.045);
  for (const p of points) {
    if (Math.abs(distUv(p, fit.center) - fit.radius) > tol) return null;
  }
  if (!closed && bowFromChord(points) < 0.08) return null;
  const end = closed ? p0 : points[points.length - 1];
  return {
    center: fit.center,
    radius: fit.radius,
    a: p0,
    b: end,
    mid: midOf(fit.center, fit.radius, p0, end, via, closed),
    closed,
  };
}

/** A closed chain that is one full circle, not a corner rounded by a fillet. */
function closedCircle(points: Uv[]): HostArc | null {
  if (points.length < 8) return null;
  const arc = fitRun(points, true);
  if (!arc) return null;
  const angles = points
    .map((p) => Math.atan2(p[1] - arc.center[1], p[0] - arc.center[0]))
    .sort((a, b) => a - b);
  let maxGap = angles[0] + Math.PI * 2 - angles[angles.length - 1];
  for (let i = 1; i < angles.length; i += 1) maxGap = Math.max(maxGap, angles[i] - angles[i - 1]);
  if (maxGap > 0.7) return null;
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const j = (i + 1) % points.length;
    area += points[i][0] * points[j][1] - points[j][0] * points[i][1];
  }
  if (Math.abs(area) / 2 < 0.75 * Math.PI * arc.radius * arc.radius) return null;
  return arc;
}

function arcSeed(points: Uv[], k: number): { center: Uv; radius: number } | null {
  let i = k - 1;
  let j = k + 1;
  if (i < 0 || j >= points.length) return null;
  for (let guard = 0; guard < 24; guard += 1) {
    const left = distUv(points[i], points[k]);
    const right = distUv(points[j], points[k]);
    if (left < 1e-4 || right < 1e-4) return null;
    if (left > right * 4 || right > left * 4) return null;
    const turn = turnAngle(points[i], points[k], points[j]);
    if (turn > 1.15) return null;
    if (turn >= 0.06) {
      const fit = circleFrom3Points(points[i], points[k], points[j]);
      if (!fit || fit.radius < 0.15 || fit.radius > 1e6) return null;
      if (left > 0.9 * fit.radius || right > 0.9 * fit.radius) return null;
      return fit;
    }
    if (left > 5 && right > 5) return null;
    let grew = false;
    if (i > 0) {
      i -= 1;
      grew = true;
    }
    if (j < points.length - 1) {
      j += 1;
      grew = true;
    }
    if (!grew) return null;
  }
  return null;
}

function onSeed(p: Uv, seed: { center: Uv; radius: number }): boolean {
  return Math.abs(distUv(p, seed.center) - seed.radius) <= fitTol(seed.radius, 0.22, 0.04);
}

function arcRanges(points: Uv[]): [number, number][] {
  const ranges: [number, number][] = [];
  let k = 1;
  while (k < points.length - 1) {
    const seed = arcSeed(points, k);
    if (!seed) {
      k += 1;
      continue;
    }
    let lo = k - 1;
    let hi = k + 1;
    const seedTurn = turnAngle(points[k - 1], points[k], points[k + 1]);
    while (hi + 1 < points.length && onSeed(points[hi + 1], seed) && distUv(points[hi], points[hi + 1]) <= 0.9 * seed.radius) {
      if (hi + 2 < points.length) {
        const turn = turnSign(points[hi - 1], points[hi], points[hi + 1]);
        const next = turnSign(points[hi], points[hi + 1], points[hi + 2]);
        if (turn !== 0 && next !== 0 && turn !== next) break;
        if (seedTurn > 0.08) {
          const bend = turnAngle(points[hi], points[hi + 1], points[hi + 2]);
          if (bend < seedTurn * 0.3) break;
        }
      }
      hi += 1;
    }
    while (lo - 1 >= 0 && onSeed(points[lo - 1], seed) && distUv(points[lo - 1], points[lo]) <= 0.9 * seed.radius) {
      lo -= 1;
    }
    if (hi - lo >= 3 && bowFromChord(points.slice(lo, hi + 1)) >= 0.08) {
      ranges.push([lo, hi]);
      k = hi + 1;
      continue;
    }
    k += 1;
  }
  const sorted = ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const range of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && range[0] < prev[1]) prev[1] = Math.max(prev[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}

function sameCircle(a: HostArc, b: HostArc): boolean {
  return distUv(a.center, b.center) <= 0.45 && Math.abs(a.radius - b.radius) <= 0.45;
}

/**
 * A closed chain can start in the middle of an arc, so the rest of that arc sits at the
 * other end. Pull those points back onto the arc when they lie on the same circle.
 */
function extendSeam(points: Uv[], ranges: [number, number][]): { arc: HostArc; indices: number[] } | null {
  const n = points.length;
  const touching = ranges.filter((range) => range[0] === 0 || range[1] === n - 1);
  if (!touching.length) return null;
  touching.sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
  const range = touching[0];
  const fit = fitRun(points.slice(range[0], range[1] + 1), false);
  if (!fit) return null;
  const tol = fitTol(fit.radius, 0.25, 0.04);
  const on = (p: Uv) => Math.abs(distUv(p, fit.center) - fit.radius) <= tol;
  const indices: number[] = [];
  for (let i = range[0]; i <= range[1]; i += 1) indices.push(i);
  if (range[1] === n - 1 && range[0] !== 0) {
    for (let i = 0; i < n; i += 1) {
      if (indices.includes(i) || !on(points[i])) break;
      indices.push(i);
    }
  }
  if (range[0] === 0 && range[1] !== n - 1) {
    for (let i = n - 1; i >= 0; i -= 1) {
      if (indices.includes(i) || !on(points[i])) break;
      indices.unshift(i);
    }
  }
  if (indices.length === range[1] - range[0] + 1) return null;
  const arc = fitRun(indices.map((i) => points[i]), false);
  if (!arc) return null;
  return { arc, indices };
}

function splitChain(chain: Chain): { lines: UvSeg[]; arcs: HostArc[] } {
  const { points, closed } = chain;
  if (points.length < 2) return { lines: [], arcs: [] };
  if (closed) {
    const full = closedCircle(points);
    if (full) return { lines: [], arcs: [full] };
  }
  let ranges = arcRanges(points);
  const arcs: HostArc[] = [];
  const covered = new Array(Math.max(0, points.length - 1)).fill(false);
  let closingCovered = false;
  if (closed) {
    const seam = extendSeam(points, ranges);
    if (seam) {
      arcs.push(seam.arc);
      const taken = new Set(seam.indices);
      if (taken.has(0) && taken.has(points.length - 1)) closingCovered = true;
      for (let i = 0; i < points.length - 1; i += 1) {
        if (taken.has(i) && taken.has(i + 1)) covered[i] = true;
      }
      ranges = ranges.filter(([lo, hi]) => {
        for (let i = lo; i <= hi; i += 1) if (!taken.has(i)) return true;
        return false;
      });
    }
  }
  if (closed && ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] === points.length - 1) {
    const arc = fitRun(points, true);
    if (arc) return { lines: [], arcs: [arc] };
  }
  for (const [lo, hi] of ranges) {
    const arc = fitRun(points.slice(lo, hi + 1), false);
    if (!arc) continue;
    arcs.push(arc);
    for (let i = lo; i < hi; i += 1) covered[i] = true;
  }
  const lines: UvSeg[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    if (!covered[i]) lines.push({ a: points[i], b: points[i + 1] });
  }
  if (closed && !closingCovered) lines.push({ a: points[points.length - 1], b: points[0] });
  return { lines, arcs };
}

function chainPolylines(segments: UvSeg[], tol: number): Chain[] {
  const verts: Uv[] = [];
  const vertCell = Math.max(tol, 1e-3);
  const vertGrid = new Map<string, number[]>();
  const idOf = (p: Uv): number => {
    const cx = Math.floor(p[0] / vertCell);
    const cy = Math.floor(p[1] / vertCell);
    let bestId = -1;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = vertGrid.get(`${cx + dx}:${cy + dy}`);
        if (!bucket) continue;
        for (const id of bucket) {
          if (bestId !== -1 && id >= bestId) continue;
          if (distUv(verts[id], p) <= tol) bestId = id;
        }
      }
    }
    if (bestId !== -1) return bestId;
    const id = verts.length;
    verts.push([p[0], p[1]]);
    const key = `${cx}:${cy}`;
    const bucket = vertGrid.get(key);
    if (bucket) bucket.push(id);
    else vertGrid.set(key, [id]);
    return id;
  };
  const edges: { a: number; b: number }[] = [];
  const seenEdges = new Set<string>();
  for (const seg of segments) {
    if (distUv(seg.a, seg.b) < 1e-4) continue;
    const a = idOf(seg.a);
    const b = idOf(seg.b);
    if (a === b) continue;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    edges.push({ a, b });
  }
  const adj = new Map<number, number[]>();
  const add = (v: number, edge: number) => {
    const list = adj.get(v);
    if (list) list.push(edge);
    else adj.set(v, [edge]);
  };
  edges.forEach((edge, index) => {
    add(edge.a, index);
    add(edge.b, index);
  });
  const used = new Set<number>();
  const other = (edge: { a: number; b: number }, v: number) => (edge.a === v ? edge.b : edge.a);
  const unusedAt = (v: number) => (adj.get(v) ?? []).find((index) => !used.has(index));
  const chains: Chain[] = [];
  for (let i = 0; i < edges.length; i += 1) {
    if (used.has(i)) continue;
    used.add(i);
    const forward = [edges[i].a, edges[i].b];
    let closed = false;
    let v = edges[i].b;
    for (let guard = 0; guard < edges.length + 2; guard += 1) {
      const next = unusedAt(v);
      if (next == null) break;
      const w = other(edges[next], v);
      used.add(next);
      if (w === forward[0]) {
        closed = true;
        break;
      }
      forward.push(w);
      v = w;
    }
    if (!closed) {
      const back: number[] = [];
      v = edges[i].a;
      for (let guard = 0; guard < edges.length + 2; guard += 1) {
        const next = unusedAt(v);
        if (next == null) break;
        const w = other(edges[next], v);
        used.add(next);
        back.push(w);
        v = w;
      }
      chains.push({ points: [...back.reverse(), ...forward].map((id) => verts[id]), closed: false });
    } else {
      chains.push({ points: forward.map((id) => verts[id]), closed: true });
    }
  }
  return chains;
}

function dedupeSegments(segments: UvSeg[]): UvSeg[] {
  const out: UvSeg[] = [];
  const cell = 0.1;
  const grid = new Map<string, UvSeg[]>();
  for (const seg of segments) {
    if (distUv(seg.a, seg.b) < 1e-4) continue;
    const mx = (seg.a[0] + seg.b[0]) * 0.5;
    const my = (seg.a[1] + seg.b[1]) * 0.5;
    const cx = Math.floor(mx / cell);
    const cy = Math.floor(my / cell);
    let dup = false;
    for (let dx = -1; dx <= 1 && !dup; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = grid.get(`${cx + dx}:${cy + dy}`);
        if (!bucket) continue;
        if (bucket.some((item) => sameEdge(item, seg))) {
          dup = true;
          break;
        }
      }
    }
    if (dup) continue;
    out.push(seg);
    const key = `${cx}:${cy}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(seg);
    else grid.set(key, [seg]);
  }
  return out;
}

function dedupeArcs(arcs: HostArc[]): HostArc[] {
  const out: HostArc[] = [];
  for (const arc of arcs) {
    const dup = out.some((item) => {
      if (!sameCircle(item, arc)) return false;
      if (item.closed && arc.closed) return true;
      const near = (p: Uv, q: Uv) => distUv(p, q) < 0.6;
      return (near(item.a, arc.a) && near(item.b, arc.b)) || (near(item.a, arc.b) && near(item.b, arc.a));
    });
    if (!dup) out.push(arc);
  }
  return out;
}

/** A chord of an arc is not its own edge. A straight side only touches the circle at its end. */
function dropArcChords(lines: UvSeg[], arcs: HostArc[]): UvSeg[] {
  return lines.filter((line) => {
    const mid: Uv = [(line.a[0] + line.b[0]) / 2, (line.a[1] + line.b[1]) / 2];
    return !arcs.some((arc) => {
      const da = Math.abs(distUv(line.a, arc.center) - arc.radius);
      const db = Math.abs(distUv(line.b, arc.center) - arc.radius);
      const inside = arc.radius - distUv(mid, arc.center);
      return da < 0.4 && db < 0.4 && inside > 0.05;
    });
  });
}

/**
 * Straight body edges stay one segment. An arc or circle, including a fillet, is one curve.
 */
export function curvesOnPlane(segments: UvSeg[]): { lines: UvSeg[]; arcs: HostArc[] } {
  const lines: UvSeg[] = [];
  const arcs: HostArc[] = [];
  for (const chain of chainPolylines(dedupeSegments(segments), 1e-3)) {
    const part = splitChain(chain);
    lines.push(...part.lines);
    arcs.push(...part.arcs);
  }
  const uniqueArcs = dedupeArcs(arcs);
  return { lines: mergeCollinearEdges(dropArcChords(lines, uniqueArcs)), arcs: uniqueArcs };
}
