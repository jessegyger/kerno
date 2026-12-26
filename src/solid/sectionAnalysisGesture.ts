import * as THREE from 'three';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import type { PlaneId } from '../sketch/placement';
import { formatSketchMm } from '../sketch/snaps';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { isPlanarFace } from '../viewport/facePullMesh';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { PLANE_FRAME, worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { parseSectionOffsetMm, useSectionAnalysisStore } from './sectionAnalysisSession';

interface SectionDrag {
  arrow: ExtrudeArrow;
  side: 1 | 2;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startOffset: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

interface SectionBallDrag {
  plane: THREE.Plane;
  grabOffset: THREE.Vector3;
}

let drag: SectionDrag | null = null;
let ballDrag: SectionBallDrag | null = null;

function setBallHot(ball: THREE.Group | null | undefined, hot: boolean) {
  const fn = ball?.userData?.setHot as ((v: boolean) => void) | undefined;
  fn?.(hot);
}

function hitSectionBall(host: ToolGestureHost): boolean {
  const ball = host.sectionBall;
  if (!ball || !ball.visible) return false;
  const hits = host.raycaster.intersectObjects(ball.children, true);
  return hits.length > 0;
}

function hitOriginPlane(
  host: ToolGestureHost,
): { plane: PlaneId; point: THREE.Vector3; distance: number } | null {
  if (!host.originGroup || !host.originGroup.visible) return null;
  const hits = host.raycaster.intersectObjects(host.originGroup.children, true);
  for (const hit of hits) {
    const plane = hit.object.userData?.originPlane as PlaneId | undefined;
    if (plane === 'xy' || plane === 'xz' || plane === 'yz') {
      return { plane, point: hit.point.clone(), distance: hit.distance };
    }
  }
  return null;
}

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
  const wpp = worldUnitsPerPixel(
    host.camera,
    host.viewHeight,
    Math.max(host.camera.position.distanceTo(arrow.origin), 1),
  );
  return { screenX, screenY, wpp };
}

function isHitPlanarFace(hit: THREE.Intersection, host: ToolGestureHost): boolean {
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  const geomType = hit.object.userData?.geomType as string | undefined;
  if (geomType === 'plane') return true;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
  });
  if (!face) return geomType === 'plane' || geomType === undefined;
  return isPlanarFace(face as Parameters<typeof isPlanarFace>[0]);
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useSectionAnalysisStore.getState();
  if (!store.active || event.shiftKey) return false;

  // Check the white plane-slide ball between the arrows first so grabbing it is unambiguous.
  if (store.origin && store.normal && hitSectionBall(host)) {
    const n = new THREE.Vector3(...store.normal);
    if (n.lengthSq() > 1e-12) {
      n.normalize();
      const offsetMm = parseSectionOffsetMm(store.offset);
      const anchor =
        (host.sectionBall?.userData?.anchor as THREE.Vector3 | undefined)?.clone() ??
        new THREE.Vector3(...store.origin).addScaledVector(n, offsetMm);
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, anchor);
      const hitPt = new THREE.Vector3();
      const grabOffset = new THREE.Vector3();
      if (host.raycaster.ray.intersectPlane(plane, hitPt)) {
        grabOffset.copy(anchor).sub(hitPt);
      }
      ballDrag = { plane, grabOffset };
      setBallHot(host.sectionBall, true);
      host.setCursor('grabbing');
      return true;
    }
  }

  const live = host.sectionArrows ?? [];
  if (live.length === 0) return false;
  const arrow = arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight);
  if (!arrow) return false;

  const side: 1 | 2 = arrow.side === 2 ? 2 : 1;
  grabDragArrow('section-offset');
  host.setCursor('grabbing');
  const startOffset = parseSectionOffsetMm(store.offset);
  const screen = screenAlong(arrow, host);
  drag = {
    arrow,
    side,
    origin: arrow.origin,
    direction: arrow.direction,
    x: event.clientX,
    y: event.clientY,
    startOffset,
    grabAlong: dragDistance(host.raycaster.ray, arrow.origin, arrow.direction, host.camera),
    screenX: screen.screenX,
    screenY: screen.screenY,
    wpp: screen.wpp,
  };
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  if (ballDrag) {
    const hitPt = new THREE.Vector3();
    if (host.raycaster.ray.intersectPlane(ballDrag.plane, hitPt)) {
      hitPt.add(ballDrag.grabOffset);
      useSectionAnalysisStore.getState().moveArrowAnchor([hitPt.x, hitPt.y, hitPt.z]);
    }
    setBallHot(host.sectionBall, true);
    host.setCursor('grabbing');
    return true;
  }

  if (drag) {
    const along = dragDistance(host.raycaster.ray, drag.origin, drag.direction, host.camera);
    const travel =
      along != null && drag.grabAlong != null
        ? along - drag.grabAlong
        : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
    const nextOffset = drag.side === 2 ? drag.startOffset - travel : drag.startOffset + travel;
    requestDragFocus('section-offset');
    const live = host.sectionArrows ?? [];
    const activeArrow = live.find((a) => a.side === drag!.side) ?? drag.arrow;
    activeArrow.travel = drag.side === 2 ? -nextOffset : nextOffset;
    host.poseArrow?.(activeArrow);
    host.markArrow(live, activeArrow);
    if (host.sectionBall?.userData?.anchor instanceof THREE.Vector3) {
      const normalDir = drag.side === 2 ? drag.direction.clone().negate() : drag.direction;
      (host.sectionBall.userData.anchor as THREE.Vector3)
        .copy(drag.origin)
        .addScaledVector(normalDir, nextOffset);
    }
    host.setCursor('grabbing');
    useSectionAnalysisStore.getState().setOffset(formatSketchMm(nextOffset), 'drag');
    return true;
  }

  if (!useSectionAnalysisStore.getState().active) return false;
  if (hitSectionBall(host)) {
    setBallHot(host.sectionBall, true);
    host.markArrow(host.sectionArrows ?? [], null);
    host.setCursor('move');
    return true;
  }
  setBallHot(host.sectionBall, false);

  const live = host.sectionArrows ?? [];
  const arrow = live.length > 0 ? arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight) : null;
  host.markArrow(live, arrow);
  if (arrow) {
    host.setCursor('grab');
    return true;
  }
  return false;
}

function hitConstructionPlane(
  host: ToolGestureHost,
): { id: string; origin: [number, number, number]; normal: [number, number, number] } | null {
  if (!host.constructionPlaneGroup) return null;
  const hits = host.raycaster.intersectObjects(host.constructionPlaneGroup.children, true);
  for (const hit of hits) {
    const id = hit.object.userData?.constructionPlaneId as string | undefined;
    const origin = hit.object.userData?.planeOrigin as [number, number, number] | undefined;
    const normal = hit.object.userData?.planeNormal as [number, number, number] | undefined;
    if (id && origin && normal) return { id, origin, normal };
  }
  return null;
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useSectionAnalysisStore.getState();
  if (!store.active || event.shiftKey) return false;

  const cp = hitConstructionPlane(host);
  if (cp) {
    store.setPlane(cp.origin, cp.normal);
    store.setHoveredFace(null);
    return true;
  }

  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  const faceHit = hits.find((hit) => solidFaceUserData(hit.object.userData) && isHitPlanarFace(hit, host));
  const originHit = hitOriginPlane(host);

  if (originHit && (!faceHit || originHit.distance < faceHit.distance)) {
    const n = PLANE_FRAME[originHit.plane].normal;
    store.setPlane(
      [originHit.point.x, originHit.point.y, originHit.point.z],
      [n.x, n.y, n.z],
      { atClick: true },
    );
    store.setHoveredFace(null);
    store.setHoveredDatum(null);
    return true;
  }

  if (faceHit) {
    const picked = faceFromHit(faceHit);
    if (picked) {
      const anchor: [number, number, number] = [faceHit.point.x, faceHit.point.y, faceHit.point.z];
      store.setPlane(anchor, picked.normal, { atClick: true });
      store.setHoveredFace(null);
      store.setHoveredDatum(null);
      return true;
    }
  }
  return true;
}

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useSectionAnalysisStore.getState();
  if (!store.active) return false;
  if (event.shiftKey) {
    store.setHoveredFace(null);
    store.setHoveredConstructionId(null);
    store.setHoveredDatum(null);
    return false;
  }
  host.hoverFace?.(null);

  const cp = hitConstructionPlane(host);
  if (cp) {
    store.setHoveredConstructionId(cp.id);
    store.setHoveredFace(null);
    store.setHoveredDatum(null);
    host.setCursor('pointer');
    return true;
  }
  store.setHoveredConstructionId(null);

  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  const faceHit = hits.find((hit) => solidFaceUserData(hit.object.userData) && isHitPlanarFace(hit, host));
  const originHit = hitOriginPlane(host);

  if (originHit && (!faceHit || originHit.distance < faceHit.distance)) {
    store.setHoveredDatum(originHit.plane);
    store.setHoveredFace(null);
    host.setCursor('pointer');
    return true;
  }
  store.setHoveredDatum(null);

  if (faceHit) {
    const picked = faceFromHit(faceHit);
    if (picked) {
      store.setHoveredFace({
        bodyId: picked.bodyId,
        faceName: picked.faceName,
        pickToken: picked.pickToken,
        origin: picked.origin,
        normal: picked.normal,
      });
      host.setCursor('pointer');
      return true;
    }
  }
  store.setHoveredFace(null);
  if (host.cursor() === 'pointer' || host.cursor() === 'grab' || host.cursor() === 'move') {
    host.setCursor('');
  }
  return true;
}

export const sectionAnalysisGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerMove,
  pointerUp(_event, host) {
    if (ballDrag) {
      ballDrag = null;
      setBallHot(host.sectionBall, false);
      host.setCursor('');
    }
    if (drag) {
      drag = null;
      host.setCursor('');
    }
  },
};
