import { beforeAll, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../../core/commands/store';
import '../../sketch/commands';
import '../../sketch/patternRectTool';
import '../../solid/extrude';
import '../features';
import { useSketchStore } from '../../sketch/store';
import { sketchById } from '../../sketch/model';
import { loopsForProfiles } from '../../solid/extrude';
import { SMLibKernelAdapter } from '../adapter';

describe('extrude with overlapping patterned holes', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  }, 30000);

  it('extrudes a rectangle with 4x4 overlapping patterned circles cleanly without hanging', () => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().cancel();

    // Draw a 40x80 rectangle and a circle of radius 6 inside it, patterned 4x4 Between Points
    // so the 4 circles in each horizontal row overlap each other.
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([40, 80, 0]);
    const sketchId = useSketchStore.getState().sketchId!;

    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([10, 12, 0]);
    useSketchStore.getState().addPoint([16, 12, 0]);

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = sk.circles[0]!.id;

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds([circleId]);
    useSketchStore.getState().setPatternMode('points');
    useSketchStore.getState().setPatternCount1(4);
    useSketchStore.getState().setPatternCount2(4);
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [40, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [0, 80] });
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const doc = useDocumentStore.getState().document;
    const skAfter = sketchById(doc, sketchId)!;
    expect(skAfter.circles).toHaveLength(16);

    const rectLineIds = skAfter.lines.map((l) => l.id);
    const loops = loopsForProfiles(doc, [{ sketch: sketchId, lines: rectLineIds, plane: 'xy', at: [2, 2] }]);
    expect(loops.length).toBeGreaterThan(0);

    const shape = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      loops.map((l) => ({ uv: l.uv, holes: l.holes })),
      { start: 0, end: 20, both: false },
    );
    const vol = adapter.volume(shape);
    const indexed = adapter.index(shape);
    const mesh = adapter.tessellateSolid('body_1', shape, indexed);
    // Expected volume is GREATER than 64000 - 16*pi*36*20 = 27808.85 because the overlapping circle areas are only subtracted once!
    expect(vol).toBeGreaterThan(29000);
    expect(vol).toBeLessThan(40 * 80 * 20);
    expect(mesh.faces.length).toBeGreaterThan(0);
  }, 15000);

  it('extrudes cleanly when 3+ patterned circles overlap across each other in every row', () => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().cancel();

    // Narrow 26x80 rectangle with radius-7 circles patterned 4x4 so 3 circles overlap at once!
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([26, 80, 0]);
    const sketchId = useSketchStore.getState().sketchId!;

    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([9, 12, 0]);
    useSketchStore.getState().addPoint([16, 12, 0]);

    const sk = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = sk.circles[0]!.id;

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds([circleId]);
    useSketchStore.getState().setPatternMode('points');
    useSketchStore.getState().setPatternCount1(4);
    useSketchStore.getState().setPatternCount2(4);
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [26, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [0, 80] });
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const doc = useDocumentStore.getState().document;
    const skAfter = sketchById(doc, sketchId)!;
    expect(skAfter.circles).toHaveLength(16);

    const rectLineIds = skAfter.lines.map((l) => l.id);
    const loops = loopsForProfiles(doc, [{ sketch: sketchId, lines: rectLineIds, plane: 'xy', at: [1, 1] }]);
    expect(loops.length).toBeGreaterThan(0);

    const shape = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      loops.map((l) => ({ uv: l.uv, holes: l.holes })),
      { start: 0, end: 20, both: false },
    );
    const vol = adapter.volume(shape);
    const indexed = adapter.index(shape);
    const mesh = adapter.tessellateSolid('body_1', shape, indexed);
    expect(vol).toBeGreaterThan(5000);
    expect(vol).toBeLessThan(26 * 80 * 20);
    expect(mesh.faces.length).toBeGreaterThan(0);
  }, 15000);

  it('cuts an offset pocket across 16 existing through-holes quickly at -2mm and -20mm without coincident-face errors', () => {
    const frame = { origin: [0, 0, 0] as [number, number, number], x: [1, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    const outer: [number, number][] = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const makeCirclePoly = (cx: number, cy: number, r: number, segs = 32): [number, number][] =>
      Array.from({ length: segs }, (_, i) => {
        const a = (i / segs) * Math.PI * 2;
        return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as [number, number];
      });
    const holePolys: [number, number][][] = [];
    for (let ix = 0; ix < 4; ix += 1) {
      for (let iy = 0; iy < 4; iy += 1) {
        holePolys.push(makeCirclePoly(20 + ix * 20, 20 + iy * 20, 6));
      }
    }
    // Extrude 10mm-thick block with 16 through-holes (z = -10..0).
    const block = adapter.extrudeProfiles(
      frame,
      [{ uv: outer, holes: holePolys }],
      { start: -10, end: 0, both: false },
    );
    const blockVol = adapter.volume(block);

    // Offset pocket on top face (z = 0) enclosing all 16 holes.
    const pocketOuter: [number, number][] = [[8, 8], [92, 8], [92, 92], [8, 92]];
    const t0 = performance.now();
    // 1. Shallow pocket cut (-2 mm): should strip all 16 void holes and cut cleanly & fast.
    const prepped2 = adapter.prepareCutExtrusion(
      block,
      frame,
      [{ uv: pocketOuter, holes: holePolys }],
      { start: -2, end: 0, both: false },
    );
    expect(prepped2.profiles[0]?.holes).toBeUndefined();
    const cutter2 = adapter.extrudeProfiles(prepped2.frame, prepped2.profiles, prepped2.range);
    const cut2 = adapter.cutFlush(block, cutter2);
    const vol2 = adapter.volume(cut2);
    expect(vol2).toBeLessThan(blockVol - 5000);

    // 2. Deep through-cut (-20 mm on a 10 mm block): should also strip all 16 void holes and cut cleanly.
    const prepped20 = adapter.prepareCutExtrusion(
      block,
      frame,
      [{ uv: pocketOuter, holes: holePolys }],
      { start: -20, end: 0, both: false },
    );
    expect(prepped20.profiles[0]?.holes).toBeUndefined();
    const cutter20 = adapter.extrudeProfiles(prepped20.frame, prepped20.profiles, prepped20.range);
    const cut20 = adapter.cutFlush(block, cutter20);
    const vol20 = adapter.volume(cut20);
    // Remaining hollow frame: (100*100 - 84*84) * 10 = 29440 mm^3.
    expect(vol20).toBeCloseTo((100 * 100 - 84 * 84) * 10, 0);
    expect(performance.now() - t0).toBeLessThan(3000);

    // 3. Real solid island inside the pocket (at (50, 50), between the holes!) MUST be preserved!
    const solidIsland = makeCirclePoly(50, 50, 3);
    const preppedIsland = adapter.prepareCutExtrusion(
      block,
      frame,
      [{ uv: pocketOuter, holes: [...holePolys, solidIsland] }],
      { start: -2, end: 0, both: false },
    );
    expect(preppedIsland.profiles[0]?.holes).toHaveLength(1);
  }, 15000);
});
