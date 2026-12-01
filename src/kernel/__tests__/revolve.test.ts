import { beforeEach, describe, expect, it } from 'vitest';
import '../../core/commands/coreCommands';
import '../../sketch/commands';
import '../../solid/revolve';
import '../../solid/revolveEval';
import '../../solid/extrudeEval';
import { useDocumentStore } from '../../core/commands/store';
import { DocumentModel } from '../../core/document/types';
import { makeEdgeName, makeFaceName } from '../../core/naming/names';
import { SMLibKernelAdapter, TessellatedSolid } from '../adapter';
import { regenerateDocument } from '../regen';

function bounds(solid: TessellatedSolid) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const face of solid.faces) {
    const p = face.positions;
    for (let i = 0; i < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], p[i + k]);
        max[k] = Math.max(max[k], p[i + k]);
      }
    }
  }
  return { min, max };
}

function addRectSketch(id: string, x0: number, y0: number, w: number, h: number): string[] {
  const { dispatch } = useDocumentStore.getState();
  dispatch({
    type: 'sketch.create',
    version: 1,
    params: { id, plane: 'xy' },
    meta: { source: 'test' },
  });
  const segs = [
    { start: [x0, y0], length: String(w), angle: '0 deg' },
    { start: [x0 + w, y0], length: String(h), angle: '90 deg' },
    { start: [x0 + w, y0 + h], length: String(w), angle: '180 deg' },
    { start: [x0, y0 + h], length: String(h), angle: '270 deg' },
  ];
  for (const seg of segs) {
    dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: id, plane: 'xy', ...seg },
      meta: { source: 'test' },
    });
  }
  const sk = useDocumentStore.getState().document.features.find((f) => f.id === id)!;
  return (sk.params.lines as { id: string }[]).map((l) => l.id);
}

describe('solid.revolve kernel regeneration', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('revolves a sketch rectangle 360 deg around Y axis into a ring solid', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const lines = addRectSketch('sk_ring', 10, 0, 5, 10);
    useDocumentStore.getState().dispatch({
      type: 'solid.revolve',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_ring', lines, plane: 'xy' }],
        axis: { kind: 'datum', id: 'dat_axis_y' },
        angle: '360 deg',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });

    const doc = useDocumentStore.getState().document;
    const res = regenerateDocument(doc, adapter);
    expect(res.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(res.solids).toHaveLength(1);
    const b = bounds(res.solids[0]);
    // Outer radius = 15, Y height = 0..10
    expect(b.min[0]).toBeCloseTo(-15, 0);
    expect(b.max[0]).toBeCloseTo(15, 0);
    expect(b.min[1]).toBeCloseTo(0, 1);
    expect(b.max[1]).toBeCloseTo(10, 1);
    expect(b.min[2]).toBeCloseTo(-15, 0);
    expect(b.max[2]).toBeCloseTo(15, 0);
  });

  it('revolves 2-sided (60 + 45 deg)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const lines = addRectSketch('sk_arc', 10, 0, 5, 8);
    useDocumentStore.getState().dispatch({
      type: 'solid.revolve',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_arc', lines, plane: 'xy' }],
        axis: { kind: 'datum', id: 'dat_axis_y' },
        angle: '60 deg',
        angle2: '45 deg',
        span: 'two',
        operation: 'new',
      },
      meta: { source: 'test' },
    });

    const docTwo = useDocumentStore.getState().document;
    const res = regenerateDocument(docTwo, adapter);
    expect(res.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(res.solids).toHaveLength(1);
    const b = bounds(res.solids[0]);
    expect(b.max[0]).toBeCloseTo(15, 0);
    expect(b.min[2]).toBeLessThan(-4);
    expect(b.max[2]).toBeGreaterThan(4);
  });

  it('revolves around a sketch line axis (closed cylinder/shaft)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Rectangle from x=0..10, y=0..20, revolved around left edge (x=0, y=20->0) -> solid cylinder R=10, H=20
    const lines = addRectSketch('sk_cyl', 0, 0, 10, 20);
    useDocumentStore.getState().dispatch({
      type: 'solid.revolve',
      version: 1,
      params: {
        profiles: [{ sketch: 'sk_cyl', lines, plane: 'xy' }],
        axis: {
          kind: 'sketchLine',
          sketchId: 'sk_cyl',
          lineId: lines[3],
          start: [0, 20, 0],
          end: [0, 0, 0],
        },
        angle: '360 deg',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test' },
    });

    const doc = useDocumentStore.getState().document;
    const res = regenerateDocument(doc, adapter);
    expect(res.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(res.solids).toHaveLength(1);
    const b = bounds(res.solids[0]);
    expect(b.min[0]).toBeCloseTo(-10, 0);
    expect(b.max[0]).toBeCloseTo(10, 0);
    expect(b.min[1]).toBeCloseTo(0, 1);
    expect(b.max[1]).toBeCloseTo(20, 1);
    expect(b.min[2]).toBeCloseTo(-10, 0);
    expect(b.max[2]).toBeCloseTo(10, 0);
  });

  it('revolves a profile whose edge is within solver noise of the axis, fast and closed', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const frame = { origin: [10, -5, 3] as [number, number, number], x: [0.6, 0.8, 0] as [number, number, number], normal: [-0.48, 0.36, 0.8] as [number, number, number] };
    // In-plane Y direction of that frame: normal x x.
    const y: [number, number, number] = [
      frame.normal[1] * frame.x[2] - frame.normal[2] * frame.x[1],
      frame.normal[2] * frame.x[0] - frame.normal[0] * frame.x[2],
      frame.normal[0] * frame.x[1] - frame.normal[1] * frame.x[0],
    ];
    for (const noise of [1e-10, 1e-8, 5e-7, 1e-6, -1e-7, -1e-6]) {
      const started = performance.now();
      const part = adapter.revolveProfiles(
        frame,
        [{ uv: [[noise, 0], [10, 0], [10, 20], [0, 20]] }],
        // Axis tilted out of the plane by solver noise too.
        { origin: frame.origin, dir: [y[0] + 1e-8 * frame.normal[0], y[1], y[2]] },
        0,
        360,
      );
      expect(adapter.volume(part)).toBeCloseTo(Math.PI * 100 * 20, 0);
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });

  it('supports cut, join, and intersect against an existing solid body', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const makeDoc = (operation: 'cut' | 'join' | 'intersect'): DocumentModel => {
      useDocumentStore.getState().reset();
      const lines = addRectSketch('sk_op', 8, -5, 10, 10);
      useDocumentStore.getState().dispatch({
        type: 'solid.revolve',
        version: 1,
        params: {
          profiles: [{ sketch: 'sk_op', lines, plane: 'xy' }],
          axis: { kind: 'datum', id: 'dat_axis_y' },
          angle: '360 deg',
          span: 'one',
          operation,
          body: 'body_main',
        },
        meta: { source: 'test' },
      });
      const base = useDocumentStore.getState().document;
      return {
        ...base,
        bodies: {
          body_main: { id: 'body_main', name: 'Body1', color: '#ded8ce', visible: true, opacity: 1 },
        },
        features: [
          {
            id: 'feat_box',
            type: 'solid.box',
            typeVersion: 1,
            name: 'Box1',
            suppressed: false,
            params: { width: '30mm', depth: '30mm', height: '30mm' },
            refs: {},
          },
          ...base.features,
        ],
      };
    };

    const cutRes = regenerateDocument(makeDoc('cut'), adapter);
    expect(cutRes.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(cutRes.solids).toHaveLength(1);
    expect(cutRes.solids[0].volume).toBeLessThan(27000);

    const joinRes = regenerateDocument(makeDoc('join'), adapter);
    expect(joinRes.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(joinRes.solids).toHaveLength(1);
    expect(joinRes.solids[0].volume).toBeGreaterThan(27000);

    const intRes = regenerateDocument(makeDoc('intersect'), adapter);
    expect(intRes.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(intRes.solids).toHaveLength(1);
    expect(intRes.solids[0].volume).toBeGreaterThan(100);
    expect(intRes.solids[0].volume).toBeLessThan(27000);
  });

  it('revolves a planar solid face around one of its boundary edges', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = useDocumentStore.getState().document;
    doc.features = [
      {
        id: 'feat_box',
        type: 'solid.box',
        typeVersion: 1,
        name: 'Box1',
        suppressed: false,
        params: { width: '10mm', depth: '10mm', height: '10mm' },
        refs: {},
      },
    ];
    const base = regenerateDocument(doc, adapter);
    expect(base.solids).toHaveLength(1);
    const posXName = makeFaceName('feat_box', 'side.posX');
    const edgeName = makeEdgeName(makeFaceName('feat_box', 'cap.end'), posXName);

    doc.features.push({
      id: 'feat_rev_face',
      type: 'solid.revolve',
      typeVersion: 1,
      name: 'RevolveFace1',
      suppressed: false,
      params: {
        face: {
          body: base.solids[0].bodyId,
          face: posXName,
          origin: [5, 0, 0],
          normal: [1, 0, 0],
        },
        axis: {
          kind: 'edge',
          body: base.solids[0].bodyId,
          edgeName,
          start: [5, -5, 5],
          end: [5, 5, 5],
        },
        angle: { expr: '90 deg', unit: 'angle' },
        angle2: { expr: '0 deg', unit: 'angle' },
        span: 'one',
        operation: 'join',
        body: base.solids[0].bodyId,
      },
      refs: {},
    });

    const revRes = regenerateDocument(doc, adapter);
    expect(revRes.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(revRes.solids).toHaveLength(1);
    expect(revRes.solids[0].volume).toBeGreaterThan(1000);
  });
});
