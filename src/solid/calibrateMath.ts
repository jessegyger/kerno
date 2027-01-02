import type { SketchImageCanvas, SketchSvgGroup } from '../sketch/model';
import { localToUv } from '../sketch/assetPlaceGesture';

export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

export interface CalibrationFactorResult {
  measuredMm: number;
  targetMm: number;
  factor: number;
}

/**
 * Compute uniform calibration scale factor from two 3D points and a target physical length (mm).
 * Returns null if the two points coincide or targetMm is non-positive / non-finite.
 */
export function computeCalibrationFactor(
  p1: Vec3,
  p2: Vec3,
  targetMm: number,
): CalibrationFactorResult | null {
  if (!Number.isFinite(targetMm) || targetMm <= 1e-6) return null;
  const measuredMm = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]);
  if (!Number.isFinite(measuredMm) || measuredMm <= 1e-6) return null;
  const factor = targetMm / measuredMm;
  if (!Number.isFinite(factor) || factor <= 1e-6 || factor > 1e6) return null;
  return { measuredMm, targetMm, factor };
}

/**
 * Scale a SketchImageCanvas uniformly by `factor` while keeping `anchorUv` fixed on the sketch plane.
 */
export function scaleCanvasAroundPoint(
  canvas: Pick<SketchImageCanvas, 'center' | 'widthMm' | 'heightMm'>,
  anchorUv: Vec2,
  factor: number,
): { center: Vec2; widthMm: number; heightMm: number } {
  const newCenter: Vec2 = [
    anchorUv[0] + (canvas.center[0] - anchorUv[0]) * factor,
    anchorUv[1] + (canvas.center[1] - anchorUv[1]) * factor,
  ];
  return {
    center: newCenter,
    widthMm: Math.max(0.05, canvas.widthMm * factor),
    heightMm: Math.max(0.05, canvas.heightMm * factor),
  };
}

/**
 * Scale a SketchSvgGroup uniformly by `factor` while keeping `anchorUv` fixed on the sketch plane.
 */
export function scaleSvgGroupAroundPoint(
  group: Pick<SketchSvgGroup, 'center' | 'widthMm' | 'heightMm' | 'angleDeg'>,
  anchorUv: Vec2,
  factor: number,
): { center: Vec2; widthMm: number; heightMm: number; angleDeg: number } {
  const newCenter: Vec2 = [
    anchorUv[0] + (group.center[0] - anchorUv[0]) * factor,
    anchorUv[1] + (group.center[1] - anchorUv[1]) * factor,
  ];
  return {
    center: newCenter,
    widthMm: Math.max(0.05, group.widthMm * factor),
    heightMm: Math.max(0.05, group.heightMm * factor),
    angleDeg: group.angleDeg,
  };
}

/**
 * Test if a 2D plane point `uv` falls inside a rotated rectangular canvas (with optional padding).
 */
export function pointInCanvasUv(
  uv: Vec2,
  canvas: Pick<SketchImageCanvas, 'center' | 'widthMm' | 'heightMm' | 'angleDeg'>,
  padMm = 0,
): boolean {
  const dx = uv[0] - canvas.center[0];
  const dy = uv[1] - canvas.center[1];
  const rad = (-canvas.angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const lx = dx * c - dy * s;
  const ly = dx * s + dy * c;
  return (
    Math.abs(lx) <= canvas.widthMm * 0.5 + padMm &&
    Math.abs(ly) <= canvas.heightMm * 0.5 + padMm
  );
}

/**
 * Return the 4 world-plane UV corners of a canvas [BL, BR, TR, TL].
 */
export function canvasCornersUv(
  canvas: Pick<SketchImageCanvas, 'center' | 'widthMm' | 'heightMm' | 'angleDeg'>,
): [Vec2, Vec2, Vec2, Vec2] {
  const hw = canvas.widthMm * 0.5;
  const hh = canvas.heightMm * 0.5;
  return [
    localToUv(canvas.center, canvas.angleDeg, -hw, -hh),
    localToUv(canvas.center, canvas.angleDeg, hw, -hh),
    localToUv(canvas.center, canvas.angleDeg, hw, hh),
    localToUv(canvas.center, canvas.angleDeg, -hw, hh),
  ];
}

export function formatCalibrateMm(valueMm: number): string {
  if (!Number.isFinite(valueMm)) return '0';
  const rounded = Math.round(valueMm * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}
