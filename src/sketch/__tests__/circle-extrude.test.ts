import { beforeEach, describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../commands';
import '../../solid/extrude';
import { useSketchStore } from '../store';
import { useDocumentStore } from '../../core/commands/store';
import { signatureFromOrigin, topoFaceRef } from '../../core/naming/topoRef';
import { documentLoops } from '../loops';
import { SMLibKernelAdapter } from '../../kernel/adapter';
import { regenerateDocument } from '../../kernel/regen';

describe('circle sketching and extruding', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.setState({
      mode: 'idle',
      tool: 'line',
      rectMode: 'corner',
      circleMode: 'center',
      plane: null,
      sketchId: null,
      draft: [],
      cursor: null,
      rawCursor: null,
      snapKind: null,
      lockLength: null,
      lockAngle: null,
      tracked: [],
      guides: [],
    });
  });

  it('direct SMLib Box.cut(Circle.extrude)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const sm = (adapter as any).smlib;
    const b = sm.Box(50, 50, 50);
    const c = sm.Circle(10).on(sm.Plane.XY).extrude(100).translate(0, 0, -25);
    const cut = b.cut(c);
    const faces = [...cut.faces()].map((f: any) => f.geomType);
    expect(faces.filter((t) => t === 'cylinder')).toHaveLength(1);
    expect(faces.filter((t) => t === 'plane')).toHaveLength(6);
    const edges = [...cut.edges()].map((e: any) => e.geomType);
    expect(edges.filter((t) => t === 'circle')).toHaveLength(2);
    expect(edges.filter((t) => t === 'line')).toHaveLength(12);
  });

  it('creates a closed loop from a sketched circle and extrudes into a smooth cylinder with 3 faces', async () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startCircle();

    // Center at (0, 0), radius 15 at (15, 0)
    store.addPoint([0, 0, 0]);
    store.addPoint([15, 0, 0]);

    const doc = useDocumentStore.getState().document;
    const loops = documentLoops(doc);
    expect(loops).toHaveLength(1);
    expect(loops[0].uv.length).toBeGreaterThanOrEqual(48);

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [
          {
            sketch: loops[0].sketchId,
            lines: loops[0].lineIds,
          },
        ],
        distance: '20',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude Circle' },
    });

    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const result = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(result.solids).toHaveLength(1);
    // Exact analytic cylinder volume: pi * r^2 * h = pi * 15^2 * 20 = 4500 * pi ≈ 14137.17
    expect(Math.round(result.solids[0].volume)).toBeCloseTo(14137, -1);
    // Exactly 3 analytic faces: bottom cap (plane), top cap (plane), and smooth cylinder (cylinder)
    expect(result.solids[0].faces).toHaveLength(3);
    const geomTypes = result.solids[0].faces.map((f) => f.geomType).sort();
    expect(geomTypes).toEqual(['cylinder', 'plane', 'plane']);
  });

  it('cuts a circle hole into a box as a smooth cylinder without vertical facet edges', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // 1. Box sketch on XY
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([-25, -25, 0]);
    store.addPoint([25, -25, 0]);
    store.addPoint([25, 25, 0]);
    store.addPoint([-25, 25, 0]);
    store.addPoint([-25, -25, 0]);

    const doc1 = useDocumentStore.getState().document;
    const boxLoops = documentLoops(doc1);
    expect(boxLoops).toHaveLength(1);

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: boxLoops[0].sketchId, lines: boxLoops[0].lineIds }],
        distance: '50',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude Box' },
    });

    const res1 = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res1.solids).toHaveLength(1);

    // 2. Sketch circle on top face
    store.finishSketch();
    store.pickFace([0, 0, 50], [0, 0, 1], [
      [[-25, 25], [25, 25], [25, -25], [-25, -25]]
    ], topoFaceRef(res1.solids[0].bodyId, 'box/xy.cap.end', signatureFromOrigin([0, 0, 50])));
    store.startCircle();
    store.addPoint([0, 0, 50]);
    store.addPoint([10, 0, 50]);

    const doc2 = useDocumentStore.getState().document;
    const allLoops = documentLoops(doc2);
    const circleLoop = allLoops.find((l) => l.sketchId !== boxLoops[0].sketchId && (!l.holes || l.holes.length === 0))!;
    expect(circleLoop).toBeDefined();

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: circleLoop.sketchId, lines: circleLoop.lineIds }],
        distance: '-25',
        span: 'one',
        operation: 'cut',
        body: res1.solids[0].bodyId,
      },
      meta: { source: 'test', label: 'Cut Circle Hole' },
    });

    const res2 = regenerateDocument(useDocumentStore.getState().document, adapter);
    const cutBody = res2.solids[0];
    const types = cutBody.faces.map((f) => f.geomType);
    expect(types.filter((t) => t === 'cylinder').length).toBeGreaterThanOrEqual(1);
    expect(types.filter((t) => t !== 'cylinder' && t !== 'plane')).toHaveLength(0);
  });

  it('cuts a circle drawn via pickFace on a side/front face or overlapping edge', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Box
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.addPoint([-25, -25, 0]);
    store.addPoint([25, -25, 0]);
    store.addPoint([25, 25, 0]);
    store.addPoint([-25, 25, 0]);
    store.addPoint([-25, -25, 0]);

    const doc1 = useDocumentStore.getState().document;
    const boxLoops = documentLoops(doc1);

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: boxLoops[0].sketchId, lines: boxLoops[0].lineIds }],
        distance: '50',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude Box' },
    });

    const res1 = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(res1.solids).toHaveLength(1);

    // Pick front face: normal (0, -1, 0)
    store.finishSketch();
    store.pickFace([0, -25, 25], [0, -1, 0], [
      [[-25, 25], [25, 25], [25, -25], [-25, -25]]
    ], topoFaceRef(res1.solids[0].bodyId, 'box/xy.side.negY', signatureFromOrigin([0, -25, 25])));

    store.startCircle();
    store.addPoint([20, -25, 20]);
    store.addPoint([35, -25, 20]); // r = 15, crosses x = 25 edge!
    const doc2 = useDocumentStore.getState().document;
    const loops2 = documentLoops(doc2);
    const sideCircleLoop = loops2.find(
      (l) =>
        l.lineIds.length === 2 &&
        l.lineIds.some((id) => id.startsWith('cir_')) &&
        Math.min(...l.uv.map((p) => p[0])) < 24.9,
    );
    expect(sideCircleLoop).toBeDefined();

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{
          sketch: sideCircleLoop!.sketchId,
          lines: sideCircleLoop!.lineIds,
          plane: sideCircleLoop!.plane,
          ...(sideCircleLoop!.placement ? { placement: sideCircleLoop!.placement } : {}),
        }],
        distance: '-30',
        span: 'one',
        operation: 'cut',
        body: res1.solids[0].bodyId,
      },
      meta: { source: 'test', label: 'Cut Side Circle' },
    });

    const res2 = regenerateDocument(useDocumentStore.getState().document, adapter);
    const cutBody = res2.solids[0];
    const types = cutBody.faces.map((f) => f.geomType);
    // Overlapping side circle cut must produce analytic cylinder surface(s), NOT dozens of flat facets!
    expect(types.filter((t) => t === 'cylinder').length).toBeGreaterThanOrEqual(1);
    // No faceted polygon faces (should only be cylinder + planar faces of the box)
    expect(types.filter((t) => t !== 'cylinder' && t !== 'plane')).toHaveLength(0);
    // Face count should be normal (box faces minus/plus cut = 9 faces), not dozens of faceted faces
    expect(cutBody.faces.length).toBeLessThanOrEqual(10);
  });
});

