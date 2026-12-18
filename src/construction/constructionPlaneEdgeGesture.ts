import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { useSelectionStore } from '../session/selection';
import type { ConstructionQuadPicture, ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { useSketchStore } from '../sketch/store';
import { useMeasureStore } from '../measure/measureSession';
import { arrowUnderPointer, dragDistance } from '../viewport/pointerMath';
import { toScreen } from '../viewport/sketchSnapOverlay';
import { useChamferStore } from '../solid/chamferSession';
import { useCombineStore } from '../solid/combineSession';
import { useExtrudeStore } from '../solid/session';
import { useFilletStore } from '../solid/filletSession';
import { useHoleStore } from '../solid/holeSession';
import { useLoftStore } from '../solid/loftSession';
import { useMirrorStore } from '../solid/mirrorSession';
import { usePatternCircStore } from '../solid/patternCircSession';
import { usePatternPathStore } from '../solid/patternPathSession';
import { usePatternRectStore } from '../solid/patternRectSession';
import { useMoveStore } from '../solid/moveSession';
import { useRevolveStore } from '../solid/revolveSession';
import { useSectionAnalysisStore } from '../solid/sectionAnalysisSession';
import { useShellStore } from '../solid/shellSession';
import { useDraftStore } from '../solid/draftSession';
import { useSplitBodyStore } from '../solid/splitBodySession';
import type { ConstructionPlaneBounds } from './planes';
import { useConstructionPlaneStore } from './constructionPlaneSession';

type PlaneEdge = 'minU' | 'maxU' | 'minV' | 'maxV';

interface PlaneEdgeHit {
  id: string;
  isPreview: boolean;
  edge: PlaneEdge;
  cursor: string;
  origin: THREE.Vector3;
  x: THREE.Vector3;
  y: THREE.Vector3;
  normal: THREE.Vector3;
  bounds: ConstructionPlaneBounds;
  edgeMid: THREE.Vector3;
}

interface PlaneResizeDrag {
  id: string;
  isPreview: boolean;
  edge: PlaneEdge;
  origin: THREE.Vector3;
  x: THREE.Vector3;
  y: THREE.Vector3;
  normal: THREE.Vector3;
  startBounds: ConstructionPlaneBounds;
  liveBounds: ConstructionPlaneBounds;
  startCoord: number;
  startScreenX: number;
  startScreenY: number;
  moved: boolean;
  cursor: string;
}

const EDGE_GRAB_PX = 9;
const MIN_EXTENT = 8;

let planeResize: PlaneResizeDrag | null = null;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** The new bounds after dragging one edge, never thinner than 8 mm. */
export function resizePlaneEdgeBounds(
  edge: PlaneEdge,
  startBounds: ConstructionPlaneBounds,
  delta: number,
): ConstructionPlaneBounds {
  const [minU, maxU, minV, maxV] = startBounds;
  const next: ConstructionPlaneBounds = [minU, maxU, minV, maxV];
  if (edge === 'minU') next[0] = round1(Math.min(maxU - MIN_EXTENT, minU + delta));
  else if (edge === 'maxU') next[1] = round1(Math.max(minU + MIN_EXTENT, maxU + delta));
  else if (edge === 'minV') next[2] = round1(Math.min(maxV - MIN_EXTENT, minV + delta));
  else next[3] = round1(Math.max(minV + MIN_EXTENT, maxV + delta));
  return next;
}

function planeEdgeAllowed(): boolean {
  const sketchNow = useSketchStore.getState();
  if (sketchNow.mode !== 'idle' || sketchNow.constraintTool) return false;
  if (
    useExtrudeStore.getState().active ||
    useFilletStore.getState().active ||
    useChamferStore.getState().active ||
    useCombineStore.getState().active ||
    useSplitBodyStore.getState().active ||
    useMirrorStore.getState().active ||
    usePatternRectStore.getState().active ||
    usePatternCircStore.getState().active ||
    usePatternPathStore.getState().active ||
    useMoveStore.getState().active ||
    useSectionAnalysisStore.getState().active ||
    useMeasureStore.getState().active ||
    useShellStore.getState().active ||
    useDraftStore.getState().active ||
    useHoleStore.getState().active
  ) {
    return false;
  }
  return true;
}

function edgeCandidates(host: ToolGestureHost): ConstructionQuadPicture[] {
  if (useConstructionPlaneStore.getState().active) {
    return host.constructionPreviewQuad ? [host.constructionPreviewQuad] : [];
  }
  return host.constructionPlaneQuads ?? [];
}

function resizeCursor(dx: number, dy: number): string {
  let angle = Math.atan2(dx, -dy);
  if (angle < 0) angle += Math.PI;
  if (angle >= Math.PI) angle -= Math.PI;
  if (angle < Math.PI / 8 || angle >= (7 * Math.PI) / 8) return 'ew-resize';
  if (angle < (3 * Math.PI) / 8) return 'nwse-resize';
  if (angle < (5 * Math.PI) / 8) return 'ns-resize';
  return 'nesw-resize';
}

function isResizeCursor(cursor: string): boolean {
  return cursor === 'ew-resize' || cursor === 'ns-resize' || cursor === 'nwse-resize' || cursor === 'nesw-resize';
}

/**
 * The part of an edge in front of the camera. One corner behind the camera used
 * to reject the whole edge, so the visible span of a big offset plane could not
 * be hovered or dragged.
 */
function segmentInFrontOfCamera(
  a: THREE.Vector3,
  b: THREE.Vector3,
  camera: THREE.Camera,
): { a: THREE.Vector3; b: THREE.Vector3 } | null {
  const forward = new THREE.Vector3();
  camera.getWorldDirection(forward);
  const margin = Math.max(('near' in camera ? Number(camera.near) : 0.1) * 4, 0.05);
  const depth = (point: THREE.Vector3) => point.clone().sub(camera.position).dot(forward);
  const da = depth(a);
  const db = depth(b);
  if (da >= margin && db >= margin) return { a, b };
  if (da < margin && db < margin) return null;
  const span = db - da;
  if (Math.abs(span) < 1e-9) return null;
  const cut = a.clone().lerp(b, (margin - da) / span);
  return da < margin ? { a: cut, b } : { a, b: cut };
}

/** The construction-plane edge under the pointer, in screen space. */
export function planeEdgeUnderPointer(localX: number, localY: number, host: ToolGestureHost): PlaneEdgeHit | null {
  if (!planeEdgeAllowed()) return null;
  const width = host.canvasWidth ?? host.viewWidth;
  const height = host.canvasHeight ?? host.viewHeight;
  if (width < 1 || height < 1) return null;
  const candidates = edgeCandidates(host);
  if (candidates.length === 0) return null;
  const camera = host.camera;

  let best: (PlaneEdgeHit & { distPx: number; camDist: number }) | null = null;
  for (const quad of candidates) {
    const [minU, maxU, minV, maxV] = quad.bounds;
    const pt = (u: number, v: number) => quad.origin.clone().addScaledVector(quad.x, u).addScaledVector(quad.y, v);
    const p00 = pt(minU, minV);
    const p10 = pt(maxU, minV);
    const p11 = pt(maxU, maxV);
    const p01 = pt(minU, maxV);
    const edges: { edge: PlaneEdge; a: THREE.Vector3; b: THREE.Vector3 }[] = [
      { edge: 'minU', a: p00, b: p01 },
      { edge: 'maxU', a: p10, b: p11 },
      { edge: 'minV', a: p00, b: p10 },
      { edge: 'maxV', a: p01, b: p11 },
    ];
    for (const item of edges) {
      // A large offset plane often runs past the camera. Skipping the whole edge
      // when one corner is behind hides the part the user can still see. Clip to
      // the visible span. An edge that is already fully in front is unchanged,
      // which is how a plane-at-an-angle edge keeps its drag.
      const visible = segmentInFrontOfCamera(item.a, item.b, camera);
      if (!visible) continue;
      const sa = toScreen(visible.a, camera, width, height);
      const sb = toScreen(visible.b, camera, width, height);
      if (sa.behind || sb.behind) continue;
      const dx = sb.x - sa.x;
      const dy = sb.y - sa.y;
      const len2 = dx * dx + dy * dy;
      if (len2 < 4) continue;
      const t = Math.max(0, Math.min(1, ((localX - sa.x) * dx + (localY - sa.y) * dy) / len2));
      const px = sa.x + dx * t;
      const py = sa.y + dy * t;
      const distPx = Math.hypot(localX - px, localY - py);
      if (distPx > EDGE_GRAB_PX) continue;
      const hitWorld = visible.a.clone().lerp(visible.b, t);
      const camDist = hitWorld.distanceTo(camera.position);
      if (!best || distPx < best.distPx - 1.5 || (Math.abs(distPx - best.distPx) <= 1.5 && camDist < best.camDist)) {
        best = {
          id: quad.id,
          isPreview: quad.isPreview,
          edge: item.edge,
          cursor: resizeCursor(dx, dy),
          origin: quad.origin,
          x: quad.x,
          y: quad.y,
          normal: quad.normal,
          bounds: [...quad.bounds] as ConstructionPlaneBounds,
          edgeMid: item.a.clone().lerp(item.b, 0.5),
          distPx,
          camDist,
        };
      }
    }
  }
  return best;
}

function projectPointerAlongPlaneAxis(
  ray: THREE.Ray,
  originVec: THREE.Vector3,
  normalVec: THREE.Vector3,
  axisVec: THREE.Vector3,
  edgeMid: THREE.Vector3,
  camera: THREE.Camera,
): number | null {
  if (Math.abs(ray.direction.dot(normalVec)) >= 0.15) {
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normalVec, originVec);
    const hit = ray.intersectPlane(plane, new THREE.Vector3());
    if (hit) return hit.sub(originVec).dot(axisVec);
  }
  const delta = dragDistance(ray, edgeMid, axisVec, camera);
  if (delta === null) return null;
  return edgeMid.clone().sub(originVec).dot(axisVec) + delta;
}

function edgeMidFromDrag(drag: PlaneResizeDrag): THREE.Vector3 {
  const [minU, maxU, minV, maxV] = drag.startBounds;
  if (drag.edge === 'minU') {
    return drag.origin.clone().addScaledVector(drag.x, minU).addScaledVector(drag.y, (minV + maxV) * 0.5);
  }
  if (drag.edge === 'maxU') {
    return drag.origin.clone().addScaledVector(drag.x, maxU).addScaledVector(drag.y, (minV + maxV) * 0.5);
  }
  if (drag.edge === 'minV') {
    return drag.origin.clone().addScaledVector(drag.x, (minU + maxU) * 0.5).addScaledVector(drag.y, minV);
  }
  return drag.origin.clone().addScaledVector(drag.x, (minU + maxU) * 0.5).addScaledVector(drag.y, maxV);
}

function publishResize(host: ToolGestureHost, drag: PlaneResizeDrag): void {
  host.setConstructionPlaneEdgeResize?.({
    id: drag.id,
    isPreview: drag.isPreview,
    edge: drag.edge,
    bounds: [...drag.liveBounds] as ConstructionPlaneBounds,
  });
}

function handleOwnsPointer(event: ToolPointer, host: ToolGestureHost): boolean {
  const cpActive = useConstructionPlaneStore.getState().active;
  const revActive = useRevolveStore.getState().active;
  const dom = host.pointerTarget ?? host.dom ?? null;
  const height = host.canvasHeight ?? host.pickHeight;
  const hitsCpHandle =
    (cpActive &&
      ((host.constructionArrows?.length ?? 0) > 0 &&
        Boolean(arrowUnderPointer(host.raycaster, host.constructionArrows ?? [], host.camera, height)) ||
        Boolean(dom && host.constructionAngleGizmo?.hitTest(event.clientX, event.clientY, host.camera, dom)))) ||
    (revActive && Boolean(dom && host.revolveAngleGizmo?.hitTestBall(event.clientX, event.clientY, host.camera, dom))) ||
    (useLoftStore.getState().active &&
      Boolean(dom && host.loftAngleGizmo?.hitTestBall(event.clientX, event.clientY, host.camera, dom)));
  return Boolean(hitsCpHandle);
}

function showEdgeHover(host: ToolGestureHost, hit: PlaneEdgeHit): void {
  host.setConstructionPlaneEdgeHover?.({ id: hit.id, isPreview: hit.isPreview, edge: hit.edge });
  host.setCursor(hit.cursor);
}

function clearEdgeHover(host: ToolGestureHost): void {
  host.setConstructionPlaneEdgeHover?.(null);
  if (isResizeCursor(host.cursor())) host.setCursor('');
}

function preemptPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  if (event.shiftKey || event.ctrlKey || event.metaKey) return false;
  const local = host.localPoint?.(event);
  if (!local) return false;
  const cpActive = useConstructionPlaneStore.getState().active;
  const revActive = useRevolveStore.getState().active;
  const onHandle = handleOwnsPointer(event, host);
  const ptHit = !cpActive && !revActive ? (host.sketchPointAt?.(event) ?? null) : null;
  if (ptHit || onHandle) return false;
  const edgeHit = planeEdgeUnderPointer(local.x, local.y, host);
  if (!edgeHit) return false;
  const startCoord = projectPointerAlongPlaneAxis(
    host.raycaster.ray,
    edgeHit.origin,
    edgeHit.normal,
    edgeHit.edge === 'minU' || edgeHit.edge === 'maxU' ? edgeHit.x : edgeHit.y,
    edgeHit.edgeMid,
    host.camera,
  );
  if (startCoord === null) return false;
  host.preventDefault?.();
  planeResize = {
    id: edgeHit.id,
    isPreview: edgeHit.isPreview,
    edge: edgeHit.edge,
    origin: edgeHit.origin.clone(),
    x: edgeHit.x.clone(),
    y: edgeHit.y.clone(),
    normal: edgeHit.normal.clone(),
    startBounds: [...edgeHit.bounds] as ConstructionPlaneBounds,
    liveBounds: [...edgeHit.bounds] as ConstructionPlaneBounds,
    startCoord,
    startScreenX: event.clientX,
    startScreenY: event.clientY,
    moved: false,
    cursor: edgeHit.cursor,
  };
  publishResize(host, planeResize);
  host.setCursor(edgeHit.cursor);
  if (event.pointerId != null) host.capturePointer?.(event.pointerId);
  return true;
}

function preemptPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const drag = planeResize;
  if (!drag) return false;
  if (!drag.moved && Math.hypot(event.clientX - drag.startScreenX, event.clientY - drag.startScreenY) > 2) {
    drag.moved = true;
  }
  if (drag.moved) {
    const axisVec = drag.edge === 'minU' || drag.edge === 'maxU' ? drag.x : drag.y;
    const currCoord = projectPointerAlongPlaneAxis(
      host.raycaster.ray,
      drag.origin,
      drag.normal,
      axisVec,
      edgeMidFromDrag(drag),
      host.camera,
    );
    if (currCoord !== null) {
      drag.liveBounds = resizePlaneEdgeBounds(drag.edge, drag.startBounds, currCoord - drag.startCoord);
      publishResize(host, drag);
    }
  }
  host.setCursor(drag.cursor);
  return true;
}

function preemptPointerUp(event: ToolPointer, host: ToolGestureHost): boolean {
  const drag = planeResize;
  if (!drag) return false;
  planeResize = null;
  host.setConstructionPlaneEdgeResize?.(null);
  host.clearPress?.();
  if (event.pointerId != null) host.releasePointer?.(event.pointerId);
  host.setCursor('');
  if (drag.moved) {
    if (drag.isPreview) {
      useConstructionPlaneStore.getState().setPreviewBounds(drag.liveBounds);
    } else {
      useDocumentStore.getState().dispatch({
        type: 'feature.update',
        version: 1,
        params: {
          id: drag.id,
          params: { bounds: drag.liveBounds },
        },
        meta: { source: 'ui', label: 'Resize Construction Plane' },
      });
    }
  } else if (!drag.isPreview) {
    useSelectionStore.getState().clear();
    useSelectionStore.getState().selectFeature(drag.id);
    host.clearPickedFace?.();
  }
  return true;
}

function overlayPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!useConstructionPlaneStore.getState().active) return false;
  const local = host.localPoint?.(event);
  if (!local) return false;
  const edgeHit = planeEdgeUnderPointer(local.x, local.y, host);
  const cur = host.cursor();
  if (edgeHit && cur !== 'grab' && cur !== 'grabbing') {
    showEdgeHover(host, edgeHit);
    return false;
  }
  const hadHover = host.constructionPlaneEdgeHover?.() ?? null;
  host.setConstructionPlaneEdgeHover?.(null);
  if (hadHover && isResizeCursor(cur)) host.setCursor('');
  return false;
}

function hoverPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  const local = host.localPoint?.(event);
  if (!local) return false;
  const ptHit = host.sketchPointAt?.(event) ?? null;
  const edgeHit = ptHit ? null : planeEdgeUnderPointer(local.x, local.y, host);
  if (edgeHit) {
    showEdgeHover(host, edgeHit);
    const selection = useSelectionStore.getState();
    selection.hoverCurve(null);
    selection.hoverRegion(null);
    selection.hoverFeature(edgeHit.isPreview ? null : edgeHit.id);
    host.hoverFace?.(null);
    return true;
  }
  clearEdgeHover(host);
  return false;
}

export const constructionPlaneEdgeGesture: ToolGesture = {
  preemptPointerDown,
  preemptPointerMove,
  preemptPointerUp,
  overlayPointerMove,
  hoverPointerMove,
};
