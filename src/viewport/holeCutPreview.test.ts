import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { syncHoleCutPreview } from './holeCutPreview';
import { HOLE_SIZE_COLOR, syncHoleSizeGrabber } from './holeSizeGrabber';

describe('hole drag preview', () => {
  it('joins the wide end of the drill cone to the bottom of the cylinder and points the tip inward', () => {
    const group = new THREE.Group();
    syncHoleCutPreview(group, {
      origin: [0, 0, 15],
      inward: [0, 0, -1],
      radius: 1.7,
      depth: 10,
      drillPointAngle: 118,
    });
    const cones: THREE.Mesh[] = [];
    group.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.geometry instanceof THREE.ConeGeometry) cones.push(mesh);
    });
    expect(cones.length).toBeGreaterThan(0);
    const cone = cones[0];
    cone.updateWorldMatrix(true, false);
    const position = cone.geometry.getAttribute('position');
    const vertex = new THREE.Vector3();
    let wideZ = -Infinity;
    let wideRadius = 0;
    let tipZ = Infinity;
    let tipRadius = Infinity;
    for (let i = 0; i < position.count; i += 1) {
      vertex.fromBufferAttribute(position, i).applyMatrix4(cone.matrixWorld);
      const radial = Math.hypot(vertex.x, vertex.y);
      if (vertex.z > wideZ) {
        wideZ = vertex.z;
        wideRadius = radial;
      }
      if (vertex.z < tipZ) {
        tipZ = vertex.z;
        tipRadius = radial;
      }
    }
    expect(wideZ).toBeCloseTo(5, 2);
    expect(wideRadius).toBeCloseTo(1.7, 1);
    expect(tipZ).toBeLessThan(4.5);
    expect(tipRadius).toBeCloseTo(0, 1);
  });

  it('draws the size grabber as an amber disk', () => {
    const group = new THREE.Group();
    const arrows = syncHoleSizeGrabber(group, {
      origin: new THREE.Vector3(0, 0, 0),
      direction: new THREE.Vector3(1, 0, 0),
      travel: 10,
    });
    expect(arrows[0]?.root.userData.holeSize).toBe(true);
    const fills: string[] = [];
    group.traverse((node) => {
      const mesh = node as THREE.Mesh;
      const material = mesh.material as THREE.MeshBasicMaterial | undefined;
      if (mesh.geometry instanceof THREE.CircleGeometry && material?.color) {
        fills.push(`#${material.color.getHexString()}`);
      }
    });
    expect(fills).toContain(HOLE_SIZE_COLOR);
    expect(fills).not.toContain('#ffffff');
  });
});
