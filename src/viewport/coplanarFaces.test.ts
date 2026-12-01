import { describe, expect, it } from 'vitest';
import { coplanarFaceGroups } from './coplanarFaces';

function quad(x0: number, y0: number, x1: number, y1: number, z = 40) {
  return {
    positions: new Float32Array([
      x0, y0, z,
      x1, y0, z,
      x1, y1, z,
      x0, y1, z,
    ]),
    normals: new Float32Array([
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
}

describe('coplanarFaceGroups', () => {
  it('groups two coplanar faces that meet at a T-junction along a shared edge', () => {
    const big = quad(0, 0, 40, 40);
    const boss = quad(40, 12, 56, 28);
    const groups = coplanarFaceGroups([big, boss]);
    expect(groups[0]).toBe(groups[1]);
  });

  it('keeps two coplanar faces separate when they only touch at a single corner', () => {
    const a = quad(0, 0, 20, 20);
    const b = quad(20, 20, 40, 40);
    const groups = coplanarFaceGroups([a, b]);
    expect(groups[0]).not.toBe(groups[1]);
  });

  it('keeps two coplanar faces separate when they do not touch', () => {
    const a = quad(0, 0, 10, 10);
    const b = quad(20, 0, 30, 10);
    const groups = coplanarFaceGroups([a, b]);
    expect(groups[0]).not.toBe(groups[1]);
  });

  it('never groups a curved fillet whose first vertex shares the flat cap normal', () => {
    const cap = quad(5, 5, 25, 25, 30);
    const fillet = {
      positions: new Float32Array([
        5, 25, 30,
        25, 25, 30,
        25, 30, 25,
        5, 30, 25,
      ]),
      normals: new Float32Array([
        0, 0, 1,
        0, 0, 1,
        0, 1, 0,
        0, 1, 0,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const groups = coplanarFaceGroups([cap, fillet]);
    expect(groups[0]).not.toBe(groups[1]);
  });

  it('keeps a recessed floor separate from the top even when the pocket is shallow', () => {
    // Top face with a rectangular hole; floor sits 0.04 mm below with the same rim.
    // The old 0.05 mm plane tolerance treated those rims as one face.
    const top = {
      geomType: 'plane',
      positions: new Float32Array([
        0, 0, 10, 40, 0, 10, 40, 40, 10, 0, 40, 10,
        10, 10, 10, 30, 10, 10, 30, 30, 10, 10, 30, 10,
      ]),
      normals: new Float32Array([
        0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
        0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
      ]),
      indices: new Uint32Array([
        0, 1, 5, 0, 5, 4,
        1, 2, 6, 1, 6, 5,
        2, 3, 7, 2, 7, 6,
        3, 0, 4, 3, 4, 7,
      ]),
    };
    const floor = {
      geomType: 'plane',
      ...quad(10, 10, 30, 30, 9.96),
    };
    const groups = coplanarFaceGroups([top, floor]);
    expect(groups[0]).not.toBe(groups[1]);
  });

  it('keeps floor and top separate at 0.04 mm when rims share boundary edges', () => {
    const topRim = {
      geomType: 'plane',
      positions: new Float32Array([
        10, 10, 10, 30, 10, 10, 30, 12, 10, 10, 12, 10,
      ]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const floorRim = {
      geomType: 'plane',
      positions: new Float32Array([
        10, 10, 9.96, 30, 10, 9.96, 30, 12, 9.96, 10, 12, 9.96,
      ]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };
    const groups = coplanarFaceGroups([topRim, floorRim]);
    expect(groups[0]).not.toBe(groups[1]);
  });

  it('still groups near-coplanar kernel splits within a few microns', () => {
    const a = quad(0, 0, 20, 20, 40);
    const b = quad(20, 0, 40, 20, 40.0005);
    const groups = coplanarFaceGroups([a, b]);
    expect(groups[0]).toBe(groups[1]);
  });
});
