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
  positions: Float32Array;
  colors: Float32Array;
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
      const nrm = face.normals && face.normals.length === pos.length ? face.normals : null;
      const idx = face.indices;
      const facePos: number[] = [];
      const faceCol: number[] = [];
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

        const faceAngle = overhangAngleFromVerticalDeg(nx, ny, nz, up);
        const vertAngle = (idx3: number): number => {
          if (!nrm) return faceAngle;
          const vnx = nrm[idx3]!;
          const vny = nrm[idx3 + 1]!;
          const vnz = nrm[idx3 + 2]!;
          if (Math.hypot(vnx, vny, vnz) < 1e-6) return faceAngle;
          return overhangAngleFromVerticalDeg(vnx, vny, vnz, up);
        };
        const a0 = vertAngle(i0);
        const a1 = vertAngle(i1);
        const a2 = vertAngle(i2);
        const iso = thresholdDeg + 0.5;
        const vertMax = Math.max(a0, a1, a2);
        if (vertMax < iso) continue;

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
        bodyPos.push(facePos[k]!);
        bodyCol.push(faceCol[k]!);
      }
    }
    if (bodyPos.length > 0) {
      byBody.push({
        bodyId,
        positions: new Float32Array(bodyPos),
        colors: new Float32Array(bodyCol),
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
