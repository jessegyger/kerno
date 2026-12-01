import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import './sketchMoveTool';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { useSelectionStore } from '../session/selection';
import { snapRotationAngle } from '../solid/moveSnap';
import { lineUv, readSketch } from './model';
import { sketchTools } from './registry';
import {
  computeSketchMovePivot,
  computeSketchMovePreview,
  transformUv,
} from './sketchMove';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';

function activeSketch() {
  const doc = useDocumentStore.getState().document;
  const feature = doc.features.find((f) => f.type === 'sketch');
  return feature ? readSketch(feature) : null;
}

function addLine(
  id: string,
  start: [number, number],
  length: number,
  angleDeg: number,
) {
  useDocumentStore.getState().dispatch({
    type: 'sketch.addLine',
    version: 1,
    params: {
      id,
      sketch: 'sk_1',
      plane: 'xy',
      start,
      length: `${length} mm`,
      angle: `${angleDeg} deg`,
    },
  });
}

describe('Sketch Move / Copy', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useSketchStore.getState().finishSketch();
  });

  it('registers the sketchMove tool in the Draw section', () => {
    const tool = sketchTools().find((t) => t.id === 'sketchMove');
    expect(tool).toBeDefined();
    expect(tool?.section).toBe('Draw');
    expect(tool?.label).toBe('Move');
  });

  it('transforms 2D UV points with rotation around pivot followed by translation', () => {
    const pt = transformUv([10, 0], [0, 0], 5, -3, 90);
    expect(pt[0]).toBeCloseTo(5, 5);
    expect(pt[1]).toBeCloseTo(7, 5);

    const aroundPivot = transformUv([12, 4], [10, 4], 0, 0, 180);
    expect(aroundPivot[0]).toBeCloseTo(8, 5);
    expect(aroundPivot[1]).toBeCloseTo(4, 5);
  });

  it('computes pivot as bounding-box center of highlighted curves and previews only those curves', () => {
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_1', plane: 'xy' },
    });
    addLine('l_1', [0, 0], 20, 0);
    addLine('l_2', [20, 0], 10, 90);
    addLine('l_3', [100, 100], 10, 0);

    const sk = activeSketch()!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const pivot = computeSketchMovePivot(sk, ['l_1', 'l_2'], ctx);
    expect(pivot[0]).toBeCloseTo(10, 5);
    expect(pivot[1]).toBeCloseTo(5, 5);

    const preview = computeSketchMovePreview(sk, ['l_1'], pivot, 5, 0, 0, ctx);
    expect(preview.lines).toHaveLength(1);
    expect(preview.lines[0].start).toEqual([5, 0]);
    expect(preview.lines[0].end).toEqual([25, 0]);
  });

  it('moves only highlighted lines and stretches coincident neighbor lines (Fusion 360 rule)', () => {
    const { dispatch } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_1', plane: 'xy' },
    });
    addLine('l_top', [0, 10], 20, 0);
    addLine('l_right', [20, 10], 10, -90);
    addLine('l_left', [0, 0], 10, 90);
    addLine('l_other', [50, 50], 10, 0);
    dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: 'sk_1', kind: 'coincident', refs: ['l_top_p2', 'l_right_p1'] },
    });
    dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: 'sk_1', kind: 'coincident', refs: ['l_top_p1', 'l_left_p2'] },
    });

    dispatch({
      type: 'sketch.moveCopy',
      version: 1,
      params: {
        sketch: 'sk_1',
        entityIds: ['l_top'],
        pivot: [10, 10],
        tx: 0,
        ty: 15,
        angle: 0,
        copy: false,
      },
    });

    const sk = activeSketch()!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const top = lineUv(sk.lines.find((l) => l.id === 'l_top')!, ctx);
    const right = lineUv(sk.lines.find((l) => l.id === 'l_right')!, ctx);
    const left = lineUv(sk.lines.find((l) => l.id === 'l_left')!, ctx);
    const other = lineUv(sk.lines.find((l) => l.id === 'l_other')!, ctx);

    // l_top moved up by +15
    expect(top.start[1]).toBeCloseTo(25, 4);
    expect(top.end[1]).toBeCloseTo(25, 4);
    // Coincident endpoints of l_right and l_left stretched to y=25 while their other ends stayed at y=0
    expect(right.start[1]).toBeCloseTo(25, 4);
    expect(right.end[1]).toBeCloseTo(0, 4);
    expect(left.end[1]).toBeCloseTo(25, 4);
    expect(left.start[1]).toBeCloseTo(0, 4);
    // Unrelated l_other did not move
    expect(other.start).toEqual([50, 50]);
  });

  it('rotates lines with horizontal/vertical constraints without snapping back', () => {
    const { dispatch } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_1', plane: 'xy' },
    });
    addLine('l_1', [0, 0], 20, 0);
    dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: 'sk_1', kind: 'horizontal', refs: ['l_1'] },
    });

    dispatch({
      type: 'sketch.moveCopy',
      version: 1,
      params: {
        sketch: 'sk_1',
        entityIds: ['l_1'],
        pivot: [0, 0],
        tx: 0,
        ty: 0,
        angle: 45,
        copy: false,
      },
    });

    const sk = activeSketch()!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const { start: a, end: b } = lineUv(sk.lines[0], ctx);
    expect(a[0]).toBeCloseTo(0, 4);
    expect(a[1]).toBeCloseTo(0, 4);
    expect(b[0]).toBeCloseTo(20 * Math.cos(Math.PI / 4), 3);
    expect(b[1]).toBeCloseTo(20 * Math.sin(Math.PI / 4), 3);
    expect(Object.values(sk.constraints).some((c) => c.kind === 'horizontal')).toBe(false);
  });

  it('copies selected curves with copy=true, preserving originals and internal constraints, and supports single-step Undo/Redo', () => {
    const { dispatch } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_1', plane: 'xy' },
    });
    addLine('l_1', [0, 0], 10, 0);
    dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: 'sk_1', kind: 'horizontal', refs: ['l_1'] },
    });
    dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: { id: 'c_1', sketch: 'sk_1', plane: 'xy', center: [5, 5], radius: '3 mm' },
    });

    dispatch({
      type: 'sketch.moveCopy',
      version: 1,
      params: {
        sketch: 'sk_1',
        entityIds: ['l_1', 'c_1'],
        pivot: [5, 2.5],
        tx: 30,
        ty: 10,
        angle: 0,
        copy: true,
      },
    });

    let sk = activeSketch()!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    expect(sk.lines).toHaveLength(2);
    expect(sk.circles).toHaveLength(2);
    // Original preserved
    const origLine = lineUv(sk.lines[0], ctx);
    expect(origLine.start).toEqual([0, 0]);
    // Copy translated by (+30, +10)
    const copyLine = lineUv(sk.lines[1], ctx);
    expect(copyLine.start[0]).toBeCloseTo(30, 4);
    expect(copyLine.start[1]).toBeCloseTo(10, 4);
    // Horizontal constraint cloned to the copied line
    expect(
      Object.values(sk.constraints).filter((c) => c.kind === 'horizontal'),
    ).toHaveLength(2);

    // Single-step Undo restores original counts
    useDocumentStore.getState().undo();
    sk = activeSketch()!;
    expect(sk.lines).toHaveLength(1);
    expect(sk.circles).toHaveLength(1);

    // Redo restores the copies
    useDocumentStore.getState().redo();
    sk = activeSketch()!;
    expect(sk.lines).toHaveLength(2);
    expect(sk.circles).toHaveLength(2);
  });

  it('pre-seeds highlighted curves from useSelectionStore when starting sketchMove', () => {
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_1', plane: 'xy' },
    });
    addLine('l_1', [0, 0], 10, 0);
    addLine('l_2', [0, 10], 10, 0);

    useSketchStore.getState().openSketch('sk_1');
    useSelectionStore.getState().setCurves([{ kind: 'line', sketchId: 'sk_1', lineId: 'l_2' }]);

    useSketchStore.getState().startSketchMove();
    const state = useSketchStore.getState();
    expect(state.mode).toBe('draw');
    expect(state.tool).toBe('sketchMove');
    expect(state.sketchMoveIds).toEqual(['l_2']);
    expect(state.sketchMovePivot).toEqual([5, 10]);
  });

  it('supports marquee setSketchMoveIds (replace and additive) and updates pivot', () => {
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_1', plane: 'xy' },
    });
    addLine('l_1', [0, 0], 10, 0);
    addLine('l_2', [0, 10], 10, 0);
    addLine('l_3', [0, 20], 10, 0);

    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startSketchMove();
    expect(useSketchStore.getState().sketchMoveIds).toEqual([]);

    // Replace selection via marquee
    useSketchStore.getState().setSketchMoveIds(['l_1', 'l_2'], false);
    expect(useSketchStore.getState().sketchMoveIds).toEqual(['l_1', 'l_2']);
    expect(useSketchStore.getState().sketchMovePivot).toEqual([5, 5]);

    // Additive marquee selection
    useSketchStore.getState().setSketchMoveIds(['l_2', 'l_3'], true);
    expect(useSketchStore.getState().sketchMoveIds).toEqual(['l_1', 'l_2', 'l_3']);
    expect(useSketchStore.getState().sketchMovePivot).toEqual([5, 10]);

    // Empty marquee replaces with empty selection and clears pivot
    useSketchStore.getState().setSketchMoveIds([], false);
    expect(useSketchStore.getState().sketchMoveIds).toEqual([]);
    expect(useSketchStore.getState().sketchMovePivot).toBeNull();
  });

  it('snaps rotation angle at 90°, 45°, and 15° increments when snap is enabled', () => {
    expect(snapRotationAngle(87.2, true)).toEqual({ angleDeg: 90, snapped: true });
    expect(snapRotationAngle(-92.8, true)).toEqual({ angleDeg: -90, snapped: true });
    expect(snapRotationAngle(178.0, true)).toEqual({ angleDeg: 180, snapped: true });
    expect(snapRotationAngle(43.5, true)).toEqual({ angleDeg: 45, snapped: true });
    expect(snapRotationAngle(14.2, true)).toEqual({ angleDeg: 15, snapped: true });
    expect(snapRotationAngle(87.2, false)).toEqual({ angleDeg: 87.2, snapped: false });
  });
});
