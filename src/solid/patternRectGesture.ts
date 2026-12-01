import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import {
  extractPatternFace,
  hitPatternAxisDetailed,
  hitPatternBodyId,
  hitPatternPoint3d,
  hitPatternSolidFace,
  snapPatternPoint3d,
} from './patternAxisPick';
import { usePatternRectStore } from './patternRectSession';

interface SolidPatternArrowDrag {
  axisIndex: 1 | 2;
  origin: THREE.Vector3;
  axis: THREE.Vector3;
  x: number;
  y: number;
  startDist: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let arrowDrag: SolidPatternArrowDrag | null = null;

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

function parseDist(raw: string): number {
  try {
    return lengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
}

function formatMm(v: number): string {
  const r = Math.round(v * 10) / 10;
  return String(Object.is(r, -0) ? 0 : r);
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = usePatternRectStore.getState();
  if (!state.active) return false;

  // 1. 3D Distance drag arrows take priority (in Distance and First Point modes)
  if (
    (state.mode === 'distance' || state.mode === 'first') &&
    host.solidPatternRectArrows?.length &&
    !event.shiftKey
  ) {
    const arrow = arrowUnderPointer(
      host.raycaster,
      host.solidPatternRectArrows,
      host.camera,
      host.pickHeight,
    );
    if (arrow) {
      const axisIndex: 1 | 2 = arrow.side === 2 ? 2 : 1;
      const raw = axisIndex === 1 ? parseDist(state.distance1) : parseDist(state.distance2);
      const isFirst = state.mode === 'first';
      const value = isFirst ? Math.abs(raw) : raw;
      const positiveAxis = isFirst
        ? arrow.direction.clone().normalize()
        : arrow.direction.clone().multiplyScalar(raw < 0 ? -1 : 1).normalize();
      const screen = screenAlong(arrow.origin, positiveAxis, host);
      grabDragArrow(axisIndex === 1 ? 'solid-pattern-rect-d1' : 'solid-pattern-rect-d2');
      arrowDrag = {
        axisIndex,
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
      host.setCursor('grabbing');
      return true;
    }
  }

  // 2. Point picking for Between Points / First Point modes
  if (
    state.pick === 'axis1Start' ||
    state.pick === 'axis1End' ||
    state.pick === 'axis2Start' ||
    state.pick === 'axis2End'
  ) {
    const pt = hitPatternPoint3d(event, host);
    if (pt) state.pickPoint(pt);
    return true;
  }

  // 3. Direction edge/face picking
  if (state.pick === 'axis1' || state.pick === 'axis2') {
    const hit = hitPatternAxisDetailed(event, host);
    if (!hit) {
      state.setError('Pick a linear edge, planar face, cylindrical face, or sketch line as direction.');
      return true;
    }
    if (state.pick === 'axis1') {
      state.setAxis1(hit.axis);
    } else {
      state.setAxis2(hit.axis);
      const c2 = Number(state.count2);
      if (!Number.isFinite(c2) || c2 < 2) state.setCount2('2');
    }
    state.setPick('objects');
    return true;
  }

  // 4. Object picking (bodies or faces)
  if (state.type === 'bodies') {
    const bodyId = hitPatternBodyId(host);
    if (!bodyId) return false;
    state.toggleBodyPick(bodyId);
    return true;
  }
  const faceHit = hitPatternSolidFace(host);
  if (!faceHit) return false;
  const face = extractPatternFace(faceHit);
  if (!face) return false;
  state.toggleFacePick(face);
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = usePatternRectStore.getState();
  if (!state.active) {
    arrowDrag = null;
    return false;
  }

  // Active 3D arrow drag
  if (arrowDrag) {
    const along = dragDistance(host.raycaster.ray, arrowDrag.origin, arrowDrag.axis, host.camera);
    const travel =
      along != null && arrowDrag.grabAlong != null
        ? along - arrowDrag.grabAlong
        : ((event.clientX - arrowDrag.x) * arrowDrag.screenX +
            (event.clientY - arrowDrag.y) * arrowDrag.screenY) *
          arrowDrag.wpp;
    const nextDist = arrowDrag.startDist + travel;
    const value = state.mode === 'first' ? Math.max(0, nextDist) : nextDist;
    const inputId = arrowDrag.axisIndex === 1 ? 'solid-pattern-rect-d1' : 'solid-pattern-rect-d2';
    requestDragFocus(inputId);

    const arrow: ExtrudeArrow | undefined = host.solidPatternRectArrows?.find(
      (a) => a.side === arrowDrag!.axisIndex,
    );
    if (arrow) {
      arrow.direction.copy(arrowDrag.axis).multiplyScalar(value < 0 ? -1 : 1);
      arrow.travel = Math.abs(value);
      host.poseArrow?.(arrow);
    }

    if (arrowDrag.axisIndex === 1) {
      state.setDistance1(formatMm(value));
    } else {
      state.setDistance2(formatMm(value));
    }
    host.setCursor('grabbing');
    return true;
  }

  if (((event.buttons ?? 0) & 1) !== 0) return false;

  // Hover on 3D drag arrows
  if (
    (state.mode === 'distance' || state.mode === 'first') &&
    host.solidPatternRectArrows?.length
  ) {
    const arrow = arrowUnderPointer(
      host.raycaster,
      host.solidPatternRectArrows,
      host.camera,
      host.pickHeight,
    );
    host.markArrow(host.solidPatternRectArrows, arrow);
    if (arrow) {
      state.setHoveredBody(null);
      state.setHoveredFace(null);
      state.setHoveredEdge(null);
      state.setSnapIndicator(null);
      host.setCursor('grab');
      return true;
    }
  }

  // Hover in point-picking modes: regular pointer + crisp CAD snap glyph when near solid/sketch/origin points
  if (
    state.pick === 'axis1Start' ||
    state.pick === 'axis1End' ||
    state.pick === 'axis2Start' ||
    state.pick === 'axis2End'
  ) {
    state.setHoveredBody(null);
    state.setHoveredFace(null);
    state.setHoveredEdge(null);
    const snap = snapPatternPoint3d(event, host);
    state.setSnapIndicator(snap);
    host.setCursor('');
    return true;
  }

  state.setSnapIndicator(null);

  // Hover in direction-picking mode
  if (state.pick === 'axis1' || state.pick === 'axis2') {
    state.setHoveredBody(null);
    const hit = hitPatternAxisDetailed(event, host);
    state.setHoveredEdge(hit?.hoveredEdge ?? null);
    if (hit && hit.axis.kind === 'face') {
      state.setHoveredFace({
        bodyId: hit.axis.body,
        faceName: hit.axis.faceName,
        at: hit.axis.at,
      });
    } else {
      state.setHoveredFace(null);
    }
    host.setCursor(hit ? 'pointer' : '');
    return true;
  }

  // Hover in object-picking mode
  state.setHoveredEdge(null);
  if (state.type === 'bodies') {
    const bodyId = hitPatternBodyId(host);
    state.setHoveredFace(null);
    state.setHoveredBody(bodyId);
    host.setCursor(bodyId ? 'pointer' : '');
    return true;
  }
  const faceHit = hitPatternSolidFace(host);
  const face = faceHit ? extractPatternFace(faceHit) : null;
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

function pointerUp(_event: ToolPointer, host: ToolGestureHost): void {
  if (!arrowDrag) return;
  const inputId = arrowDrag.axisIndex === 1 ? 'solid-pattern-rect-d1' : 'solid-pattern-rect-d2';
  arrowDrag = null;
  host.setCursor('');
  requestDragFocus(inputId);
}

function fallbackPointerDown(): boolean {
  return usePatternRectStore.getState().active;
}

export const patternRectGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  pointerUp,
  fallbackPointerDown,
};
