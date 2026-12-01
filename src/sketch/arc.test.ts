import { describe, it, expect } from 'vitest';
import { arcPeakPoint, fitArc, arcPolygonPoints, arcLiveHeight, arcRadiusHandleUv } from './arc';

describe('arc math', () => {
  it('fits an arc through three points', () => {
    // Semicircle from (0, 0) to (20, 0) through (10, 10): center (10, 0), radius 10
    const fitted = fitArc([0, 0], [20, 0], [10, 10]);
    expect(fitted).toBeDefined();
    expect(fitted!.center[0]).toBeCloseTo(10, 4);
    expect(fitted!.center[1]).toBeCloseTo(0, 4);
    expect(fitted!.radius).toBeCloseTo(10, 4);
  });

  it('computes peak point along chord normal', () => {
    const a: [number, number] = [0, 0];
    const b: [number, number] = [20, 0];
    const peak = arcPeakPoint(a, b, [10, 5]);
    expect(peak).toBeDefined();
    expect(peak![0]).toBeCloseTo(10, 4);
    expect(peak![1]).toBeCloseTo(5, 4);
  });

  it('samples smooth points along the arc', () => {
    const pts = arcPolygonPoints([0, 0], [20, 0], [10, 10], 48);
    expect(pts.length).toBeGreaterThanOrEqual(8);
    // Start point
    expect(pts[0][0]).toBeCloseTo(0, 4);
    expect(pts[0][1]).toBeCloseTo(0, 4);
    // End point
    expect(pts[pts.length - 1][0]).toBeCloseTo(20, 4);
    expect(pts[pts.length - 1][1]).toBeCloseTo(0, 4);
    // Middle point should have y close to 10
    const midIndex = Math.floor(pts.length / 2);
    expect(pts[midIndex][1]).toBeCloseTo(10, 1);
  });

  it('computes live height from chord center to peak', () => {
    const a: [number, number] = [0, 0];
    const b: [number, number] = [20, 0];
    const h = arcLiveHeight(a, b, [10, 7.5]);
    expect(h).toBeCloseTo(7.5, 4);
  });

  it('places the radius handle at the angular midpoint of the arc, not the center', () => {
    // Quarter arc: center (0,0), r=10, from 90° to 0° (CW: end < start)
    const mid = arcRadiusHandleUv([0, 0, 10, Math.PI / 2, 0]);
    expect(mid).toBeDefined();
    expect(mid![0]).toBeCloseTo(10 / Math.SQRT2, 4);
    expect(mid![1]).toBeCloseTo(10 / Math.SQRT2, 4);
  });

  it('keeps the radius handle on the swept side for CW and CCW without flipping', () => {
    const ccw = arcRadiusHandleUv([0, 0, 10, 0, Math.PI / 2]);
    expect(ccw![0]).toBeCloseTo(10 / Math.SQRT2, 4);
    expect(ccw![1]).toBeCloseTo(10 / Math.SQRT2, 4);

    const cw = arcRadiusHandleUv([0, 0, 10, Math.PI / 2, 0]);
    expect(cw![0]).toBeCloseTo(10 / Math.SQRT2, 4);
    expect(cw![1]).toBeCloseTo(10 / Math.SQRT2, 4);

    // Same CW geometry with unwrapped end angle past 0 — still one stable mid
    const cwUnwrapped = arcRadiusHandleUv([0, 0, 10, Math.PI / 2, Math.PI / 2 - Math.PI / 2]);
    expect(cwUnwrapped![0]).toBeCloseTo(cw![0], 6);
    expect(cwUnwrapped![1]).toBeCloseTo(cw![1], 6);
  });
});
