import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from '../adapter';
import { buildPrintHybridFillet, printHybridChamferDistance } from '../printFillet';

describe('3D-print support-free hybrid chamfer-to-fillet', () => {
  it('builds an exact 45° chamfer + tangent circular fillet on a single box bottom edge', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    const box = smlib.Box(40, 30, 20, { align: ['center', 'center', 'min'] });
    // Bottom front edge: y = -15, z = 0
    const bottomFront = [...box.edges()].find((e) => {
      const m = e.pointAt(0.5);
      return Math.abs(m.z) < 0.01 && Math.abs(m.y + 15) < 0.01;
    });
    expect(bottomFront).toBeDefined();

    const R = 5;
    const c = printHybridChamferDistance(R);
    expect(c).toBeCloseTo(5 * (2 - Math.SQRT2), 6);

    const res = buildPrintHybridFillet(box, [bottomFront!], R);
    expect(res.isValid()).toBe(true);
    expect(res.volume).toBeGreaterThan(0);
    expect(res.volume).toBeLessThan(box.volume);

    const faces = [...res.faces()];
    // Must contain: 6 original box faces + 1 chamfer plane + 1 tangent cylinder fillet = 8 faces
    expect(faces.length).toBe(8);
    expect(faces.filter((f) => f.geomType === 'cylinder').length).toBe(1);

    // Verify the chamfer plane slopes at exactly 45° (|nz| ≈ 1/sqrt(2)) — zero overhang > 45°
    const chamferPlane = faces.find((f) => {
      if (f.geomType !== 'plane') return false;
      const n = f.normalAt();
      return Math.abs(Math.abs(n.z) - Math.SQRT1_2) < 0.02;
    });
    expect(chamferPlane).toBeDefined();

    // Verify exact Z height of the hybrid blend starts at 0 and finishes cleanly at R = 5 mm
    const cylFace = faces.find((f) => f.geomType === 'cylinder')!;
    const bb = cylFace.bbox();
    expect(bb.max.z).toBeCloseTo(R, 2);

    // Flipped: 45° chamfer shifts onto the vertical wall, tangent fillet onto the bottom bed face
    const flipped = buildPrintHybridFillet(box, [bottomFront!], R, { flip: true });
    expect(flipped.isValid()).toBe(true);
    const flippedFaces = [...flipped.faces()];
    const flippedCyl = flippedFaces.find((f) => f.geomType === 'cylinder')!;
    // Flipped tangent arc reaches z = c/2 (midpoint of the 45° chamfer) and y = -15 + R on the bottom face
    expect(flippedCyl.bbox().max.z).toBeCloseTo(c / 2, 2);
    expect(flippedCyl.bbox().max.y).toBeCloseTo(-15 + R, 2);
  });

  it('builds a clean continuous loop on all 4 bottom edges of a box', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    const box = smlib.Box(40, 30, 20, { align: ['center', 'center', 'min'] });
    const bottomEdges = [...box.edges()].filter((e) => Math.abs(e.pointAt(0.5).z) < 0.01);
    expect(bottomEdges.length).toBe(4);

    const R = 4;
    const res = buildPrintHybridFillet(box, bottomEdges, R);
    expect(res.isValid()).toBe(true);
    expect(res.volume).toBeGreaterThan(0);
    expect(res.volume).toBeLessThan(box.volume);

    const faces = [...res.faces()];
    const cylFaces = faces.filter((f) => f.geomType === 'cylinder');
    expect(cylFaces.length).toBe(4);
    for (const f of cylFaces) {
      expect(f.bbox().max.z).toBeCloseTo(R, 2);
    }
  });

  it('builds a continuous revolved 45° chamfer-to-fillet on a cylinder bottom edge', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    const cyl = smlib.Cylinder(20, 30, { align: ['center', 'center', 'min'] });
    const bottomLoop = [...cyl.edges()].find((e) => !e.isSeam && Math.abs(e.pointAt(0.5).z) < 0.01);
    expect(bottomLoop).toBeDefined();

    const R = 5;
    const res = buildPrintHybridFillet(cyl, [bottomLoop!], R);
    expect(res.isValid()).toBe(true);
    expect(res.volume).toBeGreaterThan(0);
    expect(res.volume).toBeLessThan(cyl.volume);

    const faces = [...res.faces()];
    // Should include a conical chamfer face plus the revolved fillet face (torus/bspline)
    expect(faces.some((f) => f.geomType === 'cone')).toBe(true);
    const filletFace = faces.find(
      (f) => f.geomType !== 'plane' && f.geomType !== 'cone' && f.geomType !== 'cylinder',
    );
    expect(filletFace).toBeDefined();
    expect(filletFace!.bbox().max.z).toBeCloseTo(R, 2);
  });

  it('supports custom chamfer angles (30° and 60°) finishing tangentially at exact height R', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    const box = smlib.Box(40, 30, 20, { align: ['center', 'center', 'min'] });
    const bottomFront = [...box.edges()].find((e) => {
      const m = e.pointAt(0.5);
      return Math.abs(m.z) < 0.01 && Math.abs(m.y + 15) < 0.01;
    });
    expect(bottomFront).toBeDefined();

    const R = 5;
    for (const angleDeg of [30, 60]) {
      const res = buildPrintHybridFillet(box, [bottomFront!], R, { angleDeg });
      expect(res.isValid()).toBe(true);
      const cylFace = [...res.faces()].find((f) => f.geomType === 'cylinder');
      expect(cylFace).toBeDefined();
      expect(cylFace!.bbox().max.z).toBeCloseTo(R, 2);
    }
  });

  it('maintains exact 45° overhang angle on a slanted (non-90°) trapezoid wall', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    // Build an outward-flared trapezoid (bottom width 40, top width 60, height 30 => wall rises at ~71.6° from bed)
    const sk = smlib
      .Polygon([
        [-20, 0],
        [20, 0],
        [30, 30],
        [-30, 30],
      ])
      .on(smlib.Plane.XZ);
    const trap = sk.extrude(20);
    // Find the bottom-right edge (x = +20, z = 0)
    const bottomRight = [...trap.edges()].find((e) => {
      const m = e.pointAt(0.5);
      return Math.abs(m.z) < 0.01 && Math.abs(m.x - 20) < 0.01;
    });
    expect(bottomRight).toBeDefined();

    const R = 6;
    const res = buildPrintHybridFillet(trap, [bottomRight!], R, { angleDeg: 45 });
    expect(res.isValid()).toBe(true);
    const faces = [...res.faces()];
    expect(faces.filter((f) => f.geomType === 'cylinder').length).toBe(1);

    // The chamfer plane MUST slope at exactly 45° from horizontal (|nz| ≈ cos(45°) = 0.7071),
    // NOT the flatter ~35.8° that a symmetric chamfer would produce on a 71.6° wall.
    const chamferPlane = faces.find((f) => {
      if (f.geomType !== 'plane') return false;
      const n = f.normalAt();
      return Math.abs(Math.abs(n.z) - Math.SQRT1_2) < 0.025;
    });
    expect(chamferPlane).toBeDefined();
  });

  it('mixes a bottom overhang edge with a non-overhang top edge without erroring', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    const box = smlib.Box(40, 30, 20, { align: ['center', 'center', 'min'] });
    const bottomFront = [...box.edges()].find((e) => {
      const m = e.pointAt(0.5);
      return Math.abs(m.z) < 0.01 && Math.abs(m.y + 15) < 0.01;
    });
    const topBack = [...box.edges()].find((e) => {
      const m = e.pointAt(0.5);
      return Math.abs(m.z - 20) < 0.01 && Math.abs(m.y - 15) < 0.01;
    });
    expect(bottomFront).toBeDefined();
    expect(topBack).toBeDefined();

    const R = 4;
    const res = buildPrintHybridFillet(box, [bottomFront!, topBack!], R);
    expect(res.isValid()).toBe(true);
    expect(res.volume).toBeGreaterThan(0);
    expect(res.volume).toBeLessThan(box.volume);

    const faces = [...res.faces()];
    // Exactly ONE 45° chamfer plane (only the bottom edge, NOT the top edge)
    const chamferPlanes = faces.filter((f) => {
      if (f.geomType !== 'plane') return false;
      const n = f.normalAt();
      return Math.abs(Math.abs(n.z) - Math.SQRT1_2) < 0.025;
    });
    expect(chamferPlanes.length).toBe(1);
    // Two circular fillet cylinders (one on the bottom chamfer-to-wall, one plain on the top edge)
    expect(faces.filter((f) => f.geomType === 'cylinder').length).toBe(2);
  });

  it('mixes a bottom overhang edge with a vertical corner edge without erroring', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    const box = smlib.Box(40, 30, 20, { align: ['center', 'center', 'min'] });
    const bottomFront = [...box.edges()].find((e) => {
      const m = e.pointAt(0.5);
      return Math.abs(m.z) < 0.01 && Math.abs(m.y + 15) < 0.01;
    });
    const backRightVertical = [...box.edges()].find((e) => {
      const m = e.pointAt(0.5);
      return Math.abs(m.x - 20) < 0.01 && Math.abs(m.y - 15) < 0.01 && Math.abs(m.z - 10) < 0.01;
    });
    expect(bottomFront).toBeDefined();
    expect(backRightVertical).toBeDefined();

    const res = buildPrintHybridFillet(box, [bottomFront!, backRightVertical!], 4);
    expect(res.isValid()).toBe(true);
    const faces = [...res.faces()];
    const chamferPlanes = faces.filter((f) => {
      if (f.geomType !== 'plane') return false;
      const n = f.normalAt();
      return Math.abs(Math.abs(n.z) - Math.SQRT1_2) < 0.025;
    });
    expect(chamferPlanes.length).toBe(1);
    expect(faces.filter((f) => f.geomType === 'cylinder').length).toBe(2);
  });

  it('applies hybrid chamfer-to-fillet to an elevated downward-facing overhang ledge (z > 0)', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    // Build an inverted L-shape: vertical stem plus an overhanging top arm at z = 20..30, x = 0..25
    const stem = smlib.Box(15, 20, 30, { align: ['min', 'center', 'min'] });
    const arm = smlib.Box(30, 20, 10, { align: ['min', 'center', 'min'] }).moved(smlib.Pos(0, 0, 20));
    const shape = stem.fuse(arm);
    // Outer bottom edge of the overhanging arm: x = 30, z = 20 (downward-facing face at z = 20, NOT on floor)
    const overhangEdge = [...shape.edges()].find((e) => {
      const m = e.pointAt(0.5);
      return Math.abs(m.x - 30) < 0.05 && Math.abs(m.z - 20) < 0.05;
    });
    expect(overhangEdge).toBeDefined();

    const res = buildPrintHybridFillet(shape, [overhangEdge!], 3);
    expect(res.isValid()).toBe(true);
    const faces = [...res.faces()];
    const chamferPlanes = faces.filter((f) => {
      if (f.geomType !== 'plane') return false;
      const n = f.normalAt();
      return Math.abs(Math.abs(n.z) - Math.SQRT1_2) < 0.025;
    });
    expect(chamferPlanes.length).toBe(1);
    expect(faces.filter((f) => f.geomType === 'cylinder').length).toBe(1);
  });

  it('applies a plain circular fillet when only non-overhang top edges are selected in Print mode', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    const box = smlib.Box(40, 30, 20, { align: ['center', 'center', 'min'] });
    const topFront = [...box.edges()].find((e) => {
      const m = e.pointAt(0.5);
      return Math.abs(m.z - 20) < 0.01 && Math.abs(m.y + 15) < 0.01;
    });
    expect(topFront).toBeDefined();

    const res = buildPrintHybridFillet(box, [topFront!], 4);
    expect(res.isValid()).toBe(true);
    const faces = [...res.faces()];
    const chamferPlanes = faces.filter((f) => {
      if (f.geomType !== 'plane') return false;
      const n = f.normalAt();
      return Math.abs(Math.abs(n.z) - Math.SQRT1_2) < 0.025;
    });
    expect(chamferPlanes.length).toBe(0);
    expect(faces.filter((f) => f.geomType === 'cylinder').length).toBe(1);
  });
});
