import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { keepOnlyChild } from './narrowFaces';

/** Three flat faces, stacked along Z, each ten units apart. Only the first has a name. */
function stack() {
  const group = new THREE.Group();
  const faces: THREE.Mesh[] = [];
  for (let i = 0; i < 3; i += 1) {
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), new THREE.MeshBasicMaterial());
    plane.position.set(0, 0, -i * 10);
    plane.userData = { bodyId: 'body_a', faceName: i === 0 ? 'f0' : '' };
    group.add(plane);
    faces.push(plane);
  }
  group.updateMatrixWorld(true);
  return { group, faces };
}

function cast(group: THREE.Object3D): THREE.Intersection[] {
  const raycaster = new THREE.Raycaster(new THREE.Vector3(5, 5, 50), new THREE.Vector3(0, 0, -1));
  return raycaster.intersectObjects(group.children, true);
}

describe('narrowing a group to one face', () => {
  it('leaves a ray only the face that is kept, and puts the rest back', () => {
    const { group, faces } = stack();
    const all = cast(group).length;
    expect(all).toBeGreaterThan(0);

    const restore = keepOnlyChild(group, faces[1]);
    const kept = cast(group);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.every((hit) => hit.object === faces[1])).toBe(true);
    expect(kept.length).toBeLessThan(all);

    restore();
    expect(cast(group).length).toBe(all);
  });

  it('keeps the chosen face even when its kernel name is empty', () => {
    // Unnamed faces share a name key with each other, so only identity names the pick.
    const { group, faces } = stack();
    const restore = keepOnlyChild(group, faces[2]);
    expect(cast(group).every((hit) => hit.object === faces[2])).toBe(true);
    restore();
    expect(cast(group).some((hit) => hit.object === faces[0])).toBe(true);
  });

  it('puts every child back in its original order', () => {
    const { group, faces } = stack();
    const before = [...group.children];
    const restore = keepOnlyChild(group, faces[0]);
    expect(group.children).toHaveLength(1);
    restore();
    expect(group.children).toEqual(before);
  });

  it('does nothing when nothing is kept', () => {
    const { group } = stack();
    const all = cast(group).length;
    const restore = keepOnlyChild(group, null);
    expect(cast(group).length).toBe(all);
    restore();
    expect(cast(group).length).toBe(all);
  });
});
