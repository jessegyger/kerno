import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import './patternRectTool';
import { useDocumentStore } from '../core/commands/store';
import type { FeatureNode } from '../core/document/types';
import { parameterContext } from '../core/expressions/parameters';
import { arcPolygonFromSolved } from './arc';
import { sketchById, type SketchLine, type SketchRecord } from './model';
import { assertMirrorConsumers, previewMirrorShapes } from './mirrorRelation';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';

function pointOf(sketch: SketchRecord, id: string): [number, number] | null {
  const solved = sketch.solved[id];
  if (solved && solved.length >= 2) return [solved[0], solved[1]];
  const ent = sketch.entities[id];
  if (ent?.kind === 'point') return [ent.x, ent.y];
  return null;
}

function lineEnds(sketch: SketchRecord, line: SketchLine): [number, number][] {
  return [pointOf(sketch, line.p1 ?? `${line.id}_p1`), pointOf(sketch, line.p2 ?? `${line.id}_p2`)].filter(
    (point): point is [number, number] => point !== null,
  );
}

function shareCorner(sketch: SketchRecord, a: SketchLine, b: SketchLine): boolean {
  const left = lineEnds(sketch, a);
  const right = lineEnds(sketch, b);
  return left.some((p) => right.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.05));
}

function cornerPair(sketch: SketchRecord, lines: SketchLine[]): [string, string] {
  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      if (shareCorner(sketch, lines[i], lines[j])) return [lines[i].id, lines[j].id];
    }
  }
  throw new Error('rectangle has no corner');
}

function arcRadius(sketch: SketchRecord, arcId: string): number {
  const solved = sketch.solved[arcId];
  return solved && solved.length >= 3 ? solved[2] : NaN;
}

function lineLength(sketch: SketchRecord, line: SketchLine): number {
  const [a, b] = lineEnds(sketch, line);
  if (!a || !b) return NaN;
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function drawRectangle(): { sketchId: string; sourceIds: string[] } {
  useSketchStore.getState().startRectangle();
  useSketchStore.getState().pickPlane('xy');
  useSketchStore.getState().addPoint([10, 0, 0]);
  useSketchStore.getState().addPoint([40, 20, 0]);
  const sketchId = useSketchStore.getState().sketchId!;
  const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
  return { sketchId, sourceIds: sketch.lines.map((line) => line.id) };
}

function patternRectangle(sourceIds: string[]) {
  useSketchStore.getState().startPatternRect();
  useSketchStore.getState().setPatternObjectIds(sourceIds);
  useSketchStore.getState().setPatternMode('distance');
  useSketchStore.getState().setPatternStepType('spacing');
  useSketchStore.getState().setPatternCount1(3);
  useSketchStore.getState().setPatternDist1('50');
  useSketchStore.getState().setPatternCount2(1);
  useSketchStore.getState().setPatternDist2('0');
  expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
}

describe('sketch mirror recipes', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
  });

  it('mirrors a pattern original onto every linked copy, reopens that mirror, and deletes it', () => {
    const { sketchId, sourceIds } = drawRectangle();
    patternRectangle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, id: 'axis', plane: 'xy', start: [0, -5], length: '30 mm', angle: '90 deg' },
    });
    const patterned = sketchById(useDocumentStore.getState().document, sketchId)!;
    const bottom = patterned.lines.find((line) => {
      if (!sourceIds.includes(line.id)) return false;
      const a = pointOf(patterned, line.p1 ?? `${line.id}_p1`);
      const b = pointOf(patterned, line.p2 ?? `${line.id}_p2`);
      return Boolean(a && b && Math.abs(a[1]) < 0.05 && Math.abs(b[1]) < 0.05);
    })!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.mirror',
      version: 1,
      params: { sketch: sketchId, entities: [bottom.id], axisLineId: 'axis' },
    });

    let sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.mirrors![0];
    const copies = sketch.lines.filter((line) => line.id.startsWith(`mcopy_${relation.id}::`));
    expect(copies).toHaveLength(3);
    expect(copies.filter((line) => line.id.includes('pcopy_'))).toHaveLength(2);
    for (const copy of copies) {
      const a = pointOf(sketch, copy.p1 ?? `${copy.id}_p1`)!;
      const b = pointOf(sketch, copy.p2 ?? `${copy.id}_p2`)!;
      expect(a[0]).toBeLessThan(0);
      expect(b[0]).toBeLessThan(0);
      expect(a[1]).toBeCloseTo(0, 3);
      expect(b[1]).toBeCloseTo(0, 3);
    }

    const pattern = sketch.patterns![0];
    const linked = copies.find((line) => line.id.includes('_a1b0::'))!;
    const linkedStart = pointOf(sketch, linked.p1 ?? `${linked.id}_p1`)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.updatePattern',
      version: 1,
      params: { sketch: sketchId, patternId: pattern.id, spacing1: 80 },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const moved = sketch.lines.find((line) => line.id === linked.id)!;
    const movedStart = pointOf(sketch, moved.p1 ?? `${moved.id}_p1`)!;
    expect(Math.abs(movedStart[0])).toBeGreaterThan(Math.abs(linkedStart[0]) + 20);

    expect(useSketchStore.getState().editMirror(sketchId, relation.id)).toBe(true);
    expect(useSketchStore.getState().editingMirrorId).toBe(relation.id);
    expect(useSketchStore.getState().mirrorObjectIds).toEqual([bottom.id]);
    expect(useSketchStore.getState().mirrorAxisLineId).toBe('axis');
    const extra = sourceIds.find((id) => id !== bottom.id)!;
    useSketchStore.getState().toggleMirrorObject(extra);
    useSketchStore.getState().cancel();
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.mirrors![0].curveIds).toEqual([bottom.id]);
    expect(useSketchStore.getState().editingMirrorId).toBeNull();

    expect(useSketchStore.getState().editMirror(sketchId, relation.id)).toBe(true);
    useSketchStore.getState().toggleMirrorObject(extra);
    useSketchStore.getState().confirmMirror();
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.mirrors).toHaveLength(1);
    expect(sketch.mirrors![0].curveIds).toEqual([bottom.id, extra]);
    useDocumentStore.getState().undo();
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.mirrors![0].curveIds).toEqual([bottom.id]);

    const copyPoint = sketch.lines.find((line) => line.id.startsWith(`mcopy_${relation.id}::`) && line.id.includes('pcopy_'))!;
    const dragPoint = copyPoint.p1 ?? `${copyPoint.id}_p1`;
    const stay = pointOf(sketch, dragPoint)!;
    expect(useSketchStore.getState().startDragEntity(sketchId, copyPoint.id, stay)).toBe(true);
    useSketchStore.getState().updateDragEntity([stay[0] - 4, stay[1] + 6], null);
    useSketchStore.getState().commitDragEntity();
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.mirrors![0].brokenIds).toEqual([copyPoint.id]);
    const brokenAt = pointOf(sketch, dragPoint)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.updatePattern',
      version: 1,
      params: { sketch: sketchId, patternId: pattern.id, spacing1: 30 },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(pointOf(sketch, dragPoint)![0]).toBeCloseTo(brokenAt[0], 2);
    expect(pointOf(sketch, dragPoint)![1]).toBeCloseTo(brokenAt[1], 2);
    const stillLinked = sketch.lines.find(
      (line) => line.id.startsWith(`mcopy_${relation.id}::`) && line.id.includes('pcopy_') && line.id !== copyPoint.id,
    )!;
    expect(pointOf(sketch, stillLinked.p1 ?? `${stillLinked.id}_p1`)![0]).not.toBeCloseTo(brokenAt[0], 0);

    useDocumentStore.getState().dispatch({
      type: 'sketch.deleteMirror',
      version: 1,
      params: { sketch: sketchId, mirrorId: relation.id },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.mirrors ?? []).toHaveLength(0);
    expect(sketch.lines.some((line) => line.id === copyPoint.id)).toBe(true);
    expect(sketch.lines.filter((line) => line.id.startsWith(`mcopy_${relation.id}::`) && line.id !== copyPoint.id)).toHaveLength(0);
    useDocumentStore.getState().undo();
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.mirrors).toHaveLength(1);
  });

  it('refuses a mirror edit that a later pattern or extrude still needs, and leaves the sketch unchanged', () => {
    const { sketchId } = drawRectangle();
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const lineId = sketch.lines[0].id;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, id: 'axis', plane: 'xy', start: [0, -5], length: '40 mm', angle: '90 deg' },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.mirror',
      version: 1,
      params: { sketch: sketchId, entities: [lineId], axisLineId: 'axis' },
    });
    const mirrored = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = mirrored.mirrors![0];
    const generated = mirrored.lines.find((line) => line.id.startsWith(`mcopy_${relation.id}::`))!;
    const lineCount = mirrored.lines.length;

    useDocumentStore.getState().dispatch({
      type: 'sketch.patternRect',
      version: 1,
      params: {
        sketch: sketchId,
        entityIds: [generated.id],
        mode: 'distance',
        count1: 2,
        distance1: 20,
        count2: 1,
        distance2: 0,
        stepType: 'spacing',
        dir1: [1, 0],
        dir2: [0, 1],
      },
    });
    const withPattern = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(withPattern.patterns?.some((pattern) => pattern.sourceIds.includes(generated.id))).toBe(true);
    expect(() =>
      useDocumentStore.getState().dispatch({
        type: 'sketch.deleteMirror',
        version: 1,
        params: { sketch: sketchId, mirrorId: relation.id },
      }),
    ).toThrow(/later pattern/);
    const kept = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(kept.mirrors).toHaveLength(1);
    expect(kept.lines).toHaveLength(withPattern.lines.length);

    const doc = structuredClone(useDocumentStore.getState().document);
    doc.features.push({
      id: 'ex_1',
      type: 'solid.extrude',
      typeVersion: 1,
      name: 'Extrude 1',
      suppressed: false,
      params: { profiles: [{ sketch: sketchId, lines: [generated.id] }] },
      refs: {},
    } as FeatureNode);
    expect(() => assertMirrorConsumers(doc, sketchId, [generated.id], [], [], [])).toThrow(/Extrude 1/);
    expect(sketchById(useDocumentStore.getState().document, sketchId)!.lines).toHaveLength(withPattern.lines.length);
    expect(lineCount).toBeGreaterThan(0);
  });

  it('leaves a baked mirror with no recipe as it is', () => {
    useDocumentStore.getState().dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_baked', plane: 'xy' } });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_baked', id: 'src', plane: 'xy', start: [2, 1], length: '8 mm', angle: '0 deg' },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: 'sk_baked', id: 'baked_copy', plane: 'xy', start: [-2, 1], length: '8 mm', angle: '180 deg' },
    });
    const sketch = sketchById(useDocumentStore.getState().document, 'sk_baked')!;
    expect(sketch.mirrors ?? []).toHaveLength(0);
    expect(sketch.lines.map((line) => line.id).sort()).toEqual(['baked_copy', 'src']);
  });

  it('mirrors a patterned fillet onto the original and every copy, and keeps it linked', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [line1, line2] = cornerPair(
      sharp,
      sharp.lines.filter((line) => sourceIds.includes(line.id)),
    );
    patternRectangle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: { sketch: sketchId, corners: [{ line1Id: line1, line2Id: line2 }], radius: 3 },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, id: 'axis', plane: 'xy', start: [0, -5], length: '40 mm', angle: '90 deg' },
    });

    let sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const fillet = sketch.cornerRelations![0];
    const preview = previewMirrorShapes(sketch, [line1, line2], 'axis', parameterContext(useDocumentStore.getState().document));
    const previewArcs = preview.filter((shape) => shape.kind === 'arc');
    expect(previewArcs).toHaveLength(3);
    expect(preview.some((shape) => shape.kind === 'polyline')).toBe(false);
    for (const shape of previewArcs) {
      if (shape.kind !== 'arc') continue;
      expect(shape.radius).toBeCloseTo(3, 1);
      const sampled = arcPolygonFromSolved(
        [shape.center[0], shape.center[1], shape.radius, shape.startAng, shape.endAng],
        48,
      );
      expect(sampled && sampled.length).toBeGreaterThan(8);
    }

    useDocumentStore.getState().dispatch({
      type: 'sketch.mirror',
      version: 1,
      params: { sketch: sketchId, entities: [line1, line2], axisLineId: 'axis' },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.mirrors![0];
    const mirrored = sketch.arcs.filter(
      (arc) => arc.id.startsWith(`mcopy_${relation.id}::`) && arc.id.includes(`ccopy_${fillet.id}::`),
    );
    expect(mirrored).toHaveLength(3);
    expect(mirrored.filter((arc) => arc.id.includes('pcopy_'))).toHaveLength(2);
    for (const arc of mirrored) {
      expect(sketch.entities[arc.id]?.kind).toBe('arc');
      expect(arcRadius(sketch, arc.id)).toBeCloseTo(3, 1);
    }
    expect(sketch.splines.some((spline) => spline.id.startsWith(`mcopy_${relation.id}::`))).toBe(false);

    const linked = mirrored.find((arc) => arc.id.includes('_a1b0::'))!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: { sketch: sketchId, cornerId: fillet.id, corners: fillet.corners, radius: 5 },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const resized = sketch.arcs.filter(
      (arc) => arc.id.startsWith(`mcopy_${relation.id}::`) && arc.id.includes(`ccopy_${fillet.id}::`),
    );
    expect(resized).toHaveLength(3);
    for (const arc of resized) expect(arcRadius(sketch, arc.id)).toBeCloseTo(5, 1);

    const parked = sketch.arcs.find((arc) => arc.id === linked.id)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.updatePattern',
      version: 1,
      params: { sketch: sketchId, patternId: sketch.patterns![0].id, spacing1: 80 },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const moved = sketch.arcs.find((arc) => arc.id === linked.id)!;
    expect(Math.abs(moved.start[0] - parked.start[0])).toBeGreaterThan(20);
    expect(sketch.entities[moved.id]?.kind).toBe('arc');
  });

  it('mirrors a patterned chamfer as one bevel on every copy, not a polyline', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [line1, line2] = cornerPair(
      sharp,
      sharp.lines.filter((line) => sourceIds.includes(line.id)),
    );
    patternRectangle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: line1, line2Id: line2 }],
        mode: 'equal',
        distance1: 3,
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, id: 'axis', plane: 'xy', start: [0, -5], length: '40 mm', angle: '90 deg' },
    });

    let sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const chamfer = sketch.cornerRelations![0];
    const preview = previewMirrorShapes(sketch, [line1, line2], 'axis', parameterContext(useDocumentStore.getState().document));
    expect(preview.some((shape) => shape.kind === 'polyline' || shape.kind === 'arc')).toBe(false);
    const previewBevels = preview.filter((shape) => {
      if (shape.kind !== 'line') return false;
      const length = Math.hypot(shape.b[0] - shape.a[0], shape.b[1] - shape.a[1]);
      return Math.abs(length - 3 * Math.SQRT2) < 0.2;
    });
    expect(previewBevels).toHaveLength(3);

    useDocumentStore.getState().dispatch({
      type: 'sketch.mirror',
      version: 1,
      params: { sketch: sketchId, entities: [line1, line2], axisLineId: 'axis' },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.mirrors![0];
    const bevels = sketch.lines.filter(
      (line) => line.id.startsWith(`mcopy_${relation.id}::`) && line.id.includes(`ccopy_${chamfer.id}::`),
    );
    expect(bevels).toHaveLength(3);
    expect(bevels.filter((line) => line.id.includes('pcopy_'))).toHaveLength(2);
    for (const line of bevels) {
      expect(sketch.entities[line.id]?.kind).toBe('line');
      expect(lineLength(sketch, line)).toBeCloseTo(3 * Math.SQRT2, 1);
    }
    expect(sketch.arcs.some((arc) => arc.id.startsWith(`mcopy_${relation.id}::`))).toBe(false);

    const linked = bevels.find((line) => line.id.includes('_a1b0::'))!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        cornerId: chamfer.id,
        corners: chamfer.corners,
        mode: 'equal',
        distance1: 5,
      },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const resized = sketch.lines.filter(
      (line) => line.id.startsWith(`mcopy_${relation.id}::`) && line.id.includes(`ccopy_${chamfer.id}::`),
    );
    expect(resized).toHaveLength(3);
    for (const line of resized) expect(lineLength(sketch, line)).toBeCloseTo(5 * Math.SQRT2, 1);

    const parked = pointOf(sketch, linked.p1 ?? `${linked.id}_p1`)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.updatePattern',
      version: 1,
      params: { sketch: sketchId, patternId: sketch.patterns![0].id, spacing1: 80 },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const moved = sketch.lines.find((line) => line.id === linked.id)!;
    const movedEnd = pointOf(sketch, moved.p1 ?? `${moved.id}_p1`)!;
    expect(Math.abs(movedEnd[0] - parked[0])).toBeGreaterThan(20);
    expect(sketch.entities[moved.id]?.kind).toBe('line');
  });

  it('unhooks a mirror and leaves its lines, the pattern, and a broken copy where they are', () => {
    const { sketchId, sourceIds } = drawRectangle();
    patternRectangle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.addLine',
      version: 1,
      params: { sketch: sketchId, id: 'axis', plane: 'xy', start: [0, -5], length: '30 mm', angle: '90 deg' },
    });
    const patterned = sketchById(useDocumentStore.getState().document, sketchId)!;
    const bottom = patterned.lines.find((line) => {
      if (!sourceIds.includes(line.id)) return false;
      const a = pointOf(patterned, line.p1 ?? `${line.id}_p1`);
      const b = pointOf(patterned, line.p2 ?? `${line.id}_p2`);
      return Boolean(a && b && Math.abs(a[1]) < 0.05 && Math.abs(b[1]) < 0.05);
    })!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: bottom.id, line2Id: sourceIds.find((id) => id !== bottom.id)! }],
        radius: 2,
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.mirror',
      version: 1,
      params: { sketch: sketchId, entities: [bottom.id], axisLineId: 'axis' },
    });
    let sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.mirrors![0];
    const pattern = sketch.patterns![0];
    const fillet = sketch.cornerRelations![0];
    const copies = sketch.lines.filter((line) => line.id.startsWith(`mcopy_${relation.id}::`));
    expect(copies.length).toBeGreaterThan(1);
    const broken = copies[0]!;
    const start = pointOf(sketch, broken.p1!)!;
    const end = pointOf(sketch, broken.p2!)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: sketchId,
        targets: [
          { pointId: broken.p1!, x: start[0] - 3, y: start[1] + 2 },
          { pointId: broken.p2!, x: end[0] - 3, y: end[1] + 2 },
        ],
      },
      meta: { source: 'ui', label: 'Move' },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.mirrors![0].brokenIds).toContain(broken.id);
    const parked = pointOf(sketch, broken.p1!)!;
    const linked = sketch.lines.find((line) => line.id.startsWith(`mcopy_${relation.id}::`) && line.id !== broken.id)!;
    const linkedAt = pointOf(sketch, linked.p1 ?? `${linked.id}_p1`)!;
    const mirrorIds = sketch.lines.filter((line) => line.id.startsWith(`mcopy_${relation.id}::`)).map((line) => line.id);

    useDocumentStore.getState().dispatch({
      type: 'sketch.unhookMirror',
      version: 1,
      params: { sketch: sketchId, mirrorId: relation.id },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.mirrors ?? []).toHaveLength(0);
    expect(mirrorIds.every((id) => sketch.lines.some((line) => line.id === id))).toBe(true);
    expect(pointOf(sketch, broken.p1!)![0]).toBeCloseTo(parked[0], 1);
    expect(pointOf(sketch, broken.p1!)![1]).toBeCloseTo(parked[1], 1);
    expect(pointOf(sketch, linked.p1 ?? `${linked.id}_p1`)![0]).toBeCloseTo(linkedAt[0], 1);
    expect(sketch.patterns?.some((item) => item.id === pattern.id)).toBe(true);
    expect(sketch.cornerRelations?.some((item) => item.id === fillet.id)).toBe(true);

    useDocumentStore.getState().dispatch({
      type: 'sketch.updatePattern',
      version: 1,
      params: { sketch: sketchId, patternId: pattern.id, spacing1: 80 },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.patterns).toHaveLength(1);
    expect(pointOf(sketch, broken.p1!)![0]).toBeCloseTo(parked[0], 1);
    expect(pointOf(sketch, linked.p1 ?? `${linked.id}_p1`)![0]).toBeCloseTo(linkedAt[0], 1);
    expect(sketch.cornerRelations?.some((item) => item.id === fillet.id)).toBe(true);
  });
});
