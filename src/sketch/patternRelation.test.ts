import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import '../core/commands/coreCommands';
import './commands';
import './patternCircTool';
import './patternRectTool';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { curvesOf, useSelectionStore } from '../session/selection';
import { runToolPointer, type ToolGestureHost } from './gesture';
import { sketchById, sketchInk, type SketchLine, type SketchParams, type SketchRecord } from './model';
import { beginCircularCenterDrag } from './patternCircTool';
import { computePatternCircAngles, rotateUvAround } from './patternCirc';
import { activePatternDistanceDirs, computePatternAxisOffsets } from './patternRect';
import {
  circularPatternOutline,
  isPatternCopyId,
  patternCopySourceId,
  patternDisplayTitle,
  patternKindIndex,
  patternMemberIds,
  previewLaterPatternCopies,
  regeneratePatterns,
  selectPatternGeometry,
} from './patternRelation';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';
import { fromPlaneUv } from '../viewport/planes';
import { placeOnPlane, toScreen } from '../viewport/sketchSnapOverlay';

function lineLength(sketch: SketchRecord, line: SketchLine): number {
  const a = sketch.solved[line.p1 ?? `${line.id}_p1`];
  const b = sketch.solved[line.p2 ?? `${line.id}_p2`];
  if (!a || !b) return NaN;
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function pointOf(sketch: SketchRecord, id: string): [number, number] | null {
  const solved = sketch.solved[id];
  if (solved && solved.length >= 2) return [solved[0], solved[1]];
  const ent = sketch.entities[id];
  if (ent?.kind === 'point') return [ent.x, ent.y];
  return null;
}

describe('linked sketch patterns', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
  });

  it('edits the original rectangle and both rectangular and circular copies match', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([20, 8, 0]);

    const sketchId = useSketchStore.getState().sketchId!;
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(before.lines).toHaveLength(4);
    const sourceIds = before.lines.map((line) => line.id);
    const constraintsBefore = Object.keys(before.constraints).length;

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternMode('distance');
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('30');
    useSketchStore.getState().setPatternCount2(1);
    useSketchStore.getState().setPatternDist2('0');
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(sourceIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const patterned = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(patterned.patterns).toHaveLength(2);
    expect(Object.keys(patterned.constraints)).toHaveLength(constraintsBefore);
    expect(patterned.lines).toHaveLength(4 + 4 * 2 + 4 * 3);

    const bottom = patterned.lines.find((line) => sourceIds.includes(line.id) && lineLength(patterned, line) > 9)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'distance', refs: [bottom.id], expr: '18 mm', driving: true },
      meta: { source: 'ui', label: 'Dimension' },
    });

    const edited = sketchById(useDocumentStore.getState().document, sketchId)!;
    const originals = edited.lines.filter((line) => sourceIds.includes(line.id));
    expect(lineLength(edited, originals.find((line) => line.id === bottom.id)!)).toBeCloseTo(18, 2);

    const rect = edited.patterns!.find((pattern) => pattern.kind === 'rect')!;
    const circ = edited.patterns!.find((pattern) => pattern.kind === 'circ')!;
    const rectCopies = edited.lines.filter((line) => line.id.startsWith(`pcopy_${rect.id}_`));
    const circCopies = edited.lines.filter((line) => line.id.startsWith(`pcopy_${circ.id}_`));
    expect(rectCopies).toHaveLength(8);
    expect(circCopies).toHaveLength(12);

    for (const copy of rectCopies) {
      const sourceId = patternCopySourceId(copy.id)!;
      const source = originals.find((line) => line.id === sourceId)!;
      expect(lineLength(edited, copy)).toBeCloseTo(lineLength(edited, source), 2);
      const copyStart = pointOf(edited, copy.p1 ?? '');
      const sourceStart = pointOf(edited, source.p1 ?? `${source.id}_p1`);
      expect(copyStart).not.toBeNull();
      expect(sourceStart).not.toBeNull();
      const prefix = `pcopy_${rect.id}_`;
      const key = copy.id.slice(prefix.length, copy.id.indexOf('::'));
      const i = Number(key.slice(1, key.indexOf('b')));
      expect(copyStart![0] - sourceStart![0]).toBeCloseTo(i * 30, 2);
      expect(copyStart![1] - sourceStart![1]).toBeCloseTo(0, 2);
    }

    for (const copy of circCopies) {
      const sourceId = patternCopySourceId(copy.id)!;
      const source = originals.find((line) => line.id === sourceId)!;
      expect(lineLength(edited, copy)).toBeCloseTo(lineLength(edited, source), 2);
      const copyStart = pointOf(edited, copy.p1 ?? '')!;
      const sourceStart = pointOf(edited, source.p1 ?? `${source.id}_p1`)!;
      const sourceRadius = Math.hypot(sourceStart[0], sourceStart[1]);
      const copyRadius = Math.hypot(copyStart[0], copyStart[1]);
      expect(copyRadius).toBeCloseTo(sourceRadius, 2);
    }

    const ink = sketchInk(useDocumentStore.getState().document);
    const copyInk = ink.filter((stroke) => isPatternCopyId(stroke.lineId));
    expect(copyInk.length).toBe(rectCopies.length + circCopies.length);
    expect(copyInk.every((stroke) => stroke.construction !== true)).toBe(true);

    const copyLine = rectCopies.find((line) => line.id.includes('_a1b0::') && patternCopySourceId(line.id) === bottom.id)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'distance', refs: [copyLine.id], expr: '24 mm', driving: true },
      meta: { source: 'ui', label: 'Dimension' },
    });
    const afterCopyEdit = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rectAfter = afterCopyEdit.patterns!.find((pattern) => pattern.kind === 'rect')!;
    expect(rectAfter.brokenIds).toContain(copyLine.id);
    expect(rectAfter.brokenIds).toHaveLength(1);
    const driving = Object.values(afterCopyEdit.dimensions).find((dimension) => dimension.refs.includes(copyLine.id));
    expect(driving).toBeTruthy();
    expect(lineLength(afterCopyEdit, afterCopyEdit.lines.find((line) => line.id === copyLine.id)!)).toBeCloseTo(24, 2);
    expect(lineLength(afterCopyEdit, afterCopyEdit.lines.find((line) => line.id === bottom.id)!)).toBeCloseTo(18, 2);
    for (const copy of afterCopyEdit.lines.filter((line) => line.id.startsWith(`pcopy_${rect.id}_`) && line.id !== copyLine.id)) {
      const source = afterCopyEdit.lines.find((line) => line.id === patternCopySourceId(copy.id));
      expect(lineLength(afterCopyEdit, copy)).toBeCloseTo(lineLength(afterCopyEdit, source!), 2);
    }

    const widthDim = Object.values(afterCopyEdit.dimensions).find((dimension) => dimension.refs.includes(bottom.id));
    expect(widthDim).toBeTruthy();
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, id: widthDim!.id, kind: 'distance', refs: [bottom.id], expr: '22 mm', driving: true },
      meta: { source: 'ui', label: 'Dimension' },
    });
    const followed = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(lineLength(followed, followed.lines.find((line) => line.id === bottom.id)!)).toBeCloseTo(22, 2);
    expect(lineLength(followed, followed.lines.find((line) => line.id === copyLine.id)!)).toBeCloseTo(24, 2);
    const stillLinked = followed.lines.find((line) => line.id.includes('_a2b0::') && patternCopySourceId(line.id) === bottom.id)!;
    expect(lineLength(followed, stillLinked)).toBeCloseTo(22, 2);
  });

  it('changes the copy count when the pattern count changes', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = made.patterns![0]!;
    expect(made.lines.filter((line) => line.id.startsWith(`pcopy_${rect.id}_`))).toHaveLength(8);

    useDocumentStore.getState().dispatch({
      type: 'sketch.updatePattern',
      version: 1,
      params: { sketch: sketchId, patternId: rect.id, count1: 5 },
      meta: { source: 'ui', label: 'Edit Pattern' },
    });
    const more = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(more.patterns![0]!.count1).toBe(5);
    expect(more.lines.filter((line) => line.id.startsWith(`pcopy_${rect.id}_`))).toHaveLength(16);
    expect(more.lines.filter((line) => sourceIds.includes(line.id))).toHaveLength(4);

    useDocumentStore.getState().dispatch({
      type: 'sketch.updatePattern',
      version: 1,
      params: { sketch: sketchId, patternId: rect.id, spacing1: 40 },
      meta: { source: 'ui', label: 'Edit Pattern' },
    });
    const spaced = sketchById(useDocumentStore.getState().document, sketchId)!;
    const copy = spaced.lines.find((line) => line.id.includes('_a1b0::'))!;
    const source = spaced.lines.find((line) => line.id === patternCopySourceId(copy.id))!;
    const copyPt = pointOf(spaced, copy.p1 ?? '')!;
    const sourcePt = pointOf(spaced, source.p1 ?? `${source.id}_p1`)!;
    expect(copyPt[0] - sourcePt[0]).toBeCloseTo(40, 2);
  });

  it('leaves an old pattern without a record as independent geometry', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([12, 6, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const doc = useDocumentStore.getState().document;
    const feature = doc.features.find((item) => item.id === sketchId)!;
    const params = feature.params as {
      lines: SketchLine[];
      entities?: Record<string, unknown>;
      solved?: Record<string, number[]>;
      patterns?: unknown;
    };
    expect(params.patterns).toBeUndefined();
    const original = params.lines[0]!;
    const loose: SketchLine = {
      ...original,
      id: 'loose_old',
      start: [original.start[0] + 40, original.start[1]],
      p1: 'loose_old_p1',
      p2: 'loose_old_p2',
    };
    const features = doc.features.map((item) =>
      item.id === sketchId
        ? {
            ...item,
            params: {
              ...item.params,
              lines: [...params.lines, loose],
            },
          }
        : item,
    );
    useDocumentStore.setState({ document: { ...doc, features } });

    const seeded = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(seeded.patterns ?? []).toHaveLength(0);
    const looseBefore = seeded.lines.find((line) => line.id === 'loose_old')!;
    const looseLength = lineLength(seeded, looseBefore);
    const looseStart = looseBefore.start[0];

    const bottom = seeded.lines.find((line) => line.id !== 'loose_old' && lineLength(seeded, line) > 11)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'distance', refs: [bottom.id], expr: '20 mm', driving: true },
      meta: { source: 'ui', label: 'Dimension' },
    });

    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(after.patterns ?? []).toHaveLength(0);
    expect(lineLength(after, after.lines.find((line) => line.id === bottom.id)!)).toBeCloseTo(20, 2);
    const looseAfter = after.lines.find((line) => line.id === 'loose_old')!;
    expect(lineLength(after, looseAfter)).toBeCloseTo(looseLength, 2);
    expect(looseAfter.start[0]).toBeCloseTo(looseStart, 2);
    expect(looseAfter.start[0]).not.toBeCloseTo(after.lines.find((line) => line.id === bottom.id)!.start[0], 1);
  });

  it('drags one copy out of the pattern and leaves the others linked', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const bottom = made.lines.find((line) => sourceIds.includes(line.id) && lineLength(made, line) > 9)!;
    const copy = made.lines.find((line) => line.id.includes('_a1b0::') && patternCopySourceId(line.id) === bottom.id)!;
    const sibling = made.lines.find(
      (line) => line.id.includes('_a1b0::') && line.id !== copy.id && patternCopySourceId(line.id) !== bottom.id,
    )!;
    const start = pointOf(made, copy.p1!)!;
    const end = pointOf(made, copy.p2!)!;
    const siblingStart = pointOf(made, sibling.p1!)!;
    const siblingEnd = pointOf(made, sibling.p2!)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: sketchId,
        targets: [
          { pointId: copy.p1!, x: start[0] + 5, y: start[1] },
          { pointId: copy.p2!, x: end[0] + 5, y: end[1] },
        ],
      },
      meta: { source: 'ui', label: 'Move' },
    });
    const moved = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(moved.patterns![0]!.brokenIds).toEqual([copy.id]);
    const movedCopy = moved.lines.find((line) => line.id === copy.id)!;
    expect(pointOf(moved, movedCopy.p1!)![0]).toBeCloseTo(start[0] + 5, 2);
    const stayed = moved.lines.find((line) => line.id === sibling.id)!;
    expect(pointOf(moved, stayed.p1!)![0]).toBeCloseTo(siblingStart[0], 2);
    expect(pointOf(moved, stayed.p2!)![0]).toBeCloseTo(siblingEnd[0], 2);

    useDocumentStore.getState().dispatch({
      type: 'sketch.addConstraint',
      version: 1,
      params: { sketch: sketchId, kind: 'horizontal', refs: [moved.lines.find((line) => line.id.includes('_a2b0::'))!.id] },
      meta: { source: 'ui', label: 'Constraint' },
    });
    const constrained = sketchById(useDocumentStore.getState().document, sketchId)!;
    const constrainedLine = constrained.lines.find((line) => line.id.includes('_a2b0::'))!;
    expect(constrained.patterns![0]!.brokenIds).toContain(constrainedLine.id);
    expect(constrained.patterns![0]!.brokenIds).not.toContain(sibling.id);
    const constraint = Object.values(constrained.constraints).find((item) => item.refs.includes(constrainedLine.id));
    expect(constraint?.refs).toContain(constrainedLine.id);
    expect(constraint?.refs).not.toContain(patternCopySourceId(constrainedLine.id));
  });

  it('dragging one copy edge resizes the original and keeps the copy corners joined', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    useSketchStore.getState().cancel();

    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const horizontals = made.lines.filter((line) => sourceIds.includes(line.id) && lineLength(made, line) > 9);
    expect(horizontals).toHaveLength(2);
    const bottom = horizontals.reduce((a, b) =>
      (pointOf(made, a.p1!)![1] <= pointOf(made, b.p1!)![1] ? a : b),
    );
    const top = horizontals.find((line) => line.id !== bottom.id)!;
    const copy = made.lines.find(
      (line) => line.id.includes('_a1b0::') && patternCopySourceId(line.id) === bottom.id,
    )!;
    const bottomY = pointOf(made, bottom.p1!)![1];
    const topY = pointOf(made, top.p1!)![1];
    const copyStart = pointOf(made, copy.p1!)!;
    const copyEnd = pointOf(made, copy.p2!)!;
    const mid: [number, number] = [(copyStart[0] + copyEnd[0]) / 2, (copyStart[1] + copyEnd[1]) / 2];
    const outward = Math.sign(bottomY - topY) || -1;

    expect(useSketchStore.getState().startDragEntity(sketchId, copy.id, mid)).toBe(true);
    useSketchStore.getState().updateDragEntity([mid[0], mid[1] + outward * 3]);
    useSketchStore.getState().commitDragEntity();

    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(after.patterns![0]!.brokenIds ?? []).not.toContain(copy.id);
    expect(pointOf(after, bottom.p1!)![1]).toBeCloseTo(bottomY + outward * 3, 1);
    expect(pointOf(after, bottom.p2!)![1]).toBeCloseTo(bottomY + outward * 3, 1);
    expect(pointOf(after, top.p1!)![1]).toBeCloseTo(topY, 1);
    expect(pointOf(after, top.p2!)![1]).toBeCloseTo(topY, 1);

    const instance = after.lines.filter((line) => line.id.includes('_a1b0::'));
    const ends = instance.flatMap((line) => [pointOf(after, line.p1!)!, pointOf(after, line.p2!)!]);
    for (let i = 0; i < ends.length; i += 1) {
      const joined = ends.some(
        (other, j) => j !== i && Math.hypot(other[0] - ends[i][0], other[1] - ends[i][1]) < 0.2,
      );
      expect(joined).toBe(true);
    }
  });

  it('reopens the pattern tool to edit the count', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = made.patterns![0]!;

    expect(useSketchStore.getState().editPattern(sketchId, rect.id)).toBe(true);
    expect(useSketchStore.getState().tool).toBe('patternRect');
    expect(useSketchStore.getState().editingPatternId).toBe(rect.id);
    expect(useSketchStore.getState().patternCount1).toBe(3);
    expect(useSketchStore.getState().patternStepType).toBe('spacing');
    expect(useSketchStore.getState().patternDist1).toBe('20');
    useSketchStore.getState().setPatternCount1(5);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const edited = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(edited.patterns).toHaveLength(1);
    expect(edited.patterns![0]!.id).toBe(rect.id);
    expect(edited.patterns![0]!.count1).toBe(5);
    expect(edited.lines.filter((line) => line.id.startsWith(`pcopy_${rect.id}_`))).toHaveLength(16);
  });

  it('circular pattern of a rectangular pattern includes the rectangular copies', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([20, 8, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const originalIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(originalIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('30');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const rected = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = rected.patterns![0]!;
    const rectCopyIds = rected.lines.filter((line) => line.id.startsWith(`pcopy_${rect.id}_`)).map((line) => line.id);
    expect(rectCopyIds).toHaveLength(8);
    const seedIds = rected.lines.map((line) => line.id);
    expect(seedIds).toHaveLength(12);

    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(seedIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const patterned = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circ = patterned.patterns!.find((pattern) => pattern.kind === 'circ')!;
    expect(circ.sourceIds).toHaveLength(12);
    expect(circ.sourceIds).toEqual(expect.arrayContaining(originalIds));
    expect(circ.sourceIds).toEqual(expect.arrayContaining(rectCopyIds));

    const nested = patterned.lines.find((line) => patternCopySourceId(line.id)?.startsWith(`pcopy_${rect.id}_`));
    expect(nested).toBeTruthy();
    const rectCopy = patterned.lines.find((line) => line.id === patternCopySourceId(nested!.id))!;
    const original = patterned.lines.find((line) => line.id === patternCopySourceId(rectCopy.id))!;
    const angle = computePatternCircAngles(4, 'full', 360, false)[0]!;
    const copyPt = pointOf(patterned, nested!.p1!)!;
    const rectPt = pointOf(patterned, rectCopy.p1!)!;
    const originalPt = pointOf(patterned, original.p1 ?? `${original.id}_p1`)!;
    const rotatedCopy = rotateUvAround(rectPt, [0, 0], angle);
    const rotatedOriginal = rotateUvAround(originalPt, [0, 0], angle);
    expect(copyPt[0]).toBeCloseTo(rotatedCopy[0], 2);
    expect(copyPt[1]).toBeCloseTo(rotatedCopy[1], 2);
    expect(Math.hypot(copyPt[0] - rotatedOriginal[0], copyPt[1] - rotatedOriginal[1])).toBeGreaterThan(5);
    expect(patterned.lines.filter((line) => line.id.startsWith(`pcopy_${circ.id}_`))).toHaveLength(36);

    const width = originalIds
      .map((id) => patterned.lines.find((line) => line.id === id)!)
      .find((line) => lineLength(patterned, line) > 9)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'distance', refs: [width.id], expr: '18 mm', driving: true },
      meta: { source: 'ui', label: 'Dimension' },
    });
    const edited = sketchById(useDocumentStore.getState().document, sketchId)!;
    const widthNow = edited.lines.find((line) => line.id === width.id)!;
    expect(lineLength(edited, widthNow)).toBeCloseTo(18, 2);
    const followedRect = edited.lines.find(
      (line) => line.id.startsWith(`pcopy_${rect.id}_`) && patternCopySourceId(line.id) === width.id,
    )!;
    const followedCirc = edited.lines.find((line) => patternCopySourceId(line.id) === followedRect.id)!;
    expect(lineLength(edited, followedRect)).toBeCloseTo(18, 2);
    expect(lineLength(edited, followedCirc)).toBeCloseTo(18, 2);
  });

  it('rectangular pattern of a circular pattern includes the circular copies', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([16, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const originalIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);

    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(originalIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const circled = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circ = circled.patterns![0]!;
    const circCopyIds = circled.lines.filter((line) => line.id.startsWith(`pcopy_${circ.id}_`)).map((line) => line.id);
    expect(circCopyIds).toHaveLength(12);

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(circled.lines.map((line) => line.id));
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('40');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const patterned = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = patterned.patterns!.find((pattern) => pattern.kind === 'rect')!;
    expect(rect.sourceIds).toEqual(expect.arrayContaining(circCopyIds));
    expect(rect.sourceIds).toEqual(expect.arrayContaining(originalIds));
    const nested = patterned.lines.find((line) => patternCopySourceId(line.id)?.startsWith(`pcopy_${circ.id}_`));
    expect(nested).toBeTruthy();
    const circCopy = patterned.lines.find((line) => line.id === patternCopySourceId(nested!.id))!;
    const copyPt = pointOf(patterned, nested!.p1!)!;
    const sourcePt = pointOf(patterned, circCopy.p1!)!;
    expect(copyPt[0] - sourcePt[0]).toBeCloseTo(40, 2);
    expect(copyPt[1] - sourcePt[1]).toBeCloseTo(0, 2);
  });

  it('numbers rectangular and circular patterns from 1', () => {
    const patterns = [
      { id: 'a', kind: 'rect' as const, sourceIds: ['l'] },
      { id: 'b', kind: 'circ' as const, sourceIds: ['l'] },
      { id: 'c', kind: 'rect' as const, sourceIds: ['l'] },
      { id: 'd', kind: 'circ' as const, sourceIds: ['l'] },
    ];
    expect(patternDisplayTitle('rect', patternKindIndex(patterns, 'a'))).toBe('Rectangular pattern 1');
    expect(patternDisplayTitle('circ', patternKindIndex(patterns, 'b'))).toBe('Circular pattern 1');
    expect(patternDisplayTitle('rect', patternKindIndex(patterns, 'c'))).toBe('Rectangular pattern 2');
    expect(patternDisplayTitle('circ', patternKindIndex(patterns, 'd'))).toBe('Circular pattern 2');
  });

  it('selects a pattern by highlighting its linked geometry', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = made.patterns![0]!;
    const copy = made.lines.find((line) => line.id.startsWith(`pcopy_${rect.id}_`))!;
    const members = patternMemberIds(made, rect);
    expect(members).toEqual(expect.arrayContaining(sourceIds));
    expect(members).toContain(copy.id);

    useDocumentStore.getState().dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: sketchId,
        targets: [
          { pointId: copy.p1!, x: pointOf(made, copy.p1!)![0] + 3, y: pointOf(made, copy.p1!)![1] },
          { pointId: copy.p2!, x: pointOf(made, copy.p2!)![0] + 3, y: pointOf(made, copy.p2!)![1] },
        ],
      },
      meta: { source: 'ui', label: 'Move' },
    });
    const broken = sketchById(useDocumentStore.getState().document, sketchId)!;
    const still = patternMemberIds(broken, broken.patterns![0]!);
    expect(still).not.toContain(copy.id);
    expect(still).toEqual(expect.arrayContaining(sourceIds));

    useSelectionStore.getState().selectFeature(sketchId);
    selectPatternGeometry(broken, broken.patterns![0]!);
    const selected = curvesOf(useSelectionStore.getState().items).map((item) =>
      item.kind === 'line' ? item.lineId : '',
    );
    expect(selected.sort()).toEqual([...still].sort());
    expect(useSelectionStore.getState().items.some((item) => item.kind === 'feature')).toBe(false);
  });

  it('reopens a downward rectangular pattern in that same direction', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(1);
    useSketchStore.getState().setPatternDist1('0');
    useSketchStore.getState().setPatternCount2(2);
    useSketchStore.getState().setPatternDist2('-30');
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = made.patterns![0]!;
    const copy = made.lines.find((line) => line.id.startsWith(`pcopy_${rect.id}_`))!;
    const source = made.lines.find((line) => line.id === patternCopySourceId(copy.id))!;
    const before = pointOf(made, copy.p1!)!;
    const origin = pointOf(made, source.p1!)!;
    expect(before[1] - origin[1]).toBeCloseTo(-30, 2);
    expect(before[0] - origin[0]).toBeCloseTo(0, 2);

    expect(useSketchStore.getState().editPattern(sketchId, rect.id)).toBe(true);
    const state = useSketchStore.getState();
    expect(state.patternPick).toBe('objects');
    expect(state.patternObjectIds).toEqual(expect.arrayContaining(sourceIds));
    const dirs = activePatternDistanceDirs(state.patternEditDirs, state.patternAxisSwap);
    expect(dirs.dir2[1]).toBeLessThan(0);
    expect(Number(state.patternDist2)).toBeCloseTo(30, 3);
    const { offsets } = computePatternAxisOffsets(
      made,
      state.patternObjectIds,
      {
        mode: state.patternMode,
        count1: state.patternCount1,
        distance1: Number(state.patternDist1),
        dir1: dirs.dir1,
        count2: state.patternCount2,
        distance2: Number(state.patternDist2),
        dir2: dirs.dir2,
        stepType: state.patternStepType,
        axis1Start: null,
        axis1End: null,
        axis2Start: null,
        axis2End: null,
      },
      parameterContext(useDocumentStore.getState().document),
    );
    expect(offsets.some((offset) => Math.abs(offset[0]) < 0.01 && offset[1] < -20)).toBe(true);

    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const again = sketchById(useDocumentStore.getState().document, sketchId)!;
    const againPt = pointOf(again, copy.p1!)!;
    expect(againPt[0]).toBeCloseTo(before[0], 2);
    expect(againPt[1]).toBeCloseTo(before[1], 2);
    expect(again.patterns![0]!.dir2![1]).toBeLessThan(0);
  });

  it('does not flip a rectangular pattern that already points along +X', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = made.patterns![0]!;
    const copy = made.lines.find((line) => line.id.startsWith(`pcopy_${rect.id}_`))!;
    const before = pointOf(made, copy.p1!)!;

    expect(useSketchStore.getState().editPattern(sketchId, rect.id)).toBe(true);
    const dirs = activePatternDistanceDirs(
      useSketchStore.getState().patternEditDirs,
      useSketchStore.getState().patternAxisSwap,
    );
    expect(dirs.dir1[0]).toBeGreaterThan(0);
    expect(Number(useSketchStore.getState().patternDist1)).toBeCloseTo(20, 3);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const again = pointOf(sketchById(useDocumentStore.getState().document, sketchId)!, copy.p1!)!;
    expect(again[0]).toBeCloseTo(before[0], 2);
    expect(again[1]).toBeCloseTo(before[1], 2);
  });

  it('reopens a flipped circular pattern in the same direction', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([16, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(sourceIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(3);
    useSketchStore.getState().setPatternCircType('partial');
    useSketchStore.getState().setPatternCircAngle('90');
    useSketchStore.getState().flipPatternCirc();
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circ = made.patterns![0]!;
    const copy = made.lines.find((line) => line.id.startsWith(`pcopy_${circ.id}_`))!;
    const before = pointOf(made, copy.p1!)!;

    expect(useSketchStore.getState().editPattern(sketchId, circ.id)).toBe(true);
    expect(useSketchStore.getState().patternCircPick).toBe('objects');
    expect(useSketchStore.getState().patternCircFlip).toBe(true);
    expect(useSketchStore.getState().patternCircAngle).toBe('90');
    expect(useSketchStore.getState().patternCircObjectIds).toEqual(expect.arrayContaining(sourceIds));
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
    const again = pointOf(sketchById(useDocumentStore.getState().document, sketchId)!, copy.p1!)!;
    expect(again[0]).toBeCloseTo(before[0], 2);
    expect(again[1]).toBeCloseTo(before[1], 2);
  });

  it('hovers pattern lines that can be added or removed while Objects is the step', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    useSketchStore.getState().startLine();
    useSketchStore.getState().addPoint([30, 0, 0]);
    useSketchStore.getState().addPoint([40, 0, 0]);
    const lines = sketchById(useDocumentStore.getState().document, sketchId)!.lines;
    const extraId = lines[lines.length - 1]!.id;
    const sourceIds = lines.slice(0, 4).map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('15');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const rect = sketchById(useDocumentStore.getState().document, sketchId)!.patterns![0]!;
    expect(useSketchStore.getState().editPattern(sketchId, rect.id)).toBe(true);
    expect(useSketchStore.getState().patternPick).toBe('objects');

    let hitId = sourceIds[0]!;
    const host: ToolGestureHost = {
      raycaster: new THREE.Raycaster(),
      camera: new THREE.PerspectiveCamera(),
      pickHeight: 600,
      viewWidth: 800,
      viewHeight: 600,
      arrows: [],
      markArrow: () => {},
      setCursor: () => {},
      cursor: () => 'default',
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      rememberFace: () => {},
      sketchEditArrows: [],
      sketchCurveAt: () => ({ sketchId, lineId: hitId }),
    };
    const ptr = { clientX: 40, clientY: 40, shiftKey: false, ctrlKey: false, metaKey: false, buttons: 0 };
    expect(runToolPointer('pointerMove', ptr, host)).toBe(true);
    expect(useSelectionStore.getState().hoveredCurve).toEqual({ kind: 'line', sketchId, lineId: sourceIds[0] });
    hitId = extraId;
    expect(runToolPointer('pointerMove', ptr, host)).toBe(true);
    expect(useSelectionStore.getState().hoveredCurve).toEqual({ kind: 'line', sketchId, lineId: extraId });

    useSketchStore.getState().cancel();
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(sourceIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
    const circ = sketchById(useDocumentStore.getState().document, sketchId)!.patterns!.find((item) => item.kind === 'circ')!;
    expect(useSketchStore.getState().editPattern(sketchId, circ.id)).toBe(true);
    expect(useSketchStore.getState().patternCircPick).toBe('objects');
    hitId = sourceIds[1]!;
    expect(runToolPointer('pointerMove', ptr, host)).toBe(true);
    expect(useSelectionStore.getState().hoveredCurve).toEqual({ kind: 'line', sketchId, lineId: sourceIds[1] });
    hitId = extraId;
    expect(runToolPointer('pointerMove', ptr, host)).toBe(true);
    expect(useSelectionStore.getState().hoveredCurve).toEqual({ kind: 'line', sketchId, lineId: extraId });
  });

  it('moves every rectangular pattern line together and keeps the copies linked', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([20, 8, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const originalIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(originalIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const rected = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = rected.patterns![0]!;
    const seedIds = rected.lines.map((line) => line.id);
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(seedIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circ = made.patterns!.find((pattern) => pattern.kind === 'circ')!;
    const bottom = made.lines.find((line) => originalIds.includes(line.id) && lineLength(made, line) > 9)!;
    const rectCopy = made.lines.find(
      (line) => line.id.startsWith(`pcopy_${rect.id}_`) && patternCopySourceId(line.id) === bottom.id,
    )!;
    const circCopy = made.lines.find((line) => patternCopySourceId(line.id) === rectCopy.id)!;
    const beforeRect = pointOf(made, rectCopy.p1!)!;
    const beforeSource = pointOf(made, bottom.p1!)!;
    moveCurves(sketchId, made, patternMemberIds(made, rect), 4, 0);

    const moved = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(moved.patterns!.find((pattern) => pattern.id === rect.id)!.brokenIds ?? []).toEqual([]);
    expect(moved.patterns!.find((pattern) => pattern.id === circ.id)!.brokenIds ?? []).toEqual([]);
    const movedSource = pointOf(moved, bottom.p1!)!;
    const movedRect = pointOf(moved, moved.lines.find((line) => line.id === rectCopy.id)!.p1!)!;
    expect(movedSource[0] - beforeSource[0]).toBeCloseTo(4, 2);
    expect(movedRect[0] - movedSource[0]).toBeCloseTo(beforeRect[0] - beforeSource[0], 2);
    expect(movedRect[1] - movedSource[1]).toBeCloseTo(beforeRect[1] - beforeSource[1], 2);
    const followed = pointOf(moved, moved.lines.find((line) => line.id === circCopy.id)!.p1!)!;
    const angle = computePatternCircAngles(4, 'full', 360, false)[0]!;
    const expected = rotateUvAround(movedRect, [0, 0], angle);
    expect(followed[0]).toBeCloseTo(expected[0], 2);
    expect(followed[1]).toBeCloseTo(expected[1], 2);
  });

  it('moves every circular pattern line together, keeps the angle, and carries the center', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([16, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const originalIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(originalIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const circled = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circ = circled.patterns![0]!;
    const seedIds = patternMemberIds(circled, circ);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(seedIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = made.patterns!.find((pattern) => pattern.kind === 'rect')!;
    const source = made.lines.find((line) => originalIds.includes(line.id))!;
    const sourcePt = pointOf(made, source.p1!)!;
    const circCopy = made.lines.find(
      (line) => line.id.startsWith(`pcopy_${circ.id}_`) && patternCopySourceId(line.id) === source.id,
    )!;
    moveCurves(sketchId, made, patternMemberIds(made, circ), 5, 0);

    const moved = sketchById(useDocumentStore.getState().document, sketchId)!;
    const movedCirc = moved.patterns!.find((pattern) => pattern.id === circ.id)!;
    expect(movedCirc.brokenIds ?? []).toEqual([]);
    expect(movedCirc.center![0]).toBeCloseTo(5, 2);
    expect(movedCirc.center![1]).toBeCloseTo(0, 2);
    expect(movedCirc.circType).toBe('full');
    expect(movedCirc.angle).toBeCloseTo(circ.angle ?? 0, 3);
    const movedSource = pointOf(moved, source.p1!)!;
    expect(movedSource[0]).toBeCloseTo(sourcePt[0] + 5, 2);
    const movedCopy = pointOf(moved, moved.lines.find((line) => line.id === circCopy.id)!.p1!)!;
    const angle = computePatternCircAngles(4, 'full', 360, false)[0]!;
    const expected = rotateUvAround(movedSource, movedCirc.center!, angle);
    expect(movedCopy[0]).toBeCloseTo(expected[0], 2);
    expect(movedCopy[1]).toBeCloseTo(expected[1], 2);
    const rectCopy = moved.lines.find((line) => patternCopySourceId(line.id) === circCopy.id)!;
    const followed = pointOf(moved, rectCopy.p1!)!;
    expect(followed[0] - movedCopy[0]).toBeCloseTo(20, 2);
    expect(followed[1] - movedCopy[1]).toBeCloseTo(0, 2);
    expect(moved.patterns!.find((pattern) => pattern.id === rect.id)!.brokenIds ?? []).toEqual([]);
  });

  it('draws the circular pattern circle from its center to the farthest source point', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([16, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(sourceIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circ = sketch.patterns![0]!;
    const outline = circularPatternOutline(sketch, circ);
    expect(outline).toEqual({ center: [0, 0], radius: expect.any(Number) });
    expect(outline!.radius).toBeCloseTo(Math.hypot(16, 4), 2);
    expect(circularPatternOutline(sketch, { ...circ, kind: 'rect' })).toBeNull();
    selectPatternGeometry(sketch, circ);
    const selected = curvesOf(useSelectionStore.getState().items).map((item) =>
      item.kind === 'line' ? item.lineId : '',
    );
    const members = patternMemberIds(sketch, circ);
    expect(selected).toHaveLength(members.length);
    expect(members.every((id) => selected.includes(id))).toBe(true);
    expect(useSketchStore.getState().editingPatternId).toBeNull();
  });

  it('a double-click edit opens the pattern tool and a single click only selects', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('15');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = sketch.patterns![0]!;
    selectPatternGeometry(sketch, rect);
    expect(useSketchStore.getState().editingPatternId).toBeNull();
    expect(curvesOf(useSelectionStore.getState().items)).toHaveLength(patternMemberIds(sketch, rect).length);
    expect(useSketchStore.getState().editPattern(sketchId, rect.id)).toBe(true);
    expect(useSketchStore.getState().tool).toBe('patternRect');
    expect(useSketchStore.getState().editingPatternId).toBe(rect.id);
    expect(useSketchStore.getState().patternPick).toBe('objects');
  });

  it('deletes a pattern, keeps a broken-out line, and refuses when a later pattern would be empty', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([10, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startLine();
    useSketchStore.getState().addPoint([40, 0, 0]);
    useSketchStore.getState().addPoint([48, 0, 0]);
    const extraId = sketchById(useDocumentStore.getState().document, sketchId)!.lines.at(-1)!.id;
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const made = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = made.patterns![0]!;
    const copy = made.lines.find((line) => line.id.includes('_a1b0::'))!;
    const start = pointOf(made, copy.p1!)!;
    const end = pointOf(made, copy.p2!)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: sketchId,
        targets: [
          { pointId: copy.p1!, x: start[0] + 3, y: start[1] },
          { pointId: copy.p2!, x: end[0] + 3, y: end[1] },
        ],
      },
      meta: { source: 'ui', label: 'Move' },
    });
    const broken = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(broken.patterns![0]!.brokenIds).toEqual([copy.id]);
    const lineCount = broken.lines.length;
    useDocumentStore.getState().dispatch({
      type: 'sketch.deletePattern',
      version: 1,
      params: { sketch: sketchId, patternId: rect.id },
      meta: { source: 'ui', label: 'Delete pattern' },
    });
    const deleted = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(deleted.patterns ?? []).toHaveLength(0);
    expect(deleted.lines.find((line) => line.id === copy.id)).toBeTruthy();
    expect(deleted.lines.some((line) => line.id.startsWith(`pcopy_${rect.id}_`) && line.id !== copy.id)).toBe(false);
    expect(deleted.lines.find((line) => line.id === extraId)).toBeTruthy();
    expect(sourceIds.every((id) => deleted.lines.some((line) => line.id === id))).toBe(true);
    expect(deleted.lines.length).toBeLessThan(lineCount);
    useDocumentStore.getState().undo();
    expect(sketchById(useDocumentStore.getState().document, sketchId)!.patterns).toHaveLength(1);

    const restored = sketchById(useDocumentStore.getState().document, sketchId)!;
    const copiesOnly = restored.lines
      .filter((line) => line.id.startsWith(`pcopy_${rect.id}_`) && !(restored.patterns![0]!.brokenIds ?? []).includes(line.id))
      .map((line) => line.id);
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(copiesOnly);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
    const nested = sketchById(useDocumentStore.getState().document, sketchId)!;
    const beforeIds = nested.lines.map((line) => line.id);
    expect(() =>
      useDocumentStore.getState().dispatch({
        type: 'sketch.deletePattern',
        version: 1,
        params: { sketch: sketchId, patternId: rect.id },
        meta: { source: 'ui', label: 'Delete pattern' },
      }),
    ).toThrow(/nothing left to rebuild/);
    const unchanged = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(unchanged.patterns).toHaveLength(2);
    expect(unchanged.lines.map((line) => line.id)).toEqual(beforeIds);

    const mixedIds = [...sourceIds, ...copiesOnly];
    useDocumentStore.getState().undo();
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(mixedIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
    const mixed = sketchById(useDocumentStore.getState().document, sketchId)!;
    const mixedCirc = mixed.patterns!.find((pattern) => pattern.kind === 'circ')!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.deletePattern',
      version: 1,
      params: { sketch: sketchId, patternId: rect.id },
      meta: { source: 'ui', label: 'Delete pattern' },
    });
    const updated = sketchById(useDocumentStore.getState().document, sketchId)!;
    const kept = updated.patterns!.find((pattern) => pattern.id === mixedCirc.id)!;
    expect(updated.patterns).toHaveLength(1);
    expect(kept.sourceIds.some((id) => id.startsWith(`pcopy_${rect.id}_`))).toBe(false);
    expect(kept.sourceIds).toEqual(expect.arrayContaining(sourceIds));
    expect(updated.lines.some((line) => sourceIds.includes(line.id))).toBe(true);
  });

  it('unhooks a rectangular pattern and a circular pattern and leaves the geometry where it is', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([20, 10, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const sourceIds = sharp.lines.map((line) => line.id);
    const bottom = sharp.lines.find((line) => {
      const a = pointOf(sharp, line.p1 ?? `${line.id}_p1`);
      const b = pointOf(sharp, line.p2 ?? `${line.id}_p2`);
      return a && b && Math.abs(a[1]) < 0.05 && Math.abs(b[1]) < 0.05;
    })!;
    const side = sharp.lines.find((line) => line.id !== bottom.id)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: bottom.id, line2Id: side.id }],
        radius: 2,
      },
    });
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternDist1('30');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const patterned = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = patterned.patterns!.find((pattern) => pattern.kind === 'rect')!;
    const copies = patterned.lines.filter((line) => line.id.startsWith(`pcopy_${rect.id}_`) && line.id.includes(bottom.id));
    expect(copies.length).toBeGreaterThan(0);
    const brokenLine = copies[0]!;
    const brokenStart = pointOf(patterned, brokenLine.p1!)!;
    const brokenEnd = pointOf(patterned, brokenLine.p2!)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: sketchId,
        targets: [
          { pointId: brokenLine.p1!, x: brokenStart[0] + 4, y: brokenStart[1] },
          { pointId: brokenLine.p2!, x: brokenEnd[0] + 4, y: brokenEnd[1] },
        ],
      },
      meta: { source: 'ui', label: 'Move' },
    });
    const linkedCopies = sketchById(useDocumentStore.getState().document, sketchId)!.lines
      .filter((line) => line.id.startsWith(`pcopy_${rect.id}_`) && line.id !== brokenLine.id)
      .map((line) => line.id);
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(linkedCopies);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circ = before.patterns!.find((pattern) => pattern.kind === 'circ')!;
    const parked = pointOf(before, brokenLine.p1!)!;
    const fillet = before.cornerRelations![0]!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.unhookPattern',
      version: 1,
      params: { sketch: sketchId, patternId: rect.id },
      meta: { source: 'ui', label: 'Unhook pattern' },
    });
    let sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.patterns?.some((pattern) => pattern.id === rect.id)).toBe(false);
    expect(sketch.patterns?.some((pattern) => pattern.id === circ.id)).toBe(true);
    expect(sketch.lines.some((line) => line.id === brokenLine.id)).toBe(true);
    expect(pointOf(sketch, brokenLine.p1!)![0]).toBeCloseTo(parked[0], 1);
    expect(pointOf(sketch, brokenLine.p1!)![1]).toBeCloseTo(parked[1], 1);
    expect(linkedCopies.every((id) => sketch.lines.some((line) => line.id === id))).toBe(true);
    expect(sketch.cornerRelations?.some((relation) => relation.id === fillet.id)).toBe(true);
    expect(sketch.patterns!.find((pattern) => pattern.id === circ.id)!.sourceIds).toEqual(
      expect.arrayContaining(linkedCopies),
    );

    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        cornerId: fillet.id,
        corners: fillet.corners,
        radius: 4,
      },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const arc = sketch.arcs.find((item) => item.id.startsWith(`ccopy_${fillet.id}::`) && !item.id.includes('pcopy_'));
    expect(arc).toBeTruthy();
    expect(sketch.solved[arc!.id][2]).toBeCloseTo(4, 1);
    expect(pointOf(sketch, brokenLine.p1!)![0]).toBeCloseTo(parked[0], 1);

    const circBefore = sketch.lines.filter((line) => line.id.startsWith(`pcopy_${circ.id}_`)).length;
    useDocumentStore.getState().dispatch({
      type: 'sketch.updatePattern',
      version: 1,
      params: { sketch: sketchId, patternId: circ.id, count: 6 },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.patterns).toHaveLength(1);
    const circLines = sketch.lines.filter((line) => line.id.startsWith(`pcopy_${circ.id}_`));
    expect(circLines.length).toBeGreaterThan(circBefore);
    expect(pointOf(sketch, brokenLine.p1!)![0]).toBeCloseTo(parked[0], 1);
    const parkedCirc = circLines.map((line) => {
      const at = pointOf(sketch, line.p1 ?? `${line.id}_p1`);
      if (!at) throw new Error(`missing point on ${line.id}`);
      return { id: line.id, at };
    });

    useDocumentStore.getState().dispatch({
      type: 'sketch.unhookPattern',
      version: 1,
      params: { sketch: sketchId, patternId: circ.id },
      meta: { source: 'ui', label: 'Unhook pattern' },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.patterns ?? []).toHaveLength(0);
    expect(sketch.cornerRelations?.some((relation) => relation.id === fillet.id)).toBe(true);
    expect(pointOf(sketch, brokenLine.p1!)![0]).toBeCloseTo(parked[0], 1);
    for (const parkedLine of parkedCirc) {
      const line = sketch.lines.find((item) => item.id === parkedLine.id);
      expect(line).toBeTruthy();
      const at = pointOf(sketch, line!.p1 ?? `${line!.id}_p1`);
      if (!at) throw new Error(`missing point on ${parkedLine.id}`);
      expect(at[0]).toBeCloseTo(parkedLine.at[0], 1);
      expect(at[1]).toBeCloseTo(parkedLine.at[1], 1);
    }
  });

  it('a later circular pattern follows a rectangular distance preview', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([20, 8, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const originalIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(originalIds);
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const rected = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rect = rected.patterns![0]!;
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(rected.lines.map((line) => line.id));
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const corner = sketch.lines.find((line) => originalIds.includes(line.id))!;
    const cornerPt = pointOf(sketch, corner.p1 ?? `${corner.id}_p1`)!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const preview = previewLaterPatternCopies(sketch, { ...rect, spacing1: 40 }, ctx);
    const angle = computePatternCircAngles(4, 'full', 360, false)[0]!;
    const at = (point: [number, number]) =>
      preview.lines.some(
        (line) =>
          Math.hypot(line.start[0] - point[0], line.start[1] - point[1]) < 0.05 ||
          Math.hypot(line.end[0] - point[0], line.end[1] - point[1]) < 0.05,
      );
    expect(at(rotateUvAround([cornerPt[0] + 40, cornerPt[1]], [0, 0], angle))).toBe(true);
    expect(at(rotateUvAround([cornerPt[0] + 20, cornerPt[1]], [0, 0], angle))).toBe(false);

    useSketchStore.getState().cancel();
    const still = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(still.patterns!.find((pattern) => pattern.id === rect.id)!.spacing1).toBeCloseTo(20, 3);
  });

  it('a later rectangular pattern follows a circular center preview', () => {
    useSketchStore.getState().startLine();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([14, 0, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceId = sketchById(useDocumentStore.getState().document, sketchId)!.lines[0]!.id;
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds([sourceId]);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
    const circled = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circ = circled.patterns![0]!;
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(patternMemberIds(circled, circ));
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('20');
    useSketchStore.getState().setPatternCount2(1);
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const preview = previewLaterPatternCopies(sketch, { ...circ, center: [5, 0] }, ctx);
    const angle = computePatternCircAngles(4, 'full', 360, false)[0]!;
    const rotated = rotateUvAround([10, 0], [5, 0], angle);
    const at = (point: [number, number]) =>
      preview.lines.some(
        (line) =>
          Math.hypot(line.start[0] - point[0], line.start[1] - point[1]) < 0.05 ||
          Math.hypot(line.end[0] - point[0], line.end[1] - point[1]) < 0.05,
      );
    expect(at([rotated[0] + 20, rotated[1]])).toBe(true);
    expect(at([0 + 20, 10])).toBe(false);
  });

  it('drags the circular center with sketch snaps and can still pick a new center', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([10, 0, 0]);
    useSketchStore.getState().addPoint([16, 4, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const sourceIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(sourceIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(3);
    useSketchStore.getState().setPatternCircType('partial');
    useSketchStore.getState().setPatternCircAngle('90');
    useSketchStore.getState().flipPatternCirc();
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circ = sketch.patterns![0]!;
    selectPatternGeometry(sketch, circ);

    const camera = new THREE.PerspectiveCamera(50, 800 / 600, 1, 2000);
    camera.position.set(0, 0, 300);
    camera.up.set(0, 1, 0);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const centerScreen = toScreen(fromPlaneUv([0, 0], 'xy', sketch.placement), camera, 800, 600);
    const aim: [number, number] = [10.2, 0.2];
    const aimWorld = fromPlaneUv(aim, 'xy', sketch.placement);
    const expected = placeOnPlane(aimWorld, 'xy', camera, 600);
    expect(expected.kind).toBe('endpoint');
    const host = patternHost(camera, aim);
    expect(
      beginCircularCenterDrag(
        { clientX: centerScreen.x, clientY: centerScreen.y, shiftKey: false, ctrlKey: false, metaKey: false, buttons: 1 },
        patternHost(camera, [0, 0]),
      ),
    ).toBe(true);
    expect(useSketchStore.getState().tool).toBe('patternCirc');
    expect(useSketchStore.getState().editingPatternId).toBe(circ.id);
    expect(useSketchStore.getState().patternCircFlip).toBe(true);
    expect(useSketchStore.getState().patternCircAngle).toBe('90');
    expect(useSketchStore.getState().patternCircPick).toBe('objects');
    expect(
      runToolPointer(
        'pointerMove',
        { clientX: 500, clientY: 300, shiftKey: false, ctrlKey: false, metaKey: false, buttons: 1 },
        host,
      ),
    ).toBe(true);
    expect(useSketchStore.getState().patternCircCenter![0]).toBeCloseTo(expected.uv[0], 3);
    expect(useSketchStore.getState().patternCircCenter![1]).toBeCloseTo(expected.uv[1], 3);
    expect(useSketchStore.getState().patternCircFlip).toBe(true);
    expect(useSketchStore.getState().patternCircAngle).toBe('90');
    expect(useSketchStore.getState().patternCircPick).toBe('objects');
    runToolPointer(
      'pointerUp',
      { clientX: 500, clientY: 300, shiftKey: false, ctrlKey: false, metaKey: false, buttons: 0 },
      host,
    );

    useSketchStore.getState().setPatternCircPick('center');
    const picked = placeOnPlane(fromPlaneUv([0, 30], 'xy', sketch.placement), 'xy', camera, 600);
    expect(
      runToolPointer(
        'pointerDown',
        {
          clientX: toScreen(fromPlaneUv([0, 30], 'xy', sketch.placement), camera, 800, 600).x,
          clientY: toScreen(fromPlaneUv([0, 30], 'xy', sketch.placement), camera, 800, 600).y,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          buttons: 1,
        },
        patternHost(camera, [0, 30]),
      ),
    ).toBe(true);
    expect(useSketchStore.getState().patternCircCenter![0]).toBeCloseTo(picked.uv[0], 3);
    expect(useSketchStore.getState().patternCircCenter![1]).toBeCloseTo(picked.uv[1], 3);
    expect(useSketchStore.getState().patternCircFlip).toBe(true);
    expect(useSketchStore.getState().patternCircAngle).toBe('90');
    expect(useSketchStore.getState().patternCircPick).toBe('objects');
  });

  it('between points rectangular pattern stays distributed between the stored points when the parent moves', () => {
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 10, 0]);
    useSketchStore.getState().addPoint([10, 20, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const initial = sketchById(useDocumentStore.getState().document, sketchId)!;
    const parentIds = initial.lines.map((line) => line.id);

    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(parentIds);
    useSketchStore.getState().setPatternMode('points');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [0, 100] });
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const yCenters = (sk: SketchRecord) => {
      const grouped = new Map<string, number[]>();
      for (const line of sk.lines) {
        const key = line.id.match(/_(a\d+b\d+)::/)?.[1] ?? 'parent';
        const p1 = pointOf(sk, line.p1 ?? `${line.id}_p1`)!;
        const p2 = pointOf(sk, line.p2 ?? `${line.id}_p2`)!;
        const list = grouped.get(key) ?? [];
        list.push(p1[1], p2[1]);
        grouped.set(key, list);
      }
      return [...grouped.values()]
        .map((ys) => (Math.min(...ys) + Math.max(...ys)) / 2)
        .sort((a, b) => a - b);
    };

    const created = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(created.patterns?.[0]?.rectMode).toBe('points');
    expect(yCenters(created)).toEqual([15, 50, 85]);

    // Move parent up +10 (center 15 -> 25): copies redistribute between [0, 0] and [0, 100].
    moveCurves(sketchId, created, parentIds, 0, 10);
    const moved = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(yCenters(moved)).toEqual([25, 50, 75]);

    // Move parent past the midpoint (+50 more -> center 75): copies stay between [0, 0] and [0, 100].
    moveCurves(sketchId, moved, parentIds, 0, 50);
    const crossed = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(yCenters(crossed)).toEqual([25, 50, 75]);

    // Editing opens in Between Points mode; switching to Distance mode preserves positions and restores rigid follow.
    const patId = crossed.patterns![0]!.id;
    expect(useSketchStore.getState().editPattern(sketchId, patId)).toBe(true);
    expect(useSketchStore.getState().patternMode).toBe('points');
    expect(useSketchStore.getState().patternAxis1Start?.uv).toEqual([0, 0]);
    expect(useSketchStore.getState().patternAxis1End?.uv).toEqual([0, 100]);

    useSketchStore.getState().setPatternMode('distance');
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const converted = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(converted.patterns?.[0]?.rectMode).toBeUndefined();
    expect(converted.patterns?.[0]?.axis1Start).toBeUndefined();
    expect(yCenters(converted)).toEqual([25, 50, 75]);

    // Now moving the parent shifts all copies rigidly by +10.
    moveCurves(sketchId, converted, parentIds, 0, 10);
    const rigid = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(yCenters(rigid)).toEqual([35, 60, 85]);
  });

  it('between points rectangular pattern anchored to rectangle corners follows when the rectangle resizes', () => {
    // Draw a 100x100 rectangle from (0,0) to (100,100) and a circle of radius 5 at (20,20).
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([100, 100, 0]);
    const sketchId = useSketchStore.getState().sketchId!;

    useSketchStore.getState().startCircle();
    useSketchStore.getState().addPoint([20, 20, 0]);
    useSketchStore.getState().addPoint([25, 20, 0]);

    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const circleId = before.circles[0]!.id;

    // Pattern 3x3 Between Points snapped to the rectangle corners:
    // Axis 1: (0,0) -> (100,0), Axis 2: (0,0) -> (0,100).
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds([circleId]);
    useSketchStore.getState().setPatternMode('points');
    useSketchStore.getState().setPatternCount1(3);
    useSketchStore.getState().setPatternCount2(3);
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [100, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [0, 0] });
    useSketchStore.getState().pickPatternPoint({ uv: [0, 100] });
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    const circleXs = (sk: SketchRecord) =>
      [...new Set(sk.circles.map((c) => Math.round((sk.solved[c.centerId ?? `${c.id}_c`]?.[0] ?? c.center[0]) * 100) / 100))].sort(
        (a, b) => a - b,
      );
    const circleYs = (sk: SketchRecord) =>
      [...new Set(sk.circles.map((c) => Math.round((sk.solved[c.centerId ?? `${c.id}_c`]?.[1] ?? c.center[1]) * 100) / 100))].sort(
        (a, b) => a - b,
      );

    const created = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(created.circles).toHaveLength(9);
    expect(created.patterns?.[0]?.axis1EndRef?.kind).toBe('point');
    expect(created.patterns?.[0]?.axis2EndRef?.kind).toBe('point');
    // Parent at (20,20) inside 0..100 => centers at 20, 50, 80 along both X and Y.
    expect(circleXs(created)).toEqual([20, 50, 80]);
    expect(circleYs(created)).toEqual([20, 50, 80]);

    // Resize the rectangle: move its right wall from x=100 to x=160 and top wall from y=100 to y=140.
    const rightWall = created.lines.find((line) => {
      const p1 = pointOf(created, line.p1 ?? `${line.id}_p1`)!;
      const p2 = pointOf(created, line.p2 ?? `${line.id}_p2`)!;
      return Math.abs(p1[0] - 100) < 1e-3 && Math.abs(p2[0] - 100) < 1e-3;
    })!;
    const topWall = created.lines.find((line) => {
      const p1 = pointOf(created, line.p1 ?? `${line.id}_p1`)!;
      const p2 = pointOf(created, line.p2 ?? `${line.id}_p2`)!;
      return Math.abs(p1[1] - 100) < 1e-3 && Math.abs(p2[1] - 100) < 1e-3;
    })!;
    moveCurves(sketchId, created, [rightWall.id], 60, 0);
    const afterX = sketchById(useDocumentStore.getState().document, sketchId)!;
    moveCurves(sketchId, afterX, [topWall.id], 0, 40);
    const resized = sketchById(useDocumentStore.getState().document, sketchId)!;

    // Now X spans 0..160 (parent at 20 => margin 15 => centers at 20, 80, 140),
    // and Y spans 0..140 (parent at 20 => margin 15 => centers at 20, 70, 120).
    expect(resized.circles).toHaveLength(9);
    expect(circleXs(resized)).toEqual([20, 80, 140]);
    expect(circleYs(resized)).toEqual([20, 70, 120]);
  });

  it('tracks host-face outline edges/corners in Between Points mode when the host solid face resizes', () => {
    // Sketch hosted on a 100x100 cube face (outline only — no rectangle lines drawn in this sketch).
    useSketchStore.getState().startCircle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([20, 20, 0]);
    useSketchStore.getState().addPoint([25, 20, 0]);
    const sketchId = useSketchStore.getState().sketchId!;

    // Stamp a 100x100 host face outline onto the sketch feature (as refreshHostedOutline does).
    const baseDoc = useDocumentStore.getState().document;
    useDocumentStore.setState({
      document: {
        ...baseDoc,
        features: baseDoc.features.map((f) =>
          f.id === sketchId
            ? {
                ...f,
                params: {
                  ...f.params,
                  outline: [
                    [
                      [0, 0],
                      [100, 0],
                      [100, 100],
                      [0, 100],
                    ],
                  ],
                },
              }
            : f,
        ),
      },
    });
    const doc = useDocumentStore.getState().document;

    const sk = sketchById(doc, sketchId)!;
    const circleId = sk.circles[0]!.id;

    // Snap Between Points to the host face's left/right edges (not midpoints) and bottom/top midpoints.
    useDocumentStore.getState().dispatch({
      type: 'sketch.patternRect',
      version: 1,
      params: {
        sketch: sketchId,
        entityIds: [circleId],
        mode: 'points',
        count1: 3,
        distance1: 0,
        count2: 3,
        distance2: 0,
        axis1Start: [0, 30],
        axis1End: [100, 70], // off-center along parallel host outline edges -> projects perpendicularly
        axis2Start: [50, 0],
        axis2End: [50, 100],
      },
      meta: { source: 'ui', label: 'Rectangular Pattern' },
    });

    const created = sketchById(useDocumentStore.getState().document, sketchId)!;
    const rel = created.patterns![0]!;
    expect(rel.axis1StartRef?.kind).toBe('outlineEdge');
    expect(rel.axis1EndRef?.kind).toBe('outlineEdge');
    expect(rel.axis2StartRef?.kind).toBe('outlineMidpoint');
    expect(rel.axis2EndRef?.kind).toBe('outlineMidpoint');

    const uniqueSorted = (vals: number[]) =>
      [...new Set(vals.map((v) => Math.round(v * 100) / 100))].sort((a, b) => a - b);
    const circleXs = (s: SketchRecord) =>
      uniqueSorted(s.circles.map((c) => (s.solved[c.centerId ?? `${c.id}_c`] ?? c.center)[0]));
    const circleYs = (s: SketchRecord) =>
      uniqueSorted(s.circles.map((c) => (s.solved[c.centerId ?? `${c.id}_c`] ?? c.center)[1]));

    // Initial 100x100 host face: parent at (20,20), r=5 => margin=15 => centers at 20, 50, 80.
    expect(created.circles).toHaveLength(9);
    expect(circleXs(created)).toEqual([20, 50, 80]);
    expect(circleYs(created)).toEqual([20, 50, 80]);

    // Simulate pulling the cube's right side +60 mm (0..160) and top side +40 mm (0..140).
    const updatedFeat = useDocumentStore.getState().document.features.find((f) => f.id === sketchId)!;
    const resizedParams = regeneratePatterns(
      updatedFeat,
      {
        ...(updatedFeat.params as unknown as SketchParams),
        outline: [
          [
            [0, 0],
            [160, 0],
            [160, 140],
            [0, 140],
          ],
        ],
      },
      parameterContext(useDocumentStore.getState().document),
    );
    const resizedDoc = {
      ...useDocumentStore.getState().document,
      features: useDocumentStore.getState().document.features.map((f) =>
        f.id === sketchId ? { ...f, params: resizedParams as unknown as Record<string, unknown> } : f,
      ),
    };
    const resized = sketchById(resizedDoc, sketchId)!;

    // Resized 160x140 host face: X centers at 20, 80, 140 and Y centers at 20, 70, 120!
    expect(resized.circles).toHaveLength(9);
    expect(circleXs(resized)).toEqual([20, 80, 140]);
    expect(circleYs(resized)).toEqual([20, 70, 120]);
  });
});

function moveCurves(sketchId: string, sketch: SketchRecord, curveIds: string[], dx: number, dy: number) {
  const targets: { pointId: string; x: number; y: number }[] = [];
  const seen = new Set<string>();
  for (const id of curveIds) {
    const line = sketch.lines.find((item) => item.id === id);
    if (!line?.p1 || !line.p2) continue;
    for (const pointId of [line.p1, line.p2]) {
      if (seen.has(pointId)) continue;
      seen.add(pointId);
      const point = pointOf(sketch, pointId);
      if (!point) continue;
      targets.push({ pointId, x: point[0] + dx, y: point[1] + dy });
    }
  }
  useDocumentStore.getState().dispatch({
    type: 'sketch.moveEntities',
    version: 1,
    params: { sketch: sketchId, targets },
    meta: { source: 'ui', label: 'Move' },
  });
}

function patternHost(camera: THREE.PerspectiveCamera, uv: [number, number]): ToolGestureHost {
  const raycaster = new THREE.Raycaster();
  const world = fromPlaneUv(uv, 'xy', useSketchStore.getState().placement);
  const ndc = world.clone().project(camera);
  raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
  return {
    raycaster,
    camera,
    pickHeight: 600,
    viewWidth: 800,
    viewHeight: 600,
    arrows: [],
    markArrow: () => {},
    setCursor: () => {},
    cursor: () => 'default',
    loops: [],
    selectedLoopKeys: [],
    solids: [],
    solidGroup: new THREE.Group(),
    rememberFace: () => {},
    snapOnPlane: (hit, plane) => placeOnPlane(hit, plane, camera, 600),
  };
}
