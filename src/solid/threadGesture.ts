import * as THREE from 'three';
import { useKernelStore } from '../kernel/client';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { formatSketchMm } from '../sketch/snaps';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { threadLengthArrowGeometry, useThreadStore } from './threadSession';

interface ThreadArrowDrag {
  arrow: ExtrudeArrow;
  kind: 'length' | 'offset';
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  startLength: number;
  startOffset: number;
  maxLength: number;
  totalHeight: number;
  keepEndFixed: boolean;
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

/**
 * If `hit` is a planar face perpendicular to the active thread's cylinder axis
 * whose plane lies within the valid thread span `(0.5, maxDistance]`, returns
 * the exact thread length (mm) needed to end flush at that face.
 */
function snapLengthFromPlanarHit(
  hit: THREE.Intersection | null,
  state: ReturnType<typeof useThreadStore.getState>,
): number | null {
  if (!hit || !state.face || state.pickingMate || hitIsCylindrical(hit)) return null;
  const geom = threadLengthArrowGeometry(state);
  if (!geom) return null;
  const picked = faceFromHit(hit);
  if (!picked) return null;
  const ud = hit.object.userData as { geomType?: string } | undefined;
  if (ud?.geomType && ud.geomType !== 'plane' && ud.geomType !== 'surface') return null;
  const dot =
    picked.normal[0] * geom.dir[0] +
    picked.normal[1] * geom.dir[1] +
    picked.normal[2] * geom.dir[2];
  if (Math.abs(dot) < 0.92) return null;
  const dist =
    (picked.origin[0] - geom.origin[0]) * geom.dir[0] +
    (picked.origin[1] - geom.origin[1]) * geom.dir[1] +
    (picked.origin[2] - geom.origin[2]) * geom.dir[2];
  if (dist < 0.5 || dist > geom.maxDistance + 1e-2) return null;
  const clamped = Math.min(geom.maxDistance, Math.max(0.5, dist));
  return Math.round(clamped * 100) / 100;
}

/**
 * If `hit` is a planar face perpendicular to the active thread's cylinder axis,
 * returns the Start offset (mm) from the cylinder's start end to that face.
 */
function snapOffsetFromPlanarHit(
  hit: THREE.Intersection | null,
  state: ReturnType<typeof useThreadStore.getState>,
  maxOff: number,
): number | null {
  if (!hit || !state.face || state.pickingMate || hitIsCylindrical(hit)) return null;
  const geom = threadLengthArrowGeometry(state);
  if (!geom) return null;
  const picked = faceFromHit(hit);
  if (!picked) return null;
  const ud = hit.object.userData as { geomType?: string } | undefined;
  if (ud?.geomType && ud.geomType !== 'plane' && ud.geomType !== 'surface') return null;
  const dot =
    picked.normal[0] * geom.dir[0] +
    picked.normal[1] * geom.dir[1] +
    picked.normal[2] * geom.dir[2];
  if (Math.abs(dot) < 0.92) return null;
  // geom.origin is already at cylStart + dir * offsetMm, so distance from cylStart is dist + offsetMm.
  const distFromStart =
    (picked.origin[0] - geom.origin[0]) * geom.dir[0] +
    (picked.origin[1] - geom.origin[1]) * geom.dir[1] +
    (picked.origin[2] - geom.origin[2]) * geom.dir[2] +
    geom.offsetMm;
  if (distFromStart < -1e-2 || distFromStart > maxOff + 1e-2) return null;
  const clamped = Math.min(maxOff, Math.max(0, distFromStart));
  return Math.round(clamped * 100) / 100;
}

/** Find the first unclipped perpendicular planar face along the ray (skipping cylinder walls). */
function firstPlanarHitAlongRay(
  host: ToolGestureHost,
  state: ReturnType<typeof useThreadStore.getState>,
): THREE.Intersection | null {
  const geom = threadLengthArrowGeometry(state);
  if (!geom) return null;
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  for (const hit of hits) {
    if (!solidFaceUserData(hit.object.userData) || hitIsCylindrical(hit)) continue;
    const ud = hit.object.userData as { geomType?: string } | undefined;
    if (ud?.geomType && ud.geomType !== 'plane' && ud.geomType !== 'surface') continue;
    const picked = faceFromHit(hit);
    if (!picked) continue;
    const dot =
      picked.normal[0] * geom.dir[0] +
      picked.normal[1] * geom.dir[1] +
      picked.normal[2] * geom.dir[2];
    if (Math.abs(dot) >= 0.92) return hit;
  }
  return null;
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
    const isStartArrow = (host.threadArrows ?? []).indexOf(arrow) === 1;
    const origin = new THREE.Vector3(...geom.origin);
    const direction = new THREE.Vector3(...geom.dir).normalize();
    const grabAlong = dragDistance(host.raycaster.ray, origin, direction, host.camera);
    activeDrag = {
      arrow,
      kind: isStartArrow ? 'offset' : 'length',
      origin,
      direction,
      startLength: geom.distance,
      startOffset: geom.offsetMm,
      maxLength: geom.maxDistance,
      totalHeight: geom.totalHeight,
      keepEndFixed: !state.fullLength,
      grabAlong,
    };
    state.setDraggingLength(true);
    if (!isStartArrow && state.fullLength) {
      state.setLength(formatSketchMm(geom.distance));
    }
    grabDragArrow(isStartArrow ? 'thread-offset' : 'thread-length');
    host.setCursor('grabbing');
    return true;
  }

  return false;
}

function fallbackPointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useThreadStore.getState();
  if (!state.active) return false;
  if (state.pickingCutBody) {
    const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const hit = hits.find((h) => solidFaceUserData(h.object.userData)) ?? null;
    if (!hit) {
      if (state.error) useThreadStore.setState({ error: null });
      return false;
    }
    const picked = faceFromHit(hit);
    const bodyId = picked?.bodyId ?? (hit.object.userData as { bodyId?: string } | undefined)?.bodyId;
    if (bodyId) {
      state.toggleCutBody(bodyId);
    }
    state.setHoveredCutBodyId(null);
    host.hoverFace?.(null);
    return true;
  }
  const hit = hitFace(host);
  if (!hit) {
    if (state.error) useThreadStore.setState({ error: null });
    return false;
  }
  if (!hitIsCylindrical(hit)) {
    const snapLen = snapLengthFromPlanarHit(hit, state);
    if (snapLen !== null) {
      state.setLength(formatSketchMm(snapLen));
      host.hoverFace?.(null);
      return true;
    }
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

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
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
      if (activeDrag.kind === 'offset') {
        const delta =
          activeDrag.grabAlong !== null ? along - activeDrag.grabAlong : along;
        const maxOff = activeDrag.keepEndFixed
          ? Math.max(0, activeDrag.startOffset + activeDrag.startLength - 0.5)
          : Math.max(0, activeDrag.totalHeight - 0.5);
        const rawOff = Math.max(0, Math.min(maxOff, activeDrag.startOffset + delta));
        let nextOff = Math.round(rawOff * 20) / 20;
        if (!event.shiftKey) {
          const hoverHit = firstPlanarHitAlongRay(host, state);
          const snapOff = snapOffsetFromPlanarHit(hoverHit, state, maxOff);
          if (snapOff !== null && Math.abs(rawOff - snapOff) <= 1.5) {
            nextOff = snapOff;
            host.hoverFace?.(
              (hoverHit?.object.userData?.pickToken as string | undefined) ??
                (hoverHit?.object.userData?.faceName as string | undefined) ??
                null,
            );
          } else {
            host.hoverFace?.(null);
          }
        }
        if (activeDrag.keepEndFixed) {
          const nextLen = Math.max(
            0.5,
            Math.round((activeDrag.startOffset + activeDrag.startLength - nextOff) * 20) / 20,
          );
          state.setSpan(formatSketchMm(nextOff), formatSketchMm(nextLen));
        } else {
          state.setSpan(formatSketchMm(nextOff));
        }
        requestDragFocus('thread-offset');
      } else {
        const delta =
          activeDrag.grabAlong !== null
            ? along - activeDrag.grabAlong
            : along - activeDrag.startLength;
        const raw = activeDrag.startLength + delta;
        const clamped = Math.max(0.5, Math.min(activeDrag.maxLength, raw));
        let nextLen = Math.round(clamped * 20) / 20;
        if (!event.shiftKey) {
          const hoverHit = firstPlanarHitAlongRay(host, state);
          const snapLen = snapLengthFromPlanarHit(hoverHit, state);
          if (snapLen !== null && Math.abs(clamped - snapLen) <= 1.5) {
            nextLen = snapLen;
            host.hoverFace?.(
              (hoverHit?.object.userData?.pickToken as string | undefined) ??
                (hoverHit?.object.userData?.faceName as string | undefined) ??
                null,
            );
          } else {
            host.hoverFace?.(null);
          }
        }
        state.setLength(formatSketchMm(Math.max(0.5, Math.min(activeDrag.maxLength, nextLen))));
        requestDragFocus('thread-length');
      }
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

  if (state.pickingCutBody) {
    const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const hit = hits.find((h) => solidFaceUserData(h.object.userData)) ?? null;
    const picked = hit ? faceFromHit(hit) : null;
    const bodyId =
      picked?.bodyId ?? (hit?.object.userData as { bodyId?: string } | undefined)?.bodyId;
    const activeFaces = state.faces.length > 0 ? state.faces : state.face ? [state.face] : [];
    const isOwnBody = !!bodyId && activeFaces.some((f) => f.bodyId === bodyId);
    const eligible = !!bodyId && !isOwnBody;
    state.setHoveredCutBodyId(eligible ? bodyId! : null);
    host.hoverFace?.(null);
    host.setCursor(eligible ? 'pointer' : hit ? 'not-allowed' : '');
    return true;
  }

  const hit = hitFace(host);
  const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string } | undefined;
  const cylindrical = hitIsCylindrical(hit);
  const canSnapLength = !cylindrical && snapLengthFromPlanarHit(hit, state) !== null;
  const key =
    (cylindrical || canSnapLength) && ud
      ? ud.pickToken || (ud.bodyId && ud.faceName ? `${ud.bodyId}:${ud.faceName}` : null)
      : null;
  host.hoverFace?.(key);
  host.setCursor(cylindrical || canSnapLength ? 'pointer' : hit ? 'not-allowed' : '');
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
