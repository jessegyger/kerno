import { beforeAll, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import '../solid/extrude';
import { parseGcad } from '../core/document/format';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { documentLoops } from '../sketch/loops';
import { sketchById, type SketchRecord } from '../sketch/model';
import { ensureSketchSolver } from '../sketch/solver';
import { MIDPOINT_STEP_TESTS, loadMidpointStepJson } from './midpointStepTestDesigns';
import { VIEWPORT_TESTS } from './viewportTests';

function point(sketch: SketchRecord, id: string): [number, number] {
  const solved = sketch.solved[id];
  expect(solved, id).toBeTruthy();
  return [solved![0], solved![1]];
}

describe('midpoint step wall test document', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  it('is listed with the other viewport tests', () => {
    const test = VIEWPORT_TESTS.find((item) => item.id === 'midpoint-step-wall');
    expect(test?.label).toBe('Midpoint step wall');
    expect(test?.group).toBe('Sketch');
    expect(test?.description).toMatch(/midpoint/);
    expect(MIDPOINT_STEP_TESTS.map((item) => item.id)).toEqual(['midpoint-step-wall']);
  });

  it('builds a stair whose tall wall is midpoint-constrained to the long base, then extrudes it', async () => {
    const json = await loadMidpointStepJson('midpoint-step-wall', false);
    expect(json).toContain('Midpoint step wall');
    const doc = parseGcad(json);
    expect(doc.name).toBe('Midpoint step wall');
    expect(doc.rollbackIndex).toBeNull();

    const sketchFeature = doc.features.find((feature) => feature.id === 'sk_step');
    expect(sketchFeature?.name).toBe('Step');
    expect(sketchFeature?.status === 'ok' || sketchFeature?.status === 'warning').toBe(true);
    const sketch = sketchById(doc, 'sk_step')!;
    const baseStart = point(sketch, 'ln_base_p1');
    const baseEnd = point(sketch, 'ln_base_p2');
    const foot = point(sketch, 'ln_wall_p1');
    const crown = point(sketch, 'ln_wall_p2');
    expect(baseStart).toEqual([0, 0]);
    expect(baseEnd[0]).toBeCloseTo(120, 3);
    expect(baseEnd[1]).toBeCloseTo(0, 3);
    expect(foot[0]).toBeCloseTo((baseStart[0] + baseEnd[0]) / 2, 3);
    expect(foot[1]).toBeCloseTo(30, 3);
    expect(crown[0]).toBeCloseTo(foot[0], 3);
    expect(crown[1]).toBeCloseTo(80, 3);
    const mid = Object.values(sketch.constraints).find((constraint) => constraint.id === 'con_wall_mid');
    expect(mid?.kind).toBe('midpoint');
    expect(mid?.refs).toEqual(['ln_wall_p1', 'ln_base']);

    const loops = documentLoops(doc, true).filter((loop) => loop.sketchId === 'sk_step');
    expect(loops).toHaveLength(1);
    expect(doc.features.find((feature) => feature.id === 'feat_step')?.type).toBe('solid.extrude');
    expect(doc.bodies.body_step).toBeTruthy();

    const stepped = parseGcad(await loadMidpointStepJson('midpoint-step-wall', true));
    expect(stepped.rollbackIndex).toBe(stepped.features.findIndex((feature) => feature.type === 'solid.extrude'));

    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const rebuilt = regenerateDocument(doc, adapter);
    expect(rebuilt.solids).toHaveLength(1);
    for (const report of rebuilt.features) {
      expect(report.status === 'ok' || report.status === 'warning', report.statusMessage).toBe(true);
    }
  }, 30000);

});
