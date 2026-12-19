/**
 * Wrap / project 2D sketch text onto any solid face (planar, cylindrical, spherical, or general curved).
 * Fits exact analytic frames (plane, cylinder of any radius, sphere of any radius) directly from
 * tessellated positions + normals, and falls back to geodesic arc-length walking on general curved meshes.
 */
import * as THREE from 'three';
import { classifyTextContours, type SketchText } from '../sketch/text';
import type { Uv } from '../sketch/snaps';
import {
  buildCornerFillMesh,
  buildProjectedFaceCharts,
  buildSmoothGeodesicGrid,
  buildUnfoldedFaceCharts,
  chartUvToWorld,
  clipPolyToTriangle2D,
  clipSegmentToTriangle2D,
  mergeIntervals1D,
  polyArea2D,
  raycastBodySurfaceMesh,
  ringsStayOnSeedChart,
  unfoldedUvToBodySurface,
  worldToBodyUv,
  type BodySurfaceMesh,
  type SmoothGeodesicSample,
  type UnfoldedFaceChart,
} from './bodySurfaceWrap';

export type { BodySurfaceMesh, UnfoldedFaceChart };
export type Vec3 = [number, number, number];

export type SolidWrapMode = 'curved' | 'view' | 'flat' | 'plane';

export interface ViewPlaneFrame {
  origin: Vec3;
  uDir: Vec3;
  vDir: Vec3;
  normal: Vec3;
}

export type CameraViewBasis = { uDir: Vec3; vDir: Vec3; normal: Vec3 };
let cameraViewReader: (() => CameraViewBasis | null) | null = null;

export function registerActiveCameraViewReader(reader: (() => CameraViewBasis | null) | null): void {
  cameraViewReader = reader;
}

export function readActiveCameraViewBasis(): CameraViewBasis | null {
  return cameraViewReader ? cameraViewReader() : null;
}

export type SurfaceTextFrame =
  | {
      kind: 'plane';
      origin: Vec3;
      uDir: Vec3;
      vDir: Vec3;
      normal: Vec3;
      /** Full body surface mesh enabling multi-face wrapping around box edges, chamfers, and corners. */
      bodyMesh?: BodySurfaceMesh;
    }
  | {
      kind: 'cylinder';
      center: Vec3;
      axis: Vec3;
      radius: number;
      origin: Vec3;
      uDir: Vec3;
      vDir: Vec3;
      /** +1 when normal points away from axis (convex); -1 for concave hole. */
      outward: number;
      bodyMesh?: BodySurfaceMesh;
    }
  | {
      kind: 'sphere';
      center: Vec3;
      radius: number;
      origin: Vec3;
      uDir: Vec3;
      vDir: Vec3;
      /** +1 convex outside, -1 concave inside. */
      outward: number;
      bodyMesh?: BodySurfaceMesh;
    }
  | {
      kind: 'mesh';
      origin: Vec3;
      uDir: Vec3;
      vDir: Vec3;
      normal: Vec3;
      positions: number[];
      normals: number[];
      indices: number[];
      bodyMesh?: BodySurfaceMesh;
    };

/** True when `frame` should unwrap across the full multi-face body mesh rather than a single analytic surface. */
export function usesBodySurfaceWrap(frame: SurfaceTextFrame, wrapMode: SolidWrapMode): boolean {
  return (
    wrapMode !== 'plane' &&
    wrapMode !== 'view' &&
    (frame.kind === 'plane' || frame.kind === 'cylinder' || frame.kind === 'mesh') &&
    Boolean(frame.bodyMesh && frame.bodyMesh.indices.length >= 3)
  );
}

/** Outward unit normal at UV (0, 0) for any surface frame. */
export function seedFrameNormal(frame: SurfaceTextFrame): Vec3 {
  if (frame.kind === 'plane' || frame.kind === 'mesh') return frame.normal;
  return uvToSurface(frame, 0, 0).normal;
}

export interface SurfaceFaceLike {
  faceName?: string;
  geomType?: string;
  positions: Float32Array | number[];
  normals: Float32Array | number[];
  indices: Uint32Array | number[];
  center?: Vec3;
  axis?: Vec3;
  radius?: number;
  /** Analytic cylinder from the kernel tessellation. Preferred over a mesh fit. */
  cylinder?: { origin: Vec3; axis: Vec3; radius: number };
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function norm(a: Vec3): Vec3 | null {
  const L = Math.hypot(a[0], a[1], a[2]);
  if (L < 1e-12) return null;
  return [a[0] / L, a[1] / L, a[2] / L];
}

function rotateAround(v: Vec3, a: Vec3, theta: number): Vec3 {
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const kxv = cross(a, v);
  const kd = dot(a, v);
  return [
    v[0] * cos + kxv[0] * sin + a[0] * kd * (1 - cos),
    v[1] * cos + kxv[1] * sin + a[1] * kd * (1 - cos),
    v[2] * cos + kxv[2] * sin + a[2] * kd * (1 - cos),
  ];
}

function tangentBasisFromNormal(n: Vec3): { uDir: Vec3; vDir: Vec3 } {
  // Prefer +Z up for vDir when the surface normal isn't vertical so text reads upright.
  const worldUp: Vec3 = Math.abs(n[2]) < 0.92 ? [0, 0, 1] : [0, 1, 0];
  let uDir = norm(cross(worldUp, n));
  if (!uDir) {
    const helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    uDir = norm(cross(helper, n)) ?? [1, 0, 0];
  }
  const vDir = norm(cross(n, uDir)) ?? [0, 1, 0];
  return { uDir, vDir };
}

function sampleVerticesAndNormals(face: SurfaceFaceLike, maxSamples = 240): { pts: Vec3[]; nrms: Vec3[] } {
  const pos = face.positions;
  const nrm = face.normals;
  const count = Math.floor(Math.min(pos.length, nrm.length) / 3);
  if (count === 0) return { pts: [], nrms: [] };
  const step = Math.max(1, Math.floor(count / maxSamples));
  const pts: Vec3[] = [];
  const nrms: Vec3[] = [];
  for (let i = 0; i < count; i += step) {
    const k = i * 3;
    const n = norm([nrm[k]!, nrm[k + 1]!, nrm[k + 2]!]);
    if (!n) continue;
    pts.push([pos[k]!, pos[k + 1]!, pos[k + 2]!]);
    nrms.push(n);
  }
  return { pts, nrms };
}

function nearestNormalOnMesh(face: SurfaceFaceLike, pt: Vec3): Vec3 | null {
  const pos = face.positions;
  const nrm = face.normals;
  if (pos.length < 3 || nrm.length < 3) return null;
  let bestDist2 = Infinity;
  let bestIdx = 0;
  for (let i = 0; i < pos.length; i += 3) {
    const dx = pos[i]! - pt[0];
    const dy = pos[i + 1]! - pt[1];
    const dz = pos[i + 2]! - pt[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestIdx = i;
    }
  }
  return norm([nrm[bestIdx]!, nrm[bestIdx + 1]!, nrm[bestIdx + 2]!]);
}

function isFacePlanar(face: SurfaceFaceLike): Vec3 | null {
  const nrm = face.normals;
  if (nrm.length < 3) return null;
  const first = norm([nrm[0]!, nrm[1]!, nrm[2]!]);
  if (!first) return null;
  const step = Math.max(1, Math.floor(nrm.length / 3 / 48)) * 3;
  for (let i = 0; i < nrm.length; i += step) {
    const n = norm([nrm[i]!, nrm[i + 1]!, nrm[i + 2]!]);
    if (!n || dot(first, n) < 0.999) return null;
  }
  return first;
}

/**
 * Jacobi eigensolver for a 3x3 symmetric matrix; returns { values, vectors } sorted ascending.
 */
function eigen3Symmetric(m: number[][]): { values: [number, number, number]; vectors: [Vec3, Vec3, Vec3] } {
  const a = [
    [m[0]![0]!, m[0]![1]!, m[0]![2]!],
    [m[1]![0]!, m[1]![1]!, m[1]![2]!],
    [m[2]![0]!, m[2]![1]!, m[2]![2]!],
  ];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let iter = 0; iter < 30; iter += 1) {
    let p = 0;
    let q = 1;
    let maxVal = Math.abs(a[0]![1]!);
    if (Math.abs(a[0]![2]!) > maxVal) {
      maxVal = Math.abs(a[0]![2]!);
      p = 0;
      q = 2;
    }
    if (Math.abs(a[1]![2]!) > maxVal) {
      maxVal = Math.abs(a[1]![2]!);
      p = 1;
      q = 2;
    }
    if (maxVal < 1e-12) break;
    const app = a[p]![p]!;
    const aqq = a[q]![q]!;
    const apq = a[p]![q]!;
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    a[p]![p] = app - t * apq;
    a[q]![q] = aqq + t * apq;
    a[p]![q] = 0;
    a[q]![p] = 0;
    for (let r = 0; r < 3; r += 1) {
      if (r === p || r === q) continue;
      const arp = a[r]![p]!;
      const arq = a[r]![q]!;
      a[r]![p] = c * arp - s * arq;
      a[p]![r] = a[r]![p]!;
      a[r]![q] = s * arp + c * arq;
      a[q]![r] = a[r]![q]!;
    }
    for (let r = 0; r < 3; r += 1) {
      const vrp = v[r]![p]!;
      const vrq = v[r]![q]!;
      v[r]![p] = c * vrp - s * vrq;
      v[r]![q] = s * vrp + c * vrq;
    }
  }
  const pairs = [0, 1, 2]
    .map((idx) => ({
      val: a[idx]![idx]!,
      vec: norm([v[0]![idx]!, v[1]![idx]!, v[2]![idx]!]) ?? ([1, 0, 0] as Vec3),
    }))
    .sort((x, y) => x.val - y.val);
  return {
    values: [pairs[0]!.val, pairs[1]!.val, pairs[2]!.val],
    vectors: [pairs[0]!.vec, pairs[1]!.vec, pairs[2]!.vec],
  };
}

/** Fit an exact circular cylinder (any radius, any orientation, full or partial arc) from face vertices & normals. */
function fitCylinderFromMesh(
  face: SurfaceFaceLike,
): { center: Vec3; axis: Vec3; radius: number } | null {
  const { pts, nrms } = sampleVerticesAndNormals(face, 240);
  if (pts.length < 4) return null;

  // Covariance of normals: smallest eigenvector is perpendicular to all normals -> cylinder axis
  const cov = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const n of nrms) {
    cov[0]![0]! += n[0] * n[0];
    cov[0]![1]! += n[0] * n[1];
    cov[0]![2]! += n[0] * n[2];
    cov[1]![1]! += n[1] * n[1];
    cov[1]![2]! += n[1] * n[2];
    cov[2]![2]! += n[2] * n[2];
  }
  cov[1]![0] = cov[0]![1]!;
  cov[2]![0] = cov[0]![2]!;
  cov[2]![1] = cov[1]![2]!;

  const eig = eigen3Symmetric(cov);
  const [l0, l1] = eig.values;
  if (l1 < 1e-4 * pts.length) return null;
  if (l0 > 0.02 * l1) return null; // Not cylindrical (normals aren't coplanar)

  const axis = eig.vectors[0];
  const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const e1 = norm(cross(axis, helper))!;
  const e2 = norm(cross(axis, e1))!;

  // Intersect normal lines in 2D plane perpendicular to `axis`: sum(I - m m^T) c = sum(I - m m^T) q
  let A00 = 0;
  let A01 = 0;
  let A11 = 0;
  let b0 = 0;
  let b1 = 0;
  const q2d: [number, number][] = [];
  const m2d: [number, number][] = [];

  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i]!;
    const n = nrms[i]!;
    const qx = dot(p, e1);
    const qy = dot(p, e2);
    const mx0 = dot(n, e1);
    const my0 = dot(n, e2);
    const mLen = Math.hypot(mx0, my0);
    if (mLen < 1e-6) continue;
    const mx = mx0 / mLen;
    const my = my0 / mLen;
    q2d.push([qx, qy]);
    m2d.push([mx, my]);

    const p00 = 1 - mx * mx;
    const p01 = -mx * my;
    const p11 = 1 - my * my;
    A00 += p00;
    A01 += p01;
    A11 += p11;
    b0 += p00 * qx + p01 * qy;
    b1 += p01 * qx + p11 * qy;
  }

  const det = A00 * A11 - A01 * A01;
  if (Math.abs(det) < 1e-8) return null;
  const cx = (A11 * b0 - A01 * b1) / det;
  const cy = (A00 * b1 - A01 * b0) / det;

  let rSum = 0;
  for (const [qx, qy] of q2d) {
    rSum += Math.hypot(qx - cx, qy - cy);
  }
  const radius = rSum / q2d.length;
  if (!(radius > 1e-4) || !Number.isFinite(radius)) return null;

  let maxErr = 0;
  let signSum = 0;
  for (let i = 0; i < q2d.length; i += 1) {
    const [qx, qy] = q2d[i]!;
    const [mx, my] = m2d[i]!;
    const dx = qx - cx;
    const dy = qy - cy;
    const dist = Math.hypot(dx, dy);
    maxErr = Math.max(maxErr, Math.abs(dist - radius));
    signSum += (dx * mx + dy * my) / (dist || 1);
  }
  if (maxErr > Math.max(0.08, radius * 0.015)) return null;
  if (Math.abs(signSum) < q2d.length * 0.8) return null;

  // Mean axial coordinate for a clean center point on the axis
  let alongSum = 0;
  for (const p of pts) alongSum += dot(p, axis);
  const alongMean = alongSum / pts.length;
  const center = add(add(scale(e1, cx), scale(e2, cy)), scale(axis, alongMean));
  return { center, axis, radius };
}

/** Fit an exact sphere from face vertices & normals. */
function fitSphereFromMesh(face: SurfaceFaceLike): { center: Vec3; radius: number } | null {
  const { pts, nrms } = sampleVerticesAndNormals(face, 240);
  if (pts.length < 6) return null;
  // 3x3 least squares sum(I - n n^T) c = sum(I - n n^T) p
  const A = new THREE.Matrix3();
  const ae = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i]!;
    const n = nrms[i]!;
    const p00 = 1 - n[0] * n[0];
    const p01 = -n[0] * n[1];
    const p02 = -n[0] * n[2];
    const p11 = 1 - n[1] * n[1];
    const p12 = -n[1] * n[2];
    const p22 = 1 - n[2] * n[2];
    ae[0]! += p00;
    ae[1]! += p01;
    ae[2]! += p02;
    ae[4]! += p11;
    ae[5]! += p12;
    ae[8]! += p22;
    b0 += p00 * p[0] + p01 * p[1] + p02 * p[2];
    b1 += p01 * p[0] + p11 * p[1] + p12 * p[2];
    b2 += p02 * p[0] + p12 * p[1] + p22 * p[2];
  }
  ae[3] = ae[1]!;
  ae[6] = ae[2]!;
  ae[7] = ae[5]!;
  A.set(ae[0]!, ae[1]!, ae[2]!, ae[3]!, ae[4]!, ae[5]!, ae[6]!, ae[7]!, ae[8]!);
  if (Math.abs(A.determinant()) < 1e-8) return null;
  const inv = A.clone().invert();
  const cVec = new THREE.Vector3(b0, b1, b2).applyMatrix3(inv);
  const center: Vec3 = [cVec.x, cVec.y, cVec.z];

  let rSum = 0;
  for (const p of pts) rSum += Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]);
  const radius = rSum / pts.length;
  if (!(radius > 1e-4) || !Number.isFinite(radius)) return null;

  let maxErr = 0;
  for (const p of pts) {
    const d = Math.hypot(p[0] - center[0], p[1] - center[1], p[2] - center[2]);
    maxErr = Math.max(maxErr, Math.abs(d - radius));
  }
  if (maxErr > Math.max(0.08, radius * 0.015)) return null;
  return { center, radius };
}

function nearestDistToMesh(face: SurfaceFaceLike, pt: Vec3): number {
  const pos = face.positions;
  if (pos.length < 3) return Infinity;
  let bestDist2 = Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const dx = pos[i]! - pt[0];
    const dy = pos[i + 1]! - pt[1];
    const dz = pos[i + 2]! - pt[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < bestDist2) bestDist2 = d2;
  }
  return Math.sqrt(bestDist2);
}

function tangentBasisAlignedToUp(
  n: Vec3,
  preferUp: Vec3 | null,
  preferRight?: Vec3 | null,
): { uDir: Vec3; vDir: Vec3 } {
  if (preferUp) {
    const uCand = norm(cross(preferUp, n));
    if (uCand) {
      const vCand = norm(cross(n, uCand));
      if (vCand) return { uDir: uCand, vDir: vCand };
    }
  }
  if (preferRight) {
    const vCand = norm(cross(n, preferRight));
    if (vCand) {
      const uCand = norm(cross(vCand, n));
      if (uCand) return { uDir: uCand, vDir: vCand };
    }
  }
  return tangentBasisFromNormal(n);
}

/**
 * Pick whichever of the 4 right-handed 90° orientations around the face normal aligns
 * closest to the active camera's right (`cam.uDir`) and up (`cam.vDir`) vectors so
 * placed text is always right-side up in the current viewport while staying aligned to
 * the face's natural axes.
 */
function orientBasisToCameraView(
  baseU: Vec3,
  baseV: Vec3,
  cam: CameraViewBasis | null,
): { uDir: Vec3; vDir: Vec3 } {
  if (!cam) return { uDir: baseU, vDir: baseV };
  const candidates: Array<{ uDir: Vec3; vDir: Vec3 }> = [
    { uDir: baseU, vDir: baseV },
    { uDir: baseV, vDir: scale(baseU, -1) },
    { uDir: scale(baseU, -1), vDir: scale(baseV, -1) },
    { uDir: scale(baseV, -1), vDir: baseU },
  ];
  let best = candidates[0]!;
  let bestScore = -Infinity;
  for (const c of candidates) {
    const score = dot(c.uDir, cam.uDir) + dot(c.vDir, cam.vDir);
    if (score > bestScore + 1e-6) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/** Re-orient an existing surface frame so its U/V axes are right-side up in the active camera view. */
export function reorientSurfaceFrameToView(frame: SurfaceTextFrame): SurfaceTextFrame {
  const cam = readActiveCameraViewBasis();
  if (!cam) return frame;
  if (frame.kind === 'plane' || frame.kind === 'cylinder') {
    const { uDir, vDir } = orientBasisToCameraView(frame.uDir, frame.vDir, cam);
    return { ...frame, uDir, vDir };
  }
  if (frame.kind === 'sphere') {
    const rDir = norm(sub(frame.origin, frame.center)) ?? [1, 0, 0];
    const nAtOrigin = scale(rDir, frame.outward);
    const { uDir, vDir } = tangentBasisAlignedToUp(nAtOrigin, cam.vDir, cam.uDir);
    return { ...frame, uDir, vDir };
  }
  const { uDir, vDir } = tangentBasisAlignedToUp(frame.normal, cam.vDir, cam.uDir);
  return { ...frame, uDir, vDir };
}

export function recenterSphereFrame(
  frame: Extract<SurfaceTextFrame, { kind: 'sphere' }>,
  newOriginWorld: Vec3,
  preferUp?: Vec3 | null,
): Extract<SurfaceTextFrame, { kind: 'sphere' }> {
  const rDir = norm(sub(newOriginWorld, frame.center)) ?? [1, 0, 0];
  const origin = add(frame.center, scale(rDir, frame.radius));
  const nAtOrigin = scale(rDir, frame.outward);
  const cam = readActiveCameraViewBasis();
  const { uDir, vDir } = tangentBasisAlignedToUp(nAtOrigin, preferUp ?? cam?.vDir ?? null, cam?.uDir ?? null);
  return {
    ...frame,
    origin,
    uDir,
    vDir,
  };
}

export function surfaceFrameFromFace(face: SurfaceFaceLike, seedWorld: Vec3): SurfaceTextFrame {
  const cam = readActiveCameraViewBasis();

  // 1. Planar face
  const planarNormal = isFacePlanar(face);
  if (planarNormal) {
    const base = tangentBasisFromNormal(planarNormal);
    const { uDir, vDir } = orientBasisToCameraView(base.uDir, base.vDir, cam);
    return {
      kind: 'plane',
      origin: [...seedWorld] as Vec3,
      uDir,
      vDir,
      normal: planarNormal,
    };
  }

  // 2. Cylindrical / fillet face (kernel cylinder, explicit frame, or a fit from the mesh)
  const kernelCyl =
    face.cylinder && face.cylinder.radius > 1e-5
      ? { center: face.cylinder.origin, axis: face.cylinder.axis, radius: face.cylinder.radius }
      : null;
  const explicitCyl =
    face.center && face.axis && face.radius && face.radius > 1e-5
      ? { center: face.center, axis: face.axis, radius: face.radius }
      : null;
  const fittedCyl = kernelCyl ?? explicitCyl ?? fitCylinderFromMesh(face);
  if (fittedCyl) {
    const axis = norm(fittedCyl.axis);
    if (axis) {
      const radius = fittedCyl.radius;
      const w = sub(seedWorld, fittedCyl.center);
      const along = scale(axis, dot(w, axis));
      let rDir = norm(sub(w, along));
      if (!rDir) {
        const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        rDir = norm(cross(axis, helper)) ?? [1, 0, 0];
      }
      const origin = add(fittedCyl.center, add(along, scale(rDir, radius)));
      const meshN = nearestNormalOnMesh(face, origin);
      const outward = meshN && dot(meshN, rDir) < 0 ? -1 : 1;
      // Keep text upright when cylinder axis has a vertical component; orient to camera view when available
      const axisFlip = axis[2] < -0.5 ? -1 : 1;
      const baseV: Vec3 = scale(axis, axisFlip);
      const nAtOrigin = scale(rDir, outward);
      const baseU = norm(cross(baseV, nAtOrigin)) ?? [1, 0, 0];
      const { uDir, vDir } = orientBasisToCameraView(baseU, baseV, cam);
      return {
        kind: 'cylinder',
        center: [...fittedCyl.center] as Vec3,
        axis: [...axis] as Vec3,
        radius,
        origin,
        uDir,
        vDir,
        outward,
      };
    }
  }

  // 3. Spherical face
  const fittedSphere = fitSphereFromMesh(face);
  if (fittedSphere) {
    const seedRDir = norm(sub(seedWorld, fittedSphere.center)) ?? [1, 0, 0];
    const seedOrigin = add(fittedSphere.center, scale(seedRDir, fittedSphere.radius));
    const meshN = nearestNormalOnMesh(face, seedOrigin);
    const outward = meshN && dot(meshN, seedRDir) < 0 ? -1 : 1;
    let origin = seedOrigin;
    let nAtOrigin = scale(seedRDir, outward);
    let uDir: Vec3;
    let vDir: Vec3;
    if (cam) {
      // Center the sphere frame on the camera-facing front point when it lies on this face
      // so dragging a horizontal box across the sphere stays level instead of drooping along
      // a tilted great circle anchored at an off-center click point.
      const frontRDir = scale(cam.normal, outward);
      const frontPt = add(fittedSphere.center, scale(frontRDir, fittedSphere.radius));
      if (nearestDistToMesh(face, frontPt) <= Math.max(2, fittedSphere.radius * 0.35)) {
        origin = frontPt;
        nAtOrigin = cam.normal;
        uDir = [...cam.uDir] as Vec3;
        vDir = [...cam.vDir] as Vec3;
      } else {
        ({ uDir, vDir } = tangentBasisAlignedToUp(nAtOrigin, cam.vDir, cam.uDir));
      }
    } else {
      ({ uDir, vDir } = tangentBasisFromNormal(nAtOrigin));
    }
    return {
      kind: 'sphere',
      center: fittedSphere.center,
      radius: fittedSphere.radius,
      origin,
      uDir,
      vDir,
      outward,
    };
  }

  // 4. General curved surface (cone, torus, loft, freeform NURBS)
  const normal = nearestNormalOnMesh(face, seedWorld) ?? [0, 0, 1];
  const { uDir, vDir } = cam
    ? tangentBasisAlignedToUp(normal, cam.vDir, cam.uDir)
    : tangentBasisFromNormal(normal);
  return {
    kind: 'mesh',
    origin: [...seedWorld] as Vec3,
    uDir,
    vDir,
    normal,
    positions: Array.from(face.positions),
    normals: Array.from(face.normals),
    indices: Array.from(face.indices),
  };
}

function closestPointOnTriangle(
  p: Vec3,
  a: Vec3,
  b: Vec3,
  c: Vec3,
): { point: Vec3; weights: Vec3; dist2: number } {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) {
    const d = sub(p, a);
    return { point: a, weights: [1, 0, 0], dist2: dot(d, d) };
  }
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) {
    const d = sub(p, b);
    return { point: b, weights: [0, 1, 0], dist2: dot(d, d) };
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const pt = add(a, scale(ab, v));
    const d = sub(p, pt);
    return { point: pt, weights: [1 - v, v, 0], dist2: dot(d, d) };
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) {
    const d = sub(p, c);
    return { point: c, weights: [0, 0, 1], dist2: dot(d, d) };
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const pt = add(a, scale(ac, w));
    const d = sub(p, pt);
    return { point: pt, weights: [1 - w, 0, w], dist2: dot(d, d) };
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const pt = add(b, scale(sub(c, b), w));
    const d = sub(p, pt);
    return { point: pt, weights: [0, 1 - w, w], dist2: dot(d, d) };
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const u = 1 - v - w;
  const pt = add(a, add(scale(ab, v), scale(ac, w)));
  const d = sub(p, pt);
  return { point: pt, weights: [u, v, w], dist2: dot(d, d) };
}

function projectOntoMesh(
  positions: number[],
  normals: number[],
  indices: number[],
  probe: Vec3,
  fallbackNormal: Vec3,
): { point: Vec3; normal: Vec3 } {
  let bestDist2 = Infinity;
  let bestPoint = probe;
  let bestNormal = fallbackNormal;

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i]! * 3;
    const i1 = indices[i + 1]! * 3;
    const i2 = indices[i + 2]! * 3;
    const a: Vec3 = [positions[i0]!, positions[i0 + 1]!, positions[i0 + 2]!];
    const b: Vec3 = [positions[i1]!, positions[i1 + 1]!, positions[i1 + 2]!];
    const c: Vec3 = [positions[i2]!, positions[i2 + 1]!, positions[i2 + 2]!];
    const res = closestPointOnTriangle(probe, a, b, c);
    if (res.dist2 < bestDist2) {
      bestDist2 = res.dist2;
      bestPoint = res.point;
      const na: Vec3 = [normals[i0]!, normals[i0 + 1]!, normals[i0 + 2]!];
      const nb: Vec3 = [normals[i1]!, normals[i1 + 1]!, normals[i1 + 2]!];
      const nc: Vec3 = [normals[i2]!, normals[i2 + 1]!, normals[i2 + 2]!];
      const interp = add(
        scale(na, res.weights[0]),
        add(scale(nb, res.weights[1]), scale(nc, res.weights[2])),
      );
      bestNormal = norm(interp) ?? fallbackNormal;
    }
  }
  return { point: bestPoint, normal: bestNormal };
}

/** Parallel-transport tangent direction `dir` onto the tangent plane of `newNormal`. */
function transportTangent(dir: Vec3, newNormal: Vec3): Vec3 {
  const proj = sub(dir, scale(newNormal, dot(dir, newNormal)));
  return norm(proj) ?? dir;
}

export function uvToSurface(frame: SurfaceTextFrame, u: number, v: number): { point: Vec3; normal: Vec3 } {
  if (frame.kind === 'plane') {
    return {
      point: add(frame.origin, add(scale(frame.uDir, u), scale(frame.vDir, v))),
      normal: frame.normal,
    };
  }
  if (frame.kind === 'cylinder') {
    const w0 = sub(frame.origin, frame.center);
    const along0 = dot(w0, frame.axis);
    const radial0 = sub(w0, scale(frame.axis, along0));
    const r0 = norm(radial0) ?? [1, 0, 0];
    const tangentPlus = cross(frame.axis, r0);
    const dUAx = dot(frame.uDir, frame.axis);
    const dUTan = dot(frame.uDir, tangentPlus);
    const dVAx = dot(frame.vDir, frame.axis);
    const dVTan = dot(frame.vDir, tangentPlus);
    const arcDist = u * dUTan + v * dVTan;
    const theta = arcDist / frame.radius;
    const rRot = rotateAround(r0, frame.axis, theta);
    const along = along0 + u * dUAx + v * dVAx;
    const point = add(frame.center, add(scale(frame.axis, along), scale(rRot, frame.radius)));
    const normal = scale(rRot, frame.outward);
    return { point, normal };
  }
  if (frame.kind === 'sphere') {
    const r0 = norm(sub(frame.origin, frame.center)) ?? [1, 0, 0];
    const len = Math.hypot(u, v);
    if (len < 1e-12) {
      return { point: frame.origin, normal: scale(r0, frame.outward) };
    }
    const tangent = norm(add(scale(frame.uDir, u / len), scale(frame.vDir, v / len)))!;
    const theta = len / frame.radius;
    const rotAxis = norm(cross(r0, tangent)) ?? frame.vDir;
    const rRot = rotateAround(r0, rotAxis, theta);
    return {
      point: add(frame.center, scale(rRot, frame.radius)),
      normal: scale(rRot, frame.outward),
    };
  }

  // General curved mesh face: arc-length geodesic walk along u then v with parallel transport
  let curPt = frame.origin;
  let curU = frame.uDir;
  let curV = frame.vDir;
  let curN = frame.normal;

  const march = (dist: number, getDir: () => Vec3) => {
    const abs = Math.abs(dist);
    if (abs < 1e-7) return;
    const steps = Math.max(1, Math.min(24, Math.ceil(abs / 1.5)));
    const step = dist / steps;
    for (let i = 0; i < steps; i += 1) {
      const dir = getDir();
      const probe = add(curPt, scale(dir, step));
      const hit = projectOntoMesh(frame.positions, frame.normals, frame.indices, probe, curN);
      curPt = hit.point;
      curN = hit.normal;
      curU = transportTangent(curU, curN);
      curV = transportTangent(curV, curN);
    }
  };

  march(u, () => curU);
  march(v, () => curV);
  return { point: curPt, normal: curN };
}

export function worldToSurfaceUv(frame: SurfaceTextFrame, pt: Vec3, refUv?: Uv): Uv {
  if (frame.kind === 'cylinder') {
    const w0 = sub(frame.origin, frame.center);
    const along0 = dot(w0, frame.axis);
    const r0 = norm(sub(w0, scale(frame.axis, along0))) ?? [1, 0, 0];

    const w = sub(pt, frame.center);
    const along = dot(w, frame.axis);
    const r = norm(sub(w, scale(frame.axis, along))) ?? r0;

    const tangentPlus = cross(frame.axis, r0);
    const dUAx = dot(frame.uDir, frame.axis);
    const dUTan = dot(frame.uDir, tangentPlus);
    const dVAx = dot(frame.vDir, frame.axis);
    const dVTan = dot(frame.vDir, tangentPlus);
    const cosT = Math.max(-1, Math.min(1, dot(r0, r)));
    const sinT = dot(cross(r0, r), frame.axis);
    const theta = Math.atan2(sinT, cosT);
    let tanDelta = theta * frame.radius;
    if (refUv) {
      const refTan = refUv[0] * dUTan + refUv[1] * dVTan;
      const circ = 2 * Math.PI * frame.radius;
      while (tanDelta - refTan > circ * 0.5) tanDelta -= circ;
      while (refTan - tanDelta > circ * 0.5) tanDelta += circ;
    }
    const axDelta = along - along0;
    const u = axDelta * dUAx + tanDelta * dUTan;
    const v = axDelta * dVAx + tanDelta * dVTan;
    return [u, v];
  }
  if (frame.kind === 'sphere') {
    const r0 = norm(sub(frame.origin, frame.center)) ?? [1, 0, 0];
    const r = norm(sub(pt, frame.center)) ?? r0;
    const cosT = Math.max(-1, Math.min(1, dot(r0, r)));
    const angle = Math.acos(cosT);
    if (angle < 1e-8) return [0, 0];
    const perp = sub(r, scale(r0, cosT));
    const dir = norm(perp);
    if (!dir) return [0, 0];
    const arc = angle * frame.radius;
    const du = dot(dir, frame.uDir);
    const dv = dot(dir, frame.vDir);
    const dLen = Math.hypot(du, dv) || 1;
    return [(arc * du) / dLen, (arc * dv) / dLen];
  }
  const rel = sub(pt, frame.origin);
  return [dot(rel, frame.uDir), dot(rel, frame.vDir)];
}

/**
 * Intersect a ray `(rayOrigin + t * rayDir)` with an analytic or mesh surface frame.
 * Picks the intersection closest to `preferPoint` (default `frame.origin`).
 */
export function raycastSurfaceFrame(
  frame: SurfaceTextFrame,
  rayOrigin: Vec3,
  rayDir: Vec3,
  preferPoint: Vec3 = frame.origin,
): { point: Vec3; normal: Vec3 } | null {
  const dir = norm(rayDir);
  if (!dir) return null;
  const towardViewer = scale(dir, -1);

  if (frame.kind === 'plane') {
    const denom = dot(dir, frame.normal);
    if (Math.abs(denom) < 1e-8) return null;
    const t = dot(sub(frame.origin, rayOrigin), frame.normal) / denom;
    return { point: add(rayOrigin, scale(dir, t)), normal: frame.normal };
  }

  if (frame.kind === 'sphere') {
    const oc = sub(rayOrigin, frame.center);
    const b = dot(oc, dir);
    const c = dot(oc, oc) - frame.radius * frame.radius;
    const disc = b * b - c;
    if (disc < 0) return null;
    const sqrtD = Math.sqrt(disc);
    const ts = [-b - sqrtD, -b + sqrtD];
    let bestPt: Vec3 | null = null;
    let bestNorm: Vec3 = [0, 0, 1];
    let bestFront = false;
    let bestD2 = Infinity;
    for (const t of ts) {
      const pt = add(rayOrigin, scale(dir, t));
      const r = norm(sub(pt, frame.center)) ?? [0, 0, 1];
      const n = scale(r, frame.outward);
      const isFront = dot(n, towardViewer) >= 0;
      const d = sub(pt, preferPoint);
      const d2 = dot(d, d);
      if (!bestPt || (isFront && !bestFront) || (isFront === bestFront && d2 < bestD2)) {
        bestPt = pt;
        bestNorm = n;
        bestFront = isFront;
        bestD2 = d2;
      }
    }
    return bestPt ? { point: bestPt, normal: bestNorm } : null;
  }

  if (frame.kind === 'cylinder') {
    const oc = sub(rayOrigin, frame.center);
    const dAxis = dot(dir, frame.axis);
    const ocAxis = dot(oc, frame.axis);
    const dPerp = sub(dir, scale(frame.axis, dAxis));
    const ocPerp = sub(oc, scale(frame.axis, ocAxis));
    const A = dot(dPerp, dPerp);
    if (A < 1e-10) return null;
    const B = dot(ocPerp, dPerp);
    const C = dot(ocPerp, ocPerp) - frame.radius * frame.radius;
    const disc = B * B - A * C;
    if (disc < 0) return null;
    const sqrtD = Math.sqrt(disc);
    const ts = [(-B - sqrtD) / A, (-B + sqrtD) / A];
    let bestPt: Vec3 | null = null;
    let bestNorm: Vec3 = [1, 0, 0];
    let bestFront = false;
    let bestD2 = Infinity;
    for (const t of ts) {
      const pt = add(rayOrigin, scale(dir, t));
      const w = sub(pt, frame.center);
      const rad = norm(sub(w, scale(frame.axis, dot(w, frame.axis)))) ?? [1, 0, 0];
      const n = scale(rad, frame.outward);
      const isFront = dot(n, towardViewer) >= 0;
      const d = sub(pt, preferPoint);
      const d2 = dot(d, d);
      if (!bestPt || (isFront && !bestFront) || (isFront === bestFront && d2 < bestD2)) {
        bestPt = pt;
        bestNorm = n;
        bestFront = isFront;
        bestD2 = d2;
      }
    }
    return bestPt ? { point: bestPt, normal: bestNorm } : null;
  }

  // Mesh frame: Möller-Trumbore ray-triangle intersection (prefer front-facing, nearest to preferPoint)
  const { positions, normals, indices } = frame;
  let bestPt: Vec3 | null = null;
  let bestNorm: Vec3 = frame.normal;
  let bestFront = false;
  let bestD2 = Infinity;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i]! * 3;
    const i1 = indices[i + 1]! * 3;
    const i2 = indices[i + 2]! * 3;
    const v0: Vec3 = [positions[i0]!, positions[i0 + 1]!, positions[i0 + 2]!];
    const v1: Vec3 = [positions[i1]!, positions[i1 + 1]!, positions[i1 + 2]!];
    const v2: Vec3 = [positions[i2]!, positions[i2 + 1]!, positions[i2 + 2]!];
    const e1 = sub(v1, v0);
    const e2 = sub(v2, v0);
    const pvec = cross(dir, e2);
    const det = dot(e1, pvec);
    if (Math.abs(det) < 1e-10) continue;
    const invDet = 1 / det;
    const tvec = sub(rayOrigin, v0);
    const bu = dot(tvec, pvec) * invDet;
    if (bu < -1e-4 || bu > 1 + 1e-4) continue;
    const qvec = cross(tvec, e1);
    const bv = dot(dir, qvec) * invDet;
    if (bv < -1e-4 || bu + bv > 1 + 1e-4) continue;
    const t = dot(e2, qvec) * invDet;
    const pt = add(rayOrigin, scale(dir, t));
    const bw = 1 - bu - bv;
    const n0: Vec3 = [normals[i0]!, normals[i0 + 1]!, normals[i0 + 2]!];
    const n1: Vec3 = [normals[i1]!, normals[i1 + 1]!, normals[i1 + 2]!];
    const n2: Vec3 = [normals[i2]!, normals[i2 + 1]!, normals[i2 + 2]!];
    const nHit = norm(add(scale(n0, bw), add(scale(n1, bu), scale(n2, bv)))) ?? frame.normal;
    const isFront = dot(nHit, towardViewer) >= 0;
    const d = sub(pt, preferPoint);
    const d2 = dot(d, d);
    if (!bestPt || (isFront && !bestFront) || (isFront === bestFront && d2 < bestD2)) {
      bestPt = pt;
      bestNorm = nHit;
      bestFront = isFront;
      bestD2 = d2;
    }
  }
  return bestPt ? { point: bestPt, normal: bestNorm } : null;
}

function offsetFrameRadius(frame: SurfaceTextFrame, delta: number): SurfaceTextFrame {
  if (frame.kind === 'plane') {
    return { ...frame, origin: add(frame.origin, scale(frame.normal, delta)) };
  }
  if (frame.kind === 'cylinder') {
    return {
      ...frame,
      radius: Math.max(0.05, frame.radius + delta * frame.outward),
    };
  }
  if (frame.kind === 'sphere') {
    return {
      ...frame,
      radius: Math.max(0.05, frame.radius + delta * frame.outward),
    };
  }
  return frame;
}

export function uvToMappedSurface(
  frame: SurfaceTextFrame,
  u: number,
  v: number,
  wrapMode: SolidWrapMode = 'flat',
  viewFrame?: ViewPlaneFrame | null,
  anchorUv?: Uv | null,
): { point: Vec3; normal: Vec3; depthDir: Vec3 } {
  if (wrapMode === 'plane') {
    const baseN = frame.kind === 'plane' || frame.kind === 'mesh' ? frame.normal : uvToSurface(frame, 0, 0).normal;
    return {
      point: add(frame.origin, add(scale(frame.uDir, u), scale(frame.vDir, v))),
      normal: baseN,
      depthDir: baseN,
    };
  }
  if (wrapMode === 'view' && viewFrame) {
    const rayPt = add(viewFrame.origin, add(scale(viewFrame.uDir, u), scale(viewFrame.vDir, v)));
    const projDir = scale(viewFrame.normal, -1);
    const hit = frame.bodyMesh
      ? raycastBodySurfaceMesh(frame.bodyMesh, rayPt, projDir, viewFrame.origin, viewFrame.normal)
      : raycastSurfaceFrame(frame, rayPt, projDir, viewFrame.origin);
    if (hit) {
      return { point: hit.point, normal: hit.normal, depthDir: viewFrame.normal };
    }
    return { point: rayPt, normal: viewFrame.normal, depthDir: viewFrame.normal };
  }
  if (usesBodySurfaceWrap(frame, wrapMode) && frame.bodyMesh) {
    const mapped = unfoldedUvToBodySurface(
      frame.bodyMesh,
      frame.origin,
      frame.uDir,
      frame.vDir,
      seedFrameNormal(frame),
      u,
      v,
      anchorUv,
    );
    return { point: mapped.point, normal: mapped.normal, depthDir: mapped.normal };
  }
  // Curved analytic / mesh surfaces follow their surface frame.
  const surf = uvToSurface(frame, u, v);
  return { ...surf, depthDir: surf.normal };
}

export function worldToMappedUv(
  frame: SurfaceTextFrame,
  pt: Vec3,
  wrapMode: SolidWrapMode = 'flat',
  viewFrame?: ViewPlaneFrame | null,
  refUv?: Uv,
  hitNormal?: Vec3 | null,
): Uv {
  if (wrapMode === 'plane') {
    const rel = sub(pt, frame.origin);
    return [dot(rel, frame.uDir), dot(rel, frame.vDir)];
  }
  if (wrapMode === 'view' && viewFrame) {
    const rel = sub(pt, viewFrame.origin);
    return [dot(rel, viewFrame.uDir), dot(rel, viewFrame.vDir)];
  }
  if (usesBodySurfaceWrap(frame, wrapMode) && frame.bodyMesh) {
    return worldToBodyUv(frame.bodyMesh, frame.origin, frame.uDir, frame.vDir, seedFrameNormal(frame), pt, hitNormal, refUv);
  }
  return worldToSurfaceUv(frame, pt, refUv);
}

/**
 * Check whether a text bounding box centered at `[0, 0]` fits completely inside a single front view
 * on `frame`. Returns a scale <= 1 to shrink the text cleanly onto the visible front face if it would
 * otherwise miss the curved silhouette.
 */
export function projectedFitScale(
  frame: SurfaceTextFrame,
  viewFrame: ViewPlaneFrame,
  bbox: { min: Uv; max: Uv },
): number {
  if (frame.kind === 'plane') return 1;
  const cx = (bbox.min[0] + bbox.max[0]) * 0.5;
  const cy = (bbox.min[1] + bbox.max[1]) * 0.5;
  const hw = Math.max((bbox.max[0] - bbox.min[0]) * 0.5, 1e-4);
  const hh = Math.max((bbox.max[1] - bbox.min[1]) * 0.5, 1e-4);
  const projDir = scale(viewFrame.normal, -1);

  const dirs: Uv[] = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ];

  let minScale = 1;
  for (const [dx, dy] of dirs) {
    const check = (s: number): boolean => {
      const u = cx + dx * hw * s;
      const v = cy + dy * hh * s;
      const rayPt = add(viewFrame.origin, add(scale(viewFrame.uDir, u), scale(viewFrame.vDir, v)));
      const hit = raycastSurfaceFrame(frame, rayPt, projDir, viewFrame.origin);
      return Boolean(hit && dot(hit.normal, viewFrame.normal) >= 0.2);
    };
    if (check(1)) continue;
    let lo = 0.08;
    let hi = 1;
    for (let it = 0; it < 12; it += 1) {
      const mid = (lo + hi) * 0.5;
      if (check(mid)) lo = mid;
      else hi = mid;
    }
    minScale = Math.min(minScale, lo * 0.94);
  }
  return Math.max(0.1, minScale);
}

function subdivideClosedRing(ring: Uv[], maxSegLen: number): Uv[] {
  if (ring.length < 3) return ring;
  const out: Uv[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    out.push(a);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > maxSegLen) {
      const steps = Math.min(24, Math.ceil(len / maxSegLen));
      for (let s = 1; s < steps; s += 1) {
        const t = s / steps;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
  }
  return out;
}

/** Emit ONLY top (+hi) and bottom (+lo) cap triangles of a clipped convex 2D polygon (no internal walls!). */
function pushConvexPolyCaps(
  positions: number[],
  indices: number[],
  chart: UnfoldedFaceChart,
  poly2D: Uv[],
  lo: number,
  hi: number,
): void {
  if (poly2D.length < 3) return;
  const ccw = polyArea2D(poly2D) >= 0 ? poly2D : poly2D.slice().reverse();
  const n = ccw.length;
  const base = positions.length / 3;
  const nrm = chart.normal;
  const worldPts = ccw.map((uv) => chartUvToWorld(chart, uv));
  for (const p of worldPts) {
    positions.push(p[0] + nrm[0] * lo, p[1] + nrm[1] * lo, p[2] + nrm[2] * lo);
  }
  for (const p of worldPts) {
    positions.push(p[0] + nrm[0] * hi, p[1] + nrm[1] * hi, p[2] + nrm[2] * hi);
  }
  for (let i = 1; i + 1 < n; i += 1) {
    indices.push(base + n, base + n + i, base + n + i + 1);
    indices.push(base, base + i + 1, base + i);
  }
}

/** Emit ONE clean vertical side wall quad from `lo` to `hi` along a directed boundary segment `a -> b`. */
function pushChartWallQuad(
  positions: number[],
  indices: number[],
  chart: UnfoldedFaceChart,
  a: Uv,
  b: Uv,
  lo: number,
  hi: number,
): void {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-5) return;
  const pA = chartUvToWorld(chart, a);
  const pB = chartUvToWorld(chart, b);
  const nrm = chart.normal;
  const base = positions.length / 3;
  positions.push(
    pA[0] + nrm[0] * lo,
    pA[1] + nrm[1] * lo,
    pA[2] + nrm[2] * lo,
    pB[0] + nrm[0] * lo,
    pB[1] + nrm[1] * lo,
    pB[2] + nrm[2] * lo,
    pB[0] + nrm[0] * hi,
    pB[1] + nrm[1] * hi,
    pB[2] + nrm[2] * hi,
    pA[0] + nrm[0] * hi,
    pA[1] + nrm[1] * hi,
    pA[2] + nrm[2] * hi,
  );
  indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/** Subtract a list of covered intervals from `[0, 1]` and return the remaining uncovered intervals. */
function subtractIntervals(covered: Array<[number, number]>, base: Array<[number, number]>): Array<[number, number]> {
  const mergedCov = mergeIntervals1D(covered);
  if (mergedCov.length === 0) return base;
  const out: Array<[number, number]> = [];
  for (const [s0, s1] of base) {
    let cur = s0;
    for (const [c0, c1] of mergedCov) {
      if (c1 <= cur + 1e-4) continue;
      if (c0 >= s1 - 1e-4) break;
      if (c0 > cur + 1e-4) out.push([cur, Math.min(c0, s1)]);
      cur = Math.max(cur, c1);
      if (cur >= s1 - 1e-4) break;
    }
    if (cur < s1 - 1e-4) out.push([cur, s1]);
  }
  return out;
}

/** Check whether a 2D segment `(a, b)` is collinear with and overlaps a crease segment `(c, d)`, returning `[t0, t1]` along `a->b`. */
function collinearSegmentOverlap(a: Uv, b: Uv, c: Uv, d: Uv, tol = 0.05): [number, number] | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-5) return null;
  const ux = dx / len;
  const uy = dy / len;
  const distC = Math.abs((c[0] - a[0]) * uy - (c[1] - a[1]) * ux);
  const distD = Math.abs((d[0] - a[0]) * uy - (d[1] - a[1]) * ux);
  if (distC > tol || distD > tol) return null;
  const tc = ((c[0] - a[0]) * ux + (c[1] - a[1]) * uy) / len;
  const td = ((d[0] - a[0]) * ux + (d[1] - a[1]) * uy) / len;
  const t0 = Math.max(0, Math.min(tc, td));
  const t1 = Math.min(1, Math.max(tc, td));
  return t1 - t0 > 1e-4 ? [t0, t1] : null;
}

/**
 * Emit an outward-oriented preview prism bridging a convex crease segment `wA -> wB`
 * between two adjacent planar faces (`nA`, `nB`) for an outward emboss of `depth`:
 * - `curved === false`: crisp 45° chamfer connecting `depth*nA` straight to `depth*nB`
 *   (starts chamfering right at the plane with zero protruding miter corner).
 * - `curved === true`: smooth radius-`depth` cylindrical fillet arc cross-section.
 *
 * Omits the two internal side walls buried inside the adjacent face extrusions so
 * `EdgesGeometry` never renders stray seam lines down letter strokes.
 */
function pushConvexCornerBridge(
  positions: number[],
  indices: number[],
  wA: Vec3,
  wB: Vec3,
  nA: Vec3,
  nB: Vec3,
  depth: number,
  curved: boolean,
  capStart = true,
  capEnd = true,
): void {
  const eVec = sub(wB, wA);
  const eLen = Math.hypot(eVec[0], eVec[1], eVec[2]);
  if (eLen < 1e-4 || !(depth > 1e-4)) return;
  const eDir = scale(eVec, 1 / eLen);
  const xAxis = norm(sub(nA, scale(eDir, dot(nA, eDir))));
  if (!xAxis) return;
  const yAxis = norm(cross(eDir, xAxis));
  if (!yAxis) return;

  const bx = dot(nB, xAxis) * depth;
  const by = dot(nB, yAxis) * depth;
  if (Math.abs(by) < 1e-4) return;

  let section: [number, number][];
  if (!curved) {
    section = [
      [0, 0],
      [depth, 0],
      [bx, by],
    ];
  } else {
    const endAng = Math.atan2(by, bx);
    const arcSteps = 12;
    section = [[0, 0]];
    for (let k = 0; k <= arcSteps; k += 1) {
      const a = (endAng * k) / arcSteps;
      section.push([Math.cos(a) * depth, Math.sin(a) * depth]);
    }
  }
  let originIdx = 0;
  if (polyArea2D(section) < 0) {
    section.reverse();
    originIdx = section.length - 1;
  }

  const n = section.length;
  const base = positions.length / 3;
  for (const [sx, sy] of section) {
    positions.push(
      wA[0] + xAxis[0] * sx + yAxis[0] * sy,
      wA[1] + xAxis[1] * sx + yAxis[1] * sy,
      wA[2] + xAxis[2] * sx + yAxis[2] * sy,
    );
  }
  for (const [sx, sy] of section) {
    positions.push(
      wB[0] + xAxis[0] * sx + yAxis[0] * sy,
      wB[1] + xAxis[1] * sx + yAxis[1] * sy,
      wB[2] + xAxis[2] * sx + yAxis[2] * sy,
    );
  }
  // End caps (-eDir at wA, +eDir at wB) only at outer glyph boundaries (not internal split seams)
  for (let i = 1; i + 1 < n; i += 1) {
    if (capStart) indices.push(base, base + i + 1, base + i);
    if (capEnd) indices.push(base + n, base + n + i, base + n + i + 1);
  }
  // Outer bevel / fillet walls ONLY (skip the 2 buried internal walls incident to origin [0, 0])
  for (let i = 0; i < n; i += 1) {
    const next = (i + 1) % n;
    if (i === originIdx || next === originIdx) continue;
    indices.push(base + i, base + next, base + n + next, base + i, base + n + next, base + n + i);
  }
}

export interface ConformalGlyphMesh {
  /** Shared indexed vertices: `[0..vertCount-1]` bottom cap (`lo`), `[vertCount..2*vertCount-1]` top cap (`hi`). */
  positions: number[];
  /** Smooth outward Phong normal at each vertex (`-N` on bottom, `+N` on top). */
  smoothNormals: number[];
  /** Outward-wound top and bottom cap triangle indices. */
  capIndices: number[];
  /** Outward-wound side wall triangle indices along outer + hole boundaries. */
  wallIndices: number[];
}

/** Clean a 2D polygon ring before triangulation: remove duplicate consecutive vertices and strictly collinear midpoints. */
function cleanRingForTriangulation(ring: readonly Uv[], minDist = 1e-4): Uv[] {
  const deduped: Uv[] = [];
  for (const p of ring) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > minDist) {
      deduped.push([p[0], p[1]]);
    }
  }
  while (
    deduped.length >= 2 &&
    Math.hypot(
      deduped[0]![0] - deduped[deduped.length - 1]![0],
      deduped[0]![1] - deduped[deduped.length - 1]![1],
    ) <= minDist
  ) {
    deduped.pop();
  }
  if (deduped.length < 3) return deduped;

  // Drop strictly collinear intermediate vertices so earcut never receives zero-height collinear chains.
  const out: Uv[] = [];
  const n = deduped.length;
  for (let i = 0; i < n; i += 1) {
    const a = deduped[(i - 1 + n) % n]!;
    const b = deduped[i]!;
    const c = deduped[(i + 1) % n]!;
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const bcx = c[0] - b[0];
    const bcy = c[1] - b[1];
    const lab = Math.hypot(abx, aby);
    const lbc = Math.hypot(bcx, bcy);
    if (lab < 1e-9 || lbc < 1e-9) continue;
    const cross2 = Math.abs(abx * bcy - aby * bcx);
    if (cross2 <= 1e-5 * lab * lbc && abx * bcx + aby * bcy > 0) continue;
    out.push(b);
  }
  return out.length >= 3 ? out : deduped;
}

/** 2D signed area * 2 of triangle (a, b, c). */
function triArea2D(a: Uv, b: Uv, c: Uv): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/** Minimum triangle quality (2 * area / sum(edgeLen^2), proportional to sin(minAngle)). */
function triQuality2D(a: Uv, b: Uv, c: Uv): number {
  const area2 = triArea2D(a, b, c);
  if (area2 <= 0) return -Infinity;
  const l0 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  const l1 = (c[0] - b[0]) ** 2 + (c[1] - b[1]) ** 2;
  const l2 = (a[0] - c[0]) ** 2 + (a[1] - c[1]) ** 2;
  const sum = l0 + l1 + l2;
  return sum > 1e-18 ? area2 / sum : 0;
}

/**
 * Constrained Delaunay Lawson edge-flipping on a 2D CCW triangulation.
 * Flips interior diagonals whenever the quad is strictly convex and flipping strictly
 * improves the minimum triangle quality (eliminating razor-thin earcut needle slivers
 * that otherwise fold sideways when mapped onto a curved cylinder or sphere).
 * Never flips boundary edges, and preserves exact 2D topology.
 */
function improveTriangulationDelaunay2D(
  pts: readonly Uv[],
  tris: [number, number, number][],
  maxPasses = 12,
): void {
  if (tris.length < 2) return;
  const edgeKey = (u: number, v: number) => `${u}->${v}`;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    // Map directed half-edge u->v to { triIdx, oppVert }
    const halfEdge = new Map<string, { ti: number; opp: number }>();
    for (let ti = 0; ti < tris.length; ti += 1) {
      const [a, b, c] = tris[ti]!;
      halfEdge.set(edgeKey(a, b), { ti, opp: c });
      halfEdge.set(edgeKey(b, c), { ti, opp: a });
      halfEdge.set(edgeKey(c, a), { ti, opp: b });
    }

    let flips = 0;
    const touched = new Set<number>();

    for (let ti = 0; ti < tris.length; ti += 1) {
      if (touched.has(ti)) continue;
      const [a, b, c] = tris[ti]!;
      const pairs: [number, number, number][] = [
        [a, b, c],
        [b, c, a],
        [c, a, b],
      ];
      for (const [u, v, w] of pairs) {
        if (u > v) continue; // Visit each interior undirected edge once
        const twin = halfEdge.get(edgeKey(v, u));
        if (!twin || twin.ti === ti || touched.has(twin.ti)) continue;
        const d = twin.opp;
        if (d === w || d === u || d === v) continue;

        const pu = pts[u]!;
        const pv = pts[v]!;
        const pw = pts[w]!;
        const pd = pts[d]!;

        // Flip (u, v, w) + (v, u, d) -> (w, u, d) + (w, d, v)
        // New triangles must both be strictly CCW (strictly convex quad).
        const area1 = triArea2D(pw, pu, pd);
        const area2 = triArea2D(pw, pd, pv);
        if (area1 <= 1e-12 || area2 <= 1e-12) continue;

        const curMinQ = Math.min(triQuality2D(pu, pv, pw), triQuality2D(pv, pu, pd));
        const newMinQ = Math.min(triQuality2D(pw, pu, pd), triQuality2D(pw, pd, pv));
        if (newMinQ > curMinQ + 1e-6) {
          tris[ti] = [w, u, d];
          tris[twin.ti] = [w, d, v];
          touched.add(ti);
          touched.add(twin.ti);
          flips += 1;
          break;
        }
      }
    }
    if (flips === 0) break;
  }
}

/**
 * Conformally subdivide 2D letter polygons (Delaunay edge-flipping + red-green longest-edge
 * bisection with shared edge midpoints, zero T-junctions) and map every vertex smoothly onto
 * `(u, v) -> P(u, v) + t * N(u, v)`.
 *
 * Derives boundary wall edges directly from the final cap half-edges so every glyph is
 * guaranteed to be a closed, strictly outward-oriented 2-manifold for BOTH 60fps Three.js preview
 * (silky smooth curved tops + crisp walls, zero sliver creases) and `manifold-3d` CSG booleans.
 */
export function buildConformalCurvedGlyphMeshes(
  regions: readonly { uv: Uv[]; holes: Uv[][] }[],
  sample: (u: number, v: number) => SmoothGeodesicSample,
  lo: number,
  hi: number,
  maxEdgeMm = 1.6,
): ConformalGlyphMesh[] {
  const out: ConformalGlyphMesh[] = [];
  if (regions.length === 0 || !(hi > lo + 1e-6)) return out;

  // Check surface frame handedness and estimate curvature so tight cylinders/spheres subdivide smoothly.
  const firstPt = regions[0]!.uv[0] ?? [0, 0];
  const refS = sample(firstPt[0], firstPt[1]);
  const flipHand = dot(cross(refS.uDir, refS.vDir), refS.normal) < 0;

  let allMinU = Infinity,
    allMaxU = -Infinity,
    allMinV = Infinity,
    allMaxV = -Infinity;
  for (const r of regions) {
    for (const [u, v] of r.uv) {
      if (u < allMinU) allMinU = u;
      if (u > allMaxU) allMaxU = u;
      if (v < allMinV) allMinV = v;
      if (v > allMaxV) allMaxV = v;
    }
  }
  let effectiveMaxEdge = maxEdgeMm;
  if (Number.isFinite(allMinU) && allMaxU > allMinU + 1e-3 && allMaxV > allMinV + 1e-3) {
    const midU = (allMinU + allMaxU) * 0.5;
    const midV = (allMinV + allMaxV) * 0.5;
    const probeDu = Math.min(2.0, (allMaxU - allMinU) * 0.25);
    const probeDv = Math.min(2.0, (allMaxV - allMinV) * 0.25);
    const nC = sample(midU, midV).normal;
    const nU = sample(midU + probeDu, midV).normal;
    const nV = sample(midU, midV + probeDv).normal;
    const kU = Math.acos(Math.max(-1, Math.min(1, dot(nC, nU)))) / Math.max(probeDu, 1e-4);
    const kV = Math.acos(Math.max(-1, Math.min(1, dot(nC, nV)))) / Math.max(probeDv, 1e-4);
    const maxCurv = Math.max(kU, kV);
    if (maxCurv > 1e-4) {
      // Keep adjacent cap triangles below ~6° normal turn even on tiny Ø3 mm cylinders/spheres.
      const curvLimit = ((6 * Math.PI) / 180) / maxCurv;
      effectiveMaxEdge = Math.max(0.1, Math.min(maxEdgeMm, curvLimit));
    }
  }

  for (const region of regions) {
    if (region.uv.length < 3) continue;
    const cleanedOuter = cleanRingForTriangulation(region.uv);
    if (cleanedOuter.length < 3) continue;
    const outerRing = polyArea2D(cleanedOuter) >= 0 ? cleanedOuter : cleanedOuter.slice().reverse();
    const holeRings = region.holes
      .map((h) => cleanRingForTriangulation(h))
      .filter((h) => h.length >= 3)
      .map((h) => (polyArea2D(h) <= 0 ? h : h.slice().reverse()));

    const outerV2 = outerRing.map(([u, v]) => new THREE.Vector2(u, v));
    const holesV2 = holeRings.map((hole) => hole.map(([u, v]) => new THREE.Vector2(u, v)));
    const rawFaces = THREE.ShapeUtils.triangulateShape(outerV2, holesV2);
    if (rawFaces.length === 0) continue;

    // Build pts from post-triangulateShape arrays (ShapeUtils may deduplicate endpoints in place).
    const pts: Uv[] = [
      ...outerV2.map((p): Uv => [p.x, p.y]),
      ...holesV2.flatMap((hole) => hole.map((p): Uv => [p.x, p.y])),
    ];
    let tris: [number, number, number][] = [];
    for (const [a, b, c] of rawFaces) {
      if (a === b || b === c || c === a) continue;
      const pa = pts[a];
      const pb = pts[b];
      const pc = pts[c];
      if (!pa || !pb || !pc) continue;
      const area2 = triArea2D(pa, pb, pc);
      tris.push(area2 >= 0 ? [a, b, c] : [a, c, b]);
    }
    if (tris.length === 0) continue;

    // Initial Delaunay edge-flipping eliminates earcut needle slivers BEFORE any subdivision.
    improveTriangulationDelaunay2D(pts, tris);

    // Up to 5 conformal red-green refinement passes + Delaunay edge-flipping per pass
    // so both straight bars and curved stems bend smoothly with fat, well-shaped triangles.
    const maxEdgeSq = effectiveMaxEdge * effectiveMaxEdge;
    const maxVertsPerGlyph = 1800;
    for (let pass = 0; pass < 5 && pts.length < maxVertsPerGlyph; pass += 1) {
      const edgeMid = new Map<string, number>();
      const eKey = (i: number, j: number) => (i < j ? `${i}_${j}` : `${j}_${i}`);
      const ensureSplit = (i: number, j: number): number => {
        const k = eKey(i, j);
        let mid = edgeMid.get(k);
        if (mid !== undefined) return mid;
        const pA = pts[i]!;
        const pB = pts[j]!;
        mid = pts.length;
        pts.push([(pA[0] + pB[0]) * 0.5, (pA[1] + pB[1]) * 0.5]);
        edgeMid.set(k, mid);
        return mid;
      };

      let anySplit = false;
      for (const [a, b, c] of tris) {
        const dAB = (pts[b]![0] - pts[a]![0]) ** 2 + (pts[b]![1] - pts[a]![1]) ** 2;
        const dBC = (pts[c]![0] - pts[b]![0]) ** 2 + (pts[c]![1] - pts[b]![1]) ** 2;
        const dCA = (pts[a]![0] - pts[c]![0]) ** 2 + (pts[a]![1] - pts[c]![1]) ** 2;
        if (dAB > maxEdgeSq) {
          ensureSplit(a, b);
          anySplit = true;
        }
        if (dBC > maxEdgeSq) {
          ensureSplit(b, c);
          anySplit = true;
        }
        if (dCA > maxEdgeSq) {
          ensureSplit(c, a);
          anySplit = true;
        }
      }
      if (!anySplit) break;

      const nextTris: [number, number, number][] = [];
      for (const [a, b, c] of tris) {
        const mAB = edgeMid.get(eKey(a, b));
        const mBC = edgeMid.get(eKey(b, c));
        const mCA = edgeMid.get(eKey(c, a));
        const cnt = (mAB !== undefined ? 1 : 0) + (mBC !== undefined ? 1 : 0) + (mCA !== undefined ? 1 : 0);
        if (cnt === 0) {
          nextTris.push([a, b, c]);
        } else if (cnt === 3) {
          nextTris.push([a, mAB!, mCA!], [mAB!, b, mBC!], [mCA!, mBC!, c], [mAB!, mBC!, mCA!]);
        } else if (cnt === 1) {
          if (mAB !== undefined) nextTris.push([a, mAB, c], [mAB, b, c]);
          else if (mBC !== undefined) nextTris.push([a, b, mBC], [a, mBC, c]);
          else nextTris.push([a, b, mCA!], [mCA!, b, c]);
        } else {
          // 2 edges split: rotate so the unsplit edge is (c -> a)
          let r0 = a,
            r1 = b,
            r2 = c,
            s01 = mAB,
            s12 = mBC;
          if (mAB === undefined) {
            r0 = b;
            r1 = c;
            r2 = a;
            s01 = mBC;
            s12 = mCA;
          } else if (mBC === undefined) {
            r0 = c;
            r1 = a;
            r2 = b;
            s01 = mCA;
            s12 = mAB;
          }
          nextTris.push([r0, s01!, r2], [s01!, r1, s12!], [s01!, s12!, r2]);
        }
      }
      tris = nextTris;
      improveTriangulationDelaunay2D(pts, tris, 6);
    }

    // Derive boundary edges directly from the final cap triangulation half-edges:
    // any directed half-edge (u -> v) without an opposite (v -> u) is a true outer/hole boundary edge.
    // This mathematically guarantees a closed, 100% watertight 2-manifold for every glyph.
    const capHalfEdges = new Set<string>();
    for (const [a, b, c] of tris) {
      capHalfEdges.add(`${a}->${b}`);
      capHalfEdges.add(`${b}->${c}`);
      capHalfEdges.add(`${c}->${a}`);
    }
    const boundaryEdges: [number, number][] = [];
    for (const [a, b, c] of tris) {
      if (!capHalfEdges.has(`${b}->${a}`)) boundaryEdges.push([a, b]);
      if (!capHalfEdges.has(`${c}->${b}`)) boundaryEdges.push([b, c]);
      if (!capHalfEdges.has(`${a}->${c}`)) boundaryEdges.push([c, a]);
    }

    const vertCount = pts.length;
    const positions = new Array<number>(vertCount * 2 * 3);
    const smoothNormals = new Array<number>(vertCount * 2 * 3);
    for (let i = 0; i < vertCount; i += 1) {
      const [u, v] = pts[i]!;
      const s = sample(u, v);
      const bi = i * 3;
      const ti = (vertCount + i) * 3;
      positions[bi] = s.point[0] + s.normal[0] * lo;
      positions[bi + 1] = s.point[1] + s.normal[1] * lo;
      positions[bi + 2] = s.point[2] + s.normal[2] * lo;
      positions[ti] = s.point[0] + s.normal[0] * hi;
      positions[ti + 1] = s.point[1] + s.normal[1] * hi;
      positions[ti + 2] = s.point[2] + s.normal[2] * hi;

      smoothNormals[bi] = -s.normal[0];
      smoothNormals[bi + 1] = -s.normal[1];
      smoothNormals[bi + 2] = -s.normal[2];
      smoothNormals[ti] = s.normal[0];
      smoothNormals[ti + 1] = s.normal[1];
      smoothNormals[ti + 2] = s.normal[2];
    }

    const capIndices: number[] = [];
    for (const [a, b, c] of tris) {
      if (!flipHand) {
        capIndices.push(vertCount + a, vertCount + b, vertCount + c);
        capIndices.push(c, b, a);
      } else {
        capIndices.push(vertCount + a, vertCount + c, vertCount + b);
        capIndices.push(a, b, c);
      }
    }

    const wallIndices: number[] = [];
    for (const [uIdx, vIdx] of boundaryEdges) {
      const tU = vertCount + uIdx;
      const tV = vertCount + vIdx;
      if (!flipHand) {
        wallIndices.push(uIdx, vIdx, tV, uIdx, tV, tU);
      } else {
        wallIndices.push(uIdx, tV, vIdx, uIdx, tU, tV);
      }
    }

    out.push({ positions, smoothNormals, capIndices, wallIndices });
  }

  return out;
}

function conformalGlyphMeshesToBufferGeometry(glyphMeshes: readonly ConformalGlyphMesh[]): THREE.BufferGeometry {
  const outPos: number[] = [];
  const outNrm: number[] = [];
  for (const gm of glyphMeshes) {
    // Top & bottom curved caps with smooth Phong vertex normals
    for (let i = 0; i + 2 < gm.capIndices.length; i += 3) {
      for (let k = 0; k < 3; k += 1) {
        const vi = gm.capIndices[i + k]! * 3;
        outPos.push(gm.positions[vi]!, gm.positions[vi + 1]!, gm.positions[vi + 2]!);
        outNrm.push(gm.smoothNormals[vi]!, gm.smoothNormals[vi + 1]!, gm.smoothNormals[vi + 2]!);
      }
    }
    // Side walls with crisp flat normals
    for (let i = 0; i + 2 < gm.wallIndices.length; i += 3) {
      const i0 = gm.wallIndices[i]! * 3;
      const i1 = gm.wallIndices[i + 1]! * 3;
      const i2 = gm.wallIndices[i + 2]! * 3;
      const p0: Vec3 = [gm.positions[i0]!, gm.positions[i0 + 1]!, gm.positions[i0 + 2]!];
      const p1: Vec3 = [gm.positions[i1]!, gm.positions[i1 + 1]!, gm.positions[i1 + 2]!];
      const p2: Vec3 = [gm.positions[i2]!, gm.positions[i2 + 1]!, gm.positions[i2 + 2]!];
      const fn = norm(cross(sub(p1, p0), sub(p2, p0))) ?? [0, 0, 1];
      outPos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
      outNrm.push(fn[0], fn[1], fn[2], fn[0], fn[1], fn[2], fn[0], fn[1], fn[2]);
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(outNrm, 3));
  return geom;
}

/**
 * Build a fast 60fps 3D extruded mesh preview of text mapped onto `frame`.
 * - `'curved'` (Wrapped default): bends letters smoothly across curves/compound fillets & fillets sharp corners.
 * - `'flat'` (Wrapped, Curved letters OFF): flat letters per tangent plane on curves & 45° chamfer on sharp corners.
 * - `'plane'`: locks strictly flat onto the single picked plane.
 * - `'view'` (Projected): straight ray-projection from `viewFrame` onto all visible faces of the body.
 */
export function buildSurfaceTextPreviewGeometry(
  frame: SurfaceTextFrame,
  text: SketchText,
  depth: number,
  options?: { wrapMode?: SolidWrapMode; viewFrame?: ViewPlaneFrame | null },
): THREE.BufferGeometry {
  const wrapMode = options?.wrapMode ?? 'curved';
  const viewFrame = options?.viewFrame ?? null;
  const regions = classifyTextContours(text.contours);
  const positions: number[] = [];
  const indices: number[] = [];

  const loBase = depth >= 0 ? -0.04 : depth;
  const hiBase = depth >= 0 ? Math.max(depth, 0.05) : 0.04;

  // Exact per-face clipped Projected preview on multi-face bodies (cubes, angled faces, 3-way corners):
  // clips each glyph cleanly against every camera-facing face's 2D projection so triangles NEVER span across box edges!
  if (wrapMode === 'view' && viewFrame && frame.bodyMesh && frame.bodyMesh.indices.length >= 3) {
    const pCharts = buildProjectedFaceCharts(
      frame.bodyMesh,
      viewFrame.origin,
      viewFrame.uDir,
      viewFrame.vDir,
      viewFrame.normal,
    );
    if (pCharts.length > 0) {
      const glyphTris: [Uv, Uv, Uv][] = [];
      const glyphWallRings: Uv[][] = [];
      for (const region of regions) {
        if (region.uv.length < 3) continue;
        const outerCCW = polyArea2D(region.uv) >= 0 ? region.uv : region.uv.slice().reverse();
        glyphWallRings.push(outerCCW);
        for (const hole of region.holes) {
          if (hole.length < 3) continue;
          const holeCW = polyArea2D(hole) <= 0 ? hole : hole.slice().reverse();
          glyphWallRings.push(holeCW);
        }
        const outerV2 = region.uv.map(([u, v]) => new THREE.Vector2(u, v));
        const holesV2 = region.holes.map((hole) => hole.map(([u, v]) => new THREE.Vector2(u, v)));
        const faces = THREE.ShapeUtils.triangulateShape(outerV2, holesV2);
        const allPts: Uv[] = [...region.uv, ...region.holes.flat()];
        for (const [a, b, c] of faces) {
          glyphTris.push([allPts[a]!, allPts[b]!, allPts[c]!]);
        }
      }
      const lo = depth >= 0 ? -0.12 : depth;
      const hi = depth >= 0 ? Math.max(depth, 0.05) : 0.12;
      const vn = viewFrame.normal;
      const projDir = scale(vn, -1);

      for (const pChart of pCharts) {
        const denom = dot(vn, pChart.normal);
        if (Math.abs(denom) < 1e-4) continue;
        const uvToSurfPt = (uv: Uv): Vec3 => {
          const vp = add(viewFrame.origin, add(scale(viewFrame.uDir, uv[0]), scale(viewFrame.vDir, uv[1])));
          const z = dot(sub(pChart.planePoint, vp), pChart.normal) / denom;
          return add(vp, scale(vn, z));
        };
        const isOccluded = (uv: Uv, pt: Vec3): boolean => {
          if (pCharts.length <= 1) return false;
          const vp = add(viewFrame.origin, add(scale(viewFrame.uDir, uv[0]), scale(viewFrame.vDir, uv[1])));
          const hit = raycastBodySurfaceMesh(frame.bodyMesh!, vp, projDir, viewFrame.origin, vn);
          if (!hit) return false;
          return dot(sub(hit.point, pt), vn) > 0.25;
        };

        // 1. Coplanar top & bottom caps clipped strictly to this visible face
        for (const gTri of glyphTris) {
          const gMinU = Math.min(gTri[0][0], gTri[1][0], gTri[2][0]);
          const gMaxU = Math.max(gTri[0][0], gTri[1][0], gTri[2][0]);
          const gMinV = Math.min(gTri[0][1], gTri[1][1], gTri[2][1]);
          const gMaxV = Math.max(gTri[0][1], gTri[1][1], gTri[2][1]);
          if (
            gMaxU < pChart.bbox.minU - 1e-4 ||
            gMinU > pChart.bbox.maxU + 1e-4 ||
            gMaxV < pChart.bbox.minV - 1e-4 ||
            gMinV > pChart.bbox.maxV + 1e-4
          ) {
            continue;
          }
          for (const fTri of pChart.triangles2D) {
            const clipped = clipPolyToTriangle2D(gTri, fTri);
            if (clipped.length < 3 || Math.abs(polyArea2D(clipped)) <= 1e-6) continue;
            const ccw = polyArea2D(clipped) >= 0 ? clipped : clipped.slice().reverse();
            let cu = 0;
            let cv = 0;
            for (const q of ccw) {
              cu += q[0];
              cv += q[1];
            }
            const midUv: Uv = [cu / ccw.length, cv / ccw.length];
            const midPt = uvToSurfPt(midUv);
            if (isOccluded(midUv, midPt)) continue;

            const base = positions.length / 3;
            const surfPts = ccw.map(uvToSurfPt);
            for (const p of surfPts) {
              positions.push(p[0] + vn[0] * lo, p[1] + vn[1] * lo, p[2] + vn[2] * lo);
            }
            for (const p of surfPts) {
              positions.push(p[0] + vn[0] * hi, p[1] + vn[1] * hi, p[2] + vn[2] * hi);
            }
            const n = ccw.length;
            for (let i = 1; i + 1 < n; i += 1) {
              indices.push(base + n, base + n + i, base + n + i + 1);
              indices.push(base, base + i + 1, base + i);
            }
          }
        }

        // 2. Clean outer & hole glyph walls extruded along viewFrame.normal
        for (const ring of glyphWallRings) {
          for (let i = 0; i < ring.length; i += 1) {
            const pA = ring[i]!;
            const pB = ring[(i + 1) % ring.length]!;
            const sMinU = Math.min(pA[0], pB[0]);
            const sMaxU = Math.max(pA[0], pB[0]);
            const sMinV = Math.min(pA[1], pB[1]);
            const sMaxV = Math.max(pA[1], pB[1]);
            if (
              sMaxU < pChart.bbox.minU - 1e-4 ||
              sMinU > pChart.bbox.maxU + 1e-4 ||
              sMaxV < pChart.bbox.minV - 1e-4 ||
              sMinV > pChart.bbox.maxV + 1e-4
            ) {
              continue;
            }
            const spans: Array<[number, number]> = [];
            for (const fTri of pChart.triangles2D) {
              const hit = clipSegmentToTriangle2D(pA, pB, fTri);
              if (hit) spans.push(hit);
            }
            for (const [t0, t1] of mergeIntervals1D(spans)) {
              const q0: Uv = [pA[0] + (pB[0] - pA[0]) * t0, pA[1] + (pB[1] - pA[1]) * t0];
              const q1: Uv = [pA[0] + (pB[0] - pA[0]) * t1, pA[1] + (pB[1] - pA[1]) * t1];
              const midUv: Uv = [(q0[0] + q1[0]) * 0.5, (q0[1] + q1[1]) * 0.5];
              const midPt = uvToSurfPt(midUv);
              if (isOccluded(midUv, midPt)) continue;
              const wA = uvToSurfPt(q0);
              const wB = uvToSurfPt(q1);
              const base = positions.length / 3;
              positions.push(
                wA[0] + vn[0] * lo,
                wA[1] + vn[1] * lo,
                wA[2] + vn[2] * lo,
                wB[0] + vn[0] * lo,
                wB[1] + vn[1] * lo,
                wB[2] + vn[2] * lo,
                wB[0] + vn[0] * hi,
                wB[1] + vn[1] * hi,
                wB[2] + vn[2] * hi,
                wA[0] + vn[0] * hi,
                wA[1] + vn[1] * hi,
                wA[2] + vn[2] * hi,
              );
              indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
            }
          }
        }
      }

      if (positions.length > 0 && indices.length > 0) {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geom.setIndex(indices);
        const crisp = geom.toNonIndexed();
        geom.dispose();
        crisp.computeVertexNormals();
        return crisp;
      }
    }
  }

  // Smooth curved / compound-fillet / curved↔flat geodesic path:
  // When the text bbox stays on smooth curved surfaces (no sharp > 35° creases crossed),
  // use the Phong-smoothed geodesic grid so letters curve cleanly in ALL axes with ZERO splits or flat facets!
  if (usesBodySurfaceWrap(frame, wrapMode) && frame.bodyMesh) {
    const seedNormal = seedFrameNormal(frame);
    const smoothGrid = buildSmoothGeodesicGrid(
      frame.bodyMesh,
      frame.origin,
      frame.uDir,
      frame.vDir,
      seedNormal,
      text.bbox.min[0],
      text.bbox.max[0],
      text.bbox.min[1],
      text.bbox.max[1],
    );
    if (smoothGrid) {
      if (wrapMode === 'curved') {
        const maxEdge = Math.max(0.8, Math.min(1.8, (text.bbox.max[1] - text.bbox.min[1]) * 0.08));
        const lo = depth >= 0 ? -Math.min(0.45, Math.max(0.12, depth * 0.25)) : depth;
        const hi = depth >= 0 ? Math.max(depth, 0.05) : 0.12;
        const glyphMeshes = buildConformalCurvedGlyphMeshes(regions, smoothGrid.sample, lo, hi, maxEdge);
        return conformalGlyphMeshesToBufferGeometry(glyphMeshes);
      }

      // Flat letters (`wrapMode === 'flat'`) on curved / compound surface:
      // each individual glyph sits rigidly flat on its local smooth tangent plane, rooting into the curve cleanly.
      for (const region of regions) {
        if (region.uv.length < 3) continue;
        let gMinU = Infinity,
          gMaxU = -Infinity,
          gMinV = Infinity,
          gMaxV = -Infinity;
        for (const [u, v] of region.uv) {
          if (u < gMinU) gMinU = u;
          if (u > gMaxU) gMaxU = u;
          if (v < gMinV) gMinV = v;
          if (v > gMaxV) gMaxV = v;
        }
        const cu = (gMinU + gMaxU) * 0.5;
        const cv = (gMinV + gMaxV) * 0.5;
        const at = smoothGrid.sample(cu, cv);
        let sag = 0.25;
        for (const [u, v] of [
          [gMinU, gMinV],
          [gMaxU, gMinV],
          [gMaxU, gMaxV],
          [gMinU, gMaxV],
        ] as Uv[]) {
          const sp = smoothGrid.sample(u, v).point;
          const drop = dot(sub(at.point, sp), at.normal);
          if (drop > sag) sag = drop;
        }
        const sagitta = Math.min(3.0, sag + 0.25);
        const lo = depth >= 0 ? -sagitta : depth;
        const hi = depth >= 0 ? Math.max(depth, 0.05) : sagitta;

        const outerRing = polyArea2D(region.uv) >= 0 ? region.uv : region.uv.slice().reverse();
        const holeRings = region.holes
          .filter((h) => h.length >= 3)
          .map((h) => (polyArea2D(h) <= 0 ? h : h.slice().reverse()));
        const outerV2 = outerRing.map(([u, v]) => new THREE.Vector2(u, v));
        const holesV2 = holeRings.map((hole) => hole.map(([u, v]) => new THREE.Vector2(u, v)));
        const faces = THREE.ShapeUtils.triangulateShape(outerV2, holesV2);
        const allPts: Uv[] = [...outerRing, ...holeRings.flat()];
        if (allPts.length < 3 || faces.length === 0) continue;

        const baseOffset = positions.length / 3;
        const basePts = allPts.map(([u, v]) =>
          add(at.point, add(scale(at.uDir, u - cu), scale(at.vDir, v - cv))),
        );
        for (const p of basePts) {
          positions.push(p[0] + at.normal[0] * lo, p[1] + at.normal[1] * lo, p[2] + at.normal[2] * lo);
        }
        for (const p of basePts) {
          positions.push(p[0] + at.normal[0] * hi, p[1] + at.normal[1] * hi, p[2] + at.normal[2] * hi);
        }
        const n = allPts.length;
        for (const [a, b, c] of faces) {
          indices.push(baseOffset + n + a, baseOffset + n + b, baseOffset + n + c);
          indices.push(baseOffset + c, baseOffset + b, baseOffset + a);
        }
        let ringStart = 0;
        for (const ring of [outerRing, ...holeRings]) {
          const len = ring.length;
          for (let i = 0; i < len; i += 1) {
            const i0 = baseOffset + ringStart + i;
            const i1 = baseOffset + ringStart + ((i + 1) % len);
            indices.push(i0, i1, i1 + n, i0, i1 + n, i0 + n);
          }
          ringStart += len;
        }
      }
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geom.setIndex(indices);
      const crisp = geom.toNonIndexed();
      geom.dispose();
      crisp.computeVertexNormals();
      return crisp;
    }

    // Multi-face sharp-corner wrap path (cubes, angled faces, chamfers, 3-way corners):
    const anchorUv: Uv = [
      (text.bbox.min[0] + text.bbox.max[0]) * 0.5,
      (text.bbox.min[1] + text.bbox.max[1]) * 0.5,
    ];
    const charts = buildUnfoldedFaceCharts(
      frame.bodyMesh,
      frame.origin,
      frame.uDir,
      frame.vDir,
      seedNormal,
      anchorUv,
    );
    const allRings = regions.flatMap((r) => [r.uv, ...r.holes]);
    const seedWasRerooted = Boolean(charts[0] && dot(charts[0].normal, seedNormal) < 0.999);
    const needsMultiChart =
      charts.length > 1 && (seedWasRerooted || !ringsStayOnSeedChart(charts, allRings));

    if (needsMultiChart) {
      const isEmboss = depth > 1e-4;
      const curvedCorners = wrapMode === 'curved';
      const glyphTris: [Uv, Uv, Uv][] = [];
      const glyphWallRings: Uv[][] = [];
      for (const region of regions) {
        if (region.uv.length < 3) continue;
        const outerCCW = polyArea2D(region.uv) >= 0 ? region.uv : region.uv.slice().reverse();
        glyphWallRings.push(outerCCW);
        for (const hole of region.holes) {
          if (hole.length < 3) continue;
          const holeCW = polyArea2D(hole) <= 0 ? hole : hole.slice().reverse();
          glyphWallRings.push(holeCW);
        }
        const outerV2 = region.uv.map(([u, v]) => new THREE.Vector2(u, v));
        const holesV2 = region.holes.map((hole) => hole.map(([u, v]) => new THREE.Vector2(u, v)));
        const faces = THREE.ShapeUtils.triangulateShape(outerV2, holesV2);
        const allPts: Uv[] = [...region.uv, ...region.holes.flat()];
        for (const [a, b, c] of faces) {
          glyphTris.push([allPts[a]!, allPts[b]!, allPts[c]!]);
        }
      }
      const lo = isEmboss ? -0.05 : depth;
      const hi = isEmboss ? depth : 0.12;
      const sharedConvexCreases2D: Array<[Uv, Uv]> = [];
      if (isEmboss) {
        for (const c of charts) {
          for (const cr of c.creaseEdges) {
            if (cr.convex) sharedConvexCreases2D.push([cr.a2D, cr.b2D]);
          }
        }
      }

      for (const chart of charts) {
        // 1. Coplanar top & bottom caps ONLY (zero internal triangle walls!)
        for (const gTri of glyphTris) {
          const gMinU = Math.min(gTri[0][0], gTri[1][0], gTri[2][0]);
          const gMaxU = Math.max(gTri[0][0], gTri[1][0], gTri[2][0]);
          const gMinV = Math.min(gTri[0][1], gTri[1][1], gTri[2][1]);
          const gMaxV = Math.max(gTri[0][1], gTri[1][1], gTri[2][1]);
          if (
            gMaxU < chart.bbox.minU - 1e-4 ||
            gMinU > chart.bbox.maxU + 1e-4 ||
            gMaxV < chart.bbox.minV - 1e-4 ||
            gMinV > chart.bbox.maxV + 1e-4
          ) {
            continue;
          }
          for (const fTri of chart.triangles2D) {
            const clipped = clipPolyToTriangle2D(gTri, fTri);
            if (clipped.length >= 3 && Math.abs(polyArea2D(clipped)) > 1e-6) {
              pushConvexPolyCaps(positions, indices, chart, clipped, lo, hi);
            }
          }
        }

        // 2. True outer + hole glyph walls clipped cleanly onto this chart
        for (const ring of glyphWallRings) {
          for (let i = 0; i < ring.length; i += 1) {
            const pA = ring[i]!;
            const pB = ring[(i + 1) % ring.length]!;
            const sMinU = Math.min(pA[0], pB[0]);
            const sMaxU = Math.max(pA[0], pB[0]);
            const sMinV = Math.min(pA[1], pB[1]);
            const sMaxV = Math.max(pA[1], pB[1]);
            if (
              sMaxU < chart.bbox.minU - 1e-4 ||
              sMinU > chart.bbox.maxU + 1e-4 ||
              sMaxV < chart.bbox.minV - 1e-4 ||
              sMinV > chart.bbox.maxV + 1e-4
            ) {
              continue;
            }
            const spans: Array<[number, number]> = [];
            for (const fTri of chart.triangles2D) {
              const hit = clipSegmentToTriangle2D(pA, pB, fTri);
              if (hit) spans.push(hit);
            }
            for (const [t0, t1] of mergeIntervals1D(spans)) {
              const q0: Uv = [pA[0] + (pB[0] - pA[0]) * t0, pA[1] + (pB[1] - pA[1]) * t0];
              const q1: Uv = [pA[0] + (pB[0] - pA[0]) * t1, pA[1] + (pB[1] - pA[1]) * t1];
              pushChartWallQuad(positions, indices, chart, q0, q1, lo, hi);
            }
          }
        }

        // 3. Chart boundary walls where glyph ends at an outer/non-convex boundary
        for (const [eA, eB] of chart.boundaryEdges2D) {
          const eMinU = Math.min(eA[0], eB[0]);
          const eMaxU = Math.max(eA[0], eB[0]);
          const eMinV = Math.min(eA[1], eB[1]);
          const eMaxV = Math.max(eA[1], eB[1]);
          const glyphSpans: Array<[number, number]> = [];
          for (const gTri of glyphTris) {
            const gMinU = Math.min(gTri[0][0], gTri[1][0], gTri[2][0]);
            const gMaxU = Math.max(gTri[0][0], gTri[1][0], gTri[2][0]);
            const gMinV = Math.min(gTri[0][1], gTri[1][1], gTri[2][1]);
            const gMaxV = Math.max(gTri[0][1], gTri[1][1], gTri[2][1]);
            if (
              gMaxU < eMinU - 1e-3 ||
              gMinU > eMaxU + 1e-3 ||
              gMaxV < eMinV - 1e-3 ||
              gMinV > eMaxV + 1e-3
            ) {
              continue;
            }
            const hit = clipSegmentToTriangle2D(eA, eB, gTri);
            if (hit) glyphSpans.push(hit);
          }
          if (glyphSpans.length === 0) continue;
          const mergedGlyph = mergeIntervals1D(glyphSpans);
          const shared: Array<[number, number]> = [];
          for (const [cA, cB] of sharedConvexCreases2D) {
            const cov = collinearSegmentOverlap(eA, eB, cA, cB);
            if (cov) shared.push(cov);
          }
          for (const [t0, t1] of subtractIntervals(shared, mergedGlyph)) {
            const q0: Uv = [eA[0] + (eB[0] - eA[0]) * t0, eA[1] + (eB[1] - eA[1]) * t0];
            const q1: Uv = [eA[0] + (eB[0] - eA[0]) * t1, eA[1] + (eB[1] - eA[1]) * t1];
            pushChartWallQuad(positions, indices, chart, q0, q1, lo, hi);
          }
        }
      }

      // 4. Convex 2-face crease bridges + 3-way corner vertex fills (emboss only)
      if (isEmboss) {
        const ptKey = (p: Vec3) =>
          `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)},${Math.round(p[2] * 100)}`;
        const seenCrease = new Set<string>();
        const cornerMap = new Map<string, { pos: Vec3; normals: Vec3[]; touchCount: number }>();
        const recordCornerTouch = (pos: Vec3, nA: Vec3, nB: Vec3) => {
          const k = ptKey(pos);
          let entry = cornerMap.get(k);
          if (!entry) {
            entry = { pos, normals: [nA], touchCount: 0 };
            cornerMap.set(k, entry);
          } else if (entry.normals.every((e) => dot(e, nA) < 0.985)) {
            entry.normals.push(nA);
          }
          if (entry.normals.every((e) => dot(e, nB) < 0.985)) {
            entry.normals.push(nB);
          }
          entry.touchCount += 1;
        };

        for (const chart of charts) {
          for (const cr of chart.creaseEdges) {
            if (!cr.convex) continue;
            const kA = ptKey(cr.a3D);
            const kB = ptKey(cr.b3D);
            const ck = kA < kB ? `${kA}|${kB}` : `${kB}|${kA}`;
            if (seenCrease.has(ck)) continue;
            seenCrease.add(ck);

            const spans: Array<[number, number]> = [];
            for (const gTri of glyphTris) {
              const hit = clipSegmentToTriangle2D(cr.a2D, cr.b2D, gTri);
              if (hit) spans.push(hit);
            }
            if (spans.length === 0) continue;
            // Collect unique interior split vertices from glyph triangles so bridge edges match cap triangles 1-to-1 (zero T-junctions)
            const splitPts: number[] = [];
            for (const [s0, s1] of spans) {
              splitPts.push(s0, s1);
            }
            splitPts.sort((a, b) => a - b);
            for (const [t0, t1] of mergeIntervals1D(spans)) {
              const knots: number[] = [t0];
              for (const sp of splitPts) {
                if (sp > t0 + 1e-4 && sp < t1 - 1e-4 && sp - knots[knots.length - 1]! > 1e-4) {
                  knots.push(sp);
                }
              }
              knots.push(t1);
              for (let k = 0; k + 1 < knots.length; k += 1) {
                const k0 = knots[k]!;
                const k1 = knots[k + 1]!;
                const wA: Vec3 = [
                  cr.a3D[0] + (cr.b3D[0] - cr.a3D[0]) * k0,
                  cr.a3D[1] + (cr.b3D[1] - cr.a3D[1]) * k0,
                  cr.a3D[2] + (cr.b3D[2] - cr.a3D[2]) * k0,
                ];
                const wB: Vec3 = [
                  cr.a3D[0] + (cr.b3D[0] - cr.a3D[0]) * k1,
                  cr.a3D[1] + (cr.b3D[1] - cr.a3D[1]) * k1,
                  cr.a3D[2] + (cr.b3D[2] - cr.a3D[2]) * k1,
                ];
                pushConvexCornerBridge(
                  positions,
                  indices,
                  wA,
                  wB,
                  chart.normal,
                  cr.neighborNormal,
                  depth,
                  curvedCorners,
                  k === 0,
                  k + 2 === knots.length,
                );
              }
              if (t0 <= 0.02) recordCornerTouch(cr.a3D, chart.normal, cr.neighborNormal);
              if (t1 >= 0.98) recordCornerTouch(cr.b3D, chart.normal, cr.neighborNormal);
            }
          }
        }

        // Fill every 3-way corner vertex where >= 2 convex crease bridges meet (outer bevel / sphere cap only in preview!)
        for (const entry of cornerMap.values()) {
          if (entry.touchCount < 2 || entry.normals.length < 3) continue;
          const fill = buildCornerFillMesh(entry.pos, entry.normals, depth, curvedCorners, 0, true);
          if (!fill) continue;
          const base = positions.length / 3;
          for (const v of fill.positions) positions.push(v);
          for (const idx of fill.indices) indices.push(base + idx);
        }
      }

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geom.setIndex(indices);
      const crisp = geom.toNonIndexed();
      geom.dispose();
      crisp.computeVertexNormals();
      return crisp;
    }
  }

  const isCurvedShape = frame.kind !== 'plane' && wrapMode !== 'plane';
  const isViewMultiFace = wrapMode === 'view' && Boolean(frame.bodyMesh);

  // Analytic curved surfaces (spheres, or cylinders/meshes without a bodyMesh geodesic grid):
  // route through the same Delaunay + conformal curved glyph builder so curved letters are
  // always watertight 2-manifolds with smooth sliver-free caps.
  if (isCurvedShape && wrapMode === 'curved') {
    const maxEdge = Math.max(0.8, Math.min(1.8, (text.bbox.max[1] - text.bbox.min[1]) * 0.08));
    const lo = depth >= 0 ? -Math.min(0.45, Math.max(0.12, depth * 0.25)) : depth;
    const hi = depth >= 0 ? Math.max(depth, 0.05) : 0.12;
    const analyticSample = (u: number, v: number): SmoothGeodesicSample => {
      const s = uvToSurface(frame, u, v);
      const aheadU = uvToSurface(frame, u + 0.1, v);
      const uRaw = sub(aheadU.point, s.point);
      const sU = norm(sub(uRaw, scale(s.normal, dot(uRaw, s.normal)))) ?? frame.uDir;
      const aheadV = uvToSurface(frame, u, v + 0.1);
      const vRaw = sub(aheadV.point, s.point);
      const sV = norm(sub(vRaw, scale(s.normal, dot(vRaw, s.normal)))) ?? frame.vDir;
      return { point: s.point, normal: s.normal, uDir: sU, vDir: sV };
    };
    const glyphMeshes = buildConformalCurvedGlyphMeshes(regions, analyticSample, lo, hi, maxEdge);
    return conformalGlyphMeshesToBufferGeometry(glyphMeshes);
  }

  const shouldSubdivide = (isCurvedShape && wrapMode !== 'flat') || isViewMultiFace;
  const offHiFrame =
    wrapMode === 'view' && viewFrame && isCurvedShape && frame.kind !== 'mesh' && !frame.bodyMesh
      ? offsetFrameRadius(frame, hiBase)
      : null;
  const offLoFrame =
    wrapMode === 'view' && viewFrame && isCurvedShape && frame.kind !== 'mesh' && !frame.bodyMesh
      ? offsetFrameRadius(frame, loBase)
      : null;

  for (const region of regions) {
    if (region.uv.length < 3) continue;
    const outerRing = shouldSubdivide ? subdivideClosedRing(region.uv, 0.9) : region.uv;
    const holeRings = shouldSubdivide
      ? region.holes.map((h) => subdivideClosedRing(h, 0.9))
      : region.holes;
    const outerV2 = outerRing.map(([u, v]) => new THREE.Vector2(u, v));
    const holesV2 = holeRings.map((hole) => hole.map(([u, v]) => new THREE.Vector2(u, v)));
    const faces = THREE.ShapeUtils.triangulateShape(outerV2, holesV2);
    const allPts: Uv[] = [...outerRing, ...holeRings.flat()];
    if (allPts.length < 3 || faces.length === 0) continue;

    const baseOffset = positions.length / 3;

    if (wrapMode === 'view' && viewFrame) {
      const projDir = scale(viewFrame.normal, -1);
      const loPts: Vec3[] = [];
      const hiPts: Vec3[] = [];
      for (const [u, v] of allPts) {
        const rayPt = add(viewFrame.origin, add(scale(viewFrame.uDir, u), scale(viewFrame.vDir, v)));
        const baseHit = frame.bodyMesh
          ? raycastBodySurfaceMesh(frame.bodyMesh, rayPt, projDir, viewFrame.origin, viewFrame.normal)
          : raycastSurfaceFrame(frame, rayPt, projDir, viewFrame.origin);
        const hiHit = offHiFrame ? raycastSurfaceFrame(offHiFrame, rayPt, projDir, viewFrame.origin) : null;
        const loHit = offLoFrame ? raycastSurfaceFrame(offLoFrame, rayPt, projDir, viewFrame.origin) : null;
        const baseP = baseHit ? baseHit.point : rayPt;
        loPts.push(loHit ? loHit.point : add(baseP, scale(viewFrame.normal, loBase)));
        hiPts.push(hiHit ? hiHit.point : add(baseP, scale(viewFrame.normal, hiBase)));
      }
      for (const p of loPts) positions.push(p[0], p[1], p[2]);
      for (const p of hiPts) positions.push(p[0], p[1], p[2]);
    } else if (wrapMode === 'flat' && isCurvedShape) {
      // Wrapped default: each glyph sits on its local tangent plane at centroid (cu, cv), with sagitta into curve
      let minU = Infinity;
      let maxU = -Infinity;
      let minV = Infinity;
      let maxV = -Infinity;
      for (const [u, v] of region.uv) {
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      const cu = (minU + maxU) * 0.5;
      const cv = (minV + maxV) * 0.5;
      const halfSpan = Math.max(maxU - minU, maxV - minV) * 0.5;
      const sagitta =
        frame.kind === 'cylinder' || frame.kind === 'sphere'
          ? Math.min(
              frame.radius * 0.85,
              Math.max(
                0.35,
                frame.radius - Math.sqrt(Math.max(0, frame.radius * frame.radius - halfSpan * halfSpan)) + 0.25,
              ),
            )
          : Math.max(0.35, Math.min(3, halfSpan * 0.25));
      const at = uvToSurface(frame, cu, cv);
      const ahead = uvToSurface(frame, cu + 0.1, cv);
      const xRaw = sub(ahead.point, at.point);
      const xAxis = norm(sub(xRaw, scale(at.normal, dot(xRaw, at.normal)))) ?? frame.uDir;
      const yAxis = norm(cross(at.normal, xAxis)) ?? frame.vDir;
      const lo = depth >= 0 ? -sagitta : depth;
      const hi = depth >= 0 ? Math.max(depth, 0.05) : sagitta;
      const basePts = allPts.map(([u, v]) =>
        add(at.point, add(scale(xAxis, u - cu), scale(yAxis, v - cv))),
      );
      for (const p of basePts) {
        positions.push(
          p[0] + at.normal[0] * lo,
          p[1] + at.normal[1] * lo,
          p[2] + at.normal[2] * lo,
        );
      }
      for (const p of basePts) {
        positions.push(
          p[0] + at.normal[0] * hi,
          p[1] + at.normal[1] * hi,
          p[2] + at.normal[2] * hi,
        );
      }
    } else {
      const effectiveMode: SolidWrapMode =
        usesBodySurfaceWrap(frame, wrapMode) && frame.kind === 'plane' ? 'plane' : wrapMode;
      const mapped = allPts.map(([u, v]) => uvToMappedSurface(frame, u, v, effectiveMode, viewFrame));
      for (const { point, normal } of mapped) {
        positions.push(
          point[0] + normal[0] * loBase,
          point[1] + normal[1] * loBase,
          point[2] + normal[2] * loBase,
        );
      }
      for (const { point, normal } of mapped) {
        positions.push(
          point[0] + normal[0] * hiBase,
          point[1] + normal[1] * hiBase,
          point[2] + normal[2] * hiBase,
        );
      }
    }

    const n = allPts.length;
    for (const [a, b, c] of faces) {
      indices.push(baseOffset + n + a, baseOffset + n + b, baseOffset + n + c);
      indices.push(baseOffset + c, baseOffset + b, baseOffset + a);
    }

    let ringStart = 0;
    const rings = [outerRing, ...holeRings];
    for (const ring of rings) {
      const len = ring.length;
      for (let i = 0; i < len; i += 1) {
        const i0 = baseOffset + ringStart + i;
        const i1 = baseOffset + ringStart + ((i + 1) % len);
        const t0 = i0 + n;
        const t1 = i1 + n;
        indices.push(i0, i1, t1, i0, t1, t0);
      }
      ringStart += len;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  const crisp = geom.toNonIndexed();
  geom.dispose();
  crisp.computeVertexNormals();
  return crisp;
}
