import { describe, expect, it } from 'vitest';
import type { TessellatedSolid } from '../kernel/adapter';
import { verifyWalkAgainstStep } from './stepVerify';

/** Build a watertight axis-aligned box TessellatedSolid for unit testing. */
function makeBoxSolid(
  bodyId: string,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): TessellatedSolid {
  const verts = [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, // 0..3 bottom (-Z)
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1, // 4..7 top (+Z)
  ];
  const quad = (a: number, b: number, c: number, d: number, id: string) => ({
    faceId: id,
    faceName: id,
    geomType: 'plane' as const,
    positions: new Float32Array(verts),
    normals: new Float32Array(verts.length),
    indices: new Uint32Array([a, b, c, a, c, d]),
  });
  return {
    bodyId,
    faces: [
      quad(0, 3, 2, 1, 'bottom'),
      quad(4, 5, 6, 7, 'top'),
      quad(0, 1, 5, 4, 'front'),
      quad(2, 3, 7, 6, 'back'),
      quad(0, 4, 7, 3, 'left'),
      quad(1, 2, 6, 5, 'right'),
    ],
    edges: [],
  } as unknown as TessellatedSolid;
}

describe('verifyWalkAgainstStep', () => {
  it('returns 100% 3D IoU for identical solids', () => {
    const a = [makeBoxSolid('b1', 0, 0, 0, 40, 20, 10)];
    const b = [makeBoxSolid('s1', 0, 0, 0, 40, 20, 10)];
    const res = verifyWalkAgainstStep(a, b, { gridResolution: 32 });
    expect(res.iouPct).toBeCloseTo(100, 0);
    expect(res.walkOnlyMm3).toBeLessThan(1);
    expect(res.stepOnlyMm3).toBeLessThan(1);
    expect(res.comDiffMm).toBeLessThan(1e-3);
    expect(res.bboxMaxDiffMm).toBeLessThan(1e-3);
  });

  it('catches shifted features even when total volume is identical', () => {
    // Two identical-volume 20x20x10 boxes shifted by 10mm in X:
    // Volume diff is 0%, yet 3D IoU is only 1/3 (33.3%)!
    const a = [makeBoxSolid('b1', 0, 0, 0, 20, 20, 10)];
    const b = [makeBoxSolid('s1', 10, 0, 0, 30, 20, 10)];
    const res = verifyWalkAgainstStep(a, b, { gridResolution: 40 });
    expect(Math.abs(res.volumeDiffPct)).toBeLessThan(0.1);
    expect(res.iouPct).toBeGreaterThan(30);
    expect(res.iouPct).toBeLessThan(37);
    expect(res.comDiffMm).toBeCloseTo(10, 1);
  });

  it('catches swapped solid/cutout regions with equal volume and identical outer bbox', () => {
    // Outer bbox [0..40, 0..20, 0..10] is identical for both, total volume is identical (4000 mm3),
    // but Walk has blocks at (0..20, 0..10) + (20..40, 10..20) while STEP has the opposite checkerboard!
    const walk = [
      makeBoxSolid('w1', 0, 0, 0, 20, 10, 10),
      makeBoxSolid('w2', 20, 10, 0, 40, 20, 10),
    ];
    const step = [
      makeBoxSolid('s1', 20, 0, 0, 40, 10, 10),
      makeBoxSolid('s2', 0, 10, 0, 20, 20, 10),
    ];
    const res = verifyWalkAgainstStep(walk, step, { gridResolution: 32 });
    expect(Math.abs(res.volumeDiffPct)).toBeLessThan(0.1);
    expect(res.bboxMaxDiffMm).toBeLessThan(1e-3);
    expect(res.comDiffMm).toBeLessThan(1e-3);
    // True 3D IoU catches it completely: 0% overlap!
    expect(res.iouPct).toBeLessThan(1);
    expect(res.walkOnlyMm3).toBeGreaterThan(3500);
    expect(res.stepOnlyMm3).toBeGreaterThan(3500);
  });
});
