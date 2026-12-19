import { describe, expect, it } from 'vitest';
import {
  autoPrintPitchMm,
  defaultThreadFit,
  defaultThreadProfile,
  defaultThreadSize,
  threadClearanceMm,
  threadDepthMm,
  threadSeriesLabel,
  threadSizeSpec,
  threadSizesFor,
  threadToothGeometry,
} from './threadPresets';

describe('threadPresets', () => {
  it('lists curated sizes per series including expanded metric/print/auto', () => {
    expect(threadSizesFor('metric').some((s) => s.id === 'M3')).toBe(true);
    expect(threadSizesFor('metric').some((s) => s.id === 'M30')).toBe(true);
    expect(threadSizesFor('print').some((s) => s.id === 'AUTO')).toBe(true);
    expect(threadSizesFor('print').every((s) => s.pitch >= 2)).toBe(true);
    expect(threadSizeSpec('unf', '1/4-28')?.pitch).toBeCloseTo(25.4 / 28, 5);
    expect(autoPrintPitchMm(24)).toBe(3.5);
  });

  it('defaults print to auto-fit, standard clearance, and 45° printable flank', () => {
    expect(defaultThreadSize('print')).toBe('AUTO');
    expect(defaultThreadFit('print')).toBe('standard');
    expect(defaultThreadProfile('print')).toBe('print');
    expect(defaultThreadProfile('metric')).toBe('sharp');
    expect(threadSeriesLabel('print')).toMatch(/print/i);
  });

  it('computes exact flank angles, depths, and radial clearance presets', () => {
    const p45 = threadToothGeometry(3, 'print', 'standard');
    const p50 = threadToothGeometry(3, 'print50', 'standard');
    const p60 = threadToothGeometry(3, 'sharp', 'exact');

    expect(p45.flankAngleDeg).toBe(45);
    expect(p45.depth).toBeCloseTo(3 * 0.35, 4);
    expect(p45.clearance).toBeCloseTo(0.15, 4);

    expect(p50.flankAngleDeg).toBe(50);
    expect(p50.depth).toBeGreaterThan(p45.depth);

    expect(p60.flankAngleDeg).toBe(60);
    expect(p60.depth).toBeCloseTo(3 * 0.541266, 3);
    expect(p60.clearance).toBe(0);

    expect(threadClearanceMm('snug')).toBeCloseTo(0.08, 4);
    expect(threadClearanceMm('loose')).toBeCloseTo(0.3, 4);
    expect(threadClearanceMm('standard', 0.32)).toBeCloseTo(0.32, 4);
    expect(threadDepthMm(2.5, 'print', 'loose')).toBeCloseTo(2.5 * 0.35, 4);

    // Custom depth override: shallower keeps 45° flank angle and 50/50 mating symmetry; deeper stays valid
    const shallow = threadToothGeometry(4, 'print', 'standard', null, 0.8);
    expect(shallow.depth).toBeCloseTo(0.8, 4);
    expect(shallow.flankAngleDeg).toBe(45);
    expect(shallow.grooveMouthHalf + shallow.grooveRootHalf).toBeCloseTo(2, 4);

    const deep = threadToothGeometry(4, 'print', 'standard', null, 2.2);
    expect(deep.depth).toBeCloseTo(2.2, 4);
    expect(deep.grooveMouthHalf + deep.grooveRootHalf).toBeCloseTo(2, 4);
  });
});
