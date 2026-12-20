import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { HOLE_PREVIEW_FILL, HOLE_PREVIEW_OFFSET_LINE, syncHoleCutPreview } from './holeCutPreview';
import { HOLE_SIZE_COLOR, syncHoleSizeGrabber } from './holeSizeGrabber';

describe('hole drag preview', () => {
  it('draws a translucent see-through cyan sleeve (no opaque red plug) and joins the drill cone to the bottom', () => {
    const group = new THREE.Group();
    syncHoleCutPreview(group, {
      origin: [0, 0, 15],
      inward: [0, 0, -1],
      radius: 1.7,
      depth: 10,
      xray: true,
      drillPointAngle: 118,
    });
    const cones: THREE.Mesh[] = [];
    const meshes: THREE.Mesh[] = [];
    group.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.geometry) {
        if (mesh instanceof THREE.Mesh) meshes.push(mesh);
        if (mesh.geometry instanceof THREE.ConeGeometry) cones.push(mesh);
      }
    });
    expect(meshes.length).toBeGreaterThan(0);
    for (const m of meshes) {
      const mat = m.material as THREE.MeshBasicMaterial;
      expect(mat.transparent).toBe(true);
      expect(mat.depthWrite).toBe(false);
      expect(`#${mat.color.getHexString()}`).toBe(HOLE_PREVIEW_FILL);
    }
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

  it('draws a stencil-carved shaded cavity in normal mode (no opaque red plug)', () => {
    const group = new THREE.Group();
    syncHoleCutPreview(group, {
      origin: [0, 0, 15],
      inward: [0, 0, -1],
      radius: 1.7,
      depth: 10,
      solidColor: '#9ea6b2',
      counterBoreRadius: 3.25,
      counterBoreDepth: 3.5,
    });
    const stencilMeshes: THREE.Mesh[] = [];
    group.traverse((node) => {
      if (node instanceof THREE.Mesh) {
        const mat = node.material as THREE.Material;
        if (mat.stencilWrite) stencilMeshes.push(node);
      }
    });
    expect(stencilMeshes.length).toBeGreaterThanOrEqual(4);
  });

  it('draws an amber leader line for below-face offset holes and supports multiple spots', () => {
    const group = new THREE.Group();
    syncHoleCutPreview(group, [
      { origin: [-6, 0, 15], inward: [0, 0, -1], radius: 1.7, depth: 10, offset: 3 },
      { origin: [6, 0, 15], inward: [0, 0, -1], radius: 1.7, depth: 10 },
    ]);
    expect(group.children).toHaveLength(2);
    const colors: string[] = [];
    group.traverse((node) => {
      if (node instanceof THREE.Line) {
        const mat = node.material as THREE.LineBasicMaterial;
        colors.push(`#${mat.color.getHexString()}`);
      }
    });
    expect(colors).toContain(HOLE_PREVIEW_OFFSET_LINE);
  });

  it('draws the size grabber as a smaller amber arrow', () => {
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
      if (mesh.geometry instanceof THREE.ShapeGeometry && material?.color) {
        fills.push(`#${material.color.getHexString()}`);
      }
    });
    expect(fills).toContain(HOLE_SIZE_COLOR);
    expect(fills).not.toContain('#ffffff');
  });
});
