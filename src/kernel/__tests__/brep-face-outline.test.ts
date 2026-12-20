import { describe, expect, it } from 'vitest';
import { applyResolvedSketches } from '../../core/document/resolvedSketches';
import type { DocumentModel } from '../../core/document/types';
import { documentLoops } from '../../sketch/loops';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument } from '../regen';

function makeBaseDoc(features: DocumentModel['features']): DocumentModel {
  return {
    id: 'doc_brep_outline',
    name: 'BRep Outline Test',
    formatVersion: 2,
    units: { length: 'mm', angle: 'deg' },
    tolerances: {
      angular: 1e-10,
      linear: 1e-6,
      signatureQuantum: 1e-4,
      sketchCoincidence: 1e-6,
      sketchSolve: 1e-10,
      tessAngular: 0.008726646259971648,
      tessChordal: 0.05,
    },
    parameters: {},
    rollbackIndex: null,
    metadata: { created: '', modified: '', createdWith: 'test' },
    datums: {
      dat_plane_xy: {
        id: 'dat_plane_xy',
        kind: 'plane',
        name: 'XY',
        origin: [0, 0, 0],
        direction: [0, 0, 1],
        up: [0, 1, 0],
        builtIn: true,
      },
    },
    bodies: {
      b1: { id: 'b1', name: 'Body1', color: '#ccc', opacity: 1, visible: true },
    },
    features,
  };
}

describe('exact B-Rep face outline extraction & analytic sketch loops', () => {
  it('projects exact analytic circles (not display triangles) from a hollow cylinder top face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const rOut = 48.5;
    const rIn = 33.75;
    const h = 60;
    const frame = {
      origin: [0, 0, 0] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    const tube = adapter.extrudeProfiles(
      frame,
      [{
        uv: Array.from({ length: 48 }, (_, i) => [
          Math.cos((i / 48) * Math.PI * 2) * rOut,
          Math.sin((i / 48) * Math.PI * 2) * rOut,
        ] as [number, number]),
        holes: [Array.from({ length: 48 }, (_, i) => [
          Math.cos((i / 48) * Math.PI * 2) * rIn,
          Math.sin((i / 48) * Math.PI * 2) * rIn,
        ] as [number, number])],
      }],
      { start: 0, end: h, both: false },
    );

    const extracted = adapter.extractPlanarFaceOutlineBRep(
      tube,
      '',
      [0, 0, h],
      (x, y) => [x, y],
      [0, 0, 1],
    );
    expect(extracted).not.toBeNull();
    expect(extracted!.curves).toHaveLength(2);
    const circles = extracted!.curves.flat().filter((c) => c.kind === 'circle');
    expect(circles).toHaveLength(2);
    const radii = circles.map((c) => c.radius).sort((a, b) => a - b);
    expect(radii[0]).toBeCloseTo(rIn, 6);
    expect(radii[1]).toBeCloseTo(rOut, 6);
    for (const c of circles) {
      expect(c.center[0]).toBeCloseTo(0, 6);
      expect(c.center[1]).toBeCloseTo(0, 6);
    }
  });

  it('intersects radial lines with exact outlineCurves circles at true mathematical radii (zero sagitta)', () => {
    const rOut = 48.499625;
    const rIn = 33.764225;
    const doc = makeBaseDoc([
      {
        id: 'sk_face',
        name: 'Sketch2',
        type: 'sketch',
        typeVersion: 1,
        status: 'ok',
        suppressed: false,
        visible: true,
        refs: {},
        params: {
          plane: 'xy',
          placement: { origin: [0, 0, 67.5593], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
          lines: [
            { id: 'l1', start: [0, 0], length: { expr: '48.499625 mm', unit: 'length' }, angle: { expr: '-121.633831 deg', unit: 'angle' } },
            { id: 'l2', start: [0, 0], length: { expr: '48.499625 mm', unit: 'length' }, angle: { expr: '-51.93175 deg', unit: 'angle' } },
          ],
          circles: [],
          arcs: [],
          splines: [],
          outline: [],
          outlineCurves: [
            [{ kind: 'circle', center: [0, 0], radius: rIn }],
            [{ kind: 'circle', center: [0, 0], radius: rOut }],
          ],
        },
      },
    ]);

    const loops = documentLoops(doc, true);
    // Find the annular sector loop (excludes the inner pie wedge containing origin [0,0])
    const sector = loops.find(
      (l) =>
        l.lineIds.includes('l1') &&
        l.lineIds.includes('l2') &&
        l.holes.length === 0 &&
        l.uv.length < 40 &&
        l.uv.every(([u, v]) => Math.hypot(u, v) > 1),
    );
    expect(sector).toBeDefined();
    // Every vertex of the sector loop MUST lie on either exact rIn or exact rOut (< 1e-4 mm error)
    for (const [u, v] of sector!.uv) {
      const r = Math.hypot(u, v);
      const errIn = Math.abs(r - rIn);
      const errOut = Math.abs(r - rOut);
      expect(Math.min(errIn, errOut)).toBeLessThan(1e-4);
    }
  });

  it('extracts exact lines + arcs on a filleted box top face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const frame = {
      origin: [0, 0, 0] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    const box = adapter.extrudeProfiles(
      frame,
      [{ uv: [[-20, -15], [20, -15], [20, 15], [-20, 15]] }],
      { start: 0, end: 10, both: false },
    );
    const indexed = adapter.index(box);
    const vertEdges = [...indexed.edges.values()]
      .filter((e) => Math.abs(e.signature.centroid[2] - 5) < 0.1)
      .map((e) => e.name);
    expect(vertEdges).toHaveLength(4);
    const filleted = adapter.filletNamedEdges(box, 4, vertEdges).shape;

    const extracted = adapter.extractPlanarFaceOutlineBRep(
      filleted,
      '',
      [0, 0, 10],
      (x, y) => [x, y],
      [0, 0, 1],
    );
    expect(extracted).not.toBeNull();
    expect(extracted!.curves).toHaveLength(1);
    const lines = extracted!.curves[0]!.filter((c) => c.kind === 'line');
    const arcs = extracted!.curves[0]!.filter((c) => c.kind === 'arc');
    expect(lines).toHaveLength(4);
    expect(arcs).toHaveLength(4);
    for (const a of arcs) {
      expect(a.radius).toBeCloseTo(4, 5);
    }
  });

  it('upgrades a shelled cylinder sketch to exact outlineCurves during regen and cuts cleanly cold & warm', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = makeBaseDoc([
      {
        id: 'sk1',
        name: 'Sketch1',
        type: 'sketch',
        typeVersion: 1,
        status: 'ok',
        suppressed: false,
        visible: false,
        refs: { plane: { kind: 'datum', id: 'dat_plane_xy' } },
        params: {
          plane: 'xy',
          lines: [],
          arcs: [],
          splines: [],
          circles: [{ id: 'c1', center: [0, 0], centerId: 'c1_c', radius: { expr: '48.5 mm', unit: 'length' } }],
          entities: {
            c1: { id: 'c1', kind: 'circle', center: 'c1_c', radius: 48.5 },
            c1_c: { id: 'c1_c', kind: 'point', ownerId: 'c1', x: 0, y: 0 },
          },
          solved: { c1: [0, 0, 48.5], c1_c: [0, 0] },
        },
      },
      {
        id: 'ex1',
        name: 'Extrude1',
        type: 'solid.extrude',
        typeVersion: 1,
        status: 'ok',
        suppressed: false,
        refs: {},
        outputs: { bodies: ['b1'] },
        params: {
          body: 'b1',
          operation: 'new',
          span: 'one',
          distance: { expr: '67.5 mm', unit: 'length' },
          distance2: { expr: '0', unit: 'length' },
          profiles: [{ at: [0, 0], lines: ['c1'], plane: 'xy', sketch: 'sk1', sketches: ['sk1'] }],
        },
      },
      {
        id: 'sh1',
        name: 'Shell1',
        type: 'solid.shell',
        typeVersion: 1,
        status: 'ok',
        suppressed: false,
        refs: {
          openings: [{
            kind: 'topo',
            body: 'b1',
            name: 'ex1/xy.cap.end',
            policy: 'best',
            signature: {
              entity: 'face',
              geomType: 'plane',
              centroid: [0, 0, 67.5],
              bbox: [-48.5, -48.5, 67.5, 48.5, 48.5, 67.5],
              frame: [0, 0, 67.5, 0, 0, 1],
              size: Math.PI * 48.5 * 48.5,
              neighborNames: [],
            },
          }],
        },
        params: { body: 'b1', thickness: { expr: '14.75 mm', unit: 'length' } },
      },
      {
        id: 'sk2',
        name: 'Sketch2',
        type: 'sketch',
        typeVersion: 1,
        status: 'ok',
        suppressed: false,
        visible: false,
        refs: {
          host: {
            kind: 'topo',
            body: 'b1',
            name: 'ex1/xy.cap.end',
            policy: 'best',
            signature: {
              entity: 'face',
              geomType: 'plane',
              centroid: [0, 0, 67.5],
              bbox: [-48.5, -48.5, 67.5, 48.5, 48.5, 67.5],
              frame: [0, 0, 67.5, 0, 0, 1],
              size: 3800,
              neighborNames: [],
            },
          },
        },
        params: {
          plane: 'xy',
          placement: { origin: [0, 0, 67.5], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
          lines: [
            { id: 'l1', start: [0, 0], length: { expr: '48.5 mm', unit: 'length' }, angle: { expr: '-121.6 deg', unit: 'angle' } },
            { id: 'l2', start: [0, 0], length: { expr: '48.5 mm', unit: 'length' }, angle: { expr: '-51.9 deg', unit: 'angle' } },
          ],
          circles: [],
          arcs: [],
          splines: [],
          outline: [],
        },
      },
      {
        id: 'ex2',
        name: 'Extrude2',
        type: 'solid.extrude',
        typeVersion: 1,
        status: 'ok',
        suppressed: false,
        refs: {},
        outputs: { bodies: ['b1'] },
        params: {
          body: 'b1',
          operation: 'cut',
          span: 'one',
          distance: { expr: '-45.9 mm', unit: 'length' },
          distance2: { expr: '0', unit: 'length' },
          profiles: [{
            at: [2.2, -39.0],
            lines: ['l1', 'l2', 'face:sk2:0:0', 'face:sk2:1:0'],
            plane: 'xy',
            placement: { origin: [0, 0, 67.5], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
            sketch: 'sk2',
            sketches: ['sk2'],
          }],
        },
      },
    ]);

    const res = regenerateDocument(doc, adapter, undefined, { bypassCache: true });
    expect(res.solids).toHaveLength(1);
    expect(res.solids[0]!.faces).toHaveLength(8);
    expect(res.solids[0]!.edges).toHaveLength(17);

    // Verify Sketch2 received exact analytic outlineCurves (2 circles)
    const sk2Resolved = res.resolvedSketches?.['sk2'] as { outlineCurves?: { kind: string; radius?: number }[][] } | undefined;
    expect(sk2Resolved?.outlineCurves).toHaveLength(2);
    const circles = sk2Resolved!.outlineCurves!.flat().filter((c) => c.kind === 'circle');
    expect(circles).toHaveLength(2);

    // Warm edit Extrude2 depth after syncResolvedSketches (mirroring the live app):
    const syncedDoc = applyResolvedSketches(doc, res.resolvedSketches) ?? doc;
    const docWarm = structuredClone(syncedDoc);
    (docWarm.features[4]!.params as { distance: { expr: string } }).distance.expr = '-46.0 mm';
    const resWarm = regenerateDocument(docWarm, adapter, undefined, { bypassCache: false });
    expect(resWarm.solids[0]!.faces).toHaveLength(8);
    expect(resWarm.solids[0]!.edges).toHaveLength(17);
  });
});
