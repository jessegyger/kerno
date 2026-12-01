import { regionSamples } from '../sketch/loops';
import { ExtrudeOperation } from './span';

/**
 * A sweep that enters a body is a cut. Anything else on an existing body is a join.
 * A face pulled into another body is a cut. A face pulled back into itself is a cut.
 * With no body yet, the result is a new one.
 */
export function inferExtrudeOperation(
  hasBody: boolean,
  facePull: boolean,
  signed: number,
  cutsMaterial: boolean,
): ExtrudeOperation {
  if (!hasBody) return 'new';
  if (facePull) {
    if (signed > 1e-6 && cutsMaterial) return 'cut';
    return signed < -1e-6 ? 'cut' : 'join';
  }
  return cutsMaterial ? 'cut' : 'join';
}

export interface SweepFace {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
}

export interface SweepBodyFace extends SweepFace {
  faceName?: string;
  pickToken?: string;
}

export interface SweepBody {
  bodyId?: string;
  faces: readonly SweepBodyFace[];
}

/** A face being dragged. Samples on its mesh decide whether the sweep meets another body. */
export interface FaceSweepTarget {
  bodyId: string;
  faceName?: string;
  pickToken?: string;
  origin: [number, number, number];
  normal: [number, number, number];
}

/**
 * True when the profile, swept `distance` along `normal`, passes through a solid.
 * The ray starts just off the sketch so merely sitting on a face is a join.
 */
export function sweepHitsSolid(
  faces: SweepFace[],
  origin: [number, number, number],
  xAxis: [number, number, number],
  yAxis: [number, number, number],
  normal: [number, number, number],
  loops: { uv: [number, number][]; holes: [number, number][][] }[],
  distance: number,
): boolean {
  const reach = Math.abs(distance);
  if (reach < 1e-4 || faces.length === 0 || loops.length === 0) return false;
  const sign = distance < 0 ? -1 : 1;
  const dir: [number, number, number] = [normal[0] * sign, normal[1] * sign, normal[2] * sign];
  const start = Math.min(0.05, reach * 0.25);
  const maxT = reach - start + 0.05;
  for (const loop of loops) {
    for (const uv of regionSamples(loop.uv, loop.holes)) {
      const from = add(add(add(origin, scale(xAxis, uv[0])), scale(yAxis, uv[1])), scale(dir, start));
      // Already inside covers a short push that never reaches the far wall.
      if (insideSolid(faces, from) || rayHits(faces, from, dir, maxT)) return true;
    }
  }
  return false;
}

/**
 * True when a face, swept `distance` along its outward normal, enters a different body.
 * A pull back into the source body is not this case.
 */
export function faceSweepHitsOther(solids: readonly SweepBody[], faces: readonly FaceSweepTarget[], distance: number): boolean {
  if (distance < 1e-4 || faces.length === 0 || solids.length === 0) return false;
  const start = Math.min(0.05, distance * 0.25);
  // Require genuine penetration (> 0.05 mm) into the other body so pulling flush stays Join.
  const maxT = Math.max(0, distance - start - 0.05);
  if (maxT <= 1e-5) return false;
  for (const face of faces) {
    const dir = unit(face.normal);
    if (!dir) continue;
    const others = solids.filter((solid) => solid.bodyId && solid.bodyId !== face.bodyId).flatMap((solid) => solid.faces);
    if (others.length === 0) continue;
    const source = solids.find((solid) => solid.bodyId === face.bodyId);
    for (const sample of source ? faceSamples(source, face) : [face.origin]) {
      const from = add(sample, scale(dir, start));
      if (insideSolid(others, from) || rayHits(others, from, dir, maxT)) return true;
    }
  }
  return false;
}

function unit(v: [number, number, number]): [number, number, number] | null {
  const length = Math.hypot(v[0], v[1], v[2]);
  if (length < 1e-8) return null;
  return [v[0] / length, v[1] / length, v[2] / length];
}

function faceSamples(solid: SweepBody, face: FaceSweepTarget): [number, number, number][] {
  const samples: [number, number, number][] = [face.origin];
  for (const mesh of meshesOf(solid, face)) {
    const pos = mesh.positions;
    const idx = mesh.indices;
    const triangles = Math.floor(idx.length / 3);
    const step = Math.max(1, Math.ceil(triangles / 12));
    for (let triangle = 0; triangle < triangles; triangle += step) {
      const a = idx[triangle * 3];
      const b = idx[triangle * 3 + 1];
      const c = idx[triangle * 3 + 2];
      samples.push([
        (pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3,
        (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3,
        (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3,
      ]);
    }
  }
  return samples;
}

function meshesOf(solid: SweepBody, face: FaceSweepTarget): readonly SweepBodyFace[] {
  if (face.faceName) {
    const named = solid.faces.filter((item) => item.faceName === face.faceName);
    if (named.length > 0) return named;
  }
  if (face.pickToken) {
    const token = solid.faces.filter((item) => item.pickToken === face.pickToken);
    if (token.length > 0) return token;
  }
  let best: SweepBodyFace | null = null;
  let bestDist = Infinity;
  for (const mesh of solid.faces) {
    const center = centroidOf(mesh);
    if (!center) continue;
    const dist = Math.hypot(center[0] - face.origin[0], center[1] - face.origin[1], center[2] - face.origin[2]);
    if (dist < bestDist) {
      bestDist = dist;
      best = mesh;
    }
  }
  return best ? [best] : [];
}

function centroidOf(mesh: SweepBodyFace): [number, number, number] | null {
  const pos = mesh.positions;
  if (pos.length < 3) return null;
  let x = 0;
  let y = 0;
  let z = 0;
  let count = 0;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    x += pos[i];
    y += pos[i + 1];
    z += pos[i + 2];
    count += 1;
  }
  if (count === 0) return null;
  return [x / count, y / count, z / count];
}

function insideSolid(faces: readonly SweepFace[], point: [number, number, number]): boolean {
  const dir: [number, number, number] = [1, 0.001, 0.002];
  let hits = 0;
  for (const face of faces) {
    const pos = face.positions;
    const idx = face.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const t = rayTriangle(point, dir, pos, idx[i], idx[i + 1], idx[i + 2]);
      if (t != null && t > 1e-5) hits += 1;
    }
  }
  return hits % 2 === 1;
}

function add(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale(v: [number, number, number], k: number): [number, number, number] {
  return [v[0] * k, v[1] * k, v[2] * k];
}

function rayHits(
  faces: readonly SweepFace[],
  origin: [number, number, number],
  dir: [number, number, number],
  maxT: number,
): boolean {
  for (const face of faces) {
    const pos = face.positions;
    const idx = face.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const t = rayTriangle(origin, dir, pos, idx[i], idx[i + 1], idx[i + 2]);
      if (t != null && t > 1e-4 && t < maxT) return true;
    }
  }
  return false;
}

/** Möller–Trumbore. Returns the hit distance, or null. */
function rayTriangle(
  origin: [number, number, number],
  dir: [number, number, number],
  pos: ArrayLike<number>,
  ia: number,
  ib: number,
  ic: number,
): number | null {
  const ax = pos[ia * 3];
  const ay = pos[ia * 3 + 1];
  const az = pos[ia * 3 + 2];
  const bx = pos[ib * 3];
  const by = pos[ib * 3 + 1];
  const bz = pos[ib * 3 + 2];
  const cx = pos[ic * 3];
  const cy = pos[ic * 3 + 1];
  const cz = pos[ic * 3 + 2];
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const px = dir[1] * e2z - dir[2] * e2y;
  const py = dir[2] * e2x - dir[0] * e2z;
  const pz = dir[0] * e2y - dir[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-10) return null;
  const inv = 1 / det;
  const sx = origin[0] - ax;
  const sy = origin[1] - ay;
  const sz = origin[2] - az;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return null;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv;
  if (v < 0 || u + v > 1) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 ? t : null;
}
