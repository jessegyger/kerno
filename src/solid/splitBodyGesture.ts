import type * as THREE from 'three';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { useSplitBodyStore } from './splitBodySession';

function hitBodyId(host: ToolGestureHost): string | null {
  const group = host.splitBodyPickGroup ?? host.solidGroup;
  if (!group) return null;
  const hits = intersectUnclipped(host.raycaster, group.children, host.clipPlanes, true);
  for (const hit of hits) {
    const bodyId = hit.object.userData?.bodyId;
    if (typeof bodyId === 'string' && bodyId.length > 0) {
      return bodyId;
    }
  }
  return null;
}

function hitSolidFace(host: ToolGestureHost): { hit: THREE.Intersection; isPlanar: boolean } | null {
  const group = host.splitBodyPickGroup ?? host.solidGroup;
  if (!group) return null;
  const faceHits = intersectUnclipped(host.raycaster, group.children, host.clipPlanes, true);
  const faceHit = faceHits.find((h) => solidFaceUserData(h.object.userData)) ?? null;
  if (!faceHit) return null;
  const geomType = faceHit.object.userData?.geomType;
  return {
    hit: faceHit,
    isPlanar: geomType === 'plane' || geomType === undefined,
  };
}

function clearToolHovers() {
  const state = useSplitBodyStore.getState();
  state.setHoveredDatum(null);
  state.setHoveredFace(null);
  state.setHoveredSketchCurve(null);
  state.setHoveredConstructionId(null);
}

function hitConstructionPlane(host: ToolGestureHost): { id: string; origin?: [number, number, number]; normal?: [number, number, number] } | null {
  if (!host.constructionPlaneGroup) return null;
  const hits = host.raycaster.intersectObjects(host.constructionPlaneGroup.children, true);
  for (const hit of hits) {
    const id = hit.object.userData?.constructionPlaneId as string | undefined;
    if (id) {
      return {
        id,
        origin: hit.object.userData?.planeOrigin as [number, number, number] | undefined,
        normal: hit.object.userData?.planeNormal as [number, number, number] | undefined,
      };
    }
  }
  return null;
}

function claimPointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useSplitBodyStore.getState();
  if (!state.active) return false;

  if (state.pick === 'bodies') {
    const bodyId = hitBodyId(host);
    if (!bodyId) return false;
    state.toggleBodyPick(bodyId);
    return true;
  }

  // Step 2: Splitting Plane (construction plane or planar solid face)
  const cp = hitConstructionPlane(host);
  if (cp) {
    state.setTool({
      kind: 'constructionPlane',
      id: cp.id,
      ...(cp.origin ? { origin: cp.origin } : {}),
      ...(cp.normal ? { normal: cp.normal } : {}),
    });
    return true;
  }
  const target = hitSolidFace(host);
  if (!target) return false;

  if (!target.isPlanar) {
    state.setError('Select a planar face on a body as the splitting plane.');
    return true;
  }

  const picked = faceFromHit(target.hit);
  if (!picked) return false;
  const sigCenter = picked.ref?.signature?.centroid;
  const origin: [number, number, number] =
    sigCenter && (sigCenter[0] !== 0 || sigCenter[1] !== 0 || sigCenter[2] !== 0)
      ? [sigCenter[0], sigCenter[1], sigCenter[2]]
      : picked.origin;

  state.setTool({
    kind: 'face',
    body: picked.bodyId,
    faceName: picked.faceName,
    origin,
    normal: picked.normal,
    ...(picked.ref ? { faceRef: picked.ref } : {}),
  });
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useSplitBodyStore.getState();
  if (!state.active) return false;
  if (((event.buttons ?? 0) & 1) !== 0) return false;

  if (state.pick === 'bodies') {
    clearToolHovers();
    const bodyId = hitBodyId(host);
    state.setHoveredBody(bodyId);
    host.setCursor(bodyId ? 'pointer' : '');
    return true;
  }

  state.setHoveredBody(null);
  state.setHoveredDatum(null);
  state.setHoveredSketchCurve(null);

  const cp = hitConstructionPlane(host);
  if (cp) {
    state.setHoveredConstructionId(cp.id);
    state.setHoveredFace(null);
    host.setCursor('pointer');
    return true;
  }
  state.setHoveredConstructionId(null);

  const target = hitSolidFace(host);
  if (!target) {
    state.setHoveredFace(null);
    host.setCursor('');
    return true;
  }

  if (!target.isPlanar) {
    state.setHoveredFace(null);
    host.setCursor('not-allowed');
    return true;
  }

  const picked = faceFromHit(target.hit);
  if (picked) {
    const sigCenter = picked.ref?.signature?.centroid;
    const origin: [number, number, number] =
      sigCenter && (sigCenter[0] !== 0 || sigCenter[1] !== 0 || sigCenter[2] !== 0)
        ? [sigCenter[0], sigCenter[1], sigCenter[2]]
        : picked.origin;
    state.setHoveredFace({
      bodyId: picked.bodyId,
      faceName: picked.faceName,
      pickToken: picked.pickToken,
      origin,
      normal: picked.normal,
    });
    host.setCursor('pointer');
  } else {
    state.setHoveredFace(null);
    host.setCursor('');
  }
  return true;
}

function fallbackPointerDown(): boolean {
  return useSplitBodyStore.getState().active;
}

export const splitBodyGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
};
