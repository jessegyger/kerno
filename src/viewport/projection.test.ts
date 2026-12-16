import { describe, expect, it } from 'vitest';
import { isOrthoFaceDirection, orthoViewHeight, orthoZoomForDistance, perspectiveReach } from './projection';

describe('camera projection switch', () => {
  it('frames the same height in both views, so switching does not jump the part', () => {
    const frustumHeight = 220;
    const fov = 45;
    for (const zoom of [0.25, 1, 4, 40]) {
      const height = orthoViewHeight(frustumHeight, zoom);
      const reach = perspectiveReach(height, fov);
      expect(orthoZoomForDistance(frustumHeight, reach, fov)).toBeCloseTo(zoom, 6);
    }
  });

  it('keeps the isometric default framing at home distance', () => {
    // The orthographic camera starts full frame: 220 mm tall at zoom 1.
    expect(orthoViewHeight(220, 1)).toBeCloseTo(220, 6);
    // A 45 degree lens sits back about 1.2x the height it frames.
    expect(perspectiveReach(220, 45)).toBeCloseTo(265.58, 1);
  });

  it('survives a degenerate zoom or distance without dividing by zero', () => {
    expect(Number.isFinite(orthoViewHeight(220, 0))).toBe(true);
    expect(Number.isFinite(orthoZoomForDistance(220, 0, 45))).toBe(true);
    expect(perspectiveReach(0, 45)).toBeCloseTo(0, 6);
  });

  it('detects cardinal face-on views and tilted sketch plane normals', () => {
    expect(isOrthoFaceDirection(0, 0, 100)).toBe(true);
    expect(isOrthoFaceDirection(0, -50, 0)).toBe(true);
    expect(isOrthoFaceDirection(100, 0.2, 0)).toBe(true);
    expect(isOrthoFaceDirection(1, -1, 1)).toBe(false);
    expect(isOrthoFaceDirection(1, 0, 1)).toBe(false);
    expect(isOrthoFaceDirection(1, 0, 1, [Math.SQRT1_2, 0, Math.SQRT1_2])).toBe(true);
    expect(isOrthoFaceDirection(0, 0, 0)).toBe(false);
  });
});
