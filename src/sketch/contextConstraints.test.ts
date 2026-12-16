import { describe, expect, it } from 'vitest';
import { contextConstraintsForSelection } from './contextConstraints';
import type { SketchRecord } from './model';

function makeSketch(): SketchRecord {
  return {
    id: 'sk_1',
    name: 'Sketch 1',
    plane: 'xy',
    lines: [
      { id: 'ln_1', start: [0, 0], angle: '0 deg', length: '10 mm' },
      { id: 'ln_2', start: [0, 10], angle: '15 deg', length: '12 mm' },
    ],
    circles: [
      { id: 'cir_1', center: [20, 20], radius: '5 mm' },
      { id: 'cir_2', center: [35, 20], radius: '8 mm' },
    ],
    arcs: [
      { id: 'arc_1', start: [0, 0], end: [10, 0], mid: [5, 5] },
    ],
    ellipses: [],
    splines: [],
    points: [],
    texts: [],
    svgGroups: [],
    canvases: [],
    outline: [],
    entities: {},
    constraints: {},
    dimensions: {},
  } as unknown as SketchRecord;
}

describe('contextConstraintsForSelection', () => {
  it('offers tangent for a line and a circle', () => {
    const sk = makeSketch();
    const opts = contextConstraintsForSelection(sk, ['ln_1', 'cir_1']);
    expect(opts.map((o) => o.kind)).toEqual(['tangent']);
  });

  it('offers parallel, perpendicular, equal, and collinear for two lines', () => {
    const sk = makeSketch();
    const opts = contextConstraintsForSelection(sk, ['ln_1', 'ln_2']);
    expect(opts.map((o) => o.kind)).toEqual(['parallel', 'perpendicular', 'equal', 'collinear']);
  });

  it('offers concentric, tangent, and equal for two circles or circle + arc', () => {
    const sk = makeSketch();
    expect(contextConstraintsForSelection(sk, ['cir_1', 'cir_2']).map((o) => o.kind)).toEqual([
      'concentric',
      'tangent',
      'equal',
    ]);
    expect(contextConstraintsForSelection(sk, ['cir_1', 'arc_1']).map((o) => o.kind)).toEqual([
      'concentric',
      'tangent',
      'equal',
    ]);
  });

  it('filters out constraints that already exist between the entities', () => {
    const sk = makeSketch();
    sk.constraints = {
      con_1: { id: 'con_1', kind: 'parallel', refs: ['ln_2', 'ln_1'] },
    };
    const opts = contextConstraintsForSelection(sk, ['ln_1', 'ln_2']);
    expect(opts.map((o) => o.kind)).toEqual(['perpendicular', 'equal', 'collinear']);
  });

  it('offers horizontal, vertical, and fix for a single line', () => {
    const sk = makeSketch();
    const opts = contextConstraintsForSelection(sk, ['ln_1']);
    expect(opts.map((o) => o.kind)).toEqual(['horizontal', 'vertical', 'fix']);
  });
});
