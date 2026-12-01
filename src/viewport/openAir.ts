import * as THREE from 'three';

const PROBE = new THREE.Vector3(0.31, 0.73, 0.61).normalize();

/** Odd number of mesh hits means the point is inside the solid. */
export function pointInsideMeshes(point: THREE.Vector3, meshes: THREE.Object3D[]): boolean {
  if (meshes.length === 0) return false;
  const ray = new THREE.Raycaster(point, PROBE);
  const hits = ray.intersectObjects(meshes, false).filter((hit) => hit.distance > 1e-4);
  return hits.length % 2 === 1;
}

/**
 * Turn a triangle normal so it points out of the material, into open air.
 * A pocket wall's open side faces the void, which can be toward the body's center.
 */
export function normalIntoOpenAir(
  point: THREE.Vector3,
  geometric: THREE.Vector3,
  meshes: THREE.Object3D[],
): THREE.Vector3 {
  const normal = geometric.clone();
  if (normal.lengthSq() < 1e-12) return normal;
  normal.normalize();
  const step = 0.3;
  const forward = point.clone().addScaledVector(normal, step);
  const back = point.clone().addScaledVector(normal, -step);
  if (pointInsideMeshes(forward, meshes) && !pointInsideMeshes(back, meshes)) normal.negate();
  return normal;
}
