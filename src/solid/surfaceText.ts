/**
 * Wrap / project 2D sketch text onto any solid face (planar, cylindrical, spherical, or general curved).
 * Fits exact analytic frames (plane, cylinder of any radius, sphere of any radius) directly from
 * tessellated positions + normals, and falls back to geodesic arc-length walking on general curved meshes.
 */
import * as THREE from 'three';
import { classifyTextContours, type SketchText } from '../sketch/text';
import type { Uv } from '../sketch/snaps';

export type Vec3 = [number, number, number];

export type SolidWrapMode = 'curved' | 'view' | 'flat';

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
    };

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

function tangentBasisAlignedToUp(n: Vec3, preferUp: Vec3 | null): { uDir: Vec3; vDir: Vec3 } {
  if (preferUp) {
    const uCand = norm(cross(preferUp, n));
    if (uCand) {
      const vCand = norm(cross(n, uCand));
      if (vCand) return { uDir: uCand, vDir: vCand };
    }
  }
  return tangentBasisFromNormal(n);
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
  const { uDir, vDir } = tangentBasisAlignedToUp(nAtOrigin, preferUp ?? cam?.vDir ?? null);
  return {
    ...frame,
    origin,
    uDir,
    vDir,
  };
}

export function surfaceFrameFromFace(face: SurfaceFaceLike, seedWorld: Vec3): SurfaceTextFrame {
  // 1. Planar face
  const planarNormal = isFacePlanar(face);
  if (planarNormal) {
    const { uDir, vDir } = tangentBasisFromNormal(planarNormal);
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
      // Keep text upright when cylinder axis has a vertical component; otherwise use right-handed tangent
      const axisFlip = axis[2] < -0.5 ? -1 : 1;
      const vDir: Vec3 = scale(axis, axisFlip);
      const nAtOrigin = scale(rDir, outward);
      const uDir = norm(cross(vDir, nAtOrigin)) ?? [1, 0, 0];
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
    const cam = readActiveCameraViewBasis();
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
        ({ uDir, vDir } = tangentBasisAlignedToUp(nAtOrigin, cam.vDir));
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
  const { uDir, vDir } = tangentBasisFromNormal(normal);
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
    const sign = dot(tangentPlus, frame.uDir) >= 0 ? 1 : -1;
    const theta = (sign * u) / frame.radius;
    const rRot = rotateAround(r0, frame.axis, theta);
    const along = along0 + v * dot(frame.vDir, frame.axis);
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
    const sign = dot(tangentPlus, frame.uDir) >= 0 ? 1 : -1;
    const cosT = Math.max(-1, Math.min(1, dot(r0, r)));
    const sinT = dot(cross(r0, r), frame.axis);
    const theta = Math.atan2(sinT, cosT);
    let u = sign * theta * frame.radius;
    if (refUv) {
      const circ = 2 * Math.PI * frame.radius;
      while (u - refUv[0] > circ * 0.5) u -= circ;
      while (refUv[0] - u > circ * 0.5) u += circ;
    }
    const v = (along - along0) * (dot(frame.vDir, frame.axis) >= 0 ? 1 : -1);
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
): { point: Vec3; normal: Vec3; depthDir: Vec3 } {
  if (wrapMode === 'view' && viewFrame) {
    const rayPt = add(viewFrame.origin, add(scale(viewFrame.uDir, u), scale(viewFrame.vDir, v)));
    const projDir = scale(viewFrame.normal, -1);
    const hit = raycastSurfaceFrame(frame, rayPt, projDir, viewFrame.origin);
    if (hit) {
      return { point: hit.point, normal: hit.normal, depthDir: viewFrame.normal };
    }
    return { point: rayPt, normal: viewFrame.normal, depthDir: viewFrame.normal };
  }
  // Both 'flat' (Wrapped) and 'curved' (Curved Letters) follow the curved surface frame!
  const surf = uvToSurface(frame, u, v);
  return { ...surf, depthDir: surf.normal };
}

export function worldToMappedUv(
  frame: SurfaceTextFrame,
  pt: Vec3,
  wrapMode: SolidWrapMode = 'flat',
  viewFrame?: ViewPlaneFrame | null,
  refUv?: Uv,
): Uv {
  if (wrapMode === 'view' && viewFrame) {
    const rel = sub(pt, viewFrame.origin);
    return [dot(rel, viewFrame.uDir), dot(rel, viewFrame.vDir)];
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

/**
 * Build a fast 60fps 3D extruded mesh preview of text mapped onto `frame`.
 * - `'flat'` (Wrapped default): fast flat-topped glyphs extruded along each letter's local surface normal.
 * - `'curved'` (Curved Letters): subdivides strokes and bends every letter & top face to match the curve.
 * - `'view'` (Projected): straight ray-projection from `viewFrame` onto the curved surface & offset shell.
 */
export function buildSurfaceTextPreviewGeometry(
  frame: SurfaceTextFrame,
  text: SketchText,
  depth: number,
  options?: { wrapMode?: SolidWrapMode; viewFrame?: ViewPlaneFrame | null },
): THREE.BufferGeometry {
  const wrapMode = options?.wrapMode ?? 'flat';
  const viewFrame = options?.viewFrame ?? null;
  const regions = classifyTextContours(text.contours);
  const positions: number[] = [];
  const indices: number[] = [];

  const loBase = depth >= 0 ? -0.04 : depth;
  const hiBase = depth >= 0 ? Math.max(depth, 0.05) : 0.04;
  const isCurvedShape = frame.kind !== 'plane';
  const shouldSubdivide = isCurvedShape && wrapMode !== 'flat';
  const offHiFrame =
    wrapMode === 'view' && viewFrame && isCurvedShape && frame.kind !== 'mesh'
      ? offsetFrameRadius(frame, hiBase)
      : null;
  const offLoFrame =
    wrapMode === 'view' && viewFrame && isCurvedShape && frame.kind !== 'mesh'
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
        const baseHit = raycastSurfaceFrame(frame, rayPt, projDir, viewFrame.origin);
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
      const mapped = allPts.map(([u, v]) => uvToMappedSurface(frame, u, v, wrapMode, viewFrame));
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
