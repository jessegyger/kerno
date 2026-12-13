import * as THREE from 'three';

/** A sketch plane that is not the world-origin datum. UV is measured from `origin`. */
export interface SketchPlacement {
  origin: [number, number, number];
  x: [number, number, number];
  y: [number, number, number];
  normal: [number, number, number];
}

export type DatumPlane = 'xy' | 'xz' | 'yz';
/** Origin datum. The same union as DatumPlane, kept off the sketch store. */
export type PlaneId = DatumPlane;

const WORLD_AXES: { plane: DatumPlane; axis: THREE.Vector3 }[] = [
  { plane: 'yz', axis: new THREE.Vector3(1, 0, 0) },
  { plane: 'yz', axis: new THREE.Vector3(-1, 0, 0) },
  { plane: 'xz', axis: new THREE.Vector3(0, 1, 0) },
  { plane: 'xz', axis: new THREE.Vector3(0, -1, 0) },
  { plane: 'xy', axis: new THREE.Vector3(0, 0, 1) },
  { plane: 'xy', axis: new THREE.Vector3(0, 0, -1) },
];

/** Which origin datum a view-cube face belongs to. */
export function datumForNormal(normal: { x: number; y: number; z: number }): DatumPlane {
  const ax = Math.abs(normal.x);
  const ay = Math.abs(normal.y);
  const az = Math.abs(normal.z);
  if (az >= ax && az >= ay) return 'xy';
  if (ay >= ax) return 'xz';
  return 'yz';
}

/**
 * Project the world origin (0, 0, 0) orthogonally onto the plane passing through
 * `pointOnPlane` with normal `normal`. Used so sketches placed on a solid face
 * keep the world origin (projected onto that face) instead of the click point.
 */
export function projectWorldOriginToPlane(
  pointOnPlane: [number, number, number],
  normal: [number, number, number],
): [number, number, number] {
  const len = Math.hypot(normal[0], normal[1], normal[2]);
  if (len < 1e-12) return [pointOnPlane[0], pointOnPlane[1], pointOnPlane[2]];
  const nx = normal[0] / len;
  const ny = normal[1] / len;
  const nz = normal[2] / len;
  const d = pointOnPlane[0] * nx + pointOnPlane[1] * ny + pointOnPlane[2] * nz;
  return [nx * d, ny * d, nz * d];
}

/**
 * Sketch frame on a solid face.
 * Only a face that is already on a world axis (under about half a degree) snaps to that axis,
 * so a top face stays a true XY plane. A drafted or angled face keeps its own normal.
 */
export function placementOnFace(
  origin: [number, number, number],
  normal: [number, number, number],
): { plane: DatumPlane; placement: SketchPlacement } {
  const n0 = new THREE.Vector3(...normal);
  if (n0.lengthSq() < 1e-12) n0.set(0, 0, 1);
  n0.normalize();
  let best = -2;
  let snapped = n0.clone();
  let plane: DatumPlane = 'xy';
  for (const item of WORLD_AXES) {
    const dot = n0.dot(item.axis);
    if (dot > best) {
      best = dot;
      snapped = item.axis.clone();
      plane = item.plane;
    }
  }
  const n = best >= 0.99995 ? snapped : n0;
  const rawUp = Math.abs(n.z) > 0.92 ? new THREE.Vector3(0, n.z >= 0 ? 1 : -1, 0) : new THREE.Vector3(0, 0, 1);
  const up = rawUp.clone().addScaledVector(n, -rawUp.dot(n));
  if (up.lengthSq() < 1e-8) up.set(1, 0, 0);
  up.normalize();
  const x = new THREE.Vector3().crossVectors(up, n).normalize();
  const y = new THREE.Vector3().crossVectors(n, x).normalize();
  return {
    plane,
    placement: {
      origin: [origin[0], origin[1], origin[2]],
      x: [x.x, x.y, x.z],
      y: [y.x, y.y, y.z],
      normal: [n.x, n.y, n.z],
    },
  };
}

export function samePlacement(
  a: SketchPlacement | null | undefined,
  b: SketchPlacement | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const near = (p: [number, number, number], q: [number, number, number]) =>
    Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-3;
  const dot = a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2];
  return near(a.origin, b.origin) && dot > 0.999;
}

/** Same geometric plane: parallel normals, and the origins sit on that plane. Click points may differ. */
export function coplanarPlacement(
  a: SketchPlacement | null | undefined,
  b: SketchPlacement | null | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const dot = a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2];
  if (dot < 0.999) return false;
  const along =
    (b.origin[0] - a.origin[0]) * a.normal[0] +
    (b.origin[1] - a.origin[1]) * a.normal[1] +
    (b.origin[2] - a.origin[2]) * a.normal[2];
  return Math.abs(along) < 0.05;
}

/**
 * Sync a sketch's placement onto an updated construction plane frame.
 * When the plane normal stays parallel (including anti-parallel, e.g. flipped Fusion sketch frames),
 * preserve the sketch's UV axes and normal and only shift the origin onto the plane.
 */
export function syncPlacementToPlane(
  prev: SketchPlacement | undefined,
  prevPlane: DatumPlane,
  origin: [number, number, number],
  direction: [number, number, number],
): { plane: DatumPlane; placement: SketchPlacement; changed: boolean } {
  if (prev) {
    const dot =
      prev.normal[0] * direction[0] +
      prev.normal[1] * direction[1] +
      prev.normal[2] * direction[2];
    if (Math.abs(dot) > 0.999) {
      const delta =
        (origin[0] - prev.origin[0]) * direction[0] +
        (origin[1] - prev.origin[1]) * direction[1] +
        (origin[2] - prev.origin[2]) * direction[2];
      if (Math.abs(delta) <= 1e-9) {
        return { plane: prevPlane, placement: prev, changed: false };
      }
      return {
        plane: prevPlane,
        placement: {
          ...prev,
          origin: [
            prev.origin[0] + direction[0] * delta,
            prev.origin[1] + direction[1] * delta,
            prev.origin[2] + direction[2] * delta,
          ],
        },
        changed: true,
      };
    }
  }
  const built = placementOnFace(origin, direction);
  return { plane: built.plane, placement: built.placement, changed: true };
}

/** Group key for every sketch that lies on one geometric plane. */
export function coplanarKey(plane: string, placement: SketchPlacement | null): string {
  if (!placement) return `datum:${plane}`;
  const n = placement.normal;
  const offset = placement.origin[0] * n[0] + placement.origin[1] * n[1] + placement.origin[2] * n[2];
  return `${plane}|${n[0].toFixed(3)},${n[1].toFixed(3)},${n[2].toFixed(3)}|${offset.toFixed(2)}`;
}
