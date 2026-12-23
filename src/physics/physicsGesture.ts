import * as THREE from 'three';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { isPlanarFace } from '../viewport/facePullMesh';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { getPhysicsRuntimeBridge, usePhysicsStore } from './physicsSession';

interface GrabDragState {
  bodyId: string;
  dragPlane: THREE.Plane;
}

let activeDrag: GrabDragState | null = null;
let windowReleaseCleanup: (() => void) | null = null;

export function releaseActivePhysicsDrag(): void {
  if (windowReleaseCleanup) {
    windowReleaseCleanup();
    windowReleaseCleanup = null;
  }
  if (!activeDrag) return;
  activeDrag = null;
  getPhysicsRuntimeBridge()?.releaseGrab();
  usePhysicsStore.getState().setGrabbedBodyId(null);
}

function armWindowRelease(): void {
  if (windowReleaseCleanup || typeof window === 'undefined') return;
  const onRelease = () => {
    releaseActivePhysicsDrag();
  };
  window.addEventListener('pointerup', onRelease, true);
  window.addEventListener('pointercancel', onRelease, true);
  window.addEventListener('blur', onRelease);
  windowReleaseCleanup = () => {
    window.removeEventListener('pointerup', onRelease, true);
    window.removeEventListener('pointercancel', onRelease, true);
    window.removeEventListener('blur', onRelease);
  };
}

function isHitPlanarFace(hit: THREE.Intersection, host: ToolGestureHost): boolean {
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  const geomType = hit.object.userData?.geomType as string | undefined;
  if (geomType === 'plane') return true;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
  });
  if (!face) return geomType === 'plane' || geomType === undefined;
  return isPlanarFace(face as Parameters<typeof isPlanarFace>[0]);
}

function hitSolidFace(host: ToolGestureHost): THREE.Intersection | null {
  host.solidGroup.updateMatrixWorld(true);
  const hits = host.raycaster.intersectObjects(host.solidGroup.children, true);
  for (const hit of hits) {
    if (solidFaceUserData(hit.object.userData)) return hit;
  }
  return null;
}

function inferSpinAxisFromHit(hit: THREE.Intersection, host: ToolGestureHost): [number, number, number] {
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  const faceName = hit.object.userData?.faceName as string | undefined;
  const pickToken = hit.object.userData?.pickToken as string | undefined;
  const geomType = hit.object.userData?.geomType as string | undefined;
  const solid = host.solids.find((s) => s.bodyId === bodyId);
  const face = solid?.faces.find((f) => {
    const tf = f as { pickToken?: string; faceName?: string };
    return pickToken && tf.pickToken ? tf.pickToken === pickToken : tf.faceName === faceName;
  });

  // For cylindrical faces, estimate the cylinder axis as the direction perpendicular to all face normals
  // (cross product of two distinct radial normals along the cylinder).
  if (face && (geomType === 'cylinder' || geomType === 'cone')) {
    const norms = (face as { normals?: Float32Array | number[] }).normals;
    if (norms && norms.length >= 9) {
      const n0 = new THREE.Vector3(norms[0]!, norms[1]!, norms[2]!).normalize();
      for (let i = 3; i + 2 < norms.length; i += 3) {
        const ni = new THREE.Vector3(norms[i]!, norms[i + 1]!, norms[i + 2]!).normalize();
        const cross = new THREE.Vector3().crossVectors(n0, ni);
        if (cross.length() > 0.25) {
          cross.normalize();
          // Prefer positive dominant component for predictable CCW default
          const ax = Math.abs(cross.x);
          const ay = Math.abs(cross.y);
          const az = Math.abs(cross.z);
          if ((az >= ax && az >= ay && cross.z < 0) || (ay >= ax && ay > az && cross.y < 0) || (ax > ay && ax > az && cross.x < 0)) {
            cross.negate();
          }
          return [cross.x, cross.y, cross.z];
        }
      }
    }
  }

  // For planar faces (e.g. clicking the top face of a gear), use the face normal in CAD rest frame!
  const picked = faceFromHit(hit);
  if (picked) {
    const n = new THREE.Vector3(picked.normal[0], picked.normal[1], picked.normal[2]).normalize();
    if (n.lengthSq() > 0.5) {
      const ax = Math.abs(n.x);
      const ay = Math.abs(n.y);
      const az = Math.abs(n.z);
      if ((az >= ax && az >= ay && n.z < 0) || (ay >= ax && ay > az && n.y < 0) || (ax > ay && ax > az && n.x < 0)) {
        n.negate();
      }
      return [n.x, n.y, n.z];
    }
  }

  return [0, 0, 1];
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = usePhysicsStore.getState();
  if (!store.active || event.shiftKey) return false;
  // Only claim left-button presses on mouse — touch/pen browsers frequently report buttons === 0.
  const isMouse = event.pointerType === 'mouse' || event.pointerType === undefined;
  if (isMouse && event.buttons !== undefined && (event.buttons & 1) === 0) return false;

  const bridge = getPhysicsRuntimeBridge();
  bridge?.unlockAudio();

  const hit = hitSolidFace(host);

  if (store.mode === 'pin') {
    if (!hit) return false;
    const bodyId = hit.object.userData?.bodyId as string | undefined;
    if (!bodyId) return false;
    store.togglePinnedBody(bodyId);
    return true;
  }

  if (store.mode === 'weld') {
    if (!hit) return false;
    const bodyId = hit.object.userData?.bodyId as string | undefined;
    if (!bodyId) return false;
    store.toggleWeldDraftBody(bodyId);
    return true;
  }

  if (store.mode === 'motor') {
    if (!hit) return false;
    const bodyId = hit.object.userData?.bodyId as string | undefined;
    if (!bodyId) return false;
    const axis = inferSpinAxisFromHit(hit, host);
    store.addOrSelectMotor(bodyId, axis);
    return true;
  }

  if (store.mode === 'floor') {
    if (!hit || !isHitPlanarFace(hit, host)) return false;
    const picked = faceFromHit(hit);
    if (!picked) return false;
    // Transform normal by object's world rotation if the body has moved
    const normalWorld = new THREE.Vector3(picked.normal[0], picked.normal[1], picked.normal[2]);
    const normalMat = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
    normalWorld.applyMatrix3(normalMat).normalize();
    const baseOff = bridge?.getBaseOffsetMm() ?? [0, 0, 0];
    store.setBottomFace(
      [hit.point.x - baseOff[0], hit.point.y - baseOff[1], hit.point.z - baseOff[2]],
      [normalWorld.x, normalWorld.y, normalWorld.z],
    );
    return true;
  }

  // Live grab / wiggle / shake mode: ANY body (free parts AND pinned bases) can be grabbed & dragged!
  if (!hit) return false;
  const bodyId = hit.object.userData?.bodyId as string | undefined;
  if (!bodyId) return false;

  // Auto-start sim if user tries to grab a body
  if (!store.running) {
    store.setRunning(true);
  }

  const started = bridge?.startGrab(bodyId, [hit.point.x, hit.point.y, hit.point.z]) ?? false;
  if (!started) return false;

  const camDir = new THREE.Vector3();
  host.camera.getWorldDirection(camDir);
  const dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir.negate(), hit.point);

  activeDrag = { bodyId, dragPlane };
  armWindowRelease();
  store.setGrabbedBodyId(bodyId);
  host.setCursor('grabbing');
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const store = usePhysicsStore.getState();
  if (!store.active) {
    releaseActivePhysicsDrag();
    return false;
  }

  if (activeDrag) {
    // Hard safety guard: if sim paused or left mouse button is no longer held, release immediately so grab can NEVER stick.
    // Touch/pen browsers frequently report buttons === 0 during pointermove, so only check buttons for mouse.
    const isMouse = event.pointerType === 'mouse' || event.pointerType === undefined;
    if (!store.running || (isMouse && event.buttons !== undefined && (event.buttons & 1) === 0)) {
      releaseActivePhysicsDrag();
      host.setCursor('default');
      return false;
    }
    const target = new THREE.Vector3();
    if (host.raycaster.ray.intersectPlane(activeDrag.dragPlane, target)) {
      getPhysicsRuntimeBridge()?.updateGrabTarget([target.x, target.y, target.z]);
    }
    host.setCursor('grabbing');
    return true;
  }

  // Never block Shift/middle/right viewport orbiting while hovering in Simulate
  if (event.shiftKey || (event.buttons !== undefined && (event.buttons & 6) !== 0)) {
    if (store.hoveredFloorFace !== null) store.setHoveredFloorFace(null);
    return false;
  }

  const hit = hitSolidFace(host);
  const bodyId = (hit?.object.userData?.bodyId as string | undefined) ?? null;
  if (store.hoveredBodyId !== bodyId) {
    store.setHoveredBodyId(bodyId);
  }

  if (store.mode === 'floor') {
    const valid = Boolean(hit && isHitPlanarFace(hit, host));
    if (valid && hit) {
      const fBodyId = hit.object.userData?.bodyId as string | undefined;
      const fName = hit.object.userData?.faceName as string | undefined;
      const fToken = hit.object.userData?.pickToken as string | undefined;
      const prev = store.hoveredFloorFace;
      if (
        fBodyId &&
        fName &&
        (!prev || prev.bodyId !== fBodyId || prev.faceName !== fName || prev.pickToken !== fToken)
      ) {
        store.setHoveredFloorFace({ bodyId: fBodyId, faceName: fName, ...(fToken ? { pickToken: fToken } : {}) });
      }
      host.setCursor('pointer');
      return true;
    }
    if (store.hoveredFloorFace !== null) {
      store.setHoveredFloorFace(null);
    }
    host.setCursor('default');
    return false;
  }

  if (store.hoveredFloorFace !== null) {
    store.setHoveredFloorFace(null);
  }

  if (store.mode === 'pin' || store.mode === 'weld' || store.mode === 'motor') {
    host.setCursor(bodyId ? 'pointer' : 'default');
    return Boolean(bodyId);
  }
  // Grab mode: every body (including pinned bases) is grabbable
  if (bodyId) {
    host.setCursor('grab');
    return true;
  }
  host.setCursor('default');
  return false;
}

function pointerUp(_event: ToolPointer, host: ToolGestureHost): void {
  if (!activeDrag) return;
  releaseActivePhysicsDrag();
  host.setCursor('grab');
}

export const physicsGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  pointerUp,
};
