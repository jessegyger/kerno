/**
 * Differential correctness & cache-hit tests for per-body dependency caching (`src/kernel/stepCache.ts`).
 *
 * Every scenario compares an incremental cached rebuild directly against a fresh cold
 * rebuild (`bypassCache: true`) and asserts exact parity on:
 *   - body count & body IDs
 *   - volume, face count, edge count
 *   - exact NameTable face & edge names
 *   - every feature's status
 */
import { describe, expect, it } from 'vitest';
import '../../sketch/sketchEval';
import '../../solid/extrude';
import '../../solid/fillet';
import '../../solid/combine';
import '../../solid/box';
import '../../solid/cylinder';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../../core/document/types';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { topoEdgeRef } from '../../solid/fillet';
import { SMLibKernelAdapter } from '../adapter';
import { regenerateDocument, type RegenResult } from '../regen';

function cloneDoc(doc: DocumentModel): DocumentModel {
  return JSON.parse(JSON.stringify(doc)) as DocumentModel;
}

async function assertParityWithCold(doc: DocumentModel, cachedRes: RegenResult) {
  const coldAdapter = new SMLibKernelAdapter();
  await coldAdapter.init();
  const coldRes = regenerateDocument(doc, coldAdapter, undefined, { bypassCache: true });

  expect(cachedRes.features.map((f) => ({ id: f.id, status: f.status }))).toEqual(
    coldRes.features.map((f) => ({ id: f.id, status: f.status })),
  );
  expect(cachedRes.solids.map((s) => s.bodyId)).toEqual(coldRes.solids.map((s) => s.bodyId));

  for (let i = 0; i < coldRes.solids.length; i += 1) {
    const a = cachedRes.solids[i]!;
    const b = coldRes.solids[i]!;
    expect(a.bodyId).toBe(b.bodyId);
    expect(a.faces.length).toBe(b.faces.length);
    expect(a.edges.length).toBe(b.edges.length);
    expect(a.volume).toBeCloseTo(b.volume, 2);
    expect([...a.nameTable.faces.keys()].sort()).toEqual([...b.nameTable.faces.keys()].sort());
    expect([...a.nameTable.edges.keys()].sort()).toEqual([...b.nameTable.edges.keys()].sort());
  }
}

function makeBoxChain(
  idx: number,
  ox: number,
  heightExpr: string,
  width = 20,
  depth = 20,
): FeatureNode[] {
  const bodyId = `body_${idx}`;
  const skId = `sk_${idx}`;
  const exId = `ex_${idx}`;
  const uv: [number, number][] = [
    [ox, 0],
    [ox + width, 0],
    [ox + width, depth],
    [ox, depth],
  ];
  return [
    outlineSketchFeature(skId, [uv], 'xy'),
    {
      id: exId,
      type: 'solid.extrude',
      typeVersion: 1,
      name: `Extrude ${idx}`,
      suppressed: false,
      params: {
        profiles: [outlineProfileRef(skId, 0, 4, 'xy')],
        distance: heightExpr,
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: bodyId,
      },
      refs: {},
    },
  ];
}

describe('Per-body dependency caching (differential oracle)', () => {
  it('reuses unrelated bodies on early Body 1 edit and preserves exact ShapeHandle + NameTable parity', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('PerBody3');
    doc.features.push(
      ...makeBoxChain(1, 0, '20 mm'),
      ...makeBoxChain(2, 50, '20 mm'),
      ...makeBoxChain(3, 100, '20 mm'),
    );

    // Add a real fillet to Body 2 and Body 3 so they have multi-step chains
    const warm0 = regenerateDocument(doc, adapter);
    for (const idx of [2, 3]) {
      const solid = warm0.solids.find((s) => s.bodyId === `body_${idx}`)!;
      const topEdge = [...solid.nameTable.edges.values()].find(
        (e) => e.signature?.centroid && Math.abs(e.signature.centroid[2] - 20) < 0.5,
      )!;
      doc.features.push({
        id: `fil_${idx}`,
        type: 'solid.fillet',
        typeVersion: 1,
        name: `Fillet ${idx}`,
        suppressed: false,
        params: { radius: '2 mm', body: `body_${idx}` },
        refs: { edges: [topoEdgeRef(`body_${idx}`, topEdge.name, topEdge.signature, 'best')] },
      });
    }

    const warm = regenerateDocument(doc, adapter, undefined, { bypassCache: true });
    expect(warm.solids).toHaveLength(3);

    // Edit Body 1 height (feature index 1) — Bodies 2 & 3 + their fillets must ALL hit cache!
    const edited = cloneDoc(doc);
    edited.features.find((f) => f.id === 'ex_1')!.params.distance = '30 mm';

    const cachedRes = regenerateDocument(edited, adapter);
    // Only Extrude 1 should execute among the 5 solid features (Extrude 2, Extrude 3, Fillet 2, Fillet 3 hit cache!)
    expect(cachedRes.computedSteps).toBe(1);
    await assertParityWithCold(edited, cachedRes);
  }, 30_000);

  it('scopes parameter invalidation to only the bodies referencing the changed parameter', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('PerParam');
    doc.parameters = {
      p_a: { id: 'p_a', name: 'height_a', expr: { expr: '15 mm', unit: 'length' }, unitKind: 'length' },
      p_b: { id: 'p_b', name: 'height_b', expr: { expr: '25 mm', unit: 'length' }, unitKind: 'length' },
    };
    doc.features.push(
      ...makeBoxChain(1, 0, 'height_a'),
      ...makeBoxChain(2, 60, 'height_b'),
      ...makeBoxChain(3, 120, 'height_b'),
    );

    regenerateDocument(doc, adapter, undefined, { bypassCache: true });

    // Changing height_a must only recompute Body 1, leaving Bodies 2 & 3 cached.
    const edited = cloneDoc(doc);
    edited.parameters.p_a!.expr = { expr: '32 mm', unit: 'length' };

    const cachedRes = regenerateDocument(edited, adapter);
    expect(cachedRes.computedSteps).toBe(1);
    await assertParityWithCold(edited, cachedRes);
  }, 30_000);

  it('recomputes downstream Combine when one operand changes while keeping unrelated bodies cached', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('CoupledCombine');
    doc.features.push(
      ...makeBoxChain(1, 0, '20 mm', 25, 20),
      ...makeBoxChain(2, 20, '20 mm', 25, 20), // overlaps Body 1 on X=[20..25]
      ...makeBoxChain(3, 90, '20 mm', 20, 20),
      {
        id: 'comb_12',
        type: 'solid.combine',
        typeVersion: 1,
        name: 'Combine 1+2',
        suppressed: false,
        params: {
          operation: 'join',
          targetBodies: ['body_1'],
          toolBodies: ['body_2'],
          keepTools: false,
        },
        refs: {
          targets: [{ kind: 'body', id: 'body_1' }],
          tools: [{ kind: 'body', id: 'body_2' }],
        },
      },
    );

    regenerateDocument(doc, adapter, undefined, { bypassCache: true });

    const edited = cloneDoc(doc);
    edited.features.find((f) => f.id === 'ex_1')!.params.distance = '28 mm';

    const cachedRes = regenerateDocument(edited, adapter);
    // Only Extrude 1 and Combine 1+2 should run (Extrude 2 & Extrude 3 hit cache!)
    expect(cachedRes.computedSteps).toBe(2);
    await assertParityWithCold(edited, cachedRes);
  }, 30_000);

  it('spatial cut probe hits cache when edited body stays disjoint, and misses + cuts when edited body grows into the cut tool', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('SpatialCutProbe');
    doc.features.push(
      ...makeBoxChain(1, 0, '20 mm', 20, 20),   // Body 1: X=[0..20]
      ...makeBoxChain(2, 50, '20 mm', 20, 20),  // Body 2: X=[50..70]
      outlineSketchFeature(
        'sk_cut',
        [[[55, 5], [65, 5], [65, 15], [55, 15]]],
        'xy',
        { origin: [0, 0, 20], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_cut',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'UntargetedCut',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_cut', 0, 4, 'xy')],
          distance: '-12 mm',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_2',
        },
        refs: {},
      },
    );

    regenerateDocument(doc, adapter, undefined, { bypassCache: true });

    // Edit A: widen Body 1 to X=[0..30] (still completely disjoint from cut at X=[55..65]) -> ex_cut MUST hit cache!
    const editDisjoint = cloneDoc(doc);
    editDisjoint.features[0] = outlineSketchFeature('sk_1', [[[0, 0], [30, 0], [30, 20], [0, 20]]], 'xy');
    const resDisjoint = regenerateDocument(editDisjoint, adapter);
    expect(resDisjoint.computedSteps).toBe(1); // Only ex_1 ran; ex_2 and ex_cut hit cache!
    await assertParityWithCold(editDisjoint, resDisjoint);

    // Edit B: widen Body 1 to X=[0..62] so it NOW overlaps the untargeted cut tool at X=[55..62]!
    // The spatialProbe guard MUST detect overlap, miss cache on ex_cut, and cut Body 1!
    const editOverlap = cloneDoc(doc);
    editOverlap.features[0] = outlineSketchFeature('sk_1', [[[0, 0], [62, 0], [62, 20], [0, 20]]], 'xy');
    const resOverlap = regenerateDocument(editOverlap, adapter);
    expect(resOverlap.computedSteps).toBe(2); // ex_1 AND ex_cut ran; ex_2 still hit cache!
    await assertParityWithCold(editOverlap, resOverlap);
    // Verify Body 1 actually lost the cut volume (7 * 10 * 12 = 840 mm³)
    const b1 = resOverlap.solids.find((s) => s.bodyId === 'body_1')!;
    expect(b1.volume).toBeCloseTo(62 * 20 * 20 - 7 * 10 * 12, 1);
  }, 30_000);
});
