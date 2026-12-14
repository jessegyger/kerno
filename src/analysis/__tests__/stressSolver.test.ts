import { describe, expect, it } from 'vitest';
import { buildAnisotropicElasticity, solveStressAnalysis } from '../stressSolver';

/** Builds a clean watertight outward-wound box mesh [x0..x1, y0..y1, z0..z1] plus face triangle extraction. */
function makeBoxMesh(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
  const positions = new Float32Array([
    x0, y0, z0, // 0
    x1, y0, z0, // 1
    x1, y1, z0, // 2
    x0, y1, z0, // 3
    x0, y0, z1, // 4
    x1, y0, z1, // 5
    x1, y1, z1, // 6
    x0, y1, z1, // 7
  ]);
  const indices = new Uint32Array([
    // -Z
    0, 2, 1, 0, 3, 2,
    // +Z
    4, 5, 6, 4, 6, 7,
    // -Y
    0, 1, 5, 0, 5, 4,
    // +Y
    3, 7, 6, 3, 6, 2,
    // -X (root)
    0, 4, 7, 0, 7, 3,
    // +X (tip)
    1, 2, 6, 1, 6, 5,
  ]);
  const faceTris = (a: number, b: number, c: number, d: number) =>
    new Float32Array([
      positions[a * 3]!, positions[a * 3 + 1]!, positions[a * 3 + 2]!,
      positions[b * 3]!, positions[b * 3 + 1]!, positions[b * 3 + 2]!,
      positions[c * 3]!, positions[c * 3 + 1]!, positions[c * 3 + 2]!,
      positions[a * 3]!, positions[a * 3 + 1]!, positions[a * 3 + 2]!,
      positions[c * 3]!, positions[c * 3 + 1]!, positions[c * 3 + 2]!,
      positions[d * 3]!, positions[d * 3 + 1]!, positions[d * 3 + 2]!,
    ]);

  return {
    positions,
    indices,
    negXTris: faceTris(0, 4, 7, 3),
    posXTris: faceTris(1, 2, 6, 5),
  };
}

describe('3D Anisotropic Snap-Fit & Stress FEA Solver', () => {
  it('preserves isotropic elasticity matrix identically under arbitrary Voigt Bond rotations', () => {
    const base = buildAnisotropicElasticity(3000, 3000, 0.33, [0, 0, 1]);
    const rotated = buildAnisotropicElasticity(3000, 3000, 0.33, [1, 2, 3]);
    for (let i = 0; i < 36; i += 1) {
      expect(rotated.cWorld[i]).toBeCloseTo(base.cLocal[i]!, 6);
    }
  });

  it('detects FDM Z-layer delamination when bending pulls layers apart vs passing when printed flat', () => {
    // 28 x 10 x 3 mm cantilever snap-fit arm: anchored at X=0, deflected 2.0 mm along +Z at X=28
    // Analytical Euler-Bernoulli root stress ~ 27.5 MPa -> safe in XY PLA (48 MPa), delaminates across Z layers (22 MPa)!
    const box = makeBoxMesh(0, 28, -5, 5, 0, 3);

    // Printed FLAT on bed (layers stacked along Z): bending tension runs along X (strong XY layers!)
    const flatPla = solveStressAnalysis({
      positions: box.positions,
      indices: box.indices,
      fixedTriangles: box.negXTris,
      loadTriangles: box.posXTris,
      materialId: 'pla',
      buildUp: [0, 0, 1],
      loadType: 'deflection',
      deflectionMm: 2.0,
      forceN: 0,
      loadDir: [0, 0, 1],
      maxGridCells: 3000,
    });

    // Printed STANDING VERTICALLY (layers stacked along X): bending tension pulls layers directly apart!
    const standingPla = solveStressAnalysis({
      positions: box.positions,
      indices: box.indices,
      fixedTriangles: box.negXTris,
      loadTriangles: box.posXTris,
      materialId: 'pla',
      buildUp: [1, 0, 0],
      loadType: 'deflection',
      deflectionMm: 2.0,
      forceN: 0,
      loadDir: [0, 0, 1],
      maxGridCells: 3000,
    });

    expect(flatPla.voxelCount).toBeGreaterThan(200);
    expect(flatPla.maxDeflectionMm).toBeGreaterThan(1.7);
    expect(flatPla.maxDeflectionMm).toBeLessThan(2.5);
    expect(flatPla.reactionForceN).toBeGreaterThan(5);
    expect(flatPla.reactionForceN).toBeLessThan(60);

    // Standing print pulls directly across Z layers -> much higher Z-peel stress & lower safety factor!
    expect(standingPla.maxZPeelMpa).toBeGreaterThan(flatPla.maxZPeelMpa * 2);
    expect(standingPla.dominantMode).toBe('layer');
    expect(standingPla.safetyFactor).toBeLessThan(flatPla.safetyFactor);
    expect(standingPla.verdict).toBe('delaminate');
  });

  it('shows TPU 95A flexing cleanly with far lower snap force and higher safety factor than PLA', () => {
    const box = makeBoxMesh(0, 24, -4, 4, 0, 3);

    const pla = solveStressAnalysis({
      positions: box.positions,
      indices: box.indices,
      fixedTriangles: box.negXTris,
      loadTriangles: box.posXTris,
      materialId: 'pla',
      buildUp: [0, 0, 1],
      loadType: 'deflection',
      deflectionMm: 2.0,
      forceN: 0,
      loadDir: [0, 0, 1],
      maxGridCells: 2500,
    });

    const tpu = solveStressAnalysis({
      positions: box.positions,
      indices: box.indices,
      fixedTriangles: box.negXTris,
      loadTriangles: box.posXTris,
      materialId: 'tpu95a',
      buildUp: [0, 0, 1],
      loadType: 'deflection',
      deflectionMm: 2.0,
      forceN: 0,
      loadDir: [0, 0, 1],
      maxGridCells: 2500,
    });

    expect(tpu.reactionForceN).toBeLessThan(pla.reactionForceN * 0.05);
    expect(tpu.safetyFactor).toBeGreaterThan(pla.safetyFactor * 5);
    expect(tpu.verdict).toBe('pass');
  });

  it('computes positive deflection and stress under Force mode', () => {
    const box = makeBoxMesh(0, 30, -5, 5, 0, 4);
    const res = solveStressAnalysis({
      positions: box.positions,
      indices: box.indices,
      fixedTriangles: box.negXTris,
      loadTriangles: box.posXTris,
      materialId: 'petg',
      buildUp: [0, 0, 1],
      loadType: 'force',
      deflectionMm: 0,
      forceN: 25,
      loadDir: [0, 0, 1],
      maxGridCells: 2500,
    });

    expect(res.maxDeflectionMm).toBeGreaterThan(0.1);
    expect(res.maxVonMisesMpa).toBeGreaterThan(5);
    expect(res.reactionForceN).toBeCloseTo(25, 3);
  });
});
