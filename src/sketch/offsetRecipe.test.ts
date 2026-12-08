import { beforeAll, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { lineUv, sketchById, type SketchLine, type SketchRecord } from './model';
import { computeOffsetForMode, computeOffsetGeometry, pickOffsetTargetForCurveId } from './offset';
import { previewOffsetOnPatternCopies } from './patternRelation';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';

function angleDeg(line: SketchLine): number {
  const raw = typeof line.angle === 'string' ? line.angle : line.angle.expr;
  return Number(String(raw).replace(' deg', ''));
}

function isDiagonal(line: SketchLine): boolean {
  const norm = Math.abs(angleDeg(line)) % 90;
  return norm > 1 && norm < 89;
}

function pointOf(sketch: SketchRecord, id: string): [number, number] | null {
  const solved = sketch.solved[id];
  if (solved && solved.length >= 2) return [solved[0], solved[1]];
  return null;
}

describe('offset recipes', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  function rectangle(): { sketchId: string; lines: SketchLine[] } {
    useDocumentStore.getState().reset();
    useSketchStore.getState().finishSketch();
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([40, 30, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const lines = sketchById(useDocumentStore.getState().document, sketchId)!.lines;
    useSketchStore.getState().cancel();
    return { sketchId, lines };
  }

  it('offsets an equal chamfer by itself, and every edge of the loop', () => {
    const { sketchId, lines } = rectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: lines[0].id, line2Id: lines[1].id }],
        mode: 'equal',
        distance1: 5,
      },
    });
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const bevel = sketch.lines.find((line) => line.id.startsWith('ccopy_'));
    if (!bevel) throw new Error('equal chamfer was not built');
    const picked = pickOffsetTargetForCurveId(sketch, bevel.id, ctx);
    expect(picked?.kind).toBe('curves');
    if (!picked || picked.kind !== 'curves') return;
    expect(picked.ids).toContain(bevel.id);
    const fromBevel = computeOffsetGeometry(sketch, picked, 3, ctx);
    expect(fromBevel?.lines.some(isDiagonal)).toBe(true);

    for (const line of sketch.lines) {
      const chain = pickOffsetTargetForCurveId(sketch, line.id, ctx);
      expect(chain?.kind).toBe('curves');
      if (!chain || chain.kind !== 'curves') continue;
      expect(chain.ids).toContain(bevel.id);
      const offset = computeOffsetGeometry(sketch, chain, 3, ctx);
      expect(offset?.lines.some(isDiagonal)).toBe(true);
    }
  });

  it('keeps an equal chamfer when a two-distance chamfer is also on the loop', () => {
    const { sketchId, lines } = rectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: lines[0].id, line2Id: lines[1].id }],
        mode: 'equal',
        distance1: 5,
      },
    });
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: lines[2].id, line2Id: lines[3].id }],
        mode: 'twoDistance',
        distance1: 4,
        distance2: 8,
      },
    });
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const bevels = sketch.lines.filter((line) => line.id.startsWith('ccopy_'));
    expect(bevels).toHaveLength(2);
    const equal = bevels.find((line) => Math.abs(Math.abs(angleDeg(line)) - 45) < 1);
    if (!equal) throw new Error('equal chamfer was not built');
    for (const line of sketch.lines) {
      const chain = pickOffsetTargetForCurveId(sketch, line.id, ctx);
      if (!chain || chain.kind !== 'curves') throw new Error('chain missing');
      expect(chain.ids).toContain(equal.id);
      const offset = computeOffsetGeometry(sketch, chain, 3, ctx);
      const diagonals = (offset?.lines ?? []).filter(isDiagonal);
      expect(diagonals.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('puts an offset of a pattern original on the copies and follows a spacing change', () => {
    const { sketchId, lines } = rectangle();
    const sourceIds = lines.map((line) => line.id);
    useSketchStore.getState().openSketch(sketchId, true);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternMode('distance');
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('50');
    useSketchStore.getState().setPatternCount2(1);
    useSketchStore.getState().setPatternDist2('0');
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);

    useSketchStore.getState().startOffset();
    useSketchStore.getState().setOffsetTarget({ kind: 'curves', ids: sourceIds });
    useSketchStore.getState().setOffsetDistance('3', 'type');
    useSketchStore.getState().confirmOffset();

    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    const copyOffsets = after.lines.filter((line) => line.id.startsWith('pcopy_') && line.id.includes('ofl_'));
    expect(copyOffsets.length).toBeGreaterThan(0);
    const sample = copyOffsets[0];
    const beforeX = pointOf(after, sample.p1 ?? `${sample.id}_p1`)?.[0];
    expect(beforeX).toBeTypeOf('number');

    const pattern = after.patterns?.[0];
    if (!pattern) throw new Error('pattern missing');
    useSketchStore.getState().editPattern(sketchId, pattern.id);
    useSketchStore.getState().setPatternDist1('70');
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    const moved = sketchById(useDocumentStore.getState().document, sketchId)!;
    const again = moved.lines.find((line) => line.id === sample.id);
    if (!again) throw new Error('copy offset disappeared');
    const afterX = pointOf(moved, again.p1 ?? `${again.id}_p1`)?.[0];
    expect(afterX).toBeTypeOf('number');
    expect(Math.abs((afterX ?? 0) - (beforeX ?? 0))).toBeGreaterThan(10);
  });

  it('unhooks an offset into ordinary lines and deletes one', () => {
    const { sketchId, lines } = rectangle();
    const ids = lines.map((line) => line.id);
    useSketchStore.getState().openSketch(sketchId, true);
    useSketchStore.getState().startOffset();
    useSketchStore.getState().setOffsetTarget({ kind: 'curves', ids });
    useSketchStore.getState().setOffsetDistance('4', 'drag');
    useSketchStore.getState().confirmOffset();
    let sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.offsets?.[0];
    if (!relation) throw new Error('offset row missing');
    const kept = sketch.lines.filter((line) => line.id.startsWith(`ofl_${relation.id}_`)).map((line) => line.id);
    expect(kept.length).toBeGreaterThan(0);

    useDocumentStore.getState().dispatch({
      type: 'sketch.unhookOffset',
      version: 1,
      params: { sketch: sketchId, offsetId: relation.id },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.offsets ?? []).toHaveLength(0);
    expect(relation.dimensionId).toBeTruthy();
    expect(sketch.dimensions[relation.dimensionId!]).toBeUndefined();
    for (const id of kept) expect(sketch.lines.some((line) => line.id === id)).toBe(true);

    useSketchStore.getState().startOffset();
    useSketchStore.getState().setOffsetTarget({ kind: 'curves', ids });
    useSketchStore.getState().setOffsetDistance('2', 'type');
    useSketchStore.getState().confirmOffset();
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const second = sketch.offsets?.[0];
    if (!second) throw new Error('second offset missing');
    const removed = sketch.lines.filter((line) => line.id.startsWith(`ofl_${second.id}_`));
    expect(removed.length).toBeGreaterThan(0);
    useDocumentStore.getState().dispatch({
      type: 'sketch.deleteOffset',
      version: 1,
      params: { sketch: sketchId, offsetId: second.id },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.offsets ?? []).toHaveLength(0);
    expect(sketch.lines.some((line) => line.id.startsWith(`ofl_${second.id}_`))).toBe(false);
    for (const id of kept) expect(sketch.lines.some((line) => line.id === id)).toBe(true);
  });

  it('reopens an offset and changes its distance', () => {
    const { sketchId, lines } = rectangle();
    const ids = lines.map((line) => line.id);
    useSketchStore.getState().openSketch(sketchId, true);
    useSketchStore.getState().startOffset();
    useSketchStore.getState().setOffsetTarget({ kind: 'curves', ids });
    useSketchStore.getState().setOffsetDistance('3', 'type');
    useSketchStore.getState().confirmOffset();
    const created = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = created.offsets?.[0];
    if (!relation) throw new Error('offset missing');
    expect(useSketchStore.getState().editOffset(sketchId, relation.id)).toBe(true);
    const session = useSketchStore.getState();
    expect(session.editingOffsetId).toBe(relation.id);
    expect(session.offsetTarget).toEqual({ kind: 'curves', ids });
    expect(Math.abs(Number(session.offsetDistance) - 3)).toBeLessThan(0.01);
    session.setOffsetDistance('8', 'type');
    session.confirmOffset();
    const edited = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(edited.offsets).toHaveLength(1);
    const dim = edited.dimensions[edited.offsets![0].dimensionId!];
    const ctx = parameterContext(useDocumentStore.getState().document);
    expect(lengthMm(dim.expr, ctx)).toBeCloseTo(8, 2);
    const far = Math.max(
      ...edited.lines.filter((line) => line.id.startsWith('ofl_')).flatMap((line) => {
        const uv = lineUv(line, ctx);
        return [uv.start[0], uv.end[0]];
      }),
    );
    expect(far).toBeGreaterThan(45);
  });

  function bounds(sketch: SketchRecord, ids: readonly string[]) {
    const ctx = parameterContext(useDocumentStore.getState().document);
    const xs: number[] = [];
    const ys: number[] = [];
    for (const line of sketch.lines) {
      if (!ids.includes(line.id)) continue;
      const uv = lineUv(line, ctx);
      xs.push(uv.start[0], uv.end[0]);
      ys.push(uv.start[1], uv.end[1]);
    }
    return {
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      minY: Math.min(...ys),
      maxY: Math.max(...ys),
    };
  }

  function patternedRectangle(): { sketchId: string; original: string[] } {
    useDocumentStore.getState().reset();
    useSketchStore.getState().finishSketch();
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([40, 20, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const original = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((line) => line.id);
    useSketchStore.getState().cancel();
    useSketchStore.getState().openSketch(sketchId, true);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(original);
    useSketchStore.getState().setPatternMode('distance');
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('60');
    useSketchStore.getState().setPatternCount2(1);
    useSketchStore.getState().setPatternDist2('0');
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    return { sketchId, original };
  }

  it('previews an offset on every rectangular and circular copy', () => {
    const { sketchId, lines } = rectangle();
    const sourceIds = lines.map((line) => line.id);
    useSketchStore.getState().openSketch(sketchId, true);
    useSketchStore.getState().startPatternRect();
    useSketchStore.getState().setPatternObjectIds(sourceIds);
    useSketchStore.getState().setPatternMode('distance');
    useSketchStore.getState().setPatternStepType('spacing');
    useSketchStore.getState().setPatternCount1(2);
    useSketchStore.getState().setPatternDist1('50');
    useSketchStore.getState().setPatternCount2(1);
    useSketchStore.getState().setPatternDist2('0');
    expect(useSketchStore.getState().confirmPatternRect()).toBe(true);
    useSketchStore.getState().startPatternCirc();
    useSketchStore.getState().setPatternCircObjectIds(sourceIds);
    useSketchStore.getState().setPatternCircCenter([0, 0]);
    useSketchStore.getState().setPatternCircCount(4);
    useSketchStore.getState().setPatternCircType('full');
    expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);

    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const ctx = parameterContext(useDocumentStore.getState().document);
    const offset = computeOffsetForMode(sketch, { kind: 'curves', ids: sourceIds }, 'oneSide', 4, 4, ctx);
    if (!offset) throw new Error('offset preview missing');
    const copies = previewOffsetOnPatternCopies(sketch, sourceIds, offset.preview);
    const previewLines = copies.filter((shape) => shape.kind === 'line');
    expect(previewLines.length).toBeGreaterThan(0);
    const at = (shape: (typeof previewLines)[number]) =>
      shape.kind === 'line' ? [shape.a, shape.b] : [];
    const points = previewLines.flatMap(at);
    expect(points.some((point) => point[0] > 40)).toBe(true);
    expect(points.some((point) => point[0] < -1 || point[1] > 40)).toBe(true);
  });

  it('confirming an offset leaves the original rectangle the same size', () => {
    const { sketchId, original } = patternedRectangle();
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const copies = before.lines.filter((line) => line.id.startsWith('pcopy_')).map((line) => line.id);
    const beforeOriginal = bounds(before, original);
    const beforeCopies = bounds(before, copies);

    useSketchStore.getState().startOffset();
    useSketchStore.getState().setOffsetTarget({ kind: 'curves', ids: original });
    useSketchStore.getState().setOffsetDistance('4', 'type');
    useSketchStore.getState().confirmOffset();

    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(bounds(after, original)).toEqual(beforeOriginal);
    expect(bounds(after, copies)).toEqual(beforeCopies);
    expect(beforeOriginal.minX).toBeCloseTo(0, 3);
    expect(beforeOriginal.maxX).toBeCloseTo(40, 3);
    expect(beforeOriginal.minY).toBeCloseTo(0, 3);
    expect(beforeOriginal.maxY).toBeCloseTo(20, 3);
    expect(after.lines.some((line) => line.id.startsWith('ofl_') && !line.id.includes('pcopy_'))).toBe(true);
    expect(after.lines.some((line) => line.id.startsWith('pcopy_') && line.id.includes('ofl_'))).toBe(true);
    expect(after.lines.some((line) => line.id.startsWith('ofl_') && line.id.includes('pcopy_'))).toBe(false);
  });

  it('an offset of an unrelated rectangle leaves a rectangular pattern untouched', () => {
    const { sketchId, original } = patternedRectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [
          { line1Id: original[0], line2Id: original[1] },
          { line1Id: original[1], line2Id: original[2] },
          { line1Id: original[2], line2Id: original[3] },
          { line1Id: original[3], line2Id: original[0] },
        ],
        radius: 3,
      },
    });
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().addPoint([0, 50, 0]);
    useSketchStore.getState().addPoint([20, 70, 0]);
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const other = before.lines
      .map((line) => line.id)
      .filter((id) => !original.includes(id) && !id.startsWith('pcopy_') && !id.startsWith('ccopy_'));
    const copies = before.lines.filter((line) => line.id.startsWith('pcopy_') && !line.id.includes('ofl_')).map((line) => line.id);
    const beforeOriginal = bounds(before, original);
    const beforeCopies = bounds(before, copies);
    const beforeOther = bounds(before, other);
    const fillets = (before.arcs ?? []).filter((arc) => arc.id.startsWith('ccopy_')).length;
    expect(fillets).toBeGreaterThan(0);

    useSketchStore.getState().startOffset();
    useSketchStore.getState().setOffsetTarget({ kind: 'curves', ids: other });
    useSketchStore.getState().setOffsetDistance('4', 'type');
    useSketchStore.getState().confirmOffset();

    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(bounds(after, original)).toEqual(beforeOriginal);
    expect(bounds(after, copies)).toEqual(beforeCopies);
    expect(bounds(after, other)).toEqual(beforeOther);
    expect((after.arcs ?? []).filter((arc) => arc.id.startsWith('ccopy_')).length).toBe(fillets);
    expect(after.lines.some((line) => line.id.startsWith('pcopy_') && line.id.includes('ofl_'))).toBe(false);
  });

  it('trimming an offset line breaks that curve out of the offset relation instead of snapping back', () => {
    useDocumentStore.getState().reset();
    useSketchStore.getState().cancel();
    useSketchStore.getState().startRectangle();
    useSketchStore.getState().pickPlane('xy');
    useSketchStore.getState().addPoint([0, 0, 0]);
    useSketchStore.getState().addPoint([40, 20, 0]);
    const sketchId = useSketchStore.getState().sketchId!;
    const rectIds = sketchById(useDocumentStore.getState().document, sketchId)!.lines.map((l) => l.id);

    useSketchStore.getState().startOffset();
    useSketchStore.getState().setOffsetTarget({ kind: 'curves', ids: rectIds });
    useSketchStore.getState().setOffsetDistance('4', 'type');
    useSketchStore.getState().confirmOffset();

    // Draw a vertical cutter line at x=20 across the top offset line (y=24).
    useSketchStore.getState().startLine();
    useSketchStore.getState().addPoint([20, 15, 0]);
    useSketchStore.getState().addPoint([20, 30, 0]);

    const beforeTrim = sketchById(useDocumentStore.getState().document, sketchId)!;
    const topOffset = beforeTrim.lines.find(
      (l) =>
        l.id.startsWith('ofl_') &&
        Math.abs((beforeTrim.solved[l.p1 ?? `${l.id}_p1`]?.[1] ?? 0) - 24) < 0.5 &&
        Math.abs((beforeTrim.solved[l.p2 ?? `${l.id}_p2`]?.[1] ?? 0) - 24) < 0.5,
    )!;
    expect(topOffset).toBeDefined();

    // Trim the right half of the top offset line (around x=30, y=24).
    expect(useSketchStore.getState().trimAtUv([30, 24], 2)).toBe(true);

    const afterTrim = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(afterTrim.offsets?.[0]?.brokenIds).toContain(topOffset.id);
    // No line should span past x=20.1 at y=24 anymore.
    const topLinesAfter = afterTrim.lines.filter((l) => {
      const y1 = afterTrim.solved[l.p1 ?? `${l.id}_p1`]?.[1] ?? 0;
      const y2 = afterTrim.solved[l.p2 ?? `${l.id}_p2`]?.[1] ?? 0;
      return Math.abs(y1 - 24) < 0.5 && Math.abs(y2 - 24) < 0.5;
    });
    expect(topLinesAfter.length).toBe(1);
    const maxX = Math.max(
      afterTrim.solved[topLinesAfter[0]!.p1 ?? `${topLinesAfter[0]!.id}_p1`]?.[0] ?? 0,
      afterTrim.solved[topLinesAfter[0]!.p2 ?? `${topLinesAfter[0]!.id}_p2`]?.[0] ?? 0,
    );
    expect(maxX).toBeCloseTo(20, 2);
  });
});
