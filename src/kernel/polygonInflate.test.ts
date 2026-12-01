import { describe, expect, it } from 'vitest';
import { inflatePolygon } from './polygonInflate';

const SQUARE: [number, number][] = [
  [0, 0],
  [40, 0],
  [40, 20],
  [0, 20],
];

function bounds(uv: readonly [number, number][]): { minX: number; maxX: number; minY: number; maxY: number } {
  return {
    minX: Math.min(...uv.map(([x]) => x)),
    maxX: Math.max(...uv.map(([x]) => x)),
    minY: Math.min(...uv.map(([, y]) => y)),
    maxY: Math.max(...uv.map(([, y]) => y)),
  };
}

describe('inflatePolygon', () => {
  it('grows a rectangle by the distance on every side', () => {
    const grown = inflatePolygon(SQUARE, 0.05);
    const box = bounds(grown);
    expect(box.minX).toBeCloseTo(-0.05, 2);
    expect(box.maxX).toBeCloseTo(40.05, 2);
    expect(box.minY).toBeCloseTo(-0.05, 2);
    expect(box.maxY).toBeCloseTo(20.05, 2);
  });

  it('shrinks a rectangle by the distance', () => {
    const shrunk = inflatePolygon(SQUARE, -0.05);
    const box = bounds(shrunk);
    expect(box.minX).toBeCloseTo(0.05, 2);
    expect(box.maxX).toBeCloseTo(39.95, 2);
  });

  it('leaves the outline alone when it would collapse', () => {
    const tiny: [number, number][] = [
      [0, 0],
      [0.02, 0],
      [0.02, 0.02],
    ];
    expect(inflatePolygon(tiny, -1).length).toBeGreaterThanOrEqual(3);
  });

  it('is a no-op for zero', () => {
    expect(inflatePolygon(SQUARE, 0)).toEqual(SQUARE);
  });
});
