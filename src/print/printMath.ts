/**
 * Build-plate math for the 3D print tool. Everything here is pure: it works on
 * the tessellated print meshes and returns rotations, offsets and baked vertices.
 * The design is never changed.
 */
import * as THREE from 'three';
import type { PrintMesh } from './printMesh';

export interface PlateSize {
  width: number;
  depth: number;
  height: number;
}

export interface PrintPlate {
  id: string;
  name: string;
  size: PlateSize;
  /** Optional link to `DocumentModel.printProfiles[].id` when generated from Design Settings. */
  printProfileId?: string;
}

export const PLATE_GAP = 40;
export const PLATE_GRID_COLS = 3;

/**
 * Compute world-space (x, y) centre of each build plate in a Bambu-style grid.
 * Plate 0 stays anchored at (0, 0) so adding plates never shifts existing ones.
 */
export function computePlateOrigins(
  plates: readonly PrintPlate[],
  gap = PLATE_GAP,
  cols = PLATE_GRID_COLS,
): Map<string, { x: number; y: number }> {
  const origins = new Map<string, { x: number; y: number }>();
  if (plates.length === 0) return origins;

  const colCount = Math.min(cols, plates.length);
  const rowCount = Math.ceil(plates.length / cols);
  const colWidths = new Array<number>(colCount).fill(0);
  const rowDepths = new Array<number>(rowCount).fill(0);

  plates.forEach((plate, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    colWidths[col] = Math.max(colWidths[col], plate.size.width);
    rowDepths[row] = Math.max(rowDepths[row], plate.size.depth);
  });

  const colCenters = new Array<number>(colCount).fill(0);
  for (let c = 1; c < colCount; c += 1) {
    colCenters[c] = colCenters[c - 1] + colWidths[c - 1] / 2 + gap + colWidths[c] / 2;
  }
  const rowCenters = new Array<number>(rowCount).fill(0);
  for (let r = 1; r < rowCount; r += 1) {
    rowCenters[r] = rowCenters[r - 1] - (rowDepths[r - 1] / 2 + gap + rowDepths[r] / 2);
  }

  plates.forEach((plate, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    origins.set(plate.id, { x: colCenters[col], y: rowCenters[row] });
  });
  return origins;
}

/**
 * Find the plate containing a world (wx, wy) point, or the nearest plate within
 * maxEdgeDistance. Returns local plate coordinates [0..width, 0..depth].
 */
export function findPlateAtWorld(
  plates: readonly PrintPlate[],
  origins: ReadonlyMap<string, { x: number; y: number }>,
  wx: number,
  wy: number,
  maxEdgeDistance = Infinity,
): { plate: PrintPlate; localX: number; localY: number; inside: boolean } | null {
  if (plates.length === 0) return null;
  let best: { plate: PrintPlate; localX: number; localY: number; inside: boolean; dist: number } | null = null;
  for (const plate of plates) {
    const origin = origins.get(plate.id);
    if (!origin) continue;
    const dx = wx - origin.x;
    const dy = wy - origin.y;
    const halfW = plate.size.width / 2;
    const halfD = plate.size.depth / 2;
    const overX = Math.max(0, Math.abs(dx) - halfW);
    const overY = Math.max(0, Math.abs(dy) - halfD);
    const dist = Math.hypot(overX, overY);
    const inside = overX === 0 && overY === 0;
    if (dist > maxEdgeDistance) continue;
    if (!best || (inside && !best.inside) || dist < best.dist) {
      best = {
        plate,
        localX: dx + halfW,
        localY: dy + halfD,
        inside,
        dist,
      };
    }
  }
  return best
    ? { plate: best.plate, localX: best.localX, localY: best.localY, inside: best.inside }
    : null;
}

export interface PlatePreset extends PlateSize {
  id: string;
  label: string;
}

export interface BodyFootprint {
  width: number;
  depth: number;
}

export interface Placement {
  /** Plate-space translation of the original vertex positions. */
  x: number;
  y: number;
  z: number;
  width: number;
  depth: number;
  height: number;
}

export const PLATE_PRESETS: PlatePreset[] = [
  { id: 'bambu-a1', label: 'Bambu A1 256 × 256', width: 256, depth: 256, height: 256 },
  { id: 'bambu-a1-mini', label: 'Bambu A1 mini 180 × 180', width: 180, depth: 180, height: 180 },
  { id: 'prusa', label: 'Prusa MK4 250 × 210', width: 250, depth: 210, height: 220 },
  { id: 'ender', label: 'Ender-3 220 × 220', width: 220, depth: 220, height: 250 },
];

export const DEFAULT_PLATE: PlateSize = { width: 256, depth: 256, height: 256 };

/** Down is the bed. A face laid down sends its outward normal here. */
export const PLATE_DOWN = new THREE.Vector3(0, 0, -1);

export function quaternionFromTuple(
  tuple: [number, number, number, number],
): THREE.Quaternion {
  return new THREE.Quaternion(tuple[0], tuple[1], tuple[2], tuple[3]).normalize();
}

export function quaternionToTuple(q: THREE.Quaternion): [number, number, number, number] {
  const n = q.clone().normalize();
  return [n.x, n.y, n.z, n.w];
}

/**
 * Rotation that lays the clicked face on the bed: the face normal is sent to
 * straight down, applied around the body's current rotation.
 * When flipping a top face 180° (`worldNormal ≈ +Z`), flips around the body's own
 * horizontal axis so a part rotated at e.g. 45° stays along 45° instead of
 * swinging to -45°.
 */
export function layFlatQuaternion(
  current: THREE.Quaternion,
  worldNormal: THREE.Vector3,
): THREE.Quaternion {
  const normal = worldNormal.clone();
  if (normal.lengthSq() < 1e-12) return current.clone();
  normal.normalize();
  const dot = normal.dot(PLATE_DOWN);
  if (dot > 0.999999) return current.clone();
  if (dot < -0.999999) {
    // 180° flip: roll around the body's own horizontal axis in the XY plane so its
    // heading on the bed (e.g. 45° diagonal) is preserved instead of mirrored across X.
    let flipAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(current);
    flipAxis.z = 0;
    if (flipAxis.lengthSq() < 1e-6) {
      flipAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(current);
      flipAxis.z = 0;
    }
    if (flipAxis.lengthSq() < 1e-6) {
      flipAxis.set(1, 0, 0);
    } else {
      flipAxis.normalize();
    }
    const flip = new THREE.Quaternion().setFromAxisAngle(flipAxis, Math.PI);
    return flip.multiply(current).normalize();
  }
  const tip = new THREE.Quaternion().setFromUnitVectors(normal, PLATE_DOWN);
  return tip.multiply(current).normalize();
}

/** Rotate around a world axis, keeping the body's other turns. */
export function rotateQuaternion(
  current: THREE.Quaternion,
  axis: 'x' | 'y' | 'z',
  degrees: number,
): THREE.Quaternion {
  const turn = new THREE.Quaternion().setFromAxisAngle(
    axis === 'x' ? new THREE.Vector3(1, 0, 0) : axis === 'y' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1),
    (degrees * Math.PI) / 180,
  );
  return turn.multiply(current).normalize();
}

function rotatedBounds(mesh: PrintMesh, q: THREE.Quaternion): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
} {
  const m = new THREE.Matrix4().makeRotationFromQuaternion(q);
  const e = m.elements;
  const p = mesh.positions;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < p.length; i += 3) {
    const x = p[i];
    const y = p[i + 1];
    const z = p[i + 2];
    const rx = e[0] * x + e[4] * y + e[8] * z;
    const ry = e[1] * x + e[5] * y + e[9] * z;
    const rz = e[2] * x + e[6] * y + e[10] * z;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
    if (rz < minZ) minZ = rz;
    if (rz > maxZ) maxZ = rz;
  }
  if (!Number.isFinite(minX)) return { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

/**
 * Drop the rotated body onto the plate with its footprint centred on (x, y).
 * The lowest vertex sits at z = 0, so the part never sinks into the bed.
 */
export function placeOnPlate(
  mesh: PrintMesh,
  q: THREE.Quaternion,
  x: number,
  y: number,
): Placement {
  const b = rotatedBounds(mesh, q);
  return {
    x: x - (b.minX + b.maxX) / 2,
    y: y - (b.minY + b.maxY) / 2,
    z: -b.minZ,
    width: b.maxX - b.minX,
    depth: b.maxY - b.minY,
    height: b.maxZ - b.minZ,
  };
}

export interface ArrangeItem {
  bodyId: string;
  width: number;
  depth: number;
}

export interface ArrangeResult {
  positions: Map<string, { x: number; y: number }>;
  overflow: string[];
}

/**
 * Shelf-pack the footprints on the plate, largest first, with a margin around
 * the edge and a small gap between parts. The packed block is then centred on
 * the plate, so one part sits in the middle and a group stays centred instead of
 * jumping to a corner as parts are added.
 */
export function arrangeOnPlate(
  items: ArrangeItem[],
  plate: PlateSize,
  margin = 8,
  gap = 6,
): ArrangeResult {
  const positions = new Map<string, { x: number; y: number }>();
  const overflow: string[] = [];
  const sorted = [...items].sort(
    (a, b) => b.width * b.depth - a.width * a.depth || a.bodyId.localeCompare(b.bodyId),
  );
  const limitX = Math.max(1, plate.width - margin * 2);
  const limitY = Math.max(1, plate.depth - margin * 2);
  const shelf: { item: ArrangeItem; x: number; y: number }[] = [];
  let cursorX = margin;
  let cursorY = margin;
  let rowDepth = 0;

  for (const item of sorted) {
    const fitsRow = cursorX + item.width <= margin + limitX + 1e-6;
    if (!fitsRow && cursorX > margin) {
      cursorX = margin;
      cursorY += rowDepth + gap;
      rowDepth = 0;
    }
    const tooWide = item.width > limitX;
    const tooDeep = item.depth > limitY || cursorY + item.depth > margin + limitY + 1e-6;
    if (tooWide || tooDeep) {
      overflow.push(item.bodyId);
      continue;
    }
    shelf.push({ item, x: cursorX + item.width / 2, y: cursorY + item.depth / 2 });
    cursorX += item.width + gap;
    rowDepth = Math.max(rowDepth, item.depth);
  }

  if (shelf.length > 0) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const entry of shelf) {
      minX = Math.min(minX, entry.x - entry.item.width / 2);
      maxX = Math.max(maxX, entry.x + entry.item.width / 2);
      minY = Math.min(minY, entry.y - entry.item.depth / 2);
      maxY = Math.max(maxY, entry.y + entry.item.depth / 2);
    }
    const dx = plate.width / 2 - (minX + maxX) / 2;
    const dy = plate.depth / 2 - (minY + maxY) / 2;
    for (const entry of shelf) {
      positions.set(entry.item.bodyId, { x: entry.x + dx, y: entry.y + dy });
    }
  }
  // A part bigger than the bed is centred so the user can see it hangs over.
  for (const bodyId of overflow) positions.set(bodyId, { x: plate.width / 2, y: plate.depth / 2 });

  return { positions, overflow };
}

/** Euler rotation in degrees for the selected-body panel. */
export function rotationDegrees(q: THREE.Quaternion): [number, number, number] {
  const euler = new THREE.Euler().setFromQuaternion(q, 'XYZ');
  const round = (value: number) => Math.round(((value * 180) / Math.PI) * 10) / 10;
  return [round(euler.x), round(euler.y), round(euler.z)];
}

/** A triangle normal from a merged print mesh, in model space. */
export function triangleNormal(
  positions: Float32Array,
  indices: Uint32Array,
  triangleIndex: number,
): THREE.Vector3 {
  const at = triangleIndex * 3;
  if (at + 2 >= indices.length) return new THREE.Vector3(0, 0, 1);
  const ia = indices[at] * 3;
  const ib = indices[at + 1] * 3;
  const ic = indices[at + 2] * 3;
  const ax = positions[ia];
  const ay = positions[ia + 1];
  const az = positions[ia + 2];
  const ux = positions[ib] - ax;
  const uy = positions[ib + 1] - ay;
  const uz = positions[ib + 2] - az;
  const vx = positions[ic] - ax;
  const vy = positions[ic + 1] - ay;
  const vz = positions[ic + 2] - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  return len < 1e-12 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(nx / len, ny / len, nz / len);
}

/** Bake a placement into the vertex buffer for export. */
export function transformPositions(
  positions: Float32Array,
  q: THREE.Quaternion,
  x: number,
  y: number,
  z: number,
): Float32Array {
  const m = new THREE.Matrix4().makeRotationFromQuaternion(q);
  const e = m.elements;
  const out = new Float32Array(positions.length);
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const px = positions[i];
    const py = positions[i + 1];
    const pz = positions[i + 2];
    out[i] = e[0] * px + e[4] * py + e[8] * pz + x;
    out[i + 1] = e[1] * px + e[5] * py + e[9] * pz + y;
    out[i + 2] = e[2] * px + e[6] * py + e[10] * pz + z;
  }
  return out;
}

/**
 * Automatically finds the best printable orientation for a mesh:
 * favors the largest flat bed-contact face while heavily penalizing unsupported
 * overhangs (>45 deg from vertical above the bed) and tall centers of mass.
 */
export function autoOrientQuaternion(
  mesh: PrintMesh,
  maxHeight?: number,
): [number, number, number, number] {
  const { positions, indices } = mesh;
  const triCount = Math.floor(indices.length / 3);
  if (triCount === 0) return [0, 0, 0, 1];

  // 1. Gather triangle normals, areas, and centroids; cluster similar normals to find flat faces.
  const areas = new Float32Array(triCount);
  const normals = new Float32Array(triCount * 3);
  const centroids = new Float32Array(triCount * 3);
  const clusters = new Map<string, { nx: number; ny: number; nz: number; area: number }>();

  for (let t = 0; t < triCount; t += 1) {
    const ia = indices[t * 3] * 3;
    const ib = indices[t * 3 + 1] * 3;
    const ic = indices[t * 3 + 2] * 3;
    const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
    const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2];
    const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2];

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-10) continue;

    const area = 0.5 * len;
    const inv = 1 / len;
    const unx = nx * inv, uny = ny * inv, unz = nz * inv;

    areas[t] = area;
    normals[t * 3] = unx;
    normals[t * 3 + 1] = uny;
    normals[t * 3 + 2] = unz;
    centroids[t * 3] = (ax + bx + cx) / 3;
    centroids[t * 3 + 1] = (ay + by + cy) / 3;
    centroids[t * 3 + 2] = (az + bz + cz) / 3;

    // Quantize normal to ~5 deg bins
    const key = `${Math.round(unx * 12)},${Math.round(uny * 12)},${Math.round(unz * 12)}`;
    const prev = clusters.get(key);
    if (prev) {
      prev.nx += unx * area;
      prev.ny += uny * area;
      prev.nz += unz * area;
      prev.area += area;
    } else {
      clusters.set(key, { nx: unx * area, ny: uny * area, nz: unz * area, area });
    }
  }

  // Candidate downward normals: top 12 planar clusters + 6 cardinal axes
  const candidates: THREE.Vector3[] = Array.from(clusters.values())
    .sort((a, b) => b.area - a.area)
    .slice(0, 12)
    .map((c) => new THREE.Vector3(c.nx, c.ny, c.nz).normalize());

  const cardinals: [number, number, number][] = [
    [0, 0, -1],
    [0, 0, 1],
    [0, -1, 0],
    [0, 1, 0],
    [-1, 0, 0],
    [1, 0, 0],
  ];
  for (const [x, y, z] of cardinals) {
    const v = new THREE.Vector3(x, y, z);
    if (!candidates.some((c) => c.dot(v) > 0.995)) candidates.push(v);
  }

  const bestQuat = new THREE.Quaternion();
  let bestScore = -Infinity;
  const mat = new THREE.Matrix4();

  for (const downDir of candidates) {
    // Rotate downDir to (0, 0, -1)
    const q = layFlatQuaternion(new THREE.Quaternion(), downDir);
    mat.makeRotationFromQuaternion(q);
    const e = mat.elements;
    // Z-row of rotation matrix (row 2 = e[2], e[6], e[10])
    const r20 = e[2], r21 = e[6], r22 = e[10];

    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const z = r20 * positions[i] + r21 * positions[i + 1] + r22 * positions[i + 2];
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const height = maxZ - minZ;

    let bedContactArea = 0;
    let overhangArea = 0;
    let totalArea = 0;
    let weightedZ = 0;

    for (let t = 0; t < triCount; t += 1) {
      const area = areas[t];
      if (area <= 0) continue;
      const rnz = r20 * normals[t * 3] + r21 * normals[t * 3 + 1] + r22 * normals[t * 3 + 2];
      const cz = r20 * centroids[t * 3] + r21 * centroids[t * 3 + 1] + r22 * centroids[t * 3 + 2] - minZ;

      totalArea += area;
      weightedZ += cz * area;

      if (rnz < -0.95 && cz <= 0.25) {
        // Flat face resting directly on the build plate
        bedContactArea += area;
      } else if (rnz < -0.707 && cz > 0.25) {
        // Unsupported overhang steeper than 45 deg above the bed
        overhangArea += area;
      }
    }

    const avgZ = totalArea > 0 ? weightedZ / totalArea : 0;
    // Small bias toward keeping current Z-up orientation on exact ties
    const identityBonus = downDir.z < -0.99 ? 0.5 : 0;
    const heightPenalty =
      maxHeight !== undefined && height > maxHeight + 1e-3
        ? 1e9 + (height - maxHeight) * 1e4
        : 0;
    const score = bedContactArea - overhangArea * 12 - avgZ * 0.05 + identityBonus - heightPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestQuat.copy(q);
    }
  }

  return quaternionToTuple(bestQuat);
}

export interface SmartArrangeItem {
  bodyId: string;
  /** 2D convex hull of the part's XY footprint at 0° Z-rotation (centered at its AABB center). */
  hull: [number, number][];
}

export interface SmartArrangeResult {
  positions: Map<string, { x: number; y: number }>;
  /** Extra Z-rotation in degrees (`0`, `90`, `45`, or `-45`) applied on top of the base orientation. */
  anglesDeg: Map<string, number>;
  overflow: string[];
}

interface RotatedHull {
  angleDeg: number;
  points: [number, number][];
  width: number;
  depth: number;
  area: number;
  normals: [number, number][];
  /** Up to 6 longest-edge outward normals used for tight-nesting candidate slides. */
  primaryNormals: [number, number][];
}

function cross2D(o: [number, number], a: [number, number], b: [number, number]): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function convexHull2D(pts: [number, number][]): [number, number][] {
  if (pts.length <= 2) return pts.slice();
  const sorted = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const lower: [number, number][] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Reduce high-vertex rounded/filleted 2D convex hulls to at most `maxVertices`
 * by iteratively removing the vertex whose triangle with its neighbors has the
 * smallest area. Sharp corners and long straight sides stay exact while dense
 * arc tessellations cannot explode SAT / sliding cost on mobile CPUs.
 */
function simplifyConvexHull2D(hull: [number, number][], maxVertices = 24): [number, number][] {
  if (hull.length <= maxVertices) return hull;
  const pts = hull.slice();
  while (pts.length > maxVertices) {
    let minIdx = 0;
    let minArea = Infinity;
    const n = pts.length;
    for (let i = 0; i < n; i += 1) {
      const prev = pts[(i - 1 + n) % n];
      const curr = pts[i];
      const next = pts[(i + 1) % n];
      const twiceArea = Math.abs(cross2D(prev, curr, next));
      if (twiceArea < minArea) {
        minArea = twiceArea;
        minIdx = i;
      }
    }
    pts.splice(minIdx, 1);
  }
  return pts;
}

function polygonArea2D(poly: [number, number][]): number {
  if (poly.length < 3) return 0;
  let twice = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    twice += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(twice) * 0.5;
}

/**
 * Compute the 2D XY convex hull of a mesh rotated by `quaternion`, centered at its XY AABB center.
 * Uses fast X-bucketing on large meshes so even 100k-vertex meshes finish in <1ms.
 */
export function footprintHull2D(
  mesh: PrintMesh,
  quaternion: [number, number, number, number],
): [number, number][] {
  const { positions } = mesh;
  const count = Math.floor(positions.length / 3);
  if (count === 0) return [];

  const q = quaternionFromTuple(quaternion);
  const mat = new THREE.Matrix4().makeRotationFromQuaternion(q);
  const e = mat.elements;
  const r00 = e[0], r01 = e[4], r02 = e[8];
  const r10 = e[1], r11 = e[5], r12 = e[9];

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const px = positions[i * 3];
    const py = positions[i * 3 + 1];
    const pz = positions[i * 3 + 2];
    const x = r00 * px + r01 * py + r02 * pz;
    const y = r10 * px + r11 * py + r12 * pz;
    xs[i] = x;
    ys[i] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const spanX = maxX - minX;

  let pts: [number, number][];
  if (count > 2048 && spanX > 1e-6) {
    // Keep min-Y and max-Y points in each of 512 X-buckets (preserves exact outer envelope)
    const bins = 512;
    const invSpan = (bins - 1) / spanX;
    const minByBin: ([number, number] | null)[] = new Array(bins).fill(null);
    const maxByBin: ([number, number] | null)[] = new Array(bins).fill(null);
    for (let i = 0; i < count; i += 1) {
      const x = xs[i] - cx;
      const y = ys[i] - cy;
      const b = Math.max(0, Math.min(bins - 1, Math.floor((xs[i] - minX) * invSpan)));
      const lo = minByBin[b];
      if (!lo || y < lo[1]) minByBin[b] = [x, y];
      const hi = maxByBin[b];
      if (!hi || y > hi[1]) maxByBin[b] = [x, y];
    }
    pts = [];
    for (let b = 0; b < bins; b += 1) {
      if (minByBin[b]) pts.push(minByBin[b]!);
      if (maxByBin[b] && maxByBin[b] !== minByBin[b]) pts.push(maxByBin[b]!);
    }
  } else {
    pts = new Array(count);
    for (let i = 0; i < count; i += 1) {
      pts[i] = [xs[i] - cx, ys[i] - cy];
    }
  }

  const hull = simplifyConvexHull2D(convexHull2D(pts), 24);
  if (hull.length >= 3) return hull;
  // Degenerate line/point fallback: return tiny AABB rectangle
  const hw = Math.max(0.5, (maxX - minX) * 0.5);
  const hd = Math.max(0.5, (maxY - minY) * 0.5);
  return [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
}

function buildRotatedHull(hull: [number, number][], angleDeg: number): RotatedHull {
  const simplified = simplifyConvexHull2D(hull, 24);
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const raw: [number, number][] = simplified.map(([x, y]) => {
    const rx = x * c - y * s;
    const ry = x * s + y * c;
    if (rx < minX) minX = rx;
    if (rx > maxX) maxX = rx;
    if (ry < minY) minY = ry;
    if (ry > maxY) maxY = ry;
    return [rx, ry];
  });
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const points: [number, number][] = raw.map(([x, y]) => [x - cx, y - cy]);
  const normals: [number, number][] = [];
  const edgeEntries: { nx: number; ny: number; len: number }[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len < 1e-9) continue;
    // Outward normal for CCW polygon
    const nx = ey / len;
    const ny = -ex / len;
    if (!normals.some(([px, py]) => Math.abs(px * nx + py * ny) > 0.996)) {
      normals.push([nx, ny]);
    }
    edgeEntries.push({ nx, ny, len });
  }
  edgeEntries.sort((a, b) => b.len - a.len);
  const primaryNormals: [number, number][] = [];
  for (const entry of edgeEntries) {
    if (primaryNormals.length >= 6) break;
    if (!primaryNormals.some(([px, py]) => Math.abs(px * entry.nx + py * entry.ny) > 0.985)) {
      primaryNormals.push([entry.nx, entry.ny]);
    }
  }
  return {
    angleDeg,
    points,
    width: maxX - minX,
    depth: maxY - minY,
    area: polygonArea2D(points),
    normals,
    primaryNormals,
  };
}

function projectRange(
  points: [number, number][],
  cx: number,
  cy: number,
  nx: number,
  ny: number,
): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const [x, y] of points) {
    const p = (x + cx) * nx + (y + cy) * ny;
    if (p < lo) lo = p;
    if (p > hi) hi = p;
  }
  return [lo, hi];
}

function hullsClear(
  a: RotatedHull,
  ax: number,
  ay: number,
  b: RotatedHull,
  bx: number,
  by: number,
  gap: number,
): boolean {
  // Quick AABB reject
  if (
    Math.abs(ax - bx) >= (a.width + b.width) * 0.5 + gap - 1e-4 ||
    Math.abs(ay - by) >= (a.depth + b.depth) * 0.5 + gap - 1e-4
  ) {
    return true;
  }
  for (const [nx, ny] of a.normals) {
    const [a0, a1] = projectRange(a.points, ax, ay, nx, ny);
    const [b0, b1] = projectRange(b.points, bx, by, nx, ny);
    if (b0 - a1 >= gap - 1e-4 || a0 - b1 >= gap - 1e-4) return true;
  }
  for (const [nx, ny] of b.normals) {
    const [a0, a1] = projectRange(a.points, ax, ay, nx, ny);
    const [b0, b1] = projectRange(b.points, bx, by, nx, ny);
    if (b0 - a1 >= gap - 1e-4 || a0 - b1 >= gap - 1e-4) return true;
  }
  return false;
}

function hullFitsBed(hull: RotatedHull, cx: number, cy: number, plate: PlateSize, margin: number): boolean {
  return (
    cx - hull.width * 0.5 >= margin - 1e-4 &&
    cx + hull.width * 0.5 <= plate.width - margin + 1e-4 &&
    cy - hull.depth * 0.5 >= margin - 1e-4 &&
    cy + hull.depth * 0.5 <= plate.depth - margin + 1e-4
  );
}

/**
 * Smart polygon-aware build plate packer:
 * 1. Tries clean axis-aligned packing (`0°` and `90°`) first.
 * 2. If any part does not fit (e.g. a long part that only fits diagonally, or a tight multi-part group),
 *    retries with `0°`, `90°`, `45°`, and `-45°` using exact 2D convex-hull SAT collision checks so
 *    diagonal parts nest tightly side-by-side instead of colliding via axis-aligned bounding boxes.
 * 3. Centers the packed group cleanly on the build plate.
 */
export function smartArrangeOnPlate(
  items: SmartArrangeItem[],
  plate: PlateSize,
  margin = 8,
  gap = 6,
): SmartArrangeResult {
  if (items.length === 0) {
    return { positions: new Map(), anglesDeg: new Map(), overflow: [] };
  }

  const precomputed = items.map((item) => {
    const hulls = new Map<number, RotatedHull>();
    for (const ang of [0, 90, 45, -45]) {
      hulls.set(ang, buildRotatedHull(item.hull, ang));
    }
    const h0 = hulls.get(0)!;
    return { bodyId: item.bodyId, hulls, area: h0.area, maxDim: Math.max(h0.width, h0.depth) };
  });

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const overBudget = () => nowMs() - startedAt > 350;

  const tryPack = (
    allowedAngles: number[],
    activeMargin: number,
    orderMode: 'area' | 'length' = 'area',
  ): SmartArrangeResult => {
    const limitX = plate.width - activeMargin * 2;
    const limitY = plate.depth - activeMargin * 2;
    const fitsOrtho = (it: (typeof precomputed)[number]) => {
      const h0 = it.hulls.get(0)!;
      const h90 = it.hulls.get(90)!;
      return (
        (h0.width <= limitX + 1e-4 && h0.depth <= limitY + 1e-4) ||
        (h90.width <= limitX + 1e-4 && h90.depth <= limitY + 1e-4)
      );
    };
    // Always place diagonal-only parts first so shorter orthogonal parts never block the main diagonal.
    const sorted = precomputed.slice().sort((a, b) => {
      const aDiagOnly = fitsOrtho(a) ? 1 : 0;
      const bDiagOnly = fitsOrtho(b) ? 1 : 0;
      if (aDiagOnly !== bDiagOnly) return aDiagOnly - bDiagOnly;
      if (orderMode === 'length') {
        return b.maxDim - a.maxDim || b.area - a.area || a.bodyId.localeCompare(b.bodyId);
      }
      return b.area - a.area || b.maxDim - a.maxDim || a.bodyId.localeCompare(b.bodyId);
    });
    const placed: { bodyId: string; hull: RotatedHull; x: number; y: number }[] = [];
    const overflow: string[] = [];
    const bedCx = plate.width * 0.5;
    const bedCy = plate.depth * 0.5;

    for (const item of sorted) {
      // Order candidate angles: prefer angles that match already-placed diagonal parts if any,
      // otherwise preserve `allowedAngles` order (0, 90, 45, -45).
      const hasDiagPlaced = placed.some((p) => Math.abs(p.hull.angleDeg) === 45);
      const angleOrder = hasDiagPlaced
        ? [...allowedAngles].sort((a, b) => {
            const aDiag = Math.abs(a) === 45 ? 0 : 1;
            const bDiag = Math.abs(b) === 45 ? 0 : 1;
            return aDiag - bDiag;
          })
        : allowedAngles;

      let bestChoice: { hull: RotatedHull; x: number; y: number; score: number } | null = null;

      for (const ang of angleOrder) {
        const hull = item.hulls.get(ang)!;
        if (hull.width > limitX + 1e-4 || hull.depth > limitY + 1e-4) continue;

        const minCx = activeMargin + hull.width * 0.5;
        const maxCx = plate.width - activeMargin - hull.width * 0.5;
        const minCy = activeMargin + hull.depth * 0.5;
        const maxCy = plate.depth - activeMargin - hull.depth * 0.5;

        const candidates: [number, number][] = [];
        const seen = new Set<number>();
        const pushCandidate = (cx: number, cy: number) => {
          if (cx < minCx - 1e-4 || cx > maxCx + 1e-4 || cy < minCy - 1e-4 || cy > maxCy + 1e-4) {
            return;
          }
          const key = (Math.round(cx) + 4096) * 16384 + (Math.round(cy) + 4096);
          if (seen.has(key)) return;
          seen.add(key);
          candidates.push([cx, cy]);
        };

        if (placed.length === 0) {
          // Place the first item right at the center of the bed
          pushCandidate(bedCx, bedCy);
        } else {
          // 1. Tight-nest candidates sliding directly off each already-placed hull's primary edges
          for (const p of placed) {
            const dirs: [number, number][] = [];
            for (const [nx, ny] of p.hull.primaryNormals) {
              dirs.push([nx, ny], [-nx, -ny]);
            }
            for (const [nx, ny] of hull.primaryNormals) {
              dirs.push([nx, ny], [-nx, -ny]);
            }
            for (const [nx, ny] of dirs) {
              const [, pMax] = projectRange(p.hull.points, p.x, p.y, nx, ny);
              const [cMin] = projectRange(hull.points, 0, 0, nx, ny);
              const needed = pMax - cMin + gap + 0.15;
              const baseProj = p.x * nx + p.y * ny;
              const shift = needed - baseProj;
              const tx = -ny;
              const ty = nx;
              for (const slide of [0, -14, 14, -32, 32, -52, 52]) {
                pushCandidate(p.x + nx * shift + tx * slide, p.y + ny * shift + ty * slide);
              }
            }
          }
          // 2. Coarse grid sweep over the bed as a general fallback
          const stepsX = Math.min(18, Math.max(4, Math.ceil((maxCx - minCx) / 12)));
          const stepsY = Math.min(18, Math.max(4, Math.ceil((maxCy - minCy) / 12)));
          for (let iy = 0; iy <= stepsY; iy += 1) {
            const cy = stepsY === 0 ? minCy : minCy + ((maxCy - minCy) * iy) / stepsY;
            for (let ix = 0; ix <= stepsX; ix += 1) {
              const cx = stepsX === 0 ? minCx : minCx + ((maxCx - minCx) * ix) / stepsX;
              pushCandidate(cx, cy);
            }
          }
        }

        // Evaluate candidates: prefer compact group bounding box & closeness to bed center,
        // with a small preference for orthogonal (0/90) over diagonal (45/-45) when both fit.
        const diagBias = Math.abs(ang) === 45 && !hasDiagPlaced ? 25 : 0;
        for (const [cx, cy] of candidates) {
          if (!hullFitsBed(hull, cx, cy, plate, activeMargin)) continue;
          let ok = true;
          for (const p of placed) {
            if (!hullsClear(hull, cx, cy, p.hull, p.x, p.y, gap)) {
              ok = false;
              break;
            }
          }
          if (!ok) continue;

          let gMinX = cx - hull.width * 0.5;
          let gMaxX = cx + hull.width * 0.5;
          let gMinY = cy - hull.depth * 0.5;
          let gMaxY = cy + hull.depth * 0.5;
          for (const p of placed) {
            gMinX = Math.min(gMinX, p.x - p.hull.width * 0.5);
            gMaxX = Math.max(gMaxX, p.x + p.hull.width * 0.5);
            gMinY = Math.min(gMinY, p.y - p.hull.depth * 0.5);
            gMaxY = Math.max(gMaxY, p.y + p.hull.depth * 0.5);
          }
          const span = (gMaxX - gMinX) + (gMaxY - gMinY);
          const distCenter = Math.hypot(cx - bedCx, cy - bedCy);
          const score = span * 2 + distCenter * 0.35 + diagBias;
          if (!bestChoice || score < bestChoice.score) {
            bestChoice = { hull, x: cx, y: cy, score };
          }
        }
      }

      if (bestChoice) {
        placed.push({
          bodyId: item.bodyId,
          hull: bestChoice.hull,
          x: bestChoice.x,
          y: bestChoice.y,
        });
      } else {
        overflow.push(item.bodyId);
      }
    }

    // Center the packed group on the build plate
    const positions = new Map<string, { x: number; y: number }>();
    const anglesDeg = new Map<string, number>();
    if (placed.length > 0) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of placed) {
        minX = Math.min(minX, p.x - p.hull.width * 0.5);
        maxX = Math.max(maxX, p.x + p.hull.width * 0.5);
        minY = Math.min(minY, p.y - p.hull.depth * 0.5);
        maxY = Math.max(maxY, p.y + p.hull.depth * 0.5);
      }
      const dx = bedCx - (minX + maxX) * 0.5;
      const dy = bedCy - (minY + maxY) * 0.5;
      for (const p of placed) {
        positions.set(p.bodyId, { x: p.x + dx, y: p.y + dy });
        anglesDeg.set(p.bodyId, p.hull.angleDeg);
      }
    }
    for (const id of overflow) {
      positions.set(id, { x: bedCx, y: bedCy });
      anglesDeg.set(id, 0);
    }
    return { positions, anglesDeg, overflow };
  };

  // Strategy 1: Clean orthogonal packing (0° and 90°)
  const ortho = tryPack([0, 90], margin, 'area');
  if (ortho.overflow.length === 0) return ortho;

  // Strategy 2: Allow 45° / -45° diagonal nesting (longest-first + diagonal-preferring)
  const candidates: SmartArrangeResult[] = [ortho];
  const diagA = tryPack([0, 90, 45, -45], margin, 'length');
  if (diagA.overflow.length === 0) return diagA;
  candidates.push(diagA);
  if (!overBudget()) {
    const diagB = tryPack([45, -45, 0, 90], margin, 'length');
    if (diagB.overflow.length === 0) return diagB;
    candidates.push(diagB);
  }

  // Strategy 3: If parts barely miss the bed margin, retry with a tighter 2mm edge margin
  if (margin > 2 && !overBudget()) {
    const tightA = tryPack([0, 90, 45, -45], 2, 'length');
    if (tightA.overflow.length === 0) return tightA;
    candidates.push(tightA);
    if (!overBudget()) {
      const tightB = tryPack([45, -45, 0, 90], 2, 'length');
      if (tightB.overflow.length === 0) return tightB;
      candidates.push(tightB);
    }
  }

  candidates.sort((a, b) => a.overflow.length - b.overflow.length);
  return candidates[0];
}
