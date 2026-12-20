import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { formatSketchMm } from '../sketch/snaps';
import { grabDragArrow } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { holeFaceAxes, useHoleStore } from './holeSession';
import {
  collectSketchHoleSnaps,
  snapHolePoint,
  type HoleSnapHit,
  type HoleSnapPoint,
  type HoleSnapSegment,
} from './holeSnap';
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
  /** World point on `plane` where the pointer grabbed the arrow/ball, so movement is pure delta with zero jump. */
  grabPoint: Vec3;
  plane: THREE.Plane;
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

function snapLists(host: ToolGestureHost, faceCenter?: Vec3): { points: HoleSnapPoint[]; segments: HoleSnapSegment[] } {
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
  if (faceCenter) {
    points.push({ at: faceCenter, kind: 'center' });
  }
  for (const point of solid.points) {
    if (point.kind === 'midpoint') points.push({ at: point.point, kind: 'midpoint' });
    else if (point.kind === 'center') points.push({ at: point.point, kind: 'center' });
    else points.push({ at: point.point, kind: 'point' });
  }
  const segments = sketch.segments.slice();
  for (const item of host.solids) {
    for (const edge of item.edges ?? []) {
      const pts = edge.points;
      if (!pts || pts.length < 6) continue;
      for (let i = 0; i + 5 < pts.length; i += 3) {
        segments.push({
          a: [pts[i]!, pts[i + 1]!, pts[i + 2]!],
          b: [pts[i + 3]!, pts[i + 4]!, pts[i + 5]!],
        });
      }
    }
  }
  return { points, segments };
}

function magnetFor(at: Vec3, host: ToolGestureHost): number {
  const wpp = worldUnitsPerPixel(
    host.camera,
    host.viewHeight,
    Math.max(host.camera.position.distanceTo(new THREE.Vector3(...at)), 1),
  );
  return Math.max(wpp * 16, 0.5);
}

/** Snap a face hit point to corners, edge midpoints, face/circle centers, or sketch entities. */
function snapOnFaceHit(
  hit: THREE.Intersection,
  normal: Vec3,
  host: ToolGestureHost,
  disableSnap: boolean,
): { snapped: HoleSnapHit | null; point: Vec3; faceCenter?: Vec3 } {
  const raw: Vec3 = [hit.point.x, hit.point.y, hit.point.z];
  const ud = hit.object.userData as { bodyId?: string; faceName?: string };
  let faceCenter: Vec3 | undefined;
  const objMesh = hit.object as THREE.Mesh;
  if (objMesh.isMesh && objMesh.geometry) {
    if (!objMesh.geometry.boundingBox) objMesh.geometry.computeBoundingBox();
    if (objMesh.geometry.boundingBox) {
      const c = new THREE.Vector3();
      objMesh.geometry.boundingBox.getCenter(c).applyMatrix4(objMesh.matrixWorld);
      faceCenter = [c.x, c.y, c.z];
    }
  }
  void ud;
  if (disableSnap) return { snapped: null, point: raw, faceCenter };

  const { points, segments } = snapLists(host, faceCenter);
  const magnet = magnetFor(raw, host);
  // Filter points close to the hit face plane so buried opposite-side vertices don't hijack snapping.
  const n = new THREE.Vector3(...normal).normalize();
  const planeTol = Math.max(magnet * 0.65, 0.3);
  const nearPoints = points.filter((p) => {
    const d = (p.at[0] - raw[0]) * n.x + (p.at[1] - raw[1]) * n.y + (p.at[2] - raw[2]) * n.z;
    return Math.abs(d) <= planeTol;
  });
  // Filter segments to those with at least one endpoint near the hit face plane so opposite-side edges never hijack snapping.
  const nearSegments = segments.filter((s) => {
    const da = Math.abs((s.a[0] - raw[0]) * n.x + (s.a[1] - raw[1]) * n.y + (s.a[2] - raw[2]) * n.z);
    const db = Math.abs((s.b[0] - raw[0]) * n.x + (s.b[1] - raw[1]) * n.y + (s.b[2] - raw[2]) * n.z);
    return da <= planeTol || db <= planeTol;
  });
  const snapped = snapHolePoint(raw, nearPoints, nearSegments, magnet);
  if (!snapped) return { snapped: null, point: raw, faceCenter };
  // Project snapped point onto the hit face plane so holes always sit flush on the face.
  const along = (snapped.at[0] - raw[0]) * n.x + (snapped.at[1] - raw[1]) * n.y + (snapped.at[2] - raw[2]) * n.z;
  const projected: Vec3 = [
    snapped.at[0] - n.x * along,
    snapped.at[1] - n.y * along,
    snapped.at[2] - n.z * along,
  ];
  return { snapped: { at: projected, kind: snapped.kind }, point: projected, faceCenter };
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
    store.setHoverSnap(null);
    store.setPreviewDrag(true, 'diameter');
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
    store.setHoverSnap(null);
    store.setPreviewDrag(true, 'depth');
    return true;
  }
  const gizmo = host.holeMoveGizmo;
  if (!gizmo || !host.dom) return false;
  const hit = gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom);
  if (!hit || hit.kind === 'rotate') return false;
  const axes = holeFaceAxes(store.placement.normal);
  const axis = hit.kind === 'translate' ? (hit.axis === 0 ? axes.u : axes.v) : axes.u;
  const startOrigin = store.placement.at;
  const startNormal = new THREE.Vector3(...store.placement.normal).normalize();
  const plane = new THREE.Plane(startNormal, -startNormal.dot(new THREE.Vector3(...startOrigin)));
  const grabHit = host.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
  const grabPoint: Vec3 = grabHit ? [grabHit.x, grabHit.y, grabHit.z] : startOrigin;
  drag = {
    kind: 'move',
    mode: hit.kind === 'free' ? 'free' : 'axis',
    axis,
    origin: startOrigin,
    grabPoint,
    plane,
  };
  gizmo.setHot(hit);
  store.setHoverSnap(null);
  store.setPreviewDrag(true, 'move');
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  if (drag?.kind === 'depth' || drag?.kind === 'diameter') {
    const along = dragDistance(host.raycaster.ray, drag.origin, drag.direction, host.camera);
    const travel =
      along != null && drag.grabAlong != null
        ? along - drag.grabAlong
        : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
    const nextVal = Math.max(drag.kind === 'diameter' ? 0.1 : 0.05, drag.startValue + travel);
    if (drag.kind === 'diameter') {
      drag.arrow.travel = nextVal;
      host.poseArrow?.(drag.arrow);
      useHoleStore.getState().setDiameter(formatSketchMm(nextVal * 2), 'drag');
    } else {
      drag.arrow.travel = nextVal;
      host.poseArrow?.(drag.arrow);
      useHoleStore.getState().setDepth(formatSketchMm(nextVal), 'drag');
    }
    host.setCursor('grabbing');
    return true;
  }
  if (drag?.kind === 'move') {
    const hit = host.raycaster.ray.intersectPlane(drag.plane, new THREE.Vector3());
    if (hit) {
      const store = useHoleStore.getState();
      const dx = hit.x - drag.grabPoint[0];
      const dy = hit.y - drag.grabPoint[1];
      const dz = hit.z - drag.grabPoint[2];
      // Snapping happens on initial placement only. Once placed, dragging moves freely 1:1 with zero jump.
      let nextAt: Vec3 = [drag.origin[0] + dx, drag.origin[1] + dy, drag.origin[2] + dz];
      if (drag.mode === 'axis') {
        const len = Math.hypot(drag.axis[0], drag.axis[1], drag.axis[2]) || 1;
        const ax = drag.axis[0] / len;
        const ay = drag.axis[1] / len;
        const az = drag.axis[2] / len;
        const t = dx * ax + dy * ay + dz * az;
        nextAt = [drag.origin[0] + ax * t, drag.origin[1] + ay * t, drag.origin[2] + az * t];
      }
      store.setHoverSnap(null);
      store.moveActive(nextAt);
    }
    host.setCursor('grabbing');
    return true;
  }
  if (!useHoleStore.getState().active) return false;
  const live = [...(host.holeDiameterArrows ?? []), ...(host.holeArrows ?? [])];
  const arrow = live.length > 0 ? arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight) : null;
  host.markArrow(live, arrow);
  if (arrow) {
    useHoleStore.getState().setHoverSnap(null);
    host.setCursor('grab');
    return true;
  }
  const gizmo = host.holeMoveGizmo;
  if (gizmo && host.dom) {
    const hit = gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom);
    gizmo.setHot(hit && hit.kind !== 'rotate' ? hit : null);
    if (hit && hit.kind !== 'rotate') {
      useHoleStore.getState().setHoverSnap(null);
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
    if (face) {
      const { point } = snapOnFaceHit(hit, face.normal, host, event.shiftKey);
      useHoleStore.getState().placeOnFace({ ...face, origin: point });
    }
  }
  return true;
}

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useHoleStore.getState();
  if (!store.active) return false;
  // Always use crosshair while picking a hole spot (hand cursor is only for dragging arrows/gizmos).
  host.setCursor('crosshair');

  const hit = hitFace(host);
  const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string } | undefined;
  const key = ud?.pickToken || (ud?.bodyId && ud.faceName ? `${ud.bodyId}:${ud.faceName}` : null);
  host.hoverFace?.(hit ? key : null);

  if (hit) {
    const face = faceFromHit(hit);
    if (face) {
      const { snapped, point } = snapOnFaceHit(hit, face.normal, host, event.shiftKey);
      store.setHoverSnap({
        at: point,
        normal: face.normal,
        kind: snapped?.kind ?? 'face',
      });
      return true;
    }
  }
  store.setHoverSnap(null);
  return true;
}

/** Pointer work for the hole tool. Shows crosshair + live snapping for placement; grab hand only on arrows/gizmos. */
export const holeGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerMove,
  pointerUp() {
    drag = null;
    useHoleStore.getState().setHoverSnap(null);
    if (useHoleStore.getState().previewDrag) useHoleStore.getState().setPreviewDrag(false);
  },
};
