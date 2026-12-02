import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import './splineTool';
import '../solid/extrude';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { useSelectionStore } from '../session/selection';
import { documentLoops } from './loops';
import { mirrorSketchEntities } from './mirror';
import { readSketch } from './model';
import { computeOffsetGeometry } from './offset';
import { sketchTools } from './registry';
import {
  catmullRom1d,
  distanceToSpline,
  nearestSplineInsert,
  sampleSplinePoints,
  splineCloseTolerance,
  splineSegments,
} from './spline';
import { useSketchStore } from './store';
import { previewTrimSketchAt, trimSketchAt } from './trimExtend';

function activeSketch() {
  const doc = useDocumentStore.getState().document;
  const feature = doc.features.find((f) => f.type === 'sketch');
  return feature ? readSketch(feature) : null;
}

function shoelaceArea(poly: readonly [number, number][]): number {
  let area2 = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area2) * 0.5;
}

describe('sketch spline tool & geometry', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useSketchStore.setState({
      mode: 'idle',
      tool: 'line',
      rectMode: 'corner',
      circleMode: 'center',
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
      constraintTool: null,
      constraintSketchId: null,
      constraintPicks: [],
      dimensionPreview: null,
      hoveredPoint: null,
      selectedSplinePoint: null,
      dragSession: null,
      editingDimension: null,
    });
  });

  describe('Catmull-Rom math', () => {
    it('evaluates catmullRom1d endpoints at t=0 and t=1', () => {
      expect(catmullRom1d(0, 10, 20, 30, 0)).toBeCloseTo(10, 8);
      expect(catmullRom1d(0, 10, 20, 30, 1)).toBeCloseTo(20, 8);
    });

    it('samples open splines through every fit point and preserves 2-point chord', () => {
      const two = sampleSplinePoints(
        [
          [0, 0],
          [10, 5],
        ],
        false,
        16,
      );
      expect(two).toEqual([
        [0, 0],
        [10, 5],
      ]);

      const pts: [number, number][] = [
        [0, 0],
        [10, 15],
        [25, 5],
        [40, 20],
      ];
      const sampled = sampleSplinePoints(pts, false, 16);
      expect(sampled.length).toBe((pts.length - 1) * 16 + 1);
      for (let i = 0; i < pts.length; i += 1) {
        const atIdx = sampled[i * 16];
        expect(atIdx[0]).toBeCloseTo(pts[i][0], 6);
        expect(atIdx[1]).toBeCloseTo(pts[i][1], 6);
      }
    });

    it('samples closed splines back to starting fit point', () => {
      const pts: [number, number][] = [
        [0, 0],
        [20, 0],
        [20, 20],
        [0, 20],
      ];
      const sampled = sampleSplinePoints(pts, true, 16);
      expect(sampled.length).toBe(pts.length * 16 + 1);
      expect(sampled[0]).toEqual(pts[0]);
      expect(sampled[sampled.length - 1]).toEqual(pts[0]);
    });

    it('computes segments, distanceToSpline, nearestSplineInsert, and splineCloseTolerance', () => {
      const pts: [number, number][] = [
        [0, 0],
        [10, 10],
        [20, 0],
      ];
      const segs = splineSegments(pts, false, 8);
      expect(segs).toHaveLength(16);
      expect(distanceToSpline(pts, [10, 10], false)).toBeCloseTo(0, 4);
      expect(distanceToSpline(pts, [10, 15], false)).toBeCloseTo(5, 2);

      const ins = nearestSplineInsert(pts, [5, 6], false);
      expect(ins).not.toBeNull();
      expect(ins!.insertIndex).toBe(1);
      expect(ins!.point[0]).toBeGreaterThan(0);
      expect(ins!.point[0]).toBeLessThan(10);

      expect(splineCloseTolerance([[0, 0], [10, 0]])).toBe(0);
      const tol = splineCloseTolerance([
        [0, 0],
        [10, 0],
        [10, 10],
      ]);
      expect(tol).toBeCloseTo(1.2, 6);
    });
  });

  describe('tool registration & command execution', () => {
    it('registers the Spline tool in Draw section without binding shortcut S', () => {
      const splineTool = sketchTools().find((t) => t.id === 'spline');
      expect(splineTool).toBeDefined();
      expect(splineTool!.section).toBe('Draw');
      expect(splineTool!.label).toBe('Spline');
      expect(splineTool!.shortcut).toBeUndefined();
    });

    it('adds open and closed splines via sketch.addSpline and enforces min points', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      const sk0 = activeSketch()!;

      useDocumentStore.getState().dispatch({
        type: 'sketch.addSpline',
        version: 1,
        params: {
          sketch: sk0.id,
          plane: 'xy',
          points: [
            [0, 0],
            [15, 10],
            [30, 0],
          ],
          closed: false,
        },
        meta: { source: 'test', label: 'Add Open Spline' },
      });

      const sk1 = activeSketch()!;
      expect(sk1.splines).toHaveLength(1);
      expect(sk1.splines[0].closed).toBeUndefined();
      expect(sk1.splines[0].points).toHaveLength(3);
      expect(sk1.entities[sk1.splines[0].id]?.kind).toBe('spline');

      expect(() =>
        useDocumentStore.getState().dispatch({
          type: 'sketch.addSpline',
          version: 1,
          params: {
            sketch: sk0.id,
            plane: 'xy',
            points: [
              [0, 0],
              [10, 0],
            ],
            closed: true,
          },
          meta: { source: 'test', label: 'Invalid Closed Spline' },
        }),
      ).toThrow(/at least 3 points/i);
    });
  });

  describe('store interactive creation, close-on-start, & editing', () => {
    it('creates an open spline click-by-click and finishes with finishSpline', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startSpline();

      expect(useSketchStore.getState().mode).toBe('draw');
      expect(useSketchStore.getState().tool).toBe('spline');

      store.addPoint([0, 0, 0]);
      // A repeated click on the same point is ignored; only float noise is deduplicated
      // now that snapping resolves below 0.1 mm.
      store.addPoint([0, 0, 0]);
      expect(useSketchStore.getState().draft).toHaveLength(1);

      store.addPoint([12, 8, 0]);
      store.addPoint([24, -4, 0]);
      expect(useSketchStore.getState().draft).toHaveLength(3);

      expect(store.finishSpline()).toBe(true);
      const after = useSketchStore.getState();
      // Finishing a spline resets the draft so you can keep drawing splines until Cancel/Escape
      expect(after.mode).toBe('draw');
      expect(after.draft).toHaveLength(0);

      const sk = activeSketch()!;
      expect(sk.splines).toHaveLength(1);
      expect(sk.splines[0].closed).toBeFalsy();
      expect(sk.splines[0].points).toHaveLength(3);
    });

    it('keeps a point a fraction of a millimetre from the last one', () => {
      // Snapping resolves below 0.1 mm, so a 0.01 mm step is a real point, not a
      // duplicate click. Only an identical click is dropped.
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startSpline();
      store.addPoint([0, 0, 0]);
      store.addPoint([0.01, 0.01, 0]);
      expect(useSketchStore.getState().draft).toHaveLength(2);
    });

    it('closes spline cleanly on start-point click without duplicating the first point', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startSpline();

      store.addPoint([0, 0, 0]);
      store.addPoint([20, 0, 0]);
      store.addPoint([20, 20, 0]);
      store.addPoint([0, 20, 0]);
      // Click within close tolerance of start point
      store.addPoint([0.3, 0.2, 0]);

      const state = useSketchStore.getState();
      expect(state.mode).toBe('draw');
      expect(state.draft).toHaveLength(0);

      const sk = activeSketch()!;
      expect(sk.splines).toHaveLength(1);
      expect(sk.splines[0].closed).toBe(true);
      expect(sk.splines[0].points).toHaveLength(4);
    });

    it('does not add a spline when finishSpline is called with fewer than 2 points', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startSpline();
      store.addPoint([5, 5, 0]);
      expect(store.finishSpline()).toBe(false);
      store.cancel();

      expect(useSketchStore.getState().mode).toBe('sketch');
      expect(activeSketch()!.splines).toHaveLength(0);
    });

    it('supports individual fit-point drag, whole-spline drag, double-click point insert, delete point, and undo/redo', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startSpline();
      store.addPoint([0, 0, 0]);
      store.addPoint([10, 12, 0]);
      store.addPoint([20, 0, 0]);
      store.finishSpline();
      store.cancel();

      let sk = activeSketch()!;
      const sp = sk.splines[0];
      const spEnt = sk.entities[sp.id];
      expect(spEnt?.kind).toBe('spline');
      const midPtId = spEnt?.kind === 'spline' ? spEnt.ptIds[1] : '';

      // 1. Drag individual middle fit point
      expect(store.startDragEntity(sk.id, midPtId, [10, 12])).toBe(true);
      expect(useSketchStore.getState().selectedSplinePoint).toEqual({
        sketchId: sk.id,
        splineId: sp.id,
        pointId: midPtId,
      });
      store.updateDragEntity([12, 25], null);
      store.commitDragEntity();

      sk = activeSketch()!;
      expect(sk.splines[0].points[1][0]).toBeCloseTo(12, 2);
      expect(sk.splines[0].points[1][1]).toBeCloseTo(25, 2);

      // 2. Drag whole spline translates all fit points uniformly
      expect(store.startDragEntity(sk.id, sp.id, [12, 25])).toBe(true);
      store.updateDragEntity([17, 30], null); // +5, +5
      store.commitDragEntity();

      sk = activeSketch()!;
      expect(sk.splines[0].points[0][0]).toBeCloseTo(5, 2);
      expect(sk.splines[0].points[0][1]).toBeCloseTo(5, 2);
      expect(sk.splines[0].points[1][0]).toBeCloseTo(17, 2);
      expect(sk.splines[0].points[1][1]).toBeCloseTo(30, 2);
      expect(sk.splines[0].points[2][0]).toBeCloseTo(25, 2);
      expect(sk.splines[0].points[2][1]).toBeCloseTo(5, 2);

      // 3. Insert a fit point along spline chord
      expect(store.insertSplinePoint(sk.id, sp.id, [11, 18])).toBe(true);
      sk = activeSketch()!;
      expect(sk.splines[0].points).toHaveLength(4);
      const insertedPtId = useSketchStore.getState().selectedSplinePoint?.pointId;
      expect(insertedPtId).toBeTruthy();

      // 4. Delete the inserted fit point (4 -> 3 -> 2), then enforce min=2 guard
      expect(store.deleteSplinePoint(sk.id, sp.id, insertedPtId!)).toBe(true);
      sk = activeSketch()!;
      expect(sk.splines[0].points).toHaveLength(3);

      const thirdPtId = (sk.entities[sp.id] as any).ptIds[2];
      expect(store.deleteSplinePoint(sk.id, sp.id, thirdPtId)).toBe(true);
      sk = activeSketch()!;
      expect(sk.splines[0].points).toHaveLength(2);

      // Cannot delete below 2 points on open spline
      const remainingPtId = (sk.entities[sp.id] as any).ptIds[0];
      expect(store.deleteSplinePoint(sk.id, sp.id, remainingPtId)).toBe(false);
      expect(activeSketch()!.splines[0].points).toHaveLength(2);

      // 5. Undo restores deleted point
      useDocumentStore.getState().undo();
      expect(activeSketch()!.splines[0].points).toHaveLength(3);
    });

    it('maintains coincident constraint when dragging spline endpoint attached to a line', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      const sk0 = activeSketch()!;

      useDocumentStore.getState().dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: {
          sketch: sk0.id,
          id: 'ln_1',
          plane: 'xy',
          start: [0, 0],
          length: '10',
          angle: '0 deg',
        },
        meta: { source: 'test', label: 'Add Line' },
      });

      store.startSpline();
      store.addPoint([10, 0, 0]);
      store.addPoint([20, 10, 0]);
      store.addPoint([30, 0, 0]);
      store.finishSpline();
      store.cancel();

      const sk = activeSketch()!;
      const sp = sk.splines[0];
      const spEnt = sk.entities[sp.id];
      const spFirstPt = spEnt?.kind === 'spline' ? spEnt.ptIds[0] : '';

      // Snap-created coincident constraint should link spline start to line endpoint
      expect(
        Object.values(sk.constraints).some((c) => c.kind === 'coincident' && c.refs.includes(spFirstPt)),
      ).toBe(true);

      // Drag spline start point -> line end moves with it smoothly
      expect(store.startDragEntity(sk.id, spFirstPt, [10, 0])).toBe(true);
      store.updateDragEntity([15, 5], null);
      store.commitDragEntity();

      const skAfter = activeSketch()!;
      const lnEnd = skAfter.solved['ln_1_p2'];
      expect(lnEnd[0]).toBeCloseTo(15, 2);
      expect(lnEnd[1]).toBeCloseTo(5, 2);
      expect(skAfter.splines[0].points[0][0]).toBeCloseTo(15, 2);
      expect(skAfter.splines[0].points[0][1]).toBeCloseTo(5, 2);
    });
  });

  describe('loops, mirror, offset, trim, construction, delete, and SMLib extrude', () => {
    it('extracts closed loop from a closed spline and from open spline + line closure', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startSpline();
      store.addPoint([-10, -10, 0]);
      store.addPoint([10, -10, 0]);
      store.addPoint([10, 10, 0]);
      store.addPoint([-10, 10, 0]);
      store.addPoint([-10, -10, 0]);

      const loops = documentLoops(useDocumentStore.getState().document);
      expect(loops).toHaveLength(1);
      expect(loops[0].lineIds).toEqual([activeSketch()!.splines[0].id]);
      expect(loops[0].uv.length).toBeGreaterThan(16);

      // Start fresh sketch with open spline closed by a line
      useDocumentStore.getState().reset();
      store.pickPlane('xy');
      store.startSpline();
      store.addPoint([0, 0, 0]);
      store.addPoint([10, 15, 0]);
      store.addPoint([20, 0, 0]);
      store.finishSpline();

      const skId = activeSketch()!.id;
      useDocumentStore.getState().dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: {
          sketch: skId,
          plane: 'xy',
          start: [20, 0],
          length: '20',
          angle: '180 deg',
        },
        meta: { source: 'test', label: 'Close Spline' },
      });
      const mixedLoops = documentLoops(useDocumentStore.getState().document);
      expect(mixedLoops).toHaveLength(1);
      expect(mixedLoops[0].lineIds).toHaveLength(2);
    });

    it('mirrors splines across an axis line', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      const sk0 = activeSketch()!;
      useDocumentStore.getState().dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: { sketch: sk0.id, id: 'ax', plane: 'xy', start: [0, -20], length: '40', angle: '90 deg' },
        meta: { source: 'test', label: 'Axis' },
      });
      useDocumentStore.getState().dispatch({
        type: 'sketch.addSpline',
        version: 1,
        params: {
          sketch: sk0.id,
          id: 'sp_orig',
          plane: 'xy',
          points: [
            [5, 0],
            [15, 10],
            [25, 0],
          ],
          closed: true,
        },
        meta: { source: 'test', label: 'Spline' },
      });

      const doc = useDocumentStore.getState().document;
      const sk = activeSketch()!;
      const mirrored = mirrorSketchEntities(sk, ['sp_orig'], 'ax', parameterContext(doc));
      expect(mirrored).not.toBeNull();
      expect(mirrored!.splines).toHaveLength(1);
      expect(mirrored!.splines[0].closed).toBe(true);
      expect(mirrored!.splines[0].points[0][0]).toBeCloseTo(-5, 5);
      expect(mirrored!.splines[0].points[1][0]).toBeCloseTo(-15, 5);
    });

    it('offsets closed splines outward (+distance) and inward (-distance)', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      const sk0 = activeSketch()!;
      useDocumentStore.getState().dispatch({
        type: 'sketch.addSpline',
        version: 1,
        params: {
          sketch: sk0.id,
          id: 'sp_loop',
          plane: 'xy',
          points: [
            [-10, -10],
            [10, -10],
            [10, 10],
            [-10, 10],
          ],
          closed: true,
        },
        meta: { source: 'test', label: 'Closed Spline' },
      });

      const doc = useDocumentStore.getState().document;
      const sk = activeSketch()!;
      const ctx = parameterContext(doc);
      const baseArea = shoelaceArea(sampleSplinePoints(sk.splines[0].points, true, 16));

      const outRes = computeOffsetGeometry(sk, { kind: 'curves', ids: ['sp_loop'] }, 3, ctx);
      expect(outRes?.splines).toHaveLength(1);
      const outArea = shoelaceArea(sampleSplinePoints(outRes!.splines![0].points, true, 16));
      expect(outArea).toBeGreaterThan(baseArea);

      const inRes = computeOffsetGeometry(sk, { kind: 'curves', ids: ['sp_loop'] }, -3, ctx);
      expect(inRes?.splines).toHaveLength(1);
      const inArea = shoelaceArea(sampleSplinePoints(inRes!.splines![0].points, true, 16));
      expect(inArea).toBeLessThan(baseArea);
    });

    it('trims whole spline and supports construction toggle & curve deletion', () => {
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      const sk0 = activeSketch()!;
      useDocumentStore.getState().dispatch({
        type: 'sketch.addSpline',
        version: 1,
        params: {
          sketch: sk0.id,
          id: 'sp_1',
          plane: 'xy',
          points: [
            [-10, -10],
            [10, -10],
            [10, 10],
            [-10, 10],
          ],
          closed: true,
        },
        meta: { source: 'test', label: 'Spline' },
      });

      // Toggle construction removes loop from documentLoops
      useDocumentStore.getState().dispatch({
        type: 'sketch.toggleConstruction',
        version: 1,
        params: { sketch: sk0.id, entities: ['sp_1'] },
        meta: { source: 'test', label: 'Construction' },
      });
      expect(activeSketch()!.splines[0].construction).toBe(true);
      expect(documentLoops(useDocumentStore.getState().document)).toHaveLength(0);

      useDocumentStore.getState().dispatch({
        type: 'sketch.toggleConstruction',
        version: 1,
        params: { sketch: sk0.id, entities: ['sp_1'] },
        meta: { source: 'test', label: 'Unconstruction' },
      });
      expect(documentLoops(useDocumentStore.getState().document)).toHaveLength(1);

      // Trim preview & execute on spline
      const doc = useDocumentStore.getState().document;
      const sk = activeSketch()!;
      const ctx = parameterContext(doc);
      const poly = sampleSplinePoints(sk.splines[0].points, true, 16);
      const clickUv = poly[0];
      const prev = previewTrimSketchAt(sk, clickUv, ctx);
      expect(prev?.kind).toBe('polyline');
      const trimmed = trimSketchAt(sk, clickUv, ctx);
      expect(trimmed?.splines).toHaveLength(0);

      // Remove spline command
      useDocumentStore.getState().dispatch({
        type: 'sketch.removeLines',
        version: 1,
        params: { sketch: sk0.id, lines: ['sp_1'] },
        meta: { source: 'test', label: 'Delete Spline' },
      });
      expect(activeSketch()!.splines).toHaveLength(0);
    });

    it('extrudes a closed spline into a valid 3D solid via SMLib', async () => {
      const adapter = new SMLibKernelAdapter();
      await adapter.init();

      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startSpline();
      store.addPoint([-10, -10, 0]);
      store.addPoint([10, -10, 0]);
      store.addPoint([10, 10, 0]);
      store.addPoint([-10, 10, 0]);
      store.addPoint([-10, -10, 0]);

      const doc = useDocumentStore.getState().document;
      const loops = documentLoops(doc);
      expect(loops).toHaveLength(1);
      const area2D = shoelaceArea(loops[0].uv);

      useDocumentStore.getState().dispatch({
        type: 'solid.extrude',
        version: 1,
        params: {
          profiles: [{ sketch: loops[0].sketchId, lines: loops[0].lineIds }],
          distance: '20',
          span: 'one',
          operation: 'new',
        },
        meta: { source: 'test', label: 'Extrude Closed Spline' },
      });

      const result = regenerateDocument(useDocumentStore.getState().document, adapter);
      expect(result.solids).toHaveLength(1);
      expect(result.solids[0].volume).toBeGreaterThan(0);
      expect(result.solids[0].volume).toBeCloseTo(area2D * 20, -2);
    });

    it('supports tangent handles to change spline angle and length, and resets on null', async () => {
      const { splineHandleEnds } = await import('./spline');
      const store = useSketchStore.getState();
      store.pickPlane('xy');
      store.startSpline();
      store.addPoint([0, 0, 0]);
      store.addPoint([20, 0, 0]);
      store.addPoint([40, 0, 0]);
      store.finishSpline();

      const sk0 = activeSketch()!;
      const sp0 = sk0.splines[0];
      const basePoly = sampleSplinePoints(sp0.points, false, 16, sp0.handles);
      // Collinear points without handles stay on y = 0.
      expect(basePoly.every((p) => Math.abs(p[1]) < 1e-6)).toBe(true);

      // Default handle ends are symmetric around the middle fit point.
      const defaultEnds = splineHandleEnds(sp0.points, 1, false, sp0.handles);
      expect(defaultEnds.active).toBe(false);
      expect(defaultEnds.center).toEqual([20, 0]);
      expect(defaultEnds.plus[0] - 20).toBeCloseTo(20 - defaultEnds.minus[0], 6);

      // Rotate & lengthen the middle tangent handle upward (+Y).
      useDocumentStore.getState().dispatch({
        type: 'sketch.setSplineHandle',
        version: 1,
        params: { sketch: sk0.id, splineId: sp0.id, index: 1, tangent: [0, 30] },
      });
      const sk1 = activeSketch()!;
      const sp1 = sk1.splines[0];
      expect(sp1.handles?.[1]).toEqual([0, 30]);
      const activeEnds = splineHandleEnds(sp1.points, 1, false, sp1.handles);
      expect(activeEnds.active).toBe(true);
      expect(activeEnds.plus).toEqual([20, 10]);
      expect(activeEnds.minus).toEqual([20, -10]);

      // Curve now bends strongly off y = 0 (S-curve through (20, 0)).
      const bentPoly = sampleSplinePoints(sp1.points, false, 16, sp1.handles);
      const maxAbsY = Math.max(...bentPoly.map((p) => Math.abs(p[1])));
      expect(maxAbsY).toBeGreaterThan(2);

      // Resetting the handle back to null returns to auto Catmull-Rom.
      useDocumentStore.getState().dispatch({
        type: 'sketch.setSplineHandle',
        version: 1,
        params: { sketch: sk0.id, splineId: sp0.id, index: 1, tangent: null },
      });
      const sk2 = activeSketch()!;
      expect(sk2.splines[0].handles).toBeUndefined();
    });
  });
});

