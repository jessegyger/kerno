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

  // General NURBS/B-spline faces (helical threads, lofts, variable fillets) are left out of
  // back-face edge culling: a coarse mesh's nearest-vertex normal can be 10-20 deg off near a
  // silhouette and falsely cull a visible curved seam. Analytic planes and cylinders are exact.
  return null;
}

export interface FaceNormalLookup {
  /**
   * Unambiguously unique `faceName -> evaluator` map.
   * Names shared by 2+ faces (e.g. multiple `blend(round)` faces from one fillet feature)
   * are intentionally excluded here so an edge never borrows a normal from an unrelated
   * face elsewhere on the solid.
   */
  byName: Map<string, FaceNormalEvaluator>;
  /** All face indices per `faceName`, used to disambiguate shared names spatially. */
  indicesByName: Map<string, number[]>;
  /** Evaluators indexed by `solid.faces` position (`null` for non-analytic faces). */
  evaluators: readonly (FaceNormalEvaluator | null)[];
  /**
   * Resolves `[evalA, evalB]` for a segment by matching its endpoints against the actual
   * face meshes. When `expectedNames` is provided, candidates are restricted to faces
   * with those names (handling shared names like `blend(round)` accurately). Returns `null`
   * whenever either adjacent face is non-analytic or ambiguous so the shader never falsely
   * culls a visible edge.
   */
  findPairForSegment: (
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    expectedNames?: readonly [string, string] | null,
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
  const indicesByName = new Map<string, number[]>();
  const evaluators: (FaceNormalEvaluator | null)[] = new Array(faces.length);
  for (let i = 0; i < faces.length; i += 1) {
    const face = faces[i];
    const evalFn = makeFaceEvaluator(face);
    evaluators[i] = evalFn;
    if (face.faceName) {
      let list = indicesByName.get(face.faceName);
      if (!list) {
        list = [i];
        indicesByName.set(face.faceName, list);
      } else {
        list.push(i);
      }
    }
  }

  const byName = new Map<string, FaceNormalEvaluator>();
  for (const [name, indices] of indicesByName) {
    if (indices.length === 1) {
      const ev = evaluators[indices[0]];
      if (ev) byName.set(name, ev);
    }
  }

  let vertexMap: Map<string, number[]> | null = null;
  const ensureVertexMap = () => {
    if (vertexMap) return vertexMap;
    vertexMap = new Map<string, number[]>();
    let totalVerts = 0;
    for (let fi = 0; fi < faces.length; fi += 1) {
      // Index ALL faces (including non-analytic ones with `evaluators[fi] === null`) so
      // `findPairForSegment` sees the true adjacent faces and never substitutes an unrelated
      // analytic neighbor when a segment borders a sphere/revolution/NURBS face.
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
    expectedNames?: readonly [string, string] | null,
  ): [FaceNormalEvaluator, FaceNormalEvaluator] | null => {
    const map = ensureVertexMap();
    if (map.size === 0) return null;
    const f0 = map.get(quantKey(x0, y0, z0));
    if (!f0 || f0.length < 2) return null;
    const f1 = map.get(quantKey(x1, y1, z1));
    if (!f1 || f1.length < 2) return null;

    const common: number[] = [];
    for (let i = 0; i < f0.length; i += 1) {
      const fi = f0[i];
      if (f1.includes(fi)) common.push(fi);
    }
    if (common.length < 2) return null;

    if (expectedNames) {
      const [nameA, nameB] = expectedNames;
      let matchA = -1;
      let matchB = -1;
      for (let i = 0; i < common.length; i += 1) {
        const fi = common[i];
        const fn = faces[fi].faceName;
        if (fn === nameA) {
          if (matchA >= 0) return null; // ambiguous
          matchA = fi;
        } else if (fn === nameB) {
          if (matchB >= 0) return null; // ambiguous
          matchB = fi;
        }
      }
      if (matchA < 0 || matchB < 0) return null;
      const evA = evaluators[matchA];
      const evB = evaluators[matchB];
      return evA && evB ? [evA, evB] : null;
    }

    if (common.length !== 2) return null;
    const evA = evaluators[common[0]];
    const evB = evaluators[common[1]];
    return evA && evB ? [evA, evB] : null;
  };

  return { byName, indicesByName, evaluators, findPairForSegment };
}

export interface EdgePolylineEntry {
  points: Float32Array | number[];
  edgeName?: string;
  /** True when the edge lies on at least one curved face (needs chord-sagitta clearance). */
  boundsCurve?: boolean;
}

export interface PackedEdgesWithNormals {
  segments: Float32Array;
  normalsA: Float32Array;
  normalsB: Float32Array;
  /** Per-segment flag: 1.0 when the edge lies on a curved face, 0.0 for straight planar edges. */
  curved: Float32Array;
  segmentCount: number;
}

/**
 * Packs edge polylines into `[x0,y0,z0,x1,y1,z1,...]` segments alongside per-segment
 * adjacent face normals `normalsA` and `normalsB` (zero vectors when unavailable so the
 * shader safely skips culling for those segments) and a `curved` flag.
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
  const curved = new Float32Array(segmentCount);
  if (segmentCount === 0) return { segments, normalsA, normalsB, curved, segmentCount: 0 };

  let segOffset = 0;
  let normOffset = 0;
  let segIndex = 0;
  for (const { points, edgeName, boundsCurve } of entries) {
    const verts = Math.floor(points.length / 3);
    if (verts < 2) continue;
    const curvedFlag = boundsCurve ? 1 : 0;
    let evalA: FaceNormalEvaluator | null = null;
    let evalB: FaceNormalEvaluator | null = null;
    let parsedPair: [string, string] | null = null;
    let skipSpatialFallback = false;
    if (faceLookup && edgeName) {
      parsedPair = parseEdgeFaceNames(edgeName);
      if (parsedPair) {
        const listA = faceLookup.indicesByName.get(parsedPair[0]);
        const listB = faceLookup.indicesByName.get(parsedPair[1]);
        if (listA && listA.length === 1 && listB && listB.length === 1) {
          evalA = faceLookup.evaluators[listA[0]] ?? null;
          evalB = faceLookup.evaluators[listB[0]] ?? null;
          // Both adjacent faces were uniquely identified; if either is non-analytic
          // (sphere/revolution/bspline), do not fall back to spatial matching.
          if (!evalA || !evalB) skipSpatialFallback = true;
        }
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
      curved[segIndex] = curvedFlag;
      segIndex += 1;

      let segA = evalA;
      let segB = evalB;
      if ((!segA || !segB) && !skipSpatialFallback && faceLookup) {
        const pair = faceLookup.findPairForSegment(x0, y0, z0, x1, y1, z1, parsedPair);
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
  return { segments, normalsA, normalsB, curved, segmentCount };
}
