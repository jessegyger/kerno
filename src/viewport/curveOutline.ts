/**
 * Outlines of curved faces on the edge display path.
 * A sharp edge is already a line. A fillet, chamfer, circle, or other curve
 * also draws where it meets the flat faces, and along the curve where the
 * surface turns away from the viewer.
 */
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { drawnModelEdge } from '../kernel/adapter';
import { themeColor } from '../ui/theme';
import { injectEdgeDepthPull, MODEL_EDGE_DEPTH_BIAS } from './faceStyle';
import { injectSphereCutLineMask } from './cutMask';

export interface OutlineFace {
  geomType: string;
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  /** Analytical outward vertex normals from the B-Rep kernel (used to distinguish convex vs concave curved faces). */
  normals?: ArrayLike<number>;
}

export interface OutlineEdge {
  points: ArrayLike<number>;
  isSeam?: boolean;
  isSmooth?: boolean;
  isFilletTangent?: boolean;
  boundsCurve?: boolean;
}

interface CachedSilhouetteTopo {
  triCount: number;
  normals: Float32Array;
  centroids: Float32Array;
  /** Packed [vertA, vertB, tri0, tri1] for every convex interior mesh edge shared by 2 triangles. */
  interiorEdges: Int32Array;
}

const silhouetteTopoCache = new WeakMap<ArrayLike<number>, CachedSilhouetteTopo>();

function getSilhouetteTopo(face: OutlineFace): CachedSilhouetteTopo | null {
  const cached = silhouetteTopoCache.get(face.indices);
  const triCount = Math.floor(face.indices.length / 3);
  if (cached && cached.triCount === triCount) return cached;
  if (triCount < 1 || face.positions.length < 9) return null;

  const normals = new Float32Array(triCount * 3);
  const centroids = new Float32Array(triCount * 3);
  const edgeMap = new Map<string, number>();
  // Packed [vertA, vertB, tri0, tri1, oppVert1]
  const rawEdges: number[] = [];

  for (let tri = 0; tri < triCount; tri += 1) {
    const i0 = face.indices[tri * 3]!;
    const i1 = face.indices[tri * 3 + 1]!;
    const i2 = face.indices[tri * 3 + 2]!;
    const ax = face.positions[i0 * 3]!;
    const ay = face.positions[i0 * 3 + 1]!;
    const az = face.positions[i0 * 3 + 2]!;
    const bx = face.positions[i1 * 3]!;
    const by = face.positions[i1 * 3 + 1]!;
    const bz = face.positions[i1 * 3 + 2]!;
    const cx = face.positions[i2 * 3]!;
    const cy = face.positions[i2 * 3 + 1]!;
    const cz = face.positions[i2 * 3 + 2]!;
    centroids[tri * 3] = (ax + bx + cx) / 3;
    centroids[tri * 3 + 1] = (ay + by + cy) / 3;
    centroids[tri * 3 + 2] = (az + bz + cz) / 3;
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-12) {
      let ux = nx / nLen;
      let uy = ny / nLen;
      let uz = nz / nLen;
      if (face.normals && face.normals.length > Math.max(i0, i1, i2) * 3 + 2) {
        const vnx = face.normals[i0 * 3]! + face.normals[i1 * 3]! + face.normals[i2 * 3]!;
        const vny = face.normals[i0 * 3 + 1]! + face.normals[i1 * 3 + 1]! + face.normals[i2 * 3 + 1]!;
        const vnz = face.normals[i0 * 3 + 2]! + face.normals[i1 * 3 + 2]! + face.normals[i2 * 3 + 2]!;
        if (ux * vnx + uy * vny + uz * vnz < 0) {
          ux = -ux;
          uy = -uy;
          uz = -uz;
        }
      }
      normals[tri * 3] = ux;
      normals[tri * 3 + 1] = uy;
      normals[tri * 3 + 2] = uz;
    }

    const triples: [number, number, number][] = [
      [i0, i1, i2],
      [i1, i2, i0],
      [i2, i0, i1],
    ];
    for (const [a, b, opp] of triples) {
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const existing = edgeMap.get(key);
      if (existing === undefined) {
        edgeMap.set(key, rawEdges.length);
        rawEdges.push(a, b, tri, -1, -1);
      } else if (rawEdges[existing + 3] === -1) {
        rawEdges[existing + 3] = tri;
        rawEdges[existing + 4] = opp;
      } else {
        rawEdges[existing + 3] = -2; // >2 faces share edge; ignore
      }
    }
  }

  const hasOutwardNormals = Boolean(face.normals && face.normals.length >= face.positions.length);
  const interior: number[] = [];
  for (let i = 0; i < rawEdges.length; i += 5) {
    const tri1 = rawEdges[i + 3]!;
    if (tri1 < 0) continue;
    const vertA = rawEdges[i]!;
    const vertB = rawEdges[i + 1]!;
    const tri0 = rawEdges[i + 2]!;
    const opp1 = rawEdges[i + 4]!;
    // When outward kernel normals are available, only convex ridge edges (where tri1 bends behind
    // tri0's outward normal) can form a true silhouette. Concave valley edges (inside a concave
    // fillet or bore) never form a visible silhouette and otherwise draw phantom moving lines.
    if (hasOutwardNormals) {
      const n0x = normals[tri0 * 3]!;
      const n0y = normals[tri0 * 3 + 1]!;
      const n0z = normals[tri0 * 3 + 2]!;
      const ax = face.positions[vertA * 3]!;
      const ay = face.positions[vertA * 3 + 1]!;
      const az = face.positions[vertA * 3 + 2]!;
      const ox = face.positions[opp1 * 3]!;
      const oy = face.positions[opp1 * 3 + 1]!;
      const oz = face.positions[opp1 * 3 + 2]!;
      if ((ox - ax) * n0x + (oy - ay) * n0y + (oz - az) * n0z >= -1e-6) continue;
    }
    interior.push(vertA, vertB, tri0, tri1);
  }
  const built: CachedSilhouetteTopo = {
    triCount,
    normals,
    centroids,
    interiorEdges: new Int32Array(interior),
  };
  silhouetteTopoCache.set(face.indices, built);
  return built;
}

/**
 * Smooth apparent-contour silhouette using analytical vertex normals (`N · V = 0` Marching
 * Triangles) filtered by positive radial curvature (`∇_T(N · V) · V > 0`).
 *
 * Unlike discrete mesh-edge silhouettes (`front[tri0] !== front[tri1]`), every triangle emits at
 * most one interpolated segment — mathematically preventing branching crow's-foot whiskers on
 * saddle-shaped concave tori/fillets while keeping phantom silhouettes off concave inner fillets.
 */
function smoothContourSilhouette(
  face: OutlineFace,
  towardViewer: readonly [number, number, number],
  cameraPosition?: readonly [number, number, number],
): number[][] {
  const pos = face.positions;
  const vNorms = face.normals;
  const idx = face.indices;
  const vertCount = Math.floor(pos.length / 3);
  const triCount = Math.floor(idx.length / 3);
  if (!vNorms || vNorms.length < vertCount * 3 || triCount < 1) return [];

  const viewLen = Math.hypot(towardViewer[0], towardViewer[1], towardViewer[2]) || 1;
  const vdx = towardViewer[0] / viewLen;
  const vdy = towardViewer[1] / viewLen;
  const vdz = towardViewer[2] / viewLen;

  const dVals = new Float32Array(vertCount);
  if (cameraPosition) {
    const px = cameraPosition[0];
    const py = cameraPosition[1];
    const pz = cameraPosition[2];
    for (let v = 0; v < vertCount; v += 1) {
      const vx = px - pos[v * 3]!;
      const vy = py - pos[v * 3 + 1]!;
      const vz = pz - pos[v * 3 + 2]!;
      const vl = Math.hypot(vx, vy, vz) || 1;
      const dot = (vNorms[v * 3]! * vx + vNorms[v * 3 + 1]! * vy + vNorms[v * 3 + 2]! * vz) / vl;
      dVals[v] = dot === 0 ? 1e-12 : dot;
    }
  } else {
    for (let v = 0; v < vertCount; v += 1) {
      const dot = vNorms[v * 3]! * vdx + vNorms[v * 3 + 1]! * vdy + vNorms[v * 3 + 2]! * vdz;
      dVals[v] = dot === 0 ? 1e-12 : dot;
    }
  }

  const segCoords: number[] = [];
  for (let tri = 0; tri < triCount; tri += 1) {
    const i0 = idx[tri * 3]!;
    const i1 = idx[tri * 3 + 1]!;
    const i2 = idx[tri * 3 + 2]!;
    const d0 = dVals[i0]!;
    const d1 = dVals[i1]!;
    const d2 = dVals[i2]!;
    const p0 = d0 > 0 ? 1 : 0;
    const p1 = d1 > 0 ? 1 : 0;
    const p2 = d2 > 0 ? 1 : 0;
    const posCount = p0 + p1 + p2;
    if (posCount === 0 || posCount === 3) continue;

    const x0 = pos[i0 * 3]!, y0 = pos[i0 * 3 + 1]!, z0 = pos[i0 * 3 + 2]!;
    const x1 = pos[i1 * 3]!, y1 = pos[i1 * 3 + 1]!, z1 = pos[i1 * 3 + 2]!;
    const x2 = pos[i2 * 3]!, y2 = pos[i2 * 3 + 1]!, z2 = pos[i2 * 3 + 2]!;

    // Compute exact surface gradient ∇_T d inside the triangle (invariant to triangle aspect ratio)
    // and keep only convex silhouettes where radial curvature κ_r = ∇_T d · V > 0.
    const e10x = x1 - x0, e10y = y1 - y0, e10z = z1 - z0;
    const e20x = x2 - x0, e20y = y2 - y0, e20z = z2 - z0;
    const nx = e10y * e20z - e10z * e20y;
    const ny = e10z * e20x - e10x * e20z;
    const nz = e10x * e20y - e10y * e20x;
    const twoA = Math.hypot(nx, ny, nz);
    if (twoA < 1e-10) continue;
    const ux = nx / twoA, uy = ny / twoA, uz = nz / twoA;

    const e21x = x2 - x1, e21y = y2 - y1, e21z = z2 - z1;
    const e02x = x0 - x2, e02y = y0 - y2, e02z = z0 - z2;
    const gx =
      (d0 * (uy * e21z - uz * e21y) + d1 * (uy * e02z - uz * e02y) + d2 * (uy * e10z - uz * e10y)) / twoA;
    const gy =
      (d0 * (uz * e21x - ux * e21z) + d1 * (uz * e02x - ux * e02z) + d2 * (uz * e10x - ux * e10z)) / twoA;
    const gz =
      (d0 * (ux * e21y - uy * e21x) + d1 * (ux * e02y - uy * e02x) + d2 * (ux * e10y - uy * e10x)) / twoA;

    let tvx = vdx, tvy = vdy, tvz = vdz;
    if (cameraPosition) {
      const cx = (x0 + x1 + x2) / 3;
      const cy = (y0 + y1 + y2) / 3;
      const cz = (z0 + z1 + z2) / 3;
      const rx = cameraPosition[0] - cx;
      const ry = cameraPosition[1] - cy;
      const rz = cameraPosition[2] - cz;
      const rl = Math.hypot(rx, ry, rz) || 1;
      tvx = rx / rl;
      tvy = ry / rl;
      tvz = rz / rl;
    }
    if (gx * tvx + gy * tvy + gz * tvz <= 1e-5) continue;

    // Pick the unique lone vertex `a` whose sign differs from `(b, c)`.
    let ax: number, ay: number, az: number, da: number;
    let bx: number, by: number, bz: number, db: number;
    let cx2: number, cy2: number, cz2: number, dc: number;
    if (p0 !== p1 && p0 !== p2) {
      ax = x0; ay = y0; az = z0; da = d0;
      bx = x1; by = y1; bz = z1; db = d1;
      cx2 = x2; cy2 = y2; cz2 = z2; dc = d2;
    } else if (p1 !== p0 && p1 !== p2) {
      ax = x1; ay = y1; az = z1; da = d1;
      bx = x2; by = y2; bz = z2; db = d2;
      cx2 = x0; cy2 = y0; cz2 = z0; dc = d0;
    } else {
      ax = x2; ay = y2; az = z2; da = d2;
      bx = x0; by = y0; bz = z0; db = d0;
      cx2 = x1; cy2 = y1; cz2 = z1; dc = d1;
    }
    const tab = da / (da - db);
    const tac = da / (da - dc);
    const px0 = ax + (bx - ax) * tab;
    const py0 = ay + (by - ay) * tab;
    const pz0 = az + (bz - az) * tab;
    const px1 = ax + (cx2 - ax) * tac;
    const py1 = ay + (cy2 - ay) * tac;
    const pz1 = az + (cz2 - az) * tac;
    if (Math.hypot(px1 - px0, py1 - py0, pz1 - pz0) < 1e-6) continue;
    segCoords.push(px0, py0, pz0, px1, py1, pz1);
  }
  if (segCoords.length === 0) return [];
  return chainCoordSegments(segCoords);
}

/** Connected lines where a curved face turns away from the viewer. Planes have none. */
export function curveSilhouette(
  face: OutlineFace,
  towardViewer: readonly [number, number, number],
  cameraPosition?: readonly [number, number, number],
): number[][] {
  if (face.geomType === 'plane') return [];
  if (face.normals && face.normals.length >= face.positions.length && face.positions.length >= 9) {
    return smoothContourSilhouette(face, towardViewer, cameraPosition);
  }
  const topo = getSilhouetteTopo(face);
  if (!topo || topo.interiorEdges.length === 0) return [];
  const front = new Uint8Array(topo.triCount);
  const n = topo.normals;
  if (cameraPosition) {
    const px = cameraPosition[0];
    const py = cameraPosition[1];
    const pz = cameraPosition[2];
    const c = topo.centroids;
    for (let tri = 0; tri < topo.triCount; tri += 1) {
      const nx = n[tri * 3]!;
      const ny = n[tri * 3 + 1]!;
      const nz = n[tri * 3 + 2]!;
      const vx = px - c[tri * 3]!;
      const vy = py - c[tri * 3 + 1]!;
      const vz = pz - c[tri * 3 + 2]!;
      front[tri] = (nx === 0 && ny === 0 && nz === 0) || nx * vx + ny * vy + nz * vz >= 0 ? 1 : 0;
    }
  } else {
    const viewLen = Math.hypot(towardViewer[0], towardViewer[1], towardViewer[2]) || 1;
    const dx = towardViewer[0] / viewLen;
    const dy = towardViewer[1] / viewLen;
    const dz = towardViewer[2] / viewLen;
    for (let tri = 0; tri < topo.triCount; tri += 1) {
      const nx = n[tri * 3]!;
      const ny = n[tri * 3 + 1]!;
      const nz = n[tri * 3 + 2]!;
      front[tri] = (nx === 0 && ny === 0 && nz === 0) || nx * dx + ny * dy + nz * dz >= 0 ? 1 : 0;
    }
  }

  const segments: [number, number][] = [];
  const edges = topo.interiorEdges;
  for (let i = 0; i < edges.length; i += 4) {
    if (front[edges[i + 2]!] !== front[edges[i + 3]!]) {
      segments.push([edges[i]!, edges[i + 1]!]);
    }
  }
  if (segments.length === 0) return [];
  return chainSegments(segments, face.positions);
}

/** Model edges that are drawn, plus the silhouette along each curved face. */
export function edgeDisplayPolylines(
  solid: { edges: OutlineEdge[]; faces: OutlineFace[] },
  towardViewer: readonly [number, number, number],
): number[][] {
  const lines: number[][] = [];
  for (const edge of solid.edges) {
    if (edge.points.length < 6 || !drawnModelEdge(edge)) continue;
    lines.push(Array.from(edge.points));
  }
  for (const face of solid.faces) {
    for (const line of curveSilhouette(face, towardViewer)) lines.push(line);
  }
  return lines;
}

export function syncCurveOutlines(
  group: THREE.Group,
  solids: { bodyId: string; faces: OutlineFace[] }[],
  towardViewer: readonly [number, number, number],
  resolution: THREE.Vector2,
  hidden: (bodyId: string) => boolean,
  clipLine?: (bodyId: string, points: number[]) => number[][],
  cameraPosition?: readonly [number, number, number],
) {
  while (group.children.length) {
    const child = group.children[0] as Line2;
    group.remove(child);
    child.geometry.dispose();
    (child.material as LineMaterial).dispose();
  }
  for (const solid of solids) {
    if (hidden(solid.bodyId)) continue;
    for (let fi = 0; fi < solid.faces.length; fi += 1) {
      const face = solid.faces[fi];
      for (const line of curveSilhouette(face, towardViewer, cameraPosition)) {
        const clipped = clipLine ? clipLine(solid.bodyId, line) : [line];
        for (const seg of clipped) {
          addOutline(group, seg, resolution, solid.bodyId, fi);
        }
      }
    }
  }
}

function addOutline(
  group: THREE.Group,
  points: number[],
  resolution: THREE.Vector2,
  bodyId: string,
  faceIndex: number,
) {
  if (points.length < 6) return;
  const geo = new LineGeometry();
  geo.setPositions(points);
  const mat = new LineMaterial({
    color: themeColor('solid-edge') || '#4a463e',
    linewidth: 2.25,
    depthTest: true,
    depthWrite: false,
    transparent: false,
    toneMapped: false,
    resolution,
    polygonOffset: true,
    ...MODEL_EDGE_DEPTH_BIAS,
  });
  mat.customProgramCacheKey = () => 'gcad-edge-sphere-cut-v5-curved';
  mat.onBeforeCompile = (shader) => {
    injectSphereCutLineMask(shader);
    injectEdgeDepthPull(shader, { curved: true });
  };
  const line = new Line2(geo, mat);
  line.userData = { bodyId, faceIndex };
  line.frustumCulled = false;
  line.renderOrder = 5;
  line.computeLineDistances();
  group.add(line);
}

function chainCoordSegments(segCoords: readonly number[]): number[][] {
  const idOf = new Map<string, number>();
  const xyz: [number, number, number][] = [];
  const node = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * 1e3)}:${Math.round(y * 1e3)}:${Math.round(z * 1e3)}`;
    const existing = idOf.get(key);
    if (existing != null) return existing;
    const id = xyz.length;
    idOf.set(key, id);
    xyz.push([x, y, z]);
    return id;
  };
  const adj = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    if (a === b) return;
    const list = adj.get(a) ?? [];
    if (!list.includes(b)) list.push(b);
    adj.set(a, list);
  };
  for (let i = 0; i + 5 < segCoords.length; i += 6) {
    const a = node(segCoords[i]!, segCoords[i + 1]!, segCoords[i + 2]!);
    const b = node(segCoords[i + 3]!, segCoords[i + 4]!, segCoords[i + 5]!);
    link(a, b);
    link(b, a);
  }
  const used = new Set<string>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const polylines: number[][] = [];
  const endpoints = [...adj.keys()].filter((id) => (adj.get(id)?.length ?? 0) !== 2);
  const seeds = endpoints.length > 0 ? endpoints : [...adj.keys()];
  for (const seed of seeds) {
    for (const first of adj.get(seed) ?? []) {
      if (used.has(edgeKey(seed, first))) continue;
      const seq = [seed, first];
      used.add(edgeKey(seed, first));
      let cur = first;
      while (cur !== seed) {
        const next = (adj.get(cur) ?? []).find((item) => !used.has(edgeKey(cur, item)));
        if (next == null) break;
        used.add(edgeKey(cur, next));
        seq.push(next);
        cur = next;
      }
      if (seq.length < 2) continue;
      const flat: number[] = [];
      for (const id of seq) flat.push(xyz[id]![0], xyz[id]![1], xyz[id]![2]);
      let length = 0;
      for (let i = 3; i + 2 < flat.length; i += 3) {
        length += Math.hypot(flat[i]! - flat[i - 3]!, flat[i + 1]! - flat[i - 2]!, flat[i + 2]! - flat[i - 1]!);
      }
      if (length < 0.4 || (seq.length === 2 && length < 0.8)) continue;
      polylines.push(flat);
    }
  }
  return polylines;
}

function chainSegments(segments: [number, number][], positions: ArrayLike<number>): number[][] {
  const idOf = new Map<string, number>();
  const xyz: [number, number, number][] = [];
  const node = (index: number) => {
    const x = positions[index * 3];
    const y = positions[index * 3 + 1];
    const z = positions[index * 3 + 2];
    const key = `${Math.round(x * 1e4)}:${Math.round(y * 1e4)}:${Math.round(z * 1e4)}`;
    const existing = idOf.get(key);
    if (existing != null) return existing;
    const id = xyz.length;
    idOf.set(key, id);
    xyz.push([x, y, z]);
    return id;
  };
  const adj = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    if (a === b) return;
    const list = adj.get(a) ?? [];
    if (!list.includes(b)) list.push(b);
    adj.set(a, list);
  };
  for (const [ia, ib] of segments) {
    const a = node(ia);
    const b = node(ib);
    link(a, b);
    link(b, a);
  }
  const used = new Set<string>();
  const edgeKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const polylines: number[][] = [];
  const endpoints = [...adj.keys()].filter((id) => (adj.get(id)?.length ?? 0) !== 2);
  const seeds = endpoints.length > 0 ? endpoints : [...adj.keys()];
  for (const seed of seeds) {
    for (const first of adj.get(seed) ?? []) {
      if (used.has(edgeKey(seed, first))) continue;
      const seq = [seed, first];
      used.add(edgeKey(seed, first));
      let cur = first;
      while (cur !== seed) {
        const next = (adj.get(cur) ?? []).find((item) => !used.has(edgeKey(cur, item)));
        if (next == null) break;
        used.add(edgeKey(cur, next));
        seq.push(next);
        cur = next;
      }
      if (seq.length < 2) continue;
      const flat: number[] = [];
      for (const id of seq) flat.push(xyz[id][0], xyz[id][1], xyz[id][2]);
      let length = 0;
      for (let i = 3; i + 2 < flat.length; i += 3) {
        length += Math.hypot(flat[i] - flat[i - 3], flat[i + 1] - flat[i - 2], flat[i + 2] - flat[i - 1]);
      }
      if (length < 0.4 || (seq.length === 2 && length < 0.8)) continue;
      polylines.push(flat);
    }
  }
  return polylines;
}
