import * as THREE from 'three';
import { placementOnFace } from '../sketch/placement';
import { signatureFromOrigin, topoFaceRef } from '../core/naming/topoRef';
import type { GeomSignature } from '../core/document/types';
import { PickedFace } from '../session/selection';
import type { BatchedFaceMeta } from './batchedSolid';
import { coplanarFaceGroups } from './coplanarFaces';
import { unifiedFaceOutlineUv } from './faceOutline';
import { ExtrudeArrow } from './loopFill';
import { toPlaneUv, worldUnitsPerPixel } from './planes';

function closestRaySegment(ray: THREE.Ray, a: THREE.Vector3, b: THREE.Vector3) {
  const ab = b.clone().sub(a);
  const ao = ray.origin.clone().sub(a);
  const dir = ray.direction;
  const along = dir.dot(ab);
  const span = ab.dot(ab);
  const fromRay = dir.dot(ao);
  const fromSeg = ab.dot(ao);
  const denom = along * along - span;
  let t = Math.abs(denom) < 1e-8 ? 0 : (along * fromRay - fromSeg) / denom;
  t = Math.max(0, Math.min(1, t));
  const s = t * along - fromRay;
  const onRay = ray.origin.clone().addScaledVector(dir, s);
  const onSeg = a.clone().addScaledVector(ab, t);
  return { dist: onRay.distanceTo(onSeg), point: onSeg };
}

export function arrowUnderPointer(
  raycaster: THREE.Raycaster,
  arrows: ExtrudeArrow[],
  camera: THREE.Camera,
  height: number,
): ExtrudeArrow | null {
  let best: { arrow: ExtrudeArrow; px: number } | null = null;
  for (const arrow of arrows) {
    const hit = closestRaySegment(raycaster.ray, arrow.a, arrow.b);
    const wpp = worldUnitsPerPixel(camera, height, Math.max(camera.position.distanceTo(hit.point), 0.05));
    const px = hit.dist / Math.max(wpp, 1e-6);
    if (px > 14) continue;
    if (!best || px < best.px) best = { arrow, px };
  }
  return best?.arrow ?? null;
}

export function dragDistance(ray: THREE.Ray, origin: THREE.Vector3, axis: THREE.Vector3, camera: THREE.Camera): number | null {
  const camDir = new THREE.Vector3();
  camera.getWorldDirection(camDir);
  const side = new THREE.Vector3().crossVectors(axis, camDir);
  if (side.lengthSq() < 1e-8) side.crossVectors(axis, new THREE.Vector3(0, 0, 1));
  if (side.lengthSq() < 1e-8) return null;
  side.normalize();
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3().crossVectors(side, axis).normalize(), origin);
  const hit = ray.intersectPlane(plane, new THREE.Vector3());
  if (!hit) return null;
  return hit.sub(origin).dot(axis);
}

export interface PerpFootprintBox {
  u: THREE.Vector3;
  v: THREE.Vector3;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

function perpFrame(normal: THREE.Vector3) {
  const up = Math.abs(normal.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(up, normal).normalize();
  const v = new THREE.Vector3().crossVectors(normal, u).normalize();
  return { u, v };
}

export function faceFootprintBox(
  solids: {
    bodyId?: string;
    faces: {
      faceName?: string;
      pickToken?: string;
      positions: Float32Array;
      signature?: { centroid?: [number, number, number] };
    }[];
  }[],
  pickedFaces: { bodyId: string; faceName: string; pickToken?: string; origin: [number, number, number] }[],
  normal: THREE.Vector3,
): PerpFootprintBox | null {
  if (pickedFaces.length === 0) return null;
  const { u, v } = perpFrame(normal);
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (const picked of pickedFaces) {
    const solid = solids.find((s) => s.bodyId === picked.bodyId);
    if (!solid) continue;
    let face =
      (picked.pickToken && solid.faces.find((f) => f.pickToken === picked.pickToken)) ||
      (picked.faceName && solid.faces.find((f) => f.faceName === picked.faceName)) ||
      null;
    if (!face) {
      let best = Infinity;
      for (const candidate of solid.faces) {
        const c = candidate.signature?.centroid;
        if (!c) continue;
        const d = Math.hypot(c[0] - picked.origin[0], c[1] - picked.origin[1], c[2] - picked.origin[2]);
        if (d < best) {
          best = d;
          face = candidate;
        }
      }
    }
    if (!face) continue;
    const pos = face.positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const uu = pos[i] * u.x + pos[i + 1] * u.y + pos[i + 2] * u.z;
      const vv = pos[i] * v.x + pos[i + 1] * v.y + pos[i + 2] * v.z;
      if (uu < uMin) uMin = uu;
      if (uu > uMax) uMax = uu;
      if (vv < vMin) vMin = vv;
      if (vv > vMax) vMax = vv;
    }
  }
  return Number.isFinite(uMin) ? { u, v, uMin, uMax, vMin, vMax } : null;
}

export function meetingGaps(
  solids: { faces: { positions: Float32Array; normals: Float32Array }[] }[],
  origin: THREE.Vector3,
  normal: THREE.Vector3,
  sourceBox?: PerpFootprintBox | null,
): number[] {
  const gaps: number[] = [];
  for (const solid of solids) {
    for (const face of solid.faces) {
      const pos = face.positions;
      const nrm = face.normals;
      if (!pos?.length || !nrm?.length) continue;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let nx = 0;
      let ny = 0;
      let nz = 0;
      const count = pos.length / 3;
      for (let i = 0; i < pos.length; i += 3) {
        sx += pos[i];
        sy += pos[i + 1];
        sz += pos[i + 2];
        nx += nrm[i];
        ny += nrm[i + 1];
        nz += nrm[i + 2];
      }
      const align = (nx * normal.x + ny * normal.y + nz * normal.z) / count;
      // The wall being pulled meets a face in front of it.
      // That face can point back at the pull, or the same way, when two walls become one.
      if (align < 0.999 && align > -0.999) continue;
      if (sourceBox) {
        let iuMin = Infinity;
        let iuMax = -Infinity;
        let ivMin = Infinity;
        let ivMax = -Infinity;
        for (let i = 0; i < pos.length; i += 3) {
          const uu = pos[i] * sourceBox.u.x + pos[i + 1] * sourceBox.u.y + pos[i + 2] * sourceBox.u.z;
          const vv = pos[i] * sourceBox.v.x + pos[i + 1] * sourceBox.v.y + pos[i + 2] * sourceBox.v.z;
          if (uu < iuMin) iuMin = uu;
          if (uu > iuMax) iuMax = uu;
          if (vv < ivMin) ivMin = vv;
          if (vv > ivMax) ivMax = vv;
        }
        const du = Math.max(0, sourceBox.uMin - iuMax, iuMin - sourceBox.uMax);
        const dv = Math.max(0, sourceBox.vMin - ivMax, ivMin - sourceBox.vMax);
        const maxPerpGap = align < -0.999 ? 0.1 : 1.0;
        if (du > maxPerpGap || dv > maxPerpGap) continue;
      }
      const gap =
        ((sx / count) - origin.x) * normal.x + ((sy / count) - origin.y) * normal.y + ((sz / count) - origin.z) * normal.z;
      if (gap > 0.05) gaps.push(gap);
    }
  }
  return gaps;
}

export function outlineOnFace(
  hit: THREE.Intersection,
  origin: [number, number, number],
  normal: [number, number, number],
): [number, number][][] {
  const mesh = hit.object as THREE.Mesh;
  const position = mesh.geometry?.getAttribute('position');
  const index = mesh.geometry?.getIndex();
  if (!position || !index) return [];
  const bodyId = mesh.userData?.bodyId as string | undefined;
  const groupMeshes: { positions: ArrayLike<number>; indices: ArrayLike<number> }[] = [];
  if (mesh.userData?.batchedSolid === true) {
    const triToFace = mesh.userData.triToFace as Int32Array | undefined;
    const hitTri = typeof hit.faceIndex === 'number' ? hit.faceIndex : -1;
    const targetFaceIdx = triToFace && hitTri >= 0 && hitTri < triToFace.length ? triToFace[hitTri] : -1;
    if (triToFace && targetFaceIdx >= 0) {
      const idxArr = index.array as ArrayLike<number>;
      const faceIdxList: number[] = [];
      for (let t = 0; t < triToFace.length; t += 1) {
        if (triToFace[t] === targetFaceIdx) {
          const base = t * 3;
          faceIdxList.push(idxArr[base], idxArr[base + 1], idxArr[base + 2]);
        }
      }
      if (faceIdxList.length >= 3) {
        groupMeshes.push({ positions: position.array as ArrayLike<number>, indices: faceIdxList });
      }
    }
  } else if (bodyId && mesh.parent) {
    const siblings: { mesh: THREE.Mesh; positions: ArrayLike<number>; normals: ArrayLike<number>; indices: ArrayLike<number> }[] = [];
    for (const child of mesh.parent.children) {
      const m = child as THREE.Mesh;
      if (m.userData?.bodyId !== bodyId || !m.geometry) continue;
      const pos = m.geometry.getAttribute('position');
      const nrm = m.geometry.getAttribute('normal');
      const idx = m.geometry.getIndex();
      if (pos && nrm && idx) siblings.push({ mesh: m, positions: pos.array as ArrayLike<number>, normals: nrm.array as ArrayLike<number>, indices: idx.array as ArrayLike<number> });
    }
    const selfIdx = siblings.findIndex((s) => s.mesh === mesh);
    if (selfIdx >= 0) {
      const groups = coplanarFaceGroups(siblings);
      const targetGroup = groups[selfIdx];
      for (let i = 0; i < siblings.length; i += 1) {
        if (groups[i] === targetGroup) groupMeshes.push(siblings[i]);
      }
    }
  }
  if (groupMeshes.length === 0) {
    groupMeshes.push({ positions: position.array as ArrayLike<number>, indices: index.array as ArrayLike<number> });
  }
  const built = placementOnFace(origin, normal);
  return unifiedFaceOutlineUv(groupMeshes, (x, y, z) => {
    const uv = toPlaneUv(new THREE.Vector3(x, y, z), built.plane, built.placement);
    return [uv[0], uv[1]];
  });
}

/** Min and max of this body along `axis`, measured from `origin`. */
export function bodyExtentAlong(hit: THREE.Intersection, origin: THREE.Vector3, axis: THREE.Vector3): [number, number] {
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const box = new THREE.Box3();
  const parent = hit.object.parent;
  if (parent && bodyId) {
    for (const child of parent.children) {
      if (child.userData?.bodyId === bodyId) box.expandByObject(child);
    }
  }
  if (box.isEmpty()) box.setFromObject(hit.object);
  let min = Infinity;
  let max = -Infinity;
  const corner = new THREE.Vector3();
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        const along = corner.set(x, y, z).sub(origin).dot(axis);
        if (along < min) min = along;
        if (along > max) max = along;
      }
    }
  }
  return [min, max];
}

/** A mesh that is a solid face (or a batched multi-face solid). An unnamed face still counts; its kernel name may be empty. */
export function solidFaceUserData(
  userData: { faceName?: unknown; pickToken?: unknown; batchedSolid?: unknown } | null | undefined,
): boolean {
  if (!userData) return false;
  if (userData.batchedSolid === true) return true;
  if (typeof userData.pickToken === 'string' && userData.pickToken.length > 0) return true;
  return typeof userData.faceName === 'string' && userData.faceName.length > 0;
}

export function faceFromHit(hit: THREE.Intersection): PickedFace | null {
  const userData = hit.object.userData as
    | {
        faceName?: unknown;
        bodyId?: unknown;
        pickToken?: unknown;
        signature?: GeomSignature;
        batchedSolid?: boolean;
        triToFace?: Int32Array;
        batchedFaces?: BatchedFaceMeta[];
      }
    | undefined;
  if (!hit.face || !solidFaceUserData(userData)) return null;

  let bodyId = typeof userData?.bodyId === 'string' ? userData.bodyId : '';
  let faceName = typeof userData?.faceName === 'string' ? userData.faceName : '';
  let pickToken = typeof userData?.pickToken === 'string' ? userData.pickToken : undefined;
  let faceSig = userData?.signature;

  if (userData?.batchedSolid === true) {
    const triToFace = userData.triToFace;
    const batchedFaces = userData.batchedFaces;
    const triIdx = typeof hit.faceIndex === 'number' ? hit.faceIndex : -1;
    const fIdx = triToFace && triIdx >= 0 && triIdx < triToFace.length ? triToFace[triIdx] : -1;
    const meta = batchedFaces && fIdx >= 0 && fIdx < batchedFaces.length ? batchedFaces[fIdx] : undefined;
    if (!meta) return null;
    bodyId = meta.bodyId;
    faceName = meta.faceName;
    pickToken = meta.pickToken;
    faceSig = meta.signature;
  }

  if (!bodyId) return null;
  const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  if (normal.lengthSq() < 1e-8) return null;
  normal.normalize();
  let nx = normal.x;
  let ny = normal.y;
  let nz = normal.z;
  let origin: [number, number, number] = [hit.point.x, hit.point.y, hit.point.z];
  if (faceSig?.geomType === 'plane' && faceSig.centroid && faceSig.centroid.length >= 3) {
    // Snap Float32 raycast hits on planar faces onto the kernel's exact Float64 face plane so
    // face-hosted sketches do not inherit 1e-6 mm Float32 mesh discretization drift.
    if (faceSig.frame && faceSig.frame.length >= 6) {
      const fx = faceSig.frame[3]!;
      const fy = faceSig.frame[4]!;
      const fz = faceSig.frame[5]!;
      const fLen = Math.hypot(fx, fy, fz);
      if (fLen > 1e-12) {
        const ux = fx / fLen;
        const uy = fy / fLen;
        const uz = fz / fLen;
        if (ux * nx + uy * ny + uz * nz > 0.999) {
          nx = ux;
          ny = uy;
          nz = uz;
        }
      }
    }
    const cx = faceSig.centroid[0]!;
    const cy = faceSig.centroid[1]!;
    const cz = faceSig.centroid[2]!;
    const delta = (cx - origin[0]) * nx + (cy - origin[1]) * ny + (cz - origin[2]) * nz;
    if (Number.isFinite(delta) && Math.abs(delta) < 1e-2) {
      origin = [origin[0] + nx * delta, origin[1] + ny * delta, origin[2] + nz * delta];
    }
  }
  const signature = faceSig?.centroid ? faceSig : signatureFromOrigin(origin);
  return {
    bodyId,
    faceName,
    origin,
    normal: [nx, ny, nz],
    ...(pickToken ? { pickToken } : {}),
    ref: topoFaceRef(bodyId, faceName, signature),
  };
}
