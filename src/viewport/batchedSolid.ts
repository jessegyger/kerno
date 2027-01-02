/**
 * Batched geometry builders for 3D solids and edges.
 *
 * - Normal solids (<= BATCHED_SOLID_FACE_THRESHOLD faces) keep per-face meshes for
 *   full per-face shader/appearance flexibility.
 * - Large solids (e.g. imported STEP assemblies with hundreds or thousands of faces)
 *   are merged into ONE BufferGeometry + ONE MeshStandardMaterial per solid with an
 *   O(1) `triToFace` lookup table so face picking, right-click, sketch-on-face, and
 *   hover/selection overlays all work smoothly at 60 FPS without WebGL draw-call crashes.
 * - Non-hot solid edges for ALL solids are batched into ONE draw call per solid:
 *   `LineSegments2` (exact 2.25px fat-line look) up to `BATCHED_EDGE_LINE2_MAX_SEGMENTS`,
 *   and ultra-lightweight `THREE.LineSegments` above that.
 */
import * as THREE from 'three';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';
import type { GeomSignature } from '../core/document/types';
import type { TessellatedFaceMesh } from '../kernel/adapter';
import { ensureBoxProjectedUvs } from './appearanceTextures';

export const BATCHED_SOLID_FACE_THRESHOLD = 250;
export const COPLANAR_GROUP_MAX_FACES = 250;
export const COLLINEAR_GROUP_MAX_EDGES = 400;
export const BATCHED_EDGE_LINE2_MAX_SEGMENTS = 4000;
/** Switch the entire scene to Assembly Mega-Batching (1–2 solid draw calls + 1 edge draw call + BVH). */
export const MEGA_ASSEMBLY_BODY_THRESHOLD = 32;
export const MEGA_ASSEMBLY_TOTAL_FACE_THRESHOLD = 1200;

export function isMegaAssemblyScene(visibleBodies: number, totalFaces: number): boolean {
  return (
    visibleBodies >= MEGA_ASSEMBLY_BODY_THRESHOLD ||
    (visibleBodies >= 8 && totalFaces > MEGA_ASSEMBLY_TOTAL_FACE_THRESHOLD)
  );
}

/** Attach three-mesh-bvh accelerated raycast to a mesh whose geometry has a `boundsTree`. */
export function attachBvhRaycast(mesh: THREE.Mesh): void {
  mesh.raycast = acceleratedRaycast;
}

function attachBoundsTree(geometry: THREE.BufferGeometry, triCount: number): void {
  if (triCount < 120) return;
  try {
    // CRITICAL: `indirect: true` keeps `geometry.index` in its original triangle order
    // so `triToFace[hit.faceIndex]` stays 1:1 synchronized with every B-Rep face!
    (geometry as THREE.BufferGeometry & { boundsTree?: MeshBVH }).boundsTree = new MeshBVH(geometry, {
      indirect: true,
    });
  } catch {
    // Fallback to standard Three.js raycast on degenerate geometry
  }
}

export interface BatchedFaceMeta {
  faceName: string;
  pickToken?: string;
  signature?: GeomSignature;
  geomType?: string;
  bodyId: string;
  faceIndex: number;
  filletRadius?: number;
}

export interface BatchedSolidUserData {
  batchedSolid: true;
  bodyId: string;
  triToFace: Int32Array;
  batchedFaces: BatchedFaceMeta[];
  origOpacity: number;
  origTransparent: boolean;
}

export interface BatchedSolidBuildResult {
  geometry: THREE.BufferGeometry;
  triToFace: Int32Array;
  batchedFaces: BatchedFaceMeta[];
}

export interface FaceMeshBufferSource {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array | Uint16Array;
}

function hasValidNormals(normals: Float32Array, posLen: number): boolean {
  if (normals.length !== posLen || posLen < 3) return false;
  for (let i = 0; i + 2 < normals.length; i += 3) {
    const nx = normals[i];
    const ny = normals[i + 1];
    const nz = normals[i + 2];
    if (nx * nx + ny * ny + nz * nz > 1e-6) return true;
  }
  return false;
}

function computeAccumulatedVertexNormals(
  positions: Float32Array,
  indices: Uint32Array | Uint16Array,
): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] * 3;
    const b = indices[i + 1] * 3;
    const c = indices[i + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const abx = positions[b] - ax, aby = positions[b + 1] - ay, abz = positions[b + 2] - az;
    const acx = positions[c] - ax, acy = positions[c + 1] - ay, acz = positions[c + 2] - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    out[a] += nx; out[a + 1] += ny; out[a + 2] += nz;
    out[b] += nx; out[b + 1] += ny; out[b + 2] += nz;
    out[c] += nx; out[c + 1] += ny; out[c + 2] += nz;
  }
  for (let i = 0; i + 2 < out.length; i += 3) {
    const len = Math.hypot(out[i], out[i + 1], out[i + 2]);
    if (len > 1e-12) {
      out[i] /= len;
      out[i + 1] /= len;
      out[i + 2] /= len;
    } else {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 1;
    }
  }
  return out;
}

export function buildBatchedSolidGeometry(
  bodyId: string,
  faces: readonly TessellatedFaceMesh[],
  getBuffers: (face: TessellatedFaceMesh) => FaceMeshBufferSource,
): BatchedSolidBuildResult {
  let totalVerts = 0;
  let totalIndices = 0;
  const resolved: FaceMeshBufferSource[] = new Array(faces.length);

  for (let i = 0; i < faces.length; i += 1) {
    const buf = getBuffers(faces[i]);
    resolved[i] = buf;
    totalVerts += Math.floor(buf.positions.length / 3);
    totalIndices += Math.floor(buf.indices.length / 3) * 3;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);
  const triToFace = new Int32Array(Math.floor(totalIndices / 3));
  const batchedFaces: BatchedFaceMeta[] = new Array(faces.length);

  let vertOffset = 0;
  let idxOffset = 0;
  let triOffset = 0;

  for (let fIdx = 0; fIdx < faces.length; fIdx += 1) {
    const face = faces[fIdx];
    const buf = resolved[fIdx];
    const vCount = Math.floor(buf.positions.length / 3);
    const triCount = Math.floor(buf.indices.length / 3);
    const iCount = triCount * 3;

    positions.set(buf.positions.subarray(0, vCount * 3), vertOffset * 3);
    const normSrc = hasValidNormals(buf.normals, buf.positions.length)
      ? buf.normals
      : computeAccumulatedVertexNormals(buf.positions, buf.indices);
    normals.set(normSrc.subarray(0, vCount * 3), vertOffset * 3);

    for (let k = 0; k < iCount; k += 1) {
      indices[idxOffset + k] = buf.indices[k] + vertOffset;
    }
    triToFace.fill(fIdx, triOffset, triOffset + triCount);

    batchedFaces[fIdx] = {
      faceName: face.faceName,
      ...(face.pickToken ? { pickToken: face.pickToken } : {}),
      ...(face.signature ? { signature: face.signature } : {}),
      ...(face.geomType ? { geomType: face.geomType } : {}),
      bodyId,
      faceIndex: fIdx,
      ...(face.filletRadius != null ? { filletRadius: face.filletRadius } : {}),
    };

    vertOffset += vCount;
    idxOffset += iCount;
    triOffset += triCount;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  ensureBoxProjectedUvs(geometry);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  attachBoundsTree(geometry, Math.floor(totalIndices / 3));

  return { geometry, triToFace, batchedFaces };
}

export interface MegaAssemblySolidInput {
  bodyId: string;
  faces: readonly TessellatedFaceMesh[];
  colorHex: string;
  getBuffers: (face: TessellatedFaceMesh) => FaceMeshBufferSource;
}

export interface MegaBatchedAssemblyBuildResult extends BatchedSolidBuildResult {
  bodyIds: Set<string>;
}

/**
 * Merges an entire multi-body CAD assembly (e.g., 400–2,500+ STEP bodies) into ONE single
 * `BufferGeometry` with per-vertex linear RGB colors, an O(1) `triToFace` table carrying
 * exact per-face `bodyId`/`faceName`/`pickToken`/`signature`, and a `MeshBVH` acceleration
 * tree so orbiting, panning, and face picking all run at 60+ FPS in 1 WebGL draw call.
 */
export function buildMegaBatchedAssemblyGeometry(
  entries: readonly MegaAssemblySolidInput[],
): MegaBatchedAssemblyBuildResult {
  let totalVerts = 0;
  let totalIndices = 0;
  let totalFaces = 0;

  const resolvedByEntry: FaceMeshBufferSource[][] = new Array(entries.length);
  for (let eIdx = 0; eIdx < entries.length; eIdx += 1) {
    const entry = entries[eIdx]!;
    const faces = entry.faces;
    const resolved: FaceMeshBufferSource[] = new Array(faces.length);
    for (let fIdx = 0; fIdx < faces.length; fIdx += 1) {
      const buf = entry.getBuffers(faces[fIdx]!);
      resolved[fIdx] = buf;
      totalVerts += Math.floor(buf.positions.length / 3);
      totalIndices += Math.floor(buf.indices.length / 3) * 3;
    }
    resolvedByEntry[eIdx] = resolved;
    totalFaces += faces.length;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);
  const triToFace = new Int32Array(Math.floor(totalIndices / 3));
  const batchedFaces: BatchedFaceMeta[] = new Array(totalFaces);
  const bodyIds = new Set<string>();
  const tmpColor = new THREE.Color();

  let vertOffset = 0;
  let idxOffset = 0;
  let triOffset = 0;
  let globalFaceIdx = 0;

  for (let eIdx = 0; eIdx < entries.length; eIdx += 1) {
    const entry = entries[eIdx]!;
    bodyIds.add(entry.bodyId);
    tmpColor.set(entry.colorHex);
    const cr = tmpColor.r;
    const cg = tmpColor.g;
    const cb = tmpColor.b;
    const faces = entry.faces;
    const resolved = resolvedByEntry[eIdx]!;

    for (let fIdx = 0; fIdx < faces.length; fIdx += 1) {
      const face = faces[fIdx]!;
      const buf = resolved[fIdx]!;
      const vCount = Math.floor(buf.positions.length / 3);
      const triCount = Math.floor(buf.indices.length / 3);
      const iCount = triCount * 3;

      const posStart = vertOffset * 3;
      positions.set(buf.positions.subarray(0, vCount * 3), posStart);
      const normSrc = hasValidNormals(buf.normals, buf.positions.length)
        ? buf.normals
        : computeAccumulatedVertexNormals(buf.positions, buf.indices);
      normals.set(normSrc.subarray(0, vCount * 3), posStart);

      for (let v = 0; v < vCount; v += 1) {
        const cAt = posStart + v * 3;
        colors[cAt] = cr;
        colors[cAt + 1] = cg;
        colors[cAt + 2] = cb;
      }

      for (let k = 0; k < iCount; k += 1) {
        indices[idxOffset + k] = buf.indices[k]! + vertOffset;
      }
      triToFace.fill(globalFaceIdx, triOffset, triOffset + triCount);

      batchedFaces[globalFaceIdx] = {
        faceName: face.faceName,
        ...(face.pickToken ? { pickToken: face.pickToken } : {}),
        ...(face.signature ? { signature: face.signature } : {}),
        ...(face.geomType ? { geomType: face.geomType } : {}),
        bodyId: entry.bodyId,
        faceIndex: fIdx,
        ...(face.filletRadius != null ? { filletRadius: face.filletRadius } : {}),
      };

      vertOffset += vCount;
      idxOffset += iCount;
      triOffset += triCount;
      globalFaceIdx += 1;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  attachBoundsTree(geometry, Math.floor(totalIndices / 3));

  return { geometry, triToFace, batchedFaces, bodyIds };
}

export function buildFaceOverlayGeometry(buf: FaceMeshBufferSource): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(buf.positions, 3));
  const normSrc = hasValidNormals(buf.normals, buf.positions.length)
    ? buf.normals
    : computeAccumulatedVertexNormals(buf.positions, buf.indices);
  geom.setAttribute('normal', new THREE.BufferAttribute(normSrc, 3));
  geom.setIndex(new THREE.BufferAttribute(buf.indices, 1));
  return geom;
}

/**
 * Packs a list of polylines (`[x0,y0,z0, x1,y1,z1, ...]`) into a flat `Float32Array`
 * of line-segment pairs (`[ax,ay,az, bx,by,bz, ...]`) suitable for `THREE.LineSegments`
 * or `LineSegmentsGeometry.setPositions(...)`.
 */
export function packEdgePolylinesToSegments(
  polylines: readonly (Float32Array | readonly number[])[],
): { segments: Float32Array; segmentCount: number } {
  let segmentCount = 0;
  for (let i = 0; i < polylines.length; i += 1) {
    const pts = polylines[i];
    const verts = Math.floor(pts.length / 3);
    if (verts >= 2) segmentCount += verts - 1;
  }
  const segments = new Float32Array(segmentCount * 6);
  let out = 0;
  for (let i = 0; i < polylines.length; i += 1) {
    const pts = polylines[i];
    const verts = Math.floor(pts.length / 3);
    for (let v = 0; v < verts - 1; v += 1) {
      const a = v * 3;
      const b = a + 3;
      segments[out++] = pts[a];
      segments[out++] = pts[a + 1];
      segments[out++] = pts[a + 2];
      segments[out++] = pts[b];
      segments[out++] = pts[b + 1];
      segments[out++] = pts[b + 2];
    }
  }
  return { segments, segmentCount };
}
