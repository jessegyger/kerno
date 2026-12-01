import * as THREE from 'three';
import { DocumentModel, FeatureNode } from '../core/document/types';
import { lengthMm, parameterContext, toExpression } from '../core/expressions/parameters';
import { EvalContext } from '../core/expressions/evaluator';
import { findSketch, lineUv, readSketch, SketchParams, solveSketchParams } from '../sketch/model';
import { PlaneId, SketchPlacement } from '../sketch/placement';
import { frameVectors } from '../viewport/planes';
import { PickedFace } from '../session/selection';
import { DragTarget, SolveResult } from '../sketch/solver';
import { ExtrudeSpan } from './span';

export interface ExtrudeSketchFaceBinding {
  kind: 'sketch-curve';
  featureId: string;
  sketchId: string;
  sketchFeature: FeatureNode;
  curveId: string;
  curveKind: 'line' | 'circle' | 'arc';
  plane: PlaneId;
  placement: SketchPlacement | null;
  /** Outward normal in sketch UV plane */
  normalUv: [number, number];
  dragTargets: { pointId: string; startX: number; startY: number }[];
  baseSketchParams: SketchParams;
  drivingDimensionId?: string;
  dimensionInitialValue?: number;
  dimensionSign?: number;
  circleInitialRadius?: number;
  circleRadialSign?: 1 | -1;
  extrudeDepth: number;
  extrudeSpan: ExtrudeSpan;
}

export interface ExtrudeCapFaceBinding {
  kind: 'cap';
  featureId: string;
  sketchId?: string;
  initialDistance: number;
  span: ExtrudeSpan;
}

export type ExtrudeFaceBinding = ExtrudeSketchFaceBinding | ExtrudeCapFaceBinding;

/**
 * Inspect a picked solid face and determine if it originated from an Extrude feature,
 * mapping it to either a sketch curve (for side faces) or an extrude depth (for cap faces).
 */
export function findFaceBinding(doc: DocumentModel, face: PickedFace): ExtrudeFaceBinding | null {
  // 1. Identify which feature produced this face
  const featureId = face.faceName ? face.faceName.split('/')[0] : '';
  let feature = doc.features.find((f) => f.id === featureId);
  if (!feature) {
    feature = doc.features.find(
      (f) =>
        f.type === 'solid.extrude' &&
        (f.params?.body === face.bodyId || f.outputs?.bodies?.includes(face.bodyId)),
    );
  }
  if (!feature || feature.type !== 'solid.extrude') return null;

  const profiles = (feature.params.profiles as any[]) ?? [];
  if (profiles.length === 0) return null; // Direct face pull or box

  const sketchId = profiles[0].sketch;
  const sketchFound = findSketch(doc, sketchId);
  if (!sketchFound) return null;
  const sketchFeature = sketchFound.feature;
  const sketch = readSketch(sketchFeature);
  if (!sketch) return null;
  const ctx = parameterContext(doc);
  const frame = frameVectors(sketch.plane, sketch.placement);

  const faceNormal = new THREE.Vector3(...face.normal).normalize();
  const dotWithAxis = faceNormal.dot(frame.normal);

  const span = (feature.params.span as ExtrudeSpan) || 'one';
  let extrudeDepth = 10;
  try {
    extrudeDepth = lengthMm(feature.params.distance as any, ctx);
  } catch {
    extrudeDepth = 10;
  }

  // Cap Face: Normal is parallel to the extrude axis
  if (Math.abs(dotWithAxis) > 0.8) {
    return {
      kind: 'cap',
      featureId: feature.id,
      sketchId: sketch.id,
      initialDistance: extrudeDepth,
      span,
    };
  }

  // Side Face: Normal is perpendicular to the extrude axis (in the sketch plane)
  const originVec = new THREE.Vector3(...face.origin);
  const u = originVec.clone().sub(frame.origin).dot(frame.x);
  const v = originVec.clone().sub(frame.origin).dot(frame.y);
  const pt2d: [number, number] = [u, v];

  const nu = faceNormal.dot(frame.x);
  const nv = faceNormal.dot(frame.y);
  const nLen = Math.hypot(nu, nv);
  if (nLen < 1e-4) return null;
  const n2d: [number, number] = [nu / nLen, nv / nLen];

  let best: {
    curveId: string;
    curveKind: 'line' | 'circle' | 'arc';
    normalUv: [number, number];
    dragTargets: { pointId: string; startX: number; startY: number }[];
    circleInitialRadius?: number;
    circleRadialSign?: 1 | -1;
  } | null = null;
  let bestScore = Infinity;

  // Check lines
  for (const line of sketch.lines) {
    try {
      const uv = lineUv(line, ctx);
      const ax = uv.start[0];
      const ay = uv.start[1];
      const bx = uv.end[0];
      const by = uv.end[1];
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const ux = dx / len;
      const uy = dy / len;

      const perp1 = [-uy, ux];
      const perp2 = [uy, -ux];
      const dot1 = n2d[0] * perp1[0] + n2d[1] * perp1[1];
      const dot2 = n2d[0] * perp2[0] + n2d[1] * perp2[1];
      const maxDot = Math.max(dot1, dot2);
      const chosenNormal: [number, number] = dot1 >= dot2 ? [-uy, ux] : [uy, -ux];

      if (maxDot > 0.6) {
        const t = (pt2d[0] - ax) * ux + (pt2d[1] - ay) * uy;
        const perpDist = Math.abs((pt2d[0] - ax) * (-uy) + (pt2d[1] - ay) * ux);
        if (perpDist < 5.0 && t >= -len * 0.5 && t <= len * 1.5) {
          const score = perpDist + (1 - maxDot) * 2;
          if (score < bestScore) {
            bestScore = score;
            best = {
              curveId: line.id,
              curveKind: 'line',
              normalUv: chosenNormal,
              dragTargets: [
                { pointId: `${line.id}_p1`, startX: ax, startY: ay },
                { pointId: `${line.id}_p2`, startX: bx, startY: by },
              ],
            };
          }
        }
      }
    } catch {
      // Ignore expression errors
    }
  }

  // Check circles
  for (const circle of sketch.circles) {
    try {
      const cx = circle.center[0];
      const cy = circle.center[1];
      const r = lengthMm(circle.radius, ctx);
      const dist = Math.hypot(pt2d[0] - cx, pt2d[1] - cy);
      if (Math.abs(dist - r) < 5.0) {
        const radialNormal: [number, number] = dist > 1e-6 ? [(pt2d[0] - cx) / dist, (pt2d[1] - cy) / dist] : [1, 0];
        const radialDot = n2d[0] * radialNormal[0] + n2d[1] * radialNormal[1];
        const dot = Math.abs(radialDot);
        if (dot > 0.6) {
          const score = Math.abs(dist - r) + (1 - dot) * 2;
          if (score < bestScore) {
            bestScore = score;
            best = {
              curveId: circle.id,
              curveKind: 'circle',
              normalUv: n2d,
              dragTargets: [],
              circleInitialRadius: r,
              circleRadialSign: radialDot >= 0 ? 1 : -1,
            };
          }
        }
      }
    } catch {
      // Ignore expression errors
    }
  }

  if (!best) return null;

  // Search for driving dimensions that control this line or distance to parallel lines
  let drivingDimensionId: string | undefined;
  let dimensionInitialValue: number | undefined;
  let dimensionSign = 1;

  if (best.curveKind === 'line') {
    const lineId = best.curveId;
    const thisLine = sketch.lines.find((l) => l.id === lineId);
    if (thisLine) {
      const uv1 = lineUv(thisLine, ctx);
      const dx1 = uv1.end[0] - uv1.start[0];
      const dy1 = uv1.end[1] - uv1.start[1];
      const len1 = Math.hypot(dx1, dy1);
      const c1: [number, number] = [(uv1.start[0] + uv1.end[0]) / 2, (uv1.start[1] + uv1.end[1]) / 2];

      // 1. Distance dimension between this line and a parallel line (e.g. opposite side of box)
      for (const dim of Object.values(sketch.dimensions ?? {})) {
        if (!dim.driving || !dim.refs.includes(lineId)) continue;
        if (dim.kind !== 'distance' && dim.kind !== 'horizontalDistance' && dim.kind !== 'verticalDistance') continue;
        const otherId = dim.refs.find((r) => r !== lineId);
        if (!otherId) continue;
        const otherLine = sketch.lines.find((l) => l.id === otherId);
        if (!otherLine) continue; // Skip non-lines (e.g. circles, points) so internal hole constraints are preserved!

        const uv2 = lineUv(otherLine, ctx);
        const dx2 = uv2.end[0] - uv2.start[0];
        const dy2 = uv2.end[1] - uv2.start[1];
        const len2 = Math.hypot(dx2, dy2);
        if (len1 > 1e-4 && len2 > 1e-4) {
          const dot = Math.abs((dx1 * dx2 + dy1 * dy2) / (len1 * len2));
          if (dot > 0.7) {
            drivingDimensionId = dim.id;
            try {
              dimensionInitialValue = lengthMm(dim.expr, ctx);
            } catch {
              dimensionInitialValue = undefined;
            }
            const c2: [number, number] = [(uv2.start[0] + uv2.end[0]) / 2, (uv2.start[1] + uv2.end[1]) / 2];
            const toOther = [c2[0] - c1[0], c2[1] - c1[1]];
            const dotNorm = toOther[0] * best.normalUv[0] + toOther[1] * best.normalUv[1];
            dimensionSign = dotNorm < 0 ? 1 : -1;
            break;
          }
        }
      }

      // 2. Length/axis-distance dimension on an adjacent perpendicular line
      if (!drivingDimensionId) {
        for (const dim of Object.values(sketch.dimensions ?? {})) {
          if (!dim.driving) continue;
          if (dim.kind !== 'distance' && dim.kind !== 'horizontalDistance' && dim.kind !== 'verticalDistance') continue;
          const adjLine =
            dim.refs.length === 1
              ? sketch.lines.find((l) => l.id === dim.refs[0])
              : dim.refs.length === 2
                ? sketch.lines.find(
                    (l) =>
                      (dim.refs.includes(`${l.id}_p1`) && dim.refs.includes(`${l.id}_p2`)),
                  )
                : undefined;
          if (!adjLine || adjLine.id === lineId) continue;
          const uva = lineUv(adjLine, ctx);
          const dxa = uva.end[0] - uva.start[0];
          const dya = uva.end[1] - uva.start[1];
          const lena = Math.hypot(dxa, dya);
          if (len1 > 1e-4 && lena > 1e-4) {
            const perpDot = Math.abs((dx1 * dxa + dy1 * dya) / (len1 * lena));
            if (perpDot < 0.3) {
              const touches =
                Math.hypot(uva.start[0] - uv1.start[0], uva.start[1] - uv1.start[1]) < 1 ||
                Math.hypot(uva.start[0] - uv1.end[0], uva.start[1] - uv1.end[1]) < 1 ||
                Math.hypot(uva.end[0] - uv1.start[0], uva.end[1] - uv1.start[1]) < 1 ||
                Math.hypot(uva.end[0] - uv1.end[0], uva.end[1] - uv1.end[1]) < 1;
              if (touches) {
                drivingDimensionId = dim.id;
                try {
                  dimensionInitialValue = lengthMm(dim.expr, ctx);
                } catch {
                  dimensionInitialValue = undefined;
                }
                const midAdj: [number, number] = [(uva.start[0] + uva.end[0]) / 2, (uva.start[1] + uva.end[1]) / 2];
                const toAdj = [midAdj[0] - c1[0], midAdj[1] - c1[1]];
                const dotNorm = toAdj[0] * best.normalUv[0] + toAdj[1] * best.normalUv[1];
                dimensionSign = dotNorm < 0 ? 1 : -1;
                break;
              }
            }
          }
        }
      }
    }
  } else if (best.curveKind === 'circle') {
    const circleId = best.curveId;
    const rSign = best.circleRadialSign ?? 1;
    for (const dim of Object.values(sketch.dimensions ?? {})) {
      if (!dim.driving || !dim.refs.includes(circleId)) continue;
      if (dim.kind === 'radius' || dim.kind === 'diameter') {
        drivingDimensionId = dim.id;
        try {
          dimensionInitialValue = lengthMm(dim.expr, ctx);
        } catch {
          dimensionInitialValue = undefined;
        }
        dimensionSign = (dim.kind === 'diameter' ? 2 : 1) * rSign;
        break;
      }
    }
  }

  return {
    kind: 'sketch-curve',
    featureId: feature.id,
    sketchId: sketch.id,
    sketchFeature,
    curveId: best.curveId,
    curveKind: best.curveKind,
    plane: sketch.plane,
    placement: sketch.placement,
    normalUv: best.normalUv,
    dragTargets: best.dragTargets,
    baseSketchParams: sketchFeature.params as unknown as SketchParams,
    drivingDimensionId,
    dimensionInitialValue,
    dimensionSign,
    ...(best.circleInitialRadius !== undefined ? { circleInitialRadius: best.circleInitialRadius } : {}),
    ...(best.circleRadialSign !== undefined ? { circleRadialSign: best.circleRadialSign } : {}),
    extrudeDepth,
    extrudeSpan: span,
  };
}

/**
 * Pulling a face that carries a midpoint drops that lock, so the face moves on
 * its own. The host of the midpoint is left alone. A face that is not the
 * locked point keeps the constraint.
 */
function releaseMidpointsOnDraggedPoints(params: SketchParams, dragPointIds: string[]): SketchParams {
  const constraints = params.constraints;
  if (!constraints || dragPointIds.length === 0) return params;
  const dragged = new Set(dragPointIds);
  const tied = new Set(dragged);
  for (const con of Object.values(constraints)) {
    if (con.kind !== 'coincident' || con.refs.length < 2) continue;
    const [a, b] = con.refs;
    if (dragged.has(a)) tied.add(b);
    if (dragged.has(b)) tied.add(a);
  }
  let removed = false;
  const next: NonNullable<SketchParams['constraints']> = {};
  for (const [id, con] of Object.entries(constraints)) {
    if (con.kind === 'midpoint' && con.refs.some((ref) => tied.has(ref))) {
      removed = true;
      continue;
    }
    next[id] = con;
  }
  return removed ? { ...params, constraints: next } : params;
}

/**
 * Solves the sketch parameters for a given face drag travel (in mm along the face normal).
 */
export function solveSketchForFaceDrag(
  binding: ExtrudeSketchFaceBinding,
  travel: number,
  ctx: EvalContext,
): { solvedParams: SketchParams; result: SolveResult } {
  const du = travel * binding.normalUv[0];
  const dv = travel * binding.normalUv[1];

  const dragTargets: DragTarget[] | undefined =
    binding.dragTargets.length > 0
      ? binding.dragTargets.map((t) => ({
          pointId: t.pointId,
          x: t.startX + du,
          y: t.startY + dv,
        }))
      : undefined;

  let updatedDimensions = binding.baseSketchParams.dimensions
    ? { ...binding.baseSketchParams.dimensions }
    : undefined;

  if (binding.drivingDimensionId && binding.dimensionInitialValue !== undefined && updatedDimensions) {
    const sign = binding.dimensionSign ?? 1;
    const newDist = Math.max(0.05, binding.dimensionInitialValue + sign * travel);
    const existing = updatedDimensions[binding.drivingDimensionId];
    if (existing) {
      updatedDimensions[binding.drivingDimensionId] = {
        ...existing,
        expr: toExpression(`${newDist.toFixed(4)} mm`, 'length'),
      };
    }
  }

  let updatedCircles = binding.baseSketchParams.circles;
  if (binding.curveKind === 'circle' && binding.circleInitialRadius !== undefined && updatedCircles) {
    const rSign = binding.circleRadialSign ?? 1;
    const nextR = Math.max(0.05, binding.circleInitialRadius + rSign * travel);
    updatedCircles = updatedCircles.map((c) =>
      c.id === binding.curveId ? { ...c, radius: toExpression(`${nextR.toFixed(4)} mm`, 'length') } : c,
    );
  }

  const inputParams: SketchParams = releaseMidpointsOnDraggedPoints(
    {
      ...binding.baseSketchParams,
      ...(updatedCircles ? { circles: updatedCircles } : {}),
      ...(updatedDimensions ? { dimensions: updatedDimensions } : {}),
    },
    (dragTargets ?? []).map((target) => target.pointId),
  );

  const { params: solvedParams, result } = solveSketchParams(inputParams, ctx, dragTargets);
  return { solvedParams, result };
}

/**
 * Solve one sketch for every side face being pulled.
 * Opposite sides that share a width dimension each add their travel, so both move.
 * One face uses the single-face solve unchanged.
 */
export function solveSketchForFaceDrags(
  bindings: ExtrudeSketchFaceBinding[],
  travel: number,
  ctx: EvalContext,
): { solvedParams: SketchParams; result: SolveResult } {
  if (bindings.length === 0) throw new Error('Face pull needs a sketch face.');
  if (bindings.length === 1) return solveSketchForFaceDrag(bindings[0], travel, ctx);
  const base = bindings[0].baseSketchParams;
  const dragTargets: DragTarget[] = [];
  for (const binding of bindings) {
    const du = travel * binding.normalUv[0];
    const dv = travel * binding.normalUv[1];
    for (const target of binding.dragTargets) {
      dragTargets.push({
        pointId: target.pointId,
        x: target.startX + du,
        y: target.startY + dv,
      });
    }
  }

  let updatedDimensions = base.dimensions ? { ...base.dimensions } : undefined;
  if (updatedDimensions) {
    const delta = new Map<string, { initial: number; delta: number }>();
    for (const binding of bindings) {
      if (!binding.drivingDimensionId || binding.dimensionInitialValue === undefined) continue;
      const sign = binding.dimensionSign ?? 1;
      const prev = delta.get(binding.drivingDimensionId);
      delta.set(binding.drivingDimensionId, {
        initial: prev?.initial ?? binding.dimensionInitialValue,
        delta: (prev?.delta ?? 0) + sign * travel,
      });
    }
    for (const [id, change] of delta) {
      const existing = updatedDimensions[id];
      if (!existing) continue;
      const newDist = Math.max(0.05, change.initial + change.delta);
      updatedDimensions[id] = {
        ...existing,
        expr: toExpression(`${newDist.toFixed(4)} mm`, 'length'),
      };
    }
  }

  let updatedCircles = base.circles;
  if (base.circles) {
    const radial = new Map<string, { initial: number; delta: number }>();
    for (const binding of bindings) {
      if (binding.curveKind !== 'circle' || binding.circleInitialRadius === undefined) continue;
      const sign = binding.circleRadialSign ?? 1;
      const prev = radial.get(binding.curveId);
      radial.set(binding.curveId, {
        initial: prev?.initial ?? binding.circleInitialRadius,
        delta: (prev?.delta ?? 0) + sign * travel,
      });
    }
    if (radial.size > 0) {
      updatedCircles = base.circles.map((circle) => {
        const change = radial.get(circle.id);
        if (!change) return circle;
        const nextR = Math.max(0.05, change.initial + change.delta);
        return { ...circle, radius: toExpression(`${nextR.toFixed(4)} mm`, 'length') };
      });
    }
  }

  const inputParams: SketchParams = releaseMidpointsOnDraggedPoints(
    {
      ...base,
      ...(updatedCircles ? { circles: updatedCircles } : {}),
      ...(updatedDimensions ? { dimensions: updatedDimensions } : {}),
    },
    dragTargets.map((target) => target.pointId),
  );
  const { params: solvedParams, result } = solveSketchParams(
    inputParams,
    ctx,
    dragTargets.length > 0 ? dragTargets : undefined,
  );
  return { solvedParams, result };
}

