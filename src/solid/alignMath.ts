/**
 * Pure 3D rigid-body alignment math for Modify -> Align (Fusion 360 style).
 *
 * Computes the exact rigid transform (rotation + translation about `from.origin`)
 * that aligns a `From` geometry frame (planar face, cylindrical axis, edge, or
 * corner vertex) onto a `To` geometry frame, with optional `flip` (180° normal
 * inversion) and `angleDeg` (spin about the aligned normal/axis), and decomposes
 * the rotation into exact ZYX Euler angles matching `adapter.transformBody`.
 */
import * as THREE from 'three';

export type Vec3 = [number, number, number];

export type AlignEntityKind = 'face' | 'cylinder' | 'edge' | 'vertex';

export interface AlignPick {
  kind: AlignEntityKind;
  bodyId: string;
  label: string;
  /** World-space anchor point (face centroid, cylinder axis point, edge midpoint, or vertex). */
  origin: Vec3;
  /** Primary alignment axis (face outward normal, cylinder axis, or edge direction). Undefined for vertex. */
  axis?: Vec3;
  /** Secondary in-plane reference axis (for stable twist orientation). */
  refX?: Vec3;
  faceName?: string;
  pickToken?: string;
  edgeName?: string;
  /** Optional boundary corners & edge midpoints on a hovered planar face (for Fusion-style snap markers). */
  faceSnapPoints?: { corners: Vec3[]; midpoints: Vec3[] };
}

export interface AlignTransform {
  bodyId: string;
  pivot: Vec3;
  tx: number;
  ty: number;
  tz: number;
  rxDeg: number;
  ryDeg: number;
  rzDeg: number;
  matrix: THREE.Matrix4;
}

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

function normalizedVec(v: Vec3 | undefined): THREE.Vector3 | null {
  if (!v) return null;
  const vec = new THREE.Vector3(v[0], v[1], v[2]);
  const len = vec.length();
  if (len < 1e-8) return null;
  return vec.divideScalar(len);
}

function cleanZero(n: number): number {
  return Math.abs(n) < 1e-6 ? 0 : Math.round(n * 1e6) / 1e6;
}

/**
 * Computes the minimal rotation quaternion mapping `fromAxis` onto `targetAxis`,
 * handling the 180° antiparallel edge case cleanly using an orthogonal reference axis.
 */
function rotationBetweenAxes(
  fromAxis: THREE.Vector3,
  targetAxis: THREE.Vector3,
  fallbackPerp?: THREE.Vector3 | null,
): THREE.Quaternion {
  const dot = Math.max(-1, Math.min(1, fromAxis.dot(targetAxis)));
  if (dot > 1 - 1e-7) return new THREE.Quaternion();
  if (dot < -1 + 1e-7) {
    // 180° flip: choose a stable axis perpendicular to `fromAxis`.
    let perp = fallbackPerp ? fallbackPerp.clone() : null;
    if (perp) {
      perp.addScaledVector(fromAxis, -perp.dot(fromAxis));
      if (perp.lengthSq() < 1e-6) perp = null;
    }
    if (!perp) {
      const helper = Math.abs(fromAxis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      perp = new THREE.Vector3().crossVectors(fromAxis, helper);
    }
    perp.normalize();
    return new THREE.Quaternion().setFromAxisAngle(perp, Math.PI);
  }
  return new THREE.Quaternion().setFromUnitVectors(fromAxis, targetAxis);
}

/**
 * Computes the Fusion 360 Align rigid transform moving `from.bodyId` onto `to`.
 *
 * - Face -> Face: aligns `from.axis` to `-to.axis` by default (mating flush face-to-face);
 *   `flip: true` aligns `from.axis` to `+to.axis` (coplanar same-side).
 * - Cylinder -> Cylinder / Face / Edge: aligns axes coaxially (`flip` reverses direction).
 * - Edge -> Edge: aligns edge directions (`flip` reverses direction).
 * - Vertex -> Vertex (or any pick without an axis): pure translation placing `from.origin` on `to.origin`.
 * - `angleDeg`: rotates the aligned body about `targetAxis` (at `to.origin`), matching Fusion's Angle button.
 */
export function computeAlignTransform(
  from: AlignPick,
  to: AlignPick,
  opts: { flip?: boolean; angleDeg?: number } = {},
): AlignTransform {
  const fromOrig = new THREE.Vector3(...from.origin);
  const toOrig = new THREE.Vector3(...to.origin);
  const fromAxis = normalizedVec(from.axis);
  const toAxis = normalizedVec(to.axis);
  const flip = Boolean(opts.flip);
  const spinDeg = Number.isFinite(opts.angleDeg) ? (opts.angleDeg as number) : 0;

  let qRot = new THREE.Quaternion();
  if (fromAxis && toAxis) {
    // Match Fusion 360 Align: align `from.axis` to `+to.axis` by default (flush / coplanar,
    // no surprise 180° flip on Top -> Top), and clicking Flip inverts 180° to `-to.axis` (mated).
    const targetAxis = flip ? toAxis.clone().negate() : toAxis.clone();
    const fallbackPerp = normalizedVec(from.refX);
    qRot = rotationBetweenAxes(fromAxis, targetAxis, fallbackPerp);

    if (Math.abs(spinDeg) > 1e-6) {
      const qSpin = new THREE.Quaternion().setFromAxisAngle(targetAxis, spinDeg * DEG_TO_RAD);
      qRot.premultiply(qSpin);
    }
  } else if (Math.abs(spinDeg) > 1e-6 && (toAxis || fromAxis)) {
    const spinAxis = (toAxis ?? fromAxis)!;
    qRot.setFromAxisAngle(spinAxis, spinDeg * DEG_TO_RAD);
  }

  // Decompose into intrinsic ZYX Euler angles = extrinsic XYZ (Rx then Ry then Rz),
  // matching `SMLibKernelAdapter.transformBody` exactly!
  const rotMat = new THREE.Matrix4().makeRotationFromQuaternion(qRot);
  const euler = new THREE.Euler().setFromRotationMatrix(rotMat, 'ZYX');
  const rxDeg = cleanZero(euler.x * RAD_TO_DEG);
  const ryDeg = cleanZero(euler.y * RAD_TO_DEG);
  const rzDeg = cleanZero(euler.z * RAD_TO_DEG);

  const tx = cleanZero(toOrig.x - fromOrig.x);
  const ty = cleanZero(toOrig.y - fromOrig.y);
  const tz = cleanZero(toOrig.z - fromOrig.z);

  // Build exact composite matrix: T(tx,ty,tz) * T(pivot) * Rz * Ry * Rx * T(-pivot)
  const pivot = from.origin;
  const matrix = buildMoveMatrix({ pivot, tx, ty, tz, rxDeg, ryDeg, rzDeg });

  return {
    bodyId: from.bodyId,
    pivot,
    tx,
    ty,
    tz,
    rxDeg,
    ryDeg,
    rzDeg,
    matrix,
  };
}

/**
 * Builds the exact 4x4 matrix corresponding to `SMLibKernelAdapter.transformBody`:
 * rotate around world X, then Y, then Z at `pivot`, then translate by `(tx, ty, tz)`.
 */
export function buildMoveMatrix(params: {
  pivot: Vec3;
  tx: number;
  ty: number;
  tz: number;
  rxDeg: number;
  ryDeg: number;
  rzDeg: number;
}): THREE.Matrix4 {
  const { pivot, tx, ty, tz, rxDeg, ryDeg, rzDeg } = params;
  const tNeg = new THREE.Matrix4().makeTranslation(-pivot[0], -pivot[1], -pivot[2]);
  const rX = new THREE.Matrix4().makeRotationX(rxDeg * DEG_TO_RAD);
  const rY = new THREE.Matrix4().makeRotationY(ryDeg * DEG_TO_RAD);
  const rZ = new THREE.Matrix4().makeRotationZ(rzDeg * DEG_TO_RAD);
  const tPos = new THREE.Matrix4().makeTranslation(pivot[0] + tx, pivot[1] + ty, pivot[2] + tz);
  return new THREE.Matrix4()
    .copy(tPos)
    .multiply(rZ)
    .multiply(rY)
    .multiply(rX)
    .multiply(tNeg);
}
