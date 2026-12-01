import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { formatSketchMm } from '../sketch/snaps';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { holeFaceAxes, useHoleStore } from './holeSession';
import { collectSketchHoleSnaps, snapHoleAlongAxis, snapHolePoint, type HoleSnapPoint, type HoleSnapSegment } from './holeSnap';
import { collectMoveSnapTargets } from './moveSnap';

type Vec3 = [number, number, number];

interface ArrowDrag {
  kind: 'depth' | 'diameter';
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

interface MoveDrag {
  kind: 'move';
  mode: 'free' | 'axis';
  axis: Vec3;
  origin: Vec3;
  plane: THREE.Plane;
  points: HoleSnapPoint[];
  segments: HoleSnapSegment[];
  magnet: number;
}

let drag: ArrowDrag | MoveDrag | null = null;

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

function beginArrow(kind: 'depth' | 'diameter', arrow: ExtrudeArrow, event: ToolPointer, host: ToolGestureHost, value: number): ArrowDrag {
  const screen = screenAlong(arrow, host);
  return {
    kind,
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
}

function snapLists(host: ToolGestureHost): { points: HoleSnapPoint[]; segments: HoleSnapSegment[] } {
  const sketch = collectSketchHoleSnaps(useDocumentStore.getState().document);
  const solid = collectMoveSnapTargets(
    host.solids.map((item) => ({
      bodyId: item.bodyId,
      faces: item.faces,
      edges: item.edges,
    })),
    false,
  );
  const points = sketch.points.slice();
  for (const point of solid.points) {
    if (point.kind === 'midpoint') points.push({ at: point.point, kind: 'midpoint' });
    else points.push({ at: point.point, kind: 'point' });
  }
  return { points, segments: sketch.segments };
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useHoleStore.getState();
  if (!store.active || event.shiftKey || !store.placement) return false;
  const diameter = (host.holeDiameterArrows ?? [])[0];
  if (diameter && arrowUnderPointer(host.raycaster, [diameter], host.camera, host.pickHeight)) {
    grabDragArrow('hole-diameter');
    let value = 0;
    try {
      value = lengthMm(store.diameter || '0', parameterContext(useDocumentStore.getState().document)) / 2;
    } catch {
      value = diameter.travel;
    }
    drag = beginArrow('diameter', diameter, event, host, value);
    useHoleStore.getState().setPreviewDrag(true);
    return true;
  }
  const depth = (host.holeArrows ?? [])[0];
  if (depth && store.depthMode === 'blind' && arrowUnderPointer(host.raycaster, [depth], host.camera, host.pickHeight)) {
    grabDragArrow('hole-depth');
    let value = 0;
    try {
      value = lengthMm(store.depth || '0', parameterContext(useDocumentStore.getState().document));
    } catch {
      value = depth.travel;
    }
    drag = beginArrow('depth', depth, event, host, value);
    useHoleStore.getState().setPreviewDrag(true);
    return true;
  }
  const gizmo = host.holeMoveGizmo;
  if (!gizmo || !host.dom) return false;
  const hit = gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom);
  if (!hit || hit.kind === 'rotate') return false;
  const axes = holeFaceAxes(store.placement.normal);
  const axis = hit.kind === 'translate' ? (hit.axis === 0 ? axes.u : axes.v) : axes.u;
  const { points, segments } = snapLists(host);
  const wpp = worldUnitsPerPixel(
    host.camera,
    host.viewHeight,
    Math.max(host.camera.position.distanceTo(new THREE.Vector3(...store.placement.at)), 1),
  );
  drag = {
    kind: 'move',
    mode: hit.kind === 'free' ? 'free' : 'axis',
    axis,
    origin: store.placement.at,
    plane: new THREE.Plane(new THREE.Vector3(...store.placement.normal), -new THREE.Vector3(...store.placement.normal).dot(new THREE.Vector3(...store.placement.at))),
    points,
    segments,
    magnet: Math.max(wpp * 14, 0.4),
  };
  gizmo.setHot(hit);
  useHoleStore.getState().setPreviewDrag(true);
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  if (drag?.kind === 'depth' || drag?.kind === 'diameter') {
    const along = dragDistance(host.raycaster.ray, drag.origin, drag.direction, host.camera);
    const travel =
      along != null && drag.grabAlong != null
        ? along - drag.grabAlong
        : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
    const nextVal = Math.max(0, drag.startValue + travel);
    if (drag.kind === 'diameter') {
      requestDragFocus('hole-diameter');
      drag.arrow.travel = nextVal;
      host.poseArrow?.(drag.arrow);
      useHoleStore.getState().setDiameter(formatSketchMm(nextVal * 2), 'drag');
    } else {
      requestDragFocus('hole-depth');
      drag.arrow.travel = nextVal;
      host.poseArrow?.(drag.arrow);
      useHoleStore.getState().setDepth(formatSketchMm(nextVal), 'drag');
    }
    return true;
  }
  if (drag?.kind === 'move') {
    const hit = host.raycaster.ray.intersectPlane(drag.plane, new THREE.Vector3());
    if (hit) {
      const candidate: Vec3 = [hit.x, hit.y, hit.z];
      const snapped = drag.mode === 'axis'
        ? snapHoleAlongAxis(candidate, drag.origin, drag.axis, drag.points, drag.segments, drag.magnet)
        : snapHolePoint(candidate, drag.points, drag.segments, drag.magnet) ?? { at: candidate, kind: 'point' as const };
      useHoleStore.getState().moveActive(snapped.at);
    }
    return true;
  }
  if (!useHoleStore.getState().active) return false;
  const live = [...(host.holeDiameterArrows ?? []), ...(host.holeArrows ?? [])];
  const arrow = live.length > 0 ? arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight) : null;
  host.markArrow(live, arrow);
  if (arrow) {
    host.setCursor('grab');
    return true;
  }
  const gizmo = host.holeMoveGizmo;
  if (gizmo && host.dom) {
    const hit = gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom);
    gizmo.setHot(hit && hit.kind !== 'rotate' ? hit : null);
    if (hit && hit.kind !== 'rotate') {
      host.setCursor('grab');
      return true;
    }
  }
  return false;
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useHoleStore.getState().active) return false;
  const sketch = host.holeSketchAt?.(event);
  if (sketch?.kind === 'sketchPoint' && sketch.pointId) {
    useHoleStore.getState().placeOnSketchPoint(sketch.sketchId, sketch.pointId, sketch.uv);
    return true;
  }
  if (sketch && sketch.lineId != null && sketch.t != null && (sketch.kind === 'midpoint' || sketch.kind === 'onSketch')) {
    useHoleStore.getState().placeOnSketchCurve(sketch.sketchId, sketch.lineId, sketch.t);
    return true;
  }
  const hit = hitFace(host);
  if (hit) {
    const face = faceFromHit(hit);
    if (face) useHoleStore.getState().placeOnFace(face);
  }
  return true;
}

function pointerMove(_event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useHoleStore.getState().active) return false;
  const hit = hitFace(host);
  const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string } | undefined;
  const key = ud?.pickToken || (ud?.bodyId && ud.faceName ? `${ud.bodyId}:${ud.faceName}` : null);
  host.hoverFace?.(hit ? key : null);
  return true;
}

/** Pointer work for the hole tool. Move arrows are separate from the diameter and depth arrows. */
export const holeGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerMove,
  pointerUp() {
    drag = null;
    if (useHoleStore.getState().previewDrag) useHoleStore.getState().setPreviewDrag(false);
  },
};
