import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as smlib from '@classcad/smlibwasm';
import { SMLibKernelAdapter } from '../adapter';
import { buildDocumentBodies } from '../regen';
import type { DocumentModel } from '../../core/document/types';

describe('Kernos Forge Tier 1 rolling-ball fillets', () => {
  it('rolls a convex fillet over a short step onto a concave shelf (cliff-edge rollover)', () => {
    const { Box, Pos } = smlib;
    const base = Box(20, 20, 10, { align: ['center', 'center', 'min'] });
    const step = Box(6, 8, 1.682186, { align: ['center', 'min', 'min'] }).moved(Pos(0, -10, 10));
    const part = base.fuse(step);
    const beforeVol = part.volume;

    // Edge at y = -2 (back of the 8mm step from y=-10..-2, or front at y=-2..y=+2? Wait:
    // base is y=-10..+10, z=0..10. step is y=-10..-2, z=10..11.682186.
    // The concave shelf edge is at y=-2, z=10! And the top convex edge above it is at y=-2, z=11.682186.)
    const topCliffEdge = part.edges().find((e) => {
      const c = e.center();
      return Math.abs(c.y - -2) < 1e-3 && Math.abs(c.z - 11.682186) < 1e-3;
    });
    expect(topCliffEdge).toBeDefined();

    const r = 2.233;
    const h = 1.682186;
    const u = Math.sqrt(r * r - (r - h) * (r - h)); // 2.163999
    const filleted = part.fillet([topCliffEdge!], r, { propagate: false });
    expect(filleted.isValid({ strict: true })).toBe(true);
    expect(filleted.volume).toBeLessThan(beforeVol);
    // Tangent line on z=11.682186 sits at y = -2 - u = -4.163999
    const tangentEdge = filleted.edges().find((e) => {
      const c = e.center();
      return Math.abs(c.y - (-2 - u)) < 0.02 && Math.abs(c.z - 11.682186) < 0.02;
    });
    expect(tangentEdge).toBeDefined();
  });

  it('rolls a convex fillet across a narrow convex step (step-over rollover)', () => {
    const { Box, Pos } = smlib;
    const main = Box(10, 20, 10, { align: ['center', 'center', 'min'] });
    const ledge = Box(10, 1.5, 8, { align: ['center', 'min', 'min'] }).moved(Pos(0, 10, 0));
    const part = main.fuse(ledge);
    const beforeVol = part.volume;

    const topEdge = part.edges().find((e) => {
      const c = e.center();
      return Math.abs(c.y - 10) < 1e-3 && Math.abs(c.z - 10) < 1e-3;
    });
    expect(topEdge).toBeDefined();

    const filleted = part.fillet([topEdge!], 2.5, { propagate: false });
    expect(filleted.isValid({ strict: true })).toBe(true);
    expect(filleted.volume).toBeLessThan(beforeVol);
  });

  it('builds a concave plane+plane fillet when native fillet is blocked by a short adjacent step', () => {
    const { Box, Pos } = smlib;
    const base = Box(12, 16, 6, { align: ['center', 'center', 'min'] });
    const wall = Box(12, 6, 4, { align: ['center', 'min', 'min'] }).moved(Pos(0, 2, 6));
    const step = Box(12, 1.2, 6, { align: ['center', 'max', 'min'] }).moved(Pos(0, 2, 0));
    const part = base.fuse(wall).fuse(step);
    const beforeVol = part.volume;

    const concaveEdge = part.edges().find((e) => {
      const c = e.center();
      return e.convexity === 'concave' && Math.abs(c.y - 2) < 1e-3 && Math.abs(c.z - 6) < 1e-3;
    });
    expect(concaveEdge).toBeDefined();

    const filleted = part.fillet([concaveEdge!], 1.5, { propagate: false });
    expect(filleted.isValid({ strict: true })).toBe(true);
    expect(filleted.volume).toBeGreaterThan(beforeVol);
  });

  it('builds straight plane+cylinder convex and concave fillets', () => {
    const { Box, Cylinder, Pos } = smlib;
    const plate = Box(20, 20, 8, { align: ['center', 'center', 'min'] });
    const boss = Cylinder(5, 8, { align: ['center', 'center', 'min'] }).moved(Pos(0, 10, 0));
    const part = plate.fuse(boss);
    const beforeVol = part.volume;

    // Two vertical straight concave edges where the cylinder side meets the y=10 plane
    const seamEdges = part.edges().filter((e) => {
      const c = e.center();
      return e.geomType === 'line' && e.convexity === 'concave' && Math.abs(c.z - 4) < 0.1 && Math.abs(c.y - 10) < 0.1;
    });
    expect(seamEdges.length).toBe(2);

    const concaveFilleted = part.fillet(seamEdges, 1.0, { propagate: false });
    expect(concaveFilleted.isValid({ strict: true })).toBe(true);
    expect(concaveFilleted.volume).toBeGreaterThan(beforeVol);

    // Also test convex plane+cylinder straight edge (half-cylinder slot cut from box side)
    const block = Box(20, 20, 8, { align: ['center', 'center', 'min'] });
    const cutter = Cylinder(5, 10, { align: ['center', 'center', 'min'] }).moved(Pos(0, 10, -1));
    const notched = block.cut(cutter);
    const notchBefore = notched.volume;
    const notchEdges = notched.edges().filter((e) => {
      const c = e.center();
      return (
        e.geomType === 'line' &&
        e.convexity === 'convex' &&
        Math.abs(c.z - 4) < 0.1 &&
        Math.abs(c.y - 10) < 0.1 &&
        Math.abs(Math.abs(c.x) - 5) < 0.1
      );
    });
    expect(notchEdges.length).toBe(2);

    const convexFilleted = notched.fillet(notchEdges, 1.0, { propagate: false });
    expect(convexFilleted.isValid({ strict: true })).toBe(true);
    expect(convexFilleted.volume).toBeLessThan(notchBefore);
  });

  it('builds a pairwise face-consuming full-round fillet across a narrow planar rib', () => {
    const { Box, Pos } = smlib;
    const base = Box(12, 6, 4, { align: ['center', 'center', 'min'] });
    const rib = Box(2, 6, 3, { align: ['center', 'center', 'min'] }).moved(Pos(0, 0, 4));
    const part = base.fuse(rib);
    const beforeVol = part.volume;

    // Two parallel edges on the top face (z = 7) at x = -1 and x = +1, w = 2mm, R = 1mm
    const topEdges = part.edges().filter((e) => {
      const c = e.center();
      return e.geomType === 'line' && Math.abs(c.z - 7) < 1e-3 && Math.abs(Math.abs(c.x) - 1) < 1e-3;
    });
    expect(topEdges.length).toBe(2);

    const rounded = part.fillet(topEdges, 1.0, { propagate: false });
    expect(rounded.isValid({ strict: true })).toBe(true);
    expect(rounded.volume).toBeLessThan(beforeVol);
    // Exact full-round cylinder has radius 1 centered at z = 6, consuming the top plane z = 7
    const zMax = rounded.bbox().max.z;
    expect(zMax).toBeCloseTo(7, 3);
    const flatTops = [...rounded.faces()].filter((f) => f.isPlanar && Math.abs(f.center().z - 7) < 0.05 && f.area > 0.01);
    expect(flatTops.length).toBe(0);
  });

  it('builds a pairwise face-consuming rolling-ball fillet between a planar wall and curved cylinder prong', () => {
    const { Box, Cylinder, Plane, Pos } = smlib;
    const body = Box(5.8, 1.1, 10, { align: ['center', 'center', 'min'] }).moved(Pos(0, 0, 4.538707));
    const arch = Cylinder(3.0, 4.0, { align: ['center', 'center', 'min'] })
      .rotate(new smlib.Axis([0, 0, 0], [1, 0, 0]), -90)
      .moved(Pos(0, -2, 3.0));
    const part = body.cut(arch);
    const beforeVol = part.volume;

    // Both prong bottom planes at z = 4.538707 bounded by |x| = 2.57534 (cyl) and |x| = 2.9 (wall)
    const prongEdges = part.edges().filter((e) => {
      const c = e.center();
      return (
        e.geomType === 'line' &&
        e.length > 0.8 &&
        Math.abs(c.z - 4.538707) < 1e-3 &&
        Math.abs(c.x) > 2.4 &&
        Math.abs(c.x) < 3.0
      );
    });
    expect(prongEdges.length).toBe(4);

    const filleted = part.fillet(prongEdges, 0.338, { propagate: false });
    expect(filleted.isValid({ strict: true })).toBe(true);
    expect(filleted.volume).toBeLessThan(beforeVol);
    // Exact rolling-ball zMin = 3 + sqrt(3.338^2 - 2.562^2) - 0.338 = 4.801720
    expect(filleted.bbox().min.z).toBeCloseTo(4.80172, 3);
    void Plane;
  });

  it('rolls a convex outer-edge fillet past the bottom edge on a wide block (40x20x10)', async () => {
    const { Box } = smlib;
    const block = Box(40, 20, 10, { align: ['min', 'center', 'min'] });
    const topLeftEdge = block.edges().find((e) => {
      const c = e.center();
      return e.geomType === 'line' && Math.abs(c.x) < 1e-3 && Math.abs(c.z - 10) < 1e-3;
    });
    expect(topLeftEdge).toBeDefined();

    let prevVol = block.volume;
    for (const r of [15, 30, 60]) {
      const filleted = block.fillet([topLeftEdge!], r, { propagate: false });
      expect(filleted.isValid({ strict: true })).toBe(true);
      expect(filleted.check()).toHaveLength(0);
      expect(filleted.volume).toBeLessThan(prevVol);
      prevVol = filleted.volume;
    }

    // Verify findMaxFilletRadius probes all the way to full devour limit (~78.2mm for 40x20x10)
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const namedBlock = block.named('b/top', {
      faces: block.faces().filter((f) => Math.abs(f.center().z - 10) < 1e-3),
    }).named('b/left', {
      faces: block.faces().filter((f) => Math.abs(f.center().x) < 1e-3),
    });
    const table = adapter.index(namedBlock as never);
    const edge = [...table.edges.values()].find(
      (item) => item.name.includes('b/top') && item.name.includes('b/left'),
    );
    expect(edge).toBeDefined();
    const maxFound = adapter.findMaxFilletRadius(namedBlock as never, [edge!.name]);
    expect(maxFound.maxRadiusMm).toBeGreaterThan(75);
  });

  it('devours a cube past opposite corners and only rejects when the entire solid vanishes', () => {
    const { Box } = smlib;
    const cube = Box(10, 10, 10, { align: ['min', 'min', 'min'] });
    const edge = cube.edges().find((e) => {
      const c = e.center();
      return e.geomType === 'line' && Math.abs(c.x) < 1e-3 && Math.abs(c.z - 10) < 1e-3;
    });
    expect(edge).toBeDefined();
    for (const r of [12, 25]) {
      const filleted = cube.fillet([edge!], r, { propagate: false });
      expect(filleted.isValid({ strict: true })).toBe(true);
      expect(filleted.check()).toHaveLength(0);
    }
    expect(() => cube.fillet([edge!], 36, { propagate: false })).toThrow();
  });

  it('fillets and chamfers a cube with a hole cleanly across the hole rim and past opposite corners', async () => {
    const { Box, Cylinder, Pos } = smlib;
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const makeBlockWithHole = (h: number, holeR: number) => {
      const box = Box(100, 100, h, { align: ['center', 'center', 'min'] });
      const cyl = Cylinder(holeR, h + 20, { align: ['center', 'center', 'min'] }).moved(Pos(0, 0, -10));
      const p0 = box.cut(cyl);
      const topF = p0.faces().filter((f) => f.isPlanar && Math.abs(f.center().z - h) < 1e-3);
      const rightF = p0.faces().filter((f) => f.isPlanar && Math.abs(f.center().x - 50) < 1e-3);
      const named = p0.named('b/top', { faces: topF }).named('b/right', { faces: rightF });
      const tbl = adapter.index(named as never);
      const edge = [...tbl.edges.values()].find((item) => item.name.includes('b/top') && item.name.includes('b/right'));
      expect(edge).toBeDefined();
      return { named, edgeName: edge!.name };
    };

    // 1. Hole-rim grazing + devour rollover on 100x100x100 cube with r=25 hole
    {
      const { named, edgeName } = makeBlockWithHole(100, 25);
      for (const r of [25.0, 25.02, 25.05, 25.07, 25.08, 25.1, 35, 80, 110, 150, 200, 280, 330]) {
        const res = adapter.filletNamedEdges(named as never, r, [edgeName], 'fil');
        expect(res.part.isValid({ strict: true })).toBe(true);
        expect(res.part.check()).toHaveLength(0);
      }
      const maxR = adapter.findMaxFilletRadius(named as never, [edgeName]);
      expect(maxR.maxRadiusMm).toBeGreaterThan(335);
    }

    // 2. Wide r=42 hole: fillets cleanly past hole and opposite corners
    {
      const { named, edgeName } = makeBlockWithHole(100, 42);
      for (const r of [35, 50, 80, 150]) {
        const res = adapter.filletNamedEdges(named as never, r, [edgeName], 'fil');
        expect(res.part.isValid({ strict: true })).toBe(true);
        expect(res.part.check()).toHaveLength(0);
      }
      const maxR = adapter.findMaxFilletRadius(named as never, [edgeName]);
      expect(maxR.maxRadiusMm).toBeGreaterThan(295);
    }

    // 3. Wide 100x100x60 block with r=25 hole: rolls past h=60 (not stuck at R===h)
    {
      const { named, edgeName } = makeBlockWithHole(60, 25);
      const maxR = adapter.findMaxFilletRadius(named as never, [edgeName]);
      expect(maxR.maxRadiusMm).toBeGreaterThan(200);
    }

    // 3. 100x100x100 cube with r=25 through-hole: chamfer at 47.84, 60, 85, and twoDistance (40, 60)
    {
      const { named, edgeName } = makeBlockWithHole(100, 25);
      for (const d of [47.84, 60, 85]) {
        const res = adapter.chamferNamedEdges(named as never, { distance1: d, mode: 'equal', edgeNames: [edgeName] });
        expect(res.part.isValid({ strict: true })).toBe(true);
        expect(res.part.check()).toHaveLength(0);
        // Through-hole cylindrical face remains open through the chamfer
        const holeFaces = [...res.part.faces()].filter((f) => f.geomType === 'cylinder');
        expect(holeFaces.length).toBeGreaterThanOrEqual(1);
      }
      const twoDist = adapter.chamferNamedEdges(named as never, {
        distance1: 40,
        distance2: 60,
        mode: 'twoDistance',
        edgeNames: [edgeName],
      });
      expect(twoDist.part.isValid({ strict: true })).toBe(true);
      expect(twoDist.part.check()).toHaveLength(0);
    }

    // 4. Blind hole on 100x100x100 cube chamfered past hole at d=47.84
    {
      const box = Box(100, 100, 100, { align: ['center', 'center', 'min'] });
      const blind = Cylinder(25, 40, { align: ['center', 'center', 'min'] }).moved(Pos(0, 0, 60));
      const p0 = box.cut(blind);
      const named = p0
        .named('b/top', { faces: p0.faces().filter((f) => f.isPlanar && Math.abs(f.center().z - 100) < 1e-3) })
        .named('b/right', { faces: p0.faces().filter((f) => f.isPlanar && Math.abs(f.center().x - 50) < 1e-3) });
      const tbl = adapter.index(named as never);
      const edge = [...tbl.edges.values()].find((item) => item.name.includes('b/top') && item.name.includes('b/right'))!;
      const res = adapter.chamferNamedEdges(named as never, { distance1: 47.84, mode: 'equal', edgeNames: [edge.name] });
      expect(res.part.isValid({ strict: true })).toBe(true);
      expect(res.part.check()).toHaveLength(0);
    }
  });

  it('chamfers past the short side on a wide block (40x20x10), devours a 10x10x10 cube, and sweeps flaring hexagons cleanly', () => {
    const { Box, Line, Wire } = smlib;
    const wide = Box(40, 20, 10, { align: ['min', 'center', 'min'] });
    const topLeftEdge = wide.edges().find((e) => {
      const c = e.center();
      return e.geomType === 'line' && Math.abs(c.x) < 1e-3 && Math.abs(c.z - 10) < 1e-3;
    })!;
    for (const d of [15, 30]) {
      const ch = wide.chamfer([topLeftEdge], d, { propagate: false });
      expect(ch.isValid({ strict: true })).toBe(true);
      expect(ch.check()).toHaveLength(0);
    }

    const cube = Box(10, 10, 10, { align: ['min', 'min', 'min'] });
    const cubeEdge = cube.edges().find((e) => {
      const c = e.center();
      return e.geomType === 'line' && Math.abs(c.x) < 1e-3 && Math.abs(c.z - 10) < 1e-3;
    })!;
    const ch12 = cube.chamfer([cubeEdge], 12, { propagate: false });
    expect(ch12.isValid({ strict: true })).toBe(true);
    expect(() => cube.chamfer([cubeEdge], 21, { propagate: false })).toThrow();

    // Hexagon flaring top: both fillet and equal/two-distance chamfer sweep cleanly across the whole top
    const hexPts: [number, number, number][] = Array.from({ length: 6 }, (_, i) => {
      const a = (i / 6) * Math.PI * 2;
      return [Math.cos(a) * 50, Math.sin(a) * 50, 0];
    });
    const hex = new Wire(hexPts.map((p, i) => Line(p, hexPts[(i + 1) % 6]))).toSketch().extrude(60);
    const hexEdge = [...hex.edges()].find(
      (e) => e.geomType === 'line' && Math.abs(e.start.z - 60) < 1e-3 && Math.abs(e.end.z - 60) < 1e-3,
    )!;
    const hexTop = [...hexEdge.faces()].find((f) => Math.abs(f.normalAt().z - 1) < 1e-3)!;
    const hexFil = hex.fillet([hexEdge], 50);
    expect(hexFil.isValid({ strict: true })).toBe(true);
    expect([...hexFil.faces()]).toHaveLength(9);
    const hexChEq = hex.chamfer([hexEdge], 50, { propagate: false });
    expect(hexChEq.isValid({ strict: true })).toBe(true);
    expect([...hexChEq.faces()]).toHaveLength(9);
    const hexCh2 = hex.chamfer([hexEdge], 30, { length2: 70, reference: [hexTop], propagate: false });
    expect(hexCh2.isValid({ strict: true })).toBe(true);
    expect([...hexCh2.faces()]).toHaveLength(8);
  });

  it('never extends a concave fillet past adjacent face ends on Kerno_K.krno', async () => {
    const doc = JSON.parse(
      readFileSync(join(__dirname, 'fixtures', 'Kerno_K.krno'), 'utf8'),
    ) as DocumentModel;
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { bodies } = buildDocumentBodies(doc, adapter);
    expect(bodies.length).toBeGreaterThan(0);
    const kBody = bodies[0]!;
    const part = kBody.shape as unknown as smlib.Part;
    const origBb = part.bbox();

    // Find all straight concave edges on the K (including the top crotch)
    const concaveEdges = [...part.edges()].filter(
      (e) => e.geomType === 'line' && e.convexity === 'concave',
    );
    expect(concaveEdges.length).toBeGreaterThan(0);

    // Top-most concave edge is the top crotch of the K
    const topCrotch = concaveEdges.reduce((best, e) => (e.center().y > best.center().y ? e : best));
    const [fA, fB] = [...topCrotch.faces()];
    const namedK = part.named('k/crotchA', { faces: [fA!] }).named('k/crotchB', { faces: [fB!] });
    const namedTable = adapter.index(namedK as never);
    const topCrotchName = [...namedTable.edges.values()].find(
      (rec) => rec.name.includes('k/crotchA') && rec.name.includes('k/crotchB'),
    )?.name;
    expect(topCrotchName).toBeDefined();

    // Concave fillet smoothly progresses through Phase 1 (tangent), Phase 2 (pinned to shorter tip),
    // and Phase 3 (pinned to both tips, flattening toward the chord) — monotonically filling the crotch
    // while NEVER extending outside the K's original bounding box!
    let prevVol = part.volume;
    for (const r of [2, 10, 17.0725, 50, 200]) {
      const f = part.fillet([topCrotch], r, { propagate: false });
      expect(f.isValid()).toBe(true);
      expect(f.volume).toBeGreaterThan(prevVol);
      prevVol = f.volume;
      const bb = f.bbox();
      expect(bb.max.y).toBeLessThanOrEqual(origBb.max.y + 1e-2);
      expect(bb.max.x).toBeLessThanOrEqual(origBb.max.x + 1e-2);
      expect(bb.min.x).toBeGreaterThanOrEqual(origBb.min.x - 1e-2);
    }

    // Max-radius finder allows dragging well past 6.87 mm toward flat
    const maxRes = adapter.findMaxFilletRadius(namedK as never, [topCrotchName!]);
    expect(maxRes.maxRadiusMm).toBeGreaterThan(50);

    // Right V-crotch 2-edge convex fillet & chamfer around the concave vertical corner:
    // must blend cleanly with a revolved corner cutter (no flat end-caps, no bad-orientation loops)
    const rightCrotch = concaveEdges.reduce((a, b) => (a.center().x > b.center().x ? a : b));
    const frontVert = rightCrotch.vertices().find((v) => Math.abs(v.point.z - origBb.max.z) < 0.1)!;
    const rightDiagEdges = frontVert.edges().filter((e) => e.center().distanceTo(rightCrotch.center()) > 0.1);
    expect(rightDiagEdges).toHaveLength(2);
    for (const r of [10, 15.1438, 18, 25]) {
      const f = part.fillet(rightDiagEdges, r, { propagate: false });
      expect(f.isValid()).toBe(true);
      expect(f.check().some((p) => /bad orientation|zero area/i.test(p.message))).toBe(false);
    }
    for (const d of [10, 15.1438, 20]) {
      const ch = part.chamfer(rightDiagEdges, d, { propagate: false });
      expect(ch.isValid()).toBe(true);
      expect(ch.check().some((p) => /bad orientation|zero area/i.test(p.message))).toBe(false);
    }

    // Single-edge convex fillet on the upper diagonal arm meeting the top concave V-notch:
    // Forge must clip the cutter against the obstructing vertical stem wall so it never punches
    // a rectangular notch into the vertical stem at large radii (e.g. R = 17.4 mm).
    const topFrontVert = topCrotch.vertices().find((v) => Math.abs(v.point.z - origBb.max.z) < 0.1)!;
    const topFrontConvex = topFrontVert
      .edges()
      .filter((e) => e.center().distanceTo(topCrotch.center()) > 0.1 && e.convexity === 'convex');
    expect(topFrontConvex).toHaveLength(2);
    // Diagonal upper-arm edge has the larger X centroid (extends right from the V-notch).
    const diagArmEdge = topFrontConvex.reduce((a, b) => (a.center().x > b.center().x ? a : b));
    const diagFaceCenters = [...diagArmEdge.faces()].map((f) => f.center());
    const stemWallFace = [...topCrotch.faces()].find(
      (f) => !diagFaceCenters.some((c) => f.center().distanceTo(c) < 1e-3),
    )!;
    const nStemWall = stemWallFace.normalAt(topFrontVert.point);
    const stemProbe1 = topFrontVert.point
      .sub(nStemWall.mul(1.5))
      .add(new smlib.Vector(0, 2, -2));
    const stemProbe2 = topFrontVert.point
      .sub(nStemWall.mul(2.5))
      .add(new smlib.Vector(0, 4, -2));
    expect(part.classify(stemProbe1)[0]).toBe('inside');
    expect(part.classify(stemProbe2)[0]).toBe('inside');

    const singleArmFillet = part.fillet([diagArmEdge], 17.4, { propagate: false });
    expect(singleArmFillet.isValid()).toBe(true);
    expect(singleArmFillet.classify(stemProbe1)[0]).toBe('inside');
    expect(singleArmFillet.classify(stemProbe2)[0]).toBe('inside');
  });

  it('rejects corrupted SMLib trim loops in live drag preview mode and falls back to Forge cleanly', () => {
    const { Box, Cylinder, Pos } = smlib;
    // Cylinder joined to a rounded-corner tab (same topology as cylinder-boss + rounded tab):
    // at large radii near the vertical corner fillet, native SMLib corrupts the cylinder face
    // with "Face Loop has bad orientation" / "UVEdge/UVEdge Gap". Live drag preview mode must
    // still run fast `isValid()` so it rejects the corrupted solid and hands off to Forge.
    const tabRaw = Box(65, 85, 102, { align: ['max', 'center', 'min'] }).moved(Pos(12, 0, 0));
    const vertCorners = tabRaw
      .edges()
      .filter((e) => {
        const c = e.center();
        return Math.abs(c.x - (12 - 65)) < 1e-2 && Math.abs(c.z - 51) < 1e-2;
      });
    const tab = tabRaw.fillet(vertCorners, 25.8, { propagate: false });
    const cyl = Cylinder(70, 102, { align: ['center', 'center', 'min'] }).moved(Pos(67, 0, 0));
    const part = tab.fuse(cyl);
    const beforeVol = part.volume;

    // 5-edge outer tangent chain on the z=102 top face of the rounded tab (excluding the big cylinder rim).
    const topChain = part.edges().filter((e) => {
      const c = e.center();
      return Math.abs(c.z - 102) < 1e-2 && c.x < 11.5 && e.faces().some((f) => Math.abs(f.normalAt().z) < 0.5);
    });
    expect(topChain.length).toBe(5);

    const previewApi = smlib as typeof smlib & { setForgePreviewMode?: (on: boolean) => void };
    previewApi.setForgePreviewMode?.(true);
    try {
      // Smooth progression across the vertical corner radius (25.8 mm) with zero dead zone (25.4 -> 30 -> 35 mm)
      let prevVol = beforeVol;
      for (const r of [25.4, 30, 35]) {
        const filleted = part.fillet(topChain, r, { propagate: true });
        expect(filleted.isValid()).toBe(true);
        expect(filleted.volume).toBeGreaterThan(beforeVol * 0.95);
        expect(filleted.volume).toBeLessThan(prevVol);
        prevVol = filleted.volume;
      }

      // Single-edge non-tangent Circular, G2, G3, and Custom fillets at R=18mm:
      // must terminate cleanly along the curved cylinder wall (never punch a flat notch into the cylinder)
      const straightEdge = topChain.find((e) => e.geomType === 'line' && Math.abs(e.center().y - 42.5) < 1e-2)!;
      expect(straightEdge).toBeDefined();
      // Point inside the big cylinder (center=(67,0), R=70) near z=98, y=35, x=8 -> dist = hypot(59,35) = 68.6 < 70
      const insideCylProbe = new smlib.Vector(8, 35, 98);
      expect(part.classify(insideCylProbe)[0]).toBe('inside');
      for (const opts of [
        { propagate: false },
        { propagate: false, continuity: 'G2' as const },
        { propagate: false, continuity: 'G3' as const },
        { propagate: false, continuity: 'G2' as const, fullness: 1.4 },
      ]) {
        const f = part.fillet([straightEdge], 18, opts);
        expect(f.isValid()).toBe(true);
        expect(f.volume).toBeLessThan(beforeVol);
        expect(f.classify(insideCylProbe)[0]).toBe('inside');
      }
    } finally {
      previewApi.setForgePreviewMode?.(false);
    }
  });

  it('keeps a continuous flat bridge at medium radii and removes the pie-slice wedge at large radii on a 6-edge cylinder+tab outer loop', () => {
    const { Box, Cylinder, Pos, Vector } = smlib;
    const tabRaw = Box(65, 85, 102, { align: ['max', 'center', 'min'] }).moved(Pos(12, 0, 0));
    const vertCorners = tabRaw
      .edges()
      .filter((e) => {
        const c = e.center();
        return Math.abs(c.x - (12 - 65)) < 1e-2 && Math.abs(c.z - 51) < 1e-2;
      });
    const tab = tabRaw.fillet(vertCorners, 25.8, { propagate: false });
    const cyl = Cylinder(70, 102, { align: ['center', 'center', 'min'] }).moved(Pos(67, 0, 0));
    const part = tab.fuse(cyl);

    const allTopEdges = part
      .edges()
      .filter((e) => Math.abs(e.center().z - 102) < 1e-2 && e.convexity === 'convex');
    expect(allTopEdges.length).toBeGreaterThanOrEqual(6);

    // Small/medium radius (r = 20.68): full outer loop succeeds cleanly
    const r20 = part.fillet(allTopEdges, 20.68, { propagate: false });
    expect(r20.isValid()).toBe(true);

    // Medium radius (r = 39 < half tab width 42.5):
    // Flat top bridge between cylinder and tab stays intact, while the corner inside the
    // bridge sector is smoothly filleted (no sticking-out corner wedge).
    const r39 = part.fillet(allTopEdges, 39, { propagate: false });
    expect(r39.isValid()).toBe(true);
    expect(r39.classify(new Vector(15, 0, 100))[0]).toBe('inside');
    expect(r39.classify(new Vector(15, 0, 101.8))[0]).toBe('inside');
    expect(r39.classify(new Vector(67, 0, 101.8))[0]).toBe('inside');
    expect(r39.classify(new Vector(15, 32.5, 100))[0]).toBe('outside');

    // Large radius (r = 54.73): cylinder flat-top circle (r_core = 15.27) stays completely
    // unbroken with zero inverted crescent cuts, while the bridge wedge is removed.
    const r55 = part.fillet(allTopEdges, 54.73, { propagate: false });
    expect(r55.isValid()).toBe(true);
    expect(r55.classify(new Vector(67 - 10, 0, 101.8))[0]).toBe('inside');
    expect(r55.classify(new Vector(67 + 10, 0, 101.8))[0]).toBe('inside');
    expect(r55.classify(new Vector(67, 10, 101.8))[0]).toBe('inside');
    expect(r55.classify(new Vector(67, -10, 101.8))[0]).toBe('inside');
    expect(r55.classify(new Vector(35, 0, 101.5))[0]).toBe('outside');
    expect(r55.classify(new Vector(35, 0, 100))[0]).toBe('inside');

    // Very large radius (r = 60.6 > half tab width 42.5):
    // The 75-degree pie-slice wedge on top of the cylinder is completely removed.
    const r60 = part.fillet(allTopEdges, 60.6, { propagate: false });
    expect(r60.isValid()).toBe(true);
    expect(r60.classify(new Vector(35, 0, 100))[0]).toBe('outside');
    expect(r60.classify(new Vector(25, 17, 100))[0]).toBe('outside');
    expect(r60.classify(new Vector(67, 0, 101.8))[0]).toBe('inside');
  });

  it('fillets a concave chain on a flush-width angled rounded hook that pinches tangentially into the side walls', () => {
    const { Box, Polygon, Plane, Vector } = smlib;
    const plate = Box(50, 100, 20, { align: ['center', 'center', 'min'] });
    // Angled hook arm in YZ plane, extruded across the full 50mm plate width (x in [-25, 25])
    const arm = Polygon([
      [-50, 20],
      [-8.766872, 69.139729],
      [6.554017, 56.283977],
      [-23.89, 20],
    ])
      .on(new Plane(new Vector(-25, 0, 0), new Vector(0, 1, 0), new Vector(1, 0, 0)))
      .extrude(50) as smlib.Part;
    // Round the two upper side edges of the hook arm (flush at x = ±25)
    const armUpperSideEdges = arm
      .edges()
      .filter(
        (e) =>
          e.convexity === 'convex' &&
          Math.abs(Math.abs(e.center().x) - 25) < 0.1 &&
          e.center().y > -20 &&
          e.center().z > 25 &&
          e.length > 30,
      );
    expect(armUpperSideEdges.length).toBe(2);
    const roundedArm = arm.fillet(armUpperSideEdges, 14.4, { propagate: false });
    const hook = plate.fuse(roundedArm);
    const beforeVol = hook.volume;

    // Concave 3-edge chain on z = 20 (two ellipses pinching tangentially into x = ±25 + flat top bridge)
    const z20Concave = hook
      .edges()
      .filter((e) => e.convexity === 'concave' && Math.abs(e.center().z - 20) < 0.05);
    expect(z20Concave.length).toBe(3);

    for (const r of [1, 4.9625]) {
      const filleted = hook.fillet(z20Concave, r, { propagate: true });
      expect(filleted.isValid()).toBe(true);
      expect([...filleted.solids()].length).toBe(1);
      expect(filleted.volume).toBeGreaterThan(beforeVol + r * r * 30);
      // Must stay flush within x in [-25, 25] and y >= -50 (no pad or fillet overhang)
      const bb = filleted.bbox();
      expect(bb.min.x).toBeGreaterThanOrEqual(-25.02);
      expect(bb.max.x).toBeLessThanOrEqual(25.02);
      expect(bb.min.y).toBeGreaterThanOrEqual(-50.02);
    }
  });

  it('rounds convex Cylinder x Plane arcs clipped by flat walls and countersinks without inverting', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { Box, Cylinder, Cone } = smlib;
    const base = Cylinder(74, 6.5)
      .translate(0, 0, 1.5 + 3.25)
      .intersect(Box(160, 60, 20).translate(0, 0, 5));
    const hole = (cx: number) =>
      Cylinder(5, 10)
        .translate(cx, 0, 5)
        .fuse(Cone(5, 8, 3.05).translate(cx, 0, 5 + 3.05 / 2));
    const part = base.cut(hole(-68)).cut(hole(68));
    const beforeVol = part.volume;
    const tbl = adapter.index(part as never);
    const rimNames = [...tbl.edges.values()]
      .filter((item) => {
        if (item.signature.geomType !== 'circle') return false;
        const [x, y, z] = item.signature.centroid;
        return Math.abs(z - 8) < 0.05 && Math.hypot(x, y) > 70;
      })
      .map((item) => item.name);
    expect(rimNames.length).toBe(4);

    const { part: filleted } = adapter.filletNamedEdges(part as never, 4, rimNames, 'f_rim');
    expect(filleted.isValid()).toBe(true);
    expect([...filleted.solids()].length).toBe(1);
    expect(filleted.volume).toBeLessThan(beforeVol - 300);
    const bb = filleted.bbox();
    expect(bb.min.x).toBeGreaterThanOrEqual(-74.05);
    expect(bb.max.x).toBeLessThanOrEqual(74.05);
    expect(bb.min.y).toBeGreaterThanOrEqual(-30.05);
    expect(bb.max.y).toBeLessThanOrEqual(30.05);
    expect(bb.min.z).toBeGreaterThanOrEqual(1.45);
    expect(bb.max.z).toBeLessThanOrEqual(8.05);
  });

  it('builds tip-sliding skewed Custom fillets with fixed chord setbacks on straight and circular edges', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { Box, Cylinder } = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    // 1. Straight planar box edge: skew = +0.6 vs -0.6 keeps both face setbacks fixed at R = 5 mm
    //    while sliding the arc tip sideways by > 0.8 mm between +0.6 and -0.6.
    const box = Box(40, 30, 20, { align: ['center', 'center', 'min'] });
    const boxTbl = adapter.index(box as never);
    const topFront = [...boxTbl.edges.values()].find((item) => {
      const [, y, z] = item.signature.centroid;
      return Math.abs(z - 20) < 0.05 && Math.abs(y + 15) < 0.05;
    });
    expect(topFront).toBeDefined();
    const { part: skewedPos } = adapter.filletNamedEdges(box as never, 5, [topFront!.name], 'f_skew_pos', {
      continuity: 'custom',
      fullness: 1.0,
      skew: 0.6,
    });
    const { part: skewedNeg } = adapter.filletNamedEdges(box as never, 5, [topFront!.name], 'f_skew_neg', {
      continuity: 'custom',
      fullness: 1.0,
      skew: -0.6,
    });
    expect(skewedPos.isValid()).toBe(true);
    expect(skewedNeg.isValid()).toBe(true);
    const posBlend = [...skewedPos.faces()].find((f) => f.geomType !== 'plane');
    const negBlend = [...skewedNeg.faces()].find((f) => f.geomType !== 'plane');
    expect(posBlend).toBeDefined();
    expect(negBlend).toBeDefined();
    const pb = posBlend!.bbox();
    const nb = negBlend!.bbox();
    // Both setbacks stay fixed at R = 5 mm regardless of skew (within G2 tangent-kiss trim tolerance)
    expect(pb.max.y - pb.min.y).toBeGreaterThan(4.75);
    expect(pb.max.y - pb.min.y).toBeLessThanOrEqual(5.05);
    expect(pb.max.z - pb.min.z).toBeGreaterThan(4.75);
    expect(pb.max.z - pb.min.z).toBeLessThanOrEqual(5.05);
    expect(nb.max.y - nb.min.y).toBeGreaterThan(4.75);
    expect(nb.max.y - nb.min.y).toBeLessThanOrEqual(5.05);
    expect(nb.max.z - nb.min.z).toBeGreaterThan(4.75);
    expect(nb.max.z - nb.min.z).toBeLessThanOrEqual(5.05);
    // Tip (point of maximum curvature along the profile curve) shifts dramatically (> 1.0 mm) between +0.6 and -0.6
    const peakOf = (curve: { pointAt(t: number): { y: number; z: number } }) => {
      let bestK = -1;
      let bestP = curve.pointAt(0.5);
      for (let i = 2; i < 38; i++) {
        const p0 = curve.pointAt((i - 1) / 40);
        const p = curve.pointAt(i / 40);
        const p1 = curve.pointAt((i + 1) / 40);
        const dy1 = p.y - p0.y, dz1 = p.z - p0.z;
        const dy2 = p1.y - p.y, dz2 = p1.z - p.z;
        const ang = Math.abs(Math.atan2(dy1 * dz2 - dz1 * dy2, dy1 * dy2 + dz1 * dz2));
        const k = ang / Math.max(1e-6, Math.hypot(dy1, dz1));
        if (k > bestK) { bestK = k; bestP = p; }
      }
      return bestP;
    };
    const posCurve = [...posBlend!.edges()].find((e) => e.geomType !== 'line');
    const negCurve = [...negBlend!.edges()].find((e) => e.geomType !== 'line');
    expect(posCurve).toBeDefined();
    expect(negCurve).toBeDefined();
    const posPeak = peakOf(posCurve!);
    const negPeak = peakOf(negCurve!);
    expect(Math.abs(posPeak.y - negPeak.y)).toBeGreaterThan(0.45);
    expect(Math.abs(posPeak.z - negPeak.z)).toBeGreaterThan(0.45);
    expect(Math.hypot(posPeak.y - negPeak.y, posPeak.z - negPeak.z)).toBeGreaterThan(1.0);

    // Verify strictly convex (zero S-curve inversions) and smooth (no sharp kinks) across low/high Weight + Skew
    for (const [wTest, skTest] of [
      [0.3, 0],
      [0.3, 0.7],
      [1.65, 0],
      [1.65, 0.7],
    ] as const) {
      const { part: pTest } = adapter.filletNamedEdges(box as never, 5, [topFront!.name], 'f_convex_chk', {
        continuity: 'custom',
        fullness: wTest,
        skew: skTest,
      });
      expect(pTest.isValid()).toBe(true);
      const bFace = [...pTest.faces()].find((f) => f.geomType !== 'plane')!;
      const curve = [...bFace.edges()].find((e) => e.geomType !== 'line')!;
      let sign = 0;
      for (let i = 1; i < 30; i++) {
        const p0 = curve.pointAt((i - 1) / 30);
        const p = curve.pointAt(i / 30);
        const p1 = curve.pointAt((i + 1) / 30);
        const dy1 = p.y - p0.y, dz1 = p.z - p0.z;
        const dy2 = p1.y - p.y, dz2 = p1.z - p.z;
        const cross = dy1 * dz2 - dz1 * dy2;
        if (Math.abs(cross) > 1e-6) {
          const s = Math.sign(cross);
          if (sign === 0) sign = s;
          else expect(s).toBe(sign); // Never flips curvature sign (never inverted!)
        }
        const cosTurn = (dy1 * dy2 + dz1 * dz2) / Math.max(1e-9, Math.hypot(dy1, dz1) * Math.hypot(dy2, dz2));
        expect(cosTurn).toBeGreaterThan(0.92); // Smooth turning angle (< 23° per 1/30th step -> zero sharp kinks!)
      }
    }

    // 2. Circular cylinder top rim with skew = -0.5 keeps setbacks fixed at R = 5 mm
    const cyl = Cylinder(20, 30, { align: ['center', 'center', 'min'] });
    const cylTbl = adapter.index(cyl as never);
    const topRim = [...cylTbl.edges.values()].find(
      (item) => item.signature.geomType === 'circle' && Math.abs(item.signature.centroid[2] - 30) < 0.05,
    );
    expect(topRim).toBeDefined();
    const { part: skewedCyl } = adapter.filletNamedEdges(cyl as never, 5, [topRim!.name], 'f_skew_cyl', {
      continuity: 'custom',
      fullness: 1.0,
      skew: -0.5,
    });
    expect(skewedCyl.isValid()).toBe(true);
    expect(skewedCyl.volume).toBeGreaterThan(0);
    expect(skewedCyl.volume).toBeLessThan(cyl.volume);
    const cylBlend = [...skewedCyl.faces()].find((f) => f.geomType !== 'plane' && f.geomType !== 'cylinder');
    expect(cylBlend).toBeDefined();
    const cb = cylBlend!.bbox();
    expect(cb.max.z - cb.min.z).toBeCloseTo(5, 1);
  });

  it('builds Two-Distance asymmetric fillets across Circ, G2, G3, and Custom profiles on straight and circular edges', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { Box, Cylinder } = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    // 1. Straight planar box edge with d1 = 8 mm, d2 = 3 mm across all profile modes
    const box = Box(40, 30, 20, { align: ['center', 'center', 'min'] });
    const boxTbl = adapter.index(box as never);
    const topFront = [...boxTbl.edges.values()].find((item) => {
      const [, y, z] = item.signature.centroid;
      return Math.abs(z - 20) < 0.05 && Math.abs(y + 15) < 0.05;
    });
    expect(topFront).toBeDefined();

    for (const [label, opts] of [
      ['circular', { continuity: 'circular' as const }],
      ['G2', { continuity: 'G2' as const }],
      ['G3', { continuity: 'G3' as const }],
      ['custom', { continuity: 'custom' as const, fullness: 1.25, skew: 0.35 }],
    ] as const) {
      const { part } = adapter.filletNamedEdges(box as never, 8, [topFront!.name], `f_2d_${label}`, {
        filletType: 'twoDistances',
        distance2: 3,
        ...opts,
      });
      expect(part.isValid()).toBe(true);
      expect(part.volume).toBeGreaterThan(0);
      expect(part.volume).toBeLessThan(box.volume);
      const blend = [...part.faces()].find((f) => f.geomType !== 'plane');
      expect(blend).toBeDefined();
      const bb = blend!.bbox();
      const spans = [bb.max.y - bb.min.y, bb.max.z - bb.min.z].sort((a, b) => a - b);
      // Shorter leg ~3 mm, longer leg ~8 mm (within G2/G3 tangent-kiss tolerance)
      expect(spans[0]).toBeGreaterThan(2.5);
      expect(spans[0]).toBeLessThanOrEqual(3.05);
      expect(spans[1]).toBeGreaterThan(7.2);
      expect(spans[1]).toBeLessThanOrEqual(8.05);
    }

    // 2. Circular cylinder top rim with d1 = 7 mm (radial), d2 = 3 mm (vertical)
    const cyl = Cylinder(20, 30, { align: ['center', 'center', 'min'] });
    const cylTbl = adapter.index(cyl as never);
    const topRim = [...cylTbl.edges.values()].find(
      (item) => item.signature.geomType === 'circle' && Math.abs(item.signature.centroid[2] - 30) < 0.05,
    );
    expect(topRim).toBeDefined();
    const { part: cyl2d } = adapter.filletNamedEdges(cyl as never, 7, [topRim!.name], 'f_2d_cyl', {
      filletType: 'twoDistances',
      distance2: 3,
      continuity: 'circular',
    });
    expect(cyl2d.isValid()).toBe(true);
    expect(cyl2d.volume).toBeGreaterThan(0);
    expect(cyl2d.volume).toBeLessThan(cyl.volume);
    const cylBlend = [...cyl2d.faces()].find((f) => f.geomType !== 'plane' && f.geomType !== 'cylinder');
    expect(cylBlend).toBeDefined();
    const cb = cylBlend!.bbox();
    expect(cb.max.z - cb.min.z).toBeCloseTo(3, 1);
  });

  it('solves 16-edge top+bottom over-center fillets and rejects colliding overlaps rapidly on rounded prisms', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const { Box } = smlib;

    // 1. 100 x 90 x 116 rounded-corner prism (r_vert = 20 mm) with all 16 top + bottom rim edges
    //    filleted at over-center r = 30 mm (both preview and full commit).
    const tallBox = Box(100, 90, 116);
    const tallVertEdges = [...tallBox.edges()].filter((e) => Math.abs(e.start.z - e.end.z) > 100);
    const tallPrism = tallBox.fillet(tallVertEdges, 20);
    const tallTbl = adapter.index(tallPrism as never);
    const tallRimNames = [...tallTbl.edges.values()]
      .filter((item) => Math.abs(item.signature.centroid[2]) > 55)
      .map((item) => item.name);
    expect(tallRimNames).toHaveLength(16);

    const tCommitStart = performance.now();
    const { part: tallFilleted } = adapter.filletNamedEdges(tallPrism as never, 30, tallRimNames, 'f_rim30');
    const commitMs = performance.now() - tCommitStart;
    expect(tallFilleted.isValid()).toBe(true);
    expect(tallFilleted.volume).toBeLessThan(tallPrism.volume - 40000);
    // Guard against multi-minute hangs while allowing parallel CI CPU contention.
    expect(commitMs).toBeLessThan(25000);

    // 2. 35 x 35 x 25 rounded-corner prism (r_vert = 8 mm) where top + bottom r = 15 mm fillets
    //    collide across the 25 mm height: must reject fast without cascading 5x retries into a multi-minute hang.
    const shortBox = Box(35, 35, 25);
    const shortVertEdges = [...shortBox.edges()].filter((e) => Math.abs(e.start.z - e.end.z) > 20);
    const shortPrism = shortBox.fillet(shortVertEdges, 8);
    const shortTbl = adapter.index(shortPrism as never);
    const shortRimNames = [...shortTbl.edges.values()]
      .filter((item) => Math.abs(item.signature.centroid[2]) > 11)
      .map((item) => item.name);
    expect(shortRimNames).toHaveLength(16);

    const tFailStart = performance.now();
    expect(() =>
      adapter.withPreviewIndexMode(() =>
        adapter.filletNamedEdges(shortPrism as never, 15, shortRimNames, 'preview_fillet', {
          exactPreview: false,
        }),
      ),
    ).toThrow();
    const failMs = performance.now() - tFailStart;
    // Guard against cascading retry hangs while allowing parallel CI CPU contention.
    expect(failMs).toBeLessThan(15000);
  });

  it('supports per-edge swapped two-distance fillets on single, opposite, and adjacent box edges', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const box = adapter.createBox('box', 30, 30, 20);
    const tbl = box.nameTable;
    const topEdges = [...tbl.edges.values()].filter((item) => item.name.includes('box/cap.end'));
    expect(topEdges).toHaveLength(4);

    // 1. Single edge: swapped: [false] vs swapped: [true] actually flips which leg is 8 mm vs 2 mm
    const e0 = topEdges[0]!;
    const { part: pNorm } = adapter.filletNamedEdges(box.shape, 8, [e0.name], 'f_norm', {
      filletType: 'twoDistances',
      distance2: 2,
      swapped: [false],
    });
    const { part: pSwap } = adapter.filletNamedEdges(box.shape, 8, [e0.name], 'f_swap', {
      filletType: 'twoDistances',
      distance2: 2,
      swapped: [true],
    });
    expect(pNorm.isValid()).toBe(true);
    expect(pSwap.isValid()).toBe(true);
    const blendNorm = [...pNorm.faces()].find((f) => f.geomType !== 'plane')!;
    const blendSwap = [...pSwap.faces()].find((f) => f.geomType !== 'plane')!;
    const zSpanNorm = blendNorm.bbox().max.z - blendNorm.bbox().min.z;
    const zSpanSwap = blendSwap.bbox().max.z - blendSwap.bbox().min.z;
    expect(Math.abs(zSpanNorm - zSpanSwap)).toBeGreaterThan(4.5);

    // 2. Two opposite top edges with mixed swapped: [false, true]
    const eOpp = topEdges.find(
      (item) =>
        item.name !== e0.name &&
        Math.hypot(
          item.signature.centroid[0] - e0.signature.centroid[0],
          item.signature.centroid[1] - e0.signature.centroid[1],
        ) > 25,
    )!;
    expect(eOpp).toBeDefined();
    const { part: pOpp } = adapter.filletNamedEdges(box.shape, 7, [e0.name, eOpp.name], 'f_opp', {
      filletType: 'twoDistances',
      distance2: 2,
      swapped: [false, true],
    });
    expect(pOpp.isValid()).toBe(true);
    const oppBlends = [...pOpp.faces()].filter((f) => f.geomType !== 'plane');
    expect(oppBlends).toHaveLength(2);
    const oppZSpans = oppBlends.map((f) => f.bbox().max.z - f.bbox().min.z).sort((a, b) => a - b);
    expect(oppZSpans[0]).toBeCloseTo(2, 0);
    expect(oppZSpans[1]).toBeCloseTo(7, 0);

    // 3. Two adjacent top edges with mixed swapped: [false, true]
    const eAdj = topEdges.find((item) => item.name !== e0.name && item.name !== eOpp.name)!;
    expect(eAdj).toBeDefined();
    const { part: pAdj } = adapter.filletNamedEdges(box.shape, 6, [e0.name, eAdj.name], 'f_adj', {
      filletType: 'twoDistances',
      distance2: 2,
      swapped: [false, true],
    });
    expect(pAdj.isValid()).toBe(true);
    expect(pAdj.volume).toBeLessThan(30 * 30 * 20 - 100);
  });
});
