import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { sketchById } from '../sketch/model';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { fromPlaneUv, worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import type { SnapKind } from '../sketch/snaps';
import {
  computeScaleArrowSpec,
  resolveScaleAnchorPoint,
  resolveScaleFactors,
  type ScaleSnapHover,
  useScaleStore,
} from './scaleSession';

interface ScaleDrag {
  arrow: ExtrudeArrow;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startValue: number;
  baseExtent: number;
  kind: 'factor' | 'distance';
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let drag: ScaleDrag | null = null;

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

function hitFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData)) ?? null;
}

/**
 * Find the closest snap point under the pointer:
 * - Corner/vertex/endpoint -> 'endpoint' (square)
 * - Edge midpoint -> 'midpoint' (triangle)
 * - Along an edge/line -> 'onCurve' (X)
 * - World origin -> 'origin'
 */
function activeScaleMatrix(host: ToolGestureHost): THREE.Matrix4 | null {
  const s = useScaleStore.getState();
  if (!s.active || s.bodies.length === 0) return null;
  const [sx, sy, sz] = resolveScaleFactors(s);
  if (Math.abs(sx - 1) < 1e-5 && Math.abs(sy - 1) < 1e-5 && Math.abs(sz - 1) < 1e-5) return null;
  const anchorPt = resolveScaleAnchorPoint(s, host.solids);
  const tTo = new THREE.Matrix4().makeTranslation(-anchorPt[0], -anchorPt[1], -anchorPt[2]);
  const sMat = new THREE.Matrix4().makeScale(sx, sy, sz);
  const tBack = new THREE.Matrix4().makeTranslation(anchorPt[0], anchorPt[1], anchorPt[2]);
  return tBack.multiply(sMat).multiply(tTo);
}

function findScaleSnap(
  event: ToolPointer,
  host: ToolGestureHost,
  options: {
    includeFaceSurface?: boolean;
    includeEdgeSlide?: boolean;
    excludeBodyIds?: readonly string[];
  } = {},
): (ScaleSnapHover & { bodyId?: string; unscaledPoint?: [number, number, number] }) | null {
  const { includeFaceSurface = true, includeEdgeSlide = true, excludeBodyIds } = options;
  if (!host.camera) return null;

  const store = useScaleStore.getState();
  const scaleMat = activeScaleMatrix(host);
  const scalingSet = new Set(store.bodies);
  const mapPoint = (pt: [number, number, number], bodyId?: string): [number, number, number] => {
    if (!scaleMat || !bodyId || !scalingSet.has(bodyId)) return pt;
    const v = new THREE.Vector3(pt[0], pt[1], pt[2]).applyMatrix4(scaleMat);
    return [v.x, v.y, v.z];
  };

  // Depth-test against front-most solid face so we NEVER pick occluded points through a solid!
  const frontFace = hitFace(host);
  const maxVisibleDepth = frontFace ? frontFace.distance + 0.35 : Infinity;

  const toScreenDist = (pt: [number, number, number]): number => {
    const v = new THREE.Vector3(pt[0], pt[1], pt[2]);
    const proj = v.clone().project(host.camera);
    if (proj.z < -1 || proj.z > 1) return Infinity;
    const depth = host.camera.position.distanceTo(v);
    if (depth > maxVisibleDepth) return Infinity;
    const distToRay = host.raycaster.ray.distanceToPoint(v);
    const wpp = worldUnitsPerPixel(host.camera, host.viewHeight, Math.max(0.5, depth));
    return distToRay / Math.max(wpp, 1e-6);
  };

  let best: (ScaleSnapHover & { bodyId?: string; unscaledPoint?: [number, number, number] }) | null = null;
  let bestPx = 14;

  const consider = (
    point: [number, number, number],
    kind: SnapKind,
    bonusPx = 0,
    bodyId?: string,
    unscaledPoint?: [number, number, number],
  ) => {
    const px = toScreenDist(point);
    if (px < bestPx - bonusPx) {
      bestPx = px;
      best = { point, kind, bodyId, unscaledPoint };
    }
  };

  // 1. Solid vertices (corners = square) and edge midpoints (triangle), transformed to match visible scaled meshes!
  for (const solid of host.solids) {
    if (excludeBodyIds && solid.bodyId && excludeBodyIds.includes(solid.bodyId)) continue;
    for (const edge of solid.edges ?? []) {
      const p = edge.points;
      const n = p.length / 3;
      if (n < 2) continue;
      const rawA: [number, number, number] = [p[0], p[1], p[2]];
      const rawB: [number, number, number] = [p[(n - 1) * 3], p[(n - 1) * 3 + 1], p[(n - 1) * 3 + 2]];
      consider(mapPoint(rawA, solid.bodyId), 'endpoint', 2, solid.bodyId, rawA);
      consider(mapPoint(rawB, solid.bodyId), 'endpoint', 2, solid.bodyId, rawB);
      const midIdx = Math.floor(n / 2);
      const rawMid: [number, number, number] = [p[midIdx * 3], p[midIdx * 3 + 1], p[midIdx * 3 + 2]];
      consider(mapPoint(rawMid, solid.bodyId), 'midpoint', 1, solid.bodyId, rawMid);
    }
  }

  // 2. Sketch points (square)
  const skNode = host.sketchNodeAt?.(event);
  if (skNode) {
    const sk = sketchById(useDocumentStore.getState().document, skNode.sketchId);
    if (sk) {
      const w = fromPlaneUv(skNode.uv, sk.plane, sk.placement);
      const pt: [number, number, number] = [w.x, w.y, w.z];
      consider(pt, 'endpoint', 2, undefined, pt);
    }
  }

  if (best) return best;

  // 3. Closest point along any visible solid edge / line (X marker)
  if (includeEdgeSlide) {
    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    const tmpOnRay = new THREE.Vector3();
    const tmpOnSeg = new THREE.Vector3();
    let bestEdgePx = 12;
    let bestEdgePt: [number, number, number] | null = null;
    let bestEdgeBodyId: string | undefined;
    for (const solid of host.solids) {
      if (excludeBodyIds && solid.bodyId && excludeBodyIds.includes(solid.bodyId)) continue;
      const useMat = scaleMat && solid.bodyId && scalingSet.has(solid.bodyId) ? scaleMat : null;
      for (const edge of solid.edges ?? []) {
        const p = edge.points;
        const n = p.length / 3;
        for (let i = 0; i < n - 1; i += 1) {
          tmpA.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
          tmpB.set(p[(i + 1) * 3], p[(i + 1) * 3 + 1], p[(i + 1) * 3 + 2]);
          if (useMat) {
            tmpA.applyMatrix4(useMat);
            tmpB.applyMatrix4(useMat);
          }
          const dSq = host.raycaster.ray.distanceSqToSegment(tmpA, tmpB, tmpOnRay, tmpOnSeg);
          const depth = host.camera.position.distanceTo(tmpOnSeg);
          if (depth > maxVisibleDepth) continue;
          const wpp = worldUnitsPerPixel(host.camera, host.viewHeight, Math.max(0.5, depth));
          const px = Math.sqrt(dSq) / Math.max(wpp, 1e-6);
          if (px < bestEdgePx) {
            bestEdgePx = px;
            bestEdgePt = [tmpOnSeg.x, tmpOnSeg.y, tmpOnSeg.z];
            bestEdgeBodyId = solid.bodyId;
          }
        }
      }
    }
    if (bestEdgePt) {
      let unscaledPoint = bestEdgePt;
      if (scaleMat && bestEdgeBodyId && scalingSet.has(bestEdgeBodyId)) {
        const inv = scaleMat.clone().invert();
        const v = new THREE.Vector3(...bestEdgePt).applyMatrix4(inv);
        unscaledPoint = [v.x, v.y, v.z];
      }
      return { point: bestEdgePt, kind: 'onCurve', bodyId: bestEdgeBodyId, unscaledPoint };
    }
  }

  // 4. Fallback: face surface point (X marker)
  if (includeFaceSurface) {
    const face = hitFace(host);
    const bodyId = face?.object.userData?.bodyId as string | undefined;
    if (face && (!excludeBodyIds || !bodyId || !excludeBodyIds.includes(bodyId))) {
      const pt: [number, number, number] = [face.point.x, face.point.y, face.point.z];
      let unscaledPoint = pt;
      if (scaleMat && bodyId && scalingSet.has(bodyId)) {
        const inv = scaleMat.clone().invert();
        const v = new THREE.Vector3(...pt).applyMatrix4(inv);
        unscaledPoint = [v.x, v.y, v.z];
      }
      return { point: pt, kind: 'onCurve', bodyId, unscaledPoint };
    }
  }
  return null;
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useScaleStore.getState();
  if (!store.active || event.shiftKey) return false;
  const live = host.scaleArrows ?? [];
  if (live.length === 0) return false;
  const arrow = arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight);
  if (!arrow) return false;
  const spec = computeScaleArrowSpec(store, host.solids);
  if (!spec) return false;

  const inputId = spec.kind === 'distance' ? 'scale-distance' : 'scale-factor';
  grabDragArrow(inputId);
  const startValue =
    spec.kind === 'distance'
      ? Number(store.deltaDistance) || 0
      : Number(store.mode === 'uniform' ? store.factor : store.sz) || 1;
  const screen = screenAlong(arrow, host);
  store.setHoveredSnap(null);
  store.setHoveredFace(null);
  store.setDragging(true);
  drag = {
    arrow,
    origin: arrow.origin.clone(),
    direction: arrow.direction.clone(),
    x: event.clientX,
    y: event.clientY,
    startValue,
    baseExtent: spec.baseExtent,
    kind: spec.kind,
    grabAlong: dragDistance(host.raycaster.ray, arrow.origin, arrow.direction, host.camera),
    screenX: screen.screenX,
    screenY: screen.screenY,
    wpp: screen.wpp,
  };
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useScaleStore.getState();
  if (drag) {
    if (drag.kind === 'distance' && store.refFace) {
      // Pure smooth arrow drag — NEVER snap to anything while dragging the arrow!
      const rf = store.refFace;
      const along = dragDistance(host.raycaster.ray, drag.origin, drag.direction, host.camera);
      const travel =
        along != null && drag.grabAlong != null
          ? along - drag.grabAlong
          : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
      let nextDelta = drag.startValue + travel;
      // Prevent collapsing or inverting past the start point
      const minScale = 0.05;
      const rawScale = (rf.baseDist + nextDelta) / rf.baseDist;
      if (rawScale < minScale) {
        nextDelta = (minScale - 1) * rf.baseDist;
      }
      const rounded = Math.round(nextDelta * 100) / 100;
      requestDragFocus('scale-distance');
      drag.arrow.travel = rounded;
      host.poseArrow?.(drag.arrow);
      store.setDeltaDistance(String(rounded), 'drag');
      return true;
    }

    const along = dragDistance(host.raycaster.ray, drag.origin, drag.direction, host.camera);
    const travel =
      along != null && drag.grabAlong != null
        ? along - drag.grabAlong
        : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
    const rawScale = drag.startValue + travel / Math.max(drag.baseExtent, 1);
    const nextScale = Math.max(0.05, Math.round(rawScale * 100) / 100);
    requestDragFocus('scale-factor');
    drag.arrow.travel = (nextScale - 1) * drag.baseExtent;
    host.poseArrow?.(drag.arrow);
    store.setFactor(String(nextScale), 'drag');
    return true;
  }

  if (!store.active) return false;
  const live = host.scaleArrows ?? [];
  const arrow = live.length > 0 ? arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight) : null;
  host.markArrow(live, arrow);
  if (arrow) {
    host.setCursor('grab');
    return true;
  }
  return false;
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useScaleStore.getState();
  if (!store.active) return false;

  if (store.pickStep === 'anchorPoint') {
    const snap = findScaleSnap(event, host, { includeFaceSurface: true, includeEdgeSlide: true });
    if (snap) {
      if (store.bodies.length === 0) {
        const hit = hitFace(host);
        const face = hit ? faceFromHit(hit) : null;
        if (face) store.setBodies([face.bodyId]);
        else if (host.solids.length === 1 && host.solids[0].bodyId) store.setBodies([host.solids[0].bodyId]);
      }
      store.setAnchorPoint(snap.unscaledPoint ?? snap.point);
    }
    return true;
  }

  if (store.pickStep === 'snapTarget') {
    // Snap directly to a clicked face (preferred) or visible edge — no stray point snaps!
    const hit = hitFace(host);
    if (hit) {
      store.snapRefFaceToPoint([hit.point.x, hit.point.y, hit.point.z]);
      return true;
    }
    const edgeSnap = findScaleSnap(event, host, { includeFaceSurface: false, includeEdgeSlide: true });
    if (edgeSnap && edgeSnap.kind === 'onCurve') {
      store.snapRefFaceToPoint(edgeSnap.point);
    }
    return true;
  }

  if (store.pickStep === 'refFace') {
    const hit = hitFace(host);
    if (hit) {
      const face = faceFromHit(hit);
      if (face) {
        store.setRefFace({
          bodyId: face.bodyId,
          faceName: face.faceName,
          point: [hit.point.x, hit.point.y, hit.point.z],
          normal: face.normal,
        });
      }
    }
    return true;
  }

  // Default: bodies mode — toggle clicked body
  const hit = hitFace(host);
  if (hit) {
    const face = faceFromHit(hit);
    if (face) store.toggleBody(face.bodyId);
  }
  return true;
}

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useScaleStore.getState();
  if (!store.active) return false;

  if (store.pickStep === 'anchorPoint') {
    host.hoverFace?.(null);
    store.setHoveredBody(null);
    store.setHoveredFace(null);
    const snap = findScaleSnap(event, host, { includeFaceSurface: true, includeEdgeSlide: true });
    store.setHoveredSnap(snap);
    host.setCursor(snap ? 'crosshair' : '');
    return true;
  }

  if (store.pickStep === 'snapTarget') {
    host.hoverFace?.(null);
    store.setHoveredBody(null);
    store.setHoveredSnap(null);
    const hit = hitFace(host);
    const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string } | undefined;
    store.setHoveredFace(
      ud?.bodyId && ud?.faceName
        ? { bodyId: ud.bodyId, faceName: ud.faceName, pickToken: ud.pickToken }
        : null,
    );
    host.setCursor(hit ? 'pointer' : '');
    return true;
  }

  store.setHoveredSnap(null);

  if (store.pickStep === 'refFace') {
    store.setHoveredBody(null);
    host.hoverFace?.(null);
    const hit = hitFace(host);
    const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string } | undefined;
    store.setHoveredFace(
      ud?.bodyId && ud?.faceName
        ? { bodyId: ud.bodyId, faceName: ud.faceName, pickToken: ud.pickToken }
        : null,
    );
    host.setCursor(hit ? 'pointer' : '');
    return true;
  }

  // Default: bodies mode — highlight the WHOLE body, never individual faces!
  host.hoverFace?.(null);
  store.setHoveredFace(null);
  const hit = hitFace(host);
  const ud = hit?.object.userData as { bodyId?: string } | undefined;
  const bodyId = typeof ud?.bodyId === 'string' ? ud.bodyId : null;
  store.setHoveredBody(bodyId);
  host.setCursor(bodyId ? 'pointer' : '');
  return true;
}

export const scaleGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerMove,
  pointerUp() {
    if (drag) {
      useScaleStore.getState().setDragging(false);
      useScaleStore.getState().setHoveredSnap(null);
    }
    drag = null;
  },
};
