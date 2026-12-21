import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, userLengthMm } from '../core/expressions/parameters';
import { formatUserLength } from '../core/expressions/units';
import type { TessellatedSolid } from '../kernel/adapter';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, solidFaceUserData } from '../viewport/pointerMath';
import { chamferChainRefs, chamferFaceBoundaryEdgeRefs, edgeWireMidpoint } from './chamferGizmo';
import { useChamferStore } from './chamferSession';
import { useSelectionStore } from '../session/selection';
import { closestArcLengthOnPolyline, pointAlongVertexEdge, steerVertexCutAxis } from './vertexPick';
import type { VertexTargetRef } from './fillet';

interface ChamferDrag {
  arrow: ExtrudeArrow;
  side: 1 | 2;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startValue: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

interface VertexSteerDrag {
  index: number;
  vertex: VertexTargetRef;
  baseAxis: [number, number, number];
  startX: number;
  startY: number;
  moved: boolean;
}

interface VertexEdgeDotDrag {
  vertexIndex: number;
  edgeIndex: number;
  vertex: VertexTargetRef;
  origin: THREE.Vector3;
  edgeDir: THREE.Vector3;
  polyline: [number, number, number][] | null;
  edgeLength: number | null;
  startDist: number;
  grabAlong: number | null;
  baseDistances: [number, number, number];
}

let drag: ChamferDrag | null = null;
let steerDrag: VertexSteerDrag | null = null;
let edgeDotDrag: VertexEdgeDotDrag | null = null;

function screenAlong(arrow: ExtrudeArrow, host: ToolGestureHost) {
  const head = arrow.origin.clone().project(host.camera);
  const tip = arrow.origin.clone().add(arrow.direction).project(host.camera);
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
  const wpp = worldUnitsPerPixel(host.camera, host.viewHeight, Math.max(host.camera.position.distanceTo(arrow.origin), 1));
  return { screenX, screenY, wpp };
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useChamferStore.getState();
  if (!store.active || event.shiftKey) return false;
  const live = host.chamferArrows ?? [];
  const arrow = live.length > 0 ? arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight) : null;
  if (!arrow) {
    const ball = host.vertexBallAt?.(event) ?? null;
    if (ball) {
      const axis = ball.vertex.cutAxis ?? ball.vertex.tipAxis;
      steerDrag = {
        index: ball.index,
        vertex: ball.vertex,
        baseAxis: [axis[0], axis[1], axis[2]],
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
      };
      host.setCursor('grabbing');
      return true;
    }
    const edgeDot = host.vertexEdgeDotAt?.(event) ?? null;
    if (edgeDot && edgeDot.vertex.edgeDirs?.[edgeDot.edgeIndex]) {
      const origin = new THREE.Vector3(...edgeDot.vertex.point);
      const edgeDir = new THREE.Vector3(...edgeDot.vertex.edgeDirs[edgeDot.edgeIndex]!).normalize();
      const polyline = edgeDot.vertex.edgePolylines?.[edgeDot.edgeIndex] ?? null;
      const grabAlong = polyline
        ? closestArcLengthOnPolyline(host.raycaster.ray, polyline)
        : dragDistance(host.raycaster.ray, origin, edgeDir, host.camera);
      edgeDotDrag = {
        vertexIndex: edgeDot.vertexIndex,
        edgeIndex: edgeDot.edgeIndex,
        vertex: edgeDot.vertex,
        origin,
        edgeDir,
        polyline,
        edgeLength: edgeDot.vertex.edgeLengths?.[edgeDot.edgeIndex] ?? null,
        startDist: edgeDot.distances[edgeDot.edgeIndex]!,
        grabAlong,
        baseDistances: [...edgeDot.distances] as [number, number, number],
      };
      host.setCursor('grabbing');
      return true;
    }
    const vertex = store.edges.length === 0 ? (host.vertexAt?.(event) ?? null) : null;
    if (vertex) {
      store.toggleVertex(vertex);
      return true;
    }
    return false;
  }

  const side: 1 | 2 = arrow.side === 2 ? 2 : 1;
  grabDragArrow(side === 2 ? 'chamfer-d2' : 'chamfer-d1');

  let value = 0;
  try {
    const raw = side === 2 ? store.distance2 : store.distance1;
    value = userLengthMm(raw || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    value = 0;
  }

  const screen = screenAlong(arrow, host);
  drag = {
    arrow,
    side,
    origin: arrow.origin,
    direction: arrow.direction,
    x: event.clientX,
    y: event.clientY,
    startValue: value,
    grabAlong: dragDistance(host.raycaster.ray, arrow.origin, arrow.direction, host.camera),
    screenX: screen.screenX,
    screenY: screen.screenY,
    wpp: screen.wpp,
  };
  store.beginDrag();
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  if (edgeDotDrag) {
    const along = edgeDotDrag.polyline
      ? closestArcLengthOnPolyline(host.raycaster.ray, edgeDotDrag.polyline)
      : dragDistance(host.raycaster.ray, edgeDotDrag.origin, edgeDotDrag.edgeDir, host.camera);
    if (along != null && edgeDotDrag.grabAlong != null) {
      let nextDist = Math.max(0.2, edgeDotDrag.startDist + (along - edgeDotDrag.grabAlong));
      let snappedDot: { point: [number, number, number]; kind: 'endpoint' | 'midpoint' } | null = null;
      const snapOn = useChamferStore.getState().vertexSnapEnabled && !event.altKey;
      if (snapOn && edgeDotDrag.edgeLength != null && edgeDotDrag.edgeLength > 0.5) {
        const candidates: Array<{ dist: number; kind: 'endpoint' | 'midpoint' }> = [
          { dist: edgeDotDrag.edgeLength, kind: 'endpoint' },
          { dist: edgeDotDrag.edgeLength * 0.5, kind: 'midpoint' },
        ];
        let bestSnapDist: number | null = null;
        let bestDelta = Infinity;
        for (const cand of candidates) {
          const p = pointAlongVertexEdge(edgeDotDrag.vertex, edgeDotDrag.edgeIndex, cand.dist);
          const pt = new THREE.Vector3(p[0], p[1], p[2]);
          const wpp = worldUnitsPerPixel(
            host.camera,
            host.viewHeight,
            Math.max(host.camera.position.distanceTo(pt), 1),
          );
          const delta = Math.abs(nextDist - cand.dist);
          if (delta <= wpp * 10 && delta < bestDelta) {
            bestDelta = delta;
            bestSnapDist = cand.dist;
            snappedDot = { point: [pt.x, pt.y, pt.z], kind: cand.kind };
          }
        }
        if (bestSnapDist != null) {
          nextDist = bestSnapDist;
        }
      }
      const nextDists = [...edgeDotDrag.baseDistances];
      nextDists[edgeDotDrag.edgeIndex] = Number(nextDist.toFixed(3));
      useChamferStore.getState().setSnappedVertexDot(snappedDot);
      useChamferStore.getState().setVertexEdgeDistances(edgeDotDrag.vertexIndex, nextDists);
    }
    host.setCursor('grabbing');
    return true;
  }
  if (steerDrag) {
    const dx = event.clientX - steerDrag.startX;
    const dy = event.clientY - steerDrag.startY;
    if (!steerDrag.moved && Math.hypot(dx, dy) > 3) {
      steerDrag.moved = true;
    }
    if (steerDrag.moved) {
      const nextAxis = steerVertexCutAxis(
        steerDrag.vertex.tipAxis,
        steerDrag.baseAxis,
        dx,
        dy,
        host.camera,
        undefined,
        Boolean(steerDrag.vertex.concave),
      );
      useChamferStore.getState().setVertexCutAxis(steerDrag.index, nextAxis);
    }
    host.setCursor('grabbing');
    return true;
  }
  if (drag) {
    const along = dragDistance(host.raycaster.ray, drag.origin, drag.direction, host.camera);
    const travel =
      along != null && drag.grabAlong != null
        ? along - drag.grabAlong
        : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
    const nextVal = Math.max(0, drag.startValue + travel);
    requestDragFocus(drag.side === 2 ? 'chamfer-d2' : 'chamfer-d1');
    drag.arrow.travel = nextVal;
    host.poseArrow?.(drag.arrow);
    const formatted = formatUserLength(nextVal);
    if (drag.side === 2) {
      useChamferStore.getState().setDistance2(formatted, 'drag');
    } else {
      useChamferStore.getState().setDistance1(formatted, 'drag');
    }
    return true;
  }

  if (!useChamferStore.getState().active) return false;
  const live = host.chamferArrows ?? [];
  const arrow = live.length > 0 ? arrowUnderPointer(host.raycaster, live, host.camera, host.pickHeight) : null;
  host.markArrow(live, arrow);
  if (arrow) {
    useChamferStore.getState().setHoveredVertex(null);
    host.setCursor('grab');
    return true;
  }
  const ball = host.vertexBallAt?.(event) ?? null;
  if (ball) {
    useChamferStore.getState().setHoveredVertex(null);
    useSelectionStore.getState().hoverCurve(null);
    host.hoverFace?.(null);
    host.setCursor('grab');
    return true;
  }
  const edgeDot = host.vertexEdgeDotAt?.(event) ?? null;
  if (edgeDot) {
    useChamferStore.getState().setHoveredVertex(null);
    useSelectionStore.getState().hoverCurve(null);
    host.hoverFace?.(null);
    host.setCursor('grab');
    return true;
  }
  const hoveredVertex = useChamferStore.getState().edges.length === 0 ? (host.vertexAt?.(event) ?? null) : null;
  useChamferStore.getState().setHoveredVertex(hoveredVertex);
  if (hoveredVertex) {
    useSelectionStore.getState().hoverCurve(null);
    host.hoverFace?.(null);
    host.setCursor('pointer');
    return true;
  }
  host.setCursor('');
  return false;
}

function distPointToEdge(
  point: THREE.Vector3,
  edge: { body: string; name: string; signature?: { bbox?: readonly number[] } },
  solids: ToolGestureHost['solids'],
): number {
  const solid = solids.find((item) => item.bodyId === edge.body);
  const wire = solid?.edges?.find((item) => item.edgeName === edge.name);
  if (wire && wire.points.length >= 6) {
    let bestSq = Infinity;
    const pts = wire.points;
    for (let i = 0; i + 5 < pts.length; i += 3) {
      const ax = pts[i], ay = pts[i + 1], az = pts[i + 2];
      const abx = pts[i + 3] - ax, aby = pts[i + 4] - ay, abz = pts[i + 5] - az;
      const lenSq = abx * abx + aby * aby + abz * abz;
      let t = lenSq > 1e-12 ? ((point.x - ax) * abx + (point.y - ay) * aby + (point.z - az) * abz) / lenSq : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const dx = point.x - (ax + abx * t);
      const dy = point.y - (ay + aby * t);
      const dz = point.z - (az + abz * t);
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestSq) bestSq = dSq;
    }
    return Math.sqrt(bestSq);
  }
  const box = edge.signature?.bbox;
  if (box && box.length >= 6) {
    const dx = Math.max(box[0] - point.x, 0, point.x - box[3]);
    const dy = Math.max(box[1] - point.y, 0, point.y - box[4]);
    const dz = Math.max(box[2] - point.z, 0, point.z - box[5]);
    return Math.hypot(dx, dy, dz);
  }
  return Infinity;
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useChamferStore.getState();
  if (!state.active) return false;
  const vertex = state.edges.length === 0 ? (host.vertexAt?.(event) ?? null) : null;
  if (vertex) {
    state.toggleVertex(vertex);
    return true;
  }
  // In Vertex mode (one or more corners selected), only allow picking additional corners, not edges.
  if (state.vertices.length > 0) return true;
  const curve = host.edgeAt?.(event) ?? null;
  const curveAlreadySelected = Boolean(
    curve && state.edges.some((e) => e.body === curve.bodyId && e.name === curve.edgeName),
  );
  if (curve && !curveAlreadySelected) {
    const solid = host.solids.find((item) => item.bodyId === curve.bodyId);
    if (!solid?.edges || !solid.nameTable) return true;
    const wire = solid.edges.find((item) => item.edgeName === curve.edgeName);
    let anchor: [number, number, number] | undefined = curve.point;
    if (!anchor && wire) {
      const mid = edgeWireMidpoint(wire.points);
      anchor = [mid.x, mid.y, mid.z];
    }
    const chain = chamferChainRefs(
      curve.bodyId,
      curve.edgeName,
      solid as Pick<TessellatedSolid, 'edges' | 'nameTable'>,
      state.tangentChain,
    );
    if (chain.length === 0) return true;
    useChamferStore.getState().toggleEdgeChain(chain, anchor);
    return true;
  }
  // Clicking directly on a live preview chamfer face deselects that chamfer edge (and its selected tangent chain).
  const faceHit = host.raycaster
    .intersectObjects(host.solidGroup.children, true)
    .find((hit) => solidFaceUserData(hit.object.userData));
  const faceData = faceHit?.object.userData as { bodyId?: string; faceName?: string } | undefined;
  if (state.edges.length > 0 && faceHit && faceData?.faceName) {
    const isExplicitPreview = faceData.faceName.startsWith('preview_chamfer/');
    const isUnnamedPreview = faceData.faceName.startsWith('face_');
    if (isExplicitPreview || isUnnamedPreview) {
      let distMm = 0;
      try {
        distMm = userLengthMm(state.distance1 || '0', parameterContext(useDocumentStore.getState().document));
      } catch {
        distMm = 0;
      }
      if (distMm > 0) {
        let bestEdge = state.edges[0];
        let bestDist = Infinity;
        for (const edge of state.edges) {
          if (faceData.bodyId && edge.body !== faceData.bodyId) continue;
          const d = distPointToEdge(faceHit.point, edge, host.solids);
          if (d < bestDist) {
            bestDist = d;
            bestEdge = edge;
          }
        }
        if (bestEdge && (isExplicitPreview || bestDist <= Math.max(distMm * 2.2, 2.5))) {
          const solid = host.solids.find((item) => item.bodyId === bestEdge.body);
          const fullChain =
            solid?.edges && solid.nameTable
              ? chamferChainRefs(
                  bestEdge.body,
                  bestEdge.name,
                  solid as Pick<TessellatedSolid, 'edges' | 'nameTable'>,
                  state.tangentChain,
                )
              : [bestEdge];
          const toRemove = fullChain.filter((c) => state.edges.some((e) => e.body === c.body && e.name === c.name));
          useChamferStore.getState().toggleEdgeChain(toRemove.length > 0 ? toRemove : [bestEdge]);
          return true;
        }
      }
    }
  }
  if (curve) {
    const solid = host.solids.find((item) => item.bodyId === curve.bodyId);
    if (!solid?.edges || !solid.nameTable) return true;
    const wire = solid.edges.find((item) => item.edgeName === curve.edgeName);
    let anchor: [number, number, number] | undefined = curve.point;
    if (!anchor && wire) {
      const mid = edgeWireMidpoint(wire.points);
      anchor = [mid.x, mid.y, mid.z];
    }
    const chain = chamferChainRefs(
      curve.bodyId,
      curve.edgeName,
      solid as Pick<TessellatedSolid, 'edges' | 'nameTable'>,
      state.tangentChain,
    );
    if (chain.length === 0) return true;
    useChamferStore.getState().toggleEdgeChain(chain, anchor);
    return true;
  }
  // Clicking a solid face inside Chamfer selects/deselects all sharp boundary edges of that face.
  if (faceHit && faceData?.bodyId && faceData.faceName) {
    const solid = host.solids.find((item) => item.bodyId === faceData.bodyId);
    if (solid?.edges && solid.nameTable) {
      const faceEdges = chamferFaceBoundaryEdgeRefs(
        faceData.bodyId,
        faceData.faceName,
        solid as Pick<TessellatedSolid, 'faces' | 'edges' | 'nameTable'>,
      );
      if (faceEdges.length > 0) {
        const firstWire = solid.edges.find((w) => w.edgeName === faceEdges[0].name);
        const anchor: [number, number, number] | undefined = firstWire
          ? (() => {
              const mid = edgeWireMidpoint(firstWire.points);
              return [mid.x, mid.y, mid.z];
            })()
          : [faceHit.point.x, faceHit.point.y, faceHit.point.z];
        useChamferStore.getState().toggleEdgeChain(faceEdges, anchor);
        return true;
      }
    }
  }
  return true;
}

/** Pointer work for the solid chamfer tool. */
export const chamferGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerUp() {
    if (edgeDotDrag) {
      edgeDotDrag = null;
      useChamferStore.getState().setSnappedVertexDot(null);
      return;
    }
    if (steerDrag) {
      const finished = steerDrag;
      steerDrag = null;
      if (!finished.moved) {
        useChamferStore.getState().toggleVertex(finished.vertex);
      }
      return;
    }
    drag = null;
    useChamferStore.getState().endDrag();
  },
};
