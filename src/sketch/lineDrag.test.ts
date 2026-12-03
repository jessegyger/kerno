import { beforeAll, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import { useDocumentStore } from '../core/commands/store';
import { ensureSketchSolver } from './solver';
import { readSketch, type SketchParams } from './model';
import { useSketchStore } from './store';

beforeAll(async () => {
  await ensureSketchSolver();
});

describe('connected diagonal line dragging', () => {
  it('slides a parallel-constrained diagonal line smoothly along adjacent vertical and horizontal walls without wiggling', () => {
    useDocumentStore.getState().reset();
    const baseDoc = useDocumentStore.getState().document;
    // Chamfered corner matching Kerno_K's lower inner diagonal:
    // vertical wall (0,0)->(0,30), diagonal (0,30)->(24,10) parallel to outer diagonal (10,40)->(34,20),
    // horizontal floor (24,10)->(50,10).
    const diagLen = Math.hypot(24, -20);
    const diagAngDeg = (Math.atan2(-20, 24) * 180) / Math.PI;
    const params: SketchParams = {
      plane: 'xy',
      lines: [
        { id: 'vwall', start: [0, 0], length: '30 mm', angle: '90 deg', p1: 'vwall_p1', p2: 'vwall_p2' },
        { id: 'diag', start: [0, 30], length: `${diagLen} mm`, angle: `${diagAngDeg} deg`, p1: 'diag_p1', p2: 'diag_p2' },
        { id: 'hfloor', start: [24, 10], length: '26 mm', angle: '0 deg', p1: 'hfloor_p1', p2: 'hfloor_p2' },
        { id: 'outer', start: [10, 40], length: `${diagLen} mm`, angle: `${diagAngDeg} deg`, p1: 'outer_p1', p2: 'outer_p2' },
      ],
      constraints: {
        c_v: { id: 'c_v', kind: 'vertical', refs: ['vwall'] },
        c_h: { id: 'c_h', kind: 'horizontal', refs: ['hfloor'] },
        c_par: { id: 'c_par', kind: 'parallel', refs: ['diag', 'outer'] },
        c_j1: { id: 'c_j1', kind: 'coincident', refs: ['vwall_p2', 'diag_p1'] },
        c_j2: { id: 'c_j2', kind: 'coincident', refs: ['diag_p2', 'hfloor_p1'] },
      },
      entities: {
        vwall_p1: { id: 'vwall_p1', kind: 'point', x: 0, y: 0, fixed: true },
        vwall_p2: { id: 'vwall_p2', kind: 'point', x: 0, y: 30 },
        vwall: { id: 'vwall', kind: 'line', p1: 'vwall_p1', p2: 'vwall_p2' },
        diag_p1: { id: 'diag_p1', kind: 'point', x: 0, y: 30 },
        diag_p2: { id: 'diag_p2', kind: 'point', x: 24, y: 10 },
        diag: { id: 'diag', kind: 'line', p1: 'diag_p1', p2: 'diag_p2' },
        hfloor_p1: { id: 'hfloor_p1', kind: 'point', x: 24, y: 10 },
        hfloor_p2: { id: 'hfloor_p2', kind: 'point', x: 50, y: 10, fixed: true },
        hfloor: { id: 'hfloor', kind: 'line', p1: 'hfloor_p1', p2: 'hfloor_p2' },
        outer_p1: { id: 'outer_p1', kind: 'point', x: 10, y: 40, fixed: true },
        outer_p2: { id: 'outer_p2', kind: 'point', x: 34, y: 20, fixed: true },
        outer: { id: 'outer', kind: 'line', p1: 'outer_p1', p2: 'outer_p2' },
      },
      solved: {
        vwall_p1: [0, 0],
        vwall_p2: [0, 30],
        diag_p1: [0, 30],
        diag_p2: [24, 10],
        hfloor_p1: [24, 10],
        hfloor_p2: [50, 10],
        outer_p1: [10, 40],
        outer_p2: [34, 20],
      },
    };
    const doc = {
      ...baseDoc,
      features: [
        ...baseDoc.features,
        {
          id: 'sk_k_diag',
          type: 'sketch' as const,
          typeVersion: 1,
          name: 'Sketch1',
          suppressed: false,
          refs: {},
          params: params as unknown as Record<string, unknown>,
        },
      ],
    };
    useDocumentStore.setState({ document: doc });
    useSketchStore.setState({ mode: 'sketch', sketchId: 'sk_k_diag', constraintTool: null });

    const startUv: [number, number] = [12, 20];
    const started = useSketchStore.getState().startDragEntity('sk_k_diag', 'diag', startUv);
    expect(started).toBe(true);

    // Normal of diag (0,30)->(24,10) is (20, 24) / hypot(20, 24)
    const nx = 20 / diagLen;
    const ny = 24 / diagLen;

    // Multi-frame drag back and forth across -8..+8 mm
    for (const d of [1, 2, 4, 6, 8, 5, 2, 0, -2, -5, -8, -4, 0]) {
      useSketchStore.getState().updateDragEntity([startUv[0] + d * nx, startUv[1] + d * ny]);
      const feat = useDocumentStore.getState().document.features.find((f) => f.id === 'sk_k_diag')!;
      const sk = readSketch(feat)!;
      const sp1 = sk.solved.diag_p1!;
      const sp2 = sk.solved.diag_p2!;

      // Exact 1:1 normal tracking without snap-backs or wiggle
      const actualD = (sp1[0] - 0) * nx + (sp1[1] - 30) * ny;
      expect(Math.abs(actualD - d)).toBeLessThan(0.05);

      // Vertical wall stays at X=0, horizontal floor stays at Y=10
      expect(Math.abs(sp1[0] - 0)).toBeLessThan(1e-3);
      expect(Math.abs(sp2[1] - 10)).toBeLessThan(1e-3);
    }

    useSketchStore.getState().commitDragEntity();
  });
});
