import { beforeAll, describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { toolFamily, toolForFeature } from '../sketch/registry';
import '../core/commands/coreCommands';
import '../kernel/features';
import './threadTool';
import { documentWithRealizedThreads } from './thread';
import { threadSizeSpec } from './threadPresets';

function cylinderDoc(): DocumentModel {
  const cmd = globalCommandRegistry.get('solid.cylinder')!;
  return cmd.execute(createNewDocument(), {
    id: 'cyl',
    diameter: '12 mm',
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
}

function sideFaceRef(probed: ReturnType<typeof regenerateDocument>) {
  const solid = probed.solids[0];
  const side =
    [...solid.nameTable.faces.entries()].find(([, entry]) => entry.signature.geomType === 'cylinder') ??
    [...solid.nameTable.faces.entries()].find(([name]) => name.includes('side') || name.includes('cyl'));
  expect(side, 'expected a cylindrical side face').toBeTruthy();
  const [name, entry] = side!;
  return {
    kind: 'topo' as const,
    body: solid.bodyId,
    name,
    signature: entry.signature,
    policy: 'best' as const,
  };
}

describe('thread command, tool, deferred vs modeled, export realize', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('registers solid.thread and Solid tool with edit and highlight', () => {
    const cmd = globalCommandRegistry.get('solid.thread');
    expect(cmd).toBeDefined();
    const tool = toolForFeature('solid.thread');
    expect(tool).toBeDefined();
    expect(tool!.id).toBe('thread');
    expect(tool!.section).toBe('Solid');
    expect(toolFamily(tool!)).toBe('solid');
    expect(typeof tool!.edit).toBe('function');
    expect(typeof tool!.highlight).toBe('function');
  });

  it('curates metric and print sizes with positive pitch', () => {
    expect(threadSizeSpec('metric', 'M6')?.pitch).toBe(1);
    expect(threadSizeSpec('print', 'P8')?.pitch).toBe(2.5);
    expect(threadSizeSpec('unc', '1/4-20')?.majorDiameter).toBeCloseTo(6.35, 3);
  });

  it('deferred thread leaves volume unchanged and reports ok', () => {
    const probed = regenerateDocument(cylinderDoc(), adapter);
    const face = sideFaceRef(probed);
    const cmd = globalCommandRegistry.get('solid.thread')!;
    const doc = cmd.execute(cylinderDoc(), {
      id: 'feat_thread_deferred',
      series: 'metric',
      size: 'M6',
      side: 'external',
      modeled: false,
      body: face.body,
      face,
    });
    const regen = regenerateDocument(doc, adapter);
    const report = regen.features.find((f) => f.id === 'feat_thread_deferred');
    expect(report?.status).toBe('ok');
    expect(report?.statusMessage).toMatch(/deferred/i);
    expect(regen.solids[0].volume).toBeCloseTo(probed.solids[0].volume, 3);
  });

  it('documentWithRealizedThreads forces modeled only on deferred threads', () => {
    const face = {
      kind: 'topo' as const,
      body: 'body_1',
      name: 'cyl/side',
      signature: {
        entity: 'face' as const,
        geomType: 'cylinder' as const,
        frame: [0, 0, 0],
        centroid: [0, 0, 0] as [number, number, number],
        size: 1,
        bbox: [0, 0, 0, 0, 0, 0] as [number, number, number, number, number, number],
        neighborNames: [] as string[],
      },
      policy: 'best' as const,
    };
    const doc: DocumentModel = {
      ...createNewDocument(),
      features: [
        {
          id: 'a',
          type: 'solid.thread',
          typeVersion: 1,
          name: 'Thread 1',
          suppressed: false,
          params: { series: 'metric', size: 'M6', side: 'external', modeled: false, body: 'body_1' },
          refs: { face },
          status: 'ok',
        },
        {
          id: 'b',
          type: 'solid.thread',
          typeVersion: 1,
          name: 'Thread 2',
          suppressed: false,
          params: { series: 'print', size: 'P8', side: 'external', modeled: true, body: 'body_1' },
          refs: { face },
          status: 'ok',
        },
        {
          id: 'c',
          type: 'solid.box',
          typeVersion: 1,
          name: 'Box',
          suppressed: false,
          params: { width: '10mm', depth: '10mm', height: '10mm' },
          refs: {},
          status: 'ok',
        },
      ],
    };
    const realized = documentWithRealizedThreads(doc);
    expect(realized).not.toBe(doc);
    expect(realized.features[0].params.modeled).toBe(true);
    expect(realized.features[1].params.modeled).toBe(true);
    expect(realized.features[2].type).toBe('solid.box');
    expect(documentWithRealizedThreads(realized)).toBe(realized);
  });

  it('modeled print thread cuts material from a matching cylinder', () => {
    const probed = regenerateDocument(cylinderDoc(), adapter);
    const face = sideFaceRef(probed);
    const cmd = globalCommandRegistry.get('solid.thread')!;
    // Ø12 cylinder ≈ P12 print major; keep length short for turns budget.
    const doc = cmd.execute(cylinderDoc(), {
      id: 'feat_thread_modeled',
      series: 'print',
      size: 'P12',
      side: 'external',
      profile: 'print',
      fit: 'loose',
      modeled: true,
      fullLength: false,
      length: '6mm',
      body: face.body,
      face,
    });
    const regen = regenerateDocument(doc, adapter);
    const report = regen.features.find((f) => f.id === 'feat_thread_modeled');
    expect(report?.status, report?.statusMessage).not.toBe('error');
    expect(regen.solids[0].volume).toBeLessThan(probed.solids[0].volume - 1);
  });
});
