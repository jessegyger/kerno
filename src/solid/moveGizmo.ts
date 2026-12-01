/**
 * 3D workbench Move triad gizmo (ported from workbench/index.html).
 *
 * Features:
 * - 3 flat white->blue axis arrows with black outline rims (billboarded around each axis)
 * - Center white->blue sphere/disk with black rim for view-plane free move
 * - 3 rotation arcs (±30° rounded-cap idle arc -> full 360° blue ring on hover/drag)
 *   with stationary 90° quadrant ticks and sphere handle beads
 * - Constant screen-pixel sizing via worldUnitsPerPixel
 * - Zero per-frame geometry churn (toggles pre-built full ring vs idle arc)
 * - Screen-space hit-testing so arrows, beads, and visible arcs never lose to faces behind them
 */
import * as THREE from 'three';
import { worldUnitsPerPixel } from '../viewport/planes';

export const CAD_ARROW_FILL = '#ffffff';
export const CAD_ARROW_HOT = '#3b82f6';
export const CAD_ARROW_STROKE = '#121418';
const RING_IDLE = '#e8ecf2';
const RING_ACTIVE = '#3b82f6';
const TICK_COLOR = '#ffffff';
const RING_STROKE = '#121418';

const RING_RADIUS = 1.18;
const RING_REST_ANGLE: [number, number, number] = [Math.PI / 2, -Math.PI / 2, 0];
const ARC_RAD_IDLE = (60 * Math.PI) / 180;
const RING_TUBE_STROKE = 0.02;
const RING_TUBE_FILL = 0.014;
const FLAT_ARROW_GRAB_RADIUS_PX = 20;

export type MoveHitPart =
  | { kind: 'translate'; axis: 0 | 1 | 2 }
  | { kind: 'rotate'; axis: 0 | 1 | 2 }
  | { kind: 'free' };

function offsetPolygon(points: THREE.Vector2[], distance: number): THREE.Vector2[] {
  const count = points.length;
  const out: THREE.Vector2[] = [];
  for (let index = 0; index < count; index += 1) {
    const prev = points[(index - 1 + count) % count];
    const curr = points[index];
    const next = points[(index + 1) % count];
    const e1 = curr.clone().sub(prev);
    const e2 = next.clone().sub(curr);
    if (e1.lengthSq() < 1e-12 || e2.lengthSq() < 1e-12) {
      out.push(curr.clone());
      continue;
    }
    e1.normalize();
    e2.normalize();
    // Outward normal for CW inner arrow points: (-e.y, e.x)
    const n1 = new THREE.Vector2(-e1.y, e1.x);
    const n2 = new THREE.Vector2(-e2.y, e2.x);
    const miter = n1.clone().add(n2);
    if (miter.lengthSq() < 1e-10) {
      out.push(curr.clone().addScaledVector(n1, distance));
      continue;
    }
    miter.normalize();
    const cos = Math.max(0.2, Math.min(1, n1.dot(miter)));
    out.push(curr.clone().addScaledVector(miter, distance / cos));
  }
  return out;
}

function shapeFromPoints(points: THREE.Vector2[]): THREE.Shape {
  const shape = new THREE.Shape();
  shape.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i += 1) shape.lineTo(points[i].x, points[i].y);
  shape.closePath();
  return shape;
}

function flatArrowGeometries() {
  const half = 0.034;
  const head = 0.125;
  const shaftTop = 0.44;
  const tip = 0.78;
  const base = 0.16;
  const inner = [
    new THREE.Vector2(-half, base),
    new THREE.Vector2(-half, shaftTop),
    new THREE.Vector2(-head, shaftTop),
    new THREE.Vector2(0, tip),
    new THREE.Vector2(head, shaftTop),
    new THREE.Vector2(half, shaftTop),
    new THREE.Vector2(half, base),
  ];
  const outer = offsetPolygon(inner, 0.024);
  return {
    fill: new THREE.ShapeGeometry(shapeFromPoints(inner)),
    stroke: new THREE.ShapeGeometry(shapeFromPoints(outer)),
  };
}

function axisQuaternion(axis: [number, number, number]): THREE.Quaternion {
  return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...axis));
}

function ringAxisQuaternion(axisIndex: 0 | 1 | 2): THREE.Quaternion {
  const normal =
    axisIndex === 0
      ? new THREE.Vector3(1, 0, 0)
      : axisIndex === 1
        ? new THREE.Vector3(0, 1, 0)
        : new THREE.Vector3(0, 0, 1);
  return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
}

function projectPointToScreen(point: THREE.Vector3, camera: THREE.Camera, rect: DOMRect): THREE.Vector2 {
  const ndc = point.clone().project(camera);
  return new THREE.Vector2(
    rect.left + ((ndc.x + 1) / 2) * rect.width,
    rect.top + ((1 - ndc.y) / 2) * rect.height,
  );
}

function pointerToSegmentPx(
  clientX: number,
  clientY: number,
  from: THREE.Vector2,
  to: THREE.Vector2,
): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthSq = dx * dx + dy * dy;
  const px = clientX - from.x;
  const py = clientY - from.y;
  const t = lengthSq < 1e-6 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSq));
  return Math.hypot(px - dx * t, py - dy * t);
}

export interface MoveGizmoOptions {
  /** Configures the gizmo for 2D in-plane motion on `(u, v, normal)`. */
  planeAxes?: {
    u: THREE.Vector3;
    v: THREE.Vector3;
    normal: THREE.Vector3;
  };
  /** A round hole does not spin. Hide the rotation ring. */
  spin?: boolean;
}

export interface MoveGizmoHandle {
  group: THREE.Group;
  origin: THREE.Vector3;
  pose: (camera: THREE.Camera, viewHeight: number) => void;
  setHot: (hit: MoveHitPart | null) => void;
  setAnglesDeg: (rxDeg: number, ryDeg: number, rzDeg: number) => void;
  setRingAngleDeg: (axis: 0 | 1 | 2, angleDeg: number) => void;
  getRingAngleDeg: (axis: 0 | 1 | 2) => number;
  setOrigin: (origin: [number, number, number]) => void;
  setPlaneAxes: (axes: { u: THREE.Vector3; v: THREE.Vector3; normal: THREE.Vector3 }) => void;
  /** Show or hide one translation arrow without touching the rings. */
  setTranslateAxisVisible: (axis: 0 | 1 | 2, visible: boolean) => void;
  hitTest: (clientX: number, clientY: number, camera: THREE.Camera, dom: HTMLElement) => MoveHitPart | null;
  dispose: () => void;
}

export function createMoveGizmo(
  initialOrigin: [number, number, number],
  options?: MoveGizmoOptions,
): MoveGizmoHandle {
  const group = new THREE.Group();
  group.userData = { cadGizmo: 'moveGizmo', moveGizmo: true };
  const origin = new THREE.Vector3(...initialOrigin);
  group.position.copy(origin);

  const disposableGeoms: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];

  const arrowGeom = flatArrowGeometries();
  disposableGeoms.push(arrowGeom.fill, arrowGeom.stroke);

  // Center sphere handle (0.09 + 0.024 rim, matching workbench/index.html)
  const diskGroup = new THREE.Group();
  const diskRimGeom = new THREE.SphereGeometry(0.09 + 0.024, 24, 24);
  const diskFillGeom = new THREE.SphereGeometry(0.09, 24, 24);
  const diskRimMat = new THREE.MeshBasicMaterial({
    color: CAD_ARROW_STROKE,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const diskFillMat = new THREE.MeshBasicMaterial({
    color: CAD_ARROW_FILL,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  disposableGeoms.push(diskRimGeom, diskFillGeom);
  disposableMats.push(diskRimMat, diskFillMat);

  const diskRim = new THREE.Mesh(diskRimGeom, diskRimMat);
  diskRim.renderOrder = 243;
  const diskFill = new THREE.Mesh(diskFillGeom, diskFillMat);
  diskFill.renderOrder = 244;
  diskGroup.add(diskRim, diskFill);
  group.add(diskGroup);

  // 3 Axis Arrows
  const axes: [number, number, number][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  const arrowEntries: {
    axisIndex: 0 | 1 | 2;
    root: THREE.Group;
    twist: THREE.Group;
    fillMat: THREE.MeshBasicMaterial;
  }[] = [];

  for (let i = 0; i < 3; i += 1) {
    const axisIndex = i as 0 | 1 | 2;
    const root = new THREE.Group();
    root.quaternion.copy(axisQuaternion(axes[i]));
    const twist = new THREE.Group();
    const strokeMat = new THREE.MeshBasicMaterial({
      color: CAD_ARROW_STROKE,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    const fillMat = new THREE.MeshBasicMaterial({
      color: CAD_ARROW_FILL,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    });
    disposableMats.push(strokeMat, fillMat);

    const strokeMesh = new THREE.Mesh(arrowGeom.stroke, strokeMat);
    strokeMesh.position.set(0, 0, -0.003);
    strokeMesh.renderOrder = 245;
    const fillMesh = new THREE.Mesh(arrowGeom.fill, fillMat);
    fillMesh.position.set(0, 0, 0.003);
    fillMesh.renderOrder = 246;
    twist.add(strokeMesh, fillMesh);
    root.add(twist);
    group.add(root);
    arrowEntries.push({ axisIndex, root, twist, fillMat });
  }

  // Shared pre-built rotation ring geometries (zero per-frame allocations)
  const fullStrokeGeom = new THREE.TorusGeometry(RING_RADIUS, RING_TUBE_STROKE, 8, 64, Math.PI * 2);
  const fullFillGeom = new THREE.TorusGeometry(RING_RADIUS, RING_TUBE_FILL, 8, 64, Math.PI * 2);
  const idleStrokeGeom = new THREE.TorusGeometry(RING_RADIUS, RING_TUBE_STROKE, 8, 24, ARC_RAD_IDLE);
  const idleFillGeom = new THREE.TorusGeometry(RING_RADIUS, RING_TUBE_FILL, 8, 24, ARC_RAD_IDLE);
  const capStrokeGeom = new THREE.SphereGeometry(RING_TUBE_STROKE, 8, 8);
  const capFillGeom = new THREE.SphereGeometry(RING_TUBE_FILL, 8, 8);
  const beadRimGeom = new THREE.SphereGeometry(0.09 + 0.024, 16, 16);
  const beadFillGeom = new THREE.SphereGeometry(0.09, 16, 16);
  const tickStrokeGeom = new THREE.BoxGeometry(0.12, 0.034, 0.01);
  const tickFillGeom = new THREE.BoxGeometry(0.1, 0.018, 0.01);
  disposableGeoms.push(
    fullStrokeGeom,
    fullFillGeom,
    idleStrokeGeom,
    idleFillGeom,
    capStrokeGeom,
    capFillGeom,
    beadRimGeom,
    beadFillGeom,
    tickStrokeGeom,
    tickFillGeom,
  );

  const ringStrokeMat = new THREE.MeshBasicMaterial({
    color: RING_STROKE,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const idleFillMat = new THREE.MeshBasicMaterial({
    color: RING_IDLE,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const activeFillMat = new THREE.MeshBasicMaterial({
    color: RING_ACTIVE,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const tickFillMat = new THREE.MeshBasicMaterial({
    color: TICK_COLOR,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const beadRimMat = new THREE.MeshBasicMaterial({
    color: CAD_ARROW_STROKE,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  disposableMats.push(ringStrokeMat, idleFillMat, activeFillMat, tickFillMat, beadRimMat);

  const ringEntries: {
    axisIndex: 0 | 1 | 2;
    ringRoot: THREE.Group;
    idleArcGroup: THREE.Group;
    fullStrokeMesh: THREE.Mesh;
    fullFillMesh: THREE.Mesh;
    ticksGroup: THREE.Group;
    beadGroup: THREE.Group;
    beadFillMat: THREE.MeshBasicMaterial;
    angleDeg: number;
    hot: boolean;
  }[] = [];

  const halfArc = ARC_RAD_IDLE / 2;

  for (let i = 0; i < 3; i += 1) {
    const axisIndex = i as 0 | 1 | 2;
    const restAngle = RING_REST_ANGLE[axisIndex];
    const ringRoot = new THREE.Group();
    ringRoot.quaternion.copy(ringAxisQuaternion(axisIndex));

    // Completed 360° full ring when hovered or dragged
    const fullStrokeMesh = new THREE.Mesh(fullStrokeGeom, ringStrokeMat);
    fullStrokeMesh.renderOrder = 241;
    fullStrokeMesh.visible = false;
    const fullFillMesh = new THREE.Mesh(fullFillGeom, activeFillMat);
    fullFillMesh.renderOrder = 242;
    fullFillMesh.visible = false;
    ringRoot.add(fullStrokeMesh, fullFillMesh);

    // Idle 60° arc with rounded sphere end caps
    const idleArcGroup = new THREE.Group();
    idleArcGroup.rotation.z = restAngle;
    const idleStrokeMesh = new THREE.Mesh(idleStrokeGeom, ringStrokeMat);
    idleStrokeMesh.rotation.z = -halfArc;
    idleStrokeMesh.renderOrder = 241;
    const idleFillMesh = new THREE.Mesh(idleFillGeom, idleFillMat);
    idleFillMesh.rotation.z = -halfArc;
    idleFillMesh.renderOrder = 242;
    idleArcGroup.add(idleStrokeMesh, idleFillMesh);

    for (const ang of [-halfArc, halfArc]) {
      const capX = Math.cos(ang) * RING_RADIUS;
      const capY = Math.sin(ang) * RING_RADIUS;
      const capStroke = new THREE.Mesh(capStrokeGeom, ringStrokeMat);
      capStroke.position.set(capX, capY, 0);
      capStroke.renderOrder = 241;
      const capFill = new THREE.Mesh(capFillGeom, idleFillMat);
      capFill.position.set(capX, capY, 0);
      capFill.renderOrder = 242;
      idleArcGroup.add(capStroke, capFill);
    }
    ringRoot.add(idleArcGroup);

    // 4 stationary quadrant 90° ticks shown on hover/drag
    const ticksGroup = new THREE.Group();
    ticksGroup.visible = false;
    for (let k = 0; k < 4; k += 1) {
      const tickAng = restAngle + (k * Math.PI) / 2;
      const tickNode = new THREE.Group();
      tickNode.position.set(Math.cos(tickAng) * RING_RADIUS, Math.sin(tickAng) * RING_RADIUS, 0);
      tickNode.rotation.set(0, 0, tickAng);

      const strokeBox = new THREE.Mesh(tickStrokeGeom, ringStrokeMat);
      strokeBox.position.set(0, 0, -0.002);
      strokeBox.renderOrder = 243;
      const fillBox = new THREE.Mesh(tickFillGeom, tickFillMat);
      fillBox.renderOrder = 244;
      tickNode.add(strokeBox, fillBox);
      ticksGroup.add(tickNode);
    }
    ringRoot.add(ticksGroup);

    // Grab bead
    const beadFillMat = new THREE.MeshBasicMaterial({
      color: CAD_ARROW_FILL,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    disposableMats.push(beadFillMat);
    const beadGroup = new THREE.Group();
    beadGroup.position.set(Math.cos(restAngle) * RING_RADIUS, Math.sin(restAngle) * RING_RADIUS, 0);
    const beadRim = new THREE.Mesh(beadRimGeom, beadRimMat);
    beadRim.renderOrder = 243;
    const beadFill = new THREE.Mesh(beadFillGeom, beadFillMat);
    beadFill.renderOrder = 244;
    beadGroup.add(beadRim, beadFill);
    ringRoot.add(beadGroup);

    group.add(ringRoot);
    ringEntries.push({
      axisIndex,
      ringRoot,
      idleArcGroup,
      fullStrokeMesh,
      fullFillMesh,
      ticksGroup,
      beadGroup,
      beadFillMat,
      angleDeg: 0,
      hot: false,
    });
  }

  const syncRingPose = (entry: (typeof ringEntries)[number]) => {
    const rad = RING_REST_ANGLE[entry.axisIndex] + (entry.angleDeg * Math.PI) / 180;
    entry.beadGroup.position.set(Math.cos(rad) * RING_RADIUS, Math.sin(rad) * RING_RADIUS, 0);
    if (!entry.hot) {
      entry.idleArcGroup.rotation.z = rad;
    }
  };

  const setRingHot = (entry: (typeof ringEntries)[number], active: boolean) => {
    entry.hot = active;
    entry.idleArcGroup.visible = !active;
    entry.fullStrokeMesh.visible = active;
    entry.fullFillMesh.visible = active;
    entry.ticksGroup.visible = active;
    entry.beadFillMat.color.set(active ? CAD_ARROW_HOT : CAD_ARROW_FILL);
    entry.beadGroup.scale.setScalar(active ? 1.15 : 1);
    if (!active) {
      const rad = RING_REST_ANGLE[entry.axisIndex] + (entry.angleDeg * Math.PI) / 180;
      entry.idleArcGroup.rotation.z = rad;
    }
  };

  const _camLocal = new THREE.Vector3();
  const pose = (camera: THREE.Camera, viewHeight: number) => {
    const distance = Math.max(camera.position.distanceTo(origin), 1);
    const wpp = worldUnitsPerPixel(camera, viewHeight, distance);
    const scale = wpp * 96;
    group.position.copy(origin);
    group.scale.setScalar(scale);

    // Billboard each axis arrow around its own shaft toward camera
    for (const entry of arrowEntries) {
      _camLocal.copy(camera.position);
      entry.root.worldToLocal(_camLocal);
      if (_camLocal.x * _camLocal.x + _camLocal.z * _camLocal.z >= 1e-10) {
        entry.twist.rotation.y = Math.atan2(_camLocal.x, _camLocal.z);
      }
    }
  };

  const setHot = (hit: MoveHitPart | null) => {
    const freeHot = hit?.kind === 'free';
    diskFillMat.color.set(freeHot ? CAD_ARROW_HOT : CAD_ARROW_FILL);
    diskGroup.scale.setScalar(freeHot ? 1.14 : 1);

    for (const entry of arrowEntries) {
      const isHot = hit?.kind === 'translate' && hit.axis === entry.axisIndex;
      entry.fillMat.color.set(isHot ? CAD_ARROW_HOT : CAD_ARROW_FILL);
      entry.root.scale.setScalar(isHot ? 1.08 : 1);
    }

    for (const entry of ringEntries) {
      const isHot = hit?.kind === 'rotate' && hit.axis === entry.axisIndex;
      if (isHot !== entry.hot) {
        setRingHot(entry, isHot);
      }
    }
  };

  const setAnglesDeg = (rxDeg: number, ryDeg: number, rzDeg: number) => {
    const vals = [rxDeg, ryDeg, rzDeg];
    for (const entry of ringEntries) {
      if (entry.hot) continue;
      const next = vals[entry.axisIndex];
      if (Math.abs(next - entry.angleDeg) > 1e-6) {
        entry.angleDeg = next;
        syncRingPose(entry);
      }
    }
  };

  const setRingAngleDeg = (axis: 0 | 1 | 2, angleDeg: number) => {
    const entry = ringEntries[axis];
    if (!entry) return;
    if (Math.abs(angleDeg - entry.angleDeg) > 1e-6) {
      entry.angleDeg = angleDeg;
      syncRingPose(entry);
    }
  };

  const getRingAngleDeg = (axis: 0 | 1 | 2): number => ringEntries[axis]?.angleDeg ?? 0;

  const setOrigin = (next: [number, number, number]) => {
    origin.set(next[0], next[1], next[2]);
    group.position.copy(origin);
  };

  const setPlaneAxes = (planeAxes: { u: THREE.Vector3; v: THREE.Vector3; normal: THREE.Vector3 }) => {    const u = planeAxes.u.clone().normalize();
    const v = planeAxes.v.clone().normalize();
    const n = planeAxes.normal.clone().normalize();
    const yUp = new THREE.Vector3(0, 1, 0);

    arrowEntries[0].root.visible = true;
    arrowEntries[0].root.quaternion.setFromUnitVectors(yUp, u);
    arrowEntries[1].root.visible = true;
    arrowEntries[1].root.quaternion.setFromUnitVectors(yUp, v);
    arrowEntries[2].root.visible = false;

    ringEntries[0].ringRoot.visible = false;
    ringEntries[1].ringRoot.visible = false;
    ringEntries[2].ringRoot.visible = options?.spin !== false;
    const basis = new THREE.Matrix4().makeBasis(u, v, n);
    ringEntries[2].ringRoot.quaternion.setFromRotationMatrix(basis);
  };

  if (options?.planeAxes) {
    setPlaneAxes(options.planeAxes);
  }

  const hitTest = (
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
  ): MoveHitPart | null => {
    const rect = dom.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    group.updateMatrixWorld(true);

    // 1. Center free-move bead
    const originPx = projectPointToScreen(group.getWorldPosition(new THREE.Vector3()), camera, rect);
    if (Math.hypot(clientX - originPx.x, clientY - originPx.y) <= 16) {
      return { kind: 'free' };
    }

    // 2. Closest arrow shaft/head vs rotation handle bead
    const arrowSamples = [
      new THREE.Vector3(0, 0.16, 0),
      new THREE.Vector3(0, 0.44, 0),
      new THREE.Vector3(0, 0.78, 0),
      new THREE.Vector3(-0.125, 0.44, 0),
      new THREE.Vector3(0.125, 0.44, 0),
    ];
    let bestArrow: { axis: 0 | 1 | 2; dist: number } | null = null;
    for (const entry of arrowEntries) {
      if (!entry.root.visible) continue;
      let minDist = Infinity;
      for (const local of arrowSamples) {
        const world = entry.twist.localToWorld(local.clone());
        const px = projectPointToScreen(world, camera, rect);
        minDist = Math.min(minDist, Math.hypot(clientX - px.x, clientY - px.y));
      }
      const fromPx = projectPointToScreen(entry.root.localToWorld(new THREE.Vector3(0, 0.16, 0)), camera, rect);
      const toPx = projectPointToScreen(entry.root.localToWorld(new THREE.Vector3(0, 0.78, 0)), camera, rect);
      minDist = Math.min(minDist, pointerToSegmentPx(clientX, clientY, fromPx, toPx));
      if (minDist <= FLAT_ARROW_GRAB_RADIUS_PX && (!bestArrow || minDist < bestArrow.dist)) {
        bestArrow = { axis: entry.axisIndex, dist: minDist };
      }
    }

    let bestBead: { axis: 0 | 1 | 2; dist: number } | null = null;
    for (const entry of ringEntries) {
      if (!entry.ringRoot.visible) continue;
      const beadWorld = entry.beadGroup.getWorldPosition(new THREE.Vector3());
      const beadPx = projectPointToScreen(beadWorld, camera, rect);
      const dist = Math.hypot(clientX - beadPx.x, clientY - beadPx.y);
      if (dist <= 22 && (!bestBead || dist < bestBead.dist)) {
        bestBead = { axis: entry.axisIndex, dist };
      }
    }

    if (bestBead && (!bestArrow || bestBead.dist <= bestArrow.dist + 3)) {
      return { kind: 'rotate', axis: bestBead.axis };
    }
    if (bestArrow) return { kind: 'translate', axis: bestArrow.axis };

    // 3. Visible rotation arc/ring segment hit test
    let bestRing: { axis: 0 | 1 | 2; dist: number } | null = null;
    for (const entry of ringEntries) {
      if (!entry.ringRoot.visible) continue;
      const restAngle = RING_REST_ANGLE[entry.axisIndex] + (entry.angleDeg * Math.PI) / 180;
      const sweep = entry.hot ? Math.PI * 2 : ARC_RAD_IDLE;
      const start = entry.hot ? 0 : restAngle - halfArc;
      const segs = entry.hot ? 48 : 14;
      let minDist = Infinity;
      let prevPx: THREE.Vector2 | null = null;
      for (let s = 0; s <= segs; s += 1) {
        const a = start + (s / segs) * sweep;
        const world = entry.ringRoot.localToWorld(
          new THREE.Vector3(Math.cos(a) * RING_RADIUS, Math.sin(a) * RING_RADIUS, 0),
        );
        const px = projectPointToScreen(world, camera, rect);
        if (prevPx) {
          minDist = Math.min(minDist, pointerToSegmentPx(clientX, clientY, prevPx, px));
        }
        prevPx = px;
      }
      if (minDist <= 14 && (!bestRing || minDist < bestRing.dist)) {
        bestRing = { axis: entry.axisIndex, dist: minDist };
      }
    }
    if (bestRing) return { kind: 'rotate', axis: bestRing.axis };

    return null;
  };

  const dispose = () => {
    for (const g of disposableGeoms) g.dispose();
    for (const m of disposableMats) m.dispose();
  };

  /** A bed-only rig hides the vertical arrow but keeps all three rotation rings. */
  const setTranslateAxisVisible = (axis: 0 | 1 | 2, visible: boolean) => {
    const entry = arrowEntries[axis];
    if (entry) entry.root.visible = visible;
  };

  return {
    group,
    origin,
    pose,
    setHot,
    setAnglesDeg,
    setRingAngleDeg,
    getRingAngleDeg,
    setOrigin,
    setPlaneAxes,
    setTranslateAxisVisible,
    hitTest,
    dispose,
  };
}
