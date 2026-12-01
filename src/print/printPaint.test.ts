import { describe, expect, it } from 'vitest';
import {
  applyBrushDabsToMesh,
  decodePaintRuns,
  encodeBambuPaintColor,
  encodePaintRuns,
  findSamePlaneTriangles,
  floodFillTriangles,
  floodFillTrianglesOnPlane,
  trianglePlaneSpec,
} from './printPaint';
import type { PrintMesh } from './printMesh';

/** Build a mesh with an outer flat XY quad and a centered 0.01 mm inset pocket. */
function makeInsetPocketMesh(): {
  mesh: PrintMesh;
  pocketTris: number[];
  wallTris: number[];
  outerTris: number[];
} {
  // Duplicate seam vertices like B-rep faces do to verify spatial welding at 0.01 mm.
  const positions: number[] = [];
  const indices: number[] = [];
  const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
    const base = positions.length / 3;
    positions.push(...a, ...b, ...c);
    indices.push(base, base + 1, base + 2);
    return Math.floor(indices.length / 3) - 1;
  };
  const pushQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
  ) => [pushTri(p0, p1, p2), pushTri(p0, p2, p3)];

  // Inner pocket floor at z = 9.99: [2..8] x [2..8].
  const pocketTris = pushQuad([2, 2, 9.99], [8, 2, 9.99], [8, 8, 9.99], [2, 8, 9.99]);

  // Vertical 0.01 mm walls between z = 9.99 and z = 10.00 (90 deg to floor & top).
  const wallTris = [
    ...pushQuad([2, 2, 9.99], [2, 2, 10], [8, 2, 10], [8, 2, 9.99]),
    ...pushQuad([8, 2, 9.99], [8, 2, 10], [8, 8, 10], [8, 8, 9.99]),
    ...pushQuad([8, 8, 9.99], [8, 8, 10], [2, 8, 10], [2, 8, 9.99]),
    ...pushQuad([2, 8, 9.99], [2, 8, 10], [2, 2, 10], [2, 2, 9.99]),
  ];

  // Outer top frame at z = 10.00 around [0..10] x [0..10] made of 4 connected strips.
  const outerTris = [
    ...pushQuad([0, 0, 10], [10, 0, 10], [8, 2, 10], [2, 2, 10]),
    ...pushQuad([10, 0, 10], [10, 10, 10], [8, 8, 10], [8, 2, 10]),
    ...pushQuad([10, 10, 10], [0, 10, 10], [2, 8, 10], [8, 8, 10]),
    ...pushQuad([0, 10, 10], [0, 0, 10], [2, 2, 10], [2, 8, 10]),
  ];

  return {
    mesh: {
      bodyId: 'plaque',
      positions: new Float32Array(positions),
      indices: new Uint32Array(indices),
    },
    pocketTris,
    wallTris,
    outerTris,
  };
}

describe('printPaint', () => {
  it('encodes 1-based Bambu Studio extruder indices to TriangleSelector hex codes', () => {
    expect(encodeBambuPaintColor(0)).toBe('');
    expect(encodeBambuPaintColor(1)).toBe('4');
    expect(encodeBambuPaintColor(2)).toBe('8');
    expect(encodeBambuPaintColor(3)).toBe('0C');
    expect(encodeBambuPaintColor(4)).toBe('1C');
    expect(encodeBambuPaintColor(9)).toBe('6C');
  });

  it('flood fills a 0.01 mm inset pocket without bleeding across 90-degree edges', () => {
    const { mesh, pocketTris, outerTris } = makeInsetPocketMesh();

    // Clicking the pocket floor floods only the 2 pocket triangles.
    const pocketFill = floodFillTriangles(mesh.positions, mesh.indices, pocketTris[0], 28);
    expect(pocketFill.sort((a, b) => a - b)).toEqual([...pocketTris].sort((a, b) => a - b));

    // Clicking anywhere on the outer frame floods only the 8 outer frame triangles.
    const outerFill = floodFillTriangles(mesh.positions, mesh.indices, outerTris[0], 28);
    expect(outerFill.sort((a, b) => a - b)).toEqual([...outerTris].sort((a, b) => a - b));
  });

  it('expands flood fill across adjacent sharp-edge face rings when expandSteps > 0', () => {
    const { mesh, pocketTris, wallTris } = makeInsetPocketMesh();

    // expandSteps = 1 fills the 2 pocket floor triangles PLUS all 8 vertical side wall triangles,
    // stopping before crossing onto the outer top frame.
    const step1 = floodFillTriangles(mesh.positions, mesh.indices, pocketTris[0], 28, undefined, undefined, undefined, 1);
    expect(step1.sort((a, b) => a - b)).toEqual([...pocketTris, ...wallTris].sort((a, b) => a - b));

    // expandSteps = 2 crosses one more sharp boundary and includes the outer top frame.
    const step2 = floodFillTriangles(mesh.positions, mesh.indices, pocketTris[0], 28, undefined, undefined, undefined, 2);
    expect(step2.length).toBe(Math.floor(mesh.indices.length / 3));
  });

  it('stops flood fill at already-painted slot boundaries', () => {
    const { mesh, outerTris } = makeInsetPocketMesh();
    const slots = new Uint16Array(Math.floor(mesh.indices.length / 3));
    // Paint two opposite strips of the outer frame with slot 1, leaving two islands of slot 0.
    slots[outerTris[0]] = 1;
    slots[outerTris[1]] = 1;
    slots[outerTris[4]] = 1;
    slots[outerTris[5]] = 1;

    const sideFill = floodFillTriangles(mesh.positions, mesh.indices, outerTris[2], 28, slots);
    expect(sideFill.sort((a, b) => a - b)).toEqual([outerTris[2], outerTris[3]].sort((a, b) => a - b));
  });

  it('draws continuous fine strokes on large flat faces in Draw mode and supports whole-triangle mode', () => {
    // 100 x 100 mm flat plate made of only 2 huge triangles.
    const mesh: PrintMesh = {
      bodyId: 'plate-top',
      positions: new Float32Array([
        0, 0, 0,
        100, 0, 0,
        100, 100, 0,
        0, 100, 0,
      ]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    };

    // Draw mode (default): subdivides down to fine sub-millimeter triangles along the line.
    const lineDabs = [
      { point: [20, 20, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] },
      { point: [22, 20, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] },
      { point: [24, 20, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] },
    ];
    const result = applyBrushDabsToMesh(mesh, undefined, lineDabs, 2, 1);

    expect(result.changed).toBe(true);
    expect(result.subdivided).toBe(true);
    const triCount = result.paintSlots.length;
    expect(triCount).toBeGreaterThan(40);
    let painted = 0;
    for (let i = 0; i < triCount; i += 1) {
      if (result.paintSlots[i] === 1) painted += 1;
    }
    expect(painted).toBeGreaterThan(0);
    expect(painted).toBeLessThan(triCount * 0.5);

    // Optional Triangles mode paints only the facet(s) hit without subdividing.
    const triResult = applyBrushDabsToMesh(
      mesh,
      undefined,
      [{ point: [70, 20, 0], normal: [0, 0, 1] }],
      2,
      1,
      { subdivide: false },
    );
    expect(triResult.subdivided).toBe(false);
    expect(triResult.paintSlots.length).toBe(2);
    expect(Array.from(triResult.paintSlots)).toEqual([1, 0]);
  });

  it('round-trips run-length encoded paint slots cleanly', () => {
    const slots = new Uint16Array([0, 0, 1, 1, 1, 2, 0, 3, 3]);
    const runs = encodePaintRuns(slots);
    expect(runs).toEqual([
      [0, 2],
      [1, 3],
      [2, 1],
      [0, 1],
      [3, 2],
    ]);
    expect(Array.from(decodePaintRuns(runs!))).toEqual(Array.from(slots));
    expect(encodePaintRuns(new Uint16Array([0, 0, 0]))).toBeUndefined();
  });

  it('finds all disconnected faces on the same plane at -0.01 mm without leaking onto top surface, and locks drag-on-plane', () => {
    // Two separate inset pockets at z = 9.99 separated by a z = 10.00 top bridge.
    const positions: number[] = [];
    const indices: number[] = [];
    const pushTri = (a: [number, number, number], b: [number, number, number], c: [number, number, number]) => {
      const base = positions.length / 3;
      positions.push(...a, ...b, ...c);
      indices.push(base, base + 1, base + 2);
      return Math.floor(indices.length / 3) - 1;
    };
    const pushQuad = (
      p0: [number, number, number],
      p1: [number, number, number],
      p2: [number, number, number],
      p3: [number, number, number],
    ) => [pushTri(p0, p1, p2), pushTri(p0, p2, p3)];

    const pocketATris = pushQuad([1, 2, 9.99], [4, 2, 9.99], [4, 8, 9.99], [1, 8, 9.99]);
    const pocketBTris = pushQuad([6, 2, 9.99], [9, 2, 9.99], [9, 8, 9.99], [6, 8, 9.99]);
    const outerTopTris = pushQuad([0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]);

    const mesh: PrintMesh = {
      bodyId: 'two-pockets',
      positions: new Float32Array(positions),
      indices: new Uint32Array(indices),
    };

    const allOnPlane = findSamePlaneTriangles(mesh.positions, mesh.indices, pocketATris[0]);
    expect(allOnPlane.sort((a, b) => a - b)).toEqual(
      [...pocketATris, ...pocketBTris].sort((a, b) => a - b),
    );
    for (const topTri of outerTopTris) {
      expect(allOnPlane).not.toContain(topTri);
    }

    // Drag on plane: lock onto pocketA's plane, sweep touches pocketB (succeeds) and outerTop (rejected).
    const plane = trianglePlaneSpec(mesh.positions, mesh.indices, pocketATris[0])!;
    expect(plane).not.toBeNull();
    expect(floodFillTrianglesOnPlane(mesh.positions, mesh.indices, pocketBTris[0], plane)).toEqual(
      pocketBTris,
    );
    expect(floodFillTrianglesOnPlane(mesh.positions, mesh.indices, outerTopTris[0], plane)).toEqual([]);
  });
});
