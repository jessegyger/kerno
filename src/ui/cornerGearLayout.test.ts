import { describe, expect, it } from 'vitest';
import {
  ARC_END_DEG,
  ARC_START_DEG,
  menuItemAngleDeg,
  menuItemAngleDeltas,
  menuItemOffset,
} from './cornerGearLayout';

describe('cornerGearLayout', () => {
  it('places N items on the exact circle with equal vertical spacing between horizontal pills', () => {
    for (const n of [2, 3, 4, 5, 8]) {
      const pts = Array.from({ length: n }, (_, i) => menuItemOffset(i, n, 186));
      expect(pts[0].deg).toBeCloseTo(ARC_START_DEG, 8);
      expect(pts[n - 1].deg).toBeCloseTo(ARC_END_DEG, 8);
      const expectedDy = (pts[n - 1].dy - pts[0].dy) / (n - 1);
      for (let i = 0; i < n; i++) {
        expect(Math.hypot(pts[i].dx, pts[i].dy)).toBeCloseTo(186, 6);
        if (i < n - 1) {
          expect(pts[i + 1].dy - pts[i].dy).toBeCloseTo(expectedDy, 6);
        }
      }
      const deltas = menuItemAngleDeltas(n);
      expect(deltas.length).toBe(n - 1);
      for (const d of deltas) expect(d).toBeGreaterThan(0);
    }
  });

  it('centers a single item vertically on the arc', () => {
    const mid = menuItemOffset(0, 1, 186);
    const start = menuItemOffset(0, 2, 186);
    const end = menuItemOffset(1, 2, 186);
    expect(mid.dy).toBeCloseTo((start.dy + end.dy) / 2, 6);
    expect(Math.hypot(mid.dx, mid.dy)).toBeCloseTo(186, 6);
  });

  it('keeps 4-item offsets on-screen with uniform non-overlapping pill gaps (desktop & narrow)', () => {
    const chipHalfW = 66;
    const chipHalfH = 18;
    const configs = [
      { hubInset: 40, radius: 186, maxBottom: 260 },
      { hubInset: 34, radius: 156, maxBottom: 220 },
    ];
    for (const { hubInset, radius, maxBottom } of configs) {
      const pts = Array.from({ length: 4 }, (_, i) => menuItemOffset(i, 4, radius));
      for (const { dx, dy, deg } of pts) {
        const fromRight = hubInset + dx;
        const fromTop = hubInset + dy;
        expect(deg).toBeGreaterThanOrEqual(ARC_START_DEG - 0.01);
        expect(deg).toBeLessThanOrEqual(ARC_END_DEG + 0.01);
        expect(fromRight - chipHalfW).toBeGreaterThanOrEqual(2);
        expect(fromTop - chipHalfH).toBeGreaterThanOrEqual(2);
        expect(fromTop + chipHalfH).toBeLessThanOrEqual(maxBottom);
      }
      // Every adjacent pair has identical vertical spacing (> pill height)
      const dy01 = pts[1].dy - pts[0].dy;
      const dy12 = pts[2].dy - pts[1].dy;
      const dy23 = pts[3].dy - pts[2].dy;
      expect(dy01).toBeGreaterThan(chipHalfH * 2);
      expect(dy01).toBeCloseTo(dy12, 6);
      expect(dy12).toBeCloseTo(dy23, 6);
    }
  });
});
