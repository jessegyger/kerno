import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import './commands';
import './lineTool';
import './mirrorTool';
import { runToolPointer, type ToolGestureHost } from './gesture';
import { computeMirrorPreview, mirrorSketchEntities, reflectPoint2D } from './mirror';
import { lineUv, sketchById } from './model';
import { useSketchStore } from './store';

describe('sketch mirror', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().finishSketch();
  });

  it('reflects 2D points across horizontal, vertical, and diagonal lines', () => {
    expect(reflectPoint2D([3, 5], [0, 0], [10, 0])).toEqual([3, -5]);
    expect(reflectPoint2D([3, 5], [1, 0], [1, 10])).toEqual([-1, 5]);
    const diag = reflectPoint2D([4, 0], [0, 0], [5, 5]);
    expect(diag[0]).toBeCloseTo(0, 6);
    expect(diag[1]).toBeCloseTo(4, 6);
  });

  it('mirrors lines, circles, and arcs while leaving originals and skipping the axis line', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'axis', plane: 'xy', start: [0, 0], length: '20 mm', angle: '90 deg' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [5, 2], length: '10 mm', angle: '0 deg' },
    });
    store.dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: { sketch: 'sk_1', id: 'c1', plane: 'xy', center: [8, 6], radius: '3 mm' },
    });
    store.dispatch({
      type: 'sketch.addArc',
      version: 1,
      params: { sketch: 'sk_1', id: 'a1', plane: 'xy', start: [4, 1], end: [4, 5], mid: [6, 3] },
    });

    const doc = useDocumentStore.getState().document;
    const sketch = sketchById(doc, 'sk_1')!;
    const ctx = parameterContext(doc);

    const preview = computeMirrorPreview(sketch, ['l1', 'c1', 'a1', 'axis'], 'axis', ctx);
    expect(preview).toHaveLength(3);

    const mirrored = mirrorSketchEntities(sketch, ['l1', 'c1', 'a1', 'axis'], 'axis', ctx)!;
    expect(mirrored.lines).toHaveLength(1);
    expect(mirrored.circles).toHaveLength(1);
    expect(mirrored.arcs).toHaveLength(1);
    expect(mirrored.constraints).toHaveLength(3);
    expect(mirrored.constraints.map((c) => [c.kind, c.refs])).toEqual([
      ['symmetric', ['l1', mirrored.lines[0].id, 'axis']],
      ['symmetric', ['c1', mirrored.circles[0].id, 'axis']],
      ['symmetric', ['a1', mirrored.arcs[0].id, 'axis']],
    ]);

    const uv = lineUv(mirrored.lines[0], ctx);
    expect(uv.start[0]).toBeCloseTo(-5, 5);
    expect(uv.start[1]).toBeCloseTo(2, 5);
    expect(uv.end[0]).toBeCloseTo(-15, 5);
    expect(uv.end[1]).toBeCloseTo(2, 5);

    expect(mirrored.circles[0].center[0]).toBeCloseTo(-8, 5);
    expect(mirrored.circles[0].center[1]).toBeCloseTo(6, 5);

    expect(mirrored.arcs[0].start[0]).toBeCloseTo(-4, 5);
    expect(mirrored.arcs[0].mid[0]).toBeCloseTo(-6, 5);
  });

  it('stores a mirror recipe, rebuilds the copy, and removes both on undo', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'axis', plane: 'xy', start: [0, 0], length: '10 mm', angle: '0 deg' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [2, 4], length: '6 mm', angle: '0 deg' },
    });

    store.dispatch({
      type: 'sketch.mirror',
      version: 1,
      params: { sketch: 'sk_1', entities: ['l1'], axisLineId: 'axis' },
    });

    let sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(sk.mirrors).toHaveLength(1);
    expect(sk.mirrors![0].curveIds).toEqual(['l1']);
    expect(sk.mirrors![0].axisLineId).toBe('axis');
    expect(sk.lines).toHaveLength(3);
    expect(sk.lines.some((line) => line.id.startsWith(`mcopy_${sk.mirrors![0].id}::`))).toBe(true);
    expect(Object.values(sk.constraints).filter((c) => c.kind === 'symmetric')).toHaveLength(0);

    useDocumentStore.getState().undo();
    sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(sk.lines).toHaveLength(2);
    expect(sk.mirrors ?? []).toHaveLength(0);
  });

  it('manages mirror selection, Shift/Ctrl deselect, clear, and confirm in useSketchStore', () => {
    const docStore = useDocumentStore.getState();
    docStore.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    docStore.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'axis', plane: 'xy', start: [0, 0], length: '10 mm', angle: '90 deg' },
    });
    docStore.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [3, 1], length: '4 mm', angle: '0 deg' },
    });
    docStore.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l2', plane: 'xy', start: [3, 5], length: '4 mm', angle: '0 deg' },
    });

    const sketchStore = useSketchStore.getState();
    sketchStore.openSketch('sk_1');
    sketchStore.startMirror();

    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().tool).toBe('mirror');
    expect(useSketchStore.getState().mirrorPick).toBe('objects');

    useSketchStore.getState().toggleMirrorObject('l1');
    useSketchStore.getState().toggleMirrorObject('l2');
    expect(useSketchStore.getState().mirrorObjectIds).toEqual(['l1', 'l2']);

    // Shift/Ctrl deselect removes l2 without adding unselected curves
    useSketchStore.getState().toggleMirrorObject('l2', true);
    useSketchStore.getState().toggleMirrorObject('axis', true);
    expect(useSketchStore.getState().mirrorObjectIds).toEqual(['l1']);

    // Clear objects
    useSketchStore.getState().clearMirrorObjects();
    expect(useSketchStore.getState().mirrorObjectIds).toEqual([]);

    // Re-pick l1 and l2, switch to mirror line, pick axis, and confirm
    useSketchStore.getState().toggleMirrorObject('l1');
    useSketchStore.getState().toggleMirrorObject('l2');
    useSketchStore.getState().setMirrorPick('line');
    useSketchStore.getState().setMirrorAxisLine('axis');
    expect(useSketchStore.getState().mirrorAxisLineId).toBe('axis');

    useSketchStore.getState().confirmMirror();
    expect(useSketchStore.getState().mode).toBe('sketch');
    expect(useSketchStore.getState().mirrorObjectIds).toEqual([]);
    expect(useSketchStore.getState().mirrorAxisLineId).toBeNull();

    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(sk.lines).toHaveLength(5);
  });

  it('routes pointer clicks to mirrorTool instead of lineTool when mirror is active', () => {
    const docStore = useDocumentStore.getState();
    docStore.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    docStore.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [2, 2], length: '10 mm', angle: '0 deg' },
    });
    docStore.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'axis', plane: 'xy', start: [0, 0], length: '10 mm', angle: '90 deg' },
    });

    const sketchStore = useSketchStore.getState();
    sketchStore.openSketch('sk_1');
    sketchStore.startMirror();

    let hitId = 'l1';
    const host: ToolGestureHost = {
      raycaster: new THREE.Raycaster(),
      camera: new THREE.PerspectiveCamera(),
      pickHeight: 600,
      viewWidth: 800,
      viewHeight: 600,
      arrows: [],
      markArrow: () => {},
      setCursor: () => {},
      cursor: () => 'default',
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      rememberFace: () => {},
      sketchCurveAt: () => ({ sketchId: 'sk_1', lineId: hitId }),
    };

    const ptr = { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false };
    expect(runToolPointer('pointerDown', ptr, host)).toBe(true);
    expect(useSketchStore.getState().mirrorObjectIds).toEqual(['l1']);
    expect(useSketchStore.getState().draft).toEqual([]);

    // Switch to line mode and click axis
    useSketchStore.getState().setMirrorPick('line');
    hitId = 'axis';
    expect(runToolPointer('pointerDown', ptr, host)).toBe(true);
    expect(useSketchStore.getState().mirrorAxisLineId).toBe('axis');
    expect(sketchById(useDocumentStore.getState().document, 'sk_1')!.lines).toHaveLength(2);
  });

  it('selects every curve in a marquee, and a shift marquee adds', () => {
    const docStore = useDocumentStore.getState();
    docStore.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    for (const id of ['l1', 'l2', 'l3']) {
      docStore.dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: { sketch: 'sk_1', id, plane: 'xy', start: [2, 2], length: '10 mm', angle: '0 deg' },
      });
    }
    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startMirror();

    let hitId: string | null = null;
    const host: ToolGestureHost = {
      raycaster: new THREE.Raycaster(),
      camera: new THREE.PerspectiveCamera(),
      pickHeight: 600,
      viewWidth: 800,
      viewHeight: 600,
      arrows: [],
      markArrow: () => {},
      setCursor: () => {},
      cursor: () => 'default',
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      rememberFace: () => {},
      sketchCurveAt: () => (hitId ? { sketchId: 'sk_1', lineId: hitId } : null),
    };
    const ptr = { clientX: 40, clientY: 40, shiftKey: false, ctrlKey: false, metaKey: false };

    expect(runToolPointer('pointerDown', ptr, host)).toBe(false);
    expect(runToolPointer('pointerMove', { ...ptr, buttons: 1 }, host)).toBe(false);

    useSketchStore.getState().setMirrorObjectIds(['l1', 'l2']);
    expect(useSketchStore.getState().mirrorObjectIds).toEqual(['l1', 'l2']);
    useSketchStore.getState().setMirrorObjectIds(['l3'], true);
    expect(useSketchStore.getState().mirrorObjectIds).toEqual(['l1', 'l2', 'l3']);
    useSketchStore.getState().setMirrorObjectIds(['l2']);
    expect(useSketchStore.getState().mirrorObjectIds).toEqual(['l2']);

    hitId = 'l1';
    expect(runToolPointer('pointerDown', ptr, host)).toBe(true);
    expect(useSketchStore.getState().mirrorObjectIds).toEqual(['l2', 'l1']);

    hitId = 'l2';
    expect(runToolPointer('pointerDown', { ...ptr, shiftKey: true }, host)).toBe(true);
    expect(useSketchStore.getState().mirrorObjectIds).toEqual(['l1']);

    hitId = 'l3';
    expect(runToolPointer('pointerDown', { ...ptr, shiftKey: true }, host)).toBe(true);
    expect(useSketchStore.getState().mirrorObjectIds).toEqual(['l1']);

    hitId = null;
    useSketchStore.getState().setMirrorPick('line');
    expect(runToolPointer('pointerDown', ptr, host)).toBe(true);
    expect(runToolPointer('pointerMove', { ...ptr, buttons: 1 }, host)).toBe(true);
  });

  it('keeps rectangle and centerlines completely still when dragging mirrored circles, and cleanly updates mirrored copies when dragging rectangle', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.finishSketch();

    const docStore = useDocumentStore.getState();
    const sketchId = docStore.document.features[0].id;
    let record = sketchById(docStore.document, sketchId)!;
    const [bottom, right, top, left] = record.lines;

    // Add two centerlines snapped to rectangle midpoints + one circle in lower-left corner
    docStore.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, id: 'hAxis', plane: 'xy', start: [0, 10], length: '40 mm', angle: '0 deg' },
    });
    docStore.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, id: 'vAxis', plane: 'xy', start: [20, 0], length: '20 mm', angle: '90 deg' },
    });
    docStore.dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: sketchId, kind: 'midpoint', refs: ['hAxis_p1', left.id] },
    });
    docStore.dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: sketchId, kind: 'midpoint', refs: ['hAxis_p2', right.id] },
    });
    docStore.dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: sketchId, kind: 'midpoint', refs: ['vAxis_p1', bottom.id] },
    });
    docStore.dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: sketchId, kind: 'midpoint', refs: ['vAxis_p2', top.id] },
    });
    docStore.dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: { sketch: sketchId, id: 'c1', plane: 'xy', center: [8, 4], radius: '2.5 mm' },
    });

    // Mirror c1 up across hAxis -> c2, then mirror [c1, c2] right across vAxis -> [c3, c4]
    docStore.dispatch({
      type: 'sketch.mirror',
      version: 1,
      params: { sketch: sketchId, entities: ['c1'], axisLineId: 'hAxis' },
    });
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const c2 = record.circles[1];
    docStore.dispatch({
      type: 'sketch.mirror',
      version: 1,
      params: { sketch: sketchId, entities: ['c1', c2.id], axisLineId: 'vAxis' },
    });
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.circles).toHaveLength(4);
    const [, , c3, c4] = record.circles;

    const before = record.solved;

    // 1. Multi-frame drag of c1 center -> all 4 circles move symmetrically; rectangle & centerlines stay at exact coords
    expect(useSketchStore.getState().startDragEntity(sketchId, 'c1_c', [8, 4])).toBe(true);
    useSketchStore.getState().updateDragEntity([11, 5.5], null);
    useSketchStore.getState().updateDragEntity([14, 7], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved.c1_c[0]).toBeCloseTo(14, 4);
    expect(record.solved.c1_c[1]).toBeCloseTo(7, 4);
    expect(record.solved[`${c2.id}_c`][0]).toBeCloseTo(14, 4);
    expect(record.solved[`${c2.id}_c`][1]).toBeCloseTo(13, 4);
    expect(record.solved[`${c3.id}_c`][0]).toBeCloseTo(26, 4);
    expect(record.solved[`${c3.id}_c`][1]).toBeCloseTo(7, 4);
    expect(record.solved[`${c4.id}_c`][0]).toBeCloseTo(26, 4);
    expect(record.solved[`${c4.id}_c`][1]).toBeCloseTo(13, 4);

    // Rectangle and centerlines must NOT have wiggled at all
    expect(record.solved[`${bottom.id}_p1`]).toEqual(before[`${bottom.id}_p1`]);
    expect(record.solved[`${bottom.id}_p2`]).toEqual(before[`${bottom.id}_p2`]);
    expect(record.solved[`${top.id}_p1`]).toEqual(before[`${top.id}_p1`]);
    expect(record.solved[`${top.id}_p2`]).toEqual(before[`${top.id}_p2`]);
    expect(record.solved.hAxis_p1).toEqual(before.hAxis_p1);
    expect(record.solved.hAxis_p2).toEqual(before.hAxis_p2);
    expect(record.solved.vAxis_p1).toEqual(before.vAxis_p1);
    expect(record.solved.vAxis_p2).toEqual(before.vAxis_p2);

    // 2. Dragging one mirrored copy breaks only that copy. The others stay linked.
    expect(useSketchStore.getState().startDragEntity(sketchId, `${c4.id}_c`, [26, 13])).toBe(true);
    useSketchStore.getState().updateDragEntity([30, 16], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const brokenMirror = record.mirrors!.find((item) => (item.brokenIds ?? []).includes(c4.id));
    expect(brokenMirror?.brokenIds).toEqual([c4.id]);
    expect(record.solved[`${c4.id}_c`][0]).toBeCloseTo(30, 3);
    expect(record.solved[`${c4.id}_c`][1]).toBeCloseTo(16, 3);
    expect(record.solved.c1_c[0]).toBeCloseTo(14, 3);
    expect(record.solved.c1_c[1]).toBeCloseTo(7, 3);
    expect(record.solved[`${c2.id}_c`][0]).toBeCloseTo(14, 3);
    expect(record.solved[`${c2.id}_c`][1]).toBeCloseTo(13, 3);
    expect(record.solved[`${c3.id}_c`][0]).toBeCloseTo(26, 3);
    expect(record.solved[`${c3.id}_c`][1]).toBeCloseTo(7, 3);
    expect(record.solved[`${top.id}_p1`]).toEqual(before[`${top.id}_p1`]);
    expect(record.solved[`${top.id}_p2`]).toEqual(before[`${top.id}_p2`]);
    const brokenCenter = record.solved[`${c4.id}_c`].slice();

    // 3. Drag rectangle top edge upward from y=20 to y=30 -> bottom edge & c1 stay anchored; linked copies follow the axis, the broken copy stays
    expect(useSketchStore.getState().startDragEntity(sketchId, top.id, [20, 20])).toBe(true);
    useSketchStore.getState().updateDragEntity([20, 30], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${top.id}_p1`][1]).toBeCloseTo(30, 3);
    expect(record.solved[`${bottom.id}_p1`]).toEqual([0, 0]);
    expect(record.solved[`${bottom.id}_p2`]).toEqual([40, 0]);
    expect(record.solved.hAxis_p1[1]).toBeCloseTo(15, 3);
    expect(record.solved.c1_c[0]).toBeCloseTo(14, 3);
    expect(record.solved.c1_c[1]).toBeCloseTo(7, 3);
    expect(record.solved[`${c2.id}_c`][0]).toBeCloseTo(14, 3);
    expect(record.solved[`${c2.id}_c`][1]).toBeCloseTo(23, 3);
    expect(record.solved[`${c3.id}_c`][0]).toBeCloseTo(26, 3);
    expect(record.solved[`${c3.id}_c`][1]).toBeCloseTo(7, 3);
    expect(record.solved[`${c4.id}_c`][0]).toBeCloseTo(brokenCenter[0], 3);
    expect(record.solved[`${c4.id}_c`][1]).toBeCloseTo(brokenCenter[1], 3);
  });
});
