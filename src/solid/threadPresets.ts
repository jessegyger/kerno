/**
 * Curated thread catalogs for v1.
 * Metric / UNC / UNF are common machine threads.
 * `print` is coarse, clearance-friendly sizes for FDM/resin mating parts.
 */

export const THREAD_SERIES = ['metric', 'unc', 'unf', 'print'] as const;
export type ThreadSeries = (typeof THREAD_SERIES)[number];

export const THREAD_SIDES = ['external', 'internal'] as const;
export type ThreadSide = (typeof THREAD_SIDES)[number];

export const THREAD_HANDS = ['right', 'left'] as const;
export type ThreadHand = (typeof THREAD_HANDS)[number];

export const THREAD_FITS = ['standard', 'close', 'loose'] as const;
export type ThreadFit = (typeof THREAD_FITS)[number];

export const THREAD_PROFILES = ['sharp', 'print'] as const;
export type ThreadProfile = (typeof THREAD_PROFILES)[number];

export interface ThreadSizeSpec {
  id: string;
  label: string;
  /** Major diameter, millimetres. */
  majorDiameter: number;
  /** Pitch, millimetres. */
  pitch: number;
}

const METRIC: ThreadSizeSpec[] = [
  { id: 'M2', label: 'M2 × 0.4', majorDiameter: 2, pitch: 0.4 },
  { id: 'M3', label: 'M3 × 0.5', majorDiameter: 3, pitch: 0.5 },
  { id: 'M4', label: 'M4 × 0.7', majorDiameter: 4, pitch: 0.7 },
  { id: 'M5', label: 'M5 × 0.8', majorDiameter: 5, pitch: 0.8 },
  { id: 'M6', label: 'M6 × 1', majorDiameter: 6, pitch: 1 },
  { id: 'M8', label: 'M8 × 1.25', majorDiameter: 8, pitch: 1.25 },
  { id: 'M10', label: 'M10 × 1.5', majorDiameter: 10, pitch: 1.5 },
  { id: 'M12', label: 'M12 × 1.75', majorDiameter: 12, pitch: 1.75 },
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
];

const UNF: ThreadSizeSpec[] = [
  { id: '#4-48', label: '#4-48 UNF', majorDiameter: 2.8448, pitch: 25.4 / 48 },
  { id: '#6-40', label: '#6-40 UNF', majorDiameter: 3.5052, pitch: 25.4 / 40 },
  { id: '#8-36', label: '#8-36 UNF', majorDiameter: 4.1656, pitch: 25.4 / 36 },
  { id: '#10-32', label: '#10-32 UNF', majorDiameter: 4.826, pitch: 25.4 / 32 },
  { id: '1/4-28', label: '1/4-28 UNF', majorDiameter: 6.35, pitch: 25.4 / 28 },
  { id: '5/16-24', label: '5/16-24 UNF', majorDiameter: 7.9375, pitch: 25.4 / 24 },
  { id: '3/8-24', label: '3/8-24 UNF', majorDiameter: 9.525, pitch: 25.4 / 24 },
];

/** Coarse print-friendly sizes (nominal major Ø × pitch). */
const PRINT: ThreadSizeSpec[] = [
  { id: 'P6', label: 'Print Ø6 × 2', majorDiameter: 6, pitch: 2 },
  { id: 'P8', label: 'Print Ø8 × 2.5', majorDiameter: 8, pitch: 2.5 },
  { id: 'P10', label: 'Print Ø10 × 3', majorDiameter: 10, pitch: 3 },
  { id: 'P12', label: 'Print Ø12 × 3', majorDiameter: 12, pitch: 3 },
  { id: 'P16', label: 'Print Ø16 × 4', majorDiameter: 16, pitch: 4 },
];

const BY_SERIES: Record<ThreadSeries, ThreadSizeSpec[]> = {
  metric: METRIC,
  unc: UNC,
  unf: UNF,
  print: PRINT,
};

export function threadSizesFor(series: ThreadSeries): ThreadSizeSpec[] {
  return BY_SERIES[series];
}

export function threadSizeSpec(series: ThreadSeries, sizeId: string): ThreadSizeSpec | null {
  return BY_SERIES[series].find((item) => item.id === sizeId) ?? null;
}

export function defaultThreadSize(series: ThreadSeries): string {
  if (series === 'print') return 'P8';
  if (series === 'unc') return '1/4-20';
  if (series === 'unf') return '1/4-28';
  return 'M6';
}

export function defaultThreadProfile(series: ThreadSeries): ThreadProfile {
  return series === 'print' ? 'print' : 'sharp';
}

export function defaultThreadFit(series: ThreadSeries): ThreadFit {
  return series === 'print' ? 'loose' : 'standard';
}

/** Radial depth of the cutting tooth from the major diameter toward the axis. */
export function threadDepthMm(pitch: number, profile: ThreadProfile, fit: ThreadFit): number {
  const base = profile === 'print' ? pitch * 0.55 : pitch * 0.54127; // ~5/8 H for 60° V
  const bias = fit === 'loose' ? 0.08 * pitch : fit === 'close' ? -0.03 * pitch : 0;
  return Math.max(pitch * 0.25, base + bias);
}

/** Soft cap so modeled helices stay interactive. Export may still hit this. */
export const THREAD_MAX_TURNS = 48;

export function threadSeriesLabel(series: ThreadSeries): string {
  if (series === 'metric') return 'Metric';
  if (series === 'unc') return 'UNC';
  if (series === 'unf') return 'UNF';
  return '3D Print';
}
