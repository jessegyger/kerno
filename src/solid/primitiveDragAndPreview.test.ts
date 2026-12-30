import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolGestureHost } from '../sketch/gesture';
import { pluginGesture } from '../plugins/pluginGesture';
import '../plugins/registry';
import { usePluginToolStore } from '../plugins/session';
import { cylinderGesture } from './cylinderGesture';
import { useCylinderStore } from './cylinderSession';
import { createPrimitivePreviewMaterial } from '../viewport/primitivePreviewStyle';
import { syncMultiArrows } from '../viewport/loopFill';

function mockPlaneHost(worldHit: [number, number, number]): ToolGestureHost {
  const raycaster = new THREE.Raycaster(
    new THREE.Vector3(worldHit[0], worldHit[1], 100),
    new THREE.Vector3(0, 0, -1),
  );
  return {
    raycaster,
    camera: new THREE.PerspectiveCamera(),
    pickHeight: 600,
    viewWidth: 800,
    viewHeight: 600,
    arrows: [],
    markArrow: vi.fn(),
    setCursor: vi.fn(),
    cursor: () => 'default',
    loops: [],
    selectedLoopKeys: [],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: vi.fn(),
    capturePointer: vi.fn(),
    releasePointer: vi.fn(),
    clearPress: vi.fn(),
  };
}

const XY_PLANE = {
  kind: 'datum' as const,
  datum: 'xy' as const,
  origin: [0, 0, 0] as [number, number, number],
  x: [1, 0, 0] as [number, number, number],
  y: [0, 1, 0] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
};

describe('Primitive preview material, arrow draw order, and press-drag-release footprint', () => {
  afterEach(() => {
    usePluginToolStore.getState().close();
    useCylinderStore.getState().close();
  });

  it('uses opaque solid-face material for new_body/join and keeps 3D arrows in transparent pass above previews', () => {
    const solid = createPrimitivePreviewMaterial({});
    expect(solid.material.transparent).toBe(false);
    expect(solid.material.opacity).toBe(1);
    expect(solid.material.roughness).toBeCloseTo(0.34, 4);
    expect(solid.material.metalness).toBeCloseTo(0.12, 4);
    expect(solid.renderOrder).toBe(6);

    const intersect = createPrimitivePreviewMaterial({ isIntersect: true });
    expect(intersect.material.transparent).toBe(true);
    expect(intersect.renderOrder).toBe(140);

    const arrowGroup = new THREE.Group();
    const arrows = syncMultiArrows(arrowGroup, [
      {
        id: 1,
        origin: new THREE.Vector3(0, 0, 0),
        direction: new THREE.Vector3(0, 0, 1),
        normal: new THREE.Vector3(1, 0, 0),
        travel: 40,
        convex: false,
      },
    ]);
    expect(arrows.length).toBe(1);
    let arrowMeshCount = 0;
    arrowGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        arrowMeshCount += 1;
        const mat = obj.material as THREE.MeshBasicMaterial;
        expect(mat.transparent).toBe(true);
        expect(mat.depthTest).toBe(false);
        expect(obj.renderOrder).toBeGreaterThanOrEqual(220);
      }
    });
    expect(arrowMeshCount).toBe(2);
  });

  it('confirms Box footprint on S Pen drag-release while keeping click-click working', () => {
    usePluginToolStore.getState().open('box');
    usePluginToolStore.getState().pickPlane(XY_PLANE, null);

    // Click without dragging enters footprint mode so click-click still works.
    pluginGesture.pointerDown!(
      { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'pen', pointerId: 1 },
      mockPlaneHost([0, 0, 0]),
    );
    expect(usePluginToolStore.getState().pickMode?.kind).toBe('footprint');
    pluginGesture.pointerUp!(
      { clientX: 101, clientY: 101, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'pen', pointerId: 1 },
      mockPlaneHost([0, 0, 0]),
    );
    expect(usePluginToolStore.getState().pickMode?.kind).toBe('footprint');

    // Reset to point pick and drag >= 8px -> release immediately confirms into 3D size step!
    usePluginToolStore.getState().clearPoint('corner');
    pluginGesture.pointerDown!(
      { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'pen', pointerId: 2 },
      mockPlaneHost([0, 0, 0]),
    );
    pluginGesture.pointerMove!(
      { clientX: 180, clientY: 160, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'pen', pointerId: 2 },
      mockPlaneHost([30, 20, 0]),
    );
    pluginGesture.pointerUp!(
      { clientX: 180, clientY: 160, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'pen', pointerId: 2 },
      mockPlaneHost([30, 20, 0]),
    );
    expect(usePluginToolStore.getState().pickMode).toBeNull();
    expect(String(usePluginToolStore.getState().values.length)).toContain('30');
    expect(String(usePluginToolStore.getState().values.width)).toContain('20');
  });

  it('confirms Cylinder diameter on S Pen drag-release while keeping click-click working', () => {
    useCylinderStore.setState({
      active: true,
      step: 'pick-center',
      plane: XY_PLANE,
      center: null,
      centerUv: null,
    });

    cylinderGesture.pointerDown!(
      { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'pen', pointerId: 3 },
      mockPlaneHost([0, 0, 0]),
    );
    expect(useCylinderStore.getState().step).toBe('pick-diameter');
    cylinderGesture.pointerMove!(
      { clientX: 170, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'pen', pointerId: 3 },
      mockPlaneHost([15, 0, 0]),
    );
    cylinderGesture.pointerUp!(
      { clientX: 170, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'pen', pointerId: 3 },
      mockPlaneHost([15, 0, 0]),
    );
    expect(useCylinderStore.getState().step).toBe('size');
    expect(useCylinderStore.getState().diameter).toContain('30');
  });
});
