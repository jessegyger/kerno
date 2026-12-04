import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, userLengthMm } from '../core/expressions/parameters';
import { formatUserLength } from '../core/expressions/units';
import type { TessellatedSolid } from '../kernel/adapter';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import { chamferChainRefs, edgeWireMidpoint } from './chamferGizmo';
import { useChamferStore } from './chamferSession';

interface ChamferDrag {
  arrow: ExtrudeArrow;
  side: 1 | 2;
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

let drag: ChamferDrag | null = null;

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
  const store = useChamferStore.getState();
  if (!store.active || event.shiftKey) return false;
  const live = host.chamferArrows ?? [];
  if (live.length === 0) return false;
  const arrow = arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight);
  if (!arrow) return false;

  const side: 1 | 2 = arrow.side === 2 ? 2 : 1;
  grabDragArrow(side === 2 ? 'chamfer-d2' : 'chamfer-d1');

  let value = 0;
  try {
    const raw = side === 2 ? store.distance2 : store.distance1;
    value = userLengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    value = 0;
  }

  const screen = screenAlong(arrow, host);
  drag = {
    arrow,
    side,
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
  store.beginDrag();
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  if (drag) {
    const along = dragDistance(host.raycaster.ray, drag.origin, drag.direction, host.camera);
    const travel =
      along != null && drag.grabAlong != null
        ? along - drag.grabAlong
        : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
    const nextVal = Math.max(0, drag.startValue + travel);
    requestDragFocus(drag.side === 2 ? 'chamfer-d2' : 'chamfer-d1');
    drag.arrow.travel = nextVal;
    host.poseArrow?.(drag.arrow);
    const formatted = formatUserLength(nextVal);
    if (drag.side === 2) {
      useChamferStore.getState().setDistance2(formatted, 'drag');
    } else {
      useChamferStore.getState().setDistance1(formatted, 'drag');
    }
    return true;
  }

  if (!useChamferStore.getState().active) return false;
  const live = host.chamferArrows ?? [];
  const arrow = live.length > 0 ? arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight) : null;
  host.markArrow(live, arrow);
  host.setCursor(arrow ? 'grab' : '');
  return arrow != null;
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useChamferStore.getState().active) return false;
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
    const chain = chamferChainRefs(curve.bodyId, curve.edgeName, solid as Pick<TessellatedSolid, 'edges' | 'nameTable'>);
    if (chain.length === 0) return true;
    useChamferStore.getState().toggleEdgeChain(chain, anchor);
    return true;
  }
  return true;
}

/** Pointer work for the solid chamfer tool. */
export const chamferGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerUp() {
    drag = null;
    useChamferStore.getState().endDrag();
  },
};
