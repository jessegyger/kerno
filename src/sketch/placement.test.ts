import { describe, expect, it } from 'vitest';
import { placementOnFace } from './placement';

describe('face sketch plane', () => {
  it('keeps a drafted face on its own angle', () => {
    const tilt = (12 * Math.PI) / 180;
    const normal: [number, number, number] = [0, Math.sin(tilt), Math.cos(tilt)];
    const built = placementOnFace([0, 10, 10], normal);
    expect(built.placement.normal[1]).toBeCloseTo(normal[1], 5);
    expect(built.placement.normal[2]).toBeCloseTo(normal[2], 5);
  });

  it('keeps a 45 degree face on that face', () => {
    const s = Math.SQRT1_2;
    const built = placementOnFace([0, 0, 0], [0, s, s]);
    expect(built.placement.normal[1]).toBeCloseTo(s, 5);
    expect(built.placement.normal[2]).toBeCloseTo(s, 5);
    const dot =
      built.placement.normal[0] * 0 + built.placement.normal[1] * s + built.placement.normal[2] * s;
    expect(dot).toBeCloseTo(1, 5);
  });

  it('snaps a true top face onto +Z', () => {
    const built = placementOnFace([4, 5, 12], [0.0001, 0, 0.999999]);
    expect(built.plane).toBe('xy');
    expect(built.placement.normal).toEqual([0, 0, 1]);
    expect(built.placement.origin).toEqual([4, 5, 12]);
  });
});
