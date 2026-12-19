import { describe, expect, it } from 'vitest';
import { EDGE_DEPTH_PULL_PX, injectEdgeDepthPull } from './faceStyle';

const lineVertex = `
  vec4 start = modelViewMatrix * vec4( instanceStart, 1.0 );
  vec4 end = modelViewMatrix * vec4( instanceEnd, 1.0 );
  vec4 clipStart = projectionMatrix * start;
`;

describe('injectEdgeDepthPull', () => {
  it('pulls both segment ends toward the viewer by a pixel-sized amount before projection', () => {
    const shader = { vertexShader: lineVertex };
    injectEdgeDepthPull(shader);
    const src = shader.vertexShader;
    expect(src).toContain('kernoPx');
    expect(src).toContain(EDGE_DEPTH_PULL_PX.toFixed(3));
    expect(src.indexOf('kernoPx')).toBeGreaterThan(src.indexOf('vec4 end = modelViewMatrix'));
    expect(src.indexOf('kernoPx')).toBeLessThan(src.indexOf('vec4 clipStart'));
  });

  it('leaves a shader without the anchor untouched', () => {
    const shader = { vertexShader: 'void main() {}' };
    injectEdgeDepthPull(shader);
    expect(shader.vertexShader).toBe('void main() {}');
  });

  it('keeps the pull under a pixel', () => {
    expect(EDGE_DEPTH_PULL_PX).toBeGreaterThan(0);
    expect(EDGE_DEPTH_PULL_PX).toBeLessThanOrEqual(1);
  });
});
