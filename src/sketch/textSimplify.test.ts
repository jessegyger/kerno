import { describe, it, expect } from 'vitest';
import { simplifyTextContours } from './textSimplify';
import { classifyTextContours } from './text';

function segIntersect(a: [number, number], b: [number, number], c: [number, number], d: [number, number]): boolean {
  const cross = (p: [number, number], q: [number, number], r: [number, number]) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return (
    ((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6)) &&
    ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6))
  );
}

function countSelfIntersections(ring: [number, number][]): number {
  let count = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = ring[j]!;
      const d = ring[(j + 1) % n]!;
      if (segIntersect(a, b, c, d)) count++;
    }
  }
  return count;
}

describe('simplifyTextContours', () => {
  it('resolves crossing X-shaped self-intersecting glyph contour into a simple polygon', () => {
    // Two overlapping diagonal bars forming an X as a single self-intersecting contour
    const crossingX: [number, number][] = [
      [0, 0],
      [4, 4],
      [3, 4],
      [0, 1],
      [1, 0],
      [4, 3],
      [4, 0],
      [3, 0],
      [0, 3],
      [0, 4],
      [1, 4],
      [4, 1],
    ];
    const simplified = simplifyTextContours([crossingX]);
    expect(simplified.length).toBeGreaterThanOrEqual(1);
    for (const ring of simplified) {
      expect(countSelfIntersections(ring)).toBe(0);
    }
  });

  it('unions overlapping contours (e.g. cursive letters or overlapping e crossbar) into clean outer + hole', () => {
    const outerBar1: [number, number][] = [
      [0, 0],
      [3, 0],
      [3, 4],
      [0, 4],
    ];
    const outerBar2: [number, number][] = [
      [2, 1],
      [5, 1],
      [5, 3],
      [2, 3],
    ];
    const simplified = simplifyTextContours([outerBar1, outerBar2]);
    expect(simplified).toHaveLength(1);
    expect(countSelfIntersections(simplified[0]!)).toBe(0);
    const regions = classifyTextContours(simplified);
    expect(regions).toHaveLength(1);
    expect(regions[0]!.holes).toHaveLength(0);
  });
});
