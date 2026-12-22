/**
 * Print Profiles (Phase 1): Printer & Filament/Material types, built-in searchable presets,
 * document-level profile snapshots, and per-body resolvers.
 *
 * Pure TypeScript module (zero kernel / DOM dependencies) so core commands, stores,
 * UI components, and headless tests can share it cleanly.
 */
import type { BodyMeta, DocumentModel } from '../core/document/types';
import { mintId } from '../core/document/edit';

export type PrinterType = 'fdm' | 'resin';

export type FilamentFamily =
  | 'PLA'
  | 'PETG'
  | 'ABS'
  | 'ASA'
  | 'TPU'
  | 'Nylon'
  | 'PC'
  | 'Resin'
  | 'Other';

export const FILAMENT_FAMILIES: readonly FilamentFamily[] = [
  'PLA',
  'PETG',
  'ABS',
  'ASA',
  'TPU',
  'Nylon',
  'PC',
  'Resin',
  'Other',
];

export const COMMON_NOZZLE_SIZES_MM = [0.2, 0.4, 0.6, 0.8] as const;
export const COMMON_LAYER_HEIGHTS_MM = [0.08, 0.12, 0.16, 0.2, 0.24, 0.28] as const;
/** Explicit `BodyMeta.printProfileId` sentinel marking a body as non-printed (hardware/reference). */
export const NO_PRINT_PROFILE_ID = '__none__';

export function layerHeightsForNozzle(nozzleMm: number): readonly number[] {
  if (nozzleMm <= 0.25) return [0.04, 0.06, 0.08, 0.1, 0.12, 0.14];
  if (nozzleMm <= 0.45) return [0.08, 0.12, 0.16, 0.2, 0.24, 0.28];
  if (nozzleMm <= 0.65) return [0.12, 0.18, 0.24, 0.3, 0.36, 0.42];
  if (nozzleMm <= 0.85) return [0.16, 0.24, 0.32, 0.4, 0.48, 0.56, 0.6];
  return [0.2, 0.3, 0.4, 0.5, 0.6, 0.75];
}

export function defaultLayerHeightForNozzle(nozzleMm: number): number {
  if (nozzleMm <= 0.25) return 0.1;
  if (nozzleMm <= 0.45) return 0.2;
  if (nozzleMm <= 0.65) return 0.3;
  if (nozzleMm <= 0.85) return 0.4;
  return 0.5;
}

/**
 * Default outer-wall extrusion line width by slicer/brand convention:
 * - PrusaSlicer: ~1.125× nozzle (0.45 mm for 0.4 mm nozzle)
 * - Bambu Studio / OrcaSlicer (Bambu Lab, Voron, QIDI): nozzle + 0.02 mm (0.42 mm for 0.4 mm)
 * - Cura / Generic: 1.00× nozzle (0.40 mm for 0.4 mm)
 */
export function defaultLineWidthForNozzle(nozzleMm: number, brand?: string): number {
  const b = (brand ?? '').toLowerCase();
  if (b.includes('prusa')) {
    return Number((nozzleMm * 1.125).toFixed(2));
  }
  if (b.includes('bambu') || b.includes('voron') || b.includes('qidi')) {
    return Number((nozzleMm + 0.02).toFixed(2));
  }
  return Number(nozzleMm.toFixed(2));
}

export interface PrinterProfile {
  id: string;
  name: string;
  brand: string;
  model: string;
  type: PrinterType;
  bedX: number;
  bedY: number;
  bedZ: number;
  nozzleMm: number;
  layerHeightMm: number;
  lineWidthMm?: number;
  maxOverhangDeg: number;
  xyToleranceMm: number;
  presetId?: string;
  updatedAt: string;
}

export interface FilamentProfile {
  id: string;
  name: string;
  brand: string;
  family: FilamentFamily;
  shrinkagePct: number;
  clearanceSnugMm: number;
  clearanceStandardMm: number;
  clearanceLooseMm: number;
  threadTightOffsetMm: number;
  threadLooseOffsetMm: number;
  elephantFootMm: number;
  minWallMm: number;
  color?: string;
  autoApplyColor?: boolean;
  notes?: string;
  presetId?: string;
  updatedAt: string;
}

export type PrinterSnapshot = Omit<PrinterProfile, 'updatedAt'>;
export type FilamentSnapshot = Omit<FilamentProfile, 'updatedAt'>;

/**
 * A Printer + Material pairing attached to a `.krno` document's Design Settings.
 * Holds self-contained snapshots so opening a shared `.krno` works without the
 * author's personal library, plus optional per-design nozzle/layer-height overrides.
 */
export interface DocumentPrintProfile {
  id: string;
  label?: string;
  printerId?: string;
  materialId?: string;
  printer: PrinterSnapshot;
  /** Primary (first) filament snapshot; kept for backward compatibility. */
  material: FilamentSnapshot;
  /** All filaments loaded on this printer profile (e.g. AMS / multi-material spools). */
  materials?: FilamentSnapshot[];
  nozzleMm?: number;
  layerHeightMm?: number;
  lineWidthMm?: number;
  /** Per-design toggle: show automatic overhang warnings/heatmap for this profile (default true). */
  showOverhangWarnings?: boolean;
  /** Per-design toggle: keep overhang heatmap visible outside tool previews (default true). */
  alwaysShowOverhangs?: boolean;
  isDefault?: boolean;
}

export type PrinterPreset = Omit<PrinterProfile, 'id' | 'updatedAt' | 'presetId'> & {
  presetId: string;
};

export type FilamentPreset = Omit<FilamentProfile, 'id' | 'updatedAt' | 'presetId'> & {
  presetId: string;
};

export const PRINTER_PRESETS: readonly PrinterPreset[] = [
  // Bambu Lab
  {
    presetId: 'bambu-x1c',
    name: 'Bambu Lab X1 Carbon',
    brand: 'Bambu Lab',
    model: 'X1 Carbon',
    type: 'fdm',
    bedX: 256,
    bedY: 256,
    bedZ: 256,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 50,
    xyToleranceMm: 0.08,
  },
  {
    presetId: 'bambu-p1s',
    name: 'Bambu Lab P1S',
    brand: 'Bambu Lab',
    model: 'P1S',
    type: 'fdm',
    bedX: 256,
    bedY: 256,
    bedZ: 256,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 50,
    xyToleranceMm: 0.08,
  },
  {
    presetId: 'bambu-p1p',
    name: 'Bambu Lab P1P',
    brand: 'Bambu Lab',
    model: 'P1P',
    type: 'fdm',
    bedX: 256,
    bedY: 256,
    bedZ: 256,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.1,
  },
  {
    presetId: 'bambu-a1',
    name: 'Bambu Lab A1',
    brand: 'Bambu Lab',
    model: 'A1',
    type: 'fdm',
    bedX: 256,
    bedY: 256,
    bedZ: 256,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 48,
    xyToleranceMm: 0.1,
  },
  {
    presetId: 'bambu-a1-mini',
    name: 'Bambu Lab A1 Mini',
    brand: 'Bambu Lab',
    model: 'A1 Mini',
    type: 'fdm',
    bedX: 180,
    bedY: 180,
    bedZ: 180,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 48,
    xyToleranceMm: 0.1,
  },
  {
    presetId: 'bambu-h2d',
    name: 'Bambu Lab H2D',
    brand: 'Bambu Lab',
    model: 'H2D',
    type: 'fdm',
    bedX: 350,
    bedY: 320,
    bedZ: 325,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 50,
    xyToleranceMm: 0.08,
  },

  // Prusa
  {
    presetId: 'prusa-mk4s',
    name: 'Prusa MK4S',
    brand: 'Prusa',
    model: 'MK4S',
    type: 'fdm',
    bedX: 250,
    bedY: 210,
    bedZ: 220,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 50,
    xyToleranceMm: 0.08,
  },
  {
    presetId: 'prusa-core-one',
    name: 'Prusa CORE One',
    brand: 'Prusa',
    model: 'CORE One',
    type: 'fdm',
    bedX: 250,
    bedY: 220,
    bedZ: 270,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 50,
    xyToleranceMm: 0.08,
  },
  {
    presetId: 'prusa-mini-plus',
    name: 'Prusa MINI+',
    brand: 'Prusa',
    model: 'MINI+',
    type: 'fdm',
    bedX: 180,
    bedY: 180,
    bedZ: 180,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.1,
  },
  {
    presetId: 'prusa-xl',
    name: 'Prusa XL',
    brand: 'Prusa',
    model: 'XL',
    type: 'fdm',
    bedX: 360,
    bedY: 360,
    bedZ: 360,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 48,
    xyToleranceMm: 0.1,
  },

  // Creality
  {
    presetId: 'creality-k1c',
    name: 'Creality K1C',
    brand: 'Creality',
    model: 'K1C',
    type: 'fdm',
    bedX: 220,
    bedY: 220,
    bedZ: 250,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.1,
  },
  {
    presetId: 'creality-k1-max',
    name: 'Creality K1 Max',
    brand: 'Creality',
    model: 'K1 Max',
    type: 'fdm',
    bedX: 300,
    bedY: 300,
    bedZ: 300,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.12,
  },
  {
    presetId: 'creality-ender3-v3',
    name: 'Creality Ender-3 V3',
    brand: 'Creality',
    model: 'Ender-3 V3',
    type: 'fdm',
    bedX: 220,
    bedY: 220,
    bedZ: 250,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.12,
  },
  {
    presetId: 'creality-hi',
    name: 'Creality Hi',
    brand: 'Creality',
    model: 'Hi',
    type: 'fdm',
    bedX: 260,
    bedY: 260,
    bedZ: 300,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.1,
  },

  // Voron
  {
    presetId: 'voron-24-350',
    name: 'Voron 2.4 350',
    brand: 'Voron',
    model: '2.4 350',
    type: 'fdm',
    bedX: 350,
    bedY: 350,
    bedZ: 350,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 50,
    xyToleranceMm: 0.08,
  },
  {
    presetId: 'voron-24-300',
    name: 'Voron 2.4 300',
    brand: 'Voron',
    model: '2.4 300',
    type: 'fdm',
    bedX: 300,
    bedY: 300,
    bedZ: 300,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 50,
    xyToleranceMm: 0.08,
  },
  {
    presetId: 'voron-trident-250',
    name: 'Voron Trident 250',
    brand: 'Voron',
    model: 'Trident 250',
    type: 'fdm',
    bedX: 250,
    bedY: 250,
    bedZ: 250,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 50,
    xyToleranceMm: 0.08,
  },
  {
    presetId: 'voron-02',
    name: 'Voron 0.2',
    brand: 'Voron',
    model: '0.2',
    type: 'fdm',
    bedX: 120,
    bedY: 120,
    bedZ: 120,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 50,
    xyToleranceMm: 0.08,
  },

  // Elegoo
  {
    presetId: 'elegoo-centauri-carbon',
    name: 'Elegoo Centauri Carbon',
    brand: 'Elegoo',
    model: 'Centauri Carbon',
    type: 'fdm',
    bedX: 256,
    bedY: 256,
    bedZ: 256,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 48,
    xyToleranceMm: 0.1,
  },
  {
    presetId: 'elegoo-neptune4-pro',
    name: 'Elegoo Neptune 4 Pro',
    brand: 'Elegoo',
    model: 'Neptune 4 Pro',
    type: 'fdm',
    bedX: 225,
    bedY: 225,
    bedZ: 265,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.12,
  },
  {
    presetId: 'elegoo-mars5-ultra',
    name: 'Elegoo Mars 5 Ultra',
    brand: 'Elegoo',
    model: 'Mars 5 Ultra',
    type: 'resin',
    bedX: 153,
    bedY: 78,
    bedZ: 165,
    nozzleMm: 0.02,
    layerHeightMm: 0.05,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.05,
  },
  {
    presetId: 'elegoo-saturn4-ultra',
    name: 'Elegoo Saturn 4 Ultra',
    brand: 'Elegoo',
    model: 'Saturn 4 Ultra',
    type: 'resin',
    bedX: 219,
    bedY: 123,
    bedZ: 220,
    nozzleMm: 0.02,
    layerHeightMm: 0.05,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.05,
  },

  // Anycubic
  {
    presetId: 'anycubic-kobra3',
    name: 'Anycubic Kobra 3',
    brand: 'Anycubic',
    model: 'Kobra 3',
    type: 'fdm',
    bedX: 250,
    bedY: 250,
    bedZ: 260,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.12,
  },
  {
    presetId: 'anycubic-photon-mono-m7',
    name: 'Anycubic Photon Mono M7',
    brand: 'Anycubic',
    model: 'Photon Mono M7',
    type: 'resin',
    bedX: 223,
    bedY: 126,
    bedZ: 230,
    nozzleMm: 0.02,
    layerHeightMm: 0.05,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.05,
  },

  // QIDI
  {
    presetId: 'qidi-plus4',
    name: 'QIDI Plus 4',
    brand: 'QIDI',
    model: 'Plus 4',
    type: 'fdm',
    bedX: 305,
    bedY: 305,
    bedZ: 280,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    maxOverhangDeg: 48,
    xyToleranceMm: 0.08,
  },

  // Generic
  {
    presetId: 'generic-fdm',
    name: 'Generic FDM',
    brand: 'Generic',
    model: 'FDM 220×220',
    type: 'fdm',
    bedX: 220,
    bedY: 220,
    bedZ: 250,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.15,
  },
  {
    presetId: 'generic-resin',
    name: 'Generic Resin',
    brand: 'Generic',
    model: 'MSLA',
    type: 'resin',
    bedX: 160,
    bedY: 100,
    bedZ: 180,
    nozzleMm: 0.05,
    layerHeightMm: 0.05,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.05,
  },
];

export const FILAMENT_PRESETS: readonly FilamentPreset[] = [
  // Generic
  {
    presetId: 'generic-pla',
    name: 'Generic PLA',
    brand: 'Generic',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.25,
    clearanceLooseMm: 0.4,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.25,
    minWallMm: 0.8,
    color: '#6b7280',
    autoApplyColor: false,
    notes: 'Baseline PLA profile for everyday rigid prototypes.',
  },
  {
    presetId: 'generic-pla-plus',
    name: 'Generic PLA+',
    brand: 'Generic',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.25,
    clearanceLooseMm: 0.4,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.25,
    minWallMm: 0.8,
    color: '#4b5563',
    autoApplyColor: false,
    notes: 'Toughened PLA blend with slightly higher impact resistance.',
  },
  {
    presetId: 'generic-petg',
    name: 'Generic PETG',
    brand: 'Generic',
    family: 'PETG',
    shrinkagePct: 0.2,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.3,
    minWallMm: 1.0,
    color: '#0ea5e9',
    autoApplyColor: false,
    notes: 'Slightly extra clearance helps compensate for PETG stringing/ooze.',
  },
  {
    presetId: 'generic-abs',
    name: 'Generic ABS',
    brand: 'Generic',
    family: 'ABS',
    shrinkagePct: 0.6,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.35,
    minWallMm: 1.2,
    color: '#374151',
    autoApplyColor: false,
    notes: 'Expect ~0.5–0.8% shrinkage; enclose for dimensional accuracy.',
  },
  {
    presetId: 'generic-asa',
    name: 'Generic ASA',
    brand: 'Generic',
    family: 'ASA',
    shrinkagePct: 0.5,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.3,
    minWallMm: 1.2,
    color: '#64748b',
    autoApplyColor: false,
    notes: 'UV-stable outdoor filament; slightly lower shrink than ABS.',
  },
  {
    presetId: 'generic-tpu-95a',
    name: 'Generic TPU 95A',
    brand: 'Generic',
    family: 'TPU',
    shrinkagePct: 0.3,
    clearanceSnugMm: 0.25,
    clearanceStandardMm: 0.4,
    clearanceLooseMm: 0.6,
    threadTightOffsetMm: -0.3,
    threadLooseOffsetMm: 0.5,
    elephantFootMm: 0.3,
    minWallMm: 1.2,
    color: '#f97316',
    autoApplyColor: false,
    notes: 'Flexible elastomer; allow looser slip clearance on rigid mates.',
  },
  {
    presetId: 'generic-pa-cf',
    name: 'Generic PA-CF (Nylon)',
    brand: 'Generic',
    family: 'Nylon',
    shrinkagePct: 0.45,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.25,
    minWallMm: 1.2,
    color: '#27272a',
    autoApplyColor: false,
    notes: 'Carbon-filled nylon; stiff, low warp, keep filament dry.',
  },
  {
    presetId: 'generic-resin-std',
    name: 'Generic Standard Resin',
    brand: 'Generic',
    family: 'Resin',
    shrinkagePct: 0.2,
    clearanceSnugMm: 0.08,
    clearanceStandardMm: 0.15,
    clearanceLooseMm: 0.25,
    threadTightOffsetMm: -0.1,
    threadLooseOffsetMm: 0.25,
    elephantFootMm: 0.15,
    minWallMm: 0.8,
    color: '#94a3b8',
    autoApplyColor: false,
    notes: 'Fine detail MSLA resin; account for base-layer bloom.',
  },
  {
    presetId: 'generic-resin-tough',
    name: 'Generic Tough Resin',
    brand: 'Generic',
    family: 'Resin',
    shrinkagePct: 0.25,
    clearanceSnugMm: 0.1,
    clearanceStandardMm: 0.18,
    clearanceLooseMm: 0.3,
    threadTightOffsetMm: -0.1,
    threadLooseOffsetMm: 0.28,
    elephantFootMm: 0.18,
    minWallMm: 1.0,
    color: '#52525b',
    autoApplyColor: false,
    notes: 'ABS-like tough resin suitable for snap-fits and light enclosures.',
  },

  // Bambu Lab
  {
    presetId: 'bambu-pla-basic',
    name: 'Bambu PLA Basic',
    brand: 'Bambu Lab',
    family: 'PLA',
    shrinkagePct: 0.12,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.22,
    clearanceLooseMm: 0.35,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.2,
    minWallMm: 0.8,
    color: '#00ae42',
    autoApplyColor: false,
    notes: 'Consistent diameter and flow; crisp overhangs on Bambu printers.',
  },
  {
    presetId: 'bambu-pla-matte',
    name: 'Bambu PLA Matte',
    brand: 'Bambu Lab',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.24,
    clearanceLooseMm: 0.38,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.2,
    minWallMm: 0.8,
    color: '#71717a',
    autoApplyColor: false,
    notes: 'Low-sheen matte finish that hides layer lines well.',
  },
  {
    presetId: 'bambu-pla-silk',
    name: 'Bambu PLA Silk',
    brand: 'Bambu Lab',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.18,
    clearanceStandardMm: 0.28,
    clearanceLooseMm: 0.42,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.25,
    minWallMm: 1.0,
    color: '#d4af37',
    autoApplyColor: false,
    notes: 'Cosmetic silk sheen; slightly weaker layer adhesion than PLA Basic.',
  },
  {
    presetId: 'bambu-petg-hf',
    name: 'Bambu PETG HF',
    brand: 'Bambu Lab',
    family: 'PETG',
    shrinkagePct: 0.18,
    clearanceSnugMm: 0.18,
    clearanceStandardMm: 0.28,
    clearanceLooseMm: 0.42,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.25,
    minWallMm: 1.0,
    color: '#2563eb',
    autoApplyColor: false,
    notes: 'High-flow matte-ish PETG tuned for fast CoreXY printing.',
  },
  {
    presetId: 'bambu-tpu-95a-hf',
    name: 'Bambu TPU 95A HF',
    brand: 'Bambu Lab',
    family: 'TPU',
    shrinkagePct: 0.25,
    clearanceSnugMm: 0.22,
    clearanceStandardMm: 0.35,
    clearanceLooseMm: 0.55,
    threadTightOffsetMm: -0.3,
    threadLooseOffsetMm: 0.5,
    elephantFootMm: 0.25,
    minWallMm: 1.2,
    color: '#f59e0b',
    autoApplyColor: false,
    notes: 'High-flow 95A TPU for grips, feet, and gaskets.',
  },
  {
    presetId: 'bambu-abs',
    name: 'Bambu ABS',
    brand: 'Bambu Lab',
    family: 'ABS',
    shrinkagePct: 0.55,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.3,
    minWallMm: 1.2,
    color: '#1f2937',
    autoApplyColor: false,
    notes: 'Chamber-friendly ABS for heat-resistant brackets.',
  },
  {
    presetId: 'bambu-asa',
    name: 'Bambu ASA',
    brand: 'Bambu Lab',
    family: 'ASA',
    shrinkagePct: 0.45,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.28,
    minWallMm: 1.2,
    color: '#475569',
    autoApplyColor: false,
    notes: 'Outdoor UV-resistant engineering filament.',
  },
  {
    presetId: 'bambu-paht-cf',
    name: 'Bambu PAHT-CF',
    brand: 'Bambu Lab',
    family: 'Nylon',
    shrinkagePct: 0.4,
    clearanceSnugMm: 0.18,
    clearanceStandardMm: 0.28,
    clearanceLooseMm: 0.42,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.42,
    elephantFootMm: 0.25,
    minWallMm: 1.2,
    color: '#18181b',
    autoApplyColor: false,
    notes: 'High-temp carbon-fiber PA12 blend for structural parts.',
  },

  // Overture
  {
    presetId: 'overture-pla',
    name: 'Overture PLA',
    brand: 'Overture',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.25,
    clearanceLooseMm: 0.4,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.25,
    minWallMm: 0.8,
    color: '#3b82f6',
    autoApplyColor: false,
    notes: 'Reliable everyday PLA; consistent dimensional stability.',
  },
  {
    presetId: 'overture-matte-pla',
    name: 'Overture Matte PLA',
    brand: 'Overture',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.16,
    clearanceStandardMm: 0.26,
    clearanceLooseMm: 0.4,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.25,
    minWallMm: 0.9,
    color: '#a8a29e',
    autoApplyColor: false,
    notes: 'Soft matte texture; slightly softer than standard PLA.',
  },
  {
    presetId: 'overture-super-pla-plus',
    name: 'Overture Super PLA+',
    brand: 'Overture',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.25,
    clearanceLooseMm: 0.4,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.25,
    minWallMm: 0.8,
    color: '#27272a',
    autoApplyColor: false,
    notes: 'Higher toughness PLA+ for functional mounts and clips.',
  },
  {
    presetId: 'overture-petg',
    name: 'Overture PETG',
    brand: 'Overture',
    family: 'PETG',
    shrinkagePct: 0.2,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.3,
    minWallMm: 1.0,
    color: '#0284c7',
    autoApplyColor: false,
    notes: 'Dry before printing to reduce stringing and tighten clearances.',
  },
  {
    presetId: 'overture-tpu-95a',
    name: 'Overture TPU 95A',
    brand: 'Overture',
    family: 'TPU',
    shrinkagePct: 0.3,
    clearanceSnugMm: 0.25,
    clearanceStandardMm: 0.4,
    clearanceLooseMm: 0.6,
    threadTightOffsetMm: -0.3,
    threadLooseOffsetMm: 0.5,
    elephantFootMm: 0.3,
    minWallMm: 1.2,
    color: '#ea580c',
    autoApplyColor: false,
    notes: 'Classic 95A flexible filament for bumpers, seals, and sleeves.',
  },
  {
    presetId: 'overture-hs-tpu',
    name: 'Overture High-Speed TPU',
    brand: 'Overture',
    family: 'TPU',
    shrinkagePct: 0.28,
    clearanceSnugMm: 0.24,
    clearanceStandardMm: 0.38,
    clearanceLooseMm: 0.56,
    threadTightOffsetMm: -0.3,
    threadLooseOffsetMm: 0.5,
    elephantFootMm: 0.28,
    minWallMm: 1.2,
    color: '#f97316',
    autoApplyColor: false,
    notes: 'Slightly stiffer high-speed 95A TPU with cleaner overhangs.',
  },
  {
    presetId: 'overture-abs',
    name: 'Overture ABS',
    brand: 'Overture',
    family: 'ABS',
    shrinkagePct: 0.6,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.35,
    minWallMm: 1.2,
    color: '#52525b',
    autoApplyColor: false,
    notes: 'Standard enclosure ABS; calibrate shrinkage for large parts.',
  },

  // SainSmart
  {
    presetId: 'sainsmart-tpu-95a',
    name: 'SainSmart TPU 95A',
    brand: 'SainSmart',
    family: 'TPU',
    shrinkagePct: 0.3,
    clearanceSnugMm: 0.25,
    clearanceStandardMm: 0.4,
    clearanceLooseMm: 0.6,
    threadTightOffsetMm: -0.3,
    threadLooseOffsetMm: 0.5,
    elephantFootMm: 0.3,
    minWallMm: 1.2,
    color: '#10b981',
    autoApplyColor: false,
    notes: 'Very popular 95A TPU; strong inter-layer bonding.',
  },
  {
    presetId: 'sainsmart-tpu-92a',
    name: 'SainSmart TPU 92A',
    brand: 'SainSmart',
    family: 'TPU',
    shrinkagePct: 0.35,
    clearanceSnugMm: 0.28,
    clearanceStandardMm: 0.45,
    clearanceLooseMm: 0.65,
    threadTightOffsetMm: -0.35,
    threadLooseOffsetMm: 0.55,
    elephantFootMm: 0.32,
    minWallMm: 1.4,
    color: '#14b8a6',
    autoApplyColor: false,
    notes: 'Softer 92A flex; print slowly and avoid unsupported thin bridges.',
  },
  {
    presetId: 'sainsmart-pro3-pla',
    name: 'SainSmart PRO-3 PLA',
    brand: 'SainSmart',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.25,
    clearanceLooseMm: 0.4,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.25,
    minWallMm: 0.8,
    color: '#3f3f46',
    autoApplyColor: false,
    notes: 'Rigid PLA formula for crisp mechanical fits.',
  },
  {
    presetId: 'sainsmart-petg',
    name: 'SainSmart PETG',
    brand: 'SainSmart',
    family: 'PETG',
    shrinkagePct: 0.2,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.3,
    minWallMm: 1.0,
    color: '#0891b2',
    autoApplyColor: false,
    notes: 'Balanced PETG with good chemical and heat resistance.',
  },

  // Polymaker
  {
    presetId: 'polymaker-polylite-pla',
    name: 'Polymaker PolyLite PLA',
    brand: 'Polymaker',
    family: 'PLA',
    shrinkagePct: 0.14,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.24,
    clearanceLooseMm: 0.38,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.22,
    minWallMm: 0.8,
    color: '#6366f1',
    autoApplyColor: false,
  },
  {
    presetId: 'polymaker-polyterra-pla',
    name: 'Polymaker PolyTerra PLA',
    brand: 'Polymaker',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.16,
    clearanceStandardMm: 0.25,
    clearanceLooseMm: 0.4,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.22,
    minWallMm: 0.8,
    color: '#84cc16',
    autoApplyColor: false,
    notes: 'Eco matte bioplastic PLA with effortless support removal.',
  },
  {
    presetId: 'polymaker-polylite-petg',
    name: 'Polymaker PolyLite PETG',
    brand: 'Polymaker',
    family: 'PETG',
    shrinkagePct: 0.2,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.28,
    minWallMm: 1.0,
    color: '#06b6d4',
    autoApplyColor: false,
  },
  {
    presetId: 'polymaker-polylite-asa',
    name: 'Polymaker PolyLite ASA',
    brand: 'Polymaker',
    family: 'ASA',
    shrinkagePct: 0.45,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.28,
    minWallMm: 1.2,
    color: '#475569',
    autoApplyColor: false,
  },
  {
    presetId: 'polymaker-polyflex-tpu95',
    name: 'Polymaker PolyFlex TPU95',
    brand: 'Polymaker',
    family: 'TPU',
    shrinkagePct: 0.3,
    clearanceSnugMm: 0.25,
    clearanceStandardMm: 0.4,
    clearanceLooseMm: 0.6,
    threadTightOffsetMm: -0.3,
    threadLooseOffsetMm: 0.5,
    elephantFootMm: 0.3,
    minWallMm: 1.2,
    color: '#facc15',
    autoApplyColor: false,
  },

  // Prusament
  {
    presetId: 'prusament-pla',
    name: 'Prusament PLA',
    brand: 'Prusament',
    family: 'PLA',
    shrinkagePct: 0.12,
    clearanceSnugMm: 0.14,
    clearanceStandardMm: 0.22,
    clearanceLooseMm: 0.35,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.2,
    minWallMm: 0.8,
    color: '#f97316',
    autoApplyColor: false,
    notes: 'Tight ±0.02 mm filament tolerance.',
  },
  {
    presetId: 'prusament-petg',
    name: 'Prusament PETG',
    brand: 'Prusament',
    family: 'PETG',
    shrinkagePct: 0.18,
    clearanceSnugMm: 0.18,
    clearanceStandardMm: 0.28,
    clearanceLooseMm: 0.42,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.25,
    minWallMm: 1.0,
    color: '#fb923c',
    autoApplyColor: false,
  },
  {
    presetId: 'prusament-asa',
    name: 'Prusament ASA',
    brand: 'Prusament',
    family: 'ASA',
    shrinkagePct: 0.45,
    clearanceSnugMm: 0.18,
    clearanceStandardMm: 0.28,
    clearanceLooseMm: 0.42,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.28,
    minWallMm: 1.2,
    color: '#1e293b',
    autoApplyColor: false,
  },
  {
    presetId: 'prusament-pc-blend',
    name: 'Prusament PC Blend',
    brand: 'Prusament',
    family: 'PC',
    shrinkagePct: 0.55,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.3,
    minWallMm: 1.2,
    color: '#334155',
    autoApplyColor: false,
    notes: 'High-strength polycarbonate blend for heat/load parts.',
  },

  // eSUN
  {
    presetId: 'esun-pla-plus',
    name: 'eSUN PLA+',
    brand: 'eSUN',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.25,
    clearanceLooseMm: 0.4,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.25,
    minWallMm: 0.8,
    color: '#1d4ed8',
    autoApplyColor: false,
  },
  {
    presetId: 'esun-petg',
    name: 'eSUN PETG',
    brand: 'eSUN',
    family: 'PETG',
    shrinkagePct: 0.2,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.3,
    minWallMm: 1.0,
    color: '#0369a1',
    autoApplyColor: false,
  },
  {
    presetId: 'esun-abs-plus',
    name: 'eSUN ABS+',
    brand: 'eSUN',
    family: 'ABS',
    shrinkagePct: 0.55,
    clearanceSnugMm: 0.2,
    clearanceStandardMm: 0.3,
    clearanceLooseMm: 0.45,
    threadTightOffsetMm: -0.15,
    threadLooseOffsetMm: 0.45,
    elephantFootMm: 0.32,
    minWallMm: 1.2,
    color: '#374151',
    autoApplyColor: false,
  },
  {
    presetId: 'esun-tpu-95a',
    name: 'eSUN TPU 95A',
    brand: 'eSUN',
    family: 'TPU',
    shrinkagePct: 0.3,
    clearanceSnugMm: 0.25,
    clearanceStandardMm: 0.4,
    clearanceLooseMm: 0.6,
    threadTightOffsetMm: -0.3,
    threadLooseOffsetMm: 0.5,
    elephantFootMm: 0.3,
    minWallMm: 1.2,
    color: '#ec4899',
    autoApplyColor: false,
  },
];

function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

/** Case-insensitive multi-token search across printer name, brand, model, type, and bed size. */
export function matchesPrinterQuery(
  p: Pick<PrinterProfile, 'name' | 'brand' | 'model' | 'type' | 'bedX' | 'bedY' | 'bedZ' | 'nozzleMm'>,
  query: string,
): boolean {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return true;
  const hay = `${p.name} ${p.brand} ${p.model} ${p.type} ${p.bedX}x${p.bedY}x${p.bedZ} ${p.nozzleMm}`.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

/** Case-insensitive multi-token search across filament name, brand, family, and notes. */
export function matchesFilamentQuery(
  f: Pick<FilamentProfile, 'name' | 'brand' | 'family' | 'notes'>,
  query: string,
): boolean {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return true;
  const hay = `${f.name} ${f.brand} ${f.family} ${f.notes ?? ''}`.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

export function uniqueProfileName(base: string, existingNames: readonly string[]): string {
  const trimmed = base.trim() || 'Profile';
  const taken = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  let i = 2;
  while (taken.has(`${trimmed} ${i}`.toLowerCase())) i += 1;
  return `${trimmed} ${i}`;
}

export function createPrinterFromPreset(
  preset: PrinterPreset,
  customName?: string,
): PrinterProfile {
  return {
    id: mintId('prn_'),
    name: (customName ?? preset.name).trim() || preset.name,
    brand: preset.brand,
    model: preset.model,
    type: preset.type,
    bedX: preset.bedX,
    bedY: preset.bedY,
    bedZ: preset.bedZ,
    nozzleMm: preset.nozzleMm,
    layerHeightMm: preset.layerHeightMm,
    lineWidthMm: preset.lineWidthMm ?? defaultLineWidthForNozzle(preset.nozzleMm, preset.brand),
    maxOverhangDeg: preset.maxOverhangDeg,
    xyToleranceMm: preset.xyToleranceMm,
    presetId: preset.presetId,
    updatedAt: new Date().toISOString(),
  };
}

export function createCustomPrinter(name = 'Custom Printer'): PrinterProfile {
  return {
    id: mintId('prn_'),
    name,
    brand: 'Custom',
    model: 'Custom FDM',
    type: 'fdm',
    bedX: 220,
    bedY: 220,
    bedZ: 250,
    nozzleMm: 0.4,
    layerHeightMm: 0.2,
    lineWidthMm: 0.4,
    maxOverhangDeg: 45,
    xyToleranceMm: 0.12,
    updatedAt: new Date().toISOString(),
  };
}

export function createFilamentFromPreset(
  preset: FilamentPreset,
  customName?: string,
): FilamentProfile {
  return {
    id: mintId('fil_'),
    name: (customName ?? preset.name).trim() || preset.name,
    brand: preset.brand,
    family: preset.family,
    shrinkagePct: preset.shrinkagePct,
    clearanceSnugMm: preset.clearanceSnugMm,
    clearanceStandardMm: preset.clearanceStandardMm,
    clearanceLooseMm: preset.clearanceLooseMm,
    threadTightOffsetMm: preset.threadTightOffsetMm,
    threadLooseOffsetMm: preset.threadLooseOffsetMm,
    elephantFootMm: preset.elephantFootMm,
    minWallMm: preset.minWallMm,
    color: preset.color,
    autoApplyColor: preset.autoApplyColor ?? false,
    notes: preset.notes,
    presetId: preset.presetId,
    updatedAt: new Date().toISOString(),
  };
}

export function createCustomFilament(name = 'Custom Filament'): FilamentProfile {
  return {
    id: mintId('fil_'),
    name,
    brand: 'Custom',
    family: 'PLA',
    shrinkagePct: 0.15,
    clearanceSnugMm: 0.15,
    clearanceStandardMm: 0.25,
    clearanceLooseMm: 0.4,
    threadTightOffsetMm: -0.2,
    threadLooseOffsetMm: 0.4,
    elephantFootMm: 0.25,
    minWallMm: 0.8,
    autoApplyColor: false,
    updatedAt: new Date().toISOString(),
  };
}

function toPrinterSnapshot(printer: PrinterProfile | PrinterPreset): PrinterSnapshot {
  if ('updatedAt' in printer) {
    const { updatedAt: _u, ...snap } = printer;
    return { ...snap };
  }
  return {
    id: printer.presetId,
    name: printer.name,
    brand: printer.brand,
    model: printer.model,
    type: printer.type,
    bedX: printer.bedX,
    bedY: printer.bedY,
    bedZ: printer.bedZ,
    nozzleMm: printer.nozzleMm,
    layerHeightMm: printer.layerHeightMm,
    lineWidthMm: printer.lineWidthMm ?? defaultLineWidthForNozzle(printer.nozzleMm, printer.brand),
    maxOverhangDeg: printer.maxOverhangDeg,
    xyToleranceMm: printer.xyToleranceMm,
    presetId: printer.presetId,
  };
}

function toFilamentSnapshot(material: FilamentProfile | FilamentPreset): FilamentSnapshot {
  if ('updatedAt' in material) {
    const { updatedAt: _u, ...snap } = material;
    return { ...snap };
  }
  return {
    id: material.presetId,
    name: material.name,
    brand: material.brand,
    family: material.family,
    shrinkagePct: material.shrinkagePct,
    clearanceSnugMm: material.clearanceSnugMm,
    clearanceStandardMm: material.clearanceStandardMm,
    clearanceLooseMm: material.clearanceLooseMm,
    threadTightOffsetMm: material.threadTightOffsetMm,
    threadLooseOffsetMm: material.threadLooseOffsetMm,
    elephantFootMm: material.elephantFootMm,
    minWallMm: material.minWallMm,
    color: material.color,
    autoApplyColor: material.autoApplyColor ?? false,
    notes: material.notes,
    presetId: material.presetId,
  };
}

export function createDocumentPrintProfile(
  printer: PrinterProfile | PrinterPreset,
  material: FilamentProfile | FilamentPreset,
  overrides?: {
    id?: string;
    label?: string;
    materials?: (FilamentProfile | FilamentPreset)[];
    nozzleMm?: number;
    layerHeightMm?: number;
    lineWidthMm?: number;
    isDefault?: boolean;
  },
): DocumentPrintProfile {
  const pSnap = toPrinterSnapshot(printer);
  const mSnaps =
    overrides?.materials && overrides.materials.length > 0
      ? overrides.materials.map(toFilamentSnapshot)
      : [toFilamentSnapshot(material)];
  const primarySnap = mSnaps[0]!;
  return {
    id: overrides?.id ?? mintId('dp_'),
    ...(overrides?.label?.trim() ? { label: overrides.label.trim() } : {}),
    ...('updatedAt' in printer ? { printerId: printer.id } : {}),
    ...('updatedAt' in material ? { materialId: material.id } : {}),
    printer: pSnap,
    material: primarySnap,
    ...(mSnaps.length > 1 ? { materials: mSnaps } : {}),
    ...(typeof overrides?.nozzleMm === 'number' && overrides.nozzleMm > 0
      ? { nozzleMm: overrides.nozzleMm }
      : {}),
    ...(typeof overrides?.layerHeightMm === 'number' && overrides.layerHeightMm > 0
      ? { layerHeightMm: overrides.layerHeightMm }
      : {}),
    ...(typeof overrides?.lineWidthMm === 'number' && overrides.lineWidthMm > 0
      ? { lineWidthMm: overrides.lineWidthMm }
      : {}),
    ...(overrides?.isDefault ? { isDefault: true } : {}),
  };
}

/** Returns all filaments loaded on a DocumentPrintProfile (may be empty if only a printer was added). */
export function profileMaterials(profile: DocumentPrintProfile): FilamentSnapshot[] {
  if (Array.isArray(profile.materials)) return profile.materials;
  return [profile.material];
}

export function documentProfileLabel(profile: DocumentPrintProfile): string {
  if (profile.label?.trim()) return profile.label.trim();
  return `${profile.printer.name} · ${profile.material.name}`;
}

export function documentProfileShortLabel(profile: DocumentPrintProfile): string {
  if (profile.label?.trim()) return profile.label.trim();
  return profile.material.name.replace(/^(Generic|Bambu|Overture|SainSmart|Polymaker|Prusament|eSUN)\s+/i, '');
}

export function effectiveNozzleMm(profile: DocumentPrintProfile): number {
  return typeof profile.nozzleMm === 'number' && profile.nozzleMm > 0
    ? profile.nozzleMm
    : profile.printer.nozzleMm;
}

export function effectiveLayerHeightMm(profile: DocumentPrintProfile): number {
  return typeof profile.layerHeightMm === 'number' && profile.layerHeightMm > 0
    ? profile.layerHeightMm
    : profile.printer.layerHeightMm;
}

export function effectiveLineWidthMm(profile: DocumentPrintProfile): number {
  if (typeof profile.lineWidthMm === 'number' && profile.lineWidthMm > 0) {
    return profile.lineWidthMm;
  }
  if (typeof profile.printer.lineWidthMm === 'number' && profile.printer.lineWidthMm > 0) {
    return profile.printer.lineWidthMm;
  }
  return defaultLineWidthForNozzle(effectiveNozzleMm(profile), profile.printer.brand);
}

/**
 * Returns the normalized 3D-print "Up" axis for a body (`-bottomNormal` when a custom
 * `printOrientation` is set, otherwise world `+Z`).
 */
export function bodyPrintUpAxis(body?: Pick<BodyMeta, 'printOrientation'>): [number, number, number] {
  const bn = body?.printOrientation?.bottomNormal;
  if (!bn) return [0, 0, 1];
  const len = Math.hypot(bn[0], bn[1], bn[2]);
  if (len < 1e-6) return [0, 0, 1];
  return [-bn[0] / len || 0, -bn[1] / len || 0, -bn[2] / len || 0];
}

export function getDefaultDocumentPrintProfile(
  doc: Pick<DocumentModel, 'printProfiles'>,
): DocumentPrintProfile | null {
  const list = doc.printProfiles;
  if (!list || list.length === 0) return null;
  if (list.length === 1) return list[0]!;
  return list.find((p) => p.isDefault) ?? list[0]!;
}

export function resolveBodyPrintProfile(
  doc: Pick<DocumentModel, 'printProfiles' | 'bodies'>,
  bodyId: string,
): { profile: DocumentPrintProfile; inherited: boolean } | null {
  const list = doc.printProfiles;
  if (!list || list.length === 0) return null;
  const assignedId = doc.bodies[bodyId]?.printProfileId;
  if (assignedId === NO_PRINT_PROFILE_ID) return null;
  if (assignedId) {
    const matched = list.find((p) => p.id === assignedId);
    if (matched) return { profile: matched, inherited: false };
  }
  const fallback = getDefaultDocumentPrintProfile(doc);
  return fallback ? { profile: fallback, inherited: true } : null;
}
