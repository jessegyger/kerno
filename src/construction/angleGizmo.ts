import * as THREE from 'three';
import { CAD_ARROW_FILL, CAD_ARROW_HOT, CAD_ARROW_STROKE } from '../solid/moveGizmo';
import { worldUnitsPerPixel } from '../viewport/planes';

const RING_IDLE = '#e8ecf2';
const RING_ACTIVE = '#3b82f6';
const TICK_COLOR = '#ffffff';
const RING_STROKE = '#121418';

const RING_RADIUS = 1.18;
const ARC_RAD_IDLE = (60 * Math.PI) / 180;
const RING_TUBE_STROKE = 0.02;
const RING_TUBE_FILL = 0.014;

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

export type AngleGizmoHitPart = 'ball1' | 'ball2' | 'ring';

export interface AngleGizmoHandle {
  group: THREE.Group;
  origin: THREE.Vector3;
  u: THREE.Vector3;
  v: THREE.Vector3;
  normal: THREE.Vector3;
  setFrame: (origin: [number, number, number], u: [number, number, number], v: [number, number, number], normal: [number, number, number]) => void;
  setAngleDeg: (angleDeg: number) => void;
  setSecondAngleDeg: (angleDeg: number | null) => void;
  setHot: (hot: boolean) => void;
  setHotBall: (part: AngleGizmoHitPart | null) => void;
  pose: (camera: THREE.Camera, viewHeight: number) => void;
  hitTest: (clientX: number, clientY: number, camera: THREE.Camera, dom: HTMLElement) => boolean;
  hitTestBall: (
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    extraRadiusPx?: number,
  ) => AngleGizmoHitPart | null;
  dispose: () => void;
}

export function createAngleGizmo(): AngleGizmoHandle {
  const group = new THREE.Group();
  group.userData = { cadGizmo: 'angleGizmo' };

  const origin = new THREE.Vector3();
  const u = new THREE.Vector3(1, 0, 0);
  const v = new THREE.Vector3(0, 1, 0);
  const normal = new THREE.Vector3(0, 0, 1);

  const ringRoot = new THREE.Group();
  group.add(ringRoot);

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

  const ringStrokeMat = new THREE.MeshBasicMaterial({
    color: RING_STROKE,
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const idleFillMat = new THREE.MeshBasicMaterial({
    color: RING_IDLE,
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const activeFillMat = new THREE.MeshBasicMaterial({
    color: RING_ACTIVE,
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const tickFillMat = new THREE.MeshBasicMaterial({
    color: TICK_COLOR,
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const beadRimMat = new THREE.MeshBasicMaterial({
    color: CAD_ARROW_STROKE,
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const beadFillMat = new THREE.MeshBasicMaterial({
    color: CAD_ARROW_FILL,
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const bead2FillMat = new THREE.MeshBasicMaterial({
    color: '#fbbf24',
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });

  const fullStrokeMesh = new THREE.Mesh(fullStrokeGeom, ringStrokeMat);
  fullStrokeMesh.renderOrder = 241;
  fullStrokeMesh.visible = false;
  const fullFillMesh = new THREE.Mesh(fullFillGeom, activeFillMat);
  fullFillMesh.renderOrder = 242;
  fullFillMesh.visible = false;
  ringRoot.add(fullStrokeMesh, fullFillMesh);

  const halfArc = ARC_RAD_IDLE / 2;
  const idleArcGroup = new THREE.Group();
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

  const ticksGroup = new THREE.Group();
  ticksGroup.visible = false;
  for (let k = 0; k < 4; k += 1) {
    const tickAng = (k * Math.PI) / 2;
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

  const beadGroup = new THREE.Group();
  beadGroup.position.set(RING_RADIUS, 0, 0);
  const beadRim = new THREE.Mesh(beadRimGeom, beadRimMat);
  beadRim.renderOrder = 243;
  const beadFill = new THREE.Mesh(beadFillGeom, beadFillMat);
  beadFill.renderOrder = 244;
  beadGroup.add(beadRim, beadFill);
  ringRoot.add(beadGroup);

  const bead2Group = new THREE.Group();
  bead2Group.position.set(RING_RADIUS, 0, 0);
  bead2Group.visible = false;
  const bead2Rim = new THREE.Mesh(beadRimGeom, beadRimMat);
  bead2Rim.renderOrder = 243;
  const bead2Fill = new THREE.Mesh(beadFillGeom, bead2FillMat);
  bead2Fill.renderOrder = 244;
  bead2Group.add(bead2Rim, bead2Fill);
  ringRoot.add(bead2Group);

  let angleDeg = 0;
  let secondAngleDeg: number | null = null;
  let hot = false;
  let hotBall: AngleGizmoHitPart | null = null;

  const syncVisuals = () => {
    const rad = (angleDeg * Math.PI) / 180;
    beadGroup.position.set(Math.cos(rad) * RING_RADIUS, Math.sin(rad) * RING_RADIUS, 0);
    if (secondAngleDeg !== null) {
      const rad2 = (-secondAngleDeg * Math.PI) / 180;
      bead2Group.position.set(Math.cos(rad2) * RING_RADIUS, Math.sin(rad2) * RING_RADIUS, 0);
      bead2Group.visible = true;
    } else {
      bead2Group.visible = false;
    }
    const showFullRing = hot || secondAngleDeg !== null;
    idleArcGroup.visible = !showFullRing;
    fullStrokeMesh.visible = showFullRing;
    fullFillMesh.visible = showFullRing;
    fullFillMesh.material = hot ? activeFillMat : idleFillMat;
    ticksGroup.visible = hot;
    if (!showFullRing) {
      idleArcGroup.rotation.z = rad;
    }
    const ball1Hot = hot && (hotBall === null || hotBall === 'ball1' || hotBall === 'ring');
    const ball2Hot = hot && hotBall === 'ball2';
    beadFillMat.color.set(ball1Hot ? CAD_ARROW_HOT : CAD_ARROW_FILL);
    beadGroup.scale.setScalar(ball1Hot ? 1.15 : 1);
    bead2FillMat.color.set(ball2Hot ? CAD_ARROW_HOT : '#fbbf24');
    bead2Group.scale.setScalar(ball2Hot ? 1.15 : 1);
  };

  const setFrame = (
    nextOrigin: [number, number, number],
    nextU: [number, number, number],
    nextV: [number, number, number],
    nextNormal: [number, number, number],
  ) => {
    origin.set(nextOrigin[0], nextOrigin[1], nextOrigin[2]);
    u.set(nextU[0], nextU[1], nextU[2]).normalize();
    v.set(nextV[0], nextV[1], nextV[2]).normalize();
    normal.set(nextNormal[0], nextNormal[1], nextNormal[2]).normalize();
    group.position.copy(origin);
    const basis = new THREE.Matrix4().makeBasis(u, v, normal);
    ringRoot.quaternion.setFromRotationMatrix(basis);
  };

  const setAngleDeg = (nextAngleDeg: number) => {
    if (Math.abs(nextAngleDeg - angleDeg) > 1e-6) {
      angleDeg = nextAngleDeg;
      syncVisuals();
    }
  };

  const setSecondAngleDeg = (nextSecondAngleDeg: number | null) => {
    if (
      (nextSecondAngleDeg === null) !== (secondAngleDeg === null) ||
      (nextSecondAngleDeg !== null && secondAngleDeg !== null && Math.abs(nextSecondAngleDeg - secondAngleDeg) > 1e-6)
    ) {
      secondAngleDeg = nextSecondAngleDeg;
      syncVisuals();
    }
  };

  const setHot = (active: boolean) => {
    if (hot === active && (active || hotBall === null)) return;
    hot = active;
    if (!active) hotBall = null;
    syncVisuals();
  };

  const setHotBall = (part: AngleGizmoHitPart | null) => {
    const nextHot = part !== null;
    if (hot === nextHot && hotBall === part) return;
    hot = nextHot;
    hotBall = part;
    syncVisuals();
  };

  const pose = (camera: THREE.Camera, viewHeight: number) => {
    const distance = Math.max(camera.position.distanceTo(origin), 1);
    const wpp = worldUnitsPerPixel(camera, viewHeight, distance);
    const scale = wpp * 92;
    group.position.copy(origin);
    group.scale.setScalar(scale);
  };

  const hitTestBall = (
    clientX: number,
    clientY: number,
    camera: THREE.Camera,
    dom: HTMLElement,
    extraRadiusPx = 0,
  ): AngleGizmoHitPart | null => {
    const rect = dom.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    group.updateMatrixWorld(true);

    const beadWorld = beadGroup.getWorldPosition(new THREE.Vector3());
    const beadPx = projectPointToScreen(beadWorld, camera, rect);
    const dist1 = Math.hypot(clientX - beadPx.x, clientY - beadPx.y);

    let dist2 = Infinity;
    if (secondAngleDeg !== null) {
      const bead2World = bead2Group.getWorldPosition(new THREE.Vector3());
      const bead2Px = projectPointToScreen(bead2World, camera, rect);
      dist2 = Math.hypot(clientX - bead2Px.x, clientY - bead2Px.y);
    }

    const ballRadius = 22 + extraRadiusPx;
    if (dist1 <= ballRadius && dist1 <= dist2) return 'ball1';
    if (dist2 <= ballRadius) return 'ball2';

    const showFullRing = hot || secondAngleDeg !== null;
    const restAngle = (angleDeg * Math.PI) / 180;
    const sweep = showFullRing ? Math.PI * 2 : ARC_RAD_IDLE;
    const start = showFullRing ? 0 : restAngle - halfArc;
    const segs = showFullRing ? 48 : 14;
    let minDist = Infinity;
    let prevPx: THREE.Vector2 | null = null;
    for (let s = 0; s <= segs; s += 1) {
      const a = start + (s / segs) * sweep;
      const world = ringRoot.localToWorld(
        new THREE.Vector3(Math.cos(a) * RING_RADIUS, Math.sin(a) * RING_RADIUS, 0),
      );
      const px = projectPointToScreen(world, camera, rect);
      if (prevPx) {
        minDist = Math.min(minDist, pointerToSegmentPx(clientX, clientY, prevPx, px));
      }
      prevPx = px;
    }
    return minDist <= 14 + extraRadiusPx ? 'ring' : null;
  };

  const hitTest = (clientX: number, clientY: number, camera: THREE.Camera, dom: HTMLElement): boolean =>
    hitTestBall(clientX, clientY, camera, dom) !== null;

  const dispose = () => {
    fullStrokeGeom.dispose();
    fullFillGeom.dispose();
    idleStrokeGeom.dispose();
    idleFillGeom.dispose();
    capStrokeGeom.dispose();
    capFillGeom.dispose();
    beadRimGeom.dispose();
    beadFillGeom.dispose();
    tickStrokeGeom.dispose();
    tickFillGeom.dispose();
    ringStrokeMat.dispose();
    idleFillMat.dispose();
    activeFillMat.dispose();
    tickFillMat.dispose();
    beadRimMat.dispose();
    beadFillMat.dispose();
    bead2FillMat.dispose();
  };

  return {
    group,
    origin,
    u,
    v,
    normal,
    setFrame,
    setAngleDeg,
    setSecondAngleDeg,
    setHot,
    setHotBall,
    pose,
    hitTest,
    hitTestBall,
    dispose,
  };
}
