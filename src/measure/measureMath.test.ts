import { describe, expect, it } from 'vitest';
import {
  analyzeSolidEdge,
  analyzeSolidFace,
  measurePair,
  measureSingle,
  type MeasureEntity,
  type Vec3,
} from './measureMath';
import type { TessellatedEdgeWire, TessellatedFaceMesh } from '../kernel/adapter';

function makeLine(id: string, a: Vec3, b: Vec3): Extract<MeasureEntity, { kind: 'line' }> {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  return {
    kind: 'line',
    id,
    label: id,
    source: 'sketch',
    a,
    b,
    length,
  };
}

function makeCircle(
  id: string,
  center: Vec3,
  radius: number,
  normal: Vec3 = [0, 0, 1],
  opts?: { isArc?: boolean; start?: Vec3; end?: Vec3; mid?: Vec3; sweepDeg?: number },
): Extract<MeasureEntity, { kind: 'circle' }> {
  const sweepDeg = opts?.sweepDeg ?? 360;
  return {
    kind: 'circle',
    id,
    label: id,
    source: 'sketch',
    center,
    radius,
    normal,
    isArc: Boolean(opts?.isArc),
    start: opts?.start,
    end: opts?.end,
    mid: opts?.mid,
    sweepDeg,
    arcLength: radius * ((sweepDeg * Math.PI) / 180),
  };
}

function makePlaneFace(
  id: string,
  origin: Vec3,
  normal: Vec3,
  size = 20,
  centroid?: Vec3,
): Extract<MeasureEntity, { kind: 'face' }> {
  const c = centroid ?? origin;
  return {
    kind: 'face',
    id,
    label: id,
    source: 'solid',
    surfaceType: 'plane',
    origin,
    centroid: c,
    normal,
    area: size * size,
    perimeter: size * 4,
  };
}

function makeQuadFaceMesh(
  faceName: string,
  pts: [Vec3, Vec3, Vec3, Vec3],
  normal: Vec3,
): TessellatedFaceMesh {
  const positions = new Float32Array([
    ...pts[0],
    ...pts[1],
    ...pts[2],
    ...pts[3],
  ]);
  const normals = new Float32Array([
    ...normal,
    ...normal,
    ...normal,
    ...normal,
  ]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return {
    faceName,
    geomType: 'plane',
    positions,
    normals,
    indices,
  };
}

describe('measureMath', () => {
  it('measures single line length and deltas', () => {
    const line = makeLine('L1', [0, 0, 0], [30, 40, 0]);
    const res = measureSingle(line);
    expect(res.mode).toBe('single');
    expect(res.primaryCopyValue).toBe('50');
    expect(res.delta?.dx).toBeCloseTo(30, 5);
    expect(res.delta?.dy).toBeCloseTo(40, 5);
    expect(res.visuals[0]?.kind).toBe('linear');
  });

  it('measures parallel lines with perpendicular distance', () => {
    const l1 = makeLine('L1', [0, 0, 0], [40, 0, 0]);
    const l2 = makeLine('L2', [10, 15, 0], [50, 15, 0]);
    const res = measurePair(l1, l2);
    expect(res.summaryTitle).toBe('Parallel Distance');
    expect(res.primaryCopyValue).toBe('15');
    expect(res.visuals[0]?.kind).toBe('linear');
  });

  it('measures non-parallel lines with angle and curved arc arrow', () => {
    const l1 = makeLine('L1', [0, 0, 0], [20, 0, 0]);
    const l2 = makeLine('L2', [0, 0, 0], [0, 20, 0]);
    const res = measurePair(l1, l2);
    expect(res.summaryTitle).toBe('Angle Between Lines');
    expect(res.primaryCopyValue).toBe('90');
    const vis = res.visuals[0];
    expect(vis?.kind).toBe('angular');
    if (vis?.kind === 'angular') {
      expect(vis.arc?.points.length).toBeGreaterThan(5);
    }
  });

  it('measures 3D skew lines with both angle and minimum skew gap', () => {
    const l1 = makeLine('L1', [0, 0, 0], [20, 0, 0]);
    const l2 = makeLine('L2', [0, 0, 12], [0, 20, 12]);
    const res = measurePair(l1, l2);
    expect(res.primaryCopyValue).toBe('90');
    expect(res.metrics.some((m) => m.label === 'Skew Gap' && m.copyValue === '12')).toBe(true);
    const vis = res.visuals[0];
    expect(vis?.kind).toBe('angular');
    if (vis?.kind === 'angular') {
      expect(vis.secondaryCallout?.label).toContain('12');
    }
  });

  it('measures single circle and single arc properties', () => {
    const cir = makeCircle('C1', [10, 10, 0], 12);
    const cirRes = measureSingle(cir);
    expect(cirRes.summaryTitle).toBe('Circle Properties');
    expect(cirRes.primaryValue).toContain('Ø');
    expect(cirRes.metrics.some((m) => m.label === 'Radius' && m.copyValue === '12')).toBe(true);
    expect(cirRes.metrics.some((m) => m.label === 'Diameter' && m.copyValue === '24')).toBe(true);

    const arc = makeCircle('A1', [0, 0, 0], 10, [0, 0, 1], {
      isArc: true,
      start: [10, 0, 0],
      end: [0, 10, 0],
      mid: [Math.SQRT1_2 * 10, Math.SQRT1_2 * 10, 0],
      sweepDeg: 90,
    });
    const arcRes = measureSingle(arc);
    expect(arcRes.summaryTitle).toBe('Arc Properties');
    expect(arcRes.metrics.some((m) => m.label === 'Sweep' && m.copyValue === '90')).toBe(true);
    expect(arcRes.metrics.some((m) => m.label === 'Arc Length' && Number(m.copyValue) > 15.7)).toBe(true);
  });

  it('measures circle-to-line and arc-to-line tangent distance like sketch dimensions', () => {
    const cir = makeCircle('C1', [15, 25, 0], 5);
    const line = makeLine('L1', [0, 0, 0], [30, 0, 0]);
    const res = measurePair(cir, line);
    expect(res.summaryTitle).toBe('Tangent Distance');
    expect(res.primaryCopyValue).toBe('20');
    expect(res.metrics.some((m) => m.label === 'Center to Line' && m.copyValue === '25')).toBe(true);
    expect(res.metrics.some((m) => m.label === 'Max Rim Distance' && m.copyValue === '30')).toBe(true);

    // Line intersecting inside circle still reports |centerToLine - radius|
    const innerLine = makeLine('L2', [0, 22, 0], [30, 22, 0]);
    const innerRes = measurePair(cir, innerLine);
    expect(innerRes.primaryCopyValue).toBe('2');

    // Arc to line gives same tangent distance
    const arc = makeCircle('A1', [15, 25, 0], 5, [0, 0, 1], {
      isArc: true,
      start: [20, 25, 0],
      end: [10, 25, 0],
      mid: [15, 30, 0],
      sweepDeg: 180,
    });
    const arcLineRes = measurePair(arc, line);
    expect(arcLineRes.primaryCopyValue).toBe('20');
  });

  it('measures parallel and concentric circles', () => {
    const c1 = makeCircle('C1', [0, 0, 0], 5);
    const c2 = makeCircle('C2', [0, 0, 0], 12);
    const concentric = measurePair(c1, c2);
    expect(concentric.summaryTitle).toBe('Concentric Radial Gap');
    expect(concentric.primaryCopyValue).toBe('7');

    const c3 = makeCircle('C3', [30, 0, 0], 5);
    const apart = measurePair(c1, c3);
    expect(apart.primaryCopyValue).toBe('20');
    expect(apart.metrics.some((m) => m.label === 'Center Distance' && m.copyValue === '30')).toBe(true);
    expect(apart.metrics.some((m) => m.label === 'Min Rim Distance' && m.copyValue === '20')).toBe(true);
  });

  it('measures single planar face area and perimeter', () => {
    const mesh = makeQuadFaceMesh(
      'F1',
      [
        [0, 0, 10],
        [20, 0, 10],
        [20, 10, 10],
        [0, 10, 10],
      ],
      [0, 0, 1],
    );
    const entity = analyzeSolidFace('body_1', 0, [mesh], [10, 5, 10], [0, 0, 1], 'Box');
    expect(entity.kind).toBe('face');
    if (entity.kind === 'face') {
      expect(entity.surfaceType).toBe('plane');
      expect(entity.area).toBeCloseTo(200, 4);
      expect(entity.perimeter).toBeCloseTo(60, 4);
    }
    const single = measureSingle(entity);
    expect(single.summaryTitle).toBe('Face Properties');
    expect(single.primaryCopyValue).toBe('200');
  });

  it('measures parallel faces distance and angled faces with curved arrow', () => {
    const f1 = makePlaneFace('F1', [0, 0, 0], [0, 0, 1], 20, [10, 10, 0]);
    const f2 = makePlaneFace('F2', [0, 0, 25], [0, 0, 1], 20, [10, 10, 25]);
    const parallel = measurePair(f1, f2);
    expect(parallel.summaryTitle).toBe('Parallel Face Distance');
    expect(parallel.primaryCopyValue).toBe('25');

    const fAngled = makePlaneFace('F3', [0, 0, 0], [0, -Math.SQRT1_2, Math.SQRT1_2], 20, [10, 10, 10]);
    const angled = measurePair(f1, fAngled);
    expect(angled.summaryTitle).toBe('Angle Between Faces');
    expect(angled.primaryCopyValue).toBe('45');
    const vis = angled.visuals[0];
    expect(vis?.kind).toBe('angular');
    if (vis?.kind === 'angular') {
      expect(vis.arc?.points.length).toBeGreaterThan(5);
    }
  });

  it('detects circular solid edges from polyline points', () => {
    const pts: number[] = [];
    const steps = 32;
    const r = 8;
    for (let i = 0; i <= steps; i += 1) {
      const a = (i / steps) * Math.PI * 2;
      pts.push(Math.cos(a) * r + 5, Math.sin(a) * r - 3, 10);
    }
    const edge: TessellatedEdgeWire = {
      edgeName: 'E_CIRCLE',
      points: new Float32Array(pts),
    };
    const ent = analyzeSolidEdge('body_1', edge, undefined, 'Cylinder');
    expect(ent.kind).toBe('circle');
    if (ent.kind === 'circle') {
      expect(ent.radius).toBeCloseTo(8, 2);
      expect(ent.center[0]).toBeCloseTo(5, 2);
      expect(ent.center[1]).toBeCloseTo(-3, 2);
      expect(ent.center[2]).toBeCloseTo(10, 2);
    }
  });

  it('measures cylindrical fillet faces by radius instead of cylinder diameter', () => {
    const filletMesh: TessellatedFaceMesh = {
      faceName: 'F_FILLET',
      geomType: 'cylinder',
      isFillet: true,
      filletRadius: 3,
      positions: new Float32Array([
        3, 0, 0,
        2.12132, 2.12132, 0,
        0, 3, 0,
        3, 0, 10,
        2.12132, 2.12132, 10,
        0, 3, 10,
      ]),
      normals: new Float32Array([
        1, 0, 0,
        Math.SQRT1_2, Math.SQRT1_2, 0,
        0, 1, 0,
        1, 0, 0,
        Math.SQRT1_2, Math.SQRT1_2, 0,
        0, 1, 0,
      ]),
      indices: new Uint32Array([0, 1, 3, 1, 4, 3, 1, 2, 4, 2, 5, 4]),
    };

    const ent = analyzeSolidFace('body_1', 0, [filletMesh], [2.1, 2.1, 5], [Math.SQRT1_2, Math.SQRT1_2, 0], 'Part');
    expect(ent.kind).toBe('face');
    if (ent.kind === 'face') {
      expect(ent.isFillet).toBe(true);
      expect(ent.radius).toBe(3);
    }
    const single = measureSingle(ent);
    expect(single.summaryTitle).toBe('Fillet');
    expect(single.primaryCopyValue).toBe('3');
    expect(single.primaryValue).toContain('R');
    expect(single.visuals[0]?.kind).toBe('radial');
  });
});
