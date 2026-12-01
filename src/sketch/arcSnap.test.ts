import { beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import './rectTool';
import '../solid/extrude';
import '../solid/fillet';
import { DocumentModel } from '../core/document/types';
import { useDocumentStore } from '../core/commands/store';
import { useSketchStore } from './store';
import { documentLoops } from './loops';
import { FilletEdgeRef } from '../solid/fillet';
import { SMLibKernelAdapter, TessellatedSolid } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import { faceOutlineUv } from '../viewport/faceOutline';
import { curvesOnPlane, faceEdgesOnPlane, HostArc, UvSeg } from './hostEdges';
import { ArcSeg, snapSketchUv } from './snaps';

const frame = {
  origin: [0, 0, 20] as [number, number, number],
  x: [1, 0, 0] as [number, number, number],
  y: [0, 1, 0] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
};

function edgeRef(solid: TessellatedSolid, edgeName: string): FilletEdgeRef {
  const signature = solid.nameTable.edges.get(edgeName)?.signature;
  if (!signature) throw new Error(`missing signature for ${edgeName}`);
  return { kind: 'topo', body: solid.bodyId, name: edgeName, signature, policy: 'best' };
}

function cube(): DocumentModel {
  const store = useSketchStore.getState();
  store.pickPlane('xy');
  store.startRectangle();
  store.addPoint([0, 0, 0]);
  store.addPoint([20, 20, 0]);
  const loop = documentLoops(useDocumentStore.getState().document)[0];
  useDocumentStore.getState().dispatch({
    type: 'solid.extrude',
    version: 1,
    params: {
      profiles: [{ sketch: loop.sketchId, lines: loop.lineIds }],
      distance: '20',
      span: 'one',
      operation: 'new',
    },
    meta: { source: 'test', label: 'Extrude' },
  });
  return useDocumentStore.getState().document;
}

function quarter(chords: number, radius = 16): UvSeg[] {
  const segments: UvSeg[] = [];
  for (let i = 0; i < chords; i += 1) {
    const t0 = (i / chords) * (Math.PI / 2);
    const t1 = ((i + 1) / chords) * (Math.PI / 2);
    segments.push({
      a: [Math.cos(t0) * radius, Math.sin(t0) * radius],
      b: [Math.cos(t1) * radius, Math.sin(t1) * radius],
    });
  }
  segments.push({ a: [radius, 0], b: [radius, -20] });
  segments.push({ a: [0, radius], b: [-20, radius] });
  return segments;
}

function fullCircle(chords: number, radius = 15, center: [number, number] = [4, 7]): UvSeg[] {
  const segments: UvSeg[] = [];
  for (let i = 0; i < chords; i += 1) {
    const t0 = (i / chords) * Math.PI * 2;
    const t1 = ((i + 1) / chords) * Math.PI * 2;
    segments.push({
      a: [center[0] + Math.cos(t0) * radius, center[1] + Math.sin(t0) * radius],
      b: [center[0] + Math.cos(t1) * radius, center[1] + Math.sin(t1) * radius],
    });
  }
  return segments;
}

function asSnap(arc: HostArc): ArcSeg {
  return { ...arc, host: true };
}

function lengthOf(seg: UvSeg): number {
  return Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]);
}

describe('arc and circle snaps', () => {
  it('keeps one midpoint on a quarter arc, and snaps the center off the curve', () => {
    const curves = curvesOnPlane(quarter(100));
    expect(curves.arcs).toHaveLength(1);
    const arc = curves.arcs[0];
    expect(arc.closed).toBe(false);
    expect(arc.center[0]).toBeCloseTo(0, 2);
    expect(arc.center[1]).toBeCloseTo(0, 2);
    expect(arc.radius).toBeCloseTo(16, 2);
    expect(arc.mid[0]).toBeCloseTo(16 / Math.SQRT2, 1);
    expect(arc.mid[1]).toBeCloseTo(16 / Math.SQRT2, 1);
    expect(curves.lines.filter((line) => lengthOf(line) > 10)).toHaveLength(2);

    const lines = curves.lines.map((line) => ({ ...line, host: true }));
    const arcSeg = asSnap(arc);
    const center = snapSketchUv([0.4, -0.2], [], 0.2, null, [], lines, [], [arcSeg]);
    expect(center.kind).toBe('center');
    expect(center.uv[0]).toBeCloseTo(0, 2);
    expect(center.uv[1]).toBeCloseTo(0, 2);

    const mid = snapSketchUv(arc.mid, [], 0.05, null, [], lines, [], [arcSeg]);
    expect(mid.kind).toBe('midpoint');
    expect(mid.uv[0]).toBeCloseTo(arc.mid[0], 2);
    expect(mid.uv[1]).toBeCloseTo(arc.mid[1], 2);

    const nearEnd = snapSketchUv([16 * Math.cos(0.12), 16 * Math.sin(0.12)], [], 0.05, null, [], lines, [], [arcSeg]);
    expect(nearEnd.kind).not.toBe('midpoint');

    const mids = new Set<string>();
    for (let i = 0; i <= 100; i += 1) {
      const t = (i / 100) * (Math.PI / 2);
      const snap = snapSketchUv([16 * Math.cos(t), 16 * Math.sin(t)], [], 0.05, null, [], lines, [], [arcSeg]);
      if (snap.kind === 'midpoint') mids.add(`${snap.uv[0].toFixed(2)},${snap.uv[1].toFixed(2)}`);
    }
    expect(mids.size).toBe(1);
  });

  it('shows the circle center while the pointer holds an endpoint or the midpoint', () => {
    const arc: ArcSeg = {
      center: [4, 16],
      radius: 4,
      a: [4, 20],
      b: [0, 16],
      mid: [4 - 4 / Math.SQRT2, 16 + 4 / Math.SQRT2],
      host: true,
    };
    const side = { a: [0, 16] as [number, number], b: [0, 0] as [number, number], host: true };
    const held = (point: [number, number]) => snapSketchUv(point, [], 0.05, null, [], [side], [], [arc]);

    const mid = held(arc.mid);
    expect(mid.kind).toBe('midpoint');
    expect(mid.showCenter?.[0]).toBeCloseTo(arc.center[0], 4);
    expect(mid.showCenter?.[1]).toBeCloseTo(arc.center[1], 4);

    const offAxis = held(arc.a);
    expect(offAxis.kind).toBe('endpoint');
    expect(offAxis.showCenter?.[0]).toBeCloseTo(4, 4);
    expect(offAxis.showCenter?.[1]).toBeCloseTo(16, 4);

    // This end sits on the sketch axis, so the axis mark wins, and the center still shows.
    const onAxis = held(arc.b);
    expect(onAxis.uv[0]).toBeCloseTo(arc.b[0], 4);
    expect(onAxis.uv[1]).toBeCloseTo(arc.b[1], 4);
    expect(onAxis.showCenter?.[0]).toBeCloseTo(4, 4);
    expect(onAxis.showCenter?.[1]).toBeCloseTo(16, 4);

    const center = snapSketchUv([4.2, 15.7], [], 0.05, null, [], [], [], [arc]);
    expect(center.kind).toBe('center');
    expect(center.showCenter).toBeUndefined();

    const a0 = Math.atan2(arc.a[1] - arc.center[1], arc.a[0] - arc.center[0]);
    const via = Math.atan2(arc.mid[1] - arc.center[1], arc.mid[0] - arc.center[0]);
    const along: [number, number] = [
      arc.center[0] + Math.cos(a0 + (via - a0) * 0.35) * arc.radius,
      arc.center[1] + Math.sin(a0 + (via - a0) * 0.35) * arc.radius,
    ];
    const onArc = snapSketchUv(along, [], 0.02, null, [], [], [], [arc]);
    expect(onArc.kind).toBe('onCurve');
    expect(onArc.showCenter).toBeUndefined();

    const lineMid = snapSketchUv([20, 4], [], 0.05, null, [], [{ a: [10, 4], b: [30, 4], host: true }], [], [arc]);
    expect(lineMid.kind).toBe('midpoint');
    expect(lineMid.showCenter).toBeUndefined();
  });

  it('treats a hundred chords of a circle as one curve with one midpoint', () => {
    const curves = curvesOnPlane(fullCircle(100));
    expect(curves.arcs).toHaveLength(1);
    expect(curves.lines).toHaveLength(0);
    const arc = curves.arcs[0];
    expect(arc.closed).toBe(true);
    expect(arc.radius).toBeCloseTo(15, 2);
    expect(arc.center[0]).toBeCloseTo(4, 2);
    expect(arc.center[1]).toBeCloseTo(7, 2);
    expect(Math.hypot(arc.mid[0] - arc.center[0], arc.mid[1] - arc.center[1])).toBeCloseTo(15, 1);

    const arcSeg = asSnap(arc);
    const center = snapSketchUv([4.3, 6.8], [], 0.2, null, [], [], [], [arcSeg]);
    expect(center.kind).toBe('center');
    const mid = snapSketchUv(arc.mid, [], 0.05, null, [], [], [], [arcSeg]);
    expect(mid.kind).toBe('midpoint');
    expect(mid.showCenter?.[0]).toBeCloseTo(arc.center[0], 2);
    expect(mid.showCenter?.[1]).toBeCloseTo(arc.center[1], 2);
    const seam = snapSketchUv(arc.a, [], 0.05, null, [], [], [], [arcSeg]);
    expect(seam.showCenter?.[0]).toBeCloseTo(arc.center[0], 2);
    expect(seam.showCenter?.[1]).toBeCloseTo(arc.center[1], 2);
    const quarter = snapSketchUv(
      [arc.center[0] + arc.mid[1] - arc.center[1], arc.center[1] - (arc.mid[0] - arc.center[0])],
      [],
      0.05,
      null,
      [],
      [],
      [],
      [arcSeg],
    );
    expect(quarter.kind).not.toBe('midpoint');
  });
});

describe('fillet and circle body edges', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
    useSketchStore.setState({ mode: 'idle', tool: 'line', plane: null, sketchId: null, draft: [] } as never);
  });

  it('snaps a fillet on a sketched face as one arc, including its center', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = cube();
    const base = regenerateDocument(doc, adapter);
    const sharp = base.solids[0];
    const vertical = sharp.edges.filter((edge) => edge.edgeName.includes('.side.') && !edge.edgeName.includes('cap'));
    const next = structuredClone(doc);
    next.features.push({
      id: 'feat_a',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'feat_a',
      suppressed: false,
      params: { radius: '4mm' },
      refs: { edges: [edgeRef(sharp, vertical[0].edgeName)] },
    });
    const solid = regenerateDocument(next, adapter).solids[0];
    const segments: UvSeg[] = [];
    for (const face of solid.faces) {
      segments.push(...faceEdgesOnPlane(face.positions, face.indices, frame));
      if (face.geomType !== 'plane') continue;
      let z = 0;
      let n = 0;
      for (let i = 2; i < face.positions.length; i += 3) {
        z += face.positions[i];
        n += 1;
      }
      if (n === 0 || Math.abs(z / n - 20) > 0.4) continue;
      const loops = faceOutlineUv(face.positions, face.indices, (x, y) => [x, y]);
      for (const loop of loops) {
        for (let i = 0; i < loop.length; i += 1) segments.push({ a: loop[i], b: loop[(i + 1) % loop.length] });
      }
    }
    const curves = curvesOnPlane(segments);
    const arcs = curves.arcs.filter((arc) => Math.abs(arc.radius - 4) < 0.35);
    expect(arcs).toHaveLength(1);
    const arc = arcs[0];
    expect(arc.closed).toBe(false);
    expect(Math.hypot(arc.a[0] - arc.center[0], arc.a[1] - arc.center[1])).toBeCloseTo(4, 1);
    expect(Math.hypot(arc.b[0] - arc.center[0], arc.b[1] - arc.center[1])).toBeCloseTo(4, 1);
    expect(Math.hypot(arc.mid[0] - arc.center[0], arc.mid[1] - arc.center[1])).toBeCloseTo(4, 1);
    const ax = arc.a[0] - arc.center[0];
    const ay = arc.a[1] - arc.center[1];
    const bx = arc.b[0] - arc.center[0];
    const by = arc.b[1] - arc.center[1];
    expect(Math.abs(ax * bx + ay * by)).toBeLessThan(0.6);
    expect(curves.lines.filter((line) => lengthOf(line) > 10).length).toBeGreaterThanOrEqual(4);
    expect(curves.lines.filter((line) => lengthOf(line) < 2)).toHaveLength(0);

    const lines = curves.lines.map((line) => ({ ...line, host: true }));
    const arcSeg = asSnap(arc);
    const center = snapSketchUv([arc.center[0] + 0.3, arc.center[1] - 0.2], [], 0.15, null, [], lines, [], [arcSeg]);
    expect(center.kind).toBe('center');
    expect(center.uv[0]).toBeCloseTo(arc.center[0], 2);
    expect(center.uv[1]).toBeCloseTo(arc.center[1], 2);
    const mid = snapSketchUv(arc.mid, [], 0.05, null, [], lines, [], [arcSeg]);
    expect(mid.kind).toBe('midpoint');
    expect(mid.showCenter?.[0]).toBeCloseTo(arc.center[0], 2);
    expect(mid.showCenter?.[1]).toBeCloseTo(arc.center[1], 2);
    for (const end of [arc.a, arc.b]) {
      const snap = snapSketchUv(end, [], 0.05, null, [], lines, [], [arcSeg]);
      expect(snap.showCenter?.[0]).toBeCloseTo(arc.center[0], 2);
      expect(snap.showCenter?.[1]).toBeCloseTo(arc.center[1], 2);
    }

    const a0 = Math.atan2(arc.a[1] - arc.center[1], arc.a[0] - arc.center[0]);
    const sweep = Math.atan2(arc.mid[1] - arc.center[1], arc.mid[0] - arc.center[0]) - a0;
    const nearEnd = [
      arc.center[0] + Math.cos(a0 + sweep * 0.18) * arc.radius,
      arc.center[1] + Math.sin(a0 + sweep * 0.18) * arc.radius,
    ] as [number, number];
    const along = snapSketchUv(nearEnd, [], 0.05, null, [], lines, [], [arcSeg]);
    expect(along.kind).not.toBe('midpoint');
    const between: [number, number] = [
      arc.center[0] + Math.cos(a0 + sweep * 0.55) * arc.radius,
      arc.center[1] + Math.sin(a0 + sweep * 0.55) * arc.radius,
    ];
    const sliding = snapSketchUv(between, [], 0.02, null, [], lines, [], [arcSeg]);
    expect(sliding.kind).toBe('onCurve');
    expect(sliding.showCenter).toBeUndefined();
  });

  it('snaps the center of a circular body edge, not a midpoint per chord', async () => {
    const store = useSketchStore.getState();
    store.pickPlane('xy');
    store.startCircle();
    store.addPoint([4, 3, 0]);
    store.addPoint([19, 3, 0]);
    const loop = documentLoops(useDocumentStore.getState().document)[0];
    useDocumentStore.getState().dispatch({
      type: 'solid.extrude',
      version: 1,
      params: {
        profiles: [{ sketch: loop.sketchId, lines: loop.lineIds }],
        distance: '20',
        span: 'one',
        operation: 'new',
      },
      meta: { source: 'test', label: 'Extrude Circle' },
    });
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const solid = regenerateDocument(useDocumentStore.getState().document, adapter).solids[0];
    const segments: UvSeg[] = [];
    for (const face of solid.faces) segments.push(...faceEdgesOnPlane(face.positions, face.indices, frame));
    const curves = curvesOnPlane(segments);
    const arcs = curves.arcs.filter((arc) => arc.closed && Math.abs(arc.radius - 15) < 0.5);
    expect(arcs).toHaveLength(1);
    const arc = arcs[0];
    expect(Math.hypot(arc.center[0] - 4, arc.center[1] - 3)).toBeLessThan(0.4);
    const arcSeg = asSnap(arc);
    expect(snapSketchUv([4.2, 2.7], [], 0.2, null, [], [], [], [arcSeg]).kind).toBe('center');
    expect(snapSketchUv(arc.mid, [], 0.05, null, [], [], [], [arcSeg]).kind).toBe('midpoint');
    const other: [number, number] = [arc.center[0] + arc.radius, arc.center[1]];
    if (Math.hypot(other[0] - arc.mid[0], other[1] - arc.mid[1]) > 2) {
      expect(snapSketchUv(other, [], 0.05, null, [], [], [], [arcSeg]).kind).not.toBe('midpoint');
    }
  });
});
