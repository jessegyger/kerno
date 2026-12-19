/**
 * Per-segment adjacent face normals for batched model edges.
 *
 * On a closed solid, an edge whose two adjacent faces both point strictly away from the
 * viewer lies on the back side of the solid and is always occluded. Supplying both face
 * normals as per-instance attributes lets the LineMaterial vertex shader cull those
 * segments on the GPU with zero per-frame CPU cost, eliminating depth-bias corner ticks
 * at every zoom level and part scale.
 */
import type { TessellatedFaceMesh } from '../kernel/adapter';

export type Vec3 = readonly [number, number, number];
export type FaceNormalEvaluator = (mx: number, my: number, mz: number) => Vec3 | null;

const MAX_CURVED_VERTEX_SCAN = 500;

/**
 * Extracts `[faceA, faceB]` from Kerno's canonical `E{faceA | faceB}` edge name
 * (with optional `~disambiguator` and/or `#N` duplicate suffix).
 */
export function parseEdgeFaceNames(edgeName: string | undefined): [string, string] | null {
  if (!edgeName || !edgeName.startsWith('E{')) return null;
  const closeIdx = edgeName.indexOf('}');
  if (closeIdx < 4) return null;
  const inner = edgeName.slice(2, closeIdx);
  const sepIdx = inner.indexOf(' | ');
  if (sepIdx <= 0) return null;
  const a = inner.slice(0, sepIdx).trim();
  const b = inner.slice(sepIdx + 3).trim();
  if (!a || !b || a === b) return null;
  return [a, b];
}

function unitVec3(x: number, y: number, z: number): Vec3 | null {
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len < 1e-8) return null;
  return [x / len, y / len, z / len];
}

function makeFaceEvaluator(face: TessellatedFaceMesh): FaceNormalEvaluator | null {
  const { positions, normals } = face;
  if (!normals || normals.length < 3 || !positions || positions.length < 3) return null;

  if (face.geomType === 'plane') {
    const n = unitVec3(normals[0], normals[1], normals[2]);
    if (!n) return null;
    return () => n;
  }

  if (face.geomType === 'cylinder' && face.cylinder) {
    const { origin, axis } = face.cylinder;
    const ax = unitVec3(axis[0], axis[1], axis[2]);
    if (ax) {
      // Determine whether the cylinder normal points outward (+1, shaft/boss) or inward (-1, hole)
      // from the first mesh vertex.
      const vx0 = positions[0] - origin[0];
      const vy0 = positions[1] - origin[1];
      const vz0 = positions[2] - origin[2];
      const t0 = vx0 * ax[0] + vy0 * ax[1] + vz0 * ax[2];
      const rx0 = vx0 - t0 * ax[0];
      const ry0 = vy0 - t0 * ax[1];
      const rz0 = vz0 - t0 * ax[2];
      const dot0 = rx0 * normals[0] + ry0 * normals[1] + rz0 * normals[2];
      if (Math.abs(dot0) > 1e-6) {
        const sign = dot0 > 0 ? 1 : -1;
        return (mx, my, mz) => {
          const vx = mx - origin[0];
          const vy = my - origin[1];
          const vz = mz - origin[2];
          const t = vx * ax[0] + vy * ax[1] + vz * ax[2];
          return unitVec3(sign * (vx - t * ax[0]), sign * (vy - t * ax[1]), sign * (vz - t * ax[2]));
        };
      }
    }
  }

  // Small curved faces (fillets, cones, spheres, etc.): nearest vertex normal to segment midpoint.
  const vertCount = Math.floor(Math.min(positions.length, normals.length) / 3);
  if (vertCount === 0 || vertCount > MAX_CURVED_VERTEX_SCAN) return null;
  return (mx, my, mz) => {
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < vertCount; i += 1) {
      const o = i * 3;
      const dx = positions[o] - mx;
      const dy = positions[o + 1] - my;
      const dz = positions[o + 2] - mz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = o;
      }
    }
    if (bestIdx < 0) return null;
    return unitVec3(normals[bestIdx], normals[bestIdx + 1], normals[bestIdx + 2]);
  };
}

export interface FaceNormalLookup {
  byName: Map<string, FaceNormalEvaluator>;
  /** Lazy spatial fallback for edges whose `edgeName` does not match two named faces. */
  findPairForSegment: (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
  ) => [FaceNormalEvaluator, FaceNormalEvaluator] | null;
}

function quantKey(x: number, y: number, z: number): string {
  // 0.01 mm quantization absorbs tiny float noise between tessellated face and edge vertices.
  return `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(z * 100)}`;
}

/** Builds a faceName -> local-outward-normal lookup (plus lazy vertex-match fallback). */
export function buildFaceNormalLookup(
  faces: readonly TessellatedFaceMesh[],
): FaceNormalLookup {
  const byName = new Map<string, FaceNormalEvaluator>();
  const evaluators: (FaceNormalEvaluator | null)[] = new Array(faces.length);
  for (let i = 0; i < faces.length; i += 1) {
    const face = faces[i];
    const evalFn = makeFaceEvaluator(face);
    evaluators[i] = evalFn;
    if (face.faceName && evalFn) byName.set(face.faceName, evalFn);
  }

  let vertexMap: Map<string, number[]> | null = null;
  const ensureVertexMap = () => {
    if (vertexMap) return vertexMap;
    vertexMap = new Map<string, number[]>();
    let totalVerts = 0;
    for (let fi = 0; fi < faces.length; fi += 1) {
      if (!evaluators[fi]) continue;
      const pos = faces[fi].positions;
      const count = Math.floor(pos.length / 3);
      totalVerts += count;
      // Guard against huge STEP imports blowing up memory in the fallback map.
      if (totalVerts > 50_000) {
        vertexMap.clear();
        return vertexMap;
      }
      for (let v = 0; v < count; v += 1) {
        const o = v * 3;
        const k = quantKey(pos[o], pos[o + 1], pos[o + 2]);
        let list = vertexMap.get(k);
        if (!list) {
          list = [fi];
          vertexMap.set(k, list);
        } else if (list[list.length - 1] !== fi) {
          list.push(fi);
        }
      }
    }
    return vertexMap;
  };

  const findPairForSegment = (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
  ): [FaceNormalEvaluator, FaceNormalEvaluator] | null => {
    const map = ensureVertexMap();
    if (map.size === 0) return null;
    const f0 = map.get(quantKey(x0, y0, z0));
    if (!f0 || f0.length < 2) return null;
    const f1 = map.get(quantKey(x1, y1, z1));
    if (!f1 || f1.length < 2) return null;
    let a = -1;
    let b = -1;
    for (let i = 0; i < f0.length; i += 1) {
      const fi = f0[i];
      if (f1.includes(fi)) {
        if (a < 0) a = fi;
        else if (fi !== a) {
          b = fi;
          break;
        }
      }
    }
    if (a < 0 || b < 0) return null;
    const evA = evaluators[a];
    const evB = evaluators[b];
    return evA && evB ? [evA, evB] : null;
  };

  return { byName, findPairForSegment };
}

export interface EdgePolylineEntry {
  points: Float32Array | number[];
  edgeName?: string;
}

export interface PackedEdgesWithNormals {
  segments: Float32Array;
  normalsA: Float32Array;
  normalsB: Float32Array;
  segmentCount: number;
}

/**
 * Packs edge polylines into `[x0,y0,z0,x1,y1,z1,...]` segments alongside per-segment
 * adjacent face normals `normalsA` and `normalsB` (zero vectors when unavailable so the
 * shader safely skips culling for those segments).
 */
export function packEdgePolylinesWithFaceNormals(
  entries: readonly EdgePolylineEntry[],
  faceLookup: FaceNormalLookup | null,
): PackedEdgesWithNormals {
  let segmentCount = 0;
  for (const { points } of entries) {
    const verts = Math.floor(points.length / 3);
    if (verts >= 2) segmentCount += verts - 1;
  }
  const segments = new Float32Array(segmentCount * 6);
  const normalsA = new Float32Array(segmentCount * 3);
  const normalsB = new Float32Array(segmentCount * 3);
  if (segmentCount === 0) return { segments, normalsA, normalsB, segmentCount: 0 };

  let segOffset = 0;
  let normOffset = 0;
  for (const { points, edgeName } of entries) {
    const verts = Math.floor(points.length / 3);
    if (verts < 2) continue;
    let evalA: FaceNormalEvaluator | null = null;
    let evalB: FaceNormalEvaluator | null = null;
    if (faceLookup && edgeName) {
      const pair = parseEdgeFaceNames(edgeName);
      if (pair) {
        evalA = faceLookup.byName.get(pair[0]) ?? null;
        evalB = faceLookup.byName.get(pair[1]) ?? null;
      }
    }
    for (let i = 0; i < verts - 1; i += 1) {
      const o0 = i * 3;
      const o1 = o0 + 3;
      const x0 = points[o0];
      const y0 = points[o0 + 1];
      const z0 = points[o0 + 2];
      const x1 = points[o1];
      const y1 = points[o1 + 1];
      const z1 = points[o1 + 2];
      segments[segOffset] = x0;
      segments[segOffset + 1] = y0;
      segments[segOffset + 2] = z0;
      segments[segOffset + 3] = x1;
      segments[segOffset + 4] = y1;
      segments[segOffset + 5] = z1;
      segOffset += 6;

      let segA = evalA;
      let segB = evalB;
      if ((!segA || !segB) && faceLookup) {
        const pair = faceLookup.findPairForSegment(x0, y0, z0, x1, y1, z1);
        if (pair) {
          segA = pair[0];
          segB = pair[1];
        }
      }

      if (segA && segB) {
        const mx = 0.5 * (x0 + x1);
        const my = 0.5 * (y0 + y1);
        const mz = 0.5 * (z0 + z1);
        const nA = segA(mx, my, mz);
        const nB = segB(mx, my, mz);
        if (nA && nB) {
          normalsA[normOffset] = nA[0];
          normalsA[normOffset + 1] = nA[1];
          normalsA[normOffset + 2] = nA[2];
          normalsB[normOffset] = nB[0];
          normalsB[normOffset + 1] = nB[1];
          normalsB[normOffset + 2] = nB[2];
        }
      }
      normOffset += 3;
    }
  }
  return { segments, normalsA, normalsB, segmentCount };
}
