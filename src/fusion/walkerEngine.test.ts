import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractManifestFromExport, FusionWalkerSession } from './walkerEngine';

describe('FusionWalkerSession (AI-controllable headless walker)', () => {
  it('walks half-circle-arc step by step, resets cleanly, and generates a regression test', async () => {
    const raw = JSON.parse(
      readFileSync(new URL('./__fixtures__/half-circle-arc.manifest.json', import.meta.url), 'utf8'),
    );
    const session = await FusionWalkerSession.create(raw);

    // Step 1: sketch
    const step0 = session.stepNext();
    expect(step0?.status).toBe('applied');
    expect(step0?.type).toBe('sketch');
    expect(session.getCursor()).toBe(1);

    // Step 2: extrude
    const step1 = session.stepNext();
    expect(step1?.status).toBe('applied');
    expect(step1?.type).toBe('extrude');
    expect(step1?.bodyCount).toBe(1);

    // Reset and run full walk
    session.reset();
    expect(session.getCursor()).toBe(0);
    const report = session.run({ stopOnError: true });
    expect(report.errors).toBe(0);
    expect(report.applied).toBe(2);
    expect(report.solids).toHaveLength(1);
    expect(report.solids[0]?.bbox?.min[0]).toBeCloseTo(-12.75, 2);

    // Slice fixture & generate test
    const sliced = session.sliceFixture(1);
    expect(sliced.steps).toHaveLength(2);
    const testCode = session.generateRegressionTest('my-sample-case', 1);
    expect(testCode).toContain("Fusion regression: my-sample-case");
    expect(testCode).toContain('../__fixtures__/my-sample-case.manifest.json');
  }, 120_000);

  it('unwraps a v2 dump.json envelope via extractManifestFromExport', () => {
    const rawManifest = JSON.parse(
      readFileSync(new URL('./__fixtures__/half-circle-arc.manifest.json', import.meta.url), 'utf8'),
    );
    const dumpV2 = {
      version: 2,
      kind: 'kerno-fusion-dump',
      source: rawManifest.source,
      sketches: [],
      timeline: [],
      replayManifest: rawManifest,
    };
    const { manifest, dump } = extractManifestFromExport(dumpV2);
    expect(dump).toBe(dumpV2);
    expect(manifest.steps).toHaveLength(2);
  });
});
