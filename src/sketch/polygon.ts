import type { SketchConstraint, SketchEntity } from './constraints';

export type PolygonMode = 'inscribed' | 'circumscribed';

export const MIN_POLYGON_SIDES = 3;
export const MAX_POLYGON_SIDES = 64;
export const DEFAULT_POLYGON_SIDES = 6;

/** Clamps polygon side count to the valid [3, 64] integer range (defaults to 6). */
export function clampPolygonSides(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_POLYGON_SIDES;
  return Math.max(MIN_POLYGON_SIDES, Math.min(MAX_POLYGON_SIDES, Math.round(n)));
}

/**
 * Computes the 2D vertices of a regular polygon on a sketch plane.
 * - `inscribed`: vertices lie on the circle of `radius`; `angle` points to vertex 0.
 * - `circumscribed`: edges are tangent to the circle of `radius` (apothem); `angle` points to an edge midpoint.
 */
export function polygonVertices(
  center: [number, number],
  radius: number,
  sides: number,
  angle: number,
  mode: PolygonMode,
): [number, number][] {
  const n = clampPolygonSides(sides);
  const r = Math.max(radius, 1e-4);
  const vertexR = mode === 'circumscribed' ? r / Math.cos(Math.PI / n) : r;
  const angleOffset = mode === 'circumscribed' ? Math.PI / n : 0;
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i += 1) {
    const t = angle + angleOffset + (i / n) * Math.PI * 2;
    pts.push([center[0] + Math.cos(t) * vertexR, center[1] + Math.sin(t) * vertexR]);
  }
  return pts;
}

/** True when the center and rim cursor are separated enough to form a valid polygon. */
export function polygonHasArea(center: [number, number], cursor: [number, number]): boolean {
  return Math.hypot(cursor[0] - center[0], cursor[1] - center[1]) >= 0.05;
}

/** Live reference-circle diameter shown in the Polygon HUD while dragging. */
export function polygonLiveDiameter(center: [number, number], cursor: [number, number]): number {
  return Math.hypot(cursor[0] - center[0], cursor[1] - center[1]) * 2;
}

export type PolygonDragMotion = 'scale' | 'translate';

export interface PolygonDragInfo {
  circleId: string;
  centerId: string;
  mode: PolygonMode;
  sides: number;
  refVertexId: string;
  vertexIds: string[];
  /**
   * `scale`: perimeter / construction-circle drag — radial resize, orientation fixed.
   * `translate`: centerpoint drag — rigid translate of center + vertices, orientation fixed.
   */
  motion: PolygonDragMotion;
}

/**
 * Detects whether a dragged line, vertex point, construction circle, or polygon center belongs
 * to a constrained regular polygon.
 *
 * - Perimeter / construction-circle → `motion: 'scale'` (radial resize, no spin/translate).
 * - Centerpoint → `motion: 'translate'` (move polygon rigidly; keep orientation).
 * - Unrelated entities (splines, arcs, foreign lines/points) → `null`.
 */
export function findPolygonForDrag(
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>,
  entityOrPointId: string,
): PolygonDragInfo | null {
  const ent = entities[entityOrPointId];
  if (!ent) return null;

  let centerOfCircleId: string | null = null;
  for (const e of Object.values(entities)) {
    if (e.kind === 'circle' && e.center === entityOrPointId) {
      centerOfCircleId = e.id;
      break;
    }
  }

  const cons = Object.values(constraints);
  const findForCircle = (cirId: string, motion: PolygonDragMotion): PolygonDragInfo | null => {
    const cir = entities[cirId];
    if (cir?.kind !== 'circle' || !cir.construction) return null;

    // Collect lines associated with this construction circle via tangent (circumscribed)
    // or vertex pointOnCurve (inscribed).
    const tangentLineIds = new Set<string>();
    const pocPointIds = new Set<string>();
    for (const c of cons) {
      if (c.kind === 'tangent' && c.refs.includes(cirId)) {
        const other = c.refs.find((r) => r !== cirId);
        if (other && entities[other]?.kind === 'line') tangentLineIds.add(other);
      } else if (c.kind === 'pointOnCurve' && c.refs.includes(cirId)) {
        const other = c.refs.find((r) => r !== cirId);
        if (other && entities[other]?.kind === 'point') pocPointIds.add(other);
      }
    }

    const inscribedLineIds = new Set<string>();
    for (const e of Object.values(entities)) {
      if (e.kind !== 'line') continue;
      if (pocPointIds.has(e.p1) || pocPointIds.has(e.p2)) {
        inscribedLineIds.add(e.id);
      }
    }

    let mode: PolygonMode | null = null;
    let candidateLines: Set<string> | null = null;
    if (tangentLineIds.size >= 3) {
      mode = 'circumscribed';
      candidateLines = tangentLineIds;
    } else if (inscribedLineIds.size >= 3) {
      mode = 'inscribed';
      candidateLines = inscribedLineIds;
    }
    if (!mode || !candidateLines) return null;

    // Verify at least 3 of those lines are equal-length constrained together.
    const equalLines = new Set<string>();
    for (const c of cons) {
      if (c.kind !== 'equal' || c.refs.length < 2) continue;
      if (candidateLines.has(c.refs[0]) && candidateLines.has(c.refs[1])) {
        equalLines.add(c.refs[0]);
        equalLines.add(c.refs[1]);
      }
    }
    if (equalLines.size < 3) return null;

    const firstLineId = [...equalLines][0];
    const firstLine = entities[firstLineId];
    if (firstLine?.kind !== 'line') return null;

    const vertexSet = new Set<string>();
    for (const lid of equalLines) {
      const ln = entities[lid];
      if (ln?.kind === 'line') {
        vertexSet.add(ln.p1);
        vertexSet.add(ln.p2);
      }
    }

    // Scale drag must hit this construction circle, a polygon side, or a polygon vertex.
    // Anything else (spline, arc, foreign geometry) must not hijack radial polygon drag.
    if (motion === 'scale' && entityOrPointId !== cirId) {
      if (ent.kind === 'line') {
        if (!equalLines.has(entityOrPointId)) return null;
      } else if (ent.kind === 'point') {
        if (!vertexSet.has(entityOrPointId)) return null;
      } else {
        return null;
      }
    }

    return {
      circleId: cirId,
      centerId: cir.center,
      mode,
      sides: equalLines.size,
      refVertexId: firstLine.p1,
      vertexIds: [...vertexSet],
      motion,
    };
  };

  // Polygon center → rigid translate. Non-polygon circle centers fall through to normal point drag.
  if (centerOfCircleId) {
    const cir = entities[centerOfCircleId];
    if (cir?.kind === 'circle' && cir.construction) {
      return findForCircle(centerOfCircleId, 'translate');
    }
    return null;
  }

  if (ent.kind === 'circle') {
    return findForCircle(ent.id, 'scale');
  }
  for (const e of Object.values(entities)) {
    if (e.kind === 'circle' && e.construction) {
      const info = findForCircle(e.id, 'scale');
      if (info) return info;
    }
  }
  return null;
}
