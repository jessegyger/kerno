import * as THREE from 'three';
import { loopAt, SketchLoop } from '../sketch/loops';
import { rayPointOnPlane, toPlaneUv } from './planes';

/** Screen distance at which a stroke is under the pointer. */
export const STROKE_PICK_PX = 10;

/**
 * When the cursor sits directly on a solid face, a nearby visible solid edge beats
 * that face within EDGE_OVER_FACE_PX (close to STROKE_PICK_PX so visible edges feel
 * just as easy to grab as in Fillet/Chamfer) while still rejecting edges behind the face.
 */
export const EDGE_OVER_FACE_PX = 8.5;

export function loopUnderPointer(
  raycaster: THREE.Raycaster,
  regions: SketchLoop[],
): { loop: SketchLoop; dist: number } | null {
  const groups = new Map<string, SketchLoop[]>();
  for (const loop of regions) {
    const place = loop.placement;
    const key = place ? `${loop.plane}|${place.origin.join(',')}|${place.normal.join(',')}` : loop.plane;
    const list = groups.get(key) ?? [];
    list.push(loop);
    groups.set(key, list);
  }
  let best: { loop: SketchLoop; dist: number } | null = null;
  for (const list of groups.values()) {
    const sample = list[0];
    const hit = rayPointOnPlane(raycaster, sample.plane, sample.placement);
    if (!hit) continue;
    const loop = loopAt(list, sample.plane, toPlaneUv(hit, sample.plane, sample.placement), sample.placement);
    if (!loop) continue;
    const dist = hit.distanceTo(raycaster.ray.origin);
    if (!best || dist < best.dist) best = { loop, dist };
  }
  return best;
}

/**
 * A point inside a region keeps that region, even when a stroke is within a few pixels.
 * The stroke wins only once the pointer has left every region.
 */
export function pickProfileTarget<T>(args: {
  region: { loop: SketchLoop; dist: number } | null;
  stroke: T | null;
  faceCloser: boolean;
  preferLoop: boolean;
}): { kind: 'region'; loop: SketchLoop } | { kind: 'stroke'; stroke: T } | null {
  if (args.region && (args.preferLoop || !args.faceCloser)) return { kind: 'region', loop: args.region.loop };
  if (args.stroke) return { kind: 'stroke', stroke: args.stroke };
  return null;
}

/**
 * Solid edge vs face priority under the cursor:
 * - No face directly under the cursor: full STROKE_PICK_PX applies.
 * - Face directly under the cursor: edge wins if the pointer is tight on it
 *   (<= EDGE_OVER_FACE_PX) AND either:
 *   1. the edge point is no deeper than the face at the cursor (convex/silhouette edges), OR
 *   2. the edge point lies on (or slightly in front of) the hovered face's tangent plane
 *      (concave inner pocket/slot/hole edges whose adjacent walls slope toward the camera).
 */
export function edgeAllowedOverFace(args: {
  edgeWorld: THREE.Vector3;
  edgeDistPx: number;
  cursorRay: THREE.Ray;
  centerFaceDistance: number | null;
  centerFacePoint?: THREE.Vector3 | null;
  centerFaceNormal?: THREE.Vector3 | null;
  edgeOverFacePx?: number;
  slack?: number;
}): boolean {
  if (args.centerFaceDistance == null) return true;
  if (args.edgeDistPx > (args.edgeOverFacePx ?? EDGE_OVER_FACE_PX)) return false;
  const slack = args.slack ?? 0.15;
  const along = new THREE.Vector3()
    .subVectors(args.edgeWorld, args.cursorRay.origin)
    .dot(args.cursorRay.direction);
  if (along <= args.centerFaceDistance + slack) return true;
  if (args.centerFacePoint && args.centerFaceNormal) {
    const delta = new THREE.Vector3().subVectors(args.edgeWorld, args.centerFacePoint);
    const signedDist = delta.dot(args.centerFaceNormal);
    const dist = delta.length();
    if (signedDist >= -slack && Math.abs(signedDist) <= Math.max(slack, dist * 0.25)) {
      return true;
    }
  }
  return false;
}

export function projectToScreen(point: THREE.Vector3, camera: THREE.Camera, width: number, height: number) {
  const n = point.clone().project(camera);
  return {
    x: (n.x * 0.5 + 0.5) * width,
    y: (-n.y * 0.5 + 0.5) * height,
    behind: n.z > 1,
  };
}

export function rayThroughPixel(camera: THREE.Camera, x: number, y: number, width: number, height: number): THREE.Raycaster {
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(new THREE.Vector2((x / width) * 2 - 1, -((y / height) * 2 - 1)), camera);
  return raycaster;
}
