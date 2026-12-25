import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { useExtrudeStore } from '../solid/session';
import '../solid/extrudeTool';
import { runToolPointer, type ToolGestureHost, type ToolPointer } from './gesture';
import './commands';
import './lineTool';
import { cancelTouchDrawDrag, handleLineContextMenu, sketchPointerDown, sketchPointerMove, sketchPointerUp } from './drawGesture';
import { sketchById } from './model';
import { clearSketchInference } from './snaps';
import { useSketchStore } from './store';

const pointer: ToolPointer = { clientX: 0, clientY: 0, shiftKey: false, ctrlKey: false, metaKey: false };

function host(): ToolGestureHost {
  return {
    raycaster: new THREE.Raycaster(new THREE.Vector3(3, 4, 20), new THREE.Vector3(0, 0, -1)),
    camera: new THREE.PerspectiveCamera(),
    pickHeight: 800,
    viewWidth: 800,
    viewHeight: 800,
    arrows: [],
    markArrow: () => {},
    setCursor: () => {},
    cursor: () => '',
    loops: [],
    selectedLoopKeys: [],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: () => {},
    snapOnPlane: () => ({
      point: new THREE.Vector3(12, 0, 0),
      kind: 'free',
      uv: [12, 0],
      wpp: 1,
      raw: [12, 0],
      showCenter: null,
    }),
    planeSegments: () => [],
    setArcCenter: () => {},
  };
}

describe('sketch drawing on the tool', () => {
  beforeEach(() => {
    useSketchStore.setState({
      mode: 'idle',
      plane: null,
      placement: null,
      showOrigin: false,
      sketchId: null,
      draft: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      tracked: [],
      guides: [],
      tool: 'line',
    });
    useExtrudeStore.setState({ active: false, distance: '4' });
  });

  it('leaves the pointer alone when the sketch is not drawing', () => {
    expect(sketchPointerDown(pointer, host())).toBe(false);
    expect(sketchPointerMove(pointer, host())).toBe(false);
    expect(runToolPointer('pointerDown', pointer, host())).toBe(false);
  });

  it('places a point while drawing, before an open extrude can take the click', () => {
    useSketchStore.setState({ mode: 'draw', plane: 'xy', sketchId: 'sk', draft: [] });
    useExtrudeStore.setState({ active: true, distance: '4' });
    expect(runToolPointer('pointerDown', pointer, host())).toBe(true);
    expect(useSketchStore.getState().draft).toEqual([[12, 0, 0]]);
    expect(useExtrudeStore.getState().distance).toBe('4');
  });

  it('keeps a plane-picking click even when the pointer misses', () => {
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: false });
    expect(sketchPointerDown(pointer, host())).toBe(true);
    expect(sketchPointerMove(pointer, host())).toBe(true);
    expect(useSketchStore.getState().mode).toBe('pick-plane');
  });

  it('highlights planar solid faces on hover in pick-plane mode and clears on miss', () => {
    useSketchStore.setState({ mode: 'pick-plane', showOrigin: false, tool: 'line' });
    const h = host();
    const hovered: (string | null)[] = [];
    let cursor = '';
    h.hoverFace = (faceKey) => hovered.push(faceKey);
    h.setCursor = (next) => {
      cursor = next;
    };
    h.cursor = () => cursor;

    const faceMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 20),
      new THREE.MeshBasicMaterial(),
    );
    faceMesh.userData = { bodyId: 'body_1', faceName: 'top', pickToken: 'tok_top', geomType: 'plane' };
    faceMesh.updateMatrixWorld();
    h.solidGroup.add(faceMesh);

    // Ray at (3, 4, 20) -> -Z hits the 20x20 plane at origin
    expect(sketchPointerMove(pointer, h)).toBe(true);
    expect(hovered.at(-1)).toBe('tok_top');
    expect(cursor).toBe('pointer');

    // Ray misses the face
    h.raycaster.ray.origin.set(500, 500, 20);
    expect(sketchPointerMove(pointer, h)).toBe(true);
    expect(hovered.at(-1)).toBeNull();
    expect(cursor).toBe('');
  });

  it('picks an existing sketch (ignoring solid faces) when a pattern tool starts idle', async () => {
    await import('../core/commands/coreCommands');
    await import('./commands');
    await import('./patternRectTool');
    const { useDocumentStore } = await import('../core/commands/store');
    const { useSelectionStore } = await import('../session/selection');
    useDocumentStore.getState().reset();
    useSelectionStore.getState().clear();
    useSketchStore.getState().finishSketch();

    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().finishSketch();

    const docBefore = useDocumentStore.getState().document.features.length;
    useSketchStore.getState().startPatternRect();
    expect(useSketchStore.getState().mode).toBe('pick-sketch');
    expect(useSketchStore.getState().tool).toBe('patternRect');

    // Hovering/clicking a solid face must NOT create a new empty sketch.
    const h = host();
    const faceMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 20),
      new THREE.MeshBasicMaterial(),
    );
    faceMesh.userData = { bodyId: 'body_1', faceName: 'top', pickToken: 'tok_top', geomType: 'plane' };
    faceMesh.updateMatrixWorld();
    h.solidGroup.add(faceMesh);
    expect(sketchPointerMove(pointer, h)).toBe(true);
    expect(sketchPointerDown(pointer, h)).toBe(true);
    expect(useSketchStore.getState().mode).toBe('pick-sketch');
    expect(useDocumentStore.getState().document.features.length).toBe(docBefore);

    // Clicking a curve belonging to the existing sketch opens it directly into patternRect.
    h.sketchCurveAt = () => ({ sketchId, lineId: 'l_1' });
    expect(sketchPointerDown(pointer, h)).toBe(true);
    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().tool).toBe('patternRect');
    expect(useSketchStore.getState().sketchId).toBe(sketchId);
  });
});

describe('shift skips sketch snaps', () => {
  const tools = ['line', 'rectangle', 'circle', 'arc', 'ellipse', 'spline', 'polygon'] as const;

  function snappingHost() {
    const centers: (THREE.Vector3 | null)[] = [];
    let snapCalls = 0;
    const h = host();
    h.setArcCenter = (center) => {
      centers.push(center);
    };
    h.snapOnPlane = () => {
      snapCalls += 1;
      return {
        point: new THREE.Vector3(12, 0, 0),
        kind: 'endpoint',
        uv: [12, 0],
        wpp: 1,
        raw: [3, 4],
        showCenter: new THREE.Vector3(9, 9, 0),
        targets: [{ kind: 'line', a: [0, 0, 0], b: [12, 0, 0] }],
      };
    };
    return {
      host: h,
      centers,
      snaps: () => snapCalls,
    };
  }

  beforeEach(() => {
    useSketchStore.setState({
      mode: 'draw',
      plane: 'xy',
      placement: null,
      showOrigin: false,
      sketchId: 'sk',
      draft: [],
      draftSnaps: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      tracked: [],
      guides: [[[0, 0, 0], [10, 0, 0]]],
      snapTargets: [{ kind: 'line', a: [0, 0, 0], b: [12, 0, 0] }],
      tool: 'line',
      lockLength: null,
      lockAngle: null,
    });
  });

  it('places the pointer point for every drawing tool while Shift is held', () => {
    for (const tool of tools) {
      const snap = snappingHost();
      useSketchStore.setState({
        tool,
        draft: [],
        draftSnaps: [],
        cursor: null,
        snapKind: 'endpoint',
        guides: [[[0, 0, 0], [10, 0, 0]]],
      });
      expect(sketchPointerDown({ ...pointer, shiftKey: true, metaKey: true }, snap.host)).toBe(true);
      expect(useSketchStore.getState().draft).toEqual([[3, 4, 0]]);
      expect(useSketchStore.getState().snapKind).toBe('free');
      expect(useSketchStore.getState().draftSnaps).toEqual(['free']);
      expect(useSketchStore.getState().guides).toEqual([]);
      expect(snap.snaps()).toBe(0);
      expect(snap.centers.at(-1)).toBeNull();
    }
  });

  it('keeps the magnet when Shift is up, including Command and Ctrl', () => {
    for (const extra of [
      {},
      { metaKey: true },
      { ctrlKey: true },
    ] as const) {
      const snap = snappingHost();
      useSketchStore.setState({ draft: [], draftSnaps: [], cursor: null, snapKind: null, tool: 'line' });
      expect(sketchPointerDown({ ...pointer, shiftKey: false, ...extra }, snap.host)).toBe(true);
      expect(useSketchStore.getState().draft).toEqual([[12, 0, 0]]);
      expect(useSketchStore.getState().snapKind).toBe('endpoint');
      expect(snap.snaps()).toBe(1);
      expect(snap.centers.at(-1)?.toArray()).toEqual([9, 9, 0]);
    }
  });

  it('drops the preview magnet while Shift is held and puts it back on release', () => {
    type ShiftListener = (event: {
      key?: string;
      repeat?: boolean;
      shiftKey?: boolean;
      target?: EventTarget | null;
    }) => void;
    const listeners: Record<string, ShiftListener> = {};
    const globalWindow = globalThis as unknown as { window?: unknown };
    const previous = globalWindow.window;
    globalWindow.window = {
      addEventListener(type: string, fn: ShiftListener) {
        listeners[type] = fn;
      },
    };
    try {
      const snap = snappingHost();
      useSketchStore.setState({ draft: [[0, 0, 0]], tool: 'circle' });
      expect(sketchPointerMove(pointer, snap.host)).toBe(true);
      expect(useSketchStore.getState().cursor).toEqual([12, 0, 0]);
      expect(useSketchStore.getState().snapKind).toBe('endpoint');

      listeners.keydown({ key: 'Shift', target: null });
      expect(useSketchStore.getState().cursor).toEqual([3, 4, 0]);
      expect(useSketchStore.getState().snapKind).toBe('free');
      expect(useSketchStore.getState().guides).toEqual([]);
      expect(useSketchStore.getState().snapTargets).toEqual([]);

      listeners.keyup({ key: 'Shift', shiftKey: false });
      expect(useSketchStore.getState().cursor).toEqual([12, 0, 0]);
      expect(useSketchStore.getState().snapKind).toBe('endpoint');

      listeners.keydown({ key: 'Shift', target: { tagName: 'INPUT' } as unknown as EventTarget });
      expect(useSketchStore.getState().cursor).toEqual([12, 0, 0]);
      expect(useSketchStore.getState().snapKind).toBe('endpoint');

      listeners.keydown({ key: 'Shift', target: null });
      listeners.blur({});
      expect(useSketchStore.getState().cursor).toEqual([12, 0, 0]);
      expect(useSketchStore.getState().snapKind).toBe('endpoint');
    } finally {
      if (previous === undefined) delete globalWindow.window;
      else globalWindow.window = previous;
    }
  });
});

describe('line tool circle-center guide', () => {
  beforeEach(() => {
    clearSketchInference();
    useSketchStore.setState({
      mode: 'draw',
      plane: 'xy',
      placement: null,
      sketchId: 'sk',
      draft: [],
      cursor: null,
      snapKind: null,
      tracked: [],
      guides: [],
      tool: 'line',
    });
  });

  function movingHost(raw: [number, number], uv: [number, number]) {
    const base = host();
    return {
      ...base,
      raycaster: new THREE.Raycaster(new THREE.Vector3(raw[0], raw[1], 20), new THREE.Vector3(0, 0, -1)),
      snapOnPlane: () => ({
        point: new THREE.Vector3(uv[0], uv[1], 0),
        kind: 'free' as const,
        uv,
        wpp: 0.2,
        raw,
        showCenter: null,
      }),
      planeCircleCenters: () => [{ at: [40, 30] as [number, number], radius: 15 }],
    };
  }

  it('arms the center on the same hover as any other guide and draws it on a cardinal drag', () => {
    const now = vi.spyOn(performance, 'now');
    try {
      now.mockReturnValue(1_000);
      sketchPointerMove(pointer, movingHost([40.1, 30.05], [40, 30]));
      expect(useSketchStore.getState().tracked).toHaveLength(0);

      now.mockReturnValue(1_200);
      sketchPointerMove(pointer, movingHost([40.12, 30.04], [40, 30]));
      expect(useSketchStore.getState().tracked).toHaveLength(0);

      now.mockReturnValue(1_400);
      sketchPointerMove(pointer, movingHost([40.1, 30.08], [40, 30]));
      expect(useSketchStore.getState().tracked).toHaveLength(1);

      now.mockReturnValue(1_600);
      sketchPointerMove(pointer, movingHost([40.2, 50], [40.2, 50]));
      const tracked = useSketchStore.getState().tracked;
      expect(tracked).toHaveLength(1);
      expect(tracked[0].circleRadius).toBe(15);
      const guides = useSketchStore.getState().guides;
      expect(guides).toHaveLength(1);
      expect(guides[0][0][0]).toBeCloseTo(40, 5);
      expect(guides[0][0][1]).toBeCloseTo(30, 5);
      expect(guides[0][1][1]).toBeCloseTo(50, 5);
    } finally {
      now.mockRestore();
      clearSketchInference();
    }
  });

  it('does not arm a circle center from another tool', () => {
    const now = vi.spyOn(performance, 'now');
    try {
      useSketchStore.setState({ tool: 'rectangle' });
      now.mockReturnValue(1_000);
      sketchPointerMove(pointer, movingHost([40.1, 30.05], [40, 30]));
      now.mockReturnValue(1_400);
      sketchPointerMove(pointer, movingHost([40.1, 30.05], [40, 30]));
      expect(useSketchStore.getState().tracked).toHaveLength(0);
    } finally {
      now.mockRestore();
      clearSketchInference();
    }
  });
});

describe('line tool click-hold tangent', () => {
  const circle = { at: [0, 0] as [number, number], radius: 10 };

  beforeEach(() => {
    useDocumentStore.getState().reset();
    clearSketchInference();
    sketchPointerUp(pointer, host());
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().startLine();
  });

  function samplingHost() {
    let sample: { uv: [number, number]; kind: 'onCurve' | 'center' | 'free' } = {
      uv: [10, 0],
      kind: 'onCurve',
    };
    const h = host();
    h.snapOnPlane = () => ({
      point: new THREE.Vector3(sample.uv[0], sample.uv[1], 0),
      kind: sample.kind,
      uv: sample.uv,
      wpp: 0.2,
      raw: sample.uv,
      showCenter: null,
    });
    h.planeCircleCenters = () => [circle];
    return {
      host: h,
      set(uv: [number, number], kind: 'onCurve' | 'center' | 'free') {
        sample = { uv, kind };
      },
    };
  }

  it('places a click on the circle when the pointer never moves', () => {
    const snap = samplingHost();
    expect(sketchPointerDown(pointer, snap.host)).toBe(true);
    expect(useSketchStore.getState().draft).toHaveLength(0);
    sketchPointerUp(pointer, snap.host);
    expect(useSketchStore.getState().draft).toHaveLength(1);
    expect(useSketchStore.getState().draft[0][0]).toBeCloseTo(10, 4);
    expect(useSketchStore.getState().draft[0][1]).toBeCloseTo(0, 4);
    const sketch = sketchById(useDocumentStore.getState().document, useSketchStore.getState().sketchId!)!;
    expect(sketch.lines).toHaveLength(0);
  });

  it('keeps the line tangent to the circle while the button is down, and commits it on release', () => {
    const snap = samplingHost();
    sketchPointerDown({ ...pointer, pointerId: 3 }, snap.host);
    snap.set([10, 40], 'free');
    sketchPointerMove({ ...pointer, clientY: 40, buttons: 1, pointerId: 3 }, snap.host);
    const live = useSketchStore.getState();
    expect(live.draft).toHaveLength(1);
    expect(live.draft[0][0]).toBeCloseTo(10, 3);
    expect(live.draft[0][1]).toBeCloseTo(0, 3);
    expect(live.cursor?.[0]).toBeCloseTo(10, 3);
    expect(live.cursor?.[1]).toBeCloseTo(40, 3);
    const dx = live.cursor![0] - live.draft[0][0];
    const dy = live.cursor![1] - live.draft[0][1];
    const len = Math.hypot(dx, dy);
    const rx = live.draft[0][0] / 10;
    const ry = live.draft[0][1] / 10;
    expect(Math.abs((dx / len) * rx + (dy / len) * ry)).toBeLessThan(1e-4);

    runToolPointer('pointerUp', { ...pointer, pointerId: 3 }, snap.host);
    const sketch = sketchById(useDocumentStore.getState().document, useSketchStore.getState().sketchId!)!;
    expect(sketch.lines).toHaveLength(1);
    expect(Object.values(sketch.constraints).some((constraint) => constraint.kind === 'tangent')).toBe(true);
    const line = sketch.lines[0];
    const a = sketch.solved[`${line.id}_p1`];
    const b = sketch.solved[`${line.id}_p2`];
    const adx = b[0] - a[0];
    const ady = b[1] - a[1];
    const alen = Math.hypot(adx, ady);
    const arx = a[0] / 10;
    const ary = a[1] / 10;
    expect(Math.abs((adx / alen) * arx + (ady / alen) * ary)).toBeLessThan(1e-3);
  });

  it('does not enter tangent mode from the center', () => {
    const snap = samplingHost();
    snap.set([0, 0], 'center');
    sketchPointerDown(pointer, snap.host);
    expect(useSketchStore.getState().draft).toHaveLength(1);
    sketchPointerUp(pointer, snap.host);
    expect(useSketchStore.getState().draft).toHaveLength(1);
  });

  it('ends a line already started on the tangent point of the circle', () => {
    const snap = samplingHost();
    snap.set([40, 0], 'free');
    sketchPointerDown(pointer, snap.host);
    expect(useSketchStore.getState().draft).toHaveLength(1);
    snap.set([10, 0], 'onCurve');
    sketchPointerDown({ ...pointer, clientY: 4 }, snap.host);
    expect(useSketchStore.getState().draft).toHaveLength(1);
    snap.set([0, 30], 'free');
    sketchPointerMove({ ...pointer, clientY: 40, buttons: 1 }, snap.host);
    const cursor = useSketchStore.getState().cursor!;
    expect(Math.hypot(cursor[0], cursor[1])).toBeCloseTo(10, 3);
    expect(cursor[1]).toBeGreaterThan(0);
    sketchPointerUp({ ...pointer, clientY: 40 }, snap.host);
    const sketch = sketchById(useDocumentStore.getState().document, useSketchStore.getState().sketchId!)!;
    expect(sketch.lines).toHaveLength(1);
    expect(Object.values(sketch.constraints).some((constraint) => constraint.kind === 'tangent')).toBe(true);
  });

  it('a right-click drops the tangent preview and does not commit it', () => {
    const snap = samplingHost();
    sketchPointerDown({ ...pointer, pointerId: 3 }, snap.host);
    snap.set([10, 40], 'free');
    sketchPointerMove({ ...pointer, clientY: 40, buttons: 1, pointerId: 3 }, snap.host);
    expect(useSketchStore.getState().draft).toHaveLength(1);
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    expect(
      handleLineContextMenu({ button: 2, ctrlKey: false, preventDefault, stopPropagation }, false),
    ).toBe(true);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(useSketchStore.getState().draft).toHaveLength(0);
    sketchPointerUp({ ...pointer, pointerId: 3 }, snap.host);
    const sketch = sketchById(useDocumentStore.getState().document, useSketchStore.getState().sketchId!)!;
    expect(sketch.lines).toHaveLength(0);
  });
});

describe('line tool right-click breaks the chain', () => {
  beforeEach(async () => {
    await Promise.resolve();
    useDocumentStore.getState().reset();
    clearSketchInference();
    sketchPointerUp(pointer, host());
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().startLine();
  });

  function menu(button = 2, ctrlKey = false) {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const taken = handleLineContextMenu({ button, ctrlKey, preventDefault, stopPropagation }, false);
    return { taken, preventDefault, stopPropagation };
  }

  it('ends the open chain so the next line starts fresh, and keeps the menu closed', () => {
    const sketch = useSketchStore.getState();
    sketch.addPoint([0, 0, 0]);
    sketch.addPoint([10, 0, 0]);
    const id = useSketchStore.getState().sketchId!;
    expect(useSketchStore.getState().draft).toHaveLength(2);
    const click = menu();
    expect(click.taken).toBe(true);
    expect(click.preventDefault).toHaveBeenCalledOnce();
    expect(click.stopPropagation).toHaveBeenCalledOnce();
    expect(useSketchStore.getState().mode).toBe('draw');
    expect(useSketchStore.getState().tool).toBe('line');
    expect(useSketchStore.getState().draft).toEqual([]);
    expect(sketchById(useDocumentStore.getState().document, id)?.lines).toHaveLength(1);

    useSketchStore.getState().addPoint([30, 5, 0]);
    expect(useSketchStore.getState().draft).toEqual([[30, 5, 0]]);
    expect(sketchById(useDocumentStore.getState().document, id)?.lines).toHaveLength(1);
  });

  it('treats a Mac two-finger click as that same right-click', async () => {
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([4, 2, 0]);
    const finger = menu(0, false);
    expect(finger.taken).toBe(true);
    expect(finger.preventDefault).toHaveBeenCalledOnce();
    expect(useSketchStore.getState().draft).toEqual([]);
    // The capture listener and the menu handler both see one gesture.
    const again = menu(0, false);
    expect(again.taken).toBe(true);
    expect(again.preventDefault).toHaveBeenCalledOnce();
    await Promise.resolve();
    const idle = menu(2, false);
    expect(idle.taken).toBe(false);
    expect(idle.preventDefault).not.toHaveBeenCalled();

    useSketchStore.getState().addPoint([8, 1, 0]);
    const next = menu(0, false);
    expect(next.taken).toBe(true);
    expect(useSketchStore.getState().draft).toEqual([]);
  });

  it('leaves a ctrl-click, a right-drag, an idle line tool, and other tools alone', () => {
    useSketchStore.getState().addPoint([0, 0, 0]);
    expect(menu(0, true).taken).toBe(false);
    expect(useSketchStore.getState().draft).toHaveLength(1);
    expect(handleLineContextMenu({ button: 2, ctrlKey: false }, true)).toBe(false);
    expect(useSketchStore.getState().draft).toHaveLength(1);

    useSketchStore.getState().finishStroke();
    expect(menu().taken).toBe(false);

    useSketchStore.getState().startRectangle();
    useSketchStore.getState().addPoint([0, 0, 0]);
    expect(menu().taken).toBe(false);
    expect(useSketchStore.getState().draft).toHaveLength(1);
  });

  it('commits a circle on touch drag-and-lift while still supporting tap-then-tap', () => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().startCircle();
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    const makeHostAt = (x: number, y: number): ToolGestureHost => ({
      ...host(),
      raycaster: new THREE.Raycaster(new THREE.Vector3(x, y, 20), new THREE.Vector3(0, 0, -1)),
      snapOnPlane: () => ({
        point: new THREE.Vector3(x, y, 0),
        kind: 'free',
        uv: [x, y],
        wpp: 1,
        raw: [x, y],
        showCenter: null,
      }),
    });

    // 1. Touch & drag: press at (0, 0) defers start until drag >= 14px, then commits circle on lift
    sketchPointerDown(
      { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 1 },
      makeHostAt(0, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(0);
    sketchPointerMove(
      { clientX: 180, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 1 },
      makeHostAt(10, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(1);
    sketchPointerUp(
      { clientX: 180, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 1 },
      makeHostAt(10, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(0);
    expect(sketchById(useDocumentStore.getState().document, sketchId)?.circles).toHaveLength(1);

    // 2. Tap -> Tap: quick tap at (30, 0) places start on lift, then second tap at (45, 0) commits circle #2
    sketchPointerDown(
      { clientX: 200, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 2 },
      makeHostAt(30, 0),
    );
    sketchPointerUp(
      { clientX: 202, clientY: 101, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 2 },
      makeHostAt(30, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(1);
    expect(sketchById(useDocumentStore.getState().document, sketchId)?.circles).toHaveLength(1);

    sketchPointerDown(
      { clientX: 280, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 3 },
      makeHostAt(45, 0),
    );
    sketchPointerUp(
      { clientX: 280, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 3 },
      makeHostAt(45, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(0);
    expect(sketchById(useDocumentStore.getState().document, sketchId)?.circles).toHaveLength(2);
  });

  it('does not start or leave a stray circle when a 2nd finger lands for pan/zoom', () => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().startCircle();
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    const makeHostAt = (x: number, y: number): ToolGestureHost => ({
      ...host(),
      raycaster: new THREE.Raycaster(new THREE.Vector3(x, y, 20), new THREE.Vector3(0, 0, -1)),
      snapOnPlane: () => ({
        point: new THREE.Vector3(x, y, 0),
        kind: 'free',
        uv: [x, y],
        wpp: 1,
        raw: [x, y],
        showCenter: null,
      }),
    });

    // Case A: finger 1 lands, then finger 2 lands 20ms later (before moving 14px) -> cancelTouchDrawDrag()
    sketchPointerDown(
      { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 10 },
      makeHostAt(0, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(0);
    cancelTouchDrawDrag();
    sketchPointerUp(
      { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 10 },
      makeHostAt(0, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(0);
    expect(sketchById(useDocumentStore.getState().document, sketchId)?.circles).toHaveLength(0);

    // Case B: finger 1 slides past 14px right before finger 2 lands -> cancelTouchDrawDrag() rolls back the draft
    sketchPointerDown(
      { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 11 },
      makeHostAt(0, 0),
    );
    sketchPointerMove(
      { clientX: 130, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 11 },
      makeHostAt(5, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(1);
    cancelTouchDrawDrag();
    expect(useSketchStore.getState().draft).toHaveLength(0);
    sketchPointerUp(
      { clientX: 130, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 11 },
      makeHostAt(5, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(0);
    expect(sketchById(useDocumentStore.getState().document, sketchId)?.circles).toHaveLength(0);
  });

  it('lets finger touch drag a 3-point arc bulge live before committing on lift', () => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().startArc();
    useSketchStore.getState().pickPlane('xy');
    const sketchId = useSketchStore.getState().sketchId!;

    const makeHostAt = (x: number, y: number): ToolGestureHost => ({
      ...host(),
      raycaster: new THREE.Raycaster(new THREE.Vector3(x, y, 20), new THREE.Vector3(0, 0, -1)),
      snapOnPlane: () => ({
        point: new THREE.Vector3(x, y, 0),
        kind: 'free',
        uv: [x, y],
        wpp: 1,
        raw: [x, y],
        showCenter: null,
      }),
    });

    // Drag chord from (0, 0) to (20, 0), lift -> sets P1 and P2 (arc still open for bulge!)
    sketchPointerDown(
      { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 1 },
      makeHostAt(0, 0),
    );
    sketchPointerMove(
      { clientX: 200, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 1 },
      makeHostAt(20, 0),
    );
    sketchPointerUp(
      { clientX: 200, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 1 },
      makeHostAt(20, 0),
    );
    expect(useSketchStore.getState().draft).toHaveLength(2);
    expect(sketchById(useDocumentStore.getState().document, sketchId)?.arcs).toHaveLength(0);

    // Touch down and drag to shape the arc bulge — MUST NOT end early on touchdown!
    sketchPointerDown(
      { clientX: 150, clientY: 110, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 2 },
      makeHostAt(10, 2),
    );
    expect(useSketchStore.getState().draft).toHaveLength(2);
    expect(sketchById(useDocumentStore.getState().document, sketchId)?.arcs).toHaveLength(0);

    sketchPointerMove(
      { clientX: 150, clientY: 160, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 2 },
      makeHostAt(10, 8),
    );
    expect(useSketchStore.getState().draft).toHaveLength(2);
    expect(useSketchStore.getState().cursor).toEqual([10, 8, 0]);

    // Lift finger -> commits arc cleanly at dragged bulge (10, 8)
    sketchPointerUp(
      { clientX: 150, clientY: 160, shiftKey: false, ctrlKey: false, metaKey: false, pointerType: 'touch', pointerId: 2 },
      makeHostAt(10, 8),
    );
    expect(useSketchStore.getState().draft).toHaveLength(0);
    expect(sketchById(useDocumentStore.getState().document, sketchId)?.arcs).toHaveLength(1);
  });
});
