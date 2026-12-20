/**
 * A rectangular or circular sketch pattern that stays linked to one original.
 *
 * The first shape is the original. The pattern stores count and spacing (and
 * the sweep angle for a circular pattern). After the original solves, the
 * copies that are still linked are rebuilt from it. Dragging one edge of a copy
 * resizes the original, so the corners stay joined and the recipe keeps the copy.
 * Dimensioning or constraining one copy, or moving it on its own, leaves that
 * copy out of the recipe. Moving every curve of the pattern keeps them linked.
 *
 * Saved sketches that were patterned before this record existed have no
 * `patterns` entry. Those copies stay loose geometry.
 */
import { mintId } from '../core/document/edit';
import { useSelectionStore } from '../session/selection';
import type { FeatureNode } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm } from '../core/expressions/parameters';
import type { DragTarget, SolveResult } from './solver';
import { ORIGIN_POINT_ID, type SketchEntity } from './constraints';
import {
  lineUv,
  readSketch,
  solveSketchParams,
  type SketchArc,
  type SketchCircle,
  type SketchLine,
  type SketchParams,
  type SketchPatternRelation,
  type SketchRecord,
  type SketchSpline,
} from './model';
import {
  inflateTrimmedLineDimensions,
  regenerateCornerRelations,
  restoreCornerRelations,
  shiftDragTargetsForRestore,
} from './cornerRelation';
import { stripMirrorCopies, withRegeneratedMirrors } from './mirrorRelation';
import { coincidentJoins, offsetCurveSource, regenerateOffsets } from './offsetRelation';
import type { OffsetPreviewShape } from './offset';
import { computePatternCircAngles, rotateUvAround } from './patternCirc';
import { computeSketchPathTransforms2d } from './patternPath';
import {
  computePatternAxisOffsets,
  computePatternSelectionOrigin,
  resolveBetweenAxisPair,
  type RectPatternAxes,
} from './patternRect';
import type { SketchMovePreview } from './sketchMove';
import { bboxOfLoops, type SketchText } from './text';

const COPY_MARK = '::';

export function patternCopyId(relationId: string, instanceKey: string, sourceId: string): string {
  return `pcopy_${relationId}_${instanceKey}${COPY_MARK}${sourceId}`;
}

export function patternCopyPrefix(relationId: string): string {
  return `pcopy_${relationId}_`;
}

/** Browser name. Numbered from 1 among patterns of the same kind, in list order. */
export function patternDisplayTitle(kind: 'rect' | 'circ' | 'path', index: number): string {
  const name =
    kind === 'circ' ? 'Circular pattern' : kind === 'path' ? 'Path pattern' : 'Rectangular pattern';
  return `${name} ${Math.max(1, index)}`;
}

export function patternKindIndex(patterns: readonly SketchPatternRelation[], patternId: string): number {
  const pattern = patterns.find((item) => item.id === patternId);
  if (!pattern) return 1;
  let index = 0;
  for (const item of patterns) {
    if (item.kind !== pattern.kind) continue;
    index += 1;
    if (item.id === patternId) return index;
  }
  return 1;
}

/** Original curves plus linked copies. A copy that broke out of the pattern is left out. */
export function patternMemberIds(sketch: SketchRecord, pattern: SketchPatternRelation): string[] {
  const broken = new Set(pattern.brokenIds ?? []);
  const prefix = patternCopyPrefix(pattern.id);
  const curveIds = new Set<string>([
    ...sketch.lines.map((line) => line.id),
    ...sketch.circles.map((circle) => circle.id),
    ...sketch.arcs.map((arc) => arc.id),
    ...sketch.splines.map((spline) => spline.id),
    ...(sketch.texts ?? []).map((text) => text.id),
  ]);
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (seen.has(id) || broken.has(id) || !curveIds.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const id of pattern.sourceIds) add(id);
  for (const id of curveIds) {
    if (id.startsWith(prefix)) add(id);
  }
  return ids;
}

/** Select the pattern's curves with the ordinary sketch highlight. */
export function selectPatternGeometry(sketch: SketchRecord, pattern: SketchPatternRelation): void {
  const selection = useSelectionStore.getState();
  selection.selectFeature(null);
  selection.setCurves(
    patternMemberIds(sketch, pattern).map((lineId) => ({
      kind: 'line',
      sketchId: sketch.id,
      lineId,
    })),
  );
}

/**
 * Source id encoded on a generated copy, or null when `id` is not a copy.
 * The source may itself be a copy, so the split is the first `::`, not the last.
 */
export function patternCopySourceId(id: string): string | null {
  if (!id.startsWith('pcopy_')) return null;
  const mark = id.indexOf(COPY_MARK);
  if (mark < 0) return null;
  const source = id.slice(mark + COPY_MARK.length);
  return source.length > 0 ? source : null;
}

export function isPatternCopyId(id: string): boolean {
  return patternCopySourceId(id) !== null;
}

/**
 * Source of a pattern copy that is still owned by its recipe.
 * A broken-out copy returns null so the drag moves that copy alone.
 */
export function linkedPatternDragTarget(sketch: SketchRecord, id: string): string | null {
  const source = patternCopySourceId(id);
  if (!source) return null;
  const mark = id.indexOf(COPY_MARK);
  const head = id.slice(0, mark);
  for (const relation of sketch.patterns ?? []) {
    if (!head.startsWith(patternCopyPrefix(relation.id))) continue;
    const curveSource = source.replace(/_(p1|p2|c)$/, '');
    const curveId = `${head}${COPY_MARK}${curveSource}`;
    const broken = relation.brokenIds ?? [];
    if (broken.includes(curveId) || broken.includes(id)) return null;
    return source;
  }
  return null;
}

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

function clampCount(count: number | undefined, fallback = 1): number {
  if (count == null || !Number.isFinite(count)) return fallback;
  return Math.max(1, Math.min(100, Math.round(count)));
}

function solvedPt(
  sketch: SketchRecord,
  ptId: string | undefined,
  fallback: [number, number],
): [number, number] {
  if (ptId) {
    const solved = sketch.solved[ptId];
    if (solved && solved.length >= 2) return [solved[0], solved[1]];
    const ent = sketch.entities[ptId];
    if (ent?.kind === 'point') return [ent.x, ent.y];
  }
  return fallback;
}

function liveLineEndpoints(
  sketch: SketchRecord,
  line: SketchLine,
  ctx: EvalContext,
): [[number, number], [number, number]] {
  const fallback = lineUv(line, ctx);
  const p1 = solvedPt(sketch, line.p1 ?? `${line.id}_p1`, fallback.start);
  const p2 = solvedPt(sketch, line.p2 ?? `${line.id}_p2`, fallback.end);
  return [p1, p2];
}

function liveCircle(
  sketch: SketchRecord,
  circle: SketchCircle,
  ctx: EvalContext,
): { center: [number, number]; radius: number } {
  const center = solvedPt(sketch, circle.centerId ?? `${circle.id}_c`, circle.center);
  const solvedR = sketch.solved[circle.id]?.[2];
  let radius = typeof solvedR === 'number' && Number.isFinite(solvedR) ? solvedR : NaN;
  if (!Number.isFinite(radius)) {
    try {
      radius = lengthMm(circle.radius, ctx);
    } catch {
      radius = Number(circle.radius) || 1;
    }
  }
  return { center, radius };
}

function liveArc(
  sketch: SketchRecord,
  arc: SketchArc,
): { start: [number, number]; end: [number, number]; mid: [number, number] } {
  const start = solvedPt(sketch, arc.p1 ?? `${arc.id}_p1`, arc.start);
  const end = solvedPt(sketch, arc.p2 ?? `${arc.id}_p2`, arc.end);
  return { start, end, mid: arc.mid };
}

function liveSplinePoints(sketch: SketchRecord, spline: SketchSpline): [number, number][] {
  const ent = sketch.entities[spline.id];
  const ptIds =
    ent?.kind === 'spline'
      ? ent.ptIds
      : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
  return spline.points.map((pt, i) => solvedPt(sketch, ptIds[i], pt));
}

interface PatternInstance {
  key: string;
  /** Radians this copy is spun, on top of the text's own angle. Rectangular copies stay at 0. */
  spin?: number;
  map: (uv: [number, number]) => [number, number];
}

function rectInstances(axes: RectPatternAxes): PatternInstance[] {
  const count1 = clampCount(axes.count1);
  const count2 = clampCount(axes.count2);
  const spacing1 = Number.isFinite(axes.spacing1) ? axes.spacing1 : 0;
  const spacing2 = Number.isFinite(axes.spacing2) ? axes.spacing2 : 0;
  const len1 = Math.hypot(axes.dir1[0], axes.dir1[1]) || 1;
  const len2 = Math.hypot(axes.dir2[0], axes.dir2[1]) || 1;
  const d1x = axes.dir1[0] / len1;
  const d1y = axes.dir1[1] / len1;
  const d2x = axes.dir2[0] / len2;
  const d2y = axes.dir2[1] / len2;
  const instances: PatternInstance[] = [];
  for (let i = 0; i < count1; i += 1) {
    for (let j = 0; j < count2; j += 1) {
      if (i === 0 && j === 0) continue;
      const du = i * spacing1 * d1x + j * spacing2 * d2x;
      const dv = i * spacing1 * d1y + j * spacing2 * d2y;
      if (Math.hypot(du, dv) < 1e-6) continue;
      const stepU = round6(du);
      const stepV = round6(dv);
      instances.push({
        key: `a${i}b${j}`,
        map: (uv) => [round6(uv[0] + stepU), round6(uv[1] + stepV)],
      });
    }
  }
  return instances;
}

function circInstances(relation: SketchPatternRelation): PatternInstance[] {
  const center = relation.center ?? [0, 0];
  const angles = computePatternCircAngles(
    relation.count ?? 1,
    relation.circType ?? 'full',
    relation.angle ?? 360,
    Boolean(relation.flip),
  );
  return angles.map((rad, index) => ({
    key: `k${index + 1}`,
    spin: rad,
    map: (uv) => rotateUvAround(uv, center, rad),
  }));
}

function copyPatternText(
  text: SketchText,
  map: (uv: [number, number]) => [number, number],
  id: string,
  spin: number,
): SketchText {
  const contours = text.contours.map((loop) => loop.map((point) => map(point)));
  const origin = map(text.origin);
  return {
    ...text,
    id,
    origin,
    contours,
    bbox: bboxOfLoops(contours),
    angle: text.angle + spin,
  };
}

interface BuiltCopies {
  lines: SketchLine[];
  circles: SketchCircle[];
  arcs: SketchArc[];
  splines: SketchSpline[];
  texts: SketchText[];
  entities: Record<string, SketchEntity>;
  solved: Record<string, number[]>;
  createdIds: string[];
}

function buildCopies(
  sketch: SketchRecord,
  relation: SketchPatternRelation,
  instances: PatternInstance[],
  ctx: EvalContext,
): BuiltCopies {
  const lines: SketchLine[] = [];
  const circles: SketchCircle[] = [];
  const arcs: SketchArc[] = [];
  const splines: SketchSpline[] = [];
  const texts: SketchText[] = [];
  const entities: Record<string, SketchEntity> = {};
  const solved: Record<string, number[]> = {};
  const createdIds: string[] = [];
  const selected = new Set(relation.sourceIds);
  const broken = new Set(relation.brokenIds ?? []);

  for (const instance of instances) {
    const pointMap = new Map<string, string>();
    const mapPoint = (oldPtId: string | undefined, uv: [number, number], localKey: string): string => {
      const sourceKey = oldPtId && oldPtId !== ORIGIN_POINT_ID ? oldPtId : localKey;
      const cached = pointMap.get(sourceKey);
      if (cached) return cached;
      const newPtId = patternCopyId(relation.id, instance.key, sourceKey);
      const moved = instance.map(uv);
      pointMap.set(sourceKey, newPtId);
      entities[newPtId] = {
        id: newPtId,
        kind: 'point',
        x: moved[0],
        y: moved[1],
        ownerId: newPtId,
      };
      solved[newPtId] = [moved[0], moved[1]];
      return newPtId;
    };

    for (const line of sketch.lines) {
      if (!selected.has(line.id)) continue;
      const [a, b] = liveLineEndpoints(sketch, line, ctx);
      const ma = instance.map(a);
      const mb = instance.map(b);
      const len = Math.hypot(mb[0] - ma[0], mb[1] - ma[1]);
      if (len < 1e-6) continue;
      const newId = patternCopyId(relation.id, instance.key, line.id);
      if (broken.has(newId)) continue;
      createdIds.push(newId);
      const p1 = mapPoint(line.p1 ?? `${line.id}_p1`, a, `${line.id}_p1`);
      const p2 = mapPoint(line.p2 ?? `${line.id}_p2`, b, `${line.id}_p2`);
      const angleDeg = round6((Math.atan2(mb[1] - ma[1], mb[0] - ma[0]) * 180) / Math.PI);
      lines.push({
        id: newId,
        start: ma,
        length: `${round6(len)} mm`,
        angle: `${angleDeg} deg`,
        ...(line.construction ? { construction: true } : {}),
        p1,
        p2,
      });
      entities[newId] = {
        id: newId,
        kind: 'line',
        p1,
        p2,
        ...(line.construction ? { construction: true } : {}),
      };
      if (entities[p1]?.kind === 'point') entities[p1] = { ...entities[p1], ownerId: newId };
      if (entities[p2]?.kind === 'point') entities[p2] = { ...entities[p2], ownerId: newId };
    }

    for (const circle of sketch.circles) {
      if (!selected.has(circle.id)) continue;
      const { center, radius } = liveCircle(sketch, circle, ctx);
      const mc = instance.map(center);
      const newId = patternCopyId(relation.id, instance.key, circle.id);
      if (broken.has(newId)) continue;
      createdIds.push(newId);
      const centerId = mapPoint(circle.centerId ?? `${circle.id}_c`, center, `${circle.id}_c`);
      circles.push({
        id: newId,
        center: mc,
        radius: `${round6(radius)} mm`,
        ...(circle.construction ? { construction: true } : {}),
        centerId,
      });
      entities[newId] = {
        id: newId,
        kind: 'circle',
        center: centerId,
        radius,
        ...(circle.construction ? { construction: true } : {}),
      };
      solved[newId] = [mc[0], mc[1], radius];
      if (entities[centerId]?.kind === 'point') entities[centerId] = { ...entities[centerId], ownerId: newId };
    }

    for (const arc of sketch.arcs) {
      if (!selected.has(arc.id)) continue;
      const { start, end, mid } = liveArc(sketch, arc);
      const ms = instance.map(start);
      const me = instance.map(end);
      const mm = instance.map(mid);
      const newId = patternCopyId(relation.id, instance.key, arc.id);
      if (broken.has(newId)) continue;
      createdIds.push(newId);
      const p1 = mapPoint(arc.p1 ?? `${arc.id}_p1`, start, `${arc.id}_p1`);
      const p2 = mapPoint(arc.p2 ?? `${arc.id}_p2`, end, `${arc.id}_p2`);
      const oldArcEnt = sketch.entities[arc.id];
      const oldCenterId = arc.centerId ?? (oldArcEnt?.kind === 'arc' ? oldArcEnt.center : `${arc.id}_c`);
      const oldCenterPt = solvedPt(sketch, oldCenterId, [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]);
      const centerId = mapPoint(oldCenterId, oldCenterPt, `${arc.id}_c`);
      const mc = instance.map(oldCenterPt);
      const startAngle = Math.atan2(ms[1] - mc[1], ms[0] - mc[0]);
      const endAngle = Math.atan2(me[1] - mc[1], me[0] - mc[0]);
      const ccw = oldArcEnt?.kind === 'arc' ? oldArcEnt.ccw : true;
      arcs.push({
        id: newId,
        start: ms,
        end: me,
        mid: mm,
        ...(arc.construction ? { construction: true } : {}),
        p1,
        p2,
        centerId,
      });
      entities[newId] = {
        id: newId,
        kind: 'arc',
        center: centerId,
        p1,
        p2,
        radius: Math.hypot(ms[0] - mc[0], ms[1] - mc[1]),
        startAngle,
        endAngle,
        ccw,
        ...(arc.construction ? { construction: true } : {}),
      };
    }

    for (const spline of sketch.splines) {
      if (!selected.has(spline.id)) continue;
      const pts = liveSplinePoints(sketch, spline);
      const movedPts = pts.map((pt) => instance.map(pt));
      const newId = patternCopyId(relation.id, instance.key, spline.id);
      if (broken.has(newId)) continue;
      createdIds.push(newId);
      const oldEnt = sketch.entities[spline.id];
      const oldPtIds =
        oldEnt?.kind === 'spline'
          ? oldEnt.ptIds
          : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
      const newPtIds = pts.map((pt, i) => mapPoint(oldPtIds[i], pt, `${spline.id}_pt_${i}`));
      splines.push({
        id: newId,
        points: movedPts,
        ...(spline.closed ? { closed: true } : {}),
        ...(spline.construction ? { construction: true } : {}),
        ptIds: newPtIds,
      });
      entities[newId] = {
        id: newId,
        kind: 'spline',
        ptIds: newPtIds,
        ...(spline.closed ? { closed: true } : {}),
        ...(spline.construction ? { construction: true } : {}),
      };
    }

    for (const text of sketch.texts ?? []) {
      if (!selected.has(text.id)) continue;
      const newId = patternCopyId(relation.id, instance.key, text.id);
      if (broken.has(newId)) continue;
      createdIds.push(newId);
      texts.push(copyPatternText(text, instance.map, newId, instance.spin ?? 0));
    }
  }

  return { lines, circles, arcs, splines, texts, entities, solved, createdIds };
}

function isBetweenPointsRect(relation: SketchPatternRelation): boolean {
  return (
    relation.kind === 'rect' &&
    relation.rectMode === 'points' &&
    Boolean(
      (relation.axis1Start && relation.axis1End) ||
      (relation.axis2Start && relation.axis2End),
    )
  );
}

function resolveLiveBetweenPoints(
  relation: SketchPatternRelation,
  sketch: SketchRecord,
  ctx: EvalContext,
): {
  axis1Start: [number, number] | null;
  axis1End: [number, number] | null;
  axis2Start: [number, number] | null;
  axis2End: [number, number] | null;
} {
  const a1 = resolveBetweenAxisPair(
    sketch,
    relation.axis1Start,
    relation.axis1End,
    relation.axis1StartRef,
    relation.axis1EndRef,
    ctx,
  );
  const a2 = resolveBetweenAxisPair(
    sketch,
    relation.axis2Start,
    relation.axis2End,
    relation.axis2StartRef,
    relation.axis2EndRef,
    ctx,
  );
  return {
    axis1Start: a1.start,
    axis1End: a1.end,
    axis2Start: a2.start,
    axis2End: a2.end,
  };
}

function resolveRectAxes(
  relation: SketchPatternRelation,
  sketch?: SketchRecord,
  ctx?: EvalContext,
): RectPatternAxes {
  if (sketch && ctx && isBetweenPointsRect(relation)) {
    const live = resolveLiveBetweenPoints(relation, sketch, ctx);
    const frame = computePatternAxisOffsets(
      sketch,
      relation.sourceIds,
      {
        mode: 'points',
        count1: relation.count1 ?? 1,
        distance1: 0,
        count2: relation.count2 ?? 1,
        distance2: 0,
        axis1Start: live.axis1Start,
        axis1End: live.axis1End,
        axis2Start: live.axis2Start,
        axis2End: live.axis2End,
      },
      ctx,
    );
    return frame.axes;
  }
  return {
    count1: relation.count1 ?? 1,
    spacing1: relation.spacing1 ?? 0,
    dir1: relation.dir1 ?? [1, 0],
    count2: relation.count2 ?? 1,
    spacing2: relation.spacing2 ?? 0,
    dir2: relation.dir2 ?? [0, 1],
  };
}

function instancesFor(
  relation: SketchPatternRelation,
  sketch?: SketchRecord,
  ctx?: EvalContext,
): PatternInstance[] {
  if (relation.kind === 'circ') return circInstances(relation);
  if (relation.kind === 'path') {
    const pts = relation.pathPoints ?? [];
    if (pts.length < 2) return [];
    const objectCenter =
      sketch && ctx
        ? computePatternSelectionOrigin(sketch, relation.sourceIds, ctx) ?? undefined
        : undefined;
    return computeSketchPathTransforms2d(
      {
        path: { points: pts, closed: Boolean(relation.pathClosed) },
        count: relation.count ?? 1,
        distance: relation.pathDistance ?? 0,
        spacingType: relation.pathSpacing ?? 'extent',
        directionType: relation.pathDirection ?? 'oneSide',
        orientation: relation.pathOrientation ?? 'pathDirection',
        startPoint: relation.pathStartPoint ?? 0,
        flip: Boolean(relation.flip),
      },
      objectCenter,
    ).map((tr) => ({
      key: tr.key,
      map: tr.map,
      ...(Math.abs(tr.spin) > 1e-9 ? { spin: tr.spin } : {}),
    }));
  }
  return rectInstances(resolveRectAxes(relation, sketch, ctx));
}

/**
 * Curves a pattern copies. A copy stays itself: patterning a pattern copies
 * every selected shape, including copies of an earlier pattern, not only the
 * original.
 */
export function originalSourceIds(sketch: SketchRecord, entityIds: string[]): string[] {
  const present = new Set<string>([
    ...sketch.lines.map((line) => line.id),
    ...sketch.circles.map((circle) => circle.id),
    ...sketch.arcs.map((arc) => arc.id),
    ...sketch.splines.map((spline) => spline.id),
    ...(sketch.texts ?? []).map((text) => text.id),
  ]);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of entityIds) {
    if (seen.has(id) || !present.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function isCopyIdForRelations(id: string, relations: readonly SketchPatternRelation[]): boolean {
  return relations.some((relation) => id.startsWith(patternCopyPrefix(relation.id)));
}

function brokenIdSet(relations: readonly SketchPatternRelation[]): Set<string> {
  const ids = new Set<string>();
  for (const relation of relations) {
    for (const id of relation.brokenIds ?? []) ids.add(id);
  }
  return ids;
}

function copyCurveIds(params: SketchParams, relations: readonly SketchPatternRelation[]): string[] {
  const ids: string[] = [];
  for (const line of params.lines) if (isCopyIdForRelations(line.id, relations)) ids.push(line.id);
  for (const circle of params.circles ?? []) if (isCopyIdForRelations(circle.id, relations)) ids.push(circle.id);
  for (const arc of params.arcs ?? []) if (isCopyIdForRelations(arc.id, relations)) ids.push(arc.id);
  for (const spline of params.splines ?? []) if (isCopyIdForRelations(spline.id, relations)) ids.push(spline.id);
  for (const text of params.texts ?? []) if (isCopyIdForRelations(text.id, relations)) ids.push(text.id);
  return ids;
}

function pointIdsOfCurve(params: SketchParams, curveId: string): string[] {
  const ent = params.entities?.[curveId];
  if (ent?.kind === 'line') return [ent.p1, ent.p2];
  if (ent?.kind === 'circle') return [ent.center];
  if (ent?.kind === 'arc') return [ent.p1, ent.p2, ent.center];
  if (ent?.kind === 'spline') return [...ent.ptIds];
  const line = params.lines.find((item) => item.id === curveId);
  if (line) return [line.p1, line.p2].filter((id): id is string => Boolean(id));
  const circle = params.circles?.find((item) => item.id === curveId);
  if (circle?.centerId) return [circle.centerId];
  const arc = params.arcs?.find((item) => item.id === curveId);
  if (arc) return [arc.p1, arc.p2, arc.centerId].filter((id): id is string => Boolean(id));
  const spline = params.splines?.find((item) => item.id === curveId);
  return spline?.ptIds ? [...spline.ptIds] : [];
}

function curveUsesPoint(params: SketchParams, curveId: string, pointId: string): boolean {
  return pointIdsOfCurve(params, curveId).includes(pointId);
}

function pointsKeptByBroken(params: SketchParams, broken: ReadonlySet<string>, relations: readonly SketchPatternRelation[]): Set<string> {
  const kept = new Set<string>();
  for (const id of copyCurveIds(params, relations)) {
    if (!broken.has(id)) continue;
    for (const pointId of pointIdsOfCurve(params, id)) kept.add(pointId);
  }
  return kept;
}

function stripLinkedCopies(
  params: SketchParams,
  relations: readonly SketchPatternRelation[],
  patterns: readonly SketchPatternRelation[] = relations,
): SketchParams {
  const broken = brokenIdSet(relations);
  const keptPoints = pointsKeptByBroken(params, broken, relations);
  const strip = (id: string) => isCopyIdForRelations(id, relations) && !broken.has(id) && !keptPoints.has(id);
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
    ...(params.texts ? { texts: params.texts.filter((text) => !strip(text.id)) } : {}),
    ...(entities ? { entities } : {}),
    ...(solved ? { solved } : {}),
    patterns: [...patterns],
  };
}

/**
 * A still-linked copy that is dimensioned or constrained becomes ordinary geometry.
 * The reference stays on that curve. The other copies stay linked.
 */
export function breakPatternCurves(
  params: SketchParams,
  curveIds: readonly string[],
): { params: SketchParams; pointMap: Map<string, string> } {
  const relations = params.patterns ?? [];
  const pointMap = new Map<string, string>();
  if (relations.length === 0 || curveIds.length === 0) return { params, pointMap };
  const already = brokenIdSet(relations);
  const known = new Set(copyCurveIds(params, relations));
  const requested = [...new Set(curveIds)].filter((id) => known.has(id) && !already.has(id));
  if (requested.length === 0) return { params, pointMap };
  const breaking = new Set(requested);
  const entities: Record<string, SketchEntity> = { ...(params.entities ?? {}) };
  const solved: Record<string, number[]> = { ...(params.solved ?? {}) };

  const pointsToClone = new Set<string>();
  for (const curveId of requested) {
    for (const pointId of pointIdsOfCurve(params, curveId)) {
      const sharedWithLinked = copyCurveIds(params, relations).some(
        (id) => !breaking.has(id) && !already.has(id) && curveUsesPoint(params, id, pointId),
      );
      if (sharedWithLinked) pointsToClone.add(pointId);
    }
  }
  for (const pointId of pointsToClone) {
    const ent = entities[pointId];
    const coords = solved[pointId];
    const x = coords && coords.length >= 2 ? coords[0] : ent?.kind === 'point' ? ent.x : 0;
    const y = coords && coords.length >= 2 ? coords[1] : ent?.kind === 'point' ? ent.y : 0;
    const newId = mintId('pt_');
    pointMap.set(pointId, newId);
    entities[newId] = {
      id: newId,
      kind: 'point',
      x,
      y,
      ...(ent?.kind === 'point' && ent.fixed ? { fixed: true } : {}),
    };
    solved[newId] = [x, y];
  }
  const mapPt = (id: string): string => pointMap.get(id) ?? id;
  const claim = (pointId: string, ownerId: string) => {
    const point = entities[pointId];
    if (point?.kind === 'point') entities[pointId] = { ...point, ownerId };
  };
  for (const curveId of requested) {
    const ent = entities[curveId];
    if (!ent) continue;
    if (ent.kind === 'line') {
      const p1 = mapPt(ent.p1);
      const p2 = mapPt(ent.p2);
      entities[curveId] = { ...ent, p1, p2 };
      claim(p1, curveId);
      claim(p2, curveId);
    } else if (ent.kind === 'circle') {
      const center = mapPt(ent.center);
      entities[curveId] = { ...ent, center };
      claim(center, curveId);
    } else if (ent.kind === 'arc') {
      const p1 = mapPt(ent.p1);
      const p2 = mapPt(ent.p2);
      const center = mapPt(ent.center);
      entities[curveId] = { ...ent, p1, p2, center };
      claim(p1, curveId);
      claim(p2, curveId);
      claim(center, curveId);
    } else if (ent.kind === 'spline') {
      const ptIds = ent.ptIds.map(mapPt);
      entities[curveId] = { ...ent, ptIds };
      for (const pointId of ptIds) claim(pointId, curveId);
    }
  }
  const patterns = relations.map((relation) => {
    const prefix = patternCopyPrefix(relation.id);
    const added = requested.filter((id) => id.startsWith(prefix));
    if (added.length === 0) return relation;
    return { ...relation, brokenIds: [...new Set([...(relation.brokenIds ?? []), ...added])] };
  });
  return {
    pointMap,
    params: {
      ...params,
      lines: params.lines.map((line) =>
        breaking.has(line.id) ? { ...line, p1: line.p1 ? mapPt(line.p1) : line.p1, p2: line.p2 ? mapPt(line.p2) : line.p2 } : line,
      ),
      circles: (params.circles ?? []).map((circle) =>
        breaking.has(circle.id) ? { ...circle, centerId: circle.centerId ? mapPt(circle.centerId) : circle.centerId } : circle,
      ),
      arcs: (params.arcs ?? []).map((arc) =>
        breaking.has(arc.id)
          ? {
              ...arc,
              p1: arc.p1 ? mapPt(arc.p1) : arc.p1,
              p2: arc.p2 ? mapPt(arc.p2) : arc.p2,
              centerId: arc.centerId ? mapPt(arc.centerId) : arc.centerId,
            }
          : arc,
      ),
      splines: (params.splines ?? []).map((spline) =>
        breaking.has(spline.id) && spline.ptIds ? { ...spline, ptIds: spline.ptIds.map(mapPt) } : spline,
      ),
      entities,
      solved,
      patterns,
    },
  };
}

function presentCurveIds(params: SketchParams): Set<string> {
  return new Set<string>([
    ...params.lines.map((line) => line.id),
    ...(params.circles ?? []).map((circle) => circle.id),
    ...(params.arcs ?? []).map((arc) => arc.id),
    ...(params.splines ?? []).map((spline) => spline.id),
  ]);
}

/** Original curves plus linked copies. A copy that already broke out is left out. */
function patternMemberCurveIds(params: SketchParams, relation: SketchPatternRelation): string[] {
  const broken = new Set(relation.brokenIds ?? []);
  const prefix = patternCopyPrefix(relation.id);
  const present = presentCurveIds(params);
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (seen.has(id) || broken.has(id) || !present.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const id of relation.sourceIds) add(id);
  for (const id of present) {
    if (id.startsWith(prefix)) add(id);
  }
  return ids;
}

/** Every member curve's points are in the drag, so the pattern moves as one piece. */
function patternWhollyDragged(params: SketchParams, relation: SketchPatternRelation, dragged: ReadonlySet<string>): boolean {
  const curves = patternMemberCurveIds(params, relation);
  if (curves.length === 0) return false;
  for (const id of curves) {
    const points = pointIdsOfCurve(params, id);
    if (points.length === 0 || points.some((pointId) => !dragged.has(pointId))) return false;
  }
  return true;
}

function pointUv(params: SketchParams, pointId: string): [number, number] | null {
  const solved = params.solved?.[pointId];
  if (solved && solved.length >= 2) return [solved[0], solved[1]];
  const ent = params.entities?.[pointId];
  if (ent?.kind === 'point') return [ent.x, ent.y];
  return null;
}

/**
 * A circular pattern that moves as a whole keeps its angle and count.
 * Its center travels with the original, so the rebuilt copies match the move.
 */
function shiftWholeCircularCenters(params: SketchParams, targets: readonly DragTarget[]): SketchParams {
  const relations = params.patterns ?? [];
  if (relations.length === 0 || targets.length === 0) return params;
  const dragged = new Set(targets.map((target) => target.pointId));
  const byId = new Map(targets.map((target) => [target.pointId, target]));
  let changed = false;
  const patterns = relations.map((relation) => {
    const isCirc = relation.kind === 'circ' && Boolean(relation.center);
    const isPointsRect = isBetweenPointsRect(relation);
    if (!isCirc && !isPointsRect) return relation;
    if (!patternWhollyDragged(params, relation, dragged)) return relation;
    let delta: [number, number] | null = null;
    for (const curveId of relation.sourceIds) {
      for (const pointId of pointIdsOfCurve(params, curveId)) {
        const target = byId.get(pointId);
        const current = pointUv(params, pointId);
        if (!target || !current) continue;
        delta = [target.x - current[0], target.y - current[1]];
        break;
      }
      if (delta) break;
    }
    if (!delta || Math.hypot(delta[0], delta[1]) < 1e-9) return relation;
    changed = true;
    if (isCirc && relation.center) {
      return {
        ...relation,
        center: [round6(relation.center[0] + delta[0]), round6(relation.center[1] + delta[1])] as [number, number],
      };
    }
    const shiftPt = (pt: [number, number] | undefined): [number, number] | undefined =>
      pt ? [round6(pt[0] + delta![0]), round6(pt[1] + delta![1])] : undefined;
    return {
      ...relation,
      ...(relation.axis1Start && relation.axis1End
        ? { axis1Start: shiftPt(relation.axis1Start), axis1End: shiftPt(relation.axis1End) }
        : {}),
      ...(relation.axis2Start && relation.axis2End
        ? { axis2Start: shiftPt(relation.axis2Start), axis2End: shiftPt(relation.axis2End) }
        : {}),
    };
  });
  return changed ? { ...params, patterns } : params;
}

/** Drop linked copies that are moving with their pattern, and carry a circular center along. */
export function preparePatternDrag(
  params: SketchParams,
  targets: readonly DragTarget[],
): { params: SketchParams; pointMap: Map<string, string> } {
  const shifted = shiftWholeCircularCenters(params, targets);
  return breakCopiesForDrag(
    shifted,
    targets.map((target) => target.pointId),
  );
}

/** Dragging a copy moves that curve out of the pattern. A shared corner takes every copy curve that uses it. Dragging every curve keeps the pattern. */
export function breakCopiesForDrag(
  params: SketchParams,
  pointIds: readonly string[],
): { params: SketchParams; pointMap: Map<string, string> } {
  const relations = params.patterns ?? [];
  if (relations.length === 0 || pointIds.length === 0) return { params, pointMap: new Map() };
  const already = brokenIdSet(relations);
  const dragged = new Set(pointIds);
  const whole = new Set(
    relations.filter((relation) => patternWhollyDragged(params, relation, dragged)).map((relation) => relation.id),
  );
  const incident = copyCurveIds(params, relations).filter((id) => {
    if (already.has(id)) return false;
    const owner = relations.find((relation) => id.startsWith(patternCopyPrefix(relation.id)));
    if (owner && whole.has(owner.id)) return false;
    return pointIdsOfCurve(params, id).some((pointId) => dragged.has(pointId));
  });
  if (incident.length === 0) return { params, pointMap: new Map() };
  const relevant = pointIds.filter((pointId) => incident.some((id) => pointIdsOfCurve(params, id).includes(pointId)));
  const covering = incident.filter((id) => relevant.every((pointId) => pointIdsOfCurve(params, id).includes(pointId)));
  return breakPatternCurves(params, covering.length > 0 ? covering : incident);
}

function curvesReferencedByEdits(params: SketchParams, relations: readonly SketchPatternRelation[]): string[] {
  const known = new Set(copyCurveIds(params, relations));
  const ids: string[] = [];
  const consider = (ref: string) => {
    if (known.has(ref)) {
      ids.push(ref);
      return;
    }
    if (!isPatternCopyId(ref)) return;
    for (const id of known) {
      if (curveUsesPoint(params, id, ref)) ids.push(id);
    }
  };
  for (const constraint of Object.values(params.constraints ?? {})) {
    for (const ref of constraint.refs) consider(ref);
  }
  for (const dimension of Object.values(params.dimensions ?? {})) {
    for (const ref of dimension.refs) consider(ref);
  }
  return ids;
}

/** Drop linked copies before the solve. An edit aimed at a copy breaks that copy out first. */
export function prepareSketchForSolve(params: SketchParams): SketchParams {
  const restored = stripMirrorCopies(restoreCornerRelations(params));
  const relations = restored.patterns ?? [];
  if (relations.length === 0) return restored;
  const referenced = curvesReferencedByEdits(restored, relations);
  const broken = referenced.length > 0 ? breakPatternCurves(restored, referenced).params : restored;
  return stripLinkedCopies(broken, broken.patterns ?? relations);
}

/**
 * Rebuild every pattern's copies from the solved sketch.
 * Earlier patterns are rebuilt first, so a later pattern can copy their result.
 * Runs after the solve. Copies carry no constraints.
 */
export function regeneratePatterns(
  feature: FeatureNode,
  params: SketchParams,
  ctx: EvalContext,
): SketchParams {
  const relations = params.patterns ?? [];
  if (relations.length === 0) return params;
  const record = readSketch({
    ...feature,
    params: params as unknown as FeatureNode['params'],
  });
  if (!record) return params;

  const kept = stripLinkedCopies(params, relations);
  const lines = [...kept.lines];
  const circles = [...(kept.circles ?? [])];
  const arcs = [...(kept.arcs ?? [])];
  const splines = [...(kept.splines ?? [])];
  const texts = [...(kept.texts ?? [])];
  const entities = { ...(kept.entities ?? {}) };
  const solved = { ...(kept.solved ?? {}) };
  let cursor: SketchRecord = {
    ...record,
    lines,
    circles,
    arcs,
    splines,
    texts,
    entities,
    solved,
  };

  const updatedRelations: SketchPatternRelation[] = [];
  for (const relation of relations) {
    let nextRelation = relation;
    let instances: PatternInstance[];
    if (isBetweenPointsRect(relation)) {
      const live = resolveLiveBetweenPoints(relation, cursor, ctx);
      const axes = computePatternAxisOffsets(
        cursor,
        relation.sourceIds,
        {
          mode: 'points',
          count1: relation.count1 ?? 1,
          distance1: 0,
          count2: relation.count2 ?? 1,
          distance2: 0,
          axis1Start: live.axis1Start,
          axis1End: live.axis1End,
          axis2Start: live.axis2Start,
          axis2End: live.axis2End,
        },
        ctx,
      ).axes;
      instances = rectInstances(axes);
      nextRelation = {
        ...relation,
        spacing1: axes.spacing1,
        dir1: axes.dir1,
        spacing2: axes.spacing2,
        dir2: axes.dir2,
        ...(live.axis1Start && live.axis1End
          ? { axis1Start: live.axis1Start, axis1End: live.axis1End }
          : {}),
        ...(live.axis2Start && live.axis2End
          ? { axis2Start: live.axis2Start, axis2End: live.axis2End }
          : {}),
      };
    } else {
      instances = instancesFor(relation, cursor, ctx);
    }
    updatedRelations.push(nextRelation);
    const built = buildCopies(cursor, nextRelation, instances, ctx);
    lines.push(...built.lines);
    circles.push(...built.circles);
    arcs.push(...built.arcs);
    splines.push(...built.splines);
    texts.push(...built.texts);
    Object.assign(entities, built.entities);
    Object.assign(solved, built.solved);
    cursor = {
      ...cursor,
      lines: [...lines],
      circles: [...circles],
      arcs: [...arcs],
      splines: [...splines],
      texts: [...texts],
      entities: { ...entities },
      solved: { ...solved },
    };
  }

  return {
    ...params,
    lines,
    circles,
    arcs,
    splines,
    ...(params.texts || texts.length > 0 ? { texts } : {}),
    entities,
    solved,
    patterns: updatedRelations,
  };
}

function attachStoredRelations(feature: FeatureNode, params: SketchParams): SketchParams {
  const stored = feature.params as Partial<SketchParams>;
  return {
    ...params,
    ...(params.offsets ? {} : stored.offsets?.length ? { offsets: stored.offsets } : {}),
    ...(params.patterns ? {} : stored.patterns?.length ? { patterns: stored.patterns } : {}),
    ...(params.cornerRelations ? {} : stored.cornerRelations?.length ? { cornerRelations: stored.cornerRelations } : {}),
    ...(params.mirrors ? {} : stored.mirrors?.length ? { mirrors: stored.mirrors } : {}),
  };
}

/**
 * Copy each offset of a pattern's own curves onto that pattern's instances.
 * The offset itself runs once, on the original. Copies are not offset again.
 */
export function stampPatternCopiesOfOffsets(params: SketchParams, ctx: EvalContext): SketchParams {
  const patterns = (params.patterns ?? []).filter((pattern) => pattern.kind === 'rect' || pattern.kind === 'circ');
  const offsets = params.offsets ?? [];
  if (patterns.length === 0 || offsets.length === 0) return params;

  const lines = [...params.lines];
  const arcs = [...(params.arcs ?? [])];
  const circles = [...(params.circles ?? [])];
  const entities: Record<string, SketchEntity> = { ...(params.entities ?? {}) };
  const solved: Record<string, number[]> = { ...(params.solved ?? {}) };
  const offsetBroken = new Set(offsets.flatMap((relation) => relation.brokenIds ?? []));
  let changed = false;

  for (const pattern of patterns) {
    const feeding = offsets.filter((relation) =>
      relation.sourceIds.some((id) => pattern.sourceIds.includes(id)),
    );
    if (feeding.length === 0) continue;
    const instances = instancesFor(pattern);
    const broken = new Set(pattern.brokenIds ?? []);
    const present = new Set<string>([
      ...lines.map((line) => line.id),
      ...arcs.map((arc) => arc.id),
      ...circles.map((circle) => circle.id),
    ]);

    for (const instance of instances) {
      const pointMap = new Map<string, string>();
      const mapPoint = (localKey: string, uv: [number, number]): string => {
        const cached = pointMap.get(localKey);
        if (cached) return cached;
        const id = patternCopyId(pattern.id, instance.key, localKey);
        const moved = instance.map(uv);
        pointMap.set(localKey, id);
        entities[id] = { id, kind: 'point', x: moved[0], y: moved[1], ownerId: id };
        solved[id] = [moved[0], moved[1]];
        return id;
      };

      for (const line of params.lines) {
        if (!feeding.some((relation) => line.id.startsWith(`ofl_${relation.id}_`))) continue;
        if (line.id.includes('pcopy_') || line.id.includes('mcopy_')) continue;
        const source = offsetCurveSource(line.id, feeding);
        if (!source || source.startsWith('pcopy_') || source.startsWith('mcopy_')) continue;
        const newId = patternCopyId(pattern.id, instance.key, line.id);
        if (broken.has(newId) || offsetBroken.has(newId) || present.has(newId)) continue;
        let uv: { start: [number, number]; end: [number, number] };
        try {
          uv = lineUv(line, ctx);
        } catch {
          continue;
        }
        const ma = instance.map(uv.start);
        const mb = instance.map(uv.end);
        const len = Math.hypot(mb[0] - ma[0], mb[1] - ma[1]);
        if (len < 1e-6) continue;
        const p1 = mapPoint(line.p1 ?? `${line.id}_p1`, uv.start);
        const p2 = mapPoint(line.p2 ?? `${line.id}_p2`, uv.end);
        const angleDeg = round6((Math.atan2(mb[1] - ma[1], mb[0] - ma[0]) * 180) / Math.PI);
        lines.push({
          id: newId,
          start: [ma[0], ma[1]],
          length: `${round6(len)} mm`,
          angle: `${angleDeg} deg`,
          ...(line.construction ? { construction: true } : {}),
          p1,
          p2,
        });
        entities[newId] = {
          id: newId,
          kind: 'line',
          p1,
          p2,
          ...(line.construction ? { construction: true } : {}),
        };
        solved[newId] = [ma[0], ma[1], mb[0], mb[1]];
        if (entities[p1]?.kind === 'point') entities[p1] = { ...entities[p1], ownerId: newId };
        if (entities[p2]?.kind === 'point') entities[p2] = { ...entities[p2], ownerId: newId };
        present.add(newId);
        changed = true;
      }

      for (const circle of params.circles ?? []) {
        if (!feeding.some((relation) => circle.id.startsWith(`ofl_${relation.id}_`))) continue;
        if (circle.id.includes('pcopy_') || circle.id.includes('mcopy_')) continue;
        const newId = patternCopyId(pattern.id, instance.key, circle.id);
        if (broken.has(newId) || offsetBroken.has(newId) || present.has(newId)) continue;
        let radius = 0;
        try {
          radius = lengthMm(circle.radius, ctx);
        } catch {
          continue;
        }
        const mc = instance.map(circle.center);
        const centerId = mapPoint(circle.centerId ?? `${circle.id}_c`, circle.center);
        circles.push({
          id: newId,
          center: [mc[0], mc[1]],
          radius: `${round6(radius)} mm`,
          ...(circle.construction ? { construction: true } : {}),
          centerId,
        });
        entities[newId] = {
          id: newId,
          kind: 'circle',
          center: centerId,
          radius,
          ...(circle.construction ? { construction: true } : {}),
        };
        solved[newId] = [mc[0], mc[1], radius];
        if (entities[centerId]?.kind === 'point') entities[centerId] = { ...entities[centerId], ownerId: newId };
        present.add(newId);
        changed = true;
      }

      for (const arc of params.arcs ?? []) {
        if (!feeding.some((relation) => arc.id.startsWith(`ofl_${relation.id}_`))) continue;
        if (arc.id.includes('pcopy_') || arc.id.includes('mcopy_')) continue;
        const newId = patternCopyId(pattern.id, instance.key, arc.id);
        if (broken.has(newId) || offsetBroken.has(newId) || present.has(newId)) continue;
        const ms = instance.map(arc.start);
        const me = instance.map(arc.end);
        const mm = instance.map(arc.mid);
        const p1 = mapPoint(arc.p1 ?? `${arc.id}_p1`, arc.start);
        const p2 = mapPoint(arc.p2 ?? `${arc.id}_p2`, arc.end);
        const centerUv = circumcenter(arc.start, arc.end, arc.mid);
        const centerId = mapPoint(arc.centerId ?? `${arc.id}_c`, centerUv);
        const mc = instance.map(centerUv);
        const startAngle = Math.atan2(ms[1] - mc[1], ms[0] - mc[0]);
        const endAngle = Math.atan2(me[1] - mc[1], me[0] - mc[0]);
        arcs.push({
          id: newId,
          start: [ms[0], ms[1]],
          end: [me[0], me[1]],
          mid: [mm[0], mm[1]],
          ...(arc.construction ? { construction: true } : {}),
          p1,
          p2,
          centerId,
        });
        entities[newId] = {
          id: newId,
          kind: 'arc',
          center: centerId,
          p1,
          p2,
          radius: Math.hypot(ms[0] - mc[0], ms[1] - mc[1]),
          startAngle,
          endAngle,
          ccw: true,
          ...(arc.construction ? { construction: true } : {}),
        };
        present.add(newId);
        changed = true;
      }
    }
  }

  return changed ? { ...params, lines, arcs, circles, entities, solved } : params;
}

function circumcenter(a: [number, number], b: [number, number], c: [number, number]): [number, number] {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  return [
    (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d,
    (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d,
  ];
}

/**
 * The in-progress offset of a pattern's own curves, drawn on every rectangular and circular copy.
 * The same shapes are translated or rotated. Copies are not offset a second time.
 */
export function previewOffsetOnPatternCopies(
  sketch: SketchRecord,
  sourceIds: readonly string[],
  shapes: readonly OffsetPreviewShape[],
): OffsetPreviewShape[] {
  if (shapes.length === 0 || sourceIds.length === 0) return [];
  const selected = new Set(sourceIds);
  const extra: OffsetPreviewShape[] = [];
  for (const relation of sketch.patterns ?? []) {
    if (relation.kind !== 'rect' && relation.kind !== 'circ') continue;
    if (!relation.sourceIds.some((id) => selected.has(id))) continue;
    for (const instance of instancesFor(relation)) {
      for (const shape of shapes) extra.push(mapOffsetPreview(shape, instance.map));
    }
  }
  return extra;
}

function mapOffsetPreview(
  shape: OffsetPreviewShape,
  map: (uv: [number, number]) => [number, number],
): OffsetPreviewShape {
  if (shape.kind === 'line') return { kind: 'line', a: map(shape.a), b: map(shape.b) };
  if (shape.kind === 'circle') return { kind: 'circle', center: map(shape.center), radius: shape.radius };
  return { kind: 'polyline', points: shape.points.map((point) => map(point)) };
}

/**
 * Solve a sketch that has already had its fillets and chamfers restored to sharp corners.
 * A line dimension stays the trimmed length. The solver sees that length plus the setbacks,
 * then the stored dimension is put back so confirm does not rewrite it.
 */
export function solvePreparedSketch(
  prepared: SketchParams,
  ctx: EvalContext,
  dragTargets?: DragTarget[],
): { params: SketchParams; result: SolveResult } {
  const dimensions = inflateTrimmedLineDimensions(prepared, prepared.dimensions ?? {}, ctx);
  const solved = solveSketchParams(
    dimensions === prepared.dimensions ? prepared : { ...prepared, dimensions },
    ctx,
    dragTargets && dragTargets.length > 0 ? dragTargets : undefined,
  );
  if (dimensions === prepared.dimensions) return solved;
  return {
    ...solved,
    params: { ...solved.params, dimensions: prepared.dimensions ?? solved.params.dimensions },
  };
}

/** Solve the original, then pattern copies, fillets and chamfers, mirrors, and one offset of what the recipe names. */
export function solveAndRebuildSketch(
  feature: FeatureNode,
  rawParams: SketchParams,
  ctx: EvalContext,
  dragTargets?: DragTarget[],
): { params: SketchParams; result: SolveResult } {
  const seeded = attachStoredRelations(feature, rawParams);
  const prepared = prepareSketchForSolve(seeded);
  const shiftedTargets = dragTargets
    ? shiftDragTargetsForRestore(seeded.solved, prepared.solved, dragTargets)
    : undefined;
  const liveTargets = shiftedTargets?.filter((target) => {
    if (!prepared.entities) return true;
    const kind = prepared.entities[target.pointId]?.kind;
    return kind === 'point' || kind === 'circle' || kind === 'arc';
  });
  const solved = solvePreparedSketch(prepared, ctx, liveTargets);
  const patterns = prepared.patterns ?? solved.params.patterns;
  const patterned = patterns?.length
    ? regeneratePatterns(feature, { ...solved.params, patterns }, ctx)
    : solved.params;
  const corners = prepared.cornerRelations ?? patterned.cornerRelations;
  const withCorners = corners?.length
    ? regenerateCornerRelations(feature, { ...patterned, cornerRelations: corners }, ctx)
    : prepared.cornerRelations
      ? { ...patterned, cornerRelations: prepared.cornerRelations }
      : patterned;
  const mirrored = withRegeneratedMirrors(withCorners, prepared.mirrors ?? withCorners.mirrors, ctx);
  const offsets = prepared.offsets ?? mirrored.offsets;
  const regenerated = regenerateOffsets(
    feature,
    offsets ? { ...mirrored, offsets } : mirrored,
    ctx,
  );
  const params = stampPatternCopiesOfOffsets(regenerated, ctx);
  return { params, result: solved.result };
}

/** Write a pattern onto a sketch. An existing id is replaced and its broken copies stay. */
export function commitPattern(
  sketch: SketchRecord,
  relation: SketchPatternRelation,
  ctx: EvalContext,
): { params: SketchParams; createdIds: string[] } {
  const previous = (sketch.patterns ?? []).find((item) => item.id === relation.id);
  const brokenIds = [...new Set([...(previous?.brokenIds ?? []), ...(relation.brokenIds ?? [])])];
  const stored: SketchPatternRelation = brokenIds.length > 0 ? { ...relation, brokenIds } : relation;
  const patterns = previous
    ? (sketch.patterns ?? []).map((item) => (item.id === stored.id ? stored : item))
    : [...(sketch.patterns ?? []), stored];
  const record: SketchRecord = { ...sketch, patterns };
  const built = buildCopies(record, stored, instancesFor(stored, record, ctx), ctx);
  const prefix = patternCopyPrefix(stored.id);
  const broken = new Set(brokenIds);
  const keptPoints = new Set<string>();
  for (const line of sketch.lines) {
    if (!broken.has(line.id)) continue;
    if (line.p1) keptPoints.add(line.p1);
    if (line.p2) keptPoints.add(line.p2);
  }
  for (const circle of sketch.circles) {
    if (broken.has(circle.id) && circle.centerId) keptPoints.add(circle.centerId);
  }
  for (const arc of sketch.arcs) {
    if (!broken.has(arc.id)) continue;
    if (arc.p1) keptPoints.add(arc.p1);
    if (arc.p2) keptPoints.add(arc.p2);
    if (arc.centerId) keptPoints.add(arc.centerId);
  }
  for (const spline of sketch.splines) {
    if (!broken.has(spline.id) || !spline.ptIds) continue;
    for (const pointId of spline.ptIds) keptPoints.add(pointId);
  }
  const keep = (id: string) => !id.startsWith(prefix) || broken.has(id) || keptPoints.has(id);
  const entities: Record<string, SketchEntity> = {};
  for (const [id, ent] of Object.entries(sketch.entities)) {
    if (keep(id)) entities[id] = ent;
  }
  const solved: Record<string, number[]> = {};
  for (const [id, value] of Object.entries(sketch.solved)) {
    if (keep(id)) solved[id] = value;
  }
  return {
    params: {
      plane: sketch.plane,
      lines: [...sketch.lines.filter((line) => keep(line.id)), ...built.lines],
      circles: [...sketch.circles.filter((circle) => keep(circle.id)), ...built.circles],
      arcs: [...sketch.arcs.filter((arc) => keep(arc.id)), ...built.arcs],
      splines: [...sketch.splines.filter((spline) => keep(spline.id)), ...built.splines],
      ...((sketch.texts?.length ?? 0) > 0 || built.texts.length > 0
        ? { texts: [...(sketch.texts ?? []).filter((text) => keep(text.id)), ...built.texts] }
        : {}),
      entities: { ...entities, ...built.entities },
      constraints: sketch.constraints,
      dimensions: sketch.dimensions,
      solved: { ...solved, ...built.solved },
      ...(sketch.placement ? { placement: sketch.placement } : {}),
      ...(sketch.outline.length ? { outline: sketch.outline } : {}),
      ...(sketch.outlineCurves?.length ? { outlineCurves: sketch.outlineCurves } : {}),
      ...(sketch.offsets?.length ? { offsets: sketch.offsets } : {}),
      ...(sketch.ellipses.length ? { ellipses: sketch.ellipses } : {}),
      patterns,
    },
    createdIds: built.createdIds,
  };
}

export function updatePatternRelation(
  relation: SketchPatternRelation,
  patch: {
    count1?: number;
    spacing1?: number;
    count2?: number;
    spacing2?: number;
    count?: number;
    angle?: number;
    flip?: boolean;
  },
): SketchPatternRelation {
  if (relation.kind === 'circ') {
    return {
      ...relation,
      ...(patch.count != null ? { count: clampCount(patch.count, relation.count ?? 1) } : {}),
      ...(patch.angle != null && Number.isFinite(patch.angle) ? { angle: patch.angle } : {}),
      ...(patch.flip != null ? { flip: patch.flip } : {}),
    };
  }
  return {
    ...relation,
    ...(patch.count1 != null ? { count1: clampCount(patch.count1, relation.count1 ?? 1) } : {}),
    ...(patch.spacing1 != null && Number.isFinite(patch.spacing1) ? { spacing1: patch.spacing1 } : {}),
    ...(patch.count2 != null ? { count2: clampCount(patch.count2, relation.count2 ?? 1) } : {}),
    ...(patch.spacing2 != null && Number.isFinite(patch.spacing2) ? { spacing2: patch.spacing2 } : {}),
  };
}

function sketchParamsFromRecord(sketch: SketchRecord): SketchParams {
  return {
    plane: sketch.plane,
    lines: sketch.lines,
    circles: sketch.circles,
    arcs: sketch.arcs,
    splines: sketch.splines,
    entities: sketch.entities,
    constraints: sketch.constraints,
    dimensions: sketch.dimensions,
    solved: sketch.solved,
    ...(sketch.placement ? { placement: sketch.placement } : {}),
    ...(sketch.outline.length ? { outline: sketch.outline } : {}),
    ...(sketch.outlineCurves?.length ? { outlineCurves: sketch.outlineCurves } : {}),
    ...(sketch.offsets?.length ? { offsets: sketch.offsets } : {}),
    ...(sketch.patterns?.length ? { patterns: sketch.patterns } : {}),
    ...(sketch.texts?.length ? { texts: sketch.texts } : {}),
    ...(sketch.cornerRelations?.length ? { cornerRelations: sketch.cornerRelations } : {}),
    ...(sketch.mirrors?.length ? { mirrors: sketch.mirrors } : {}),
  };
}

function recordWithParams(sketch: SketchRecord, params: SketchParams): SketchRecord {
  return {
    ...sketch,
    lines: params.lines,
    circles: params.circles ?? [],
    arcs: params.arcs ?? [],
    splines: params.splines ?? [],
    texts: params.texts ?? sketch.texts,
    entities: params.entities ?? {},
    solved: params.solved ?? {},
    patterns: params.patterns,
  };
}

function withBuilt(sketch: SketchRecord, built: BuiltCopies): SketchRecord {
  return {
    ...sketch,
    lines: [...sketch.lines, ...built.lines],
    circles: [...sketch.circles, ...built.circles],
    arcs: [...sketch.arcs, ...built.arcs],
    splines: [...sketch.splines, ...built.splines],
    ...(built.texts.length > 0 ? { texts: [...(sketch.texts ?? []), ...built.texts] } : {}),
    entities: { ...sketch.entities, ...built.entities },
    solved: { ...sketch.solved, ...built.solved },
  };
}

/**
 * Copies of patterns that come after `edited`, drawn as if `edited` were already
 * at its preview count, spacing, direction, or center. Nothing is written.
 */
export function previewLaterPatternCopies(
  sketch: SketchRecord,
  edited: SketchPatternRelation,
  ctx: EvalContext,
): SketchMovePreview {
  const preview: SketchMovePreview = { lines: [], circles: [], arcs: [], splines: [] };
  const relations = sketch.patterns ?? [];
  const index = relations.findIndex((item) => item.id === edited.id);
  if (index < 0) return preview;
  const later = relations.slice(index + 1);
  if (later.length === 0) return preview;
  const stripped = stripLinkedCopies(sketchParamsFromRecord(sketch), [edited, ...later], relations);
  let cursor = recordWithParams(sketch, stripped);
  cursor = withBuilt(cursor, buildCopies(cursor, edited, instancesFor(edited, cursor, ctx), ctx));
  for (const relation of later) {
    const built = buildCopies(cursor, relation, instancesFor(relation, cursor, ctx), ctx);
    for (const line of built.lines) {
      const uv = lineUv(line, ctx);
      preview.lines.push({
        start: uv.start,
        end: uv.end,
        ...(line.construction ? { construction: true } : {}),
      });
    }
    for (const circle of built.circles) {
      const radius = built.solved[circle.id]?.[2];
      preview.circles.push({
        center: circle.center,
        radius: typeof radius === 'number' && Number.isFinite(radius) ? radius : 0,
        ...(circle.construction ? { construction: true } : {}),
      });
    }
    for (const arc of built.arcs) {
      preview.arcs.push({
        start: arc.start,
        end: arc.end,
        mid: arc.mid,
        ...(arc.construction ? { construction: true } : {}),
      });
    }
    for (const spline of built.splines) {
      preview.splines.push({
        points: spline.points,
        ...(spline.closed ? { closed: true } : {}),
        ...(spline.construction ? { construction: true } : {}),
      });
    }
    if (built.texts.length > 0) {
      preview.texts ??= [];
      for (const text of built.texts) {
        preview.texts.push({
          contours: text.contours,
          ...(text.construction ? { construction: true } : {}),
        });
      }
    }
    cursor = withBuilt(cursor, built);
  }
  return preview;
}

/**
 * Pattern copies drawn with the sketch's fillets and chamfers already applied,
 * so a distance, direction, or center drag shows those corners moving with the copies.
 * Returns null when this sketch has no fillet or chamfer recipe.
 */
export function previewFilletedPatternCopies(
  sketch: SketchRecord,
  edited: SketchPatternRelation,
  ctx: EvalContext,
): { edited: SketchMovePreview; later: SketchMovePreview } | null {
  if (!sketch.cornerRelations?.length) return null;
  const relations = sketch.patterns ?? [];
  const index = relations.findIndex((item) => item.id === edited.id);
  const later = index >= 0 ? relations.slice(index + 1) : [];
  const restored = restoreCornerRelations(sketchParamsFromRecord(sketch), ctx);
  const stripped = stripLinkedCopies(restored, [edited, ...later], restored.patterns ?? relations);
  let cursor = recordWithParams(sketch, stripped);
  cursor = withBuilt(cursor, buildCopies(cursor, edited, instancesFor(edited, cursor, ctx), ctx));
  for (const relation of later) {
    cursor = withBuilt(cursor, buildCopies(cursor, relation, instancesFor(relation, cursor, ctx), ctx));
  }
  let filleted: SketchParams;
  try {
    filleted = regenerateCornerRelations(
      { id: sketch.id, type: 'sketch', typeVersion: 1, name: sketch.name, suppressed: false, params: {}, refs: {} },
      sketchParamsFromRecord({ ...cursor, cornerRelations: sketch.cornerRelations }),
      ctx,
    );
  } catch {
    return null;
  }
  const editedPrefix = patternCopyPrefix(edited.id);
  const laterPrefixes = later.map((relation) => patternCopyPrefix(relation.id));
  const editedPreview: SketchMovePreview = { lines: [], circles: [], arcs: [], splines: [] };
  const laterPreview: SketchMovePreview = { lines: [], circles: [], arcs: [], splines: [] };
  const bucket = (id: string): SketchMovePreview | null => {
    if (id.startsWith(editedPrefix) || (id.startsWith('ccopy_') && id.includes(editedPrefix))) return editedPreview;
    if (laterPrefixes.some((prefix) => id.startsWith(prefix) || (id.startsWith('ccopy_') && id.includes(prefix)))) {
      return laterPreview;
    }
    return null;
  };
  for (const line of filleted.lines) {
    const dest = bucket(line.id);
    if (!dest) continue;
    const uv = lineUv(line, ctx);
    dest.lines.push({ start: uv.start, end: uv.end, ...(line.construction ? { construction: true } : {}) });
  }
  for (const arc of filleted.arcs ?? []) {
    const dest = bucket(arc.id);
    if (!dest) continue;
    dest.arcs.push({
      start: arc.start,
      end: arc.end,
      mid: arc.mid,
      ...(arc.construction ? { construction: true } : {}),
    });
  }
  for (const text of cursor.texts ?? []) {
    const dest = bucket(text.id);
    if (!dest) continue;
    dest.texts ??= [];
    dest.texts.push({
      contours: text.contours,
      ...(text.construction ? { construction: true } : {}),
    });
  }
  return { edited: editedPreview, later: laterPreview };
}

/**
 * Remove one pattern. Linked copies go with it. A curve that was broken out stays.
 * A later pattern drops the copies it lost and rebuilds, or the delete is refused
 * when that later pattern would have nothing left.
 */
export function deletePatternRelation(sketch: SketchRecord, patternId: string): SketchParams {
  const relations = sketch.patterns ?? [];
  const removed = relations.find((item) => item.id === patternId);
  if (!removed) throw new Error(`No pattern '${patternId}' in '${sketch.name}'.`);
  const base = sketchParamsFromRecord(sketch);
  const linked = new Set(
    copyCurveIds(base, [removed]).filter((id) => !(removed.brokenIds ?? []).includes(id)),
  );
  const next: SketchPatternRelation[] = [];
  for (const relation of relations) {
    if (relation.id === patternId) continue;
    const sourceIds = relation.sourceIds.filter((id) => !linked.has(id));
    if (sourceIds.length === 0) {
      const title = patternDisplayTitle(relation.kind, patternKindIndex(relations, relation.id));
      throw new Error(`${title} uses copies from this pattern and has nothing left to rebuild from.`);
    }
    next.push(sourceIds.length === relation.sourceIds.length ? relation : { ...relation, sourceIds });
  }
  return stripLinkedCopies(base, [removed], next);
}

/**
 * Turn one pattern into ordinary geometry. The copies stay where they are.
 * The recipe goes away. Other patterns, fillets, chamfers, and mirrors stay
 * linked. A copy that was already broken out is left as it is.
 */
export function unhookPatternRelation(sketch: SketchRecord, patternId: string): SketchParams {
  const relations = sketch.patterns ?? [];
  if (!relations.some((item) => item.id === patternId)) {
    throw new Error(`No pattern '${patternId}' in '${sketch.name}'.`);
  }
  const base = sketchParamsFromRecord(sketch);
  const prefix = patternCopyPrefix(patternId);
  const copies = [
    ...sketch.lines.filter((line) => line.id.startsWith(prefix)),
    ...(sketch.arcs ?? []).filter((arc) => arc.id.startsWith(prefix)),
  ];
  return {
    ...base,
    patterns: relations.filter((item) => item.id !== patternId),
    constraints: { ...(base.constraints ?? {}), ...coincidentJoins(copies, sketch.solved, 'pjoin_') },
  };
}

/** Circle through the original, around the pattern center. Radius is the farthest source point. */
export function circularPatternOutline(
  sketch: SketchRecord,
  pattern: SketchPatternRelation,
): { center: [number, number]; radius: number } | null {
  if (pattern.kind !== 'circ' || !pattern.center) return null;
  const params = sketchParamsFromRecord(sketch);
  let radius = 0;
  for (const curveId of pattern.sourceIds) {
    const points = pointIdsOfCurve(params, curveId);
    for (const pointId of points) {
      const pt = solvedPt(sketch, pointId, [Number.NaN, Number.NaN]);
      if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
      radius = Math.max(radius, Math.hypot(pt[0] - pattern.center[0], pt[1] - pattern.center[1]));
    }
    if (points.length > 0) continue;
    const text = sketch.texts?.find((item) => item.id === curveId);
    if (text) {
      for (const point of [text.origin, text.bbox.min, text.bbox.max]) {
        radius = Math.max(
          radius,
          Math.hypot(point[0] - pattern.center[0], point[1] - pattern.center[1]),
        );
      }
      continue;
    }
    const line = sketch.lines.find((item) => item.id === curveId);
    if (!line) continue;
    const uv = lineUv(line, { variables: {} });
    radius = Math.max(radius, Math.hypot(uv.start[0] - pattern.center[0], uv.start[1] - pattern.center[1]));
    radius = Math.max(radius, Math.hypot(uv.end[0] - pattern.center[0], uv.end[1] - pattern.center[1]));
  }
  return { center: [pattern.center[0], pattern.center[1]], radius };
}
