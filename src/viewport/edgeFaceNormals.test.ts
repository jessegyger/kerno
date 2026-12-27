import { describe, expect, it } from 'vitest';
import type { TessellatedFaceMesh } from '../kernel/adapter';
import {
  buildFaceNormalLookup,
  packEdgePolylinesWithFaceNormals,
  parseEdgeFaceNames,
} from './edgeFaceNormals';
import { injectBackfaceEdgeCull } from './faceStyle';

function planarFace(faceName: string, normal: [number, number, number]): TessellatedFaceMesh {
  return {
    faceName,
    geomType: 'plane',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([...normal, ...normal, ...normal]),
    indices: new Uint32Array([0, 1, 2]),
  };
}

describe('parseEdgeFaceNames', () => {
  it('parses canonical edge names with optional disambiguator and duplicate suffix', () => {
    expect(parseEdgeFaceNames('E{Extrude1/cap.end | Extrude1/side:0}')).toEqual([
      'Extrude1/cap.end',
      'Extrude1/side:0',
    ]);
    expect(parseEdgeFaceNames('E{fA | fB}~0#2')).toEqual(['fA', 'fB']);
    expect(parseEdgeFaceNames('edge_12')).toBeNull();
    expect(parseEdgeFaceNames(undefined)).toBeNull();
  });
});

describe('buildFaceNormalLookup & packEdgePolylinesWithFaceNormals', () => {
  it('packs exact planar face normals per edge segment', () => {
    const lookup = buildFaceNormalLookup([
      planarFace('top', [0, 0, 1]),
      planarFace('side', [1, 0, 0]),
    ]);
    const packed = packEdgePolylinesWithFaceNormals(
      [
        { points: [1, 0, 1, 1, 5, 1], edgeName: 'E{side | top}', boundsCurve: false },
        { points: [0, 0, 0, 1, 0, 0], edgeName: 'edge_unnamed', boundsCurve: true },
      ],
      lookup,
    );
    expect(packed.segmentCount).toBe(2);
    expect(Array.from(packed.curved)).toEqual([0, 1]);
    expect(Array.from(packed.normalsA.slice(0, 3))).toEqual([1, 0, 0]);
    expect(Array.from(packed.normalsB.slice(0, 3))).toEqual([0, 0, 1]);
    // Unnamed edge sharing vertices (0,0,0) and (1,0,0) with both faces still resolves via fallback.
    expect(Array.from(packed.normalsA.slice(3, 6))).toEqual([0, 0, 1]);
    expect(Array.from(packed.normalsB.slice(3, 6))).toEqual([1, 0, 0]);
  });

  it('leaves isolated unnamed edges zero so the shader never culls them', () => {
    const lookup = buildFaceNormalLookup([planarFace('top', [0, 0, 1])]);
    const packed = packEdgePolylinesWithFaceNormals(
      [{ points: [99, 99, 99, 100, 99, 99], edgeName: 'edge_isolated' }],
      lookup,
    );
    expect(Array.from(packed.normalsA)).toEqual([0, 0, 0]);
    expect(Array.from(packed.normalsB)).toEqual([0, 0, 0]);
  });

  it('computes radial outward normals along a cylinder rim', () => {
    const cylFace: TessellatedFaceMesh = {
      faceName: 'shaft',
      geomType: 'cylinder',
      positions: new Float32Array([1.5, 0, 0]),
      normals: new Float32Array([1, 0, 0]),
      indices: new Uint32Array([0, 0, 0]),
      cylinder: { origin: [0, 0, 0], axis: [0, 0, 1], radius: 1.5 },
    };
    const lookup = buildFaceNormalLookup([cylFace, planarFace('cap', [0, 0, 1])]);
    const packed = packEdgePolylinesWithFaceNormals(
      [{ points: [0, 1.5, 0, 0, 1.5, 0], edgeName: 'E{cap | shaft}' }],
      lookup,
    );
    expect(Array.from(packed.normalsA)).toEqual([0, 0, 1]);
    expect(packed.normalsB[0]).toBeCloseTo(0, 6);
    expect(packed.normalsB[1]).toBeCloseTo(1, 6);
    expect(packed.normalsB[2]).toBeCloseTo(0, 6);
  });

  it('never borrows normals from another face when multiple fillet faces share a faceName', () => {
    // Two distinct cylindrical fillet faces on opposite sides of a part sharing `Fillet1/blend(round)`.
    const filletRight: TessellatedFaceMesh = {
      faceName: 'Fillet1/blend(round)',
      geomType: 'cylinder',
      positions: new Float32Array([10, 0, 0, 10, 5, 0]),
      normals: new Float32Array([1, 0, 0, 1, 0, 0]),
      indices: new Uint32Array([0, 1, 0]),
      cylinder: { origin: [9, 0, 0], axis: [0, 1, 0], radius: 1 },
    };
    const filletLeft: TessellatedFaceMesh = {
      faceName: 'Fillet1/blend(round)',
      geomType: 'cylinder',
      positions: new Float32Array([-10, 0, 0, -10, 5, 0]),
      normals: new Float32Array([-1, 0, 0, -1, 0, 0]),
      indices: new Uint32Array([0, 1, 0]),
      cylinder: { origin: [-9, 0, 0], axis: [0, 1, 0], radius: 1 },
    };
    const rightWall: TessellatedFaceMesh = {
      faceName: 'side.posX',
      geomType: 'plane',
      positions: new Float32Array([10, 0, 0, 10, 5, 0, 10, 0, 5]),
      normals: new Float32Array([1, 0, 0, 1, 0, 0, 1, 0, 0]),
      indices: new Uint32Array([0, 1, 2]),
    };

    const lookup = buildFaceNormalLookup([filletRight, filletLeft, rightWall]);
    // Shared name must not be in the unambiguous `byName` map.
    expect(lookup.byName.has('Fillet1/blend(round)')).toBe(false);

    // Edge on the +X fillet resolves spatially to filletRight (+X), NOT filletLeft (-X)!
    const packedRight = packEdgePolylinesWithFaceNormals(
      [{ points: [10, 0, 0, 10, 5, 0], edgeName: 'E{Fillet1/blend(round) | side.posX}' }],
      lookup,
    );
    expect(packedRight.normalsA[0]).toBeCloseTo(1, 6);
    expect(packedRight.normalsB[0]).toBeCloseTo(1, 6);

    // Edge whose endpoints don't match any shared-name mesh leaves normals zero (never culls).
    const packedUnmatched = packEdgePolylinesWithFaceNormals(
      [{ points: [10, 99, 0, 10, 105, 0], edgeName: 'E{Fillet1/blend(round) | side.posX}' }],
      lookup,
    );
    expect(Array.from(packedUnmatched.normalsA)).toEqual([0, 0, 0]);
    expect(Array.from(packedUnmatched.normalsB)).toEqual([0, 0, 0]);
  });

  it('leaves normals zero when an adjacent face is non-analytic (sphere/revolution/bspline)', () => {
    const cornerSphere: TessellatedFaceMesh = {
      faceName: 'Fillet1/blend.1(round)',
      geomType: 'sphere',
      positions: new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 0]),
      normals: new Float32Array([1, 0, 0, 0.7, 0.7, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    };
    const topPlane = planarFace('top', [0, 0, 1]);
    const lookup = buildFaceNormalLookup([cornerSphere, topPlane]);
    const packed = packEdgePolylinesWithFaceNormals(
      [{ points: [1, 0, 0, 1, 1, 0], edgeName: 'E{Fillet1/blend.1(round) | top}' }],
      lookup,
    );
    expect(Array.from(packed.normalsA)).toEqual([0, 0, 0]);
    expect(Array.from(packed.normalsB)).toEqual([0, 0, 0]);
  });
});

describe('injectBackfaceEdgeCull', () => {
  it('injects per-instance face normal attributes and clip-guarded cull check', () => {
    const shader = {
      vertexShader: `
        attribute vec3 instanceStart;
        attribute vec3 instanceEnd;
        void main() {
          vec4 start = modelViewMatrix * vec4( instanceStart, 1.0 );
          vec4 end = modelViewMatrix * vec4( instanceEnd, 1.0 );
          vec4 clipStart = projectionMatrix * start;
        }
      `,
    };
    injectBackfaceEdgeCull(shader);
    expect(shader.vertexShader).toContain('attribute vec3 instanceFaceNormalA;');
    expect(shader.vertexShader).toContain('attribute vec3 instanceFaceNormalB;');
    expect(shader.vertexShader).toContain('#if NUM_CLIPPING_PLANES == 0');
    expect(shader.vertexShader).toContain('gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );');
  });
});
