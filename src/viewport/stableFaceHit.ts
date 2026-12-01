import * as THREE from 'three';
import { setRaycasterFromCamera } from './planes';
import { solidFaceUserData } from './pointerMath';
import { intersectUnclipped } from './sectionMesh';

/**
 * Face under the pointer. Nearby samples catch a small raised face when the
 * cursor is slightly off its center; among those hits we keep the frontmost
 * surface so a tiny boss wins over the larger plate behind it, and a pocket
 * floor wins when the ray goes through the hole.
 */
export function stableFaceHit(
  camera: THREE.Camera,
  clientX: number,
  clientY: number,
  rect: DOMRect,
  objects: THREE.Object3D[],
  clipPlanes: readonly THREE.Plane[] | undefined,
  accept?: (hit: THREE.Intersection) => boolean,
): THREE.Intersection | null {
  // Exact pixel under the cursor always wins when it hits a face — otherwise
  // ±2 px neighbor rays steal picks from thin 0.01–0.02 mm recessed logos/text
  // and give them to the surrounding top face!
  const centerHit = faceHitAt(camera, clientX, clientY, rect, objects, clipPlanes, accept);
  if (centerHit) return centerHit;

  const offsets: [number, number][] = [
    [2, 0],
    [-2, 0],
    [0, 2],
    [0, -2],
    [2, 2],
    [-2, 2],
    [2, -2],
    [-2, -2],
  ];
  let best: THREE.Intersection | null = null;
  for (const [dx, dy] of offsets) {
    const hit = faceHitAt(camera, clientX + dx, clientY + dy, rect, objects, clipPlanes, accept);
    if (!hit) continue;
    if (!best || hit.distance < best.distance - 1e-4) {
      best = hit;
    }
  }
  return best;
}

function faceHitAt(
  camera: THREE.Camera,
  clientX: number,
  clientY: number,
  rect: DOMRect,
  objects: THREE.Object3D[],
  clipPlanes: readonly THREE.Plane[] | undefined,
  accept?: (hit: THREE.Intersection) => boolean,
): THREE.Intersection | null {
  const mouse = new THREE.Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
  const raycaster = new THREE.Raycaster();
  setRaycasterFromCamera(raycaster, mouse, camera);
  return (
    intersectUnclipped(raycaster, objects, clipPlanes, true).find((hit) => {
      if (!solidFaceUserData(hit.object.userData)) return false;
      return accept ? accept(hit) : true;
    }) ?? null
  );
}
