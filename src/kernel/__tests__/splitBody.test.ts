import { describe, expect, it } from 'vitest';
import '../../solid/splitBody';
import '../../solid/move';
import '../../solid/fillet';
import '../../solid/chamfer';
import '../../core/commands/coreCommands';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../../core/document/types';
import { signatureFromOrigin, topoFaceRef } from '../../core/naming/topoRef';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { SMLibKernelAdapter, type TessellatedSolid } from '../adapter';
import { regenerateDocument } from '../regen';
import { PLUGIN_PREVIEW_ID } from '../../solid/filletPreview';
import type { SplitBodyToolRef } from '../../solid/splitBody';

function boxFeatures(
  sketchId: string,
  extrudeId: string,
  bodyId: string,
  x0: number,
  y0: number,
  w: number,
  d: number,
  h: number,
  startZ = 0,
): FeatureNode[] {
  const uv: [number, number][] = [
    [x0, y0],
    [x0 + w, y0],
    [x0 + w, y0 + d],
    [x0, y0 + d],
  ];
  const placement =
    startZ !== 0
      ? {
          origin: [0, 0, startZ] as [number, number, number],
          x: [1, 0, 0] as [number, number, number],
          y: [0, 1, 0] as [number, number, number],
          normal: [0, 0, 1] as [number, number, number],
        }
      : undefined;
  return [
    outlineSketchFeature(sketchId, [uv], 'xy', placement),
    {
      id: extrudeId,
      type: 'solid.extrude',
      typeVersion: 1,
      name: extrudeId,
      suppressed: false,
      params: {
        profiles: [outlineProfileRef(sketchId, 0, uv.length, 'xy', placement)],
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

function splitFeature(
  id: string,
  targetBodies: string[],
  tool: SplitBodyToolRef,
  extendTool = true,
): FeatureNode {
  return {
    id,
    type: 'solid.splitBody',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: { targetBodies, tool, extendTool },
    refs: {
      targetBodies: targetBodies.map((b) => ({ kind: 'body', id: b })),
    },
  };
}

function moveFeature(id: string, body: string, tx: string, ty = '0 mm', tz = '0 mm'): FeatureNode {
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
      rz: '0 deg',
      pivot: [0, 0, 0],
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

describe('SMLib solid.splitBody kernel evaluation', () => {
  it('splits a body with a datum plane into independent valid bodies with named cut faces', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc: DocumentModel = {
      ...createNewDocument('DatumSplit'),
      features: [
        // 20x20x20 box centered in Z (-10..10), X (0..20), Y (0..20)
        ...boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 20, 20, 20, -10),
        splitFeature('feat_split', ['body_a'], { kind: 'datum', id: 'dat_plane_xy' }, true),
      ],
    };

    const res = regenerateDocument(doc, adapter);
    expect(res.features.at(-1)?.status).toBe('ok');
    expect(res.solids.map((s) => s.bodyId)).toEqual(['body_a', 'body_a#2']);

    for (const s of res.solids) {
      expect(s.volume).toBeCloseTo(4000, 1);
      // Every face should be cleanly named (original faces + named cut cap face)
      expect(s.faces.every((f) => f.faceName.length > 0)).toBe(true);
      expect(s.faces.some((f) => f.faceName.startsWith('feat_split/'))).toBe(true);
    }

    // Prove piece #2 can be moved, filleted, and deleted independently
    const piece2 = res.solids[1];
    const cutEdge = piece2.edges.find((e) => e.edgeName.includes('feat_split/'));
    expect(cutEdge).toBeDefined();

    const postDoc: DocumentModel = {
      ...doc,
      features: [
        ...doc.features,
        moveFeature('feat_move', 'body_a#2', '15 mm'),
        {
          id: 'feat_fillet',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet 1',
          suppressed: false,
          params: { radius: '1 mm' },
          refs: {
            edges: [
              {
                kind: 'topo',
                body: 'body_a#2',
                name: cutEdge!.edgeName,
                signature: piece2.nameTable.edges.get(cutEdge!.edgeName)!.signature,
                policy: 'best',
              },
            ],
          },
        },
      ],
    };

    const postRes = regenerateDocument(postDoc, adapter);
    expect(postRes.features.at(-1)?.status).toBe('ok');
    expect(postRes.solids).toHaveLength(2);
    expect(bounds(postRes.solids[1]).min[0]).toBeCloseTo(15, 1);
    expect(bounds(postRes.solids[0]).min[0]).toBeCloseTo(0, 1);

    // Delete piece #2 independently
    const delDoc: DocumentModel = {
      ...postDoc,
      features: [
        ...postDoc.features,
        {
          id: 'feat_del',
          type: 'solid.removeBody',
          typeVersion: 1,
          name: 'Remove 1',
          suppressed: false,
          params: { body: 'body_a#2' },
          refs: { body: { kind: 'body', id: 'body_a#2' } },
        },
      ],
    };
    const delRes = regenerateDocument(delDoc, adapter);
    expect(delRes.solids.map((s) => s.bodyId)).toEqual(['body_a']);
  });

  it('splits with a planar solid face and respects Extend Splitting Tool on vs off', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Target body: [0..40, 0..40, 0..20]
    // Tool body: [10..20, 15..25, 0..10] (its x=20 face is only 10x10, smaller than target 40x20)
    const baseFeatures = [
      ...boxFeatures('sk_t', 'ex_t', 'body_target', 0, 0, 40, 40, 20),
      ...boxFeatures('sk_tool', 'ex_tool', 'body_tool', 10, 15, 10, 10, 10),
    ];
    const baseDoc: DocumentModel = { ...createNewDocument('Base'), features: baseFeatures };
    const baseRes = regenerateDocument(baseDoc, adapter);
    const toolSolid = baseRes.solids.find((s) => s.bodyId === 'body_tool')!;
    const posXFace = toolSolid.faces.find((f) => {
      const c = f.signature?.centroid;
      return c && Math.abs(c[0] - 20) < 0.05;
    })!;
    expect(posXFace).toBeDefined();

    const toolRef: SplitBodyToolRef = {
      kind: 'face',
      body: 'body_tool',
      faceName: posXFace.faceName,
      origin: [20, 20, 5],
      normal: [1, 0, 0],
      faceRef: topoFaceRef(
        'body_tool',
        posXFace.faceName,
        posXFace.signature ?? signatureFromOrigin([20, 20, 5]),
      ),
    };

    // extendTool = true -> splits full target across x = 20
    const extDoc: DocumentModel = {
      ...createNewDocument('ExtFace'),
      features: [...baseFeatures, splitFeature('feat_split', ['body_target'], toolRef, true)],
    };
    const extRes = regenerateDocument(extDoc, adapter);
    expect(extRes.features.at(-1)?.status).toBe('ok');
    expect(extRes.solids.map((s) => s.bodyId)).toEqual(['body_target', 'body_target#2', 'body_tool']);
    expect(extRes.solids[0].volume).toBeCloseTo(16000, 1);
    expect(extRes.solids[1].volume).toBeCloseTo(16000, 1);

    // extendTool = false -> finite 10x10 face does not cut through 40x20 target
    const noExtDoc: DocumentModel = {
      ...createNewDocument('NoExtFace'),
      features: [...baseFeatures, splitFeature('feat_split', ['body_target'], toolRef, false)],
    };
    const noExtRes = regenerateDocument(noExtDoc, adapter);
    expect(noExtRes.features.at(-1)?.status).toBe('error');
    expect(noExtRes.features.at(-1)?.statusMessage).toMatch(/extend splitting tool/i);
    expect(noExtRes.solids.map((s) => s.bodyId)).toEqual(['body_target', 'body_tool']);

    // Move tool body upstream -> topo ref resolves live moved face at x = 25
    const movedDoc: DocumentModel = {
      ...createNewDocument('MovedFace'),
      features: [
        ...baseFeatures,
        moveFeature('feat_move_tool', 'body_tool', '5 mm'),
        splitFeature('feat_split', ['body_target'], toolRef, true),
      ],
    };
    const movedRes = regenerateDocument(movedDoc, adapter);
    expect(movedRes.features.at(-1)?.status).toBe('ok');
    const vols = movedRes.solids
      .filter((s) => s.bodyId.startsWith('body_target'))
      .map((s) => s.volume)
      .sort((a, b) => a - b);
    expect(vols[0]).toBeCloseTo(12000, 1);
    expect(vols[1]).toBeCloseTo(20000, 1);
  });

  it('splits with a 2D sketch line and open chain, respecting extendTool', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const shortLineSketch: FeatureNode = {
      id: 'sk_cut',
      type: 'sketch',
      typeVersion: 1,
      name: 'Sketch Cut',
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [
          { id: 'ln_1', start: [5, 10], length: '10', angle: '0 deg' }, // x: 5..15, y: 10 (inside 0..20 box)
        ],
      },
      refs: {},
    };

    const baseFeatures = [
      ...boxFeatures('sk_b', 'ex_b', 'body_b', 0, 0, 20, 20, 10),
      shortLineSketch,
    ];

    const lineTool: SplitBodyToolRef = {
      kind: 'sketchCurve',
      sketchId: 'sk_cut',
      lineIds: ['ln_1'],
      plane: 'xy',
    };

    // Extended sketch line splits the box cleanly along y = 10
    const extRes = regenerateDocument(
      {
        ...createNewDocument('LineExt'),
        features: [...baseFeatures, splitFeature('feat_split', ['body_b'], lineTool, true)],
      },
      adapter,
    );
    expect(extRes.features.at(-1)?.status).toBe('ok');
    expect(extRes.solids.map((s) => s.bodyId)).toEqual(['body_b', 'body_b#2']);
    expect(extRes.solids[0].volume).toBeCloseTo(2000, 1);
    expect(extRes.solids[1].volume).toBeCloseTo(2000, 1);

    // Non-extended short sketch line does not cut cleanly through
    const noExtRes = regenerateDocument(
      {
        ...createNewDocument('LineNoExt'),
        features: [...baseFeatures, splitFeature('feat_split', ['body_b'], lineTool, false)],
      },
      adapter,
    );
    expect(noExtRes.features.at(-1)?.status).toBe('error');

    // Open 2-line chain extending across the box
    const chainSketch: FeatureNode = {
      id: 'sk_chain',
      type: 'sketch',
      typeVersion: 1,
      name: 'Sketch Chain',
      suppressed: false,
      params: {
        plane: 'xy',
        lines: [
          { id: 'ln_a', start: [0, 5], length: String(Math.hypot(10, 5)), angle: `${(Math.atan2(5, 10) * 180) / Math.PI} deg` },
          { id: 'ln_b', start: [10, 10], length: String(Math.hypot(10, 5)), angle: `${(Math.atan2(-5, 10) * 180) / Math.PI} deg` },
        ],
      },
      refs: {},
    };
    const chainRes = regenerateDocument(
      {
        ...createNewDocument('ChainSplit'),
        features: [
          ...boxFeatures('sk_b', 'ex_b', 'body_b', 0, 0, 20, 20, 10),
          chainSketch,
          splitFeature(
            'feat_split',
            ['body_b'],
            { kind: 'sketchCurve', sketchId: 'sk_chain', lineIds: ['ln_a', 'ln_b'], plane: 'xy' },
            true,
          ),
        ],
      },
      adapter,
    );
    expect(chainRes.features.at(-1)?.status).toBe('ok');
    expect(chainRes.solids.map((s) => s.bodyId)).toEqual(['body_b', 'body_b#2']);
    expect(chainRes.solids[0].volume + chainRes.solids[1].volume).toBeCloseTo(4000, 1);
  });

  it('handles multi-body splits, preserves unsplit and unaffected bodies, and reports non-intersecting error', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc: DocumentModel = {
      ...createNewDocument('MultiSplit'),
      features: [
        ...boxFeatures('sk_1', 'ex_1', 'body_1', -10, 0, 20, 10, 10), // crosses x=0 (YZ)
        ...boxFeatures('sk_2', 'ex_2', 'body_2', -5, 20, 10, 10, 10), // crosses x=0 (YZ)
        ...boxFeatures('sk_3', 'ex_3', 'body_3', 20, 0, 10, 10, 10), // does NOT cross x=0
        ...boxFeatures('sk_u', 'ex_u', 'body_untouched', -5, -20, 10, 10, 10), // unselected
        splitFeature(
          'feat_split',
          ['body_1', 'body_2', 'body_3'],
          { kind: 'datum', id: 'dat_plane_yz' },
          true,
        ),
      ],
    };

    const res = regenerateDocument(doc, adapter);
    expect(res.features.at(-1)?.status).toBe('ok');
    expect(res.solids.map((s) => s.bodyId)).toEqual([
      'body_1',
      'body_1#2',
      'body_2',
      'body_2#2',
      'body_3',
      'body_untouched',
    ]);

    // Selecting ONLY body_3 with YZ plane -> none of the selected bodies intersect
    const missDoc: DocumentModel = {
      ...createNewDocument('MissSplit'),
      features: [
        ...boxFeatures('sk_3', 'ex_3', 'body_3', 20, 0, 10, 10, 10),
        splitFeature('feat_split', ['body_3'], { kind: 'datum', id: 'dat_plane_yz' }, true),
      ],
    };
    const missRes = regenerateDocument(missDoc, adapter);
    expect(missRes.features.at(-1)?.status).toBe('error');
    expect(missRes.features.at(-1)?.statusMessage).toMatch(/does not intersect/i);
    expect(missRes.solids.map((s) => s.bodyId)).toEqual(['body_3']);

    // Preview document regenerates cleanly
    const previewDoc: DocumentModel = {
      ...createNewDocument('PreviewSplit'),
      features: [
        ...boxFeatures('sk_1', 'ex_1', 'body_1', -10, 0, 20, 10, 10),
        {
          id: PLUGIN_PREVIEW_ID,
          type: 'solid.splitBody',
          typeVersion: 1,
          name: 'Split Body Preview',
          suppressed: false,
          params: {
            targetBodies: ['body_1'],
            tool: { kind: 'datum', id: 'dat_plane_yz' },
            extendTool: true,
          },
          refs: {
            targetBodies: [{ kind: 'body', id: 'body_1' }],
            tool: { kind: 'datum', id: 'dat_plane_yz' },
          },
          status: 'ok',
        },
      ],
    };
    const previewRes = regenerateDocument(previewDoc, adapter);
    expect(previewRes.features.at(-1)?.id).toBe(PLUGIN_PREVIEW_ID);
    expect(previewRes.features.at(-1)?.status).toBe('ok');
    expect(previewRes.solids.map((s) => s.bodyId)).toEqual(['body_1', 'body_1#2']);
  });

  it('splits a stepped body along its own coplanar shoulder face when extendTool is enabled', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Stepped body: 20x20x10 base (Z=0..10) + 10x10x10 boss joined on top (Z=10..20).
    // Splitting at Z=10 (coplanar with the shoulder face) must cleanly separate base and boss.
    const boss = boxFeatures('sk_boss', 'ex_boss', 'body_stepped', -5, -5, 10, 10, 10, 10);
    boss[1] = {
      ...boss[1],
      params: { ...boss[1].params, operation: 'join' },
    };
    const doc: DocumentModel = {
      ...createNewDocument('SteppedShoulderSplit'),
      features: [
        ...boxFeatures('sk_base', 'ex_base', 'body_stepped', -10, -10, 20, 20, 10),
        ...boss,
        splitFeature(
          'feat_split_shoulder',
          ['body_stepped'],
          { kind: 'constructionPlane', id: 'cp_shoulder', origin: [0, 0, 10], normal: [0, 0, 1] },
          true,
        ),
      ],
    };

    const res = regenerateDocument(doc, adapter);
    expect(res.features.at(-1)?.status).toBe('ok');
    expect(res.solids.map((s) => s.bodyId)).toEqual(['body_stepped', 'body_stepped#2']);
    const vols = res.solids.map((s) => s.volume).sort((a, b) => a - b);
    expect(vols[0]).toBeCloseTo(1000, 0);
    expect(vols[1]).toBeCloseTo(4000, 0);
  });
});
