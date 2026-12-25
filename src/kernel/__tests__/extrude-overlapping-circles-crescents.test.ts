import { beforeAll, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../../core/commands/store';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../solid/extrude';
import '../features';
import { createNewDocument } from '../../core/document/types';
import { useSketchStore } from '../../sketch/store';
import { documentLoops, outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

function polyArea(uv: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < uv.length; i++) {
    const p = uv[i]!;
    const q = uv[(i + 1) % uv.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(a) * 0.5;
}

describe('extrude point-touching multi-profile regions', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  }, 30000);

  it('keeps the unselected middle lens hollow when extruding only the two outer crescents of overlapping circles', () => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().cancel();

    // Two overlapping circles of radius 20 centered at (0, 17) and (0, -17):
    // 3 planar regions: top crescent, bottom crescent, and middle lens.
    useSketchStore.getState().startCircle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 17, 0]);
    useSketchStore.getState().addPoint([20, 17, 0]);
    const sketchId = useSketchStore.getState().sketchId!;

    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([0, -17, 0]);
    useSketchStore.getState().addPoint([20, -17, 0]);

    const docBefore = useDocumentStore.getState().document;
    const allLoops = documentLoops(docBefore, true);
    const sorted = [...allLoops].sort((a, b) => polyArea(b.uv) - polyArea(a.uv));
    expect(sorted.length).toBe(3);

    const crescentA = sorted[0]!;
    const crescentB = sorted[1]!;
    const lens = sorted[2]!;
    const depth = 50;

    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [
          { sketch: sketchId, lines: crescentA.lineIds, plane: 'xy', at: [0, 20] },
          { sketch: sketchId, lines: crescentB.lineIds, plane: 'xy', at: [0, -20] },
        ],
        distance: String(depth),
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude' },
    });

    const doc = useDocumentStore.getState().document;
    const result = regenerateDocument(doc, adapter);
    expect(result.features.map((f) => f.statusMessage ?? f.status)).toEqual(['ok', 'ok']);
    // Two point-touching crescents split cleanly into two valid manifold bodies.
    expect(result.solids).toHaveLength(2);

    const expectedCrescentsVol = (polyArea(crescentA.uv) + polyArea(crescentB.uv)) * depth;
    const filledUnionVol = (polyArea(crescentA.uv) + polyArea(crescentB.uv) + polyArea(lens.uv)) * depth;
    const totalVol = result.solids.reduce((sum, s) => sum + s.volume, 0);

    // Volume must match the two crescents (~117,070 mm³), NOT the filled figure-8 (~121,340 mm³).
    expect(Math.abs(totalVol - expectedCrescentsVol)).toBeLessThan(300);
    expect(totalVol).toBeLessThan(filledUnionVol - 3000);
    for (const s of result.solids) {
      expect(s.faces.length).toBeGreaterThan(0);
    }
  }, 20000);

  it('merges into one solid when all three regions (both crescents + middle lens) are selected', () => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().cancel();

    useSketchStore.getState().startCircle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 17, 0]);
    useSketchStore.getState().addPoint([20, 17, 0]);
    const sketchId = useSketchStore.getState().sketchId!;

    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([0, -17, 0]);
    useSketchStore.getState().addPoint([20, -17, 0]);

    const docBefore = useDocumentStore.getState().document;
    const allLoops = documentLoops(docBefore, true);
    const sorted = [...allLoops].sort((a, b) => polyArea(b.uv) - polyArea(a.uv));
    expect(sorted.length).toBe(3);

    const depth = 50;
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [
          { sketch: sketchId, lines: sorted[0]!.lineIds, plane: 'xy', at: [0, 20] },
          { sketch: sketchId, lines: sorted[1]!.lineIds, plane: 'xy', at: [0, -20] },
          { sketch: sketchId, lines: sorted[2]!.lineIds, plane: 'xy', at: [0, 0] },
        ],
        distance: String(depth),
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude' },
    });

    const result = regenerateDocument(useDocumentStore.getState().document, adapter);
    expect(result.features.map((f) => f.statusMessage ?? f.status)).toEqual(['ok', 'ok']);
    expect(result.solids).toHaveLength(1);

    const filledUnionVol = (polyArea(sorted[0]!.uv) + polyArea(sorted[1]!.uv) + polyArea(sorted[2]!.uv)) * depth;
    expect(Math.abs(result.solids[0]!.volume - filledUnionVol)).toBeLessThan(400);
  }, 20000);

  it('extrudes two corner-touching polygons enclosing a hollow diamond without failing', () => {
    const doc = createNewDocument('PinchedSquares');
    const bottom = [
      [0, 0],
      [10, 0],
      [10, 10],
      [5, 5],
      [0, 10],
    ] as [number, number][];
    const top = [
      [0, 10],
      [5, 15],
      [10, 10],
      [10, 20],
      [0, 20],
    ] as [number, number][];
    doc.features = [
      outlineSketchFeature('sk', [bottom, top], 'xy'),
      {
        id: 'ex',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [
            outlineProfileRef('sk', 0, bottom.length, 'xy'),
            outlineProfileRef('sk', 1, top.length, 'xy'),
          ],
          distance: '50',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_pinch',
        },
        refs: {},
      },
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features.map((f) => f.statusMessage ?? f.status)).toEqual(['ok', 'ok']);
    expect(result.solids.length).toBeGreaterThanOrEqual(1);
    const totalVol = result.solids.reduce((sum, s) => sum + s.volume, 0);
    // Exact hollow diamond volume is 7500 mm³ (filled diamond would be 8750 mm³).
    expect(Math.abs(totalVol - 7500)).toBeLessThan(20);
  }, 20000);

  it('still merges two edge-sharing adjacent rectangles into a single body', () => {
    const doc = createNewDocument('AdjacentRects');
    const left = [
      [0, 0],
      [10, 0],
      [10, 20],
      [0, 20],
    ] as [number, number][];
    const right = [
      [10, 0],
      [20, 0],
      [20, 20],
      [10, 20],
    ] as [number, number][];
    doc.features = [
      outlineSketchFeature('sk', [left, right], 'xy'),
      {
        id: 'ex',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [
            outlineProfileRef('sk', 0, left.length, 'xy'),
            outlineProfileRef('sk', 1, right.length, 'xy'),
          ],
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_adj',
        },
        refs: {},
      },
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features.map((f) => f.statusMessage ?? f.status)).toEqual(['ok', 'ok']);
    expect(result.solids.map((s) => s.bodyId)).toEqual(['body_adj']);
    expect(result.solids[0]!.volume).toBeCloseTo(4000, 0);
  }, 20000);

  it('keeps both crescents smooth cylindrical faces (no polygon faceting) across overlap depths and unequal radii', async () => {
    const { loopToEdges } = await import('../adapter');
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;
    const faceted: unknown[] = [];
    for (let k = 0; k < 40; k++) {
      const r1 = 10 + ((k * 7) % 55);
      const r2 = 10 + ((k * 11 + 3) % 55);
      const frac = 0.25 + ((k * 13) % 65) / 100; // overlap ratio between 0.25 and 0.90
      const dist = Math.abs(r1 - r2) + (r1 + r2 - Math.abs(r1 - r2)) * frac;
      const ang = (k * 0.73) % (Math.PI * 2);
      const x1 = 0;
      const y1 = 0;
      const x2 = Math.cos(ang) * dist;
      const y2 = Math.sin(ang) * dist;

      useDocumentStore.getState().reset();
      useSketchStore.getState().cancel();

      useSketchStore.getState().startCircle();
      useSketchStore.getState().pickPlane('xy');
      useSketchStore.getState().addPoint([x1, y1, 0]);
      useSketchStore.getState().addPoint([x1 + r1, y1, 0]);

      useSketchStore.getState().startCircle();
      useSketchStore.getState().addPoint([x2, y2, 0]);
      useSketchStore.getState().addPoint([x2 + r2, y2, 0]);

      const docBefore = useDocumentStore.getState().document;
      const allLoops = documentLoops(docBefore, true);
      const sorted = [...allLoops].sort((a, b) => polyArea(b.uv) - polyArea(a.uv));
      if (sorted.length !== 3) continue;

      const crescentA = sorted[0]!;
      const crescentB = sorted[1]!;
      for (const [label, loop] of [['A', crescentA], ['B', crescentB]] as const) {
        const edges = loopToEdges(smlib, loop.uv);
        let wireErr: string | null = null;
        if (edges && edges.length >= 2) {
          try {
            new smlib.Wire(edges).toSketch();
          } catch (e) {
            wireErr = String(e);
          }
        }
        const lineCount = edges ? edges.filter((e) => e.geomType === 'line').length : -1;
        if (!edges || wireErr || lineCount > 4) {
          faceted.push({ k, label, r1, r2, dist: Number(dist.toFixed(2)), uvLen: loop.uv.length, edgeTypes: edges?.map((e) => e.geomType), wireErr });
        }
      }
    }
    expect(faceted).toEqual([]);
  }, 30000);
});
