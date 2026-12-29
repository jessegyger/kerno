import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { curvesOf, useSelectionStore } from '../session/selection';
import { snapRotationAngle } from '../solid/moveSnap';
import { grabDragArrow, requestDragFocus } from '../ui/dragInput';
import { fromPlaneUv, rayPointOnPlane, toPlaneUv } from '../viewport/planes';
import { toScreen } from '../viewport/sketchSnapOverlay';
import { fitArc } from './arc';
import { runToolPointer, type ToolGestureHost, type ToolPointer } from './gesture';
import { solidEdgeOnSketchPlane } from './hostEdgePick';
import { sketchById, type SketchRecord } from './model';
import type { SketchPlacement } from './placement';
import { type PatternCircType } from './patternCirc';
import { patternMemberIds } from './patternRelation';
import { registerSketchTool } from './registry';
import { buildInferenceGuides, maybeTrackSketch, type SnapKind, type Uv } from './snaps';
import { type PlaneId, type Pt, useSketchStore } from './store';

function PatternCircIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="5.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
        strokeDasharray="1.8 1.8"
        opacity="0.65"
      />
      <circle cx="8" cy="8" r="1.1" fill="currentColor" opacity="0.85" />
      <circle cx="8" cy="2.8" r="1.65" fill="currentColor" opacity="0.95" />
      <circle cx="12.5" cy="10.6" r="1.55" fill="none" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="3.5" cy="10.6" r="1.55" fill="none" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

const EXACT_POINT_SNAPS = new Set<SnapKind>([
  'endpoint',
  'midpoint',
  'center',
]);

const CENTER_HIT_PX = 14;

let draggingPatternCenter = false;

type AngleDrag = {
  lastAngle: number;
  accumulatedRad: number;
  startSigned: number;
};

let angleDrag: AngleDrag | null = null;

function angleText(degrees: number): string {
  const rounded = Math.round(Math.abs(degrees) * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** Signed sweep shown on the wheel. Angle mode uses the flip as the sign. */
export function patternCircWheelDegrees(angle: string, type: PatternCircType, flip: boolean): number {
  const n = Number(angle);
  const mag = Number.isFinite(n) ? Math.min(360, Math.max(0, Math.abs(n))) : 180;
  return type === 'partial' && flip ? -mag : mag;
}

function angleWheelOpen(): boolean {
  const state = useSketchStore.getState();
  return state.patternCircType !== 'full' && state.patternCircCenter !== null;
}

/** Spinning the wheel writes the angle. A negative sweep in Angle mode flips direction. */
export function applyPatternCircWheelAngle(signedDeg: number): void {
  const state = useSketchStore.getState();
  const signed =
    state.patternCircType === 'partial'
      ? Math.max(-360, Math.min(360, signedDeg))
      : Math.max(0, Math.min(360, signedDeg));
  const text = angleText(signed);
  if (text !== state.patternCircAngle) state.setPatternCircAngle(text);
  if (state.patternCircType === 'partial') {
    const flip = signed < -1e-9;
    if (flip !== useSketchStore.getState().patternCircFlip) state.flipPatternCirc();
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
  const gizmo = host.patternCircAngleGizmo;
  if (!gizmo || !host.dom || !angleWheelOpen()) return false;
  const part = gizmo.hitTestBall(event.clientX, event.clientY, host.camera, host.dom);
  if (!part) return false;
  const rad = pointerAngleAround(host, gizmo.origin, gizmo.u, gizmo.v, gizmo.normal);
  if (rad === null) return false;
  const state = useSketchStore.getState();
  angleDrag = {
    lastAngle: rad,
    accumulatedRad: 0,
    startSigned: patternCircWheelDegrees(state.patternCircAngle, state.patternCircType, state.patternCircFlip),
  };
  gizmo.setHotBall(part);
  grabDragArrow('sketch-pattern-circ-angle');
  host.setCursor('grabbing');
  return true;
}

function dragAngleWheel(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!angleDrag) return false;
  const gizmo = host.patternCircAngleGizmo;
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
    applyPatternCircWheelAngle(snapped);
    const next = useSketchStore.getState();
    gizmo.setAngleDeg(patternCircWheelDegrees(next.patternCircAngle, next.patternCircType, next.patternCircFlip));
    gizmo.setHot(true);
  }
  host.setCursor('grabbing');
  return true;
}

function hoverAngleWheel(event: ToolPointer, host: ToolGestureHost): boolean {
  const gizmo = host.patternCircAngleGizmo;
  if (!gizmo || !host.dom || !angleWheelOpen()) return false;
  const part = gizmo.hitTestBall(event.clientX, event.clientY, host.camera, host.dom);
  if (!part) {
    gizmo.setHot(false);
    return false;
  }
  gizmo.setHotBall(part);
  useSketchStore.getState().setPatternCircCenterHover(null);
  host.setCursor('grab');
  return true;
}

/**
 * A marquee while a circular pattern edit is open must not replace the objects.
 * Clearing them hides the copies and leaves Escape as the only way back.
 */
export function applyPatternCircMarquee(ids: string[], additive: boolean): void {
  const state = useSketchStore.getState();
  if (state.mode !== 'draw' || state.tool !== 'patternCirc' || !state.sketchId) return;
  if (state.patternCircPick !== 'objects') return;
  if (state.editingPatternId) return;
  state.setPatternCircObjectIds(ids, additive);
}

function pointerNearUv(
  event: ToolPointer,
  host: ToolGestureHost,
  uv: [number, number],
  plane: PlaneId,
  placement: SketchPlacement | null | undefined,
): boolean {
  const world = fromPlaneUv(uv, plane, placement);
  const width = host.viewWidth || 1;
  const height = host.viewHeight || 1;
  const screen = toScreen(new THREE.Vector3(world.x, world.y, world.z), host.camera, width, height);
  if (screen.behind) return false;
  const rect = host.dom?.getBoundingClientRect();
  const x = rect ? event.clientX - rect.left : event.clientX;
  const y = rect ? event.clientY - rect.top : event.clientY;
  return Math.hypot(screen.x - x, screen.y - y) <= CENTER_HIT_PX;
}

function guideWorld(plane: PlaneId, guides: [Uv, Uv][]): [Pt, Pt][] {
  const placement = useSketchStore.getState().placement;
  return guides.map(([a, b]) => {
    const wa = fromPlaneUv(a, plane, placement);
    const wb = fromPlaneUv(b, plane, placement);
    return [
      [wa.x, wa.y, wa.z],
      [wb.x, wb.y, wb.z],
    ];
  });
}

export function resolveCurveCenterUv(sketch: SketchRecord, curveId: string): [number, number] | null {
  const ent = sketch.entities[curveId];
  if (ent && (ent.kind === 'circle' || ent.kind === 'arc')) {
    const c = sketch.solved[ent.center];
    if (c && c.length >= 2) return [c[0], c[1]];
  }
  const circle = sketch.circles.find((c) => c.id === curveId);
  if (circle) return [circle.center[0], circle.center[1]];
  const arc = sketch.arcs.find((a) => a.id === curveId);
  if (arc) {
    const fitted = fitArc(arc.start, arc.end, arc.mid);
    if (fitted) return [fitted.center[0], fitted.center[1]];
  }
  return null;
}

function resolveCenterPick(event: ToolPointer, host: ToolGestureHost): [number, number] | null {
  const sketchState = useSketchStore.getState();
  if (!sketchState.plane || !sketchState.sketchId) return null;
  const hit = rayPointOnPlane(host.raycaster, sketchState.plane, sketchState.placement);
  if (!hit) return null;
  const snapped = host.snapOnPlane?.(hit, sketchState.plane);
  const isExactPointSnap = snapped?.kind ? EXACT_POINT_SNAPS.has(snapped.kind) : false;

  if (!isExactPointSnap) {
    const curveHit = host.sketchCurveAt?.(event) ?? null;
    if (curveHit && curveHit.sketchId === sketchState.sketchId) {
      const sk = sketchById(useDocumentStore.getState().document, sketchState.sketchId);
      if (sk) {
        const centerUv = resolveCurveCenterUv(sk, curveHit.lineId);
        if (centerUv) return centerUv;
      }
    } else {
      const solidEdge = solidEdgeOnSketchPlane(event, host, sketchState.sketchId);
      if (solidEdge && (solidEdge.geom.kind === 'circle' || solidEdge.geom.kind === 'arc')) {
        return solidEdge.geom.center;
      }
    }
  }

  return snapped
    ? snapped.uv
    : toPlaneUv(hit, sketchState.plane, sketchState.placement);
}

function patternCircPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketchState = useSketchStore.getState();
  if (sketchState.mode !== 'draw' || sketchState.tool !== 'patternCirc' || !sketchState.plane) {
    return false;
  }

  if (
    sketchState.patternCircCenter &&
    pointerNearUv(event, host, sketchState.patternCircCenter, sketchState.plane, sketchState.placement)
  ) {
    draggingPatternCenter = true;
    sketchState.setPatternCircCenterHover(sketchState.patternCircCenter);
    return true;
  }

  if (claimAngleWheel(event, host)) return true;

  // 1. Center point picking mode
  if (sketchState.patternCircPick === 'center') {
    const centerUv = resolveCenterPick(event, host);
    if (centerUv) {
      sketchState.setPatternCircCenter(centerUv);
      sketchState.setCursor(null);
      useSelectionStore.getState().hoverCurve(null);
    }
    return true;
  }

  // 2. Click curve or on-plane solid edge to toggle object selection
  const curveHit = host.sketchCurveAt?.(event) ?? null;
  if (curveHit && curveHit.sketchId === sketchState.sketchId) {
    const deselectOnly = event.shiftKey || event.ctrlKey || event.metaKey;
    sketchState.togglePatternCircObject(curveHit.lineId, deselectOnly);
    return true;
  }
  if (sketchState.sketchId) {
    const solidEdge = solidEdgeOnSketchPlane(event, host, sketchState.sketchId);
    if (solidEdge) {
      const deselectOnly = event.shiftKey || event.ctrlKey || event.metaKey;
      sketchState.togglePatternCircSolidEdge(solidEdge, deselectOnly);
      useSelectionStore.getState().hoverCurve(null);
      return true;
    }
  }

  // Empty space in object-picking mode: let Viewport handle marquee drag-select
  return false;
}

function patternCircPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketchState = useSketchStore.getState();
  if (draggingPatternCenter && (sketchState.tool !== 'patternCirc' || sketchState.mode !== 'draw')) {
    draggingPatternCenter = false;
  }
  if (angleDrag && (sketchState.tool !== 'patternCirc' || sketchState.mode !== 'draw')) {
    angleDrag = null;
  }
  if (sketchState.mode !== 'draw' || sketchState.tool !== 'patternCirc' || !sketchState.plane) {
    return false;
  }

  if (draggingPatternCenter) {
    const centerUv = resolveCenterPick(event, host);
    if (centerUv) sketchState.movePatternCircCenter(centerUv);
    const center = useSketchStore.getState().patternCircCenter;
    if (center) sketchState.setPatternCircCenterHover(center);
    host.setCursor('grabbing');
    return true;
  }

  if (dragAngleWheel(event, host)) return true;

  // Left-button marquee drag in progress. Leave the edit alone.
  if (((event.buttons ?? 0) & 1) !== 0) {
    sketchState.setPatternCircCenterHover(null);
    return false;
  }

  useSelectionStore.getState().hoverRegion(null);

  const center = sketchState.patternCircCenter;
  const overCenter =
    !!center && pointerNearUv(event, host, center, sketchState.plane, sketchState.placement);
  sketchState.setPatternCircCenterHover(overCenter ? center : null);
  if (overCenter) {
    host.patternCircAngleGizmo?.setHot(false);
    host.setCursor('grab');
    return true;
  }

  if (hoverAngleWheel(event, host)) return true;

  if (sketchState.patternCircPick === 'center') {
    const hit = rayPointOnPlane(host.raycaster, sketchState.plane, sketchState.placement);
    if (hit && host.snapOnPlane) {
      const snapped = host.snapOnPlane(hit, sketchState.plane);
      const segments = host.planeSegments?.(sketchState.plane) ?? [];
      const nextTracked = maybeTrackSketch(snapped.raw, null, segments, sketchState.tracked, snapped.wpp);
      if (nextTracked !== sketchState.tracked) sketchState.setTracked(nextTracked);
      const worldGuides = guideWorld(
        sketchState.plane,
        buildInferenceGuides(useSketchStore.getState().tracked, null, snapped.uv, snapped.wpp),
      );
      host.setArcCenter?.(snapped.showCenter);

      const isExact = snapped.kind ? EXACT_POINT_SNAPS.has(snapped.kind) : false;
      const curveHit = !isExact ? (host.sketchCurveAt?.(event) ?? null) : null;
      let circleOrArcCenter: [number, number] | null = null;
      if (curveHit && curveHit.sketchId === sketchState.sketchId) {
        const sk = sketchById(useDocumentStore.getState().document, sketchState.sketchId);
        if (sk) {
          circleOrArcCenter = resolveCurveCenterUv(sk, curveHit.lineId);
        }
      }

      if (circleOrArcCenter && curveHit) {
        const w = fromPlaneUv(circleOrArcCenter, sketchState.plane, sketchState.placement);
        sketchState.setCursor([w.x, w.y, w.z], 'center', worldGuides, snapped.targets);
        useSelectionStore.getState().hoverCurve({
          kind: 'line',
          sketchId: curveHit.sketchId,
          lineId: curveHit.lineId,
        });
      } else {
        const solidEdge =
          !isExact && sketchState.sketchId
            ? solidEdgeOnSketchPlane(event, host, sketchState.sketchId)
            : null;
        if (solidEdge && (solidEdge.geom.kind === 'circle' || solidEdge.geom.kind === 'arc')) {
          const w = fromPlaneUv(solidEdge.geom.center, sketchState.plane, sketchState.placement);
          sketchState.setCursor([w.x, w.y, w.z], 'center', worldGuides, snapped.targets);
          useSelectionStore.getState().hoverCurve({
            kind: 'edge',
            bodyId: solidEdge.bodyId,
            edgeName: solidEdge.edgeName,
          });
        } else {
          sketchState.setCursor(
            [snapped.point.x, snapped.point.y, snapped.point.z],
            snapped.kind,
            worldGuides,
            snapped.targets,
          );
          useSelectionStore.getState().hoverCurve(null);
        }
      }
    } else {
      sketchState.setCursor(null);
      useSelectionStore.getState().hoverCurve(null);
    }
    host.setCursor('crosshair');
    return true;
  }

  sketchState.setCursor(null);
  const curveHit = host.sketchCurveAt?.(event) ?? null;
  if (curveHit && curveHit.sketchId === sketchState.sketchId) {
    useSelectionStore.getState().hoverCurve({
      kind: 'line',
      sketchId: curveHit.sketchId,
      lineId: curveHit.lineId,
    });
    host.setCursor('pointer');
    return true;
  }
  if (sketchState.sketchId) {
    const solidEdge = solidEdgeOnSketchPlane(event, host, sketchState.sketchId);
    if (solidEdge) {
      useSelectionStore.getState().hoverCurve({
        kind: 'edge',
        bodyId: solidEdge.bodyId,
        edgeName: solidEdge.edgeName,
      });
      host.setCursor('pointer');
      return true;
    }
  }

  useSelectionStore.getState().hoverCurve(null);
  host.setCursor('default');
  return false;
}

function selectedCircularCenter(event: ToolPointer, host: ToolGestureHost): [number, number] | null {
  const sketchState = useSketchStore.getState();
  if (sketchState.mode === 'draw' || sketchState.constraintTool) return null;
  const doc = useDocumentStore.getState().document;
  const bySketch = new Map<string, string[]>();
  for (const item of curvesOf(useSelectionStore.getState().items)) {
    if (item.kind !== 'line') continue;
    const list = bySketch.get(item.sketchId) ?? [];
    list.push(item.lineId);
    bySketch.set(item.sketchId, list);
  }
  for (const [sketchId, ids] of bySketch) {
    const sketch = sketchById(doc, sketchId);
    if (!sketch) continue;
    for (const pattern of sketch.patterns ?? []) {
      if (pattern.kind !== 'circ' || !pattern.center) continue;
      const members = patternMemberIds(sketch, pattern);
      if (members.length === 0 || members.length !== ids.length) continue;
      if (!members.every((id) => ids.includes(id))) continue;
      if (!pointerNearUv(event, host, pattern.center, sketch.plane, sketch.placement)) continue;
      return pattern.center;
    }
  }
  return null;
}

/**
 * The center of a fully selected circular pattern lights up under the pointer
 * so it is obvious the dot can be grabbed.
 */
export function syncSelectedCircularCenterHover(event: ToolPointer, host: ToolGestureHost): boolean {
  if (((event.buttons ?? 0) & 1) !== 0) {
    useSketchStore.getState().setPatternCircCenterHover(null);
    return false;
  }
  const center = selectedCircularCenter(event, host);
  useSketchStore.getState().setPatternCircCenterHover(center);
  return center !== null;
}

/**
 * Dragging the center of a selected circular pattern opens the same edit
 * and uses the same center drag as the pattern tool.
 */
export function beginCircularCenterDrag(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketchState = useSketchStore.getState();
  const center = selectedCircularCenter(event, host);
  if (!center) return false;
  const doc = useDocumentStore.getState().document;
  const bySketch = new Map<string, string[]>();
  for (const item of curvesOf(useSelectionStore.getState().items)) {
    if (item.kind !== 'line') continue;
    const list = bySketch.get(item.sketchId) ?? [];
    list.push(item.lineId);
    bySketch.set(item.sketchId, list);
  }
  for (const [sketchId, ids] of bySketch) {
    const sketch = sketchById(doc, sketchId);
    if (!sketch) continue;
    for (const pattern of sketch.patterns ?? []) {
      if (pattern.kind !== 'circ' || !pattern.center) continue;
      if (pattern.center[0] !== center[0] || pattern.center[1] !== center[1]) continue;
      const members = patternMemberIds(sketch, pattern);
      if (members.length === 0 || members.length !== ids.length) continue;
      if (!members.every((id) => ids.includes(id))) continue;
      if (!sketchState.editPattern(sketchId, pattern.id)) return false;
      return runToolPointer('pointerDown', event, host);
    }
  }
  return false;
}

registerSketchTool({
  id: 'patternCirc',
  label: 'Circular Pattern',
  section: 'Draw',
  family: 'sketch',
  icon: <PatternCircIcon />,
  start: () => useSketchStore.getState().startPatternCirc(),
  enterOrder: 80,
  tabOrder: 60,
  enter: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'patternCirc')) return false;
    sketch.confirmPatternCirc();
    return true;
  },
  tab: () => {
    const sketch = useSketchStore.getState();
    if (!(sketch.mode === 'draw' && sketch.tool === 'patternCirc')) return false;
    sketch.setPatternCircPick(sketch.patternCircPick === 'center' ? 'objects' : 'center');
    return true;
  },
  gesture: {
    claimPointerDown: patternCircPointerDown,
    claimPointerMove: patternCircPointerMove,
    pointerUp: (_event, host) => {
      draggingPatternCenter = false;
      if (angleDrag) {
        angleDrag = null;
        host.patternCircAngleGizmo?.setHot(false);
        requestDragFocus('sketch-pattern-circ-angle');
      }
    },
  },
});
