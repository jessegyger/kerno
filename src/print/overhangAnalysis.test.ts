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
});
