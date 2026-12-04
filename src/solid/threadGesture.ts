import * as THREE from 'three';
import { useKernelStore } from '../kernel/client';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { useThreadStore } from './threadSession';

function hitFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData)) ?? null;
}

function hitIsCylindrical(hit: THREE.Intersection | null): boolean {
  if (!hit) return false;
  const ud = hit.object.userData as {
    geomType?: string;
    pickToken?: string;
    faceName?: string;
    bodyId?: string;
  };
  if (ud.geomType === 'cylinder' || ud.geomType === 'cone') return true;
  const solid = useKernelStore.getState().solids.find((s) => s.bodyId === ud.bodyId);
  const mesh = solid?.faces.find(
    (f) =>
      (ud.pickToken && f.pickToken === ud.pickToken) ||
      (ud.faceName && f.faceName === ud.faceName),
  );
  return mesh?.geomType === 'cylinder' || mesh?.geomType === 'cone';
}

function fallbackPointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useThreadStore.getState().active) return false;
  const hit = hitFace(host);
  if (!hit) {
    useThreadStore.setState({ error: 'Select a cylindrical face.' });
    return true;
  }
  if (!hitIsCylindrical(hit)) {
    useThreadStore.setState({ error: 'Select a cylindrical face.' });
    host.hoverFace?.(null);
    return true;
  }
  const face = faceFromHit(hit);
  if (face) useThreadStore.getState().pickFace(face);
  return true;
}

function pointerMove(_event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useThreadStore.getState().active) return false;
  const hit = hitFace(host);
  const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string } | undefined;
  const cylindrical = hitIsCylindrical(hit);
  const key =
    cylindrical && ud
      ? ud.pickToken || (ud.bodyId && ud.faceName ? `${ud.bodyId}:${ud.faceName}` : null)
      : null;
  host.hoverFace?.(key);
  host.setCursor(cylindrical ? 'pointer' : hit ? 'not-allowed' : '');
  return true;
}

export const threadGesture: ToolGesture = {
  fallbackPointerDown,
  pointerMove,
};
