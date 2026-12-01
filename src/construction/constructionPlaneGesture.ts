import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import type { TopoRef } from '../core/naming/topoRef';
import { useSelectionStore } from '../session/selection';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import {
  sketchPlaneBeatsFace,
  sketchPlaneUnderRay,
  type SketchPlaneChoice,
  type SketchPlaneTarget,
} from '../sketch/planePick';
import { lineWorld, type SketchParams } from '../sketch/model';
import type { PlaneId } from '../sketch/placement';
import { formatSketchMm } from '../sketch/snaps';
import { edgeInfoFromWire, snapRotationAngle } from '../solid/moveSnap';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { isPlanarFace } from '../viewport/facePullMesh';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import type { AngleGizmoHandle } from './angleGizmo';
import { pickPipePathUnderPointer } from '../solid/pipeGesture';
import { totalPathLength } from '../solid/pipeSession';
import {
  parseConstructionAngleDeg,
  parseConstructionOffsetMm,
  parseConstructionPathRatio,
  useConstructionPlaneStore,
} from './constructionPlaneSession';
import type { Vec3 } from './planes';

interface OffsetDrag {
  arrow: ExtrudeArrow;
  side: 1 | 2;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startDistance: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

interface AngleDrag {
  gizmo: AngleGizmoHandle;
  startAngleDeg: number;
  startPointerRad: number | null;
  lastPointerRad: number | null;
  accumRad: number;
  startX: number;
  startY: number;
}

let offsetDrag: OffsetDrag | null = null;
let angleDrag: AngleDrag | null = null;

export function isAngleGizmoDragging(): boolean {
  return angleDrag !== null;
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

function faceTopoRef(hit: THREE.Intersection, host: ToolGestureHost, bodyId: string, faceName: string): TopoRef | undefined {
  const ud = hit.object.userData as {
    signature?: TopoRef['signature'];
  } | undefined;
  if (ud?.signature) {
    return { kind: 'topo', body: bodyId, name: faceName, signature: ud.signature, policy: 'best' };
  }
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const entry = solid?.nameTable?.faces.get(faceName);
  if (entry) {
    return { kind: 'topo', body: bodyId, name: entry.name, signature: entry.signature, policy: 'best' };
  }
  return undefined;
}

function edgeTopoRef(host: ToolGestureHost, bodyId: string, edgeName: string): TopoRef | undefined {
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const entry = solid?.nameTable?.edges.get(edgeName);
  if (entry) {
    return { kind: 'topo', body: bodyId, name: entry.name, signature: entry.signature, policy: 'best' };
  }
  return undefined;
}

function isLinearEdgeWire(points: Float32Array): boolean {
  if (points.length < 6) return false;
  if (points.length === 6) return true;
  const ax = points[0];
  const ay = points[1];
  const az = points[2];
  const last = points.length - 3;
  const bx = points[last];
  const by = points[last + 1];
  const bz = points[last + 2];
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return false;
  const ux = dx / len;
  const uy = dy / len;
  const uz = dz / len;
  for (let i = 3; i < last; i += 3) {
    const px = points[i] - ax;
    const py = points[i + 1] - ay;
    const pz = points[i + 2] - az;
    const proj = px * ux + py * uy + pz * uz;
    const cx = px - proj * ux;
    const cy = py - proj * uy;
    const cz = pz - proj * uz;
    if (Math.hypot(cx, cy, cz) > 0.05) return false;
  }
  return true;
}

function sketchLineEndpoints(sketchId: string, lineId: string): { start: Vec3; end: Vec3 } | null {
  const doc = useDocumentStore.getState().document;
  const feat = doc.features.find((f) => f.id === sketchId && f.type === 'sketch');
  if (!feat) return null;
  const params = feat.params as unknown as SketchParams | undefined;
  const line = params?.lines?.find((l) => l.id === lineId);
  if (!line) return null;
  const plane = (params?.plane ?? 'xy') as PlaneId;
  const placement = params?.placement;
  const { start, end } = lineWorld(plane, line, parameterContext(doc), placement);
  const len = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
  if (len < 1e-6) return null;
  return { start, end };
}

function pointerAngleOnRingPlane(
  ray: THREE.Ray,
  gizmo: AngleGizmoHandle,
): number | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(gizmo.normal, gizmo.origin);
  const hit = new THREE.Vector3();
  if (!ray.intersectPlane(plane, hit)) return null;
  const rel = hit.sub(gizmo.origin);
  if (rel.lengthSq() < 1e-8) return null;
  return Math.atan2(rel.dot(gizmo.v), rel.dot(gizmo.u));
}

function hitConstructionPlane(host: ToolGestureHost, excludeId: string | null): string | null {
  if (!host.constructionPlaneGroup) return null;
  const hits = host.raycaster.intersectObjects(host.constructionPlaneGroup.children, true);
  for (const hit of hits) {
    const id = hit.object.userData?.constructionPlaneId as string | undefined;
    if (id && id !== excludeId) return id;
  }
  return null;
}

function hitOriginPlane(host: ToolGestureHost): { plane: PlaneId; distance: number } | null {
  if (!host.originGroup || !host.originGroup.visible) return null;
  const hits = host.raycaster.intersectObjects(host.originGroup.children, true);
  for (const hit of hits) {
    const plane = hit.object.userData?.originPlane as PlaneId | undefined;
    if (plane) return { plane, distance: hit.distance };
  }
  return null;
}

function closedSketchPlane(host: ToolGestureHost, faceHit: THREE.Intersection | null): SketchPlaneTarget | null {
  const sketchHit = sketchPlaneUnderRay(host.raycaster, host.loops, useDocumentStore.getState().document);
  if (!sketchHit || !sketchPlaneBeatsFace(sketchHit.dist, faceHit?.distance ?? null)) return null;
  return sketchHit;
}

/** Use the closed sketch's plane as this feature's plane and leave the pick. */
function takeSketchPlane(target: SketchPlaneTarget): void {
  const store = useConstructionPlaneStore.getState();
  const choice: SketchPlaneChoice = target.choice;
  if (choice.kind === 'origin') {
    if (store.tool === 'offset') store.setOffsetWorldPlane(choice.plane);
    else if (store.tool === 'midplane') store.setMidplaneWorldPlane(choice.plane);
    else store.setAngleRefPlane({ kind: 'datum', id: `dat_plane_${choice.plane}` });
    return;
  }
  if (choice.kind === 'datum') {
    const ref = { kind: 'construction' as const, planeId: choice.id };
    if (store.tool === 'offset') store.setOffsetBase(ref);
    else if (store.tool === 'midplane') store.pickMidplaneRef(ref);
    else store.setAngleRefPlane(ref);
    return;
  }
  const face = {
    kind: 'face' as const,
    body: choice.body || `sketch:${target.sketchId}`,
    faceName: choice.faceName || 'plane',
    origin: choice.origin,
    normal: choice.normal,
    ...(choice.faceRef ? { faceRef: choice.faceRef } : {}),
  };
  if (store.tool === 'offset') store.setOffsetBase(face);
  else if (store.tool === 'midplane') store.pickMidplaneRef(face);
  else {
    store.setAngleRefPlane({
      kind: 'face',
      body: face.body,
      faceName: face.faceName,
      origin: face.origin,
      normal: face.normal,
      ...(face.faceRef ? { faceRef: face.faceRef } : {}),
    });
  }
}

function hitDatumAxis(host: ToolGestureHost): 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z' | null {
  if (!host.constructionAxisGroup || !host.constructionAxisGroup.visible) return null;
  const hits = host.raycaster.intersectObjects(host.constructionAxisGroup.children, true);
  for (const hit of hits) {
    const id = hit.object.userData?.datumAxisId as 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z' | undefined;
    if (id) return id;
  }
  return null;
}

function hitPlanarSolidFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData) && isHitPlanarFace(hit, host)) ?? null;
}

function adjacentNormalsForEdge(
  host: ToolGestureHost,
  bodyId: string,
  edgeName: string,
): Vec3[] {
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  if (!solid?.nameTable) return [];
  const edgeEntry = solid.nameTable.edges.get(edgeName);
  if (!edgeEntry) return [];
  const normals: Vec3[] = [];
  for (const faceName of edgeEntry.signature.neighborNames) {
    const faceMesh = solid.faces.find((f) => (f as { faceName?: string }).faceName === faceName);
    if (faceMesh && faceMesh.normals.length >= 3) {
      const len = Math.hypot(faceMesh.normals[0], faceMesh.normals[1], faceMesh.normals[2]);
      if (len > 1e-6) {
        normals.push([
          faceMesh.normals[0] / len,
          faceMesh.normals[1] / len,
          faceMesh.normals[2] / len,
        ]);
      }
    }
  }
  return normals;
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useConstructionPlaneStore.getState();
  if (!store.active || event.shiftKey) return false;

  if (store.tool === 'offset') {
    const live = host.constructionArrows ?? [];
    if (live.length === 0) return false;
    const arrow = arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight);
    if (!arrow) return false;

    const side: 1 | 2 = arrow.side === 2 ? 2 : 1;
    grabDragArrow('construction-offset-distance');
    host.setCursor('grabbing');
    const startDistance = parseConstructionOffsetMm(store.offsetDistance);
    const screen = screenAlong(arrow, host);
    offsetDrag = {
      arrow,
      side,
      origin: arrow.origin,
      direction: arrow.direction,
      x: event.clientX,
      y: event.clientY,
      startDistance,
      grabAlong: dragDistance(host.raycaster.ray, arrow.origin, arrow.direction, host.camera),
      screenX: screen.screenX,
      screenY: screen.screenY,
      wpp: screen.wpp,
    };
    return true;
  }

  // Angle gizmo
  const gizmo = host.constructionAngleGizmo;
  if (!gizmo || !host.dom) return false;
  if (!gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom)) return false;

  grabDragArrow('construction-angle-deg');
  host.setCursor('grabbing');
  gizmo.setHot(true);
  const startAngleDeg = parseConstructionAngleDeg(store.angleValue);
  const startPointerRad = pointerAngleOnRingPlane(host.raycaster.ray, gizmo);
  angleDrag = {
    gizmo,
    startAngleDeg,
    startPointerRad,
    lastPointerRad: startPointerRad,
    accumRad: 0,
    startX: event.clientX,
    startY: event.clientY,
  };
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useConstructionPlaneStore.getState();

  if (offsetDrag) {
    const along = dragDistance(
      host.raycaster.ray,
      offsetDrag.origin,
      offsetDrag.direction,
      host.camera,
    );
    const travel =
      along != null && offsetDrag.grabAlong != null
        ? along - offsetDrag.grabAlong
        : ((event.clientX - offsetDrag.x) * offsetDrag.screenX +
            (event.clientY - offsetDrag.y) * offsetDrag.screenY) *
          offsetDrag.wpp;
    const signedDelta = offsetDrag.side === 2 ? -travel : travel;
    const nextDistance = offsetDrag.startDistance + signedDelta;
    requestDragFocus('construction-offset-distance');
    const live = host.constructionArrows ?? [];
    const activeArrow = live.find((a) => a.side === offsetDrag!.side) ?? offsetDrag.arrow;
    activeArrow.travel = offsetDrag.side === 2 ? -nextDistance : nextDistance;
    host.poseArrow?.(activeArrow);
    host.markArrow(live, activeArrow);
    host.setCursor('grabbing');
    store.setOffsetDistance(formatSketchMm(nextDistance), 'drag');
    return true;
  }

  if (angleDrag) {
    const liveGizmo = host.constructionAngleGizmo ?? angleDrag.gizmo;
    angleDrag.gizmo = liveGizmo;
    const rad = pointerAngleOnRingPlane(host.raycaster.ray, liveGizmo);
    let deltaDeg: number;
    if (rad !== null && angleDrag.lastPointerRad !== null) {
      let step = rad - angleDrag.lastPointerRad;
      while (step > Math.PI) step -= Math.PI * 2;
      while (step < -Math.PI) step += Math.PI * 2;
      angleDrag.accumRad += step;
      angleDrag.lastPointerRad = rad;
      deltaDeg = (angleDrag.accumRad * 180) / Math.PI;
    } else {
      deltaDeg = (event.clientX - angleDrag.startX) * 0.5;
    }
    const rawTotal = angleDrag.startAngleDeg + deltaDeg;
    const snapped = snapRotationAngle(rawTotal, !event.altKey);
    requestDragFocus('construction-angle-deg');
    liveGizmo.setAngleDeg(snapped.angleDeg);
    liveGizmo.setHot(true);
    host.setCursor('grabbing');
    store.setAngleValue(String(snapped.angleDeg), 'drag');
    return true;
  }

  if (!store.active) return false;

  if (store.tool === 'offset') {
    const live = host.constructionArrows ?? [];
    const arrow =
      live.length > 0 ? arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight) : null;
    host.markArrow(live, arrow);
    if (arrow) {
      host.setCursor('grab');
      return true;
    }
  } else {
    const gizmo = host.constructionAngleGizmo;
    if (gizmo && host.dom) {
      const hot = gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom);
      gizmo.setHot(hot);
      if (hot) {
        host.setCursor('grab');
        return true;
      }
    }
  }
  return false;
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useConstructionPlaneStore.getState();
  if (!store.active || event.shiftKey) return false;

  if (store.tool === 'offset' || store.tool === 'midplane') {
    const planeId = hitConstructionPlane(host, store.editingId);
    if (planeId) {
      const ref = { kind: 'construction' as const, planeId };
      if (store.tool === 'offset') store.setOffsetBase(ref);
      else store.pickMidplaneRef(ref);
      store.clearHovers();
      return true;
    }
    const faceHit = hitPlanarSolidFace(host);
    const sketchHit = closedSketchPlane(host, faceHit);
    if (sketchHit) {
      takeSketchPlane(sketchHit);
      store.clearHovers();
      useSelectionStore.getState().hoverRegion(null);
      return true;
    }
    if (faceHit) {
      const picked = faceFromHit(faceHit);
      if (picked) {
        const ref = faceTopoRef(faceHit, host, picked.bodyId, picked.faceName);
        const faceRef = {
          kind: 'face' as const,
          body: picked.bodyId,
          faceName: picked.faceName,
          origin: picked.origin,
          normal: picked.normal,
          ...(ref ? { faceRef: ref } : {}),
        };
        if (store.tool === 'offset') store.setOffsetBase(faceRef);
        else store.pickMidplaneRef(faceRef);
        store.clearHovers();
        return true;
      }
    }
    const originPlane = hitOriginPlane(host);
    if (originPlane) {
      if (store.tool === 'offset') store.setOffsetWorldPlane(originPlane.plane);
      else store.setMidplaneWorldPlane(originPlane.plane);
      store.clearHovers();
      return true;
    }
    return true;
  }

  // Plane at Angle: either picking reference plane or picking axis/edge/sketch line
  if (store.angleRefPicking) {
    const planeId = hitConstructionPlane(host, store.editingId);
    if (planeId) {
      store.setAngleRefPlane({ kind: 'construction', planeId });
      store.clearHovers();
      return true;
    }
    const faceHit = hitPlanarSolidFace(host);
    const sketchHit = closedSketchPlane(host, faceHit);
    if (sketchHit) {
      takeSketchPlane(sketchHit);
      store.clearHovers();
      useSelectionStore.getState().hoverRegion(null);
      return true;
    }
    if (faceHit) {
      const picked = faceFromHit(faceHit);
      if (picked) {
        const ref = faceTopoRef(faceHit, host, picked.bodyId, picked.faceName);
        store.setAngleRefPlane({
          kind: 'face',
          body: picked.bodyId,
          faceName: picked.faceName,
          origin: picked.origin,
          normal: picked.normal,
          ...(ref ? { faceRef: ref } : {}),
        });
        store.clearHovers();
        return true;
      }
    }
    const originPlane = hitOriginPlane(host);
    if (originPlane) {
      store.setAngleRefPlane({ kind: 'datum', id: `dat_plane_${originPlane.plane}` });
      store.clearHovers();
      return true;
    }
    return true;
  }

  // Pick linear edge
  const edgeRef = host.edgeAt?.(event) ?? null;
  if (edgeRef) {
    const solid = host.solids.find((s) => s.bodyId === edgeRef.bodyId);
    const edge = solid?.edges?.find((e) => e.edgeName === edgeRef.edgeName);
    if (edge && isLinearEdgeWire(edge.points)) {
      const info = edgeInfoFromWire(edge, edgeRef.bodyId);
      if (info) {
        const ref = edgeTopoRef(host, edgeRef.bodyId, edgeRef.edgeName);
        const normals = adjacentNormalsForEdge(host, edgeRef.bodyId, edgeRef.edgeName);
        store.setAngleAxis(
          {
            kind: 'edge',
            body: edgeRef.bodyId,
            edgeName: edgeRef.edgeName,
            start: info.a,
            end: info.b,
            ...(ref ? { edgeRef: ref } : {}),
          },
          normals,
        );
        store.clearHovers();
        return true;
      }
    }
  }

  // Pick sketch line
  const sketchHit = host.sketchCurveAt?.(event) ?? null;
  if (sketchHit) {
    const pts = sketchLineEndpoints(sketchHit.sketchId, sketchHit.lineId);
    if (pts) {
      store.setAngleAxis({
        kind: 'sketchLine',
        sketchId: sketchHit.sketchId,
        lineId: sketchHit.lineId,
        start: pts.start,
        end: pts.end,
      });
      store.clearHovers();
      return true;
    }
  }

  // Pick origin axis (X/Y/Z)
  const axisId = hitDatumAxis(host);
  if (axisId) {
    store.setAngleWorldAxis(axisId);
    store.clearHovers();
    return true;
  }

  return true;
}

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useConstructionPlaneStore.getState();
  if (!store.active) return false;
  if (event.shiftKey) {
    store.clearHovers();
    return false;
  }

  if (store.tool === 'offset' || store.tool === 'midplane' || store.angleRefPicking) {
    const planeId = hitConstructionPlane(host, store.editingId);
    if (planeId) {
      useSelectionStore.getState().hoverRegion(null);
      store.setHoveredConstructionId(planeId);
      store.setHoveredFace(null);
      store.setHoveredDatum(null);
      host.setCursor('pointer');
      return true;
    }
    store.setHoveredConstructionId(null);

    const faceHit = hitPlanarSolidFace(host);
    const sketchHit = closedSketchPlane(host, faceHit);
    if (sketchHit) {
      store.setHoveredFace(null);
      store.setHoveredDatum(null);
      useSelectionStore.getState().hoverRegion(sketchHit.loopKey);
      host.setCursor('pointer');
      return true;
    }
    useSelectionStore.getState().hoverRegion(null);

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
        store.setHoveredDatum(null);
        host.setCursor('pointer');
        return true;
      }
    }
    store.setHoveredFace(null);

    const originPlane = hitOriginPlane(host);
    if (originPlane) {
      store.setHoveredDatum(originPlane.plane);
      host.setCursor('pointer');
      return true;
    }
    store.setHoveredDatum(null);
    if (host.cursor() === 'pointer' || host.cursor() === 'grab') host.setCursor('');
    return true;
  }

  // Plane at Angle axis picking hover
  const edgeRef = host.edgeAt?.(event) ?? null;
  if (edgeRef) {
    const solid = host.solids.find((s) => s.bodyId === edgeRef.bodyId);
    const edge = solid?.edges?.find((e) => e.edgeName === edgeRef.edgeName);
    if (edge && isLinearEdgeWire(edge.points)) {
      const info = edgeInfoFromWire(edge, edgeRef.bodyId);
      if (info) {
        store.setHoveredEdge({
          bodyId: edgeRef.bodyId,
          edgeName: edgeRef.edgeName,
          start: info.a,
          end: info.b,
        });
        store.setHoveredSketchLine(null);
        store.setHoveredDatumAxis(null);
        host.setCursor('pointer');
        return true;
      }
    }
  }
  store.setHoveredEdge(null);

  const sketchHit = host.sketchCurveAt?.(event) ?? null;
  if (sketchHit) {
    const pts = sketchLineEndpoints(sketchHit.sketchId, sketchHit.lineId);
    if (pts) {
      store.setHoveredSketchLine({
        sketchId: sketchHit.sketchId,
        lineId: sketchHit.lineId,
        start: pts.start,
        end: pts.end,
      });
      store.setHoveredDatumAxis(null);
      host.setCursor('pointer');
      return true;
    }
  }
  store.setHoveredSketchLine(null);

  const axisId = hitDatumAxis(host);
  if (axisId) {
    store.setHoveredDatumAxis(axisId);
    host.setCursor('pointer');
    return true;
  }
  store.setHoveredDatumAxis(null);

  if (host.cursor() === 'pointer' || host.cursor() === 'grab') host.setCursor('');
  return true;
}

export const offsetPlaneGesture: ToolGesture = {
  claimPointerDown: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'offset' && claimPointerDown(e, h),
  claimPointerMove: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'offset' && claimPointerMove(e, h),
  fallbackPointerDown: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'offset' && fallbackPointerDown(e, h),
  pointerMove: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'offset' && pointerMove(e, h),
  pointerUp(_event, host) {
    if (offsetDrag) {
      offsetDrag = null;
      host.setCursor('');
    }
  },
};

export const anglePlaneGesture: ToolGesture = {
  claimPointerDown: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'angle' && claimPointerDown(e, h),
  claimPointerMove: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'angle' && claimPointerMove(e, h),
  fallbackPointerDown: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'angle' && fallbackPointerDown(e, h),
  pointerMove: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'angle' && pointerMove(e, h),
  pointerUp(event, host) {
    if (angleDrag) {
      const liveGizmo = host.constructionAngleGizmo ?? angleDrag.gizmo;
      const stillHovered = Boolean(
        host.dom && liveGizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom),
      );
      liveGizmo.setHot(stillHovered);
      angleDrag = null;
      host.setCursor(stillHovered ? 'grab' : '');
    }
  },
};

export const midplanePlaneGesture: ToolGesture = {
  claimPointerDown: () => false,
  claimPointerMove: () => false,
  fallbackPointerDown: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'midplane' && fallbackPointerDown(e, h),
  pointerMove: (e, h) =>
    useConstructionPlaneStore.getState().tool === 'midplane' && pointerMove(e, h),
};

interface PathDistanceDrag {
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startRatio: number;
  totalLen: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let pathDrag: PathDistanceDrag | null = null;

function closestRatioOnPolyline(
  ray: THREE.Ray,
  points: Vec3[],
  closed: boolean,
): number | null {
  if (points.length < 2) return null;
  const count = closed ? points.length : points.length - 1;
  let total = 0;
  const segLens: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    segLens.push(l);
    total += l;
  }
  if (total < 1e-6) return 0;

  let bestSq = Infinity;
  let bestDist = 0;
  let acc = 0;
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const cRay = new THREE.Vector3();
  const cSeg = new THREE.Vector3();

  for (let i = 0; i < count; i += 1) {
    const l = segLens[i];
    if (l < 1e-6) continue;
    const a = points[i];
    const b = points[(i + 1) % points.length];
    va.set(a[0], a[1], a[2]);
    vb.set(b[0], b[1], b[2]);
    const sq = ray.distanceSqToSegment(va, vb, cRay, cSeg);
    if (sq < bestSq) {
      bestSq = sq;
      const localD = Math.max(0, Math.min(l, cSeg.distanceTo(va)));
      bestDist = acc + localD;
    }
    acc += l;
  }
  return Math.max(0, Math.min(1, bestDist / total));
}

export const alongPathPlaneGesture: ToolGesture = {
  claimPointerDown: (event, host) => {
    const store = useConstructionPlaneStore.getState();
    if (!store.active || store.tool !== 'alongPath' || !store.pathRef) return false;
    const live = host.constructionArrows ?? [];
    if (live.length === 0) return false;
    const arrow = arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight);
    if (!arrow) return false;
    const totalLen = Math.max(totalPathLength(store.pathRef.points, Boolean(store.pathRef.closed)), 1);
    const startRatio = parseConstructionPathRatio(store.pathDistance);
    const screen = screenAlong(arrow, host);
    const grabAlong = dragDistance(host.raycaster.ray, arrow.origin, arrow.direction, host.camera);
    pathDrag = {
      origin: arrow.origin.clone(),
      direction: arrow.direction.clone(),
      x: event.clientX,
      y: event.clientY,
      startRatio,
      totalLen,
      grabAlong,
      screenX: screen.screenX,
      screenY: screen.screenY,
      wpp: screen.wpp,
    };
    grabDragArrow('construction-path-distance');
    host.markArrow(live, arrow);
    host.setCursor('grabbing');
    return true;
  },

  claimPointerMove: (event, host) => {
    if (!pathDrag) return false;
    const store = useConstructionPlaneStore.getState();
    let raw: number;
    const directRatio = store.pathRef
      ? closestRatioOnPolyline(host.raycaster.ray, store.pathRef.points, Boolean(store.pathRef.closed))
      : null;
    if (directRatio !== null) {
      raw = directRatio;
    } else {
      const along = dragDistance(host.raycaster.ray, pathDrag.origin, pathDrag.direction, host.camera);
      const travel =
        along != null && pathDrag.grabAlong != null
          ? along - pathDrag.grabAlong
          : ((event.clientX - pathDrag.x) * pathDrag.screenX +
              (event.clientY - pathDrag.y) * pathDrag.screenY) *
            pathDrag.wpp;
      raw = Math.max(0, Math.min(1, pathDrag.startRatio + travel / pathDrag.totalLen));
    }
    const clamped = Math.max(0, Math.min(1, Math.round(raw * 1000) / 1000));
    requestDragFocus('construction-path-distance');
    host.setCursor('grabbing');
    store.setPathDistance(String(clamped), 'drag');
    return true;
  },

  fallbackPointerDown: (_event, host) => {
    const store = useConstructionPlaneStore.getState();
    if (!store.active || store.tool !== 'alongPath') return false;
    const picked = pickPipePathUnderPointer(host);
    if (picked) {
      store.setPathRef({
        kind: picked.kind,
        sketchId: picked.sketchId,
        itemIds: picked.itemIds,
        bodyId: picked.bodyId,
        edgeName: picked.edgeName,
        edgeNames: picked.edgeNames,
        edgeRef: picked.edgeRef,
        points: picked.points,
        closed: picked.closed,
      });
      return true;
    }
    return false;
  },

  pointerMove: (_event, host) => {
    const store = useConstructionPlaneStore.getState();
    if (!store.active || store.tool !== 'alongPath') return false;
    const live = host.constructionArrows ?? [];
    if (store.pathRef && live.length > 0) {
      const arrow = arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight);
      host.markArrow(live, arrow);
      if (arrow) {
        store.setHoveredPath(null);
        host.setCursor('grab');
        return true;
      }
    }
    const hovered = pickPipePathUnderPointer(host);
    store.setHoveredPath(
      hovered
        ? {
            kind: hovered.kind,
            sketchId: hovered.sketchId,
            itemIds: hovered.itemIds,
            bodyId: hovered.bodyId,
            edgeName: hovered.edgeName,
            edgeNames: hovered.edgeNames,
            edgeRef: hovered.edgeRef,
            points: hovered.points,
            closed: hovered.closed,
          }
        : null,
    );
    host.setCursor(hovered ? 'pointer' : 'default');
    return true;
  },

  pointerUp: (_event, host) => {
    if (pathDrag) {
      pathDrag = null;
      host.setCursor('');
      requestDragFocus('construction-path-distance');
    }
  },
};
