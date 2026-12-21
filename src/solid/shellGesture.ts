import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, userLengthMm } from '../core/expressions/parameters';
import { formatUserLength } from '../core/expressions/units';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { resolveToolPrintContext, wallsToMm } from '../print/printToolMath';
import { useShellStore } from './shellSession';

interface ShellDrag {
  arrow: ExtrudeArrow;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startValue: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let drag: ShellDrag | null = null;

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

function hitFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData)) ?? null;
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useShellStore.getState();
  if (!store.active || event.shiftKey) return false;
  const live = host.shellArrows ?? [];
  if (live.length === 0) return false;
  const arrow = arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight);
  if (!arrow) return false;
  grabDragArrow('shell-thickness');
  let value = 0;
  try {
    value = userLengthMm(store.thickness || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    value = 0;
  }
  const screen = screenAlong(arrow, host);
  drag = {
    arrow,
    origin: arrow.origin,
    direction: arrow.direction,
    x: event.clientX,
    y: event.clientY,
    startValue: value,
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
    const rawVal = Math.max(0, drag.startValue + travel);
    const store = useShellStore.getState();
    let nextVal = rawVal;
    if (store.wallSnap && rawVal > 0) {
      const doc = useDocumentStore.getState().document;
      const bodyId = store.openings[0]?.bodyId ?? store.bodyId ?? null;
      const ctx = resolveToolPrintContext(doc, bodyId);
      if (ctx && ctx.lineWidthMm > 0) {
        const walls = Math.max(1, Math.round(rawVal / ctx.lineWidthMm));
        nextVal = wallsToMm(walls, ctx.lineWidthMm);
      }
    }
    requestDragFocus('shell-thickness');
    drag.arrow.travel = nextVal;
    host.poseArrow?.(drag.arrow);
    store.setThickness(formatUserLength(nextVal), 'drag');
    return true;
  }
  if (!useShellStore.getState().active) return false;
  const live = host.shellArrows ?? [];
  const arrow = live.length > 0 ? arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight) : null;
  host.markArrow(live, arrow);
  host.setCursor(arrow ? 'grab' : '');
  return arrow != null;
}

function fallbackPointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useShellStore.getState().active) return false;
  const hit = hitFace(host);
  if (hit) {
    const face = faceFromHit(hit);
    if (face) useShellStore.getState().toggleOpening(face);
  }
  return true;
}

function pointerMove(_event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useShellStore.getState();
  if (!store.active) return false;
  const hit = hitFace(host);
  const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string } | undefined;
  if (store.target === 'body') {
    host.hoverFace?.(null);
    store.setHoveredBody(typeof ud?.bodyId === 'string' ? ud.bodyId : null);
    host.setCursor(ud?.bodyId ? 'pointer' : '');
    return true;
  }
  if (store.hoveredBodyId) store.setHoveredBody(null);
  const key = ud?.pickToken || (ud?.bodyId && ud.faceName ? `${ud.bodyId}:${ud.faceName}` : null);
  host.hoverFace?.(hit ? key : null);
  return true;
}

/** Pointer work for the shell tool. The thickness arrow is the same drag as a chamfer distance. */
export const shellGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerMove,
  pointerUp() {
    drag = null;
  },
};
