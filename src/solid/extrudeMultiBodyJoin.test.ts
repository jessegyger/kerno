import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import '../sketch/commands';
import './extrude';
import './extrudeEval';
import { useDocumentStore } from '../core/commands/store';
import { SMLibKernelAdapter } from '../kernel/adapter';
import { regenerateDocument } from '../kernel/regen';
import type { DocumentModel } from '../core/document/types';

function rectLines(idPrefix: string, x0: number, y0: number, w: number, h: number) {
  return [
    { id: `${idPrefix}_l1`, start: [x0, y0] as [number, number], length: { expr: `${w} mm`, unit: 'length' as const }, angle: { expr: '0 deg', unit: 'angle' as const } },
    { id: `${idPrefix}_l2`, start: [x0 + w, y0] as [number, number], length: { expr: `${h} mm`, unit: 'length' as const }, angle: { expr: '90 deg', unit: 'angle' as const } },
    { id: `${idPrefix}_l3`, start: [x0 + w, y0 + h] as [number, number], length: { expr: `${w} mm`, unit: 'length' as const }, angle: { expr: '180 deg', unit: 'angle' as const } },
    { id: `${idPrefix}_l4`, start: [x0, y0 + h] as [number, number], length: { expr: `${h} mm`, unit: 'length' as const }, angle: { expr: '270 deg', unit: 'angle' as const } },
  ];
}

describe('multi-body extrude join target resolution', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('prefers the sketch host face body over the last created body when dispatching a join extrude', () => {
    const { dispatch } = useDocumentStore.getState();

    // Sketch1 -> Extrude1 (Body1)
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk1', plane: 'xy' }, meta: { source: 'test' } });
    for (const l of rectLines('a', 0, 0, 20, 20)) {
      dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk1', plane: 'xy', start: l.start, length: l.length.expr, angle: l.angle.expr }, meta: { source: 'test' } });
    }
    const sk1Lines = (useDocumentStore.getState().document.features[0].params.lines as { id: string }[]).map((l) => l.id);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'sk1', lines: sk1Lines }], distance: '10', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });
    const body1Id = String(useDocumentStore.getState().document.features[1].params.body);

    // Sketch2 -> Extrude2 (Body2 as new body)
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk2', plane: 'xy' }, meta: { source: 'test' } });
    for (const l of rectLines('b', 100, 0, 10, 10)) {
      dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk2', plane: 'xy', start: l.start, length: l.length.expr, angle: l.angle.expr }, meta: { source: 'test' } });
    }
    const sk2Lines = (useDocumentStore.getState().document.features[2].params.lines as { id: string }[]).map((l) => l.id);
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'sk2', lines: sk2Lines }], distance: '10', span: 'one', operation: 'new' },
      meta: { source: 'test' },
    });
    const body2Id = String(useDocumentStore.getState().document.features[3].params.body);
    expect(body2Id).not.toBe(body1Id);

    // Sketch3 hosted on Body1's top face
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: {
        id: 'sk3',
        plane: 'xy',
        placement: { origin: [0, 0, 10], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] },
        host: {
          kind: 'topo',
          body: body1Id,
          name: 'ex1/xy.cap.end',
          policy: 'best',
          signature: {
            entity: 'face',
            geomType: 'plane',
            frame: [10, 10, 10, 0, 0, 1],
            centroid: [10, 10, 10],
            size: 400,
            bbox: [0, 0, 10, 20, 20, 10],
            neighborNames: [],
          },
        },
      },
      meta: { source: 'test' },
    });
    for (const l of rectLines('c', 20, 0, 15, 20)) {
      dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk3', plane: 'xy', start: l.start, length: l.length.expr, angle: l.angle.expr }, meta: { source: 'test' } });
    }
    const sk3Lines = (useDocumentStore.getState().document.features[4].params.lines as { id: string }[]).map((l) => l.id);

    // Join without explicit params.body must target Body1 (host of Sketch3), not Body2
    dispatch({
      type: 'solid.extrude',
      version: 1,
      params: { profiles: [{ sketch: 'sk3', lines: sk3Lines }], distance: '-10', span: 'one', operation: 'join' },
      meta: { source: 'test' },
    });
    const extrude3 = useDocumentStore.getState().document.features[5];
    expect(extrude3.params.body).toBe(body1Id);
  });

  it('re-targets a stale join extrude to the touching body and merges coplanar faces seamlessly', async () => {
    const doc = structuredClone(useDocumentStore.getState().document) as DocumentModel;
    doc.bodies = {
      body_1: { id: 'body_1', name: 'Body1', color: '#ded8ce', visible: true, opacity: 1 },
      body_2: { id: 'body_2', name: 'Body2', color: '#ded8ce', visible: true, opacity: 1 },
    };
    const l1 = rectLines('b1', 0, 0, 20, 20);
    const l2 = rectLines('b2', 2, 2, 4, 4);
    const l3 = rectLines('b3', 20, 0, 15, 20);
    doc.features = [
      {
        id: 'sk_1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: { plane: 'xy', lines: l1 },
      },
      {
        id: 'ex_1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        refs: {},
        outputs: { bodies: ['body_1'] },
        params: {
          body: 'body_1',
          distance: { expr: '10 mm', unit: 'length' },
          distance2: { expr: '0 mm', unit: 'length' },
          span: 'one',
          operation: 'new',
          profiles: [{ sketch: 'sk_1', plane: 'xy', lines: l1.map((l) => l.id), at: [10, 10] }],
        },
      },
      {
        id: 'sk_2',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch2',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy',
          placement: { origin: [0, 0, 10], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] },
          lines: l2,
        },
      },
      {
        id: 'ex_2',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude2',
        suppressed: false,
        refs: {},
        outputs: { bodies: ['body_2'] },
        params: {
          body: 'body_2',
          distance: { expr: '8 mm', unit: 'length' },
          distance2: { expr: '0 mm', unit: 'length' },
          span: 'one',
          operation: 'new',
          profiles: [
            {
              sketch: 'sk_2',
              plane: 'xy',
              placement: { origin: [0, 0, 10], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] },
              lines: l2.map((l) => l.id),
              at: [4, 4],
            },
          ],
        },
      },
      {
        id: 'sk_3',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch3',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy',
          placement: { origin: [0, 0, 10], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] },
          lines: l3,
        },
      },
      {
        id: 'ex_3',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude3',
        suppressed: false,
        refs: {},
        outputs: { bodies: ['body_2'] },
        params: {
          // Intentionally stale target pointing to disjoint Body2 instead of touching Body1.
          body: 'body_2',
          distance: { expr: '-10 mm', unit: 'length' },
          distance2: { expr: '0 mm', unit: 'length' },
          span: 'one',
          operation: 'join',
          profiles: [
            {
              sketch: 'sk_3',
              plane: 'xy',
              placement: { origin: [0, 0, 10], normal: [0, 0, 1], x: [1, 0, 0], y: [0, 1, 0] },
              lines: l3.map((l) => l.id),
              at: [27.5, 10],
            },
          ],
        },
      },
    ];

    const res = await regenerateDocument(doc, adapter);
    expect(res.features.every((f) => f.status === 'ok')).toBe(true);
    // Must stay 2 solids (no disjoint split Body2#2) and Body1 must merge seamlessly into a 6-face box.
    expect(res.solids).toHaveLength(2);
    const b1 = res.solids.find((s) => s.bodyId === 'body_1');
    const b2 = res.solids.find((s) => s.bodyId === 'body_2');
    expect(b1).toBeDefined();
    expect(b2).toBeDefined();
    expect(b1!.faces).toHaveLength(6);
    expect(b2!.faces).toHaveLength(6);
  });
});
