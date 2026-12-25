import { describe, expect, it } from 'vitest';
import { sketchCursorColor, sketchSnapColor } from '../sketch/style';
import { perpMarkerRotation, perpOpenCorner, snapMarkColor, snapMarker } from './marker';

const base = {
  mode: 'draw',
  draft: [[0, 0, 0]] as [number, number, number][],
  cursor: [0, 25, 0] as [number, number, number],
  rawCursor: [0, 80, 0] as [number, number, number],
  snapKind: 'free' as const,
  lockLength: 25,
  lockAngle: null,
};

describe('snapMarker', () => {
  it('keeps the X on the locked line end, not on the mouse', () => {
    const mark = snapMarker(base);
    expect(mark?.kind).toBe('onCurve');
    expect(mark?.alongLine).toBe(false);
    expect(mark && snapMarkColor(mark)).toBe(sketchCursorColor());
    expect(mark?.point.toArray()).toEqual([0, 25, 0]);
  });

  it('keeps a free endpoint on the cursor color', () => {
    const mark = snapMarker({
      ...base,
      lockLength: null,
      snapKind: 'free',
      rawCursor: [0, 25, 0],
    });
    expect(mark?.kind).toBe('onCurve');
    expect(mark?.alongLine).toBe(false);
    expect(mark && snapMarkColor(mark)).toBe(sketchCursorColor());
    expect(sketchCursorColor()).not.toBe(sketchSnapColor());
  });

  it('turns the X green only when the point is snapping along a line', () => {
    const mark = snapMarker({
      ...base,
      lockLength: null,
      snapKind: 'onCurve',
      rawCursor: [0, 25, 0],
    });
    expect(mark?.kind).toBe('onCurve');
    expect(mark?.alongLine).toBe(true);
    expect(mark && snapMarkColor(mark)).toBe(sketchSnapColor());
  });

  it('shows the perpendicular mark when the line end is that snap', () => {
    const mark = snapMarker({
      ...base,
      cursor: [20, 0, 0],
      rawCursor: [20, 0, 0],
      snapKind: 'perpendicular',
      lockLength: null,
    });
    expect(mark?.kind).toBe('perpendicular');
    expect(mark?.point.toArray()).toEqual([20, 0, 0]);
  });

  it('keeps an on-line X on the locked end when the mouse runs past it', () => {
    const mark = snapMarker({
      ...base,
      snapKind: 'onCurve',
      cursor: [0, 25, 0],
      rawCursor: [0, 90, 0],
    });
    expect(mark?.point.y).toBe(25);
    expect(mark?.alongLine).toBe(true);
    expect(mark && snapMarkColor(mark)).toBe(sketchSnapColor());
  });

  it('keeps an endpoint snap on the snap color', () => {
    const mark = snapMarker({
      ...base,
      draft: [],
      cursor: [10, 0, 0],
      rawCursor: [10, 0, 0],
      snapKind: 'endpoint',
      lockLength: null,
    });
    expect(mark?.kind).toBe('endpoint');
    expect(mark && snapMarkColor(mark)).toBe(sketchSnapColor());
  });

  it('puts a perpendicular mark in the corner of a line drawn down onto another', () => {
    const right: [number, number] = [1, 0];
    const up: [number, number] = [0, 1];
    const corner = perpOpenCorner([0, 1], [1, 0], right, up);
    expect(corner[0]).toBeGreaterThan(0.5);
    expect(corner[1]).toBeGreaterThan(0.5);
    expect(perpMarkerRotation(corner, right, up)).toBeCloseTo(0, 5);
  });

  it('puts a perpendicular mark in the corner of a line drawn up to another', () => {
    const right: [number, number] = [1, 0];
    const up: [number, number] = [0, 1];
    const corner = perpOpenCorner([0, -1], [1, 0], right, up);
    expect(corner[0]).toBeGreaterThan(0.5);
    expect(corner[1]).toBeLessThan(-0.5);
  });

  it('shows an endpoint mark while a new line has not started yet', () => {
    const mark = snapMarker({
      ...base,
      draft: [],
      cursor: [10, 0, 0],
      rawCursor: [10, 0, 0],
      snapKind: 'endpoint',
      lockLength: null,
    });
    expect(mark?.kind).toBe('endpoint');
  });

  it('keeps a diagonal perpendicular mark off both lines', () => {
    const right: [number, number] = [1, 0];
    const up: [number, number] = [0, 1];
    const target: [number, number] = [1, 1];
    const incoming: [number, number] = [-1, 1];
    const corner = perpOpenCorner(incoming, target, right, up);
    const tu = Math.hypot(target[0], target[1]);
    const iu = Math.hypot(incoming[0], incoming[1]);
    const onTarget = Math.abs((corner[0] * target[0] + corner[1] * target[1]) / tu);
    const onIncoming = Math.abs((corner[0] * incoming[0] + corner[1] * incoming[1]) / iu);
    expect(onTarget).toBeLessThan(0.8);
    expect(onIncoming).toBeLessThan(0.8);
    expect(corner[1]).toBeGreaterThan(0.9);
  });

  it('never degenerates to a 45° angle if given a collinear target vector', () => {
    const right: [number, number] = [1, 0];
    const up: [number, number] = [0, 1];
    const corner = perpOpenCorner([1, 0], [1, 0], right, up);
    const rot = perpMarkerRotation(corner, right, up);
    const mod90 = Math.abs(rot % (Math.PI / 2));
    expect(Math.min(mod90, Math.PI / 2 - mod90)).toBeLessThan(1e-5);
  });

  it('draws no mark for an unlocked horizontal line', () => {
    expect(
      snapMarker({
        ...base,
        cursor: [40, 0, 0],
        rawCursor: [40, 0, 0],
        snapKind: 'ortho',
        lockLength: null,
      }),
    ).toBeNull();
  });
});
