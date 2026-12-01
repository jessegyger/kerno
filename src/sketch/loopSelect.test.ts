import { beforeAll, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import { useDocumentStore } from '../core/commands/store';
import { curvesOf, useSelectionStore } from '../session/selection';
import { applySketchDoubleClick } from './loopSelect';
import { closedLoopMemberIds } from './loops';
import { sketchById } from './model';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';

describe('double-click sketch loop selection', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  function rectangle(): { sketchId: string; lines: string[] } {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useSketchStore.getState().finishSketch();
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([40, 30, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const lines = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().cancel();
    return { sketchId, lines };
  }

  function selected(sketchId: string): string[] {
    return curvesOf(useSelectionStore.getState().items).flatMap((curve) =>
      curve.kind === 'line' && curve.sketchId === sketchId ? [curve.lineId] : [],
    );
  }

  it('selects a closed loop, including its fillet and chamfer, and does not chain an open line', () => {
    const { sketchId, lines } = rectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: lines[0], line2Id: lines[1] }],
        radius: 4,
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: lines[2], line2Id: lines[3] }],
        mode: 'equal',
        distance1: 5,
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, id: 'open_a', plane: 'xy', start: [0, -30], length: '25 mm', angle: '0 deg' },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, id: 'open_b', plane: 'xy', start: [25, -30], length: '18 mm', angle: '-90 deg' },
    });

    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const fillet = (sketch.arcs ?? []).find((arc) => arc.id.startsWith('ccopy_'));
    const chamfer = sketch.lines.find((line) => line.id.startsWith('ccopy_'));
    if (!fillet || !chamfer) throw new Error('fillet or chamfer was not built');
    const loopLine = lines.find((id) => sketch.lines.some((line) => line.id === id));
    if (!loopLine) throw new Error('rectangle line missing');

    const members = closedLoopMemberIds(useDocumentStore.getState().document, sketchId, loopLine);
    expect(members).toEqual(expect.arrayContaining([loopLine, fillet.id, chamfer.id]));
    expect(members).not.toContain('open_a');
    expect(members).not.toContain('open_b');

    expect(applySketchDoubleClick(sketchId, loopLine)).toBe('loop');
    expect(selected(sketchId).sort()).toEqual([...(members ?? [])].sort());

    expect(applySketchDoubleClick(sketchId, 'open_a')).toBe('curve');
    expect(selected(sketchId)).toEqual(['open_a']);
    expect(closedLoopMemberIds(useDocumentStore.getState().document, sketchId, 'open_a')).toBeNull();
    expect(closedLoopMemberIds(useDocumentStore.getState().document, sketchId, 'open_b')).toBeNull();
  });
});
