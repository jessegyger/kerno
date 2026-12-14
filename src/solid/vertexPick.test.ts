import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { TessellatedEdgeWire, TessellatedFaceMesh, TessellatedSolid } from '../kernel/adapter';
import { createEmptyNameTable } from '../core/naming/names';
import { filterVisibleSolids, isSolidBodyVisible, pickSolidCornerVertex } from './vertexPick';

function makeBoxSolid(
  bodyId: string,
  min: [number, number, number],
  max: [number, number, number],
): TessellatedSolid {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;

  const quadFace = (
    name: string,
    verts: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]],
    normal: [number, number, number],
  ): TessellatedFaceMesh => ({
    faceName: name,
    geomType: 'plane',
    positions: new Float32Array([
      ...verts[0],
      ...verts[1],
      ...verts[2],
      ...verts[3],
    ]),
    normals: new Float32Array([
      ...normal,
      ...normal,
      ...normal,
      ...normal,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  });

  const faces: TessellatedFaceMesh[] = [
    quadFace(`${bodyId}/+x`, [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]),
    quadFace(`${bodyId}/-x`, [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], [-1, 0, 0]),
    quadFace(`${bodyId}/+y`, [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], [0, 1, 0]),
    quadFace(`${bodyId}/-y`, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]),
    quadFace(`${bodyId}/+z`, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]),
    quadFace(`${bodyId}/-z`, [[x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]], [0, 0, -1]),
  ];

  const edgePairs: Array<[string, [number, number, number], [number, number, number]]> = [
    ['e0', [x0, y0, z0], [x1, y0, z0]],
    ['e1', [x1, y0, z0], [x1, y1, z0]],
    ['e2', [x1, y1, z0], [x0, y1, z0]],
    ['e3', [x0, y1, z0], [x0, y0, z0]],
    ['e4', [x0, y0, z1], [x1, y0, z1]],
    ['e5', [x1, y0, z1], [x1, y1, z1]],
    ['e6', [x1, y1, z1], [x0, y1, z1]],
    ['e7', [x0, y1, z1], [x0, y0, z1]],
    ['e8', [x0, y0, z0], [x0, y0, z1]],
    ['e9', [x1, y0, z0], [x1, y0, z1]],
    ['e10', [x1, y1, z0], [x1, y1, z1]],
    ['e11', [x0, y1, z0], [x0, y1, z1]],
  ];

  const edges: TessellatedEdgeWire[] = edgePairs.map(([name, a, b]) => ({
    edgeName: `${bodyId}/${name}`,
    points: new Float32Array([...a, ...b]),
  }));

  return {
    bodyId,
    faces,
    edges,
    volume: (x1 - x0) * (y1 - y0) * (z1 - z0),
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: createEmptyNameTable(),
  };
}

function projectToClient(
  pt: [number, number, number],
  camera: THREE.Camera,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } {
  const v = new THREE.Vector3(pt[0], pt[1], pt[2]).project(camera);
  return {
    x: rect.left + ((v.x + 1) * 0.5) * rect.width,
    y: rect.top + ((1 - v.y) * 0.5) * rect.height,
  };
}

describe('vertexPick visibility filtering', () => {
  const rect = { left: 0, top: 0, width: 800, height: 600 };

  function makeCamera(): THREE.PerspectiveCamera {
    const cam = new THREE.PerspectiveCamera(45, rect.width / rect.height, 0.1, 1000);
    cam.up.set(0, 0, 1);
    cam.position.set(42, 31, 26);
    cam.lookAt(5, 5, 5);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    return cam;
  }

  function makeRaycaster(clientX: number, clientY: number, cam: THREE.Camera): THREE.Raycaster {
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, cam);
    return raycaster;
  }

  it('never picks corner vertices belonging to hidden bodies', () => {
    const cam = makeCamera();
    const visibleCube = makeBoxSolid('body_visible', [0, 0, 0], [10, 10, 10]);
    // Hidden tool body kept from Combine Cut with Clearance: corner sits 0.3 mm closer to the camera
    const hiddenTool = makeBoxSolid('body_hidden_tool', [0.3, 0.3, 0.3], [10.3, 10.3, 10.3]);
    const solidGroup = new THREE.Group();

    const targetScreen = projectToClient([10.3, 10.3, 10.3], cam, rect);
    const raycaster = makeRaycaster(targetScreen.x, targetScreen.y, cam);

    // Without visibility filtering, the closer hidden tool vertex would win.
    const unfiltered = pickSolidCornerVertex(
      targetScreen.x,
      targetScreen.y,
      rect,
      cam,
      raycaster,
      solidGroup,
      [visibleCube, hiddenTool],
      14,
    );
    expect(unfiltered?.body).toBe('body_hidden_tool');

    // With hidden body marked visible: false, only the visible body corner can be picked.
    const filtered = pickSolidCornerVertex(
      targetScreen.x,
      targetScreen.y,
      rect,
      cam,
      raycaster,
      solidGroup,
      [visibleCube, hiddenTool],
      14,
      { bodies: { body_visible: { visible: true }, body_hidden_tool: { visible: false } } },
    );
    expect(filtered?.body).toBe('body_visible');

    // When ALL bodies are hidden, nothing is picked at all.
    const none = pickSolidCornerVertex(
      targetScreen.x,
      targetScreen.y,
      rect,
      cam,
      raycaster,
      solidGroup,
      [visibleCube, hiddenTool],
      14,
      { bodies: { body_visible: { visible: false }, body_hidden_tool: { visible: false } } },
    );
    expect(none).toBeNull();
  });

  it('respects parent visibility for split sub-body IDs (bodyId#n)', () => {
    expect(isSolidBodyVisible('body_1#2', { body_1: { visible: false } })).toBe(false);
    expect(isSolidBodyVisible('body_1#2', { 'body_1#2': { visible: false } })).toBe(false);
    expect(isSolidBodyVisible('body_1#2', { body_1: { visible: true } })).toBe(true);
    const sub = makeBoxSolid('body_1#2', [0, 0, 0], [10, 10, 10]);
    expect(filterVisibleSolids([sub], { body_1: { visible: false } })).toHaveLength(0);
  });

  it('ignores invisible meshes in solidGroup when testing occlusion', () => {
    const cam = makeCamera();
    const visibleCube = makeBoxSolid('body_visible', [0, 0, 0], [10, 10, 10]);
    const solidGroup = new THREE.Group();

    // Place an invisible blocking plane right in front of the camera
    const blocker = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
    );
    blocker.position.set(25, 25, 25);
    blocker.lookAt(cam.position);
    blocker.visible = false;
    blocker.updateMatrixWorld(true);
    solidGroup.add(blocker);

    const screen = projectToClient([10, 10, 10], cam, rect);
    const raycaster = makeRaycaster(screen.x, screen.y, cam);

    const picked = pickSolidCornerVertex(
      screen.x,
      screen.y,
      rect,
      cam,
      raycaster,
      solidGroup,
      [visibleCube],
      14,
    );
    expect(picked?.body).toBe('body_visible');
  });

  it('ignores vertices clipped away by section analysis clipPlanes', () => {
    const cam = makeCamera();
    const visibleCube = makeBoxSolid('body_visible', [0, 0, 0], [10, 10, 10]);
    const solidGroup = new THREE.Group();
    const screen = projectToClient([10, 10, 10], cam, rect);
    const raycaster = makeRaycaster(screen.x, screen.y, cam);

    // Clip plane keeps z <= 5 (normal = (0, 0, -1), constant = 5), so z = 10 is clipped away
    const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 5);
    const picked = pickSolidCornerVertex(
      screen.x,
      screen.y,
      rect,
      cam,
      raycaster,
      solidGroup,
      [visibleCube],
      14,
      { clipPlanes: [clipPlane] },
    );
    expect(picked).toBeNull();
  });
});
