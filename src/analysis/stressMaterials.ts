import type { AppearanceMaterialId } from '../core/document/types';

export type StressMaterialId =
  | 'pla'
  | 'petg'
  | 'abs'
  | 'nylon'
  | 'tpu95a'
  | 'resin'
  | 'aluminum'
  | 'steel';

export interface StressMaterialSpec {
  id: StressMaterialId;
  label: string;
  shortLabel: string;
  /** In-plane Young's modulus along print layers (MPa). */
  eXYMpa: number;
  /** Out-of-plane Young's modulus across print layers (MPa). */
  eZMpa: number;
  /** Poisson's ratio. */
  nu: number;
  /** Yield / tensile strength along print layers (MPa). */
  yieldXYMpa: number;
  /** Interlaminar tensile adhesion strength across Z layers (MPa). */
  yieldZMpa: number;
  /** Typical usable elastic/snap strain along XY layers. */
  maxStrainXY: number;
  /** Typical usable strain across Z layers before delamination. */
  maxStrainZ: number;
  /** True for anisotropic layered 3D-printed polymers. */
  is3dPrinted: boolean;
  /** Short practical engineering description. */
  summary: string;
}

export const STRESS_MATERIALS: StressMaterialSpec[] = [
  {
    id: 'pla',
    label: 'PLA (3D Print)',
    shortLabel: 'PLA',
    eXYMpa: 3200,
    eZMpa: 2400,
    nu: 0.35,
    yieldXYMpa: 48,
    yieldZMpa: 22,
    maxStrainXY: 0.022,
    maxStrainZ: 0.011,
    is3dPrinted: true,
    summary: 'Stiff & crisp, but brittle on tight snap-fits and weak across Z layers',
  },
  {
    id: 'petg',
    label: 'PETG (3D Print)',
    shortLabel: 'PETG',
    eXYMpa: 2100,
    eZMpa: 1700,
    nu: 0.37,
    yieldXYMpa: 42,
    yieldZMpa: 26,
    maxStrainXY: 0.045,
    maxStrainZ: 0.024,
    is3dPrinted: true,
    summary: 'Good flex & strong layer adhesion — go-to filament for snap-fits',
  },
  {
    id: 'abs',
    label: 'ABS / ASA (3D Print)',
    shortLabel: 'ABS/ASA',
    eXYMpa: 2100,
    eZMpa: 1650,
    nu: 0.36,
    yieldXYMpa: 38,
    yieldZMpa: 20,
    maxStrainXY: 0.038,
    maxStrainZ: 0.018,
    is3dPrinted: true,
    summary: 'Tough & heat-resistant; orient clips flat so stress runs along layers',
  },
  {
    id: 'nylon',
    label: 'Nylon PA12 (3D Print)',
    shortLabel: 'Nylon',
    eXYMpa: 1650,
    eZMpa: 1350,
    nu: 0.39,
    yieldXYMpa: 45,
    yieldZMpa: 28,
    maxStrainXY: 0.08,
    maxStrainZ: 0.04,
    is3dPrinted: true,
    summary: 'High toughness & fatigue life for repeated snap-fit clips',
  },
  {
    id: 'tpu95a',
    label: 'TPU 95A (Flexible)',
    shortLabel: 'TPU 95A',
    eXYMpa: 45,
    eZMpa: 38,
    nu: 0.44,
    yieldXYMpa: 14,
    yieldZMpa: 11,
    maxStrainXY: 0.45,
    maxStrainZ: 0.3,
    is3dPrinted: true,
    summary: 'Flexible rubber-like elastomer — bends cleanly without snapping',
  },
  {
    id: 'resin',
    label: 'Tough Resin (SLA)',
    shortLabel: 'SLA Resin',
    eXYMpa: 2200,
    eZMpa: 2100,
    nu: 0.36,
    yieldXYMpa: 50,
    yieldZMpa: 45,
    maxStrainXY: 0.05,
    maxStrainZ: 0.045,
    is3dPrinted: true,
    summary: 'Nearly isotropic photopolymer with minimal Z-layer weakness',
  },
  {
    id: 'aluminum',
    label: 'Aluminum 6061',
    shortLabel: 'Aluminum',
    eXYMpa: 68900,
    eZMpa: 68900,
    nu: 0.33,
    yieldXYMpa: 276,
    yieldZMpa: 276,
    maxStrainXY: 0.12,
    maxStrainZ: 0.12,
    is3dPrinted: false,
    summary: 'Isotropic CNC aluminum — high stiffness & strength',
  },
  {
    id: 'steel',
    label: 'Mild Steel',
    shortLabel: 'Steel',
    eXYMpa: 200000,
    eZMpa: 200000,
    nu: 0.3,
    yieldXYMpa: 250,
    yieldZMpa: 250,
    maxStrainXY: 0.15,
    maxStrainZ: 0.15,
    is3dPrinted: false,
    summary: 'Isotropic structural steel — extreme stiffness',
  },
];

export const STRESS_MATERIAL_BY_ID: Record<StressMaterialId, StressMaterialSpec> = Object.fromEntries(
  STRESS_MATERIALS.map((m) => [m.id, m]),
) as Record<StressMaterialId, StressMaterialSpec>;

export function defaultStressMaterialForAppearance(mat?: AppearanceMaterialId): StressMaterialId {
  switch (mat) {
    case 'rubber':
      return 'tpu95a';
    case 'metal-brushed':
    case 'metal-chrome':
      return 'aluminum';
    case '3d-printed':
    case 'pla-silk':
    default:
      return 'pla';
  }
}
