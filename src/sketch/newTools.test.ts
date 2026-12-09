import { describe, expect, it } from 'vitest';
import {
  threePointRectangleCorners,
  threePointRectangleHasArea,
  threePointRectangleSize,
} from './rectangle';
import {
  fitThreeTangentCircle,
  fitTwoTangentCircle,
  type TangentCurve2D,
} from './circle';

describe('3-Point Rectangle geometry', () => {
  it('computes a rotated rectangle from p1, p2, and perpendicular p3', () => {
    // 45-degree edge from (0,0) to (10,10), length = 10*sqrt(2)
    const p1: [number, number] = [0, 0];
    const p2: [number, number] = [10, 10];
    // Perpendicular offset of 5*sqrt(2) in (-1, 1)/sqrt(2) direction -> (-5, 5)
    const p3: [number, number] = [5, 15];
    const corners = threePointRectangleCorners(p1, p2, p3);
    expect(corners).not.toBeNull();
    expect(corners!).toHaveLength(4);
    expect(corners![0][0]).toBeCloseTo(0, 6);
    expect(corners![0][1]).toBeCloseTo(0, 6);
    expect(corners![1][0]).toBeCloseTo(10, 6);
    expect(corners![1][1]).toBeCloseTo(10, 6);
    expect(corners![2][0]).toBeCloseTo(5, 6);
    expect(corners![2][1]).toBeCloseTo(15, 6);
    expect(corners![3][0]).toBeCloseTo(-5, 6);
    expect(corners![3][1]).toBeCloseTo(5, 6);

    const size = threePointRectangleSize(p1, p2, p3);
    expect(size.width).toBeCloseTo(Math.SQRT2 * 10, 5);
    expect(size.height).toBeCloseTo(Math.SQRT2 * 5, 5);
    expect(threePointRectangleHasArea(p1, p2, p3)).toBe(true);
  });

  it('rejects zero-height or degenerate first edge', () => {
    expect(threePointRectangleCorners([0, 0], [0, 0], [5, 5])).toBeNull();
    expect(threePointRectangleHasArea([0, 0], [10, 0], [20, 0])).toBe(false);
  });
});

describe('2-Tangent Circle solver', () => {
  it('fits a circle tangent to two perpendicular lines (interactive and fixed radius)', () => {
    const l1: TangentCurve2D = { kind: 'line', id: 'l1', a: [0, 0], b: [20, 0] };
    const l2: TangentCurve2D = { kind: 'line', id: 'l2', a: [0, 0], b: [0, 20] };

    const interactive = fitTwoTangentCircle(l1, l2, [6, 6]);
    expect(interactive).not.toBeNull();
    expect(interactive!.center[0]).toBeCloseTo(6, 5);
    expect(interactive!.center[1]).toBeCloseTo(6, 5);
    expect(interactive!.radius).toBeCloseTo(6, 5);

    const fixed = fitTwoTangentCircle(l1, l2, [10, 10], 4);
    expect(fixed).not.toBeNull();
    expect(fixed!.center[0]).toBeCloseTo(4, 5);
    expect(fixed!.center[1]).toBeCloseTo(4, 5);
    expect(fixed!.radius).toBeCloseTo(4, 5);
  });

  it('fits a circle between two parallel lines', () => {
    const l1: TangentCurve2D = { kind: 'line', id: 'l1', a: [0, 0], b: [20, 0] };
    const l2: TangentCurve2D = { kind: 'line', id: 'l2', a: [0, 10], b: [20, 10] };
    const sol = fitTwoTangentCircle(l1, l2, [8, 4]);
    expect(sol).not.toBeNull();
    expect(sol!.center[0]).toBeCloseTo(8, 5);
    expect(sol!.center[1]).toBeCloseTo(5, 5);
    expect(sol!.radius).toBeCloseTo(5, 5);
  });

  it('fits a circle tangent to a line and a circle with fixed radius', () => {
    const l1: TangentCurve2D = { kind: 'line', id: 'l1', a: [-20, 0], b: [20, 0] };
    const c1: TangentCurve2D = { kind: 'circle', id: 'c1', center: [0, 10], radius: 5 };
    // Circle of radius 2.5 sitting at (0, 2.5) is tangent to y=0 and to (0,10,r=5) since dist = 7.5 = 5 + 2.5
    const sol = fitTwoTangentCircle(l1, c1, [0, 2.5], 2.5);
    expect(sol).not.toBeNull();
    expect(sol!.center[0]).toBeCloseTo(0, 4);
    expect(sol!.center[1]).toBeCloseTo(2.5, 4);
    expect(sol!.radius).toBeCloseTo(2.5, 4);
  });
});

describe('3-Tangent Circle solver (Apollonius)', () => {
  it('computes the exact incircle of a 3-4-5 right triangle', () => {
    // Vertices (0,0), (30,0), (0,40): inradius = (30 + 40 - 50) / 2 = 10, center = (10, 10)
    const l1: TangentCurve2D = { kind: 'line', id: 'l1', a: [0, 0], b: [30, 0] };
    const l2: TangentCurve2D = { kind: 'line', id: 'l2', a: [0, 0], b: [0, 40] };
    const l3: TangentCurve2D = { kind: 'line', id: 'l3', a: [30, 0], b: [0, 40] };
    const sol = fitThreeTangentCircle(l1, l2, l3, [10, 10]);
    expect(sol).not.toBeNull();
    expect(sol!.center[0]).toBeCloseTo(10, 5);
    expect(sol!.center[1]).toBeCloseTo(10, 5);
    expect(sol!.radius).toBeCloseTo(10, 5);
  });

  it('computes the inner Soddy circle tangent to three mutually tangent circles', () => {
    // Three circles of radius 10 centered at vertices of equilateral triangle of side 20
    const s = 20;
    const h = (Math.sqrt(3) / 2) * s;
    const c1: TangentCurve2D = { kind: 'circle', id: 'c1', center: [0, 0], radius: 10 };
    const c2: TangentCurve2D = { kind: 'circle', id: 'c2', center: [s, 0], radius: 10 };
    const c3: TangentCurve2D = { kind: 'circle', id: 'c3', center: [s / 2, h], radius: 10 };
    const centroid: [number, number] = [s / 2, h / 3];
    const sol = fitThreeTangentCircle(c1, c2, c3, centroid);
    expect(sol).not.toBeNull();
    // Distance from centroid to each vertex is s / sqrt(3) = 20 / sqrt(3) ~= 11.547005; inner tangent radius = 11.547005 - 10 = 1.547005
    expect(sol!.center[0]).toBeCloseTo(centroid[0], 4);
    expect(sol!.center[1]).toBeCloseTo(centroid[1], 4);
    expect(sol!.radius).toBeCloseTo(20 / Math.sqrt(3) - 10, 4);
  });
});
