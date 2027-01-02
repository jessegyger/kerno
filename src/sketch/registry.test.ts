import { describe, expect, it } from 'vitest';
import './lineTool';
import './rectTool';
import './circleTool';
import {
  registerSketchTool,
  sketchSections,
  sketchToolForKey,
  sketchTools,
  unregisterSketchTool,
} from './registry';

describe('sketch tool registry', () => {
  it('lists a tool only because that tool registered itself', () => {
    expect(sketchTools().map((tool) => tool.id).sort()).toEqual(['circle', 'line', 'rectangle']);
    expect(sketchSections().map((group) => group.section)).toEqual(['Draw']);
    expect(sketchToolForKey('l')?.id).toBe('line');
    expect(sketchToolForKey('r')?.id).toBe('rectangle');
    expect(sketchToolForKey('c')?.id).toBe('circle');
    expect(sketchToolForKey('a')).toBeUndefined();
  });

  it('merges Sketch-section tools into Draw so plugins never split or shadow native draw tools', () => {
    registerSketchTool({
      id: 'plugin:test-sketch-slot',
      label: 'Test Slot',
      section: 'Sketch',
      family: 'sketch',
      icon: null,
      start: () => {},
    });
    try {
      const sections = sketchSections();
      expect(sections.map((group) => group.section)).toEqual(['Draw']);
      const drawIds = sections[0]!.tools.map((t) => t.id);
      expect(drawIds).toContain('line');
      expect(drawIds).toContain('rectangle');
      expect(drawIds).toContain('circle');
      expect(drawIds).toContain('plugin:test-sketch-slot');
    } finally {
      unregisterSketchTool('plugin:test-sketch-slot');
    }
  });
});