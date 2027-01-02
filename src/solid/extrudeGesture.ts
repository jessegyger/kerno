import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, userLengthMm } from '../core/expressions/parameters';
import { formatUserLength } from '../core/expressions/units';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { loopCentroid, SketchLoop } from '../sketch/loops';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { useSelectionStore } from '../session/selection';
import { frameVectors, fromPlaneUv, worldUnitsPerPixel } from '../viewport/planes';
import { arrowUnderPointer, bodyExtentAlong, dragDistance, faceFootprintBox, faceFromHit, meetingGaps, outlineOnFace, solidFaceUserData } from '../viewport/pointerMath';
import { loopUnderPointer } from '../viewport/regionPointer';
import { extrudeFaceSnap, faceSnapDistance } from './drag';
import { faceSweepHitsOther, sweepHitsSolid } from './infer';
import { landOnMeetingPlane, MEET_SNAP_MM } from './meet';
import { effectiveFaceBinding, samePickedFace, useExtrudeStore } from './session';
import { findOwningFilletFeature, useFilletStore } from './filletSession';
import { isAlignedWithPrintUp, resolveToolPrintContext, snapMmToLayerHeight } from '../print/printToolMath';

interface ExtrudeDrag {
  side: 1 | 2;
  origin: THREE.Vector3;
  normal: THREE.Vector3;
  x: number;
  y: number;
  value: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let drag: ExtrudeDrag | null = null;

function profilesCut(regions: SketchLoop[], reach: number, host: ToolGestureHost): boolean {
  if (regions.length === 0 || Math.abs(reach) < 1e-6) return false;
  const frame = frameVectors(regions[0].plane, regions[0].placement);
  const faces = host.solids.flatMap((solid) => solid.faces);
  return sweepHitsSolid(
    faces,
    [frame.origin.x, frame.origin.y, frame.origin.z],
    [frame.x.x, frame.x.y, frame.x.z],
    [frame.y.x, frame.y.y, frame.y.z],
    [frame.normal.x, frame.normal.y, frame.normal.z],
    regions.map((loop) => ({ uv: loop.uv, holes: loop.holes })),
    reach,
  );
}

function grabArrow(event: ToolPointer, host: ToolGestureHost): boolean {
  const arrow = arrowUnderPointer(host.raycaster, host.arrows, host.camera, host.pickHeight);
  if (!arrow) return false;
  host.setArcCenter?.(null);
  useSelectionStore.getState().hoverCurve(null);
  grabDragArrow(arrow.side === 2 ? 'extrude-2' : 'extrude');
  const tool = useExtrudeStore.getState();
  let value = 0;
  try {
    const ctx = parameterContext(useDocumentStore.getState().document);
    value = userLengthMm((arrow.side === 2 ? tool.distance2 : tool.distance) || '0', ctx);
  } catch {
    value = 0;
  }
  const side: 1 | 2 = arrow.side === 2 ? 2 : 1;
  const dragAxis = side === 2 ? arrow.direction.clone().normalize() : arrow.normal;
  const head = arrow.origin.clone().project(host.camera);
  const tip = arrow.origin.clone().add(dragAxis).project(host.camera);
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
  drag = {
    side,
    origin: arrow.origin,
    normal: dragAxis,
    x: event.clientX,
    y: event.clientY,
    value,
    grabAlong: dragDistance(host.raycaster.ray, arrow.origin, dragAxis, host.camera),
    screenX,
    screenY,
    wpp,
  };
  return true;
}

/** The solid face under the pointer. A click takes it as a profile or a snap target. */
function faceUnderPointer(host: ToolGestureHost): THREE.Intersection | null {
  const hits = host.raycaster.intersectObjects(host.solidGroup.children, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData)) ?? null;
}

/** The key the viewport lights for a face: its pick token, else its name. */
function faceKeyOf(hit: THREE.Intersection | null): string | null {
  const token = hit?.object.userData?.pickToken;
  if (typeof token === 'string' && token) return token;
  const named = hit?.object.userData?.faceName;
  return typeof named === 'string' && named ? named : null;
}

/** A region on the plane of the chosen profile: a click on it extends the profile, not the distance. */
function coplanarWithChosen(
  chosen: SketchLoop | undefined,
  region: { loop: SketchLoop; dist: number },
  faceHit: THREE.Intersection | null,
): boolean {
  if (!chosen) return false;
  if (faceHit && region.dist > faceHit.distance + 0.5) return false;
  const chosenFrame = frameVectors(chosen.plane, chosen.placement);
  const regionFrame = frameVectors(region.loop.plane, region.loop.placement);
  if (Math.abs(chosenFrame.normal.dot(regionFrame.normal)) < 0.999) return false;
  const regionPt = fromPlaneUv(loopCentroid(region.loop.uv), region.loop.plane, region.loop.placement);
  return Math.abs(regionPt.sub(chosenFrame.origin).dot(chosenFrame.normal)) <= 0.5;
}

function hasNonZeroLength(expr: string): boolean {
  const trimmed = expr.trim();
  if (!trimmed) return false;
  try {
    const ctx = parameterContext(useDocumentStore.getState().document);
    return Math.abs(userLengthMm(trimmed, ctx)) > 1e-6;
  } catch {
    return true;
  }
}

function extrudeStarted(tool: ReturnType<typeof useExtrudeStore.getState>): boolean {
  return hasNonZeroLength(tool.distance) || (tool.span === 'two' && hasNonZeroLength(tool.distance2));
}

function snapExtrudeToWorldPoint(
  point: THREE.Vector3,
  origin: THREE.Vector3,
  normal: THREE.Vector3,
  tool: ReturnType<typeof useExtrudeStore.getState>,
  host: ToolGestureHost,
): boolean {
  const signed = point.clone().sub(origin).dot(normal);
  const snap = faceSnapDistance(signed);
  if (snap == null) return false;
  const pullFaces = tool.faces.length > 0 ? tool.faces : tool.face ? [tool.face] : [];
  const srcBox = faceFootprintBox(host.solids, pullFaces, normal);
  const raw = tool.span === 'symmetric' ? Math.abs(snap) : snap;
  const landed =
    tool.span === 'symmetric'
      ? raw
      : landOnMeetingPlane(raw, meetingGaps(host.solids, origin, normal, srcBox), MEET_SNAP_MM);
  tool.setDistance(formatUserLength(landed), 'snap', null);
  const chosenLoops = host.loops.filter((loop) => host.selectedLoopKeys.includes(loop.key));
  if (tool.span === 'symmetric') {
    const reach = Math.abs(landed);
    tool.nudgeOperation(reach, profilesCut(chosenLoops, reach, host) || profilesCut(chosenLoops, -reach, host));
  } else {
    const hitsOther = tool.pullMode !== 'push-pull' && faceSweepHitsOther(host.solids, pullFaces, landed);
    tool.nudgeOperation(landed, hitsOther || (!tool.face && profilesCut(chosenLoops, landed, host)));
  }
  return true;
}

function facesCoplanarSameNormal(
  a: { origin: [number, number, number]; normal: [number, number, number] },
  b: { origin: [number, number, number]; normal: [number, number, number] },
): boolean {
  const na = new THREE.Vector3(...a.normal);
  const nb = new THREE.Vector3(...b.normal);
  if (na.lengthSq() < 1e-8 || nb.lengthSq() < 1e-8) return false;
  na.normalize();
  nb.normalize();
  if (na.dot(nb) < 0.999) return false;
  const delta = new THREE.Vector3(
    b.origin[0] - a.origin[0],
    b.origin[1] - a.origin[1],
    b.origin[2] - a.origin[2],
  );
  return Math.abs(delta.dot(na)) <= 0.5;
}

function clickExtrude(event: ToolPointer, host: ToolGestureHost) {
  const region = loopUnderPointer(host.raycaster, host.loops);
  const faceHit = faceUnderPointer(host);
  const modifying = event.shiftKey || event.ctrlKey || event.metaKey || Boolean(event.touchShift);
  const tool = useExtrudeStore.getState();
  const chosen = host.loops.find((loop) => host.selectedLoopKeys.includes(loop.key));
  const baseFace = tool.face ?? tool.faces[0] ?? null;
  const hasFace = Boolean(baseFace);
  const started = extrudeStarted(tool);
  const coplanar = !!region && coplanarWithChosen(chosen, region, faceHit);
  // When a profile or face is already chosen, clicking a 3D corner vertex (including inner/saddle
  // corners on angled walls) or edge snaps the extrude / push-pull distance straight to its
  // projection along the extrude axis.
  if (!modifying && (chosen || hasFace)) {
    const frame = chosen ? frameVectors(chosen.plane, chosen.placement) : null;
    const origin = frame ? frame.origin : new THREE.Vector3(...baseFace!.origin);
    const normal = frame ? frame.normal : new THREE.Vector3(...baseFace!.normal).normalize();
    const vertexHit = (host.snapVertexAt ?? host.vertexAt)?.(event) ?? null;
    const vertexPt = vertexHit ? new THREE.Vector3(...vertexHit.point) : null;
    const vertexValid = Boolean(vertexPt && Math.abs(vertexPt.clone().sub(origin).dot(normal)) > 0.05);
    const edgeHit = !vertexValid ? (host.edgeAt?.(event) ?? null) : null;
    const targetPt = vertexValid
      ? vertexPt
      : edgeHit?.point
        ? new THREE.Vector3(...edgeHit.point)
        : null;
    if (targetPt) {
      const signed = targetPt.clone().sub(origin).dot(normal);
      if (Math.abs(signed) > 0.05 && snapExtrudeToWorldPoint(targetPt, origin, normal, tool, host)) {
        host.setArcCenter?.(null);
        useSelectionStore.getState().hoverCurve(null);
        return;
      }
    }
  }
  if (region && (modifying || (!chosen && !hasFace) || coplanar)) {
    useSelectionStore.getState().selectFeature(null);
    useSelectionStore.getState().clickRegion(region.loop.key, modifying || coplanar);
    useExtrudeStore.getState().setFace(null);
    return;
  }
  if (modifying && faceHit) {
    const picked = faceFromHit(faceHit);
    if (picked) {
      picked.outline = outlineOnFace(faceHit, picked.origin, picked.normal);
      host.rememberFace(picked);
      useExtrudeStore.getState().toggleFace(picked);
    }
    return;
  }
  // Plain-clicking an already-selected face repositions the 3D arrow handle right to the
  // new click point when 1 face is selected, or on any same-normal selected face once
  // dragging has started (without resetting distance, operation, or face refs).
  if (!modifying && !chosen && faceHit && hasFace) {
    const picked = faceFromHit(faceHit);
    const current = tool.faces.length > 0 ? tool.faces : tool.face ? [tool.face] : [];
    if (
      picked &&
      (current.length === 1 || started) &&
      current.some((item) => samePickedFace(item, picked))
    ) {
      useExtrudeStore.getState().repositionFaceOrigin(picked.origin, picked);
      return;
    }
  }
  // Before extruding (distance at zero), a plain click on another coplanar face on the exact
  // same plane and normal adds/toggles it. Clicking a face on a different plane (such as a
  // back wall for a cut distance) snaps distance immediately; hold Shift/Ctrl/Cmd+click to
  // multi-select faces on different planes or opposite walls.
  if (!modifying && !chosen && faceHit && hasFace && !started) {
    const picked = faceFromHit(faceHit);
    const current = tool.faces.length > 0 ? tool.faces : tool.face ? [tool.face] : [];
    const axis = current[0];
    if (
      picked &&
      axis &&
      facesCoplanarSameNormal(axis, picked) &&
      (!current.some((item) => samePickedFace(item, picked)) || current.length > 1)
    ) {
      picked.outline = outlineOnFace(faceHit, picked.origin, picked.normal);
      host.rememberFace(picked);
      useExtrudeStore.getState().toggleFace(picked);
      return;
    }
  }
  if (!modifying && (chosen || hasFace) && (faceHit || region)) {
    const frame = chosen ? frameVectors(chosen.plane, chosen.placement) : null;
    const origin = frame ? frame.origin : new THREE.Vector3(...tool.face!.origin);
    const normal = frame ? frame.normal : new THREE.Vector3(...tool.face!.normal).normalize();
    const point = faceHit ? faceHit.point : fromPlaneUv(loopCentroid(region!.loop.uv), region!.loop.plane, region!.loop.placement);
    const signed = point.clone().sub(origin).dot(normal);
    const picked = faceHit ? faceFromHit(faceHit) : null;
    const extent = faceHit ? bodyExtentAlong(faceHit, origin, normal) : null;
    // Only a cut is allowed to run out the far side of the clicked body; a join stops
    // on the face that was clicked.
    const snap =
      picked && extent
        ? extrudeFaceSnap(
            signed,
            Math.abs(new THREE.Vector3(...picked.normal).dot(normal)),
            extent[0],
            extent[1],
            tool.operation === 'cut',
          )
        : faceSnapDistance(signed);
    if (snap != null) {
      const pullFaces = tool.faces.length > 0 ? tool.faces : tool.face ? [tool.face] : [];
      const srcBox = faceFootprintBox(host.solids, pullFaces, normal);
      const raw = tool.span === 'symmetric' ? Math.abs(snap) : snap;
      const landed = tool.span === 'symmetric' ? raw : landOnMeetingPlane(raw, meetingGaps(host.solids, origin, normal, srcBox), MEET_SNAP_MM);
      const landedOnPicked =
        !tool.face &&
        tool.span === 'one' &&
        !!picked?.ref &&
        Math.abs(snap - signed) < 0.05;
      tool.setDistance(formatUserLength(landed), 'snap', landedOnPicked ? picked : null);
      const chosenLoops = host.loops.filter((loop) => host.selectedLoopKeys.includes(loop.key));
      if (tool.span === 'symmetric') {
        const reach = Math.abs(landed);
        tool.nudgeOperation(reach, profilesCut(chosenLoops, reach, host) || profilesCut(chosenLoops, -reach, host));
      } else {
        const hitsOther = tool.pullMode !== 'push-pull' && faceSweepHitsOther(host.solids, pullFaces, landed);
        tool.nudgeOperation(landed, hitsOther || (!tool.face && profilesCut(chosenLoops, landed, host)));
      }
    }
    return;
  }
  if (faceHit) {
    const picked = faceFromHit(faceHit);
    if (picked) {
      const doc = useDocumentStore.getState().document;
      const owningFillet = findOwningFilletFeature(picked.faceName, doc, undefined, picked.bodyId);
      if (owningFillet) {
        useExtrudeStore.getState().close();
        useFilletStore.getState().edit(owningFillet);
        return;
      }
      picked.outline = outlineOnFace(faceHit, picked.origin, picked.normal);
      host.rememberFace(picked);
      useExtrudeStore.getState().setFace(picked);
    }
  }
}

/**
 * Extrude pointer work. The viewport asks the registered tool.
 * Fillet, face pull, and arc snaps do not come through here.
 */
export const extrudeGesture: ToolGesture = {
  pointerDown(event, host) {
    if (!useExtrudeStore.getState().active) return false;
    if (!event.shiftKey && grabArrow(event, host)) return true;
    clickExtrude(event, host);
    return true;
  },

  pointerMove(event, host) {
    if (drag) {
      const along = dragDistance(host.raycaster.ray, drag.origin, drag.normal, host.camera);
      const travel =
        along != null && drag.grabAlong != null
          ? along - drag.grabAlong
          : ((event.clientX - drag.x) * drag.screenX + (event.clientY - drag.y) * drag.screenY) * drag.wpp;
      requestDragFocus(drag.side === 2 ? 'extrude-distance-2' : 'extrude-distance');
      const tool = useExtrudeStore.getState();
      const applyLayerSnap = (mm: number): number => {
        if (!tool.layerSnap) return mm;
        const doc = useDocumentStore.getState().document;
        const ctx = resolveToolPrintContext(doc, tool.face?.bodyId ?? null);
        if (!ctx) return mm;
        if (!isAlignedWithPrintUp([drag!.normal.x, drag!.normal.y, drag!.normal.z], ctx.upAxis)) return mm;
        return snapMmToLayerHeight(mm, ctx.layerHeightMm);
      };
      if (drag.side === 2) {
        tool.setDistance2(formatUserLength(applyLayerSnap(Math.max(0, drag.value + travel))));
        return true;
      }
      if (tool.face && effectiveFaceBinding(tool)?.kind === 'sketch-curve') {
        const signed = applyLayerSnap(drag.value + travel);
        tool.setDistance(formatUserLength(signed));
        return true;
      }
      const signed = applyLayerSnap(drag.value + travel);
      if (tool.span === 'symmetric') {
        tool.setDistance(formatUserLength(Math.abs(signed)));
        const chosen = host.loops.filter((loop) => host.selectedLoopKeys.includes(loop.key));
        const reach = Math.abs(signed);
        tool.nudgeOperation(reach, profilesCut(chosen, reach, host) || profilesCut(chosen, -reach, host));
      } else {
        const pullFaces = tool.faces.length > 0 ? tool.faces : tool.face ? [tool.face] : [];
        tool.setDistance(formatUserLength(signed));
        const chosen = host.loops.filter((loop) => host.selectedLoopKeys.includes(loop.key));
        const hitsOther = tool.pullMode !== 'push-pull' && faceSweepHitsOther(host.solids, pullFaces, signed);
        tool.nudgeOperation(signed, hitsOther || (!tool.face && profilesCut(chosen, signed, host)));
      }
      return true;
    }
    if (!useExtrudeStore.getState().active) return false;
    const arrow = arrowUnderPointer(host.raycaster, host.arrows, host.camera, host.pickHeight);
    host.markArrow(host.arrows, arrow);
    // The arrow is grabbed before a face is clicked, so it takes the pointer.
    const faceHit = arrow ? null : faceUnderPointer(host);
    const region = loopUnderPointer(host.raycaster, host.loops);
    const tool = useExtrudeStore.getState();
    const chosen = host.loops.find((loop) => host.selectedLoopKeys.includes(loop.key));
    const baseFace = tool.face ?? tool.faces[0] ?? null;
    const hasProfile = Boolean(chosen || baseFace);
    const modifying = event.shiftKey || event.ctrlKey || event.metaKey || Boolean(event.touchShift);
    // Light what the next click takes, so the snap target is known before clicking it.
    // A region wins only where a click extends the profile instead of setting the distance.
    const regionWins =
      !!region && (modifying || !hasProfile || coplanarWithChosen(chosen, region, faceHit));
    let cornerOrEdgeSnap = false;
    if (!arrow && !modifying && hasProfile) {
      const frame = chosen ? frameVectors(chosen.plane, chosen.placement) : null;
      const origin = frame ? frame.origin : new THREE.Vector3(...baseFace!.origin);
      const normal = frame ? frame.normal : new THREE.Vector3(...baseFace!.normal).normalize();
      const vertexHit = (host.snapVertexAt ?? host.vertexAt)?.(event) ?? null;
      const vertexPt = vertexHit ? new THREE.Vector3(...vertexHit.point) : null;
      const vertexValid = Boolean(vertexPt && Math.abs(vertexPt.clone().sub(origin).dot(normal)) > 0.05);
      const edgeHit = !vertexValid ? (host.edgeAt?.(event) ?? null) : null;
      if (vertexValid && vertexPt) {
        cornerOrEdgeSnap = true;
        useSelectionStore.getState().hoverRegion(null);
        useSelectionStore.getState().hoverCurve(null);
        host.hoverFace?.(null);
        host.setArcCenter?.(vertexPt);
      } else if (edgeHit?.point) {
        const pt = new THREE.Vector3(...edgeHit.point);
        if (Math.abs(pt.clone().sub(origin).dot(normal)) > 0.05) {
          cornerOrEdgeSnap = true;
          useSelectionStore.getState().hoverRegion(null);
          useSelectionStore.getState().hoverCurve({
            kind: 'edge',
            bodyId: edgeHit.bodyId,
            edgeName: edgeHit.edgeName,
          });
          host.hoverFace?.(null);
          host.setArcCenter?.(null);
        }
      }
    }
    if (!cornerOrEdgeSnap) {
      host.setArcCenter?.(null);
      useSelectionStore.getState().hoverCurve(null);
      if (regionWins) {
        useSelectionStore.getState().hoverRegion(region!.loop.key);
        host.hoverFace?.(null);
      } else if (faceHit) {
        useSelectionStore.getState().hoverRegion(null);
        host.hoverFace?.(faceKeyOf(faceHit));
      } else if (region) {
        useSelectionStore.getState().hoverRegion(region.loop.key);
        host.hoverFace?.(null);
      } else {
        useSelectionStore.getState().hoverRegion(null);
        host.hoverFace?.(null);
      }
    }
    if (arrow) host.setCursor('grab');
    else if (cornerOrEdgeSnap || faceHit || region) host.setCursor('pointer');
    else if (host.cursor() === 'grab' || host.cursor() === 'pointer') host.setCursor('');
    return true;
  },

  pointerUp() {
    drag = null;
  },
};
