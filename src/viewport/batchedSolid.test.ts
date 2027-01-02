import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { TessellatedFaceMesh } from '../kernel/adapter';
import {
  attachBvhRaycast,
  buildBatchedSolidGeometry,
  buildMegaBatchedAssemblyGeometry,
  isMegaAssemblyScene,
  packEdgePolylinesToSegments,
} from './batchedSolid';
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

  it('mega-batches multiple bodies into one BVH-accelerated mesh with per-body colors and exact face picking', () => {
    expect(isMegaAssemblyScene(4, 100)).toBe(false);
    expect(isMegaAssemblyScene(32, 320)).toBe(true);
    expect(isMegaAssemblyScene(10, 1500)).toBe(true);

    const b1Face = makeQuadFace(0, 'Chassis_Bottom', 'tok_b1_0');
    const b2Face = makeQuadFace(20, 'Cover_Top', 'tok_b2_0');

    const built = buildMegaBatchedAssemblyGeometry([
      {
        bodyId: 'body_chassis',
        faces: [b1Face],
        colorHex: '#ff0000',
        getBuffers: (f) => ({ positions: f.positions, normals: f.normals, indices: f.indices }),
      },
      {
        bodyId: 'body_cover',
        faces: [b2Face],
        colorHex: '#0000ff',
        getBuffers: (f) => ({ positions: f.positions, normals: f.normals, indices: f.indices }),
      },
    ]);

    expect(built.bodyIds).toEqual(new Set(['body_chassis', 'body_cover']));
    expect(built.batchedFaces).toHaveLength(2);
    expect(built.geometry.getAttribute('color').count).toBe(8);
    expect(Array.from(built.triToFace)).toEqual([0, 0, 1, 1]);

    const mesh = new THREE.Mesh(
      built.geometry,
      new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    );
    attachBvhRaycast(mesh);
    mesh.userData = {
      batchedSolid: true,
      megaBatchedAssembly: true,
      bodyIds: built.bodyIds,
      triToFace: built.triToFace,
      batchedFaces: built.batchedFaces,
    };
    mesh.updateMatrixWorld(true);

    // Raycast downward through (2, 7, 50) (off the quad diagonal) -> hits Cover_Top (z=20) first, then Chassis_Bottom (z=0)
    const raycaster = new THREE.Raycaster(new THREE.Vector3(2, 7, 50), new THREE.Vector3(0, 0, -1));
    const hits = raycaster.intersectObject(mesh, false);
    expect(hits.length).toBe(2);

    const topPicked = faceFromHit(hits[0]!);
    const botPicked = faceFromHit(hits[1]!);
    expect(topPicked?.bodyId).toBe('body_cover');
    expect(topPicked?.faceName).toBe('Cover_Top');
    expect(topPicked?.pickToken).toBe('tok_b2_0');
    expect(botPicked?.bodyId).toBe('body_chassis');
    expect(botPicked?.faceName).toBe('Chassis_Bottom');
    expect(botPicked?.pickToken).toBe('tok_b1_0');
  });

  it('preserves exact triToFace mapping under MeshBVH indirect acceleration (>= 120 triangles)', () => {
    // Build 80 separated quads (160 triangles > 120 BVH threshold) scattered across X/Y
    // so BVH spatial sorting would have scrambled geometry.index without `{ indirect: true }`.
    const entries = Array.from({ length: 80 }, (_, idx) => {
      const gx = (idx * 37) % 80;
      const gy = Math.floor(idx / 8);
      const x0 = gx * 20;
      const y0 = gy * 20;
      const face: TessellatedFaceMesh = {
        faceName: `Face_${idx}`,
        pickToken: `tok_bvh_${idx}`,
        geomType: 'plane',
        positions: new Float32Array([
          x0, y0, idx,
          x0 + 10, y0, idx,
          x0 + 10, y0 + 10, idx,
          x0, y0 + 10, idx,
        ]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      };
      return {
        bodyId: `body_${idx}`,
        faces: [face],
        colorHex: '#cccccc',
        getBuffers: (f: TessellatedFaceMesh) => ({
          positions: f.positions,
          normals: f.normals,
          indices: f.indices,
        }),
      };
    });

    const built = buildMegaBatchedAssemblyGeometry(entries);
    expect((built.geometry as THREE.BufferGeometry & { boundsTree?: unknown }).boundsTree).toBeDefined();

    const mesh = new THREE.Mesh(
      built.geometry,
      new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
    );
    attachBvhRaycast(mesh);
    mesh.userData = {
      batchedSolid: true,
      megaBatchedAssembly: true,
      bodyIds: built.bodyIds,
      triToFace: built.triToFace,
      batchedFaces: built.batchedFaces,
    };
    mesh.updateMatrixWorld(true);

    // Raycast directly onto 10 distinct bodies and verify exact bodyId/faceName/pickToken
    for (const targetIdx of [0, 7, 19, 33, 52, 68, 79]) {
      const gx = (targetIdx * 37) % 80;
      const gy = Math.floor(targetIdx / 8);
      const rx = gx * 20 + 2;
      const ry = gy * 20 + 7;
      const raycaster = new THREE.Raycaster(new THREE.Vector3(rx, ry, 500), new THREE.Vector3(0, 0, -1));
      const hits = raycaster.intersectObject(mesh, false);
      expect(hits.length).toBe(1);
      const picked = faceFromHit(hits[0]!);
      expect(picked?.bodyId).toBe(`body_${targetIdx}`);
      expect(picked?.faceName).toBe(`Face_${targetIdx}`);
      expect(picked?.pickToken).toBe(`tok_bvh_${targetIdx}`);
    }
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
