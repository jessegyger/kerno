import { mintId } from '../core/document/edit';
import type { EvalContext } from '../core/expressions/evaluator';
import { lengthMm } from '../core/expressions/parameters';
import {
  ORIGIN_POINT_ID,
  type SketchConstraint,
  type SketchEntity,
} from './constraints';
import {
  angleRadians,
  lineUv,
  SketchArc,
  SketchCircle,
  SketchLine,
  SketchParams,
  SketchRecord,
  SketchSpline,
  solveSketchParams,
} from './model';
import type { DragTarget } from './solver';

export interface SketchMovePreview {
  lines: { start: [number, number]; end: [number, number]; construction?: boolean }[];
  circles: { center: [number, number]; radius: number; construction?: boolean }[];
  arcs: { start: [number, number]; end: [number, number]; mid: [number, number]; construction?: boolean }[];
  splines: { points: [number, number][]; closed?: boolean; construction?: boolean }[];
  /** Glyph contours of patterned sketch text. Omitted when the selection has no text. */
  texts?: { contours: [number, number][][]; construction?: boolean }[];
}

export interface SketchMoveParams {
  entityIds: string[];
  pivot: [number, number];
  tx: number;
  ty: number;
  angle: number;
  copy: boolean;
}

function round6(n: number): number {
  const r = Math.round(n * 1e6) / 1e6;
  return r === 0 ? 0 : r;
}

export function transformUv(
  uv: [number, number],
  pivot: [number, number],
  tx: number,
  ty: number,
  angleDeg: number,
): [number, number] {
  const dx = uv[0] - pivot[0];
  const dy = uv[1] - pivot[1];
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    round6(pivot[0] + dx * c - dy * s + tx),
    round6(pivot[1] + dx * s + dy * c + ty),
  ];
}

function solvedPt(
  sketch: SketchRecord,
  ptId: string | undefined,
  fallback: [number, number],
): [number, number] {
  if (ptId) {
    const s = sketch.solved[ptId];
    if (s && s.length >= 2) return [s[0], s[1]];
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

function liveSplinePoints(
  sketch: SketchRecord,
  spline: SketchSpline,
): [number, number][] {
  const ent = sketch.entities[spline.id];
  const ptIds =
    ent?.kind === 'spline'
      ? ent.ptIds
      : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
  return spline.points.map((pt, i) => solvedPt(sketch, ptIds[i], pt));
}

export function computeSketchMovePivot(
  sketch: SketchRecord,
  entityIds: string[],
  ctx: EvalContext,
): [number, number] {
  const selected = new Set(entityIds);
  let minU = Infinity;
  let minV = Infinity;
  let maxU = -Infinity;
  let maxV = -Infinity;
  const include = (u: number, v: number) => {
    if (u < minU) minU = u;
    if (v < minV) minV = v;
    if (u > maxU) maxU = u;
    if (v > maxV) maxV = v;
  };

  for (const line of sketch.lines) {
    if (!selected.has(line.id)) continue;
    const [a, b] = liveLineEndpoints(sketch, line, ctx);
    include(a[0], a[1]);
    include(b[0], b[1]);
  }
  for (const circle of sketch.circles) {
    if (!selected.has(circle.id)) continue;
    const { center, radius } = liveCircle(sketch, circle, ctx);
    include(center[0] - radius, center[1] - radius);
    include(center[0] + radius, center[1] + radius);
  }
  for (const arc of sketch.arcs) {
    if (!selected.has(arc.id)) continue;
    const { start, end, mid } = liveArc(sketch, arc);
    include(start[0], start[1]);
    include(end[0], end[1]);
    include(mid[0], mid[1]);
  }
  for (const spline of sketch.splines) {
    if (!selected.has(spline.id)) continue;
    for (const pt of liveSplinePoints(sketch, spline)) {
      include(pt[0], pt[1]);
    }
  }

  if (!Number.isFinite(minU)) return [0, 0];
  return [round6((minU + maxU) / 2), round6((minV + maxV) / 2)];
}

export function computeSketchMovePreview(
  sketch: SketchRecord,
  entityIds: string[],
  pivot: [number, number],
  tx: number,
  ty: number,
  angleDeg: number,
  ctx: EvalContext,
): SketchMovePreview {
  const selected = new Set(entityIds);
  const preview: SketchMovePreview = {
    lines: [],
    circles: [],
    arcs: [],
    splines: [],
  };

  for (const line of sketch.lines) {
    if (!selected.has(line.id)) continue;
    const [a, b] = liveLineEndpoints(sketch, line, ctx);
    preview.lines.push({
      start: transformUv(a, pivot, tx, ty, angleDeg),
      end: transformUv(b, pivot, tx, ty, angleDeg),
      construction: line.construction,
    });
  }
  for (const circle of sketch.circles) {
    if (!selected.has(circle.id)) continue;
    const { center, radius } = liveCircle(sketch, circle, ctx);
    preview.circles.push({
      center: transformUv(center, pivot, tx, ty, angleDeg),
      radius,
      construction: circle.construction,
    });
  }
  for (const arc of sketch.arcs) {
    if (!selected.has(arc.id)) continue;
    const { start, end, mid } = liveArc(sketch, arc);
    preview.arcs.push({
      start: transformUv(start, pivot, tx, ty, angleDeg),
      end: transformUv(end, pivot, tx, ty, angleDeg),
      mid: transformUv(mid, pivot, tx, ty, angleDeg),
      construction: arc.construction,
    });
  }
  for (const spline of sketch.splines) {
    if (!selected.has(spline.id)) continue;
    const pts = liveSplinePoints(sketch, spline);
    preview.splines.push({
      points: pts.map((p) => transformUv(p, pivot, tx, ty, angleDeg)),
      closed: spline.closed,
      construction: spline.construction,
    });
  }

  return preview;
}

function isMultipleOf90(angleDeg: number): boolean {
  const norm = ((angleDeg % 180) + 180) % 180;
  return Math.abs(norm - 90) < 1e-3;
}

function isMultipleOf180(angleDeg: number): boolean {
  const norm = ((angleDeg % 180) + 180) % 180;
  return norm < 1e-3 || Math.abs(norm - 180) < 1e-3;
}

export function applySketchMoveCopy(
  sketch: SketchRecord,
  params: SketchMoveParams,
  ctx: EvalContext,
): { params: SketchParams; dragTargets?: DragTarget[]; createdIds: string[] } {
  const selected = new Set(params.entityIds);
  const { pivot, tx, ty, angle, copy } = params;
  const hasRot = !isMultipleOf180(angle) || Math.abs(angle % 360) > 1e-4;
  const rotMod90 = isMultipleOf90(angle);
  const rotMod180 = isMultipleOf180(angle);

  if (copy) {
    const nextLines = sketch.lines.slice();
    const nextCircles = sketch.circles.slice();
    const nextArcs = sketch.arcs.slice();
    const nextSplines = sketch.splines.slice();
    const nextEntities: Record<string, SketchEntity> = { ...sketch.entities };
    const nextConstraints: Record<string, SketchConstraint> = { ...sketch.constraints };
    const nextSolved: Record<string, number[]> = { ...sketch.solved };
    const pointMap = new Map<string, string>();
    const entityMap = new Map<string, string>();
    const createdIds: string[] = [];

    const mapPoint = (oldPtId: string | undefined, uv: [number, number]): string => {
      if (oldPtId && oldPtId !== ORIGIN_POINT_ID && pointMap.has(oldPtId)) {
        return pointMap.get(oldPtId)!;
      }
      const newPtId = mintId('pt_');
      const moved = transformUv(uv, pivot, tx, ty, angle);
      if (oldPtId && oldPtId !== ORIGIN_POINT_ID) {
        pointMap.set(oldPtId, newPtId);
      }
      nextEntities[newPtId] = {
        id: newPtId,
        kind: 'point',
        x: moved[0],
        y: moved[1],
      };
      nextSolved[newPtId] = [moved[0], moved[1]];
      return newPtId;
    };

    for (const line of sketch.lines) {
      if (!selected.has(line.id)) continue;
      const [a, b] = liveLineEndpoints(sketch, line, ctx);
      const ma = transformUv(a, pivot, tx, ty, angle);
      const mb = transformUv(b, pivot, tx, ty, angle);
      const dx = mb[0] - ma[0];
      const dy = mb[1] - ma[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const newId = mintId('l_');
      entityMap.set(line.id, newId);
      createdIds.push(newId);
      const p1 = mapPoint(line.p1 ?? `${line.id}_p1`, a);
      const p2 = mapPoint(line.p2 ?? `${line.id}_p2`, b);
      const angDeg = round6((Math.atan2(dy, dx) * 180) / Math.PI);
      const clonedLine: SketchLine = {
        id: newId,
        start: ma,
        length: hasRot ? String(round6(len)) : line.length,
        angle: hasRot ? `${angDeg} deg` : line.angle,
        ...(line.construction ? { construction: true } : {}),
        p1,
        p2,
      };
      nextLines.push(clonedLine);
      nextEntities[newId] = {
        id: newId,
        kind: 'line',
        p1,
        p2,
        ...(line.construction ? { construction: true } : {}),
      };
    }

    for (const circle of sketch.circles) {
      if (!selected.has(circle.id)) continue;
      const { center, radius } = liveCircle(sketch, circle, ctx);
      const mc = transformUv(center, pivot, tx, ty, angle);
      const newId = mintId('c_');
      entityMap.set(circle.id, newId);
      createdIds.push(newId);
      const centerId = mapPoint(circle.centerId ?? `${circle.id}_c`, center);
      nextCircles.push({
        id: newId,
        center: mc,
        radius: circle.radius,
        ...(circle.construction ? { construction: true } : {}),
        centerId,
      });
      nextEntities[newId] = {
        id: newId,
        kind: 'circle',
        center: centerId,
        radius,
        ...(circle.construction ? { construction: true } : {}),
      };
      nextSolved[newId] = [mc[0], mc[1], radius];
    }

    for (const arc of sketch.arcs) {
      if (!selected.has(arc.id)) continue;
      const { start, end, mid } = liveArc(sketch, arc);
      const ms = transformUv(start, pivot, tx, ty, angle);
      const me = transformUv(end, pivot, tx, ty, angle);
      const mm = transformUv(mid, pivot, tx, ty, angle);
      const newId = mintId('a_');
      entityMap.set(arc.id, newId);
      createdIds.push(newId);
      const p1 = mapPoint(arc.p1 ?? `${arc.id}_p1`, start);
      const p2 = mapPoint(arc.p2 ?? `${arc.id}_p2`, end);
      const oldArcEnt = sketch.entities[arc.id];
      const oldCenterId =
        arc.centerId ?? (oldArcEnt?.kind === 'arc' ? oldArcEnt.center : `${arc.id}_c`);
      const oldCenterPt = solvedPt(sketch, oldCenterId, [
        (start[0] + end[0]) / 2,
        (start[1] + end[1]) / 2,
      ]);
      const centerId = mapPoint(oldCenterId, oldCenterPt);
      const mc = transformUv(oldCenterPt, pivot, tx, ty, angle);
      const startAngle = Math.atan2(ms[1] - mc[1], ms[0] - mc[0]);
      const endAngle = Math.atan2(me[1] - mc[1], me[0] - mc[0]);
      const ccw = oldArcEnt?.kind === 'arc' ? oldArcEnt.ccw : true;
      nextArcs.push({
        id: newId,
        start: ms,
        end: me,
        mid: mm,
        ...(arc.construction ? { construction: true } : {}),
        p1,
        p2,
        centerId,
      });
      nextEntities[newId] = {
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
      const movedPts = pts.map((p) => transformUv(p, pivot, tx, ty, angle));
      const newId = mintId('sp_');
      entityMap.set(spline.id, newId);
      createdIds.push(newId);
      const oldEnt = sketch.entities[spline.id];
      const oldPtIds =
        oldEnt?.kind === 'spline'
          ? oldEnt.ptIds
          : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
      const newPtIds = pts.map((pt, i) => mapPoint(oldPtIds[i], pt));
      nextSplines.push({
        id: newId,
        points: movedPts,
        ...(spline.closed ? { closed: true } : {}),
        ...(spline.construction ? { construction: true } : {}),
        ptIds: newPtIds,
      });
      nextEntities[newId] = {
        id: newId,
        kind: 'spline',
        ptIds: newPtIds,
        ...(spline.closed ? { closed: true } : {}),
        ...(spline.construction ? { construction: true } : {}),
      };
    }

    // Clone internal constraints among the copied entities/points
    for (const con of Object.values(sketch.constraints)) {
      if (con.kind === 'fix') continue;
      if (con.refs.some((r) => r === ORIGIN_POINT_ID)) continue;
      const mappedRefs = con.refs.map((r) => entityMap.get(r) ?? pointMap.get(r) ?? null);
      if (mappedRefs.some((r) => r === null)) continue;
      let kind = con.kind;
      if (hasRot && (kind === 'horizontal' || kind === 'vertical')) {
        if (rotMod90) {
          kind = kind === 'horizontal' ? 'vertical' : 'horizontal';
        } else if (!rotMod180) {
          continue;
        }
      }
      const newConId = mintId('con_');
      nextConstraints[newConId] = {
        ...con,
        id: newConId,
        kind,
        refs: mappedRefs as string[],
      };
    }

    return {
      params: {
        plane: sketch.plane,
        lines: nextLines,
        circles: nextCircles,
        arcs: nextArcs,
        splines: nextSplines,
        entities: nextEntities,
        constraints: nextConstraints,
        dimensions: sketch.dimensions,
        solved: nextSolved,
        ...(sketch.placement ? { placement: sketch.placement } : {}),
        ...(sketch.outline.length ? { outline: sketch.outline } : {}),
      },
      createdIds,
    };
  }

  // Move mode (copy === false): Fusion 360 rules
  const movedPointIds = new Set<string>();
  const movedPointTargets = new Map<string, [number, number]>();
  const nextEntities: Record<string, SketchEntity> = { ...sketch.entities };
  const nextSolved: Record<string, number[]> = { ...sketch.solved };

  const movePoint = (ptId: string | undefined, uv: [number, number]) => {
    const moved = transformUv(uv, pivot, tx, ty, angle);
    if (ptId && ptId !== ORIGIN_POINT_ID) {
      movedPointIds.add(ptId);
      movedPointTargets.set(ptId, moved);
      const ent = nextEntities[ptId];
      if (ent?.kind === 'point') {
        nextEntities[ptId] = { ...ent, x: moved[0], y: moved[1] };
      }
      nextSolved[ptId] = [moved[0], moved[1]];
    }
    return moved;
  };

  const nextLines = sketch.lines.map((line) => {
    if (!selected.has(line.id)) return line;
    const [a, b] = liveLineEndpoints(sketch, line, ctx);
    const ma = movePoint(line.p1 ?? `${line.id}_p1`, a);
    const mb = movePoint(line.p2 ?? `${line.id}_p2`, b);
    const dx = mb[0] - ma[0];
    const dy = mb[1] - ma[1];
    const len = Math.hypot(dx, dy);
    const angDeg = len > 1e-9 ? round6((Math.atan2(dy, dx) * 180) / Math.PI) : angleRadians(line.angle, ctx);
    return {
      ...line,
      start: ma,
      angle: hasRot ? `${angDeg} deg` : line.angle,
    };
  });

  const nextCircles = sketch.circles.map((circle) => {
    if (!selected.has(circle.id)) return circle;
    const { center, radius } = liveCircle(sketch, circle, ctx);
    const mc = movePoint(circle.centerId ?? `${circle.id}_c`, center);
    nextSolved[circle.id] = [mc[0], mc[1], radius];
    return {
      ...circle,
      center: mc,
    };
  });

  const nextArcs = sketch.arcs.map((arc) => {
    if (!selected.has(arc.id)) return arc;
    const { start, end, mid } = liveArc(sketch, arc);
    const ms = movePoint(arc.p1 ?? `${arc.id}_p1`, start);
    const me = movePoint(arc.p2 ?? `${arc.id}_p2`, end);
    const mm = transformUv(mid, pivot, tx, ty, angle);
    const oldArcEnt = sketch.entities[arc.id];
    const centerId =
      arc.centerId ?? (oldArcEnt?.kind === 'arc' ? oldArcEnt.center : `${arc.id}_c`);
    const oldCenterPt = solvedPt(sketch, centerId, [
      (start[0] + end[0]) / 2,
      (start[1] + end[1]) / 2,
    ]);
    movePoint(centerId, oldCenterPt);
    return {
      ...arc,
      start: ms,
      end: me,
      mid: mm,
    };
  });

  const nextSplines = sketch.splines.map((spline) => {
    if (!selected.has(spline.id)) return spline;
    const ent = sketch.entities[spline.id];
    const ptIds =
      ent?.kind === 'spline'
        ? ent.ptIds
        : spline.ptIds ?? spline.points.map((_, i) => `${spline.id}_pt_${i}`);
    const pts = liveSplinePoints(sketch, spline);
    const movedPts = pts.map((pt, i) => movePoint(ptIds[i], pt));
    return {
      ...spline,
      points: movedPts,
    };
  });

  // Update constraints:
  // 1. If rotating, drop or swap horizontal/vertical on rotated lines.
  // 2. If a moved point is fixed or coincident with ORIGIN_POINT_ID, release that anchor so Move succeeds.
  const nextConstraints: Record<string, SketchConstraint> = {};
  for (const [id, con] of Object.entries(sketch.constraints)) {
    if (con.kind === 'fix' && con.refs.some((r) => movedPointIds.has(r))) {
      continue;
    }
    if (
      con.kind === 'coincident' &&
      con.refs.includes(ORIGIN_POINT_ID) &&
      con.refs.some((r) => r !== ORIGIN_POINT_ID && movedPointIds.has(r))
    ) {
      continue;
    }
    if (
      hasRot &&
      (con.kind === 'horizontal' || con.kind === 'vertical') &&
      con.refs.some((r) => selected.has(r))
    ) {
      if (rotMod90) {
        nextConstraints[id] = {
          ...con,
          kind: con.kind === 'horizontal' ? 'vertical' : 'horizontal',
        };
      } else if (rotMod180) {
        nextConstraints[id] = con;
      }
      continue;
    }
    nextConstraints[id] = con;
  }

  const dragTargets: DragTarget[] = Array.from(movedPointTargets.entries()).map(
    ([pointId, [x, y]]) => ({ pointId, x, y }),
  );

  return {
    params: {
      plane: sketch.plane,
      lines: nextLines,
      circles: nextCircles,
      arcs: nextArcs,
      splines: nextSplines,
      entities: nextEntities,
      constraints: nextConstraints,
      dimensions: sketch.dimensions,
      solved: nextSolved,
      ...(sketch.placement ? { placement: sketch.placement } : {}),
      ...(sketch.outline.length ? { outline: sketch.outline } : {}),
    },
    dragTargets,
    createdIds: [],
  };
}

export function solveSketchMoveCopy(
  sketch: SketchRecord,
  params: SketchMoveParams,
  ctx: EvalContext,
): { params: SketchParams; createdIds: string[] } {
  const applied = applySketchMoveCopy(sketch, params, ctx);
  const { params: solvedParams } = solveSketchParams(
    applied.params,
    ctx,
    applied.dragTargets && applied.dragTargets.length > 0 ? applied.dragTargets : undefined,
  );
  return { params: solvedParams, createdIds: applied.createdIds };
}
