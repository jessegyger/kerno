import { describe, expect, it } from 'vitest';
import {
  HEATSET_INSERTS,
  PRESSFIT_ITEMS,
  STANDARD_DRILL_TABLE,
  TAP_DRILL_TABLE,
  clearanceDiameter,
  countersinkHeight,
  drillPointHeight,
  explicitPresetDepth,
  headDiameterForHole,
  holePreset,
  holeToolSpec,
  pilotDiameter,
  pressFitDiameter,
  selfTapDiameter,
  suggestedHoleDiameter,
  throughHoleDepth,
} from './holePresets';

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

  it('locks M2–M10 clearance, counterbore, countersink, and heat-set sizes', () => {
    expect(holePreset('M2', 'clearance').diameter).toBe(2.4);
    expect(holePreset('M2.5', 'clearance').diameter).toBe(2.9);
    expect(holePreset('M3', 'clearance').diameter).toBe(3.4);
    expect(holePreset('M4', 'clearance').diameter).toBe(4.5);
    expect(holePreset('M5', 'clearance').diameter).toBe(5.5);
    expect(holePreset('M6', 'clearance').diameter).toBe(6.6);
    expect(holePreset('M8', 'clearance').diameter).toBe(9.0);
    expect(holePreset('M10', 'clearance').diameter).toBe(11.0);

    expect(clearanceDiameter('M3', 'close')).toBe(3.2);
    expect(clearanceDiameter('M3', 'medium', 0.2)).toBe(3.6);
    expect(clearanceDiameter('M3', 'loose')).toBe(3.6);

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

  it('includes heat-set inserts, press-fit hardware, tap drills, and standard drill charts', () => {
    expect(HEATSET_INSERTS.some((i) => i.id === 'M3-5.7' && i.pilotMm === 4.0 && i.minBossOdMm >= 8)).toBe(true);
    expect(PRESSFIT_ITEMS.some((i) => i.id === 'brg-608' && i.nominalOdMm === 22)).toBe(true);
    expect(pressFitDiameter(22, 'press')).toBeLessThan(22);
    expect(pressFitDiameter(22, 'slip')).toBeGreaterThan(22);
    expect(pressFitDiameter(22, 'transition', 0.2)).toBeCloseTo(22.2);

    expect(TAP_DRILL_TABLE.some((e) => e.id === 'M3x0.5' && e.tapDrillMm === 2.5)).toBe(true);
    expect(TAP_DRILL_TABLE.some((e) => e.id === '1/4-20' && e.drillName === '#7')).toBe(true);
    expect(STANDARD_DRILL_TABLE.some((d) => d.name === '1/4"' && d.diameterMm === 6.35)).toBe(true);
    expect(selfTapDiameter('M3', 'tight')).toBe(2.8);
    expect(selfTapDiameter('M3', 'loose')).toBe(3.4);
    expect(selfTapDiameter('M3', 'tight', 0.2)).toBe(3.0);
    expect(suggestedHoleDiameter(15)).toBe(2);
    expect(suggestedHoleDiameter(30)).toBe(5);
    expect(suggestedHoleDiameter(60)).toBe(10);
    expect(suggestedHoleDiameter(100)).toBe(15);
    expect(suggestedHoleDiameter(150)).toBe(25);
  });

  it('supports custom counterbore and countersink overrides', () => {
    const bore = holeToolSpec(holePreset('M3', 'counterbore'), 12, 3.4, undefined, {
      headDiameterMm: 9,
      headDepthMm: 5,
    });
    expect(bore.counterBoreRadius).toBeCloseTo(4.5);
    expect(bore.counterBoreDepth).toBeCloseTo(5);

    const sink = holeToolSpec(holePreset('M3', 'countersink'), 12, 3.4, undefined, {
      headDiameterMm: 8,
      angleDeg: 82,
    });
    expect(sink.counterSinkRadius).toBeCloseTo(4);
    expect(sink.angle).toBe(82);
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
