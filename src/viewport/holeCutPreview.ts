import * as THREE from 'three';
import { drillPointHeight } from '../solid/holePresets';

/**
 * Instant (0 ms, 60 FPS) realistic hole preview for Kerno CAD.
 *
 * - Normal mode (opaque solid, offset === 0): uses Kerno's stencil aperture technique
 *   (`HOLE_STENCIL_BIT = 0x10`) to render a REAL lighting-matched carved 3D cavity
 *   (counterbore wall + shoulder, countersink cone, main bore, flat or drill-point bottom)
 *   straight into the solid face — ZERO red plug, ZERO disappear-on-drag, ZERO B-Rep lag!
 * - X-Ray / blind depth drag / offset mode: renders a crisp see-through cyan blueprint
 *   sleeve, rings, axis line, drill-point cone, and amber face-to-start leader line.
 */
export const HOLE_PREVIEW_FILL = '#38bdf8';
export const HOLE_PREVIEW_LINE = '#7dd3fc';
export const HOLE_PREVIEW_OFFSET_LINE = '#f5c451';
export const HOLE_STENCIL_BIT = 0x10;

export interface HoleCutPreview {
  origin: [number, number, number];
  /** Points into the material. */
  inward: [number, number, number];
  radius: number;
  depth: number;
  /** Optional inward start offset from `origin` (mm). */
  offset?: number;
  /** True when the hole cuts all the way through the body (no bottom cap). */
  isThrough?: boolean;
  /** Use see-through X-Ray blueprint style instead of carved shaded cavity. */
  xray?: boolean;
  /** Base color of the host solid so the carved interior matches the part. */
  solidColor?: string;
  counterBoreRadius?: number;
  counterBoreDepth?: number;
  counterSinkRadius?: number;
  /** Included countersink angle, degrees. */
  angle?: number;
  /** Included drill-point angle, degrees. The tip points further along inward. */
  drillPointAngle?: number;
}

function disposeObject(object: THREE.Object3D) {
  object.traverse((node) => {
    const mesh = node as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach((item) => item.dispose());
    else material?.dispose();
  });
}

function makeSleeveMaterial(opacity: number, depthTest: boolean): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: HOLE_PREVIEW_FILL,
    side: THREE.DoubleSide,
    transparent: true,
    opacity,
    depthTest,
    depthWrite: false,
  });
}

function makeLineMaterial(color: string, opacity: number, depthTest: boolean): THREE.LineBasicMaterial {
  return new THREE.LineBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthTest,
    depthWrite: false,
  });
}

function makeCavityMaterial(baseHex: string, darken: number, side: THREE.Side = THREE.BackSide): THREE.MeshStandardMaterial {
  const color = new THREE.Color(baseHex).multiplyScalar(darken);
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.72,
    metalness: 0.06,
    side,
    transparent: false,
    depthTest: false,
    depthWrite: false,
    stencilWrite: true,
    stencilFunc: THREE.EqualStencilFunc,
    stencilFuncMask: HOLE_STENCIL_BIT,
    stencilRef: HOLE_STENCIL_BIT,
    stencilWriteMask: 0,
  });
}

function circleRing(radius: number, segments = 48): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
}

function addRing(
  parent: THREE.Group,
  radius: number,
  y: number,
  color: string,
  opacity: number,
  depthTest: boolean,
  renderOrder: number,
) {
  const line = new THREE.Line(circleRing(radius), makeLineMaterial(color, opacity, depthTest));
  line.position.y = y;
  line.renderOrder = renderOrder;
  line.frustumCulled = false;
  line.raycast = () => null;
  parent.add(line);
}

function addSleeve(
  parent: THREE.Group,
  geometry: THREE.BufferGeometry,
  yCenter: number,
  opacity = 0.14,
  edges = true,
) {
  const mesh = new THREE.Mesh(geometry, makeSleeveMaterial(opacity, true));
  mesh.position.y = yCenter;
  mesh.renderOrder = 14;
  mesh.frustumCulled = false;
  mesh.raycast = () => null;
  parent.add(mesh);

  if (edges) {
    const wire = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry, 35),
      makeLineMaterial(HOLE_PREVIEW_LINE, 0.58, false),
    );
    wire.position.y = yCenter;
    wire.renderOrder = 16;
    wire.frustumCulled = false;
    wire.raycast = () => null;
    parent.add(wire);
  }
}

function buildXraySpot(root: THREE.Group, spec: HoleCutPreview, offset: number, pointHeight: number) {
  // Amber leader line from face to start when hole starts below the face.
  if (offset > 1e-4) {
    const leaderGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, offset, 0),
    ]);
    const leader = new THREE.Line(leaderGeo, makeLineMaterial(HOLE_PREVIEW_OFFSET_LINE, 0.92, false));
    leader.renderOrder = 18;
    leader.frustumCulled = false;
    leader.raycast = () => null;
    root.add(leader);
    addRing(root, Math.max(spec.radius * 0.45, 0.6), 0, HOLE_PREVIEW_OFFSET_LINE, 0.9, false, 18);
  }

  // Center axis line.
  const axisGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, offset, 0),
    new THREE.Vector3(0, offset + spec.depth + pointHeight, 0),
  ]);
  const axis = new THREE.Line(axisGeo, makeLineMaterial(HOLE_PREVIEW_LINE, 0.45, false));
  axis.renderOrder = 15;
  axis.frustumCulled = false;
  axis.raycast = () => null;
  root.add(axis);

  let boreStart = offset;
  if (
    spec.counterBoreRadius &&
    spec.counterBoreRadius > spec.radius &&
    spec.counterBoreDepth &&
    spec.counterBoreDepth > 0
  ) {
    const cbDepth = Math.min(spec.counterBoreDepth, spec.depth);
    const head = new THREE.CylinderGeometry(spec.counterBoreRadius, spec.counterBoreRadius, cbDepth, 40, 1, true);
    addSleeve(root, head, offset + cbDepth / 2, 0.16, false);
    addRing(root, spec.counterBoreRadius, offset, HOLE_PREVIEW_LINE, 0.95, false, 19);
    addRing(root, spec.counterBoreRadius, offset + cbDepth, HOLE_PREVIEW_LINE, 0.72, false, 17);
    addRing(root, spec.radius, offset + cbDepth, HOLE_PREVIEW_LINE, 0.65, false, 17);
    boreStart = offset + cbDepth;
  } else if (
    spec.counterSinkRadius &&
    spec.counterSinkRadius > spec.radius &&
    spec.angle &&
    spec.angle > 0 &&
    spec.angle < 180
  ) {
    const half = (spec.angle * Math.PI) / 360;
    const tan = Math.tan(half);
    const coneHeight = tan > 0 ? (spec.counterSinkRadius - spec.radius) / tan : 0;
    if (coneHeight > 1e-4) {
      const sink = new THREE.CylinderGeometry(spec.radius, spec.counterSinkRadius, coneHeight, 40, 1, true);
      addSleeve(root, sink, offset + coneHeight / 2, 0.16, false);
      addRing(root, spec.counterSinkRadius, offset, HOLE_PREVIEW_LINE, 0.95, false, 19);
      addRing(root, spec.radius, offset + coneHeight, HOLE_PREVIEW_LINE, 0.65, false, 17);
      boreStart = offset + coneHeight;
    }
  } else {
    addRing(root, spec.radius, offset, HOLE_PREVIEW_LINE, 0.95, false, 19);
  }

  const remainingDepth = Math.max(spec.depth - (boreStart - offset), 0);
  if (remainingDepth > 1e-4) {
    const pilot = new THREE.CylinderGeometry(spec.radius, spec.radius, remainingDepth, 40, 1, true);
    addSleeve(root, pilot, boreStart + remainingDepth / 2, 0.13, false);
  }

  addRing(root, spec.radius, offset + spec.depth, HOLE_PREVIEW_LINE, 0.85, false, 18);

  if (pointHeight > 1e-4) {
    const point = new THREE.ConeGeometry(spec.radius, pointHeight, 40, 1, true);
    point.userData.role = 'drill-point';
    addSleeve(root, point, offset + spec.depth + pointHeight / 2, 0.13, true);
  }
}

function buildCarvedSpot(root: THREE.Group, spec: HoleCutPreview, pointHeight: number) {
  const hasCb =
    Boolean(spec.counterBoreRadius && spec.counterBoreRadius > spec.radius && spec.counterBoreDepth && spec.counterBoreDepth > 0);
  const cbDepth = hasCb ? Math.min(spec.counterBoreDepth!, spec.depth) : 0;

  let csConeH = 0;
  if (!hasCb && spec.counterSinkRadius && spec.counterSinkRadius > spec.radius && spec.angle && spec.angle > 0 && spec.angle < 180) {
    const tan = Math.tan((spec.angle * Math.PI) / 360);
    if (tan > 0) csConeH = (spec.counterSinkRadius - spec.radius) / tan;
  }
  const hasCs = csConeH > 1e-4;
  const mouthRadius = hasCb ? spec.counterBoreRadius! : hasCs ? spec.counterSinkRadius! : spec.radius;
  const baseHex = spec.solidColor ?? '#9ea6b2';

  // Pass 1 (130): Mark the hole mouth opening in stencil buffer (respects solid depth occlusion).
  const mouthGeo = new THREE.CircleGeometry(mouthRadius, 48);
  mouthGeo.rotateX(Math.PI / 2);
  const maskMat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    stencilWrite: true,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilFuncMask: HOLE_STENCIL_BIT,
    stencilWriteMask: HOLE_STENCIL_BIT,
    stencilRef: HOLE_STENCIL_BIT,
    stencilFail: THREE.KeepStencilOp,
    stencilZFail: THREE.KeepStencilOp,
    stencilZPass: THREE.ReplaceStencilOp,
  });
  const maskMesh = new THREE.Mesh(mouthGeo, maskMat);
  maskMesh.position.y = -0.01;
  maskMesh.renderOrder = 130;
  maskMesh.frustumCulled = false;
  maskMesh.raycast = () => null;
  root.add(maskMesh);

  // Pass 2 (131): Draw realistic shaded interior cavity in strict back-to-front painter's order.
  let order = 131;
  if (!spec.isThrough) {
    if (pointHeight > 1e-4) {
      const pointGeo = new THREE.ConeGeometry(spec.radius, pointHeight, 48, 1, true);
      pointGeo.userData.role = 'drill-point';
      const pointMesh = new THREE.Mesh(pointGeo, makeCavityMaterial(baseHex, 0.52, THREE.BackSide));
      pointMesh.position.y = spec.depth + pointHeight / 2;
      pointMesh.renderOrder = order++;
      pointMesh.frustumCulled = false;
      pointMesh.raycast = () => null;
      root.add(pointMesh);
    } else {
      const bottomGeo = new THREE.CircleGeometry(spec.radius, 48);
      bottomGeo.rotateX(-Math.PI / 2);
      const bottomMesh = new THREE.Mesh(bottomGeo, makeCavityMaterial(baseHex, 0.46, THREE.DoubleSide));
      bottomMesh.position.y = spec.depth;
      bottomMesh.renderOrder = order++;
      bottomMesh.frustumCulled = false;
      bottomMesh.raycast = () => null;
      root.add(bottomMesh);
    }
  } else {
    // Deep through-hole dark background cue so opening reads clearly as a pass-through bore.
    const farDiscGeo = new THREE.CircleGeometry(spec.radius, 48);
    farDiscGeo.rotateX(-Math.PI / 2);
    const farMat = new THREE.MeshBasicMaterial({
      color: '#101216',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
      depthWrite: false,
      stencilWrite: true,
      stencilFunc: THREE.EqualStencilFunc,
      stencilFuncMask: HOLE_STENCIL_BIT,
      stencilRef: HOLE_STENCIL_BIT,
      stencilWriteMask: 0,
    });
    const farDisc = new THREE.Mesh(farDiscGeo, farMat);
    farDisc.position.y = spec.depth;
    farDisc.renderOrder = order++;
    farDisc.frustumCulled = false;
    farDisc.raycast = () => null;
    root.add(farDisc);
  }

  const boreStart = hasCb ? cbDepth : hasCs ? csConeH : 0;
  const boreLen = Math.max(spec.depth - boreStart, 0);
  if (boreLen > 1e-4) {
    const boreGeo = new THREE.CylinderGeometry(spec.radius, spec.radius, boreLen, 48, 1, true);
    const boreMesh = new THREE.Mesh(boreGeo, makeCavityMaterial(baseHex, 0.76, THREE.BackSide));
    boreMesh.position.y = boreStart + boreLen / 2;
    boreMesh.renderOrder = order++;
    boreMesh.frustumCulled = false;
    boreMesh.raycast = () => null;
    root.add(boreMesh);
  }

  if (hasCb) {
    const shoulderGeo = new THREE.RingGeometry(spec.radius, spec.counterBoreRadius!, 48);
    shoulderGeo.rotateX(-Math.PI / 2);
    const shoulderMesh = new THREE.Mesh(shoulderGeo, makeCavityMaterial(baseHex, 0.9, THREE.DoubleSide));
    shoulderMesh.position.y = cbDepth;
    shoulderMesh.renderOrder = order++;
    shoulderMesh.frustumCulled = false;
    shoulderMesh.raycast = () => null;
    root.add(shoulderMesh);

    const headGeo = new THREE.CylinderGeometry(spec.counterBoreRadius!, spec.counterBoreRadius!, cbDepth, 48, 1, true);
    const headMesh = new THREE.Mesh(headGeo, makeCavityMaterial(baseHex, 0.84, THREE.BackSide));
    headMesh.position.y = cbDepth / 2;
    headMesh.renderOrder = order++;
    headMesh.frustumCulled = false;
    headMesh.raycast = () => null;
    root.add(headMesh);
  } else if (hasCs) {
    const sinkGeo = new THREE.CylinderGeometry(spec.radius, spec.counterSinkRadius!, csConeH, 48, 1, true);
    const sinkMesh = new THREE.Mesh(sinkGeo, makeCavityMaterial(baseHex, 0.86, THREE.BackSide));
    sinkMesh.position.y = csConeH / 2;
    sinkMesh.renderOrder = order++;
    sinkMesh.frustumCulled = false;
    sinkMesh.raycast = () => null;
    root.add(sinkMesh);
  }

  // Pass 3: Clear our stencil bit cleanly so nothing else in the viewport sees it.
  const clearGeo = new THREE.CircleGeometry(mouthRadius, 48);
  clearGeo.rotateX(Math.PI / 2);
  const clearMat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
    stencilWrite: true,
    stencilFunc: THREE.EqualStencilFunc,
    stencilFuncMask: HOLE_STENCIL_BIT,
    stencilRef: HOLE_STENCIL_BIT,
    stencilWriteMask: HOLE_STENCIL_BIT,
    stencilZPass: THREE.ZeroStencilOp,
  });
  const clearMesh = new THREE.Mesh(clearGeo, clearMat);
  clearMesh.position.y = -0.01;
  clearMesh.renderOrder = order++;
  clearMesh.frustumCulled = false;
  clearMesh.raycast = () => null;
  root.add(clearMesh);

  // Crisp edge outline on the mouth (and far exit on through holes).
  addRing(root, mouthRadius, -0.02, '#101216', 0.88, true, order + 1);
  if (hasCb) {
    addRing(root, spec.radius, cbDepth, '#101216', 0.45, false, order);
  } else if (hasCs) {
    addRing(root, spec.radius, csConeH, '#101216', 0.45, false, order);
  }
  if (spec.isThrough) {
    addRing(root, spec.radius, spec.depth, HOLE_PREVIEW_LINE, 0.55, true, order + 1);
  }
}

function buildOneSpot(group: THREE.Group, spec: HoleCutPreview) {
  if (!(spec.radius > 0) || !(spec.depth > 0)) return;
  const faceOrigin = new THREE.Vector3(...spec.origin);
  const inward = new THREE.Vector3(...spec.inward);
  if (inward.lengthSq() < 1e-12) return;
  inward.normalize();
  const offset = spec.offset && spec.offset > 0 ? spec.offset : 0;

  const root = new THREE.Group();
  root.position.copy(faceOrigin);
  root.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), inward);
  root.frustumCulled = false;
  group.add(root);

  const pointHeight =
    !spec.isThrough && spec.drillPointAngle && spec.drillPointAngle > 0 && spec.drillPointAngle < 180
      ? drillPointHeight(spec.radius * 2, spec.drillPointAngle)
      : 0;

  if (spec.xray || offset > 1e-4) {
    buildXraySpot(root, spec, offset, pointHeight);
  } else {
    buildCarvedSpot(root, spec, pointHeight);
  }
}

/**
 * Draw instant 60 FPS carved-cavity (or X-Ray blueprint) hole previews for one or more spots.
 */
export function syncHoleCutPreview(group: THREE.Group, spec: HoleCutPreview | HoleCutPreview[] | null) {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    disposeObject(child);
  }
  if (!spec) return;
  const list = Array.isArray(spec) ? spec : [spec];
  for (const item of list) {
    buildOneSpot(group, item);
  }
}
