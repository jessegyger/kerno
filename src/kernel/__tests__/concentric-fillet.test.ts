import { describe, expect, it } from 'vitest';
import '../../sketch/sketchEval';
import '../../solid/extrudeEval';
import '../../solid/filletEval';
import { createNewDocument } from '../../core/document/types';
import { createEmptyNameTable } from '../../core/naming/names';
import { buildDocumentBodies } from '../regen';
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
    const bracketed = adapter.findMaxFilletRadius(cube20.shape, all12, 10_000, {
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

    for (const r of [15, 28, 30, 33, 35, 45, 55, 60]) {
      const res = body.fillet(topEdges, r);
      expect(res.isValid()).toBe(true);
      if (r >= 28) {
        // Unified envelope handles both flat-bridge (r < hTab) and full 360° dome (r >= hTab)
        // with zero petal slits or vertical radial cliff walls.
        expect(res.faces().length).toBeLessThanOrEqual(18);
        const cliffPlanes = res.faces().filter((f) => {
          if (f.geomType !== 'plane') return false;
          const bb = f.bbox();
          return bb.min.x > 1 && bb.max.x < 49.5 && bb.max.z - bb.min.z > 20;
        });
        expect(cliffPlanes).toHaveLength(0);
      }
    }
  });

  it('sequences mixed concave+convex 3-way corners cleanly (3-edge pocket G2/G3 & 7-edge cylinder+tab) with zero chopped staircases', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');

    // 1. 3-edge shallow pocket corner (2 convex rim edges + 1 concave vertical pocket edge)
    const plate = smlib.Cylinder(50, 30, { align: ['center', 'center', 'min'] });
    const pocket = smlib.Box(30, 30, 6.5, { align: ['center', 'center', 'max'] }).moved(smlib.Pos(0, 0, 30));
    const pocketBody = plate.cut(pocket);
    const cornerVert = pocketBody.vertices().find((v) => v.x > 14.9 && v.y > 14.9 && v.z > 29.9)!;
    const e3 = [...cornerVert.edges()];
    expect(e3).toHaveLength(3);

    for (const cont of [undefined, 'G2' as const, 'G3' as const]) {
      for (const r of [3.657, 4.2, 4.5, 5.0]) {
        const opts = cont ? { continuity: cont } : {};
        const f = pocketBody.fillet(e3, r, opts);
        expect(f.isValid()).toBe(true);
        // Never fall into a 23-face chopped Forge staircase; clean corner has 12 faces
        expect(f.faces().length).toBeLessThanOrEqual(14);
      }
    }

    // 2. 7-edge cylinder+tab (6 rim edges + 1 concave vertical cylinder-to-plane junction edge)
    const cyl = smlib.Cylinder(60, 80, { align: ['center', 'center', 'min'] });
    const tab = smlib.Box(100, 70, 80, { align: ['min', 'center', 'min'] });
    const base = cyl.fuse(tab);
    const tabVerts = base.edges().filter((e) => Math.abs(e.start.z - e.end.z) > 70 && e.center().x > 99);
    const ctBody = base.fillet(tabVerts, 15);
    const top6 = ctBody.edges().filter((e) => Math.abs(e.start.z - 80) < 0.1 && Math.abs(e.end.z - 80) < 0.1);
    const concVert = ctBody
      .edges()
      .find((e) => e.convexity === 'concave' && Math.abs(e.start.z - e.end.z) > 70 && e.center().y > 0)!;
    expect(concVert).toBeDefined();
    for (const r of [5, 13.5, 20]) {
      const f7 = ctBody.fillet([...top6, concVert], r);
      expect(f7.isValid()).toBe(true);
      expect(f7.faces().length).toBeLessThanOrEqual(19);
    }
  });

  it('heals Float32-drifted face-hosted sketch placement and To Face join extrudes so both caps merge cleanly', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const doc = createNewDocument('Float32ToFaceTest');
    const negY = -61.954023;
    const posY = 40.038314;
    const f32NegY = Math.fround(negY);
    expect(Math.abs(f32NegY - negY)).toBeGreaterThan(1e-6);

    const w = 66.758621 - -53.103448;
    const h = posY - negY;
    doc.features.push(
      {
        id: 'sk1',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch1',
        suppressed: false,
        params: {
          plane: 'xy',
          lines: [
            { id: 'l1', start: [-53.103448, negY], length: { expr: `${w} mm`, unit: 'length' }, angle: { expr: '0 deg', unit: 'angle' } },
            { id: 'l2', start: [66.758621, negY], length: { expr: `${h} mm`, unit: 'length' }, angle: { expr: '90 deg', unit: 'angle' } },
            { id: 'l3', start: [66.758621, posY], length: { expr: `${w} mm`, unit: 'length' }, angle: { expr: '180 deg', unit: 'angle' } },
            { id: 'l4', start: [-53.103448, posY], length: { expr: `${h} mm`, unit: 'length' }, angle: { expr: '270 deg', unit: 'angle' } },
          ],
        },
        refs: {},
      },
      {
        id: 'ex1',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude1',
        suppressed: false,
        params: {
          body: 'body1',
          operation: 'new',
          span: 'one',
          distance: { expr: '-85.1659', unit: 'length' },
          profiles: [{ sketch: 'sk1', plane: 'xy', lines: ['l1', 'l2', 'l3', 'l4'] }],
        },
        refs: {},
      },
      {
        id: 'sk2',
        type: 'sketch',
        typeVersion: 1,
        name: 'Sketch2',
        suppressed: false,
        params: {
          plane: 'xz',
          placement: {
            origin: [0, f32NegY, 0],
            normal: [0, -1, 0],
            x: [1, 0, 0],
            y: [0, 0, 1],
          },
          lines: [],
          circles: [{ id: 'c1', center: [66.758621, -42.582951], radius: { expr: '69.823466 mm', unit: 'length' } }],
        },
        refs: {
          host: {
            kind: 'topo',
            body: 'body1',
            name: 'ex1/xy.side.negY',
            policy: 'best',
            signature: {
              entity: 'face',
              geomType: 'plane',
              frame: [6.8, negY, -42.58, 0, -1, 0],
              centroid: [6.8, negY, -42.58],
              size: 10000,
              bbox: [-53.2, negY, -85.2, 66.8, negY, 0],
              neighborNames: [],
            },
          },
        },
      },
      {
        id: 'ex2',
        type: 'solid.extrude',
        typeVersion: 1,
        name: 'Extrude2',
        suppressed: false,
        params: {
          body: 'body1',
          operation: 'join',
          span: 'one',
          distance: { expr: '-101.9923', unit: 'length' },
          toFace: { body: 'body1', face: 'ex1/xy.side.posY' },
          profiles: [
            {
              sketch: 'sk2',
              plane: 'xz',
              lines: ['c1'],
              placement: {
                origin: [0, f32NegY, 0],
                normal: [0, -1, 0],
                x: [1, 0, 0],
                y: [0, 0, 1],
              },
            },
          ],
        },
        refs: {
          toFace: {
            kind: 'topo',
            body: 'body1',
            name: 'ex1/xy.side.posY',
            policy: 'best',
            signature: {
              entity: 'face',
              geomType: 'plane',
              frame: [6.8, posY, -42.58, 0, 1, 0],
              centroid: [6.8, posY, -42.58],
              size: 10000,
              bbox: [-53.2, posY, -85.2, 66.8, posY, 0],
              neighborNames: [],
            },
          },
        },
      },
    );

    const { bodies } = buildDocumentBodies(doc, adapter);
    expect(bodies).toHaveLength(1);
    const tess = adapter.tessellateSolid('body1', bodies[0]!.shape, bodies[0]!.nameTable);
    const negYFaces = [...tess.nameTable.faces.values(), ...tess.nameTable.unnamedFaces].filter(
      (f) => f.signature.geomType === 'plane' && Math.abs(f.signature.centroid[1] - negY) < 0.01,
    );
    const posYFaces = [...tess.nameTable.faces.values(), ...tess.nameTable.unnamedFaces].filter(
      (f) => f.signature.geomType === 'plane' && Math.abs(f.signature.centroid[1] - posY) < 0.01,
    );
    // Both -Y and +Y must merge cleanly into 1 single planar cap face with identical area (zero 1.55e-6 mm micro-step)
    expect(negYFaces).toHaveLength(1);
    expect(posYFaces).toHaveLength(1);
    expect(Math.abs(posYFaces[0]!.signature.size - negYFaces[0]!.signature.size)).toBeLessThan(1e-2);
  });

  it('builds a clean 360-degree dome in Forge even when a cylinder+tab cap is split into coplanar planar faces', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    // Simulate an imported STEP whose tab cap is offset by -5e-6 mm so the top cap stays split into 2 coplanar faces
    const cyl = smlib.Cylinder(60, 80, { align: ['center', 'center', 'min'] });
    const tab = smlib.Box(100, 70, 80 - 5e-6, { align: ['min', 'center', 'min'] });
    const base = cyl.fuse(tab);
    const tabVerts = base.edges().filter((e) => Math.abs(e.start.z - e.end.z) > 70 && e.center().x > 99);
    const body = base.fillet(tabVerts, 15);
    const topFaces = body.faces().filter((f) => f.geomType === 'plane' && f.center().z > 79.9);
    expect(topFaces.length).toBeGreaterThanOrEqual(2);
    // Select the 6 outer convex rim edges (excluding any internal coplanar step/seam edges)
    const outerTopEdges = body
      .edges()
      .filter((e) => Math.abs(e.start.z - 80) < 0.1 && Math.abs(e.end.z - 80) < 0.1 && e.convexity === 'convex')
      .filter((e) => {
        const fs = [...e.faces()];
        return fs.length === 2 && fs.some((f) => f.geomType !== 'plane' || Math.abs(f.normalAt().z) < 0.1);
      });
    expect(outerTopEdges).toHaveLength(6);

    const domed = body.fillet(outerTopEdges, 58);
    expect(domed.isValid()).toBe(true);
    expect(domed.faces().length).toBeLessThanOrEqual(19);
    const cliffPlanes = domed.faces().filter((f) => {
      if (f.geomType !== 'plane') return false;
      const bb = f.bbox();
      return bb.min.x > 1 && bb.max.x < 49.5 && bb.max.z - bb.min.z > 20;
    });
    expect(cliffPlanes).toHaveLength(0);
  });

  it('never silently drops a straight side wall in Forge preview mode on a rounded box past half-width or with G2/G3', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    const sk = smlib
      .Polygon([
        [-51.174977, 112.977245],
        [82.944115, 112.977245],
        [82.944115, 300.949127],
        [-51.174977, 300.949127],
      ])
      .on(smlib.Plane.XZ);
    const ext = sk.extrude(150.6745);
    const rounded = ext.fillet(ext.edges().parallelTo(smlib.Axis.Y), 39.0575);
    const cap = rounded.faces().filter((f) => f.geomType === 'plane' && Math.abs(f.normalAt().y - 1) < 0.01)[0]!;
    const topEdges = [...cap.edges()];
    const rotatedEdges = [...topEdges.slice(2), ...topEdges.slice(0, 2)];
    const capY = rounded.bbox().max.y;
    const countUncutWallsAtCap = (part: typeof rounded): number =>
      part
        .faces()
        .filter(
          (f) =>
            f.geomType === 'plane' &&
            Math.abs(f.normalAt().y) < 0.1 &&
            f.area > 1000 &&
            capY - f.bbox().max.y < 1.0,
        ).length;

    smlib.setForgePreviewMode(true);
    try {
      const circOverHalf = rounded.fillet(rotatedEdges, 71.82);
      expect(circOverHalf.isValid()).toBe(true);
      expect(countUncutWallsAtCap(circOverHalf)).toBe(0);
      expect(circOverHalf.faces().length).toBe(21);

      const g2Preview = rounded.fillet(rotatedEdges, 55, { continuity: 'G2' });
      expect(g2Preview.isValid()).toBe(true);
      expect(countUncutWallsAtCap(g2Preview)).toBe(0);

      const g3Preview = rounded.fillet(rotatedEdges, 55, { continuity: 'G3', fullness: 0.9 });
      expect(g3Preview.isValid()).toBe(true);
      expect(countUncutWallsAtCap(g3Preview)).toBe(0);
    } finally {
      smlib.setForgePreviewMode(false);
    }
  });

  it('catches corrupted native fillets on coaxial cylinder-on-filleted-flange rings and builds a valid shaded concave ring in Forge', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    // Flange r=45.8, h=24.145 with top fillet R=8.4342 -> crest at r=37.3658, then coaxial boss rising directly from crest
    const flange = smlib.Cylinder(45.8, 24.145, { align: ['center', 'center', 'min'] });
    const topRim = flange.edges().filter((e) => Math.abs(e.center().z - 24.145) < 0.05);
    const filletedFlange = flange.fillet(topRim, 8.4342);
    const boss = smlib.Cylinder(45.8 - 8.4342, 30, { align: ['center', 'center', 'min'] }).moved(smlib.Pos(0, 0, 24.145));
    const part = filletedFlange.fuse(boss);
    const ring = [...part.edges()].find(
      (e) => e.geomType === 'circle' && e.convexity === 'concave' && Math.abs(e.center().z - 24.145) < 0.2,
    )!;
    expect(ring).toBeDefined();

    smlib.setForgePreviewMode(true);
    try {
      const res = part.fillet([ring], 5.8583);
      expect(res.isValid()).toBe(true);
      expect(res.volume).toBeGreaterThan(part.volume + 100);
      const mesh = adapter.tessellateSolid('body1', res as never, createEmptyNameTable());
      const totalTris = mesh.faces.reduce((s, f) => s + f.indices.length / 3, 0);
      expect(totalTris).toBeGreaterThan(200);
      // Verify breadth-first B-spline edge sampling never starves the second half of a 360-deg ring
      const preview = adapter.tessellateDragPreview('body1', res as never);
      const ringPreviewEdges = preview.edges.filter(
        (ed) => ed.points.length >= 18 && ed.points[2]! > 18 && ed.points[2]! < 35,
      );
      expect(ringPreviewEdges.length).toBeGreaterThanOrEqual(2);
      for (const ed of ringPreviewEdges) {
        let maxStepDeg = 0;
        for (let k = 3; k < ed.points.length; k += 3) {
          const a0 = Math.atan2(ed.points[k - 2]!, ed.points[k - 3]!);
          const a1 = Math.atan2(ed.points[k + 1]!, ed.points[k]!);
          let da = Math.abs(a1 - a0);
          if (da > Math.PI) da = 2 * Math.PI - da;
          if ((da * 180) / Math.PI > maxStepDeg) maxStepDeg = (da * 180) / Math.PI;
        }
        expect(maxStepDeg).toBeLessThan(6.5);
      }
    } finally {
      smlib.setForgePreviewMode(false);
    }
  });

  it('rejects microscopic extDeg=2 sliver scratches when a straight Forge fillet crosses a pocket and cuts the full fillet volume', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    // Block with a rectangular pocket 17.5mm from one outer edge; fillet that outer edge past r > 17.5mm
    const block = smlib.Box(90, 75, 50, { align: ['min', 'min', 'min'] });
    const pocket = smlib.Box(36, 20, 10, { align: ['min', 'min', 'min'] }).moved(smlib.Pos(17.5, 25, 41));
    const part = block.cut(pocket);
    const edge = [...part.edges()].find(
      (e) =>
        e.geomType === 'line' &&
        e.convexity === 'convex' &&
        Math.abs(e.pointAt(0.5).x) < 0.1 &&
        Math.abs(e.pointAt(0.5).z - 50) < 0.1,
    )!;
    expect(edge).toBeDefined();

    smlib.setForgePreviewMode(true);
    try {
      for (const r of [19, 25, 30]) {
        const res = part.fillet([edge], r);
        expect(res.isValid()).toBe(true);
        const dV = part.volume - res.volume;
        const expected = (1 - Math.PI / 4) * r * r * edge.length;
        expect(dV).toBeGreaterThan(expected * 0.5);
      }
    } finally {
      smlib.setForgePreviewMode(false);
    }
  });

  it('clips concave straight Forge fillets flush to adjacent convex cylinder walls and honors Circ/G2/G3/Custom profiles', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    const cylR = 37.35;
    const cyl = smlib.Cylinder(cylR, 54.4, { align: ['center', 'center', 'min'] });
    const topBox = smlib.Pos(-12.5, 0, 54.4).mul(smlib.Box(65, 90, 25.6, { align: ['center', 'center', 'min'] }));
    const part = cyl.fuse(topBox);
    const lipEdge = [...part.edges()].find(
      (e) => e.geomType === 'line' && e.convexity === 'concave' && Math.abs(e.center().z - 54.4) < 0.1,
    )!;
    expect(lipEdge).toBeDefined();

    const maxBlendRadius = (solid: typeof part): number => {
      let maxR = 0;
      for (const f of solid.faces()) {
        if (f.isPlanar) continue;
        // Blend faces sit above z = 54.4
        const bb = f.bbox();
        if (bb.max.z <= 54.45) continue;
        for (const e of f.edges()) {
          for (const t of [0, 0.25, 0.5, 0.75, 1]) {
            const p = e.pointAt(t);
            const r = Math.hypot(p.x, p.y);
            if (r > maxR) maxR = r;
          }
        }
      }
      return maxR;
    };

    for (const r of [2.6441, 6.742]) {
      const dVs: Record<string, number> = {};
      for (const [label, opts] of [
        ['Cust0.5', { continuity: 'G1', fullness: 0.5 }],
        ['Circ', {}],
        ['G2', { continuity: 'G2' }],
        ['G3', { continuity: 'G3', fullness: 0.9 }],
        ['Cust1.5', { continuity: 'G1', fullness: 1.5 }],
      ] as const) {
        const res = part.fillet([lipEdge], r, opts as never);
        expect(res.isValid()).toBe(true);
        expect(res.faces().length).toBe(10);
        // Must clip flush to the cylinder exterior (zero floating half-pipe overhang)
        expect(maxBlendRadius(res)).toBeLessThanOrEqual(cylR + 0.1);
        dVs[label] = res.volume - part.volume;
      }
      expect(dVs['Cust0.5']).toBeGreaterThan(dVs['Circ']);
      expect(dVs['Circ']).toBeGreaterThan(dVs['G2']);
      expect(dVs['G2']).toBeGreaterThan(dVs['G3']);
      expect(dVs['Circ']).toBeGreaterThan(dVs['Cust1.5']);
      expect(dVs['Cust1.5']).toBeGreaterThan(5);
    }
  });

  it('honors Circ/G2/G3/Custom profiles on inner concave pocket edges', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    const blk = smlib.Box(60, 60, 40);
    const pocket = smlib.Pos(0, 0, 10).mul(smlib.Box(20, 20, 30));
    const part = blk.cut(pocket);
    const floorEdge = [...part.edges()].find(
      (e) => e.geomType === 'line' && e.convexity === 'concave' && Math.abs(e.start.z - e.end.z) < 0.1,
    )!;
    expect(floorEdge).toBeDefined();

    const dVs: Record<string, number> = {};
    for (const [label, opts] of [
      ['Circ', {}],
      ['G2', { continuity: 'G2' }],
      ['G3', { continuity: 'G3', fullness: 0.9 }],
      ['Cust1.5', { continuity: 'G1', fullness: 1.5 }],
    ] as const) {
      const res = part.fillet([floorEdge], 3, opts as never);
      expect(res.isValid()).toBe(true);
      dVs[label] = res.volume - part.volume;
    }
    expect(dVs['Circ']).toBeGreaterThan(dVs['G2']);
    expect(dVs['G2']).toBeGreaterThan(dVs['G3']);
    expect(dVs['Circ']).toBeGreaterThan(dVs['Cust1.5']);
    expect(dVs['Cust1.5']).toBeGreaterThan(5);
  });

  it('merges split/open concave cylinder+plane arcs, clips flush to overhanging walls, and honors Circ/G2/G3/Custom', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    // Cylinder r=37.35 meeting an overhanging top block whose back wall is only 4.2mm past the cylinder rim
    const cyl = smlib.Cylinder(37.35, 54.4, { align: ['center', 'center', 'min'] });
    const topBox = smlib.Pos(-10, 4.2, 54.4).mul(smlib.Box(80, 74.7, 26, { align: ['center', 'center', 'min'] }));
    const part = cyl.fuse(topBox);
    const concArcs = [...part.edges()].filter(
      (e) => e.convexity === 'concave' && e.geomType !== 'line' && Math.abs(e.pointAt(0.5).z - 54.4) < 0.2,
    );
    expect(concArcs.length).toBeGreaterThan(0);

    const dVs: Record<string, number> = {};
    for (const [label, opts] of [
      ['Circ', {}],
      ['G2', { continuity: 'G2' }],
      ['G3', { continuity: 'G3', fullness: 0.9 }],
      ['Cust1.5', { continuity: 'G1', fullness: 1.5 }],
    ] as const) {
      const res = part.fillet(concArcs, 8.05, opts as never);
      expect(res.isValid()).toBe(true);
      // Must never protrude past the overhanging block's outer bounding box
      expect(res.bbox().max.y).toBeLessThanOrEqual(part.bbox().max.y + 0.05);
      expect(res.bbox().max.x).toBeLessThanOrEqual(part.bbox().max.x + 0.05);
      dVs[label] = res.volume - part.volume;
    }
    expect(dVs['Circ']).toBeGreaterThan(dVs['G2']);
    expect(dVs['G2']).toBeGreaterThan(dVs['G3']);
    expect(dVs['Circ']).toBeGreaterThan(dVs['Cust1.5']);
    expect(dVs['Cust1.5']).toBeGreaterThan(10);
  }, 90_000);

  it('solves multi-edge inside pocket corners (3-edge U and 4-edge loop) across Circ/G2/G3/Custom', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    // Rotated block with 10mm-deep pocket (mirrors slanted pockets where native SMLib fails on 3-edge G2 and 4-edge G3)
    const blk = smlib.Box(80, 80, 50);
    const pkt = smlib.Pos(0, 0, 25).mul(smlib.Box(36, 20, 20));
    const part = blk.cut(pkt).rotate(smlib.Axis.X, 22);
    const floorEdges = [...part.edges()].filter(
      (e) => e.geomType === 'line' && e.convexity === 'concave' && e.length > 15 && e.length < 38,
    );
    expect(floorEdges.length).toBe(4);

    for (const subset of [floorEdges.slice(0, 3), floorEdges]) {
      const dVs: Record<string, number> = {};
      for (const [label, opts] of [
        ['Circ', {}],
        ['G2', { continuity: 'G2' }],
        ['G3', { continuity: 'G3', fullness: 0.9 }],
        ['Cust1.5', { continuity: 'G1', fullness: 1.5 }],
      ] as const) {
        const res = part.fillet(subset, 4, opts as never);
        expect(res.isValid()).toBe(true);
        dVs[label] = res.volume - part.volume;
      }
      expect(dVs['Circ']).toBeGreaterThan(dVs['G2']);
      expect(dVs['G2']).toBeGreaterThan(dVs['G3']);
      expect(dVs['Circ']).toBeGreaterThan(dVs['Cust1.5']);
      expect(dVs['Cust1.5']).toBeGreaterThan(50);
    }
  });

  it('keeps concave vertex fillet preview identical to committed solid when filleting past pocket depth', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    // Slanted-face pocket: radius (20.75) exceeds pocket depth (~9mm) and short wall (19.5mm),
    // triggering rim clipping + mergeSmoothSplits. Preview mode must NOT return oversized loose
    // bboxes that introduce extra zero-area rim slivers and a phantom square outline.
    const blk = smlib.Box(80, 80, 50);
    const pkt = smlib.Pos(0, 0, 25).mul(smlib.Box(36, 19.5, 18));
    const part = blk.cut(pkt).rotate(smlib.Axis.X, 45);
    let concavePt: [number, number, number] | null = null;
    for (const v of part.vertices()) {
      const fs = [...v.faces()];
      const es = [...v.edges()];
      if (fs.length !== 3 || es.length !== 3) continue;
      const pt = v.point;
      let sx = 0, sy = 0, sz = 0;
      for (const f of fs) {
        const n = f.normalAt(pt).normalized();
        sx += n.x; sy += n.y; sz += n.z;
      }
      const len = Math.hypot(sx, sy, sz);
      if (len < 1e-4) continue;
      const allPos = es.every((e) => {
        const other = e.start.sub(pt).length < e.end.sub(pt).length ? e.end : e.start;
        const d = other.sub(pt).normalized();
        return (d.x * sx + d.y * sy + d.z * sz) / len > 1e-3;
      });
      if (allPos) {
        concavePt = [pt.x, pt.y, pt.z];
        break;
      }
    }
    expect(concavePt).not.toBeNull();

    const prevBuilt = adapter.withPreviewIndexMode(() =>
      adapter.filletVertices(part, 20.75, [{ point: concavePt! }], 'dome', 'preview_fillet'),
    );
    const commitBuilt = adapter.filletVertices(part, 20.75, [{ point: concavePt! }], 'dome', 'feat_vf1');
    const prevTess = adapter.tessellateDragPreview('body_vf', prevBuilt.shape);
    const commitTess = adapter.tessellateSolid('body_vf', commitBuilt.shape, commitBuilt.nameTable);
    expect(prevBuilt.part.faces().length).toBe(commitBuilt.part.faces().length);
    const prevVisEdges = prevTess.edges.filter((e) => !e.isSeam && !e.splitsCoplanar).length;
    const commitVisEdges = commitTess.edges.filter((e) => !e.isSeam && !e.splitsCoplanar).length;
    expect(prevVisEdges).toBe(commitVisEdges);
  });

  it('stops vertical Forge convex fillets flush at a flat bottom cap above a lower cylinder', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    // Overhanging block (z = 54..114) fused onto a centered cylinder (z = 0..54, R = 37).
    // Vertical edge at (-50, -40, 54..114) ends on z = 54 over open air outside the cylinder,
    // so openAirEndMargin must NOT extend 0.5mm past z = 54 and gouge the cylinder below.
    const cyl = smlib.Cylinder(37, 54, { align: ['center', 'center', 'min'] });
    const blk = smlib.Pos(-5, -5, 54).mul(smlib.Box(90, 70, 60, { align: ['center', 'center', 'min'] }));
    const part = cyl.fuse(blk);
    const origLowFaces = [...part.faces()].filter((f) => f.bbox().min.z < 53.9).length;
    const vertEdge = [...part.edges()].find(
      (e) =>
        e.geomType === 'line' &&
        e.convexity === 'convex' &&
        Math.abs(e.start.x - e.end.x) < 1e-3 &&
        Math.abs(e.start.y - e.end.y) < 1e-3 &&
        e.start.x < -40 &&
        e.start.y < -30,
    );
    expect(vertEdge).toBeDefined();

    for (const opts of [{}, { continuity: 'G2' }] as const) {
      const res = part.fillet([vertEdge!], 62.5, opts as never);
      expect(res.isValid()).toBe(true);
      const lowFaces = [...res.faces()].filter((f) => f.bbox().min.z < 53.9).length;
      expect(lowFaces).toBe(origLowFaces);
      const upperBlends = [...res.faces()].filter(
        (f) => (f.geomType === 'cylinder' || f.geomType === 'bspline') && f.bbox().max.z > 60,
      );
      expect(upperBlends.length).toBeGreaterThan(0);
      expect(Math.min(...upperBlends.map((f) => f.bbox().min.z))).toBeGreaterThanOrEqual(53.99);
    }
  });

  it('expands Forge convex cutter back-wall clearance to eliminate thin slit fins on a wider lower flange', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = await import('@classcad/smlibwasm');
    // Sloped top block sitting on a wider circular base flange extending >5mm past the block's +X wall.
    // A large fillet on the sloped +X edge sweeps into the flange and must clear the flange cleanly
    // instead of stopping at compactPad = 5mm and leaving a detached fin/slit at x = xWall + 5.
    const flange = smlib.Cylinder(46, 24, { align: ['center', 'center', 'min'] });
    const post = smlib.Cylinder(36, 54, { align: ['center', 'center', 'min'] });
    const rawBlk = smlib.Pos(-18, 0, 54).mul(smlib.Box(66, 70, 50, { align: ['center', 'center', 'min'] }));
    // Bevel the +Y/+Z corner to create a sloped edge along +X wall (x = 15)
    const bevelCut = smlib.Pos(-18, 35, 104)
      .mul(smlib.Rot(45, 0, 0))
      .mul(smlib.Box(90, 50, 50));
    const part = flange.fuse(post).fuse(rawBlk.cut(bevelCut));
    const slopedXEdge = [...part.edges()].find(
      (e) =>
        e.geomType === 'line' &&
        e.convexity === 'convex' &&
        Math.abs(e.start.x - 15) < 0.2 &&
        Math.abs(e.end.x - 15) < 0.2 &&
        Math.abs(e.start.z - e.end.z) > 10 &&
        Math.abs(e.start.y - e.end.y) > 10,
    );
    expect(slopedXEdge).toBeDefined();

    const res = part.fillet([slopedXEdge!], 60);
    expect(res.isValid()).toBe(true);
    // Must NOT leave a vertical slit wall at x ≈ 15 + 5 = 20 inside the flange (z < 25)
    const slitWalls = [...res.faces()].filter((f) => {
      const bb = f.bbox();
      return (
        f.geomType === 'plane' &&
        bb.min.x > 19.5 &&
        bb.max.x < 21.0 &&
        bb.max.z < 26 &&
        f.area > 20
      );
    });
    expect(slitWalls.length).toBe(0);
  });
});
