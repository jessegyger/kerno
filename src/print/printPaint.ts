/**
 * Surface color painting helpers for the 3D Print dialog.
 *
 * Keeps mesh adjacency, crease-angle flood fill, brush longest-edge refinement,
 * per-triangle vertex color buffers, and Bambu/OrcaSlicer `paint_color`
 * nibble encoding pure and framework-agnostic so every algorithm is unit-tested.
 */
import * as THREE from 'three';
import type { PrintMesh } from './printMesh';

export type PrintPaintTool = 'fill' | 'plane' | 'body' | 'brush' | 'erase' | 'eyedropper';
export type PaintBrushMode = 'draw' | 'triangles';
export type PaintPlaneMode = 'all' | 'drag';

export interface PrintPaintColor {
  id: string;
  name: string;
  color: string;
}

const WELD_SCALE = 1e5;
const EDGE_STRIDE = 67108864; // 2^26, safely < Number.MAX_SAFE_INTEGER / 2^26

function spatialKey(x: number, y: number, z: number): string {
  const kx = Math.round(x * WELD_SCALE) || 0;
  const ky = Math.round(y * WELD_SCALE) || 0;
  const kz = Math.round(z * WELD_SCALE) || 0;
  return `${kx},${ky},${kz}`;
}

function edgeKey(a: number, b: number): number {
  return a < b ? a * EDGE_STRIDE + b : b * EDGE_STRIDE + a;
}

export function normalizeHexColor(input: string, fallback = '#e11d48'): string {
  const trimmed = input.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

/**
 * Encode a 1-based Bambu Studio / PrusaSlicer extruder slot (`state >= 1`) into
 * an unsplit `TriangleSelector` leaf nibble string:
 *   1 -> "4", 2 -> "8", 3 -> "0C", 4 -> "1C", ..., 18 -> "FC".
 */
export function encodeBambuPaintColor(extruder1Based: number): string {
  const state = Math.max(0, Math.floor(extruder1Based));
  if (state === 0) return '';
  if (state < 3) return ((state << 2) >>> 0).toString(16).toUpperCase();
  const extra = Math.min(state - 3, 15);
  return `${extra.toString(16).toUpperCase()}C`;
}

export function computeTriangleNormals(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): Float32Array {
  const triCount = Math.floor(indices.length / 3);
  const normals = new Float32Array(triCount * 3);
  for (let t = 0; t < triCount; t += 1) {
    const ia = indices[t * 3] * 3;
    const ib = indices[t * 3 + 1] * 3;
    const ic = indices[t * 3 + 2] * 3;
    const ux = positions[ib] - positions[ia];
    const uy = positions[ib + 1] - positions[ia + 1];
    const uz = positions[ib + 2] - positions[ia + 2];
    const vx = positions[ic] - positions[ia];
    const vy = positions[ic + 1] - positions[ia + 1];
    const vz = positions[ic + 2] - positions[ia + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      nx /= len;
      ny /= len;
      nz /= len;
    } else {
      nx = 0;
      ny = 0;
      nz = 1;
    }
    normals[t * 3] = nx;
    normals[t * 3 + 1] = ny;
    normals[t * 3 + 2] = nz;
  }
  return normals;
}

/**
 * Build triangle-to-triangle edge adjacency welding vertices at 1e-5 mm so
 * B-rep face seams connect smoothly while 0.01 mm inset steps stay separate.
 */
export function buildTriangleAdjacency(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
): number[][] {
  const vertCount = Math.floor(positions.length / 3);
  const triCount = Math.floor(indices.length / 3);
  const weldMap = new Map<string, number>();
  const vertWeld = new Int32Array(vertCount);
  let nextWeld = 0;
  for (let v = 0; v < vertCount; v += 1) {
    const key = spatialKey(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
    let w = weldMap.get(key);
    if (w === undefined) {
      w = nextWeld;
      nextWeld += 1;
      weldMap.set(key, w);
    }
    vertWeld[v] = w;
  }

  const edgeToTris = new Map<number, number[]>();
  for (let t = 0; t < triCount; t += 1) {
    const w0 = vertWeld[indices[t * 3]];
    const w1 = vertWeld[indices[t * 3 + 1]];
    const w2 = vertWeld[indices[t * 3 + 2]];
    const pairs: [number, number][] = [
      [w0, w1],
      [w1, w2],
      [w2, w0],
    ];
    for (const [a, b] of pairs) {
      if (a === b) continue;
      const ek = edgeKey(a, b);
      const bucket = edgeToTris.get(ek);
      if (bucket) bucket.push(t);
      else edgeToTris.set(ek, [t]);
    }
  }

  const adj: number[][] = Array.from({ length: triCount }, () => []);
  for (const tris of edgeToTris.values()) {
    if (tris.length < 2) continue;
    for (let i = 0; i < tris.length; i += 1) {
      const a = tris[i];
      for (let j = i + 1; j < tris.length; j += 1) {
        const b = tris[j];
        if (!adj[a].includes(b)) adj[a].push(b);
        if (!adj[b].includes(a)) adj[b].push(a);
      }
    }
  }
  return adj;
}

/**
 * Connected flood fill over shared geometric edges, stopping where the
 * dihedral angle exceeds `maxEdgeAngleDeg` (or where an existing paint slot differs).
 * When `expandSteps > 0`, crosses that many sharp-edge face boundaries beyond
 * the initial fill (e.g. `1` fills the clicked face plus the next adjacent face ring).
 */
export function floodFillTriangles(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  startTri: number,
  maxEdgeAngleDeg: number,
  currentSlots?: ArrayLike<number>,
  adjacency?: number[][],
  triNormals?: Float32Array,
  expandSteps = 0,
): number[] {
  const triCount = Math.floor(indices.length / 3);
  if (startTri < 0 || startTri >= triCount) return [];
  const adj = adjacency ?? buildTriangleAdjacency(positions, indices);
  const normals = triNormals ?? computeTriangleNormals(positions, indices);
  const clampedAngle = Math.max(0, Math.min(180, maxEdgeAngleDeg));
  const cosLimit = Math.cos((clampedAngle * Math.PI) / 180) - 1e-6;
  const startSlot = currentSlots ? (currentSlots[startTri] ?? 0) : 0;
  const steps = Math.max(0, Math.min(5, Math.floor(expandSteps)));

  const visited = new Uint8Array(triCount);
  let waveSeeds: number[] = [startTri];
  visited[startTri] = 1;
  const out: number[] = [];

  for (let step = 0; step <= steps; step += 1) {
    if (waveSeeds.length === 0) break;
    const queue = waveSeeds;
    const nextFrontier: number[] = [];
    for (let head = 0; head < queue.length; head += 1) {
      const cur = queue[head];
      out.push(cur);
      const nx = normals[cur * 3];
      const ny = normals[cur * 3 + 1];
      const nz = normals[cur * 3 + 2];
      const nbs = adj[cur];
      for (let i = 0; i < nbs.length; i += 1) {
        const nb = nbs[i];
        if (visited[nb]) continue;
        if (currentSlots && (currentSlots[nb] ?? 0) !== startSlot) continue;
        const dot = nx * normals[nb * 3] + ny * normals[nb * 3 + 1] + nz * normals[nb * 3 + 2];
        if (dot < cosLimit) {
          if (step < steps) nextFrontier.push(nb);
          continue;
        }
        visited[nb] = 1;
        queue.push(nb);
      }
    }
    waveSeeds = [];
    for (let i = 0; i < nextFrontier.length; i += 1) {
      const seed = nextFrontier[i];
      if (!visited[seed]) {
        visited[seed] = 1;
        waveSeeds.push(seed);
      }
    }
  }
  return out;
}

export interface PlaneSpec {
  normal: [number, number, number];
  d: number;
}

export function trianglePlaneSpec(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  triIndex: number,
  triNormals?: Float32Array,
): PlaneSpec {
  const normals = triNormals ?? computeTriangleNormals(positions, indices);
  const nx = normals[triIndex * 3];
  const ny = normals[triIndex * 3 + 1];
  const nz = normals[triIndex * 3 + 2];
  const ia = indices[triIndex * 3] * 3;
  const ib = indices[triIndex * 3 + 1] * 3;
  const ic = indices[triIndex * 3 + 2] * 3;
  const d0 = nx * positions[ia] + ny * positions[ia + 1] + nz * positions[ia + 2];
  const d1 = nx * positions[ib] + ny * positions[ib + 1] + nz * positions[ib + 2];
  const d2 = nx * positions[ic] + ny * positions[ic + 1] + nz * positions[ic + 2];
  return { normal: [nx, ny, nz], d: (d0 + d1 + d2) / 3 };
}

export function isTriangleOnPlane(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  triNormals: Float32Array,
  triIndex: number,
  normal: readonly [number, number, number],
  d: number,
  cosLimit: number,
  planeTol = 0.0025,
): boolean {
  const [nx, ny, nz] = normal;
  const dot =
    triNormals[triIndex * 3] * nx +
    triNormals[triIndex * 3 + 1] * ny +
    triNormals[triIndex * 3 + 2] * nz;
  if (dot < cosLimit) return false;
  for (let c = 0; c < 3; c += 1) {
    const vi = indices[triIndex * 3 + c] * 3;
    const dist = Math.abs(nx * positions[vi] + ny * positions[vi + 1] + nz * positions[vi + 2] - d);
    if (dist > planeTol) return false;
  }
  return true;
}

/**
 * Find every triangle on a mesh that sits on the same geometric plane as `startTri`
 * (regardless of disconnected gaps, e.g. all 0.01 mm inset letters at the same depth).
 */
export function findSamePlaneTriangles(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  startTri: number,
  options?: {
    currentSlots?: ArrayLike<number>;
    angleTolDeg?: number;
    planeTol?: number;
    triNormals?: Float32Array;
  },
): number[] {
  const triCount = Math.floor(indices.length / 3);
  if (startTri < 0 || startTri >= triCount) return [];
  const normals = options?.triNormals ?? computeTriangleNormals(positions, indices);
  const { normal, d } = trianglePlaneSpec(positions, indices, startTri, normals);
  const angleTolDeg = Math.max(0.5, Math.min(45, options?.angleTolDeg ?? 10));
  const cosLimit = Math.cos((angleTolDeg * Math.PI) / 180) - 1e-6;
  const planeTol = options?.planeTol ?? 0.0025;
  const slots = options?.currentSlots;
  const startSlot = slots ? (slots[startTri] ?? 0) : 0;

  const out: number[] = [];
  for (let t = 0; t < triCount; t += 1) {
    if (slots && (slots[t] ?? 0) !== startSlot) continue;
    if (isTriangleOnPlane(positions, indices, normals, t, normal, d, cosLimit, planeTol)) {
      out.push(t);
    }
  }
  return out;
}

/**
 * Flood-fill one connected face island only if `startTri` sits on the locked plane,
 * keeping every triangle in the filled island strictly on that same plane.
 */
export function floodFillTrianglesOnPlane(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  startTri: number,
  plane: PlaneSpec,
  options?: {
    currentSlots?: ArrayLike<number>;
    adjacency?: number[][];
    triNormals?: Float32Array;
    angleTolDeg?: number;
    planeTol?: number;
  },
): number[] {
  const triCount = Math.floor(indices.length / 3);
  if (startTri < 0 || startTri >= triCount) return [];
  const normals = options?.triNormals ?? computeTriangleNormals(positions, indices);
  const angleTolDeg = Math.max(0.5, Math.min(45, options?.angleTolDeg ?? 10));
  const cosLimit = Math.cos((angleTolDeg * Math.PI) / 180) - 1e-6;
  const planeTol = options?.planeTol ?? 0.0025;
  if (
    !isTriangleOnPlane(
      positions,
      indices,
      normals,
      startTri,
      plane.normal,
      plane.d,
      cosLimit,
      planeTol,
    )
  ) {
    return [];
  }
  const adj = options?.adjacency ?? buildTriangleAdjacency(positions, indices);
  const slots = options?.currentSlots;
  const startSlot = slots ? (slots[startTri] ?? 0) : 0;
  const visited = new Uint8Array(triCount);
  const queue: number[] = [startTri];
  visited[startTri] = 1;
  const out: number[] = [];

  for (let head = 0; head < queue.length; head += 1) {
    const cur = queue[head];
    out.push(cur);
    const nbs = adj[cur];
    for (let i = 0; i < nbs.length; i += 1) {
      const nb = nbs[i];
      if (visited[nb]) continue;
      if (slots && (slots[nb] ?? 0) !== startSlot) continue;
      if (
        !isTriangleOnPlane(
          positions,
          indices,
          normals,
          nb,
          plane.normal,
          plane.d,
          cosLimit,
          planeTol,
        )
      ) {
        continue;
      }
      visited[nb] = 1;
      queue.push(nb);
    }
  }
  return out;
}

/** Squared distance from point P to triangle ABC (Ericson, Real-Time Collision Detection). */
export function pointToTriangleDistanceSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = apx - v * abx;
    const dy = apy - v * aby;
    const dz = apz - v * abz;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = apx - w * acx;
    const dy = apy - w * acy;
    const dz = apz - w * acz;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = bpx - w * (cx - bx);
    const dy = bpy - w * (cy - by);
    const dz = bpz - w * (cz - bz);
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = apx - abx * v - acx * w;
  const dy = apy - aby * v - acy * w;
  const dz = apz - abz * v - acz * w;
  return dx * dx + dy * dy + dz * dz;
}

export interface BrushDab {
  point: [number, number, number];
  normal: [number, number, number];
}

/**
 * Find triangle indices hit by a brush sphere on `mesh`, keeping only faces
 * oriented toward the surface hit normal (`dot > -0.25`) so thin walls do not
 * bleed onto their back side.
 */
export function pickBrushTriangles(
  mesh: PrintMesh,
  localPoint: [number, number, number],
  localNormal: [number, number, number],
  radius: number,
  triNormals?: Float32Array,
): number[] {
  const normals = triNormals ?? computeTriangleNormals(mesh.positions, mesh.indices);
  const triCount = Math.floor(mesh.indices.length / 3);
  const rSq = Math.max(radius, 0.05) ** 2;
  const [px, py, pz] = localPoint;
  const [hnx, hny, hnz] = localNormal;
  const picked: number[] = [];

  for (let t = 0; t < triCount; t += 1) {
    const dot = normals[t * 3] * hnx + normals[t * 3 + 1] * hny + normals[t * 3 + 2] * hnz;
    if (dot <= -0.25) continue;
    const ia = mesh.indices[t * 3] * 3;
    const ib = mesh.indices[t * 3 + 1] * 3;
    const ic = mesh.indices[t * 3 + 2] * 3;
    const dSq = pointToTriangleDistanceSq(
      px,
      py,
      pz,
      mesh.positions[ia],
      mesh.positions[ia + 1],
      mesh.positions[ia + 2],
      mesh.positions[ib],
      mesh.positions[ib + 1],
      mesh.positions[ib + 2],
      mesh.positions[ic],
      mesh.positions[ic + 1],
      mesh.positions[ic + 2],
    );
    if (dSq <= rSq) picked.push(t);
  }
  return picked;
}

export interface BrushSession {
  bodyId: string;
  pos: number[];
  idx: number[];
  slots: number[];
  triNormals: number[];
  weldMap: Map<string, number>;
  vertWeld: number[];
  nextWeld: number;
  edgeToTris: Map<number, number[]>;
  subdivided: boolean;
}

function computeTriNormalFromArrays(
  pos: ArrayLike<number>,
  idx: ArrayLike<number>,
  t: number,
): [number, number, number] {
  const ia = idx[t * 3] * 3;
  const ib = idx[t * 3 + 1] * 3;
  const ic = idx[t * 3 + 2] * 3;
  const ux = pos[ib] - pos[ia];
  const uy = pos[ib + 1] - pos[ia + 1];
  const uz = pos[ib + 2] - pos[ia + 2];
  const vx = pos[ic] - pos[ia];
  const vy = pos[ic + 1] - pos[ia + 1];
  const vz = pos[ic + 2] - pos[ia + 2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-12) {
    nx /= len;
    ny /= len;
    nz /= len;
  } else {
    nx = 0;
    ny = 0;
    nz = 1;
  }
  return [nx, ny, nz];
}

export function createBrushSession(
  mesh: PrintMesh,
  initialSlots?: Uint16Array | number[],
): BrushSession {
  const startTriCount = Math.floor(mesh.indices.length / 3);
  const pos: number[] = Array.from(mesh.positions);
  const idx: number[] = Array.from(mesh.indices);
  const slots: number[] = new Array(startTriCount);
  const triNormals = new Array<number>(startTriCount * 3);
  for (let t = 0; t < startTriCount; t += 1) {
    slots[t] = initialSlots ? (initialSlots[t] ?? 0) : 0;
    const [nx, ny, nz] = computeTriNormalFromArrays(pos, idx, t);
    triNormals[t * 3] = nx;
    triNormals[t * 3 + 1] = ny;
    triNormals[t * 3 + 2] = nz;
  }

  const vertCountInit = Math.floor(pos.length / 3);
  const weldMap = new Map<string, number>();
  const vertWeld: number[] = new Array(vertCountInit);
  let nextWeld = 0;
  for (let v = 0; v < vertCountInit; v += 1) {
    const key = spatialKey(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
    let w = weldMap.get(key);
    if (w === undefined) {
      w = nextWeld;
      nextWeld += 1;
      weldMap.set(key, w);
    }
    vertWeld[v] = w;
  }

  const edgeToTris = new Map<number, number[]>();
  for (let t = 0; t < startTriCount; t += 1) {
    const w0 = vertWeld[idx[t * 3]];
    const w1 = vertWeld[idx[t * 3 + 1]];
    const w2 = vertWeld[idx[t * 3 + 2]];
    const pairs: [number, number][] = [
      [w0, w1],
      [w1, w2],
      [w2, w0],
    ];
    for (const [a, b] of pairs) {
      if (a === b) continue;
      const ek = edgeKey(a, b);
      const list = edgeToTris.get(ek);
      if (list) {
        if (!list.includes(t)) list.push(t);
      } else {
        edgeToTris.set(ek, [t]);
      }
    }
  }

  return {
    bodyId: mesh.bodyId,
    pos,
    idx,
    slots,
    triNormals,
    weldMap,
    vertWeld,
    nextWeld,
    edgeToTris,
    subdivided: false,
  };
}

/**
 * Advance a live brush stroke over one or more dense dabs along the drag path.
 * When `subdivide` is true (`Draw` mode), performs Rivara longest-edge bisection
 * down to ~0.42*radius so lines, curves, and smiley faces draw smoothly even on
 * 2-triangle CAD faces; when `false` (`Triangles` mode), paints whole facets.
 */
export function stepBrushSession(
  session: BrushSession,
  dabs: BrushDab[],
  radius: number,
  targetSlot: number,
  options?: { subdivide?: boolean; maxAddedTris?: number },
): { mesh: PrintMesh | null; paintSlots: Uint16Array; subdivided: boolean; changed: boolean } {
  const { pos, idx, slots, triNormals, weldMap, vertWeld, edgeToTris } = session;
  const startTriCount = Math.floor(idx.length / 3);
  if (dabs.length === 0 || startTriCount === 0) {
    return {
      mesh: null,
      paintSlots: Uint16Array.from(slots),
      subdivided: false,
      changed: false,
    };
  }

  const getWeldForCoords = (x: number, y: number, z: number): number => {
    const key = spatialKey(x, y, z);
    let w = weldMap.get(key);
    if (w === undefined) {
      w = session.nextWeld;
      session.nextWeld += 1;
      weldMap.set(key, w);
    }
    return w;
  };
  const registerTriEdges = (t: number) => {
    const w0 = vertWeld[idx[t * 3]];
    const w1 = vertWeld[idx[t * 3 + 1]];
    const w2 = vertWeld[idx[t * 3 + 2]];
    const pairs: [number, number][] = [
      [w0, w1],
      [w1, w2],
      [w2, w0],
    ];
    for (const [a, b] of pairs) {
      if (a === b) continue;
      const ek = edgeKey(a, b);
      const list = edgeToTris.get(ek);
      if (list) {
        if (!list.includes(t)) list.push(t);
      } else {
        edgeToTris.set(ek, [t]);
      }
    }
  };
  const unregisterTriEdges = (t: number) => {
    const w0 = vertWeld[idx[t * 3]];
    const w1 = vertWeld[idx[t * 3 + 1]];
    const w2 = vertWeld[idx[t * 3 + 2]];
    const pairs: [number, number][] = [
      [w0, w1],
      [w1, w2],
      [w2, w0],
    ];
    for (const [a, b] of pairs) {
      if (a === b) continue;
      const ek = edgeKey(a, b);
      const list = edgeToTris.get(ek);
      if (!list) continue;
      const at = list.indexOf(t);
      if (at !== -1) list.splice(at, 1);
      if (list.length === 0) edgeToTris.delete(ek);
    }
  };

  const longestEdgeOfTri = (t: number): { ek: number; wa: number; wb: number; lenSq: number } => {
    const i0 = idx[t * 3];
    const i1 = idx[t * 3 + 1];
    const i2 = idx[t * 3 + 2];
    const d01 =
      (pos[i1 * 3] - pos[i0 * 3]) ** 2 +
      (pos[i1 * 3 + 1] - pos[i0 * 3 + 1]) ** 2 +
      (pos[i1 * 3 + 2] - pos[i0 * 3 + 2]) ** 2;
    const d12 =
      (pos[i2 * 3] - pos[i1 * 3]) ** 2 +
      (pos[i2 * 3 + 1] - pos[i1 * 3 + 1]) ** 2 +
      (pos[i2 * 3 + 2] - pos[i1 * 3 + 2]) ** 2;
    const d20 =
      (pos[i0 * 3] - pos[i2 * 3]) ** 2 +
      (pos[i0 * 3 + 1] - pos[i2 * 3 + 1]) ** 2 +
      (pos[i0 * 3 + 2] - pos[i2 * 3 + 2]) ** 2;
    const w0 = vertWeld[i0];
    const w1 = vertWeld[i1];
    const w2 = vertWeld[i2];
    if (d01 >= d12 && d01 >= d20) return { ek: edgeKey(w0, w1), wa: w0, wb: w1, lenSq: d01 };
    if (d12 >= d20) return { ek: edgeKey(w1, w2), wa: w1, wb: w2, lenSq: d12 };
    return { ek: edgeKey(w2, w0), wa: w2, wb: w0, lenSq: d20 };
  };

  const splitEdge = (ek: number, wa: number, wb: number): boolean => {
    const list = edgeToTris.get(ek);
    if (!list || list.length === 0) return false;
    const affected = [...list];
    const firstTri = affected[0];
    const fi0 = idx[firstTri * 3];
    const fi1 = idx[firstTri * 3 + 1];
    const fi2 = idx[firstTri * 3 + 2];
    const triVerts = [fi0, fi1, fi2];
    const vCanonicalA = triVerts.find((v) => vertWeld[v] === wa);
    const vCanonicalB = triVerts.find((v) => vertWeld[v] === wb);
    if (vCanonicalA === undefined || vCanonicalB === undefined) return false;
    const low = wa < wb ? vCanonicalA : vCanonicalB;
    const high = wa < wb ? vCanonicalB : vCanonicalA;
    const mx = 0.5 * (pos[low * 3] + pos[high * 3]);
    const my = 0.5 * (pos[low * 3 + 1] + pos[high * 3 + 1]);
    const mz = 0.5 * (pos[low * 3 + 2] + pos[high * 3 + 2]);
    const midWeld = getWeldForCoords(mx, my, mz);

    const midVert = Math.floor(pos.length / 3);
    pos.push(mx, my, mz);
    vertWeld.push(midWeld);

    for (const t of affected) {
      unregisterTriEdges(t);
      const a = idx[t * 3];
      const b = idx[t * 3 + 1];
      const c = idx[t * 3 + 2];
      const wA = vertWeld[a];
      const wB = vertWeld[b];
      const wC = vertWeld[c];
      const matchAB = (wA === wa && wB === wb) || (wA === wb && wB === wa);
      const matchBC = (wB === wa && wC === wb) || (wB === wb && wC === wa);
      const matchCA = (wC === wa && wA === wb) || (wC === wb && wA === wa);
      const parentSlot = slots[t];
      const pnx = triNormals[t * 3];
      const pny = triNormals[t * 3 + 1];
      const pnz = triNormals[t * 3 + 2];
      const newTri = Math.floor(idx.length / 3);
      if (matchAB) {
        idx[t * 3] = a;
        idx[t * 3 + 1] = midVert;
        idx[t * 3 + 2] = c;
        idx.push(midVert, b, c);
      } else if (matchBC) {
        idx[t * 3] = b;
        idx[t * 3 + 1] = midVert;
        idx[t * 3 + 2] = a;
        idx.push(midVert, c, a);
      } else if (matchCA) {
        idx[t * 3] = c;
        idx[t * 3 + 1] = midVert;
        idx[t * 3 + 2] = b;
        idx.push(midVert, a, b);
      } else {
        registerTriEdges(t);
        continue;
      }
      slots.push(parentSlot);
      triNormals.push(pnx, pny, pnz);
      registerTriEdges(t);
      registerTriEdges(newTri);
    }
    return true;
  };

  const bisectRivara = (startTri: number, maxBudget: number): number => {
    let added = 0;
    const chain: { ek: number; wa: number; wb: number }[] = [];
    const seenTris = new Set<number>();
    let cur = startTri;
    for (let step = 0; step < 14; step += 1) {
      if (seenTris.has(cur)) break;
      seenTris.add(cur);
      const edge = longestEdgeOfTri(cur);
      chain.push({ ek: edge.ek, wa: edge.wa, wb: edge.wb });
      const shared = edgeToTris.get(edge.ek);
      if (!shared) break;
      let nextTri = -1;
      for (const nb of shared) {
        if (nb === cur) continue;
        const nbLongest = longestEdgeOfTri(nb);
        if (nbLongest.ek !== edge.ek && nbLongest.lenSq > edge.lenSq * 1.0001) {
          nextTri = nb;
          break;
        }
      }
      if (nextTri === -1) break;
      cur = nextTri;
    }
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      if (added >= maxBudget) break;
      const before = Math.floor(idx.length / 3);
      if (splitEdge(chain[i].ek, chain[i].wa, chain[i].wb)) {
        added += Math.floor(idx.length / 3) - before;
      }
    }
    return added;
  };

  const doSubdivide = options?.subdivide !== false;
  const maxAdded = options?.maxAddedTris ?? 8000;
  const maxTotalTris = 180000;
  const effectiveR = Math.max(radius, 0.15);
  const refineRSq = (effectiveR * 1.15) ** 2;
  const maxEdgeLen = Math.max(Math.min(effectiveR * 0.42, 1.5), 0.35);
  const maxEdgeLenSq = maxEdgeLen * maxEdgeLen;
  let stepAdded = 0;
  let stepSubdivided = false;

  if (doSubdivide) {
    for (let pass = 0; pass < 14; pass += 1) {
      if (stepAdded >= maxAdded) break;
      const triCountNow = Math.floor(idx.length / 3);
      if (triCountNow >= maxTotalTris) break;
      const candidates: number[] = [];
      for (let t = 0; t < triCountNow; t += 1) {
        if (longestEdgeOfTri(t).lenSq <= maxEdgeLenSq) continue;
        const nx = triNormals[t * 3];
        const ny = triNormals[t * 3 + 1];
        const nz = triNormals[t * 3 + 2];
        const ia = idx[t * 3] * 3;
        const ib = idx[t * 3 + 1] * 3;
        const ic = idx[t * 3 + 2] * 3;
        for (const dab of dabs) {
          if (nx * dab.normal[0] + ny * dab.normal[1] + nz * dab.normal[2] <= -0.25) continue;
          const dSq = pointToTriangleDistanceSq(
            dab.point[0],
            dab.point[1],
            dab.point[2],
            pos[ia],
            pos[ia + 1],
            pos[ia + 2],
            pos[ib],
            pos[ib + 1],
            pos[ib + 2],
            pos[ic],
            pos[ic + 1],
            pos[ic + 2],
          );
          if (dSq <= refineRSq) {
            candidates.push(t);
            break;
          }
        }
      }
      if (candidates.length === 0) break;
      let splitAny = false;
      for (const t of candidates) {
        if (stepAdded >= maxAdded || Math.floor(idx.length / 3) >= maxTotalTris) break;
        if (longestEdgeOfTri(t).lenSq <= maxEdgeLenSq) continue;
        const added = bisectRivara(t, maxAdded - stepAdded);
        if (added > 0) {
          stepAdded += added;
          stepSubdivided = true;
          session.subdivided = true;
          splitAny = true;
        }
      }
      if (!splitAny) break;
    }
  }

  const finalTriCount = Math.floor(idx.length / 3);
  const paintRSq = effectiveR * effectiveR;
  const tipRSq = (effectiveR * 0.35) ** 2;
  let changed = stepSubdivided;

  for (let t = 0; t < finalTriCount; t += 1) {
    if (slots[t] === targetSlot) continue;
    const nx = triNormals[t * 3];
    const ny = triNormals[t * 3 + 1];
    const nz = triNormals[t * 3 + 2];
    const ia = idx[t * 3] * 3;
    const ib = idx[t * 3 + 1] * 3;
    const ic = idx[t * 3 + 2] * 3;
    const cx = (pos[ia] + pos[ib] + pos[ic]) / 3;
    const cy = (pos[ia + 1] + pos[ib + 1] + pos[ic + 1]) / 3;
    const cz = (pos[ia + 2] + pos[ib + 2] + pos[ic + 2]) / 3;

    let hit = false;
    for (const dab of dabs) {
      if (nx * dab.normal[0] + ny * dab.normal[1] + nz * dab.normal[2] <= -0.25) continue;
      if (doSubdivide) {
        const cDistSq =
          (cx - dab.point[0]) ** 2 + (cy - dab.point[1]) ** 2 + (cz - dab.point[2]) ** 2;
        if (cDistSq <= paintRSq) {
          hit = true;
          break;
        }
        const dSq = pointToTriangleDistanceSq(
          dab.point[0],
          dab.point[1],
          dab.point[2],
          pos[ia],
          pos[ia + 1],
          pos[ia + 2],
          pos[ib],
          pos[ib + 1],
          pos[ib + 2],
          pos[ic],
          pos[ic + 1],
          pos[ic + 2],
        );
        if (dSq <= tipRSq) {
          hit = true;
          break;
        }
      } else {
        const dSq = pointToTriangleDistanceSq(
          dab.point[0],
          dab.point[1],
          dab.point[2],
          pos[ia],
          pos[ia + 1],
          pos[ia + 2],
          pos[ib],
          pos[ib + 1],
          pos[ib + 2],
          pos[ic],
          pos[ic + 1],
          pos[ic + 2],
        );
        if (dSq <= paintRSq) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      slots[t] = targetSlot;
      changed = true;
    }
  }

  return {
    mesh: stepSubdivided
      ? {
          bodyId: session.bodyId,
          positions: new Float32Array(pos),
          indices: new Uint32Array(idx),
        }
      : null,
    paintSlots: Uint16Array.from(slots),
    subdivided: stepSubdivided,
    changed,
  };
}

/**
 * Paint a brush stroke (one or more dabs in body-local space), using Rivara
 * longest-edge bisection on large triangles inside the brush sphere so fine
 * strokes draw cleanly even on coarse planar CAD faces without creating cracks.
 */
export function applyBrushDabsToMesh(
  mesh: PrintMesh,
  initialSlots: Uint16Array | number[] | undefined,
  dabs: BrushDab[],
  radius: number,
  targetSlot: number,
  options?: { subdivide?: boolean; maxAddedTris?: number },
): {
  mesh: PrintMesh;
  paintSlots: Uint16Array;
  subdivided: boolean;
  changed: boolean;
} {
  const session = createBrushSession(mesh, initialSlots);
  const res = stepBrushSession(session, dabs, radius, targetSlot, options);
  return {
    mesh: res.mesh ?? mesh,
    paintSlots: res.paintSlots,
    subdivided: res.subdivided,
    changed: res.changed,
  };
}

/**
 * Build a non-indexed BufferGeometry whose positions are expanded per-triangle
 * (keeping smooth CAD normals from the indexed topology) plus a writable
 * `color` attribute so painted triangles always have razor-sharp edges.
 */
export function buildPaintDisplayGeometry(mesh: PrintMesh): THREE.BufferGeometry {
  const scratch = new THREE.BufferGeometry();
  scratch.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  scratch.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  scratch.computeVertexNormals();
  const smoothNormals = scratch.getAttribute('normal') as THREE.BufferAttribute;

  const triCount = Math.floor(mesh.indices.length / 3);
  const positions = new Float32Array(triCount * 9);
  const normals = new Float32Array(triCount * 9);
  const colors = new Float32Array(triCount * 9);
  colors.fill(1);

  for (let t = 0; t < triCount; t += 1) {
    for (let corner = 0; corner < 3; corner += 1) {
      const src = mesh.indices[t * 3 + corner] * 3;
      const dst = (t * 3 + corner) * 3;
      positions[dst] = mesh.positions[src];
      positions[dst + 1] = mesh.positions[src + 1];
      positions[dst + 2] = mesh.positions[src + 2];
      normals[dst] = smoothNormals.array[src];
      normals[dst + 1] = smoothNormals.array[src + 1];
      normals[dst + 2] = smoothNormals.array[src + 2];
    }
  }
  scratch.dispose();

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** Write per-triangle colors into an expanded `buildPaintDisplayGeometry` color attribute. */
export function syncPaintDisplayColors(
  colorAttr: THREE.BufferAttribute,
  triCount: number,
  slots: ArrayLike<number> | undefined,
  paletteColors: readonly string[],
  baseColorHex: string,
  dimBgColor?: THREE.Color | null,
  dimFactor = 0,
): void {
  const arr = colorAttr.array as Float32Array;
  const base = new THREE.Color(baseColorHex);
  const paletteRgb = paletteColors.map((hex) => new THREE.Color(hex));
  if (dimBgColor && dimFactor > 0) {
    base.lerp(dimBgColor, dimFactor);
    for (const c of paletteRgb) c.lerp(dimBgColor, dimFactor);
  }
  const br = base.r;
  const bg = base.g;
  const bb = base.b;
  const pLen = paletteRgb.length;

  for (let t = 0; t < triCount; t += 1) {
    const slot = slots ? (slots[t] ?? 0) : 0;
    let r = br;
    let g = bg;
    let b = bb;
    if (slot > 0 && slot <= pLen) {
      const c = paletteRgb[slot - 1];
      r = c.r;
      g = c.g;
      b = c.b;
    }
    const baseDst = t * 9;
    arr[baseDst] = r;
    arr[baseDst + 1] = g;
    arr[baseDst + 2] = b;
    arr[baseDst + 3] = r;
    arr[baseDst + 4] = g;
    arr[baseDst + 5] = b;
    arr[baseDst + 6] = r;
    arr[baseDst + 7] = g;
    arr[baseDst + 8] = b;
  }
  colorAttr.needsUpdate = true;
}

/** Run-length encode sparse/uniform per-triangle slot arrays for localStorage persistence. */
export function encodePaintRuns(slots: ArrayLike<number> | undefined): [number, number][] | undefined {
  if (!slots || slots.length === 0) return undefined;
  let anyPainted = false;
  for (let i = 0; i < slots.length; i += 1) {
    if (slots[i] > 0) {
      anyPainted = true;
      break;
    }
  }
  if (!anyPainted) return undefined;
  const runs: [number, number][] = [];
  let curVal = slots[0];
  let curCount = 1;
  for (let i = 1; i < slots.length; i += 1) {
    if (slots[i] === curVal) {
      curCount += 1;
    } else {
      runs.push([curVal, curCount]);
      curVal = slots[i];
      curCount = 1;
    }
  }
  runs.push([curVal, curCount]);
  return runs;
}

export function decodePaintRuns(runs: [number, number][], maxLength?: number): Uint16Array {
  let total = 0;
  for (const [, count] of runs) total += count;
  const targetLen = maxLength !== undefined ? maxLength : total;
  const out = new Uint16Array(targetLen);
  let at = 0;
  for (const [val, count] of runs) {
    const end = Math.min(at + count, targetLen);
    for (; at < end; at += 1) out[at] = val;
    if (at >= targetLen) break;
  }
  return out;
}
