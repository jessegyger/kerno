import { describe, expect, it } from 'vitest';
import './lineTool';
import './rectTool';
import './circleTool';
import { sketchSections, sketchToolForKey, sketchTools } from './registry';

describe('sketch tool registry', () => {
  it('lists a tool only because that tool registered itself', () => {
    expect(sketchTools().map((tool) => tool.id).sort()).toEqual(['circle', 'line', 'rectangle']);
    expect(sketchSections().map((group) => group.section)).toEqual(['Draw']);
    expect(sketchToolForKey('l')?.id).toBe('line');
    expect(sketchToolForKey('r')?.id).toBe('rectangle');
    expect(sketchToolForKey('c')?.id).toBe('circle');
    expect(sketchToolForKey('a')).toBeUndefined();
  });
});