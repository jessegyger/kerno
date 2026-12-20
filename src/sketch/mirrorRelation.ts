/**
 * A sketch mirror kept as a recipe, the same way a fillet or a pattern is.
 *
 * The original sketch solves first, then patterns rebuild, then fillets and
 * chamfers, then each mirror runs in the order it was made. A mirror of a
 * pattern's original is rebuilt on every linked copy, including the fillets
 * and chamfers that sit on those curves. Copies carry no constraints.
 * Dragging one copy breaks only that copy out.
 *
 * Saved mirrors that were baked before this record existed have no entry.
 * They stay as they are.
 */
import type { DocumentModel } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm } from '../core/expressions/parameters';
import { fitArc } from './arc';
import type { SketchEntity } from './constraints';
import { cornerDisplayTitle, cornerKindIndex } from './cornerRelation';
import { reflectPoint2D } from './mirror';
import {
  lineUv,
  type SketchArc,
  type SketchCircle,
  type SketchLine,
  type SketchMirrorRelation,
  type SketchParams,
  type SketchRecord,
  type SketchSpline,
} from './model';
import { useSelectionStore } from '../session/selection';
import type { MirrorPreviewShape } from './mirror';

const MARK = '::';

export function mirrorGeneratedId(relationId: string, sourceId: string): string {
  return `mcopy_${relationId}${MARK}${sourceId}`;
}

export function mirrorPrefix(relationId: string): string {
  return `mcopy_${relationId}${MARK}`;
}

export function mirrorDisplayTitle(index: number): string {
  return `Mirror ${Math.max(1, index)}`;
}

export function mirrorIndex(relations: readonly SketchMirrorRelation[], relationId: string): number {
  const index = relations.findIndex((item) => item.id === relationId);
  return index < 0 ? 1 : index + 1;
}

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

function patternSource(id: string): string | null {
  if (!id.startsWith('pcopy_')) return null;
  const mark = id.indexOf(MARK);
  if (mark < 0) return null;
  const source = id.slice(mark + MARK.length);
  return source.length > 0 ? source : null;
}

function ultimateSource(id: string): string {
  let current = id;
  for (;;) {
    const next = patternSource(current);
    if (!next) return current;
    current = next;
  }
}

function siblingCopyId(copyId: string, fromSource: string, toSource: string): string | null {
  if (!copyId.startsWith('pcopy_')) return null;
  const mark = copyId.indexOf(MARK);
  if (mark < 0) return null;
  const source = copyId.slice(mark + MARK.length);
  if (source === fromSource) return copyId.slice(0, mark + MARK.length) + toSource;
  const tail = `${MARK}${fromSource}`;
  if (source.endsWith(tail)) {
    return copyId.slice(0, mark + MARK.length) + source.slice(0, -fromSource.length) + toSource;
  }
  return null;
}

/** The two lines a fillet or chamfer was cut from, when `curveId` is that corner. */
function cornerParents(curveId: string): [string, string] | null {
  if (!curveId.startsWith('ccopy_')) return null;
  const mark = curveId.indexOf(MARK);
  if (mark < 0) return null;
  const rest = curveId.slice(mark + MARK.length);
  if (rest.startsWith('repl::')) return null;
  const bar = rest.indexOf('|');
  if (bar <= 0) return null;
  const left = rest.slice(0, bar);
  const right = rest.slice(bar + 1);
  if (!left || !right) return null;
  return [left, right];
}

function curveIdsOf(params: SketchParams): string[] {
  return [
    ...params.lines.map((line) => line.id),
    ...(params.circles ?? []).map((circle) => circle.id),
    ...(params.arcs ?? []).map((arc) => arc.id),
    ...(params.splines ?? []).map((spline) => spline.id),
  ];
}

function brokenPatternCopies(params: SketchParams): Set<string> {
  const ids = new Set<string>();
  for (const pattern of params.patterns ?? []) {
    for (const id of pattern.brokenIds ?? []) ids.add(id);
  }
  return ids;
}

interface MirrorPair {
  sourceId: string;
  axisId: string;
}

/** The stored curves, plus the same curve on every linked pattern copy. */
export function expandMirrorPairs(params: SketchParams, relation: SketchMirrorRelation): MirrorPair[] {
  const present = new Set(curveIdsOf(params));
  const brokenCopies = brokenPatternCopies(params);
  const brokenMirror = new Set(relation.brokenIds ?? []);
  const out: MirrorPair[] = [];
  const seen = new Set<string>();
  const add = (sourceId: string, axisId: string) => {
    if (!present.has(sourceId) || !present.has(axisId)) return;
    if (sourceId === axisId) return;
    if (brokenCopies.has(sourceId) || brokenCopies.has(axisId)) return;
    const id = mirrorGeneratedId(relation.id, sourceId);
    if (brokenMirror.has(id) || seen.has(id)) return;
    seen.add(id);
    out.push({ sourceId, axisId });
  };
  const axisFor = (curveId: string): string => {
    if (!curveId.startsWith('pcopy_')) return relation.axisLineId;
    const sibling = siblingCopyId(curveId, ultimateSource(curveId), relation.axisLineId);
    if (sibling && present.has(sibling) && !brokenCopies.has(sibling)) return sibling;
    return relation.axisLineId;
  };
  const curves = curveIdsOf(params);
  for (const sourceId of relation.curveIds) {
    if (sourceId === relation.axisLineId) continue;
    add(sourceId, axisFor(sourceId));
    if (sourceId.startsWith('pcopy_') || sourceId.startsWith('mcopy_')) continue;
    for (const id of curves) {
      if (id === sourceId || ultimateSource(id) !== sourceId) continue;
      add(id, axisFor(id));
    }
  }
  const mirrored = new Set(out.map((pair) => pair.sourceId));
  for (const id of curves) {
    const parents = cornerParents(id);
    if (!parents) continue;
    if (!mirrored.has(parents[0]) && !mirrored.has(parents[1])) continue;
    const basis =
      parents.find((item) => mirrored.has(item) && item.startsWith('pcopy_')) ??
      parents.find((item) => mirrored.has(item)) ??
      parents[0];
    add(id, axisFor(basis));
  }
  return out;
}

export function mirrorMemberIds(params: SketchParams | SketchRecord, relation: SketchMirrorRelation): string[] {
  const prefix = mirrorPrefix(relation.id);
  return curveIdsOf(params as unknown as SketchParams).filter((id) => id.startsWith(prefix));
}

export function selectMirrorGeometry(sketch: SketchRecord, relation: SketchMirrorRelation): void {
  const selection = useSelectionStore.getState();
  selection.selectFeature(null);
  selection.setCurves(
    mirrorMemberIds(sketch, relation).map((lineId) => ({
      kind: 'line' as const,
      sketchId: sketch.id,
      lineId,
    })),
  );
}

function writePoint(
  entities: Record<string, SketchEntity>,
  solved: Record<string, number[]>,
  id: string,
  uv: [number, number],
  ownerId: string,
) {
  entities[id] = { id, kind: 'point', x: round6(uv[0]), y: round6(uv[1]), ownerId };
  solved[id] = [round6(uv[0]), round6(uv[1])];
}

function lineEnds(
  params: SketchParams,
  line: SketchLine,
  ctx: EvalContext,
): { a: [number, number]; b: [number, number] } | null {
  const ent = params.entities?.[line.id];
  const p1 = ent?.kind === 'line' ? ent.p1 : line.p1 ?? `${line.id}_p1`;
  const p2 = ent?.kind === 'line' ? ent.p2 : line.p2 ?? `${line.id}_p2`;
  const s1 = params.solved?.[p1];
  const s2 = params.solved?.[p2];
  if (s1 && s2 && s1.length >= 2 && s2.length >= 2) return { a: [s1[0], s1[1]], b: [s2[0], s2[1]] };
  try {
    const uv = lineUv(line, ctx);
    return { a: uv.start, b: uv.end };
  } catch {
    return null;
  }
}

function circleLive(
  params: SketchParams,
  circle: SketchCircle,
  ctx: EvalContext,
): { center: [number, number]; radius: number } | null {
  const solved = params.solved?.[circle.id];
  if (solved && solved.length >= 3 && solved[2] > 1e-6) {
    return { center: [solved[0], solved[1]], radius: solved[2] };
  }
  const circleEnt = params.entities?.[circle.id];
  const centerId = circle.centerId ?? (circleEnt?.kind === 'circle' ? circleEnt.center : `${circle.id}_c`);
  const centerSolved = params.solved?.[centerId];
  let radius = 0;
  try {
    radius = lengthMm(circle.radius, ctx);
  } catch {
    radius = 0;
  }
  const center = centerSolved && centerSolved.length >= 2 ? [centerSolved[0], centerSolved[1]] as [number, number] : circle.center;
  if (radius <= 1e-6) return null;
  return { center, radius };
}

function axisEnds(params: SketchParams, axisId: string, ctx: EvalContext): { a: [number, number]; b: [number, number] } | null {
  const line = params.lines.find((item) => item.id === axisId);
  if (!line) return null;
  const ends = lineEnds(params, line, ctx);
  if (!ends) return null;
  if (Math.hypot(ends.b[0] - ends.a[0], ends.b[1] - ends.a[1]) < 1e-6) return null;
  return ends;
}

interface BuiltMirror {
  lines: SketchLine[];
  circles: SketchCircle[];
  arcs: SketchArc[];
  splines: SketchSpline[];
  entities: Record<string, SketchEntity>;
  solved: Record<string, number[]>;
}

function buildOne(params: SketchParams, relation: SketchMirrorRelation, ctx: EvalContext): BuiltMirror {
  const lines: SketchLine[] = [];
  const circles: SketchCircle[] = [];
  const arcs: SketchArc[] = [];
  const splines: SketchSpline[] = [];
  const entities: Record<string, SketchEntity> = {};
  const solved: Record<string, number[]> = {};
  for (const pair of expandMirrorPairs(params, relation)) {
    const axis = axisEnds(params, pair.axisId, ctx);
    if (!axis) continue;
    const id = mirrorGeneratedId(relation.id, pair.sourceId);
    const line = params.lines.find((item) => item.id === pair.sourceId);
    if (line) {
      const ends = lineEnds(params, line, ctx);
      if (!ends) continue;
      const a = reflectPoint2D(ends.a, axis.a, axis.b);
      const b = reflectPoint2D(ends.b, axis.a, axis.b);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const p1 = `${id}_p1`;
      const p2 = `${id}_p2`;
      writePoint(entities, solved, p1, a, id);
      writePoint(entities, solved, p2, b, id);
      lines.push({
        id,
        start: [round6(a[0]), round6(a[1])],
        length: `${round6(len)} mm`,
        angle: `${round6((Math.atan2(dy, dx) * 180) / Math.PI)} deg`,
        ...(line.construction ? { construction: true } : {}),
        p1,
        p2,
      });
      entities[id] = {
        id,
        kind: 'line',
        p1,
        p2,
        ...(line.construction ? { construction: true } : {}),
      };
      continue;
    }
    const circle = params.circles?.find((item) => item.id === pair.sourceId);
    if (circle) {
      const live = circleLive(params, circle, ctx);
      if (!live) continue;
      const center = reflectPoint2D(live.center, axis.a, axis.b);
      const centerId = `${id}_c`;
      writePoint(entities, solved, centerId, center, id);
      circles.push({
        id,
        center: [round6(center[0]), round6(center[1])],
        radius: `${round6(live.radius)} mm`,
        ...(circle.construction ? { construction: true } : {}),
        centerId,
      });
      entities[id] = {
        id,
        kind: 'circle',
        center: centerId,
        radius: live.radius,
        ...(circle.construction ? { construction: true } : {}),
      };
      solved[id] = [round6(center[0]), round6(center[1]), round6(live.radius)];
      continue;
    }
    const arc = params.arcs?.find((item) => item.id === pair.sourceId);
    if (arc) {
      const start = reflectPoint2D(arc.start, axis.a, axis.b);
      const end = reflectPoint2D(arc.end, axis.a, axis.b);
      const mid = reflectPoint2D(arc.mid, axis.a, axis.b);
      const fitted = fitArc(start, end, mid);
      if (!fitted) continue;
      const p1 = `${id}_p1`;
      const p2 = `${id}_p2`;
      const centerId = `${id}_c`;
      writePoint(entities, solved, p1, start, id);
      writePoint(entities, solved, p2, end, id);
      writePoint(entities, solved, centerId, fitted.center, id);
      const ccw = fitted.endAng >= fitted.startAng;
      arcs.push({
        id,
        start: [round6(start[0]), round6(start[1])],
        end: [round6(end[0]), round6(end[1])],
        mid: [round6(mid[0]), round6(mid[1])],
        ...(arc.construction ? { construction: true } : {}),
        p1,
        p2,
        centerId,
      });
      entities[id] = {
        id,
        kind: 'arc',
        p1,
        p2,
        center: centerId,
        radius: fitted.radius,
        startAngle: fitted.startAng,
        endAngle: fitted.endAng,
        ccw,
        ...(arc.construction ? { construction: true } : {}),
      };
      solved[id] = [round6(fitted.center[0]), round6(fitted.center[1]), round6(fitted.radius), fitted.startAng, fitted.endAng];
      continue;
    }
    const spline = params.splines?.find((item) => item.id === pair.sourceId);
    if (spline) {
      const points = spline.points.map((pt) => reflectPoint2D(pt, axis.a, axis.b));
      const ptIds = points.map((_, index) => `${id}_pt_${index}`);
      points.forEach((pt, index) => writePoint(entities, solved, ptIds[index], pt, id));
      splines.push({
        id,
        points: points.map((pt) => [round6(pt[0]), round6(pt[1])] as [number, number]),
        ...(spline.closed ? { closed: true } : {}),
        ...(spline.construction ? { construction: true } : {}),
        ptIds,
      });
      entities[id] = {
        id,
        kind: 'spline',
        ptIds,
        ...(spline.closed ? { closed: true } : {}),
        ...(spline.construction ? { construction: true } : {}),
      };
    }
  }
  return { lines, circles, arcs, splines, entities, solved };
}

function isMirrorId(id: string, relations: readonly SketchMirrorRelation[]): boolean {
  return relations.some((relation) => id.startsWith(mirrorPrefix(relation.id)));
}

/** Drop linked mirror copies. A copy the user edited stays. */
export function stripMirrorCopies(params: SketchParams): SketchParams {
  const relations = params.mirrors ?? [];
  if (relations.length === 0) return params;
  const broken = new Set(relations.flatMap((relation) => relation.brokenIds ?? []));
  const keepPoints = new Set<string>();
  for (const id of curveIdsOf(params)) {
    if (!broken.has(id)) continue;
    for (const pointId of pointIdsOf(params, id)) keepPoints.add(pointId);
  }
  const strip = (id: string) => isMirrorId(id, relations) && !broken.has(id) && !keepPoints.has(id);
  const entities = params.entities ? { ...params.entities } : undefined;
  const solved = params.solved ? { ...params.solved } : undefined;
  if (entities) {
    for (const id of Object.keys(entities)) {
      if (strip(id)) delete entities[id];
    }
  }
  if (solved) {
    for (const id of Object.keys(solved)) {
      if (strip(id)) delete solved[id];
    }
  }
  return {
    ...params,
    lines: params.lines.filter((line) => !strip(line.id)),
    circles: (params.circles ?? []).filter((circle) => !strip(circle.id)),
    arcs: (params.arcs ?? []).filter((arc) => !strip(arc.id)),
    splines: (params.splines ?? []).filter((spline) => !strip(spline.id)),
    ...(entities ? { entities } : {}),
    ...(solved ? { solved } : {}),
    mirrors: relations,
  };
}

function absorb(params: SketchParams, built: BuiltMirror): SketchParams {
  return {
    ...params,
    lines: [...params.lines, ...built.lines],
    circles: [...(params.circles ?? []), ...built.circles],
    arcs: [...(params.arcs ?? []), ...built.arcs],
    splines: [...(params.splines ?? []), ...built.splines],
    entities: { ...(params.entities ?? {}), ...built.entities },
    solved: { ...(params.solved ?? {}), ...built.solved },
  };
}

/** Rebuild every mirror from the sketch as it stands. Earlier mirrors are rebuilt first. */
export function regenerateMirrors(params: SketchParams, ctx: EvalContext): SketchParams {
  const relations = params.mirrors ?? [];
  if (relations.length === 0) return params;
  let current = stripMirrorCopies(params);
  for (const relation of relations) {
    current = absorb(current, buildOne(current, relation, ctx));
  }
  return { ...current, mirrors: relations };
}

export function withRegeneratedMirrors(
  params: SketchParams,
  mirrors: SketchParams['mirrors'],
  ctx: EvalContext,
): SketchParams {
  const list = mirrors ?? params.mirrors;
  if (!list?.length) return mirrors ? { ...params, mirrors } : params;
  return regenerateMirrors({ ...params, mirrors: list }, ctx);
}

function pointIdsOf(params: SketchParams, curveId: string): string[] {
  const ent = params.entities?.[curveId];
  if (ent?.kind === 'line') return [ent.p1, ent.p2];
  if (ent?.kind === 'circle') return [ent.center];
  if (ent?.kind === 'arc') return [ent.p1, ent.p2, ent.center];
  if (ent?.kind === 'spline') return [...ent.ptIds];
  const line = params.lines.find((item) => item.id === curveId);
  if (line?.p1 && line.p2) return [line.p1, line.p2];
  const circle = params.circles?.find((item) => item.id === curveId);
  if (circle?.centerId) return [circle.centerId];
  const arc = params.arcs?.find((item) => item.id === curveId);
  if (arc) return [arc.p1, arc.p2, arc.centerId].filter((id): id is string => Boolean(id));
  const spline = params.splines?.find((item) => item.id === curveId);
  return spline?.ptIds ? [...spline.ptIds] : [];
}

/** Dragging one mirrored copy breaks only that copy. Dragging it with its source keeps it linked. */
export function prepareMirrorDrag(params: SketchParams, pointIds: readonly string[]): SketchParams {
  const relations = params.mirrors ?? [];
  if (relations.length === 0 || pointIds.length === 0) return params;
  const dragged = new Set(pointIds);
  let changed = false;
  const next = relations.map((relation) => {
    const added: string[] = [];
    const prefix = mirrorPrefix(relation.id);
    for (const curveId of curveIdsOf(params)) {
      if (!curveId.startsWith(prefix) || (relation.brokenIds ?? []).includes(curveId)) continue;
      const owned = pointIdsOf(params, curveId);
      if (!dragged.has(curveId) && !owned.some((id) => dragged.has(id))) continue;
      const sourceId = curveId.slice(prefix.length);
      const sourcePoints = pointIdsOf(params, sourceId);
      const draggingSource =
        dragged.has(sourceId) || (sourcePoints.length > 0 && sourcePoints.every((id) => dragged.has(id)));
      if (draggingSource) continue;
      added.push(curveId);
    }
    if (added.length === 0) return relation;
    changed = true;
    return { ...relation, brokenIds: [...new Set([...(relation.brokenIds ?? []), ...added])] };
  });
  return changed ? { ...params, mirrors: next } : params;
}

function plannedIds(params: SketchParams, relation: SketchMirrorRelation): Set<string> {
  return new Set(expandMirrorPairs(params, relation).map((pair) => mirrorGeneratedId(relation.id, pair.sourceId)));
}

function generatedGoingAway(
  params: SketchParams,
  previous: SketchMirrorRelation,
  next: SketchMirrorRelation | null,
): string[] {
  const prefix = mirrorPrefix(previous.id);
  const broken = new Set(previous.brokenIds ?? []);
  const present = curveIdsOf(params).filter((id) => id.startsWith(prefix) && !broken.has(id));
  if (!next) return present;
  const kept = plannedIds(params, next);
  return present.filter((id) => !kept.has(id));
}

/**
 * Refuse an edit that would delete a curve a later pattern, fillet, chamfer, or
 * feature still points at. The caller leaves the document unchanged by throwing.
 */
export function assertMirrorConsumers(
  doc: DocumentModel,
  sketchId: string,
  removed: readonly string[],
  patterns: SketchParams['patterns'],
  corners: SketchParams['cornerRelations'],
  mirrors: readonly SketchMirrorRelation[],
): void {
  const gone = new Set(removed);
  if (gone.size === 0) return;
  for (const pattern of patterns ?? []) {
    if (pattern.sourceIds.some((id) => gone.has(id))) {
      throw new Error('A later pattern uses geometry this edit removed.');
    }
  }
  for (const relation of corners ?? []) {
    if (relation.corners.some((corner) => gone.has(corner.line1Id) || gone.has(corner.line2Id))) {
      const title = cornerDisplayTitle(relation.kind, cornerKindIndex(corners ?? [], relation.id));
      throw new Error(`${title} uses geometry this edit removed.`);
    }
  }
  for (const relation of mirrors) {
    if (relation.curveIds.some((id) => gone.has(id)) || gone.has(relation.axisLineId)) {
      throw new Error(`${mirrorDisplayTitle(mirrorIndex(mirrors, relation.id))} uses geometry this edit removed.`);
    }
  }
  const index = doc.features.findIndex((feature) => feature.id === sketchId);
  for (let i = index + 1; i < doc.features.length; i += 1) {
    const feature = doc.features[i];
    const blob = JSON.stringify(feature.params ?? {});
    for (const id of gone) {
      if (!blob.includes(`"${id}"`)) continue;
      throw new Error(`${feature.name || feature.type} uses geometry this edit removed.`);
    }
  }
}

export function upsertMirrorRelation(
  list: readonly SketchMirrorRelation[],
  relation: SketchMirrorRelation,
): SketchMirrorRelation[] {
  const previous = list.find((item) => item.id === relation.id);
  const brokenIds = [...new Set([...(previous?.brokenIds ?? []), ...(relation.brokenIds ?? [])])];
  const stored: SketchMirrorRelation = brokenIds.length > 0 ? { ...relation, brokenIds } : relation;
  return previous ? list.map((item) => (item.id === stored.id ? stored : item)) : [...list, stored];
}

export function mirrorsRemovedBy(params: SketchParams, relation: SketchMirrorRelation): string[] {
  const previous = (params.mirrors ?? []).find((item) => item.id === relation.id);
  if (!previous) return [];
  return generatedGoingAway(params, previous, relation);
}

function mirrorParamsOf(sketch: SketchRecord): SketchParams {
  return {
    plane: sketch.plane,
    lines: sketch.lines,
    circles: sketch.circles,
    arcs: sketch.arcs,
    splines: sketch.splines,
    ...(sketch.ellipses.length ? { ellipses: sketch.ellipses } : {}),
    entities: sketch.entities,
    constraints: sketch.constraints,
    dimensions: sketch.dimensions,
    solved: sketch.solved,
    ...(sketch.placement ? { placement: sketch.placement } : {}),
    ...(sketch.outline.length ? { outline: sketch.outline } : {}),
    ...(sketch.outlineCurves?.length ? { outlineCurves: sketch.outlineCurves } : {}),
    ...(sketch.outlineState ? { outlineState: sketch.outlineState } : {}),
    ...(sketch.offsets?.length ? { offsets: sketch.offsets } : {}),
    ...(sketch.patterns?.length ? { patterns: sketch.patterns } : {}),
    ...(sketch.cornerRelations?.length ? { cornerRelations: sketch.cornerRelations } : {}),
    ...(sketch.mirrors?.length ? { mirrors: sketch.mirrors } : {}),
    ...(sketch.host ? { host: sketch.host } : {}),
  };
}

export function deleteMirrorRelation(doc: DocumentModel, sketch: SketchRecord, relationId: string): SketchParams {
  const params = mirrorParamsOf(sketch);
  const relations = params.mirrors ?? [];
  const relation = relations.find((item) => item.id === relationId);
  if (!relation) throw new Error(`No mirror '${relationId}' in '${sketch.name}'.`);
  const removed = generatedGoingAway(params, relation, null);
  const remaining = relations.filter((item) => item.id !== relationId);
  assertMirrorConsumers(doc, sketch.id, removed, params.patterns, params.cornerRelations, remaining);
  const stripped = stripMirrorCopies({ ...params, mirrors: [relation] });
  return {
    ...stripped,
    mirrors: remaining,
    patterns: params.patterns,
    cornerRelations: params.cornerRelations,
  };
}

/**
 * Turn one mirror into ordinary geometry. The copies stay where they are.
 * The recipe goes away. Other mirrors, patterns, fillets, and chamfers stay
 * linked. A copy that was already broken out is left as it is.
 */
export function unhookMirrorRelation(sketch: SketchRecord, relationId: string): SketchParams {
  const params = mirrorParamsOf(sketch);
  const relations = params.mirrors ?? [];
  if (!relations.some((item) => item.id === relationId)) {
    throw new Error(`No mirror '${relationId}' in '${sketch.name}'.`);
  }
  return { ...params, mirrors: relations.filter((item) => item.id !== relationId) };
}

/** Preview shapes for the open mirror tool, including pattern copies of the curves. */
export function previewMirrorShapes(
  params: SketchParams | SketchRecord,
  curveIds: readonly string[],
  axisLineId: string,
  ctx: EvalContext,
): MirrorPreviewShape[] {
  const sketch = params as unknown as SketchParams;
  const relation: SketchMirrorRelation = { id: 'preview', curveIds: [...curveIds], axisLineId };
  const shapes: MirrorPreviewShape[] = [];
  for (const pair of expandMirrorPairs(sketch, relation)) {
    const axis = axisEnds(sketch, pair.axisId, ctx);
    if (!axis) continue;
    const line = sketch.lines.find((item) => item.id === pair.sourceId);
    if (line) {
      const ends = lineEnds(sketch, line, ctx);
      if (!ends) continue;
      shapes.push({
        kind: 'line',
        a: reflectPoint2D(ends.a, axis.a, axis.b),
        b: reflectPoint2D(ends.b, axis.a, axis.b),
      });
      continue;
    }
    const circle = sketch.circles?.find((item) => item.id === pair.sourceId);
    if (circle) {
      const live = circleLive(sketch, circle, ctx);
      if (!live) continue;
      shapes.push({
        kind: 'circle',
        center: reflectPoint2D(live.center, axis.a, axis.b),
        radius: live.radius,
      });
      continue;
    }
    const arc = sketch.arcs?.find((item) => item.id === pair.sourceId);
    if (arc) {
      const start = reflectPoint2D(arc.start, axis.a, axis.b);
      const end = reflectPoint2D(arc.end, axis.a, axis.b);
      const mid = reflectPoint2D(arc.mid, axis.a, axis.b);
      const fitted = fitArc(start, end, mid);
      if (!fitted) continue;
      shapes.push({
        kind: 'arc',
        center: fitted.center,
        radius: fitted.radius,
        startAng: fitted.startAng,
        endAng: fitted.endAng,
      });
      continue;
    }
    const spline = sketch.splines?.find((item) => item.id === pair.sourceId);
    if (spline) {
      shapes.push({
        kind: 'polyline',
        points: spline.points.map((pt) => reflectPoint2D(pt, axis.a, axis.b)),
      });
    }
  }
  return shapes;
}
