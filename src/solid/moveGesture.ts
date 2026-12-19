import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { angleDeg, lengthMm, parameterContext } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import type { ToolGesture, ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { formatSketchMm } from '../sketch/snaps';
import { grabDragArrow, requestDragFocus, type MoveDragInputId } from '../ui/dragInput';
import { worldUnitsPerPixel } from '../viewport/planes';
import { dragDistance, faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { intersectUnclipped } from '../viewport/sectionMesh';
import type { MoveHitPart } from './moveGizmo';
import {
  axisMateToFaceTranslation,
  cleanNumber,
  collectMoveSnapTargets,
  edgeInfoFromWire,
  edgeMateToEdgeTranslation,
  edgeMateToFaceTranslation,
  faceCentroidFromPositions,
  faceMateTranslation,
  pickBestSnapPoint,
  planeFromFaceData,
  snapAxisTranslation,
  snapRotationAngle,
  type AxisSnapResult,
  type EdgeLineInfo,
  type FacePlaneInfo,
  type MoveSnapTargets,
} from './moveSnap';
import { type MoveAxisKey, type MoveFaceSelection, useMoveStore } from './moveSession';

const AXIS_VECTORS: [THREE.Vector3, THREE.Vector3, THREE.Vector3] = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, 0, 1),
];

const AXIS_DIRS: readonly [number, number, number][] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const AXIS_NAMES = ['X', 'Y', 'Z'] as const;
const TX_KEYS: readonly MoveAxisKey[] = ['tx', 'ty', 'tz'];
const RX_KEYS: readonly MoveAxisKey[] = ['rx', 'ry', 'rz'];
const TX_INPUTS: MoveDragInputId[] = ['move-tx', 'move-ty', 'move-tz'];
const RX_INPUTS: MoveDragInputId[] = ['move-rx', 'move-ry', 'move-rz'];

type ActiveDrag =
  | {
      kind: 'translate';
      axis: 0 | 1 | 2;
      axisDir: THREE.Vector3;
      origin: THREE.Vector3;
      pivotOrigin: [number, number, number];
      startVal: number;
      grabAlong: number | null;
      startX: number;
      startY: number;
      screenX: number;
      screenY: number;
      wpp: number;
      targets: MoveSnapTargets;
      inputId: MoveDragInputId;
    }
  | {
      kind: 'free';
      plane: THREE.Plane;
      startHit: THREE.Vector3;
      startTx: number;
      startTy: number;
      startTz: number;
    }
  | {
      kind: 'rotate';
      axis: 0 | 1 | 2;
      axisDir: THREE.Vector3;
      origin: THREE.Vector3;
      plane: THREE.Plane;
      u: THREE.Vector3;
      v: THREE.Vector3;
      useScreenAngle: boolean;
      originScreen: THREE.Vector2;
      lastAngle: number;
      accumulatedRad: number;
      startBeadDeg: number;
      startRotMat: THREE.Matrix4;
      inputId: MoveDragInputId;
    };

let activeDrag: ActiveDrag | null = null;

function formatAngleDeg(deg: number): string {
  const rounded = cleanNumber(deg, 2);
  return String(rounded);
}

function evalLength(expr: string): number {
  try {
    return lengthMm(expr || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    return 0;
  }
}

function evalAngle(expr: string): number {
  try {
    return angleDeg(expr || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    return 0;
  }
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

function projectToScreen(point: THREE.Vector3, camera: THREE.Camera, dom: HTMLElement): THREE.Vector2 {
  const rect = dom.getBoundingClientRect();
  const ndc = point.clone().project(camera);
  return new THREE.Vector2(
    rect.left + ((ndc.x + 1) / 2) * rect.width,
    rect.top + ((1 - ndc.y) / 2) * rect.height,
  );
}

function localCanvasCoords(event: ToolPointer, host: ToolGestureHost): { x: number; y: number } {
  const rect = host.dom?.getBoundingClientRect();
  if (!rect) return { x: event.clientX, y: event.clientY };
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function pointerAngleOnRing(
  event: ToolPointer,
  host: ToolGestureHost,
  drag: Extract<ActiveDrag, { kind: 'rotate' }>,
): number | null {
  if (!drag.useScreenAngle) {
    const hit = host.raycaster.ray.intersectPlane(drag.plane, new THREE.Vector3());
    if (hit) {
      const rel = hit.sub(drag.origin);
      return Math.atan2(rel.dot(drag.v), rel.dot(drag.u));
    }
  }
  const camDir = new THREE.Vector3();
  host.camera.getWorldDirection(camDir);
  const sign = drag.axisDir.dot(camDir) < 0 ? 1 : -1;
  return sign * Math.atan2(-(event.clientY - drag.originScreen.y), event.clientX - drag.originScreen.x);
}

function wrapDeltaRad(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function hasMoveStarted(state: ReturnType<typeof useMoveStore.getState>): boolean {
  return (
    state.lastDragKind != null ||
    state.activeEdit != null ||
    Math.abs(evalLength(state.tx)) > 1e-6 ||
    Math.abs(evalLength(state.ty)) > 1e-6 ||
    Math.abs(evalLength(state.tz)) > 1e-6 ||
    Math.abs(evalAngle(state.rx)) > 1e-6 ||
    Math.abs(evalAngle(state.ry)) > 1e-6 ||
    Math.abs(evalAngle(state.rz)) > 1e-6
  );
}

function canvasRect(host: ToolGestureHost) {
  return (
    host.dom?.getBoundingClientRect() ?? {
      left: 0,
      top: 0,
      width: host.viewWidth,
      height: host.viewHeight,
    }
  );
}

function extractPickedFacePlane(faceHit: THREE.Intersection): FacePlaneInfo | null {
  const picked = faceFromHit(faceHit);
  if (!picked) return null;
  const ud = faceHit.object.userData as {
    geomType?: string;
    signature?: { centroid?: [number, number, number] };
  };
  return planeFromFaceData({
    bodyId: picked.bodyId,
    faceName: picked.faceName,
    pickToken: picked.pickToken,
    geomType: ud?.geomType,
    normal: picked.normal,
    origin: picked.origin,
  });
}

function extractMoveFaceSelection(faceHit: THREE.Intersection): MoveFaceSelection | null {
  const picked = faceFromHit(faceHit);
  if (!picked) return null;
  const ud = faceHit.object.userData as {
    signature?: { centroid?: [number, number, number] };
  };
  const mesh = faceHit.object as THREE.Mesh;
  const posAttr = mesh.geometry?.getAttribute?.('position');
  const posCentroid = posAttr?.array ? faceCentroidFromPositions(posAttr.array as ArrayLike<number>) : null;
  const at = ud?.signature?.centroid ?? posCentroid ?? picked.origin;
  return {
    bodyId: picked.bodyId,
    faceName: picked.faceName,
    ...(picked.pickToken ? { pickToken: picked.pickToken } : {}),
    at: [at[0], at[1], at[2]],
    normal: picked.normal,
  };
}

function findEdgeInfo(
  edgeRef: { bodyId: string; edgeName: string } | null | undefined,
  host: ToolGestureHost,
): EdgeLineInfo | null {
  if (!edgeRef) return null;
  const solid = host.solids.find((s) => s.bodyId === edgeRef.bodyId);
  const edge = solid?.edges?.find((e) => e.edgeName === edgeRef.edgeName);
  if (!edge) return null;
  return edgeInfoFromWire(edge, edgeRef.bodyId);
}

function pointUnclipped(pt: readonly [number, number, number], clipPlanes: readonly THREE.Plane[]): boolean {
  if (!clipPlanes || clipPlanes.length === 0) return true;
  const v = new THREE.Vector3(pt[0], pt[1], pt[2]);
  for (const plane of clipPlanes) {
    if (plane.distanceToPoint(v) < -1e-3) return false;
  }
  return true;
}

function collectVisibleMoveSnapTargets(host: ToolGestureHost): MoveSnapTargets {
  const raw = collectMoveSnapTargets(host.solids, true);
  const clipPlanes = host.clipPlanes;
  if (!clipPlanes || clipPlanes.length === 0) return raw;
  return {
    ...raw,
    points: raw.points.filter((p) => pointUnclipped(p.point, clipPlanes)),
  };
}

/**
 * Narrow snap points when hovering or planting on a picked face so occluded points behind
 * the face, the world origin behind the body, or a curved face's hollow centroid never yank
 * the Move gizmo away from the face the user is pointing at.
 */
function filterFaceSnapTargets(
  targets: MoveSnapTargets,
  faceHit: THREE.Intersection | undefined,
  sourceFace: FacePlaneInfo | null,
  camera: THREE.Camera,
): MoveSnapTargets {
  if (!faceHit) return targets;
  const faceBodyId = (faceHit.object.userData?.bodyId as string | undefined) ?? null;
  const maxVisibleDepth = faceHit.distance + 0.45;
  const tmp = new THREE.Vector3();
  return {
    ...targets,
    points: targets.points.filter((p) => {
      if (faceBodyId && p.bodyId !== faceBodyId) return false;
      tmp.set(p.point[0], p.point[1], p.point[2]);
      if (camera.position.distanceTo(tmp) > maxVisibleDepth) return false;
      if (p.label === 'Face Center') {
        if (!sourceFace) return false;
        const dx = p.point[0] - sourceFace.origin[0];
        const dy = p.point[1] - sourceFace.origin[1];
        const dz = p.point[2] - sourceFace.origin[2];
        const planeDist = Math.abs(
          dx * sourceFace.normal[0] + dy * sourceFace.normal[1] + dz * sourceFace.normal[2],
        );
        if (planeDist > 0.05) return false;
      }
      return true;
    }),
  };
}

function pickExactMarkerPoint(
  event: ToolPointer,
  host: ToolGestureHost,
  targets: MoveSnapTargets,
  excludeBodyIds: readonly string[],
  snapEnabled: boolean,
  maxPx = 12,
  filterBodyId?: string | null,
) {
  if (!snapEnabled) return null;
  const exactTargets: MoveSnapTargets = {
    ...targets,
    points: targets.points.filter((pt) => {
      if (pt.kind === 'center' && pt.label === 'Face Center') return false;
      if (filterBodyId && pt.bodyId !== null && pt.bodyId !== filterBodyId) return false;
      return true;
    }),
  };
  const hit = pickBestSnapPoint(event.clientX, event.clientY, host.camera, canvasRect(host), exactTargets, {
    snapEnabled: true,
    excludeBodyIds,
    maxPx,
  });
  return hit?.snapped ? hit : null;
}

function startDrag(hit: MoveHitPart, event: ToolPointer, host: ToolGestureHost): boolean {
  const gizmo = host.moveGizmo;
  if (!gizmo) return false;
  const state = useMoveStore.getState();
  if (state.target === 'faces') {
    useKernelStore.getState().clearPreview();
  }
  const origin = gizmo.origin.clone();

  if (hit.kind === 'translate') {
    const axis = hit.axis;
    const axisDir = AXIS_VECTORS[axis].clone();
    const inputId = TX_INPUTS[axis];
    const startVal = cleanNumber(evalLength(state[TX_KEYS[axis]]), 3);
    state.setActiveAxis(TX_KEYS[axis]);
    state.setLastDragKind('axis');
    state.setActiveEdit(
      { kind: 'translate', axis, value: startVal, dragging: true, direction: AXIS_DIRS[axis] },
      String(startVal),
    );
    state.bumpDragSeq();
    grabDragArrow('move-active');
    grabDragArrow(inputId);
    const screen = screenAlongAxis(origin, axisDir, host);
    const basePivot = state.pivot ?? [origin.x, origin.y, origin.z];
    activeDrag = {
      kind: 'translate',
      axis,
      axisDir,
      origin,
      pivotOrigin: [basePivot[0], basePivot[1], basePivot[2]],
      startVal,
      grabAlong: dragDistance(host.raycaster.ray, origin, axisDir, host.camera),
      startX: event.clientX,
      startY: event.clientY,
      screenX: screen.screenX,
      screenY: screen.screenY,
      wpp: screen.wpp,
      targets: collectVisibleMoveSnapTargets(host),
      inputId,
    };
    gizmo.setHot(hit);
    host.setCursor('grabbing');
    return true;
  }

  if (hit.kind === 'free') {
    const camDir = new THREE.Vector3();
    host.camera.getWorldDirection(camDir);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir.negate(), origin);
    const startHit = host.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    if (!startHit) return false;
    const tx = evalLength(state.tx);
    const ty = evalLength(state.ty);
    const tz = evalLength(state.tz);
    const mag = Math.hypot(tx, ty, tz);
    const dir: [number, number, number] = mag > 1e-6 ? [tx / mag, ty / mag, tz / mag] : [1, 0, 0];
    state.setLastDragKind('free');
    state.setActiveEdit(
      { kind: 'translate', axis: null, value: cleanNumber(mag, 3), dragging: true, direction: dir },
      String(cleanNumber(mag, 3)),
    );
    state.bumpDragSeq();
    grabDragArrow('move-active');
    activeDrag = {
      kind: 'free',
      plane,
      startHit,
      startTx: tx,
      startTy: ty,
      startTz: tz,
    };
    gizmo.setHot(hit);
    host.setCursor('grabbing');
    return true;
  }

  const axis = hit.axis;
  const axisDir = AXIS_VECTORS[axis].clone();
  const inputId = RX_INPUTS[axis];
  const startAngle = cleanNumber(evalAngle(state[RX_KEYS[axis]]), 2);
  state.setActiveAxis(RX_KEYS[axis]);
  state.setLastDragKind('rotate');
  state.setActiveEdit(
    { kind: 'rotate', axis, value: startAngle, dragging: true },
    String(startAngle),
  );
  state.bumpDragSeq();
  grabDragArrow('move-active');
  grabDragArrow(inputId);
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(axisDir, origin);
  const ref = Math.abs(axisDir.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(ref, axisDir).normalize();
  const v = new THREE.Vector3().crossVectors(axisDir, u).normalize();
  const useScreenAngle = Math.abs(host.raycaster.ray.direction.dot(axisDir)) < 0.1;
  const originScreen = host.dom
    ? projectToScreen(origin, host.camera, host.dom)
    : new THREE.Vector2(event.clientX, event.clientY);

  const startEuler = new THREE.Euler(
    THREE.MathUtils.degToRad(evalAngle(state.rx)),
    THREE.MathUtils.degToRad(evalAngle(state.ry)),
    THREE.MathUtils.degToRad(evalAngle(state.rz)),
    'ZYX',
  );
  const rotateDrag: Extract<ActiveDrag, { kind: 'rotate' }> = {
    kind: 'rotate',
    axis,
    axisDir,
    origin,
    plane,
    u,
    v,
    useScreenAngle,
    originScreen,
    lastAngle: 0,
    accumulatedRad: 0,
    startBeadDeg: gizmo.getRingAngleDeg(axis),
    startRotMat: new THREE.Matrix4().makeRotationFromEuler(startEuler),
    inputId,
  };
  const initialAngle = pointerAngleOnRing(event, host, rotateDrag);
  if (initialAngle == null) return false;
  rotateDrag.lastAngle = initialAngle;
  activeDrag = rotateDrag;
  gizmo.setHot(hit);
  host.setCursor('grabbing');
  return true;
}

function claimPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useMoveStore.getState();
  if (!state.active || !state.pivot) return false;
  const gizmo = host.moveGizmo;
  if (!gizmo || !host.dom) return false;
  const hit = gizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom);
  if (!hit) return false;
  return startDrag(hit, event, host);
}

function claimPointerMove(event: ToolPointer, host: ToolGestureHost): boolean {
  if (activeDrag) {
    const state = useMoveStore.getState();
    // Dragging the body does not snap. Nothing should pull the part out from under the
    // pointer mid-drag; landing on a face is what the click is for.
    const snapActive = false;
    const badgePos = localCanvasCoords(event, host);
    const excludeBodyIds = state.target === 'body' && !state.copy ? state.bodyIds : [];

    if (activeDrag.kind === 'translate') {
      let snapped: AxisSnapResult | null = null;
      if (snapActive) {
        const rect = canvasRect(host);
        const excludedSet = new Set(excludeBodyIds);
        const faceHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
        const faceHit = faceHits.find((entry) => {
          if (!solidFaceUserData(entry.object.userData)) return false;
          const bId = entry.object.userData?.bodyId as string | undefined;
          if (bId && excludedSet.has(bId)) return false;
          return true;
        });
        const faceInfo = faceHit ? faceFromHit(faceHit) : null;
        const faceBodyId = (faceHit?.object.userData?.bodyId as string | undefined) ?? null;
        const cursorTargets = faceBodyId
          ? {
              ...activeDrag.targets,
              points: activeDrag.targets.points.filter((p) => p.bodyId === faceBodyId || p.bodyId === null),
            }
          : activeDrag.targets;
        const cursorPt = pickBestSnapPoint(event.clientX, event.clientY, host.camera, rect, cursorTargets, {
          snapEnabled: true,
          excludeBodyIds,
          maxPx: 12,
        });
        if (cursorPt?.snapped) {
          const delta = cursorPt.point[activeDrag.axis] - activeDrag.pivotOrigin[activeDrag.axis];
          const clean = cleanNumber(delta, 3);
          snapped = {
            delta: clean,
            snapped: true,
            snapPoint: cursorPt.point,
            snapKind: cursorPt.kind ?? 'center',
            label: cursorPt.label ?? 'Snap',
          };
        } else if (faceHit && faceInfo && Math.abs(faceInfo.normal[activeDrag.axis]) >= 0.9) {
          const pt: [number, number, number] = [faceHit.point.x, faceHit.point.y, faceHit.point.z];
          const delta = pt[activeDrag.axis] - activeDrag.pivotOrigin[activeDrag.axis];
          const clean = cleanNumber(delta, 3);
          snapped = {
            delta: clean,
            snapped: true,
            snapPoint: pt,
            snapKind: 'center',
            label: 'Face',
          };
        }
      }
      if (!snapped) {
        const along = dragDistance(host.raycaster.ray, activeDrag.origin, activeDrag.axisDir, host.camera);
        const travel =
          along != null && activeDrag.grabAlong != null
            ? along - activeDrag.grabAlong
            : ((event.clientX - activeDrag.startX) * activeDrag.screenX +
                (event.clientY - activeDrag.startY) * activeDrag.screenY) *
              activeDrag.wpp;
        snapped = snapAxisTranslation({
          axis: activeDrag.axis,
          rawDelta: activeDrag.startVal + travel,
          pivotOrigin: activeDrag.pivotOrigin,
          targets: activeDrag.targets,
          snapEnabled: snapActive,
          worldUnitsPerPixel: activeDrag.wpp,
          movingBodyId: state.bodyId,
          movingBodyIds: state.bodyIds,
          isCopy: state.copy,
        });
      }
      const formatted = formatSketchMm(snapped.delta);
      const editVal = cleanNumber(snapped.delta, 3);
      state.setActiveEdit(
        {
          kind: 'translate',
          axis: activeDrag.axis,
          value: editVal,
          dragging: true,
          direction: AXIS_DIRS[activeDrag.axis],
        },
        formatted,
      );
      requestDragFocus('move-active');
      requestDragFocus(activeDrag.inputId);
      state.setDelta({ [TX_KEYS[activeDrag.axis]]: formatted }, 'drag');
      state.setSnapIndicator(
        snapped.snapped && snapped.snapPoint && snapped.snapKind
          ? { kind: snapped.snapKind, point: snapped.snapPoint, label: snapped.label }
          : null,
      );
      state.setDragBadge({
        label: `Move ${AXIS_NAMES[activeDrag.axis]}`,
        value: `${formatted} mm${snapped.snapped && snapped.label ? ` · ${snapped.label}` : ''}`,
        x: badgePos.x,
        y: badgePos.y,
      });
      host.setCursor('grabbing');
      return true;
    }

    if (activeDrag.kind === 'free') {
      const hit = host.raycaster.ray.intersectPlane(activeDrag.plane, new THREE.Vector3());
      if (hit) {
        const d = hit.sub(activeDrag.startHit);
        const nx = activeDrag.startTx + d.x;
        const ny = activeDrag.startTy + d.y;
        const nz = activeDrag.startTz + d.z;
        const fx = formatSketchMm(nx);
        const fy = formatSketchMm(ny);
        const fz = formatSketchMm(nz);
        const mag = Math.hypot(nx, ny, nz);
        const dir: [number, number, number] = mag > 1e-6 ? [nx / mag, ny / mag, nz / mag] : [1, 0, 0];
        const editVal = cleanNumber(mag, 3);
        state.setActiveEdit(
          { kind: 'translate', axis: null, value: editVal, dragging: true, direction: dir },
          String(editVal),
        );
        requestDragFocus('move-active');
        state.setDelta({ tx: fx, ty: fy, tz: fz }, 'drag');
        state.setSnapIndicator(null);
        state.setDragBadge({
          label: 'Free Move',
          value: `${fx}, ${fy}, ${fz} mm`,
          x: badgePos.x,
          y: badgePos.y,
        });
      }
      host.setCursor('grabbing');
      return true;
    }

    const angle = pointerAngleOnRing(event, host, activeDrag);
    if (angle != null) {
      const step = wrapDeltaRad(angle - activeDrag.lastAngle);
      activeDrag.lastAngle = angle;
      activeDrag.accumulatedRad += step;
      const rawDeltaDeg = (activeDrag.accumulatedRad * 180) / Math.PI;
      const snapped = snapRotationAngle(rawDeltaDeg, !event.shiftKey);
      const stepMat = new THREE.Matrix4().makeRotationAxis(
        activeDrag.axisDir,
        THREE.MathUtils.degToRad(snapped.angleDeg),
      );
      const nextMat = new THREE.Matrix4().multiplyMatrices(stepMat, activeDrag.startRotMat);
      const nextEuler = new THREE.Euler().setFromRotationMatrix(nextMat, 'ZYX');
      const degValues = [
        THREE.MathUtils.radToDeg(nextEuler.x),
        THREE.MathUtils.radToDeg(nextEuler.y),
        THREE.MathUtils.radToDeg(nextEuler.z),
      ] as const;
      const axisDeg = cleanNumber(degValues[activeDrag.axis], 2);
      host.moveGizmo?.setRingAngleDeg(activeDrag.axis, activeDrag.startBeadDeg + snapped.angleDeg);
      state.setActiveEdit(
        { kind: 'rotate', axis: activeDrag.axis, value: axisDeg, dragging: true },
        String(axisDeg),
      );
      requestDragFocus('move-active');
      requestDragFocus(activeDrag.inputId);
      state.setDelta(
        {
          rx: formatAngleDeg(degValues[0]),
          ry: formatAngleDeg(degValues[1]),
          rz: formatAngleDeg(degValues[2]),
        },
        'drag',
      );
      state.setSnapIndicator(null);
      state.setDragBadge({
        label: `Rotate ${AXIS_NAMES[activeDrag.axis]}`,
        value: `${formatAngleDeg(snapped.angleDeg)}°`,
        x: badgePos.x,
        y: badgePos.y,
      });
    }
    host.setCursor('grabbing');
    return true;
  }

  const state = useMoveStore.getState();
  if (!state.active) return false;

  if (host.orbiting) {
    host.moveGizmo?.setHot(null);
    state.setHoverPivot(null);
    state.setSnapIndicator(null);
    host.hoverFace?.(null);
    return false;
  }

  if (state.moveType !== 'pointToPoint' && state.pivot && host.moveGizmo && host.dom) {
    const hit = host.moveGizmo.hitTest(event.clientX, event.clientY, host.camera, host.dom);
    host.moveGizmo.setHot(hit);
    if (hit) {
      state.setSnapIndicator(null);
      host.setCursor('grab');
      return true;
    }
  }

  if (state.target === 'faces') {
    state.setSnapIndicator(null);
    state.setHoverPivot(null);
    host.hoverFace?.(null);
    host.setCursor('');
    return false;
  }

  const snapActive = !event.shiftKey;
  const targets = collectVisibleMoveSnapTargets(host);

  if (state.moveType === 'pointToPoint' && state.target === 'body') {
    host.moveGizmo?.setHot(null);
    state.setHoverPivot(null);
    const frontHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const frontHit = frontHits.find((entry) => solidFaceUserData(entry.object.userData));
    const maxVisibleDepth = frontHit ? frontHit.distance + 0.45 : Infinity;
    const excludeSet = state.p2pOrigin && !state.copy ? new Set(state.bodyIds) : null;
    const pool: MoveSnapTargets = {
      ...targets,
      points: targets.points.filter((p) => {
        if (excludeSet && p.bodyId && excludeSet.has(p.bodyId)) return false;
        return host.camera.position.distanceTo(new THREE.Vector3(...p.point)) <= maxVisibleDepth;
      }),
    };
    const picked = pickBestSnapPoint(
      event.clientX,
      event.clientY,
      host.camera,
      canvasRect(host),
      pool,
      { snapEnabled: snapActive, maxPx: 16 },
    );
    host.hoverFace?.(null);
    state.setSnapIndicator(
      picked && picked.snapped && picked.kind
        ? { kind: picked.kind, point: picked.point, label: picked.label, edge: picked.edge }
        : null,
    );
    host.setCursor(picked?.snapped ? 'crosshair' : '');
    return true;
  }

  if (state.bodyIds.length === 0) {
    const faceHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const faceHit = faceHits.find((entry) => solidFaceUserData(entry.object.userData));
    const faceBodyId = (faceHit?.object.userData?.bodyId as string | undefined) ?? null;
    const hoverFace = faceHit ? extractPickedFacePlane(faceHit) : null;
    const hoverTargets = filterFaceSnapTargets(targets, faceHit, hoverFace, host.camera);
    const picked = pickBestSnapPoint(event.clientX, event.clientY, host.camera, canvasRect(host), hoverTargets, {
      snapEnabled: snapActive,
      maxPx: 14,
      fallbackPoint: faceHit ? [faceHit.point.x, faceHit.point.y, faceHit.point.z] : null,
      fallbackBodyId: faceBodyId,
    });
    state.setHoverPivot(picked ? picked.point : null);
    // A plain face gets the same hover highlight every other tool gives it. The snap
    // glyph is for a real snap target, so a bare face does not draw one.
    host.hoverFace?.(faceHit ? faceKeyOfHit(faceHit) : null);
    state.setSnapIndicator(
      picked && picked.kind && picked.label !== 'Face'
        ? { kind: picked.kind, point: picked.point, label: picked.label, edge: picked.edge }
        : null,
    );
    host.setCursor('');
    return true;
  }

  state.setHoverPivot(null);

  if (hasMoveStarted(state)) {
    const excludeBodyIds = state.copy ? [] : state.bodyIds;
    const excludedSet = new Set(excludeBodyIds);
    const faceHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const faceHit = faceHits.find((entry) => {
      if (!solidFaceUserData(entry.object.userData)) return false;
      const bId = entry.object.userData?.bodyId as string | undefined;
      if (bId && excludedSet.has(bId)) return false;
      return true;
    });
    const faceBodyId = (faceHit?.object.userData?.bodyId as string | undefined) ?? null;
    const marker = pickExactMarkerPoint(event, host, targets, excludeBodyIds, snapActive, 12, faceBodyId);
    host.hoverFace?.(faceHit ? faceKeyOfHit(faceHit) : null);
    if (marker && marker.kind) {
      state.setSnapIndicator({ kind: marker.kind, point: marker.point, label: marker.label, edge: marker.edge });
    } else {
      // A face under the pointer is shown by the hover highlight, not by a glyph.
      state.setSnapIndicator(null);
    }
    host.setCursor('');
    return true;
  }

  state.setSnapIndicator(null);
  host.setCursor('');
  return false;
}

/** The key the viewport lights for a face: its pick token, else its name. */
function faceKeyOfHit(hit: THREE.Intersection): string | null {
  const token = hit.object.userData?.pickToken;
  if (typeof token === 'string' && token) return token;
  const named = hit.object.userData?.faceName;
  return typeof named === 'string' && named ? named : null;
}

function commitMateTranslation(
  mate: [number, number, number],
  _label: string,
  _indicatorPoint: [number, number, number],
) {
  const state = useMoveStore.getState();
  const mag = Math.hypot(mate[0], mate[1], mate[2]);
  const direction: [number, number, number] =
    mag < 1e-10 ? [0, 0, 1] : [mate[0] / mag, mate[1] / mag, mate[2] / mag];
  const signed = cleanNumber(mate[0] * direction[0] + mate[1] * direction[1] + mate[2] * direction[2], 3);
  state.setDelta(
    {
      tx: formatSketchMm(mate[0]),
      ty: formatSketchMm(mate[1]),
      tz: formatSketchMm(mate[2]),
      rx: '0',
      ry: '0',
      rz: '0',
    },
    'drag',
  );
  state.setActiveEdit(
    { kind: 'translate', axis: null, value: signed, dragging: false, direction },
    String(signed),
  );
  state.bumpDragSeq();
  requestDragFocus('move-active');
  // No snap glyph on the landing point: Move reports through its fields and the body
  // itself. The big circle-crosshair marker belongs to no other tool.
  state.setSnapIndicator(null);
}

function fallbackPointerDown(event: ToolPointer, host: ToolGestureHost): boolean {
  const state = useMoveStore.getState();
  if (!state.active) return false;

  if (host.orbiting) {
    host.moveGizmo?.setHot(null);
    state.setHoverPivot(null);
    state.setSnapIndicator(null);
    host.hoverFace?.(null);
    return false;
  }

  if (state.target === 'faces') {
    const faceHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const faceHit = faceHits.find((entry) => solidFaceUserData(entry.object.userData));
    if (faceHit) {
      const pickedFace = extractMoveFaceSelection(faceHit);
      if (pickedFace) {
        state.toggleFacePick(pickedFace);
      }
    }
    return true;
  }

  const modifier = event.ctrlKey || event.metaKey || event.shiftKey;
  const snapActive = !event.shiftKey;
  const moveStarted = state.bodyIds.length > 0 && hasMoveStarted(state);
  const targets = collectVisibleMoveSnapTargets(host);

  if (state.moveType === 'pointToPoint' && state.target === 'body') {
    const frontHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const frontHit = frontHits.find((entry) => solidFaceUserData(entry.object.userData));
    const maxVisibleDepth = frontHit ? frontHit.distance + 0.45 : Infinity;

    if (!state.p2pOrigin) {
      const visibleTargets: MoveSnapTargets = {
        ...targets,
        points: targets.points.filter(
          (p) => host.camera.position.distanceTo(new THREE.Vector3(...p.point)) <= maxVisibleDepth,
        ),
      };
      const picked = pickBestSnapPoint(
        event.clientX,
        event.clientY,
        host.camera,
        canvasRect(host),
        visibleTargets,
        {
          snapEnabled: snapActive,
          maxPx: 16,
          fallbackPoint: frontHit ? [frontHit.point.x, frontHit.point.y, frontHit.point.z] : null,
          fallbackBodyId: (frontHit?.object.userData?.bodyId as string | undefined) ?? null,
        },
      );
      if (picked) {
        if (state.bodyIds.length === 0) {
          const hitBodyId = picked.bodyId ?? (frontHit?.object.userData?.bodyId as string | undefined) ?? null;
          if (!hitBodyId) return true;
          state.setBody(hitBodyId, picked.point);
        }
        state.setP2pOrigin(picked.point);
      }
      return true;
    }

    const excludeSet = new Set(state.copy ? [] : state.bodyIds);
    const targetPool: MoveSnapTargets = {
      ...targets,
      points: targets.points.filter(
        (p) =>
          (!p.bodyId || !excludeSet.has(p.bodyId)) &&
          host.camera.position.distanceTo(new THREE.Vector3(...p.point)) <= maxVisibleDepth,
      ),
    };
    const picked = pickBestSnapPoint(
      event.clientX,
      event.clientY,
      host.camera,
      canvasRect(host),
      targetPool,
      {
        snapEnabled: snapActive,
        maxPx: 16,
        fallbackPoint: frontHit ? [frontHit.point.x, frontHit.point.y, frontHit.point.z] : null,
      },
    );
    if (picked) {
      state.commitP2pTarget(picked.point);
    }
    return true;
  }

  if (moveStarted && !modifier) {
    const excludeBodyIds = state.copy ? [] : state.bodyIds;
    const excludedSet = new Set(excludeBodyIds);
    const faceHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
    const faceHit = faceHits.find((entry) => {
      if (!solidFaceUserData(entry.object.userData)) return false;
      const bId = entry.object.userData?.bodyId as string | undefined;
      if (bId && excludedSet.has(bId)) return false;
      return true;
    });
    const edgeRef = host.edgeAt?.(event) ?? null;
    const targetEdge =
      edgeRef && !excludedSet.has(edgeRef.bodyId) ? findEdgeInfo(edgeRef, host) : null;
    const targetFace = faceHit ? extractPickedFacePlane(faceHit) : null;
    const faceBodyId = targetFace?.bodyId ?? null;
    const srcPt = state.sourceHit ?? state.pivot ?? ([0, 0, 0] as [number, number, number]);

    // 1. Explicit vertex / midpoint / arc center / origin marker
    const marker = pickExactMarkerPoint(event, host, targets, excludeBodyIds, snapActive, 12, faceBodyId);
    if (marker) {
      if (
        state.lastDragKind === 'axis' &&
        state.sourceSnapKind === 'free' &&
        (!targetFace || !state.sourceFace || !faceMateTranslation(state.sourceFace, targetFace)) &&
        (state.activeAxis === 'tx' || state.activeAxis === 'ty' || state.activeAxis === 'tz')
      ) {
        const axisIdx: 0 | 1 | 2 = state.activeAxis === 'tx' ? 0 : state.activeAxis === 'ty' ? 1 : 2;
        const delta = marker.point[axisIdx] - srcPt[axisIdx];
        const mate: [number, number, number] = [0, 0, 0];
        mate[axisIdx] = delta;
        commitMateTranslation(mate, marker.label ?? 'Snap', marker.point);
        return true;
      }
      // Check if clicking marker directly OR parallel face mate when marker is merely a face vertex while sourceFace is planar
      if (state.sourceSnapKind !== 'free' || !targetFace || !state.sourceFace || !faceMateTranslation(state.sourceFace, targetFace)) {
        const mate: [number, number, number] = [
          marker.point[0] - srcPt[0],
          marker.point[1] - srcPt[1],
          marker.point[2] - srcPt[2],
        ];
        commitMateTranslation(mate, marker.label ?? 'Snap', marker.point);
        return true;
      }
    }

    // 2. Target planar face mate
    if (targetFace) {
      if (state.sourceFace) {
        const sameBody = state.sourceFace.bodyId === targetFace.bodyId && !state.copy;
        if (!sameBody) {
          const mate = faceMateTranslation(state.sourceFace, targetFace);
          if (mate) {
            commitMateTranslation(mate, 'Face Mate', targetFace.origin);
            return true;
          }
        }
      }
      if (state.sourceEdge) {
        const sameBody = state.sourceEdge.bodyId === targetFace.bodyId && !state.copy;
        if (!sameBody) {
          const mate = edgeMateToFaceTranslation(state.sourceEdge, targetFace, state.sourceHit);
          if (mate) {
            commitMateTranslation(mate, 'Edge to Face', targetFace.origin);
            return true;
          }
        }
      }
      if (
        state.lastDragKind === 'axis' &&
        (state.activeAxis === 'tx' || state.activeAxis === 'ty' || state.activeAxis === 'tz')
      ) {
        const axisIdx: 0 | 1 | 2 = state.activeAxis === 'tx' ? 0 : state.activeAxis === 'ty' ? 1 : 2;
        const mate = axisMateToFaceTranslation(srcPt, AXIS_DIRS[axisIdx], targetFace);
        if (mate) {
          commitMateTranslation(mate, 'Face Mate', targetFace.origin);
          return true;
        }
      }
      // A bare face click does not land the move. The mate above is a real snap; landing
      // on the raw point under the cursor made any click throw the body somewhere.
      return true;
    }

    // 3. Target edge to source edge mate
    if (targetEdge && state.sourceEdge) {
      const sameBody = state.sourceEdge.bodyId === targetEdge.bodyId && !state.copy;
      if (!sameBody) {
        const targetSnap = pickExactMarkerPoint(event, host, targets, excludeBodyIds, snapActive, 12, targetEdge.bodyId);
        const mate = edgeMateToEdgeTranslation(
          state.sourceEdge,
          targetEdge,
          state.sourceHit,
          targetSnap?.point ?? targetEdge.mid,
          state.sourceSnapKind === 'endpoint' || state.sourceSnapKind === 'midpoint',
          targetSnap?.kind === 'endpoint' || targetSnap?.kind === 'midpoint',
        );
        if (mate) {
          commitMateTranslation(mate, 'Edge Mate', targetSnap?.point ?? targetEdge.mid);
          return true;
        }
      }
    }

    return true;
  }

  // Initial plant / additive multi-body pick
  const faceHits = intersectUnclipped(host.raycaster, host.solidGroup.children, host.clipPlanes, true);
  const faceHit = faceHits.find((entry) => solidFaceUserData(entry.object.userData));
  const edgeRef = host.edgeAt?.(event) ?? null;
  const sourceEdge = edgeRef ? findEdgeInfo(edgeRef, host) : null;
  const sourceFace = faceHit ? extractPickedFacePlane(faceHit) : null;
  const faceBodyId = (faceHit?.object.userData?.bodyId as string | undefined) ?? null;

  const plantTargets = filterFaceSnapTargets(targets, faceHit, sourceFace, host.camera);
  const snapped = pickBestSnapPoint(
    event.clientX,
    event.clientY,
    host.camera,
    canvasRect(host),
    plantTargets,
    {
      snapEnabled: snapActive,
      fallbackPoint: faceHit ? [faceHit.point.x, faceHit.point.y, faceHit.point.z] : sourceEdge?.mid ?? null,
      fallbackBodyId: faceBodyId ?? sourceEdge?.bodyId ?? null,
    },
  );

  const pickedBodyId = faceBodyId ?? snapped?.bodyId ?? sourceEdge?.bodyId ?? null;
  if (!pickedBodyId) return true;

  // Before the move is under way, a click on a different body joins the set.
  // Clicking an already selected body toggles it off only with Ctrl/Shift.
  const autoAdd =
    state.bodyIds.length > 0 && !moveStarted && !state.bodyIds.includes(pickedBodyId);
  const additive = modifier || autoAdd;
  const pivotPoint = snapped?.point ?? sourceEdge?.mid ?? undefined;
  const isMarker = snapped?.snapped && snapped.kind != null && !(snapped.kind === 'center' && snapped.label === 'Face Center');
  state.toggleBodyPick(pickedBodyId, additive, pivotPoint, {
    face: sourceFace,
    edge: !sourceFace ? sourceEdge : null,
    hit: pivotPoint ?? null,
    snapKind: isMarker && snapped?.kind ? snapped.kind : 'free',
  });

  if (sourceFace) {
    const ax = Math.abs(sourceFace.normal[0]);
    const ay = Math.abs(sourceFace.normal[1]);
    const az = Math.abs(sourceFace.normal[2]);
    if (ax >= ay && ax >= az && ax > 0.7) state.setActiveAxis('tx');
    else if (ay >= ax && ay >= az && ay > 0.7) state.setActiveAxis('ty');
    else if (az > 0.7) state.setActiveAxis('tz');
  }
  return true;
}

export const moveGesture: ToolGesture = {
  claimPointerDown,
  claimPointerMove,
  fallbackPointerDown,
  pointerUp(_event, host) {
    const wasDragging = activeDrag != null;
    activeDrag = null;
    const state = useMoveStore.getState();
    if (wasDragging && state.activeEdit) {
      state.setActiveEdit({ ...state.activeEdit, dragging: false });
      state.bumpDragSeq();
      requestDragFocus('move-active');
    }
    state.setSnapIndicator(null);
    state.setDragBadge(null);
    host.moveGizmo?.setHot(null);
    host.setCursor('');
  },
};
