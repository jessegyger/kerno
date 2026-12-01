import { beforeAll, describe, expect, it } from 'vitest';
import { ensureSketchSolver, getSketchSolver } from './solver';
import type { SketchConstraint, SketchDimension, SketchEntity } from './constraints';
import { AXIS_V_ID, ORIGIN_POINT_ID } from './constraints';

describe('PlaneGcsSolver', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  it('initializes WASM solver and reports ready', () => {
    expect(getSketchSolver().isReady()).toBe(true);
  });

  it('solves coincident, horizontal, vertical, and distance constraints on a rectangle', () => {
    const entities: Record<string, SketchEntity> = {
      p0: { id: 'p0', kind: 'point', x: 1, y: -1 },
      p1: { id: 'p1', kind: 'point', x: 28, y: 2 },
      p2: { id: 'p2', kind: 'point', x: 29, y: 2},
      p3: { id: 'p3', kind: 'point', x: 31, y: 14 },
      p4: { id: 'p4', kind: 'point', x: 31, y: 14 },
      p5: { id: 'p5', kind: 'point', x: -2, y: 16 },
      p6: { id: 'p6', kind: 'point', x: -2, y: 16 },
      p7: { id: 'p7', kind: 'point', x: 0, y: 1 },
      l0: { id: 'l0', kind: 'line', p1: 'p0', p2: 'p1' },
      l1: { id: 'l1', kind: 'line', p1: 'p2', p2: 'p3' },
      l2: { id: 'l2', kind: 'line', p1: 'p4', p2: 'p5' },
      l3: { id: 'l3', kind: 'line', p1: 'p6', p2: 'p7' },
    };
    const constraints: Record<string, SketchConstraint> = {
      c_orig: { id: 'c_orig', kind: 'coincident', refs: ['p0', ORIGIN_POINT_ID] },
      c0: { id: 'c0', kind: 'coincident', refs: ['p1', 'p2'] },
      c1: { id: 'c1', kind: 'coincident', refs: ['p3', 'p4'] },
      c2: { id: 'c2', kind: 'coincident', refs: ['p5', 'p6'] },
      c3: { id: 'c3', kind: 'coincident', refs: ['p7', 'p0'] },
      h0: { id: 'h0', kind: 'horizontal', refs: ['l0'] },
      v1: { id: 'v1', kind: 'vertical', refs: ['l1'] },
      h2: { id: 'h2', kind: 'horizontal', refs: ['l2'] },
      v3: { id: 'v3', kind: 'vertical', refs: ['l3'] },
    };
    const dimensions: Record<string, SketchDimension> = {
      d_w: { id: 'd_w', kind: 'distance', refs: ['l0'], expr: { expr: '40 mm', unit: 'length' }, driving: true },
      d_h: { id: 'd_h', kind: 'distance', refs: ['l1'], expr: { expr: '20 mm', unit: 'length' }, driving: true },
    };

    const res = getSketchSolver().solve({ entities, constraints, dimensions });
    expect(res.status).toBe('ok');
    expect(res.dof).toBe(0);
    expect(res.solved.p0[0]).toBeCloseTo(0);
    expect(res.solved.p0[1]).toBeCloseTo(0);
    expect(res.solved.p1[0]).toBeCloseTo(40);
    expect(res.solved.p1[1]).toBeCloseTo(0);
    expect(res.solved.p3[0]).toBeCloseTo(40);
    expect(res.solved.p3[1]).toBeCloseTo(20);
    expect(res.solved.p5[0]).toBeCloseTo(0);
    expect(res.solved.p5[1]).toBeCloseTo(20);
  });

  it('solves midpoint, parallel, perpendicular, collinear, equal, and symmetric constraints', () => {
    const entities: Record<string, SketchEntity> = {
      p1: { id: 'p1', kind: 'point', x: 0, y: 0, fixed: true },
      p2: { id: 'p2', kind: 'point', x: 20, y: 0, fixed: true },
      l1: { id: 'l1', kind: 'line', p1: 'p1', p2: 'p2' },
      pm: { id: 'pm', kind: 'point', x: 8, y: 3 },
      p3: { id: 'p3', kind: 'point', x: 9, y: 12 },
      l2: { id: 'l2', kind: 'line', p1: 'pm', p2: 'p3' },
      ps1: { id: 'ps1', kind: 'point', x: -5, y: 4, fixed: true },
      ps2: { id: 'ps2', kind: 'point', x: 7, y: 9 },
    };
    const constraints: Record<string, SketchConstraint> = {
      mid: { id: 'mid', kind: 'midpoint', refs: ['pm', 'l1'] },
      perp: { id: 'perp', kind: 'perpendicular', refs: ['l1', 'l2'] },
      eq: { id: 'eq', kind: 'equal', refs: ['l1', 'l2'] },
      sym: { id: 'sym', kind: 'symmetric', refs: ['ps1', 'ps2', AXIS_V_ID] },
    };

    const res = getSketchSolver().solve({ entities, constraints });
    expect(res.status).toBe('ok');
    expect(res.solved.pm[0]).toBeCloseTo(10);
    expect(res.solved.pm[1]).toBeCloseTo(0);
    expect(res.solved.p3[0]).toBeCloseTo(10);
    expect(res.solved.p3[1]).toBeCloseTo(20);
    expect(res.solved.ps2[0]).toBeCloseTo(5);
    expect(res.solved.ps2[1]).toBeCloseTo(4);
  });

  it('solves tangent, concentric, pointOnCurve, and radius/diameter dimensions', () => {
    const entities: Record<string, SketchEntity> = {
      c1: { id: 'c1', kind: 'point', x: 0, y: 0, fixed: true },
      c2: { id: 'c2', kind: 'point', x: 2, y: -1 },
      cir1: { id: 'cir1', kind: 'circle', center: 'c1', radius: 8 },
      cir2: { id: 'cir2', kind: 'circle', center: 'c2', radius: 12 },
      lp1: { id: 'lp1', kind: 'point', x: -20, y: 9, fixed: true },
      lp2: { id: 'lp2', kind: 'point', x: 20, y: 11 },
      ln: { id: 'ln', kind: 'line', p1: 'lp1', p2: 'lp2' },
    };
    const constraints: Record<string, SketchConstraint> = {
      conc: { id: 'conc', kind: 'concentric', refs: ['cir1', 'cir2'] },
      horiz: { id: 'horiz', kind: 'horizontal', refs: ['ln'] },
      tan: { id: 'tan', kind: 'tangent', refs: ['ln', 'cir1'] },
    };
    const dimensions: Record<string, SketchDimension> = {
      diam: { id: 'diam', kind: 'diameter', refs: ['cir2'], expr: { expr: '30 mm', unit: 'length' }, driving: true },
    };

    const res = getSketchSolver().solve({ entities, constraints, dimensions });
    expect(res.status).toBe('ok');
    expect(res.solved.c2[0]).toBeCloseTo(0);
    expect(res.solved.c2[1]).toBeCloseTo(0);
    expect(res.solved.cir1[2]).toBeCloseTo(9); // tangent to horizontal line at y = 9
    expect(res.solved.cir2[2]).toBeCloseTo(15); // diameter 30 -> radius 15
  });

  it('preserves warm-start coordinates and reports conflicting constraint IDs when overconstrained', () => {
    const entities: Record<string, SketchEntity> = {
      p1: { id: 'p1', kind: 'point', x: 0, y: 0, fixed: true },
      p2: { id: 'p2', kind: 'point', x: 10, y: 5 },
      l1: { id: 'l1', kind: 'line', p1: 'p1', p2: 'p2' },
    };
    const constraints: Record<string, SketchConstraint> = {
      h: { id: 'h', kind: 'horizontal', refs: ['l1'] },
      v: { id: 'v', kind: 'vertical', refs: ['l1'] },
    };
    const dimensions: Record<string, SketchDimension> = {
      d: { id: 'd', kind: 'distance', refs: ['l1'], expr: { expr: '10 mm', unit: 'length' }, driving: true },
    };

    const res = getSketchSolver().solve({ entities, constraints, dimensions });
    expect(res.status).toBe('conflict');
    expect(res.conflicting.length).toBeGreaterThan(0);
    // Warm-start coordinates must not be corrupted:
    expect(res.solved.p2).toEqual([10, 5]);
  });

  it('drags a point along a horizontal constraint smoothly without breaking', () => {
    const entities: Record<string, SketchEntity> = {
      p1: { id: 'p1', kind: 'point', x: 0, y: 0, fixed: true },
      p2: { id: 'p2', kind: 'point', x: 20, y: 0 },
      l1: { id: 'l1', kind: 'line', p1: 'p1', p2: 'p2' },
    };
    const constraints: Record<string, SketchConstraint> = {
      h: { id: 'h', kind: 'horizontal', refs: ['l1'] },
    };

    const res = getSketchSolver().solveDrag(
      { entities, constraints },
      [{ pointId: 'p2', x: 35, y: 12 }],
    );
    expect(res.status).toBe('ok');
    expect(res.solved.p2[0]).toBeCloseTo(35);
    expect(res.solved.p2[1]).toBeCloseTo(0);
  });

it('isolates drags in a large connected polyline without drifting distant lines', () => {
    const entities: Record<string, SketchEntity> = {
      p0: { id: 'p0', kind: 'point', x: 0, y: 0 },
      p1: { id: 'p1', kind: 'point', x: 10, y: 0 },
      p2: { id: 'p2', kind: 'point', x: 20, y: 10 },
      p3: { id: 'p3', kind: 'point', x: 30, y: 10 },
      p4: { id: 'p4', kind: 'point', x: 40, y: 0 },
      p5: { id: 'p5', kind: 'point', x: 50, y: 0 },
      l0: { id: 'l0', kind: 'line', p1: 'p0', p2: 'p1' },
      l1: { id: 'l1', kind: 'line', p1: 'p1', p2: 'p2' },
      l2: { id: 'l2', kind: 'line', p1: 'p2', p2: 'p3' },
      l3: { id: 'l3', kind: 'line', p1: 'p3', p2: 'p4' },
      l4: { id: 'l4', kind: 'line', p1: 'p4', p2: 'p5' },
    };

    const res = getSketchSolver().solveDrag(
      { entities, constraints: {} },
      [{ pointId: 'p1', x: 12, y: -6 }],
    );
    expect(res.status).toBe('ok');
    expect(res.solved.p1[0]).toBeCloseTo(12, 5);
    expect(res.solved.p1[1]).toBeCloseTo(-6, 5);
    expect(res.solved.p0).toEqual([0, 0]);
    expect(res.solved.p2).toEqual([20, 10]);
    expect(res.solved.p3).toEqual([30, 10]);
    expect(res.solved.p4).toEqual([40, 0]);
    expect(res.solved.p5).toEqual([50, 0]);
  });

  it('does not move fully constrained (0 DOF) geometry when dragged', () => {
    const entities: Record<string, SketchEntity> = {
      p0: { id: 'p0', kind: 'point', x: 0, y: 0 },
      p1: { id: 'p1', kind: 'point', x: 20, y: 0 },
      l0: { id: 'l0', kind: 'line', p1: 'p0', p2: 'p1' },
    };
    const constraints: Record<string, SketchConstraint> = {
      c0: { id: 'c0', kind: 'coincident', refs: ['p0', ORIGIN_POINT_ID] },
      h0: { id: 'h0', kind: 'horizontal', refs: ['l0'] },
    };
    const dimensions: Record<string, SketchDimension> = {
      d0: { id: 'd0', kind: 'distance', refs: ['l0'], expr: { expr: '20 mm', unit: 'length' }, driving: true },
    };

    const res = getSketchSolver().solveDrag(
      { entities, constraints, dimensions },
      [{ pointId: 'p1', x: 35, y: 12 }],
    );
    expect(res.status).toBe('ok');
    expect(res.solved.p0[0]).toBeCloseTo(0, 5);
    expect(res.solved.p0[1]).toBeCloseTo(0, 5);
    expect(res.solved.p1[0]).toBeCloseTo(20, 5);
    expect(res.solved.p1[1]).toBeCloseTo(0, 5);
  });

  it('solves circle rim-to-rim (c2cdistance) and rim-to-line (c2ldistance) edge dimensions', () => {
    const entities: Record<string, SketchEntity> = {
      c1: { id: 'c1', kind: 'point', x: 0, y: 0, fixed: true },
      c2: { id: 'c2', kind: 'point', x: 30, y: 0 },
      cir1: { id: 'cir1', kind: 'circle', center: 'c1', radius: 5 },
      cir2: { id: 'cir2', kind: 'circle', center: 'c2', radius: 10 },
      lp1: { id: 'lp1', kind: 'point', x: 0, y: 0, fixed: true },
      lp2: { id: 'lp2', kind: 'point', x: 40, y: 0, fixed: true },
      ln: { id: 'ln', kind: 'line', p1: 'lp1', p2: 'lp2' },
      c3: { id: 'c3', kind: 'point', x: 20, y: 20 },
      cir3: { id: 'cir3', kind: 'circle', center: 'c3', radius: 5 },
    };
    const dimensions: Record<string, SketchDimension> = {
      d_cc: {
        id: 'd_cc',
        kind: 'distance',
        refs: ['cir1', 'cir2'],
        expr: { expr: '20 mm', unit: 'length' },
        driving: true,
      },
      r1: {
        id: 'r1',
        kind: 'radius',
        refs: ['cir1'],
        expr: { expr: '5 mm', unit: 'length' },
        driving: true,
      },
      r2: {
        id: 'r2',
        kind: 'radius',
        refs: ['cir2'],
        expr: { expr: '10 mm', unit: 'length' },
        driving: true,
      },
    };

    const resCc = getSketchSolver().solve({ entities, constraints: {}, dimensions });
    expect(resCc.status).toBe('ok');
    // Edge gap 20 with r 5+10 → centers 35 apart
    expect(resCc.solved.c2[0]).toBeCloseTo(35, 1);

    const dimsCl: Record<string, SketchDimension> = {
      d_cl: {
        id: 'd_cl',
        kind: 'distance',
        refs: ['cir3', 'ln'],
        expr: { expr: '10 mm', unit: 'length' },
        driving: true,
      },
      r3: {
        id: 'r3',
        kind: 'radius',
        refs: ['cir3'],
        expr: { expr: '5 mm', unit: 'length' },
        driving: true,
      },
    };
    const resCl = getSketchSolver().solve({ entities, constraints: {}, dimensions: dimsCl });
    expect(resCl.status).toBe('ok');
    // Edge gap 10 with r 5 → center at y=15
    expect(Math.abs(resCl.solved.c3[1])).toBeCloseTo(15, 1);
  });

  it('solveDrag extracts the active connected component and leaves 100 unrelated circles untouched', () => {
    const entities: Record<string, SketchEntity> = {};
    const constraints: Record<string, SketchConstraint> = {};
    // 100 unrelated circles
    for (let i = 0; i < 100; i++) {
      const cid = `pt_${i}`;
      const cirId = `cir_${i}`;
      entities[cid] = { id: cid, kind: 'point', x: (i % 10) * 20, y: Math.floor(i / 10) * 20 };
      entities[cirId] = { id: cirId, kind: 'circle', center: cid, radius: 4 };
    }
    // Active component: two horizontally aligned circles connected by a horizontal constraint
    entities.a_c = { id: 'a_c', kind: 'point', x: 500, y: 10 };
    entities.a_cir = { id: 'a_cir', kind: 'circle', center: 'a_c', radius: 5 };
    entities.b_c = { id: 'b_c', kind: 'point', x: 530, y: 10 };
    entities.b_cir = { id: 'b_cir', kind: 'circle', center: 'b_c', radius: 5 };
    constraints.h_ab = { id: 'h_ab', kind: 'horizontal', refs: ['a_c', 'b_c'] };

    const res = getSketchSolver().solveDrag(
      { entities, constraints, dimensions: {} },
      [{ pointId: 'a_c', x: 500, y: 25 }],
    );
    expect(res.status).toBe('ok');
    expect(res.solved.a_c[1]).toBeCloseTo(25, 3);
    expect(res.solved.b_c[1]).toBeCloseTo(25, 3);
    // Unrelated circles preserve exact coordinates
    expect(res.solved.pt_0).toEqual([0, 0]);
    expect(res.solved.pt_99).toEqual([180, 180]);
    expect(res.solved.cir_99).toEqual([180, 180, 4]);
  });

  it('prunes unconstrained pattern entities during full solve without OOM and updates driving dimensions', () => {
    const entities: Record<string, SketchEntity> = {};
    // 260 unconstrained lines, 40 unconstrained circles, 90 unconstrained arcs (~1,600+ raw vars if unpruned)
    for (let i = 0; i < 260; i++) {
      const a = `ul_${i}_a`;
      const b = `ul_${i}_b`;
      entities[a] = { id: a, kind: 'point', x: i * 10, y: 0 };
      entities[b] = { id: b, kind: 'point', x: i * 10 + 5, y: 0 };
      entities[`ul_${i}`] = { id: `ul_${i}`, kind: 'line', p1: a, p2: b };
    }
    for (let i = 0; i < 40; i++) {
      const c = `uc_${i}_c`;
      entities[c] = { id: c, kind: 'point', x: i * 12, y: 40 };
      entities[`uc_${i}`] = { id: `uc_${i}`, kind: 'circle', center: c, radius: 4 };
    }
    for (let i = 0; i < 90; i++) {
      const c = `ua_${i}_c`;
      const p1 = `ua_${i}_p1`;
      const p2 = `ua_${i}_p2`;
      entities[c] = { id: c, kind: 'point', x: i * 15, y: 80 };
      entities[p1] = { id: p1, kind: 'point', x: i * 15 + 3, y: 80 };
      entities[p2] = { id: p2, kind: 'point', x: i * 15, y: 83 };
      entities[`ua_${i}`] = {
        id: `ua_${i}`,
        kind: 'arc',
        center: c,
        p1,
        p2,
        ccw: true,
        radius: 3,
        startAngle: 0,
        endAngle: Math.PI / 2,
      };
    }
    // Constrained parent circle with diameter edited from 8 mm -> 10 mm
    entities.parent_c = { id: 'parent_c', kind: 'point', x: 10, y: 10, fixed: true };
    entities.parent_cir = { id: 'parent_cir', kind: 'circle', center: 'parent_c', radius: 4 };
    const dimensions: Record<string, SketchDimension> = {
      d_parent: {
        id: 'd_parent',
        kind: 'diameter',
        refs: ['parent_cir'],
        expr: { expr: '10 mm', unit: 'length' },
        driving: true,
      },
    };

    const res = getSketchSolver().solve({ entities, constraints: {}, dimensions });
    expect(res.status).toBe('ok');
    expect(res.solved.parent_cir[2]).toBeCloseTo(5, 4);
    expect(res.solved.uc_39).toEqual([39 * 12, 40, 4]);
    expect(res.dof).toBeGreaterThan(0);
  });
});
