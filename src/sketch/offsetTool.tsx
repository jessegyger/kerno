import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { rayPointOnPlane, toPlaneUv, worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import type { ToolGestureHost, ToolPointer } from './gesture';
import { sketchById } from './model';
import { pickOffsetTarget, pickOffsetTargetForCurveId } from './offset';
import { registerSketchTool } from './registry';
import { formatSketchMm } from './snaps';
import { useSketchStore } from './store';

interface OffsetArrowDrag {
  side: 1 | 2;
  origin: THREE.Vector3;
  /** Positive (+ outward / left-hand) unit direction in world space for this side's arrow. */
  axis: THREE.Vector3;
  x: number;
  y: number;
  startDist: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let drag: OffsetArrowDrag | null = null;

function OffsetIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.5 13.5 A11 11 0 0 1 13.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M6.5 13.5 A7 7 0 0 1 13.5 6.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.6" />
    </svg>
  );
}

function screenAlong(origin: THREE.Vector3, axis: THREE.Vector3, host: ToolGestureHost) {
  const head = origin.clone().project(host.camera);
  const tip = origin.clone().add(axis).project(host.camera);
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
  const wpp = worldUnitsPerPixel(
    host.camera,
    host.viewHeight,
    Math.max(host.camera.position.distanceTo(origin), 1),
  );
  return { screenX, screenY, wpp };
}

function currentOffsetSigned(side: 1 | 2): number {
  const state = useSketchStore.getState();
  const raw = (side === 2 && state.offsetMode === 'twoSides' ? state.offsetDistance2 : state.offsetDistance) || '0';
  try {
    return lengthMm(raw, parameterContext(useDocumentStore.getState().document));
  } catch {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
}

function liveOffsetArrows(host: ToolGestureHost): ExtrudeArrow[] {
  if (host.offsetArrows && host.offsetArrows.length > 0) return host.offsetArrows;
  return host.offsetArrow ? [host.offsetArrow] : [];
}

function resolveOffsetTarget(event: ToolPointer, host: ToolGestureHost) {
  const sketchState = useSketchStore.getState();
  if (!sketchState.plane || !sketchState.sketchId) return null;
  const doc = useDocumentStore.getState().document;
  const sk = sketchById(doc, sketchState.sketchId);
  if (!sk) return null;
  const ctx = parameterContext(doc);

  const curveHit = host.sketchCurveAt?.(event) ?? null;
  if (curveHit && curveHit.sketchId === sketchState.sketchId) {
    const direct = pickOffsetTargetForCurveId(sk, curveHit.lineId, ctx);
    if (direct) return direct;
  }

  const hit = rayPointOnPlane(host.raycaster, sketchState.plane, sketchState.placement);
  if (!hit) return null;
  const uv = toPlaneUv(hit, sketchState.plane, sketchState.placement);
  const wpp = worldUnitsPerPixel(
    host.camera,
    host.viewHeight || host.pickHeight || 800,
    Math.max(host.camera.position.distanceTo(hit), 1),
  );
  const tolMm = Math.max(2.5, (wpp || 0.2) * 14);
  return pickOffsetTarget(sk, uv, tolMm, ctx);
}

function offsetPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketchState = useSketchStore.getState();
  if (sketchState.mode !== 'draw' || sketchState.tool !== 'offset') return false;

  const arrows = liveOffsetArrows(host);
  if (arrows.length > 0 && !event.shiftKey) {
    const arrow = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (arrow) {
      const side: 1 | 2 = arrow.side === 2 ? 2 : 1;
      const focusKey = side === 2 && sketchState.offsetMode === 'twoSides' ? 'sketch-offset-2' : 'sketch-offset';
      grabDragArrow(focusKey);
      const value = currentOffsetSigned(side);
      const positiveAxis = arrow.direction.clone().multiplyScalar(value < 0 ? -1 : 1).normalize();
      const screen = screenAlong(arrow.origin, positiveAxis, host);
      drag = {
        side,
        origin: arrow.origin.clone(),
        axis: positiveAxis,
        x: event.clientX,
        y: event.clientY,
        startDist: value,
        grabAlong: dragDistance(host.raycaster.ray, arrow.origin, positiveAxis, host.camera),
        screenX: screen.screenX,
        screenY: screen.screenY,
        wpp: screen.wpp,
      };
      return true;
    }
  }

  if (sketchState.editingOffsetId) {
    const curveHit = host.sketchCurveAt?.(event) ?? null;
    if (curveHit && curveHit.sketchId === sketchState.sketchId && !curveHit.lineId.startsWith('ofl_')) {
      const current = sketchState.offsetTarget?.kind === 'curves' ? sketchState.offsetTarget.ids : [];
      const next = current.includes(curveHit.lineId)
        ? current.filter((id) => id !== curveHit.lineId)
        : [...current, curveHit.lineId];
      sketchState.setOffsetTarget(next.length > 0 ? { kind: 'curves', ids: next } : null);
    }
    sketchState.setOffsetHovered(null);
    return true;
  }

  const target = resolveOffsetTarget(event, host);
  // Clicking empty space must not drop the loop you just picked: keep it until another
  // curve or loop is clicked, or the tool is cancelled.
  if (target && !sameOffsetTarget(target, sketchState.offsetTarget)) {
    sketchState.setOffsetTarget(target);
  }
  sketchState.setOffsetHovered(null);
  return true;
}

function sameOffsetTarget(
  a: ReturnType<typeof resolveOffsetTarget>,
  b: ReturnType<typeof resolveOffsetTarget>,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'outline' && b.kind === 'outline') return a.index === b.index;
  if (a.kind === 'curves' && b.kind === 'curves') {
    return a.ids.length === b.ids.length && a.ids.every((id, i) => id === b.ids[i]);
  }
  return false;
}

function offsetPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketchState = useSketchStore.getState();
  if (sketchState.mode !== 'draw' || sketchState.tool !== 'offset') return false;

  if (drag) {
    const along = dragDistance(host.raycaster.ray, drag.origin, drag.axis, host.camera);
    const travel =
      along != null && drag.grabAlong != null
        ? along - drag.grabAlong
        : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
    const nextDist = drag.startDist + travel;
    const twoSidesSecond = drag.side === 2 && sketchState.offsetMode === 'twoSides';
    requestDragFocus(twoSidesSecond ? 'sketch-offset-2' : 'sketch-offset');
    const arrows = liveOffsetArrows(host);
    const arrow = arrows.find((a) => a.side === drag?.side) ?? arrows[0];
    if (arrow) {
      arrow.direction.copy(drag.axis).multiplyScalar(nextDist < 0 ? -1 : 1);
      arrow.travel = Math.abs(nextDist);
      host.poseArrow?.(arrow);
    }
    if (twoSidesSecond) {
      sketchState.setOffsetDistance2(formatSketchMm(nextDist), 'drag');
    } else {
      sketchState.setOffsetDistance(formatSketchMm(nextDist), 'drag');
    }
    return true;
  }

  const arrows = liveOffsetArrows(host);
  const arrow = arrows.length > 0 ? arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight) : null;
  host.markArrow(arrows, arrow);
  if (arrow) {
    host.setCursor('grab');
    if (sketchState.offsetHovered !== null) sketchState.setOffsetHovered(null);
    return true;
  }

  if (sketchState.editingOffsetId) {
    const curveHit = host.sketchCurveAt?.(event) ?? null;
    const hovered =
      curveHit && curveHit.sketchId === sketchState.sketchId && !curveHit.lineId.startsWith('ofl_')
        ? { kind: 'curves' as const, ids: [curveHit.lineId] }
        : null;
    if (!sameOffsetTarget(sketchState.offsetHovered, hovered)) sketchState.setOffsetHovered(hovered);
    host.setCursor(hovered ? 'pointer' : 'default');
    return true;
  }

  const hovered = resolveOffsetTarget(event, host);
  if (!sameOffsetTarget(sketchState.offsetHovered, hovered)) {
    sketchState.setOffsetHovered(hovered);
  }
  host.setCursor(hovered ? 'pointer' : 'default');
  return true;
}

function offsetPointerUp(): void {
  drag = null;
}

registerSketchTool({
  id: 'offset',
  label: 'Offset',
  shortcut: 'O',
  section: 'Draw',
  family: 'sketch',
  icon: <OffsetIcon />,
  start: () => useSketchStore.getState().startOffset(),
  enterOrder: 30,
  enter: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'offset')) return false;
    sketch.confirmOffset();
    return true;
  },
  gesture: {
    claimPointerDown: offsetPointerDown,
    claimPointerMove: offsetPointerMove,
    pointerUp: offsetPointerUp,
  },
});
