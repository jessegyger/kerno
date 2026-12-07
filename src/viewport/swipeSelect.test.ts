import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  collectSwipedEdges,
  collectSwipedLoops,
  edgeLiesOnPlane,
  segmentToSegmentDistance2D,
  swipeTouchesPolyline,
  type SwipeEdgeCandidate,
  type SwipePlane,
} from './swipeSelect';
import type { SketchLoop } from '../sketch/loops';
import type { TessellatedSolid } from '../kernel/adapter';

function makeCandidate(
  edgeName: string,
  screenPoints: { x: number; y: number }[],
  points3D: number[],
  minDepth: number,
): SwipeEdgeCandidate {
  return {
    bodyId: 'body_1',
    edgeName,
    edge: {
      edgeName,
      points: new Float32Array(points3D),
      isSeam: false,
      isSmooth: false,
      isFilletTangent: false,
      boundsCurve: false,
      splitsCoplanar: false,
    },
    screenPoints,
    minDepth,
    points3D: new Float32Array(points3D),
  };
}

describe('swipeSelect', () => {
  it('detects crossing and near-touching 2D swipe segments', () => {
    expect(
      segmentToSegmentDistance2D({ x: 0, y: 10 }, { x: 20, y: 10 }, { x: 10, y: 0 }, { x: 10, y: 20 }),
    ).toBe(0);
    expect(
      swipeTouchesPolyline({ x: 0, y: 10 }, { x: 20, y: 10 }, [
        { x: 10, y: 0 },
        { x: 10, y: 20 },
      ]),
    ).toBe(true);
    expect(
      swipeTouchesPolyline({ x: 0, y: 10 }, { x: 20, y: 10 }, [
        { x: 50, y: 0 },
        { x: 50, y: 20 },
      ]),
    ).toBe(false);
  });

  it('selects only plane-locked edges by default and all crossed edges with throughAll (Shift)', () => {
    const frontPlane: SwipePlane = { origin: [0, 0, 10], normal: [0, 0, 1] };
    const solid = {
      bodyId: 'body_1',
      faces: [
        {
          faceName: 'front',
          kernelFaceIndex: 0,
          geomType: 'plane',
          positions: new Float32Array([0, 0, 10, 10, 0, 10, 0, 10, 10]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2]),
          signature: {
            entity: 'face',
            geomType: 'plane',
            centroid: [5, 5, 10],
            frame: [5, 5, 10, 0, 0, 1],
            size: 100,
            bbox: [0, 0, 10, 10, 10, 10],
            neighborNames: [],
          },
        },
      ],
      edges: [],
      volume: 1000,
      memory: { used: 0, limit: 0 },
      nameTable: { faces: new Map(), edges: new Map(), unnamedFaces: [], unnamedEdges: [] },
    } as unknown as TessellatedSolid;

    const frontEdge = makeCandidate(
      'E_front',
      [
        { x: 50, y: 0 },
        { x: 50, y: 100 },
      ],
      [0, 0, 10, 0, 10, 10],
      10,
    );
    const backEdge = makeCandidate(
      'E_back',
      [
        { x: 52, y: 0 },
        { x: 52, y: 100 },
      ],
      [0, 0, 0, 0, 10, 0],
      20,
    );

    expect(edgeLiesOnPlane(frontEdge.points3D, frontPlane)).toBe(true);
    expect(edgeLiesOnPlane(backEdge.points3D, frontPlane)).toBe(false);

    const viewDir = new THREE.Vector3(0, 0, -1);

    // Default (Plane Lock): only front edge selected, locking onto z = 10 plane
    const planeLocked = collectSwipedEdges({
      from: { x: 20, y: 50 },
      to: { x: 80, y: 50 },
      candidates: [backEdge, frontEdge],
      solids: [solid],
      cameraViewDir: viewDir,
      throughAll: false,
      lockedPlane: null,
    });
    expect(planeLocked.hits.map((h) => h.edgeName)).toEqual(['E_front']);
    expect(planeLocked.lockedPlane).not.toBeNull();

    // Shift (Through All): both front and back edges selected
    const throughAll = collectSwipedEdges({
      from: { x: 20, y: 50 },
      to: { x: 80, y: 50 },
      candidates: [backEdge, frontEdge],
      solids: [solid],
      cameraViewDir: viewDir,
      throughAll: true,
      lockedPlane: null,
    });
    expect(throughAll.hits.map((h) => h.edgeName)).toEqual(['E_front', 'E_back']);
  });

  it('collectSwipedLoops selects crossed circles while omitting the outer face loop where the drag started', () => {
    const rectUv = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    const c1Uv = rectUv(-30, -5, -20, 5);
    const c2Uv = rectUv(-5, -5, 5, 5);
    const c3Uv = rectUv(20, -5, 30, 5);
    const makeLoop = (key: string, uv: [number, number][], holes: [number, number][][] = []): SketchLoop =>
      ({
        key,
        sketchId: 'sk1',
        sketchIds: ['sk1'],
        plane: 'xy',
        placement: null,
        lineIds: [],
        uv,
        holes,
      }) as unknown as SketchLoop;
    const outerLoop = makeLoop('outer_face', rectUv(-50, -30, 50, 30), [c1Uv, c2Uv, c3Uv]);
    const c1Loop = makeLoop('circle_1', c1Uv);
    const c2Loop = makeLoop('circle_2', c2Uv);
    const c3Loop = makeLoop('circle_3', c3Uv);

    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 200);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    // Swipe horizontally from x=-40 (inside outer_face) to x=+40 (inside outer_face),
    // crossing circle_1, circle_2, and circle_3 on a 100x100 viewport.
    const res = collectSwipedLoops({
      from: { x: 10, y: 50 },
      to: { x: 90, y: 50 },
      width: 100,
      height: 100,
      camera,
      loops: [outerLoop, c1Loop, c2Loop, c3Loop],
      omittedKey: 'outer_face',
      lockedLoopPlane: null,
    });
    expect(res.hitKeys).toEqual(['circle_1', 'circle_2', 'circle_3']);
    expect(res.lockedLoopPlane?.plane).toBe('xy');
  });
});
