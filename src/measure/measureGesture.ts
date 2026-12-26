import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { drawnModelEdge, type TessellatedSolid } from '../kernel/adapter';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { curveVisible, toScreen } from '../viewport/sketchSnapOverlay';
import {
  resolveSketchCurveToMeasure,
  resolveSketchPointToMeasure,
  resolveSolidEdgeToMeasure,
  resolveSolidFaceToMeasure,
} from './measureEntities';
import { analyzeSolidEdge, analyzeSolidFace, type MeasureEntity, type Vec3 } from './measureMath';
import { useMeasureStore } from './measureSession';

const VERTEX_PICK_PX = 7.5;
const EDGE_PICK_PX = 8;

export interface SolidMeasurePickContext {
  localX: number;
  localY: number;
  viewWidth: number;
  viewHeight: number;
  camera: THREE.Camera;
  raycaster: THREE.Raycaster;
  solids: readonly TessellatedSolid[];
  solidGroup: THREE.Object3D;
  clipPlanes?: THREE.Plane[];
  bodyVisible?: (bodyId: string) => boolean;
  bodyLabel?: (bodyId: string) => string | undefined;
  /** Main viewport uses indexed screen strokes when provided; otherwise projects solid.edges directly. */
  edgeAt?: () => { bodyId: string; edgeName: string } | null;
}

function localPointerCoords(
  event: ToolPointer,
  host: ToolGestureHost,
): { x: number; y: number } | null {
  if (!host.dom) return null;
  const rect = host.dom.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function solidVertexAt(ctx: SolidMeasurePickContext): MeasureEntity | null {
  const candidates = new Map<string, { pt: Vec3; bodyId: string; count: number; openEnd: boolean }>();
  for (const solid of ctx.solids) {
    if (!solid.bodyId || !solid.edges) continue;
    if (ctx.bodyVisible && !ctx.bodyVisible(solid.bodyId)) continue;
    for (const edge of solid.edges) {
      if (edge.points.length < 6) continue;
      const a: Vec3 = [edge.points[0]!, edge.points[1]!, edge.points[2]!];
      const last = edge.points.length - 3;
      const b: Vec3 = [edge.points[last]!, edge.points[last + 1]!, edge.points[last + 2]!];
      const isClosed = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-3;
      const addPt = (pt: Vec3, openEnd: boolean) => {
        const key = `${solid.bodyId}:${Math.round(pt[0] * 100)}:${Math.round(pt[1] * 100)}:${Math.round(pt[2] * 100)}`;
        const prev = candidates.get(key);
        if (prev) {
          prev.count += 1;
          if (openEnd) prev.openEnd = true;
        } else {
          candidates.set(key, { pt, bodyId: solid.bodyId, count: 1, openEnd });
        }
      };
      addPt(a, !isClosed);
      if (!isClosed) addPt(b, true);
    }
  }

  let best: { pt: Vec3; bodyId: string; dist: number; key: string } | null = null;
  for (const [key, item] of candidates.entries()) {
    if (!item.openEnd && item.count < 2) continue;
    const v = new THREE.Vector3(item.pt[0], item.pt[1], item.pt[2]);
    const scr = toScreen(v, ctx.camera, ctx.viewWidth, ctx.viewHeight);
    if (scr.behind) continue;
    const d = Math.hypot(ctx.localX - scr.x, ctx.localY - scr.y);
    if (d > VERTEX_PICK_PX) continue;
    if (!best || d < best.dist) {
      if (!curveVisible([v, v], ctx.camera, ctx.solidGroup, ctx.clipPlanes ?? [])) continue;
      best = { pt: item.pt, bodyId: item.bodyId, dist: d, key };
    }
  }

  if (best) {
    const labelPrefix = ctx.bodyLabel?.(best.bodyId);
    return {
      kind: 'point',
      id: `vtx:${best.key}`,
      label: labelPrefix ? `${labelPrefix} · Vertex` : 'Vertex',
      source: 'vertex',
      point: best.pt,
      bodyId: best.bodyId,
    };
  }
  return null;
}

function originPointAt(ctx: Pick<SolidMeasurePickContext, 'localX' | 'localY' | 'camera' | 'viewWidth' | 'viewHeight'>): MeasureEntity | null {
  const originVec = new THREE.Vector3(0, 0, 0);
  const scr = toScreen(originVec, ctx.camera, ctx.viewWidth, ctx.viewHeight);
  if (scr.behind) return null;
  if (Math.hypot(ctx.localX - scr.x, ctx.localY - scr.y) <= VERTEX_PICK_PX) {
    return {
      kind: 'point',
      id: 'origin',
      label: 'Origin',
      source: 'origin',
      point: [0, 0, 0],
    };
  }
  return null;
}

function pointToSegDist2D(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function projectedSolidEdgeAt(ctx: SolidMeasurePickContext): { bodyId: string; edgeName: string } | null {
  let best: { bodyId: string; edgeName: string; dist: number; depth: number } | null = null;
  const clipPlanes = ctx.clipPlanes ?? [];

  for (const solid of ctx.solids) {
    if (!solid.bodyId || !solid.edges) continue;
    if (ctx.bodyVisible && !ctx.bodyVisible(solid.bodyId)) continue;
    for (const edge of solid.edges) {
      if (!drawnModelEdge(edge) || edge.points.length < 6) continue;
      const pickTol = edge.isFilletTangent ? 3.5 : EDGE_PICK_PX;
      const worldPts: THREE.Vector3[] = [];
      const scrPts: { x: number; y: number }[] = [];
      let behind = false;
      for (let i = 0; i + 2 < edge.points.length; i += 3) {
        const v = new THREE.Vector3(edge.points[i]!, edge.points[i + 1]!, edge.points[i + 2]!);
        const s = toScreen(v, ctx.camera, ctx.viewWidth, ctx.viewHeight);
        if (s.behind) {
          behind = true;
          break;
        }
        worldPts.push(v);
        scrPts.push(s);
      }
      if (behind || scrPts.length < 2) continue;

      let minD = Infinity;
      for (let i = 0; i + 1 < scrPts.length; i += 1) {
        const a = scrPts[i]!;
        const b = scrPts[i + 1]!;
        const d = pointToSegDist2D(ctx.localX, ctx.localY, a.x, a.y, b.x, b.y);
        if (d < minD) minD = d;
      }
      if (minD > pickTol) continue;
      if (!curveVisible(worldPts, ctx.camera, ctx.solidGroup, clipPlanes)) continue;

      const mid = worldPts[Math.floor(worldPts.length / 2)]!;
      const depth = mid.distanceTo(ctx.camera.position);
      if (!best || minD < best.dist - 1.5 || (Math.abs(minD - best.dist) <= 1.5 && depth < best.depth)) {
        best = { bodyId: solid.bodyId, edgeName: edge.edgeName, dist: minD, depth };
      }
    }
  }
  return best ? { bodyId: best.bodyId, edgeName: best.edgeName } : null;
}

/**
 * Shared solid measure picker (vertices -> origin -> edges -> faces).
 * Used identically by both the main Viewport Measure tool and Comparator.
 */
export function pickSolidMeasureEntityAt(
  ctx: SolidMeasurePickContext,
  options: { includeVertices?: boolean; includeOrigin?: boolean } = {},
): MeasureEntity | null {
  const { includeVertices = true, includeOrigin = true } = options;

  if (includeVertices) {
    const vtx = solidVertexAt(ctx);
    if (vtx) return vtx;
  }

  if (includeOrigin) {
    const org = originPointAt(ctx);
    if (org) return org;
  }

  const edgeHit = ctx.edgeAt ? ctx.edgeAt() : projectedSolidEdgeAt(ctx);
  if (edgeHit) {
    const solid = ctx.solids.find((s) => s.bodyId === edgeHit.bodyId);
    const edge = solid?.edges.find((e) => e.edgeName === edgeHit.edgeName);
    if (solid && edge) {
      const sig = solid.nameTable?.edges?.get(edge.edgeName)?.signature;
      const bodyLabel = ctx.bodyLabel?.(solid.bodyId);
      return analyzeSolidEdge(solid.bodyId, edge, sig, bodyLabel);
    }
  }

  const hits = intersectUnclipped(ctx.raycaster, ctx.solidGroup.children, ctx.clipPlanes ?? [], true);
  const faceHit = hits.find((hit) => solidFaceUserData(hit.object.userData));
  if (faceHit) {
    const picked = faceFromHit(faceHit);
    if (picked) {
      const solid = ctx.solids.find((s) => s.bodyId === picked.bodyId);
      if (solid) {
        const faceIndex = solid.faces.findIndex((f) =>
          picked.pickToken && f.pickToken ? f.pickToken === picked.pickToken : f.faceName === picked.faceName,
        );
        if (faceIndex >= 0) {
          const bodyLabel = ctx.bodyLabel?.(solid.bodyId);
          return analyzeSolidFace(
            solid.bodyId,
            faceIndex,
            solid.faces,
            picked.origin,
            picked.normal,
            bodyLabel,
          );
        }
      }
    }
  }

  return null;
}

function hitConstructionPlaneEntity(host: ToolGestureHost): MeasureEntity | null {
  if (host.constructionPlaneGroup) {
    const hits = host.raycaster.intersectObjects(host.constructionPlaneGroup.children, true);
    for (const hit of hits) {
      const id = hit.object.userData?.constructionPlaneId as string | undefined;
      const origin = hit.object.userData?.planeOrigin as Vec3 | undefined;
      const normal = hit.object.userData?.planeNormal as Vec3 | undefined;
      if (!id || !origin || !normal) continue;
      return {
        kind: 'face',
        id: `cp:${id}`,
        label: 'Construction Plane',
        source: 'plane',
        surfaceType: 'plane',
        origin,
        centroid: origin,
        normal,
        area: 0,
        perimeter: 0,
        planeId: id,
      };
    }
  }
  if (host.originGroup && host.originGroup.visible) {
    const hits = host.raycaster.intersectObjects(host.originGroup.children, true);
    for (const hit of hits) {
      const originPlane = hit.object.userData?.originPlane as 'xy' | 'xz' | 'yz' | undefined;
      if (!originPlane) continue;
      const normal: Vec3 =
        originPlane === 'xy' ? [0, 0, 1] : originPlane === 'xz' ? [0, 1, 0] : [1, 0, 0];
      return {
        kind: 'face',
        id: `origin-plane:${originPlane}`,
        label: `Origin ${originPlane.toUpperCase()} Plane`,
        source: 'plane',
        surfaceType: 'plane',
        origin: [0, 0, 0],
        centroid: [0, 0, 0],
        normal,
        area: 0,
        perimeter: 0,
      };
    }
  }
  return null;
}

function entityUnderPointer(event: ToolPointer, host: ToolGestureHost): MeasureEntity | null {
  const doc = useDocumentStore.getState().document;
  const solids = host.solids as TessellatedSolid[];
  const local = localPointerCoords(event, host);
  const solidCtx: SolidMeasurePickContext | null = local
    ? {
        localX: local.x,
        localY: local.y,
        viewWidth: host.viewWidth,
        viewHeight: host.viewHeight,
        camera: host.camera,
        raycaster: host.raycaster,
        solids,
        solidGroup: host.solidGroup,
        clipPlanes: host.clipPlanes ? [...host.clipPlanes] : undefined,
        bodyVisible: (bodyId) => doc.bodies[bodyId]?.visible !== false,
        bodyLabel: (bodyId) => doc.bodies[bodyId]?.name,
        edgeAt: () => host.edgeAt?.(event) ?? null,
      }
    : null;

  // 1. Sketch point (within tight radius, checked via host.sketchNodeAt)
  const skNode = host.sketchNodeAt?.(event);
  if (skNode) {
    const resolved = resolveSketchPointToMeasure(doc, skNode.sketchId, skNode.pointId);
    if (resolved && resolved.kind === 'point') {
      if (!local) return resolved;
      const scr = toScreen(
        new THREE.Vector3(...resolved.point),
        host.camera,
        host.viewWidth,
        host.viewHeight,
      );
      if (!scr.behind && Math.hypot(local.x - scr.x, local.y - scr.y) <= VERTEX_PICK_PX + 1.5) {
        return resolved;
      }
    }
  }

  // 2. Solid vertex & 2b. World origin point
  if (solidCtx) {
    const vtx = solidVertexAt(solidCtx);
    if (vtx) return vtx;
    const org = originPointAt(solidCtx);
    if (org) return org;
  }

  // 3. Sketch curve (line, circle, arc, spline)
  const skCurve = host.sketchCurveAt?.(event);
  if (skCurve) {
    const resolved = resolveSketchCurveToMeasure(doc, skCurve.sketchId, skCurve.lineId);
    if (resolved) return resolved;
  }

  // 4 & 5. Solid edge + solid face
  if (solidCtx) {
    const solidHit = pickSolidMeasureEntityAt(solidCtx, { includeVertices: false, includeOrigin: false });
    if (solidHit) return solidHit;
  } else {
    const edge = host.edgeAt?.(event);
    if (edge) {
      const resolved = resolveSolidEdgeToMeasure(doc, solids, edge.bodyId, edge.edgeName);
      if (resolved) return resolved;
    }
    const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const faceHit = hits.find((hit) => solidFaceUserData(hit.object.userData));
    if (faceHit) {
      const picked = faceFromHit(faceHit);
      if (picked) {
        const resolved = resolveSolidFaceToMeasure(
          doc,
          solids,
          picked.bodyId,
          picked.faceName,
          picked.pickToken,
          picked.origin,
          picked.normal,
        );
        if (resolved) return resolved;
      }
    }
  }

  // 6. Construction plane
  const cp = hitConstructionPlaneEntity(host);
  if (cp) return cp;

  return null;
}

function pointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useMeasureStore.getState();
  if (!store.active || event.shiftKey) return false;
  const entity = entityUnderPointer(event, host);
  if (entity) {
    store.pickEntity(entity);
  } else {
    store.clearSelections();
  }
  return true;
}

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useMeasureStore.getState();
  if (!store.active) return false;
  if (event.shiftKey) {
    store.setHovered(null);
    return false;
  }
  host.hoverFace?.(null);
  const entity = entityUnderPointer(event, host);
  store.setHovered(entity);
  if (entity) {
    host.setCursor('pointer');
  } else if (host.cursor() === 'pointer') {
    host.setCursor('');
  }
  return true;
}

export const measureGesture: ToolGesture = {
  pointerDown,
  pointerMove,
};
