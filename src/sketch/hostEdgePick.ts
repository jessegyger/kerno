import { useDocumentStore } from '../core/commands/store';
import { fitArc } from './arc';
import type { ToolGestureHost, ToolPointer } from './gesture';
import { sketchById, type SketchArc, type SketchCircle, type SketchEntity, type SketchLine, type SketchRecord } from './model';
import { classifyEdgeOnSketchPlane, type ProjectedEdgeGeom } from './projectEdge';
import { useSketchStore } from './store';

export interface PickedSketchSolidEdge {
  bodyId: string;
  edgeName: string;
  pts: [number, number, number][];
  geom: ProjectedEdgeGeom;
}

/**
 * Find a visible 3D solid edge under the pointer that lies on the active sketch plane.
 * Pass `straightOnly: true` when the caller requires a straight line (e.g. Mirror axis
 * or Rectangular Pattern direction).
 */
export function solidEdgeOnSketchPlane(
  event: ToolPointer,
  host: ToolGestureHost,
  sketchId: string,
  options?: { straightOnly?: boolean },
): PickedSketchSolidEdge | null {
  const edgeHit = host.edgeAt?.(event) ?? null;
  if (!edgeHit) return null;
  const sketch = sketchById(useDocumentStore.getState().document, sketchId);
  if (!sketch) return null;
  const solid = host.solids.find((s) => s.bodyId === edgeHit.bodyId);
  const edge = solid?.edges?.find((e) => e.edgeName === edgeHit.edgeName);
  if (!edge || edge.points.length < 6) return null;
  const pts: [number, number, number][] = [];
  for (let i = 0; i + 2 < edge.points.length; i += 3) {
    pts.push([edge.points[i]!, edge.points[i + 1]!, edge.points[i + 2]!]);
  }
  const geom = classifyEdgeOnSketchPlane(pts, sketch.plane, sketch.placement);
  if (!geom) return null;
  if (options?.straightOnly && geom.kind !== 'line') return null;
  return { bodyId: edgeHit.bodyId, edgeName: edgeHit.edgeName, pts, geom };
}

/**
 * Auto-project a picked on-plane solid edge into the active sketch (or reuse its
 * existing projection) and return the sketch entity ID.
 */
export function projectPickedSolidEdge(
  sketchId: string,
  edge: PickedSketchSolidEdge,
  options?: { construction?: boolean; fixed?: boolean },
): string | null {
  return useSketchStore.getState().projectHostEdge(
    sketchId,
    edge.pts,
    {
      bodyId: edge.bodyId,
      edgeName: edge.edgeName,
    },
    {
      construction: options?.construction ?? false,
      fixed: options?.fixed ?? false,
    },
  );
}

/**
 * Build a shallow virtual copy of `sketch` containing temporary entities for picked
 * on-plane 3D solid edges (and optional mirror axis solid edge) so live preview and
 * offset calculations work without mutating the document.
 */
export function withVirtualSolidEdges(
  sketch: SketchRecord,
  solidEdges: readonly PickedSketchSolidEdge[],
  extraAxis?: PickedSketchSolidEdge | null,
): { sketch: SketchRecord; solidIds: string[]; axisId: string | null } {
  if (solidEdges.length === 0 && !extraAxis) {
    return { sketch, solidIds: [], axisId: null };
  }
  const lines: SketchLine[] = [...sketch.lines];
  const circles: SketchCircle[] = [...sketch.circles];
  const arcs: SketchArc[] = [...sketch.arcs];
  const entities: Record<string, SketchEntity> = { ...sketch.entities };
  const solved: Record<string, number[]> = { ...sketch.solved };

  const addGeom = (id: string, geom: ProjectedEdgeGeom): boolean => {
    if (geom.kind === 'line') {
      const dx = geom.b[0] - geom.a[0];
      const dy = geom.b[1] - geom.a[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) return false;
      const angDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      const p1 = `${id}_p1`;
      const p2 = `${id}_p2`;
      entities[p1] = { id: p1, kind: 'point', x: geom.a[0], y: geom.a[1] };
      entities[p2] = { id: p2, kind: 'point', x: geom.b[0], y: geom.b[1] };
      entities[id] = { id, kind: 'line', p1, p2 };
      solved[p1] = [geom.a[0], geom.a[1]];
      solved[p2] = [geom.b[0], geom.b[1]];
      lines.push({
        id,
        start: [geom.a[0], geom.a[1]],
        length: `${len}mm`,
        angle: `${angDeg}deg`,
        p1,
        p2,
      });
      return true;
    }
    if (geom.kind === 'circle') {
      if (geom.radius < 1e-6) return false;
      const centerId = `${id}_c`;
      entities[centerId] = { id: centerId, kind: 'point', x: geom.center[0], y: geom.center[1] };
      entities[id] = { id, kind: 'circle', center: centerId, radius: geom.radius };
      solved[centerId] = [geom.center[0], geom.center[1]];
      solved[id] = [geom.center[0], geom.center[1], geom.radius];
      circles.push({
        id,
        center: [geom.center[0], geom.center[1]],
        radius: `${geom.radius}mm`,
        centerId,
      });
      return true;
    }
    if (geom.kind === 'arc') {
      const fitted = fitArc(geom.start, geom.end, geom.mid);
      if (!fitted) return false;
      const p1 = `${id}_p1`;
      const p2 = `${id}_p2`;
      const centerId = `${id}_c`;
      entities[p1] = { id: p1, kind: 'point', x: geom.start[0], y: geom.start[1] };
      entities[p2] = { id: p2, kind: 'point', x: geom.end[0], y: geom.end[1] };
      entities[centerId] = { id: centerId, kind: 'point', x: fitted.center[0], y: fitted.center[1] };
      entities[id] = {
        id,
        kind: 'arc',
        p1,
        p2,
        center: centerId,
        radius: fitted.radius,
        startAngle: fitted.startAng,
        endAngle: fitted.endAng,
        ccw: fitted.endAng >= fitted.startAng,
      };
      solved[p1] = [geom.start[0], geom.start[1]];
      solved[p2] = [geom.end[0], geom.end[1]];
      solved[centerId] = [fitted.center[0], fitted.center[1]];
      solved[id] = [fitted.center[0], fitted.center[1], fitted.radius, fitted.startAng, fitted.endAng];
      arcs.push({
        id,
        start: [geom.start[0], geom.start[1]],
        end: [geom.end[0], geom.end[1]],
        mid: [geom.mid[0], geom.mid[1]],
        p1,
        p2,
        centerId,
      });
      return true;
    }
    return false;
  };

  const solidIds: string[] = [];
  for (let i = 0; i < solidEdges.length; i += 1) {
    const id = `__vsolid_${i}`;
    if (addGeom(id, solidEdges[i]!.geom)) {
      solidIds.push(id);
    }
  }
  let axisId: string | null = null;
  if (extraAxis && extraAxis.geom.kind === 'line') {
    const id = '__vsolid_axis';
    if (addGeom(id, extraAxis.geom)) {
      axisId = id;
    }
  }
  return {
    sketch: { ...sketch, lines, circles, arcs, entities, solved },
    solidIds,
    axisId,
  };
}
