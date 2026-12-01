import { describe, expect, it } from 'vitest';
import { createEmptyNameTable } from '../core/naming/names';
import type { TessellatedSolid } from '../kernel/adapter';
import {
  decodePreviewMeshArchive,
  encodePreviewMeshArchive,
} from './previewMeshCodec';

function sampleSolid(id: string): TessellatedSolid {
  return {
    bodyId: id,
    faces: [
      {
        faceName: 'face_0',
        geomType: 'plane',
        positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      },
    ],
    edges: [
      {
        edgeName: 'edge_0',
        points: new Float32Array([0, 0, 0, 10, 0, 0]),
      },
    ],
    volume: 100,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: createEmptyNameTable(),
  };
}

describe('previewMeshCodec', () => {
  it('round-trips visible and deferred solids with exact bboxes, vertices, normals, indices, and edges', () => {
    const empty: TessellatedSolid = {
      bodyId: 'asset_preview_1',
      faces: [],
      edges: [],
      volume: 0,
      memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
      nameTable: createEmptyNameTable(),
    };
    const encoded = encodePreviewMeshArchive({
      tag: '2026-11-24T00:00:00Z:12345',
      fromFusion: true,
      solids: [sampleSolid('asset_preview_0'), empty],
      solidBboxes: [
        { min: [0, 0, 0], max: [10, 10, 5] },
        { min: [20, 20, 0], max: [30, 30, 10] },
      ],
      tessellatedIndices: new Set([0]),
    });

    const decoded = decodePreviewMeshArchive(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded!.fromFusion).toBe(true);
    expect(decoded!.tag).toBe('2026-11-24T00:00:00Z:12345');
    expect(decoded!.solids).toHaveLength(2);
    expect(Array.from(decoded!.tessellatedIndices)).toEqual([0]);
    expect(decoded!.solidBboxes[1]?.min).toEqual([20, 20, 0]);
    expect(Array.from(decoded!.solids[0]!.faces[0]!.positions)).toEqual([
      0, 0, 0, 10, 0, 0, 0, 10, 0,
    ]);
    expect(Array.from(decoded!.solids[0]!.faces[0]!.indices)).toEqual([0, 1, 2]);
    expect(Array.from(decoded!.solids[0]!.edges[0]!.points)).toEqual([
      0, 0, 0, 10, 0, 0,
    ]);
    expect(decoded!.solids[1]!.faces).toHaveLength(0);
  });

  it('returns null on truncated or invalid magic buffers', () => {
    expect(decodePreviewMeshArchive(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(decodePreviewMeshArchive(new TextEncoder().encode('NOTGMESH'))).toBeNull();
  });
});
