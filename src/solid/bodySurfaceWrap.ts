/**
 * Multi-face polyhedral & curved-body surface unfolding for Solid Text.
 *
 * Unfolds connected planar face patches (or triangle strips) of a closed body mesh
 * across shared edges using exact dihedral hinge rotations so 2D text, selection
 * rectangles, and handles wrap seamlessly around boxes, chamfers, angled multi-face
 * patterns, and 3-way corners.
 */
import type { Uv } from '../sketch/snaps';

export type Vec3 = [number, number, number];

export interface BodySurfaceMesh {
  positions: number[];
  normals: number[];
  indices: number[];
}

export interface ProjectedFaceChart {
  patchId: number;
  normal: Vec3;
  planePoint: Vec3;
  /** Triangles of this front-facing patch projected orthogonally into `viewFrame`'s 2D `(u, v)` plane. */
  triangles2D: [Uv, Uv, Uv][];
  /** True outer/hole 2D boundary edges in `viewFrame`'s `(u, v)` plane. */
  boundaryEdges2D: Array<[Uv, Uv]>;
  bbox: { minU: number; maxU: number; minV: number; maxV: number };
}

/**
 * Project all camera-facing planar patches of `bodyMesh` orthogonally onto `viewFrame`'s 2D `(u, v)` plane
 * for razor-sharp Projected mode preview across box edges, chamfers, and 3-way corners.
 */
export function buildProjectedFaceCharts(
  bodyMesh: BodySurfaceMesh,
  viewOrigin: Vec3,
  viewU: Vec3,
  viewV: Vec3,
  viewNormal: Vec3,
): ProjectedFaceChart[] {
  const graph = getBodyMeshGraph(bodyMesh);
  if (graph.patches.length === 0) return [];
  const charts: ProjectedFaceChart[] = [];
  const toUv = (p: Vec3): Uv => {
    const rel = sub(p, viewOrigin);
    return [dot(rel, viewU), dot(rel, viewV)];
  };
  const uvKey = (p: Uv) => `${Math.round(p[0] * 2000)},${Math.round(p[1] * 2000)}`;

  for (const patch of graph.patches) {
    if (dot(patch.normal, viewNormal) <= 0.05) continue;
    if (patch.triIndices.length === 0) continue;
    const firstTri = graph.tris[patch.triIndices[0]!]!;
    const triangles2D: [Uv, Uv, Uv][] = [];
    const edgeCounts = new Map<string, { count: number; a: Uv; b: Uv }>();
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;

    for (const ti of patch.triIndices) {
      const t = graph.tris[ti]!;
      let a = toUv(t.pts[0]);
      let b = toUv(t.pts[1]);
      let c = toUv(t.pts[2]);
      const area = polyArea2D([a, b, c]);
      if (Math.abs(area) < 1e-6) continue;
      if (area < 0) {
        const tmp = b;
        b = c;
        c = tmp;
      }
      triangles2D.push([a, b, c]);
      for (const [ea, eb] of [
        [a, b],
        [b, c],
        [c, a],
      ] as Array<[Uv, Uv]>) {
        const ka = uvKey(ea);
        const kb = uvKey(eb);
        const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const prev = edgeCounts.get(k);
        if (prev) prev.count += 1;
        else edgeCounts.set(k, { count: 1, a: ea, b: eb });
      }
      for (const q of [a, b, c]) {
        if (q[0] < minU) minU = q[0];
        if (q[0] > maxU) maxU = q[0];
        if (q[1] < minV) minV = q[1];
        if (q[1] > maxV) maxV = q[1];
      }
    }
    if (triangles2D.length === 0) continue;
    const boundaryEdges2D: Array<[Uv, Uv]> = [];
    for (const entry of edgeCounts.values()) {
      if (entry.count === 1) boundaryEdges2D.push([entry.a, entry.b]);
    }
    charts.push({
      patchId: patch.id,
      normal: patch.normal,
      planePoint: firstTri.pts[0],
      triangles2D,
      boundaryEdges2D,
      bbox: { minU, maxU, minV, maxV },
    });
  }
  return charts;
}

export interface UnfoldedFaceChart {
  /** Index of this planar patch in the body's grouped patches. */
  patchId: number;
  /** Unique chart index (a patch can appear in a secondary corner chart if needed). */
  chartId: number;
  /** Outward unit normal of the face in 3D world space. */
  normal: Vec3;
  /** World-space origin corresponding to UV (0, 0) for this unfolded chart. */
  worldOriginAtUv0: Vec3;
  /** World-space unit vector corresponding to +u on this face. */
  uDir: Vec3;
  /** World-space unit vector corresponding to +v on this face. */
  vDir: Vec3;
  /** Unfolded 2D triangles covering this face patch in the shared text UV space. */
  triangles2D: [Uv, Uv, Uv][];
  /** True outer/hole 2D boundary edges of this face patch (CCW outer / CW hole; no internal diagonals). */
  boundaryEdges2D: Array<[Uv, Uv]>;
  /** Outer 2D bounding box of this chart in UV space for fast culling. */
  bbox: { minU: number; maxU: number; minV: number; maxV: number };
  /** Shared edges with parent/neighbor charts for convex corner-bridge generation. */
  creaseEdges: Array<{
    a2D: Uv;
    b2D: Uv;
    a3D: Vec3;
    b3D: Vec3;
    neighborNormal: Vec3;
    /** True when the dihedral angle between this face and neighbor is convex (outside corner). */
    convex: boolean;
  }>;
}

interface TriData {
  idx: number;
  vIds: [number, number, number];
  pts: [Vec3, Vec3, Vec3];
  /** Smooth per-vertex normals from the tessellated solid (aligned with `normal`). */
  vNormals: [Vec3, Vec3, Vec3];
  normal: Vec3;
  /** Neighbor triangle index across edges (0->1), (1->2), (2->0), or -1 if boundary. */
  adj: [number, number, number];
  patchId: number;
}

interface PatchData {
  id: number;
  normal: Vec3;
  triIndices: number[];
  /** Neighbor patches reachable across shared mesh edges, with representative edge endpoints. */
  neighbors: Map<
    number,
    {
      edgeA: Vec3;
      edgeB: Vec3;
      /** All boundary edge segments shared with this neighbor patch. */
      segments: Array<[Vec3, Vec3]>;
      convex: boolean;
    }
  >;
}

interface BodyMeshGraph {
  tris: TriData[];
  patches: PatchData[];
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function norm(a: Vec3): Vec3 | null {
  const L = Math.hypot(a[0], a[1], a[2]);
  if (L < 1e-12) return null;
  return [a[0] / L, a[1] / L, a[2] / L];
}

/** Rotate vector `v` by the shortest rotation mapping unit normal `nFrom` to unit normal `nTo`. */
function rotateNormalToNormal(v: Vec3, nFrom: Vec3, nTo: Vec3): Vec3 {
  const c = Math.max(-1, Math.min(1, dot(nFrom, nTo)));
  if (c > 0.999999) return v;
  if (c < -0.999999) {
    // 180° flip — reflect across any axis perpendicular to nFrom
    const helper: Vec3 = Math.abs(nFrom[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const axis = norm(cross(nFrom, helper))!;
    return sub(scale(axis, 2 * dot(v, axis)), v);
  }
  const axis = norm(cross(nFrom, nTo));
  if (!axis) return v;
  const sin = Math.sqrt(Math.max(0, 1 - c * c));
  const kxv = cross(axis, v);
  const kd = dot(axis, v);
  return [
    v[0] * c + kxv[0] * sin + axis[0] * kd * (1 - c),
    v[1] * c + kxv[1] * sin + axis[1] * kd * (1 - c),
    v[2] * c + kxv[2] * sin + axis[2] * kd * (1 - c),
  ];
}

const graphCache = new WeakMap<BodySurfaceMesh, BodyMeshGraph>();

function getBodyMeshGraph(mesh: BodySurfaceMesh): BodyMeshGraph {
  const cached = graphCache.get(mesh);
  if (cached) return cached;

  const { positions, normals, indices } = mesh;
  const vKeyToId = new Map<string, number>();
  let nextVId = 0;
  const weldVertex = (x: number, y: number, z: number): number => {
    const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    const existing = vKeyToId.get(key);
    if (existing !== undefined) return existing;
    const id = nextVId++;
    vKeyToId.set(key, id);
    return id;
  };

  const tris: TriData[] = [];
  const edgeMap = new Map<string, Array<{ triIdx: number; edgeSlot: 0 | 1 | 2 }>>();

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i]! * 3;
    const i1 = indices[i + 1]! * 3;
    const i2 = indices[i + 2]! * 3;
    const p0: Vec3 = [positions[i0]!, positions[i0 + 1]!, positions[i0 + 2]!];
    const p1: Vec3 = [positions[i1]!, positions[i1 + 1]!, positions[i1 + 2]!];
    const p2: Vec3 = [positions[i2]!, positions[i2 + 1]!, positions[i2 + 2]!];
    let n = norm(cross(sub(p1, p0), sub(p2, p0)));
    if (!n) continue;
    // Read per-vertex smooth normals if available and align face normal with them
    const readVNorm = (baseIdx: number, fallback: Vec3): Vec3 => {
      if (baseIdx + 2 < normals.length) {
        const vn = norm([normals[baseIdx]!, normals[baseIdx + 1]!, normals[baseIdx + 2]!]);
        if (vn) return vn;
      }
      return fallback;
    };
    const vn0Raw = readVNorm(i0, n);
    const vn1Raw = readVNorm(i1, n);
    const vn2Raw = readVNorm(i2, n);
    const vnAvg = norm([
      vn0Raw[0] + vn1Raw[0] + vn2Raw[0],
      vn0Raw[1] + vn1Raw[1] + vn2Raw[1],
      vn0Raw[2] + vn1Raw[2] + vn2Raw[2],
    ]);
    if (vnAvg && dot(n, vnAvg) < 0) n = scale(n, -1);
    const alignN = (vn: Vec3): Vec3 => (dot(vn, n!) < 0 ? scale(vn, -1) : vn);
    const vNormals: [Vec3, Vec3, Vec3] = [alignN(vn0Raw), alignN(vn1Raw), alignN(vn2Raw)];
    const v0 = weldVertex(p0[0], p0[1], p0[2]);
    const v1 = weldVertex(p1[0], p1[1], p1[2]);
    const v2 = weldVertex(p2[0], p2[1], p2[2]);
    if (v0 === v1 || v1 === v2 || v2 === v0) continue;

    const triIdx = tris.length;
    tris.push({
      idx: triIdx,
      vIds: [v0, v1, v2],
      pts: [p0, p1, p2],
      vNormals,
      normal: n,
      adj: [-1, -1, -1],
      patchId: -1,
    });

    const edges: [number, number, 0 | 1 | 2][] = [
      [v0, v1, 0],
      [v1, v2, 1],
      [v2, v0, 2],
    ];
    for (const [a, b, slot] of edges) {
      const ek = a < b ? `${a}_${b}` : `${b}_${a}`;
      let list = edgeMap.get(ek);
      if (!list) {
        list = [];
        edgeMap.set(ek, list);
      }
      list.push({ triIdx, edgeSlot: slot });
    }
  }

  for (const list of edgeMap.values()) {
    if (list.length === 2) {
      const [e0, e1] = list;
      tris[e0!.triIdx]!.adj[e0!.edgeSlot] = e1!.triIdx;
      tris[e1!.triIdx]!.adj[e1!.edgeSlot] = e0!.triIdx;
    } else if (list.length > 2) {
      // Non-manifold seam fallback: pair triangles with closest normals
      for (let i = 0; i < list.length; i += 1) {
        const a = list[i]!;
        if (tris[a.triIdx]!.adj[a.edgeSlot] >= 0) continue;
        let bestJ = -1;
        let bestDot = -2;
        for (let j = i + 1; j < list.length; j += 1) {
          const b = list[j]!;
          if (tris[b.triIdx]!.adj[b.edgeSlot] >= 0) continue;
          const d = dot(tris[a.triIdx]!.normal, tris[b.triIdx]!.normal);
          if (d > bestDot) {
            bestDot = d;
            bestJ = j;
          }
        }
        if (bestJ >= 0) {
          const b = list[bestJ]!;
          tris[a.triIdx]!.adj[a.edgeSlot] = b.triIdx;
          tris[b.triIdx]!.adj[b.edgeSlot] = a.triIdx;
        }
      }
    }
  }

  // Group coplanar adjacent triangles (normal alignment > cos(2°)) into planar face patches.
  const patches: PatchData[] = [];
  const coplanarCos = Math.cos((2 * Math.PI) / 180);
  for (let i = 0; i < tris.length; i += 1) {
    if (tris[i]!.patchId >= 0) continue;
    const patchId = patches.length;
    const seedNormal = tris[i]!.normal;
    const queue = [i];
    tris[i]!.patchId = patchId;
    const triIndices: number[] = [];
    let nx = 0;
    let ny = 0;
    let nz = 0;
    while (queue.length > 0) {
      const cur = queue.pop()!;
      const t = tris[cur]!;
      triIndices.push(cur);
      nx += t.normal[0];
      ny += t.normal[1];
      nz += t.normal[2];
      for (let e = 0; e < 3; e += 1) {
        const nb = t.adj[e]!;
        if (nb < 0 || tris[nb]!.patchId >= 0) continue;
        if (dot(tris[nb]!.normal, seedNormal) >= coplanarCos) {
          tris[nb]!.patchId = patchId;
          queue.push(nb);
        }
      }
    }
    const avgN = norm([nx, ny, nz]) ?? seedNormal;
    patches.push({
      id: patchId,
      normal: avgN,
      triIndices,
      neighbors: new Map(),
    });
  }

  // Build patch-to-patch neighbor edges and convexity flags.
  for (const t of tris) {
    const pA = patches[t.patchId]!;
    for (let e = 0; e < 3; e += 1) {
      const nbIdx = t.adj[e]!;
      if (nbIdx < 0) continue;
      const nbTri = tris[nbIdx]!;
      if (nbTri.patchId === t.patchId) continue;
      const pB = patches[nbTri.patchId]!;
      const edgeA = t.pts[e]!;
      const edgeB = t.pts[(e + 1) % 3]!;
      // Determine convexity: if the third vertex of nbTri lies BEHIND t's plane (dot < 0), the edge is convex!
      const vOpp = nbTri.pts.find(
        (pt) =>
          Math.hypot(pt[0] - edgeA[0], pt[1] - edgeA[1], pt[2] - edgeA[2]) > 1e-3 &&
          Math.hypot(pt[0] - edgeB[0], pt[1] - edgeB[1], pt[2] - edgeB[2]) > 1e-3,
      );
      const convex = vOpp ? dot(sub(vOpp, edgeA), pA.normal) < -1e-4 : true;
      let entry = pA.neighbors.get(pB.id);
      if (!entry) {
        entry = { edgeA, edgeB, segments: [[edgeA, edgeB]], convex };
        pA.neighbors.set(pB.id, entry);
      } else {
        entry.segments.push([edgeA, edgeB]);
      }
    }
  }

  const graph: BodyMeshGraph = { tris, patches };
  graphCache.set(mesh, graph);
  return graph;
}

const offsetMeshCache = new WeakMap<BodySurfaceMesh, Map<number, BodySurfaceMesh>>();

function solve3x3(
  a00: number,
  a01: number,
  a02: number,
  a10: number,
  a11: number,
  a12: number,
  a20: number,
  a21: number,
  a22: number,
  b0: number,
  b1: number,
  b2: number,
): Vec3 | null {
  const det =
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20);
  if (Math.abs(det) < 1e-6) return null;
  const invDet = 1 / det;
  const x =
    (b0 * (a11 * a22 - a12 * a21) -
      a01 * (b1 * a22 - a12 * b2) +
      a02 * (b1 * a21 - a11 * b2)) *
    invDet;
  const y =
    (a00 * (b1 * a22 - a12 * b2) -
      b0 * (a10 * a22 - a12 * a20) +
      a02 * (a10 * b2 - b1 * a20)) *
    invDet;
  const z =
    (a00 * (a11 * b2 - b1 * a21) -
      a01 * (a10 * b2 - b1 * a20) +
      b0 * (a10 * a21 - a11 * a20)) *
    invDet;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

export function computeMiterVertexOffset(normals: Vec3[], depth: number): Vec3 {
  if (normals.length === 0) return [0, 0, 0];
  const maxLen = Math.abs(depth) * 2.5;
  const clampVec = (v: Vec3): Vec3 => {
    const len = Math.hypot(v[0], v[1], v[2]);
    if (len <= maxLen || len < 1e-12) return v;
    return scale(v, maxLen / len);
  };
  if (normals.length === 1) {
    return scale(normals[0]!, depth);
  }
  if (normals.length === 2) {
    const n0 = normals[0]!;
    const n1 = normals[1]!;
    const denom = 1 + dot(n0, n1);
    if (denom > 0.08) {
      return clampVec(scale(add(n0, n1), depth / denom));
    }
    return scale(n0, depth);
  }
  if (normals.length === 3) {
    const [n0, n1, n2] = normals as [Vec3, Vec3, Vec3];
    const sol = solve3x3(
      n0[0], n0[1], n0[2],
      n1[0], n1[1], n1[2],
      n2[0], n2[1], n2[2],
      depth, depth, depth,
    );
    if (sol) return clampVec(sol);
  }
  // 4+ normals or near-coplanar 3 normals: regularized least squares (N^T N + eps I) delta = N^T d
  let m00 = 1e-4, m01 = 0, m02 = 0, m11 = 1e-4, m12 = 0, m22 = 1e-4;
  let r0 = 0, r1 = 0, r2 = 0;
  for (const n of normals) {
    m00 += n[0] * n[0];
    m01 += n[0] * n[1];
    m02 += n[0] * n[2];
    m11 += n[1] * n[1];
    m12 += n[1] * n[2];
    m22 += n[2] * n[2];
    r0 += n[0] * depth;
    r1 += n[1] * depth;
    r2 += n[2] * depth;
  }
  const sol = solve3x3(m00, m01, m02, m01, m11, m12, m02, m12, m22, r0, r1, r2);
  return sol ? clampVec(sol) : scale(normals[0]!, depth);
}

/**
 * Build a strictly outward-oriented 2-manifold mesh that fills the 3-way corner notch
 * where 3 convex planar faces meet at vertex `origin` for an outward emboss of `depth`.
 * - `curved === false`: crisp 45° corner chamfer tetrahedron `[origin, origin+d*n0, origin+d*n1, origin+d*n2]`
 *   matching the 45° edge chamfers with zero protruding miter tip.
 * - `curved === true`: smooth radius-`depth` spherical triangle sector joining the 3 cylindrical fillets.
 * - `skipInternalFaces`: when true (viewport preview), omits buried inner faces touching `origin`
 *   so `EdgesGeometry` never draws internal seam lines.
 */
export function buildCornerFillMesh(
  origin: Vec3,
  rawNormals: readonly Vec3[],
  depth: number,
  curved: boolean,
  embedPad = 0,
  skipInternalFaces = false,
): { positions: number[]; indices: number[] } | null {
  if (!(depth > 1e-4) || rawNormals.length < 3) return null;

  // Pick 3 linearly independent unit normals
  const distinct: Vec3[] = [];
  for (const raw of rawNormals) {
    const u = norm(raw);
    if (!u) continue;
    if (distinct.every((e) => dot(e, u) < 0.985)) {
      distinct.push(u);
      if (distinct.length === 3) break;
    }
  }
  if (distinct.length < 3) return null;

  let [n0, n1, n2] = distinct as [Vec3, Vec3, Vec3];
  const det = dot(cross(n0, n1), n2);
  if (Math.abs(det) < 1e-3) return null;
  if (det < 0) {
    const tmp = n1;
    n1 = n2;
    n2 = tmp;
  }

  // Slight inward shift along the corner bisector so CSG union overlaps cleanly without coplanar faces
  const v: Vec3 =
    embedPad > 0
      ? sub(origin, scale(norm(add(add(n0, n1), n2)) ?? n0, embedPad))
      : origin;
  const r = depth + (embedPad > 0 ? embedPad * 0.25 : 0);

  if (!curved) {
    const v0 = v;
    const v1 = add(origin, scale(n0, depth));
    const v2 = add(origin, scale(n1, depth));
    const v3 = add(origin, scale(n2, depth));
    if (skipInternalFaces) {
      return {
        positions: [...v1, ...v2, ...v3],
        indices: [0, 1, 2],
      };
    }
    return {
      positions: [...v0, ...v1, ...v2, ...v3],
      // Strictly outward CCW winding for right-handed (n0, n1, n2)
      indices: [
        1, 2, 3, // outer 45° bevel triangle
        0, 2, 1, // -n2 internal face
        0, 3, 2, // -n0 internal face
        0, 1, 3, // -n1 internal face
      ],
    };
  }

  // Smooth spherical triangle sector centered at `origin` with radius `depth`
  const N = 6;
  const positions: number[] = skipInternalFaces ? [] : [v[0], v[1], v[2]];
  const gridIdx: number[][] = [];
  for (let i = 0; i <= N; i += 1) {
    const row: number[] = [];
    for (let j = 0; j <= N - i; j += 1) {
      const k = N - i - j;
      const dir =
        norm(add(add(scale(n0, i), scale(n1, j)), scale(n2, k))) ?? n0;
      const pt = add(origin, scale(dir, r));
      row.push(positions.length / 3);
      positions.push(pt[0], pt[1], pt[2]);
    }
    gridIdx.push(row);
  }

  const indices: number[] = [];
  // Outer spherical cap triangles
  for (let i = 0; i < N; i += 1) {
    const maxJ = N - i;
    for (let j = 0; j < maxJ; j += 1) {
      const a = gridIdx[i]![j]!;
      const b = gridIdx[i + 1]![j]!;
      const c = gridIdx[i]![j + 1]!;
      indices.push(a, b, c);
      if (j + 1 < maxJ) {
        const d = gridIdx[i + 1]![j + 1]!;
        indices.push(b, d, c);
      }
    }
  }
  if (!skipInternalFaces) {
    // 3 side pie-slice fans closing back to vertex 0 (`v`)
    for (let i = 0; i < N; i += 1) {
      indices.push(0, gridIdx[i + 1]![0]!, gridIdx[i]![0]!);
      indices.push(0, gridIdx[0]![i]!, gridIdx[0]![i + 1]!);
      indices.push(0, gridIdx[i]![N - i]!, gridIdx[i + 1]![N - i - 1]!);
    }
  }
  return { positions, indices };
}

/**
 * Offset every planar face of `mesh` outward by `+depth` along its face normal, solving exact
 * miter intersections at every 2-face crease edge and 3-way corner vertex.
 *
 * Wrapping embossed text on this outer envelope and extruding INWARD by `-depth` guarantees:
 * - Zero extra length added across corners (true outer text length matches flat text 1-to-1)
 * - Smooth, gradual wrap across face edges with zero sudden `+depth` jump
 * - Exact sharp 90°/angled miter corners and filled 3-way corner cubes automatically
 */
export function buildOffsetBodySurfaceMesh(mesh: BodySurfaceMesh, depth: number): BodySurfaceMesh {
  if (!(depth > 1e-5)) return mesh;
  const key = Math.round(depth * 1000);
  let bucket = offsetMeshCache.get(mesh);
  if (!bucket) {
    bucket = new Map();
    offsetMeshCache.set(mesh, bucket);
  }
  const cached = bucket.get(key);
  if (cached) return cached;

  const graph = getBodyMeshGraph(mesh);
  if (graph.tris.length === 0) return mesh;

  // Map every welded spatial vertex ID -> list of distinct patch normals incident to it
  const vNormals = new Map<number, Vec3[]>();
  const vertKeyToId = new Map<string, number>();
  const posKey = (x: number, y: number, z: number) =>
    `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;

  for (const t of graph.tris) {
    const pn = graph.patches[t.patchId]!.normal;
    for (let k = 0; k < 3; k += 1) {
      const vid = t.vIds[k]!;
      const p = t.pts[k]!;
      vertKeyToId.set(posKey(p[0], p[1], p[2]), vid);
      let list = vNormals.get(vid);
      if (!list) {
        list = [pn];
        vNormals.set(vid, list);
      } else if (!list.some((existing) => dot(existing, pn) > 0.995)) {
        list.push(pn);
      }
    }
  }

  const vOffsets = new Map<number, Vec3>();
  for (const [vid, nList] of vNormals) {
    vOffsets.set(vid, computeMiterVertexOffset(nList, depth));
  }

  const outPositions = new Array<number>(mesh.positions.length);
  for (let i = 0; i + 2 < mesh.positions.length; i += 3) {
    const x = mesh.positions[i]!;
    const y = mesh.positions[i + 1]!;
    const z = mesh.positions[i + 2]!;
    const vid = vertKeyToId.get(posKey(x, y, z));
    const off = vid !== undefined ? vOffsets.get(vid) : undefined;
    if (off) {
      outPositions[i] = x + off[0];
      outPositions[i + 1] = y + off[1];
      outPositions[i + 2] = z + off[2];
    } else {
      outPositions[i] = x;
      outPositions[i + 1] = y;
      outPositions[i + 2] = z;
    }
  }

  const result: BodySurfaceMesh = {
    positions: outPositions,
    normals: mesh.normals,
    indices: mesh.indices,
  };
  if (bucket.size > 16) bucket.clear();
  bucket.set(key, result);
  return result;
}

function pointTriDist2(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return dot(ap, ap);
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return dot(bp, bp);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const d = sub(p, add(a, scale(ab, v)));
    return dot(d, d);
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return dot(cp, cp);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const d = sub(p, add(a, scale(ac, w)));
    return dot(d, d);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const d = sub(p, add(b, scale(sub(c, b), w)));
    return dot(d, d);
  }
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const pt = add(a, add(scale(ab, v), scale(ac, w)));
  const d = sub(p, pt);
  return dot(d, d);
}

function findSeedTriangle(graph: BodyMeshGraph, origin: Vec3, normal: Vec3): number {
  let bestIdx = -1;
  let bestDist2 = Infinity;
  for (let i = 0; i < graph.tris.length; i += 1) {
    const t = graph.tris[i]!;
    if (dot(t.normal, normal) < 0.7) continue;
    const d2 = pointTriDist2(origin, t.pts[0], t.pts[1], t.pts[2]);
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestIdx = i;
    }
  }
  if (bestIdx >= 0) return bestIdx;
  for (let i = 0; i < graph.tris.length; i += 1) {
    const t = graph.tris[i]!;
    const d2 = pointTriDist2(origin, t.pts[0], t.pts[1], t.pts[2]);
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function projectPointOntoTriPlane(p: Vec3, tri: TriData): Vec3 {
  const d = dot(sub(p, tri.pts[0]), tri.normal);
  return sub(p, scale(tri.normal, d));
}

function clampPointToTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, scale(ab, d1 / (d1 - d3)));
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, scale(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return add(b, scale(sub(c, b), w));
  }
  const denom = 1 / (va + vb + vc);
  return add(a, add(scale(ab, vb * denom), scale(ac, vc * denom)));
}

/**
 * Evaluate exact `alpha = 0.5` Phong-tessellated surface position and smooth interpolated normal
 * for a point `pt` on triangle `tri`. Exact identity on planar faces; 45x smoother on curved arcs
 * and compound doubly-curved fillets using the kernel's analytical per-vertex normals.
 */
function phongEvaluateOnTri(tri: TriData, pt: Vec3): { point: Vec3; normal: Vec3 } {
  const [p0, p1, p2] = tri.pts;
  const [n0, n1, n2] = tri.vNormals;
  const v0 = sub(p1, p0);
  const v1 = sub(p2, p0);
  const v2 = sub(pt, p0);
  const d00 = dot(v0, v0);
  const d01 = dot(v0, v1);
  const d11 = dot(v1, v1);
  const d20 = dot(v2, v0);
  const d21 = dot(v2, v1);
  const denom = d00 * d11 - d01 * d01;
  let w1 = 0;
  let w2 = 0;
  if (Math.abs(denom) > 1e-12) {
    w1 = (d11 * d20 - d01 * d21) / denom;
    w2 = (d00 * d21 - d01 * d20) / denom;
  }
  let w0 = 1 - w1 - w2;
  // Clamp gently to triangle interior
  w0 = Math.max(0, Math.min(1, w0));
  w1 = Math.max(0, Math.min(1, w1));
  w2 = Math.max(0, Math.min(1, w2));
  const sum = w0 + w1 + w2;
  if (sum > 1e-12) {
    w0 /= sum;
    w1 /= sum;
    w2 /= sum;
  } else {
    w0 = 1 / 3;
    w1 = 1 / 3;
    w2 = 1 / 3;
  }

  const pLin = add(scale(p0, w0), add(scale(p1, w1), scale(p2, w2)));
  const nSmooth = norm(add(scale(n0, w0), add(scale(n1, w1), scale(n2, w2)))) ?? tri.normal;

  // Flat triangle fast path (identical vertex normals -> zero offset)
  if (dot(n0, n1) > 0.99999 && dot(n1, n2) > 0.99999) {
    return { point: pLin, normal: nSmooth };
  }

  // Project linear barycentric point onto each vertex tangent plane and blend with alpha = 0.5
  const q0 = sub(pLin, scale(n0, dot(sub(pLin, p0), n0)));
  const q1 = sub(pLin, scale(n1, dot(sub(pLin, p1), n1)));
  const q2 = sub(pLin, scale(n2, dot(sub(pLin, p2), n2)));
  const pProj = add(scale(q0, w0), add(scale(q1, w1), scale(q2, w2)));
  const pSmooth = add(scale(pLin, 0.5), scale(pProj, 0.5));
  return { point: pSmooth, normal: nSmooth };
}

interface GeodesicStepResult {
  triIdx: number;
  point: Vec3;
  normal: Vec3;
  uDir: Vec3;
  vDir: Vec3;
  crossedSharp: boolean;
  hitOpenBoundary: boolean;
}

/**
 * Walk a straight geodesic ray across the body mesh starting at `(triIdx, pt)` in direction `dir`
 * for `dist >= 0`, hinging across every crossed triangle/face edge by exact dihedral rotation.
 */
function walkGeodesicRay(
  graph: BodyMeshGraph,
  startTri: number,
  startPt: Vec3,
  startU: Vec3,
  startV: Vec3,
  startDir: Vec3,
  dist: number,
  sharpCosThreshold = 0.82,
): GeodesicStepResult {
  let triIdx = startTri;
  let pt = clampPointToTriangle(startPt, graph.tris[triIdx]!.pts[0], graph.tris[triIdx]!.pts[1], graph.tris[triIdx]!.pts[2]);
  let uDir = startU;
  let vDir = startV;
  let dir = norm(startDir) ?? startU;
  let rem = dist;
  let lastEnteredEdge = -1;
  let crossedSharp = false;

  for (let hop = 0; hop < 256 && rem > 1e-6; hop += 1) {
    const tri = graph.tris[triIdx]!;
    const n = tri.normal;

    // Ensure dir lies strictly in tri's plane
    const dirProj = sub(dir, scale(n, dot(dir, n)));
    dir = norm(dirProj) ?? dir;

    // Intersect ray pt + t * dir against the 3 edges of tri
    let bestT = Infinity;
    let exitSlot = -1;
    for (let e = 0; e < 3; e += 1) {
      if (e === lastEnteredEdge) continue;
      const a = tri.pts[e]!;
      const b = tri.pts[(e + 1) % 3]!;
      const edgeVec = sub(b, a);
      const outN = norm(cross(edgeVec, n));
      if (!outN) continue;
      // Ensure outN points OUT of tri (away from opposite vertex c)
      const c = tri.pts[(e + 2) % 3]!;
      const outward = dot(sub(c, a), outN) > 0 ? scale(outN, -1) : outN;
      const denom = dot(dir, outward);
      if (denom <= 1e-9) continue;
      const numer = dot(sub(a, pt), outward);
      const t = numer / denom;
      if (t >= -1e-5 && t < bestT) {
        bestT = t;
        exitSlot = e;
      }
    }

    if (exitSlot < 0 || rem <= Math.max(0, bestT) + 1e-6) {
      const step = Math.min(rem, Math.max(0, bestT));
      pt = add(pt, scale(dir, step));
      return { triIdx, point: pt, normal: n, uDir, vDir, crossedSharp, hitOpenBoundary: false };
    }

    const advance = Math.max(0, bestT);
    pt = add(pt, scale(dir, advance));
    rem -= advance;

    const nbIdx = tri.adj[exitSlot]!;
    if (nbIdx < 0) {
      // Open boundary fallback: continue along tangent plane
      pt = add(pt, scale(dir, rem));
      return { triIdx, point: pt, normal: n, uDir, vDir, crossedSharp, hitOpenBoundary: true };
    }

    const nbTri = graph.tris[nbIdx]!;
    // Find which edge slot on nbTri matches triIdx so we don't bounce back immediately
    let enteredSlot = -1;
    for (let s = 0; s < 3; s += 1) {
      if (nbTri.adj[s] === triIdx) {
        enteredSlot = s;
        break;
      }
    }

    const cosDihedral = dot(n, nbTri.normal);
    if (cosDihedral < sharpCosThreshold) {
      crossedSharp = true;
    }

    // Rotate tangent vectors by the exact dihedral hinge rotation n -> nbTri.normal
    if (cosDihedral < 0.999999) {
      dir = rotateNormalToNormal(dir, n, nbTri.normal);
      uDir = rotateNormalToNormal(uDir, n, nbTri.normal);
      vDir = rotateNormalToNormal(vDir, n, nbTri.normal);
      // Re-orthonormalize onto nbTri's plane while preserving handedness
      const uProj = norm(sub(uDir, scale(nbTri.normal, dot(uDir, nbTri.normal))));
      if (uProj) {
        uDir = uProj;
        const vCand = norm(cross(nbTri.normal, uDir));
        if (vCand) vDir = dot(vCand, vDir) >= 0 ? vCand : scale(vCand, -1);
      }
      const dProj = norm(sub(dir, scale(nbTri.normal, dot(dir, nbTri.normal))));
      if (dProj) dir = dProj;
    }

    // Slight nudge onto nbTri's plane
    pt = projectPointOntoTriPlane(pt, nbTri);
    triIdx = nbIdx;
    lastEnteredEdge = enteredSlot;
  }

  const finalTri = graph.tris[triIdx]!;
  return { triIdx, point: pt, normal: finalTri.normal, uDir, vDir, crossedSharp, hitOpenBoundary: false };
}

/**
 * Walk radially along a geodesic from `(origin, uDir, vDir, normal)` by `(u, v)`, evaluating
 * Phong-smoothed position and interpolated vertex normal on the landing triangle.
 */
export function walkBodySurfaceSmooth(
  bodyMesh: BodySurfaceMesh,
  origin: Vec3,
  uDir: Vec3,
  vDir: Vec3,
  normal: Vec3,
  u: number,
  v: number,
  anchorUv?: Uv | null,
): {
  point: Vec3;
  normal: Vec3;
  uDir: Vec3;
  vDir: Vec3;
  crossedSharp: boolean;
  hitOpenBoundary: boolean;
} {
  const graph = getBodyMeshGraph(bodyMesh);
  const fallback = {
    point: add(origin, add(scale(uDir, u), scale(vDir, v))),
    normal,
    uDir,
    vDir,
    crossedSharp: false,
    hitOpenBoundary: true,
  };
  if (graph.tris.length === 0) return fallback;
  const seedTri = findSeedTriangle(graph, origin, normal);
  if (seedTri < 0) return fallback;

  const t0 = graph.tris[seedTri]!;
  let cur: GeodesicStepResult = {
    triIdx: seedTri,
    point: projectPointOntoTriPlane(origin, t0),
    normal: t0.normal,
    uDir: norm(sub(uDir, scale(t0.normal, dot(uDir, t0.normal)))) ?? uDir,
    vDir: norm(sub(vDir, scale(t0.normal, dot(vDir, t0.normal)))) ?? vDir,
    crossedSharp: false,
    hitOpenBoundary: false,
  };

  let remU = u;
  let remV = v;
  let anySharp = false;
  let anyOpen = false;

  if (anchorUv && (Math.abs(anchorUv[0]) > 1e-5 || Math.abs(anchorUv[1]) > 1e-5)) {
    const aDist = Math.hypot(anchorUv[0], anchorUv[1]);
    const aDir = norm(add(scale(cur.uDir, anchorUv[0]), scale(cur.vDir, anchorUv[1]))) ?? cur.uDir;
    cur = walkGeodesicRay(graph, cur.triIdx, cur.point, cur.uDir, cur.vDir, aDir, aDist);
    anySharp = anySharp || cur.crossedSharp;
    anyOpen = anyOpen || cur.hitOpenBoundary;
    remU = u - anchorUv[0];
    remV = v - anchorUv[1];
  }

  const dist = Math.hypot(remU, remV);
  if (dist > 1e-6) {
    const stepDir = norm(add(scale(cur.uDir, remU), scale(cur.vDir, remV))) ?? cur.uDir;
    cur = walkGeodesicRay(graph, cur.triIdx, cur.point, cur.uDir, cur.vDir, stepDir, dist);
    anySharp = anySharp || cur.crossedSharp;
    anyOpen = anyOpen || cur.hitOpenBoundary;
  }

  const tri = graph.tris[cur.triIdx]!;
  if (anyOpen) {
    return {
      point: cur.point,
      normal: cur.normal,
      uDir: cur.uDir,
      vDir: cur.vDir,
      crossedSharp: anySharp,
      hitOpenBoundary: true,
    };
  }
  const smooth = phongEvaluateOnTri(tri, cur.point);
  const smoothU = norm(sub(cur.uDir, scale(smooth.normal, dot(cur.uDir, smooth.normal)))) ?? cur.uDir;
  const smoothVCand = norm(cross(smooth.normal, smoothU)) ?? cur.vDir;
  const smoothV = dot(smoothVCand, cur.vDir) >= 0 ? smoothVCand : scale(smoothVCand, -1);
  return {
    point: smooth.point,
    normal: smooth.normal,
    uDir: smoothU,
    vDir: smoothV,
    crossedSharp: anySharp,
    hitOpenBoundary: false,
  };
}

export interface SmoothGeodesicSample {
  point: Vec3;
  normal: Vec3;
  uDir: Vec3;
  vDir: Vec3;
}

export interface SmoothGeodesicGrid {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
  sample: (u: number, v: number) => SmoothGeodesicSample;
}

/**
 * Build a smooth Phong-tessellated geodesic coordinate field covering `[minU..maxU] x [minV..maxV]`
 * on `bodyMesh`.
 *
 * Returns `null` if:
 * - Any geodesic step crosses a sharp crease (`> ~35°` dihedral, e.g. 90° box edges) so callers
 *   use Unfolded Face Charts + filleted/chamfered corner bridges instead; or
 * - The surface across the text bbox is completely flat (planar fast path needs zero subdivision).
 *
 * On curved cylinders, arches, flat↔curved tangent transitions, spheres, and compound doubly-curved
 * fillets, produces a C¹-continuous tear-free surface mapping in BOTH U and V simultaneously!
 */
export function buildSmoothGeodesicGrid(
  bodyMesh: BodySurfaceMesh,
  origin: Vec3,
  uDir: Vec3,
  vDir: Vec3,
  normal: Vec3,
  minU: number,
  maxU: number,
  minV: number,
  maxV: number,
): SmoothGeodesicGrid | null {
  const graph = getBodyMeshGraph(bodyMesh);
  if (graph.tris.length === 0) return null;
  const seedTri = findSeedTriangle(graph, origin, normal);
  if (seedTri < 0) return null;

  const pad = 0.5;
  const u0 = minU - pad;
  const u1 = maxU + pad;
  const v0 = minV - pad;
  const v1 = maxV + pad;
  const spanU = Math.max(1e-3, u1 - u0);
  const spanV = Math.max(1e-3, v1 - v0);
  const cu = (u0 + u1) * 0.5;
  const cv = (v0 + v1) * 0.5;

  // Even grid counts so (midI, midJ) sits directly at the text center (cu, cv)
  const nu = Math.max(8, Math.min(28, Math.ceil(spanU / 2.0 / 2) * 2));
  const nv = Math.max(6, Math.min(18, Math.ceil(spanV / 2.0 / 2) * 2));
  const midI = nu / 2;
  const midJ = nv / 2;
  const du = spanU / nu;
  const dv = spanV / nv;

  const t0 = graph.tris[seedTri]!;
  let center: GeodesicStepResult = {
    triIdx: seedTri,
    point: projectPointOntoTriPlane(origin, t0),
    normal: t0.normal,
    uDir: norm(sub(uDir, scale(t0.normal, dot(uDir, t0.normal)))) ?? uDir,
    vDir: norm(sub(vDir, scale(t0.normal, dot(vDir, t0.normal)))) ?? vDir,
    crossedSharp: false,
    hitOpenBoundary: false,
  };
  const cDist = Math.hypot(cu, cv);
  if (cDist > 1e-6) {
    const cDir = norm(add(scale(center.uDir, cu), scale(center.vDir, cv))) ?? center.uDir;
    center = walkGeodesicRay(graph, center.triIdx, center.point, center.uDir, center.vDir, cDir, cDist);
    if (center.crossedSharp) return null;
  }

  // Spine along row midJ (walking outward from midI in +u and -u)
  const spine = new Array<GeodesicStepResult>(nu + 1);
  spine[midI] = center;
  let cur = center;
  for (let i = midI + 1; i <= nu; i += 1) {
    cur = walkGeodesicRay(graph, cur.triIdx, cur.point, cur.uDir, cur.vDir, cur.uDir, du);
    if (cur.crossedSharp) return null;
    spine[i] = cur;
  }
  cur = center;
  for (let i = midI - 1; i >= 0; i -= 1) {
    cur = walkGeodesicRay(graph, cur.triIdx, cur.point, cur.uDir, cur.vDir, scale(cur.uDir, -1), du);
    if (cur.crossedSharp) return null;
    spine[i] = cur;
  }

  // Fill full (nu + 1) x (nv + 1) Phong-smoothed grid by walking +/-v from each spine node
  const cols = nu + 1;
  const rows = nv + 1;
  const pts = new Array<Vec3>(cols * rows);
  const nrms = new Array<Vec3>(cols * rows);
  const uDirs = new Array<Vec3>(cols * rows);
  const vDirs = new Array<Vec3>(cols * rows);
  let minNormalDot = 1;
  let refNormal: Vec3 | null = null;

  const storeNode = (i: number, j: number, st: GeodesicStepResult) => {
    const idx = j * cols + i;
    const tri = graph.tris[st.triIdx]!;
    const evald = st.hitOpenBoundary
      ? { point: st.point, normal: st.normal }
      : phongEvaluateOnTri(tri, st.point);
    const sU = norm(sub(st.uDir, scale(evald.normal, dot(st.uDir, evald.normal)))) ?? st.uDir;
    const sVCand = norm(cross(evald.normal, sU)) ?? st.vDir;
    const sV = dot(sVCand, st.vDir) >= 0 ? sVCand : scale(sVCand, -1);
    pts[idx] = evald.point;
    nrms[idx] = evald.normal;
    uDirs[idx] = sU;
    vDirs[idx] = sV;
    if (!refNormal) {
      refNormal = evald.normal;
    } else {
      const d = dot(refNormal, evald.normal);
      if (d < minNormalDot) minNormalDot = d;
    }
  };

  for (let i = 0; i <= nu; i += 1) {
    const base = spine[i]!;
    storeNode(i, midJ, base);
    let up = base;
    for (let j = midJ + 1; j <= nv; j += 1) {
      up = walkGeodesicRay(graph, up.triIdx, up.point, up.uDir, up.vDir, up.vDir, dv);
      if (up.crossedSharp) return null;
      storeNode(i, j, up);
    }
    let dn = base;
    for (let j = midJ - 1; j >= 0; j -= 1) {
      dn = walkGeodesicRay(graph, dn.triIdx, dn.point, dn.uDir, dn.vDir, scale(dn.vDir, -1), dv);
      if (dn.crossedSharp) return null;
      storeNode(i, j, dn);
    }
  }

  // Purely flat planar face (normal varies by < ~0.8°): let planar fast path run with zero subdivision!
  if (minNormalDot > 0.9999) return null;

  const bilerp3 = (arr: Vec3[], i0: number, i1: number, j0: number, j1: number, fu: number, fv: number): Vec3 => {
    const a = arr[j0 * cols + i0]!;
    const b = arr[j0 * cols + i1]!;
    const c = arr[j1 * cols + i0]!;
    const d = arr[j1 * cols + i1]!;
    const w00 = (1 - fu) * (1 - fv);
    const w10 = fu * (1 - fv);
    const w01 = (1 - fu) * fv;
    const w11 = fu * fv;
    return [
      a[0] * w00 + b[0] * w10 + c[0] * w01 + d[0] * w11,
      a[1] * w00 + b[1] * w10 + c[1] * w01 + d[1] * w11,
      a[2] * w00 + b[2] * w10 + c[2] * w01 + d[2] * w11,
    ];
  };

  const sample = (u: number, v: number): SmoothGeodesicSample => {
    const gu = (u - u0) / du;
    const gv = (v - v0) / dv;
    const cuG = Math.max(0, Math.min(nu, gu));
    const cvG = Math.max(0, Math.min(nv, gv));
    const i0 = Math.min(nu - 1, Math.floor(cuG));
    const j0 = Math.min(nv - 1, Math.floor(cvG));
    const i1 = i0 + 1;
    const j1 = j0 + 1;
    const fu = cuG - i0;
    const fv = cvG - j0;

    let pt = bilerp3(pts, i0, i1, j0, j1, fu, fv);
    const nrm = norm(bilerp3(nrms, i0, i1, j0, j1, fu, fv)) ?? refNormal!;
    const sU = norm(sub(bilerp3(uDirs, i0, i1, j0, j1, fu, fv), scale(nrm, dot(bilerp3(uDirs, i0, i1, j0, j1, fu, fv), nrm)))) ?? uDir;
    const vRaw = bilerp3(vDirs, i0, i1, j0, j1, fu, fv);
    const sVCand = norm(cross(nrm, sU)) ?? vRaw;
    const sV = dot(sVCand, vRaw) >= 0 ? sVCand : scale(sVCand, -1);

    // Linear tangent extrapolation if (u, v) lies slightly outside the padded grid
    const exU = (gu - cuG) * du;
    const exV = (gv - cvG) * dv;
    if (Math.abs(exU) > 1e-6 || Math.abs(exV) > 1e-6) {
      pt = add(pt, add(scale(sU, exU), scale(sV, exV)));
    }
    return { point: pt, normal: nrm, uDir: sU, vDir: sV };
  };

  return { minU: u0, maxU: u1, minV: v0, maxV: v1, sample };
}

/**
 * Map a 2D text coordinate `(u, v)` onto a multi-face solid surface by exact geodesic
 * unfolding across triangle/face edges (walks `u` first, then `v`, keeping text upright
 * around boxes, angled prisms, chamfers, and 3-way corners).
 */
export function walkBodySurface(
  bodyMesh: BodySurfaceMesh,
  origin: Vec3,
  uDir: Vec3,
  vDir: Vec3,
  normal: Vec3,
  u: number,
  v: number,
): { point: Vec3; normal: Vec3; uDir: Vec3; vDir: Vec3 } {
  const graph = getBodyMeshGraph(bodyMesh);
  if (graph.tris.length === 0) {
    return {
      point: add(origin, add(scale(uDir, u), scale(vDir, v))),
      normal,
      uDir,
      vDir,
    };
  }
  const seedTri = findSeedTriangle(graph, origin, normal);
  if (seedTri < 0) {
    return {
      point: add(origin, add(scale(uDir, u), scale(vDir, v))),
      normal,
      uDir,
      vDir,
    };
  }

  let state: GeodesicStepResult = {
    triIdx: seedTri,
    point: projectPointOntoTriPlane(origin, graph.tris[seedTri]!),
    normal: graph.tris[seedTri]!.normal,
    uDir,
    vDir,
    crossedSharp: false,
    hitOpenBoundary: false,
  };

  if (Math.abs(u) > 1e-6) {
    const dirU = u >= 0 ? state.uDir : scale(state.uDir, -1);
    state = walkGeodesicRay(graph, state.triIdx, state.point, state.uDir, state.vDir, dirU, Math.abs(u));
  }
  if (Math.abs(v) > 1e-6) {
    const dirV = v >= 0 ? state.vDir : scale(state.vDir, -1);
    state = walkGeodesicRay(graph, state.triIdx, state.point, state.uDir, state.vDir, dirV, Math.abs(v));
  }

  return { point: state.point, normal: state.normal, uDir: state.uDir, vDir: state.vDir };
}

// ---------------------------------------------------------------------------
// Unfolded Planar Face Charts (cached per bodyMesh + seed frame)
// ---------------------------------------------------------------------------

interface ChartCacheEntry {
  entries: Map<string, UnfoldedFaceChart[]>;
}

const chartCache = new WeakMap<BodySurfaceMesh, ChartCacheEntry>();

function frameCacheKey(
  origin: Vec3,
  uDir: Vec3,
  vDir: Vec3,
  normal: Vec3,
  seedPatchOverride?: number,
): string {
  return [
    Math.round(origin[0] * 100),
    Math.round(origin[1] * 100),
    Math.round(origin[2] * 100),
    Math.round(uDir[0] * 1000),
    Math.round(uDir[1] * 1000),
    Math.round(uDir[2] * 1000),
    Math.round(vDir[0] * 1000),
    Math.round(vDir[1] * 1000),
    Math.round(vDir[2] * 1000),
    Math.round(normal[0] * 1000),
    Math.round(normal[1] * 1000),
    Math.round(normal[2] * 1000),
    seedPatchOverride ?? -1,
  ].join(',');
}

function pointInTri2D(p: Uv, a: Uv, b: Uv, c: Uv, eps = 1e-4): boolean {
  const s1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const s2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
  const s3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
  const hasNeg = s1 < -eps || s2 < -eps || s3 < -eps;
  const hasPos = s1 > eps || s2 > eps || s3 > eps;
  return !(hasNeg && hasPos);
}

function buildChartsFromRoot(
  bodyMesh: BodySurfaceMesh,
  graph: BodyMeshGraph,
  seedPatchId: number,
  rootOriginAtUv0: Vec3,
  rootU: Vec3,
  rootV: Vec3,
): UnfoldedFaceChart[] {
  const seedPatch = graph.patches[seedPatchId]!;
  const seedU = norm(sub(rootU, scale(seedPatch.normal, dot(rootU, seedPatch.normal)))) ?? rootU;
  const seedV0 = norm(cross(seedPatch.normal, seedU)) ?? rootV;
  const alignedSeedV = dot(seedV0, rootV) >= 0 ? seedV0 : scale(seedV0, -1);

  const charts: UnfoldedFaceChart[] = [];
  const visitedPrimary = new Set<number>();

  const projectPatchToChart = (
    patch: PatchData,
    chartWorldOriginAtUv0: Vec3,
    chartU: Vec3,
    chartV: Vec3,
    parentCrease?: {
      segments: Array<[Vec3, Vec3]>;
      neighborNormal: Vec3;
      convex: boolean;
    },
  ): UnfoldedFaceChart => {
    const toUv = (p: Vec3): Uv => {
      const rel = sub(p, chartWorldOriginAtUv0);
      return [dot(rel, chartU), dot(rel, chartV)];
    };
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    const triangles2D: [Uv, Uv, Uv][] = [];
    const edgeCounts = new Map<string, { count: number; a: Uv; b: Uv }>();
    const uvKey = (p: Uv) => `${Math.round(p[0] * 2000)},${Math.round(p[1] * 2000)}`;
    for (const ti of patch.triIndices) {
      const t = graph.tris[ti]!;
      let a = toUv(t.pts[0]);
      let b = toUv(t.pts[1]);
      let c = toUv(t.pts[2]);
      if (polyArea2D([a, b, c]) < 0) {
        const tmp = b;
        b = c;
        c = tmp;
      }
      triangles2D.push([a, b, c]);
      const triEdges: Array<[Uv, Uv]> = [
        [a, b],
        [b, c],
        [c, a],
      ];
      for (const [ea, eb] of triEdges) {
        const ka = uvKey(ea);
        const kb = uvKey(eb);
        const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const prev = edgeCounts.get(k);
        if (prev) prev.count += 1;
        else edgeCounts.set(k, { count: 1, a: ea, b: eb });
      }
      for (const q of [a, b, c]) {
        if (q[0] < minU) minU = q[0];
        if (q[0] > maxU) maxU = q[0];
        if (q[1] < minV) minV = q[1];
        if (q[1] > maxV) maxV = q[1];
      }
    }
    const boundaryEdges2D: Array<[Uv, Uv]> = [];
    for (const entry of edgeCounts.values()) {
      if (entry.count === 1) boundaryEdges2D.push([entry.a, entry.b]);
    }
    const creaseEdges: UnfoldedFaceChart['creaseEdges'] = [];
    if (parentCrease) {
      for (const [a3D, b3D] of parentCrease.segments) {
        creaseEdges.push({
          a2D: toUv(a3D),
          b2D: toUv(b3D),
          a3D,
          b3D,
          neighborNormal: parentCrease.neighborNormal,
          convex: parentCrease.convex,
        });
      }
    }
    return {
      patchId: patch.id,
      chartId: charts.length,
      normal: patch.normal,
      worldOriginAtUv0: chartWorldOriginAtUv0,
      uDir: chartU,
      vDir: chartV,
      triangles2D,
      boundaryEdges2D,
      bbox: { minU, maxU, minV, maxV },
      creaseEdges,
    };
  };

  interface QueueItem {
    parentChart: UnfoldedFaceChart;
    parentPatch: PatchData;
    nbPatchId: number;
    info: {
      edgeA: Vec3;
      edgeB: Vec3;
      segments: Array<[Vec3, Vec3]>;
      convex: boolean;
    };
    sharpDepth: number;
    parentSharpDepth: number;
    cumAngle: number;
    cost: number;
    isSharp: boolean;
    isHorizStep: boolean;
    parentFromHorizontal: boolean;
  }

  const rootChart = projectPatchToChart(seedPatch, rootOriginAtUv0, seedU, alignedSeedV);
  charts.push(rootChart);
  visitedPrimary.add(seedPatchId);

  const sharpCos = 0.85; // > ~31.8° dihedral counts as a sharp face transition; smooth curved strips stay at sharpDepth = 0
  const maxSharpDepth = 4;
  const maxCumAngle = Math.PI * 1.85;
  const maxCharts = 200;

  const chartOverlapsExisting = (cand: UnfoldedFaceChart): boolean => {
    for (const tri of cand.triangles2D) {
      const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
      const cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
      const pt: Uv = [cx, cy];
      for (const existing of charts) {
        if (
          cx < existing.bbox.minU - 1e-2 ||
          cx > existing.bbox.maxU + 1e-2 ||
          cy < existing.bbox.minV - 1e-2 ||
          cy > existing.bbox.maxV + 1e-2
        ) {
          continue;
        }
        for (const et of existing.triangles2D) {
          if (pointInTri2D(pt, et[0], et[1], et[2], -1e-2)) return true;
        }
      }
    }
    return false;
  };

  const queue: QueueItem[] = [];
  const enqueueNeighbors = (
    chart: UnfoldedFaceChart,
    sharpDepth: number,
    cumAngle: number,
    fromHorizontal: boolean,
  ) => {
    const patch = graph.patches[chart.patchId]!;
    for (const [nbPatchId, info] of patch.neighbors.entries()) {
      const nbPatch = graph.patches[nbPatchId]!;
      const cosAng = Math.max(-1, Math.min(1, dot(patch.normal, nbPatch.normal)));
      const turnAng = Math.acos(cosAng);
      const isSharp = cosAng < sharpCos;
      const nextSharpDepth = sharpDepth + (isSharp ? 1 : 0);
      const nextCumAngle = cumAngle + turnAng;
      if (nextSharpDepth > maxSharpDepth || nextCumAngle > maxCumAngle) continue;

      const e = norm(sub(info.edgeB, info.edgeA));
      const dirScore = e ? Math.abs(dot(e, chart.vDir)) - Math.abs(dot(e, chart.uDir)) : 0;
      const isHorizStep = dirScore >= 0;
      // Smooth curved chains (sharpDepth === 0) ALWAYS unfold completely before 90° sharp end-caps!
      const cost = nextSharpDepth * 10 + nextCumAngle + (isHorizStep ? 0 : 0.01);
      queue.push({
        parentChart: chart,
        parentPatch: patch,
        nbPatchId,
        info,
        sharpDepth: nextSharpDepth,
        parentSharpDepth: sharpDepth,
        cumAngle: nextCumAngle,
        cost,
        isSharp,
        isHorizStep,
        parentFromHorizontal: fromHorizontal,
      });
    }
  };

  enqueueNeighbors(rootChart, 0, 0, false);

  while (queue.length > 0 && charts.length < maxCharts) {
    // Pop lowest-cost transition (Dijkstra smooth-first priority)
    let bestIdx = 0;
    for (let i = 1; i < queue.length; i += 1) {
      if (queue[i]!.cost < queue[bestIdx]!.cost) bestIdx = i;
    }
    const item = queue.splice(bestIdx, 1)[0]!;

    const isSecondary = visitedPrimary.has(item.nbPatchId);
    if (
      isSecondary &&
      !(item.isSharp && item.parentSharpDepth === 1 && item.parentFromHorizontal && !item.isHorizStep)
    ) {
      continue;
    }

    const { parentChart: chart, parentPatch: patch, nbPatchId, info } = item;
    const nbPatch = graph.patches[nbPatchId]!;
    const anchor3D = info.edgeA;
    const relAnchor = sub(anchor3D, chart.worldOriginAtUv0);
    const anchorU = dot(relAnchor, chart.uDir);
    const anchorV = dot(relAnchor, chart.vDir);

    const rotU0 = rotateNormalToNormal(chart.uDir, patch.normal, nbPatch.normal);
    const rotV0 = rotateNormalToNormal(chart.vDir, patch.normal, nbPatch.normal);
    const nbU = norm(sub(rotU0, scale(nbPatch.normal, dot(rotU0, nbPatch.normal)))) ?? rotU0;
    const nbV0 = norm(sub(rotV0, scale(nbPatch.normal, dot(rotV0, nbPatch.normal)))) ?? rotV0;
    const nbV = norm(sub(nbV0, scale(nbU, dot(nbV0, nbU)))) ?? nbV0;

    const nbOriginAtUv0 = sub(sub(anchor3D, scale(nbU, anchorU)), scale(nbV, anchorV));

    const cand = projectPatchToChart(nbPatch, nbOriginAtUv0, nbU, nbV, {
      segments: info.segments,
      neighborNormal: patch.normal,
      convex: info.convex,
    });

    if (chartOverlapsExisting(cand)) continue;
    charts.push(cand);
    if (!isSecondary) {
      visitedPrimary.add(nbPatchId);
      const nextFromHoriz =
        item.parentSharpDepth === 0 && item.isSharp ? item.isHorizStep : item.parentFromHorizontal;
      enqueueNeighbors(cand, item.sharpDepth, item.cumAngle, nextFromHoriz);
    }
  }

  void bodyMesh;
  return charts;
}

/**
 * Unfold the body's planar face patches outward from `(origin, uDir, vDir, normal)` via BFS
 * across shared edges so every reachable face has a rigid 2D UV chart + 3D transform.
 *
 * When `anchorUv` is provided (e.g. the center of the placed text), re-roots the BFS on the
 * face patch containing `anchorUv` while preserving the EXACT `(u, v)` coordinate system so
 * text dragged onto an adjacent face (such as Top) wraps naturally across all 4 of that face's
 * edges without teleporting around 3-way corners.
 */
export function buildUnfoldedFaceCharts(
  bodyMesh: BodySurfaceMesh,
  origin: Vec3,
  uDir: Vec3,
  vDir: Vec3,
  normal: Vec3,
  anchorUv?: Uv | null,
): UnfoldedFaceChart[] {
  const graph = getBodyMeshGraph(bodyMesh);
  if (graph.tris.length === 0 || graph.patches.length === 0) return [];

  let bucket = chartCache.get(bodyMesh);
  if (!bucket) {
    bucket = { entries: new Map() };
    chartCache.set(bodyMesh, bucket);
  }

  const baseKey = frameCacheKey(origin, uDir, vDir, normal);
  let baseCharts = bucket.entries.get(baseKey);
  if (!baseCharts) {
    const seedTriIdx = findSeedTriangle(graph, origin, normal);
    if (seedTriIdx < 0) return [];
    const seedPatchId = graph.tris[seedTriIdx]!.patchId;
    const seedOrigin = projectPointOntoTriPlane(origin, graph.tris[seedTriIdx]!);
    baseCharts = buildChartsFromRoot(bodyMesh, graph, seedPatchId, seedOrigin, uDir, vDir);
    if (bucket.entries.size > 64) bucket.entries.clear();
    bucket.entries.set(baseKey, baseCharts);
  }

  if (!anchorUv || baseCharts.length <= 1) return baseCharts;

  // Locate which unfolded chart holds `anchorUv`. If it is already the root chart, return immediately!
  let anchorChart: UnfoldedFaceChart | null = null;
  for (const c of baseCharts) {
    if (
      anchorUv[0] < c.bbox.minU - 1e-3 ||
      anchorUv[0] > c.bbox.maxU + 1e-3 ||
      anchorUv[1] < c.bbox.minV - 1e-3 ||
      anchorUv[1] > c.bbox.maxV + 1e-3
    ) {
      continue;
    }
    if (c.triangles2D.some((t) => pointInTri2D(anchorUv, t[0], t[1], t[2], 1e-3))) {
      anchorChart = c;
      break;
    }
  }
  if (!anchorChart || anchorChart.chartId === 0) return baseCharts;

  const rerootKey = frameCacheKey(origin, uDir, vDir, normal, anchorChart.patchId);
  let rerooted = bucket.entries.get(rerootKey);
  if (!rerooted) {
    rerooted = buildChartsFromRoot(
      bodyMesh,
      graph,
      anchorChart.patchId,
      anchorChart.worldOriginAtUv0,
      anchorChart.uDir,
      anchorChart.vDir,
    );
    if (bucket.entries.size > 64) bucket.entries.clear();
    bucket.entries.set(rerootKey, rerooted);
  }
  return rerooted;
}

/**
 * Map an unfolded `(u, v)` coordinate onto `bodyMesh` using the unfolded face charts first
 * (so the dashed bounding box and handles match wrapped letters 1-to-1), falling back to
 * geodesic walking for points outside all unfolded charts.
 */
export function unfoldedUvToBodySurface(
  bodyMesh: BodySurfaceMesh,
  origin: Vec3,
  uDir: Vec3,
  vDir: Vec3,
  normal: Vec3,
  u: number,
  v: number,
  anchorUv?: Uv | null,
): { point: Vec3; normal: Vec3; uDir: Vec3; vDir: Vec3 } {
  // Smooth geodesic path first: on cylinders, arches, spheres, and doubly-curved compound fillets
  // (where no sharp > 35° crease is crossed), Phong-smoothed geodesic walking is tear-free and C¹ continuous!
  const smoothWalk = walkBodySurfaceSmooth(bodyMesh, origin, uDir, vDir, normal, u, v, anchorUv);
  if (!smoothWalk.crossedSharp && !smoothWalk.hitOpenBoundary) {
    return {
      point: smoothWalk.point,
      normal: smoothWalk.normal,
      uDir: smoothWalk.uDir,
      vDir: smoothWalk.vDir,
    };
  }

  const charts = buildUnfoldedFaceCharts(bodyMesh, origin, uDir, vDir, normal, anchorUv);
  const pt: Uv = [u, v];
  for (const chart of charts) {
    if (
      u < chart.bbox.minU - 1e-3 ||
      u > chart.bbox.maxU + 1e-3 ||
      v < chart.bbox.minV - 1e-3 ||
      v > chart.bbox.maxV + 1e-3
    ) {
      continue;
    }
    for (const tri of chart.triangles2D) {
      if (pointInTri2D(pt, tri[0], tri[1], tri[2], 1e-3)) {
        return {
          point: chartUvToWorld(chart, pt),
          normal: chart.normal,
          uDir: chart.uDir,
          vDir: chart.vDir,
        };
      }
    }
  }
  return walkBodySurface(bodyMesh, origin, uDir, vDir, normal, u, v);
}

/**
 * Convert a 3D world point on ANY face of `bodyMesh` into unfolded `(u, v)` coordinates,
 * picking the unfolded chart closest to `refUv` when multiple wraps touch the same face.
 */
export function worldToBodyUv(
  bodyMesh: BodySurfaceMesh,
  origin: Vec3,
  uDir: Vec3,
  vDir: Vec3,
  normal: Vec3,
  worldPt: Vec3,
  hitNormal?: Vec3 | null,
  refUv?: Uv,
): Uv {
  const charts = buildUnfoldedFaceCharts(bodyMesh, origin, uDir, vDir, normal);
  if (charts.length === 0) {
    const rel = sub(worldPt, origin);
    return [dot(rel, uDir), dot(rel, vDir)];
  }

  let bestUv: Uv | null = null;
  let bestScore = Infinity;

  for (const chart of charts) {
    if (hitNormal && dot(chart.normal, hitNormal) < 0.7) continue;
    const rel = sub(worldPt, chart.worldOriginAtUv0);
    const planeDist = Math.abs(dot(rel, chart.normal));
    if (planeDist > 0.5) continue;
    const u = dot(rel, chart.uDir);
    const v = dot(rel, chart.vDir);
    if (
      u < chart.bbox.minU - 0.5 ||
      u > chart.bbox.maxU + 0.5 ||
      v < chart.bbox.minV - 0.5 ||
      v > chart.bbox.maxV + 0.5
    ) {
      continue;
    }
    const inside = chart.triangles2D.some((t) => pointInTri2D([u, v], t[0], t[1], t[2], 0.15));
    if (!inside) continue;
    const refDist = refUv ? Math.hypot(u - refUv[0], v - refUv[1]) : Math.hypot(u, v);
    const score = planeDist * 10 + refDist;
    if (score < bestScore) {
      bestScore = score;
      bestUv = [u, v];
    }
  }

  if (bestUv) return bestUv;
  const rel = sub(worldPt, origin);
  return [dot(rel, uDir), dot(rel, vDir)];
}

/**
 * Check whether every 2D point in `rings` stays strictly inside the seed face (chart 0).
 * When true, single-face flat extrusion is already 100% exact with zero multi-face splitting.
 */
export function ringsStayOnSeedChart(
  charts: readonly UnfoldedFaceChart[],
  rings: readonly Uv[][],
): boolean {
  const seed = charts[0];
  if (!seed) return true;
  for (const ring of rings) {
    for (const pt of ring) {
      if (
        pt[0] < seed.bbox.minU - 1e-3 ||
        pt[0] > seed.bbox.maxU + 1e-3 ||
        pt[1] < seed.bbox.minV - 1e-3 ||
        pt[1] > seed.bbox.maxV + 1e-3
      ) {
        return false;
      }
      if (!seed.triangles2D.some((t) => pointInTri2D(pt, t[0], t[1], t[2], 1e-3))) {
        return false;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Exact 2D Convex Triangle-to-Triangle Clipping (for Multi-Face Text Pieces)
// ---------------------------------------------------------------------------

function clipPolyAgainstDirectedEdge(poly: Uv[], a: Uv, b: Uv): Uv[] {
  if (poly.length < 3) return [];
  const ex = b[0] - a[0];
  const ey = b[1] - a[1];
  const evalSide = (p: Uv) => ex * (p[1] - a[1]) - ey * (p[0] - a[0]);
  const out: Uv[] = [];
  let prev = poly[poly.length - 1]!;
  let prevVal = evalSide(prev);
  for (let i = 0; i < poly.length; i += 1) {
    const curr = poly[i]!;
    const currVal = evalSide(curr);
    const prevIn = prevVal >= -1e-9;
    const currIn = currVal >= -1e-9;
    if (prevIn && currIn) {
      out.push(curr);
    } else if (prevIn && !currIn) {
      const denom = prevVal - currVal;
      if (Math.abs(denom) > 1e-14) {
        const t = prevVal / denom;
        out.push([prev[0] + (curr[0] - prev[0]) * t, prev[1] + (curr[1] - prev[1]) * t]);
      }
    } else if (!prevIn && currIn) {
      const denom = prevVal - currVal;
      if (Math.abs(denom) > 1e-14) {
        const t = prevVal / denom;
        out.push([prev[0] + (curr[0] - prev[0]) * t, prev[1] + (curr[1] - prev[1]) * t]);
      }
      out.push(curr);
    }
    prev = curr;
    prevVal = currVal;
  }
  return out;
}

/** Clip an arbitrary 2D convex polygon (e.g. a triangulated glyph triangle) against a 2D face triangle. */
export function clipPolyToTriangle2D(poly: Uv[], tri: [Uv, Uv, Uv]): Uv[] {
  const [a, b, c] = tri;
  const area2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area2) < 1e-12) return [];
  const ccw: [Uv, Uv, Uv] = area2 > 0 ? [a, b, c] : [a, c, b];
  let cur = clipPolyAgainstDirectedEdge(poly, ccw[0], ccw[1]);
  if (cur.length < 3) return [];
  cur = clipPolyAgainstDirectedEdge(cur, ccw[1], ccw[2]);
  if (cur.length < 3) return [];
  cur = clipPolyAgainstDirectedEdge(cur, ccw[2], ccw[0]);
  return cur.length >= 3 ? cur : [];
}

/** Signed area of a 2D polygon (positive = CCW). */
export function polyArea2D(poly: readonly Uv[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s * 0.5;
}

/** Map a 2D UV coordinate on a specific unfolded chart directly to 3D world space. */
export function chartUvToWorld(chart: UnfoldedFaceChart, uv: Uv): Vec3 {
  return add(chart.worldOriginAtUv0, add(scale(chart.uDir, uv[0]), scale(chart.vDir, uv[1])));
}

/**
 * Intersect a 2D triangle (from a triangulated glyph) with a crease segment `[a2D, b2D]`
 * and return the 1D overlap interval `[t0, t1]` along `a2D -> b2D` (`0 <= t0 < t1 <= 1`),
 * or `null` if the glyph triangle does not touch the crease segment.
 */
export function clipSegmentToTriangle2D(
  a2D: Uv,
  b2D: Uv,
  tri: [Uv, Uv, Uv],
): [number, number] | null {
  const [p0, p1, p2] = tri;
  const area2 = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
  if (Math.abs(area2) < 1e-12) return null;
  const ccw: [Uv, Uv, Uv] = area2 > 0 ? [p0, p1, p2] : [p0, p2, p1];

  const dx = b2D[0] - a2D[0];
  const dy = b2D[1] - a2D[1];
  let tMin = 0;
  let tMax = 1;

  const edges: [Uv, Uv][] = [
    [ccw[0], ccw[1]],
    [ccw[1], ccw[2]],
    [ccw[2], ccw[0]],
  ];
  for (const [ea, eb] of edges) {
    const ex = eb[0] - ea[0];
    const ey = eb[1] - ea[1];
    // Inside half-plane: ex * (y - ea.y) - ey * (x - ea.x) >= 0
    const f0 = ex * (a2D[1] - ea[1]) - ey * (a2D[0] - ea[0]);
    const df = ex * dy - ey * dx;
    if (Math.abs(df) < 1e-12) {
      if (f0 < -1e-6) return null;
      continue;
    }
    const tHit = -f0 / df;
    if (df > 0) {
      if (tHit > tMin) tMin = tHit;
    } else {
      if (tHit < tMax) tMax = tHit;
    }
    if (tMin > tMax + 1e-6) return null;
  }
  return tMax - tMin > 1e-4 ? [tMin, tMax] : null;
}

/** Merge overlapping 1D intervals `[t0, t1]` into disjoint sorted intervals. */
export function mergeIntervals1D(intervals: Array<[number, number]>): Array<[number, number]> {
  if (intervals.length <= 1) return intervals;
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [sorted[0]!];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = merged[merged.length - 1]!;
    const cur = sorted[i]!;
    if (cur[0] <= prev[1] + 1e-4) {
      if (cur[1] > prev[1]) prev[1] = cur[1];
    } else {
      merged.push([cur[0], cur[1]]);
    }
  }
  return merged;
}

/**
 * Raycast `rayOrigin + t * rayDir` against ALL triangles of a `BodySurfaceMesh`,
 * preferring front-facing hits nearest to `preferPoint`.
 */
export function raycastBodySurfaceMesh(
  bodyMesh: BodySurfaceMesh,
  rayOrigin: Vec3,
  rayDir: Vec3,
  preferPoint: Vec3,
  fallbackNormal: Vec3,
): { point: Vec3; normal: Vec3 } | null {
  const dir = norm(rayDir);
  if (!dir) return null;
  const towardViewer = scale(dir, -1);
  const { positions, normals, indices } = bodyMesh;
  let bestPt: Vec3 | null = null;
  let bestNorm: Vec3 = fallbackNormal;
  let bestFront = false;
  let bestD2 = Infinity;

  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = indices[i]! * 3;
    const i1 = indices[i + 1]! * 3;
    const i2 = indices[i + 2]! * 3;
    const v0: Vec3 = [positions[i0]!, positions[i0 + 1]!, positions[i0 + 2]!];
    const v1: Vec3 = [positions[i1]!, positions[i1 + 1]!, positions[i1 + 2]!];
    const v2: Vec3 = [positions[i2]!, positions[i2 + 1]!, positions[i2 + 2]!];
    const e1 = sub(v1, v0);
    const e2 = sub(v2, v0);
    const pvec = cross(dir, e2);
    const det = dot(e1, pvec);
    if (Math.abs(det) < 1e-10) continue;
    const invDet = 1 / det;
    const tvec = sub(rayOrigin, v0);
    const bu = dot(tvec, pvec) * invDet;
    if (bu < -1e-4 || bu > 1 + 1e-4) continue;
    const qvec = cross(tvec, e1);
    const bv = dot(dir, qvec) * invDet;
    if (bv < -1e-4 || bu + bv > 1 + 1e-4) continue;
    const t = dot(e2, qvec) * invDet;
    const pt = add(rayOrigin, scale(dir, t));
    const bw = 1 - bu - bv;
    let nHit: Vec3 | null = null;
    if (i0 + 2 < normals.length && i1 + 2 < normals.length && i2 + 2 < normals.length) {
      const n0: Vec3 = [normals[i0]!, normals[i0 + 1]!, normals[i0 + 2]!];
      const n1: Vec3 = [normals[i1]!, normals[i1 + 1]!, normals[i1 + 2]!];
      const n2: Vec3 = [normals[i2]!, normals[i2 + 1]!, normals[i2 + 2]!];
      nHit = norm(add(scale(n0, bw), add(scale(n1, bu), scale(n2, bv))));
    }
    const triN = nHit ?? norm(cross(e1, e2)) ?? fallbackNormal;
    const isFront = dot(triN, towardViewer) >= 0;
    const d = sub(pt, preferPoint);
    const d2 = dot(d, d);
    if (!bestPt || (isFront && !bestFront) || (isFront === bestFront && d2 < bestD2)) {
      bestPt = pt;
      bestNorm = triN;
      bestFront = isFront;
      bestD2 = d2;
    }
  }
  return bestPt ? { point: bestPt, normal: bestNorm } : null;
}

/** Combine all face meshes of a `TessellatedSolid`-like object into a single `BodySurfaceMesh`. */
export function buildBodySurfaceMeshFromFaces(
  faces: readonly {
    positions: ArrayLike<number>;
    normals: ArrayLike<number>;
    indices: ArrayLike<number>;
  }[],
): BodySurfaceMesh | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let vertOffset = 0;

  for (const face of faces) {
    const pos = face.positions;
    const nrm = face.normals;
    const idx = face.indices;
    const count = Math.floor(pos.length / 3);
    if (count < 3 || idx.length < 3) continue;
    for (let i = 0; i < count * 3; i += 1) {
      positions.push(pos[i]!);
      normals.push(i < nrm.length ? nrm[i]! : 0);
    }
    for (let i = 0; i < idx.length; i += 1) {
      indices.push(idx[i]! + vertOffset);
    }
    vertOffset += count;
  }

  if (indices.length < 3) return null;
  return { positions, normals, indices };
}
