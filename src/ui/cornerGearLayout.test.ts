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

  it('keeps 3-item offsets on-screen for a top-right hub inset', () => {
    const hubInset = 40;
    const radius = 170;
    const chipHalfW = 66;
    const chipHalfH = 18;
    const maxBottom = 220;
    for (let i = 0; i < 3; i++) {
      const { dx, dy, deg } = menuItemOffset(i, 3, radius);
      const fromRight = hubInset + dx;
      const fromTop = hubInset + dy;
      expect(deg).toBeGreaterThanOrEqual(ARC_START_DEG - 0.01);
      expect(deg).toBeLessThanOrEqual(ARC_END_DEG + 0.01);
      expect(fromRight - chipHalfW).toBeGreaterThanOrEqual(2);
      expect(fromTop - chipHalfH).toBeGreaterThanOrEqual(2);
      expect(fromTop + chipHalfH).toBeLessThanOrEqual(maxBottom);
    }
    // Equal chords (same R + equal Δθ)
    const a = menuItemOffset(0, 3, radius);
    const b = menuItemOffset(1, 3, radius);
    const c = menuItemOffset(2, 3, radius);
    expect(a.deg).toBeCloseTo(175, 10);
    expect(b.deg).toBeCloseTo(200, 10);
    expect(c.deg).toBeCloseTo(225, 10);
    const d01 = Math.hypot(a.dx - b.dx, a.dy - b.dy);
    const d12 = Math.hypot(b.dx - c.dx, b.dy - c.dy);
    expect(d01).toBeCloseTo(d12, 6);
  });
});
