import { describe, expect, it } from 'vitest';
import { countersinkHeight, drillPointHeight, explicitPresetDepth, headDiameterForHole, holePreset, holeToolSpec, pilotDiameter, throughHoleDepth } from './holePresets';

const box30 = {
  min: { x: -15, y: -15, z: -15 },
  max: { x: 15, y: 15, z: 15 },
};

describe('hole presets', () => {
  it('uses Hole for clearance and heat-set, and the headed primitives for the others', () => {
    expect(holeToolSpec(holePreset('M3', 'clearance'), 30).primitive).toBe('hole');
    expect(holeToolSpec(holePreset('M3', 'heatset'), 5.7).primitive).toBe('hole');
    expect(holeToolSpec(holePreset('M3', 'counterbore'), 30).primitive).toBe('counterbore');
    expect(holeToolSpec(holePreset('M3', 'countersink'), 30).primitive).toBe('countersink');
  });

  it('locks M2–M5 clearance, counterbore, countersink, and heat-set sizes', () => {
    expect(holePreset('M2', 'clearance').diameter).toBe(2.4);
    expect(holePreset('M3', 'clearance').diameter).toBe(3.4);
    expect(holePreset('M4', 'clearance').diameter).toBe(4.5);
    expect(holePreset('M5', 'clearance').diameter).toBe(5.5);

    expect(holePreset('M3', 'counterbore')).toMatchObject({ diameter: 3.4, headDiameter: 6.5, headDepth: 3.5 });
    expect(holePreset('M2', 'counterbore')).toMatchObject({ headDiameter: 4.4, headDepth: 2.5 });
    expect(holePreset('M4', 'counterbore')).toMatchObject({ headDiameter: 8, headDepth: 4.5 });
    expect(holePreset('M5', 'counterbore')).toMatchObject({ headDiameter: 10, headDepth: 5.5 });

    const sink = holeToolSpec(holePreset('M3', 'countersink'), 10);
    expect(sink.angle).toBe(90);
    expect(sink.counterSinkRadius).toBeCloseTo(3.25);
    expect(countersinkHeight(6.5, 3.4, 90)).toBeCloseTo(1.55);
    expect(sink.depth).toBeGreaterThanOrEqual(1.55);

    expect(holePreset('M2', 'heatset')).toMatchObject({ diameter: 3.2, defaultDepth: 4 });
    expect(holePreset('M3', 'heatset')).toMatchObject({ diameter: 4, defaultDepth: 5.7 });
    expect(holePreset('M4', 'heatset')).toMatchObject({ diameter: 5.6, defaultDepth: 8.1 });
    expect(holePreset('M5', 'heatset')).toMatchObject({ diameter: 6.4, defaultDepth: 9.5 });
  });

  it('runs a through hole 0.5 mm past the far face', () => {
    expect(throughHoleDepth([0, 0, 15], [0, 0, -1], box30)).toBeCloseTo(30.5);
  });

  it('uses the tap drill for a coarse or fine thread, and a cone height for the drill point', () => {
    expect(pilotDiameter('M3', 'clearance', 'none', 'none')).toBe(3.4);
    expect(pilotDiameter('M3', 'clearance', 'straight', 'coarse')).toBe(2.5);
    expect(pilotDiameter('M3', 'clearance', 'straight', 'fine')).toBe(2.65);
    expect(drillPointHeight(3.4, 118)).toBeGreaterThan(0.5);
    expect(holeToolSpec(holePreset('M3', 'clearance'), 10, 3.4, 118).drillPointAngle).toBe(118);
  });

  it('keeps a counterbore and countersink wider than a custom pilot', () => {
    const bore = holeToolSpec(holePreset('M3', 'counterbore'), 10, 20);
    const sink = holeToolSpec(holePreset('M3', 'countersink'), 10, 20);
    expect(bore.counterBoreRadius).toBeGreaterThan(bore.radius);
    expect(sink.counterSinkRadius).toBeGreaterThan(sink.radius);
    expect(headDiameterForHole(holePreset('M3', 'counterbore'), 3.4)).toBeCloseTo(6.5);
    expect(explicitPresetDepth('M3', 'heatset')).toBe(5.7);
    expect(explicitPresetDepth('M3', 'clearance')).toBeNull();
    expect(explicitPresetDepth('M3', 'counterbore')).toBeNull();
    expect(explicitPresetDepth('M3', 'countersink')).toBeNull();
  });
});
