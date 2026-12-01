import { afterEach, describe, expect, it } from 'vitest';
import { pickOffsetConstraintPoint, type OffsetConstraintMark } from '../sketch/offsetRelation';
import {
  offsetConstraintAtScreen,
  seatOffsetPair,
  setOffsetConstraintPairs,
} from './offsetConstraintPick';

describe('offset constraint hit', () => {
  afterEach(() => setOffsetConstraintPairs([]));

  it('seats one mark beside each line, inside the gap', () => {
    const seated = seatOffsetPair({ x: 100, y: 100 }, { x: 100, y: 160 });
    expect(seated.parent.x).toBeCloseTo(100);
    expect(seated.parent.y).toBeCloseTo(114);
    expect(seated.child.y).toBeCloseTo(146);
    expect(seated.parent.y).toBeGreaterThan(100);
    expect(seated.child.y).toBeLessThan(160);
  });

  it('a point on the mark or the link is the constraint, not the line or the face', () => {
    const seated = seatOffsetPair({ x: 40, y: 80 }, { x: 40, y: 140 });
    setOffsetConstraintPairs([
      {
        sketchId: 'sk_1',
        constraintId: 'offcon_1',
        parent: seated.parent,
        child: seated.child,
      },
    ]);
    expect(offsetConstraintAtScreen(seated.parent.x, seated.parent.y)).toEqual({
      sketchId: 'sk_1',
      constraintId: 'offcon_1',
    });
    expect(offsetConstraintAtScreen(seated.child.x, seated.child.y)?.constraintId).toBe('offcon_1');
    const link: [number, number] = [
      (seated.parent.x + seated.child.x) / 2,
      (seated.parent.y + seated.child.y) / 2,
    ];
    expect(offsetConstraintAtScreen(link[0], link[1])?.constraintId).toBe('offcon_1');
    expect(offsetConstraintAtScreen(0, 0)).toBeNull();

    const marks: OffsetConstraintMark[] = [
      {
        relationId: '1',
        constraintId: 'offcon_1',
        side: 1,
        role: 'parent',
        uv: [seated.parent.x, seated.parent.y],
        anchor: [40, 80],
      },
      {
        relationId: '1',
        constraintId: 'offcon_1',
        side: 1,
        role: 'child',
        uv: [seated.child.x, seated.child.y],
        anchor: [40, 140],
      },
    ];
    const onTheMark = pickOffsetConstraintPoint({
      point: [seated.parent.x, seated.parent.y],
      marks,
      constraintTolerance: 12,
      lines: [{ id: 'parent', start: [0, 80], end: [200, 80], tolerance: 20 }],
      face: { id: 'loop', contains: true },
    });
    expect(onTheMark).toEqual({ kind: 'constraint', id: 'offcon_1' });
    const onTheLink = pickOffsetConstraintPoint({
      point: link,
      marks,
      constraintTolerance: 8,
      lines: [{ id: 'parent', start: [0, 80], end: [200, 80], tolerance: 20 }],
      face: { id: 'loop', contains: true },
    });
    expect(onTheLink).toEqual({ kind: 'constraint', id: 'offcon_1' });
    const onTheLine = pickOffsetConstraintPoint({
      point: [10, 80],
      marks,
      constraintTolerance: 12,
      lines: [{ id: 'parent', start: [0, 80], end: [200, 80], tolerance: 10 }],
      face: { id: 'loop', contains: true },
    });
    expect(onTheLine).toEqual({ kind: 'line', id: 'parent' });
    const onTheFace = pickOffsetConstraintPoint({
      point: [10, 110],
      marks,
      constraintTolerance: 8,
      lines: [{ id: 'parent', start: [0, 80], end: [200, 80], tolerance: 10 }],
      face: { id: 'loop', contains: true },
    });
    expect(onTheFace).toEqual({ kind: 'face', id: 'loop' });
  });
});
