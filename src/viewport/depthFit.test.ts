import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { depthRangeChanged, fitOrthoDepthRange, visibleContentBounds } from './depthFit';

const DEPTH_STEPS = 2 ** 24;
/** Edge-over-face bias in depth steps today: face +7 units, edge -20 units. */
const BIAS_STEPS = 27;

describe('fitOrthoDepthRange', () => {
  const camera = new THREE.Vector3(0, 0, 1000);
  const viewDirection = new THREE.Vector3(0, 0, -1);
  const target = new THREE.Vector3(0, 0, 0);

  it('keeps edge depth bias far below a pixel on a 3 mm part zoomed in', () => {
    const bolt = new THREE.Box3(new THREE.Vector3(-3, -3, -8), new THREE.Vector3(3, 3, 8));
    const visibleExtent = 12; // ~12 mm across the screen
    const { near, far } = fitOrthoDepthRange({ bounds: bolt, target, cameraPosition: camera, viewDirection, visibleExtent });
    const biasMm = ((far - near) / DEPTH_STEPS) * BIAS_STEPS;
    const mmPerPixel = visibleExtent / 1000;
    expect(biasMm / mmPerPixel).toBeLessThan(0.05);
    // The old fixed ±10 m range was ~2.7 px of bias here.
    expect(((20000 / DEPTH_STEPS) * BIAS_STEPS) / mmPerPixel).toBeGreaterThan(2);
  });

  it('holds the whole content and the target with margin', () => {
    const box = new THREE.Box3(new THREE.Vector3(-50, -50, -200), new THREE.Vector3(50, 50, 40));
    const { near, far } = fitOrthoDepthRange({
      bounds: box,
      target,
      cameraPosition: camera,
      viewDirection,
      visibleExtent: 300,
    });
    // Depths along -Z from z=1000: content spans 960..1200.
    expect(near).toBeLessThan(960);
    expect(far).toBeGreaterThan(1200);
  });

  it('falls back to the view around the target for an empty scene', () => {
    const { near, far } = fitOrthoDepthRange({
      bounds: null,
      target,
      cameraPosition: camera,
      viewDirection,
      visibleExtent: 100,
    });
    expect(near).toBeLessThan(1000 - 250);
    expect(far).toBeGreaterThan(1000 + 250);
  });

  it('only asks for a projection update on a real change', () => {
    expect(depthRangeChanged({ near: 0, far: 100 }, { near: 1, far: 101 })).toBe(false);
    expect(depthRangeChanged({ near: -10000, far: 10000 }, { near: 900, far: 1100 })).toBe(true);
  });
});

describe('visibleContentBounds', () => {
  it('skips hidden objects and excluded helpers', () => {
    const root = new THREE.Group();
    const part = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    const hidden = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    hidden.position.set(500, 0, 0);
    hidden.visible = false;
    const grid = new THREE.Group();
    const axis = new THREE.Mesh(new THREE.BoxGeometry(20000, 1, 1));
    grid.add(axis);
    root.add(part, hidden, grid);
    root.updateMatrixWorld(true);
    const box = visibleContentBounds(root, new Set([grid]));
    expect(box.min.toArray()).toEqual([-1, -1, -1]);
    expect(box.max.toArray()).toEqual([1, 1, 1]);
  });
});
