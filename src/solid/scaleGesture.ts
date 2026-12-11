import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { sketchById } from '../sketch/model';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { fromPlaneUv, worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import type { SnapKind } from '../sketch/snaps';
import {
  computeScaleArrowSpecs,
  resolveScaleAnchorPoint,
  resolveScaleFactors,
  type ScaleArrowSpec,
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
  kind: ScaleArrowSpec['kind'];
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

function polylineMidpoint(p: Float32Array, n: number): [number, number, number] {
  if (n <= 2) {
    return [
      (p[0] + p[(n - 1) * 3]) * 0.5,
      (p[1] + p[(n - 1) * 3 + 1]) * 0.5,
      (p[2] + p[(n - 1) * 3 + 2]) * 0.5,
    ];
  }
  let total = 0;
  for (let i = 0; i < n - 1; i += 1) {
    total += Math.hypot(
      p[(i + 1) * 3] - p[i * 3],
      p[(i + 1) * 3 + 1] - p[i * 3 + 1],
      p[(i + 1) * 3 + 2] - p[i * 3 + 2],
    );
  }
  if (total < 1e-9) return [p[0], p[1], p[2]];
  let acc = 0;
  const half = total * 0.5;
  for (let i = 0; i < n - 1; i += 1) {
    const ax = p[i * 3];
    const ay = p[i * 3 + 1];
    const az = p[i * 3 + 2];
    const bx = p[(i + 1) * 3];
    const by = p[(i + 1) * 3 + 1];
    const bz = p[(i + 1) * 3 + 2];
    const seg = Math.hypot(bx - ax, by - ay, bz - az);
    if (acc + seg >= half && seg > 1e-9) {
      const t = (half - acc) / seg;
      return [ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t];
    }
    acc += seg;
  }
  const mid = Math.floor(n / 2);
  return [p[mid * 3], p[mid * 3 + 1], p[mid * 3 + 2]];
}

function closedEdgeCenter(p: Float32Array, n: number): [number, number, number] | null {
  if (n < 8) return null;
  const dx = p[0] - p[(n - 1) * 3];
  const dy = p[1] - p[(n - 1) * 3 + 1];
  const dz = p[2] - p[(n - 1) * 3 + 2];
  if (dx * dx + dy * dy + dz * dz > 0.05 * 0.05) return null;
  const count = n - 1;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < count; i += 1) {
    cx += p[i * 3];
    cy += p[i * 3 + 1];
    cz += p[i * 3 + 2];
  }
  return [cx / count, cy / count, cz / count];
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

  // Derive exact cursor NDC directly from host.raycaster so screen-space distances work identically
  // on both Perspective and Orthographic cameras without any wpp/eye-distance mismatch.
  const sampleDist =
    host.camera instanceof THREE.PerspectiveCamera
      ? Math.min(Math.max(host.camera.near + 1, 1), (host.camera.near + host.camera.far) * 0.5)
      : host.camera instanceof THREE.OrthographicCamera
        ? Math.min(1, Math.max(0.01, (host.camera.far - host.camera.near) * 0.25))
        : 1;
  const cursorNdc = host.raycaster.ray.origin
    .clone()
    .addScaledVector(host.raycaster.ray.direction, sampleDist)
    .project(host.camera);

  const screenPxOf = (pt: [number, number, number]): { px: number; ndcX: number; ndcY: number } | null => {
    const v = new THREE.Vector3(pt[0], pt[1], pt[2]);
    const proj = v.project(host.camera);
    if (!Number.isFinite(proj.x) || !Number.isFinite(proj.y) || proj.z < -1 || proj.z > 1) return null;
    const dx = (proj.x - cursorNdc.x) * 0.5 * host.viewWidth;
    const dy = (proj.y - cursorNdc.y) * 0.5 * host.viewHeight;
    return { px: Math.hypot(dx, dy), ndcX: proj.x, ndcY: proj.y };
  };

  // Exact ray-to-candidate visibility test (works for both Perspective & Orthographic and angled faces).
  const visRay = new THREE.Raycaster();
  const isVisible = (pt: [number, number, number], ndcX: number, ndcY: number): boolean => {
    visRay.setFromCamera(new THREE.Vector2(ndcX, ndcY), host.camera);
    const v = new THREE.Vector3(pt[0], pt[1], pt[2]);
    const distToPt = v.sub(visRay.ray.origin).dot(visRay.ray.direction);
    const hits = intersectUnclipped(visRay, host.solidGroup.children, host.clipPlanes, true);
    const front = hits.find((h) => solidFaceUserData(h.object.userData));
    return !front || distToPt <= front.distance + 0.5;
  };

  interface SnapCandidate {
    point: [number, number, number];
    kind: SnapKind;
    score: number;
    ndcX: number;
    ndcY: number;
    bodyId?: string;
    unscaledPoint?: [number, number, number];
    alwaysVisible?: boolean;
  }

  const maxPx = 16;
  const candidates: SnapCandidate[] = [];
  const seenKeys = new Set<string>();

  const consider = (
    point: [number, number, number],
    kind: SnapKind,
    bonusPx = 0,
    bodyId?: string,
    unscaledPoint?: [number, number, number],
    alwaysVisible = false,
  ) => {
    const scr = screenPxOf(point);
    if (!scr || scr.px > maxPx) return;
    const key = `${kind}|${Math.round(point[0] * 100)},${Math.round(point[1] * 100)},${Math.round(point[2] * 100)}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push({
      point,
      kind,
      score: scr.px - bonusPx,
      ndcX: scr.ndcX,
      ndcY: scr.ndcY,
      bodyId,
      unscaledPoint,
      alwaysVisible,
    });
  };

  // 1. Solid corners (square), true edge midpoints (triangle), and circular edge / planar face centers (circle-cross).
  const kernelSolids = useKernelStore.getState().solids;
  const visibleSolids = host.solids.length > 0 ? host.solids : kernelSolids;
  for (const solid of visibleSolids) {
    if (excludeBodyIds && solid.bodyId && excludeBodyIds.includes(solid.bodyId)) continue;
    for (const edge of solid.edges ?? []) {
      const p = edge.points;
      const n = p.length / 3;
      if (n < 2) continue;
      const rawA: [number, number, number] = [p[0], p[1], p[2]];
      const rawB: [number, number, number] = [p[(n - 1) * 3], p[(n - 1) * 3 + 1], p[(n - 1) * 3 + 2]];
      const isClosedLoop =
        Math.hypot(rawA[0] - rawB[0], rawA[1] - rawB[1], rawA[2] - rawB[2]) < 1e-2 && n >= 8;
      if (!isClosedLoop) {
        consider(mapPoint(rawA, solid.bodyId), 'endpoint', 4, solid.bodyId, rawA);
        consider(mapPoint(rawB, solid.bodyId), 'endpoint', 4, solid.bodyId, rawB);
        const rawMid = polylineMidpoint(p, n);
        consider(mapPoint(rawMid, solid.bodyId), 'midpoint', 3, solid.bodyId, rawMid);
      } else {
        const rawCenter = closedEdgeCenter(p, n);
        if (rawCenter) {
          consider(mapPoint(rawCenter, solid.bodyId), 'center', 3, solid.bodyId, rawCenter);
        }
      }
    }
    const fullSolid = kernelSolids.find((s) => s.bodyId === solid.bodyId);
    for (const face of fullSolid?.faces ?? []) {
      if (face.geomType === 'plane' && face.signature?.centroid) {
        const c = face.signature.centroid;
        consider(mapPoint(c, solid.bodyId), 'center', 1.5, solid.bodyId, c);
      }
    }
  }

  // 2. World origin (0, 0, 0)
  consider([0, 0, 0], 'center', 3, undefined, [0, 0, 0], true);

  // 3. Sketch points (square)
  const skNode = host.sketchNodeAt?.(event);
  if (skNode) {
    const sk = sketchById(useDocumentStore.getState().document, skNode.sketchId);
    if (sk) {
      const w = fromPlaneUv(skNode.uv, sk.plane, sk.placement);
      const pt: [number, number, number] = [w.x, w.y, w.z];
      consider(pt, 'endpoint', 4, undefined, pt, true);
    }
  }

  candidates.sort((a, b) => a.score - b.score);
  for (const cand of candidates) {
    if (cand.alwaysVisible || isVisible(cand.point, cand.ndcX, cand.ndcY)) {
      return {
        point: cand.point,
        kind: cand.kind,
        bodyId: cand.bodyId,
        unscaledPoint: cand.unscaledPoint,
      };
    }
  }

  // 4. Closest visible point along any solid edge / line (X marker)
  if (includeEdgeSlide) {
    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    const tmpOnRay = new THREE.Vector3();
    const tmpOnSeg = new THREE.Vector3();
    const edgeCandidates: Array<{
      point: [number, number, number];
      px: number;
      ndcX: number;
      ndcY: number;
      bodyId?: string;
    }> = [];
    for (const solid of visibleSolids) {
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
          host.raycaster.ray.distanceSqToSegment(tmpA, tmpB, tmpOnRay, tmpOnSeg);
          const pt: [number, number, number] = [tmpOnSeg.x, tmpOnSeg.y, tmpOnSeg.z];
          const scr = screenPxOf(pt);
          if (scr && scr.px < 12) {
            edgeCandidates.push({ point: pt, px: scr.px, ndcX: scr.ndcX, ndcY: scr.ndcY, bodyId: solid.bodyId });
          }
        }
      }
    }
    edgeCandidates.sort((a, b) => a.px - b.px);
    for (const cand of edgeCandidates) {
      if (!isVisible(cand.point, cand.ndcX, cand.ndcY)) continue;
      let unscaledPoint = cand.point;
      if (scaleMat && cand.bodyId && scalingSet.has(cand.bodyId)) {
        const inv = scaleMat.clone().invert();
        const v = new THREE.Vector3(...cand.point).applyMatrix4(inv);
        unscaledPoint = [v.x, v.y, v.z];
      }
      return { point: cand.point, kind: 'onCurve', bodyId: cand.bodyId, unscaledPoint };
    }
  }

  // 5. Fallback: face surface point (X marker)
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
  const specs = computeScaleArrowSpecs(store, host.solids);
  const spec = specs.find((s) => s.id === arrow.side) ?? specs[0];
  if (!spec) return false;

  const inputId =
    spec.kind === 'distance'
      ? 'scale-distance'
      : spec.kind === 'sx'
        ? 'scale-sx'
        : spec.kind === 'sy'
          ? 'scale-sy'
          : spec.kind === 'sz'
            ? 'scale-sz'
            : 'scale-factor';
  grabDragArrow(inputId);
  const startValue =
    spec.kind === 'distance'
      ? Number(store.deltaDistance) || 0
      : spec.kind === 'sx'
        ? Number(store.sx) || 1
        : spec.kind === 'sy'
          ? Number(store.sy) || 1
          : spec.kind === 'sz'
            ? Number(store.sz) || 1
            : Number(store.factor) || 1;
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
    drag.arrow.travel = (nextScale - 1) * drag.baseExtent;
    host.poseArrow?.(drag.arrow);
    if (drag.kind === 'sx' || drag.kind === 'sy' || drag.kind === 'sz') {
      requestDragFocus(`scale-${drag.kind}`);
      store.setAxisFactor(drag.kind, String(nextScale), 'drag');
    } else {
      requestDragFocus('scale-factor');
      store.setFactor(String(nextScale), 'drag');
    }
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
    // Snap directly to another body's face (preferred) or visible edge/vertex — never self-snap onto the moving scaled body.
    const scalingSet = new Set(store.bodies);
    const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const targetHit = hits.find((h) => {
      if (!solidFaceUserData(h.object.userData)) return false;
      const bodyId = (h.object.userData as { bodyId?: string }).bodyId;
      return Boolean(bodyId && !scalingSet.has(bodyId));
    });
    if (targetHit) {
      store.snapRefFaceToPoint([targetHit.point.x, targetHit.point.y, targetHit.point.z]);
      return true;
    }
    const edgeSnap = findScaleSnap(event, host, {
      includeFaceSurface: false,
      includeEdgeSlide: true,
      excludeBodyIds: store.bodies,
    });
    if (edgeSnap) {
      store.snapRefFaceToPoint(edgeSnap.point);
    }
    return true;
  }

  if (store.pickStep === 'refFace') {
    const hit = hitFace(host);
    if (hit) {
      const face = faceFromHit(hit);
      if (face) {
        let pt: [number, number, number] = [hit.point.x, hit.point.y, hit.point.z];
        let normal: [number, number, number] = face.normal;
        const scaleMat = activeScaleMatrix(host);
        const scalingSet = new Set(store.bodies);
        if (scaleMat && scalingSet.has(face.bodyId)) {
          // Map the clicked point back to the unscaled body's starting position so snapping to any target face matches accurately.
          const inv = scaleMat.clone().invert();
          const v = new THREE.Vector3(pt[0], pt[1], pt[2]).applyMatrix4(inv);
          pt = [v.x, v.y, v.z];
        }
        // Prefer the exact unscaled planar face normal from committed solids (important under non-uniform XYZ scaling).
        const solid = useKernelStore.getState().solids.find((s) => s.bodyId === face.bodyId);
        const unscaledFace = solid?.faces.find((f) => f.faceName === face.faceName);
        const frame = unscaledFace?.signature?.frame;
        if (frame && frame.length >= 6) {
          const len = Math.hypot(frame[3], frame[4], frame[5]);
          if (len > 1e-6) {
            normal = [frame[3] / len, frame[4] / len, frame[5] / len];
          }
        }
        store.setRefFace({
          bodyId: face.bodyId,
          faceName: face.faceName,
          point: pt,
          normal,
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
    const scalingSet = new Set(store.bodies);
    const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const hit = hits.find((h) => {
      if (!solidFaceUserData(h.object.userData)) return false;
      const bodyId = (h.object.userData as { bodyId?: string }).bodyId;
      return Boolean(bodyId && !scalingSet.has(bodyId));
    });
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
