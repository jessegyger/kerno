import * as THREE from 'three';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { isPlanarFace } from '../viewport/facePullMesh';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { useStressAnalysisStore, type PickedStressFace } from './stressSession';

function hitSolidFace(host: ToolGestureHost): THREE.Intersection | null {
  host.solidGroup.updateMatrixWorld(true);
  const hits = host.raycaster.intersectObjects(host.solidGroup.children, true);
  for (const hit of hits) {
    if (solidFaceUserData(hit.object.userData)) return hit;
  }
  return null;
}

function pickedFromHit(hit: THREE.Intersection, host: ToolGestureHost): PickedStressFace | null {
  if (!solidFaceUserData(hit.object.userData)) return null;
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  if (!bodyId || !faceName) return null;
  const picked = faceFromHit(hit);
  if (!picked) return null;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
  });

  // Compute true face centroid for accurate load arrow placement
  let cx = hit.point.x;
  let cy = hit.point.y;
  let cz = hit.point.z;
  if (face && face.positions.length >= 3) {
    let sx = 0;
    let sy = 0;
    let sz = 0;
    const n = face.positions.length / 3;
    for (let i = 0; i < face.positions.length; i += 3) {
      sx += face.positions[i]!;
      sy += face.positions[i + 1]!;
      sz += face.positions[i + 2]!;
    }
    cx = sx / n;
    cy = sy / n;
    cz = sz / n;
  }

  return {
    bodyId,
    faceName,
    ...(pickToken ? { pickToken } : {}),
    centroid: [cx, cy, cz],
    normal: [picked.normal[0], picked.normal[1], picked.normal[2]],
  };
}

function isHitPlanar(hit: THREE.Intersection, host: ToolGestureHost): boolean {
  if (!solidFaceUserData(hit.object.userData)) return false;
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

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useStressAnalysisStore.getState();
  if (!store.active || event.shiftKey) return false;
  if (event.buttons !== undefined && (event.buttons & 1) === 0) return false;
  // Don't hijack face clicks while inspecting solved results (user can orbit freely or click Edit)
  if (store.result && store.mode !== 'buildPlate') return false;

  const hit = hitSolidFace(host);
  if (!hit) return false;

  if (store.mode === 'buildPlate') {
    if (!isHitPlanar(hit, host)) return false;
    const picked = pickedFromHit(hit, host);
    if (!picked) return false;
    store.setBuildPlateFromFace(picked.normal);
    return true;
  }

  const picked = pickedFromHit(hit, host);
  if (!picked) return false;
  if (store.mode === 'fixed') {
    store.toggleFixedFace(picked);
  } else {
    store.toggleLoadFace(picked);
  }
  return true;
}

function claimPointerMove(_event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useStressAnalysisStore.getState();
  if (!store.active) return false;
  if (store.result && store.mode !== 'buildPlate') {
    if (store.hoveredFace) store.setHoveredFace(null);
    return false;
  }

  const hit = hitSolidFace(host);
  if (!hit) {
    if (store.hoveredFace) store.setHoveredFace(null);
    host.setCursor('default');
    return false;
  }
  if (store.mode === 'buildPlate' && !isHitPlanar(hit, host)) {
    if (store.hoveredFace) store.setHoveredFace(null);
    host.setCursor('default');
    return false;
  }
  const picked = pickedFromHit(hit, host);
  store.setHoveredFace(picked);
  host.setCursor(picked ? 'pointer' : 'default');
  return Boolean(picked);
}

export const stressGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
};
