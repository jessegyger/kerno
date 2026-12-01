import * as THREE from 'three';
import type { PickedFace } from '../session/selection';
import { marqueeSamples } from '../ui/ai/picker';
import { faceFromHit, solidFaceUserData } from './pointerMath';
import { setRaycasterFromCamera } from './planes';
import { intersectUnclipped } from './sectionMesh';

/** Faces under a marquee, sampled so a drag can select more than one face. */
export function facesInMarquee(
  box: { x0: number; y0: number; x1: number; y1: number },
  camera: THREE.Camera,
  viewWidth: number,
  viewHeight: number,
  objects: THREE.Object3D[],
  clipPlanes: readonly THREE.Plane[] | undefined,
): PickedFace[] {
  if (viewWidth < 1 || viewHeight < 1) return [];
  const raycaster = new THREE.Raycaster();
  const found: PickedFace[] = [];
  const seen = new Set<string>();
  for (const sample of marqueeSamples(box)) {
    const ndc = new THREE.Vector2((sample.x / viewWidth) * 2 - 1, -(sample.y / viewHeight) * 2 + 1);
    setRaycasterFromCamera(raycaster, ndc, camera);
    const hits = intersectUnclipped(raycaster, objects, clipPlanes, true);
    const hit = hits.find((item) => solidFaceUserData(item.object.userData));
    if (!hit) continue;
    const face = faceFromHit(hit);
    if (!face) continue;
    const key = `${face.bodyId}|${face.faceName}|${face.pickToken ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(face);
  }
  return found;
}
