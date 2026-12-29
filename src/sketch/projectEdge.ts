import * as THREE from 'three';
import { mintId } from '../core/document/edit';
import type { DocumentModel } from '../core/document/types';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { frameVectors, toPlaneUv } from '../viewport/planes';
import { fitArc } from './arc';
import { circleFrom3Points } from './circle';
import { topoRefForSolidEdge } from './externalRefs';
import { lineUv, sketchById, type SketchRecord } from './model';
import type { PlaneId, SketchPlacement } from './placement';

export type ProjectedEdgeGeom =
  | { kind: 'line'; a: [number, number]; b: [number, number] }
  | { kind: 'circle'; center: [number, number]; radius: number }
  | {
      kind: 'arc';
      start: [number, number];
      end: [number, number];
      mid: [number, number];
      center: [number, number];
    };

const PLANE_TOL_MM = 0.15;
const MATCH_TOL_MM = 0.05;

export function classifyEdgeOnSketchPlane(
  pts: readonly [number, number, number][],
  plane: PlaneId,
  placement: SketchPlacement | null,
): ProjectedEdgeGeom | null {
  if (pts.length < 2) return null;
  const frame = frameVectors(plane, placement);
  const uvs: [number, number][] = [];
  for (const pt of pts) {
    const dx = pt[0] - frame.origin.x;
    const dy = pt[1] - frame.origin.y;
    const dz = pt[2] - frame.origin.z;
    const distToPlane = Math.abs(
      dx * frame.normal.x + dy * frame.normal.y + dz * frame.normal.z,
    );
    if (distToPlane > PLANE_TOL_MM) return null;
    uvs.push(toPlaneUv(new THREE.Vector3(pt[0], pt[1], pt[2]), plane, placement));
  }

  const first = uvs[0];
  const last = uvs[uvs.length - 1];
  const endDist = Math.hypot(last[0] - first[0], last[1] - first[1]);

  if (uvs.length >= 8 && endDist < 0.05) {
    const p1 = uvs[Math.floor(uvs.length / 3)];
    const p2 = uvs[Math.floor((2 * uvs.length) / 3)];
    const fit = circleFrom3Points(first, p1, p2);
    if (fit && fit.radius >= 0.15 && fit.radius <= 1e6) {
      const tol = Math.max(0.15, fit.radius * 0.03);
      if (uvs.every((p) => Math.abs(Math.hypot(p[0] - fit.center[0], p[1] - fit.center[1]) - fit.radius) <= tol)) {
        return { kind: 'circle', center: fit.center, radius: fit.radius };
      }
    }
  }

  if (uvs.length >= 3 && endDist >= 0.05) {
    let maxBow = 0;
    const abx = last[0] - first[0];
    const aby = last[1] - first[1];
    const abLenSq = abx * abx + aby * aby;
    for (let i = 1; i < uvs.length - 1; i += 1) {
      const p = uvs[i];
      const t = Math.max(0, Math.min(1, ((p[0] - first[0]) * abx + (p[1] - first[1]) * aby) / abLenSq));
      const d = Math.hypot(p[0] - (first[0] + abx * t), p[1] - (first[1] + aby * t));
      if (d > maxBow) maxBow = d;
    }
    if (maxBow >= 0.05) {
      const mid = uvs[Math.floor(uvs.length / 2)];
      const fit = circleFrom3Points(first, mid, last);
      if (fit && fit.radius >= 0.15 && fit.radius <= 1e6) {
        const tol = Math.max(0.15, fit.radius * 0.03);
        if (uvs.every((p) => Math.abs(Math.hypot(p[0] - fit.center[0], p[1] - fit.center[1]) - fit.radius) <= tol)) {
          return { kind: 'arc', start: first, end: last, mid, center: fit.center };
        }
      }
    }
  }

  if (endDist < 0.05) return null;
  const ux = (last[0] - first[0]) / endDist;
  const uy = (last[1] - first[1]) / endDist;
  for (let i = 1; i < uvs.length - 1; i += 1) {
    const p = uvs[i];
    const t = (p[0] - first[0]) * ux + (p[1] - first[1]) * uy;
    const perp = Math.hypot(p[0] - first[0] - t * ux, p[1] - first[1] - t * uy);
    if (perp > 0.1) return null;
  }

  return { kind: 'line', a: first, b: last };
}

export function findMatchingProjectedEntity(
  sketch: SketchRecord,
  geom: ProjectedEdgeGeom,
  doc: DocumentModel,
): string | null {
  const ctx = parameterContext(doc);
  const near = (p: [number, number], q: [number, number]) =>
    Math.hypot(p[0] - q[0], p[1] - q[1]) <= MATCH_TOL_MM;

  if (geom.kind === 'line') {
    for (const line of sketch.lines) {
      if (!line.construction && !sketch.entities[line.id]?.construction) continue;
      const ent = sketch.entities[line.id];
      const p1 = ent?.kind === 'line' ? sketch.solved[ent.p1] : undefined;
      const p2 = ent?.kind === 'line' ? sketch.solved[ent.p2] : undefined;
      let a: [number, number];
      let b: [number, number];
      if (p1 && p1.length >= 2 && p2 && p2.length >= 2) {
        a = [p1[0], p1[1]];
        b = [p2[0], p2[1]];
      } else {
        try {
          const uv = lineUv(line, ctx);
          a = uv.start;
          b = uv.end;
        } catch {
          continue;
        }
      }
      if ((near(a, geom.a) && near(b, geom.b)) || (near(a, geom.b) && near(b, geom.a))) {
        return line.id;
      }
    }
    return null;
  }

  if (geom.kind === 'circle') {
    for (const circle of sketch.circles) {
      if (!circle.construction && !sketch.entities[circle.id]?.construction) continue;
      const ent = sketch.entities[circle.id];
      const sc = ent?.kind === 'circle' ? sketch.solved[ent.center] : undefined;
      const center: [number, number] = sc && sc.length >= 2 ? [sc[0], sc[1]] : circle.center;
      let radius = sketch.solved[circle.id]?.[2];
      if (radius == null) {
        try {
          radius = lengthMm(circle.radius, ctx);
        } catch {
          continue;
        }
      }
      if (near(center, geom.center) && Math.abs(radius - geom.radius) <= MATCH_TOL_MM) {
        return circle.id;
      }
    }
    return null;
  }

  for (const arc of sketch.arcs) {
    if (!arc.construction && !sketch.entities[arc.id]?.construction) continue;
    const ent = sketch.entities[arc.id];
    const p1 = ent?.kind === 'arc' ? sketch.solved[ent.p1] : undefined;
    const p2 = ent?.kind === 'arc' ? sketch.solved[ent.p2] : undefined;
    const s: [number, number] = p1 && p1.length >= 2 ? [p1[0], p1[1]] : arc.start;
    const e: [number, number] = p2 && p2.length >= 2 ? [p2[0], p2[1]] : arc.end;
    const fitted = fitArc(s, e, arc.mid);
    const sameEnds = (near(s, geom.start) && near(e, geom.end)) || (near(s, geom.end) && near(e, geom.start));
    if (sameEnds && fitted && near(fitted.center, geom.center)) {
      return arc.id;
    }
  }
  return null;
}

export interface ProjectSolidEdgeOptions {
  construction?: boolean;
  fixed?: boolean;
  /** Invisible parametric host-edge link (no duplicate ink, no lock glyph). */
  implicitHost?: boolean;
}

export interface BuiltProjectSolidEdgeCommand {
  id: string;
  command: {
    type: string;
    version: 1;
    params: Record<string, unknown>;
    meta?: { source: 'ui'; label: string };
  } | null;
}

/**
 * Build (without dispatching) the command to project a 3D solid edge onto `sketchId`,
 * or reuse an existing matching projected entity (`command: null`).
 * Used by Mirror / Pattern tools to defer all mutations into one atomic OK transaction.
 */
export function buildProjectSolidEdgeCommand(
  doc: DocumentModel,
  sketchId: string,
  pts: readonly [number, number, number][],
  edgeInfo?: { bodyId: string; edgeName: string },
  options?: ProjectSolidEdgeOptions,
): BuiltProjectSolidEdgeCommand | null {
  const sketch = sketchById(doc, sketchId);
  if (!sketch) return null;
  const geom = classifyEdgeOnSketchPlane(pts, sketch.plane, sketch.placement);
  if (!geom) return null;
  const construction = options?.construction ?? true;
  const fixed = options?.fixed ?? true;
  const implicitHost = options?.implicitHost ?? false;
  const solids = useKernelStore.getState().solids;
  const topo = fixed ? topoRefForSolidEdge(doc, solids, pts, edgeInfo) : null;
  const externalRef = topo
    ? ({ kind: 'topoEdge' as const, topo, part: 'whole' as const })
    : undefined;

  const existingId = construction ? findMatchingProjectedEntity(sketch, geom, doc) : null;
  if (existingId) return { id: existingId, command: null };

  if (geom.kind === 'line') {
    const id = mintId('ln_');
    const dx = geom.b[0] - geom.a[0];
    const dy = geom.b[1] - geom.a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return null;
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    return {
      id,
      command: {
        type: 'sketch.addLine',
        version: 1,
        params: {
          sketch: sketch.id,
          id,
          plane: sketch.plane,
          start: geom.a,
          length: `${len.toFixed(6)} mm`,
          angle: `${deg.toFixed(6)} deg`,
          ...(construction ? { construction: true } : {}),
          ...(implicitHost ? { implicitHost: true } : {}),
          ...(fixed
            ? {
                constraints: [
                  {
                    kind: 'fix',
                    refs: [id],
                    ...(implicitHost ? { inferred: true } : {}),
                    sense: {
                      fixedCoords: {
                        [`${id}_p1`]: geom.a,
                        [`${id}_p2`]: geom.b,
                      },
                      ...(externalRef ? { externalRef } : {}),
                    },
                  },
                ],
              }
            : {}),
        },
        meta: { source: 'ui', label: 'Project Edge' },
      },
    };
  }

  if (geom.kind === 'circle') {
    const id = mintId('cir_');
    return {
      id,
      command: {
        type: 'sketch.addCircle',
        version: 1,
        params: {
          sketch: sketch.id,
          id,
          plane: sketch.plane,
          center: geom.center,
          radius: `${geom.radius.toFixed(6)} mm`,
          ...(construction ? { construction: true } : {}),
          ...(implicitHost ? { implicitHost: true } : {}),
          ...(fixed
            ? {
                constraints: [
                  {
                    kind: 'fix',
                    refs: [id],
                    ...(implicitHost ? { inferred: true } : {}),
                    sense: {
                      fixedCoords: {
                        [`${id}_c`]: geom.center,
                        [id]: geom.radius,
                      },
                      ...(externalRef ? { externalRef } : {}),
                    },
                  },
                ],
              }
            : {}),
        },
        meta: { source: 'ui', label: 'Project Circle Edge' },
      },
    };
  }

  const id = mintId('arc_');
  return {
    id,
    command: {
      type: 'sketch.addArc',
      version: 1,
      params: {
        sketch: sketch.id,
        id,
        plane: sketch.plane,
        start: geom.start,
        end: geom.end,
        mid: geom.mid,
        ...(construction ? { construction: true } : {}),
        ...(implicitHost ? { implicitHost: true } : {}),
        ...(fixed
          ? {
              constraints: [
                {
                  kind: 'fix',
                  refs: [id],
                  ...(implicitHost ? { inferred: true } : {}),
                  sense: {
                    fixedCoords: {
                      [`${id}_p1`]: geom.start,
                      [`${id}_p2`]: geom.end,
                      [`${id}_c`]: geom.center,
                    },
                    ...(externalRef ? { externalRef } : {}),
                  },
                },
              ],
            }
          : {}),
      },
      meta: { source: 'ui', label: 'Project Arc Edge' },
    },
  };
}

export function projectSolidEdgeToSketch(
  doc: DocumentModel,
  sketchId: string,
  pts: readonly [number, number, number][],
  dispatch: (cmd: {
    type: string;
    version: 1;
    params: Record<string, unknown>;
    meta?: { source: 'ui'; label: string };
  }) => void,
  edgeInfo?: { bodyId: string; edgeName: string },
  options?: ProjectSolidEdgeOptions,
): string | null {
  const built = buildProjectSolidEdgeCommand(doc, sketchId, pts, edgeInfo, options);
  if (!built) return null;
  if (built.command) dispatch(built.command);
  return built.id;
}
