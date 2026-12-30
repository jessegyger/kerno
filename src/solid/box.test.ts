import { beforeAll, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { toolFamily, toolForFeature } from '../sketch/registry';
import '../core/commands/coreCommands';
import '../plugins/registry';
import '../kernel/features';

describe('box primitive command, tool registration, and kernel evaluation', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.box command and Primitives tool with edit and highlight', () => {
    const cmd = globalCommandRegistry.get('solid.box');
    expect(cmd).toBeDefined();

    const tool = toolForFeature('solid.box');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('box');
    expect(tool!.section).toBe('Primitives');
    expect(toolFamily(tool!)).toBe('primitives');
    expect(typeof tool!.edit).toBe('function');
    expect(typeof tool!.highlight).toBe('function');
  });

  it('creates a solid box with exact volume L*W*H', () => {
    const cmd = globalCommandRegistry.get('solid.box')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_box_1',
      length: '30 mm',
      width: '20 mm',
      height: '15 mm',
      corner: [0, 0, 0],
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
    expect(regen.solids[0].volume).toBeCloseTo(30 * 20 * 15, 0);
  });

  it('cuts a negative-height box pocket cleanly out of an existing box', () => {
    const cmd = globalCommandRegistry.get('solid.box')!;
    let doc = cmd.execute(createNewDocument(), {
      id: 'feat_box_base',
      length: '40 mm',
      width: '40 mm',
      height: '20 mm',
      corner: [0, 0, 0],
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
      id: 'feat_box_cut',
      length: '20 mm',
      width: '20 mm',
      height: '-10 mm',
      corner: [10, 10, 20],
      plane: {
        kind: 'datum',
        datum: 'xy',
        origin: [10, 10, 20],
        x: [1, 0, 0],
        y: [0, 1, 0],
        normal: [0, 0, 1],
      },
      operation: 'cut',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    expect(regen.solids[0].volume).toBeCloseTo(40 * 40 * 20 - 20 * 20 * 10, 0);
  });
});
