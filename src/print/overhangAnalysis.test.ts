import { describe, expect, it } from 'vitest';
import { computeIntroducedOverhangWarning, computeOverhangOverlay } from './overhangAnalysis';
import type { DocumentModel } from '../core/document/types';

function makeOverhangQuad(z: number, normal?: [number, number, number]) {
  // Downward-facing 10x10 mm horizontal ceiling at height z (CW from +Z -> normal -Z).
  const positions = new Float32Array([
    0, 0, z,
    0, 10, z,
    10, 10, z,
    10, 0, z,
  ]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  const normals = normal
    ? new Float32Array([
        ...normal,
        ...normal,
        ...normal,
        ...normal,
      ])
    : undefined;
  return { positions, normals, indices };
}

function makeFloorQuad(z: number) {
  return {
    positions: new Float32Array([
      0, 0, z,
      10, 0, z,
      10, 10, z,
      0, 10, z,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
}

describe('computeOverhangOverlay', () => {
  const doc: Pick<DocumentModel, 'bodies' | 'printProfiles'> = {
    bodies: {
      bodyA: { id: 'bodyA', name: 'A', color: '#cccccc', visible: true, opacity: 1 },
      bodyB: { id: 'bodyB', name: 'B', color: '#cccccc', visible: true, opacity: 1 },
    },
    printProfiles: [],
  };

  it('splits overhang buffers per bodyId so Move/Scale/Align can transform each body independently', () => {
    const res = computeOverhangOverlay(
      [
        { bodyId: 'bodyA', faces: [makeFloorQuad(0), makeOverhangQuad(10)] },
        { bodyId: 'bodyB', faces: [makeFloorQuad(0), makeOverhangQuad(20)] },
      ],
      doc,
      45,
    );
    expect(res.byBody).toHaveLength(2);
    expect(res.byBody[0]!.bodyId).toBe('bodyA');
    expect(res.byBody[1]!.bodyId).toBe('bodyB');
    expect(res.byBody[0]!.positions.length).toBe(18); // 2 triangles * 3 verts * 3 coords
    expect(res.byBody[1]!.positions.length).toBe(18);
    expect(res.positions.length).toBe(36);
  });

  it('falls back to geometric face angle when a vertex normal is degenerate zero', () => {
    const quad = makeOverhangQuad(10, [0, 0, -1]);
    // Zero out vertex 0 normal to simulate a degenerate crease vertex from tessellation.
    quad.normals![0] = 0;
    quad.normals![1] = 0;
    quad.normals![2] = 0;

    const res = computeOverhangOverlay(
      [{ bodyId: 'bodyA', faces: [makeFloorQuad(0), quad] }],
      doc,
      45,
    );
    // Both full triangles (6 vertices = 18 floats) must be preserved without clipping a hole.
    expect(res.positions.length).toBe(18);
    expect(res.stats.criticalAreaMm2).toBeCloseTo(100, 3);
  });

  it('produces identical front and back overhang normals on diagonally-split straight extruded quads', () => {
    // Two adjacent straight strips extruded along Y from -20 to +20 (like a fillet or teardrop roof):
    // Strip 1 has slope 48° overhang, Strip 2 has slope 55° overhang, both split diagonally.
    const rad48 = (48 * Math.PI) / 180;
    const rad55 = (55 * Math.PI) / 180;
    // Cross-section points in XZ (normal pointing downward-inward: (-cos, 0, -sin))
    const p0: [number, number] = [0, 10];
    const p1: [number, number] = [10 * Math.sin(rad48), 10 + 10 * Math.cos(rad48)];
    const p2: [number, number] = [p1[0] + 10 * Math.sin(rad55), p1[1] + 10 * Math.cos(rad55)];
    const positions = new Float32Array([
      // Front (y = -20): verts 0, 1, 2
      p0[0], -20, p0[1],
      p1[0], -20, p1[1],
      p2[0], -20, p2[1],
      // Back (y = +20): verts 3, 4, 5
      p0[0], 20, p0[1],
      p1[0], 20, p1[1],
      p2[0], 20, p2[1],
    ]);
    // Asymmetric diagonal split: vert 1 touches 3 tris, vert 4 touches 3 tris, vert 0 touches 2, vert 3 touches 1!
    const indices = new Uint32Array([
      0, 3, 1,
      1, 3, 4,
      1, 4, 2,
      2, 4, 5,
    ]);
    const res = computeOverhangOverlay(
      [{ bodyId: 'bodyA', faces: [makeFloorQuad(0), { positions, indices }] }],
      doc,
      45,
    );
    const body = res.byBody[0]!;
    // Compare normal at front shared vertex (1: y=-20) vs back shared vertex (4: y=+20)
    const findNormalAt = (x: number, y: number) => {
      for (let i = 0; i + 2 < body.positions.length; i += 3) {
        if (Math.abs(body.positions[i]! - x) < 1e-4 && Math.abs(body.positions[i + 1]! - y) < 1e-4) {
          return [body.normals[i]!, body.normals[i + 1]!, body.normals[i + 2]!] as const;
        }
      }
      return null;
    };
    const nFront = findNormalAt(p1[0], -20)!;
    const nBack = findNormalAt(p1[0], 20)!;
    expect(nFront).not.toBeNull();
    expect(nBack).not.toBeNull();
    expect(nFront[0]).toBeCloseTo(nBack[0], 5);
    expect(nFront[1]).toBeCloseTo(nBack[1], 5);
    expect(nFront[2]).toBeCloseTo(nBack[2], 5);
  });
});

function makeHorizontalHoleCylinder(
  cx: number,
  cy: number,
  z0: number,
  z1: number,
  radius: number,
  segments: number,
) {
  // Inner cylindrical hole wall along Z (normals point INWARD toward cylinder axis, so top arch
  // points downward along -Y / -Z depending on Print Up).
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segments; i += 1) {
    const a = (i / segments) * Math.PI * 2;
    const x = cx + Math.cos(a) * radius;
    const y = cy + Math.sin(a) * radius;
    positions.push(x, y, z0, x, y, z1);
  }
  for (let i = 0; i < segments; i += 1) {
    const a0 = i * 2;
    const a1 = a0 + 1;
    const b0 = a0 + 2;
    const b1 = a0 + 3;
    // Winding for inward-facing hole wall: normal points toward (cx, cy).
    indices.push(a0, a1, b1, a0, b1, b0);
  }
  return {
    geomType: 'cylinder',
    cylinder: { origin: [cx, cy, z0] as const, axis: [0, 0, 1] as const, radius },
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
  };
}

function makePlaneQuad(
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
) {
  return {
    geomType: 'plane',
    positions: new Float32Array([...p0, ...p1, ...p2, ...p3]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  };
}

describe('computeIntroducedOverhangWarning', () => {
  const docWithPrintUpY: Pick<DocumentModel, 'bodies' | 'printProfiles'> = {
    bodies: {
      bodyA: {
        id: 'bodyA',
        name: 'Body1',
        color: '#cccccc',
        visible: true,
        opacity: 1,
        printOrientation: {
          bottomNormal: [0, -1, 0],
          bottomPoint: [0, 0, 0],
        },
      },
    },
    printProfiles: [],
  };

  it('ignores pre-existing horizontal hole overhang when pulling a vertical side wall', () => {
    // Print Up is +Y (bottom sits at y = 0). Pre-existing horizontal hole runs along Z.
    const bottomBefore = makePlaneQuad([0, 0, 0], [50, 0, 0], [50, 0, 40], [0, 0, 40]); // normal -Y (on bed)
    const rightBefore = makePlaneQuad([50, 0, 0], [50, 40, 0], [50, 40, 40], [50, 0, 40]); // normal +X (vertical)
    const holeFine = makeHorizontalHoleCylinder(25, 20, 0, 40, 10, 48);

    // After pulling the +X side wall outward by +10 mm (even with coarser drag tessellation on the hole):
    const bottomAfter = makePlaneQuad([0, 0, 0], [60, 0, 0], [60, 0, 40], [0, 0, 40]);
    const rightAfter = makePlaneQuad([60, 0, 0], [60, 40, 0], [60, 40, 40], [60, 0, 40]);
    const holeCoarse = makeHorizontalHoleCylinder(25, 20, 0, 40, 10, 20);

    const warn = computeIntroducedOverhangWarning(
      [{ bodyId: 'bodyA', faces: [bottomAfter, rightAfter, holeCoarse] }],
      [{ bodyId: 'bodyA', faces: [bottomBefore, rightBefore, holeFine] }],
      docWithPrintUpY,
      48,
    );
    expect(warn).toBeNull();
  });

  it('warns when extending a floating overhang ledge even if a pre-existing hole is present', () => {
    const bottom = makePlaneQuad([0, 0, 0], [50, 0, 0], [50, 0, 40], [0, 0, 40]);
    const hole = makeHorizontalHoleCylinder(25, 20, 0, 40, 10, 32);
    // Floating ledge underside at y = 25 (normal -Y, 90° overhang): grows from x=50..55 to x=50..65.
    const ledgeBefore = makePlaneQuad([50, 25, 0], [55, 25, 0], [55, 25, 40], [50, 25, 40]);
    const ledgeAfter = makePlaneQuad([50, 25, 0], [65, 25, 0], [65, 25, 40], [50, 25, 40]);

    const warn = computeIntroducedOverhangWarning(
      [{ bodyId: 'bodyA', faces: [bottom, hole, ledgeAfter] }],
      [{ bodyId: 'bodyA', faces: [bottom, hole, ledgeBefore] }],
      docWithPrintUpY,
      48,
    );
    expect(warn).not.toBeNull();
    expect(warn!.maxDeg).toBe(90);
    expect(warn!.limitDeg).toBe(48);
  });

  it('reports only the new chamfer overhang angle rather than an unrelated pre-existing hole', () => {
    const bottom = makePlaneQuad([0, 0, 0], [50, 0, 0], [50, 0, 40], [0, 0, 40]);
    const hole = makeHorizontalHoleCylinder(25, 20, 0, 40, 10, 32); // ~87° overhang
    // New 60° overhanging chamfer face (normal pointing (+cos 60°, -sin 60°, 0) = (+0.5, -0.866, 0)):
    // Edge from (50, 4, 0) to (56.928, 8, 0) extruded along Z=0..40 -> dy/dx = 4 / 6.928 = tan(30°),
    // outward normal is (sin 30°, -cos 30°, 0) = (0.5, -0.866, 0) -> 60° overhang from vertical!
    const chamfer60 = makePlaneQuad(
      [50, 4, 0],
      [56.928, 8, 0],
      [56.928, 8, 40],
      [50, 4, 40],
    );

    const warn = computeIntroducedOverhangWarning(
      [{ bodyId: 'bodyA', faces: [bottom, hole, chamfer60] }],
      [{ bodyId: 'bodyA', faces: [bottom, hole] }],
      docWithPrintUpY,
      48,
    );
    expect(warn).not.toBeNull();
    expect(warn!.maxDeg).toBe(60);
    expect(warn!.limitDeg).toBe(48);
  });

  it('does not warn when a pre-existing overhanging cylinder is only trimmed shorter', () => {
    const bottom = makePlaneQuad([0, 0, 0], [50, 0, 0], [50, 0, 40], [0, 0, 40]);
    const holeBefore = makeHorizontalHoleCylinder(25, 20, 0, 40, 10, 36);
    const holeTrimmed = makeHorizontalHoleCylinder(25, 20, 2, 38, 10, 24);

    const warn = computeIntroducedOverhangWarning(
      [{ bodyId: 'bodyA', faces: [bottom, holeTrimmed] }],
      [{ bodyId: 'bodyA', faces: [bottom, holeBefore] }],
      docWithPrintUpY,
      48,
    );
    expect(warn).toBeNull();
  });
});
