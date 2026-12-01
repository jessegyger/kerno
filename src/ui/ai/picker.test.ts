import { describe, expect, it } from 'vitest';
import { marqueeAdds, marqueeSamples } from './picker';

describe('AI picker', () => {
  it('adds with Shift only while picking, and Ctrl always adds', () => {
    expect(marqueeAdds(false, true, false, false)).toBe(false);
    expect(marqueeAdds(true, true, false, false)).toBe(true);
    expect(marqueeAdds(false, false, true, false)).toBe(true);
    expect(marqueeAdds(false, false, false, true)).toBe(true);
    expect(marqueeAdds(true, false, false, false)).toBe(false);
  });

  it('samples the inside of a marquee', () => {
    const points = marqueeSamples({ x0: 0, y0: 0, x1: 40, y1: 40 }, 2, 2);
    expect(points).toHaveLength(4);
    for (const point of points) {
      expect(point.x).toBeGreaterThan(0);
      expect(point.x).toBeLessThan(40);
      expect(point.y).toBeGreaterThan(0);
      expect(point.y).toBeLessThan(40);
    }
    expect(marqueeSamples({ x0: 0, y0: 0, x1: 2, y1: 20 })).toEqual([]);
  });
});
