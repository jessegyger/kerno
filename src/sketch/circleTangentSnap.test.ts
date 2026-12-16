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
      params: { sketch: sketchId, id: 'ln_base', plane: 'xy', start: [-50, 0], angle: '0 deg', length: '100 mm' },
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
});
