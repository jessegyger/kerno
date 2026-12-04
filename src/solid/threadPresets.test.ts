import { describe, expect, it } from 'vitest';
import {
  defaultThreadFit,
  defaultThreadProfile,
  defaultThreadSize,
  threadDepthMm,
  threadSeriesLabel,
  threadSizeSpec,
  threadSizesFor,
} from './threadPresets';

describe('threadPresets', () => {
  it('lists curated sizes per series', () => {
    expect(threadSizesFor('metric').some((s) => s.id === 'M3')).toBe(true);
    expect(threadSizesFor('print').every((s) => s.pitch >= 2)).toBe(true);
    expect(threadSizeSpec('unf', '1/4-28')?.pitch).toBeCloseTo(25.4 / 28, 5);
  });

  it('defaults print to loose trapezoid profile', () => {
    expect(defaultThreadSize('print')).toBe('P8');
    expect(defaultThreadFit('print')).toBe('loose');
    expect(defaultThreadProfile('print')).toBe('print');
    expect(defaultThreadProfile('metric')).toBe('sharp');
    expect(threadSeriesLabel('print')).toMatch(/print/i);
  });

  it('computes positive cutting depth with fit bias', () => {
    const std = threadDepthMm(1, 'sharp', 'standard');
    const loose = threadDepthMm(1, 'sharp', 'loose');
    const print = threadDepthMm(2.5, 'print', 'loose');
    expect(std).toBeGreaterThan(0.4);
    expect(loose).toBeGreaterThan(std);
    expect(print).toBeGreaterThan(1);
  });
});
