import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from './adapter';

/**
 * Compute bounding box of a TessellatedSolid from all face vertex positions.
 */
function meshBbox(solid: { faces: { positions: Float32Array }[] }) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const f of solid.faces) {
    const p = f.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 1] > maxY) maxY = p[i + 1];
      if (p[i + 2] < minZ) minZ = p[i + 2];
      if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

describe('slanted face push/pull (K-arm diagonal walls)', () => {
  it('extends 45° slanted K-arm walls along their planes without moving the rest of the body', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // K-shaped 2D profile on XY plane, extruded 20 mm along +Z:
    // - Left vertical stem: x in [0, 25], y in [0, 100]
    // - Upper-right 45° arm: left wall from (25, 55) to (70, 100), top face y=100 x in [70, 95],
    //   right wall from (95, 100) to (45, 50)
    // - Lower-right 45° leg: from (45, 50) to (95, 0), bottom y=0 x in [70, 95],
    //   inner wall from (70, 0) to (25, 45)
    const kProfile: [number, number][] = [
      [0, 0],
      [25, 0],
      [25, 45],
      [70, 0],
      [95, 0],
      [45, 50],
      [95, 100],
      [70, 100],
      [25, 55],
      [25, 100],
      [0, 100],
    ];

    const base = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: kProfile, holes: [] }],
      { start: 0, end: 20, both: false },
    );
    const baseTable = adapter.index(base);
    const baseTess = adapter.tessellateSolid('body_k', base, baseTable);
    const baseVol = adapter.volume(base);

    // Find the top face of the upper-right K arm: planar, normal ≈ (0, 1, 0), centroid x > 60, y ≈ 100
    const armTopFace = baseTess.faces.find((f) => {
      const n = f.normals;
      const p = f.positions;
      if (p.length < 9) return false;
      let cx = 0;
      let cy = 0;
      let count = 0;
      for (let i = 0; i + 2 < p.length; i += 3) {
        cx += p[i];
        cy += p[i + 1];
        count += 1;
      }
      cx /= count;
      cy /= count;
      return n[1] > 0.99 && cy > 99 && cx > 60;
    });
    expect(armTopFace).toBeDefined();
    const faceName = armTopFace!.faceName ?? '';

    // 1. Committed face pull (+28 mm) via offsetNamedFace (same path as extrudeEval.ts)
    const pulled = adapter.offsetNamedFace(base, faceName, 28, [82.5, 100, 10]);
    const pulledTess = adapter.tessellateSolid('body_k', pulled.shape, pulled.nameTable);
    const pulledBb = meshBbox(pulledTess);
    const pulledVol = adapter.volume(pulled.shape);

    // Top of upper-right arm moves up by +28 mm (y: 100 -> 128) AND slides right along 45° (x: 95 -> 123)!
    expect(pulledBb.maxY).toBeCloseTo(128, 1);
    expect(pulledBb.maxX).toBeCloseTo(123, 1);
    // Nothing below or on the left stem moves!
    expect(pulledBb.minX).toBeCloseTo(0, 1);
    expect(pulledBb.minY).toBeCloseTo(0, 1);
    expect(pulledBb.minZ).toBeCloseTo(0, 1);
    expect(pulledBb.maxZ).toBeCloseTo(20, 1);
    // Exact volume gain: parallelogram of horizontal base 25, height 28, depth 20 = 14000 mm^3
    expect(pulledVol - baseVol).toBeCloseTo(25 * 28 * 20, 0);
    // Same face count (walls extended, no extra vertical step faces created)
    expect(pulledTess.faces.length).toBe(baseTess.faces.length);

    // 2. Live drag preview (+28 mm) via previewFacePull matches committed result
    const previewTess = adapter.previewFacePull('body_k', base, faceName, 28, [82.5, 100, 10], 'join');
    const previewBb = meshBbox(previewTess);
    expect(previewBb.maxY).toBeCloseTo(128, 1);
    expect(previewBb.maxX).toBeCloseTo(123, 1);
    expect(previewBb.minX).toBeCloseTo(0, 1);
    expect(previewBb.minY).toBeCloseTo(0, 1);
    expect(previewTess.faces.length).toBe(baseTess.faces.length);

    // 3. Negative push (-10 mm) shrinks the arm cleanly along the 45° walls
    const pushed = adapter.offsetNamedFace(base, faceName, -10, [82.5, 100, 10]);
    const pushedVol = adapter.volume(pushed.shape);
    expect(baseVol - pushedVol).toBeCloseTo(25 * 10 * 20, 0);
    expect(baseTable.unnamedFaces.length).toBeGreaterThan(0);
  });
});
