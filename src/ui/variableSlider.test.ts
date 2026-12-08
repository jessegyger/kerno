import { describe, expect, it } from 'vitest';
import {
  autoScaleStep,
  computeSliderRange,
  formatNumericExpr,
  parseSimpleNumericExpr,
} from './variableSlider';

describe('variableSlider helpers', () => {
  it('parses plain numeric expressions with optional units and rejects formulas', () => {
    expect(parseSimpleNumericExpr('10 mm', 'length')).toEqual({ value: 10, unitSuffix: ' mm' });
    expect(parseSimpleNumericExpr('0.1', 'length')).toEqual({ value: 0.1, unitSuffix: '' });
    expect(parseSimpleNumericExpr('-45 deg', 'angle')).toEqual({ value: -45, unitSuffix: ' deg' });
    expect(parseSimpleNumericExpr('2.5"', 'length')).toEqual({ value: 2.5, unitSuffix: '"' });
    expect(parseSimpleNumericExpr('width * 2', 'length')).toBeNull();
    expect(parseSimpleNumericExpr('10 + 5', 'length')).toBeNull();
    expect(parseSimpleNumericExpr('1', 'boolean')).toBeNull();
  });

  it('auto-scales stepper increments by magnitude', () => {
    expect(autoScaleStep(0.05, 'length')).toBe(0.01);
    expect(autoScaleStep(0.1, 'length')).toBe(0.1);
    expect(autoScaleStep(0.5, 'length')).toBe(0.1);
    expect(autoScaleStep(1, 'length')).toBe(1);
    expect(autoScaleStep(10, 'length')).toBe(1);
    expect(autoScaleStep(50, 'length')).toBe(1);
    expect(autoScaleStep(100, 'length')).toBe(10);
    expect(autoScaleStep(1000, 'length')).toBe(100);
    expect(autoScaleStep(250, 'count')).toBe(1);
    expect(autoScaleStep(0, 'length', 0.1)).toBe(0.1);
  });

  it('computes adaptive centered slider ranges that reformat around new values', () => {
    expect(computeSliderRange(0.1, 'length')).toEqual({ min: 0, max: 0.2, step: 0.005 });
    expect(computeSliderRange(10, 'length')).toEqual({ min: 0, max: 20, step: 0.5 });
    expect(computeSliderRange(100, 'length')).toEqual({ min: 0, max: 200, step: 5 });
    expect(computeSliderRange(-10, 'length')).toEqual({ min: -20, max: 0, step: 0.5 });
    expect(computeSliderRange(0, 'length')).toEqual({ min: -10, max: 10, step: 0.2 });
    expect(computeSliderRange(0, 'angle')).toEqual({ min: -90, max: 90, step: 1 });
    expect(computeSliderRange(6, 'count')).toEqual({ min: 0, max: 12, step: 1 });
  });

  it('formats stepped numbers without floating point drift while preserving unit suffixes', () => {
    expect(formatNumericExpr(0.1 + 0.2, ' mm')).toBe('0.3 mm');
    expect(formatNumericExpr(-0, ' deg')).toBe('0 deg');
    expect(formatNumericExpr(11, ' mm')).toBe('11 mm');
  });
});
