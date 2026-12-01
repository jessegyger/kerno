import { beforeAll, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import '../solid/extrude';
import { ORIGIN_POINT_ID, type SketchConstraint, type SketchDimension, type SketchEntity } from './constraints';
import { buildMidpointStepDocument } from '../testFixtures/midpointStepTestDesigns';
import { blockingConstraintId, sketchIsFullyConstrained } from './dragLock';
import { sketchById } from './model';
import { ensureSketchSolver, getSketchSolver } from './solver';

describe('sketch drag lock', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  it('does not call the stair fully constrained while an edge can still be dragged', () => {
    const doc = buildMidpointStepDocument('midpoint-step-wall');
    const sketch = sketchById(doc, 'sk_step')!;
    // The check at open can run before solved coordinates are stored. That must
    // not paint the stair locked, and it must not stick after the solve arrives.
    expect(sketchIsFullyConstrained({ ...sketch, solved: {} })).toBe(false);
    expect(sketchIsFullyConstrained(sketch)).toBe(false);
  });

  it('calls a locked line fully constrained, and a free line not', () => {
    const entities: Record<string, SketchEntity> = {
      p0: { id: 'p0', kind: 'point', x: 0, y: 0 },
      p1: { id: 'p1', kind: 'point', x: 20, y: 0 },
      l0: { id: 'l0', kind: 'line', p1: 'p0', p2: 'p1' },
    };
    const lockedConstraints: Record<string, SketchConstraint> = {
      c0: { id: 'c0', kind: 'coincident', refs: ['p0', ORIGIN_POINT_ID] },
      h: { id: 'h', kind: 'horizontal', refs: ['l0'] },
    };
    const dimensions: Record<string, SketchDimension> = {
      d0: { id: 'd0', kind: 'distance', refs: ['l0'], expr: { expr: '20 mm', unit: 'length' }, driving: true },
    };
    const solved = getSketchSolver().solve({ entities, constraints: lockedConstraints, dimensions }).solved;
    expect(sketchIsFullyConstrained({ entities, constraints: lockedConstraints, dimensions, solved: {} })).toBe(true);
    expect(sketchIsFullyConstrained({ entities, constraints: lockedConstraints, dimensions, solved })).toBe(true);
    expect(
      sketchIsFullyConstrained({
        entities,
        constraints: { h: { id: 'h', kind: 'horizontal', refs: ['l0'] } },
        solved: { p0: [0, 0], p1: [20, 0], l0: [0, 0, 20, 0] },
      }),
    ).toBe(false);
  });

  it('flashes only the midpoint when the tall wall is dragged and does not move', () => {
    const doc = buildMidpointStepDocument('midpoint-step-wall');
    const sketch = sketchById(doc, 'sk_step')!;
    const blocker = blockingConstraintId(sketch, [
      { pointId: 'ln_wall_p1', x: 80, y: 30 },
      { pointId: 'ln_wall_p2', x: 80, y: 80 },
    ]);
    expect(blocker).toBe('con_wall_mid');
  });

  it('does not name a blocker when the dragged edge actually moves', () => {
    const doc = buildMidpointStepDocument('midpoint-step-wall');
    const sketch = sketchById(doc, 'sk_step')!;
    expect(
      blockingConstraintId(sketch, [
        { pointId: 'ln_base_p1', x: 0, y: 15 },
        { pointId: 'ln_base_p2', x: 120, y: 15 },
      ]),
    ).toBeNull();
  });

  it('names one constraint when a locked line is dragged, not every constraint on it', () => {
    const entities: Record<string, SketchEntity> = {
      p0: { id: 'p0', kind: 'point', x: 0, y: 0 },
      p1: { id: 'p1', kind: 'point', x: 20, y: 0 },
      l0: { id: 'l0', kind: 'line', p1: 'p0', p2: 'p1' },
    };
    const constraints: Record<string, SketchConstraint> = {
      c0: { id: 'c0', kind: 'coincident', refs: ['p0', ORIGIN_POINT_ID] },
      h: { id: 'h', kind: 'horizontal', refs: ['l0'] },
    };
    const dimensions: Record<string, SketchDimension> = {
      d0: { id: 'd0', kind: 'distance', refs: ['l0'], expr: { expr: '20 mm', unit: 'length' }, driving: true },
    };
    const solved = getSketchSolver().solve({ entities, constraints, dimensions }).solved;
    const blocker = blockingConstraintId(
      { entities, constraints, dimensions, solved },
      [
        { pointId: 'p0', x: 0, y: 15 },
        { pointId: 'p1', x: 20, y: 15 },
      ],
    );
    expect(blocker).toBe('c0');
  });
});
