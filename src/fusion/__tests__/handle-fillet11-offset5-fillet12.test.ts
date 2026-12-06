import { beforeAll, describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../../kernel/adapter';

describe('Cat Litter Scoop Steps 55-59 chain (Split5 -> Fillet11 -> OffsetFaces5 -> Fillet12)', () => {
  const adapter = new SMLibKernelAdapter();

  beforeAll(async () => {
    await adapter.init();
  });

  it('runs Fillet11 -> OffsetFaces5 -> Fillet12 cleanly in sequence', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const smlib = (adapter as any).smlib;
    let bracket = smlib.Box(40, 2, 20).moved(smlib.Pos(0, 62, 20));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const cornerEdges = [...bracket.edges()].filter((e: any) => {
      const m = e.center();
      return Math.abs(Math.abs(m.x) - 20) < 0.1 && Math.abs(m.y - 62) < 0.1;
    });
    bracket = bracket.fillet(cornerEdges, 3);

    const angleDeg = (Math.atan2(0.371573, 0.928404) * 180) / Math.PI;
    let handle = smlib.Box(20, 120, 18);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hCornerEdges = [...handle.edges()].filter((e: any) => {
      const m = e.center();
      return Math.abs(Math.abs(m.x) - 10) < 0.1 && Math.abs(m.y) < 0.1;
    });
    handle = handle.fillet(hCornerEdges, 3);
    handle = handle.moved(smlib.Pos(0, 50, 0)).rotate(smlib.Axis.X, angleDeg).moved(smlib.Pos(0, 63, 20));
    handle = handle.cut(smlib.Box(60, 100, 100).moved(smlib.Pos(0, 13, 20)));

    const cutter = smlib
      .Box(60, 60, 20)
      .moved(smlib.Pos(0, 0, -10))
      .rotate(smlib.Axis.X, angleDeg)
      .moved(smlib.Pos(0, 63, 10.305943));
    const afterSplit5 = bracket.fuse(handle).cut(cutter);

    // Step 57: Fillet11
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const f11Edges = [...afterSplit5.edges()].filter((e: any) => {
      const m = e.center();
      return Math.abs(m.y - 63) < 0.1 && e.convexity === 'concave';
    });
    expect(f11Edges.length).toBe(7);
    const after57 = afterSplit5.fillet(f11Edges, 3);
    expect(after57.isValid()).toBe(true);

    // Step 58: OffsetFaces5 (+0.5 mm on bottom Z=10 face)
    const after58 = adapter.offsetNamedFace(after57, '', 0.5, [0, 61.618, 10]);
    const bb58 = after58.part.bbox();
    console.log('after58 minZ:', bb58.min.z, 'vol:', after57.volume.toFixed(2), '->', after58.part.volume.toFixed(2));
    expect(bb58.min.z).toBeCloseTo(9.5055, 2);

    // Step 59: Fillet12 (R=3 on (±20, 62, 9.905715))
    const targets = [new smlib.Vector(20, 62, 9.905715), new smlib.Vector(-20, 62, 9.905715)];
    const picked = targets.map((t) => {
      let best = [...after58.part.edges()][0];
      let bestD = Infinity;
      for (const e of after58.part.edges()) {
        const d = e.center().sub(t).length;
        if (d < bestD) { bestD = d; best = e; }
      }
      console.log('picked edge:', { dist: +bestD.toFixed(4), len: +best.length.toFixed(4), geom: best.geomType, conv: best.convexity });
      return best;
    });
    const after59 = after58.part.fillet(picked, 3);
    expect(after59.isValid()).toBe(true);
    expect(after58.part.volume - after59.volume).toBeCloseTo(8.3215, 2);
  });
});
