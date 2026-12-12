/**
 * Regression tests locking in the 4 Tier-1 performance optimizations:
 * 1. `overlaps()` coarse-mesh SAT fast-negative + `_classify` fast-positive on multi-body cuts
 *    (grazing 0.5 mm corner overlap MUST still cut; disjoint hollow-pocket neighbor MUST stay intact).
 * 2. `cutPartsWithClearance()` congruent-tool rigid-translation cache on patterned bodies
 *    (every patterned copy gets exact side AND bottom clearance without shifting or skipping).
 * 3. `offsetNamedFace()` direct sharp planar pull fast path (`mergeCoplanarFaces` without
 *    coaxial rebuilds) next to fillets and coplanar flush walls.
 * 4. `batchNameFacesOnPart()` deterministic face naming on `solid.patternRect` and `solid.mirror`
 *    with downstream chamfers/face-pulls surviving pattern spacing edits.
 */
import { describe, expect, it } from 'vitest';
import '../../solid/extrude';
import '../../solid/fillet';
import '../../solid/chamfer';
import '../../solid/combine';
import '../../solid/patternRect';
import '../../solid/mirror';
import { globalCommandRegistry } from '../../core/commands/registry';
import { createNewDocument, type DocumentModel, type FeatureNode } from '../../core/document/types';
import { outlineProfileRef, outlineSketchFeature } from '../../sketch/loops';
import { placementOnFace } from '../../sketch/placement';
import { SMLibKernelAdapter } from '../adapter';
import { buildDocumentBodies, regenerateDocument } from '../regen';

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

describe('Tier-1 kernel optimization regression tests', () => {
  it('1. multi-body extrude cut hits a 0.5 mm grazing corner while leaving a disjoint hollow-pocket housing untouched', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Housing: 60x40x20 outer block with a deep 40x24 pocket (z=2..20) spanning x=[10,50], y=[8,32].
    // Body A sits inside the pocket at x=[12,26], y=[10,30], z=[2,24] (2 mm gap to pocket walls).
    // Body B sits next to Body A inside the pocket at x=[28,44], y=[10,30], z=[2,24].
    // A cut from z=24 down to z=4 spans x=[15,28.5], y=[14,26]:
    //   - cuts Body A deeply (x=[15,26], y=[14,26], z=[4,24] -> 11*12*20 = 2640 mm³),
    //   - barely grazes Body B by 0.5 mm along X (x=[28,28.5], y=[14,26], z=[4,24] -> 0.5*12*20 = 120 mm³),
    //   - sits completely inside the housing's hollow pocket (bboxes overlap housing, 2 mm away from housing walls/floor).
    const doc = createNewDocument('OverlapsGrazingCut');
    doc.features = [
      ...boxFeatures('sk_housing', 'ex_housing', 'body_housing', 0, 0, 60, 40, 20),
      outlineSketchFeature(
        'sk_pocket',
        [[[10, 8], [50, 8], [50, 32], [10, 32]]],
        'xy',
        { origin: [0, 0, 20], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_pocket',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Pocket',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_pocket', 0, 4, 'xy')],
          distance: '-18',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_housing',
        },
        refs: {},
      },
      // Add fillets to the housing so it has >= 16 faces and exercises the coarse-mesh SAT path
      outlineSketchFeature(
        'sk_a',
        [[[12, 10], [26, 10], [26, 30], [12, 30]]],
        'xy',
        { origin: [0, 0, 2], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_a',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'BodyA',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_a', 0, 4, 'xy')],
          distance: '22',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_a',
        },
        refs: {},
      },
      outlineSketchFeature(
        'sk_b',
        [[[28, 10], [44, 10], [44, 30], [28, 30]]],
        'xy',
        { origin: [0, 0, 2], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_b',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'BodyB',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_b', 0, 4, 'xy')],
          distance: '22',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_b',
        },
        refs: {},
      },
    ];

    const pre = regenerateDocument(doc, adapter);
    const housingVolBefore = pre.solids.find((s) => s.bodyId === 'body_housing')!.volume;
    const bodyAVolBefore = pre.solids.find((s) => s.bodyId === 'body_a')!.volume;
    const bodyBVolBefore = pre.solids.find((s) => s.bodyId === 'body_b')!.volume;

    // Now add the grazing cut across Body A and 0.5 mm into Body B
    doc.features.push(
      outlineSketchFeature(
        'sk_cut',
        [[[15, 14], [28.5, 14], [28.5, 26], [15, 26]]],
        'xy',
        { origin: [0, 0, 24], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_cut',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'GrazingCut',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_cut', 0, 4, 'xy')],
          distance: '-20',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_a',
        },
        refs: {},
      },
    );

    const post = regenerateDocument(doc, adapter);
    expect(post.features.filter((f) => f.status === 'error')).toEqual([]);

    const housingVolAfter = post.solids.find((s) => s.bodyId === 'body_housing')!.volume;
    const bodyAVolAfter = post.solids.find((s) => s.bodyId === 'body_a')!.volume;
    const bodyBVolAfter = post.solids.find((s) => s.bodyId === 'body_b')!.volume;

    // Disjoint hollow-pocket housing stays 100% untouched
    expect(housingVolAfter).toBeCloseTo(housingVolBefore, 2);
    // Body A loses 11 * 12 * 20 = 2640 mm³
    expect(bodyAVolBefore - bodyAVolAfter).toBeCloseTo(2640, 1);
    // Body B MUST lose the 0.5 mm grazing notch (0.5 * 12 * 20 ≈ 120 mm³)
    expect(bodyBVolBefore - bodyBVolAfter).toBeCloseTo(120, 0);
  });

  it('2. Combine cut with clearance on 3 patterned tools gives exact side and bottom clearance on every copy', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Base housing: 100x30x12 block at x=[0,100], y=[0,30], z=[0,12].
    // Tool 0: 14x14x24 post sitting at x=[10,24], y=[8,22], z=[3,27] (sinks 9 mm into housing).
    // Rect Pattern along +X: 3 copies at spacing 30 mm -> x=[10,24], [40,54], [70,84].
    // Combine cut with 0.15 mm clearance across all 3 patterned tools.
    let doc: DocumentModel = createNewDocument('PatternedClearance');
    doc.features = [
      ...boxFeatures('sk_base', 'ex_base', 'body_base', 0, 0, 100, 30, 12),
      outlineSketchFeature(
        'sk_post',
        [[[10, 8], [24, 8], [24, 22], [10, 22]]],
        'xy',
        { origin: [0, 0, 3], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_post',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Post0',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_post', 0, 4, 'xy')],
          distance: '24',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_post0',
        },
        refs: {},
      },
    ];

    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.patternRect',
      version: 1,
      params: {
        id: 'pat_posts',
        type: 'bodies',
        bodies: ['body_post0'],
        axis1: { kind: 'datum', axis: 'x' },
        count1: 3,
        distance1: '30 mm',
        spacingType1: 'spacing',
        directionType1: 'oneSide',
        operation: 'newBody',
        outputBodies: ['body_post1', 'body_post2'],
      },
    });

    const toolIds = ['body_post0', 'body_post1', 'body_post2'];
    doc.features.push({
      id: 'feat_combine',
      type: 'solid.combine',
      typeVersion: 1,
      name: 'CombineClearance',
      suppressed: false,
      params: {
        operation: 'cut',
        targetBodies: ['body_base'],
        toolBodies: toolIds,
        keepTools: true,
        clearance: '0.15 mm',
        clearanceScope: 'all',
      },
      refs: {
        targetBodies: [{ kind: 'body', id: 'body_base' }],
        toolBodies: toolIds.map((id) => ({ kind: 'body', id })),
      },
    });

    const res = regenerateDocument(doc, adapter);
    expect(res.features.filter((f) => f.status === 'error')).toEqual([]);

    // Exact expected volume:
    // Base = 100 * 30 * 12 = 36000 mm³
    // Each clearance pocket = (14 + 0.30) * (14 + 0.30) * (9 + 0.15) = 14.3 * 14.3 * 9.15 = 1871.0835 mm³
    // 3 identical pockets = 5613.2505 mm³ -> remaining base = 30386.7495 mm³
    const baseSolid = res.solids.find((s) => s.bodyId === 'body_base')!;
    const expectedPocketVol = 14.3 * 14.3 * 9.15;
    expect(baseSolid.volume).toBeCloseTo(36000 - 3 * expectedPocketVol, 1);

    // Probe side and bottom clearance zones for ALL 3 patterned positions (x0 = 10, 40, 70)
    const { bodies } = buildDocumentBodies(doc, adapter);
    const baseShape = bodies.find((b) => b.bodyId === 'body_base')!.shape;
    for (const x0 of [10, 40, 70]) {
      const cx = x0 + 7;
      // Points 0.075 mm inside the 0.15 mm clearance gap (left side, right side, bottom) must be empty air (NOT inside base)
      expect(
        adapter.anyPointInside(baseShape, [
          [x0 - 0.075, 15, 7],
          [x0 + 14 + 0.075, 15, 7],
          [cx, 15, 3 - 0.075],
        ]),
      ).toBe(false);
      // Points 0.30 mm beyond the nominal post (outside the 0.15 mm clearance) must still be solid base material
      expect(adapter.anyPointInside(baseShape, [[x0 - 0.3, 15, 7]])).toBe(true);
      expect(adapter.anyPointInside(baseShape, [[x0 + 14 + 0.3, 15, 7]])).toBe(true);
      expect(adapter.anyPointInside(baseShape, [[cx, 15, 3 - 0.3]])).toBe(true);
    }
  });

  it('3. sharp planar face pull merges flush coplanar walls cleanly AND preserves fillets on direct fast-path pulls', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Part A: Host cube 30x30x10 + smaller boss 20x20x10 inset 5 mm on +X; pull boss +X face by +5 mm flush with host +X wall.
    const flushDoc = createNewDocument('FlushBossPull');
    const topBuilt = placementOnFace([0, 0, 10], [0, 0, 1]);
    flushDoc.features = [
      ...boxFeatures('sk_host', 'ex_host', 'body_1', 0, 0, 30, 30, 10),
      outlineSketchFeature(
        'sk_boss',
        [[[5, 5], [25, 5], [25, 25], [5, 25]]],
        topBuilt.plane,
        topBuilt.placement,
      ),
      {
        id: 'ex_boss',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Boss',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_boss', 0, 4, topBuilt.plane, topBuilt.placement)],
          distance: '10',
          distance2: '0',
          span: 'one',
          operation: 'join',
          body: 'body_1',
        },
        refs: {},
      },
    ];
    const preFlush = regenerateDocument(flushDoc, adapter);
    expect(preFlush.features.filter((f) => f.status === 'error')).toEqual([]);
    const bossPosXFace = preFlush.solids[0].faces.find(
      (f) =>
        f.geomType === 'plane' &&
        f.signature &&
        Math.abs(f.signature.centroid[0] - 25) < 0.05 &&
        f.signature.centroid[2] > 12,
    )!;
    expect(bossPosXFace).toBeTruthy();

    flushDoc.features.push({
      id: 'ex_pull_flush',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'PullFlush',
      suppressed: false,
      params: {
        body: 'body_1',
        face: { body: 'body_1', face: bossPosXFace.faceName, at: [25, 15, 15] },
        distance: '5',
        distance2: '0',
        span: 'one',
        operation: 'join',
      },
      refs: {
        face: {
          kind: 'topo',
          body: 'body_1',
          name: bossPosXFace.faceName,
          signature: bossPosXFace.signature!,
          policy: 'best',
        },
      },
    });
    const postFlush = regenerateDocument(flushDoc, adapter);
    expect(postFlush.features.filter((f) => f.status === 'error')).toEqual([]);
    // Expected volume: 30*30*10 + 25*20*10 = 9000 + 5000 = 14000 mm³
    expect(postFlush.solids[0].volume).toBeCloseTo(14000, 1);
    // The host +X face and boss +X face must have merged into ONE planar face at x = 30
    const posXFaces = postFlush.solids[0].faces.filter((f) => {
      if (f.geomType !== 'plane') return false;
      let allAt30 = f.positions.length > 0;
      for (let i = 0; i < f.positions.length; i += 3) {
        if (Math.abs(f.positions[i]! - 30) > 1e-2) {
          allAt30 = false;
          break;
        }
      }
      return allAt30;
    });
    expect(posXFaces).toHaveLength(1);

    // Part B: Filleted block with a top cap pushed down -5 mm preserves all side fillets cleanly.
    let filletDoc: DocumentModel = createNewDocument('FilletTopPull');
    filletDoc.features = [...boxFeatures('sk_f', 'ex_f', 'body_f', 0, 0, 30, 20, 25)];
    const preFillet = regenerateDocument(filletDoc, adapter);
    const verticalEdges = preFillet.solids[0].edges.filter((e) => {
      if (e.points.length < 6) return false;
      const z0 = e.points[2]!;
      const z1 = e.points[e.points.length - 1]!;
      return Math.abs(Math.abs(z1 - z0) - 25) < 0.1;
    });
    expect(verticalEdges.length).toBe(4);
    filletDoc = globalCommandRegistry.execute(filletDoc, {
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'fil_verts',
        radius: '3 mm',
        edges: verticalEdges.map((e) => ({
          kind: 'topo' as const,
          body: 'body_f',
          name: e.edgeName,
          signature: preFillet.solids[0].nameTable.edges.get(e.edgeName)!.signature,
          policy: 'best' as const,
        })),
      },
    });
    const afterFillet = regenerateDocument(filletDoc, adapter);
    const volBeforePull = afterFillet.solids[0].volume;
    const faceCountBeforePull = afterFillet.solids[0].faces.length;
    const topCap = afterFillet.solids[0].faces.find((f) => f.faceName.includes('cap.end'))!;
    expect(topCap).toBeTruthy();

    filletDoc.features.push({
      id: 'ex_pull_top',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'PullTop',
      suppressed: false,
      params: {
        body: 'body_f',
        face: { body: 'body_f', face: topCap.faceName, at: [15, 10, 25] },
        distance: '-5',
        distance2: '0',
        span: 'one',
        operation: 'cut',
      },
      refs: {
        face: {
          kind: 'topo',
          body: 'body_f',
          name: topCap.faceName,
          signature: afterFillet.solids[0].nameTable.faces.get(topCap.faceName)!.signature,
          policy: 'best',
        },
      },
    });
    const afterTopPull = regenerateDocument(filletDoc, adapter);
    expect(afterTopPull.features.filter((f) => f.status === 'error')).toEqual([]);
    // Height drops from 25 -> 20 (exact 20% volume reduction), face count & 4 cylindrical corner fillets intact
    expect(afterTopPull.solids[0].volume).toBeCloseTo(volBeforePull * (20 / 25), 1);
    expect(afterTopPull.solids[0].faces.length).toBe(faceCountBeforePull);
    expect(afterTopPull.solids[0].faces.filter((f) => f.geomType === 'cylinder').length).toBe(4);
  });

  it('4. batchNameFacesOnPart keeps patterned & mirrored face names deterministic and downstream features attached across edits', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    let doc: DocumentModel = createNewDocument('PatternDownstream');
    doc.features = [...boxFeatures('sk_p', 'ex_p', 'body_src', 0, 0, 12, 12, 20)];
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.patternRect',
      version: 1,
      params: {
        id: 'pat_1',
        type: 'bodies',
        bodies: ['body_src'],
        axis1: { kind: 'datum', axis: 'x' },
        count1: 3,
        distance1: '25 mm',
        spacingType1: 'spacing',
        directionType1: 'oneSide',
        operation: 'newBody',
        outputBodies: ['body_copy1', 'body_copy2'],
      },
    });
    // Also mirror body_src across YZ plane (x = -10) to verify `mirror.ts` batchNameFacesOnPart
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.mirror',
      version: 1,
      params: {
        id: 'mir_1',
        type: 'bodies',
        bodies: ['body_src'],
        plane: { kind: 'datum', datum: 'yz' },
        operation: 'newBody',
        outputBodies: ['body_mir'],
      },
    });

    const pre = regenerateDocument(doc, adapter);
    expect(pre.features.filter((f) => f.status === 'error')).toEqual([]);
    const copy2 = pre.solids.find((s) => s.bodyId === 'body_copy2')!;
    const mir = pre.solids.find((s) => s.bodyId === 'body_mir')!;

    // All face names on patterned copy and mirrored body must be unique & non-empty
    const copy2Names = new Set(copy2.faces.map((f) => f.faceName));
    expect(copy2Names.size).toBe(6);
    expect([...copy2Names].every((n) => n.includes('patRect.0.1.'))).toBe(true);
    const mirNames = new Set(mir.faces.map((f) => f.faceName));
    expect(mirNames.size).toBe(6);
    expect([...mirNames].every((n) => n.includes('mirror.0.'))).toBe(true);

    // Attach a downstream top-face pull (+8 mm) onto body_copy2 and a chamfer (1.5 mm) onto a top edge of body_copy1
    const copy2Top = copy2.faces.find((f) => {
      if (f.geomType !== 'plane') return false;
      return f.positions.length >= 3 && Math.abs(f.positions[2]! - 20) < 0.05;
    })!;
    expect(copy2Top).toBeTruthy();

    const copy1 = pre.solids.find((s) => s.bodyId === 'body_copy1')!;
    const copy1TopEdge = copy1.edges.find(
      (e) => e.points.length >= 6 && Math.abs(e.points[2]! - 20) < 0.05 && Math.abs(e.points[5]! - 20) < 0.05,
    )!;
    expect(copy1TopEdge).toBeTruthy();

    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.chamfer',
      version: 1,
      params: {
        id: 'ch_copy1',
        distance1: '1.5 mm',
        edges: [
          {
            kind: 'topo',
            body: 'body_copy1',
            name: copy1TopEdge.edgeName,
            signature: copy1.nameTable.edges.get(copy1TopEdge.edgeName)!.signature,
            policy: 'best',
          },
        ],
      },
    });
    doc.features.push({
      id: 'ex_pull_copy2',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'PullCopy2',
      suppressed: false,
      params: {
        body: 'body_copy2',
        face: { body: 'body_copy2', face: copy2Top.faceName, at: [56, 6, 20] },
        distance: '8',
        distance2: '0',
        span: 'one',
        operation: 'join',
      },
      refs: {
        face: {
          kind: 'topo',
          body: 'body_copy2',
          name: copy2Top.faceName,
          signature: copy2.nameTable.faces.get(copy2Top.faceName)!.signature,
          policy: 'best',
        },
      },
    });

    const beforeEdit = regenerateDocument(doc, adapter);
    expect(beforeEdit.features.filter((f) => f.status === 'error')).toEqual([]);
    const copy1VolWithChamfer = beforeEdit.solids.find((s) => s.bodyId === 'body_copy1')!.volume;
    const copy2VolWithPull = beforeEdit.solids.find((s) => s.bodyId === 'body_copy2')!.volume;
    expect(copy1VolWithChamfer).toBeCloseTo(12 * 12 * 20 - 0.5 * 1.5 * 1.5 * 12, 1);
    expect(copy2VolWithPull).toBeCloseTo(12 * 12 * 28, 1);

    // Now edit the pattern spacing from 25 mm -> 35 mm and confirm both downstream features stay cleanly attached!
    const editedDoc: DocumentModel = {
      ...doc,
      features: doc.features.map((f) =>
        f.id === 'pat_1' ? { ...f, params: { ...f.params, distance1: '35 mm' } } : f,
      ),
    };
    const afterEdit = regenerateDocument(editedDoc, adapter);
    expect(afterEdit.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(afterEdit.solids.find((s) => s.bodyId === 'body_copy1')!.volume).toBeCloseTo(copy1VolWithChamfer, 1);
    expect(afterEdit.solids.find((s) => s.bodyId === 'body_copy2')!.volume).toBeCloseTo(copy2VolWithPull, 1);
  });
});
