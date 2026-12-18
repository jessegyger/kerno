import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter, type TessellatedSolid } from '../adapter';
import { detectConcentricWallPairs } from '../../solid/filletGizmo';
import { topoEdgeRef } from '../../solid/fillet';

async function buildShelledBox(sizeMm = 60, heightMm = 40, wallMm = 3) {
  const adapter = new SMLibKernelAdapter();
  await adapter.init();
  const box = adapter.createBox('box1', sizeMm, sizeMm, heightMm);
  const topFace = [...box.part.faces()].find((f) => f.center().z > heightMm / 2 - 0.1)!;
  const shelled = adapter.shellSolid(box.shape, wallMm, [topFace.name!], 'shell1');
  const tess = adapter.tessellateSolid('body_shell', shelled.shape, shelled.nameTable);
  return { adapter, shape: shelled.shape, tess };
}

function verticalCornerEdgeNames(tess: TessellatedSolid, sizeMm = 60) {
  const outers: string[] = [];
  const inners: string[] = [];
  const halfDiagThreshold = (sizeMm / 2) * Math.SQRT2 - 1.5;
  for (const wire of tess.edges) {
    if (wire.isSeam || wire.points.length < 6) continue;
    const n = wire.points.length;
    const x0 = wire.points[0]!;
    const y0 = wire.points[1]!;
    const z0 = wire.points[2]!;
    const x1 = wire.points[n - 3]!;
    const y1 = wire.points[n - 2]!;
    const z1 = wire.points[n - 1]!;
    const dz = Math.abs(z1 - z0);
    const dxy = Math.hypot(x1 - x0, y1 - y0);
    if (dz < 10 || dxy > 0.1) continue;
    const r = Math.hypot(x0, y0);
    if (r > halfDiagThreshold) outers.push(wire.edgeName);
    else inners.push(wire.edgeName);
  }
  return { outers, inners };
}

function makeEdgeRefs(bodyId: string, names: string[], tess: TessellatedSolid) {
  return names.map((name) => topoEdgeRef(bodyId, name, tess.nameTable.edges.get(name)!.signature));
}

describe('Uniform-wall concentric fillets, thin-wall ordering & G2/G3 handling', () => {
  it('detects outer/inner wall pairs accurately and never false-pairs mismatched corners', async () => {
    const { tess } = await buildShelledBox(60, 40, 3);
    const { outers, inners } = verticalCornerEdgeNames(tess, 60);
    expect(outers).toHaveLength(4);
    expect(inners).toHaveLength(4);

    // All 4 outer + 4 inner vertical corners in scrambled order
    const scrambled = [inners[2]!, outers[0]!, inners[0]!, outers[3]!, outers[1]!, inners[3]!, outers[2]!, inners[1]!];
    const allInfo = detectConcentricWallPairs(makeEdgeRefs('body_shell', scrambled, tess), [tess]);
    expect(allInfo.pairCount).toBe(4);
    expect(allInfo.wallThicknessMm).toBeCloseTo(3.0, 2);

    // Only outer corners selected -> 0 pairs
    const outerOnly = detectConcentricWallPairs(makeEdgeRefs('body_shell', outers, tess), [tess]);
    expect(outerOnly.pairCount).toBe(0);

    // One outer corner (+30, +30) + one inner corner from the OPPOSITE side (-27, -27) -> 0 pairs
    const outerPosPos = outers.find((name) => {
      const w = tess.edges.find((e) => e.edgeName === name)!;
      return w.points[0]! > 20 && w.points[1]! > 20;
    })!;
    const innerNegNeg = inners.find((name) => {
      const w = tess.edges.find((e) => e.edgeName === name)!;
      return w.points[0]! < -20 && w.points[1]! < -20;
    })!;
    const mismatched = detectConcentricWallPairs(makeEdgeRefs('body_shell', [outerPosPos, innerNegNeg], tess), [tess]);
    expect(mismatched.pairCount).toBe(0);

    // Matching single corner (+30,+30) + (+27,+27) -> 1 pair with 3mm wall
    const innerPosPos = inners.find((name) => {
      const w = tess.edges.find((e) => e.edgeName === name)!;
      return w.points[0]! > 20 && w.points[1]! > 20;
    })!;
    const single = detectConcentricWallPairs(makeEdgeRefs('body_shell', [outerPosPos, innerPosPos], tess), [tess]);
    expect(single.pairCount).toBe(1);
    expect(single.wallThicknessMm).toBeCloseTo(3.0, 2);
  });

  it('applies exact concentric radii across all 4 corners in scrambled order for both Outer and Inner reference', async () => {
    const { adapter, shape, tess } = await buildShelledBox(60, 40, 3);
    const { outers, inners } = verticalCornerEdgeNames(tess, 60);
    const scrambled = [inners[2]!, outers[0]!, inners[0]!, outers[3]!, outers[1]!, inners[3]!, outers[2]!, inners[1]!];

    // 1. Reference = Outer (R = 10 -> Outer = 10, Inner = 7 on all 4 corners)
    const outerRef = adapter.filletNamedEdges(shape, 10, scrambled, 'f_outer', {
      concentricWall: true,
      concentricWallRef: 'outer',
    });
    expect(outerRef.part.isValid({ strict: true })).toBe(true);
    expect(outerRef.part.faces()).toHaveLength(19);
    const outerCyls = outerRef.part
      .faces()
      .filter((f) => f.geomType === 'cylinder')
      .map((f) => f.radius!)
      .sort((a, b) => a - b);
    expect(outerCyls).toHaveLength(8);
    for (let i = 0; i < 4; i += 1) expect(outerCyls[i]).toBeCloseTo(7.0, 2);
    for (let i = 4; i < 8; i += 1) expect(outerCyls[i]).toBeCloseTo(10.0, 2);

    // 2. Reference = Inner (Swapped! R = 10 -> Inner = 10, Outer = 13 on all 4 corners)
    const innerRef = adapter.filletNamedEdges(shape, 10, scrambled, 'f_inner', {
      concentricWall: true,
      concentricWallRef: 'inner',
    });
    expect(innerRef.part.isValid({ strict: true })).toBe(true);
    expect(innerRef.part.faces()).toHaveLength(19);
    const innerCyls = innerRef.part
      .faces()
      .filter((f) => f.geomType === 'cylinder')
      .map((f) => f.radius!)
      .sort((a, b) => a - b);
    expect(innerCyls).toHaveLength(8);
    for (let i = 0; i < 4; i += 1) expect(innerCyls[i]).toBeCloseTo(10.0, 2);
    for (let i = 4; i < 8; i += 1) expect(innerCyls[i]).toBeCloseTo(13.0, 2);

    // 3. Outer R = 2 < wall thickness 3 -> Outer rounds cleanly at 2mm, Inner stays sharp (4 cylinders total)
    const smallOuter = adapter.filletNamedEdges(shape, 2, scrambled, 'f_small', {
      concentricWall: true,
      concentricWallRef: 'outer',
    });
    expect(smallOuter.part.isValid({ strict: true })).toBe(true);
    const smallCyls = smallOuter.part
      .faces()
      .filter((f) => f.geomType === 'cylinder')
      .map((f) => f.radius!);
    expect(smallCyls).toHaveLength(4);
    for (const r of smallCyls) expect(r).toBeCloseTo(2.0, 2);
  });

  it('eliminates detached square corner chunks on a 2mm shelled cube for both regular and Uniform fillets and unlocks large G2/G3 fillets', async () => {
    const { adapter, shape, tess } = await buildShelledBox(100, 50, 2);
    const { outers, inners } = verticalCornerEdgeNames(tess, 100);
    const all8 = [...outers, ...inners];
    expect(all8).toHaveLength(8);

    // Regular Circular R = 27 on 2mm shell (previously left 12 extra detached square corner faces -> 31 faces!)
    const regCirc = adapter.filletNamedEdges(shape, 27, all8, 'f_reg_27');
    expect(regCirc.part.isValid({ strict: true })).toBe(true);
    expect(regCirc.part.check()).toEqual([]);
    expect(regCirc.part.faces()).toHaveLength(19);

    // Uniform Circular R = 27 / 25 on 2mm shell -> clean 19 faces, zero square corner chunks
    const uniCirc = adapter.filletNamedEdges(shape, 27, all8, 'f_uni_27', {
      concentricWall: true,
      concentricWallRef: 'outer',
    });
    expect(uniCirc.part.isValid({ strict: true })).toBe(true);
    expect(uniCirc.part.check()).toEqual([]);
    expect(uniCirc.part.faces()).toHaveLength(19);

    // G2 at R = 25 (previously failed at R = 10 on simultaneous outer+inner pass!) -> clean 19 faces
    const uniG2 = adapter.filletNamedEdges(shape, 25, all8, 'f_g2_25', {
      continuity: 'G2',
      concentricWall: true,
      concentricWallRef: 'outer',
    });
    expect(uniG2.part.isValid({ strict: true })).toBe(true);
    expect(uniG2.part.faces()).toHaveLength(19);

    // G3 at R = 14 succeeds cleanly via inner-first + fullness fallback -> clean 19 faces
    const uniG3 = adapter.filletNamedEdges(shape, 14, all8, 'f_g3_14', {
      continuity: 'G3',
      concentricWall: true,
      concentricWallRef: 'outer',
    });
    expect(uniG3.part.isValid({ strict: true })).toBe(true);
    expect(uniG3.part.faces()).toHaveLength(19);

    // Large G3 (R = 35 mm) now succeeds cleanly via Forge G3 spline profile fallback
    const largeG3 = adapter.filletNamedEdges(shape, 35, all8, 'f_g3_35', { continuity: 'G3' });
    expect(largeG3.part.isValid()).toBe(true);

    // Mode-aware max radius search for G3 finds a valid G3 radius (or 0 = unbounded when Forge G3 carries past the cube)
    const maxG3 = adapter.findMaxFilletRadius(shape, all8, 1500, {
      continuity: 'G3',
      concentricWall: true,
      concentricWallRef: 'outer',
    });
    if (maxG3.maxRadiusMm > 0) expect(maxG3.maxRadiusMm).toBeGreaterThan(8);
    const probeR = maxG3.maxRadiusMm > 0 ? maxG3.maxRadiusMm * 0.98 : 14;
    const okG3 = adapter.filletNamedEdges(shape, probeR, all8, 'f_g3_max', {
      continuity: 'G3',
      concentricWall: true,
      concentricWallRef: 'outer',
    });
    expect(okG3.part.isValid()).toBe(true);

    // Tight bracketed max-radius search [loHintMm, hiHintMm] nails the exact Mitre limit on a 20mm cube (~5.78mm)
    const cube20 = adapter.createBox('cube20', 20, 20, 20);
    const all12 = [...cube20.nameTable.edges.keys()];
    const bracketed = adapter.findMaxFilletRadius(cube20.shape, all12, 1200, {
      cornerFlavor: 'mitre',
      loHintMm: 4,
      hiHintMm: 14,
    });
    expect(bracketed.maxRadiusMm).toBeGreaterThan(5.5);
    expect(bracketed.maxRadiusMm).toBeLessThan(6.2);
    const okBracket = adapter.filletNamedEdges(cube20.shape, bracketed.maxRadiusMm, all12, 'f_bracket_max', {
      cornerFlavor: 'mitre',
    });
    expect(okBracket.part.isValid()).toBe(true);
    expect(() =>
      adapter.filletNamedEdges(cube20.shape, bracketed.maxRadiusMm + 0.5, all12, 'f_bracket_over', {
        cornerFlavor: 'mitre',
      }),
    ).toThrow();
  });

  it('builds a seamless 360-degree revolved dome on a cylinder+tab 6-edge outer loop at large radii with zero petal slits', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    // Build via Kernos cylinder + rounded-end tab matching the 6-edge outer loop
    const smlib = await import('@classcad/smlibwasm');
    const cyl = smlib.Cylinder(60, 80, { align: ['center', 'center', 'min'] });
    const tab = smlib.Box(100, 70, 80, { align: ['min', 'center', 'min'] });
    const base = cyl.fuse(tab);
    const tabVerts = base.edges().filter((e) => Math.abs(e.start.z - e.end.z) > 70 && e.center().x > 99);
    const body = base.fillet(tabVerts, 15);
    const topEdges = body.edges().filter((e) => Math.abs(e.start.z - 80) < 0.1 && Math.abs(e.end.z - 80) < 0.1);
    expect(topEdges).toHaveLength(6);

    for (const r of [15, 30, 45, 55, 60]) {
      const res = body.fillet(topEdges, r);
      expect(res.isValid()).toBe(true);
      if (r >= 45) {
        // Previously 24 faces with petal slits & vertical radial cliff walls; 360° dome envelope yields <= 17 clean faces
        expect(res.faces().length).toBeLessThanOrEqual(17);
        // Zero vertical radial cliff planes inside the cylinder dome (x in [2, 46], z spanning > 20mm)
        const cliffPlanes = res.faces().filter((f) => {
          if (f.geomType !== 'plane') return false;
          const bb = f.bbox();
          return bb.min.x > 1 && bb.max.x < 49.5 && bb.max.z - bb.min.z > 20;
        });
        expect(cliffPlanes).toHaveLength(0);
      }
    }
  });
});
