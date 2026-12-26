import * as THREE from 'three';
import { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { formatUserLength } from '../core/expressions/units';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import type { ExtrudeArrow } from '../viewport/loopFill';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import { parseTorusLengthMm, useTorusStore } from './torusSession';
import { pickBestPlaneUnderPointer, rayPointOnPlane, screenAlong } from './sphereGesture';

interface TorusArrowDrag {
  kind: 'diameter' | 'thickness';
  arrow: ExtrudeArrow;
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

let activeDrag: TorusArrowDrag | null = null;
let footprintDrag: { startX: number; startY: number; dragged: boolean; pointerId?: number } | null = null;

function snapHalfMm(v: number): number {
  return Math.round(v * 2) / 2;
}

export const torusGesture: ToolGesture = {
  preemptPointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const s = useTorusStore.getState();
    if (!s.active || s.step !== 'size') return false;
    const arrows = host.torusArrows ?? [];
    if (arrows.length === 0) return false;
    const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (!hit) return false;

    const kind: 'diameter' | 'thickness' = arrows.indexOf(hit) === 0 ? 'diameter' : 'thickness';
    const startRadius =
      kind === 'diameter'
        ? (parseTorusLengthMm(s.diameter) ?? 40) / 2
        : (parseTorusLengthMm(s.thickness) ?? 10) / 2;

    const along = screenAlong(hit, host);
    const grabAlong = dragDistance(host.raycaster.ray, hit.origin, hit.direction, host.camera);

    activeDrag = {
      kind,
      arrow: hit,
      origin: hit.origin.clone(),
      direction: hit.direction.clone(),
      x: event.clientX,
      y: event.clientY,
      startRadius,
      grabAlong,
      screenX: along.screenX,
      screenY: along.screenY,
      wpp: along.wpp,
    };

    host.markArrow(arrows, hit);
    host.setCursor('grabbing');
    grabDragArrow(kind === 'diameter' ? 'torus-diameter' : 'torus-thickness');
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

    const s = useTorusStore.getState();
    if (activeDrag.kind === 'diameter') {
      const thickMm = parseTorusLengthMm(s.thickness) ?? 10;
      const minRadius = Math.max(1, thickMm / 2 + 0.5);
      const nextRadius = Math.max(minRadius, snapHalfMm(activeDrag.startRadius + delta));
      s.setDiameter(formatUserLength(nextRadius * 2), 'drag');
    } else {
      const diamMm = parseTorusLengthMm(s.diameter) ?? 40;
      const maxRadius = Math.max(0.5, diamMm / 2 - 0.5);
      const nextRadius = Math.min(maxRadius, Math.max(0.5, snapHalfMm(activeDrag.startRadius + delta)));
      s.setThickness(formatUserLength(nextRadius * 2), 'drag');
    }
    return true;
  },

  preemptPointerUp: (_event: ToolPointer, host: ToolGestureHost) => {
    if (!activeDrag) return false;
    const inputId = activeDrag.kind === 'diameter' ? 'torus-diameter' : 'torus-thickness';
    activeDrag = null;
    host.setCursor('default');
    requestDragFocus(inputId);
    return true;
  },

  hoverPointerMove: (_event: ToolPointer, host: ToolGestureHost) => {
    const s = useTorusStore.getState();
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
      const arrows = host.torusArrows ?? [];
      const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
      host.markArrow(arrows, hit);
      host.setCursor(hit ? 'grab' : 'default');
      return true;
    }

    return false;
  },

  pointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const s = useTorusStore.getState();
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
    const s = useTorusStore.getState();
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
    const s = useTorusStore.getState();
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
