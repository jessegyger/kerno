import { describe, expect, it } from 'vitest';
import { extendThroughCut } from './throughCut';

describe('through cut', () => {
  const box = { min: -10, max: 0 };

  it('runs past a cut that meets the far side', () => {
    expect(extendThroughCut(-10, box)).toBeCloseTo(-10.5);
    expect(extendThroughCut(-9.99, box)).toBeCloseTo(-10.5);
  });

  it('keeps a cut that already continues past the solid', () => {
    expect(extendThroughCut(-12, box)).toBe(-12);
    expect(extendThroughCut(-40, box)).toBe(-40);
  });

  it('leaves a pocket that stops short', () => {
    expect(extendThroughCut(-5, box)).toBe(-5);
    expect(extendThroughCut(-9.9, box)).toBe(-9.9);
  });

  it('goes out the far side when a cut only meets the next solid', () => {
    const ahead = { min: 10, max: 40 };
    expect(extendThroughCut(10, ahead)).toBeCloseTo(40.5);
    expect(extendThroughCut(9.6, ahead)).toBeCloseTo(40.5);
    expect(extendThroughCut(8, ahead)).toBe(8);
    expect(extendThroughCut(25, ahead)).toBe(25);
  });
});
