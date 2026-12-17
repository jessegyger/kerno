import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { parseGcad, serializeGcad } from '../core/document/format';
import { parameterContext } from '../core/expressions/parameters';
import { featureEvaluator } from '../kernel/featureEval';
import { deleteSelectedConstraints, useSelectionStore } from '../session/selection';
import { facePullPreviewDocument } from '../solid/session';
import { ORIGIN_POINT_ID } from './constraints';
import { documentLoops } from './loops';
import { sketchById, solveSketchParams } from './model';
import './sketchEval';
import { ensureSketchSolver } from './solver';
import { snapSketchUv } from './snaps';
import { useSketchStore, wouldDimensionOverconstrain } from './store';
import '../core/commands/coreCommands';
import './commands';
import './lineTool';
import './rectTool';
import './circleTool';
import './arcTool';
import './constraintTools';

describe('2D Constraint Sketcher (PlaneGCS Integration)', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useSelectionStore.getState().clear();
    useDocumentStore.getState().reset();
  });

  it('creates lasting horizontal, vertical, and origin coincident constraints from drawing snaps', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');

    // First click at origin (0, 0, 0) with endpoint snap -> coincident with pt_origin
    sketch.setCursor([0, 0, 0], 'endpoint');
    sketch.addPoint([0, 0, 0]);

    // Second click at (40, 0, 0) with ortho snap -> horizontal constraint
    sketch.setCursor([40, 0, 0], 'ortho');
    sketch.addPoint([40, 0, 0]);

    // Third click at (40, 30, 0) with perpendicular snap -> perpendicular & coincident corner
    sketch.setCursor([40, 30, 0], 'perpendicular');
    sketch.addPoint([40, 30, 0]);
    sketch.finishStroke();

    const doc = useDocumentStore.getState().document;
    const sketchId = useSketchStore.getState().sketchId!;
    const record = sketchById(doc, sketchId)!;
    expect(record).toBeDefined();
    expect(record.lines).toHaveLength(2);

    const constraints = Object.values(record.constraints);
    expect(
      constraints.some(
        (c) => c.kind === 'coincident' && c.refs.includes(ORIGIN_POINT_ID),
      ),
    ).toBe(true);
    expect(constraints.some((c) => c.kind === 'horizontal')).toBe(true);
    expect(constraints.some((c) => c.kind === 'perpendicular')).toBe(true);
    expect(
      constraints.some(
        (c) =>
          c.kind === 'coincident' &&
          c.refs.includes(`${record.lines[0].id}_p2`) &&
          c.refs.includes(`${record.lines[1].id}_p1`),
      ),
    ).toBe(true);
  });

  it('keeps a perpendicular constraint when a new line locks 90° off the line it starts on', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');

    sketch.setCursor([0, 0, 0], 'free');
    sketch.addPoint([0, 0, 0]);
    sketch.setCursor([30, 40, 0], 'free');
    sketch.addPoint([30, 40, 0]);
    sketch.finishStroke();

    const end: [number, number] = [30, 40];
    const lineAng = Math.atan2(end[1], end[0]);
    const perp = lineAng + Math.PI / 2;
    const aim = perp - (2 * Math.PI) / 180;
    const reach = 25;
    const raw: [number, number] = [end[0] + Math.cos(aim) * reach, end[1] + Math.sin(aim) * reach];
    const snapped = snapSketchUv(raw, [], 0.2, end, [], [{ a: [0, 0], b: end }], [], [], true, true, [], null, true);
    expect(snapped.kind).toBe('perpendicular');

    sketch.setCursor([end[0], end[1], 0], 'endpoint');
    sketch.addPoint([end[0], end[1], 0]);
    sketch.setCursor([snapped.uv[0], snapped.uv[1], 0], snapped.kind);
    sketch.addPoint([snapped.uv[0], snapped.uv[1], 0]);
    sketch.finishStroke();

    const record = sketchById(useDocumentStore.getState().document, useSketchStore.getState().sketchId!)!;
    expect(record.lines).toHaveLength(2);
    expect(
      Object.values(record.constraints).some(
        (c) =>
          c.kind === 'perpendicular' &&
          c.refs.includes(record.lines[0].id) &&
          c.refs.includes(record.lines[1].id),
      ),
    ).toBe(true);
  });

  it('auto-applies parallel and armed-perpendicular constraints from live angle inference', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');

    // Reference angled line from (0,0) to (30,40)
    sketch.setCursor([0, 0, 0], 'free');
    sketch.addPoint([0, 0, 0]);
    sketch.setCursor([30, 40, 0], 'free');
    sketch.addPoint([30, 40, 0]);
    sketch.finishStroke();

    const refSeg = { a: [0, 0] as [number, number], b: [30, 40] as [number, number] };
    const lineAng = Math.atan2(40, 30);

    // Draw second line parallel to the first from (20, 0)
    const startPar: [number, number] = [20, 0];
    const parAim = lineAng + (1.5 * Math.PI) / 180;
    const parRaw: [number, number] = [startPar[0] + Math.cos(parAim) * 25, startPar[1] + Math.sin(parAim) * 25];
    const parSnap = snapSketchUv(parRaw, [], 0.2, startPar, [], [refSeg], [], [], true, true, [], null, true);
    expect(parSnap.kind).toBe('parallel');

    sketch.setCursor([startPar[0], startPar[1], 0], 'free');
    sketch.addPoint([startPar[0], startPar[1], 0]);
    sketch.setCursor([parSnap.uv[0], parSnap.uv[1], 0], parSnap.kind, [], [{ kind: 'line', a: [0, 0, 0], b: [30, 40, 0] }]);
    sketch.addPoint([parSnap.uv[0], parSnap.uv[1], 0]);
    sketch.finishStroke();

    // Draw third line perpendicular to the armed first line from (40, 0)
    const startPerp: [number, number] = [40, 0];
    const perpAim = lineAng + Math.PI / 2 - (1.5 * Math.PI) / 180;
    const perpRaw: [number, number] = [startPerp[0] + Math.cos(perpAim) * 25, startPerp[1] + Math.sin(perpAim) * 25];
    const perpSnap = snapSketchUv(perpRaw, [], 0.2, startPerp, [], [refSeg], [], [], true, true, [refSeg], null, true);
    expect(perpSnap.kind).toBe('perpendicular');

    sketch.setCursor([startPerp[0], startPerp[1], 0], 'free');
    sketch.addPoint([startPerp[0], startPerp[1], 0]);
    sketch.setCursor([perpSnap.uv[0], perpSnap.uv[1], 0], perpSnap.kind, [], [{ kind: 'line', a: [0, 0, 0], b: [30, 40, 0] }]);
    sketch.addPoint([perpSnap.uv[0], perpSnap.uv[1], 0]);
    sketch.finishStroke();

    const record = sketchById(useDocumentStore.getState().document, useSketchStore.getState().sketchId!)!;
    expect(record.lines).toHaveLength(3);
    const cons = Object.values(record.constraints);
    expect(
      cons.some(
        (c) =>
          c.kind === 'parallel' &&
          c.refs.includes(record.lines[0].id) &&
          c.refs.includes(record.lines[1].id),
      ),
    ).toBe(true);
    expect(
      cons.some(
        (c) =>
          c.kind === 'perpendicular' &&
          c.refs.includes(record.lines[0].id) &&
          c.refs.includes(record.lines[2].id),
      ),
    ).toBe(true);
  });

  it('creates midpoint and point-on-curve constraints when snapping to a line midpoint or interior', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');

    // Base line from (0, 0, 0) to (40, 0, 0)
    sketch.setCursor([0, 0, 0], 'free');
    sketch.addPoint([0, 0, 0]);
    sketch.setCursor([40, 0, 0], 'ortho');
    sketch.addPoint([40, 0, 0]);
    sketch.finishStroke();

    // Second line starting from midpoint (20, 0, 0)
    sketch.setCursor([20, 0, 0], 'midpoint');
    sketch.addPoint([20, 0, 0]);
    sketch.setCursor([20, 25, 0], 'free');
    sketch.addPoint([20, 25, 0]);
    sketch.finishStroke();

    // Third line starting on-curve at (10, 0, 0)
    sketch.setCursor([10, 0, 0], 'onCurve');
    sketch.addPoint([10, 0, 0]);
    sketch.setCursor([10, -20, 0], 'free');
    sketch.addPoint([10, -20, 0]);
    sketch.finishStroke();

    const doc = useDocumentStore.getState().document;
    const sketchId = useSketchStore.getState().sketchId!;
    const record = sketchById(doc, sketchId)!;
    const constraints = Object.values(record.constraints);

    const baseLineId = record.lines[0].id;
    const midLineId = record.lines[1].id;
    const onCurveLineId = record.lines[2].id;

    expect(
      constraints.some(
        (c) =>
          c.kind === 'midpoint' &&
          c.refs[0] === `${midLineId}_p1` &&
          c.refs[1] === baseLineId,
      ),
    ).toBe(true);

    expect(
      constraints.some(
        (c) =>
          c.kind === 'pointOnCurve' &&
          c.refs[0] === `${onCurveLineId}_p1` &&
          c.refs[1] === baseLineId,
      ),
    ).toBe(true);
  });

  it('dragging a point or line moves connected geometry under constraints, and deleting a constraint decouples it', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.finishSketch();

    let doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    expect(record.lines).toHaveLength(4);

    // Rectangle creates 4 coincident corners + 2 horizontal + 2 vertical constraints.
    // Top-right corner is line[1].p2 (40, 20), coincident with line[2].p1 (40, 20).
    const topRightPtId = `${record.lines[1].id}_p2`;

    // Drag top-right corner from (40, 20) to (60, 35)
    const started = useSketchStore
      .getState()
      .startDragEntity(sketchId, topRightPtId, [40, 20]);
    expect(started).toBe(true);
    useSketchStore.getState().updateDragEntity([60, 35]);
    useSketchStore.getState().commitDragEntity();

    doc = useDocumentStore.getState().document;
    record = sketchById(doc, sketchId)!;

    // Because of rectangle constraints:
    // - bottom-right (line[0].p2 / line[1].p1) moved to x = 60, y = 0
    // - top-left (line[2].p2 / line[3].p1) moved to x = 0, y = 35
    expect(record.solved[`${record.lines[0].id}_p2`][0]).toBeCloseTo(60, 3);
    expect(record.solved[`${record.lines[0].id}_p2`][1]).toBeCloseTo(0, 3);
    expect(record.solved[`${record.lines[2].id}_p2`][0]).toBeCloseTo(0, 3);
    expect(record.solved[`${record.lines[2].id}_p2`][1]).toBeCloseTo(35, 3);

    // Now select and delete the coincident constraint at top-right corner (between line[1]_p2 and line[2]_p1)
    const cornerCoincident = Object.values(record.constraints).find(
      (c) =>
        c.kind === 'coincident' &&
        c.refs.includes(`${record.lines[1].id}_p2`) &&
        c.refs.includes(`${record.lines[2].id}_p1`),
    );
    expect(cornerCoincident).toBeDefined();

    useSelectionStore
      .getState()
      .clickConstraint({ sketchId, constraintId: cornerCoincident!.id }, false);
    const deleted = deleteSelectedConstraints();
    expect(deleted).toBe(true);

    // Drag line[2]_p1 upward to y = 50; line[1]_p2 should no longer be forced to follow it vertically!
    useDocumentStore.getState().dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: sketchId,
        targets: [{ pointId: `${record.lines[2].id}_p1`, x: 60, y: 50 }],
      },
    });

    doc = useDocumentStore.getState().document;
    record = sketchById(doc, sketchId)!;
    expect(record.solved[`${record.lines[2].id}_p1`][1]).toBeCloseTo(50, 3);
    expect(record.solved[`${record.lines[1].id}_p2`][1]).toBeCloseTo(35, 3);
  });

  it('applies explicit geometric constraints by picking entities and via commands', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    // Line 1: (0, 0) -> (20, 5)
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([20, 5, 0]);
    sketch.finishStroke();
    // Line 2: (0, 15) -> (30, 30)
    sketch.addPoint([0, 15, 0]);
    sketch.addPoint([30, 30, 0]);
    sketch.finishStroke();

    const sketchId = useSketchStore.getState().sketchId!;
    let record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [l1, l2] = [record.lines[0].id, record.lines[1].id];

    // Pick Parallel tool and click l1 then l2
    useSketchStore.getState().startConstraintTool('parallel');
    expect(useSketchStore.getState().constraintTool).toBe('parallel');
    useSketchStore.getState().pickConstraintTarget(sketchId, l1);
    useSketchStore.getState().pickConstraintTarget(sketchId, l2);

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(Object.values(record.constraints).some((c) => c.kind === 'parallel')).toBe(true);

    // Check slopes match
    const s1 = record.solved[l1];
    const s2 = record.solved[l2];
    const slope1 = (s1[3] - s1[1]) / (s1[2] - s1[0]);
    const slope2 = (s2[3] - s2[1]) / (s2[2] - s2[0]);
    expect(slope1).toBeCloseTo(slope2, 3);

    // Apply Equal length constraint between l1 and l2
    useSketchStore.getState().startConstraintTool('equal');
    useSketchStore.getState().pickConstraintTarget(sketchId, l1);
    useSketchStore.getState().pickConstraintTarget(sketchId, l2);

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const e1 = record.solved[l1];
    const e2 = record.solved[l2];
    const len1 = Math.hypot(e1[2] - e1[0], e1[3] - e1[1]);
    const len2 = Math.hypot(e2[2] - e2[0], e2[3] - e2[1]);
    expect(len1).toBeCloseTo(len2, 3);
  });

  it('supports driving dimensions (distance, horizontal/vertical, angle, radius/diameter) and parameter updates', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([25, 15, 0]);
    sketch.finishSketch();

    const sketchId = useDocumentStore.getState().document.features[0].id;
    let record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const bottomLine = record.lines[0].id;
    const rightLine = record.lines[1].id;

    // Fix bottom-left corner at origin
    useDocumentStore.getState().dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'coincident',
        refs: [`${bottomLine}_p1`, ORIGIN_POINT_ID],
      },
    });

    // Add driving distance dimension on bottom line = 50 mm
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'dim_w',
        kind: 'distance',
        refs: [bottomLine],
        expr: '50 mm',
        driving: true,
      },
    });

    // Add driving verticalDistance dimension on right line = 30 mm
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'dim_h',
        kind: 'verticalDistance',
        refs: [`${rightLine}_p1`, `${rightLine}_p2`],
        expr: '30 mm',
        driving: true,
      },
    });

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${bottomLine}_p2`][0]).toBeCloseTo(50, 3);
    expect(record.solved[`${rightLine}_p2`][1]).toBeCloseTo(30, 3);

    // Add a circle and drive its diameter
    useDocumentStore.getState().dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'cir_test',
        plane: 'xy',
        center: [25, 15],
        radius: '5 mm',
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'dim_dia',
        kind: 'diameter',
        refs: ['cir_test'],
        expr: '24 mm',
        driving: true,
      },
    });

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved['cir_test'][2]).toBeCloseTo(12, 3);
  });

  it('construction geometry is dotted and never forms closed loops/regions', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.finishSketch();

    let doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    const record = sketchById(doc, sketchId)!;

    // Initially forms 1 closed loop
    expect(documentLoops(doc)).toHaveLength(1);

    // Toggle one side of the rectangle to construction
    useDocumentStore.getState().dispatch({
      type: 'sketch.toggleConstruction',
      version: 1,
      params: {
        sketch: sketchId,
        entities: [record.lines[0].id],
      },
    });

    doc = useDocumentStore.getState().document;
    const updated = sketchById(doc, sketchId)!;
    expect(updated.lines[0].construction).toBe(true);
    expect(updated.entities[record.lines[0].id].construction).toBe(true);

    // Construction geometry never forms closed loops/regions
    expect(documentLoops(doc)).toHaveLength(0);
  });

  it('a failed or conflicting solve does not brick the sketch and preserves warm-start coordinates', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([30, 0, 0]);
    sketch.finishStroke();
    sketch.finishSketch();

    const sketchId = useDocumentStore.getState().document.features[0].id;
    const recordBefore = sketchById(useDocumentStore.getState().document, sketchId)!;
    const lineId = recordBefore.lines[0].id;

    // Constrain line to be both horizontal and vertical (contradictory!)
    useDocumentStore.getState().dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'horizontal',
        refs: [lineId],
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'con_conflict',
        kind: 'vertical',
        refs: [lineId],
      },
    });

    const docAfter = useDocumentStore.getState().document;
    const featureAfter = docAfter.features[0];
    const recordAfter = sketchById(docAfter, sketchId)!;

    // Feature reports warning status, but warm-start geometry is preserved (not NaN or collapsed)
    expect(featureAfter.status).toBe('warning');
    expect(recordAfter.solved[`${lineId}_p1`]).toEqual([0, 0]);
    expect(recordAfter.solved[`${lineId}_p2`][0]).toBeCloseTo(30, 3);
    expect(recordAfter.solved[`${lineId}_p2`][1]).toBeCloseTo(0, 3);

    // Removing the conflicting constraint restores healthy 'ok' status
    useDocumentStore.getState().dispatch({
      type: 'sketch.removeConstraint',
      version: 1,
      params: {
        sketch: sketchId,
        ids: ['con_conflict'],
      },
    });
    expect(useDocumentStore.getState().document.features[0].status).toBe('ok');
  });

  it('persists solved warm-start coordinates across .gcad serialization and deterministic regen without flipping arcs', async () => {
    const sketch = useSketchStore.getState();
    sketch.startArc();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([20, 0, 0]);
    sketch.addPoint([10, 10, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    const record = sketchById(doc, sketchId)!;
    const arcId = record.arcs[0].id;
    const initialSolvedArc = record.solved[arcId];
    expect(initialSolvedArc).toBeDefined();

    // Round-trip through .gcad serializer and parser
    const json = serializeGcad(doc);
    const parsed = parseGcad(json);
    const parsedRecord = sketchById(parsed, sketchId)!;
    expect(parsedRecord.solved[arcId]).toEqual(initialSolvedArc);
    expect(Object.keys(parsedRecord.entities).sort()).toEqual(
      Object.keys(record.entities).sort(),
    );

    // Deterministic kernel regen preserves arc orientation
    const sketchFeature = parsed.features.find((f) => f.id === sketchId)!;
    const evaluator = featureEvaluator('sketch')!;
    const outcome = await evaluator({} as never, parsed, sketchFeature, [], parameterContext(parsed));
    expect(outcome.kind).toBe('pass');
    const reSolvedRecord = sketchById(parsed, sketchId)!;
    expect(reSolvedRecord.solved[arcId][5]).toBe(initialSolvedArc[5]);
  });

  it('solid face pull stays a solid edit and is not blocked by sketch constraints', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;

    // Lock all rectangle sides with driving dimensions
    const record = sketchById(doc, sketchId)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [record.lines[0].id],
        expr: '40 mm',
      },
    });

    // Simulate pulling a solid face via facePullPreviewDocument
    const previewDoc = facePullPreviewDocument(
      useDocumentStore.getState().document,
      {
        bodyId: 'body_1',
        faceName: 'f_top',
        origin: [20, 10, 15],
        normal: [0, 0, 1],
        outline: [
          [
            [0, 0],
            [40, 0],
            [40, 20],
            [0, 20],
          ],
        ],
      },
      '12',
      'join',
      null,
    );

    const extrudeFeatures = previewDoc.features.filter((f) => f.type === 'solid.extrude');
    expect(extrudeFeatures).toHaveLength(1);
    expect(extrudeFeatures[0].params.distance).toBe('12');
    // Original constrained sketch remains intact
    const constrainedSketch = sketchById(previewDoc, sketchId)!;
    expect(Object.values(constrainedSketch.dimensions)).toHaveLength(1);
  });

  it('supports Fusion 360 smart dimensioning: 1-line placement, 2-line parallel distance, and 2-line angle', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    // Line 1: horizontal along Y=0 from (0,0) to (20,0)
    sketch.setCursor([0, 0, 0], 'free');
    sketch.addPoint([0, 0, 0]);
    sketch.setCursor([20, 0, 0], 'ortho');
    sketch.addPoint([20, 0, 0]);
    sketch.finishStroke();
    // Line 2: horizontal along Y=10 from (0,10) to (20,10)
    sketch.setCursor([0, 10, 0], 'free');
    sketch.addPoint([0, 10, 0]);
    sketch.setCursor([20, 10, 0], 'ortho');
    sketch.addPoint([20, 10, 0]);
    sketch.finishStroke();
    // Line 3: angled from (0,0) to (10,10)
    sketch.setCursor([0, 0, 0], 'free');
    sketch.addPoint([0, 0, 0]);
    sketch.setCursor([10, 10, 0], 'free');
    sketch.addPoint([10, 10, 0]);
    sketch.finishStroke();
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const [l1, l2, l3] = record.lines.map((l) => l.id);

    // 1. Click l1 -> enters placement preview -> place at (10, -5) -> immediately focuses editor
    useSketchStore.getState().startConstraintTool('distance');
    useSketchStore.getState().pickConstraintTarget(sketchId, l1, [10, 0]);
    expect(useSketchStore.getState().dimensionPreview?.refs).toEqual([l1]);
    expect(useSketchStore.getState().dimensionPreview?.kind).toBe('distance');

    useSketchStore.getState().placeDimensionAt([10, -5]);
    expect(useSketchStore.getState().dimensionPreview).toBeNull();
    expect(useSketchStore.getState().editingDimension).not.toBeNull();
    const placed1Id = useSketchStore.getState().editingDimension!.dimensionId;
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.dimensions[placed1Id].textPos).toEqual([10, -5]);

    // 2. Click l1 then parallel l2 -> switches to parallel distance -> place -> edit value moves l2
    useSketchStore.getState().setEditingDimension(null);
    useSketchStore.getState().pickConstraintTarget(sketchId, l1, [10, 0]);
    useSketchStore.getState().pickConstraintTarget(sketchId, l2, [10, 10]);
    expect(useSketchStore.getState().dimensionPreview?.refs).toEqual([l1, l2]);
    expect(useSketchStore.getState().dimensionPreview?.kind).toBe('distance');

    useSketchStore.getState().placeDimensionAt([25, 5]);
    const parDimId = useSketchStore.getState().editingDimension!.dimensionId;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: parDimId,
        kind: 'distance',
        refs: [l1, l2],
        expr: '16 mm',
        driving: true,
      },
    });
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(Math.abs(record.solved[`${l2}_p1`][1] - record.solved[`${l1}_p1`][1])).toBeCloseTo(16, 2);

    // 3. Click l1 then angled l3 -> switches to angle in degrees -> place -> edit to 60 deg
    useSketchStore.getState().setEditingDimension(null);
    useSketchStore.getState().pickConstraintTarget(sketchId, l1, [10, 0]);
    useSketchStore.getState().pickConstraintTarget(sketchId, l3, [5, 5]);
    expect(useSketchStore.getState().dimensionPreview?.kind).toBe('angle');
    useSketchStore.getState().placeDimensionAt([8, 4]);
    const angDimId = useSketchStore.getState().editingDimension!.dimensionId;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: angDimId,
        kind: 'angle',
        refs: [l1, l3],
        expr: '60 deg',
        driving: true,
      },
    });
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const p1 = record.solved[`${l3}_p1`];
    const p2 = record.solved[`${l3}_p2`];
    const deg = (Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) * 180) / Math.PI;
    expect(Math.abs(deg)).toBeCloseTo(60, 2);
  });

  it('snaps a dragged free line endpoint to another endpoint and creates a coincident constraint', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([20, 0, 0]);
    sketch.finishStroke();
    sketch.addPoint([0, 20, 0]);
    sketch.addPoint([15, 5, 0]);
    sketch.finishStroke();
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const l1 = record.lines[0].id;
    const l2 = record.lines[1].id;

    // Drag l2_p2 onto l1_p2 (20, 0) with snapKind 'endpoint'
    const started = useSketchStore.getState().startDragEntity(sketchId, `${l2}_p2`, [15, 5]);
    expect(started).toBe(true);
    useSketchStore.getState().updateDragEntity([20, 0], 'endpoint');
    const previewCons = useSketchStore.getState().dragSession?.previewConstraints ?? [];
    expect(
      previewCons.some(
        (c) => c.kind === 'coincident' && c.refs.includes(`${l2}_p2`) && c.refs.includes(`${l1}_p2`),
      ),
    ).toBe(true);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${l2}_p2`][0]).toBeCloseTo(20, 3);
    expect(record.solved[`${l2}_p2`][1]).toBeCloseTo(0, 3);
    const hasCoincident = Object.values(record.constraints).some(
      (c) => c.kind === 'coincident' && c.refs.includes(`${l2}_p2`) && c.refs.includes(`${l1}_p2`),
    );
    expect(hasCoincident).toBe(true);
  });

  it('moves dimension textPos with the geometry when dragging a dimensioned shape', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([20, 0, 0]);
    sketch.finishStroke();
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const l1 = record.lines[0].id;

    // Place dimension at [10, -6]
    useSketchStore.getState().startConstraintTool('distance');
    useSketchStore.getState().pickConstraintTarget(sketchId, l1, [10, 0]);
    useSketchStore.getState().placeDimensionAt([10, -6]);
    const dimId = useSketchStore.getState().editingDimension!.dimensionId;
    useSketchStore.getState().setEditingDimension(null);
    useSketchStore.getState().cancelConstraintTool();

    // Drag the line by (+12, +8)
    const started = useSketchStore.getState().startDragEntity(sketchId, l1, [10, 0]);
    expect(started).toBe(true);
    useSketchStore.getState().updateDragEntity([22, 8], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.dimensions[dimId].textPos![0]).toBeCloseTo(22, 2);
    expect(record.dimensions[dimId].textPos![1]).toBeCloseTo(2, 2);
  });

  it('prompts for a driven dimension instead of over-constraining, and defaults gridSnap to false', () => {
    expect(useSketchStore.getState().gridSnap).toBe(false);

    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    sketch.setCursor([0, 0, 0], 'free');
    sketch.addPoint([0, 0, 0]);
    sketch.setCursor([20, 0, 0], 'ortho');
    sketch.addPoint([20, 0, 0]);
    sketch.finishStroke();
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const l1 = record.lines[0].id;

    // First driving distance dimension on l1 succeeds
    useSketchStore.getState().startConstraintTool('distance');
    useSketchStore.getState().pickConstraintTarget(sketchId, l1, [10, 0]);
    useSketchStore.getState().placeDimensionAt([10, -5]);
    expect(useSketchStore.getState().overconstrainedPrompt).toBeNull();
    useSketchStore.getState().setEditingDimension(null);

    // Second distance dimension on the same line would over-constrain -> prompts for driven dimension
    useSketchStore.getState().pickConstraintTarget(sketchId, l1, [10, 0]);
    useSketchStore.getState().placeDimensionAt([10, -10]);
    expect(useSketchStore.getState().overconstrainedPrompt).not.toBeNull();
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(Object.keys(record.dimensions)).toHaveLength(1);

    // Accepting creates a driven (driving: false) dimension without warning
    useSketchStore.getState().acceptDrivenDimension();
    expect(useSketchStore.getState().overconstrainedPrompt).toBeNull();
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const dims = Object.values(record.dimensions);
    expect(dims).toHaveLength(2);
    expect(dims.some((d) => d.driving === false)).toBe(true);
    const feat = useDocumentStore.getState().document.features[0];
    expect(feat.status).not.toBe('warning');
  });

  it('pre-selecting a line and pressing D (startConstraintTool distance) enters dimensionPreview instead of committing immediately', () => {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([20, 0, 0]);
    sketch.finishStroke();
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    const record = sketchById(doc, sketchId)!;
    const l1 = record.lines[0].id;

    useSelectionStore.getState().setCurves([{ kind: 'line', sketchId, lineId: l1 }]);
    useSketchStore.getState().startConstraintTool('distance');

    const st = useSketchStore.getState();
    expect(st.dimensionPreview).not.toBeNull();
    expect(st.dimensionPreview?.refs).toEqual([l1]);
    expect(st.dimensionPreview?.kind).toBe('distance');
    expect(Object.keys(sketchById(useDocumentStore.getState().document, sketchId)!.dimensions)).toHaveLength(0);
  });

  it('moves circle when dragging center node and resizes circle when dragging perimeter, without auto-dimension', () => {
    const sketch = useSketchStore.getState();
    sketch.startCircle();
    sketch.pickPlane('xy');
    sketch.addPoint([10, 10, 0]);
    sketch.addPoint([20, 10, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const cir = record.circles[0];
    expect(cir).toBeDefined();
    expect(Object.keys(record.dimensions)).toHaveLength(0);
    expect(record.solved[`${cir.id}_c`]).toEqual([10, 10]);
    expect(record.solved[cir.id][2]).toBeCloseTo(10, 3);

    // Dragging center node moves the circle
    expect(useSketchStore.getState().startDragEntity(sketchId, `${cir.id}_c`, [10, 10])).toBe(true);
    useSketchStore.getState().updateDragEntity([25, 15], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${cir.id}_c`][0]).toBeCloseTo(25, 3);
    expect(record.solved[`${cir.id}_c`][1]).toBeCloseTo(15, 3);
    expect(record.solved[cir.id][2]).toBeCloseTo(10, 3);

    // Dragging circle perimeter resizes the radius while keeping center
    expect(useSketchStore.getState().startDragEntity(sketchId, cir.id, [35, 15])).toBe(true);
    useSketchStore.getState().updateDragEntity([42, 15], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${cir.id}_c`][0]).toBeCloseTo(25, 3);
    expect(record.solved[`${cir.id}_c`][1]).toBeCloseTo(15, 3);
    expect(record.solved[cir.id][2]).toBeCloseTo(17, 3);
  });

  it('flips a rectangle when a corner is dragged through the opposite corner', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.finishSketch();

    const sketchId = useDocumentStore.getState().document.features[0].id;
    let record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [bottom, right, top, left] = record.lines;
    // Opposite the origin corner. Sub-steps of a long drag pass through (0, 0),
    // which used to abort the solve and leave the rectangle stuck unflipped.
    const cornerId = `${right.id}_p2`;
    expect(record.solved[cornerId][0]).toBeCloseTo(40, 3);
    expect(record.solved[cornerId][1]).toBeCloseTo(20, 3);

    expect(useSketchStore.getState().startDragEntity(sketchId, cornerId, [40, 20])).toBe(true);
    useSketchStore.getState().updateDragEntity([-10, -5], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[cornerId][0]).toBeCloseTo(-10, 3);
    expect(record.solved[cornerId][1]).toBeCloseTo(-5, 3);
    expect(record.solved[`${bottom.id}_p1`][0]).toBeCloseTo(0, 3);
    expect(record.solved[`${bottom.id}_p1`][1]).toBeCloseTo(0, 3);
    expect(record.solved[`${bottom.id}_p2`][0]).toBeCloseTo(-10, 3);
    expect(record.solved[`${left.id}_p1`][1]).toBeCloseTo(-5, 3);
    expect(record.solved[`${top.id}_p1`][0]).toBeCloseTo(-10, 3);
    expect(record.solved[`${top.id}_p1`][1]).toBeCloseTo(-5, 3);
    expect(record.solved[`${left.id}_p2`][0]).toBeCloseTo(0, 3);
    expect(record.solved[`${left.id}_p2`][1]).toBeCloseTo(0, 3);
    expect(documentLoops(useDocumentStore.getState().document)).toHaveLength(1);
  });

  it('flips a rectangle when a side is dragged through the opposite side', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.finishSketch();

    const sketchId = useDocumentStore.getState().document.features[0].id;
    let record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [bottom, , top] = record.lines;

    expect(useSketchStore.getState().startDragEntity(sketchId, top.id, [20, 20])).toBe(true);
    useSketchStore.getState().updateDragEntity([20, -20], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${top.id}_p1`][1]).toBeCloseTo(-20, 3);
    expect(record.solved[`${top.id}_p2`][1]).toBeCloseTo(-20, 3);
    expect(record.solved[`${bottom.id}_p1`][1]).toBeCloseTo(0, 3);
    expect(record.solved[`${bottom.id}_p2`][1]).toBeCloseTo(0, 3);
    expect(documentLoops(useDocumentStore.getState().document)).toHaveLength(1);
  });

  it('constrains single rectangle side drags to perpendicular, and moves multi-selected shapes + circles together freely', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.startCircle();
    sketch.addPoint([20, 10, 0]);
    sketch.addPoint([25, 10, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const [bottom, right, top, left] = record.lines;
    const cir = record.circles[0];

    // 1. Dragging top horizontal line diagonally (+15, +8) only moves it vertically (+8), X stays at [0, 40]
    expect(useSketchStore.getState().startDragEntity(sketchId, top.id, [20, 20])).toBe(true);
    useSketchStore.getState().updateDragEntity([35, 28], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${top.id}_p1`][1]).toBeCloseTo(28, 3);
    expect(record.solved[`${top.id}_p2`][1]).toBeCloseTo(28, 3);
    expect(record.solved[`${left.id}_p1`][0]).toBeCloseTo(0, 3);
    expect(record.solved[`${right.id}_p1`][0]).toBeCloseTo(40, 3);

    // 2. Dragging right vertical line diagonally (+12, +9) only moves it horizontally (+12), Y stays at [0, 28]
    expect(useSketchStore.getState().startDragEntity(sketchId, right.id, [40, 14])).toBe(true);
    useSketchStore.getState().updateDragEntity([52, 23], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${right.id}_p1`][0]).toBeCloseTo(52, 3);
    expect(record.solved[`${right.id}_p2`][0]).toBeCloseTo(52, 3);
    expect(record.solved[`${bottom.id}_p1`][1]).toBeCloseTo(0, 3);
    expect(record.solved[`${top.id}_p1`][1]).toBeCloseTo(28, 3);

    // 3. Selecting all 4 lines + the circle and dragging one line moves everything together freely (+10, -5)
    useSelectionStore.getState().setCurves([
      { kind: 'line', sketchId, lineId: bottom.id },
      { kind: 'line', sketchId, lineId: right.id },
      { kind: 'line', sketchId, lineId: top.id },
      { kind: 'line', sketchId, lineId: left.id },
      { kind: 'line', sketchId, lineId: cir.id },
    ]);
    expect(useSketchStore.getState().startDragEntity(sketchId, top.id, [26, 28])).toBe(true);
    useSketchStore.getState().updateDragEntity([36, 23], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${bottom.id}_p1`][0]).toBeCloseTo(10, 3);
    expect(record.solved[`${bottom.id}_p1`][1]).toBeCloseTo(-5, 3);
    expect(record.solved[`${top.id}_p1`][1]).toBeCloseTo(23, 3);
    expect(record.solved[`${right.id}_p1`][0]).toBeCloseTo(62, 3);
    expect(record.solved[`${cir.id}_c`][0]).toBeCloseTo(30, 3);
    expect(record.solved[`${cir.id}_c`][1]).toBeCloseTo(5, 3);
    expect(record.solved[cir.id][2]).toBeCloseTo(5, 3);
  });

  it('moves multi-selected rectangle + circle together when dragging the circle center node', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.startCircle();
    sketch.addPoint([20, 10, 0]);
    sketch.addPoint([25, 10, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const [bottom, right, top, left] = record.lines;
    const cir = record.circles[0];

    useSelectionStore.getState().setCurves([
      { kind: 'line', sketchId, lineId: bottom.id },
      { kind: 'line', sketchId, lineId: right.id },
      { kind: 'line', sketchId, lineId: top.id },
      { kind: 'line', sketchId, lineId: left.id },
      { kind: 'line', sketchId, lineId: cir.id },
    ]);

    // Grab by the circle's center node and drag (+10, +15)
    expect(useSketchStore.getState().startDragEntity(sketchId, `${cir.id}_c`, [20, 10])).toBe(true);
    useSketchStore.getState().updateDragEntity([30, 25], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${bottom.id}_p1`][0]).toBeCloseTo(10, 3);
    expect(record.solved[`${bottom.id}_p1`][1]).toBeCloseTo(15, 3);
    expect(record.solved[`${top.id}_p1`][1]).toBeCloseTo(35, 3);
    expect(record.solved[`${cir.id}_c`][0]).toBeCloseTo(30, 3);
    expect(record.solved[`${cir.id}_c`][1]).toBeCloseTo(25, 3);
  });

  it('dimensions a circle center to the bottom of a rectangle and moves the circle when edited', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.startCircle();
    sketch.addPoint([12, 8, 0]);
    sketch.addPoint([17, 8, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const bottom = record.lines[0];
    const cir = record.circles[0];

    useSketchStore.getState().startConstraintTool('distance');
    useSketchStore.getState().pickConstraintTarget(sketchId, `${cir.id}_c`, [12, 8]);
    useSketchStore.getState().pickConstraintTarget(sketchId, bottom.id, [20, 0]);

    const preview = useSketchStore.getState().dimensionPreview;
    expect(preview).not.toBeNull();
    expect(preview?.kind).toBe('distance');
    expect(preview?.valueExpr).toBe('8 mm');

    useSketchStore.getState().placeDimensionAt([28, 4]);
    const dimId = useSketchStore.getState().editingDimension!.dimensionId;
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.dimensions[dimId].kind).toBe('distance');

    // Edit dimension to 15 mm -> circle center Y should move to 15 (since bottom is at Y=0)
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: dimId,
        kind: 'distance',
        refs: record.dimensions[dimId].refs,
        expr: '15 mm',
        driving: true,
      },
    });

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(Math.abs(record.solved[`${cir.id}_c`][1] - record.solved[`${bottom.id}_p1`][1])).toBeCloseTo(15, 3);
  });

  it('resizes an arc when dragging the arc curve', () => {
    const sketch = useSketchStore.getState();
    sketch.startArc();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 10, 0]);
    sketch.addPoint([10, 0, 0]);
    sketch.addPoint([7.07, 7.07, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const arc = record.arcs[0];
    expect(arc).toBeDefined();
    const r0 = record.solved[arc.id][2];

    // Drag outward to [15, 15] -> center moves past chord to (8.75, 8.75), endpoints stay put
    expect(useSketchStore.getState().startDragEntity(sketchId, arc.id, [7.07, 7.07])).toBe(true);
    useSketchStore.getState().updateDragEntity([15, 15], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${arc.id}_c`][0]).toBeCloseTo(8.75, 2);
    expect(record.solved[`${arc.id}_c`][1]).toBeCloseTo(8.75, 2);
    expect(record.solved[`${arc.id}_p1`][0]).toBeCloseTo(0, 2);
    expect(record.solved[`${arc.id}_p1`][1]).toBeCloseTo(10, 2);
    expect(record.solved[`${arc.id}_p2`][0]).toBeCloseTo(10, 2);
    expect(record.solved[`${arc.id}_p2`][1]).toBeCloseTo(0, 2);

    // Drag inward toward chord [5.5, 5.5] -> arc flattens, radius grows larger than r0
    expect(useSketchStore.getState().startDragEntity(sketchId, arc.id, [15, 15])).toBe(true);
    useSketchStore.getState().updateDragEntity([5.5, 5.5], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rFlat = record.solved[arc.id][2];
    expect(rFlat).toBeGreaterThan(r0 + 10);
  });

  it('resizes an arc when dragging the arc mid radius handle', () => {
    const sketch = useSketchStore.getState();
    sketch.startArc();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 10, 0]);
    sketch.addPoint([10, 0, 0]);
    sketch.addPoint([7.07, 7.07, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const arc = record.arcs[0];
    expect(arc).toBeDefined();
    const centerId = `${arc.id}_c`;
    const r0 = record.solved[arc.id][2];
    // Handle is hit via center id but starts at the curve midpoint (same as curve drag).
    const mid0 = record.arcs[0].mid;

    expect(useSketchStore.getState().startDragEntity(sketchId, centerId, [mid0[0], mid0[1]])).toBe(true);
    useSketchStore.getState().updateDragEntity([15, 15], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${arc.id}_p1`][0]).toBeCloseTo(0, 2);
    expect(record.solved[`${arc.id}_p1`][1]).toBeCloseTo(10, 2);
    expect(record.solved[`${arc.id}_p2`][0]).toBeCloseTo(10, 2);
    expect(record.solved[`${arc.id}_p2`][1]).toBeCloseTo(0, 2);
    const r1 = record.solved[arc.id][2];
    expect(Math.abs(r1 - r0)).toBeGreaterThan(1);
    expect(record.solved[centerId][0]).toBeCloseTo(8.75, 2);
    expect(record.solved[centerId][1]).toBeCloseTo(8.75, 2);
    const mid = record.arcs[0].mid;
    const c1 = record.solved[centerId];
    expect(Math.hypot(mid[0] - c1[0], mid[1] - c1[1])).toBeCloseTo(r1, 1);
  });

  it('inverts an arc cleanly when dragging the radius handle across the chord in both directions', () => {
    const sketch = useSketchStore.getState();
    sketch.startArc();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([20, 0, 0]);
    sketch.addPoint([10, 4, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const arc = record.arcs[0];
    const centerId = `${arc.id}_c`;
    expect(record.arcs[0].mid[1]).toBeGreaterThan(3);

    // Drag slowly across the chord y=0 into the inverted side (y = -4)
    expect(useSketchStore.getState().startDragEntity(sketchId, centerId, [...record.arcs[0].mid])).toBe(true);
    useSketchStore.getState().updateDragEntity([10, 1], null);
    useSketchStore.getState().updateDragEntity([10, 0.05], null);
    useSketchStore.getState().updateDragEntity([10, -0.05], null);
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.arcs[0].mid[1]).toBeLessThan(0);
    expect(record.solved[arc.id][5]).toBeGreaterThan(0); // flipped to ccw

    useSketchStore.getState().updateDragEntity([10, -4], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.arcs[0].mid[0]).toBeCloseTo(10, 1);
    expect(record.arcs[0].mid[1]).toBeCloseTo(-4, 1);
    expect(record.solved[arc.id][2]).toBeCloseTo(14.5, 1);
    expect(record.solved[arc.id][5]).toBeGreaterThan(0);

    // Drag back across the chord to y = +5 -> flips back cleanly
    expect(useSketchStore.getState().startDragEntity(sketchId, centerId, [...record.arcs[0].mid])).toBe(true);
    useSketchStore.getState().updateDragEntity([10, 5], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.arcs[0].mid[0]).toBeCloseTo(10, 1);
    expect(record.arcs[0].mid[1]).toBeCloseTo(5, 1);
    expect(record.solved[arc.id][2]).toBeCloseTo(12.5, 1);
    expect(record.solved[arc.id][5]).toBeLessThan(0);
  });

  it('slides a diagonal line along adjacent rectangle edges without moving the rectangle', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.startLine();
    sketch.addPoint([15, 20, 0]);
    sketch.addPoint([40, 14, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const bottom = record.lines[0];
    const right = record.lines[1];
    const top = record.lines[2];
    const diag = record.lines[4];
    expect(diag).toBeDefined();

    // Drag the diagonal line itself by (-5, -5)
    expect(useSketchStore.getState().startDragEntity(sketchId, diag.id, [27.5, 17])).toBe(true);
    useSketchStore.getState().updateDragEntity([22.5, 12], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    // Rectangle corners must stay at (0,0) and (40,20)
    expect(record.solved[`${bottom.id}_p1`][0]).toBeCloseTo(0, 2);
    expect(record.solved[`${bottom.id}_p1`][1]).toBeCloseTo(0, 2);
    expect(record.solved[`${top.id}_p1`][0]).toBeCloseTo(40, 2);
    expect(record.solved[`${top.id}_p1`][1]).toBeCloseTo(20, 2);
    // Diagonal endpoints stay on top (y=20) and right (x=40) and actually slid
    expect(record.solved[`${diag.id}_p1`][0]).toBeLessThan(14.5);
    expect(record.solved[`${diag.id}_p1`][1]).toBeCloseTo(20, 2);
    expect(record.solved[`${diag.id}_p2`][0]).toBeCloseTo(40, 2);
    expect(record.solved[`${diag.id}_p2`][1]).toBeLessThan(13.5);
    // Verify right edge stayed at x=40
    expect(record.solved[`${right.id}_p1`][0]).toBeCloseTo(40, 2);
  });

  it('resizes a diagonal arc on adjacent rectangle edges without moving the rectangle or arc endpoints', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.startArc();
    sketch.addPoint([15, 20, 0]);
    sketch.addPoint([40, 14, 0]);
    sketch.addPoint([32, 22, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const bottom = record.lines[0];
    const top = record.lines[2];
    const arc = record.arcs[0];
    expect(arc).toBeDefined();
    const r0 = record.solved[arc.id][2];
    const p1x0 = record.solved[`${arc.id}_p1`][0];
    const p1y0 = record.solved[`${arc.id}_p1`][1];
    const p2x0 = record.solved[`${arc.id}_p2`][0];
    const p2y0 = record.solved[`${arc.id}_p2`][1];

    // Drag the arc curve outward
    expect(useSketchStore.getState().startDragEntity(sketchId, arc.id, [32, 18])).toBe(true);
    useSketchStore.getState().updateDragEntity([42, 26], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const r1 = record.solved[arc.id][2];
    expect(Math.abs(r1 - r0)).toBeGreaterThan(2);
    // Rectangle corners must stay at (0,0) and (40,20)
    expect(record.solved[`${bottom.id}_p1`][0]).toBeCloseTo(0, 2);
    expect(record.solved[`${bottom.id}_p1`][1]).toBeCloseTo(0, 2);
    expect(record.solved[`${top.id}_p1`][0]).toBeCloseTo(40, 2);
    expect(record.solved[`${top.id}_p1`][1]).toBeCloseTo(20, 2);
    // Arc endpoints must stay steady
    expect(record.solved[`${arc.id}_p1`][0]).toBeCloseTo(p1x0, 2);
    expect(record.solved[`${arc.id}_p1`][1]).toBeCloseTo(p1y0, 2);
    expect(record.solved[`${arc.id}_p2`][0]).toBeCloseTo(p2x0, 2);
    expect(record.solved[`${arc.id}_p2`][1]).toBeCloseTo(p2y0, 2);
  });

  it('keeps diagonal arc steady when extending opposite rectangle side and resizes arc when dragging arc curve (non-origin rectangle)', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([10, 10, 0]);
    sketch.addPoint([50, 30, 0]);
    sketch.startArc();
    sketch.addPoint([25, 30, 0]);
    sketch.addPoint([50, 22, 0]);
    sketch.addPoint([42, 32, 0]);
    sketch.finishSketch();

    const doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    let record = sketchById(doc, sketchId)!;
    const bottom = record.lines[0];
    const arc = record.arcs[0];
    const p1x0 = record.solved[`${arc.id}_p1`][0];
    const p1y0 = record.solved[`${arc.id}_p1`][1];
    const p2x0 = record.solved[`${arc.id}_p2`][0];
    const p2y0 = record.solved[`${arc.id}_p2`][1];
    const r0 = record.solved[arc.id][2];

    // 1. Drag bottom side downward from y=10 to y=5
    expect(useSketchStore.getState().startDragEntity(sketchId, bottom.id, [30, 10])).toBe(true);
    useSketchStore.getState().updateDragEntity([30, 5], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${bottom.id}_p1`][1]).toBeCloseTo(5, 2);
    // Arc endpoints and radius should not jump wildly when extending opposite side
    expect(record.solved[`${arc.id}_p1`][0]).toBeCloseTo(p1x0, 1);
    expect(record.solved[`${arc.id}_p1`][1]).toBeCloseTo(p1y0, 1);
    expect(record.solved[`${arc.id}_p2`][0]).toBeCloseTo(p2x0, 1);
    expect(record.solved[`${arc.id}_p2`][1]).toBeCloseTo(p2y0, 1);
    expect(record.solved[arc.id][2]).toBeCloseTo(r0, 1);

    // 2. Drag arc curve outward from [42, 32] to [46, 36]
    expect(useSketchStore.getState().startDragEntity(sketchId, arc.id, [42, 32])).toBe(true);
    useSketchStore.getState().updateDragEntity([46, 36], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${arc.id}_p1`][0]).toBeCloseTo(p1x0, 2);
    expect(record.solved[`${arc.id}_p1`][1]).toBeCloseTo(p1y0, 2);
    expect(record.solved[`${arc.id}_p2`][0]).toBeCloseTo(p2x0, 2);
    expect(record.solved[`${arc.id}_p2`][1]).toBeCloseTo(p2y0, 2);
    expect(Math.abs(record.solved[arc.id][2] - r0)).toBeGreaterThan(1);
  });

  it('dimensions two circle rims edge-to-edge (not center-to-center)', () => {
    const sketch = useSketchStore.getState();
    sketch.startCircle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([5, 0, 0]);
    sketch.finishStroke();
    sketch.startCircle();
    sketch.addPoint([30, 0, 0]);
    sketch.addPoint([40, 0, 0]);
    sketch.finishStroke();
    sketch.finishSketch();

    const sketchId = useDocumentStore.getState().document.features[0].id;
    let record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [c1, c2] = record.circles;

    useSketchStore.getState().startConstraintTool('distance');
    useSketchStore.getState().pickConstraintTarget(sketchId, c1.id, [5, 0]);
    expect(useSketchStore.getState().dimensionPreview?.kind).toBe('diameter');
    useSketchStore.getState().pickConstraintTarget(sketchId, c2.id, [40, 0]);
    let preview = useSketchStore.getState().dimensionPreview;
    expect(preview?.kind).toBe('distance');
    expect(preview?.refs).toEqual([c1.id, c2.id]);
    expect(preview?.valueExpr).toBe('15 mm');

    useSketchStore.getState().placeDimensionAt([15, 12]);
    const dimCcId = useSketchStore.getState().editingDimension!.dimensionId;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: dimCcId,
        kind: 'distance',
        refs: [c1.id, c2.id],
        expr: '20 mm',
        driving: true,
      },
    });
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.dimensions[dimCcId].refs).toEqual([c1.id, c2.id]);
    expect(
      Math.hypot(
        record.solved[`${c2.id}_c`][0] - record.solved[`${c1.id}_c`][0],
        record.solved[`${c2.id}_c`][1] - record.solved[`${c1.id}_c`][1],
      ),
    ).toBeCloseTo(35, 1);

    // Center nodes still measure center-to-center
    useSketchStore.getState().setEditingDimension(null);
    useSketchStore.getState().startConstraintTool('distance');
    useSketchStore.getState().pickConstraintTarget(sketchId, `${c1.id}_c`, [0, 0]);
    useSketchStore.getState().pickConstraintTarget(sketchId, `${c2.id}_c`, [record.solved[`${c2.id}_c`][0], 0]);
    preview = useSketchStore.getState().dimensionPreview;
    expect(preview?.refs).toEqual([`${c1.id}_c`, `${c2.id}_c`]);
    expect(preview?.valueExpr).toBe('35 mm');
  });

  it('dimensions a circle rim to a rectangle edge (edge-to-line)', () => {
    const sketch = useSketchStore.getState();
    sketch.startRectangle();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 20, 0]);
    sketch.startCircle();
    sketch.addPoint([20, 12, 0]);
    sketch.addPoint([24, 12, 0]);
    sketch.finishSketch();

    const sketchId = useDocumentStore.getState().document.features[0].id;
    let record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const bottom = record.lines[0];
    const cir = record.circles[0];

    useSketchStore.getState().startConstraintTool('distance');
    useSketchStore.getState().pickConstraintTarget(sketchId, cir.id, [24, 12]);
    useSketchStore.getState().pickConstraintTarget(sketchId, bottom.id, [20, 0]);
    const preview = useSketchStore.getState().dimensionPreview;
    expect(preview?.kind).toBe('distance');
    expect(preview?.refs).toEqual([cir.id, bottom.id]);
    // Center at y=12, r=4 → rim-to-bottom edge gap = 8
    expect(preview?.valueExpr).toBe('8 mm');

    useSketchStore.getState().placeDimensionAt([28, 4]);
    const dimId = useSketchStore.getState().editingDimension!.dimensionId;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: dimId,
        kind: 'distance',
        refs: [cir.id, bottom.id],
        expr: '15 mm',
        driving: true,
      },
    });
    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    // Edge 15 with r=4 → center y = 19
    expect(Math.abs(record.solved[`${cir.id}_c`][1] - record.solved[`${bottom.id}_p1`][1])).toBeCloseTo(19, 1);
  });

  it('moves a variable-sized circle by its center the same way as a numbered circle', () => {
    useDocumentStore.getState().dispatch({
      type: 'param.set',
      version: 1,
      params: { id: 'prm_w', name: 'width', expr: '20 mm', unitKind: 'length' },
    });
    const sketch = useSketchStore.getState();
    sketch.startCircle();
    sketch.pickPlane('xy');
    sketch.addPoint([10, 10, 0]);
    sketch.setLockLength(20);
    sketch.setTypedLengthExpr('width');
    sketch.addPoint([20, 10, 0]);
    sketch.finishSketch();

    const sketchId = useDocumentStore.getState().document.features[0].id;
    let record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const cir = record.circles[0];
    expect(Object.values(record.dimensions)[0]?.expr).toEqual({ expr: 'width', unit: 'length' });
    expect(record.solved[`${cir.id}_c`]).toEqual([10, 10]);
    expect(record.solved[cir.id][2]).toBeCloseTo(10, 3);

    expect(useSketchStore.getState().startDragEntity(sketchId, `${cir.id}_c`, [10, 10])).toBe(true);
    useSketchStore.getState().updateDragEntity([30, 18], null);
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(record.solved[`${cir.id}_c`][0]).toBeCloseTo(30, 3);
    expect(record.solved[`${cir.id}_c`][1]).toBeCloseTo(18, 3);
    expect(record.solved[cir.id][2]).toBeCloseTo(10, 3);
  });

  it('does not infer self-referential or coincident-redundant pointOnCurve constraints when dragging endpoints', () => {
    const store = useDocumentStore.getState();
    const skUi = useSketchStore.getState();
    skUi.startLine();
    skUi.pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    // Two lines connected at their p2 endpoints (off origin axes, mimicking construction lines)
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'ln_a',
        plane: 'xy',
        start: [10, 10],
        length: '20 mm',
        angle: '0 deg',
        construction: true,
        constraints: [{ kind: 'horizontal', refs: ['ln_a'], inferred: true }],
      },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'ln_b',
        plane: 'xy',
        start: [30, 25],
        length: '15 mm',
        angle: '-90 deg',
        construction: true,
        constraints: [
          { kind: 'vertical', refs: ['ln_b'], inferred: true },
          { kind: 'coincident', refs: ['ln_a_p2', 'ln_b_p2'], inferred: true },
        ],
      },
    });

    skUi.finishSketch();

    // Drag ln_a_p1 inward along ln_a itself -> must NOT create pointOnCurve(ln_a_p1, ln_a)
    expect(useSketchStore.getState().startDragEntity(sketchId, 'ln_a_p1', [10, 10])).toBe(true);
    useSketchStore.getState().updateDragEntity([15, 10], 'onCurve');
    useSketchStore.getState().commitDragEntity();

    // Drag shared endpoint ln_b_p2 upward along ln_b -> must NOT create pointOnCurve(ln_b_p2, ln_a) or pointOnCurve(ln_b_p2, ln_b)
    let record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const curCorner = record.solved['ln_b_p2'];
    expect(useSketchStore.getState().startDragEntity(sketchId, 'ln_b_p2', [curCorner[0], curCorner[1]])).toBe(true);
    useSketchStore.getState().updateDragEntity([curCorner[0], 15], 'onCurve');
    useSketchStore.getState().commitDragEntity();

    record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const pocs = Object.values(record.constraints).filter((c) => c.kind === 'pointOnCurve');
    expect(pocs).toHaveLength(0);
  });

  it('heals existing self-referential/implied pointOnCurve constraints and allows editing or deleting+re-adding circle dimensions', () => {
    const store = useDocumentStore.getState();
    const skUi = useSketchStore.getState();
    skUi.startLine();
    skUi.pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    // Two perpendicular construction lines meeting at circle center + circle
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'ln_h',
        plane: 'xy',
        start: [0, 0],
        length: '25 mm',
        angle: '0 deg',
        construction: true,
        constraints: [
          { kind: 'coincident', refs: ['ln_h_p1', ORIGIN_POINT_ID], inferred: true },
          { kind: 'horizontal', refs: ['ln_h'], inferred: true },
        ],
      },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'ln_v',
        plane: 'xy',
        start: [25, 10],
        length: '10 mm',
        angle: '-90 deg',
        construction: true,
        constraints: [
          { kind: 'vertical', refs: ['ln_v'], inferred: true },
          { kind: 'coincident', refs: ['ln_h_p2', 'ln_v_p2'], inferred: true },
          // Legacy corrupt/redundant inferred constraints matching Euro Coin Card Sketch2:
          { kind: 'pointOnCurve', refs: ['ln_v_p2', 'ln_h'], inferred: true },
          { kind: 'pointOnCurve', refs: ['ln_h_p1', 'ln_h'], inferred: true },
        ],
      },
    });
    store.dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'cir_coin',
        plane: 'xy',
        center: [25, 0],
        radius: '11.3 mm',
        constraints: [{ kind: 'coincident', refs: ['cir_coin_c', 'ln_v_p2'], inferred: true }],
      },
    });
    store.dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'dim_coin_diam',
        kind: 'diameter',
        refs: ['cir_coin'],
        expr: '22.6 mm',
        driving: true,
      },
    });
    store.dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'dim_x',
        kind: 'distance',
        refs: ['ln_h'],
        expr: '25 mm',
        driving: true,
      },
    });

    let doc = useDocumentStore.getState().document;
    let record = sketchById(doc, sketchId)!;
    const solved = solveSketchParams(
      {
        plane: record.plane,
        lines: record.lines,
        circles: record.circles,
        arcs: record.arcs,
        splines: record.splines,
        entities: record.entities,
        constraints: record.constraints,
        dimensions: record.dimensions,
        solved: record.solved,
      },
      parameterContext(doc),
    );
    expect(solved.result.status).toBe('ok');
    expect(solved.result.redundant).toEqual([]);
    expect(solved.result.conflicting).toEqual([]);

    // Editing circle diameter or construction distance must NOT report overconstrained
    expect(
      wouldDimensionOverconstrain(doc, sketchId, {
        id: 'dim_coin_diam',
        kind: 'diameter',
        refs: ['cir_coin'],
        expr: '24 mm',
      }),
    ).toBe(false);
    expect(
      wouldDimensionOverconstrain(doc, sketchId, {
        id: 'dim_x',
        kind: 'distance',
        refs: ['ln_h'],
        expr: '28 mm',
      }),
    ).toBe(false);

    // Deleting diameter dimension and re-adding it must NOT report overconstrained
    store.dispatch({
      type: 'sketch.removeConstraint',
      version: 1,
      params: { sketch: sketchId, ids: ['dim_coin_diam'] },
    });
    doc = useDocumentStore.getState().document;
    expect(
      wouldDimensionOverconstrain(doc, sketchId, {
        kind: 'diameter',
        refs: ['cir_coin'],
        expr: '22.6 mm',
      }),
    ).toBe(false);
  });

  it('does not falsely report overconstrained when a sketch has an unrelated pre-existing redundant constraint', () => {
    const store = useDocumentStore.getState();
    const skUi = useSketchStore.getState();
    skUi.startLine();
    skUi.pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    // Two horizontal lines with an explicit redundant parallel constraint on them
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'l_h1',
        plane: 'xy',
        start: [0, 0],
        length: '10 mm',
        angle: '0 deg',
        constraints: [{ kind: 'horizontal', refs: ['l_h1'] }],
      },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'l_h2',
        plane: 'xy',
        start: [0, 5],
        length: '10 mm',
        angle: '0 deg',
        constraints: [
          { kind: 'horizontal', refs: ['l_h2'] },
          { kind: 'parallel', refs: ['l_h1', 'l_h2'] }, // explicit redundancy
        ],
      },
    });
    store.dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'c_1',
        plane: 'xy',
        center: [20, 20],
        radius: '10 mm',
      },
    });
    store.dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'dim_c1',
        kind: 'diameter',
        refs: ['c_1'],
        expr: '20 mm',
        driving: true,
      },
    });

    const doc = useDocumentStore.getState().document;
    // Editing c_1's diameter is valid despite l_h1/l_h2 redundancy
    expect(
      wouldDimensionOverconstrain(doc, sketchId, {
        id: 'dim_c1',
        kind: 'diameter',
        refs: ['c_1'],
        expr: '25 mm',
      }),
    ).toBe(false);

    // Adding a duplicate diameter dimension on c_1 MUST still be caught as overconstrained!
    expect(
      wouldDimensionOverconstrain(doc, sketchId, {
        kind: 'diameter',
        refs: ['c_1'],
        expr: '20 mm',
      }),
    ).toBe(true);
  });
});



