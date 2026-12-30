/**
 * Shared primitive placement & plane-picking helpers (`src/solid/primitivePick.ts`).
 *
 * Used by the declarative Plugin gesture engine as well as Cylinder, Torus, Coil, and Pipe.
 */
import * as THREE from 'three';
import type { TopoRef } from '../core/naming/topoRef';
import type { ToolGestureHost } from '../sketch/gesture';
import type { PlaneId } from '../sketch/placement';
import { isPlanarFace } from '../viewport/facePullMesh';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { snapPrimitivePointOnPlane } from './primitiveSnap';
import type { PrimitivePlane, Vec3 } from './sphere';

export type SphereHoverPlane =
  | { kind: 'datum'; datum: PlaneId }
  | { kind: 'construction'; id: string }
  | { kind: 'face'; key: string };

export interface SphereHoverCenter {
  point: Vec3;
  uv: [number, number];
  snappedOrigin: boolean;
}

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

function faceTopoRef(
  hit: THREE.Intersection,
  host: ToolGestureHost,
  bodyId: string,
  faceName: string,
): TopoRef | null {
  const ud = hit.object.userData as { signature?: TopoRef['signature'] } | undefined;
  if (ud?.signature) {
    return { kind: 'topo', body: bodyId, name: faceName, signature: ud.signature, policy: 'best' };
  }
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const entry = solid?.nameTable?.faces.get(faceName);
  if (entry) {
    // Anchor centroid to the actual hit point if the name table has a shared faceName
    // so downstream topo resolution never jumps to a parallel face elsewhere on the solid.
    const hitPt: Vec3 = [hit.point.x, hit.point.y, hit.point.z];
    const sig = { ...entry.signature, centroid: hitPt };
    return { kind: 'topo', body: bodyId, name: entry.name, signature: sig, policy: 'best' };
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
      planeOrigin?: Vec3;
      planeNormal?: Vec3;
    };
    const origin = ud?.origin ?? ud?.planeOrigin;
    const normal = ud?.normal ?? ud?.planeNormal;
    if (ud?.constructionPlaneId && origin && normal) {
      const basis = ud.x && ud.y ? null : orthonormalAxes(new THREE.Vector3(...normal));
      const x: Vec3 = ud.x ?? [basis!.x.x, basis!.x.y, basis!.x.z];
      const y: Vec3 = ud.y ?? [basis!.y.x, basis!.y.y, basis!.y.z];
      return {
        id: ud.constructionPlaneId,
        distance: hit.distance,
        plane: {
          kind: 'construction',
          constructionId: ud.constructionPlaneId,
          origin,
          x,
          y,
          normal,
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

export function pickBestPlaneUnderPointer(
  host: ToolGestureHost,
  options?: { allowCurvedFaces?: boolean },
): {
  plane: PrimitivePlane;
  faceRef: TopoRef | null;
  hover: SphereHoverPlane;
} | null {
  const originHit = pickOriginPlane(host);
  const cplaneHit = pickConstructionPlane(host);

  const solidHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  const planarHit =
    solidHits.find(
      (h) => solidFaceUserData(h.object.userData) && (options?.allowCurvedFaces || isHitPlanarFace(h, host)),
    ) ?? null;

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
  const mathPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
  const hit = new THREE.Vector3();
  if (!host.raycaster.ray.intersectPlane(mathPlane, hit)) return null;

  return snapPrimitivePointOnPlane(hit, plane, host.camera, host.viewHeight);
}
