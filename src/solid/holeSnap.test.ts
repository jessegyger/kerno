import { describe, expect, it } from 'vitest';
import { snapHoleAlongAxis, snapHolePoint } from './holeSnap';

const points = [
  { at: [10, 0, 0] as [number, number, number], kind: 'sketchPoint' as const },
  { at: [0, 4, 0] as [number, number, number], kind: 'midpoint' as const },
];
const segments = [{ a: [0, 0, 0] as [number, number, number], b: [20, 0, 0] as [number, number, number] }];

describe('hole snap', () => {
  it('prefers a sketch point, a midpoint, then a point along a sketch', () => {
    expect(snapHolePoint([10.2, 0.2, 0], points, segments, 1)?.kind).toBe('sketchPoint');
    expect(snapHolePoint([0.1, 4.2, 0], points, segments, 1)?.kind).toBe('midpoint');
    const along = snapHolePoint([7, 0.3, 0], points, segments, 1);
    expect(along?.kind).toBe('onSketch');
    expect(along?.at[0]).toBeCloseTo(7);
    expect(along?.at[1]).toBeCloseTo(0);
    expect(snapHolePoint([7, 5, 0], points, segments, 1)).toBeNull();
  });

  it('keeps an axis drag on that axis, then snaps', () => {
    const hit = snapHoleAlongAxis([10, 8, 3], [0, 0, 0], [1, 0, 0], points, segments, 1);
    expect(hit.at[1]).toBeCloseTo(0);
    expect(hit.at[2]).toBeCloseTo(0);
    expect(hit.kind).toBe('sketchPoint');
    expect(hit.at[0]).toBeCloseTo(10);
  });
});
