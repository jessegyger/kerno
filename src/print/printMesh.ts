/**
 * Meshes for the 3D print tool.
 *
 * The kernel rebuilds the design and tessellates the chosen bodies at the print
 * quality. The dialog transforms these copies and the exporters write them, so
 * preparing a plate never changes the document.
 */
import type { TessellatedSolid } from '../kernel/adapter';
import { buildFaceKeyMap } from '../core/appearance/faceSelect';

export interface PrintFaceRange {
  faceName: string;
  triStart: number;
  triCount: number;
}

export interface PrintMesh {
  bodyId: string;
  positions: Float32Array;
  indices: Uint32Array;
  /** Optional triangle ranges per CAD face, used to inherit face appearances into 3D Print paint slots. */
  faceRanges?: PrintFaceRange[];
}

/** A mirror plane in model space: n · p = d. */
export type MirrorPlane = [number, number, number, number];

/** Bounding-box centre of a mesh, the point axis mirrors pass through. */
export function meshCentre(mesh: PrintMesh): [number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const x = mesh.positions[i];
    const y = mesh.positions[i + 1];
    const z = mesh.positions[i + 2];
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
}

/**
 * Reflect a mesh across one or more planes, reversing each triangle's winding
 * so the outward normal stays outward. Mirrors are kept as planes and replayed
 * on the base mesh, so they survive a quality change and can be undone.
 */
export function mirrorMesh(mesh: PrintMesh, planes: MirrorPlane[]): PrintMesh {
  if (planes.length === 0) return mesh;
  const positions = Float32Array.from(mesh.positions);
  const indices = Uint32Array.from(mesh.indices);
  for (const [nx, ny, nz, d] of planes) {
    for (let i = 0; i < positions.length; i += 3) {
      const px = positions[i];
      const py = positions[i + 1];
      const pz = positions[i + 2];
      const dot = px * nx + py * ny + pz * nz - d;
      positions[i] = px - 2 * dot * nx;
      positions[i + 1] = py - 2 * dot * ny;
      positions[i + 2] = pz - 2 * dot * nz;
    }
    for (let i = 0; i < indices.length; i += 3) {
      const swap = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = swap;
    }
  }
  return { bodyId: mesh.bodyId, positions, indices, ...(mesh.faceRanges ? { faceRanges: mesh.faceRanges } : {}) };
}

/**
 * The standard print mesh is the display tessellation: the regen already
 * tessellated every body at the same angle and tolerance the print path would
 * ask for. Merging those face buffers is instant, so opening the dialog at
 * Standard does not rebuild the document in the worker.
 */
export function printMeshesFromSolids(
  solids: TessellatedSolid[],
  bodyIds: string[],
): PrintMesh[] | null {
  const wanted = new Set(bodyIds);
  const meshes: PrintMesh[] = [];
  for (const solid of solids) {
    if (!wanted.has(solid.bodyId) || !Array.isArray(solid.faces) || solid.faces.length === 0) {
      continue;
    }
    let vertexCount = 0;
    let indexCount = 0;
    for (const face of solid.faces) {
      vertexCount += Math.floor(face.positions.length / 3);
      indexCount += face.indices.length;
    }
    const positions = new Float32Array(vertexCount * 3);
    const indices = new Uint32Array(indexCount);
    const faceRanges: PrintFaceRange[] = [];
    let vertexAt = 0;
    let indexAt = 0;
    let baseVertex = 0;
    const faceKeys = buildFaceKeyMap(solid);
    for (let fi = 0; fi < solid.faces.length; fi += 1) {
      const face = solid.faces[fi];
      const triStart = Math.floor(indexAt / 3);
      const triCount = Math.floor(face.indices.length / 3);
      const faceKey = faceKeys[fi];
      if (faceKey && triCount > 0) {
        faceRanges.push({ faceName: faceKey, triStart, triCount });
      }
      positions.set(face.positions, vertexAt);
      for (let i = 0; i < face.indices.length; i += 1) {
        indices[indexAt + i] = face.indices[i] + baseVertex;
      }
      vertexAt += face.positions.length;
      indexAt += face.indices.length;
      baseVertex += Math.floor(face.positions.length / 3);
    }
    meshes.push({ bodyId: solid.bodyId, positions, indices, faceRanges });
  }
  return meshes.length === wanted.size ? meshes : null;
}

export type PrintQuality = 'draft' | 'standard' | 'fine';
export type PrintFormat = 'stl' | '3mf';

export interface PrintQualitySpec {
  label: string;
  detail: string;
  /** Facet angle in degrees. Smaller is smoother. */
  angle: number;
  /** Chordal deviation in mm; null lets the kernel scale it to the body. */
  tolerance: number | null;
}

export const PRINT_QUALITIES: Record<PrintQuality, PrintQualitySpec> = {
  draft: { label: 'Draft', detail: '15° facets', angle: 15, tolerance: null },
  standard: { label: 'Standard', detail: '6° facets', angle: 6, tolerance: null },
  fine: { label: 'Fine', detail: '2° facets, 0.05 mm', angle: 2, tolerance: 0.05 },
};

export function printTriangleCount(meshes: PrintMesh[]): number {
  let count = 0;
  for (const mesh of meshes) count += Math.floor(mesh.indices.length / 3);
  return count;
}
