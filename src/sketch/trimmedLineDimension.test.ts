import { beforeAll, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { lineUv, sketchById, type SketchLine } from './model';
import { ensureSketchSolver } from './solver';
import { measureDimensionDefaultExpr, useSketchStore } from './store';

function ends(line: SketchLine): { start: [number, number]; end: [number, number] } {
  const ctx = parameterContext(useDocumentStore.getState().document);
  const uv = lineUv(line, ctx);
  return { start: [uv.start[0], uv.start[1]], end: [uv.end[0], uv.end[1]] };
}

function lengthOf(line: SketchLine): number {
  const uv = ends(line);
  return Math.hypot(uv.end[0] - uv.start[0], uv.end[1] - uv.start[1]);
}

function rectangle(): { sketchId: string; lines: SketchLine[] } {
  useDocumentStore.getState().reset();
  useSketchStore.getState().finishSketch();
  useSketchStore.getState().startRectangle();
  useSketchStore.getState().pickPlane('xy');
  useSketchStore.getState().addPoint([0, 0, 0]);
  useSketchStore.getState().addPoint([40, 20, 0]);
  const sketchId = useSketchStore.getState().sketchId!;
  const lines = sketchById(useDocumentStore.getState().document, sketchId)!.lines;
  useSketchStore.getState().cancel();
  return { sketchId, lines };
}

function bottomLine(lines: SketchLine[]): SketchLine {
  const sketchId = useSketchStore.getState().sketchId;
  const sketch = sketchById(useDocumentStore.getState().document, sketchId!)!;
  const found = lines
    .map((line) => sketch.lines.find((item) => item.id === line.id) ?? line)
    .find((line) => {
      const uv = ends(line);
      return Math.abs(uv.start[1]) < 1e-4 && Math.abs(uv.end[1]) < 1e-4;
    });
  if (!found) throw new Error('bottom line missing');
  return found;
}

describe('dimensions on trimmed sketch lines', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  it('keeps a plain line dimension on the full length', () => {
    const { sketchId, lines } = rectangle();
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const bottom = bottomLine(lines);
    const before = lines.map((line) => ends(line));
    const expr = measureDimensionDefaultExpr('distance', [bottom.id], sketch);
    expect(lengthMm(expr, parameterContext(useDocumentStore.getState().document))).toBeCloseTo(40, 2);

    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'distance', refs: [bottom.id], expr, driving: true },
    });
    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    after.lines.forEach((line, index) => {
      const uv = ends(line);
      expect(uv.start[0]).toBeCloseTo(before[index].start[0], 2);
      expect(uv.start[1]).toBeCloseTo(before[index].start[1], 2);
      expect(uv.end[0]).toBeCloseTo(before[index].end[0], 2);
      expect(uv.end[1]).toBeCloseTo(before[index].end[1], 2);
    });
  });

  it('places a fillet dimension on the trimmed line and leaves the sketch where it was', () => {
    const { sketchId, lines } = rectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        corners: lines.map((line, index) => ({
          line1Id: line.id,
          line2Id: lines[(index + 1) % lines.length].id,
        })),
        radius: 5,
      },
    });
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const bottom = before.lines.find((line) => line.id === bottomLine(lines).id)!;
    const trimmed = lengthOf(bottom);
    expect(trimmed).toBeCloseTo(30, 2);
    const expr = measureDimensionDefaultExpr('distance', [bottom.id], before);
    expect(lengthMm(expr, parameterContext(useDocumentStore.getState().document))).toBeCloseTo(trimmed, 2);

    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'distance', refs: [bottom.id], expr, driving: true, trimmedLine: true },
    });
    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(lengthOf(after.lines.find((line) => line.id === bottom.id)!)).toBeCloseTo(trimmed, 2);
    for (const line of before.lines) {
      const next = after.lines.find((item) => item.id === line.id);
      if (!next) throw new Error('line disappeared');
      const was = ends(line);
      const now = ends(next);
      expect(now.start[0]).toBeCloseTo(was.start[0], 2);
      expect(now.start[1]).toBeCloseTo(was.start[1], 2);
      expect(now.end[0]).toBeCloseTo(was.end[0], 2);
      expect(now.end[1]).toBeCloseTo(was.end[1], 2);
    }
    const dim = Object.values(after.dimensions).find((item) => item.refs[0] === bottom.id);
    expect(lengthMm(dim!.expr, parameterContext(useDocumentStore.getState().document))).toBeCloseTo(trimmed, 2);
  });

  it('places an equal chamfer dimension on the trimmed line and leaves the sketch where it was', () => {
    const { sketchId, lines } = rectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: lines.map((line, index) => ({
          line1Id: line.id,
          line2Id: lines[(index + 1) % lines.length].id,
        })),
        mode: 'equal',
        distance1: 4,
      },
    });
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const bottom = before.lines.find((line) => line.id === bottomLine(lines).id)!;
    const trimmed = lengthOf(bottom);
    expect(trimmed).toBeCloseTo(32, 2);
    const expr = measureDimensionDefaultExpr('distance', [bottom.id], before);
    expect(lengthMm(expr, parameterContext(useDocumentStore.getState().document))).toBeCloseTo(trimmed, 2);

    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'distance', refs: [bottom.id], expr, driving: true, trimmedLine: true },
    });
    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    for (const line of before.lines) {
      const next = after.lines.find((item) => item.id === line.id);
      if (!next) throw new Error('line disappeared');
      const was = ends(line);
      const now = ends(next);
      expect(now.start[0]).toBeCloseTo(was.start[0], 2);
      expect(now.start[1]).toBeCloseTo(was.start[1], 2);
      expect(now.end[0]).toBeCloseTo(was.end[0], 2);
      expect(now.end[1]).toBeCloseTo(was.end[1], 2);
    }
  });

  it('places a two-distance chamfer dimension on the trimmed line and leaves the sketch where it was', () => {
    const { sketchId, lines } = rectangle();
    const bottom = bottomLine(lines);
    const right = lines.find((line) => line.id !== bottom.id && Math.abs(lineUv(line, parameterContext(useDocumentStore.getState().document)).start[0] - 40) < 1e-3)!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: bottom.id, line2Id: right.id }],
        mode: 'twoDistance',
        distance1: 3,
        distance2: 6,
      },
    });
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const trimmedLine = before.lines.find((line) => line.id === bottom.id)!;
    const trimmed = lengthOf(trimmedLine);
    expect(trimmed).toBeLessThan(39);
    const expr = measureDimensionDefaultExpr('distance', [trimmedLine.id], before);
    expect(lengthMm(expr, parameterContext(useDocumentStore.getState().document))).toBeCloseTo(trimmed, 2);

    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'distance', refs: [trimmedLine.id], expr, driving: true, trimmedLine: true },
    });
    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    for (const line of before.lines) {
      const next = after.lines.find((item) => item.id === line.id);
      if (!next) throw new Error('line disappeared');
      const was = ends(line);
      const now = ends(next);
      expect(now.start[0]).toBeCloseTo(was.start[0], 2);
      expect(now.start[1]).toBeCloseTo(was.start[1], 2);
      expect(now.end[0]).toBeCloseTo(was.end[0], 2);
      expect(now.end[1]).toBeCloseTo(was.end[1], 2);
    }
  });
});
