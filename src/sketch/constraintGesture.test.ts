import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { useSelectionStore, type CurveRef } from '../session/selection';
import { runToolPointer, type ToolGestureHost, type ToolPointer } from './gesture';
import { sketchById } from './model';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';
import './constraintTools';
import '../construction/constructionPlaneTools';

const pointer: ToolPointer = {
  clientX: 40,
  clientY: 40,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
};

function host(patch: Partial<ToolGestureHost> = {}): ToolGestureHost {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.set(0, 0, 200);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return {
    raycaster: new THREE.Raycaster(),
    camera,
    pickHeight: 200,
    viewWidth: 200,
    viewHeight: 200,
    arrows: [],
    markArrow: () => {},
    setCursor: () => {},
    cursor: () => '',
    loops: [],
    selectedLoopKeys: [],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: () => {},
    localPoint: () => ({ x: 40, y: 40 }),
    ...patch,
  };
}

describe('constraint and dimension pointer runner', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useSelectionStore.getState().clear();
    useDocumentStore.getState().reset();
  });

  function drawLine() {
    const sketch = useSketchStore.getState();
    sketch.startLine();
    sketch.pickPlane('xy');
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([40, 0, 0]);
    sketch.finishStroke();
    sketch.finishSketch();
    const sketchId = useDocumentStore.getState().document.features.find((feature) => feature.type === 'sketch')!.id;
    const record = sketchById(useDocumentStore.getState().document, sketchId)!;
    const lineId = record.lines[0].id;
    const ent = record.entities[lineId];
    const pointId = ent?.kind === 'line' ? ent.p1 : '';
    return { sketchId, lineId, pointId };
  }

  it('picks a point before a curve for coincident', () => {
    const { sketchId, lineId, pointId } = drawLine();
    useSketchStore.getState().startConstraintTool('coincident');
    const curve: CurveRef = { kind: 'line', sketchId, lineId };
    const claimed = runToolPointer(
      'preemptPointerDown',
      pointer,
      host({
        sketchPointAt: () => ({ sketchId, pointId, uv: [0, 0] }),
        constraintCurveAt: () => ({ item: curve, worldPoints: [] }),
        sketchUvAt: () => [0, 0],
      }),
    );
    expect(claimed).toBe(true);
    expect(useSketchStore.getState().constraintPicks).toEqual([pointId]);
  });

  it('picks the curve and skips the point for parallel', () => {
    const { sketchId, lineId, pointId } = drawLine();
    useSketchStore.getState().startConstraintTool('parallel');
    const curve: CurveRef = { kind: 'line', sketchId, lineId };
    let askedForPoint = false;
    const claimed = runToolPointer(
      'preemptPointerDown',
      pointer,
      host({
        sketchPointAt: () => {
          askedForPoint = true;
          return { sketchId, pointId, uv: [0, 0] };
        },
        constraintCurveAt: () => ({ item: curve, worldPoints: [] }),
        sketchUvAt: () => [0, 0],
      }),
    );
    expect(claimed).toBe(true);
    expect(askedForPoint).toBe(false);
    expect(useSketchStore.getState().constraintPicks).toEqual([lineId]);
  });

  it('moves a dimension preview without taking the pointer', () => {
    const { sketchId, lineId } = drawLine();
    useSelectionStore.getState().clickCurve({ kind: 'line', sketchId, lineId }, false);
    useSketchStore.getState().startConstraintTool('distance');
    const preview = useSketchStore.getState().dimensionPreview;
    expect(preview?.refs).toEqual([lineId]);
    const claimed = runToolPointer(
      'previewPointerMove',
      pointer,
      host({ sketchUvAt: () => [12, 8] }),
    );
    expect(claimed).toBe(false);
    expect(useSketchStore.getState().dimensionPreview?.cursorUv).toEqual([12, 8]);
  });
});
