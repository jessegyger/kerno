import { describe, expect, it } from 'vitest';
import {
  classifyFdmFit,
  formatCountRatio,
  isAlignedWithPrintUp,
  layersToMm,
  snapMmToLayerHeight,
  wallsToMm,
} from './printToolMath';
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
});
