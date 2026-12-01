/**
 * Sketch text -> closed UV contours via opentype.js (extrudable profiles).
 */
import { parse as parseFont, type Font, type Path } from 'opentype.js';
import { fontById, fontFileUrl, type FontDef } from './fonts';
import type { Uv } from './snaps';
import { simplifyTextContours } from './textSimplify';

export interface SketchTextStyle {
  content: string;
  fontId: string;
  fontFamily: string;
  fontUrl: string;
  sizeMm: number;
  bold: boolean;
  italic: boolean;
  /** Extra gap between glyphs (mm). */
  tracking: number;
  /** Baseline-to-baseline as a multiple of sizeMm (multi-line). */
  lineHeight: number;
  /** Vertical glyph stretch. */
  scaleY: number;
}

export interface SketchText {
  id: string;
  origin: Uv;
  content: string;
  fontId: string;
  fontFamily: string;
  fontUrl: string;
  sizeMm: number;
  bold: boolean;
  italic: boolean;
  tracking: number;
  lineHeight: number;
  scaleY: number;
  /** Rotation around bbox center in sketch UV (radians). */
  angle: number;
  /** Open-ring UV loops (outers + holes) ready for profiles and rendering. */
  contours: Uv[][];
  /** Axis-aligned bbox in UV (for handles). */
  bbox: { min: Uv; max: Uv };
  construction?: boolean;
}

const fontCache = new Map<string, Promise<Font>>();
const loadedFontCache = new Map<string, Font>();

export function getCachedFont(url: string): Font | null {
  return loadedFontCache.get(url) ?? null;
}

export function loadFontFromUrl(url: string): Promise<Font> {
  const hit = fontCache.get(url);
  if (hit) return hit;
  const job = (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Font download failed (${res.status})`);
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 100) throw new Error('Font file was empty');
    const parsed = parseFont(buf);
    loadedFontCache.set(url, parsed);
    return parsed;
  })().catch((err) => {
    fontCache.delete(url);
    throw err instanceof Error ? err : new Error(String(err));
  });
  fontCache.set(url, job);
  return job;
}

function sampleQuadratic(p0: Uv, p1: Uv, p2: Uv, steps: number): Uv[] {
  const out: Uv[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    out.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

function sampleCubic(p0: Uv, p1: Uv, p2: Uv, p3: Uv, steps: number): Uv[] {
  const out: Uv[] = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const u = 1 - t;
    out.push([
      u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
      u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    ]);
  }
  return out;
}

/** Deduplicate consecutive points and drop closing duplicate so rings are clean open loops for SMLib. */
function cleanOpenRing(pts: Uv[], minStep = 1e-3): Uv[] {
  const out: Uv[] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > minStep) {
      out.push(p);
    }
  }
  while (
    out.length >= 2 &&
    Math.hypot(out[0]![0] - out[out.length - 1]![0], out[0]![1] - out[out.length - 1]![1]) <= minStep
  ) {
    out.pop();
  }
  return out;
}

/** Convert an opentype Path to clean open-ring polylines in font units (y up). */
export function pathToContours(path: Path, flatness = 6): Uv[][] {
  const contours: Uv[][] = [];
  let cur: Uv[] = [];
  let cx = 0;
  let cy = 0;
  for (const cmd of path.commands) {
    if (cmd.type === 'M') {
      const cleaned = cleanOpenRing(cur, 1e-2);
      if (cleaned.length >= 3) contours.push(cleaned);
      cur = [[cmd.x, cmd.y]];
      cx = cmd.x;
      cy = cmd.y;
    } else if (cmd.type === 'L') {
      cur.push([cmd.x, cmd.y]);
      cx = cmd.x;
      cy = cmd.y;
    } else if (cmd.type === 'Q') {
      cur.push(...sampleQuadratic([cx, cy], [cmd.x1, cmd.y1], [cmd.x, cmd.y], flatness));
      cx = cmd.x;
      cy = cmd.y;
    } else if (cmd.type === 'C') {
      cur.push(...sampleCubic([cx, cy], [cmd.x1, cmd.y1], [cmd.x2, cmd.y2], [cmd.x, cmd.y], flatness));
      cx = cmd.x;
      cy = cmd.y;
    } else if (cmd.type === 'Z') {
      const cleaned = cleanOpenRing(cur, 1e-2);
      if (cleaned.length >= 3) contours.push(cleaned);
      cur = [];
    }
  }
  const tail = cleanOpenRing(cur, 1e-2);
  if (tail.length >= 3) contours.push(tail);
  return contours;
}

export function tessellateTextSync(
  style: SketchTextStyle,
  origin: Uv,
  loaded: Font,
): { contours: Uv[][]; bbox: { min: Uv; max: Uv } } {
  const size = Math.max(style.sizeMm, 0.5);
  const scale = size / loaded.unitsPerEm;
  const scaleY = Math.max(style.scaleY || 1, 0.05);
  const tracking = style.tracking || 0;
  const lineHeightPx = size * Math.max(style.lineHeight || 1.2, 0.5);
  const lines = (style.content || 'Text').split('\n');

  const all: Uv[][] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  let baseline = 0;
  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li]!;
    let penX = 0;
    for (let ci = 0; ci < line.length; ci += 1) {
      const ch = line[ci]!;
      const glyph = loaded.charToGlyph(ch);
      const advance = (glyph.advanceWidth ?? loaded.unitsPerEm * 0.5) * scale;
      const path = glyph.getPath(0, 0, loaded.unitsPerEm);
      const raw = pathToContours(path, 6);
      for (const contour of raw) {
        const mapped = cleanOpenRing(
          contour.map(([x, y]) => {
            const u = origin[0] + penX + x * scale;
            const v = origin[1] + baseline - y * scale * scaleY;
            if (u < minX) minX = u;
            if (v < minY) minY = v;
            if (u > maxX) maxX = u;
            if (v > maxY) maxY = v;
            return [u, v] as Uv;
          }),
          0.015,
        );
        if (mapped.length >= 3) all.push(mapped);
      }
      penX += advance + tracking;
    }
    baseline -= lineHeightPx;
  }

  if (!Number.isFinite(minX)) {
    minX = origin[0];
    minY = origin[1];
    maxX = origin[0] + size;
    maxY = origin[1] + size;
  }
  return {
    contours: simplifyTextContours(all),
    bbox: { min: [minX, minY], max: [maxX, maxY] },
  };
}

export async function tessellateText(
  style: SketchTextStyle,
  origin: Uv,
  font?: Font,
): Promise<{ contours: Uv[][]; bbox: { min: Uv; max: Uv } }> {
  const loaded = font ?? (await loadFontFromUrl(style.fontUrl));
  return tessellateTextSync(style, origin, loaded);
}

export function textBboxCenter(bbox: { min: Uv; max: Uv }): Uv {
  return [(bbox.min[0] + bbox.max[0]) * 0.5, (bbox.min[1] + bbox.max[1]) * 0.5];
}

export function rotateVec2Around(p: Uv, center: Uv, angleRad: number): Uv {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const dx = p[0] - center[0];
  const dy = p[1] - center[1];
  return [center[0] + dx * c - dy * s, center[1] + dx * s + dy * c];
}

export function rotateLoopsAround(loops: Uv[][], center: Uv, angleRad: number): Uv[][] {
  if (Math.abs(angleRad) < 1e-12) return loops.map((loop) => loop.map((p) => [p[0], p[1]] as Uv));
  return loops.map((loop) => loop.map((p) => rotateVec2Around(p, center, angleRad)));
}

export function bboxOfLoops(loops: Uv[][]): { min: Uv; max: Uv } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const loop of loops) {
    for (const p of loop) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  if (!Number.isFinite(minX)) return { min: [0, 0], max: [0, 0] };
  return { min: [minX, minY], max: [maxX, maxY] };
}

export function recomputeTextSync(
  style: SketchTextStyle & { angle?: number },
  origin: Uv,
  loaded: Font,
): { contours: Uv[][]; bbox: { min: Uv; max: Uv } } {
  const { contours: raw, bbox: rawBbox } = tessellateTextSync(style, origin, loaded);
  const angle = style.angle ?? 0;
  if (Math.abs(angle) < 1e-12) return { contours: raw, bbox: rawBbox };
  const center = textBboxCenter(rawBbox);
  const contours = rotateLoopsAround(raw, center, angle);
  return { contours, bbox: bboxOfLoops(contours) };
}

/**
 * Re-tessellate an existing text at its origin, then rotate around its bbox center
 * by `angle` (radians). Used for live edits, font switches, and handle drags.
 */
export async function recomputeText(
  style: SketchTextStyle & { angle?: number },
  origin: Uv,
  font?: Font,
): Promise<{ contours: Uv[][]; bbox: { min: Uv; max: Uv } }> {
  const loaded = font ?? (await loadFontFromUrl(style.fontUrl));
  return recomputeTextSync(style, origin, loaded);
}

/** Scale size around bbox center; returns new origin + sizeMm. */
export function scaleTextAroundCenter(
  text: SketchText,
  factor: number,
): { origin: Uv; sizeMm: number } {
  const f = Math.max(0.05, factor);
  const c = textBboxCenter(text.bbox);
  const ox = c[0] + (text.origin[0] - c[0]) * f;
  const oy = c[1] + (text.origin[1] - c[1]) * f;
  return { origin: [ox, oy], sizeMm: Math.max(0.5, text.sizeMm * f) };
}

/** Rotate text contours around bbox center; updates angle + AABB. */
export function rotateTextAroundCenter<
  T extends {
    origin: Uv;
    contours: Uv[][];
    bbox: { min: Uv; max: Uv };
    angle?: number;
  },
>(text: T, deltaRad: number): T {
  if (Math.abs(deltaRad) < 1e-12) return text;
  const center = textBboxCenter(text.bbox);
  const contours = rotateLoopsAround(text.contours, center, deltaRad);
  const origin = rotateVec2Around(text.origin, center, deltaRad);
  return {
    ...text,
    origin,
    contours,
    bbox: bboxOfLoops(contours),
    angle: (text.angle ?? 0) + deltaRad,
  };
}

/**
 * Place text fitted inside the axis-aligned box from corner `a` to `b`.
 */
export async function buildTextInBox(
  id: string,
  a: Uv,
  b: Uv,
  style: SketchTextStyle,
  fontDef?: FontDef,
): Promise<SketchText> {
  const resolvedFont = fontDef ?? fontById(style.fontId);
  const url = style.fontUrl || fontFileUrl(resolvedFont, style.bold, style.italic);
  const nextStyle = { ...style, fontUrl: url, scaleY: Math.max(style.scaleY || 1, 0.05) };

  const minX = Math.min(a[0], b[0]);
  const maxX = Math.max(a[0], b[0]);
  const minY = Math.min(a[1], b[1]);
  const maxY = Math.max(a[1], b[1]);
  const boxW = Math.max(maxX - minX, 1e-3);
  const boxH = Math.max(maxY - minY, 1e-3);

  const probeSize = 100;
  const probe = await tessellateText({ ...nextStyle, sizeMm: probeSize }, [0, 0]);
  if (probe.contours.length === 0) {
    throw new Error('Font produced no outlines — try another font');
  }
  const natW = Math.max(probe.bbox.max[0] - probe.bbox.min[0], 1e-6);
  const natH = Math.max(probe.bbox.max[1] - probe.bbox.min[1], 1e-6);
  const sizeMm = Math.max(0.5, probeSize * Math.min(boxW / natW, boxH / natH));

  const { contours: raw, bbox: rawBbox } = await tessellateText({ ...nextStyle, sizeMm }, [0, 0]);
  const tw = rawBbox.max[0] - rawBbox.min[0];
  const th = rawBbox.max[1] - rawBbox.min[1];
  const ox = minX + (boxW - tw) * 0.5 - rawBbox.min[0];
  const oy = minY + (boxH - th) * 0.5 - rawBbox.min[1];
  const shift = (p: Uv): Uv => [p[0] + ox, p[1] + oy];
  return {
    id,
    origin: [ox, oy],
    content: nextStyle.content,
    fontId: nextStyle.fontId,
    fontFamily: nextStyle.fontFamily,
    fontUrl: nextStyle.fontUrl,
    sizeMm,
    bold: nextStyle.bold,
    italic: nextStyle.italic,
    tracking: nextStyle.tracking,
    lineHeight: nextStyle.lineHeight,
    scaleY: nextStyle.scaleY,
    angle: 0,
    contours: raw.map((loop) => loop.map(shift)),
    bbox: { min: shift(rawBbox.min), max: shift(rawBbox.max) },
  };
}

function signedArea(poly: Uv[]): number {
  let area = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    area += poly[j]![0] * poly[i]![1] - poly[i]![0] * poly[j]![1];
  }
  return area * 0.5;
}

function pointInRing(p: Uv, poly: Uv[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]![0];
    const yi = poly[i]![1];
    const xj = poly[j]![0];
    const yj = poly[j]![1];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Group raw glyph contours into outer loops + nested holes using containment depth.
 * Works regardless of font winding (TrueType vs CFF/OpenType).
 */
export function classifyTextContours(contours: Uv[][]): { uv: Uv[]; holes: Uv[][] }[] {
  const valid = contours
    .map((ring) => ({ ring, absArea: Math.abs(signedArea(ring)) }))
    .filter((item) => item.ring.length >= 3 && item.absArea > 1e-6);

  const depth = new Array<number>(valid.length).fill(0);
  const immediateParent = new Array<number>(valid.length).fill(-1);

  for (let i = 0; i < valid.length; i += 1) {
    const sample = valid[i]!.ring[0]!;
    let bestParent = -1;
    let bestArea = Infinity;
    let count = 0;
    for (let j = 0; j < valid.length; j += 1) {
      if (i === j || valid[j]!.absArea <= valid[i]!.absArea) continue;
      if (pointInRing(sample, valid[j]!.ring)) {
        count += 1;
        if (valid[j]!.absArea < bestArea) {
          bestArea = valid[j]!.absArea;
          bestParent = j;
        }
      }
    }
    depth[i] = count;
    immediateParent[i] = bestParent;
  }

  const outers = new Map<number, { uv: Uv[]; holes: Uv[][] }>();
  for (let i = 0; i < valid.length; i += 1) {
    if (depth[i]! % 2 === 0) {
      outers.set(i, { uv: valid[i]!.ring, holes: [] });
    }
  }
  for (let i = 0; i < valid.length; i += 1) {
    if (depth[i]! % 2 === 1) {
      const parent = immediateParent[i]!;
      const group = outers.get(parent);
      if (group) group.holes.push(valid[i]!.ring);
    }
  }
  return [...outers.values()];
}
