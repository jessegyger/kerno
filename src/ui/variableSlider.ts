/**
 * Adaptive numeric parsing, auto-scaling step sizes, and self-recentering slider ranges
 * for plain numeric variable expressions (e.g. `10 mm`, `0.1`, `45 deg`, `6`).
 */
import type { UnitKind } from '../core/document/types';

export interface SimpleNumericExpr {
  value: number;
  /** Exact trailing unit suffix including any leading space (e.g. `" mm"`, `" deg"`, `""`). */
  unitSuffix: string;
}

export interface SliderRange {
  min: number;
  max: number;
  step: number;
}

const SIMPLE_NUM_RE = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))(\s*[a-zA-Z"'°%]*)\s*$/;

/**
 * Parses an expression that is a single plain number with an optional unit suffix.
 * Returns `null` for formulas (e.g. `width * 2`, `10 + 5`) and boolean variables.
 */
export function parseSimpleNumericExpr(expr: string, unitKind: UnitKind): SimpleNumericExpr | null {
  if (unitKind === 'boolean') return null;
  const match = SIMPLE_NUM_RE.exec(expr);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  return { value, unitSuffix: match[2] ?? '' };
}

/** Formats a stepped or slid number back into a clean expression string, preserving its unit suffix. */
export function formatNumericExpr(value: number, unitSuffix: string): string {
  const clean = Object.is(value, -0) || Math.abs(value) < 1e-12 ? 0 : Number(value.toPrecision(10));
  return `${clean}${unitSuffix}`;
}

/**
 * Magnitude-based auto-scaling step for the up/down arrows:
 * - `count`: always `1`
 * - `0 < |v| < 1`: `10^floor(log10(|v|))` (e.g. `0.1 -> 0.1`, `0.05 -> 0.01`)
 * - `1 <= |v| < 100`: `1` (e.g. `1 -> 2`, `10 -> 11`, `50 -> 51`)
 * - `|v| >= 100`: `10^(floor(log10(|v|)) - 1)` (e.g. `100 -> 10`, `1000 -> 100`)
 * - `v === 0`: falls back to `lastNonZeroStep` if provided, else `0.1` for scalar or `1` otherwise.
 */
export function autoScaleStep(value: number, unitKind: UnitKind, lastNonZeroStep?: number): number {
  if (unitKind === 'count') return 1;
  if (value === 0) {
    if (lastNonZeroStep && Number.isFinite(lastNonZeroStep) && lastNonZeroStep > 0) {
      return lastNonZeroStep;
    }
    return unitKind === 'scalar' ? 0.1 : 1;
  }
  const abs = Math.abs(value);
  const exp = Math.floor(Math.log10(abs));
  if (abs < 1) return Number(Math.pow(10, exp).toPrecision(6));
  if (abs < 100) return 1;
  return Number(Math.pow(10, exp - 1).toPrecision(6));
}

function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0.1;
  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const norm = raw / base;
  const nice = norm <= 1.5 ? 1 : norm <= 3.5 ? 2 : norm <= 7.5 ? 5 : 10;
  return Number((nice * base).toPrecision(6));
}

/**
 * Computes an adaptive slider range centered on `value` so the thumb sits in the middle
 * when opened or after releasing a drag.
 */
export function computeSliderRange(value: number, unitKind: UnitKind): SliderRange {
  if (unitKind === 'count') {
    const span = Math.max(5, Math.ceil(Math.abs(value)));
    const min = value >= 0 ? Math.max(0, Math.round(value - span)) : Math.round(value - span);
    const max = Math.round(value + span);
    return { min, max: Math.max(min + 1, max), step: 1 };
  }

  if (value === 0) {
    if (unitKind === 'angle') return { min: -90, max: 90, step: 1 };
    if (unitKind === 'scalar') return { min: -1, max: 1, step: 0.02 };
    return { min: -10, max: 10, step: 0.2 };
  }

  const min = value > 0 ? 0 : value * 2;
  const max = value > 0 ? value * 2 : 0;
  const step = niceStep((max - min) / 50);
  return {
    min: Number(min.toPrecision(10)),
    max: Number(max.toPrecision(10)),
    step,
  };
}
