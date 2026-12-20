import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../adapter';

describe('radial sector cut on shelled cylinder', () => {
  it('cuts a sector between two radial lines and projected face arcs with zero slivers', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const rOut = 48.499625;
    const thickness = 14.7354;
    const h = 67.5593;
    const frame = {
      origin: [0, 0, 0] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    const rIn = rOut - thickness;
    const tube = adapter.extrudeProfiles(
      frame,
      [{
        uv: Array.from({ length: 48 }, (_, i) => [
          Math.cos((i / 48) * Math.PI * 2) * rOut,
          Math.sin((i / 48) * Math.PI * 2) * rOut,
        ] as [number, number]),
        holes: [Array.from({ length: 48 }, (_, i) => [
          Math.cos((i / 48) * Math.PI * 2) * rIn,
          Math.sin((i / 48) * Math.PI * 2) * rIn,
        ] as [number, number])],
      }],
      { start: 0, end: h, both: false },
    );

    // Sample a sector with coarse uneven polygon chords (mimicking SMLib's Float32 face outline)
    // cut by two arbitrary-angle radial lines that land mid-chord on both arcs.
    const a0 = -2.12291;
    const a1 = -0.90638;
    const sampleClippedArc = (r: number, nSides: number): [number, number][] => {
      const poly = Array.from({ length: nSides }, (_, i) => {
        const a = (i / nSides) * Math.PI * 2;
        return [Math.fround(Math.cos(a) * r), Math.fround(Math.sin(a) * r)] as [number, number];
      });
      const intersect = (ang: number): [number, number] => {
        const dx = Math.cos(ang);
        const dy = Math.sin(ang);
        for (let i = 0; i < nSides; i += 1) {
          const p = poly[i]!;
          const q = poly[(i + 1) % nSides]!;
          const ex = q[0] - p[0];
          const ey = q[1] - p[1];
          const det = dx * -ey + dy * ex;
          if (Math.abs(det) < 1e-10) continue;
          const t = (p[0] * -ey + p[1] * ex) / det;
          const s = (dx * p[1] - dy * p[0]) / det;
          if (t > 0 && s >= -1e-6 && s <= 1 + 1e-6) return [dx * t, dy * t];
        }
        return [dx * r, dy * r];
      };
      const normA = (a: number) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const span = normA(a1 - a0);
      const mid: { d: number; pt: [number, number] }[] = [];
      for (let i = 0; i < nSides; i += 1) {
        const d = normA((i / nSides) * Math.PI * 2 - a0);
        if (d > 1e-4 && d < span - 1e-4) mid.push({ d, pt: poly[i]! });
      }
      mid.sort((a, b) => a.d - b.d);
      return [intersect(a0), ...mid.map((m) => m.pt), intersect(a1)];
    };

    const outerArc = sampleClippedArc(rOut, 31);
    const innerArc = [...sampleClippedArc(rIn, 27)].reverse();
    const sectorUv: [number, number][] = [...outerArc, ...innerArc];
    const edgeIds = [
      ...outerArc.slice(0, -1).map((_, i) => `face:sk2:1:${i}`),
      'ln_r2',
      ...innerArc.slice(0, -1).map((_, i) => `face:sk2:0:${i}`),
      'ln_r1',
    ];
    const topFrame = {
      origin: [0, 0, h] as [number, number, number],
      x: [1, 0, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
    };
    const prepped = adapter.prepareCutExtrusion(
      tube,
      topFrame,
      [{ uv: sectorUv, edgeIds }],
      { start: -45.9293, end: 0, both: false },
    );
    const cutter = adapter.extrudeProfiles(prepped.frame, prepped.profiles, prepped.range);
    const result = adapter.cutFlush(tube, cutter);
    const tess = adapter.tessellateSolid('body_1', result, adapter.index(result));

    // Exact hollow-cylinder sector notch:
    // top rim, bottom rim, outer cyl, inner cyl, notch floor, 2 radial walls = 7 faces.
    expect(tess.faces.length).toBe(7);
    expect(tess.faces.filter((f) => f.geomType === 'cylinder')).toHaveLength(2);
    expect(tess.faces.filter((f) => f.geomType === 'plane')).toHaveLength(5);
  });
});
