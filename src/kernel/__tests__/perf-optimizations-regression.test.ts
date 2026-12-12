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

  it('5. Combine batched multi-tool cut with contact-offset cache handles mixed-depth slotted tools accurately', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Base housing: 110x30x12 block (z=0..12) with a stepped floor on the right side (x=72..110, z=0..12)
    // Tool 0: 16x16x22 cup at x=[8,24], y=[7,23], z=[3,25] with a narrow 0.8 mm internal drain slot
    //   at its center (slot is < 2*clearance = 1.0 mm wide, so whole-solid 0.5 mm offset fails and
    //   Step 2b contactToolFaces is exercised!).
    // Patterned copy 1 at +32 mm X (x=[40,56], z=[3,25]) -> identical contact subset (cache hit!).
    // Separate copy 2 at x=[76,92], z=[7,29] -> shallower depth, different contact geometry ->
    //   still gets exact 0.5 mm side AND bottom clearance (z=[6.5, 12])!
    let doc: DocumentModel = createNewDocument('BatchedContactClearance');
    doc.features = [
      ...boxFeatures('sk_base', 'ex_base', 'body_base', 0, 0, 110, 30, 12),
      outlineSketchFeature(
        'sk_cup0',
        [[[8, 7], [24, 7], [24, 23], [8, 23]]],
        'xy',
        { origin: [0, 0, 3], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_cup0',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Cup0',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_cup0', 0, 4, 'xy')],
          distance: '22',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_cup0',
        },
        refs: {},
      },
      // Cut a narrow 0.8 mm through-slot inside Cup0 so 0.5 mm whole-solid offset self-intersects
      outlineSketchFeature(
        'sk_slot0',
        [[[15.6, 11], [16.4, 11], [16.4, 19], [15.6, 19]]],
        'xy',
        { origin: [0, 0, 25], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_slot0',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Slot0',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_slot0', 0, 4, 'xy')],
          distance: '-22',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_cup0',
          bodies: ['body_cup0'],
        },
        refs: {},
      },
      // Shallower slotted cup at x=[76,92], z=[7,29] (different depth in housing)
      outlineSketchFeature(
        'sk_cup2',
        [[[76, 7], [92, 7], [92, 23], [76, 23]]],
        'xy',
        { origin: [0, 0, 7], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_cup2',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Cup2',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_cup2', 0, 4, 'xy')],
          distance: '22',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'body_cup2',
        },
        refs: {},
      },
      outlineSketchFeature(
        'sk_slot2',
        [[[83.6, 11], [84.4, 11], [84.4, 19], [83.6, 19]]],
        'xy',
        { origin: [0, 0, 29], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_slot2',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Slot2',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_slot2', 0, 4, 'xy')],
          distance: '-22',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_cup2',
          bodies: ['body_cup2'],
        },
        refs: {},
      },
    ];

    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.patternRect',
      version: 1,
      params: {
        id: 'pat_cups',
        type: 'bodies',
        bodies: ['body_cup0'],
        axis1: { kind: 'datum', axis: 'x' },
        count1: 2,
        distance1: '32 mm',
        spacingType1: 'spacing',
        directionType1: 'oneSide',
        operation: 'newBody',
        outputBodies: ['body_cup1'],
      },
    });

    const clearance = 0.5;
    doc.features.push({
      id: 'feat_combine_slots',
      type: 'solid.combine',
      typeVersion: 1,
      name: 'CombineSlotted',
      suppressed: false,
      params: {
        targetBodies: ['body_base'],
        toolBodies: ['body_cup0', 'body_cup1', 'body_cup2'],
        operation: 'cut',
        keepTools: true,
        clearance: String(clearance),
      },
      refs: {},
    });

    const built = buildDocumentBodies(doc, adapter);
    expect(built.features.filter((r) => r.status === 'error')).toEqual([]);
    const baseBody = built.bodies.find((b) => b.bodyId === 'body_base')!;
    const basePart = baseBody.shape as unknown as { classify: (pt: [number, number, number]) => [string] };

    // Verify side clearance (at x0 - 0.25) AND bottom clearance (at z0 - 0.25) on ALL 3 pockets
    const expectedPockets = [
      { x0: 8, x1: 24, z0: 3 },
      { x0: 40, x1: 56, z0: 3 },
      { x0: 76, x1: 92, z0: 7 },
    ];
    for (const p of expectedPockets) {
      expect(basePart.classify([p.x0 - 0.25, 15, p.z0 + 2])[0]).toBe('outside');
      expect(basePart.classify([p.x1 + 0.25, 15, p.z0 + 2])[0]).toBe('outside');
      expect(basePart.classify([(p.x0 + p.x1) / 2, 9, p.z0 - 0.25])[0]).toBe('outside');
      // Just outside the 0.5 mm clearance boundary must still be solid housing
      expect(basePart.classify([p.x0 - 0.85, 15, p.z0 + 2])[0]).toBe('inside');
      expect(basePart.classify([(p.x0 + p.x1) / 2, 9, p.z0 - 0.85])[0]).toBe('inside');
    }
  });

  it('6. Multi-body congruent face pull preserves unique per-body face names and handles mixed non-congruent bodies', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    let doc: DocumentModel = createNewDocument('MultiBodyCongruentPull');
    // 3 identical 12x12x25 blocks (via Rect Pattern) + 1 wider 18x12x25 block
    doc.features = [
      ...boxFeatures('sk_b0', 'ex_b0', 'body_0', 0, 0, 12, 12, 25),
      ...boxFeatures('sk_wide', 'ex_wide', 'body_wide', 80, 0, 18, 12, 25),
    ];
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.patternRect',
      version: 1,
      params: {
        id: 'pat_blocks',
        type: 'bodies',
        bodies: ['body_0'],
        axis1: { kind: 'datum', axis: 'x' },
        count1: 3,
        distance1: '24 mm',
        spacingType1: 'spacing',
        directionType1: 'oneSide',
        operation: 'newBody',
        outputBodies: ['body_1', 'body_2'],
      },
    });

    const pre = regenerateDocument(doc, adapter);
    expect(pre.features.filter((f) => f.status === 'error')).toEqual([]);

    const topFaceOf = (bodyId: string) => {
      const solid = pre.solids.find((s) => s.bodyId === bodyId)!;
      const f = solid.faces.find(
        (face) => face.geomType === 'plane' && face.positions.length >= 3 && Math.abs(face.positions[2]! - 25) < 0.05,
      )!;
      return { solid, face: f };
    };
    const b0 = topFaceOf('body_0');
    const b1 = topFaceOf('body_1');
    const b2 = topFaceOf('body_2');
    const bw = topFaceOf('body_wide');

    // Pull all 4 top faces down by -10 mm in ONE multi-body extrude feature
    doc.features.push({
      id: 'ex_pull_all',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'PullAll4',
      suppressed: false,
      params: {
        body: 'body_0',
        face: { body: 'body_0', face: b0.face.faceName, at: [6, 6, 25] },
        faces: [
          { body: 'body_0', face: b0.face.faceName, at: [6, 6, 25] },
          { body: 'body_1', face: b1.face.faceName, at: [30, 6, 25] },
          { body: 'body_2', face: b2.face.faceName, at: [54, 6, 25] },
          { body: 'body_wide', face: bw.face.faceName, at: [89, 6, 25] },
        ],
        distance: '-10',
        distance2: '0',
        span: 'one',
        operation: 'cut',
      },
      refs: {
        faces: [
          { kind: 'topo', body: 'body_0', name: b0.face.faceName, signature: b0.solid.nameTable.faces.get(b0.face.faceName)!.signature, policy: 'best' },
          { kind: 'topo', body: 'body_1', name: b1.face.faceName, signature: b1.solid.nameTable.faces.get(b1.face.faceName)!.signature, policy: 'best' },
          { kind: 'topo', body: 'body_2', name: b2.face.faceName, signature: b2.solid.nameTable.faces.get(b2.face.faceName)!.signature, policy: 'best' },
          { kind: 'topo', body: 'body_wide', name: bw.face.faceName, signature: bw.solid.nameTable.faces.get(bw.face.faceName)!.signature, policy: 'best' },
        ],
      },
    });

    const post = regenerateDocument(doc, adapter);
    expect(post.features.filter((f) => f.status === 'error')).toEqual([]);

    const s0 = post.solids.find((s) => s.bodyId === 'body_0')!;
    const s1 = post.solids.find((s) => s.bodyId === 'body_1')!;
    const s2 = post.solids.find((s) => s.bodyId === 'body_2')!;
    const sw = post.solids.find((s) => s.bodyId === 'body_wide')!;

    // Exact volumes after -10 mm pull (height 25 -> 15)
    expect(s0.volume).toBeCloseTo(12 * 12 * 15, 1);
    expect(s1.volume).toBeCloseTo(12 * 12 * 15, 1);
    expect(s2.volume).toBeCloseTo(12 * 12 * 15, 1);
    expect(sw.volume).toBeCloseTo(18 * 12 * 15, 1);

    // Every patterned copy MUST keep its own distinct patRect face names (never body_0's names!)
    expect(s1.faces.every((f) => f.faceName.includes('patRect.0.0.'))).toBe(true);
    expect(s2.faces.every((f) => f.faceName.includes('patRect.0.1.'))).toBe(true);
    expect(new Set(s1.faces.map((f) => f.faceName)).size).toBe(6);
    expect(new Set(s2.faces.map((f) => f.faceName)).size).toBe(6);
  });

  it('7. Combine batched zero-clearance multi-tool cut handles disjoint and overlapping tools accurately', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // 80x30x15 target block; 4 cut tools:
    //   Tool A: x=[5,15], y=[5,25], z=[0,20] (disjoint, vol = 10*20*15 = 3000)
    //   Tool B: x=[25,40], y=[5,25], z=[0,20] (overlaps Tool C!)
    //   Tool C: x=[35,50], y=[5,25], z=[0,20] (union B∪C spans x=[25,50], vol = 25*20*15 = 7500)
    //   Tool D: x=[60,70], y=[5,25], z=[5,20] (blind pocket, vol = 10*20*10 = 2000)
    const doc = createNewDocument('BatchedMultiToolCut');
    doc.features = [
      ...boxFeatures('sk_t', 'ex_t', 'body_target', 0, 0, 80, 30, 15),
      ...boxFeatures('sk_a', 'ex_a', 'tool_a', 5, 5, 10, 20, 20),
      ...boxFeatures('sk_b', 'ex_b', 'tool_b', 25, 5, 15, 20, 20),
      ...boxFeatures('sk_c', 'ex_c', 'tool_c', 35, 5, 15, 20, 20),
      outlineSketchFeature(
        'sk_d',
        [[[60, 5], [70, 5], [70, 25], [60, 25]]],
        'xy',
        { origin: [0, 0, 5], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_d',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'ToolD',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_d', 0, 4, 'xy')],
          distance: '15',
          distance2: '0',
          span: 'one',
          operation: 'new',
          body: 'tool_d',
        },
        refs: {},
      },
      {
        id: 'feat_combine_batch',
        type: 'solid.combine',
        typeVersion: 1,
        name: 'CombineBatch',
        suppressed: false,
        params: {
          targetBodies: ['body_target'],
          toolBodies: ['tool_a', 'tool_b', 'tool_c', 'tool_d'],
          operation: 'cut',
          keepTools: false,
        },
        refs: {},
      },
    ];

    const res = regenerateDocument(doc, adapter);
    expect(res.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(res.solids.length).toBe(1);
    const target = res.solids[0]!;
    // Expected volume: 80*30*15 (36000) - 3000 - 7500 - 2000 = 23500 mm³
    expect(target.volume).toBeCloseTo(23500, 1);
  });

  it('8. Pulling the outer wall of a thin-walled filleted hollow cup outward leaves zero corner holes in top rim', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // 40x30x30 outer box, vertical corners filleted with R=5 mm (radius > wall thickness!),
    // hollowed out with a 1.5 mm thin wall (inner cavity 37x27, inner corners R=3.5 mm, floor z=3).
    // Pull the +X outer wall outward by +2 mm and verify the top rim stays a single solid ring
    // (2 wires: outer loop + inner cavity, zero crescent corner holes!) and exact volume growth.
    let doc: DocumentModel = createNewDocument('ThinFilletedCupWallPull');
    doc.features = [...boxFeatures('sk_outer', 'ex_outer', 'body_cup', 0, 0, 40, 30, 30)];

    const step1 = regenerateDocument(doc, adapter);
    const cup1 = step1.solids[0]!;
    const verticalOuterEdges = cup1.edges.filter((e) => {
      if (e.points.length < 6) return false;
      const dx = Math.abs(e.points[3]! - e.points[0]!);
      const dy = Math.abs(e.points[4]! - e.points[1]!);
      const dz = Math.abs(e.points[5]! - e.points[2]!);
      return dx < 1e-3 && dy < 1e-3 && dz > 20;
    });
    expect(verticalOuterEdges.length).toBe(4);

    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'fil_outer',
        radius: '5 mm',
        edges: verticalOuterEdges.map((e) => ({
          kind: 'topo',
          body: 'body_cup',
          name: e.edgeName,
          signature: cup1.nameTable.edges.get(e.edgeName)!.signature,
          policy: 'best',
        })),
      },
    });

    // Cut inner cavity (x=[1.5,38.5], y=[1.5,28.5], z=[3,30]) and fillet its 4 vertical corners with R=3.5 mm
    doc.features.push(
      outlineSketchFeature(
        'sk_inner',
        [[[1.5, 1.5], [38.5, 1.5], [38.5, 28.5], [1.5, 28.5]]],
        'xy',
        { origin: [0, 0, 30], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_inner',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'HollowCup',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_inner', 0, 4, 'xy')],
          distance: '-27',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_cup',
        },
        refs: {},
      },
    );

    const step2 = regenerateDocument(doc, adapter);
    expect(step2.features.filter((f) => f.status === 'error')).toEqual([]);
    const cup2 = step2.solids[0]!;
    const innerVertEdges = cup2.edges.filter((e) => {
      if (e.points.length < 6) return false;
      const x0 = e.points[0]!;
      const y0 = e.points[1]!;
      const dx = Math.abs(e.points[3]! - x0);
      const dy = Math.abs(e.points[4]! - y0);
      const dz = Math.abs(e.points[5]! - e.points[2]!);
      return dx < 1e-3 && dy < 1e-3 && dz > 20 && x0 > 0.5 && x0 < 39.5 && y0 > 0.5 && y0 < 29.5;
    });
    expect(innerVertEdges.length).toBe(4);

    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'fil_inner',
        radius: '3.5 mm',
        edges: innerVertEdges.map((e) => ({
          kind: 'topo',
          body: 'body_cup',
          name: e.edgeName,
          signature: cup2.nameTable.edges.get(e.edgeName)!.signature,
          policy: 'best',
        })),
      },
    });

    const beforePull = buildDocumentBodies(doc, adapter);
    expect(beforePull.features.filter((f) => f.status === 'error')).toEqual([]);
    const cupShape = beforePull.bodies[0]!.shape;
    const cupPart = cupShape as unknown as {
      volume: number;
      faces: () => Iterable<{
        name: string | null;
        isPlanar: boolean;
        normalAt: () => { x: number; y: number; z: number };
        center: () => { x: number; y: number; z: number };
        wires: () => Iterable<unknown>;
      }>;
    };
    const posXFace = [...cupPart.faces()]
      .filter((f) => f.isPlanar && f.normalAt().x > 0.99)
      .sort((a, b) => b.center().x - a.center().x)[0]!;
    expect(posXFace).toBeTruthy();

    const pulled = adapter.offsetNamedFace(cupShape, posXFace.name ?? '', 2, [
      posXFace.center().x,
      posXFace.center().y,
      posXFace.center().z,
    ]);
    // Adding +2 mm along +X across the full 30x30 side adds exactly 2 * 30 * 30 = 1800 mm³
    expect(pulled.part.volume - cupPart.volume).toBeCloseTo(1800, 0);
    // Top rim MUST have exactly 2 wires (outer loop + inner cavity) — ZERO crescent corner holes!
    const topRimFaces = [...pulled.part.faces()].filter(
      (f) => f.isPlanar && f.normalAt().z > 0.99 && Math.abs(f.center().z - 30) < 0.1,
    );
    expect(topRimFaces.length).toBe(1);
    expect([...topRimFaces[0]!.wires()].length).toBe(2);
  });

  it('9. Selecting outer + inner wall of a thin-walled filleted cup slides the whole wall cleanly (widen & narrow) while solid-cube opposite faces still grow symmetrically', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Build a 40x30x30 filleted hollow cup (outer R=5, wall=1.5 mm, inner R=3.5, floor z=3)
    let doc: DocumentModel = createNewDocument('OpposingThinWallSlide');
    doc.features = [...boxFeatures('sk_o', 'ex_o', 'body_cup', 0, 0, 40, 30, 30)];
    const s1 = regenerateDocument(doc, adapter);
    const vertOuter = s1.solids[0]!.edges.filter((e) => {
      if (e.points.length < 6) return false;
      return (
        Math.abs(e.points[3]! - e.points[0]!) < 1e-3 &&
        Math.abs(e.points[4]! - e.points[1]!) < 1e-3 &&
        Math.abs(e.points[5]! - e.points[2]!) > 20
      );
    });
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'fil_o',
        radius: '5 mm',
        edges: vertOuter.map((e) => ({
          kind: 'topo',
          body: 'body_cup',
          name: e.edgeName,
          signature: s1.solids[0]!.nameTable.edges.get(e.edgeName)!.signature,
          policy: 'best',
        })),
      },
    });
    doc.features.push(
      outlineSketchFeature(
        'sk_i',
        [[[1.5, 1.5], [38.5, 1.5], [38.5, 28.5], [1.5, 28.5]]],
        'xy',
        { origin: [0, 0, 30], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
      ),
      {
        id: 'ex_i',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Hollow',
        suppressed: false,
        params: {
          profiles: [outlineProfileRef('sk_i', 0, 4, 'xy')],
          distance: '-27',
          distance2: '0',
          span: 'one',
          operation: 'cut',
          body: 'body_cup',
        },
        refs: {},
      },
    );
    const s2 = regenerateDocument(doc, adapter);
    const vertInner = s2.solids[0]!.edges.filter((e) => {
      if (e.points.length < 6) return false;
      const x0 = e.points[0]!;
      const y0 = e.points[1]!;
      return (
        Math.abs(e.points[3]! - x0) < 1e-3 &&
        Math.abs(e.points[4]! - y0) < 1e-3 &&
        Math.abs(e.points[5]! - e.points[2]!) > 20 &&
        x0 > 0.5 &&
        x0 < 39.5 &&
        y0 > 0.5 &&
        y0 < 29.5
      );
    });
    doc = globalCommandRegistry.execute(doc, {
      type: 'solid.fillet',
      version: 1,
      params: {
        id: 'fil_i',
        radius: '3.5 mm',
        edges: vertInner.map((e) => ({
          kind: 'topo',
          body: 'body_cup',
          name: e.edgeName,
          signature: s2.solids[0]!.nameTable.edges.get(e.edgeName)!.signature,
          policy: 'best',
        })),
      },
    });

    const built = buildDocumentBodies(doc, adapter);
    const cupShape = built.bodies[0]!.shape;
    type FaceLike = {
      name: string | null;
      isPlanar: boolean;
      normalAt: () => { x: number; y: number; z: number };
      center: () => { x: number; y: number; z: number };
      wires: () => Iterable<unknown>;
    };
    const cupPart = cupShape as unknown as {
      volume: number;
      faces: () => Iterable<FaceLike>;
    };
    const outer = [...cupPart.faces()]
      .filter((f) => f.isPlanar && f.normalAt().x > 0.99)
      .sort((a, b) => b.center().x - a.center().x)[0]!;
    const inner = [...cupPart.faces()]
      .filter((f) => f.isPlanar && f.normalAt().x < -0.99 && f.center().x > 30)
      .sort((a, b) => b.center().x - a.center().x)[0]!;
    const tOuter = { name: outer.name ?? '', at: [outer.center().x, outer.center().y, outer.center().z] as [number, number, number] };
    const tInner = { name: inner.name ?? '', at: [inner.center().x, inner.center().y, inner.center().z] as [number, number, number] };

    // 1. Widen by +6 mm (outerX 40 -> 46, innerX 38.5 -> 44.5, wall thickness stays 1.5 mm)
    const widened = adapter.offsetNamedFaces(cupShape, [tOuter, tInner], 6, { slideWall: true });
    expect(widened.part.bbox().max.x).toBeCloseTo(46, 2);
    const wideInner = [...widened.part.faces()]
      .filter((f) => f.isPlanar && f.normalAt().x < -0.99 && f.center().x > 30)
      .sort((a, b) => b.center().x - a.center().x)[0]!;
    expect(wideInner.center().x).toBeCloseTo(44.5, 2);
    const wideRim = [...widened.part.faces()].filter(
      (f) => f.isPlanar && f.normalAt().z > 0.99 && Math.abs(f.center().z - 30) < 0.1,
    );
    expect([...wideRim[0]!.wires()].length).toBe(2);

    // 2. Narrow by -6 mm (outerX 40 -> 34, innerX 38.5 -> 32.5, wall thickness stays 1.5 mm)
    const narrowed = adapter.offsetNamedFaces(cupShape, [tOuter, tInner], -6, { slideWall: true });
    expect(narrowed.part.bbox().max.x).toBeCloseTo(34, 2);
    const narrowInner = [...narrowed.part.faces()]
      .filter((f) => f.isPlanar && f.normalAt().x < -0.99 && f.center().x > 25)
      .sort((a, b) => b.center().x - a.center().x)[0]!;
    expect(narrowInner.center().x).toBeCloseTo(32.5, 2);
    // Symmetric volume delta: widening adds the exact same volume that narrowing removes!
    const deltaWide = widened.part.volume - cupPart.volume;
    const deltaNarrow = cupPart.volume - narrowed.part.volume;
    expect(deltaWide).toBeCloseTo(deltaNarrow, 0);

    // 3. Reversed selection order [inner, outer] with -6 mm also widens to x=46 cleanly!
    const reversed = adapter.offsetNamedFaces(cupShape, [tInner, tOuter], -6, { slideWall: true });
    expect(reversed.part.bbox().max.x).toBeCloseTo(46, 2);
    expect(reversed.part.volume).toBeCloseTo(widened.part.volume, 0);

    // 3b. Full command pipeline (`solid.extrude` with `faceMode: 'slide'`) preserves `faceMode: 'slide'`
    //     on the stored feature and produces the exact widened cup on full document regen!
    const cmdDoc = globalCommandRegistry.execute(doc, {
      type: 'solid.extrude',
      version: 1,
      params: {
        id: 'ex_slide_wall',
        faces: [
          { body: 'body_cup', face: tOuter.name, at: tOuter.at },
          { body: 'body_cup', face: tInner.name, at: tInner.at },
        ],
        distance: '6 mm',
        distance2: '0',
        span: 'one',
        operation: 'join',
        faceMode: 'slide',
        body: 'body_cup',
      },
    });
    const storedSlide = cmdDoc.features.find((f) => f.id === 'ex_slide_wall');
    expect(storedSlide?.params.faceMode).toBe('slide');
    const cmdRes = regenerateDocument(cmdDoc, adapter);
    expect(cmdRes.features.filter((f) => f.status === 'error')).toEqual([]);
    expect(cmdRes.solids[0]!.volume).toBeCloseTo(widened.part.volume, 0);

    // 4. Control: opposite outer faces of a solid 20x20x20 cube STILL grow symmetrically (+4 on both sides -> 28x20x20)
    const cubeDoc = createNewDocument('SolidCubeSymGrow');
    cubeDoc.features = [...boxFeatures('sk_c', 'ex_c', 'body_c', 0, 0, 20, 20, 20)];
    const cubeBuilt = buildDocumentBodies(cubeDoc, adapter);
    const cubeShape = cubeBuilt.bodies[0]!.shape;
    const cubePart = cubeShape as unknown as { faces: () => Iterable<FaceLike> };
    const posX = [...cubePart.faces()].find((f) => f.isPlanar && f.normalAt().x > 0.99)!;
    const negX = [...cubePart.faces()].find((f) => f.isPlanar && f.normalAt().x < -0.99)!;
    const grownCube = adapter.offsetNamedFaces(
      cubeShape,
      [
        { name: posX.name ?? '', at: [20, 10, 10] },
        { name: negX.name ?? '', at: [0, 10, 10] },
      ],
      4,
    );
    expect(grownCube.part.volume).toBeCloseTo(28 * 20 * 20, 1);
  });

  it('10. Move Wall widens a thin-walled cup cleanly without leaving a vertical seam on inner side walls even when corner arcs slightly over-bulge', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Outer 60x40x30 rounded-rect box (R=4), inner pocket offset with slight 0.0003 mm corner-arc
    // over-bulge past the straight inner side walls (mirroring Sketch5 / Offset 1 on Tooth Brush Holder).
    const sampleArc = (cx: number, cy: number, r: number, a0: number, a1: number, n = 13): [number, number][] =>
      Array.from({ length: n + 1 }, (_, i) => {
        const a = a0 + ((a1 - a0) * i) / n;
        return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
      });
    const outerUv: [number, number][] = [
      ...sampleArc(56, 4, 4, -Math.PI / 2, 0, 10),
      ...sampleArc(56, 36, 4, 0, Math.PI / 2, 10),
      ...sampleArc(4, 36, 4, Math.PI / 2, Math.PI, 10),
      ...sampleArc(4, 4, 4, Math.PI, (3 * Math.PI) / 2, 10),
    ];
    // Slightly shifted centers (+0.039 mm inward in X, -0.039 mm in Y) with R=2.8164 so arc
    // peaks ~0.0003 mm past the straight inner side walls y=1.2 and y=38.8.
    const epsA = 0.014;
    const rIn = 2.8164;
    const innerUv: [number, number][] = [
      ...sampleArc(55.98, 4.016, rIn, -Math.PI / 2 - epsA, epsA, 13),
      ...sampleArc(55.98, 35.984, rIn, -epsA, Math.PI / 2 + epsA, 13),
      ...sampleArc(4.02, 35.984, rIn, Math.PI / 2 - epsA, Math.PI + epsA, 13),
      ...sampleArc(4.02, 4.016, rIn, Math.PI - epsA, (3 * Math.PI) / 2 + epsA, 13),
    ];
    const outer = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: outerUv, holes: [] }],
      { start: 0, end: 30, both: false },
    );
    const pocket = adapter.extrudeProfiles(
      { origin: [0, 0, 2], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: innerUv, holes: [] }],
      { start: 0, end: 30, both: false },
    );
    const cupShape = adapter.cut(outer, pocket);
    type FaceLike = {
      name: string | null;
      isPlanar: boolean;
      area: number;
      normalAt: () => { x: number; y: number; z: number };
      center: () => { x: number; y: number; z: number };
      bbox: () => { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
    };
    const cupPart = cupShape as unknown as { faces: () => FaceLike[] };
    const beforeFaces = [...cupPart.faces()];
    const outerFace = beforeFaces
      .filter((f) => f.isPlanar && f.normalAt().x > 0.99)
      .sort((a, b) => b.center().x - a.center().x)[0]!;
    const innerFace = beforeFaces
      .filter((f) => f.isPlanar && f.normalAt().x < -0.99 && f.center().x > 40)
      .sort((a, b) => b.center().x - a.center().x)[0]!;

    const widened = adapter.offsetNamedFaces(
      cupShape,
      [
        { name: outerFace.name ?? '', at: [outerFace.center().x, outerFace.center().y, outerFace.center().z] },
        { name: innerFace.name ?? '', at: [innerFace.center().x, innerFace.center().y, innerFace.center().z] },
      ],
      6,
      { slideWall: true },
    );
    const afterFaces = [...widened.part.faces()];
    expect(widened.part.isValid({ strict: true })).toBe(true);
    expect(afterFaces.length).toBeLessThanOrEqual(beforeFaces.length);

    // Each inner side wall (ny ≈ +1 near y=1.2 and ny ≈ -1 near y=38.8) must remain ONE single
    // seamless planar face spanning the full widened cavity — zero vertical seam at the old fillet!
    const innerBotWalls = afterFaces.filter(
      (f) => f.isPlanar && f.normalAt().y > 0.99 && f.center().y < 5 && f.area > 50,
    );
    const innerTopWalls = afterFaces.filter(
      (f) => f.isPlanar && f.normalAt().y < -0.99 && f.center().y > 35 && f.area > 50,
    );
    expect(innerBotWalls).toHaveLength(1);
    expect(innerTopWalls).toHaveLength(1);
  });
});
