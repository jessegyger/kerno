import * as THREE from 'three';
import type { AngleGizmoHandle } from '../construction/angleGizmo';
import { useDocumentStore } from '../core/commands/store';
import { angleDeg, parameterContext } from '../core/expressions/parameters';
import type { TopoRef } from '../core/naming/topoRef';
import { fitCylinderFromMesh } from '../measure/measureMath';
import {
  regionKeysOf,
  useSelectionStore,
} from '../session/selection';
import {
  ToolGesture,
  ToolGestureHost,
  ToolPointer,
} from '../sketch/gesture';
import { loopCentroid } from '../sketch/loops';
import { lineWorld, readSketch } from '../sketch/model';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { isPlanarFace } from '../viewport/facePullMesh';
import { frameVectors, fromPlaneUv } from '../viewport/planes';
import {
  faceFromHit,
  outlineOnFace,
  solidFaceUserData,
} from '../viewport/pointerMath';
import { loopUnderPointer } from '../viewport/regionPointer';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { edgeInfoFromWire, snapRotationAngle } from './moveSnap';
import type { RevolveAxisRef, Vec3 } from './revolveMath';
import { useRevolveStore } from './revolveSession';

interface RevolveAngleDrag {
  side: 1 | 2;
  gizmo: AngleGizmoHandle;
  startAngleDeg: number;
  lastPointerRad: number | null;
  accumRad: number;
  startX: number;
}

let angleDrag: RevolveAngleDrag | null = null;

export function isRevolveGizmoDragging(): boolean {
  return angleDrag !== null;
}

function parseAngleText(text: string, fallback: number): number {
  try {
    const doc = useDocumentStore.getState().document;
    return angleDeg(text.trim() || String(fallback), parameterContext(doc));
  } catch {
    const n = parseFloat(text);
    return Number.isFinite(n) ? n : fallback;
  }
}

function pointerAngleOnRingPlane(
  ray: THREE.Ray,
  gizmo: AngleGizmoHandle,
): number | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
    gizmo.normal,
    gizmo.origin,
  );
  const hit = new THREE.Vector3();
  if (!ray.intersectPlane(plane, hit)) return null;
  const rel = hit.sub(gizmo.origin);
  if (rel.lengthSq() < 1e-8) return null;
  return Math.atan2(rel.dot(gizmo.v), rel.dot(gizmo.u));
}

function isLinearEdgeWire(points: Float32Array): boolean {
  if (points.length < 6) return false;
  if (points.length === 6) return true;
  const ax = points[0];
  const ay = points[1];
  const az = points[2];
  const last = points.length - 3;
  const dx = points[last] - ax;
  const dy = points[last + 1] - ay;
  const dz = points[last + 2] - az;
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

function sketchLineEndpoints(
  sketchId: string,
  lineId: string,
): { start: Vec3; end: Vec3 } | null {
  const doc = useDocumentStore.getState().document;
  const feat = doc.features.find(
    (f) => f.id === sketchId && f.type === 'sketch',
  );
  if (!feat) return null;
  const sketch = readSketch(feat);
  if (!sketch) return null;
  const line = sketch.lines.find((l) => l.id === lineId);
  if (!line) return null;
  const { start, end } = lineWorld(
    sketch.plane,
    line,
    parameterContext(doc),
    sketch.placement,
  );
  if (Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]) < 1e-6) {
    return null;
  }
  return { start, end };
}

function faceTopoRef(
  hit: THREE.Intersection,
  host: ToolGestureHost,
  bodyId: string,
  faceName: string,
): TopoRef | undefined {
  const ud = hit.object.userData as
    | { signature?: TopoRef['signature'] }
    | undefined;
  if (ud?.signature) {
    return {
      kind: 'topo',
      body: bodyId,
      name: faceName,
      signature: ud.signature,
      policy: 'best',
    };
  }
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const entry = solid?.nameTable?.faces.get(faceName);
  if (entry) {
    return {
      kind: 'topo',
      body: bodyId,
      name: entry.name,
      signature: entry.signature,
      policy: 'best',
    };
  }
  return undefined;
}

function edgeTopoRef(
  host: ToolGestureHost,
  bodyId: string,
  edgeName: string,
): TopoRef | undefined {
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const entry = solid?.nameTable?.edges.get(edgeName);
  if (entry) {
    return {
      kind: 'topo',
      body: bodyId,
      name: entry.name,
      signature: entry.signature,
      policy: 'best',
    };
  }
  return undefined;
}

function isHitPlanarFace(
  hit: THREE.Intersection,
  host: ToolGestureHost,
): boolean {
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  const geomType = hit.object.userData?.geomType as string | undefined;
  if (geomType === 'plane') return true;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken
      ? tf.pickToken === pickToken
      : tf.faceName === faceName;
  });
  if (!face) return geomType === 'plane' || geomType === undefined;
  return isPlanarFace(face as Parameters<typeof isPlanarFace>[0]);
}

function hitPlanarSolidFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(
    host.raycaster,
    host.solidGroup.children,
    host.clipPlanes,
    true,
  );
  return (
    hits.find(
      (hit) => solidFaceUserData(hit.object.userData) && isHitPlanarFace(hit, host),
    ) ?? null
  );
}

function hitCylinderSolidFace(
  host: ToolGestureHost,
): {
  bodyId: string;
  faceName: string;
  pickToken?: string;
  origin: Vec3;
  dir: Vec3;
  ref?: TopoRef;
} | null {
  const hits = intersectUnclipped(
    host.raycaster,
    host.solidGroup.children,
    host.clipPlanes,
    true,
  );
  const hit = hits.find((item) => {
    if (!solidFaceUserData(item.object.userData)) return false;
    const gt = item.object.userData?.geomType as string | undefined;
    return gt === 'cylinder' || gt === 'cone';
  });
  if (!hit) return null;
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  if (!bodyId || !faceName) return null;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken
      ? tf.pickToken === pickToken
      : tf.faceName === faceName;
  });
  if (!face) return null;
  const fitted = fitCylinderFromMesh([
    {
      faceName,
      geomType: 'cylinder',
      positions: face.positions,
      normals: face.normals,
      indices: face.indices,
    },
  ]);
  if (!fitted) return null;
  const ref = faceTopoRef(hit, host, bodyId, faceName);
  return {
    bodyId,
    faceName,
    pickToken,
    origin: fitted.axisOrigin,
    dir: fitted.axisDir,
    ...(ref ? { ref } : {}),
  };
}

function hitDatumAxis(
  host: ToolGestureHost,
): 'dat_axis_x' | 'dat_axis_y' | 'dat_axis_z' | null {
  if (!host.constructionAxisGroup || !host.constructionAxisGroup.visible) {
    return null;
  }
  const hits = host.raycaster.intersectObjects(
    host.constructionAxisGroup.children,
    true,
  );
  for (const hit of hits) {
    const id = hit.object.userData?.datumAxisId as
      | 'dat_axis_x'
      | 'dat_axis_y'
      | 'dat_axis_z'
      | undefined;
    if (id) return id;
  }
  return null;
}

function hitAxisTarget(
  event: ToolPointer,
  host: ToolGestureHost,
): RevolveAxisRef | null {
  const edgeRef = host.edgeAt?.(event) ?? null;
  if (edgeRef) {
    const solid = host.solids.find((s) => s.bodyId === edgeRef.bodyId);
    const edge = solid?.edges?.find((e) => e.edgeName === edgeRef.edgeName);
    if (edge && isLinearEdgeWire(edge.points)) {
      const info = edgeInfoFromWire(edge, edgeRef.bodyId);
      if (info) {
        const ref = edgeTopoRef(host, edgeRef.bodyId, edgeRef.edgeName);
        return {
          kind: 'edge',
          body: edgeRef.bodyId,
          edgeName: edgeRef.edgeName,
          start: info.a,
          end: info.b,
          ...(ref ? { edgeRef: ref } : {}),
        };
      }
    }
  }

  const sketchHit = host.sketchCurveAt?.(event) ?? null;
  if (sketchHit) {
    const pts = sketchLineEndpoints(sketchHit.sketchId, sketchHit.lineId);
    if (pts) {
      return {
        kind: 'sketchLine',
        sketchId: sketchHit.sketchId,
        lineId: sketchHit.lineId,
        start: pts.start,
        end: pts.end,
      };
    }
  }

  const axisId = hitDatumAxis(host);
  if (axisId) {
    return { kind: 'datum', id: axisId };
  }

  const cyl = hitCylinderSolidFace(host);
  if (cyl) {
    return {
      kind: 'cylinderFace',
      body: cyl.bodyId,
      faceName: cyl.faceName,
      origin: cyl.origin,
      dir: cyl.dir,
      ...(cyl.ref ? { faceRef: cyl.ref } : {}),
    };
  }

  return null;
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useRevolveStore.getState();
  if (!store.active || event.shiftKey) return false;
  const gizmo = host.revolveAngleGizmo;
  if (!gizmo || !host.dom) return false;

  const extraPx = event.pointerType === 'touch' ? 12 : 0;
  const hitPart = gizmo.hitTestBall(
    event.clientX,
    event.clientY,
    host.camera,
    host.dom,
    extraPx,
  );
  if (!hitPart) return false;

  const side: 1 | 2 = store.span === 'two' && hitPart === 'ball2' ? 2 : 1;
  if (side === 2) store.armAngle2();
  else store.armAngle();
  grabDragArrow(side === 2 ? 'revolve-angle-2' : 'revolve-angle-1');
  const startAngleDeg =
    side === 2
      ? Math.max(0, parseAngleText(store.angle2, 90))
      : parseAngleText(store.angle, store.span === 'two' ? 90 : 360);
  const ptrRad = pointerAngleOnRingPlane(host.raycaster.ray, gizmo);
  angleDrag = {
    side,
    gizmo,
    startAngleDeg,
    lastPointerRad: ptrRad,
    accumRad: 0,
    startX: event.clientX,
  };
  gizmo.setHotBall(side === 2 ? 'ball2' : 'ball1');
  host.setCursor('grabbing');
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useRevolveStore.getState();
  if (angleDrag) {
    const liveGizmo = host.revolveAngleGizmo ?? angleDrag.gizmo;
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

    if (store.span === 'two') {
      const other = Math.max(
        0,
        parseAngleText(angleDrag.side === 1 ? store.angle2 : store.angle, 0),
      );
      const maxAllowed = Math.max(0, 360 - other);
      const raw =
        angleDrag.side === 1
          ? angleDrag.startAngleDeg + deltaDeg
          : angleDrag.startAngleDeg - deltaDeg;
      const clampedRaw = Math.max(0, Math.min(maxAllowed, raw));
      const snapped = Math.max(
        0,
        Math.min(
          maxAllowed,
          snapRotationAngle(clampedRaw, !event.altKey).angleDeg,
        ),
      );
      const rounded = Math.round(snapped * 100) / 100;
      if (angleDrag.side === 2) {
        requestDragFocus('revolve-angle-2');
        liveGizmo.setSecondAngleDeg(rounded);
        liveGizmo.setHotBall('ball2');
        store.setAngle2(String(rounded), 'drag');
      } else {
        requestDragFocus('revolve-angle-1');
        liveGizmo.setAngleDeg(rounded);
        liveGizmo.setHotBall('ball1');
        store.setAngle(String(rounded), 'drag');
      }
    } else {
      const raw = Math.max(-360, Math.min(360, angleDrag.startAngleDeg + deltaDeg));
      let snapped = snapRotationAngle(raw, !event.altKey).angleDeg;
      if (snapped > 360) snapped = 360;
      if (snapped < -360) snapped = -360;
      const rounded = Math.round(snapped * 100) / 100;
      requestDragFocus('revolve-angle-1');
      liveGizmo.setAngleDeg(rounded);
      liveGizmo.setHotBall('ball1');
      store.setAngle(String(rounded), 'drag');
    }

    host.setCursor('grabbing');
    return true;
  }

  if (!store.active) return false;
  const gizmo = host.revolveAngleGizmo;
  if (gizmo && host.dom) {
    const hitPart = gizmo.hitTestBall(
      event.clientX,
      event.clientY,
      host.camera,
      host.dom,
    );
    if (hitPart) {
      gizmo.setHotBall(hitPart);
      host.setCursor('grab');
      return true;
    }
    gizmo.setHotBall(null);
  }
  return false;
}

function fallbackPointerDown(
  event: ToolPointer,
  host: ToolGestureHost,
): boolean {
  const store = useRevolveStore.getState();
  if (!store.active) return false;

  const modifying = event.shiftKey || event.ctrlKey || event.metaKey || Boolean(event.touchShift);
  const chosenKeys = regionKeysOf(useSelectionStore.getState().items);
  const chosenLoop = host.loops.find((l) => chosenKeys.includes(l.key));
  const hasProfile = chosenKeys.length > 0 || !!store.face;

  const region = loopUnderPointer(host.raycaster, host.loops);
  const faceHit = hitPlanarSolidFace(host);

  if (store.pick === 'axis') {
    const pickedAxis = hitAxisTarget(event, host);
    if (pickedAxis) {
      store.setAxis(pickedAxis);
      return true;
    }
    if (!hasProfile) {
      if (region) {
        useSelectionStore.getState().selectFeature(null);
        useSelectionStore.getState().clickRegion(region.loop.key, false);
        store.setFace(null);
        return true;
      }
      if (faceHit) {
        const picked = faceFromHit(faceHit);
        if (picked) {
          picked.outline = outlineOnFace(faceHit, picked.origin, picked.normal);
          const ref = faceTopoRef(faceHit, host, picked.bodyId, picked.faceName);
          store.setFace({ ...picked, ...(ref ? { ref } : {}) });
          return true;
        }
      }
    }
    return true;
  }

  // pick === 'profiles'
  if (hasProfile && !modifying && (!region || chosenKeys.includes(region.loop.key))) {
    const pickedAxis = hitAxisTarget(event, host);
    if (pickedAxis) {
      store.setAxis(pickedAxis);
      store.setPick('axis');
      return true;
    }
  }

  const regionFront = !!region && (!faceHit || region.dist <= faceHit.distance + 0.5);
  const coplanarWithChosen =
    !!chosenLoop &&
    regionFront &&
    (() => {
      const chosenFrame = frameVectors(chosenLoop.plane, chosenLoop.placement);
      const regionFrame = frameVectors(region.loop.plane, region.loop.placement);
      if (Math.abs(chosenFrame.normal.dot(regionFrame.normal)) < 0.999) return false;
      const regionPt = fromPlaneUv(
        loopCentroid(region.loop.uv),
        region.loop.plane,
        region.loop.placement,
      );
      return Math.abs(regionPt.sub(chosenFrame.origin).dot(chosenFrame.normal)) <= 0.5;
    })();

  if (region && (modifying || regionFront || coplanarWithChosen)) {
    useSelectionStore.getState().selectFeature(null);
    useSelectionStore
      .getState()
      .clickRegion(region.loop.key, modifying || coplanarWithChosen);
    store.setFace(null);
    return true;
  }

  if (!modifying && faceHit) {
    const picked = faceFromHit(faceHit);
    if (picked) {
      picked.outline = outlineOnFace(faceHit, picked.origin, picked.normal);
      const ref = faceTopoRef(faceHit, host, picked.bodyId, picked.faceName);
      store.setFace({ ...picked, ...(ref ? { ref } : {}) });
      if (!store.axis) store.setPick('axis');
      return true;
    }
  }

  if (hasProfile && !modifying) {
    const pickedAxis = hitAxisTarget(event, host);
    if (pickedAxis) {
      store.setAxis(pickedAxis);
      store.setPick('axis');
      return true;
    }
  }

  return true;
}

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useRevolveStore.getState();
  if (!store.active) return false;

  if (store.pick === 'axis') {
    useSelectionStore.getState().hoverRegion(null);
    host.hoverFace?.(null);
    updateAxisHover(event, host);
    return true;
  }

  // pick === 'profiles'
  const modifying = event.shiftKey || event.ctrlKey || event.metaKey || Boolean(event.touchShift);
  const chosenKeys = regionKeysOf(useSelectionStore.getState().items);
  const hasProfile = chosenKeys.length > 0 || !!store.face;
  const region = loopUnderPointer(host.raycaster, host.loops);
  const faceHit = hitPlanarSolidFace(host);

  if (
    hasProfile &&
    !modifying &&
    (!region || chosenKeys.includes(region.loop.key))
  ) {
    const hoveredCurve = host.sketchCurveAt?.(event) ?? null;
    const hoveredEdge = host.edgeAt?.(event) ?? null;
    if (hoveredCurve || hoveredEdge) {
      useSelectionStore.getState().hoverRegion(null);
      host.hoverFace?.(null);
      if (updateAxisHover(event, host)) {
        return true;
      }
    }
  }

  const regionFront = !!region && (!faceHit || region.dist <= faceHit.distance + 0.5);
  if (region && regionFront) {
    store.clearHovers();
    useSelectionStore.getState().hoverRegion(region.loop.key);
    host.hoverFace?.(null);
    host.setCursor('pointer');
    return true;
  }
  useSelectionStore.getState().hoverRegion(null);

  if (faceHit) {
    store.clearHovers();
    const token = faceHit.object.userData?.pickToken as string | undefined;
    const faceName = faceHit.object.userData?.faceName as string | undefined;
    host.hoverFace?.(token || faceName || null);
    host.setCursor('pointer');
    return true;
  }
  host.hoverFace?.(null);

  if (hasProfile && updateAxisHover(event, host)) {
    return true;
  }
  store.clearHovers();
  if (host.cursor() === 'pointer' || host.cursor() === 'grab') {
    host.setCursor('');
  }
  return true;
}

function updateAxisHover(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useRevolveStore.getState();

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
        store.setHoveredCylinderFace(null);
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
      store.setHoveredCylinderFace(null);
      host.setCursor('pointer');
      return true;
    }
  }
  store.setHoveredSketchLine(null);

  const axisId = hitDatumAxis(host);
  if (axisId) {
    store.setHoveredDatumAxis(axisId);
    store.setHoveredCylinderFace(null);
    host.setCursor('pointer');
    return true;
  }
  store.setHoveredDatumAxis(null);

  const cyl = hitCylinderSolidFace(host);
  if (cyl) {
    store.setHoveredCylinderFace({
      bodyId: cyl.bodyId,
      faceName: cyl.faceName,
      pickToken: cyl.pickToken,
      origin: cyl.origin,
      dir: cyl.dir,
    });
    host.setCursor('pointer');
    return true;
  }
  store.setHoveredCylinderFace(null);

  if (host.cursor() === 'pointer' || host.cursor() === 'grab') {
    host.setCursor('');
  }
  return false;
}

function pointerUp(_event: ToolPointer, host: ToolGestureHost) {
  if (angleDrag) {
    angleDrag.gizmo.setHotBall(null);
    angleDrag = null;
    host.setCursor('');
  }
}

export const revolveGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerMove,
  pointerUp,
};
