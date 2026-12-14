import type { AppearanceMaterialId, AppearanceSpec } from '../document/types';

export interface MaterialPreset {
  id: AppearanceMaterialId;
  label: string;
  shortLabel: string;
  category: '3D Print' | 'Paint' | 'Metal' | 'Glass' | 'Natural';
  defaultColor: string;
  roughness: number;
  metalness: number;
  opacity: number;
  bumpScale?: number;
}

export interface FilamentColorSwatch {
  id: string;
  name: string;
  color: string;
  material?: AppearanceMaterialId;
}

export const MATERIAL_PRESETS: MaterialPreset[] = [
  {
    id: 'solid',
    label: 'Solid Color',
    shortLabel: 'Solid',
    category: 'Paint',
    defaultColor: '#3b82f6',
    roughness: 0.52,
    metalness: 0.0,
    opacity: 1,
  },
  {
    id: 'paint-matte',
    label: 'Matte Paint',
    shortLabel: 'Matte',
    category: 'Paint',
    defaultColor: '#64748b',
    roughness: 0.82,
    metalness: 0.02,
    opacity: 1,
  },
  {
    id: 'paint-satin',
    label: 'Satin Paint',
    shortLabel: 'Satin',
    category: 'Paint',
    defaultColor: '#e2e8f0',
    roughness: 0.42,
    metalness: 0.05,
    opacity: 1,
  },
  {
    id: 'paint-glossy',
    label: 'Glossy Paint',
    shortLabel: 'Glossy',
    category: 'Paint',
    defaultColor: '#dc2626',
    roughness: 0.14,
    metalness: 0.08,
    opacity: 1,
  },
  {
    id: 'metal-brushed',
    label: 'Brushed Metal',
    shortLabel: 'Metal',
    category: 'Metal',
    defaultColor: '#c0c7d0',
    roughness: 0.32,
    metalness: 0.88,
    opacity: 1,
    bumpScale: 0.16,
  },
  {
    id: 'metal-chrome',
    label: 'Chrome Mirror',
    shortLabel: 'Mirror',
    category: 'Metal',
    defaultColor: '#e5e9f0',
    roughness: 0.06,
    metalness: 0.98,
    opacity: 1,
  },
  {
    id: 'glass',
    label: 'Clear Glass',
    shortLabel: 'Glass',
    category: 'Glass',
    defaultColor: '#bae6fd',
    roughness: 0.08,
    metalness: 0.05,
    opacity: 0.34,
  },
  {
    id: 'wood',
    label: 'Wood Grain',
    shortLabel: 'Wood',
    category: 'Natural',
    defaultColor: '#a47148',
    roughness: 0.68,
    metalness: 0.02,
    opacity: 1,
    bumpScale: 0.24,
  },
  {
    id: 'concrete',
    label: 'Concrete',
    shortLabel: 'Concrete',
    category: 'Natural',
    defaultColor: '#9ca3af',
    roughness: 0.92,
    metalness: 0.0,
    opacity: 1,
    bumpScale: 0.38,
  },
  {
    id: 'fabric',
    label: 'Woven Fabric',
    shortLabel: 'Fabric',
    category: 'Natural',
    defaultColor: '#475569',
    roughness: 0.9,
    metalness: 0.0,
    opacity: 1,
    bumpScale: 0.3,
  },
  {
    id: 'rubber',
    label: 'Rubber / TPU',
    shortLabel: 'Rubber',
    category: 'Natural',
    defaultColor: '#27272a',
    roughness: 0.78,
    metalness: 0.0,
    opacity: 1,
    bumpScale: 0.18,
  },
  {
    id: '3d-printed',
    label: '3D Printed (PLA)',
    shortLabel: '3D Print',
    category: '3D Print',
    defaultColor: '#3b82f6',
    roughness: 0.48,
    metalness: 0.04,
    opacity: 1,
    bumpScale: 0.32,
  },
  {
    id: 'pla-silk',
    label: '3D Printed (Silk)',
    shortLabel: 'PLA Silk',
    category: '3D Print',
    defaultColor: '#d4af37',
    roughness: 0.24,
    metalness: 0.62,
    opacity: 1,
    bumpScale: 0.22,
  },
];

export const MATERIAL_PRESET_BY_ID: Record<AppearanceMaterialId, MaterialPreset> = Object.fromEntries(
  MATERIAL_PRESETS.map((p) => [p.id, p]),
) as Record<AppearanceMaterialId, MaterialPreset>;

/** Common 3D printer filament colors (PLA / PETG / Silk staples). */
export const COMMON_FILAMENT_COLORS: FilamentColorSwatch[] = [
  { id: 'fil_jet_black', name: 'Jet Black', color: '#08080a' },
  { id: 'fil_charcoal', name: 'Matte Charcoal', color: '#27272a' },
  { id: 'fil_ash_gray', name: 'Ash Gray', color: '#9ca3af' },
  { id: 'fil_bone_white', name: 'Bone White', color: '#e7e5e0' },
  { id: 'fil_pure_white', name: 'Jade White', color: '#f8fafc' },
  { id: 'fil_red', name: 'Scarlet Red', color: '#dc2626' },
  { id: 'fil_orange', name: 'Signal Orange', color: '#f97316' },
  { id: 'fil_yellow', name: 'Sunflower Yellow', color: '#eab308' },
  { id: 'fil_bambu_green', name: 'Bambu Green', color: '#16a34a' },
  { id: 'fil_forest_green', name: 'Forest Green', color: '#166534' },
  { id: 'fil_cyan', name: 'Cyan Blue', color: '#06b6d4' },
  { id: 'fil_cobalt_blue', name: 'Cobalt Blue', color: '#2563eb' },
  { id: 'fil_navy', name: 'Navy Blue', color: '#1e3a8a' },
  { id: 'fil_purple', name: 'Indigo Purple', color: '#7c3aed' },
  { id: 'fil_pink', name: 'Sakura Pink', color: '#ec4899' },
  { id: 'fil_tan', name: 'Desert Tan', color: '#c2a378' },
  { id: 'fil_brown', name: 'Walnut Brown', color: '#78350f' },
  { id: 'fil_silk_gold', name: 'Silk Gold', color: '#d4af37', material: 'pla-silk' },
  { id: 'fil_silk_silver', name: 'Silk Silver', color: '#cbd5e1', material: 'pla-silk' },
  { id: 'fil_silk_copper', name: 'Silk Copper', color: '#b87333', material: 'pla-silk' },
];

const SAVED_COLORS_KEY = 'gcad:savedAppearanceColors:v1';

export function normalizeHex(raw: string): string {
  const clean = raw.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return `#${clean}`.toLowerCase();
  }
  return '#3b82f6';
}

function hexToRgb(hex: string): [number, number, number] {
  const h = normalizeHex(hex).slice(1);
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

/**
 * Finds the closest common 3D filament color to an arbitrary appearance color
 * (using perceptual red-weighted RGB distance) so textured/material CAD faces
 * map cleanly to printable filament slots in 3D Print mode.
 */
export function closestFilamentColor(hex: string): FilamentColorSwatch {
  const [r1, g1, b1] = hexToRgb(hex);
  let best = COMMON_FILAMENT_COLORS[0];
  let bestDist = Infinity;
  for (const swatch of COMMON_FILAMENT_COLORS) {
    const [r2, g2, b2] = hexToRgb(swatch.color);
    const rMean = (r1 + r2) / 2;
    const dr = r1 - r2;
    const dg = g1 - g2;
    const db = b1 - b2;
    const dist =
      (2 + rMean / 256) * dr * dr +
      4 * dg * dg +
      (2 + (255 - rMean) / 256) * db * db;
    if (dist < bestDist) {
      bestDist = dist;
      best = swatch;
    }
  }
  return best;
}

const TEXTURED_MATERIAL_IDS = new Set<AppearanceMaterialId>([
  '3d-printed',
  'pla-silk',
  'wood',
  'concrete',
  'fabric',
  'rubber',
  'metal-brushed',
]);

export function materialHasTexture(material: AppearanceMaterialId): boolean {
  return TEXTURED_MATERIAL_IDS.has(material);
}

export function resolveAppearanceProps(spec: AppearanceSpec): {
  color: string;
  material: AppearanceMaterialId;
  roughness: number;
  metalness: number;
  opacity: number;
  bumpScale: number;
  textureScale: number;
} {
  const preset = MATERIAL_PRESET_BY_ID[spec.material] ?? MATERIAL_PRESET_BY_ID['paint-satin'];
  return {
    color: normalizeHex(spec.color || preset.defaultColor),
    material: preset.id,
    roughness: spec.roughness !== undefined ? Math.max(0.02, Math.min(1, spec.roughness)) : preset.roughness,
    metalness: spec.metalness !== undefined ? Math.max(0, Math.min(1, spec.metalness)) : preset.metalness,
    opacity: spec.opacity !== undefined ? Math.max(0.1, Math.min(1, spec.opacity)) : preset.opacity,
    bumpScale: preset.bumpScale ?? 0,
    textureScale:
      spec.textureScale !== undefined && Number.isFinite(spec.textureScale)
        ? Math.max(0.25, Math.min(4, spec.textureScale))
        : 1,
  };
}

export function loadSavedColors(): string[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(SAVED_COLORS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map(normalizeHex)
      .slice(0, 32);
  } catch {
    return [];
  }
}

export function saveSavedColors(colors: string[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SAVED_COLORS_KEY, JSON.stringify(colors.slice(0, 32)));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}
