import { beforeAll, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { toolFamily, toolForFeature } from '../sketch/registry';
import '../core/commands/coreCommands';
import './torusTool';
import './cylinderTool';
import '../kernel/features';

describe('torus primitive command, tool registration, and kernel evaluation', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.torus command and Primitives tool with edit and highlight', () => {
    const cmd = globalCommandRegistry.get('solid.torus');
    expect(cmd).toBeDefined();

    const tool = toolForFeature('solid.torus');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('torus');
    expect(tool!.section).toBe('Primitives');
    expect(toolFamily(tool!)).toBe('primitives');
    expect(typeof tool!.edit).toBe('function');
    expect(typeof tool!.highlight).toBe('function');
  });

  it('creates a solid torus with exact volume 2π²Rr²', () => {
    const cmd = globalCommandRegistry.get('solid.torus')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_torus_1',
      diameter: '40 mm', // R = 20
      thickness: '10 mm', // r = 5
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
    const expectedVol = 2 * Math.PI * Math.PI * 20 * 5 * 5;
    expect(regen.solids[0].volume).toBeCloseTo(expectedVol, 0);
  });

  it('cuts a toroidal groove cleanly into an existing cylinder', () => {
    const cylCmd = globalCommandRegistry.get('solid.cylinder')!;
    const torusCmd = globalCommandRegistry.get('solid.torus')!;
    let doc = cylCmd.execute(createNewDocument(), {
      id: 'feat_cyl_base',
      diameter: '60 mm',
      height: '20 mm',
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
    doc = torusCmd.execute(doc, {
      id: 'feat_torus_cut',
      diameter: '40 mm',
      thickness: '8 mm',
      center: [0, 0, 20],
      plane: {
        kind: 'datum',
        datum: 'xy',
        origin: [0, 0, 20],
        x: [1, 0, 0],
        y: [0, 1, 0],
        normal: [0, 0, 1],
      },
      operation: 'cut',
    });

    const regen = regenerateDocument(doc, adapter);
    expect(regen.error).toBeUndefined();
    expect(regen.solids).toHaveLength(1);
    // Half of the torus (z <= 20) is subtracted from the cylinder top face
    const cylVol = Math.PI * 30 * 30 * 20;
    const halfTorusVol = 0.5 * 2 * Math.PI * Math.PI * 20 * 4 * 4;
    expect(regen.solids[0].volume).toBeCloseTo(cylVol - halfTorusVol, 0);
  });
});
