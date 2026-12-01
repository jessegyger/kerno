import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../../core/commands/store';
import { lengthMm, parameterContext } from '../../core/expressions/parameters';
import { ensureSketchSolver } from '../../sketch/solver';
import { useSketchStore } from '../../sketch/store';
import { findFaceBinding, solveSketchForFaceDrag, solveSketchForFaceDrags } from '../sketchFaceLink';
import { lineUv, sketchById } from '../../sketch/model';
import { PickedFace } from '../../session/selection';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../sketch/rectTool';
import '../../sketch/circleTool';
import '../../solid/extrude';

describe('sketchFaceLink: parametric face dragging maintaining constraints', () => {
  beforeEach(async () => {
    await ensureSketchSolver();
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
  });

  it('maps bottom face of extruded cube to sketch line and moves constrained circle along with it', async () => {
    const sketchStore = useSketchStore.getState();

    // 1. Draw 100x100 rectangle on XY plane
    sketchStore.startRectangle();
    sketchStore.pickPlane('xy');
    sketchStore.addPoint([0, 0, 0]);
    sketchStore.addPoint([100, 100, 0]);
    sketchStore.finishStroke();

    // 2. Draw circle at (20, 20) with radius 5
    sketchStore.startCircle();
    sketchStore.addPoint([20, 20, 0]);
    sketchStore.addPoint([25, 20, 0]);
    sketchStore.finishStroke();
    sketchStore.finishSketch();

    let doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    const sketch = sketchById(doc, sketchId)!;
    const ctx = parameterContext(doc);
    const lines = sketch.lines;
    const circles = sketch.circles;

    // Identify bottom line (y = 0) and left line (x = 0)
    const bottomLine = lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[1]) < 1e-4 && Math.abs(uv.end[1]) < 1e-4;
    })!;
    const topLine = lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[1] - 100) < 1e-4 && Math.abs(uv.end[1] - 100) < 1e-4;
    })!;
    const leftLine = lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[0]) < 1e-4 && Math.abs(uv.end[0]) < 1e-4;
    })!;
    const circle = circles[0];

    // 3. Add dimension: Height = 100mm between bottom and top lines
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [bottomLine.id, topLine.id],
        expr: '100 mm',
      },
    });

    // Add constraint: Circle center is 20mm from bottom line
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [`${circle.id}_c`, bottomLine.id],
        expr: '20 mm',
      },
    });

    // Add constraint: Circle center is 20mm from left line
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [`${circle.id}_c`, leftLine.id],
        expr: '20 mm',
      },
    });

    // Fix top line so pulling bottom down expands downward
    useDocumentStore.getState().dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'fix',
        refs: [`${topLine.id}_p1`],
      },
    });

    // 4. Extrude sketch into a solid (depth 50 mm)
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [
          {
            sketch: sketchId,
            lines: lines.map((l) => l.id),
            at: [50, 50],
          },
        ],
        distance: '50 mm',
        span: 'one',
        operation: 'new',
      },
    });

    doc = useDocumentStore.getState().document;
    const extrudeFeature = doc.features.find((f) => f.type === 'solid.extrude')!;

    // 5. User clicks the bottom face in 3D:
    // Origin at [50, 0, 25], normal [0, -1, 0]
    const bottomFace: PickedFace = {
      bodyId: extrudeFeature.params.body as string,
      faceName: `${extrudeFeature.id}/xy.side.negY`,
      origin: [50, 0, 25],
      normal: [0, -1, 0],
    };

    const binding = findFaceBinding(doc, bottomFace);
    expect(binding).not.toBeNull();
    expect(binding?.kind).toBe('sketch-curve');
    if (binding?.kind !== 'sketch-curve') return;

    expect(binding.sketchId).toBe(sketchId);
    expect(binding.curveId).toBe(bottomLine.id);
    expect(binding.curveKind).toBe('line');

    // 6. User drags the bottom face down by 15 mm (travel = 15 along normal [0, -1, 0])
    const evalCtx = parameterContext(doc);
    const { solvedParams, result } = solveSketchForFaceDrag(binding, 15, evalCtx);

    expect(result.status === 'ok' || result.status === 'redundant').toBe(true);

    // Bottom line should have moved down by 15 mm: y = -15
    const solvedBottom = solvedParams.lines.find((l) => l.id === bottomLine.id)!;
    const solvedBottomUv = lineUv(solvedBottom, ctx);
    expect(solvedBottomUv.start[1]).toBeCloseTo(-15, 1);
    expect(solvedBottomUv.end[1]).toBeCloseTo(-15, 1);

    // AND THE HOLE MOVES DOWN WITH THE BOTTOM TO PRESERVE THE 20MM CONSTRAINT!
    // Original circle center was at [20, 20].
    // Since bottom line moved from y=0 to y=-15,
    // circle center MUST move from y=20 to y=5 so it remains 20mm from bottom!
    const solvedCircle = solvedParams.circles?.[0];
    expect(solvedCircle).toBeDefined();
    expect(solvedCircle!.center[0]).toBeCloseTo(20, 1);
    expect(solvedCircle!.center[1]).toBeCloseTo(5, 1);

    // Distance from circle center y to bottom line y is EXACTLY 20 mm!
    const distToBottom = solvedCircle!.center[1] - solvedBottomUv.start[1];
    expect(distToBottom).toBeCloseTo(20, 1);
  });

  it('preserves hole distance even if circle constraint is added before rectangle dimension', async () => {
    const sketchStore = useSketchStore.getState();

    sketchStore.startRectangle();
    sketchStore.pickPlane('xy');
    sketchStore.addPoint([0, 0, 0]);
    sketchStore.addPoint([100, 100, 0]);
    sketchStore.finishStroke();

    sketchStore.startCircle();
    sketchStore.addPoint([20, 20, 0]);
    sketchStore.addPoint([25, 20, 0]);
    sketchStore.finishStroke();
    sketchStore.finishSketch();

    let doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    const sketch = sketchById(doc, sketchId)!;
    const ctx = parameterContext(doc);
    const lines = sketch.lines;
    const circle = sketch.circles[0];

    const bottomLine = lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[1]) < 1e-4 && Math.abs(uv.end[1]) < 1e-4;
    })!;
    const topLine = lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[1] - 100) < 1e-4 && Math.abs(uv.end[1] - 100) < 1e-4;
    })!;

    // ADD CIRCLE CONSTRAINT FIRST!
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [`${circle.id}_c`, bottomLine.id],
        expr: '20 mm',
      },
    });

    // ADD HEIGHT DIMENSION SECOND!
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [bottomLine.id, topLine.id],
        expr: '100 mm',
      },
    });

    useDocumentStore.getState().dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'fix',
        refs: [`${topLine.id}_p1`],
      },
    });

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: sketchId, lines: lines.map((l) => l.id), at: [50, 50] }],
        distance: '50 mm',
        span: 'one',
        operation: 'new',
      },
    });

    doc = useDocumentStore.getState().document;
    const extrudeFeature = doc.features.find((f) => f.type === 'solid.extrude')!;

    const bottomFace: PickedFace = {
      bodyId: extrudeFeature.params.body as string,
      faceName: `${extrudeFeature.id}/xy.side.negY`,
      origin: [50, 0, 25],
      normal: [0, -1, 0],
    };

    const binding = findFaceBinding(doc, bottomFace);
    expect(binding).not.toBeNull();
    expect(binding?.kind).toBe('sketch-curve');
    if (binding?.kind !== 'sketch-curve') return;

    // Verify it chose the height dimension, NOT the circle dimension!
    const heightDim = Object.values(sketchById(doc, sketchId)!.dimensions).find(
      (d) => d.refs.includes(bottomLine.id) && d.refs.includes(topLine.id),
    )!;
    expect(binding.drivingDimensionId).toBe(heightDim.id);

    const evalCtx = parameterContext(doc);
    const { solvedParams } = solveSketchForFaceDrag(binding, 10, evalCtx);

    const solvedBottom = solvedParams.lines.find((l) => l.id === bottomLine.id)!;
    const solvedBottomUv = lineUv(solvedBottom, ctx);
    expect(solvedBottomUv.start[1]).toBeCloseTo(-10, 1);

    const solvedCircle = solvedParams.circles?.[0];
    expect(solvedCircle!.center[1]).toBeCloseTo(10, 1); // Moved from 20 to 10
    expect(solvedCircle!.center[1] - solvedBottomUv.start[1]).toBeCloseTo(20, 1); // 20mm preserved!
  });

  it('maps cap face to extrude depth binding', async () => {
    const sketchStore = useSketchStore.getState();

    sketchStore.startRectangle();
    sketchStore.pickPlane('xy');
    sketchStore.addPoint([0, 0, 0]);
    sketchStore.addPoint([50, 50, 0]);
    sketchStore.finishStroke();
    sketchStore.finishSketch();

    let doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    const sketch = sketchById(doc, sketchId)!;

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: sketchId, lines: sketch.lines.map((l) => l.id), at: [25, 25] }],
        distance: '40 mm',
        span: 'one',
        operation: 'new',
      },
    });

    doc = useDocumentStore.getState().document;
    const extrudeFeature = doc.features.find((f) => f.type === 'solid.extrude')!;

    // Top cap face (normal = [0, 0, 1])
    const topCapFace: PickedFace = {
      bodyId: extrudeFeature.params.body as string,
      faceName: `${extrudeFeature.id}/xy.cap.top`,
      origin: [25, 25, 40],
      normal: [0, 0, 1],
    };

    const binding = findFaceBinding(doc, topCapFace);
    expect(binding).not.toBeNull();
    expect(binding?.kind).toBe('cap');
    if (binding?.kind !== 'cap') return;
    expect(binding.featureId).toBe(extrudeFeature.id);
    expect(binding.initialDistance).toBe(40);
  });

  it('moves hole with bottom face without a fix constraint and preserves verticalDistance on side edge', async () => {
    const sketchStore = useSketchStore.getState();

    sketchStore.startRectangle();
    sketchStore.pickPlane('xy');
    sketchStore.addPoint([0, 0, 0]);
    sketchStore.addPoint([100, 100, 0]);
    sketchStore.finishStroke();

    sketchStore.startCircle();
    sketchStore.addPoint([20, 20, 0]);
    sketchStore.addPoint([25, 20, 0]);
    sketchStore.finishStroke();
    sketchStore.finishSketch();

    let doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    const sketch = sketchById(doc, sketchId)!;
    const ctx = parameterContext(doc);
    const lines = sketch.lines;
    const circle = sketch.circles[0];

    const bottomLine = lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[1]) < 1e-4 && Math.abs(uv.end[1]) < 1e-4;
    })!;
    const leftLine = lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[0]) < 1e-4 && Math.abs(uv.end[0]) < 1e-4;
    })!;

    // Height dimensioned via verticalDistance on left edge endpoints, NO fix constraint anywhere!
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'verticalDistance',
        refs: [`${leftLine.id}_p1`, `${leftLine.id}_p2`],
        expr: '100 mm',
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [`${circle.id}_c`, bottomLine.id],
        expr: '20 mm',
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [`${circle.id}_c`, leftLine.id],
        expr: '20 mm',
      },
    });

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: sketchId, lines: lines.map((l) => l.id), at: [50, 50] }],
        distance: '50 mm',
        span: 'one',
        operation: 'new',
      },
    });

    doc = useDocumentStore.getState().document;
    const extrudeFeature = doc.features.find((f) => f.type === 'solid.extrude')!;
    const bottomFace: PickedFace = {
      bodyId: extrudeFeature.params.body as string,
      faceName: `${extrudeFeature.id}/xy.side.negY`,
      origin: [50, 0, 25],
      normal: [0, -1, 0],
    };

    const binding = findFaceBinding(doc, bottomFace);
    expect(binding?.kind).toBe('sketch-curve');
    if (binding?.kind !== 'sketch-curve') return;
    expect(binding.drivingDimensionId).toBeDefined();

    const { solvedParams } = solveSketchForFaceDrag(binding, 25, parameterContext(doc));
    const solvedBottom = solvedParams.lines.find((l) => l.id === bottomLine.id)!;
    const solvedBottomUv = lineUv(solvedBottom, ctx);
    expect(solvedBottomUv.start[1]).toBeCloseTo(-25, 1);

    const solvedCircle = solvedParams.circles?.[0]!;
    expect(solvedCircle.center[0]).toBeCloseTo(20, 1);
    expect(solvedCircle.center[1] - solvedBottomUv.start[1]).toBeCloseTo(20, 1);

    // Dragging the internal hole cylindrical wall resizes radius while keeping center constrained
    const holeFace: PickedFace = {
      bodyId: extrudeFeature.params.body as string,
      faceName: `${extrudeFeature.id}/xy.side.negX`,
      origin: [25, 20, 25],
      normal: [-1, 0, 0], // inward normal of hole wall at (25, 20)
    };
    const holeBinding = findFaceBinding(doc, holeFace);
    expect(holeBinding?.kind).toBe('sketch-curve');
    if (holeBinding?.kind !== 'sketch-curve') return;
    expect(holeBinding.curveKind).toBe('circle');

    // Dragging along normal [-1, 0, 0] by +2mm shrinks radius from 5 to 3mm while keeping center at [20, 20]
    const holeRes = solveSketchForFaceDrag(holeBinding, 2, parameterContext(doc));
    const resizedCircle = holeRes.solvedParams.circles?.[0]!;
    expect(resizedCircle.center[0]).toBeCloseTo(20, 1);
    expect(resizedCircle.center[1]).toBeCloseTo(20, 1);
    expect(lengthMm(resizedCircle.radius, ctx)).toBeCloseTo(3, 1);
  });

  it('links unnamed cut hole wall and bottom face when hole is cut by a separate Extrude2 from the same sketch', async () => {
    const sketchStore = useSketchStore.getState();

    sketchStore.startRectangle();
    sketchStore.pickPlane('xy');
    sketchStore.addPoint([0, 0, 0]);
    sketchStore.addPoint([100, 100, 0]);
    sketchStore.finishStroke();

    sketchStore.startCircle();
    sketchStore.addPoint([20, 20, 0]);
    sketchStore.addPoint([25, 20, 0]);
    sketchStore.finishStroke();
    sketchStore.finishSketch();

    let doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    const sketch = sketchById(doc, sketchId)!;
    const ctx = parameterContext(doc);
    const lines = sketch.lines;
    const circle = sketch.circles[0];

    const bottomLine = lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[1]) < 1e-4 && Math.abs(uv.end[1]) < 1e-4;
    })!;
    const leftLine = lines.find((l) => {
      const uv = lineUv(l, ctx);
      return Math.abs(uv.start[0]) < 1e-4 && Math.abs(uv.end[0]) < 1e-4;
    })!;

    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'verticalDistance',
        refs: [`${leftLine.id}_p1`, `${leftLine.id}_p2`],
        expr: '100 mm',
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [circle.id, bottomLine.id],
        expr: '20 mm',
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: sketchId,
        kind: 'distance',
        refs: [circle.id, leftLine.id],
        expr: '20 mm',
      },
    });

    // Extrude1: rectangle solid; Extrude2: cut circle from same Sketch1
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: sketchId, lines: lines.map((l) => l.id), at: [50, 50] }],
        distance: '50 mm',
        span: 'one',
        operation: 'new',
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: sketchId, lines: [circle.id], at: [20, 20] }],
        distance: '50 mm',
        span: 'one',
        operation: 'cut',
      },
    });

    doc = useDocumentStore.getState().document;
    const extrude1 = doc.features.find((f) => f.type === 'solid.extrude')!;
    const bodyId = extrude1.params.body as string;

    // Unnamed cut cylinder wall (faceName: '') resolves back to Extrude1's Sketch1 circle
    const unnamedHoleWall: PickedFace = {
      bodyId,
      faceName: '',
      origin: [25, 20, 25],
      normal: [-1, 0, 0],
    };
    const binding = findFaceBinding(doc, unnamedHoleWall);
    expect(binding?.kind).toBe('sketch-curve');
    if (binding?.kind !== 'sketch-curve') return;
    expect(binding.sketchId).toBe(sketchId);
    expect(binding.curveKind).toBe('circle');

    const grown = solveSketchForFaceDrag(binding, -2, parameterContext(doc));
    expect(lengthMm(grown.solvedParams.circles?.[0]!.radius!, ctx)).toBeCloseTo(7, 1);
  });

  it('writes both opposite sketch sides outward in one solve', async () => {
    const sketchStore = useSketchStore.getState();
    sketchStore.startRectangle();
    sketchStore.pickPlane('xy');
    sketchStore.addPoint([0, 0, 0]);
    sketchStore.addPoint([100, 100, 0]);
    sketchStore.finishStroke();
    sketchStore.finishSketch();

    let doc = useDocumentStore.getState().document;
    const sketchId = doc.features[0].id;
    const sketch = sketchById(doc, sketchId)!;
    const ctx = parameterContext(doc);
    const bottomLine = sketch.lines.find((line) => {
      const uv = lineUv(line, ctx);
      return Math.abs(uv.start[1]) < 1e-4 && Math.abs(uv.end[1]) < 1e-4;
    })!;
    const topLine = sketch.lines.find((line) => {
      const uv = lineUv(line, ctx);
      return Math.abs(uv.start[1] - 100) < 1e-4 && Math.abs(uv.end[1] - 100) < 1e-4;
    })!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'distance', refs: [bottomLine.id, topLine.id], expr: '100 mm' },
    });
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: sketchId, lines: sketch.lines.map((line) => line.id), at: [50, 50] }],
        distance: '50 mm',
        span: 'one',
        operation: 'new',
      },
    });
    doc = useDocumentStore.getState().document;
    const extrudeFeature = doc.features.find((feature) => feature.type === 'solid.extrude')!;
    const bodyId = extrudeFeature.params.body as string;
    const bottom = findFaceBinding(doc, {
      bodyId,
      faceName: `${extrudeFeature.id}/xy.side.negY`,
      origin: [50, 0, 25],
      normal: [0, -1, 0],
    });
    const top = findFaceBinding(doc, {
      bodyId,
      faceName: `${extrudeFeature.id}/xy.side.posY`,
      origin: [50, 100, 25],
      normal: [0, 1, 0],
    });
    expect(bottom?.kind).toBe('sketch-curve');
    expect(top?.kind).toBe('sketch-curve');
    if (bottom?.kind !== 'sketch-curve' || top?.kind !== 'sketch-curve') return;
    const { solvedParams, result } = solveSketchForFaceDrags([bottom, top], 15, parameterContext(doc));
    expect(result.status === 'ok' || result.status === 'redundant').toBe(true);
    const solvedBottom = lineUv(solvedParams.lines.find((line) => line.id === bottomLine.id)!, ctx);
    const solvedTop = lineUv(solvedParams.lines.find((line) => line.id === topLine.id)!, ctx);
    expect(solvedBottom.start[1]).toBeLessThan(-10);
    expect(solvedTop.start[1]).toBeGreaterThan(110);
    expect(solvedTop.start[1] - solvedBottom.start[1]).toBeGreaterThan(125);
  });
});

