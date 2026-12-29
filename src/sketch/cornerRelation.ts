/**
 * A sketch fillet or chamfer kept as a recipe, the same way a pattern is.
 *
 * The original sketch solves first, then patterns rebuild, then each fillet and
 * chamfer runs in the order it was made. A fillet on a pattern's original is
 * rebuilt on every linked copy. Copies carry no constraints. Dragging or
 * dimensioning one copy arc breaks only that arc out.
 *
 * Saved fillets that were baked before this record existed have no entry.
 * They stay as they are.
 */
import type { DocumentModel, FeatureNode } from '../core/document/types';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm, toExpression } from '../core/expressions/parameters';
import { fitArc } from './arc';
import { cornerKey, cornerSetbacks, cutCornerGeometry, type CornerPick, type SketchFilletOptions } from './filletChamfer';
import type { SketchDimension } from './constraints';
import { lineUv, type SketchArc, type SketchCornerRelation, type SketchLine, type SketchParams, type SketchRecord } from './model';
import { useSelectionStore } from '../session/selection';
import type { SketchEntity } from './constraints';
import type { DragTarget } from './solver';

const MARK = '::';

export function cornerGeneratedId(relationId: string, line1Id: string, line2Id: string): string {
  return `ccopy_${relationId}${MARK}${cornerKey({ line1Id, line2Id })}`;
}

export function cornerPrefix(relationId: string): string {
  return `ccopy_${relationId}${MARK}`;
}

export function cornerDisplayTitle(kind: 'fillet' | 'chamfer', index: number): string {
  const name = kind === 'fillet' ? 'Fillet' : 'Chamfer';
  return `${name} ${Math.max(1, index)}`;
}

export function cornerKindIndex(relations: readonly SketchCornerRelation[], relationId: string): number {
  const relation = relations.find((item) => item.id === relationId);
  if (!relation) return 1;
  let index = 0;
  for (const item of relations) {
    if (item.kind !== relation.kind) continue;
    index += 1;
    if (item.id === relationId) return index;
  }
  return 1;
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

function curveIdsOf(params: SketchParams): string[] {
  return [
    ...params.lines.map((line) => line.id),
    ...(params.circles ?? []).map((circle) => circle.id),
    ...(params.arcs ?? []).map((arc) => arc.id),
    ...(params.splines ?? []).map((spline) => spline.id),
  ];
}

function hasCurve(params: SketchParams, id: string): boolean {
  return curveIdsOf(params).includes(id);
}

function brokenPatternCopies(params: SketchParams): Set<string> {
  const ids = new Set<string>();
  for (const pattern of params.patterns ?? []) {
    for (const id of pattern.brokenIds ?? []) ids.add(id);
  }
  return ids;
}

/** The stored corners, plus the same corner on every linked pattern copy. */
export function expandCornerPicks(params: SketchParams, relation: SketchCornerRelation): CornerPick[] {
  const present = new Set(curveIdsOf(params));
  const brokenCopies = brokenPatternCopies(params);
  const out: CornerPick[] = [];
  const seen = new Set<string>();
  const add = (line1Id: string, line2Id: string, swapped?: boolean) => {
    if (!present.has(line1Id) || !present.has(line2Id)) return;
    if (brokenCopies.has(line1Id) || brokenCopies.has(line2Id)) return;
    const id = cornerGeneratedId(relation.id, line1Id, line2Id);
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ line1Id, line2Id, ...(swapped ? { swapped: true } : {}) });
  };
  const curves = curveIdsOf(params);
  for (const corner of relation.corners) {
    add(corner.line1Id, corner.line2Id, corner.swapped);
    for (const id of curves) {
      if (ultimateSource(id) !== corner.line1Id) continue;
      const other = siblingCopyId(id, corner.line1Id, corner.line2Id);
      if (other) add(id, other, corner.swapped);
    }
  }
  return out;
}

export function cornerMemberIds(sketch: SketchRecord, relation: SketchCornerRelation): string[] {
  const prefix = cornerPrefix(relation.id);
  const ids: string[] = [];
  const take = (id: string) => {
    if (!id.startsWith(prefix) || id.slice(prefix.length).startsWith('repl::')) return;
    ids.push(id);
  };
  for (const line of sketch.lines) take(line.id);
  for (const arc of sketch.arcs) take(arc.id);
  return ids;
}

export function selectCornerGeometry(sketch: SketchRecord, relation: SketchCornerRelation): void {
  const selection = useSelectionStore.getState();
  selection.selectFeature(null);
  selection.setCurves(
    cornerMemberIds(sketch, relation).map((lineId) => ({
      kind: 'line',
      sketchId: sketch.id,
      lineId,
    })),
  );
}

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

function writePoint(
  entities: Record<string, SketchEntity>,
  solved: Record<string, number[]>,
  id: string,
  uv: [number, number],
  ownerId?: string,
) {
  const prev = entities[id];
  entities[id] = {
    id,
    kind: 'point',
    x: round6(uv[0]),
    y: round6(uv[1]),
    ...(prev?.kind === 'point' && prev.fixed ? { fixed: true } : {}),
    ...(ownerId ? { ownerId } : prev?.kind === 'point' && prev.ownerId ? { ownerId: prev.ownerId } : {}),
  };
  solved[id] = [round6(uv[0]), round6(uv[1])];
}

function lineEnds(
  params: SketchParams,
  line: SketchLine,
  ctx: EvalContext,
): { a: [number, number]; b: [number, number]; p1: string; p2: string } | null {
  const ent = params.entities?.[line.id];
  const p1 = ent?.kind === 'line' ? ent.p1 : line.p1 ?? `${line.id}_p1`;
  const p2 = ent?.kind === 'line' ? ent.p2 : line.p2 ?? `${line.id}_p2`;
  const s1 = params.solved?.[p1];
  const s2 = params.solved?.[p2];
  if (s1 && s2 && s1.length >= 2 && s2.length >= 2) {
    return { a: [s1[0], s1[1]], b: [s2[0], s2[1]], p1, p2 };
  }
  try {
    const uv = lineUv(line, ctx);
    return { a: uv.start, b: uv.end, p1, p2 };
  } catch {
    return null;
  }
}

function intersectLines(
  a1: [number, number],
  a2: [number, number],
  b1: [number, number],
  b2: [number, number],
): [number, number] | null {
  const dax = a2[0] - a1[0];
  const day = a2[1] - a1[1];
  const dbx = b2[0] - b1[0];
  const dby = b2[1] - b1[1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((b1[0] - a1[0]) * dby - (b1[1] - a1[1]) * dbx) / denom;
  return [a1[0] + t * dax, a1[1] + t * day];
}

function setLineEnd(
  params: SketchParams,
  line: SketchLine,
  which: 'p1' | 'p2',
  uv: [number, number],
  ctx: EvalContext,
) {
  const ends = lineEnds(params, line, ctx);
  if (!ends) return;
  const a = which === 'p1' ? uv : ends.a;
  const b = which === 'p2' ? uv : ends.b;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return;
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const next: SketchLine = {
    ...line,
    start: [round6(a[0]), round6(a[1])],
    length: `${round6(len)} mm`,
    angle: `${round6(deg)} deg`,
    p1: ends.p1,
    p2: ends.p2,
  };
  params.lines = params.lines.map((item) => (item.id === line.id ? next : item));
  const entities = { ...(params.entities ?? {}) };
  const solved = { ...(params.solved ?? {}) };
  writePoint(entities, solved, ends.p1, a, line.id);
  writePoint(entities, solved, ends.p2, b, line.id);
  params.entities = entities;
  params.solved = solved;
}

function closerEnd(
  a: [number, number],
  b: [number, number],
  vertex: [number, number],
): 'p1' | 'p2' | null {
  const da = Math.hypot(a[0] - vertex[0], a[1] - vertex[1]);
  const db = Math.hypot(b[0] - vertex[0], b[1] - vertex[1]);
  if (Math.min(da, db) < 0.02) return null;
  return da <= db ? 'p1' : 'p2';
}

function extendLineTo(params: SketchParams, lineId: string, vertex: [number, number], ctx: EvalContext) {
  const line = params.lines.find((item) => item.id === lineId);
  if (!line) return;
  const ends = lineEnds(params, line, ctx);
  if (!ends) return;
  const which = closerEnd(ends.a, ends.b, vertex);
  if (!which) return;
  setLineEnd(params, line, which, vertex, ctx);
}

function minorMid(
  center: [number, number],
  radius: number,
  start: [number, number],
  end: [number, number],
  prefer: [number, number],
): [number, number] {
  const a1 = Math.atan2(start[1] - center[1], start[0] - center[0]);
  let a2 = Math.atan2(end[1] - center[1], end[0] - center[0]);
  while (a2 <= a1) a2 += Math.PI * 2;
  const short: [number, number] = [
    center[0] + radius * Math.cos((a1 + a2) * 0.5),
    center[1] + radius * Math.sin((a1 + a2) * 0.5),
  ];
  const longAng = (a1 + a2) * 0.5 + Math.PI;
  const long: [number, number] = [center[0] + radius * Math.cos(longAng), center[1] + radius * Math.sin(longAng)];
  const ds = Math.hypot(short[0] - prefer[0], short[1] - prefer[1]);
  const dl = Math.hypot(long[0] - prefer[0], long[1] - prefer[1]);
  return ds <= dl ? short : long;
}

function extendArcTo(params: SketchParams, arcId: string, vertex: [number, number]) {
  const arcs = params.arcs ?? [];
  const arc = arcs.find((item) => item.id === arcId);
  if (!arc) return;
  const fit = fitArc(arc.start, arc.end, arc.mid);
  if (!fit) return;
  if (Math.abs(Math.hypot(vertex[0] - fit.center[0], vertex[1] - fit.center[1]) - fit.radius) > 0.75) return;
  const ds = Math.hypot(arc.start[0] - vertex[0], arc.start[1] - vertex[1]);
  const de = Math.hypot(arc.end[0] - vertex[0], arc.end[1] - vertex[1]);
  if (Math.min(ds, de) < 0.02) return;
  const start = ds <= de ? vertex : arc.start;
  const end = ds <= de ? arc.end : vertex;
  const mid = minorMid(fit.center, fit.radius, start, end, arc.mid);
  const next: SketchArc = {
    ...arc,
    start: [round6(start[0]), round6(start[1])],
    end: [round6(end[0]), round6(end[1])],
    mid: [round6(mid[0]), round6(mid[1])],
  };
  params.arcs = arcs.map((item) => (item.id === arc.id ? next : item));
  const entities = { ...(params.entities ?? {}) };
  const solved = { ...(params.solved ?? {}) };
  if (next.p1) writePoint(entities, solved, next.p1, next.start, next.id);
  if (next.p2) writePoint(entities, solved, next.p2, next.end, next.id);
  const again = fitArc(next.start, next.end, next.mid);
  if (again && next.centerId) writePoint(entities, solved, next.centerId, again.center, next.id);
  if (again) {
    solved[next.id] = [again.center[0], again.center[1], again.radius, again.startAng, again.endAng, again.endAng >= again.startAng ? 1 : -1];
  }
  params.entities = entities;
  params.solved = solved;
}

function generatedCurves(params: SketchParams, relationId: string): string[] {
  const prefix = cornerPrefix(relationId);
  return curveIdsOf(params).filter((id) => id.startsWith(prefix));
}

function pairFromGenerated(relationId: string, curveId: string): [string, string] | null {
  const prefix = cornerPrefix(relationId);
  if (!curveId.startsWith(prefix)) return null;
  const rest = curveId.slice(prefix.length).replace(/__chamfer$/, '');
  if (rest.startsWith('repl::')) return null;
  const bar = rest.indexOf('|');
  if (bar <= 0) return null;
  const left = rest.slice(0, bar);
  const right = rest.slice(bar + 1);
  if (!left || !right) return null;
  return [left, right];
}

function cornerVertex(params: SketchParams, line1Id: string, line2Id: string, ctx: EvalContext): [number, number] | null {
  const line1 = params.lines.find((item) => item.id === line1Id);
  const line2 = params.lines.find((item) => item.id === line2Id);
  if (line1 && line2) {
    const a = lineEnds(params, line1, ctx);
    const b = lineEnds(params, line2, ctx);
    if (!a || !b) return null;
    return intersectLines(a.a, a.b, b.a, b.b);
  }
  return null;
}

function applySnaps(params: SketchParams, relation: SketchCornerRelation) {
  if (!relation.snaps?.length) return;
  const entities = { ...(params.entities ?? {}) };
  const solved = { ...(params.solved ?? {}) };
  params.splines = (params.splines ?? []).map((spline) => {
    const snap = relation.snaps?.find((item) => item.id === spline.id);
    if (!snap) return spline;
    const ptIds = snap.ptIds ?? spline.ptIds;
    for (let i = 0; i < snap.points.length; i += 1) {
      const pointId = ptIds?.[i];
      if (pointId) writePoint(entities, solved, pointId, snap.points[i], spline.id);
    }
    return {
      ...spline,
      points: snap.points.map((point) => [point[0], point[1]] as [number, number]),
      ...(snap.closed ? { closed: true } : {}),
      ...(ptIds ? { ptIds } : {}),
    };
  });
  params.entities = entities;
  params.solved = solved;
}

function recreateMissingCircles(params: SketchParams, relation: SketchCornerRelation) {
  const prefix = `${cornerPrefix(relation.id)}repl::`;
  const replacements = (params.arcs ?? []).filter((arc) => arc.id.startsWith(prefix));
  if (replacements.length === 0) return;
  const fit = fitArc(replacements[0].start, replacements[0].end, replacements[0].mid);
  if (!fit) return;
  for (const corner of relation.corners) {
    for (const id of [corner.line1Id, corner.line2Id]) {
      if (hasCurve(params, id)) continue;
      const centerId = `${id}_c`;
      params.circles = [
        ...(params.circles ?? []),
        { id, center: [round6(fit.center[0]), round6(fit.center[1])], radius: `${round6(fit.radius)} mm`, centerId },
      ];
      const entities = { ...(params.entities ?? {}) };
      const solved = { ...(params.solved ?? {}) };
      writePoint(entities, solved, centerId, fit.center, id);
      entities[id] = { id, kind: 'circle', center: centerId, radius: round6(fit.radius) };
      solved[id] = [round6(fit.center[0]), round6(fit.center[1]), round6(fit.radius)];
      params.entities = entities;
      params.solved = solved;
    }
  }
}

function deleteGenerated(params: SketchParams, relation: SketchCornerRelation) {
  const broken = new Set(relation.brokenIds ?? []);
  const prefix = cornerPrefix(relation.id);
  const drop = (id: string) => id.startsWith(prefix) && !broken.has(id);
  const dropped = new Set(curveIdsOf(params).filter(drop));
  const entities = { ...(params.entities ?? {}) };
  const solved = { ...(params.solved ?? {}) };
  for (const id of Object.keys(entities)) {
    if (dropped.has(id) || [...dropped].some((curveId) => id.startsWith(`${curveId}_`) || id.startsWith(`${curveId}::`))) {
      delete entities[id];
    }
  }
  for (const id of Object.keys(solved)) {
    if (dropped.has(id) || [...dropped].some((curveId) => id.startsWith(`${curveId}_`) || id.startsWith(`${curveId}::`))) {
      delete solved[id];
    }
  }
  params.lines = params.lines.filter((line) => !drop(line.id));
  params.circles = (params.circles ?? []).filter((circle) => !drop(circle.id));
  params.arcs = (params.arcs ?? []).filter((arc) => !drop(arc.id));
  params.splines = (params.splines ?? []).filter((spline) => !drop(spline.id));
  params.entities = entities;
  params.solved = solved;
}

function extendPair(params: SketchParams, line1Id: string, line2Id: string, ctx: EvalContext) {
  const vertex = cornerVertex(params, line1Id, line2Id, ctx);
  if (vertex) {
    extendLineTo(params, line1Id, vertex, ctx);
    extendLineTo(params, line2Id, vertex, ctx);
    return;
  }
  const line = params.lines.find((item) => item.id === line1Id) ?? params.lines.find((item) => item.id === line2Id);
  const arcId = params.arcs?.find((item) => item.id === line1Id || item.id === line2Id)?.id;
  if (!line || !arcId) return;
  const ends = lineEnds(params, line, ctx);
  const arc = params.arcs?.find((item) => item.id === arcId);
  if (!ends || !arc) return;
  const fit = fitArc(arc.start, arc.end, arc.mid);
  if (!fit) return;
  const candidates = lineCircleHits(ends.a, ends.b, fit.center, fit.radius);
  if (candidates.length === 0) return;
  const score = (point: [number, number]) =>
    Math.min(
      Math.hypot(point[0] - arc.start[0], point[1] - arc.start[1]),
      Math.hypot(point[0] - arc.end[0], point[1] - arc.end[1]),
    );
  candidates.sort((a, b) => score(a) - score(b));
  const hit = candidates[0];
  extendLineTo(params, line.id, hit, ctx);
  extendArcTo(params, arcId, hit);
}

function lineCircleHits(
  a: [number, number],
  b: [number, number],
  center: [number, number],
  radius: number,
): [number, number][] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const fx = a[0] - center[0];
  const fy = a[1] - center[1];
  const aa = dx * dx + dy * dy;
  const bb = 2 * (fx * dx + fy * dy);
  const cc = fx * fx + fy * fy - radius * radius;
  const disc = bb * bb - 4 * aa * cc;
  if (aa < 1e-12 || disc < 0) return [];
  const root = Math.sqrt(disc);
  const out: [number, number][] = [];
  for (const t of [(-bb - root) / (2 * aa), (-bb + root) / (2 * aa)]) {
    if (!Number.isFinite(t)) continue;
    out.push([a[0] + t * dx, a[1] + t * dy]);
  }
  return out;
}

function pointIdsOf(params: SketchParams, curveId: string): string[] {
  const ent = params.entities?.[curveId];
  if (ent?.kind === 'line') return [ent.p1, ent.p2];
  if (ent?.kind === 'arc') return [ent.p1, ent.p2, ent.center];
  if (ent?.kind === 'circle') return [ent.center];
  if (ent?.kind === 'spline') return [...ent.ptIds];
  const line = params.lines.find((item) => item.id === curveId);
  if (line) return [line.p1, line.p2].filter((id): id is string => Boolean(id));
  const arc = params.arcs?.find((item) => item.id === curveId);
  if (arc) return [arc.p1, arc.p2, arc.centerId].filter((id): id is string => Boolean(id));
  return [];
}

/** A constraint or dimension on one copy arc breaks only that arc out. */
function breakReferencedCopyArcs(params: SketchParams): SketchParams {
  const relations = params.cornerRelations ?? [];
  if (relations.length === 0) return params;
  const known = new Set<string>();
  for (const relation of relations) {
    for (const id of generatedCurves(params, relation.id)) {
      if (id.includes('pcopy_')) known.add(id);
    }
  }
  if (known.size === 0) return params;
  const hit = new Set<string>();
  const consider = (ref: string) => {
    if (known.has(ref)) hit.add(ref);
  };
  for (const constraint of Object.values(params.constraints ?? {})) {
    for (const ref of constraint.refs) consider(ref);
  }
  for (const dimension of Object.values(params.dimensions ?? {})) {
    for (const ref of dimension.refs) consider(ref);
  }
  if (hit.size === 0) return params;
  return {
    ...params,
    cornerRelations: relations.map((relation) => {
      const added = [...hit].filter((id) => id.startsWith(cornerPrefix(relation.id)));
      if (added.length === 0) return relation;
      return { ...relation, brokenIds: [...new Set([...(relation.brokenIds ?? []), ...added])] };
    }),
  };
}

/**
 * A line dimension is the trimmed length between fillet and chamfer starts.
 * The solve runs on the sharp corners, so the driving distance has to include
 * those setbacks or confirm shortens the whole line.
 * The returned map is only for the solver. The stored dimension stays trimmed.
 */
function filletOptionsOf(relation: SketchCornerRelation): SketchFilletOptions | undefined {
  if (relation.kind !== 'fillet') return undefined;
  return {
    filletType: relation.filletType ?? 'constant',
    distance2: relation.distance2,
    continuity: relation.continuity ?? 'circular',
    fullness: relation.fullness,
    skew: relation.skew,
    printFlip: relation.printFlip,
    printAngle: relation.printAngle,
  };
}

export function inflateTrimmedLineDimensions(
  params: SketchParams,
  dimensions: Record<string, SketchDimension>,
  ctx: EvalContext,
): Record<string, SketchDimension> {
  const relations = params.cornerRelations ?? [];
  if (relations.length === 0) return dimensions;
  const along = new Map<string, number>();
  const sketch = recordFromParams('sharp', params);
  for (const relation of relations) {
    const spec =
      relation.kind === 'fillet'
        ? {
            mode: 'fillet' as const,
            val1: relation.radius ?? 0,
            val2: relation.filletType === 'twoDistances' ? (relation.distance2 ?? relation.radius ?? 0) : (relation.radius ?? 0),
          }
        : relation.mode === 'twoDistance'
          ? {
              mode: 'chamferTwoDistance' as const,
              val1: relation.distance1 ?? 0,
              val2: relation.distance2 ?? relation.distance1 ?? 0,
            }
          : { mode: 'chamferEqual' as const, val1: relation.distance1 ?? 0, val2: relation.distance1 ?? 0 };
    if (!(spec.val1 > 0)) continue;
    const broken = new Set(relation.brokenIds ?? []);
    const picks = expandCornerPicks(params, relation).filter(
      (pick) => !broken.has(cornerGeneratedId(relation.id, pick.line1Id, pick.line2Id)),
    );
    if (picks.length === 0) continue;
    for (const item of cornerSetbacks(sketch, picks, spec.mode, spec.val1, spec.val2, ctx, filletOptionsOf(relation))) {
      along.set(item.lineId, (along.get(item.lineId) ?? 0) + item.setback);
    }
  }
  if (along.size === 0) return dimensions;
  let changed = false;
  const next: Record<string, SketchDimension> = { ...dimensions };
  for (const dim of Object.values(dimensions)) {
    if (dim.driving === false || dim.offset || !dim.trimmedLine || dim.id.startsWith('__line_len_')) continue;
    if (dim.refs.length !== 1) continue;
    if (dim.kind !== 'distance' && dim.kind !== 'horizontalDistance' && dim.kind !== 'verticalDistance') continue;
    const extra = along.get(dim.refs[0]);
    const line = params.lines.find((item) => item.id === dim.refs[0]);
    if (!extra || extra < 1e-6 || !line) continue;
    let add = extra;
    if (dim.kind !== 'distance') {
      const uv = lineUv(line, ctx);
      const dx = uv.end[0] - uv.start[0];
      const dy = uv.end[1] - uv.start[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      add = extra * (Math.abs(dim.kind === 'horizontalDistance' ? dx : dy) / len);
    }
    let mm: number;
    try {
      mm = lengthMm(dim.expr, ctx);
    } catch {
      continue;
    }
    next[dim.id] = { ...dim, expr: toExpression(`${mm + add} mm`, 'length') };
    changed = true;
  }
  return changed ? next : dimensions;
}

/**
 * Put linked fillets and chamfers back to sharp corners, and drop the arcs and
 * bevels they generated. A copy the user broke out stays.
 */
export function restoreCornerRelations(params: SketchParams, ctx: EvalContext = { variables: {} }): SketchParams {
  const marked = breakReferencedCopyArcs(params);
  const relations = marked.cornerRelations ?? [];
  if (relations.length === 0) return marked;
  const next: SketchParams = {
    ...marked,
    lines: [...marked.lines],
    circles: [...(marked.circles ?? [])],
    arcs: [...(marked.arcs ?? [])],
    splines: [...(marked.splines ?? [])],
    entities: { ...(marked.entities ?? {}) },
    solved: { ...(marked.solved ?? {}) },
  };
  for (let i = relations.length - 1; i >= 0; i -= 1) {
    const relation = relations[i];
    applySnaps(next, relation);
    recreateMissingCircles(next, relation);
    const broken = new Set(relation.brokenIds ?? []);
    for (const curveId of generatedCurves(next, relation.id)) {
      if (broken.has(curveId)) continue;
      const pair = pairFromGenerated(relation.id, curveId);
      if (!pair) continue;
      extendPair(next, pair[0], pair[1], ctx);
    }
    deleteGenerated(next, relation);
  }
  return next;
}

function recordFromParams(id: string, params: SketchParams): SketchRecord {
  return {
    id,
    name: id,
    plane: params.plane,
    lines: params.lines,
    circles: params.circles ?? [],
    arcs: params.arcs ?? [],
    splines: params.splines ?? [],
    ellipses: params.ellipses ?? [],
    entities: params.entities ?? {},
    constraints: params.constraints ?? {},
    dimensions: params.dimensions ?? {},
    solved: params.solved ?? {},
    placement: params.placement ?? null,
    outline: params.outline ?? [],
    outlineState: params.outlineState,
    host: null,
    offsets: params.offsets,
    patterns: params.patterns,
    cornerRelations: params.cornerRelations,
  };
}

function snapshotSplines(params: SketchParams, picks: readonly CornerPick[]): SketchCornerRelation['snaps'] {
  const ids = new Set(picks.flatMap((pick) => [pick.line1Id, pick.line2Id]));
  const snaps = [];
  for (const spline of params.splines ?? []) {
    if (!ids.has(spline.id)) continue;
    snaps.push({
      id: spline.id,
      points: spline.points.map((point) => [point[0], point[1]] as [number, number]),
      ...(spline.closed ? { closed: true } : {}),
      ...(spline.ptIds ? { ptIds: [...spline.ptIds] } : {}),
    });
  }
  return snaps;
}

/** Rebuild every fillet and chamfer from the solved sketch, in the order they were made. */
export function regenerateCornerRelations(
  feature: FeatureNode,
  params: SketchParams,
  ctx: EvalContext,
): SketchParams {
  const relations = params.cornerRelations ?? [];
  if (relations.length === 0) return params;
  let current: SketchParams = {
    ...params,
    lines: [...params.lines],
    circles: [...(params.circles ?? [])],
    arcs: [...(params.arcs ?? [])],
    splines: [...(params.splines ?? [])],
  };
  const stored: SketchCornerRelation[] = [];
  for (const relation of relations) {
    const broken = new Set(relation.brokenIds ?? []);
    const picks = expandCornerPicks(current, relation).filter(
      (pick) => !broken.has(cornerGeneratedId(relation.id, pick.line1Id, pick.line2Id)),
    );
    if (picks.length === 0) {
      stored.push(relation);
      continue;
    }
    const snaps = snapshotSplines(current, picks);
    const ids = picks.map((pick) => cornerGeneratedId(relation.id, pick.line1Id, pick.line2Id));
    let replacement = 0;
    const record = recordFromParams(feature.id, current);
    const distance1 = relation.kind === 'fillet' ? relation.radius ?? 0 : relation.distance1 ?? 0;
    const distance2 =
      relation.kind === 'fillet'
        ? relation.filletType === 'twoDistances'
          ? (relation.distance2 ?? distance1)
          : distance1
        : (relation.distance2 ?? distance1);
    const cut = cutCornerGeometry(
      record,
      picks,
      relation.kind,
      distance1,
      distance2,
      relation.mode ?? 'equal',
      ids,
      ctx,
      () => `${cornerPrefix(relation.id)}repl::${replacement++}`,
      filletOptionsOf(relation),
    );
    if (!cut) {
      const title = cornerDisplayTitle(relation.kind, cornerKindIndex(relations, relation.id));
      throw new Error(`${title} could not be rebuilt.`);
    }
    current = {
      ...current,
      lines: cut.lines,
      circles: cut.circles,
      arcs: cut.arcs,
      splines: cut.splines,
      entities: cut.entities,
      solved: cut.solved,
    };
    stored.push({
      ...relation,
      ...(snaps && snaps.length > 0 ? { snaps } : {}),
    });
  }
  return { ...current, cornerRelations: stored };
}

function generatedGoingAway(
  params: SketchParams,
  previous: SketchCornerRelation,
  next: SketchCornerRelation | null,
): string[] {
  const removed: string[] = [];
  for (const curveId of generatedCurves(params, previous.id)) {
    if ((previous.brokenIds ?? []).includes(curveId)) continue;
    if (!next) {
      removed.push(curveId);
      continue;
    }
    const pair = pairFromGenerated(previous.id, curveId);
    if (!pair) {
      const still = next.corners.some((corner) => curveId.includes(corner.line1Id) || curveId.includes(corner.line2Id));
      if (!still) removed.push(curveId);
      continue;
    }
    const kept = next.corners.some((corner) => {
      const u1 = ultimateSource(pair[0]);
      const u2 = ultimateSource(pair[1]);
      return (
        (corner.line1Id === pair[0] && corner.line2Id === pair[1]) ||
        (corner.line1Id === pair[1] && corner.line2Id === pair[0]) ||
        (corner.line1Id === u1 && corner.line2Id === u2) ||
        (corner.line1Id === u2 && corner.line2Id === u1)
      );
    });
    if (!kept) removed.push(curveId);
  }
  return removed;
}

/**
 * Refuse an edit that would delete a curve a later pattern, fillet, chamfer, or
 * feature still points at. The caller leaves the document unchanged by throwing.
 */
export function assertCornerConsumers(
  doc: DocumentModel,
  sketchId: string,
  removed: readonly string[],
  patterns: SketchParams['patterns'],
  relations: readonly SketchCornerRelation[],
): { patterns: SketchParams['patterns']; relations: SketchCornerRelation[] } {
  const gone = new Set(removed);
  if (gone.size === 0) return { patterns, relations: [...relations] };
  const nextPatterns = [];
  for (const pattern of patterns ?? []) {
    const sourceIds = pattern.sourceIds.filter((id) => !gone.has(id));
    if (sourceIds.length === 0) {
      throw new Error('A later pattern uses geometry this edit removed and has nothing left to rebuild from.');
    }
    nextPatterns.push(sourceIds.length === pattern.sourceIds.length ? pattern : { ...pattern, sourceIds });
  }
  for (const relation of relations) {
    for (const corner of relation.corners) {
      if (gone.has(corner.line1Id) || gone.has(corner.line2Id)) {
        const title = cornerDisplayTitle(relation.kind, cornerKindIndex(relations, relation.id));
        throw new Error(`${title} uses geometry this edit removed.`);
      }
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
  return { patterns: patterns ? nextPatterns : patterns, relations: [...relations] };
}

export function upsertCornerRelation(sketch: SketchRecord, relation: SketchCornerRelation): SketchCornerRelation[] {
  const list = sketch.cornerRelations ?? [];
  const previous = list.find((item) => item.id === relation.id);
  const brokenIds = [...new Set([...(previous?.brokenIds ?? []), ...(relation.brokenIds ?? [])])];
  const stored: SketchCornerRelation = {
    ...relation,
    ...(brokenIds.length > 0 ? { brokenIds } : {}),
    ...(previous?.snaps?.length && !relation.snaps ? { snaps: previous.snaps } : {}),
  };
  return previous ? list.map((item) => (item.id === stored.id ? stored : item)) : [...list, stored];
}

export function cornersRemovedBy(
  sketch: SketchRecord,
  relation: SketchCornerRelation,
): string[] {
  const previous = (sketch.cornerRelations ?? []).find((item) => item.id === relation.id);
  if (!previous) return [];
  return generatedGoingAway(paramsOf(sketch), previous, relation);
}

export function deleteCornerRelation(doc: DocumentModel, sketch: SketchRecord, relationId: string): SketchParams {
  const relations = sketch.cornerRelations ?? [];
  const relation = relations.find((item) => item.id === relationId);
  if (!relation) throw new Error(`No fillet or chamfer '${relationId}' in '${sketch.name}'.`);
  const params = paramsOf(sketch);
  const removed = generatedGoingAway(params, relation, null);
  const remaining = relations.filter((item) => item.id !== relationId);
  const checked = assertCornerConsumers(doc, sketch.id, removed, sketch.patterns, remaining);
  const restored = restoreCornerRelations(
    { ...params, cornerRelations: [relation] },
    { variables: {} },
  );
  return {
    ...restored,
    patterns: checked.patterns,
    cornerRelations: checked.relations,
  };
}

function paramsOf(sketch: SketchRecord): SketchParams {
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
    ...(sketch.outlineState ? { outlineState: sketch.outlineState } : {}),
    ...(sketch.offsets?.length ? { offsets: sketch.offsets } : {}),
    ...(sketch.patterns?.length ? { patterns: sketch.patterns } : {}),
    ...(sketch.cornerRelations?.length ? { cornerRelations: sketch.cornerRelations } : {}),
    ...(sketch.ellipses.length ? { ellipses: sketch.ellipses } : {}),
  };
}

/** The sketch the fillet tool picks on. Editing restores the eaten corners without writing. */
export function sketchForCornerTool(
  sketch: SketchRecord,
  editingId: string | null,
  ctx: EvalContext,
): SketchRecord {
  if (!editingId) return sketch;
  const relation = sketch.cornerRelations?.find((item) => item.id === editingId);
  if (!relation) return sketch;
  const restored = restoreCornerRelations(
    { ...paramsOf(sketch), cornerRelations: [relation] },
    ctx,
  );
  return {
    ...sketch,
    lines: restored.lines,
    circles: restored.circles ?? [],
    arcs: restored.arcs ?? [],
    splines: restored.splines ?? [],
    entities: restored.entities ?? sketch.entities,
    solved: restored.solved ?? sketch.solved,
  };
}

/**
 * Restore moves a trimmed endpoint back to the sharp corner before the solve.
 * A drag target still names the trimmed position, so shift it by the same amount.
 */
export function shiftDragTargetsForRestore(
  before: Record<string, number[]> | undefined,
  after: Record<string, number[]> | undefined,
  targets: readonly DragTarget[],
): DragTarget[] {
  if (!before || !after) return [...targets];
  return targets.map((target) => {
    const prior = before[target.pointId];
    const next = after[target.pointId];
    if (!prior || !next || prior.length < 2 || next.length < 2) return target;
    return {
      ...target,
      x: target.x + (next[0] - prior[0]),
      y: target.y + (next[1] - prior[1]),
    };
  });
}

/** Dragging one copy arc breaks only that arc. Dragging it with both legs keeps it linked. */
export function prepareCornerDrag(params: SketchParams, pointIds: readonly string[]): SketchParams {
  const relations = params.cornerRelations ?? [];
  if (relations.length === 0 || pointIds.length === 0) return params;
  const dragged = new Set(pointIds);
  let changed = false;
  const next = relations.map((relation) => {
    const added: string[] = [];
    for (const curveId of generatedCurves(params, relation.id)) {
      if ((relation.brokenIds ?? []).includes(curveId) || !curveId.includes('pcopy_')) continue;
      const owned = pointIdsOf(params, curveId);
      if (!owned.some((id) => dragged.has(id))) continue;
      const pair = pairFromGenerated(relation.id, curveId);
      const legs = pair ? [...pointIdsOf(params, pair[0]), ...pointIdsOf(params, pair[1])] : [];
      if (legs.length > 0 && legs.every((id) => dragged.has(id))) continue;
      added.push(curveId);
    }
    if (added.length === 0) return relation;
    changed = true;
    return { ...relation, brokenIds: [...new Set([...(relation.brokenIds ?? []), ...added])] };
  });
  return changed ? { ...params, cornerRelations: next } : params;
}

/** Corners the tool is showing, including the pattern copies a fillet on the original will make. */
export function previewExpandedPicks(params: SketchParams, picks: readonly CornerPick[]): CornerPick[] {
  if (picks.length === 0) return [];
  return expandCornerPicks(params, { id: 'preview', kind: 'fillet', corners: picks.map((pick) => ({ ...pick })) });
}
