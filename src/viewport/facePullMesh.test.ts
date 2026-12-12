import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createEmptyNameTable } from '../core/naming/names';
import type { TessellatedFaceMesh, TessellatedSolid } from '../kernel/adapter';
import type { PickedFace } from '../session/selection';
import {
  buildBlendedFacePullMesh,
  buildFilletOffsetPullMesh,
  canUseCleanMeshFacePull,
  combineFaceMeshes,
  findPickedFaceIndices,
  hasAdjacentBlends,
} from './facePullMesh';

function quadFace(
  faceName: string,
  pickToken: string,
  verts: [number, number, number][],
  normal: [number, number, number],
  filletRadius?: number,
): TessellatedFaceMesh {
  const positions = new Float32Array(verts.flat());
  const normals = new Float32Array(verts.flatMap(() => normal));
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return {
    faceName,
    pickToken,
    geomType: filletRadius != null ? 'cylinder' : 'plane',
    positions,
    normals,
    indices,
    ...(filletRadius != null ? { filletRadius } : {}),
  };
}

function solidWith(bodyId: string, faces: TessellatedFaceMesh[]): TessellatedSolid {
  return {
    bodyId,
    faces,
    edges: [],
    volume: 1,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: createEmptyNameTable(),
  };
}

describe('facePullMesh', () => {
  it('identifies sharp planar box face as having no adjacent blends and combines coplanar faces', () => {
    const topA = quadFace('topA', 'tok_a', [[0, 0, 10], [5, 0, 10], [5, 10, 10], [0, 10, 10]], [0, 0, 1]);
    const topB = quadFace('topB', 'tok_b', [[5, 0, 10], [10, 0, 10], [10, 10, 10], [5, 10, 10]], [0, 0, 1]);
    const front = quadFace('front', 'tok_f', [[0, 0, 0], [10, 0, 0], [10, 0, 10], [0, 0, 10]], [0, -1, 0]);
    const solid = solidWith('b1', [topA, topB, front]);
    const picked: PickedFace = {
      bodyId: 'b1',
      faceName: 'topA',
      pickToken: 'tok_a',
      origin: [2.5, 5, 10],
      normal: [0, 0, 1],
    };

    const indices = findPickedFaceIndices(solid, picked);
    expect(indices).toEqual([0, 1]);
    expect(hasAdjacentBlends(solid, indices)).toBe(false);
    expect(buildBlendedFacePullMesh(solid, picked, 5)).toBeNull();

    const combined = combineFaceMeshes(indices.map((i) => solid.faces[i]));
    expect(combined.positions.length).toBe(24);
    expect(combined.indices.length).toBe(12);
  });

  it('translates cap + adjacent blends intact and stretches walls for both pull and push', () => {
    // Top cap at z=10 ([2..8]x[2..8]), 4 fillet blends meeting walls at z=8, walls z in [0..8]
    const top = quadFace('top', 'tok_top', [[2, 2, 10], [8, 2, 10], [8, 8, 10], [2, 8, 10]], [0, 0, 1]);
    const blendFront = quadFace('bf', 'tok_bf', [[2, 0, 8], [8, 0, 8], [8, 2, 10], [2, 2, 10]], [0, -0.707, 0.707], 2);
    const blendBack = quadFace('bb', 'tok_bb', [[2, 8, 10], [8, 8, 10], [8, 10, 8], [2, 10, 8]], [0, 0.707, 0.707], 2);
    const blendLeft = quadFace('bl', 'tok_bl', [[0, 2, 8], [2, 2, 10], [2, 8, 10], [0, 8, 8]], [-0.707, 0, 0.707], 2);
    const blendRight = quadFace('br', 'tok_br', [[8, 2, 10], [10, 2, 8], [10, 8, 8], [8, 8, 10]], [0.707, 0, 0.707], 2);
    const wallFront = quadFace('wf', 'tok_wf', [[2, 0, 0], [8, 0, 0], [8, 0, 8], [2, 0, 8]], [0, -1, 0]);
    const bottom = quadFace('bot', 'tok_bot', [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], [0, 0, -1]);

    const solid = solidWith('b1', [top, blendFront, blendBack, blendLeft, blendRight, wallFront, bottom]);
    const picked: PickedFace = {
      bodyId: 'b1',
      faceName: 'top',
      pickToken: 'tok_top',
      origin: [5, 5, 10],
      normal: [0, 0, 1],
    };

    expect(hasAdjacentBlends(solid, [0])).toBe(true);

    const pull = buildBlendedFacePullMesh(solid, picked, 6)!;
    expect(pull).not.toBeNull();
    // Positive pull is non-shearing: only cap + 4 blends are hidden; wallFront (5) and bottom (6) stay untouched
    // on the base solid while clean vertical bridge quads extend from z=8 to z=14.
    expect(pull.hiddenFaceIndices).toEqual(new Set([0, 1, 2, 3, 4]));

    const pos = pull.geometry.getAttribute('position');
    let maxZ = -Infinity;
    let minZ = Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      const z = pos.getZ(i);
      if (z > maxZ) maxZ = z;
      if (z < minZ) minZ = z;
    }
    expect(maxZ).toBeCloseTo(16, 4); // top moved 10 -> 16
    expect(minZ).toBeCloseTo(8, 4);  // bridge starts cleanly at wall top z=8

    // Verify negative push hides and plane-clips wallFront: top shrinks to z=7 while wall bottom stays 0
    const push = buildBlendedFacePullMesh(solid, picked, -3)!;
    expect(push.hiddenFaceIndices).toEqual(new Set([0, 1, 2, 3, 4, 5]));
    const pushPos = push.geometry.getAttribute('position');
    let pMaxZ = -Infinity;
    let pMinZ = Infinity;
    for (let i = 0; i < pushPos.count; i += 1) {
      const z = pushPos.getZ(i);
      if (z > pMaxZ) pMaxZ = z;
      if (z < pMinZ) pMinZ = z;
    }
    expect(pMaxZ).toBeCloseTo(7, 4);
    expect(pMinZ).toBeCloseTo(0, 4);
  });

  it('preserves fillets on real SMLib 1-edge, 4-top-edges, 12-edge, and side-wall pulls', async () => {
    const { createNewDocument } = await import('../core/document/types');
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { regenerateDocument } = await import('../kernel/regen');

    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const makeBox = () => {
      const doc = createNewDocument('Box');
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
              { id: 'a', start: [0, 0], length: '30', angle: '0 deg' },
              { id: 'b', start: [30, 0], length: '30', angle: '90 deg' },
              { id: 'c', start: [30, 30], length: '30', angle: '180 deg' },
              { id: 'd', start: [0, 30], length: '30', angle: '270 deg' },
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
            distance: '30',
            distance2: '0',
            span: 'one',
            operation: 'new',
            body: 'body_box',
          },
          refs: {},
        },
      ];
      return doc;
    };

    // 4-top-edges fillet + pull top cap
    const doc4 = makeBox();
    const base4 = regenerateDocument(doc4, adapter).solids[0];
    const topEdges = [...base4.nameTable.edges.entries()].filter(([, e]) => Math.abs(e.signature.centroid[2] - 30) < 0.1);
    doc4.features.push({
      id: 'round',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Round',
      suppressed: false,
      params: { radius: '5' },
      refs: {
        edges: topEdges.map(([name, entry]) => ({ kind: 'topo', body: base4.bodyId, name, signature: entry.signature, policy: 'best' })),
      },
    });
    const res4 = regenerateDocument(doc4, adapter).solids[0];
    const top4 = res4.faces.find((f) => f.faceName === 'box/xy.cap.end')!;
    const picked4: PickedFace = {
      bodyId: res4.bodyId,
      faceName: top4.faceName,
      pickToken: top4.pickToken,
      origin: top4.signature!.centroid as [number, number, number],
      normal: [0, 0, 1],
    };
    const indices4 = findPickedFaceIndices(res4, picked4);
    expect(indices4).toHaveLength(1);
    expect(hasAdjacentBlends(res4, indices4)).toBe(true);
    const pull4 = buildBlendedFacePullMesh(res4, picked4, 10)!;
    expect(pull4).not.toBeNull();
    expect(pull4.edgePositions.length).toBeGreaterThan(0);
    expect(pull4.hiddenEdgeNames.size).toBeGreaterThan(0);

    // 1-edge fillet + pull perpendicular side wall (x=30) with allowSharpStretch
    const doc1 = makeBox();
    const base1 = regenerateDocument(doc1, adapter).solids[0];
    const frontTop = [...base1.nameTable.edges.entries()].find(
      ([, e]) => Math.abs(e.signature.centroid[2] - 30) < 0.1 && Math.abs(e.signature.centroid[1] - 0) < 0.1,
    )!;
    doc1.features.push({
      id: 'round',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Round',
      suppressed: false,
      params: { radius: '5' },
      refs: {
        edges: [{ kind: 'topo', body: base1.bodyId, name: frontTop[0], signature: frontTop[1].signature, policy: 'best' }],
      },
    });
    const res1 = regenerateDocument(doc1, adapter).solids[0];
    const rightSide = res1.faces.find((f) => f.faceName === 'box/xy.side.posX')!;
    const pickedSide: PickedFace = {
      bodyId: res1.bodyId,
      faceName: rightSide.faceName,
      pickToken: rightSide.pickToken,
      origin: rightSide.signature!.centroid as [number, number, number],
      normal: [1, 0, 0],
    };
    const sidePull = buildBlendedFacePullMesh(res1, pickedSide, -8, { allowSharpStretch: true })!;
    expect(sidePull).not.toBeNull();
    expect(sidePull.edgePositions.length).toBeGreaterThan(0);
    const sPos = sidePull.geometry.getAttribute('position');
    let maxX = -Infinity;
    let minX = Infinity;
    for (let i = 0; i < sPos.count; i += 1) {
      maxX = Math.max(maxX, sPos.getX(i));
      minX = Math.min(minX, sPos.getX(i));
    }
    expect(maxX).toBeCloseTo(22, 3);
    expect(minX).toBeCloseTo(0, 3);

    // On sidePull (x=30 -> x=22), the entire curved arc E{side.1 | blend} (all interior points!) must move to x=22
    const rightArcSegs: number[][] = [];
    for (let i = 0; i + 5 < sidePull.edgePositions.length; i += 6) {
      const zMid = (sidePull.edgePositions[i + 2] + sidePull.edgePositions[i + 5]) * 0.5;
      if (zMid > 25.1 && zMid < 29.9) {
        rightArcSegs.push([
          sidePull.edgePositions[i], sidePull.edgePositions[i + 1], sidePull.edgePositions[i + 2],
          sidePull.edgePositions[i + 3], sidePull.edgePositions[i + 4], sidePull.edgePositions[i + 5],
        ]);
      }
    }
    expect(rightArcSegs.length).toBeGreaterThan(4);
    for (const seg of rightArcSegs) {
      expect(seg[0]).toBeCloseTo(22, 3);
      expect(seg[3]).toBeCloseTo(22, 3);
    }

    // Pull FRONT face (side.0, y=0) which has top|front fillet ON it (+10 along -Y -> y = -10)
    const frontSide = res1.faces.find((f) => f.faceName === 'box/xy.side.negY')!;
    const pickedFront: PickedFace = {
      bodyId: res1.bodyId,
      faceName: frontSide.faceName,
      pickToken: frontSide.pickToken,
      origin: frontSide.signature!.centroid as [number, number, number],
      normal: [0, -1, 0],
    };
    const frontPull = buildBlendedFacePullMesh(res1, pickedFront, 10, { allowSharpStretch: true })!;
    expect(frontPull).not.toBeNull();
    const fPos = frontPull.geometry.getAttribute('position');
    let fMinY = Infinity;
    for (let i = 0; i < fPos.count; i += 1) fMinY = Math.min(fMinY, fPos.getY(i));
    expect(fMinY).toBeCloseTo(-10, 3);

    // Every point of the moved end-cap arcs at x=0 and x=30 must translate rigidly to y in [-10 .. -5]
    const movedArcSegs: number[][] = [];
    for (let i = 0; i + 5 < frontPull.edgePositions.length; i += 6) {
      const zMid = (frontPull.edgePositions[i + 2] + frontPull.edgePositions[i + 5]) * 0.5;
      if (zMid > 25.1 && zMid < 29.9) {
        movedArcSegs.push([
          frontPull.edgePositions[i], frontPull.edgePositions[i + 1], frontPull.edgePositions[i + 2],
          frontPull.edgePositions[i + 3], frontPull.edgePositions[i + 4], frontPull.edgePositions[i + 5],
        ]);
      }
    }
    expect(movedArcSegs.length).toBeGreaterThanOrEqual(8);
    for (const seg of movedArcSegs) {
      expect(seg[1]).toBeLessThanOrEqual(-5 + 1e-3);
      expect(seg[4]).toBeLessThanOrEqual(-5 + 1e-3);
      expect(seg[1]).toBeGreaterThanOrEqual(-10 - 1e-3);
      expect(seg[4]).toBeGreaterThanOrEqual(-10 - 1e-3);
    }

    // 3-edge corner fillet + pull top cap: spherical corner & all 3 corner seam arcs move by +12 in Z
    const doc3 = makeBox();
    const base3 = regenerateDocument(doc3, adapter).solids[0];
    const cornerEdges = [...base3.nameTable.edges.entries()].filter(([, e]) => {
      const [cx, cy, cz] = e.signature.centroid;
      return (
        (Math.abs(cz - 30) < 0.1 && Math.abs(cy - 0) < 0.1) ||
        (Math.abs(cz - 30) < 0.1 && Math.abs(cx - 30) < 0.1) ||
        (Math.abs(cy - 0) < 0.1 && Math.abs(cx - 30) < 0.1)
      );
    });
    doc3.features.push({
      id: 'round3',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Round3',
      suppressed: false,
      params: { radius: '5' },
      refs: {
        edges: cornerEdges.map(([name, entry]) => ({ kind: 'topo', body: base3.bodyId, name, signature: entry.signature, policy: 'best' })),
      },
    });
    const res3 = regenerateDocument(doc3, adapter).solids[0];
    const top3 = res3.faces.find((f) => f.faceName === 'box/xy.cap.end')!;
    const pickedTop3: PickedFace = {
      bodyId: res3.bodyId,
      faceName: top3.faceName,
      pickToken: top3.pickToken,
      origin: top3.signature!.centroid as [number, number, number],
      normal: [0, 0, 1],
    };
    const pull3 = buildBlendedFacePullMesh(res3, pickedTop3, 12)!;
    expect(pull3).not.toBeNull();
    // Spherical corner face (index 9) must be in hiddenFaceIndices so it translates with cap.end
    const sphereIdx = res3.faces.findIndex((f) => f.geomType === 'sphere');
    expect(sphereIdx).toBeGreaterThanOrEqual(0);
    expect(pull3.hiddenFaceIndices.has(sphereIdx)).toBe(true);
    // All corner seam arc segments at x=25..30, y=0..5 must move above z=37 (25+12)
    const cornerArcSegs: number[][] = [];
    for (let i = 0; i + 5 < pull3.edgePositions.length; i += 6) {
      const xMid = (pull3.edgePositions[i] + pull3.edgePositions[i + 3]) * 0.5;
      const yMid = (pull3.edgePositions[i + 1] + pull3.edgePositions[i + 4]) * 0.5;
      const zMid = (pull3.edgePositions[i + 2] + pull3.edgePositions[i + 5]) * 0.5;
      if (xMid > 25.2 && yMid < 4.8 && zMid > 30) {
        cornerArcSegs.push([pull3.edgePositions[i + 2], pull3.edgePositions[i + 5]]);
      }
    }
    expect(cornerArcSegs.length).toBeGreaterThan(4);
    for (const [za, zb] of cornerArcSegs) {
      expect(za).toBeGreaterThanOrEqual(37 - 1e-3);
      expect(zb).toBeGreaterThanOrEqual(37 - 1e-3);
    }

    const { placementOnFace } = await import('../sketch/placement');

    // Concave boss-on-plate fillets forming a corner revolution patch: pull plate step face up
    const docBoss = makeBox();
    docBoss.features.push(
      {
        id: 'sk_boss',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch2',
        suppressed: false,
        params: {
          plane: 'xy',
          placement: placementOnFace([0, 0, 30], [0, 0, 1]).placement,
          lines: [
            { id: 'ba', start: [0, 0], length: '15', angle: '0 deg' },
            { id: 'bb', start: [15, 0], length: '15', angle: '90 deg' },
            { id: 'bc', start: [15, 15], length: '15', angle: '180 deg' },
            { id: 'bd', start: [0, 15], length: '15', angle: '270 deg' },
          ],
        },
        refs: {},
      },
      {
        id: 'boss',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude2',
        suppressed: false,
        params: {
          profiles: [{ sketch: 'sk_boss', lines: ['ba', 'bb', 'bc', 'bd'] }],
          distance: '15',
          distance2: '0',
          span: 'one',
          operation: 'join',
          body: 'body_box',
        },
        refs: {},
      },
    );
    const withBoss = regenerateDocument(docBoss, adapter).solids[0];
    const concaveEdges = [...withBoss.nameTable.edges.entries()].filter(([, e]) => {
      const [cx, cy, cz] = e.signature.centroid;
      return Math.abs(cz - 30) < 0.1 && ((Math.abs(cx - 15) < 0.1 && cy < 15.1) || (Math.abs(cy - 15) < 0.1 && cx < 15.1));
    });
    expect(concaveEdges.length).toBeGreaterThanOrEqual(2);
    docBoss.features.push({
      id: 'fil_boss',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'FilBoss',
      suppressed: false,
      params: { radius: '3' },
      refs: {
        edges: concaveEdges.map(([name, entry]) => ({ kind: 'topo', body: withBoss.bodyId, name, signature: entry.signature, policy: 'best' })),
      },
    });
    const bossFilleted = regenerateDocument(docBoss, adapter).solids[0];
    const stepFace = bossFilleted.faces.find(
      (f) =>
        f.geomType === 'plane' &&
        f.normals.length >= 3 &&
        f.normals[2] > 0.99 &&
        f.positions.length >= 3 &&
        Math.abs(f.positions[2] - 30) < 0.1,
    )!;
    expect(stepFace).toBeTruthy();
    const stepPull = buildBlendedFacePullMesh(
      bossFilleted,
      {
        bodyId: bossFilleted.bodyId,
        faceName: stepFace.faceName,
        pickToken: stepFace.pickToken,
        origin: stepFace.signature!.centroid as [number, number, number],
        normal: [0, 0, 1],
      },
      6,
      { allowSharpStretch: true },
    )!;
    expect(stepPull).not.toBeNull();
    // Concave blend faces and any corner revolution patch must be hidden cleanly and moved
    const revIndices = bossFilleted.faces
      .map((f, idx) => (f.geomType !== 'plane' && f.filletRadius == null ? idx : -1))
      .filter((idx) => idx >= 0);
    for (const rIdx of revIndices) {
      expect(stepPull.hiddenFaceIndices.has(rIdx)).toBe(true);
    }

    // Q on a vertical fillet face: 1-edge (+4 and -2), 4-edge (+4), and 12-edge (+3)
    const docVert1 = makeBox();
    const baseVert1 = regenerateDocument(docVert1, adapter).solids[0];
    const vertCornerEdge = [...baseVert1.nameTable.edges.entries()].find(
      ([, e]) => Math.abs(e.signature.centroid[0] - 30) < 0.1 && Math.abs(e.signature.centroid[1] - 30) < 0.1,
    )!;
    docVert1.features.push({
      id: 'fil_v1',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'FilV1',
      suppressed: false,
      params: { radius: '5' },
      refs: {
        edges: [{ kind: 'topo', body: baseVert1.bodyId, name: vertCornerEdge[0], signature: vertCornerEdge[1].signature, policy: 'best' }],
      },
    });
    const resV1 = regenerateDocument(docVert1, adapter).solids[0];
    const filV1 = resV1.faces.find((f) => f.filletRadius != null)!;
    const pickedV1: PickedFace = {
      bodyId: resV1.bodyId,
      faceName: filV1.faceName,
      pickToken: filV1.pickToken,
      origin: filV1.signature!.centroid as [number, number, number],
      normal: [Math.SQRT1_2, Math.SQRT1_2, 0],
    };
    const v1Grow = buildFilletOffsetPullMesh(resV1, pickedV1, 4)!;
    expect(v1Grow).not.toBeNull();
    const v1GrowPos = v1Grow.geometry.getAttribute('position');
    let gMinX = Infinity, gMaxX = -Infinity, gMinY = Infinity, gMaxY = -Infinity;
    for (let i = 0; i < v1GrowPos.count; i += 1) {
      gMinX = Math.min(gMinX, v1GrowPos.getX(i));
      gMaxX = Math.max(gMaxX, v1GrowPos.getX(i));
      gMinY = Math.min(gMinY, v1GrowPos.getY(i));
      gMaxY = Math.max(gMaxY, v1GrowPos.getY(i));
    }
    expect(gMinX).toBeCloseTo(0, 3);
    expect(gMinY).toBeCloseTo(0, 3);
    expect(gMaxX).toBeCloseTo(34, 3);
    expect(gMaxY).toBeCloseTo(34, 3);
    // Curved fillet arc edge points at z=30 must lie at radius 9 from (25, 25)
    const arcPts: [number, number][] = [];
    for (let i = 0; i + 5 < v1Grow.edgePositions.length; i += 6) {
      const x0 = v1Grow.edgePositions[i], y0 = v1Grow.edgePositions[i + 1], z0 = v1Grow.edgePositions[i + 2];
      if (Math.abs(z0 - 30) < 1e-2 && x0 > 25.1 && y0 > 25.1) arcPts.push([x0, y0]);
    }
    expect(arcPts.length).toBeGreaterThanOrEqual(4);
    for (const [ax, ay] of arcPts) {
      expect(Math.hypot(ax - 25, ay - 25)).toBeCloseTo(9, 2);
    }

    const v1Shrink = buildFilletOffsetPullMesh(resV1, pickedV1, -2)!;
    const v1ShrinkPos = v1Shrink.geometry.getAttribute('position');
    let sMaxX = -Infinity, sMaxY = -Infinity;
    for (let i = 0; i < v1ShrinkPos.count; i += 1) {
      sMaxX = Math.max(sMaxX, v1ShrinkPos.getX(i));
      sMaxY = Math.max(sMaxY, v1ShrinkPos.getY(i));
    }
    expect(sMaxX).toBeCloseTo(28, 3);
    expect(sMaxY).toBeCloseTo(28, 3);

    // 4 vertical edges filleted: picking 1 fillet expands ALL 4 sides [-4..34]
    const docVert4 = makeBox();
    const baseVert4 = regenerateDocument(docVert4, adapter).solids[0];
    const allVertEdges = [...baseVert4.nameTable.edges.entries()].filter(([, e]) => {
      const [cx, cy, cz] = e.signature.centroid;
      return Math.abs(cz - 15) < 0.1 && (Math.abs(cx) < 0.1 || Math.abs(cx - 30) < 0.1) && (Math.abs(cy) < 0.1 || Math.abs(cy - 30) < 0.1);
    });
    expect(allVertEdges).toHaveLength(4);
    docVert4.features.push({
      id: 'fil_v4',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'FilV4',
      suppressed: false,
      params: { radius: '5' },
      refs: {
        edges: allVertEdges.map(([name, entry]) => ({ kind: 'topo', body: baseVert4.bodyId, name, signature: entry.signature, policy: 'best' })),
      },
    });
    const resV4 = regenerateDocument(docVert4, adapter).solids[0];
    const filV4 = resV4.faces.find((f) => f.filletRadius != null)!;
    const v4Grow = buildFilletOffsetPullMesh(
      resV4,
      {
        bodyId: resV4.bodyId,
        faceName: filV4.faceName,
        pickToken: filV4.pickToken,
        origin: filV4.signature!.centroid as [number, number, number],
        normal: [1, 0, 0],
      },
      4,
    )!;
    const v4Pos = v4Grow.geometry.getAttribute('position');
    let v4MinX = Infinity, v4MaxX = -Infinity, v4MinY = Infinity, v4MaxY = -Infinity;
    for (let i = 0; i < v4Pos.count; i += 1) {
      v4MinX = Math.min(v4MinX, v4Pos.getX(i));
      v4MaxX = Math.max(v4MaxX, v4Pos.getX(i));
      v4MinY = Math.min(v4MinY, v4Pos.getY(i));
      v4MaxY = Math.max(v4MaxY, v4Pos.getY(i));
    }
    expect(v4MinX).toBeCloseTo(-4, 3);
    expect(v4MinY).toBeCloseTo(-4, 3);
    expect(v4MaxX).toBeCloseTo(34, 3);
    expect(v4MaxY).toBeCloseTo(34, 3);

    // 12-edge filleted cube: picking 1 fillet expands the whole cube [-3..33]^3
    const docAll12 = makeBox();
    const baseAll12 = regenerateDocument(docAll12, adapter).solids[0];
    docAll12.features.push({
      id: 'fil_12',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'Fil12',
      suppressed: false,
      params: { radius: '5' },
      refs: {
        edges: [...baseAll12.nameTable.edges.entries()].map(([name, entry]) => ({
          kind: 'topo',
          body: baseAll12.bodyId,
          name,
          signature: entry.signature,
          policy: 'best',
        })),
      },
    });
    const res12 = regenerateDocument(docAll12, adapter).solids[0];
    const fil12 = res12.faces.find((f) => f.filletRadius != null)!;
    const grow12 = buildFilletOffsetPullMesh(
      res12,
      {
        bodyId: res12.bodyId,
        faceName: fil12.faceName,
        pickToken: fil12.pickToken,
        origin: fil12.signature!.centroid as [number, number, number],
        normal: [1, 0, 0],
      },
      3,
    )!;
    expect(grow12.hiddenFaceIndices.size).toBe(res12.faces.length);
    const p12 = grow12.geometry.getAttribute('position');
    let m12MinZ = Infinity, m12MaxZ = -Infinity;
    for (let i = 0; i < p12.count; i += 1) {
      m12MinZ = Math.min(m12MinZ, p12.getZ(i));
      m12MaxZ = Math.max(m12MaxZ, p12.getZ(i));
    }
    expect(m12MinZ).toBeCloseTo(-3, 2);
    expect(m12MaxZ).toBeCloseTo(33, 2);

    // Concave boss fillet: Q (+1.5) offsets only the concave blend chain (boss walls & plate top), leaving box base z=0 untouched
    const concaveFilFace = bossFilleted.faces.find((f) => f.filletRadius != null)!;
    expect(concaveFilFace).toBeTruthy();
    const concaveGrow = buildFilletOffsetPullMesh(
      bossFilleted,
      {
        bodyId: bossFilleted.bodyId,
        faceName: concaveFilFace.faceName,
        pickToken: concaveFilFace.pickToken,
        origin: concaveFilFace.signature!.centroid as [number, number, number],
        normal: [1, 0, -1],
      },
      1.5,
    )!;
    expect(concaveGrow).not.toBeNull();
    const cPos = concaveGrow.geometry.getAttribute('position');
    let cMinZ = Infinity, cMaxZ = -Infinity;
    for (let i = 0; i < cPos.count; i += 1) {
      cMinZ = Math.min(cMinZ, cPos.getZ(i));
      cMaxZ = Math.max(cMaxZ, cPos.getZ(i));
    }
    expect(cMinZ).toBeCloseTo(0, 3);
    expect(cMaxZ).toBeCloseTo(45, 3);

    // Horizontal top fillet (y=0, z=30 on res1): +4 grows top to z=34 & front to y=-4; -2 shrinks top to z=28 & front to y=2
    const horizFil = res1.faces.find((f) => f.filletRadius != null)!;
    const pickedHoriz: PickedFace = {
      bodyId: res1.bodyId,
      faceName: horizFil.faceName,
      pickToken: horizFil.pickToken,
      origin: horizFil.signature!.centroid as [number, number, number],
      normal: [0, -Math.SQRT1_2, Math.SQRT1_2],
    };
    const horizGrow = buildFilletOffsetPullMesh(res1, pickedHoriz, 4)!;
    expect(horizGrow).not.toBeNull();
    const hgPos = horizGrow.geometry.getAttribute('position');
    let hgMinY = Infinity, hgMaxZ = -Infinity;
    for (let i = 0; i < hgPos.count; i += 1) {
      hgMinY = Math.min(hgMinY, hgPos.getY(i));
      hgMaxZ = Math.max(hgMaxZ, hgPos.getZ(i));
    }
    expect(hgMinY).toBeCloseTo(-4, 3);
    expect(hgMaxZ).toBeCloseTo(34, 3);

    const horizShrink = buildFilletOffsetPullMesh(res1, pickedHoriz, -2)!;
    expect(horizShrink).not.toBeNull();
    const hsPos = horizShrink.geometry.getAttribute('position');
    let hsMinY = Infinity, hsMaxZ = -Infinity;
    for (let i = 0; i < hsPos.count; i += 1) {
      hsMinY = Math.min(hsMinY, hsPos.getY(i));
      hsMaxZ = Math.max(hsMaxZ, hsPos.getZ(i));
    }
    expect(hsMinY).toBeCloseTo(2, 3);
    expect(hsMaxZ).toBeCloseTo(28, 3);

    // Corner sphere on res3 (filleted corner): verify filletRadius or corner offset propagation
    const cornerSphere = res3.faces[sphereIdx];
    const spherePicked: PickedFace = {
      bodyId: res3.bodyId,
      faceName: cornerSphere.faceName,
      pickToken: cornerSphere.pickToken,
      origin: cornerSphere.signature!.centroid as [number, number, number],
      normal: [1, -1, 1],
    };
    const spherePull = buildFilletOffsetPullMesh(res3, spherePicked, 3);
    if (cornerSphere.filletRadius != null) {
      expect(spherePull).not.toBeNull();
      expect(spherePull!.hiddenFaceIndices.size).toBe(res3.faces.length);
    }

    // Compound sequential fillets: 4 vertical edges (r=4) then top loop (r=3) creates revolution corner blends with no scalar radius
    const docSeq = makeBox();
    const baseSeq = regenerateDocument(docSeq, adapter).solids[0];
    const seqVertEdges = [...baseSeq.nameTable.edges.entries()].filter(([, e]) => {
      const [cx, cy, cz] = e.signature.centroid;
      return Math.abs(cz - 15) < 0.1 && (Math.abs(cx) < 0.1 || Math.abs(cx - 30) < 0.1) && (Math.abs(cy) < 0.1 || Math.abs(cy - 30) < 0.1);
    });
    docSeq.features.push({
      id: 'fil_seq1',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'FilSeq1',
      suppressed: false,
      params: { radius: '4' },
      refs: {
        edges: seqVertEdges.map(([name, entry]) => ({ kind: 'topo', body: baseSeq.bodyId, name, signature: entry.signature, policy: 'best' })),
      },
    });
    const seqStep1 = regenerateDocument(docSeq, adapter).solids[0];
    const seqTopEdges = [...seqStep1.nameTable.edges.entries()].filter(([, e]) => Math.abs(e.signature.centroid[2] - 30) < 0.1);
    docSeq.features.push({
      id: 'fil_seq2',
      type: 'solid.fillet',
      typeVersion: 1,
      name: 'FilSeq2',
      suppressed: false,
      params: { radius: '3' },
      refs: {
        edges: seqTopEdges.map(([name, entry]) => ({ kind: 'topo', body: seqStep1.bodyId, name, signature: entry.signature, policy: 'best' })),
      },
    });
    const seqStep2 = regenerateDocument(docSeq, adapter).solids[0];
    const revCorner = seqStep2.faces.find((f) => f.geomType === 'revolution')!;
    expect(revCorner).toBeTruthy();
    expect(revCorner.filletRadius).toBeCloseTo(3, 3);
    expect(revCorner.isFillet).toBe(true);
    const revPull = buildFilletOffsetPullMesh(
      seqStep2,
      {
        bodyId: seqStep2.bodyId,
        faceName: revCorner.faceName,
        pickToken: revCorner.pickToken,
        origin: revCorner.signature!.centroid as [number, number, number],
        normal: [1, 1, 1],
      },
      3,
    )!;
    expect(revPull).not.toBeNull();
    const rpPos = revPull.geometry.getAttribute('position');
    let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity, rMaxZ = -Infinity;
    for (let i = 0; i < rpPos.count; i += 1) {
      rMinX = Math.min(rMinX, rpPos.getX(i));
      rMaxX = Math.max(rMaxX, rpPos.getX(i));
      rMinY = Math.min(rMinY, rpPos.getY(i));
      rMaxY = Math.max(rMaxY, rpPos.getY(i));
      rMaxZ = Math.max(rMaxZ, rpPos.getZ(i));
    }
    expect(rMinX).toBeCloseTo(-3, 2);
    expect(rMaxX).toBeCloseTo(33, 2);
    expect(rMinY).toBeCloseTo(-3, 2);
    expect(rMaxY).toBeCloseTo(33, 2);
    expect(rMaxZ).toBeCloseTo(33, 2);
  }, 60_000);

  it('resizes cylindrical through-holes, blind holes, and holes on filleted bodies radially with clamp past center', async () => {
    const { createNewDocument } = await import('../core/document/types');
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { regenerateDocument } = await import('../kernel/regen');
    const { placementOnFace } = await import('../sketch/placement');

    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const makeBoxWithHole = (cutDepth: string, withOuterFillet = false) => {
      const doc = createNewDocument('BoxWithHole');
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
              { id: 'a', start: [0, 0], length: '30', angle: '0 deg' },
              { id: 'b', start: [30, 0], length: '30', angle: '90 deg' },
              { id: 'c', start: [30, 30], length: '30', angle: '180 deg' },
              { id: 'd', start: [0, 30], length: '30', angle: '270 deg' },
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
            distance: '30',
            distance2: '0',
            span: 'one',
            operation: 'new',
            body: 'body_hole',
          },
          refs: {},
        },
      ];
      if (withOuterFillet) {
        const base = regenerateDocument(doc, adapter).solids[0];
        const topEdges = [...base.nameTable.edges.entries()].filter(([, e]) => Math.abs(e.signature.centroid[2] - 30) < 0.1);
        doc.features.push({
          id: 'fil_outer',
          type: 'solid.fillet',
          typeVersion: 1,
          name: 'FilOuter',
          suppressed: false,
          params: { radius: '3' },
          refs: {
            edges: topEdges.map(([name, entry]) => ({
              kind: 'topo',
              body: base.bodyId,
              name,
              signature: entry.signature,
              policy: 'best',
            })),
          },
        });
      }
      doc.features.push(
        {
          id: 'sk_hole',
          type: 'sketch',
          typeVersion: 1,
          name: 'SketchHole',
          suppressed: false,
          params: {
            plane: 'xy',
            placement: placementOnFace([0, 0, 30], [0, 0, 1]).placement,
            lines: [],
            circles: [{ id: 'hole_c', center: [15, 15], radius: '5' }],
          },
          refs: {},
        },
        {
          id: 'cut_hole',
          type: 'solid.extrude',
          typeVersion: 1,
          name: 'CutHole',
          suppressed: false,
          params: {
            profiles: [{ sketch: 'sk_hole', lines: ['hole_c'], at: [15, 15] }],
            distance: cutDepth,
            distance2: '0',
            span: 'one',
            operation: 'cut',
            body: 'body_hole',
          },
          refs: {},
        },
      );
      return regenerateDocument(doc, adapter).solids[0];
    };

    const holeWallPicked = (solid: TessellatedSolid): PickedFace => {
      const cyl = solid.faces.find((f) => f.geomType === 'cylinder' && f.filletRadius == null && !f.isFillet)!;
      expect(cyl).toBeTruthy();
      return {
        bodyId: solid.bodyId,
        faceName: cyl.faceName,
        pickToken: cyl.pickToken,
        origin: cyl.signature!.centroid as [number, number, number],
        normal: [-1, 0, 0],
      };
    };

    // 1. Through-hole (R=5 at (15,15)): +2 shrinks R->3, -2 grows R->7, +10 clamps cleanly near R=0.05
    const throughSolid = makeBoxWithHole('-40');
    const throughPick = holeWallPicked(throughSolid);

    const shrink = buildFilletOffsetPullMesh(throughSolid, throughPick, 2)!;
    expect(shrink).not.toBeNull();
    expect(shrink.edgePositions.length).toBeGreaterThan(12);
    // Check circular rim edge points (at z=0 and z=30) moved to radius 3 around (15, 15)
    let rimCountShrink = 0;
    for (let i = 0; i + 2 < shrink.edgePositions.length; i += 3) {
      const x = shrink.edgePositions[i];
      const y = shrink.edgePositions[i + 1];
      const z = shrink.edgePositions[i + 2];
      const r = Math.hypot(x - 15, y - 15);
      if ((Math.abs(z) < 0.05 || Math.abs(z - 30) < 0.05) && r < 10) {
        expect(r).toBeCloseTo(3, 1);
        rimCountShrink += 1;
      }
    }
    expect(rimCountShrink).toBeGreaterThan(8);

    const grow = buildFilletOffsetPullMesh(throughSolid, throughPick, -2)!;
    expect(grow).not.toBeNull();
    let rimCountGrow = 0;
    for (let i = 0; i + 2 < grow.edgePositions.length; i += 3) {
      const x = grow.edgePositions[i];
      const y = grow.edgePositions[i + 1];
      const z = grow.edgePositions[i + 2];
      const r = Math.hypot(x - 15, y - 15);
      if ((Math.abs(z) < 0.05 || Math.abs(z - 30) < 0.05) && r < 10) {
        expect(r).toBeCloseTo(7, 1);
        rimCountGrow += 1;
      }
    }
    expect(rimCountGrow).toBeGreaterThan(8);

    // Clamp when dragging further than radius (+10 > 5)
    const clamped = buildFilletOffsetPullMesh(throughSolid, throughPick, 10)!;
    expect(clamped).not.toBeNull();
    let clampedRimMin = Infinity;
    for (let i = 0; i + 2 < clamped.edgePositions.length; i += 3) {
      const r = Math.hypot(clamped.edgePositions[i] - 15, clamped.edgePositions[i + 1] - 15);
      if (r < 10) clampedRimMin = Math.min(clampedRimMin, r);
    }
    expect(clampedRimMin).toBeGreaterThanOrEqual(0.03);
    expect(clampedRimMin).toBeLessThan(0.15);

    // 2. Blind hole (cut 15 deep -> floor at z=15): both top (z=30) and floor (z=15) rims resize to R=7
    const blindSolid = makeBoxWithHole('-15');
    const blindGrow = buildFilletOffsetPullMesh(blindSolid, holeWallPicked(blindSolid), -2)!;
    expect(blindGrow).not.toBeNull();
    let topBlindRims = 0;
    let floorBlindRims = 0;
    for (let i = 0; i + 2 < blindGrow.edgePositions.length; i += 3) {
      const x = blindGrow.edgePositions[i];
      const y = blindGrow.edgePositions[i + 1];
      const z = blindGrow.edgePositions[i + 2];
      const r = Math.hypot(x - 15, y - 15);
      if (r < 10 && Math.abs(z - 30) < 0.05) {
        expect(r).toBeCloseTo(7, 1);
        topBlindRims += 1;
      } else if (r < 10 && Math.abs(z - 15) < 0.05) {
        expect(r).toBeCloseTo(7, 1);
        floorBlindRims += 1;
      }
    }
    expect(topBlindRims).toBeGreaterThan(4);
    expect(floorBlindRims).toBeGreaterThan(4);

    // 3. Hole on filleted box: outer fillets stay unhidden/untouched while hole resizes R=5 -> R=7
    const filletedHoleSolid = makeBoxWithHole('-40', true);
    const filHoleGrow = buildFilletOffsetPullMesh(filletedHoleSolid, holeWallPicked(filletedHoleSolid), -2)!;
    expect(filHoleGrow).not.toBeNull();
    const outerFilletIndices = filletedHoleSolid.faces
      .map((f, idx) => (f.filletRadius != null || f.isFillet ? idx : -1))
      .filter((idx) => idx >= 0);
    expect(outerFilletIndices.length).toBeGreaterThan(0);
    for (const fIdx of outerFilletIndices) {
      expect(filHoleGrow.hiddenFaceIndices.has(fIdx)).toBe(false);
    }

    // 4. SketchLoops preview with circle hole has inward-pointing wall normals
    const THREE = await import('three');
    const { syncExtrudePreview } = await import('./loopFill');
    const { circlePolygonPoints } = await import('../sketch/circle');
    const grp = new THREE.Group();
    syncExtrudePreview(grp, [], 'one', 5, 0, 'join', 1, {
      origin: new THREE.Vector3(15, 0, 15),
      normal: new THREE.Vector3(0, -1, 0),
      sketchLoops: {
        loops: [
          {
            key: 'loop1',
            sketchId: 'sk',
            sketchIds: ['sk'],
            plane: 'xy',
            placement: null,
            lineIds: ['a', 'b', 'c', 'd'],
            uv: [
              [0, 0],
              [30, 0],
              [30, 30],
              [0, 30],
            ],
            holes: [circlePolygonPoints([15, 15], 5, 48)],
          },
        ],
        span: 'one',
        distance: 30,
        distance2: 0,
        operation: 'join',
      },
    });
    const mesh = grp.children.find((c): c is InstanceType<typeof THREE.Mesh> => c instanceof THREE.Mesh)!;
    expect(mesh).toBeTruthy();
    const pAttr = mesh.geometry.getAttribute('position');
    const nAttr = mesh.geometry.getAttribute('normal');
    let checkedHoleNormals = 0;
    for (let i = 0; i < pAttr.count; i += 1) {
      const px = pAttr.getX(i);
      const py = pAttr.getY(i);
      const nx = nAttr.getX(i);
      const ny = nAttr.getY(i);
      const nz = nAttr.getZ(i);
      const r = Math.hypot(px - 15, py - 15);
      if (Math.abs(r - 5) < 0.2 && Math.abs(nz) < 0.1) {
        // Inner hole wall normal MUST point inward toward (15, 15): dot with (px-15, py-15) < 0
        expect(nx * (px - 15) + ny * (py - 15)).toBeLessThan(0);
        checkedHoleNormals += 1;
      }
    }
    expect(checkedHoleNormals).toBeGreaterThan(20);
  });

  it('clamps swept-past curved-wall seam vertices and edges on negative pull preview without flipping normals', () => {
    // Cap planar face at X = 10 spanning Y=[0, 2], Z=[0, 4]
    const cap = quadFace(
      'cap',
      'tok_cap',
      [
        [10, 0, 0],
        [10, 2, 0],
        [10, 2, 4],
        [10, 0, 4],
      ],
      [1, 0, 0],
    );
    // Curved stationary wall meeting Z=4 edge (normal sloping (+X, 0, +Z) so sliding inward moves +Z)
    const curvedWall = {
      faceName: 'curved_wall',
      pickToken: 'tok_cw',
      geomType: 'cylinder' as const,
      positions: new Float32Array([
        8, 0, 5, 10, 0, 4, 10, 2, 4, 8, 2, 5,
        9, 0, 4.6, 9, 2, 4.6,
      ]),
      normals: new Float32Array([
        0.5, 0, 0.866, 0.5, 0, 0.866, 0.5, 0, 0.866, 0.5, 0, 0.866,
        0.5, 0, 0.866, 0.5, 0, 0.866,
      ]),
      indices: new Uint32Array([
        0, 4, 5, 0, 5, 3,
        4, 1, 2, 4, 2, 5,
      ]),
      filletRadius: 6,
    };
    // Top wall (Y = 2, normal = [0, 1, 0]) containing intermediate seam vertex (9, 2, 4.6) between X=8 and X=10
    const topWall = {
      faceName: 'top_wall',
      pickToken: 'tok_top',
      geomType: 'plane' as const,
      positions: new Float32Array([
        6, 2, 0, 10, 2, 0, 10, 2, 4, 9, 2, 4.6, 8, 2, 5, 6, 2, 5,
      ]),
      normals: new Float32Array([
        0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
      ]),
      indices: new Uint32Array([
        0, 2, 1,
        0, 3, 2,
        0, 4, 3,
        0, 5, 4,
      ]),
    };
    const solid: TessellatedSolid = {
      ...solidWith('b_neg', [cap, curvedWall, topWall]),
      edges: [
        {
          edgeName: 'e_top_seam',
          points: new Float32Array([8, 2, 5, 9, 2, 4.6, 10, 2, 4]),
          splitsCoplanar: false,
        },
      ],
    };

    const preview = buildBlendedFacePullMesh(
      solid,
      {
        bodyId: 'b_neg',
        faceName: 'cap',
        pickToken: 'tok_cap',
        origin: [10, 1, 2],
        normal: [1, 0, 0],
      },
      -1.5, // moves cap X = 10 -> 8.5, sweeping past (9, 2, 4.6)
    )!;
    expect(preview).toBeTruthy();
    const pos = preview.geometry.getAttribute('position').array as Float32Array;
    const nrm = preview.geometry.getAttribute('normal').array as Float32Array;
    for (let t = 0; t * 9 < pos.length; t += 1) {
      if (
        Math.abs(pos[t * 9 + 1] - 2) < 0.01 &&
        Math.abs(pos[t * 9 + 4] - 2) < 0.01 &&
        Math.abs(pos[t * 9 + 7] - 2) < 0.01
      ) {
        // Every remaining Y=2 top-wall triangle must keep +Y upward normal and not protrude past X=8.55
        expect(nrm[t * 9 + 1]).toBeGreaterThan(0.9);
        expect(Math.max(pos[t * 9], pos[t * 9 + 3], pos[t * 9 + 6])).toBeLessThanOrEqual(8.55);
      }
    }
    for (let i = 0; i < preview.edgePositions.length; i += 3) {
      if (Math.abs(preview.edgePositions[i + 1] - 2) < 0.01 && preview.edgePositions[i + 2] > 4.1) {
        expect(preview.edgePositions[i]).toBeLessThanOrEqual(8.55);
      }
    }
  });

  it('clamps positive concave-fillet preview where it meets an opposing curved pocket fillet without flipping wall triangles', () => {
    // Pocket back face at Z = 0, normal [0, 0, 1] (pulling +Z into pocket), Y in [0, 4], X in [-4, 4]
    const backWall = quadFace(
      'back_wall',
      'tok_bw',
      [
        [-4, 0, 0],
        [4, 0, 0],
        [4, 4, 0],
        [-4, 4, 0],
      ],
      [0, 0, 1],
    );
    // Right concave corner fillet going from (4, y, 0) to (6, y, 2)
    const backFillet = {
      faceName: 'back_fillet',
      pickToken: 'tok_bf',
      geomType: 'cylinder' as const,
      positions: new Float32Array([
        4, 0, 0, 6, 0, 2, 6, 4, 2, 4, 4, 0,
      ]),
      normals: new Float32Array([
        -0.5, 0, 0.866, -0.866, 0, 0.5, -0.866, 0, 0.5, -0.5, 0, 0.866,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      filletRadius: 2,
    };
    // Short straight side wall X = 6 from Z = 2 to Z = 3 (normal [-1, 0, 0])
    const sideWall = quadFace(
      'side_wall',
      'tok_sw',
      [
        [6, 0, 2],
        [6, 0, 3],
        [6, 4, 3],
        [6, 4, 2],
      ],
      [-1, 0, 0],
    );
    // Opposing curved fillet on far side of pocket from (6, y, 3) to (4, y, 5)
    const oppFillet = {
      faceName: 'opp_fillet',
      pickToken: 'tok_of',
      geomType: 'cylinder' as const,
      positions: new Float32Array([
        6, 0, 3, 4, 0, 5, 4, 4, 5, 6, 4, 3,
      ]),
      normals: new Float32Array([
        -0.707, 0, -0.707, -0.707, 0, -0.707, -0.707, 0, -0.707, -0.707, 0, -0.707,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      filletRadius: 2,
    };
    // Top rim face at Y = 4 (normal [0, 1, 0]) wrapping outside X = 6
    const topRim = {
      faceName: 'top_rim',
      pickToken: 'tok_tr',
      geomType: 'plane' as const,
      positions: new Float32Array([
        6, 4, 2, 6, 4, 3, 8, 4, 3, 8, 4, 2,
      ]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };

    const solid = solidWith('b_opp', [backWall, backFillet, sideWall, oppFillet, topRim]);
    // Pull +2.5 mm: X=6 vertex moves from Z=2 past Z=3 -> Z=4.5, meeting oppFillet at Z=3
    const preview = buildBlendedFacePullMesh(
      solid,
      {
        bodyId: 'b_opp',
        faceName: 'back_wall',
        pickToken: 'tok_bw',
        origin: [0, 2, 0],
        normal: [0, 0, 1],
      },
      2.5,
    )!;
    expect(preview).toBeTruthy();
    const pos = preview.geometry.getAttribute('position').array as Float32Array;
    const nrm = preview.geometry.getAttribute('normal').array as Float32Array;
    for (let t = 0; t * 9 < pos.length; t += 1) {
      if (Math.min(pos[t * 9 + 1], pos[t * 9 + 4], pos[t * 9 + 7]) > 3.9) {
        expect(nrm[t * 9 + 1]).toBeGreaterThan(0.9);
      }
      // X = 6 edge must clamp at Z <= 3.05 instead of sticking past oppFillet
      for (let k = 0; k < 3; k += 1) {
        if (Math.abs(pos[t * 9 + k * 3] - 6) < 0.05) {
          expect(pos[t * 9 + k * 3 + 2]).toBeLessThanOrEqual(3.05);
        }
      }
    }
  });

  it('does not misclassify a perpendicular curved revolved wall as a cap blend and keeps walls unsheared on pull', () => {
    // Top cap at z=10 with a tangent fillet on front (y=0) and a perpendicular curved revolved wall on left (x=0)
    const top = quadFace('top', 'tok_top', [[0, 2, 10], [10, 2, 10], [10, 8, 10], [0, 8, 10]], [0, 0, 1]);
    const frontFillet = {
      faceName: 'front_fillet',
      pickToken: 'tok_ff',
      geomType: 'cylinder' as const,
      positions: new Float32Array([
        0, 0, 8, 10, 0, 8, 10, 2, 10, 0, 2, 10,
      ]),
      normals: new Float32Array([
        0, -1, 0, 0, -1, 0, 0, 0, 1, 0, 0, 1,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const frontWall = quadFace('front_wall', 'tok_fw', [[0, 0, 0], [10, 0, 0], [10, 0, 8], [0, 0, 8]], [0, -1, 0]);
    // Curved revolved wall meets top at x=0, z=10 with normal (-1, 0, 0) perpendicular to cap normal (0, 0, 1),
    // then curves down to z=0 where its normal tilts toward (0, 0, 1).
    const revolvedWall = {
      faceName: 'face.rev.6',
      pickToken: 'tok_rev',
      geomType: 'cylinder' as const,
      positions: new Float32Array([
        0, 2, 10, 0, 8, 10, -10, 8, 0, -10, 2, 0,
      ]),
      normals: new Float32Array([
        -1, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 1,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const solid = solidWith('b_rev', [top, frontFillet, frontWall, revolvedWall]);
    const picked: PickedFace = {
      bodyId: 'b_rev',
      faceName: 'top',
      pickToken: 'tok_top',
      origin: [5, 5, 10],
      normal: [0, 0, 1],
    };

    const preview = buildBlendedFacePullMesh(solid, picked, 20)!;
    expect(preview).not.toBeNull();
    // Only top (0) and genuine tangent fillet (1) should be hidden; frontWall (2) and revolvedWall (3) stay untouched.
    expect(preview.hiddenFaceIndices).toEqual(new Set([0, 1]));
    const pos = preview.geometry.getAttribute('position');
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      const z = pos.getZ(i);
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    expect(maxZ).toBeCloseTo(30, 4);
    expect(minZ).toBeCloseTo(8, 4);

    // Hybrid gate: positive pull is clean for mesh; pushing down into revolved wall routes to B-Rep.
    const up = new THREE.Vector3(0, 0, 1);
    expect(canUseCleanMeshFacePull(solid, [0], up, 20)).toBe(true);
    expect(canUseCleanMeshFacePull(solid, [0], up, -10)).toBe(false);

    // Pushing inward past an interior hole cylinder routes to B-Rep (no floating cylinders),
    // while pulling outward or pushing short of the hole stays on fast mesh.
    const endCap = quadFace('end', 'tok_end', [[40, 0, 0], [40, 10, 0], [40, 10, 10], [40, 0, 10]], [1, 0, 0]);
    const sideA = quadFace('sideA', 'tok_sa', [[0, 0, 0], [40, 0, 0], [40, 0, 10], [0, 0, 10]], [0, -1, 0]);
    const holeCyl = {
      faceName: 'hole_cyl',
      pickToken: 'tok_hc',
      geomType: 'cylinder' as const,
      positions: new Float32Array([20, 3, 5, 25, 3, 5, 25, 7, 5, 20, 7, 5]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const boxWithHole = solidWith('b_hole', [endCap, sideA, holeCyl]);
    const xPos = new THREE.Vector3(1, 0, 0);
    expect(canUseCleanMeshFacePull(boxWithHole, [0], xPos, 15)).toBe(true);
    expect(canUseCleanMeshFacePull(boxWithHole, [0], xPos, -10)).toBe(true);
    expect(canUseCleanMeshFacePull(boxWithHole, [0], xPos, -20)).toBe(false);

    // Slanted extruded arm (like the diagonal top leg of the Kerno K): top cap meets two 45-deg
    // slanted walls that also touch the perpendicular front/back faces. Must NEVER be mistaken
    // for a chamfer blend — always routes to live Kernos B-Rep so walls extend cleanly along their planes.
    const kTop = quadFace('k_top', 'tok_kt', [[10, 0, 20], [30, 0, 20], [30, 10, 20], [10, 10, 20]], [0, 0, 1]);
    const kDiagLeft = quadFace('k_dl', 'tok_kdl', [[0, 0, 0], [10, 0, 20], [10, 10, 20], [0, 10, 0]], [-0.894, 0, 0.447]);
    const kDiagRight = quadFace('k_dr', 'tok_kdr', [[20, 0, 0], [30, 0, 20], [30, 10, 20], [20, 10, 0]], [0.894, 0, -0.447]);
    const kFront = quadFace('k_fr', 'tok_kfr', [[0, 0, 0], [20, 0, 0], [30, 0, 20], [10, 0, 20]], [0, -1, 0]);
    const kArm = solidWith('b_k_arm', [kTop, kDiagLeft, kDiagRight, kFront]);
    expect(canUseCleanMeshFacePull(kArm, [0], up, 25)).toBe(false);
    expect(canUseCleanMeshFacePull(kArm, [0], up, -5)).toBe(false);
  });
});
