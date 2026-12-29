import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { grabDragArrow, requestDragFocus, type DragInputId } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { rayPointOnPlane, toPlaneUv, worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import { resolveSketchCurves } from './cornerCurves';
import {
  findNodeTwoCurveCorner,
  previewChamferCorners,
  previewFilletCorners,
  resolveCornerCandidate,
  sameCornerPick,
  type ChamferMode,
  type CornerPick,
  type CornerPreviewResult,
  type SketchFilletOptions,
  type SketchToolArrowFrame,
} from './filletChamfer';
import type { ToolGestureHost, ToolPointer } from './gesture';
import { previewExpandedPicks, sketchForCornerTool } from './cornerRelation';
import type { EvalContext } from '../core/expressions/evaluator';
import { sketchById, type SketchParams, type SketchRecord } from './model';
import { formatSketchMm } from './snaps';
import { useSketchStore, type CornerHoverState } from './store';

interface CornerArrowDrag {
  tool: 'sketchFillet' | 'chamfer';
  inputId: 'sketch-fillet-radius' | 'sketch-fillet-d2' | 'sketch-chamfer-d1' | 'sketch-chamfer-d2';
  arrow: ExtrudeArrow;
  arrowId: number;
  origin: THREE.Vector3;
  axis: THREE.Vector3;
  x: number;
  y: number;
  startVal: number;
  scale: number;
  maxAllowed?: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

interface CornerSwipeState {
  tool: 'sketchFillet' | 'chamfer';
  startX: number;
  startY: number;
  lastUv: [number, number] | null;
  active: boolean;
  crossedCurveIds: string[];
  crossedUvById: Map<string, [number, number]>;
  swipedKeys: Set<string>;
}

let activeDrag: CornerArrowDrag | null = null;
let activeSwipe: CornerSwipeState | null = null;

function cornerSwipeKey(pick: CornerPick): string {
  const pair = pick.line1Id < pick.line2Id ? `${pick.line1Id}|${pick.line2Id}` : `${pick.line2Id}|${pick.line1Id}`;
  if (pick.anchorUv) {
    return `${pair}@${Math.round(pick.anchorUv[0] * 10)},${Math.round(pick.anchorUv[1] * 10)}`;
  }
  return pair;
}

function segmentsIntersect2D(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number],
  tol = 1e-4,
): [number, number] | null {
  const rX = b[0] - a[0];
  const rY = b[1] - a[1];
  const sX = d[0] - c[0];
  const sY = d[1] - c[1];
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) <= 1e-9) return null;
  const qpX = c[0] - a[0];
  const qpY = c[1] - a[1];
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  if (t >= -tol && t <= 1 + tol && u >= -tol && u <= 1 + tol) {
    return [a[0] + t * rX, a[1] + t * rY];
  }
  return null;
}

function sampleCurveSegments(
  curve: ReturnType<typeof resolveSketchCurves>[number],
): Array<[[number, number], [number, number]]> {
  if (curve.kind === 'line') {
    return [[curve.a, curve.b]];
  }
  if (curve.kind === 'arc') {
    const steps = 20;
    const sweep = curve.endAng - curve.startAng;
    const segs: Array<[[number, number], [number, number]]> = [];
    let prev: [number, number] | null = null;
    for (let i = 0; i <= steps; i++) {
      const ang = curve.startAng + (sweep * i) / steps;
      const pt: [number, number] = [
        curve.center[0] + Math.cos(ang) * curve.radius,
        curve.center[1] + Math.sin(ang) * curve.radius,
      ];
      if (prev) segs.push([prev, pt]);
      prev = pt;
    }
    return segs;
  }
  if (curve.kind === 'circle') {
    const steps = 32;
    const segs: Array<[[number, number], [number, number]]> = [];
    let prev: [number, number] | null = null;
    for (let i = 0; i <= steps; i++) {
      const ang = (Math.PI * 2 * i) / steps;
      const pt: [number, number] = [
        curve.center[0] + Math.cos(ang) * curve.radius,
        curve.center[1] + Math.sin(ang) * curve.radius,
      ];
      if (prev) segs.push([prev, pt]);
      prev = pt;
    }
    return segs;
  }
  const segs: Array<[[number, number], [number, number]]> = [];
  for (let i = 0; i < curve.poly.length - 1; i++) {
    segs.push([curve.poly[i], curve.poly[i + 1]]);
  }
  return segs;
}

/**
 * Finds corners "snipped" by a drag stroke from `aUv` to `bUv`:
 * 1) Directly swiping through a 2-curve corner vertex (within `nodeTolMm`).
 * 2) Swiping across both legs of a corner (accumulating crossed curves across the stroke).
 */
export function collectSwipedCorners(
  sketch: SketchRecord,
  aUv: [number, number],
  bUv: [number, number],
  ctx: EvalContext,
  nodeTolMm: number,
  crossedCurveIds: string[],
  crossedUvById: Map<string, [number, number]>,
  swipedKeys: Set<string>,
): CornerPick[] {
  const hits: CornerPick[] = [];
  const record = (pick: CornerPick) => {
    const key = cornerSwipeKey(pick);
    if (swipedKeys.has(key)) return;
    swipedKeys.add(key);
    hits.push(pick);
  };

  const curves = resolveSketchCurves(sketch, ctx, false);

  // 1. Swiping near/through a corner vertex node directly
  const checkedNodes: Array<[number, number]> = [];
  for (const c of curves) {
    const endpoints: Array<{ id: string | null; uv: [number, number] }> =
      c.kind === 'line' || c.kind === 'arc'
        ? [
            { id: c.p1Id, uv: c.a },
            { id: c.p2Id, uv: c.b },
          ]
        : c.kind === 'spline' && !c.closed && c.points.length >= 2
          ? [
              { id: c.ptIds[0] ?? null, uv: c.points[0] },
              { id: c.ptIds[c.ptIds.length - 1] ?? null, uv: c.points[c.points.length - 1] },
            ]
          : [];
    for (const ep of endpoints) {
      if (checkedNodes.some((p) => Math.hypot(p[0] - ep.uv[0], p[1] - ep.uv[1]) < 1e-3)) continue;
      checkedNodes.push(ep.uv);
      if (distPointToSeg2(ep.uv, aUv, bUv) <= nodeTolMm) {
        const corner = findNodeTwoCurveCorner(sketch, ep.id, ep.uv, ctx);
        if (corner) {
          record(corner);
          crossedCurveIds.length = 0;
          crossedUvById.clear();
        }
      }
    }
  }

  // 2. Cutting across two adjacent legs of a corner in one swipe
  for (const c of curves) {
    const segs = sampleCurveSegments(c);
    let crossPt: [number, number] | null = null;
    for (const [p0, p1] of segs) {
      crossPt = segmentsIntersect2D(aUv, bUv, p0, p1);
      if (crossPt) break;
    }
    if (!crossPt) continue;
    const prevId = crossedCurveIds.length > 0 ? crossedCurveIds[crossedCurveIds.length - 1] : null;
    if (prevId && prevId !== c.id) {
      const candidate = resolveCornerCandidate(sketch, prevId, c.id, ctx, crossedUvById.get(prevId), crossPt);
      if (candidate) {
        record(candidate);
        crossedCurveIds.length = 0;
        crossedUvById.clear();
        continue;
      }
    }
    crossedCurveIds.length = 0;
    crossedUvById.clear();
    crossedCurveIds.push(c.id);
    crossedUvById.set(c.id, crossPt);
  }

  return hits;
}

function screenAlong(origin: THREE.Vector3, axis: THREE.Vector3, host: ToolGestureHost) {
  const head = origin.clone().project(host.camera);
  const tip = origin.clone().add(axis).project(host.camera);
  let screenX = ((tip.x - head.x) * host.viewWidth) / 2;
  let screenY = (-(tip.y - head.y) * host.viewHeight) / 2;
  const screenLength = Math.hypot(screenX, screenY);
  if (screenLength > 6) {
    screenX /= screenLength;
    screenY /= screenLength;
  } else {
    screenX = 0;
    screenY = -1;
  }
  const wpp = worldUnitsPerPixel(
    host.camera,
    host.viewHeight,
    Math.max(host.camera.position.distanceTo(origin), 1),
  );
  return { screenX, screenY, wpp };
}

export function parseSketchLength(raw: string, fallback = 2): number {
  try {
    const val = lengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(val) ? val : fallback;
  } catch {
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }
}

function mergeCopyPreview(base: CornerPreviewResult, extra: CornerPreviewResult): CornerPreviewResult {
  return {
    ...base,
    shapes: [...base.shapes, ...extra.shapes.filter((shape) => !shape.invalid)],
    trimmedLines: { ...base.trimmedLines, ...extra.trimmedLines },
    trimmedCurves: { ...(base.trimmedCurves ?? {}), ...(extra.trimmedCurves ?? {}) },
  };
}

/**
 * Preview for the open fillet or chamfer tool.
 * The recipe corners are restored first, so Edit can see the corner the fillet ate.
 * The arrow stays on those corners. Pattern copies are drawn with the same size.
 */
export function previewActiveCornerTool(
  sketch: SketchRecord,
  editingId: string | null,
  tool: 'sketchFillet' | 'chamfer',
  picks: readonly CornerPick[],
  radiusMm: number,
  chamferMode: ChamferMode,
  distance1: number,
  distance2: number,
  ctx: EvalContext,
  filletOpts?: SketchFilletOptions,
): CornerPreviewResult {
  const toolSketch = sketchForCornerTool(sketch, editingId, ctx);
  const owned = [...picks];
  const base =
    tool === 'sketchFillet'
      ? previewFilletCorners(toolSketch, owned, radiusMm, ctx, filletOpts)
      : previewChamferCorners(toolSketch, owned, chamferMode, distance1, distance2, ctx);
  const expandedParams: SketchParams = {
    plane: toolSketch.plane,
    lines: toolSketch.lines,
    circles: toolSketch.circles,
    arcs: toolSketch.arcs,
    splines: toolSketch.splines,
    patterns: toolSketch.patterns,
  };
  const extraPicks = previewExpandedPicks(expandedParams, owned).filter(
    (pick) => !picks.some((owned) => sameCornerPick(owned, pick)),
  );
  if (extraPicks.length === 0) return base;
  const extra =
    tool === 'sketchFillet'
      ? previewFilletCorners(toolSketch, extraPicks, radiusMm, ctx, filletOpts)
      : previewChamferCorners(toolSketch, extraPicks, chamferMode, distance1, distance2, ctx);
  return mergeCopyPreview(base, extra);
}

export function currentCornerPreview(): CornerPreviewResult | null {
  const s = useSketchStore.getState();
  if (s.mode !== 'draw' || !s.sketchId) return null;
  if (s.tool !== 'sketchFillet' && s.tool !== 'chamfer') return null;
  const doc = useDocumentStore.getState().document;
  const raw = sketchById(doc, s.sketchId);
  if (!raw) return null;
  const ctx = parameterContext(doc);
  const filletOpts: SketchFilletOptions = {
    filletType: s.sketchFilletType,
    distance2: parseSketchLength(s.sketchFilletDist2, 0),
    continuity: s.sketchFilletContinuity,
    fullness: s.sketchFilletFullness,
    skew: s.sketchFilletSkew,
    printFlip: s.sketchFilletPrintFlip,
    printAngle: s.sketchFilletPrintAngle,
  };
  return previewActiveCornerTool(
    raw,
    s.editingCornerId,
    s.tool,
    s.cornerPicks,
    parseSketchLength(s.sketchFilletRadius, 0),
    s.chamferMode,
    parseSketchLength(s.chamferDist1, 0),
    parseSketchLength(s.chamferDist2, 0),
    ctx,
    filletOpts,
  );
}

function distPointToSeg2(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 <= 1e-10) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

function sameCornerHover(a: CornerHoverState, b: CornerHoverState): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'line' && b.kind === 'line') {
    return (
      a.lineId === b.lineId &&
      Boolean(a.chainCorner) === Boolean(b.chainCorner) &&
      Boolean(a.chainAlreadyPicked) === Boolean(b.chainAlreadyPicked) &&
      (!a.chainCorner || !b.chainCorner || sameCornerPick(a.chainCorner, b.chainCorner))
    );
  }
  if (a.kind === 'node' && b.kind === 'node') {
    return (
      sameCornerPick(a.corner, b.corner) &&
      a.alreadyPicked === b.alreadyPicked &&
      Math.hypot(a.pointUv[0] - b.pointUv[0], a.pointUv[1] - b.pointUv[1]) < 1e-4
    );
  }
  if (a.kind === 'corner' && b.kind === 'corner') {
    return (
      sameCornerPick(a.corner, b.corner) &&
      Math.hypot(a.pointUv[0] - b.pointUv[0], a.pointUv[1] - b.pointUv[1]) < 1e-4
    );
  }
  return false;
}

export function resolveCornerHover(event: ToolPointer, host: ToolGestureHost): CornerHoverState {
  const sketchState = useSketchStore.getState();
  if (!sketchState.plane || !sketchState.sketchId) return null;
  const doc = useDocumentStore.getState().document;
  const raw = sketchById(doc, sketchState.sketchId);
  if (!raw) return null;
  const ctx = parameterContext(doc);
  const sk = sketchForCornerTool(raw, sketchState.editingCornerId, ctx);

  const nodeHit = host.sketchNodeAt?.(event) ?? null;
  if (nodeHit && nodeHit.sketchId === sketchState.sketchId) {
    const corner = findNodeTwoCurveCorner(sk, nodeHit.pointId, nodeHit.uv, ctx);
    if (corner) {
      const alreadyPicked = sketchState.cornerPicks.some((c) => sameCornerPick(c, corner));
      return {
        kind: 'node',
        pointUv: nodeHit.uv,
        corner,
        alreadyPicked,
      };
    }
  }

  let ptrUv: [number, number] | undefined;
  if (host.raycaster) {
    const worldHit = rayPointOnPlane(host.raycaster, sketchState.plane, sketchState.placement);
    if (worldHit) ptrUv = toPlaneUv(worldHit, sketchState.plane, sketchState.placement);
  }

  // Hit-test existing preview fillet arcs / chamfer bevel lines so clicking them toggles them off directly.
  if (sketchState.cornerPicks.length > 0 && ptrUv && host.raycaster) {
    const worldHit = rayPointOnPlane(host.raycaster, sketchState.plane, sketchState.placement);
    if (worldHit) {
      const tolMm =
        worldUnitsPerPixel(
          host.camera,
          host.viewHeight,
          Math.max(host.camera.position.distanceTo(worldHit), 1),
        ) * 10;
      const preview = currentCornerPreview();
      if (preview) {
        let bestIdx = -1;
        let bestDist = tolMm;
        for (const shape of preview.shapes) {
          if (shape.cornerIndex == null) continue;
          if (shape.kind === 'line') {
            const d = distPointToSeg2(ptrUv, shape.a, shape.b);
            if (d <= bestDist) {
              bestDist = d;
              bestIdx = shape.cornerIndex;
            }
          } else {
            for (let k = 0; k < shape.points.length - 1; k += 1) {
              const d = distPointToSeg2(ptrUv, shape.points[k], shape.points[k + 1]);
              if (d <= bestDist) {
                bestDist = d;
                bestIdx = shape.cornerIndex;
              }
            }
          }
        }
        if (bestIdx >= 0 && sketchState.cornerPicks[bestIdx]) {
          return {
            kind: 'corner',
            pointUv: ptrUv,
            corner: sketchState.cornerPicks[bestIdx],
          };
        }
      }
    }
  }

  const curveHit = host.sketchCurveAt?.(event) ?? null;
  if (curveHit && curveHit.sketchId === sketchState.sketchId) {
    const id = curveHit.lineId;
    const ent = sk.entities[id];
    const curve =
      sk.lines.find((l) => l.id === id) ??
      sk.arcs.find((a) => a.id === id) ??
      sk.circles.find((c) => c.id === id) ??
      sk.splines.find((sp) => sp.id === id);
    if (curve && !curve.construction && !ent?.construction) {
      let chainCorner = undefined;
      let chainAlreadyPicked = false;
      if (sketchState.cornerActiveLineId && sketchState.cornerActiveLineId !== id) {
        const candidate = resolveCornerCandidate(
          sk,
          sketchState.cornerActiveLineId,
          id,
          ctx,
          sketchState.cornerActiveUv ?? undefined,
          ptrUv,
        );
        if (candidate) {
          if (sketchState.cornerPicks.some((c) => sameCornerPick(c, candidate))) {
            chainAlreadyPicked = true;
          } else {
            chainCorner = candidate;
          }
        }
      }
      return {
        kind: 'line',
        lineId: id,
        chainCorner,
        chainAlreadyPicked,
      };
    }
  }

  return null;
}

export function cornerToolPointerDown(
  expectedTool: 'sketchFillet' | 'chamfer',
  event: ToolPointer,
  host: ToolGestureHost,
): boolean {
  const s = useSketchStore.getState();
  if (s.mode !== 'draw' || s.tool !== expectedTool) return false;

  const arrows = host.sketchEditArrows ?? [];
  if (arrows.length > 0 && !event.shiftKey) {
    const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (hit) {
      const inputId: CornerArrowDrag['inputId'] =
        expectedTool === 'sketchFillet'
          ? hit.side === 2
            ? 'sketch-fillet-d2'
            : 'sketch-fillet-radius'
          : hit.side === 2
            ? 'sketch-chamfer-d2'
            : 'sketch-chamfer-d1';
      grabDragArrow(inputId as DragInputId & CornerArrowDrag['inputId']);
      const preview = currentCornerPreview();
      const frame: SketchToolArrowFrame | undefined =
        preview?.arrows.find((a) => a.id === hit.side) ?? preview?.arrows[0];
      const startVal =
        inputId === 'sketch-fillet-radius'
          ? parseSketchLength(s.sketchFilletRadius, 2)
          : inputId === 'sketch-fillet-d2'
            ? parseSketchLength(s.sketchFilletDist2, 4)
            : inputId === 'sketch-chamfer-d2'
              ? parseSketchLength(s.chamferDist2, 4)
              : parseSketchLength(s.chamferDist1, 2);
      const axis = hit.direction.clone().normalize();
      const screen = screenAlong(hit.origin, axis, host);
      activeDrag = {
        tool: expectedTool,
        inputId,
        arrow: hit,
        arrowId: hit.side,
        origin: hit.origin.clone(),
        axis,
        x: event.clientX,
        y: event.clientY,
        startVal: Math.max(0.1, startVal),
        scale: frame?.scale ?? 1,
        maxAllowed: frame?.maxAllowed ?? preview?.maxAllowed,
        grabAlong: dragDistance(host.raycaster.ray, hit.origin, axis, host.camera),
        screenX: screen.screenX,
        screenY: screen.screenY,
        wpp: screen.wpp,
      };
      return true;
    }
  }

  const hover = resolveCornerHover(event, host);
  let ptrUv: [number, number] | undefined;
  if (host.raycaster && s.plane) {
    const worldHit = rayPointOnPlane(host.raycaster, s.plane, s.placement);
    if (worldHit) ptrUv = toPlaneUv(worldHit, s.plane, s.placement);
  }
  const crossedCurveIds: string[] = [];
  const crossedUvById = new Map<string, [number, number]>();
  const swipedKeys = new Set<string>();

  if (hover?.kind === 'node' || hover?.kind === 'corner') {
    s.toggleNodeCorner(hover.corner);
    swipedKeys.add(cornerSwipeKey(hover.corner));
  } else if (hover?.kind === 'line') {
    const prevPicks = s.cornerPicks;
    s.clickCornerLine(hover.lineId, ptrUv);
    const nextPicks = useSketchStore.getState().cornerPicks;
    crossedCurveIds.push(hover.lineId);
    if (ptrUv) crossedUvById.set(hover.lineId, ptrUv);
    for (const p of nextPicks) {
      if (!prevPicks.some((old) => sameCornerPick(old, p))) {
        swipedKeys.add(cornerSwipeKey(p));
      }
    }
    for (const old of prevPicks) {
      if (!nextPicks.some((p) => sameCornerPick(old, p))) {
        swipedKeys.add(cornerSwipeKey(old));
      }
    }
  }

  activeSwipe = {
    tool: expectedTool,
    startX: event.clientX,
    startY: event.clientY,
    lastUv: ptrUv ?? null,
    active: false,
    crossedCurveIds,
    crossedUvById,
    swipedKeys,
  };
  return true;
}

export function cornerToolPointerMove(
  expectedTool: 'sketchFillet' | 'chamfer',
  event: ToolPointer,
  host: ToolGestureHost,
): boolean {
  const s = useSketchStore.getState();
  if (s.mode !== 'draw' || s.tool !== expectedTool) return false;

  if (activeDrag && activeDrag.tool === expectedTool) {
    const along = dragDistance(host.raycaster.ray, activeDrag.origin, activeDrag.axis, host.camera);
    const travel =
      along != null && activeDrag.grabAlong != null
        ? along - activeDrag.grabAlong
        : ((event.clientX - activeDrag.x) * activeDrag.screenX +
            (event.clientY - activeDrag.y) * activeDrag.screenY) *
          activeDrag.wpp;
    let nextVal = Math.max(0.2, activeDrag.startVal + travel * activeDrag.scale);
    if (activeDrag.maxAllowed && Number.isFinite(activeDrag.maxAllowed)) {
      nextVal = Math.min(Math.max(0.2, activeDrag.maxAllowed), nextVal);
    }
    requestDragFocus(activeDrag.inputId);
    activeDrag.arrow.travel = Math.max(0.01, nextVal / Math.max(0.25, activeDrag.scale));
    host.poseArrow?.(activeDrag.arrow);
    const formatted = formatSketchMm(nextVal);
    if (activeDrag.inputId === 'sketch-fillet-radius') {
      s.setSketchFilletRadius(formatted, 'drag');
    } else if (activeDrag.inputId === 'sketch-fillet-d2') {
      s.setSketchFilletDist2(formatted, 'drag');
    } else if (activeDrag.inputId === 'sketch-chamfer-d2') {
      s.setChamferDist2(formatted, 'drag');
    } else {
      s.setChamferDist1(formatted, 'drag');
    }
    return true;
  }

  if (activeSwipe && activeSwipe.tool === expectedTool) {
    if (!activeSwipe.active && Math.hypot(event.clientX - activeSwipe.startX, event.clientY - activeSwipe.startY) >= 5) {
      activeSwipe.active = true;
      if (s.cornerHover !== null) s.setCornerHover(null);
      if (s.cornerActiveLineId !== null) {
        useSketchStore.setState({ cornerActiveLineId: null, cornerActiveUv: null });
      }
    }
    if (activeSwipe.active && host.raycaster && s.plane && s.sketchId) {
      const worldHit = rayPointOnPlane(host.raycaster, s.plane, s.placement);
      if (worldHit) {
        const currUv = toPlaneUv(worldHit, s.plane, s.placement);
        const prevUv = activeSwipe.lastUv ?? currUv;
        const doc = useDocumentStore.getState().document;
        const raw = sketchById(doc, s.sketchId);
        if (raw) {
          const ctx = parameterContext(doc);
          const sk = sketchForCornerTool(raw, s.editingCornerId, ctx);
          const nodeTolMm =
            worldUnitsPerPixel(
              host.camera,
              host.viewHeight,
              Math.max(host.camera.position.distanceTo(worldHit), 1),
            ) * 10;
          const snipped = collectSwipedCorners(
            sk,
            prevUv,
            currUv,
            ctx,
            nodeTolMm,
            activeSwipe.crossedCurveIds,
            activeSwipe.crossedUvById,
            activeSwipe.swipedKeys,
          );
          for (const corner of snipped) {
            s.toggleNodeCorner(corner);
          }
        }
        activeSwipe.lastUv = currUv;
      }
      host.setCursor('crosshair');
      return true;
    }
    return true;
  }

  const arrows = host.sketchEditArrows ?? [];
  const arrow = arrows.length > 0 ? arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight) : null;
  host.markArrow(arrows, arrow);
  if (arrow) {
    host.setCursor('grab');
    if (s.cornerHover !== null) s.setCornerHover(null);
    return true;
  }

  const hovered = resolveCornerHover(event, host);
  if (!sameCornerHover(s.cornerHover, hovered)) {
    s.setCornerHover(hovered);
  }
  host.setCursor(hovered ? 'pointer' : 'default');
  return true;
}

export function cornerToolPointerUp(): void {
  activeDrag = null;
  activeSwipe = null;
}
