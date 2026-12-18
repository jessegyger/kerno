import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { TessellatedFaceMesh } from '../kernel/adapter';
import { buildBatchedSolidGeometry, packEdgePolylinesToSegments } from './batchedSolid';
import { faceFromHit, solidFaceUserData } from './pointerMath';

function makeQuadFace(z: number, faceName: string, pickToken: string): TessellatedFaceMesh {
  return {
    faceName,
    pickToken,
    geomType: 'planar',
    positions: new Float32Array([
      0, 0, z,
      10, 0, z,
      10, 10, z,
      0, 10, z,
    ]),
    normals: new Float32Array([
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
}

describe('batchedSolid', () => {
  it('merges faces into one geometry and resolves exact B-Rep faces via faceFromHit', () => {
    const f0 = makeQuadFace(0, 'Face_Bottom', 'tok_0');
    const f1 = makeQuadFace(10, 'Face_Top', 'tok_1');
    const built = buildBatchedSolidGeometry('body_1', [f0, f1], (f) => ({
      positions: f.positions,
      normals: f.normals,
      indices: f.indices,
    }));

    expect(built.batchedFaces).toHaveLength(2);
    expect(Array.from(built.triToFace)).toEqual([0, 0, 1, 1]);
    expect(built.geometry.getAttribute('position').count).toBe(8);
    expect(built.geometry.getIndex()?.count).toBe(12);

    const mesh = new THREE.Mesh(built.geometry, new THREE.MeshBasicMaterial());
    mesh.userData = {
      batchedSolid: true,
      bodyId: 'body_1',
      triToFace: built.triToFace,
      batchedFaces: built.batchedFaces,
    };
    mesh.updateMatrixWorld(true);

    expect(solidFaceUserData(mesh.userData)).toBe(true);

    const hit0: THREE.Intersection = {
      distance: 1,
      point: new THREE.Vector3(5, 5, 0),
      object: mesh,
      faceIndex: 1,
      face: { a: 0, b: 2, c: 3, normal: new THREE.Vector3(0, 0, 1), materialIndex: 0 },
    };
    const picked0 = faceFromHit(hit0);
    expect(picked0?.bodyId).toBe('body_1');
    expect(picked0?.faceName).toBe('Face_Bottom');
    expect(picked0?.pickToken).toBe('tok_0');

    const hit1: THREE.Intersection = {
      distance: 1,
      point: new THREE.Vector3(5, 5, 10),
      object: mesh,
      faceIndex: 2,
      face: { a: 4, b: 5, c: 6, normal: new THREE.Vector3(0, 0, 1), materialIndex: 0 },
    };
    const picked1 = faceFromHit(hit1);
    expect(picked1?.bodyId).toBe('body_1');
    expect(picked1?.faceName).toBe('Face_Top');
    expect(picked1?.pickToken).toBe('tok_1');
  });

  it('snaps planar Float32 raycast hits onto the kernel Float64 face plane', () => {
    const exactY = -61.954023;
    const f32Y = Math.fround(exactY);
    expect(Math.abs(f32Y - exactY)).toBeGreaterThan(1e-6);
    const face: TessellatedFaceMesh = {
      faceName: 'feat_1/xy.side.negY',
      pickToken: 'tok_negY',
      geomType: 'plane',
      positions: new Float32Array([
        0, f32Y, 0,
        10, f32Y, 0,
        10, f32Y, -10,
        0, f32Y, -10,
      ]),
      normals: new Float32Array([
        0, -1, 0,
        0, -1, 0,
        0, -1, 0,
        0, -1, 0,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      signature: {
        entity: 'face',
        geomType: 'plane',
        frame: [5, exactY, -5, 0, -1, 0],
        centroid: [5, exactY, -5],
        size: 100,
        bbox: [0, exactY, -10, 10, exactY, 0],
        neighborNames: [],
      },
    };
    const built = buildBatchedSolidGeometry('body_1', [face], (f) => ({
      positions: f.positions,
      normals: f.normals,
      indices: f.indices,
    }));
    const mesh = new THREE.Mesh(built.geometry, new THREE.MeshBasicMaterial());
    mesh.userData = {
      batchedSolid: true,
      bodyId: 'body_1',
      triToFace: built.triToFace,
      batchedFaces: built.batchedFaces,
    };
    mesh.updateMatrixWorld(true);
    const hit: THREE.Intersection = {
      distance: 1,
      point: new THREE.Vector3(3.5, f32Y, -4.2),
      object: mesh,
      faceIndex: 0,
      face: { a: 0, b: 1, c: 2, normal: new THREE.Vector3(0, -1, 0), materialIndex: 0 },
    };
    const picked = faceFromHit(hit);
    expect(picked).not.toBeNull();
    expect(picked!.origin[1]).toBeCloseTo(exactY, 12);
    expect(picked!.normal).toEqual([0, -1, 0]);
  });

  it('packs edge polylines into flat segment pairs', () => {
    const poly1 = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]); // 2 segments
    const poly2 = new Float32Array([2, 2, 2, 3, 3, 3]); // 1 segment
    const { segments, segmentCount } = packEdgePolylinesToSegments([poly1, poly2]);
    expect(segmentCount).toBe(3);
    expect(Array.from(segments)).toEqual([
      0, 0, 0, 1, 0, 0,
      1, 0, 0, 1, 1, 0,
      2, 2, 2, 3, 3, 3,
    ]);
  });
});
