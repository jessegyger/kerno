import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gcadBridge } from '../core/commands/bridge';
import { useDocumentStore } from '../core/commands/store';
import { globalCommandRegistry } from '../core/commands/registry';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import '../core/commands/coreCommands';
import '../core/commands/queries';
import './commands';
import { lineUv, readSketch, sketchStrokes } from './model';
import { ensureSketchSolver } from './solver';
import { sketchesAtPlayhead } from './visibility';
import { loopsForProfiles } from '../solid/extrude';

describe('sketch commands', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('accepts the same line call a machine would send', () => {
    const { dispatch } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { plane: 'xy' },
      meta: { source: 'test' },
    });
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: {
        sketch: 'Sketch1',
        plane: 'xy',
        start: [0, 0],
        length: '40 mm',
        angle: '90 deg',
      },
      meta: { source: 'test' },
    });
    const doc = useDocumentStore.getState().document;
    expect(doc.features[0].name).toBe('Sketch1');
    expect(doc.features[0].refs.plane).toEqual({ kind: 'datum', id: 'dat_plane_xy' });
    const end = sketchStrokes(doc)[0][1];
    expect(end[0]).toBeCloseTo(0);
    expect(end[1]).toBeCloseTo(40);
    expect(end[2]).toBeCloseTo(0);

    const tool = globalCommandRegistry.exportToolSchemas().find((item) => item.name === 'sketch.addLine');
    expect(tool?.parameters).toMatchObject({
      required: ['sketch', 'plane', 'start', 'length', 'angle'],
    });
  });

  it('refuses a line on a different plane', () => {
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: { plane: 'xy' },
    });
    expect(() =>
      useDocumentStore.getState().dispatch({
        type: 'sketch.addLine',
        version: 1,
        params: { sketch: 'Sketch1', plane: 'xz', start: [0, 0], length: '10 mm', angle: '0 deg' },
      }),
    ).toThrow(/xy plane/);
    expect(useDocumentStore.getState().document.features[0].params).toMatchObject({ lines: [] });
  });

  it('hides a sketch in the view without an undo step', () => {
    const { dispatch, setFeatureVisible } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { plane: 'xy' },
    });
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'Sketch1', plane: 'xy', start: [0, 0], length: '10 mm', angle: '0 deg' },
    });
    const id = useDocumentStore.getState().document.features[0].id;
    const undoSteps = useDocumentStore.getState().undoStack.length;
    setFeatureVisible(id, false);
    expect(sketchStrokes(useDocumentStore.getState().document)).toHaveLength(0);
    expect(useDocumentStore.getState().undoStack).toHaveLength(undoSteps);
    setFeatureVisible(id, true);
    expect(sketchStrokes(useDocumentStore.getState().document)).toHaveLength(1);
    expect(useDocumentStore.getState().document.features[0].visible).toBeUndefined();
  });

  it('moves the playhead without an undo step', () => {
    const { dispatch, movePlayhead } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { plane: 'xy' },
    });
    const steps = useDocumentStore.getState().undoStack.length;
    const modified = useDocumentStore.getState().document.metadata.modified;
    movePlayhead(0);
    expect(useDocumentStore.getState().document.rollbackIndex).toBe(0);
    expect(useDocumentStore.getState().undoStack).toHaveLength(steps);
    expect(useDocumentStore.getState().document.metadata.modified).toBe(modified);
    movePlayhead(null);
    expect(useDocumentStore.getState().document.rollbackIndex).toBeNull();
    expect(useDocumentStore.getState().undoStack).toHaveLength(steps);
  });

  it('generates normal outline lines, supports undo, and regenerates without duplicates after delete or trim', () => {
    const { dispatch, undo } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        plane: 'xy',
        host: { kind: 'topo', body: 'body_main', name: 'side.posZ' },
        outline: [[[0, 0], [10, 0], [10, 8], [0, 8]]],
      },
    });
    const sketchId = useDocumentStore.getState().document.features[0].id;

    // 1. Generate all 4 outline lines
    dispatch({
      type: 'sketch.generateOutlines',
      version: 1,
      params: { sketch: sketchId },
    });
    let sketch = readSketch(useDocumentStore.getState().document.features[0])!;
    expect(sketch.lines).toHaveLength(4);
    expect(sketch.lines.every((l) => !l.construction)).toBe(true);

    // 2. Undo removes all 4 lines cleanly
    undo();
    sketch = readSketch(useDocumentStore.getState().document.features[0])!;
    expect(sketch.lines).toHaveLength(0);

    // 3. Generate again, then re-run immediately -> no duplicates
    dispatch({
      type: 'sketch.generateOutlines',
      version: 1,
      params: { sketch: sketchId },
    });
    dispatch({
      type: 'sketch.generateOutlines',
      version: 1,
      params: { sketch: sketchId },
    });
    sketch = readSketch(useDocumentStore.getState().document.features[0])!;
    expect(sketch.lines).toHaveLength(4);

    // 4. Delete one edge and replace another edge with a trimmed 4 mm segment, then regenerate
    //    Edge 0 is [0,0]->[10,0]; Edge 1 is [10,0]->[10,8]
    const edge0 = sketch.lines[0];
    const edge1 = sketch.lines[1];
    dispatch({
      type: 'sketch.removeLines',
      version: 1,
      params: { sketch: sketchId, lines: [edge0.id, edge1.id] },
    });
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, plane: 'xy', start: [0, 0], length: '4 mm', angle: '0 deg' },
    });
    dispatch({
      type: 'sketch.generateOutlines',
      version: 1,
      params: { sketch: sketchId },
    });
    sketch = readSketch(useDocumentStore.getState().document.features[0])!;
    // 2 untouched + 1 trimmed (4 mm) + 1 recreated edge1 (8 mm) + 1 missing portion of edge0 (6 mm) = 5
    expect(sketch.lines).toHaveLength(5);
    const hasMissing6mm = sketch.lines.some(
      (l) => Math.abs(l.start[0] - 4) < 1e-4 && Math.abs(l.start[1]) < 1e-4,
    );
    expect(hasMissing6mm).toBe(true);
  });

  it('makes a rectangle with driving width and height, not one dimension per edge', () => {
    const { dispatch } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        plane: 'xy',
        name: 'Box',
        outline: [
          [
            [0, 0],
            [10, 0],
            [10, 8],
            [0, 8],
          ],
        ],
        outlineDimensions: [
          { loop: 0, kind: 'horizontalDistance', a: 0, b: 1, expr: '50' },
          { loop: 0, kind: 'verticalDistance', a: 1, b: 2, expr: { expr: '40', unit: 'length' } },
        ],
        outlineConstraints: [
          { loop: 0, kind: 'horizontal', segments: [0] },
          { loop: 0, kind: 'vertical', segments: [1] },
        ],
      },
    });
    const sketch = readSketch(useDocumentStore.getState().document.features[0])!;
    expect(sketch.outline).toHaveLength(0);
    expect(sketch.lines).toHaveLength(4);
    const distances = Object.values(sketch.dimensions).filter((dimension) => dimension.kind === 'distance');
    expect(distances).toHaveLength(2);
    const exprs = distances.map((dimension) => dimension.expr.expr).sort();
    expect(exprs).toEqual(['40', '50']);
    const ctx = { variables: {} };
    const width = lengthMm(sketch.lines[0].length, ctx);
    const height = lengthMm(sketch.lines[1].length, ctx);
    expect(width).toBeCloseTo(50);
    expect(height).toBeCloseTo(40);
    expect(Object.values(sketch.constraints).filter((constraint) => constraint.kind === 'horizontal')).toHaveLength(2);
    expect(Object.values(sketch.constraints).filter((constraint) => constraint.kind === 'vertical')).toHaveLength(2);
    const tool = globalCommandRegistry.exportToolSchemas().find((item) => item.name === 'sketch.create');
    expect(tool?.description).toMatch(/outlineDimensions/);
    expect(tool?.description).toContain('outline [[[0,0],[30,0],[30,40],[0,40]]]');
    expect(tool?.description).toMatch(/width and height/);
  });

  it('creates a rectangle from a flat list of points', () => {
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        plane: 'xy',
        outline: [
          [0, 0],
          [30, 0],
          [30, 40],
          [0, 40],
        ],
      },
    });
    const sketch = readSketch(useDocumentStore.getState().document.features[0])!;
    expect(sketch.outline).toHaveLength(0);
    expect(sketch.lines).toHaveLength(4);
    const distances = Object.values(sketch.dimensions).filter((dimension) => dimension.kind === 'distance' && dimension.driving);
    expect(distances).toHaveLength(2);
    const ctx = { variables: {} };
    expect(lengthMm(distances[0].expr, ctx) + lengthMm(distances[1].expr, ctx)).toBeCloseTo(70);
    expect(Object.values(sketch.constraints).filter((constraint) => constraint.kind === 'coincident').length).toBeGreaterThanOrEqual(4);
    const refused = globalCommandRegistry.dryRun(useDocumentStore.getState().document, {
      type: 'sketch.create',
      version: 1,
      params: {
        plane: 'xy',
        outline: [
          [0, 0],
          [30, 0],
        ],
      },
    });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error).toBe(
        'outline must be a closed loop of [x, y] points, or a list of those loops. Example: [[[0,0],[30,0],[30,40],[0,40]]].',
      );
      expect(refused.error).not.toMatch(/too_small|expected array/);
    }
  });

  it('falls back to lines when the outline is not a rectangle', () => {
    useDocumentStore.getState().dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        plane: 'xy',
        outline: [
          [0, 0],
          [30, 0],
          [10, 20],
        ],
        outlineDimensions: [{ loop: 0, kind: 'distance', a: 0, b: 1, expr: '30' }],
      },
    });
    const sketch = readSketch(useDocumentStore.getState().document.features[0])!;
    expect(sketch.outline).toHaveLength(0);
    expect(sketch.lines).toHaveLength(3);
    const distances = Object.values(sketch.dimensions).filter((dimension) => dimension.kind === 'distance');
    expect(distances).toHaveLength(1);
    expect(distances[0].expr.expr).toBe('30');
    expect(Object.values(sketch.constraints).some((constraint) => constraint.kind === 'horizontal')).toBe(false);
  });

  it('rebuilds the extrude profile when a rectangle dimension changes', () => {
    const { dispatch } = useDocumentStore.getState();
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk',
        plane: 'xy',
        outline: [
          [0, 0],
          [30, 0],
          [30, 40],
          [0, 40],
        ],
      },
    });
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk' }],
        distance: '20',
        span: 'one',
        operation: 'new',
      },
    });
    const made = useDocumentStore.getState().document;
    const extrude = made.features.find((feature) => feature.type === 'solid.extrude');
    expect(extrude?.params.distance).toEqual({ expr: '20', unit: 'length' });
    const sketch = readSketch(made.features.find((feature) => feature.id === 'sk')!)!;
    const distances = Object.values(sketch.dimensions).filter((dimension) => dimension.kind === 'distance');
    expect(distances).toHaveLength(2);
    const width = distances.find((dimension) => lengthMm(dimension.expr, { variables: {} }) === 30);
    expect(width).toBeTruthy();
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: 'sk',
        id: width!.id,
        kind: 'distance',
        refs: width!.refs,
        expr: '60 mm',
        driving: true,
      },
    });
    const after = useDocumentStore.getState().document;
    const solved = readSketch(after.features.find((feature) => feature.id === 'sk')!)!;
    expect(Object.values(solved.dimensions).filter((dimension) => dimension.kind === 'distance')).toHaveLength(2);
    const widthLine = solved.lines.find((line) => line.id === width!.refs[0]);
    expect(lengthMm(widthLine!.length, { variables: {} })).toBeCloseTo(60);
    const loops = loopsForProfiles(after, [{ sketch: 'sk' }]);
    expect(loops).toHaveLength(1);
    const xs = loops[0].uv.map((point) => point[0]);
    const ys = loops[0].uv.map((point) => point[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(60);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(40);
    const still = after.features.find((feature) => feature.type === 'solid.extrude');
    expect(still?.params.distance).toEqual({ expr: '20', unit: 'length' });
  });

  it('opens a hollow box the model sketches on a face as two rectangles', () => {
    const outer = gcadBridge.callCommand({
      type: 'sketch.create',
      params: {
        id: 'sk_outer',
        name: 'Box profile',
        plane: 'xy',
        outline: [[[0, 0], [30, 0], [30, 40], [0, 40]]],
      },
    });
    expect(outer.ok).toBe(true);
    const raised = gcadBridge.callCommand({
      type: 'solid.extrude',
      params: {
        id: 'ex_outer',
        profiles: [{ sketch: 'sk_outer' }],
        distance: '20',
        span: 'one',
        operation: 'new',
      },
    });
    expect(raised.ok).toBe(true);
    const cutSketch = gcadBridge.callCommand({
      type: 'sketch.create',
      params: {
        id: 'sk_cut',
        name: 'Hollow cut',
        plane: 'xy',
        placement: {
          origin: [0, 0, 20],
          x: [1, 0, 0],
          y: [0, 1, 0],
          normal: [0, 0, 1],
        },
        host: { kind: 'topo', body: 'body_main', name: 'side.posZ' },
        outline: [[[3, 3], [27, 3], [27, 37], [3, 37]]],
      },
    });
    expect(cutSketch.ok).toBe(true);
    if (cutSketch.ok) {
      expect(cutSketch.doc.features.find((feature) => feature.id === 'sk_cut')?.params.lines).toHaveLength(4);
    }
    const cut = gcadBridge.callCommand({
      type: 'solid.extrude',
      params: {
        id: 'ex_cut',
        profiles: [{ sketch: 'sk_cut' }],
        distance: '17',
        span: 'one',
        operation: 'cut',
      },
    });
    expect(cut.ok).toBe(true);

    const doc = useDocumentStore.getState().document;
    const listed = sketchesAtPlayhead(doc);
    expect(listed.map((feature) => feature.name)).toEqual(['Box profile', 'Hollow cut']);
    expect(listed.every((feature) => feature.visible === false)).toBe(true);

    const profile = readSketch(listed[0])!;
    expect(profile.outline).toHaveLength(0);
    expect(profile.lines).toHaveLength(4);
    const profileSizes = Object.values(profile.dimensions)
      .filter((dimension) => dimension.kind === 'distance')
      .map((dimension) => lengthMm(dimension.expr, { variables: {} }))
      .sort((a, b) => a - b);
    expect(profileSizes).toEqual([30, 40]);

    const hollow = readSketch(listed[1])!;
    expect(hollow.host).toBeTruthy();
    expect(hollow.outline).toHaveLength(0);
    expect(hollow.lines).toHaveLength(4);
    const hollowSizes = Object.values(hollow.dimensions)
      .filter((dimension) => dimension.kind === 'distance')
      .map((dimension) => lengthMm(dimension.expr, { variables: {} }))
      .sort((a, b) => a - b);
    expect(hollowSizes).toEqual([24, 34]);

    const height = doc.features.find((feature) => feature.id === 'ex_outer');
    expect(height?.params.distance).toEqual({ expr: '20', unit: 'length' });
    const cutLoops = loopsForProfiles(doc, [{ sketch: 'sk_cut' }]);
    expect(cutLoops).toHaveLength(1);
    const cutXs = cutLoops[0].uv.map((point) => point[0]);
    const cutYs = cutLoops[0].uv.map((point) => point[1]);
    expect(Math.max(...cutXs) - Math.min(...cutXs)).toBeCloseTo(24);
    expect(Math.max(...cutYs) - Math.min(...cutYs)).toBeCloseTo(34);
  });

  it('keeps variable expressions on sketch.offset, updates them on param.set, and counts closed loops in sketch.list', () => {
    expect(gcadBridge.callCommand({ type: 'param.set', params: { name: 'wall', expr: '3 mm', unitKind: 'length' } }).ok).toBe(true);
    expect(
      gcadBridge.callCommand({
        type: 'sketch.create',
        params: {
          id: 'sk_box',
          plane: 'xy',
          outline: [
            [-20, -15],
            [20, -15],
            [20, 15],
            [-20, 15],
          ],
        },
      }).ok,
    ).toBe(true);
    const created = readSketch(useDocumentStore.getState().document.features.find((f) => f.id === 'sk_box')!)!;
    const lineIds = created.lines.map((line) => line.id);
    expect(lineIds).toHaveLength(4);

    expect(
      gcadBridge.callCommand({
        type: 'sketch.offset',
        params: {
          sketch: 'sk_box',
          target: { kind: 'curves', ids: lineIds },
          distance: '-wall',
        },
      }).ok,
    ).toBe(true);
    const afterOffset = readSketch(useDocumentStore.getState().document.features.find((f) => f.id === 'sk_box')!)!;
    const offsetDim = Object.values(afterOffset.dimensions).find((dim) => dim.offset);
    expect(offsetDim?.expr).toEqual({ expr: 'wall', unit: 'length' });
    expect(afterOffset.offsets?.[0]?.sense1).toBe(-1);

    // sketch.list reports both closed loops
    const listed = gcadBridge.callQuery<{
      sketches: Array<{ id: string; loops: number; loopLineIds?: string[][] }>;
    }>('sketch.list');
    expect(listed.sketches[0]?.loops).toBe(2);
    expect(listed.sketches[0]?.loopLineIds).toHaveLength(2);

    // Updating wall via param.set rebuilds the offset geometry
    expect(gcadBridge.callCommand({ type: 'param.set', params: { name: 'wall', expr: '5 mm' } }).ok).toBe(true);
    const docAfterUpdate = useDocumentStore.getState().document;
    const afterUpdate = readSketch(docAfterUpdate.features.find((f) => f.id === 'sk_box')!)!;
    const ctx = parameterContext(docAfterUpdate);
    const offsetLines = afterUpdate.lines.filter((line) => line.id.startsWith('ofl_'));
    expect(offsetLines).toHaveLength(4);
    const points = offsetLines.flatMap((line) => {
      const uv = lineUv(line, ctx);
      return [uv.start, uv.end];
    });
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    // 40x30 inset by 5 mm on each side -> 30x20
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(30);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(20);
  });
});