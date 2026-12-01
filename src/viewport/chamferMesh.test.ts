import { describe, expect, it } from 'vitest';
import { createEmptyNameTable } from '../core/naming/names';
import type { TessellatedSolid } from '../kernel/adapter';
import { chamferEdgeRef } from '../solid/chamfer';
import { buildChamferPreview } from './chamferMesh';

function dummySig() {
  return {
    entity: 'edge' as const,
    geomType: 'line' as const,
    frame: [0, 0, 0],
    centroid: [0, 0, 0] as [number, number, number],
    size: 0,
    bbox: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number],
    neighborNames: [],
  };
}

function makeCubeSolid(size = 20): TessellatedSolid {
  const s = size;
  return {
    bodyId: 'body_main',
    faces: [
      {
        faceName: 'box.cap.end',
        geomType: 'plane',
        positions: new Float32Array([0, 0, s, s, 0, s, s, s, s, 0, s, s]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      {
        faceName: 'box.side.front',
        geomType: 'plane',
        positions: new Float32Array([0, s, 0, s, s, 0, s, s, s, 0, s, s]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      {
        faceName: 'box.side.right',
        geomType: 'plane',
        positions: new Float32Array([s, 0, 0, s, s, 0, s, s, s, s, 0, s]),
        normals: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      {
        faceName: 'box.side.left',
        geomType: 'plane',
        positions: new Float32Array([0, 0, 0, 0, s, 0, 0, s, s, 0, 0, s]),
        normals: new Float32Array([-1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      {
        faceName: 'box.side.back',
        geomType: 'plane',
        positions: new Float32Array([0, 0, 0, s, 0, 0, s, 0, s, 0, 0, s]),
        normals: new Float32Array([0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      {
        faceName: 'box.cap.start',
        geomType: 'plane',
        positions: new Float32Array([0, 0, 0, s, 0, 0, s, s, 0, 0, s, 0]),
        normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
    ],
    edges: [
      { edgeName: 'E{box.cap.end | box.side.front}', points: new Float32Array([0, s, s, s, s, s]) },
      { edgeName: 'E{box.cap.end | box.side.right}', points: new Float32Array([s, 0, s, s, s, s]) },
      { edgeName: 'E{box.side.front | box.side.right}', points: new Float32Array([s, s, 0, s, s, s]) },
    ],
    volume: s * s * s,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: createEmptyNameTable(),
  };
}

describe('chamferMesh preview builder', () => {
  it('builds flat-bevel geometry, convex mask segments, and rails in equal mode', () => {
    const solid = makeCubeSolid(20);
    const ref = chamferEdgeRef('body_main', 'E{box.cap.end | box.side.front}', dummySig());

    const built = buildChamferPreview([ref], [solid], 3, 3, 'equal');
    const pos = built.geometry.getAttribute('position');
    expect(pos).toBeDefined();
    expect(pos.count).toBe(4);
    expect(built.convexSegments).toHaveLength(1);
    expect(built.convexSegments[0].kind).toBe('chamfer');
    expect(built.convexSegments[0].dA).toBe(3);
    expect(built.convexSegments[0].dB).toBe(3);
    expect(built.linePositions.length).toBeGreaterThanOrEqual(12);
    expect(built.swapBadges).toHaveLength(0);
    expect(built.hiddenEdges.get('body_main')?.has('E{box.cap.end | box.side.front}')).toBe(true);
  });

  it('builds asymmetric bevel, swap badges, and respects per-edge swapped flags in twoDistance mode', () => {
    const solid = makeCubeSolid(20);
    const ref = chamferEdgeRef('body_main', 'E{box.cap.end | box.side.front}', dummySig());

    const unswapped = buildChamferPreview([ref], [solid], 2, 6, 'twoDistance', [false]);
    expect(unswapped.convexSegments[0].dA).toBe(2);
    expect(unswapped.convexSegments[0].dB).toBe(6);
    expect(unswapped.swapBadges).toHaveLength(1);
    expect(unswapped.swapBadges[0].swapped).toBe(false);

    const swapped = buildChamferPreview([ref], [solid], 2, 6, 'twoDistance', [true]);
    expect(swapped.convexSegments[0].dA).toBe(6);
    expect(swapped.convexSegments[0].dB).toBe(2);
    expect(swapped.swapBadges).toHaveLength(1);
    expect(swapped.swapBadges[0].swapped).toBe(true);
  });

  it('builds watertight 3-edge corner patch where 3 chamfered edges meet', () => {
    const solid = makeCubeSolid(20);
    const refs = [
      chamferEdgeRef('body_main', 'E{box.cap.end | box.side.front}', dummySig()),
      chamferEdgeRef('body_main', 'E{box.cap.end | box.side.right}', dummySig()),
      chamferEdgeRef('body_main', 'E{box.side.front | box.side.right}', dummySig()),
    ];

    const built = buildChamferPreview(refs, [solid], 4, 4, 'equal');
    const pos = built.geometry.getAttribute('position');
    // 3 edge bevel quads (4 verts each = 12) + 1 corner triangle (3 verts) = 15 verts
    expect(pos.count).toBe(15);
  });
});
