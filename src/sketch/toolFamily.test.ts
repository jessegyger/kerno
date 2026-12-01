import { describe, expect, it } from 'vitest';
import { toolFamily, type SketchToolDef } from './registry';

function stub(partial: Omit<SketchToolDef, 'icon' | 'start'> & Partial<Pick<SketchToolDef, 'icon' | 'start'>>): SketchToolDef {
  return {
    icon: null,
    start: () => undefined,
    ...partial,
  };
}

describe('toolFamily', () => {
  it('defaults from section when family is omitted', () => {
    expect(toolFamily(stub({ id: 'x', label: 'X', section: 'Solid' }))).toBe('solid');
    expect(toolFamily(stub({ id: 'y', label: 'Y', section: 'Draw' }))).toBe('sketch');
    expect(toolFamily(stub({ id: 'z', label: 'Z', section: 'Constraints' }))).toBe('constraints');
  });

  it('honors an explicit family over section', () => {
    expect(toolFamily(stub({ id: 'a', label: 'A', section: 'Draw', family: 'solid' }))).toBe('solid');
    expect(toolFamily(stub({ id: 'b', label: 'B', section: 'Solid', family: 'sketch' }))).toBe('sketch');
    expect(toolFamily(stub({ id: 'c', label: 'C', section: 'Draw', family: 'constraints' }))).toBe('constraints');
  });
});
