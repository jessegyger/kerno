import { beforeEach, describe, expect, it } from 'vitest';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { useSelectionStore } from '../session/selection';
import './commands';
import { fitArc } from './arc';
import { documentLoops, pointInPolygon } from './loops';
import { lineUv, sketchById, type SketchRecord } from './model';
import {
  offsetConstraintId,
  offsetConstraintMarks,
  offsetCurveId,
  pickOffsetConstraintPoint,
  sketchForOffsetEdit,
} from './offsetRelation';
import { useSketchStore, wouldDimensionOverconstrain } from './store';

function dispatch(cmd: Parameters<ReturnType<typeof useDocumentStore.getState>['dispatch']>[0]) {
  useDocumentStore.getState().dispatch(cmd);
}

function makeRectSketch(id = 'sk_1', w = 20, h = 10): SketchRecord {
  dispatch({ type: 'sketch.create', version: 1, params: { id, plane: 'xy' } });
  const lines = [
    { id: 'l1', start: [0, 0], length: `${w} mm`, angle: '0 deg' },
    { id: 'l2', start: [w, 0], length: `${h} mm`, angle: '90 deg' },
    { id: 'l3', start: [w, h], length: `${w} mm`, angle: '180 deg' },
    { id: 'l4', start: [0, h], length: `${h} mm`, angle: '270 deg' },
  ];
  for (const line of lines) {
    dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: id, plane: 'xy', ...line } });
  }
  return sketchById(useDocumentStore.getState().document, id)!;
}

function sketch(id = 'sk_1'): SketchRecord {
  return sketchById(useDocumentStore.getState().document, id)!;
}

function params(id = 'sk_1') {
  const feature = useDocumentStore.getState().document.features.find((item) => item.id === id)!;
  return feature.params as unknown as {
    lines: { id: string }[];
    arcs?: { id: string; start: [number, number]; mid: [number, number]; end: [number, number] }[];
    circles?: { id: string; center: [number, number]; radius: { expr: string } }[];
    dimensions: Record<string, { id: string; refs: string[]; offset?: boolean }>;
    offsets?: { id: string; mode: string; sourceIds: string[]; dimensionId: string; dimension2Id?: string }[];
  };
}

/** Radius of a generated arc, read straight off its three points. */
function arcRadius(arcId: string): number {
  const arc = (params().arcs ?? []).find((item) => item.id === arcId);
  if (!arc) throw new Error(`no arc ${arcId}`);
  const fitted = fitArc(arc.start, arc.mid, arc.end);
  if (!fitted) throw new Error(`arc ${arcId} is degenerate`);
  return fitted.radius;
}

function circleRadius(circleId: string): number {
  const circle = (params().circles ?? []).find((item) => item.id === circleId);
  if (!circle) throw new Error(`no circle ${circleId}`);
  return lengthMm(circle.radius as never, parameterContext(useDocumentStore.getState().document));
}

function offsetCurves(
  ids: string[],
  mode: 'oneSide' | 'symmetric' | 'twoSides',
  distance: number,
  distance2?: number,
) {
  dispatch({
    type: 'sketch.offset',
    version: 1,
    params: {
      sketch: 'sk_1',
      target: { kind: 'curves', ids },
      mode,
      distance,
      ...(distance2 != null ? { distance2 } : {}),
    },
  });
}

function offset(mode: 'oneSide' | 'symmetric' | 'twoSides', distance: number, distance2?: number) {
  offsetCurves(['l1', 'l2', 'l3', 'l4'], mode, distance, distance2);
}

/** Perpendicular gap between a source line and its generated offset line. */
function gap(sourceId: string, curveId: string): number {
  const ctx = parameterContext(useDocumentStore.getState().document);
  const source = lineUv(sketch().lines.find((line) => line.id === sourceId)!, ctx);
  const generated = lineUv(sketch().lines.find((line) => line.id === curveId)!, ctx);
  const dx = source.end[0] - source.start[0];
  const dy = source.end[1] - source.start[1];
  const length = Math.hypot(dx, dy) || 1;
  return (
    (generated.start[0] - source.start[0]) * (-dy / length) +
    (generated.start[1] - source.start[1]) * (dx / length)
  );
}

function editDimension(dimensionId: string, refs: string[], expr: string) {
  dispatch({
    type: 'sketch.addDimension',
    version: 1,
    params: { sketch: 'sk_1', id: dimensionId, kind: 'distance', refs, expr },
  });
}

/** The generated curve id for a source on whichever side it landed. */
function curveId(relationId: string, sourceId: string): string {
  const lines = params().lines.map((line) => line.id);
  for (const side of [1, 2] as const) {
    const id = offsetCurveId(relationId, sourceId, side);
    if (lines.includes(id)) return id;
  }
  throw new Error(`no offset curve for ${sourceId}`);
}

describe('offset relations', () => {
  beforeEach(() => {
    useDocumentStore.getState().reset();
  });

  it('keeps one line offset driven by a single editable dimension', () => {
    makeRectSketch();
    offset('oneSide', 5);

    const first = params();
    expect(first.offsets).toHaveLength(1);
    const relation = first.offsets![0];
    expect(relation.mode).toBe('oneSide');
    // One generated curve per source, with an id derived from the source.
    expect(first.lines.filter((line) => line.id.startsWith(`ofl_${relation.id}_`))).toHaveLength(4);
    const generatedId = offsetCurveId(relation.id, 'l1', 1) === first.lines[1].id
      ? offsetCurveId(relation.id, 'l1', 1)
      : offsetCurveId(relation.id, 'l1', 2);
    expect(Math.abs(gap('l1', generatedId))).toBeCloseTo(5, 3);

    // Exactly one dimension, and the solver must not treat it as a constraint.
    const dimensions = Object.values(first.dimensions);
    expect(dimensions).toHaveLength(1);
    expect(dimensions[0].offset).toBe(true);
    expect(first.dimensions[relation.dimensionId]).toBeDefined();
    expect(first.dimensions[relation.dimensionId].refs).toEqual([expect.any(String), generatedId]);

    // Editing the dimension rebuilds the offset; ids stay put.
    editDimension(relation.dimensionId, first.dimensions[relation.dimensionId].refs, '9 mm');
    expect(Math.abs(gap('l1', generatedId))).toBeCloseTo(9, 3);
    expect(params().lines.filter((line) => line.id === generatedId)).toHaveLength(1);
    expect(params().offsets).toHaveLength(1);
  });

  it('drives two-sides with two dimensions, independently', () => {
    makeRectSketch();
    offset('twoSides', 4, 2);

    const first = params();
    const relation = first.offsets![0];
    expect(relation.mode).toBe('twoSides');
    expect(relation.dimension2Id).toBeDefined();
    const dim1 = first.dimensions[relation.dimensionId];
    const dim2 = first.dimensions[relation.dimension2Id!];
    const source1 = dim1.refs[0];
    const source2 = dim2.refs[0];
    const curve1 = dim1.refs[1];
    const curve2 = dim2.refs[1];
    expect(first.lines.map((line) => line.id)).toContain(curve1);
    expect(first.lines.map((line) => line.id)).toContain(curve2);
    expect(Math.abs(gap(source1, curve1))).toBeCloseTo(4, 3);
    expect(Math.abs(gap(source2, curve2))).toBeCloseTo(2, 3);
    expect(Object.values(first.dimensions)).toHaveLength(2);

    editDimension(relation.dimension2Id!, dim2.refs, '3 mm');
    expect(Math.abs(gap(source2, curve2))).toBeCloseTo(3, 3);
    // The other side is untouched.
    expect(Math.abs(gap(source1, curve1))).toBeCloseTo(4, 3);
  });

  it('drives symmetric with one dimension controlling both sides', () => {
    makeRectSketch();
    offset('symmetric', 6);

    const first = params();
    const relation = first.offsets![0];
    expect(relation.mode).toBe('symmetric');
    expect(Object.values(first.dimensions)).toHaveLength(1);
    const side1 = offsetCurveId(relation.id, 'l1', 1);
    const side2 = offsetCurveId(relation.id, 'l1', 2);
    expect(Math.abs(gap('l1', side1))).toBeCloseTo(6, 3);
    expect(Math.abs(gap('l1', side2))).toBeCloseTo(6, 3);
    // Opposing sides.
    expect(Math.sign(gap('l1', side1))).toBe(-Math.sign(gap('l1', side2)));

    editDimension(relation.dimensionId, first.dimensions[relation.dimensionId].refs, '12 mm');
    expect(Math.abs(gap('l1', side1))).toBeCloseTo(12, 3);
    expect(Math.abs(gap('l1', side2))).toBeCloseTo(12, 3);
  });

  it('follows a moved source curve', () => {
    makeRectSketch();
    offset('oneSide', 5);
    const relation = params().offsets![0];
    const generatedId = curveId(relation.id, 'l1');

    // Move the whole rectangle down by 3 mm; the offset follows the source.
    dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: 'sk_1',
        targets: [
          { pointId: 'l1_p1', x: 0, y: -3 },
          { pointId: 'l1_p2', x: 20, y: -3 },
          { pointId: 'l2_p1', x: 20, y: -3 },
          { pointId: 'l2_p2', x: 20, y: 7 },
          { pointId: 'l3_p1', x: 20, y: 7 },
          { pointId: 'l3_p2', x: 0, y: 7 },
          { pointId: 'l4_p1', x: 0, y: 7 },
          { pointId: 'l4_p2', x: 0, y: -3 },
        ],
      },
    } as never);

    expect(Math.abs(gap('l1', generatedId))).toBeCloseTo(5, 3);
    expect(params().offsets).toHaveLength(1);
  });

  it('drives a circle offset with one dimension', () => {
    dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    dispatch({
      type: 'sketch.addCircle',
      version: 1,
      params: { sketch: 'sk_1', id: 'c1', plane: 'xy', center: [0, 0], radius: '10 mm' },
    });

    offsetCurves(['c1'], 'oneSide', 3);

    const first = params();
    const relation = first.offsets![0];
    const dim = first.dimensions[relation.dimensionId];
    const curveId = dim.refs[1];
    expect(curveId.startsWith(`ofl_${relation.id}_`)).toBe(true);
    expect(Math.abs(circleRadius(curveId) - 10)).toBeCloseTo(3, 3);

    editDimension(relation.dimensionId, dim.refs, '6 mm');
    expect(Math.abs(circleRadius(curveId) - 10)).toBeCloseTo(6, 3);
    expect((params().circles ?? []).filter((circle) => circle.id === curveId)).toHaveLength(1);
    expect(params().offsets).toHaveLength(1);
  });

  it('keeps arcs in a rounded loop and drives them with the same dimension', () => {
    // Square with one rounded corner, the same loop the offset tests use.
    const cx = 4;
    const cy = 16;
    const r = 6;
    const topJoin: [number, number] = [cx + Math.sqrt(r * r - (20 - cy) * (20 - cy)), 20];
    const leftJoin: [number, number] = [0, cy - Math.sqrt(r * r - cx * cx)];
    const arcMid: [number, number] = [cx - r * Math.SQRT1_2, cy + r * Math.SQRT1_2];
    const store = useDocumentStore.getState();
    store.dispatch({ type: 'sketch.create', version: 1, params: { id: 'sk_1', plane: 'xy' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l_bot', plane: 'xy', start: [0, 0], length: '20 mm', angle: '0 deg' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l_right', plane: 'xy', start: [20, 0], length: '20 mm', angle: '90 deg' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l_top', plane: 'xy', start: [20, 20], length: `${20 - topJoin[0]} mm`, angle: '180 deg' } });
    store.dispatch({ type: 'sketch.addLine', version: 1, params: { sketch: 'sk_1', id: 'l_left', plane: 'xy', start: leftJoin, length: `${leftJoin[1]} mm`, angle: '-90 deg' } });
    store.dispatch({ type: 'sketch.addArc', version: 1, params: { sketch: 'sk_1', id: 'a_corner', plane: 'xy', start: topJoin, end: leftJoin, mid: arcMid } });

    offsetCurves(['l_bot', 'l_right', 'l_top', 'l_left', 'a_corner'], 'oneSide', 2);

    const first = params();
    const relation = first.offsets![0];
    const generatedArcs = (first.arcs ?? []).filter((arc) => arc.id.startsWith(`ofl_${relation.id}_`));
    expect(generatedArcs).toHaveLength(1);
    const arcId = generatedArcs[0].id;
    // Outside or inside, the arc moved by exactly the offset distance.
    expect(Math.abs(arcRadius(arcId) - r)).toBeCloseTo(2, 2);
    expect((first.lines ?? []).filter((line) => line.id.startsWith(`ofl_${relation.id}_`))).toHaveLength(4);

    editDimension(relation.dimensionId, first.dimensions[relation.dimensionId].refs, '5 mm');
    expect(Math.abs(arcRadius(arcId) - r)).toBeCloseTo(5, 2);
    expect((params().arcs ?? []).filter((arc) => arc.id === arcId)).toHaveLength(1);
    expect((params().lines ?? []).filter((line) => line.id.startsWith(`ofl_${relation.id}_`))).toHaveLength(4);
    expect(params().offsets).toHaveLength(1);
  });

  it('stores a drag or a typed distance as an offset, and keeps both', () => {
    makeRectSketch();
    const ui = useSketchStore.getState();

    ui.openSketch('sk_1');
    ui.startOffset();
    ui.setOffsetTarget({ kind: 'curves', ids: ['l1', 'l2', 'l3', 'l4'] });
    ui.setOffsetDistance('4', 'drag');
    ui.confirmOffset();

    let sk = sketch();
    expect(sk.lines).toHaveLength(8);
    expect(sk.offsets).toHaveLength(1);
    const dragged = sk.offsets![0];
    expect(sk.dimensions[dragged.dimensionId!]?.offset).toBe(true);

    ui.startOffset();
    ui.setOffsetTarget({ kind: 'curves', ids: ['l1', 'l2', 'l3', 'l4'] });
    ui.setOffsetDistance('3', 'type');
    ui.confirmOffset();

    sk = sketch();
    expect(sk.lines).toHaveLength(12);
    expect(sk.offsets).toHaveLength(2);
    const rel1 = sk.offsets![0];
    const dim1 = sk.dimensions[rel1.dimensionId!];
    expect(dim1.offset).toBe(true);
    expect(
      wouldDimensionOverconstrain(useDocumentStore.getState().document, 'sk_1', {
        id: dim1.id,
        kind: dim1.kind,
        refs: dim1.refs,
        expr: '7 mm',
        offset: dim1.offset,
      }),
    ).toBe(false);

    ui.startOffset();
    ui.setOffsetTarget({ kind: 'curves', ids: ['l1', 'l2', 'l3', 'l4'] });
    ui.setOffsetDistance('6', 'type');
    ui.confirmOffset();

    sk = sketch();
    expect(sk.offsets).toHaveLength(3);
    expect(Object.keys(sk.dimensions)).toHaveLength(3);
  });

  it('creates an editable driving dimension when offsetting a face outline with typed distance', () => {
    dispatch({
      type: 'sketch.create',
      version: 1,
      params: { id: 'sk_out', plane: 'xy' },
    });
    useDocumentStore.setState((s) => ({
      document: {
        ...s.document,
        features: s.document.features.map((f) =>
          f.id === 'sk_out'
            ? {
                ...f,
                params: {
                  ...f.params,
                  outline: [
                    [
                      [0, 0],
                      [20, 0],
                      [20, 10],
                      [0, 10],
                    ],
                  ],
                },
              }
            : f,
        ),
      },
    }));
    const ui = useSketchStore.getState();
    ui.openSketch('sk_out');
    ui.startOffset();
    ui.setOffsetTarget({ kind: 'outline', index: 0 });
    ui.setOffsetDistance('2', 'type');
    ui.confirmOffset();

    let sk = sketch('sk_out');
    expect(sk.lines).toHaveLength(4);
    expect(sk.offsets).toHaveLength(1);
    const rel = sk.offsets![0];
    expect(rel.outlineIndex).toBe(0);
    const dim = sk.dimensions[rel.dimensionId!];
    expect(dim).toBeDefined();
    expect(dim.offset).toBe(true);
    expect(dim.refs).toHaveLength(1);
    // Outward 2mm from [0..20, 0..10] -> [-2..22, -2..12] => width 24mm
    const firstLine = lineUv(sk.lines[0], parameterContext(useDocumentStore.getState().document));
    const widthBefore = Math.max(
      ...sk.lines.map((l) => {
        const u = lineUv(l, parameterContext(useDocumentStore.getState().document));
        return Math.max(Math.abs(u.end[0] - u.start[0]), Math.abs(u.end[1] - u.start[1]));
      }),
    );
    expect(widthBefore).toBeCloseTo(24, 3);
    void firstLine;

    // Edit the outline offset dimension to 5 mm -> width grows to 30 mm!
    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: { sketch: 'sk_out', id: dim.id, kind: 'distance', refs: dim.refs, expr: '5 mm' },
    });
    sk = sketch('sk_out');
    expect(sk.lines).toHaveLength(4);
    const widthAfter = Math.max(
      ...sk.lines.map((l) => {
        const u = lineUv(l, parameterContext(useDocumentStore.getState().document));
        return Math.max(Math.abs(u.end[0] - u.start[0]), Math.abs(u.end[1] - u.start[1]));
      }),
    );
    expect(widthAfter).toBeCloseTo(30, 3);
  });

  it('keeps the offset after its dimension is deleted, and a new dimension drives the distance', () => {
    makeRectSketch();
    offset('oneSide', 5);
    const relation = params().offsets![0];
    const generatedId = curveId(relation.id, 'l1');
    expect(relation.dimensionId).toBeTruthy();
    expect(Math.abs(gap('l1', generatedId))).toBeCloseTo(5, 3);

    dispatch({
      type: 'sketch.removeConstraint',
      version: 1,
      params: { sketch: 'sk_1', ids: [relation.dimensionId] },
    });
    expect(params().offsets).toHaveLength(1);
    expect(params().dimensions[relation.dimensionId!]).toBeUndefined();
    expect(Math.abs(gap('l1', generatedId))).toBeCloseTo(5, 3);

    // The parent still carries the child. Moving the whole profile does not free the offset.
    dispatch({
      type: 'sketch.moveEntities',
      version: 1,
      params: {
        sketch: 'sk_1',
        targets: [
          { pointId: 'l1_p1', x: 0, y: 3 },
          { pointId: 'l1_p2', x: 20, y: 3 },
          { pointId: 'l2_p1', x: 20, y: 3 },
          { pointId: 'l2_p2', x: 20, y: 13 },
          { pointId: 'l3_p1', x: 20, y: 13 },
          { pointId: 'l3_p2', x: 0, y: 13 },
          { pointId: 'l4_p1', x: 0, y: 13 },
          { pointId: 'l4_p2', x: 0, y: 3 },
        ],
      },
    } as never);
    expect(Math.abs(gap('l1', generatedId))).toBeCloseTo(5, 3);
    expect(params().offsets).toHaveLength(1);

    const ctx = parameterContext(useDocumentStore.getState().document);
    const marks = offsetConstraintMarks(sketch(), ctx);
    const constraintId = offsetConstraintId(params().offsets![0].id);
    expect(marks.filter((mark) => mark.role === 'parent').length).toBeGreaterThan(0);
    expect(marks.filter((mark) => mark.role === 'child').length).toBeGreaterThan(0);
    expect(new Set(marks.map((mark) => mark.constraintId))).toEqual(new Set([constraintId]));
    const parent = lineUv(sketch().lines.find((line) => line.id === 'l1')!, ctx);
    const child = lineUv(sketch().lines.find((line) => line.id === generatedId)!, ctx);
    const gapMid: [number, number] = [
      (parent.start[0] + parent.end[0] + child.start[0] + child.end[0]) / 4,
      (parent.start[1] + parent.end[1] + child.start[1] + child.end[1]) / 4,
    ];
    const nearest = Math.min(...marks.map((mark) => Math.hypot(mark.uv[0] - gapMid[0], mark.uv[1] - gapMid[1])));
    expect(nearest).toBeGreaterThan(1);
    expect(nearest).toBeLessThan(12);
    for (const mark of marks) {
      const dx = mark.uv[0] - mark.anchor[0];
      const dy = mark.uv[1] - mark.anchor[1];
      expect(Math.hypot(dx, dy)).toBeGreaterThan(0.4);
    }

    dispatch({
      type: 'sketch.addDimension',
      version: 1,
      params: {
        sketch: 'sk_1',
        id: 'dim_later',
        kind: 'distance',
        refs: ['l1', generatedId],
        expr: '9 mm',
      },
    });
    expect(Math.abs(gap('l1', generatedId))).toBeCloseTo(9, 3);
    expect(params().dimensions.dim_later?.offset).toBe(true);
    expect(params().offsets![0].dimensionId).toBe('dim_later');
    expect(params().offsets).toHaveLength(1);
  });

  function joinRectangle() {
    const pairs = [
      ['l1_p2', 'l2_p1'],
      ['l2_p2', 'l3_p1'],
      ['l3_p2', 'l4_p1'],
      ['l4_p2', 'l1_p1'],
    ];
    for (const refs of pairs) {
      dispatch({
        type: 'sketch.addConstraint',
        version: 1,
        params: { sketch: 'sk_1', kind: 'coincident', refs, inferred: true },
      });
    }
    for (const id of ['l1', 'l3']) {
      dispatch({
        type: 'sketch.addConstraint',
        version: 1,
        params: { sketch: 'sk_1', kind: 'horizontal', refs: [id], inferred: true },
      });
    }
    for (const id of ['l2', 'l4']) {
      dispatch({
        type: 'sketch.addConstraint',
        version: 1,
        params: { sketch: 'sk_1', kind: 'vertical', refs: [id], inferred: true },
      });
    }
  }

  it('a point on the offset mark is the constraint, not the line or the face', () => {
    makeRectSketch();
    joinRectangle();
    offset('oneSide', 5);
    const relation = params().offsets![0];
    const ctx = parameterContext(useDocumentStore.getState().document);
    const marks = offsetConstraintMarks(sketch(), ctx);
    const constraintId = offsetConstraintId(relation.id);
    const parentLine = lineUv(sketch().lines.find((line) => line.id === 'l1')!, ctx);
    const parent = marks.find((mark) => mark.role === 'parent')!;
    const child = marks.find((mark) => mark.role === 'child' && mark.side === parent.side)!;
    const loops = documentLoops(useDocumentStore.getState().document).filter((loop) =>
      pointInPolygon(parent.uv, loop.uv),
    );
    expect(loops.length).toBeGreaterThan(0);
    const lines = sketch().lines.map((line) => {
      const uv = lineUv(line, ctx);
      return { id: line.id, start: uv.start, end: uv.end, tolerance: 5 };
    });
    const nearestLine = Math.min(
      ...lines.map((line) => {
        const dx = line.end[0] - line.start[0];
        const dy = line.end[1] - line.start[1];
        const length = Math.hypot(dx, dy) || 1;
        return Math.abs((parent.uv[0] - line.start[0]) * (-dy / length) + (parent.uv[1] - line.start[1]) * (dx / length));
      }),
    );
    expect(nearestLine).toBeGreaterThan(0.4);
    expect(nearestLine).toBeLessThan(5);
    const face = { id: loops[0].key, contains: true as const };
    expect(
      pickOffsetConstraintPoint({ point: parent.uv, marks, constraintTolerance: 0.8, lines, face }),
    ).toEqual({ kind: 'constraint', id: constraintId });
    expect(
      pickOffsetConstraintPoint({ point: child.uv, marks, constraintTolerance: 0.8, lines, face }),
    ).toEqual({ kind: 'constraint', id: constraintId });
    const link: [number, number] = [(parent.uv[0] + child.uv[0]) / 2, (parent.uv[1] + child.uv[1]) / 2];
    expect(pointInPolygon(link, loops[0].uv)).toBe(true);
    expect(
      pickOffsetConstraintPoint({ point: link, marks, constraintTolerance: 0.8, lines, face }),
    ).toEqual({ kind: 'constraint', id: constraintId });
    const away: [number, number] = [
      parentLine.start[0] * 0.92 + parentLine.end[0] * 0.08,
      parentLine.start[1] * 0.92 + parentLine.end[1] * 0.08,
    ];
    expect(
      pickOffsetConstraintPoint({
        point: away,
        marks,
        constraintTolerance: 0.8,
        lines: [{ id: 'l1', start: parentLine.start, end: parentLine.end, tolerance: 0.4 }],
        face,
      }),
    ).toEqual({ kind: 'line', id: 'l1' });
  });

  it('dragging one offset edge resizes that side and keeps the distance', () => {
    makeRectSketch();
    joinRectangle();
    useSketchStore.getState().cancel();
    offset('oneSide', 5);
    const relation = params().offsets![0];
    const generatedId = curveId(relation.id, 'l1');
    const ctx = parameterContext(useDocumentStore.getState().document);
    const before = lineUv(sketch().lines.find((line) => line.id === 'l1')!, ctx);
    const child = lineUv(sketch().lines.find((line) => line.id === generatedId)!, ctx);
    const mid: [number, number] = [(child.start[0] + child.end[0]) / 2, (child.start[1] + child.end[1]) / 2];
    const outward = Math.sign(mid[1] - (before.start[1] + before.end[1]) / 2) || -1;

    expect(useSketchStore.getState().startDragEntity('sk_1', generatedId, mid)).toBe(true);
    useSketchStore.getState().updateDragEntity([mid[0], mid[1] + outward * 4]);
    useSketchStore.getState().commitDragEntity();

    const after = lineUv(sketch().lines.find((line) => line.id === 'l1')!, ctx);
    const top = lineUv(sketch().lines.find((line) => line.id === 'l3')!, ctx);
    expect(after.start[1] - before.start[1]).toBeCloseTo(outward * 4, 1);
    expect(after.end[1] - before.end[1]).toBeCloseTo(outward * 4, 1);
    expect(after.start[0]).toBeCloseTo(before.start[0], 1);
    expect(top.start[1]).toBeCloseTo(10, 1);
    expect(top.end[1]).toBeCloseTo(10, 1);
    expect(Math.abs(gap('l1', generatedId))).toBeCloseTo(5, 1);
    expect(sketch().lines.filter((line) => line.id.startsWith(`ofl_${relation.id}_`))).toHaveLength(4);
    expect(params().offsets).toHaveLength(1);
    expect(params().offsets![0].id).toBe(relation.id);
  });

  it('selects both offset marks as one constraint and unhooking frees the distance', () => {
    makeRectSketch();
    joinRectangle();
    offset('oneSide', 5);
    const relation = params().offsets![0];
    const generatedId = curveId(relation.id, 'l1');
    const neighborId = curveId(relation.id, 'l2');
    const ctx = parameterContext(useDocumentStore.getState().document);
    const marks = offsetConstraintMarks(sketch(), ctx);
    const constraintId = offsetConstraintId(relation.id);
    expect(marks.every((mark) => mark.constraintId === constraintId)).toBe(true);
    expect(marks.some((mark) => mark.role === 'parent')).toBe(true);
    expect(marks.some((mark) => mark.role === 'child')).toBe(true);

    useSelectionStore.getState().clickConstraint({ sketchId: 'sk_1', constraintId }, false);
    const selected = useSelectionStore.getState().items.filter((item) => item.kind === 'sketchConstraint');
    expect(selected).toEqual([{ kind: 'sketchConstraint', sketch: 'sk_1', constraint: constraintId }]);

    dispatch({
      type: 'sketch.removeConstraint',
      version: 1,
      params: { sketch: 'sk_1', ids: [constraintId] },
    });
    expect(params().offsets ?? []).toHaveLength(0);
    expect(sketch().lines.some((line) => line.id === generatedId)).toBe(true);

    const before = Math.abs(gap('l1', generatedId));
    const child = lineUv(sketch().lines.find((line) => line.id === generatedId)!, ctx);
    const mid: [number, number] = [(child.start[0] + child.end[0]) / 2, (child.start[1] + child.end[1]) / 2];
    const parent = lineUv(sketch().lines.find((line) => line.id === 'l1')!, ctx);
    const outward = Math.sign(mid[1] - (parent.start[1] + parent.end[1]) / 2) || -1;
    useSketchStore.getState().cancel();
    expect(useSketchStore.getState().startDragEntity('sk_1', generatedId, mid)).toBe(true);
    useSketchStore.getState().updateDragEntity([mid[0], mid[1] + outward * 4]);
    useSketchStore.getState().commitDragEntity();

    expect(Math.abs(Math.abs(gap('l1', generatedId)) - before)).toBeGreaterThan(1);
    const dragged = lineUv(sketch().lines.find((line) => line.id === generatedId)!, ctx);
    const neighbor = lineUv(sketch().lines.find((line) => line.id === neighborId)!, ctx);
    const corner = Math.min(
      Math.hypot(dragged.end[0] - neighbor.start[0], dragged.end[1] - neighbor.start[1]),
      Math.hypot(dragged.start[0] - neighbor.end[0], dragged.start[1] - neighbor.end[1]),
      Math.hypot(dragged.end[0] - neighbor.end[0], dragged.end[1] - neighbor.end[1]),
      Math.hypot(dragged.start[0] - neighbor.start[0], dragged.start[1] - neighbor.start[1]),
    );
    expect(corner).toBeLessThan(0.2);
  });

  it('moves the edited offset in the preview and leaves the saved geometry until confirm', () => {
    makeRectSketch();
    offset('oneSide', 5);
    const relation = params().offsets![0];
    const generatedId = curveId(relation.id, 'l1');
    const ctx = parameterContext(useDocumentStore.getState().document);
    const savedBefore = lineUv(sketch().lines.find((line) => line.id === generatedId)!, ctx);
    expect(useSketchStore.getState().editOffset('sk_1', relation.id)).toBe(true);
    const signed = Number(useSketchStore.getState().offsetDistance);
    const next = Math.sign(signed || 1) * 12;
    useSketchStore.getState().setOffsetDistance(String(next));
    const feature = useDocumentStore.getState().document.features.find((item) => item.id === 'sk_1')!;
    const preview = sketchForOffsetEdit(feature, sketch(), relation.id, next, next, ctx);
    const previewLine = preview.lines.find((line) => line.id === generatedId)!;
    const previewUv = lineUv(previewLine, ctx);
    const source = lineUv(preview.lines.find((line) => line.id === 'l1')!, ctx);
    const dx = source.end[0] - source.start[0];
    const dy = source.end[1] - source.start[1];
    const length = Math.hypot(dx, dy) || 1;
    const previewGap =
      (previewUv.start[0] - source.start[0]) * (-dy / length) +
      (previewUv.start[1] - source.start[1]) * (dx / length);
    expect(Math.abs(previewGap)).toBeCloseTo(12, 2);
    const saved = lineUv(sketch().lines.find((line) => line.id === generatedId)!, ctx);
    expect(saved.start[1]).toBeCloseTo(savedBefore.start[1], 3);
    expect(Math.abs(gap('l1', generatedId))).toBeCloseTo(5, 2);
    expect(params().offsets).toHaveLength(1);
  });
});
