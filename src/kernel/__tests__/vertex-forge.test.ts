import { describe, expect, it } from 'vitest';
import * as smlib from '@classcad/smlibwasm';
import { applyVertexChamfer, applyVertexFillet } from '../vertexForge';

function makePyramid(sides: number, baseRadius: number, height: number): smlib.Part {
  const { Box, Line, Plane, Vector, Wire } = smlib;
  // Build a regular N-sided pyramid by cutting N slanted half-space planes from a tall prism
  const pts: [number, number, number][] = Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * Math.PI * 2;
    return [Math.cos(a) * baseRadius, Math.sin(a) * baseRadius, 0];
  });
  let solid: smlib.Part = new Wire(pts.map((p, i) => Line(p, pts[(i + 1) % sides]!)))
    .toSketch()
    .extrude(height);
  const apex = new Vector(0, 0, height);
  const sz = Math.max(baseRadius, height) * 6;
  for (let i = 0; i < sides; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % sides]!;
    const va = new Vector(a[0], a[1], 0);
    const vb = new Vector(b[0], b[1], 0);
    // Outward normal of the slanted triangle (va, vb, apex)
    const e1 = vb.sub(va);
    const e2 = apex.sub(va);
    let n = e1.cross(e2).normalized();
    if (n.dot(va.add(vb).mul(0.5)) < 0) n = n.neg();
    const xDir = e1.normalized();
    const plane = new Plane(apex, xDir, n);
    const clipper = Box(sz, sz, sz, { align: ['center', 'center', 'min'] }).on(plane);
    solid = solid.cut(clipper);
  }
  return solid;
}

describe('Kernos Forge vertex chamfer & vertex fillet', () => {
  it('chamfers and rounds a 3-plane cube corner (dome & smooth)', () => {
    const cube = smlib.Box(60, 60, 60, { align: ['min', 'min', 'min'] });
    const corner: [number, number, number] = [60, 60, 60];

    const ch = applyVertexChamfer(smlib, cube, corner, 12);
    expect(ch.isValid({ strict: true })).toBe(true);
    expect(ch.check()).toHaveLength(0);
    // Exact tetrahedron volume removed: d^3 / 6 = 1728 / 6 = 288
    expect(cube.volume - ch.volume).toBeCloseTo((12 * 12 * 12) / 6, 1);

    const dome = applyVertexFillet(smlib, cube, corner, 10, 'dome');
    expect(dome.isValid({ strict: true })).toBe(true);
    expect(dome.check()).toHaveLength(0);
    expect(dome.volume).toBeLessThan(cube.volume);
    // Single seamless spherical cap: cube (6) + 1 sphere = 7 faces total!
    expect(dome.faces().length).toBe(7);
    expect([...dome.faces()].filter((f) => f.geomType === 'sphere').length).toBe(1);
  });

  it('rounds a sharp 35-degree acute K-like corner into 1 seamless spherical cap', () => {
    const { Line, Wire } = smlib;
    // Extruded wedge with a sharp 35-degree tip at (50, 30, 12)
    const wedge = new Wire([
      Line([0, 0, 0], [50, 30, 0]),
      Line([50, 30, 0], [0, 30, 0]),
      Line([0, 30, 0], [0, 0, 0]),
    ])
      .toSketch()
      .extrude(12);
    const tip: [number, number, number] = [50, 30, 12];

    const dome = applyVertexFillet(smlib, wedge, tip, 8, 'dome');
    expect(dome.isValid({ strict: true })).toBe(true);
    expect(dome.check()).toHaveLength(0);
    expect(dome.volume).toBeLessThan(wedge.volume);
    // Wedge (5 faces) + 1 single seamless sphere cap = 6 faces total!
    expect(dome.faces().length).toBe(6);
    expect([...dome.faces()].filter((f) => f.geomType === 'sphere').length).toBe(1);
  });

  it('chamfers and rounds a 4-sided pyramid pointy tip', () => {
    const pyr = makePyramid(4, 30, 50);
    const apex: [number, number, number] = [0, 0, 50];

    const ch = applyVertexChamfer(smlib, pyr, apex, 10);
    expect(ch.isValid({ strict: true })).toBe(true);
    expect(ch.check()).toHaveLength(0);
    expect(ch.bbox().max.z).toBeCloseTo(40, 2);

    const dome = applyVertexFillet(smlib, pyr, apex, 8, 'dome');
    expect(dome.isValid({ strict: true })).toBe(true);
    expect(dome.check()).toHaveLength(0);
    expect(dome.bbox().max.z).toBeLessThan(50);
    expect([...dome.faces()].some((f) => f.geomType !== 'plane')).toBe(true);
  });

  it('chamfers and rounds a 6-sided hexagonal pyramid pointy tip', () => {
    const hexPyr = makePyramid(6, 30, 50);
    const apex: [number, number, number] = [0, 0, 50];

    const ch = applyVertexChamfer(smlib, hexPyr, apex, 10);
    expect(ch.isValid({ strict: true })).toBe(true);
    expect(ch.check()).toHaveLength(0);
    expect(ch.bbox().max.z).toBeCloseTo(40, 2);

    const dome = applyVertexFillet(smlib, hexPyr, apex, 8, 'dome');
    expect(dome.isValid({ strict: true })).toBe(true);
    expect(dome.check()).toHaveLength(0);
    expect([...dome.faces()].some((f) => f.geomType !== 'plane')).toBe(true);
  });

  it('rounds obtuse corners (> 90 deg) cleanly without manifold errors', () => {
    const { Line, Wire } = smlib;
    const hexPts: [number, number, number][] = Array.from({ length: 6 }, (_, i) => [
      Math.cos((i / 6) * Math.PI * 2) * 30,
      Math.sin((i / 6) * Math.PI * 2) * 30,
      0,
    ]);
    const hex = new Wire(hexPts.map((p, i) => Line(p, hexPts[(i + 1) % 6]!))).toSketch().extrude(20);
    const hexRes = applyVertexFillet(smlib, hex, [30, 0, 20], 6);
    expect(hexRes.isValid({ strict: true })).toBe(true);
    expect(hexRes.check()).toHaveLength(0);
    expect(hexRes.faces().length).toBe(hex.faces().length + 1);

    const decPts: [number, number, number][] = Array.from({ length: 10 }, (_, i) => [
      Math.cos((i / 10) * Math.PI * 2) * 40,
      Math.sin((i / 10) * Math.PI * 2) * 40,
      0,
    ]);
    const dec = new Wire(decPts.map((p, i) => Line(p, decPts[(i + 1) % 10]!))).toSketch().extrude(20);
    const decRes = applyVertexFillet(smlib, dec, [40, 0, 20], 6);
    expect(decRes.isValid({ strict: true })).toBe(true);
    expect(decRes.check()).toHaveLength(0);
    expect(decRes.faces().length).toBe(dec.faces().length + 1);
  });

  it('localizes vertex fillet & chamfer so nearby arms across a gap are never clipped', () => {
    const { Line, Wire } = smlib;
    // U-shaped solid with a 4mm gap between two arms
    const u = new Wire([
      Line([0, 0, 0], [50, 0, 0]),
      Line([50, 0, 0], [50, 40, 0]),
      Line([50, 40, 0], [26, 40, 0]),
      Line([26, 40, 0], [26, 15, 0]),
      Line([26, 15, 0], [22, 15, 0]),
      Line([22, 15, 0], [22, 40, 0]),
      Line([22, 40, 0], [0, 40, 0]),
      Line([0, 40, 0], [0, 0, 0]),
    ])
      .toSketch()
      .extrude(15);

    const fil = applyVertexFillet(smlib, u, [22, 40, 15], 5);
    expect(fil.isValid({ strict: true })).toBe(true);
    expect(fil.check()).toHaveLength(0);
    expect(fil.faces().length).toBe(u.faces().length + 1);
    // Opposite arm at x=26..50 must be completely untouched (volume loss < 20 mm^3)
    expect(u.volume - fil.volume).toBeLessThan(20);

    const ch = applyVertexChamfer(smlib, u, [22, 40, 15], 5);
    expect(ch.isValid({ strict: true })).toBe(true);
    expect(ch.check()).toHaveLength(0);
    expect(ch.faces().length).toBe(u.faces().length + 1);
    expect(u.volume - ch.volume).toBeCloseTo((5 * 5 * 5) / 6, 1);
  });

  it('tilts the cut angle cleanly when a custom cutAxis is steered', () => {
    const cube = smlib.Box(60, 60, 60, { align: ['min', 'min', 'min'] });
    const corner: [number, number, number] = [60, 60, 60];
    // Tilt strongly toward +Z (shallow top, steep sides)
    const tiltedAxis: [number, number, number] = [0.28, 0.28, 0.92];

    const fil = applyVertexFillet(smlib, cube, corner, 10, 'dome', tiltedAxis);
    expect(fil.isValid({ strict: true })).toBe(true);
    expect(fil.check()).toHaveLength(0);
    expect(fil.faces().length).toBe(7);

    const ch = applyVertexChamfer(smlib, cube, corner, 10, tiltedAxis);
    expect(ch.isValid({ strict: true })).toBe(true);
    expect(ch.check()).toHaveLength(0);
    expect(ch.faces().length).toBe(7);
    const tiltedFace = [...ch.faces()].find((f) => f.normalAt(f.center()).z > 0.7 && f.normalAt(f.center()).z < 0.99);
    expect(tiltedFace).toBeDefined();

    // Explicit differential per-edge setbacks [d1, d2, d3]
    const diffCh = applyVertexChamfer(smlib, cube, corner, 10, { edgeDistances: [15, 10, 6] });
    expect(diffCh.isValid({ strict: true })).toBe(true);
    expect(diffCh.check()).toHaveLength(0);
    expect(cube.volume - diffCh.volume).toBeCloseTo((15 * 10 * 6) / 6, 1);

    const diffFil = applyVertexFillet(smlib, cube, corner, 10, 'dome', { edgeDistances: [15, 10, 6] });
    expect(diffFil.isValid({ strict: true })).toBe(true);
    expect(diffFil.check()).toHaveLength(0);
    expect(diffFil.faces().length).toBe(7);
  });

  it('fills concave (inner) 3D corners with flat chamfer gusset or smooth spherical scoop', () => {
    const outer = smlib.Box(60, 60, 60, { align: ['min', 'min', 'min'] });
    const cutout = smlib.Box(35, 35, 35, { align: ['min', 'min', 'min'] }).moved(smlib.Pos(25, 25, 25));
    const pocket = outer.cut(cutout);
    const innerCorner: [number, number, number] = [25, 25, 25];

    const ch = applyVertexChamfer(smlib, pocket, innerCorner, 10);
    expect(ch.isValid({ strict: true })).toBe(true);
    expect(ch.check()).toHaveLength(0);
    expect(ch.faces().length).toBe(pocket.faces().length + 1);
    expect(ch.volume - pocket.volume).toBeCloseTo((10 * 10 * 10) / 6, 1);

    const fil = applyVertexFillet(smlib, pocket, innerCorner, 10);
    expect(fil.isValid({ strict: true })).toBe(true);
    expect(fil.check()).toHaveLength(0);
    expect(fil.faces().length).toBe(pocket.faces().length + 1);
    expect([...fil.faces()].filter((f) => f.geomType === 'sphere').length).toBe(1);
    expect(fil.volume).toBeGreaterThan(pocket.volume);

    const diffFil = applyVertexFillet(smlib, pocket, innerCorner, 10, 'dome', { edgeDistances: [14, 10, 6] });
    expect(diffFil.isValid({ strict: true })).toBe(true);
    expect(diffFil.check()).toHaveLength(0);
    expect(diffFil.volume).toBeGreaterThan(pocket.volume);

    // Strongly stretched concave corner (exact proportions from user test: 6.65 / 13.67 / 5.65)
    const stretchedConcave = applyVertexFillet(smlib, pocket, innerCorner, 5, 'dome', {
      edgeDistances: [6.65, 13.67, 5.65],
    });
    expect(stretchedConcave.isValid({ strict: true })).toBe(true);
    expect(stretchedConcave.check()).toHaveLength(0);
    expect(stretchedConcave.faces().length).toBe(pocket.faces().length + 1);

    // Strongly skewed convex corner (exact proportions from user test: 12.717 / 14.271 / 7.2)
    // Must leave ZERO floating tip shards (exact 1 solid, 7 faces)
    const skewedConvex = applyVertexFillet(smlib, outer, [60, 60, 60], 14, 'dome', {
      edgeDistances: [12.717, 14.271, 7.2],
    });
    expect(skewedConvex.isValid({ strict: true })).toBe(true);
    expect(skewedConvex.check()).toHaveLength(0);
    expect(skewedConvex.faces().length).toBe(7);

    // Long stretched edge snapped to exact endpoint (30 / 8.415 / 20.584):
    // spherical cap boundary must reach within 0.15 mm of the snapped endpoint
    const snappedEnd = applyVertexFillet(smlib, outer, [60, 60, 60], 10, 'dome', {
      edgeDirs: [
        [-1, 0, 0],
        [0, -1, 0],
        [0, 0, -1],
      ],
      edgeDistances: [30, 8.415, 20.584],
    });
    expect(snappedEnd.isValid({ strict: true })).toBe(true);
    expect(snappedEnd.check()).toHaveLength(0);
    expect(snappedEnd.faces().length).toBe(7);
    const spFace = [...snappedEnd.faces()].find((f) => f.geomType === 'sphere')!;
    const minDistToSnap = Math.min(
      ...[...spFace.vertices()].map((v) => v.point.sub(new smlib.Vector(30, 60, 60)).length),
    );
    expect(minDistToSnap).toBeLessThan(1e-3);
  });

  it('clips concave vertex fillet and chamfer flush at outer rims when dragged past cutout edges', () => {
    const outer = smlib.Box(60, 60, 60, { align: ['min', 'min', 'min'] });
    // Asymmetric corner cutout: 35 mm along X & Y, only 15 mm tall along Z
    const cutout = smlib.Box(35, 35, 15, { align: ['min', 'min', 'min'] }).moved(smlib.Pos(25, 25, 45));
    const pocket = outer.cut(cutout);
    const innerCorner: [number, number, number] = [25, 25, 45];

    const assertFlushInsideCube = (part: smlib.Part) => {
      expect(part.isValid({ strict: true })).toBe(true);
      expect(part.check()).toHaveLength(0);
      const bb = part.bbox();
      expect(bb.min.x).toBeGreaterThanOrEqual(-1e-3);
      expect(bb.min.y).toBeGreaterThanOrEqual(-1e-3);
      expect(bb.min.z).toBeGreaterThanOrEqual(-1e-3);
      expect(bb.max.x).toBeLessThanOrEqual(60 + 1e-3);
      expect(bb.max.y).toBeLessThanOrEqual(60 + 1e-3);
      expect(bb.max.z).toBeLessThanOrEqual(60 + 1e-3);
    };

    // 1. Exact knife-edge (r === L_Z = 15)
    const filExact = applyVertexFillet(smlib, pocket, innerCorner, 15);
    assertFlushInsideCube(filExact);
    expect(filExact.volume).toBeGreaterThan(pocket.volume);
    expect(filExact.volume).toBeLessThan(outer.volume);

    // 2. Drag past short Z edge (r = 25 > 15, inside X/Y = 35): clips flush at z = 60
    const filPastOne = applyVertexFillet(smlib, pocket, innerCorner, 25);
    assertFlushInsideCube(filPastOne);
    expect([...filPastOne.faces()].some((f) => f.geomType === 'sphere')).toBe(true);
    expect(filPastOne.volume).toBeGreaterThan(filExact.volume);
    expect(filPastOne.volume).toBeLessThan(outer.volume);

    const chPastOne = applyVertexChamfer(smlib, pocket, innerCorner, 25);
    assertFlushInsideCube(chPastOne);
    expect(chPastOne.volume).toBeGreaterThan(pocket.volume);
    expect(chPastOne.volume).toBeLessThan(outer.volume);

    // 3. Drag past ALL 3 edges (r = 45 > 35, 35, 15): clips flush on x=60, y=60, z=60
    const filPastAll = applyVertexFillet(smlib, pocket, innerCorner, 45);
    assertFlushInsideCube(filPastAll);
    expect(filPastAll.volume).toBeGreaterThan(filPastOne.volume);
    expect(filPastAll.volume).toBeLessThan(outer.volume);

    const chPastAll = applyVertexChamfer(smlib, pocket, innerCorner, 45);
    assertFlushInsideCube(chPastAll);
    expect(chPastAll.volume).toBeGreaterThan(chPastOne.volume);
    expect(chPastAll.volume).toBeLessThan(outer.volume);

    // 4. Extreme over-drag:
    // At r = 120 the chamfer fills completely flush while the fillet's inward-bulging sphere still leaves a slight dish;
    // at r = 200 the sphere also clears (60, 60, 60) and fills the cutout completely flush without protruding.
    const filDeep = applyVertexFillet(smlib, pocket, innerCorner, 120);
    assertFlushInsideCube(filDeep);
    expect(filDeep.volume).toBeGreaterThan(filPastAll.volume);
    expect(filDeep.volume).toBeLessThanOrEqual(outer.volume + 1e-3);

    const filFull = applyVertexFillet(smlib, pocket, innerCorner, 200);
    assertFlushInsideCube(filFull);
    expect(filFull.volume).toBeCloseTo(outer.volume, 0);

    const chFull = applyVertexChamfer(smlib, pocket, innerCorner, 120);
    assertFlushInsideCube(chFull);
    expect(chFull.volume).toBeCloseTo(outer.volume, 0);

    // 5. Per-edge distances exceeding the short Z edge
    const diffPast = applyVertexFillet(smlib, pocket, innerCorner, 20, 'dome', {
      edgeDistances: [20, 20, 25],
    });
    assertFlushInsideCube(diffPast);
    expect(diffPast.volume).toBeGreaterThan(pocket.volume);
    expect(diffPast.volume).toBeLessThan(outer.volume);
  });

  it('clips concave vertex fillet and chamfer inside an enclosed blind pocket without poking through walls', () => {
    const outer = smlib.Box(60, 60, 60, { align: ['min', 'min', 'min'] });
    // Blind pocket centered in top face: 30x30x15 deep
    const cavity = smlib.Box(30, 30, 15, { align: ['min', 'min', 'min'] }).moved(smlib.Pos(15, 15, 45));
    const blindPocket = outer.cut(cavity);
    const innerCorner: [number, number, number] = [15, 15, 45];

    const fil = applyVertexFillet(smlib, blindPocket, innerCorner, 35);
    expect(fil.isValid({ strict: true })).toBe(true);
    expect(fil.check()).toHaveLength(0);
    expect(fil.bbox().max.z).toBeLessThanOrEqual(60 + 1e-3);
    expect(fil.bbox().max.x).toBeLessThanOrEqual(60 + 1e-3);
    expect(fil.bbox().max.y).toBeLessThanOrEqual(60 + 1e-3);
    expect(fil.volume).toBeGreaterThan(blindPocket.volume);
    expect(fil.volume).toBeLessThan(outer.volume);

    const ch = applyVertexChamfer(smlib, blindPocket, innerCorner, 35);
    expect(ch.isValid({ strict: true })).toBe(true);
    expect(ch.check()).toHaveLength(0);
    expect(ch.bbox().max.z).toBeLessThanOrEqual(60 + 1e-3);
    expect(ch.volume).toBeGreaterThan(blindPocket.volume);
    expect(ch.volume).toBeLessThan(outer.volume);
  });
});
