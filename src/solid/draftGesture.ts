import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { angleDeg, parameterContext } from '../core/expressions/parameters';
import { signatureFromOrigin } from '../core/naming/topoRef';
import type { AngleGizmoHandle } from '../construction/angleGizmo';
import { snapRotationAngle } from './moveSnap';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { hoverOriginPlane, PLANE_FRAME } from '../viewport/planes';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { useDraftStore, type DraftPickedPlane } from './draftSession';

interface DraftAngleDrag {
  side: 1 | 2;
  gizmo: AngleGizmoHandle;
  startAngleDeg: number;
  lastPointerRad: number | null;
  accumRad: number;
  startX: number;
}

let angleDrag: DraftAngleDrag | null = null;

function parseAngleVal(text: string, fallback: number): number {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  const expr = /[a-z]/i.test(trimmed) ? trimmed : `${trimmed} deg`;
  try {
    const deg = angleDeg(expr, parameterContext(useDocumentStore.getState().document));
    return Number.isFinite(deg) ? deg : fallback;
  } catch {
    return fallback;
  }
}

function pointerAngleOnRingPlane(ray: THREE.Ray, gizmo: AngleGizmoHandle): number | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(gizmo.normal, gizmo.origin);
  const hit = new THREE.Vector3();
  if (!ray.intersectPlane(plane, hit)) return null;
  const rel = hit.sub(gizmo.origin);
  const x = rel.dot(gizmo.u);
  const y = rel.dot(gizmo.v);
  if (x * x + y * y < 1e-8) return null;
  return Math.atan2(y, x);
}

function hitFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData)) ?? null;
}

function hitConstructionPlane(host: ToolGestureHost): string | null {
  if (!host.constructionPlaneGroup) return null;
  const hits = host.raycaster.intersectObjects(host.constructionPlaneGroup.children, true);
  for (const hit of hits) {
    const id = hit.object.userData?.constructionPlaneId as string | undefined;
    if (id) return id;
  }
  return null;
}

function hitOriginPlane(host: ToolGestureHost): 'xy' | 'xz' | 'yz' | null {
  if (!host.originGroup || !host.originGroup.visible) return null;
  const hits = host.raycaster.intersectObjects(host.originGroup.children, true);
  const planeHit = hits.find((hit) => hit.object.userData?.originPlane);
  return (planeHit?.object.userData.originPlane as 'xy' | 'xz' | 'yz' | undefined) ?? null;
}

function planeFromDatumId(id: string): DraftPickedPlane | null {
  const datum = useDocumentStore.getState().document.datums[id];
  if (!datum || datum.kind !== 'plane') return null;
  return {
    source: { kind: 'datum', id },
    label: datum.name || id,
    origin: [datum.origin[0], datum.origin[1], datum.origin[2]],
    normal: [datum.direction[0], datum.direction[1], datum.direction[2]],
  };
}

function planeFromOriginId(planeId: 'xy' | 'xz' | 'yz'): DraftPickedPlane {
  const datumId = planeId === 'xy' ? 'dat_plane_xy' : planeId === 'xz' ? 'dat_plane_xz' : 'dat_plane_yz';
  const existing = planeFromDatumId(datumId);
  if (existing) return existing;
  const frame = PLANE_FRAME[planeId];
  return {
    source: { kind: 'plane', origin: [0, 0, 0], normal: [frame.normal.x, frame.normal.y, frame.normal.z] },
    label: planeId.toUpperCase(),
    origin: [0, 0, 0],
    normal: [frame.normal.x, frame.normal.y, frame.normal.z],
  };
}

function hitModelEdge(event: ToolPointer, host: ToolGestureHost): { body: string; name: string } | null {
  const picked = host.pickedStrokeAt?.(event);
  if (picked && picked.kind === 'edge') {
    return { body: picked.bodyId, name: picked.edgeName };
  }
  return null;
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useDraftStore.getState();
  if (!store.active || event.shiftKey) return false;
  const gizmo = host.draftAngleGizmo;
  if (!gizmo || !host.dom) return false;

  const hitPart = gizmo.hitTestBall(event.clientX, event.clientY, host.camera, host.dom);
  if (!hitPart) return false;

  const side: 1 | 2 = store.direction === 'twoSides' && hitPart === 'ball2' ? 2 : 1;
  grabDragArrow(side === 2 ? 'draft-angle2' : 'draft-angle');
  const startAngleDeg =
    side === 2 ? parseAngleVal(store.angle2, 5) : parseAngleVal(store.angle, 5);
  const ptrRad = pointerAngleOnRingPlane(host.raycaster.ray, gizmo);
  angleDrag = {
    side,
    gizmo,
    startAngleDeg,
    lastPointerRad: ptrRad,
    accumRad: 0,
    startX: event.clientX,
  };
  gizmo.setHotBall(side === 2 ? 'ball2' : 'ball1');
  host.setCursor('grabbing');
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useDraftStore.getState();
  if (angleDrag) {
    const liveGizmo = host.draftAngleGizmo ?? angleDrag.gizmo;
    angleDrag.gizmo = liveGizmo;
    const rad = pointerAngleOnRingPlane(host.raycaster.ray, liveGizmo);
    let deltaDeg: number;
    if (rad !== null && angleDrag.lastPointerRad !== null) {
      let step = rad - angleDrag.lastPointerRad;
      while (step > Math.PI) step -= Math.PI * 2;
      while (step < -Math.PI) step += Math.PI * 2;
      angleDrag.accumRad += step;
      angleDrag.lastPointerRad = rad;
      deltaDeg = (angleDrag.accumRad * 180) / Math.PI;
    } else {
      deltaDeg = (event.clientX - angleDrag.startX) * 0.4;
    }

    const raw =
      angleDrag.side === 2
        ? angleDrag.startAngleDeg - deltaDeg
        : angleDrag.startAngleDeg + deltaDeg;
    const clamped = Math.max(-89, Math.min(89, raw));
    const snapped = Math.max(-89, Math.min(89, snapRotationAngle(clamped, !event.altKey).angleDeg));
    const rounded = Math.round(snapped * 10) / 10;

    if (angleDrag.side === 2) {
      requestDragFocus('draft-angle2');
      liveGizmo.setSecondAngleDeg(-rounded);
      liveGizmo.setHotBall('ball2');
      store.setAngle2(String(rounded), 'drag');
    } else {
      requestDragFocus('draft-angle');
      liveGizmo.setAngleDeg(rounded);
      liveGizmo.setHotBall('ball1');
      store.setAngle(String(rounded), 'drag');
    }
    host.setCursor('grabbing');
    return true;
  }

  if (!store.active) return false;
  const gizmo = host.draftAngleGizmo;
  if (gizmo && host.dom) {
    const hitPart = gizmo.hitTestBall(event.clientX, event.clientY, host.camera, host.dom);
    if (hitPart) {
      gizmo.setHotBall(hitPart);
      host.setCursor('grab');
      return true;
    }
    gizmo.setHotBall(null);
  }
  return false;
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useDraftStore.getState();
  if (!store.active) return false;

  if (store.pickStep === 'pull' || store.pickStep === 'partingTool') {
    const cpId = hitConstructionPlane(host);
    if (cpId) {
      const plane = planeFromDatumId(cpId);
      if (plane) {
        if (store.pickStep === 'pull') store.setPullPlane(plane);
        else store.setPartingTool(plane);
      }
      return true;
    }
    const origId = hitOriginPlane(host);
    if (origId) {
      const plane = planeFromOriginId(origId);
      if (store.pickStep === 'pull') store.setPullPlane(plane);
      else store.setPartingTool(plane);
      return true;
    }
    const faceHit = hitFace(host);
    if (faceHit) {
      const picked = faceFromHit(faceHit);
      if (picked) {
        const plane: DraftPickedPlane = {
          source: { kind: 'face', body: picked.bodyId, name: picked.faceName },
          label: 'Planar Face',
          origin: [picked.origin[0], picked.origin[1], picked.origin[2]],
          normal: [picked.normal[0], picked.normal[1], picked.normal[2]],
          faceRef: picked.ref,
        };
        if (store.pickStep === 'pull') store.setPullPlane(plane);
        else store.setPartingTool(plane);
      }
    }
    return true;
  }

  if (store.pickStep === 'fixedEdges') {
    const edge = hitModelEdge(event, host);
    if (edge) {
      const solid = host.solids.find((s) => s.bodyId === edge.body);
      const wire = solid?.edges?.find((e) => e.edgeName === edge.name);
      const mid: [number, number, number] =
        wire && wire.points.length >= 3
          ? [
              wire.points[Math.floor(wire.points.length / 6) * 3],
              wire.points[Math.floor(wire.points.length / 6) * 3 + 1],
              wire.points[Math.floor(wire.points.length / 6) * 3 + 2],
            ]
          : [0, 0, 0];
      const baseSig = signatureFromOrigin(mid);
      const ref = {
        kind: 'topo' as const,
        body: edge.body,
        name: edge.name,
        signature: { ...baseSig, entity: 'edge' as const },
        policy: 'best' as const,
      };
      store.toggleFixedEdge({ bodyId: edge.body, edgeName: edge.name, ref });
    }
    return true;
  }

  const hit = hitFace(host);
  if (hit) {
    const face = faceFromHit(hit);
    if (face) store.toggleFace(face);
  }
  return true;
}

function pointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useDraftStore.getState();
  if (!store.active) return false;

  if (store.pickStep === 'pull' || store.pickStep === 'partingTool') {
    const origId = hitOriginPlane(host);
    if (host.originGroup) hoverOriginPlane(host.originGroup, origId);
    if (origId) {
      host.hoverFace?.(null);
      store.setHoveredFace(null);
      host.setCursor('pointer');
      return true;
    }
    const cpId = hitConstructionPlane(host);
    if (cpId) {
      host.hoverFace?.(null);
      store.setHoveredFace(null);
      host.setCursor('pointer');
      return true;
    }
    const hit = hitFace(host);
    const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string } | undefined;
    const key = ud?.pickToken || (ud?.bodyId && ud.faceName ? `${ud.bodyId}:${ud.faceName}` : null);
    host.hoverFace?.(hit ? key : null);
    store.setHoveredFace(hit ? key : null);
    host.setCursor(hit ? 'pointer' : '');
    return true;
  }

  if (host.originGroup) hoverOriginPlane(host.originGroup, null);

  if (store.pickStep === 'fixedEdges') {
    host.hoverFace?.(null);
    store.setHoveredFace(null);
    const edge = hitModelEdge(event, host);
    store.setHoveredEdge(edge);
    host.setCursor(edge ? 'pointer' : '');
    return true;
  }

  store.setHoveredEdge(null);
  const hit = hitFace(host);
  const ud = hit?.object.userData as { pickToken?: string; faceName?: string; bodyId?: string } | undefined;
  const key = ud?.pickToken || (ud?.bodyId && ud.faceName ? `${ud.bodyId}:${ud.faceName}` : null);
  host.hoverFace?.(hit ? key : null);
  store.setHoveredFace(hit ? key : null);
  host.setCursor(hit ? 'pointer' : '');
  return true;
}

export const draftGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerMove,
  pointerUp(_event, host) {
    if (angleDrag) {
      angleDrag = null;
      host.draftAngleGizmo?.setHotBall(null);
      host.setCursor('');
    }
  },
};
