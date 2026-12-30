/**
 * Generic viewport gesture layer for declarative Kerno plugins (`src/plugins/pluginGesture.ts`).
 *
 * Uses Kerno's exact native primitive placement helpers (`pickBestPlaneUnderPointer`,
 * `rayPointOnPlane`, `arrowUnderPointer`) so plugins have the exact same Origin plane cards,
 * construction-plane / face hover highlights, point snapping, cursors, and multi-axis
 * 3D drag arrows as built-in tools like Box, Cylinder, Sphere, and Torus.
 */
import * as THREE from 'three';
import { formatUserLength } from '../core/expressions/units';
import { completeTopoRef } from '../core/naming/topoRef';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { pickBestPlaneUnderPointer, rayPointOnPlane, screenAlong } from '../solid/sphereGesture';
import { getPrimitiveSnapIndicator } from '../solid/primitiveSnap';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import {
  activePluginGizmoFrame,
  activePluginPlane,
  getActivePluginDef,
  getPluginGizmoArrowInputs,
  parsePluginLengthMm,
  usePluginToolStore,
} from './session';
import type { PluginFaceValue } from './types';

interface PluginArrowDrag {
  inputId: string;
  min?: number;
  max?: number;
  sign: 1 | -1;
  origin: THREE.Vector3;
  direction: THREE.Vector3;
  x: number;
  y: number;
  startVal: number;
  grabAlong: number | null;
  screenX: number;
  screenY: number;
  wpp: number;
}

let activeDrag: PluginArrowDrag | null = null;
let footprintDrag: { startX: number; startY: number; dragged: boolean; pointerId?: number } | null = null;

function snapHalfMm(v: number): number {
  return Math.round(v * 2) / 2;
}

function nonZeroHalfMm(v: number): number {
  const s = Math.round(v * 2) / 2;
  if (Math.abs(s) < 0.5) return v < 0 ? -0.5 : 0.5;
  return s;
}

function footprintDim(raw: number, snapped: boolean): number {
  if (snapped) {
    const clean = Math.round(raw * 1e7) / 1e7;
    if (Math.abs(clean) < 1e-4) return raw < 0 ? -0.5 : 0.5;
    return clean;
  }
  return nonZeroHalfMm(raw);
}

function formatExactLength(mm: number): string {
  const clean4 = Math.round(mm * 1e4) / 1e4;
  if (Math.abs(mm - clean4) < 1e-7) return formatUserLength(clean4);
  const exact = Math.round(mm * 1e7) / 1e7;
  return Object.is(exact, -0) ? '0' : String(exact);
}

export const pluginGesture: ToolGesture = {
  preemptPointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const state = usePluginToolStore.getState();
    if (!state.active || state.pickMode !== null) return false;
    const def = getActivePluginDef(state);
    const arrowInputs = getPluginGizmoArrowInputs(def);
    if (arrowInputs.length === 0) return false;
    const arrows = host.pluginArrows ?? [];
    if (arrows.length === 0) return false;
    const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
    if (!hit) return false;

    const arrowIdx = arrows.indexOf(hit);
    const arrowInput = arrowInputs[arrowIdx] ?? arrowInputs[0]!;
    const startVal = parsePluginLengthMm(state.values[arrowInput.id]) ?? 40;
    const along = screenAlong(hit, host);
    const grabAlong = dragDistance(host.raycaster.ray, hit.origin, hit.direction, host.camera);

    activeDrag = {
      inputId: arrowInput.id,
      min: arrowInput.min,
      max: arrowInput.max,
      sign: startVal < 0 ? -1 : 1,
      origin: hit.origin.clone(),
      direction: hit.direction.clone(),
      x: event.clientX,
      y: event.clientY,
      startVal,
      grabAlong,
      screenX: along.screenX,
      screenY: along.screenY,
      wpp: along.wpp,
    };

    host.markArrow(arrows, hit);
    host.setCursor('grabbing');
    state.setActiveGizmoInputId(arrowInput.id);
    grabDragArrow(`plugin-${arrowInput.id}`);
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
    let nextVal = snapHalfMm(activeDrag.startVal + delta * activeDrag.sign);
    if (activeDrag.min !== undefined) nextVal = Math.max(activeDrag.min, nextVal);
    if (activeDrag.max !== undefined) nextVal = Math.min(activeDrag.max, nextVal);
    usePluginToolStore.getState().setValue(activeDrag.inputId, formatUserLength(nextVal), 'drag');
    return true;
  },

  preemptPointerUp: (_event: ToolPointer, host: ToolGestureHost) => {
    if (!activeDrag) return false;
    const id = `plugin-${activeDrag.inputId}` as const;
    activeDrag = null;
    host.setCursor('default');
    requestDragFocus(id);
    return true;
  },

  hoverPointerMove: (_event: ToolPointer, host: ToolGestureHost) => {
    const state = usePluginToolStore.getState();
    if (!state.active) return false;
    const def = getActivePluginDef(state);
    if (!def) return false;

    if (state.pickMode?.kind === 'plane') {
      const hit = pickBestPlaneUnderPointer(host);
      if (hit) {
        state.setHoverPlane(hit.hover);
        host.hoverFace?.(hit.hover.kind === 'face' ? hit.hover.key : null);
        host.setCursor('pointer');
      } else {
        state.setHoverPlane(null);
        host.hoverFace?.(null);
        host.setCursor('default');
      }
      return true;
    }

    if (state.pickMode?.kind === 'point') {
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      host.hoverFace?.(null);
      if (plane) {
        const pt = rayPointOnPlane(host, plane);
        state.setHoverPoint(pt);
        host.setCursor(pt ? 'crosshair' : 'default');
      } else {
        state.setHoverPoint(null);
        host.setCursor('default');
      }
      return true;
    }

    if (state.pickMode?.kind === 'footprint') {
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      const ptVal = state.values[state.pickMode.pointInputId] as { point?: [number, number, number] } | null;
      host.hoverFace?.(null);
      if (plane && ptVal?.point) {
        const pt = rayPointOnPlane(host, plane);
        if (pt) {
          const dx = pt.point[0] - ptVal.point[0];
          const dy = pt.point[1] - ptVal.point[1];
          const dz = pt.point[2] - ptVal.point[2];
          const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
          const len = footprintDim(dx * plane.x[0] + dy * plane.x[1] + dz * plane.x[2], snapped);
          const wid = footprintDim(dx * plane.y[0] + dy * plane.y[1] + dz * plane.y[2], snapped);
          state.previewFootprint(len, wid);
        }
      }
      host.setCursor('crosshair');
      return true;
    }

    if (state.pickMode?.kind === 'face') {
      const hit = pickBestPlaneUnderPointer(host);
      if (hit && hit.hover.kind === 'face') {
        host.hoverFace?.(hit.hover.key);
        host.setCursor('pointer');
      } else {
        host.hoverFace?.(null);
        host.setCursor('crosshair');
      }
      return true;
    }

    const arrows = host.pluginArrows ?? [];
    if (arrows.length > 0) {
      const hit = arrowUnderPointer(host.raycaster, arrows, host.camera, host.pickHeight);
      host.markArrow(arrows, hit);
      if (hit) {
        host.hoverFace?.(null);
        host.setCursor('grab');
        return true;
      }
      // In size mode, hovering a solid face highlights it for click-to-snap distance!
      if (state.pickMode === null && state.activeGizmoInputId) {
        const faceHit = pickBestPlaneUnderPointer(host);
        if (faceHit && faceHit.hover.kind === 'face') {
          host.hoverFace?.(faceHit.hover.key);
          host.setCursor('pointer');
          return true;
        }
        host.hoverFace?.(null);
      }
    }

    return false;
  },

  pointerDown: (event: ToolPointer, host: ToolGestureHost) => {
    const state = usePluginToolStore.getState();
    if (!state.active) return false;
    const def = getActivePluginDef(state);
    if (!def) return false;

    // Click a solid face in size mode to snap the active arrow's distance flush to that face!
    if (state.pickMode === null && state.activeGizmoInputId) {
      const arrowInput = getPluginGizmoArrowInputs(def).find(
        (i) => i.id === state.activeGizmoInputId,
      );
      if (arrowInput) {
        const hit = pickBestPlaneUnderPointer(host);
        if (hit && hit.hover.kind === 'face') {
          const frame = activePluginGizmoFrame(def, state.values);
          const axisRaw =
            arrowInput.gizmo === 'x'
              ? frame.x
              : arrowInput.gizmo === 'y'
                ? frame.y
                : frame.normal;
          const aLen = Math.hypot(axisRaw[0], axisRaw[1], axisRaw[2]) || 1;
          const ax = axisRaw[0] / aLen;
          const ay = axisRaw[1] / aLen;
          const az = axisRaw[2] / aLen;
          const dx = hit.plane.origin[0] - frame.origin[0];
          const dy = hit.plane.origin[1] - frame.origin[1];
          const dz = hit.plane.origin[2] - frame.origin[2];
          let dist = Math.round((dx * ax + dy * ay + dz * az) * 1e7) / 1e7;
          if (arrowInput.min !== undefined) dist = Math.max(arrowInput.min, dist);
          if (arrowInput.max !== undefined) dist = Math.min(arrowInput.max, dist);
          if (Math.abs(dist) > 1e-4) {
            state.setValue(arrowInput.id, formatExactLength(dist), 'drag');
            host.hoverFace?.(null);
            return true;
          }
        }
      }
      return false;
    }

    if (!state.pickMode) return false;

    if (state.pickMode.kind === 'plane') {
      const hit = pickBestPlaneUnderPointer(host);
      if (hit) {
        host.hoverFace?.(null);
        state.pickPlane(hit.plane, hit.faceRef);
      }
      return true;
    }

    if (state.pickMode.kind === 'point') {
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      if (plane) {
        const pt = rayPointOnPlane(host, plane);
        if (pt) {
          state.pickPoint(pt.uv, pt.point);
          if (usePluginToolStore.getState().pickMode?.kind === 'footprint') {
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
        }
      }
      return true;
    }

    if (state.pickMode.kind === 'footprint') {
      footprintDrag = null;
      const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
      const ptVal = state.values[state.pickMode.pointInputId] as { point?: [number, number, number] } | null;
      if (plane && ptVal?.point) {
        const pt = rayPointOnPlane(host, plane);
        if (pt) {
          const dx = pt.point[0] - ptVal.point[0];
          const dy = pt.point[1] - ptVal.point[1];
          const dz = pt.point[2] - ptVal.point[2];
          const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
          const len = footprintDim(dx * plane.x[0] + dy * plane.x[1] + dz * plane.x[2], snapped);
          const wid = footprintDim(dx * plane.y[0] + dy * plane.y[1] + dz * plane.y[2], snapped);
          state.confirmFootprint(len, wid);
          return true;
        }
      }
      state.confirmFootprint();
      return true;
    }

    if (state.pickMode.kind === 'face') {
      const hit = pickBestPlaneUnderPointer(host);
      if (!hit || hit.hover.kind !== 'face') return true;
      const plane = hit.plane;
      const bodyId = plane.body ?? '';
      const faceName = plane.faceName ?? '';
      const solid = host.solids.find((s) => s.bodyId === bodyId);
      const sig = solid?.nameTable?.faces.get(faceName)?.signature;
      const faceRef =
        bodyId && faceName
          ? completeTopoRef({ kind: 'topo', body: bodyId, name: faceName, signature: sig, policy: 'best' })
          : undefined;
      const picked: PluginFaceValue = {
        bodyId,
        faceName,
        origin: plane.origin,
        normal: plane.normal,
        x: plane.x,
        y: plane.y,
        ...(faceRef ? { faceRef } : {}),
      };
      host.hoverFace?.(null);
      state.pickFace(picked);
      return true;
    }

    return false;
  },

  pointerMove: (event: ToolPointer, host: ToolGestureHost) => {
    if (!footprintDrag) return false;
    const state = usePluginToolStore.getState();
    const def = getActivePluginDef(state);
    if (!state.active || !def || state.pickMode?.kind !== 'footprint') {
      footprintDrag = null;
      return false;
    }
    if (
      !footprintDrag.dragged &&
      Math.hypot(event.clientX - footprintDrag.startX, event.clientY - footprintDrag.startY) >= 8
    ) {
      footprintDrag.dragged = true;
    }
    const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
    const ptVal = state.values[state.pickMode.pointInputId] as { point?: [number, number, number] } | null;
    if (plane && ptVal?.point) {
      const pt = rayPointOnPlane(host, plane);
      if (pt) {
        const dx = pt.point[0] - ptVal.point[0];
        const dy = pt.point[1] - ptVal.point[1];
        const dz = pt.point[2] - ptVal.point[2];
        const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
        const len = footprintDim(dx * plane.x[0] + dy * plane.x[1] + dz * plane.x[2], snapped);
        const wid = footprintDim(dx * plane.y[0] + dy * plane.y[1] + dz * plane.y[2], snapped);
        state.previewFootprint(len, wid);
      }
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
    const state = usePluginToolStore.getState();
    const def = getActivePluginDef(state);
    if (!state.active || !def || state.pickMode?.kind !== 'footprint') return;
    const plane = activePluginPlane(def, state.values, state.pickMode.planeInputId);
    const ptVal = state.values[state.pickMode.pointInputId] as { point?: [number, number, number] } | null;
    if (plane && ptVal?.point) {
      const pt = rayPointOnPlane(host, plane);
      if (pt) {
        const dx = pt.point[0] - ptVal.point[0];
        const dy = pt.point[1] - ptVal.point[1];
        const dz = pt.point[2] - ptVal.point[2];
        const snapped = pt.snappedOrigin || getPrimitiveSnapIndicator() !== null;
        const len = footprintDim(dx * plane.x[0] + dy * plane.x[1] + dz * plane.x[2], snapped);
        const wid = footprintDim(dx * plane.y[0] + dy * plane.y[1] + dz * plane.y[2], snapped);
        state.confirmFootprint(len, wid);
      } else {
        state.confirmFootprint();
      }
    } else {
      state.confirmFootprint();
    }
    host.clearPress?.();
  },
};
