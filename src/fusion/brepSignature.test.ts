import { describe, expect, it } from 'vitest';
import type { TessellatedFaceMesh, TessellatedSolid } from '../kernel/adapter';
import { compareBrepSignature, computeBrepSignature } from './brepSignature';

function makeFace(
  geomType: string,
  area: number,
  centroid: [number, number, number],
  bbox: [number, number, number, number, number, number],
): TessellatedFaceMesh {
  return {
    faceName: '',
    geomType,
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    indices: new Uint32Array(0),
    signature: {
      entity: 'face',
      geomType: geomType as NonNullable<TessellatedFaceMesh['signature']>['geomType'],
      frame: [centroid[0], centroid[1], centroid[2], 0, 0, 1],
      centroid,
      size: area,
      bbox,
      neighborNames: [],
    },
  };
}

function makeSolid(volume: number, edgeCount: number, faces: TessellatedFaceMesh[]): TessellatedSolid {
  return {
    bodyId: 'b1',
    volume,
    faces,
    edges: Array.from({ length: edgeCount }, (_, i) => ({
      edgeName: `e${i}`,
      points: new Float32Array(0),
    })),
    memory: {} as TessellatedSolid['memory'],
    nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
  };
}

describe('B-Rep geometric signature', () => {
  const baseFaces = [
    makeFace('plane', 100, [0, 0, 5], [-5, -5, 5, 5, 5, 5]),
    makeFace('plane', 100, [0, 0, -5], [-5, -5, -5, 5, 5, -5]),
    makeFace('cylinder', 31.416, [0, 0, 0], [-1, -1, -5, 1, 1, 5]),
  ];

  it('passes for identical solids even when faces are reordered', () => {
    const a = computeBrepSignature([makeSolid(968.584, 12, baseFaces)]);
    const b = computeBrepSignature([makeSolid(968.584, 12, [...baseFaces].reverse())]);
    expect(compareBrepSignature(a, b)).toEqual({ ok: true, diffs: [] });
  });

  it('catches a tiny sliver face even when volume is unchanged', () => {
    const expected = computeBrepSignature([makeSolid(968.584, 12, baseFaces)]);
    const withSliver = computeBrepSignature([
      makeSolid(968.584, 13, [
        ...baseFaces,
        makeFace('bspline', 0.04, [4.9, 4.9, 5], [4.8, 4.8, 5, 5, 5, 5]),
      ]),
    ]);
    const diff = compareBrepSignature(withSliver, expected);
    expect(diff.ok).toBe(false);
    expect(diff.diffs.some((d) => d.includes('faceCount'))).toBe(true);
    expect(diff.diffs.some((d) => d.includes('unexpected extra bspline face'))).toBe(true);
  });

  it('catches an overhanging or shifted fillet face even with identical volume & counts', () => {
    const expected = computeBrepSignature([makeSolid(968.584, 12, baseFaces)]);
    const shifted = computeBrepSignature([
      makeSolid(968.584, 12, [
        baseFaces[0]!,
        baseFaces[1]!,
        makeFace('cylinder', 31.416, [0, 0, 0.25], [-1, -1, -5, 1, 1, 5.25]),
      ]),
    ]);
    const diff = compareBrepSignature(shifted, expected);
    expect(diff.ok).toBe(false);
    expect(diff.diffs.some((d) => d.includes('cylinder face drifted'))).toBe(true);
  });

  it('catches a surface geomType fallback (cylinder -> bspline)', () => {
    const expected = computeBrepSignature([makeSolid(968.584, 12, baseFaces)]);
    const fallback = computeBrepSignature([
      makeSolid(968.584, 12, [
        baseFaces[0]!,
        baseFaces[1]!,
        makeFace('bspline', 31.416, [0, 0, 0], [-1, -1, -5, 1, 1, 5]),
      ]),
    ]);
    const diff = compareBrepSignature(fallback, expected);
    expect(diff.ok).toBe(false);
    expect(diff.diffs.some((d) => d.includes('geomType "bspline"'))).toBe(true);
  });
});
