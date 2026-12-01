import { describe, expect, it } from 'vitest';
import type { TessellatedSolid } from '../kernel/adapter';
import { printMeshesFromSolids } from './printMesh';

function solid(bodyId: string): TessellatedSolid {
  const face = (offset: number) => ({
    faceName: 'face',
    geomType: 'plane',
    positions: new Float32Array([offset, 0, 0, offset + 1, 0, 0, offset, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]),
  });
  return {
    bodyId,
    faces: [face(0), face(10)],
    edges: [],
    volume: 1,
    memory: {
      used: 0,
      heap: 0,
      limit: 0,
      handles: 0,
      crashes: 0,
    } as unknown as TessellatedSolid['memory'],
    nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
  };
}

describe('printMeshesFromSolids', () => {
  it('merges face buffers and offsets indices', () => {
    const meshes = printMeshesFromSolids([solid('b1')], ['b1']);
    expect(meshes).not.toBeNull();
    expect(meshes![0].positions).toHaveLength(18);
    expect(Array.from(meshes![0].indices)).toEqual([0, 1, 2, 3, 4, 5]);
    // The second face starts after the first face's nine floats.
    expect(meshes![0].positions[9]).toBeCloseTo(10);
    expect(meshes![0].positions[12]).toBeCloseTo(11);
  });

  it('refuses when a requested body is missing', () => {
    expect(printMeshesFromSolids([solid('b1')], ['b1', 'b2'])).toBeNull();
  });
});
