import { describe, expect, it } from 'vitest';
import { bindShellGhost, closedShellGhostBody, SHELL_GHOST_FAR_SCALE, shellViewAlphaScale } from './shellGhost';

describe('closed shell ghost', () => {
  it('ghosts only the selected body in a closed body shell', () => {
    expect(closedShellGhostBody({
      active: true,
      target: 'body',
      openingCount: 0,
      selectedBodyId: 'a',
      bodyId: 'a',
    })).toBe(true);
    expect(closedShellGhostBody({
      active: true,
      target: 'body',
      openingCount: 0,
      selectedBodyId: 'a',
      bodyId: 'b',
    })).toBe(false);
    expect(closedShellGhostBody({
      active: true,
      target: 'body',
      openingCount: 0,
      selectedBodyId: null,
      bodyId: 'a',
    })).toBe(false);
    expect(closedShellGhostBody({
      active: true,
      target: 'face',
      openingCount: 1,
      selectedBodyId: 'a',
      bodyId: 'a',
    })).toBe(false);
  });

  it('keeps a shaded body and draws the far side fainter than the near side', () => {
    expect(shellViewAlphaScale(2, 2, 10)).toBeCloseTo(1);
    expect(shellViewAlphaScale(10, 2, 10)).toBeCloseTo(SHELL_GHOST_FAR_SCALE);
    expect(shellViewAlphaScale(6, 2, 10)).toBeGreaterThan(SHELL_GHOST_FAR_SCALE);
    expect(shellViewAlphaScale(6, 2, 10)).toBeLessThan(1);
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      fragmentShader: 'varying vec3 vViewPosition;\nvoid main() {\n#include <opaque_fragment>\n}\n',
    };
    const fade = { value: 1 };
    bindShellGhost(shader, { fade, near: { value: 2 }, far: { value: 10 } });
    expect(shader.fragmentShader).toContain('uShellFade');
    expect(shader.fragmentShader).toContain('gl_FrontFacing');
    expect(shader.fragmentShader).toContain('vViewPosition.z');
    expect(shader.fragmentShader).not.toContain('wireframe');
    expect(shader.uniforms.uShellFade).toBe(fade);
  });
});
