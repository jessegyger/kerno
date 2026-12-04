import { describe, expect, it } from 'vitest';
import '../print/printTool';
import './FileDialogs';
import './VariablesWindow';
import { paletteActions } from './paletteActions';

describe('palette actions', () => {
  it('registers 3D Print as an S-menu action', () => {
    const action = paletteActions().find((item) => item.id === 'print3d');
    expect(action).toBeDefined();
    expect(action?.label).toBe('3D Print');
    expect(action?.section).toBe('Solid');
    expect(action?.keywords).toContain('3mf');
    expect(action?.keywords).toContain('slicer');
  });

  it('registers Variables as an S-menu action', () => {
    const action = paletteActions().find((item) => item.id === 'variables');
    expect(action?.label).toBe('Variables');
    expect(action?.section).toBe('Tools');
    expect(action?.keywords).toContain('parameters');
    expect(action?.keywords).toContain('fx');
  });

  it('registers Export as an S-menu action', () => {
    const action = paletteActions().find((item) => item.id === 'export');
    expect(action).toBeDefined();
    expect(action?.label).toBe('Export…');
    expect(action?.section).toBe('File');
    expect(action?.keywords).toContain('step');
    expect(action?.keywords).toContain('stl');
  });
});
