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
 */
export function layFlatQuaternion(
  current: THREE.Quaternion,
  worldNormal: THREE.Vector3,
): THREE.Quaternion {
  const normal = worldNormal.clone();
  if (normal.lengthSq() < 1e-12) return current.clone();
  normal.normalize();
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
export function autoOrientQuaternion(mesh: PrintMesh): [number, number, number, number] {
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
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const z = r20 * positions[i] + r21 * positions[i + 1] + r22 * positions[i + 2];
      if (z < minZ) minZ = z;
    }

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
    const score = bedContactArea - overhangArea * 12 - avgZ * 0.05 + identityBonus;
    if (score > bestScore) {
      bestScore = score;
      bestQuat.copy(q);
    }
  }

  return quaternionToTuple(bestQuat);
}
