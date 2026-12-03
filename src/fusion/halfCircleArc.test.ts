/**
 * Regression: a sketch arc that is half a circle must extrude to the shape Fusion
 * had — not one whose radius was applied twice.
 *
 * EV Mic Clip's clip-back is a 12.75 mm half circle about the sketch origin. The
 * bridge used to write its mid point at -16.25625 mm (centre + R × R) instead of
 * -12.75 mm, which widened the body by 3.5 mm and left the cut on it unable to
 * find its target. This fixture is the repaired export of the design's first two
 * steps, and the numbers below are Fusion's own: the profile area 1205.228 mm² is
 * the 949.875 mm² rectangle plus the half disc (π × 12.75² / 2), and the body box
 * spans x -12.75 … 37.25, y -12.75 … 12.75, z 0 … 7.5.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { globalCommandRegistry } from '../core/commands/registry';
import { createNewDocument, type DocumentModel } from '../core/document/types';
import { SMLibKernelAdapter, type TessellatedSolid } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { documentLoops } from '../sketch/loops';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/extrude';
import { readManifest } from './manifest';
import { commandsFor, planManifest } from './translate';

function bounds(solids: TessellatedSolid[]): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const solid of solids) {
    for (const face of solid.faces) {
      const p = face.positions;
      for (let i = 0; i + 2 < p.length; i += 3) {
        for (let axis = 0; axis < 3; axis += 1) {
          min[axis] = Math.min(min[axis]!, p[i + axis]!);
          max[axis] = Math.max(max[axis]!, p[i + axis]!);
        }
      }
    }
  }
  return { min, max };
}

describe('a half-circle sketch arc', () => {
  it('extrudes to the box Fusion recorded, not one widened by a doubly applied radius', async () => {
    const manifest = readManifest(
      JSON.parse(
        readFileSync(new URL('./__fixtures__/half-circle-arc.manifest.json', import.meta.url), 'utf8'),
      ),
    );
    const plan = planManifest(manifest);
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    let doc: DocumentModel = createNewDocument('half-circle-arc');
    for (const step of plan) {
      if (step.build.kind === 'unsupported') continue;
      const commands =
        step.build.kind === 'commands'
          ? step.build.commands
          : commandsFor(step, manifest, {
              loops: documentLoops(doc, true),
              solids: regenerateDocument(doc, adapter).solids,
            });
      for (const command of commands) doc = globalCommandRegistry.execute(doc, command);
    }

    const result = regenerateDocument(doc, adapter);
    expect(result.solids).toHaveLength(1);
    const { min, max } = bounds(result.solids);
    // The half circle bulges to -12.75, not to -16.25625.
    expect(min[0]).toBeCloseTo(-12.75, 2);
    expect(min[1]).toBeCloseTo(-12.75, 2);
    expect(min[2]).toBeCloseTo(0, 2);
    expect(max[0]).toBeCloseTo(37.25, 2);
    expect(max[1]).toBeCloseTo(12.75, 2);
    expect(max[2]).toBeCloseTo(7.5, 2);
  }, 120_000);
});
