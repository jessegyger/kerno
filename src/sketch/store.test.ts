import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { applyLineLock } from './snaps';
import { sketchById, sketchStrokes } from './model';
import { useSketchStore } from './store';
import { AXIS_U_ID, AXIS_V_ID } from './constraints';
import '../core/commands/coreCommands';
import { deleteSelectedLines, featureIdOf, pickedFaceOf, useSelectionStore } from '../session/selection';
import { dismissTransient } from '../ui/dismiss';
import './commands';
import './rectTool';
import '../construction/planes';

describe('selection', () => {
  it('clears a locked highlight', () => {
    useSelectionStore.getState().selectFeature('feat_1');
    useSelectionStore.getState().hoverFeature('feat_1');
    useSelectionStore.getState().clearFeature();
    expect(featureIdOf(useSelectionStore.getState().items)).toBeNull();
    expect(useSelectionStore.getState().hoveredFeature).toBeNull();
  });
});

describe('line locks', () => {
  it('holds a typed length and lets the mouse set the angle', () => {
    const uv = applyLineLock([0, 0], [3, 4], 10, null);
    expect(Math.hypot(uv[0], uv[1])).toBeCloseTo(10);
    expect(uv[0] / uv[1]).toBeCloseTo(3 / 4);
  });

  it('holds a typed angle using signed orthogonal projection and reverses smoothly in the opposite direction', () => {
    // Orthogonal projection onto 0° line: [3, 4] projects to [3, 0]
    const uv = applyLineLock([0, 0], [3, 4], null, 0);
    expect(uv[1]).toBeCloseTo(0);
    expect(uv[0]).toBeCloseTo(3);

    // 45° forward stays at +45°
    const fwd = applyLineLock([0, 0], [10, 10], null, 45);
    expect(fwd[0]).toBeCloseTo(10);
    expect(fwd[1]).toBeCloseTo(10);

    // Pulling opposite along 45° (toward 225°) follows the cursor in the opposite direction
    const rev = applyLineLock([0, 0], [-10, -10], null, 45);
    expect(rev[0]).toBeCloseTo(-10);
    expect(rev[1]).toBeCloseTo(-10);

    // Explicit length + angle keeps deterministic polar coordinates
    const polar = applyLineLock([0, 0], [-10, -10], 20, 45);
    expect(polar[0]).toBeCloseTo(20 * Math.SQRT1_2);
    expect(polar[1]).toBeCloseTo(20 * Math.SQRT1_2);
  });
});

describe('line tool session', () => {
  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
    useKernelStore.setState({ solids: [], previewSolids: null });
    useSelectionStore.getState().setFace(null);
    useSelectionStore.getState().selectFeature(null);
    useSketchStore.setState({
      mode: 'idle',
      tool: 'line',
      lineMode: 'normal',
      rectMode: 'corner',
      circleMode: 'center',
      plane: null,
      placement: null,
      showOrigin: false,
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
  });

  it('creates Sketch1 when a plane is picked and stays on it', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.addPoint([40, 0, 0]);
    store.startLine();
    const next = useSketchStore.getState();
    const sketch = sketchById(useDocumentStore.getState().document, next.sketchId!);
    expect(next.mode).toBe('draw');
    expect(next.plane).toBe('xy');
    expect(next.draft).toEqual([]);
    expect(sketch?.name).toBe('Sketch1');
    expect(sketch?.lines).toHaveLength(1);
    expect(sketch?.lines[0].length).toEqual({ expr: '40 mm', unit: 'length' });
    expect(sketch?.lines[0].angle).toEqual({ expr: '0 deg', unit: 'angle' });
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
  });

  it('switches from line to rectangle on the same sketch, and back', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startLine();
    store.addPoint([0, 0, 0]);
    const id = useSketchStore.getState().sketchId;
    store.startRectangle();
    const rectangle = useSketchStore.getState();
    expect(rectangle.tool).toBe('rectangle');
    expect(rectangle.mode).toBe('draw');
    expect(rectangle.sketchId).toBe(id);
    expect(rectangle.draft).toEqual([]);
    rectangle.addPoint([0, 0, 0]);
    rectangle.addPoint([12, 8, 0]);
    expect(sketchById(useDocumentStore.getState().document, id!)?.lines).toHaveLength(4);

    useSketchStore.getState().startLine();
    const line = useSketchStore.getState();
    expect(line.tool).toBe('line');
    expect(line.sketchId).toBe(id);
    line.addPoint([0, 0, 0]);
    line.addPoint([9, 0, 0]);
    expect(sketchById(useDocumentStore.getState().document, id!)?.lines).toHaveLength(5);
  });

  it('draws a symmetric line extending equally in both directions from the center click', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startLine();
    store.setLineMode('symmetric');
    store.addPoint([10, 5, 0]);
    expect(useSketchStore.getState().draft).toEqual([[10, 5, 0]]);

    store.addPoint([18, 5, 0]);
    const next = useSketchStore.getState();
    expect(next.draft).toEqual([]);
    const sketch = sketchById(useDocumentStore.getState().document, next.sketchId!)!;
    expect(sketch.lines).toHaveLength(1);
    expect(sketch.lines[0].start).toEqual([2, 5]);
    expect(sketch.lines[0].length).toEqual({ expr: '16 mm', unit: 'length' });
    expect(sketch.lines[0].angle).toEqual({ expr: '0 deg', unit: 'angle' });
  });

  it('respects total locked length in symmetric line mode', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startLine();
    store.setLineMode('symmetric');
    store.addPoint([10, 0, 0]);
    store.setLockLength(20);
    store.setCursor([15, 0, 0]);
    expect(useSketchStore.getState().cursor).toEqual([20, 0, 0]);

    store.commitLockedPoint();
    const sketch = sketchById(useDocumentStore.getState().document, useSketchStore.getState().sketchId!)!;
    expect(sketch.lines).toHaveLength(1);
    expect(sketch.lines[0].start).toEqual([0, 0]);
    expect(sketch.lines[0].length).toEqual({ expr: '20 mm', unit: 'length' });
  });

  it('places a rectangle as four lines and undoes them together', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startRectangle();
    store.addPoint([0, 0, 0]);
    store.addPoint([30, 10, 0]);
    const id = useSketchStore.getState().sketchId!;
    const sketch = sketchById(useDocumentStore.getState().document, id);
    expect(sketch?.lines).toHaveLength(4);
    expect(useDocumentStore.getState().undoStack.at(-1)?.label).toBe('Rectangle');
    const ends = sketchStrokes(useDocumentStore.getState().document).flat();
    expect(ends.some((point) => Math.hypot(point[0] - 30, point[1] - 10, point[2]) < 1e-6)).toBe(true);
    useDocumentStore.getState().undo();
    expect(sketchById(useDocumentStore.getState().document, id)?.lines).toHaveLength(0);
  });

  it('grows a centered rectangle both ways from the first click', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startRectangle();
    store.setRectMode('center');
    store.addPoint([10, 10, 0]);
    store.addPoint([25, 16, 0]);
    const ends = sketchStrokes(useDocumentStore.getState().document).flat();
    expect(ends).toHaveLength(8);
    expect(ends.some((point) => Math.hypot(point[0] + 5, point[1] - 4) < 1e-6)).toBe(true);
    expect(ends.some((point) => Math.hypot(point[0] - 25, point[1] - 16) < 1e-6)).toBe(true);
  });

  it('deletes one side of a rectangle and leaves the other three', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startRectangle();
    store.addPoint([0, 0, 0]);
    store.addPoint([20, 8, 0]);
    const id = useSketchStore.getState().sketchId!;
    const line = sketchById(useDocumentStore.getState().document, id)!.lines[0];
    useSelectionStore.getState().clickCurve({ kind: 'line', sketchId: id, lineId: line.id }, false);
    expect(deleteSelectedLines()).toBe(true);
    const left = sketchById(useDocumentStore.getState().document, id)!.lines;
    expect(left).toHaveLength(3);
    expect(left.some((item) => item.id === line.id)).toBe(false);
  });

  it('places a center circle as a true circle entity and undoes it in one step', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startCircle();
    const current = useSketchStore.getState();
    expect(current.tool).toBe('circle');
    expect(current.circleMode).toBe('center');

    // Place center at (0, 0), radius 10 at (10, 0)
    store.addPoint([0, 0, 0]);
    expect(useSketchStore.getState().draft).toHaveLength(1);
    store.addPoint([10, 0, 0]);
    expect(useSketchStore.getState().draft).toHaveLength(0);

    const id = useSketchStore.getState().sketchId!;
    const sketch = sketchById(useDocumentStore.getState().document, id);
    expect(sketch?.circles).toHaveLength(1);
    expect(sketch?.lines).toHaveLength(0);
    expect(sketch?.circles[0].radius).toEqual({ expr: '10 mm', unit: 'length' });

    // Undo removes the circle in 1 step
    useDocumentStore.getState().undo();
    expect(sketchById(useDocumentStore.getState().document, id)?.circles).toHaveLength(0);
  });

  it('places a 2-point circle with diameter endpoints', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startCircle();
    store.setCircleMode('twoPoint');
    expect(useSketchStore.getState().circleMode).toBe('twoPoint');

    // Diametrical endpoints: (0, 0) and (20, 0) => radius 10, center at (10, 0)
    store.addPoint([0, 0, 0]);
    store.addPoint([20, 0, 0]);

    const id = useSketchStore.getState().sketchId!;
    const sketch = sketchById(useDocumentStore.getState().document, id);
    expect(sketch?.circles).toHaveLength(1);
    expect(sketch?.lines).toHaveLength(0);
    expect(sketch?.circles[0].radius).toEqual({ expr: '10 mm', unit: 'length' });
    expect(sketch?.circles[0].center).toEqual([10, 0]);
  });

  it('places a 3-point circle through three perimeter points', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startCircle();
    store.setCircleMode('threePoint');
    expect(useSketchStore.getState().circleMode).toBe('threePoint');

    // 3 perimeter points on circle of radius 10 centered at (0, 0)
    store.addPoint([10, 0, 0]);
    expect(useSketchStore.getState().draft).toHaveLength(1);
    store.addPoint([0, 10, 0]);
    expect(useSketchStore.getState().draft).toHaveLength(2);
    store.addPoint([-10, 0, 0]);
    expect(useSketchStore.getState().draft).toHaveLength(0);

    const id = useSketchStore.getState().sketchId!;
    const sketch = sketchById(useDocumentStore.getState().document, id);
    expect(sketch?.circles).toHaveLength(1);
    expect(sketch?.lines).toHaveLength(0);
    expect(sketch?.circles[0].radius).toEqual({ expr: '10 mm', unit: 'length' });
    expect(Math.round(sketch!.circles[0].center[0])).toBe(0);
    expect(Math.round(sketch!.circles[0].center[1])).toBe(0);
  });

  it('draws an ellipse from a major axis and a minor radius, and undoes it in one step', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startEllipse();
    expect(useSketchStore.getState().tool).toBe('ellipse');

    // Major axis (0,0) to (20,0), then 6 mm across it.
    store.addPoint([0, 0, 0]);
    expect(useSketchStore.getState().draft).toHaveLength(1);
    store.addPoint([20, 0, 0]);
    expect(useSketchStore.getState().draft).toHaveLength(2);
    store.addPoint([10, 6, 0]);
    expect(useSketchStore.getState().draft).toHaveLength(0);

    const id = useSketchStore.getState().sketchId!;
    const sketch = sketchById(useDocumentStore.getState().document, id);
    expect(sketch?.ellipses).toHaveLength(1);
    expect(sketch?.ellipses[0].start).toEqual([0, 0]);
    expect(sketch?.ellipses[0].end).toEqual([20, 0]);
    expect(sketch?.ellipses[0].minor).toEqual({ expr: '6 mm', unit: 'length' });
    expect(sketch?.entities[sketch.ellipses[0].id]?.kind).toBe('ellipse');
    // The axis ends are points, so a corner snap can hold them.
    expect(sketch?.entities['ell_placeholder']).toBeUndefined();
    const ellipseId = sketch!.ellipses[0].id;
    expect(sketch?.entities[`${ellipseId}_p1`]?.kind).toBe('point');

    useDocumentStore.getState().undo();
    expect(sketchById(useDocumentStore.getState().document, id)?.ellipses).toHaveLength(0);
  });

  it('keeps an ellipse when a line is drawn into the same sketch afterwards', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startEllipse();
    store.addPoint([0, 0, 0]);
    store.addPoint([20, 0, 0]);
    store.addPoint([10, 6, 0]);

    const id = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startLine();
    useSketchStore.getState().addPoint([0, 12, 0]);
    useSketchStore.getState().addPoint([20, 12, 0]);

    const sketch = sketchById(useDocumentStore.getState().document, id);
    expect(sketch?.lines).toHaveLength(1);
    expect(sketch?.ellipses).toHaveLength(1);
  });

  it('Escape leaves the line and stays in the sketch', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xz');
    store.addPoint([0, 0, 0]);
    store.addPoint([4, 0, 4]);
    const id = useSketchStore.getState().sketchId!;
    store.cancel();
    const next = useSketchStore.getState();
    const sketch = sketchById(useDocumentStore.getState().document, id);
    expect(next.mode).toBe('sketch');
    expect(next.plane).toBe('xz');
    expect(next.sketchId).toBe(id);
    expect(next.draft).toEqual([]);
    expect(sketch?.lines).toHaveLength(1);
    expect(sketchStrokes(useDocumentStore.getState().document)[0][1][0]).toBeCloseTo(4);
    expect(sketchStrokes(useDocumentStore.getState().document)[0][1][2]).toBeCloseTo(4);
    store.cancel();
    expect(useSketchStore.getState().mode).toBe('sketch');
    expect(useSketchStore.getState().sketchId).toBe(id);
  });

  it('Finish Sketch leaves the sketch and keeps its lines', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.addPoint([12, 0, 0]);
    const id = useSketchStore.getState().sketchId!;
    store.finishSketch();
    const next = useSketchStore.getState();
    expect(next.mode).toBe('idle');
    expect(next.plane).toBeNull();
    expect(next.sketchId).toBeNull();
    expect(sketchById(useDocumentStore.getState().document, id)?.lines).toHaveLength(1);
  });

  it('places Enter at the locked length', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.setCursor([3, 4, 0]);
    store.setLockLength(10);
    store.commitLockedPoint();
    const next = useSketchStore.getState();
    const end = next.draft[1];
    expect(Math.hypot(end[0], end[1], end[2])).toBeCloseTo(10);
    expect(next.lockLength).toBeNull();
    const sketch = sketchById(useDocumentStore.getState().document, next.sketchId!);
    expect(sketch?.lines[0].length).toEqual({ expr: '10 mm', unit: 'length' });
  });

  it('undo removes the last line, then the sketch', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.addPoint([0, 25, 0]);
    store.addPoint([10, 25, 0]);
    useDocumentStore.getState().undo();
    let next = useSketchStore.getState();
    expect(sketchById(useDocumentStore.getState().document, next.sketchId!)?.lines).toHaveLength(1);
    expect(next.draft).toHaveLength(2);
    expect(next.plane).toBe('xy');
    useDocumentStore.getState().undo();
    next = useSketchStore.getState();
    expect(sketchById(useDocumentStore.getState().document, next.sketchId!)?.lines).toHaveLength(0);
    expect(next.draft).toEqual([[0, 0, 0]]);
    useDocumentStore.getState().undo();
    next = useSketchStore.getState();
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
    expect(next.plane).toBeNull();
    expect(next.sketchId).toBeNull();
    expect(next.mode).toBe('idle');
  });

  it('redo puts the undone line back on the chain', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.addPoint([30, 0, 0]);
    useDocumentStore.getState().undo();
    useDocumentStore.getState().redo();
    const next = useSketchStore.getState();
    const sketch = sketchById(useDocumentStore.getState().document, next.sketchId!);
    expect(sketch?.lines).toHaveLength(1);
    expect(next.draft).toHaveLength(2);
    expect(next.draft[1][0]).toBeCloseTo(30);
  });

  it('undo removes one finished line and keeps the rubber band on the mouse', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.addPoint([20, 0, 0]);
    store.addPoint([20, 15, 0]);
    store.addPoint([5, 15, 0]);
    store.setCursor([5, 8, 0]);
    useDocumentStore.getState().undo();
    const next = useSketchStore.getState();
    const sketch = sketchById(useDocumentStore.getState().document, next.sketchId!);
    expect(sketch?.lines).toHaveLength(2);
    expect(next.mode).toBe('draw');
    expect(next.draft).toHaveLength(3);
    expect(next.draft[2][0]).toBeCloseTo(20);
    expect(next.draft[2][1]).toBeCloseTo(15);
    expect(next.rawCursor?.[0]).toBeCloseTo(5);
    expect(next.rawCursor?.[1]).toBeCloseTo(8);
    expect(next.cursor?.[0]).toBeCloseTo(5);
    expect(next.cursor?.[1]).toBeCloseTo(8);
  });

  it('opens an existing sketch without creating another', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xz');
    const id = useSketchStore.getState().sketchId!;
    const focusBefore = useSketchStore.getState().focusPlane;
    store.cancel();
    useSketchStore.getState().openSketch(id);
    const next = useSketchStore.getState();
    expect(next.mode).toBe('sketch');
    expect(next.plane).toBe('xz');
    expect(next.sketchId).toBe(id);
    expect(next.focusPlane).toBe(focusBefore + 1);
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
  });

  it('saves the closing side of a loop', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.addPoint([10, 0, 0]);
    store.addPoint([10, 10, 0]);
    store.addPoint([0, 0, 0]);
    const next = useSketchStore.getState();
    const sketch = sketchById(useDocumentStore.getState().document, next.sketchId!);
    expect(sketch?.lines).toHaveLength(3);
    expect(next.draft).toEqual([]);
    const strokes = sketchStrokes(useDocumentStore.getState().document);
    expect(strokes[2][1][0]).toBeCloseTo(0);
    expect(strokes[2][1][1]).toBeCloseTo(0);
  });

  it('deletes the open sketch, and undo opens it again', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.addPoint([8, 0, 0]);
    const id = useSketchStore.getState().sketchId!;
    useDocumentStore.getState().movePlayhead(0);
    useDocumentStore.getState().dispatch({
      type: 'feature.delete',
      version: 1,
      params: { id },
      meta: { source: 'test' },
    });
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
    expect(useDocumentStore.getState().document.rollbackIndex).toBeNull();
    expect(useSketchStore.getState().mode).toBe('idle');
    expect(useSketchStore.getState().sketchId).toBeNull();
    useDocumentStore.getState().undo();
    const restored = useSketchStore.getState();
    expect(sketchById(useDocumentStore.getState().document, id)?.lines).toHaveLength(1);
    expect(restored.mode).toBe('sketch');
    expect(restored.sketchId).toBe(id);
    expect(restored.plane).toBe('xy');
  });

  it('starts the sketch on a selected plane and does not request the picker', () => {
    useSelectionStore.getState().selectFeature('dat_plane_xz');
    useSketchStore.getState().startLine();
    const next = useSketchStore.getState();
    expect(next.mode).toBe('draw');
    expect(next.showOrigin).toBe(false);
    expect(next.plane).toBe('xz');
    expect(next.placement).toBeNull();
    expect(next.sketchId).toBeTruthy();
    const sketch = sketchById(useDocumentStore.getState().document, next.sketchId!);
    expect(sketch?.plane).toBe('xz');
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
  });

  it('starts the sketch on a selected construction plane and does not request the picker', () => {
    useDocumentStore.getState().dispatch({
      type: 'construction.offsetPlane.create',
      version: 1,
      params: {
        id: 'cp_offset_1',
        base: { kind: 'datum', id: 'dat_plane_xy' },
        distance: '20',
        flipped: false,
      },
    });
    useSelectionStore.getState().selectFeature('cp_offset_1');
    useSketchStore.getState().startLine();
    const next = useSketchStore.getState();
    expect(next.mode).toBe('draw');
    expect(next.showOrigin).toBe(false);
    expect(next.placement?.origin[2]).toBeCloseTo(20);
    expect(next.sketchId).toBeTruthy();
    expect(next.sketchId).not.toBe('cp_offset_1');
  });

  it('always shows the origin picker in pick-plane mode even when bodies or solids exist', () => {
    useSketchStore.getState().startLine();
    expect(useSketchStore.getState().mode).toBe('pick-plane');
    expect(useSketchStore.getState().showOrigin).toBe(true);
    useSketchStore.getState().cancel();
    useDocumentStore.setState((state) => ({
      document: {
        ...state.document,
        bodies: {
          body_1: { id: 'body_1', name: 'Body1', color: '#ded8ce', visible: true, opacity: 1 },
        },
      },
    }));
    useSketchStore.getState().startLine();
    expect(useSketchStore.getState().mode).toBe('pick-plane');
    expect(useSketchStore.getState().showOrigin).toBe(true);

    // Also keep origin picker visible when kernel solids exist without document.bodies entries
    useSketchStore.getState().cancel();
    useDocumentStore.getState().reset();
    useKernelStore.setState({
      solids: [
        {
          bodyId: 'body_1#2',
          faces: [],
          edges: [],
          volume: 1,
          memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
          nameTable: { faces: new Map(), edges: new Map(), vertices: new Map(), unnamedFaces: [] },
        },
      ],
    });
    useSketchStore.getState().startLine();
    expect(useSketchStore.getState().mode).toBe('pick-plane');
    expect(useSketchStore.getState().showOrigin).toBe(true);
  });

  it('starts a sketch on the selected face instead of the origin', () => {
    useSelectionStore.getState().setFace({
      bodyId: 'body_1',
      faceName: 'cap',
      origin: [4, 5, 12],
      normal: [0, 0, 1],
    });
    useSketchStore.getState().startLine();
    const next = useSketchStore.getState();
    expect(next.mode).toBe('draw');
    expect(next.showOrigin).toBe(false);
    expect(next.plane).toBe('xy');
    // Face-hosted sketches project world origin (0,0,0) onto the face plane instead of using the click point.
    expect(next.placement?.origin).toEqual([0, 0, 12]);
    expect(next.placement?.normal[2]).toBeCloseTo(1);
    next.addPoint([4, 5, 12]);
    next.addPoint([14, 5, 12]);
    const sketch = sketchById(useDocumentStore.getState().document, next.sketchId!);
    expect(sketch?.placement?.origin[2]).toBeCloseTo(12);
    const strokes = sketchStrokes(useDocumentStore.getState().document);
    expect(strokes[0][0][2]).toBeCloseTo(12);
    expect(strokes[0][1][2]).toBeCloseTo(12);
    expect(strokes[0][1][0]).toBeCloseTo(14);
  });

  it('adds a new sketch on a plane that already has one, and leaves the first sketch alone', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([0, 0, 0]);
    store.addPoint([10, 0, 0]);
    const first = useSketchStore.getState().sketchId!;
    store.finishSketch();
    useDocumentStore.getState().movePlayhead(1);
    useSketchStore.getState().pickPlane('xy');
    const second = useSketchStore.getState().sketchId!;
    useSketchStore.getState().addPoint([2, 2, 0]);
    useSketchStore.getState().addPoint([8, 2, 0]);
    const doc = useDocumentStore.getState().document;
    expect(second).not.toBe(first);
    expect(doc.rollbackIndex).toBeNull();
    expect(doc.features.filter((feature) => feature.type === 'sketch')).toHaveLength(2);
    expect(sketchById(doc, first)?.lines).toHaveLength(1);
    expect(sketchById(doc, second)?.lines).toHaveLength(1);
    expect(doc.features.at(-1)?.id).toBe(second);
  });

  it('starts a new sketch when the selected face is not the open one', () => {
    useSelectionStore.getState().setFace({
      bodyId: 'body_1',
      faceName: 'front',
      origin: [0, 0, 0],
      normal: [0, -1, 0],
    });
    useSketchStore.getState().startLine();
    const first = useSketchStore.getState().sketchId!;
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSelectionStore.getState().setFace({
      bodyId: 'body_1',
      faceName: 'side',
      origin: [20, 0, 5],
      normal: [1, 0, 0],
    });
    useSketchStore.getState().startLine();
    const second = useSketchStore.getState().sketchId!;
    useSketchStore.getState().addPoint([20, 0, 5]);
    useSketchStore.getState().addPoint([20, 0, 15]);
    const doc = useDocumentStore.getState().document;
    expect(second).not.toBe(first);
    expect(sketchById(doc, first)?.lines).toHaveLength(1);
    expect(sketchById(doc, second)?.lines).toHaveLength(1);
    const host = sketchById(doc, second)?.host;
    expect(host?.kind).toBe('topo');
    expect(host?.body).toBe('body_1');
    expect(host?.name).toBe('side');
    expect(host?.name).not.toMatch(/^face_/);
    expect(doc.features.find((feature) => feature.id === second)?.params).not.toHaveProperty('host');
    expect(doc.features.find((feature) => feature.id === second)?.refs.host).toEqual(host);
    expect(doc.rollbackIndex).toBeNull();
  });

  it('editing an earlier sketch rolls the timeline back, and finish returns to the tip', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    const first = useSketchStore.getState().sketchId!;
    store.addPoint([0, 0, 0]);
    store.addPoint([10, 0, 0]);
    store.finishSketch();
    store.pickPlane('xz');
    store.addPoint([0, 0, 0]);
    store.addPoint([0, 0, 10]);
    store.finishSketch();
    useSketchStore.getState().openSketch(first, true);
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(1);
    expect(useSketchStore.getState().sketchId).toBe(first);
    useSketchStore.getState().finishSketch();
    expect(useDocumentStore.getState().document.rollbackIndex).toBeNull();
    expect(useSketchStore.getState().mode).toBe('idle');
  });

  it('discards empty sketches automatically on finishSketch', () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    expect(useDocumentStore.getState().document.features).toHaveLength(1);
    store.finishSketch();
    expect(useDocumentStore.getState().document.features).toHaveLength(0);
    expect(useDocumentStore.getState().undoStack).toHaveLength(0);
    expect(useSketchStore.getState().mode).toBe('idle');
  });

  it('shows a hidden sketch when it is edited, and undo hides it again', () => {
    const { dispatch, setFeatureVisible, undo } = useDocumentStore.getState();
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_hide', plane: 'xy' } });
    setFeatureVisible('sk_hide', false);
    expect(useDocumentStore.getState().document.features[0].visible).toBe(false);
    useSketchStore.getState().openSketch('sk_hide', true);
    expect(useDocumentStore.getState().document.features[0].visible).toBeUndefined();
    expect(useSketchStore.getState().mode).toBe('sketch');
    undo();
    expect(useDocumentStore.getState().document.features[0].visible).toBe(false);
    expect(useSketchStore.getState().mode).toBe('idle');
  });
});

describe('escape', () => {
  it('clears a selected face', () => {
    useSelectionStore.getState().setFace({
      bodyId: 'body_1',
      faceName: 'cap',
      origin: [0, 0, 1],
      normal: [0, 0, 1],
    });
    dismissTransient();
    expect(pickedFaceOf(useSelectionStore.getState().items)).toBeNull();
  });
});

describe('axis intersection constraint inference', () => {
  it('infers pointOnCurve on origin axes when snapKind is infer', () => {
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
    useKernelStore.setState({ solids: [], previewSolids: null });
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    useSketchStore.setState({ snapKind: 'infer' });
    store.addPoint([25, 0, 0]);
    useSketchStore.setState({ snapKind: 'infer' });
    store.addPoint([0, 15, 0]);

    const sketchId = useSketchStore.getState().sketchId!;
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.lines).toHaveLength(1);
    const constraints = Object.values(sketch.constraints);
    const hasU = constraints.some((c) => c.kind === 'pointOnCurve' && c.refs.includes(AXIS_U_ID));
    const hasV = constraints.some((c) => c.kind === 'pointOnCurve' && c.refs.includes(AXIS_V_ID));
    expect(hasU).toBe(true);
    expect(hasV).toBe(true);
  });

  it('clears highlighted surface loop, face, and curve selection when starting a sketch drawing tool', () => {
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
    useKernelStore.setState({ solids: [], previewSolids: null });
    const store = useSketchStore.getState();
    store.pickPlane('xy');

    // Simulate clicking a surface loop (e.g. a closed circle profile) and hovering it
    useSelectionStore.getState().clickRegion('sk1:circle_0', false);
    useSelectionStore.getState().hoverRegion('sk1:circle_0');
    useSelectionStore.getState().clickCurve({ kind: 'line', sketchId: store.sketchId!, lineId: 'c1' }, false);
    useSelectionStore.getState().setFace({
      bodyId: 'body_1',
      faceName: 'top',
      origin: [0, 0, 10],
      normal: [0, 0, 1],
    });

    store.startCircle();
    const sel = useSelectionStore.getState();
    expect(sel.items.filter((i) => i.kind === 'region')).toHaveLength(0);
    expect(sel.hoveredRegion).toBeNull();
    expect(pickedFaceOf(sel.items)).toBeNull();
    expect(sel.items.filter((i) => i.kind === 'sketchEntity')).toHaveLength(0);
  });
});


