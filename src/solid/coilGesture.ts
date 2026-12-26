import * as THREE from 'three';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { formatSketchMm } from '../sketch/snaps';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { AngleGizmoHandle } from '../construction/angleGizmo';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import { snapRotationAngle } from './moveSnap';
import {
  parseCoilAngleDeg,
  parseCoilPositiveMm,
  parseCoilRevolutions,
  parseCoilSignedMm,
  useCoilStore,
} from './coilSession';
import { pickBestPlaneUnderPointer, rayPointOnPlane, screenAlong } from './sphereGesture';

interface CoilArrowDrag {
  kind: 'height' | 'diameter' | 'section';
  arrow: ExtrudeArrow;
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

interface CoilAngleDrag {
  gizmo: AngleGizmoHandle;
  startAngleDeg: number;
  lastPointerRad: number | null;
  accumRad: number;
  startX: number;
}

let activeDrag: CoilArrowDrag | null = null;
let activeAngleDrag: CoilAngleDrag | null = null;
let footprintDrag: { startX: number; startY: number; dragged: boolean; pointerId?: number } | null = null;

function pointerAngleOnRingPlane(ray: THREE.Ray, gizmo: AngleGizmoHandle): number | null {
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(gizmo.normal, gizmo.origin);
  const hit = new THREE.Vector3();
  if (!ray.intersectPlane(plane, hit)) return null;
  const rel = hit.sub(gizmo.origin);
  const x = rel.dot(gizmo.u);
  const y = rel.dot(gizmo.v);
  if (Math.hypot(x, y) < 1e-4) return null;
  return Math.atan2(y, x);
}

function snapHalfMm(v: number): number {
  return Math.round(v * 2) / 2;
}

export const coilGesture: ToolGesture = {
  preemptPointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const s = useCoilStore.getState();
    if (!s.active || s.step !== 'size') return false;

    const gizmo = host.coilAngleGizmo;
    if (gizmo && host.dom && gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom)) {
      const startAngleDeg = parseCoilAngleDeg(s.angle) ?? 0;
      const startPointerRad = pointerAngleOnRingPlane(host.raycaster.ray, gizmo);
      activeAngleDrag = {
        gizmo,
        startAngleDeg,
        lastPointerRad: startPointerRad,
        accumRad: 0,
        startX: event.clientX,
      };
      gizmo.setHot(true);
      host.markArrow(host.coilArrows ?? [], null);
      host.setCursor('grabbing');
      grabDragArrow('coil-angle');
      return true;
    }

    const arrows = host.coilArrows ?? [];
    if (arrows.length === 0) return false;
    const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (!hit) return false;

    const idx = arrows.indexOf(hit);
    const kind: 'height' | 'diameter' | 'section' =
      idx === 0 ? 'height' : idx === 1 ? 'diameter' : 'section';
    const startValue =
      kind === 'height'
        ? (parseCoilSignedMm(s.height) ?? 40)
        : kind === 'diameter'
          ? (parseCoilPositiveMm(s.diameter) ?? 40) / 2
          : (parseCoilPositiveMm(s.sectionSize) ?? 5) / 2;

    const along = screenAlong(hit, host);
    const grabAlong = dragDistance(host.raycaster.ray, hit.origin, hit.direction, host.camera);

    activeDrag = {
      kind,
      arrow: hit,
      origin: hit.origin.clone(),
      direction: hit.direction.clone(),
      x: event.clientX,
      y: event.clientY,
      startValue,
      grabAlong,
      screenX: along.screenX,
      screenY: along.screenY,
      wpp: along.wpp,
    };

    host.markArrow(arrows, hit);
    host.setCursor('grabbing');
    grabDragArrow(
      kind === 'height'
        ? 'coil-height'
        : kind === 'diameter'
          ? 'coil-diameter'
          : 'coil-section',
    );
    return true;
  },

  preemptPointerMove: (event: ToolPointer, host: ToolGestureHost) => {
    if (activeAngleDrag) {
      const liveGizmo = host.coilAngleGizmo ?? activeAngleDrag.gizmo;
      activeAngleDrag.gizmo = liveGizmo;
      const rad = pointerAngleOnRingPlane(host.raycaster.ray, liveGizmo);
      let deltaDeg: number;
      if (rad !== null && activeAngleDrag.lastPointerRad !== null) {
        let step = rad - activeAngleDrag.lastPointerRad;
        while (step > Math.PI) step -= Math.PI * 2;
        while (step < -Math.PI) step += Math.PI * 2;
        activeAngleDrag.accumRad += step;
        activeAngleDrag.lastPointerRad = rad;
        deltaDeg = (activeAngleDrag.accumRad * 180) / Math.PI;
      } else {
        deltaDeg = (event.clientX - activeAngleDrag.startX) * 0.5;
      }
      const rawTotal = activeAngleDrag.startAngleDeg + deltaDeg;
      const snapped = snapRotationAngle(rawTotal, !event.altKey);
      const clamped = Math.max(-60, Math.min(60, snapped.angleDeg));
      liveGizmo.setAngleDeg(clamped);
      liveGizmo.setHot(true);
      host.setCursor('grabbing');
      requestDragFocus('coil-angle');
      useCoilStore.getState().setAngle(String(clamped), 'drag');
      return true;
    }
    if (!activeDrag) return false;
    const nowAlong = dragDistance(
      host.raycaster.ray,
      activeDrag.origin,
      activeDrag.direction,
      host.camera,
    );
    let delta: number;
    if (nowAlong !== null && activeDrag.grabAlong !== null) {
      delta = nowAlong - activeDrag.grabAlong;
    } else {
      const dx = event.clientX - activeDrag.x;
      const dy = event.clientY - activeDrag.y;
      delta = (dx * activeDrag.screenX + dy * activeDrag.screenY) * activeDrag.wpp;
    }

    const s = useCoilStore.getState();
    if (activeDrag.kind === 'height') {
      let nextH = snapHalfMm(activeDrag.startValue + delta);
      if (Math.abs(nextH) < 1) nextH = nextH >= 0 ? 1 : -1;
      s.setHeight(formatSketchMm(nextH), 'drag');
    } else if (activeDrag.kind === 'diameter') {
      const sec = parseCoilPositiveMm(s.sectionSize) ?? 5;
      const nextR = Math.max(sec * 0.6 + 0.5, snapHalfMm(activeDrag.startValue + delta));
      s.setDiameter(formatSketchMm(nextR * 2), 'drag');
    } else {
      const h = Math.abs(parseCoilSignedMm(s.height) ?? 40);
      const rev = parseCoilRevolutions(s.revolutions) ?? 3;
      const d = parseCoilPositiveMm(s.diameter) ?? 40;
      const maxSecR = Math.max(0.25, Math.min((h / rev) * 0.46, d * 0.46));
      const nextSecR = Math.min(maxSecR, Math.max(0.25, snapHalfMm(activeDrag.startValue + delta)));
      s.setSectionSize(formatSketchMm(nextSecR * 2), 'drag');
    }
    return true;
  },

  preemptPointerUp: (_event: ToolPointer, host: ToolGestureHost) => {
    if (activeAngleDrag) {
      activeAngleDrag.gizmo.setHot(false);
      activeAngleDrag = null;
      host.setCursor('default');
      requestDragFocus('coil-angle');
      return true;
    }
    if (!activeDrag) return false;
    const inputId =
      activeDrag.kind === 'height'
        ? 'coil-height'
        : activeDrag.kind === 'diameter'
          ? 'coil-diameter'
          : 'coil-section';
    activeDrag = null;
    host.setCursor('default');
    requestDragFocus(inputId);
    return true;
  },

  hoverPointerMove: (_event: ToolPointer, host: ToolGestureHost) => {
    const s = useCoilStore.getState();
    if (!s.active) return false;

    if (s.step === 'pick-plane') {
      const hit = pickBestPlaneUnderPointer(host);
      if (hit) {
        s.setHoverPlane(hit.hover);
        host.hoverFace?.(hit.hover.kind === 'face' ? hit.hover.key : null);
        host.setCursor('pointer');
      } else {
        s.setHoverPlane(null);
        host.hoverFace?.(null);
        host.setCursor('default');
      }
      return true;
    }

    if (s.step === 'pick-center' && s.plane) {
      host.hoverFace?.(null);
      const pt = rayPointOnPlane(host, s.plane);
      s.setHoverCenter(pt);
      host.setCursor(pt ? 'crosshair' : 'default');
      return true;
    }

    if (s.step === 'pick-diameter' && s.plane && s.center) {
      host.hoverFace?.(null);
      const pt = rayPointOnPlane(host, s.plane);
      if (pt) {
        const r = Math.hypot(
          pt.point[0] - s.center[0],
          pt.point[1] - s.center[1],
          pt.point[2] - s.center[2],
        );
        const diam = Math.max(2, snapHalfMm(r * 2));
        s.previewDiameter(diam);
      }
      host.setCursor('crosshair');
      return true;
    }

    if (s.step === 'size') {
      const arrows = host.coilArrows ?? [];
      const gizmo = host.coilAngleGizmo;
      if (gizmo && host.dom) {
        const hot = gizmo.hitTest(_event.clientX, _event.clientY, host.camera, host.dom);
        gizmo.setHot(hot);
        if (hot) {
          host.markArrow(arrows, null);
          host.setCursor('grab');
          return true;
        }
      }
      const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
      host.markArrow(arrows, hit);
      host.setCursor(hit ? 'grab' : 'default');
      return true;
    }

    return false;
  },

  pointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const s = useCoilStore.getState();
    if (!s.active) return false;

    if (s.step === 'pick-plane') {
      const hit = pickBestPlaneUnderPointer(host);
      if (hit) {
        host.hoverFace?.(null);
        s.pickPlane(hit.plane, hit.faceRef);
      }
      return true;
    }

    if (s.step === 'pick-center' && s.plane) {
      const pt = rayPointOnPlane(host, s.plane);
      if (pt) {
        s.pickCenter(pt.uv, pt.point);
        footprintDrag = {
          startX: event.clientX,
          startY: event.clientY,
          dragged: false,
          pointerId: event.pointerId,
        };
        if (event.pointerId !== undefined && event.pointerType !== 'touch') {
          host.capturePointer?.(event.pointerId);
        }
      }
      return true;
    }

    if (s.step === 'pick-diameter' && s.plane && s.center) {
      footprintDrag = null;
      const pt = rayPointOnPlane(host, s.plane);
      if (pt) {
        const r = Math.hypot(
          pt.point[0] - s.center[0],
          pt.point[1] - s.center[1],
          pt.point[2] - s.center[2],
        );
        const diam = Math.max(2, snapHalfMm(r * 2));
        s.confirmDiameter(diam);
      } else {
        s.confirmDiameter();
      }
      return true;
    }

    return false;
  },

  pointerMove: (event: ToolPointer, host: ToolGestureHost) => {
    if (!footprintDrag) return false;
    const s = useCoilStore.getState();
    if (!s.active || s.step !== 'pick-diameter' || !s.plane || !s.center) {
      footprintDrag = null;
      return false;
    }
    if (!footprintDrag.dragged && Math.hypot(event.clientX - footprintDrag.startX, event.clientY - footprintDrag.startY) >= 8) {
      footprintDrag.dragged = true;
    }
    const pt = rayPointOnPlane(host, s.plane);
    if (pt) {
      const r = Math.hypot(
        pt.point[0] - s.center[0],
        pt.point[1] - s.center[1],
        pt.point[2] - s.center[2],
      );
      const diam = Math.max(2, snapHalfMm(r * 2));
      s.previewDiameter(diam);
    }
    host.setCursor('crosshair');
    return true;
  },

  pointerUp: (_event: ToolPointer, host: ToolGestureHost) => {
    if (!footprintDrag) return;
    const drag = footprintDrag;
    footprintDrag = null;
    if (drag.pointerId !== undefined) host.releasePointer?.(drag.pointerId);
    if (!drag.dragged) return;
    const s = useCoilStore.getState();
    if (!s.active || s.step !== 'pick-diameter' || !s.plane || !s.center) return;
    const pt = rayPointOnPlane(host, s.plane);
    if (pt) {
      const r = Math.hypot(
        pt.point[0] - s.center[0],
        pt.point[1] - s.center[1],
        pt.point[2] - s.center[2],
      );
      const diam = Math.max(2, snapHalfMm(r * 2));
      s.confirmDiameter(diam);
    } else {
      s.confirmDiameter();
    }
    host.clearPress?.();
  },
};
