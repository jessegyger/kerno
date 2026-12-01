import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import '../core/commands/coreCommands';
import './commands';
import { useDocumentStore } from '../core/commands/store';
import { sketchById, type SketchLine, type SketchRecord } from './model';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';

function pointOf(sketch: SketchRecord, id: string): [number, number] {
  const solved = sketch.solved[id];
  if (!solved || solved.length < 2) throw new Error(`missing point ${id}`);
  return [solved[0], solved[1]];
}

function ends(sketch: SketchRecord, line: SketchLine): [[number, number], [number, number]] {
  return [pointOf(sketch, line.p1 ?? `${line.id}_p1`), pointOf(sketch, line.p2 ?? `${line.id}_p2`)];
}

function lineNearX(sketch: SketchRecord, x: number): SketchLine {
  const line = sketch.lines.find((item) => {
    const [a, b] = ends(sketch, item);
    return Math.abs(a[0] - x) < 1 && Math.abs(b[0] - x) < 1;
  });
  if (!line) throw new Error(`no vertical line near x=${x}`);
  return line;
}

function rectangle(): { sketchId: string; lines: SketchLine[] } {
  useSketchStore.getState().startRectangle();
  useSketchStore.getState().pickPlane('xy');
  useSketchStore.getState().addPoint([0, 0, 0]);
  useSketchStore.getState().addPoint([40, 20, 0]);
  const sketchId = useSketchStore.getState().sketchId!;
  const lines = sketchById(useDocumentStore.getState().document, sketchId)!.lines;
  useSketchStore.getState().cancel();
  return { sketchId, lines };
}

function cornerPairs(lines: SketchLine[]): { line1Id: string; line2Id: string }[] {
  const pairs = [];
  for (let i = 0; i < lines.length; i += 1) {
    pairs.push({ line1Id: lines[i].id, line2Id: lines[(i + 1) % lines.length].id });
  }
  return pairs;
}

/** Drag the right edge through several samples. It must follow, and the left edge must stay put. */
function dragRightEdge(sketchId: string) {
  const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
  const right = lineNearX(sketch, 40);
  const left = lineNearX(sketch, 0);
  const [rightA, rightB] = ends(sketch, right);
  const [leftA, leftB] = ends(sketch, left);
  expect(useSketchStore.getState().startDragEntity(sketchId, right.id, [40, 10])).toBe(true);

  const samples: { x: number; leftX: number; ay: number; by: number }[] = [];
  for (let i = 1; i <= 8; i += 1) {
    const x = 40 + i * 0.6;
    useSketchStore.getState().updateDragEntity([x, 10 + (i % 2) * 0.2]);
    expect(useSketchStore.getState().dragSession).toBeTruthy();
    const live = sketchById(useDocumentStore.getState().document, sketchId)!;
    const liveRight = live.lines.find((line) => line.id === right.id)!;
    const liveLeft = lineNearX(live, 0);
    const [a, b] = ends(live, liveRight);
    const [la, lb] = ends(live, liveLeft);
    samples.push({ x: (a[0] + b[0]) / 2, leftX: (la[0] + lb[0]) / 2, ay: a[1], by: b[1] });
    expect(Math.abs(a[1] - rightA[1])).toBeLessThan(0.2);
    expect(Math.abs(b[1] - rightB[1])).toBeLessThan(0.2);
    expect(Math.abs(la[0] - leftA[0])).toBeLessThan(0.2);
    expect(Math.abs(lb[0] - leftB[0])).toBeLessThan(0.2);
    expect(Math.abs(la[1] - leftA[1])).toBeLessThan(0.2);
    expect(Math.abs(lb[1] - leftB[1])).toBeLessThan(0.2);
  }
  for (let i = 1; i < samples.length; i += 1) {
    expect(samples[i].x).toBeGreaterThan(samples[i - 1].x + 0.3);
  }
  const last = samples[samples.length - 1];
  useSketchStore.getState().commitDragEntity();
  const committed = sketchById(useDocumentStore.getState().document, sketchId)!;
  const committedRight = committed.lines.find((line) => line.id === right.id)!;
  const [a, b] = ends(committed, committedRight);
  expect((a[0] + b[0]) / 2).toBeCloseTo(last.x, 1);
  expect(Math.abs(a[1] - rightA[1])).toBeLessThan(0.2);
  expect(Math.abs(b[1] - rightB[1])).toBeLessThan(0.2);
  const committedLeft = lineNearX(committed, 0);
  const [la, lb] = ends(committed, committedLeft);
  expect(la[0]).toBeCloseTo(leftA[0], 1);
  expect(lb[0]).toBeCloseTo(leftB[0], 1);
}

describe('fillet and chamfer drags', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
  });

  it('drags a rectangle edge through a two-distance chamfer without jumping', () => {
    const { sketchId, lines } = rectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: cornerPairs(lines),
        mode: 'twoDistance',
        distance1: 3,
        distance2: 5,
      },
    });
    dragRightEdge(sketchId);
  });

  it('drags a rectangle edge through an equal chamfer without the edge bouncing', () => {
    const { sketchId, lines } = rectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: cornerPairs(lines),
        mode: 'equal',
        distance1: 4,
      },
    });
    dragRightEdge(sketchId);
  });

  it('drags a rectangle edge through fillets without the edge bouncing', () => {
    const { sketchId, lines } = rectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: { sketch: sketchId, corners: cornerPairs(lines), radius: 3 },
    });
    dragRightEdge(sketchId);
  });

  it('drags a node for the whole gesture when one corner is filleted', () => {
    const { sketchId } = rectangle();
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const bottom = sketch.lines.find((line) => {
      const [a, b] = ends(sketch, line);
      return Math.abs(a[1]) < 0.2 && Math.abs(b[1]) < 0.2;
    })!;
    const [bottomA, bottomB] = ends(sketch, bottom);
    const right = sketch.lines.find((line) => {
      if (line.id === bottom.id) return false;
      const [a, b] = ends(sketch, line);
      return [bottomA, bottomB].some((p) => [a, b].some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.05));
    })!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: bottom.id, line2Id: right.id }],
        radius: 3,
      },
    });
    const filleted = sketchById(useDocumentStore.getState().document, sketchId)!;
    const nodeLine = filleted.lines.find((line) => line.id === bottom.id)!;
    const p1 = nodeLine.p1 ?? `${nodeLine.id}_p1`;
    const p2 = nodeLine.p2 ?? `${nodeLine.id}_p2`;
    const startId = pointOf(filleted, p1)[0] <= pointOf(filleted, p2)[0] ? p1 : p2;
    const start = pointOf(filleted, startId);
    const top = lineNearX(filleted, 40);
    const topStart = ends(filleted, top);
    expect(useSketchStore.getState().startDragEntity(sketchId, startId, start)).toBe(true);
    const xs: number[] = [];
    for (const step of [2, 4, 6, 8]) {
      useSketchStore.getState().updateDragEntity([start[0] + step, start[1] + step * 0.5]);
      expect(useSketchStore.getState().dragSession?.hasMoved).toBe(true);
      const live = sketchById(useDocumentStore.getState().document, sketchId)!;
      const now = pointOf(live, startId);
      xs.push(now[0]);
      const liveTop = live.lines.find((line) => line.id === top.id)!;
      const [ta, tb] = ends(live, liveTop);
      expect(ta[0]).toBeCloseTo(topStart[0][0], 1);
      expect(tb[0]).toBeCloseTo(topStart[1][0], 1);
    }
    for (let i = 1; i < xs.length; i += 1) expect(xs[i]).toBeGreaterThan(xs[i - 1] + 1);
    useSketchStore.getState().commitDragEntity();
    const committed = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(pointOf(committed, startId)[0]).toBeCloseTo(xs[xs.length - 1], 1);
    expect(useSketchStore.getState().dragSession).toBeNull();
  });
});
