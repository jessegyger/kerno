/**
 * Loft pointer: drag the active profile's twist ring, or hover and click sketch
 * regions and flat body faces. A click adds the profile to the end of the loft;
 * clicking it again removes it. Whatever is nearer the eye wins when a region sits on a face.
 */
import * as THREE from 'three';
import type { AngleGizmoHandle } from '../construction/angleGizmo';
import { useDocumentStore } from '../core/commands/store';
import { angleDeg, parameterContext } from '../core/expressions/parameters';
import type { TopoRef } from '../core/naming/topoRef';
import { useSelectionStore } from '../session/selection';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { isPlanarFace } from '../viewport/facePullMesh';
import { faceFromHit, outlineOnFace, solidFaceUserData } from '../viewport/pointerMath';
import { loopUnderPointer } from '../viewport/regionPointer';
import { intersectUnclipped } from '../viewport/sectionMesh';
import { snapRotationAngle } from './moveSnap';
import { useLoftStore } from './loftSession';

interface LoftTwistDrag {
  sectionIndex: number;
  gizmo: AngleGizmoHandle;
  startAngleDeg: number;
  lastPointerRad: number | null;
  accumRad: number;
  startX: number;
}

let twistDrag: LoftTwistDrag | null = null;

export function isLoftGizmoDragging(): boolean {
  return twistDrag !== null;
}

function parseAngleText(text: string, fallback = 0): number {
  try {
    const doc = useDocumentStore.getState().document;
    return angleDeg(text.trim() || String(fallback), parameterContext(doc));
  } catch {
    const n = parseFloat(text);
    return Number.isFinite(n) ? n : fallback;
  }
}

function pointerAngleOnRingPlane(ray: THREE.Ray, gizmo: AngleGizmoHandle): number | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(gizmo.normal, gizmo.origin);
  const hit = new THREE.Vector3();
  if (!ray.intersectPlane(plane, hit)) return null;
  const rel = hit.sub(gizmo.origin);
  if (rel.lengthSq() < 1e-8) return null;
  return Math.atan2(rel.dot(gizmo.v), rel.dot(gizmo.u));
}

function planarHit(hit: THREE.Intersection, host: ToolGestureHost): boolean {
  const ud = hit.object.userData as { bodyId?: string; faceName?: string; pickToken?: string; geomType?: string };
  if (ud.geomType === 'plane') return true;
  const solid = host.solids.find((s) => s.bodyId === ud.bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return ud.pickToken && tf.pickToken ? tf.pickToken === ud.pickToken : tf.faceName === ud.faceName;
  });
  if (!face) return ud.geomType === undefined;
  return isPlanarFace(face as Parameters<typeof isPlanarFace>[0]);
}

function hitFlatFace(host: ToolGestureHost): THREE.Intersection | null {
  const hits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  return hits.find((hit) => solidFaceUserData(hit.object.userData) && planarHit(hit, host)) ?? null;
}

function faceRef(hit: THREE.Intersection, host: ToolGestureHost, bodyId: string, faceName: string): TopoRef | undefined {
  const signature = (hit.object.userData as { signature?: TopoRef['signature'] }).signature;
  if (signature) return { kind: 'topo', body: bodyId, name: faceName, signature, policy: 'best' };
  const entry = host.solids.find((s) => s.bodyId === bodyId)?.nameTable?.faces.get(faceName);
  return entry ? { kind: 'topo', body: bodyId, name: entry.name, signature: entry.signature, policy: 'best' } : undefined;
}

/** What is under the pointer: a region, a flat face, or nothing. The nearer one wins. */
function target(host: ToolGestureHost) {
  const region = loopUnderPointer(host.raycaster, host.loops);
  const face = hitFlatFace(host);
  if (region && (!face || region.dist <= face.distance + 0.5)) return { region, face: null };
  return { region: null, face };
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useLoftStore.getState();
  if (!store.active || event.shiftKey || store.activeSectionIndex === null) return false;
  const gizmo = host.loftAngleGizmo;
  if (!gizmo || !host.dom) return false;
  const hitPart = gizmo.hitTestBall(event.clientX, event.clientY, host.camera, host.dom);
  if (!hitPart) return false;

  const section = store.sections[store.activeSectionIndex];
  if (!section) return false;
  grabDragArrow('loft-twist');
  const startAngleDeg = parseAngleText(section.twist, 0);
  const ptrRad = pointerAngleOnRingPlane(host.raycaster.ray, gizmo);
  twistDrag = {
    sectionIndex: store.activeSectionIndex,
    gizmo,
    startAngleDeg,
    lastPointerRad: ptrRad,
    accumRad: 0,
    startX: event.clientX,
  };
  gizmo.setHotBall('ball1');
  host.setCursor('grabbing');
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useLoftStore.getState();
  if (twistDrag) {
    const liveGizmo = host.loftAngleGizmo ?? twistDrag.gizmo;
    twistDrag.gizmo = liveGizmo;
    const rad = pointerAngleOnRingPlane(host.raycaster.ray, liveGizmo);
    let deltaDeg: number;
    if (rad !== null && twistDrag.lastPointerRad !== null) {
      let step = rad - twistDrag.lastPointerRad;
      while (step > Math.PI) step -= Math.PI * 2;
      while (step < -Math.PI) step += Math.PI * 2;
      twistDrag.accumRad += step;
      twistDrag.lastPointerRad = rad;
      deltaDeg = (twistDrag.accumRad * 180) / Math.PI;
    } else {
      deltaDeg = (event.clientX - twistDrag.startX) * 0.5;
    }
    const raw = Math.max(-360, Math.min(360, twistDrag.startAngleDeg + deltaDeg));
    const snapped = Math.max(-360, Math.min(360, snapRotationAngle(raw, !event.altKey).angleDeg));
    const rounded = Math.round(snapped * 100) / 100;
    requestDragFocus('loft-twist');
    liveGizmo.setAngleDeg(rounded);
    liveGizmo.setHotBall('ball1');
    store.setTwist(twistDrag.sectionIndex, String(rounded), 'drag');
    host.setCursor('grabbing');
    return true;
  }

  if (!store.active) return false;
  const gizmo = host.loftAngleGizmo;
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

function pointerMove(_event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useLoftStore.getState().active) return false;
  const { region, face } = target(host);
  useSelectionStore.getState().hoverRegion(region ? region.loop.key : null);
  if (face) {
    const ud = face.object.userData as { pickToken?: string; faceName?: string };
    host.hoverFace?.(ud.pickToken || ud.faceName || null);
  } else {
    host.hoverFace?.(null);
  }
  host.setCursor(region || face ? 'pointer' : '');
  return true;
}

function fallbackPointerDown(_event: ToolPointer, host: ToolGestureHost): boolean {
  const store = useLoftStore.getState();
  if (!store.active) return false;
  const { region, face } = target(host);
  if (region) {
    useSelectionStore.getState().selectFeature(null);
    store.toggleProfile(region.loop);
    return true;
  }
  if (face) {
    const picked = faceFromHit(face);
    if (picked) {
      picked.outline = outlineOnFace(face, picked.origin, picked.normal);
      const ref = faceRef(face, host, picked.bodyId, picked.faceName);
      store.toggleFace({ ...picked, ...(ref ? { ref } : {}) });
    }
  }
  return true;
}

function pointerUp(_event: ToolPointer, host: ToolGestureHost) {
  if (twistDrag) {
    twistDrag.gizmo.setHotBall(null);
    twistDrag = null;
    host.setCursor('');
  }
}

export const loftGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  pointerMove,
  fallbackPointerDown,
  pointerUp,
};
