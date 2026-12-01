import { describe, expect, it } from 'vitest';
import { createNewDocument, type FeatureNode } from '../../core/document/types';
import '../../solid/importEval';
import { buildBlendedFacePullMesh } from '../../viewport/facePullMesh';
import { SMLibKernelAdapter, type TessellatedFaceMesh, type TessellatedSolid } from '../adapter';
import { regenerateDocument } from '../regen';

function span(face: TessellatedFaceMesh, axis: 0 | 1 | 2): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = axis; i < face.positions.length; i += 3) {
    if (face.positions[i] < lo) lo = face.positions[i];
    if (face.positions[i] > hi) hi = face.positions[i];
  }
  return [lo, hi];
}

function pullFeature(
  id: string,
  solid: TessellatedSolid,
  face: TessellatedFaceMesh,
  distance: number,
  fallbackAt: [number, number, number],
): FeatureNode {
  return {
    id,
    type: 'solid.extrude',
    typeVersion: 1,
    name: id,
    suppressed: false,
    params: {
      face: {
        body: solid.bodyId,
        face: face.faceName,
        at: face.signature?.centroid ?? fallbackAt,
      },
      distance: String(distance),
      distance2: '0',
      span: 'one',
      operation: distance < 0 ? 'cut' : 'join',
      body: solid.bodyId,
    },
    refs: face.signature
      ? {
          face: {
            kind: 'topo' as const,
            body: solid.bodyId,
            name: face.faceName,
            signature: face.signature,
            policy: 'best' as const,
          },
        }
      : {},
  };
}

/**
 * Builds a single synthetic STEP body combining the topological cases that tend to interact:
 * - Outer housing X in [-14, 14], Y in [0, 20], Z in [0, 22] with R=6 front corner fillets
 * - Closed-loop inner pocket X in [-12, 12], Y in [0, 20], Z in [2, 16] with R=5 corner fillets (2mm front wall)
 * - Protruding U-strap at Y in [0, 2], Z in [-8, 1.5], outer X in [-10.35, 10.35] (R=3), inner slot X in [-6.35, 6.35], Z in [-4, 1.5]
 */
function buildHousingStrapPocketStep(adapter: SMLibKernelAdapter): string {
  const outer = adapter.extrudeProfiles(
    { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
    [{ uv: [[-14, 0], [14, 0], [14, 20], [-14, 20]], holes: [] }],
    { start: 0, end: 22, both: false },
  );
  const outerPart = (outer as any).__part ?? outer;
  const frontOuterEdges = [...outerPart.edges()].filter((e: any) => {
    const bb = e.bbox();
    return Math.abs(bb.min.z) < 0.05 && Math.abs(bb.max.z) < 0.05 && Math.abs(Math.abs(bb.min.x) - 14) < 0.05 && bb.max.y - bb.min.y > 15;
  });
  const filletedOuter = frontOuterEdges.length > 0 ? outerPart.fillet(frontOuterEdges, 6) : outerPart;

  const pocket = adapter.extrudeProfiles(
    { origin: [0, 0, 2], x: [1, 0, 0], normal: [0, 0, 1] },
    [{ uv: [[-12, 0], [12, 0], [12, 20], [-12, 20]], holes: [] }],
    { start: 0, end: 14, both: false },
  );
  const hollowed = adapter.cut(filletedOuter, pocket);
  const hollowedPart = (hollowed as any).__part ?? hollowed;
  const pocketEdges = [...hollowedPart.edges()].filter((e: any) => {
    const bb = e.bbox();
    return (
      Math.abs(Math.abs(bb.min.x) - 12) < 0.05 &&
      (Math.abs(bb.min.z - 2) < 0.05 || Math.abs(bb.min.z - 16) < 0.05) &&
      bb.max.y - bb.min.y > 15
    );
  });
  const filletedHousing = pocketEdges.length > 0 ? hollowedPart.fillet(pocketEdges, 5) : hollowedPart;

  const strap = adapter.extrudeProfiles(
    { origin: [0, 0, -8], x: [1, 0, 0], normal: [0, 0, 1] },
    [
      {
        uv: [[-10.35, 0], [10.35, 0], [10.35, 2], [-10.35, 2]],
        holes: [],
      },
    ],
    { start: 0, end: 9.5, both: false },
  );
  const strapPart = (strap as any).__part ?? strap;
  const strapFrontEdges = [...strapPart.edges()].filter((e: any) => {
    const bb = e.bbox();
    return Math.abs(bb.min.z + 8) < 0.05 && Math.abs(Math.abs(bb.min.x) - 10.35) < 0.05 && bb.max.y - bb.min.y > 1.5;
  });
  const filletedStrap = strapFrontEdges.length > 0 ? strapPart.fillet(strapFrontEdges, 3) : strapPart;

  const combined = adapter.fuse(filletedHousing, filletedStrap);
  return adapter.exportShapesToFile([combined], 'housing_strap_pocket.step', {
    unit: 'mm',
    name: 'housing_strap_pocket',
  }) as string;
}

describe('chained STEP face pull & preview regression suite', () => {
  it('chains strap front, strap side (curvy seam + reversal), outer wall (inner pocket preserved), and both closed-loop inner pocket walls without regressions', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const stepText = buildHousingStrapPocketStep(adapter);
    const dataBase64 = Buffer.from(stepText, 'utf8').toString('base64');

    const baseDoc = createNewDocument('ChainedStress');
    baseDoc.features = [
      {
        id: 'imp_stress',
        type: 'solid.import',
        typeVersion: 1,
        name: 'Import STEP',
        suppressed: false,
        params: { filename: 'housing_strap_pocket.step', dataBase64, body: 'body_stress' },
        refs: {},
      },
    ];

    const doc = structuredClone(baseDoc);
    const stepAndAssert = (feat: FeatureNode): TessellatedSolid => {
      doc.features.push(feat);
      const res = regenerateDocument(doc, adapter);
      const last = res.features.at(-1);
      expect(last?.status === 'ok' || last?.status === 'warning', `${feat.id}: ${last?.statusMessage ?? ''}`).toBe(true);
      expect(res.solids).toHaveLength(1);
      return res.solids[0];
    };

    let solid = regenerateDocument(doc, adapter).solids[0];
    expect(solid.faces.length).toBeGreaterThan(15);

    // 1. Strap front wall (Z = -8, -Z normal): pull +4 (Z -> -12), then back -1.5 (Z -> -10.5)
    const strapFront1 = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] <= 2.1 && span(f, 2)[0] < -7.9,
    )!;
    expect(strapFront1).toBeTruthy();
    solid = stepAndAssert(pullFeature('pull_strap_front_out', solid, strapFront1, 4, [0, 1, -8]));
    expect(Math.min(...solid.faces.map((f) => span(f, 2)[0]))).toBeLessThan(-11.9);

    const strapFront2 = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] <= 2.1 && span(f, 2)[0] < -11.9,
    )!;
    expect(strapFront2).toBeTruthy();
    solid = stepAndAssert(pullFeature('pull_strap_front_back', solid, strapFront2, -1.5, [0, 1, -12]));
    expect(Math.min(...solid.faces.map((f) => span(f, 2)[0]))).toBeCloseTo(-10.5, 1);

    // 2. Strap right side wall (X = 10.35, +X normal, meeting curved outer R=6 fillet):
    // Pull +2.5 (X -> 12.85), then verify negative preview (-1.0) has no flipped Y=2 tris or edge spikes, then commit -1.0 (X -> 11.85)
    const strapSide1 = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[0] > 0.9 && span(f, 1)[1] <= 2.1 && span(f, 0)[0] > 10,
    )!;
    expect(strapSide1).toBeTruthy();
    solid = stepAndAssert(pullFeature('pull_strap_side_out', solid, strapSide1, 2.5, [10.35, 1, -5]));
    const movedSide1 = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[0] > 0.9 && span(f, 1)[1] <= 2.1 && span(f, 0)[0] > 12.7,
    )!;
    expect(movedSide1).toBeTruthy();

    const negSidePreview = buildBlendedFacePullMesh(
      solid,
      {
        bodyId: solid.bodyId,
        faceName: movedSide1.faceName,
        pickToken: movedSide1.pickToken,
        origin: movedSide1.signature?.centroid ?? [12.85, 1, -5],
        normal: [1, 0, 0],
      },
      -1.0,
    )!;
    expect(negSidePreview).toBeTruthy();
    const nPos = negSidePreview.geometry.getAttribute('position').array as Float32Array;
    const nNrm = negSidePreview.geometry.getAttribute('normal').array as Float32Array;
    for (let t = 0; t * 9 < nPos.length; t += 1) {
      if (
        Math.abs(nPos[t * 9 + 1] - 2) < 0.01 &&
        Math.abs(nPos[t * 9 + 4] - 2) < 0.01 &&
        Math.abs(nPos[t * 9 + 7] - 2) < 0.01
      ) {
        expect(nNrm[t * 9 + 1]).toBeGreaterThan(0.9);
        expect(Math.max(nPos[t * 9], nPos[t * 9 + 3], nPos[t * 9 + 6])).toBeLessThanOrEqual(11.95);
      }
    }

    solid = stepAndAssert(pullFeature('pull_strap_side_back', solid, movedSide1, -1.0, [12.85, 1, -5]));
    expect(
      solid.faces.some(
        (f) => f.geomType === 'plane' && f.normals[0] > 0.9 && span(f, 1)[1] <= 2.1 && Math.abs(span(f, 0)[0] - 11.85) < 0.05,
      ),
    ).toBe(true);

    // 3. Outer housing front wall (Z = 0, R=6 fillets): pull +2.5 (Z -> -2.5), then back -1.0 (Z -> -1.5)
    // Inner front pocket wall (Z = 2) must remain stationary through both operations.
    const outerFront1 = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] > 15 && span(f, 2)[0] < 0.1,
    )!;
    expect(outerFront1).toBeTruthy();
    solid = stepAndAssert(pullFeature('pull_outer_front_out', solid, outerFront1, 2.5, [0, 10, 0]));
    expect(
      solid.faces.some((f) => f.geomType === 'plane' && f.normals[2] > 0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - 2) < 0.05),
    ).toBe(true);
    expect(
      solid.faces.some((f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - -2.5) < 0.05),
    ).toBe(true);

    const outerFront2 = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - -2.5) < 0.05,
    )!;
    solid = stepAndAssert(pullFeature('pull_outer_front_back', solid, outerFront2, -1.0, [0, 10, -2.5]));
    expect(
      solid.faces.some((f) => f.geomType === 'plane' && f.normals[2] > 0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - 2) < 0.05),
    ).toBe(true);
    expect(
      solid.faces.some((f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - -1.5) < 0.05),
    ).toBe(true);

    // 4. Inner front pocket wall (Z = 2, R=5 concave fillets): pull -1.0 deeper into front wall (Z -> 1.0, no premature 2mm snap!), then +1.0 (Z -> 2.0)
    const innerFront1 = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] > 0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - 2) < 0.05,
    )!;
    expect(innerFront1).toBeTruthy();
    solid = stepAndAssert(pullFeature('pull_inner_front_in', solid, innerFront1, -1.0, [0, 10, 2]));
    const innerFrontAfterIn = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] > 0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - 1) < 0.05,
    );
    expect(innerFrontAfterIn).toBeTruthy();

    solid = stepAndAssert(pullFeature('pull_inner_front_out', solid, innerFrontAfterIn!, 1.0, [0, 10, 1]));
    expect(
      solid.faces.some((f) => f.geomType === 'plane' && f.normals[2] > 0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - 2) < 0.05),
    ).toBe(true);

    // 5. Inner back pocket wall (Z = 16, R=5 concave fillets):
    // Pull +5.0 forward (Z -> 11.0, overlapping front pocket R=5 fillets!): verify clean preview + single solid commit without steps!
    const innerBack = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - 16) < 0.05,
    )!;
    expect(innerBack).toBeTruthy();
    const posBackPreview = buildBlendedFacePullMesh(
      solid,
      {
        bodyId: solid.bodyId,
        faceName: innerBack.faceName,
        pickToken: innerBack.pickToken,
        origin: innerBack.signature?.centroid ?? [0, 10, 16],
        normal: [0, 0, -1],
      },
      5.0,
    )!;
    expect(posBackPreview).toBeTruthy();
    const bPos = posBackPreview.geometry.getAttribute('position').array as Float32Array;
    const bNrm = posBackPreview.geometry.getAttribute('normal').array as Float32Array;
    for (let t = 0; t * 9 < bPos.length; t += 1) {
      if (Math.min(bPos[t * 9 + 1], bPos[t * 9 + 4], bPos[t * 9 + 7]) > 19.9) {
        expect(bNrm[t * 9 + 1]).toBeGreaterThan(0.9);
      }
    }

    solid = stepAndAssert(pullFeature('pull_inner_back_in', solid, innerBack, 5.0, [0, 10, 16]));
    const movedBack = solid.faces.find(
      (f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - 11) < 0.05,
    );
    expect(movedBack).toBeTruthy();

    solid = stepAndAssert(pullFeature('pull_inner_back_out', solid, movedBack!, -1.0, [0, 10, 11]));
    expect(
      solid.faces.some((f) => f.geomType === 'plane' && f.normals[2] < -0.9 && span(f, 1)[1] > 15 && Math.abs(span(f, 2)[0] - 12) < 0.05),
    ).toBe(true);
  }, 30000);
});
