import * as THREE from 'three';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { isPlanarFace } from '../viewport/facePullMesh';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { usePrintOrientationStore } from './printOrientationSession';

function isHitPlanarFace(hit: THREE.Intersection, host: ToolGestureHost): boolean {
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  const geomType = hit.object.userData?.geomType as string | undefined;
  if (geomType === 'plane') return true;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
  });
  if (!face) return geomType === 'plane' || geomType === undefined;
  return isPlanarFace(face as Parameters<typeof isPlanarFace>[0]);
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = usePrintOrientationStore.getState();
  if (!store.active || event.shiftKey) return false;

  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  const faceHit = hits.find((hit) => solidFaceUserData(hit.object.userData) && isHitPlanarFace(hit, host));
  if (faceHit) {
    const picked = faceFromHit(faceHit);
    if (picked) {
      const anchor: [number, number, number] = [faceHit.point.x, faceHit.point.y, faceHit.point.z];
      store.pickFace(picked.bodyId, anchor, picked.normal, picked.faceName);
      return true;
    }
  }
  return true;
}

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = usePrintOrientationStore.getState();
  if (!store.active) return false;
  if (event.shiftKey) {
    store.setHoveredFace(null);
    return false;
  }

  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  const faceHit = hits.find((hit) => solidFaceUserData(hit.object.userData) && isHitPlanarFace(hit, host));
  if (faceHit) {
    const picked = faceFromHit(faceHit);
    if (picked) {
      store.setHoveredFace({
        bodyId: picked.bodyId,
        faceName: picked.faceName,
        pickToken: picked.pickToken,
        origin: [faceHit.point.x, faceHit.point.y, faceHit.point.z],
        normal: picked.normal,
      });
      host.setCursor('pointer');
      return true;
    }
  }
  store.setHoveredFace(null);
  if (host.cursor() === 'pointer') {
    host.setCursor('');
  }
  return true;
}

export const printOrientationGesture: ToolGesture = {
  fallbackPointerDown,
  pointerMove,
};
