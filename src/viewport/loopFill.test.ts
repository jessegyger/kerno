import { describe, expect, it } from 'vitest';
import type { SketchLoop } from '../sketch/loops';
import { unionCoplanarLoopsForPreview } from './loopFill';

function circleRing(radius: number, segs = 48): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < segs; i += 1) {
    const a = (i / segs) * Math.PI * 2;
    pts.push([Math.cos(a) * radius, Math.sin(a) * radius]);
  }
  return pts;
}

function rectRing(x0: number, y0: number, x1: number, y1: number): [number, number][] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

function makeLoop(id: string, uv: [number, number][], holes: [number, number][][] = []): SketchLoop {
  return {
    key: id,
    sketchId: 'sk_1',
    sketchIds: ['sk_1'],
    plane: 'xy',
    placement: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
    uv,
    holes,
    lineIds: [],
  };
}

describe('unionCoplanarLoopsForPreview', () => {
  it('merges 3 concentric rings into 1 smooth outer circle with no internal seams', () => {
    const r1 = circleRing(10);
    const r2 = circleRing(20);
    const r3 = circleRing(30);
    const merged = unionCoplanarLoopsForPreview([
      makeLoop('inner', r1),
      makeLoop('mid', r2, [r1]),
      makeLoop('outer', r3, [r2]),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.holes ?? []).toHaveLength(0);
    for (const [x, y] of merged[0]!.uv) {
      expect(Math.hypot(x, y)).toBeCloseTo(30, 2);
    }
  });

  it('preserves unselected middle gap as a hole and island', () => {
    const r1 = circleRing(10);
    const r2 = circleRing(20);
    const r3 = circleRing(30);
    const merged = unionCoplanarLoopsForPreview([
      makeLoop('inner', r1),
      makeLoop('outer', r3, [r2]),
    ]);
    expect(merged).toHaveLength(2);
    const outer = merged.find((l) => (l.holes?.length ?? 0) === 1);
    const island = merged.find((l) => (l.holes?.length ?? 0) === 0);
    expect(outer).toBeDefined();
    expect(island).toBeDefined();
  });

  it('merges two adjacent rectangles into 1 clean rectangle without a middle seam', () => {
    const merged = unionCoplanarLoopsForPreview([
      makeLoop('left', rectRing(0, 0, 10, 20)),
      makeLoop('right', rectRing(10, 0, 25, 20)),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.holes ?? []).toHaveLength(0);
    expect(merged[0]!.uv.length).toBe(4);
  });
});
