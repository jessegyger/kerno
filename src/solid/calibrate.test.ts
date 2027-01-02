import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import './scale';
import './calibrateTool';
import { useDocumentStore } from '../core/commands/store';
import {
  selectedCanvasOf,
  selectedSvgGroupOf,
  useSelectionStore,
} from '../session/selection';
import { readSketch } from '../sketch/model';
import { sketchTools } from '../sketch/registry';
import {
  computeCalibrationFactor,
  pointInCanvasUv,
  scaleCanvasAroundPoint,
  scaleSvgGroupAroundPoint,
} from './calibrateMath';
import { useCalibrateStore } from './calibrateSession';

describe('Calibrate tool (math, session, commands, selection)', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useCalibrateStore.getState().close();
  });

  it('registers Calibrate in the tool registry under Solid', () => {
    const tool = sketchTools().find((t) => t.id === 'calibrate');
    expect(tool).toBeDefined();
    expect(tool?.label).toBe('Calibrate');
    expect(tool?.section).toBe('Solid');
  });

  it('computes calibration factor and rejects degenerate inputs', () => {
    const res = computeCalibrationFactor([0, 0, 0], [20, 0, 0], 50);
    expect(res).not.toBeNull();
    expect(res!.measuredMm).toBeCloseTo(20, 6);
    expect(res!.factor).toBeCloseTo(2.5, 6);

    expect(computeCalibrationFactor([5, 5, 5], [5, 5, 5], 10)).toBeNull();
    expect(computeCalibrationFactor([0, 0, 0], [10, 0, 0], 0)).toBeNull();
    expect(computeCalibrationFactor([0, 0, 0], [10, 0, 0], -5)).toBeNull();
  });

  it('scales canvas and SVG group around Point 1 without moving the anchor', () => {
    const canvas = { center: [10, 10] as [number, number], widthMm: 20, heightMm: 10 };
    const scaled = scaleCanvasAroundPoint(canvas, [0, 5], 2);
    expect(scaled.widthMm).toBeCloseTo(40, 6);
    expect(scaled.heightMm).toBeCloseTo(20, 6);
    expect(scaled.center[0]).toBeCloseTo(20, 6);
    expect(scaled.center[1]).toBeCloseTo(15, 6);

    const svg = { center: [10, 10] as [number, number], widthMm: 20, heightMm: 10, angleDeg: 30 };
    const scaledSvg = scaleSvgGroupAroundPoint(svg, [10, 10], 0.5);
    expect(scaledSvg.widthMm).toBeCloseTo(10, 6);
    expect(scaledSvg.heightMm).toBeCloseTo(5, 6);
    expect(scaledSvg.center).toEqual([10, 10]);
    expect(scaledSvg.angleDeg).toBe(30);

    expect(pointInCanvasUv([10, 10], { ...canvas, angleDeg: 45 })).toBe(true);
    expect(pointInCanvasUv([50, 50], { ...canvas, angleDeg: 45 })).toBe(false);
  });

  it('tracks canvas and SVG group selection & hover in useSelectionStore', () => {
    const sel = useSelectionStore.getState();
    sel.selectCanvas({ sketchId: 'sk1', canvasId: 'cv1' });
    expect(selectedCanvasOf(useSelectionStore.getState().items)).toEqual({
      sketchId: 'sk1',
      canvasId: 'cv1',
    });

    sel.hoverCanvas({ sketchId: 'sk1', canvasId: 'cv1' });
    expect(useSelectionStore.getState().hoveredCanvas).toEqual({
      sketchId: 'sk1',
      canvasId: 'cv1',
    });

    sel.selectSvgGroup({ sketchId: 'sk1', groupId: 'svg1' }, ['l1', 'l2']);
    expect(selectedCanvasOf(useSelectionStore.getState().items)).toBeNull();
    expect(selectedSvgGroupOf(useSelectionStore.getState().items)).toEqual({
      sketchId: 'sk1',
      groupId: 'svg1',
    });
  });

  it('calibrates a reference image canvas via sketch.updateCanvas and supports undo', () => {
    const { dispatch } = useDocumentStore.getState();
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_img', plane: 'xy' }, meta: { source: 'test' } });
    dispatch({
      type: 'sketch.addCanvas',
      version: 1,
      params: {
        sketch: 'sk_img',
        canvas: {
          id: 'cv_1',
          name: 'Photo.png',
          dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          pixelWidth: 200,
          pixelHeight: 100,
          center: [10, 10],
          widthMm: 40,
          heightMm: 20,
          angleDeg: 0,
          opacity: 0.7,
        },
      },
      meta: { source: 'test' },
    });

    const cal = useCalibrateStore.getState();
    cal.open({ kind: 'canvas', sketchId: 'sk_img', canvasId: 'cv_1', label: 'Photo.png' });
    cal.pickPoint({ world: [0, 0, 0], uv: [0, 0] });
    cal.pickPoint({ world: [20, 0, 0], uv: [20, 0] });
    cal.setDistanceText('60 mm');
    expect(cal.commit()).toBe(true);

    const sk = readSketch(useDocumentStore.getState().document.features[0]!);
    const updated = sk?.canvases?.find((c) => c.id === 'cv_1');
    expect(updated?.widthMm).toBeCloseTo(120, 5);
    expect(updated?.heightMm).toBeCloseTo(60, 5);
    expect(updated?.center[0]).toBeCloseTo(30, 5);
    expect(updated?.center[1]).toBeCloseTo(30, 5);

    useDocumentStore.getState().undo();
    const restored = readSketch(useDocumentStore.getState().document.features[0]!)?.canvases?.find((c) => c.id === 'cv_1');
    expect(restored?.widthMm).toBeCloseTo(40, 5);
  });

  it('calibrates a sketch via sketch.scaleSketch and a body via solid.scale', () => {
    const { dispatch } = useDocumentStore.getState();
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_cal', plane: 'xy' }, meta: { source: 'test' } });
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_cal', plane: 'xy', start: [0, 0], length: '10 mm', angle: '0 deg' },
      meta: { source: 'test' },
    });

    const cal = useCalibrateStore.getState();
    cal.open({ kind: 'sketch', sketchId: 'sk_cal', label: 'Sketch1' });
    cal.pickPoint({ world: [0, 0, 0], uv: [0, 0] });
    cal.pickPoint({ world: [10, 0, 0], uv: [10, 0] });
    cal.setDistanceText('25');
    expect(cal.commit()).toBe(true);

    const sk = readSketch(useDocumentStore.getState().document.features[0]!);
    expect(sk?.lines[0]?.length).toEqual({ expr: '25 mm', unit: 'length' });

    // Body calibration emits solid.scale anchored at Point 1
    cal.open({ kind: 'body', bodyId: 'body_1', label: 'Body1' });
    cal.pickPoint({ world: [1, 2, 3] });
    cal.pickPoint({ world: [11, 2, 3] });
    cal.setDistanceText('30 mm');
    expect(cal.commit()).toBe(true);

    const scaleFeat = useDocumentStore.getState().document.features.find((f) => f.type === 'solid.scale');
    expect(scaleFeat).toBeDefined();
    expect(scaleFeat?.params.bodies).toEqual(['body_1']);
    expect(scaleFeat?.params.anchor).toBe('point');
    expect(scaleFeat?.params.point).toEqual([1, 2, 3]);
    expect(scaleFeat?.params.factor).toEqual({ expr: '3', unit: 'scalar' });
  });
});
