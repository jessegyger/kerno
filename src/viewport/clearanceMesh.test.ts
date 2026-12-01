import { describe, expect, it } from 'vitest';
import type { TessellatedSolid } from '../kernel/adapter';
import { expandCutPocketInSolids } from './clearanceMesh';

function makeCutTargetAndTool() {
  // Pre-cut target: outer cube with face 'target_top'
  const preTarget: Pick<TessellatedSolid, 'bodyId' | 'faces' | 'edges'> = {
    bodyId: 'body_base',
    faces: [
      {
        faceName: 'target_top',
        geomType: 'planar',
        positions: new Float32Array([0, 0, 10, 20, 0, 10, 20, 20, 10, 0, 20, 10]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
    ],
    edges: [],
  };

  // Tool body faces (normals point outward from tool; inside target pocket they point into pocket)
  const tool: Pick<TessellatedSolid, 'bodyId' | 'faces' | 'edges'> = {
    bodyId: 'body_leg',
    faces: [
      {
        faceName: 'leg_left',
        geomType: 'planar',
        positions: new Float32Array([7, 7, 5, 7, 13, 5, 7, 13, 10, 7, 7, 10]),
        normals: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      {
        faceName: 'leg_bottom',
        geomType: 'planar',
        positions: new Float32Array([7, 7, 5, 13, 7, 5, 13, 13, 5, 7, 13, 5]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
    ],
    edges: [],
  };

  // Preview cut target shares rim vertex (7, 7, 10) with target_top and pocket wall leg_left
  const cutTarget: Pick<TessellatedSolid, 'bodyId' | 'faces' | 'edges'> = {
    bodyId: 'body_base',
    faces: [
      {
        faceName: 'target_top',
        geomType: 'planar',
        positions: new Float32Array([0, 0, 10, 7, 7, 10, 7, 13, 10]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2]),
      },
      {
        faceName: 'leg_left',
        geomType: 'planar',
        positions: new Float32Array([7, 7, 5, 7, 13, 5, 7, 13, 10, 7, 7, 10]),
        normals: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
      {
        faceName: 'leg_bottom',
        geomType: 'planar',
        positions: new Float32Array([7, 7, 5, 13, 7, 5, 13, 13, 5, 7, 13, 5]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
    ],
    edges: [
      {
        edgeName: 'rim_edge',
        points: new Float32Array([7, 7, 10, 7, 13, 10]),
      } as never,
    ],
  };

  return {
    preCutSolids: [preTarget, tool] as unknown as TessellatedSolid[],
    previewSolids: [cutTarget] as unknown as TessellatedSolid[],
  };
}

describe('expandCutPocketInSolids', () => {
  it('pushes pocket faces, shared rim vertices, and edges outward by clearanceMm', () => {
    const { preCutSolids, previewSolids } = makeCutTargetAndTool();
    const { solids, pocketFaceKeys } = expandCutPocketInSolids(
      previewSolids,
      preCutSolids,
      ['body_base'],
      ['body_leg'],
      0.1,
      'all',
      [],
    );

    expect(pocketFaceKeys.has('body_base:leg_left')).toBe(true);
    expect(pocketFaceKeys.has('body_base:leg_bottom')).toBe(true);
    expect(pocketFaceKeys.has('body_base:target_top')).toBe(false);

    const topPos = solids[0].faces[0].positions;
    // (0, 0, 10) is an outer corner -> stays put
    expect(topPos[0]).toBeCloseTo(0, 5);
    // (7, 7, 10) touches leg_left (+X normal) -> moves to x = 6.9, z stays 10
    expect(topPos[3]).toBeCloseTo(6.9, 5);
    expect(topPos[5]).toBeCloseTo(10, 5);

    // (7, 7, 5) touches leg_left (+X) and leg_bottom (+Z) -> moves to (6.9, 7, 4.9)
    const wallPos = solids[0].faces[1].positions;
    expect(wallPos[0]).toBeCloseTo(6.9, 5);
    expect(wallPos[2]).toBeCloseTo(4.9, 5);

    // Edge moves with the rim vertex
    expect(solids[0].edges[0].points[0]).toBeCloseTo(6.9, 5);
  });

  it('respects Pick Faces filter', () => {
    const { preCutSolids, previewSolids } = makeCutTargetAndTool();
    const { solids, pocketFaceKeys } = expandCutPocketInSolids(
      previewSolids,
      preCutSolids,
      ['body_base'],
      ['body_leg'],
      0.1,
      'faces',
      [{ kind: 'topo', body: 'body_leg', name: 'leg_left', signature: {} as never, policy: 'best' }],
    );

    expect(pocketFaceKeys.has('body_base:leg_left')).toBe(true);
    expect(pocketFaceKeys.has('body_base:leg_bottom')).toBe(false);
    // Only X moved at (7, 7, 5); Z stayed at 5 because leg_bottom wasn't picked
    const wallPos = solids[0].faces[1].positions;
    expect(wallPos[0]).toBeCloseTo(6.9, 5);
    expect(wallPos[2]).toBeCloseTo(5, 5);
  });
});
