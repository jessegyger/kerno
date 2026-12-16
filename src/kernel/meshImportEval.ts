/**
 * Mesh-body import evaluator & timeline transform replay for STL, OBJ, and 3MF files.
 *
 * Keeps triangle meshes fast in the mesh stage (avoiding SMLib NURBS explosion)
 * while supporting full timeline replay of Move, Align, Scale, and Remove Body.
 */
import type { Manifold, ManifoldToplevel, Mat4 } from 'manifold-3d';
import type { DocumentModel, FeatureNode } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import { angleDeg, lengthMm, type ExpressionInput } from '../core/expressions/parameters';
import {
  base64ToUint8Array,
  isMeshImportFilename,
  parseMeshFileBytes,
  parseObjBytes,
  parseStlBytes,
  type ParsedMeshBody,
} from '../core/io/meshImport';
import { createEmptyNameTable } from '../core/naming/names';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import { loopsForProfiles, type ExtrudeProfile } from '../solid/extrude';
import { extrudeSpanRange, type ExtrudeOperation, type ExtrudeSpan } from '../solid/span';
import type { TessellatedFaceMesh, TessellatedSolid } from './adapter';
import type { FeatureReport } from './regen';

const parsedMeshCache = new Map<string, ParsedMeshBody[]>();
const MAX_MESH_CACHE_ENTRIES = 24;

function meshCacheKey(filename: string, dataBase64: string): string {
  return `${filename.toLowerCase()}|${dataBase64.length}|${dataBase64.slice(0, 48)}|${dataBase64.slice(-48)}`;
}

function cachePut(key: string, bodies: ParsedMeshBody[]): void {
  if (parsedMeshCache.size >= MAX_MESH_CACHE_ENTRIES) {
    const oldest = parsedMeshCache.keys().next().value;
    if (oldest !== undefined) parsedMeshCache.delete(oldest);
  }
  parsedMeshCache.set(key, bodies);
}

/**
 * Async pre-warm called in the Web Worker before synchronous `regenerateDocument`.
 * Ensures Deflate-compressed `.3mf` archives are decompressed and cached before sync regen.
 */
export async function prewarmMeshImports(doc: DocumentModel): Promise<void> {
  const limit = doc.rollbackIndex ?? doc.features.length;
  for (let i = 0; i < limit && i < doc.features.length; i += 1) {
    const f = doc.features[i];
    if (!f || f.suppressed || f.type !== 'solid.import') continue;
    const filename = typeof f.params.filename === 'string' ? f.params.filename : '';
    const dataBase64 = typeof f.params.dataBase64 === 'string' ? f.params.dataBase64 : '';
    if (!filename || !dataBase64 || !isMeshImportFilename(filename)) continue;
    const key = meshCacheKey(filename, dataBase64);
    if (parsedMeshCache.has(key)) continue;
    try {
      const bytes = base64ToUint8Array(dataBase64);
      const bodies = await parseMeshFileBytes(bytes, filename);
      cachePut(key, bodies);
    } catch {
      // Surface parse error during evaluation below
    }
  }
}

export function getCachedOrSyncParsedMesh(filename: string, dataBase64: string): ParsedMeshBody[] | null {
  const key = meshCacheKey(filename, dataBase64);
  const cached = parsedMeshCache.get(key);
  if (cached) return cached;
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'stl') {
    const parsed = parseStlBytes(base64ToUint8Array(dataBase64), filename);
    cachePut(key, parsed);
    return parsed;
  }
  if (ext === 'obj') {
    const parsed = parseObjBytes(base64ToUint8Array(dataBase64), filename);
    cachePut(key, parsed);
    return parsed;
  }
  return null;
}

/** Returns true if the document has any active imported mesh feature (STL, OBJ, 3MF). */
export function hasImportedMeshBodies(doc: DocumentModel): boolean {
  const limit = doc.rollbackIndex ?? doc.features.length;
  for (let i = 0; i < limit && i < doc.features.length; i += 1) {
    const f = doc.features[i];
    if (!f || f.suppressed || f.type !== 'solid.import') continue;
    const filename = typeof f.params.filename === 'string' ? f.params.filename : '';
    if (isMeshImportFilename(filename)) return true;
  }
  return false;
}

/** Returns true if `bodyId` (or its `#N` base) originates from a mesh `solid.import` feature. */
export function isImportedMeshBodyId(doc: DocumentModel, bodyId: string): boolean {
  const baseId = bodyId.includes('#') ? bodyId.slice(0, bodyId.indexOf('#')) : bodyId;
  for (const f of doc.features) {
    if (!f || f.suppressed || f.type !== 'solid.import') continue;
    const filename = typeof f.params.filename === 'string' ? f.params.filename : '';
    if (!isMeshImportFilename(filename)) continue;
    const fBase = typeof f.params.body === 'string' ? f.params.body : `${f.id}_body`;
    if (fBase === baseId) return true;
  }
  return false;
}

function buildRigidMatrix(
  tx: number,
  ty: number,
  tz: number,
  rxDeg: number,
  ryDeg: number,
  rzDeg: number,
  pivot: [number, number, number],
): [number, number, number, number, number, number, number, number, number, number, number, number] {
  // Matches adapter.transformBody: Rx, then Ry, then Rz around pivot, then translate (tx, ty, tz)
  const rx = (rxDeg * Math.PI) / 180;
  const ry = (ryDeg * Math.PI) / 180;
  const rz = (rzDeg * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);

  // R = Rz * Ry * Rx
  const r00 = cz * cy;
  const r01 = cz * sy * sx - sz * cx;
  const r02 = cz * sy * cx + sz * sx;
  const r10 = sz * cy;
  const r11 = sz * sy * sx + cz * cx;
  const r12 = sz * sy * cx - cz * sx;
  const r20 = -sy;
  const r21 = cy * sx;
  const r22 = cy * cx;

  const [px, py, pz] = pivot;
  const o0 = px - (r00 * px + r01 * py + r02 * pz) + tx;
  const o1 = py - (r10 * px + r11 * py + r12 * pz) + ty;
  const o2 = pz - (r20 * px + r21 * py + r22 * pz) + tz;

  return [r00, r01, r02, r10, r11, r12, r20, r21, r22, o0, o1, o2];
}

function transformFaceInPlace(
  face: TessellatedFaceMesh,
  m: [number, number, number, number, number, number, number, number, number, number, number, number],
): void {
  const [r00, r01, r02, r10, r11, r12, r20, r21, r22, tx, ty, tz] = m;
  const pos = face.positions;
  const norm = face.normals;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    pos[i] = r00 * x + r01 * y + r02 * z + tx;
    pos[i + 1] = r10 * x + r11 * y + r12 * z + ty;
    pos[i + 2] = r20 * x + r21 * y + r22 * z + tz;
  }
  for (let i = 0; i + 2 < norm.length; i += 3) {
    const nx = norm[i], ny = norm[i + 1], nz = norm[i + 2];
    const rx = r00 * nx + r01 * ny + r02 * nz;
    const ry = r10 * nx + r11 * ny + r12 * nz;
    const rz = r20 * nx + r21 * ny + r22 * nz;
    const len = Math.hypot(rx, ry, rz) || 1;
    norm[i] = rx / len;
    norm[i + 1] = ry / len;
    norm[i + 2] = rz / len;
  }
}

function scaleFaceInPlace(
  face: TessellatedFaceMesh,
  sx: number,
  sy: number,
  sz: number,
  pivot: [number, number, number],
): void {
  const [px, py, pz] = pivot;
  const pos = face.positions;
  const norm = face.normals;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    pos[i] = (pos[i] - px) * sx + px;
    pos[i + 1] = (pos[i + 1] - py) * sy + py;
    pos[i + 2] = (pos[i + 2] - pz) * sz + pz;
  }
  const invX = Math.abs(sx) > 1e-8 ? 1 / sx : 1;
  const invY = Math.abs(sy) > 1e-8 ? 1 / sy : 1;
  const invZ = Math.abs(sz) > 1e-8 ? 1 / sz : 1;
  for (let i = 0; i + 2 < norm.length; i += 3) {
    const nx = norm[i] * invX;
    const ny = norm[i + 1] * invY;
    const nz = norm[i + 2] * invZ;
    const len = Math.hypot(nx, ny, nz) || 1;
    norm[i] = nx / len;
    norm[i + 1] = ny / len;
    norm[i + 2] = nz / len;
  }
}

function cloneSolid(solid: TessellatedSolid, newBodyId: string): TessellatedSolid {
  return {
    bodyId: newBodyId,
    faces: solid.faces.map((f, idx) => ({
      ...f,
      positions: new Float32Array(f.positions),
      normals: new Float32Array(f.normals),
      indices: new Uint32Array(f.indices),
      faceName: `mesh_${idx}`,
      pickToken: `${newBodyId}:mesh_${idx}`,
    })),
    edges: [],
    volume: solid.volume,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: createEmptyNameTable(),
  };
}

function targetBodyIdsOf(feature: FeatureNode): string[] {
  const rawBodies = Array.isArray(feature.params.bodies)
    ? feature.params.bodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
    : [];
  if (rawBodies.length > 0) return rawBodies;
  const primary = typeof feature.params.body === 'string' && feature.params.body ? feature.params.body : '';
  return primary ? [primary] : [];
}

function planeFrameVectors(
  plane: PlaneId,
  placement?: SketchPlacement,
  startOffset = 0,
): {
  origin: [number, number, number];
  uDir: [number, number, number];
  vDir: [number, number, number];
  normal: [number, number, number];
} {
  let origin: [number, number, number] = [0, 0, 0];
  let uDir: [number, number, number] = [1, 0, 0];
  let vDir: [number, number, number] = [0, 1, 0];
  let normal: [number, number, number] = [0, 0, 1];
  if (placement) {
    origin = [...placement.origin];
    uDir = [...placement.x];
    vDir = [...placement.y];
    normal = [...placement.normal];
  } else if (plane === 'xz') {
    uDir = [1, 0, 0];
    vDir = [0, 0, 1];
    normal = [0, -1, 0];
  } else if (plane === 'yz') {
    uDir = [0, 1, 0];
    vDir = [0, 0, 1];
    normal = [1, 0, 0];
  }
  if (Math.abs(startOffset) > 1e-9) {
    origin = [
      origin[0] + normal[0] * startOffset,
      origin[1] + normal[1] * startOffset,
      origin[2] + normal[2] * startOffset,
    ];
  }
  return { origin, uDir, vDir, normal };
}

function frameToMat4(
  origin: [number, number, number],
  u: [number, number, number],
  v: [number, number, number],
  n: [number, number, number],
): Mat4 {
  return [
    u[0], u[1], u[2], 0,
    v[0], v[1], v[2], 0,
    n[0], n[1], n[2], 0,
    origin[0], origin[1], origin[2], 1,
  ];
}

function solidToManifold(M: ManifoldToplevel, solid: TessellatedSolid): Manifold | null {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const f of solid.faces) {
    totalVerts += Math.floor(f.positions.length / 3);
    totalIdx += f.indices.length;
  }
  if (totalVerts < 3 || totalIdx < 3) return null;

  const vertProperties = new Float32Array(totalVerts * 3);
  const triVerts = new Uint32Array(totalIdx);
  let vOff = 0;
  let iOff = 0;
  for (const f of solid.faces) {
    const count = Math.floor(f.positions.length / 3);
    vertProperties.set(f.positions.subarray(0, count * 3), vOff * 3);
    for (let k = 0; k < f.indices.length; k += 1) {
      triVerts[iOff + k] = f.indices[k] + vOff;
    }
    vOff += count;
    iOff += f.indices.length;
  }

  const mesh = new M.Mesh({ numProp: 3, vertProperties, triVerts });
  mesh.merge();
  try {
    const man = new M.Manifold(mesh);
    if (man.status() !== 'NoError' || man.isEmpty()) {
      man.delete();
      return null;
    }
    return man;
  } catch {
    return null;
  }
}

function manifoldToFaceMesh(bodyId: string, manifold: Manifold): TessellatedFaceMesh[] {
  const m = manifold.getMesh();
  const triCount = Math.floor(m.triVerts.length / 3);
  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);
  const indices = new Uint32Array(triCount * 3);
  const vp = m.vertProperties;
  const stride = m.numProp;

  for (let i = 0; i < triCount; i += 1) {
    const a = m.triVerts[i * 3] * stride;
    const b = m.triVerts[i * 3 + 1] * stride;
    const c = m.triVerts[i * 3 + 2] * stride;
    const ax = vp[a], ay = vp[a + 1], az = vp[a + 2];
    const bx = vp[b], by = vp[b + 1], bz = vp[b + 2];
    const cx = vp[c], cy = vp[c + 1], cz = vp[c + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;

    const p = i * 9;
    positions[p] = ax; positions[p + 1] = ay; positions[p + 2] = az;
    positions[p + 3] = bx; positions[p + 4] = by; positions[p + 5] = bz;
    positions[p + 6] = cx; positions[p + 7] = cy; positions[p + 8] = cz;
    normals[p] = nx; normals[p + 1] = ny; normals[p + 2] = nz;
    normals[p + 3] = nx; normals[p + 4] = ny; normals[p + 5] = nz;
    normals[p + 6] = nx; normals[p + 7] = ny; normals[p + 8] = nz;
    const idx = i * 3;
    indices[idx] = idx;
    indices[idx + 1] = idx + 1;
    indices[idx + 2] = idx + 2;
  }

  return clusterMeshFaces(bodyId, positions, normals, indices);
}

const MAX_CLUSTER_TRIS = 80_000;
const MAX_PLANAR_FACES = 180;

/**
 * Fast O(N) coplanar flat-face clustering for imported meshes.
 * Groups coplanar connected triangles into selectable `geomType: 'plane'` faces
 * (enabling Sketch on Face, Align, Measure, and Face Extrude/Push-Pull) while
 * keeping curved/organic triangles in a single fast `'mesh'` face.
 */
export function clusterMeshFaces(
  bodyId: string,
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
): TessellatedFaceMesh[] {
  const triCount = Math.floor(indices.length / 3);
  if (triCount === 0) return [];

  // Massive organic sculpts skip clustering so load stays instant
  if (triCount > MAX_CLUSTER_TRIS) {
    return [
      {
        positions: new Float32Array(positions),
        normals: new Float32Array(normals),
        indices: new Uint32Array(indices),
        faceName: 'mesh_0',
        pickToken: `${bodyId}:mesh_0`,
        geomType: 'mesh',
      },
    ];
  }

  const triAreas = new Float32Array(triCount);
  const triNx = new Float32Array(triCount);
  const triNy = new Float32Array(triCount);
  const triNz = new Float32Array(triCount);
  let totalArea = 0;

  // Step 1: bucket triangles by quantized plane (normal + signed distance)
  const buckets = new Map<string, number[]>();
  for (let t = 0; t < triCount; t += 1) {
    const i0 = indices[t * 3] * 3;
    const i1 = indices[t * 3 + 1] * 3;
    const i2 = indices[t * 3 + 2] * 3;
    const ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
    const bx = positions[i1], by = positions[i1 + 1], bz = positions[i1 + 2];
    const cx = positions[i2], cy = positions[i2 + 1], cz = positions[i2 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const mag = Math.hypot(nx, ny, nz);
    if (mag < 1e-10) continue;
    const area = mag * 0.5;
    const inv = 1 / mag;
    const unx = nx * inv, uny = ny * inv, unz = nz * inv;
    triAreas[t] = area;
    triNx[t] = unx;
    triNy[t] = uny;
    triNz[t] = unz;
    totalArea += area;

    const d = unx * ax + uny * ay + unz * az;
    const key = `${Math.round(unx * 32)},${Math.round(uny * 32)},${Math.round(unz * 32)},${Math.round(d * 5)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(t);
  }

  const minPlaneArea = Math.max(0.5, totalArea * 0.0005);
  const islands: Array<{ tris: number[]; area: number; nx: number; ny: number; nz: number }> = [];

  // Step 2: split each candidate plane bucket into vertex-connected islands
  for (const list of buckets.values()) {
    let bucketArea = 0;
    for (const t of list) bucketArea += triAreas[t];
    if (bucketArea < minPlaneArea) continue;
    if (list.length === 1 && bucketArea < 2.0) continue;

    // Map quantized vertex -> local triangle indices in `list`
    const vertToLocal = new Map<string, number[]>();
    const localVertKeys: [string, string, string][] = new Array(list.length);
    for (let li = 0; li < list.length; li += 1) {
      const t = list[li];
      const ks: [string, string, string] = ['', '', ''];
      for (let k = 0; k < 3; k += 1) {
        const vi = indices[t * 3 + k] * 3;
        const vk = `${Math.round(positions[vi] * 50)},${Math.round(positions[vi + 1] * 50)},${Math.round(positions[vi + 2] * 50)}`;
        ks[k] = vk;
        let arr = vertToLocal.get(vk);
        if (!arr) {
          arr = [];
          vertToLocal.set(vk, arr);
        }
        arr.push(li);
      }
      localVertKeys[li] = ks;
    }

    const visited = new Uint8Array(list.length);
    const queue: number[] = [];
    for (let start = 0; start < list.length; start += 1) {
      if (visited[start]) continue;
      visited[start] = 1;
      queue.length = 0;
      queue.push(start);
      let head = 0;
      const comp: number[] = [];
      let compArea = 0;
      let sx = 0, sy = 0, sz = 0;
      while (head < queue.length) {
        const cur = queue[head++];
        const t = list[cur];
        const a = triAreas[t];
        comp.push(t);
        compArea += a;
        sx += triNx[t] * a;
        sy += triNy[t] * a;
        sz += triNz[t] * a;
        const ks = localVertKeys[cur];
        for (let k = 0; k < 3; k += 1) {
          const neighbors = vertToLocal.get(ks[k]);
          if (!neighbors) continue;
          for (const nb of neighbors) {
            if (!visited[nb]) {
              visited[nb] = 1;
              queue.push(nb);
            }
          }
        }
      }
      if (compArea >= minPlaneArea && (comp.length >= 2 || compArea >= 2.0)) {
        const nLen = Math.hypot(sx, sy, sz) || 1;
        islands.push({ tris: comp, area: compArea, nx: sx / nLen, ny: sy / nLen, nz: sz / nLen });
      }
    }
  }

  // Keep largest planar faces up to MAX_PLANAR_FACES
  islands.sort((a, b) => b.area - a.area);
  const keptIslands = islands.slice(0, MAX_PLANAR_FACES);
  const usedTri = new Uint8Array(triCount);

  const buildFaceFromTris = (
    tris: number[],
    faceName: string,
    geomType: 'plane' | 'mesh',
    flatNormal?: [number, number, number],
  ): TessellatedFaceMesh => {
    const outPos = new Float32Array(tris.length * 9);
    const outNorm = new Float32Array(tris.length * 9);
    const outIdx = new Uint32Array(tris.length * 3);
    for (let i = 0; i < tris.length; i += 1) {
      const t = tris[i];
      const i0 = indices[t * 3] * 3;
      const i1 = indices[t * 3 + 1] * 3;
      const i2 = indices[t * 3 + 2] * 3;
      const p = i * 9;
      outPos[p] = positions[i0]; outPos[p + 1] = positions[i0 + 1]; outPos[p + 2] = positions[i0 + 2];
      outPos[p + 3] = positions[i1]; outPos[p + 4] = positions[i1 + 1]; outPos[p + 5] = positions[i1 + 2];
      outPos[p + 6] = positions[i2]; outPos[p + 7] = positions[i2 + 1]; outPos[p + 8] = positions[i2 + 2];
      if (flatNormal) {
        outNorm[p] = flatNormal[0]; outNorm[p + 1] = flatNormal[1]; outNorm[p + 2] = flatNormal[2];
        outNorm[p + 3] = flatNormal[0]; outNorm[p + 4] = flatNormal[1]; outNorm[p + 5] = flatNormal[2];
        outNorm[p + 6] = flatNormal[0]; outNorm[p + 7] = flatNormal[1]; outNorm[p + 8] = flatNormal[2];
      } else {
        outNorm[p] = normals[i0]; outNorm[p + 1] = normals[i0 + 1]; outNorm[p + 2] = normals[i0 + 2];
        outNorm[p + 3] = normals[i1]; outNorm[p + 4] = normals[i1 + 1]; outNorm[p + 5] = normals[i1 + 2];
        outNorm[p + 6] = normals[i2]; outNorm[p + 7] = normals[i2 + 1]; outNorm[p + 8] = normals[i2 + 2];
      }
      const idx = i * 3;
      outIdx[idx] = idx;
      outIdx[idx + 1] = idx + 1;
      outIdx[idx + 2] = idx + 2;
    }
    return {
      positions: outPos,
      normals: outNorm,
      indices: outIdx,
      faceName,
      pickToken: `${bodyId}:${faceName}`,
      geomType,
    };
  };

  const outFaces: TessellatedFaceMesh[] = [];
  keptIslands.forEach((isl, idx) => {
    for (const t of isl.tris) usedTri[t] = 1;
    outFaces.push(buildFaceFromTris(isl.tris, `mesh_plane_${idx}`, 'plane', [isl.nx, isl.ny, isl.nz]));
  });

  const remainder: number[] = [];
  for (let t = 0; t < triCount; t += 1) {
    if (!usedTri[t]) remainder.push(t);
  }
  if (remainder.length > 0) {
    outFaces.push(buildFaceFromTris(remainder, 'mesh_curved', 'mesh'));
  }
  return outFaces;
}

function buildPlanarFaceExtrudeManifold(
  M: ManifoldToplevel,
  face: TessellatedFaceMesh,
  distance: number,
): Manifold | null {
  if (Math.abs(distance) < 1e-5 || face.indices.length < 3) return null;
  // Average normal and centroid of the planar face
  let nx = 0, ny = 0, nz = 0;
  let cx = 0, cy = 0, cz = 0;
  const vCount = Math.floor(face.positions.length / 3);
  for (let i = 0; i < vCount; i += 1) {
    cx += face.positions[i * 3];
    cy += face.positions[i * 3 + 1];
    cz += face.positions[i * 3 + 2];
    nx += face.normals[i * 3];
    ny += face.normals[i * 3 + 1];
    nz += face.normals[i * 3 + 2];
  }
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-6) return null;
  const normal: [number, number, number] = [nx / nLen, ny / nLen, nz / nLen];
  const origin: [number, number, number] = [cx / vCount, cy / vCount, cz / vCount];

  // Build orthonormal tangent basis (u, v) on the face plane
  const up: [number, number, number] = Math.abs(normal[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const ux0 = up[1] * normal[2] - up[2] * normal[1];
  const uy0 = up[2] * normal[0] - up[0] * normal[2];
  const uz0 = up[0] * normal[1] - up[1] * normal[0];
  const uLen = Math.hypot(ux0, uy0, uz0) || 1;
  const uDir: [number, number, number] = [ux0 / uLen, uy0 / uLen, uz0 / uLen];
  const vDir: [number, number, number] = [
    normal[1] * uDir[2] - normal[2] * uDir[1],
    normal[2] * uDir[0] - normal[0] * uDir[2],
    normal[0] * uDir[1] - normal[1] * uDir[0],
  ];

  // Project each triangle of the planar face into 2D and union into a CrossSection
  const triCount = Math.floor(face.indices.length / 3);
  const sections: ReturnType<typeof M.CrossSection.union>[] = [];
  for (let t = 0; t < triCount; t += 1) {
    const pts: [number, number][] = [];
    for (let k = 0; k < 3; k += 1) {
      const vi = face.indices[t * 3 + k] * 3;
      const dx = face.positions[vi] - origin[0];
      const dy = face.positions[vi + 1] - origin[1];
      const dz = face.positions[vi + 2] - origin[2];
      pts.push([
        dx * uDir[0] + dy * uDir[1] + dz * uDir[2],
        dx * vDir[0] + dy * vDir[1] + dz * vDir[2],
      ]);
    }
    const area2 =
      (pts[1][0] - pts[0][0]) * (pts[2][1] - pts[0][1]) -
      (pts[1][1] - pts[0][1]) * (pts[2][0] - pts[0][0]);
    if (Math.abs(area2) < 1e-8) continue;
    if (area2 < 0) {
      const tmp = pts[1];
      pts[1] = pts[2];
      pts[2] = tmp;
    }
    try {
      const cs = new M.CrossSection([pts], 'NonZero');
      if (!cs.isEmpty()) sections.push(cs);
      else cs.delete();
    } catch {
      // Skip degenerate triangle
    }
  }
  if (sections.length === 0) return null;
  const combined = sections.length === 1 ? sections[0]! : M.CrossSection.union(sections);
  if (sections.length > 1) {
    for (const s of sections) s.delete();
  }
  try {
    if (combined.isEmpty()) return null;
    const pad = Math.max(0.02, Math.min(0.1, Math.abs(distance) * 0.25));
    const zStart = distance > 0 ? -pad : distance;
    const height = Math.abs(distance) + pad;
    const ext = combined.extrude(height);
    try {
      const shiftedOrigin: [number, number, number] = [
        origin[0] + normal[0] * zStart,
        origin[1] + normal[1] * zStart,
        origin[2] + normal[2] * zStart,
      ];
      const placed = ext.transform(frameToMat4(shiftedOrigin, uDir, vDir, normal));
      if (placed.status() === 'NoError' && !placed.isEmpty()) return placed;
      placed.delete();
      return null;
    } finally {
      ext.delete();
    }
  } finally {
    combined.delete();
  }
}

function buildExtrudeToolManifold(
  M: ManifoldToplevel,
  doc: DocumentModel,
  feature: FeatureNode,
  ctx: EvalContext,
): Manifold | null {
  const rawProfiles = feature.params.profiles;
  if (!Array.isArray(rawProfiles) || rawProfiles.length === 0) return null;
  let loops;
  try {
    loops = loopsForProfiles(doc, rawProfiles as ExtrudeProfile[]);
  } catch {
    return null;
  }
  if (loops.length === 0) return null;

  const distance = lengthMm((feature.params.distance as ExpressionInput | undefined) ?? '0', ctx);
  const distance2 = lengthMm((feature.params.distance2 as ExpressionInput | undefined) ?? '0', ctx);
  const span = (feature.params.span as ExtrudeSpan) || 'one';
  const operation = (feature.params.operation as ExtrudeOperation) || 'new';
  const { start: rawStart, end: rawEnd } = extrudeSpanRange(span, distance, distance2);
  if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || Math.abs(rawEnd - rawStart) < 1e-6) {
    return null;
  }
  const startOffset =
    typeof feature.params.startOffset === 'number' && Number.isFinite(feature.params.startOffset)
      ? feature.params.startOffset
      : 0;
  let zStart = Math.min(rawStart, rawEnd);
  let zEnd = Math.max(rawStart, rawEnd);
  const rawSpan = zEnd - zStart;
  if (operation === 'cut' || operation === 'join') {
    const pad = Math.max(0.01, Math.min(0.05, rawSpan * 0.5));
    if (Math.abs(zStart) < 1e-4 && zEnd > 0) zStart = -pad;
    else if (Math.abs(zEnd) < 1e-4 && zStart < 0) zEnd = pad;
  }
  const height = zEnd - zStart;
  if (!(height > 1e-6)) return null;

  const parts: Manifold[] = [];
  for (const loop of loops) {
    const fr = planeFrameVectors(loop.plane, loop.placement ?? undefined, startOffset);
    const polys: [number, number][][] = [
      loop.uv.map((pt) => [pt[0], pt[1]]),
      ...loop.holes.map((h) => h.map((pt): [number, number] => [pt[0], pt[1]])),
    ];
    let cs: ReturnType<typeof M.CrossSection.union> | null = null;
    try {
      cs = new M.CrossSection(polys, 'EvenOdd');
      if (cs.isEmpty()) continue;
      const ext = cs.extrude(height);
      try {
        const shiftedOrigin: [number, number, number] = [
          fr.origin[0] + fr.normal[0] * zStart,
          fr.origin[1] + fr.normal[1] * zStart,
          fr.origin[2] + fr.normal[2] * zStart,
        ];
        const placed = ext.transform(frameToMat4(shiftedOrigin, fr.uDir, fr.vDir, fr.normal));
        if (placed.status() === 'NoError' && !placed.isEmpty()) {
          parts.push(placed);
        } else {
          placed.delete();
        }
      } finally {
        ext.delete();
      }
    } catch {
      // Skip degenerate loop
    } finally {
      cs?.delete();
    }
  }
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  const combined = M.Manifold.union(parts);
  for (const p of parts) p.delete();
  return combined;
}

/**
 * Replays mesh-based `solid.import` features (STL, OBJ, 3MF) and any downstream
 * Move / Align / Scale / RemoveBody / Extrude (Cut / Join / Intersect) features
 * that target those mesh bodies, appending the resulting `TessellatedSolid`s into `solids`.
 */
export function applyImportedMeshBodiesToSolids(
  doc: DocumentModel,
  limit: number,
  ctx: EvalContext,
  solids: TessellatedSolid[],
  reports: FeatureReport[],
  M: ManifoldToplevel | null = null,
): void {
  const meshSolids = new Map<string, TessellatedSolid>();
  const reportById = new Map(reports.map((r) => [r.id, r]));

  for (let i = 0; i < limit && i < doc.features.length; i += 1) {
    const feature = doc.features[i];
    if (!feature || feature.suppressed) continue;

    if (feature.type === 'solid.import') {
      const filename = typeof feature.params.filename === 'string' ? feature.params.filename : '';
      const dataBase64 = typeof feature.params.dataBase64 === 'string' ? feature.params.dataBase64 : '';
      if (!filename || !dataBase64 || !isMeshImportFilename(filename)) continue;

      const baseBodyId = typeof feature.params.body === 'string' ? feature.params.body : `${feature.id}_body`;
      try {
        const parsed = getCachedOrSyncParsedMesh(filename, dataBase64);
        if (!parsed || parsed.length === 0) {
          throw new Error(`Mesh file '${filename}' could not be parsed (not preloaded).`);
        }
        const createdIds: string[] = [];
        parsed.forEach((body, idx) => {
          const bodyId = idx === 0 ? baseBodyId : `${baseBodyId}#${idx + 1}`;
          const faces = clusterMeshFaces(bodyId, body.positions, body.normals, body.indices);
          meshSolids.set(bodyId, {
            bodyId,
            faces,
            edges: [],
            volume: 0,
            memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
            nameTable: createEmptyNameTable(),
          });
          createdIds.push(bodyId);
        });
        const rep = reportById.get(feature.id);
        if (rep) {
          rep.status = 'ok';
          rep.bodyIds = createdIds;
        }
      } catch (err) {
        const rep = reportById.get(feature.id);
        if (rep) {
          rep.status = 'error';
          rep.statusMessage = err instanceof Error ? err.message : String(err);
        }
      }
      continue;
    }

    if (meshSolids.size === 0) continue;

    if (feature.type === 'solid.move' || feature.type === 'solid.align') {
      if (feature.type === 'solid.move' && feature.params.target === 'faces') continue;
      const targets = targetBodyIdsOf(feature).filter((id) => meshSolids.has(id));
      if (targets.length === 0) continue;

      const tx = lengthMm((feature.params.tx as ExpressionInput | undefined) ?? '0 mm', ctx);
      const ty = lengthMm((feature.params.ty as ExpressionInput | undefined) ?? '0 mm', ctx);
      const tz = lengthMm((feature.params.tz as ExpressionInput | undefined) ?? '0 mm', ctx);
      const rxDeg = angleDeg((feature.params.rx as ExpressionInput | undefined) ?? '0 deg', ctx);
      const ryDeg = angleDeg((feature.params.ry as ExpressionInput | undefined) ?? '0 deg', ctx);
      const rzDeg = angleDeg((feature.params.rz as ExpressionInput | undefined) ?? '0 deg', ctx);
      const rawPivot = feature.params.pivot;
      const pivot: [number, number, number] =
        Array.isArray(rawPivot) && rawPivot.length === 3 && rawPivot.every((v) => typeof v === 'number' && Number.isFinite(v))
          ? [rawPivot[0], rawPivot[1], rawPivot[2]]
          : [0, 0, 0];
      const m = buildRigidMatrix(tx, ty, tz, rxDeg, ryDeg, rzDeg, pivot);
      const copy = feature.type === 'solid.move' && Boolean(feature.params.copy);

      targets.forEach((id, idx) => {
        const host = meshSolids.get(id);
        if (!host) return;
        if (copy) {
          const copyId = `${feature.id}_copy${idx > 0 ? `_${idx + 1}` : ''}`;
          const cloned = cloneSolid(host, copyId);
          for (const f of cloned.faces) transformFaceInPlace(f, m);
          meshSolids.set(copyId, cloned);
        } else {
          for (const f of host.faces) transformFaceInPlace(f, m);
        }
      });
      continue;
    }

    if (feature.type === 'solid.scale') {
      const targets = targetBodyIdsOf(feature).filter((id) => meshSolids.has(id));
      if (targets.length === 0) continue;
      const uniform = feature.params.uniform !== false;
      const factor = Number(feature.params.factor ?? 1) || 1;
      const sx = uniform ? factor : Number(feature.params.sx ?? 1) || 1;
      const sy = uniform ? factor : Number(feature.params.sy ?? 1) || 1;
      const sz = uniform ? factor : Number(feature.params.sz ?? 1) || 1;
      const rawPivot = feature.params.pivot;
      const pivot: [number, number, number] =
        Array.isArray(rawPivot) && rawPivot.length === 3 && rawPivot.every((v) => typeof v === 'number' && Number.isFinite(v))
          ? [rawPivot[0], rawPivot[1], rawPivot[2]]
          : [0, 0, 0];
      for (const id of targets) {
        const host = meshSolids.get(id);
        if (!host) continue;
        for (const f of host.faces) scaleFaceInPlace(f, sx, sy, sz, pivot);
      }
      continue;
    }

    if (feature.type === 'solid.removeBody') {
      const targets = targetBodyIdsOf(feature);
      for (const id of targets) {
        meshSolids.delete(id);
      }
      continue;
    }

    if (feature.type === 'solid.extrude' && M && meshSolids.size > 0) {
      const op = String(feature.params.operation ?? 'new');

      // Path A: Face-pull / Extrude directly on a flat face of an imported mesh
      const rawFaces = Array.isArray(feature.params.faces)
        ? (feature.params.faces as Array<{ body?: string; face?: string; name?: string; faceName?: string; at?: [number, number, number] }>)
        : feature.params.face && typeof feature.params.face === 'object'
          ? [feature.params.face as { body?: string; face?: string; name?: string; faceName?: string; at?: [number, number, number] }]
          : [];
      const meshFacePulls = rawFaces.filter((rf) => typeof rf.body === 'string' && meshSolids.has(rf.body));
      if (meshFacePulls.length > 0) {
        const distance = lengthMm((feature.params.distance as ExpressionInput | undefined) ?? '0', ctx);
        if (Math.abs(distance) > 1e-5) {
          const modifiedIds: string[] = [];
          for (const rf of meshFacePulls) {
            const bId = rf.body!;
            const host = meshSolids.get(bId);
            if (!host) continue;
            const targetName = rf.face || rf.name || rf.faceName || '';
            const faceObj = host.faces.find((f) => f.faceName === targetName) ?? host.faces[0];
            if (!faceObj) continue;
            const prism = buildPlanarFaceExtrudeManifold(M, faceObj, distance);
            if (!prism) continue;
            const hostMan = solidToManifold(M, host);
            if (!hostMan) {
              prism.delete();
              continue;
            }
            let resultMan: Manifold | null = null;
            try {
              const isCut = op === 'cut' || distance < 0;
              resultMan = isCut ? hostMan.subtract(prism) : hostMan.add(prism);
              if (resultMan && resultMan.status() === 'NoError' && !resultMan.isEmpty()) {
                host.faces = manifoldToFaceMesh(bId, resultMan);
                modifiedIds.push(bId);
              }
            } finally {
              hostMan.delete();
              prism.delete();
              resultMan?.delete();
            }
          }
          if (modifiedIds.length > 0) {
            const rep = reportById.get(feature.id);
            if (rep) {
              rep.status = 'ok';
              rep.statusMessage = undefined;
              rep.bodyIds = [...(rep.bodyIds ?? []), ...modifiedIds];
            }
          }
        }
        continue;
      }

      // Path B: Sketch-profile Extrude Cut / Join / Intersect against imported meshes
      if (op !== 'cut' && op !== 'join' && op !== 'intersect') continue;
      const tool = buildExtrudeToolManifold(M, doc, feature, ctx);
      if (!tool) continue;
      try {
        const explicitTargets = targetBodyIdsOf(feature).filter((id) => meshSolids.has(id));
        const candidateIds = explicitTargets.length > 0 ? explicitTargets : [...meshSolids.keys()];
        const modifiedIds: string[] = [];
        for (const id of candidateIds) {
          const host = meshSolids.get(id);
          if (!host) continue;
          const hostMan = solidToManifold(M, host);
          if (!hostMan) continue;
          let resultMan: Manifold | null = null;
          try {
            if (op === 'cut') resultMan = hostMan.subtract(tool);
            else if (op === 'join') resultMan = hostMan.add(tool);
            else resultMan = hostMan.intersect(tool);

            if (resultMan && resultMan.status() === 'NoError' && !resultMan.isEmpty()) {
              host.faces = manifoldToFaceMesh(id, resultMan);
              modifiedIds.push(id);
            }
          } finally {
            hostMan.delete();
            resultMan?.delete();
          }
        }
        if (modifiedIds.length > 0) {
          const rep = reportById.get(feature.id);
          if (rep) {
            rep.status = 'ok';
            rep.statusMessage = undefined;
            rep.bodyIds = [...(rep.bodyIds ?? []), ...modifiedIds];
          }
        }
      } finally {
        tool.delete();
      }
    }
  }

  for (const solid of meshSolids.values()) {
    solids.push(solid);
  }
}
