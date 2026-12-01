import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import './rectTool';
import './circleTool';
import '../solid/extrude';
import '../kernel/features';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { useKernelStore } from '../kernel/client';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { findExternalSnapRef } from './externalRefs';
import { ensureSketchSolver } from './solver';
import { lineUv, sketchById } from './model';
import { placementOnFace } from './placement';
import { projectSolidEdgeToSketch } from './projectEdge';
import { useSketchStore } from './store';

describe('parametric cross-sketch & solid-edge linking', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  beforeEach(async () => {
    await ensureSketchSolver();
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
    useKernelStore.setState({ solids: [], features: [] });
  });

  it('moves downstream counterbore sketch & cut when upstream hole sketch dimension changes', () => {
    const { dispatch } = useDocumentStore.getState();

    // 1. Base cube 100x100x20
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_base', plane: 'xy' },
      meta: { source: 'test' },
    });
    const sq = [
      { id: 'b0', start: [0, 0], length: '100 mm', angle: '0 deg' },
      { id: 'b1', start: [100, 0], length: '100 mm', angle: '90 deg' },
      { id: 'b2', start: [100, 100], length: '100 mm', angle: '180 deg' },
      { id: 'b3', start: [0, 100], length: '100 mm', angle: '270 deg' },
    ];
    for (const line of sq) {
      dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: { sketch: 'sk_base', plane: 'xy', ...line },
        meta: { source: 'test' },
      });
    }
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_cube',
        profiles: [{ sketch: 'sk_base', lines: ['b0', 'b1', 'b2', 'b3'], at: [50, 50] }],
        distance: '20 mm',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });

    // 2. Hole sketch on top face (z=20), circle centered at (10, 10) driven by dimensions from origin axes
    const topPlace = placementOnFace([0, 0, 20], [0, 0, 1]).placement;
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_hole', plane: 'xy', placement: topPlace },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: 'sk_hole',
        id: 'cir_hole',
        plane: 'xy',
        center: [10, 10],
        radius: '4 mm',
      },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: 'sk_hole',
        id: 'dim_x',
        kind: 'horizontalDistance',
        refs: ['pt_origin', 'cir_hole_c'],
        expr: '10 mm',
        sense: { angleSense: 1 },
      },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: 'sk_hole',
        id: 'dim_y',
        kind: 'verticalDistance',
        refs: ['pt_origin', 'cir_hole_c'],
        expr: '10 mm',
        sense: { angleSense: 1 },
      },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_hole',
        profiles: [{ sketch: 'sk_hole', lines: ['cir_hole'], at: [10, 10] }],
        distance: '-20 mm',
        span: 'one',
        operation: 'cut',
      },
      meta: { source: 'test' },
    });

    const afterHole = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(afterHole.features.map((f) => [f.status, f.statusMessage])).toEqual(
      afterHole.features.map(() => ['ok', undefined]),
    );
    expect(afterHole.solids).toHaveLength(1);
    useKernelStore.setState({ solids: afterHole.solids });

    // 3. Counterbore sketch on top face (z=20): center snaps onto the solid circular hole edge at (10, 10)
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_shelf', plane: 'xy', placement: topPlace },
      meta: { source: 'test' },
    });
    const skShelf = sketchById(useDocumentStore.getState().document, 'sk_shelf')!;
    const extRef = findExternalSnapRef(
      useDocumentStore.getState().document,
      afterHole.solids,
      skShelf,
      'xy',
      topPlace,
      [10, 10],
      'center',
    );
    expect(extRef?.kind).toBe('topoEdge');
    if (extRef?.kind === 'topoEdge') {
      expect(extRef.part).toBe('center');
    }

    dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: 'sk_shelf',
        id: 'cir_shelf',
        plane: 'xy',
        center: [10, 10],
        radius: '8 mm',
        constraints: [
          {
            kind: 'fix',
            refs: ['cir_shelf_c'],
            inferred: true,
            sense: {
              fixedCoords: { cir_shelf_c: [10, 10] },
              externalRef: extRef!,
            },
          },
        ],
      },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_shelf',
        profiles: [{ sketch: 'sk_shelf', lines: ['cir_shelf'], at: [10, 10] }],
        distance: '-6 mm',
        span: 'one',
        operation: 'cut',
      },
      meta: { source: 'test' },
    });

    const initialRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    const initialCyls = initialRegen.solids[0].faces.filter((f) => f.geomType === 'cylinder');
    expect(initialCyls.length).toBeGreaterThanOrEqual(2);
    for (const f of initialCyls) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < f.positions.length; i += 3) {
        minX = Math.min(minX, f.positions[i]);
        maxX = Math.max(maxX, f.positions[i]);
        minY = Math.min(minY, f.positions[i + 1]);
        maxY = Math.max(maxY, f.positions[i + 1]);
      }
      expect((minX + maxX) * 0.5).toBeCloseTo(10, 0);
      expect((minY + maxY) * 0.5).toBeCloseTo(10, 0);
    }

    // 4. Edit upstream hole sketch dimension: move hole from (10, 10) to (25, 30)
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: 'sk_hole',
        id: 'dim_x',
        kind: 'horizontalDistance',
        refs: ['pt_origin', 'cir_hole_c'],
        expr: '25 mm',
        sense: { angleSense: 1 },
      },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: 'sk_hole',
        id: 'dim_y',
        kind: 'verticalDistance',
        refs: ['pt_origin', 'cir_hole_c'],
        expr: '30 mm',
        sense: { angleSense: 1 },
      },
      meta: { source: 'test' },
    });

    const movedRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    const synced = movedRegen.resolvedSketches?.['sk_shelf'] as { solved?: Record<string, number[]> } | undefined;
    expect(synced).toBeDefined();
    expect(synced?.solved?.['cir_shelf_c']?.[0]).toBeCloseTo(25, 2);
    expect(synced?.solved?.['cir_shelf_c']?.[1]).toBeCloseTo(30, 2);

    // Both inner hole cylinder AND outer counterbore shelf cylinder moved to (25, 30)
    const movedCyls = movedRegen.solids[0].faces.filter((f) => f.geomType === 'cylinder');
    expect(movedCyls.length).toBeGreaterThanOrEqual(2);
    for (const f of movedCyls) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < f.positions.length; i += 3) {
        minX = Math.min(minX, f.positions[i]);
        maxX = Math.max(maxX, f.positions[i]);
        minY = Math.min(minY, f.positions[i + 1]);
        maxY = Math.max(maxY, f.positions[i + 1]);
      }
      expect((minX + maxX) * 0.5).toBeCloseTo(25, 0);
      expect((minY + maxY) * 0.5).toBeCloseTo(30, 0);
    }
  });

  it('propagates sketchEntity links synchronously and tracks projected solid edges when base cube resizes', () => {
    const { dispatch } = useDocumentStore.getState();

    // Base cube 60x60x15 using corner rectangle with closed/orthogonal constraints + origin anchor
    const sketchStore = useSketchStore.getState();
    sketchStore.startRectangle();
    sketchStore.pickPlane('xy');
    sketchStore.addPoint([0, 0, 0]);
    sketchStore.addPoint([60, 60, 0]);
    sketchStore.finishStroke();
    sketchStore.finishSketch();

    const doc0 = useDocumentStore.getState().document;
    const sk1 = sketchById(doc0, doc0.features[0].id)!;
    const ctx = parameterContext(doc0);
    const rightLine = sk1.lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[0] - 60) < 1e-4 && Math.abs(uv.end[0] - 60) < 1e-4;
    })!;
    const leftLine = sk1.lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[0]) < 1e-4 && Math.abs(uv.end[0]) < 1e-4;
    })!;
    const bottomLine = sk1.lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[1]) < 1e-4 && Math.abs(uv.end[1]) < 1e-4;
    })!;
    dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: sk1.id, kind: 'fix', refs: [`${bottomLine.id}_p1`] },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sk1.id,
        id: 'd_width',
        kind: 'distance',
        refs: [leftLine.id, rightLine.id],
        expr: '60 mm',
      },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext1',
        profiles: [{ sketch: sk1.id, lines: sk1.lines.map((l) => l.id), at: [30, 30] }],
        distance: '15 mm',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });
    const baseRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    useKernelStore.setState({ solids: baseRegen.solids });

    // Project right solid edge (x=60, y=0..60, z=15) into sk2 and constrain a circle 10mm left of it
    const topPlace = placementOnFace([0, 0, 15], [0, 0, 1]).placement;
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk2', plane: 'xy', placement: topPlace },
      meta: { source: 'test' },
    });
    const projId = projectSolidEdgeToSketch(
      useDocumentStore.getState().document,
      'sk2',
      [
        [60, 0, 15],
        [60, 60, 15],
      ],
      (cmd) => dispatch(cmd as any),
    );
    expect(projId).toBeTruthy();

    dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: 'sk2',
        id: 'c2',
        plane: 'xy',
        center: [50, 20],
        radius: '3 mm',
      },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: 'sk2',
        id: 'd_edge',
        kind: 'distance',
        refs: ['c2_c', projId!],
        expr: '10 mm',
        sense: { sideSign: -1 },
      },
      meta: { source: 'test' },
    });

    // sk3 directly references c2_c via sketchEntity link
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk3', plane: 'xy', placement: topPlace },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: 'sk3',
        id: 'c3',
        plane: 'xy',
        center: [50, 20],
        radius: '6 mm',
        constraints: [
          {
            kind: 'fix',
            refs: ['c3_c'],
            inferred: true,
            sense: {
              fixedCoords: { c3_c: [50, 20] },
              externalRef: { kind: 'sketchEntity', sketchId: 'sk2', entityId: 'c2_c', part: 'center' },
            },
          },
        ],
      },
      meta: { source: 'test' },
    });

    // Edit d_edge 10mm -> 22mm on sk2: c3 in sk3 must update synchronously in the document
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: 'sk2',
        id: 'd_edge',
        kind: 'distance',
        refs: ['c2_c', projId!],
        expr: '22 mm',
        sense: { sideSign: -1 },
      },
      meta: { source: 'test' },
    });
    const sk3AfterDim = sketchById(useDocumentStore.getState().document, 'sk3')!;
    expect(sk3AfterDim.solved['c3_c']?.[0]).toBeCloseTo(38, 2);

    // Move base cube's right wall (x=60 -> x=80): both sk2 and sk3 follow the solid edge during regen
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sk1.id,
        id: 'd_width',
        kind: 'distance',
        refs: [leftLine.id, rightLine.id],
        expr: '80 mm',
      },
      meta: { source: 'test' },
    });
    const resizedRegen = regenerateDocument(useDocumentStore.getState().document, adapter);
    const sk2Solved = (resizedRegen.resolvedSketches?.['sk2'] as { solved?: Record<string, number[]> })?.solved;
    const sk3Solved = (resizedRegen.resolvedSketches?.['sk3'] as { solved?: Record<string, number[]> })?.solved;
    expect(sk2Solved?.['c2_c']?.[0]).toBeCloseTo(58, 2);
    expect(sk3Solved?.['c3_c']?.[0]).toBeCloseTo(58, 2);
  });

  it('resolves a moved downstream circle profile even when it crosses a stale host face outline', () => {
    const { dispatch } = useDocumentStore.getState();

    // 1. Base plate
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_plate', plane: 'xy' }, meta: { source: 'test' } });
    const sq = [
      { id: 'p0', start: [-30, -50], length: '90 mm', angle: '0 deg' },
      { id: 'p1', start: [60, -50], length: '85 mm', angle: '90 deg' },
      { id: 'p2', start: [60, 35], length: '90 mm', angle: '180 deg' },
      { id: 'p3', start: [-30, 35], length: '85 mm', angle: '270 deg' },
    ];
    for (const line of sq) {
      dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_plate', plane: 'xy', ...line }, meta: { source: 'test' } });
    }
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { id: 'ext_plate', profiles: [{ sketch: 'sk_plate', lines: ['p0', 'p1', 'p2', 'p3'], at: [10, 0] }], distance: '5 mm', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });

    // 2. Hole sketch at (0, -5) moved to (0, 5) via dimension
    const topPlace = placementOnFace([0, 0, 5], [0, 0, 1]).placement;
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_h', plane: 'xy', placement: topPlace }, meta: { source: 'test' } });
    dispatch({ type: 'sketch.addCircle', version: 1, params: { sketch: 'sk_h', id: 'c_h', plane: 'xy', center: [0, -5], radius: '7 mm' }, meta: { source: 'test' } });
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: 'sk_h', id: 'dy', kind: 'verticalDistance', refs: ['pt_origin', 'c_h_c'], expr: '5 mm', sense: { angleSense: 1 } },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { id: 'ext_h', profiles: [{ sketch: 'sk_h', lines: ['c_h'], at: [0, 5] }], distance: '-5 mm', span: 'one', operation: 'cut' },
      meta: { source: 'test' },
    });

    const afterH = regenerateDocument(useDocumentStore.getState().document, adapter);
    useKernelStore.setState({ solids: afterH.solids });

    // 3. Downstream sketch carrying a stale host hole outline at (0, -5) that overlaps the moved circle at (0, 5)
    const staleHoleOutline: [number, number][] = Array.from({ length: 24 }, (_, k) => {
      const a = (k / 24) * Math.PI * 2;
      return [Math.cos(a) * 7, -5 + Math.sin(a) * 7];
    });
    const skC = sketchById(useDocumentStore.getState().document, 'sk_h')!;
    const extRef = findExternalSnapRef(useDocumentStore.getState().document, afterH.solids, skC, 'xy', topPlace, [0, 5], 'center');
    expect(extRef?.kind).toBe('topoEdge');

    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_cb', plane: 'xy', placement: topPlace, outline: [staleHoleOutline] },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: 'sk_cb',
        id: 'c_cb',
        plane: 'xy',
        center: [0, 5],
        radius: '9 mm',
        constraints: [{ kind: 'fix', refs: ['c_cb_c'], inferred: true, sense: { fixedCoords: { c_cb_c: [0, 5] }, externalRef: extRef! } }],
      },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ext_cb',
        profiles: [{ sketch: 'sk_cb', lines: ['c_cb'], at: [0, -5] }],
        distance: '-2 mm',
        span: 'one',
        operation: 'cut',
      },
      meta: { source: 'test' },
    });

    const res = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res.features.every((f) => f.status === 'ok')).toBe(true);
    expect(res.solids).toHaveLength(1);
  });
});
