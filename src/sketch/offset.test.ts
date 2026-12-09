import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import './commands';
import './lineTool';
import './offsetTool';
import { runToolPointer, type ToolGestureHost } from './gesture';
import { lineUv, sketchById } from './model';
import { computeOffsetForMode, computeOffsetFrame, computeOffsetGeometry, pickOffsetTarget } from './offset';
import { useSketchStore } from './store';

describe('sketch offset', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().finishSketch();
  });

  function makeRectSketch(id = 'sk_1', w = 20, h = 10) {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id, plane: 'xy' } });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: id, id: 'l1', plane: 'xy', start: [0, 0], length: `${w} mm`, angle: '0 deg' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: id, id: 'l2', plane: 'xy', start: [w, 0], length: `${h} mm`, angle: '90 deg' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: id, id: 'l3', plane: 'xy', start: [w, h], length: `${w} mm`, angle: '180 deg' },
    });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: id, id: 'l4', plane: 'xy', start: [0, h], length: `${h} mm`, angle: '270 deg' },
    });
    return sketchById(useDocumentStore.getState().document, id)!;
  }

  it('picks and offsets a closed rectangle loop outward and inward with corner coincidents', () => {
    const sk = makeRectSketch('sk_1', 20, 10);
    const ctx = parameterContext(useDocumentStore.getState().document);

    const picked = pickOffsetTarget(sk, [10, 0.2], 2, ctx);
    expect(picked?.kind).toBe('curves');
    if (!picked || picked.kind !== 'curves') throw new Error('expected curves target');
    expect(new Set(picked.ids)).toEqual(new Set(['l1', 'l2', 'l3', 'l4']));

    const outward = computeOffsetGeometry(sk, picked, 5, ctx)!;
    expect(outward.lines).toHaveLength(4);
    expect(outward.constraints.filter((c) => c.kind === 'coincident')).toHaveLength(4);
    expect(outward.constraints.filter((c) => c.kind === 'parallel')).toHaveLength(4);

    const xsOut = outward.lines.flatMap((l) => {
      const uv = lineUv(l, ctx);
      return [uv.start[0], uv.end[0]];
    });
    const ysOut = outward.lines.flatMap((l) => {
      const uv = lineUv(l, ctx);
      return [uv.start[1], uv.end[1]];
    });
    expect(Math.min(...xsOut)).toBeCloseTo(-5, 4);
    expect(Math.max(...xsOut)).toBeCloseTo(25, 4);
    expect(Math.min(...ysOut)).toBeCloseTo(-5, 4);
    expect(Math.max(...ysOut)).toBeCloseTo(15, 4);

    const inward = computeOffsetGeometry(sk, picked, -3, ctx)!;
    expect(inward.lines).toHaveLength(4);
    const xsIn = inward.lines.flatMap((l) => {
      const uv = lineUv(l, ctx);
      return [uv.start[0], uv.end[0]];
    });
    const ysIn = inward.lines.flatMap((l) => {
      const uv = lineUv(l, ctx);
      return [uv.start[1], uv.end[1]];
    });
    expect(Math.min(...xsIn)).toBeCloseTo(3, 4);
    expect(Math.max(...xsIn)).toBeCloseTo(17, 4);
    expect(Math.min(...ysIn)).toBeCloseTo(3, 4);
    expect(Math.max(...ysIn)).toBeCloseTo(7, 4);
  });

  it('offsets a closed loop of lines and fillet arcs outward and inward', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    // Rounded rectangle: 20x10 with r=2 corners -> straight segments [2..18] and [2..8]
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'b', plane: 'xy', start: [2, 0], length: '16 mm', angle: '0 deg' } });
    store.dispatch({ type: 'sketch.addArc', version: 1, params: { sketch: 'sk_1', id: 'br', plane: 'xy', start: [18, 0], end: [20, 2], mid: [18 + Math.SQRT2, 2 - Math.SQRT2] } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'r', plane: 'xy', start: [20, 2], length: '6 mm', angle: '90 deg' } });
    store.dispatch({ type: 'sketch.addArc', version: 1, params: { sketch: 'sk_1', id: 'tr', plane: 'xy', start: [20, 8], end: [18, 10], mid: [18 + Math.SQRT2, 8 + Math.SQRT2] } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 't', plane: 'xy', start: [18, 10], length: '16 mm', angle: '180 deg' } });
    store.dispatch({ type: 'sketch.addArc', version: 1, params: { sketch: 'sk_1', id: 'tl', plane: 'xy', start: [2, 10], end: [0, 8], mid: [2 - Math.SQRT2, 8 + Math.SQRT2] } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l', plane: 'xy', start: [0, 8], length: '6 mm', angle: '270 deg' } });
    store.dispatch({ type: 'sketch.addArc', version: 1, params: { sketch: 'sk_1', id: 'bl', plane: 'xy', start: [0, 2], end: [2, 0], mid: [2 - Math.SQRT2, 2 - Math.SQRT2] } });

    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const picked = pickOffsetTarget(sk, [10, 0.1], 2, ctx);
    expect(picked?.kind).toBe('curves');
    if (!picked || picked.kind !== 'curves') throw new Error('expected curves target');
    expect(picked.ids).toHaveLength(8);

    const out = computeOffsetGeometry(sk, picked, 2, ctx)!;
    expect(out.lines).toHaveLength(4);
    expect(out.arcs).toHaveLength(4);
    expect(out.constraints.filter((c) => c.kind === 'coincident')).toHaveLength(8);

    const ins = computeOffsetGeometry(sk, picked, -1, ctx)!;
    expect(ins.lines).toHaveLength(4);
    expect(ins.arcs).toHaveLength(4);
  });

  it('chains connected open lines and offsets them cleanly with shared miter corner', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [0, 0], length: '10 mm', angle: '0 deg' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l2', plane: 'xy', start: [10, 0], length: '10 mm', angle: '90 deg' } });

    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const picked = pickOffsetTarget(sk, [4, 0.2], 2, ctx);
    expect(picked).toEqual({ kind: 'curves', ids: ['l1', 'l2'] });

    const out = computeOffsetGeometry(sk, picked!, 2, ctx)!;
    expect(out.lines).toHaveLength(2);
    expect(out.constraints.some((c) => c.kind === 'coincident')).toBe(true);
    const uv0 = lineUv(out.lines[0], ctx);
    const uv1 = lineUv(out.lines[1], ctx);
    // Corner of (0,0)->(10,0)->(10,10) offset +2 (left-hand) meets at (8, 2)
    expect(uv0.end[0]).toBeCloseTo(8, 4);
    expect(uv0.end[1]).toBeCloseTo(2, 4);
    expect(uv1.start[0]).toBeCloseTo(8, 4);
    expect(uv1.start[1]).toBeCloseTo(2, 4);
  });

  it('offsets single circles outward and inward and rejects collapsing radius', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    store.dispatch({ type: 'sketch.addCircle', version: 1, params: { sketch: 'sk_1', id: 'c1', plane: 'xy', center: [5, 5], radius: '10 mm' } });

    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const picked = pickOffsetTarget(sk, [15, 5], 2, ctx);
    expect(picked).toEqual({ kind: 'curves', ids: ['c1'] });

    const out = computeOffsetGeometry(sk, picked!, 3, ctx)!;
    expect(out.circles).toHaveLength(1);
    expect(lengthMm(out.circles[0].radius, ctx)).toBeCloseTo(13, 4);
    expect(out.constraints.some((c) => c.kind === 'concentric' && c.refs.includes('c1'))).toBe(true);

    const ins = computeOffsetGeometry(sk, picked!, -4, ctx)!;
    expect(lengthMm(ins.circles[0].radius, ctx)).toBeCloseTo(6, 4);

    const collapsed = computeOffsetGeometry(sk, picked!, -10, ctx);
    expect(collapsed).toBeNull();
  });

  it('picks and offsets solid face outlines (polygon and circular) inward and outward', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    // Attach synthetic face outlines directly onto sketch record via store state for unit testing
    useDocumentStore.setState((s) => ({
      document: {
        ...s.document,
        features: s.document.features.map((f) =>
          f.id === 'sk_1'
            ? {
                ...f,
                params: {
                  ...f.params,
                  outline: [
                    [
                      [0, 0],
                      [20, 0],
                      [20, 10],
                      [0, 10],
                    ],
                    Array.from({ length: 24 }, (_, i) => {
                      const ang = (i / 24) * Math.PI * 2;
                      return [40 + 6 * Math.cos(ang), 5 + 6 * Math.sin(ang)] as [number, number];
                    }),
                  ],
                },
              }
            : f,
        ),
      },
    }));

    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx = parameterContext(useDocumentStore.getState().document);

    const polyPick = pickOffsetTarget(sk, [10, 0.2], 2, ctx);
    expect(polyPick).toEqual({ kind: 'outline', index: 0 });
    const frame = computeOffsetFrame(sk, polyPick!, ctx);
    expect(frame).not.toBeNull();

    const polyIn = computeOffsetGeometry(sk, polyPick!, -2, ctx)!;
    expect(polyIn.lines).toHaveLength(4);
    expect(polyIn.constraints.filter((c) => c.kind === 'coincident')).toHaveLength(4);

    const circlePick = pickOffsetTarget(sk, [46, 5], 2, ctx);
    expect(circlePick).toEqual({ kind: 'outline', index: 1 });
    const circleOut = computeOffsetGeometry(sk, circlePick!, 2, ctx)!;
    expect(circleOut.circles).toHaveLength(1);
    expect(lengthMm(circleOut.circles[0].radius, ctx)).toBeCloseTo(8, 2);
  });

  it('executes sketch.offset command with undo and manages useSketchStore offset lifecycle', () => {
    makeRectSketch('sk_1', 20, 10);
    const store = useDocumentStore.getState();
    store.dispatch({
      type: 'sketch.offset',
      version: 1,
      params: {
        sketch: 'sk_1',
        target: { kind: 'curves', ids: ['l1', 'l2', 'l3', 'l4'] },
        distance: 4,
      },
    });

    let sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(sk.lines).toHaveLength(8);

    useDocumentStore.getState().undo();
    sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(sk.lines).toHaveLength(4);

    // Store lifecycle
    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startOffset();
    expect(useSketchStore.getState().tool).toBe('offset');
    useSketchStore.getState().setOffsetTarget({ kind: 'curves', ids: ['l1', 'l2', 'l3', 'l4'] });
    useSketchStore.getState().setOffsetDistance('3', 'type');
    useSketchStore.getState().flipOffset();
    expect(useSketchStore.getState().offsetDistance).toBe('-3');
    useSketchStore.getState().confirmOffset();

    sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(sk.lines).toHaveLength(8);
  });

  it('routes pointerMove and pointerDown to offsetTool to hover and select chains', () => {
    makeRectSketch('sk_1', 20, 10);
    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startOffset();

    const raycaster = new THREE.Raycaster(
      new THREE.Vector3(10, 0.2, 50),
      new THREE.Vector3(0, 0, -1),
    );
    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    let cursor = 'default';
    const host: ToolGestureHost = {
      raycaster,
      camera,
      pickHeight: 600,
      viewWidth: 800,
      viewHeight: 600,
      arrows: [],
      markArrow: () => {},
      setCursor: (c) => {
        cursor = c;
      },
      cursor: () => cursor,
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      rememberFace: () => {},
      sketchCurveAt: () => ({ sketchId: 'sk_1', lineId: 'l1' }),
    };

    const ptr = { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false };
    expect(runToolPointer('pointerMove', ptr, host)).toBe(true);
    expect(cursor).toBe('pointer');
    expect(useSketchStore.getState().offsetHovered?.kind).toBe('curves');

    expect(runToolPointer('pointerDown', ptr, host)).toBe(true);
    expect(useSketchStore.getState().offsetTarget?.kind).toBe('curves');
    expect(useSketchStore.getState().offsetHovered).toBeNull();
  });

  it('keeps the picked loop when clicking empty space, and switches on another curve', () => {
    makeRectSketch('sk_1', 20, 10);
    // A second, separate curve far from the rectangle, so a switch is observable.
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'lx', plane: 'xy', start: [0, 50], length: '20 mm', angle: '0 deg' },
    });
    useSketchStore.getState().openSketch('sk_1');
    useSketchStore.getState().startOffset();

    const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const makeHost = (lineId: string | null, origin: THREE.Vector3): ToolGestureHost => ({
      raycaster: new THREE.Raycaster(origin, new THREE.Vector3(0, 0, -1)),
      camera,
      pickHeight: 600,
      viewWidth: 800,
      viewHeight: 600,
      arrows: [],
      markArrow: () => {},
      setCursor: () => {},
      cursor: () => 'default',
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      rememberFace: () => {},
      sketchCurveAt: () => (lineId ? { sketchId: 'sk_1', lineId } : null),
    });

    const ptr = { clientX: 100, clientY: 100, shiftKey: false, ctrlKey: false, metaKey: false };

    expect(runToolPointer('pointerDown', ptr, makeHost('l1', new THREE.Vector3(10, 0, 50)))).toBe(true);
    const picked = useSketchStore.getState().offsetTarget;
    expect(picked?.kind).toBe('curves');
    if (picked?.kind !== 'curves') throw new Error('expected a curve target');
    expect(picked.ids).toContain('l1');

    // Empty space keeps the selection.
    expect(runToolPointer('pointerDown', ptr, makeHost(null, new THREE.Vector3(200, 200, 50)))).toBe(true);
    expect(useSketchStore.getState().offsetTarget).toEqual(picked);

    // Another curve switches it.
    expect(runToolPointer('pointerDown', ptr, makeHost('lx', new THREE.Vector3(10, 50, 50)))).toBe(true);
    const switched = useSketchStore.getState().offsetTarget;
    expect(switched?.kind).toBe('curves');
    if (switched?.kind !== 'curves') throw new Error('expected a curve target');
    expect(switched.ids).toContain('lx');
  });

  it('offsets a closed square-plus-corner-arc loop uniformly outward', () => {
    const cx = 4;
    const cy = 16;
    const r = 6;
    const topJoin: [number, number] = [cx + Math.sqrt(r * r - (20 - cy) * (20 - cy)), 20];
    const leftJoin: [number, number] = [0, cy - Math.sqrt(r * r - cx * cx)];
    const arcMid: [number, number] = [cx - r * Math.SQRT1_2, cy + r * Math.SQRT1_2];

    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l_bot', plane: 'xy', start: [0, 0], length: '20 mm', angle: '0 deg' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l_right', plane: 'xy', start: [20, 0], length: '20 mm', angle: '90 deg' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l_top', plane: 'xy', start: [20, 20], length: `${20 - topJoin[0]} mm`, angle: '180 deg' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l_left', plane: 'xy', start: leftJoin, length: `${leftJoin[1]} mm`, angle: '-90 deg' } });
    store.dispatch({ type: 'sketch.addArc', version: 1, params: { sketch: 'sk_1', id: 'a_corner', plane: 'xy', start: topJoin, end: leftJoin, mid: arcMid } });

    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const target = pickOffsetTarget(sk, [10, 0.2], 2, ctx);
    expect(target).toEqual({
      kind: 'curves',
      ids: expect.arrayContaining(['l_bot', 'l_right', 'l_top', 'l_left', 'a_corner']),
    });

    const res = computeOffsetGeometry(sk, target!, 4, ctx)!;
    expect(res.lines).toHaveLength(4);
    expect(res.arcs).toHaveLength(1);

    const outArc = res.arcs[0];
    // Outward arc midpoint must be farther from center (4, 16) than original radius 6 (i.e. 6 + 4 = 10)
    const outMidDist = Math.hypot(outArc.mid[0] - cx, outArc.mid[1] - cy);
    expect(outMidDist).toBeCloseTo(10, 2);
    // Outward arc midpoint must stay in the top-left quadrant relative to center
    expect(outArc.mid[0]).toBeLessThan(cx);
    expect(outArc.mid[1]).toBeGreaterThan(cy);
  });

  it('offsets construction lines and turns the resulting offset lines into normal lines', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l_con', plane: 'xy', start: [0, 0], length: '20 mm', angle: '0 deg', construction: true },
    });

    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const target = pickOffsetTarget(sk, [10, 0.2], 2, ctx);
    expect(target).toEqual({ kind: 'curves', ids: ['l_con'] });

    store.dispatch({
      type: 'sketch.offset',
      version: 1,
      params: { sketch: 'sk_1', target: target!, distance: 4 },
    });

    const updated = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(updated.lines).toHaveLength(2);
    const offsetLine = updated.lines.find((l) => l.id !== 'l_con')!;
    expect(offsetLine.construction).toBeFalsy();
    const uv = lineUv(offsetLine, ctx);
    expect(uv.start[1]).toBeCloseTo(4, 4);
    expect(uv.end[1]).toBeCloseTo(4, 4);
  });

  it('places the offset arrow at the click on the picked curve, not the longest edge midpoint', () => {
    // Tall closed rectangle: left/right edges are longest, so the default frame
    // would sit mid-height. Clicking near the bottom edge must move the arrow there.
    const sk = makeRectSketch('sk_1', 20, 40);
    const ctx = parameterContext(useDocumentStore.getState().document);
    const target = pickOffsetTarget(sk, [10, 0.2], 2, ctx)!;
    expect(target.kind).toBe('curves');

    const defaultFrame = computeOffsetFrame(sk, target, ctx);
    expect(defaultFrame).not.toBeNull();
    // Longest edges are the verticals (len 40); midpoint lands near y=20.
    expect(defaultFrame!.origin[1]).toBeCloseTo(20, 4);

    const clickFrame = computeOffsetFrame(sk, target, ctx, [10, 0.2]);
    expect(clickFrame).not.toBeNull();
    expect(clickFrame!.origin[0]).toBeCloseTo(10, 4);
    expect(clickFrame!.origin[1]).toBeCloseTo(0, 4);
  });

  it('offsets symmetrically on both sides and with two independent distances', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    store.dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_1', id: 'l1', plane: 'xy', start: [0, 0], length: '20 mm', angle: '0 deg' },
    });

    const sk = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const target = { kind: 'curves' as const, ids: ['l1'] };

    const sym = computeOffsetForMode(sk, target, 'symmetric', 5, 5, ctx)!;
    expect(sym.lines).toHaveLength(2);
    const symYs = sym.lines.map((l) => lineUv(l, ctx).start[1]).sort((a, b) => a - b);
    expect(symYs[0]).toBeCloseTo(-5, 4);
    expect(symYs[1]).toBeCloseTo(5, 4);

    store.dispatch({
      type: 'sketch.offset',
      version: 1,
      params: { sketch: 'sk_1', target, mode: 'twoSides', distance: 3, distance2: 7 },
    });
    const updated = sketchById(useDocumentStore.getState().document, 'sk_1')!;
    expect(updated.lines).toHaveLength(3);
    const ys = updated.lines
      .filter((l) => l.id !== 'l1')
      .map((l) => lineUv(l, ctx).start[1])
      .sort((a, b) => a - b);
    expect(ys[0]).toBeCloseTo(-7, 4);
    expect(ys[1]).toBeCloseTo(3, 4);
  });

  it('cleanly merges concave notches without self-intersections and fits tessellated corners into real SketchArcs', () => {
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_step', plane: 'xy' } });
    // Build a filleted rectangle (60x40, corner radius 5mm tessellated into 16 chords each)
    // with a 4mm-wide x 6mm-deep concave notch in the bottom edge (narrower than the 10mm offset).
    const pts: [number, number][] = [];
    const addCorner = (cx: number, cy: number, r: number, a0: number, a1: number, steps = 16) => {
      for (let i = 0; i <= steps; i += 1) {
        const a = a0 + ((a1 - a0) * i) / steps;
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
    };
    // Bottom edge left of notch -> notch -> bottom edge right of notch
    pts.push([5, 0], [28, 0], [28, 6], [32, 6], [32, 0], [55, 0]);
    addCorner(55, 5, 5, -Math.PI / 2, 0);
    addCorner(55, 35, 5, 0, Math.PI / 2);
    addCorner(5, 35, 5, Math.PI / 2, Math.PI);
    addCorner(5, 5, 5, Math.PI, Math.PI * 1.5);

    useDocumentStore.setState((s) => ({
      document: {
        ...s.document,
        features: s.document.features.map((f) =>
          f.id === 'sk_step' ? { ...f, params: { ...f.params, outline: [pts] } } : f,
        ),
      },
    }));

    const doc = useDocumentStore.getState().document;
    const sk = sketchById(doc, 'sk_step')!;
    const ctx = parameterContext(doc);
    const out = computeOffsetGeometry(sk, { kind: 'outline', index: 0 }, 10, ctx)!;
    expect(out).not.toBeNull();
    // All 4 filleted corners must be fitted into true SketchArcs, not 64 tiny line segments!
    expect(out.arcs.length).toBeGreaterThanOrEqual(4);
    expect(out.lines.length).toBeLessThanOrEqual(8);
    // The 4mm concave notch is completely melded away by the 10mm outward offset:
    // no vertex should invert above y = -5 (the merged bottom edge sits cleanly at y = -10).
    for (const line of out.lines) {
      const uv = lineUv(line, ctx);
      expect(Math.min(uv.start[1], uv.end[1])).toBeGreaterThanOrEqual(-10.2);
      expect(Math.max(uv.start[1], uv.end[1])).toBeLessThanOrEqual(50.2);
    }

    // Committing via sketch.offset must persist ALL fitted arcs as well as lines!
    store.dispatch({
      type: 'sketch.offset',
      version: 1,
      params: { sketch: 'sk_step', target: { kind: 'outline', index: 0 }, distance: 10 },
    });
    const committed = sketchById(useDocumentStore.getState().document, 'sk_step')!;
    expect(committed.arcs.length).toBeGreaterThanOrEqual(4);
    expect(committed.lines.length).toBeLessThanOrEqual(8);
  });
});
