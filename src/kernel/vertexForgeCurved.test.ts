import { describe, expect, it } from 'vitest';
import { SMLibKernelAdapter } from './adapter';
import { applyVertexChamfer, applyVertexFillet } from './vertexForge';
import { extractSolidCornerVertices, pointAlongVertexEdge } from '../solid/vertexPick';

/**
 * Regression tests for 3D vertex fillet and vertex chamfer on corners where
 * one or more converging edges/faces are curved (revolved cylindrical walls,
 * circular arcs, etc.).
 *
 * Reproduces the exact geometry from `vertex_fail.krno`:
 * an L-shaped extrusion whose +X end face is revolved 135 deg around its
 * vertical inner edge, creating a sharp outer corner where 2 planar faces
 * and 1 convex cylindrical wall (R ≈ 44.03 mm) meet along 2 straight edges
 * and 1 circular arc edge.
 */
describe('curved-edge & curved-face vertex fillet and chamfer', () => {
  it('fillets and chamfers a revolved cylindrical corner cleanly without a horizontal shelf', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const lProfile: [number, number][] = [
      [-76.864215, 0],
      [79.705524, 0],
      [79.705524, 44.02955],
      [0, 44.02955],
      [0, 88.373713],
      [-76.864215, 88.373713],
    ];
    const baseShape = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: lProfile, holes: [] }],
      { start: -241.8364, end: 0, both: false },
    );

    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;
    const basePart = baseShape as unknown as import('@classcad/smlibwasm').Part;

    // Revolve the +X end rectangle (x=79.705524, y in [0, 44.02955], z in [-241.8364, 0])
    // by 135 deg around the vertical edge (79.705524, 44.02955, Z) and join.
    const axisOrigin: [number, number, number] = [79.705524, 44.02955, 0];
    const axisDir: [number, number, number] = [0, 0, 1];
    const revShape = adapter.revolveProfiles(
      { origin: [79.705524, 0, 0], x: [0, 1, 0], normal: [1, 0, 0] },
      [
        {
          uv: [
            [0, 0],
            [44.02955, 0],
            [44.02955, -241.8364],
            [0, -241.8364],
          ],
          holes: [],
        },
      ],
      { origin: axisOrigin, dir: axisDir },
      0,
      135,
    );
    const revPart = revShape as unknown as import('@classcad/smlibwasm').Part;
    const combined = basePart.fuse(revPart);
    expect(combined.isValid()).toBe(true);

    // The outer revolved corner on the Z=0 top face is at angle 135° from -Y around (79.705524, 44.02955, 0):
    // radius R = 44.02955.
    // Find the exact vertex at Z ≈ 0 with maximum X (the 135° revolved corner).
    const topOuterVerts = [...combined.vertices()]
      .map((v) => v.point)
      .filter((p) => Math.abs(p.z) < 0.1 && p.x > 80);
    expect(topOuterVerts.length).toBeGreaterThan(0);
    topOuterVerts.sort((a, b) => b.x - a.x);
    const cornerPt = topOuterVerts[0]!;
    const corner: [number, number, number] = [cornerPt.x, cornerPt.y, cornerPt.z];

    // Test Dome fillet at R = 10, 20, 30 mm (within first edge) AND R = 55 mm (past the 44.03 mm hard bend!)
    for (const r of [10, 20, 30, 55]) {
      const filleted = applyVertexFillet(smlib, combined, corner, r, 'dome');
      expect(filleted.isValid()).toBe(true);
      expect(filleted.volume).toBeGreaterThan(0);
      expect(filleted.volume).toBeLessThan(combined.volume);
      // Must add exactly 1 clean spherical dome face — no horizontal shelf or notch faces
      expect(filleted.faces().length - combined.faces().length).toBe(1);
    }

    // Test Smooth fillet at R = 18 mm
    const smooth = applyVertexFillet(smlib, combined, corner, 18, 'smooth');
    expect(smooth.isValid()).toBe(true);
    expect(smooth.volume).toBeGreaterThan(0);
    expect(smooth.volume).toBeLessThan(combined.volume);
    expect(smooth.faces().length - combined.faces().length).toBe(1);

    // Test asymmetric per-edge distances on the curved corner
    const asym = applyVertexFillet(smlib, combined, corner, 20, 'dome', {
      edgeDistances: [15, 25, 20],
    });
    expect(asym.isValid()).toBe(true);
    expect(asym.volume).toBeGreaterThan(0);
    expect(asym.volume).toBeLessThan(combined.volume);
    expect(asym.faces().length - combined.faces().length).toBe(1);

    // Test Vertex Chamfer at D = 15 mm
    const chamfered = applyVertexChamfer(smlib, combined, corner, 15);
    expect(chamfered.isValid()).toBe(true);
    expect(chamfered.volume).toBeGreaterThan(0);
    expect(chamfered.volume).toBeLessThan(combined.volume);
    expect(chamfered.faces().length - combined.faces().length).toBe(1);

    // Verify UI corner extraction chains setback dots across BOTH the curved arc AND the 135° hard bend!
    const tess = adapter.tessellateDragPreview(
      'body_1',
      combined as unknown as import('./adapter').ShapeHandle,
    );
    const corners = extractSolidCornerVertices([tess]);
    const picked = corners.find(
      (c) => Math.hypot(c.point[0] - corner[0], c.point[1] - corner[1], c.point[2] - corner[2]) < 0.2,
    );
    expect(picked).toBeDefined();
    expect(picked!.edgePolylines).toBeDefined();
    // Find the slanted straight edge (~44.03 mm) heading toward the hard bend (79.705524, 44.02955, 0)
    const bendEdgeIdx = picked!.edgeLengths!.findIndex((len) => Math.abs(len - 44.03) < 0.5);
    expect(bendEdgeIdx).toBeGreaterThanOrEqual(0);
    // At d = 55 mm (> 44.03 mm), the setback dot must turn the hard bend and sit right on y ≈ 44.03, z ≈ 0
    const dotPastBend = pointAlongVertexEdge(picked!, bendEdgeIdx, 55);
    expect(Math.abs(dotPastBend[1] - 44.02955)).toBeLessThan(0.15);
    expect(Math.abs(dotPastBend[2])).toBeLessThan(0.15);
    expect(dotPastBend[0]).toBeLessThan(79.7);
  });

  it('places setback handles directly along curved edge polylines instead of floating on the straight tangent', () => {
    // Quarter-circle arc of radius R = 40 centered at (0, 0, 0), starting at (40, 0, 0) heading +Y
    const R = 40;
    const arcPts: [number, number, number][] = [];
    const steps = 64;
    for (let i = 0; i <= steps; i += 1) {
      const a = (i / steps) * (Math.PI / 2);
      arcPts.push([R * Math.cos(a), R * Math.sin(a), 0]);
    }
    const v = {
      body: 'body_1',
      point: [40, 0, 0] as [number, number, number],
      tipAxis: [1, 0, 1] as [number, number, number],
      edgeDirs: [
        [-1, 0, 0],
        [0, 0, -1],
        [0, 1, 0],
      ] as [number, number, number][],
      edgePolylines: [null, null, arcPts],
    };

    // Walk arc length d = R * (pi / 4) (45° around the arc)
    const d = (R * Math.PI) / 4;
    const p = pointAlongVertexEdge(v, 2, d);
    const expectedX = R * Math.cos(Math.PI / 4);
    const expectedY = R * Math.sin(Math.PI / 4);
    expect(Math.hypot(p[0] - expectedX, p[1] - expectedY, p[2])).toBeLessThan(0.05);
    // Radius from arc center must stay on the circle (40 mm), NOT shoot off along the tangent (~50.7 mm)
    expect(Math.abs(Math.hypot(p[0], p[1]) - R)).toBeLessThan(0.05);
  });

  it('fillets a D-shaped circle+chord extrusion corner (vertex_fail_2.krno) with zero flat ledge', async () => {
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const smlib = (adapter as unknown as { smlib: typeof import('@classcad/smlibwasm') }).smlib;

    // Exact geometry from vertex_fail_2.krno: cylinder R=43.073832 cut by plane x=18.9357, height 30.2486
    const R = 43.073832;
    const xCut = 18.9357;
    const h = 30.2486;
    const cyl = smlib.Cylinder(R, h, { align: ['center', 'center', 'min'] });
    const cutBox = smlib.Box(100, 100, h + 10, { align: ['min', 'center', 'center'] })
      .moved(smlib.Pos(xCut, 0, h / 2));
    const dPart = cyl.cut(cutBox);
    expect(dPart.isValid()).toBe(true);

    // Top corner where cylinder R=43.073832 meets plane x=18.9357 at y=-38.688426, z=30.2486
    const corner: [number, number, number] = [xCut, -Math.sqrt(R * R - xCut * xCut), h];

    for (const r of [5, 9.1256, 15, 20, 25, 29]) {
      const filleted = applyVertexFillet(smlib, dPart, corner, r, 'dome');
      expect(filleted.isValid()).toBe(true);
      expect(filleted.volume).toBeGreaterThan(0);
      expect(filleted.volume).toBeLessThan(dPart.volume);
      const extraFaces = filleted.faces().length - dPart.faces().length;
      expect(extraFaces, `R=${r} left extra ledge faces`).toBe(1);
    }
  });
});
