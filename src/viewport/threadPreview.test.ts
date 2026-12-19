import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { syncThreadPreview, type ThreadPreviewSpec } from './threadPreview';

const baseSpec: ThreadPreviewSpec = {
  origin: [0, 0, 0],
  axis: [0, 0, 1],
  radius: 5,
  tMin: 2,
  tMax: 14,
  pitch: 2,
  depth: 0.7,
  side: 'external',
  hand: 'right',
  profile: 'print',
  chamferStart: true,
  chamferEnd: false,
};

describe('syncThreadPreview', () => {
  it('builds a strictly clipped helical thread mesh that never sticks out past [tMin, tMax]', () => {
    const group = new THREE.Group();
    syncThreadPreview(group, baseSpec);
    expect(group.children.length).toBe(2);
    const mesh = group.children.find((c) => c instanceof THREE.Mesh) as THREE.Mesh;
    expect(mesh).toBeTruthy();
    const pos = mesh.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(200);
    for (let i = 0; i < pos.count; i += 1) {
      const z = pos.getZ(i);
      expect(z).toBeGreaterThanOrEqual(baseSpec.tMin - 1e-6);
      expect(z).toBeLessThanOrEqual(baseSpec.tMax + 1e-6);
    }
    const edges = group.children.find((c) => c instanceof THREE.LineSegments);
    expect(edges).toBeTruthy();
  });

  it('supports rendering a mating pair of external + internal specs together', () => {
    const group = new THREE.Group();
    syncThreadPreview(group, [
      baseSpec,
      { ...baseSpec, side: 'internal', radius: 4.5, phaseShift: baseSpec.pitch / 2 },
    ]);
    const meshes = group.children.filter((c) => c instanceof THREE.Mesh);
    expect(meshes.length).toBe(2);
  });

  it('clears the group when the spec is null', () => {
    const group = new THREE.Group();
    syncThreadPreview(group, baseSpec);
    expect(group.children.length).toBeGreaterThan(0);
    syncThreadPreview(group, null);
    expect(group.children.length).toBe(0);
  });
});
