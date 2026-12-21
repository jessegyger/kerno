import { describe, expect, it } from 'vitest';
import { useDocumentStore } from '../../core/commands/store';
import { createNewDocument } from '../../core/document/types';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { placementOnFace } from '../../sketch/placement';
import { ensureSketchSolver } from '../../sketch/solver';
import { findFaceBinding } from '../../solid/sketchFaceLink';
import { useExtrudeStore } from '../../solid/session';
import { SMLibKernelAdapter, uniqueFaceLabels } from '../adapter';
import { regenerateDocument } from '../regen';

const boxSketch = {
  id: 'sk',
  type: 'sketch',
  typeVersion: 1,
  name: 'Sketch1',
  suppressed: false,
  params: {
    plane: 'xy',
    lines: [
      { id: 'a', start: [0, 0], length: '30', angle: '0 deg' },
      { id: 'b', start: [30, 0], length: '30', angle: '90 deg' },
      { id: 'c', start: [30, 30], length: '30', angle: '180 deg' },
      { id: 'd', start: [0, 30], length: '30', angle: '270 deg' },
    ],
  },
  refs: {},
};

function boxDoc() {
  const doc = createNewDocument('Box');
  doc.features = [
    boxSketch,
    {
      id: 'box',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Extrude1',
      suppressed: false,
      params: {
        profiles: [{ sketch: 'sk', lines: ['a', 'b', 'c', 'd'] }],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: 'body_box',
      },
      refs: {},
    },
  ];
  return doc;
}

describe('face pull', () => {
  it('joins a face outline onto the body as one face where they meet', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    const cap = [[-15, -15], [15, -15], [15, 15], [-15, 15]] as [number, number][];
    doc.features.push(
      outlineSketchFeature('up_sk', [cap], 'xy', place),
      {
        id: 'up',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Up',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('up_sk', 0, cap.length, 'xy', place)],
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'join',
          body: 'body_box',
        },
        refs: {},
      },
    );
    const whole = regenerateDocument(doc, adapter);
    const strip = structuredClone(doc);
    const border = strip.features.find((feature) => feature.id === 'up_sk');
    if (border) {
      border.params = {
        ...border.params,
        outline: [[[-15, -15], [15, -15], [15, -5], [-15, -5]]],
      };
    }
    const partial = regenerateDocument(strip, adapter);
    expect(whole.features.at(-1)?.status).toBe('ok');
    expect(Math.round(whole.solids[0].volume)).toBe(18000);
    expect(whole.solids[0].faces).toHaveLength(6);
    expect(whole.solids[0].edges).toHaveLength(12);
    expect(partial.features.at(-1)?.status).toBe('ok');
    expect(Math.round(partial.solids[0].volume)).toBe(12000);
    expect(partial.solids[0].faces).toHaveLength(8);
    expect(partial.solids[0].edges).toHaveLength(18);
  });

  it('grows and shrinks a face without splitting the walls', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const grown = boxDoc();
    grown.features.push(facePull('10', 'join'));
    const up = regenerateDocument(grown, adapter);
    expect(up.features.at(-1)?.status).toBe('ok');
    expect(Math.round(up.solids[0].volume)).toBe(18000);
    expect(up.solids[0].faces).toHaveLength(6);

    const shrunk = boxDoc();
    shrunk.features.push(facePull('-5', 'cut'));
    const down = regenerateDocument(shrunk, adapter);
    expect(down.features.at(-1)?.status).toBe('ok');
    expect(Math.round(down.solids[0].volume)).toBe(4500);
    expect(down.solids[0].faces).toHaveLength(6);
  });

  it('joins the two outer parts of rectangles drawn on a face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    doc.features.push({
      id: 'onface',
      type: 'sketch',
      typeVersion: 1,
      name: 'OnFace',
      suppressed: false,
        params: {
        plane: 'xy',
        placement: place,
        lines: [],
        outline: [
          [[-12, -8], [-4, -8], [-4, 8], [-12, 8]],
          [[4, -8], [12, -8], [12, 8], [4, 8]],
        ],
        host: { body: 'body_box', face: 'box/xy.cap.end' },
      },
      refs: {},
    });
    doc.features.push({
      id: 'bosses',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Bosses',
      suppressed: false,
      params: {
        profiles: [
          outlineProfileRef('onface', 0, 4, 'xy', place),
          outlineProfileRef('onface', 1, 4, 'xy', place),
        ],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    expect(result.solids).toHaveLength(1);
    expect(Math.round(result.solids[0].volume)).toBe(11560);
  });

  it('extends the outer walls of a face border in one piece', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    doc.features.push({
      id: 'onface',
      type: 'sketch',
      typeVersion: 1,
      name: 'OnFace',
      suppressed: false,
        params: {
          plane: 'xy',
          placement: place,
          lines: [],
          outline: [[[-5, -5], [5, -5], [5, 5], [-5, 5]]],
          host: { body: 'body_box', face: 'box/xy.cap.end' },
        },
      refs: {},
    });
    doc.features.push({
      id: 'pipe',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Pipe',
      suppressed: false,
      params: {
        face: { body: 'body_box', face: 'box/xy.cap.end' },
        profiles: [outlineProfileRef('onface', 0, 4, 'xy', place)],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    expect(Math.round(result.solids[0].volume)).toBe(17000);
    expect(result.solids[0].faces.some((face) => zSpan(face.positions) > 18)).toBe(true);
  });

  it('cuts the face outline the same way a sketch cut removes material', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    const pocketUv = [
      [-15, -15],
      [15, -15],
      [15, 15],
      [-15, 15],
    ] as [number, number][];
    doc.features.push(outlineSketchFeature('pocket_sk', [pocketUv], 'xy', place), {
      id: 'pocket',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Pocket',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('pocket_sk', 0, pocketUv.length, 'xy', place)],
        distance: '-4',
        distance2: '0',
        span: 'one',
        operation: 'cut',
        body: 'body_box',
      },
      refs: {},
    });
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    expect(Math.round(result.solids[0].volume)).toBe(5400);
    expect(result.solids[0].faces).toHaveLength(6);
  });

  it('raises one side of a face split by a line without a seam on the shared wall', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    const halfUv = [
      [-15, 0],
      [15, 0],
      [15, 15],
      [-15, 15],
    ] as [number, number][];
    doc.features.push(outlineSketchFeature('half_sk', [halfUv], 'xy', place), {
      id: 'half',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Half',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('half_sk', 0, halfUv.length, 'xy', place)],
        distance: '8',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    expect(Math.round(result.solids[0].volume)).toBe(12600);
    const tops = result.solids[0].faces.filter((face) => averageNormal(face.normals)[2] > 0.9 && zSpan(face.positions) < 1);
    expect(tops).toHaveLength(2);
    expect(tops.every((face) => face.faceName === 'box/xy.cap.end')).toBe(true);
    const posY = result.solids[0].faces.filter((face) => averageNormal(face.normals)[1] > 0.9);
    expect(posY).toHaveLength(1);
    expect(zSpan(posY[0].positions)).toBeGreaterThan(16);
  });

  it('leaves an unnamed face unnamed and does not suffix a copied name', () => {
    expect(uniqueFaceLabels(['cap', 'side', 'cap', null])).toEqual(['cap', 'side', 'cap', '']);
    expect(uniqueFaceLabels(['cap', 'side', 'cap', null]).join(' ')).not.toMatch(/face_\d|#\d/);
  });

  it('warns when a rebuild split the pulled face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    const halfUv = [
      [-15, 0],
      [15, 0],
      [15, 15],
      [-15, 15],
    ] as [number, number][];
    doc.features.push(outlineSketchFeature('half_sk', [halfUv], 'xy', place), {
      id: 'half',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Half',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('half_sk', 0, halfUv.length, 'xy', place)],
        distance: '8',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });
    const split = regenerateDocument(doc, adapter);
    expect(split.features.at(-1)?.status).toBe('ok');
    const tops = split.solids[0].faces.filter((face) => averageNormal(face.normals)[2] > 0.9 && zSpan(face.positions) < 1);
    expect(tops.length).toBeGreaterThan(1);
    const piece = tops[tops.length - 1];
    const signature = piece.signature;
    expect(piece.faceName).not.toMatch(/^face_\d|#\d/);
    expect(signature).toBeTruthy();
    if (!signature) return;
    const pulled = regenerateDocument(
      {
        ...doc,
        features: [
          ...doc.features,
          {
            id: 'pull',
            type: 'solid.extrude',
            typeVersion: 1,
            name: 'Pull',
            suppressed: false,
            params: {
              face: { body: 'body_box', face: piece.faceName },
              distance: '4',
              distance2: '0',
              span: 'one',
              operation: 'join',
              body: 'body_box',
            },
            refs: {
              face: {
                kind: 'topo',
                body: 'body_box',
                name: piece.faceName,
                signature,
                policy: 'best',
              },
            },
          },
        ],
      },
      adapter,
    );
    const report = pulled.features.at(-1);
    expect(report?.status).toBe('warning');
    expect(report?.statusMessage ?? '').toMatch(/split/i);
    expect(report?.statusMessage ?? '').not.toMatch(/face_\d|reference lost|not found/i);
    expect(pulled.solids[0].volume).toBeGreaterThan(split.solids[0].volume);
  });

  it('cuts a middle band on a face all the way through', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const cutAt = (distance: string) => {
      const doc = boxDoc();
      const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
      const slotUv = [[-5, -15], [5, -15], [5, 15], [-5, 15]] as [number, number][];
      doc.features.push(outlineSketchFeature('slot_sk', [slotUv], 'xy', place), {
        id: 'slot',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Slot',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('slot_sk', 0, slotUv.length, 'xy', place)],
          distance,
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_box',
        },
        refs: {},
      });
      return regenerateDocument(doc, adapter);
    };
    const through = cutAt('-10');
    expect(through.features.at(-1)?.status).toBe('ok');
    expect(through.solids.map((solid) => solid.bodyId).sort()).toEqual(['body_box', 'body_box#2']);
    expect(through.solids.map((solid) => Math.round(solid.volume)).sort()).toEqual([3000, 3000]);

    // Stopping a hundredth short of the far face used to leave a sheet.
    const almost = cutAt('-9.99');
    expect(almost.solids.map((solid) => solid.bodyId).sort()).toEqual(['body_box', 'body_box#2']);
    expect(almost.solids.reduce((sum, solid) => sum + solid.volume, 0)).toBeCloseTo(6000, 0);

    const pocket = cutAt('-5');
    expect(pocket.solids).toHaveLength(1);
    expect(Math.round(pocket.solids[0].volume)).toBe(7500);
  });

  it('lists each piece when a cut breaks one solid into two', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    const slotUv = [
      [10, -5],
      [20, -5],
      [20, 35],
      [10, 35],
    ] as [number, number][];
    doc.features.push(outlineSketchFeature('slot_sk', [slotUv], 'xy'), {
      id: 'slot',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Slot',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('slot_sk', 0, slotUv.length, 'xy')],
        distance: '30',
        distance2: '0',
        span: 'one',
        operation: 'cut',
        body: 'body_box',
      },
      refs: {},
    });
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    expect(result.solids.map((solid) => solid.bodyId)).toEqual(['body_box', 'body_box#2']);
    expect(result.solids).toHaveLength(2);
    const volumes = result.solids.map((solid) => Math.round(solid.volume)).sort((a, b) => a - b);
    expect(volumes).toEqual([3000, 3000]);
    expect(result.features.at(-1)?.bodyIds).toEqual(['body_box', 'body_box#2']);
  });

  it('cuts a hole in the other solid when the profile is driven through it', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    doc.features.push(...boxAt('body_high', 30));
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    doc.features.push(...squareCut('hole', place, '40', 'cut', 'body_box'));
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    const byId = new Map(result.solids.map((solid) => [solid.bodyId, Math.round(solid.volume)]));
    expect(byId.get('body_box')).toBe(9000);
    expect(byId.get('body_high')).toBe(8000);
  });

  it('keeps cutting the next solid when a join is driven back through the source', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    doc.features.push(...boxAt('body_low', -20));
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    doc.features.push(...squareCut('hole', place, '-25', 'join', 'body_box'));
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    const byId = new Map(result.solids.map((solid) => [solid.bodyId, Math.round(solid.volume)]));
    expect(byId.get('body_box')).toBe(10500);
    expect(byId.get('body_low')).toBe(8500);
  });

  it('cuts the next solid all the way through when a join lands on its far side', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    doc.features.push(...boxAt('body_low', -10));
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    doc.features.push(...squareCut('hole', place, '-20', 'join', 'body_box'));
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    const byId = new Map(result.solids.map((solid) => [solid.bodyId, Math.round(solid.volume)]));
    expect(byId.get('body_box')).toBe(10000);
    expect(byId.get('body_low')).toBe(8000);
  });

  it('cuts through the next solid when the tool only meets its near face', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    doc.features.push(...boxAt('body_side', 0, 40));
    const place = placementOnFace([30, 15, 5], [1, 0, 0]).placement;
    doc.features.push(...squareCut('hole', place, '10', 'cut', 'body_box', [[-3, -3], [3, -3], [3, 3], [-3, 3]]));
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    const byId = new Map(result.solids.map((solid) => [solid.bodyId, Math.round(solid.volume)]));
    expect(byId.get('body_box')).toBe(9000);
    expect(byId.get('body_side')).toBe(7920);

    doc.features.push({
      id: 'far-sketch',
      type: 'sketch',
      typeVersion: 1,
      name: 'Far',
      suppressed: false,
      params: {
        plane: 'yz',
        lines: [{ id: 'only', start: [-8, 0], length: '16', angle: '0 deg' }],
        placement: placementOnFace([0, 15, 5], [-1, 0, 0]).placement,
        outline: [[[-15, -5], [15, -5], [15, 5], [-15, 5]]],
      },
      refs: {},
    });
    const again = regenerateDocument(doc, adapter);
    const after = new Map(again.solids.map((solid) => [solid.bodyId, Math.round(solid.volume)]));
    expect(after.get('body_box')).toBe(9000);
    expect(after.get('body_side')).toBe(7920);
  });

  it('joins onto the source without cutting a solid the boss only passes through', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    doc.features.push(...boxAt('body_high', 30));
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    doc.features.push(...squareCut('boss', place, '40', 'join', 'body_box'));
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    const byId = new Map(result.solids.map((solid) => [solid.bodyId, Math.round(solid.volume)]));
    expect(byId.get('body_box')).toBe(13000);
    expect(byId.get('body_high')).toBe(9000);
  });

  it('fills a square hole when an inner wall is pulled across the gap', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Hole');
    doc.features = [
      {
        id: 'sk',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'a', start: [0, 0], length: '40', angle: '0 deg' },
            { id: 'b', start: [40, 0], length: '40', angle: '90 deg' },
            { id: 'c', start: [40, 40], length: '40', angle: '180 deg' },
            { id: 'd', start: [0, 40], length: '40', angle: '270 deg' },
          ],
        },
        refs: {},
      },
      {
        id: 'box',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk', lines: ['a', 'b', 'c', 'd'] }],
          distance: '40',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_box',
        },
        refs: {},
      },
    ];
    doc.features.push(...squareCut('hole', placementOnFace([20, 20, 40], [0, 0, 1]).placement, '-40', 'cut', 'body_box'));
    const holed = regenerateDocument(doc, adapter);
    expect(holed.features.at(-1)?.statusMessage ?? holed.features.at(-1)?.status).toBe('ok');
    expect(holed.solids).toHaveLength(1);
    expect(Math.round(holed.solids[0].volume)).toBe(60000);

    const place = placementOnFace([15, 20, 20], [1, 0, 0]).placement;
    const closeUv = [[-5, -20], [5, -20], [5, 20], [-5, 20]] as [number, number][];
    doc.features.push(outlineSketchFeature('close_sk', [closeUv], 'yz', place), {
      id: 'close',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Close',
      suppressed: false,
      params: {
        profiles: [outlineProfileRef('close_sk', 0, closeUv.length, 'yz', place)],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });
    const closed = regenerateDocument(doc, adapter);
    expect(closed.features.at(-1)?.statusMessage ?? closed.features.at(-1)?.status).toBe('ok');
    expect(closed.solids).toHaveLength(1);
    expect(Math.round(closed.solids[0].volume)).toBe(64000);
    expect(closed.solids[0].faces).toHaveLength(6);
    expect(closed.solids[0].edges).toHaveLength(12);

    const nearly = structuredClone(doc);
    const nearlyFeature = nearly.features.at(-1);
    if (nearlyFeature) nearlyFeature.params.distance = '9.98';
    const short = regenerateDocument(nearly, adapter);
    expect(short.features.at(-1)?.statusMessage ?? short.features.at(-1)?.status).toBe('ok');
    expect(Math.round(short.solids[0].volume)).toBe(64000);
    expect(short.solids[0].faces).toHaveLength(6);
    expect(short.solids[0].edges).toHaveLength(12);

    const gap = structuredClone(doc);
    const gapFeature = gap.features.at(-1);
    if (gapFeature) gapFeature.params.distance = '9.5';
    const stepped = regenerateDocument(gap, adapter);
    expect(Math.round(stepped.solids[0].volume)).toBe(63800);
    expect(stepped.solids[0].faces.length).toBeGreaterThan(6);
  });

  it('moves a filleted face and the blends on its boundary', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const base = regenerateDocument(boxDoc(), adapter);
    const solid = base.solids[0];
    const edges = [...solid.nameTable.edges.entries()].map(([name, entry]) => ({
      kind: 'topo' as const,
      body: solid.bodyId,
      name,
      signature: entry.signature,
      policy: 'best' as const,
    }));
    expect(edges).toHaveLength(12);
    const filleted = boxDoc();
    filleted.features.push({
      id: 'round',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Round',
      suppressed: false,
      params: { radius: '2' },
      refs: { edges },
    });
    const rounded = regenerateDocument(filleted, adapter);
    expect(rounded.features.at(-1)?.statusMessage ?? rounded.features.at(-1)?.status).toBe('ok');
    const before = rounded.solids[0];
    expect(before.faces).toHaveLength(26);
    const topBlend = [...before.faces].filter((face) => face.filletRadius != null).sort((a, b) => avgZ(b) - avgZ(a))[0];
    const pulled = structuredClone(filleted);
    pulled.features.push(facePull('4', 'join'));
    const grown = regenerateDocument(pulled, adapter);
    expect(grown.features.at(-1)?.statusMessage ?? grown.features.at(-1)?.status).toBe('ok');
    const after = grown.solids[0];
    expect(after.faces).toHaveLength(26);
    const movedBlend = after.faces.find((face) => face.faceName === topBlend.faceName);
    expect(movedBlend?.filletRadius).toBeCloseTo(2, 1);
    expect(avgZ(movedBlend!) - avgZ(topBlend)).toBeCloseTo(4, 0);
    const silhouette = 30 * 30 - (4 - Math.PI) * 2 * 2;
    expect(after.volume - before.volume).toBeCloseTo(silhouette * 4, 0);
    const top = after.faces
      .filter((face) => face.geomType === 'plane' && averageNormal(face.normals)[2] > 0.9)
      .sort((a, b) => avgZ(b) - avgZ(a))[0];
    expect(avgZ(top)).toBeCloseTo(14, 0);
    expect(meshArea(top)).toBeCloseTo(26 * 26, 0);
    const right = after.faces.filter((face) => face.geomType === 'plane' && averageNormal(face.normals)[0] > 0.9);
    expect(right).toHaveLength(1);
    expect(meshArea(right[0])).toBeCloseTo(26 * 10, -1);
    const rightZ = zLimits(right[0].positions);
    expect(rightZ.min).toBeCloseTo(2, 0);
    expect(rightZ.max).toBeCloseTo(12, 0);
    const upright = after.faces.filter(
      (face) => face.geomType === 'cylinder' && face.filletRadius != null && Math.abs(averageNormal(face.normals)[2]) < 0.2,
    );
    expect(upright).toHaveLength(4);
    for (const face of upright) {
      const z = zLimits(face.positions);
      expect(z.max - z.min).toBeGreaterThan(9);
    }
    for (const face of after.faces) {
      if (face.filletRadius != null) expect(face.filletRadius).toBeCloseTo(2, 1);
    }

    const cutDoc = structuredClone(filleted);
    cutDoc.features.push(facePull('-1', 'cut'));
    const shrunk = regenerateDocument(cutDoc, adapter);
    expect(shrunk.features.at(-1)?.statusMessage ?? shrunk.features.at(-1)?.status).toBe('ok');
    expect(shrunk.solids[0].faces).toHaveLength(26);
    expect(before.volume - shrunk.solids[0].volume).toBeCloseTo(silhouette, 0);
    const lowBlend = shrunk.solids[0].faces.find((face) => face.faceName === topBlend.faceName);
    expect(lowBlend?.filletRadius).toBeCloseTo(2, 1);
    expect(avgZ(lowBlend!) - avgZ(topBlend)).toBeCloseTo(-1, 0);
  });

  it('extrudes a sketch of the flat middle and leaves the fillets where they are', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const base = regenerateDocument(boxDoc(), adapter);
    const edges = [...base.solids[0].nameTable.edges.entries()].map(([name, entry]) => ({
      kind: 'topo' as const,
      body: base.solids[0].bodyId,
      name,
      signature: entry.signature,
      policy: 'best' as const,
    }));
    const filleted = boxDoc();
    filleted.features.push({
      id: 'round',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Round',
      suppressed: false,
      params: { radius: '2' },
      refs: { edges },
    });
    const rounded = regenerateDocument(filleted, adapter);
    expect(rounded.features.at(-1)?.statusMessage ?? rounded.features.at(-1)?.status).toBe('ok');
    const before = rounded.solids[0];
    const filletTop = Math.max(...before.faces.filter((face) => face.filletRadius != null).map(avgZ));
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    const square = [[-8, -8], [8, -8], [8, 8], [-8, 8]] as [number, number][];
    const sketched = structuredClone(filleted);
    sketched.features.push(
      outlineSketchFeature('inner', [square], 'xy', place),
      {
        id: 'boss',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Boss',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('inner', 0, square.length, 'xy', place)],
          distance: '4',
          distance2: '0',
          span: 'one',
          operation: 'join',
          body: 'body_box',
        },
        refs: {},
      },
    );
    const result = regenerateDocument(sketched, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    expect(result.solids).toHaveLength(1);
    expect(result.solids[0].volume - before.volume).toBeCloseTo(16 * 16 * 4, 0);
    const filletTopAfter = Math.max(...result.solids[0].faces.filter((face) => face.filletRadius != null).map(avgZ));
    expect(filletTopAfter).toBeCloseTo(filletTop, 0);
    for (const face of result.solids[0].faces) {
      if (face.filletRadius != null) expect(face.filletRadius).toBeCloseTo(2, 1);
    }
  });

  it('moves a chamfered cube face and keeps the chamfers', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const sm = await import('@classcad/smlibwasm');
    const box = sm.Box(30, 30, 30);
    const top = [...box.faces()].find((face) => face.isPlanar && face.normalAt().z > 0.9);
    const side = [...box.faces()].find((face) => face.isPlanar && face.normalAt().x > 0.9);
    if (!top || !side) throw new Error('box has no top face');
    const named = box.named('cap', { faces: [top] }).named('side', { faces: [side] });
    const chamfered = named.chamfer([...named.edges()], 3);
    const beforeTop = [...chamfered.faces()].find((face) => face.name === 'cap');
    if (!beforeTop) throw new Error('chamfer dropped the face name');
    const beforeZ = beforeTop.interiorPoint().z;
    const beforeArea = beforeTop.area;
    const beforeCount = [...chamfered.faces()].length;
    const silhouette = 30 * 30 - 2 * 3 * 3;
    const grown = adapter.offsetNamedFace(chamfered, 'cap', 8).part;
    const cap = [...grown.faces()].find((face) => face.name === 'cap');
    expect(cap).toBeTruthy();
    expect([...grown.faces()].length).toBe(beforeCount);
    expect(cap!.area).toBeCloseTo(beforeArea, 0);
    expect(cap!.interiorPoint().z).toBeCloseTo(beforeZ + 8, 1);
    expect(grown.volume - chamfered.volume).toBeCloseTo(silhouette * 8, 0);
    const rightWalls = [...grown.faces()].filter((face) => face.isPlanar && face.normalAt().x > 0.9);
    expect(rightWalls).toHaveLength(1);
    expect(rightWalls[0].area).toBeCloseTo(24 * 32, 0);
    const uprightChamfers = [...grown.faces()].filter((face) => {
      if (!face.isPlanar) return false;
      const normal = face.normalAt();
      return Math.abs(normal.z) < 0.2 && Math.abs(Math.abs(normal.x) - Math.abs(normal.y)) < 0.05;
    });
    expect(uprightChamfers).toHaveLength(4);
    for (const face of uprightChamfers) expect(face.area).toBeCloseTo(32 * 3 * Math.SQRT2, 0);
    const shrunk = adapter.offsetNamedFace(chamfered, 'cap', -4).part;
    const low = [...shrunk.faces()].find((face) => face.name === 'cap');
    expect(low!.area).toBeCloseTo(beforeArea, 0);
    expect(low!.interiorPoint().z).toBeCloseTo(beforeZ - 4, 1);
    expect(chamfered.volume - shrunk.volume).toBeCloseTo(silhouette * 4, 0);
    expect([...shrunk.faces()].length).toBe(beforeCount);
    const beforeSide = [...chamfered.faces()].find((face) => face.name === 'side');
    if (!beforeSide) throw new Error('chamfer dropped the side face');
    const sideOut = adapter.offsetNamedFace(chamfered, 'side', 6).part;
    const sideFace = [...sideOut.faces()].find((face) => face.name === 'side');
    expect(sideFace!.area).toBeCloseTo(beforeSide.area, 0);
    expect(sideFace!.interiorPoint().x).toBeCloseTo(beforeSide.interiorPoint().x + 6, 1);
    expect(sideOut.volume - chamfered.volume).toBeCloseTo(silhouette * 6, 0);
    expect([...sideOut.faces()].length).toBe(beforeCount);
  });

  it('keeps each side of a filleted cube one face after the pull', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    doc.features[1].params = { ...doc.features[1].params, distance: '30' };
    const base = regenerateDocument(doc, adapter);
    const solid = base.solids[0];
    const edges = [...solid.nameTable.edges.entries()].map(([name, entry]) => ({
      kind: 'topo' as const,
      body: solid.bodyId,
      name,
      signature: entry.signature,
      policy: 'best' as const,
    }));
    const filleted = structuredClone(doc);
    filleted.features.push({
      id: 'round',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Round',
      suppressed: false,
      params: { radius: '5' },
      refs: { edges },
    });
    const pulled = structuredClone(filleted);
    pulled.features.push(facePull('12', 'join'));
    const grown = regenerateDocument(pulled, adapter);
    expect(grown.features.at(-1)?.status).toBe('ok');
    const faces = grown.solids[0].faces;
    expect(faces).toHaveLength(26);
    for (const axis of [0, 1] as const) {
      for (const sign of [1, -1]) {
        const walls = faces.filter((face) => face.geomType === 'plane' && averageNormal(face.normals)[axis] * sign > 0.9);
        expect(walls).toHaveLength(1);
        const span = zLimits(walls[0].positions);
        expect(span.max - span.min).toBeGreaterThan(30);
      }
    }
    const upright = faces.filter(
      (face) => face.geomType === 'cylinder' && Math.abs(averageNormal(face.normals)[2]) < 0.2,
    );
    expect(upright).toHaveLength(4);
    for (const face of upright) {
      const span = zLimits(face.positions);
      expect(span.max - span.min).toBeGreaterThan(30);
    }
  });
});

function boxAt(bodyId: string, z: number, x = 0) {
  const sketchId = `${bodyId}_sk`;
  const uv = [[0, 0], [30, 0], [30, 30], [0, 30]] as [number, number][];
  const place = { origin: [x, 0, z] as [number, number, number], x: [1, 0, 0] as [number, number, number], y: [0, 1, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
  return [
    outlineSketchFeature(sketchId, [uv], 'xy', place),
    {
      id: bodyId,
      type: 'solid.extrude',
      typeVersion: 1,
      name: bodyId,
      suppressed: false,
      params: {
        profiles: [outlineProfileRef(sketchId, 0, uv.length, 'xy', place)],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: bodyId,
      },
      refs: {},
    },
  ];
}

function squareCut(
  id: string,
  place: ReturnType<typeof placementOnFace>['placement'],
  distance: string,
  operation: 'join' | 'cut',
  body: string,
  uv: [number, number][] = [[-5, -5], [5, -5], [5, 5], [-5, 5]],
) {
  const sketchId = `${id}_sk`;
  return [
    outlineSketchFeature(sketchId, [uv], 'xy', place),
    {
      id,
      type: 'solid.extrude',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        profiles: [outlineProfileRef(sketchId, 0, uv.length, 'xy', place)],
        distance,
        distance2: '0',
        span: 'one',
        operation,
        body,
      },
      refs: {},
    },
  ];
}

function facePull(distance: string, operation: 'join' | 'cut') {
  return {
    id: 'pull',
    type: 'solid.extrude',
    typeVersion: 1,
    name: 'Pull',
    suppressed: false,
    params: {
      face: { body: 'body_box', face: 'box/xy.cap.end' },
      distance,
      distance2: '0',
      span: 'one',
      operation,
      body: 'body_box',
    },
    refs: {},
  };
}

function averageNormal(normals: Float32Array): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < normals.length; i += 3) {
    x += normals[i];
    y += normals[i + 1];
    z += normals[i + 2];
  }
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function avgZ(face: { positions: Float32Array }): number {
  let z = 0;
  let count = 0;
  for (let i = 2; i < face.positions.length; i += 3) {
    z += face.positions[i];
    count += 1;
  }
  return z / count;
}

function meshArea(face: { positions: Float32Array; indices: Uint32Array }): number {
  let area = 0;
  const p = face.positions;
  const idx = face.indices;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    const ux = p[b] - p[a];
    const uy = p[b + 1] - p[a + 1];
    const uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a];
    const vy = p[c + 1] - p[a + 1];
    const vz = p[c + 2] - p[a + 2];
    area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return area;
}

function zLimits(positions: Float32Array) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    if (positions[i] < min) min = positions[i];
    if (positions[i] > max) max = positions[i];
  }
  return { min, max };
}

function zSpan(positions: Float32Array) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 2; i < positions.length; i += 3) {
    if (positions[i] < min) min = positions[i];
    if (positions[i] > max) max = positions[i];
  }
  return max - min;
}

function faceCentroid(face: { positions: Float32Array }): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  let count = 0;
  for (let i = 0; i + 2 < face.positions.length; i += 3) {
    x += face.positions[i];
    y += face.positions[i + 1];
    z += face.positions[i + 2];
    count += 1;
  }
  return [x / count, y / count, z / count];
}

function faceNormal(face: { normals: Float32Array }): [number, number, number] {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i + 2 < face.normals.length; i += 3) {
    x += face.normals[i];
    y += face.normals[i + 1];
    z += face.normals[i + 2];
  }
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

function axisExtent(solid: { faces: { positions: Float32Array }[] }, axis: 0 | 1 | 2) {
  let min = Infinity;
  let max = -Infinity;
  for (const face of solid.faces) {
    for (let i = axis; i < face.positions.length; i += 3) {
      if (face.positions[i] < min) min = face.positions[i];
      if (face.positions[i] > max) max = face.positions[i];
    }
  }
  return { min, max };
}

describe('pulling several faces at once', () => {
  it('grows two opposite outside faces of one box outward together', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    const built = regenerateDocument(doc, adapter);
    const solid = built.solids[0];
    const sides = solid.faces
      .map((face) => ({ face, at: faceCentroid(face), normal: faceNormal(face) }))
      .filter((item) => Math.abs(item.normal[0]) > 0.9);
    const pos = sides.find((item) => item.normal[0] > 0);
    const neg = sides.find((item) => item.normal[0] < 0);
    expect(pos && neg).toBeTruthy();
    doc.features.push({
      id: 'both',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Both',
      suppressed: false,
      params: {
        faces: [
          { body: 'body_box', face: pos!.face.faceName, at: pos!.at },
          { body: 'body_box', face: neg!.face.faceName, at: neg!.at },
        ],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });
    const pulled = regenerateDocument(doc, adapter);
    expect(pulled.features.at(-1)?.statusMessage ?? pulled.features.at(-1)?.status).toBe('ok');
    // 30×30×10 box, ten millimetres added on both X faces: 50×30×10.
    expect(Math.round(pulled.solids[0].volume)).toBe(15000);
    const span = axisExtent(pulled.solids[0], 0);
    expect(span.min).toBeLessThan(-5);
    expect(span.max).toBeGreaterThan(35);
  });

  it('grows two inside faces of one body inward together', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    doc.features[1] = {
      ...doc.features[1],
      params: { ...doc.features[1].params, distance: '30' },
    };
    const place = placementOnFace([15, 15, 30], [0, 0, 1]).placement;
    doc.features.push(
      outlineSketchFeature('hole_sk', [[[-5, -5], [5, -5], [5, 5], [-5, 5]]], 'xy', place),
      {
        id: 'hole',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Hole',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('hole_sk', 0, 4, 'xy', place)],
          distance: '-30',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_box',
        },
        refs: {},
      },
    );
    const holed = regenerateDocument(doc, adapter);
    expect(holed.features.at(-1)?.status).toBe('ok');
    expect(Math.round(holed.solids[0].volume)).toBe(24000);
    const walls = holed.solids[0].faces
      .map((face) => ({ face, at: faceCentroid(face), normal: faceNormal(face) }))
      .filter((item) => Math.abs(item.normal[0]) > 0.9 && item.at[0] > 5 && item.at[0] < 25);
    expect(walls).toHaveLength(2);
    doc.features.push({
      id: 'inward',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Inward',
      suppressed: false,
      params: {
        faces: walls.map((item) => ({ body: 'body_box', face: item.face.faceName, at: item.at })),
        distance: '2',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });
    const pulled = regenerateDocument(doc, adapter);
    expect(pulled.features.at(-1)?.statusMessage ?? pulled.features.at(-1)?.status).toBe('ok');
    // Each wall moves 2 mm into the 10 mm hole. One wall alone would add 600.
    expect(Math.round(pulled.solids[0].volume)).toBe(25200);
    const span = axisExtent(pulled.solids[0], 0);
    expect(span.min).toBeGreaterThan(-1);
    expect(span.max).toBeLessThan(31);
  });

  it('pulls one face on each of two bodies', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Two');
    const sketch = (id: string, x: number) => ({
      id,
      type: 'sketch',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [
          { id: 'a', start: [x, 0], length: '30', angle: '0 deg' },
          { id: 'b', start: [x + 30, 0], length: '30', angle: '90 deg' },
          { id: 'c', start: [x + 30, 30], length: '30', angle: '180 deg' },
          { id: 'd', start: [x, 30], length: '30', angle: '270 deg' },
        ],
      },
      refs: {},
    });
    const extrude = (id: string, sketchId: string, body: string) => ({
      id,
      type: 'solid.extrude',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        profiles: [{ sketch: sketchId, lines: ['a', 'b', 'c', 'd'] }],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body,
      },
      refs: {},
    });
    doc.features = [
      sketch('sk_a', 0),
      extrude('ex_a', 'sk_a', 'body_a'),
      sketch('sk_b', 80),
      extrude('ex_b', 'sk_b', 'body_b'),
    ];
    const built = regenerateDocument(doc, adapter);
    expect(built.solids).toHaveLength(2);
    const capOf = (bodyId: string) => {
      const solid = built.solids.find((item) => item.bodyId === bodyId)!;
      const caps = solid.faces
        .map((face) => ({ face, at: faceCentroid(face), normal: faceNormal(face) }))
        .filter((item) => item.normal[2] > 0.9);
      return caps.sort((a, b) => b.at[2] - a.at[2])[0];
    };
    const capA = capOf('body_a');
    const capB = capOf('body_b');
    doc.features.push({
      id: 'both',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Both',
      suppressed: false,
      params: {
        faces: [
          { body: 'body_a', face: capA.face.faceName, at: capA.at },
          { body: 'body_b', face: capB.face.faceName, at: capB.at },
        ],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_a',
      },
      refs: {},
    });
    const pulled = regenerateDocument(doc, adapter);
    expect(pulled.features.at(-1)?.statusMessage ?? pulled.features.at(-1)?.status).toBe('ok');
    expect(pulled.solids).toHaveLength(2);
    for (const solid of pulled.solids) {
      expect(Math.round(solid.volume)).toBe(18000);
      expect(axisExtent(solid, 2).max).toBeGreaterThan(18);
    }
  });

  it('cuts a face swept into another body and leaves the source body', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Cut');
    const sketch = (id: string, x: number) => ({
      id,
      type: 'sketch',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [
          { id: 'a', start: [x, 0], length: '30', angle: '0 deg' },
          { id: 'b', start: [x + 30, 0], length: '30', angle: '90 deg' },
          { id: 'c', start: [x + 30, 30], length: '30', angle: '180 deg' },
          { id: 'd', start: [x, 30], length: '30', angle: '270 deg' },
        ],
      },
      refs: {},
    });
    const extrude = (id: string, sketchId: string, body: string) => ({
      id,
      type: 'solid.extrude',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        profiles: [{ sketch: sketchId, lines: ['a', 'b', 'c', 'd'] }],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body,
      },
      refs: {},
    });
    doc.features = [sketch('sk_a', 0), extrude('ex_a', 'sk_a', 'body_a'), sketch('sk_b', 40), extrude('ex_b', 'sk_b', 'body_b')];
    const built = regenerateDocument(doc, adapter);
    const source = built.solids.find((item) => item.bodyId === 'body_a')!;
    const side = source.faces
      .map((face) => ({ face, at: faceCentroid(face), normal: faceNormal(face) }))
      .filter((item) => item.normal[0] > 0.9)
      .sort((a, b) => b.at[0] - a.at[0])[0];
    doc.features.push({
      id: 'into',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Into',
      suppressed: false,
      params: {
        face: { body: 'body_a', face: side.face.faceName },
        distance: '20',
        distance2: '0',
        span: 'one',
        operation: 'cut',
        body: 'body_a',
      },
      refs: {},
    });
    const pulled = regenerateDocument(doc, adapter);
    expect(pulled.features.at(-1)?.statusMessage ?? pulled.features.at(-1)?.status).toBe('ok');
    const kept = pulled.solids.find((item) => item.bodyId === 'body_a')!;
    const cut = pulled.solids.find((item) => item.bodyId === 'body_b')!;
    expect(Math.round(kept.volume)).toBe(9000);
    expect(axisExtent(kept, 0).max).toBeLessThan(31);
    expect(Math.round(cut.volume)).toBe(6000);
    expect(axisExtent(cut, 0).min).toBeGreaterThan(45);
  });

  it('commits a side face pushed into another body as a cut, and leaves the source sketch', async () => {
    await ensureSketchSolver();
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Cut');
    const sketch = (id: string, x: number) => ({
      id,
      type: 'sketch',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [
          { id: 'a', start: [x, 0], length: '30', angle: '0 deg' },
          { id: 'b', start: [x + 30, 0], length: '30', angle: '90 deg' },
          { id: 'c', start: [x + 30, 30], length: '30', angle: '180 deg' },
          { id: 'd', start: [x, 30], length: '30', angle: '270 deg' },
        ],
      },
      refs: {},
    });
    const extrude = (id: string, sketchId: string, body: string) => ({
      id,
      type: 'solid.extrude',
      typeVersion: 1,
      name: id,
      suppressed: false,
      params: {
        profiles: [{ sketch: sketchId, lines: ['a', 'b', 'c', 'd'] }],
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'new',
        body,
      },
      refs: {},
    });
    doc.features = [sketch('sk_a', 0), extrude('ex_a', 'sk_a', 'body_a'), sketch('sk_b', 40), extrude('ex_b', 'sk_b', 'body_b')];
    const built = regenerateDocument(doc, adapter);
    const source = built.solids.find((item) => item.bodyId === 'body_a')!;
    const side = source.faces
      .map((face) => ({ face, at: faceCentroid(face), normal: faceNormal(face) }))
      .filter((item) => item.normal[0] > 0.9)
      .sort((a, b) => b.at[0] - a.at[0])[0];
    const picked = {
      bodyId: 'body_a',
      faceName: side.face.faceName,
      origin: side.at,
      normal: side.normal,
    };
    expect(findFaceBinding(doc, picked)?.kind).toBe('sketch-curve');
    useDocumentStore.setState({ document: doc });
    useExtrudeStore.setState({
      active: true,
      editingId: null,
      distance: '20',
      distance2: '0',
      span: 'one',
      operation: 'cut',
      operationLocked: true,
      face: picked,
      faces: [picked],
      faceBinding: findFaceBinding(doc, picked),
      error: null,
    });
    useExtrudeStore.getState().commit();
    const committed = useDocumentStore.getState().document;
    const sketchAfter = committed.features.find((feature) => feature.id === 'sk_a');
    expect(sketchAfter?.params).toEqual(doc.features[0].params);
    expect(useExtrudeStore.getState().error).toBeNull();
    const pulled = regenerateDocument(committed, adapter);
    const messages = pulled.features.map((feature) => `${feature.id}:${feature.statusMessage ?? feature.status}`);
    expect(messages.join(' | ')).not.toMatch(/closed loop/);
    const kept = pulled.solids.find((item) => item.bodyId === 'body_a');
    const cut = pulled.solids.find((item) => item.bodyId === 'body_b');
    expect(kept).toBeTruthy();
    expect(Math.round(kept!.volume)).toBe(9000);
    expect(Math.round(cut!.volume)).toBe(6000);
  });

  it('pulls two faces on the same axis when they are not on the same plane', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Step');
    const place = placementOnFace([15, 15, 10], [0, 0, 1]).placement;
    const pad = [
      [-5, -5],
      [5, -5],
      [5, 5],
      [-5, 5],
    ] as [number, number][];
    doc.features = [
      ...boxDoc().features,
      outlineSketchFeature('pad_sk', [pad], 'xy', place),
      {
        id: 'pad',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Pad',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('pad_sk', 0, pad.length, 'xy', place)],
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'join',
          body: 'body_box',
        },
        refs: {},
      },
    ];
    const built = regenerateDocument(doc, adapter);
    expect(Math.round(built.solids[0].volume)).toBe(10000);
    const caps = built.solids[0].faces
      .map((face) => ({ face, at: faceCentroid(face), normal: faceNormal(face) }))
      .filter((item) => item.normal[2] > 0.9 && item.at[2] > 5);
    const upper = caps.sort((a, b) => b.at[2] - a.at[2])[0];
    const lower = caps.filter((item) => item.at[2] < upper.at[2] - 2).sort((a, b) => b.face.positions.length - a.face.positions.length)[0];
    expect(upper.at[2]).toBeGreaterThan(lower.at[2] + 5);
    const before = built.solids[0].volume;
    doc.features.push({
      id: 'both',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Both',
      suppressed: false,
      params: {
        faces: [
          { body: 'body_box', face: lower.face.faceName, at: lower.at },
          { body: 'body_box', face: upper.face.faceName, at: upper.at },
        ],
        distance: '8',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });
    const pulled = regenerateDocument(doc, adapter);
    expect(pulled.features.at(-1)?.statusMessage ?? pulled.features.at(-1)?.status).toBe('ok');
    expect(pulled.solids[0].volume).toBeGreaterThan(before + 2000);
    expect(axisExtent(pulled.solids[0], 2).max).toBeGreaterThan(upper.at[2] + 6);
    const movedLower = pulled.solids[0].faces.find((face) => face.faceName === lower.face.faceName);
    expect(movedLower).toBeTruthy();
    expect(faceCentroid(movedLower!)[2]).toBeGreaterThan(lower.at[2] + 6);
  });

  it('populates face signatures and pulls an unnamed face on an imported STEP with > 120 faces', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    // 130-sided star prism → 132 planar faces (> 120 threshold where tessellateSolid previously skipped signatures)
    const sides = 130;
    const uv: [number, number][] = [];
    for (let i = 0; i < sides; i += 1) {
      const a = (i / sides) * Math.PI * 2;
      const r = i % 2 === 0 ? 20 : 18;
      uv.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    const prism = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv }],
      { start: 0, end: 10, both: false },
    );
    const step = adapter.exportShapesToFile([prism], 'prism130.step', { unit: 'mm', name: 'prism130' });
    const dataBase64 = Buffer.from(step as string, 'utf8').toString('base64');

    const doc = createNewDocument('Large STEP Pull');
    doc.features = [
      {
        id: 'imp',
        type: 'solid.import',
        typeVersion: 1,
        name: 'Import1',
        suppressed: false,
        params: { filename: 'prism130.step', dataBase64 },
        refs: {},
      },
    ];
    const imported = regenerateDocument(doc, adapter);
    const solid = imported.solids[0];
    expect(solid.faces.length).toBeGreaterThan(120);
    expect(solid.faces.filter((f) => !f.signature).length).toBe(0);

    const topCap = solid.faces.find(
      (f) => f.signature?.geomType === 'plane' && f.signature.frame[5] > 0.9,
    );
    expect(topCap?.signature).toBeTruthy();

    doc.features.push({
      id: 'pull_top',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Extrude1',
      suppressed: false,
      params: {
        face: { body: solid.bodyId, face: topCap!.faceName },
        distance: '5',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: solid.bodyId,
      },
      refs: {
        face: {
          kind: 'topo',
          body: solid.bodyId,
          name: topCap!.faceName,
          signature: topCap!.signature!,
          policy: 'best',
        },
      },
    });
    const pulled = regenerateDocument(doc, adapter);
    expect(pulled.features[1].statusMessage ?? pulled.features[1].status).toBe('ok');
    expect(pulled.solids[0].volume).toBeGreaterThan(solid.volume * 1.4);
  });

  it('thickens a thin-walled filleted open shell outward without moving the inner wall', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    // Build a 40x40x20 box, fillet its outer +X perimeter edges (r=4 > 2mm wall thickness),
    // then hollow out an open-top cavity leaving a 2mm right wall (inner wall at x=18, outer at x=20).
    const outer = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-20, -20], [20, -20], [20, 20], [-20, 20]] }],
      { start: 0, end: 20, both: false },
    );
    const outerPart = outer as unknown as import('@classcad/smlibwasm').Part;
    const rightEdges = [...outerPart.edges()].filter((e) => {
      const c = e.center();
      return c.x > 19.5 && c.z < 19.5;
    });
    const filleted = outerPart.fillet(rightEdges, 4);
    const cavity = adapter.extrudeProfiles(
      { origin: [0, 0, 2], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-18, -18], [18, -18], [18, 18], [-18, 18]] }],
      { start: 0, end: 25, both: false },
    );
    const hollow = filleted.cut(cavity as unknown as import('@classcad/smlibwasm').Part);
    const step = adapter.exportShapesToFile(
      [hollow as never],
      'thin_shell.step',
      { unit: 'mm', name: 'thin_shell' },
    );
    const dataBase64 = Buffer.from(step as string, 'utf8').toString('base64');

    const doc = createNewDocument('Thin Shell Pull');
    doc.features = [
      {
        id: 'imp',
        type: 'solid.import',
        typeVersion: 1,
        name: 'Import1',
        suppressed: false,
        params: { filename: 'thin_shell.step', dataBase64 },
        refs: {},
      },
    ];
    const before = regenerateDocument(doc, adapter);
    const solid = before.solids[0];
    const outerWall = solid.faces.find(
      (f) => f.signature?.geomType === 'plane' && f.signature.frame[3] > 0.99 && f.signature.centroid[0] > 19.5,
    );
    const innerWallBefore = solid.faces.find(
      (f) => f.signature?.geomType === 'plane' && f.signature.frame[3] < -0.99 && f.signature.centroid[0] > 17.5 && f.signature.centroid[0] < 18.5,
    );
    expect(outerWall?.signature).toBeTruthy();
    expect(innerWallBefore?.signature).toBeTruthy();

    doc.features.push({
      id: 'pull_outer',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Extrude1',
      suppressed: false,
      params: {
        face: { body: solid.bodyId, face: outerWall!.faceName },
        distance: '10',
        distance2: '0',
        span: 'one',
        operation: 'join',
        body: solid.bodyId,
      },
      refs: {
        face: {
          kind: 'topo',
          body: solid.bodyId,
          name: outerWall!.faceName,
          signature: outerWall!.signature!,
          policy: 'best',
        },
      },
    });
    const after = regenerateDocument(doc, adapter);
    expect(after.features[1].statusMessage ?? after.features[1].status).toBe('ok');
    const afterSolid = after.solids[0];
    // Outer wall moved from x=20 to x=30
    const outerWallAfter = afterSolid.faces.find(
      (f) => f.signature?.geomType === 'plane' && f.signature.frame[3] > 0.99 && f.signature.centroid[0] > 29.5,
    );
    // Inner wall stayed fixed at x=18 (did NOT move to x=28)
    const innerWallAfter = afterSolid.faces.find(
      (f) => f.signature?.geomType === 'plane' && f.signature.frame[3] < -0.99 && f.signature.centroid[0] > 17.5 && f.signature.centroid[0] < 18.5,
    );
    expect(outerWallAfter).toBeTruthy();
    expect(innerWallAfter).toBeTruthy();
    // No residual inward-facing corner notch faces left inside the newly added slab (x > 20.5)
    const residualNotches = afterSolid.faces.filter(
      (f) => f.signature && f.signature.centroid[0] > 20.5 && f.signature.frame[3] < -0.2,
    );
    expect(residualNotches).toEqual([]);
    // Volume grew by ~40*20*10 = ~7000+ mm³ (wall thickened, not just shifted)
    expect(afterSolid.volume - solid.volume).toBeGreaterThan(5000);
  });

  it('tessellates a 90-degree revolve without wrapping partial circular arcs outside the face bbox', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc();
    const baseRes = regenerateDocument(doc, adapter);
    const axisEdge = baseRes.solids[0].edges.find(
      (e) => e.points.length >= 6 && Math.abs(e.points[0] - 30) < 0.1 && Math.abs(e.points[2] - 10) < 0.1 && Math.abs(e.points[3] - 30) < 0.1 && Math.abs(e.points[5] - 10) < 0.1,
    );
    expect(axisEdge).toBeTruthy();
    doc.features.push({
      id: 'rev90',
      type: 'solid.revolve',
      typeVersion: 1,
      name: 'Revolve1',
      suppressed: false,
      params: {
        face: { body: 'body_box', face: 'box/xy.side.posX', origin: [30, 15, 5], normal: [1, 0, 0] },
        axis: {
          kind: 'edge',
          body: 'body_box',
          edgeName: axisEdge!.edgeName,
          start: [30, 0, 10],
          end: [30, 30, 10],
        },
        angle: { expr: '-90 deg', unit: 'angle' },
        angle2: { expr: '0 deg', unit: 'angle' },
        span: 'one',
        operation: 'join',
        body: 'body_box',
      },
      refs: {},
    });
    const res = regenerateDocument(doc, adapter);
    expect(res.features.at(-1)?.statusMessage ?? res.features.at(-1)?.status).toBe('ok');
    const solid = res.solids[0];
    expect(solid.volume).toBeGreaterThan(baseRes.solids[0].volume + 1000);
    for (const f of solid.faces) {
      const bb = f.signature?.bbox;
      if (!bb || f.positions.length < 3) continue;
      for (let p = 0; p + 2 < f.positions.length; p += 3) {
        const x = f.positions[p];
        const y = f.positions[p + 1];
        const z = f.positions[p + 2];
        expect(x).toBeGreaterThanOrEqual(bb[0] - 0.5);
        expect(x).toBeLessThanOrEqual(bb[3] + 0.5);
        expect(y).toBeGreaterThanOrEqual(bb[1] - 0.5);
        expect(y).toBeLessThanOrEqual(bb[4] + 0.5);
        expect(z).toBeGreaterThanOrEqual(bb[2] - 0.5);
        expect(z).toBeLessThanOrEqual(bb[5] + 0.5);
      }
    }
  });

  it('keeps a face-snapped (To Object) through-hole open when the target face moves, while a fixed-distance cut stays fixed depth', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = boxDoc(); // 30x30x10 box (z = 0..10)
    const base = regenerateDocument(doc, adapter);
    const topFace = base.solids[0].faces.find(
      (f) => f.signature?.geomType === 'plane' && f.signature.frame[5] > 0.99,
    )!;
    expect(topFace?.signature).toBeTruthy();

    // Verify session store: snap sets toFace, typing/dragging clears toFace
    useExtrudeStore.getState().open();
    const pickedTarget = {
      bodyId: base.solids[0].bodyId,
      faceName: topFace.faceName,
      origin: topFace.signature!.centroid as [number, number, number],
      normal: topFace.signature!.frame.slice(3, 6) as [number, number, number],
      ref: {
        kind: 'topo' as const,
        body: base.solids[0].bodyId,
        name: topFace.faceName,
        signature: topFace.signature!,
        policy: 'best' as const,
      },
    };
    useExtrudeStore.getState().setDistance('10', 'snap', pickedTarget);
    expect(useExtrudeStore.getState().toFace?.faceName).toBe(topFace.faceName);
    useExtrudeStore.getState().setDistance('10', 'type');
    expect(useExtrudeStore.getState().toFace).toBeNull();
    useExtrudeStore.getState().setDistance('10', 'snap', pickedTarget);
    expect(useExtrudeStore.getState().toFace?.faceName).toBe(topFace.faceName);
    useExtrudeStore.getState().setDistance('12', 'drag');
    expect(useExtrudeStore.getState().toFace).toBeNull();
    useExtrudeStore.getState().close();

    // Sketch a 10x10 square hole on bottom face (z=0), cut snapped To Object = topFace (z=10)
    const place = placementOnFace([15, 15, 0], [0, 0, 1]).placement;
    const holeUv: [number, number][] = [
      [-5, -5],
      [5, -5],
      [5, 5],
      [-5, 5],
    ];
    doc.features.push(
      outlineSketchFeature('hole_sk', [holeUv], 'xy', place),
      {
        id: 'cut_hole',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude2',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('hole_sk', 0, holeUv.length, 'xy', place)],
          toFace: { body: 'body_box', face: topFace.faceName },
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_box',
        },
        refs: {
          toFace: pickedTarget.ref,
        },
      },
    );

    const cut10 = regenerateDocument(doc, adapter);
    expect(cut10.features.at(-1)?.statusMessage ?? cut10.features.at(-1)?.status).toBe('ok');
    // 30*30*10 - 10*10*10 = 8000
    expect(Math.round(cut10.solids[0].volume)).toBe(8000);

    // Now grow the box upstream from 10mm to 25mm (moving topFace from z=10 to z=25)
    doc.features[1] = { ...doc.features[1], params: { ...doc.features[1].params, distance: '25' } };
    const cut25Snapped = regenerateDocument(doc, adapter);
    expect(cut25Snapped.features.at(-1)?.statusMessage ?? cut25Snapped.features.at(-1)?.status).toBe('ok');
    // Through-hole followed toFace: 30*30*25 - 10*10*25 = 20000
    expect(Math.round(cut25Snapped.solids[0].volume)).toBe(20000);

    // Without toFace (fixed typed distance '10'), the hole stays 10mm deep: 30*30*25 - 10*10*10 = 21500
    const fixedDoc = {
      ...doc,
      features: doc.features.map((f) =>
        f.id === 'cut_hole' ? { ...f, params: { ...f.params, toFace: undefined }, refs: {} } : f,
      ),
    };
    const cut25Fixed = regenerateDocument(fixedDoc, adapter);
    expect(cut25Fixed.features.at(-1)?.statusMessage ?? cut25Fixed.features.at(-1)?.status).toBe('ok');
    expect(Math.round(cut25Fixed.solids[0].volume)).toBe(21500);
  });

  it('falls back to swept flush cuts when multi-face offsetFaces hits adjacent vanishing geometry', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');

    const back = smlib.Box(10, 2, 12, { align: ['center', 'min', 'min'] }).moved(smlib.Pos(0, 0, 4.0));
    const front = smlib.Box(9, 1, 12, { align: ['center', 'max', 'min'] }).moved(smlib.Pos(0, 0, 3.768115));
    const arch = smlib.Cylinder(3.0, 8.0, { align: ['center', 'center', 'center'] })
      .rotate(new smlib.Axis([0, 0, 0], [1, 0, 0]), 90)
      .moved(smlib.Pos(0, 0, 3.0));
    const part = back.fuse(front).cut(arch);
    const step = adapter.exportShapesToFile([part as never], 'multi_pull.step', { unit: 'mm', name: 'multi_pull' });
    const dataBase64 = Buffer.from(step as string, 'utf8').toString('base64');

    const doc = createNewDocument('MultiFaceSweepFallback');
    doc.features = [
      {
        id: 'imp',
        type: 'solid.import',
        typeVersion: 1,
        name: 'Import1',
        suppressed: false,
        params: { filename: 'multi_pull.step', dataBase64 },
        refs: {},
      },
    ];
    const base = regenerateDocument(doc, adapter);
    const solid = base.solids[0];
    const volBefore = solid.volume;

    const wings = solid.faces.filter((f) => {
      const c = f.signature?.centroid;
      return f.geomType === 'plane' && c && Math.abs(c[2] - 3.768115) < 0.05 && Math.abs(c[0]) > 3.0 && c[1] < 0;
    });
    expect(wings).toHaveLength(2);

    doc.features.push({
      id: 'pull_wings',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'OffsetFacesWings',
      suppressed: false,
      params: {
        faces: wings.map((w) => ({ body: solid.bodyId, face: w.faceName, at: w.signature!.centroid })),
        distance: '-0.25 mm',
        span: 'one',
        operation: 'cut',
        body: solid.bodyId,
      },
      refs: {
        faceRefs: wings.map((w) => ({
          kind: 'topo' as const,
          body: solid.bodyId,
          name: w.faceName,
          signature: w.signature!,
          policy: 'best' as const,
        })),
      },
    });

    const after = regenerateDocument(doc, adapter);
    expect(after.features[1].statusMessage ?? after.features[1].status).toBe('ok');
    expect(after.solids).toHaveLength(1);
    expect(volBefore - after.solids[0].volume).toBeCloseTo(2 * 1.6 * 0.25, 1);
  });

  it('offsets a concave cylindrical groove past adjacent narrow planar strips via coaxial boolean fallback', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');

    const body = smlib.Box(5.8, 6, 8, { align: ['center', 'center', 'min'] }).moved(smlib.Pos(0, 0, 4.538707));
    const groove = smlib.Cylinder(3.0, 8, { align: ['center', 'center', 'center'] })
      .rotate(new smlib.Axis([0, 0, 0], [1, 0, 0]), 90)
      .moved(smlib.Pos(0, 0, 3.0));
    const notched = body.cut(groove);
    const named = notched.named('slot/cyl', {
      faces: [...notched.faces()].filter((f) => f.geomType === 'cylinder'),
    });

    const res = adapter.offsetNamedFace(named as never, 'slot/cyl', -0.5);
    expect(res.part.isValid({ strict: true })).toBe(true);
    expect(res.part.check()).toHaveLength(0);
    // Exact check: cutting a r=3.5 cylinder directly from the box should match the same volume and consume the narrow bottom ledges.
    const grooveExpanded = smlib.Cylinder(3.5, 8, { align: ['center', 'center', 'center'] })
      .rotate(new smlib.Axis([0, 0, 0], [1, 0, 0]), 90)
      .moved(smlib.Pos(0, 0, 3.0));
    const direct = body.cut(grooveExpanded);
    expect(res.part.volume).toBeCloseTo(direct.volume, 2);
    expect(res.part.faces().length).toBeLessThan(notched.faces().length);
  });

  it('offsets convex cylindrical boss faces both inward (shrink) and outward (grow)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');

    const plate = smlib.Box(20, 20, 4, { align: ['center', 'center', 'min'] });
    const boss = smlib.Cylinder(5, 6, { align: ['center', 'center', 'min'] }).moved(smlib.Pos(0, 0, 4));
    const part = plate.fuse(boss);
    const named = part.named('boss/cyl', {
      faces: [...part.faces()].filter((f) => f.geomType === 'cylinder'),
    });

    const shrunk = adapter.offsetNamedFace(named as never, 'boss/cyl', -0.5);
    expect(shrunk.part.isValid({ strict: true })).toBe(true);
    expect(shrunk.part.check()).toHaveLength(0);
    expect(shrunk.part.volume).toBeCloseTo(part.volume - Math.PI * (25 - 20.25) * 6, 2);

    const grown = adapter.offsetNamedFace(named as never, 'boss/cyl', 0.5);
    expect(grown.part.isValid({ strict: true })).toBe(true);
    expect(grown.part.check()).toHaveLength(0);
    expect(grown.part.volume).toBeCloseTo(part.volume + Math.PI * (30.25 - 25) * 6, 2);
  });

  it('pulls split coplanar planar faces past a vanishing arch protrusion and bridges cleanly', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');

    const base = smlib.Box(80, 40, 10, { align: ['center', 'min', 'min'] }).moved(smlib.Pos(0, -30, 0));
    const outerCyl = smlib.Cylinder(30, 10, { align: ['center', 'center', 'min'] });
    const innerCyl = smlib.Cylinder(20, 12, { align: ['center', 'center', 'min'] }).moved(smlib.Pos(0, 0, -1));
    const part = base.fuse(outerCyl).cut(innerCyl);

    const frontFaces = [...part.faces()].filter(
      (f) => f.isPlanar && f.normalAt().y > 0.99 && Math.abs(f.center().y - 10) < 0.05,
    );
    expect(frontFaces).toHaveLength(2);

    const named = part.named('front', { faces: frontFaces });
    const targets = frontFaces.map((f) => {
      const c = f.center();
      return { name: 'front', at: [c.x, c.y, c.z] as [number, number, number] };
    });

    const moved = adapter.offsetNamedFaces(named as never, targets, 20);
    expect(moved.part.isValid({ strict: true })).toBe(true);
    expect(moved.part.bbox().max.y).toBeCloseTo(30, 2);
    expect(moved.part.volume).toBeCloseTo(80 * 60 * 10 - Math.PI * 20 * 20 * 10, 0);
    const r30Cyls = [...moved.part.faces()].filter(
      (f) => f.geomType === 'cylinder' && Math.abs((f as unknown as { radius: number }).radius - 30) < 0.5,
    );
    expect(r30Cyls).toHaveLength(0);
  });

  it('does not clip an unrelated taller protrusion near a vanishing arch during staged offset', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');

    const base = smlib.Box(80, 40, 10, { align: ['center', 'min', 'min'] }).moved(smlib.Pos(0, -30, 0));
    const outerCyl = smlib.Cylinder(30, 10, { align: ['center', 'center', 'min'] });
    const innerCyl = smlib.Cylinder(20, 12, { align: ['center', 'center', 'min'] }).moved(smlib.Pos(0, 0, -1));
    // Tall boss extending past target Y=30 up to Y=40 right beside the arch on the front plane.
    const tallBoss = smlib.Box(6, 30, 6, { align: ['center', 'min', 'min'] }).moved(smlib.Pos(20, 10, 2));
    const part = base.fuse(outerCyl).cut(innerCyl).fuse(tallBoss);

    const frontFaces = [...part.faces()].filter(
      (f) => f.isPlanar && f.normalAt().y > 0.99 && Math.abs(f.center().y - 10) < 0.05,
    );
    expect(frontFaces.length).toBeGreaterThanOrEqual(2);
    const named = part.named('front', { faces: frontFaces });
    const targets = frontFaces.map((f) => {
      const c = f.center();
      return { name: 'front', at: [c.x, c.y, c.z] as [number, number, number] };
    });

    const res = adapter.offsetNamedFaces(named as never, targets, 20);
    expect(res.part.bbox().max.y).toBeCloseTo(40, 1);
  });

  it('cuts a negative planar offset bordered by concentric cylinders and a corner fillet cleanly', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');

    const outer = smlib.Cylinder(82.5, 15, { align: ['center', 'center', 'max'] });
    const inner = smlib.Cylinder(65, 17, { align: ['center', 'center', 'max'] }).moved(smlib.Pos(0, 0, 1));
    const slot = smlib.Box(90, 20, 9, { align: ['max', 'center', 'max'] }).moved(smlib.Pos(0, 0, 1));
    const bottomEdge = [...slot.edges()].find(
      (e) =>
        e.geomType === 'line' &&
        Math.abs(e.center().x + 90) < 0.1 &&
        Math.abs(e.center().z + 8) < 0.1,
    );
    const roundedSlot = bottomEdge ? slot.fillet([bottomEdge], 10) : slot;
    const base = outer.cut(inner).cut(roundedSlot);

    const slotWall = [...base.faces()].find(
      (f) =>
        f.isPlanar &&
        f.normalAt().y > 0.99 &&
        Math.abs(f.center().y + 10) < 0.05 &&
        f.center().x < -60,
    );
    expect(slotWall).toBeTruthy();
    const named = base.named('slot_wall', { faces: [slotWall!] });
    const c = slotWall!.center();
    const expectedDrop = slotWall!.area * 0.15;
    const beforeFaces = base.faces().length;

    const moved = adapter.offsetNamedFace(named as never, 'slot_wall', -0.15, [c.x, c.y, c.z]);
    expect(moved.part.isValid({ strict: true })).toBe(true);
    expect(moved.part.faces().length).toBe(beforeFaces);
    expect(base.volume - moved.part.volume).toBeCloseTo(expectedDrop, 0);
  });

  it('splits near-360-degree slit circle arcs when extruding a concentric ring', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('SlitRing');
    doc.features = [
      {
        id: 'sk_ring',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          circles: [
            { id: 'c_in', center: [0, 0], radius: { expr: '65 mm', unit: 'length' } },
            { id: 'c_out', center: [0, 0], radius: { expr: '75 mm', unit: 'length' } },
          ],
          lines: [
            { id: 'l_rad', start: [0, 65], length: { expr: '10 mm', unit: 'length' }, angle: { expr: '90 deg', unit: 'angle' } },
          ],
        },
        refs: {},
      },
      {
        id: 'ex_ring',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk_ring', lines: ['c_in', 'l_rad', 'c_out'] }],
          distance: '1.5 mm',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_ring',
        },
        refs: {},
      },
    ];
    const result = regenerateDocument(doc, adapter);
    expect(result.features.at(-1)?.statusMessage ?? result.features.at(-1)?.status).toBe('ok');
    expect(result.solids).toHaveLength(1);
    const ySpan = axisExtent(result.solids[0], 1);
    expect(ySpan.min).toBeCloseTo(-75, 1);
    expect(ySpan.max).toBeCloseTo(75, 1);
    expect(result.solids[0].volume).toBeCloseTo(Math.PI * (75 * 75 - 65 * 65) * 1.5, -1);
  });

  it('pulls an open-sided concave-filleted wing shelf down cleanly past an outer curved wall and hole', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');

    // Wing + upright riser extruded in Y, trimmed by outer R=74 cylinder, filleted R=10 at both
    // the inner concave corner (z=10) and top convex corner (z=40), plus r=1.5 hole.
    const block = smlib.Box(30, 60, 10, { align: ['min', 'center', 'min'] }).moved(smlib.Pos(44, 0, 0));
    const riser = smlib.Box(10, 60, 40, { align: ['min', 'center', 'min'] }).moved(smlib.Pos(34, 0, 0));
    const outerCyl = smlib.Cylinder(74, 100, { align: ['center', 'center', 'center'] }).moved(smlib.Pos(0, 0, 20));
    let part = block.fuse(riser).intersect(outerCyl);
    const concaveEdge = [...part.edges()].find(
      (e) =>
        e.geomType === 'line' &&
        Math.abs(e.center().x - 44) < 0.1 &&
        Math.abs(e.center().z - 10) < 0.1,
    );
    const topEdge = [...part.edges()].find(
      (e) =>
        e.geomType === 'line' &&
        Math.abs(e.center().x - 44) < 0.1 &&
        Math.abs(e.center().z - 40) < 0.1,
    );
    expect(concaveEdge).toBeTruthy();
    expect(topEdge).toBeTruthy();
    part = part.fillet([concaveEdge!, topEdge!], 10);
    const hole = smlib.Cylinder(1.5, 20, { align: ['center', 'center', 'center'] }).moved(smlib.Pos(66, 0, 5));
    part = part.cut(hole);

    const shelf = [...part.faces()].find(
      (f) => f.isPlanar && f.normalAt().z > 0.99 && Math.abs(f.center().z - 10) < 0.05 && f.center().x > 54,
    );
    expect(shelf).toBeTruthy();
    const named = part.named('wing_shelf', { faces: [shelf!] });
    const c = shelf!.center();
    const beforeVol = part.volume;
    // Lowering the shelf + R=10 concave fillet (width 10 mm * depth 60 mm) by 2 mm removes (shelf.area + 600) * 2.
    const expectedDrop = (shelf!.area + 10 * 60) * 2;

    const moved = adapter.offsetNamedFace(named as never, 'wing_shelf', -2, [c.x, c.y, c.z]);
    expect(moved.part.isValid({ strict: true })).toBe(true);
    expect(beforeVol - moved.part.volume).toBeCloseTo(expectedDrop, 0);
  });
});




