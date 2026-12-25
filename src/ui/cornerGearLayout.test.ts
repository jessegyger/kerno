import { describe, expect, it } from 'vitest';
import {
  ARC_END_DEG,
  ARC_START_DEG,
  menuItemAngleDeg,
  menuItemAngleDeltas,
  menuItemOffset,
} from './cornerGearLayout';

describe('cornerGearLayout', () => {
  it('spaces N items with equal angular deltas (formula)', () => {
    for (const n of [2, 3, 4, 5, 8]) {
      const deltas = menuItemAngleDeltas(n);
      expect(deltas.length).toBe(n - 1);
      const step = (ARC_END_DEG - ARC_START_DEG) / (n - 1);
      for (const d of deltas) {
        expect(d).toBeCloseTo(step, 10);
      }
      expect(menuItemAngleDeg(0, n)).toBeCloseTo(ARC_START_DEG, 10);
      expect(menuItemAngleDeg(n - 1, n)).toBeCloseTo(ARC_END_DEG, 10);
    }
  });

  it('centers a single item on the arc', () => {
    expect(menuItemAngleDeg(0, 1)).toBeCloseTo((ARC_START_DEG + ARC_END_DEG) / 2, 10);
  });

  it('keeps 4-item offsets on-screen with non-overlapping chips (desktop & narrow)', () => {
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
      // Adjacent chips must not overlap vertically
      for (let i = 0; i < pts.length - 1; i++) {
        expect(pts[i + 1].dy - pts[i].dy).toBeGreaterThan(chipHalfH * 2);
      }
      // Equal chords (same R + equal Δθ)
      const d01 = Math.hypot(pts[0].dx - pts[1].dx, pts[0].dy - pts[1].dy);
      const d12 = Math.hypot(pts[1].dx - pts[2].dx, pts[1].dy - pts[2].dy);
      const d23 = Math.hypot(pts[2].dx - pts[3].dx, pts[2].dy - pts[3].dy);
      expect(d01).toBeCloseTo(d12, 6);
      expect(d12).toBeCloseTo(d23, 6);
    }
    expect(menuItemAngleDeg(0, 4)).toBeCloseTo(175, 10);
    expect(menuItemAngleDeg(1, 4)).toBeCloseTo(200, 10);
    expect(menuItemAngleDeg(2, 4)).toBeCloseTo(225, 10);
    expect(menuItemAngleDeg(3, 4)).toBeCloseTo(250, 10);
  });
});
