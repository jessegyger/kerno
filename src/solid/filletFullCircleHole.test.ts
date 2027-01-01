import { beforeAll, describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../kernel/adapter';

function meshVolume(faces: readonly { positions: Float32Array; indices: Uint32Array }[]): number {
  let vol = 0;
  for (const face of faces) {
    const p = face.positions;
    const idx = face.indices;
    for (let i = 0; i < idx.length; i += 3) {
      const i0 = idx[i]! * 3;
      const i1 = idx[i + 1]! * 3;
      const i2 = idx[i + 2]! * 3;
      vol +=
        (p[i0]! * (p[i1 + 1]! * p[i2 + 2]! - p[i1 + 2]! * p[i2 + 1]!) +
          p[i0 + 1]! * (p[i1 + 2]! * p[i2]! - p[i1]! * p[i2 + 2]!) +
          p[i0 + 2]! * (p[i1]! * p[i2 + 1]! - p[i1 + 1]! * p[i2]!)) /
        6;
    }
  }
  return vol;
}

describe('full-circle convex hole fillet rolling into outer box rounds', () => {
  let adapter: SMLibKernelAdapter;

  beforeAll(async () => {
    adapter = new SMLibKernelAdapter();
    await adapter.init();
  });

  it('fillets a through-hole rim cleanly across radii that roll past the flat face into outer fillets without V-notch corruption', () => {
    // 68.65 x 52.5 x 71.84 rounded box (R=15.64 on all 12 edges) with a R=10.54 through-hole along Y.
    const base = adapter.createBox('box_1', 68.65, 52.5, 71.84);
    const allEdges = [...base.nameTable.edges.values()].map((e) => e.name);
    const rounded = adapter.filletNamedEdges(base.shape, 15.64, allEdges, 'f_outer');
    const cyl = adapter.createCylinder('cyl_1', [0, -40, 0], [0, 1, 0], 10.54, 80);
    const holed = adapter.cut(rounded.shape, cyl.shape);
    const holedTable = adapter.index(holed);
    const holeEdge = [...holedTable.edges.values()].find(
      (e) =>
        e.signature.geomType === 'circle' &&
        e.signature.centroid[1] > 20 &&
        e.signature.size > 50,
    );
    expect(holeEdge).toBeDefined();

    const baseVol = adapter.volume(holed);
    let prevVol = baseVol;

    for (const r of [7, 8, 10, 13.2, 16, 19.5]) {
      const res = adapter.filletNamedEdges(holed, r, [holeEdge!.name], `f_hole_${r}`);
      const vol = adapter.volume(res.shape);
      const tess = adapter.tessellateSolid('b1', res.shape, res.nameTable);
      const mVol = meshVolume(tess.faces);
      // Volume must decrease monotonically with radius, and tessellated mesh volume must closely
      // match exact B-Rep volume (catching dropped/corrupted cylinder wall faces).
      expect(vol).toBeLessThan(prevVol - 100);
      expect(Math.abs(mVol - vol) / vol).toBeLessThan(0.01);
      prevVol = vol;
    }
  }, 60000);
});
