/**
 * Overhang Angle Analysis / Heatmap (3D Printability).
 * Classifies every triangle of visible solid bodies against each body's Print Up axis
 * and its assigned printer's `maxOverhangDeg` (ignoring bottom build-plate contact faces).
 */
import { create } from 'zustand';
import type { DocumentModel } from '../core/document/types';
import { bodyPrintUpAxis, effectiveLineWidthMm, resolveBodyPrintProfile } from './printProfiles';

export interface OverhangStats {
  marginalAreaMm2: number;
  criticalAreaMm2: number;
  maxAngleDeg: number;
  effectiveThresholdDeg: number;
}

export interface OverhangBodyBuffers {
  bodyId?: string;
  /** Unclipped candidate triangles (with smooth vertex normals) for the per-pixel GPU overhang shader. */
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  upAxis: [number, number, number];
  thresholdDeg: number;
  criticalDeg: number;
}

export interface OverhangOverlayBuffers {
  positions: Float32Array;
  colors: Float32Array;
  /** Per-body split buffers so viewport Move/Scale/Align can transform each body's heatmap in lockstep. */
  byBody: OverhangBodyBuffers[];
  stats: OverhangStats;
}

const STORAGE_WARNINGS_KEY = 'kerno.print.overhangWarnings.v1';
const STORAGE_ALWAYS_KEY = 'kerno.print.overhangAlwaysShow.v1';

function readBoolPref(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'false') return false;
    if (raw === 'true') return true;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function writeBoolPref(key: string, value: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

interface OverhangStore {
  active: boolean;
  /** Master switch for automatic 3D-print overhang warnings (default true). */
  warningsEnabled: boolean;
  /** Keep overhang warnings visible on parts all the time when a Print Profile is active (default true). */
  alwaysShowWarnings: boolean;
  /** `null` = automatically use each body's assigned printer `maxOverhangDeg` (default 45°). */
  thresholdOverrideDeg: number | null;
  stats: OverhangStats | null;
  /** Live overhang warning computed from the fast Sketch Extrude Join preview mesh. */
  extrudePreviewWarn: { maxDeg: number; limitDeg: number } | null;

  open: () => void;
  close: () => void;
  toggle: () => void;
  setWarningsEnabled: (on: boolean) => void;
  setAlwaysShowWarnings: (on: boolean) => void;
  setThresholdOverrideDeg: (deg: number | null) => void;
  setStats: (stats: OverhangStats | null) => void;
  setExtrudePreviewWarn: (warn: { maxDeg: number; limitDeg: number } | null) => void;
}

export const useOverhangStore = create<OverhangStore>((set, get) => ({
  active: false,
  warningsEnabled: readBoolPref(STORAGE_WARNINGS_KEY, true),
  alwaysShowWarnings: readBoolPref(STORAGE_ALWAYS_KEY, true),
  thresholdOverrideDeg: null,
  stats: null,
  extrudePreviewWarn: null,

  open: () => set({ active: true }),
  close: () => set({ active: false, stats: null }),
  toggle: () => {
    if (get().active) get().close();
    else get().open();
  },
  setWarningsEnabled: (warningsEnabled) => {
    writeBoolPref(STORAGE_WARNINGS_KEY, warningsEnabled);
    set({ warningsEnabled });
  },
  setAlwaysShowWarnings: (alwaysShowWarnings) => {
    writeBoolPref(STORAGE_ALWAYS_KEY, alwaysShowWarnings);
    set({ alwaysShowWarnings });
  },
  setThresholdOverrideDeg: (deg) =>
    set({
      thresholdOverrideDeg:
        deg === null ? null : Math.max(15, Math.min(80, Math.round(deg))),
    }),
  setStats: (stats) => set({ stats }),
  setExtrudePreviewWarn: (warn) => {
    const prev = get().extrudePreviewWarn;
    if (
      prev === warn ||
      (prev && warn && prev.maxDeg === warn.maxDeg && prev.limitDeg === warn.limitDeg)
    ) {
      return;
    }
    set({ extrudePreviewWarn: warn });
  },
}));

/**
 * Compute overhang angle from vertical (`0°` = vertical wall, `45°` = 45° overhang, `90°` = horizontal ceiling)
 * for a face normal `n` relative to a unit `upAxis`. Returns `0` for upward-facing triangles.
 */
export function overhangAngleFromVerticalDeg(
  nx: number,
  ny: number,
  nz: number,
  upAxis: readonly [number, number, number],
): number {
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-8) return 0;
  const dot = (nx * upAxis[0] + ny * upAxis[1] + nz * upAxis[2]) / nLen;
  if (dot >= 0) return 0;
  const clamped = Math.min(1, Math.max(0, -dot));
  return (Math.asin(clamped) * 180) / Math.PI;
}

/** Map an overhang angle (deg from vertical) to a high-contrast RGB gradient from electric amber -> orange -> crimson. */
function overhangColorForAngle(
  angleDeg: number,
  thresholdDeg: number,
  criticalDeg: number,
): [number, number, number] {
  const span = Math.max(1, criticalDeg - thresholdDeg);
  const t = Math.max(0, Math.min(1, (angleDeg - thresholdDeg) / span));
  // t=0: electric yellow-amber (#facc15 = 0.98, 0.80, 0.08)
  // t=0.5: vivid orange (#f97316 = 0.98, 0.45, 0.09)
  // t=1: high-contrast crimson-magenta (#ff1e4d = 1.00, 0.12, 0.30)
  if (t <= 0.5) {
    const u = t * 2;
    return [0.98, 0.8 + (0.45 - 0.8) * u, 0.08 + (0.09 - 0.08) * u];
  }
  const u = (t - 0.5) * 2;
  return [0.98 + (1.0 - 0.98) * u, 0.45 + (0.12 - 0.45) * u, 0.09 + (0.3 - 0.09) * u];
}

/**
 * Computes interior-angle-weighted smooth vertex normals for a face mesh, welding
 * coincident vertices by 3D position (with a 45° crease guard) so BOTH indexed B-Rep
 * faces AND non-indexed Manifold drag meshes get silky-smooth, bias-free normals
 * without hard color banding or diagonal front-vs-back tilt.
 */
function computeAngleWeightedFaceNormals(
  pos: Float32Array,
  idx: Uint32Array,
): Float32Array {
  const triCount = Math.floor(idx.length / 3);
  const triN = new Float32Array(triCount * 3);
  const triW = new Float32Array(triCount * 3);
  const byPos = new Map<string, number[]>();
  const vertKeys = new Array<string>(Math.floor(pos.length / 3));

  const keyFor = (vi: number): string => {
    let k = vertKeys[vi];
    if (k === undefined) {
      const i = vi * 3;
      k = `${Math.round(pos[i]! * 1e3)},${Math.round(pos[i + 1]! * 1e3)},${Math.round(pos[i + 2]! * 1e3)}`;
      vertKeys[vi] = k;
    }
    return k;
  };

  for (let t = 0; t < triCount; t += 1) {
    const v0 = idx[t * 3]!;
    const v1 = idx[t * 3 + 1]!;
    const v2 = idx[t * 3 + 2]!;
    const i0 = v0 * 3;
    const i1 = v1 * 3;
    const i2 = v2 * 3;
    const ax = pos[i0]!, ay = pos[i0 + 1]!, az = pos[i0 + 2]!;
    const bx = pos[i1]!, by = pos[i1 + 1]!, bz = pos[i1 + 2]!;
    const cx = pos[i2]!, cy = pos[i2 + 1]!, cz = pos[i2 + 2]!;

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const bcx = cx - bx, bcy = cy - by, bcz = cz - bz;

    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const twiceArea = Math.hypot(nx, ny, nz);
    if (twiceArea < 1e-10) continue;
    const fnx = nx / twiceArea;
    const fny = ny / twiceArea;
    const fnz = nz / twiceArea;

    const lAB = Math.hypot(abx, aby, abz);
    const lAC = Math.hypot(acx, acy, acz);
    const lBC = Math.hypot(bcx, bcy, bcz);
    if (lAB < 1e-10 || lAC < 1e-10 || lBC < 1e-10) continue;

    const cos0 = Math.max(-1, Math.min(1, (abx * acx + aby * acy + abz * acz) / (lAB * lAC)));
    const cos1 = Math.max(-1, Math.min(1, (-abx * bcx - aby * bcy - abz * bcz) / (lAB * lBC)));
    const cos2 = Math.max(-1, Math.min(1, (acx * bcx + acy * bcy + acz * bcz) / (lAC * lBC)));

    triN[t * 3] = fnx;
    triN[t * 3 + 1] = fny;
    triN[t * 3 + 2] = fnz;
    triW[t * 3] = Math.acos(cos0);
    triW[t * 3 + 1] = Math.acos(cos1);
    triW[t * 3 + 2] = Math.acos(cos2);

    // Register (triIndex * 3 + corner) at each welded 3D position
    const corners = [v0, v1, v2];
    for (let c = 0; c < 3; c += 1) {
      const k = keyFor(corners[c]!);
      let list = byPos.get(k);
      if (!list) {
        list = [];
        byPos.set(k, list);
      }
      list.push(t * 3 + c);
    }
  }

  // Crease threshold ~45° so smooth curved walls blend across non-indexed Manifold triangles
  // while sharp 90° edges (box walls, flat caps) stay crisp.
  const smoothCos = Math.cos((45 * Math.PI) / 180);
  const norms = new Float32Array(pos.length);

  for (let t = 0; t < triCount; t += 1) {
    const fnx = triN[t * 3]!;
    const fny = triN[t * 3 + 1]!;
    const fnz = triN[t * 3 + 2]!;
    if (fnx === 0 && fny === 0 && fnz === 0) continue;

    for (let c = 0; c < 3; c += 1) {
      const vi = idx[t * 3 + c]!;
      const k = keyFor(vi);
      const list = byPos.get(k);
      let sx = 0;
      let sy = 0;
      let sz = 0;
      if (list) {
        for (let m = 0; m < list.length; m += 1) {
          const entry = list[m]!;
          const ot = Math.floor(entry / 3);
          const onx = triN[ot * 3]!;
          const ony = triN[ot * 3 + 1]!;
          const onz = triN[ot * 3 + 2]!;
          if (fnx * onx + fny * ony + fnz * onz >= smoothCos) {
            const w = triW[entry]!;
            sx += onx * w;
            sy += ony * w;
            sz += onz * w;
          }
        }
      }
      const len = Math.hypot(sx, sy, sz);
      const outI = vi * 3;
      if (len > 1e-8) {
        norms[outI] = sx / len;
        norms[outI + 1] = sy / len;
        norms[outI + 2] = sz / len;
      } else {
        norms[outI] = fnx;
        norms[outI + 1] = fny;
        norms[outI + 2] = fnz;
      }
    }
  }
  return norms;
}

/**
 * Build smooth per-vertex-colored triangle buffers highlighting marginal (amber) and critical (crimson)
 * overhangs across all visible solid bodies (using smooth vertex normals when available so curved arches
 * and teardrops are 100% symmetric with zero flat-quad snapping bias).
 */
export function computeOverhangOverlay(
  solids: readonly {
    bodyId?: string;
    minAlongUpOverride?: number;
    faces: readonly { positions: Float32Array; normals?: Float32Array; indices: Uint32Array }[];
  }[],
  doc: Pick<DocumentModel, 'bodies' | 'printProfiles'>,
  thresholdOverrideDeg: number | null,
): OverhangOverlayBuffers {
  const outPos: number[] = [];
  const outCol: number[] = [];
  const byBody: OverhangBodyBuffers[] = [];
  let marginalAreaMm2 = 0;
  let criticalAreaMm2 = 0;
  let maxAngleDeg = 0;
  let effectiveThresholdDeg = thresholdOverrideDeg ?? 45;

  for (const solid of solids) {
    const bodyId = solid.bodyId;
    if (bodyId && doc.bodies[bodyId]?.visible === false) continue;
    const bodyPos: number[] = [];
    const bodyNrm: number[] = [];
    const bodyCol: number[] = [];

    const up = bodyId ? bodyPrintUpAxis(doc.bodies[bodyId]) : ([0, 0, 1] as [number, number, number]);
    const resolved = bodyId ? resolveBodyPrintProfile(doc, bodyId) : null;
    const thresholdDeg =
      thresholdOverrideDeg ??
      (resolved && Number.isFinite(resolved.profile.printer.maxOverhangDeg)
        ? resolved.profile.printer.maxOverhangDeg
        : 45);
    effectiveThresholdDeg = thresholdDeg;
    const criticalDeg = Math.min(85, thresholdDeg + 10);
    // Any downward-facing overhang strip narrower than half a line width (e.g. ~0.21 mm on a
    // 0.4 mm nozzle) prints as a single <=45° layer step without supports — ignore hairline strips.
    const halfLineWidthMm = resolved ? 0.5 * effectiveLineWidthMm(resolved.profile) : 0.21;

    // Find lowest Z along Print Up so bottom build-plate contact faces are not flagged as overhangs.
    let minAlongUp =
      typeof solid.minAlongUpOverride === 'number' && Number.isFinite(solid.minAlongUpOverride)
        ? solid.minAlongUpOverride
        : Infinity;
    if (!Number.isFinite(minAlongUp)) {
      for (const face of solid.faces) {
        const pos = face.positions;
        for (let i = 0; i + 2 < pos.length; i += 3) {
          const h = pos[i]! * up[0] + pos[i + 1]! * up[1] + pos[i + 2]! * up[2];
          if (h < minAlongUp) minAlongUp = h;
        }
      }
    }
    if (!Number.isFinite(minAlongUp)) continue;

    const ptKey = (x: number, y: number, z: number): string =>
      `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;

    for (const face of solid.faces) {
      const pos = face.positions;
      const idx = face.indices;
      // Compute unbiased angle-weighted vertex normals from triangle geometry so diagonal
      // quad splits on straight extrusions and fillets never tilt front vs back normals.
      const nrm = computeAngleWeightedFaceNormals(pos, idx);
      const facePos: number[] = [];
      const faceCol: number[] = [];
      const faceRawPos: number[] = [];
      const faceRawNrm: number[] = [];
      let faceMarginalArea = 0;
      let faceCriticalArea = 0;
      let faceMaxAngle = 0;
      const edgeCounts = new Map<string, { count: number; len: number }>();
      const addEdge = (
        x0: number, y0: number, z0: number,
        x1: number, y1: number, z1: number,
      ) => {
        const len = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
        if (len < 1e-6) return;
        const k0 = ptKey(x0, y0, z0);
        const k1 = ptKey(x1, y1, z1);
        const ek = k0 < k1 ? `${k0}|${k1}` : `${k1}|${k0}`;
        const prev = edgeCounts.get(ek);
        if (prev) prev.count += 1;
        else edgeCounts.set(ek, { count: 1, len });
      };

      for (let t = 0; t + 2 < idx.length; t += 3) {
        const i0 = idx[t]! * 3;
        const i1 = idx[t + 1]! * 3;
        const i2 = idx[t + 2]! * 3;
        const ax = pos[i0]!;
        const ay = pos[i0 + 1]!;
        const az = pos[i0 + 2]!;
        const bx = pos[i1]!;
        const by = pos[i1 + 1]!;
        const bz = pos[i1 + 2]!;
        const cx = pos[i2]!;
        const cy = pos[i2 + 1]!;
        const cz = pos[i2 + 2]!;

        const e1x = bx - ax;
        const e1y = by - ay;
        const e1z = bz - az;
        const e2x = cx - ax;
        const e2y = cy - ay;
        const e2z = cz - az;
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const twiceArea = Math.hypot(nx, ny, nz);
        if (twiceArea < 1e-8) continue;

        const invLen = 1 / twiceArea;
        const fnx = nx * invLen;
        const fny = ny * invLen;
        const fnz = nz * invLen;
        const vertNormal = (idx3: number): [number, number, number] => {
          if (!nrm) return [fnx, fny, fnz];
          const vnx = nrm[idx3]!;
          const vny = nrm[idx3 + 1]!;
          const vnz = nrm[idx3 + 2]!;
          const len = Math.hypot(vnx, vny, vnz);
          if (len < 1e-6) return [fnx, fny, fnz];
          return [vnx / len, vny / len, vnz / len];
        };
        const n0 = vertNormal(i0);
        const n1 = vertNormal(i1);
        const n2 = vertNormal(i2);
        const a0 = overhangAngleFromVerticalDeg(n0[0], n0[1], n0[2], up);
        const a1 = overhangAngleFromVerticalDeg(n1[0], n1[1], n1[2], up);
        const a2 = overhangAngleFromVerticalDeg(n2[0], n2[1], n2[2], up);
        const iso = thresholdDeg + 0.5;
        const vertMax = Math.max(a0, a1, a2);
        if (vertMax < thresholdDeg - 1.5) continue;

        // Ignore triangles resting directly on the build plate (within 0.08 mm of minAlongUp).
        const h0 = ax * up[0] + ay * up[1] + az * up[2];
        const h1 = bx * up[0] + by * up[1] + bz * up[2];
        const h2 = cx * up[0] + cy * up[1] + cz * up[2];
        if (
          Math.abs(h0 - minAlongUp) < 0.08 &&
          Math.abs(h1 - minAlongUp) < 0.08 &&
          Math.abs(h2 - minAlongUp) < 0.08
        ) {
          continue;
        }

        // Preserve the unclipped original triangle + smooth vertex normals for the GPU
        // per-pixel fragment shader so curved/teardrop walls never get jagged diagonal shards.
        faceRawPos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
        faceRawNrm.push(n0[0], n0[1], n0[2], n1[0], n1[1], n1[2], n2[0], n2[1], n2[2]);

        if (vertMax < iso) continue;

        const emitTri = (
          p0x: number, p0y: number, p0z: number, v0: number,
          p1x: number, p1y: number, p1z: number, v1: number,
          p2x: number, p2y: number, p2z: number, v2: number,
        ) => {
          const u1x = p1x - p0x, u1y = p1y - p0y, u1z = p1z - p0z;
          const u2x = p2x - p0x, u2y = p2y - p0y, u2z = p2z - p0z;
          const subTwiceArea = Math.hypot(
            u1y * u2z - u1z * u2y,
            u1z * u2x - u1x * u2z,
            u1x * u2y - u1y * u2x,
          );
          if (subTwiceArea < 1e-8) return;
          const subArea = subTwiceArea * 0.5;
          const subMax = Math.max(v0, v1, v2);
          if (subMax > faceMaxAngle) faceMaxAngle = subMax;
          const avgAngle = (v0 + v1 + v2) / 3;
          if (avgAngle >= criticalDeg) faceCriticalArea += subArea;
          else faceMarginalArea += subArea;
          addEdge(p0x, p0y, p0z, p1x, p1y, p1z);
          addEdge(p1x, p1y, p1z, p2x, p2y, p2z);
          addEdge(p2x, p2y, p2z, p0x, p0y, p0z);
          const c0 = overhangColorForAngle(v0, thresholdDeg, criticalDeg);
          const c1 = overhangColorForAngle(v1, thresholdDeg, criticalDeg);
          const c2 = overhangColorForAngle(v2, thresholdDeg, criticalDeg);
          facePos.push(p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z);
          faceCol.push(c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]);
        };

        // Exact iso-line clipping at `iso = thresholdDeg + 0.5`: splits triangles straddling
        // the threshold so coarse cylinders and fine tori meet seamlessly along the same contour.
        const in0 = a0 >= iso;
        const in1 = a1 >= iso;
        const in2 = a2 >= iso;
        const inCount = (in0 ? 1 : 0) + (in1 ? 1 : 0) + (in2 ? 1 : 0);
        if (inCount === 3) {
          emitTri(ax, ay, az, a0, bx, by, bz, a1, cx, cy, cz, a2);
        } else {
          // Rotate vertices cyclically (preserving winding) so the lone inside/outside vertex is first.
          type Vtx = [number, number, number, number];
          let vA: Vtx = [ax, ay, az, a0];
          let vB: Vtx = [bx, by, bz, a1];
          let vC: Vtx = [cx, cy, cz, a2];
          const lerpV = (p: Vtx, q: Vtx): Vtx => {
            const denom = q[3] - p[3];
            const t = Math.abs(denom) > 1e-9 ? Math.max(0, Math.min(1, (iso - p[3]) / denom)) : 0.5;
            return [
              p[0] + (q[0] - p[0]) * t,
              p[1] + (q[1] - p[1]) * t,
              p[2] + (q[2] - p[2]) * t,
              iso,
            ];
          };
          if (inCount === 1) {
            if (in1) { vA = [bx, by, bz, a1]; vB = [cx, cy, cz, a2]; vC = [ax, ay, az, a0]; }
            else if (in2) { vA = [cx, cy, cz, a2]; vB = [ax, ay, az, a0]; vC = [bx, by, bz, a1]; }
            const pAB = lerpV(vA, vB);
            const pAC = lerpV(vA, vC);
            emitTri(vA[0], vA[1], vA[2], vA[3], pAB[0], pAB[1], pAB[2], pAB[3], pAC[0], pAC[1], pAC[2], pAC[3]);
          } else if (inCount === 2) {
            // Put the lone OUTSIDE vertex first (vA), so vB and vC are inside.
            if (!in1) { vA = [bx, by, bz, a1]; vB = [cx, cy, cz, a2]; vC = [ax, ay, az, a0]; }
            else if (!in2) { vA = [cx, cy, cz, a2]; vB = [ax, ay, az, a0]; vC = [bx, by, bz, a1]; }
            const pAB = lerpV(vA, vB);
            const pAC = lerpV(vA, vC);
            emitTri(vB[0], vB[1], vB[2], vB[3], vC[0], vC[1], vC[2], vC[3], pAC[0], pAC[1], pAC[2], pAC[3]);
            emitTri(vB[0], vB[1], vB[2], vB[3], pAC[0], pAC[1], pAC[2], pAC[3], pAB[0], pAB[1], pAB[2], pAB[3]);
          }
        }
      }

      if (facePos.length === 0) continue;
      const faceArea = faceMarginalArea + faceCriticalArea;
      let boundaryPerim = 0;
      for (const e of edgeCounts.values()) {
        if (e.count === 1) boundaryPerim += e.len;
      }
      const stripWidthMm = boundaryPerim > 1e-6 ? (2 * faceArea) / boundaryPerim : 0;
      if (stripWidthMm <= halfLineWidthMm + 1e-4) continue;

      if (faceMaxAngle > maxAngleDeg) maxAngleDeg = faceMaxAngle;
      marginalAreaMm2 += faceMarginalArea;
      criticalAreaMm2 += faceCriticalArea;
      for (let k = 0; k < facePos.length; k += 1) {
        outPos.push(facePos[k]!);
        outCol.push(faceCol[k]!);
        bodyCol.push(faceCol[k]!);
      }
      for (let k = 0; k < faceRawPos.length; k += 1) {
        bodyPos.push(faceRawPos[k]!);
        bodyNrm.push(faceRawNrm[k]!);
      }
    }
    if (bodyPos.length > 0) {
      byBody.push({
        bodyId,
        positions: new Float32Array(bodyPos),
        normals: new Float32Array(bodyNrm),
        colors: new Float32Array(bodyCol),
        upAxis: [up[0], up[1], up[2]],
        thresholdDeg,
        criticalDeg,
      });
    }
  }

  return {
    positions: new Float32Array(outPos),
    colors: new Float32Array(outCol),
    byBody,
    stats: {
      marginalAreaMm2,
      criticalAreaMm2,
      maxAngleDeg,
      effectiveThresholdDeg,
    },
  };
}

function pointInTriangle3D(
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
  tol: number,
): boolean {
  const v0x = cx - ax;
  const v0y = cy - ay;
  const v0z = cz - az;
  const v1x = bx - ax;
  const v1y = by - ay;
  const v1z = bz - az;
  const v2x = px - ax;
  const v2y = py - ay;
  const v2z = pz - az;

  const dot00 = v0x * v0x + v0y * v0y + v0z * v0z;
  const dot01 = v0x * v1x + v0y * v1y + v0z * v1z;
  const dot02 = v0x * v2x + v0y * v2y + v0z * v2z;
  const dot11 = v1x * v1x + v1y * v1y + v1z * v1z;
  const dot12 = v1x * v2x + v1y * v2y + v1z * v2z;

  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-12) return false;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  const w = 1 - u - v;
  const pad = Math.min(0.05, tol / Math.max(Math.sqrt(dot00), Math.sqrt(dot11), 1e-3));
  return u >= -pad && v >= -pad && w >= -pad;
}

/**
 * Filter out downward-facing cap triangles of a Join preview tool prism that lie flush
 * against an opposing upward-facing face of `hostFaces`. Once the Boolean union runs, those
 * interface faces disappear inside the solid and are NOT real print overhangs.
 *
 * Triangles that extend past the host face (cantilevers), sit sideways, or slope as overhangs
 * are kept so genuine overhang warnings still fire.
 */
export function filterSupportedJoinTriangles(
  previewFaces: readonly { positions: Float32Array; normals?: Float32Array; indices: Uint32Array }[],
  hostFaces: readonly { positions: Float32Array; normals?: Float32Array; indices: Uint32Array }[],
  upAxis: readonly [number, number, number] = [0, 0, 1],
  planeTol = 0.15,
): { positions: Float32Array; normals?: Float32Array; indices: Uint32Array }[] {
  const uLen = Math.hypot(upAxis[0], upAxis[1], upAxis[2]) || 1;
  const ux = upAxis[0] / uLen;
  const uy = upAxis[1] / uLen;
  const uz = upAxis[2] / uLen;

  // Collect only upward-facing host triangles (capable of supporting a downward preview cap).
  interface UpTri {
    ax: number; ay: number; az: number;
    bx: number; by: number; bz: number;
    cx: number; cy: number; cz: number;
    nx: number; ny: number; nz: number;
    d: number;
  }
  const hostUp: UpTri[] = [];
  for (const hf of hostFaces) {
    const p = hf.positions;
    const idx = hf.indices;
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const i0 = idx[t]! * 3;
      const i1 = idx[t + 1]! * 3;
      const i2 = idx[t + 2]! * 3;
      const ax = p[i0]!, ay = p[i0 + 1]!, az = p[i0 + 2]!;
      const bx = p[i1]!, by = p[i1 + 1]!, bz = p[i1 + 2]!;
      const cx = p[i2]!, cy = p[i2 + 1]!, cz = p[i2 + 2]!;
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-8) continue;
      nx /= len; ny /= len; nz /= len;
      if (nx * ux + ny * uy + nz * uz < 0.05) continue;
      hostUp.push({ ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz, d: nx * ax + ny * ay + nz * az });
    }
  }
  if (hostUp.length === 0) return previewFaces.slice();

  const isSupportedPoint = (px: number, py: number, pz: number, tnx: number, tny: number, tnz: number): boolean => {
    for (let i = 0; i < hostUp.length; i += 1) {
      const h = hostUp[i]!;
      if (h.nx * tnx + h.ny * tny + h.nz * tnz > -0.95) continue;
      const dist = Math.abs(h.nx * px + h.ny * py + h.nz * pz - h.d);
      if (dist > planeTol) continue;
      if (pointInTriangle3D(px, py, pz, h.ax, h.ay, h.az, h.bx, h.by, h.bz, h.cx, h.cy, h.cz, planeTol)) {
        return true;
      }
    }
    return false;
  };

  const out: { positions: Float32Array; normals?: Float32Array; indices: Uint32Array }[] = [];
  for (const pf of previewFaces) {
    const p = pf.positions;
    const idx = pf.indices;
    const kept: number[] = [];
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const v0 = idx[t]!;
      const v1 = idx[t + 1]!;
      const v2 = idx[t + 2]!;
      const i0 = v0 * 3, i1 = v1 * 3, i2 = v2 * 3;
      const ax = p[i0]!, ay = p[i0 + 1]!, az = p[i0 + 2]!;
      const bx = p[i1]!, by = p[i1 + 1]!, bz = p[i1 + 2]!;
      const cx = p[i2]!, cy = p[i2 + 1]!, cz = p[i2 + 2]!;
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-8) continue;
      nx /= len; ny /= len; nz /= len;

      // Only downward-facing triangles can be supported by an opposing upward host face.
      if (nx * ux + ny * uy + nz * uz < -0.05) {
        const mx = (ax + bx + cx) / 3;
        const my = (ay + by + cy) / 3;
        const mz = (az + bz + cz) / 3;
        const eps = 0.02;
        const allSupported =
          isSupportedPoint(mx, my, mz, nx, ny, nz) &&
          isSupportedPoint(ax + (mx - ax) * eps, ay + (my - ay) * eps, az + (mz - az) * eps, nx, ny, nz) &&
          isSupportedPoint(bx + (mx - bx) * eps, by + (my - by) * eps, bz + (mz - bz) * eps, nx, ny, nz) &&
          isSupportedPoint(cx + (mx - cx) * eps, cy + (my - cy) * eps, cz + (mz - cz) * eps, nx, ny, nz);
        if (allSupported) continue;
      }
      kept.push(v0, v1, v2);
    }
    if (kept.length > 0) {
      out.push({
        positions: p,
        normals: pf.normals,
        indices: new Uint32Array(kept),
      });
    }
  }
  return out;
}

export interface OverhangFaceInput {
  positions: Float32Array;
  normals?: Float32Array;
  indices: Uint32Array;
  geomType?: string;
  cylinder?: {
    origin: readonly [number, number, number];
    axis: readonly [number, number, number];
    radius: number;
  };
}

export interface OverhangSolidInput {
  bodyId?: string;
  faces: readonly OverhangFaceInput[];
}

interface FaceFootprint {
  geomType: string;
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  maxExtent: number;
  area: number;
  plane?: { nx: number; ny: number; nz: number; d: number };
  cylinder?: {
    origin: readonly [number, number, number];
    axis: readonly [number, number, number];
    radius: number;
  };
}

function computeFaceFootprint(face: OverhangFaceInput): FaceFootprint {
  const pos = face.positions;
  const idx = face.indices;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i + 2 < pos.length; i += 3) {
    const x = pos[i]!;
    const y = pos[i + 1]!;
    const z = pos[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  let area = 0;
  let sx = 0, sy = 0, sz = 0;
  let cx = 0, cy = 0, cz = 0;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const i0 = idx[t]! * 3;
    const i1 = idx[t + 1]! * 3;
    const i2 = idx[t + 2]! * 3;
    const ax = pos[i0]!, ay = pos[i0 + 1]!, az = pos[i0 + 2]!;
    const bx = pos[i1]!, by = pos[i1 + 1]!, bz = pos[i1 + 2]!;
    const cx0 = pos[i2]!, cy0 = pos[i2 + 1]!, cz0 = pos[i2 + 2]!;
    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx0 - ax, e2y = cy0 - ay, e2z = cz0 - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const twiceArea = Math.hypot(nx, ny, nz);
    if (twiceArea < 1e-10) continue;
    const triArea = twiceArea * 0.5;
    area += triArea;
    sx += nx;
    sy += ny;
    sz += nz;
    cx += ((ax + bx + cx0) / 3) * triArea;
    cy += ((ay + by + cy0) / 3) * triArea;
    cz += ((az + bz + cz0) / 3) * triArea;
  }
  let plane: FaceFootprint['plane'];
  if ((face.geomType === 'plane' || !face.geomType) && area > 1e-8) {
    const nLen = Math.hypot(sx, sy, sz);
    if (nLen > 1e-8) {
      const nx = sx / nLen;
      const ny = sy / nLen;
      const nz = sz / nLen;
      const d = (nx * cx + ny * cy + nz * cz) / area;
      plane = { nx, ny, nz, d };
    }
  }
  const maxExtent = Number.isFinite(minX)
    ? Math.max(maxX - minX, maxY - minY, maxZ - minZ, 0)
    : 0;
  return {
    geomType: face.geomType ?? '',
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
    maxExtent,
    area,
    plane,
    cylinder: face.cylinder,
  };
}

function isUnchangedOrTrimmedSubset(after: FaceFootprint, before: FaceFootprint): boolean {
  if (after.geomType && before.geomType && after.geomType !== before.geomType) {
    return false;
  }
  if (!Number.isFinite(after.minX) || !Number.isFinite(before.minX)) {
    return false;
  }

  const isPlane = after.geomType === 'plane' || before.geomType === 'plane';
  if (isPlane) {
    if (!after.plane || !before.plane) return false;
    const dot =
      after.plane.nx * before.plane.nx +
      after.plane.ny * before.plane.ny +
      after.plane.nz * before.plane.nz;
    if (dot < 0.999) return false;
    if (Math.abs(after.plane.d - before.plane.d) > 0.1) return false;
    const bboxTol = 0.05;
    if (
      after.minX < before.minX - bboxTol ||
      after.maxX > before.maxX + bboxTol ||
      after.minY < before.minY - bboxTol ||
      after.maxY > before.maxY + bboxTol ||
      after.minZ < before.minZ - bboxTol ||
      after.maxZ > before.maxZ + bboxTol
    ) {
      return false;
    }
    const areaTol = Math.max(0.05, 0.005 * before.area);
    return after.area <= before.area + areaTol;
  }

  if (after.cylinder && before.cylinder) {
    if (Math.abs(after.cylinder.radius - before.cylinder.radius) > 0.05) return false;
    const aAxis = after.cylinder.axis;
    const bAxis = before.cylinder.axis;
    const axisDot = Math.abs(
      aAxis[0] * bAxis[0] + aAxis[1] * bAxis[1] + aAxis[2] * bAxis[2],
    );
    if (axisDot < 0.999) return false;
    const dx = after.cylinder.origin[0] - before.cylinder.origin[0];
    const dy = after.cylinder.origin[1] - before.cylinder.origin[1];
    const dz = after.cylinder.origin[2] - before.cylinder.origin[2];
    const along = dx * bAxis[0] + dy * bAxis[1] + dz * bAxis[2];
    const perpX = dx - along * bAxis[0];
    const perpY = dy - along * bAxis[1];
    const perpZ = dz - along * bAxis[2];
    if (Math.hypot(perpX, perpY, perpZ) > 0.05) return false;
  }

  // Curved faces (cylinders, cones, fillets, NURBS) can have slightly coarser chordal
  // tessellation during interactive drag previews than the committed full-resolution solid.
  const bboxTol = Math.max(0.5, 0.03 * Math.max(after.maxExtent, before.maxExtent));
  if (
    after.minX < before.minX - bboxTol ||
    after.maxX > before.maxX + bboxTol ||
    after.minY < before.minY - bboxTol ||
    after.maxY > before.maxY + bboxTol ||
    after.minZ < before.minZ - bboxTol ||
    after.maxZ > before.maxZ + bboxTol
  ) {
    return false;
  }
  const areaTol = Math.max(1.0, 0.06 * before.area);
  return after.area <= before.area + areaTol;
}

/**
 * Compute an overhang warning ONLY for faces introduced, moved, or enlarged by a live
 * preview operation (`afterSolids`) compared to the committed solid (`beforeSolids`).
 *
 * Pre-existing unchanged (or merely trimmed/shortened) overhanging faces elsewhere on the
 * same body (such as an earlier horizontal circular hole) are excluded so pulling a
 * vertical wall or chamfering a top edge never falsely warns about unrelated overhangs.
 */
export function computeIntroducedOverhangWarning(
  afterSolids: readonly OverhangSolidInput[],
  beforeSolids: readonly OverhangSolidInput[],
  doc: Pick<DocumentModel, 'bodies' | 'printProfiles'>,
  limitDeg: number,
): { maxDeg: number; limitDeg: number } | null {
  if (afterSolids.length === 0) return null;

  const beforeByBody = new Map<string, OverhangSolidInput>();
  for (const bs of beforeSolids) {
    if (bs.bodyId) beforeByBody.set(bs.bodyId, bs);
  }

  const filteredSolids: {
    bodyId?: string;
    minAlongUpOverride?: number;
    faces: readonly OverhangFaceInput[];
  }[] = [];

  for (const afterSolid of afterSolids) {
    const bodyId = afterSolid.bodyId;
    const beforeSolid = bodyId
      ? beforeByBody.get(bodyId)
      : beforeSolids.length === 1
        ? beforeSolids[0]
        : undefined;

    if (!beforeSolid || beforeSolid.faces.length === 0) {
      filteredSolids.push(afterSolid);
      continue;
    }

    // Compute the full-body build-plate floor along Print Up before filtering faces so an
    // elevated changed face is never mistaken for sitting on the build plate.
    const up = bodyId ? bodyPrintUpAxis(doc.bodies[bodyId]) : ([0, 0, 1] as [number, number, number]);
    let minAlongUp = Infinity;
    for (const face of afterSolid.faces) {
      const pos = face.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        const h = pos[i]! * up[0] + pos[i + 1]! * up[1] + pos[i + 2]! * up[2];
        if (h < minAlongUp) minAlongUp = h;
      }
    }

    const beforeFootprints = beforeSolid.faces.map(computeFaceFootprint);
    const changedFaces: OverhangFaceInput[] = [];
    for (const af of afterSolid.faces) {
      const aFp = computeFaceFootprint(af);
      let unchanged = false;
      for (let j = 0; j < beforeFootprints.length; j += 1) {
        if (isUnchangedOrTrimmedSubset(aFp, beforeFootprints[j]!)) {
          unchanged = true;
          break;
        }
      }
      if (!unchanged) changedFaces.push(af);
    }

    if (changedFaces.length > 0) {
      filteredSolids.push({
        bodyId,
        minAlongUpOverride: Number.isFinite(minAlongUp) ? minAlongUp : undefined,
        faces: changedFaces,
      });
    }
  }

  if (filteredSolids.length === 0) return null;
  const res = computeOverhangOverlay(filteredSolids, doc, null);
  if (res.stats.maxAngleDeg >= limitDeg + 0.5) {
    return {
      maxDeg: Math.round(res.stats.maxAngleDeg),
      limitDeg: Math.round(limitDeg),
    };
  }
  return null;
}
