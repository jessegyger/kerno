import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../adapter';
import { holePreset, holeToolSpec } from '../../solid/holePresets';

describe('3D-print teardrop horizontal holes', () => {
  it('cuts a sharp 45° peak teardrop bore oriented along Print Up (+Z and custom +Y)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const { shape } = adapter.createBox('box_1', 30, 30, 30);
    const volBefore = adapter.volume(shape);
    const preset = holePreset('M6', 'clearance');
    const spec = holeToolSpec(preset, 30.02, 8);

    // createBox is centered at [0, 0, 0] => x,y,z in [-15, 15].
    // Cut horizontally into the +X face center [15, 0, 0] (inward = -X), Print Up = +Z
    const round = adapter.cutStandardHole(shape, {
      origin: [15, 0, 0],
      inward: [-1, 0, 0],
      spec,
      featureId: 'hole_round',
    });
    const teardropZ = adapter.cutStandardHole(shape, {
      origin: [15, 0, 0],
      inward: [-1, 0, 0],
      spec,
      featureId: 'hole_td_z',
      teardrop: { mode: 'peak', upAxis: [0, 0, 1], angleDeg: 45, flatWidthMm: 0.84 },
    });

    const roundRemoved = volBefore - adapter.volume(round.shape);
    const tdRemoved = volBefore - adapter.volume(teardropZ.shape);
    // Exact teardrop peak area adds R^2 * (1 - pi/4) ≈ 0.2146 * R^2 per unit depth over a circle
    const expectedExtra = 30 * (16 * (1 - Math.PI / 4));
    expect(tdRemoved - roundRemoved).toBeCloseTo(expectedExtra, 0);

    // Verify custom Print Up (+Y) also cuts cleanly with identical volume removed
    const teardropY = adapter.cutStandardHole(shape, {
      origin: [15, 0, 0],
      inward: [-1, 0, 0],
      spec,
      featureId: 'hole_td_y',
      teardrop: { mode: 'peak', upAxis: [0, 1, 0], angleDeg: 45, flatWidthMm: 0.84 },
    });
    expect(volBefore - adapter.volume(teardropY.shape)).toBeCloseTo(tdRemoved, 1);
  });

  it('cuts a flat-top bridge teardrop bore and gracefully falls back to round on vertical holes', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const { shape } = adapter.createBox('box_1', 30, 30, 30);
    const volBefore = adapter.volume(shape);
    const preset = holePreset('M6', 'clearance');
    const spec = holeToolSpec(preset, 30.02, 8);

    const flat = adapter.cutStandardHole(shape, {
      origin: [15, 0, 0],
      inward: [-1, 0, 0],
      spec,
      featureId: 'hole_td_flat',
      teardrop: { mode: 'flat', upAxis: [0, 0, 1], angleDeg: 45, flatWidthMm: 1.0 },
    });
    const round = adapter.cutStandardHole(shape, {
      origin: [15, 0, 0],
      inward: [-1, 0, 0],
      spec,
      featureId: 'hole_round2',
    });
    const flatRemoved = volBefore - adapter.volume(flat.shape);
    const roundRemoved = volBefore - adapter.volume(round.shape);
    // Flat-top removes more than round (because of the 45° roof shoulders)
    expect(flatRemoved).toBeGreaterThan(roundRemoved + 10);

    // Vertical hole (inward = -Z, parallel to Print Up = +Z): must fall back to round cleanly
    const vertical = adapter.cutStandardHole(shape, {
      origin: [0, 0, 15],
      inward: [0, 0, -1],
      spec,
      featureId: 'hole_vert',
      teardrop: { mode: 'peak', peak: 1, upAxis: [0, 0, 1], angleDeg: 45, flatWidthMm: 0.84 },
    });
    expect(volBefore - adapter.volume(vertical.shape)).toBeCloseTo(roundRemoved, 1);
  });

  it('smoothly interpolates curved teardrop arch from 0% (circle) to 50% (rounded droop arch) to 100% (sharp point)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const { shape } = adapter.createBox('box_1', 30, 30, 30);
    const volBefore = adapter.volume(shape);
    const preset = holePreset('M6', 'clearance');
    const spec = holeToolSpec(preset, 30.02, 8);

    const round = adapter.cutStandardHole(shape, {
      origin: [15, 0, 0],
      inward: [-1, 0, 0],
      spec,
      featureId: 'hole_r',
    });
    const td0 = adapter.cutStandardHole(shape, {
      origin: [15, 0, 0],
      inward: [-1, 0, 0],
      spec,
      featureId: 'hole_td0',
      teardrop: { mode: 'peak', peak: 0, upAxis: [0, 0, 1], angleDeg: 45, flatWidthMm: 0.84 },
    });
    const td50 = adapter.cutStandardHole(shape, {
      origin: [15, 0, 0],
      inward: [-1, 0, 0],
      spec,
      featureId: 'hole_td50',
      teardrop: { mode: 'peak', peak: 0.5, upAxis: [0, 0, 1], angleDeg: 45, flatWidthMm: 0.84 },
    });
    const td100 = adapter.cutStandardHole(shape, {
      origin: [15, 0, 0],
      inward: [-1, 0, 0],
      spec,
      featureId: 'hole_td100',
      teardrop: { mode: 'peak', peak: 1, upAxis: [0, 0, 1], angleDeg: 45, flatWidthMm: 0.84 },
    });

    const vRound = volBefore - adapter.volume(round.shape);
    const v0 = volBefore - adapter.volume(td0.shape);
    const v50 = volBefore - adapter.volume(td50.shape);
    const v100 = volBefore - adapter.volume(td100.shape);

    expect(v0).toBeCloseTo(vRound, 1);
    expect(v50).toBeGreaterThan(vRound + 20);
    expect(v50).toBeLessThan(v100 - 15);
  });
});
