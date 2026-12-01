import * as THREE from 'three';
import { drillPointHeight } from '../solid/holePresets';

/** The same red the extrude cut ghost uses. */
const CUT_RED = '#e03e36';
const CUT_EDGE = '#ff5247';

export interface HoleCutPreview {
  origin: [number, number, number];
  /** Points into the material. */
  inward: [number, number, number];
  radius: number;
  depth: number;
  counterBoreRadius?: number;
  counterBoreDepth?: number;
  counterSinkRadius?: number;
  /** Included countersink angle, degrees. */
  angle?: number;
  /** Included drill-point angle, degrees. The tip points further along inward. */
  drillPointAngle?: number;
}

function cutMaterial(side: THREE.Side, transparent: boolean): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: CUT_RED,
    roughness: 0.35,
    metalness: 0.05,
    emissiveIntensity: 0,
    side,
    transparent,
    opacity: transparent ? 0.34 : 1,
    depthTest: true,
    depthWrite: !transparent,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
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

function addSolid(group: THREE.Group, geometry: THREE.BufferGeometry, position: THREE.Vector3, quaternion: THREE.Quaternion) {
  const back = new THREE.Mesh(geometry, cutMaterial(THREE.BackSide, false));
  const front = new THREE.Mesh(geometry, cutMaterial(THREE.FrontSide, true));
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(geometry, 25),
    new THREE.LineBasicMaterial({ color: CUT_EDGE }),
  );
  back.add(front, edges);
  back.position.copy(position);
  back.quaternion.copy(quaternion);
  back.frustumCulled = false;
  back.renderOrder = 12;
  back.raycast = () => null;
  front.raycast = () => null;
  edges.raycast = () => null;
  group.add(back);
}

/**
 * A screen mesh of the hole being cut. It does not ask the kernel for a body.
 * The drill point's wide end sits on the cylinder end and the tip points inward.
 */
export function syncHoleCutPreview(group: THREE.Group, spec: HoleCutPreview | null) {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    disposeObject(child);
  }
  if (!spec || !(spec.radius > 0) || !(spec.depth > 0)) return;

  const origin = new THREE.Vector3(...spec.origin);
  const inward = new THREE.Vector3(...spec.inward);
  if (inward.lengthSq() < 1e-12) return;
  inward.normalize();
  const align = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), inward);

  const pilot = new THREE.CylinderGeometry(spec.radius, spec.radius, spec.depth, 32);
  addSolid(group, pilot, origin.clone().addScaledVector(inward, spec.depth / 2), align);

  if (spec.counterBoreRadius && spec.counterBoreRadius > spec.radius && spec.counterBoreDepth && spec.counterBoreDepth > 0) {
    const head = new THREE.CylinderGeometry(spec.counterBoreRadius, spec.counterBoreRadius, spec.counterBoreDepth, 32);
    addSolid(group, head, origin.clone().addScaledVector(inward, spec.counterBoreDepth / 2), align);
  }

  if (spec.counterSinkRadius && spec.counterSinkRadius > spec.radius && spec.angle && spec.angle > 0 && spec.angle < 180) {
    const half = (spec.angle * Math.PI) / 360;
    const tan = Math.tan(half);
    const coneHeight = tan > 0 ? (spec.counterSinkRadius - spec.radius) / tan : 0;
    if (coneHeight > 1e-4) {
      // +Y is the narrow end. The wide end stays on the face.
      const sink = new THREE.CylinderGeometry(spec.radius, spec.counterSinkRadius, coneHeight, 32);
      addSolid(group, sink, origin.clone().addScaledVector(inward, coneHeight / 2), align);
    }
  }

  if (spec.drillPointAngle && spec.drillPointAngle > 0 && spec.drillPointAngle < 180) {
    const pointHeight = drillPointHeight(spec.radius * 2, spec.drillPointAngle);
    if (pointHeight > 1e-4) {
      // ConeGeometry puts the apex at +Y. +Y is inward, so the tip goes deeper.
      const point = new THREE.ConeGeometry(spec.radius, pointHeight, 32);
      point.userData.role = 'drill-point';
      addSolid(group, point, origin.clone().addScaledVector(inward, spec.depth + pointHeight / 2), align);
    }
  }
}
