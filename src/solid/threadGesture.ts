import * as THREE from 'three';
import { useKernelStore } from '../kernel/client';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { formatSketchMm } from '../sketch/snaps';
import { grabDragArrow } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { threadLengthArrowGeometry, useThreadStore } from './threadSession';

interface ThreadArrowDrag {
  arrow: ExtrudeArrow;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  startLength: number;
  maxLength: number;
  grabAlong: number | null;
}

let activeDrag: ThreadArrowDrag | null = null;

function hitFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  const state = useThreadStore.getState();
  // When pairing a mating shaft/hole (or in X-Ray see-through mode), raycast right through
  // outer walls so the user can pick a hidden coaxial cylindrical face inside a nut/housing!
  if (state.pickingMate && state.face) {
    const mateCylHit = hits.find((hit) => {
      if (!solidFaceUserData(hit.object.userData)) return false;
      const ud = hit.object.userData as { bodyId?: string };
      return ud.bodyId !== state.face!.bodyId && hitIsCylindrical(hit);
    });
    if (mateCylHit) return mateCylHit;
  }
  if (state.xray) {
    const cylHit = hits.find((hit) => solidFaceUserData(hit.object.userData) && hitIsCylindrical(hit));
    if (cylHit) return cylHit;
  }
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

function pointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useThreadStore.getState();
  if (!state.active) return false;

  const arrow = arrowUnderPointer(
    host.raycaster,
    host.threadArrows ?? [],
    host.camera,
    host.viewHeight,
  );
  if (arrow) {
    const geom = threadLengthArrowGeometry(state);
    if (!geom) return false;
    const origin = new THREE.Vector3(...geom.origin);
    const direction = new THREE.Vector3(...geom.dir).normalize();
    const grabAlong = dragDistance(host.raycaster.ray, origin, direction, host.camera);
    activeDrag = {
      arrow,
      origin,
      direction,
      startLength: geom.distance,
      maxLength: geom.maxDistance,
      grabAlong,
    };
    state.setDraggingLength(true);
    if (state.fullLength) {
      state.setLength(formatSketchMm(geom.distance));
    }
    grabDragArrow('thread-length');
    host.setCursor('grabbing');
    return true;
  }

  return false;
}

function fallbackPointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useThreadStore.getState();
  if (!state.active) return false;
  const hit = hitFace(host);
  if (!hit) {
    if (state.error) useThreadStore.setState({ error: null });
    return false;
  }
  if (!hitIsCylindrical(hit)) {
    // Only warn if no cylindrical face has been picked yet; otherwise ignore accidental clicks on flat faces.
    if (!state.face && state.faces.length === 0) {
      useThreadStore.setState({ error: 'Select a cylindrical face.' });
    }
    host.hoverFace?.(null);
    return true;
  }
  const face = faceFromHit(hit);
  if (face) state.pickFace(face);
  return true;
}

function pointerMove(_event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useThreadStore.getState();
  if (!state.active) return false;

  if (activeDrag) {
    const along = dragDistance(
      host.raycaster.ray,
      activeDrag.origin,
      activeDrag.direction,
      host.camera,
    );
    if (along !== null) {
      const delta =
        activeDrag.grabAlong !== null
          ? along - activeDrag.grabAlong
          : along - activeDrag.startLength;
      const raw = activeDrag.startLength + delta;
      const clamped = Math.max(0.5, Math.min(activeDrag.maxLength, raw));
      const smooth = Math.round(clamped * 20) / 20;
      state.setLength(formatSketchMm(Math.max(0.5, Math.min(activeDrag.maxLength, smooth))));
    }
    host.setCursor('grabbing');
    return true;
  }

  const arrow = arrowUnderPointer(
    host.raycaster,
    host.threadArrows ?? [],
    host.camera,
    host.viewHeight,
  );
  if (arrow) {
    host.hoverFace?.(null);
    host.setCursor('grab');
    return true;
  }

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

function pointerUp(_event: ToolPointer, host: ToolGestureHost): boolean {
  if (!activeDrag) return false;
  activeDrag = null;
  host.setCursor('');
  useThreadStore.getState().setDraggingLength(false);
  return true;
}

export const threadGesture: ToolGesture = {
  pointerDown,
  fallbackPointerDown,
  pointerMove,
  pointerUp,
};
