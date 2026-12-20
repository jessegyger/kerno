/**
 * An offset that stays an offset.
 *
 * The offset is a constraint, not a pile of copied curves: it names the source curves,
 * the mode, and one shared distance. A dimension may drive that distance. Deleting
 * the dimension leaves the distance where it was. After every solve the geometry is
 * rebuilt from the solved source, so the child stays offset and a later dimension
 * on the same pair drives every offset curve.
 *
 * Lines, arcs and circles all take part: loops with rounded corners keep their arcs,
 * and a circle offsets into a concentric circle.
 *
 * Generated curves are named from their source and side (`ofl_<relation>_<side>_<source>`),
 * so their ids survive edits. That is what keeps downstream profiles and features attached.
 */
import type { FeatureNode } from '../core/document/types';
import { useSelectionStore } from '../session/selection';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm, toExpression } from '../core/expressions/parameters';
import { fitArc } from './arc';
import type { SketchConstraint, SketchDimension, SketchEntity } from './constraints';
import {
  lineUv,
  readSketch,
  type SketchArc,
  type SketchCircle,
  type SketchLine,
  type SketchOffsetRelation,
  type SketchParams,
  type SketchRecord,
} from './model';
import { computeOffsetForMode, type OffsetMode, type OffsetResult } from './offset';
import { formatSketchMm, type Uv } from './snaps';

export type OffsetSide = 1 | 2;

type GeneratedKind = 'line' | 'arc' | 'circle';
type GeneratedEntity = SketchLine | SketchArc | SketchCircle;

/** Deterministic id for the offset of one source curve on one side. */
export function offsetCurveId(relationId: string, sourceId: string, side: OffsetSide): string {
  return `ofl_${relationId}_${side}_${sourceId}`;
}

/** The source curve named by an offset id, matched against the relations that minted it. */
export function offsetCurveSource(curveId: string, relations: readonly { id: string }[]): string | null {
  if (!curveId.startsWith('ofl_')) return null;
  for (const relation of relations) {
    const prefix = `ofl_${relation.id}_`;
    if (!curveId.startsWith(prefix)) continue;
    const rest = curveId.slice(prefix.length);
    if ((rest.startsWith('1_') || rest.startsWith('2_')) && rest.length > 2) return rest.slice(2);
  }
  return null;
}

function isLine(entity: GeneratedEntity): entity is SketchLine {
  return 'length' in entity && 'angle' in entity;
}

function isCircle(entity: GeneratedEntity): entity is SketchCircle {
  return 'center' in entity && 'radius' in entity;
}

function isArc(entity: GeneratedEntity): entity is SketchArc {
  return 'mid' in entity;
}

function entityKind(entity: GeneratedEntity): GeneratedKind {
  if (isLine(entity)) return 'line';
  if (isCircle(entity)) return 'circle';
  return 'arc';
}

function sourceMap(sketch: SketchRecord): Map<string, GeneratedEntity> {
  const byId = new Map<string, GeneratedEntity>();
  for (const line of sketch.lines) byId.set(line.id, line);
  for (const arc of sketch.arcs) byId.set(arc.id, arc);
  for (const circle of sketch.circles) byId.set(circle.id, circle);
  return byId;
}

/** Centre, radius and a representative point on the curve, for round geometry. */
function roundShape(
  entity: GeneratedEntity,
  ctx: EvalContext,
): { center: Uv; radius: number; point: Uv } | null {
  if (isCircle(entity)) {
    const center: Uv = [entity.center[0], entity.center[1]];
    const radius = lengthMm(entity.radius, ctx);
    return { center, radius, point: [center[0] + radius, center[1]] };
  }
  if (isArc(entity)) {
    const fitted = fitArc(entity.start, entity.mid, entity.end);
    if (!fitted) return null;
    return {
      center: [fitted.center[0], fitted.center[1]],
      radius: fitted.radius,
      point: [entity.mid[0], entity.mid[1]],
    };
  }
  return null;
}

/** Which side of the source the generated curve landed on. */
function sideOf(source: GeneratedEntity, generated: GeneratedEntity, ctx: EvalContext): 1 | -1 {
  if (isLine(source) && isLine(generated)) {
    const sourceUv = lineUv(source, ctx);
    const generatedUv = lineUv(generated, ctx);
    const dx = sourceUv.end[0] - sourceUv.start[0];
    const dy = sourceUv.end[1] - sourceUv.start[1];
    const length = Math.hypot(dx, dy) || 1;
    const normal: Uv = [-dy / length, dx / length];
    const sourceMid: Uv = [
      (sourceUv.start[0] + sourceUv.end[0]) / 2,
      (sourceUv.start[1] + sourceUv.end[1]) / 2,
    ];
    const generatedMid: Uv = [
      (generatedUv.start[0] + generatedUv.end[0]) / 2,
      (generatedUv.start[1] + generatedUv.end[1]) / 2,
    ];
    return (generatedMid[0] - sourceMid[0]) * normal[0] + (generatedMid[1] - sourceMid[1]) * normal[1] >= 0
      ? 1
      : -1;
  }
  const sourceShape = roundShape(source, ctx);
  const generatedShape = roundShape(generated, ctx);
  if (sourceShape && generatedShape) {
    // Outward when the radius grew. Stable for arcs and circles alike.
    return generatedShape.radius >= sourceShape.radius ? 1 : -1;
  }
  return 1;
}

interface Generated {
  kind: GeneratedKind;
  entity: GeneratedEntity;
  side: 1 | -1;
  /** 0 for the first computed side, 1 for the second. Dimension anchors follow this. */
  order: number;
  textPos: Uv;
  /** Longest curve or biggest radius, so the dimension lands somewhere readable. */
  weight: number;
}

/**
 * The offset curve for each source, with which side of the source it landed on.
 * Lines link with `parallel`, arcs and circles with `concentric`.
 */
function collectGenerated(
  result: OffsetResult,
  sources: Map<string, GeneratedEntity>,
  ctx: EvalContext,
): Map<string, Generated[]> {
  const bySource = new Map<string, Generated[]>();
  for (const constraint of result.constraints) {
    if (constraint.kind !== 'parallel' && constraint.kind !== 'concentric') continue;
    if (constraint.refs.length !== 2) continue;
    const source = sources.get(constraint.refs[0]);
    if (!source) continue;
    const id = constraint.refs[1];
    const entity: GeneratedEntity | undefined =
      result.lines.find((line) => line.id === id) ??
      result.arcs.find((arc) => arc.id === id) ??
      result.circles.find((circle) => circle.id === id);
    if (!entity) continue;

    const sourceShape = roundShape(source, ctx);
    const generatedShape = roundShape(entity, ctx);
    let textPos: Uv;
    let weight: number;
    if (sourceShape && generatedShape) {
      const dx = sourceShape.point[0] - sourceShape.center[0];
      const dy = sourceShape.point[1] - sourceShape.center[1];
      const length = Math.hypot(dx, dy) || 1;
      const midRadius = (sourceShape.radius + generatedShape.radius) / 2;
      textPos = [
        sourceShape.center[0] + (dx / length) * midRadius,
        sourceShape.center[1] + (dy / length) * midRadius,
      ];
      weight = sourceShape.radius;
    } else if (isLine(source) && isLine(entity)) {
      const sourceUv = lineUv(source, ctx);
      const generatedUv = lineUv(entity, ctx);
      textPos = [
        (sourceUv.start[0] + sourceUv.end[0] + generatedUv.start[0] + generatedUv.end[0]) / 4,
        (sourceUv.start[1] + sourceUv.end[1] + generatedUv.start[1] + generatedUv.end[1]) / 4,
      ];
      weight = Math.hypot(
        sourceUv.end[0] - sourceUv.start[0],
        sourceUv.end[1] - sourceUv.start[1],
      );
    } else {
      continue;
    }

    const list = bySource.get(source.id) ?? [];
    list.push({
      kind: entityKind(entity),
      entity,
      side: sideOf(source, entity, ctx),
      order: list.length,
      textPos,
      weight,
    });
    bySource.set(source.id, list);
  }
  return bySource;
}

/** Copy a computed curve onto its stable id. */
function withId(entity: GeneratedEntity, id: string): GeneratedEntity {
  if (isLine(entity)) {
    return { ...entity, id, p1: `${id}_p1`, p2: `${id}_p2` };
  }
  if (isCircle(entity)) {
    return { ...entity, id, centerId: `${id}_c` };
  }
  return { ...entity, id, p1: `${id}_p1`, p2: `${id}_p2`, centerId: `${id}_c` };
}

export interface BuiltOffset {
  lines: SketchLine[];
  arcs: SketchArc[];
  circles: SketchCircle[];
  dimensions: SketchDimension[];
  relation: SketchOffsetRelation;
}

/** Nearest point on a closed polygon outline to `pt` and edge direction, for outline offset dimension placement. */
function outlineAnchorForPoint(loop: readonly Uv[], pt: Uv): { nearest: Uv; dist: number } | null {
  if (loop.length < 3) return null;
  let best: Uv | null = null;
  let bestD = Infinity;
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq)) : 0;
    const proj: Uv = [a[0] + dx * t, a[1] + dy * t];
    const d = Math.hypot(pt[0] - proj[0], pt[1] - proj[1]);
    if (d < bestD) {
      bestD = d;
      best = proj;
    }
  }
  return best ? { nearest: best, dist: bestD } : null;
}

function collectOutlineSide(
  relationId: string,
  side: OffsetSide,
  res: OffsetResult | null,
  loop: readonly Uv[],
  ctx: EvalContext,
): {
  lines: SketchLine[];
  arcs: SketchArc[];
  circles: SketchCircle[];
  anchorId: string | null;
  textPos: Uv | null;
} {
  if (!res) return { lines: [], arcs: [], circles: [], anchorId: null, textPos: null };
  const lines: SketchLine[] = [];
  const arcs: SketchArc[] = [];
  const circles: SketchCircle[] = [];
  let anchorId: string | null = null;
  let textPos: Uv | null = null;
  let bestWeight = -1;

  res.lines.forEach((line, idx) => {
    const id = `${offsetCurveId(relationId, 'outline', side)}_${idx}`;
    const next = withId(line, id) as SketchLine;
    lines.push(next);
    const uv = lineUv(next, ctx);
    const len = Math.hypot(uv.end[0] - uv.start[0], uv.end[1] - uv.start[1]);
    if (len > bestWeight) {
      bestWeight = len;
      anchorId = id;
      const mid: Uv = [(uv.start[0] + uv.end[0]) * 0.5, (uv.start[1] + uv.end[1]) * 0.5];
      const hit = outlineAnchorForPoint(loop, mid);
      textPos = hit ? [(mid[0] + hit.nearest[0]) * 0.5, (mid[1] + hit.nearest[1]) * 0.5] : mid;
    }
  });

  res.arcs.forEach((arc, idx) => {
    const id = `${offsetCurveId(relationId, 'outline', side)}_a_${idx}`;
    const next = withId(arc, id) as SketchArc;
    arcs.push(next);
    const chord = Math.hypot(next.end[0] - next.start[0], next.end[1] - next.start[1]);
    if (chord > bestWeight) {
      bestWeight = chord;
      anchorId = id;
      const mid: Uv = next.mid;
      const hit = outlineAnchorForPoint(loop, mid);
      textPos = hit ? [(mid[0] + hit.nearest[0]) * 0.5, (mid[1] + hit.nearest[1]) * 0.5] : mid;
    }
  });

  res.circles.forEach((circle, idx) => {
    const id = `${offsetCurveId(relationId, 'outline', side)}_c_${idx}`;
    const next = withId(circle, id) as SketchCircle;
    circles.push(next);
    const r = lengthMm(next.radius, ctx);
    if (r > bestWeight) {
      bestWeight = r;
      anchorId = id;
      const rim: Uv = [next.center[0] + r, next.center[1]];
      const hit = outlineAnchorForPoint(loop, rim);
      textPos = hit ? [(rim[0] + hit.nearest[0]) * 0.5, (rim[1] + hit.nearest[1]) * 0.5] : rim;
    }
  });

  return { lines, arcs, circles, anchorId, textPos };
}

/**
 * Turn a computed offset into a relation: stable ids, one dimension per driven side,
 * and the record that regeneration reads. Returns null when the result is not something
 * we can drive (splines, or only arcs with nowhere sensible to anchor the dimension),
 * in which case the caller keeps the plain copied geometry.
 */
export function buildOffsetRelation(args: {
  relationId: string;
  mode: OffsetMode;
  sourceIds: string[];
  outlineIndex?: number;
  distance1: number;
  distance2: number;
  /** Kept when the distance was a variable, so editing that variable moves the offset. */
  expr1?: string;
  expr2?: string;
  sketch: SketchRecord;
  result: OffsetResult;
  ctx: EvalContext;
}): BuiltOffset | null {
  const { relationId, mode, sourceIds, outlineIndex, sketch, result, ctx } = args;
  if ((result.splines?.length ?? 0) > 0) return null;

  if (outlineIndex != null) {
    const loop = sketch.outline[outlineIndex];
    if (!loop || loop.length < 3) return null;
    const part1 = computeOffsetForMode(sketch, { kind: 'outline', index: outlineIndex }, 'oneSide', args.distance1, args.distance1, ctx);
    const side1 = collectOutlineSide(relationId, 1, part1, loop, ctx);
    if (side1.lines.length + side1.arcs.length + side1.circles.length === 0 || !side1.anchorId || !side1.textPos) return null;

    const lines: SketchLine[] = [...side1.lines];
    const arcs: SketchArc[] = [...side1.arcs];
    const circles: SketchCircle[] = [...side1.circles];
    const dimensions: SketchDimension[] = [
      {
        id: `dim_off_${relationId}_1`,
        kind: 'distance',
        refs: [side1.anchorId],
        expr: toExpression(args.expr1?.trim() || `${formatSketchMm(Math.abs(args.distance1))} mm`, 'length'),
        driving: true,
        offset: true,
        textPos: side1.textPos,
      },
    ];
    const relation: SketchOffsetRelation = {
      id: relationId,
      mode,
      sourceIds: [],
      outlineIndex,
      dimensionId: dimensions[0].id,
      distance: Math.abs(args.distance1),
      sense1: args.distance1 < 0 ? -1 : 1,
    };

    if (mode === 'symmetric' || mode === 'twoSides') {
      const signed2 = mode === 'symmetric' ? -args.distance1 : -args.distance2;
      const part2 = computeOffsetForMode(sketch, { kind: 'outline', index: outlineIndex }, 'oneSide', signed2, signed2, ctx);
      const side2 = collectOutlineSide(relationId, 2, part2, loop, ctx);
      lines.push(...side2.lines);
      arcs.push(...side2.arcs);
      circles.push(...side2.circles);
      if (mode === 'twoSides' && side2.anchorId && side2.textPos) {
        dimensions.push({
          id: `dim_off_${relationId}_2`,
          kind: 'distance',
          refs: [side2.anchorId],
          expr: toExpression(args.expr2?.trim() || `${formatSketchMm(Math.abs(args.distance2))} mm`, 'length'),
          driving: true,
          offset: true,
          textPos: side2.textPos,
        });
        relation.dimension2Id = dimensions[1].id;
        relation.distance2 = Math.abs(args.distance2);
        relation.sense2 = args.distance2 < 0 ? -1 : 1;
      }
    }

    return { lines, arcs, circles, dimensions, relation };
  }

  const sources = sourceMap(sketch);
  const generated = collectGenerated(result, sources, ctx);

  const lines: SketchLine[] = [];
  const arcs: SketchArc[] = [];
  const circles: SketchCircle[] = [];
  type Anchor = { sourceId: string; curveId: string; kind: GeneratedKind; order: number; weight: number; textPos: Uv };
  const anchors: Anchor[] = [];
  const keptSources: string[] = [];

  for (const sourceId of sourceIds) {
    const entries = generated.get(sourceId);
    if (!entries || entries.length === 0) continue;
    keptSources.push(sourceId);
    for (const entry of entries) {
      const id = offsetCurveId(relationId, sourceId, entry.side === 1 ? 1 : 2);
      const entity = withId(entry.entity, id);
      if (isLine(entity)) lines.push(entity);
      else if (isCircle(entity)) circles.push(entity);
      else arcs.push(entity);
      anchors.push({
        sourceId,
        curveId: id,
        kind: entry.kind,
        order: entry.order,
        weight: entry.weight,
        textPos: entry.textPos,
      });
    }
  }

  if (lines.length + arcs.length + circles.length === 0) return null;

  // The dimension needs a glyph it understands: line-to-line or circle-to-circle.
  const usable = anchors.filter((anchor) => anchor.kind === 'line' || anchor.kind === 'circle');
  const anchorForOrder = (order: number) =>
    usable.filter((anchor) => anchor.order === order).sort((a, b) => b.weight - a.weight)[0];
  const first = anchorForOrder(0);
  if (!first) return null;
  const dimensions: SketchDimension[] = [
    {
      id: `dim_off_${relationId}_1`,
      kind: 'distance',
      refs: [first.sourceId, first.curveId],
      expr: toExpression(args.expr1?.trim() || `${formatSketchMm(Math.abs(args.distance1))} mm`, 'length'),
      driving: true,
      offset: true,
      textPos: first.textPos,
    },
  ];
  // The stored sense is the sign of the distance as the command passed it, because that
  // is what the offset maths expects on the way back in. It is not the geometric side.
  const relation: SketchOffsetRelation = {
    id: relationId,
    mode,
    sourceIds: keptSources,
    dimensionId: dimensions[0].id,
    distance: Math.abs(args.distance1),
    sense1: args.distance1 < 0 ? -1 : 1,
  };

  if (mode === 'twoSides') {
    const second = anchorForOrder(1);
    if (second) {
      dimensions.push({
        id: `dim_off_${relationId}_2`,
        kind: 'distance',
        refs: [second.sourceId, second.curveId],
        expr: toExpression(args.expr2?.trim() || `${formatSketchMm(Math.abs(args.distance2))} mm`, 'length'),
        driving: true,
        offset: true,
        textPos: second.textPos,
      });
      relation.dimension2Id = dimensions[1].id;
      relation.distance2 = Math.abs(args.distance2);
      relation.sense2 = args.distance2 < 0 ? -1 : 1;
    }
  }

  return { lines, arcs, circles, dimensions, relation };
}

function patternOrMirrorSource(id: string): string | null {
  if (!id.startsWith('pcopy_') && !id.startsWith('mcopy_')) return null;
  const mark = id.indexOf('::');
  if (mark < 0) return null;
  const source = id.slice(mark + 2);
  return source.length > 0 ? source : null;
}

function ultimateSource(id: string): string {
  let current = id;
  for (let guard = 0; guard < 8; guard += 1) {
    const next = patternOrMirrorSource(current);
    if (!next || next === current) break;
    current = next;
  }
  return current;
}

/**
 * One offset of the curves this relation names.
 * A pattern does not offset its copies again: the pattern stamps that one offset onto each copy.
 * A mirror copy is still its own seed, and an offset whose stored sources are already copies
 * offsets those copies once.
 */
function offsetGroups(record: SketchRecord, relation: SketchOffsetRelation): string[][] {
  const sources = relation.sourceIds.filter((id) => !id.startsWith('ofl_'));
  const originals = sources.filter((id) => !id.startsWith('pcopy_') && !id.startsWith('mcopy_'));
  const groups = new Map<string, string[]>();
  const push = (key: string, id: string) => {
    const list = groups.get(key) ?? [];
    if (!list.includes(id)) list.push(id);
    groups.set(key, list);
  };
  if (originals.length > 0) {
    for (const id of originals) push('', id);
    const wanted = new Set(originals);
    const curves = [...record.lines, ...(record.arcs ?? []), ...(record.circles ?? [])];
    for (const curve of curves) {
      if (!curve.id.startsWith('mcopy_')) continue;
      const ultimate = ultimateSource(curve.id);
      if (!wanted.has(ultimate)) continue;
      push(curve.id.slice(0, curve.id.length - ultimate.length), curve.id);
    }
  }
  for (const id of sources) {
    if (id.startsWith('pcopy_') || id.startsWith('mcopy_')) push(id, id);
  }
  return [...groups.values()].filter((group) => group.length > 0);
}

function curveOwnsPoint(id: string, pointId: string): boolean {
  return pointId === id || pointId.startsWith(`${id}_`);
}

/** Dragging one patterned or mirrored offset curve breaks that curve out of the recipe. */
export function prepareOffsetDrag(params: SketchParams, pointIds: readonly string[]): SketchParams {
  const relations = params.offsets ?? [];
  if (relations.length === 0 || pointIds.length === 0) return params;
  const curves = [...params.lines, ...(params.arcs ?? []), ...(params.circles ?? [])];
  let changed = false;
  const brokenByPattern = new Map<string, string[]>();
  const offsets = relations.map((relation) => {
    const token = `ofl_${relation.id}_`;
    const mine = curves
      .filter((curve) => curve.id.includes(token))
      .filter((curve) => curve.id.includes('pcopy_') || curve.id.includes('mcopy_'))
      .filter((curve) => pointIds.some((pointId) => curveOwnsPoint(curve.id, pointId)))
      .map((curve) => curve.id);
    if (mine.length === 0) return relation;
    for (const id of mine) {
      const pattern = (params.patterns ?? []).find((item) => id.startsWith(`pcopy_${item.id}_`));
      if (!pattern) continue;
      const list = brokenByPattern.get(pattern.id) ?? [];
      list.push(id);
      brokenByPattern.set(pattern.id, list);
    }
    const brokenIds = [...new Set([...(relation.brokenIds ?? []), ...mine])];
    if (brokenIds.length === (relation.brokenIds ?? []).length) return relation;
    changed = true;
    return { ...relation, brokenIds };
  });
  if (!changed && brokenByPattern.size === 0) return params;
  const patterns = params.patterns?.map((pattern) => {
    const extra = brokenByPattern.get(pattern.id);
    if (!extra || extra.length === 0) return pattern;
    changed = true;
    return { ...pattern, brokenIds: [...new Set([...(pattern.brokenIds ?? []), ...extra])] };
  });
  return changed ? { ...params, offsets, ...(patterns ? { patterns } : {}) } : params;
}

export function offsetDisplayTitle(index: number): string {
  return `Offset ${index + 1}`;
}

/** Select the offset curves with the ordinary sketch highlight. */
export function selectOffsetGeometry(sketch: SketchRecord, relation: SketchOffsetRelation): void {
  const selection = useSelectionStore.getState();
  selection.selectFeature(null);
  selection.setCurves(
    offsetMemberIds(sketch, relation).map((lineId) => ({
      kind: 'line' as const,
      sketchId: sketch.id,
      lineId,
    })),
  );
}

function paramsKeepingRelations(sketch: SketchRecord, patch: Partial<SketchParams>): SketchParams {
  const offsets = patch.offsets ?? sketch.offsets ?? [];
  return {
    plane: sketch.plane,
    lines: patch.lines ?? sketch.lines,
    circles: patch.circles ?? sketch.circles,
    arcs: patch.arcs ?? sketch.arcs,
    splines: patch.splines ?? sketch.splines,
    entities: patch.entities ?? sketch.entities,
    constraints: patch.constraints ?? sketch.constraints,
    dimensions: patch.dimensions ?? sketch.dimensions,
    solved: patch.solved ?? sketch.solved,
    ...(sketch.placement ? { placement: sketch.placement } : {}),
    ...(sketch.outline.length ? { outline: sketch.outline } : {}),
    ...(sketch.outlineCurves?.length ? { outlineCurves: sketch.outlineCurves } : {}),
    offsets,
    ...(patch.patterns ?? (sketch.patterns?.length ? sketch.patterns : undefined)
      ? { patterns: patch.patterns ?? sketch.patterns }
      : {}),
    ...(sketch.cornerRelations?.length ? { cornerRelations: sketch.cornerRelations } : {}),
    ...(sketch.mirrors?.length ? { mirrors: sketch.mirrors } : {}),
  };
}

const JOIN_EPS_MM = 0.05;

/** Hidden coincident constraints for endpoints that already meet, so a freed loop stays closed. */
export function coincidentJoins(
  curves: readonly { id: string; p1?: string; p2?: string }[],
  solved: Record<string, number[]> | undefined,
  idPrefix: string,
): Record<string, SketchConstraint> {
  type End = { pointId: string; curveId: string; x: number; y: number };
  const ends: End[] = [];
  for (const curve of curves) {
    for (const pointId of [curve.p1, curve.p2]) {
      if (!pointId) continue;
      const uv = solved?.[pointId];
      if (!uv || uv.length < 2) continue;
      ends.push({ pointId, curveId: curve.id, x: uv[0], y: uv[1] });
    }
  }
  const joins: Record<string, SketchConstraint> = {};
  for (let i = 0; i < ends.length; i += 1) {
    for (let j = i + 1; j < ends.length; j += 1) {
      if (ends[i].curveId === ends[j].curveId || ends[i].pointId === ends[j].pointId) continue;
      if (Math.hypot(ends[i].x - ends[j].x, ends[i].y - ends[j].y) > JOIN_EPS_MM) continue;
      const pair = [ends[i].pointId, ends[j].pointId].sort();
      const id = `${idPrefix}${pair[0]}_${pair[1]}`;
      if (joins[id]) continue;
      joins[id] = {
        id,
        kind: 'coincident',
        refs: pair,
        inferred: true,
        hidden: true,
      };
    }
  }
  return joins;
}

/** Turn one offset into ordinary lines. The curves stay. The recipe and its distance go away. */
export function unhookOffsetRelation(sketch: SketchRecord, offsetId: string): SketchParams {
  const relations = sketch.offsets ?? [];
  const relation = relations.find((item) => item.id === offsetId);
  if (!relation) throw new Error(`No offset '${offsetId}' in '${sketch.name}'.`);
  const dimensions = { ...sketch.dimensions };
  if (relation.dimensionId) delete dimensions[relation.dimensionId];
  if (relation.dimension2Id) delete dimensions[relation.dimension2Id];
  const token = `ofl_${offsetId}_`;
  const curves = [...sketch.lines, ...(sketch.arcs ?? []), ...(sketch.circles ?? [])];
  const patterns = (sketch.patterns ?? []).map((pattern) => {
    const extra = curves
      .filter((curve) => curve.id.startsWith(`pcopy_${pattern.id}_`) && curve.id.includes(token))
      .map((curve) => curve.id);
    if (extra.length === 0) return pattern;
    return { ...pattern, brokenIds: [...new Set([...(pattern.brokenIds ?? []), ...extra])] };
  });
  const owned = curves.filter(
    (curve) => curve.id.startsWith(token) && !curve.id.includes('pcopy_') && !curve.id.includes('mcopy_'),
  );
  const constraints = {
    ...sketch.constraints,
    ...coincidentJoins(owned, sketch.solved, 'ojoin_'),
  };
  return paramsKeepingRelations(sketch, {
    dimensions,
    constraints,
    offsets: relations.filter((item) => item.id !== offsetId),
    ...(sketch.patterns?.length ? { patterns } : {}),
  });
}

/** Remove one offset recipe and the curves it generated. */
export function deleteOffsetRelation(sketch: SketchRecord, offsetId: string): SketchParams {
  const relations = sketch.offsets ?? [];
  const relation = relations.find((item) => item.id === offsetId);
  if (!relation) throw new Error(`No offset '${offsetId}' in '${sketch.name}'.`);
  const token = `ofl_${relation.id}_`;
  const drop = (id: string) => id.startsWith(token) || id.includes(token);
  const entities = { ...sketch.entities };
  for (const key of Object.keys(entities)) {
    if (drop(key)) delete entities[key];
  }
  const dimensions = { ...sketch.dimensions };
  if (relation.dimensionId) delete dimensions[relation.dimensionId];
  if (relation.dimension2Id) delete dimensions[relation.dimension2Id];
  const constraints = { ...sketch.constraints };
  for (const [id, con] of Object.entries(constraints)) {
    if (con.refs.some((ref) => drop(ref))) delete constraints[id];
  }
  return paramsKeepingRelations(sketch, {
    lines: sketch.lines.filter((line) => !drop(line.id)),
    circles: sketch.circles.filter((circle) => !drop(circle.id)),
    arcs: sketch.arcs.filter((arc) => !drop(arc.id)),
    entities,
    dimensions,
    constraints,
    offsets: relations.filter((item) => item.id !== offsetId),
  });
}

export function offsetMemberIds(sketch: SketchRecord, relation: SketchOffsetRelation): string[] {
  const token = `ofl_${relation.id}_`;
  const owns = (id: string) => id.startsWith(token) || id.includes(token);
  return [
    ...sketch.lines.filter((line) => owns(line.id)).map((line) => line.id),
    ...(sketch.arcs ?? []).filter((arc) => owns(arc.id)).map((arc) => arc.id),
    ...(sketch.circles ?? []).filter((circle) => owns(circle.id)).map((circle) => circle.id),
  ];
}

/** Absolute millimetres of an offset distance. The dimension wins; the stored number is the fallback. */
function offsetDistanceMm(
  dimension: SketchDimension | undefined,
  stored: number | undefined,
  ctx: EvalContext,
): number | null {
  if (dimension) {
    try {
      const value = Math.abs(lengthMm(dimension.expr, ctx));
      if (Number.isFinite(value)) return value;
    } catch {
      // A broken expression falls through to the distance the constraint already holds.
    }
  }
  if (typeof stored === 'number' && Number.isFinite(stored)) return Math.abs(stored);
  return null;
}

interface ParsedOffsetCurve {
  sourceId: string;
  side: OffsetSide;
  point: 'curve' | 'p1' | 'p2' | 'c';
}

/** Split `ofl_<relation>_<side>_<source>` or one of its point ids. Pattern copies are not children of this drag. */
function parseOffsetCurve(relation: SketchOffsetRelation, id: string): ParsedOffsetCurve | null {
  if (id.includes('pcopy_') || id.includes('mcopy_')) return null;
  const prefix = `ofl_${relation.id}_`;
  if (!id.startsWith(prefix)) return null;
  const rest = id.slice(prefix.length);
  const side: OffsetSide | null = rest.startsWith('1_') ? 1 : rest.startsWith('2_') ? 2 : null;
  if (!side) return null;
  let body = rest.slice(2);
  let point: ParsedOffsetCurve['point'] = 'curve';
  if (!relation.sourceIds.includes(body)) {
    const suffixes: Array<[string, ParsedOffsetCurve['point']]> = [
      ['_p1', 'p1'],
      ['_p2', 'p2'],
      ['_c', 'c'],
    ];
    const match = suffixes.find(([suffix]) => body.endsWith(suffix) && relation.sourceIds.includes(body.slice(0, -suffix.length)));
    if (!match) return null;
    body = body.slice(0, -match[0].length);
    point = match[1];
  }
  return { sourceId: body, side, point };
}

/**
 * Parent curve or point an offset child should drag as.
 * One edge resizes that parent edge. A pattern or mirror copy is left for the
 * pattern hop, which runs first.
 */
export function offsetDragSource(sketch: SketchRecord, id: string): string | null {
  if (id.includes('pcopy_') || id.includes('mcopy_')) return null;
  for (const relation of sketch.offsets ?? []) {
    if (relation.outlineIndex != null) continue;
    const parsed = parseOffsetCurve(relation, id);
    if (!parsed || parsed.sourceId === 'outline') continue;
    if (parsed.point === 'curve') return parsed.sourceId;
    const entity = sketch.entities[parsed.sourceId];
    if (!entity) return null;
    if (parsed.point === 'p1' && 'p1' in entity && typeof entity.p1 === 'string') return entity.p1;
    if (parsed.point === 'p2' && 'p2' in entity && typeof entity.p2 === 'string') return entity.p2;
    if (parsed.point === 'c' && 'center' in entity && typeof entity.center === 'string') return entity.center;
    return null;
  }
  return null;
}

export const OFFSET_CONSTRAINT_PREFIX = 'offcon_';

export function offsetConstraintId(relationId: string): string {
  return `${OFFSET_CONSTRAINT_PREFIX}${relationId}`;
}

export interface OffsetConstraintMark {
  relationId: string;
  constraintId: string;
  side: OffsetSide;
  role: 'parent' | 'child';
  /** Inside the gap, beside the parent or the child. Not on the curve. */
  uv: Uv;
  /** Point on that curve, shifted off the dimension text. The mark stands next to this. */
  anchor: Uv;
}

interface GapMark {
  parent: Uv;
  child: Uv;
  parentAnchor: Uv;
  childAnchor: Uv;
  weight: number;
}

/** How far inside the gap a mark sits, in sketch millimetres. Next to the curve, never past mid-gap. */
function gapInset(gap: number): number {
  if (gap < 1e-4) return 0;
  return Math.min(gap * 0.38, Math.max(0.6, Math.min(2, gap * 0.28)));
}

/** One point beside each curve, both inside the open gap between them. */
function marksInsideGap(parentOn: Uv, childOn: Uv): { parent: Uv; child: Uv } | null {
  const dx = childOn[0] - parentOn[0];
  const dy = childOn[1] - parentOn[1];
  const gap = Math.hypot(dx, dy);
  const inset = gapInset(gap);
  if (inset <= 0 || inset >= gap * 0.5) return null;
  const nx = dx / gap;
  const ny = dy / gap;
  return {
    parent: [parentOn[0] + nx * inset, parentOn[1] + ny * inset],
    child: [childOn[0] - nx * inset, childOn[1] - ny * inset],
  };
}

function lineGapMark(
  sketch: SketchRecord,
  sourceId: string,
  childId: string,
  ctx: EvalContext,
): GapMark | null {
  const source = sketch.lines.find((line) => line.id === sourceId);
  const child = sketch.lines.find((line) => line.id === childId);
  if (!source || !child) return null;
  let sourceUv: { start: Uv; end: Uv };
  let childUv: { start: Uv; end: Uv };
  try {
    sourceUv = lineUv(source, ctx);
    childUv = lineUv(child, ctx);
  } catch {
    return null;
  }
  const sx = (sourceUv.start[0] + sourceUv.end[0]) / 2;
  const sy = (sourceUv.start[1] + sourceUv.end[1]) / 2;
  const cx = (childUv.start[0] + childUv.end[0]) / 2;
  const cy = (childUv.start[1] + childUv.end[1]) / 2;
  const dx = sourceUv.end[0] - sourceUv.start[0];
  const dy = sourceUv.end[1] - sourceUv.start[1];
  const length = Math.hypot(dx, dy);
  if (length < 1e-6) return null;
  const shift = length * 0.22;
  const tx = (dx / length) * shift;
  const ty = (dy / length) * shift;
  const parentAnchor: Uv = [sx + tx, sy + ty];
  const childAnchor: Uv = [cx + tx, cy + ty];
  const inside = marksInsideGap(parentAnchor, childAnchor);
  if (!inside) return null;
  return { parent: inside.parent, child: inside.child, parentAnchor, childAnchor, weight: length };
}

function roundGapMark(
  sketch: SketchRecord,
  sourceId: string,
  childId: string,
  ctx: EvalContext,
): GapMark | null {
  const entities = new Map<string, GeneratedEntity>();
  for (const line of sketch.lines) entities.set(line.id, line);
  for (const arc of sketch.arcs) entities.set(arc.id, arc);
  for (const circle of sketch.circles) entities.set(circle.id, circle);
  const source = entities.get(sourceId);
  const child = entities.get(childId);
  if (!source || !child || isLine(source) || isLine(child)) return null;
  const sourceShape = roundShape(source, ctx);
  const childShape = roundShape(child, ctx);
  if (!sourceShape || !childShape) return null;
  const angle = Math.PI / 2;
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const parentAnchor: Uv = [
    sourceShape.center[0] + ux * sourceShape.radius,
    sourceShape.center[1] + uy * sourceShape.radius,
  ];
  const childAnchor: Uv = [
    childShape.center[0] + ux * childShape.radius,
    childShape.center[1] + uy * childShape.radius,
  ];
  const inside = marksInsideGap(parentAnchor, childAnchor);
  if (!inside) return null;
  return {
    parent: inside.parent,
    child: inside.child,
    parentAnchor,
    childAnchor,
    weight: sourceShape.radius,
  };
}

/** One mark on the parent and one on the child, for each offset side. Both name the same constraint. */
export function offsetConstraintMarks(sketch: SketchRecord, ctx: EvalContext): OffsetConstraintMark[] {
  const marks: OffsetConstraintMark[] = [];
  for (const relation of sketch.offsets ?? []) {
    const constraintId = offsetConstraintId(relation.id);
    for (const side of [1, 2] as const) {
      let best: GapMark | null = null;
      if (relation.outlineIndex != null) {
        const prefix = `${offsetCurveId(relation.id, 'outline', side)}_`;
        for (const line of sketch.lines) {
          if (!line.id.startsWith(prefix)) continue;
          let uv: { start: Uv; end: Uv };
          try {
            uv = lineUv(line, ctx);
          } catch {
            continue;
          }
          const mid: Uv = [(uv.start[0] + uv.end[0]) / 2, (uv.start[1] + uv.end[1]) / 2];
          const loop = sketch.outline[relation.outlineIndex];
          const hit = loop ? outlineAnchorForPoint(loop, mid) : null;
          const length = Math.hypot(uv.end[0] - uv.start[0], uv.end[1] - uv.start[1]);
          if (!hit || length < 1e-6) continue;
          const dx = uv.end[0] - uv.start[0];
          const dy = uv.end[1] - uv.start[1];
          const shift = length * 0.22;
          const tx = (dx / length) * shift;
          const ty = (dy / length) * shift;
          const parentAnchor: Uv = [hit.nearest[0] + tx, hit.nearest[1] + ty];
          const childAnchor: Uv = [mid[0] + tx, mid[1] + ty];
          const inside = marksInsideGap(parentAnchor, childAnchor);
          if (!inside) continue;
          const candidate: GapMark = {
            parent: inside.parent,
            child: inside.child,
            parentAnchor,
            childAnchor,
            weight: length,
          };
          if (!best || candidate.weight > best.weight) best = candidate;
        }
      } else {
        for (const sourceId of relation.sourceIds) {
          const childId = offsetCurveId(relation.id, sourceId, side);
          const mark = lineGapMark(sketch, sourceId, childId, ctx) ?? roundGapMark(sketch, sourceId, childId, ctx);
          if (mark && (!best || mark.weight > best.weight)) best = mark;
        }
      }
      if (!best) continue;
      marks.push({
        relationId: relation.id,
        constraintId,
        side,
        role: 'parent',
        uv: best.parent,
        anchor: best.parentAnchor,
      });
      marks.push({
        relationId: relation.id,
        constraintId,
        side,
        role: 'child',
        uv: best.child,
        anchor: best.childAnchor,
      });
    }
  }
  return marks;
}

function distanceToSegment(point: Uv, a: Uv, b: Uv): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-12) return Math.hypot(point[0] - a[0], point[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * abx + (point[1] - a[1]) * aby) / len2));
  return Math.hypot(point[0] - (a[0] + abx * t), point[1] - (a[1] + aby * t));
}

export type OffsetPointerPick =
  | { kind: 'constraint'; id: string }
  | { kind: 'line'; id: string }
  | { kind: 'face'; id: string };

/**
 * A point on an offset mark or on the link between the pair is the constraint,
 * even when that point also lies on a line or inside the loop face.
 * Anywhere else, the line wins over the face.
 */
export function pickOffsetConstraintPoint(args: {
  point: Uv;
  marks: readonly OffsetConstraintMark[];
  /** Radius around each mark and half-width of the link, in the same units as `point`. */
  constraintTolerance: number;
  lines?: readonly { id: string; start: Uv; end: Uv; tolerance: number }[];
  face?: { id: string; contains: boolean } | null;
}): OffsetPointerPick | null {
  const pairs = new Map<string, { id: string; parent?: Uv; child?: Uv }>();
  for (const mark of args.marks) {
    const key = `${mark.constraintId}\0${mark.side}`;
    const pair = pairs.get(key) ?? { id: mark.constraintId };
    pair[mark.role] = mark.uv;
    pairs.set(key, pair);
  }
  let bestId: string | null = null;
  let bestDist = args.constraintTolerance;
  for (const pair of pairs.values()) {
    if (!pair.parent || !pair.child) continue;
    const dist = Math.min(
      Math.hypot(args.point[0] - pair.parent[0], args.point[1] - pair.parent[1]),
      Math.hypot(args.point[0] - pair.child[0], args.point[1] - pair.child[1]),
      distanceToSegment(args.point, pair.parent, pair.child),
    );
    if (dist <= bestDist) {
      bestDist = dist;
      bestId = pair.id;
    }
  }
  if (bestId) return { kind: 'constraint', id: bestId };
  let lineId: string | null = null;
  let lineDist = Infinity;
  for (const line of args.lines ?? []) {
    const dist = distanceToSegment(args.point, line.start, line.end);
    if (dist <= line.tolerance && dist < lineDist) {
      lineDist = dist;
      lineId = line.id;
    }
  }
  if (lineId) return { kind: 'line', id: lineId };
  if (args.face?.contains) return { kind: 'face', id: args.face.id };
  return null;
}

/**
 * Deleting an offset dimension keeps the offset. The distance is copied onto the
 * relation and the dimension link is dropped, so a later dimension can drive it.
 */
export function offsetsAfterDimensionRemoval(
  relations: SketchOffsetRelation[] | undefined,
  dimensions: Record<string, SketchDimension>,
  removedIds: ReadonlySet<string>,
  ctx: EvalContext,
): SketchOffsetRelation[] | undefined {
  if (!relations || relations.length === 0) return undefined;
  let changed = false;
  const next = relations.map((relation) => {
    let copy = relation;
    if (relation.dimensionId && removedIds.has(relation.dimensionId)) {
      const distance = offsetDistanceMm(dimensions[relation.dimensionId], relation.distance, ctx) ?? relation.distance;
      const { dimensionId: _dropped, ...rest } = copy;
      copy = { ...rest, ...(typeof distance === 'number' ? { distance } : {}) };
      changed = true;
    }
    if (relation.dimension2Id && removedIds.has(relation.dimension2Id)) {
      const distance2 =
        offsetDistanceMm(dimensions[relation.dimension2Id], copy.distance2 ?? relation.distance2, ctx) ??
        copy.distance2;
      const { dimension2Id: _dropped, ...rest } = copy;
      copy = { ...rest, ...(typeof distance2 === 'number' ? { distance2 } : {}) };
      changed = true;
    }
    return copy;
  });
  return changed ? next : undefined;
}

/**
 * A distance placed between a parent and its offset child drives that offset.
 * Editing the dimension the offset already owns refreshes the stored distance.
 */
export function adoptOffsetDimension(
  sketch: SketchRecord,
  dimension: SketchDimension,
  ctx: EvalContext,
): { dimension: SketchDimension; offsets?: SketchOffsetRelation[] } {
  const relations = sketch.offsets ?? [];
  if (relations.length === 0) return { dimension };
  for (const relation of relations) {
    const side: OffsetSide | null =
      relation.dimensionId === dimension.id ? 1 : relation.dimension2Id === dimension.id ? 2 : null;
    if (!side) continue;
    let millimetres = side === 2 ? relation.distance2 ?? relation.distance : relation.distance;
    try {
      const value = Math.abs(lengthMm(dimension.expr, ctx));
      if (Number.isFinite(value)) millimetres = value;
    } catch {
      // Keep the distance the constraint already holds.
    }
    const offsets = relations.map((item) => {
      if (item.id !== relation.id || typeof millimetres !== 'number') return item;
      return side === 2 ? { ...item, distance2: millimetres } : { ...item, distance: millimetres };
    });
    return { dimension: { ...dimension, offset: true }, offsets };
  }
  if (
    dimension.kind !== 'distance' &&
    dimension.kind !== 'horizontalDistance' &&
    dimension.kind !== 'verticalDistance'
  ) {
    return { dimension };
  }
  for (const relation of relations) {
    const childId = dimension.refs.find((id) => id.startsWith(`ofl_${relation.id}_`) && !id.includes('pcopy_') && !id.includes('mcopy_'));
    if (!childId) continue;
    const parsed = parseOffsetCurve(relation, childId);
    if (!parsed) continue;
    const other = dimension.refs.find((id) => id !== childId);
    if (!other || (other !== parsed.sourceId && !relation.sourceIds.includes(other))) continue;
    // One distance drives oneSide and symmetric, whichever geometric side the child landed on.
    const second = relation.mode === 'twoSides' && parsed.side === 2;
    const slotId = second ? relation.dimension2Id : relation.dimensionId;
    if (slotId && sketch.dimensions[slotId] && slotId !== dimension.id) continue;
    let millimetres = second ? relation.distance2 ?? relation.distance : relation.distance;
    try {
      const value = Math.abs(lengthMm(dimension.expr, ctx));
      if (Number.isFinite(value)) millimetres = value;
    } catch {
      // The new dimension could not be read; the constraint keeps its distance.
    }
    const offsets = relations.map((item) => {
      if (item.id !== relation.id) return item;
      if (second) {
        return { ...item, dimension2Id: dimension.id, ...(typeof millimetres === 'number' ? { distance2: millimetres } : {}) };
      }
      return { ...item, dimensionId: dimension.id, ...(typeof millimetres === 'number' ? { distance: millimetres } : {}) };
    });
    return { dimension: { ...dimension, offset: true }, offsets };
  }
  return { dimension };
}

/**
 * Rebuild every offset relation from the curves it names.
 * Pattern copies are not offset again. The pattern stamps this result onto each copy.
 */
/**
 * The sketch an offset edit draws from. The saved document stays put until confirm.
 * The dimension link is dropped in this copy so the distance being dragged wins.
 */
export function sketchForOffsetEdit(
  feature: FeatureNode,
  sketch: SketchRecord,
  relationId: string,
  signed1: number,
  signed2: number,
  ctx: EvalContext,
): SketchRecord {
  const relation = sketch.offsets?.find((item) => item.id === relationId);
  if (!relation || !Number.isFinite(signed1)) return sketch;
  const offsets = (sketch.offsets ?? []).map((item) => {
    if (item.id !== relationId) return item;
    const next: SketchOffsetRelation = {
      ...item,
      distance: Math.abs(signed1),
      sense1: signed1 < 0 ? -1 : 1,
    };
    delete next.dimensionId;
    if (item.mode === 'twoSides' && Number.isFinite(signed2)) {
      next.distance2 = Math.abs(signed2);
      next.sense2 = signed2 < 0 ? -1 : 1;
    }
    delete next.dimension2Id;
    return next;
  });
  const rebuilt = regenerateOffsets(feature, paramsKeepingRelations(sketch, { offsets }), ctx);
  return readSketch({ ...feature, params: rebuilt as unknown as FeatureNode['params'] }) ?? sketch;
}

/**
 * Marks any offset curves that were removed or modified by a geometry replacement
 * (such as Trim or Extend) as broken so `regenerateOffsets` does not overwrite them.
 */
export function breakOffsetsForReplace(
  before: SketchRecord,
  after: {
    lines: readonly SketchLine[];
    circles: readonly SketchCircle[];
    arcs: readonly SketchArc[];
  },
  ctx: EvalContext,
): SketchOffsetRelation[] | undefined {
  const relations = before.offsets;
  if (!relations || relations.length === 0) return undefined;

  const afterLines = new Map(after.lines.map((l) => [l.id, l]));
  const afterCircles = new Map(after.circles.map((c) => [c.id, c]));
  const afterArcs = new Map(after.arcs.map((a) => [a.id, a]));
  const samePt = (a: [number, number], b: [number, number]) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4;

  const isOwnedBy = (id: string, relation: SketchOffsetRelation): boolean =>
    id.startsWith(`ofl_${relation.id}_`) || offsetCurveSource(id, [relation]) !== null;

  let anyChanged = false;
  const next = relations.map((relation) => {
    const added: string[] = [];
    const existingBroken = new Set(relation.brokenIds ?? []);

    for (const line of before.lines) {
      if (existingBroken.has(line.id) || !isOwnedBy(line.id, relation)) continue;
      const post = afterLines.get(line.id);
      if (!post) {
        added.push(line.id);
        continue;
      }
      const bUv = lineUv(line, ctx);
      const aUv = lineUv(post, ctx);
      if (!samePt(bUv.start, aUv.start) || !samePt(bUv.end, aUv.end)) {
        added.push(line.id);
      }
    }
    for (const circle of before.circles) {
      if (existingBroken.has(circle.id) || !isOwnedBy(circle.id, relation)) continue;
      const post = afterCircles.get(circle.id);
      if (!post) {
        added.push(circle.id);
        continue;
      }
      if (!samePt(circle.center, post.center) || String(circle.radius) !== String(post.radius)) {
        added.push(circle.id);
      }
    }
    for (const arc of before.arcs) {
      if (existingBroken.has(arc.id) || !isOwnedBy(arc.id, relation)) continue;
      const post = afterArcs.get(arc.id);
      if (!post) {
        added.push(arc.id);
        continue;
      }
      if (!samePt(arc.start, post.start) || !samePt(arc.end, post.end) || !samePt(arc.mid, post.mid)) {
        added.push(arc.id);
      }
    }

    if (added.length === 0) return relation;
    anyChanged = true;
    return {
      ...relation,
      brokenIds: [...new Set([...(relation.brokenIds ?? []), ...added])],
    };
  });

  return anyChanged ? next : relations;
}

export function regenerateOffsets(
  feature: FeatureNode,
  params: SketchParams,
  ctx: EvalContext,
): SketchParams {
  const relations = params.offsets ?? [];
  if (relations.length === 0) return params;
  const record = readSketch({
    ...feature,
    params: params as unknown as FeatureNode['params'],
  });
  if (!record) return params;
  const sources = sourceMap(record);

  const lines = params.lines.slice();
  const arcs = (params.arcs ?? []).slice();
  const circles = (params.circles ?? []).slice();
  // Generated entities are rebuilt from their definitions, so their cached entity
  // records must go; this rebuild writes the new ones back without solving again.
  const entities: Record<string, SketchEntity> | undefined = params.entities ? { ...params.entities } : undefined;
  const solved = { ...(params.solved ?? {}) };
  let changed = false;

  const dropExisting = (id: string) => {
    let dropped = false;
    const lineIndex = lines.findIndex((line) => line.id === id);
    if (lineIndex >= 0) {
      lines.splice(lineIndex, 1);
      dropped = true;
    }
    const arcIndex = arcs.findIndex((arc) => arc.id === id);
    if (arcIndex >= 0) {
      arcs.splice(arcIndex, 1);
      dropped = true;
    }
    const circleIndex = circles.findIndex((circle) => circle.id === id);
    if (circleIndex >= 0) {
      circles.splice(circleIndex, 1);
      dropped = true;
    }
    return dropped;
  };

  const dropByPrefix = (prefix: string, broken?: ReadonlySet<string>) => {
    const isBrokenKey = (key: string): boolean => {
      if (!broken || broken.size === 0) return false;
      if (broken.has(key)) return true;
      for (const bid of broken) {
        if (key.startsWith(`${bid}_`)) return true;
      }
      return false;
    };
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i].id.startsWith(prefix) && !isBrokenKey(lines[i].id)) {
        lines.splice(i, 1);
        changed = true;
      }
    }
    for (let i = arcs.length - 1; i >= 0; i -= 1) {
      if (arcs[i].id.startsWith(prefix) && !isBrokenKey(arcs[i].id)) {
        arcs.splice(i, 1);
        changed = true;
      }
    }
    for (let i = circles.length - 1; i >= 0; i -= 1) {
      if (circles[i].id.startsWith(prefix) && !isBrokenKey(circles[i].id)) {
        circles.splice(i, 1);
        changed = true;
      }
    }
    if (entities) {
      for (const key of Object.keys(entities)) {
        if (key.startsWith(prefix) && !isBrokenKey(key)) {
          delete entities[key];
          changed = true;
        }
      }
    }
    for (const key of Object.keys(solved)) {
      if (key.startsWith(prefix) && !isBrokenKey(key)) {
        delete solved[key];
        changed = true;
      }
    }
  };

  for (const relation of relations) {
    const dimension1 = relation.dimensionId ? params.dimensions?.[relation.dimensionId] : undefined;
    const value1 = offsetDistanceMm(dimension1, relation.distance, ctx);
    if (value1 == null) continue;
    const signed1 = (relation.sense1 === -1 ? -1 : 1) * value1;
    let signed2 = signed1;
    if (relation.mode === 'twoSides') {
      const dimension2 = relation.dimension2Id ? params.dimensions?.[relation.dimension2Id] : undefined;
      const value2 = offsetDistanceMm(dimension2, relation.distance2 ?? relation.distance, ctx);
      if (value2 == null) continue;
      // Same argument the command passed on the way in, with the dimension as its size.
      signed2 = (relation.sense2 === -1 ? -1 : 1) * value2;
    }

    if (relation.outlineIndex != null) {
      const loop = record.outline[relation.outlineIndex];
      if (!loop) continue;
      const broken = new Set(relation.brokenIds ?? []);
      dropByPrefix(`ofl_${relation.id}_`, broken);
      const part1 = computeOffsetForMode(
        record,
        { kind: 'outline', index: relation.outlineIndex },
        'oneSide',
        signed1,
        signed1,
        ctx,
      );
      const side1 = collectOutlineSide(relation.id, 1, part1, loop, ctx);
      const kept1Lines = side1.lines.filter((item) => !broken.has(item.id));
      const kept1Arcs = side1.arcs.filter((item) => !broken.has(item.id));
      const kept1Circles = side1.circles.filter((item) => !broken.has(item.id));
      lines.push(...kept1Lines);
      arcs.push(...kept1Arcs);
      circles.push(...kept1Circles);
      if (kept1Lines.length + kept1Arcs.length + kept1Circles.length > 0) changed = true;

      if (relation.mode === 'symmetric' || relation.mode === 'twoSides') {
        const d2 = relation.mode === 'symmetric' ? -signed1 : -signed2;
        const part2 = computeOffsetForMode(
          record,
          { kind: 'outline', index: relation.outlineIndex },
          'oneSide',
          d2,
          d2,
          ctx,
        );
        const side2 = collectOutlineSide(relation.id, 2, part2, loop, ctx);
        const kept2Lines = side2.lines.filter((item) => !broken.has(item.id));
        const kept2Arcs = side2.arcs.filter((item) => !broken.has(item.id));
        const kept2Circles = side2.circles.filter((item) => !broken.has(item.id));
        lines.push(...kept2Lines);
        arcs.push(...kept2Arcs);
        circles.push(...kept2Circles);
        if (kept2Lines.length + kept2Arcs.length + kept2Circles.length > 0) changed = true;
      }
      continue;
    }

    const broken = new Set(relation.brokenIds ?? []);
    dropByPrefix(`ofl_${relation.id}_`, broken);
    for (const group of offsetGroups(record, relation)) {
      const result = computeOffsetForMode(
        record,
        { kind: 'curves', ids: group },
        relation.mode,
        signed1,
        signed2,
        ctx,
      );
      if (!result) continue;
      const generated = collectGenerated(result, sources, ctx);

      for (const sourceId of group) {
        const entries = generated.get(sourceId) ?? [];
        for (const side of [1, 2] as OffsetSide[]) {
          const id = offsetCurveId(relation.id, sourceId, side);
          if (broken.has(id)) continue;
          const entry = entries.find((item) => (side === 1 ? item.side === 1 : item.side === -1));
          if (dropExisting(id)) changed = true;
          if (entities) {
            for (const key of Object.keys(entities)) {
              if (key === id || key.startsWith(`${id}_`)) {
                delete entities[key];
                changed = true;
              }
            }
          }
          if (!entry) continue;
          const entity = withId(entry.entity, id);
          if (isLine(entity)) lines.push(entity);
          else if (isCircle(entity)) circles.push(entity);
          else arcs.push(entity);
          changed = true;
        }
      }
    }
  }

  if (changed) placeOffsetGeometry(lines, arcs, circles, entities, solved, ctx);

  return changed ? { ...params, lines, arcs, circles, solved, ...(entities ? { entities } : {}) } : params;
}

/** Write solved positions for the offset curves this rebuild just placed. Existing lines are not moved. */
function placeOffsetGeometry(
  lines: readonly SketchLine[],
  arcs: readonly SketchArc[],
  circles: readonly SketchCircle[],
  entities: Record<string, SketchEntity> | undefined,
  solved: Record<string, number[]>,
  ctx: EvalContext,
): void {
  for (const line of lines) {
    if (!line.id.startsWith('ofl_')) continue;
    let uv: { start: [number, number]; end: [number, number] };
    try {
      uv = lineUv(line, ctx);
    } catch {
      continue;
    }
    const p1 = line.p1 ?? `${line.id}_p1`;
    const p2 = line.p2 ?? `${line.id}_p2`;
    solved[p1] = [uv.start[0], uv.start[1]];
    solved[p2] = [uv.end[0], uv.end[1]];
    solved[line.id] = [uv.start[0], uv.start[1], uv.end[0], uv.end[1]];
    if (!entities) continue;
    entities[p1] = { id: p1, kind: 'point', x: uv.start[0], y: uv.start[1], ownerId: line.id };
    entities[p2] = { id: p2, kind: 'point', x: uv.end[0], y: uv.end[1], ownerId: line.id };
    entities[line.id] = {
      id: line.id,
      kind: 'line',
      p1,
      p2,
      ...(line.construction ? { construction: true } : {}),
    };
  }
  for (const circle of circles) {
    if (!circle.id.startsWith('ofl_')) continue;
    let radius = 0;
    try {
      radius = lengthMm(circle.radius, ctx);
    } catch {
      continue;
    }
    const centerId = circle.centerId ?? `${circle.id}_c`;
    solved[centerId] = [circle.center[0], circle.center[1]];
    solved[circle.id] = [circle.center[0], circle.center[1], radius];
    if (!entities) continue;
    entities[centerId] = {
      id: centerId,
      kind: 'point',
      x: circle.center[0],
      y: circle.center[1],
      ownerId: circle.id,
    };
    entities[circle.id] = {
      id: circle.id,
      kind: 'circle',
      center: centerId,
      radius,
      ...(circle.construction ? { construction: true } : {}),
    };
  }
  for (const arc of arcs) {
    if (!arc.id.startsWith('ofl_')) continue;
    const p1 = arc.p1 ?? `${arc.id}_p1`;
    const p2 = arc.p2 ?? `${arc.id}_p2`;
    const centerId = arc.centerId ?? `${arc.id}_c`;
    solved[p1] = [arc.start[0], arc.start[1]];
    solved[p2] = [arc.end[0], arc.end[1]];
    if (!entities) continue;
    entities[p1] = { id: p1, kind: 'point', x: arc.start[0], y: arc.start[1], ownerId: arc.id };
    entities[p2] = { id: p2, kind: 'point', x: arc.end[0], y: arc.end[1], ownerId: arc.id };
    const previous = entities[arc.id];
    entities[arc.id] = {
      id: arc.id,
      kind: 'arc',
      center: centerId,
      p1,
      p2,
      radius: previous?.kind === 'arc' ? previous.radius : 0,
      startAngle: previous?.kind === 'arc' ? previous.startAngle : 0,
      endAngle: previous?.kind === 'arc' ? previous.endAngle : 0,
      ccw: previous?.kind === 'arc' ? previous.ccw : true,
      ...(arc.construction ? { construction: true } : {}),
    };
  }
}
