import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { asExprString, lengthMm, parameterContext, userLengthMm } from '../core/expressions/parameters';
import { formatUserLength } from '../core/expressions/units';
import { filletFaceRadius, type TessellatedFaceMesh, type TessellatedSolid } from '../kernel/adapter';
import { useKernelStore } from '../kernel/client';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus, snapFilletRadius } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, dragDistance, solidFaceUserData } from '../viewport/pointerMath';
import { edgeWireMidpoint, faceBoundaryEdgeRefs, filletChainRefs } from './filletGizmo';
import { findOwningFilletFeature, useFilletStore } from './filletSession';
import { useSelectionStore } from '../session/selection';
import { closestArcLengthOnPolyline, pointAlongVertexEdge, steerVertexCutAxis } from './vertexPick';
import type { VertexTargetRef } from './fillet';

interface FilletDrag {
  arrow: ExtrudeArrow;
  side: 1 | 2;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startRadius: number;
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

let drag: FilletDrag | null = null;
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

function activeFilletArrows(host: ToolGestureHost): ExtrudeArrow[] {
  if (host.filletArrows && host.filletArrows.length > 0) return host.filletArrows;
  return host.filletArrow ? [host.filletArrow] : [];
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useFilletStore.getState();
  if (!state.active || event.shiftKey) return false;
  const arrows = activeFilletArrows(host);
  const arrow = arrows.length > 0 ? arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight) : null;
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
    const vertex = state.edges.length === 0 ? (host.vertexAt?.(event) ?? null) : null;
    if (vertex) {
      state.toggleVertex(vertex);
      return true;
    }
    return false;
  }
  const side: 1 | 2 = arrow.side === 2 ? 2 : 1;
  grabDragArrow(side === 2 ? 'fillet-end' : 'fillet');
  useFilletStore.getState().beginDrag();
  let value = 0;
  try {
    const cur = useFilletStore.getState();
    const raw =
      side === 2
        ? cur.filletType === 'twoDistances'
          ? cur.distance2
          : cur.radiusEnd
        : cur.radius;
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
    startRadius: value,
    grabAlong: dragDistance(host.raycaster.ray, arrow.origin, arrow.direction, host.camera),
    screenX: screen.screenX,
    screenY: screen.screenY,
    wpp: screen.wpp,
  };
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
      const snapOn = useFilletStore.getState().vertexSnapEnabled && !event.altKey;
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
      useFilletStore.getState().setSnappedVertexDot(snappedDot);
      useFilletStore.getState().setVertexEdgeDistances(edgeDotDrag.vertexIndex, nextDists);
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
      useFilletStore.getState().setVertexCutAxis(steerDrag.index, nextAxis);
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
    const rawR = drag.startRadius + travel;
    const storeState = useFilletStore.getState();
    const maxR = storeState.filletType === 'twoDistances' ? null : storeState.maxRadiusMm;
    let nextR = rawR;

    // Physical hard stop at 0 and at maxRadiusMm with zero dead zone when pulling back.
    if (nextR <= 0) {
      nextR = 0;
      drag.x = event.clientX;
      drag.y = event.clientY;
      drag.startRadius = 0;
      if (along != null) drag.grabAlong = along;
    } else if (maxR != null && maxR > 0 && nextR >= maxR) {
      nextR = maxR;
      drag.x = event.clientX;
      drag.y = event.clientY;
      drag.startRadius = maxR;
      if (along != null) drag.grabAlong = along;
    }

    if (drag.side === 2) {
      requestDragFocus('fillet-radius-end');
      drag.arrow.travel = nextR;
      host.poseArrow?.(drag.arrow);
      const curStore = useFilletStore.getState();
      if (curStore.filletType === 'twoDistances') {
        curStore.setDistance2(formatUserLength(nextR), 'drag');
      } else {
        curStore.setRadiusEnd(formatUserLength(nextR), 'drag');
      }
    } else {
      requestDragFocus('fillet-radius');
      drag.arrow.travel = nextR;
      host.poseArrow?.(drag.arrow);
      useFilletStore.getState().setRadius(formatUserLength(nextR), 'drag');
    }
    return true;
  }
  if (!useFilletStore.getState().active) return false;
  const arrows = activeFilletArrows(host);
  const arrow = arrows.length > 0 ? arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight) : null;
  host.markArrow(arrows, arrow);
  if (arrow) {
    useFilletStore.getState().setHoveredVertex(null);
    host.setCursor('grab');
    return true;
  }
  const ball = host.vertexBallAt?.(event) ?? null;
  if (ball) {
    useFilletStore.getState().setHoveredVertex(null);
    useSelectionStore.getState().hoverCurve(null);
    host.hoverFace?.(null);
    host.setCursor('grab');
    return true;
  }
  const edgeDot = host.vertexEdgeDotAt?.(event) ?? null;
  if (edgeDot) {
    useFilletStore.getState().setHoveredVertex(null);
    useSelectionStore.getState().hoverCurve(null);
    host.hoverFace?.(null);
    host.setCursor('grab');
    return true;
  }
  const hoveredVertex = useFilletStore.getState().edges.length === 0 ? (host.vertexAt?.(event) ?? null) : null;
  useFilletStore.getState().setHoveredVertex(hoveredVertex);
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

function minDistSqPointToFaceMesh(point: THREE.Vector3, face: TessellatedFaceMesh): number {
  const pos = face.positions;
  const idx = face.indices;
  if (!pos || pos.length < 9 || !idx || idx.length < 3) return Infinity;
  const tri = new THREE.Triangle();
  const closest = new THREE.Vector3();
  let bestSq = Infinity;
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const ia = idx[i]! * 3;
    const ib = idx[i + 1]! * 3;
    const ic = idx[i + 2]! * 3;
    if (ia + 2 >= pos.length || ib + 2 >= pos.length || ic + 2 >= pos.length) continue;
    tri.a.set(pos[ia]!, pos[ia + 1]!, pos[ia + 2]!);
    tri.b.set(pos[ib]!, pos[ib + 1]!, pos[ib + 2]!);
    tri.c.set(pos[ic]!, pos[ic + 1]!, pos[ic + 2]!);
    tri.closestPointToPoint(point, closest);
    const dSq = closest.distanceToSquared(point);
    if (dSq < bestSq) bestSq = dSq;
    if (bestSq < 1e-6) break;
  }
  return bestSq;
}

function findCommittedFaceForHit(
  faceData: { bodyId?: string; faceName?: string; geomType?: string },
  hitPoint: THREE.Vector3 | undefined,
): TessellatedFaceMesh | undefined {
  const committedSolids = useKernelStore.getState().solids;
  if (committedSolids.length === 0) return undefined;
  const solid = faceData.bodyId
    ? committedSolids.find((s) => s.bodyId === faceData.bodyId)
    : undefined;

  const rawName = faceData.faceName;
  const isUnnamed = !rawName || rawName.startsWith('face_') || rawName.startsWith('preview_fillet/');
  if (!isUnnamed && rawName) {
    const searchSolids = solid ? [solid] : committedSolids;
    for (const s of searchSolids) {
      const exact = s.faces.find((f) => f.faceName === rawName);
      if (exact) return exact;
    }
    // `tessellateDragPreviewSolid` omits `#2` disambiguation suffixes that `uniqueFaceLabels` adds.
    const baseName = rawName.replace(/#\d+$/, '');
    const candidates: TessellatedFaceMesh[] = [];
    for (const s of searchSolids) {
      for (const f of s.faces) {
        if (f.faceName === baseName || f.faceName.startsWith(`${baseName}#`)) {
          candidates.push(f);
        }
      }
    }
    if (candidates.length === 1) return candidates[0];
    if (candidates.length > 1 && hitPoint) {
      let best: TessellatedFaceMesh | undefined;
      let bestSq = Infinity;
      for (const cand of candidates) {
        const dSq = minDistSqPointToFaceMesh(hitPoint, cand);
        if (dSq < bestSq) {
          bestSq = dSq;
          best = cand;
        }
      }
      if (best) return best;
    }
    return undefined;
  }

  // Never match unnamed `face_N` preview faces by index name against committed solids (indices shift
  // when the preview adds faces and can collide with an unrelated large cylinder!). Match by 3D point instead.
  if (!hitPoint || !solid) return undefined;
  let best: TessellatedFaceMesh | undefined;
  let bestSq = 0.25 * 0.25;
  for (const f of solid.faces) {
    if (f.geomType === 'plane') continue;
    const dSq = minDistSqPointToFaceMesh(hitPoint, f);
    if (dSq < bestSq) {
      bestSq = dSq;
      best = f;
    }
  }
  return best;
}

function hasScaleAfterFeature(
  doc: ReturnType<typeof useDocumentStore.getState>['document'],
  featureId: string,
): boolean {
  const limit = doc.rollbackIndex !== null ? doc.rollbackIndex : doc.features.length;
  let seen = false;
  for (let i = 0; i < limit; i += 1) {
    const f = doc.features[i];
    if (!f) continue;
    if (f.id === featureId) {
      seen = true;
      continue;
    }
    if (seen && !f.suppressed && f.type === 'solid.scale') return true;
  }
  return false;
}

function existingFilletRadius(
  faceData: { bodyId?: string; faceName?: string; geomType?: string; filletRadius?: number } | undefined,
  editingId: string | null,
  doc: ReturnType<typeof useDocumentStore.getState>['document'],
  hitPoint?: THREE.Vector3,
): { radiusMm: number; faceName?: string } | null {
  if (!faceData) return null;
  if (faceData.faceName?.startsWith('preview_fillet/')) return null;
  if (faceData.geomType === 'plane') return null;

  const committedFace = findCommittedFaceForHit(faceData, hitPoint);
  const resolvedFaceName = committedFace?.faceName ?? faceData.faceName;
  const resolvedGeomType = committedFace?.geomType ?? faceData.geomType;
  if (resolvedGeomType === 'plane') return null;

  // Prefer the owning `solid.fillet` feature's exact parametric radius whenever no subsequent
  // `solid.scale` changed the body's physical size — this is exact even on curved `revolution`
  // or G2/G3 `bspline` blends, heavy solids, and live drag previews.
  const owner = findOwningFilletFeature(resolvedFaceName, doc, resolvedGeomType, faceData.bodyId);
  const ownerRadiusMm = (() => {
    if (!owner || owner.id === editingId) return null;
    const expr = asExprString(owner.params?.radius as Parameters<typeof asExprString>[0]);
    if (!expr) return null;
    try {
      const val = lengthMm(expr, parameterContext(doc));
      return val > 0 ? val : null;
    } catch {
      return null;
    }
  })();

  if (owner && ownerRadiusMm != null && !hasScaleAfterFeature(doc, owner.id)) {
    return { radiusMm: ownerRadiusMm, faceName: resolvedFaceName };
  }

  // Scaled fillets or imported STEP/BREP fillets without an owning feature use the geometric radius.
  const direct = filletFaceRadius(faceData);
  if (direct != null) return { radiusMm: direct, faceName: resolvedFaceName };
  const committedR = filletFaceRadius(committedFace);
  if (committedR != null) return { radiusMm: committedR, faceName: resolvedFaceName };
  if (ownerRadiusMm != null) return { radiusMm: ownerRadiusMm, faceName: resolvedFaceName };
  return null;
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useFilletStore.getState();
  if (!state.active) return false;
  const doc = useDocumentStore.getState().document;
  const faceHit = host.raycaster
    .intersectObjects(host.solidGroup.children, true)
    .find(
      (hit) =>
        hit.object.visible &&
        solidFaceUserData(hit.object.userData) &&
        !host.clipPlanes?.some((plane) => plane.distanceToPoint(hit.point) < -1e-4),
    );
  const faceData = faceHit?.object.userData as
    | { bodyId?: string; faceName?: string; geomType?: string; filletRadius?: number }
    | undefined;
  const vertex = state.edges.length === 0 ? (host.vertexAt?.(event) ?? null) : null;
  if (vertex) {
    state.toggleVertex(vertex);
    return true;
  }
  const matched = existingFilletRadius(faceData, state.editingId, doc, faceHit?.point);
  const matchedRadius = matched?.radiusMm ?? null;
  // In Vertex mode (one or more corners selected), allow snapping radius from an existing fillet face,
  // otherwise only allow picking additional corners, not edges.
  if (state.vertices.length > 0) {
    if (matchedRadius != null) snapFilletRadius(matchedRadius);
    return true;
  }
  const curve = host.edgeAt?.(event) ?? null;
  const curveOccludedByFace = Boolean(
    curve?.point &&
      faceHit &&
      host.camera.position.distanceTo(new THREE.Vector3(...curve.point)) > faceHit.distance + 0.5,
  );
  // Only enter Edit Fillet when clicking directly on a curved fillet face (never hijacking a
  // hovered sharp edge — including sharp edges created where a later boss/extrude meets an
  // earlier fillet face — or jumping back into an earlier chamfer feature).
  if (state.edges.length === 0 && state.vertices.length === 0 && !state.editingId && faceData) {
    const owningFillet = findOwningFilletFeature(faceData.faceName, doc, faceData.geomType, faceData.bodyId);
    if (owningFillet) {
      const curveWire = curve
        ? (host.solids
            .find((item) => item.bodyId === curve.bodyId)
            ?.edges?.find((item) => item.edgeName === curve.edgeName) as
            | { isSmooth?: boolean; isFilletTangent?: boolean }
            | undefined)
        : undefined;
      const curveIsSharpEdge = Boolean(
        curve && !curveOccludedByFace && !curveWire?.isSmooth && !curveWire?.isFilletTangent,
      );
      if (!curveIsSharpEdge) {
        state.edit(owningFillet);
        return true;
      }
    }
  }
  // When edges are already selected and the user clicks directly on an existing fillet face,
  // match its radius instead of picking one of the fillet's smooth/tangent boundary edges
  // or a sharp edge buried behind the clicked fillet face.
  if (state.edges.length > 0 && matchedRadius != null) {
    const curveWire = curve
      ? (host.solids
          .find((item) => item.bodyId === curve.bodyId)
          ?.edges?.find((item) => item.edgeName === curve.edgeName) as
          | { isSmooth?: boolean; isFilletTangent?: boolean }
          | undefined)
      : undefined;
    const curveIsFilletBoundary =
      !curve ||
      curveOccludedByFace ||
      Boolean(curveWire?.isSmooth) ||
      Boolean(curveWire?.isFilletTangent);
    if (curveIsFilletBoundary) {
      snapFilletRadius(matchedRadius);
      return true;
    }
  }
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
    const chain = filletChainRefs(
      curve.bodyId,
      curve.edgeName,
      solid as Pick<TessellatedSolid, 'edges' | 'nameTable'>,
      state.tangentChain,
    );
    if (chain.length === 0) return true;
    state.toggleEdgeChain(chain, anchor);
    return true;
  }
  // Clicking directly on a live preview fillet face deselects that fillet edge (and its selected tangent chain).
  if (state.edges.length > 0 && faceHit && faceData?.faceName) {
    const isExplicitPreview = faceData.faceName.startsWith('preview_fillet/');
    const isUnnamedPreview = faceData.faceName.startsWith('face_');
    if (isExplicitPreview || isUnnamedPreview) {
      let radiusMm = 0;
      try {
        radiusMm = userLengthMm(state.radius || '0', parameterContext(useDocumentStore.getState().document));
      } catch {
        radiusMm = 0;
      }
      if (radiusMm > 0) {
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
        if (bestEdge && (isExplicitPreview || bestDist <= Math.max(radiusMm * 2.2, 2.5))) {
          const solid = host.solids.find((item) => item.bodyId === bestEdge.body);
          const fullChain =
            solid?.edges && solid.nameTable
              ? filletChainRefs(
                  bestEdge.body,
                  bestEdge.name,
                  solid as Pick<TessellatedSolid, 'edges' | 'nameTable'>,
                  state.tangentChain,
                )
              : [bestEdge];
          const toRemove = fullChain.filter((c) => state.edges.some((e) => e.body === c.body && e.name === c.name));
          state.toggleEdgeChain(toRemove.length > 0 ? toRemove : [bestEdge]);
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
    const chain = filletChainRefs(
      curve.bodyId,
      curve.edgeName,
      solid as Pick<TessellatedSolid, 'edges' | 'nameTable'>,
      state.tangentChain,
    );
    if (chain.length === 0) return true;
    state.toggleEdgeChain(chain, anchor);
    return true;
  }
  // Clicking a solid face inside Fillet selects/deselects all sharp boundary edges of that face.
  if (faceHit && faceData?.bodyId && faceData.faceName && matchedRadius == null) {
    const solid = host.solids.find((item) => item.bodyId === faceData.bodyId);
    if (solid?.edges && solid.nameTable) {
      const faceEdges = faceBoundaryEdgeRefs(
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
        state.toggleEdgeChain(faceEdges, anchor);
        return true;
      }
    }
  }
  if (matchedRadius != null) snapFilletRadius(matchedRadius);
  return true;
}

/** Pointer work for the fillet tool. The viewport forwards the pointer. It does not know what a radius drag means. */
export const filletGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerUp() {
    if (edgeDotDrag) {
      edgeDotDrag = null;
      useFilletStore.getState().setSnappedVertexDot(null);
      return;
    }
    if (steerDrag) {
      const finished = steerDrag;
      steerDrag = null;
      if (!finished.moved) {
        useFilletStore.getState().toggleVertex(finished.vertex);
      }
      return;
    }
    if (drag) {
      drag = null;
      useFilletStore.getState().endDrag();
    }
  },
};
