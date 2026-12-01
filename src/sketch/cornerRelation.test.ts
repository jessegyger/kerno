import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import '../core/commands/coreCommands';
import './chamferTool';
import './commands';
import './fillet2dTool';
import './patternCircTool';
import './patternRectTool';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { bindDraggedInput } from '../ui/dragInput';
import { syncMultiArrows } from '../viewport/loopFill';
import { previewActiveCornerTool } from './cornerToolShared';
import { previewChamferCorners } from './filletChamfer';
import { runToolPointer, type ToolGestureHost } from './gesture';
import { documentLoops } from './loops';
import { sketchById, type SketchLine, type SketchRecord } from './model';
import { previewFilletedPatternCopies } from './patternRelation';
import { ensureSketchSolver } from './solver';
import { useSketchStore } from './store';

function pointOf(sketch: SketchRecord, id: string): [number, number] | null {
  const solved = sketch.solved[id];
  if (solved && solved.length >= 2) return [solved[0], solved[1]];
  const ent = sketch.entities[id];
  if (ent?.kind === 'point') return [ent.x, ent.y];
  return null;
}

function lineLength(sketch: SketchRecord, line: SketchLine): number {
  const a = pointOf(sketch, line.p1 ?? `${line.id}_p1`);
  const b = pointOf(sketch, line.p2 ?? `${line.id}_p2`);
  if (!a || !b) return NaN;
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function arcRadius(sketch: SketchRecord, arcId: string): number {
  const solved = sketch.solved[arcId];
  if (solved && solved.length >= 3) return solved[2];
  return NaN;
}

function shareCorner(sketch: SketchRecord, a: SketchLine, b: SketchLine): boolean {
  const ends = (line: SketchLine) =>
    [pointOf(sketch, line.p1 ?? `${line.id}_p1`), pointOf(sketch, line.p2 ?? `${line.id}_p2`)].filter(
      (point): point is [number, number] => point !== null,
    );
  const left = ends(a);
  const right = ends(b);
  return left.some((p) => right.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.05));
}

function cornerPairs(sketch: SketchRecord, lines: SketchLine[]): [string, string][] {
  const pairs: [string, string][] = [];
  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      if (shareCorner(sketch, lines[i], lines[j])) pairs.push([lines[i].id, lines[j].id]);
    }
  }
  return pairs;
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

function patternCircle(sourceIds: string[]) {
  useSketchStore.getState().startPatternCirc();
  useSketchStore.getState().setPatternCircObjectIds(sourceIds);
  useSketchStore.getState().setPatternCircCenter([0, 0]);
  useSketchStore.getState().setPatternCircCount(4);
  useSketchStore.getState().setPatternCircType('full');
  expect(useSketchStore.getState().confirmPatternCirc()).toBe(true);
}

describe('editable sketch fillets and chamfers', () => {
  beforeAll(async () => {
    await ensureSketchSolver();
  });

  beforeEach(() => {
    useSketchStore.getState().finishSketch();
    useDocumentStore.getState().reset();
  });

  it('fillets a rectangular pattern original onto every linked copy, then edits, adds, removes, and deletes', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const pairs = cornerPairs(sharp, sharp.lines);
    expect(pairs.length).toBeGreaterThanOrEqual(2);
    const [first, second] = pairs;
    const sharpLengths = new Map(sharp.lines.map((line) => [line.id, lineLength(sharp, line)]));
    patternRectangle(sourceIds);

    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: { sketch: sketchId, corners: [{ line1Id: first[0], line2Id: first[1] }], radius: 3 },
    });

    let sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.cornerRelations![0];
    expect(relation.kind).toBe('fillet');
    expect(relation.radius).toBeCloseTo(3, 4);
    const arcs = sketch.arcs.filter((arc) => arc.id.startsWith(`ccopy_${relation.id}::`));
    expect(arcs).toHaveLength(3);
    expect(arcs.filter((arc) => arc.id.includes('pcopy_'))).toHaveLength(2);
    for (const arc of arcs) expect(arcRadius(sketch, arc.id)).toBeCloseTo(3, 2);
    expect(Object.values(sketch.constraints).filter((item) => item.kind === 'equal')).toHaveLength(0);

    const ctx = parameterContext(useDocumentStore.getState().document);
    const pattern = sketch.patterns![0];
    const live = previewFilletedPatternCopies(sketch, { ...pattern, spacing1: 80 }, ctx);
    expect(live?.edited.arcs).toHaveLength(2);
    const parked = live!.edited.arcs.map((arc) => arc.start[0]).sort((a, b) => a - b);
    const parkedNow = arcs
      .filter((arc) => arc.id.includes('pcopy_'))
      .map((arc) => arc.start[0])
      .sort((a, b) => a - b);
    expect(parked[0] - parkedNow[0]).toBeGreaterThan(20);

    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        cornerId: relation.id,
        corners: relation.corners,
        radius: 5,
      },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const resized = sketch.arcs.filter((arc) => arc.id.startsWith(`ccopy_${relation.id}::`));
    expect(resized).toHaveLength(3);
    for (const arc of resized) expect(arcRadius(sketch, arc.id)).toBeCloseTo(5, 2);

    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        cornerId: relation.id,
        corners: [
          { line1Id: first[0], line2Id: first[1] },
          { line1Id: second[0], line2Id: second[1] },
        ],
        radius: 5,
      },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.cornerRelations![0].corners).toHaveLength(2);
    expect(sketch.arcs.filter((arc) => arc.id.startsWith(`ccopy_${relation.id}::`))).toHaveLength(6);

    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        cornerId: relation.id,
        corners: [{ line1Id: first[0], line2Id: first[1] }],
        radius: 5,
      },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.arcs.filter((arc) => arc.id.startsWith(`ccopy_${relation.id}::`))).toHaveLength(3);

    useDocumentStore.getState().dispatch({
      type: 'sketch.deleteCorner',
      version: 1,
      params: { sketch: sketchId, cornerId: relation.id },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.cornerRelations ?? []).toHaveLength(0);
    expect(sketch.arcs).toHaveLength(0);
    for (const line of sketch.lines.filter((item) => sourceIds.includes(item.id))) {
      expect(lineLength(sketch, line)).toBeCloseTo(sharpLengths.get(line.id)!, 2);
    }
    expect(documentLoops(useDocumentStore.getState().document).length).toBeGreaterThan(0);
  });

  it('fillets a circular pattern original onto every linked copy', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [corner] = cornerPairs(sharp, sharp.lines);
    patternCircle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: { sketch: sketchId, corners: [{ line1Id: corner[0], line2Id: corner[1] }], radius: 2 },
    });
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.cornerRelations![0];
    const arcs = sketch.arcs.filter((arc) => arc.id.startsWith(`ccopy_${relation.id}::`));
    expect(arcs).toHaveLength(4);
    expect(arcs.filter((arc) => arc.id.includes('pcopy_'))).toHaveLength(3);
    for (const arc of arcs) expect(arcRadius(sketch, arc.id)).toBeCloseTo(2, 2);
  });

  it('breaks one pattern-copy fillet arc and keeps the others linked', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [corner] = cornerPairs(sharp, sharp.lines);
    patternRectangle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: { sketch: sketchId, corners: [{ line1Id: corner[0], line2Id: corner[1] }], radius: 3 },
    });
    let sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.cornerRelations![0];
    const copyArc = sketch.arcs.find((arc) => arc.id.startsWith(`ccopy_${relation.id}::`) && arc.id.includes('pcopy_'))!;
    useDocumentStore.getState().dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: sketchId, kind: 'radius', refs: [copyArc.id], expr: '3 mm', driving: true },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.cornerRelations![0].brokenIds ?? []).toContain(copyArc.id);

    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: {
        sketch: sketchId,
        cornerId: relation.id,
        corners: relation.corners,
        radius: 6,
      },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const prefix = `ccopy_${relation.id}::`;
    expect(sketch.arcs.some((arc) => arc.id === copyArc.id)).toBe(true);
    expect(arcRadius(sketch, copyArc.id)).toBeCloseTo(3, 1);
    const linked = sketch.arcs.filter((arc) => arc.id.startsWith(prefix) && arc.id !== copyArc.id);
    expect(linked.length).toBeGreaterThanOrEqual(2);
    for (const arc of linked) expect(arcRadius(sketch, arc.id)).toBeCloseTo(6, 2);
  });

  it('chamfers a rectangular pattern original onto every linked copy, then edits, adds, removes, and deletes', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const pairs = cornerPairs(sharp, sharp.lines);
    const [first, second] = pairs;
    const sharpLengths = new Map(sharp.lines.map((line) => [line.id, lineLength(sharp, line)]));
    patternRectangle(sourceIds);

    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: first[0], line2Id: first[1] }],
        mode: 'equal',
        distance1: 4,
      },
    });
    let sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.cornerRelations![0];
    expect(relation.kind).toBe('chamfer');
    expect(relation.distance1).toBeCloseTo(4, 4);
    const bevels = () =>
      sketch.lines.filter((line) => line.id.startsWith(`ccopy_${relation.id}::`) && !line.construction);
    expect(bevels()).toHaveLength(3);
    expect(bevels().filter((line) => line.id.includes('pcopy_'))).toHaveLength(2);
    expect(sketch.lines.filter((line) => line.construction)).toHaveLength(0);

    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        cornerId: relation.id,
        corners: relation.corners,
        mode: 'equal',
        distance1: 6,
      },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const edited = sketch.lines.filter((line) => line.id.startsWith(`ccopy_${relation.id}::`));
    expect(edited).toHaveLength(3);
    for (const line of edited) expect(lineLength(sketch, line)).toBeCloseTo(Math.hypot(6, 6), 2);

    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        cornerId: relation.id,
        corners: [
          { line1Id: first[0], line2Id: first[1] },
          { line1Id: second[0], line2Id: second[1] },
        ],
        mode: 'equal',
        distance1: 6,
      },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.lines.filter((line) => line.id.startsWith(`ccopy_${relation.id}::`))).toHaveLength(6);

    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        cornerId: relation.id,
        corners: [{ line1Id: first[0], line2Id: first[1] }],
        mode: 'equal',
        distance1: 6,
      },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.lines.filter((line) => line.id.startsWith(`ccopy_${relation.id}::`))).toHaveLength(3);

    useDocumentStore.getState().dispatch({
      type: 'sketch.deleteCorner',
      version: 1,
      params: { sketch: sketchId, cornerId: relation.id },
    });
    sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.cornerRelations ?? []).toHaveLength(0);
    expect(sketch.lines.filter((line) => line.id.startsWith('ccopy_'))).toHaveLength(0);
    for (const line of sketch.lines.filter((item) => sourceIds.includes(item.id))) {
      expect(lineLength(sketch, line)).toBeCloseTo(sharpLengths.get(line.id)!, 2);
    }
  });

  it('chamfers a circular pattern original onto every linked copy', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [corner] = cornerPairs(sharp, sharp.lines);
    patternCircle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: corner[0], line2Id: corner[1] }],
        mode: 'twoDistance',
        distance1: 3,
        distance2: 5,
      },
    });
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = sketch.cornerRelations![0];
    const bevels = sketch.lines.filter((line) => line.id.startsWith(`ccopy_${relation.id}::`));
    expect(bevels).toHaveLength(4);
    expect(bevels.filter((line) => line.id.includes('pcopy_'))).toHaveLength(3);
    for (const line of bevels) expect(lineLength(sketch, line)).toBeCloseTo(Math.hypot(3, 5), 2);
  });

  it('shows the chamfer swap icon while editing, and swapping writes the flipped corner', () => {
    const { sketchId } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [corner] = cornerPairs(sharp, sharp.lines);
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: corner[0], line2Id: corner[1] }],
        mode: 'twoDistance',
        distance1: 3,
        distance2: 5,
      },
    });
    const eaten = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = eaten.cornerRelations![0];
    const ctx = parameterContext(useDocumentStore.getState().document);
    const raw = previewChamferCorners(eaten, relation.corners.map((item) => ({ ...item })), 'twoDistance', 3, 5, ctx);
    expect(raw.cornerBadges ?? []).toHaveLength(0);

    expect(useSketchStore.getState().editCorner(sketchId, relation.id)).toBe(true);
    const picks = useSketchStore.getState().cornerPicks;
    const preview = previewActiveCornerTool(eaten, relation.id, 'chamfer', picks, 0, 'twoDistance', 3, 5, ctx);
    expect(preview.error).toBeUndefined();
    expect(preview.cornerBadges?.length).toBeGreaterThanOrEqual(1);
    expect(preview.arrows.length).toBeGreaterThanOrEqual(1);
    expect(preview.arrows.some((arrow) => Math.abs(arrow.travel - 3) < 0.25 || Math.abs(arrow.travel - 5) < 0.25)).toBe(true);

    const beforeSwap = Boolean(picks[0].swapped);
    useSketchStore.getState().toggleCornerSwap(0);
    expect(Boolean(useSketchStore.getState().cornerPicks[0].swapped)).toBe(!beforeSwap);
    expect(useSketchStore.getState().confirmChamfer()).toBe(true);

    const stored = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(stored.cornerRelations).toHaveLength(1);
    expect(Boolean(stored.cornerRelations![0].corners[0].swapped)).toBe(!beforeSwap);
    useDocumentStore.getState().undo();
    const undone = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(Boolean(undone.cornerRelations![0].corners[0].swapped)).toBe(beforeSwap);
  });

  it('leaves a baked fillet with no recipe as it is', () => {
    const { sketchId } = drawRectangle();
    useDocumentStore.getState().dispatch({
      type: 'sketch.addArc',
      version: 1,
      params: { sketch: sketchId, id: 'baked_arc', plane: 'xy', start: [0, 0], end: [4, 0], mid: [2, 2] },
    });
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(sketch.arcs.map((arc) => arc.id)).toContain('baked_arc');
    expect(sketch.cornerRelations ?? []).toHaveLength(0);
  });

  it('cancel after reopening a fillet writes nothing', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [corner] = cornerPairs(sharp, sharp.lines);
    patternRectangle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: { sketch: sketchId, corners: [{ line1Id: corner[0], line2Id: corner[1] }], radius: 3 },
    });
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = before.cornerRelations![0];
    expect(useSketchStore.getState().editCorner(sketchId, relation.id)).toBe(true);
    useSketchStore.getState().setSketchFilletRadius('9', 'type');
    useSketchStore.getState().cancel();
    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(after.cornerRelations![0].radius).toBeCloseTo(3, 4);
    expect(after.arcs).toHaveLength(before.arcs.length);
    expect(useSketchStore.getState().editingCornerId).toBeNull();
  });

  function arrowHost(
    arrows: ReturnType<typeof syncMultiArrows>,
    camera: THREE.Camera,
  ): (rayOrigin: [number, number]) => ToolGestureHost {
    return (rayOrigin) => ({
      raycaster: new THREE.Raycaster(new THREE.Vector3(rayOrigin[0], rayOrigin[1], 50), new THREE.Vector3(0, 0, -1)),
      camera,
      pickHeight: 600,
      viewWidth: 800,
      viewHeight: 600,
      arrows: [],
      sketchEditArrows: arrows,
      markArrow: () => {},
      setCursor: () => {},
      cursor: () => 'default',
      loops: [],
      selectedLoopKeys: [],
      solids: [],
      solidGroup: new THREE.Group(),
      rememberFace: () => {},
      sketchCurveAt: () => null,
      sketchNodeAt: () => null,
    });
  }

  it('reopens a fillet on a pattern original and the radius arrow changes every copy', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [corner] = cornerPairs(sharp, sharp.lines);
    patternRectangle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.fillet',
      version: 1,
      params: { sketch: sketchId, corners: [{ line1Id: corner[0], line2Id: corner[1] }], radius: 3 },
    });
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = before.cornerRelations![0];
    expect(useSketchStore.getState().editCorner(sketchId, relation.id)).toBe(true);
    expect(useSketchStore.getState().sketchFilletRadius).toBe('3');

    const ctx = parameterContext(useDocumentStore.getState().document);
    const preview = previewActiveCornerTool(
      before,
      relation.id,
      'sketchFillet',
      relation.corners,
      3,
      'equal',
      0,
      0,
      ctx,
    );
    expect(preview.valid).toBe(true);
    expect(preview.error).toBeUndefined();
    expect(preview.arrows).toHaveLength(1);
    expect(preview.arrows[0].travel).toBeCloseTo(3, 2);
    expect(Object.keys(preview.trimmedLines).some((id) => id.includes('pcopy_'))).toBe(true);

    const camera = new THREE.OrthographicCamera(-80, 80, 80, -80, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    let focused = false;
    const unbind = bindDraggedInput('sketch-fillet-radius', () => ({
      focus: () => {
        focused = true;
      },
      select: () => {},
    }));
    const frame = preview.arrows[0];
    const arrows = syncMultiArrows(new THREE.Group(), [
      {
        id: frame.id,
        origin: new THREE.Vector3(frame.origin[0], frame.origin[1], 0),
        direction: new THREE.Vector3(frame.axis[0], frame.axis[1], 0).normalize(),
        normal: new THREE.Vector3(0, 0, 1),
        travel: frame.travel,
        convex: true,
      },
    ]);
    const host = arrowHost(arrows, camera);
    const ptr = { clientX: 400, clientY: 300, shiftKey: false, ctrlKey: false, metaKey: false };
    const mid = arrows[0].a.clone().lerp(arrows[0].b, 0.5);
    expect(runToolPointer('pointerDown', ptr, host([mid.x, mid.y]))).toBe(true);
    expect(focused).toBe(true);
    const further = mid.clone().add(arrows[0].direction.clone().multiplyScalar(4));
    expect(runToolPointer('pointerMove', ptr, host([further.x, further.y]))).toBe(true);
    const dragged = Number(useSketchStore.getState().sketchFilletRadius);
    expect(dragged).toBeGreaterThan(4);
    runToolPointer('pointerUp', ptr, host([further.x, further.y]));
    unbind();

    const live = previewActiveCornerTool(
      before,
      relation.id,
      'sketchFillet',
      useSketchStore.getState().cornerPicks,
      dragged,
      'equal',
      0,
      0,
      ctx,
    );
    expect(live.valid).toBe(true);
    expect(live.arrows[0].travel).toBeCloseTo(dragged, 1);
    expect(Object.keys(live.trimmedLines).some((id) => id.includes('pcopy_'))).toBe(true);

    expect(useSketchStore.getState().confirmSketchFillet()).toBe(true);
    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(after.cornerRelations).toHaveLength(1);
    expect(after.cornerRelations![0].id).toBe(relation.id);
    expect(after.cornerRelations![0].radius).toBeCloseTo(dragged, 1);
    const arcs = after.arcs.filter((arc) => arc.id.startsWith(`ccopy_${relation.id}::`));
    expect(arcs).toHaveLength(3);
    for (const arc of arcs) expect(arcRadius(after, arc.id)).toBeCloseTo(dragged, 1);

    useDocumentStore.getState().undo();
    const undone = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(undone.cornerRelations![0].radius).toBeCloseTo(3, 2);
  });

  it('shows a chamfer distance arrow and dragging it changes the copies', () => {
    const { sketchId, sourceIds } = drawRectangle();
    const sharp = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [corner] = cornerPairs(sharp, sharp.lines);
    patternRectangle(sourceIds);
    useDocumentStore.getState().dispatch({
      type: 'sketch.chamfer',
      version: 1,
      params: {
        sketch: sketchId,
        corners: [{ line1Id: corner[0], line2Id: corner[1] }],
        mode: 'equal',
        distance1: 4,
      },
    });
    const before = sketchById(useDocumentStore.getState().document, sketchId)!;
    const relation = before.cornerRelations![0];
    expect(useSketchStore.getState().editCorner(sketchId, relation.id)).toBe(true);
    expect(useSketchStore.getState().chamferDist1).toBe('4');

    const ctx = parameterContext(useDocumentStore.getState().document);
    const preview = previewActiveCornerTool(
      before,
      relation.id,
      'chamfer',
      relation.corners,
      0,
      'equal',
      4,
      4,
      ctx,
    );
    expect(preview.valid).toBe(true);
    expect(preview.error).toBeUndefined();
    expect(preview.arrows).toHaveLength(1);
    expect(preview.arrows[0].travel).toBeCloseTo(4, 2);

    const camera = new THREE.OrthographicCamera(-80, 80, 80, -80, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    let focused = false;
    const unbind = bindDraggedInput('sketch-chamfer-d1', () => ({
      focus: () => {
        focused = true;
      },
      select: () => {},
    }));
    const frame = preview.arrows[0];
    const arrows = syncMultiArrows(new THREE.Group(), [
      {
        id: frame.id,
        origin: new THREE.Vector3(frame.origin[0], frame.origin[1], 0),
        direction: new THREE.Vector3(frame.axis[0], frame.axis[1], 0).normalize(),
        normal: new THREE.Vector3(0, 0, 1),
        travel: frame.travel,
        convex: true,
      },
    ]);
    const host = arrowHost(arrows, camera);
    const ptr = { clientX: 400, clientY: 300, shiftKey: false, ctrlKey: false, metaKey: false };
    const mid = arrows[0].a.clone().lerp(arrows[0].b, 0.5);
    expect(runToolPointer('pointerDown', ptr, host([mid.x, mid.y]))).toBe(true);
    expect(focused).toBe(true);
    const further = mid.clone().add(arrows[0].direction.clone().multiplyScalar(3));
    expect(runToolPointer('pointerMove', ptr, host([further.x, further.y]))).toBe(true);
    const dragged = Number(useSketchStore.getState().chamferDist1);
    expect(dragged).toBeGreaterThan(5);
    runToolPointer('pointerUp', ptr, host([further.x, further.y]));
    unbind();

    expect(useSketchStore.getState().confirmChamfer()).toBe(true);
    const after = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(after.cornerRelations![0].distance1).toBeCloseTo(dragged, 1);
    const bevels = after.lines.filter((line) => line.id.startsWith(`ccopy_${relation.id}::`));
    expect(bevels).toHaveLength(3);
    for (const line of bevels) expect(lineLength(after, line)).toBeCloseTo(Math.hypot(dragged, dragged), 1);

    useDocumentStore.getState().undo();
    const undone = sketchById(useDocumentStore.getState().document, sketchId)!;
    expect(undone.cornerRelations![0].distance1).toBeCloseTo(4, 2);
  });

  it('shows a radius arrow while creating a fillet', () => {
    const { sketchId } = drawRectangle();
    const sketch = sketchById(useDocumentStore.getState().document, sketchId)!;
    const [corner] = cornerPairs(sketch, sketch.lines);
    useSketchStore.getState().startSketchFillet();
    useSketchStore.getState().clickCornerLine(corner[0]);
    useSketchStore.getState().clickCornerLine(corner[1]);
    const ctx = parameterContext(useDocumentStore.getState().document);
    const preview = previewActiveCornerTool(
      sketch,
      null,
      'sketchFillet',
      useSketchStore.getState().cornerPicks,
      2,
      'equal',
      0,
      0,
      ctx,
    );
    expect(preview.valid).toBe(true);
    expect(preview.arrows).toHaveLength(1);
    expect(preview.arrows[0].travel).toBeCloseTo(2, 2);
    expect(preview.arrows[0].scale).toBe(1);
  });
});
