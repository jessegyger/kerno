import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { useSelectionStore } from '../session/selection';
import { useExtrudeStore } from './session';
import { extrudeGesture } from './extrudeGesture';

function makeHost(overrides: Partial<ToolGestureHost> = {}): ToolGestureHost {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.set(0, -100, 100);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
  return {
    raycaster,
    camera,
    pickHeight: 600,
    viewWidth: 800,
    viewHeight: 600,
    arrows: [],
    markArrow: vi.fn(),
    setCursor: vi.fn(),
    cursor: () => '',
    loops: [
      {
        key: 'sk1:loop0',
        sketchId: 'sk1',
        sketchIds: ['sk1'],
        plane: 'xy',
        placement: null,
        lineIds: ['l1', 'l2', 'l3', 'l4'],
        uv: [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
        ],
        holes: [],
      },
    ],
    selectedLoopKeys: ['sk1:loop0'],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: vi.fn(),
    hoverFace: vi.fn(),
    setArcCenter: vi.fn(),
    ...overrides,
  };
}

const ptr: ToolPointer = {
  clientX: 400,
  clientY: 300,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
};

describe('extrude corner and edge snapping', () => {
  beforeEach(() => {
    useExtrudeStore.getState().close();
    useSelectionStore.getState().hoverCurve(null);
    useSelectionStore.getState().hoverRegion(null);
    useExtrudeStore.getState().open();
  });

  it('snaps extrude distance to a clicked 3D corner vertex', () => {
    const host = makeHost({
      vertexAt: () => ({
        body: 'body_1',
        point: [15, 25, 42],
        edges: ['e1', 'e2', 'e3'],
        tipAxis: [0, 0, 1],
      }),
    });

    extrudeGesture.pointerMove?.(ptr, host);
    expect(host.setArcCenter).toHaveBeenCalledWith(new THREE.Vector3(15, 25, 42));
    expect(host.setCursor).toHaveBeenCalledWith('pointer');

    extrudeGesture.pointerDown?.(ptr, host);
    expect(useExtrudeStore.getState().distance).toBe('42');
  });

  it('snaps extrude distance to a clicked 3D edge and highlights the edge on hover', () => {
    const host = makeHost({
      vertexAt: () => null,
      edgeAt: () => ({
        bodyId: 'body_1',
        edgeName: 'edge_top_1',
        point: [5, 0, 27.5],
      }),
    });

    extrudeGesture.pointerMove?.(ptr, host);
    expect(useSelectionStore.getState().hoveredCurve).toEqual({
      kind: 'edge',
      bodyId: 'body_1',
      edgeName: 'edge_top_1',
    });

    extrudeGesture.pointerDown?.(ptr, host);
    expect(useExtrudeStore.getState().distance).toBe('27.5');
  });
});
