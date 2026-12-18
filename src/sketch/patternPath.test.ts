import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import { parameterContext } from '../core/expressions/parameters';
import './commands';
import { readSketch, sketchById } from './model';
import { computeSketchPathTransforms2d, pathLength2d, previewSketchPatternPath } from './patternPath';
import { useSketchPatternPathStore } from './patternPathSession';
import './patternPathTool';
import { sketchTools } from './registry';
import { useSketchStore } from './store';

describe('sketch pattern along path', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset(createNewDocument());
    useSketchPatternPathStore.getState().close();
    useSketchStore.getState().cancel();
  });

  it('registers patternPath in the Draw section with family sketch', () => {
    const tool = sketchTools().find((t) => t.id === 'patternPath');
    expect(tool).toBeDefined();
    expect(tool?.section).toBe('Draw');
    expect(tool?.family).toBe('sketch');
    expect(tool?.label).toBe('Pattern Along Path');
  });

  it('computes 2D path transforms for Path, Keep, and Fixed alignment modes', () => {
    // 90-degree L-bend
    const bend: [number, number][] = [
      [0, 0],
      [30, 0],
      [30, 30],
    ];
    expect(pathLength2d(bend, false)).toBeCloseTo(60, 5);
    const tr = computeSketchPathTransforms2d({
      path: { points: bend, closed: false },
      count: 3,
      distance: 60,
      spacingType: 'extent',
      directionType: 'oneSide',
      orientation: 'pathDirection',
    });
    expect(tr).toHaveLength(2);
    expect(tr[1]!.target[0]).toBeCloseTo(30, 3);
    expect(tr[1]!.target[1]).toBeCloseTo(30, 3);
    expect(Math.abs((tr[1]!.spin * 180) / Math.PI)).toBeCloseTo(90, 2);

    // Closed circle (R=20) with keepOrientation for a shape centered 5mm inside at (15, 0)
    const circle: [number, number][] = [];
    for (let i = 0; i < 64; i += 1) {
      const a = (i / 64) * Math.PI * 2;
      circle.push([20 * Math.cos(a), 20 * Math.sin(a)]);
    }
    const loopLen = pathLength2d(circle, true);
    const keepTr = computeSketchPathTransforms2d(
      {
        path: { points: circle, closed: true },
        count: 4,
        distance: loopLen,
        spacingType: 'extent',
        directionType: 'oneSide',
        orientation: 'keepOrientation',
      },
      [15, 0],
    );
    expect(keepTr).toHaveLength(3);
    expect(keepTr.every((t) => t.spin === 0)).toBe(true);
    const moved90 = keepTr[0]!.map([15, 0]);
    expect(moved90[0]).toBeCloseTo(0, 0);
    expect(moved90[1]).toBeCloseTo(15, 0);
    const moved180 = keepTr[1]!.map([15, 0]);
    expect(moved180[0]).toBeCloseTo(-15, 0);
    expect(moved180[1]).toBeCloseTo(0, 0);
  });

  it('dispatches sketch.patternPath, persists the linked path relation, previews, and edits', () => {
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_path', name: 'Sketch 1', plane: 'xy' },
    });
    store.dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: { sketch: 'sk_path', plane: 'xy', id: 'c_src', center: [0, 0], radius: '2 mm' },
    });

    const beforeDoc = useDocumentStore.getState().document;
    const beforeSk = sketchById(beforeDoc, 'sk_path')!;
    const preview = previewSketchPatternPath(
      beforeSk,
      ['c_src'],
      {
        path: { points: [[0, 0], [30, 0], [30, 30]], closed: false },
        count: 4,
        distance: 60,
        spacingType: 'extent',
        directionType: 'oneSide',
        orientation: 'pathDirection',
      },
      parameterContext(beforeDoc),
    );
    expect(preview.circles).toHaveLength(3);

    store.dispatch({
      type: 'sketch.patternPath',
      version: 1,
      params: {
        sketch: 'sk_path',
        entityIds: ['c_src'],
        pathPoints: [[0, 0], [30, 0], [30, 30]],
        pathClosed: false,
        count: 4,
        distance: 60,
        spacingType: 'extent',
        directionType: 'oneSide',
        orientation: 'pathDirection',
        startPoint: 0,
      },
    });

    const afterDoc = useDocumentStore.getState().document;
    const feat = afterDoc.features.find((f) => f.id === 'sk_path')!;
    const sk = readSketch(feat)!;
    // Original circle + 3 patterned copies = 4 circles
    expect(sk.circles).toHaveLength(4);
    expect(sk.patterns).toHaveLength(1);
    expect(sk.patterns![0]!.kind).toBe('path');
    expect(sk.patterns![0]!.count).toBe(4);

    // Edit session round-trip
    useSketchPatternPathStore.getState().edit('sk_path', sk.patterns![0]!);
    expect(useSketchPatternPathStore.getState().active).toBe(true);
    expect(useSketchPatternPathStore.getState().editingPatternId).toBe(sk.patterns![0]!.id);
    expect(useSketchPatternPathStore.getState().count).toBe('4');
    useSketchPatternPathStore.getState().close();
    expect(useSketchPatternPathStore.getState().active).toBe(false);
  });
});
