import * as THREE from 'three';
import { drawnModelEdge, type TessellatedFaceMesh, type TessellatedSolid } from '../kernel/adapter';
import type { PickedFace } from '../session/selection';
import { coplanarFaceGroups } from './coplanarFaces';

export interface BlendedFacePullResult {
  geometry: THREE.BufferGeometry;
  hiddenFaceIndices: Set<number>;
  movedEdgeKeys: Set<string>;
  edgePositions: Float32Array;
  hiddenEdgeNames: Set<string>;
}

export function vertexCoordKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
}

const solidFaceKeysCache = new WeakMap<TessellatedSolid, Set<string>[]>();

function faceVertexKeys(face: TessellatedFaceMesh): Set<string> {
  const keys = new Set<string>();
  const pos = face.positions;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    keys.add(vertexCoordKey(pos[i], pos[i + 1], pos[i + 2]));
  }
  return keys;
}

function solidFaceVertexKeys(solid: TessellatedSolid): Set<string>[] {
  let cached = solidFaceKeysCache.get(solid);
  if (!cached || cached.length !== solid.faces.length) {
    cached = solid.faces.map(faceVertexKeys);
    solidFaceKeysCache.set(solid, cached);
  }
  return cached;
}

function sharedKeyCount(a: Set<string>, b: Set<string>, minCount = 2): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let count = 0;
  for (const key of small) {
    if (large.has(key)) {
      count += 1;
      if (count >= minCount) return count;
    }
  }
  return count;
}

export function averageFaceNormal(face: TessellatedFaceMesh): THREE.Vector3 {
  const nrm = face.normals;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i + 2 < nrm.length; i += 3) {
    nx += nrm[i];
    ny += nrm[i + 1];
    nz += nrm[i + 2];
  }
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-8) return new THREE.Vector3(nx / len, ny / len, nz / len);
  const pos = face.positions;
  if (pos.length >= 9) {
    const a = new THREE.Vector3(pos[0], pos[1], pos[2]);
    const b = new THREE.Vector3(pos[3], pos[4], pos[5]);
    const c = new THREE.Vector3(pos[6], pos[7], pos[8]);
    const cross = b.sub(a).cross(c.sub(a));
    if (cross.lengthSq() > 1e-10) return cross.normalize();
  }
  return new THREE.Vector3(0, 0, 1);
}

export function isPlanarFace(face: TessellatedFaceMesh): boolean {
  if (face.geomType === 'plane') return true;
  if (face.geomType && face.geomType !== 'nurbs') return false;
  const nrm = face.normals;
  if (nrm.length < 6) return true;
  const base = averageFaceNormal(face);
  for (let i = 0; i + 2 < nrm.length; i += 3) {
    const lx = nrm[i];
    const ly = nrm[i + 1];
    const lz = nrm[i + 2];
    const len = Math.hypot(lx, ly, lz);
    if (len < 1e-6) continue;
    const dot = (lx * base.x + ly * base.y + lz * base.z) / len;
    if (dot < 0.995) return false;
  }
  return true;
}

export function findPickedFaceIndices(solid: TessellatedSolid, picked: PickedFace): number[] {
  let seedIndex = -1;
  if (picked.pickToken) {
    seedIndex = solid.faces.findIndex((f) => f.pickToken === picked.pickToken);
  }
  if (seedIndex < 0 && picked.faceName) {
    seedIndex = solid.faces.findIndex((f) => f.faceName === picked.faceName);
  }
  if (seedIndex < 0) {
    let bestScore = Infinity;
    const pNormalLen = Math.hypot(picked.normal[0], picked.normal[1], picked.normal[2]);
    const pNormal =
      pNormalLen > 1e-6
        ? new THREE.Vector3(picked.normal[0] / pNormalLen, picked.normal[1] / pNormalLen, picked.normal[2] / pNormalLen)
        : null;
    const sigGeom = picked.ref?.signature?.geomType;
    solid.faces.forEach((f, idx) => {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      const c = f.signature?.centroid;
      if (c) {
        cx = c[0];
        cy = c[1];
        cz = c[2];
      } else {
        const pos = f.positions;
        const count = Math.floor(pos.length / 3);
        if (count === 0) return;
        for (let i = 0; i < pos.length; i += 3) {
          cx += pos[i];
          cy += pos[i + 1];
          cz += pos[i + 2];
        }
        cx /= count;
        cy /= count;
        cz /= count;
      }
      const d = Math.hypot(cx - picked.origin[0], cy - picked.origin[1], cz - picked.origin[2]);
      let penalty = 0;
      if (sigGeom && f.geomType && f.geomType !== sigGeom) penalty += 500;
      if (pNormal) {
        const avgN = averageFaceNormal(f);
        const align = avgN.dot(pNormal);
        if (align < 0.85) penalty += (1 - align) * 400;
        const planeDist = Math.abs(
          (cx - picked.origin[0]) * pNormal.x +
          (cy - picked.origin[1]) * pNormal.y +
          (cz - picked.origin[2]) * pNormal.z,
        );
        penalty += planeDist * 25;
      }
      const score = d + penalty;
      if (score < bestScore) {
        bestScore = score;
        seedIndex = idx;
      }
    });
  }
  if (seedIndex < 0) return [];
  const seed = solid.faces[seedIndex];
  if (!isPlanarFace(seed)) return [seedIndex];

  const groups = coplanarFaceGroups(solid.faces);
  const seedGroup = groups[seedIndex];
  const out: number[] = [];
  for (let i = 0; i < solid.faces.length; i += 1) {
    if (groups[i] === seedGroup) out.push(i);
  }
  return out.length > 0 ? out : [seedIndex];
}

export function combineFaceMeshes(faces: TessellatedFaceMesh[]): { positions: Float32Array; indices: Uint32Array } {
  let totalPos = 0;
  let totalIdx = 0;
  for (const f of faces) {
    totalPos += f.positions.length;
    totalIdx += f.indices.length > 0 ? f.indices.length : Math.floor(f.positions.length / 3);
  }
  const positions = new Float32Array(totalPos);
  const indices = new Uint32Array(totalIdx);
  let posOff = 0;
  let idxOff = 0;
  let vertBase = 0;
  for (const f of faces) {
    positions.set(f.positions, posOff);
    const vCount = Math.floor(f.positions.length / 3);
    if (f.indices.length > 0) {
      for (let i = 0; i < f.indices.length; i += 1) {
        indices[idxOff + i] = f.indices[i] + vertBase;
      }
      idxOff += f.indices.length;
    } else {
      for (let i = 0; i < vCount; i += 1) {
        indices[idxOff + i] = i + vertBase;
      }
      idxOff += vCount;
    }
    posOff += f.positions.length;
    vertBase += vCount;
  }
  return { positions, indices };
}

export function isFilletFaceMesh(face: TessellatedFaceMesh | undefined): boolean {
  return !!(face && (face.isFillet || face.filletRadius != null));
}

function isBlendNeighbor(
  solid: TessellatedSolid,
  faceIdx: number,
  faceKeys: Set<string>[],
  normal: THREE.Vector3,
  capSet: Set<number>,
): boolean {
  const face = solid.faces[faceIdx];
  const avgN = averageFaceNormal(face);
  const align = Math.abs(avgN.dot(normal));
  if (isFilletFaceMesh(face)) {
    if (align <= 0.2) return false;
    // A genuine edge blend runs along the shared edge's span; an intersecting fillet on a larger
    // neighboring wall (e.g. a 20mm housing fillet meeting a 2mm tab) overshoots that edge span.
    const fPos = face.positions;
    const fNorm = face.normals;
    let fMinX = Infinity, fMaxX = -Infinity;
    let fMinY = Infinity, fMaxY = -Infinity;
    let fMinZ = Infinity, fMaxZ = -Infinity;
    for (let i = 0; i + 2 < fPos.length; i += 3) {
      const x = fPos[i], y = fPos[i + 1], z = fPos[i + 2];
      if (x < fMinX) fMinX = x; if (x > fMaxX) fMaxX = x;
      if (y < fMinY) fMinY = y; if (y > fMaxY) fMaxY = y;
      if (z < fMinZ) fMinZ = z; if (z > fMaxZ) fMaxZ = z;
    }
    for (const capIdx of capSet) {
      const capPos = solid.faces[capIdx].positions;
      const capKeys = new Set<string>();
      for (let i = 0; i + 2 < capPos.length; i += 3) {
        capKeys.add(vertexCoordKey(capPos[i], capPos[i + 1], capPos[i + 2]));
      }
      let sMinX = Infinity, sMaxX = -Infinity;
      let sMinY = Infinity, sMaxY = -Infinity;
      let sMinZ = Infinity, sMaxZ = -Infinity;
      let sharedCount = 0;
      let tangentCount = 0;
      for (let i = 0; i + 2 < fPos.length; i += 3) {
        const x = fPos[i], y = fPos[i + 1], z = fPos[i + 2];
        if (!capKeys.has(vertexCoordKey(x, y, z))) continue;
        sharedCount += 1;
        if (x < sMinX) sMinX = x; if (x > sMaxX) sMaxX = x;
        if (y < sMinY) sMinY = y; if (y > sMaxY) sMaxY = y;
        if (z < sMinZ) sMinZ = z; if (z > sMaxZ) sMaxZ = z;
        if (i + 2 < fNorm.length) {
          const dot = Math.abs(fNorm[i] * normal.x + fNorm[i + 1] * normal.y + fNorm[i + 2] * normal.z);
          if (dot > 0.9) tangentCount += 1;
        }
      }
      if (sharedCount < 2) continue;
      const sx = sMaxX - sMinX;
      const sy = sMaxY - sMinY;
      const sz = sMaxZ - sMinZ;
      let edgeLen = 0;
      let overshoot = Infinity;
      if (sx >= sy && sx >= sz && sx > 1e-3) {
        edgeLen = sx;
        overshoot = (sMinX - fMinX) + (fMaxX - sMaxX);
      } else if (sy >= sx && sy >= sz && sy > 1e-3) {
        edgeLen = sy;
        overshoot = (sMinY - fMinY) + (fMaxY - sMaxY);
      } else if (sz > 1e-3) {
        edgeLen = sz;
        overshoot = (sMinZ - fMinZ) + (fMaxZ - sMaxZ);
      }
      const smallOvershoot = overshoot <= Math.max(1.5, edgeLen * 0.5);
      const isSmoothAtShared = tangentCount > 0 && tangentCount >= sharedCount * 0.5;
      const withinFilletFlare =
        face.filletRadius != null && overshoot <= face.filletRadius * 2.1 + 0.5;
      if (smallOvershoot || (isSmoothAtShared && withinFilletFlare)) return true;
    }
    return false;
  }
  const planar = isPlanarFace(face);
  if (planar) {
    const signedAlign = avgN.dot(normal);
    if (signedAlign <= 0.2 || signedAlign >= 0.98) return false;
  } else {
    if (align <= 0.2) return false;
    // A non-planar face not flagged as a fillet (e.g. a revolved curved wall) only counts as a
    // cap blend if it does NOT meet the cap perpendicularly along their shared boundary.
    const fPos = face.positions;
    const fNorm = face.normals;
    if (fNorm.length >= fPos.length) {
      const capKeys = new Set<string>();
      for (const capIdx of capSet) {
        for (const k of faceKeys[capIdx]) capKeys.add(k);
      }
      let sharedVerts = 0;
      let perpVerts = 0;
      for (let i = 0; i + 2 < fPos.length; i += 3) {
        if (!capKeys.has(vertexCoordKey(fPos[i], fPos[i + 1], fPos[i + 2]))) continue;
        sharedVerts += 1;
        const len = Math.hypot(fNorm[i], fNorm[i + 1], fNorm[i + 2]);
        if (len > 1e-6) {
          const dot = Math.abs((fNorm[i] * normal.x + fNorm[i + 1] * normal.y + fNorm[i + 2] * normal.z) / len);
          if (dot < 0.3) perpVerts += 1;
        }
      }
      if (sharedVerts > 0 && perpVerts >= sharedVerts * 0.5) return false;
    }
  }
  // Chamfer/bevel/blend counts as a cap blend ONLY when it meets a wall perpendicular to `normal`
  // at a beveled angle (i.e. NOT perpendicular to the slanted face itself — a slanted extruded leg
  // like the diagonal arm of a K meets the front/back faces at 90°, with |avgN · wallN| ≈ 0).
  for (let k = 0; k < solid.faces.length; k += 1) {
    if (k === faceIdx || capSet.has(k)) continue;
    if (sharedKeyCount(faceKeys[faceIdx], faceKeys[k], 2) < 2) continue;
    const wallN = averageFaceNormal(solid.faces[k]);
    if (Math.abs(wallN.dot(normal)) < 0.2 && (planar ? avgN.dot(wallN) > 0.25 : Math.abs(avgN.dot(wallN)) > 0.25)) {
      return true;
    }
  }
  return false;
}

export function hasAdjacentBlends(
  solid: TessellatedSolid,
  pickedIndices: number[],
  normalVec?: THREE.Vector3,
): boolean {
  if (pickedIndices.length === 0) return false;
  const normal = (normalVec ? normalVec.clone() : averageFaceNormal(solid.faces[pickedIndices[0]])).normalize();
  const faceKeys = solidFaceVertexKeys(solid);
  const capSet = new Set(pickedIndices);
  const pickedUnion = new Set<string>();
  for (const idx of pickedIndices) {
    for (const k of faceKeys[idx]) pickedUnion.add(k);
  }
  for (let i = 0; i < solid.faces.length; i += 1) {
    if (capSet.has(i)) continue;
    if (sharedKeyCount(pickedUnion, faceKeys[i], 2) < 2) continue;
    if (isBlendNeighbor(solid, i, faceKeys, normal, capSet)) return true;
  }
  return false;
}

/**
 * Conservative gate deciding whether our 60 fps non-shearing mesh preview can represent
 * a planar face pull accurately without tearing, misclassified revolved walls, or floating
 * interior features (holes/bosses). Returns `false` when B-Rep preview should take over.
 */
export function canUseCleanMeshFacePull(
  solid: TessellatedSolid,
  pickedIndices: number[],
  normalVec: THREE.Vector3,
  distance: number,
): boolean {
  if (pickedIndices.length === 0) return false;
  if (!pickedIndices.every((idx) => isPlanarFace(solid.faces[idx]))) return false;
  const normal = normalVec.clone().normalize();
  const faceKeys = solidFaceVertexKeys(solid);
  const capSet = new Set(pickedIndices);
  const pickedUnion = new Set<string>();
  let capAlong = 0;
  let capCount = 0;
  for (const idx of pickedIndices) {
    const pos = solid.faces[idx].positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      capAlong += pos[i] * normal.x + pos[i + 1] * normal.y + pos[i + 2] * normal.z;
      capCount += 1;
    }
    for (const k of faceKeys[idx]) pickedUnion.add(k);
  }
  if (capCount === 0) return false;
  capAlong /= capCount;

  // 1. Reject if any non-fillet curved face (e.g. a revolved wall) meets the cap tangentially
  //    or tilts toward the cap normal (its shape must change via B-Rep/sketch, not rigid translation).
  const edgeBlends = new Set<number>();
  for (let i = 0; i < solid.faces.length; i += 1) {
    if (capSet.has(i)) continue;
    if (sharedKeyCount(pickedUnion, faceKeys[i], 2) < 2) continue;
    const face = solid.faces[i];
    if (isBlendNeighbor(solid, i, faceKeys, normal, capSet)) {
      // A convex cap fillet/chamfer stays behind the cap plane (along <= capAlong + 0.15).
      // A concave/upward revolved wall (e.g. a curved wall tangent to a lower shelf) curves
      // ahead of the cap plane and must route to B-Rep so its shape updates properly.
      let fMaxAlong = -Infinity;
      const fPos = face.positions;
      for (let p = 0; p + 2 < fPos.length; p += 3) {
        const a = fPos[p] * normal.x + fPos[p + 1] * normal.y + fPos[p + 2] * normal.z;
        if (a > fMaxAlong) fMaxAlong = a;
      }
      if (fMaxAlong > capAlong + 0.15) return false;
      edgeBlends.add(i);
      continue;
    }
    if (!isPlanarFace(face)) {
      // A curved non-fillet neighbor (e.g. revolved wall): only safe on positive pulls when it
      // meets the cap perpendicularly; pushing negative into a curved wall or pulling a face
      // tangent to a revolved wall needs B-Rep.
      if (distance < -1e-4) return false;
      const fPos = face.positions;
      const fNorm = face.normals;
      let shared = 0;
      let perp = 0;
      for (let p = 0; p + 2 < fPos.length; p += 3) {
        if (!pickedUnion.has(vertexCoordKey(fPos[p], fPos[p + 1], fPos[p + 2]))) continue;
        shared += 1;
        if (p + 2 < fNorm.length) {
          const len = Math.hypot(fNorm[p], fNorm[p + 1], fNorm[p + 2]);
          if (len > 1e-6) {
            const dot = Math.abs((fNorm[p] * normal.x + fNorm[p + 1] * normal.y + fNorm[p + 2] * normal.z) / len);
            if (dot < 0.3) perp += 1;
          }
        }
      }
      if (shared === 0 || perp < shared * 0.5) return false;
    } else {
      // Planar neighbor: only strictly orthogonal walls (within ~1°) or genuine cap chamfers
      // can use the fast mesh preview; ANY slanted/drafted/angled wall must route to Kernos B-Rep
      // so the angled walls extend cleanly along their exact planes like Fusion 360.
      const align = Math.abs(averageFaceNormal(face).dot(normal));
      if (align > 0.02 && align < 0.98) {
        if (isBlendNeighbor(solid, i, faceKeys, normal, capSet)) {
          edgeBlends.add(i);
        } else {
          return false;
        }
      }
    }
  }

  // 2. On inward push (distance < 0), reject if any non-cap, non-wall face (like a through-hole
  //    cylinder, boss, pocket, or fillet) intersects the swept slab [capAlong + distance, capAlong],
  //    or if the cap carries blends touching a curved wall.
  if (distance < -1e-4) {
    const slabMin = capAlong + distance - 0.1;
    const slabMax = capAlong - 0.1;
    const movingSet = new Set<number>([...capSet, ...edgeBlends]);
    const boundaryUnion = new Set<string>(pickedUnion);
    for (const bIdx of edgeBlends) {
      for (const k of faceKeys[bIdx]) boundaryUnion.add(k);
    }
    for (let i = 0; i < solid.faces.length; i += 1) {
      if (movingSet.has(i)) continue;
      const face = solid.faces[i];
      const touchesBoundary = sharedKeyCount(boundaryUnion, faceKeys[i], 2) >= 2;
      const isOrthogonalWall = touchesBoundary && Math.abs(averageFaceNormal(face).dot(normal)) < 0.2;
      if (isOrthogonalWall) {
        // An orthogonal curved wall (like a revolved wall curving inward below) needs B-Rep on push
        if (!isPlanarFace(face)) return false;
        continue;
      }
      // Check if this interior/non-wall face overlaps the swept cut slab along `normal`
      const pos = face.positions;
      let fMin = Infinity;
      let fMax = -Infinity;
      for (let p = 0; p + 2 < pos.length; p += 3) {
        const a = pos[p] * normal.x + pos[p + 1] * normal.y + pos[p + 2] * normal.z;
        if (a < fMin) fMin = a;
        if (a > fMax) fMax = a;
      }
      if (fMax > slabMin && fMin < slabMax) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Builds a live preview mesh for a planar face bounded by fillets/chamfers.
 * Translates the cap + blends intact by `distance * normal` and stretches or bridges
 * only the wall faces meeting the moving boundary.
 */
export function buildBlendedFacePullMesh(
  solid: TessellatedSolid,
  picked: PickedFace,
  distance: number,
  options?: { allowSharpStretch?: boolean },
): BlendedFacePullResult | null {
  const pickedIndices = findPickedFaceIndices(solid, picked);
  if (pickedIndices.length === 0) return null;
  if (!pickedIndices.every((idx) => isPlanarFace(solid.faces[idx]))) return null;

  const normal = new THREE.Vector3(...picked.normal);
  if (normal.lengthSq() < 1e-8) normal.copy(averageFaceNormal(solid.faces[pickedIndices[0]]));
  else normal.normalize();

  const origin = new THREE.Vector3(...picked.origin);
  const faceKeys = solidFaceVertexKeys(solid);
  const capSet = new Set(pickedIndices);
  const pickedUnion = new Set<string>();
  for (const idx of pickedIndices) {
    for (const k of faceKeys[idx]) pickedUnion.add(k);
  }

  const edgeBlends: number[] = [];
  for (let i = 0; i < solid.faces.length; i += 1) {
    if (capSet.has(i)) continue;
    if (sharedKeyCount(pickedUnion, faceKeys[i], 2) < 2) continue;
    if (isBlendNeighbor(solid, i, faceKeys, normal, capSet)) {
      edgeBlends.push(i);
    }
  }
  if (edgeBlends.length === 0 && !options?.allowSharpStretch) return null;
  for (const idx of edgeBlends) capSet.add(idx);

  if (edgeBlends.length > 0) {
    // Measure reach of edge blends along normal so we include corner patches at the same cap level.
    let reach = 1;
    for (const idx of edgeBlends) {
      const pos = solid.faces[idx].positions;
      for (let p = 0; p + 2 < pos.length; p += 3) {
        const along = Math.abs(
          (pos[p] - origin.x) * normal.x + (pos[p + 1] - origin.y) * normal.y + (pos[p + 2] - origin.z) * normal.z,
        );
        if (along > reach) reach = along;
      }
    }

    // Include corner spherical/revolution/blend patches touching >= 2 edgeBlends near the cap.
    for (let i = 0; i < solid.faces.length; i += 1) {
      if (capSet.has(i)) continue;
      const face = solid.faces[i];
      if (!isFilletFaceMesh(face) && isPlanarFace(face)) continue;
      let blendHits = 0;
      for (const bIdx of edgeBlends) {
        if (sharedKeyCount(faceKeys[i], faceKeys[bIdx], 2) >= 2) blendHits += 1;
      }
      if (blendHits < 2) continue;
      const c = face.signature?.centroid;
      if (c) {
        const along =
          (c[0] - origin.x) * normal.x + (c[1] - origin.y) * normal.y + (c[2] - origin.z) * normal.z;
        if (along <= -reach * 2 || along >= reach) continue;
      }
      capSet.add(i);
    }
  }

  // Find open boundary edges of the cap union (edges used once across cap triangles).
  const capEdgeUses = new Map<
    string,
    { count: number; ax: number; ay: number; az: number; bx: number; by: number; bz: number; ka: string; kb: string }
  >();
  const movedEdgeKeys = new Set<string>();

  for (const idx of capSet) {
    const face = solid.faces[idx];
    const pos = face.positions;
    const triIdx = face.indices;
    const triCount = triIdx.length > 0 ? Math.floor(triIdx.length / 3) : Math.floor(pos.length / 9);
    for (let t = 0; t < triCount; t += 1) {
      const i0 = triIdx.length > 0 ? triIdx[t * 3] : t * 3;
      const i1 = triIdx.length > 0 ? triIdx[t * 3 + 1] : t * 3 + 1;
      const i2 = triIdx.length > 0 ? triIdx[t * 3 + 2] : t * 3 + 2;
      const verts = [i0, i1, i2];
      for (let e = 0; e < 3; e += 1) {
        const va = verts[e];
        const vb = verts[(e + 1) % 3];
        const ax = pos[va * 3], ay = pos[va * 3 + 1], az = pos[va * 3 + 2];
        const bx = pos[vb * 3], by = pos[vb * 3 + 1], bz = pos[vb * 3 + 2];
        const ka = vertexCoordKey(ax, ay, az);
        const kb = vertexCoordKey(bx, by, bz);
        movedEdgeKeys.add(ka);
        movedEdgeKeys.add(kb);
        if (ka === kb) continue;
        const edgeKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const rec = capEdgeUses.get(edgeKey);
        if (rec) rec.count += 1;
        else capEdgeUses.set(edgeKey, { count: 1, ax, ay, az, bx, by, bz, ka, kb });
      }
    }
  }

  const boundaryVertKeys = new Set<string>();
  const openBoundaryEdges: { ax: number; ay: number; az: number; bx: number; by: number; bz: number; edgeKey: string }[] = [];
  for (const [edgeKey, rec] of capEdgeUses.entries()) {
    if (rec.count !== 1) continue;
    boundaryVertKeys.add(rec.ka);
    boundaryVertKeys.add(rec.kb);
    openBoundaryEdges.push({
      ax: rec.ax,
      ay: rec.ay,
      az: rec.az,
      bx: rec.bx,
      by: rec.by,
      bz: rec.bz,
      edgeKey,
    });
  }

  // Find side wall faces meeting the open boundary (perpendicular to pull direction).
  const wallSet = new Set<number>();
  for (let i = 0; i < solid.faces.length; i += 1) {
    if (capSet.has(i)) continue;
    if (sharedKeyCount(boundaryVertKeys, faceKeys[i], 2) < 2) continue;
    const avgN = averageFaceNormal(solid.faces[i]);
    if (Math.abs(avgN.dot(normal)) >= 0.35) continue;
    wallSet.add(i);
  }

  const dx = normal.x * distance;
  const dy = normal.y * distance;
  const dz = normal.z * distance;

  // For cap boundary vertices touching a slanted or curved stationary wall (0.05 < |w · normal| < 0.95),
  // slide along that neighbor's targetAlong surface slice / tangent plane instead of pulling straight into air.
  const curvedWallVertPos = new Map<string, [number, number, number]>();
  const sliceWallTriangle = (
    pos: Float32Array,
    triIdx: Uint32Array,
    targetAlong: number,
    ptX: number,
    ptY: number,
    ptZ: number,
  ): [number, number, number] | null => {
    const triCount = triIdx.length > 0 ? Math.floor(triIdx.length / 3) : Math.floor(pos.length / 9);
    let bestSq = Infinity;
    let bestQ: [number, number, number] | null = null;
    for (let t = 0; t < triCount; t += 1) {
      const ia = (triIdx.length > 0 ? triIdx[t * 3] : t * 3) * 3;
      const ib = (triIdx.length > 0 ? triIdx[t * 3 + 1] : t * 3 + 1) * 3;
      const ic = (triIdx.length > 0 ? triIdx[t * 3 + 2] : t * 3 + 2) * 3;
      const pts: [number, number, number][] = [
        [pos[ia], pos[ia + 1], pos[ia + 2]],
        [pos[ib], pos[ib + 1], pos[ib + 2]],
        [pos[ic], pos[ic + 1], pos[ic + 2]],
      ];
      const ds = pts.map((p) => p[0] * normal.x + p[1] * normal.y + p[2] * normal.z - targetAlong);
      const hits: [number, number, number][] = [];
      for (let e = 0; e < 3; e += 1) {
        const j = (e + 1) % 3;
        const d1 = ds[e], d2 = ds[j];
        if ((d1 < -1e-6 && d2 < -1e-6) || (d1 > 1e-6 && d2 > 1e-6)) continue;
        const denom = d1 - d2;
        if (Math.abs(denom) < 1e-9) {
          if (Math.abs(d1) <= 1e-6) hits.push(pts[e]);
          continue;
        }
        const u = Math.max(0, Math.min(1, d1 / denom));
        hits.push([
          pts[e][0] + (pts[j][0] - pts[e][0]) * u,
          pts[e][1] + (pts[j][1] - pts[e][1]) * u,
          pts[e][2] + (pts[j][2] - pts[e][2]) * u,
        ]);
      }
      if (hits.length === 0) continue;
      let cand = hits[0];
      if (hits.length >= 2) {
        const segX = hits[1][0] - hits[0][0];
        const segY = hits[1][1] - hits[0][1];
        const segZ = hits[1][2] - hits[0][2];
        const segLenSq = segX * segX + segY * segY + segZ * segZ;
        if (segLenSq > 1e-10) {
          const s = Math.max(
            0,
            Math.min(
              1,
              ((ptX - hits[0][0]) * segX + (ptY - hits[0][1]) * segY + (ptZ - hits[0][2]) * segZ) / segLenSq,
            ),
          );
          cand = [hits[0][0] + segX * s, hits[0][1] + segY * s, hits[0][2] + segZ * s];
        }
      }
      const dSq = (cand[0] - ptX) ** 2 + (cand[1] - ptY) ** 2 + (cand[2] - ptZ) ** 2;
      if (dSq < bestSq) {
        bestSq = dSq;
        bestQ = cand;
      }
    }
    const maxStep = Math.max(1.5, Math.abs(distance) * 0.9);
    return bestQ && bestSq <= maxStep * maxStep ? bestQ : null;
  };

  type CurvedSeamEntry = {
    origPos: [number, number, number];
    origAlong: number;
    movedPos: [number, number, number];
    movedAlong: number;
  };
  type CurvedWallFaceInfo = {
    faceIdx: number;
    vertNormals: Map<string, [number, number, number]>;
    seams: CurvedSeamEntry[];
  };
  const curvedWallFaces: CurvedWallFaceInfo[] = [];

  if (Math.abs(distance) > 1e-4) {
    for (let fi = 0; fi < solid.faces.length; fi += 1) {
      if (capSet.has(fi)) continue;
      if (sharedKeyCount(boundaryVertKeys, faceKeys[fi], 2) < 2) continue;
      const wf = solid.faces[fi];
      const wPos = wf.positions;
      const wNrm = wf.normals;
      const vertNormals = new Map<string, [number, number, number]>();
      const seams: CurvedSeamEntry[] = [];
      for (let i = 0; i + 2 < wPos.length; i += 3) {
        const vx = wPos[i], vy = wPos[i + 1], vz = wPos[i + 2];
        const k = vertexCoordKey(vx, vy, vz);
        if (i + 2 < wNrm.length) {
          let wx = wNrm[i], wy = wNrm[i + 1], wz = wNrm[i + 2];
          const wLen = Math.hypot(wx, wy, wz);
          if (wLen >= 1e-6) {
            wx /= wLen; wy /= wLen; wz /= wLen;
            if (!vertNormals.has(k)) vertNormals.set(k, [wx, wy, wz]);
            if (boundaryVertKeys.has(k) && !curvedWallVertPos.has(k)) {
              const dotWN = wx * normal.x + wy * normal.y + wz * normal.z;
              if (Math.abs(dotWN) > 0.05 && Math.abs(dotWN) < 0.95) {
                const wpX = wx - dotWN * normal.x;
                const wpY = wy - dotWN * normal.y;
                const wpZ = wz - dotWN * normal.z;
                const wpLenSq = wpX * wpX + wpY * wpY + wpZ * wpZ;
                if (wpLenSq >= 1e-6) {
                  const scale = (distance * dotWN) / wpLenSq;
                  const ptX = vx + dx - scale * wpX;
                  const ptY = vy + dy - scale * wpY;
                  const ptZ = vz + dz - scale * wpZ;
                  const origAlong = vx * normal.x + vy * normal.y + vz * normal.z;
                  const targetAlong = origAlong + distance;
                  const sliced = !isPlanarFace(wf)
                    ? sliceWallTriangle(wPos, wf.indices, targetAlong, ptX, ptY, ptZ)
                    : null;
                  const mp: [number, number, number] = sliced ?? [ptX, ptY, ptZ];
                  curvedWallVertPos.set(k, mp);
                  seams.push({
                    origPos: [vx, vy, vz],
                    origAlong,
                    movedPos: mp,
                    movedAlong: mp[0] * normal.x + mp[1] * normal.y + mp[2] * normal.z,
                  });
                }
              }
            }
          }
        }
      }
      if (seams.length > 0) {
        curvedWallFaces.push({ faceIdx: fi, vertNormals, seams });
      }
    }
  }

  // For positive pulls (extending into a cavity/pocket), detect opposing stationary curved
  // walls bordering `wallSet` (e.g. opposing concave corner fillets across a slot/pocket) so
  // moving cap fillets clamp cleanly onto the intersection instead of folding `wallSet` inside out.
  type TriSoupFace = {
    pos: Float32Array;
    triIdx: Uint32Array;
  };
  const opposingCurvedWalls: TriSoupFace[] = [];
  if (distance > 1e-4 && edgeBlends.length > 0) {
    const wallVertKeys = new Set<string>();
    for (const wi of wallSet) {
      for (const wk of faceKeys[wi]) wallVertKeys.add(wk);
    }
    for (let ofi = 0; ofi < solid.faces.length; ofi += 1) {
      if (capSet.has(ofi) || wallSet.has(ofi)) continue;
      const wf = solid.faces[ofi];
      if (isPlanarFace(wf)) continue;
      if (sharedKeyCount(wallVertKeys, faceKeys[ofi], 2) < 2) continue;
      const avgN = averageFaceNormal(wf);
      if (avgN.dot(normal) >= -0.1) continue;
      opposingCurvedWalls.push({ pos: wf.positions, triIdx: wf.indices });
    }
  }

  const clampRayToOpposingWalls = (
    ox: number,
    oy: number,
    oz: number,
    target: [number, number, number],
  ): [number, number, number] => {
    if (opposingCurvedWalls.length === 0) return target;
    const rx = target[0] - ox;
    const ry = target[1] - oy;
    const rz = target[2] - oz;
    const rLenSq = rx * rx + ry * ry + rz * rz;
    if (rLenSq < 1e-12) return target;
    let bestT = 1;
    let hit = false;
    for (const wf of opposingCurvedWalls) {
      const p = wf.pos;
      const idx = wf.triIdx;
      const triCount = idx.length > 0 ? Math.floor(idx.length / 3) : Math.floor(p.length / 9);
      for (let ti = 0; ti < triCount; ti += 1) {
        const i0 = (idx.length > 0 ? idx[ti * 3] : ti * 3) * 3;
        const i1 = (idx.length > 0 ? idx[ti * 3 + 1] : ti * 3 + 1) * 3;
        const i2 = (idx.length > 0 ? idx[ti * 3 + 2] : ti * 3 + 2) * 3;
        const ax = p[i0], ay = p[i0 + 1], az = p[i0 + 2];
        const e1x = p[i1] - ax, e1y = p[i1 + 1] - ay, e1z = p[i1 + 2] - az;
        const e2x = p[i2] - ax, e2y = p[i2 + 1] - ay, e2z = p[i2 + 2] - az;
        const hx = ry * e2z - rz * e2y;
        const hy = rz * e2x - rx * e2z;
        const hz = rx * e2y - ry * e2x;
        const a = e1x * hx + e1y * hy + e1z * hz;
        if (Math.abs(a) < 1e-12) continue;
        const f = 1 / a;
        const sx = ox - ax, sy = oy - ay, sz = oz - az;
        const u = f * (sx * hx + sy * hy + sz * hz);
        if (u < -1e-3 || u > 1 + 1e-3) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = f * (rx * qx + ry * qy + rz * qz);
        if (v < -1e-3 || u + v > 1 + 1e-3) continue;
        const t = f * (e2x * qx + e2y * qy + e2z * qz);
        if (t > 1e-4 && t < bestT) {
          bestT = t;
          hit = true;
        }
      }
    }
    return hit ? [ox + rx * bestT, oy + ry * bestT, oz + rz * bestT] : target;
  };

  const movedPos = (x: number, y: number, z: number): [number, number, number] => {
    const rawTarget = curvedWallVertPos.get(vertexCoordKey(x, y, z)) ?? [x + dx, y + dy, z + dz];
    return clampRayToOpposingWalls(x, y, z, rawTarget);
  };

  const matchCurvedSeamClamp = (
    vx: number,
    vy: number,
    vz: number,
  ): { seam: CurvedSeamEntry; wfNorm: [number, number, number] } | null => {
    const key = vertexCoordKey(vx, vy, vz);
    const vAlong = vx * normal.x + vy * normal.y + vz * normal.z;
    let bestPerpSq = Infinity;
    let best: { seam: CurvedSeamEntry; wfNorm: [number, number, number] } | null = null;
    for (const cw of curvedWallFaces) {
      let wfNorm = cw.vertNormals.get(key);
      if (!wfNorm) {
        const wf = solid.faces[cw.faceIdx];
        const wPos = wf.positions;
        const wNrm = wf.normals;
        const wIdx = wf.indices;
        let bestTriSq = 0.05 * 0.05;
        let bestTriIdx = -1;
        for (let t = 0; t + 2 < wIdx.length; t += 3) {
          const i0 = wIdx[t], i1 = wIdx[t + 1], i2 = wIdx[t + 2];
          const dSq = pointTriDistSq(
            vx, vy, vz,
            wPos[i0 * 3], wPos[i0 * 3 + 1], wPos[i0 * 3 + 2],
            wPos[i1 * 3], wPos[i1 * 3 + 1], wPos[i1 * 3 + 2],
            wPos[i2 * 3], wPos[i2 * 3 + 1], wPos[i2 * 3 + 2],
          );
          if (dSq < bestTriSq) {
            bestTriSq = dSq;
            bestTriIdx = i0;
          }
        }
        if (bestTriIdx >= 0 && bestTriIdx * 3 + 2 < wNrm.length) {
          const nx = wNrm[bestTriIdx * 3], ny = wNrm[bestTriIdx * 3 + 1], nz = wNrm[bestTriIdx * 3 + 2];
          const nLen = Math.hypot(nx, ny, nz);
          if (nLen >= 1e-6) wfNorm = [nx / nLen, ny / nLen, nz / nLen];
        }
      }
      if (!wfNorm) continue;
      for (const seam of cw.seams) {
        // Only points strictly inside the swept-back interval (movedAlong, origAlong]
        if (vAlong <= seam.movedAlong + 1e-4 || vAlong > seam.origAlong + 0.05) continue;
        const ddx = vx - seam.origPos[0];
        const ddy = vy - seam.origPos[1];
        const ddz = vz - seam.origPos[2];
        const da = ddx * normal.x + ddy * normal.y + ddz * normal.z;
        const perpSq = Math.max(0, ddx * ddx + ddy * ddy + ddz * ddz - da * da);
        if (perpSq < bestPerpSq) {
          bestPerpSq = perpSq;
          best = { seam, wfNorm };
        }
      }
    }
    return best;
  };

  const resolveWallVertex = (
    vx: number,
    vy: number,
    vz: number,
  ): { pt: [number, number, number]; onBoundary: boolean } => {
    if (boundaryVertKeys.has(vertexCoordKey(vx, vy, vz))) {
      return { pt: movedPos(vx, vy, vz), onBoundary: true };
    }
    // Adjacent B-Rep faces can tessellate shared curved arcs at >0.001 mm offsets;
    // snap any vertex within 0.05 mm of an open boundary edge onto the moved edge.
    let bestSq = 0.05 * 0.05;
    let bestPt: [number, number, number] | null = null;
    for (const edge of openBoundaryEdges) {
      const abx = edge.bx - edge.ax, aby = edge.by - edge.ay, abz = edge.bz - edge.az;
      const lenSq = abx * abx + aby * aby + abz * abz;
      const t =
        lenSq > 1e-12
          ? Math.max(
              0,
              Math.min(1, ((vx - edge.ax) * abx + (vy - edge.ay) * aby + (vz - edge.az) * abz) / lenSq),
            )
          : 0;
      const cx = edge.ax + t * abx, cy = edge.ay + t * aby, cz = edge.az + t * abz;
      const dSq = (vx - cx) ** 2 + (vy - cy) ** 2 + (vz - cz) ** 2;
      if (dSq <= bestSq) {
        bestSq = dSq;
        const a1 = movedPos(edge.ax, edge.ay, edge.az);
        const b1 = movedPos(edge.bx, edge.by, edge.bz);
        bestPt = [a1[0] + t * (b1[0] - a1[0]), a1[1] + t * (b1[1] - a1[1]), a1[2] + t * (b1[2] - a1[2])];
      }
    }
    return bestPt ? { pt: bestPt, onBoundary: true } : { pt: [vx, vy, vz], onBoundary: false };
  };

  const outPos: number[] = [];
  const outNorm: number[] = [];

  const pushTriWithFaceNormals = (
    p: [number, number, number][],
    n: [number, number, number][],
    smooth: boolean,
    expectedPlanarNormal?: THREE.Vector3,
  ) => {
    const abx = p[1][0] - p[0][0], aby = p[1][1] - p[0][1], abz = p[1][2] - p[0][2];
    const acx = p[2][0] - p[0][0], acy = p[2][1] - p[0][1], acz = p[2][2] - p[0][2];
    let fnx = aby * acz - abz * acy;
    let fny = abz * acx - abx * acz;
    let fnz = abx * acy - aby * acx;
    const flen = Math.hypot(fnx, fny, fnz);
    if (flen < 1e-12) return;
    fnx /= flen;
    fny /= flen;
    fnz /= flen;
    if (
      expectedPlanarNormal &&
      fnx * expectedPlanarNormal.x + fny * expectedPlanarNormal.y + fnz * expectedPlanarNormal.z <= 0
    ) {
      return;
    }

    for (let k = 0; k < 3; k += 1) {
      outPos.push(p[k][0], p[k][1], p[k][2]);
      if (smooth) {
        const nl = Math.hypot(n[k][0], n[k][1], n[k][2]);
        if (nl > 1e-6) outNorm.push(n[k][0] / nl, n[k][1] / nl, n[k][2] / nl);
        else outNorm.push(fnx, fny, fnz);
      } else {
        outNorm.push(fnx, fny, fnz);
      }
    }
  };

  // 1. Translated cap + blend faces
  for (const idx of capSet) {
    const face = solid.faces[idx];
    const smooth = isFilletFaceMesh(face) || !isPlanarFace(face);
    const pos = face.positions;
    const nrm = face.normals;
    const triIdx = face.indices;
    const triCount = triIdx.length > 0 ? Math.floor(triIdx.length / 3) : Math.floor(pos.length / 9);
    for (let t = 0; t < triCount; t += 1) {
      const i0 = triIdx.length > 0 ? triIdx[t * 3] : t * 3;
      const i1 = triIdx.length > 0 ? triIdx[t * 3 + 1] : t * 3 + 1;
      const i2 = triIdx.length > 0 ? triIdx[t * 3 + 2] : t * 3 + 2;
      const verts = [i0, i1, i2];
      const p: [number, number, number][] = verts.map((v) =>
        movedPos(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]),
      );
      const n: [number, number, number][] = verts.map((v) => [
        nrm[v * 3] ?? 0,
        nrm[v * 3 + 1] ?? 0,
        nrm[v * 3 + 2] ?? 0,
      ]);
      pushTriWithFaceNormals(p, n, smooth);
    }
  }

  // Classify wallSet faces into lengthening (pull moves boundary away from wall body) vs
  // shortening (pull moves boundary into wall body). Lengthening walls stay untouched on the
  // base solid and are extended with clean non-shearing bridge quads; shortening walls are
  // cleanly plane-clipped (when their cap boundary is planar) so holes/shelves never shear.
  const shorteningWallSet = new Set<number>();
  const shorteningWallEdgeSet = new Set<string>();
  const shorteningWallPlane = new Map<number, { cutAlong: number; keepSign: number }>();
  const curvedBridgeNormals = new Map<string, [number, number, number]>();

  const clipTriAgainstHalfSpace = (
    pts: [number, number, number][],
    nrms: [number, number, number][],
    cutAlong: number,
    keepSign: number,
  ): { pts: [number, number, number][]; nrms: [number, number, number][] } => {
    const outP: [number, number, number][] = [];
    const outN: [number, number, number][] = [];
    const signed = pts.map(
      (pt) => ((pt[0] * normal.x + pt[1] * normal.y + pt[2] * normal.z) - cutAlong) * keepSign,
    );
    for (let i = 0; i < 3; i += 1) {
      const j = (i + 1) % 3;
      const sa = signed[i];
      const sb = signed[j];
      const inA = sa >= -1e-5;
      const inB = sb >= -1e-5;
      if (inA) {
        outP.push(pts[i]);
        outN.push(nrms[i]);
      }
      if (inA !== inB) {
        const denom = sa - sb;
        const t = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, sa / denom)) : 0.5;
        outP.push([
          pts[i][0] + (pts[j][0] - pts[i][0]) * t,
          pts[i][1] + (pts[j][1] - pts[i][1]) * t,
          pts[i][2] + (pts[j][2] - pts[i][2]) * t,
        ]);
        outN.push([
          nrms[i][0] + (nrms[j][0] - nrms[i][0]) * t,
          nrms[i][1] + (nrms[j][1] - nrms[i][1]) * t,
          nrms[i][2] + (nrms[j][2] - nrms[i][2]) * t,
        ]);
      }
    }
    return { pts: outP, nrms: outN };
  };

  for (const idx of wallSet) {
    const face = solid.faces[idx];
    const pos = face.positions;
    const nrm = face.normals;
    let bSum = 0;
    let bCount = 0;
    let bMin = Infinity;
    let bMax = -Infinity;
    let nbSum = 0;
    let nbCount = 0;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const vx = pos[i], vy = pos[i + 1], vz = pos[i + 2];
      const k = vertexCoordKey(vx, vy, vz);
      const along = vx * normal.x + vy * normal.y + vz * normal.z;
      if (boundaryVertKeys.has(k)) {
        bSum += along;
        bCount += 1;
        if (along < bMin) bMin = along;
        if (along > bMax) bMax = along;
        if (!isPlanarFace(face) && i + 2 < nrm.length && !curvedBridgeNormals.has(k)) {
          const nx = nrm[i], ny = nrm[i + 1], nz = nrm[i + 2];
          const dotN = nx * normal.x + ny * normal.y + nz * normal.z;
          const px = nx - dotN * normal.x;
          const py = ny - dotN * normal.y;
          const pz = nz - dotN * normal.z;
          const pLen = Math.hypot(px, py, pz);
          if (pLen > 1e-6) curvedBridgeNormals.set(k, [px / pLen, py / pLen, pz / pLen]);
        }
      } else {
        nbSum += along;
        nbCount += 1;
      }
    }
    const bAvg = bCount > 0 ? bSum / bCount : 0;
    const nbAvg = nbCount > 0 ? nbSum / nbCount : bAvg;
    const delta = nbAvg - bAvg;
    const isShortening = distance < -1e-4 ? delta * distance >= -1e-4 : delta * distance > 1e-4;
    if (!isShortening) continue;

    shorteningWallSet.add(idx);
    if (
      bCount > 0 &&
      bMax - bMin < 0.05 &&
      opposingCurvedWalls.length === 0 &&
      curvedWallFaces.length === 0
    ) {
      const keepSign = delta < 0 ? -1 : 1;
      shorteningWallPlane.set(idx, { cutAlong: bAvg + distance, keepSign });
    }

    const triIdx = face.indices;
    const triCount = triIdx.length > 0 ? Math.floor(triIdx.length / 3) : Math.floor(pos.length / 9);
    for (let t = 0; t < triCount; t += 1) {
      const i0 = triIdx.length > 0 ? triIdx[t * 3] : t * 3;
      const i1 = triIdx.length > 0 ? triIdx[t * 3 + 1] : t * 3 + 1;
      const i2 = triIdx.length > 0 ? triIdx[t * 3 + 2] : t * 3 + 2;
      const verts = [i0, i1, i2];
      for (let e = 0; e < 3; e += 1) {
        const va = verts[e];
        const vb = verts[(e + 1) % 3];
        const ka = vertexCoordKey(pos[va * 3], pos[va * 3 + 1], pos[va * 3 + 2]);
        const kb = vertexCoordKey(pos[vb * 3], pos[vb * 3 + 1], pos[vb * 3 + 2]);
        if (ka === kb) continue;
        shorteningWallEdgeSet.add(ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`);
      }
    }
  }

  // 2. Shortening side walls: plane-clip cleanly when boundary is planar, otherwise resolve vertices
  for (const idx of shorteningWallSet) {
    const face = solid.faces[idx];
    const planarWall = isPlanarFace(face);
    const expectedNormal = planarWall ? averageFaceNormal(face) : undefined;
    const smooth = isFilletFaceMesh(face) || !planarWall;
    const pos = face.positions;
    const nrm = face.normals;
    const triIdx = face.indices;
    const triCount = triIdx.length > 0 ? Math.floor(triIdx.length / 3) : Math.floor(pos.length / 9);
    const clipInfo = shorteningWallPlane.get(idx);

    if (clipInfo) {
      for (let t = 0; t < triCount; t += 1) {
        const i0 = triIdx.length > 0 ? triIdx[t * 3] : t * 3;
        const i1 = triIdx.length > 0 ? triIdx[t * 3 + 1] : t * 3 + 1;
        const i2 = triIdx.length > 0 ? triIdx[t * 3 + 2] : t * 3 + 2;
        const verts = [i0, i1, i2];
        const origPts: [number, number, number][] = verts.map((v) => [
          pos[v * 3],
          pos[v * 3 + 1],
          pos[v * 3 + 2],
        ]);
        const origNrms: [number, number, number][] = verts.map((v) => [
          nrm[v * 3] ?? 0,
          nrm[v * 3 + 1] ?? 0,
          nrm[v * 3 + 2] ?? 0,
        ]);
        const clipped = clipTriAgainstHalfSpace(origPts, origNrms, clipInfo.cutAlong, clipInfo.keepSign);
        if (clipped.pts.length === 3) {
          pushTriWithFaceNormals(clipped.pts, clipped.nrms, smooth, expectedNormal);
        } else if (clipped.pts.length === 4) {
          pushTriWithFaceNormals(
            [clipped.pts[0], clipped.pts[1], clipped.pts[2]],
            [clipped.nrms[0], clipped.nrms[1], clipped.nrms[2]],
            smooth,
            expectedNormal,
          );
          pushTriWithFaceNormals(
            [clipped.pts[0], clipped.pts[2], clipped.pts[3]],
            [clipped.nrms[0], clipped.nrms[2], clipped.nrms[3]],
            smooth,
            expectedNormal,
          );
        }
      }
      continue;
    }

    for (let t = 0; t < triCount; t += 1) {
      const i0 = triIdx.length > 0 ? triIdx[t * 3] : t * 3;
      const i1 = triIdx.length > 0 ? triIdx[t * 3 + 1] : t * 3 + 1;
      const i2 = triIdx.length > 0 ? triIdx[t * 3 + 2] : t * 3 + 2;
      const verts = [i0, i1, i2];
      const origPts: [number, number, number][] = verts.map((v) => [
        pos[v * 3],
        pos[v * 3 + 1],
        pos[v * 3 + 2],
      ]);
      const resolved = origPts.map(([vx, vy, vz]) => resolveWallVertex(vx, vy, vz));
      const p: [number, number, number][] = resolved.map((r) => r.pt);
      if (distance < -1e-4 && curvedWallFaces.length > 0) {
        const anyMoved = resolved.some((r) => r.onBoundary);
        for (let k = 0; k < 3; k += 1) {
          if (resolved[k].onBoundary) continue;
          const [vx, vy, vz] = origPts[k];
          const match = matchCurvedSeamClamp(vx, vy, vz);
          if (!match) continue;
          const exteriorTri =
            anyMoved ||
            origPts.some(
              (op, j) =>
                j !== k &&
                (op[0] - vx) * match.wfNorm[0] +
                  (op[1] - vy) * match.wfNorm[1] +
                  (op[2] - vz) * match.wfNorm[2] >
                  0.05,
            );
          if (exteriorTri) {
            p[k] = match.seam.movedPos;
          }
        }
      }
      const n: [number, number, number][] = verts.map((v) => [
        nrm[v * 3] ?? 0,
        nrm[v * 3 + 1] ?? 0,
        nrm[v * 3 + 2] ?? 0,
      ]);
      pushTriWithFaceNormals(p, n, smooth, expectedNormal);
    }
  }

  // 3. Clean non-shearing bridge quads for every open boundary edge not handled by a shortening wall
  if (distance > 1e-4) {
    for (const edge of openBoundaryEdges) {
      if (shorteningWallEdgeSet.has(edge.edgeKey)) continue;
      const a0: [number, number, number] = [edge.ax, edge.ay, edge.az];
      const b0: [number, number, number] = [edge.bx, edge.by, edge.bz];
      const a1 = movedPos(edge.ax, edge.ay, edge.az);
      const b1 = movedPos(edge.bx, edge.by, edge.bz);
      const nA = curvedBridgeNormals.get(vertexCoordKey(edge.ax, edge.ay, edge.az));
      const nB = curvedBridgeNormals.get(vertexCoordKey(edge.bx, edge.by, edge.bz));
      if (nA && nB) {
        pushTriWithFaceNormals([a0, b0, b1], [nA, nB, nB], true);
        pushTriWithFaceNormals([a0, b1, a1], [nA, nB, nA], true);
      } else {
        pushTriWithFaceNormals([a0, b0, b1], [[0, 0, 1], [0, 0, 1], [0, 0, 1]], false);
        pushTriWithFaceNormals([a0, b1, a1], [[0, 0, 1], [0, 0, 1], [0, 0, 1]], false);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));

  const hiddenFaceIndices = new Set<number>([...capSet, ...shorteningWallSet]);
  const hiddenEdgeNames = new Set<string>();
  const edgeSegPositions: number[] = [];

  // Collect moved vs static vertices and cap triangles for accurate curved-edge matching
  const movedVerts: [number, number, number][] = [];
  const staticVertKeys = new Set<string>();
  const staticVerts: [number, number, number][] = [];
  const capTris: [number, number, number, number, number, number, number, number, number][] = [];

  let capMinX = Infinity, capMinY = Infinity, capMinZ = Infinity;
  let capMaxX = -Infinity, capMaxY = -Infinity, capMaxZ = -Infinity;
  for (const idx of capSet) {
    const face = solid.faces[idx];
    const pos = face.positions;
    const triIdx = face.indices;
    const triCount = triIdx.length > 0 ? Math.floor(triIdx.length / 3) : Math.floor(pos.length / 9);
    for (let t = 0; t < triCount; t += 1) {
      const i0 = (triIdx.length > 0 ? triIdx[t * 3] : t * 3) * 3;
      const i1 = (triIdx.length > 0 ? triIdx[t * 3 + 1] : t * 3 + 1) * 3;
      const i2 = (triIdx.length > 0 ? triIdx[t * 3 + 2] : t * 3 + 2) * 3;
      capTris.push([
        pos[i0], pos[i0 + 1], pos[i0 + 2],
        pos[i1], pos[i1 + 1], pos[i1 + 2],
        pos[i2], pos[i2 + 1], pos[i2 + 2],
      ]);
    }
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const vx = pos[i], vy = pos[i + 1], vz = pos[i + 2];
      movedVerts.push([vx, vy, vz]);
      if (vx < capMinX) capMinX = vx; if (vx > capMaxX) capMaxX = vx;
      if (vy < capMinY) capMinY = vy; if (vy > capMaxY) capMaxY = vy;
      if (vz < capMinZ) capMinZ = vz; if (vz > capMaxZ) capMaxZ = vz;
    }
  }
  const capPad = 0.5;
  capMinX -= capPad; capMinY -= capPad; capMinZ -= capPad;
  capMaxX += capPad; capMaxY += capPad; capMaxZ += capPad;

  for (let fi = 0; fi < solid.faces.length; fi += 1) {
    if (capSet.has(fi)) continue;
    const pos = solid.faces[fi].positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const vx = pos[i], vy = pos[i + 1], vz = pos[i + 2];
      if (vx < capMinX || vx > capMaxX || vy < capMinY || vy > capMaxY || vz < capMinZ || vz > capMaxZ) continue;
      const k = vertexCoordKey(vx, vy, vz);
      if (!movedEdgeKeys.has(k) && !staticVertKeys.has(k)) {
        staticVertKeys.add(k);
        staticVerts.push([vx, vy, vz]);
      }
    }
  }

  const nearVertList = (x: number, y: number, z: number, list: [number, number, number][], tolSq: number): number => {
    let best = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      const v = list[i];
      const dx = x - v[0], dy = y - v[1], dz = z - v[2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d < best) best = d;
      if (d < 1e-8) return d;
    }
    return best <= tolSq ? best : Infinity;
  };

  const nearCapTri = (x: number, y: number, z: number): number => {
    let best = Infinity;
    for (let i = 0; i < capTris.length; i += 1) {
      const t = capTris[i];
      const d = pointTriDistSq(x, y, z, t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7], t[8]);
      if (d < best) best = d;
      if (d < 1e-8) return d;
    }
    return best;
  };

  const classifyEdgeVertex = (x: number, y: number, z: number): 'moved' | 'static' | 'unknown' => {
    const k = vertexCoordKey(x, y, z);
    if (movedEdgeKeys.has(k)) return 'moved';
    if (staticVertKeys.has(k)) return 'static';
    const dMoved = nearVertList(x, y, z, movedVerts, 0.02 * 0.02);
    const dStatic = nearVertList(x, y, z, staticVerts, 0.02 * 0.02);
    if (dMoved < Infinity || dStatic < Infinity) {
      return dMoved <= dStatic ? 'moved' : 'static';
    }
    return 'unknown';
  };

  for (const edge of solid.edges) {
    if (edge.points.length < 6 || edge.splitsCoplanar || !drawnModelEdge(edge)) continue;
    const pts = edge.points;
    const vCount = Math.floor(pts.length / 3);
    // Fast AABB reject: if no point of this edge lies near capSet, it cannot move.
    let nearCapBox = false;
    for (let v = 0; v < vCount; v += 1) {
      const ex = pts[v * 3], ey = pts[v * 3 + 1], ez = pts[v * 3 + 2];
      if (ex >= capMinX && ex <= capMaxX && ey >= capMinY && ey <= capMaxY && ez >= capMinZ && ez <= capMaxZ) {
        nearCapBox = true;
        break;
      }
    }
    if (!nearCapBox) continue;
    const status: ('moved' | 'static' | 'unknown')[] = new Array(vCount);
    for (let v = 0; v < vCount; v += 1) {
      status[v] = classifyEdgeVertex(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]);
    }
    const moves: boolean[] = status.map((s) => s === 'moved');
    if (vCount > 2) {
      const startMoves = moves[0];
      const endMoves = moves[vCount - 1];
      const midIdx = Math.floor(vCount / 2) * 3;
      const midDistCap = nearCapTri(pts[midIdx], pts[midIdx + 1], pts[midIdx + 2]);
      if (startMoves && endMoves && midDistCap < 0.35 * 0.35) {
        for (let v = 1; v < vCount - 1; v += 1) {
          if (status[v] !== 'static' || nearCapTri(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]) < 0.05 * 0.05) {
            moves[v] = true;
          }
        }
      } else {
        for (let v = 0; v < vCount; v += 1) {
          if (status[v] === 'unknown' && nearCapTri(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]) < 0.2 * 0.2) {
            moves[v] = true;
          }
        }
      }
    }

    if (!moves.some(Boolean)) continue;
    hiddenEdgeNames.add(edge.edgeName);
    for (let v = 0; v < vCount - 1; v += 1) {
      const oax = pts[v * 3], oay = pts[v * 3 + 1], oaz = pts[v * 3 + 2];
      const obx = pts[(v + 1) * 3], oby = pts[(v + 1) * 3 + 1], obz = pts[(v + 1) * 3 + 2];
      // On a positive pull, if an edge transitions from moved -> static along a non-vertical
      // segment (e.g. a curved revolved edge meeting the cap), preserve the original segment
      // and add a clean vertical extension rather than shearing the curve diagonally.
      if (distance > 1e-4 && moves[v] !== moves[v + 1]) {
        const segX = obx - oax, segY = oby - oay, segZ = obz - oaz;
        const segLen = Math.hypot(segX, segY, segZ);
        const segAlign =
          segLen > 1e-6
            ? Math.abs((segX * normal.x + segY * normal.y + segZ * normal.z) / segLen)
            : 1;
        if (segAlign < 0.95) {
          if (segLen > 1e-5) edgeSegPositions.push(oax, oay, oaz, obx, oby, obz);
          const [mx, my, mz] = moves[v] ? [oax, oay, oaz] : [obx, oby, obz];
          const [nx, ny, nz] = movedPos(mx, my, mz);
          if ((mx - nx) ** 2 + (my - ny) ** 2 + (mz - nz) ** 2 >= 1e-10) {
            edgeSegPositions.push(mx, my, mz, nx, ny, nz);
          }
          continue;
        }
      }
      let ax = oax, ay = oay, az = oaz;
      let bx = obx, by = oby, bz = obz;
      if (moves[v]) {
        [ax, ay, az] = movedPos(ax, ay, az);
      } else if (distance < -1e-4 && curvedWallFaces.length > 0) {
        const clampA = matchCurvedSeamClamp(ax, ay, az);
        if (clampA) [ax, ay, az] = clampA.seam.movedPos;
      }
      if (moves[v + 1]) {
        [bx, by, bz] = movedPos(bx, by, bz);
      } else if (distance < -1e-4 && curvedWallFaces.length > 0) {
        const clampB = matchCurvedSeamClamp(bx, by, bz);
        if (clampB) [bx, by, bz] = clampB.seam.movedPos;
      }
      if ((ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2 < 1e-10) continue;
      edgeSegPositions.push(ax, ay, az, bx, by, bz);
    }
  }

  return {
    geometry,
    hiddenFaceIndices,
    movedEdgeKeys,
    edgePositions: new Float32Array(edgeSegPositions),
    hiddenEdgeNames,
  };
}

function closestPointBarycentricOnTri(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): { distSq: number; u: number; v: number; w: number } {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    return { distSq: apx * apx + apy * apy + apz * apz, u: 1, v: 0, w: 0 };
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return { distSq: bpx * bpx + bpy * bpy + bpz * bpz, u: 0, v: 1, w: 0 };
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = px - (ax + v * abx), dy = py - (ay + v * aby), dz = pz - (az + v * abz);
    return { distSq: dx * dx + dy * dy + dz * dz, u: 1 - v, v, w: 0 };
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return { distSq: cpx * cpx + cpy * cpy + cpz * cpz, u: 0, v: 0, w: 1 };
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = px - (ax + w * acx), dy = py - (ay + w * acy), dz = pz - (az + w * acz);
    return { distSq: dx * dx + dy * dy + dz * dz, u: 1 - w, v: 0, w };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = px - (bx + w * (cx - bx)), dy = py - (by + w * (cy - by)), dz = pz - (bz + w * (cz - bz));
    return { distSq: dx * dx + dy * dy + dz * dz, u: 0, v: 1 - w, w };
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return { distSq: dx * dx + dy * dy + dz * dz, u: 1 - v - w, v, w };
}

function pointTriDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  return closestPointBarycentricOnTri(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz).distSq;
}

interface OffsetConstraint {
  nx: number;
  ny: number;
  nz: number;
  target: number;
}

function solveOffsetConstraints(constraints: OffsetConstraint[]): [number, number, number] {
  if (constraints.length === 0) return [0, 0, 0];
  let dx = 0;
  let dy = 0;
  let dz = 0;
  const basis: [number, number, number][] = [];

  for (const c of constraints) {
    let px = c.nx;
    let py = c.ny;
    let pz = c.nz;
    for (const u of basis) {
      const proj = px * u[0] + py * u[1] + pz * u[2];
      px -= proj * u[0];
      py -= proj * u[1];
      pz -= proj * u[2];
    }
    const pLen = Math.hypot(px, py, pz);
    if (pLen <= 0.05) continue;
    const ux = px / pLen;
    const uy = py / pLen;
    const uz = pz / pLen;
    const res = c.target - (c.nx * dx + c.ny * dy + c.nz * dz);
    const step = res / pLen;
    dx += step * ux;
    dy += step * uy;
    dz += step * uz;
    basis.push([ux, uy, uz]);
    if (basis.length === 3) break;
  }

  return [dx, dy, dz];
}

function estimateCylinderInfo(
  solid: TessellatedSolid,
  faceIndices: number[],
): { radius: number; isHole: boolean } | null {
  const verts: { x: number; y: number; z: number; nx: number; ny: number; nz: number }[] = [];
  for (const fi of faceIndices) {
    const f = solid.faces[fi];
    if (!f || f.geomType !== 'cylinder') continue;
    const pos = f.positions;
    const nrm = f.normals;
    const vCount = Math.floor(pos.length / 3);
    for (let v = 0; v < vCount; v += 1) {
      const nx = nrm[v * 3] ?? 0;
      const ny = nrm[v * 3 + 1] ?? 0;
      const nz = nrm[v * 3 + 2] ?? 0;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-6) continue;
      verts.push({
        x: pos[v * 3],
        y: pos[v * 3 + 1],
        z: pos[v * 3 + 2],
        nx: nx / nl,
        ny: ny / nl,
        nz: nz / nl,
      });
    }
  }
  if (verts.length < 2) return null;
  const v0 = verts[0];
  let best = verts[1];
  let minDot = Infinity;
  for (let i = 1; i < verts.length; i += 1) {
    const d = v0.nx * verts[i].nx + v0.ny * verts[i].ny + v0.nz * verts[i].nz;
    if (d < minDot) {
      minDot = d;
      best = verts[i];
    }
  }
  const dnx = best.nx - v0.nx;
  const dny = best.ny - v0.ny;
  const dnz = best.nz - v0.nz;
  const dnLen = Math.hypot(dnx, dny, dnz);
  if (dnLen < 0.05) return null;

  let ax = v0.ny * best.nz - v0.nz * best.ny;
  let ay = v0.nz * best.nx - v0.nx * best.nz;
  let az = v0.nx * best.ny - v0.ny * best.nx;
  const aLen = Math.hypot(ax, ay, az);
  let dpx = best.x - v0.x;
  let dpy = best.y - v0.y;
  let dpz = best.z - v0.z;
  if (aLen > 1e-5) {
    ax /= aLen;
    ay /= aLen;
    az /= aLen;
    const along = dpx * ax + dpy * ay + dpz * az;
    dpx -= along * ax;
    dpy -= along * ay;
    dpz -= along * az;
  } else {
    // Opposite normals (~180 deg): project along normal difference vector n0
    const along = dpx * v0.nx + dpy * v0.ny + dpz * v0.nz;
    dpx = along * v0.nx;
    dpy = along * v0.ny;
    dpz = along * v0.nz;
  }
  const dpLen = Math.hypot(dpx, dpy, dpz);
  const radius = dpLen / dnLen;
  if (!(radius > 1e-4)) return null;
  const isHole = dpx * dnx + dpy * dny + dpz * dnz < 0;
  return { radius, isHole };
}

/**
 * Builds a live preview mesh when pulling/pushing a fillet face or cylindrical wall (Q / offsetFaces).
 * SMLib propagates `offsetFaces` across G1-smooth tangent seams (expanding/shrinking
 * the fillet or hole radius along its smooth chain and offsetting tangent walls intact while
 * stretching sharp-cornered adjacent faces cleanly).
 */
export function buildFilletOffsetPullMesh(
  solid: TessellatedSolid,
  picked: PickedFace,
  distance: number,
): BlendedFacePullResult | null {
  const pickedIndices = findPickedFaceIndices(solid, picked);
  if (pickedIndices.length === 0) return null;
  const pickedHasFilletFlag = pickedIndices.some((idx) => isFilletFaceMesh(solid.faces[idx]));
  const pickedIsCylinder = pickedIndices.some((idx) => solid.faces[idx]?.geomType === 'cylinder');
  const pickedIsCurvedBlend = pickedIndices.some((idx) => {
    const f = solid.faces[idx];
    return f != null && !isPlanarFace(f);
  });
  if (!pickedHasFilletFlag && !pickedIsCylinder && !pickedIsCurvedBlend) return null;

  let effectiveDistance = distance;
  if (!pickedHasFilletFlag && pickedIsCylinder) {
    const info = estimateCylinderInfo(solid, pickedIndices);
    if (info) {
      const minKeep = 0.05;
      if (info.isHole && effectiveDistance > 0) {
        effectiveDistance = Math.min(effectiveDistance, Math.max(0.01, info.radius - minKeep));
      } else if (!info.isHole && effectiveDistance < 0) {
        effectiveDistance = Math.max(effectiveDistance, -Math.max(0.01, info.radius - minKeep));
      }
    }
  }

  const facePlanar = solid.faces.map((f) => isPlanarFace(f));
  const faceAvgNorm = solid.faces.map((f) => averageFaceNormal(f));

  const CELL = 0.05;
  const WELD_TOL_SQ = 0.02 * 0.02;
  const grid = new Map<string, number[]>();

  interface ClusterEntry {
    faceIdx: number;
    nx: number;
    ny: number;
    nz: number;
  }
  interface Cluster {
    x: number;
    y: number;
    z: number;
    entries: ClusterEntry[];
  }
  const clusters: Cluster[] = [];
  const faceVertCluster: number[][] = solid.faces.map(() => []);

  const gridKey = (gx: number, gy: number, gz: number) => `${gx},${gy},${gz}`;
  const getOrCreateCluster = (x: number, y: number, z: number): number => {
    const gx = Math.floor(x / CELL);
    const gy = Math.floor(y / CELL);
    const gz = Math.floor(z / CELL);
    let best = -1;
    let bestD = WELD_TOL_SQ;
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let oz = -1; oz <= 1; oz += 1) {
          const list = grid.get(gridKey(gx + ox, gy + oy, gz + oz));
          if (!list) continue;
          for (const cid of list) {
            const c = clusters[cid];
            const d = (x - c.x) * (x - c.x) + (y - c.y) * (y - c.y) + (z - c.z) * (z - c.z);
            if (d <= bestD) {
              bestD = d;
              best = cid;
            }
          }
        }
      }
    }
    if (best >= 0) return best;
    const cid = clusters.length;
    clusters.push({ x, y, z, entries: [] });
    const k = gridKey(gx, gy, gz);
    const bucket = grid.get(k);
    if (bucket) bucket.push(cid);
    else grid.set(k, [cid]);
    return cid;
  };

  for (let fi = 0; fi < solid.faces.length; fi += 1) {
    const face = solid.faces[fi];
    const pos = face.positions;
    const nrm = face.normals;
    const planar = facePlanar[fi];
    const pNorm = faceAvgNorm[fi];
    const vCount = Math.floor(pos.length / 3);
    const mapping = new Array<number>(vCount);

    for (let v = 0; v < vCount; v += 1) {
      const x = pos[v * 3];
      const y = pos[v * 3 + 1];
      const z = pos[v * 3 + 2];
      let nx = pNorm.x;
      let ny = pNorm.y;
      let nz = pNorm.z;
      if (!planar && nrm.length >= (v + 1) * 3) {
        const nl = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]);
        if (nl > 1e-6) {
          nx = nrm[v * 3] / nl;
          ny = nrm[v * 3 + 1] / nl;
          nz = nrm[v * 3 + 2] / nl;
        }
      }
      const cid = getOrCreateCluster(x, y, z);
      mapping[v] = cid;
      const cl = clusters[cid];
      const dup = cl.entries.some(
        (e) => e.faceIdx === fi && e.nx * nx + e.ny * ny + e.nz * nz > 0.999,
      );
      if (!dup) cl.entries.push({ faceIdx: fi, nx, ny, nz });
    }
    faceVertCluster[fi] = mapping;
  }

  // Detect G1-smooth face neighbors (>= 2 smooth shared vertices spaced > 0.02mm apart).
  const smoothPairs = new Map<string, { a: number; b: number; first: Cluster; linked: boolean }>();
  const smoothAdj = new Map<number, Set<number>>();
  const addSmoothLink = (a: number, b: number) => {
    let sa = smoothAdj.get(a);
    if (!sa) {
      sa = new Set();
      smoothAdj.set(a, sa);
    }
    sa.add(b);
    let sb = smoothAdj.get(b);
    if (!sb) {
      sb = new Set();
      smoothAdj.set(b, sb);
    }
    sb.add(a);
  };

  for (const cl of clusters) {
    if (cl.entries.length < 2) continue;
    for (let i = 0; i < cl.entries.length; i += 1) {
      const ei = cl.entries[i];
      for (let j = i + 1; j < cl.entries.length; j += 1) {
        const ej = cl.entries[j];
        if (ei.faceIdx === ej.faceIdx) continue;
        if (ei.nx * ej.nx + ei.ny * ej.ny + ei.nz * ej.nz <= 0.96) continue;
        const a = Math.min(ei.faceIdx, ej.faceIdx);
        const b = Math.max(ei.faceIdx, ej.faceIdx);
        const key = `${a}:${b}`;
        const rec = smoothPairs.get(key);
        if (!rec) {
          smoothPairs.set(key, { a, b, first: cl, linked: false });
        } else if (!rec.linked) {
          const dSq =
            (cl.x - rec.first.x) * (cl.x - rec.first.x) +
            (cl.y - rec.first.y) * (cl.y - rec.first.y) +
            (cl.z - rec.first.z) * (cl.z - rec.first.z);
          if (dSq > 0.02 * 0.02) {
            rec.linked = true;
            addSmoothLink(a, b);
          }
        }
      }
    }
  }

  const offsetSet = new Set<number>(pickedIndices);
  const queue = [...pickedIndices];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const nbrs = smoothAdj.get(cur);
    if (!nbrs) continue;
    for (const n of nbrs) {
      if (!offsetSet.has(n)) {
        offsetSet.add(n);
        queue.push(n);
      }
    }
  }
  if (!pickedHasFilletFlag && !pickedIsCylinder && ![...offsetSet].some((idx) => isFilletFaceMesh(solid.faces[idx]))) {
    return null;
  }

  const clusterDisp: [number, number, number][] = clusters.map((cl) => {
    const touchesMoved = cl.entries.some((e) => offsetSet.has(e.faceIdx));
    if (!touchesMoved) return [0, 0, 0];
    const movedConstraints: OffsetConstraint[] = [];
    const fixedConstraints: OffsetConstraint[] = [];
    for (const e of cl.entries) {
      if (offsetSet.has(e.faceIdx)) {
        movedConstraints.push({ nx: e.nx, ny: e.ny, nz: e.nz, target: effectiveDistance });
      } else {
        fixedConstraints.push({ nx: e.nx, ny: e.ny, nz: e.nz, target: 0 });
      }
    }
    return solveOffsetConstraints([...movedConstraints, ...fixedConstraints]);
  });

  const affectedFaces = new Set<number>(offsetSet);
  for (let fi = 0; fi < solid.faces.length; fi += 1) {
    if (affectedFaces.has(fi)) continue;
    const mapping = faceVertCluster[fi];
    for (let v = 0; v < mapping.length; v += 1) {
      const d = clusterDisp[mapping[v]];
      if (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] > 1e-10) {
        affectedFaces.add(fi);
        break;
      }
    }
  }

  const outPos: number[] = [];
  const outNorm: number[] = [];

  for (const fi of affectedFaces) {
    const face = solid.faces[fi];
    const pos = face.positions;
    const nrm = face.normals;
    const triIdx = face.indices;
    const mapping = faceVertCluster[fi];
    const smooth = isFilletFaceMesh(face) || !facePlanar[fi];
    const triCount = triIdx.length > 0 ? Math.floor(triIdx.length / 3) : Math.floor(pos.length / 9);

    for (let t = 0; t < triCount; t += 1) {
      const i0 = triIdx.length > 0 ? triIdx[t * 3] : t * 3;
      const i1 = triIdx.length > 0 ? triIdx[t * 3 + 1] : t * 3 + 1;
      const i2 = triIdx.length > 0 ? triIdx[t * 3 + 2] : t * 3 + 2;
      const vs = [i0, i1, i2];
      const p: [number, number, number][] = vs.map((v) => {
        const d = clusterDisp[mapping[v]];
        return [pos[v * 3] + d[0], pos[v * 3 + 1] + d[1], pos[v * 3 + 2] + d[2]];
      });
      const abx = p[1][0] - p[0][0], aby = p[1][1] - p[0][1], abz = p[1][2] - p[0][2];
      const acx = p[2][0] - p[0][0], acy = p[2][1] - p[0][1], acz = p[2][2] - p[0][2];
      let fnx = aby * acz - abz * acy;
      let fny = abz * acx - abx * acz;
      let fnz = abx * acy - aby * acx;
      const flen = Math.hypot(fnx, fny, fnz);
      if (flen < 1e-12) continue;
      fnx /= flen;
      fny /= flen;
      fnz /= flen;

      for (let k = 0; k < 3; k += 1) {
        outPos.push(p[k][0], p[k][1], p[k][2]);
        if (smooth && nrm.length >= (vs[k] + 1) * 3) {
          const nx = nrm[vs[k] * 3];
          const ny = nrm[vs[k] * 3 + 1];
          const nz = nrm[vs[k] * 3 + 2];
          const nl = Math.hypot(nx, ny, nz);
          if (nl > 1e-6) outNorm.push(nx / nl, ny / nl, nz / nl);
          else outNorm.push(fnx, fny, fnz);
        } else {
          outNorm.push(fnx, fny, fnz);
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));

  // Precompute per-face AABBs for fast interior-point normal lookup on curved edges.
  const faceBounds = solid.faces.map((face) => {
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const pos = face.positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    return { minX: minX - 0.85, minY: minY - 0.85, minZ: minZ - 0.85, maxX: maxX + 0.85, maxY: maxY + 0.85, maxZ: maxZ + 0.85 };
  });

  const dispAtPoint = (x: number, y: number, z: number): [number, number, number] => {
    const gx = Math.floor(x / CELL);
    const gy = Math.floor(y / CELL);
    const gz = Math.floor(z / CELL);
    let best = -1;
    let bestD = WELD_TOL_SQ;
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let oz = -1; oz <= 1; oz += 1) {
          const list = grid.get(gridKey(gx + ox, gy + oy, gz + oz));
          if (!list) continue;
          for (const cid of list) {
            const c = clusters[cid];
            const d = (x - c.x) * (x - c.x) + (y - c.y) * (y - c.y) + (z - c.z) * (z - c.z);
            if (d <= bestD) {
              bestD = d;
              best = cid;
            }
          }
        }
      }
    }
    if (best >= 0) return clusterDisp[best];

    const movedConstraints: OffsetConstraint[] = [];
    const fixedConstraints: OffsetConstraint[] = [];
    for (let fi = 0; fi < solid.faces.length; fi += 1) {
      const bb = faceBounds[fi];
      if (x < bb.minX || x > bb.maxX || y < bb.minY || y > bb.maxY || z < bb.minZ || z > bb.maxZ) continue;
      const face = solid.faces[fi];
      const pos = face.positions;
      const nrm = face.normals;
      const triIdx = face.indices;
      const triCount = triIdx.length > 0 ? Math.floor(triIdx.length / 3) : Math.floor(pos.length / 9);
      let bestTriD = 0.8 * 0.8;
      let bestHit: { u: number; v: number; w: number; i0: number; i1: number; i2: number } | null = null;
      for (let t = 0; t < triCount; t += 1) {
        const i0 = triIdx.length > 0 ? triIdx[t * 3] : t * 3;
        const i1 = triIdx.length > 0 ? triIdx[t * 3 + 1] : t * 3 + 1;
        const i2 = triIdx.length > 0 ? triIdx[t * 3 + 2] : t * 3 + 2;
        const hit = closestPointBarycentricOnTri(
          x, y, z,
          pos[i0 * 3], pos[i0 * 3 + 1], pos[i0 * 3 + 2],
          pos[i1 * 3], pos[i1 * 3 + 1], pos[i1 * 3 + 2],
          pos[i2 * 3], pos[i2 * 3 + 1], pos[i2 * 3 + 2],
        );
        if (hit.distSq < bestTriD) {
          bestTriD = hit.distSq;
          bestHit = { u: hit.u, v: hit.v, w: hit.w, i0, i1, i2 };
        }
      }
      if (!bestHit) continue;
      let nx = faceAvgNorm[fi].x;
      let ny = faceAvgNorm[fi].y;
      let nz = faceAvgNorm[fi].z;
      if (!facePlanar[fi] && nrm.length > 0) {
        const ix =
          bestHit.u * (nrm[bestHit.i0 * 3] ?? 0) +
          bestHit.v * (nrm[bestHit.i1 * 3] ?? 0) +
          bestHit.w * (nrm[bestHit.i2 * 3] ?? 0);
        const iy =
          bestHit.u * (nrm[bestHit.i0 * 3 + 1] ?? 0) +
          bestHit.v * (nrm[bestHit.i1 * 3 + 1] ?? 0) +
          bestHit.w * (nrm[bestHit.i2 * 3 + 1] ?? 0);
        const iz =
          bestHit.u * (nrm[bestHit.i0 * 3 + 2] ?? 0) +
          bestHit.v * (nrm[bestHit.i1 * 3 + 2] ?? 0) +
          bestHit.w * (nrm[bestHit.i2 * 3 + 2] ?? 0);
        const nl = Math.hypot(ix, iy, iz);
        if (nl > 1e-6) {
          nx = ix / nl;
          ny = iy / nl;
          nz = iz / nl;
        }
      }
      if (offsetSet.has(fi)) {
        movedConstraints.push({ nx, ny, nz, target: effectiveDistance });
      } else {
        fixedConstraints.push({ nx, ny, nz, target: 0 });
      }
    }
    if (movedConstraints.length === 0) return [0, 0, 0];
    return solveOffsetConstraints([...movedConstraints, ...fixedConstraints]);
  };

  const movedEdgeKeys = new Set<string>();
  for (const cl of clusters) {
    if (cl.entries.some((e) => offsetSet.has(e.faceIdx))) {
      movedEdgeKeys.add(vertexCoordKey(cl.x, cl.y, cl.z));
    }
  }

  const hiddenEdgeNames = new Set<string>();
  const edgeSegPositions: number[] = [];
  for (const edge of solid.edges) {
    if (edge.points.length < 6 || edge.splitsCoplanar || !drawnModelEdge(edge)) continue;
    const pts = edge.points;
    const vCount = Math.floor(pts.length / 3);
    const disps: [number, number, number][] = new Array(vCount);
    let anyMoved = false;
    for (let v = 0; v < vCount; v += 1) {
      const d = dispAtPoint(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]);
      disps[v] = d;
      if (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] > 1e-10) anyMoved = true;
    }
    if (!anyMoved) continue;
    hiddenEdgeNames.add(edge.edgeName);
    for (let v = 0; v < vCount - 1; v += 1) {
      const da = disps[v];
      const db = disps[v + 1];
      edgeSegPositions.push(
        pts[v * 3] + da[0],
        pts[v * 3 + 1] + da[1],
        pts[v * 3 + 2] + da[2],
        pts[(v + 1) * 3] + db[0],
        pts[(v + 1) * 3 + 1] + db[1],
        pts[(v + 1) * 3 + 2] + db[2],
      );
    }
  }

  return {
    geometry,
    hiddenFaceIndices: affectedFaces,
    movedEdgeKeys,
    edgePositions: new Float32Array(edgeSegPositions),
    hiddenEdgeNames,
  };
}
