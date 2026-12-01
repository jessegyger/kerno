import { describe, expect, it } from 'vitest';
import { rectangleCorners, rectangleHasArea, rectangleSize } from './rectangle';

describe('rectangle', () => {
  it('uses the two clicks as opposite corners', () => {
    expect(rectangleCorners('corner', [0, 0], [30, 10])).toEqual([
      [0, 0],
      [30, 0],
      [30, 10],
      [0, 10],
    ]);
    expect(rectangleSize('corner', [0, 0], [30, -10])).toEqual({ width: 30, height: 10 });
  });

  it('grows both ways from the center', () => {
    expect(rectangleCorners('center', [10, 10], [25, 16])).toEqual([
      [-5, 4],
      [25, 4],
      [25, 16],
      [-5, 16],
    ]);
    expect(rectangleSize('center', [10, 10], [25, 16])).toEqual({ width: 30, height: 12 });
  });

  it('keeps thin and flipped previews instead of blanking through zero', () => {
    expect(rectangleCorners('corner', [0, 0], [30, 0])).toEqual([
      [0, 0],
      [30, 0],
      [30, 0],
      [0, 0],
    ]);
    expect(rectangleCorners('corner', [0, 0], [30, 0.05])).toEqual([
      [0, 0],
      [30, 0],
      [30, 0.05],
      [0, 0.05],
    ]);
    expect(rectangleCorners('corner', [0, 0], [30, -0.05])).toEqual([
      [0, -0.05],
      [30, -0.05],
      [30, 0],
      [0, 0],
    ]);
    expect(rectangleSize('corner', [0, 0], [40, 0.4])).toEqual({ width: 40, height: 0.4 });
    expect(rectangleHasArea('corner', [0, 0], [30, 0])).toBe(false);
    expect(rectangleHasArea('corner', [0, 0], [30, 0.05])).toBe(true);
    expect(rectangleCorners('corner', [0, 0], [0, 0])).toBeNull();
    expect(rectangleCorners('center', [0, 0], [0, 0])).toBeNull();
  });
});
