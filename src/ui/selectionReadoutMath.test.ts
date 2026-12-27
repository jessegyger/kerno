import { describe, expect, it } from 'vitest';
import type { MeasureEntity } from '../measure/measureMath';
import { formatSingleCurveReadout } from './selectionReadoutMath';

describe('formatSingleCurveReadout', () => {
  it('formats a straight edge / line as a single compact length value', () => {
    const line: MeasureEntity = {
      kind: 'line',
      id: 'e1',
      label: 'Edge',
      source: 'edge',
      a: [0, 0, 0],
      b: [25, 0, 0],
      length: 25,
    };
    const res = formatSingleCurveReadout(line);
    expect(res).not.toBeNull();
    expect(res!.segments).toHaveLength(1);
    expect(res!.segments[0].value).toContain('25');
    expect(res!.copyValue).toBe('25');
  });

  it('formats a circle as a single compact Diameter (Ø) value', () => {
    const circle: MeasureEntity = {
      kind: 'circle',
      id: 'c1',
      label: 'Circle',
      source: 'edge',
      center: [0, 0, 0],
      radius: 6,
      normal: [0, 0, 1],
      isArc: false,
      arcLength: 2 * Math.PI * 6,
    };
    const res = formatSingleCurveReadout(circle);
    expect(res).not.toBeNull();
    expect(res!.segments).toHaveLength(1);
    expect(res!.segments[0].label).toBe('Ø');
    expect(res!.segments[0].value).toContain('12');
    expect(res!.copyValue).toBe('12');
  });

  it('formats an arc as a single compact Radius (R) value', () => {
    const arc: MeasureEntity = {
      kind: 'circle',
      id: 'a1',
      label: 'Arc',
      source: 'sketch',
      center: [0, 0, 0],
      radius: 10,
      normal: [0, 0, 1],
      isArc: true,
      sweepDeg: 90,
      arcLength: 5 * Math.PI,
    };
    const res = formatSingleCurveReadout(arc);
    expect(res).not.toBeNull();
    expect(res!.segments).toHaveLength(1);
    expect(res!.segments[0].label).toBe('R');
    expect(res!.segments[0].value).toContain('10');
    expect(res!.copyValue).toBe('10');
  });

  it('returns null for faces (strictly edges & curves only)', () => {
    const face: MeasureEntity = {
      kind: 'face',
      id: 'f1',
      label: 'Plane',
      source: 'solid',
      surfaceType: 'plane',
      origin: [0, 0, 0],
      centroid: [5, 5, 0],
      normal: [0, 0, 1],
      area: 100,
      perimeter: 40,
    };
    expect(formatSingleCurveReadout(face)).toBeNull();
  });
});
