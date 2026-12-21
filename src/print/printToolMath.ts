/**
 * Pure 3D-printing tool helpers shared by Extrude/Push-Pull, Measure, Shell,
 * Combine, Hole, and Thread.
 */
import type { DocumentModel } from '../core/document/types';
import {
  bodyPrintUpAxis,
  effectiveLayerHeightMm,
  effectiveLineWidthMm,
  getDefaultDocumentPrintProfile,
  resolveBodyPrintProfile,
  type DocumentPrintProfile,
} from './printProfiles';

export type Vec3 = readonly [number, number, number];

/** Cosine threshold (~16°) for treating a vector as aligned with the body's Print Up axis. */
export const PRINT_UP_ALIGN_DOT = 0.96;

/** Returns true when `dir` is parallel (same or opposite) to `upAxis`. */
export function isAlignedWithPrintUp(dir: Vec3, upAxis: Vec3): boolean {
  const dLen = Math.hypot(dir[0], dir[1], dir[2]);
  const uLen = Math.hypot(upAxis[0], upAxis[1], upAxis[2]);
  if (dLen < 1e-6 || uLen < 1e-6) return false;
  const dot = Math.abs(
    (dir[0] * upAxis[0] + dir[1] * upAxis[1] + dir[2] * upAxis[2]) / (dLen * uLen),
  );
  return dot >= PRINT_UP_ALIGN_DOT;
}

/** Resolve the print profile and print-up axis for a body (or document default when no bodyId). */
export function resolveToolPrintContext(
  doc: Pick<DocumentModel, 'printProfiles' | 'bodies'>,
  bodyId?: string | null,
): {
  profile: DocumentPrintProfile;
  layerHeightMm: number;
  lineWidthMm: number;
  upAxis: [number, number, number];
} | null {
  const resolved = bodyId
    ? resolveBodyPrintProfile(doc, bodyId)
    : (() => {
        const def = getDefaultDocumentPrintProfile(doc);
        return def ? { profile: def, inherited: true } : null;
      })();
  if (!resolved) return null;
  const layerHeightMm = effectiveLayerHeightMm(resolved.profile);
  const lineWidthMm = effectiveLineWidthMm(resolved.profile);
  const upAxis = bodyId ? bodyPrintUpAxis(doc.bodies[bodyId]) : ([0, 0, 1] as [number, number, number]);
  return {
    profile: resolved.profile,
    layerHeightMm,
    lineWidthMm,
    upAxis,
  };
}

/** Format a layer or wall count cleanly (`50` when within 0.005 of an integer, else up to 2 decimals). */
export function formatCountRatio(count: number): string {
  if (!Number.isFinite(count)) return '0';
  const roundedInt = Math.round(count);
  if (Math.abs(count - roundedInt) < 0.005) {
    return String(roundedInt === 0 ? 0 : roundedInt);
  }
  return String(Number(count.toFixed(2)));
}

/** Snap a millimeter distance to the nearest whole multiple of `layerHeightMm`. */
export function snapMmToLayerHeight(mm: number, layerHeightMm: number): number {
  if (!Number.isFinite(mm) || !Number.isFinite(layerHeightMm) || layerHeightMm <= 0) return mm;
  const layers = Math.round(mm / layerHeightMm);
  return Number((layers * layerHeightMm).toFixed(4));
}

/** Convert a layer count to millimeters. */
export function layersToMm(layers: number, layerHeightMm: number): number {
  if (!Number.isFinite(layers) || !Number.isFinite(layerHeightMm) || layerHeightMm <= 0) return 0;
  return Number((layers * layerHeightMm).toFixed(4));
}

/** Convert a wall/perimeter count to millimeters using the printer's extrusion line width. */
export function wallsToMm(walls: number, lineWidthMm: number): number {
  if (!Number.isFinite(walls) || !Number.isFinite(lineWidthMm) || lineWidthMm <= 0) return 0;
  return Number((walls * lineWidthMm).toFixed(4));
}

/** Classify a measured gap (in mm) between two bodies using a filament's clearance specs. */
export function classifyFdmFit(
  gapMm: number,
  profile: DocumentPrintProfile,
): string | null {
  if (!Number.isFinite(gapMm) || gapMm < 0) return null;
  const snug = Math.max(0.05, profile.material.clearanceSnugMm || 0.15);
  const std = Math.max(snug + 0.05, profile.material.clearanceStandardMm || 0.25);
  const loose = Math.max(std + 0.05, profile.material.clearanceLooseMm || 0.4);
  if (gapMm > loose * 1.75) return null;
  if (gapMm < 0.02) return 'Flush (0 gap)';
  if (gapMm < snug * 0.8) return 'Press / Interference';
  if (gapMm <= (snug + std) / 2) return 'Snug fit';
  if (gapMm <= (std + loose) / 2) return 'Standard clearance';
  if (gapMm <= loose * 1.25) return 'Loose fit';
  return 'Very loose';
}
