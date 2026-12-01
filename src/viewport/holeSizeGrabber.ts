import * as THREE from 'three';
import type { ExtrudeArrow } from './loopFill';

/** Amber disk. Move arrows stay white, so the size handle reads on its own. */
export const HOLE_SIZE_COLOR = '#e8a317';
const HOLE_SIZE_HOT = '#ffd36a';
const HOLE_SIZE_STROKE = '#121418';
const DISK = 0.22;

export function holeSizeHotColor(hot: boolean): string {
  return hot ? HOLE_SIZE_HOT : HOLE_SIZE_COLOR;
}

/**
 * A flat disk at the hole radius, not an arrow.
 * Local +Y is the radial direction. The disk's center sits on that radius
 * once poseExtrudeArrows places the glyph tail at `travel`.
 */
export function syncHoleSizeGrabber(
  group: THREE.Group,
  spec: { origin: THREE.Vector3; direction: THREE.Vector3; travel: number } | null,
): ExtrudeArrow[] {
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    child.traverse((node) => {
      const mesh = node as THREE.Mesh;
      mesh.geometry?.dispose();
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((item) => item.dispose());
      else material?.dispose();
    });
  }
  if (!spec) return [];

  const direction = spec.direction.clone();
  if (direction.lengthSq() < 1e-12) direction.set(1, 0, 0);
  direction.normalize();

  const root = new THREE.Group();
  root.userData.holeSize = true;
  root.frustumCulled = false;
  const twist = new THREE.Group();
  twist.position.set(0, DISK, 0);
  root.add(twist);

  const stroke = new THREE.Mesh(
    new THREE.CircleGeometry(DISK, 28),
    new THREE.MeshBasicMaterial({
      color: HOLE_SIZE_STROKE,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  );
  stroke.position.set(0, 0, -0.004);
  stroke.renderOrder = 230;
  stroke.raycast = () => null;
  stroke.frustumCulled = false;
  const fill = new THREE.Mesh(
    new THREE.CircleGeometry(DISK * 0.72, 28),
    new THREE.MeshBasicMaterial({
      color: HOLE_SIZE_COLOR,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      side: THREE.DoubleSide,
    }),
  );
  fill.position.set(0, 0, 0.004);
  fill.renderOrder = 232;
  fill.raycast = () => null;
  fill.frustumCulled = false;
  twist.add(stroke, fill);
  group.add(root);

  return [
    {
      side: 1,
      plane: null,
      origin: spec.origin.clone(),
      normal: direction.clone(),
      direction,
      travel: spec.travel,
      a: spec.origin.clone(),
      b: spec.origin.clone().addScaledVector(direction, Math.max(spec.travel, 1)),
      root,
    },
  ];
}
