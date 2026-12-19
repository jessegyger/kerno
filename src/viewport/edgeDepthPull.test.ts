import { describe, expect, it } from 'vitest';
import {
  CURVED_EDGE_DEPTH_PULL_PX,
  CURVED_EDGE_MAX_PULL_MM,
  CURVED_EDGE_MIN_PULL_MM,
  EDGE_DEPTH_PULL_PX,
  injectEdgeDepthPull,
} from './faceStyle';

const lineVertex = `
  attribute vec3 instanceStart;
  attribute vec3 instanceEnd;
  void main() {
    vec4 start = modelViewMatrix * vec4( instanceStart, 1.0 );
    vec4 end = modelViewMatrix * vec4( instanceEnd, 1.0 );
    vec4 clipStart = projectionMatrix * start;
  }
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

  it('injects per-segment curved pull when perSegmentCurved is enabled', () => {
    const shader = { vertexShader: lineVertex };
    injectEdgeDepthPull(shader, { perSegmentCurved: true });
    expect(shader.vertexShader).toContain('attribute float instanceEdgeCurved;');
    expect(shader.vertexShader).toContain(CURVED_EDGE_DEPTH_PULL_PX.toFixed(3));
    expect(shader.vertexShader).toContain(CURVED_EDGE_MIN_PULL_MM.toFixed(3));
    expect(shader.vertexShader).toContain(CURVED_EDGE_MAX_PULL_MM.toFixed(3));
  });

  it('uses clamped curved pull directly when curved is true', () => {
    const shader = { vertexShader: lineVertex };
    injectEdgeDepthPull(shader, { curved: true });
    expect(shader.vertexShader).not.toContain('instanceEdgeCurved');
    expect(shader.vertexShader).toContain(CURVED_EDGE_DEPTH_PULL_PX.toFixed(3));
  });

  it('leaves a shader without the anchor untouched', () => {
    const shader = { vertexShader: 'void main() {}' };
    injectEdgeDepthPull(shader);
    expect(shader.vertexShader).toBe('void main() {}');
  });

  it('keeps planar pull under a pixel and curved pull safely bounded', () => {
    expect(EDGE_DEPTH_PULL_PX).toBeGreaterThan(0);
    expect(EDGE_DEPTH_PULL_PX).toBeLessThanOrEqual(1);
    expect(CURVED_EDGE_MIN_PULL_MM).toBeGreaterThan(0);
    expect(CURVED_EDGE_MAX_PULL_MM).toBeGreaterThan(CURVED_EDGE_MIN_PULL_MM);
    expect(CURVED_EDGE_MAX_PULL_MM).toBeLessThanOrEqual(0.3);
  });
});
