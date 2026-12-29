import { describe, expect, it } from 'vitest';
import { injectOverhangHeatmapShader, injectSurfaceOverlayDepthPull, matchesFaceTarget, MODEL_EDGE_DEPTH_BIAS, solidFaceDepthBias } from './faceStyle';

describe('solidFaceDepthBias', () => {
  it('places selected, hovered, and default coplanar faces in distinct depth tiers behind edges and sketches', () => {
    const def = solidFaceDepthBias({ selected: false, pointer: false, lit: false });
    const hov = solidFaceDepthBias({ selected: false, pointer: true, lit: false });
    const sel = solidFaceDepthBias({ selected: true, pointer: false, lit: false });
    const lit = solidFaceDepthBias({ selected: false, pointer: false, lit: true });
    const tool = solidFaceDepthBias({ selected: false, pointer: false, lit: false, customColor: true });

    expect(sel.polygonOffsetFactor).toBeLessThan(hov.polygonOffsetFactor);
    expect(hov.polygonOffsetFactor).toBeLessThan(def.polygonOffsetFactor);
    // A whole depth unit between tiers so exactly coplanar faces never fight.
    expect(hov.polygonOffsetUnits - sel.polygonOffsetUnits).toBeGreaterThanOrEqual(1);
    expect(def.polygonOffsetUnits - hov.polygonOffsetUnits).toBeGreaterThanOrEqual(1);
    expect(sel.renderOrder).toBeGreaterThan(hov.renderOrder);
    expect(hov.renderOrder).toBeGreaterThan(def.renderOrder);
    expect(lit).toEqual(sel);
    expect(tool).toEqual(sel);
    // Every face tier stays behind the surface so edges and sketch fills (<= 0) win.
    expect(sel.polygonOffsetFactor).toBeGreaterThanOrEqual(1);
    expect(sel.polygonOffsetUnits).toBeGreaterThan(0);
  });

  it('keeps the push small so hidden edges do not leak past vertices', () => {
    const def = solidFaceDepthBias({ selected: false, pointer: false, lit: false });
    expect(def.polygonOffsetFactor).toBeLessThanOrEqual(1.5);
    expect(MODEL_EDGE_DEPTH_BIAS.polygonOffsetFactor).toBe(0);
    expect(MODEL_EDGE_DEPTH_BIAS.polygonOffsetUnits).toBeLessThan(0);
    // A fixed step bias grows on screen as you zoom in; edges are held in front in pixels instead.
    expect(MODEL_EDGE_DEPTH_BIAS.polygonOffsetUnits).toBeGreaterThanOrEqual(-4);
  });
});

describe('matchesFaceTarget', () => {
  const outerWall = {
    pickToken: 'session:body_1:0',
    faceName: 'feat_shell/side',
    signature: { centroid: [0, -20, 10] },
  };
  const innerWall = {
    pickToken: 'session:body_1:7',
    faceName: 'feat_shell/side',
    signature: { centroid: [0, -16, 10] },
  };

  it('matches only the hovered face when two parallel faces share faceName but have distinct pickTokens', () => {
    const target = {
      pickToken: 'session:body_1:7',
      faceName: 'feat_shell/side',
      point: [0, -16, 10],
      normal: [0, 1, 0],
    };
    expect(matchesFaceTarget(innerWall, target)).toBe(true);
    expect(matchesFaceTarget(outerWall, target)).toBe(false);
  });

  it('separates parallel faces sharing faceName via plane distance when pickToken is absent', () => {
    const savedRef = {
      faceName: 'feat_shell/side',
      point: [0, -16, 10],
      normal: [0, 1, 0],
    };
    expect(matchesFaceTarget(innerWall, savedRef)).toBe(true);
    expect(matchesFaceTarget(outerWall, savedRef)).toBe(false);
  });

  it('falls back to centroid proximity when faceName and pickToken are missing', () => {
    const unnamedFace = { signature: { centroid: [5, 10, 15] } };
    expect(matchesFaceTarget(unnamedFace, { point: [5.05, 10, 15] })).toBe(true);
    expect(matchesFaceTarget(unnamedFace, { point: [6, 10, 15] })).toBe(false);
    expect(matchesFaceTarget(unnamedFace, null)).toBe(false);
  });
});

describe('injectSurfaceOverlayDepthPull', () => {
  it('injects view-ray depth pull after clipping_planes_vertex so section cuts stay exact', () => {
    const shader = {
      vertexShader: [
        '#include <project_vertex>',
        '#include <logdepthbuf_vertex>',
        '#include <clipping_planes_vertex>',
        '}',
      ].join('\n'),
    };
    injectSurfaceOverlayDepthPull(shader);
    const clipIdx = shader.vertexShader.indexOf('#include <clipping_planes_vertex>');
    const pullIdx = shader.vertexShader.indexOf('vec4 kernoPullMv = mvPosition;');
    expect(clipIdx).toBeGreaterThan(-1);
    expect(pullIdx).toBeGreaterThan(clipIdx);
    expect(shader.vertexShader).toContain('gl_Position = projectionMatrix * kernoPullMv;');
  });
});

describe('injectOverhangHeatmapShader', () => {
  it('evaluates per-pixel overhang angle after clipping_planes_fragment with smoothstep feather', () => {
    const shader = {
      vertexShader: [
        '#include <common>',
        '#include <begin_vertex>',
        '#include <project_vertex>',
        '#include <clipping_planes_vertex>',
      ].join('\n'),
      fragmentShader: [
        '#include <common>',
        'vec4 diffuseColor = vec4( diffuse, opacity );',
        '#include <clipping_planes_fragment>',
        '#include <opaque_fragment>',
      ].join('\n'),
      uniforms: {} as Record<string, { value: unknown }>,
    };
    injectOverhangHeatmapShader(shader, {
      uOverhangUp: { value: [0, 0, 1] },
      uOverhangThresholdDeg: { value: 45 },
      uOverhangCriticalDeg: { value: 55 },
    });
    expect(shader.vertexShader).toContain('vOverhangWorldNormal = normalize( mat3( modelMatrix ) * normal );');
    expect(shader.vertexShader).toContain('vec4 kernoPullMv = mvPosition;');
    const fragClipIdx = shader.fragmentShader.indexOf('#include <clipping_planes_fragment>');
    const smoothIdx = shader.fragmentShader.indexOf('smoothstep( uOverhangThresholdDeg');
    expect(fragClipIdx).toBeGreaterThan(-1);
    expect(smoothIdx).toBeGreaterThan(fragClipIdx);
    expect(shader.uniforms.uOverhangThresholdDeg?.value).toBe(45);
  });
});

