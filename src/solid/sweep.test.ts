import { beforeAll, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { toolFamily, toolForFeature } from '../sketch/registry';
import '../core/commands/coreCommands';
import './sweepTool';
import '../kernel/features';

describe('sweep command, tool registration, and kernel evaluation', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.sweep command and Create tool with edit and highlight', () => {
    const cmd = globalCommandRegistry.get('solid.sweep');
    expect(cmd).toBeDefined();

    const tool = toolForFeature('solid.sweep');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('sweep');
    expect(tool!.section).toBe('Create');
    expect(toolFamily(tool!)).toBe('solid');
    expect(typeof tool!.edit).toBe('function');
    expect(typeof tool!.highlight).toBe('function');
  });

  it('sweeps a rectangular profile along a straight path with exact volume', () => {
    const cmd = globalCommandRegistry.get('solid.sweep')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_sweep_1',
      profile: {
        kind: 'sketch',
        uv: [
          [-5, -3],
          [5, -3],
          [5, 3],
          [-5, 3],
        ],
      },
      path: {
        kind: 'custom',
        segments: [{ kind: 'line', a: [0, 0, 0], b: [0, 0, 40] }],
        points: [[0, 0, 0], [0, 0, 40]],
        closed: false,
      },
      distance: 1,
      twist: 0,
      operation: 'new_body',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const expectedVol = 10 * 6 * 40;
    expect(regen.solids[0].volume).toBeGreaterThan(expectedVol * 0.98);
    expect(regen.solids[0].volume).toBeLessThan(expectedVol * 1.02);
  });

  it('trims sweep distance ratio accurately and supports twist angle', () => {
    const cmd = globalCommandRegistry.get('solid.sweep')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_sweep_twist',
      profile: {
        kind: 'sketch',
        uv: [
          [-4, -2],
          [4, -2],
          [4, 2],
          [-4, 2],
        ],
      },
      path: {
        kind: 'custom',
        segments: [{ kind: 'line', a: [0, 0, 0], b: [0, 0, 50] }],
        points: [[0, 0, 0], [0, 0, 50]],
        closed: false,
      },
      distance: 0.5,
      twist: 90,
      operation: 'new_body',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const expectedVol = 8 * 4 * 25;
    expect(regen.solids[0].volume).toBeGreaterThan(expectedVol * 0.94);
    expect(regen.solids[0].volume).toBeLessThan(expectedVol * 1.06);
  });

  it('supports taperAngle scaling along the sweep path', () => {
    const cmd = globalCommandRegistry.get('solid.sweep')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_sweep_taper',
      profile: {
        kind: 'sketch',
        uv: [
          [-5, -5],
          [5, -5],
          [5, 5],
          [-5, 5],
        ],
      },
      path: {
        kind: 'custom',
        segments: [{ kind: 'line', a: [0, 0, 0], b: [0, 0, 20] }],
        points: [[0, 0, 0], [0, 0, 20]],
        closed: false,
      },
      distance: 1,
      twist: 0,
      taperAngle: 10,
      operation: 'new_body',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    // Outward 10° taper must produce strictly greater volume than untapered 10*10*20 = 2000
    expect(regen.solids[0].volume).toBeGreaterThan(2400);
  });
});
