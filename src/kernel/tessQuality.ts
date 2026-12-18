/**
 * Viewport & live-drag tessellation quality presets ("Smart Tessellation").
 *
 * Shaded faces interpolate smooth vertex normals across triangles, so slightly
 * looser face tolerances still render silky smooth while cutting triangle counts
 * 3-5x. Edge curves stay crisp (`crispDragEdges`) so silhouettes never look jagged.
 */

export type OverallResolutionPreset =
  | 'potato'
  | 'retro'
  | 'performance'
  | 'balanced'
  | 'standard'
  | 'high'
  | 'ultra'
  | 'insane';
export type DragResolutionPreset = 'smart-fast' | 'smart-balanced' | 'smart-smooth' | 'match';

export interface GraphicsQualitySettings {
  overallPreset: OverallResolutionPreset;
  dragPreset: DragResolutionPreset;
  /** Keep silhouette & crease edge curves crisply sampled even at lower face resolution. */
  crispDragEdges: boolean;
  /** Enable manual override sliders for fine-tuning chordal tolerance & facet angle. */
  customEnabled: boolean;
  /** Custom overall chordal tolerance in mm (null = auto). */
  customOverallTolMm: number | null;
  /** Custom overall facet angle in degrees (2..30). */
  customOverallAngleDeg: number;
  /** Custom live-drag chordal tolerance in mm (0.02..1.0). */
  customDragTolMm: number;
  /** Custom live-drag facet angle in degrees (4..35). */
  customDragAngleDeg: number;
}

export interface ResolvedTessQuality {
  overallTol: number | null;
  overallAngle: number;
  dragTol: number | null;
  dragAngle: number;
  crispDragEdges: boolean;
}

export interface OverallPresetSpec {
  id: OverallResolutionPreset;
  label: string;
  tag: string;
  description: string;
  tolerance: number | null;
  angle: number;
}

export interface DragPresetSpec {
  id: DragResolutionPreset;
  label: string;
  description: string;
  tolerance: number | null;
  angle: number;
}

export const OVERALL_RESOLUTION_PRESETS: readonly OverallPresetSpec[] = [
  {
    id: 'potato',
    label: 'Potato Mode',
    tag: '45° · 1.2 mm',
    description: 'For 2012 laptops & microwaves — chunky triangles, absolute max speed.',
    tolerance: 1.2,
    angle: 45,
  },
  {
    id: 'retro',
    label: 'Low-Poly 64',
    tag: '28° · 0.55 mm',
    description: 'PS1-era curves with smooth shading — super light on older GPUs.',
    tolerance: 0.55,
    angle: 28,
  },
  {
    id: 'performance',
    label: 'Performance',
    tag: '18° · 0.25 mm',
    description: 'Fastest everyday rebuilds & light GPU load; smooth shaded faces with crisp edges.',
    tolerance: 0.25,
    angle: 18,
  },
  {
    id: 'balanced',
    label: 'Balanced',
    tag: '12° · 0.12 mm',
    description: 'Smart daily driver — ~3× fewer triangles with clean Phong-shaded curves.',
    tolerance: 0.12,
    angle: 12,
  },
  {
    id: 'standard',
    label: 'Standard',
    tag: '9° · 0.06 mm',
    description: 'Smooth fillets and cylinders with fast multi-body tessellation.',
    tolerance: 0.06,
    angle: 9,
  },
  {
    id: 'high',
    label: 'High',
    tag: '6° · Auto (Default)',
    description: 'Kerno’s classic high-detail display setting — crisp silhouettes everywhere.',
    tolerance: null,
    angle: 6,
  },
  {
    id: 'ultra',
    label: 'Ultra',
    tag: '3.5° · 0.015 mm',
    description: 'Maximum curved-surface density for close-up visual inspection.',
    tolerance: 0.015,
    angle: 3.5,
  },
  {
    id: 'insane',
    label: 'Insane',
    tag: '1.5° · 0.005 mm',
    description: 'Museum-grade overkill — absurd triangle density, melt your GPU.',
    tolerance: 0.005,
    angle: 1.5,
  },
];

export const DRAG_RESOLUTION_PRESETS: readonly DragPresetSpec[] = [
  {
    id: 'smart-fast',
    label: 'Smart Fast',
    description: '20° auto-scaled faces, crisp edges — fastest live drag FPS.',
    tolerance: null,
    angle: 20,
  },
  {
    id: 'smart-balanced',
    label: 'Smart Balanced',
    description: '15° auto-scaled faces, crisp edges — smooth look, fast drag (default).',
    tolerance: null,
    angle: 15,
  },
  {
    id: 'smart-smooth',
    label: 'Smart Smooth',
    description: '12° auto-scaled faces, crisp edges — extra-smooth live fillets.',
    tolerance: null,
    angle: 12,
  },
  {
    id: 'match',
    label: 'Match Overall',
    description: 'Use the exact same face resolution during drag as when idle.',
    tolerance: null,
    angle: 6,
  },
];

export const DEFAULT_GRAPHICS_QUALITY: GraphicsQualitySettings = {
  overallPreset: 'high',
  dragPreset: 'smart-balanced',
  crispDragEdges: true,
  customEnabled: false,
  customOverallTolMm: null,
  customOverallAngleDeg: 6,
  customDragTolMm: 0.14,
  customDragAngleDeg: 15,
};

function clamp(val: number, lo: number, hi: number): number {
  if (!Number.isFinite(val)) return lo;
  return Math.max(lo, Math.min(hi, val));
}

export function resolveTessQuality(settings: GraphicsQualitySettings): ResolvedTessQuality {
  const overallPreset =
    OVERALL_RESOLUTION_PRESETS.find((p) => p.id === settings.overallPreset) ??
    OVERALL_RESOLUTION_PRESETS[3]!;
  const overallTol = settings.customEnabled
    ? settings.customOverallTolMm !== null
      ? clamp(settings.customOverallTolMm, 0.005, 2.5)
      : null
    : overallPreset.tolerance;
  const overallAngle = settings.customEnabled
    ? clamp(settings.customOverallAngleDeg, 1.5, 60)
    : overallPreset.angle;

  let dragTol: number | null;
  let dragAngle: number;
  if (settings.customEnabled) {
    dragTol = clamp(settings.customDragTolMm, 0.01, 2.5);
    dragAngle = clamp(settings.customDragAngleDeg, 3, 60);
  } else if (settings.dragPreset === 'match') {
    dragTol = overallTol;
    dragAngle = overallAngle;
  } else {
    const dragPreset =
      DRAG_RESOLUTION_PRESETS.find((p) => p.id === settings.dragPreset) ??
      DRAG_RESOLUTION_PRESETS[1]!;
    dragTol = dragPreset.tolerance;
    dragAngle = dragPreset.angle;
  }

  return {
    overallTol,
    overallAngle,
    dragTol,
    dragAngle,
    crispDragEdges: settings.crispDragEdges,
  };
}

export const DEFAULT_RESOLVED_TESS_QUALITY: ResolvedTessQuality = resolveTessQuality(DEFAULT_GRAPHICS_QUALITY);
