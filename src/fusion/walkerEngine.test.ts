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

  it('selects and extrudes the smaller +Y arch when two regions share identical curve IDs', async () => {
    const manifest = {
      version: 1,
      source: {
        app: 'fusion',
        designId: 'synthetic:shared-curve-arch',
        designName: 'Shared Curve Arch',
        exportedAt: '2026-12-21T00:00:00.000Z',
        units: 'mm',
      },
      parameters: [],
      steps: [
        {
          kind: 'sketch',
          id: 'sketch:Sketch1',
          name: 'Sketch1',
          frame: {
            origin: [0, 0, 0],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            normal: [0, 0, 1],
          },
          curves: [
            { kind: 'line', start: [-35, -30], end: [35, -30] },
            { kind: 'line', start: [35, -30], end: [35, 10] },
            { kind: 'line', start: [35, 10], end: [-35, 10] },
            { kind: 'line', start: [-35, 10], end: [-35, -30] },
          ],
        },
        {
          kind: 'feature',
          type: 'extrude',
          id: 'tl-1',
          name: 'Extrude1',
          sketchStepId: 'sketch:Sketch1',
          sketchName: 'Sketch1',
          profiles: [{ curves: [0, 1, 2, 3], area: 2800 }],
          distance: '10 mm',
          span: 'one',
          operation: 'new',
        },
        {
          kind: 'sketch',
          id: 'sketch:Sketch2',
          name: 'Sketch2',
          frame: {
            origin: [0, 0, 10],
            xAxis: [1, 0, 0],
            yAxis: [0, 1, 0],
            normal: [0, 0, 1],
          },
          curves: [
            { kind: 'line', start: [-35, 10], end: [35, 10] },
            { kind: 'circle', center: [0, 0], radius: 20 },
            { kind: 'circle', center: [0, 0], radius: 30 },
          ],
        },
        {
          kind: 'feature',
          type: 'extrude',
          id: 'tl-3',
          name: 'Extrude2',
          sketchStepId: 'sketch:Sketch2',
          sketchName: 'Sketch2',
          profiles: [{ curves: [0, 1, 2], area: 579.347 }],
          distance: '-10 mm',
          span: 'one',
          operation: 'join',
          targets: [
            {
              name: 'Body1',
              centroid: [0, -10, 5],
              bbox: [-35, -30, 0, 35, 10, 10],
            },
          ],
        },
      ],
    };

    const session = await FusionWalkerSession.create(manifest);
    const report = session.run({ stopOnError: true });
    expect(report.errors, report.firstError?.message).toBe(0);
    expect(report.applied).toBe(4);
    expect(report.solids).toHaveLength(1);
    expect(report.solids[0]?.bbox?.max[1]).toBeCloseTo(30, 0);
  }, 120_000);
});
