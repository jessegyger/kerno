import { formatAreaValue, formatLength, formatLengthNumber, getActiveLengthUnit } from '../core/expressions/units';
import { formatSketchMm } from '../sketch/snaps';
import type { TessellatedEdgeWire, TessellatedFaceMesh } from '../kernel/adapter';
import type { GeomSignature } from '../core/document/types';
import { coplanarFaceGroups } from '../viewport/coplanarFaces';

export type Vec3 = [number, number, number];

export type MeasureEntity =
  | {
      kind: 'point';
      id: string;
      label: string;
      source: 'sketch' | 'vertex' | 'origin';
      point: Vec3;
      sketchId?: string;
      pointId?: string;
      bodyId?: string;
    }
  | {
      kind: 'line';
      id: string;
      label: string;
      source: 'sketch' | 'edge' | 'axis';
      a: Vec3;
      b: Vec3;
      length: number;
      construction?: boolean;
      sketchId?: string;
      lineId?: string;
      bodyId?: string;
      edgeName?: string;
    }
  | {
      kind: 'circle';
      id: string;
      label: string;
      source: 'sketch' | 'edge';
      center: Vec3;
      radius: number;
      normal: Vec3;
      isArc: boolean;
      start?: Vec3;
      end?: Vec3;
      mid?: Vec3;
      sweepDeg?: number;
      arcLength: number;
      construction?: boolean;
      sketchId?: string;
      lineId?: string;
      bodyId?: string;
      edgeName?: string;
    }
  | {
      kind: 'curve';
      id: string;
      label: string;
      source: 'sketch' | 'edge';
      points: Vec3[];
      length: number;
      sketchId?: string;
      lineId?: string;
      bodyId?: string;
      edgeName?: string;
    }
  | {
      kind: 'face';
      id: string;
      label: string;
      source: 'solid' | 'plane';
      surfaceType: 'plane' | 'cylinder' | 'sphere' | 'cone' | 'torus' | 'nurbs';
      origin: Vec3;
      centroid: Vec3;
      normal: Vec3;
      area: number;
      perimeter: number;
      radius?: number;
      axisOrigin?: Vec3;
      axisDir?: Vec3;
      height?: number;
      isHole?: boolean;
      isFillet?: boolean;
      bodyId?: string;
      faceName?: string;
      pickToken?: string;
      planeId?: string;
      boundarySegments?: [Vec3, Vec3][];
      triangles?: [Vec3, Vec3, Vec3][];
      samplePoints?: Vec3[];
    };

export interface MeasureMetric {
  label: string;
  value: string;
  copyValue: string;
  accent?: boolean;
}

export interface MeasureOverlayVisual {
  kind: 'linear' | 'angular' | 'radial' | 'diameter' | 'point' | 'face';
  p1: Vec3;
  p2: Vec3;
  anchor1?: Vec3;
  anchor2?: Vec3;
  dimP1?: Vec3;
  dimP2?: Vec3;
  arc?: {
    center: Vec3;
    points: Vec3[];
    startAnchor?: Vec3;
    endAnchor?: Vec3;
  };
  textAnchor: Vec3;
  primaryLabel: string;
  secondaryCallout?: {
    p1: Vec3;
    p2: Vec3;
    label: string;
  };
}

export interface MeasureResult {
  mode: 'single' | 'pair';
  summaryTitle: string;
  primaryValue: string;
  primaryCopyValue: string;
  delta?: { dx: number; dy: number; dz: number };
  metrics: MeasureMetric[];
  visuals: MeasureOverlayVisual[];
}

// ---------------------------------------------------------------------------
// Basic 3D vector helpers
// ---------------------------------------------------------------------------

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function len3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function norm3(a: Vec3): Vec3 {
  const l = len3(a);
  if (l < 1e-12) return [0, 0, 1];
  return [a[0] / l, a[1] / l, a[2] / l];
}

function mid3(a: Vec3, b: Vec3): Vec3 {
  return [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function orthoBasis(normal: Vec3): { u: Vec3; v: Vec3 } {
  const n = norm3(normal);
  const seed: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm3(cross3(seed, n));
  const v = norm3(cross3(n, u));
  return { u, v };
}

export function formatDeg(deg: number): string {
  const rounded = Math.abs(deg) < 1e-4 ? 0 : deg;
  const s = rounded.toFixed(2).replace(/\.?0+$/, '');
  return `${s}°`;
}

export function formatMm(mm: number): string {
  const clean = Math.abs(mm) < 1e-4 ? 0 : mm;
  return formatLength(clean);
}

export function formatArea(mm2: number): string {
  const clean = Math.abs(mm2) < 1e-4 ? 0 : mm2;
  return formatAreaValue(clean);
}

export function formatPoint(p: Vec3): string {
  const u = getActiveLengthUnit();
  return `(${formatLengthNumber(p[0], u)}, ${formatLengthNumber(p[1], u)}, ${formatLengthNumber(p[2], u)}) ${u}`;
}

function copyNum(n: number): string {
  const clean = Math.abs(n) < 1e-4 ? 0 : n;
  return formatLengthNumber(clean);
}

// ---------------------------------------------------------------------------
// Geometry Fitting & Analysis (Solid Edges & Solid Faces)
// ---------------------------------------------------------------------------

/**
 * Fits a 3D circle to `points` if they all lie on a common plane and circle within tolerance.
 */
export function fitCircle3D(
  points: Vec3[],
): {
  center: Vec3;
  radius: number;
  normal: Vec3;
  isClosed: boolean;
  sweepRad: number;
  arcLength: number;
} | null {
  if (points.length < 4) return null;
  const p0 = points[0];
  const pLast = points[points.length - 1];
  const closedByEnds = dist3(p0, pLast) < 1e-3;
  const q0 = p0;
  const q1 = closedByEnds
    ? points[Math.floor(points.length / 3)]
    : points[Math.floor(points.length / 2)];
  const q2 = closedByEnds
    ? points[Math.floor((2 * points.length) / 3)]
    : pLast;

  const u = sub3(q1, q0);
  const v = sub3(q2, q0);
  const uxv = cross3(u, v);
  const uxvLenSq = dot3(uxv, uxv);
  if (uxvLenSq < 1e-10) return null;

  const uSq = dot3(u, u);
  const vSq = dot3(v, v);
  const num = cross3(sub3(scale3(v, uSq), scale3(u, vSq)), uxv);
  const relCenter = scale3(num, 1 / (2 * uxvLenSq));
  const center = add3(q0, relCenter);
  const radius = dist3(center, q0);
  if (!(radius > 1e-4) || !Number.isFinite(radius)) return null;

  const normal = norm3(uxv);
  const tol = Math.max(5e-3, radius * 2.5e-3);
  for (const pt of points) {
    const planeErr = Math.abs(dot3(sub3(pt, center), normal));
    if (planeErr > tol) return null;
    const radErr = Math.abs(dist3(pt, center) - radius);
    if (radErr > tol) return null;
  }

  // Compute total polyline sweep around center
  let totalAngle = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = norm3(sub3(points[i], center));
    const b = norm3(sub3(points[i + 1], center));
    const sinA = dot3(cross3(a, b), normal);
    const cosA = clamp(dot3(a, b), -1, 1);
    totalAngle += Math.atan2(sinA, cosA);
  }
  const absSweep = Math.abs(totalAngle);
  const isClosed = closedByEnds && absSweep > Math.PI * 1.95;
  const sweepRad = isClosed ? Math.PI * 2 : absSweep;
  const arcLength = radius * sweepRad;
  return { center, radius, normal, isClosed, sweepRad, arcLength };
}

export function analyzeSolidEdge(
  bodyId: string,
  edge: TessellatedEdgeWire,
  signature?: GeomSignature,
  bodyLabel?: string,
): MeasureEntity {
  const pts: Vec3[] = [];
  for (let i = 0; i + 2 < edge.points.length; i += 3) {
    pts.push([edge.points[i], edge.points[i + 1], edge.points[i + 2]]);
  }
  const prefix = bodyLabel ? `${bodyLabel} · ` : '';

  if (pts.length <= 2) {
    const a: Vec3 = pts[0] ?? [0, 0, 0];
    const b: Vec3 = pts[1] ?? a;
    const length = signature?.size && signature.size > 0 ? signature.size : dist3(a, b);
    return {
      kind: 'line',
      id: `edge:${bodyId}:${edge.edgeName}`,
      label: `${prefix}Edge`,
      source: 'edge',
      a,
      b,
      length,
      bodyId,
      edgeName: edge.edgeName,
    };
  }

  // Check if all points are collinear
  const a = pts[0];
  const b = pts[pts.length - 1];
  const chord = sub3(b, a);
  const chordLen = len3(chord);
  if (chordLen > 1e-6) {
    const dir = scale3(chord, 1 / chordLen);
    let maxDev = 0;
    for (let i = 1; i < pts.length - 1; i += 1) {
      const rel = sub3(pts[i], a);
      const proj = scale3(dir, dot3(rel, dir));
      maxDev = Math.max(maxDev, len3(sub3(rel, proj)));
    }
    if (maxDev < Math.max(1e-4, chordLen * 1e-4)) {
      const length = signature?.size && signature.size > 0 ? signature.size : chordLen;
      return {
        kind: 'line',
        id: `edge:${bodyId}:${edge.edgeName}`,
        label: `${prefix}Edge`,
        source: 'edge',
        a,
        b,
        length,
        bodyId,
        edgeName: edge.edgeName,
      };
    }
  }

  // Try fitting a 3D circle or circular arc
  const circleFit = fitCircle3D(pts);
  if (circleFit) {
    const isArc = !circleFit.isClosed;
    const midPt = pts[Math.floor(pts.length / 2)];
    const arcLen = signature?.size && signature.size > 0 ? signature.size : circleFit.arcLength;
    return {
      kind: 'circle',
      id: `edge:${bodyId}:${edge.edgeName}`,
      label: `${prefix}${isArc ? 'Arc Edge' : 'Circular Edge'}`,
      source: 'edge',
      center: circleFit.center,
      radius: circleFit.radius,
      normal: circleFit.normal,
      isArc,
      ...(isArc ? { start: a, end: b, mid: midPt, sweepDeg: (circleFit.sweepRad * 180) / Math.PI } : {}),
      arcLength: arcLen,
      bodyId,
      edgeName: edge.edgeName,
    };
  }

  let polyLen = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    polyLen += dist3(pts[i], pts[i + 1]);
  }
  const length = signature?.size && signature.size > 0 ? signature.size : polyLen;
  return {
    kind: 'curve',
    id: `edge:${bodyId}:${edge.edgeName}`,
    label: `${prefix}Curved Edge`,
    source: 'edge',
    points: pts,
    length,
    bodyId,
    edgeName: edge.edgeName,
  };
}

export function fitCylinderFromMesh(
  meshes: TessellatedFaceMesh[],
): { axisOrigin: Vec3; axisDir: Vec3; radius: number; height: number; isHole: boolean } | null {
  const verts: Vec3[] = [];
  const norms: Vec3[] = [];
  for (const m of meshes) {
    const pos = m.positions;
    const nrm = m.normals;
    for (let i = 0; i + 2 < pos.length && i + 2 < nrm.length; i += 3) {
      verts.push([pos[i], pos[i + 1], pos[i + 2]]);
      norms.push(norm3([nrm[i], nrm[i + 1], nrm[i + 2]]));
    }
  }
  if (verts.length < 3) return null;

  // Find pair of normals with maximum cross product to identify cylinder axis direction
  const n0 = norms[0];
  let bestCross: Vec3 = [0, 0, 0];
  let bestLen = 0;
  for (let i = 1; i < norms.length; i += 1) {
    const c = cross3(n0, norms[i]);
    const cl = len3(c);
    if (cl > bestLen) {
      bestLen = cl;
      bestCross = c;
    }
  }
  if (bestLen < 0.02) return null;
  const axisDir = scale3(bestCross, 1 / bestLen);

  const { u, v } = orthoBasis(axisDir);
  // Solve 2x2 least squares in (u, v) plane: normal rays (p_i, n_i) intersect at axis center C.
  // Tangent direction perpendicular to normal in (u,v) plane: t = (-n_v, n_u)
  // (C_uv - p_uv) · t = 0
  let m00 = 0;
  let m01 = 0;
  let m11 = 0;
  let b0 = 0;
  let b1 = 0;
  for (let i = 0; i < verts.length; i += 1) {
    const nu = dot3(norms[i], u);
    const nv = dot3(norms[i], v);
    const nl = Math.hypot(nu, nv);
    if (nl < 1e-4) continue;
    const tx = -nv / nl;
    const ty = nu / nl;
    const pu = dot3(verts[i], u);
    const pv = dot3(verts[i], v);
    const rhs = tx * pu + ty * pv;
    m00 += tx * tx;
    m01 += tx * ty;
    m11 += ty * ty;
    b0 += tx * rhs;
    b1 += ty * rhs;
  }
  const det = m00 * m11 - m01 * m01;
  if (Math.abs(det) < 1e-8) return null;
  const cu = (b0 * m11 - b1 * m01) / det;
  const cv = (m00 * b1 - m01 * b0) / det;

  let avgAxis = 0;
  let minAxis = Infinity;
  let maxAxis = -Infinity;
  for (const p of verts) {
    const h = dot3(p, axisDir);
    avgAxis += h;
    if (h < minAxis) minAxis = h;
    if (h > maxAxis) maxAxis = h;
  }
  avgAxis /= verts.length;
  const axisOrigin = add3(add3(scale3(u, cu), scale3(v, cv)), scale3(axisDir, avgAxis));

  let sumR = 0;
  let holeScore = 0;
  for (let i = 0; i < verts.length; i += 1) {
    const rel = sub3(verts[i], axisOrigin);
    const radialVec = sub3(rel, scale3(axisDir, dot3(rel, axisDir)));
    const r = len3(radialVec);
    sumR += r;
    holeScore += dot3(radialVec, norms[i]);
  }
  const radius = sumR / verts.length;
  if (!(radius > 1e-4)) return null;
  return {
    axisOrigin,
    axisDir,
    radius,
    height: Math.max(0, maxAxis - minAxis),
    isHole: holeScore < 0,
  };
}

function fitSphereFromMesh(
  meshes: TessellatedFaceMesh[],
): { center: Vec3; radius: number } | null {
  const verts: Vec3[] = [];
  const norms: Vec3[] = [];
  for (const m of meshes) {
    const pos = m.positions;
    const nrm = m.normals;
    for (let i = 0; i + 2 < pos.length && i + 2 < nrm.length; i += 3) {
      verts.push([pos[i], pos[i + 1], pos[i + 2]]);
      norms.push(norm3([nrm[i], nrm[i + 1], nrm[i + 2]]));
    }
  }
  if (verts.length < 4) return null;

  // Solve 3x3 least squares: sum (I - n n^T) C = sum (I - n n^T) p
  const A = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const B: Vec3 = [0, 0, 0];
  for (let i = 0; i < verts.length; i += 1) {
    const n = norms[i];
    const p = verts[i];
    const np = dot3(n, p);
    for (let r = 0; r < 3; r += 1) {
      B[r] += p[r] - n[r] * np;
      for (let c = 0; c < 3; c += 1) {
        A[r][c] += (r === c ? 1 : 0) - n[r] * n[c];
      }
    }
  }
  // Gaussian elimination for 3x3
  const M = A.map((row, idx) => [...row, B[idx]]);
  for (let col = 0; col < 3; col += 1) {
    let piv = col;
    for (let row = col + 1; row < 3; row += 1) {
      if (Math.abs(M[row][col]) > Math.abs(M[piv][col])) piv = row;
    }
    [M[col], M[piv]] = [M[piv], M[col]];
    if (Math.abs(M[col][col]) < 1e-8) return null;
    const div = M[col][col];
    for (let j = col; j < 4; j += 1) M[col][j] /= div;
    for (let row = 0; row < 3; row += 1) {
      if (row === col) continue;
      const f = M[row][col];
      for (let j = col; j < 4; j += 1) M[row][j] -= f * M[col][j];
    }
  }
  const center: Vec3 = [M[0][3], M[1][3], M[2][3]];
  let sumR = 0;
  for (const p of verts) sumR += dist3(p, center);
  const radius = sumR / verts.length;
  if (!(radius > 1e-4)) return null;
  return { center, radius };
}

function boundarySegmentsFromMeshes(meshes: TessellatedFaceMesh[]): {
  segments: [Vec3, Vec3][];
  perimeter: number;
} {
  const weld = new Map<string, number>();
  const pts: Vec3[] = [];
  const idOf = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    const existing = weld.get(key);
    if (existing !== undefined) return existing;
    const id = pts.length;
    weld.set(key, id);
    pts.push([x, y, z]);
    return id;
  };
  const edgeCounts = new Map<string, { count: number; a: number; b: number }>();
  const addEdge = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    const entry = edgeCounts.get(key);
    if (entry) entry.count += 1;
    else edgeCounts.set(key, { count: 1, a, b });
  };
  for (const m of meshes) {
    const pos = m.positions;
    const idx = m.indices;
    if (idx && idx.length >= 3) {
      for (let i = 0; i + 2 < idx.length; i += 3) {
        const a = idOf(pos[idx[i] * 3], pos[idx[i] * 3 + 1], pos[idx[i] * 3 + 2]);
        const b = idOf(pos[idx[i + 1] * 3], pos[idx[i + 1] * 3 + 1], pos[idx[i + 1] * 3 + 2]);
        const c = idOf(pos[idx[i + 2] * 3], pos[idx[i + 2] * 3 + 1], pos[idx[i + 2] * 3 + 2]);
        addEdge(a, b);
        addEdge(b, c);
        addEdge(c, a);
      }
    }
  }
  const segments: [Vec3, Vec3][] = [];
  let perimeter = 0;
  for (const e of edgeCounts.values()) {
    if (e.count === 1) {
      const pa = pts[e.a];
      const pb = pts[e.b];
      segments.push([pa, pb]);
      perimeter += dist3(pa, pb);
    }
  }
  return { segments, perimeter };
}

export function analyzeSolidFace(
  bodyId: string,
  faceIndex: number,
  faces: TessellatedFaceMesh[],
  hitOrigin: Vec3,
  hitNormal: Vec3,
  bodyLabel?: string,
): MeasureEntity {
  const seed = faces[faceIndex];
  const groups = coplanarFaceGroups(faces);
  const targetGroup = groups[faceIndex];
  const groupMeshes =
    seed?.geomType === 'plane' || seed?.geomType === 'nurbs'
      ? faces.filter((_, idx) => groups[idx] === targetGroup)
      : [seed];

  let totalArea = 0;
  let weightedCenter: Vec3 = [0, 0, 0];
  let weightedNormal: Vec3 = [0, 0, 0];
  const triangles: [Vec3, Vec3, Vec3][] = [];
  const samplePoints: Vec3[] = [];
  const seenSamples = new Set<string>();

  for (const m of groupMeshes) {
    if (!m) continue;
    const pos = m.positions;
    const idx = m.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const ia = idx[i] * 3;
      const ib = idx[i + 1] * 3;
      const ic = idx[i + 2] * 3;
      const a: Vec3 = [pos[ia], pos[ia + 1], pos[ia + 2]];
      const b: Vec3 = [pos[ib], pos[ib + 1], pos[ib + 2]];
      const c: Vec3 = [pos[ic], pos[ic + 1], pos[ic + 2]];
      triangles.push([a, b, c]);
      const cr = cross3(sub3(b, a), sub3(c, a));
      const triArea = len3(cr) * 0.5;
      totalArea += triArea;
      const triCenter: Vec3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      weightedCenter = add3(weightedCenter, scale3(triCenter, triArea));
      weightedNormal = add3(weightedNormal, cr);
    }
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const key = `${Math.round(pos[i] * 100)},${Math.round(pos[i + 1] * 100)},${Math.round(pos[i + 2] * 100)}`;
      if (!seenSamples.has(key)) {
        seenSamples.add(key);
        samplePoints.push([pos[i], pos[i + 1], pos[i + 2]]);
      }
    }
  }

  const centroid = totalArea > 1e-8 ? scale3(weightedCenter, 1 / totalArea) : hitOrigin;
  const meshNormal = len3(weightedNormal) > 1e-8 ? norm3(weightedNormal) : norm3(hitNormal);
  const { segments, perimeter } = boundarySegmentsFromMeshes(groupMeshes);

  const rawType = seed?.geomType ?? 'plane';
  const surfaceType: 'plane' | 'cylinder' | 'sphere' | 'cone' | 'torus' | 'nurbs' =
    rawType === 'plane' ||
    rawType === 'cylinder' ||
    rawType === 'sphere' ||
    rawType === 'cone' ||
    rawType === 'torus'
      ? rawType
      : 'nurbs';

  const isFillet = Boolean(seed?.isFillet || (seed?.filletRadius != null && seed.filletRadius > 0));
  let radius: number | undefined = seed?.filletRadius;
  let axisOrigin: Vec3 | undefined;
  let axisDir: Vec3 | undefined;
  let height: number | undefined;
  let isHole: boolean | undefined;

  if (surfaceType === 'cylinder') {
    const cyl = fitCylinderFromMesh(groupMeshes);
    if (cyl) {
      radius = radius ?? cyl.radius;
      axisOrigin = cyl.axisOrigin;
      axisDir = cyl.axisDir;
      height = cyl.height;
      isHole = cyl.isHole;
    }
  } else if (surfaceType === 'sphere') {
    const sph = fitSphereFromMesh(groupMeshes);
    if (sph) {
      radius = radius ?? sph.radius;
      axisOrigin = sph.center;
    }
  }

  // Prefer kernel face area if single-face non-merged
  const kernelArea =
    groupMeshes.length === 1 && seed?.signature?.size && seed.signature.size > 0
      ? seed.signature.size
      : totalArea;

  const prefix = bodyLabel ? `${bodyLabel} · ` : '';
  const typeLabel =
    isFillet
      ? 'Fillet'
      : surfaceType === 'plane'
        ? 'Planar Face'
        : surfaceType === 'cylinder'
          ? isHole
            ? 'Cylindrical Hole'
            : 'Cylindrical Face'
          : surfaceType === 'sphere'
            ? 'Spherical Face'
            : surfaceType === 'cone'
              ? 'Conical Face'
              : surfaceType === 'torus'
                ? 'Toroidal Face'
                : 'Face';

  const idToken = seed?.pickToken || seed?.faceName || `${faceIndex}`;
  return {
    kind: 'face',
    id: `face:${bodyId}:${idToken}`,
    label: `${prefix}${typeLabel}`,
    source: 'solid',
    surfaceType,
    origin: surfaceType === 'plane' ? centroid : hitOrigin,
    centroid,
    normal: surfaceType === 'plane' ? meshNormal : norm3(hitNormal),
    area: kernelArea,
    perimeter,
    ...(radius !== undefined ? { radius } : {}),
    ...(axisOrigin ? { axisOrigin } : {}),
    ...(axisDir ? { axisDir } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(isHole !== undefined ? { isHole } : {}),
    ...(isFillet ? { isFillet: true } : {}),
    bodyId,
    faceName: seed?.faceName,
    pickToken: seed?.pickToken,
    boundarySegments: segments,
    triangles,
    samplePoints,
  };
}

// ---------------------------------------------------------------------------
// Closest point / distance primitives
// ---------------------------------------------------------------------------

function closestPointOnSegment(p: Vec3, a: Vec3, b: Vec3): { point: Vec3; t: number; dist: number } {
  const ab = sub3(b, a);
  const abSq = dot3(ab, ab);
  if (abSq < 1e-12) return { point: a, t: 0, dist: dist3(p, a) };
  const t = clamp(dot3(sub3(p, a), ab) / abSq, 0, 1);
  const point = add3(a, scale3(ab, t));
  return { point, t, dist: dist3(p, point) };
}

function projectPointOnInfiniteLine(p: Vec3, a: Vec3, b: Vec3): { point: Vec3; t: number; perpDist: number } {
  const ab = sub3(b, a);
  const abSq = dot3(ab, ab);
  if (abSq < 1e-12) return { point: a, t: 0, perpDist: dist3(p, a) };
  const t = dot3(sub3(p, a), ab) / abSq;
  const point = add3(a, scale3(ab, t));
  return { point, t, perpDist: dist3(p, point) };
}

function closestPointsInfiniteLines(
  p1: Vec3,
  d1: Vec3,
  p2: Vec3,
  d2: Vec3,
): { c1: Vec3; c2: Vec3; dist: number; parallel: boolean; s: number; t: number } {
  const u = norm3(d1);
  const v = norm3(d2);
  const w0 = sub3(p1, p2);
  const b = dot3(u, v);
  const d = dot3(u, w0);
  const e = dot3(v, w0);
  const denom = 1 - b * b;
  if (denom < 1e-8) {
    const s = 0;
    const t = dot3(sub3(p1, p2), v);
    const c1 = p1;
    const c2 = add3(p2, scale3(v, t));
    return { c1, c2, dist: dist3(c1, c2), parallel: true, s, t };
  }
  const s = (b * e - d) / denom;
  const t = (e - b * d) / denom;
  const c1 = add3(p1, scale3(u, s));
  const c2 = add3(p2, scale3(v, t));
  return { c1, c2, dist: dist3(c1, c2), parallel: false, s, t };
}

function closestPointsSegments(
  a1: Vec3,
  b1: Vec3,
  a2: Vec3,
  b2: Vec3,
): { c1: Vec3; c2: Vec3; dist: number } {
  const d1 = sub3(b1, a1);
  const d2 = sub3(b2, a2);
  const r = sub3(a1, a2);
  const a = dot3(d1, d1);
  const e = dot3(d2, d2);
  const f = dot3(d2, r);

  let s = 0;
  let t = 0;
  if (a <= 1e-12 && e <= 1e-12) {
    return { c1: a1, c2: a2, dist: dist3(a1, a2) };
  } else if (a <= 1e-12) {
    t = clamp(f / e, 0, 1);
  } else {
    const c = dot3(d1, r);
    if (e <= 1e-12) {
      s = clamp(-c / a, 0, 1);
    } else {
      const b = dot3(d1, d2);
      const denom = a * e - b * b;
      s = denom !== 0 ? clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clamp((b - c) / a, 0, 1);
      }
    }
  }
  const c1 = add3(a1, scale3(d1, s));
  const c2 = add3(a2, scale3(d2, t));
  return { c1, c2, dist: dist3(c1, c2) };
}

function closestPointOnTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub3(b, a);
  const ac = sub3(c, a);
  const ap = sub3(p, a);
  const d1 = dot3(ab, ap);
  const d2 = dot3(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;

  const bp = sub3(p, b);
  const d3 = dot3(ab, bp);
  const d4 = dot3(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return add3(a, scale3(ab, v));
  }

  const cp = sub3(p, c);
  const d5 = dot3(ab, cp);
  const d6 = dot3(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return add3(a, scale3(ac, w));
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return add3(b, scale3(sub3(c, b), w));
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return add3(a, add3(scale3(ab, v), scale3(ac, w)));
}

function closestPointOnFace(p: Vec3, face: Extract<MeasureEntity, { kind: 'face' }>): Vec3 {
  if (face.triangles && face.triangles.length > 0) {
    let best = face.centroid;
    let bestDist = Infinity;
    for (const [a, b, c] of face.triangles) {
      const q = closestPointOnTriangle(p, a, b, c);
      const d = dist3(p, q);
      if (d < bestDist) {
        bestDist = d;
        best = q;
      }
    }
    return best;
  }
  const n = norm3(face.normal);
  const d = dot3(sub3(p, face.origin), n);
  return sub3(p, scale3(n, d));
}

function sampleCirclePoints(c: Extract<MeasureEntity, { kind: 'circle' }>, steps = 72): Vec3[] {
  const { u, v } = orthoBasis(c.normal);
  if (!c.isArc || !c.start || !c.end) {
    const pts: Vec3[] = [];
    for (let i = 0; i < steps; i += 1) {
      const ang = (i / steps) * Math.PI * 2;
      pts.push(add3(c.center, add3(scale3(u, Math.cos(ang) * c.radius), scale3(v, Math.sin(ang) * c.radius))));
    }
    return pts;
  }
  const n = norm3(c.normal);
  const rs = norm3(sub3(c.start, c.center));
  const re = norm3(sub3(c.end, c.center));
  const a0 = Math.atan2(dot3(rs, v), dot3(rs, u));
  let sweep = Math.atan2(dot3(re, v), dot3(re, u)) - a0;
  while (sweep < 0) sweep += Math.PI * 2;
  if (c.mid) {
    const rm = norm3(sub3(c.mid, c.center));
    let am = Math.atan2(dot3(rm, v), dot3(rm, u)) - a0;
    while (am < 0) am += Math.PI * 2;
    if (am > sweep) sweep -= Math.PI * 2;
  }
  void n;
  const pts: Vec3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const ang = a0 + (sweep * i) / steps;
    pts.push(add3(c.center, add3(scale3(u, Math.cos(ang) * c.radius), scale3(v, Math.sin(ang) * c.radius))));
  }
  return pts;
}

function sampleEntityPoints(entity: MeasureEntity): Vec3[] {
  if (entity.kind === 'point') return [entity.point];
  if (entity.kind === 'line') {
    const out: Vec3[] = [];
    const steps = 16;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      out.push(add3(entity.a, scale3(sub3(entity.b, entity.a), t)));
    }
    return out;
  }
  if (entity.kind === 'circle') return sampleCirclePoints(entity, 72);
  if (entity.kind === 'curve') return entity.points.length > 0 ? entity.points : [[0, 0, 0]];
  if (entity.samplePoints && entity.samplePoints.length > 0) return entity.samplePoints;
  return [entity.centroid];
}

function buildSlerpArc3D(
  center: Vec3,
  dir1: Vec3,
  dir2: Vec3,
  radius: number,
  steps = 32,
): { points: Vec3[]; angleRad: number } {
  const u1 = norm3(dir1);
  const u2 = norm3(dir2);
  const d = clamp(dot3(u1, u2), -1, 1);
  const theta = Math.acos(d);
  const points: Vec3[] = [];
  if (theta < 1e-4) {
    return { points: [add3(center, scale3(u1, radius)), add3(center, scale3(u2, radius))], angleRad: 0 };
  }
  // Normal for 180-deg fallback
  const perpAxis = len3(cross3(u1, u2)) > 1e-5 ? norm3(cross3(u1, u2)) : orthoBasis(u1).u;
  const u2Ortho = norm3(cross3(perpAxis, u1));
  for (let i = 0; i <= steps; i += 1) {
    const ang = (theta * i) / steps;
    const dir = add3(scale3(u1, Math.cos(ang)), scale3(u2Ortho, Math.sin(ang)));
    points.push(add3(center, scale3(dir, radius)));
  }
  return { points, angleRad: theta };
}

function niceLinearVisual(
  p1: Vec3,
  p2: Vec3,
  label: string,
  anchor1?: Vec3,
  anchor2?: Vec3,
  offsetDir?: Vec3,
  offsetDist = 0,
): MeasureOverlayVisual {
  const dimP1 = offsetDir && offsetDist > 0 ? add3(p1, scale3(offsetDir, offsetDist)) : p1;
  const dimP2 = offsetDir && offsetDist > 0 ? add3(p2, scale3(offsetDir, offsetDist)) : p2;
  return {
    kind: 'linear',
    p1,
    p2,
    anchor1: anchor1 ?? p1,
    anchor2: anchor2 ?? p2,
    dimP1,
    dimP2,
    textAnchor: mid3(dimP1, dimP2),
    primaryLabel: label,
  };
}

// ---------------------------------------------------------------------------
// Single Entity Measurement
// ---------------------------------------------------------------------------

export function measureSingle(entity: MeasureEntity): MeasureResult {
  if (entity.kind === 'point') {
    const coord = formatPoint(entity.point);
    return {
      mode: 'single',
      summaryTitle: 'Point Position',
      primaryValue: coord,
      primaryCopyValue: `${copyNum(entity.point[0])}, ${copyNum(entity.point[1])}, ${copyNum(entity.point[2])}`,
      metrics: [
        { label: 'X', value: formatMm(entity.point[0]), copyValue: copyNum(entity.point[0]) },
        { label: 'Y', value: formatMm(entity.point[1]), copyValue: copyNum(entity.point[1]) },
        { label: 'Z', value: formatMm(entity.point[2]), copyValue: copyNum(entity.point[2]) },
      ],
      visuals: [
        {
          kind: 'point',
          p1: entity.point,
          p2: entity.point,
          textAnchor: entity.point,
          primaryLabel: coord,
        },
      ],
    };
  }

  if (entity.kind === 'line') {
    const delta = sub3(entity.b, entity.a);
    const length = entity.length;
    const lenStr = formatMm(length);
    return {
      mode: 'single',
      summaryTitle: entity.source === 'edge' ? 'Edge Length' : 'Line Length',
      primaryValue: lenStr,
      primaryCopyValue: copyNum(length),
      delta: { dx: Math.abs(delta[0]), dy: Math.abs(delta[1]), dz: Math.abs(delta[2]) },
      metrics: [
        { label: 'Length', value: lenStr, copyValue: copyNum(length), accent: true },
        { label: 'ΔX', value: formatMm(Math.abs(delta[0])), copyValue: copyNum(Math.abs(delta[0])) },
        { label: 'ΔY', value: formatMm(Math.abs(delta[1])), copyValue: copyNum(Math.abs(delta[1])) },
        { label: 'ΔZ', value: formatMm(Math.abs(delta[2])), copyValue: copyNum(Math.abs(delta[2])) },
      ],
      visuals: [niceLinearVisual(entity.a, entity.b, lenStr)],
    };
  }

  if (entity.kind === 'circle') {
    const diam = entity.radius * 2;
    const circumference = Math.PI * diam;
    const { u } = orthoBasis(entity.normal);
    const rimA = add3(entity.center, scale3(u, entity.radius));
    const rimB = sub3(entity.center, scale3(u, entity.radius));
    if (entity.isArc) {
      const rLabel = `R ${formatMm(entity.radius)}`;
      const arcMid = entity.mid ?? rimA;
      return {
        mode: 'single',
        summaryTitle: 'Arc Properties',
        primaryValue: rLabel,
        primaryCopyValue: copyNum(entity.radius),
        metrics: [
          { label: 'Radius', value: formatMm(entity.radius), copyValue: copyNum(entity.radius), accent: true },
          { label: 'Diameter', value: formatMm(diam), copyValue: copyNum(diam) },
          { label: 'Arc Length', value: formatMm(entity.arcLength), copyValue: copyNum(entity.arcLength) },
          ...(entity.sweepDeg !== undefined
            ? [{ label: 'Sweep', value: formatDeg(entity.sweepDeg), copyValue: copyNum(entity.sweepDeg) }]
            : []),
        ],
        visuals: [
          {
            kind: 'radial',
            p1: entity.center,
            p2: arcMid,
            dimP1: entity.center,
            dimP2: arcMid,
            textAnchor: mid3(entity.center, arcMid),
            primaryLabel: `${rLabel} · L ${formatMm(entity.arcLength)}`,
          },
        ],
      };
    }

    const dLabel = `Ø ${formatMm(diam)}`;
    return {
      mode: 'single',
      summaryTitle: 'Circle Properties',
      primaryValue: dLabel,
      primaryCopyValue: copyNum(diam),
      metrics: [
        { label: 'Diameter', value: formatMm(diam), copyValue: copyNum(diam), accent: true },
        { label: 'Radius', value: formatMm(entity.radius), copyValue: copyNum(entity.radius) },
        { label: 'Circumference', value: formatMm(circumference), copyValue: copyNum(circumference) },
        { label: 'Area', value: formatArea(Math.PI * entity.radius * entity.radius), copyValue: copyNum(Math.PI * entity.radius * entity.radius) },
      ],
      visuals: [
        {
          kind: 'diameter',
          p1: rimA,
          p2: rimB,
          dimP1: rimA,
          dimP2: rimB,
          textAnchor: entity.center,
          primaryLabel: `${dLabel} (R ${formatSketchMm(entity.radius)})`,
        },
      ],
    };
  }

  if (entity.kind === 'curve') {
    const pts = entity.points;
    const midPt = pts[Math.floor(pts.length / 2)] ?? [0, 0, 0];
    const lenStr = formatMm(entity.length);
    return {
      mode: 'single',
      summaryTitle: 'Curve Length',
      primaryValue: lenStr,
      primaryCopyValue: copyNum(entity.length),
      metrics: [{ label: 'Length', value: lenStr, copyValue: copyNum(entity.length), accent: true }],
      visuals: [
        {
          kind: 'point',
          p1: pts[0] ?? midPt,
          p2: pts[pts.length - 1] ?? midPt,
          textAnchor: midPt,
          primaryLabel: `L ${lenStr}`,
        },
      ],
    };
  }

  // Face / Plane
  if (entity.isFillet && entity.radius !== undefined && entity.radius > 0) {
    const r = entity.radius;
    const rLabel = `R ${formatMm(r)}`;
    const centerOnAxis: Vec3 | null =
      entity.axisOrigin && entity.axisDir
        ? add3(
            entity.axisOrigin,
            scale3(entity.axisDir, dot3(sub3(entity.centroid, entity.axisOrigin), entity.axisDir)),
          )
        : null;
    const hasRadialSpan = centerOnAxis && dist3(centerOnAxis, entity.centroid) > 1e-4;
    return {
      mode: 'single',
      summaryTitle: 'Fillet',
      primaryValue: rLabel,
      primaryCopyValue: copyNum(r),
      metrics: [
        { label: 'Radius', value: formatMm(r), copyValue: copyNum(r), accent: true },
        { label: 'Diameter', value: formatMm(r * 2), copyValue: copyNum(r * 2) },
        { label: 'Area', value: formatArea(entity.area), copyValue: copyNum(entity.area) },
        ...(entity.perimeter > 1e-4
          ? [{ label: 'Perimeter', value: formatMm(entity.perimeter), copyValue: copyNum(entity.perimeter) }]
          : []),
      ],
      visuals: [
        hasRadialSpan
          ? {
              kind: 'radial',
              p1: centerOnAxis,
              p2: entity.centroid,
              dimP1: centerOnAxis,
              dimP2: entity.centroid,
              textAnchor: entity.centroid,
              primaryLabel: rLabel,
            }
          : {
              kind: 'face',
              p1: entity.centroid,
              p2: entity.centroid,
              textAnchor: entity.centroid,
              primaryLabel: `${rLabel} · A ${formatArea(entity.area)}`,
            },
      ],
    };
  }

  if (entity.surfaceType === 'cylinder' && entity.radius !== undefined) {
    const diam = entity.radius * 2;
    const dLabel = `Ø ${formatMm(diam)}`;
    const origin = entity.axisOrigin ?? entity.centroid;
    const dir = entity.axisDir ?? [0, 0, 1];
    const { u } = orthoBasis(dir);
    const rimA = add3(origin, scale3(u, entity.radius));
    const rimB = sub3(origin, scale3(u, entity.radius));
    return {
      mode: 'single',
      summaryTitle: entity.isHole ? 'Cylindrical Hole' : 'Cylindrical Face',
      primaryValue: dLabel,
      primaryCopyValue: copyNum(diam),
      metrics: [
        { label: 'Diameter', value: formatMm(diam), copyValue: copyNum(diam), accent: true },
        { label: 'Radius', value: formatMm(entity.radius), copyValue: copyNum(entity.radius) },
        ...(entity.height !== undefined && entity.height > 1e-4
          ? [{ label: 'Height', value: formatMm(entity.height), copyValue: copyNum(entity.height) }]
          : []),
        { label: 'Area', value: formatArea(entity.area), copyValue: copyNum(entity.area) },
      ],
      visuals: [
        {
          kind: 'diameter',
          p1: rimA,
          p2: rimB,
          dimP1: rimA,
          dimP2: rimB,
          textAnchor: entity.centroid,
          primaryLabel: `${dLabel} · A ${formatArea(entity.area)}`,
        },
      ],
    };
  }

  if (entity.surfaceType === 'sphere' || (entity.radius !== undefined && entity.radius > 0)) {
    const r = entity.radius ?? 0;
    const rLabel = `R ${formatMm(r)}`;
    return {
      mode: 'single',
      summaryTitle: entity.surfaceType === 'sphere' ? 'Spherical Face' : 'Curved / Fillet Face',
      primaryValue: rLabel,
      primaryCopyValue: copyNum(r),
      metrics: [
        { label: 'Radius', value: formatMm(r), copyValue: copyNum(r), accent: true },
        { label: 'Diameter', value: formatMm(r * 2), copyValue: copyNum(r * 2) },
        { label: 'Area', value: formatArea(entity.area), copyValue: copyNum(entity.area) },
        ...(entity.perimeter > 1e-4
          ? [{ label: 'Perimeter', value: formatMm(entity.perimeter), copyValue: copyNum(entity.perimeter) }]
          : []),
      ],
      visuals: [
        {
          kind: 'face',
          p1: entity.centroid,
          p2: entity.centroid,
          textAnchor: entity.centroid,
          primaryLabel: `${rLabel} · A ${formatArea(entity.area)}`,
        },
      ],
    };
  }

  const areaStr = formatArea(entity.area);
  const perimStr = formatMm(entity.perimeter);
  const isPlaneDatum = entity.source === 'plane';
  return {
    mode: 'single',
    summaryTitle: isPlaneDatum ? 'Construction Plane' : 'Face Properties',
    primaryValue: isPlaneDatum ? `Normal (${formatSketchMm(entity.normal[0])}, ${formatSketchMm(entity.normal[1])}, ${formatSketchMm(entity.normal[2])})` : areaStr,
    primaryCopyValue: copyNum(entity.area),
    metrics: [
      ...(!isPlaneDatum
        ? [
            { label: 'Area', value: areaStr, copyValue: copyNum(entity.area), accent: true },
            { label: 'Perimeter', value: perimStr, copyValue: copyNum(entity.perimeter) },
          ]
        : []),
      {
        label: 'Normal',
        value: `(${formatSketchMm(entity.normal[0])}, ${formatSketchMm(entity.normal[1])}, ${formatSketchMm(entity.normal[2])})`,
        copyValue: `${copyNum(entity.normal[0])}, ${copyNum(entity.normal[1])}, ${copyNum(entity.normal[2])}`,
      },
    ],
    visuals: [
      {
        kind: 'face',
        p1: entity.centroid,
        p2: entity.centroid,
        textAnchor: entity.centroid,
        primaryLabel: isPlaneDatum ? entity.label : `A ${areaStr} · P ${perimStr}`,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Pairwise Entity Measurement
// ---------------------------------------------------------------------------

export function measurePair(a: MeasureEntity, b: MeasureEntity): MeasureResult {
  // 1. Point + Point
  if (a.kind === 'point' && b.kind === 'point') {
    const d = dist3(a.point, b.point);
    const delta = sub3(b.point, a.point);
    const dStr = formatMm(d);
    return {
      mode: 'pair',
      summaryTitle: 'Point-to-Point Distance',
      primaryValue: dStr,
      primaryCopyValue: copyNum(d),
      delta: { dx: Math.abs(delta[0]), dy: Math.abs(delta[1]), dz: Math.abs(delta[2]) },
      metrics: [
        { label: 'Distance', value: dStr, copyValue: copyNum(d), accent: true },
        { label: 'ΔX', value: formatMm(Math.abs(delta[0])), copyValue: copyNum(Math.abs(delta[0])) },
        { label: 'ΔY', value: formatMm(Math.abs(delta[1])), copyValue: copyNum(Math.abs(delta[1])) },
        { label: 'ΔZ', value: formatMm(Math.abs(delta[2])), copyValue: copyNum(Math.abs(delta[2])) },
      ],
      visuals: [niceLinearVisual(a.point, b.point, dStr)],
    };
  }

  // 2. Point + Line
  if ((a.kind === 'point' && b.kind === 'line') || (a.kind === 'line' && b.kind === 'point')) {
    const pt = a.kind === 'point' ? a : (b as Extract<MeasureEntity, { kind: 'point' }>);
    const line = a.kind === 'line' ? a : (b as Extract<MeasureEntity, { kind: 'line' }>);
    const proj = projectPointOnInfiniteLine(pt.point, line.a, line.b);
    const segClosest = closestPointOnSegment(pt.point, line.a, line.b);
    const delta = sub3(proj.point, pt.point);
    const dStr = formatMm(proj.perpDist);
    const extAnchor = proj.t < 0 ? line.a : proj.t > 1 ? line.b : proj.point;
    const metrics: MeasureMetric[] = [
      { label: 'Perp. Distance', value: dStr, copyValue: copyNum(proj.perpDist), accent: true },
    ];
    if (Math.abs(segClosest.dist - proj.perpDist) > 1e-3) {
      metrics.push({ label: 'Min Distance', value: formatMm(segClosest.dist), copyValue: copyNum(segClosest.dist) });
    }
    metrics.push(
      { label: 'ΔX', value: formatMm(Math.abs(delta[0])), copyValue: copyNum(Math.abs(delta[0])) },
      { label: 'ΔY', value: formatMm(Math.abs(delta[1])), copyValue: copyNum(Math.abs(delta[1])) },
      { label: 'ΔZ', value: formatMm(Math.abs(delta[2])), copyValue: copyNum(Math.abs(delta[2])) },
    );
    return {
      mode: 'pair',
      summaryTitle: 'Point-to-Line Distance',
      primaryValue: dStr,
      primaryCopyValue: copyNum(proj.perpDist),
      delta: { dx: Math.abs(delta[0]), dy: Math.abs(delta[1]), dz: Math.abs(delta[2]) },
      metrics,
      visuals: [niceLinearVisual(pt.point, proj.point, dStr, pt.point, extAnchor)],
    };
  }

  // 3. Point + Circle/Arc
  if ((a.kind === 'point' && b.kind === 'circle') || (a.kind === 'circle' && b.kind === 'point')) {
    const pt = a.kind === 'point' ? a : (b as Extract<MeasureEntity, { kind: 'point' }>);
    const cir = a.kind === 'circle' ? a : (b as Extract<MeasureEntity, { kind: 'circle' }>);
    const n = norm3(cir.normal);
    const rel = sub3(pt.point, cir.center);
    const inPlane = sub3(rel, scale3(n, dot3(rel, n)));
    const inPlaneLen = len3(inPlane);
    const dir = inPlaneLen > 1e-6 ? scale3(inPlane, 1 / inPlaneLen) : orthoBasis(n).u;
    const rimPt = add3(cir.center, scale3(dir, cir.radius));
    const rimDist = dist3(pt.point, rimPt);
    const centerDist = dist3(pt.point, cir.center);
    const dStr = formatMm(rimDist);
    return {
      mode: 'pair',
      summaryTitle: 'Point-to-Circle Distance',
      primaryValue: dStr,
      primaryCopyValue: copyNum(rimDist),
      metrics: [
        { label: 'Rim Distance', value: dStr, copyValue: copyNum(rimDist), accent: true },
        { label: 'Center Distance', value: formatMm(centerDist), copyValue: copyNum(centerDist) },
      ],
      visuals: [niceLinearVisual(pt.point, rimPt, dStr)],
    };
  }

  // 4. Point + Face
  if ((a.kind === 'point' && b.kind === 'face') || (a.kind === 'face' && b.kind === 'point')) {
    const pt = a.kind === 'point' ? a : (b as Extract<MeasureEntity, { kind: 'point' }>);
    const face = a.kind === 'face' ? a : (b as Extract<MeasureEntity, { kind: 'face' }>);
    if (face.surfaceType === 'plane') {
      const n = norm3(face.normal);
      const signed = dot3(sub3(pt.point, face.origin), n);
      const planeFoot = sub3(pt.point, scale3(n, signed));
      const perpDist = Math.abs(signed);
      const dStr = formatMm(perpDist);
      const onFace = closestPointOnFace(planeFoot, face);
      const delta = sub3(planeFoot, pt.point);
      return {
        mode: 'pair',
        summaryTitle: 'Point-to-Plane Distance',
        primaryValue: dStr,
        primaryCopyValue: copyNum(perpDist),
        delta: { dx: Math.abs(delta[0]), dy: Math.abs(delta[1]), dz: Math.abs(delta[2]) },
        metrics: [
          { label: 'Normal Distance', value: dStr, copyValue: copyNum(perpDist), accent: true },
          { label: 'Min Distance', value: formatMm(dist3(pt.point, onFace)), copyValue: copyNum(dist3(pt.point, onFace)) },
        ],
        visuals: [niceLinearVisual(pt.point, planeFoot, dStr, pt.point, onFace)],
      };
    }
    const q = closestPointOnFace(pt.point, face);
    const d = dist3(pt.point, q);
    const dStr = formatMm(d);
    return {
      mode: 'pair',
      summaryTitle: 'Point-to-Face Distance',
      primaryValue: dStr,
      primaryCopyValue: copyNum(d),
      metrics: [{ label: 'Min Distance', value: dStr, copyValue: copyNum(d), accent: true }],
      visuals: [niceLinearVisual(pt.point, q, dStr)],
    };
  }

  // 5. Line + Line
  if (a.kind === 'line' && b.kind === 'line') {
    return measureLinePair(a, b);
  }

  // 6. Circle/Arc + Line (Tangent distance!)
  if ((a.kind === 'circle' && b.kind === 'line') || (a.kind === 'line' && b.kind === 'circle')) {
    const cir = a.kind === 'circle' ? a : (b as Extract<MeasureEntity, { kind: 'circle' }>);
    const line = a.kind === 'line' ? a : (b as Extract<MeasureEntity, { kind: 'line' }>);
    return measureCircleLine(cir, line);
  }

  // 7. Circle/Arc + Circle/Arc
  if (a.kind === 'circle' && b.kind === 'circle') {
    return measureCirclePair(a, b);
  }

  // 8. Line + Face
  if ((a.kind === 'line' && b.kind === 'face') || (a.kind === 'face' && b.kind === 'line')) {
    const line = a.kind === 'line' ? a : (b as Extract<MeasureEntity, { kind: 'line' }>);
    const face = a.kind === 'face' ? a : (b as Extract<MeasureEntity, { kind: 'face' }>);
    return measureLineFace(line, face);
  }

  // 9. Circle/Arc + Face
  if ((a.kind === 'circle' && b.kind === 'face') || (a.kind === 'face' && b.kind === 'circle')) {
    const cir = a.kind === 'circle' ? a : (b as Extract<MeasureEntity, { kind: 'circle' }>);
    const face = a.kind === 'face' ? a : (b as Extract<MeasureEntity, { kind: 'face' }>);
    return measureCircleFace(cir, face);
  }

  // 10. Face + Face
  if (a.kind === 'face' && b.kind === 'face') {
    return measureFacePair(a, b);
  }

  // 10. General curve / fallback closest points
  return measureFallbackPair(a, b);
}

function measureLinePair(
  a: Extract<MeasureEntity, { kind: 'line' }>,
  b: Extract<MeasureEntity, { kind: 'line' }>,
): MeasureResult {
  const d1 = norm3(sub3(a.b, a.a));
  const d2 = norm3(sub3(b.b, b.a));
  const cross = cross3(d1, d2);
  const sinAngle = len3(cross);
  const absDot = clamp(Math.abs(dot3(d1, d2)), 0, 1);
  const acuteRad = Math.atan2(sinAngle, absDot);
  const acuteDeg = (acuteRad * 180) / Math.PI;

  // Parallel check (< 0.01°)
  if (acuteDeg < 0.01) {
    const midA = mid3(a.a, a.b);
    const projB = projectPointOnInfiniteLine(midA, b.a, b.b);
    const perpDist = dist3(midA, projB.point);
    const segClosest = closestPointsSegments(a.a, a.b, b.a, b.b);
    const extB = projB.t < 0 ? b.a : projB.t > 1 ? b.b : projB.point;
    const dStr = formatMm(perpDist);
    const delta = sub3(projB.point, midA);
    const metrics: MeasureMetric[] = [
      { label: 'Distance', value: dStr, copyValue: copyNum(perpDist), accent: true },
    ];
    if (Math.abs(segClosest.dist - perpDist) > 1e-3) {
      metrics.push({ label: 'Min Segment Gap', value: formatMm(segClosest.dist), copyValue: copyNum(segClosest.dist) });
    }
    metrics.push(
      { label: 'ΔX', value: formatMm(Math.abs(delta[0])), copyValue: copyNum(Math.abs(delta[0])) },
      { label: 'ΔY', value: formatMm(Math.abs(delta[1])), copyValue: copyNum(Math.abs(delta[1])) },
      { label: 'ΔZ', value: formatMm(Math.abs(delta[2])), copyValue: copyNum(Math.abs(delta[2])) },
    );
    return {
      mode: 'pair',
      summaryTitle: perpDist < 1e-4 ? 'Collinear Lines' : 'Parallel Distance',
      primaryValue: dStr,
      primaryCopyValue: copyNum(perpDist),
      delta: { dx: Math.abs(delta[0]), dy: Math.abs(delta[1]), dz: Math.abs(delta[2]) },
      metrics,
      visuals: [niceLinearVisual(midA, projB.point, dStr, midA, extB)],
    };
  }

  // Non-parallel: compute angle + closest approach
  const inf = closestPointsInfiniteLines(a.a, d1, b.a, d2);
  const seg = closestPointsSegments(a.a, a.b, b.a, b.b);
  const vertex = mid3(inf.c1, inf.c2);

  const midA = mid3(a.a, a.b);
  const midB = mid3(b.a, b.b);
  const toMidAFromC1 = sub3(midA, inf.c1);
  const toMidBFromC2 = sub3(midB, inf.c2);

  const projA = dot3(toMidAFromC1, d1);
  const projB = dot3(toMidBFromC2, d2);
  const r1 = projA >= -1e-4 ? d1 : scale3(d1, -1);
  let r2 = projB >= -1e-4 ? d2 : scale3(d2, -1);
  if (Math.abs(projA) <= 1e-4 || Math.abs(projB) <= 1e-4) {
    if (dot3(r1, r2) < 0) r2 = scale3(r2, -1);
  }

  const distToA = len3(toMidAFromC1);
  const distToB = len3(toMidBFromC2);
  const avgSpan = (a.length + b.length) * 0.35;
  const arcRadius =
    distToA > 1e-2 && distToB > 1e-2
      ? clamp((distToA + distToB) * 0.5, 4, Math.max(8, Math.max(distToA, distToB) * 0.85))
      : clamp(avgSpan, 6, 45);

  const { points: arcPoints, angleRad } = buildSlerpArc3D(vertex, r1, r2, arcRadius, 32);
  const measuredDeg = (angleRad * 180) / Math.PI;
  const suppDeg = 180 - measuredDeg;
  const angStr = formatDeg(measuredDeg);

  const arcStart = arcPoints[0] ?? add3(vertex, scale3(r1, arcRadius));
  const arcEnd = arcPoints[arcPoints.length - 1] ?? add3(vertex, scale3(r2, arcRadius));
  const anchorA = dist3(a.a, arcStart) < dist3(a.b, arcStart) ? a.a : a.b;
  const anchorB = dist3(b.a, arcEnd) < dist3(b.b, arcEnd) ? b.a : b.b;
  const textAnchor = arcPoints[Math.floor(arcPoints.length / 2)] ?? vertex;

  const isSkew = inf.dist > 1e-2;
  const metrics: MeasureMetric[] = [
    { label: 'Angle', value: angStr, copyValue: copyNum(measuredDeg), accent: true },
    ...(Math.abs(measuredDeg - 90) > 0.05
      ? [{ label: 'Supplement', value: formatDeg(suppDeg), copyValue: copyNum(suppDeg) }]
      : []),
  ];
  if (isSkew) {
    metrics.push({ label: 'Min 3D Distance', value: formatMm(seg.dist), copyValue: copyNum(seg.dist) });
    metrics.push({ label: 'Skew Gap', value: formatMm(inf.dist), copyValue: copyNum(inf.dist) });
  } else {
    metrics.push({ label: 'Min Distance', value: formatMm(seg.dist), copyValue: copyNum(seg.dist) });
  }

  return {
    mode: 'pair',
    summaryTitle: isSkew ? 'Angle & Skew Distance' : 'Angle Between Lines',
    primaryValue: angStr,
    primaryCopyValue: copyNum(measuredDeg),
    metrics,
    visuals: [
      {
        kind: 'angular',
        p1: arcStart,
        p2: arcEnd,
        arc: {
          center: vertex,
          points: arcPoints,
          startAnchor: anchorA,
          endAnchor: anchorB,
        },
        textAnchor,
        primaryLabel: isSkew ? `${angStr} · ${formatMm(inf.dist)}` : angStr,
        ...(isSkew
          ? {
              secondaryCallout: {
                p1: inf.c1,
                p2: inf.c2,
                label: formatMm(inf.dist),
              },
            }
          : {}),
      },
    ],
  };
}

function measureCircleLine(
  cir: Extract<MeasureEntity, { kind: 'circle' }>,
  line: Extract<MeasureEntity, { kind: 'line' }>,
): MeasureResult {
  const n = norm3(cir.normal);
  const lineVec = sub3(line.b, line.a);
  const lineLen = len3(lineVec);
  const lineDir = lineLen > 1e-9 ? scale3(lineVec, 1 / lineLen) : [1, 0, 0] as Vec3;

  // Check if line lies parallel to / coplanar with circle's plane
  const dirPlaneDot = Math.abs(dot3(lineDir, n));
  const centerPlaneOff = Math.abs(dot3(sub3(line.a, cir.center), n));
  const isCoplanar = dirPlaneDot < 1e-3 && centerPlaneOff < 1e-2;

  if (isCoplanar) {
    const perp = norm3(cross3(n, lineDir));
    const signed = dot3(sub3(cir.center, line.a), perp);
    const centerToLine = Math.abs(signed);
    const side = signed >= 0 ? 1 : -1;
    const rim = sub3(cir.center, scale3(perp, side * cir.radius));
    const proj = projectPointOnInfiniteLine(rim, line.a, line.b);
    const tangentDist = Math.abs(centerToLine - cir.radius);
    const extAnchor = proj.t < 0 ? line.a : proj.t > 1 ? line.b : proj.point;
    const dStr = formatMm(tangentDist);
    const delta = sub3(proj.point, rim);

    return {
      mode: 'pair',
      summaryTitle: 'Tangent Distance',
      primaryValue: dStr,
      primaryCopyValue: copyNum(tangentDist),
      delta: { dx: Math.abs(delta[0]), dy: Math.abs(delta[1]), dz: Math.abs(delta[2]) },
      metrics: [
        { label: 'Tangent Distance', value: dStr, copyValue: copyNum(tangentDist), accent: true },
        { label: 'Center to Line', value: formatMm(centerToLine), copyValue: copyNum(centerToLine) },
        { label: 'Max Rim Distance', value: formatMm(centerToLine + cir.radius), copyValue: copyNum(centerToLine + cir.radius) },
      ],
      visuals: [niceLinearVisual(rim, proj.point, dStr, rim, extAnchor)],
    };
  }

  // General 3D circle/arc to line: sample & refine closest point on circle/arc to line
  const samples = sampleCirclePoints(cir, 96);
  let bestIdx = 0;
  let bestInf = Infinity;
  let bestSeg = Infinity;
  let bestInfPt = samples[0];
  let bestSegPt = samples[0];
  let bestLineInfPt = line.a;
  let bestProjT = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const p = samples[i];
    const inf = projectPointOnInfiniteLine(p, line.a, line.b);
    if (inf.perpDist < bestInf) {
      bestInf = inf.perpDist;
      bestInfPt = p;
      bestLineInfPt = inf.point;
      bestProjT = inf.t;
      bestIdx = i;
    }
    const seg = closestPointOnSegment(p, line.a, line.b);
    if (seg.dist < bestSeg) {
      bestSeg = seg.dist;
      bestSegPt = p;
    }
  }

  // Local golden-section refinement around bestIdx when full circle
  if (!cir.isArc && samples.length > 4) {
    const { u, v } = orthoBasis(n);
    const step = (Math.PI * 2) / samples.length;
    let lo = (bestIdx - 1) * step;
    let hi = (bestIdx + 1) * step;
    const evalAngle = (ang: number) => {
      const p = add3(cir.center, add3(scale3(u, Math.cos(ang) * cir.radius), scale3(v, Math.sin(ang) * cir.radius)));
      return { p, inf: projectPointOnInfiniteLine(p, line.a, line.b) };
    };
    for (let iter = 0; iter < 24; iter += 1) {
      const m1 = lo + (hi - lo) * 0.381966;
      const m2 = lo + (hi - lo) * 0.618034;
      const e1 = evalAngle(m1);
      const e2 = evalAngle(m2);
      if (e1.inf.perpDist < e2.inf.perpDist) {
        hi = m2;
        if (e1.inf.perpDist < bestInf) {
          bestInf = e1.inf.perpDist;
          bestInfPt = e1.p;
          bestLineInfPt = e1.inf.point;
          bestProjT = e1.inf.t;
        }
      } else {
        lo = m1;
        if (e2.inf.perpDist < bestInf) {
          bestInf = e2.inf.perpDist;
          bestInfPt = e2.p;
          bestLineInfPt = e2.inf.point;
          bestProjT = e2.inf.t;
        }
      }
    }
  }

  const centerToLine = projectPointOnInfiniteLine(cir.center, line.a, line.b).perpDist;
  const extAnchor = bestProjT < 0 ? line.a : bestProjT > 1 ? line.b : bestLineInfPt;
  const dStr = formatMm(bestInf);
  return {
    mode: 'pair',
    summaryTitle: 'Circle-to-Line Tangent Distance',
    primaryValue: dStr,
    primaryCopyValue: copyNum(bestInf),
    metrics: [
      { label: 'Tangent Distance', value: dStr, copyValue: copyNum(bestInf), accent: true },
      ...(Math.abs(bestSeg - bestInf) > 1e-3
        ? [{ label: 'Min Segment Dist', value: formatMm(bestSeg), copyValue: copyNum(bestSeg) }]
        : []),
      { label: 'Center to Line', value: formatMm(centerToLine), copyValue: copyNum(centerToLine) },
    ],
    visuals: [
      niceLinearVisual(
        bestInfPt,
        bestLineInfPt,
        dStr,
        bestInfPt,
        extAnchor,
      ),
    ],
    ...(bestSegPt ? {} : {}),
  };
}

function measureCirclePair(
  a: Extract<MeasureEntity, { kind: 'circle' }>,
  b: Extract<MeasureEntity, { kind: 'circle' }>,
): MeasureResult {
  const nA = norm3(a.normal);
  const nB = norm3(b.normal);
  const coplanar =
    Math.abs(dot3(nA, nB)) > 0.999 &&
    Math.abs(dot3(sub3(b.center, a.center), nA)) < 1e-2;
  const centerDist = dist3(a.center, b.center);

  if (coplanar) {
    const dir = centerDist > 1e-5 ? scale3(sub3(b.center, a.center), 1 / centerDist) : orthoBasis(nA).u;
    let rimA: Vec3;
    let rimB: Vec3;
    let rimDist: number;
    if (centerDist >= Math.abs(a.radius - b.radius) - 1e-6) {
      rimA = add3(a.center, scale3(dir, a.radius));
      rimB = sub3(b.center, scale3(dir, b.radius));
      rimDist = Math.max(0, centerDist - a.radius - b.radius);
    } else if (a.radius >= b.radius) {
      rimA = add3(a.center, scale3(dir, a.radius));
      rimB = add3(b.center, scale3(dir, b.radius));
      rimDist = Math.max(0, a.radius - b.radius - centerDist);
    } else {
      rimA = sub3(a.center, scale3(dir, a.radius));
      rimB = sub3(b.center, scale3(dir, b.radius));
      rimDist = Math.max(0, b.radius - a.radius - centerDist);
    }
    const maxDist = centerDist + a.radius + b.radius;
    const isConcentric = centerDist < 1e-4;
    const primary = isConcentric ? rimDist : rimDist;
    const dStr = formatMm(primary);
    return {
      mode: 'pair',
      summaryTitle: isConcentric ? 'Concentric Radial Gap' : 'Circle-to-Circle Distance',
      primaryValue: dStr,
      primaryCopyValue: copyNum(primary),
      metrics: [
        { label: isConcentric ? 'Radial Gap' : 'Min Rim Distance', value: dStr, copyValue: copyNum(primary), accent: true },
        { label: 'Center Distance', value: formatMm(centerDist), copyValue: copyNum(centerDist) },
        { label: 'Max Rim Distance', value: formatMm(maxDist), copyValue: copyNum(maxDist) },
      ],
      visuals: [
        niceLinearVisual(
          rimA,
          rimB,
          isConcentric ? `Gap ${dStr}` : dStr,
        ),
        ...(!isConcentric
          ? [
              {
                kind: 'linear' as const,
                p1: a.center,
                p2: b.center,
                dimP1: a.center,
                dimP2: b.center,
                textAnchor: mid3(a.center, b.center),
                primaryLabel: `Ctr ${formatMm(centerDist)}`,
              },
            ]
          : []),
      ].slice(0, 1),
    };
  }

  // Non-coplanar 3D circles
  const ptsA = sampleCirclePoints(a, 72);
  const ptsB = sampleCirclePoints(b, 72);
  let bestD = Infinity;
  let bestPA = ptsA[0];
  let bestPB = ptsB[0];
  for (const pa of ptsA) {
    for (const pb of ptsB) {
      const d = dist3(pa, pb);
      if (d < bestD) {
        bestD = d;
        bestPA = pa;
        bestPB = pb;
      }
    }
  }
  const dStr = formatMm(bestD);
  return {
    mode: 'pair',
    summaryTitle: 'Circle-to-Circle 3D Distance',
    primaryValue: dStr,
    primaryCopyValue: copyNum(bestD),
    metrics: [
      { label: 'Min Distance', value: dStr, copyValue: copyNum(bestD), accent: true },
      { label: 'Center Distance', value: formatMm(centerDist), copyValue: copyNum(centerDist) },
    ],
    visuals: [niceLinearVisual(bestPA, bestPB, dStr)],
  };
}

function measureLineFace(
  line: Extract<MeasureEntity, { kind: 'line' }>,
  face: Extract<MeasureEntity, { kind: 'face' }>,
): MeasureResult {
  if (face.surfaceType === 'cylinder' && face.axisOrigin && face.axisDir && face.radius !== undefined) {
    const lineDir = norm3(sub3(line.b, line.a));
    const axDir = norm3(face.axisDir);
    const inf = closestPointsInfiniteLines(face.axisOrigin, axDir, line.a, lineDir);
    const axisDist = inf.parallel
      ? projectPointOnInfiniteLine(mid3(line.a, line.b), face.axisOrigin, add3(face.axisOrigin, axDir)).perpDist
      : inf.dist;
    const axisPt = inf.parallel
      ? projectPointOnInfiniteLine(mid3(line.a, line.b), face.axisOrigin, add3(face.axisOrigin, axDir)).point
      : inf.c1;
    const linePt = inf.parallel ? mid3(line.a, line.b) : inf.c2;
    const wallDist = Math.abs(axisDist - face.radius);
    const dirToLine = axisDist > 1e-6 ? norm3(sub3(linePt, axisPt)) : orthoBasis(axDir).u;
    const wallPt = add3(axisPt, scale3(dirToLine, face.radius));
    const dStr = formatMm(wallDist);
    const sinA = len3(cross3(lineDir, axDir));
    const cosA = clamp(Math.abs(dot3(lineDir, axDir)), 0, 1);
    const angDeg = (Math.atan2(sinA, cosA) * 180) / Math.PI;
    return {
      mode: 'pair',
      summaryTitle: 'Line-to-Cylinder Distance',
      primaryValue: dStr,
      primaryCopyValue: copyNum(wallDist),
      metrics: [
        { label: 'Tangent Distance', value: dStr, copyValue: copyNum(wallDist), accent: true },
        { label: 'Axis Distance', value: formatMm(axisDist), copyValue: copyNum(axisDist) },
        ...(angDeg >= 0.05
          ? [{ label: 'Angle to Axis', value: formatDeg(angDeg), copyValue: copyNum(angDeg) }]
          : []),
      ],
      visuals: [niceLinearVisual(linePt, wallPt, dStr)],
    };
  }

  if (face.surfaceType === 'plane') {
    const n = norm3(face.normal);
    const lineDir = norm3(sub3(line.b, line.a));
    const sinTheta = clamp(Math.abs(dot3(lineDir, n)), 0, 1);
    const angleDeg = (Math.asin(sinTheta) * 180) / Math.PI;
    if (angleDeg < 0.01) {
      const midL = mid3(line.a, line.b);
      const signed = dot3(sub3(midL, face.origin), n);
      const planeFoot = sub3(midL, scale3(n, signed));
      const dist = Math.abs(signed);
      const faceAnchor = closestPointOnFace(planeFoot, face);
      const dStr = formatMm(dist);
      return {
        mode: 'pair',
        summaryTitle: 'Line-to-Plane Distance',
        primaryValue: dStr,
        primaryCopyValue: copyNum(dist),
        metrics: [
          { label: 'Plane Distance', value: dStr, copyValue: copyNum(dist), accent: true },
          { label: 'Angle', value: '0°', copyValue: '0' },
        ],
        visuals: [niceLinearVisual(midL, planeFoot, dStr, midL, faceAnchor)],
      };
    }

    // Line angled to plane -> intersection point + curved arrow to line projection on plane
    const denom = dot3(lineDir, n);
    const tHit = dot3(sub3(face.origin, line.a), n) / denom;
    const hit = add3(line.a, scale3(lineDir, tHit));
    const midL = mid3(line.a, line.b);
    const toMid = sub3(midL, hit);
    const dirLine = len3(toMid) > 1e-4 ? norm3(toMid) : lineDir;
    const projMid = sub3(midL, scale3(n, dot3(sub3(midL, face.origin), n)));
    const toProj = sub3(projMid, hit);
    const dirPlane = len3(toProj) > 1e-4 ? norm3(toProj) : norm3(sub3(dirLine, scale3(n, dot3(dirLine, n))));
    const arcRadius = clamp(dist3(hit, midL) * 0.7, 6, 40);
    const { points: arcPoints } = buildSlerpArc3D(hit, dirLine, dirPlane, arcRadius, 28);
    const angStr = formatDeg(angleDeg);
    const arcStart = arcPoints[0] ?? hit;
    const arcEnd = arcPoints[arcPoints.length - 1] ?? hit;
    return {
      mode: 'pair',
      summaryTitle: 'Line-to-Plane Angle',
      primaryValue: angStr,
      primaryCopyValue: copyNum(angleDeg),
      metrics: [
        { label: 'Angle to Plane', value: angStr, copyValue: copyNum(angleDeg), accent: true },
        { label: 'Angle to Normal', value: formatDeg(90 - angleDeg), copyValue: copyNum(90 - angleDeg) },
      ],
      visuals: [
        {
          kind: 'angular',
          p1: arcStart,
          p2: arcEnd,
          arc: {
            center: hit,
            points: arcPoints,
            startAnchor: midL,
            endAnchor: closestPointOnFace(arcEnd, face),
          },
          textAnchor: arcPoints[Math.floor(arcPoints.length / 2)] ?? hit,
          primaryLabel: angStr,
        },
      ],
    };
  }

  return measureFallbackPair(line, face);
}

function measureCircleFace(
  cir: Extract<MeasureEntity, { kind: 'circle' }>,
  face: Extract<MeasureEntity, { kind: 'face' }>,
): MeasureResult {
  if (face.surfaceType === 'plane') {
    const nCir = norm3(cir.normal);
    const nFace = norm3(face.normal);
    const alignment = Math.abs(dot3(nCir, nFace));
    const signedCenter = dot3(sub3(cir.center, face.origin), nFace);
    const centerDist = Math.abs(signedCenter);

    if (alignment > 0.999) {
      const planeFoot = sub3(cir.center, scale3(nFace, signedCenter));
      const { u } = orthoBasis(nCir);
      const rimPt = add3(cir.center, scale3(u, cir.radius));
      const rimFoot = sub3(rimPt, scale3(nFace, signedCenter));
      const dStr = formatMm(centerDist);
      return {
        mode: 'pair',
        summaryTitle: 'Circle-to-Plane Distance',
        primaryValue: dStr,
        primaryCopyValue: copyNum(centerDist),
        metrics: [
          { label: 'Plane Distance', value: dStr, copyValue: copyNum(centerDist), accent: true },
        ],
        visuals: [niceLinearVisual(rimPt, rimFoot, dStr, cir.center, closestPointOnFace(planeFoot, face))],
      };
    }

    if (alignment < 1e-3) {
      // Circle lies perpendicular to plane -> tangent distance to rim
      const side = signedCenter >= 0 ? 1 : -1;
      const rimPt = sub3(cir.center, scale3(nFace, side * cir.radius));
      const planeFoot = sub3(rimPt, scale3(nFace, dot3(sub3(rimPt, face.origin), nFace)));
      const tangentDist = Math.abs(centerDist - cir.radius);
      const dStr = formatMm(tangentDist);
      return {
        mode: 'pair',
        summaryTitle: 'Circle-to-Plane Tangent Distance',
        primaryValue: dStr,
        primaryCopyValue: copyNum(tangentDist),
        metrics: [
          { label: 'Tangent Distance', value: dStr, copyValue: copyNum(tangentDist), accent: true },
          { label: 'Center to Plane', value: formatMm(centerDist), copyValue: copyNum(centerDist) },
        ],
        visuals: [niceLinearVisual(rimPt, planeFoot, dStr, rimPt, closestPointOnFace(planeFoot, face))],
      };
    }
  }

  return measureFallbackPair(cir, face);
}

function measureFacePair(
  a: Extract<MeasureEntity, { kind: 'face' }>,
  b: Extract<MeasureEntity, { kind: 'face' }>,
): MeasureResult {
  // Cylinder + Cylinder
  if (
    a.surfaceType === 'cylinder' &&
    b.surfaceType === 'cylinder' &&
    a.axisOrigin &&
    a.axisDir &&
    b.axisOrigin &&
    b.axisDir &&
    a.radius !== undefined &&
    b.radius !== undefined
  ) {
    const d1 = norm3(a.axisDir);
    const d2 = norm3(b.axisDir);
    const sinA = len3(cross3(d1, d2));
    const cosA = clamp(Math.abs(dot3(d1, d2)), 0, 1);
    const angDeg = (Math.atan2(sinA, cosA) * 180) / Math.PI;
    if (angDeg < 0.05) {
      const footB = projectPointOnInfiniteLine(a.centroid, b.axisOrigin, add3(b.axisOrigin, d2)).point;
      const footA = projectPointOnInfiniteLine(a.centroid, a.axisOrigin, add3(a.axisOrigin, d1)).point;
      const axisDist = dist3(footA, footB);
      const isCoaxial = axisDist < 1e-3;
      const gap = isCoaxial
        ? Math.abs(a.radius - b.radius)
        : axisDist >= Math.abs(a.radius - b.radius)
          ? Math.max(0, axisDist - a.radius - b.radius)
          : Math.max(0, Math.abs(a.radius - b.radius) - axisDist);
      const dStr = formatMm(isCoaxial ? gap : axisDist);
      return {
        mode: 'pair',
        summaryTitle: isCoaxial ? 'Coaxial Cylinders' : 'Parallel Cylinders',
        primaryValue: dStr,
        primaryCopyValue: copyNum(isCoaxial ? gap : axisDist),
        metrics: [
          { label: 'Center Distance', value: formatMm(axisDist), copyValue: copyNum(axisDist), accent: !isCoaxial },
          { label: 'Surface Gap', value: formatMm(gap), copyValue: copyNum(gap), accent: isCoaxial },
          { label: 'Max Surface Dist', value: formatMm(axisDist + a.radius + b.radius), copyValue: copyNum(axisDist + a.radius + b.radius) },
        ],
        visuals: [niceLinearVisual(footA, footB, isCoaxial ? `Gap ${formatMm(gap)}` : `Ctr ${formatMm(axisDist)}`)],
      };
    }
  }

  // Cylinder + Plane
  if (
    (a.surfaceType === 'cylinder' && b.surfaceType === 'plane') ||
    (a.surfaceType === 'plane' && b.surfaceType === 'cylinder')
  ) {
    const cyl = a.surfaceType === 'cylinder' ? a : b;
    const pln = a.surfaceType === 'plane' ? a : b;
    if (cyl.axisOrigin && cyl.axisDir && cyl.radius !== undefined) {
      const n = norm3(pln.normal);
      const ax = norm3(cyl.axisDir);
      if (Math.abs(dot3(ax, n)) < 1e-3) {
        const axisPt = projectPointOnInfiniteLine(cyl.centroid, cyl.axisOrigin, add3(cyl.axisOrigin, ax)).point;
        const signed = dot3(sub3(axisPt, pln.origin), n);
        const axisDist = Math.abs(signed);
        const side = signed >= 0 ? 1 : -1;
        const rimPt = sub3(axisPt, scale3(n, side * cyl.radius));
        const planeFoot = sub3(axisPt, scale3(n, signed));
        const tangentDist = Math.abs(axisDist - cyl.radius);
        const dStr = formatMm(tangentDist);
        return {
          mode: 'pair',
          summaryTitle: 'Cylinder-to-Plane Distance',
          primaryValue: dStr,
          primaryCopyValue: copyNum(tangentDist),
          metrics: [
            { label: 'Tangent Distance', value: dStr, copyValue: copyNum(tangentDist), accent: true },
            { label: 'Axis to Plane', value: formatMm(axisDist), copyValue: copyNum(axisDist) },
          ],
          visuals: [niceLinearVisual(rimPt, planeFoot, dStr, rimPt, closestPointOnFace(planeFoot, pln))],
        };
      }
    }
  }

  // Plane + Plane
  if (a.surfaceType === 'plane' && b.surfaceType === 'plane') {
    const n1 = norm3(a.normal);
    const n2 = norm3(b.normal);
    const cross = cross3(n1, n2);
    const sinA = len3(cross);
    const absDot = clamp(Math.abs(dot3(n1, n2)), 0, 1);
    const acuteRad = Math.atan2(sinA, absDot);
    const acuteDeg = (acuteRad * 180) / Math.PI;

    // Parallel planes (< 0.01°)
    if (acuteDeg < 0.01) {
      const signed = dot3(sub3(b.origin, a.origin), n1);
      const planeDist = Math.abs(signed);
      const anchorA = a.centroid;
      const projectedB = add3(anchorA, scale3(n1, signed));
      const nearestB = closestPointOnFace(projectedB, b);
      const min3d = dist3(anchorA, nearestB);
      const dStr = formatMm(planeDist);
      const delta = sub3(projectedB, anchorA);
      const metrics: MeasureMetric[] = [
        { label: 'Plane Distance', value: dStr, copyValue: copyNum(planeDist), accent: true },
      ];
      if (Math.abs(min3d - planeDist) > 1e-2) {
        metrics.push({ label: 'Min 3D Distance', value: formatMm(min3d), copyValue: copyNum(min3d) });
      }
      metrics.push(
        { label: 'ΔX', value: formatMm(Math.abs(delta[0])), copyValue: copyNum(Math.abs(delta[0])) },
        { label: 'ΔY', value: formatMm(Math.abs(delta[1])), copyValue: copyNum(Math.abs(delta[1])) },
        { label: 'ΔZ', value: formatMm(Math.abs(delta[2])), copyValue: copyNum(Math.abs(delta[2])) },
      );
      return {
        mode: 'pair',
        summaryTitle: planeDist < 1e-4 ? 'Coplanar Faces' : 'Parallel Face Distance',
        primaryValue: dStr,
        primaryCopyValue: copyNum(planeDist),
        delta: { dx: Math.abs(delta[0]), dy: Math.abs(delta[1]), dz: Math.abs(delta[2]) },
        metrics,
        visuals: [niceLinearVisual(anchorA, projectedB, dStr, anchorA, nearestB)],
      };
    }

    // Angled planes -> compute line of intersection, hinge point P nearest mid(c1,c2), and draw curved arrow between face directions!
    const axis = norm3(cross);
    const d1 = dot3(a.origin, n1);
    const d2 = dot3(b.origin, n2);
    const midC = mid3(a.centroid, b.centroid);
    const d3 = dot3(midC, axis);

    // Solve [n1; n2; axis] * P = [d1, d2, d3]
    const c23 = cross3(n2, axis);
    const c31 = cross3(axis, n1);
    const c12 = cross3(n1, n2);
    const det = dot3(n1, c23);
    const P =
      Math.abs(det) > 1e-10
        ? scale3(add3(add3(scale3(c23, d1), scale3(c31, d2)), scale3(c12, d3)), 1 / det)
        : midC;

    const projPlane = (pt: Vec3) => {
      const rel = sub3(pt, P);
      return sub3(rel, scale3(axis, dot3(rel, axis)));
    };
    const w1 = projPlane(a.centroid);
    const w2 = projPlane(b.centroid);
    const l1 = len3(w1);
    const l2 = len3(w2);

    let dir1 = l1 > 1e-4 ? scale3(w1, 1 / l1) : norm3(cross3(axis, n1));
    let dir2 = l2 > 1e-4 ? scale3(w2, 1 / l2) : norm3(cross3(axis, n2));
    if (l1 <= 1e-4 || l2 <= 1e-4) {
      if (dot3(dir1, dir2) < 0) dir2 = scale3(dir2, -1);
    }

    const arcRadius =
      l1 > 1e-2 && l2 > 1e-2
        ? clamp((l1 + l2) * 0.5, 4, Math.max(8, Math.max(l1, l2) * 0.85))
        : 16;

    const { points: arcPoints, angleRad } = buildSlerpArc3D(P, dir1, dir2, arcRadius, 32);
    const angleDeg = (angleRad * 180) / Math.PI;
    const suppDeg = 180 - angleDeg;
    const angStr = formatDeg(angleDeg);

    const arcStart = arcPoints[0] ?? add3(P, scale3(dir1, arcRadius));
    const arcEnd = arcPoints[arcPoints.length - 1] ?? add3(P, scale3(dir2, arcRadius));

    return {
      mode: 'pair',
      summaryTitle: 'Angle Between Faces',
      primaryValue: angStr,
      primaryCopyValue: copyNum(angleDeg),
      metrics: [
        { label: 'Angle', value: angStr, copyValue: copyNum(angleDeg), accent: true },
        ...(Math.abs(angleDeg - 90) > 0.05
          ? [{ label: 'Supplement', value: formatDeg(suppDeg), copyValue: copyNum(suppDeg) }]
          : []),
      ],
      visuals: [
        {
          kind: 'angular',
          p1: arcStart,
          p2: arcEnd,
          arc: {
            center: P,
            points: arcPoints,
            startAnchor: a.centroid,
            endAnchor: b.centroid,
          },
          textAnchor: arcPoints[Math.floor(arcPoints.length / 2)] ?? P,
          primaryLabel: angStr,
        },
      ],
    };
  }

  return measureFallbackPair(a, b);
}

function measureFallbackPair(a: MeasureEntity, b: MeasureEntity): MeasureResult {
  const ptsA = sampleEntityPoints(a);
  const ptsB = sampleEntityPoints(b);
  let bestDist = Infinity;
  let bestA = ptsA[0];
  let bestB = ptsB[0];
  for (const pa of ptsA) {
    for (const pb of ptsB) {
      const d = dist3(pa, pb);
      if (d < bestDist) {
        bestDist = d;
        bestA = pa;
        bestB = pb;
      }
    }
  }
  const delta = sub3(bestB, bestA);
  const dStr = formatMm(bestDist);
  return {
    mode: 'pair',
    summaryTitle: 'Minimum Distance',
    primaryValue: dStr,
    primaryCopyValue: copyNum(bestDist),
    delta: { dx: Math.abs(delta[0]), dy: Math.abs(delta[1]), dz: Math.abs(delta[2]) },
    metrics: [
      { label: 'Min Distance', value: dStr, copyValue: copyNum(bestDist), accent: true },
      { label: 'ΔX', value: formatMm(Math.abs(delta[0])), copyValue: copyNum(Math.abs(delta[0])) },
      { label: 'ΔY', value: formatMm(Math.abs(delta[1])), copyValue: copyNum(Math.abs(delta[1])) },
      { label: 'ΔZ', value: formatMm(Math.abs(delta[2])), copyValue: copyNum(Math.abs(delta[2])) },
    ],
    visuals: [niceLinearVisual(bestA, bestB, dStr)],
  };
}
