/**
 * Fastener, heat-set insert, press-fit, and tap-drill hole presets.
 *
 * Clearance diameters follow ISO 273 (close / medium / loose) and ASME B18.2.8.
 * Counterbore and countersink head sizes follow ISO 4762 socket heads plus seating
 * clearance (counterbore depth = head height + 0.5 mm).
 * Countersink included angle defaults to 90° (metric) or 82° (imperial).
 * Heat-set sizes are standard brass insert pilot holes (CNC Kitchen / Ruthex / McMaster).
 * Tap-drill tables include ISO Metric coarse/fine and UNC/UNF with nominal % engagement.
 */
import { extendThroughCut, extentAlong } from './throughCut';

export const HOLE_SIZES = ['M2', 'M2.5', 'M3', 'M4', 'M5', 'M6', 'M8', 'M10'] as const;
export type HoleSize = (typeof HOLE_SIZES)[number];

export const HOLE_KINDS = ['clearance', 'counterbore', 'countersink', 'heatset'] as const;
export type HoleKind = (typeof HOLE_KINDS)[number];

/** High-level hole purpose shown in the revamped Hole HUD. */
export const HOLE_PURPOSES = ['clearance', 'selftap', 'tap', 'insert', 'pressfit', 'custom'] as const;
export type HolePurpose = (typeof HOLE_PURPOSES)[number];

/** Self-tapping metal screw into 3D-printed plastic (PLA / PETG / ABS) fit classes. */
export const SELFTAP_FITS = ['tight', 'standard', 'loose'] as const;
export type SelfTapFit = (typeof SELFTAP_FITS)[number];

export const SELFTAP_BY_FIT: Record<SelfTapFit, Record<HoleSize, number>> = {
  tight: { M2: 1.8, 'M2.5': 2.25, M3: 2.8, M4: 3.7, M5: 4.6, M6: 5.5, M8: 7.4, M10: 9.3 },
  standard: { M2: 1.9, 'M2.5': 2.35, M3: 2.95, M4: 3.9, M5: 4.85, M6: 5.8, M8: 7.7, M10: 9.7 },
  loose: { M2: 2.2, 'M2.5': 2.7, M3: 3.4, M4: 4.3, M5: 5.3, M6: 6.4, M8: 8.4, M10: 10.5 },
};

export const SELFTAP_FIT_LABEL: Record<SelfTapFit, { label: string; title: string }> = {
  tight: { label: 'Tight', title: 'Screws bite firmly directly into PLA/PETG (e.g. M3 = 2.8 mm)' },
  standard: { label: 'Std', title: 'Balanced self-threading fit for PLA/PETG (e.g. M3 = 2.95 mm)' },
  loose: { label: 'Loose', title: 'Loose pass/light grip in PLA/PETG (e.g. M3 = 3.4 mm)' },
};

export function selfTapDiameter(size: HoleSize, fit: SelfTapFit, printTolMm = 0): number {
  const safeSize: HoleSize = HOLE_SIZES.includes(size) ? size : 'M3';
  return Math.max(0.2, roundMm(SELFTAP_BY_FIT[fit][safeSize] + printTolMm));
}

/** Clearance fit classes (ISO 273). */
export const CLEARANCE_FITS = ['close', 'medium', 'loose'] as const;
export type ClearanceFit = (typeof CLEARANCE_FITS)[number];

/** Press-fit / shaft fit classes (diametral offsets relative to nominal OD). */
export const PRESS_FITS = ['slip', 'snug', 'transition', 'light_press', 'press'] as const;
export type PressFit = (typeof PRESS_FITS)[number];

/** Press-fit diametral offset in mm (added to nominal hardware OD). */
export const PRESS_FIT_OFFSET_MM: Record<PressFit, number> = {
  slip: 0.2,
  snug: 0.08,
  transition: 0,
  light_press: -0.05,
  press: -0.12,
};

export const PRESS_FIT_LABEL: Record<PressFit, string> = {
  slip: 'Slip',
  snug: 'Snug',
  transition: 'Trans.',
  light_press: 'Lt Press',
  press: 'Press',
};

export const PRESS_FIT_TITLE: Record<PressFit, string> = {
  slip: 'Easy slip fit (+0.20 mm diametral)',
  snug: 'Snug sliding fit (+0.08 mm diametral)',
  transition: 'Nominal zero-offset transition fit (0.00 mm)',
  light_press: 'Light press fit (−0.05 mm diametral)',
  press: 'Firm interference press fit (−0.12 mm diametral)',
};

/** 3D-print diametral compensation presets (FDM holes tend to print slightly undersized). */
export const PRINT_TOL_PRESETS = [
  { id: '0', label: '0', mm: 0, title: 'No 3D-print compensation (+0.00 mm)' },
  { id: '0.1', label: '+0.1', mm: 0.1, title: 'Tuned FDM printer (+0.10 mm diameter)' },
  { id: '0.2', label: '+0.2', mm: 0.2, title: 'Standard FDM compensation (+0.20 mm diameter)' },
  { id: '0.3', label: '+0.3', mm: 0.3, title: 'Loose / textured FDM compensation (+0.30 mm diameter)' },
] as const;

/** Legacy tap / thread enums kept for backward compatibility with existing `.krno` files. */
export const TAP_TYPES = ['none', 'straight', 'bottoming'] as const;
export type TapType = (typeof TAP_TYPES)[number];

export const THREADS = ['none', 'coarse', 'fine'] as const;
export type ThreadChoice = (typeof THREADS)[number];

/** The hole starts on the face, or a distance inward from that face. */
export const OFFSET_MODES = ['none', 'offset'] as const;
export type OffsetMode = (typeof OFFSET_MODES)[number];

/** Flat is the kernel hole. 118° and 135° add a drill point on a blind hole. */
export const DRILL_POINTS = ['flat', '118', '135'] as const;
export type DrillPoint = (typeof DRILL_POINTS)[number];

/** How far a through hole runs past the far face. Same overshoot as other cuts. */
export const HOLE_THROUGH_PAST_MM = 0.5;

/** Default opening diameter (M3 ISO 273 medium clearance). */
export const HOLE_DEFAULT_DIAMETER_MM = 3.4;

export const COUNTERSINK_ANGLE = 90;

export const CLEARANCE_BY_FIT: Record<ClearanceFit, Record<HoleSize, number>> = {
  close: { M2: 2.2, 'M2.5': 2.7, M3: 3.2, M4: 4.3, M5: 5.3, M6: 6.4, M8: 8.4, M10: 10.5 },
  medium: { M2: 2.4, 'M2.5': 2.9, M3: 3.4, M4: 4.5, M5: 5.5, M6: 6.6, M8: 9.0, M10: 11.0 },
  loose: { M2: 2.6, 'M2.5': 3.1, M3: 3.6, M4: 4.8, M5: 5.8, M6: 7.0, M8: 10.0, M10: 12.0 },
};

const CLEARANCE_DIAMETER: Record<HoleSize, number> = CLEARANCE_BY_FIT.medium;

/** Socket-head diameter and depth, including seating clearance. */
const HEAD: Record<HoleSize, { diameter: number; depth: number }> = {
  M2: { diameter: 4.4, depth: 2.5 },
  'M2.5': { diameter: 5.4, depth: 3.0 },
  M3: { diameter: 6.5, depth: 3.5 },
  M4: { diameter: 8.0, depth: 4.5 },
  M5: { diameter: 10.0, depth: 5.5 },
  M6: { diameter: 11.5, depth: 6.5 },
  M8: { diameter: 15.0, depth: 8.5 },
  M10: { diameter: 18.0, depth: 10.5 },
};

const HEATSET: Record<HoleSize, { diameter: number; depth: number; minBossOd: number }> = {
  M2: { diameter: 3.2, depth: 4.0, minBossOd: 6.4 },
  'M2.5': { diameter: 4.0, depth: 4.0, minBossOd: 7.2 },
  M3: { diameter: 4.0, depth: 5.7, minBossOd: 8.0 },
  M4: { diameter: 5.6, depth: 8.1, minBossOd: 11.2 },
  M5: { diameter: 6.4, depth: 9.5, minBossOd: 12.8 },
  M6: { diameter: 8.0, depth: 12.7, minBossOd: 16.0 },
  M8: { diameter: 9.6, depth: 12.7, minBossOd: 19.2 },
  M10: { diameter: 12.0, depth: 14.0, minBossOd: 24.0 },
};

const BLIND_DEPTH: Record<HoleSize, number> = {
  M2: 6,
  'M2.5': 8,
  M3: 10,
  M4: 12,
  M5: 16,
  M6: 20,
  M8: 24,
  M10: 30,
};

/** ISO metric tap drills. Coarse is standard pitch; fine is the next common finer pitch. */
const TAP_DRILL: Record<'coarse' | 'fine', Record<HoleSize, number>> = {
  coarse: { M2: 1.6, 'M2.5': 2.05, M3: 2.5, M4: 3.3, M5: 4.2, M6: 5.0, M8: 6.8, M10: 8.5 },
  fine: { M2: 1.75, 'M2.5': 2.15, M3: 2.65, M4: 3.5, M5: 4.5, M6: 5.2, M8: 7.0, M10: 8.8 },
};

export interface HeatsetInsertSpec {
  id: string;
  size: HoleSize;
  label: string;
  /** Pilot hole diameter in mm. */
  pilotMm: number;
  /** Insert length in mm. */
  insertLengthMm: number;
  /** Recommended blind hole depth (insert length + melt clearance), mm. */
  depthMm: number;
  /** Minimum recommended outer boss diameter in mm for FDM walls. */
  minBossOdMm: number;
  note: string;
}

export const HEATSET_INSERTS: readonly HeatsetInsertSpec[] = [
  { id: 'M2-4', size: 'M2', label: 'M2 × 4.0 (short)', pilotMm: 3.2, insertLengthMm: 4.0, depthMm: 4.0, minBossOdMm: 6.4, note: 'CNC Kitchen / Ruthex M2' },
  { id: 'M2.5-4', size: 'M2.5', label: 'M2.5 × 4.0', pilotMm: 4.0, insertLengthMm: 4.0, depthMm: 5.0, minBossOdMm: 7.2, note: 'Ruthex M2.5' },
  { id: 'M3-4', size: 'M3', label: 'M3 × 4.0 (short)', pilotMm: 4.0, insertLengthMm: 4.0, depthMm: 5.0, minBossOdMm: 8.0, note: 'Voron / CNC Kitchen M3×4' },
  { id: 'M3-5.7', size: 'M3', label: 'M3 × 5.7 (std)', pilotMm: 4.0, insertLengthMm: 5.7, depthMm: 5.7, minBossOdMm: 8.0, note: 'Standard Ruthex / CNC Kitchen' },
  { id: 'M4-8.1', size: 'M4', label: 'M4 × 8.1 (std)', pilotMm: 5.6, insertLengthMm: 8.1, depthMm: 8.1, minBossOdMm: 11.2, note: 'Standard Ruthex / CNC Kitchen' },
  { id: 'M5-9.5', size: 'M5', label: 'M5 × 9.5 (std)', pilotMm: 6.4, insertLengthMm: 9.5, depthMm: 9.5, minBossOdMm: 12.8, note: 'Standard Ruthex / CNC Kitchen' },
  { id: 'M6-12.7', size: 'M6', label: 'M6 × 12.7 (std)', pilotMm: 8.0, insertLengthMm: 12.7, depthMm: 13.7, minBossOdMm: 16.0, note: 'Standard M6 brass insert' },
  { id: 'M8-12.7', size: 'M8', label: 'M8 × 12.7 (std)', pilotMm: 9.6, insertLengthMm: 12.7, depthMm: 14.0, minBossOdMm: 19.2, note: 'Standard M8 brass insert' },
];

export interface PressFitItemSpec {
  id: string;
  category: 'dowel' | 'bearing';
  label: string;
  nominalOdMm: number;
  depthMm: number;
  minBossOdMm: number;
  note: string;
}

export const PRESSFIT_ITEMS: readonly PressFitItemSpec[] = [
  { id: 'dowel-3', category: 'dowel', label: '3 mm Dowel Pin', nominalOdMm: 3, depthMm: 10, minBossOdMm: 6.5, note: 'DIN 7 / ISO 8734' },
  { id: 'dowel-4', category: 'dowel', label: '4 mm Dowel Pin', nominalOdMm: 4, depthMm: 12, minBossOdMm: 8.5, note: 'DIN 7 / ISO 8734' },
  { id: 'dowel-5', category: 'dowel', label: '5 mm Dowel Pin', nominalOdMm: 5, depthMm: 14, minBossOdMm: 10.5, note: 'DIN 7 / ISO 8734' },
  { id: 'dowel-6', category: 'dowel', label: '6 mm Dowel Pin', nominalOdMm: 6, depthMm: 16, minBossOdMm: 12.5, note: 'DIN 7 / ISO 8734' },
  { id: 'dowel-8', category: 'dowel', label: '8 mm Dowel Pin', nominalOdMm: 8, depthMm: 20, minBossOdMm: 16.5, note: 'DIN 7 / ISO 8734' },
  { id: 'brg-623', category: 'bearing', label: '623 Bearing (10×4)', nominalOdMm: 10, depthMm: 4, minBossOdMm: 16, note: '3 mm ID × 10 mm OD × 4 mm' },
  { id: 'brg-mr105', category: 'bearing', label: 'MR105 Bearing (10×4)', nominalOdMm: 10, depthMm: 4, minBossOdMm: 16, note: '5 mm ID × 10 mm OD × 4 mm' },
  { id: 'brg-624', category: 'bearing', label: '624 Bearing (13×5)', nominalOdMm: 13, depthMm: 5, minBossOdMm: 20, note: '4 mm ID × 13 mm OD × 5 mm' },
  { id: 'brg-625', category: 'bearing', label: '625 Bearing (16×5)', nominalOdMm: 16, depthMm: 5, minBossOdMm: 24, note: '5 mm ID × 16 mm OD × 5 mm' },
  { id: 'brg-688', category: 'bearing', label: '688 Bearing (16×5)', nominalOdMm: 16, depthMm: 5, minBossOdMm: 24, note: '8 mm ID × 16 mm OD × 5 mm' },
  { id: 'brg-608', category: 'bearing', label: '608 Bearing (22×7)', nominalOdMm: 22, depthMm: 7, minBossOdMm: 30, note: '8 mm ID × 22 mm OD × 7 mm (skateboard)' },
];

export type TapStandard = 'metric-coarse' | 'metric-fine' | 'unc' | 'unf';

export interface TapDrillEntry {
  id: string;
  standard: TapStandard;
  label: string;
  pitchLabel: string;
  majorMm: number;
  tapDrillMm: number;
  drillName: string;
  closeClearMm: number;
  stdClearMm: number;
  looseClearMm: number;
  /** Approximate % of theoretical full thread height. */
  engagementPct: number;
}

export const TAP_DRILL_TABLE: readonly TapDrillEntry[] = [
  // ISO Metric Coarse
  { id: 'M2x0.4', standard: 'metric-coarse', label: 'M2×0.4', pitchLabel: '0.4 mm', majorMm: 2.0, tapDrillMm: 1.6, drillName: '1.6 mm', closeClearMm: 2.2, stdClearMm: 2.4, looseClearMm: 2.6, engagementPct: 77 },
  { id: 'M2.5x0.45', standard: 'metric-coarse', label: 'M2.5×0.45', pitchLabel: '0.45 mm', majorMm: 2.5, tapDrillMm: 2.05, drillName: '2.05 mm', closeClearMm: 2.7, stdClearMm: 2.9, looseClearMm: 3.1, engagementPct: 77 },
  { id: 'M3x0.5', standard: 'metric-coarse', label: 'M3×0.5', pitchLabel: '0.5 mm', majorMm: 3.0, tapDrillMm: 2.5, drillName: '2.5 mm', closeClearMm: 3.2, stdClearMm: 3.4, looseClearMm: 3.6, engagementPct: 77 },
  { id: 'M3.5x0.6', standard: 'metric-coarse', label: 'M3.5×0.6', pitchLabel: '0.6 mm', majorMm: 3.5, tapDrillMm: 2.9, drillName: '2.9 mm', closeClearMm: 3.7, stdClearMm: 3.9, looseClearMm: 4.2, engagementPct: 77 },
  { id: 'M4x0.7', standard: 'metric-coarse', label: 'M4×0.7', pitchLabel: '0.7 mm', majorMm: 4.0, tapDrillMm: 3.3, drillName: '3.3 mm', closeClearMm: 4.3, stdClearMm: 4.5, looseClearMm: 4.8, engagementPct: 77 },
  { id: 'M5x0.8', standard: 'metric-coarse', label: 'M5×0.8', pitchLabel: '0.8 mm', majorMm: 5.0, tapDrillMm: 4.2, drillName: '4.2 mm', closeClearMm: 5.3, stdClearMm: 5.5, looseClearMm: 5.8, engagementPct: 77 },
  { id: 'M6x1.0', standard: 'metric-coarse', label: 'M6×1.0', pitchLabel: '1.0 mm', majorMm: 6.0, tapDrillMm: 5.0, drillName: '5.0 mm', closeClearMm: 6.4, stdClearMm: 6.6, looseClearMm: 7.0, engagementPct: 77 },
  { id: 'M8x1.25', standard: 'metric-coarse', label: 'M8×1.25', pitchLabel: '1.25 mm', majorMm: 8.0, tapDrillMm: 6.8, drillName: '6.8 mm', closeClearMm: 8.4, stdClearMm: 9.0, looseClearMm: 10.0, engagementPct: 74 },
  { id: 'M10x1.5', standard: 'metric-coarse', label: 'M10×1.5', pitchLabel: '1.5 mm', majorMm: 10.0, tapDrillMm: 8.5, drillName: '8.5 mm', closeClearMm: 10.5, stdClearMm: 11.0, looseClearMm: 12.0, engagementPct: 77 },
  { id: 'M12x1.75', standard: 'metric-coarse', label: 'M12×1.75', pitchLabel: '1.75 mm', majorMm: 12.0, tapDrillMm: 10.2, drillName: '10.2 mm', closeClearMm: 13.0, stdClearMm: 13.5, looseClearMm: 14.5, engagementPct: 79 },
  // ISO Metric Fine
  { id: 'M3x0.35', standard: 'metric-fine', label: 'M3×0.35', pitchLabel: '0.35 mm', majorMm: 3.0, tapDrillMm: 2.65, drillName: '2.65 mm', closeClearMm: 3.2, stdClearMm: 3.4, looseClearMm: 3.6, engagementPct: 77 },
  { id: 'M4x0.5', standard: 'metric-fine', label: 'M4×0.5', pitchLabel: '0.5 mm', majorMm: 4.0, tapDrillMm: 3.5, drillName: '3.5 mm', closeClearMm: 4.3, stdClearMm: 4.5, looseClearMm: 4.8, engagementPct: 77 },
  { id: 'M5x0.5', standard: 'metric-fine', label: 'M5×0.5', pitchLabel: '0.5 mm', majorMm: 5.0, tapDrillMm: 4.5, drillName: '4.5 mm', closeClearMm: 5.3, stdClearMm: 5.5, looseClearMm: 5.8, engagementPct: 77 },
  { id: 'M6x0.75', standard: 'metric-fine', label: 'M6×0.75', pitchLabel: '0.75 mm', majorMm: 6.0, tapDrillMm: 5.2, drillName: '5.2 mm', closeClearMm: 6.4, stdClearMm: 6.6, looseClearMm: 7.0, engagementPct: 82 },
  { id: 'M8x1.0', standard: 'metric-fine', label: 'M8×1.0', pitchLabel: '1.0 mm', majorMm: 8.0, tapDrillMm: 7.0, drillName: '7.0 mm', closeClearMm: 8.4, stdClearMm: 9.0, looseClearMm: 10.0, engagementPct: 77 },
  { id: 'M10x1.25', standard: 'metric-fine', label: 'M10×1.25', pitchLabel: '1.25 mm', majorMm: 10.0, tapDrillMm: 8.8, drillName: '8.8 mm', closeClearMm: 10.5, stdClearMm: 11.0, looseClearMm: 12.0, engagementPct: 74 },
  { id: 'M12x1.25', standard: 'metric-fine', label: 'M12×1.25', pitchLabel: '1.25 mm', majorMm: 12.0, tapDrillMm: 10.8, drillName: '10.8 mm', closeClearMm: 13.0, stdClearMm: 13.5, looseClearMm: 14.5, engagementPct: 74 },
  // UNC
  { id: '4-40', standard: 'unc', label: '#4-40 UNC', pitchLabel: '40 TPI', majorMm: 2.84, tapDrillMm: 2.26, drillName: '#43', closeClearMm: 3.05, stdClearMm: 3.26, looseClearMm: 3.55, engagementPct: 70 },
  { id: '6-32', standard: 'unc', label: '#6-32 UNC', pitchLabel: '32 TPI', majorMm: 3.51, tapDrillMm: 2.71, drillName: '#36', closeClearMm: 3.66, stdClearMm: 3.80, looseClearMm: 4.10, engagementPct: 77 },
  { id: '8-32', standard: 'unc', label: '#8-32 UNC', pitchLabel: '32 TPI', majorMm: 4.17, tapDrillMm: 3.45, drillName: '#29', closeClearMm: 4.39, stdClearMm: 4.50, looseClearMm: 4.85, engagementPct: 69 },
  { id: '10-24', standard: 'unc', label: '#10-24 UNC', pitchLabel: '24 TPI', majorMm: 4.83, tapDrillMm: 3.80, drillName: '#25', closeClearMm: 5.05, stdClearMm: 5.18, looseClearMm: 5.55, engagementPct: 75 },
  { id: '1/4-20', standard: 'unc', label: '1/4-20 UNC', pitchLabel: '20 TPI', majorMm: 6.35, tapDrillMm: 5.11, drillName: '#7', closeClearMm: 6.53, stdClearMm: 6.76, looseClearMm: 7.14, engagementPct: 75 },
  { id: '5/16-18', standard: 'unc', label: '5/16-18 UNC', pitchLabel: '18 TPI', majorMm: 7.94, tapDrillMm: 6.53, drillName: 'F', closeClearMm: 8.18, stdClearMm: 8.43, looseClearMm: 8.85, engagementPct: 77 },
  { id: '3/8-16', standard: 'unc', label: '3/8-16 UNC', pitchLabel: '16 TPI', majorMm: 9.53, tapDrillMm: 7.94, drillName: '5/16"', closeClearMm: 9.80, stdClearMm: 10.08, looseClearMm: 10.60, engagementPct: 77 },
  { id: '1/2-13', standard: 'unc', label: '1/2-13 UNC', pitchLabel: '13 TPI', majorMm: 12.70, tapDrillMm: 10.72, drillName: '27/64"', closeClearMm: 13.10, stdClearMm: 13.49, looseClearMm: 14.10, engagementPct: 78 },
  // UNF
  { id: '6-40', standard: 'unf', label: '#6-40 UNF', pitchLabel: '40 TPI', majorMm: 3.51, tapDrillMm: 2.87, drillName: '#33', closeClearMm: 3.66, stdClearMm: 3.80, looseClearMm: 4.10, engagementPct: 77 },
  { id: '8-36', standard: 'unf', label: '#8-36 UNF', pitchLabel: '36 TPI', majorMm: 4.17, tapDrillMm: 3.45, drillName: '#29', closeClearMm: 4.39, stdClearMm: 4.50, looseClearMm: 4.85, engagementPct: 78 },
  { id: '10-32', standard: 'unf', label: '#10-32 UNF', pitchLabel: '32 TPI', majorMm: 4.83, tapDrillMm: 4.04, drillName: '#21', closeClearMm: 5.05, stdClearMm: 5.18, looseClearMm: 5.55, engagementPct: 76 },
  { id: '1/4-28', standard: 'unf', label: '1/4-28 UNF', pitchLabel: '28 TPI', majorMm: 6.35, tapDrillMm: 5.41, drillName: '#3', closeClearMm: 6.53, stdClearMm: 6.76, looseClearMm: 7.14, engagementPct: 80 },
  { id: '5/16-24', standard: 'unf', label: '5/16-24 UNF', pitchLabel: '24 TPI', majorMm: 7.94, tapDrillMm: 6.91, drillName: 'I', closeClearMm: 8.18, stdClearMm: 8.43, looseClearMm: 8.85, engagementPct: 75 },
  { id: '3/8-24', standard: 'unf', label: '3/8-24 UNF', pitchLabel: '24 TPI', majorMm: 9.53, tapDrillMm: 8.43, drillName: 'Q', closeClearMm: 9.80, stdClearMm: 10.08, looseClearMm: 10.60, engagementPct: 79 },
  { id: '1/2-20', standard: 'unf', label: '1/2-20 UNF', pitchLabel: '20 TPI', majorMm: 12.70, tapDrillMm: 11.51, drillName: '29/64"', closeClearMm: 13.10, stdClearMm: 13.49, looseClearMm: 14.10, engagementPct: 72 },
];

export interface StandardDrillEntry {
  name: string;
  diameterMm: number;
  group: 'fractional' | 'number' | 'letter' | 'metric';
}

export const STANDARD_DRILL_TABLE: readonly StandardDrillEntry[] = [
  { name: '1/16"', diameterMm: 1.59, group: 'fractional' },
  { name: '5/64"', diameterMm: 1.98, group: 'fractional' },
  { name: '3/32"', diameterMm: 2.38, group: 'fractional' },
  { name: '7/64"', diameterMm: 2.78, group: 'fractional' },
  { name: '1/8"', diameterMm: 3.18, group: 'fractional' },
  { name: '9/64"', diameterMm: 3.57, group: 'fractional' },
  { name: '5/32"', diameterMm: 3.97, group: 'fractional' },
  { name: '11/64"', diameterMm: 4.37, group: 'fractional' },
  { name: '3/16"', diameterMm: 4.76, group: 'fractional' },
  { name: '7/32"', diameterMm: 5.56, group: 'fractional' },
  { name: '1/4"', diameterMm: 6.35, group: 'fractional' },
  { name: '5/16"', diameterMm: 7.94, group: 'fractional' },
  { name: '3/8"', diameterMm: 9.53, group: 'fractional' },
  { name: '27/64"', diameterMm: 10.72, group: 'fractional' },
  { name: '29/64"', diameterMm: 11.51, group: 'fractional' },
  { name: '1/2"', diameterMm: 12.70, group: 'fractional' },
  { name: '#43', diameterMm: 2.26, group: 'number' },
  { name: '#36', diameterMm: 2.71, group: 'number' },
  { name: '#33', diameterMm: 2.87, group: 'number' },
  { name: '#29', diameterMm: 3.45, group: 'number' },
  { name: '#25', diameterMm: 3.80, group: 'number' },
  { name: '#21', diameterMm: 4.04, group: 'number' },
  { name: '#7', diameterMm: 5.11, group: 'number' },
  { name: '#3', diameterMm: 5.41, group: 'number' },
  { name: 'F', diameterMm: 6.53, group: 'letter' },
  { name: 'I', diameterMm: 6.91, group: 'letter' },
  { name: 'Q', diameterMm: 8.43, group: 'letter' },
  { name: 'U', diameterMm: 9.35, group: 'letter' },
  { name: '1.6 mm', diameterMm: 1.6, group: 'metric' },
  { name: '2.05 mm', diameterMm: 2.05, group: 'metric' },
  { name: '2.5 mm', diameterMm: 2.5, group: 'metric' },
  { name: '3.0 mm', diameterMm: 3.0, group: 'metric' },
  { name: '3.3 mm', diameterMm: 3.3, group: 'metric' },
  { name: '4.2 mm', diameterMm: 4.2, group: 'metric' },
  { name: '5.0 mm', diameterMm: 5.0, group: 'metric' },
  { name: '6.0 mm', diameterMm: 6.0, group: 'metric' },
  { name: '6.8 mm', diameterMm: 6.8, group: 'metric' },
  { name: '8.0 mm', diameterMm: 8.0, group: 'metric' },
  { name: '8.5 mm', diameterMm: 8.5, group: 'metric' },
  { name: '10.2 mm', diameterMm: 10.2, group: 'metric' },
];

/** Clean round metric diameter presets for auto-sizing a new hole relative to its solid. */
const AUTO_DIAMETERS = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25] as const;

/**
 * Pick a sensible, visible starting diameter (~16% of the solid's relevant extent)
 * so opening Hole on a 100 mm block doesn't start as a tiny 3 mm speck.
 */
export function suggestedHoleDiameter(extentMm: number): number {
  if (!Number.isFinite(extentMm) || !(extentMm > 0)) return HOLE_DEFAULT_DIAMETER_MM;
  const target = extentMm * 0.16;
  let best: number = AUTO_DIAMETERS[0];
  let bestDist = Infinity;
  for (const cand of AUTO_DIAMETERS) {
    const d = Math.abs(cand - target);
    if (d < bestDist) {
      bestDist = d;
      best = cand;
    }
  }
  return best;
}

export function roundMm(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatMmShort(value: number): string {
  const rounded = roundMm(value);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

export function tapStandardLabel(std: TapStandard): string {
  if (std === 'metric-coarse') return 'Metric Coarse';
  if (std === 'metric-fine') return 'Metric Fine';
  if (std === 'unc') return 'UNC';
  return 'UNF';
}

export function heatsetInsertFor(size: HoleSize): HeatsetInsertSpec {
  return HEATSET_INSERTS.find((item) => item.size === size && !item.label.includes('short'))
    ?? HEATSET_INSERTS.find((item) => item.size === size)
    ?? HEATSET_INSERTS[2];
}

export function pressFitDiameter(nominalOdMm: number, fit: PressFit, printTolMm = 0): number {
  return Math.max(0.2, roundMm(nominalOdMm + PRESS_FIT_OFFSET_MM[fit] + printTolMm));
}

export function clearanceDiameter(size: HoleSize, fit: ClearanceFit, printTolMm = 0): number {
  return Math.max(0.2, roundMm(CLEARANCE_BY_FIT[fit][size] + printTolMm));
}

export function tapEntriesFor(standard: TapStandard): readonly TapDrillEntry[] {
  return TAP_DRILL_TABLE.filter((entry) => entry.standard === standard);
}

export interface HolePreset {
  size: HoleSize;
  kind: HoleKind;
  /** Drill diameter, millimetres. */
  diameter: number;
  /** Blind depth used when the user has not typed one. Heat-set is the insert depth. */
  defaultDepth: number;
  headDiameter?: number;
  headDepth?: number;
  /** Included countersink angle, degrees. */
  angle?: number;
  /** Recommended minimum boss outer diameter for 3D printing, mm. */
  minBossOd?: number;
}

export interface HoleToolSpec {
  primitive: 'hole' | 'counterbore' | 'countersink';
  radius: number;
  depth: number;
  counterBoreRadius?: number;
  counterBoreDepth?: number;
  counterSinkRadius?: number;
  angle?: number;
  /** Included angle of a drill point added past the flat end of a blind hole. */
  drillPointAngle?: number;
}

export interface HoleHeadOverrides {
  headDiameterMm?: number;
  headDepthMm?: number;
  angleDeg?: number;
}

/**
 * Heat-set inserts carry their own depth. Clearance, counterbore, and countersink do not:
 * their blind numbers are only a fallback when a saved hole has no depth at all.
 */
export function explicitPresetDepth(size: HoleSize, kind: HoleKind): number | null {
  if (kind !== 'heatset') return null;
  return HEATSET[size].depth;
}

/**
 * Counterbore and countersink mouths stay wider than the hole that is actually drilled.
 * A preset head is used when it already clears that hole. A larger pilot keeps the same
 * shoulder, so a 20 mm hole still gets a head that cuts instead of the M3 head.
 */
export function headDiameterForHole(preset: HolePreset, holeDiameter: number): number {
  const designed = preset.headDiameter ?? 0;
  const shoulder = Math.max(designed - preset.diameter, 0);
  const extra = shoulder > 0 ? shoulder : Math.max(holeDiameter * 0.2, 0.4);
  const head = Math.max(designed, holeDiameter + extra);
  return head > holeDiameter ? head : holeDiameter + extra;
}

export function holePreset(size: HoleSize, kind: HoleKind): HolePreset {
  const safeSize: HoleSize = HOLE_SIZES.includes(size) ? size : 'M3';
  if (kind === 'heatset') {
    const insert = HEATSET[safeSize];
    return {
      size: safeSize,
      kind,
      diameter: insert.diameter,
      defaultDepth: insert.depth,
      minBossOd: insert.minBossOd,
    };
  }
  const head = HEAD[safeSize];
  const minBossOd = roundMm(CLEARANCE_DIAMETER[safeSize] * 2.3);
  if (kind === 'counterbore') {
    return {
      size: safeSize,
      kind,
      diameter: CLEARANCE_DIAMETER[safeSize],
      defaultDepth: Math.max(BLIND_DEPTH[safeSize], head.depth),
      headDiameter: head.diameter,
      headDepth: head.depth,
      minBossOd: roundMm(head.diameter + 3.2),
    };
  }
  if (kind === 'countersink') {
    return {
      size: safeSize,
      kind,
      diameter: CLEARANCE_DIAMETER[safeSize],
      defaultDepth: BLIND_DEPTH[safeSize],
      headDiameter: head.diameter,
      angle: COUNTERSINK_ANGLE,
      minBossOd: roundMm(head.diameter + 3.2),
    };
  }
  return {
    size: safeSize,
    kind,
    diameter: CLEARANCE_DIAMETER[safeSize],
    defaultDepth: BLIND_DEPTH[safeSize],
    minBossOd,
  };
}

/** Pilot diameter. A tap or a thread uses the tap drill. Otherwise the preset diameter. */
export function pilotDiameter(size: HoleSize, kind: HoleKind, tap: TapType, thread: ThreadChoice): number {
  const safeSize: HoleSize = HOLE_SIZES.includes(size) ? size : 'M3';
  if (tap === 'none' && thread === 'none') return holePreset(safeSize, kind).diameter;
  return TAP_DRILL[thread === 'fine' ? 'fine' : 'coarse'][safeSize];
}

export function drillPointAngleOf(point: DrillPoint | unknown): number | undefined {
  if (point === '118') return 118;
  if (point === '135') return 135;
  return undefined;
}

/** Cone height of a drill point, from the full diameter to the tip. */
export function drillPointHeight(diameter: number, includedAngleDeg: number): number {
  const half = (includedAngleDeg * Math.PI) / 360;
  const tan = Math.tan(half);
  if (!(tan > 0) || !(diameter > 0)) return 0;
  return (diameter / 2) / tan;
}

/** Cone height of a countersink. For 90° this is (headDiameter − holeDiameter) / 2. */
export function countersinkHeight(headDiameter: number, holeDiameter: number, includedAngleDeg: number): number {
  const half = (includedAngleDeg * Math.PI) / 360;
  const tan = Math.tan(half);
  if (!(tan > 0)) return 0;
  return (headDiameter - holeDiameter) / 2 / tan;
}

/**
 * Which kernel primitive cuts this hole, and the numbers to pass it.
 * Clearance and heat-set are Hole. Counterbore and countersink use their primitives.
 * The drill is at least as deep as the head so the head is not left proud of the hole.
 */
export function holeToolSpec(
  preset: HolePreset,
  depthMm: number,
  diameterMm?: number,
  drillPointAngle?: number,
  overrides?: HoleHeadOverrides,
): HoleToolSpec {
  const diameter = diameterMm != null && diameterMm > 0 ? diameterMm : preset.diameter;
  const radius = diameter / 2;
  const point = drillPointAngle && drillPointAngle > 0 && drillPointAngle < 180 ? { drillPointAngle } : {};
  if (preset.kind === 'counterbore') {
    const customHead = overrides?.headDiameterMm && overrides.headDiameterMm > diameter
      ? overrides.headDiameterMm
      : headDiameterForHole(preset, diameter);
    const counterBoreRadius = customHead / 2;
    const counterBoreDepth = overrides?.headDepthMm && overrides.headDepthMm > 0
      ? overrides.headDepthMm
      : preset.headDepth ?? depthMm;
    return {
      primitive: 'counterbore',
      radius,
      depth: Math.max(depthMm, counterBoreDepth),
      counterBoreRadius,
      counterBoreDepth,
      ...point,
    };
  }
  if (preset.kind === 'countersink') {
    const customHead = overrides?.headDiameterMm && overrides.headDiameterMm > diameter
      ? overrides.headDiameterMm
      : headDiameterForHole(preset, diameter);
    const counterSinkRadius = customHead / 2;
    const angle = overrides?.angleDeg && overrides.angleDeg > 0 && overrides.angleDeg < 180
      ? overrides.angleDeg
      : preset.angle ?? COUNTERSINK_ANGLE;
    const cone = countersinkHeight(counterSinkRadius * 2, radius * 2, angle);
    return {
      primitive: 'countersink',
      radius,
      depth: Math.max(depthMm, cone),
      counterSinkRadius,
      angle,
      ...point,
    };
  }
  return { primitive: 'hole', radius, depth: depthMm, ...point };
}

/**
 * Drill length that exits the far side of `box`.
 * Uses the same 0.5 mm past-the-face rule as other cuts.
 */
export function throughHoleDepth(
  origin: [number, number, number],
  inward: [number, number, number],
  box: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
): number {
  const extent = extentAlong(box, origin, inward);
  if (!Number.isFinite(extent.max)) return 0;
  return extendThroughCut(Math.max(extent.max, 0), extent);
}

export function holeKindLabel(kind: HoleKind): string {
  if (kind === 'counterbore') return 'Counterbore';
  if (kind === 'countersink') return 'Countersink';
  if (kind === 'heatset') return 'Heat-set';
  return 'Clearance';
}
