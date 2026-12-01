import { describe, expect, it } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { documentLoops } from './loops';
import type { SketchParams } from './model';

function sketchWithEllipse(ellipse: NonNullable<SketchParams['ellipses']>[number]) {
  const doc = createNewDocument('Ellipse profile');
  doc.features = [
    {
      id: 'sk1',
      type: 'sketch',
      typeVersion: 1,
      name: 'Sketch1',
      suppressed: false,
      params: { plane: 'xy', lines: [], ellipses: [ellipse] } satisfies SketchParams,
      refs: {},
    },
  ];
  return doc;
}

function areaOf(uv: [number, number][]): number {
  let sum = 0;
  for (let i = 0; i < uv.length; i += 1) {
    const a = uv[i];
    const b = uv[(i + 1) % uv.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) / 2;
}

describe('ellipse as a profile', () => {
  it('closes into one loop an extrude can use, with the area of the ellipse', () => {
    const loops = documentLoops(
      sketchWithEllipse({ id: 'ell1', start: [-20, 0], end: [20, 0], minor: '10 mm' }),
    );
    expect(loops).toHaveLength(1);
    // An inscribed 64-gon, so a hair under pi * a * b.
    const exact = Math.PI * 20 * 10;
    const area = areaOf(loops[0].uv);
    expect(area).toBeLessThanOrEqual(exact);
    expect(area).toBeGreaterThan(exact * 0.99);
    expect(loops[0].lineIds).toContain('ell1');
  });

  it('keeps a tilted ellipse a closed loop', () => {
    const loops = documentLoops(
      sketchWithEllipse({ id: 'ell2', start: [0, 0], end: [30, 40], minor: '7 mm' }),
    );
    expect(loops).toHaveLength(1);
    const exact = Math.PI * 25 * 7;
    const area = areaOf(loops[0].uv);
    expect(area).toBeLessThanOrEqual(exact);
    expect(area).toBeGreaterThan(exact * 0.99);
  });

  it('leaves a construction ellipse out of the profile', () => {
    const loops = documentLoops(
      sketchWithEllipse({ id: 'ell3', start: [-20, 0], end: [20, 0], minor: '10 mm', construction: true }),
    );
    expect(loops).toHaveLength(0);
  });
});
