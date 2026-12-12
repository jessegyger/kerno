import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import '../core/commands/coreCommands';
import './commands';
import './patternRectTool';
import { placeOnPlane } from '../viewport/sketchSnapOverlay';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { useSelectionStore } from '../session/selection';
import { sketchById } from './model';
import {
  applySketchPatternRect,
  computePatternAxisOffsets,
  computePatternRectPreview,
  curveExtentsAlongAxis,
  resolveBetweenPointsAnchor,
  resolveTwoPickSpan,
} from './patternRect';
import { sketchTools } from './registry';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';

describe('2D Sketch Rectangular Pattern Tool', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useSketchStore.getState().finishSketch();
  });

  it('registers the Rectangular Pattern tool in the Draw section and pre-seeds selected sketch curves', () => {
    const tool = sketchTools().find((t) => t.id === 'patternRect');
    expect(tool).toBeDefined();
    expect(tool?.label).toBe('Rectangular Pattern');
    expect(tool?.section).toBe('Draw');

    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().finishStroke();

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const lineId = sk.lines[0].id;

    useSelectionStore.getState().clickCurve({ kind: 'line', sketchId, lineId }, false);
    tool!.start();

    const state = useSketchStore.getState();
    expect(state.mode).toBe('draw');
    expect(state.tool).toBe('patternRect');
    expect(state.patternObjectIds).toEqual([lineId]);
    expect(state.patternMode).toBe('distance');
  });

  it('supports marquee box selection via setPatternObjectIds (replace and additive)', () => {
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().startPatternRect();

    useSketchStore.getState().setPatternObjectIds(['l_1', 'l_2'], false);
    expect(useSketchStore.getState().patternObjectIds).toEqual(['l_1', 'l_2']);

    useSketchStore.getState().setPatternObjectIds(['l_2', 'l_3'], true);
    expect(useSketchStore.getState().patternObjectIds).toEqual(['l_1', 'l_2', 'l_3']);

    useSketchStore.getState().setPatternObjectIds(['l_4'], false);
    expect(useSketchStore.getState().patternObjectIds).toEqual(['l_4']);
  });

  it('creates a 1D and 2D Distance pattern (Total & Spacing, positive & negative) with single-step Undo/Redo', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([5, 5, 0]);
    useSketchStore.getState().addPoint([7, 5, 0]); // radius 2 circle at (5,5)

    const sk0 = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sk0.circles).toHaveLength(1);
    const circleId = sk0.circles[0].id;

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds([circleId]);
    useSketchStore.getState().setPatternMode('distance');
    useSketchStore.getState().setPatternStepType('total');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('20'); // steps of 0, 10, 20 along +U
    useSketchStore.getState().setPatternCount2(2);
    useSketchStore.getState().setPatternDist2('-15'); // steps of 0, -15 along -V

    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const skAfter = sketchById(useDocumentStore.getState().document, sketchId)!;
    // 3 * 2 = 6 total circles (1 original + 5 copies)
    expect(skAfter.circles).toHaveLength(6);

    const centers = skAfter.circles.map((c) => {
      const pt = skAfter.solved[c.centerId ?? `${c.id}_c`] ?? c.center;
      return [Math.round(pt[0]), Math.round(pt[1])];
    });
    expect(centers).toEqual(
      expect.arrayContaining([
        [5, 5],
        [5, -10],
        [15, 5],
        [15, -10],
        [25, 5],
        [25, -10],
      ]),
    );

    // Single-step Undo restores to 1 circle
    useDocumentStore.getState().undo();
    const skUndone = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(skUndone.circles).toHaveLength(1);

    // Redo restores all 6 circles
    useDocumentStore.getState().redo();
    const skRedone = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(skRedone.circles).toHaveLength(6);
  });

  it('supports Spacing stepType in Distance mode', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([2, 0, 0]);

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = sk.circles[0].id;
    const ctx = parameterContext(useDocumentStore.getState().document);

    const { offsets } = computePatternAxisOffsets(
      sk,
      [circleId],
      {
        mode: 'distance',
        stepType: 'spacing',
        count1: 4,
        distance1: 12,
        count2: 1,
        distance2: 0,
      },
      ctx,
    );
    expect(offsets).toEqual([
      [12, 0],
      [24, 0],
      [36, 0],
    ]);
  });

  it('evenly spaces a 2D array of parts between all 4 sides of a rectangle in Between Points mode (Axis 1 + Axis 2)', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    // Draw outer 100x60 rectangle from (0,0) to (100,60)
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([100, 60, 0]);

    // Draw a circle of radius 5 centered at (15, 12):
    // X extent: [10, 20] -> left margin to x=0 is 10
    // Y extent: [7, 17]  -> bottom margin to y=0 is 7
    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([15, 12, 0]);
    useSketchStore.getState().addPoint([20, 12, 0]);

    const sk0 = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = sk0.circles[0].id;

    // Start Rectangular Pattern and switch to Between Points mode
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds([circleId]);
    useSketchStore.getState().setPatternMode('points');
    expect(useSketchStore.getState().patternPick).toBe('axis1Start');

    // Step 1: Pick Axis 1 Start at left wall (0, 30) and End at right wall (100, 30)
    useSketchStore.getState().pickPatternPoint({ uv: [0, 30] });
    expect(useSketchStore.getState().patternPick).toBe('axis1End');
    useSketchStore.getState().pickPatternPoint({ uv: [100, 30] });
    // Automatically advances to Axis 2 Start!
    expect(useSketchStore.getState().patternPick).toBe('axis2Start');

    // Step 2: Pick Axis 2 Start at bottom wall (50, 0) and End at top wall (50, 60)
    useSketchStore.getState().pickPatternPoint({ uv: [50, 0] });
    expect(useSketchStore.getState().patternPick).toBe('axis2End');
    useSketchStore.getState().pickPatternPoint({ uv: [50, 60] });
    expect(useSketchStore.getState().patternPick).toBe('objects');

    // Set 3 columns x 2 rows
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternCount2(2);

    const ctx = parameterContext(useDocumentStore.getState().document);
    const infoCheck = computePatternAxisOffsets(
      sk0,
      [circleId],
      {
        mode: 'points',
        count1: 3,
        distance1: 0,
        count2: 2,
        distance2: 0,
        axis1Start: useSketchStore.getState().patternAxis1Start?.uv,
        axis1End: useSketchStore.getState().patternAxis1End?.uv,
        axis2Start: useSketchStoreStoreUv('axis2Start'),
        axis2End: useSketchStoreStoreUv('axis2End'),
      },
      ctx,
    );
    expect(infoCheck.axis1Info?.margin).toBeCloseTo(10, 5);
    expect(infoCheck.axis2Info?.margin).toBeCloseTo(7, 5);

    // Confirm pattern
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const skAfter = sketchById(useDocumentStore.getState().document, sketchId)!;
    // 3 * 2 = 6 circles
    expect(skAfter.circles).toHaveLength(6);

    const centers = skAfter.circles.map((c) => {
      const pt = skAfter.solved[c.centerId ?? `${c.id}_c`] ?? c.center;
      return [Number(pt[0].toFixed(3)), Number(pt[1].toFixed(3))];
    });
    // Along X (0..100): first center at 15 (left edge 10 -> margin 10),
    // last center at 85 (right edge 90 -> margin 10 to 100), middle center at 50!
    // Along Y (0..60): first center at 12 (bottom edge 7 -> margin 7),
    // last center at 48 (top edge 53 -> margin 7 to 60)!
    expect(centers).toEqual(
      expect.arrayContaining([
        [15, 12],
        [15, 48],
        [50, 12],
        [50, 48],
        [85, 12],
        [85, 48],
      ]),
    );
  });

  it('projects perpendicularly when clicking two parallel lines at different positions along the walls', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    useSketchStore.getState().startRectangle();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([100, 60, 0]);

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const ctx = parameterContext(useDocumentStore.getState().document);

    // Find the left vertical line (x=0) and right vertical line (x=100)
    const verticalLines = sk.lines.filter((l) => {
      const p1 = sk.solved[l.p1 ?? `${l.id}_p1`];
      const p2 = sk.solved[l.p2 ?? `${l.id}_p2`];
      return p1 && p2 && Math.abs(p1[0] - p2[0]) < 1e-4;
    });
    expect(verticalLines).toHaveLength(2);
    const leftLine = verticalLines.find((l) => Math.abs(sk.solved[l.p1!][0]) < 1e-4)!;
    const rightLine = verticalLines.find((l) => Math.abs(sk.solved[l.p1!][0] - 100) < 1e-4)!;

    // User clicks left line at y=12 and right line at y=47 (different heights!)
    const span = resolveTwoPickSpan(
      sk,
      { uv: [0, 12], lineId: leftLine.id },
      { uv: [100, 47], lineId: rightLine.id },
      ctx,
    );
    // Span must be purely horizontal (y=12 on both ends) with zero diagonal skew
    expect(span.start[0]).toBeCloseTo(0, 5);
    expect(span.start[1]).toBeCloseTo(12, 5);
    expect(span.end[0]).toBeCloseTo(100, 5);
    expect(span.end[1]).toBeCloseTo(12, 5);
  });

  it('handles reverse click order in Between Points mode (clicking far point first and near point second)', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([85, 10, 0]);
    useSketchStore.getState().addPoint([90, 10, 0]); // radius 5 at x=85 (extent [80, 90], margin 10 from x=100)

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = sk.circles[0].id;
    const ctx = parameterContext(useDocumentStore.getState().document);

    // User clicks start at x=0 (far) and end at x=100 (near the object at x=85)
    const { params } = applySketchPatternRect(
      sk,
      [circleId],
      {
        mode: 'points',
        count1: 3,
        distance1: 0,
        count2: 1,
        distance2: 0,
        axis1Start: [0, 10],
        axis1End: [100, 10],
      },
      ctx,
    );
    expect(params.circles ?? []).toHaveLength(3);
    const xs = (params.circles ?? []).map((c) => Math.round(c.center[0])).sort((a, b) => a - b);
    expect(xs).toEqual([15, 50, 85]);
  });
  it('clears first-point picks and spacing when switching modes', () => {
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([2, 0, 0]);

    const sketchId = useSketchStore.getState().sketchId!;
    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = sk.circles[0].id;

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds([circleId]);
    useSketchStore.getState().setPatternMode('first');
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [20, 0] });
    expect(useSketchStore.getState().patternDist1).toBe('20');

    useSketchStore.getState().setPatternMode('distance');
    const state = useSketchStore.getState();
    expect(state.patternAxis1Start).toBeNull();
    expect(state.patternAxis1End).toBeNull();
    expect(state.patternAxis1Dir).toBeNull();
    expect(state.patternDist1).toBe('0');
    expect(state.patternPick).toBe('objects');
  });

  it('names the first dragged arrow Axis 1, carrying its spacing into the first row', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([2, 0, 0]);

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = sk.circles[0].id;

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds([circleId]);
    useSketchStore.getState().setPatternMode('distance');
    useSketchStore.getState().setPatternStepType('spacing');
    // Horizontal (U) spacing 10, vertical (V) spacing 20 before any drag.
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('10');
    useSketchStore.getState().setPatternCount2(3);
    useSketchStore.getState().setPatternDist2('20');

    // The vertical arrow is grabbed first: it becomes Axis 1.
    useSketchStore.getState().notePatternArrowAxis(2);
    const state = useSketchStore.getState();
    expect(state.patternAxisSwap).toBe(true);
    expect(state.patternCount1).toBe(3);
    expect(state.patternDist1).toBe('20');
    expect(state.patternCount2).toBe(2);
    expect(state.patternDist2).toBe('10');

    // The order is fixed by the first drag; grabbing the other arrow changes nothing.
    useSketchStore.getState().notePatternArrowAxis(1);
    expect(useSketchStore.getState().patternAxisSwap).toBe(true);

    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const skAfter = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(skAfter.circles).toHaveLength(6);
    const centers = skAfter.circles.map((c) => {
      const pt = skAfter.solved[c.centerId ?? `${c.id}_c`] ?? c.center;
      return [Number(pt[0].toFixed(3)), Number(pt[1].toFixed(3))];
    });
    expect(centers).toEqual(
      expect.arrayContaining([
        [0, 0],
        [0, 20],
        [0, 40],
        [10, 0],
        [10, 40],
      ]),
    );
  });

  it('steps one picked translation per axis in First Point mode', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([2, 0, 0]);

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = sk.circles[0].id;
    const ctx = parameterContext(useDocumentStore.getState().document);

    const oneAxis = computePatternAxisOffsets(
      sk,
      [circleId],
      {
        mode: 'first',
        count1: 3,
        distance1: 0,
        count2: 1,
        distance2: 0,
        axis1Start: [0, 0],
        axis1End: [20, 10],
      },
      ctx,
    );
    // The original is instance 1, so count 3 adds two copies at 1x and 2x the pick vector.
    expect(oneAxis.offsets).toEqual([
      [20, 10],
      [40, 20],
    ]);

    const twoAxes = computePatternAxisOffsets(
      sk,
      [circleId],
      {
        mode: 'first',
        count1: 2,
        distance1: 0,
        count2: 2,
        distance2: 0,
        axis1Start: [0, 0],
        axis1End: [20, 0],
        axis2Start: [0, 0],
        axis2End: [0, 10],
      },
      ctx,
    );
    expect(twoAxes.offsets).toEqual(
      expect.arrayContaining([
        [20, 0],
        [0, 10],
        [20, 10],
      ]),
    );
    expect(twoAxes.offsets).toHaveLength(3);
  });

  it('patterns from a start point and its copy-2 point, with an editable spacing', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startLine();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 0, 0]);

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const lineId = sk.lines[0].id;

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds([lineId]);
    useSketchStore.getState().setPatternMode('first');
    expect(useSketchStore.getState().patternPick).toBe('axis1Start');

    // Start of copy 1, then start of copy 2: that pair is one spacing.
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    expect(useSketchStore.getState().patternPick).toBe('axis1End');
    useSketchStore.getState().pickPatternPoint({ uv: [25, 0] });
    expect(useSketchStore.getState().patternPick).toBe('axis2Start');
    expect(useSketchStore.getState().patternDist1).toBe('25');

    // Editing the spacing moves the copy-2 pick, so the preview follows the field.
    useSketchStore.getState().setPatternDist1('40');
    expect(useSketchStore.getState().patternAxis1End?.uv[0]).toBeCloseTo(40, 5);
    expect(useSketchStore.getState().patternAxis1End?.uv[1]).toBeCloseTo(0, 5);

    // A zero spacing collapses the second pick but keeps the picked direction,
    // so the next number typed lands on the same axis instead of losing the pair.
    useSketchStore.getState().setPatternDist1('0');
    expect(useSketchStore.getState().patternAxis1End?.uv[0]).toBeCloseTo(0, 5);
    useSketchStore.getState().setPatternDist1('40');
    expect(useSketchStore.getState().patternAxis1End?.uv[0]).toBeCloseTo(40, 5);

    useSketchStore.getState().setPatternCount1(3);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const skAfter = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(skAfter.lines).toHaveLength(3);
    const starts = skAfter.lines.map((l) => Number(l.start[0].toFixed(3))).sort((a, b) => a - b);
    expect(starts).toEqual([0, 40, 80]);
  });

  it('makes a grid when both first-point axes are picked', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([2, 0, 0]);

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = sk.circles[0].id;

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds([circleId]);
    useSketchStore.getState().setPatternMode('first');
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [20, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [0, 15] });
    expect(useSketchStore.getState().patternPick).toBe('objects');
    expect(useSketchStore.getState().patternDist2).toBe('15');

    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternCount2(2);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const skAfter = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(skAfter.circles).toHaveLength(4);
    const centers = skAfter.circles.map((c) => {
      const pt = skAfter.solved[c.centerId ?? `${c.id}_c`] ?? c.center;
      return [Number(pt[0].toFixed(3)), Number(pt[1].toFixed(3))];
    });
    expect(centers).toEqual(
      expect.arrayContaining([
        [0, 0],
        [20, 0],
        [0, 15],
        [20, 15],
      ]),
    );
  });
  it('picks the copy-2 point on a line that crosses the path', () => {
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().startLine();
    useSketchStore.getState().addPoint([50, -100, 0]);
    useSketchStore.getState().addPoint([50, 100, 0]);
    useSketchStore.getState().finishStroke();
    // An armed guide sits a fraction off the line, which used to win by proximity.
    useSketchStore.getState().setTracked([{ at: [51, 60] }]);

    const camera = new THREE.PerspectiveCamera(50, 1, 1, 2000);
    camera.position.set(0, 0, 300);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const snapped = placeOnPlane(new THREE.Vector3(51, 60, 0), 'xy', camera, 800);
    expect(snapped.kind).toBe('onCurve');
    expect(snapped.uv[0]).toBeCloseTo(50, 5);
    expect(snapped.uv[1]).toBeCloseTo(60, 5);
  });

  it('opens an existing selected sketch (or pre-selected curve sketch) instead of creating an empty one when invoked idle', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 0, 0]);
    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const lineId = sk.lines[0].id;
    useSketchStore.getState().finishSketch();

    // Idle with nothing selected enters pick-sketch (not pick-plane).
    useSketchStore.getState().startPatternRect();
    expect(useSketchStore.getState().mode).toBe('pick-sketch');
    useSketchStore.getState().cancel();
    expect(useSketchStore.getState().mode).toBe('idle');

    // Idle with a sketch curve selected opens that sketch into patternRect with the curve pre-seeded.
    useSelectionStore.getState().clickCurve({ kind: 'line', sketchId, lineId }, false);
    useSketchStore.getState().startPatternRect();
    const state = useSketchStore.getState();
    expect(state.mode).toBe('draw');
    expect(state.tool).toBe('patternRect');
    expect(state.sketchId).toBe(sketchId);
    expect(state.patternObjectIds).toEqual([lineId]);
  });

  it('copies sketch text on a rectangular grid the same way it copies a line', () => {
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().startLine();
    useSketchStore.getState().addPoint([30, 0, 0]);
    useSketchStore.getState().addPoint([36, 0, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const text = {
      id: 'txt_a',
      origin: [10, 0] as [number, number],
      content: 'A',
      fontId: 'inter',
      fontFamily: 'Inter',
      fontUrl: '/fonts/inter.ttf',
      sizeMm: 8,
      bold: false,
      italic: false,
      tracking: 0,
      lineHeight: 1.2,
      scaleY: 1,
      angle: 0,
      contours: [[[10, 0], [18, 0], [18, 8], [10, 8], [10, 0]] as [number, number][]],
      bbox: { min: [10, 0] as [number, number], max: [18, 8] as [number, number] },
    };
    useDocumentStore.getState().dispatch({
      type: 'sketch.addText',
      version: 1,
      params: { sketch: sketchId, text },
    });
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const lineId = before.lines[0]!.id;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const extents = curveExtentsAlongAxis(before, [text.id], [0, 0], [1, 0], ctx);
    expect(extents?.min).toBeCloseTo(10, 4);
    expect(extents?.max).toBeCloseTo(18, 4);

    const { preview } = computePatternRectPreview(
      before,
      [text.id],
      {
        mode: 'distance',
        count1: 3,
        distance1: 20,
        dir1: [1, 0],
        count2: 1,
        distance2: 0,
        stepType: 'spacing',
      },
      ctx,
    );
    expect(preview.texts).toHaveLength(2);
    expect(preview.lines).toHaveLength(0);
    expect(preview.texts![0]!.contours[0]![0]![0]).toBeCloseTo(30, 4);

    const between = computePatternAxisOffsets(
      before,
      [text.id],
      {
        mode: 'points',
        count1: 3,
        distance1: 0,
        count2: 1,
        distance2: 0,
        axis1Start: [0, 4],
        axis1End: [40, 4],
      },
      ctx,
    );
    expect(between.offsets.length).toBeGreaterThan(0);

    useDocumentStore.getState().dispatch({
      type: 'sketch.patternRect',
      version: 1,
      params: {
        sketch: sketchId,
        entityIds: [text.id],
        mode: 'distance',
        count1: 3,
        distance1: 20,
        dir1: [1, 0],
        count2: 1,
        distance2: 0,
        stepType: 'spacing',
      },
    });
    const patterned = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(patterned.texts).toHaveLength(3);
    expect(patterned.texts?.some((item) => item.id === text.id)).toBe(true);
    expect(patterned.lines).toHaveLength(1);
    const copy = patterned.texts?.find((item) => item.id.startsWith('pcopy_') && Math.abs(item.origin[0] - 30) < 0.1);
    expect(copy?.origin[1]).toBeCloseTo(0, 4);
    expect(copy?.angle).toBeCloseTo(0, 4);
    expect(patterned.patterns?.[0]?.sourceIds).toEqual([text.id]);

    useDocumentStore.getState().undo();
    useDocumentStore.getState().dispatch({
      type: 'sketch.patternRect',
      version: 1,
      params: {
        sketch: sketchId,
        entityIds: [lineId],
        mode: 'distance',
        count1: 3,
        distance1: 20,
        dir1: [1, 0],
        count2: 1,
        distance2: 0,
        stepType: 'spacing',
      },
    });
    const linesOnly = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(linesOnly.lines.length).toBeGreaterThan(1);
    expect(linesOnly.texts).toHaveLength(1);
    expect(linesOnly.texts?.[0]?.id).toBe(text.id);
  });

  it('keeps outlineVertex Between Points anchors stable when outline tessellation vertex count changes', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const ctx = parameterContext(useDocumentStore.getState().document);

    // Simulated finer tessellation of a rounded rectangle: vertex index 2 is now an arc point
    // at (10, 0.5), while the true corner vertex (-60, 0) shifted to index 5.
    const refinedSketch = {
      ...sk,
      outline: [
        [
          [10, 0],
          [10, 0.25],
          [10, 0.5],
          [10, 1],
          [0, 1],
          [-60, 0],
          [-60, 10],
        ] as [number, number][],
      ],
    };
    const resolved = resolveBetweenPointsAnchor(
      refinedSketch,
      [-60, 0],
      { kind: 'outlineVertex', loopIndex: 0, vertexIndex: 2 },
      ctx,
    );
    expect(resolved[0]).toBeCloseTo(-60, 5);
    expect(resolved[1]).toBeCloseTo(0, 5);
  });
});

function useSketchStoreStoreUv(
  key: 'axis1Start' | 'axis1End' | 'axis2Start' | 'axis2End',
): [number, number] | null {
  const s = useSketchStore.getState();
  if (key === 'axis1Start') return s.patternAxis1Start?.uv ?? null;
  if (key === 'axis1End') return s.patternAxis1End?.uv ?? null;
  if (key === 'axis2Start') return s.patternAxis2Start?.uv ?? null;
  return s.patternAxis2End?.uv ?? null;
}
