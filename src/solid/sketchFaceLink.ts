import * as THREE from 'three';
import { DocumentModel, FeatureNode } from '../core/document/types';
import { lengthMm, parameterContext, toExpression } from '../core/expressions/parameters';
import { EvalContext } from '../core/expressions/evaluator';
import { findSketch, lineUv, readSketch, SketchParams } from '../sketch/model';
import { solveAndRebuildSketch } from '../sketch/patternRelation';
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

function featureBelongsToBody(feature: FeatureNode, bodyId: string): boolean {
  if (!bodyId) return true;
  const paramBody = typeof feature.params?.body === 'string' ? feature.params.body : '';
  const outBodies = feature.outputs?.bodies ?? [];
  if (paramBody === bodyId || outBodies.includes(bodyId)) return true;
  if (paramBody || outBodies.length > 0) return false;
  return true;
}

function transformTouchesBody(feature: FeatureNode, bodyId: string): boolean {
  if (!bodyId) return false;
  if (feature.params?.body === bodyId) return true;
  const bodies = feature.params?.bodies;
  if (Array.isArray(bodies) && bodies.includes(bodyId)) return true;
  const targets = feature.params?.targetBodies;
  if (Array.isArray(targets) && targets.includes(bodyId)) return true;
  if (feature.outputs?.bodies?.includes(bodyId)) return true;
  return false;
}

function matchFaceToExtrude(
  doc: DocumentModel,
  feature: FeatureNode,
  face: PickedFace,
  requireGeometricMatch: boolean,
  strictPerpTol = false,
): { binding: ExtrudeFaceBinding; score: number } | null {
  if (feature.type !== 'solid.extrude' || feature.suppressed) return null;
  if (!featureBelongsToBody(feature, face.bodyId)) return null;

  // If a subsequent move/scale/mirror/split transformed this body after the extrude,
  // the originating sketch's 2D plane no longer aligns with this face — use tip-level Offset Face.
  const featIdx = doc.features.findIndex((f) => f.id === feature.id);
  const limit =
    doc.rollbackIndex !== null && doc.rollbackIndex !== undefined
      ? Math.min(doc.rollbackIndex, doc.features.length)
      : doc.features.length;
  if (featIdx < 0 || featIdx >= limit) return null;
  for (let i = featIdx + 1; i < limit; i += 1) {
    const later = doc.features[i];
    if (!later || later.suppressed) continue;
    if (
      (later.type === 'solid.move' ||
        later.type === 'solid.scale' ||
        later.type === 'solid.mirror' ||
        later.type === 'solid.splitBody') &&
      transformTouchesBody(later, face.bodyId)
    ) {
      return null;
    }
  }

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
  let extrudeDepth2 = 0;
  if (span === 'two') {
    try {
      extrudeDepth2 = lengthMm((feature.params.distance2 as any) ?? '0', ctx);
    } catch {
      extrudeDepth2 = 0;
    }
  }

  const originVec = new THREE.Vector3(...face.origin);
  const alongAxis = originVec.clone().sub(frame.origin).dot(frame.normal);

  // Cap Face: Normal is parallel to the extrude axis.
  // For a one-sided extrude, only the moving far cap (whose outward normal points in the
  // extrusion direction) is driven by the extrude's distance; the fixed sketch-plane cap
  // (e.g. spandrels left on a join extrude's start face) does not move when distance changes,
  // so Push/Pull on it must stay a direct face offset rather than editing the extrude.
  if (Math.abs(dotWithAxis) > 0.8) {
    if (span === 'one') {
      const op = typeof feature.params.operation === 'string' ? feature.params.operation : 'new';
      if (op === 'cut') return null;
      const isMovingNormal = extrudeDepth >= 0 ? dotWithAxis > 0 : dotWithAxis < 0;
      const fixedCapSuffix = extrudeDepth < 0 ? '.cap.end' : '.cap.start';
      if (!isMovingNormal || face.faceName.includes(fixedCapSuffix)) {
        return null;
      }
    }
    let capDist = 0;
    if (requireGeometricMatch) {
      // Only match when the picked face actually lies on this extrude's moving cap plane.
      if (Math.abs(dotWithAxis) < 0.98) return null;
      const expectedAlong =
        span === 'symmetric'
          ? (dotWithAxis > 0 ? 1 : -1) * Math.abs(extrudeDepth) * 0.5
          : span === 'two'
            ? dotWithAxis > 0
              ? extrudeDepth
              : -extrudeDepth2
            : extrudeDepth;
      capDist = Math.abs(alongAxis - expectedAlong);
      if (capDist > 0.25) return null;
    }
    return {
      binding: {
        kind: 'cap',
        featureId: feature.id,
        sketchId: sketch.id,
        initialDistance: extrudeDepth,
        span,
      },
      score: capDist,
    };
  }

  // Side Face: Normal is perpendicular to the extrude axis (in the sketch plane)
  if (requireGeometricMatch) {
    // Verify the face origin lies within this extrude's axial span (with tolerance).
    const minAlong =
      span === 'symmetric'
        ? -Math.abs(extrudeDepth) * 0.5
        : span === 'two'
          ? Math.min(extrudeDepth, -extrudeDepth2)
          : Math.min(0, extrudeDepth);
    const maxAlong =
      span === 'symmetric'
        ? Math.abs(extrudeDepth) * 0.5
        : span === 'two'
          ? Math.max(extrudeDepth, -extrudeDepth2)
          : Math.max(0, extrudeDepth);
    if (alongAxis < minAlong - 1.0 || alongAxis > maxAlong + 1.0) return null;
  }

  const u = originVec.clone().sub(frame.origin).dot(frame.x);
  const v = originVec.clone().sub(frame.origin).dot(frame.y);
  const pt2d: [number, number] = [u, v];

  const nu = faceNormal.dot(frame.x);
  const nv = faceNormal.dot(frame.y);
  const nLen = Math.hypot(nu, nv);
  if (nLen < 1e-4) return null;
  const n2d: [number, number] = [nu / nLen, nv / nLen];
  const maxPerpDist = strictPerpTol ? 0.5 : 5.0;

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
        if (perpDist < maxPerpDist && t >= -len * 0.5 && t <= len * 1.5) {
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
      if (Math.abs(dist - r) < maxPerpDist) {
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
    binding: {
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
    },
    score: bestScore,
  };
}

/**
 * Inspect a picked solid face and determine if it originated from an Extrude feature,
 * mapping it to either a sketch curve (for side faces) or an extrude depth (for cap faces).
 */
export function findFaceBinding(doc: DocumentModel, face: PickedFace): ExtrudeFaceBinding | null {
  const featureId = face.faceName ? face.faceName.split('/')[0] : '';
  const directFeature = featureId ? doc.features.find((f) => f.id === featureId) : undefined;

  if (directFeature) {
    // Faces imprinted from another body (e.g. a Boolean Combine tool body cut out of this body)
    // must NEVER bind back to the tool body's sketch or extrude.
    if (!featureBelongsToBody(directFeature, face.bodyId)) return null;
    if (directFeature.type === 'solid.extrude') {
      return matchFaceToExtrude(doc, directFeature, face, false)?.binding ?? null;
    }
    // If a fillet/chamfer renamed a surviving planar face (e.g. `feat_fillet/blend.1(round)` on a
    // planar cap), allow geometric fallback below; never bind actual curved blend faces.
    if (directFeature.type !== 'solid.fillet' && directFeature.type !== 'solid.chamfer') {
      return null;
    }
    const geomType = face.ref?.signature?.geomType;
    if (geomType && geomType !== 'plane') return null;
  }

  // Fallback geometric match across all extrudes on this body (newest first) for unnamed faces
  // (e.g. boolean pocket cut side walls) or surviving planar faces renamed by a fillet/chamfer.
  const limit =
    doc.rollbackIndex !== null && doc.rollbackIndex !== undefined
      ? Math.min(doc.rollbackIndex, doc.features.length)
      : doc.features.length;
  const strictPerpTol = Boolean(directFeature);
  let bestMatch: { binding: ExtrudeFaceBinding; score: number } | null = null;
  for (let i = limit - 1; i >= 0; i -= 1) {
    const candidate = doc.features[i];
    if (!candidate || candidate.suppressed || candidate.type !== 'solid.extrude') continue;
    const hit = matchFaceToExtrude(doc, candidate, face, true, strictPerpTol);
    if (hit && (!bestMatch || hit.score < bestMatch.score)) {
      bestMatch = hit;
    }
  }
  return bestMatch?.binding ?? null;
}

const TEMP_COINC_PREFIX = '__faceDrag_coinc_';

/**
 * Add temporary coincident constraints for curve endpoints that touch geometrically
 * in the base sketch (e.g. after Trim or imported/unconstrained loops) so dragging
 * a face via the 2D solver never tears a closed profile open.
 */
function withImplicitCoincidentConstraints(
  params: SketchParams,
  ctx: EvalContext,
): { params: SketchParams; tempIds: string[] } {
  const endpoints: { id: string; x: number; y: number }[] = [];
  const seen = new Set<string>();
  const entities = params.entities ?? {};

  const pushPoint = (id: string, fallback?: [number, number]) => {
    if (seen.has(id)) return;
    const ent = entities[id];
    if (ent && ent.kind === 'point' && Number.isFinite(ent.x) && Number.isFinite(ent.y)) {
      seen.add(id);
      endpoints.push({ id, x: ent.x, y: ent.y });
      return;
    }
    if (fallback && Number.isFinite(fallback[0]) && Number.isFinite(fallback[1])) {
      seen.add(id);
      endpoints.push({ id, x: fallback[0], y: fallback[1] });
    }
  };

  for (const line of params.lines ?? []) {
    let uv: { start: [number, number]; end: [number, number] } | null = null;
    try {
      uv = lineUv(line, ctx);
    } catch {
      uv = null;
    }
    pushPoint(line.p1 ?? `${line.id}_p1`, uv?.start);
    pushPoint(line.p2 ?? `${line.id}_p2`, uv?.end);
  }
  for (const arc of params.arcs ?? []) {
    pushPoint(`${arc.id}_p1`);
    pushPoint(`${arc.id}_p2`);
  }

  if (endpoints.length < 2) return { params, tempIds: [] };

  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let cur = x;
    while (parent.has(cur) && parent.get(cur) !== cur) {
      cur = parent.get(cur)!;
    }
    let walk = x;
    while (parent.has(walk) && parent.get(walk) !== cur) {
      const next = parent.get(walk)!;
      parent.set(walk, cur);
      walk = next;
    }
    return cur;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  const existingConstraints = params.constraints ?? {};
  for (const con of Object.values(existingConstraints)) {
    if (con.kind !== 'coincident' || con.refs.length < 2) continue;
    union(con.refs[0], con.refs[1]);
  }

  const tempIds: string[] = [];
  let nextConstraints: NonNullable<SketchParams['constraints']> | null = null;
  const tol = 1e-3;

  for (let i = 0; i < endpoints.length; i += 1) {
    const a = endpoints[i];
    for (let j = i + 1; j < endpoints.length; j += 1) {
      const b = endpoints[j];
      if (Math.hypot(a.x - b.x, a.y - b.y) > tol) continue;
      if (find(a.id) === find(b.id)) continue;
      union(a.id, b.id);
      if (!nextConstraints) nextConstraints = { ...existingConstraints };
      const id = `${TEMP_COINC_PREFIX}${tempIds.length}`;
      tempIds.push(id);
      nextConstraints[id] = {
        id,
        kind: 'coincident',
        refs: [a.id, b.id],
        inferred: true,
      };
    }
  }

  if (!nextConstraints || tempIds.length === 0) return { params, tempIds: [] };
  return { params: { ...params, constraints: nextConstraints }, tempIds };
}

function stripTempConstraints(params: SketchParams, tempIds: string[]): SketchParams {
  if (tempIds.length === 0 || !params.constraints) return params;
  const drop = new Set(tempIds);
  const next: NonNullable<SketchParams['constraints']> = {};
  for (const [id, con] of Object.entries(params.constraints)) {
    if (!drop.has(id)) next[id] = con;
  }
  return { ...params, constraints: next };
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

export interface SolveSketchFaceDragOptions {
  /**
   * When true (`Constrained` mode), dragging updates any driving dimension on the curve.
   * When false (`Auto` mode), dimensions are held fixed so locked edges auto-break-away.
   */
  allowDimensionEdit?: boolean;
  /**
   * When true (default), endpoints slide along adjacent slanted sketch walls so free angled
   * walls (like a 45° K arm) extend along their direction instead of tilting/shearing.
   */
  slideAlongAdjacent?: boolean;
}

/**
 * Compute drag targets for a dragged sketch line's endpoints.
 * If an endpoint meets an adjacent non-collinear line in the sketch, slide that endpoint along
 * the adjacent line so slanted walls extend along their existing angle while still letting the
 * constraint solver enforce all sketch constraints (collinear, equal, parallel, angle, etc.).
 */
function computeLineDragTargets(
  binding: ExtrudeSketchFaceBinding,
  travel: number,
  ctx: EvalContext,
  slideAlongAdjacent: boolean,
): DragTarget[] | undefined {
  if (binding.dragTargets.length === 0) return undefined;
  const du = travel * binding.normalUv[0];
  const dv = travel * binding.normalUv[1];
  if (!slideAlongAdjacent || binding.curveKind !== 'line') {
    return binding.dragTargets.map((t) => ({
      pointId: t.pointId,
      x: t.startX + du,
      y: t.startY + dv,
    }));
  }

  const lines = binding.baseSketchParams.lines ?? [];
  // Collect the dragged line plus any lines transitively constrained `collinear` to it
  // OR geometrically collinear and touching end-to-end (e.g. 2+ back-to-back lines that
  // extruded into one merged flat wall), so all collinear segments move together as one wall.
  const collinearGroup = new Set<string>([binding.curveId]);
  const constraints = Object.values(binding.baseSketchParams.constraints ?? {});
  const resolvedLineUvs = new Map<string, { start: [number, number]; end: [number, number] }>();
  for (const l of lines) {
    try {
      resolvedLineUvs.set(l.id, lineUv(l, ctx));
    } catch {
      // Ignore unresolvable lines
    }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const con of constraints) {
      if (con.kind !== 'collinear' || con.refs.length < 2) continue;
      const [a, b] = con.refs;
      if (collinearGroup.has(a) && !collinearGroup.has(b)) {
        collinearGroup.add(b);
        grew = true;
      } else if (collinearGroup.has(b) && !collinearGroup.has(a)) {
        collinearGroup.add(a);
        grew = true;
      }
    }
    for (const memberId of [...collinearGroup]) {
      const mUv = resolvedLineUvs.get(memberId);
      if (!mUv) continue;
      const mdx = mUv.end[0] - mUv.start[0];
      const mdy = mUv.end[1] - mUv.start[1];
      const mLen = Math.hypot(mdx, mdy);
      if (mLen < 1e-6) continue;
      for (const [otherId, oUv] of resolvedLineUvs) {
        if (collinearGroup.has(otherId)) continue;
        const odx = oUv.end[0] - oUv.start[0];
        const ody = oUv.end[1] - oUv.start[1];
        const oLen = Math.hypot(odx, ody);
        if (oLen < 1e-6) continue;
        const align = Math.abs((mdx * odx + mdy * ody) / (mLen * oLen));
        if (align < 1 - 1e-4) continue;
        const touches =
          Math.hypot(mUv.start[0] - oUv.start[0], mUv.start[1] - oUv.start[1]) <= 1e-3 ||
          Math.hypot(mUv.start[0] - oUv.end[0], mUv.start[1] - oUv.end[1]) <= 1e-3 ||
          Math.hypot(mUv.end[0] - oUv.start[0], mUv.end[1] - oUv.start[1]) <= 1e-3 ||
          Math.hypot(mUv.end[0] - oUv.end[0], mUv.end[1] - oUv.end[1]) <= 1e-3;
        if (touches) {
          collinearGroup.add(otherId);
          grew = true;
        }
      }
    }
  }

  const lineEndpoints: { id: string; start: [number, number]; end: [number, number] }[] = [];
  const allTargets: { pointId: string; startX: number; startY: number }[] = [...binding.dragTargets];
  const seenPointIds = new Set(allTargets.map((t) => t.pointId));
  for (const l of lines) {
    try {
      const uv = lineUv(l, ctx);
      if (collinearGroup.has(l.id)) {
        if (l.id !== binding.curveId) {
          if (!seenPointIds.has(`${l.id}_p1`)) {
            seenPointIds.add(`${l.id}_p1`);
            allTargets.push({ pointId: `${l.id}_p1`, startX: uv.start[0], startY: uv.start[1] });
          }
          if (!seenPointIds.has(`${l.id}_p2`)) {
            seenPointIds.add(`${l.id}_p2`);
            allTargets.push({ pointId: `${l.id}_p2`, startX: uv.end[0], startY: uv.end[1] });
          }
        }
        continue;
      }
      lineEndpoints.push({ id: l.id, start: uv.start, end: uv.end });
    } catch {
      // Ignore unresolvable lines
    }
  }

  const dirConstrainedLines = new Set<string>();
  for (const con of constraints) {
    if (con.kind === 'parallel' || con.kind === 'perpendicular' || con.kind === 'horizontal' || con.kind === 'vertical') {
      for (const r of con.refs) dirConstrainedLines.add(r);
    }
  }
  for (const dim of Object.values(binding.baseSketchParams.dimensions ?? {})) {
    if (dim.driving !== false && dim.kind === 'angle') {
      for (const r of dim.refs) dirConstrainedLines.add(r);
    }
  }

  const [nx, ny] = binding.normalUv;
  const isAxisAligned = Math.abs(nx) > 0.99 || Math.abs(ny) > 0.99;
  const isCurveDirConstrained = dirConstrainedLines.has(binding.curveId);

  const computed = allTargets.map((t) => {
    let bestDir: [number, number] | null = null;
    let bestAdjId: string | null = null;
    let bestDist = 0.5;
    for (const other of lineEndpoints) {
      const dStart = Math.hypot(other.start[0] - t.startX, other.start[1] - t.startY);
      const dEnd = Math.hypot(other.end[0] - t.startX, other.end[1] - t.startY);
      let vx = 0;
      let vy = 0;
      let matchDist = Infinity;
      if (dStart < bestDist && dStart <= dEnd) {
        vx = other.end[0] - other.start[0];
        vy = other.end[1] - other.start[1];
        matchDist = dStart;
      } else if (dEnd < bestDist) {
        vx = other.start[0] - other.end[0];
        vy = other.start[1] - other.end[1];
        matchDist = dEnd;
      }
      if (matchDist < bestDist) {
        const len = Math.hypot(vx, vy);
        if (len > 1e-5) {
          const dx = vx / len;
          const dy = vy / len;
          const denom = dx * nx + dy * ny;
          if (Math.abs(denom) > 0.15) {
            bestDist = matchDist;
            bestDir = [dx, dy];
            bestAdjId = other.id;
          }
        }
      }
    }
    if (bestDir) {
      const denom = bestDir[0] * nx + bestDir[1] * ny;
      const step = travel / denom;
      // When the pulled face is axis-aligned and meets a direction-constrained diagonal wall,
      // lock only the normal axis so the constraint solver slides smoothly without fighting
      // over-constrained tangent coordinates. Unconstrained diagonals keep full XY sliding.
      const isNonOrtho = Math.abs(Math.abs(denom) - 1) > 0.05;
      const adjConstrained = bestAdjId !== null && dirConstrainedLines.has(bestAdjId);
      const lockAxes: 'x' | 'y' | undefined =
        isNonOrtho && adjConstrained && Math.abs(nx) > 0.99
          ? 'x'
          : isNonOrtho && adjConstrained && Math.abs(ny) > 0.99
            ? 'y'
            : undefined;
      return {
        target: {
          pointId: t.pointId,
          x: t.startX + step * bestDir[0],
          y: t.startY + step * bestDir[1],
          ...(lockAxes ? { lockAxes } : {}),
        },
        hasSlide: true,
        adjConstrained,
      };
    }
    return {
      target: {
        pointId: t.pointId,
        x: t.startX + du,
        y: t.startY + dv,
      },
      hasSlide: false,
      adjConstrained: false,
    };
  });

  // A direction-constrained diagonal line (e.g. parallel/angled leg of a K) has only 1
  // translational DOF perpendicular to itself. Locking BOTH endpoints over-constrains the
  // solver with redundant equations and causes frame-to-frame vibration; driving a SINGLE
  // endpoint along its adjacent slide wall moves the whole diagonal 1:1 smoothly (matching
  // 2D sketch line dragging in store.ts).
  if (!isAxisAligned && isCurveDirConstrained && computed.length >= 2) {
    const preferred =
      computed.find((c) => c.hasSlide && c.adjConstrained) ??
      computed.find((c) => c.hasSlide) ??
      computed[0];
    return [preferred.target];
  }

  return computed.map((c) => c.target);
}

/**
 * Solves the sketch parameters for a given face drag travel (in mm along the face normal).
 */
export function solveSketchForFaceDrag(
  binding: ExtrudeSketchFaceBinding,
  travel: number,
  ctx: EvalContext,
  options?: SolveSketchFaceDragOptions,
): { solvedParams: SketchParams; result: SolveResult } {
  const allowDimensionEdit = options?.allowDimensionEdit ?? true;
  const slideAlongAdjacent = options?.slideAlongAdjacent ?? true;
  const dragTargets = computeLineDragTargets(binding, travel, ctx, slideAlongAdjacent);

  let updatedDimensions = binding.baseSketchParams.dimensions
    ? { ...binding.baseSketchParams.dimensions }
    : undefined;

  if (allowDimensionEdit && binding.drivingDimensionId && binding.dimensionInitialValue !== undefined && updatedDimensions) {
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
  if (
    binding.curveKind === 'circle' &&
    binding.circleInitialRadius !== undefined &&
    updatedCircles &&
    (allowDimensionEdit || !binding.drivingDimensionId)
  ) {
    const rSign = binding.circleRadialSign ?? 1;
    const nextR = Math.max(0.05, binding.circleInitialRadius + rSign * travel);
    updatedCircles = updatedCircles.map((c) =>
      c.id === binding.curveId ? { ...c, radius: toExpression(`${nextR.toFixed(4)} mm`, 'length') } : c,
    );
  }

  const withImplicit = withImplicitCoincidentConstraints(
    {
      ...binding.baseSketchParams,
      ...(updatedCircles ? { circles: updatedCircles } : {}),
      ...(updatedDimensions ? { dimensions: updatedDimensions } : {}),
    },
    ctx,
  );
  const inputParams: SketchParams = releaseMidpointsOnDraggedPoints(
    withImplicit.params,
    (dragTargets ?? []).map((target) => target.pointId),
  );

  const { params: solvedRaw, result } = solveAndRebuildSketch(
    binding.sketchFeature,
    inputParams,
    ctx,
    dragTargets,
  );
  return { solvedParams: stripTempConstraints(solvedRaw, withImplicit.tempIds), result };
}

/**
 * Returns true if the bound sketch curve can move freely along its outward normal without
 * violating any driving dimension or sketch constraint. Used by Push/Pull `Auto` mode to
 * decide whether to drive the sketch or auto-break-away to a tip-level B-Rep Offset Face.
 */
export function canSketchEdgeMove(
  binding: ExtrudeSketchFaceBinding,
  ctx: EvalContext,
): boolean {
  // Any explicit driving dimension directly controlling this curve locks it in Auto mode.
  if (binding.drivingDimensionId) return false;

  if (binding.curveKind === 'circle') {
    return binding.circleInitialRadius !== undefined;
  }

  if (binding.curveKind !== 'line' || binding.dragTargets.length < 2) return false;
  const startMidX = (binding.dragTargets[0].startX + binding.dragTargets[1].startX) * 0.5;
  const startMidY = (binding.dragTargets[0].startY + binding.dragTargets[1].startY) * 0.5;
  const [nx, ny] = binding.normalUv;

  for (const probe of [2, -2]) {
    try {
      const { solvedParams, result } = solveSketchForFaceDrag(binding, probe, ctx, {
        allowDimensionEdit: false,
        slideAlongAdjacent: true,
      });
      if (result.status !== 'ok' && result.status !== 'redundant') continue;
      const solvedLine = solvedParams.lines?.find((l) => l.id === binding.curveId);
      if (!solvedLine) continue;
      const uv = lineUv(solvedLine, ctx);
      const midX = (uv.start[0] + uv.end[0]) * 0.5;
      const midY = (uv.start[1] + uv.end[1]) * 0.5;
      const actual = (midX - startMidX) * nx + (midY - startMidY) * ny;
      if (actual / probe > 0.5) return true;
    } catch {
      // Probe failed in this direction; try opposite direction
    }
  }
  return false;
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

  const withImplicit = withImplicitCoincidentConstraints(
    {
      ...base,
      ...(updatedCircles ? { circles: updatedCircles } : {}),
      ...(updatedDimensions ? { dimensions: updatedDimensions } : {}),
    },
    ctx,
  );
  const inputParams: SketchParams = releaseMidpointsOnDraggedPoints(
    withImplicit.params,
    dragTargets.map((target) => target.pointId),
  );
  const { params: solvedRaw, result } = solveAndRebuildSketch(
    bindings[0].sketchFeature,
    inputParams,
    ctx,
    dragTargets.length > 0 ? dragTargets : undefined,
  );
  return { solvedParams: stripTempConstraints(solvedRaw, withImplicit.tempIds), result };
}

