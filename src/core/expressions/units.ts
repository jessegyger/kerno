/**
 * GCAD Units & Dimensional Analysis
 * Internal base units: Length in mm, Angle in rad.
 */
import { UnitLength, UnitAngle } from '../document/types';

export interface Dimension {
  length: number; // exponent for length (e.g. 1 = length, 2 = area, 3 = volume)
  angle: number;  // exponent for angle
}

export const DIM_SCALAR: Dimension = { length: 0, angle: 0 };
export const DIM_LENGTH: Dimension = { length: 1, angle: 0 };
export const DIM_ANGLE: Dimension = { length: 0, angle: 1 };
export const DIM_AREA: Dimension = { length: 2, angle: 0 };
export const DIM_VOLUME: Dimension = { length: 3, angle: 0 };

export interface Quantity {
  value: number; // in base units (mm, rad)
  dim: Dimension;
}

export const LENGTH_CONVERSIONS: Record<string, number> = {
  mm: 1.0,
  um: 0.001,
  µm: 0.001,
  cm: 10.0,
  m: 1000.0,
  in: 25.4,
  '"': 25.4,
  ft: 304.8,
  "'": 304.8,
  yd: 914.4,
  mil: 0.0254,
  thou: 0.0254,
};

export const ANGLE_CONVERSIONS: Record<string, number> = {
  rad: 1.0,
  deg: Math.PI / 180.0,
  '°': Math.PI / 180.0,
  turn: 2.0 * Math.PI,
  grad: Math.PI / 200.0,
};

export function parseUnit(unitStr: string): { factor: number; dim: Dimension } | null {
  const u = unitStr.trim().toLowerCase();
  if (LENGTH_CONVERSIONS[u] !== undefined) {
    return { factor: LENGTH_CONVERSIONS[u], dim: DIM_LENGTH };
  }
  if (ANGLE_CONVERSIONS[u] !== undefined) {
    return { factor: ANGLE_CONVERSIONS[u], dim: DIM_ANGLE };
  }
  if (u === 'mm2' || u === 'mm^2') return { factor: 1.0, dim: DIM_AREA };
  if (u === 'mm3' || u === 'mm^3') return { factor: 1.0, dim: DIM_VOLUME };
  return null;
}

export function sameDimension(a: Dimension, b: Dimension): boolean {
  return a.length === b.length && a.angle === b.angle;
}

export type DisplayLengthUnit = 'mm' | 'cm' | 'in';

let activeLengthUnit: DisplayLengthUnit = 'mm';

export function getActiveLengthUnit(): DisplayLengthUnit {
  return activeLengthUnit;
}

export function setActiveLengthUnit(unit: DisplayLengthUnit): void {
  activeLengthUnit = unit === 'cm' || unit === 'in' ? unit : 'mm';
}

export function lengthUnitFactor(unit: DisplayLengthUnit = activeLengthUnit): number {
  return LENGTH_CONVERSIONS[unit] ?? 1.0;
}

export function mmToDisplayUnit(mm: number, unit: DisplayLengthUnit = activeLengthUnit): number {
  return mm / lengthUnitFactor(unit);
}

export function displayUnitToMm(val: number, unit: DisplayLengthUnit = activeLengthUnit): number {
  return val * lengthUnitFactor(unit);
}

export function defaultPrecisionForUnit(unit: DisplayLengthUnit = activeLengthUnit): number {
  if (unit === 'in') return 4;
  if (unit === 'cm') return 3;
  return 2;
}

export function formatLengthNumber(
  mm: number,
  unit: DisplayLengthUnit = activeLengthUnit,
  precision?: number,
): string {
  const converted = mmToDisplayUnit(mm, unit);
  const prec = precision ?? defaultPrecisionForUnit(unit);
  const rounded = Number(converted.toFixed(prec));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * Formats a millimeter distance for live drag/HUD text inputs in the active display unit.
 * Preserves 4-decimal mm precision in `mm` mode and 3-decimal precision in `cm` / `in` modes.
 */
export function formatUserLength(mm: number, unit: DisplayLengthUnit = activeLengthUnit): string {
  if (!Number.isFinite(mm)) return '0';
  const converted = mmToDisplayUnit(mm, unit);
  const scale = unit === 'mm' ? 1e4 : 1e3;
  const rounded = Math.round(converted * scale) / scale;
  if (!Number.isFinite(rounded)) return '0';
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export function formatLength(
  mm: number,
  unit: DisplayLengthUnit = activeLengthUnit,
  precision?: number,
): string {
  return `${formatLengthNumber(mm, unit, precision)} ${unit}`;
}

export function formatAreaValue(
  mm2: number,
  unit: DisplayLengthUnit = activeLengthUnit,
  precision = 2,
): string {
  const f = lengthUnitFactor(unit);
  const converted = mm2 / (f * f);
  const prec = unit === 'in' ? Math.max(precision, 3) : precision;
  const rounded = Number(converted.toFixed(prec));
  return `${Object.is(rounded, -0) ? '0' : rounded} ${unit}²`;
}

export function formatVolumeValue(
  mm3: number,
  unit: DisplayLengthUnit = activeLengthUnit,
  precision = 2,
): string {
  const f = lengthUnitFactor(unit);
  const converted = mm3 / (f * f * f);
  const prec = unit === 'in' ? Math.max(precision, 3) : precision;
  const rounded = Number(converted.toFixed(prec));
  return `${Object.is(rounded, -0) ? '0' : rounded} ${unit}³`;
}

export function formatQuantity(
  val: number,
  dim: Dimension,
  prefLength: UnitLength = activeLengthUnit,
  prefAngle: UnitAngle = 'deg',
  precision = 3
): string {
  if (sameDimension(dim, DIM_LENGTH)) {
    const factor = LENGTH_CONVERSIONS[prefLength] || 1;
    const converted = val / factor;
    return `${Number(converted.toFixed(precision))} ${prefLength}`;
  }
  if (sameDimension(dim, DIM_ANGLE)) {
    const factor = ANGLE_CONVERSIONS[prefAngle] || 1;
    const converted = val / factor;
    return `${Number(converted.toFixed(precision))} ${prefAngle}`;
  }
  return Number(val.toFixed(precision)).toString();
}
