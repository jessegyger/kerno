import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { formatLength, formatLengthNumber } from '../core/expressions/units';
import { useDisplayLengthUnit } from '../ui/UnitLabel';
import { tTool, useT } from '../i18n';
import {
  constraintsOf,
  sameConstraint,
  useSelectionStore,
} from '../session/selection';
import {
  AXIS_U_ID,
  AXIS_V_ID,
  CONSTRAINT_LABELS,
  DIMENSION_LABELS,
  ORIGIN_POINT_ID,
  type ConstraintKind,
  type DimensionKind,
  type SketchConstraint,
  type SketchEntity,
} from '../sketch/constraints';
import { ConstraintIcon } from '../sketch/constraintIcons';
import { useTextSession } from '../sketch/textSession';
import { parseSketchLength, previewActiveCornerTool } from '../sketch/cornerToolShared';
import { VariableOfferInput } from '../ui/VariableOfferInput';
import { documentLoops, pointInPolygon } from '../sketch/loops';
import { offsetConstraintMarks, sketchForOffsetEdit } from '../sketch/offsetRelation';
import { seatOffsetPair, setOffsetConstraintPairs, type OffsetScreenPair } from './offsetConstraintPick';
import { sketchIsFullyConstrained } from '../sketch/dragLock';
import { angleRadians, isParametricExpr, readSketch, sketchById, type SketchRecord } from '../sketch/model';
import { sketchShownAtPlayhead } from '../sketch/visibility';
import {
  measureDimensionDefaultExpr,
  useSketchStore,
  wouldDimensionOverconstrain,
} from '../sketch/store';
import { cssVar, type ThemeTokenId } from '../ui/theme';
import { fromPlaneUv, rayPointOnPlane, setRaycasterFromCamera, toPlaneUv } from './planes';
import { toScreen } from './sketchSnapOverlay';
import { subscribeCameraFrame } from './camera';

/**
 * Hover and selection for every constraint glyph.
 * The constraint palette stays clear of the blue sketch curve and of the sketch selection.
 */
const CONSTRAINT_HIGHLIGHT: ThemeTokenId = 'palette-constraints';

/** Floating sketch readout: theme-colored text or glyph only. No box, fill, border, or halo. */
function floatingReadout(token: ThemeTokenId): React.CSSProperties {
  return {
    appearance: 'none',
    background: 'transparent',
    border: 'none',
    borderRadius: 0,
    boxShadow: 'none',
    outline: 'none',
    color: cssVar(token),
  };
}

interface ConstraintGlyphsProps {
  camera: THREE.Camera | null;
  containerRef: React.RefObject<HTMLDivElement | null>;
  shownSketches: Set<string>;
  hidden?: boolean;
}

interface ScreenVec {
  x: number;
  y: number;
}

interface GlyphPlacement {
  key: string;
  sketchId: string;
  constraintId: string;
  kind: ConstraintKind;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  refs: string[];
  inferred?: boolean;
  warning?: boolean;
  isDragPreview?: boolean;
}

interface Seg2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Half-size of a dimension label, in screen pixels. Long names need more room than a short number. */
export function labelClearance(label: string): { halfW: number; halfH: number } {
  return { halfW: Math.max(16, label.length * 3.6 + 6), halfH: 10 };
}

/** Drop the part of a segment that runs through the label, so the line stops at the text. */
export function segmentOutsideLabel(
  seg: Seg2D,
  textX: number,
  textY: number,
  halfW: number,
  halfH: number,
): Seg2D[] {
  const left = textX - halfW;
  const right = textX + halfW;
  const top = textY - halfH;
  const bottom = textY + halfH;
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  const hits =
    clip(-dx, seg.x1 - left) &&
    clip(dx, right - seg.x1) &&
    clip(-dy, seg.y1 - top) &&
    clip(dy, bottom - seg.y1) &&
    t0 <= t1;
  if (!hits) return [seg];
  const at = (t: number) => ({ x: seg.x1 + dx * t, y: seg.y1 + dy * t });
  const parts: Seg2D[] = [];
  if (t0 > 0.02) {
    const end = at(t0);
    parts.push({ x1: seg.x1, y1: seg.y1, x2: end.x, y2: end.y });
  }
  if (t1 < 0.98) {
    const start = at(t1);
    parts.push({ x1: start.x, y1: start.y, x2: seg.x2, y2: seg.y2 });
  }
  return parts;
}

/** Screen radius of a sketch point. The viewport starts a drag inside this radius. */
const SKETCH_POINT_HIT_PX = 12;
/** Width of the transparent stroke that receives dimension clicks. */
const DIM_HIT_STROKE_PX = 12;
/**
 * Hole around a circle center. The hit stroke is wider than the drawn line, so the
 * hole has to clear both the point and half of that stroke. Otherwise the diameter
 * line takes the click and the center node never starts a drag.
 */
export const CENTER_NODE_CLEAR_PX = SKETCH_POINT_HIT_PX + DIM_HIT_STROKE_PX / 2;

/** Parts of a segment outside a disc. The disc is the center node the line must not cover. */
export function segmentsOutsideDisc(
  seg: Seg2D,
  cx: number,
  cy: number,
  radius: number,
): Seg2D[] {
  const dx = seg.x2 - seg.x1;
  const dy = seg.y2 - seg.y1;
  const a = dx * dx + dy * dy;
  if (a < 1e-8) return [];
  const fx = seg.x1 - cx;
  const fy = seg.y1 - cy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return c <= 0 ? [] : [seg];
  const root = Math.sqrt(disc);
  const tA = (-b - root) / (2 * a);
  const tB = (-b + root) / (2 * a);
  const enter = Math.max(0, Math.min(tA, tB));
  const exit = Math.min(1, Math.max(tA, tB));
  if (enter >= exit) return c <= 0 ? [] : [seg];
  const at = (t: number) => ({ x: seg.x1 + dx * t, y: seg.y1 + dy * t });
  const parts: Seg2D[] = [];
  if (enter > 0.001) {
    const end = at(enter);
    parts.push({ x1: seg.x1, y1: seg.y1, x2: end.x, y2: end.y });
  }
  if (exit < 0.999) {
    const start = at(exit);
    parts.push({ x1: start.x, y1: start.y, x2: seg.x2, y2: seg.y2 });
  }
  return parts;
}

function eventOnCenterNode(
  e: { clientX: number; clientY: number },
  center: { x: number; y: number } | undefined,
  container: HTMLElement | null,
): boolean {
  if (!center || !container) return false;
  const rect = container.getBoundingClientRect();
  return Math.hypot(e.clientX - rect.left - center.x, e.clientY - rect.top - center.y) <= SKETCH_POINT_HIT_PX;
}

interface Arrow2D {
  tipX: number;
  tipY: number;
  /** Unit vector pointing into the arrowhead (away from tip). */
  backX: number;
  backY: number;
}

interface DimensionPlacement {
  key: string;
  sketchId: string;
  dimensionId: string;
  kind: DimensionKind;
  x: number;
  y: number;
  extLines: Seg2D[];
  extArcPolyline?: ScreenVec[];
  centerDot?: ScreenVec;
  dimLines: Seg2D[];
  arcPolyline?: ScreenVec[];
  arrows: Arrow2D[];
  label: string;
  rawExpr: string;
  refs: string[];
  driving?: boolean;
  isVariable?: boolean;
  warning?: boolean;
  isPreview?: boolean;
  /** Screen position of a circle center. The hit stroke leaves a hole here so the node can be dragged. */
  centerHit?: { x: number; y: number };
}

function getPointUv(
  pointId: string,
  entities: Record<string, SketchEntity>,
  solved: Record<string, number[]>,
): [number, number] | null {
  if (pointId === ORIGIN_POINT_ID) return [0, 0];
  const ent = entities[pointId];
  if (ent?.kind === 'line') return null;
  if (ent?.kind === 'circle' || ent?.kind === 'arc') {
    return getPointUv(ent.center, entities, solved);
  }
  const s = solved[pointId];
  if (s && s.length >= 2) return [s[0], s[1]];
  if (ent?.kind === 'point') return [ent.x, ent.y];
  return null;
}

function getLineEndpointsUv(
  lineId: string,
  entities: Record<string, SketchEntity>,
  solved: Record<string, number[]>,
): { a: [number, number]; b: [number, number] } | null {
  if (lineId === AXIS_U_ID) return { a: [-50, 0], b: [50, 0] };
  if (lineId === AXIS_V_ID) return { a: [0, -50], b: [0, 50] };
  const ent = entities[lineId];
  if (ent?.kind !== 'line') return null;
  const a = getPointUv(ent.p1, entities, solved);
  const b = getPointUv(ent.p2, entities, solved);
  if (!a || !b) return null;
  return { a, b };
}

function getCurveMidUv(
  curveId: string,
  entities: Record<string, SketchEntity>,
  solved: Record<string, number[]>,
  t = 0.5,
): { uv: [number, number]; tangentUv: [number, number] } | null {
  const ent = entities[curveId];
  if (!ent) return null;
  if (ent.kind === 'line') {
    const ends = getLineEndpointsUv(curveId, entities, solved);
    if (!ends) return null;
    const dx = ends.b[0] - ends.a[0];
    const dy = ends.b[1] - ends.a[1];
    const len = Math.hypot(dx, dy) || 1;
    return {
      uv: [ends.a[0] + dx * t, ends.a[1] + dy * t],
      tangentUv: [dx / len, dy / len],
    };
  }
  if (ent.kind === 'circle') {
    const c = getPointUv(ent.center, entities, solved);
    if (!c) return null;
    const r = solved[curveId]?.[2] ?? ent.radius;
    const angle = Math.PI * 0.25;
    return {
      uv: [c[0] + Math.cos(angle) * r, c[1] + Math.sin(angle) * r],
      tangentUv: [-Math.sin(angle), Math.cos(angle)],
    };
  }
  if (ent.kind === 'arc') {
    const c = getPointUv(ent.center, entities, solved);
    const a = getPointUv(ent.p1, entities, solved);
    const b = getPointUv(ent.p2, entities, solved);
    if (!c || !a || !b) return null;
    const r = solved[curveId]?.[2] ?? ent.radius;
    let a1 = solved[curveId]?.[3] ?? Math.atan2(a[1] - c[1], a[0] - c[0]);
    let a2 = solved[curveId]?.[4] ?? Math.atan2(b[1] - c[1], b[0] - c[0]);
    while (a2 < a1) a2 += Math.PI * 2;
    const midAngle = a1 + (a2 - a1) * t;
    return {
      uv: [c[0] + Math.cos(midAngle) * r, c[1] + Math.sin(midAngle) * r],
      tangentUv: [-Math.sin(midAngle), Math.cos(midAngle)],
    };
  }
  return null;
}

/**
 * Collect outgoing screen-space unit vectors for all curves meeting at or passing through `uv`.
 */
function outgoingScreenRaysAtUv(
  uv: [number, number],
  sketch: SketchRecord,
  projectUv: (pt: [number, number]) => { x: number; y: number; behind: boolean },
): ScreenVec[] {
  const originScreen = projectUv(uv);
  const rays: ScreenVec[] = [];
  const tol = 0.25;

  const addRayToward = (targetUv: [number, number]) => {
    const targetScreen = projectUv(targetUv);
    const dx = targetScreen.x - originScreen.x;
    const dy = targetScreen.y - originScreen.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-3) {
      rays.push({ x: dx / len, y: dy / len });
    }
  };

  for (const ent of Object.values(sketch.entities)) {
    if (ent.kind === 'line') {
      const ends = getLineEndpointsUv(ent.id, sketch.entities, sketch.solved);
      if (!ends) continue;
      const dA = Math.hypot(ends.a[0] - uv[0], ends.a[1] - uv[1]);
      const dB = Math.hypot(ends.b[0] - uv[0], ends.b[1] - uv[1]);
      if (dA <= tol) {
        addRayToward(ends.b);
      } else if (dB <= tol) {
        addRayToward(ends.a);
      } else {
        // Check if uv lies in the interior of the segment (e.g. midpoint or pointOnCurve)
        const abx = ends.b[0] - ends.a[0];
        const aby = ends.b[1] - ends.a[1];
        const len2 = abx * abx + aby * aby;
        if (len2 > 1e-6) {
          const t = ((uv[0] - ends.a[0]) * abx + (uv[1] - ends.a[1]) * aby) / len2;
          if (t > 0.02 && t < 0.98) {
            const px = ends.a[0] + abx * t;
            const py = ends.a[1] + aby * t;
            if (Math.hypot(px - uv[0], py - uv[1]) <= tol) {
              addRayToward(ends.a);
              addRayToward(ends.b);
            }
          }
        }
      }
    } else if (ent.kind === 'arc') {
      const a = getPointUv(ent.p1, sketch.entities, sketch.solved);
      const b = getPointUv(ent.p2, sketch.entities, sketch.solved);
      const c = getPointUv(ent.center, sketch.entities, sketch.solved);
      if (!a || !b || !c) continue;
      if (Math.hypot(a[0] - uv[0], a[1] - uv[1]) <= tol) {
        const tx = -(a[1] - c[1]);
        const ty = a[0] - c[0];
        addRayToward([a[0] + tx, a[1] + ty]);
      } else if (Math.hypot(b[0] - uv[0], b[1] - uv[1]) <= tol) {
        const tx = b[1] - c[1];
        const ty = -(b[0] - c[0]);
        addRayToward([b[0] + tx, b[1] + ty]);
      }
    }
  }
  return rays;
}

/**
 * Pick a screen-space unit direction at a joint that stays well clear of all outgoing curve rays.
 * Prefers the open angular sector closest to screen upper-right (+x, -y).
 */
function pickJointOffsetDirection(rays: ScreenVec[], slotIndex: number): { dir: ScreenVec; dist: number } {
  // Default upper-right in screen space (+x, -y)
  const wantX = Math.SQRT1_2;
  const wantY = -Math.SQRT1_2;

  if (rays.length === 0) {
    const baseAngle = -Math.PI / 4 + slotIndex * 0.55;
    return {
      dir: { x: Math.cos(baseAngle), y: Math.sin(baseAngle) },
      dist: 20,
    };
  }

  if (rays.length === 1) {
    // Place perpendicular/opposite to the single outgoing ray, preferring upper-right
    const r = rays[0];
    const candidates: ScreenVec[] = [
      { x: -r.y, y: r.x },
      { x: r.y, y: -r.x },
      { x: -r.x, y: -r.y },
    ];
    candidates.sort((a, b) => b.x * wantX + b.y * wantY - (a.x * wantX + a.y * wantY));
    const chosen = candidates[slotIndex % candidates.length];
    const tier = Math.floor(slotIndex / candidates.length);
    return {
      dir: chosen,
      dist: 20 + tier * 22,
    };
  }

  // Sort ray angles in [-PI, PI)
  const angles = rays.map((r) => Math.atan2(r.y, r.x)).sort((a, b) => a - b);
  // Deduplicate nearly identical angles
  const uniqueAngles: number[] = [];
  for (const a of angles) {
    if (uniqueAngles.length === 0 || Math.abs(a - uniqueAngles[uniqueAngles.length - 1]) > 0.12) {
      uniqueAngles.push(a);
    }
  }
  if (uniqueAngles.length > 1 && Math.PI * 2 - (uniqueAngles[uniqueAngles.length - 1] - uniqueAngles[0]) <= 0.12) {
    uniqueAngles.pop();
  }

  // Compute open sectors between consecutive rays
  const sectors: Array<{ midAngle: number; span: number; score: number }> = [];
  for (let i = 0; i < uniqueAngles.length; i++) {
    const a1 = uniqueAngles[i];
    const a2 = i + 1 < uniqueAngles.length ? uniqueAngles[i + 1] : uniqueAngles[0] + Math.PI * 2;
    const span = a2 - a1;
    if (span < 0.45) continue; // Too narrow to fit an icon without touching lines
    const midAngle = a1 + span * 0.5;
    const dx = Math.cos(midAngle);
    const dy = Math.sin(midAngle);
    const upRightBias = dx * wantX + dy * wantY;
    // Prefer wide open sectors and upper-right orientation
    const score = Math.min(span, Math.PI * 1.2) + upRightBias * 0.45;
    sectors.push({ midAngle, span, score });
  }

  sectors.sort((a, b) => b.score - a.score);
  if (sectors.length === 0) {
    return { dir: { x: wantX, y: wantY }, dist: 22 + slotIndex * 22 };
  }

  const best = sectors[slotIndex % sectors.length];
  const tier = Math.floor(slotIndex / sectors.length);
  return {
    dir: { x: Math.cos(best.midAngle), y: Math.sin(best.midAngle) },
    dist: 22 + tier * 22,
  };
}

/**
 * Build a screen-space extension/guide line from `anchor` to `dimPt` with a 6px gap
 * at the geometry anchor and a 6px overshoot past the dimension line.
 */
function makeExtensionLine(anchor: ScreenVec, dimPt: ScreenVec): Seg2D | null {
  const dx = dimPt.x - anchor.x;
  const dy = dimPt.y - anchor.y;
  const len = Math.hypot(dx, dy);
  if (len < 2) return null;
  const ux = dx / len;
  const uy = dy / len;
  const gap = Math.min(6, len * 0.35);
  const overshoot = 6;
  return {
    x1: anchor.x + ux * gap,
    y1: anchor.y + uy * gap,
    x2: dimPt.x + ux * overshoot,
    y2: dimPt.y + uy * overshoot,
  };
}

/**
 * Build Fusion 360-style linear dimension lines with arrowheads, text gap when inside,
 * outside inward-pointing arrowheads when narrow, and continuous leader extension when
 * the label sits past either extension line.
 */
export function buildLinearDimLinesAndArrows(
  p1: ScreenVec,
  p2: ScreenVec,
  textPos: ScreenVec,
  halfW = 20,
  halfH = 10,
): { textX: number; textY: number; dimLines: Seg2D[]; arrows: Arrow2D[] } {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) {
    return { textX: textPos.x, textY: textPos.y, dimLines: [], arrows: [] };
  }
  const ux = dx / len;
  const uy = dy / len;

  // Half-extent of the label rectangle along the dimension line direction (ux, uy).
  const halfSpan = Math.min(
    Math.abs(ux) > 1e-4 ? halfW / Math.abs(ux) : Infinity,
    Math.abs(uy) > 1e-4 ? halfH / Math.abs(uy) : Infinity,
  );
  const labelSpan = halfSpan * 2;
  const arrowLen = 10;
  const t = (textPos.x - p1.x) * ux + (textPos.y - p1.y) * uy;
  const textInsideSpan = t >= 0 && t <= len;
  const narrowForInsideArrows = len < labelSpan + arrowLen * 2 + 6;

  if (narrowForInsideArrows) {
    // Flip arrowheads outside p1 and p2 pointing inward at the extension lines
    const arrows: Arrow2D[] = [
      { tipX: p1.x, tipY: p1.y, backX: -ux, backY: -uy },
      { tipX: p2.x, tipY: p2.y, backX: ux, backY: uy },
    ];
    const tail = 14;
    const dimLines: Seg2D[] = [];

    let outTextX = textPos.x;
    let outTextY = textPos.y;
    const fitsTextBetweenExt = len >= labelSpan + 6;

    if (textInsideSpan) {
      if (fitsTextBetweenExt) {
        // Arrows sit outside; text has room centered inside between p1 and p2
        dimLines.push({ x1: p1.x - ux * tail, y1: p1.y - uy * tail, x2: p1.x, y2: p1.y });
        dimLines.push({ x1: p2.x, y1: p2.y, x2: p2.x + ux * tail, y2: p2.y + uy * tail });
        dimLines.push(
          ...segmentOutsideLabel(
            { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y },
            outTextX,
            outTextY,
            halfW,
            halfH,
          ),
        );
      } else {
        // Gap too narrow even for the label alone: place text cleanly outside past p2 arrow tail
        const perpX = textPos.x - (p1.x + ux * t);
        const perpY = textPos.y - (p1.y + uy * t);
        const outOffset = tail + halfSpan + 6;
        outTextX = p2.x + ux * outOffset + perpX;
        outTextY = p2.y + uy * outOffset + perpY;
        dimLines.push({ x1: p1.x - ux * tail, y1: p1.y - uy * tail, x2: p2.x, y2: p2.y });
        dimLines.push(
          ...segmentOutsideLabel(
            { x1: p2.x, y1: p2.y, x2: outTextX, y2: outTextY },
            outTextX,
            outTextY,
            halfW,
            halfH,
          ),
        );
      }
    } else {
      // Text already dragged/placed outside p1..p2: draw full bridge p1..p2, outside tail on opposite end, leader to text
      dimLines.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
      if (t < 0) {
        dimLines.push({ x1: p2.x, y1: p2.y, x2: p2.x + ux * tail, y2: p2.y + uy * tail });
      } else {
        dimLines.push({ x1: p1.x - ux * tail, y1: p1.y - uy * tail, x2: p1.x, y2: p1.y });
      }
      const projX = p1.x + ux * t;
      const projY = p1.y + uy * t;
      const nearEnd = t < 0 ? p1 : p2;
      dimLines.push(
        ...segmentOutsideLabel(
          { x1: nearEnd.x, y1: nearEnd.y, x2: projX, y2: projY },
          outTextX,
          outTextY,
          halfW,
          halfH,
        ),
      );
      if (Math.hypot(outTextX - projX, outTextY - projY) > 2) {
        dimLines.push(
          ...segmentOutsideLabel(
            { x1: projX, y1: projY, x2: outTextX, y2: outTextY },
            outTextX,
            outTextY,
            halfW,
            halfH,
          ),
        );
      }
    }

    return { textX: outTextX, textY: outTextY, dimLines, arrows };
  }

  // Standard Fusion 360 layout: arrowheads inside p1..p2 pointing outward
  const arrows: Arrow2D[] = [
    { tipX: p1.x, tipY: p1.y, backX: ux, backY: uy },
    { tipX: p2.x, tipY: p2.y, backX: -ux, backY: -uy },
  ];
  const dimLines: Seg2D[] = [];

  if (textInsideSpan) {
    dimLines.push(
      ...segmentOutsideLabel(
        { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y },
        textPos.x,
        textPos.y,
        halfW,
        halfH,
      ),
    );
  } else {
    dimLines.push({ x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
    const projX = p1.x + ux * t;
    const projY = p1.y + uy * t;
    const nearEnd = t < 0 ? p1 : p2;
    dimLines.push(
      ...segmentOutsideLabel(
        { x1: nearEnd.x, y1: nearEnd.y, x2: projX, y2: projY },
        textPos.x,
        textPos.y,
        halfW,
        halfH,
      ),
    );
    if (Math.hypot(textPos.x - projX, textPos.y - projY) > 2) {
      dimLines.push(
        ...segmentOutsideLabel(
          { x1: projX, y1: projY, x2: textPos.x, y2: textPos.y },
          textPos.x,
          textPos.y,
          halfW,
          halfH,
        ),
      );
    }
  }

  return { textX: textPos.x, textY: textPos.y, dimLines, arrows };
}

function countProbesInsideLoops(
  base: [number, number],
  dir: [number, number],
  probes: readonly number[],
  loopsUv: readonly [number, number][][],
): number {
  if (loopsUv.length === 0) return 0;
  let inside = 0;
  for (const dist of probes) {
    const pt: [number, number] = [base[0] + dir[0] * dist, base[1] + dir[1] * dist];
    for (const poly of loopsUv) {
      if (pointInPolygon(pt, poly)) {
        inside += 1;
        break;
      }
    }
  }
  return inside;
}

/** Pick an offset position outside closed loops in the sketch so linear dimensions do not crowd the interior. */
export function chooseOutsideLinearTextPosUv(
  kind: DimensionKind,
  uvA: [number, number],
  uvB: [number, number],
  loopsUv: readonly [number, number][][],
  offsetMm = 10,
): [number, number] {
  const midU = (uvA[0] + uvB[0]) * 0.5;
  const midV = (uvA[1] + uvB[1]) * 0.5;
  const dx = uvB[0] - uvA[0];
  const dy = uvB[1] - uvA[1];
  const len = Math.hypot(dx, dy) || 1;
  const probes = [0.25, 1.5, Math.min(4, offsetMm), offsetMm];

  if (kind === 'horizontalDistance') {
    const minY = Math.min(uvA[1], uvB[1]);
    const maxY = Math.max(uvA[1], uvB[1]);
    const topInside = countProbesInsideLoops([midU, maxY], [0, 1], probes, loopsUv);
    const botInside = countProbesInsideLoops([midU, minY], [0, -1], probes, loopsUv);
    if (botInside < topInside) return [midU, minY - offsetMm];
    if (topInside < botInside) return [midU, maxY + offsetMm];
    return [midU, maxY + offsetMm];
  }
  if (kind === 'verticalDistance') {
    const minX = Math.min(uvA[0], uvB[0]);
    const maxX = Math.max(uvA[0], uvB[0]);
    const rightInside = countProbesInsideLoops([maxX, midV], [1, 0], probes, loopsUv);
    const leftInside = countProbesInsideLoops([minX, midV], [-1, 0], probes, loopsUv);
    if (leftInside < rightInside) return [minX - offsetMm, midV];
    if (rightInside < leftInside) return [maxX + offsetMm, midV];
    return [maxX + offsetMm, midV];
  }

  const n1: [number, number] = [-dy / len, dx / len];
  const n2: [number, number] = [dy / len, -dx / len];
  const in1 = countProbesInsideLoops([midU, midV], n1, probes, loopsUv);
  const in2 = countProbesInsideLoops([midU, midV], n2, probes, loopsUv);
  const chosen = in2 < in1 ? n2 : n1;
  return [midU + chosen[0] * offsetMm, midV + chosen[1] * offsetMm];
}

/** Pick an offset position outside closed loops for a parallel-line dimension when its midpoint falls inside a loop. */
export function chooseOutsideParallelTextPosUv(
  e0: { a: [number, number]; b: [number, number] },
  e1: { a: [number, number]; b: [number, number] },
  loopsUv: readonly [number, number][][],
  offsetMm = 10,
): [number, number] {
  const mid0: [number, number] = [(e0.a[0] + e0.b[0]) * 0.5, (e0.a[1] + e0.b[1]) * 0.5];
  const mid1: [number, number] = [(e1.a[0] + e1.b[0]) * 0.5, (e1.a[1] + e1.b[1]) * 0.5];
  const mid: [number, number] = [(mid0[0] + mid1[0]) * 0.5, (mid0[1] + mid1[1]) * 0.5];
  if (loopsUv.length === 0 || !loopsUv.some((poly) => pointInPolygon(mid, poly))) return mid;

  const dx = e0.b[0] - e0.a[0];
  const dy = e0.b[1] - e0.a[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const projections = [e0.a, e0.b, e1.a, e1.b].map((p) => (p[0] - mid[0]) * ux + (p[1] - mid[1]) * uy);
  const minT = Math.min(...projections);
  const maxT = Math.max(...projections);
  const candPlus: [number, number] = [mid[0] + ux * (maxT + offsetMm), mid[1] + uy * (maxT + offsetMm)];
  const candMinus: [number, number] = [mid[0] + ux * (minT - offsetMm), mid[1] + uy * (minT - offsetMm)];
  const plusInside = loopsUv.some((poly) => pointInPolygon(candPlus, poly));
  const minusInside = loopsUv.some((poly) => pointInPolygon(candMinus, poly));
  if (!plusInside) return candPlus;
  if (!minusInside) return candMinus;
  return candPlus;
}

/**
 * Fusion 360-style radius leader: center dot only (no long stem to center), arrow at rim
 * pointing at the circle/arc, radial leader extending to a flat horizontal underline under the text.
 */
export function buildRadialLeaderLayout(
  sC: ScreenVec,
  sRim: ScreenVec,
  sText: ScreenVec,
  halfW: number,
  halfH: number,
): {
  textX: number;
  textY: number;
  dimLines: Seg2D[];
  arrows: Arrow2D[];
} {
  const dx = sRim.x - sC.x;
  const dy = sRim.y - sC.y;
  const rScreen = Math.hypot(dx, dy) || 1;
  const ux = dx / rScreen;
  const uy = dy / rScreen;

  const dTextRaw = Math.hypot(sText.x - sC.x, sText.y - sC.y);
  const isInside = dTextRaw < rScreen - 8 && rScreen >= halfW * 2 + 24;

  let textX = sText.x;
  let textY = sText.y;

  if (isInside) {
    const yUnder = textY + halfH + 1;
    const leftX = textX - (halfW + 3);
    const rightX = textX + (halfW + 3);
    const distLeft = Math.hypot(leftX - sRim.x, yUnder - sRim.y);
    const distRight = Math.hypot(rightX - sRim.x, yUnder - sRim.y);
    const elbowX = distLeft <= distRight ? leftX : rightX;
    const farX = distLeft <= distRight ? rightX : leftX;
    const lx = elbowX - sRim.x;
    const ly = yUnder - sRim.y;
    const lLen = Math.hypot(lx, ly) || 1;
    const rawSeg: Seg2D = { x1: sRim.x, y1: sRim.y, x2: elbowX, y2: yUnder };
    const clearRadial = segmentOutsideLabel(rawSeg, textX, textY, halfW, halfH);
    const dimLines: Seg2D[] = [...clearRadial, { x1: elbowX, y1: yUnder, x2: farX, y2: yUnder }];
    const arrows: Arrow2D[] = [{ tipX: sRim.x, tipY: sRim.y, backX: lx / lLen, backY: ly / lLen }];
    return { textX, textY, dimLines, arrows };
  }

  const minTextDist = rScreen + halfW + 16;
  if (dTextRaw < minTextDist) {
    const push = minTextDist - dTextRaw;
    textX += ux * push;
    textY += uy * push;
  }

  const sideSign = Math.abs(textX - sC.x) > 1 ? (textX >= sC.x ? 1 : -1) : ux >= 0 ? 1 : -1;
  let yUnder = textY + halfH + 1;
  let elbowX = textX - sideSign * (halfW + 3);
  let farX = textX + sideSign * (halfW + 3);
  const elbowDist = Math.hypot(elbowX - sC.x, yUnder - sC.y);
  if (elbowDist < rScreen + 12) {
    const push = rScreen + 12 - elbowDist;
    textX += ux * push;
    textY += uy * push;
    yUnder = textY + halfH + 1;
    elbowX = textX - sideSign * (halfW + 3);
    farX = textX + sideSign * (halfW + 3);
  }

  const lx = elbowX - sRim.x;
  const ly = yUnder - sRim.y;
  const lLen = Math.hypot(lx, ly) || 1;
  const rawRadial: Seg2D = { x1: sRim.x, y1: sRim.y, x2: elbowX, y2: yUnder };
  const clearRadial = segmentOutsideLabel(rawRadial, textX, textY, halfW, halfH);
  const dimLines: Seg2D[] = [...clearRadial, { x1: elbowX, y1: yUnder, x2: farX, y2: yUnder }];
  const arrows: Arrow2D[] = [{ tipX: sRim.x, tipY: sRim.y, backX: lx / lLen, backY: ly / lLen }];
  return { textX, textY, dimLines, arrows };
}

function buildDimensionPlacement(
  sketch: SketchRecord,
  dimId: string,
  kind: DimensionKind,
  refs: string[],
  textPosUv: [number, number] | undefined,
  sense: import('../sketch/constraints').ConstraintSense | undefined,
  label: string,
  rawExpr: string,
  warning: boolean,
  isPreview: boolean,
  projectUv: (uv: [number, number]) => { x: number; y: number; behind: boolean },
  loopsUv: readonly [number, number][][] = [],
): DimensionPlacement | null {
  const key = `${sketch.id}:${dimId}`;

  // 1. Radius / Diameter on Circle or Arc
  if (kind === 'radius' || kind === 'diameter') {
    const curveId = refs[0];
    const ent = sketch.entities[curveId];
    if (ent?.kind !== 'circle' && ent?.kind !== 'arc') return null;
    const c = getPointUv(ent.center, sketch.entities, sketch.solved);
    if (!c) return null;
    const r = sketch.solved[curveId]?.[2] ?? ent.radius;
    const TAU = Math.PI * 2;
    const normAng = (a: number) => ((a % TAU) + TAU) % TAU;

    let arcStartAng = 0;
    let arcSweep = TAU;
    let defaultDirAng = Math.PI * 0.25;
    if (ent.kind === 'arc') {
      const p1Uv = getPointUv(ent.p1, sketch.entities, sketch.solved);
      const p2Uv = getPointUv(ent.p2, sketch.entities, sketch.solved);
      const solvedArc = sketch.solved[curveId];
      if (p1Uv && p2Uv) {
        const a1 = Math.atan2(p1Uv[1] - c[1], p1Uv[0] - c[0]);
        const a2 = Math.atan2(p2Uv[1] - c[1], p2Uv[0] - c[0]);
        const ccw = solvedArc && solvedArc.length >= 6 ? solvedArc[5] >= 0 : ent.ccw;
        arcStartAng = ccw ? a1 : a2;
        const arcEndAng = ccw ? a2 : a1;
        arcSweep = normAng(arcEndAng - arcStartAng);
        if (arcSweep < 1e-5) arcSweep = TAU;
        defaultDirAng = arcStartAng + arcSweep * 0.5;
      } else if (solvedArc && solvedArc.length >= 5) {
        arcStartAng = solvedArc[3];
        arcSweep = normAng(solvedArc[4] - solvedArc[3]);
        if (arcSweep < 1e-5) arcSweep = TAU;
        defaultDirAng = arcStartAng + arcSweep * 0.5;
      }
    }

    const pTextUv: [number, number] = textPosUv ?? [
      c[0] + Math.cos(defaultDirAng) * (r + 10),
      c[1] + Math.sin(defaultDirAng) * (r + 10),
    ];
    let dx = pTextUv[0] - c[0];
    let dy = pTextUv[1] - c[1];
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-4) {
      dx = Math.cos(defaultDirAng);
      dy = Math.sin(defaultDirAng);
    } else {
      dx /= dist;
      dy /= dist;
    }
    const theta = Math.atan2(dy, dx);
    const rimUv: [number, number] = [c[0] + dx * r, c[1] + dy * r];
    const oppUv: [number, number] = [c[0] - dx * r, c[1] - dy * r];
    const sC = projectUv(c);
    const sRim = projectUv(rimUv);
    const sOpp = projectUv(oppUv);
    const sText = projectUv(pTextUv);
    if (sRim.behind || sText.behind) return null;

    const rScreen = Math.hypot(sRim.x - sC.x, sRim.y - sC.y) || 1;
    const ux = (sRim.x - sC.x) / rScreen;
    const uy = (sRim.y - sC.y) / rScreen;
    const clearance = labelClearance(isParametricExpr(rawExpr) ? `fx ${label}` : label);

    let extArcPolyline: ScreenVec[] | undefined;
    if (ent.kind === 'arc' && arcSweep < TAU - 1e-3) {
      const rel = normAng(theta - arcStartAng);
      if (rel > arcSweep + 1e-3 && rel < TAU - 1e-3) {
        const dFromEnd = rel - arcSweep;
        const dFromStart = TAU - rel;
        const overshoot = Math.min(0.25, 6 / Math.max(8, rScreen));
        const angFrom = dFromEnd <= dFromStart ? arcStartAng + arcSweep : arcStartAng;
        const angTo =
          dFromEnd <= dFromStart
            ? arcStartAng + arcSweep + dFromEnd + overshoot
            : arcStartAng - dFromStart - overshoot;
        const steps = Math.max(12, Math.ceil((Math.abs(angTo - angFrom) * 24) / Math.PI));
        const pts: ScreenVec[] = [];
        for (let k = 0; k <= steps; k += 1) {
          const a = angFrom + ((angTo - angFrom) * k) / steps;
          const pt = projectUv([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
          if (!pt.behind) pts.push({ x: pt.x, y: pt.y });
        }
        if (pts.length >= 2) extArcPolyline = pts;
      }
    }

    if (kind === 'radius') {
      const radial = buildRadialLeaderLayout(sC, sRim, sText, clearance.halfW, clearance.halfH);
      return {
        key,
        sketchId: sketch.id,
        dimensionId: dimId,
        kind,
        x: radial.textX,
        y: radial.textY,
        extLines: [],
        ...(extArcPolyline ? { extArcPolyline } : {}),
        centerDot: { x: sC.x, y: sC.y },
        dimLines: radial.dimLines,
        arrows: radial.arrows,
        label,
        rawExpr,
        refs,
        warning,
        isPreview,
        centerHit: ent.kind === 'circle' ? { x: sC.x, y: sC.y } : undefined,
      };
    }

    // Diameter: full chord sOpp <-> sRim + optional Fusion-style outside elbow underline
    let textX = sText.x;
    let textY = sText.y;
    const dText = Math.hypot(textX - sC.x, textY - sC.y);
    const dimLines: Seg2D[] = [{ x1: sOpp.x, y1: sOpp.y, x2: sRim.x, y2: sRim.y }];
    const arrows: Arrow2D[] = [
      { tipX: sRim.x, tipY: sRim.y, backX: -ux, backY: -uy },
      { tipX: sOpp.x, tipY: sOpp.y, backX: ux, backY: uy },
    ];
    if (dText >= rScreen - 8) {
      const need = rScreen + clearance.halfW + 16;
      if (dText < need) {
        const push = need - dText;
        textX += ux * push;
        textY += uy * push;
      }
      const sideSign = Math.abs(textX - sC.x) > 1 ? (textX >= sC.x ? 1 : -1) : ux >= 0 ? 1 : -1;
      const yUnder = textY + clearance.halfH + 1;
      const elbowX = textX - sideSign * (clearance.halfW + 3);
      const farX = textX + sideSign * (clearance.halfW + 3);
      dimLines.push({ x1: sRim.x, y1: sRim.y, x2: elbowX, y2: yUnder });
      dimLines.push({ x1: elbowX, y1: yUnder, x2: farX, y2: yUnder });
    }
    const clearLines = dimLines.flatMap((seg) =>
      segmentOutsideLabel(seg, textX, textY, clearance.halfW, clearance.halfH),
    );

    return {
      key,
      sketchId: sketch.id,
      dimensionId: dimId,
      kind,
      x: textX,
      y: textY,
      extLines: [],
      ...(extArcPolyline ? { extArcPolyline } : {}),
      centerDot: { x: sC.x, y: sC.y },
      dimLines: clearLines,
      arrows,
      label,
      rawExpr,
      refs,
      warning,
      isPreview,
      centerHit: ent.kind === 'circle' ? { x: sC.x, y: sC.y } : undefined,
    };
  }

  // 2. Angular dimension between two lines
  if (kind === 'angle' && refs.length >= 2) {
    const e0 = getLineEndpointsUv(refs[0], sketch.entities, sketch.solved);
    const e1 = getLineEndpointsUv(refs[1], sketch.entities, sketch.solved);
    if (!e0 || !e1) return null;
    const d1x = e0.b[0] - e0.a[0];
    const d1y = e0.b[1] - e0.a[1];
    const l1 = Math.hypot(d1x, d1y);
    const d2x = e1.b[0] - e1.a[0];
    const d2y = e1.b[1] - e1.a[1];
    const l2 = Math.hypot(d2x, d2y);
    if (l1 < 1e-6 || l2 < 1e-6) return null;
    const u1x = d1x / l1;
    const u1y = d1y / l1;
    const u2x = d2x / l2;
    const u2y = d2y / l2;
    const denom = u1x * u2y - u1y * u2x;
    if (Math.abs(denom) < 1e-4) return null;

    const t = ((e1.a[0] - e0.a[0]) * u2y - (e1.a[1] - e0.a[1]) * u2x) / denom;
    const vx = e0.a[0] + t * u1x;
    const vy = e0.a[1] + t * u1y;

    const s1 = sense?.rev1 ? -1 : 1;
    const s2 = sense?.rev2 ? -1 : 1;
    const r1x = s1 * u1x;
    const r1y = s1 * u1y;
    const r2x = s2 * u2x;
    const r2y = s2 * u2y;

    const a1 = Math.atan2(r1y, r1x);
    const a2 = Math.atan2(r2y, r2x);
    let sweep = a2 - a1;
    while (sweep <= -Math.PI) sweep += Math.PI * 2;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    if (sense?.angleSense && Math.sign(sweep) !== sense.angleSense && Math.abs(sweep) > 1e-4) {
      sweep = sweep > 0 ? sweep - Math.PI * 2 : sweep + Math.PI * 2;
    }

    const midAng = a1 + sweep * 0.5;
    const pTextUv: [number, number] = textPosUv ?? [vx + Math.cos(midAng) * 14, vy + Math.sin(midAng) * 14];
    const radius = Math.max(1e-2, Math.hypot(pTextUv[0] - vx, pTextUv[1] - vy));

    const arc1Uv: [number, number] = [vx + r1x * radius, vy + r1y * radius];
    const arc2Uv: [number, number] = [vx + r2x * radius, vy + r2y * radius];
    const sArc1 = projectUv(arc1Uv);
    const sArc2 = projectUv(arc2Uv);
    const sText = projectUv(pTextUv);
    if (sArc1.behind || sArc2.behind || sText.behind) return null;

    // Sample arc points
    const steps = 24;
    const arcPolyline: ScreenVec[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const ang = a1 + (sweep * i) / steps;
      const pt = projectUv([vx + Math.cos(ang) * radius, vy + Math.sin(ang) * radius]);
      if (!pt.behind) arcPolyline.push({ x: pt.x, y: pt.y });
    }

    // Extension lines from nearest endpoint of each line to the arc
    const end1Uv = Math.hypot(e0.a[0] - arc1Uv[0], e0.a[1] - arc1Uv[1]) < Math.hypot(e0.b[0] - arc1Uv[0], e0.b[1] - arc1Uv[1]) ? e0.a : e0.b;
    const end2Uv = Math.hypot(e1.a[0] - arc2Uv[0], e1.a[1] - arc2Uv[1]) < Math.hypot(e1.b[0] - arc2Uv[0], e1.b[1] - arc2Uv[1]) ? e1.a : e1.b;
    const extLines: Seg2D[] = [];
    const ext1 = makeExtensionLine(projectUv(end1Uv), sArc1);
    const ext2 = makeExtensionLine(projectUv(end2Uv), sArc2);
    if (ext1) extLines.push(ext1);
    if (ext2) extLines.push(ext2);

    // Arrowheads along arc tangents at both ends
    const arrows: Arrow2D[] = [];
    if (arcPolyline.length >= 2) {
      const pStart = arcPolyline[0];
      const pNext = arcPolyline[1];
      const lStart = Math.hypot(pNext.x - pStart.x, pNext.y - pStart.y) || 1;
      arrows.push({ tipX: pStart.x, tipY: pStart.y, backX: (pNext.x - pStart.x) / lStart, backY: (pNext.y - pStart.y) / lStart });

      const pEnd = arcPolyline[arcPolyline.length - 1];
      const pPrev = arcPolyline[arcPolyline.length - 2];
      const lEnd = Math.hypot(pPrev.x - pEnd.x, pPrev.y - pEnd.y) || 1;
      arrows.push({ tipX: pEnd.x, tipY: pEnd.y, backX: (pPrev.x - pEnd.x) / lEnd, backY: (pPrev.y - pEnd.y) / lEnd });
    }

    return {
      key,
      sketchId: sketch.id,
      dimensionId: dimId,
      kind,
      x: sText.x,
      y: sText.y,
      extLines,
      dimLines: [],
      arcPolyline,
      arrows,
      label,
      rawExpr,
      refs,
      warning,
      isPreview,
    };
  }

  // 3. Two parallel lines distance
  if (
    kind === 'distance' &&
    refs.length >= 2 &&
    sketch.entities[refs[0]]?.kind === 'line' &&
    sketch.entities[refs[1]]?.kind === 'line'
  ) {
    const e0 = getLineEndpointsUv(refs[0], sketch.entities, sketch.solved);
    const e1 = getLineEndpointsUv(refs[1], sketch.entities, sketch.solved);
    if (!e0 || !e1) return null;
    const dx = e0.b[0] - e0.a[0];
    const dy = e0.b[1] - e0.a[1];
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const pTextUv: [number, number] = textPosUv ?? chooseOutsideParallelTextPosUv(e0, e1, loopsUv, 10);

    const t0 = (pTextUv[0] - e0.a[0]) * ux + (pTextUv[1] - e0.a[1]) * uy;
    const p1Uv: [number, number] = [e0.a[0] + ux * t0, e0.a[1] + uy * t0];
    const t1 = (pTextUv[0] - e1.a[0]) * ux + (pTextUv[1] - e1.a[1]) * uy;
    const p2Uv: [number, number] = [e1.a[0] + ux * t1, e1.a[1] + uy * t1];

    const anchor0 = Math.hypot(e0.a[0] - p1Uv[0], e0.a[1] - p1Uv[1]) < Math.hypot(e0.b[0] - p1Uv[0], e0.b[1] - p1Uv[1]) ? e0.a : e0.b;
    const anchor1 = Math.hypot(e1.a[0] - p2Uv[0], e1.a[1] - p2Uv[1]) < Math.hypot(e1.b[0] - p2Uv[0], e1.b[1] - p2Uv[1]) ? e1.a : e1.b;

    const sA0 = projectUv(anchor0);
    const sA1 = projectUv(anchor1);
    const sP1 = projectUv(p1Uv);
    const sP2 = projectUv(p2Uv);
    const sText = projectUv(pTextUv);
    if (sP1.behind || sP2.behind || sText.behind) return null;

    const extLines: Seg2D[] = [];
    const ext1 = makeExtensionLine(sA0, sP1);
    const ext2 = makeExtensionLine(sA1, sP2);
    if (ext1) extLines.push(ext1);
    if (ext2) extLines.push(ext2);
    const clearance = labelClearance(isParametricExpr(rawExpr) ? `fx ${label}` : label);
    const { textX, textY, dimLines, arrows } = buildLinearDimLinesAndArrows(
      sP1,
      sP2,
      sText,
      clearance.halfW,
      clearance.halfH,
    );

    return {
      key,
      sketchId: sketch.id,
      dimensionId: dimId,
      kind,
      x: textX,
      y: textY,
      extLines,
      dimLines,
      arrows,
      label,
      rawExpr,
      refs,
      warning,
      isPreview,
    };
  }

  // 4. Linear dimension: 1 line, outline offset, 2 points, point-to-line, or circle-edge distances
  let uvA: [number, number] | null = null;
  let uvB: [number, number] | null = null;
  let lineEndAnchorUv: [number, number] | null = null;
  if (refs.length === 1) {
    const dimRec = sketch.dimensions[dimId];
    const outlineRel = dimRec?.offset
      ? sketch.offsets?.find(
          (rel) =>
            rel.outlineIndex != null &&
            (rel.dimensionId === dimId || rel.dimension2Id === dimId),
        )
      : undefined;
    const outlineLoop =
      outlineRel?.outlineIndex != null ? sketch.outline[outlineRel.outlineIndex] : undefined;
    if (outlineLoop && outlineLoop.length >= 3) {
      const curveEnt = sketch.entities[refs[0]];
      const nearestOnLoop = (pt: [number, number]): [number, number] => {
        let best: [number, number] = outlineLoop[0];
        let bestD = Infinity;
        for (let i = 0; i < outlineLoop.length; i += 1) {
          const a = outlineLoop[i];
          const b = outlineLoop[(i + 1) % outlineLoop.length];
          const ldx = b[0] - a[0];
          const ldy = b[1] - a[1];
          const lenSq = ldx * ldx + ldy * ldy;
          const t =
            lenSq > 1e-12
              ? Math.max(0, Math.min(1, ((pt[0] - a[0]) * ldx + (pt[1] - a[1]) * ldy) / lenSq))
              : 0;
          const proj: [number, number] = [a[0] + ldx * t, a[1] + ldy * t];
          const d = Math.hypot(pt[0] - proj[0], pt[1] - proj[1]);
          if (d < bestD) {
            bestD = d;
            best = proj;
          }
        }
        return best;
      };
      if (curveEnt?.kind === 'circle') {
        const c = getPointUv(curveEnt.center, sketch.entities, sketch.solved);
        if (c) {
          const r = sketch.solved[refs[0]]?.[2] ?? curveEnt.radius;
          const dirX = textPosUv ? textPosUv[0] - c[0] : 1;
          const dirY = textPosUv ? textPosUv[1] - c[1] : 0;
          const dirLen = Math.hypot(dirX, dirY);
          const ux = dirLen > 1e-5 ? dirX / dirLen : 1;
          const uy = dirLen > 1e-5 ? dirY / dirLen : 0;
          const rim: [number, number] = [c[0] + ux * r, c[1] + uy * r];
          uvA = rim;
          uvB = nearestOnLoop(rim);
        }
      } else {
        const ends = getLineEndpointsUv(refs[0], sketch.entities, sketch.solved);
        if (ends) {
          const mid: [number, number] = [(ends.a[0] + ends.b[0]) * 0.5, (ends.a[1] + ends.b[1]) * 0.5];
          uvA = mid;
          uvB = nearestOnLoop(mid);
        }
      }
    } else {
      const ends = getLineEndpointsUv(refs[0], sketch.entities, sketch.solved);
      if (ends) {
        uvA = ends.a;
        uvB = ends.b;
      }
    }
  } else if (refs.length >= 2) {
    const e0 = sketch.entities[refs[0]];
    const e1 = sketch.entities[refs[1]];

    // Circle rim → circle rim: dimension between nearest edge points along the center line
    if (kind === 'distance' && e0?.kind === 'circle' && e1?.kind === 'circle') {
      const c0 = getPointUv(e0.center, sketch.entities, sketch.solved);
      const c1 = getPointUv(e1.center, sketch.entities, sketch.solved);
      if (c0 && c1) {
        const r0 = sketch.solved[refs[0]]?.[2] ?? e0.radius;
        const r1 = sketch.solved[refs[1]]?.[2] ?? e1.radius;
        const dx = c1[0] - c0[0];
        const dy = c1[1] - c0[1];
        const raw = Math.hypot(dx, dy);
        const dist = raw;
        // Concentric circles (an offset of a circle) measure along +U instead of
        // collapsing onto their shared centre, and always take the nested branch.
        const ux = raw > 1e-9 ? dx / raw : 1;
        const uy = raw > 1e-9 ? dy / raw : 0;
        if (dist >= Math.abs(r0 - r1) - 1e-6) {
          // External or separate: outer edges facing each other
          uvA = [c0[0] + ux * r0, c0[1] + uy * r0];
          uvB = [c1[0] - ux * r1, c1[1] - uy * r1];
        } else {
          // Nested: inner edge of larger to outer of smaller
          if (r0 >= r1) {
            uvA = [c0[0] + ux * r0, c0[1] + uy * r0];
            uvB = [c1[0] + ux * r1, c1[1] + uy * r1];
          } else {
            uvA = [c0[0] - ux * r0, c0[1] - uy * r0];
            uvB = [c1[0] - ux * r1, c1[1] - uy * r1];
          }
        }
      }
    } else if (
      kind === 'distance' &&
      ((e0?.kind === 'circle' && e1?.kind === 'line') || (e0?.kind === 'line' && e1?.kind === 'circle'))
    ) {
      // Circle rim → line: from nearest rim point perpendicular to the line
      const cir = e0?.kind === 'circle' ? e0 : e1;
      const cirId = e0?.kind === 'circle' ? refs[0] : refs[1];
      const lineId = e0?.kind === 'line' ? refs[0] : refs[1];
      const ends = getLineEndpointsUv(lineId, sketch.entities, sketch.solved);
      const c = cir?.kind === 'circle' ? getPointUv(cir.center, sketch.entities, sketch.solved) : null;
      if (c && ends && cir?.kind === 'circle') {
        const r = sketch.solved[cirId]?.[2] ?? cir.radius;
        const dx = ends.b[0] - ends.a[0];
        const dy = ends.b[1] - ends.a[1];
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const signed = (c[0] - ends.a[0]) * nx + (c[1] - ends.a[1]) * ny;
        const side = signed >= 0 ? 1 : -1;
        const rim: [number, number] = [c[0] - nx * side * r, c[1] - ny * side * r];
        const projT = ((rim[0] - ends.a[0]) * dx + (rim[1] - ends.a[1]) * dy) / (len * len);
        uvA = rim;
        uvB = [ends.a[0] + dx * projT, ends.a[1] + dy * projT];
        if (projT < 0) lineEndAnchorUv = ends.a;
        else if (projT > 1) lineEndAnchorUv = ends.b;
      }
    } else {
      const p1 = getPointUv(refs[0], sketch.entities, sketch.solved);
      const p2 = getPointUv(refs[1], sketch.entities, sketch.solved);
      if (p1 && p2) {
        uvA = p1;
        uvB = p2;
      } else {
        const pt = p1 ?? p2;
        const lineId = p1 ? refs[1] : refs[0];
        const ends = getLineEndpointsUv(lineId, sketch.entities, sketch.solved);
        if (pt && ends) {
          const dx = ends.b[0] - ends.a[0];
          const dy = ends.b[1] - ends.a[1];
          const lenSq = dx * dx + dy * dy || 1;
          const projT = ((pt[0] - ends.a[0]) * dx + (pt[1] - ends.a[1]) * dy) / lenSq;
          uvA = pt;
          uvB = [ends.a[0] + dx * projT, ends.a[1] + dy * projT];
          if (projT < 0) lineEndAnchorUv = ends.a;
          else if (projT > 1) lineEndAnchorUv = ends.b;
        }
      }
    }
  }

  if (!uvA || !uvB) return null;
  const dx = uvB[0] - uvA[0];
  const dy = uvB[1] - uvA[1];
  const len = Math.hypot(dx, dy) || 1;
  const pTextUv: [number, number] = textPosUv ?? chooseOutsideLinearTextPosUv(kind, uvA, uvB, loopsUv, 10);

  let p1Uv: [number, number];
  let p2Uv: [number, number];
  if (kind === 'horizontalDistance') {
    p1Uv = [uvA[0], pTextUv[1]];
    p2Uv = [uvB[0], pTextUv[1]];
  } else if (kind === 'verticalDistance') {
    p1Uv = [pTextUv[0], uvA[1]];
    p2Uv = [pTextUv[0], uvB[1]];
  } else {
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const h = (pTextUv[0] - uvA[0]) * nx + (pTextUv[1] - uvA[1]) * ny;
    p1Uv = [uvA[0] + nx * h, uvA[1] + ny * h];
    p2Uv = [uvB[0] + nx * h, uvB[1] + ny * h];
  }

  const sA = projectUv(uvA);
  const sB = projectUv(uvB);
  const sP1 = projectUv(p1Uv);
  const sP2 = projectUv(p2Uv);
  const sText = projectUv(pTextUv);
  if (sP1.behind || sP2.behind || sText.behind) return null;

  const extLines: Seg2D[] = [];
  const ext1 = makeExtensionLine(sA, sP1);
  const ext2 = makeExtensionLine(sB, sP2);
  if (ext1) extLines.push(ext1);
  if (ext2) extLines.push(ext2);
  if (lineEndAnchorUv) {
    const sLineEnd = projectUv(lineEndAnchorUv);
    if (!sLineEnd.behind) {
      const extLineWitness = makeExtensionLine(sLineEnd, sB);
      if (extLineWitness) extLines.push(extLineWitness);
    }
  }
  const clearance = labelClearance(isParametricExpr(rawExpr) ? `fx ${label}` : label);
  const { textX, textY, dimLines, arrows } = buildLinearDimLinesAndArrows(
    sP1,
    sP2,
    sText,
    clearance.halfW,
    clearance.halfH,
  );

  return {
    key,
    sketchId: sketch.id,
    dimensionId: dimId,
    kind,
    x: textX,
    y: textY,
    extLines,
    dimLines,
    arrows,
    label,
    rawExpr,
    refs,
    warning,
    isPreview,
  };
}

export const ConstraintGlyphs: React.FC<ConstraintGlyphsProps> = ({
  camera,
  containerRef,
  shownSketches,
  hidden = false,
}) => {
  const t = useT();
  const document = useDocumentStore((s) => s.document);
  const activeSketchId = useSketchStore((s) => s.sketchId);
  const sketchMode = useSketchStore((s) => s.mode);
  const constraintTool = useSketchStore((s) => s.constraintTool);
  const drawTool = useSketchStore((s) => s.tool);
  const chamferMode = useSketchStore((s) => s.chamferMode);
  const editingCornerId = useSketchStore((s) => s.editingCornerId);
  const editingOffsetId = useSketchStore((s) => s.editingOffsetId);
  const offsetDistance = useSketchStore((s) => s.offsetDistance);
  const offsetDistance2 = useSketchStore((s) => s.offsetDistance2);
  const offsetMode = useSketchStore((s) => s.offsetMode);
  const chamferDist1 = useSketchStore((s) => s.chamferDist1);
  const chamferDist2 = useSketchStore((s) => s.chamferDist2);
  const sketchFilletRadius = useSketchStore((s) => s.sketchFilletRadius);
  const sketchFilletType = useSketchStore((s) => s.sketchFilletType);
  const sketchFilletDist2 = useSketchStore((s) => s.sketchFilletDist2);
  const sketchFilletContinuity = useSketchStore((s) => s.sketchFilletContinuity);
  const sketchFilletFullness = useSketchStore((s) => s.sketchFilletFullness);
  const sketchFilletSkew = useSketchStore((s) => s.sketchFilletSkew);
  const sketchFilletPrintFlip = useSketchStore((s) => s.sketchFilletPrintFlip);
  const sketchFilletPrintAngle = useSketchStore((s) => s.sketchFilletPrintAngle);
  const cornerPicks = useSketchStore((s) => s.cornerPicks);
  const toggleCornerSwap = useSketchStore((s) => s.toggleCornerSwap);
  const constraintPicks = useSketchStore((s) => s.constraintPicks);
  const dimensionPreview = useSketchStore((s) => s.dimensionPreview);
  const overconstrainedPrompt = useSketchStore((s) => s.overconstrainedPrompt);
  const acceptDrivenDimension = useSketchStore((s) => s.acceptDrivenDimension);
  const cancelOverconstrainedPrompt = useSketchStore((s) => s.cancelOverconstrainedPrompt);
  const setOverconstrainedPrompt = useSketchStore((s) => s.setOverconstrainedPrompt);
  const dragSession = useSketchStore((s) => s.dragSession);
  const constraintFlash = useSketchStore((s) => s.constraintFlash);
  const hoveredPoint = useSketchStore((s) => s.hoveredPoint);
  const editingDimension = useSketchStore((s) => s.editingDimension);
  const setEditingDimension = useSketchStore((s) => s.setEditingDimension);
  const hoveredConstraint = useSelectionStore((s) => s.hoveredConstraint);
  const selectionItems = useSelectionStore((s) => s.items);
  const selectedConstraints = useMemo(() => constraintsOf(selectionItems), [selectionItems]);
  const blockOverlayPick = sketchMode === 'draw' || Boolean(constraintTool) || Boolean(dimensionPreview);

  useEffect(() => {
    if (blockOverlayPick && useSelectionStore.getState().hoveredConstraint) {
      useSelectionStore.getState().hoverConstraint(null);
    }
  }, [blockOverlayPick]);

  const [camStamp, setCamStamp] = useState('');
  const [editValue, setEditValue] = useState('');
  const [draggingDim, setDraggingDim] = useState<{
    sketchId: string;
    dimensionId: string;
    uv: [number, number];
  } | null>(null);
  const suppressNextClickRef = useRef(false);
  const initEditKeyRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!camera || hidden) return;
    let prev = '';
    const check = (sync: boolean) => {
      const el = containerRef.current;
      const w = el?.clientWidth ?? window.innerWidth;
      const h = el?.clientHeight ?? window.innerHeight;
      const m = camera.matrixWorld.elements;
      const p = camera.projectionMatrix.elements;
      const next = `${w}x${h}:${m[0].toFixed(4)},${m[1].toFixed(4)},${m[2].toFixed(4)},${m[4].toFixed(4)},${m[5].toFixed(4)},${m[6].toFixed(4)},${m[12].toFixed(3)},${m[13].toFixed(3)},${m[14].toFixed(3)}:${p[0].toFixed(5)},${p[5].toFixed(5)}`;
      if (next !== prev) {
        prev = next;
        if (sync) {
          flushSync(() => setCamStamp(next));
        } else {
          setCamStamp(next);
        }
      }
    };
    check(false);
    return subscribeCameraFrame(() => check(true));
  }, [camera, containerRef, hidden]);

  // Visible sketches whose constraints/dimensions should be rendered
  const visibleSketches = useMemo(() => {
    const list: Array<{ sketch: SketchRecord; warning: boolean }> = [];
    for (let index = 0; index < document.features.length; index += 1) {
      const feature = document.features[index];
      if (feature.type !== 'sketch') continue;
      const force = feature.id === activeSketchId || shownSketches.has(feature.id);
      if (!sketchShownAtPlayhead(document, index, force)) continue;
      const sketch = readSketch(feature);
      if (!sketch) continue;
      list.push({ sketch, warning: feature.status === 'warning' });
    }
    return list;
  }, [document, activeSketchId, shownSketches]);

  const paramCtx = useMemo(() => parameterContext(document), [document]);
  const solverReady = useSketchStore((s) => s.solverReady);
  const fullyConstrainedSketches = useMemo(() => {
    const ids = new Set<string>();
    if (!solverReady) return ids;
    for (const { sketch } of visibleSketches) {
      if (sketchIsFullyConstrained(sketch, paramCtx)) ids.add(sketch.id);
    }
    return ids;
  }, [visibleSketches, solverReady, paramCtx]);

  // Initialize editValue once when editingDimension opens, then focus & select the whole input
  useLayoutEffect(() => {
    if (!editingDimension) {
      initEditKeyRef.current = null;
      return;
    }
    const key = `${editingDimension.sketchId}:${editingDimension.dimensionId}`;
    if (initEditKeyRef.current !== key) {
      const sketch = sketchById(document, editingDimension.sketchId);
      const dim = sketch?.dimensions[editingDimension.dimensionId];
      if (dim) {
        initEditKeyRef.current = key;
        setEditValue(dim.expr.expr);
      }
    }
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
    const raf = requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.select();
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [editingDimension, document]);

  const loopsBySketch = useMemo(() => {
    const map = new Map<string, [number, number][][]>();
    if (hidden) return map;
    for (const lp of documentLoops(document, true)) {
      const ids = lp.sketchIds.length > 0 ? lp.sketchIds : [lp.sketchId];
      for (const sid of ids) {
        const list = map.get(sid) ?? [];
        list.push(lp.uv);
        map.set(sid, list);
      }
    }
    return map;
  }, [document, hidden]);

  const displayUnit = useDisplayLengthUnit();

  const { glyphs, dimensions, offsetMarks } = useMemo(() => {
    void camStamp;
    const glyphOut: GlyphPlacement[] = [];
    const dimOut: DimensionPlacement[] = [];
    const offsetOut: {
      key: string;
      sketchId: string;
      constraintId: string;
      role: 'parent' | 'child';
      side: 1 | 2;
      x: number;
      y: number;
    }[] = [];
    if (!camera || hidden) return { glyphs: glyphOut, dimensions: dimOut, offsetMarks: offsetOut };

    const el = containerRef.current;
    const width = el?.clientWidth || window.innerWidth || 1280;
    const height = el?.clientHeight || window.innerHeight || 800;
    const ctx = paramCtx;

    for (const { sketch, warning } of visibleSketches) {
      const sketchLoopsUv = loopsBySketch.get(sketch.id) ?? [];
      const projectUv = (uv: [number, number]) => {
        const world = fromPlaneUv(uv, sketch.plane, sketch.placement);
        return toScreen(world, camera, width, height);
      };
      const parseLive = (raw: string) => {
        try {
          return lengthMm(raw || '0', ctx);
        } catch {
          const n = Number(raw);
          return Number.isFinite(n) ? n : 0;
        }
      };
      const editingRelation =
        editingOffsetId && drawTool === 'offset' && sketch.id === activeSketchId
          ? sketch.offsets?.find((item) => item.id === editingOffsetId)
          : undefined;
      let geometrySketch = sketch;
      if (editingRelation) {
        const feature = document.features.find((item) => item.id === sketch.id && item.type === 'sketch');
        if (feature) {
          geometrySketch = sketchForOffsetEdit(
            feature,
            sketch,
            editingRelation.id,
            parseLive(offsetDistance),
            parseLive(offsetDistance2),
            ctx,
          );
        }
      }
      const liveDimIds = new Set<string>();
      if (editingRelation?.dimensionId) liveDimIds.add(editingRelation.dimensionId);
      if (editingRelation?.dimension2Id) liveDimIds.add(editingRelation.dimension2Id);
      const rawMarks: {
        key: string;
        sketchId: string;
        constraintId: string;
        role: 'parent' | 'child';
        side: 1 | 2;
        x: number;
        y: number;
        ax: number;
        ay: number;
      }[] = [];
      for (const mark of offsetConstraintMarks(geometrySketch, ctx)) {
        const scr = projectUv(mark.uv);
        const anchor = projectUv(mark.anchor);
        if (scr.behind || anchor.behind) continue;
        rawMarks.push({
          key: `${sketch.id}:${mark.constraintId}:${mark.side}:${mark.role}`,
          sketchId: sketch.id,
          constraintId: mark.constraintId,
          role: mark.role,
          side: mark.side,
          x: scr.x,
          y: scr.y,
          ax: anchor.x,
          ay: anchor.y,
        });
      }
      for (const mark of rawMarks) {
        if (mark.role !== 'parent') continue;
        const child = rawMarks.find(
          (item) =>
            item.role === 'child' &&
            item.constraintId === mark.constraintId &&
            item.side === mark.side &&
            item.sketchId === mark.sketchId,
        );
        if (!child) continue;
        const seated = seatOffsetPair({ x: mark.ax, y: mark.ay }, { x: child.ax, y: child.ay });
        mark.x = seated.parent.x;
        mark.y = seated.parent.y;
        child.x = seated.child.x;
        child.y = seated.child.y;
      }
      for (const mark of rawMarks) {
        offsetOut.push({
          key: mark.key,
          sketchId: mark.sketchId,
          constraintId: mark.constraintId,
          role: mark.role,
          side: mark.side,
          x: mark.x,
          y: mark.y,
        });
      }

      // Track how many glyphs share the same joint UV or same curve ID for clean non-overlapping offsets
      const jointCounts = new Map<string, number>();
      const curveCounts = new Map<string, number>();
      const curvesWithMidpoint = new Set<string>();

      for (const con of Object.values(sketch.constraints)) {
        if (con.kind === 'midpoint' && con.refs[1]) {
          curvesWithMidpoint.add(con.refs[1]);
        }
      }

      const placeAtJoint = (con: SketchConstraint, uv: [number, number], customRays?: ScreenVec[]) => {
        const scr = projectUv(uv);
        if (scr.behind) return;
        const jointKey = `${Math.round(uv[0] * 10)}:${Math.round(uv[1] * 10)}`;
        const slot = jointCounts.get(jointKey) ?? 0;
        jointCounts.set(jointKey, slot + 1);

        const rays = customRays ?? outgoingScreenRaysAtUv(uv, sketch, projectUv);
        const { dir, dist } = pickJointOffsetDirection(rays, slot);
        glyphOut.push({
          key: `${sketch.id}:${con.id}`,
          sketchId: sketch.id,
          constraintId: con.id,
          kind: con.kind,
          x: scr.x + dir.x * dist,
          y: scr.y + dir.y * dist,
          anchorX: scr.x,
          anchorY: scr.y,
          refs: con.refs,
          inferred: con.inferred,
          warning,
        });
      };

      const placeNextToCurve = (con: SketchConstraint, curveId: string) => {
        const slot = curveCounts.get(curveId) ?? 0;
        curveCounts.set(curveId, slot + 1);
        const hasMid = curvesWithMidpoint.has(curveId);
        // Shift parameter t away from 0.5 if a midpoint icon sits at 0.5
        const t = hasMid ? 0.34 : 0.5;
        const sample = getCurveMidUv(curveId, sketch.entities, sketch.solved, t);
        if (!sample) return;
        const scr = projectUv(sample.uv);
        if (scr.behind) return;
        const tanNext = projectUv([
          sample.uv[0] + sample.tangentUv[0],
          sample.uv[1] + sample.tangentUv[1],
        ]);
        const tx = tanNext.x - scr.x;
        const ty = tanNext.y - scr.y;
        const tLen = Math.hypot(tx, ty) || 1;
        const ux = tx / tLen;
        const uy = ty / tLen;
        // Normal vector in screen space pointing toward upper-right (+x, -y)
        let nx = -uy;
        let ny = ux;
        if (nx * Math.SQRT1_2 + ny * -Math.SQRT1_2 < 0) {
          nx = -nx;
          ny = -ny;
        }
        const alongOffset = slot === 0 ? 0 : (slot % 2 === 1 ? 1 : -1) * Math.ceil(slot / 2) * 24;
        const perpDist = 18;
        glyphOut.push({
          key: `${sketch.id}:${con.id}`,
          sketchId: sketch.id,
          constraintId: con.id,
          kind: con.kind,
          x: scr.x + ux * alongOffset + nx * perpDist,
          y: scr.y + uy * alongOffset + ny * perpDist,
          anchorX: scr.x + ux * alongOffset,
          anchorY: scr.y + uy * alongOffset,
          refs: con.refs,
          inferred: con.inferred,
          warning,
        });
      };

      for (const con of Object.values(sketch.constraints)) {
        if (con.hidden && !warning) continue;
        if (con.kind === 'fix' && con.inferred && con.sense?.externalRef && !warning) continue;
        if (con.kind === 'coincident') {
          const ref = { sketchId: sketch.id, constraintId: con.id };
          const isConHovered = sameConstraint(hoveredConstraint, ref);
          const isConSelected = selectedConstraints.some((item) => sameConstraint(item, ref));
          const uv = getPointUv(con.refs[0], sketch.entities, sketch.solved);
          let isJointHovered = false;
          if (hoveredPoint && hoveredPoint.sketchId === sketch.id) {
            if (con.refs.includes(hoveredPoint.pointId)) {
              isJointHovered = true;
            } else if (uv) {
              const hUv = getPointUv(hoveredPoint.pointId, sketch.entities, sketch.solved);
              if (hUv && Math.hypot(hUv[0] - uv[0], hUv[1] - uv[1]) <= 0.2) {
                isJointHovered = true;
              }
            }
          }
          if (!warning && !isConHovered && !isConSelected && !isJointHovered) {
            continue;
          }
          if (uv) placeAtJoint(con, uv);
          continue;
        }

        if (con.kind === 'concentric') {
          const uv = getPointUv(con.refs[0], sketch.entities, sketch.solved);
          if (uv) placeAtJoint(con, uv);
          continue;
        }

        if (con.kind === 'midpoint') {
          const ptUv = getPointUv(con.refs[0], sketch.entities, sketch.solved);
          if (ptUv) {
            placeAtJoint(con, ptUv);
          } else if (con.refs[1]) {
            placeNextToCurve(con, con.refs[1]);
          }
          continue;
        }

        if (con.kind === 'pointOnCurve') {
          const ptUv = getPointUv(con.refs[0], sketch.entities, sketch.solved);
          if (ptUv) placeAtJoint(con, ptUv);
          continue;
        }

        if (con.kind === 'perpendicular') {
          const e0 = getLineEndpointsUv(con.refs[0], sketch.entities, sketch.solved);
          const e1 = getLineEndpointsUv(con.refs[1], sketch.entities, sketch.solved);
          if (e0 && e1) {
            // Check if the two lines meet at a shared corner
            const corners: Array<{ joint: [number, number]; other0: [number, number]; other1: [number, number] }> = [
              { joint: e0.a, other0: e0.b, other1: Math.hypot(e0.a[0] - e1.a[0], e0.a[1] - e1.a[1]) < Math.hypot(e0.a[0] - e1.b[0], e0.a[1] - e1.b[1]) ? e1.b : e1.a },
              { joint: e0.b, other0: e0.a, other1: Math.hypot(e0.b[0] - e1.a[0], e0.b[1] - e1.a[1]) < Math.hypot(e0.b[0] - e1.b[0], e0.b[1] - e1.b[1]) ? e1.b : e1.a },
            ];
            let sharedCorner: { joint: [number, number]; other0: [number, number]; other1: [number, number] } | null = null;
            for (const cand of corners) {
              const d1 = Math.hypot(cand.joint[0] - e1.a[0], cand.joint[1] - e1.a[1]);
              const d2 = Math.hypot(cand.joint[0] - e1.b[0], cand.joint[1] - e1.b[1]);
              if (Math.min(d1, d2) <= 0.35) {
                sharedCorner = cand;
                break;
              }
            }
            if (sharedCorner) {
              // Place inside the open corner between the two perpendicular segments
              const sJoint = projectUv(sharedCorner.joint);
              const s0 = projectUv(sharedCorner.other0);
              const s1 = projectUv(sharedCorner.other1);
              if (!sJoint.behind) {
                const v0x = s0.x - sJoint.x;
                const v0y = s0.y - sJoint.y;
                const l0 = Math.hypot(v0x, v0y) || 1;
                const v1x = s1.x - sJoint.x;
                const v1y = s1.y - sJoint.y;
                const l1 = Math.hypot(v1x, v1y) || 1;
                const bx = v0x / l0 + v1x / l1;
                const by = v0y / l0 + v1y / l1;
                const bLen = Math.hypot(bx, by) || 1;
                const jointKey = `${Math.round(sharedCorner.joint[0] * 10)}:${Math.round(sharedCorner.joint[1] * 10)}`;
                const slot = jointCounts.get(jointKey) ?? 0;
                jointCounts.set(jointKey, slot + 1);
                const dist = 20 + slot * 20;
                glyphOut.push({
                  key: `${sketch.id}:${con.id}`,
                  sketchId: sketch.id,
                  constraintId: con.id,
                  kind: con.kind,
                  x: sJoint.x + (bx / bLen) * dist,
                  y: sJoint.y + (by / bLen) * dist,
                  anchorX: sJoint.x,
                  anchorY: sJoint.y,
                  refs: con.refs,
                  inferred: con.inferred,
                  warning,
                });
                continue;
              }
            }
          }
          placeNextToCurve(con, con.refs[0]);
          continue;
        }

        if (con.kind === 'tangent') {
          // If the two curves share a touch point, place at that joint; else next to first curve
          const e0 = sketch.entities[con.refs[0]];
          const e1 = sketch.entities[con.refs[1]];
          let touchUv: [number, number] | null = null;
          const pts0: [number, number][] = [];
          const pts1: [number, number][] = [];
          if (e0?.kind === 'line') {
            const p1 = getPointUv(e0.p1, sketch.entities, sketch.solved);
            const p2 = getPointUv(e0.p2, sketch.entities, sketch.solved);
            if (p1) pts0.push(p1);
            if (p2) pts0.push(p2);
          } else if (e0?.kind === 'arc') {
            const p1 = getPointUv(e0.p1, sketch.entities, sketch.solved);
            const p2 = getPointUv(e0.p2, sketch.entities, sketch.solved);
            if (p1) pts0.push(p1);
            if (p2) pts0.push(p2);
          }
          if (e1?.kind === 'line') {
            const p1 = getPointUv(e1.p1, sketch.entities, sketch.solved);
            const p2 = getPointUv(e1.p2, sketch.entities, sketch.solved);
            if (p1) pts1.push(p1);
            if (p2) pts1.push(p2);
          } else if (e1?.kind === 'arc') {
            const p1 = getPointUv(e1.p1, sketch.entities, sketch.solved);
            const p2 = getPointUv(e1.p2, sketch.entities, sketch.solved);
            if (p1) pts1.push(p1);
            if (p2) pts1.push(p2);
          }
          for (const a of pts0) {
            for (const b of pts1) {
              if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 0.35) {
                touchUv = a;
                break;
              }
            }
            if (touchUv) break;
          }
          // Line-to-circle or arc-to-circle tangency: place badge at the actual tangent contact point on the circle.
          if (!touchUv) {
            const circleInfo = (ent: typeof e0): { center: [number, number]; radius: number } | null => {
              if (ent?.kind !== 'circle') return null;
              const center = getPointUv(ent.center, sketch.entities, sketch.solved);
              if (!center) return null;
              const solvedR = sketch.solved[ent.id]?.[2];
              const radius = typeof solvedR === 'number' && Number.isFinite(solvedR) ? solvedR : ent.radius;
              return radius > 1e-5 ? { center, radius } : null;
            };
            const c0 = circleInfo(e0);
            const c1 = circleInfo(e1);
            const lineTouchCircle = (
              pts: [number, number][],
              circ: { center: [number, number]; radius: number },
            ): [number, number] | null => {
              for (const p of pts) {
                if (Math.abs(Math.hypot(p[0] - circ.center[0], p[1] - circ.center[1]) - circ.radius) <= 0.35) {
                  return p;
                }
              }
              if (pts.length === 2) {
                const [p1, p2] = pts;
                const dx = p2[0] - p1[0];
                const dy = p2[1] - p1[1];
                const len2 = dx * dx + dy * dy;
                if (len2 > 1e-9) {
                  const t = Math.max(
                    0,
                    Math.min(1, ((circ.center[0] - p1[0]) * dx + (circ.center[1] - p1[1]) * dy) / len2),
                  );
                  const foot: [number, number] = [p1[0] + t * dx, p1[1] + t * dy];
                  if (Math.abs(Math.hypot(foot[0] - circ.center[0], foot[1] - circ.center[1]) - circ.radius) <= 0.35) {
                    return foot;
                  }
                }
              }
              return null;
            };
            if (c1 && pts0.length > 0) {
              touchUv = lineTouchCircle(pts0, c1);
            } else if (c0 && pts1.length > 0) {
              touchUv = lineTouchCircle(pts1, c0);
            } else if (c0 && c1) {
              const dx = c1.center[0] - c0.center[0];
              const dy = c1.center[1] - c0.center[1];
              const d = Math.hypot(dx, dy);
              if (d > 1e-6) {
                touchUv = [c0.center[0] + (dx / d) * c0.radius, c0.center[1] + (dy / d) * c0.radius];
              }
            }
          }
          if (touchUv) {
            placeAtJoint(con, touchUv);
          } else {
            placeNextToCurve(con, con.refs[0]);
          }
          continue;
        }

        // Remaining constraints: horizontal, vertical, parallel, collinear, equal, fix, symmetric
        const targetId = con.refs[0];
        const ptUv = getPointUv(targetId, sketch.entities, sketch.solved);
        if (ptUv && (!sketch.entities[targetId] || sketch.entities[targetId].kind === 'point')) {
          placeAtJoint(con, ptUv);
        } else if (targetId) {
          placeNextToCurve(con, targetId);
        }
      }

      const formatDimLabel = (kind: DimensionKind, exprStr: string): string => {
        try {
          if (kind === 'angle') {
            const num = parseFloat(exprStr);
            const rad = Number.isFinite(num) && exprStr.trim().endsWith('deg')
              ? (num * Math.PI) / 180
              : angleRadians({ expr: exprStr, unit: 'angle' }, ctx);
            const deg = Math.round(((rad * 180) / Math.PI) * 100) / 100;
            return `${deg}°`;
          }
          const rawMm = lengthMm({ expr: exprStr, unit: 'length' }, ctx);
          if (kind === 'radius') return `R ${formatLengthNumber(rawMm, displayUnit)}`;
          if (kind === 'diameter') return `⌀ ${formatLengthNumber(rawMm, displayUnit)}`;
          return formatLength(rawMm, displayUnit);
        } catch {
          return exprStr;
        }
      };

      // Compute placed dimension badge placements
      for (const dim of Object.values(sketch.dimensions)) {
        const isDriving = dim.driving !== false;
        const measuredExpr = !isDriving
          ? measureDimensionDefaultExpr(dim.kind, dim.refs, sketch)
          : dim.expr.expr;
        const effectiveExpr = isDriving ? dim.expr : { expr: measuredExpr, unit: dim.expr.unit };
        let valueLabel = measuredExpr;
        try {
          if (dim.kind === 'angle') {
            const rad = angleRadians(effectiveExpr, ctx);
            const deg = Math.round(((rad * 180) / Math.PI) * 100) / 100;
            valueLabel = `${deg}°`;
          } else {
            const rawMm = lengthMm(effectiveExpr, ctx);
            if (dim.kind === 'radius') valueLabel = `R ${formatLengthNumber(rawMm, displayUnit)}`;
            else if (dim.kind === 'diameter') valueLabel = `⌀ ${formatLengthNumber(rawMm, displayUnit)}`;
            else valueLabel = formatLength(rawMm, displayUnit);
          }
        } catch {
          valueLabel = measuredExpr;
        }
        const liveDim = liveDimIds.has(dim.id);
        if (liveDim) {
          const signed =
            dim.id === editingRelation?.dimension2Id && offsetMode === 'twoSides'
              ? parseLive(offsetDistance2)
              : parseLive(offsetDistance);
          valueLabel = formatLength(Math.abs(signed), displayUnit);
        } else if (!isDriving) {
          valueLabel = `(${valueLabel})`;
        }

        const overrideTextPos =
          draggingDim?.sketchId === sketch.id && draggingDim?.dimensionId === dim.id
            ? draggingDim.uv
            : dim.textPos;

        const placed = buildDimensionPlacement(
          liveDim ? geometrySketch : sketch,
          dim.id,
          dim.kind,
          dim.refs,
          liveDim ? undefined : overrideTextPos,
          dim.sense,
          valueLabel,
          measuredExpr,
          warning,
          false,
          projectUv,
          sketchLoopsUv,
        );
        if (placed) {
          placed.driving = isDriving;
          placed.isVariable = isDriving && isParametricExpr(dim.expr);
          dimOut.push(placed);
        }
      }

      // Compute live purple constraint preview glyphs while dragging an endpoint
      if (dragSession?.sketchId === sketch.id && dragSession.previewConstraints?.length) {
        dragSession.previewConstraints.forEach((pc, idx) => {
          const scr = projectUv(pc.uv);
          if (scr.behind) return;
          const jointKey = `${Math.round(pc.uv[0] * 10)}:${Math.round(pc.uv[1] * 10)}`;
          const slot = jointCounts.get(jointKey) ?? 0;
          jointCounts.set(jointKey, slot + 1);
          const rays = outgoingScreenRaysAtUv(pc.uv, sketch, projectUv);
          const { dir, dist } = pickJointOffsetDirection(rays, slot);
          glyphOut.push({
            key: `drag-preview:${sketch.id}:${pc.kind}:${idx}`,
            sketchId: sketch.id,
            constraintId: `__drag_preview_${idx}`,
            kind: pc.kind,
            x: scr.x + dir.x * dist,
            y: scr.y + dir.y * dist,
            anchorX: scr.x,
            anchorY: scr.y,
            refs: pc.refs,
            isDragPreview: true,
          });
        });
      }

      // Compute live Fusion-style dimension placement preview
      if (dimensionPreview && dimensionPreview.sketchId === sketch.id) {
        const previewLabel = formatDimLabel(dimensionPreview.kind, dimensionPreview.valueExpr);
        const previewPlaced = buildDimensionPlacement(
          sketch,
          '__preview__',
          dimensionPreview.kind,
          dimensionPreview.refs,
          dimensionPreview.cursorUv,
          dimensionPreview.sense,
          previewLabel,
          dimensionPreview.valueExpr,
          false,
          true,
          projectUv,
          sketchLoopsUv,
        );
        if (previewPlaced) dimOut.push(previewPlaced);
      }
    }

    return { glyphs: glyphOut, dimensions: dimOut, offsetMarks: offsetOut };
  }, [
    camStamp,
    camera,
    containerRef,
    document,
    loopsBySketch,
    visibleSketches,
    hidden,
    editingOffsetId,
    drawTool,
    activeSketchId,
    offsetDistance,
    offsetDistance2,
    offsetMode,
    dimensionPreview,
    draggingDim,
    dragSession,
    hoveredPoint,
    hoveredConstraint,
    selectedConstraints,
    displayUnit,
  ]);

  useLayoutEffect(() => {
    const next: OffsetScreenPair[] = [];
    for (const mark of offsetMarks) {
      if (mark.role !== 'parent') continue;
      const child = offsetMarks.find(
        (item) =>
          item.role === 'child' &&
          item.constraintId === mark.constraintId &&
          item.side === mark.side &&
          item.sketchId === mark.sketchId,
      );
      if (!child) continue;
      next.push({
        sketchId: mark.sketchId,
        constraintId: mark.constraintId,
        parent: { x: mark.x, y: mark.y },
        child: { x: child.x, y: child.y },
      });
    }
    setOffsetConstraintPairs(next);
  }, [offsetMarks]);

  useLayoutEffect(() => () => setOffsetConstraintPairs([]), []);

  const chamferSwapBadges = useMemo(() => {
    void camStamp;
    const isChamferSwap = drawTool === 'chamfer' && chamferMode === 'twoDistance';
    const isFilletSwap =
      drawTool === 'sketchFillet' &&
      (sketchFilletType === 'twoDistances' || sketchFilletContinuity === 'print');
    if (
      hidden ||
      !camera ||
      sketchMode !== 'draw' ||
      (!isChamferSwap && !isFilletSwap) ||
      !activeSketchId ||
      cornerPicks.length === 0
    ) {
      return [];
    }
    const active = visibleSketches.find((v) => v.sketch.id === activeSketchId);
    if (!active) return [];

    const el = containerRef.current;
    const width = el?.clientWidth || window.innerWidth || 1280;
    const height = el?.clientHeight || window.innerHeight || 800;
    const ctx = parameterContext(document);
    const d1 = parseSketchLength(chamferDist1, 0);
    const d2 = parseSketchLength(chamferDist2, 0);
    const preview = previewActiveCornerTool(
      active.sketch,
      editingCornerId,
      isFilletSwap ? 'sketchFillet' : 'chamfer',
      cornerPicks,
      parseSketchLength(sketchFilletRadius, 0),
      chamferMode,
      d1,
      d2,
      ctx,
      isFilletSwap
        ? {
            filletType: sketchFilletType,
            distance2: parseSketchLength(sketchFilletDist2, 0),
            continuity: sketchFilletContinuity,
            fullness: sketchFilletFullness,
            skew: sketchFilletSkew,
            printFlip: sketchFilletPrintFlip,
            printAngle: sketchFilletPrintAngle,
          }
        : undefined,
    );
    const badges = preview.cornerBadges ?? [];
    if (badges.length === 0) return [];

    const projectUv = (uv: [number, number]) => {
      const world = fromPlaneUv(uv, active.sketch.plane, active.sketch.placement);
      return toScreen(world, camera, width, height);
    };

    const out: Array<{
      index: number;
      x: number;
      y: number;
      swapped: boolean;
    }> = [];

    for (const b of badges) {
      const sV = projectUv(b.vertex);
      const sMid = projectUv(b.chamferMid);
      if (sV.behind || sMid.behind) continue;

      // Place badge slightly outside the sharp vertex along -bisector so it sits cleanly
      // right next to the chamfer node without covering the bevel line or drag arrows;
      // for very acute corners (< 60 deg), offset slightly inward past chamferMid.
      const sOutTip = projectUv([b.vertex[0] - b.bisector[0], b.vertex[1] - b.bisector[1]]);
      let dx = sOutTip.x - sV.x;
      let dy = sOutTip.y - sV.y;
      let len = Math.hypot(dx, dy);
      if (len < 1e-4) {
        dx = 1;
        dy = -1;
        len = Math.SQRT2;
      }
      dx /= len;
      dy /= len;

      const anchor = b.theta < Math.PI / 3 ? sMid : sV;
      const offsetPx = 18;
      const sign = b.theta < Math.PI / 3 ? -1 : 1;
      const cornerIdx = cornerPicks.indexOf(b.pick);
      out.push({
        index: cornerIdx >= 0 ? cornerIdx : b.index,
        x: anchor.x + dx * offsetPx * sign,
        y: anchor.y + dy * offsetPx * sign,
        swapped: b.swapped,
      });
    }
    return out;
  }, [
    camStamp,
    camera,
    containerRef,
    document,
    visibleSketches,
    hidden,
    sketchMode,
    drawTool,
    chamferMode,
    activeSketchId,
    cornerPicks,
    chamferDist1,
    chamferDist2,
    sketchFilletRadius,
    sketchFilletType,
    sketchFilletDist2,
    sketchFilletContinuity,
    sketchFilletFullness,
    sketchFilletSkew,
    sketchFilletPrintFlip,
    sketchFilletPrintAngle,
    editingCornerId,
  ]);

  const isPrimaryClaimPointer = (e: React.PointerEvent) =>
    e.button === 0 && !e.shiftKey && !e.altKey && e.pointerType !== 'touch';

  const startDimensionDrag = (e: React.PointerEvent, d: DimensionPlacement) => {
    if (!isPrimaryClaimPointer(e)) return;
    e.stopPropagation();
    if (!camera || !containerRef.current) return;
    const sketch = sketchById(document, d.sketchId);
    if (!sketch) return;

    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    let lastUv: [number, number] | null = null;
    const raycaster = new THREE.Raycaster();

    const projectPointerToSketch = (clientX: number, clientY: number): [number, number] | null => {
      const el = containerRef.current;
      if (!el || !camera) return null;
      const rect = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      setRaycasterFromCamera(raycaster, ndc, camera);
      const hit = rayPointOnPlane(raycaster, sketch.plane, sketch.placement);
      if (!hit) return null;
      return toPlaneUv(hit, sketch.plane, sketch.placement);
    };

    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 4) {
        moved = true;
      }
      if (!moved) return;
      const uv = projectPointerToSketch(ev.clientX, ev.clientY);
      if (!uv) return;
      lastUv = uv;
      setDraggingDim({ sketchId: d.sketchId, dimensionId: d.dimensionId, uv });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (moved) {
        suppressNextClickRef.current = true;
        setDraggingDim(null);
        if (lastUv) {
          const dim = sketch.dimensions[d.dimensionId];
          useDocumentStore.getState().dispatch({
            type: 'sketch.addDimension',
            version: 1,
            params: {
              sketch: d.sketchId,
              id: d.dimensionId,
              kind: d.kind,
              refs: d.refs,
              expr: d.rawExpr,
              driving: dim?.driving !== false,
              ...(dim?.sense ? { sense: dim.sense } : {}),
              textPos: lastUv,
            },
            meta: { source: 'ui', label: `Move ${DIMENSION_LABELS[d.kind]}` },
          });
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const commitDimensionEdit = (dim: DimensionPlacement) => {
    const trimmed = editValue.trim();
    setEditingDimension(null);
    if (!trimmed || trimmed === dim.rawExpr || dim.driving === false) return;
    const sketch = sketchById(document, dim.sketchId);
    const existing = sketch?.dimensions[dim.dimensionId];
    if (
      wouldDimensionOverconstrain(document, dim.sketchId, {
        id: dim.dimensionId,
        kind: dim.kind,
        refs: dim.refs,
        expr: trimmed,
        sense: existing?.sense,
        offset: existing?.offset,
      })
    ) {
      setOverconstrainedPrompt({
        sketchId: dim.sketchId,
        dimensionId: dim.dimensionId,
        kind: dim.kind,
        refs: dim.refs,
        expr: dim.rawExpr,
        sense: existing?.sense,
        textPos: existing?.textPos,
      });
      return;
    }
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: dim.sketchId,
        id: dim.dimensionId,
        kind: dim.kind,
        refs: dim.refs,
        expr: trimmed,
        driving: true,
      },
      meta: { source: 'ui', label: `Edit ${DIMENSION_LABELS[dim.kind]}` },
    });
  };

  const textActive = useTextSession((s) => s.active);
  const activeCursorTool = constraintTool
    ? constraintTool
    : textActive
      ? 'text'
      : sketchMode === 'draw' && drawTool
        ? drawTool
        : null;

  const cursorBadgeRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!activeCursorTool) return;
    const onMove = (ev: PointerEvent) => {
      const el = cursorBadgeRef.current;
      if (!el) return;
      const target = ev.target as Element | null;
      const overUi = Boolean(
        target?.closest?.('button, input, textarea, select, [role="menu"], [role="toolbar"], [role="dialog"], aside'),
      );
      if (overUi) {
        el.style.opacity = '0';
        return;
      }
      el.style.opacity = '1';
      el.style.transform = `translate3d(${ev.clientX + 14}px, ${ev.clientY + 14}px, 0)`;
    };
    const onLeave = () => {
      if (cursorBadgeRef.current) cursorBadgeRef.current.style.opacity = '0';
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('blur', onLeave);
    window.document.addEventListener('mouseleave', onLeave);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('blur', onLeave);
      window.document.removeEventListener('mouseleave', onLeave);
    };
  }, [activeCursorTool]);

  if (hidden && !activeCursorTool) return null;

  const toolLabel = constraintTool
    ? constraintTool in CONSTRAINT_LABELS
      ? tTool(`constraint.${constraintTool}`, (CONSTRAINT_LABELS as Record<string, string>)[constraintTool] ?? constraintTool)
      : constraintTool in DIMENSION_LABELS
        ? tTool(`dimension.${constraintTool}`, (DIMENSION_LABELS as Record<string, string>)[constraintTool] ?? constraintTool)
        : constraintTool
    : null;

  return (
    <div
      data-testid="constraint-glyph-layer"
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        zIndex: 18,
        overflow: 'hidden',
      }}
    >
      <style>{`@keyframes gcad-constraint-flash { 0%, 100% { opacity: 1; } 15%, 45%, 75% { opacity: 0.15; } 30%, 60%, 90% { opacity: 1; } }`}</style>
      {/* Floating tool icon next to mouse cursor when in dimension/constraint/trim/extend/offset/fillet/chamfer mode */}
      {activeCursorTool && (
        <div
          ref={cursorBadgeRef}
          data-testid="cursor-tool-badge"
          style={{
            position: 'fixed',
            left: 0,
            top: 0,
            opacity: 0,
            color:
              activeCursorTool === 'trim'
                ? '#f87171'
                : constraintTool
                  ? '#f3dca2'
                  : '#38bdf8',
            display: 'flex',
            alignItems: 'center',
            filter: 'drop-shadow(0 1px 3px rgba(0, 0, 0, 0.9))',
            pointerEvents: 'none',
            zIndex: 40,
            willChange: 'transform',
          }}
        >
          {activeCursorTool === 'line' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <line x1="3" y1="13" x2="13" y2="3" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
              <circle cx="3" cy="13" r="1.7" fill="currentColor" />
              <circle cx="13" cy="3" r="1.7" fill="currentColor" />
            </svg>
          ) : activeCursorTool === 'rectangle' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.5" y="3.5" width="11" height="9" rx="1" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <circle cx="2.5" cy="3.5" r="1.4" fill="currentColor" />
              <circle cx="13.5" cy="12.5" r="1.4" fill="currentColor" />
            </svg>
          ) : activeCursorTool === 'circle' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <circle cx="8" cy="8" r="1.4" fill="currentColor" />
            </svg>
          ) : activeCursorTool === 'arc' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.5 12 A6.5 6.5 0 0 1 13.5 12" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
              <circle cx="2.5" cy="12" r="1.4" fill="currentColor" />
              <circle cx="13.5" cy="12" r="1.4" fill="currentColor" />
              <circle cx="8" cy="5.5" r="1.3" fill="currentColor" />
            </svg>
          ) : activeCursorTool === 'ellipse' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <ellipse cx="8" cy="8" rx="6" ry="3.8" fill="none" stroke="currentColor" strokeWidth="1.6" />
              <circle cx="8" cy="8" r="1.3" fill="currentColor" />
            </svg>
          ) : activeCursorTool === 'spline' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.5 12.5 C4.5 3.5, 11.5 12.5, 13.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
              <circle cx="2.5" cy="12.5" r="1.4" fill="currentColor" />
              <circle cx="8" cy="8" r="1.4" fill="currentColor" />
              <circle cx="13.5" cy="3.5" r="1.4" fill="currentColor" />
            </svg>
          ) : activeCursorTool === 'polygon' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <polygon points="8,2.2 13,5.1 13,10.9 8,13.8 3,10.9 3,5.1" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinejoin="round" />
            </svg>
          ) : activeCursorTool === 'point' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 3.5v9M3.5 8h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              <circle cx="8" cy="8" r="2" fill="currentColor" />
            </svg>
          ) : activeCursorTool === 'text' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M3.2 13.2 L8 2.6 L12.8 13.2 M5.0 9.6 H11.0"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : activeCursorTool === 'mirror' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <line x1="8" y1="2" x2="8" y2="14" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 2" />
              <polygon points="2.5,4.5 6,8 2.5,11.5" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
              <polygon points="13.5,4.5 10,8 13.5,11.5" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
            </svg>
          ) : activeCursorTool === 'sketchMove' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 2v12M2 8h12M6 4l2-2 2 2M6 12l2 2 2-2M4 6l-2 2 2 2M12 6l2 2-2 2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : activeCursorTool === 'patternRect' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <rect x="9" y="2.5" width="4.5" height="4.5" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <rect x="2.5" y="9" width="4.5" height="4.5" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <rect x="9" y="9" width="4.5" height="4.5" rx="0.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          ) : activeCursorTool === 'patternCirc' ? (
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="3" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="12.5" cy="10.5" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="3.5" cy="10.5" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="8" cy="8" r="1.1" fill="currentColor" />
            </svg>
          ) : activeCursorTool === 'trim' ? (
            <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="4" cy="12" r="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <circle cx="12" cy="12" r="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <path d="M5.4 10.6 12.5 2.8M10.6 10.6 3.5 2.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          ) : activeCursorTool === 'extend' ? (
            <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M12.5 2.5v11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              <path d="M2.5 8h7.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              <path d="M7.5 5.5 10.5 8 7.5 10.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : activeCursorTool === 'offset' ? (
            <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.5 13.5 A11 11 0 0 1 13.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
              <path d="M6.5 13.5 A7 7 0 0 1 13.5 6.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.65" />
            </svg>
          ) : activeCursorTool === 'sketchFillet' ? (
            <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 13.5V9A6 6 0 0 1 9 3h4.5" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
              <path d="M3 7V3h4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.8 1.5" opacity="0.6" strokeLinecap="round" />
            </svg>
          ) : activeCursorTool === 'chamfer' ? (
            <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 13.5V7.5L7.5 3H13.5" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M3 6.5V3h3.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="1.8 1.5" opacity="0.6" strokeLinecap="round" />
            </svg>
          ) : (
            <ConstraintIcon kind={activeCursorTool} size={18} />
          )}
        </div>
      )}

      {/* Active constraint tool status pill */}
      {constraintTool && (
        <div
          data-testid="active-constraint-banner"
          style={{
            position: 'absolute',
            top: 62,
            left: '50%',
            transform: 'translateX(-50%)',
            padding: '6px 14px',
            borderRadius: 999,
            background: 'rgba(20, 22, 28, 0.92)',
            border: '1px solid rgba(243, 220, 162, 0.45)',
            color: '#f3dca2',
            fontSize: 12,
            fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, sans-serif',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            boxShadow: '0 6px 18px rgba(0, 0, 0, 0.4)',
            pointerEvents: 'auto',
          }}
        >
          <ConstraintIcon kind={constraintTool} size={15} />
          <span>
            <strong>{toolLabel}</strong>:{' '}
            {dimensionPreview
              ? 'click to place dimension (or click a 2nd line/point)'
              : 'pick sketch points or curves'}
            {constraintPicks.length > 0 ? ` (${constraintPicks.length} picked)` : ''}
          </span>
          <button
            type="button"
            aria-label={`Close ${toolLabel} tool`}
            title={`Close ${toolLabel} (Esc)`}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              useSketchStore.getState().cancel();
            }}
            style={{
              width: 22,
              height: 22,
              padding: 0,
              marginRight: -4,
              borderRadius: 999,
              border: '1px solid rgba(243, 220, 162, 0.35)',
              background: 'rgba(255, 255, 255, 0.06)',
              color: '#f3dca2',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
              <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
            </svg>
          </button>
        </div>
      )}

      {/* Subtle leader lines, extension guide lines, dimension lines, and arrowheads */}
      <svg
        width="100%"
        height="100%"
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          overflow: 'visible',
        }}
      >
        {glyphs.map((g) => {
          const ref = { sketchId: g.sketchId, constraintId: g.constraintId };
          const isHovered = sameConstraint(hoveredConstraint, ref);
          const isSelected = selectedConstraints.some((item) => sameConstraint(item, ref));
          if (!isHovered && !isSelected) return null;
          return (
            <line
              key={`leader:${g.key}`}
              x1={g.anchorX}
              y1={g.anchorY}
              x2={g.x}
              y2={g.y}
              stroke={cssVar(CONSTRAINT_HIGHLIGHT)}
              strokeWidth={1.2}
              strokeDasharray="2,2"
              opacity={0.85}
            />
          );
        })}
        {dimensions.map((d) => {
          const ref = { sketchId: d.sketchId, constraintId: d.dimensionId };
          const isHovered = !blockOverlayPick && !d.isPreview && sameConstraint(hoveredConstraint, ref);
          const isSelected = !d.isPreview && selectedConstraints.some((item) => sameConstraint(item, ref));
          const stroke = fullyConstrainedSketches.has(d.sketchId)
            ? cssVar('timeline-playhead')
            : d.isPreview || isSelected
              ? cssVar('accent')
              : isHovered
                ? cssVar('sketch-highlight')
                : d.driving === false
                  ? cssVar('text-muted')
                  : cssVar('sketch-dim');
          const lineOpacity = d.isPreview ? 0.9 : isSelected || isHovered ? 0.98 : 0.92;
          const extOpacity = d.isPreview ? 0.72 : isSelected ? 0.85 : isHovered ? 0.8 : 0.65;
          const centerHit = d.centerHit;
          const dimHitLines = centerHit
            ? d.dimLines.flatMap((seg) =>
                segmentsOutsideDisc(seg, centerHit.x, centerHit.y, CENTER_NODE_CLEAR_PX),
              )
            : d.dimLines;
          const pointerOnCenter = (e: { clientX: number; clientY: number }) =>
            eventOnCenterNode(e, centerHit, containerRef.current);

          const isDimDriven = d.driving === false;
          const onDimLineEnter = !d.isPreview && !blockOverlayPick
            ? () => useSelectionStore.getState().hoverConstraint(ref)
            : undefined;
          const onDimLineLeave = !d.isPreview
            ? () => {
                const cur = useSelectionStore.getState().hoveredConstraint;
                if (sameConstraint(cur, ref)) useSelectionStore.getState().hoverConstraint(null);
              }
            : undefined;
          const onDimLineClick = !d.isPreview && !blockOverlayPick
            ? (e: React.MouseEvent) => {
                e.stopPropagation();
                useSelectionStore.getState().clickConstraint(ref, e.shiftKey || e.ctrlKey || e.metaKey);
              }
            : undefined;
          const onDimLineDoubleClick =
            !d.isPreview && !isDimDriven && !blockOverlayPick
              ? (e: React.MouseEvent) => {
                  e.stopPropagation();
                  setEditingDimension({ sketchId: d.sketchId, dimensionId: d.dimensionId });
                }
              : undefined;

          return (
            <g key={`dim-leader:${d.key}`}>
              {d.extLines.map((seg, idx) => (
                <line
                  key={`ext:${idx}`}
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke={stroke}
                  strokeOpacity={extOpacity}
                  strokeWidth={1.4}
                />
              ))}
              {d.extArcPolyline && d.extArcPolyline.length >= 2 && (
                <polyline
                  fill="none"
                  stroke={stroke}
                  strokeOpacity={extOpacity}
                  strokeWidth={1.4}
                  points={d.extArcPolyline.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')}
                />
              )}
              {d.centerDot && (
                <circle
                  cx={d.centerDot.x}
                  cy={d.centerDot.y}
                  r={2.2}
                  fill={stroke}
                  fillOpacity={lineOpacity}
                />
              )}
              {d.dimLines.map((seg, idx) => (
                <line
                  key={`dim:${idx}`}
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke={stroke}
                  strokeOpacity={lineOpacity}
                  strokeWidth={1.7}
                />
              ))}
              {!d.isPreview &&
                dimHitLines.map((seg, idx) => (
                  <line
                    key={`dim-hit:${idx}`}
                    x1={seg.x1}
                    y1={seg.y1}
                    x2={seg.x2}
                    y2={seg.y2}
                    stroke="transparent"
                    strokeWidth={DIM_HIT_STROKE_PX}
                    style={{
                      pointerEvents: blockOverlayPick ? 'none' : 'stroke',
                      cursor: blockOverlayPick ? 'default' : 'pointer',
                    }}
                    onPointerDown={(e) => {
                      if (pointerOnCenter(e) || !isPrimaryClaimPointer(e)) return;
                      e.stopPropagation();
                    }}
                    onPointerUp={(e) => {
                      if (pointerOnCenter(e) || !isPrimaryClaimPointer(e)) return;
                      e.stopPropagation();
                    }}
                    onMouseEnter={onDimLineEnter}
                    onMouseLeave={onDimLineLeave}
                    onClick={(e) => {
                      if (pointerOnCenter(e)) return;
                      onDimLineClick?.(e);
                    }}
                    onDoubleClick={onDimLineDoubleClick}
                  />
                ))}
              {d.arcPolyline && d.arcPolyline.length >= 2 && (
                <>
                  <polyline
                    fill="none"
                    stroke={stroke}
                    strokeOpacity={lineOpacity}
                    strokeWidth={1.7}
                    points={d.arcPolyline.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')}
                  />
                  {!d.isPreview && (
                    <polyline
                      fill="none"
                      stroke="transparent"
                      strokeWidth={12}
                      style={{
                        pointerEvents: blockOverlayPick ? 'none' : 'stroke',
                        cursor: blockOverlayPick ? 'default' : 'pointer',
                      }}
                      points={d.arcPolyline.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')}
                      onPointerDown={(e) => {
                        if (isPrimaryClaimPointer(e)) e.stopPropagation();
                      }}
                      onPointerUp={(e) => {
                        if (isPrimaryClaimPointer(e)) e.stopPropagation();
                      }}
                      onMouseEnter={onDimLineEnter}
                      onMouseLeave={onDimLineLeave}
                      onClick={onDimLineClick}
                      onDoubleClick={onDimLineDoubleClick}
                    />
                  )}
                </>
              )}
              {d.arrows.map((ar, idx) => {
                const len = 7;
                const halfW = 2.6;
                const px = -ar.backY;
                const py = ar.backX;
                const p1x = ar.tipX + ar.backX * len + px * halfW;
                const p1y = ar.tipY + ar.backY * len + py * halfW;
                const p2x = ar.tipX + ar.backX * len - px * halfW;
                const p2y = ar.tipY + ar.backY * len - py * halfW;
                return (
                  <polygon
                    key={`arr:${idx}`}
                    points={`${ar.tipX.toFixed(1)},${ar.tipY.toFixed(1)} ${p1x.toFixed(1)},${p1y.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)}`}
                    fill={stroke}
                    fillOpacity={lineOpacity}
                  />
                );
              })}
            </g>
          );
        })}
      </svg>

      {/* Offset marks: one on the parent, one on the child, linked as the same constraint. */}
      <svg
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', overflow: 'visible', pointerEvents: 'none' }}
        aria-hidden="true"
      >
        {offsetMarks
          .filter((mark) => mark.role === 'parent')
          .map((parent) => {
            const child = offsetMarks.find(
              (mark) =>
                mark.role === 'child' &&
                mark.constraintId === parent.constraintId &&
                mark.side === parent.side &&
                mark.sketchId === parent.sketchId,
            );
            if (!child) return null;
            const ref = { sketchId: parent.sketchId, constraintId: parent.constraintId };
            const linked =
              selectedConstraints.some((item) => sameConstraint(item, ref)) ||
              (!blockOverlayPick && sameConstraint(hoveredConstraint, ref));
            const claim = (event: React.MouseEvent) => {
              event.stopPropagation();
              event.preventDefault();
              if (blockOverlayPick) return;
              const additive = event.shiftKey || event.ctrlKey || event.metaKey;
              if (!additive) useSelectionStore.getState().clearRegions();
              useSelectionStore.getState().clickConstraint(ref, additive);
            };
            return (
              <g key={`link:${parent.key}`}>
                <line
                  x1={parent.x}
                  y1={parent.y}
                  x2={child.x}
                  y2={child.y}
                  stroke={cssVar(linked ? CONSTRAINT_HIGHLIGHT : 'sketch-guide')}
                  strokeWidth={linked ? 2 : 1.4}
                  strokeDasharray="3 2"
                />
                <line
                  data-testid="offset-constraint-link"
                  x1={parent.x}
                  y1={parent.y}
                  x2={child.x}
                  y2={child.y}
                  stroke="transparent"
                  strokeWidth={16}
                  style={{ pointerEvents: blockOverlayPick ? 'none' : 'stroke', cursor: blockOverlayPick ? 'default' : 'pointer' }}
                  onPointerDown={(event) => {
                    if (isPrimaryClaimPointer(event)) event.stopPropagation();
                  }}
                  onPointerUp={(event) => {
                    if (isPrimaryClaimPointer(event)) event.stopPropagation();
                  }}
                  onClick={claim}
                  onMouseEnter={() => {
                    if (!blockOverlayPick) useSelectionStore.getState().hoverConstraint(ref);
                  }}
                  onMouseLeave={() => {
                    if (sameConstraint(useSelectionStore.getState().hoveredConstraint, ref)) {
                      useSelectionStore.getState().hoverConstraint(null);
                    }
                  }}
                />
              </g>
            );
          })}
      </svg>
      {offsetMarks.map((mark) => {
        const ref = { sketchId: mark.sketchId, constraintId: mark.constraintId };
        const isHovered = !blockOverlayPick && sameConstraint(hoveredConstraint, ref);
        const isSelected = selectedConstraints.some((item) => sameConstraint(item, ref));
        const tone: ThemeTokenId = isSelected || isHovered ? CONSTRAINT_HIGHLIGHT : 'sketch-guide';
        return (
          <button
            key={mark.key}
            type="button"
            data-testid="offset-constraint-mark"
            data-constraint-id={mark.constraintId}
            data-sketch-id={mark.sketchId}
            data-offset-role={mark.role}
            title="Offset constraint (Click to select, Delete to remove)"
            onPointerDown={(e) => {
              if (isPrimaryClaimPointer(e)) e.stopPropagation();
            }}
            onPointerUp={(e) => {
              if (isPrimaryClaimPointer(e)) e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              if (blockOverlayPick) return;
              const additive = e.shiftKey || e.ctrlKey || e.metaKey;
              if (!additive) useSelectionStore.getState().clearRegions();
              useSelectionStore.getState().clickConstraint(ref, additive);
            }}
            onMouseEnter={() => {
              if (!blockOverlayPick) useSelectionStore.getState().hoverConstraint(ref);
            }}
            onMouseLeave={() => {
              if (sameConstraint(useSelectionStore.getState().hoveredConstraint, ref)) {
                useSelectionStore.getState().hoverConstraint(null);
              }
            }}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              transform: `translate3d(${mark.x}px, ${mark.y}px, 0) translate(-50%, -50%)`,
              willChange: 'transform',
              width: 16,
              height: 16,
              padding: 0,
              ...floatingReadout(tone),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'auto',
              cursor: blockOverlayPick ? 'default' : 'pointer',
              zIndex: 20,
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <line x1="2.5" y1="4.5" x2="13.5" y2="4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              <line x1="2.5" y1="11.5" x2="13.5" y2="11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              <line x1="8" y1="5.4" x2="8" y2="10.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              <polyline points="6.4,6.8 8,5.2 9.6,6.8" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              <polyline points="6.4,9.2 8,10.8 9.6,9.2" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        );
      })}

      {/* Geometric Constraint Glyphs */}
      {glyphs.map((g) => {
        const ref = { sketchId: g.sketchId, constraintId: g.constraintId };
        const isHovered = !blockOverlayPick && !g.isDragPreview && sameConstraint(hoveredConstraint, ref);
        const isSelected = !g.isDragPreview && selectedConstraints.some((item) => sameConstraint(item, ref));
        const flashing =
          !g.isDragPreview &&
          constraintFlash?.sketchId === g.sketchId &&
          constraintFlash.constraintId === g.constraintId;
        const sketchLocked = fullyConstrainedSketches.has(g.sketchId);
        const tone: ThemeTokenId = g.isDragPreview
          ? CONSTRAINT_HIGHLIGHT
          : flashing
            ? 'sketch-highlight'
          : sketchLocked
            ? 'timeline-playhead'
            : isSelected || isHovered
              ? CONSTRAINT_HIGHLIGHT
              : 'sketch-guide';

        return (
          <button
            key={flashing ? `${g.key}:flash:${constraintFlash?.nonce}` : g.key}
            type="button"
            data-testid={g.isDragPreview ? `drag-preview-glyph-${g.kind}` : `constraint-glyph-${g.kind}`}
            data-constraint-id={g.constraintId}
            data-sketch-id={g.sketchId}
            data-flashing={flashing ? 'true' : undefined}
            title={
              g.isDragPreview
                ? t('constraint.tip.willAdd', { label: tTool(`constraint.${g.kind}`, CONSTRAINT_LABELS[g.kind]) })
                : flashing
                  ? t('constraint.tip.heldLine', { label: tTool(`constraint.${g.kind}`, CONSTRAINT_LABELS[g.kind]) })
                  : t('constraint.tip.selectDelete', { label: tTool(`constraint.${g.kind}`, CONSTRAINT_LABELS[g.kind]) })
            }
            onPointerDown={(e) => {
              if (isPrimaryClaimPointer(e)) e.stopPropagation();
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (g.isDragPreview || blockOverlayPick) return;
              useSelectionStore
                .getState()
                .clickConstraint(ref, e.shiftKey || e.ctrlKey || e.metaKey);
            }}
            onMouseEnter={() => {
              if (!g.isDragPreview && !blockOverlayPick) useSelectionStore.getState().hoverConstraint(ref);
            }}
            onMouseLeave={() => {
              if (!g.isDragPreview && sameConstraint(useSelectionStore.getState().hoveredConstraint, ref)) {
                useSelectionStore.getState().hoverConstraint(null);
              }
            }}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              transform: `translate3d(${g.x}px, ${g.y}px, 0) translate(-50%, -50%)`,
              willChange: 'transform',
              width: 20,
              height: 20,
              padding: 0,
              ...floatingReadout(tone),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: g.isDragPreview || blockOverlayPick ? 'default' : 'pointer',
              pointerEvents: g.isDragPreview || blockOverlayPick ? 'none' : 'auto',
              transition: flashing ? undefined : 'color 80ms ease',
              animation: flashing ? 'gcad-constraint-flash 1.5s ease-in-out' : undefined,
            }}
          >
            <ConstraintIcon kind={g.kind} size={13} />
          </button>
        );
      })}

      {/* Driving Dimension Badges */}
      {dimensions.map((d) => {
        const ref = { sketchId: d.sketchId, constraintId: d.dimensionId };
        const isHovered = !blockOverlayPick && sameConstraint(hoveredConstraint, ref);
        const isSelected = selectedConstraints.some((item) => sameConstraint(item, ref));
        const flashing =
          !d.isPreview &&
          constraintFlash?.sketchId === d.sketchId &&
          constraintFlash.constraintId === d.dimensionId;
        const isEditing =
          editingDimension?.sketchId === d.sketchId &&
          editingDimension?.dimensionId === d.dimensionId;

        return (
          <div
            key={flashing ? `${d.key}:flash:${constraintFlash?.nonce}` : d.key}
            data-testid={`dimension-badge-${d.kind}`}
            data-dimension-id={d.dimensionId}
            data-flashing={flashing ? 'true' : undefined}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              transform: `translate3d(${d.x}px, ${d.y}px, 0) translate(-50%, -50%)`,
              willChange: 'transform',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              lineHeight: 1,
              pointerEvents: isEditing && !d.isPreview ? 'auto' : d.isPreview || blockOverlayPick ? 'none' : 'auto',
              zIndex: isEditing ? 30 : 20,
            }}
          >
            {isEditing && !d.isPreview ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  commitDimensionEdit(d);
                }}
                style={{ margin: 0, display: 'flex', alignItems: 'center' }}
              >
                <VariableOfferInput
                  ref={inputRef}
                  autoFocus
                  value={editValue}
                  aria-label={`${DIMENSION_LABELS[d.kind]} expression`}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setEditValue(e.target.value)}
                  onPointerDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditingDimension(null);
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      commitDimensionEdit(d);
                    }
                  }}
                  onBlur={() => commitDimensionEdit(d)}
                  style={{
                    width: Math.max(44, Math.min(140, editValue.length * 8 + 18)),
                    padding: '2px 5px',
                    background: cssVar('surface-strong'),
                    color: cssVar('text'),
                    border: `1px solid ${cssVar('accent')}`,
                    borderRadius: 4,
                    outline: 'none',
                    textAlign: 'center',
                    fontSize: 12,
                    lineHeight: 1.2,
                    fontFamily: '"JetBrains Mono", monospace',
                    boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)',
                  }}
                />
              </form>
            ) : (
              <button
                type="button"
                title={
                  d.driving === false
                    ? t('dimension.tip.driven', {
                        label: tTool(`dimension.${d.kind}`, DIMENSION_LABELS[d.kind]),
                        value: d.label,
                      })
                    : t('dimension.tip.driving', {
                        label: tTool(`dimension.${d.kind}`, DIMENSION_LABELS[d.kind]),
                        expr: d.rawExpr,
                      })
                }
                onPointerDown={(e) => startDimensionDrag(e, d)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (blockOverlayPick) return;
                  if (suppressNextClickRef.current) {
                    suppressNextClickRef.current = false;
                    return;
                  }
                  useSelectionStore
                    .getState()
                    .clickConstraint(ref, e.shiftKey || e.ctrlKey || e.metaKey);
                }}
                onDoubleClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (blockOverlayPick || d.driving === false) return;
                  setEditingDimension({ sketchId: d.sketchId, dimensionId: d.dimensionId });
                }}
                onMouseEnter={() => {
                  if (!blockOverlayPick) useSelectionStore.getState().hoverConstraint(ref);
                }}
                onMouseLeave={() => {
                  if (sameConstraint(useSelectionStore.getState().hoveredConstraint, ref)) {
                    useSelectionStore.getState().hoverConstraint(null);
                  }
                }}
                style={{
                  padding: 0,
                  margin: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  lineHeight: 1,
                  ...floatingReadout(
                    flashing
                      ? 'sketch-highlight'
                      : fullyConstrainedSketches.has(d.sketchId)
                      ? 'timeline-playhead'
                      : isSelected
                        ? 'accent'
                        : isHovered
                          ? 'sketch-highlight'
                          : d.driving === false
                            ? 'text-muted'
                            : 'sketch-dim'
                  ),
                  animation: flashing ? 'gcad-constraint-flash 1.5s ease-in-out' : undefined,
                  fontSize: 11,
                  fontFamily: '"JetBrains Mono", monospace',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {d.isVariable && (
                  <span
                    data-testid="dimension-var-indicator"
                    style={{
                      fontSize: 9,
                      fontStyle: 'italic',
                      fontWeight: 700,
                      opacity: 0.85,
                      marginRight: 3,
                      color: cssVar('accent'),
                    }}
                  >
                    fx
                  </span>
                )}
                {d.label}
              </button>
            )}
          </div>
        );
      })}

      {/* Per-corner green Swap icon buttons for Two-Distance Chamfer */}
      {chamferSwapBadges.map((b) => (
        <button
          key={`chamfer-swap:${b.index}`}
          type="button"
          data-testid={`chamfer-swap-${b.index}`}
          aria-label={`Swap chamfer corner ${b.index + 1}`}
          title="Swap D1 / D2 for this corner"
          onPointerDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
          onMouseDown={(e) => {
            e.stopPropagation();
            e.preventDefault();
          }}
          onClick={(e) => {
            e.stopPropagation();
            e.currentTarget.blur();
            toggleCornerSwap(b.index);
          }}
          style={{
            position: 'absolute',
            left: b.x,
            top: b.y,
            transform: 'translate(-50%, -50%)',
            width: 20,
            height: 20,
            padding: 0,
            borderRadius: 999,
            border: '1px solid rgba(34, 197, 94, 0.85)',
            background: 'rgba(15, 23, 20, 0.9)',
            color: '#4ade80',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            pointerEvents: 'auto',
            outline: 'none',
            zIndex: 25,
            boxShadow: '0 2px 6px rgba(0, 0, 0, 0.45)',
          }}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 5.5h10M10.5 3 13 5.5 10.5 8" />
            <path d="M13 10.5H3M5.5 8 3 10.5 5.5 13" />
          </svg>
        </button>
      ))}

      {/* Fusion 360-style Over-constrained Dimension Prompt */}
      {overconstrainedPrompt && (
        <div
          role="dialog"
          aria-label="Over-constrained Sketch"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(8, 10, 14, 0.45)',
            pointerEvents: 'auto',
            zIndex: 90,
          }}
        >
          <div
            style={{
              width: 360,
              maxWidth: '90vw',
              padding: '16px 18px',
              borderRadius: 10,
              background: 'rgba(24, 26, 32, 0.98)',
              border: '1px solid rgba(245, 158, 11, 0.55)',
              boxShadow: '0 16px 40px rgba(0, 0, 0, 0.6)',
              color: '#ebe6df',
              fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, sans-serif',
            }}
          >
            <div style={{ fontSize: 14, fontWeight: 600, color: '#fbbf24', marginBottom: 6 }}>
              Over-constrained Sketch
            </div>
            <div style={{ fontSize: 12.5, lineHeight: 1.5, color: '#cbd5e1', marginBottom: 14 }}>
              Adding this dimension will over-constrain the sketch. Create a{' '}
              <strong>driven (reference)</strong> dimension instead?
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={cancelOverconstrainedPrompt}
                style={{
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: '1px solid rgba(255,255,255,0.16)',
                  background: 'transparent',
                  color: '#cbd5e1',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                autoFocus
                onClick={acceptDrivenDimension}
                style={{
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: '1px solid rgba(243, 220, 162, 0.65)',
                  background: 'rgba(243, 220, 162, 0.18)',
                  color: '#f3dca2',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Create Driven Dimension
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
