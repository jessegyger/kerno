import { describe, expect, it } from 'vitest';
import { faceOutlineUv, unifiedFaceOutlineUv } from './faceOutline';

describe('face outline', () => {
  it('returns the boundary of a triangulated quad', () => {
    const positions = [0, 0, 12, 10, 0, 12, 10, 8, 12, 0, 8, 12];
    const indices = [0, 1, 2, 0, 2, 3];
    const loops = faceOutlineUv(positions, indices, (x, y) => [x, y]);
    expect(loops).toHaveLength(1);
    expect(loops[0]).toHaveLength(4);
    const xs = loops[0].map((point) => point[0]).sort((a, b) => a - b);
    const ys = loops[0].map((point) => point[1]).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(0);
    expect(xs[3]).toBeCloseTo(10);
    expect(ys[0]).toBeCloseTo(0);
    expect(ys[3]).toBeCloseTo(8);
  });

  it('preserves small 0.005 mm outline edges across joined coplanar faces', () => {
    const f1 = {
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
      indices: [0, 1, 2, 0, 2, 3],
    };
    const f2 = {
      positions: [1, 0, 0, 1.005, 0, 0, 1.005, 1, 0, 1, 1, 0],
      indices: [0, 1, 2, 0, 2, 3],
    };
    const loops = unifiedFaceOutlineUv([f1, f2], (x, y) => [x, y]);
    expect(loops).toHaveLength(1);
    expect(loops[0]).toHaveLength(6);
    const xs = loops[0].map((p) => p[0]).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(0, 4);
    expect(xs[2]).toBeCloseTo(1, 4);
    expect(xs[5]).toBeCloseTo(1.005, 4);
  });
});
