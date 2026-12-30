import { beforeAll, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { toolFamily, toolForFeature } from '../sketch/registry';
import '../core/commands/coreCommands';
import { usePluginStore } from '../plugins/registry';
import '../kernel/features';

describe('coil primitive command, tool registration, and kernel evaluation', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    await usePluginStore.getState().initPlugins();
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.coil command and Primitives tool with edit and highlight', () => {
    const cmd = globalCommandRegistry.get('solid.coil');
    expect(cmd).toBeDefined();

    const tool = toolForFeature('solid.coil');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('coil');
    expect(tool!.section).toBe('Primitives');
    expect(toolFamily(tool!)).toBe('primitives');
    expect(typeof tool!.edit).toBe('function');
    expect(typeof tool!.highlight).toBe('function');
  });

  it('creates a solid helical coil with expected volume', () => {
    const cmd = globalCommandRegistry.get('solid.coil')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_coil_1',
      diameter: '30 mm', // R = 15
      height: '30 mm',
      revolutions: 2,
      sectionSize: '4 mm', // r = 2
      section: 'circular',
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
    // Helix arc length L = turns * sqrt((2πR)^2 + pitch^2), volume ≈ πr^2 * L
    const pitch = 15;
    const arcLen = 2 * Math.hypot(2 * Math.PI * 15, pitch);
    const expectedVol = Math.PI * 2 * 2 * arcLen;
    expect(regen.solids[0].volume).toBeGreaterThan(expectedVol * 0.9);
    expect(regen.solids[0].volume).toBeLessThan(expectedVol * 1.1);
  });

  it('creates a tapered conical coil solid when angle is non-zero', () => {
    const cmd = globalCommandRegistry.get('solid.coil')!;
    const doc = cmd.execute(createNewDocument(), {
      id: 'feat_coil_taper',
      diameter: '30 mm',
      height: '30 mm',
      revolutions: 2,
      sectionSize: '4 mm',
      section: 'circular',
      angle: 15,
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
    expect(regen.solids[0].volume).toBeGreaterThan(0);
  });
});
