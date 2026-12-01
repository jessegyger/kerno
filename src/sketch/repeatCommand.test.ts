import { describe, expect, it } from 'vitest';
import { registerToolSession } from '../session/toolCoordinator';
import { registerSketchTool, repeatLastCommand, sketchTools } from './registry';

function start(id: string) {
  const tool = sketchTools().find((item) => item.id === id);
  if (!tool) throw new Error(`missing ${id}`);
  tool.start();
}

describe('repeat last command', () => {
  it('does nothing until a command has been started', () => {
    expect(repeatLastCommand()).toBe(false);
  });

  it('runs the latest command again after it has finished', () => {
    const ran: string[] = [];
    registerSketchTool({
      id: 'repeat-line',
      label: 'Line',
      section: 'Draw',
      icon: null,
      start: () => ran.push('line'),
    });
    registerSketchTool({
      id: 'repeat-extrude',
      label: 'Extrude',
      section: 'Solid',
      icon: null,
      start: () => ran.push('extrude'),
    });
    start('repeat-line');
    start('repeat-extrude');
    expect(repeatLastCommand()).toBe(true);
    expect(ran).toEqual(['line', 'extrude', 'extrude']);
  });

  it('waits until the open command is finished', () => {
    let active = false;
    registerToolSession({
      id: 'repeat-busy',
      section: 'Solid',
      isActive: () => active,
      close: () => {
        active = false;
      },
    });
    const ran: string[] = [];
    registerSketchTool({
      id: 'repeat-fillet',
      label: 'Fillet',
      section: 'Solid',
      icon: null,
      start: () => ran.push('fillet'),
    });
    start('repeat-fillet');
    active = true;
    expect(repeatLastCommand()).toBe(false);
    expect(ran).toEqual(['fillet']);
    active = false;
    expect(repeatLastCommand()).toBe(true);
    expect(ran).toEqual(['fillet', 'fillet']);
  });

  it('remembers a command opened from the timeline and starts it fresh', () => {
    const ran: string[] = [];
    registerSketchTool({
      id: 'repeat-shell',
      label: 'Shell',
      section: 'Solid',
      icon: null,
      start: () => ran.push('start'),
      edit: () => ran.push('edit'),
    });
    sketchTools().find((tool) => tool.id === 'repeat-shell')!.edit!({} as never);
    expect(repeatLastCommand()).toBe(true);
    expect(ran).toEqual(['edit', 'start']);
  });
});
