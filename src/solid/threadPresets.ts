/**
 * Curated thread catalogs and unified tooth geometry for Kerno CAD.
 * Shared by both the B-Rep kernel (`adapter.ts` / `threadEval.ts`) and the
 * viewport preview (`threadPreview.ts`) so preview and modeled geometry match 1:1.
 */

export const THREAD_SERIES = ['print', 'metric', 'unc', 'unf'] as const;
export type ThreadSeries = (typeof THREAD_SERIES)[number];

export const THREAD_SIDES = ['external', 'internal'] as const;
export type ThreadSide = (typeof THREAD_SIDES)[number];

export const THREAD_HANDS = ['right', 'left'] as const;
export type ThreadHand = (typeof THREAD_HANDS)[number];

/**
 * Radial clearance presets (per side when single, or total radial gap split
 * cleanly between mating shaft + hole in Mating Pair mode).
 * `'close'` is kept for backward compatibility with older saved designs.
 */
export const THREAD_FITS = ['exact', 'snug', 'standard', 'loose', 'close'] as const;
export type ThreadFit = (typeof THREAD_FITS)[number];

/**
 * Tooth flank profiles:
 * - `'print'`:   45° overhang (90° included) — zero-sag FDM printable trapezoid.
 * - `'print50'`: 50° overhang (80° included) — deeper engagement, still FDM-friendly.
 * - `'sharp'`:   60° ISO/UNC standard V-thread with truncated crest & root.
 */
export const THREAD_PROFILES = ['print', 'print50', 'sharp'] as const;
export type ThreadProfile = (typeof THREAD_PROFILES)[number];

export interface ThreadSizeSpec {
  id: string;
  label: string;
  /** Major diameter, millimetres (0 for Auto-fit). */
  majorDiameter: number;
  /** Pitch, millimetres. */
  pitch: number;
}

export interface ThreadToothGeometry {
  pitch: number;
  /** Exact radial tooth height from crest cylinder to root cylinder (mm). */
  depth: number;
  /** Overhang angle from vertical in degrees (45, 50, or 60). */
  flankAngleDeg: number;
  /** Axial flat width on the thread crest (mm). */
  crestFlat: number;
  /** Axial flat width at the thread root (mm). */
  rootFlat: number;
  /** Half-width of the groove opening at the crest cylinder (mm). */
  grooveMouthHalf: number;
  /** Half-width of the groove bottom at the root cylinder (mm). */
  grooveRootHalf: number;
  /** Radial clearance (mm). */
  clearance: number;
}

const METRIC: ThreadSizeSpec[] = [
  { id: 'M2', label: 'M2 × 0.4', majorDiameter: 2, pitch: 0.4 },
  { id: 'M2.5', label: 'M2.5 × 0.45', majorDiameter: 2.5, pitch: 0.45 },
  { id: 'M3', label: 'M3 × 0.5', majorDiameter: 3, pitch: 0.5 },
  { id: 'M4', label: 'M4 × 0.7', majorDiameter: 4, pitch: 0.7 },
  { id: 'M5', label: 'M5 × 0.8', majorDiameter: 5, pitch: 0.8 },
  { id: 'M6', label: 'M6 × 1', majorDiameter: 6, pitch: 1 },
  { id: 'M8', label: 'M8 × 1.25', majorDiameter: 8, pitch: 1.25 },
  { id: 'M10', label: 'M10 × 1.5', majorDiameter: 10, pitch: 1.5 },
  { id: 'M12', label: 'M12 × 1.75', majorDiameter: 12, pitch: 1.75 },
  { id: 'M14', label: 'M14 × 2', majorDiameter: 14, pitch: 2 },
  { id: 'M16', label: 'M16 × 2', majorDiameter: 16, pitch: 2 },
  { id: 'M20', label: 'M20 × 2.5', majorDiameter: 20, pitch: 2.5 },
  { id: 'M24', label: 'M24 × 3', majorDiameter: 24, pitch: 3 },
  { id: 'M30', label: 'M30 × 3.5', majorDiameter: 30, pitch: 3.5 },
  { id: 'M36', label: 'M36 × 4', majorDiameter: 36, pitch: 4 },
  { id: 'M42', label: 'M42 × 4.5', majorDiameter: 42, pitch: 4.5 },
  { id: 'M48', label: 'M48 × 5', majorDiameter: 48, pitch: 5 },
];

/** Inch major diameters converted to mm; pitch from TPI. */
const UNC: ThreadSizeSpec[] = [
  { id: '#4-40', label: '#4-40 UNC', majorDiameter: 2.8448, pitch: 25.4 / 40 },
  { id: '#6-32', label: '#6-32 UNC', majorDiameter: 3.5052, pitch: 25.4 / 32 },
  { id: '#8-32', label: '#8-32 UNC', majorDiameter: 4.1656, pitch: 25.4 / 32 },
  { id: '#10-24', label: '#10-24 UNC', majorDiameter: 4.826, pitch: 25.4 / 24 },
  { id: '1/4-20', label: '1/4-20 UNC', majorDiameter: 6.35, pitch: 25.4 / 20 },
  { id: '5/16-18', label: '5/16-18 UNC', majorDiameter: 7.9375, pitch: 25.4 / 18 },
  { id: '3/8-16', label: '3/8-16 UNC', majorDiameter: 9.525, pitch: 25.4 / 16 },
  { id: '1/2-13', label: '1/2-13 UNC', majorDiameter: 12.7, pitch: 25.4 / 13 },
  { id: '5/8-11', label: '5/8-11 UNC', majorDiameter: 15.875, pitch: 25.4 / 11 },
  { id: '3/4-10', label: '3/4-10 UNC', majorDiameter: 19.05, pitch: 25.4 / 10 },
  { id: '1-8', label: '1"-8 UNC', majorDiameter: 25.4, pitch: 25.4 / 8 },
];

const UNF: ThreadSizeSpec[] = [
  { id: '#4-48', label: '#4-48 UNF', majorDiameter: 2.8448, pitch: 25.4 / 48 },
  { id: '#6-40', label: '#6-40 UNF', majorDiameter: 3.5052, pitch: 25.4 / 40 },
  { id: '#8-36', label: '#8-36 UNF', majorDiameter: 4.1656, pitch: 25.4 / 36 },
  { id: '#10-32', label: '#10-32 UNF', majorDiameter: 4.826, pitch: 25.4 / 32 },
  { id: '1/4-28', label: '1/4-28 UNF', majorDiameter: 6.35, pitch: 25.4 / 28 },
  { id: '5/16-24', label: '5/16-24 UNF', majorDiameter: 7.9375, pitch: 25.4 / 24 },
  { id: '3/8-24', label: '3/8-24 UNF', majorDiameter: 9.525, pitch: 25.4 / 24 },
  { id: '1/2-20', label: '1/2-20 UNF', majorDiameter: 12.7, pitch: 25.4 / 20 },
  { id: '5/8-18', label: '5/8-18 UNF', majorDiameter: 15.875, pitch: 25.4 / 18 },
  { id: '3/4-16', label: '3/4-16 UNF', majorDiameter: 19.05, pitch: 25.4 / 16 },
  { id: '1-12', label: '1"-12 UNF', majorDiameter: 25.4, pitch: 25.4 / 12 },
];

/** Coarse print-friendly sizes (nominal major Ø × pitch) plus Auto-fit. */
const PRINT: ThreadSizeSpec[] = [
  { id: 'AUTO', label: 'Auto-fit cylinder', majorDiameter: 0, pitch: 2.5 },
  { id: 'P6', label: 'Print Ø6 × 2', majorDiameter: 6, pitch: 2 },
  { id: 'P8', label: 'Print Ø8 × 2.5', majorDiameter: 8, pitch: 2.5 },
  { id: 'P10', label: 'Print Ø10 × 2.5', majorDiameter: 10, pitch: 2.5 },
  { id: 'P12', label: 'Print Ø12 × 3', majorDiameter: 12, pitch: 3 },
  { id: 'P16', label: 'Print Ø16 × 3', majorDiameter: 16, pitch: 3 },
  { id: 'P20', label: 'Print Ø20 × 3.5', majorDiameter: 20, pitch: 3.5 },
  { id: 'P24', label: 'Print Ø24 × 3.5', majorDiameter: 24, pitch: 3.5 },
  { id: 'P30', label: 'Print Ø30 × 4', majorDiameter: 30, pitch: 4 },
  { id: 'P40', label: 'Print Ø40 × 4', majorDiameter: 40, pitch: 4 },
  { id: 'P50', label: 'Print Ø50 × 5', majorDiameter: 50, pitch: 5 },
];

const BY_SERIES: Record<ThreadSeries, ThreadSizeSpec[]> = {
  print: PRINT,
  metric: METRIC,
  unc: UNC,
  unf: UNF,
};

export function threadSizesFor(series: ThreadSeries): ThreadSizeSpec[] {
  return BY_SERIES[series];
}

export function threadSizeSpec(series: ThreadSeries, sizeId: string): ThreadSizeSpec | null {
  return BY_SERIES[series].find((item) => item.id === sizeId) ?? null;
}

/** Recommended FDM-printable coarse pitch for any arbitrary cylinder diameter. */
export function autoPrintPitchMm(diameterMm: number): number {
  if (!(diameterMm > 0)) return 2.5;
  if (diameterMm <= 3.5) return 0.75;
  if (diameterMm <= 5.5) return 1;
  if (diameterMm <= 7.5) return 1.5;
  if (diameterMm <= 10.5) return 2;
  if (diameterMm <= 15) return 2.5;
  if (diameterMm <= 22) return 3;
  if (diameterMm <= 32) return 3.5;
  if (diameterMm <= 44) return 4;
  return 5;
}

export function defaultThreadSize(series: ThreadSeries): string {
  if (series === 'print') return 'AUTO';
  if (series === 'unc') return '1/4-20';
  if (series === 'unf') return '1/4-28';
  return 'M8';
}

export function defaultThreadProfile(series: ThreadSeries): ThreadProfile {
  return series === 'print' ? 'print' : 'sharp';
}

export function defaultThreadFit(series: ThreadSeries): ThreadFit {
  return series === 'print' ? 'standard' : 'standard';
}

/** Radial clearance in millimetres for a fit preset (or custom override). */
export function threadClearanceMm(fit: ThreadFit, customClearanceMm?: number | null): number {
  if (
    typeof customClearanceMm === 'number' &&
    Number.isFinite(customClearanceMm) &&
    customClearanceMm >= 0
  ) {
    return customClearanceMm;
  }
  switch (fit) {
    case 'exact':
      return 0;
    case 'close':
      return 0.06;
    case 'snug':
      return 0.08;
    case 'loose':
      return 0.3;
    case 'standard':
    default:
      return 0.15;
  }
}

/**
 * Scale preset radial clearance proportionally on tiny shafts (e.g. Ø3 mm) so
 * preset fits never shrink the bolt noticeably inside its nominal diameter,
 * while still honoring an explicit custom clearance override.
 */
export function effectiveRadialClearanceMm(
  clearanceMm: number,
  faceRadiusMm: number,
  side: ThreadSide,
  hasCustomOverride: boolean,
): number {
  if (!(clearanceMm > 0)) return 0;
  if (side === 'external') {
    const cap = hasCustomOverride ? faceRadiusMm * 0.2 : faceRadiusMm * 0.06;
    return Math.min(clearanceMm, cap);
  }
  return clearanceMm;
}

export function threadFitLabel(fit: ThreadFit): string {
  switch (fit) {
    case 'exact':
      return 'Exact';
    case 'close':
      return 'Close';
    case 'snug':
      return 'Snug';
    case 'loose':
      return 'Loose';
    case 'standard':
    default:
      return 'Std';
  }
}

/**
 * Exact unified tooth cross-section geometry used by BOTH the B-Rep kernel
 * and the viewport preview mesh so they are 100% identical.
 *
 * - `'print'`   → 45° overhang (90° included): depth = 0.35·P, crest = 0.15·P, root = 0.15·P
 * - `'print50'` → 50° overhang (80° included): depth = 0.4171·P, crest = 0.15·P, root = 0.15·P
 * - `'sharp'`   → 60° ISO (60° included):      depth = 0.5413·P, crest = 0.125·P, root = 0.25·P
 */
export function threadToothGeometry(
  pitch: number,
  profile: ThreadProfile,
  fit: ThreadFit,
  customClearanceMm?: number | null,
  customDepthMm?: number | null,
): ThreadToothGeometry {
  const p = Math.max(0.2, pitch);
  const clearance = threadClearanceMm(fit, customClearanceMm);

  const baseFlankDeg = profile === 'print' ? 45 : profile === 'print50' ? 50 : 60;
  const crestFlat = profile === 'sharp' ? p * 0.125 : p * 0.15;
  const defaultRootFlat = profile === 'sharp' ? p * 0.25 : p * 0.15;
  const grooveMouthHalf = (p - crestFlat) / 2;
  const defaultFlankAxial = (p - crestFlat - defaultRootFlat) / 2;
  const tanBase = Math.tan((baseFlankDeg * Math.PI) / 180);
  const defaultDepth = defaultFlankAxial * tanBase;

  if (
    typeof customDepthMm === 'number' &&
    Number.isFinite(customDepthMm) &&
    customDepthMm > 0
  ) {
    const depth = Math.max(0.05, customDepthMm);
    // Keep exact 50/50 pitch symmetry (grooveMouthHalf + grooveRootHalf === p / 2)
    // so phase-locked external + internal threads maintain identical flank clearance
    // at any custom depth instead of opening an extra axial gap.
    const maxFlankAxial = p * 0.42;
    const flankAxial = Math.min(maxFlankAxial, depth / tanBase);
    const customMouthHalf = p * 0.25 + flankAxial * 0.5;
    const customRootHalf = p * 0.25 - flankAxial * 0.5;
    const customCrestFlat = p - customMouthHalf * 2;
    const customRootFlat = customRootHalf * 2;
    const flankAngleDeg = Math.round((Math.atan2(depth, Math.max(1e-4, flankAxial)) * 180) / Math.PI);
    return {
      pitch: p,
      depth,
      flankAngleDeg,
      crestFlat: customCrestFlat,
      rootFlat: customRootFlat,
      grooveMouthHalf: customMouthHalf,
      grooveRootHalf: customRootHalf,
      clearance,
    };
  }

  return {
    pitch: p,
    depth: defaultDepth,
    flankAngleDeg: baseFlankDeg,
    crestFlat,
    rootFlat: defaultRootFlat,
    grooveMouthHalf,
    grooveRootHalf: defaultRootFlat / 2,
    clearance,
  };
}

/** Radial depth of the cutting tooth from the crest cylinder toward the root. */
export function threadDepthMm(pitch: number, profile: ThreadProfile, fit: ThreadFit): number {
  return threadToothGeometry(pitch, profile, fit).depth;
}

/** Soft cap so modeled helices stay interactive. Export may still hit this. */
export const THREAD_MAX_TURNS = 48;

export function threadSeriesLabel(series: ThreadSeries): string {
  if (series === 'metric') return 'Metric';
  if (series === 'unc') return 'UNC';
  if (series === 'unf') return 'UNF';
  return '3D Print';
}
