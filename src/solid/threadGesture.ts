import * as THREE from 'three';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { useThreadStore } from './threadSession';

function hitFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData)) ?? null;
}

function fallbackPointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useThreadStore.getState().active) return false;
  const hit = hitFace(host);
  if (hit) {
    const face = faceFromHit(hit);
    if (face) useThreadStore.getState().pickFace(face);
  }
  return true;
}

function pointerMove(_event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useThreadStore.getState().active) return false;
  const hit = hitFace(host);
  const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string; geomType?: string } | undefined;
  const key = ud?.pickToken || (ud?.bodyId && ud.faceName ? `${ud.bodyId}:${ud.faceName}` : null);
  host.hoverFace?.(hit ? key : null);
  const cylindrical = ud?.geomType === 'cylinder' || ud?.geomType === 'cone';
  host.setCursor(cylindrical ? 'pointer' : hit ? 'not-allowed' : '');
  return true;
}

export const threadGesture: ToolGesture = {
  fallbackPointerDown,
  pointerMove,
};
