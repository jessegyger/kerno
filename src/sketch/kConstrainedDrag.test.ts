import { beforeAll, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import { useDocumentStore } from '../core/commands/store';
import { createNewDocument } from '../core/document/types';
import { parameterContext, toExpression } from '../core/expressions/parameters';
import { lineUv, readSketch, solveSketchParams, type SketchParams } from './model';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';
import { findFaceBinding, solveSketchForFaceDrag } from '../solid/sketchFaceLink';

/**
 * Free-floating constrained K sketch (no `fix` constraints, collinear tops/bottoms,
 * parallel diagonal arms, 90° V-crotch angle dimension, redundant horizontal/vertical locks).
 * Regression for PlaneGCS DogLeg QR null-space jumps & sub-step branch flips during drag.
 */
function constrainedKParams(): SketchParams {
  const specs: [string, [number, number], number, number][] = [
    ['l0', [-67.186239, 80.177659], 38.860416, 0],
    ['l1', [-28.325823, 80.177659], 59.079964, -90],
    ['l2', [-28.325822, 21.097695], 79.105541, 48.318237],
    ['l3', [24.278783, 80.177659], 46.64227, 0],
    ['l4', [70.921053, 80.177659], 95.878495, -131.681763],
    ['l5', [7.162556, 8.570817], 96.969748, -41.681763],
    ['l6', [79.584401, -55.913355], 56.338525, 180],
    ['l7', [23.245876, -55.913355], 69.052296, 138.318237],
    ['l8', [-28.325823, -9.994084], 45.919271, -90],
    ['l9', [-28.325823, -55.913355], 38.860416, 180],
    ['l10', [-67.186239, -55.913355], 136.091014, 90],
  ];
  const lines = specs.map(([id, start, len, ang]) => ({
    id,
    start,
    length: toExpression(`${len} mm`, 'length'),
    angle: toExpression(`${ang} deg`, 'angle'),
  }));
  const constraints: SketchParams['constraints'] = {
    c0: { id: 'c0', kind: 'coincident', refs: ['l1_p1', 'l0_p2'] },
    c1: { id: 'c1', kind: 'coincident', refs: ['l2_p1', 'l1_p2'] },
    c2: { id: 'c2', kind: 'coincident', refs: ['l3_p1', 'l2_p2'] },
    c3: { id: 'c3', kind: 'coincident', refs: ['l4_p1', 'l3_p2'] },
    c4: { id: 'c4', kind: 'coincident', refs: ['l5_p1', 'l4_p2'] },
    c5: { id: 'c5', kind: 'coincident', refs: ['l6_p1', 'l5_p2'] },
    c6: { id: 'c6', kind: 'coincident', refs: ['l7_p1', 'l6_p2'] },
    c7: { id: 'c7', kind: 'coincident', refs: ['l8_p1', 'l7_p2'] },
    c8: { id: 'c8', kind: 'coincident', refs: ['l9_p1', 'l8_p2'] },
    c9: { id: 'c9', kind: 'coincident', refs: ['l10_p1', 'l9_p2'] },
    c10: { id: 'c10', kind: 'coincident', refs: ['l10_p2', 'l0_p1'] },
    c11: { id: 'c11', kind: 'collinear', refs: ['l3', 'l0'] },
    c12: { id: 'c12', kind: 'collinear', refs: ['l6', 'l9'] },
    c13: { id: 'c13', kind: 'collinear', refs: ['l1', 'l8'] },
    c14: { id: 'c14', kind: 'parallel', refs: ['l4', 'l2'] },
    c15: { id: 'c15', kind: 'parallel', refs: ['l5', 'l7'] },
    c16: { id: 'c16', kind: 'parallel', refs: ['l8', 'l10'] },
    c17: { id: 'c17', kind: 'horizontal', refs: ['l0'] },
    c18: { id: 'c18', kind: 'horizontal', refs: ['l3'] },
    c19: { id: 'c19', kind: 'horizontal', refs: ['l6'] },
    c20: { id: 'c20', kind: 'horizontal', refs: ['l9'] },
    c21: { id: 'c21', kind: 'vertical', refs: ['l1'] },
    c22: { id: 'c22', kind: 'vertical', refs: ['l8'] },
    c23: { id: 'c23', kind: 'perpendicular', refs: ['l1', 'l0'] },
  };
  const dimensions: SketchParams['dimensions'] = {
    d0: { id: 'd0', kind: 'angle', refs: ['l4', 'l5'], expr: toExpression('90 deg', 'angle'), driving: true },
  };
  return { plane: 'xy', lines, constraints, dimensions };
}

describe('Constrained free-floating K sketch drag stability', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  it('drags top arm and top stem smoothly from -30 to +40 mm without jumping or exploding', () => {
    const params = constrainedKParams();
    const ctx = parameterContext(createNewDocument('K'));
    const basePts = new Map<string, [number, number]>();
    for (const l of params.lines!) {
      const uv = lineUv(l, ctx);
      basePts.set(`${l.id}_p1`, uv.start);
      basePts.set(`${l.id}_p2`, uv.end);
    }

    for (const lineId of ['l3', 'l0']) {
      const uv0 = lineUv(params.lines!.find((l) => l.id === lineId)!, ctx);
      for (const dir of [1, -1]) {
        let prevPts = new Map(basePts);
        let maxStepJump = 0;
        for (let d = 2; d <= 40; d += 2) {
          const dy = dir * d;
          const { params: solved, result } = solveSketchParams(params, ctx, [
            { pointId: `${lineId}_p1`, x: uv0.start[0], y: uv0.start[1] + dy },
            { pointId: `${lineId}_p2`, x: uv0.end[0], y: uv0.end[1] + dy },
          ]);
          expect(result.status === 'ok' || result.status === 'redundant').toBe(true);
          const curPts = new Map<string, [number, number]>();
          for (const l of solved.lines!) {
            const uv = lineUv(l, ctx);
            curPts.set(`${l.id}_p1`, uv.start);
            curPts.set(`${l.id}_p2`, uv.end);
            const p1Prev = prevPts.get(`${l.id}_p1`)!;
            const p2Prev = prevPts.get(`${l.id}_p2`)!;
            maxStepJump = Math.max(
              maxStepJump,
              Math.hypot(uv.start[0] - p1Prev[0], uv.start[1] - p1Prev[1]),
              Math.hypot(uv.end[0] - p2Prev[0], uv.end[1] - p2Prev[1]),
            );
          }
          prevPts = curPts;
        }
        // Previously jumped 39.5 mm / 83 mm on l3 and exploded 6,343 mm on l0
        expect(maxStepJump).toBeLessThan(8);
      }
    }
  });

  it('drags vertical stem wall l1 (lockAxes: x on diagonal end l1_p2) and 3D Push/Pull l3 with zero flailing', () => {
    const params = constrainedKParams();
    const baseDoc = createNewDocument('K');
    const doc = {
      ...baseDoc,
      features: [
        {
          id: 'sk_k',
          type: 'sketch' as const,
          typeVersion: 1,
          name: 'Sketch1',
          suppressed: false,
          refs: {},
          params: params as unknown as Record<string, unknown>,
        },
        {
          id: 'feat_ext1',
          type: 'solid.extrude' as const,
          typeVersion: 1,
          name: 'Extrude1',
          suppressed: false,
          refs: {},
          params: {
            profiles: [{ sketch: 'sk_k', lines: params.lines!.map((l) => l.id) }],
            distance: toExpression('20 mm', 'length'),
            span: 'one',
            operation: 'new',
            body: 'body_1',
          },
          outputs: { bodies: ['body_1'] },
        },
      ],
    };
    const ctx = parameterContext(doc);
    useDocumentStore.setState({ document: structuredClone(doc) });
    useSketchStore.setState({ mode: 'sketch', sketchId: 'sk_k', constraintTool: null, dragSession: null });

    // 1. 2D drag of vertical stem wall l1 left by -20 mm (previously froze at -10 mm and flailed l1_p2.y)
    const mid: [number, number] = [-28.325823, 50];
    expect(useSketchStore.getState().startDragEntity('sk_k', 'l1', mid)).toBe(true);
    let prevP2Y = 21.097695;
    for (let d = -1; d >= -20; d -= 1) {
      useSketchStore.getState().updateDragEntity([mid[0] + d, mid[1]]);
      const curSk = readSketch(useDocumentStore.getState().document.features[0])!;
      const l1 = lineUv(curSk.lines.find((l) => l.id === 'l1')!, ctx);
      expect(l1.start[0]).toBeCloseTo(-28.325823 + d, 1);
      expect(Math.abs(l1.end[1] - prevP2Y)).toBeLessThan(1.5);
      prevP2Y = l1.end[1];
    }

    // 2. 3D Push/Pull on top right arm l3 (+1..+30 mm) stays < 2 mm per 1 mm step
    const binding = findFaceBinding(doc, {
      bodyId: 'body_1',
      faceName: 'feat_ext1/side.top',
      origin: [47.6, 80.177659, 10],
      normal: [0, 1, 0],
    });
    expect(binding?.kind).toBe('sketch-curve');
    if (binding && binding.kind === 'sketch-curve') {
      let prevPts = new Map<string, [number, number]>();
      for (const l of params.lines!) {
        const uv = lineUv(l, ctx);
        prevPts.set(`${l.id}_p1`, uv.start);
        prevPts.set(`${l.id}_p2`, uv.end);
      }
      let maxPullJump = 0;
      for (let d = 1; d <= 30; d += 1) {
        const { solvedParams } = solveSketchForFaceDrag(binding, d, ctx, { allowDimensionEdit: false });
        const curPts = new Map<string, [number, number]>();
        for (const l of solvedParams.lines!) {
          const uv = lineUv(l, ctx);
          curPts.set(`${l.id}_p1`, uv.start);
          curPts.set(`${l.id}_p2`, uv.end);
          const p1Prev = prevPts.get(`${l.id}_p1`)!;
          const p2Prev = prevPts.get(`${l.id}_p2`)!;
          maxPullJump = Math.max(
            maxPullJump,
            Math.hypot(uv.start[0] - p1Prev[0], uv.start[1] - p1Prev[1]),
            Math.hypot(uv.end[0] - p2Prev[0], uv.end[1] - p2Prev[1]),
          );
        }
        prevPts = curPts;
      }
      expect(maxPullJump).toBeLessThan(2.5);
    }

    // 3. 3D Push/Pull on all 4 direction-constrained diagonal walls (l2, l4, l5, l7) stays silky smooth
    for (const diagId of ['l2', 'l4', 'l5', 'l7']) {
      const diagLine = params.lines!.find((l) => l.id === diagId)!;
      const duv = lineUv(diagLine, ctx);
      const midX = (duv.start[0] + duv.end[0]) * 0.5;
      const midY = (duv.start[1] + duv.end[1]) * 0.5;
      const dx = duv.end[0] - duv.start[0];
      const dy = duv.end[1] - duv.start[1];
      const len = Math.hypot(dx, dy);
      const nx = -dy / len;
      const ny = dx / len;
      const diagBinding = findFaceBinding(doc, {
        bodyId: 'body_1',
        faceName: `feat_ext1/side.${diagId}`,
        origin: [midX, midY, 10],
        normal: [nx, ny, 0],
      });
      expect(diagBinding?.kind).toBe('sketch-curve');
      if (diagBinding && diagBinding.kind === 'sketch-curve') {
        let prevPts = new Map<string, [number, number]>();
        for (const l of params.lines!) {
          const uv = lineUv(l, ctx);
          prevPts.set(`${l.id}_p1`, uv.start);
          prevPts.set(`${l.id}_p2`, uv.end);
        }
        let maxDiagJump = 0;
        for (let d = 1; d <= 15; d += 1) {
          const { solvedParams } = solveSketchForFaceDrag(diagBinding, d, ctx, { allowDimensionEdit: false });
          const curPts = new Map<string, [number, number]>();
          for (const l of solvedParams.lines!) {
            const uv = lineUv(l, ctx);
            curPts.set(`${l.id}_p1`, uv.start);
            curPts.set(`${l.id}_p2`, uv.end);
            const p1Prev = prevPts.get(`${l.id}_p1`)!;
            const p2Prev = prevPts.get(`${l.id}_p2`)!;
            maxDiagJump = Math.max(
              maxDiagJump,
              Math.hypot(uv.start[0] - p1Prev[0], uv.start[1] - p1Prev[1]),
              Math.hypot(uv.end[0] - p2Prev[0], uv.end[1] - p2Prev[1]),
            );
          }
          prevPts = curPts;
        }
        expect(maxDiagJump).toBeLessThan(3);
      }
    }
  });

  it('commits top-left horizontal line l0 drag without snapping back on mouse-up', () => {
    const params = constrainedKParams();
    const baseDoc = createNewDocument('K');
    const doc = {
      ...baseDoc,
      features: [
        {
          id: 'sk_k',
          type: 'sketch' as const,
          typeVersion: 1,
          name: 'Sketch1',
          suppressed: false,
          refs: {},
          params: params as unknown as Record<string, unknown>,
        },
      ],
    };
    const ctx = parameterContext(doc);
    useDocumentStore.setState({ document: structuredClone(doc) });
    useSketchStore.setState({ mode: 'sketch', sketchId: 'sk_k', constraintTool: null, dragSession: null });

    const mid: [number, number] = [-47.756, 80.177659];
    expect(useSketchStore.getState().startDragEntity('sk_k', 'l0', mid)).toBe(true);
    for (let dy = -2; dy >= -24; dy -= 2) {
      useSketchStore.getState().updateDragEntity([mid[0], mid[1] + dy]);
    }
    const beforeDrop = readSketch(useDocumentStore.getState().document.features[0])!;
    const l0Before = lineUv(beforeDrop.lines.find((l) => l.id === 'l0')!, ctx);
    const l3Before = lineUv(beforeDrop.lines.find((l) => l.id === 'l3')!, ctx);

    // Mouse-up commit must stay at the exact dropped coordinates (0.00 mm snap-back!)
    useSketchStore.getState().commitDragEntity();
    const afterDrop = readSketch(useDocumentStore.getState().document.features[0])!;
    const l0After = lineUv(afterDrop.lines.find((l) => l.id === 'l0')!, ctx);
    const l3After = lineUv(afterDrop.lines.find((l) => l.id === 'l3')!, ctx);

    expect(l0After.start[1]).toBeCloseTo(l0Before.start[1], 2);
    expect(l0After.end[1]).toBeCloseTo(l0Before.end[1], 2);
    expect(l3After.start[0]).toBeCloseTo(l3Before.start[0], 2);
    expect(l3After.start[1]).toBeCloseTo(l3Before.start[1], 2);
    expect(l3After.end[0]).toBeCloseTo(l3Before.end[0], 2);
    expect(l3After.end[1]).toBeCloseTo(l3Before.end[1], 2);
  });
});
