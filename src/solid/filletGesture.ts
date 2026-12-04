import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, userLengthMm } from '../core/expressions/parameters';
import { formatUserLength } from '../core/expressions/units';
import { filletFaceRadius, type TessellatedSolid } from '../kernel/adapter';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus, snapFilletRadius } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, solidFaceUserData } from '../viewport/pointerMath';
import { edgeWireMidpoint, filletChainRefs } from './filletGizmo';
import { findOwningFilletFeature, useFilletStore } from './filletSession';

interface FilletDrag {
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startRadius: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let drag: FilletDrag | null = null;

function screenAlong(arrow: ExtrudeArrow, host: ToolGestureHost) {
  const head = arrow.origin.clone().project(host.camera);
  const tip = arrow.origin.clone().add(arrow.direction).project(host.camera);
  let screenX = ((tip.x - head.x) * host.viewWidth) / 2;
  let screenY = (-(tip.y - head.y) * host.viewHeight) / 2;
  const screenLength = Math.hypot(screenX, screenY);
  if (screenLength > 6) {
    screenX /= screenLength;
    screenY /= screenLength;
  } else {
    screenX = 0;
    screenY = -1;
  }
  const wpp = worldUnitsPerPixel(host.camera, host.viewHeight, Math.max(host.camera.position.distanceTo(arrow.origin), 1));
  return { screenX, screenY, wpp };
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useFilletStore.getState().active || event.shiftKey) return false;
  const live = host.filletArrow;
  if (!live) return false;
  const arrow = arrowUnderPointer(host.raycaster, [live], host.camera, host.pickHeight);
  if (!arrow) return false;
  grabDragArrow('fillet');
  useFilletStore.getState().beginDrag();
  let value = 0;
  try {
    value = userLengthMm(useFilletStore.getState().radius || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    value = 0;
  }
  const screen = screenAlong(arrow, host);
  drag = {
    origin: arrow.origin,
    direction: arrow.direction,
    x: event.clientX,
    y: event.clientY,
    startRadius: value,
    grabAlong: dragDistance(host.raycaster.ray, arrow.origin, arrow.direction, host.camera),
    screenX: screen.screenX,
    screenY: screen.screenY,
    wpp: screen.wpp,
  };
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  if (drag) {
    const along = dragDistance(host.raycaster.ray, drag.origin, drag.direction, host.camera);
    const travel =
      along != null && drag.grabAlong != null
        ? along - drag.grabAlong
        : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
    const rawR = drag.startRadius + travel;
    const maxR = useFilletStore.getState().maxRadiusMm;
    let nextR = rawR;

    // Physical hard stop at 0 and at maxRadiusMm with zero dead zone when pulling back.
    if (nextR <= 0) {
      nextR = 0;
      drag.x = event.clientX;
      drag.y = event.clientY;
      drag.startRadius = 0;
      if (along != null) drag.grabAlong = along;
    } else if (maxR != null && maxR > 0 && nextR >= maxR) {
      nextR = maxR;
      drag.x = event.clientX;
      drag.y = event.clientY;
      drag.startRadius = maxR;
      if (along != null) drag.grabAlong = along;
    }

    requestDragFocus('fillet-radius');
    const arrow = host.filletArrow;
    if (arrow) {
      arrow.travel = nextR;
      host.poseArrow?.(arrow);
    }
    useFilletStore.getState().setRadius(formatUserLength(nextR), 'drag');
    return true;
  }
  if (!useFilletStore.getState().active) return false;
  const live = host.filletArrow;
  const arrow = live ? arrowUnderPointer(host.raycaster, [live], host.camera, host.pickHeight) : null;
  host.markArrow(live ? [live] : [], arrow);
  host.setCursor(arrow ? 'grab' : '');
  return arrow != null;
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useFilletStore.getState();
  if (!state.active) return false;
  const faceHit = host.raycaster.intersectObjects(host.solidGroup.children, true).find((hit) => solidFaceUserData(hit.object.userData));
  const faceData = faceHit?.object.userData as { faceName?: string; filletRadius?: number } | undefined;
  if (state.edges.length === 0 && !state.editingId && faceData) {
    const owning = findOwningFilletFeature(faceData.faceName, useDocumentStore.getState().document);
    if (owning) {
      state.edit(owning);
      return true;
    }
  }
  const curve = host.edgeAt?.(event) ?? null;
  if (curve) {
    const solid = host.solids.find((item) => item.bodyId === curve.bodyId);
    if (!solid?.edges || !solid.nameTable) return true;
    const wire = solid.edges.find((item) => item.edgeName === curve.edgeName);
    let anchor: [number, number, number] | undefined = curve.point;
    if (!anchor && wire) {
      const mid = edgeWireMidpoint(wire.points);
      anchor = [mid.x, mid.y, mid.z];
    }
    const chain = filletChainRefs(curve.bodyId, curve.edgeName, solid as Pick<TessellatedSolid, 'edges' | 'nameTable'>);
    if (chain.length === 0) return true;
    state.toggleEdgeChain(chain, anchor);
    return true;
  }
  const snapped = filletFaceRadius(faceData);
  if (snapped != null) snapFilletRadius(snapped);
  return true;
}

/** Pointer work for the fillet tool. The viewport forwards the pointer. It does not know what a radius drag means. */
export const filletGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerUp() {
    if (drag) {
      drag = null;
      useFilletStore.getState().endDrag();
    }
  },
};
