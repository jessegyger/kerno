import { describe, expect, it } from 'vitest';
import { computeOverhangOverlay } from './overhangAnalysis';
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
