import * as THREE from 'three';
import { formatUserLength } from '../core/expressions/units';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import { parseBoxDimMm, useBoxStore } from './boxSession';
import { pickBestPlaneUnderPointer, rayPointOnPlane, screenAlong } from './sphereGesture';

interface BoxArrowDrag {
  kind: 'height' | 'length' | 'width';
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

let activeDrag: BoxArrowDrag | null = null;
let footprintDrag: { startX: number; startY: number; dragged: boolean; pointerId?: number } | null = null;

function snapHalfMm(v: number): number {
  return Math.round(v * 2) / 2;
}

function nonZeroHalfMm(v: number): number {
  const s = snapHalfMm(v);
  if (Math.abs(s) < 0.5) return s >= 0 ? 0.5 : -0.5;
  return s;
}

export const boxGesture: ToolGesture = {
  preemptPointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const s = useBoxStore.getState();
    if (!s.active || s.step !== 'size') return false;
    const arrows = host.boxArrows ?? [];
    if (arrows.length === 0) return false;
    const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (!hit) return false;

    const idx = arrows.indexOf(hit);
    const kind: 'height' | 'length' | 'width' =
      idx === 0 ? 'height' : idx === 1 ? 'length' : 'width';
    const startValue =
      kind === 'height'
        ? (parseBoxDimMm(s.height) ?? 40)
        : kind === 'length'
          ? (parseBoxDimMm(s.length) ?? 40)
          : (parseBoxDimMm(s.width) ?? 40);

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
      kind === 'height' ? 'box-height' : kind === 'length' ? 'box-length' : 'box-width',
    );
    return true;
  },

  preemptPointerMove: (event: ToolPointer, host: ToolGestureHost) => {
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

    const next = nonZeroHalfMm(activeDrag.startValue + delta);
    const store = useBoxStore.getState();
    if (activeDrag.kind === 'height') {
      store.setHeight(formatUserLength(next), 'drag');
    } else if (activeDrag.kind === 'length') {
      store.setLength(formatUserLength(next), 'drag');
    } else {
      store.setWidth(formatUserLength(next), 'drag');
    }
    return true;
  },

  preemptPointerUp: (_event: ToolPointer, host: ToolGestureHost) => {
    if (!activeDrag) return false;
    const inputId =
      activeDrag.kind === 'height'
        ? 'box-height'
        : activeDrag.kind === 'length'
          ? 'box-length'
          : 'box-width';
    activeDrag = null;
    host.setCursor('default');
    requestDragFocus(inputId);
    return true;
  },

  hoverPointerMove: (_event: ToolPointer, host: ToolGestureHost) => {
    const s = useBoxStore.getState();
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

    if (s.step === 'pick-corner1' && s.plane) {
      host.hoverFace?.(null);
      const pt = rayPointOnPlane(host, s.plane);
      s.setHoverCorner(pt);
      host.setCursor(pt ? 'crosshair' : 'default');
      return true;
    }

    if (s.step === 'pick-corner2' && s.plane && s.corner) {
      host.hoverFace?.(null);
      const pt = rayPointOnPlane(host, s.plane);
      if (pt) {
        const dx = pt.point[0] - s.corner[0];
        const dy = pt.point[1] - s.corner[1];
        const dz = pt.point[2] - s.corner[2];
        const len = nonZeroHalfMm(dx * s.plane.x[0] + dy * s.plane.x[1] + dz * s.plane.x[2]);
        const wid = nonZeroHalfMm(dx * s.plane.y[0] + dy * s.plane.y[1] + dz * s.plane.y[2]);
        s.previewFootprint(len, wid);
      }
      host.setCursor('crosshair');
      return true;
    }

    if (s.step === 'size') {
      const arrows = host.boxArrows ?? [];
      const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
      host.markArrow(arrows, hit);
      host.setCursor(hit ? 'grab' : 'default');
      return true;
    }

    return false;
  },

  pointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const s = useBoxStore.getState();
    if (!s.active) return false;

    if (s.step === 'pick-plane') {
      const hit = pickBestPlaneUnderPointer(host);
      if (hit) {
        host.hoverFace?.(null);
        s.pickPlane(hit.plane, hit.faceRef);
      }
      return true;
    }

    if (s.step === 'pick-corner1' && s.plane) {
      const pt = rayPointOnPlane(host, s.plane);
      if (pt) {
        s.pickCorner1(pt.uv, pt.point);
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

    if (s.step === 'pick-corner2' && s.plane && s.corner) {
      footprintDrag = null;
      const pt = rayPointOnPlane(host, s.plane);
      if (pt) {
        const dx = pt.point[0] - s.corner[0];
        const dy = pt.point[1] - s.corner[1];
        const dz = pt.point[2] - s.corner[2];
        const len = nonZeroHalfMm(dx * s.plane.x[0] + dy * s.plane.x[1] + dz * s.plane.x[2]);
        const wid = nonZeroHalfMm(dx * s.plane.y[0] + dy * s.plane.y[1] + dz * s.plane.y[2]);
        s.confirmFootprint(len, wid);
      } else {
        s.confirmFootprint();
      }
      return true;
    }

    return false;
  },

  pointerMove: (event: ToolPointer, host: ToolGestureHost) => {
    if (!footprintDrag) return false;
    const s = useBoxStore.getState();
    if (!s.active || s.step !== 'pick-corner2' || !s.plane || !s.corner) {
      footprintDrag = null;
      return false;
    }
    if (!footprintDrag.dragged && Math.hypot(event.clientX - footprintDrag.startX, event.clientY - footprintDrag.startY) >= 8) {
      footprintDrag.dragged = true;
    }
    const pt = rayPointOnPlane(host, s.plane);
    if (pt) {
      const dx = pt.point[0] - s.corner[0];
      const dy = pt.point[1] - s.corner[1];
      const dz = pt.point[2] - s.corner[2];
      const len = nonZeroHalfMm(dx * s.plane.x[0] + dy * s.plane.x[1] + dz * s.plane.x[2]);
      const wid = nonZeroHalfMm(dx * s.plane.y[0] + dy * s.plane.y[1] + dz * s.plane.y[2]);
      s.previewFootprint(len, wid);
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
    const s = useBoxStore.getState();
    if (!s.active || s.step !== 'pick-corner2' || !s.plane || !s.corner) return;
    const pt = rayPointOnPlane(host, s.plane);
    if (pt) {
      const dx = pt.point[0] - s.corner[0];
      const dy = pt.point[1] - s.corner[1];
      const dz = pt.point[2] - s.corner[2];
      const len = nonZeroHalfMm(dx * s.plane.x[0] + dy * s.plane.x[1] + dz * s.plane.x[2]);
      const wid = nonZeroHalfMm(dx * s.plane.y[0] + dy * s.plane.y[1] + dz * s.plane.y[2]);
      s.confirmFootprint(len, wid);
    } else {
      s.confirmFootprint();
    }
    host.clearPress?.();
  },
};
