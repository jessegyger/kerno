import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { ensureSketchSolver } from './solver';
import { useSketchStore, wouldDimensionOverconstrain } from './store';
import { lineUv, sketchById } from './model';
import { documentLoops } from './loops';
import { classifyEdgeOnSketchPlane } from './projectEdge';
import { placementOnFace } from './placement';
import '../core/commands/coreCommands';
import './commands';
import './circleTool';

describe('projectEdge: referencing solid edges in face sketches', () => {
  beforeEach(async () => {
    await ensureSketchSolver();
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
  });

  it('classifies on-plane lines, circles, arcs, and rejects off-plane 3D edges', () => {
    const facePlace = placementOnFace([0, 0, 30], [0, 0, 1]).placement;

    // On-plane straight line at z=30
    const lineGeom = classifyEdgeOnSketchPlane(
      [
        [0, 0, 30],
        [0, 30, 30],
      ],
      'xy',
      facePlace,
    );
    expect(lineGeom?.kind).toBe('line');

    // Off-plane vertical edge (z=0..30) rejected
    const offPlane = classifyEdgeOnSketchPlane(
      [
        [0, 0, 0],
        [0, 0, 30],
      ],
      'xy',
      facePlace,
    );
    expect(offPlane).toBeNull();

    // Closed circle on z=30
    const circlePts: [number, number, number][] = [];
    for (let i = 0; i <= 24; i += 1) {
      const a = (i / 24) * Math.PI * 2;
      circlePts.push([15 + Math.cos(a) * 5, 15 + Math.sin(a) * 5, 30]);
    }
    const circleGeom = classifyEdgeOnSketchPlane(circlePts, 'xy', facePlace);
    expect(circleGeom?.kind).toBe('circle');
    if (circleGeom?.kind === 'circle') {
      expect(circleGeom.radius).toBeCloseTo(5, 2);
    }

    // Quarter-circle arc on z=30
    const arcPts: [number, number, number][] = [];
    for (let i = 0; i <= 12; i += 1) {
      const a = (i / 12) * (Math.PI / 2);
      arcPts.push([Math.cos(a) * 6, Math.sin(a) * 6, 30]);
    }
    const arcGeom = classifyEdgeOnSketchPlane(arcPts, 'xy', facePlace);
    expect(arcGeom?.kind).toBe('arc');
  });

  it('dimensions a circle to a solid face edge so the circle moves while the edge stays fixed', () => {
    const sketchStore = useSketchStore.getState();

    // Start a sketch on the z=30 face of a 30x30x30 cube
    sketchStore.pickFace(
      [0, 0, 30],
      [0, 0, 1],
      [
        [
          [0, 0],
          [30, 0],
          [30, 30],
          [0, 30],
        ],
      ],
    );

    // Draw a circle at (15, 15) with radius 4
    sketchStore.startCircle();
    sketchStore.addPoint([15, 15, 30]);
    sketchStore.addPoint([19, 15, 30]);
    sketchStore.finishStroke();

    let doc = useDocumentStore.getState().document;
    const sketchId = useSketchStore.getState().sketchId!;
    const circleId = sketchById(doc, sketchId)!.circles[0].id;

    // Pick Dimension tool, click circle, then click solid left edge (x=0, y=0..30, z=30)
    useSketchStore.getState().startConstraintTool('distance');
    expect(useSketchStore.getState().pickConstraintTarget(sketchId, circleId, [15, 15])).toBe(true);
    expect(
      useSketchStore.getState().pickHostEdgeTarget(
        sketchId,
        [
          [0, 0, 30],
          [0, 30, 30],
        ],
        [7.5, 15],
      ),
    ).toBe(true);

    // Rim pick keeps the circle entity; second pick is the projected host edge (line).
    // Edge-to-line distance starts at centerX - radius = 15 - 4 = 11 mm.
    const preview = useSketchStore.getState().dimensionPreview;
    expect(preview).not.toBeNull();
    expect(preview!.refs).toHaveLength(2);
    expect(preview!.refs).toContain(circleId);
    const projectedLineId = preview!.refs.find((r) => r !== circleId)!;
    expect(projectedLineId).toBeTruthy();
    expect(preview!.valueExpr).toBe('11 mm');

    // Place dimension
    useSketchStore.getState().placeDimensionAt([7.5, 22]);
    const editing = useSketchStore.getState().editingDimension;
    expect(editing).not.toBeNull();

    // Edge distance 8 mm with r=4 → circle center moves to x=12; projected edge stays at x=0.
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        id: editing!.dimensionId,
        kind: 'distance',
        refs: preview!.refs,
        expr: '8 mm',
        driving: true,
      },
    });

    doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId)!;
    const ctx = parameterContext(doc);

    const projLine = sk.lines.find((l) => l.id === projectedLineId)!;
    expect(projLine.construction).toBe(true);
    const projUv = lineUv(projLine, ctx);
    expect(projUv.start[0]).toBeCloseTo(0, 3);
    expect(projUv.end[0]).toBeCloseTo(0, 3);

    const movedCircle = sk.circles[0];
    expect(movedCircle.center[0]).toBeCloseTo(12, 2);
    expect(movedCircle.center[1]).toBeCloseTo(15, 2);

    // Deduplication: picking the exact same solid edge again reuses projectedLineId
    const reusedId = useSketchStore.getState().projectHostEdge(sketchId, [
      [0, 30, 30],
      [0, 0, 30],
    ]);
    expect(reusedId).toBe(projectedLineId);

    // Construction line must not pollute closed profile loops
    const loops = documentLoops(doc, true);
    expect(loops.every((l) => !l.lineIds.includes(projectedLineId))).toBe(true);

    // Dimensioning the fixed projected edge itself triggers overconstrained (reference dimension prompt)
    expect(
      wouldDimensionOverconstrain(doc, sketchId, {
        kind: 'distance',
        refs: [projectedLineId],
        expr: '30 mm',
      }),
    ).toBe(true);
  });
});
