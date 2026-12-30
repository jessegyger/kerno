import { beforeAll, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { toolFamily, toolForFeature } from '../sketch/registry';
import '../core/commands/coreCommands';
import '../plugins/registry';
import '../kernel/features';

describe('cylinder primitive command, tool registration, and kernel evaluation', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.cylinder command and Primitives tool with edit and highlight', () => {
    const cmd = globalCommandRegistry.get('solid.cylinder');
    expect(cmd).toBeDefined();

    const tool = toolForFeature('solid.cylinder');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('cylinder');
    expect(tool!.section).toBe('Primitives');
    expect(toolFamily(tool!)).toBe('primitives');
    expect(typeof tool!.edit).toBe('function');
    expect(typeof tool!.highlight).toBe('function');
  });

  it('creates a solid cylinder with exact volume πr²h', () => {
    const cmd = globalCommandRegistry.get('solid.cylinder')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_cyl_1',
      diameter: '20 mm',
      height: '30 mm',
      center: [0, 0, 0],
      plane: {
        kind: 'datum',
        datum: 'xy',
        origin: [0, 0, 0],
        x: [1, 0, 0],
        y: [0, 1, 0],
        normal: [0, 0, 1],
      },
      operation: 'new_body',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const expectedVol = Math.PI * 10 * 10 * 30;
    expect(regen.solids[0].volume).toBeCloseTo(expectedVol, 0);
  });

  it('cuts a negative-height cylinder cleanly out of an existing cylinder', () => {
    const cmd = globalCommandRegistry.get('solid.cylinder')!;
    let doc = cmd.execute(createNewDocument(), {
      id: 'feat_cyl_base',
      diameter: '40 mm',
      height: '40 mm',
      center: [0, 0, 0],
      plane: {
        kind: 'datum',
        datum: 'xy',
        origin: [0, 0, 0],
        x: [1, 0, 0],
        y: [0, 1, 0],
        normal: [0, 0, 1],
      },
      operation: 'new_body',
    });
    doc = cmd.execute(doc, {
      id: 'feat_cyl_cut',
      diameter: '20 mm',
      height: '-20 mm',
      center: [0, 0, 40],
      plane: {
        kind: 'datum',
        datum: 'xy',
        origin: [0, 0, 40],
        x: [1, 0, 0],
        y: [0, 1, 0],
        normal: [0, 0, 1],
      },
      operation: 'cut',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    const expectedVol = Math.PI * 20 * 20 * 40 - Math.PI * 10 * 10 * 20;
    expect(regen.solids[0].volume).toBeCloseTo(expectedVol, 0);
  });
});
