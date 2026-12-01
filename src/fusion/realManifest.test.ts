/**
 * Runs a real exported design through the reader and the planner.
 *
 * The manifest is not in the repo (it is the user's own design), so this test is skipped
 * when it is not on this machine. Export a design once, save it, and every change to the
 * importer can be checked here without touching Fusion again.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readManifest, isUnsupportedStep } from './manifest';
import { planManifest } from './translate';

const FIXTURE = join(
  process.env.LOCALAPPDATA ?? process.env.HOME ?? '',
  'gcad-testdata',
  'womens-wallet.manifest.json',
);

const available = existsSync(FIXTURE);

describe.skipIf(!available)('a real Fusion export', () => {
  it('reads and plans every step', () => {
    const manifest = readManifest(JSON.parse(readFileSync(FIXTURE, 'utf8')));
    const plan = planManifest(manifest);

    const counts: Record<string, number> = {};
    for (const step of manifest.steps) {
      const kind = step.kind === 'sketch' ? 'sketch' : step.type;
      const key = isUnsupportedStep(step) ? `skipped:${kind}` : `ok:${kind}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    // eslint-disable-next-line no-console
    console.log('real export:', JSON.stringify(counts));

    expect(manifest.steps.length).toBe(plan.length);
    // The five kinds the importer rebuilds. If one of these drops to zero, the reader
    // lost it: these numbers come from Fusion's own timeline for this design.
    expect(counts['ok:sketch'] ?? 0).toBeGreaterThan(0);
    expect(counts['ok:extrude'] ?? 0).toBeGreaterThan(0);
    expect(counts['ok:move'] ?? 0).toBeGreaterThan(0);
    expect(counts['ok:fillet'] ?? 0).toBeGreaterThan(0);
    expect(counts['ok:chamfer'] ?? 0).toBeGreaterThan(0);
    expect(counts['ok:copypastebody'] ?? 0).toBeGreaterThan(0);
    expect(counts['ok:remove'] ?? 0).toBeGreaterThan(0);

    // Every readable step either has commands to run or is resolved against the model.
    for (const step of plan) {
      if (step.build.kind === 'unsupported') {
        expect(step.build.reason.length).toBeGreaterThan(0);
      } else if (step.build.kind === 'commands') {
        expect(step.build.commands.length).toBeGreaterThan(0);
      }
    }
  });

  it('reads every extrude profile and every move body', () => {
    const manifest = readManifest(JSON.parse(readFileSync(FIXTURE, 'utf8')));
    for (const step of manifest.steps) {
      if (isUnsupportedStep(step)) continue;
      if (step.kind === 'sketch') continue;
      if (step.type === 'extrude') {
        expect(step.profiles.length, `${step.name} profiles`).toBeGreaterThan(0);
        for (const profile of step.profiles) expect(profile.curves.length).toBeGreaterThan(0);
      }
      if (step.type === 'move') {
        expect(step.targets.length, `${step.name} targets`).toBeGreaterThan(0);
      }
      if (step.type === 'fillet' || step.type === 'chamfer') {
        expect(step.edges.length, `${step.name} edges`).toBeGreaterThan(0);
      }
    }
  });
});
