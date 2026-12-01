import { describe, expect, it } from 'vitest';
import { ellipseAxis, ellipseFrame, ellipseMinorAt, ellipseMinorHandle, ellipsePointAt, ellipsePolygonPoints } from './ellipse';

describe('ellipse geometry', () => {
  it('reads the major axis as a center, a half length, and a direction', () => {
    const axis = ellipseAxis([0, 0], [20, 0])!;
    expect(axis.center).toEqual([10, 0]);
    expect(axis.a).toBeCloseTo(10, 6);
    expect(axis.u[0]).toBeCloseTo(1, 6);
    expect(axis.u[1]).toBeCloseTo(0, 6);
  });

  it('has no axis when the two ends sit on each other', () => {
    expect(ellipseAxis([5, 5], [5, 5])).toBeNull();
    expect(ellipseFrame([5, 5], [5, 5], 3)).toBeNull();
  });

  it('takes the minor radius as the distance off the axis, whichever side the pick is on', () => {
    expect(ellipseMinorAt([0, 0], [20, 0], [10, 6])).toBeCloseTo(6, 6);
    expect(ellipseMinorAt([0, 0], [20, 0], [10, -6])).toBeCloseTo(6, 6);
    expect(ellipseMinorAt([0, 0], [0, 20], [4, 10])).toBeCloseTo(4, 6);
  });

  it('touches the major ends and the minor handle', () => {
    const frame = ellipseFrame([0, 0], [20, 0], 6)!;
    expect(ellipsePointAt(frame, 0)[0]).toBeCloseTo(20, 6);
    expect(ellipsePointAt(frame, 0)[1]).toBeCloseTo(0, 6);
    expect(ellipsePointAt(frame, 0.25)[0]).toBeCloseTo(10, 6);
    expect(ellipsePointAt(frame, 0.25)[1]).toBeCloseTo(6, 6);
    expect(ellipsePointAt(frame, 0.5)[0]).toBeCloseTo(0, 6);

    const handle = ellipseMinorHandle([0, 0], [20, 0], 6, 1)!;
    expect(handle[0]).toBeCloseTo(10, 6);
    expect(handle[1]).toBeCloseTo(6, 6);
  });

  it('tessellates one closed loop whose points all sit on the curve', () => {
    const poly = ellipsePolygonPoints([0, 0], [20, 0], 6, 64);
    expect(poly).toHaveLength(64);
    for (const [u, v] of poly) {
      const du = (u - 10) / 10;
      const dv = v / 6;
      expect(du * du + dv * dv).toBeCloseTo(1, 6);
    }
    // Closed, so the first point is not repeated.
    expect(Math.hypot(poly[0][0] - poly[poly.length - 1][0], poly[0][1] - poly[poly.length - 1][1])).toBeGreaterThan(0.01);
  });
});
