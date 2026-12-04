import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { syncThreadPreview, type ThreadPreviewSpec } from './threadPreview';

const baseSpec: ThreadPreviewSpec = {
  origin: [0, 0, 0],
  axis: [0, 0, 1],
  radius: 5,
  tMin: 0,
  tMax: 12,
  pitch: 1.25,
  depth: 0.7,
  side: 'external',
  hand: 'right',
  profile: 'sharp',
};

describe('syncThreadPreview', () => {
  it('builds a helical groove mesh as soon as a cylinder spec is set', () => {
    const group = new THREE.Group();
    syncThreadPreview(group, baseSpec);
    expect(group.children.length).toBe(2);
    const mesh = group.children.find((c) => c instanceof THREE.Mesh) as THREE.Mesh;
    expect(mesh).toBeTruthy();
    const pos = mesh.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(40);
  });

  it('clears the group when the spec is null', () => {
    const group = new THREE.Group();
    syncThreadPreview(group, baseSpec);
    expect(group.children.length).toBeGreaterThan(0);
    syncThreadPreview(group, null);
    expect(group.children.length).toBe(0);
  });
});
