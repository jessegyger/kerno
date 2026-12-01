import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import './revolveTool';
import './revolve';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { documentLoops } from '../sketch/loops';
import { sketchTools, toolForFeature } from '../sketch/registry';
import { useSketchStore } from '../sketch/store';
import { useSelectionStore } from '../session/selection';
import type { SweepFace } from './infer';
import {
  computeRevolveGizmoFrame,
  inferRevolveOperation,
  resolveRevolveAxisLine,
  revolveHitsSolid,
  revolveSweepRange,
} from './revolveMath';
import { useRevolveStore } from './revolveSession';
import { revolveGesture } from './revolveGesture';

function createOffsetRectangleSketch(id = 'sk') {
  const { dispatch } = useDocumentStore.getState();
  dispatch({
    type: 'sketch.create',
    version: 1,
    params: { id, plane: 'xy' },
    meta: { source: 'test' },
  });
  const lines = [
    { start: [10, 0], length: '10', angle: '0 deg' },
    { start: [20, 0], length: '10', angle: '90 deg' },
    { start: [20, 10], length: '10', angle: '180 deg' },
    { start: [10, 10], length: '10', angle: '270 deg' },
  ];
  for (const line of lines) {
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: id, plane: 'xy', ...line },
      meta: { source: 'test' },
    });
  }
}

describe('revolve tool, math, and session', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useSketchStore.setState({
      mode: 'idle',
      plane: null,
      sketchId: null,
      draft: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
    });
    useRevolveStore.setState({
      active: false,
      editingId: null,
      editSketchIds: [],
      pick: 'profiles',
      face: null,
      axis: null,
      span: 'one',
      angle: '360',
      angle2: '90',
      angleTyped: false,
      angle2Typed: false,
      operation: 'new',
      operationLocked: false,
      error: null,
      hoveredEdge: null,
      hoveredSketchLine: null,
      hoveredDatumAxis: null,
      hoveredCylinderFace: null,
    });
  });

  it('registers on V and wires timeline edit + highlight + gesture', () => {
    const tool = sketchTools().find((t) => t.id === 'revolve');
    expect(tool?.shortcut).toBe('V');
    expect(tool?.section).toBe('Solid');
    const byFeature = toolForFeature('solid.revolve');
    expect(byFeature?.edit).toBeTypeOf('function');
    expect(byFeature?.highlight).toBeTypeOf('function');
    expect(byFeature?.gesture).toBe(revolveGesture);
  });

  it('computes sweep ranges for 1-side and 2-side revolve', () => {
    expect(revolveSweepRange('one', 360, 0)).toEqual({ startAngleDeg: 0, sweepAngleDeg: 360 });
    expect(revolveSweepRange('one', -90, 0)).toEqual({ startAngleDeg: 0, sweepAngleDeg: -90 });
    expect(revolveSweepRange('one', 400, 0)).toEqual({ startAngleDeg: 0, sweepAngleDeg: 360 });
    expect(revolveSweepRange('two', 60, 45)).toEqual({ startAngleDeg: -45, sweepAngleDeg: 105 });
    expect(revolveSweepRange('two', 200, 200)).toEqual({ startAngleDeg: 0, sweepAngleDeg: 360 });
  });

  it('computes gizmo frame radially toward profile center', () => {
    const frame = computeRevolveGizmoFrame([15, 5, 0], [0, 0, 0], [0, 1, 0]);
    expect(frame.origin[0]).toBeCloseTo(0);
    expect(frame.origin[1]).toBeCloseTo(5);
    expect(frame.origin[2]).toBeCloseTo(0);
    expect(frame.u[0]).toBeCloseTo(1);
    expect(frame.normal[1]).toBeCloseTo(1);
    // v = normal x u = (0,1,0) x (1,0,0) = (0,0,-1)
    expect(frame.v[2]).toBeCloseTo(-1);
  });

  it('infers new body for sketches and cut/join for solids', () => {
    expect(inferRevolveOperation(false, false, false)).toBe('new');
    expect(inferRevolveOperation(true, false, true)).toBe('new');
    expect(inferRevolveOperation(true, true, false)).toBe('join');
    expect(inferRevolveOperation(true, true, true)).toBe('cut');
  });

  it('detects solid penetration during revolve sweep', () => {
    // Unit box in [0, 10] x [-5, 5] x [-5, 5] represented by 6 quads (12 tris)
    const boxMesh: SweepFace[] = (() => {
      const v = [
        [0, -5, -5],
        [10, -5, -5],
        [10, 5, -5],
        [0, 5, -5],
        [0, -5, 5],
        [10, -5, 5],
        [10, 5, 5],
        [0, 5, 5],
      ];
      const positions = v.flat();
      const indices = [
        0, 2, 1, 0, 3, 2, // -z
        4, 5, 6, 4, 6, 7, // +z
        0, 1, 5, 0, 5, 4, // -y
        3, 7, 6, 3, 6, 2, // +y
        0, 4, 7, 0, 7, 3, // -x
        1, 2, 6, 1, 6, 5, // +x
      ];
      return [{ positions, indices }];
    })();

    const loop = {
      origin: [0, 0, 0] as [number, number, number],
      xAxis: [1, 0, 0] as [number, number, number],
      yAxis: [0, 1, 0] as [number, number, number],
      uv: [
        [2, -2],
        [6, -2],
        [6, 2],
        [2, 2],
      ] as [number, number][],
      holes: [],
    };
    // Revolving around Z axis sweeps through X/Y quadrant and enters box [0,10]x[-5,5]x[-5,5]
    expect(revolveHitsSolid(boxMesh, [0, 0, 0], [0, 0, 1], [loop], 0, 90)).toBe(true);
    // Revolving loop around Y axis far away at z=50 misses the box
    const farLoop = {
      ...loop,
      origin: [0, 0, 50] as [number, number, number],
    };
    expect(revolveHitsSolid(boxMesh, [0, 0, 50], [0, 1, 0], [farLoop], 0, 90)).toBe(false);
  });

  it('resolves datum and sketchLine axes', () => {
    createOffsetRectangleSketch('sk');
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    const datum = resolveRevolveAxisLine(doc, { kind: 'datum', id: 'dat_axis_y' }, ctx);
    expect(datum?.dir).toEqual([0, 1, 0]);

    const lineId = (doc.features[0].params.lines as { id: string }[])[0].id;
    const skAxis = resolveRevolveAxisLine(
      doc,
      {
        kind: 'sketchLine',
        sketchId: 'sk',
        lineId,
        start: [0, 0, 0],
        end: [1, 0, 0],
      },
      ctx,
    );
    expect(skAxis?.start).toEqual([10, 0, 0]);
    expect(skAxis?.end).toEqual([20, 0, 0]);
  });

  it('dispatches solid.revolve, hides sketch, and supports undo/redo', () => {
    createOffsetRectangleSketch('sk');
    const doc = useDocumentStore.getState().document;
    const lines = (doc.features[0].params.lines as { id: string }[]).map((l) => l.id);

    useDocumentStore.getState().dispatch({
      type: 'solid.revolve',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk', lines }],
        axis: { kind: 'datum', id: 'dat_axis_y' },
        angle: '360 deg',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Revolve' },
    });

    const after = useDocumentStore.getState().document;
    expect(after.features[0].visible).toBe(false);
    expect(after.features[1].type).toBe('solid.revolve');
    const bodyId = String(after.features[1].params.body);
    expect(after.bodies[bodyId]).toBeTruthy();

    useDocumentStore.getState().undo();
    expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.revolve')).toBe(false);
    expect(useDocumentStore.getState().document.features[0].visible).not.toBe(false);

    useDocumentStore.getState().redo();
    expect(useDocumentStore.getState().document.features.some((f) => f.type === 'solid.revolve')).toBe(true);
  });

  it('session manages 1-side/2-side, flip, drag vs typed lock, and commit', () => {
    createOffsetRectangleSketch('sk');
    const loops = documentLoops(useDocumentStore.getState().document);
    expect(loops).toHaveLength(1);

    useRevolveStore.getState().open();
    const s = useRevolveStore.getState();
    expect(s.active).toBe(true);
    // Origin axes are hidden by default until toggled on
    expect(s.showOriginAxes).toBe(false);
    useRevolveStore.getState().toggleOriginAxes();
    expect(useRevolveStore.getState().showOriginAxes).toBe(true);
    useRevolveStore.getState().toggleOriginAxes();
    expect(useRevolveStore.getState().showOriginAxes).toBe(false);
    // Auto-selects single loop and moves to axis pick step
    expect(s.pick).toBe('axis');
    expect(s.operation).toBe('new');
    expect(s.angle).toBe('360');

    // Typed vs drag lock
    useRevolveStore.getState().setAngle('180', 'type');
    useRevolveStore.getState().setAngle('90', 'drag');
    expect(useRevolveStore.getState().angle).toBe('180');
    useRevolveStore.getState().armAngle();
    useRevolveStore.getState().setAngle('90', 'drag');
    expect(useRevolveStore.getState().angle).toBe('90');

    // Flip in 1-side negates angle
    useRevolveStore.getState().flip();
    expect(useRevolveStore.getState().angle).toBe('-90');

    // Switch to 2-side splits / clamps
    useRevolveStore.getState().setSpan('two');
    expect(useRevolveStore.getState().span).toBe('two');
    useRevolveStore.getState().setAngle('120', 'type');
    useRevolveStore.getState().setAngle2('45', 'type');
    useRevolveStore.getState().flip();
    expect(useRevolveStore.getState().angle).toBe('45');
    expect(useRevolveStore.getState().angle2).toBe('120');

    // Commit requires axis
    useRevolveStore.getState().commit();
    expect(useRevolveStore.getState().error).toMatch(/axis/i);

    // Pick axis & commit
    useRevolveStore.getState().setAxis({ kind: 'datum', id: 'dat_axis_y' });
    useRevolveStore.getState().commit();
    const doc = useDocumentStore.getState().document;
    const feat = doc.features.find((f) => f.type === 'solid.revolve');
    expect(feat).toBeTruthy();
    expect(feat?.params.span).toBe('two');
    expect(useRevolveStore.getState().active).toBe(false);
  });
});
