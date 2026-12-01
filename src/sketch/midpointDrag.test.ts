import { beforeAll, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import '../solid/extrude';
import { globalCommandRegistry } from '../core/commands/registry';
import type { DocumentModel } from '../core/document/types';
import { buildMidpointStepDocument } from '../testFixtures/midpointStepTestDesigns';
import type { SketchConstraint, SketchEntity } from './constraints';
import { parameterContext } from '../core/expressions/parameters';
import { solveSketchForFaceDrag } from '../solid/sketchFaceLink';
import { sketchById, type SketchParams } from './model';
import { ensureSketchSolver, getSketchSolver } from './solver';

function move(doc: DocumentModel, targets: { pointId: string; x: number; y: number }[]): DocumentModel {
  return globalCommandRegistry.execute(doc, {
    type: 'sketch.moveEntities',
    version: 1,
    params: { sketch: 'sk_step', targets },
  });
}

function xy(doc: DocumentModel, id: string): [number, number] {
  const sketch = sketchById(doc, 'sk_step');
  const solved = sketch?.solved[id];
  expect(solved, id).toBeTruthy();
  return [solved![0], solved![1]];
}

function hasMidpoint(doc: DocumentModel): boolean {
  const sketch = sketchById(doc, 'sk_step');
  return Object.values(sketch?.constraints ?? {}).some((constraint) => constraint.kind === 'midpoint');
}

describe('midpoint sketch drag', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  it('keeps a point that can reach the segment on the segment midpoint', () => {
    const entities: Record<string, SketchEntity> = {
      p1: { id: 'p1', kind: 'point', x: 0, y: 0 },
      p2: { id: 'p2', kind: 'point', x: 40, y: 0 },
      line: { id: 'line', kind: 'line', p1: 'p1', p2: 'p2' },
      foot: { id: 'foot', kind: 'point', x: 20, y: 0 },
      crown: { id: 'crown', kind: 'point', x: 20, y: 30 },
      wall: { id: 'wall', kind: 'line', p1: 'foot', p2: 'crown' },
    };
    const constraints: Record<string, SketchConstraint> = {
      h: { id: 'h', kind: 'horizontal', refs: ['line'] },
      v: { id: 'v', kind: 'vertical', refs: ['wall'] },
      mid: { id: 'mid', kind: 'midpoint', refs: ['foot', 'line'] },
    };
    const input = { entities, constraints };
    const dragged = getSketchSolver().solveDrag(input, [
      { pointId: 'p1', x: 0, y: 0 },
      { pointId: 'p2', x: 60, y: 0 },
    ]);
    expect(dragged.status === 'ok' || dragged.status === 'redundant').toBe(true);
    expect(dragged.solved.p2[0]).toBeCloseTo(60, 3);
    expect(dragged.solved.foot[0]).toBeCloseTo(30, 3);
    expect(dragged.solved.foot[1]).toBeCloseTo(0, 3);
    expect(dragged.solved.crown[0]).toBeCloseTo(30, 3);
  });

  it('drags the stair base and keeps the wall centered without flattening the riser', () => {
    const doc = buildMidpointStepDocument('midpoint-step-wall');
    const lifted = move(doc, [
      { pointId: 'ln_base_p1', x: 0, y: 15 },
      { pointId: 'ln_base_p2', x: 120, y: 15 },
    ]);
    expect(xy(lifted, 'ln_base_p1')[1]).toBeCloseTo(15, 3);
    expect(xy(lifted, 'ln_base_p2')[1]).toBeCloseTo(15, 3);
    expect(xy(lifted, 'ln_wall_p1')[0]).toBeCloseTo(60, 3);
    expect(xy(lifted, 'ln_wall_p1')[1]).toBeCloseTo(30, 3);
    expect(xy(lifted, 'ln_wall_p2')[1]).toBeCloseTo(80, 3);
    expect(hasMidpoint(lifted)).toBe(true);

    const stretched = move(doc, [
      { pointId: 'ln_base_p1', x: -10, y: 0 },
      { pointId: 'ln_base_p2', x: 140, y: 0 },
    ]);
    const start = xy(stretched, 'ln_base_p1');
    const end = xy(stretched, 'ln_base_p2');
    const foot = xy(stretched, 'ln_wall_p1');
    expect(start[0]).toBeCloseTo(-10, 3);
    expect(end[0]).toBeCloseTo(140, 3);
    expect(foot[0]).toBeCloseTo((start[0] + end[0]) / 2, 3);
    expect(foot[1]).toBeCloseTo(30, 3);
    expect(xy(stretched, 'ln_wall_p2')[0]).toBeCloseTo(foot[0], 3);
    expect(xy(stretched, 'ln_wall_p2')[1]).toBeCloseTo(80, 3);
    expect(hasMidpoint(stretched)).toBe(true);
  });

  it('makes the tall wall taller and keeps the midpoint', () => {
    const doc = buildMidpointStepDocument('midpoint-step-wall');
    const taller = move(doc, [{ pointId: 'ln_wall_p2', x: 60, y: 100 }]);
    expect(xy(taller, 'ln_wall_p2')[1]).toBeCloseTo(100, 3);
    expect(xy(taller, 'ln_wall_p1')).toEqual([60, 30]);
    expect(xy(taller, 'ln_base_p2')[0]).toBeCloseTo(120, 3);
    expect(hasMidpoint(taller)).toBe(true);
  });

  it('keeps the tall wall locked when it is dragged, and the rest of the stair stays put', () => {
    const doc = buildMidpointStepDocument('midpoint-step-wall');
    const shifted = move(doc, [
      { pointId: 'ln_wall_p1', x: 80, y: 30 },
      { pointId: 'ln_wall_p2', x: 80, y: 80 },
    ]);
    expect(xy(shifted, 'ln_wall_p1')[0]).toBeCloseTo(60, 3);
    expect(xy(shifted, 'ln_wall_p1')[1]).toBeCloseTo(30, 3);
    expect(xy(shifted, 'ln_wall_p2')[0]).toBeCloseTo(60, 3);
    expect(xy(shifted, 'ln_wall_p2')[1]).toBeCloseTo(80, 3);
    expect(xy(shifted, 'ln_base_p1')[0]).toBeCloseTo(0, 3);
    expect(xy(shifted, 'ln_base_p1')[1]).toBeCloseTo(0, 3);
    expect(xy(shifted, 'ln_base_p2')[0]).toBeCloseTo(120, 3);
    expect(xy(shifted, 'ln_base_p2')[1]).toBeCloseTo(0, 3);
    expect(xy(shifted, 'ln_right_p2')[0]).toBeCloseTo(120, 3);
    expect(xy(shifted, 'ln_right_p2')[1]).toBeCloseTo(30, 3);
    expect(xy(shifted, 'ln_left_p1')[0]).toBeCloseTo(0, 3);
    expect(xy(shifted, 'ln_left_p1')[1]).toBeCloseTo(80, 3);
    expect(hasMidpoint(shifted)).toBe(true);
  });

  it('drops the midpoint when the wall face is pulled, and leaves the base where it is', () => {
    const doc = buildMidpointStepDocument('midpoint-step-wall');
    const feature = doc.features.find((item) => item.id === 'sk_step');
    expect(feature).toBeTruthy();
    const { solvedParams } = solveSketchForFaceDrag(
      {
        kind: 'sketch-curve',
        featureId: 'feat_step',
        sketchId: 'sk_step',
        sketchFeature: feature!,
        curveId: 'ln_wall',
        curveKind: 'line',
        plane: 'xy',
        placement: null,
        normalUv: [1, 0],
        dragTargets: [
          { pointId: 'ln_wall_p1', startX: 60, startY: 30 },
          { pointId: 'ln_wall_p2', startX: 60, startY: 80 },
        ],
        baseSketchParams: feature!.params as unknown as SketchParams,
        extrudeDepth: 30,
        extrudeSpan: 'one',
      },
      20,
      parameterContext(doc),
    );
    const solved = solvedParams.solved ?? {};
    expect(solved.ln_wall_p1[0]).toBeCloseTo(80, 3);
    expect(solved.ln_wall_p1[1]).toBeCloseTo(30, 3);
    expect(solved.ln_wall_p2[0]).toBeCloseTo(80, 3);
    expect(solved.ln_wall_p2[1]).toBeCloseTo(80, 3);
    expect(solved.ln_base_p1[0]).toBeCloseTo(0, 3);
    expect(solved.ln_base_p2[0]).toBeCloseTo(120, 3);
    expect(solved.ln_right_p2[0]).toBeCloseTo(120, 3);
    expect(solved.ln_right_p2[1]).toBeCloseTo(30, 3);
    expect(solved.ln_left_p1[0]).toBeCloseTo(0, 3);
    expect(Object.values(solvedParams.constraints ?? {}).some((constraint) => constraint.kind === 'midpoint')).toBe(
      false,
    );
  });
});
