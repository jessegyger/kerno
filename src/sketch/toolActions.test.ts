import { describe, expect, it } from 'vitest';
import { registerSketchTool, runToolAction, setToolActions } from './registry';

describe('tool key actions', () => {
  it('runs the earlier order first and stops when a tool handles the key', () => {
    const ran: string[] = [];
    registerSketchTool({
      id: 'key-late',
      label: 'Late',
      section: 'Draw',
      icon: null,
      start: () => undefined,
      enterOrder: 20,
      enter: () => {
        ran.push('late');
        return true;
      },
    });
    registerSketchTool({
      id: 'key-early',
      label: 'Early',
      section: 'Draw',
      icon: null,
      start: () => undefined,
      enterOrder: 10,
      enter: () => {
        ran.push('early');
        return false;
      },
    });
    expect(runToolAction('enter')).toBe(true);
    expect(ran[0]).toBe('early');
    expect(ran).toContain('late');
  });

  it('keeps keys attached when the tool registers again', () => {
    setToolActions('key-patched', {
      dismiss: () => true,
    });
    registerSketchTool({
      id: 'key-patched',
      label: 'Patched',
      section: 'Solid',
      icon: null,
      start: () => undefined,
    });
    expect(runToolAction('dismiss')).toBe(true);
  });
});
