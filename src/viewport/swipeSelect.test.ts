import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  collectSwipedEdges,
  edgeLiesOnPlane,
  segmentToSegmentDistance2D,
  swipeTouchesPolyline,
  type SwipeEdgeCandidate,
  type SwipePlane,
} from './swipeSelect';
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
});
