import * as THREE from 'three';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import type { PlaneId } from '../sketch/placement';
import { isPlanarFace } from '../viewport/facePullMesh';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { usePrintOrientationStore } from './printOrientationSession';

const ORIGIN_BOTTOM_NORMALS: Record<PlaneId, [number, number, number]> = {
  xy: [0, 0, -1],
  xz: [0, -1, 0],
  yz: [-1, 0, 0],
};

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

function originPlaneUnderPointer(host: ToolGestureHost): PlaneId | null {
  if (!host.originGroup || !host.originGroup.visible) return null;
  const hits = host.raycaster.intersectObjects(host.originGroup.children, true);
  for (const hit of hits) {
    let obj: THREE.Object3D | null = hit.object;
    while (obj) {
      const plane = (obj.userData?.originPlane ?? obj.userData?.originPlaneGroup) as PlaneId | undefined;
      if (plane === 'xy' || plane === 'xz' || plane === 'yz') return plane;
      obj = obj.parent;
    }
  }
  return null;
}

function matchingFaceHit(
  host: ToolGestureHost,
  targetBodyId: string | null,
): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  return (
    hits.find((hit) => {
      if (!solidFaceUserData(hit.object.userData)) return false;
      if (targetBodyId && hit.object.userData?.bodyId !== targetBodyId) return false;
      return isHitPlanarFace(hit, host);
    }) ?? null
  );
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = usePrintOrientationStore.getState();
  if (!store.active || event.shiftKey) return false;

  // When Origin planes are shown, let the user click an Origin plane (XY/XZ/YZ) to orient parts without flat faces.
  if (store.showOrigin) {
    const originPlane = originPlaneUnderPointer(host);
    if (originPlane) {
      store.pickOriginPlane(originPlane);
      return true;
    }
  }

  const faceHit = matchingFaceHit(host, store.targetBodyId);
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
    store.setHoveredOriginPlane(null);
    return false;
  }
  host.hoverFace?.(null);

  if (store.showOrigin) {
    const originPlane = originPlaneUnderPointer(host);
    if (originPlane) {
      store.setHoveredOriginPlane(originPlane);
      const previewBodyId =
        store.targetBodyId ?? (host.solids.length === 1 ? host.solids[0]?.bodyId ?? null : null);
      if (previewBodyId) {
        store.setHoveredFace({
          bodyId: previewBodyId,
          faceName: `${originPlane.toUpperCase()} Origin Plane`,
          origin: null,
          normal: ORIGIN_BOTTOM_NORMALS[originPlane],
        });
      }
      host.setCursor('pointer');
      return true;
    }
    store.setHoveredOriginPlane(null);
  }

  const faceHit = matchingFaceHit(host, store.targetBodyId);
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
