/**
 * Real 3D Anisotropic Voxel-Hexahedral Finite Element (FEM) Stress & Snap-Fit Solver.
 *
 * Units:
 * - Coordinates & displacements: mm
 * - Young's modulus & stresses: MPa (= N / mm^2)
 * - Forces: N
 *
 * Models FDM 3D-printed anisotropy (strong XY layer plane vs weaker Z interlaminar
 * adhesion along the user-chosen build-plate normal) using exact Voigt Bond rotation
 * of a transversely isotropic 6x6 elasticity tensor and matrix-free Jacobi-PCG over
 * 8-node trilinear brick elements (H8).
 */
import { STRESS_MATERIAL_BY_ID, type StressMaterialId } from './stressMaterials';

export type StressLoadType = 'deflection' | 'force';
export type StressVerdict = 'pass' | 'marginal' | 'delaminate' | 'snap';

export interface StressSolveInput {
  /** Merged watertight solid vertices in CAD mm (length = 3 * numVerts). */
  positions: Float32Array;
  /** Merged watertight solid triangle indices (length = 3 * numTris). */
  indices: Uint32Array;
  /** Flat triangle vertex coordinates [ax,ay,az, bx,by,bz, cx,cy,cz, ...] for fixed/anchor faces. */
  fixedTriangles: Float32Array;
  /** Flat triangle vertex coordinates for snap/push/loaded faces. */
  loadTriangles: Float32Array;
  materialId: StressMaterialId;
  /** Unit normal pointing UP from the 3D print build plate (layer stacking direction). */
  buildUp: [number, number, number];
  loadType: StressLoadType;
  /** Target deflection along loadDir in mm (used when loadType === 'deflection'). */
  deflectionMm: number;
  /** Total applied force along loadDir in Newtons (used when loadType === 'force'). */
  forceN: number;
  /** Unit direction vector of the push / deflection / load in CAD world space. */
  loadDir: [number, number, number];
  /** Optional grid budget (default 14000 total grid cells -> ~2000-6000 active voxels). */
  maxGridCells?: number;
}

export interface StressSolveResult {
  /** Per-vertex displacement [ux, uy, uz, ...] in CAD mm matching input `positions`. */
  vertexDisplacements: Float32Array;
  /** Per-vertex normalized failure index (0 = unstressed, 1.0 = yield/delaminate/snap). */
  vertexFailureIndex: Float32Array;
  /** Per-vertex Von Mises stress in MPa. */
  vertexVonMisesMpa: Float32Array;
  maxVonMisesMpa: number;
  /** Peak tensile peel stress pulling print layers apart (MPa, >= 0). */
  maxZPeelMpa: number;
  maxFailureIndex: number;
  /** Safety factor (yield / peak stress; >= 1.5 Pass, 1.0..1.5 Marginal, < 1.0 Fail). */
  safetyFactor: number;
  maxDeflectionMm: number;
  /** Computed required snap/push force (N) in deflection mode, or applied force (N) in force mode. */
  reactionForceN: number;
  verdict: StressVerdict;
  recommendation: string;
  /** Dominant failure cause ('layer' = Z interlaminar delamination, 'in-plane' = XY yield/snap). */
  dominantMode: 'layer' | 'in-plane';
  voxelCount: number;
  gridDims: [number, number, number];
  iterations: number;
  solveMs: number;
}

// 8-node brick corner signs (xi, eta, zeta) in {-1, +1}
const HEX_SIGNS: readonly [number, number, number][] = [
  [-1, -1, -1],
  [1, -1, -1],
  [1, 1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
  [1, -1, 1],
  [1, 1, 1],
  [-1, 1, 1],
];

// Local offsets (dx, dy, dz) in {0, 1} corresponding to HEX_SIGNS
const HEX_OFFSETS: readonly [number, number, number][] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
];

const INV_SQRT3 = 1 / Math.sqrt(3);

function normalize3(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-9) return [0, 0, 1];
  return [v[0] / len, v[1] / len, v[2] / len];
}

/** Build an orthonormal print-frame basis [e1, e2, e3] where e3 = normalize(buildUp). */
export function buildPrintBasis(buildUp: [number, number, number]): [
  [number, number, number],
  [number, number, number],
  [number, number, number],
] {
  const e3 = normalize3(buildUp);
  const ref: [number, number, number] = Math.abs(e3[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  // e1 = normalize(ref x e3)
  let e1x = ref[1] * e3[2] - ref[2] * e3[1];
  let e1y = ref[2] * e3[0] - ref[0] * e3[2];
  let e1z = ref[0] * e3[1] - ref[1] * e3[0];
  const e1Len = Math.hypot(e1x, e1y, e1z) || 1;
  e1x /= e1Len;
  e1y /= e1Len;
  e1z /= e1Len;
  // e2 = e3 x e1
  const e2x = e3[1] * e1z - e3[2] * e1y;
  const e2y = e3[2] * e1x - e3[0] * e1z;
  const e2z = e3[0] * e1y - e3[1] * e1x;
  return [
    [e1x, e1y, e1z],
    [e2x, e2y, e2z],
    e3,
  ];
}

/**
 * Exact 6x6 Voigt stress transformation matrix M (row-major 36 floats) such that:
 *   sigma_world = M * sigma_local
 *   eps_local   = M^T * eps_world
 *   C_world     = M * C_local * M^T
 * Voigt ordering: [xx, yy, zz, yz, xz, xy].
 */
export function buildVoigtStressMatrix(
  e1: [number, number, number],
  e2: [number, number, number],
  e3: [number, number, number],
): Float64Array {
  // R[worldRow][localCol]
  const R = [
    [e1[0], e2[0], e3[0]],
    [e1[1], e2[1], e3[1]],
    [e1[2], e2[2], e3[2]],
  ];
  const pairs: readonly [number, number][] = [
    [0, 0],
    [1, 1],
    [2, 2],
    [1, 2],
    [0, 2],
    [0, 1],
  ];
  const M = new Float64Array(36);
  for (let row = 0; row < 6; row += 1) {
    const [i, j] = pairs[row]!;
    for (let col = 0; col < 6; col += 1) {
      const [a, b] = pairs[col]!;
      M[row * 6 + col] = a === b ? R[i]![a]! * R[j]![a]! : R[i]![a]! * R[j]![b]! + R[i]![b]! * R[j]![a]!;
    }
  }
  return M;
}

/**
 * Builds both the local transversely isotropic stiffness matrix C_local (print frame)
 * and rotated world stiffness matrix C_world (6x6 row-major Float64Array).
 */
export function buildAnisotropicElasticity(
  eXYMpa: number,
  eZMpa: number,
  nu: number,
  buildUp: [number, number, number],
): { cLocal: Float64Array; cWorld: Float64Array; mSigma: Float64Array } {
  const nuXY = Math.max(0.05, Math.min(0.46, nu));
  // Positive-definite thermodynamic bound for transversely isotropic material:
  // 1 - nuXY - 2 * nuXZ^2 * (Ez / Exy) > 0
  const maxNuXZ = Math.sqrt(Math.max(0.05, ((1 - nuXY) * eXYMpa) / (2 * eZMpa))) * 0.9;
  const nuXZ = Math.min(nuXY, maxNuXZ);

  const s11 = 1 / eXYMpa;
  const s12 = -nuXY / eXYMpa;
  const s13 = -nuXZ / eXYMpa;
  const s33 = 1 / eZMpa;

  // Invert symmetric 3x3 normal compliance matrix [[s11, s12, s13], [s12, s11, s13], [s13, s13, s33]]
  const det =
    s11 * (s11 * s33 - s13 * s13) -
    s12 * (s12 * s33 - s13 * s13) +
    s13 * (s12 * s13 - s11 * s13);
  const invDet = 1 / Math.max(det, 1e-18);

  const c11 = (s11 * s33 - s13 * s13) * invDet;
  const c12 = -(s12 * s33 - s13 * s13) * invDet;
  const c13 = (s12 * s13 - s11 * s13) * invDet;
  const c33 = (s11 * s11 - s12 * s12) * invDet;

  const gXY = eXYMpa / (2 * (1 + nuXY));
  const gXZ = eZMpa / (2 * (1 + nuXZ));

  const cLocal = new Float64Array(36);
  cLocal[0] = c11;
  cLocal[1] = c12;
  cLocal[2] = c13;
  cLocal[6] = c12;
  cLocal[7] = c11;
  cLocal[8] = c13;
  cLocal[12] = c13;
  cLocal[13] = c13;
  cLocal[14] = c33;
  cLocal[21] = gXZ; // yz
  cLocal[28] = gXZ; // xz
  cLocal[35] = gXY; // xy

  const [e1, e2, e3] = buildPrintBasis(buildUp);
  const mSigma = buildVoigtStressMatrix(e1, e2, e3);

  // tmp = M * C_local
  const tmp = new Float64Array(36);
  for (let i = 0; i < 6; i += 1) {
    for (let j = 0; j < 6; j += 1) {
      let sum = 0;
      for (let k = 0; k < 6; k += 1) sum += mSigma[i * 6 + k]! * cLocal[k * 6 + j]!;
      tmp[i * 6 + j] = sum;
    }
  }
  // cWorld = tmp * M^T
  const cWorld = new Float64Array(36);
  for (let i = 0; i < 6; i += 1) {
    for (let j = 0; j < 6; j += 1) {
      let sum = 0;
      for (let k = 0; k < 6; k += 1) sum += tmp[i * 6 + k]! * mSigma[j * 6 + k]!;
      cWorld[i * 6 + j] = sum;
    }
  }

  return { cLocal, cWorld, mSigma };
}

/** Evaluates 6x24 strain-displacement matrix B at natural coords (xi, eta, zeta) for brick (hx, hy, hz). */
function fillBMatrix(
  B: Float64Array,
  xi: number,
  eta: number,
  zeta: number,
  hx: number,
  hy: number,
  hz: number,
): void {
  B.fill(0);
  const inv4Hx = 0.25 / hx;
  const inv4Hy = 0.25 / hy;
  const inv4Hz = 0.25 / hz;
  for (let a = 0; a < 8; a += 1) {
    const [sx, sy, sz] = HEX_SIGNS[a]!;
    const dNx = sx * (1 + sy * eta) * (1 + sz * zeta) * inv4Hx;
    const dNy = (1 + sx * xi) * sy * (1 + sz * zeta) * inv4Hy;
    const dNz = (1 + sx * xi) * (1 + sy * eta) * sz * inv4Hz;
    const c = a * 3;
    // Row 0: eps_xx = du/dx
    B[0 * 24 + c] = dNx;
    // Row 1: eps_yy = dv/dy
    B[1 * 24 + c + 1] = dNy;
    // Row 2: eps_zz = dw/dz
    B[2 * 24 + c + 2] = dNz;
    // Row 3: gamma_yz = dv/dz + dw/dy
    B[3 * 24 + c + 1] = dNz;
    B[3 * 24 + c + 2] = dNy;
    // Row 4: gamma_xz = du/dz + dw/dx
    B[4 * 24 + c] = dNz;
    B[4 * 24 + c + 2] = dNx;
    // Row 5: gamma_xy = du/dy + dv/dx
    B[5 * 24 + c] = dNy;
    B[5 * 24 + c + 1] = dNx;
  }
}

/** Exact 2x2x2 Gauss-integrated 24x24 element stiffness matrix K_e for brick (hx, hy, hz). */
function buildHexStiffnessMatrix(hx: number, hy: number, hz: number, cWorld: Float64Array): Float64Array {
  const Ke = new Float64Array(24 * 24);
  const B = new Float64Array(6 * 24);
  const CB = new Float64Array(6 * 24);
  const weight = (hx * hy * hz) / 8;

  for (let gx = -1; gx <= 1; gx += 2) {
    for (let gy = -1; gy <= 1; gy += 2) {
      for (let gz = -1; gz <= 1; gz += 2) {
        fillBMatrix(B, gx * INV_SQRT3, gy * INV_SQRT3, gz * INV_SQRT3, hx, hy, hz);
        // CB = C_world * B (6x24)
        for (let r = 0; r < 6; r += 1) {
          for (let c = 0; c < 24; c += 1) {
            let sum = 0;
            for (let k = 0; k < 6; k += 1) sum += cWorld[r * 6 + k]! * B[k * 24 + c]!;
            CB[r * 24 + c] = sum;
          }
        }
        // Ke += weight * B^T * CB
        for (let i = 0; i < 24; i += 1) {
          for (let j = i; j < 24; j += 1) {
            let sum = 0;
            for (let k = 0; k < 6; k += 1) sum += B[k * 24 + i]! * CB[k * 24 + j]!;
            const val = sum * weight;
            Ke[i * 24 + j] = Ke[i * 24 + j]! + val;
            if (i !== j) Ke[j * 24 + i] = Ke[j * 24 + i]! + val;
          }
        }
      }
    }
  }
  return Ke;
}

interface VoxelGrid {
  nx: number;
  ny: number;
  nz: number;
  minX: number;
  minY: number;
  minZ: number;
  hx: number;
  hy: number;
  hz: number;
  /** 1 if voxel (ix + nx*(iy + ny*iz)) is solid, else 0. */
  solid: Uint8Array;
}

function chooseGridDims(lx: number, ly: number, lz: number, maxGridCells: number): [number, number, number] {
  const safeX = Math.max(lx, 0.2);
  const safeY = Math.max(ly, 0.2);
  const safeZ = Math.max(lz, 0.2);
  const vol = safeX * safeY * safeZ;
  const baseH = Math.cbrt(vol / Math.max(1000, maxGridCells));

  const clampDim = (len: number): number => Math.max(4, Math.min(44, Math.round(len / baseH)));
  let nx = clampDim(safeX);
  let ny = clampDim(safeY);
  let nz = clampDim(safeZ);

  // Shrink proportionally only if min-4 clamping pushed total cells above budget
  while (nx * ny * nz > maxGridCells * 1.25) {
    if (nx >= ny && nx >= nz && nx > 4) nx -= 1;
    else if (ny >= nx && ny >= nz && ny > 4) ny -= 1;
    else if (nz > 4) nz -= 1;
    else break;
  }
  return [nx, ny, nz];
}

function voxelizeClosedMesh(
  positions: Float32Array,
  indices: Uint32Array,
  maxGridCells: number,
): VoxelGrid {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const lx = Math.max(maxX - minX, 0.2);
  const ly = Math.max(maxY - minY, 0.2);
  const lz = Math.max(maxZ - minZ, 0.2);
  const [nx, ny, nz] = chooseGridDims(lx, ly, lz, maxGridCells);
  const hx = lx / nx;
  const hy = ly / ny;
  const hz = lz / nz;
  const solid = new Uint8Array(nx * ny * nz);

  // Precompute triangle arrays for fast YZ-bucketed X-ray parity scanlines
  const triCount = Math.floor(indices.length / 3);
  const ax = new Float32Array(triCount);
  const ay = new Float32Array(triCount);
  const az = new Float32Array(triCount);
  const bx = new Float32Array(triCount);
  const by = new Float32Array(triCount);
  const bz = new Float32Array(triCount);
  const cx = new Float32Array(triCount);
  const cy = new Float32Array(triCount);
  const cz = new Float32Array(triCount);
  const tMinY = new Float32Array(triCount);
  const tMaxY = new Float32Array(triCount);
  const tMinZ = new Float32Array(triCount);
  const tMaxZ = new Float32Array(triCount);

  for (let t = 0; t < triCount; t += 1) {
    const i0 = indices[t * 3]! * 3;
    const i1 = indices[t * 3 + 1]! * 3;
    const i2 = indices[t * 3 + 2]! * 3;
    const x0 = positions[i0]!;
    const y0 = positions[i0 + 1]!;
    const z0 = positions[i0 + 2]!;
    const x1 = positions[i1]!;
    const y1 = positions[i1 + 1]!;
    const z1 = positions[i1 + 2]!;
    const x2 = positions[i2]!;
    const y2 = positions[i2 + 1]!;
    const z2 = positions[i2 + 2]!;
    ax[t] = x0;
    ay[t] = y0;
    az[t] = z0;
    bx[t] = x1;
    by[t] = y1;
    bz[t] = z1;
    cx[t] = x2;
    cy[t] = y2;
    cz[t] = z2;
    tMinY[t] = Math.min(y0, y1, y2);
    tMaxY[t] = Math.max(y0, y1, y2);
    tMinZ[t] = Math.min(z0, z1, z2);
    tMaxZ[t] = Math.max(z0, z1, z2);
  }

  // Bucket triangles by Z row so each scanline only checks overlapping triangles
  const zBuckets: number[][] = Array.from({ length: nz }, () => []);
  for (let t = 0; t < triCount; t += 1) {
    const z0 = Math.max(0, Math.min(nz - 1, Math.floor((tMinZ[t]! - minZ) / hz)));
    const z1 = Math.max(0, Math.min(nz - 1, Math.floor((tMaxZ[t]! - minZ) / hz)));
    for (let iz = z0; iz <= z1; iz += 1) zBuckets[iz]!.push(t);
  }

  const hits: number[] = [];
  for (let iz = 0; iz < nz; iz += 1) {
    const pz = minZ + (iz + 0.5000137) * hz;
    const bucket = zBuckets[iz]!;
    if (bucket.length === 0) continue;

    for (let iy = 0; iy < ny; iy += 1) {
      const py = minY + (iy + 0.5000271) * hy;
      hits.length = 0;

      for (let bi = 0; bi < bucket.length; bi += 1) {
        const t = bucket[bi]!;
        if (py < tMinY[t]! || py > tMaxY[t]! || pz < tMinZ[t]! || pz > tMaxZ[t]!) continue;
        const y0 = ay[t]!;
        const z0 = az[t]!;
        const e1y = by[t]! - y0;
        const e1z = bz[t]! - z0;
        const e2y = cy[t]! - y0;
        const e2z = cz[t]! - z0;
        const denom = e1y * e2z - e1z * e2y;
        if (Math.abs(denom) < 1e-12) continue;
        const dy = py - y0;
        const dz = pz - z0;
        const u = (dy * e2z - dz * e2y) / denom;
        if (u < 0 || u > 1) continue;
        const v = (e1y * dz - e1z * dy) / denom;
        if (v < 0 || u + v > 1) continue;
        const xHit = ax[t]! + u * (bx[t]! - ax[t]!) + v * (cx[t]! - ax[t]!);
        hits.push(xHit);
      }

      if (hits.length < 2) continue;
      hits.sort((p, q) => p - q);
      const rowBase = nx * (iy + ny * iz);
      for (let h = 0; h + 1 < hits.length; h += 2) {
        const xStart = hits[h]!;
        const xEnd = hits[h + 1]!;
        const ix0 = Math.max(0, Math.floor((xStart - minX) / hx));
        const ix1 = Math.min(nx - 1, Math.floor((xEnd - minX) / hx));
        for (let ix = ix0; ix <= ix1; ix += 1) {
          const px = minX + (ix + 0.5) * hx;
          if (px >= xStart && px <= xEnd) {
            solid[rowBase + ix] = 1;
          }
        }
      }
    }
  }

  // Fallback for ultra-thin features: if very few voxels were filled, also mark triangle-occupied cells
  let count = 0;
  for (let i = 0; i < solid.length; i += 1) count += solid[i]!;
  if (count < 8) {
    for (let t = 0; t < triCount; t += 1) {
      const mx = (ax[t]! + bx[t]! + cx[t]!) / 3;
      const my = (ay[t]! + by[t]! + cy[t]!) / 3;
      const mz = (az[t]! + bz[t]! + cz[t]!) / 3;
      const ix = Math.max(0, Math.min(nx - 1, Math.floor((mx - minX) / hx)));
      const iy = Math.max(0, Math.min(ny - 1, Math.floor((my - minY) / hy)));
      const iz = Math.max(0, Math.min(nz - 1, Math.floor((mz - minZ) / hz)));
      solid[ix + nx * (iy + ny * iz)] = 1;
    }
  }

  // Keep only the largest 6-connected solid component so there are never floating singular islands
  const visited = new Int32Array(solid.length);
  let bestComp = 0;
  let bestSize = 0;
  let compId = 0;
  const queue = new Int32Array(solid.length);
  for (let start = 0; start < solid.length; start += 1) {
    if (!solid[start] || visited[start]) continue;
    compId += 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = compId;
    while (head < tail) {
      const cur = queue[head++]!;
      const ix = cur % nx;
      const rem = (cur - ix) / nx;
      const iy = rem % ny;
      const iz = (rem - iy) / ny;
      if (ix > 0) {
        const nb = cur - 1;
        if (solid[nb] && !visited[nb]) {
          visited[nb] = compId;
          queue[tail++] = nb;
        }
      }
      if (ix + 1 < nx) {
        const nb = cur + 1;
        if (solid[nb] && !visited[nb]) {
          visited[nb] = compId;
          queue[tail++] = nb;
        }
      }
      if (iy > 0) {
        const nb = cur - nx;
        if (solid[nb] && !visited[nb]) {
          visited[nb] = compId;
          queue[tail++] = nb;
        }
      }
      if (iy + 1 < ny) {
        const nb = cur + nx;
        if (solid[nb] && !visited[nb]) {
          visited[nb] = compId;
          queue[tail++] = nb;
        }
      }
      if (iz > 0) {
        const nb = cur - nx * ny;
        if (solid[nb] && !visited[nb]) {
          visited[nb] = compId;
          queue[tail++] = nb;
        }
      }
      if (iz + 1 < nz) {
        const nb = cur + nx * ny;
        if (solid[nb] && !visited[nb]) {
          visited[nb] = compId;
          queue[tail++] = nb;
        }
      }
    }
    if (tail > bestSize) {
      bestSize = tail;
      bestComp = compId;
    }
  }
  if (bestComp > 0) {
    for (let i = 0; i < solid.length; i += 1) {
      if (visited[i] !== bestComp) solid[i] = 0;
    }
  }

  return { nx, ny, nz, minX, minY, minZ, hx, hy, hz, solid };
}

/** Squared distance from point P to triangle (A, B, C) in 3D. */
function pointTriangleDistSq(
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
    const dx = px - (ax + v * abx);
    const dy = py - (ay + v * aby);
    const dz = pz - (az + v * abz);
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
    const dx = px - (ax + w * acx);
    const dy = py - (ay + w * acy);
    const dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    const dx = px - (bx + w * (cx - bx));
    const dy = py - (by + w * (cy - by));
    const dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

function selectNodesNearTriangles(
  nodeCoords: Float32Array,
  numNodes: number,
  isSurfaceNode: Uint8Array,
  triangles: Float32Array,
  tolMm: number,
  exclude?: Uint8Array,
): number[] {
  const numTris = Math.floor(triangles.length / 9);
  if (numTris === 0) return [];

  let tMinX = Infinity;
  let tMinY = Infinity;
  let tMinZ = Infinity;
  let tMaxX = -Infinity;
  let tMaxY = -Infinity;
  let tMaxZ = -Infinity;
  for (let i = 0; i < numTris * 9; i += 3) {
    const x = triangles[i]!;
    const y = triangles[i + 1]!;
    const z = triangles[i + 2]!;
    if (x < tMinX) tMinX = x;
    if (x > tMaxX) tMaxX = x;
    if (y < tMinY) tMinY = y;
    if (y > tMaxY) tMaxY = y;
    if (z < tMinZ) tMinZ = z;
    if (z > tMaxZ) tMaxZ = z;
  }

  const tolSq = tolMm * tolMm;
  const picked: number[] = [];
  const scored: Array<{ node: number; d2: number }> = [];

  for (let n = 0; n < numNodes; n += 1) {
    if (!isSurfaceNode[n] || exclude?.[n]) continue;
    const px = nodeCoords[n * 3]!;
    const py = nodeCoords[n * 3 + 1]!;
    const pz = nodeCoords[n * 3 + 2]!;
    const bdx = px < tMinX ? tMinX - px : px > tMaxX ? px - tMaxX : 0;
    const bdy = py < tMinY ? tMinY - py : py > tMaxY ? py - tMaxY : 0;
    const bdz = pz < tMinZ ? tMinZ - pz : pz > tMaxZ ? pz - tMaxZ : 0;
    const boxD2 = bdx * bdx + bdy * bdy + bdz * bdz;
    if (boxD2 > tolSq * 9) continue;

    let bestD2 = Infinity;
    for (let t = 0; t < numTris; t += 1) {
      const o = t * 9;
      const d2 = pointTriangleDistSq(
        px,
        py,
        pz,
        triangles[o]!,
        triangles[o + 1]!,
        triangles[o + 2]!,
        triangles[o + 3]!,
        triangles[o + 4]!,
        triangles[o + 5]!,
        triangles[o + 6]!,
        triangles[o + 7]!,
        triangles[o + 8]!,
      );
      if (d2 < bestD2) bestD2 = d2;
      if (bestD2 <= tolSq * 0.1) break;
    }
    if (bestD2 <= tolSq) {
      picked.push(n);
    } else if (bestD2 <= tolSq * 9) {
      scored.push({ node: n, d2: bestD2 });
    }
  }

  if (picked.length >= 2) return picked;
  scored.sort((a, b) => a.d2 - b.d2);
  for (let i = 0; i < Math.min(4, scored.length); i += 1) {
    picked.push(scored[i]!.node);
  }
  return picked;
}

/**
 * Runs a full 3D anisotropic linear-elastic FEM stress & snap-fit analysis.
 */
export function solveStressAnalysis(
  input: StressSolveInput,
  onProgress?: (fraction: number) => void,
): StressSolveResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const mat = STRESS_MATERIAL_BY_ID[input.materialId] ?? STRESS_MATERIAL_BY_ID.pla;
  const buildUp = normalize3(input.buildUp);
  const loadDir = normalize3(input.loadDir);
  const maxGridCells = input.maxGridCells ?? 14_000;

  onProgress?.(0.05);
  const grid = voxelizeClosedMesh(input.positions, input.indices, maxGridCells);
  const { nx, ny, nz, minX, minY, minZ, hx, hy, hz, solid } = grid;

  // Compact active voxels and active corner nodes
  const nnx = nx + 1;
  const nny = ny + 1;
  const nnz = nz + 1;
  const gridNodeToCompact = new Int32Array(nnx * nny * nnz).fill(-1);
  const nodeTouchCount = new Uint8Array(nnx * nny * nnz);

  const activeVoxelList: number[] = [];
  for (let iz = 0; iz < nz; iz += 1) {
    for (let iy = 0; iy < ny; iy += 1) {
      for (let ix = 0; ix < nx; ix += 1) {
        const vIdx = ix + nx * (iy + ny * iz);
        if (!solid[vIdx]) continue;
        activeVoxelList.push(vIdx);
        for (let a = 0; a < 8; a += 1) {
          const [dx, dy, dz] = HEX_OFFSETS[a]!;
          const gNode = ix + dx + nnx * (iy + dy + nny * (iz + dz));
          nodeTouchCount[gNode] = nodeTouchCount[gNode]! + 1;
        }
      }
    }
  }

  const voxelCount = activeVoxelList.length;
  if (voxelCount === 0) {
    throw new Error('Could not voxelize the selected body for stress analysis.');
  }

  let numNodes = 0;
  for (let g = 0; g < nodeTouchCount.length; g += 1) {
    if (nodeTouchCount[g]! > 0) {
      gridNodeToCompact[g] = numNodes++;
    }
  }

  const nodeCoords = new Float32Array(numNodes * 3);
  const isSurfaceNode = new Uint8Array(numNodes);
  for (let iz = 0; iz < nnz; iz += 1) {
    const z = minZ + iz * hz;
    for (let iy = 0; iy < nny; iy += 1) {
      const y = minY + iy * hy;
      for (let ix = 0; ix < nnx; ix += 1) {
        const g = ix + nnx * (iy + nny * iz);
        const c = gridNodeToCompact[g]!;
        if (c < 0) continue;
        nodeCoords[c * 3] = minX + ix * hx;
        nodeCoords[c * 3 + 1] = y;
        nodeCoords[c * 3 + 2] = z;
        // Interior nodes are shared by all 8 surrounding solid voxels; surface nodes have < 8
        isSurfaceNode[c] = nodeTouchCount[g]! < 8 ? 1 : 0;
      }
    }
  }

  const elemNodes = new Int32Array(voxelCount * 8);
  for (let e = 0; e < voxelCount; e += 1) {
    const vIdx = activeVoxelList[e]!;
    const ix = vIdx % nx;
    const rem = (vIdx - ix) / nx;
    const iy = rem % ny;
    const iz = (rem - iy) / ny;
    for (let a = 0; a < 8; a += 1) {
      const [dx, dy, dz] = HEX_OFFSETS[a]!;
      const g = ix + dx + nnx * (iy + dy + nny * (iz + dz));
      elemNodes[e * 8 + a] = gridNodeToCompact[g]!;
    }
  }

  onProgress?.(0.18);

  // Select Fixed & Loaded surface nodes
  const snapTolMm = Math.hypot(hx, hy, hz) * 0.72;
  const fixedNodeList = selectNodesNearTriangles(
    nodeCoords,
    numNodes,
    isSurfaceNode,
    input.fixedTriangles,
    snapTolMm,
  );
  if (fixedNodeList.length === 0) {
    throw new Error('Could not match the Fixed face to the body mesh. Pick a larger anchor face.');
  }
  const fixedMask = new Uint8Array(numNodes);
  for (const n of fixedNodeList) fixedMask[n] = 1;

  const loadNodeList = selectNodesNearTriangles(
    nodeCoords,
    numNodes,
    isSurfaceNode,
    input.loadTriangles,
    snapTolMm,
    fixedMask,
  );
  if (loadNodeList.length === 0) {
    throw new Error('Pick a Push / Snap face that is separate from the Fixed anchor face.');
  }

  // Build exact anisotropic 3D elasticity tensor & single 24x24 element stiffness matrix K_e
  const { cLocal, cWorld, mSigma } = buildAnisotropicElasticity(mat.eXYMpa, mat.eZMpa, mat.nu, buildUp);
  const Ke = buildHexStiffnessMatrix(hx, hy, hz, cWorld);

  const dof = numNodes * 3;
  const diag = new Float64Array(dof);
  const keDiag = new Float64Array(24);
  for (let i = 0; i < 24; i += 1) keDiag[i] = Ke[i * 24 + i]!;

  for (let e = 0; e < voxelCount; e += 1) {
    const base = e * 8;
    for (let a = 0; a < 8; a += 1) {
      const n3 = elemNodes[base + a]! * 3;
      const a3 = a * 3;
      diag[n3] = diag[n3]! + keDiag[a3]!;
      diag[n3 + 1] = diag[n3 + 1]! + keDiag[a3 + 1]!;
      diag[n3 + 2] = diag[n3 + 2]! + keDiag[a3 + 2]!;
    }
  }

  // Assemble RHS b cleanly without any ill-conditioned penalty terms!
  // For 'deflection' mode (linear elasticity), solve unit force (1 N) along loadDir so the snap-fit
  // tip deflects and rotates naturally, then scale u and reactionForceN linearly to hit targetDeflMm.
  const b = new Float64Array(dof);
  const isDeflectionMode = input.loadType === 'deflection';
  const targetDeflMm = Math.max(0.01, Math.abs(input.deflectionMm));
  const appliedForceN = Math.max(0.01, Math.abs(input.forceN));
  const solveForceN = isDeflectionMode ? 1.0 : appliedForceN;

  const perNode = solveForceN / loadNodeList.length;
  for (let i = 0; i < loadNodeList.length; i += 1) {
    const n3 = loadNodeList[i]! * 3;
    b[n3] = b[n3]! + perNode * loadDir[0];
    b[n3 + 1] = b[n3 + 1]! + perNode * loadDir[1];
    b[n3 + 2] = b[n3 + 2]! + perNode * loadDir[2];
  }

  // Apply Dirichlet fixed-node mask (ux = uy = uz = 0)
  const invDiag = new Float64Array(dof);
  for (let n = 0; n < numNodes; n += 1) {
    const n3 = n * 3;
    if (fixedMask[n]) {
      b[n3] = 0;
      b[n3 + 1] = 0;
      b[n3 + 2] = 0;
      invDiag[n3] = 0;
      invDiag[n3 + 1] = 0;
      invDiag[n3 + 2] = 0;
    } else {
      invDiag[n3] = diag[n3]! > 1e-12 ? 1 / diag[n3]! : 0;
      invDiag[n3 + 1] = diag[n3 + 1]! > 1e-12 ? 1 / diag[n3 + 1]! : 0;
      invDiag[n3 + 2] = diag[n3 + 2]! > 1e-12 ? 1 / diag[n3 + 2]! : 0;
    }
  }

  // Reusable element scratch buffers for fast matrix-free K*v
  const ue = new Float64Array(24);
  const fe = new Float64Array(24);

  const applyPureK = (x: Float64Array, out: Float64Array) => {
    out.fill(0);
    for (let e = 0; e < voxelCount; e += 1) {
      const base = e * 8;
      for (let a = 0; a < 8; a += 1) {
        const n3 = elemNodes[base + a]! * 3;
        const a3 = a * 3;
        ue[a3] = x[n3]!;
        ue[a3 + 1] = x[n3 + 1]!;
        ue[a3 + 2] = x[n3 + 2]!;
      }
      for (let i = 0; i < 24; i += 1) {
        const rowOff = i * 24;
        let sum = 0;
        for (let j = 0; j < 24; j += 1) sum += Ke[rowOff + j]! * ue[j]!;
        fe[i] = sum;
      }
      for (let a = 0; a < 8; a += 1) {
        const n3 = elemNodes[base + a]! * 3;
        const a3 = a * 3;
        out[n3] = out[n3]! + fe[a3]!;
        out[n3 + 1] = out[n3 + 1]! + fe[a3 + 1]!;
        out[n3 + 2] = out[n3 + 2]! + fe[a3 + 2]!;
      }
    }
  };

  const applySystemA = (x: Float64Array, out: Float64Array) => {
    applyPureK(x, out);
    for (let i = 0; i < fixedNodeList.length; i += 1) {
      const n3 = fixedNodeList[i]! * 3;
      out[n3] = 0;
      out[n3 + 1] = 0;
      out[n3 + 2] = 0;
    }
  };

  // Matrix-Free Jacobi-Preconditioned Conjugate Gradient
  const u = new Float64Array(dof);
  const r = new Float64Array(b);
  const z = new Float64Array(dof);
  const p = new Float64Array(dof);
  const Ap = new Float64Array(dof);

  let rzOld = 0;
  let bNormSq = 0;
  for (let i = 0; i < dof; i += 1) {
    const ri = r[i]!;
    bNormSq += ri * ri;
    const zi = invDiag[i]! * ri;
    z[i] = zi;
    p[i] = zi;
    rzOld += ri * zi;
  }

  const maxIters = 1400;
  const tolSq = Math.max(bNormSq * 1e-12, 1e-20);
  let iters = 0;

  if (bNormSq > 1e-24) {
    for (let k = 0; k < maxIters; k += 1) {
      iters = k + 1;
      applySystemA(p, Ap);
      let pAp = 0;
      for (let i = 0; i < dof; i += 1) pAp += p[i]! * Ap[i]!;
      if (pAp <= 1e-24) break;

      const alpha = rzOld / pAp;
      let rNormSq = 0;
      for (let i = 0; i < dof; i += 1) {
        u[i] = u[i]! + alpha * p[i]!;
        const ri = r[i]! - alpha * Ap[i]!;
        r[i] = ri;
        rNormSq += ri * ri;
      }
      if (rNormSq <= tolSq) break;

      let rzNew = 0;
      for (let i = 0; i < dof; i += 1) {
        const zi = invDiag[i]! * r[i]!;
        z[i] = zi;
        rzNew += r[i]! * zi;
      }
      const beta = rzNew / Math.max(rzOld, 1e-30);
      for (let i = 0; i < dof; i += 1) {
        p[i] = z[i]! + beta * p[i]!;
      }
      rzOld = rzNew;

      if ((k & 31) === 31) {
        onProgress?.(0.22 + Math.min(0.68, (k / maxIters) * 0.68));
      }
    }
  }

  // Exact linear scaling for Snap-Fit Deflection mode:
  // u_scaled achieves exact targetDeflMm along loadDir at the pushed face,
  // and reactionForceN is the exact required snap insertion force in Newtons!
  let reactionForceN = appliedForceN;
  if (isDeflectionMode) {
    let meanDefl = 0;
    for (let i = 0; i < loadNodeList.length; i += 1) {
      const n3 = loadNodeList[i]! * 3;
      meanDefl += u[n3]! * loadDir[0] + u[n3 + 1]! * loadDir[1] + u[n3 + 2]! * loadDir[2];
    }
    meanDefl /= Math.max(1, loadNodeList.length);
    if (meanDefl > 1e-12) {
      const scale = targetDeflMm / meanDefl;
      for (let i = 0; i < dof; i += 1) u[i] = u[i]! * scale;
      reactionForceN = solveForceN * scale;
    } else {
      reactionForceN = 0;
    }
  }

  onProgress?.(0.92);

  // Post-process element stresses at superconvergent brick center (0, 0, 0) in BOTH world & print frame
  const BCenter = new Float64Array(6 * 24);
  fillBMatrix(BCenter, 0, 0, 0, hx, hy, hz);
  const epsWorld = new Float64Array(6);
  const epsLocal = new Float64Array(6);
  const sigLocal = new Float64Array(6);

  const nodeVmSum = new Float64Array(numNodes);
  const nodeFiSum = new Float64Array(numNodes);
  const nodeCount = new Uint8Array(numNodes);

  let maxVonMisesMpa = 0;
  let maxZPeelMpa = 0;
  let maxXYIndex = 0;
  let maxZIndex = 0;
  let maxFailureIndex = 0;

  for (let e = 0; e < voxelCount; e += 1) {
    const base = e * 8;
    for (let a = 0; a < 8; a += 1) {
      const n3 = elemNodes[base + a]! * 3;
      const a3 = a * 3;
      ue[a3] = u[n3]!;
      ue[a3 + 1] = u[n3 + 1]!;
      ue[a3 + 2] = u[n3 + 2]!;
    }
    // epsWorld = BCenter * ue
    for (let rIdx = 0; rIdx < 6; rIdx += 1) {
      let sum = 0;
      const rowOff = rIdx * 24;
      for (let cIdx = 0; cIdx < 24; cIdx += 1) sum += BCenter[rowOff + cIdx]! * ue[cIdx]!;
      epsWorld[rIdx] = sum;
    }
    // epsLocal = M^T * epsWorld
    for (let rIdx = 0; rIdx < 6; rIdx += 1) {
      let sum = 0;
      for (let k = 0; k < 6; k += 1) sum += mSigma[k * 6 + rIdx]! * epsWorld[k]!;
      epsLocal[rIdx] = sum;
    }
    // sigLocal = C_local * epsLocal (exact stress in print coordinate frame!)
    for (let rIdx = 0; rIdx < 6; rIdx += 1) {
      let sum = 0;
      const rowOff = rIdx * 6;
      for (let k = 0; k < 6; k += 1) sum += cLocal[rowOff + k]! * epsLocal[k]!;
      sigLocal[rIdx] = sum;
    }

    const sxx = sigLocal[0]!;
    const syy = sigLocal[1]!;
    const szz = sigLocal[2]!;
    const syz = sigLocal[3]!;
    const sxz = sigLocal[4]!;
    const sxy = sigLocal[5]!;

    const vm = Math.sqrt(
      0.5 * ((sxx - syy) * (sxx - syy) + (syy - szz) * (syy - szz) + (szz - sxx) * (szz - sxx)) +
        3 * (sxy * sxy + syz * syz + sxz * sxz),
    );
    const zPeel = Math.max(0, szz);

    // Anisotropic 3D-print failure check:
    // 1. In-plane layer stress (XY) & overall Von Mises against XY yield strength
    const inPlaneVm = Math.sqrt(sxx * sxx - sxx * syy + syy * syy + 3 * sxy * sxy);
    const xyStressIdx = Math.max(inPlaneVm, vm * 0.85) / mat.yieldXYMpa;
    const xyStrainIdx = Math.max(Math.abs(epsLocal[0]!), Math.abs(epsLocal[1]!)) / mat.maxStrainXY;
    const xyIndex = Math.max(xyStressIdx, xyStrainIdx * 0.85);

    // 2. Z-axis interlaminar delamination (tension pulling layers apart + interlaminar shear)
    let zIndex = 0;
    if (mat.is3dPrinted) {
      const peelIdx = zPeel / mat.yieldZMpa;
      const shearIdx = Math.hypot(sxz, syz) / (0.68 * mat.yieldZMpa);
      const zStrainIdx = Math.max(0, epsLocal[2]!) / mat.maxStrainZ;
      zIndex = Math.max(Math.hypot(peelIdx, shearIdx), zStrainIdx * 0.85);
    }

    const fi = Math.max(xyIndex, zIndex);
    if (vm > maxVonMisesMpa) maxVonMisesMpa = vm;
    if (zPeel > maxZPeelMpa) maxZPeelMpa = zPeel;
    if (xyIndex > maxXYIndex) maxXYIndex = xyIndex;
    if (zIndex > maxZIndex) maxZIndex = zIndex;
    if (fi > maxFailureIndex) maxFailureIndex = fi;

    for (let a = 0; a < 8; a += 1) {
      const n = elemNodes[base + a]!;
      nodeVmSum[n] = nodeVmSum[n]! + vm;
      nodeFiSum[n] = nodeFiSum[n]! + fi;
      nodeCount[n] = nodeCount[n]! + 1;
    }
  }

  const nodeVm = new Float32Array(numNodes);
  const nodeFi = new Float32Array(numNodes);
  let maxDeflectionMm = 0;
  for (let n = 0; n < numNodes; n += 1) {
    const cnt = Math.max(1, nodeCount[n]!);
    nodeVm[n] = nodeVmSum[n]! / cnt;
    nodeFi[n] = nodeFiSum[n]! / cnt;
    const d = Math.hypot(u[n * 3]!, u[n * 3 + 1]!, u[n * 3 + 2]!);
    if (d > maxDeflectionMm) maxDeflectionMm = d;
  }

  // Trilinearly interpolate displacements & stress onto every CAD surface vertex
  const numVerts = Math.floor(input.positions.length / 3);
  const vertexDisplacements = new Float32Array(numVerts * 3);
  const vertexFailureIndex = new Float32Array(numVerts);
  const vertexVonMisesMpa = new Float32Array(numVerts);

  const sampleGridNode = (ix: number, iy: number, iz: number): number => {
    const cx = Math.max(0, Math.min(nx, ix));
    const cy = Math.max(0, Math.min(ny, iy));
    const cz = Math.max(0, Math.min(nz, iz));
    return gridNodeToCompact[cx + nnx * (cy + nny * cz)]!;
  };

  for (let v = 0; v < numVerts; v += 1) {
    const px = input.positions[v * 3]!;
    const py = input.positions[v * 3 + 1]!;
    const pz = input.positions[v * 3 + 2]!;
    const fx = Math.max(0, Math.min(nx - 1e-6, (px - minX) / hx));
    const fy = Math.max(0, Math.min(ny - 1e-6, (py - minY) / hy));
    const fz = Math.max(0, Math.min(nz - 1e-6, (pz - minZ) / hz));
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const ty = fy - iy;
    const tz = fz - iz;

    let wSum = 0;
    let ux = 0;
    let uy = 0;
    let uz = 0;
    let vmAcc = 0;
    let fiAcc = 0;

    for (let a = 0; a < 8; a += 1) {
      const [dx, dy, dz] = HEX_OFFSETS[a]!;
      const c = sampleGridNode(ix + dx, iy + dy, iz + dz);
      if (c < 0) continue;
      const w = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty) * (dz ? tz : 1 - tz);
      wSum += w;
      ux += w * u[c * 3]!;
      uy += w * u[c * 3 + 1]!;
      uz += w * u[c * 3 + 2]!;
      vmAcc += w * nodeVm[c]!;
      fiAcc += w * nodeFi[c]!;
    }

    // Fallback to nearest active neighbor within 1 cell if vertex sits slightly outside voxel boundary
    if (wSum <= 1e-9) {
      let bestC = -1;
      let bestD2 = Infinity;
      for (let dz = -1; dz <= 2; dz += 1) {
        for (let dy = -1; dy <= 2; dy += 1) {
          for (let dx = -1; dx <= 2; dx += 1) {
            const c = sampleGridNode(ix + dx, iy + dy, iz + dz);
            if (c < 0) continue;
            const ddx = nodeCoords[c * 3]! - px;
            const ddy = nodeCoords[c * 3 + 1]! - py;
            const ddz = nodeCoords[c * 3 + 2]! - pz;
            const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestC = c;
            }
          }
        }
      }
      if (bestC >= 0) {
        wSum = 1;
        ux = u[bestC * 3]!;
        uy = u[bestC * 3 + 1]!;
        uz = u[bestC * 3 + 2]!;
        vmAcc = nodeVm[bestC]!;
        fiAcc = nodeFi[bestC]!;
      }
    }

    if (wSum > 1e-9) {
      const invW = 1 / wSum;
      vertexDisplacements[v * 3] = ux * invW;
      vertexDisplacements[v * 3 + 1] = uy * invW;
      vertexDisplacements[v * 3 + 2] = uz * invW;
      vertexVonMisesMpa[v] = vmAcc * invW;
      vertexFailureIndex[v] = fiAcc * invW;
    }
  }

  const safetyFactor = maxFailureIndex > 1e-6 ? Math.min(99, 1 / maxFailureIndex) : 99;
  const dominantMode: 'layer' | 'in-plane' = mat.is3dPrinted && maxZIndex > maxXYIndex ? 'layer' : 'in-plane';

  let verdict: StressVerdict;
  let recommendation: string;
  if (safetyFactor >= 1.5) {
    verdict = 'pass';
    recommendation =
      input.loadType === 'deflection'
        ? `Flexes cleanly in ${mat.shortLabel} (${reactionForceN.toFixed(1)} N snap force).`
        : `Safe under ${appliedForceN.toFixed(1)} N load in ${mat.shortLabel}.`;
  } else if (safetyFactor >= 1.0) {
    verdict = 'marginal';
    recommendation =
      dominantMode === 'layer'
        ? `Close to Z-layer peel limit. Rotate print orientation so stress runs along layers, or add a root fillet.`
        : `Close to yield in ${mat.shortLabel}. Try PETG/Nylon, lengthen the flex arm, or add a root fillet.`;
  } else if (dominantMode === 'layer') {
    verdict = 'delaminate';
    recommendation = `Layers will peel apart in ${mat.shortLabel}! Print flat/rotated 90° so bending runs along XY layers, or switch to PETG/Nylon.`;
  } else {
    verdict = 'snap';
    recommendation = `Exceeds ${mat.shortLabel} yield/strain limit! Add a root fillet, make the clip arm longer/thinner, reduce undercut, or switch to PETG/TPU.`;
  }

  const solveMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);
  onProgress?.(1);

  return {
    vertexDisplacements,
    vertexFailureIndex,
    vertexVonMisesMpa,
    maxVonMisesMpa,
    maxZPeelMpa,
    maxFailureIndex,
    safetyFactor,
    maxDeflectionMm,
    reactionForceN,
    verdict,
    recommendation,
    dominantMode,
    voxelCount,
    gridDims: [nx, ny, nz],
    iterations: iters,
    solveMs,
  };
}
