import * as THREE from 'three';
import { useSelectionStore } from '../session/selection';
import { snapRotationAngle } from '../solid/moveSnap';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { frameVectors, rayPointOnPlane, toPlaneUv, worldUnitsPerPixel } from '../viewport/planes';
import type { ToolGestureHost, ToolPointer } from './gesture';
import { registerSketchTool } from './registry';
import { useSketchStore } from './store';

function SketchMoveIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M 8 2 L 8 14 M 2 8 L 14 8 M 8 2 L 6.2 3.8 M 8 2 L 9.8 3.8 M 8 14 L 6.2 12.2 M 8 14 L 9.8 12.2 M 2 8 L 3.8 6.2 M 2 8 L 3.8 9.8 M 14 8 L 12.2 6.2 M 14 8 L 12.2 9.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type SketchActiveDrag =
  | {
      kind: 'translate';
      axis: 0 | 1;
      axisDir: THREE.Vector3;
      origin: THREE.Vector3;
      startVal: number;
      grabAlong: number | null;
      startX: number;
      startY: number;
      screenX: number;
      screenY: number;
      wpp: number;
    }
  | {
      kind: 'free';
      startUv: [number, number];
      startTx: number;
      startTy: number;
    }
  | {
      kind: 'rotate';
      origin: THREE.Vector3;
      u: THREE.Vector3;
      v: THREE.Vector3;
      plane: THREE.Plane;
      lastAngle: number;
      accumulatedRad: number;
      startAngleDeg: number;
    };

let activeDrag: SketchActiveDrag | null = null;

function cleanNum(n: number, decimals = 3): number {
  const f = 10 ** decimals;
  const r = Math.round(n * f) / f;
  return r === 0 ? 0 : r;
}

function wrapDeltaRad(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function screenAlongAxis(origin: THREE.Vector3, axisDir: THREE.Vector3, host: ToolGestureHost) {
  const head = origin.clone().project(host.camera);
  const tip = origin.clone().add(axisDir).project(host.camera);
  let screenX = ((tip.x - head.x) * host.viewWidth) / 2;
  let screenY = (-(tip.y - head.y) * host.viewHeight) / 2;
  const len = Math.hypot(screenX, screenY);
  if (len > 6) {
    screenX /= len;
    screenY /= len;
  } else {
    screenX = 0;
    screenY = -1;
  }
  const wpp = worldUnitsPerPixel(
    host.camera,
    host.viewHeight,
    Math.max(host.camera.position.distanceTo(origin), 1),
  );
  return { screenX, screenY, wpp };
}

function pointerAngleInPlane(
  host: ToolGestureHost,
  plane: THREE.Plane,
  origin: THREE.Vector3,
  u: THREE.Vector3,
  v: THREE.Vector3,
): number | null {
  const hit = host.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
  if (!hit) return null;
  const rel = hit.sub(origin);
  return Math.atan2(rel.dot(v), rel.dot(u));
}

function sketchMovePointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketch = useSketchStore.getState();
  if (sketch.mode !== 'draw' || sketch.tool !== 'sketchMove' || !sketch.plane) return false;

  // 1. Set Pivot picking mode
  if (sketch.sketchMovePickPivot) {
    const hit = rayPointOnPlane(host.raycaster, sketch.plane, sketch.placement);
    if (hit) {
      const snapped = host.snapOnPlane?.(hit, sketch.plane);
      const uv: [number, number] = snapped
        ? snapped.uv
        : toPlaneUv(hit, sketch.plane, sketch.placement);
      sketch.setSketchMovePivot([cleanNum(uv[0], 3), cleanNum(uv[1], 3)]);
      host.setCursor('default');
    }
    return true;
  }

  // 2. Gizmo hit test (arrows, center bead, rotation ring)
  const gizmo = host.sketchMoveGizmo;
  if (gizmo && host.dom && sketch.sketchMoveIds.length > 0) {
    const hit = gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom);
    if (hit) {
      const frame = frameVectors(sketch.plane, sketch.placement);
      const origin = gizmo.origin.clone();

      if (hit.kind === 'translate' && (hit.axis === 0 || hit.axis === 1)) {
        const axis = hit.axis;
        const axisDir = (axis === 0 ? frame.x : frame.y).clone().normalize();
        const startVal = axis === 0 ? sketch.sketchMoveTx : sketch.sketchMoveTy;
        const planeHit = rayPointOnPlane(host.raycaster, sketch.plane, sketch.placement);
        const grabAlong = planeHit ? planeHit.clone().sub(origin).dot(axisDir) : null;
        const { screenX, screenY, wpp } = screenAlongAxis(origin, axisDir, host);
        activeDrag = {
          kind: 'translate',
          axis,
          axisDir,
          origin,
          startVal,
          grabAlong,
          startX: event.clientX,
          startY: event.clientY,
          screenX,
          screenY,
          wpp,
        };
        gizmo.setHot(hit);
        sketch.setSketchMoveActiveEdit({
          kind: 'translate',
          axis,
          value: cleanNum(startVal, 3),
          dragging: true,
        });
        sketch.bumpSketchMoveDragSeq();
        grabDragArrow('move-active');
        host.setCursor('grabbing');
        return true;
      }

      if (hit.kind === 'free') {
        const planeHit = rayPointOnPlane(host.raycaster, sketch.plane, sketch.placement);
        if (planeHit) {
          const snapped = host.snapOnPlane?.(planeHit, sketch.plane);
          const startUv: [number, number] = snapped
            ? snapped.uv
            : toPlaneUv(planeHit, sketch.plane, sketch.placement);
          activeDrag = {
            kind: 'free',
            startUv,
            startTx: sketch.sketchMoveTx,
            startTy: sketch.sketchMoveTy,
          };
          gizmo.setHot(hit);
          sketch.setSketchMoveActiveEdit({
            kind: 'translate',
            axis: 0,
            value: cleanNum(sketch.sketchMoveTx, 3),
            dragging: true,
          });
          sketch.bumpSketchMoveDragSeq();
          grabDragArrow('move-active');
          host.setCursor('grabbing');
          return true;
        }
      }

      if (hit.kind === 'rotate') {
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(frame.normal, origin);
        const startRad = pointerAngleInPlane(host, plane, origin, frame.x, frame.y);
        if (startRad !== null) {
          activeDrag = {
            kind: 'rotate',
            origin,
            u: frame.x.clone().normalize(),
            v: frame.y.clone().normalize(),
            plane,
            lastAngle: startRad,
            accumulatedRad: 0,
            startAngleDeg: sketch.sketchMoveAngle,
          };
          gizmo.setHot(hit);
          sketch.setSketchMoveActiveEdit({
            kind: 'rotate',
            axis: 2,
            value: cleanNum(sketch.sketchMoveAngle, 2),
            dragging: true,
          });
          sketch.bumpSketchMoveDragSeq();
          grabDragArrow('move-active');
          host.setCursor('grabbing');
          return true;
        }
      }
    }
  }

  // 3. Click curve to toggle selection
  const curveHit = host.sketchCurveAt?.(event) ?? null;
  if (curveHit && curveHit.sketchId === sketch.sketchId) {
    const deselectOnly = event.shiftKey || event.ctrlKey || event.metaKey;
    sketch.toggleSketchMoveId(curveHit.lineId, deselectOnly);
    return true;
  }

  // Empty space: let Viewport start a marquee drag-select.
  return false;
}

function sketchMovePointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketch = useSketchStore.getState();
  if (sketch.mode !== 'draw' || sketch.tool !== 'sketchMove' || !sketch.plane) return false;

  if (activeDrag) {
    if (activeDrag.kind === 'translate') {
      const planeHit = rayPointOnPlane(host.raycaster, sketch.plane, sketch.placement);
      let delta = 0;
      if (planeHit && activeDrag.grabAlong !== null) {
        const along = planeHit.clone().sub(activeDrag.origin).dot(activeDrag.axisDir);
        delta = along - activeDrag.grabAlong;
      } else {
        const dx = event.clientX - activeDrag.startX;
        const dy = event.clientY - activeDrag.startY;
        delta = (dx * activeDrag.screenX + dy * activeDrag.screenY) * activeDrag.wpp;
      }
      const nextVal = cleanNum(activeDrag.startVal + delta, 2);
      if (activeDrag.axis === 0) {
        sketch.setSketchMoveDelta({ tx: nextVal });
      } else {
        sketch.setSketchMoveDelta({ ty: nextVal });
      }
      sketch.setSketchMoveActiveEdit({
        kind: 'translate',
        axis: activeDrag.axis,
        value: nextVal,
        dragging: true,
      });
      return true;
    }

    if (activeDrag.kind === 'free') {
      const planeHit = rayPointOnPlane(host.raycaster, sketch.plane, sketch.placement);
      if (planeHit) {
        const snapped = host.snapOnPlane?.(planeHit, sketch.plane);
        const uv: [number, number] = snapped
          ? snapped.uv
          : toPlaneUv(planeHit, sketch.plane, sketch.placement);
        if (snapped) {
          sketch.setCursor([snapped.point.x, snapped.point.y, snapped.point.z], snapped.kind, [], snapped.targets);
        } else {
          sketch.setCursor(null);
        }
        const nextTx = cleanNum(activeDrag.startTx + (uv[0] - activeDrag.startUv[0]), 2);
        const nextTy = cleanNum(activeDrag.startTy + (uv[1] - activeDrag.startUv[1]), 2);
        sketch.setSketchMoveDelta({ tx: nextTx, ty: nextTy });
        sketch.setSketchMoveActiveEdit({
          kind: 'translate',
          axis: 0,
          value: nextTx,
          dragging: true,
        });
      }
      return true;
    }

    if (activeDrag.kind === 'rotate') {
      const rad = pointerAngleInPlane(
        host,
        activeDrag.plane,
        activeDrag.origin,
        activeDrag.u,
        activeDrag.v,
      );
      if (rad !== null) {
        const step = wrapDeltaRad(rad - activeDrag.lastAngle);
        activeDrag.lastAngle = rad;
        activeDrag.accumulatedRad += step;
        const rawDeg = activeDrag.startAngleDeg + (activeDrag.accumulatedRad * 180) / Math.PI;
        const { angleDeg: snappedDeg } = snapRotationAngle(rawDeg, !event.altKey);
        sketch.setSketchMoveDelta({ angle: snappedDeg });
        sketch.setSketchMoveActiveEdit({
          kind: 'rotate',
          axis: 2,
          value: snappedDeg,
          dragging: true,
        });
        host.sketchMoveGizmo?.setRingAngleDeg(2, snappedDeg);
      }
      return true;
    }
  }

  // If left mouse button is held without an active gizmo drag, a marquee drag is in progress.
  if (((event.buttons ?? 0) & 1) !== 0) {
    return false;
  }

  // Hover handling
  useSelectionStore.getState().hoverRegion(null);
  if (sketch.sketchMovePickPivot) {
    const planeHit = rayPointOnPlane(host.raycaster, sketch.plane, sketch.placement);
    if (planeHit) {
      const snapped = host.snapOnPlane?.(planeHit, sketch.plane);
      if (snapped) {
        sketch.setCursor([snapped.point.x, snapped.point.y, snapped.point.z], snapped.kind, [], snapped.targets);
      } else {
        sketch.setCursor(null);
      }
    } else {
      sketch.setCursor(null);
    }
    host.setCursor('crosshair');
    return true;
  }

  const gizmo = host.sketchMoveGizmo;
  if (gizmo && host.dom && sketch.sketchMoveIds.length > 0) {
    const hit = gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom);
    gizmo.setHot(hit);
    if (hit) {
      useSelectionStore.getState().hoverCurve(null);
      host.setCursor('pointer');
      return true;
    }
  }

  const curveHit = host.sketchCurveAt?.(event) ?? null;
  if (curveHit && curveHit.sketchId === sketch.sketchId) {
    useSelectionStore.getState().hoverCurve({
      kind: 'line',
      sketchId: curveHit.sketchId,
      lineId: curveHit.lineId,
    });
    host.setCursor('pointer');
    return true;
  }

  useSelectionStore.getState().hoverCurve(null);
  host.setCursor('default');
  return false;
}

function sketchMovePointerUp(_event: ToolPointer, host: ToolGestureHost): void {
  if (!activeDrag) return;
  const sketch = useSketchStore.getState();
  const prev = sketch.sketchMoveActiveEdit;
  activeDrag = null;
  sketch.setCursor(null);
  host.sketchMoveGizmo?.setHot(null);
  host.setCursor('default');
  if (prev) {
    sketch.setSketchMoveActiveEdit({ ...prev, dragging: false });
    sketch.bumpSketchMoveDragSeq();
    requestDragFocus('move-active');
  }
}

registerSketchTool({
  id: 'sketchMove',
  label: 'Move',
  section: 'Draw',
  family: 'sketch',
  icon: <SketchMoveIcon />,
  start: () => useSketchStore.getState().startSketchMove(),
  enterOrder: 60,
  enter: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'sketchMove')) return false;
    sketch.confirmSketchMove();
    return true;
  },
  gesture: {
    claimPointerDown: sketchMovePointerDown,
    claimPointerMove: sketchMovePointerMove,
    pointerUp: sketchMovePointerUp,
  },
});
