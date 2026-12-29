import { beforeEach, describe, expect, it } from 'vitest';
import { createNewDocument } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import './commands';
import type { PickedSketchSolidEdge } from './hostEdgePick';
import { documentLoops } from './loops';
import { sketchById, sketchInk } from './model';
import { useSketchStore } from './store';

describe('Quick Construction Line workflow', () => {
  beforeEach(() => {
    useDocumentStore.setState({ document: createNewDocument('QuickLineTest') });
    useSketchStore.setState({
      mode: 'idle',
      plane: null,
      placement: null,
      sketchId: null,
      quickLineReturn: null,
    });
  });

  function setupSketchWithTwoLines(): { sketchId: string; lineIds: string[] } {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startLine();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([20, 0, 0]);
    useSketchStore.getState().addPoint([20, 15, 0]);
    useSketchStore.getState().cancel();
    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    return { sketchId, lineIds: sk.lines.map((l) => l.id) };
  }

  it('draws a single construction line and returns to Mirror with selected objects preserved', () => {
    const { sketchId, lineIds } = setupSketchWithTwoLines();
    useSketchStore.getState().startMirror();
    useSketchStore.getState().setMirrorObjectIds(lineIds);

    const savedObjects = [...useSketchStore.getState().mirrorObjectIds];
    useSketchStore.getState().openQuickConstructionLine({
      label: 'Mirror',
      onComplete: (lineId) => {
        useSketchStore.setState({
          mode: 'draw',
          tool: 'mirror',
          mirrorObjectIds: savedObjects,
          mirrorAxisLineId: lineId,
          mirrorPick: 'line',
        });
      },
    });

    expect(useSketchStore.getState().tool).toBe('line');
    expect(useSketchStore.getState().drawConstruction).toBe(true);
    expect(useSketchStore.getState().quickLineReturn?.label).toBe('Mirror');

    // Draw 2-point construction line
    useSketchStore.getState().addPoint([30, -10, 0]);
    expect(useSketchStore.getState().quickLineReturn).not.toBeNull();
    useSketchStore.getState().addPoint([30, 30, 0]);

    // Immediately returns to Mirror without chaining a second line
    const after = useSketchStore.getState();
    expect(after.mode).toBe('draw');
    expect(after.tool).toBe('mirror');
    expect(after.quickLineReturn).toBeNull();
    expect(after.drawConstruction).toBe(false);
    expect(after.mirrorObjectIds).toEqual(lineIds);
    expect(after.mirrorAxisLineId).toBeTruthy();

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const axisLine = sk.lines.find((l) => l.id === after.mirrorAxisLineId);
    expect(axisLine?.construction).toBe(true);
  });

  it('cancelling Quick Construction Line via Esc returns to caller without losing selection', () => {
    const { lineIds } = setupSketchWithTwoLines();
    useSketchStore.getState().startMirror();
    useSketchStore.getState().setMirrorObjectIds(lineIds);

    const savedObjects = [...useSketchStore.getState().mirrorObjectIds];
    let received: string | null | undefined = undefined;
    useSketchStore.getState().openQuickConstructionLine({
      label: 'Mirror',
      onComplete: (lineId) => {
        received = lineId;
        useSketchStore.setState({
          mode: 'draw',
          tool: 'mirror',
          mirrorObjectIds: savedObjects,
          mirrorAxisLineId: lineId,
          mirrorPick: 'line',
        });
      },
    });

    useSketchStore.getState().addPoint([30, -10, 0]);
    useSketchStore.getState().cancel();

    expect(received).toBeNull();
    const after = useSketchStore.getState();
    expect(after.mode).toBe('draw');
    expect(after.tool).toBe('mirror');
    expect(after.mirrorObjectIds).toEqual(lineIds);
    expect(after.mirrorAxisLineId).toBeNull();
    expect(after.quickLineReturn).toBeNull();
  });

  it('supports symmetric (midpoint) mode in Quick Construction Line', () => {
    const { sketchId } = setupSketchWithTwoLines();
    let createdId: string | null = null;
    useSketchStore.getState().openQuickConstructionLine(
      {
        label: 'Mirror',
        onComplete: (lineId) => {
          createdId = lineId;
        },
      },
      { lineMode: 'symmetric' },
    );

    expect(useSketchStore.getState().lineMode).toBe('symmetric');
    useSketchStore.getState().addPoint([30, 10, 0]);
    useSketchStore.getState().addPoint([30, 25, 0]);

    expect(createdId).toBeTruthy();
    expect(useSketchStore.getState().quickLineReturn).toBeNull();
    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const axisLine = sk.lines.find((l) => l.id === createdId);
    expect(axisLine?.construction).toBe(true);
  });

  it('keeps zero document mutations when picking solid edges in Mirror and cancelling', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    const undoBefore = useDocumentStore.getState().undoStack.length;

    const objEdge: PickedSketchSolidEdge = {
      bodyId: 'body-1',
      edgeName: 'edge-obj',
      pts: [[0, 0, 0], [10, 0, 0]],
      geom: { kind: 'line', a: [0, 0], b: [10, 0] },
    };
    const axisEdge: PickedSketchSolidEdge = {
      bodyId: 'body-1',
      edgeName: 'edge-axis',
      pts: [[20, -10, 0], [20, 10, 0]],
      geom: { kind: 'line', a: [20, -10], b: [20, 10] },
    };

    useSketchStore.getState().startMirror();
    useSketchStore.getState().toggleMirrorSolidEdge(objEdge);
    useSketchStore.getState().setMirrorSolidAxis(axisEdge);

    // Zero document mutations while picking
    expect(sketchById(useDocumentStore.getState().document, sketchId)!.lines).toHaveLength(0);
    expect(useDocumentStore.getState().undoStack.length).toBe(undoBefore);

    // Cancelling leaves zero leftover geometry and zero undo steps
    useSketchStore.getState().cancel();
    expect(sketchById(useDocumentStore.getState().document, sketchId)!.lines).toHaveLength(0);
    expect(useDocumentStore.getState().undoStack.length).toBe(undoBefore);
    expect(useSketchStore.getState().mirrorSolidEdges).toHaveLength(0);
    expect(useSketchStore.getState().mirrorSolidAxis).toBeNull();
  });

  it('commits solid-edge Mirror in one atomic undo step with invisible implicitHost links', () => {
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    const undoBefore = useDocumentStore.getState().undoStack.length;

    const objEdge: PickedSketchSolidEdge = {
      bodyId: 'body-1',
      edgeName: 'edge-obj',
      pts: [[0, 0, 0], [10, 0, 0]],
      geom: { kind: 'line', a: [0, 0], b: [10, 0] },
    };
    const axisEdge: PickedSketchSolidEdge = {
      bodyId: 'body-1',
      edgeName: 'edge-axis',
      pts: [[20, -10, 0], [20, 10, 0]],
      geom: { kind: 'line', a: [20, -10], b: [20, 10] },
    };

    useSketchStore.getState().startMirror();
    useSketchStore.getState().toggleMirrorSolidEdge(objEdge);
    useSketchStore.getState().setMirrorSolidAxis(axisEdge);
    useSketchStore.getState().confirmMirror();

    // Exactly ONE undo step for projecting host edges + mirroring
    expect(useDocumentStore.getState().undoStack.length).toBe(undoBefore + 1);

    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, sketchId)!;
    const implicitLines = sk.lines.filter((l) => l.implicitHost);
    const visibleLines = sk.lines.filter((l) => !l.implicitHost);
    expect(implicitLines).toHaveLength(2);
    expect(visibleLines).toHaveLength(1);
    expect(visibleLines[0]!.construction).toBeFalsy();

    // sketchInk and documentLoops must skip implicitHost curves
    const ink = sketchInk(doc);
    expect(ink).toHaveLength(1);
    expect(ink[0]!.lineId).toBe(visibleLines[0]!.id);
    expect(documentLoops(doc)).toHaveLength(0);

    // One undo removes both the mirrored copy and the implicit host links
    useDocumentStore.getState().undo();
    expect(sketchById(useDocumentStore.getState().document, sketchId)!.lines).toHaveLength(0);
  });

  it('switches Rectangular Pattern to axis1Start when switching to Between Points with a solid edge selected', () => {
    useSketchStore.getState().pickPlane('xy');
    const objEdge: PickedSketchSolidEdge = {
      bodyId: 'body-1',
      edgeName: 'edge-obj',
      pts: [[0, 0, 0], [0, 10, 0]],
      geom: { kind: 'line', a: [0, 0], b: [0, 10] },
    };

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().togglePatternSolidEdge(objEdge);
    useSketchStore.getState().setPatternMode('points');
    expect(useSketchStore.getState().patternPick).toBe('axis1Start');

    useSketchStore.getState().setPatternMode('first');
    expect(useSketchStore.getState().patternPick).toBe('axis1Start');
  });
});
