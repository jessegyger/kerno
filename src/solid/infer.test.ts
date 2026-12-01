import { describe, expect, it } from 'vitest';
import { faceSweepHitsOther, inferExtrudeOperation, sweepHitsSolid } from './infer';

describe('extrude operation', () => {
  it('cuts when the sweep enters a body, and joins when it does not', () => {
    expect(inferExtrudeOperation(false, false, 10, false)).toBe('new');
    expect(inferExtrudeOperation(true, true, -8, false)).toBe('cut');
    expect(inferExtrudeOperation(true, true, 8, false)).toBe('join');
    expect(inferExtrudeOperation(true, true, 12, true)).toBe('cut');
    expect(inferExtrudeOperation(true, true, -4, true)).toBe('cut');
    expect(inferExtrudeOperation(true, false, 10, true)).toBe('cut');
    expect(inferExtrudeOperation(true, false, 10, false)).toBe('join');
    expect(inferExtrudeOperation(true, false, -10, false)).toBe('join');
  });
});

describe('sweep hits solid', () => {
  const box = boxFaces(0, 0, 0, 30, 30, 10);
  const origin: [number, number, number] = [15, 15, 10];
  const x: [number, number, number] = [1, 0, 0];
  const y: [number, number, number] = [0, 1, 0];
  const up: [number, number, number] = [0, 0, 1];
  const loop = { uv: [[-4, -4], [4, -4], [4, 4], [-4, 4]] as [number, number][], holes: [] as [number, number][][] };

  it('joins a profile pulled off the face and cuts one pushed into the body', () => {
    expect(sweepHitsSolid(box, origin, x, y, up, [loop], 10)).toBe(false);
    expect(sweepHitsSolid(box, origin, x, y, up, [loop], -6)).toBe(true);
  });

  it('detects cuts for outer rings whose centroid and 35% spokes fall inside an inner hole', () => {
    const circlePoly = (r: number, n = 32): [number, number][] =>
      Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2;
        return [Math.cos(a) * r, Math.sin(a) * r];
      });
    // Outer r=12 with inner hole r=8 (67% of outer radius -> centroid + 35% spokes fall inside hole)
    const ring = { uv: circlePoly(12), holes: [circlePoly(8)] };
    expect(sweepHitsSolid(box, origin, x, y, up, [ring], -5)).toBe(true);
    expect(sweepHitsSolid(box, origin, x, y, up, [ring], 5)).toBe(false);

    // Very thin wall outer ring: r=12, hole=11.7 (97.5% of outer radius)
    const thinRing = { uv: circlePoly(12), holes: [circlePoly(11.7)] };
    expect(sweepHitsSolid(box, origin, x, y, up, [thinRing], -5)).toBe(true);
    expect(sweepHitsSolid(box, origin, x, y, up, [thinRing], 5)).toBe(false);
  });

  it('sees a face sweep that enters another body', () => {
    const source = {
      bodyId: 'a',
      faces: boxFaces(0, 0, 0, 30, 30, 10).map((face, index) => ({ ...face, faceName: `a${index}` })),
    };
    const other = { bodyId: 'b', faces: boxFaces(40, 0, 0, 70, 30, 10) };
    const side = {
      bodyId: 'a',
      faceName: 'a3',
      origin: [30, 15, 5] as [number, number, number],
      normal: [1, 0, 0] as [number, number, number],
    };
    expect(faceSweepHitsOther([source, other], [side], 20)).toBe(true);
    // Stopping flush against the other body (gap = 10) must stay Join, not flip to Cut
    expect(faceSweepHitsOther([source, other], [side], 10)).toBe(false);
    expect(faceSweepHitsOther([source, other], [side], 5)).toBe(false);
    expect(faceSweepHitsOther([source, other], [side], -20)).toBe(false);
  });
});

function boxFaces(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const p = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ];
  const quads = [
    [0, 1, 2, 3],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  return quads.map((quad) => {
    const positions = new Float32Array(12);
    quad.forEach((index, slot) => {
      positions[slot * 3] = p[index][0];
      positions[slot * 3 + 1] = p[index][1];
      positions[slot * 3 + 2] = p[index][2];
    });
    return { positions, indices: new Uint32Array([0, 1, 2, 0, 2, 3]) };
  });
}
