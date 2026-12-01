import { describe, expect, it } from 'vitest';
import { circleFrom3Points, circlePolygonPoints, fitCircle } from './circle';

describe('circle calculations', () => {
  it('fits circle in center mode', () => {
    const fitted = fitCircle('center', [[10, 20]], [10, 30]);
    expect(fitted).not.toBeNull();
    expect(fitted?.center).toEqual([10, 20]);
    expect(fitted?.radius).toBeCloseTo(10);
    expect(fitted?.diameter).toBeCloseTo(20);
  });

  it('fits circle in twoPoint mode', () => {
    const fitted = fitCircle('twoPoint', [[0, 0]], [0, 40]);
    expect(fitted).not.toBeNull();
    expect(fitted?.center).toEqual([0, 20]);
    expect(fitted?.radius).toBeCloseTo(20);
    expect(fitted?.diameter).toBeCloseTo(40);
  });

  it('fits circle in threePoint mode', () => {
    // 3 points on circle of radius 10 at origin: (10, 0), (0, 10), (-10, 0)
    const fitted = fitCircle('threePoint', [[10, 0], [0, 10]], [-10, 0]);
    expect(fitted).not.toBeNull();
    expect(fitted?.center[0]).toBeCloseTo(0);
    expect(fitted?.center[1]).toBeCloseTo(0);
    expect(fitted?.radius).toBeCloseTo(10);
    expect(fitted?.diameter).toBeCloseTo(20);
  });

  it('returns null for collinear points in threePoint mode', () => {
    const fitted = circleFrom3Points([0, 0], [5, 5], [10, 10]);
    expect(fitted).toBeNull();
  });

  it('generates 48 polygon vertices around the circle', () => {
    const pts = circlePolygonPoints([0, 0], 10, 48);
    expect(pts).toHaveLength(48);
    // Every point should be at distance 10 from origin
    for (const pt of pts) {
      expect(Math.hypot(pt[0], pt[1])).toBeCloseTo(10);
    }
  });

  it('detects circle from polygon points', async () => {
    const { detectCircle } = await import('../kernel/adapter');
    const pts = circlePolygonPoints([5, 8], 12, 64);
    const detected = detectCircle(pts);
    expect(detected).not.toBeNull();
    expect(detected?.center[0]).toBeCloseTo(5);
    expect(detected?.center[1]).toBeCloseTo(8);
    expect(detected?.radius).toBeCloseTo(12);
  });
});
