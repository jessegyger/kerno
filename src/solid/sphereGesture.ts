import * as THREE from 'three';
import type { TopoRef } from '../core/naming/topoRef';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import type { PlaneId } from '../sketch/placement';
import { formatSketchMm } from '../sketch/snaps';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { isPlanarFace } from '../viewport/facePullMesh';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import type { PrimitivePlane, Vec3 } from './sphere';
import { parseSphereDiameterMm, useSphereStore } from './sphereSession';

interface SphereRadiusDrag {
  arrow: ExtrudeArrow;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startRadius: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let radiusDrag: SphereRadiusDrag | null = null;

const DATUM_PLANE_FRAMES: Record<PlaneId, { origin: Vec3; x: Vec3; y: Vec3; normal: Vec3 }> = {
  xy: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
  xz: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], normal: [0, -1, 0] },
  yz: { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], normal: [1, 0, 0] },
};

function orthonormalAxes(normal: THREE.Vector3): { x: THREE.Vector3; y: THREE.Vector3; n: THREE.Vector3 } {
  const n = normal.clone().normalize();
  const ref = Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  const x = new THREE.Vector3().crossVectors(ref, n).normalize();
  const y = new THREE.Vector3().crossVectors(n, x).normalize();
  return { x, y, n };
}

export function screenAlong(arrow: ExtrudeArrow, host: ToolGestureHost) {
  const head = arrow.origin.clone().project(host.camera);
  const tip = arrow.origin.clone().add(arrow.direction).project(host.camera);
  let screenX = ((tip.x - head.x) * host.viewWidth) / 2;
  let screenY = (-(tip.y - head.y) * host.viewHeight) / 2;
  const screenLength = Math.hypot(screenX, screenY);
  if (screenLength > 6) {
    screenX /= screenLength;
    screenY /= screenLength;
  } else {
    screenX = 1;
    screenY = 0;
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

function faceTopoRef(hit: THREE.Intersection, host: ToolGestureHost, bodyId: string, faceName: string): TopoRef | null {
  const ud = hit.object.userData as { signature?: TopoRef['signature'] } | undefined;
  if (ud?.signature) {
    return { kind: 'topo', body: bodyId, name: faceName, signature: ud.signature, policy: 'best' };
  }
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const entry = solid?.nameTable?.faces.get(faceName);
  if (entry) {
    return { kind: 'topo', body: bodyId, name: entry.name, signature: entry.signature, policy: 'best' };
  }
  return null;
}

function pickConstructionPlane(host: ToolGestureHost): {
  id: string;
  distance: number;
  plane: PrimitivePlane;
} | null {
  const group = host.constructionPlaneGroup;
  if (!group || !group.visible) return null;
  const hits = host.raycaster.intersectObjects(group.children, true);
  for (const hit of hits) {
    const ud = hit.object.userData as {
      constructionPlaneId?: string;
      origin?: Vec3;
      x?: Vec3;
      y?: Vec3;
      normal?: Vec3;
    };
    if (ud?.constructionPlaneId && ud.origin && ud.x && ud.y && ud.normal) {
      return {
        id: ud.constructionPlaneId,
        distance: hit.distance,
        plane: {
          kind: 'construction',
          constructionId: ud.constructionPlaneId,
          origin: ud.origin,
          x: ud.x,
          y: ud.y,
          normal: ud.normal,
        },
      };
    }
  }
  return null;
}

function pickOriginPlane(host: ToolGestureHost): { plane: PlaneId; distance: number } | null {
  const origin = host.originGroup;
  if (!origin || !origin.visible) return null;
  const hits = host.raycaster.intersectObjects(origin.children, true);
  for (const hit of hits) {
    const plane = hit.object.userData?.originPlane as PlaneId | undefined;
    if (plane) return { plane, distance: hit.distance };
  }
  return null;
}

export function pickBestPlaneUnderPointer(host: ToolGestureHost): {
  plane: PrimitivePlane;
  faceRef: TopoRef | null;
  hover:
    | { kind: 'datum'; datum: PlaneId }
    | { kind: 'construction'; id: string }
    | { kind: 'face'; key: string };
} | null {
  const originHit = pickOriginPlane(host);
  const cplaneHit = pickConstructionPlane(host);

  const solidHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  const planarHit = solidHits.find((h) => solidFaceUserData(h.object.userData) && isHitPlanarFace(h, host)) ?? null;

  const originDist = originHit ? originHit.distance : Infinity;
  const cplaneDist = cplaneHit ? cplaneHit.distance : Infinity;
  const faceDist = planarHit ? planarHit.distance : Infinity;

  if (originHit && originDist <= cplaneDist && originDist <= faceDist) {
    const f = DATUM_PLANE_FRAMES[originHit.plane];
    return {
      plane: { kind: 'datum', datum: originHit.plane, ...f },
      faceRef: null,
      hover: { kind: 'datum', datum: originHit.plane },
    };
  }

  if (cplaneHit && cplaneDist <= faceDist) {
    return {
      plane: cplaneHit.plane,
      faceRef: null,
      hover: { kind: 'construction', id: cplaneHit.id },
    };
  }

  if (planarHit) {
    const ud = planarHit.object.userData as {
      bodyId?: string;
      faceName?: string;
      pickToken?: string;
    };
    const bodyId = ud.bodyId ?? 'body_main';
    const faceName = ud.faceName ?? '';
    const picked = faceFromHit(planarHit);
    const origin: Vec3 = [planarHit.point.x, planarHit.point.y, planarHit.point.z];
    const normalVec = picked
      ? new THREE.Vector3(...picked.normal)
      : planarHit.face
        ? planarHit.face.normal.clone().transformDirection(planarHit.object.matrixWorld).normalize()
        : new THREE.Vector3(0, 0, 1);
    const { x, y, n } = orthonormalAxes(normalVec);
    const key = ud.pickToken || faceName;
    return {
      plane: {
        kind: 'face',
        body: bodyId,
        faceName,
        origin,
        x: [x.x, x.y, x.z],
        y: [y.x, y.y, y.z],
        normal: [n.x, n.y, n.z],
      },
      faceRef: faceTopoRef(planarHit, host, bodyId, faceName),
      hover: { kind: 'face', key },
    };
  }

  return null;
}

export function rayPointOnPlane(
  host: ToolGestureHost,
  plane: PrimitivePlane,
): { point: Vec3; uv: [number, number]; snappedOrigin: boolean } | null {
  const origin = new THREE.Vector3(...plane.origin);
  const normal = new THREE.Vector3(...plane.normal).normalize();
  const xAxis = new THREE.Vector3(...plane.x).normalize();
  const yAxis = new THREE.Vector3(...plane.y).normalize();
  const mathPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
  const hit = new THREE.Vector3();
  if (!host.raycaster.ray.intersectPlane(mathPlane, hit)) return null;

  const delta = hit.clone().sub(origin);
  let u = delta.dot(xAxis);
  let v = delta.dot(yAxis);

  // Snap to plane origin within ~12 screen pixels.
  const distToCam = Math.max(host.camera.position.distanceTo(origin), 1);
  const snapTol = worldUnitsPerPixel(host.camera, host.viewHeight, distToCam) * 12;
  let snappedOrigin = false;
  if (Math.hypot(u, v) <= snapTol) {
    u = 0;
    v = 0;
    snappedOrigin = true;
  } else {
    u = Math.round(u * 100) / 100;
    v = Math.round(v * 100) / 100;
  }

  const world = origin.clone().addScaledVector(xAxis, u).addScaledVector(yAxis, v);
  return {
    point: [world.x, world.y, world.z],
    uv: [u, v],
    snappedOrigin,
  };
}

export const sphereGesture: ToolGesture = {
  preemptPointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const s = useSphereStore.getState();
    if (!s.active || s.step !== 'size') return false;
    const arrows = host.sphereArrows ?? [];
    const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (!hit) return false;

    const currentDiam = parseSphereDiameterMm(s.diameter) ?? 40;
    const startRadius = Math.max(0.5, currentDiam / 2);
    const along = screenAlong(hit, host);
    const grabAlong = dragDistance(host.raycaster.ray, hit.origin, hit.direction, host.camera);

    radiusDrag = {
      arrow: hit,
      origin: hit.origin.clone(),
      direction: hit.direction.clone(),
      x: event.clientX,
      y: event.clientY,
      startRadius,
      grabAlong,
      screenX: along.screenX,
      screenY: along.screenY,
      wpp: along.wpp,
    };

    host.markArrow(arrows, hit);
    host.setCursor('grabbing');
    grabDragArrow('sphere-diameter');
    return true;
  },

  preemptPointerMove: (event: ToolPointer, host: ToolGestureHost) => {
    if (!radiusDrag) return false;
    const nowAlong = dragDistance(host.raycaster.ray, radiusDrag.origin, radiusDrag.direction, host.camera);
    let delta: number;
    if (nowAlong !== null && radiusDrag.grabAlong !== null) {
      delta = nowAlong - radiusDrag.grabAlong;
    } else {
      const dx = event.clientX - radiusDrag.x;
      const dy = event.clientY - radiusDrag.y;
      delta = (dx * radiusDrag.screenX + dy * radiusDrag.screenY) * radiusDrag.wpp;
    }
    const nextRadius = Math.max(0.5, Math.round((radiusDrag.startRadius + delta) * 2) / 2);
    const nextDiameter = nextRadius * 2;
    useSphereStore.getState().setDiameter(formatSketchMm(nextDiameter), 'drag');
    return true;
  },

  preemptPointerUp: (_event: ToolPointer, host: ToolGestureHost) => {
    if (!radiusDrag) return false;
    radiusDrag = null;
    host.setCursor('default');
    requestDragFocus('sphere-diameter');
    return true;
  },

  hoverPointerMove: (_event: ToolPointer, host: ToolGestureHost) => {
    const s = useSphereStore.getState();
    if (!s.active) return false;

    if (s.step === 'pick-plane') {
      const hit = pickBestPlaneUnderPointer(host);
      if (hit) {
        s.setHoverPlane(hit.hover);
        host.hoverFace?.(hit.hover.kind === 'face' ? hit.hover.key : null);
        host.setCursor('pointer');
      } else {
        s.setHoverPlane(null);
        host.hoverFace?.(null);
        host.setCursor('default');
      }
      return true;
    }

    if (s.step === 'pick-center' && s.plane) {
      host.hoverFace?.(null);
      const pt = rayPointOnPlane(host, s.plane);
      s.setHoverCenter(pt);
      host.setCursor(pt ? 'crosshair' : 'default');
      return true;
    }

    if (s.step === 'size') {
      const arrows = host.sphereArrows ?? [];
      const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
      host.markArrow(arrows, hit);
      host.setCursor(hit ? 'grab' : 'default');
      return true;
    }

    return false;
  },

  pointerDown: (_event: ToolPointer, host: ToolGestureHost) => {
    const s = useSphereStore.getState();
    if (!s.active) return false;

    if (s.step === 'pick-plane') {
      const hit = pickBestPlaneUnderPointer(host);
      if (hit) {
        host.hoverFace?.(null);
        s.pickPlane(hit.plane, hit.faceRef);
      }
      return true;
    }

    if (s.step === 'pick-center' && s.plane) {
      const pt = rayPointOnPlane(host, s.plane);
      if (pt) {
        s.pickCenter(pt.uv, pt.point);
      }
      return true;
    }

    return false;
  },
};
