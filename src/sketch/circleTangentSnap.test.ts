import { describe, expect, it } from 'vitest';
import { snapSketchUv } from './snaps';
import { useDocumentStore } from '../core/commands/store';
import { useSketchStore } from './store';
import { sketchById } from './model';
import './commands';

describe('circle-to-line contextual tangent snap', () => {
  it('snaps center-circle radius onto a line as tangent instead of perpendicular', () => {
    const lineSeg = { a: [-50, 0] as [number, number], b: [50, 0] as [number, number] };
    const center: [number, number] = [10, 20];
    // Raw cursor near the foot (10, 0) on the line
    const snap = snapSketchUv([10.3, 0.2], [], 0.2, center, [], [lineSeg], [], [], true, true, [], null, false, false, true);
    expect(snap.kind).toBe('tangent');
    expect(snap.uv[0]).toBeCloseTo(10, 5);
    expect(snap.uv[1]).toBeCloseTo(0, 5);

    // Line tool (circleRadiusSnap = false) still snaps as perpendicular
    const lineSnap = snapSketchUv([10.3, 0.2], [], 0.2, center, [], [lineSeg], [], [], true, true, [], null, false, false, false);
    expect(lineSnap.kind).toBe('perpendicular');
  });

  it('auto-applies a tangent constraint when saving a center circle snapped to a line', () => {
    useDocumentStore.getState().reset();
    const sk = useSketchStore.getState();
    sk.pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'ln_base',
        plane: 'xy',
        start: [-50, 0],
        angle: '0 deg',
        length: '100 mm',
        constraints: [{ kind: 'horizontal', refs: ['ln_base'] }],
      },
      meta: { source: 'test', label: 'Line' },
    });

    useSketchStore.setState({ tool: 'circle', circleMode: 'center', snapKind: 'free' });
    useSketchStore.getState().addPoint([10, 20, 0]);
    useSketchStore.setState({ snapKind: 'tangent' });
    useSketchStore.getState().addPoint([10, 0, 0]);

    const updated = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(updated.circles).toHaveLength(1);
    const tanCon = Object.values(updated.constraints).find((c) => c.kind === 'tangent');
    expect(tanCon).toBeDefined();
    expect(tanCon?.refs).toEqual([updated.circles[0].id, 'ln_base']);
  });

  it('keeps circle radius constant and moves the tangent line when dragging the circle center', () => {
    useDocumentStore.getState().reset();
    const sk = useSketchStore.getState();
    sk.pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: sketchId,
        id: 'ln_base',
        plane: 'xy',
        start: [-50, 0],
        angle: '0 deg',
        length: '100 mm',
        constraints: [{ kind: 'horizontal', refs: ['ln_base'] }],
      },
      meta: { source: 'test', label: 'Line' },
    });

    useSketchStore.setState({ tool: 'circle', circleMode: 'center', snapKind: 'free' });
    useSketchStore.getState().addPoint([10, 20, 0]);
    useSketchStore.setState({ snapKind: 'tangent' });
    useSketchStore.getState().addPoint([10, 0, 0]);

    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const cir = before.circles[0]!;
    const centerPtId = `${cir.id}_c`;

    // Drag circle center upward by +15 mm (from y=20 to y=35)
    useDocumentStore.getState().dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: sketchId,
        targets: [{ pointId: centerPtId, x: 10, y: 35 }],
      },
      meta: { source: 'test', label: 'Drag Circle Center' },
    });

    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    const solvedCir = after.solved[cir.id];
    const solvedCenter = after.solved[centerPtId];
    const p1 = after.solved['ln_base_p1'];
    const p2 = after.solved['ln_base_p2'];

    expect(solvedCenter[1]).toBeCloseTo(35, 2);
    // Circle radius stays 20 mm instead of blowing up to 35 mm
    expect(solvedCir[2]).toBeCloseTo(20, 2);
    // Line moves up with the circle to y = 15 mm
    expect(p1[1]).toBeCloseTo(15, 2);
    expect(p2[1]).toBeCloseTo(15, 2);

    // Drag the tangent line back down by -10 mm (to y = 5 mm): circle follows at constant radius 20 mm
    useDocumentStore.getState().dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: sketchId,
        targets: [
          { pointId: 'ln_base_p1', x: -50, y: 5 },
          { pointId: 'ln_base_p2', x: 50, y: 5 },
        ],
      },
      meta: { source: 'test', label: 'Drag Tangent Line' },
    });

    const afterLineDrag = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(afterLineDrag.solved[cir.id][2]).toBeCloseTo(20, 2);
    expect(afterLineDrag.solved[centerPtId][1]).toBeCloseTo(25, 2);
  });
});
