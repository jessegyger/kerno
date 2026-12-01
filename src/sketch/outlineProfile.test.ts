import { describe, expect, it } from 'vitest';
import { createNewDocument, type FeatureNode } from '../core/document/types';
import { migrateDocument } from '../core/document/format';
import { completeTopoRef } from '../core/naming/topoRef';
import { readSketch } from './model';
import { geometryFromOutline } from './outlineProfile';
import { alignOutlineLoops } from './sketchEval';

function sketch(id: string, params: Record<string, unknown>, refs: FeatureNode['refs'] = {}): FeatureNode {
  return {
    id,
    type: 'sketch',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params,
    refs,
    status: 'ok',
  };
}

describe('saved outlines open as sketch lines', () => {
  it('gives a rectangle two dimensions and a triangle one per edge', () => {
    const rect = geometryFromOutline('sk', [[[0, 0], [30, 0], [30, 40], [0, 40]]])!;
    const distances = Object.values(rect.dimensions).filter((dimension) => dimension.kind === 'distance');
    expect(distances).toHaveLength(2);
    expect(rect.lines).toHaveLength(4);
    expect(Object.values(rect.constraints).filter((constraint) => constraint.kind === 'horizontal')).toHaveLength(2);
    expect(Object.values(rect.constraints).filter((constraint) => constraint.kind === 'vertical')).toHaveLength(2);

    const triangle = geometryFromOutline('sk', [[[0, 0], [30, 0], [10, 20]]])!;
    expect(triangle.lines).toHaveLength(3);
    expect(Object.values(triangle.dimensions).filter((dimension) => dimension.kind === 'distance')).toHaveLength(3);
    expect(Object.values(triangle.dimensions).some((dimension) => dimension.kind === 'angle')).toBe(false);
    expect(Object.values(triangle.constraints).some((constraint) => constraint.kind === 'horizontal')).toBe(false);
  });

  it('turns a saved rectangle into width and height, and leaves a face border alone', () => {
    const doc = createNewDocument('box');
    doc.features = [
      sketch('sk', {
        plane: 'xy',
        lines: [],
        outline: [[[0, 0], [30, 0], [30, 40], [0, 40]]],
      }),
      {
        id: 'ex',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk', lines: ['face:sk:0:0', 'face:sk:0:1', 'face:sk:0:2', 'face:sk:0:3'] }],
          distance: { expr: '20 mm', unit: 'length' },
          distance2: { expr: '0', unit: 'length' },
          span: 'one',
          operation: 'new',
          body: 'body_main',
        },
        refs: {},
        status: 'ok',
      },
      sketch(
        'face',
        { plane: 'xy', lines: [], outline: [[[0, 0], [10, 0], [10, 10], [0, 10]]] },
        { host: completeTopoRef({ kind: 'topo', body: 'body_main', name: 'side.posZ' }) },
      ),
      sketch('drawn', {
        plane: 'xy',
        lines: [{ id: 'ln_keep', start: [0, 0], length: { expr: '10 mm', unit: 'length' }, angle: { expr: '0 deg', unit: 'angle' } }],
        outline: [[[0, 0], [10, 0], [10, 4], [0, 4]]],
      }),
    ];

    const migrated = migrateDocument(doc);
    const box = readSketch(migrated.features.find((feature) => feature.id === 'sk')!)!;
    expect(box.outline).toHaveLength(0);
    expect(box.lines).toHaveLength(4);
    const distances = Object.values(box.dimensions).filter((dimension) => dimension.kind === 'distance');
    expect(distances).toHaveLength(2);
    const exprs = distances.map((dimension) => dimension.expr.expr).sort();
    expect(exprs).toEqual(['30 mm', '40 mm']);

    const extrude = migrated.features.find((feature) => feature.id === 'ex')!;
    const profiles = extrude.params.profiles as { lines: string[] }[];
    expect(profiles[0].lines).toHaveLength(4);
    expect(profiles[0].lines.every((id) => box.lines.some((line) => line.id === id))).toBe(true);
    expect(profiles[0].lines.some((id) => id.startsWith('face:'))).toBe(false);
    expect(extrude.params.distance).toEqual({ expr: '20 mm', unit: 'length' });

    const face = readSketch(migrated.features.find((feature) => feature.id === 'face')!)!;
    expect(face.outline).toHaveLength(1);
    expect(face.lines).toHaveLength(0);

    const drawn = readSketch(migrated.features.find((feature) => feature.id === 'drawn')!)!;
    expect(drawn.outline).toHaveLength(0);
    expect(drawn.lines.map((line) => line.id)).toEqual(['ln_keep']);
    expect(Object.keys(drawn.dimensions)).toHaveLength(0);
  });

  it('does not invent dimensions on a saved outline that is not a rectangle', () => {
    const doc = createNewDocument('tri');
    doc.features = [
      sketch('sk', {
        plane: 'xy',
        lines: [],
        outline: [[[0, 0], [30, 0], [10, 20]]],
        outlineState: {
          source: [[[0, 0], [30, 0], [10, 20]]],
          dimensions: [{ loop: 0, kind: 'distance', a: 0, b: 1, expr: { expr: '30 mm', unit: 'length' } }],
          constraints: [],
          offsets: [],
          chamfers: [],
          fillets: [],
        },
      }),
    ];
    const migrated = migrateDocument(doc);
    const tri = readSketch(migrated.features[0])!;
    expect(tri.lines).toHaveLength(3);
    const distances = Object.values(tri.dimensions).filter((dimension) => dimension.kind === 'distance');
    expect(distances).toHaveLength(1);
    expect(distances[0].expr.expr).toBe('30 mm');
    expect(Object.values(tri.dimensions).some((dimension) => dimension.kind === 'angle')).toBe(false);
  });

  it('preserves outline edge indices when a mesher returns the same face loop rotated or reversed', () => {
    const oldLoop: [number, number][] = [
      [10.74, -4.05],
      [10.74, 5.95],
      [-10.26, 5.95],
      [-10.26, -4.05],
    ];
    // Same rectangle rotated by 2 vertices
    const rotated: [number, number][] = [
      [-10.26, 5.95],
      [-10.26, -4.05],
      [10.74, -4.05],
      [10.74, 5.95],
    ];
    // Same rectangle reversed AND rotated by 1 vertex
    const reversedAndRotated: [number, number][] = [
      [-10.26, 5.95],
      [10.74, 5.95],
      [10.74, -4.05],
      [-10.26, -4.05],
    ];
    expect(alignOutlineLoops([oldLoop], [rotated])[0]).toEqual(oldLoop);
    expect(alignOutlineLoops([oldLoop], [reversedAndRotated])[0]).toEqual(oldLoop);
  });
});
