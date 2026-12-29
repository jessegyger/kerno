import { describe, expect, it } from 'vitest';
import {
  checkBedFit,
  checkLiveExtrudeBedFit,
  classifyFdmFit,
  formatCountRatio,
  isAlignedWithPrintUp,
  layersToMm,
  snapMmToLayerHeight,
  wallsToMm,
} from './printToolMath';
import { computeOverhangOverlay, overhangAngleFromVerticalDeg } from './overhangAnalysis';
import { createDocumentPrintProfile, FILAMENT_PRESETS, PRINTER_PRESETS } from './printProfiles';

describe('printToolMath', () => {
  it('checks alignment with Print Up axis cleanly', () => {
    expect(isAlignedWithPrintUp([0, 0, 1], [0, 0, 1])).toBe(true);
    expect(isAlignedWithPrintUp([0, 0, -1], [0, 0, 1])).toBe(true);
    expect(isAlignedWithPrintUp([1, 0, 0], [0, 0, 1])).toBe(false);
    expect(isAlignedWithPrintUp([0, 1, 0], [0, 1, 0])).toBe(true);
  });

  it('formats exact and fractional layer/wall counts cleanly', () => {
    expect(formatCountRatio(50)).toBe('50');
    expect(formatCountRatio(49.999)).toBe('50');
    expect(formatCountRatio(12.5)).toBe('12.5');
    expect(formatCountRatio(3.3333)).toBe('3.33');
    expect(formatCountRatio(-0.0001)).toBe('0');
  });

  it('snaps distances to exact multiples of layer height and converts layers/walls to mm', () => {
    expect(snapMmToLayerHeight(10.07, 0.2)).toBe(10);
    expect(snapMmToLayerHeight(10.12, 0.2)).toBe(10.2);
    expect(snapMmToLayerHeight(-3.14, 0.2)).toBe(-3.2);
    expect(layersToMm(25, 0.2)).toBe(5);
    expect(layersToMm(10, 0.16)).toBe(1.6);
    expect(wallsToMm(3, 0.42)).toBe(1.26);
    expect(wallsToMm(4, 0.45)).toBe(1.8);
  });

  it('classifies measured gaps between mating bodies into FDM fit labels', () => {
    const profile = createDocumentPrintProfile(PRINTER_PRESETS[0]!, FILAMENT_PRESETS[0]!);
    expect(classifyFdmFit(0, profile)).toBe('Flush (0 gap)');
    expect(classifyFdmFit(0.05, profile)).toBe('Press / Interference');
    expect(classifyFdmFit(profile.material.clearanceSnugMm, profile)).toBe('Snug fit');
    expect(classifyFdmFit(profile.material.clearanceStandardMm, profile)).toBe('Standard clearance');
    expect(classifyFdmFit(profile.material.clearanceLooseMm, profile)).toBe('Loose fit');
    expect(classifyFdmFit(5, profile)).toBeNull();
  });

  it('checks printer bed fit with 90° XY rotation and computes exact maxUniformScale', () => {
    const mk4 = PRINTER_PRESETS.find((p) => p.presetId === 'prusa-mk4s')!; // 250 x 210 x 220
    const profile = createDocumentPrintProfile(mk4, FILAMENT_PRESETS[0]!);

    // 200 x 240 fits when rotated 90° on a 250 x 210 bed
    const rotatedFit = checkBedFit(200, 240, 100, profile);
    expect(rotatedFit.fits).toBe(true);

    // 260 x 100 x 250 exceeds X (250) and Z (220)
    const over = checkBedFit(260, 100, 250, profile);
    expect(over.fits).toBe(false);
    expect(over.overflowX).toBeCloseTo(10, 4);
    expect(over.overflowZ).toBeCloseTo(30, 4);
    expect(over.maxUniformScale).toBeCloseTo(220 / 250, 4);
  });

  it('computes overhang angles and ignores build-plate contact faces in Overhang Analysis', () => {
    expect(overhangAngleFromVerticalDeg(0, 0, 1, [0, 0, 1])).toBe(0);
    expect(overhangAngleFromVerticalDeg(1, 0, 0, [0, 0, 1])).toBe(0);
    expect(overhangAngleFromVerticalDeg(0, 0, -1, [0, 0, 1])).toBeCloseTo(90, 4);
    expect(overhangAngleFromVerticalDeg(1, 0, -1, [0, 0, 1])).toBeCloseTo(45, 4);

    // Triangle 1: bottom face on the build plate (z = 0, normal -Z) -> ignored!
    // Triangle 2: elevated horizontal bridge (z = 10, normal -Z) -> flagged critical!
    const positions = new Float32Array([
      0, 0, 0, 10, 0, 0, 0, 10, 0, // CW from top => normal -Z at z=0 (bed contact)
      0, 0, 10, 0, 10, 10, 10, 0, 10, // normal -Z at z=10 (elevated overhang)
    ]);
    const indices = new Uint32Array([0, 2, 1, 3, 4, 5]);
    const out = computeOverhangOverlay(
      [{ bodyId: 'body_1', faces: [{ positions, indices }] }],
      { bodies: { body_1: { id: 'body_1', name: 'Body1', visible: true, color: '#cccccc', opacity: 1 } } },
      45,
    );
    expect(out.positions.length).toBe(9); // Only 1 triangle (3 verts * 3 coords)
    expect(out.stats.criticalAreaMm2).toBeCloseTo(50, 2);
    expect(out.stats.marginalAreaMm2).toBe(0);
  });

  it('detects bed overflow live for sketch extrudes and face pulls without needing previewSolids or overhangs', () => {
    const profile = createDocumentPrintProfile(PRINTER_PRESETS[0]!, FILAMENT_PRESETS[0]!);
    const bedZ = profile.printer.bedZ;
    const bedX = profile.printer.bedX;
    // 1. Brand-new sketch extrude (no existing solid, no overhang): 40x40 square extruded past bedZ
    const sketchPts: [number, number, number][] = [
      [0, 0, 0],
      [40, 0, 0],
      [40, 40, 0],
      [0, 40, 0],
    ];
    const overSketch = checkLiveExtrudeBedFit({
      profile,
      upAxis: [0, 0, 1],
      operation: 'new',
      span: 'one',
      distance1Mm: bedZ + 44,
      sketchPoints: sketchPts,
      normal: [0, 0, 1],
    });
    expect(overSketch).not.toBeNull();
    expect(overSketch!.fits).toBe(false);
    expect(overSketch!.overflowZ).toBeCloseTo(44, 2);

    // 2. Existing 100x100x100 box pushed outward past bedX along +X
    const boxPos = new Float32Array([0, 0, 0, 100, 100, 100]);
    const overPull = checkLiveExtrudeBedFit({
      profile,
      upAxis: [0, 0, 1],
      baseSolid: { faces: [{ positions: boxPos }] },
      operation: 'join',
      span: 'one',
      distance1Mm: bedX - 100 + 30,
      normal: [1, 0, 0],
    });
    expect(overPull).not.toBeNull();
    expect(overPull!.fits).toBe(false);
    expect(overPull!.overflowX).toBeCloseTo(30, 2);
  });
});
