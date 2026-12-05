import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import '../core/commands/coreCommands';
import './commands';
import { useDocumentStore } from '../core/commands/store';
import { ensureSketchSolver } from './solver';
import { readSketch } from './model';
import { useSketchStore } from './store';
import { curveIdsInConstraintRefs } from './constraints';
import { constraintsOf, useSelectionStore } from '../session/selection';

const FIXTURE = path.resolve(__dirname, '__fixtures__/Kerno_K_Constrained.kerno');
const SKETCH_ID = 'feat_ea971aea-6d77-4ff6-b3f0-07b0186995ab';
const TOP_LEFT = 'ln_77d7c36e-806a-41f4-ba7f-032472fbf905';
const TOP_RIGHT = 'ln_2c388952-39db-4413-ac47-713b536e82fd';
const COLLINEAR_TOP = 'con_8a331d65-5a98-4825-916c-ced48b4ff74f';

beforeAll(async () => {
  await ensureSketchSolver();
});

function loadDoc() {
  const doc = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  useDocumentStore.getState().reset();
  useDocumentStore.setState({ document: doc });
  useSketchStore.setState({ mode: 'sketch', sketchId: SKETCH_ID, constraintTool: null, dragSession: null });
  useSelectionStore.getState().clear();
}

function sketch() {
  const feat = useDocumentStore.getState().document.features.find((f) => f.id === SKETCH_ID)!;
  return readSketch(feat)!;
}

describe('collinear horizontal partners (Kerno_K_Constrained)', () => {
  it('translates the top-left segment 1:1 without partner tangent chatter', () => {
    loadDoc();
    const grab: [number, number] = [-60, 80.177659];
    expect(useSketchStore.getState().startDragEntity(SKETCH_ID, TOP_LEFT, grab)).toBe(true);
    const targets = useSketchStore.getState().dragSession?.targets ?? [];
    expect(targets.some((t) => t.lockAxes === 'y')).toBe(true);

    let prevPartnerX: number | null = null;
    let maxPartnerJump = 0;
    for (let i = 0; i <= 40; i += 1) {
      const d = (i / 40) * 10;
      useSketchStore.getState().updateDragEntity([grab[0], grab[1] + d]);
      const sk = sketch();
      const left = sk.entities[TOP_LEFT] as { p1: string; p2: string };
      const right = sk.entities[TOP_RIGHT] as { p1: string; p2: string };
      const lp1 = sk.solved[left.p1]!;
      const rp1 = sk.solved[right.p1]!;
      expect(Math.abs(lp1[1] - (80.177659 + d))).toBeLessThan(0.05);
      expect(Math.abs(rp1[1] - (80.177659 + d))).toBeLessThan(0.05);
      if (prevPartnerX != null) {
        maxPartnerJump = Math.max(maxPartnerJump, Math.abs(rp1[0] - prevPartnerX));
      }
      prevPartnerX = rp1[0];
    }
    expect(maxPartnerJump).toBeLessThan(0.5);
    useSketchStore.getState().commitDragEntity();
  });

  it('drags the upper-right collinear partner up/down with pure normal motion', () => {
    loadDoc();
    const sk0 = sketch();
    const right = sk0.entities[TOP_RIGHT] as { p1: string; p2: string };
    const p1 = sk0.solved[right.p1]!;
    const p2 = sk0.solved[right.p2]!;
    const mid: [number, number] = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    expect(useSketchStore.getState().startDragEntity(SKETCH_ID, TOP_RIGHT, mid)).toBe(true);
    const targets = useSketchStore.getState().dragSession?.targets ?? [];
    expect(targets.length).toBeGreaterThanOrEqual(2);
    expect(targets.every((t) => t.lockAxes === 'y')).toBe(true);
    expect(
      targets.every(
        (t) => !t.normalSlideVec || (Math.abs(t.normalSlideVec[0]) < 0.05 && Math.abs(Math.abs(t.normalSlideVec[1]) - 1) < 0.05),
      ),
    ).toBe(true);

    for (let i = 0; i <= 40; i += 1) {
      const d = (i / 40) * 10;
      useSketchStore.getState().updateDragEntity([mid[0], mid[1] + d]);
      const sk = sketch();
      const line = sk.entities[TOP_RIGHT] as { p1: string; p2: string };
      const left = sk.entities[TOP_LEFT] as { p1: string };
      const a = sk.solved[line.p1]!;
      const b = sk.solved[line.p2]!;
      const la = sk.solved[left.p1]!;
      expect(Math.abs(a[1] - (80.177659 + d))).toBeLessThan(0.05);
      expect(Math.abs(b[1] - (80.177659 + d))).toBeLessThan(0.05);
      expect(Math.abs(la[1] - (80.177659 + d))).toBeLessThan(0.05);
    }
    useSketchStore.getState().commitDragEntity();
  });

  it('lists both collinear curve refs for constraint highlight', () => {
    loadDoc();
    const sk = sketch();
    const con = sk.constraints[COLLINEAR_TOP]!;
    expect(curveIdsInConstraintRefs(con.refs, sk.entities).sort()).toEqual([TOP_LEFT, TOP_RIGHT].sort());

    useSelectionStore.getState().clickConstraint({ sketchId: SKETCH_ID, constraintId: COLLINEAR_TOP }, false);
    expect(constraintsOf(useSelectionStore.getState().items)).toEqual([
      { sketchId: SKETCH_ID, constraintId: COLLINEAR_TOP },
    ]);
  });
});
