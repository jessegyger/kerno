import { describe, expect, it } from 'vitest';
import { CUT_MOUTH_MM, CUT_OPENING_ALIGN, cutExits, cutOpensFace, injectCutMask, opposingGaps } from './cutMask';

describe('cut mask', () => {
  it('opens the start of a pocket and the far face of a hole, not the shell wall', () => {
    expect(cutOpensFace(0, -8, 0, 1)).toBe(true);
    expect(cutOpensFace(-8, -8, 0, 1)).toBe(true);
    expect(cutOpensFace(-CUT_MOUTH_MM, -8, 0, 1)).toBe(true);
    expect(cutOpensFace(-10, -4, 0, 1)).toBe(false);
    expect(cutOpensFace(-4, -8, 0, 0)).toBe(false);
    expect(cutOpensFace(-4, -8, 0, CUT_OPENING_ALIGN - 0.01)).toBe(false);
  });

  it('knows when the cut reaches the face opposite the sketch', () => {
    expect(cutExits(-10, 0, [-10])).toBe(true);
    expect(cutExits(-4, 0, [-10])).toBe(false);
    expect(cutExits(-10, 0, [0])).toBe(false);
    expect(cutExits(0, 10, [10])).toBe(true);
    const bottom = {
      positions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0]),
      normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]),
    };
    const side = {
      positions: new Float32Array([0, 0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10]),
      normals: new Float32Array([-1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0]),
    };
    expect(opposingGaps([5, 5, 10], [0, 0, 1], [bottom, side])).toEqual([-10]);
  });

  it('discards opening faces and exterior side walls the cut reaches', () => {
    const shader = {
      uniforms: {},
      vertexShader: 'void main(){ #include <worldpos_vertex> }',
      fragmentShader: 'void main(){ #include <clipping_planes_fragment> }',
    };
    injectCutMask(shader);
    expect(shader.fragmentShader).toContain(`facing > ${CUT_OPENING_ALIGN}`);
    expect(shader.fragmentShader).toContain(`facing <= ${CUT_OPENING_ALIGN}`);
    expect(shader.fragmentShader).toContain('uCutLo');
    expect(shader.fragmentShader).toContain('uCutHi');
    expect(shader.fragmentShader).toContain('uCutSideRange');
    expect(shader.fragmentShader).not.toContain('abs(tCut)');
  });
});
