import { describe, expect, it } from 'vitest';
import { MODEL_EDGE_DEPTH_BIAS, solidFaceDepthBias } from './faceStyle';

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
