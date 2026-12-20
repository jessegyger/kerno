import { describe, expect, it } from 'vitest';
import '../../solid/combine';
import '../../solid/move';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../../core/document/types';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { SMLibKernelAdapter, type TessellatedSolid } from '../adapter';
import { regenerateDocument } from '../regen';
import { COMBINE_PREVIEW_ID, combinePreviewDocument } from '../../solid/combinePreview';

function boxFeatures(
  sketchId: string,
  extrudeId: string,
  bodyId: string,
  x0: number,
  y0: number,
  w: number,
  d: number,
  h: number,
): FeatureNode[] {
  const uv: [number, number][] = [
    [x0, y0],
    [x0 + w, y0],
    [x0 + w, y0 + d],
    [x0, y0 + d],
  ];
  return [
    outlineSketchFeature(sketchId, [uv], 'xy'),
    {
      id: extrudeId,
      type: 'solid.extrude',
      typeVersion: 1,
      name: extrudeId,
      suppressed: false,
      params: {
        profiles: [outlineProfileRef(sketchId, 0, uv.length, 'xy')],
        distance: String(h),
        distance2: '0',
        span: 'one',
        operation: 'new',
        body: bodyId,
      },
      refs: {},
    },
  ];
}

function combineFeature(
  id: string,
  operation: 'join' | 'cut' | 'intersect',
  targetBodies: string[],
  toolBodies: string[],
  keepTools = false,
): FeatureNode {
  return {
    id,
    type: 'solid.combine',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: { operation, targetBodies, toolBodies, keepTools },
    refs: {
      targetBodies: targetBodies.map((b) => ({ kind: 'body', id: b })),
      toolBodies: toolBodies.map((b) => ({ kind: 'body', id: b })),
    },
  };
}

function moveFeature(
  id: string,
  body: string,
  tx: string,
  ty = '0 mm',
  tz = '0 mm',
  rz = '0 deg',
  pivot: [number, number, number] = [0, 0, 0],
): FeatureNode {
  return {
    id,
    type: 'solid.move',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: {
      target: 'body',
      body,
      tx,
      ty,
      tz,
      rx: '0 deg',
      ry: '0 deg',
      rz,
      pivot,
      copy: false,
    },
    refs: {},
  };
}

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

describe('SMLib solid.combine kernel evaluation', () => {
  it('joins intersecting bodies and respects keepTools off vs on', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const baseDoc = createNewDocument('JoinOverlap');
    baseDoc.features = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 5, 0, 10, 10, 10),
    ];

    const joinDrop = regenerateDocument(
      {
        ...baseDoc,
        features: [...baseDoc.features, combineFeature('comb_1', 'join', ['body_a'], ['body_b'], false)],
      },
      adapter,
    );
    expect(joinDrop.features.at(-1)?.status).toBe('ok');
    expect(joinDrop.solids.map((s) => s.bodyId)).toEqual(['body_a']);
    expect(joinDrop.solids[0].volume).toBeCloseTo(1500, 1);
    expect(joinDrop.solids[0].faces).toHaveLength(6);

    const joinKeep = regenerateDocument(
      {
        ...baseDoc,
        features: [...baseDoc.features, combineFeature('comb_1', 'join', ['body_a'], ['body_b'], true)],
      },
      adapter,
    );
    expect(joinKeep.features.at(-1)?.status).toBe('ok');
    expect(joinKeep.solids.map((s) => s.bodyId)).toEqual(['body_a', 'body_b']);
    expect(joinKeep.solids[0].volume).toBeCloseTo(1500, 1);
    expect(joinKeep.solids[1].volume).toBeCloseTo(1000, 1);
  });

  it('cuts intersecting bodies with keepTools off and on, including multiple target bodies', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('CutTest');
    doc.features = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 20, 10, 10),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 25, 0, 20, 10, 10),
      ...boxFeatures('sk_tool', 'ex_tool', 'body_tool', 10, 2, 25, 6, 10),
      combineFeature('comb_cut', 'cut', ['body_a', 'body_b'], ['body_tool'], false),
    ];

    const cutDrop = regenerateDocument(doc, adapter);
    expect(cutDrop.features.at(-1)?.status).toBe('ok');
    expect(cutDrop.solids.map((s) => s.bodyId)).toEqual(['body_a', 'body_b']);
    expect(cutDrop.solids[0].volume).toBeCloseTo(2000 - 10 * 6 * 10, 1);
    expect(cutDrop.solids[1].volume).toBeCloseTo(2000 - 10 * 6 * 10, 1);

    const cutKeep: DocumentModel = {
      ...doc,
      features: [
        ...doc.features.slice(0, -1),
        combineFeature('comb_cut', 'cut', ['body_a', 'body_b'], ['body_tool'], true),
      ],
    };
    const kept = regenerateDocument(cutKeep, adapter);
    expect(kept.features.at(-1)?.status).toBe('ok');
    expect(kept.solids.map((s) => s.bodyId)).toEqual(['body_a', 'body_b', 'body_tool']);
    expect(kept.solids[2].volume).toBeCloseTo(25 * 6 * 10, 1);
  });

  it('intersects overlapping bodies with keepTools off and on, and errors on empty intersection', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const base = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 6, 2, 10, 6, 10),
    ];

    const interDrop = regenerateDocument(
      {
        ...createNewDocument('Inter'),
        features: [...base, combineFeature('comb_int', 'intersect', ['body_a'], ['body_b'], false)],
      },
      adapter,
    );
    expect(interDrop.features.at(-1)?.status).toBe('ok');
    expect(interDrop.solids.map((s) => s.bodyId)).toEqual(['body_a']);
    expect(interDrop.solids[0].volume).toBeCloseTo(4 * 6 * 10, 1);

    const interKeep = regenerateDocument(
      {
        ...createNewDocument('InterKeep'),
        features: [...base, combineFeature('comb_int', 'intersect', ['body_a'], ['body_b'], true)],
      },
      adapter,
    );
    expect(interKeep.features.at(-1)?.status).toBe('ok');
    expect(interKeep.solids.map((s) => s.bodyId)).toEqual(['body_a', 'body_b']);
    expect(interKeep.solids[0].volume).toBeCloseTo(4 * 6 * 10, 1);
    expect(interKeep.solids[1].volume).toBeCloseTo(10 * 6 * 10, 1);

    // Flush-touching only (zero penetration) has empty intersection -> clean error
    const flushOnly = regenerateDocument(
      {
        ...createNewDocument('InterFlush'),
        features: [
          ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
          ...boxFeatures('sk_b', 'ex_b', 'body_b', 10, 0, 10, 10, 10),
          combineFeature('comb_int', 'intersect', ['body_a'], ['body_b'], false),
        ],
      },
      adapter,
    );
    expect(flushOnly.features.at(-1)?.status).toBe('error');
    expect(flushOnly.features.at(-1)?.statusMessage).toMatch(/intersect/i);
  });

  it('joins side-by-side flush-touching bodies (zero penetration) into one healed solid', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Aligned flush boxes at x = 10
    const aligned = regenerateDocument(
      {
        ...createNewDocument('FlushAligned'),
        features: [
          ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
          ...boxFeatures('sk_b', 'ex_b', 'body_b', 10, 0, 10, 10, 10),
          combineFeature('comb_1', 'join', ['body_a'], ['body_b'], false),
        ],
      },
      adapter,
    );
    expect(aligned.features.at(-1)?.status).toBe('ok');
    expect(aligned.solids).toHaveLength(1);
    expect(aligned.solids[0].bodyId).toBe('body_a');
    expect(aligned.solids[0].volume).toBeCloseTo(2000, 1);
    expect(aligned.solids[0].faces).toHaveLength(6);
    expect(aligned.solids[0].edges.filter((e) => !e.splitsCoplanar)).toHaveLength(12);

    // Offset flush boxes (partial face contact at x = 10, y in [4..10])
    const offset = regenerateDocument(
      {
        ...createNewDocument('FlushOffset'),
        features: [
          ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
          ...boxFeatures('sk_b', 'ex_b', 'body_b', 10, 4, 10, 10, 10),
          combineFeature('comb_1', 'join', ['body_a'], ['body_b'], false),
        ],
      },
      adapter,
    );
    expect(offset.features.at(-1)?.status).toBe('ok');
    expect(offset.solids).toHaveLength(1);
    expect(offset.solids[0].volume).toBeCloseTo(2000, 1);
  });

  it('joins snapped bodies even with hairline rounding gaps (from Move snapping or rotation)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Body B moved flush with 0.002mm rounding gap (e.g. from Move snap rounding)
    const snappedGapDoc = createNewDocument('SnappedGap');
    snappedGapDoc.features = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 25, 0, 10, 10, 10),
      moveFeature('mv_snap', 'body_b', '-14.998 mm', '0 mm', '0 mm', '0 deg', [25, 5, 5]),
      combineFeature('comb_1', 'join', ['body_a'], ['body_b'], false),
    ];
    const snapped = regenerateDocument(snappedGapDoc, adapter);
    expect(snapped.features.at(-1)?.status, snapped.features.at(-1)?.statusMessage).toBe('ok');
    expect(snapped.solids).toHaveLength(1);
    expect(snapped.solids[0].bodyId).toBe('body_a');
    expect(snapped.solids[0].faces).toHaveLength(6);
    expect(snapped.solids[0].volume).toBeCloseTo(2000.2, 0);

    // Partial-overlap offset flush with 0.01mm gap
    const partialGapDoc = createNewDocument('PartialSnappedGap');
    partialGapDoc.features = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 20, 20, 10),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 20.01, 12, 10, 12, 10),
      combineFeature('comb_1', 'join', ['body_a'], ['body_b'], false),
    ];
    const partial = regenerateDocument(partialGapDoc, adapter);
    expect(partial.features.at(-1)?.status, partial.features.at(-1)?.statusMessage).toBe('ok');
    expect(partial.solids).toHaveLength(1);
    const box = bounds(partial.solids[0]);
    expect(box.max[0]).toBeCloseTo(30.01, 2);
    expect(box.max[1]).toBeCloseTo(24, 2);

    // Rotated 30deg snapped bodies with 0.002mm gap
    const rad = Math.PI / 6;
    const dx = 10.002 * Math.cos(rad);
    const dy = 10.002 * Math.sin(rad);
    const rotDoc = createNewDocument('RotatedSnapped');
    rotDoc.features = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
      moveFeature('mv_a', 'body_a', '0 mm', '0 mm', '0 mm', '30 deg', [0, 0, 0]),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 0, 0, 10, 10, 10),
      moveFeature('mv_b', 'body_b', `${dx} mm`, `${dy} mm`, '0 mm', '30 deg', [0, 0, 0]),
      combineFeature('comb_1', 'join', ['body_a'], ['body_b'], false),
    ];
    const rot = regenerateDocument(rotDoc, adapter);
    expect(rot.features.at(-1)?.status, rot.features.at(-1)?.statusMessage).toBe('ok');
    expect(rot.solids).toHaveLength(1);
    expect(rot.solids[0].faces).toHaveLength(6);
    expect(rot.solids[0].volume).toBeCloseTo(2000.2, 0);
  });

  it('joins chained touching bodies regardless of tool order and merges multiple targets connected by a tool', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Chain: A [0..10], B [10.002..20.002], C [20.004..30.004] with tool order [C, B]
    const chainDoc = createNewDocument('Chain');
    chainDoc.features = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 10.002, 0, 10, 10, 10),
      ...boxFeatures('sk_c', 'ex_c', 'body_c', 20.004, 0, 10, 10, 10),
      combineFeature('comb_chain', 'join', ['body_a'], ['body_c', 'body_b'], false),
    ];
    const chained = regenerateDocument(chainDoc, adapter);
    expect(chained.features.at(-1)?.status, chained.features.at(-1)?.statusMessage).toBe('ok');
    expect(chained.solids).toHaveLength(1);
    expect(chained.solids[0].faces).toHaveLength(6);

    // Two targets [A, C] bridged by tool [B]
    const bridgeDoc = createNewDocument('BridgeTargets');
    bridgeDoc.features = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 10, 0, 10, 10, 10),
      ...boxFeatures('sk_c', 'ex_c', 'body_c', 20, 0, 10, 10, 10),
      combineFeature('comb_bridge', 'join', ['body_a', 'body_c'], ['body_b'], false),
    ];
    const bridged = regenerateDocument(bridgeDoc, adapter);
    expect(bridged.features.at(-1)?.status).toBe('ok');
    expect(bridged.solids).toHaveLength(1);
    expect(bridged.solids[0].bodyId).toBe('body_a');
    expect(bridged.solids[0].volume).toBeCloseTo(3000, 1);
  });

  it('handles flush cut cleanly and builds preview document respecting rollbackIndex', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('FlushCutAndPreview');
    doc.features = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 10, 0, 10, 10, 10),
    ];

    // Cut with flush-touching non-overlapping tool preserves target and consumes tool when keepTools=false
    const flushCut = regenerateDocument(
      {
        ...doc,
        features: [...doc.features, combineFeature('comb_fc', 'cut', ['body_a'], ['body_b'], false)],
      },
      adapter,
    );
    expect(flushCut.features.at(-1)?.status).toBe('ok');
    expect(flushCut.solids.map((s) => s.bodyId)).toEqual(['body_a']);
    expect(flushCut.solids[0].volume).toBeCloseTo(1000, 1);

    // Preview document splices before rollbackIndex when editing
    const docWithLater = {
      ...doc,
      rollbackIndex: 4,
      features: [
        ...doc.features,
        combineFeature('comb_existing', 'cut', ['body_a'], ['body_b'], false),
        ...boxFeatures('sk_later', 'ex_later', 'body_later', 40, 0, 5, 5, 5),
      ],
    };
    const previewDoc = combinePreviewDocument(docWithLater, {
      operation: 'join',
      targetBodies: ['body_a'],
      toolBodies: ['body_b'],
      keepTools: false,
    });
    expect(previewDoc.rollbackIndex).toBeNull();
    expect(previewDoc.features.at(-1)?.id).toBe(COMBINE_PREVIEW_ID);
    const previewRes = regenerateDocument(previewDoc, adapter);
    const previewReport = previewRes.features.find((f) => f.id === COMBINE_PREVIEW_ID);
    expect(previewReport?.status).toBe('ok');
    expect(previewRes.solids).toHaveLength(1);
    expect(previewRes.solids[0].volume).toBeCloseTo(2000, 1);
  });

  it('errors clearly when joining completely disjoint bodies', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('Disjoint');
    doc.features = [
      ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 50, 0, 10, 10, 10),
      combineFeature('comb_disjoint', 'join', ['body_a'], ['body_b'], false),
    ];
    const res = regenerateDocument(doc, adapter);
    expect(res.features.at(-1)?.status).toBe('error');
    expect(res.features.at(-1)?.statusMessage).toMatch(/touch|intersect/i);
  });

  it('cuts with all-faces clearance while keeping the original tool body untouched', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Target: 20x20x10 block [0..20, 0..20, 0..10] -> vol 4000
    // Tool (leg): 6x6x12 peg [7..13, 7..13, 0..12] -> vol 432
    // With 0.1 mm all-faces clearance, cut slot in [0..10] Z becomes 6.2 x 6.2 x 10 = 384.4
    const doc = createNewDocument('CutClearanceAll');
    doc.features = [
      ...boxFeatures('sk_base', 'ex_base', 'body_base', 0, 0, 20, 20, 10),
      ...boxFeatures('sk_leg', 'ex_leg', 'body_leg', 7, 7, 6, 6, 12),
      {
        id: 'comb_clear_all',
        type: 'solid.combine',
        typeVersion: 1,
        name: 'comb_clear_all',
        suppressed: false,
        params: {
          operation: 'cut',
          targetBodies: ['body_base'],
          toolBodies: ['body_leg'],
          keepTools: true,
          clearance: '0.1 mm',
          clearanceScope: 'all',
        },
        refs: {
          targetBodies: [{ kind: 'body', id: 'body_base' }],
          toolBodies: [{ kind: 'body', id: 'body_leg' }],
        },
      },
    ];

    const res = regenerateDocument(doc, adapter);
    expect(res.features.at(-1)?.status, res.features.at(-1)?.statusMessage).toBe('ok');
    expect(res.solids).toHaveLength(2);
    expect(res.solids[0].bodyId).toBe('body_base');
    expect(res.solids[0].volume).toBeCloseTo(4000 - 6.2 * 6.2 * 10, 1);
    // Original leg remains at nominal 6x6x12 = 432
    expect(res.solids[1].bodyId).toBe('body_leg');
    expect(res.solids[1].volume).toBeCloseTo(432, 1);
  });

  it('cuts with selective face clearance using TopoRefs on the tool body', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // First regen without combine to inspect tool face names/signatures
    const prepDoc = createNewDocument('PrepFaces');
    prepDoc.features = [
      ...boxFeatures('sk_base', 'ex_base', 'body_base', 0, 0, 20, 20, 10),
      ...boxFeatures('sk_leg', 'ex_leg', 'body_leg', 7, 7, 6, 6, 12),
    ];
    const prep = regenerateDocument(prepDoc, adapter);
    const legSolid = prep.solids.find((s) => s.bodyId === 'body_leg')!;
    // Pick only the two X side faces (normal along +X or -X)
    const xSideFaces = legSolid.faces.filter((f) => Math.abs(f.normals[0]) > 0.9);
    expect(xSideFaces).toHaveLength(2);
    const clearanceFaces = xSideFaces.map((f) => {
      const entry = legSolid.nameTable.faces.get(f.faceName)!;
      return {
        kind: 'topo' as const,
        body: 'body_leg',
        name: entry.name,
        signature: entry.signature,
        policy: 'best' as const,
      };
    });

    // With 0.2 mm clearance on ONLY X faces, slot is (6 + 0.4) x 6 x 10 = 384
    const res = regenerateDocument(
      {
        ...prepDoc,
        features: [
          ...prepDoc.features,
          {
            id: 'comb_clear_faces',
            type: 'solid.combine',
            typeVersion: 1,
            name: 'comb_clear_faces',
            suppressed: false,
            params: {
              operation: 'cut',
              targetBodies: ['body_base'],
              toolBodies: ['body_leg'],
              keepTools: false,
              clearance: '0.2 mm',
              clearanceScope: 'faces',
            },
            refs: {
              targetBodies: [{ kind: 'body', id: 'body_base' }],
              toolBodies: [{ kind: 'body', id: 'body_leg' }],
              clearanceFaces,
            },
          },
        ],
      },
      adapter,
    );
    expect(res.features.at(-1)?.status, res.features.at(-1)?.statusMessage).toBe('ok');
    expect(res.solids).toHaveLength(1);
    expect(res.solids[0].volume).toBeCloseTo(4000 - 6.4 * 6 * 10, 1);
  });

  it('cuts with all-faces clearance on a filleted tool body without offset-faces closure errors', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const prepDoc = createNewDocument('PrepFilletedTool');
    prepDoc.features = [
      ...boxFeatures('sk_base', 'ex_base', 'body_base', 0, 0, 20, 20, 10),
      ...boxFeatures('sk_leg', 'ex_leg', 'body_leg', 7, 7, 6, 6, 12),
    ];
    const prep = regenerateDocument(prepDoc, adapter);
    const legSolid = prep.solids.find((s) => s.bodyId === 'body_leg')!;
    const verticalEdges = legSolid.edges.slice(0, 4).map((e) => {
      const entry = legSolid.nameTable.edges.get(e.edgeName)!;
      return {
        kind: 'topo' as const,
        body: 'body_leg',
        name: entry.name,
        signature: entry.signature,
        policy: 'best' as const,
      };
    });

    const res = regenerateDocument(
      {
        ...prepDoc,
        features: [
          ...prepDoc.features,
          {
            id: 'fil_leg',
            type: 'solid.fillet',
            typeVersion: 1,
            name: 'fil_leg',
            suppressed: false,
            params: { radius: '1 mm' },
            refs: { edges: verticalEdges },
          },
          {
            id: 'comb_filleted_clear',
            type: 'solid.combine',
            typeVersion: 1,
            name: 'comb_filleted_clear',
            suppressed: false,
            params: {
              operation: 'cut',
              targetBodies: ['body_base'],
              toolBodies: ['body_leg'],
              keepTools: true,
              clearance: '0.1 mm',
              clearanceScope: 'all',
            },
            refs: {
              targetBodies: [{ kind: 'body', id: 'body_base' }],
              toolBodies: [{ kind: 'body', id: 'body_leg' }],
            },
          },
        ],
      },
      adapter,
    );
    expect(res.features.at(-1)?.status, res.features.at(-1)?.statusMessage).toBe('ok');
    expect(res.solids).toHaveLength(2);
    expect(res.solids[0].volume).toBeLessThan(4000 - 300);
  });

  it('cuts with all-faces clearance on a tool body with small concave fillets where whole-solid offset fails', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // L-shaped leg with a 0.05 mm concave fillet (smaller than 0.1 mm clearance)
    // and tall upper section sticking above the base [0..10]
    const lShape: [number, number][] = [
      [5, 5],
      [15, 5],
      [15, 9],
      [9, 9],
      [9, 15],
      [5, 15],
    ];
    const prepDoc = createNewDocument('ConcaveFilletLeg');
    prepDoc.features = [
      ...boxFeatures('sk_base', 'ex_base', 'body_base', 0, 0, 20, 20, 10),
      outlineSketchFeature('sk_leg', [lShape], 'xy'),
      {
        id: 'ex_leg',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'ex_leg',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_leg', 0, lShape.length, 'xy')],
          distance: '25',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_leg',
        },
        refs: {},
      },
    ];
    const prep = regenerateDocument(prepDoc, adapter);
    const legSolid = prep.solids.find((s) => s.bodyId === 'body_leg')!;
    // Fillet all vertical edges with 0.05 mm (< 0.1 mm clearance)
    const verticalEdges = legSolid.edges
      .filter((e) => {
        if (e.points.length < 6) return false;
        const dz = Math.abs(e.points[e.points.length - 1] - e.points[2]);
        return dz > 20;
      })
      .map((e) => {
        const entry = legSolid.nameTable.edges.get(e.edgeName)!;
        return {
          kind: 'topo' as const,
          body: 'body_leg',
          name: entry.name,
          signature: entry.signature,
          policy: 'best' as const,
        };
      });
    expect(verticalEdges.length).toBeGreaterThan(0);

    const res = regenerateDocument(
      {
        ...prepDoc,
        features: [
          ...prepDoc.features,
          {
            id: 'fil_leg',
            type: 'solid.fillet',
            typeVersion: 1,
            name: 'fil_leg',
            suppressed: false,
            params: { radius: '0.05 mm' },
            refs: { edges: verticalEdges },
          },
          {
            id: 'comb_concave_clear',
            type: 'solid.combine',
            typeVersion: 1,
            name: 'comb_concave_clear',
            suppressed: false,
            params: {
              operation: 'cut',
              targetBodies: ['body_base'],
              toolBodies: ['body_leg'],
              keepTools: true,
              clearance: '0.1 mm',
              clearanceScope: 'all',
            },
            refs: {
              targetBodies: [{ kind: 'body', id: 'body_base' }],
              toolBodies: [{ kind: 'body', id: 'body_leg' }],
            },
          },
        ],
      },
      adapter,
    );
    expect(res.features.at(-1)?.status, res.features.at(-1)?.statusMessage).toBe('ok');
    expect(res.solids.map((s) => s.bodyId)).toEqual(['body_base', 'body_leg']);
    // Nominal L-shape cut removes ~640 mm^3 (leaving ~3360). With 0.1 mm clearance
    // all around including corners, cut removes ~680 mm^3 (leaving ~3320).
    expect(res.solids[0].volume).toBeLessThan(3330);
  });

  it('heals split coaxial cylinder seam on combine so no seam line appears and large concave fillets succeed with accurate preview', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { drawnModelEdge } = await import('../adapter');
    const { buildFilletPreview } = await import('../../viewport/filletMesh');
    const { topoEdgeRef } = await import('../../solid/fillet');

    // Box [0..30, 0..40, 0..20], overlapping cylinder along X centered at (y=2, z=22) r=14
    // whose default Circle seam sits along +Y (y=16, z=22), 2mm above the box top (z=20).
    const box = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [30, 0], [30, 40], [0, 40]], holes: [] }],
      { start: 0, end: 20, both: false },
      { featureId: 'box', planeTag: 'xy' },
    );
    const cylCircle: [number, number][] = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      cylCircle.push([14 * Math.cos(a), 14 * Math.sin(a)]);
    }
    const cyl = adapter.extrudeProfiles(
      { origin: [0, 2, 22], x: [0, 1, 0], normal: [1, 0, 0] },
      [{ uv: cylCircle, holes: [] }],
      { start: 0, end: 30, both: false },
      { featureId: 'cyl', planeTag: 'yz' },
    );
    const combined = adapter.combineBodies({
      operation: 'join',
      targets: [{ id: 'b_box', shape: box }],
      tools: [{ id: 'b_cyl', shape: cyl }],
    })[0];
    const tess = adapter.tessellateSolid('b_box', combined.shape, combined.nameTable);

    // Cylinder must heal into one continuous face with zero smooth coaxial seam lines drawn.
    expect(tess.faces.filter((f) => f.geomType === 'cylinder')).toHaveLength(1);
    expect(tess.edges.some((e) => e.isSmooth && e.boundsCurve && drawnModelEdge(e))).toBe(false);

    // Concave corner edge between box top and cylinder fillets cleanly up to 13.7829mm.
    const concave = tess.edges.find(
      (e) => !e.isSeam && !e.isSmooth && e.boundsCurve && e.edgeName.includes('cap.end'),
    );
    expect(concave).toBeTruthy();
    const fil = adapter.filletNamedEdges(combined.shape, 13.7829, [concave!.edgeName], 'fil_big');
    expect(fil.part.isValid()).toBe(true);

    // Preview fillet wraps onto the curved cylinder instead of shooting off along its flat tangent plane.
    const sig = tess.nameTable.edges.get(concave!.edgeName)!.signature;
    const prev = buildFilletPreview([topoEdgeRef('b_box', concave!.edgeName, sig)], [tess], 13.7829);
    const pos = prev.geometry.getAttribute('position') as import('three').BufferAttribute;
    expect(pos.count).toBeGreaterThan(0);
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      if (pos.getY(i) > maxY) maxY = pos.getY(i);
      if (pos.getZ(i) > maxZ) maxZ = pos.getZ(i);
    }
    expect(maxY).toBeLessThan(28);
    expect(maxZ).toBeLessThan(29);
  });

  it('allows large concave cylinder-plane fillets up to shelf width and clamps oversized previews to adjacent face bounds', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { buildFilletPreview } = await import('../../viewport/filletMesh');
    const { topoEdgeRef } = await import('../../solid/fillet');
    const smlib = (adapter as any).smlib;

    // Extruded circle (R=20 at (0,22)) joined to shelf x in [20..45], y in [0..22] (25mm wide).
    const pArc = smlib.ThreePointArc([20, 22, 0], [-20, 22, 0], [0, 2, 0]);
    const wProfile = new smlib.Wire([
      pArc,
      smlib.Line([0, 2, 0], [0, 0, 0]),
      smlib.Line([0, 0, 0], [45, 0, 0]),
      smlib.Line([45, 0, 0], [45, 22, 0]),
      smlib.Line([45, 22, 0], [20, 22, 0]),
    ]);
    const shape = wProfile.toSketch().extrude(30);
    const named = adapter.index(shape);
    const tess = adapter.tessellateSolid('u7', shape, named);
    const u7Edge = tess.edges.find((e) => {
      const mx = (e.points[0] + e.points[e.points.length - 3]) * 0.5;
      const my = (e.points[1] + e.points[e.points.length - 2]) * 0.5;
      return Math.abs(mx - 20) < 0.1 && Math.abs(my - 22) < 0.1;
    })!;
    expect(u7Edge).toBeTruthy();

    // Concave r=40 fits inside the 25mm shelf (contact x = 44.72 < 45) even though r > 25!
    const fil40 = adapter.filletNamedEdges(shape, 40, [u7Edge.edgeName], 'fil_40');
    expect(fil40.part.isValid()).toBe(true);
    expect(fil40.part.volume).toBeGreaterThan(adapter.volume(shape));

    // Larger radii (r=60, 165.0187, 300) pin cleanly at the outer shelf edge x=45 and keep climbing/flattening along the cylinder like Fusion 360.
    const fil60 = adapter.filletNamedEdges(shape, 60, [u7Edge.edgeName], 'fil_60');
    const fil165 = adapter.filletNamedEdges(shape, 165.0187, [u7Edge.edgeName], 'fil_165');
    const fil300 = adapter.filletNamedEdges(shape, 300, [u7Edge.edgeName], 'fil_300');
    expect(fil60.part.isValid()).toBe(true);
    expect(fil165.part.isValid()).toBe(true);
    expect(fil300.part.isValid()).toBe(true);
    expect(fil165.part.volume).toBeGreaterThan(fil60.part.volume);
    expect(fil300.part.volume).toBeGreaterThan(fil165.part.volume);

    // Preview at oversized radius 165.0187 pins to shelf edge x <= 45.1 and climbs higher up the cylinder (maxY) as radius increases!
    const sig = tess.nameTable.edges.get(u7Edge.edgeName)!.signature;
    const prev60 = buildFilletPreview([topoEdgeRef('u7', u7Edge.edgeName, sig)], [tess], 60);
    const prev165 = buildFilletPreview([topoEdgeRef('u7', u7Edge.edgeName, sig)], [tess], 165.0187);
    const prev300 = buildFilletPreview([topoEdgeRef('u7', u7Edge.edgeName, sig)], [tess], 300);
    const maxXY = (prev: ReturnType<typeof buildFilletPreview>) => {
      const pos = prev.geometry.getAttribute('position') as import('three').BufferAttribute;
      expect(pos.count).toBeGreaterThan(0);
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < pos.count; i += 1) {
        if (pos.getX(i) > maxX) maxX = pos.getX(i);
        if (pos.getY(i) > maxY) maxY = pos.getY(i);
      }
      return { maxX, maxY };
    };
    const m60 = maxXY(prev60);
    const m165 = maxXY(prev165);
    const m300 = maxXY(prev300);
    expect(m165.maxX).toBeLessThanOrEqual(45.1);
    expect(m165.maxX).toBeGreaterThan(44.5);
    expect(m300.maxX).toBeLessThanOrEqual(45.1);
    expect(m165.maxY).toBeGreaterThan(m60.maxY);
    expect(m300.maxY).toBeGreaterThan(m165.maxY);
  });

  it('cuts with all-faces clearance on both sides AND bottom when tool sits flush in an existing pocket with 0 overlap', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Target: 30x30x10 block with a 10x10 pocket cut down to z=2 (x in [10,20], y in [10,20], z in [2,10]).
    // Tool: 10x10x18 insert sitting flush inside that exact pocket (x in [10,20], y in [10,20], z in [2,20]),
    // with an internal hollow cavity cut into it so whole-solid / all-overlapping-face offset is exercised.
    const doc = createNewDocument('FlushPocketClearance');
    doc.features.push(
      ...boxFeatures('sk_outer', 'ext_outer', 'body_holder', 0, 0, 30, 30, 10),
      ...boxFeatures('sk_pocket', 'ext_pocket', 'body_pocket_cutter', 10, 10, 10, 10, 8),
      moveFeature('mv_pocket', 'body_pocket_cutter', '0 mm', '0 mm', '2 mm'),
      combineFeature('cmb_pocket', 'cut', ['body_holder'], ['body_pocket_cutter'], false),
      ...boxFeatures('sk_insert', 'ext_insert', 'body_insert', 10, 10, 10, 10, 18),
      moveFeature('mv_insert', 'body_insert', '0 mm', '0 mm', '2 mm'),
      ...boxFeatures('sk_slot', 'ext_slot', 'body_slot_cutter', 12, 12, 6, 6, 17),
      moveFeature('mv_slot', 'body_slot_cutter', '0 mm', '0 mm', '3 mm'),
      combineFeature('cmb_slot', 'cut', ['body_insert'], ['body_slot_cutter'], false),
      {
        id: 'cmb_clearance',
        type: 'solid.combine',
        typeVersion: 1,
        name: 'Combine Clearance',
        suppressed: false,
        params: {
          operation: 'cut',
          targetBodies: ['body_holder'],
          toolBodies: ['body_insert'],
          keepTools: true,
          clearance: '0.2 mm',
          clearanceScope: 'all',
        },
        refs: {
          targetBodies: [{ kind: 'body', id: 'body_holder' }],
          toolBodies: [{ kind: 'body', id: 'body_insert' }],
        },
      },
    );

    const result = regenerateDocument(doc, adapter);
    const holder = result.solids.find((s) => s.bodyId === 'body_holder');
    expect(holder).toBeDefined();

    // Pocket floor should have lowered from z = 2.0 to z = 1.8
    const floorFace = holder!.faces.find((f) => {
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < f.positions.length; i += 3) {
        const z = f.positions[i + 2];
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      return maxZ - minZ < 1e-3 && Math.abs(minZ - 1.8) < 1e-2;
    });
    expect(floorFace).toBeDefined();

    // Pocket X side wall should have widened from x = 10.0 to x = 9.8
    const sideFace = holder!.faces.find((f) => {
      let minX = Infinity;
      let maxX = -Infinity;
      for (let i = 0; i < f.positions.length; i += 3) {
        const x = f.positions[i];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
      return maxX - minX < 1e-3 && Math.abs(minX - 9.8) < 1e-2;
    });
    expect(sideFace).toBeDefined();
  });

  it('keeps 90-degree clearance pocket corners sharp without silently rounding them', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc = createNewDocument('SharpClearanceCorners');
    doc.features.push(
      ...boxFeatures('sk_base', 'ext_base', 'body_base', 0, 0, 20, 20, 10),
      ...boxFeatures('sk_peg', 'ext_peg', 'body_peg', 5, 5, 10, 10, 12),
      moveFeature('mv_peg', 'body_peg', '0 mm', '0 mm', '3 mm'),
      {
        id: 'cmb_cut',
        type: 'solid.combine',
        typeVersion: 1,
        name: 'Combine Cut',
        suppressed: false,
        params: {
          operation: 'cut',
          targetBodies: ['body_base'],
          toolBodies: ['body_peg'],
          keepTools: false,
          clearance: '0.5 mm',
          clearanceScope: 'all',
        },
        refs: {
          targetBodies: [{ kind: 'body', id: 'body_base' }],
          toolBodies: [{ kind: 'body', id: 'body_peg' }],
        },
      },
    );

    const res = regenerateDocument(doc, adapter);
    const base = res.solids.find((s) => s.bodyId === 'body_base')!;
    // All faces remain strictly planar (sharp 90-degree pocket corners, no unwanted round fillet)
    expect(base.faces.every((f) => f.geomType === 'plane')).toBe(true);
  });

  it('uses healed sharp solid offset (zero unwanted fillets) on chamfered+domed tools where native sharp offset fails', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Reproduces a tool body with 4 bottom corner chamfers + 4 dome vertex fillets plunged into a block
    // and subtracted with 1 mm all-faces clearance (where SMLib sharp offset and offsetFaces fail).
    const doc = createNewDocument('ChamferedDomedClearance');
    doc.features = [
      ...boxFeatures('sk_base', 'ex_base', 'body_base', -40, -40, 80, 80, 80),
      ...boxFeatures('sk_tool', 'ex_tool', 'body_tool', -25, -25, 50, 50, 70),
      moveFeature('mv_up', 'body_tool', '0 mm', '0 mm', '80 mm'),
      {
        id: 'ch_1',
        type: 'solid.chamfer',
        typeVersion: 1,
        name: 'Chamfer 1',
        suppressed: false,
        params: {
          mode: 'equal',
          distance1: { expr: '30 mm', unit: 'length' },
          vertices: [
            {
              body: 'body_tool',
              concave: false,
              point: [25, -25, 80],
              tipAxis: [0.577350269, -0.577350269, -0.577350269],
              edgeDirs: [[0, 1, 0], [0, 0, 1], [-1, 0, 0]],
              edgeLengths: [50, 70, 50],
            },
            {
              body: 'body_tool',
              concave: false,
              point: [25, 25, 80],
              tipAxis: [0.577350269, 0.577350269, -0.577350269],
              edgeDirs: [[0, 0, 1], [0, -1, 0], [-1, 0, 0]],
              edgeLengths: [70, 50, 50],
            },
            {
              body: 'body_tool',
              concave: false,
              point: [-25, 25, 80],
              tipAxis: [-0.577350269, 0.577350269, -0.577350269],
              edgeDirs: [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
              edgeLengths: [50, 70, 50],
            },
            {
              body: 'body_tool',
              concave: false,
              point: [-25, -25, 80],
              tipAxis: [-0.577350269, -0.577350269, -0.577350269],
              edgeDirs: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
              edgeLengths: [50, 50, 70],
            },
          ],
        },
        refs: { edges: [] },
      },
      {
        id: 'fil_1',
        type: 'solid.fillet',
        typeVersion: 1,
        name: 'Fillet 1',
        suppressed: false,
        params: {
          radius: { expr: '10 mm', unit: 'length' },
          vertexStyle: 'dome',
          vertices: [
            {
              body: 'body_tool',
              concave: false,
              point: [0, -20, 80],
              tipAxis: [0, -0.47234749, -0.88141242],
              edgeDirs: [[0.70710678, 0.70710678, 0], [0, -0.70710678, 0.70710678], [-0.70710678, 0.70710678, 0]],
              edgeLengths: [28.284, 7.071, 28.284],
            },
            {
              body: 'body_tool',
              concave: false,
              point: [20, 0, 80],
              tipAxis: [0.47234749, 0, -0.88141242],
              edgeDirs: [[0.70710678, 0, 0.70710678], [-0.70710678, 0.70710678, 0], [-0.70710678, -0.70710678, 0]],
              edgeLengths: [7.071, 28.284, 28.284],
            },
            {
              body: 'body_tool',
              concave: false,
              point: [0, 20, 80],
              tipAxis: [0, 0.47234749, -0.88141242],
              edgeDirs: [[0.70710678, -0.70710678, 0], [0, 0.70710678, 0.70710678], [-0.70710678, -0.70710678, 0]],
              edgeLengths: [28.284, 7.071, 28.284],
            },
            {
              body: 'body_tool',
              concave: false,
              point: [-20, 0, 80],
              tipAxis: [-0.47234749, 0, -0.88141242],
              edgeDirs: [[0.70710678, 0.70710678, 0], [0.70710678, -0.70710678, 0], [-0.70710678, 0, 0.70710678]],
              edgeLengths: [28.284, 28.284, 7.071],
            },
          ],
        },
        refs: { edges: [] },
      },
      moveFeature('mv_down', 'body_tool', '0 mm', '0 mm', '-45 mm'),
      {
        id: 'cmb_cut',
        type: 'solid.combine',
        typeVersion: 1,
        name: 'Combine Cut',
        suppressed: false,
        params: {
          operation: 'cut',
          targetBodies: ['body_base'],
          toolBodies: ['body_tool'],
          keepTools: true,
          clearance: '1 mm',
          clearanceScope: 'all',
        },
        refs: {
          targetBodies: [{ kind: 'body', id: 'body_base' }],
          toolBodies: [{ kind: 'body', id: 'body_tool' }],
        },
      },
    ];

    // Capture exact tool & result parts to verify uniform 1 mm clearance everywhere in the pocket
    let toolPart: any = null;
    let cutPart: any = null;
    const origCombine = adapter.combineBodies.bind(adapter);
    adapter.combineBodies = (req: any) => {
      toolPart = req.tools[0].shape;
      const out = origCombine(req);
      cutPart = out[0].shape;
      return out;
    };

    const res = regenerateDocument(doc, adapter);
    expect(res.features.at(-1)?.status, res.features.at(-1)?.statusMessage).toBe('ok');
    expect(res.solids.map((s) => s.bodyId)).toEqual(['body_base', 'body_tool']);
    expect(cutPart.isValid()).toBe(true);
    expect([...cutPart.solids()].length).toBe(1);

    // Every pocket face (excluding the 6 outer faces of [-40..40, -40..40, 0..80]) must have ~1 mm clearance,
    // never 0 mm or 0.577 mm from rigid-translate ghost stamping.
    const pocketFaces = [...cutPart.faces()].filter((f: any) => {
      const b = f.bbox();
      const onOuter =
        (Math.abs(b.min.x - -40) < 0.01 && Math.abs(b.max.x - -40) < 0.01) ||
        (Math.abs(b.min.x - 40) < 0.01 && Math.abs(b.max.x - 40) < 0.01) ||
        (Math.abs(b.min.y - -40) < 0.01 && Math.abs(b.max.y - -40) < 0.01) ||
        (Math.abs(b.min.y - 40) < 0.01 && Math.abs(b.max.y - 40) < 0.01) ||
        (Math.abs(b.min.z - 0) < 0.01 && Math.abs(b.max.z - 0) < 0.01) ||
        (Math.abs(b.min.z - 80) < 0.01 && Math.abs(b.max.z - 80) < 0.01);
      return !onOuter;
    });
    // Crisp sharp offset via Kernos Forge: zero unwanted cylinder fillets, 4 main offset spherical domes,
    // and exact 1.00 mm clearance on every major pocket face (never 0 mm / 0.58 mm translate copies).
    expect(pocketFaces.some((f: any) => f.geomType === 'cylinder')).toBe(false);
    const majorPocketFaces = pocketFaces.filter((f: any) => f.area >= 1);
    expect(majorPocketFaces.length).toBe(13);
    expect(majorPocketFaces.filter((f: any) => f.geomType === 'plane')).toHaveLength(9);
    expect(majorPocketFaces.filter((f: any) => f.geomType === 'sphere')).toHaveLength(4);
    expect(cutPart.isValid({ strict: true })).toBe(true);
    for (const f of majorPocketFaces) {
      const dist = f.distanceTo(toolPart);
      expect(dist).toBeGreaterThan(0.98);
      expect(dist).toBeLessThan(1.02);
    }
  }, 60000);

  it('clips a tall cylindrical tool with upper cross-holes to the target region so clearance cuts fast on both bottom and radial wall', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');

    // Base block: 60x60x20 centered at z=[0..20]
    const basePart = smlib.Box(60, 60, 20).translate(0, 0, 10);
    // Tall cylinder tool: r=10, z=[12..72], with two intersecting cross-holes high up at z=50 & z=52
    let toolPart = smlib.Cylinder(10, 60).translate(0, 0, 42);
    const hole1 = smlib.Cylinder(4, 30).rotate(smlib.Axis.Y, 90).translate(0, 0, 50);
    const hole2 = smlib.Cylinder(4, 30).rotate(smlib.Axis.X, 90).translate(0, 0, 52);
    toolPart = toolPart.cut(hole1).cut(hole2);

    const clearance = 0.5;
    const t0 = performance.now();
    const cutRes = adapter.combineBodies({
      operation: 'cut',
      targets: [{ id: 'base', shape: basePart as any }],
      tools: [{ id: 'cyl', shape: toolPart as any, clearance }],
    });
    const elapsedMs = performance.now() - t0;
    expect(cutRes).toHaveLength(1);
    expect(elapsedMs).toBeLessThan(4000);

    // Nominal cut removes pi * 10^2 * 8 = 2513.27 mm^3.
    // Exact 0.5 mm clearance removes pi * 10.5^2 * 8.5 = 2944.06 mm^3 (both bottom cap AND radial wall!).
    const outPart = cutRes[0].shape as any;
    const removed = basePart.volume - outPart.volume;
    const expectedRemoved = Math.PI * 10.5 * 10.5 * 8.5;
    expect(removed).toBeCloseTo(expectedRemoved, 0);

    // Second identical call (simulating Enter right after preview) hits combineResultCache immediately.
    const t1 = performance.now();
    const cachedRes = adapter.combineBodies({
      operation: 'cut',
      targets: [{ id: 'base', shape: basePart as any }],
      tools: [{ id: 'cyl', shape: toolPart as any, clearance }],
    });
    expect(cachedRes[0].shape).toBe(cutRes[0].shape);
    expect(performance.now() - t1).toBeLessThan(200);
  });
});
