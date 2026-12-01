import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { useSelectionStore } from '../session/selection';
import { snapRotationAngle } from '../solid/moveSnap';
import { requestDragFocus } from '../ui/dragInput';
import { isPlanarFace } from '../viewport/facePullMesh';
import { fromPlaneUv, hoverOriginPlane, PLANE_FRAME, rayPointOnPlane, toPlaneUv } from '../viewport/planes';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { placementFromDatum, useAssetPlaceStore, type AssetTransformSnapshot } from './assetPlaceSession';
import type { ToolGesture, ToolGestureHost, ToolPointer } from './gesture';
import { sketchById } from './model';
import { sketchPlaneBeatsFace, sketchPlaneUnderRay, type SketchPlaneTarget } from './planePick';
import { placementOnFace } from './placement';
import type { Uv } from './snaps';
import { useSketchStore, type PlaneId } from './store';

export type AssetHandleKind =
  | { kind: 'corner'; corner: 0 | 1 | 2 | 3 }
  | { kind: 'edge'; edge: 'right' | 'top' | 'left' | 'bottom' }
  | { kind: 'rotate' }
  | { kind: 'axis'; axis: 0 | 1 }
  | { kind: 'move' };

export interface AssetBoxHandle {
  handle: AssetHandleKind;
  uv: Uv;
}

export function localToUv(center: Uv, angleDeg: number, lx: number, ly: number): Uv {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [center[0] + lx * c - ly * s, center[1] + lx * s + ly * c];
}

export function uvToLocal(center: Uv, angleDeg: number, uv: Uv): Uv {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = uv[0] - center[0];
  const dy = uv[1] - center[1];
  return [dx * c + dy * s, -dx * s + dy * c];
}

export function assetBoxGeometry(center: Uv, widthMm: number, heightMm: number, angleDeg: number, wpp: number) {
  const hw = widthMm * 0.5;
  const hh = heightMm * 0.5;
  const rotateOffset = Math.max(heightMm * 0.16, wpp * 26, 2.5);
  const arrowLen = Math.max(wpp * 30, 3.5);
  const corners: Uv[] = [
    localToUv(center, angleDeg, -hw, -hh),
    localToUv(center, angleDeg, hw, -hh),
    localToUv(center, angleDeg, hw, hh),
    localToUv(center, angleDeg, -hw, hh),
  ];
  const handles: AssetBoxHandle[] = [
    { handle: { kind: 'corner', corner: 0 }, uv: corners[0] },
    { handle: { kind: 'corner', corner: 1 }, uv: corners[1] },
    { handle: { kind: 'corner', corner: 2 }, uv: corners[2] },
    { handle: { handle: undefined } as unknown as AssetHandleKind, uv: corners[3] },
  ];
  // Cleanly build full handle list
  const allHandles: AssetBoxHandle[] = [
    { handle: { kind: 'corner', corner: 0 }, uv: corners[0] },
    { handle: { kind: 'corner', corner: 1 }, uv: corners[1] },
    { handle: { kind: 'corner', corner: 2 }, uv: corners[2] },
    { handle: { kind: 'corner', corner: 3 }, uv: corners[3] },
    { handle: { kind: 'edge', edge: 'right' }, uv: localToUv(center, angleDeg, hw, 0) },
    { handle: { kind: 'edge', edge: 'top' }, uv: localToUv(center, angleDeg, 0, hh) },
    { handle: { kind: 'edge', edge: 'left' }, uv: localToUv(center, angleDeg, -hw, 0) },
    { handle: { kind: 'edge', edge: 'bottom' }, uv: localToUv(center, angleDeg, 0, -hh) },
    { handle: { kind: 'rotate' }, uv: localToUv(center, angleDeg, 0, hh + rotateOffset) },
    { handle: { kind: 'axis', axis: 0 }, uv: [center[0] + arrowLen, center[1]] },
    { handle: { kind: 'axis', axis: 1 }, uv: [center[0], center[1] + arrowLen] },
  ];
  void handles;
  return {
    corners,
    handles: allHandles,
    rotateStem: [localToUv(center, angleDeg, 0, hh), localToUv(center, angleDeg, 0, hh + rotateOffset)] as [Uv, Uv],
    moveArrows: [
      { axis: 0 as const, from: center, to: [center[0] + arrowLen, center[1]] as Uv },
      { axis: 1 as const, from: center, to: [center[0], center[1] + arrowLen] as Uv },
    ],
  };
}

type ActiveAssetDrag =
  | {
      kind: 'move';
      startUv: Uv;
      startCenter: Uv;
    }
  | {
      kind: 'axis';
      axis: 0 | 1;
      startUv: Uv;
      startCenter: Uv;
    }
  | {
      kind: 'rotate';
      center: Uv;
      startPointerAngle: number;
      startAngleDeg: number;
    }
  | {
      kind: 'corner';
      anchorUv: Uv;
      sx: number;
      sy: number;
      startW: number;
      startH: number;
      angleDeg: number;
    }
  | {
      kind: 'edge';
      edge: 'right' | 'top' | 'left' | 'bottom';
      anchorUv: Uv;
      axisDir: Uv;
      startW: number;
      startH: number;
    };

let activeDrag: ActiveAssetDrag | null = null;
let dragStartSnapshot: AssetTransformSnapshot | null = null;

function setRayFromEvent(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!host.dom) return false;
  const rect = host.dom.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  host.raycaster.setFromCamera(ndc, host.camera);
  return true;
}

function wppAtPoint(host: ToolGestureHost, pt: THREE.Vector3): number {
  const dist = Math.max(host.camera.position.distanceTo(pt), 0.1);
  if (host.camera instanceof THREE.PerspectiveCamera) {
    return (2 * dist * Math.tan((host.camera.fov * Math.PI) / 360)) / Math.max(host.viewHeight, 1);
  }
  if (host.camera instanceof THREE.OrthographicCamera) {
    return (host.camera.top - host.camera.bottom) / (host.camera.zoom * Math.max(host.viewHeight, 1));
  }
  return 0.1;
}

function worldToScreen(world: THREE.Vector3, host: ToolGestureHost): { x: number; y: number } | null {
  if (!host.dom) return null;
  const rect = host.dom.getBoundingClientRect();
  const projected = world.clone().project(host.camera);
  return {
    x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
    y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
  };
}

function hitConstructionPlane(host: ToolGestureHost): { id: string; distance: number } | null {
  if (!host.constructionPlaneGroup) return null;
  const hits = host.raycaster.intersectObjects(host.constructionPlaneGroup.children, true);
  for (const hit of hits) {
    const id = hit.object.userData?.constructionPlaneId as string | undefined;
    if (id) return { id, distance: hit.distance };
  }
  return null;
}

function hitPlanarSolidFace(host: ToolGestureHost): THREE.Intersection | null {
  const faceHits = intersectUnclipped(
    host.raycaster,
    host.solidGroup.children,
    host.clipPlanes ?? [],
    true,
  );
  for (const hit of faceHits) {
    if (!solidFaceUserData(hit.object.userData)) continue;
    const bodyId = hit.object.userData?.bodyId as string | undefined;
    const faceName = hit.object.userData?.faceName as string | undefined;
    const pickToken = hit.object.userData?.pickToken as string | undefined;
    const geomType = hit.object.userData?.geomType as string | undefined;
    if (geomType === 'plane') return hit;
    const solid = host.solids.find((s) => s.bodyId === bodyId);
    const face = solid?.faces.find((f) => {
      const tf = f as { pickToken?: string; faceName?: string };
      return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
    });
    if (!face || isPlanarFace(face as Parameters<typeof isPlanarFace>[0])) return hit;
    return null;
  }
  return null;
}

function closedSketchPlane(host: ToolGestureHost): SketchPlaneTarget | null {
  return sketchPlaneUnderRay(host.raycaster, host.loops, useDocumentStore.getState().document);
}

function takeSketchPlane(host: ToolGestureHost, target: SketchPlaneTarget): void {
  const store = useAssetPlaceStore.getState();
  host.hoverFace?.(null);
  host.setCursor('');
  const choice = target.choice;
  if (choice.kind === 'origin') {
    const frame = PLANE_FRAME[choice.plane];
    host.alignView?.(frame.normal.clone(), frame.up.clone());
    const hit = rayPointOnPlane(host.raycaster, choice.plane, null);
    store.lockTargetPlane({
      plane: choice.plane,
      placement: null,
      host: null,
      center: hit ? toPlaneUv(hit, choice.plane, null) : [0, 0],
    });
    return;
  }
  if (choice.kind === 'datum') {
    const datum = useDocumentStore.getState().document.datums[choice.id];
    if (!datum || datum.kind !== 'plane') return;
    const built = placementFromDatum(datum.origin, datum.direction);
    const hit = rayPointOnPlane(host.raycaster, built.plane, built.placement);
    store.lockTargetPlane({
      plane: built.plane,
      placement: built.placement,
      planeDatumId: choice.id,
      center: hit ? toPlaneUv(hit, built.plane, built.placement) : [0, 0],
    });
    return;
  }
  const built = placementOnFace(choice.origin, choice.normal);
  const hit = rayPointOnPlane(host.raycaster, built.plane, built.placement);
  store.lockTargetPlane({
    plane: built.plane,
    placement: built.placement,
    host: choice.faceRef ?? null,
    center: hit ? toPlaneUv(hit, built.plane, built.placement) : [0, 0],
  });
}

function pickPlaneMove(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!setRayFromEvent(event, host)) return true;
  const cpHit = hitConstructionPlane(host);
  const faceHit = hitPlanarSolidFace(host);
  const sketchHit = closedSketchPlane(host);

  if (
    cpHit &&
    (!faceHit || cpHit.distance <= faceHit.distance + 0.05) &&
    (!sketchHit || cpHit.distance <= sketchHit.dist + 0.05)
  ) {
    useSelectionStore.getState().hoverFeature(cpHit.id);
    useSelectionStore.getState().hoverRegion(null);
    host.hoverFace?.(null);
    if (host.originGroup) hoverOriginPlane(host.originGroup, null);
    host.setCursor('pointer');
    return true;
  }

  useSelectionStore.getState().hoverFeature(null);
  const showOrigin = useAssetPlaceStore.getState().showOrigin;
  if (host.originGroup) {
    const hits = showOrigin ? host.raycaster.intersectObjects(host.originGroup.children, true) : [];
    const planeHit = hits.find((hit) => hit.object.userData?.originPlane);
    const plane = planeHit?.object.userData.originPlane as PlaneId | undefined;
    hoverOriginPlane(host.originGroup, plane ?? null);
    if (planeHit && plane && !sketchPlaneBeatsFace(sketchHit?.dist ?? null, planeHit.distance)) {
      useSelectionStore.getState().hoverRegion(null);
      host.hoverFace?.(null);
      host.setCursor('pointer');
      return true;
    }
  }

  if (sketchHit && sketchPlaneBeatsFace(sketchHit.dist, faceHit?.distance ?? null)) {
    useSelectionStore.getState().hoverRegion(sketchHit.loopKey);
    host.hoverFace?.(null);
    if (host.originGroup) hoverOriginPlane(host.originGroup, null);
    host.setCursor('pointer');
    return true;
  }
  useSelectionStore.getState().hoverRegion(null);

  if (faceHit) {
    const token = faceHit.object.userData?.pickToken;
    const named = faceHit.object.userData?.faceName;
    const faceKey =
      typeof token === 'string' && token ? token : typeof named === 'string' && named ? named : null;
    host.hoverFace?.(faceKey);
    host.setCursor(faceKey ? 'pointer' : 'default');
  } else {
    host.hoverFace?.(null);
    host.setCursor('default');
  }
  return true;
}

function pickPlaneDown(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!setRayFromEvent(event, host)) return true;
  const store = useAssetPlaceStore.getState();
  const cpHit = hitConstructionPlane(host);
  const faceHit = hitPlanarSolidFace(host);
  const sketchHit = closedSketchPlane(host);

  if (
    cpHit &&
    (!faceHit || cpHit.distance <= faceHit.distance + 0.05) &&
    (!sketchHit || cpHit.distance <= sketchHit.dist + 0.05)
  ) {
    const doc = useDocumentStore.getState().document;
    const datum = doc.datums[cpHit.id];
    if (datum && datum.kind === 'plane') {
      const built = placementFromDatum(datum.origin, datum.direction);
      host.hoverFace?.(null);
      host.setCursor('');
      store.lockTargetPlane({
        plane: built.plane,
        placement: built.placement,
        planeDatumId: cpHit.id,
        center: [0, 0],
      });
    }
    return true;
  }

  if (store.showOrigin && host.originGroup) {
    const hits = host.raycaster.intersectObjects(host.originGroup.children, true);
    const planeHit = hits.find((hit) => hit.object.userData?.originPlane);
    const plane = planeHit?.object.userData.originPlane as PlaneId | undefined;
    if (planeHit && plane && !sketchPlaneBeatsFace(sketchHit?.dist ?? null, planeHit.distance)) {
      const frame = PLANE_FRAME[plane];
      host.hoverFace?.(null);
      host.setCursor('');
      host.alignView?.(frame.normal.clone(), frame.up.clone());
      store.lockTargetPlane({ plane, placement: null, host: null, center: [0, 0] });
      return true;
    }
  }

  if (sketchHit && sketchPlaneBeatsFace(sketchHit.dist, faceHit?.distance ?? null)) {
    takeSketchPlane(host, sketchHit);
    return true;
  }

  const picked = faceHit ? faceFromHit(faceHit) : null;
  if (picked && faceHit) {
    const built = placementOnFace(picked.origin, picked.normal);
    const hitPt = faceHit.point;
    const center = toPlaneUv(hitPt, built.plane, built.placement);
    host.hoverFace?.(null);
    host.setCursor('');
    store.lockTargetPlane({
      plane: built.plane,
      placement: built.placement,
      host: picked.ref,
      center,
    });
  }
  return true;
}

function hitHandle(
  event: ToolPointer,
  host: ToolGestureHost,
  uv: Uv | null,
): AssetHandleKind | null {
  const s = useAssetPlaceStore.getState();
  const centerWorld = fromPlaneUv(s.center, s.plane, s.placement);
  const wpp = wppAtPoint(host, centerWorld);
  const geom = assetBoxGeometry(s.center, s.widthMm, s.heightMm, s.angleDeg, wpp);

  if (host.dom) {
    let best: AssetHandleKind | null = null;
    let bestDist = 15;
    for (const item of geom.handles) {
      const world = fromPlaneUv(item.uv, s.plane, s.placement);
      const scr = worldToScreen(world, host);
      if (!scr) continue;
      const d = Math.hypot(scr.x - event.clientX, scr.y - event.clientY);
      if (d <= bestDist) {
        bestDist = d;
        best = item.handle;
      }
    }
    if (best) return best;
  }

  if (uv) {
    const [lx, ly] = uvToLocal(s.center, s.angleDeg, uv);
    if (Math.abs(lx) <= s.widthMm * 0.5 && Math.abs(ly) <= s.heightMm * 0.5) {
      return { kind: 'move' };
    }
  }
  return null;
}

function cursorForHandle(h: AssetHandleKind | null): string {
  if (!h) return 'default';
  if (h.kind === 'move' || h.kind === 'axis') return 'move';
  if (h.kind === 'rotate') return 'grab';
  if (h.kind === 'corner') return h.corner === 0 || h.corner === 2 ? 'nesw-resize' : 'nwse-resize';
  return h.edge === 'left' || h.edge === 'right' ? 'ew-resize' : 'ns-resize';
}

export const assetPlaceGesture: ToolGesture = {
  claimPointerDown(event, host) {
    const s = useAssetPlaceStore.getState();
    if (!s.active) return false;
    if (s.step === 'pick-plane') return pickPlaneDown(event, host);

    if (!setRayFromEvent(event, host)) return false;
    const hit = rayPointOnPlane(host.raycaster, s.plane, s.placement);
    const hitUv = hit ? toPlaneUv(hit, s.plane, s.placement) : null;
    const h = hitHandle(event, host, hitUv);
    if (!h || !hitUv) return false;
    dragStartSnapshot = s.captureSnapshot();

    if (h.kind === 'move') {
      activeDrag = { kind: 'move', startUv: hitUv, startCenter: [...s.center] };
      requestDragFocus('asset-x');
      host.setCursor('grabbing');
      return true;
    }

    if (h.kind === 'axis') {
      activeDrag = { kind: 'axis', axis: h.axis, startUv: hitUv, startCenter: [...s.center] };
      requestDragFocus(h.axis === 0 ? 'asset-x' : 'asset-y');
      host.setCursor('grabbing');
      return true;
    }

    if (h.kind === 'rotate') {
      activeDrag = {
        kind: 'rotate',
        center: [...s.center],
        startPointerAngle: Math.atan2(hitUv[1] - s.center[1], hitUv[0] - s.center[0]),
        startAngleDeg: s.angleDeg,
      };
      requestDragFocus('asset-angle');
      host.setCursor('grabbing');
      return true;
    }

    if (h.kind === 'corner') {
      const sx = h.corner === 1 || h.corner === 2 ? 1 : -1;
      const sy = h.corner === 2 || h.corner === 3 ? 1 : -1;
      const hw = s.widthMm * 0.5;
      const hh = s.heightMm * 0.5;
      const anchorUv = localToUv(s.center, s.angleDeg, -sx * hw, -sy * hh);
      activeDrag = {
        kind: 'corner',
        anchorUv,
        sx,
        sy,
        startW: s.widthMm,
        startH: s.heightMm,
        angleDeg: s.angleDeg,
      };
      requestDragFocus('asset-scale');
      host.setCursor(cursorForHandle(h));
      return true;
    }

    if (h.kind === 'edge') {
      const hw = s.widthMm * 0.5;
      const hh = s.heightMm * 0.5;
      const rad = (s.angleDeg * Math.PI) / 180;
      const c = Math.cos(rad);
      const sn = Math.sin(rad);
      let anchorUv: Uv;
      let axisDir: Uv;
      if (h.edge === 'right') {
        anchorUv = localToUv(s.center, s.angleDeg, -hw, 0);
        axisDir = [c, sn];
      } else if (h.edge === 'left') {
        anchorUv = localToUv(s.center, s.angleDeg, hw, 0);
        axisDir = [-c, -sn];
      } else if (h.edge === 'top') {
        anchorUv = localToUv(s.center, s.angleDeg, 0, -hh);
        axisDir = [-sn, c];
      } else {
        anchorUv = localToUv(s.center, s.angleDeg, 0, hh);
        axisDir = [sn, -c];
      }
      activeDrag = {
        kind: 'edge',
        edge: h.edge,
        anchorUv,
        axisDir,
        startW: s.widthMm,
        startH: s.heightMm,
      };
      requestDragFocus(h.edge === 'left' || h.edge === 'right' ? 'asset-width' : 'asset-height');
      host.setCursor(cursorForHandle(h));
      return true;
    }

    return false;
  },

  claimPointerMove(event, host) {
    const s = useAssetPlaceStore.getState();
    if (!s.active) return false;
    if (s.step === 'pick-plane') return pickPlaneMove(event, host);

    if (!setRayFromEvent(event, host)) return Boolean(activeDrag);
    const hit = rayPointOnPlane(host.raycaster, s.plane, s.placement);
    const hitUv = hit ? toPlaneUv(hit, s.plane, s.placement) : null;

    if (activeDrag && hitUv) {
      const drag = activeDrag;
      if (drag.kind === 'move') {
        s.setBoxLive({
          center: [
            drag.startCenter[0] + (hitUv[0] - drag.startUv[0]),
            drag.startCenter[1] + (hitUv[1] - drag.startUv[1]),
          ],
        });
        return true;
      }
      if (drag.kind === 'axis') {
        const dx = drag.axis === 0 ? hitUv[0] - drag.startUv[0] : 0;
        const dy = drag.axis === 1 ? hitUv[1] - drag.startUv[1] : 0;
        s.setBoxLive({ center: [drag.startCenter[0] + dx, drag.startCenter[1] + dy] });
        return true;
      }
      if (drag.kind === 'rotate') {
        const cur = Math.atan2(hitUv[1] - drag.center[1], hitUv[0] - drag.center[0]);
        const rawDeg = drag.startAngleDeg + ((cur - drag.startPointerAngle) * 180) / Math.PI;
        const { angleDeg: snapped } = snapRotationAngle(rawDeg, !event.altKey);
        s.setBoxLive({ angleDeg: snapped });
        return true;
      }
      if (drag.kind === 'corner') {
        const rad = (drag.angleDeg * Math.PI) / 180;
        const c = Math.cos(rad);
        const sn = Math.sin(rad);
        const rx = hitUv[0] - drag.anchorUv[0];
        const ry = hitUv[1] - drag.anchorUv[1];
        const lx = rx * c + ry * sn;
        const ly = -rx * sn + ry * c;
        const diagX = drag.sx * drag.startW;
        const diagY = drag.sy * drag.startH;
        const diagSq = diagX * diagX + diagY * diagY;
        const scale = Math.max(0.05, (lx * diagX + ly * diagY) / Math.max(diagSq, 1e-6));
        const nextW = Math.max(0.5, drag.startW * scale);
        const nextH = Math.max(0.5, drag.startH * scale);
        const halfVecX = drag.sx * nextW * 0.5;
        const halfVecY = drag.sy * nextH * 0.5;
        const cx = drag.anchorUv[0] + halfVecX * c - halfVecY * sn;
        const cy = drag.anchorUv[1] + halfVecX * sn + halfVecY * c;
        s.setBoxLive({ widthMm: nextW, heightMm: nextH, center: [cx, cy] });
        return true;
      }
      if (drag.kind === 'edge') {
        const proj =
          (hitUv[0] - drag.anchorUv[0]) * drag.axisDir[0] +
          (hitUv[1] - drag.anchorUv[1]) * drag.axisDir[1];
        const nextSpan = Math.max(0.5, proj);
        const cx = drag.anchorUv[0] + drag.axisDir[0] * (nextSpan * 0.5);
        const cy = drag.anchorUv[1] + drag.axisDir[1] * (nextSpan * 0.5);
        if (drag.edge === 'left' || drag.edge === 'right') {
          s.setBoxLive({ widthMm: nextSpan, center: [cx, cy] });
        } else {
          s.setBoxLive({ heightMm: nextSpan, center: [cx, cy] });
        }
        return true;
      }
    }

    const h = hitHandle(event, host, hitUv);
    if (h) {
      host.setCursor(cursorForHandle(h));
      return true;
    }
    return false;
  },

  pointerUp(_event, host) {
    if (!activeDrag) return;
    const prevKind = activeDrag.kind;
    const prevAxis = activeDrag.kind === 'axis' ? activeDrag.axis : 0;
    const prevEdge = activeDrag.kind === 'edge' ? activeDrag.edge : 'right';
    activeDrag = null;
    const snap = dragStartSnapshot;
    dragStartSnapshot = null;
    if (snap) useAssetPlaceStore.getState().pushUndoSnapshot(snap);
    host.setCursor('default');
    if (prevKind === 'corner') requestDragFocus('asset-scale');
    else if (prevKind === 'edge') requestDragFocus(prevEdge === 'left' || prevEdge === 'right' ? 'asset-width' : 'asset-height');
    else if (prevKind === 'rotate') requestDragFocus('asset-angle');
    else if (prevKind === 'axis') requestDragFocus(prevAxis === 0 ? 'asset-x' : 'asset-y');
    else requestDragFocus('asset-x');
  },

  doubleClickOrder: 20,
  doubleClick(event, host) {
    const sketchNow = useSketchStore.getState();
    if (!sketchNow.sketchId || sketchNow.mode === 'draw' || sketchNow.mode === 'pick-plane' || sketchNow.constraintTool) {
      return false;
    }
    const sk = sketchById(useDocumentStore.getState().document, sketchNow.sketchId);
    const svgs = sk?.svgs ?? [];
    if (!sk || svgs.length === 0) return false;
    const curve = host.pickedStrokeAt?.(event) ?? null;
    if (curve?.kind !== 'line' || curve.sketchId !== sk.id) return false;
    const hitSvg = svgs.find((group) => group.lineIds.includes(curve.lineId));
    if (!hitSvg) return false;
    useAssetPlaceStore.getState().editExistingSvgGroup(sk.id, hitSvg);
    return true;
  },
};
