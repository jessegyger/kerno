import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { ToolGestureHost, ToolPointer } from '../sketch/gesture';
import { useSelectionStore } from '../session/selection';
import { useExtrudeStore } from './session';
import type { TessellatedSolid } from '../kernel/adapter';
import { extractSolidSnapVertices, pickSolidSnapVertex } from './vertexPick';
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

  it('prefers snapVertexAt (inner/saddle corners) over vertexAt during hover and click', () => {
    const host = makeHost({
      vertexAt: () => null,
      snapVertexAt: () => ({
        body: 'body_1',
        point: [10, 5, 18.5],
      }),
    });

    extrudeGesture.pointerMove?.(ptr, host);
    expect(host.setArcCenter).toHaveBeenCalledWith(new THREE.Vector3(10, 5, 18.5));
    expect(host.setCursor).toHaveBeenCalledWith('pointer');

    extrudeGesture.pointerDown?.(ptr, host);
    expect(useExtrudeStore.getState().distance).toBe('18.5');
  });

  it('extracts inner L-bracket saddle corners and 2-edge angled corners while skipping collinear 180° splits', () => {
    const solid = {
      bodyId: 'bracket',
      faces: [],
      edges: [
        // Mixed/saddle inner corner at (0, 0, 10) where an angled wall meets a step
        { edgeName: 'e_inner_up', points: new Float32Array([0, 0, 10, 0, 0, 30]) },
        { edgeName: 'e_inner_angled', points: new Float32Array([0, 0, 10, 15, 10, 10]) },
        { edgeName: 'e_inner_front', points: new Float32Array([0, 0, 10, 0, -10, 10]) },
        // 2-edge angled corner at (15, 10, 10)
        { edgeName: 'e_angled_turn', points: new Float32Array([15, 10, 10, 25, 10, 20]) },
        // Collinear 180° split at (50, 0, 0) — must be ignored
        { edgeName: 'e_col_a', points: new Float32Array([40, 0, 0, 50, 0, 0]) },
        { edgeName: 'e_col_b', points: new Float32Array([50, 0, 0, 60, 0, 0]) },
      ],
    } as unknown as TessellatedSolid;

    const verts = extractSolidSnapVertices([solid]);
    const hasInner = verts.some((v) => Math.hypot(v.point[0], v.point[1], v.point[2] - 10) < 0.01);
    const hasAngled2 = verts.some((v) => Math.hypot(v.point[0] - 15, v.point[1] - 10, v.point[2] - 10) < 0.01);
    const hasCollinearSplit = verts.some((v) => Math.hypot(v.point[0] - 50, v.point[1], v.point[2]) < 0.01);

    expect(hasInner).toBe(true);
    expect(hasAngled2).toBe(true);
    expect(hasCollinearSplit).toBe(false);
  });

  it('picks a visible inner corner while rejecting a vertex occluded behind a solid wall', () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, -100, 40);
    camera.lookAt(0, 0, 10);
    camera.updateMatrixWorld(true);

    const solid = {
      bodyId: 'b1',
      faces: [],
      edges: [
        // Visible inner corner at (0, 0, 10)
        { edgeName: 'v1', points: new Float32Array([0, 0, 10, 0, 0, 30]) },
        { edgeName: 'v2', points: new Float32Array([0, 0, 10, 15, 10, 10]) },
        // Occluded corner behind the wall at (0, 20, 10)
        { edgeName: 'h1', points: new Float32Array([0, 20, 10, 0, 20, 30]) },
        { edgeName: 'h2', points: new Float32Array([0, 20, 10, 15, 20, 10]) },
      ],
    } as unknown as TessellatedSolid;

    // A solid wall at y = 10 sits strictly between camera (y = -100) and hidden corner (y = 20),
    // but BEHIND the visible inner corner (y = 0).
    const solidGroup = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(60, 2, 60));
    wall.position.set(0, 10, 10);
    wall.userData = { bodyId: 'b1', faceName: 'wall' };
    wall.updateMatrixWorld(true);
    solidGroup.add(wall);

    const rect = { left: 0, top: 0, width: 800, height: 600 };
    const projectToClient = (pt: [number, number, number]) => {
      const p = new THREE.Vector3(...pt).project(camera);
      return { x: ((p.x + 1) * 0.5) * rect.width, y: ((1 - p.y) * 0.5) * rect.height };
    };

    const visPx = projectToClient([0, 0, 10]);
    const hitVis = pickSolidSnapVertex(visPx.x, visPx.y, rect, camera, solidGroup, [solid], 14);
    expect(hitVis?.point).toEqual([0, 0, 10]);

    const hidPx = projectToClient([0, 20, 10]);
    const hitHid = pickSolidSnapVertex(hidPx.x, hidPx.y, rect, camera, solidGroup, [solid], 14);
    // Must not return the occluded back-side vertex (y = 20)
    expect(hitHid === null || hitHid.point[1] !== 20).toBe(true);
  });

  it('falls through to edge hover highlighting and snapping when a corner vertex is coplanar with the extrude origin', () => {
    const host = makeHost({
      snapVertexAt: () => ({
        body: 'body_1',
        // Coplanar with the XY sketch origin (z = 0): cannot snap distance to 0
        point: [10, 0, 0],
      }),
      edgeAt: () => ({
        bodyId: 'body_1',
        edgeName: 'edge_back_wall',
        point: [10, 0, 19.5],
      }),
    });

    extrudeGesture.pointerMove?.(ptr, host);
    expect(useSelectionStore.getState().hoveredCurve).toEqual({
      kind: 'edge',
      bodyId: 'body_1',
      edgeName: 'edge_back_wall',
    });

    extrudeGesture.pointerDown?.(ptr, host);
    expect(useExtrudeStore.getState().distance).toBe('19.5');
  });
});
