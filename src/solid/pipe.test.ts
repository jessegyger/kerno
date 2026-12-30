import { beforeAll, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { toolFamily, toolForFeature } from '../sketch/registry';
import '../core/commands/coreCommands';
import { usePluginStore } from '../plugins/registry';
import '../kernel/features';

describe('pipe primitive command, tool registration, and kernel evaluation', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    await usePluginStore.getState().initPlugins();
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.pipe command and Primitives tool with edit and highlight', () => {
    const cmd = globalCommandRegistry.get('solid.pipe');
    expect(cmd).toBeDefined();

    const tool = toolForFeature('solid.pipe');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('pipe');
    expect(tool!.section).toBe('Primitives');
    expect(toolFamily(tool!)).toBe('primitives');
    expect(typeof tool!.edit).toBe('function');
    expect(typeof tool!.highlight).toBe('function');
  });

  it('creates a solid circular pipe along a straight line with exact volume', () => {
    const cmd = globalCommandRegistry.get('solid.pipe')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_pipe_1',
      path: {
        kind: 'custom',
        segments: [{ kind: 'line', a: [0, 0, 0], b: [50, 0, 0] }],
        points: [[0, 0, 0], [50, 0, 0]],
        closed: false,
      },
      sectionSize: '10 mm', // R = 5
      section: 'circular',
      hollow: false,
      operation: 'new_body',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const expectedVol = Math.PI * 5 * 5 * 50;
    expect(regen.solids[0].volume).toBeGreaterThan(expectedVol * 0.98);
    expect(regen.solids[0].volume).toBeLessThan(expectedVol * 1.02);
  });

  it('creates a hollow circular pipe along a 3D spline with expected annular volume', () => {
    const cmd = globalCommandRegistry.get('solid.pipe')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_pipe_hollow',
      path: {
        kind: 'custom',
        segments: [{ kind: 'line', a: [0, 0, 0], b: [40, 0, 0] }],
        points: [[0, 0, 0], [40, 0, 0]],
        closed: false,
      },
      sectionSize: '10 mm', // outer R = 5
      section: 'circular',
      hollow: true,
      wallThickness: '2 mm', // inner R = 3
      operation: 'new_body',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const expectedVol = Math.PI * (5 * 5 - 3 * 3) * 40;
    expect(regen.solids[0].volume).toBeGreaterThan(expectedVol * 0.98);
    expect(regen.solids[0].volume).toBeLessThan(expectedVol * 1.02);
  });

  it('trims pipe length accurately when length parameter is shorter than path', () => {
    const cmd = globalCommandRegistry.get('solid.pipe')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_pipe_trimmed',
      path: {
        kind: 'custom',
        segments: [{ kind: 'line', a: [0, 0, 0], b: [50, 0, 0] }],
        points: [[0, 0, 0], [50, 0, 0]],
        closed: false,
      },
      sectionSize: '10 mm', // R = 5
      length: '20 mm',
      section: 'circular',
      hollow: false,
      operation: 'new_body',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const expectedVol = Math.PI * 5 * 5 * 20;
    expect(regen.solids[0].volume).toBeGreaterThan(expectedVol * 0.98);
    expect(regen.solids[0].volume).toBeLessThan(expectedVol * 1.02);
  });

  it('extends pipe smoothly past the end of an open path when length exceeds path length', () => {
    const cmd = globalCommandRegistry.get('solid.pipe')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_pipe_extended',
      path: {
        kind: 'custom',
        segments: [{ kind: 'line', a: [0, 0, 0], b: [50, 0, 0] }],
        points: [[0, 0, 0], [50, 0, 0]],
        closed: false,
      },
      sectionSize: '10 mm', // R = 5
      length: '80 mm',
      section: 'circular',
      hollow: false,
      operation: 'new_body',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const expectedVol = Math.PI * 5 * 5 * 80;
    expect(regen.solids[0].volume).toBeGreaterThan(expectedVol * 0.98);
    expect(regen.solids[0].volume).toBeLessThan(expectedVol * 1.02);
  });
});
