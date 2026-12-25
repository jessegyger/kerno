import { describe, expect, it } from 'vitest';
import '../../solid/mirror';
import '../../solid/fillet';
import '../../solid/move';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../../core/document/types';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { SMLibKernelAdapter, type TessellatedSolid } from '../adapter';
import { regenerateDocument } from '../regen';
import { MIRROR_PREVIEW_ID, mirrorPreviewDocument } from '../../solid/mirrorPreview';
import { applyFilletPreviewResult, screenSolids } from '../../solid/filletPreview';
import type { MirrorPlaneRef } from '../../solid/mirror';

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

function mirrorFeature(
  id: string,
  options: {
    type?: 'bodies' | 'faces';
    bodies?: string[];
    faces?: { body: string; faceName: string; at: [number, number, number] }[];
    plane: MirrorPlaneRef;
    operation: 'join' | 'newBody';
    halfMode?: boolean;
    halfSide?: 1 | -1;
    outputBodies?: string[];
  },
): FeatureNode {
  return {
    id,
    type: 'solid.mirror',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: {
      type: options.type ?? 'bodies',
      bodies: options.bodies ?? [],
      faces: options.faces ?? [],
      plane: options.plane,
      operation: options.operation,
      ...(options.halfMode ? { halfMode: true, halfSide: options.halfSide ?? 1 } : {}),
    },
    refs: {},
    ...(options.outputBodies ? { outputs: { bodies: options.outputBodies } } : {}),
  };
}

describe('SMLib solid.mirror kernel evaluation', () => {
  it('mirrors a body across YZ datum plane as New Body with distinct ID, clean names, outward normals, and filletable edges', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc: DocumentModel = {
      ...createNewDocument('MirrorNewBody'),
      features: [
        ...boxFeatures('sk_a', 'ex_a', 'body_a', 10, 0, 10, 10, 10),
        mirrorFeature('mir_1', {
          type: 'bodies',
          bodies: ['body_a'],
          plane: { kind: 'datum', datum: 'yz' },
          operation: 'newBody',
          outputBodies: ['body_mir'],
        }),
      ],
    };

    const res = regenerateDocument(doc, adapter);
    expect(res.features.at(-1)?.status).toBe('ok');
    expect(res.solids.map((s) => s.bodyId)).toEqual(['body_a', 'body_mir']);

    const orig = res.solids.find((s) => s.bodyId === 'body_a')!;
    const mir = res.solids.find((s) => s.bodyId === 'body_mir')!;
    expect(mir.volume).toBeCloseTo(1000, 3);
    expect(bounds(orig)).toEqual({ min: [10, 0, 0], max: [20, 10, 10] });
    expect(bounds(mir).min[0]).toBeCloseTo(-20, 3);
    expect(bounds(mir).max[0]).toBeCloseTo(-10, 3);
    expect(bounds(mir).min[1]).toBeCloseTo(0, 3);
    expect(bounds(mir).max[1]).toBeCloseTo(10, 3);
    expect(bounds(mir).min[2]).toBeCloseTo(0, 3);
    expect(bounds(mir).max[2]).toBeCloseTo(10, 3);

    // Every mirrored face should have a distinct feat_mir/ face name (not ex_a/)
    expect(mir.faces.every((f) => f.faceName.startsWith('mir_1/'))).toBe(true);
    expect(new Set(mir.faces.map((f) => f.faceName)).size).toBe(6);

    // Verify outward vertex normals on the mirrored box faces (triangle winding matches normal)
    for (const face of mir.faces) {
      const i0 = face.indices[0] * 3;
      const i1 = face.indices[1] * 3;
      const i2 = face.indices[2] * 3;
      const ax = face.positions[i1] - face.positions[i0];
      const ay = face.positions[i1 + 1] - face.positions[i0 + 1];
      const az = face.positions[i1 + 2] - face.positions[i0 + 2];
      const bx = face.positions[i2] - face.positions[i0];
      const by = face.positions[i2 + 1] - face.positions[i0 + 1];
      const bz = face.positions[i2 + 2] - face.positions[i0 + 2];
      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const dot = cx * face.normals[i0] + cy * face.normals[i0 + 1] + cz * face.normals[i0 + 2];
      expect(dot).toBeGreaterThan(0);
    }

    // Downstream fillet on a mirrored edge works cleanly
    const edgeToFillet = mir.edges.find((e) => e.edgeName.startsWith('E{'))!;
    expect(edgeToFillet).toBeTruthy();
    const filletedDoc: DocumentModel = {
      ...doc,
      features: [
        ...doc.features,
        {
          id: 'fillet_1',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'Fillet 1',
          suppressed: false,
          params: { radius: '1mm' },
          refs: {
            edges: [
              {
                kind: 'topo',
                body: 'body_mir',
                name: edgeToFillet.edgeName,
                signature: mir.nameTable.edges.get(edgeToFillet.edgeName)!.signature,
                policy: 'best',
              },
            ],
          },
        },
      ],
    };
    const filletedRes = regenerateDocument(filletedDoc, adapter);
    expect(filletedRes.features.at(-1)?.status).toBe('ok');
    expect(filletedRes.solids.find((s) => s.bodyId === 'body_mir')!.volume).toBeLessThan(1000);
  });

  it('joins a body mirrored across its own planar face into one healed solid without seams', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const baseDoc: DocumentModel = {
      ...createNewDocument('MirrorJoinFace'),
      features: boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
    };
    const baseRes = regenerateDocument(baseDoc, adapter);
    const rightFace = baseRes.solids[0].faces.find(
      (f) => Math.abs((f.signature?.centroid[0] ?? 0) - 10) < 0.05,
    )!;
    expect(rightFace).toBeTruthy();

    const joinDoc: DocumentModel = {
      ...baseDoc,
      features: [
        ...baseDoc.features,
        mirrorFeature('mir_join', {
          type: 'bodies',
          bodies: ['body_a'],
          plane: {
            kind: 'face',
            body: 'body_a',
            faceName: rightFace.faceName,
            at: rightFace.signature!.centroid,
          },
          operation: 'join',
        }),
      ],
    };

    const res = regenerateDocument(joinDoc, adapter);
    expect(res.features.at(-1)?.status).toBe('ok');
    expect(res.solids).toHaveLength(1);
    expect(res.solids[0].bodyId).toBe('body_a');
    expect(res.solids[0].volume).toBeCloseTo(2000, 3);
    expect(bounds(res.solids[0])).toEqual({ min: [0, 0, 0], max: [20, 10, 10] });
    // Coplanar walls heal cleanly into 6 faces
    expect(res.solids[0].faces).toHaveLength(6);
  });

  it('joins a hairline-gap touching mirror via bridge healing and keeps disjoint Join valid', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Box starting at x = 0.004 (snapped hairline gap from YZ plane at x = 0)
    const gapDoc: DocumentModel = {
      ...createNewDocument('MirrorHairlineJoin'),
      features: [
        ...boxFeatures('sk_a', 'ex_a', 'body_a', 0.004, 0, 10, 10, 10),
        mirrorFeature('mir_gap', {
          type: 'bodies',
          bodies: ['body_a'],
          plane: { kind: 'datum', datum: 'yz' },
          operation: 'join',
        }),
      ],
    };
    const gapRes = regenerateDocument(gapDoc, adapter);
    expect(gapRes.features.at(-1)?.status).toBe('ok');
    expect(gapRes.solids).toHaveLength(1);
    expect(gapRes.solids[0].volume).toBeGreaterThan(1999);

    // Disjoint box at x = 15..25 mirrored across YZ with Join -> stays valid as 2 distinct bodies
    const disjointDoc: DocumentModel = {
      ...createNewDocument('MirrorDisjointJoin'),
      features: [
        ...boxFeatures('sk_a', 'ex_a', 'body_a', 15, 0, 10, 10, 10),
        mirrorFeature('mir_disjoint', {
          type: 'bodies',
          bodies: ['body_a'],
          plane: { kind: 'datum', datum: 'yz' },
          operation: 'join',
        }),
      ],
    };
    const disjointRes = regenerateDocument(disjointDoc, adapter);
    expect(disjointRes.features.at(-1)?.status).toBe('ok');
    expect(disjointRes.solids).toHaveLength(2);
    expect(disjointRes.solids[0].volume).toBeCloseTo(1000, 3);
    expect(disjointRes.solids[1].volume).toBeCloseTo(1000, 3);
  });

  it('mirrors Faces (boss protrusion + pocket cutout) in Join and New Body modes', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Base plate [-20..20, -10..10, 0..10] + boss [8..14, -3..3, 10..16]
    const plateAndBoss: DocumentModel = {
      ...createNewDocument('MirrorBossFaces'),
      features: [
        ...boxFeatures('sk_plate', 'ex_plate', 'body_a', -20, -10, 40, 20, 10),
        outlineSketchFeature(
          'sk_boss',
          [
            [
              [8, -3],
              [14, -3],
              [14, 3],
              [8, 3],
            ],
          ],
          'xy',
          {
            origin: [0, 0, 10],
            x: [1, 0, 0],
            y: [0, 1, 0],
            normal: [0, 0, 1],
          },
        ),
        {
          id: 'ex_boss',
          type: 'solid.extrude',
          typeVersion: 1,
          name: 'Boss',
          suppressed: false,
          params: {
            profiles: [
              outlineProfileRef('sk_boss', 0, 4, 'xy', {
                origin: [0, 0, 10],
                x: [1, 0, 0],
                y: [0, 1, 0],
                normal: [0, 0, 1],
              }),
            ],
            distance: '6',
            distance2: '0',
            span: 'one',
            operation: 'join',
            body: 'body_a',
          },
          refs: {},
        },
      ],
    };

    const beforeRes = regenerateDocument(plateAndBoss, adapter);
    expect(beforeRes.solids).toHaveLength(1);
    expect(beforeRes.solids[0].volume).toBeCloseTo(8000 + 216, 2);

    const bossFaces = beforeRes.solids[0].faces
      .filter((f) => (f.signature?.centroid[2] ?? 0) > 10.05)
      .map((f) => ({
        body: 'body_a',
        faceName: f.faceName,
        at: f.signature!.centroid,
      }));
    expect(bossFaces.length).toBe(5); // 4 sides + 1 top cap

    // Join mode: mirrors boss onto x = [-14..-8]
    const joinBossDoc: DocumentModel = {
      ...plateAndBoss,
      features: [
        ...plateAndBoss.features,
        mirrorFeature('mir_boss_join', {
          type: 'faces',
          faces: bossFaces,
          plane: { kind: 'datum', datum: 'yz' },
          operation: 'join',
        }),
      ],
    };
    const joinBossRes = regenerateDocument(joinBossDoc, adapter);
    expect(joinBossRes.features.at(-1)?.status).toBe('ok');
    expect(joinBossRes.solids).toHaveLength(1);
    expect(joinBossRes.solids[0].volume).toBeCloseTo(8000 + 432, 2);

    // New Body mode: creates a separate mirrored boss body
    const newBodyBossDoc: DocumentModel = {
      ...plateAndBoss,
      features: [
        ...plateAndBoss.features,
        mirrorFeature('mir_boss_new', {
          type: 'faces',
          faces: bossFaces,
          plane: { kind: 'datum', datum: 'yz' },
          operation: 'newBody',
          outputBodies: ['body_boss_mir'],
        }),
      ],
    };
    const newBodyBossRes = regenerateDocument(newBodyBossDoc, adapter);
    expect(newBodyBossRes.features.at(-1)?.status).toBe('ok');
    expect(newBodyBossRes.solids).toHaveLength(2);
    const mirBoss = newBodyBossRes.solids.find((s) => s.bodyId === 'body_boss_mir')!;
    expect(mirBoss.volume).toBeCloseTo(216, 2);
    expect(bounds(mirBoss).min[0]).toBeCloseTo(-14, 2);
    expect(bounds(mirBoss).max[0]).toBeCloseTo(-8, 2);

    // Cut/pocket faces mirror: cut a blind pocket [8..14, -3..3, 6..10] and mirror it across YZ
    const plateAndPocket: DocumentModel = {
      ...createNewDocument('MirrorPocketFaces'),
      features: [
        ...boxFeatures('sk_plate', 'ex_plate', 'body_a', -20, -10, 40, 20, 10),
        outlineSketchFeature(
          'sk_pocket',
          [
            [
              [8, -3],
              [14, -3],
              [14, 3],
              [8, 3],
            ],
          ],
          'xy',
          {
            origin: [0, 0, 10],
            x: [1, 0, 0],
            y: [0, 1, 0],
            normal: [0, 0, 1],
          },
        ),
        {
          id: 'ex_pocket',
          type: 'solid.extrude',
          typeVersion: 1,
          name: 'Pocket',
          suppressed: false,
          params: {
            profiles: [
              outlineProfileRef('sk_pocket', 0, 4, 'xy', {
                origin: [0, 0, 10],
                x: [1, 0, 0],
                y: [0, 1, 0],
                normal: [0, 0, 1],
              }),
            ],
            distance: '-4',
            distance2: '0',
            span: 'one',
            operation: 'cut',
            body: 'body_a',
          },
          refs: {},
        },
      ],
    };
    const pocketRes = regenerateDocument(plateAndPocket, adapter);
    expect(pocketRes.solids[0].volume).toBeCloseTo(8000 - 144, 2);
    const pocketFaces = pocketRes.solids[0].faces
      .filter((f) => {
        const c = f.signature?.centroid;
        return c && c[0] > 7 && c[0] < 15 && c[2] > 5.5 && c[2] < 9.95;
      })
      .map((f) => ({
        body: 'body_a',
        faceName: f.faceName,
        at: f.signature!.centroid,
      }));
    expect(pocketFaces.length).toBe(5);

    const mirPocketDoc: DocumentModel = {
      ...plateAndPocket,
      features: [
        ...plateAndPocket.features,
        mirrorFeature('mir_pocket', {
          type: 'faces',
          faces: pocketFaces,
          plane: { kind: 'datum', datum: 'yz' },
          operation: 'join',
        }),
      ],
    };
    const mirPocketRes = regenerateDocument(mirPocketDoc, adapter);
    expect(mirPocketRes.features.at(-1)?.status).toBe('ok');
    expect(mirPocketRes.solids[0].volume).toBeCloseTo(8000 - 288, 2);
  });

  it('builds valid preview documents and resolves non-empty 3D preview solids in Join and New Body modes', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const doc: DocumentModel = {
      ...createNewDocument('MirrorPreview'),
      features: boxFeatures('sk_a', 'ex_a', 'body_a', 0, 0, 10, 10, 10),
    };
    const baseRes = regenerateDocument(doc, adapter);
    const rightFace = baseRes.solids[0].faces.find(
      (f) => Math.abs((f.signature?.centroid[0] ?? 0) - 10) < 0.05,
    )!;
    expect(rightFace).toBeTruthy();

    const plane: MirrorPlaneRef = {
      kind: 'face',
      body: 'body_a',
      faceName: rightFace.faceName,
      at: rightFace.signature!.centroid,
      normal: [1, 0, 0],
      signature: rightFace.signature,
    };

    // Join mode: preview produces one joined 20x10x10 solid with non-empty mesh geometry
    const previewJoin = mirrorPreviewDocument(doc, {
      type: 'bodies',
      bodies: ['body_a'],
      faces: [],
      plane,
      operation: 'join',
    });
    expect(previewJoin.features.at(-1)?.id).toBe(MIRROR_PREVIEW_ID);
    const resJoin = regenerateDocument(previewJoin, adapter);
    const appliedJoin = applyFilletPreviewResult(resJoin.features, resJoin.solids, resJoin.error);
    expect(appliedJoin.error).toBeNull();
    expect(appliedJoin.solids).not.toBeNull();
    expect(appliedJoin.solids!.length).toBe(1);
    const joinShown = screenSolids(appliedJoin.solids, baseRes.solids);
    expect(joinShown[0].volume).toBeCloseTo(2000, 3);
    expect(bounds(joinShown[0])).toEqual({ min: [0, 0, 0], max: [20, 10, 10] });
    expect(joinShown[0].faces.every((f) => f.positions.length > 0 && f.indices.length > 0)).toBe(true);

    // New Body mode: preview produces BOTH original body and mirrored body alongside it
    const previewNew = mirrorPreviewDocument(doc, {
      type: 'bodies',
      bodies: ['body_a'],
      faces: [],
      plane,
      operation: 'newBody',
    });
    const resNew = regenerateDocument(previewNew, adapter);
    const appliedNew = applyFilletPreviewResult(resNew.features, resNew.solids, resNew.error);
    expect(appliedNew.error).toBeNull();
    expect(appliedNew.solids).not.toBeNull();
    expect(appliedNew.solids!.length).toBe(2);
    const newShown = screenSolids(appliedNew.solids, baseRes.solids);
    expect(bounds(newShown[0])).toEqual({ min: [0, 0, 0], max: [10, 10, 10] });
    expect(bounds(newShown[1])).toEqual({ min: [10, 0, 0], max: [20, 10, 10] });
    expect(newShown[1].faces.every((f) => f.positions.length > 0 && f.indices.length > 0)).toBe(true);
  });

  it('symmetrizes a body across its midplane with halfMode and flips kept side with halfSide', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // 40 x 20 x 10 box centered on YZ plane (x = -20..20) with a 4 x 4 x 10 slot cut ONLY on +X side (x = 8..12)
    const cutUv: [number, number][] = [
      [8, -2],
      [12, -2],
      [12, 2],
      [8, 2],
    ];
    const baseFeatures: FeatureNode[] = [
      ...boxFeatures('sk_box', 'ex_box', 'body_a', -20, -10, 40, 20, 10),
      outlineSketchFeature('sk_cut', [cutUv], 'xy'),
      {
        id: 'ex_cut',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'ex_cut',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_cut', 0, cutUv.length, 'xy')],
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_a',
        },
        refs: {},
      },
    ];
    const boxVol = 40 * 20 * 10; // 8000
    const cutVol = 4 * 4 * 10; // 160

    // Keep +X side (halfSide: 1, the side WITH the slot) -> mirrors slot onto BOTH sides
    const resKeepHole = regenerateDocument(
      {
        ...createNewDocument('MirrorHalfHole'),
        features: [
          ...baseFeatures,
          mirrorFeature('mir_half_pos', {
            type: 'bodies',
            bodies: ['body_a'],
            plane: { kind: 'datum', datum: 'yz' },
            operation: 'join',
            halfMode: true,
            halfSide: 1,
          }),
        ],
      },
      adapter,
    );
    expect(resKeepHole.features.at(-1)?.status).toBe('ok');
    expect(resKeepHole.solids).toHaveLength(1);
    expect(resKeepHole.solids[0].volume).toBeCloseTo(boxVol - 2 * cutVol, 2);

    // Keep -X side (halfSide: -1, the SOLID side without the slot) -> solid block on BOTH sides
    const resKeepSolid = regenerateDocument(
      {
        ...createNewDocument('MirrorHalfSolid'),
        features: [
          ...baseFeatures,
          mirrorFeature('mir_half_neg', {
            type: 'bodies',
            bodies: ['body_a'],
            plane: { kind: 'datum', datum: 'yz' },
            operation: 'join',
            halfMode: true,
            halfSide: -1,
          }),
        ],
      },
      adapter,
    );
    expect(resKeepSolid.features.at(-1)?.status).toBe('ok');
    expect(resKeepSolid.solids).toHaveLength(1);
    expect(resKeepSolid.solids[0].volume).toBeCloseTo(boxVol, 2);
  });
});
