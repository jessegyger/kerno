import * as THREE from 'three';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { snapRotationAngle } from './moveSnap';
import {
  extractPatternFace,
  hitPatternAxisDetailed,
  hitPatternBodyId,
  hitPatternSolidFace,
} from './patternAxisPick';
import type { CircPatternType } from './patternCirc';
import { usePatternCircStore } from './patternCircSession';

interface CircAngleDrag {
  lastAngle: number;
  accumulatedRad: number;
  startSigned: number;
}

let angleDrag: CircAngleDrag | null = null;

function angleText(degrees: number): string {
  const rounded = Math.round(Math.abs(degrees) * 100) / 100;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

export function solidPatternCircWheelDegrees(
  angle: string,
  patternType: CircPatternType,
  flip: boolean,
): number {
  const n = Number(angle);
  const mag = Number.isFinite(n) ? Math.min(360, Math.max(0, Math.abs(n))) : 180;
  return patternType === 'partial' && flip ? -mag : mag;
}

function angleWheelOpen(): boolean {
  const s = usePatternCircStore.getState();
  const hasObjects = s.type === 'bodies' ? s.bodyIds.length > 0 : s.faces.length > 0;
  return s.active && hasObjects && s.axis !== null && s.patternType !== 'full';
}

function applyWheelAngle(signedDeg: number): void {
  const s = usePatternCircStore.getState();
  const signed =
    s.patternType === 'partial'
      ? Math.max(-360, Math.min(360, signedDeg))
      : Math.max(0, Math.min(360, signedDeg));
  const text = angleText(signed);
  if (text !== s.angle) s.setAngle(text);
  if (s.patternType === 'partial') {
    const flip = signed < -1e-9;
    if (flip !== usePatternCircStore.getState().flip) s.toggleFlip();
  }
}

function pointerAngleAround(
  host: ToolGestureHost,
  origin: THREE.Vector3,
  u: THREE.Vector3,
  v: THREE.Vector3,
  normal: THREE.Vector3,
): number | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
  const hit = host.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
  if (!hit) return null;
  const rel = hit.sub(origin);
  return Math.atan2(rel.dot(v), rel.dot(u));
}

function wrapDeltaRad(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function claimAngleWheel(event: ToolPointer, host: ToolGestureHost): boolean {
  const gizmo = host.solidPatternCircAngleGizmo;
  if (!gizmo || !host.dom || !angleWheelOpen()) return false;
  const part = gizmo.hitTestBall(event.clientX, event.clientY, host.camera, host.dom);
  if (!part) return false;
  const rad = pointerAngleAround(host, gizmo.origin, gizmo.u, gizmo.v, gizmo.normal);
  if (rad === null) return false;
  const s = usePatternCircStore.getState();
  angleDrag = {
    lastAngle: rad,
    accumulatedRad: 0,
    startSigned: solidPatternCircWheelDegrees(s.angle, s.patternType, s.flip),
  };
  gizmo.setHotBall(part);
  grabDragArrow('solid-pattern-circ-angle');
  host.setCursor('grabbing');
  return true;
}

function dragAngleWheel(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!angleDrag) return false;
  const gizmo = host.solidPatternCircAngleGizmo;
  if (!gizmo || !angleWheelOpen()) {
    angleDrag = null;
    return false;
  }
  const rad = pointerAngleAround(host, gizmo.origin, gizmo.u, gizmo.v, gizmo.normal);
  if (rad !== null) {
    angleDrag.accumulatedRad += wrapDeltaRad(rad - angleDrag.lastAngle);
    angleDrag.lastAngle = rad;
    const raw = angleDrag.startSigned + (angleDrag.accumulatedRad * 180) / Math.PI;
    const snapped = snapRotationAngle(raw, !event.altKey).angleDeg;
    applyWheelAngle(snapped);
    const next = usePatternCircStore.getState();
    gizmo.setAngleDeg(solidPatternCircWheelDegrees(next.angle, next.patternType, next.flip));
    gizmo.setHot(true);
    requestDragFocus('solid-pattern-circ-angle');
  }
  host.setCursor('grabbing');
  return true;
}

function hoverAngleWheel(event: ToolPointer, host: ToolGestureHost): boolean {
  const gizmo = host.solidPatternCircAngleGizmo;
  if (!gizmo || !host.dom || !angleWheelOpen()) return false;
  const part = gizmo.hitTestBall(event.clientX, event.clientY, host.camera, host.dom);
  if (!part) {
    gizmo.setHot(false);
    return false;
  }
  gizmo.setHotBall(part);
  host.setCursor('grab');
  return true;
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = usePatternCircStore.getState();
  if (!state.active) return false;

  // 1. 3D rotation wheel gizmo takes priority
  if (claimAngleWheel(event, host)) return true;

  // 2. Object picking
  if (state.pick === 'objects') {
    if (state.type === 'bodies') {
      const bodyId = hitPatternBodyId(host);
      if (!bodyId) return false;
      state.toggleBodyPick(bodyId);
      return true;
    }
    const faceHit = hitPatternSolidFace(host);
    if (!faceHit) return false;
    const face = extractPatternFace(faceHit);
    if (!face) return false;
    state.toggleFacePick(face);
    return true;
  }

  // 3. Axis picking: circular edge, linear edge, cylinder/cone face, sketch line/circle, or datum axis
  const hit = hitPatternAxisDetailed(event, host);
  if (!hit) {
    state.setError('Pick a circular edge, linear edge, cylindrical face, sketch curve, or X/Y/Z axis.');
    return true;
  }
  state.setAxis(hit.axis);
  return true;
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = usePatternCircStore.getState();
  if (!state.active) {
    angleDrag = null;
    return false;
  }

  if (dragAngleWheel(event, host)) return true;
  if (((event.buttons ?? 0) & 1) !== 0) return false;

  if (hoverAngleWheel(event, host)) {
    state.setHoveredBody(null);
    state.setHoveredFace(null);
    state.setHoveredEdge(null);
    state.setHoveredCylinderFace(null);
    return true;
  }

  if (state.pick === 'objects') {
    state.setHoveredEdge(null);
    state.setHoveredCylinderFace(null);
    if (state.type === 'bodies') {
      const bodyId = hitPatternBodyId(host);
      state.setHoveredFace(null);
      state.setHoveredBody(bodyId);
      host.setCursor(bodyId ? 'pointer' : '');
      return true;
    }
    const faceHit = hitPatternSolidFace(host);
    const face = faceHit ? extractPatternFace(faceHit) : null;
    state.setHoveredBody(null);
    state.setHoveredFace(
      face
        ? {
            bodyId: face.bodyId,
            faceName: face.faceName,
            ...(face.pickToken ? { pickToken: face.pickToken } : {}),
            at: face.at,
          }
        : null,
    );
    host.setCursor(face ? 'pointer' : '');
    return true;
  }

  // Axis hover: highlight circular edges, linear edges, and cylindrical faces!
  state.setHoveredBody(null);
  const hit = hitPatternAxisDetailed(event, host);
  state.setHoveredEdge(hit?.hoveredEdge ?? null);
  state.setHoveredCylinderFace(hit?.hoveredCylinderFace ?? null);
  if (hit && hit.axis.kind === 'face' && !hit.hoveredCylinderFace) {
    state.setHoveredFace({
      bodyId: hit.axis.body,
      faceName: hit.axis.faceName,
      at: hit.axis.at,
    });
  } else {
    state.setHoveredFace(null);
  }
  host.setCursor(hit ? 'pointer' : '');
  return true;
}

function pointerUp(_event: ToolPointer, host: ToolGestureHost): void {
  if (!angleDrag) return;
  angleDrag = null;
  host.solidPatternCircAngleGizmo?.setHot(false);
  host.setCursor('');
  requestDragFocus('solid-pattern-circ-angle');
}

function fallbackPointerDown(): boolean {
  return usePatternCircStore.getState().active;
}

export const patternCircGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  pointerUp,
  fallbackPointerDown,
};
