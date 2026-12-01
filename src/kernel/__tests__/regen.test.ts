import { describe, expect, it } from 'vitest';
import { createNewDocument, DocumentModel, GeomSignature } from '../../core/document/types';
import { makeEdgeName, makeFaceName } from '../../core/naming/names';
import { SMLibKernelAdapter, TessellatedSolid } from '../adapter';
import { buildDocumentShapes, regenerateDocument } from '../regen';
import { FILLET_PREVIEW_ID, filletPreviewDocument } from '../../solid/filletPreview';
import { FilletEdgeRef } from '../../solid/fillet';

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

const blankSignature: GeomSignature = {
  entity: 'edge',
  geomType: 'line',
  frame: [0, 0, 0],
  centroid: [0, 0, 0],
  size: 0,
  bbox: [0, 0, 0, 0, 0, 0],
  neighborNames: [],
};

function edgeRef(bodyId: string, edgeName: string, signature: GeomSignature = blankSignature): FilletEdgeRef {
  return { kind: 'topo', body: bodyId, name: edgeName, signature, policy: 'best' };
}

function refOnSolid(solid: TessellatedSolid, edgeName: string): FilletEdgeRef {
  const signature = solid.nameTable.edges.get(edgeName)?.signature;
  if (!signature) throw new Error(`missing signature for ${edgeName}`);
  return edgeRef(solid.bodyId, edgeName, signature);
}

const boxId = 'feat_box';
const topEdge = makeEdgeName(makeFaceName(boxId, 'cap.end'), makeFaceName(boxId, 'side.posX'));

function partWith(radius: string) {
  const doc = createNewDocument('Proof');
  doc.parameters = {
    prm_width: {
      id: 'prm_width',
      name: 'width',
      expr: { expr: '50mm', unit: 'length' },
      unitKind: 'length',
    },
  };
  doc.features = [
    {
      id: boxId,
      type: 'solid.box',
      typeVersion: 1,
      name: 'Box',
      suppressed: false,
      params: { width: 'width', depth: '40mm', height: '30mm' },
      refs: {},
    },
    {
      id: 'feat_fillet',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Round',
      suppressed: false,
      params: { radius },
      refs: {
        edges: [{
          kind: 'topo',
          body: 'body_main',
          name: topEdge,
          policy: 'best',
          signature: {
            entity: 'edge',
            geomType: 'line',
            frame: [0, 0, 0],
            centroid: [0, 0, 0],
            size: 0,
            bbox: [0, 0, 0, 0, 0, 0],
            neighborNames: [],
          },
        }],
      },
    },
  ];
  return doc;
}

describe('SMLib timeline rebuild', () => {
  it('tessellates each edge of a box on its own', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Edges');
    doc.features = [
      {
        id: boxId,
        type: 'solid.box',
        typeVersion: 1,
        name: 'Box',
        suppressed: false,
        params: { width: '50mm', depth: '40mm', height: '30mm' },
        refs: {},
      },
    ];
    const out = regenerateDocument(doc, adapter);
    expect(out.solids[0].edges).toHaveLength(12);
    expect(out.solids[0].edges.every((edge) => edge.points.length >= 6 && edge.edgeName.length > 0)).toBe(true);
  });

  it('pulls a named face out and back in', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Pull');
    doc.features = [
      {
        id: boxId,
        type: 'solid.box',
        typeVersion: 1,
        name: 'Box',
        suppressed: false,
        params: { width: '50mm', depth: '40mm', height: '30mm' },
        refs: {},
      },
      {
        id: 'pull',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Pull',
        suppressed: false,
        params: {
          face: { body: 'body_main', face: makeFaceName(boxId, 'cap.end') },
          distance: '10',
          span: 'one',
          operation: 'join',
          body: 'body_main',
        },
        refs: {},
      },
    ];
    const out = regenerateDocument(doc, adapter);
    expect(out.features.map((feature) => feature.status)).toEqual(['ok', 'ok']);
    expect(out.solids[0].volume).toBeGreaterThan(79000);
    expect(out.solids[0].volume).toBeLessThan(81000);
    const grown = bounds(out.solids[0]);
    expect(grown.max[2]).toBeGreaterThan(24);
    expect(grown.max[2]).toBeLessThan(26);
    expect(grown.min[2]).toBeGreaterThan(-16);
    expect(grown.min[2]).toBeLessThan(-14);

    doc.features[1] = {
      ...doc.features[1],
      params: { ...doc.features[1].params, distance: '-10', operation: 'cut' },
    };
    const inn = regenerateDocument(doc, adapter);
    expect(inn.features[1].status).toBe('ok');
    expect(inn.solids[0].volume).toBeGreaterThan(39000);
    expect(inn.solids[0].volume).toBeLessThan(41000);
    const shrunk = bounds(inn.solids[0]);
    expect(shrunk.max[2]).toBeGreaterThan(4);
    expect(shrunk.max[2]).toBeLessThan(6);
  });

  it('pulls the cap of an extruded profile', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Cap');
    const lines = ['a', 'b', 'c', 'd'].map((id, index) => ({
      id,
      start: [[0, 0], [10, 0], [10, 10], [0, 10]][index],
      length: '10',
      angle: `${index * 90} deg`,
    }));
    doc.features = [
      {
        id: 'sk',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch',
        suppressed: false,
        params: { plane: 'xy', lines },
        refs: {},
      },
      {
        id: 'ex',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk', lines: ['a', 'b', 'c', 'd'] }],
          distance: '5',
          span: 'one',
          operation: 'new',
          body: 'body_a',
        },
        refs: {},
      },
      {
        id: 'pull',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Pull',
        suppressed: false,
        params: {
          face: { body: 'body_a', face: makeFaceName('ex', 'xy.cap.end') },
          distance: '5',
          span: 'one',
          operation: 'join',
          body: 'body_a',
        },
        refs: {},
      },
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features.map((feature) => feature.status)).toEqual(['ok', 'ok', 'ok']);
    expect(result.solids[0].volume).toBeGreaterThan(990);
    expect(result.solids[0].volume).toBeLessThan(1010);
    const box = bounds(result.solids[0]);
    expect(box.max[2]).toBeGreaterThan(9.5);
    expect(box.max[2]).toBeLessThan(10.5);
  });

  it('builds a box from a parameter and rounds one named edge', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const result = regenerateDocument(partWith('4mm'), adapter);

    expect(result.features.map((feature) => feature.status)).toEqual(['ok', 'ok']);
    expect(result.solids).toHaveLength(1);
    const solid = result.solids[0];
    expect(solid.volume).toBeGreaterThan(59000);
    expect(solid.volume).toBeLessThan(60000);
    expect(solid.faces.some((face) => face.faceName === makeFaceName(boxId, 'cap.end'))).toBe(true);
    expect(result.features[1].faceNames).toContain(makeFaceName(boxId, 'cap.end'));
  });

  it('keeps a sketch without a solid, and still builds a box after it', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const sketchOnly = createNewDocument('Sketch');
    sketchOnly.features = [{
      id: 'sk',
      type: 'sketch',
      typeVersion: 1,
      name: 'Sketch1',
      suppressed: false,
      params: { plane: 'xy', lines: [{ id: 'ln', start: [0, 0], length: '40 mm', angle: '0 deg' }] },
      refs: {},
    }];
    const sketch = regenerateDocument(sketchOnly, adapter);
    expect(sketch.features[0].status).toBe('ok');
    expect(sketch.solids).toHaveLength(0);

    const doc = partWith('4mm');
    doc.features.unshift(sketchOnly.features[0]);
    const result = regenerateDocument(doc, adapter);
    expect(result.features.map((feature) => feature.status)).toEqual(['ok', 'ok', 'ok']);
    expect(result.solids).toHaveLength(1);
  });

  it('extrudes a square where it was drawn, including direction, cut, and a second body', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const square = (id: string, plane: 'xy' | 'xz' | 'yz', ox: number, oy: number, size = 10) => ({
      id,
      type: 'sketch',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        plane,
        lines: [
          { id: `${id}a`, start: [ox, oy], length: String(size), angle: '0 deg' },
          { id: `${id}b`, start: [ox + size, oy], length: String(size), angle: '90 deg' },
          { id: `${id}c`, start: [ox + size, oy + size], length: String(size), angle: '180 deg' },
          { id: `${id}d`, start: [ox, oy + size], length: String(size), angle: '270 deg' },
        ],
      },
      refs: {},
    });
    const extrude = (id: string, sketch: string, params: Record<string, unknown>) => ({
      id,
      type: 'solid.extrude',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        profiles: [{ sketch, lines: [`${sketch}a`, `${sketch}b`, `${sketch}c`, `${sketch}d`] }],
        distance: '5',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: 'body_a',
        ...params,
      },
      refs: {},
    });

    const doc = createNewDocument('Extrude');
    doc.features = [square('sk', 'xy', 0, 0), extrude('ex', 'sk', {})];
    const up = regenerateDocument(doc, adapter);
    expect(up.features.map((feature) => feature.status)).toEqual(['ok', 'ok']);
    expect(up.solids).toHaveLength(1);
    expect(up.solids[0].bodyId).toBe('body_a');
    expect(up.solids[0].volume).toBeGreaterThan(490);
    expect(up.solids[0].volume).toBeLessThan(510);
    const box = bounds(up.solids[0]);
    expect(box.min[0]).toBeGreaterThan(-0.2);
    expect(box.max[0]).toBeLessThan(10.2);
    expect(box.min[1]).toBeGreaterThan(-0.2);
    expect(box.max[1]).toBeLessThan(10.2);
    expect(box.min[2]).toBeGreaterThan(-0.2);
    expect(box.max[2]).toBeLessThan(5.2);
    expect(box.max[2]).toBeGreaterThan(4.5);
    expect(up.solids[0].faces.some((face) => face.faceName === makeFaceName('ex', 'xy.cap.end'))).toBe(true);

    doc.features[1] = extrude('ex', 'sk', { distance: '-5' });
    const down = bounds(regenerateDocument(doc, adapter).solids[0]);
    expect(down.min[2]).toBeGreaterThan(-5.2);
    expect(down.max[2]).toBeLessThan(0.2);

    doc.features[1] = extrude('ex', 'sk', { span: 'symmetric' });
    const both = regenerateDocument(doc, adapter).solids[0];
    expect(both.volume).toBeGreaterThan(990);
    expect(both.volume).toBeLessThan(1010);
    const bothBox = bounds(both);
    expect(bothBox.min[2]).toBeLessThan(-4.5);
    expect(bothBox.max[2]).toBeGreaterThan(4.5);

    doc.features[1] = extrude('ex', 'sk', { span: 'two', distance: '5', distance2: '3' });
    const two = regenerateDocument(doc, adapter).solids[0];
    expect(two.volume).toBeGreaterThan(790);
    expect(two.volume).toBeLessThan(810);
    const twoBox = bounds(two);
    expect(twoBox.min[2]).toBeLessThan(-2.5);
    expect(twoBox.max[2]).toBeGreaterThan(4.5);

    const side = createNewDocument('Side');
    side.features = [square('sk', 'xz', 0, 0), extrude('ex', 'sk', { distance: '5' })];
    const xz = bounds(regenerateDocument(side, adapter).solids[0]);
    expect(xz.min[0]).toBeGreaterThan(-0.2);
    expect(xz.max[0]).toBeLessThan(10.2);
    expect(xz.min[2]).toBeGreaterThan(-0.2);
    expect(xz.max[2]).toBeLessThan(10.2);
    expect(xz.min[1]).toBeGreaterThan(-5.2);
    expect(xz.max[1]).toBeLessThan(0.2);

    const joined = partWith('4mm');
    joined.features = [
      square('sk', 'xy', 40, -5),
      ...joined.features.filter((feature) => feature.type === 'solid.box'),
      extrude('ex', 'sk', { distance: '10', operation: 'join', body: 'body_main' }),
    ];
    const join = regenerateDocument(joined, adapter);
    expect(join.features.every((feature) => feature.status === 'ok')).toBe(true);
    expect(join.solids.map((solid) => solid.bodyId)).toEqual(['body_main', 'body_main#2']);
    const joinVolume = join.solids.reduce((sum, solid) => sum + solid.volume, 0);
    expect(joinVolume).toBeGreaterThan(60900);
    expect(joinVolume).toBeLessThan(61100);

    const cut = partWith('4mm');
    cut.features = [
      square('sk', 'xy', 0, 0),
      cut.features[0],
      extrude('ex', 'sk', { distance: '20', distance2: '20', span: 'two', operation: 'cut', body: 'body_main' }),
    ];
    const cutResult = regenerateDocument(cut, adapter);
    expect(cutResult.features[2].status).toBe('ok');
    expect(cutResult.solids[0].volume).toBeGreaterThan(56000);
    expect(cutResult.solids[0].volume).toBeLessThan(58000);

    const fresh = partWith('4mm');
    fresh.features = [fresh.features[0], square('sk', 'xy', 0, 0), extrude('ex', 'sk', { operation: 'new', body: 'body_b' })];
    const separate = regenerateDocument(fresh, adapter);
    expect(separate.solids.map((solid) => solid.bodyId)).toEqual(['body_main', 'body_b']);
    expect(separate.solids[1].volume).toBeGreaterThan(490);

    const shared = createNewDocument('Shared');
    shared.features = [
      {
        id: 'sk',
        type: 'sketch',
        typeVersion: 1,
        name: 'sk',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'lb', start: [0, 0], length: '10', angle: '0 deg' },
            { id: 'mid', start: [10, 0], length: '10', angle: '90 deg' },
            { id: 'lt', start: [10, 10], length: '10', angle: '180 deg' },
            { id: 'll', start: [0, 10], length: '10', angle: '270 deg' },
            { id: 'rb', start: [10, 0], length: '10', angle: '0 deg' },
            { id: 'rr', start: [20, 0], length: '10', angle: '90 deg' },
            { id: 'rt', start: [20, 10], length: '10', angle: '180 deg' },
          ],
        },
        refs: {},
      },
      extrude('ex', 'sk', {
        profiles: [
          { sketch: 'sk', lines: ['lb', 'mid', 'lt', 'll'] },
          { sketch: 'sk', lines: ['rb', 'rr', 'rt', 'mid'] },
        ],
        distance: '5',
      }),
    ];
    const pair = regenerateDocument(shared, adapter);
    expect(pair.features[1].status, pair.features[1].statusMessage).toBe('ok');
    expect(pair.solids[0].volume).toBeGreaterThan(990);
    expect(pair.solids[0].volume).toBeLessThan(1010);
  });

  it('rebuilds the solid from a sketch line edited after the extrude', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Edit line');
    const lines = [
      { id: 'a', start: [0, 0], length: '10', angle: '0 deg' },
      { id: 'b', start: [10, 0], length: '10', angle: '90 deg' },
      { id: 'c', start: [10, 10], length: '10', angle: '180 deg' },
      { id: 'd', start: [0, 10], length: '10', angle: '270 deg' },
    ];
    doc.features = [
      {
        id: 'sk',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch',
        suppressed: false,
        params: { plane: 'xy', lines },
        refs: {},
      },
      {
        id: 'ex',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk', lines: ['a', 'b', 'c', 'd'] }],
          distance: '10',
          span: 'one',
          operation: 'new',
          body: 'body_a',
        },
        refs: {},
      },
    ];
    const first = regenerateDocument(doc, adapter);
    expect(first.features[1].status, first.features[1].statusMessage).toBe('ok');
    expect(first.solids[0].volume).toBeGreaterThan(990);
    expect(first.solids[0].volume).toBeLessThan(1010);
    const stored = (doc.features[1].params.profiles as { uv?: unknown; holes?: unknown }[])[0];
    expect(stored.uv).toBeUndefined();
    expect(stored.holes).toBeUndefined();

    doc.features[0] = {
      ...doc.features[0],
      params: {
        plane: 'xy',
        lines: [
          { id: 'a', start: [0, 0], length: '20', angle: '0 deg' },
          { id: 'b', start: [20, 0], length: '10', angle: '90 deg' },
          { id: 'c', start: [20, 10], length: '20', angle: '180 deg' },
          { id: 'd', start: [0, 10], length: '10', angle: '270 deg' },
        ],
      },
    };
    const second = regenerateDocument(doc, adapter);
    expect(second.features[1].status, second.features[1].statusMessage).toBe('ok');
    expect(second.solids[0].volume).toBeGreaterThan(1990);
    expect(second.solids[0].volume).toBeLessThan(2010);
    const wide = bounds(second.solids[0]);
    expect(wide.max[0]).toBeGreaterThan(19.5);
    expect(wide.max[0]).toBeLessThan(20.5);
    expect(wide.max[1]).toBeGreaterThan(9.5);
    expect(wide.max[1]).toBeLessThan(10.5);

    doc.features[0] = {
      ...doc.features[0],
      params: {
        plane: 'xy',
        lines: [
          { id: 'a', start: [0, 0], length: '20', angle: '0 deg' },
          { id: 'b', start: [20, 0], length: '10', angle: '90 deg' },
          { id: 'c', start: [20, 10], length: '20', angle: '180 deg' },
        ],
      },
    };
    const opened = regenerateDocument(doc, adapter);
    expect(opened.features[0].status).toBe('ok');
    expect(opened.features[1].status).toBe('error');
    expect(opened.features[1].statusMessage).toMatch(/closed loop/);
  });

  it('keeps the box when the fillet radius does not fit', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const result = regenerateDocument(partWith('100mm'), adapter);

    expect(result.features[0].status).toBe('ok');
    expect(result.features[1].status).toBe('error');
    expect(result.features[1].statusMessage).toMatch(/radius/i);
    expect(result.solids[0].volume).toBeCloseTo(50 * 40 * 30, 4);
    expect(result.solids[0].faces).toHaveLength(6);
  });

  it('passes a failed fillet through and ignores a baked failure latch', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = partWith('4mm');
    doc.features[0].status = 'error';
    doc.features[0].statusMessage = 'Skipped because an earlier feature failed.';
    doc.features.splice(1, 0, {
      id: 'feat_bad',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Bad fillet',
      suppressed: false,
      status: 'error',
      statusMessage: 'Skipped because an earlier feature failed.',
      params: { radius: '2mm' },
      refs: { edges: [edgeRef('body_main', 'edge_0')] },
    });
    const result = regenerateDocument(doc, adapter);

    expect(result.features.map((feature) => feature.status)).toEqual(['ok', 'error', 'ok']);
    expect(result.features[1].statusMessage).toMatch(/edge_0/i);
    expect(result.features[1].statusMessage).toMatch(/pick again/i);
    expect(result.features.some((feature) => (feature.statusMessage ?? '').includes('Skipped because'))).toBe(false);
    expect(result.solids[0].volume).toBeGreaterThan(59000);
    expect(result.solids[0].volume).toBeLessThan(60000);
  });

  it('still fillets a preview when an earlier fillet is marked failed', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = partWith('4mm');
    const stored = doc.features[1].refs.edges;
    const edgeRefs = (Array.isArray(stored) ? stored : stored ? [stored] : []).filter(
      (ref): ref is FilletEdgeRef => ref.kind === 'topo',
    );
    doc.features[1] = {
      ...doc.features[1],
      id: 'feat_bad',
      name: 'Bad fillet',
      status: 'error',
      statusMessage: 'Skipped because an earlier feature failed.',
      params: { radius: '2mm' },
      refs: { edges: [edgeRef('body_main', 'edge_0')] },
    };
    const preview = filletPreviewDocument(doc, 4, edgeRefs);
    expect(preview.features.every((feature) => feature.status === undefined && feature.statusMessage === undefined)).toBe(true);
    expect(preview.features.at(-1)?.id).toBe(FILLET_PREVIEW_ID);

    const result = regenerateDocument(preview, adapter);
    const previewReport = result.features.find((feature) => feature.id === FILLET_PREVIEW_ID);
    expect(previewReport?.status).toBe('ok');
    expect(result.features.some((feature) => (feature.statusMessage ?? '').includes('Skipped because'))).toBe(false);
    expect(result.solids[0].volume).toBeGreaterThan(59000);
    expect(result.solids[0].volume).toBeLessThan(60000);
    expect(result.solids[0].edges.some((item) => item.edgeName.includes('/blend('))).toBe(true);
    expect(result.solids[0].edges.some((item) => item.edgeName.startsWith('edge_'))).toBe(false);
  });

  it('fillets an edge by the name drawn on the solid, including a # suffix', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const first = regenerateDocument(partWith('2mm'), adapter);
    const names = first.solids[0].edges.map((edge) => edge.edgeName);
    const shown = names.find((name) => name.includes('#')) ?? names.find((name) => name.startsWith('edge_')) ?? names[0];
    expect(shown).toBeTruthy();
    const doc = partWith('2mm');
    doc.features.push({
      id: 'feat_clicked',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Clicked edge',
      suppressed: false,
      params: { radius: '0.5mm' },
      refs: { edges: [refOnSolid(first.solids[0], shown!)] },
    });
    const second = regenerateDocument(doc, adapter);
    expect(second.features.at(-1)?.status).toBe('ok');
    expect(second.features.at(-1)?.statusMessage ?? '').not.toMatch(/not found/i);
  });

  it('fillets a blend edge by the name the round was given', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = partWith('4mm');
    const first = regenerateDocument(doc, adapter);
    const blend = first.solids[0].edges.find(
      (edge) => edge.edgeName.includes('/blend(') && !edge.isSmooth && !edge.isSeam,
    );
    expect(blend).toBeTruthy();
    doc.features.push({
      id: 'feat_fillet_2',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fillet 2',
      suppressed: false,
      params: { radius: '1mm' },
      refs: { edges: [refOnSolid(first.solids[0], blend!.edgeName)] },
    });
    const second = regenerateDocument(doc, adapter);
    expect(second.features.map((feature) => feature.status === 'error')).toEqual([false, false, false]);
    expect(second.features[2].statusMessage ?? '').not.toMatch(/edge_/);
    expect(second.solids[0].volume).toBeLessThan(first.solids[0].volume - 1);
  });

  it('runs a later extrude when a fillet throws', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('After fillet');
    doc.features = [
      {
        id: boxId,
        type: 'solid.box',
        typeVersion: 1,
        name: 'Box',
        suppressed: false,
        params: { width: '50mm', depth: '40mm', height: '30mm' },
        refs: {},
      },
      {
        id: 'feat_bad',
        type: 'solid.fillet',
        typeVersion: 1,
        name: 'Bad fillet',
        suppressed: false,
        params: { radius: '2mm' },
        refs: { edges: [edgeRef('body_main', 'edge_0')] },
      },
      {
        id: 'pull',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Pull',
        suppressed: false,
        params: {
          face: { body: 'body_main', face: makeFaceName(boxId, 'cap.end') },
          distance: '10',
          span: 'one',
          operation: 'join',
          body: 'body_main',
        },
        refs: {},
      },
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features.map((feature) => feature.status)).toEqual(['ok', 'error', 'ok']);
    expect(result.features[1].statusMessage ?? '').not.toMatch(/Skipped because/);
    expect(result.features.some((feature) => (feature.statusMessage ?? '').includes('Skipped because'))).toBe(false);
    expect(result.solids[0].volume).toBeGreaterThan(79000);
    expect(result.solids[0].volume).toBeLessThan(81000);
  });

  it('marks an unknown feature and still runs the next extrude', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Unknown');
    doc.features = [
      {
        id: boxId,
        type: 'solid.box',
        typeVersion: 1,
        name: 'Box',
        suppressed: false,
        params: { width: '50mm', depth: '40mm', height: '30mm' },
        refs: {},
      },
      {
        id: 'feat_next',
        type: 'solid.future',
        typeVersion: 1,
        name: 'Not a tool yet',
        suppressed: false,
        params: {},
        refs: {},
      },
      {
        id: 'pull',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Pull',
        suppressed: false,
        params: {
          face: { body: 'body_main', face: makeFaceName(boxId, 'cap.end') },
          distance: '10',
          span: 'one',
          operation: 'join',
          body: 'body_main',
        },
        refs: {},
      },
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features.map((feature) => feature.status)).toEqual(['ok', 'error', 'ok']);
    expect(result.features[1].statusMessage).toMatch(/solid\.future/);
    expect(result.features.some((feature) => (feature.statusMessage ?? '').includes('Skipped because'))).toBe(false);
    expect(result.solids[0].volume).toBeGreaterThan(79000);
    expect(result.solids[0].volume).toBeLessThan(81000);
  });

  it('removes a single lump from a multi-profile extrude without deleting its sibling', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument();
    doc.bodies.body_a = {
      id: 'body_a',
      name: 'Body1',
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    };
    doc.features = [
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        refs: {},
        params: {
          plane: 'xy',
          lines: [
            { id: 'a1', start: [0, 0], length: '10', angle: '0 deg' },
            { id: 'a2', start: [10, 0], length: '10', angle: '90 deg' },
            { id: 'a3', start: [10, 10], length: '10', angle: '180 deg' },
            { id: 'a4', start: [0, 10], length: '10', angle: '270 deg' },
            { id: 'b1', start: [40, 0], length: '10', angle: '0 deg' },
            { id: 'b2', start: [50, 0], length: '10', angle: '90 deg' },
            { id: 'b3', start: [50, 10], length: '10', angle: '180 deg' },
            { id: 'b4', start: [40, 10], length: '10', angle: '270 deg' },
          ],
        },
      },
      {
        id: 'ext1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        refs: {},
        outputs: { bodies: ['body_a'] },
        params: {
          body: 'body_a',
          operation: 'new',
          span: 'one',
          distance: '10',
          distance2: '0',
          profiles: [
            { sketch: 'sk1', lines: ['a1', 'a2', 'a3', 'a4'], at: [5, 5], plane: 'xy' },
            { sketch: 'sk1', lines: ['b1', 'b2', 'b3', 'b4'], at: [45, 5], plane: 'xy' },
          ],
        },
      },
    ];

    const both = regenerateDocument(doc, adapter);
    expect(both.solids.map((s) => s.bodyId)).toEqual(['body_a', 'body_a#2']);

    const docDropFirst: DocumentModel = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'rm1',
          type: 'solid.removeBody',
          typeVersion: 1,
          name: 'Remove 1',
          suppressed: false,
          params: { body: 'body_a' },
          refs: { body: { kind: 'body', id: 'body_a' } },
        },
      ],
    };
    const onlySecond = regenerateDocument(docDropFirst, adapter);
    expect(onlySecond.solids.map((s) => s.bodyId)).toEqual(['body_a#2']);

    const docDropSecond: DocumentModel = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'rm2',
          type: 'solid.removeBody',
          typeVersion: 1,
          name: 'Remove 1',
          suppressed: false,
          params: { body: 'body_a#2' },
          refs: { body: { kind: 'body', id: 'body_a#2' } },
        },
      ],
    };
    const onlyFirst = regenerateDocument(docDropSecond, adapter);
    expect(onlyFirst.solids.map((s) => s.bodyId)).toEqual(['body_a']);
  });

  it('writes custom body names into exported STEP and OBJ outputs', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = partWith('10 mm');
    doc.bodies.body_main = {
      id: 'body_main',
      name: 'RenamedHousing',
      color: '#ded8ce',
      visible: true,
      opacity: 1,
    };
    const shapes = buildDocumentShapes(doc, adapter);
    const stepText = adapter.exportShapesToFile(shapes, 'part.step', {
      unit: 'mm',
      name: 'Assembly',
      assembly: true,
    });
    expect(typeof stepText).toBe('string');
    expect(stepText as string).toContain('RenamedHousing');

    const objText = adapter.exportShapesToFile(shapes, 'part.obj');
    expect(typeof objText).toBe('string');
    expect(objText as string).toContain('RenamedHousing');
  });
});
