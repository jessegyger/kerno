import { describe, expect, it } from 'vitest';
import type { GeomSignature } from '../core/document/types';
import { createEmptyNameTable } from '../core/naming/names';
import type { TessellatedFaceMesh, TessellatedSolid } from '../kernel/adapter';
import { topoEdgeRef } from '../solid/fillet';
import { chamferEdgeRef } from '../solid/chamfer';
import { filletGizmoFrame } from '../solid/filletGizmo';
import { chamferGizmoFrame } from '../solid/chamferGizmo';
import { buildFilletPreview } from './filletMesh';
import { buildChamferPreview } from './chamferMesh';

const blankSig: GeomSignature = {
  entity: 'edge',
  geomType: 'line',
  frame: [0, 0, 0],
  centroid: [0, 0, 0],
  size: 1,
  bbox: [0, 0, 0, 0, 0, 0],
  neighborNames: [],
};

function quadFace(
  faceName: string,
  verts: [number, number, number][],
  normal: [number, number, number],
): TessellatedFaceMesh {
  const positions = new Float32Array(verts.flat());
  const normals = new Float32Array(verts.flatMap(() => normal));
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return { faceName, geomType: 'plane', positions, normals, indices };
}

function solidWith(bodyId: string, faces: TessellatedFaceMesh[], edges: TessellatedSolid['edges']): TessellatedSolid {
  return {
    bodyId,
    faces,
    edges,
    volume: 1,
    memory: { used: 0, heap: 0, limit: 0, handles: 0, crashes: 0 },
    nameTable: createEmptyNameTable(),
  };
}

describe('buildFilletPreview', () => {
  it('returns empty geometry for zero radius or missing edges', () => {
    const empty = buildFilletPreview([], [], 5);
    expect(empty.geometry.getAttribute('position')).toBeUndefined();
    expect(empty.convexSegments).toHaveLength(0);

    const zero = buildFilletPreview([topoEdgeRef('b1', 'E{top | front}', blankSig)], [], 0);
    expect(zero.geometry.getAttribute('position')).toBeUndefined();
  });

  it('sweeps a convex quarter-cylinder inside the box corner and emits convex mask segments', () => {
    // Box [0..30]x[0..30]x[0..30]: top z=30 (normal +Z), front y=0 (normal -Y)
    const top = quadFace(
      'top',
      [[0, 0, 30], [30, 0, 30], [30, 30, 30], [0, 30, 30]],
      [0, 0, 1],
    );
    const front = quadFace(
      'front',
      [[0, 0, 0], [30, 0, 0], [30, 0, 30], [0, 0, 30]],
      [0, -1, 0],
    );
    const edgeName = 'E{top | front}';
    const solid = solidWith('b1', [top, front], [
      { edgeName, points: new Float32Array([0, 0, 30, 30, 0, 30]) },
    ]);

    const res = buildFilletPreview([topoEdgeRef('b1', edgeName, blankSig)], [solid], 5);
    const pos = res.geometry.getAttribute('position');
    expect(pos).toBeDefined();
    expect(pos.count).toBeGreaterThan(0);
    expect(res.convexSegments).toHaveLength(1);
    expect(res.convexSegments[0].c0.y).toBeCloseTo(5, 4);
    expect(res.convexSegments[0].c0.z).toBeCloseTo(25, 4);

    // Every vertex on the convex arc sits inside y in [0..5], z in [25..30]
    for (let i = 0; i < pos.count; i += 1) {
      expect(pos.getY(i)).toBeGreaterThanOrEqual(-1e-4);
      expect(pos.getY(i)).toBeLessThanOrEqual(5 + 1e-4);
      expect(pos.getZ(i)).toBeGreaterThanOrEqual(25 - 1e-4);
      expect(pos.getZ(i)).toBeLessThanOrEqual(30 + 1e-4);
    }
  });

  it('sweeps a concave quarter-cylinder into the cavity with no convex mask segments', () => {
    // L-bracket inner corner at x=10, z=10: horizontal shelf x in [10..30], z=10 (+Z), vertical wall x=10, z in [10..30] (+X)
    const shelf = quadFace(
      'shelf',
      [[10, 0, 10], [30, 0, 10], [30, 20, 10], [10, 20, 10]],
      [0, 0, 1],
    );
    const wall = quadFace(
      'wall',
      [[10, 0, 10], [10, 20, 10], [10, 20, 30], [10, 0, 30]],
      [1, 0, 0],
    );
    const edgeName = 'E{shelf | wall}';
    const solid = solidWith('b1', [shelf, wall], [
      { edgeName, points: new Float32Array([10, 0, 10, 10, 20, 10]) },
    ]);

    const res = buildFilletPreview([topoEdgeRef('b1', edgeName, blankSig)], [solid], 4);
    const pos = res.geometry.getAttribute('position');
    expect(pos).toBeDefined();
    expect(pos.count).toBeGreaterThan(0);
    expect(res.convexSegments).toHaveLength(0);

    // Concave fillet fills x in [10..14], z in [10..14]
    for (let i = 0; i < pos.count; i += 1) {
      expect(pos.getX(i)).toBeGreaterThanOrEqual(10 - 1e-4);
      expect(pos.getX(i)).toBeLessThanOrEqual(14 + 1e-4);
      expect(pos.getZ(i)).toBeGreaterThanOrEqual(10 - 1e-4);
      expect(pos.getZ(i)).toBeLessThanOrEqual(14 + 1e-4);
    }
  });

  it('emits moving tangent rails, open end-cap arcs, and clips overlapping adjacent host corner edges', () => {
    const top = quadFace(
      'top',
      [[0, 0, 30], [30, 0, 30], [30, 30, 30], [0, 30, 30]],
      [0, 0, 1],
    );
    const front = quadFace(
      'front',
      [[0, 0, 0], [30, 0, 0], [30, 0, 30], [0, 0, 30]],
      [0, -1, 0],
    );
    const left = quadFace(
      'left',
      [[0, 0, 0], [0, 30, 0], [0, 30, 30], [0, 0, 30]],
      [-1, 0, 0],
    );
    const targetEdge = 'E{top | front}';
    const topLeftEdge = 'E{top | left}';
    const frontLeftEdge = 'E{front | left}';
    const farEdge = 'E{top | back}';
    const solid = solidWith('b1', [top, front, left], [
      { edgeName: targetEdge, points: new Float32Array([0, 0, 30, 30, 0, 30]) },
      { edgeName: topLeftEdge, points: new Float32Array([0, 0, 30, 0, 30, 30]) },
      { edgeName: frontLeftEdge, points: new Float32Array([0, 0, 0, 0, 0, 30]) },
      { edgeName: farEdge, points: new Float32Array([0, 30, 30, 30, 30, 30]) },
    ]);

    const res = buildFilletPreview([topoEdgeRef('b1', targetEdge, blankSig)], [solid], 5);

    // Selected edge + overlapping corner edges hidden; far untouched edge left visible in edgeRef
    const hidden = res.hiddenEdges.get('b1');
    expect(hidden?.has(targetEdge)).toBe(true);
    expect(hidden?.has(topLeftEdge)).toBe(true);
    expect(hidden?.has(frontLeftEdge)).toBe(true);
    expect(hidden?.has(farEdge)).toBe(false);

    // Check emitted segments: 2 tangent rails + 2 * 20 end-cap arc segments + 2 clipped host segments = 44 segments = 264 floats
    expect(res.linePositions.length).toBe(44 * 6);

    const segs: [[number, number, number], [number, number, number]][] = [];
    for (let i = 0; i + 5 < res.linePositions.length; i += 6) {
      segs.push([
        [res.linePositions[i], res.linePositions[i + 1], res.linePositions[i + 2]],
        [res.linePositions[i + 3], res.linePositions[i + 4], res.linePositions[i + 5]],
      ]);
    }

    // Moving tangent rail on top face sits at y=5, z=30
    expect(
      segs.some(
        ([a, b]) =>
          Math.abs(a[1] - 5) < 1e-3 && Math.abs(a[2] - 30) < 1e-3 &&
          Math.abs(b[1] - 5) < 1e-3 && Math.abs(b[2] - 30) < 1e-3 &&
          Math.abs(Math.abs(b[0] - a[0]) - 30) < 1e-3,
      ),
    ).toBe(true);

    // Clipped top-left edge starts near y=5 (not y=0) and ends at y=30
    expect(
      segs.some(
        ([a, b]) =>
          Math.abs(a[0]) < 1e-3 && Math.abs(b[0]) < 1e-3 &&
          Math.abs(a[2] - 30) < 1e-3 && Math.abs(b[2] - 30) < 1e-3 &&
          Math.abs(Math.min(a[1], b[1]) - 5) < 0.01 &&
          Math.abs(Math.max(a[1], b[1]) - 30) < 0.01,
      ),
    ).toBe(true);

    // Clipped front-left edge starts at z=0 and ends near z=25 (not z=30)
    expect(
      segs.some(
        ([a, b]) =>
          Math.abs(a[0]) < 1e-3 && Math.abs(b[0]) < 1e-3 &&
          Math.abs(a[1]) < 1e-3 && Math.abs(b[1]) < 1e-3 &&
          Math.abs(Math.min(a[2], b[2]) - 0) < 0.01 &&
          Math.abs(Math.max(a[2], b[2]) - 25) < 0.01,
      ),
    ).toBe(true);
  });

  it('miters 2-edge L-corner fillets cleanly and emits the miter dividing curve', () => {
    const top = quadFace('top', [[0, 0, 30], [30, 0, 30], [30, 30, 30], [0, 30, 30]], [0, 0, 1]);
    const front = quadFace('front', [[0, 0, 0], [30, 0, 0], [30, 0, 30], [0, 0, 30]], [0, -1, 0]);
    const right = quadFace('right', [[30, 0, 0], [30, 30, 0], [30, 30, 30], [30, 0, 30]], [1, 0, 0]);
    const e1 = 'E{top | front}';
    const e2 = 'E{top | right}';
    const solid = solidWith('b1', [top, front, right], [
      { edgeName: e1, points: new Float32Array([0, 0, 30, 30, 0, 30]) },
      { edgeName: e2, points: new Float32Array([30, 0, 30, 30, 30, 30]) },
    ]);

    const res = buildFilletPreview(
      [topoEdgeRef('b1', e1, blankSig), topoEdgeRef('b1', e2, blankSig)],
      [solid],
      5,
    );

    const segs: [[number, number, number], [number, number, number]][] = [];
    for (let i = 0; i + 5 < res.linePositions.length; i += 6) {
      segs.push([
        [res.linePositions[i], res.linePositions[i + 1], res.linePositions[i + 2]],
        [res.linePositions[i + 3], res.linePositions[i + 4], res.linePositions[i + 5]],
      ]);
    }
    // Miter curve segments lie on the plane x + y = 30 (diagonal across corner [25,5,30] -> [30,0,25])
    const miterSegs = segs.filter(
      ([a, b]) => Math.abs(a[0] + a[1] - 30) < 1e-3 && Math.abs(b[0] + b[1] - 30) < 1e-3 && a[0] > 24.9 && a[1] < 5.1,
    );
    expect(miterSegs.length).toBe(20);
  });

  it('builds a spherical corner patch and 3 dividing arcs for a 3-edge convex cube corner', () => {
    const top = quadFace('top', [[0, 0, 30], [30, 0, 30], [30, 30, 30], [0, 30, 30]], [0, 0, 1]);
    const front = quadFace('front', [[0, 0, 0], [30, 0, 0], [30, 0, 30], [0, 0, 30]], [0, -1, 0]);
    const right = quadFace('right', [[30, 0, 0], [30, 30, 0], [30, 30, 30], [30, 0, 30]], [1, 0, 0]);
    const e1 = 'E{top | front}';
    const e2 = 'E{top | right}';
    const e3 = 'E{front | right}';
    const solid = solidWith('b1', [top, front, right], [
      { edgeName: e1, points: new Float32Array([0, 0, 30, 30, 0, 30]) },
      { edgeName: e2, points: new Float32Array([30, 0, 30, 30, 30, 30]) },
      { edgeName: e3, points: new Float32Array([30, 0, 0, 30, 0, 30]) },
    ]);

    const res = buildFilletPreview(
      [topoEdgeRef('b1', e1, blankSig), topoEdgeRef('b1', e2, blankSig), topoEdgeRef('b1', e3, blankSig)],
      [solid],
      5,
    );

    // Spherical patch center at (25, 5, 25) radius 5 -> vertices in corner region should have dist=5 from (25,5,25)
    const pos = res.geometry.getAttribute('position');
    let sphereVerts = 0;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      if (x > 25.2 && y < 4.8 && z > 25.2) {
        const dist = Math.hypot(x - 25, y - 5, z - 25);
        expect(dist).toBeCloseTo(5, 3);
        sphereVerts += 1;
      }
    }
    expect(sphereVerts).toBeGreaterThan(20);

    // Check dividing arcs around the spherical corner (x=25, y=5, z=25)
    const segs: [[number, number, number], [number, number, number]][] = [];
    for (let i = 0; i + 5 < res.linePositions.length; i += 6) {
      segs.push([
        [res.linePositions[i], res.linePositions[i + 1], res.linePositions[i + 2]],
        [res.linePositions[i + 3], res.linePositions[i + 4], res.linePositions[i + 5]],
      ]);
    }
    const arcX25 = segs.filter(
      ([a, b]) =>
        Math.abs(a[0] - 25) < 1e-3 &&
        Math.abs(b[0] - 25) < 1e-3 &&
        a[1] < 5.01 &&
        b[1] < 5.01 &&
        a[2] > 24.99 &&
        b[2] > 24.99,
    );
    const arcY5 = segs.filter(
      ([a, b]) =>
        Math.abs(a[1] - 5) < 1e-3 &&
        Math.abs(b[1] - 5) < 1e-3 &&
        a[0] > 24.99 &&
        b[0] > 24.99 &&
        a[2] > 24.99 &&
        b[2] > 24.99,
    );
    const arcZ25 = segs.filter(
      ([a, b]) =>
        Math.abs(a[2] - 25) < 1e-3 &&
        Math.abs(b[2] - 25) < 1e-3 &&
        a[0] > 24.99 &&
        b[0] > 24.99 &&
        a[1] < 5.01 &&
        b[1] < 5.01,
    );
    expect(arcX25.length).toBe(20);
    expect(arcY5.length).toBe(20);
    expect(arcZ25.length).toBe(20);
  });

  it('clips vertical cylinder silhouette lines at the fillet tangent and emits no stray vertical lines', async () => {
    const { clipPolylineAgainstConvex } = await import('./filletMesh');
    const R = 20;
    const H = 30;
    const N = 48;
    const topPos: number[] = [0, 0, H];
    const topNrm: number[] = [0, 0, 1];
    const topIdx: number[] = [];
    const sidePos: number[] = [];
    const sideNrm: number[] = [];
    const sideIdx: number[] = [];
    const edgePts: number[] = [];

    for (let i = 0; i <= N; i += 1) {
      const a = (i / N) * Math.PI * 2;
      const cx = Math.cos(a);
      const cy = Math.sin(a);
      const x = R * cx;
      const y = R * cy;
      topPos.push(x, y, H);
      topNrm.push(0, 0, 1);
      edgePts.push(x, y, H);
      sidePos.push(x, y, 0, x, y, H);
      sideNrm.push(cx, cy, 0, cx, cy, 0);
      if (i < N) {
        topIdx.push(0, 1 + i, 2 + i);
        const b = i * 2;
        sideIdx.push(b, b + 2, b + 3, b, b + 3, b + 1);
      }
    }

    const edgeName = 'E{top | side}';
    const solid = solidWith(
      'cyl',
      [
        { faceName: 'top', geomType: 'plane', positions: new Float32Array(topPos), normals: new Float32Array(topNrm), indices: new Uint32Array(topIdx) },
        { faceName: 'side', geomType: 'cylinder', positions: new Float32Array(sidePos), normals: new Float32Array(sideNrm), indices: new Uint32Array(sideIdx) },
      ],
      [{ edgeName, points: new Float32Array(edgePts) }],
    );

    const filletR = 5;
    const res = buildFilletPreview([topoEdgeRef('cyl', edgeName, blankSig)], [solid], filletR);
    expect(res.convexSegments.length).toBe(N);

    // Every emitted line segment must be horizontal (tangent rail at z=H or z=H-filletR), no vertical lines
    for (let i = 0; i + 5 < res.linePositions.length; i += 6) {
      const dz = Math.abs(res.linePositions[i + 5] - res.linePositions[i + 2]);
      expect(dz).toBeLessThan(1e-3);
    }

    // A vertical cylinder silhouette line from z=0 to z=H must be clipped at z = H - filletR
    const clipped = clipPolylineAgainstConvex([R, 0, 0, R, 0, H], res.convexSegments);
    expect(clipped.length).toBe(1);
    const maxZ = Math.max(clipped[0][2], clipped[0][5]);
    expect(maxZ).toBeCloseTo(H - filletR, 1);
  });

  it('handles acute and obtuse dihedral angles with accurate tangent setbacks and end trimming', async () => {
    const { clipPolylineAgainstConvex } = await import('./filletMesh');
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Acute 45-degree wedge in XZ extruded along Y=[0..20]: vertices (0,0), (30,0), (10,20)
    // At (30, y, 0), bottom face normal is (0,0,+1)?? Wait: profile in XZ with normal +Y has z = -v, so (30,0)->(10,20) gives Z from 0 to -20
    const wedgeShape = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 1, 0] },
      [{ uv: [[0, 0], [30, 0], [10, 20]] }],
      { start: 0, end: 20, both: false },
      { featureId: 'wedge', planeTag: 'xz' },
    );
    const wedgeSolid = adapter.tessellateSolid('wedge', wedgeShape, adapter.index(wedgeShape));
    const sharpEdge = wedgeSolid.edges.find((e) => Math.abs(e.points[0] - 30) < 0.1 && Math.abs(e.points[3] - 30) < 0.1)!;
    const R = 2;
    const sharpRes = buildFilletPreview([topoEdgeRef('wedge', sharpEdge.edgeName, blankSig)], [wedgeSolid], R);
    expect(sharpRes.convexSegments).toHaveLength(1);
    const seg = sharpRes.convexSegments[0];

    // Dihedral normal angle between (0,0,1) and (1/sqrt2, 0, -1/sqrt2) is 135 deg -> interior edge angle 45 deg
    // Tangent setback from edge along bottom face (along -X) = R * tan(135/2) = R * (sqrt(2) + 1)
    const expectedSetback = R * (Math.SQRT2 + 1);
    const tA = seg.c0.clone().addScaledVector(seg.nA, R);
    const tB = seg.c0.clone().addScaledVector(seg.nB, R);
    expect(tA.distanceTo(seg.p0)).toBeCloseTo(expectedSetback, 3);
    expect(tB.distanceTo(seg.p0)).toBeCloseTo(expectedSetback, 3);

    // Adjacent edge along bottom face from (0,10,0) to (30,10,0) should be clipped at 30 - expectedSetback
    const clippedBottom = clipPolylineAgainstConvex([0, 10, 0, 30, 10, 0], sharpRes.convexSegments);
    expect(clippedBottom).toHaveLength(1);
    expect(Math.max(clippedBottom[0][0], clippedBottom[0][3])).toBeCloseTo(30 - expectedSetback, 1);

    // Obtuse 120-degree prism: 6-sided polygon extruded along Z=[0..20]
    const { polygonVertices } = await import('../sketch/polygon');
    const hexVerts = polygonVertices([0, 0], 20, 6, 0, 'inscribed');
    const hexShape = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: hexVerts }],
      { start: 0, end: 20, both: false },
      { featureId: 'hex', planeTag: 'xy' },
    );
    const hexSolid = adapter.tessellateSolid('hex', hexShape, adapter.index(hexShape));
    const capEnd = hexSolid.faces.find((f) => f.faceName.includes('cap.end'))!;
    const faceNegY = hexSolid.faces.find((f) => f.normals[1] < -0.95)!;
    const faceSw = hexSolid.faces.find((f) => f.normals[0] < -0.7 && f.normals[1] < -0.3)!;
    const edgeBetween = (a: string, b: string) =>
      hexSolid.edges.find((e) => e.edgeName === `E{${a} | ${b}}` || e.edgeName === `E{${b} | ${a}}`)!;
    const top0 = edgeBetween(capEnd.faceName, faceSw.faceName);
    const top1 = edgeBetween(capEnd.faceName, faceNegY.faceName);
    const vert01 = edgeBetween(faceSw.faceName, faceNegY.faceName);

    // Single top edge must trim cleanly against angled side.1 (y >= -17.3205)
    const hex1Top = buildFilletPreview([topoEdgeRef('hex', top0.edgeName, blankSig)], [hexSolid], 3);
    const hex1Pos = hex1Top.geometry.getAttribute('position');
    let minY = Infinity;
    for (let i = 0; i < hex1Pos.count; i += 1) minY = Math.min(minY, hex1Pos.getY(i));
    expect(minY).toBeGreaterThanOrEqual(-17.3206);

    // 3-edge non-90° corner (top0 + top1 + vert01): spherical corner center sits at distance R from all 3 faces
    const hex3 = buildFilletPreview(
      [
        topoEdgeRef('hex', top0.edgeName, blankSig),
        topoEdgeRef('hex', top1.edgeName, blankSig),
        topoEdgeRef('hex', vert01.edgeName, blankSig),
      ],
      [hexSolid],
      3,
    );
    const hex3Pos = hex3.geometry.getAttribute('position');
    // For cap.end (z=20), side.1 (y=-17.3205), side.0 (normal (-sqrt(3)/2, -1/2, 0)):
    // Sphere center is at x = -10 + 3/sqrt(3) = -8.2679, y = -17.3205 + 3 = -14.3205, z = 17
    const cx = -10 + 3 / Math.sqrt(3);
    const cy = -10 * Math.sqrt(3) + 3;
    const cz = 17;
    let sphereVerts = 0;
    for (let i = 0; i < hex3Pos.count; i += 1) {
      const vx = hex3Pos.getX(i), vy = hex3Pos.getY(i), vz = hex3Pos.getZ(i);
      if (vx < cx - 0.1 && vy < cy - 0.1 && vz > cz + 0.1) {
        const d = Math.hypot(vx - cx, vy - cy, vz - cz);
        if (Math.abs(d - 3) < 1e-3) sphereVerts += 1;
      }
    }
    expect(sphereVerts).toBeGreaterThan(20);
  });

  it('caps and bounds concave non-90 degree fillets cleanly inside the extrusion span', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const vNotchShape = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [40, 0], [40, 30], [25, 30], [20, 10], [15, 30], [0, 30]] }],
      { start: 0, end: 20, both: false },
      { featureId: 'vnotch', planeTag: 'xy' },
    );
    const vSolid = adapter.tessellateSolid('vnotch', vNotchShape, adapter.index(vNotchShape));
    const vEdge = vSolid.edges.find(
      (e) => Math.abs(e.points[0] - 20) < 0.1 && Math.abs(e.points[1] - 10) < 0.1 && Math.abs(e.points[3] - 20) < 0.1,
    )!;
    const res = buildFilletPreview([topoEdgeRef('vnotch', vEdge.edgeName, blankSig)], [vSolid], 2);
    expect(res.convexSegments).toHaveLength(0);
    const pos = res.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);
    for (let i = 0; i < pos.count; i += 1) {
      expect(pos.getZ(i)).toBeGreaterThanOrEqual(-1e-4);
      expect(pos.getZ(i)).toBeLessThanOrEqual(20 + 1e-4);
    }
  });

  it('frames arrows and builds previews on unnamed 2-point boolean-cut tooth edges wider than 2mm', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();
    const base = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [4, 0], [4, 30], [0, 30]] }],
      { start: 0, end: 10, both: false },
      { featureId: 'tooth_base', planeTag: 'xy' },
    );
    const cutter = adapter.extrudeProfiles(
      { origin: [-1, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 18], [6, 18], [6, 22], [0, 22]] }],
      { start: 6, end: 11, both: false },
      { featureId: 'tooth_slot', planeTag: 'xy' },
    );
    const cutShape = adapter.cut(base, cutter);
    const solid = adapter.tessellateSolid('tooth_body', cutShape, adapter.index(cutShape));
    // Locate the top shoulder edge of the y=[22,30] tooth along z=10, y=22, spanning x=0..4
    const shoulder = solid.edges.find((e) => {
      if (e.points.length !== 6) return false;
      const yMid = (e.points[1] + e.points[4]) * 0.5;
      const zMid = (e.points[2] + e.points[5]) * 0.5;
      return Math.abs(yMid - 22) < 0.05 && Math.abs(zMid - 10) < 0.05;
    })!;
    expect(shoulder).toBeTruthy();

    const fFrame = filletGizmoFrame(shoulder, solid)!;
    const cFrame = chamferGizmoFrame(shoulder, solid)!;
    expect(fFrame.convex).toBe(true);
    expect(fFrame.direction.x).toBeCloseTo(0, 3);
    expect(fFrame.direction.y).toBeGreaterThan(0.65);
    expect(fFrame.direction.z).toBeLessThan(-0.65);
    expect(cFrame.direction.y).toBeGreaterThan(0.65);
    expect(cFrame.direction.z).toBeLessThan(-0.65);

    const filletPrev = buildFilletPreview([topoEdgeRef('tooth_body', shoulder.edgeName, blankSig)], [solid], 1);
    expect(filletPrev.geometry.getAttribute('position')?.count ?? 0).toBeGreaterThan(0);
    expect(filletPrev.convexSegments.length).toBeGreaterThan(0);
    filletPrev.geometry.dispose();

    const chamferPrev = buildChamferPreview(
      [chamferEdgeRef('tooth_body', shoulder.edgeName, blankSig)],
      [solid],
      1,
      1,
      'equal',
    );
    expect(chamferPrev.geometry.getAttribute('position')?.count ?? 0).toBeGreaterThan(0);
    chamferPrev.geometry.dispose();
  });

  it('clamps curved outer/hole fillet previews inside thin walls without bridging across adjacent holes', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const segs = 32;
    const outerLoop: [number, number][] = [];
    const innerHole: [number, number][] = [];
    const sideSlot: [number, number][] = [];
    for (let i = 0; i < segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      outerLoop.push([29 * Math.cos(a), 29 * Math.sin(a)]);
      innerHole.push([27 * Math.cos(-a), 27 * Math.sin(-a)]);
      sideSlot.push([18 + 3 * Math.cos(-a), 3 * Math.sin(-a)]);
    }
    const flange = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: outerLoop, holes: [innerHole] }],
      { start: 0, end: 20, both: false },
      { featureId: 'ring', planeTag: 'xy' },
    );
    const solid = adapter.tessellateSolid('ring', flange, adapter.index(flange));
    const topInnerEdge = solid.edges.find((e) => {
      if (e.points.length < 18) return false;
      const r0 = Math.hypot(e.points[0], e.points[1]);
      return Math.abs(e.points[2] - 20) < 0.05 && Math.abs(r0 - 27) < 0.2;
    })!;
    expect(topInnerEdge).toBeTruthy();

    // Even when requesting a huge 12mm radius on the 2mm wall ring, the fillet must clamp inside z=[17.5, 20]
    const prev = buildFilletPreview([topoEdgeRef('ring', topInnerEdge.edgeName, blankSig)], [solid], 12);
    const pos = prev.geometry.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);
    let minZ = Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      minZ = Math.min(minZ, pos.getZ(i));
    }
    expect(minZ).toBeGreaterThanOrEqual(17.5);
    prev.geometry.dispose();
  });

  it('bounds filletMeshSafeRadius by adjacent face width and existing adjacent fillet radius', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { filletMeshSafeRadius } = await import('./filletMesh');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    // Thin 6mm-wide bar (40 x 6 x 20): a 90° top edge has min adjacent face span = 6mm -> safe radius < 6mm
    const bar = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[0, 0], [40, 0], [40, 6], [0, 6]] }],
      { start: 0, end: 20, both: false },
      { featureId: 'bar', planeTag: 'xy' },
    );
    const barSolid = adapter.tessellateSolid('bar', bar, adapter.index(bar));
    const longTopEdge = barSolid.edges.find(
      (e) =>
        e.points.length === 6 &&
        Math.abs(e.points[2] - 20) < 0.05 &&
        Math.abs(e.points[5] - 20) < 0.05 &&
        Math.hypot(e.points[3] - e.points[0], e.points[4] - e.points[1]) > 35,
    )!;
    expect(longTopEdge).toBeTruthy();

    const safeBar = filletMeshSafeRadius([topoEdgeRef('bar', longTopEdge.edgeName, blankSig)], [barSolid]);
    expect(safeBar).toBeGreaterThan(4.5);
    expect(safeBar).toBeLessThan(6);
  });

  it('bounds filletMeshSafeRadius and chamferMeshSafeDistance before reaching an interior hole on a cube', async () => {
    const { SMLibKernelAdapter } = await import('../kernel/adapter');
    const { chamferMeshSafeDistance, filletMeshSafeRadius } = await import('./filletMesh');
    const adapter = new SMLibKernelAdapter();
    await adapter.init();

    const box = adapter.extrudeProfiles(
      { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: [[-50, -50], [50, -50], [50, 50], [-50, 50]] }],
      { start: 0, end: 100, both: false },
      { featureId: 'cube', planeTag: 'xy' },
    );
    const holePts: [number, number][] = Array.from({ length: 48 }, (_, k) => {
      const a = (k / 48) * Math.PI * 2;
      return [25 * Math.cos(a), 25 * Math.sin(a)];
    });
    const hole = adapter.extrudeProfiles(
      { origin: [0, 0, -10], x: [1, 0, 0], normal: [0, 0, 1] },
      [{ uv: holePts }],
      { start: 0, end: 120, both: false },
      { featureId: 'hole', planeTag: 'xy' },
    );
    const holed = adapter.cut(box, hole);
    const solid = adapter.tessellateSolid('cube', holed, adapter.index(holed));

    // Top-right edge at x = 50, z = 100 lies 25mm away from the centered r = 25 hole
    const topRight = solid.edges.find(
      (e) =>
        e.points.length === 6 &&
        Math.abs(e.points[0] - 50) < 0.05 &&
        Math.abs(e.points[2] - 100) < 0.05 &&
        Math.abs(e.points[3] - 50) < 0.05 &&
        Math.abs(e.points[5] - 100) < 0.05,
    )!;
    expect(topRight).toBeTruthy();

    const safeFillet = filletMeshSafeRadius([topoEdgeRef('cube', topRight.edgeName, blankSig)], [solid]);
    const safeChamfer = chamferMeshSafeDistance([chamferEdgeRef('cube', topRight.edgeName, blankSig)], [solid]);
    expect(safeFillet).toBeGreaterThan(20);
    expect(safeFillet).toBeLessThanOrEqual(25);
    expect(safeChamfer).toBeGreaterThan(20);
    expect(safeChamfer).toBeLessThanOrEqual(25);
  });
});
