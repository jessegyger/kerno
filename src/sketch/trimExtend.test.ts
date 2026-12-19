import { describe, expect, it } from 'vitest';
import type { EvalContext } from '../core/expressions/evaluator';
import { lineUv, type SketchRecord } from './model';
import { extendSketchAt, previewExtendSketchAt, previewTrimSketchAt, trimSketchAt } from './trimExtend';

const ctx: EvalContext = { variables: {} };

function baseSketch(partial: Partial<SketchRecord>): SketchRecord {
  return {
    id: 'sk_1',
    name: 'Sketch 1',
    plane: 'xy',
    placement: null,
    lines: [],
    circles: [],
    arcs: [],
    splines: [],
    ellipses: [],
    entities: {},
    constraints: {},
    dimensions: {},
    solved: {},
    outline: [],
    host: null,
    ...partial,
  };
}

describe('trimSketchAt and extendSketchAt', () => {
  it('shortens a line at an intersection when clicked near an end', () => {
    const sketch = baseSketch({
      lines: [
        { id: 'ln_1', start: [0, 0], length: '20', angle: '0 deg' },
        { id: 'ln_2', start: [10, -5], length: '10', angle: '90 deg' },
      ],
    });
    const res = trimSketchAt(sketch, [16, 0], ctx);
    expect(res).not.toBeNull();
    expect(res!.lines).toHaveLength(2);
    const trimmed = res!.lines.find((l) => l.id === 'ln_1')!;
    const { start: a, end: b } = lineUv(trimmed, ctx);
    expect(a[0]).toBeCloseTo(0, 3);
    expect(b[0]).toBeCloseTo(10, 3);
  });

  it('splits a line into two when trimmed between two intersections', () => {
    const sketch = baseSketch({
      lines: [
        { id: 'ln_1', start: [0, 0], length: '30', angle: '0 deg' },
        { id: 'ln_2', start: [10, -5], length: '10', angle: '90 deg' },
        { id: 'ln_3', start: [20, -5], length: '10', angle: '90 deg' },
      ],
    });
    const res = trimSketchAt(sketch, [15, 0], ctx);
    expect(res).not.toBeNull();
    expect(res!.lines).toHaveLength(4);
    const segs = res!.lines.filter((l) => l.id !== 'ln_2' && l.id !== 'ln_3').map((l) => lineUv(l, ctx));
    const xs = segs
      .map(({ start: a, end: b }) => [Math.round(a[0]), Math.round(b[0])])
      .sort((x, y) => x[0] - y[0]);
    expect(xs).toEqual([
      [0, 10],
      [20, 30],
    ]);
  });

  it('removes an unsplit line when trimmed', () => {
    const sketch = baseSketch({
      lines: [{ id: 'ln_1', start: [0, 0], length: '10', angle: '0 deg' }],
    });
    const res = trimSketchAt(sketch, [5, 0], ctx);
    expect(res).not.toBeNull();
    expect(res!.lines).toHaveLength(0);
  });

  it('trims a circle crossed by a line into an arc', () => {
    const sketch = baseSketch({
      circles: [{ id: 'ci_1', center: [0, 0], radius: '10' }],
      lines: [{ id: 'ln_1', start: [0, -15], length: '30', angle: '90 deg' }],
    });
    const res = trimSketchAt(sketch, [10, 0], ctx);
    expect(res).not.toBeNull();
    expect(res!.circles).toHaveLength(0);
    expect(res!.arcs).toHaveLength(1);
    expect(res!.arcs[0].mid[0]).toBeLessThan(0);
  });

  it('extends a line to another line', () => {
    const sketch = baseSketch({
      lines: [
        { id: 'ln_1', start: [0, 0], length: '10', angle: '0 deg' },
        { id: 'ln_2', start: [20, -10], length: '20', angle: '90 deg' },
      ],
    });
    const res = extendSketchAt(sketch, [9, 0], ctx);
    expect(res).not.toBeNull();
    const extended = res!.lines.find((l) => l.id === 'ln_1')!;
    const { start: a, end: b } = lineUv(extended, ctx);
    expect(a[0]).toBeCloseTo(0, 3);
    expect(b[0]).toBeCloseTo(20, 3);
  });

  it('extends an arc to a crossing line', () => {
    const r = 10;
    const sketch = baseSketch({
      arcs: [
        {
          id: 'ar_1',
          start: [0, r],
          mid: [-r * Math.SQRT1_2, r * Math.SQRT1_2],
          end: [-r, 0],
        },
      ],
      lines: [{ id: 'ln_2', start: [0, -15], length: '20', angle: '90 deg' }],
    });
    const res = extendSketchAt(sketch, [-r, 0.5], ctx);
    expect(res).not.toBeNull();
    expect(res!.arcs).toHaveLength(1);
    expect(res!.arcs[0].end[0]).toBeCloseTo(0, 2);
    expect(res!.arcs[0].end[1]).toBeCloseTo(-10, 2);
  });

  it('previews trim segment and extend beam, and does not delete closed circles on extend', () => {
    const sketch = baseSketch({
      lines: [
        { id: 'ln_1', start: [0, 0], length: '10', angle: '0 deg' },
        { id: 'ln_2', start: [20, -10], length: '20', angle: '90 deg' },
      ],
      circles: [{ id: 'ci_1', center: [-15, 0], radius: '5' }],
    });
    const trimPrev = previewTrimSketchAt(sketch, [5, 0], ctx);
    expect(trimPrev).toEqual({ mode: 'trim', kind: 'line', a: [0, 0], b: [10, 0] });

    const extPrev = previewExtendSketchAt(sketch, [9, 0], ctx);
    expect(extPrev?.mode).toBe('extend');
    expect(extPrev?.kind).toBe('line');
    if (extPrev?.kind === 'line') {
      expect(extPrev.a[0]).toBeCloseTo(10, 3);
      expect(extPrev.b[0]).toBeCloseTo(20, 3);
    }

    expect(extendSketchAt(sketch, [-10, 0], ctx)).toBeNull();
  });

  it('trims the inner arc of a circle cleanly between two tangent lines (even with tiny solver tolerance)', () => {
    // Two circles: left R=15 at (0,0), right R=25 at (80,0).
    // Outer tangent angle: sin(alpha) = (25 - 15) / 80 = 0.125.
    const r1 = 15;
    const r2 = 25;
    const d = 80;
    const sinA = (r2 - r1) / d;
    const cosA = Math.sqrt(1 - sinA * sinA);
    // Nudge tangent lines 0.0005 mm outward (typical solver residual where raw quadratic disc < -1e-7).
    const eps = 0.0005;
    const topStart: [number, number] = [-(r1 + eps) * sinA, (r1 + eps) * cosA];
    const topEnd: [number, number] = [d - (r2 + eps) * sinA, (r2 + eps) * cosA];
    const botStart: [number, number] = [-(r1 + eps) * sinA, -(r1 + eps) * cosA];
    const botEnd: [number, number] = [d - (r2 + eps) * sinA, -(r2 + eps) * cosA];
    const seg = (a: [number, number], b: [number, number]) => ({
      start: a,
      length: String(Math.hypot(b[0] - a[0], b[1] - a[1])),
      angle: `${(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI} deg`,
    });

    const sketch = baseSketch({
      circles: [
        { id: 'ci_1', center: [0, 0], radius: String(r1) },
        { id: 'ci_2', center: [d, 0], radius: String(r2) },
      ],
      lines: [
        { id: 'ln_top', ...seg(topStart, topEnd) },
        { id: 'ln_bot', ...seg(botStart, botEnd) },
      ],
    });

    // Trim the inner (right-facing) arc of the left circle at (15, 0).
    const res = trimSketchAt(sketch, [r1, 0], ctx);
    expect(res).not.toBeNull();
    // Left circle should become 1 outer arc (left-facing, mid around (-15, 0)), NOT deleted!
    expect(res!.circles.map((c) => c.id)).toEqual(['ci_2']);
    expect(res!.arcs).toHaveLength(1);
    expect(res!.arcs[0]!.mid[0]).toBeLessThan(-10);
  });

  it('preserves horizontal/vertical constraints and adds coincident at trimmed corners', () => {
    // Vertical line ln_v trimmed at the endpoint of horizontal line ln_h (0, 30)
    const sketch = baseSketch({
      lines: [
        { id: 'ln_v', start: [0, 100], length: '100', angle: '-90 deg' },
        { id: 'ln_h', start: [0, 30], length: '60', angle: '180 deg' },
      ],
      constraints: {
        c_v: { id: 'c_v', kind: 'vertical', refs: ['ln_v'] },
        c_h: { id: 'c_h', kind: 'horizontal', refs: ['ln_h'] },
      },
    });
    // Trim the lower tail of ln_v below y=30
    const res = trimSketchAt(sketch, [0, 10], ctx);
    expect(res).not.toBeNull();
    const trimmedV = res!.lines.find((l) => l.id === 'ln_v')!;
    const { start, end } = lineUv(trimmedV, ctx);
    expect(start[1]).toBeCloseTo(100, 3);
    expect(end[1]).toBeCloseTo(30, 3);

    const cons = Object.values(res!.constraints);
    // Vertical constraint on ln_v must survive the trim
    expect(cons.some((c) => c.kind === 'vertical' && c.refs.includes('ln_v'))).toBe(true);
    // Coincident constraint must join the trimmed endpoint ln_v_p2 to ln_h_p1 at (0, 30)
    expect(
      cons.some(
        (c) =>
          c.kind === 'coincident' &&
          c.refs.includes('ln_v_p2') &&
          c.refs.includes('ln_h_p1'),
      ),
    ).toBe(true);
  });
});
