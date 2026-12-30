import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { isPlanarFace } from '../viewport/facePullMesh';
import { faceFromHit, outlineOnFace, solidFaceUserData } from '../viewport/pointerMath';
import { fromPlaneUv, hoverOriginPlane, rayPointOnPlane, toPlaneUv } from '../viewport/planes';
import { intersectUnclipped } from '../viewport/sectionMesh';
import type { ToolGestureHost, ToolPointer } from './gesture';
import { solidEdgeOnSketchPlane } from './hostEdgePick';
import { sketchById } from './model';
import { sketchPlaneBeatsFace, sketchPlaneUnderRay, type SketchPlaneTarget } from './planePick';
import { placementOnFace, projectWorldOriginToPlane, type SketchPlacement } from './placement';
import { useSelectionStore } from '../session/selection';
import {
  buildInferenceGuides,
  circleOnRim,
  clearSketchInference,
  curveSnapTol,
  maybeTrackSketch,
  tangentEndOnCircle,
  tangentHoldSegment,
  type CircleCenterNode,
  type SnapKind,
  type TrackRef,
  type Uv,
} from './snaps';
import { type PlaneId, type Pt, useSketchStore } from './store';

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

/** Choosing a plane or face owns the click, including a click that misses both. */
function hitConstructionPlane(host: ToolGestureHost): { id: string; distance: number } | null {
  if (!host.constructionPlaneGroup) return null;
  const hits = host.raycaster.intersectObjects(host.constructionPlaneGroup.children, true);
  for (const hit of hits) {
    const id = hit.object.userData?.constructionPlaneId as string | undefined;
    if (id) return { id, distance: hit.distance };
  }
  return null;
}

function isHitPlanarSolidFace(hit: THREE.Intersection, host: ToolGestureHost): boolean {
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

function hitPlanarSolidFace(host: ToolGestureHost): THREE.Intersection | null {
  const faceHits = intersectUnclipped(
    host.raycaster,
    host.solidGroup.children,
    host.clipPlanes ?? [],
    true,
  );
  for (const hit of faceHits) {
    if (!solidFaceUserData(hit.object.userData)) continue;
    if (isHitPlanarSolidFace(hit, host)) return hit;
    return null;
  }
  return null;
}

function hitOriginPlane(host: ToolGestureHost): { plane: PlaneId; distance: number } | null {
  if (!host.originGroup) return null;
  const hits = host.raycaster.intersectObjects(host.originGroup.children, true);
  const planeHit = hits.find((hit) => hit.object.userData?.originPlane);
  const plane = planeHit?.object.userData.originPlane as PlaneId | undefined;
  if (!plane || !planeHit) return null;
  return { plane, distance: planeHit.distance };
}

function closedSketchPlane(host: ToolGestureHost): SketchPlaneTarget | null {
  return sketchPlaneUnderRay(host.raycaster, host.loops, useDocumentStore.getState().document);
}

/** Start a new sketch on the plane a closed sketch already uses. */
function takeSketchPlane(host: ToolGestureHost, target: SketchPlaneTarget): void {
  const sketch = useSketchStore.getState();
  host.hoverFace?.(null);
  host.setCursor('');
  useSelectionStore.getState().hoverRegion(null);
  const choice = target.choice;
  if (choice.kind === 'origin') {
    sketch.pickPlane(choice.plane);
    return;
  }
  if (choice.kind === 'datum') {
    sketch.pickDatumPlane(choice.id);
    return;
  }
  sketch.pickFace(choice.origin, choice.normal, [], choice.faceRef);
}

/**
 * Fusion-style fallback origin plane when hovering empty space in `pick-plane` mode:
 * - If looking straight at one of the 3 origin planes (|view · normal| >= 0.96, e.g. after clicking
 *   a ViewCube face), returns that plane with `straightOn: true`.
 * - Otherwise (3D angled view), extends the 3 drawn origin squares (+X/-Y for XY, +X/+Z for XZ,
 *   -Y/+Z for YZ) infinitely along their axis edges and picks whichever infinite quadrant the
 *   pointer ray hits first (falling back to the camera's own octant when orbiting from behind).
 */
export function inferOriginPlaneForView(
  camera: THREE.Camera,
  raycaster?: THREE.Raycaster | null,
): { plane: PlaneId; straightOn: boolean } {
  const viewDir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
  const ax = Math.abs(viewDir.x);
  const ay = Math.abs(viewDir.y);
  const az = Math.abs(viewDir.z);
  const maxAxis = Math.max(ax, ay, az);
  const facingPlane: PlaneId = az >= ax && az >= ay ? 'xy' : ay >= ax ? 'xz' : 'yz';
  if (maxAxis >= 0.96) {
    return { plane: facingPlane, straightOn: true };
  }

  if (raycaster) {
    const o = raycaster.ray.origin;
    const d = raycaster.ray.direction;
    const hitInOctant = (sx: number, sy: number, sz: number): PlaneId | null => {
      let bestPlane: PlaneId | null = null;
      let bestT = Infinity;
      if (Math.abs(d.z) > 1e-5) {
        const t = -o.z / d.z;
        if (t > 0 && t < bestT) {
          const hx = o.x + d.x * t;
          const hy = o.y + d.y * t;
          if (hx * sx >= -1e-6 && hy * sy >= -1e-6) {
            bestT = t;
            bestPlane = 'xy';
          }
        }
      }
      if (Math.abs(d.y) > 1e-5) {
        const t = -o.y / d.y;
        if (t > 0 && t < bestT) {
          const hx = o.x + d.x * t;
          const hz = o.z + d.z * t;
          if (hx * sx >= -1e-6 && hz * sz >= -1e-6) {
            bestT = t;
            bestPlane = 'xz';
          }
        }
      }
      if (Math.abs(d.x) > 1e-5) {
        const t = -o.x / d.x;
        if (t > 0 && t < bestT) {
          const hy = o.y + d.y * t;
          const hz = o.z + d.z * t;
          if (hy * sy >= -1e-6 && hz * sz >= -1e-6) {
            bestT = t;
            bestPlane = 'yz';
          }
        }
      }
      return bestPlane;
    };

    const drawn = hitInOctant(1, -1, 1);
    if (drawn) {
      return { plane: drawn, straightOn: false };
    }
    const camPos = camera.position;
    const camHit = hitInOctant(camPos.x >= 0 ? 1 : -1, camPos.y >= 0 ? 1 : -1, camPos.z >= 0 ? 1 : -1);
    if (camHit) {
      return { plane: camHit, straightOn: false };
    }
  }

  return { plane: facingPlane, straightOn: false };
}

function datumGridTarget(datumId: string): { plane: PlaneId; placement: SketchPlacement | null } | null {
  const datum = useDocumentStore.getState().document.datums[datumId];
  if (!datum || datum.kind !== 'plane') return null;
  if (datum.builtIn) {
    if (datumId === 'dat_plane_xy') return { plane: 'xy', placement: null };
    if (datumId === 'dat_plane_xz') return { plane: 'xz', placement: null };
    if (datumId === 'dat_plane_yz') return { plane: 'yz', placement: null };
  }
  const built = placementOnFace(datum.origin, datum.direction);
  return { plane: built.plane, placement: built.placement };
}

let touchPlanePick: { startX: number; startY: number; dragged: boolean; pointerId?: number } | null = null;
let touchDrawGesture: {
  pointerId: number | undefined;
  tool: string;
  mode: 'pending-start' | 'drag-from-start' | 'place-on-up';
  startX: number;
  startY: number;
  dragged: boolean;
  startPoint?: Pt;
  committedStart?: boolean;
} | null = null;
const DRAG_DRAW_TOOLS = new Set(['line', 'rectangle', 'circle', 'arc', 'ellipse', 'polygon']);
const DRAG_DRAW_SLOP_PX = 14;

/** Cancel any in-progress touch drag-to-draw gesture (e.g. when a 2nd finger starts pan/zoom). */
export function cancelTouchDrawDrag(): void {
  touchPlanePick = null;
  const active = touchDrawGesture;
  touchDrawGesture = null;
  if (active?.committedStart) {
    const st = useSketchStore.getState();
    if (st.mode === 'draw' && st.tool === active.tool && st.draft.length > 0) {
      st.finishStroke();
    }
  }
}

function hasDirectPlaneHit(host: ToolGestureHost): boolean {
  const sketch = useSketchStore.getState();
  if (hitConstructionPlane(host)) return true;
  if (sketch.showOrigin && host.originGroup && hitOriginPlane(host)) return true;
  if (closedSketchPlane(host)) return true;
  if (hitPlanarSolidFace(host)) return true;
  return false;
}

function pickPlaneDown(host: ToolGestureHost, keepDefaultOnMiss = false): boolean {
  const sketch = useSketchStore.getState();
  const cpHit = hitConstructionPlane(host);
  const faceHit = hitPlanarSolidFace(host);
  const sketchHit = closedSketchPlane(host);

  if (
    cpHit &&
    (!faceHit || cpHit.distance <= faceHit.distance + 0.05) &&
    (!sketchHit || cpHit.distance <= sketchHit.dist + 0.05)
  ) {
    host.hoverFace?.(null);
    host.setCursor('');
    sketch.pickDatumPlane(cpHit.id);
    return true;
  }
  if (sketch.showOrigin && host.originGroup) {
    const origin = hitOriginPlane(host);
    if (origin && !sketchPlaneBeatsFace(sketchHit?.dist ?? null, origin.distance)) {
      host.hoverFace?.(null);
      host.setCursor('');
      sketch.pickPlane(origin.plane);
      return true;
    }
  }
  if (sketchHit && sketchPlaneBeatsFace(sketchHit.dist, faceHit?.distance ?? null)) {
    takeSketchPlane(host, sketchHit);
    return true;
  }
  const picked = faceHit ? faceFromHit(faceHit) : null;
  if (picked && faceHit) {
    host.hoverFace?.(null);
    host.setCursor('');
    const planeOrigin = projectWorldOriginToPlane(picked.origin, picked.normal);
    sketch.pickFace(planeOrigin, picked.normal, outlineOnFace(faceHit, planeOrigin, picked.normal), picked.ref);
    return true;
  }
  if (sketch.showOrigin) {
    // On a quick touch tap off to the side of the origin picker, confirm the default plane already showing
    // instead of switching to whichever infinite quadrant the tap landed in.
    const fallback = inferOriginPlaneForView(host.camera, keepDefaultOnMiss ? null : host.raycaster);
    host.hoverFace?.(null);
    host.setCursor('');
    sketch.pickPlane(fallback.plane);
    return true;
  }
  return true;
}

/**
 * Shift drops the magnet for this sample. Command is not used: a browser on Mac takes it.
 * Ctrl stays free for the shortcuts that already use it.
 */
function shiftSkipsSnap(event: ToolPointer): boolean {
  return event.shiftKey;
}

/** Last drawing sample, so Shift can drop the magnet before the mouse moves again. */
let lastDrawHost: ToolGestureHost | null = null;
let shiftSnapListener = false;

function rememberDraw(host: ToolGestureHost) {
  lastDrawHost = host;
}

function typingTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object' || !('tagName' in target)) return false;
  const el = target as HTMLElement;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

function replayDraw(shift: boolean) {
  const host = lastDrawHost;
  if (!host) return;
  const { mode, tool } = useSketchStore.getState();
  if (mode !== 'draw' || cornerTool(tool)) return;
  drawMove(
    { clientX: 0, clientY: 0, shiftKey: shift, ctrlKey: false, metaKey: false },
    host,
  );
}

function ensureShiftSnapListener() {
  if (shiftSnapListener || typeof window === 'undefined') return;
  shiftSnapListener = true;
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Shift' || event.repeat || typingTarget(event.target)) return;
    replayDraw(true);
  });
  window.addEventListener('keyup', (event) => {
    if (event.key !== 'Shift') return;
    replayDraw(event.shiftKey);
  });
  window.addEventListener('blur', () => {
    replayDraw(false);
  });
}

/** A few pixels of movement while the button is down, the same idea as a drag. */
const TANGENT_SLOP_PX = 4;

type HeldTargets = NonNullable<
  ReturnType<NonNullable<ToolGestureHost['snapOnPlane']>>
>['targets'];

/** Press on a circle that has not been released. Active once the cursor actually moves. */
type TangentPress = {
  circle: CircleCenterNode;
  pressUv: Uv;
  clientX: number;
  clientY: number;
  point: Pt;
  kind: SnapKind;
  guides: [Pt, Pt][];
  targets: HeldTargets;
  /** Draft points already placed when the button went down. */
  chain: number;
  active: boolean;
  lastTouch: Uv | null;
  pointerId?: number;
};

let tangentPress: TangentPress | null = null;

function planePoint(plane: PlaneId, uv: Uv): Pt {
  const point = fromPlaneUv(uv, plane, useSketchStore.getState().placement);
  return [point.x, point.y, point.z];
}

function placeHeldClick(press: TangentPress) {
  const sketch = useSketchStore.getState();
  if (sketch.mode !== 'draw' || !sketch.plane) return;
  sketch.setCursor(press.point, press.kind, press.guides, press.targets);
  const live = useSketchStore.getState();
  const placed: Pt | null = live.draft.length ? live.cursor : press.point;
  if (placed) live.addPoint(placed);
}

/** Button came up. A drag commits the tangent line. A click places the point it always did. */
function finishTangentPress() {
  const press = tangentPress;
  if (!press) return;
  tangentPress = null;
  if (press.pointerId != null) lastDrawHost?.releasePointer?.(press.pointerId);
  const sketch = useSketchStore.getState();
  if (!press.active || sketch.tool !== 'line' || sketch.mode !== 'draw') {
    if (press.active && press.chain === 0) useSketchStore.getState().finishStroke();
    else if (!press.active) placeHeldClick(press);
    return;
  }
  const end = sketch.cursor;
  if (!end || !sketch.sketchId) {
    if (press.chain === 0) useSketchStore.getState().finishStroke();
    return;
  }
  const before = sketchById(useDocumentStore.getState().document, sketch.sketchId)?.lines.length ?? 0;
  sketch.addPoint(end);
  const after = sketchById(useDocumentStore.getState().document, sketch.sketchId)?.lines.length ?? 0;
  if (after === before && press.chain === 0) useSketchStore.getState().finishStroke();
}

function otherCircle(cursor: Uv, circles: CircleCenterNode[], held: CircleCenterNode, tol: number): CircleCenterNode | null {
  const rest = circles.filter(
    (circle) => Math.hypot(circle.at[0] - held.at[0], circle.at[1] - held.at[1]) > 1e-3 || Math.abs(circle.radius - held.radius) > 1e-3,
  );
  return circleOnRim(cursor, rest, tol);
}

/**
 * Line tool only. A press on a circle waits for the drag.
 * Moving while the button is down keeps the line tangent. Releasing ends that.
 */
function holdCircleTangent(
  event: ToolPointer,
  host: ToolGestureHost,
  snapped: NonNullable<ReturnType<NonNullable<ToolGestureHost['snapOnPlane']>>>,
  guides: [Pt, Pt][],
): boolean {
  const sketch = useSketchStore.getState();
  if (!sketch.plane || snapped.kind === 'center') return false;
  const circles = host.planeCircleCenters?.(sketch.plane) ?? [];
  const circle = circleOnRim(snapped.uv, circles, curveSnapTol(snapped.wpp));
  if (!circle) return false;
  tangentPress = {
    circle,
    pressUv: snapped.uv,
    clientX: event.clientX,
    clientY: event.clientY,
    point: [snapped.point.x, snapped.point.y, snapped.point.z],
    kind: snapped.kind ?? 'free',
    guides,
    targets: snapped.targets,
    chain: sketch.draft.length,
    active: false,
    lastTouch: null,
    pointerId: event.pointerId,
  };
  if (event.pointerId != null) host.capturePointer?.(event.pointerId);
  return true;
}

function dragCircleTangent(event: ToolPointer, host: ToolGestureHost): boolean {
  const press = tangentPress;
  const sketch = useSketchStore.getState();
  if (!press || !sketch.plane || !host.snapOnPlane) return true;
  const hit = rayPointOnPlane(host.raycaster, sketch.plane, sketch.placement);
  if (!hit) return true;
  const snapped = host.snapOnPlane(hit, sketch.plane);
  const cursor = snapped.raw;
  const slop = Math.max(snapped.wpp * TANGENT_SLOP_PX, 1e-4);
  const moved =
    Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) >= TANGENT_SLOP_PX ||
    Math.hypot(cursor[0] - press.pressUv[0], cursor[1] - press.pressUv[1]) >= slop;
  if (!press.active && !moved) return true;

  const circles = host.planeCircleCenters?.(sketch.plane) ?? [press.circle];
  let start: Uv;
  let end: Uv;
  let endKind: SnapKind = 'free';
  if (press.chain > 0) {
    const last = sketch.draft[sketch.draft.length - 1];
    if (!last) return true;
    const from = toPlaneUv(new THREE.Vector3(...last), sketch.plane, sketch.placement);
    const touch = tangentEndOnCircle(from, press.circle, cursor);
    if (!touch) return true;
    start = from;
    end = touch;
    endKind = 'tangent';
  } else {
    const tol = curveSnapTol(snapped.wpp);
    const targetCircle = otherCircle(cursor, circles, press.circle, tol * 2.5);
    const tangentSeg = targetCircle
      ? tangentHoldSegment(press.circle, cursor, press.pressUv, press.lastTouch, targetCircle)
      : null;
    if (
      tangentSeg &&
      Math.hypot(cursor[0] - tangentSeg.end[0], cursor[1] - tangentSeg.end[1]) <= tol * 2.2
    ) {
      start = tangentSeg.start;
      end = tangentSeg.end;
      endKind = 'tangent';
    } else {
      const hasSnap = Boolean(snapped.kind && snapped.kind !== 'free' && snapped.kind !== 'ortho');
      const targetPt = hasSnap ? snapped.uv : cursor;
      const segment = tangentHoldSegment(
        press.circle,
        targetPt,
        press.pressUv,
        press.lastTouch,
        null,
      );
      if (!segment) return true;
      start = segment.start;
      end = segment.end;
      endKind = hasSnap && snapped.kind ? snapped.kind : 'free';
    }
  }
  if (!press.active && Math.hypot(end[0] - start[0], end[1] - start[1]) < slop) return true;
  press.active = true;
  press.lastTouch = start;
  host.setArcCenter?.(null);
  if (press.chain > 0) {
    sketch.previewTangentLine(null, planePoint(sketch.plane, end), endKind);
  } else {
    sketch.previewTangentLine(planePoint(sketch.plane, start), planePoint(sketch.plane, end), endKind);
  }
  return true;
}

/** A drawing sketch places the point and keeps the click. Shift places it where the pointer is. */
function drawDown(event: ToolPointer, host: ToolGestureHost): boolean {
  let sketch = useSketchStore.getState();
  if (!sketch.plane) return false;
  rememberDraw(host);
  if (tangentPress) {
    finishTangentPress();
    sketch = useSketchStore.getState();
    if (!sketch.plane) return true;
  }
  const hit = rayPointOnPlane(host.raycaster, sketch.plane, sketch.placement);
  if (sketch.tool === 'circle' && (sketch.circleMode === 'twoTangent' || sketch.circleMode === 'threeTangent')) {
    if (!hit) return true;
    const uv = toPlaneUv(hit, sketch.plane, sketch.placement);
    const needed = sketch.circleMode === 'twoTangent' ? 2 : 3;
    if (sketch.circleTangentPicks.length < needed) {
      const curveHit = host.sketchCurveAt?.(event) ?? null;
      if (curveHit && curveHit.sketchId === sketch.sketchId) {
        sketch.addCircleTangentPick(curveHit.lineId, [uv[0], uv[1]]);
      } else if (sketch.sketchId) {
        const solidEdge = solidEdgeOnSketchPlane(event, host, sketch.sketchId);
        if (solidEdge) {
          sketch.setCircleTangentHoverSolidEdge(null);
          sketch.addCircleTangentPick(
            `solid:${solidEdge.bodyId}:${solidEdge.edgeName}`,
            [uv[0], uv[1]],
            solidEdge,
          );
        }
      }
      return true;
    }
    if (sketch.circleMode === 'twoTangent') {
      sketch.commitTwoTangentCircle([uv[0], uv[1]]);
    }
    return true;
  }
  if (sketch.tool === 'trim' || sketch.tool === 'extend') {
    if (!hit) return true;
    const uv = toPlaneUv(hit, sketch.plane, sketch.placement);
    const wpp = host.snapOnPlane ? host.snapOnPlane(hit, sketch.plane).wpp : 0.2;
    const tolMm = Math.max(1.8, (wpp || 0.2) * 12);
    if (sketch.tool === 'trim') sketch.trimAtUv(uv, tolMm);
    else sketch.extendAtUv(uv, tolMm);
    useSketchStore.getState().updateTrimExtendPreview(uv, tolMm);
    return true;
  }
  if (!hit || !host.snapOnPlane) return true;
  // On finger touch (no hover), once a shape/arc/line is already started (draft.length > 0),
  // touching down previews live as the finger drags (e.g. bending a 3-point arc bulge or sizing
  // a circle/rectangle) and commits the point cleanly when the finger lifts.
  if (event.pointerType === 'touch' && DRAG_DRAW_TOOLS.has(sketch.tool) && sketch.draft.length > 0) {
    touchDrawGesture = {
      pointerId: event.pointerId,
      tool: sketch.tool,
      mode: 'place-on-up',
      startX: event.clientX,
      startY: event.clientY,
      dragged: false,
    };
    drawMove(event, host);
    return true;
  }
  const skip = shiftSkipsSnap(event);
  const snapped = skip ? null : host.snapOnPlane(hit, sketch.plane);
  const point = snapped ? snapped.point : hit;
  const kind = snapped ? snapped.kind : 'free';
  if (skip) clearSketchInference();
  const from = sketch.draft.length
    ? toPlaneUv(new THREE.Vector3(...sketch.draft[sketch.draft.length - 1]), sketch.plane, sketch.placement)
    : null;
  const worldGuides =
    skip || !snapped
      ? []
      : guideWorld(sketch.plane, buildInferenceGuides(guideRefs(sketch.tool, sketch.tracked), from, snapped.uv, snapped.wpp));
  host.setArcCenter?.(skip || !snapped ? null : snapped.showCenter);
  if (
    sketch.tool === 'line' &&
    sketch.lineMode !== 'symmetric' &&
    snapped &&
    holdCircleTangent(event, host, snapped, worldGuides)
  ) {
    return true;
  }
  sketch.setCursor([point.x, point.y, point.z], kind, worldGuides);
  if (event.pointerType === 'touch' && DRAG_DRAW_TOOLS.has(sketch.tool) && sketch.draft.length === 0 && !tangentPress) {
    // Defer placing the first point until a 1-finger drag exceeds slop or the finger lifts cleanly.
    // This guarantees a 2-finger pan/zoom/pinch (where finger 1 lands 10-40ms before finger 2)
    // never accidentally starts a circle, rectangle, line, or arc.
    touchDrawGesture = {
      pointerId: event.pointerId,
      tool: sketch.tool,
      mode: 'pending-start',
      startX: event.clientX,
      startY: event.clientY,
      dragged: false,
      startPoint: [point.x, point.y, point.z],
      committedStart: false,
    };
    return true;
  }
  const live = useSketchStore.getState();
  const placed: Pt | null = live.draft.length ? live.cursor : [point.x, point.y, point.z];
  if (placed) live.addPoint(placed);
  touchDrawGesture = null;
  return true;
}

function pickPlaneMove(host: ToolGestureHost): boolean {
  const sketch = useSketchStore.getState();
  useSelectionStore.getState().hoverRegion(null);
  useSelectionStore.getState().hoverCurve(null);
  const cpHit = hitConstructionPlane(host);
  const faceHit = hitPlanarSolidFace(host);
  const sketchHit = closedSketchPlane(host);

  if (
    cpHit &&
    (!faceHit || cpHit.distance <= faceHit.distance + 0.05) &&
    (!sketchHit || cpHit.distance <= sketchHit.dist + 0.05)
  ) {
    useSelectionStore.getState().hoverFeature(cpHit.id);
    host.hoverFace?.(null);
    if (sketch.showOrigin && host.originGroup) hoverOriginPlane(host.originGroup, null);
    host.previewPlaneGrid?.(datumGridTarget(cpHit.id));
    host.setCursor('pointer');
    return true;
  }

  useSelectionStore.getState().hoverFeature(null);
  if (sketch.showOrigin && host.originGroup) {
    const origin = hitOriginPlane(host);
    if (origin && !sketchPlaneBeatsFace(sketchHit?.dist ?? null, origin.distance)) {
      hoverOriginPlane(host.originGroup, origin.plane);
      host.hoverFace?.(null);
      host.previewPlaneGrid?.({ plane: origin.plane, placement: null });
      host.setCursor('pointer');
      return true;
    }
  }

  if (sketchHit && sketchPlaneBeatsFace(sketchHit.dist, faceHit?.distance ?? null)) {
    useSelectionStore.getState().hoverRegion(sketchHit.loopKey);
    host.hoverFace?.(null);
    if (sketch.showOrigin && host.originGroup) hoverOriginPlane(host.originGroup, null);
    const choice = sketchHit.choice;
    if (choice.kind === 'origin') {
      host.previewPlaneGrid?.({ plane: choice.plane, placement: null });
    } else if (choice.kind === 'datum') {
      host.previewPlaneGrid?.(datumGridTarget(choice.id));
    } else {
      const planeOrigin = projectWorldOriginToPlane(choice.origin, choice.normal);
      const built = placementOnFace(planeOrigin, choice.normal);
      host.previewPlaneGrid?.({ plane: built.plane, placement: built.placement });
    }
    host.setCursor('pointer');
    return true;
  }

  if (faceHit) {
    const token = faceHit.object.userData?.pickToken;
    const named = faceHit.object.userData?.faceName;
    const faceKey =
      typeof token === 'string' && token
        ? token
        : typeof named === 'string' && named
          ? named
          : null;
    host.hoverFace?.(faceKey);
    if (sketch.showOrigin && host.originGroup) hoverOriginPlane(host.originGroup, null);
    const picked = faceFromHit(faceHit);
    if (picked) {
      const planeOrigin = projectWorldOriginToPlane(picked.origin, picked.normal);
      const built = placementOnFace(planeOrigin, picked.normal);
      host.previewPlaneGrid?.({ plane: built.plane, placement: built.placement });
    }
    host.setCursor(faceKey ? 'pointer' : '');
    return true;
  }

  host.hoverFace?.(null);
  if (sketch.showOrigin) {
    const fallback = inferOriginPlaneForView(host.camera, host.raycaster);
    if (host.originGroup) hoverOriginPlane(host.originGroup, fallback.plane);
    host.previewPlaneGrid?.({ plane: fallback.plane, placement: null });
    host.setCursor('pointer');
    return true;
  }

  host.previewPlaneGrid?.(null);
  if (host.cursor() === 'pointer') host.setCursor('');
  return true;
}

function drawMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketch = useSketchStore.getState();
  if (!sketch.plane) return false;
  rememberDraw(host);
  if (tangentPress && sketch.tool === 'line') {
    if (event.buttons === 0) return true;
    return dragCircleTangent(event, host);
  }
  useSelectionStore.getState().hoverRegion(null);
  const hit = rayPointOnPlane(host.raycaster, sketch.plane, sketch.placement);
  if (sketch.tool === 'circle' && (sketch.circleMode === 'twoTangent' || sketch.circleMode === 'threeTangent')) {
    host.setArcCenter?.(null);
    const needed = sketch.circleMode === 'twoTangent' ? 2 : 3;
    if (sketch.circleTangentPicks.length < needed) {
      const curveHit = host.sketchCurveAt?.(event) ?? null;
      const hoverId =
        curveHit && curveHit.sketchId === sketch.sketchId && !sketch.circleTangentPicks.some((p) => p.curveId === curveHit.lineId)
          ? curveHit.lineId
          : null;
      const hoverSolidEdge =
        !hoverId && sketch.sketchId ? solidEdgeOnSketchPlane(event, host, sketch.sketchId) : null;
      if (hoverId !== sketch.circleTangentHoverCurveId) {
        sketch.setCircleTangentHoverCurveId(hoverId);
      }
      const prevSolid = sketch.circleTangentHoverSolidEdge;
      const sameSolid =
        prevSolid?.bodyId === hoverSolidEdge?.bodyId &&
        prevSolid?.edgeName === hoverSolidEdge?.edgeName;
      if (!sameSolid) {
        sketch.setCircleTangentHoverSolidEdge(hoverSolidEdge);
      }
      host.setCursor(hoverId || hoverSolidEdge ? 'pointer' : '');
    } else {
      if (sketch.circleTangentHoverCurveId !== null) {
        sketch.setCircleTangentHoverCurveId(null);
      }
      if (sketch.circleTangentHoverSolidEdge !== null) {
        sketch.setCircleTangentHoverSolidEdge(null);
      }
      host.setCursor('');
    }
    if (hit) {
      sketch.setCursor([hit.x, hit.y, hit.z], 'free', [], []);
    } else {
      sketch.setCursor(null, null, [], []);
    }
    return true;
  }
  if (sketch.tool === 'trim' || sketch.tool === 'extend') {
    host.setArcCenter?.(null);
    if (hit) {
      const uv = toPlaneUv(hit, sketch.plane, sketch.placement);
      const wpp = host.snapOnPlane ? host.snapOnPlane(hit, sketch.plane).wpp : 0.2;
      const tolMm = Math.max(1.8, (wpp || 0.2) * 12);
      sketch.setCursor([hit.x, hit.y, hit.z], null, []);
      sketch.updateTrimExtendPreview(uv, tolMm);
    } else {
      sketch.setCursor(null, null, []);
      sketch.updateTrimExtendPreview(null);
    }
    return true;
  }
  if (!hit || !host.snapOnPlane) {
    host.setArcCenter?.(null);
    sketch.setCursor(null);
    return true;
  }
  if (shiftSkipsSnap(event)) {
    clearSketchInference();
    host.setArcCenter?.(null);
    sketch.setCursor([hit.x, hit.y, hit.z], 'free', [], []);
    return true;
  }
  const snapped = host.snapOnPlane(hit, sketch.plane);
  const from = sketch.draft.length
    ? toPlaneUv(new THREE.Vector3(...sketch.draft[sketch.draft.length - 1]), sketch.plane, sketch.placement)
    : null;
  const segments = host.planeSegments?.(sketch.plane) ?? [];
  const nodes = host.planeNodes?.(sketch.plane) ?? [];
  const centers = sketch.tool === 'line' ? (host.planeCircleCenters?.(sketch.plane) ?? []) : [];
  const nextTracked = maybeTrackSketch(
    snapped.raw,
    from,
    segments,
    sketch.tracked,
    snapped.wpp,
    undefined,
    nodes,
    centers,
  );
  if (nextTracked !== sketch.tracked) sketch.setTracked(nextTracked);
  // Guides come only from nodes that were hovered long enough to arm, and they leave
  // that node along its own directions. Nothing ambient. Circle centers are the line tool's.
  const worldGuides = guideWorld(
    sketch.plane,
    buildInferenceGuides(guideRefs(sketch.tool, useSketchStore.getState().tracked), from, snapped.uv, snapped.wpp),
  );
  host.setArcCenter?.(snapped.showCenter);
  sketch.setCursor(
    [snapped.point.x, snapped.point.y, snapped.point.z],
    snapped.kind,
    worldGuides,
    snapped.targets,
    snapped.inferredAngle ?? null,
  );
  return true;
}

/** Circle-center guides belong to the line tool. Other tools keep the refs they already arm. */
function guideRefs(tool: string, tracked: TrackRef[]): TrackRef[] {
  if (tool === 'line') return tracked;
  return tracked.filter((ref) => ref.circleRadius == null);
}

function cornerTool(tool: string): boolean {
  return (
    tool === 'mirror' ||
    tool === 'offset' ||
    tool === 'sketchFillet' ||
    tool === 'chamfer' ||
    tool === 'sketchMove' ||
    tool === 'patternRect' ||
    tool === 'patternCirc'
  );
}

function pickSketchHit(
  event: ToolPointer,
  host: ToolGestureHost,
): { sketchId: string; loopKey?: string; curveLineId?: string } | null {
  const doc = useDocumentStore.getState().document;
  const curveHit = host.sketchCurveAt?.(event) ?? null;
  if (curveHit && sketchById(doc, curveHit.sketchId)) {
    return { sketchId: curveHit.sketchId, curveLineId: curveHit.lineId };
  }
  const sketchHit = closedSketchPlane(host);
  if (sketchHit) {
    const solidHit = intersectUnclipped(
      host.raycaster,
      host.solidGroup.children,
      host.clipPlanes ?? [],
      true,
    ).find((item) => solidFaceUserData(item.object.userData));
    if (!solidHit || sketchHit.dist <= solidHit.distance + 0.15) {
      return { sketchId: sketchHit.sketchId, loopKey: sketchHit.loopKey };
    }
  }
  return null;
}

function pickSketchDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const hit = pickSketchHit(event, host);
  if (hit) {
    const sel = useSelectionStore.getState();
    sel.hoverCurve(null);
    sel.hoverRegion(null);
    sel.hoverFeature(null);
    host.hoverFace?.(null);
    host.setCursor('');
    useSketchStore.getState().pickExistingSketch(hit.sketchId);
  }
  return true;
}

function pickSketchMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const sketch = useSketchStore.getState();
  host.hoverFace?.(null);
  if (sketch.showOrigin && host.originGroup) hoverOriginPlane(host.originGroup, null);
  const hit = pickSketchHit(event, host);
  const sel = useSelectionStore.getState();
  if (hit) {
    sel.hoverFeature(hit.sketchId);
    if (hit.curveLineId) {
      sel.hoverCurve({ kind: 'line', sketchId: hit.sketchId, lineId: hit.curveLineId });
      sel.hoverRegion(null);
    } else if (hit.loopKey) {
      sel.hoverCurve(null);
      sel.hoverRegion(hit.loopKey);
    }
    host.setCursor('pointer');
    return true;
  }
  sel.hoverCurve(null);
  sel.hoverRegion(null);
  sel.hoverFeature(null);
  if (host.cursor() === 'pointer') host.setCursor('');
  return true;
}

/** Claims the pointer only while a sketch is choosing a plane, choosing a sketch, or drawing. */
export function sketchPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  ensureShiftSnapListener();
  const { mode, tool } = useSketchStore.getState();
  if (mode === 'pick-plane') {
    if (event.pointerType === 'touch') {
      touchPlanePick = {
        startX: event.clientX,
        startY: event.clientY,
        dragged: false,
        pointerId: event.pointerId,
      };
      if (hasDirectPlaneHit(host)) {
        pickPlaneMove(host);
      }
      return true;
    }
    touchPlanePick = null;
    return pickPlaneDown(host);
  }
  touchPlanePick = null;
  if (mode === 'pick-sketch') return pickSketchDown(event, host);
  if (mode === 'draw' && !cornerTool(tool)) return drawDown(event, host);
  return false;
}

/** Releasing a click-hold tangent commits the line; releasing a touch plane pick or touch drag-to-draw commits it. */
export function sketchPointerUp(event: ToolPointer, host: ToolGestureHost): void {
  if (useSketchStore.getState().mode === 'pick-plane' && touchPlanePick) {
    const pick = touchPlanePick;
    touchPlanePick = null;
    if (event.pointerType === 'touch' || pick.pointerId == null || event.pointerId === pick.pointerId) {
      pickPlaneDown(host, !pick.dragged);
    }
    return;
  }
  touchPlanePick = null;
  if (touchDrawGesture && (touchDrawGesture.pointerId == null || event.pointerId === touchDrawGesture.pointerId)) {
    const drag = touchDrawGesture;
    touchDrawGesture = null;
    const st = useSketchStore.getState();
    if (drag.mode === 'pending-start') {
      if (st.mode === 'draw' && st.tool === drag.tool && st.draft.length === 0 && drag.startPoint) {
        st.addPoint(drag.startPoint);
      }
      return;
    }
    const shouldCommit = drag.mode === 'place-on-up' || drag.dragged;
    if (shouldCommit && st.mode === 'draw' && st.tool === drag.tool && st.draft.length > 0) {
      drawMove(event, host);
      const live = useSketchStore.getState();
      if (live.mode === 'draw' && live.tool === drag.tool && live.draft.length > 0 && live.cursor) {
        live.addPoint(live.cursor);
      }
    }
    return;
  }
  if (!tangentPress) return;
  if (useSketchStore.getState().tool !== 'line') {
    const press = tangentPress;
    tangentPress = null;
    if (press.active && press.chain === 0) useSketchStore.getState().finishStroke();
    return;
  }
  finishTangentPress();
}

/** Same modes as the click. A closed sketch leaves the pointer for the other tools. */
export function sketchPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  ensureShiftSnapListener();
  const { mode, tool } = useSketchStore.getState();
  if (mode === 'pick-plane') {
    if (event.pointerType === 'touch') {
      if (!touchPlanePick) return true;
      if (
        !touchPlanePick.dragged &&
        Math.hypot(event.clientX - touchPlanePick.startX, event.clientY - touchPlanePick.startY) > 8
      ) {
        touchPlanePick.dragged = true;
      }
      if (touchPlanePick.dragged) {
        pickPlaneMove(host);
      }
      return true;
    }
    return pickPlaneMove(host);
  }
  if (mode === 'pick-sketch') return pickSketchMove(event, host);
  if (mode === 'draw' && !cornerTool(tool)) {
    if (
      touchDrawGesture &&
      touchDrawGesture.mode === 'pending-start' &&
      (touchDrawGesture.pointerId == null || event.pointerId === touchDrawGesture.pointerId)
    ) {
      if (
        Math.hypot(event.clientX - touchDrawGesture.startX, event.clientY - touchDrawGesture.startY) >= DRAG_DRAW_SLOP_PX
      ) {
        const st = useSketchStore.getState();
        if (st.mode === 'draw' && st.tool === touchDrawGesture.tool && st.draft.length === 0 && touchDrawGesture.startPoint) {
          st.addPoint(touchDrawGesture.startPoint);
          touchDrawGesture.mode = 'drag-from-start';
          touchDrawGesture.dragged = true;
          touchDrawGesture.committedStart = true;
        }
      } else {
        return true;
      }
    }
    return drawMove(event, host);
  }
  return false;
}

/**
 * The line chain is open: at least one point is down and the next click would
 * continue it. A finished chain, and every other tool, is not this.
 */
function lineChainOpen(): boolean {
  const sketch = useSketchStore.getState();
  return sketch.mode === 'draw' && sketch.tool === 'line' && sketch.draft.length > 0;
}

/** Drop the in-progress chain. Lines already committed stay. The tangent hold does not commit. */
export function breakOpenLineChain(): boolean {
  touchDrawGesture = null;
  if (!lineChainOpen()) return false;
  if (tangentPress) {
    if (tangentPress.pointerId != null) lastDrawHost?.releasePointer?.(tangentPress.pointerId);
    tangentPress = null;
  }
  const sketch = useSketchStore.getState();
  sketch.finishStroke();
  useSketchStore.getState().setGuides([]);
  return true;
}

/**
 * Set when a right-click just ended the chain, so a second listener on the same
 * gesture still keeps the menu closed after the draft is already gone.
 * Cleared after this turn, so the next right-click can open the menu again.
 */
let lineRightClickSwallowed = false;

/**
 * A right-click while a line chain is open ends it and keeps the menu closed.
 * A Mac two-finger click is this same context-menu gesture: button 2, or a
 * context menu with no Ctrl. Ctrl-click is the other Mac menu gesture and still
 * places a point, so it is left alone. A right-drag is an orbit, not a click.
 */
export function handleLineContextMenu(
  event: {
    button?: number;
    ctrlKey?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  },
  dragMoved: boolean,
): boolean {
  const swallowed = lineRightClickSwallowed;
  lineRightClickSwallowed = false;
  if (dragMoved) return false;
  // Ctrl-click on a Mac is a primary press that already placed a point.
  if (event.ctrlKey && event.button !== 2) return false;
  if (!breakOpenLineChain()) {
    if (!swallowed) return false;
    event.preventDefault?.();
    event.stopPropagation?.();
    return true;
  }
  lineRightClickSwallowed = true;
  queueMicrotask(() => {
    lineRightClickSwallowed = false;
  });
  event.preventDefault?.();
  event.stopPropagation?.();
  return true;
}
