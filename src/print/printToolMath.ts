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

export interface BedFitCheck {
  fits: boolean;
  printerName: string;
  spanX: number;
  spanY: number;
  spanZ: number;
  matchedBedX: number;
  matchedBedY: number;
  bedZ: number;
  overflowX: number;
  overflowY: number;
  overflowZ: number;
  /** Maximum uniform scale multiplier <= 1 that fits all 3 axes inside the bed. */
  maxUniformScale: number;
  /** Compact human-readable overflow label, e.g. "Z 280 / 256 mm". */
  detail: string;
}

/** Build an orthonormal (u, v, up) print-bed frame from a body's normalized Print Up axis. */
export function printBedFrame(upAxis: Vec3): {
  u: [number, number, number];
  v: [number, number, number];
  up: [number, number, number];
} {
  const uLen = Math.hypot(upAxis[0], upAxis[1], upAxis[2]) || 1;
  const up: [number, number, number] = [upAxis[0] / uLen, upAxis[1] / uLen, upAxis[2] / uLen];
  if (Math.abs(up[2]) > 0.999) {
    return { u: [1, 0, 0], v: [0, 1, 0], up };
  }
  const ref: Vec3 = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  // u = normalize(ref - (ref·up)*up)
  const d = ref[0] * up[0] + ref[1] * up[1] + ref[2] * up[2];
  const rx = ref[0] - d * up[0];
  const ry = ref[1] - d * up[1];
  const rz = ref[2] - d * up[2];
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const u: [number, number, number] = [rx / rLen, ry / rLen, rz / rLen];
  const v: [number, number, number] = [
    up[1] * u[2] - up[2] * u[1],
    up[2] * u[0] - up[0] * u[2],
    up[0] * u[1] - up[1] * u[0],
  ];
  return { u, v, up };
}

/** Compute oriented (u, v, up) bounding spans of a tessellated solid in millimeters. */
export function orientedSolidSpans(
  faces: readonly { positions: Float32Array }[],
  upAxis: Vec3,
): {
  spanX: number;
  spanY: number;
  spanZ: number;
  u: [number, number, number];
  v: [number, number, number];
  up: [number, number, number];
} | null {
  const frame = printBedFrame(upAxis);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let hasPts = false;
  for (const face of faces) {
    const pos = face.positions;
    for (let i = 0; i + 2 < pos.length; i += 3) {
      const px = pos[i]!;
      const py = pos[i + 1]!;
      const pz = pos[i + 2]!;
      const pu = px * frame.u[0] + py * frame.u[1] + pz * frame.u[2];
      const pv = px * frame.v[0] + py * frame.v[1] + pz * frame.v[2];
      const pw = px * frame.up[0] + py * frame.up[1] + pz * frame.up[2];
      if (pu < minU) minU = pu;
      if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv;
      if (pv > maxV) maxV = pv;
      if (pw < minZ) minZ = pw;
      if (pw > maxZ) maxZ = pw;
      hasPts = true;
    }
  }
  if (!hasPts) return null;
  return {
    spanX: Math.max(0, maxU - minU),
    spanY: Math.max(0, maxV - minV),
    spanZ: Math.max(0, maxZ - minZ),
    ...frame,
  };
}

/** Check whether oriented dimensions (spanX, spanY, spanZ) fit inside a printer's build volume (allowing 90° XY rotation). */
export function checkBedFit(
  spanX: number,
  spanY: number,
  spanZ: number,
  profile: DocumentPrintProfile,
): BedFitCheck {
  const bedX = Math.max(1, profile.printer.bedX);
  const bedY = Math.max(1, profile.printer.bedY);
  const bedZ = Math.max(1, profile.printer.bedZ);
  const eps = 0.05;

  // Test both 0° (X->bedX, Y->bedY) and 90° rotated (X->bedY, Y->bedX) on the build plate.
  const ovA = Math.max(0, spanX - bedX) + Math.max(0, spanY - bedY);
  const ovB = Math.max(0, spanX - bedY) + Math.max(0, spanY - bedX);
  const matchedBedX = ovB < ovA - 1e-4 ? bedY : bedX;
  const matchedBedY = ovB < ovA - 1e-4 ? bedX : bedY;

  const overflowX = Math.max(0, spanX - matchedBedX);
  const overflowY = Math.max(0, spanY - matchedBedY);
  const overflowZ = Math.max(0, spanZ - bedZ);
  const fits = overflowX <= eps && overflowY <= eps && overflowZ <= eps;

  const scaleA = Math.min(
    spanX > 1e-6 ? bedX / spanX : 1,
    spanY > 1e-6 ? bedY / spanY : 1,
    spanZ > 1e-6 ? bedZ / spanZ : 1,
  );
  const scaleB = Math.min(
    spanX > 1e-6 ? bedY / spanX : 1,
    spanY > 1e-6 ? bedX / spanY : 1,
    spanZ > 1e-6 ? bedZ / spanZ : 1,
  );
  const maxUniformScale = Math.min(1, Math.max(scaleA, scaleB));

  const parts: string[] = [];
  if (overflowX > eps) parts.push(`X ${Math.round(spanX)}/${matchedBedX}`);
  if (overflowY > eps) parts.push(`Y ${Math.round(spanY)}/${matchedBedY}`);
  if (overflowZ > eps) parts.push(`Z ${Math.round(spanZ)}/${bedZ}`);
  const detail = parts.length > 0 ? `${parts.join(' · ')} mm` : 'Fits bed';

  return {
    fits,
    printerName: profile.printer.name,
    spanX,
    spanY,
    spanZ,
    matchedBedX,
    matchedBedY,
    bedZ,
    overflowX,
    overflowY,
    overflowZ,
    maxUniformScale,
    detail,
  };
}

/** Check a tessellated solid against its assigned printer's build volume along `upAxis`. */
export function checkSolidBedFit(
  solid: { faces: readonly { positions: Float32Array }[] } | null | undefined,
  profile: DocumentPrintProfile,
  upAxis: Vec3,
): (BedFitCheck & { u: [number, number, number]; v: [number, number, number]; up: [number, number, number] }) | null {
  if (!solid || solid.faces.length === 0) return null;
  const spans = orientedSolidSpans(solid.faces, upAxis);
  if (!spans) return null;
  return {
    ...checkBedFit(spans.spanX, spans.spanY, spans.spanZ, profile),
    u: spans.u,
    v: spans.v,
    up: spans.up,
  };
}

/**
 * Live bed-fit check for an in-progress Sketch Extrude or Face Extrude / Push-Pull
 * even before a kernel B-Rep preview (`previewSolids`) is built.
 */
export function checkLiveExtrudeBedFit(params: {
  profile: DocumentPrintProfile;
  upAxis: Vec3;
  baseSolid?: { faces: readonly { positions: Float32Array }[] } | null;
  operation: 'new' | 'join' | 'cut';
  span: 'one' | 'symmetric' | 'two';
  distance1Mm: number;
  distance2Mm?: number;
  /** World-space 3D points of selected sketch loop(s) + sketch normal, when extruding a sketch. */
  sketchPoints?: readonly Vec3[];
  /** Extrude or face-pull unit normal direction in world space. */
  normal: Vec3;
}): (BedFitCheck & { u: [number, number, number]; v: [number, number, number]; up: [number, number, number] }) | null {
  const { profile, upAxis, baseSolid, operation, span, distance1Mm, distance2Mm = 0, sketchPoints, normal } = params;
  const frame = printBedFrame(upAxis);
  const nLen = Math.hypot(normal[0], normal[1], normal[2]);
  if (nLen < 1e-6) return null;
  const nx = normal[0] / nLen;
  const ny = normal[1] / nLen;
  const nz = normal[2] / nLen;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minW = Infinity;
  let maxW = -Infinity;
  let hasPts = false;

  const includePt = (px: number, py: number, pz: number) => {
    const pu = px * frame.u[0] + py * frame.u[1] + pz * frame.u[2];
    const pv = px * frame.v[0] + py * frame.v[1] + pz * frame.v[2];
    const pw = px * frame.up[0] + py * frame.up[1] + pz * frame.up[2];
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
    if (pw < minW) minW = pw;
    if (pw > maxW) maxW = pw;
    hasPts = true;
  };

  const includeSolid = (solid: { faces: readonly { positions: Float32Array }[] } | null | undefined) => {
    if (!solid) return;
    for (const f of solid.faces) {
      const pos = f.positions;
      for (let i = 0; i + 2 < pos.length; i += 3) {
        includePt(pos[i]!, pos[i + 1]!, pos[i + 2]!);
      }
    }
  };

  const offsets: number[] =
    span === 'symmetric'
      ? [-distance1Mm, distance1Mm]
      : span === 'two'
        ? [-distance2Mm, distance1Mm]
        : [0, distance1Mm];

  if (sketchPoints && sketchPoints.length > 0) {
    if (operation === 'cut') {
      includeSolid(baseSolid);
    } else {
      if (operation === 'join') includeSolid(baseSolid);
      for (const p of sketchPoints) {
        for (const off of offsets) {
          includePt(p[0] + nx * off, p[1] + ny * off, p[2] + nz * off);
        }
      }
    }
  } else if (baseSolid && baseSolid.faces.length > 0) {
    includeSolid(baseSolid);
    if (operation !== 'cut' && hasPts) {
      // Expand existing solid bounds along any axis pushed outward by the face extrude / pull.
      const du = nx * frame.u[0] + ny * frame.u[1] + nz * frame.u[2];
      const dv = nx * frame.v[0] + ny * frame.v[1] + nz * frame.v[2];
      const dw = nx * frame.up[0] + ny * frame.up[1] + nz * frame.up[2];
      const expand = (dist: number) => {
        if (!(dist > 0)) return;
        const eu = du * dist;
        const ev = dv * dist;
        const ew = dw * dist;
        if (eu > 0) maxU += eu;
        else minU += eu;
        if (ev > 0) maxV += ev;
        else minV += ev;
        if (ew > 0) maxW += ew;
        else minW += ew;
      };
      if (span === 'symmetric') {
        expand(Math.abs(distance1Mm));
      } else if (span === 'two') {
        expand(distance1Mm);
        expand(distance2Mm);
      } else {
        expand(distance1Mm);
      }
    }
  }

  if (!hasPts) return null;
  return {
    ...checkBedFit(Math.max(0, maxU - minU), Math.max(0, maxV - minV), Math.max(0, maxW - minW), profile),
    u: frame.u,
    v: frame.v,
    up: frame.up,
  };
}

