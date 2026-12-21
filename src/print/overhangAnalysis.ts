/**
 * Overhang Angle Analysis / Heatmap (3D Printability).
 * Classifies every triangle of visible solid bodies against each body's Print Up axis
 * and its assigned printer's `maxOverhangDeg` (ignoring bottom build-plate contact faces).
 */
import { create } from 'zustand';
import type { DocumentModel } from '../core/document/types';
import { bodyPrintUpAxis, resolveBodyPrintProfile } from './printProfiles';

export interface OverhangStats {
  marginalAreaMm2: number;
  criticalAreaMm2: number;
  maxAngleDeg: number;
  effectiveThresholdDeg: number;
}

export interface OverhangOverlayBuffers {
  positions: Float32Array;
  colors: Float32Array;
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
  let marginalAreaMm2 = 0;
  let criticalAreaMm2 = 0;
  let maxAngleDeg = 0;
  let effectiveThresholdDeg = thresholdOverrideDeg ?? 45;

  for (const solid of solids) {
    const bodyId = solid.bodyId;
    if (bodyId && doc.bodies[bodyId]?.visible === false) continue;

    const up = bodyId ? bodyPrintUpAxis(doc.bodies[bodyId]) : ([0, 0, 1] as [number, number, number]);
    const resolved = bodyId ? resolveBodyPrintProfile(doc, bodyId) : null;
    const thresholdDeg =
      thresholdOverrideDeg ??
      (resolved && Number.isFinite(resolved.profile.printer.maxOverhangDeg)
        ? resolved.profile.printer.maxOverhangDeg
        : 45);
    effectiveThresholdDeg = thresholdDeg;
    const criticalDeg = Math.min(85, thresholdDeg + 10);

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

    for (const face of solid.faces) {
      const pos = face.positions;
      const nrm = face.normals && face.normals.length === pos.length ? face.normals : null;
      const idx = face.indices;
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
        const a0 = nrm ? overhangAngleFromVerticalDeg(nrm[i0]!, nrm[i0 + 1]!, nrm[i0 + 2]!, up) : faceAngle;
        const a1 = nrm ? overhangAngleFromVerticalDeg(nrm[i1]!, nrm[i1 + 1]!, nrm[i1 + 2]!, up) : faceAngle;
        const a2 = nrm ? overhangAngleFromVerticalDeg(nrm[i2]!, nrm[i2 + 1]!, nrm[i2 + 2]!, up) : faceAngle;
        const triMax = Math.max(faceAngle, a0, a1, a2);
        if (triMax < thresholdDeg + 0.5) continue;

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

        const area = twiceArea * 0.5;
        if (triMax > maxAngleDeg) maxAngleDeg = triMax;
        const avgAngle = (a0 + a1 + a2) / 3;
        if (avgAngle >= criticalDeg) criticalAreaMm2 += area;
        else marginalAreaMm2 += area;

        const c0 = overhangColorForAngle(a0, thresholdDeg, criticalDeg);
        const c1 = overhangColorForAngle(a1, thresholdDeg, criticalDeg);
        const c2 = overhangColorForAngle(a2, thresholdDeg, criticalDeg);
        outPos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
        outCol.push(c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], c2[0], c2[1], c2[2]);
      }
    }
  }

  return {
    positions: new Float32Array(outPos),
    colors: new Float32Array(outCol),
    stats: {
      marginalAreaMm2,
      criticalAreaMm2,
      maxAngleDeg,
      effectiveThresholdDeg,
    },
  };
}
