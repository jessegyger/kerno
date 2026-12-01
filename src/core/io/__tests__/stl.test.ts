import { describe, expect, it } from 'vitest';
import type { TessellatedSolid } from '../../../kernel/adapter';
import { exportSolidsToBinaryStl } from '../stl';

describe('exportSolidsToBinaryStl', () => {
  it('writes a valid binary STL header, triangle count, normals, and vertices', () => {
    const solid = {
      bodyId: 'body_1',
      faces: [
        {
          faceName: 'f1',
          positions: new Float32Array([
            0, 0, 0,
            10, 0, 0,
            0, 10, 0,
            10, 10, 0,
          ]),
          indices: new Uint32Array([0, 1, 2, 1, 3, 2]),
        },
      ],
      edges: [],
    } as unknown as TessellatedSolid;

    const stl = exportSolidsToBinaryStl([solid]);
    expect(stl.byteLength).toBe(84 + 2 * 50);

    const header = new TextDecoder().decode(stl.slice(0, 16));
    expect(header).toBe('Kerno Binary STL');

    const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    expect(view.getUint32(80, true)).toBe(2);

    // First triangle normal should be +Z (0, 0, 1)
    expect(view.getFloat32(84, true)).toBeCloseTo(0);
    expect(view.getFloat32(88, true)).toBeCloseTo(0);
    expect(view.getFloat32(92, true)).toBeCloseTo(1);
    // First vertex (0, 0, 0), second vertex (10, 0, 0)
    expect(view.getFloat32(96, true)).toBeCloseTo(0);
    expect(view.getFloat32(108, true)).toBeCloseTo(10);
  });
});
