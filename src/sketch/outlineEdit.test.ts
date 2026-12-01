import { describe, expect, it } from 'vitest';
import { emptyOutlineState, filletCorner, resolveOutline } from './outlineEdit';

const box: [number, number][] = [
  [0, 0],
  [10, 0],
  [10, 8],
  [0, 8],
];

describe('outline edits', () => {
  it('sizes a loop from vertex dimensions and keeps it closed', () => {
    const state = emptyOutlineState([box]);
    state.constraints = [
      { loop: 0, kind: 'horizontal', segments: [0] },
      { loop: 0, kind: 'vertical', segments: [1] },
    ];
    state.dimensions = [
      { loop: 0, kind: 'horizontalDistance', a: 0, b: 1, expr: { expr: '50', unit: 'length' } },
      { loop: 0, kind: 'verticalDistance', a: 1, b: 2, expr: { expr: '40 mm', unit: 'length' } },
    ];
    const [loop] = resolveOutline(state);
    expect(loop[1][0]).toBeCloseTo(50);
    expect(loop[1][1]).toBeCloseTo(0);
    expect(loop[2][1]).toBeCloseTo(40);
    expect(loop).toHaveLength(4);
  });

  it('fillets an outline corner by segment index without dropping the loop', () => {
    const state = emptyOutlineState([box]);
    state.fillets = [{ loop: 0, segmentIndex: 0, distance1: 2 }];
    const [loop] = resolveOutline(state);
    expect(loop.length).toBeGreaterThan(4);
    expect(loop[0]).toEqual([0, 0]);
    const rounded = filletCorner(box, 1, 2);
    expect(rounded).toBeTruthy();
    expect(rounded!.some((point) => point[0] > 0 && point[0] < 10 && point[1] > 0 && point[1] < 8)).toBe(true);
  });

  it('offsets a whole loop by moving each corner once', () => {
    const state = emptyOutlineState([box]);
    state.offsets = [{ loop: 0, distance: 2 }];
    const [loop] = resolveOutline(state);
    expect(loop[0][0]).toBeCloseTo(-2);
    expect(loop[0][1]).toBeCloseTo(-2);
    expect(loop[1][0]).toBeCloseTo(12);
    expect(loop[1][1]).toBeCloseTo(-2);
    expect(loop[2][0]).toBeCloseTo(12);
    expect(loop[2][1]).toBeCloseTo(10);
    expect(loop[3][0]).toBeCloseTo(-2);
    expect(loop[3][1]).toBeCloseTo(10);
    expect(state.source[0]).toEqual(box);
  });

  it('offsets one segment and leaves the loop editable', () => {
    const state = emptyOutlineState([box]);
    state.offsets = [{ loop: 0, segmentIndex: 0, distance: 3 }];
    const [loop] = resolveOutline(state);
    expect(loop[0][1]).toBeCloseTo(-3);
    expect(loop[1][1]).toBeCloseTo(-3);
    expect(loop[2]).toEqual([10, 8]);
    expect(state.source[0]).toEqual(box);
  });
});
