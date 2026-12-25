import * as THREE from 'three';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { faceCentroidFromPositions } from './moveSnap';
import { useDocumentStore } from '../core/commands/store';
import {
  mirrorFeatureIdForFace,
  useMirrorStore,
  type MirrorFaceSelection,
} from './mirrorSession';

function pickGroup(host: ToolGestureHost): THREE.Object3D | null {
  return host.mirrorPickGroup ?? host.solidGroup;
}

function hitBodyId(host: ToolGestureHost): string | null {
  const group = pickGroup(host);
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

function hitSolidFace(host: ToolGestureHost): THREE.Intersection | null {
  const group = pickGroup(host);
  if (!group) return null;
  const hits = intersectUnclipped(host.raycaster, group.children, host.clipPlanes, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData)) ?? null;
}

function extractMirrorFace(faceHit: THREE.Intersection): (MirrorFaceSelection & { isPlanar: boolean }) | null {
  const picked = faceFromHit(faceHit);
  if (!picked) return null;
  const ud = faceHit.object.userData as {
    geomType?: string;
    signature?: MirrorFaceSelection['signature'];
  };
  const mesh = faceHit.object as THREE.Mesh;
  const posAttr = mesh.geometry?.getAttribute?.('position');
  const posCentroid = posAttr?.array
    ? faceCentroidFromPositions(posAttr.array as ArrayLike<number>)
    : null;
  const at = ud?.signature?.centroid ?? posCentroid ?? picked.origin;
  const geomType = typeof ud?.geomType === 'string' ? ud.geomType : ud?.signature?.geomType;
  const isPlanar = geomType === 'plane';
  return {
    bodyId: picked.bodyId,
    faceName: picked.faceName,
    ...(picked.pickToken ? { pickToken: picked.pickToken } : {}),
    at: [at[0], at[1], at[2]],
    normal: picked.normal,
    ...(ud?.signature ? { signature: ud.signature } : {}),
    isPlanar,
  };
}

function hitConstructionPlaneId(host: ToolGestureHost): string | null {
  if (!host.constructionPlaneGroup) return null;
  const hits = host.raycaster.intersectObjects(host.constructionPlaneGroup.children, true);
  for (const hit of hits) {
    const id = hit.object.userData?.constructionPlaneId as string | undefined;
    if (id) return id;
  }
  return null;
}

function claimPointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useMirrorStore.getState();
  if (!state.active) return false;

  if (state.pick === 'objects') {
    if (state.type === 'features') {
      const faceHit = hitSolidFace(host);
      if (!faceHit) return false;
      const face = extractMirrorFace(faceHit);
      if (!face) return false;
      const doc = useDocumentStore.getState().document;
      const featureId = mirrorFeatureIdForFace(
        face.faceName,
        doc.features,
        doc.rollbackIndex,
        state.editingId,
      );
      if (!featureId) {
        state.setError('That face does not belong to a mirrorable feature.');
        return true;
      }
      state.toggleFeaturePick(featureId);
      return true;
    }
    if (state.type === 'bodies') {
      const bodyId = hitBodyId(host);
      if (!bodyId) return false;
      state.toggleBodyPick(bodyId);
      return true;
    }
    const faceHit = hitSolidFace(host);
    if (!faceHit) return false;
    const face = extractMirrorFace(faceHit);
    if (!face) return false;
    state.toggleFacePick(face);
    return true;
  }

  // Step 2: Mirror Plane — construction plane or planar solid face
  const cpId = hitConstructionPlaneId(host);
  if (cpId) {
    state.setPlane({ kind: 'construction', planeId: cpId });
    return true;
  }
  const faceHit = hitSolidFace(host);
  if (!faceHit) return false;
  const face = extractMirrorFace(faceHit);
  if (!face) return false;
  if (!face.isPlanar) {
    state.setError('Pick a planar face as the mirror plane.');
    return true;
  }
  state.setPlane({
    kind: 'face',
    body: face.bodyId,
    faceName: face.faceName,
    ...(face.pickToken ? { pickToken: face.pickToken } : {}),
    at: face.at,
    normal: face.normal,
    ...(face.signature ? { signature: face.signature } : {}),
  });
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useMirrorStore.getState();
  if (!state.active) return false;
  if (((event.buttons ?? 0) & 1) !== 0) return false;

  if (state.pick === 'objects') {
    state.setHoveredConstructionId(null);
    if (state.type === 'features') {
      state.setHoveredBody(null);
      state.setHoveredFace(null);
      const faceHit = hitSolidFace(host);
      const face = faceHit ? extractMirrorFace(faceHit) : null;
      const doc = useDocumentStore.getState().document;
      const featureId = face
        ? mirrorFeatureIdForFace(face.faceName, doc.features, doc.rollbackIndex, state.editingId)
        : null;
      state.setHoveredFeature(featureId);
      host.setCursor(featureId ? 'pointer' : '');
      return true;
    }
    state.setHoveredFeature(null);
    if (state.type === 'bodies') {
      const bodyId = hitBodyId(host);
      state.setHoveredFace(null);
      state.setHoveredBody(bodyId);
      host.setCursor(bodyId ? 'pointer' : '');
      return true;
    }
    const faceHit = hitSolidFace(host);
    const face = faceHit ? extractMirrorFace(faceHit) : null;
    state.setHoveredBody(null);
    state.setHoveredFace(
      face
        ? {
            bodyId: face.bodyId,
            faceName: face.faceName,
            ...(face.pickToken ? { pickToken: face.pickToken } : {}),
            at: face.at,
          }
        : null,
    );
    host.setCursor(face ? 'pointer' : '');
    return true;
  }

  // Step 2: Mirror Plane hover (construction planes or planar faces)
  state.setHoveredBody(null);
  state.setHoveredFeature(null);
  const cpId = hitConstructionPlaneId(host);
  if (cpId) {
    state.setHoveredConstructionId(cpId);
    state.setHoveredFace(null);
    host.setCursor('pointer');
    return true;
  }
  state.setHoveredConstructionId(null);
  const faceHit = hitSolidFace(host);
  const face = faceHit ? extractMirrorFace(faceHit) : null;
  if (face && face.isPlanar) {
    state.setHoveredFace({
      bodyId: face.bodyId,
      faceName: face.faceName,
      ...(face.pickToken ? { pickToken: face.pickToken } : {}),
      at: face.at,
    });
    host.setCursor('pointer');
  } else {
    state.setHoveredFace(null);
    host.setCursor('');
  }
  return true;
}

function fallbackPointerDown(): boolean {
  return useMirrorStore.getState().active;
}

export const mirrorGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
};
