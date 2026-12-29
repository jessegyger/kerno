import { mintId } from '../core/document/edit';
import type { EvalContext } from '../core/expressions/evaluator';
import { toExpression } from '../core/expressions/parameters';
import { fitArc } from './arc';
import { type SketchConstraint, type SketchDimension, type SketchEntity } from './constraints';
import {
  addScaled,
  buildCurveLegPair,
  buildTrimmedClosedSplinePoints,
  buildTrimmedOpenSplinePoints,
  CORNER_END_TOL_MM,
  CORNER_MIN_REMAINING_MM,
  CORNER_MIN_SETBACK_MM,
  CORNER_NODE_TOL_MM,
  cross2,
  curveEndPoint,
  curveEndPtId,
  curveStartPoint,
  curveStartPtId,
  dist2,
  dot2,
  estimateMaxFilletRadius,
  evalCurveAtS,
  evalLegAtS,
  findCurveCornerCandidates,
  norm2,
  normAngle,
  resolveSketchCurves,
  sampleLegSpanPolyline,
  solveFilletLegs,
  type CurveLeg,
  type ResolvedSketchCurve,
} from './cornerCurves';
import {
  isParametricExpr,
  lineUv,
  type SketchArc,
  type SketchCircle,
  type SketchFilletContinuity,
  type SketchFilletType,
  type SketchLine,
  type SketchRecord,
  type SketchSpline,
} from './model';

export type Uv = [number, number];

export interface CornerPick {
  line1Id: string;
  line2Id: string;
  swapped?: boolean;
  clickUv1?: Uv;
  clickUv2?: Uv;
  anchorUv?: Uv;
}

export type ChamferMode = 'equal' | 'twoDistance';

export interface SketchFilletOptions {
  filletType?: SketchFilletType;
  distance2?: number;
  continuity?: SketchFilletContinuity;
  fullness?: number;
  skew?: number;
  printFlip?: boolean;
  printAngle?: number;
}

export type CornerPreviewShape =
  | { kind: 'line'; a: Uv; b: Uv; invalid?: boolean; cornerIndex?: number }
  | { kind: 'polyline'; points: Uv[]; invalid?: boolean; cornerIndex?: number };

export interface SketchToolArrowFrame {
  id: 1 | 2;
  origin: Uv;
  axis: Uv;
  travel: number;
  /** Drag step multiplier: `deltaValue = deltaAlong * scale`. */
  scale: number;
  /** Place arrow body behind tip (`origin - axis`) pointing inward into the corner. */
  convex?: boolean;
  /** Optional upper limit in mm for this specific arrow. */
  maxAllowed?: number;
}

export interface ChamferCornerBadge {
  index: number;
  pick: CornerPick;
  vertex: Uv;
  chamferMid: Uv;
  bisector: Uv;
  theta: number;
  swapped: boolean;
}

export interface CornerPreviewResult {
  valid: boolean;
  error?: string;
  maxAllowed?: number;
  shapes: CornerPreviewShape[];
  guides: Array<[Uv, Uv]>;
  trimmedEndSegments: Array<[Uv, Uv]>;
  trimmedLines: Record<string, { a: Uv; b: Uv }>;
  trimmedCurves?: Record<string, Uv[]>;
  cornerBadges?: ChamferCornerBadge[];
  arrows: SketchToolArrowFrame[];
  invalidLineIds: string[];
}

export interface FilletChamferResult {
  lines: SketchLine[];
  circles: SketchCircle[];
  arcs: SketchArc[];
  splines: SketchSpline[];
  entities?: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  dimensions: Record<string, SketchDimension>;
  solved?: Record<string, number[]>;
}

export interface ResolvedSketchLine {
  id: string;
  a: Uv;
  b: Uv;
  p1Id: string;
  p2Id: string;
  construction: boolean;
}

export interface ResolvedCorner {
  line1: ResolvedSketchLine;
  line2: ResolvedSketchLine;
  vertex: Uv;
  /** Which endpoint of line1 is trimmed toward `vertex`. */
  trimEnd1: 'p1' | 'p2';
  /** Which endpoint of line2 is trimmed toward `vertex`. */
  trimEnd2: 'p1' | 'p2';
  /** Point ID at trimmed end of line1. */
  trimPtId1: string;
  /** Point ID at trimmed end of line2. */
  trimPtId2: string;
  /** Unit direction from `vertex` along kept leg of line1. */
  u1: Uv;
  /** Unit direction from `vertex` along kept leg of line2. */
  u2: Uv;
  /** Remaining distance from `vertex` to far end of line1. */
  avail1: number;
  /** Remaining distance from `vertex` to far end of line2. */
  avail2: number;
  /** Interior angle in radians between u1 and u2, in (0, PI). */
  theta: number;
  /** Half of interior angle in radians. */
  halfTheta: number;
  /** Unit bisector pointing between u1 and u2 into corner interior. */
  bisector: Uv;
}

interface ResolvedGeneralCorner {
  leg1: CurveLeg;
  leg2: CurveLeg;
  vertex: Uv;
  theta: number;
  halfTheta: number;
  bisector: Uv;
}

const TAU = Math.PI * 2;
const END_TOL_MM = CORNER_END_TOL_MM;
const NODE_TOL_MM = CORNER_NODE_TOL_MM;
const MIN_SETBACK_MM = CORNER_MIN_SETBACK_MM;
const MIN_REMAINING_MM = CORNER_MIN_REMAINING_MM;

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function lineFromEndpoints(
  id: string,
  a: Uv,
  b: Uv,
  p1Id: string,
  p2Id: string,
  construction?: boolean,
): SketchLine {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.max(1e-4, Math.hypot(dx, dy));
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  return {
    id,
    start: [round6(a[0]), round6(a[1])],
    length: toExpression(`${round6(len)} mm`, 'length'),
    angle: toExpression(`${round6(deg)} deg`, 'angle'),
    p1: p1Id,
    p2: p2Id,
    ...(construction ? { construction: true } : {}),
  };
}

export function resolveSketchLines(
  sketch: SketchRecord,
  ctx: EvalContext,
  includeConstruction = false,
): ResolvedSketchLine[] {
  const out: ResolvedSketchLine[] = [];
  for (const line of sketch.lines) {
    const ent = sketch.entities[line.id];
    const construction = line.construction === true || ent?.construction === true;
    if (!includeConstruction && construction) continue;
    const p1Id = ent?.kind === 'line' ? ent.p1 : line.p1 ?? `${line.id}_p1`;
    const p2Id = ent?.kind === 'line' ? ent.p2 : line.p2 ?? `${line.id}_p2`;
    let a: Uv | null = null;
    let b: Uv | null = null;
    const s1 = sketch.solved[p1Id];
    const s2 = sketch.solved[p2Id];
    if (s1 && s1.length >= 2 && s2 && s2.length >= 2 && Number.isFinite(s1[0]) && Number.isFinite(s2[0])) {
      a = [s1[0], s1[1]];
      b = [s2[0], s2[1]];
    } else {
      try {
        const uv = lineUv(line, ctx);
        a = uv.start;
        b = uv.end;
      } catch {
        continue;
      }
    }
    if (!a || !b || dist2(a, b) <= 1e-5) continue;
    out.push({ id: line.id, a, b, p1Id, p2Id, construction });
  }
  return out;
}

export function cornerKey(pick: CornerPick): string {
  return pick.line1Id < pick.line2Id
    ? `${pick.line1Id}|${pick.line2Id}`
    : `${pick.line2Id}|${pick.line1Id}`;
}

export function sameCornerPick(a: CornerPick, b: CornerPick): boolean {
  if (cornerKey(a) !== cornerKey(b)) return false;
  if (a.anchorUv && b.anchorUv) {
    return dist2(a.anchorUv, b.anchorUv) <= 1.0;
  }
  return true;
}

function arePointsCoincidentLinked(sketch: SketchRecord, ptA: string, ptB: string): boolean {
  if (ptA === ptB) return true;
  for (const con of Object.values(sketch.constraints)) {
    if (con.kind !== 'coincident') continue;
    if (con.refs.includes(ptA) && con.refs.includes(ptB)) return true;
  }
  return false;
}

/**
 * Resolves a valid straight-line corner formed by `line1Id` and `line2Id`.
 * Returns null if the lines are parallel, degenerate, or do not connect/intersect.
 */
export function resolveCornerLines(
  sketch: SketchRecord,
  line1Id: string,
  line2Id: string,
  ctx: EvalContext,
): ResolvedCorner | null {
  if (line1Id === line2Id) return null;
  const lines = resolveSketchLines(sketch, ctx, false);
  const line1 = lines.find((l) => l.id === line1Id);
  const line2 = lines.find((l) => l.id === line2Id);
  if (!line1 || !line2) return null;

  const len1 = dist2(line1.a, line1.b);
  const len2 = dist2(line2.a, line2.b);
  const d1 = norm2([line1.b[0] - line1.a[0], line1.b[1] - line1.a[1]]);
  const d2 = norm2([line2.b[0] - line2.a[0], line2.b[1] - line2.a[1]]);
  if (!d1 || !d2) return null;

  const denom = cross2(d1, d2);
  if (Math.abs(denom) <= 1e-4) return null;

  const diff: Uv = [line2.a[0] - line1.a[0], line2.a[1] - line1.a[1]];
  const s1 = cross2(diff, d2) / denom;
  const s2 = cross2(diff, d1) / denom;
  const vertex = addScaled(line1.a, d1, s1);

  const d1p1 = dist2(line1.a, vertex);
  const d1p2 = dist2(line1.b, vertex);
  const trimEnd1: 'p1' | 'p2' = d1p1 <= d1p2 ? 'p1' : 'p2';
  const nearPt1 = trimEnd1 === 'p1' ? line1.a : line1.b;
  const farPt1 = trimEnd1 === 'p1' ? line1.b : line1.a;
  const trimPtId1 = trimEnd1 === 'p1' ? line1.p1Id : line1.p2Id;

  const d2p1 = dist2(line2.a, vertex);
  const d2p2 = dist2(line2.b, vertex);
  const trimEnd2: 'p1' | 'p2' = d2p1 <= d2p2 ? 'p1' : 'p2';
  const nearPt2 = trimEnd2 === 'p1' ? line2.a : line2.b;
  const farPt2 = trimEnd2 === 'p1' ? line2.b : line2.a;
  const trimPtId2 = trimEnd2 === 'p1' ? line2.p1Id : line2.p2Id;

  const endpointsMeet =
    (dist2(nearPt1, vertex) <= END_TOL_MM && dist2(nearPt2, vertex) <= END_TOL_MM) ||
    (arePointsCoincidentLinked(sketch, trimPtId1, trimPtId2) &&
      dist2(nearPt1, vertex) <= 0.5 &&
      dist2(nearPt2, vertex) <= 0.5);
  const segmentsIntersect =
    s1 >= -END_TOL_MM && s1 <= len1 + END_TOL_MM && s2 >= -END_TOL_MM && s2 <= len2 + END_TOL_MM;

  if (!endpointsMeet && !segmentsIntersect) return null;

  const u1 = norm2([farPt1[0] - vertex[0], farPt1[1] - vertex[1]]);
  const u2 = norm2([farPt2[0] - vertex[0], farPt2[1] - vertex[1]]);
  if (!u1 || !u2) return null;

  const avail1 = dist2(vertex, farPt1);
  const avail2 = dist2(vertex, farPt2);
  if (avail1 <= END_TOL_MM || avail2 <= END_TOL_MM) return null;

  const dotVal = Math.max(-1, Math.min(1, dot2(u1, u2)));
  const theta = Math.acos(dotVal);
  if (theta <= 1e-3 || theta >= Math.PI - 1e-3) return null;
  const halfTheta = theta * 0.5;
  const bisector = norm2([u1[0] + u2[0], u1[1] + u2[1]]);
  if (!bisector) return null;

  return {
    line1,
    line2,
    vertex,
    trimEnd1,
    trimEnd2,
    trimPtId1,
    trimPtId2,
    u1,
    u2,
    avail1,
    avail2,
    theta,
    halfTheta,
    bisector,
  };
}

function resolveGeneralCorner(
  sketch: SketchRecord,
  pick: CornerPick,
  ctx: EvalContext,
  curvesCache?: ResolvedSketchCurve[],
): ResolvedGeneralCorner | null {
  if (pick.line1Id === pick.line2Id) return null;
  const curves = curvesCache ?? resolveSketchCurves(sketch, ctx, false);
  const c1 = curves.find((c) => c.id === pick.line1Id);
  const c2 = curves.find((c) => c.id === pick.line2Id);
  if (!c1 || !c2) return null;

  const candidates = findCurveCornerCandidates(sketch, c1, c2);
  if (candidates.length === 0) return null;

  let chosen = candidates[0];
  if (candidates.length > 1) {
    if (pick.anchorUv) {
      let bestD = Infinity;
      for (const cand of candidates) {
        const d = dist2(cand.vertex, pick.anchorUv);
        if (d < bestD) {
          bestD = d;
          chosen = cand;
        }
      }
      if (bestD > 2.0) return null;
    } else if (pick.clickUv2 || pick.clickUv1) {
      let bestScore = Infinity;
      for (const cand of candidates) {
        const d1 = pick.clickUv1 ? dist2(cand.vertex, pick.clickUv1) : 0;
        const d2 = pick.clickUv2 ? dist2(cand.vertex, pick.clickUv2) : 0;
        const score = d1 + d2;
        if (score < bestScore) {
          bestScore = score;
          chosen = cand;
        }
      }
    }
  } else if (pick.anchorUv && dist2(chosen.vertex, pick.anchorUv) > 2.0) {
    return null;
  }

  return buildCurveLegPair(c1, c2, chosen, pick.clickUv1, pick.clickUv2);
}

export function resolveCornerCandidate(
  sketch: SketchRecord,
  id1: string,
  id2: string,
  ctx: EvalContext,
  clickUv1?: Uv,
  clickUv2?: Uv,
  anchorUv?: Uv,
): CornerPick | null {
  const res = resolveGeneralCorner(
    sketch,
    { line1Id: id1, line2Id: id2, clickUv1, clickUv2, anchorUv },
    ctx,
  );
  if (!res) return null;
  const bothLines = res.leg1.curve.kind === 'line' && res.leg2.curve.kind === 'line';
  return {
    line1Id: id1,
    line2Id: id2,
    ...(clickUv1 ? { clickUv1 } : {}),
    ...(clickUv2 ? { clickUv2 } : {}),
    ...(!bothLines ? { anchorUv: res.vertex } : {}),
  };
}

export function doLinesFormCorner(
  sketch: SketchRecord,
  line1Id: string,
  line2Id: string,
  ctx: EvalContext,
): boolean {
  return resolveGeneralCorner(sketch, { line1Id, line2Id }, ctx) !== null;
}

export function doCurvesFormCorner(
  sketch: SketchRecord,
  id1: string,
  id2: string,
  ctx: EvalContext,
  clickUv1?: Uv,
  clickUv2?: Uv,
): boolean {
  return resolveGeneralCorner(sketch, { line1Id: id1, line2Id: id2, clickUv1, clickUv2 }, ctx) !== null;
}

/**
 * Finds a 2-curve corner when hovering/clicking directly on a vertex node.
 * Returns null if 0, 1, or 3+ curves meet at that node.
 */
export function findNodeTwoCurveCorner(
  sketch: SketchRecord,
  pointId: string | null,
  pointUv: Uv,
  ctx: EvalContext,
): CornerPick | null {
  const curves = resolveSketchCurves(sketch, ctx, false);
  const touching: ResolvedSketchCurve[] = [];

  for (const c of curves) {
    const pStart = curveStartPoint(c);
    const pEnd = curveEndPoint(c);
    if (!pStart || !pEnd) continue;
    const idStart = curveStartPtId(c);
    const idEnd = curveEndPtId(c);
    const d1 = dist2(pStart, pointUv);
    const d2 = dist2(pEnd, pointUv);
    const linked =
      pointId !== null &&
      ((idStart !== null && arePointsCoincidentLinked(sketch, idStart, pointId)) ||
        (idEnd !== null && arePointsCoincidentLinked(sketch, idEnd, pointId)));
    if (Math.min(d1, d2) <= NODE_TOL_MM || linked) {
      touching.push(c);
    }
  }

  if (touching.length !== 2) return null;

  const resolved = resolveGeneralCorner(
    sketch,
    { line1Id: touching[0].id, line2Id: touching[1].id, anchorUv: pointUv },
    ctx,
    curves,
  );
  if (!resolved) return null;

  // Consistent CCW winding order (t0_1 x t0_2 > 0) so Two-Distance + Swap behaves consistently on node picks.
  const bothLines = touching[0].kind === 'line' && touching[1].kind === 'line';
  const anchor = !bothLines ? { anchorUv: resolved.vertex } : {};
  if (cross2(resolved.leg1.t0, resolved.leg2.t0) >= 0) {
    return { line1Id: touching[0].id, line2Id: touching[1].id, ...anchor };
  }
  return { line1Id: touching[1].id, line2Id: touching[0].id, ...anchor };
}

export function findNodeTwoLineCorner(
  sketch: SketchRecord,
  pointId: string | null,
  pointUv: Uv,
  ctx: EvalContext,
): CornerPick | null {
  return findNodeTwoCurveCorner(sketch, pointId, pointUv, ctx);
}

interface PlannedCorner {
  pick: CornerPick;
  resolved: ResolvedGeneralCorner;
  setback1: number;
  setback2: number;
  t1: Uv;
  t2: Uv;
  filletCenter?: Uv;
  filletRadius?: number;
  printChamfer?: { chamferStart: Uv; pJoin: Uv; arcEnd: Uv };
  useSpline?: boolean;
}

function lerpUv(a: Uv, b: Uv, t: number): Uv {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function evalBezierUv(pts: readonly Uv[], t: number): Uv {
  let cur: Uv[] = pts.map((p) => [p[0], p[1]]);
  while (cur.length > 1) {
    const next: Uv[] = [];
    for (let i = 0; i < cur.length - 1; i += 1) {
      next.push(lerpUv(cur[i], cur[i + 1], t));
    }
    cur = next;
  }
  return cur[0];
}

function evalRationalQuadUv(p0: Uv, p1: Uv, p2: Uv, w: number, t: number): Uv {
  const u = 1 - t;
  const b0 = u * u;
  const b1 = 2 * w * u * t;
  const b2 = t * t;
  const denom = b0 + b1 + b2;
  if (Math.abs(denom) < 1e-12) return p0;
  return [
    (b0 * p0[0] + b1 * p1[0] + b2 * p2[0]) / denom,
    (b0 * p0[1] + b1 * p1[1] + b2 * p2[1]) / denom,
  ];
}

function tangentIntersectionUv(t1: Uv, dir1: Uv, t2: Uv, dir2: Uv, fallback: Uv): Uv {
  const denom = cross2(dir1, dir2);
  if (Math.abs(denom) < 1e-6) return fallback;
  const diff: Uv = [t2[0] - t1[0], t2[1] - t1[1]];
  const k = cross2(diff, dir2) / denom;
  if (!Number.isFinite(k) || k <= 0 || k > 1e4) return fallback;
  return [t1[0] + dir1[0] * k, t1[1] + dir1[1] * k];
}

function sampleFilletProfilePoints(
  item: PlannedCorner,
  continuity: SketchFilletContinuity,
  fullness: number,
  skew: number,
  steps: number,
): Uv[] {
  const e1 = evalLegAtS(item.resolved.leg1, item.setback1);
  const e2 = evalLegAtS(item.resolved.leg2, item.setback2);
  const dir1: Uv = [-e1.tangent[0], -e1.tangent[1]];
  const dir2: Uv = [-e2.tangent[0], -e2.tangent[1]];
  const vCtrl = tangentIntersectionUv(item.t1, dir1, item.t2, dir2, item.resolved.vertex);

  const pts: Uv[] = [];
  if (continuity === 'G2') {
    const ctrl: Uv[] = [
      item.t1,
      lerpUv(item.t1, vCtrl, 1 / 3),
      lerpUv(item.t1, vCtrl, 2 / 3),
      lerpUv(item.t2, vCtrl, 2 / 3),
      lerpUv(item.t2, vCtrl, 1 / 3),
      item.t2,
    ];
    for (let i = 0; i <= steps; i += 1) pts.push(evalBezierUv(ctrl, i / steps));
    return pts;
  }
  if (continuity === 'G3') {
    const ctrl: Uv[] = [
      item.t1,
      lerpUv(item.t1, vCtrl, 0.25),
      lerpUv(item.t1, vCtrl, 0.5),
      lerpUv(item.t1, vCtrl, 0.75),
      lerpUv(item.t2, vCtrl, 0.75),
      lerpUv(item.t2, vCtrl, 0.5),
      lerpUv(item.t2, vCtrl, 0.25),
      item.t2,
    ];
    for (let i = 0; i <= steps; i += 1) pts.push(evalBezierUv(ctrl, i / steps));
    return pts;
  }
  if (continuity === 'custom') {
    const clampedFull = Math.max(0.25, Math.min(1.65, fullness));
    const clampedSkew = Math.max(-0.75, Math.min(0.75, skew));
    const f1 = Math.max(0.08, Math.min(0.96, 0.55 * clampedFull * (1 - clampedSkew)));
    const f2 = Math.max(0.08, Math.min(0.96, 0.55 * clampedFull * (1 + clampedSkew)));
    const ctrl: Uv[] = [item.t1, lerpUv(item.t1, vCtrl, f1), lerpUv(item.t2, vCtrl, f2), item.t2];
    for (let i = 0; i <= steps; i += 1) pts.push(evalBezierUv(ctrl, i / steps));
    return pts;
  }
  // Circular / conic (used for asymmetric two-distance fillets: exact quarter-ellipse on 90 deg corners)
  const w = Math.max(0.15, Math.min(0.99, Math.sin(item.resolved.halfTheta)));
  for (let i = 0; i <= steps; i += 1) {
    pts.push(evalRationalQuadUv(item.t1, vCtrl, item.t2, w, i / steps));
  }
  return pts;
}

function solvePrintableCorner(
  resolved: ResolvedGeneralCorner,
  radius: number,
  printAngleDeg: number,
  printFlip: boolean,
): {
  center: Uv;
  radius: number;
  s1: number;
  s2: number;
  t1: Uv;
  t2: Uv;
  chamferStart: Uv;
  pJoin: Uv;
  arcEnd: Uv;
} | null {
  const solved = solveFilletLegs(resolved.leg1, resolved.leg2, radius);
  if (!solved) return null;
  const bedLeg = printFlip ? resolved.leg2 : resolved.leg1;
  const wallLeg = printFlip ? resolved.leg1 : resolved.leg2;
  const sWall = printFlip ? solved.s1 : solved.s2;
  const tWall = printFlip ? solved.t1 : solved.t2;
  const uBed = bedLeg.t0;
  const uWall = wallLeg.t0;
  const proj = dot2(uWall, uBed);
  const nBed = norm2([uWall[0] - proj * uBed[0], uWall[1] - proj * uBed[1]]);
  if (!nBed) return null;
  const maxBeta = Math.max(0.15, resolved.theta - 0.08);
  const beta = Math.min(maxBeta, (Math.max(15, Math.min(75, printAngleDeg)) * Math.PI) / 180);
  const sinB = Math.sin(beta);
  const cosB = Math.cos(beta);
  if (sinB < 1e-4) return null;
  const center = solved.center;
  const pJoin: Uv = [
    center[0] + radius * (-sinB * uBed[0] - cosB * nBed[0]),
    center[1] + radius * (-sinB * uBed[1] - cosB * nBed[1]),
  ];
  const rel: Uv = [pJoin[0] - resolved.vertex[0], pJoin[1] - resolved.vertex[1]];
  const h = dot2(rel, nBed);
  if (h <= 1e-4) return null;
  const chamferDir: Uv = [cosB * uBed[0] - sinB * nBed[0], cosB * uBed[1] - sinB * nBed[1]];
  const dist = h / sinB;
  const tBedLine: Uv = [pJoin[0] + dist * chamferDir[0], pJoin[1] + dist * chamferDir[1]];
  const sBed = dot2([tBedLine[0] - resolved.vertex[0], tBedLine[1] - resolved.vertex[1]], uBed);
  if (!(sBed > MIN_SETBACK_MM) || sBed > bedLeg.avail - MIN_REMAINING_MM) return null;
  const tBed = evalLegAtS(bedLeg, sBed).pt;
  return {
    center,
    radius,
    s1: printFlip ? sWall : sBed,
    s2: printFlip ? sBed : sWall,
    t1: printFlip ? tWall : tBed,
    t2: printFlip ? tBed : tWall,
    chamferStart: tBed,
    pJoin,
    arcEnd: tWall,
  };
}

interface PlanValidation {
  planned: PlannedCorner[];
  perCornerInvalid: Set<number>;
  error?: string;
  maxAllowed?: number;
  invalidLineIds: Set<string>;
}

function validateAndPlanCorners(
  sketch: SketchRecord,
  picks: CornerPick[],
  mode: 'fillet' | 'chamferEqual' | 'chamferTwoDistance',
  val1: number,
  val2: number,
  ctx: EvalContext,
  filletOpts?: SketchFilletOptions,
): PlanValidation {
  const planned: PlannedCorner[] = [];
  const perCornerInvalid = new Set<number>();
  const invalidLineIds = new Set<string>();
  let error: string | undefined;
  let maxAllowed = Infinity;

  const filletType: SketchFilletType = mode === 'fillet' ? (filletOpts?.filletType ?? 'constant') : 'constant';
  const continuity: SketchFilletContinuity = mode === 'fillet' ? (filletOpts?.continuity ?? 'circular') : 'circular';
  const effectiveVal2 =
    mode === 'fillet' && filletType === 'twoDistances'
      ? (filletOpts?.distance2 ?? val2)
      : val2;

  if (!Number.isFinite(val1) || val1 <= MIN_SETBACK_MM) {
    return {
      planned: [],
      perCornerInvalid: new Set(picks.map((_, i) => i)),
      error:
        mode === 'fillet'
          ? filletType === 'chordLength'
            ? 'Chord length must be greater than 0.'
            : filletType === 'twoDistances'
              ? 'Distance must be greater than 0.'
              : 'Radius must be greater than 0.'
          : 'Distance must be greater than 0.',
      invalidLineIds,
    };
  }
  if (
    (mode === 'chamferTwoDistance' || (mode === 'fillet' && filletType === 'twoDistances')) &&
    (!Number.isFinite(effectiveVal2) || effectiveVal2 <= MIN_SETBACK_MM)
  ) {
    return {
      planned: [],
      perCornerInvalid: new Set(picks.map((_, i) => i)),
      error: 'Both distances must be greater than 0.',
      invalidLineIds,
    };
  }

  const curves = resolveSketchCurves(sketch, ctx, false);
  const openEndUsage = new Map<
    string,
    { end: 'p1' | 'p2'; setback: number; t: Uv; avail: number; totalLen: number; halfTheta: number; cornerIdx: number }[]
  >();
  const closedUsage = new Map<string, { leg: CurveLeg; setback: number; t: Uv; cornerIdx: number }[]>();

  for (let i = 0; i < picks.length; i += 1) {
    const pick = picks[i];
    const resolved = resolveGeneralCorner(sketch, pick, ctx, curves);
    if (!resolved) {
      perCornerInvalid.add(i);
      invalidLineIds.add(pick.line1Id);
      invalidLineIds.add(pick.line2Id);
      error ??= 'Selected curves do not form a valid corner.';
      continue;
    }

    let s1 = 0;
    let s2 = 0;
    let t1: Uv = resolved.vertex;
    let t2: Uv = resolved.vertex;
    let filletCenter: Uv | undefined;
    let filletRadius: number | undefined;
    let printChamfer: PlannedCorner['printChamfer'];
    let useSpline = false;
    let cornerFailed = false;

    if (mode === 'fillet') {
      const tanHalf = Math.max(0.05, Math.tan(resolved.halfTheta));
      const sinHalf = Math.max(0.05, Math.sin(resolved.halfTheta));
      const cosHalf = Math.max(0.05, Math.cos(resolved.halfTheta));
      const estMaxR = estimateMaxFilletRadius(resolved.leg1, resolved.leg2, resolved.halfTheta);
      if (filletType === 'chordLength') {
        maxAllowed = Math.min(maxAllowed, estMaxR * 2 * cosHalf);
      } else if (filletType === 'twoDistances') {
        maxAllowed = Math.min(
          maxAllowed,
          resolved.leg1.avail - MIN_REMAINING_MM,
          resolved.leg2.avail - MIN_REMAINING_MM,
        );
      } else {
        maxAllowed = Math.min(maxAllowed, estMaxR);
      }

      if (filletType === 'twoDistances') {
        s1 = pick.swapped ? effectiveVal2 : val1;
        s2 = pick.swapped ? val1 : effectiveVal2;
        if (continuity === 'print') {
          const printFlip = Boolean(filletOpts?.printFlip) !== Boolean(pick.swapped);
          const printAngle = filletOpts?.printAngle ?? 45;
          const wallS = printFlip ? s1 : s2;
          const rEff = Math.max(MIN_SETBACK_MM * 2, wallS * tanHalf);
          const solvedPrint = solvePrintableCorner(resolved, rEff, printAngle, printFlip);
          if (!solvedPrint) {
            cornerFailed = true;
            t1 = evalLegAtS(resolved.leg1, Math.min(s1, resolved.leg1.avail)).pt;
            t2 = evalLegAtS(resolved.leg2, Math.min(s2, resolved.leg2.avail)).pt;
          } else {
            s1 = solvedPrint.s1;
            s2 = solvedPrint.s2;
            t1 = solvedPrint.t1;
            t2 = solvedPrint.t2;
            filletCenter = solvedPrint.center;
            filletRadius = solvedPrint.radius;
            printChamfer = {
              chamferStart: solvedPrint.chamferStart,
              pJoin: solvedPrint.pJoin,
              arcEnd: solvedPrint.arcEnd,
            };
          }
        } else {
          t1 = evalLegAtS(resolved.leg1, Math.min(s1, resolved.leg1.avail)).pt;
          t2 = evalLegAtS(resolved.leg2, Math.min(s2, resolved.leg2.avail)).pt;
          if (s1 > resolved.leg1.avail - MIN_REMAINING_MM || s2 > resolved.leg2.avail - MIN_REMAINING_MM) {
            cornerFailed = true;
          }
          if (continuity === 'circular' && Math.abs(s1 - s2) <= 1e-4) {
            const rEq = s1 * tanHalf;
            const solved = solveFilletLegs(resolved.leg1, resolved.leg2, rEq);
            if (solved) {
              s1 = solved.s1;
              s2 = solved.s2;
              t1 = solved.t1;
              t2 = solved.t2;
              filletCenter = solved.center;
              filletRadius = rEq;
            } else {
              useSpline = true;
            }
          } else {
            useSpline = true;
          }
        }
      } else {
        const rEff = filletType === 'chordLength' ? val1 / (2 * cosHalf) : val1;
        if (continuity === 'print') {
          const printFlip = Boolean(filletOpts?.printFlip) !== Boolean(pick.swapped);
          const printAngle = filletOpts?.printAngle ?? 45;
          const solvedPrint = solvePrintableCorner(resolved, rEff, printAngle, printFlip);
          if (!solvedPrint) {
            cornerFailed = true;
            s1 = Math.min(resolved.leg1.avail, rEff / tanHalf);
            s2 = Math.min(resolved.leg2.avail, rEff / tanHalf);
            t1 = evalLegAtS(resolved.leg1, s1).pt;
            t2 = evalLegAtS(resolved.leg2, s2).pt;
          } else {
            s1 = solvedPrint.s1;
            s2 = solvedPrint.s2;
            t1 = solvedPrint.t1;
            t2 = solvedPrint.t2;
            filletCenter = solvedPrint.center;
            filletRadius = solvedPrint.radius;
            printChamfer = {
              chamferStart: solvedPrint.chamferStart,
              pJoin: solvedPrint.pJoin,
              arcEnd: solvedPrint.arcEnd,
            };
          }
        } else if (continuity === 'circular') {
          const solved = solveFilletLegs(resolved.leg1, resolved.leg2, rEff);
          if (!solved) {
            cornerFailed = true;
            s1 = Math.min(resolved.leg1.avail, rEff / tanHalf);
            s2 = Math.min(resolved.leg2.avail, rEff / tanHalf);
            t1 = evalLegAtS(resolved.leg1, s1).pt;
            t2 = evalLegAtS(resolved.leg2, s2).pt;
          } else {
            s1 = solved.s1;
            s2 = solved.s2;
            t1 = solved.t1;
            t2 = solved.t2;
            filletCenter = solved.center;
            filletRadius = rEff;
          }
        } else {
          // G2, G3, or Custom spline profile
          const sSym = filletType === 'chordLength' ? val1 / (2 * sinHalf) : rEff / tanHalf;
          s1 = sSym;
          s2 = sSym;
          t1 = evalLegAtS(resolved.leg1, Math.min(s1, resolved.leg1.avail)).pt;
          t2 = evalLegAtS(resolved.leg2, Math.min(s2, resolved.leg2.avail)).pt;
          if (s1 > resolved.leg1.avail - MIN_REMAINING_MM || s2 > resolved.leg2.avail - MIN_REMAINING_MM) {
            cornerFailed = true;
          }
          useSpline = true;
        }
      }
    } else {
      if (mode === 'chamferEqual') {
        s1 = val1;
        s2 = val1;
        maxAllowed = Math.min(
          maxAllowed,
          resolved.leg1.avail - MIN_REMAINING_MM,
          resolved.leg2.avail - MIN_REMAINING_MM,
        );
      } else {
        s1 = pick.swapped ? val2 : val1;
        s2 = pick.swapped ? val1 : val2;
      }
      t1 = evalLegAtS(resolved.leg1, Math.min(s1, resolved.leg1.avail)).pt;
      t2 = evalLegAtS(resolved.leg2, Math.min(s2, resolved.leg2.avail)).pt;
      if (s1 > resolved.leg1.avail - MIN_REMAINING_MM || s2 > resolved.leg2.avail - MIN_REMAINING_MM) {
        cornerFailed = true;
      }
    }

    const cornerIdx = planned.length;
    planned.push({
      pick,
      resolved,
      setback1: s1,
      setback2: s2,
      t1,
      t2,
      filletCenter,
      filletRadius,
      printChamfer,
      useSpline,
    });

    if (cornerFailed) {
      perCornerInvalid.add(cornerIdx);
      if (s1 > resolved.leg1.avail - MIN_REMAINING_MM) invalidLineIds.add(resolved.leg1.curve.id);
      if (s2 > resolved.leg2.avail - MIN_REMAINING_MM) invalidLineIds.add(resolved.leg2.curve.id);
      if (!invalidLineIds.has(resolved.leg1.curve.id) && !invalidLineIds.has(resolved.leg2.curve.id)) {
        invalidLineIds.add(resolved.leg1.curve.id);
        invalidLineIds.add(resolved.leg2.curve.id);
      }
    }

    const recordUse = (leg: CurveLeg, setback: number, t: Uv) => {
      if (leg.trimEnd === 'closed') {
        const list = closedUsage.get(leg.curve.id) ?? [];
        list.push({ leg, setback, t, cornerIdx });
        closedUsage.set(leg.curve.id, list);
      } else {
        const list = openEndUsage.get(leg.curve.id) ?? [];
        list.push({
          end: leg.trimEnd,
          setback,
          t,
          avail: leg.avail,
          totalLen: leg.curve.length,
          halfTheta: resolved.halfTheta,
          cornerIdx,
        });
        openEndUsage.set(leg.curve.id, list);
      }
    };
    recordUse(resolved.leg1, s1, t1);
    recordUse(resolved.leg2, s2, t2);
  }

  // Check if any open curve gets trimmed at both ends with excess setbacks or twice at same end
  for (const [curveId, uses] of openEndUsage.entries()) {
    const p1Uses = uses.filter((u) => u.end === 'p1');
    const p2Uses = uses.filter((u) => u.end === 'p2');
    if (p1Uses.length > 1 || p2Uses.length > 1) {
      for (const u of uses) perCornerInvalid.add(u.cornerIdx);
      invalidLineIds.add(curveId);
      error ??= 'Multiple corners cannot trim the same end of an edge.';
      continue;
    }
    if (p1Uses.length === 1 && p2Uses.length === 1) {
      const uP1 = p1Uses[0];
      const uP2 = p2Uses[0];
      if (uP1.setback + uP2.setback > uP1.totalLen - MIN_REMAINING_MM) {
        perCornerInvalid.add(uP1.cornerIdx);
        perCornerInvalid.add(uP2.cornerIdx);
        invalidLineIds.add(curveId);
      }
      if (mode === 'fillet') {
        const tan1 = Math.tan(uP1.halfTheta);
        const tan2 = Math.tan(uP2.halfTheta);
        const combinedMaxR = (uP1.totalLen - MIN_REMAINING_MM) / (1 / tan1 + 1 / tan2);
        maxAllowed = Math.min(maxAllowed, combinedMaxR);
      } else if (mode === 'chamferEqual') {
        maxAllowed = Math.min(maxAllowed, (uP1.totalLen - MIN_REMAINING_MM) * 0.5);
      }
    }
  }

  // Check closed curves with 2+ corners facing across an arc
  for (const [curveId, uses] of closedUsage.entries()) {
    if (uses.length <= 1) continue;
    const firstCurve = uses[0].leg.curve;
    if (firstCurve.kind === 'spline') {
      for (const u of uses) perCornerInvalid.add(u.cornerIdx);
      invalidLineIds.add(curveId);
      error ??= 'Only one corner can trim a closed spline at a time.';
      continue;
    }
    if (firstCurve.kind === 'circle' && uses.length === 2) {
      const u0 = uses[0];
      const u1 = uses[1];
      if (u0.leg.angStepSign !== u1.leg.angStepSign) {
        const uCcw = u0.leg.angStepSign === 1 ? u0 : u1;
        const uCw = u0.leg.angStepSign === -1 ? u0 : u1;
        const arcSpan = normAngle(uCw.leg.ang0! - uCcw.leg.ang0!) * firstCurve.radius;
        if (uCcw.setback + uCw.setback > arcSpan - MIN_REMAINING_MM) {
          perCornerInvalid.add(u0.cornerIdx);
          perCornerInvalid.add(u1.cornerIdx);
          invalidLineIds.add(curveId);
        }
        if (mode === 'chamferEqual') {
          maxAllowed = Math.min(maxAllowed, (arcSpan - MIN_REMAINING_MM) * 0.5);
        }
      }
    }
  }

  if (perCornerInvalid.size > 0 && !error) {
    if (Number.isFinite(maxAllowed) && maxAllowed > 0) {
      error =
        mode === 'fillet'
          ? `Radius too large for edges (max ${round2(maxAllowed)} mm).`
          : `Distance too large for edges (max ${round2(maxAllowed)} mm).`;
    } else {
      error = mode === 'fillet' ? 'Radius too large for picked edges.' : 'Distance too large for picked edges.';
    }
  }

  return {
    planned,
    perCornerInvalid,
    error,
    maxAllowed: Number.isFinite(maxAllowed) ? Math.max(0.05, maxAllowed) : undefined,
    invalidLineIds,
  };
}

function sampleCircleArcPts(center: Uv, radius: number, a1: number, a2: number, steps = 36): Uv[] {
  const pts: Uv[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const ang = a1 + (a2 - a1) * (i / steps);
    pts.push([center[0] + radius * Math.cos(ang), center[1] + radius * Math.sin(ang)]);
  }
  return pts;
}

function computeTrimmedPreview(
  planned: PlannedCorner[],
  perCornerInvalid: Set<number>,
): { trimmedLines: Record<string, { a: Uv; b: Uv }>; trimmedCurves: Record<string, Uv[]> } {
  const linesById = new Map<string, { baseA: Uv; baseB: Uv; p1?: Uv; p2?: Uv }>();
  const arcsById = new Map<
    string,
    { arc: Extract<ResolvedSketchCurve, { kind: 'arc' }>; sStart: number; sEnd: number }
  >();
  const openSplinesById = new Map<
    string,
    { spline: Extract<ResolvedSketchCurve, { kind: 'spline' }>; sStart: number; sEnd: number; p1?: Uv; p2?: Uv }
  >();
  const closedById = new Map<string, { leg: CurveLeg; setback: number; t: Uv }[]>();

  for (let i = 0; i < planned.length; i += 1) {
    if (perCornerInvalid.has(i)) continue;
    const item = planned[i];
    const applyLeg = (leg: CurveLeg, setback: number, t: Uv) => {
      if (leg.curve.kind === 'line') {
        const entry = linesById.get(leg.curve.id) ?? { baseA: leg.curve.a, baseB: leg.curve.b };
        if (leg.trimEnd === 'p1') entry.p1 = t;
        else if (leg.trimEnd === 'p2') entry.p2 = t;
        linesById.set(leg.curve.id, entry);
      } else if (leg.curve.kind === 'arc') {
        const entry = arcsById.get(leg.curve.id) ?? { arc: leg.curve, sStart: 0, sEnd: 0 };
        if (leg.trimEnd === 'p1') entry.sStart = leg.sAtVertex + setback;
        else if (leg.trimEnd === 'p2') entry.sEnd = leg.curve.length - leg.sAtVertex + setback;
        arcsById.set(leg.curve.id, entry);
      } else if (leg.curve.kind === 'spline' && !leg.curve.closed) {
        const entry = openSplinesById.get(leg.curve.id) ?? { spline: leg.curve, sStart: 0, sEnd: 0 };
        if (leg.trimEnd === 'p1') {
          entry.sStart = leg.sAtVertex + setback;
          entry.p1 = t;
        } else if (leg.trimEnd === 'p2') {
          entry.sEnd = leg.curve.length - leg.sAtVertex + setback;
          entry.p2 = t;
        }
        openSplinesById.set(leg.curve.id, entry);
      } else {
        const list = closedById.get(leg.curve.id) ?? [];
        list.push({ leg, setback, t });
        closedById.set(leg.curve.id, list);
      }
    };
    applyLeg(item.resolved.leg1, item.setback1, item.t1);
    applyLeg(item.resolved.leg2, item.setback2, item.t2);
  }

  const trimmedLines: Record<string, { a: Uv; b: Uv }> = {};
  for (const [id, entry] of linesById.entries()) {
    trimmedLines[id] = { a: entry.p1 ?? entry.baseA, b: entry.p2 ?? entry.baseB };
  }

  const trimmedCurves: Record<string, Uv[]> = {};
  for (const [id, entry] of arcsById.entries()) {
    const ccwSign = entry.arc.endAng >= entry.arc.startAng ? 1 : -1;
    const a1 = entry.arc.startAng + ccwSign * (entry.sStart / entry.arc.radius);
    const a2 = entry.arc.endAng - ccwSign * (entry.sEnd / entry.arc.radius);
    trimmedCurves[id] = sampleCircleArcPts(entry.arc.center, entry.arc.radius, a1, a2, 28);
  }
  for (const [id, entry] of openSplinesById.entries()) {
    const sFrom = entry.sStart;
    const sTo = entry.spline.length - entry.sEnd;
    const pts: Uv[] = [];
    const steps = 36;
    for (let k = 0; k <= steps; k += 1) {
      const s = sFrom + ((sTo - sFrom) * k) / steps;
      pts.push(evalCurveAtS(entry.spline, s).pt);
    }
    if (entry.p1) pts[0] = entry.p1;
    if (entry.p2) pts[pts.length - 1] = entry.p2;
    trimmedCurves[id] = pts;
  }
  for (const [id, uses] of closedById.entries()) {
    const curve = uses[0].leg.curve;
    if (curve.kind === 'spline') {
      const u = uses[0];
      trimmedCurves[id] = sampleLegSpanPolyline(u.leg, u.setback, curve.length, 40);
    } else if (curve.kind === 'circle') {
      if (uses.length === 1) {
        const u = uses[0];
        const a1 = u.leg.ang0! + u.leg.angStepSign! * (u.setback / curve.radius);
        const a2 = u.leg.ang0! + u.leg.angStepSign! * TAU;
        trimmedCurves[id] = sampleCircleArcPts(curve.center, curve.radius, a1, a2, 48);
      } else if (uses.length === 2 && uses[0].leg.angStepSign !== uses[1].leg.angStepSign) {
        const uCcw = uses[0].leg.angStepSign === 1 ? uses[0] : uses[1];
        const uCw = uses[0].leg.angStepSign === -1 ? uses[0] : uses[1];
        const span = normAngle(uCw.leg.ang0! - uCcw.leg.ang0!);
        const a1 = uCcw.leg.ang0! + uCcw.setback / curve.radius;
        const a2 = uCcw.leg.ang0! + span - uCw.setback / curve.radius;
        trimmedCurves[id] = sampleCircleArcPts(curve.center, curve.radius, a1, a2, 36);
      }
    }
  }

  return { trimmedLines, trimmedCurves };
}

function filletArcPolyline(center: Uv, radius: number, pStart: Uv, pEnd: Uv, steps = 18): Uv[] {
  const a1 = Math.atan2(pStart[1] - center[1], pStart[0] - center[0]);
  let a2 = Math.atan2(pEnd[1] - center[1], pEnd[0] - center[0]);
  while (a2 <= a1) a2 += TAU;
  const pts: Uv[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const ang = a1 + (a2 - a1) * (i / steps);
    pts.push([center[0] + radius * Math.cos(ang), center[1] + radius * Math.sin(ang)]);
  }
  return pts;
}

function minorArcMidpoint(center: Uv, radius: number, arcStart: Uv, arcEnd: Uv): Uv {
  const a1 = Math.atan2(arcStart[1] - center[1], arcStart[0] - center[0]);
  let a2 = Math.atan2(arcEnd[1] - center[1], arcEnd[0] - center[0]);
  while (a2 <= a1) a2 += TAU;
  const aMid = (a1 + a2) * 0.5;
  return [center[0] + radius * Math.cos(aMid), center[1] + radius * Math.sin(aMid)];
}

/** How far each open-curve end is cut back by these corners. Invalid corners contribute nothing. */
export function cornerSetbacks(
  sketch: SketchRecord,
  picks: CornerPick[],
  mode: 'fillet' | 'chamferEqual' | 'chamferTwoDistance',
  val1: number,
  val2: number,
  ctx: EvalContext,
  filletOpts?: SketchFilletOptions,
): Array<{ lineId: string; end: 'p1' | 'p2'; setback: number }> {
  const plan = validateAndPlanCorners(sketch, picks, mode, val1, val2, ctx, filletOpts);
  const out: Array<{ lineId: string; end: 'p1' | 'p2'; setback: number }> = [];
  plan.planned.forEach((item, index) => {
    if (plan.perCornerInvalid.has(index)) return;
    const legs = [
      { leg: item.resolved.leg1, setback: item.setback1 },
      { leg: item.resolved.leg2, setback: item.setback2 },
    ];
    for (const { leg, setback } of legs) {
      if (leg.trimEnd !== 'p1' && leg.trimEnd !== 'p2') continue;
      if (!(setback > 0)) continue;
      out.push({ lineId: leg.curve.id, end: leg.trimEnd, setback });
    }
  });
  return out;
}

export function previewFilletCorners(
  sketch: SketchRecord,
  picks: CornerPick[],
  radiusMm: number,
  ctx: EvalContext,
  filletOpts?: SketchFilletOptions,
): CornerPreviewResult {
  if (picks.length === 0) {
    return {
      valid: false,
      shapes: [],
      guides: [],
      trimmedEndSegments: [],
      trimmedLines: {},
      trimmedCurves: {},
      arrows: [],
      invalidLineIds: [],
    };
  }
  const filletType: SketchFilletType = filletOpts?.filletType ?? 'constant';
  const continuity: SketchFilletContinuity = filletOpts?.continuity ?? 'circular';
  const d2Mm = filletType === 'twoDistances' ? (filletOpts?.distance2 ?? radiusMm) : radiusMm;
  const fullness = filletOpts?.fullness ?? 1;
  const skew = filletOpts?.skew ?? 0;
  const plan = validateAndPlanCorners(sketch, picks, 'fillet', radiusMm, d2Mm, ctx, filletOpts);
  const shapes: CornerPreviewShape[] = [];
  const guides: Array<[Uv, Uv]> = [];
  const trimmedEndSegments: Array<[Uv, Uv]> = [];
  const arrows: SketchToolArrowFrame[] = [];
  const cornerBadges: ChamferCornerBadge[] = [];
  const showSwapBadges = filletType === 'twoDistances' || continuity === 'print';

  for (let i = 0; i < plan.planned.length; i += 1) {
    const item = plan.planned[i];
    const isInvalid = plan.perCornerInvalid.has(i);
    const pickIdx = picks.indexOf(item.pick);
    const cornerIndex = pickIdx >= 0 ? pickIdx : i;
    if (isInvalid || (!item.filletCenter && !item.useSpline)) {
      shapes.push({
        kind: 'line',
        a: item.resolved.vertex,
        b: addScaled(item.resolved.vertex, item.resolved.leg1.t0, Math.min(item.resolved.leg1.avail, 4)),
        invalid: true,
        cornerIndex,
      });
    } else if (item.printChamfer && item.filletCenter) {
      const { chamferStart, pJoin, arcEnd } = item.printChamfer;
      const rEff = item.filletRadius ?? radiusMm;
      shapes.push({ kind: 'line', a: chamferStart, b: pJoin, cornerIndex });
      const center = item.filletCenter;
      const cross = cross2(
        [pJoin[0] - center[0], pJoin[1] - center[1]],
        [arcEnd[0] - center[0], arcEnd[1] - center[1]],
      );
      const pStart = cross >= 0 ? pJoin : arcEnd;
      const pEnd = cross >= 0 ? arcEnd : pJoin;
      shapes.push({ kind: 'polyline', points: filletArcPolyline(center, rEff, pStart, pEnd, 16), cornerIndex });
    } else if (item.useSpline) {
      shapes.push({
        kind: 'polyline',
        points: sampleFilletProfilePoints(item, continuity, fullness, skew, 20),
        cornerIndex,
      });
    } else if (item.filletCenter) {
      const center = item.filletCenter;
      const rEff = item.filletRadius ?? radiusMm;
      const cross = cross2(
        [item.t1[0] - center[0], item.t1[1] - center[1]],
        [item.t2[0] - center[0], item.t2[1] - center[1]],
      );
      const pStart = cross >= 0 ? item.t1 : item.t2;
      const pEnd = cross >= 0 ? item.t2 : item.t1;
      shapes.push({ kind: 'polyline', points: filletArcPolyline(center, rEff, pStart, pEnd, 20), cornerIndex });
    }
    if (showSwapBadges && !isInvalid) {
      const midPt: Uv = item.printChamfer
        ? item.printChamfer.pJoin
        : [(item.t1[0] + item.t2[0]) * 0.5, (item.t1[1] + item.t2[1]) * 0.5];
      cornerBadges.push({
        index: cornerIndex,
        pick: item.pick,
        vertex: item.resolved.vertex,
        chamferMid: midPt,
        bisector: item.resolved.bisector,
        theta: item.resolved.theta,
        swapped: Boolean(item.pick.swapped),
      });
    }
    if (i === plan.planned.length - 1) {
      if (filletType === 'twoDistances') {
        const leg1ArrowId: 1 | 2 = item.pick.swapped ? 2 : 1;
        const leg2ArrowId: 1 | 2 = item.pick.swapped ? 1 : 2;
        arrows.push({
          id: leg1ArrowId,
          origin: item.resolved.vertex,
          axis: item.resolved.leg1.t0,
          travel: Math.max(0.01, Math.min(item.setback1, item.resolved.leg1.avail)),
          scale: 1,
          convex: false,
          maxAllowed: Math.max(0.2, item.resolved.leg1.avail - MIN_REMAINING_MM),
        });
        arrows.push({
          id: leg2ArrowId,
          origin: item.resolved.vertex,
          axis: item.resolved.leg2.t0,
          travel: Math.max(0.01, Math.min(item.setback2, item.resolved.leg2.avail)),
          scale: 1,
          convex: false,
          maxAllowed: Math.max(0.2, item.resolved.leg2.avail - MIN_REMAINING_MM),
        });
      } else {
        const safeR = isInvalid ? Math.max(0.2, Math.min(radiusMm, plan.maxAllowed ?? radiusMm)) : radiusMm;
        const axis =
          item.filletCenter
            ? norm2([item.filletCenter[0] - item.resolved.vertex[0], item.filletCenter[1] - item.resolved.vertex[1]]) ??
              item.resolved.bisector
            : item.resolved.bisector;
        arrows.push({
          id: 1,
          origin: item.resolved.vertex,
          axis,
          travel: Math.max(0.01, safeR),
          scale: 1,
          convex: true,
          ...(plan.maxAllowed && Number.isFinite(plan.maxAllowed) ? { maxAllowed: plan.maxAllowed } : {}),
        });
      }
    }
  }

  const trimmed = computeTrimmedPreview(plan.planned, plan.perCornerInvalid);
  return {
    valid: plan.perCornerInvalid.size === 0 && plan.planned.length > 0,
    error: plan.error,
    maxAllowed: plan.maxAllowed,
    shapes,
    guides,
    trimmedEndSegments,
    trimmedLines: trimmed.trimmedLines,
    trimmedCurves: trimmed.trimmedCurves,
    ...(cornerBadges.length > 0 ? { cornerBadges } : {}),
    arrows,
    invalidLineIds: [...plan.invalidLineIds],
  };
}

export function previewChamferCorners(
  sketch: SketchRecord,
  picks: CornerPick[],
  mode: ChamferMode,
  d1Mm: number,
  d2Mm: number,
  ctx: EvalContext,
): CornerPreviewResult {
  if (picks.length === 0) {
    return {
      valid: false,
      shapes: [],
      guides: [],
      trimmedEndSegments: [],
      trimmedLines: {},
      trimmedCurves: {},
      cornerBadges: [],
      arrows: [],
      invalidLineIds: [],
    };
  }
  const effectiveD2 = mode === 'equal' ? d1Mm : d2Mm;
  const plan = validateAndPlanCorners(
    sketch,
    picks,
    mode === 'equal' ? 'chamferEqual' : 'chamferTwoDistance',
    d1Mm,
    effectiveD2,
    ctx,
  );
  const shapes: CornerPreviewShape[] = [];
  const guides: Array<[Uv, Uv]> = [];
  const trimmedEndSegments: Array<[Uv, Uv]> = [];
  const cornerBadges: ChamferCornerBadge[] = [];
  const arrows: SketchToolArrowFrame[] = [];

  for (let i = 0; i < plan.planned.length; i += 1) {
    const item = plan.planned[i];
    const isInvalid = plan.perCornerInvalid.has(i);
    const pickIndex = picks.indexOf(item.pick);
    const cornerIndex = pickIndex >= 0 ? pickIndex : i;
    if (isInvalid) {
      shapes.push({
        kind: 'line',
        a: item.resolved.vertex,
        b: addScaled(item.resolved.vertex, item.resolved.leg1.t0, Math.min(item.resolved.leg1.avail, 4)),
        invalid: true,
        cornerIndex,
      });
    } else {
      shapes.push({ kind: 'line', a: item.t1, b: item.t2, cornerIndex });
    }

    if (mode === 'twoDistance') {
      cornerBadges.push({
        index: cornerIndex,
        pick: item.pick,
        vertex: item.resolved.vertex,
        chamferMid: [(item.t1[0] + item.t2[0]) * 0.5, (item.t1[1] + item.t2[1]) * 0.5],
        bisector: item.resolved.bisector,
        theta: item.resolved.theta,
        swapped: Boolean(item.pick.swapped),
      });
    }

    if (i === plan.planned.length - 1) {
      if (mode === 'equal') {
        const safeD = isInvalid ? Math.max(0.2, Math.min(d1Mm, plan.maxAllowed ?? d1Mm)) : d1Mm;
        arrows.push({
          id: 1,
          origin: item.resolved.vertex,
          axis: item.resolved.bisector,
          travel: Math.max(0.01, safeD),
          scale: 1,
          convex: true,
          ...(plan.maxAllowed && Number.isFinite(plan.maxAllowed) ? { maxAllowed: plan.maxAllowed } : {}),
        });
      } else {
        const swapped = Boolean(item.pick.swapped);
        const uD1 = swapped ? item.resolved.leg2.t0 : item.resolved.leg1.t0;
        const availD1 = swapped ? item.resolved.leg2.avail : item.resolved.leg1.avail;
        const uD2 = swapped ? item.resolved.leg1.t0 : item.resolved.leg2.t0;
        const availD2 = swapped ? item.resolved.leg1.avail : item.resolved.leg2.avail;
        const maxD1 = Math.max(0.2, availD1 - MIN_REMAINING_MM);
        const maxD2 = Math.max(0.2, availD2 - MIN_REMAINING_MM);
        const safeD1 = Math.max(0.2, Math.min(d1Mm, maxD1));
        const safeD2 = Math.max(0.2, Math.min(d2Mm, maxD2));
        arrows.push(
          {
            id: 1,
            origin: item.resolved.vertex,
            axis: uD1,
            travel: safeD1,
            scale: 1,
            convex: true,
            maxAllowed: maxD1,
          },
          {
            id: 2,
            origin: item.resolved.vertex,
            axis: uD2,
            travel: safeD2,
            scale: 1,
            convex: true,
            maxAllowed: maxD2,
          },
        );
      }
    }
  }

  const trimmed = computeTrimmedPreview(plan.planned, plan.perCornerInvalid);
  return {
    valid: plan.perCornerInvalid.size === 0 && plan.planned.length > 0,
    error: plan.error,
    maxAllowed: plan.maxAllowed,
    shapes,
    guides,
    trimmedEndSegments,
    trimmedLines: trimmed.trimmedLines,
    trimmedCurves: trimmed.trimmedCurves,
    ...(mode === 'twoDistance' ? { cornerBadges } : {}),
    arrows,
    invalidLineIds: [...plan.invalidLineIds],
  };
}

interface LegEndpointBinding {
  entityId: string;
  ptId: string;
  canTangent: boolean;
}

interface TrimmedCurvesCommit {
  lines: SketchLine[];
  circles: SketchCircle[];
  arcs: SketchArc[];
  splines: SketchSpline[];
  curveById: Map<string, ResolvedSketchCurve>;
  lineTrims: Map<string, { p1?: Uv; p2?: Uv; p1CornerIdx?: number; p2CornerIdx?: number }>;
  bindings: Array<{ leg1: LegEndpointBinding; leg2: LegEndpointBinding }>;
  cutPairs: Array<{ ptId1: string; ptId2: string; line1Id?: string; line2Id?: string; vertex: Uv; vPtId?: string }>;
  removedEntityIds: Set<string>;
}

function buildUpdatedTrimmedCurves(
  sketch: SketchRecord,
  planned: PlannedCorner[],
  ctx: EvalContext,
  nextId: (prefix: string) => string = mintId,
): TrimmedCurvesCommit {
  const curves = resolveSketchCurves(sketch, ctx, true);
  const byId = new Map(curves.map((c) => [c.id, c]));

  const lineTrims = new Map<string, { p1?: Uv; p2?: Uv; p1CornerIdx?: number; p2CornerIdx?: number }>();
  const arcTrims = new Map<string, { sStart: number; sEnd: number; p1?: Uv; p2?: Uv }>();
  const openSplineTrims = new Map<string, { sStart: number; sEnd: number; p1?: Uv; p2?: Uv }>();
  const closedTrims = new Map<
    string,
    Array<{ cornerIdx: number; legSlot: 1 | 2; leg: CurveLeg; setback: number; t: Uv }>
  >();

  const bindings: Array<{ leg1: LegEndpointBinding; leg2: LegEndpointBinding }> = [];
  const cutPairs: Array<{ ptId1: string; ptId2: string; line1Id?: string; line2Id?: string; vertex: Uv; vPtId?: string }> = [];

  for (let i = 0; i < planned.length; i += 1) {
    const item = planned[i];
    const bindLeg = (leg: CurveLeg, setback: number, t: Uv, legSlot: 1 | 2): LegEndpointBinding => {
      if (leg.curve.kind === 'line') {
        const entry = lineTrims.get(leg.curve.id) ?? {};
        if (leg.trimEnd === 'p1') {
          entry.p1 = t;
          entry.p1CornerIdx = i;
        } else if (leg.trimEnd === 'p2') {
          entry.p2 = t;
          entry.p2CornerIdx = i;
        }
        lineTrims.set(leg.curve.id, entry);
        return { entityId: leg.curve.id, ptId: leg.trimPtId, canTangent: true };
      }
      if (leg.curve.kind === 'arc') {
        const entry = arcTrims.get(leg.curve.id) ?? { sStart: 0, sEnd: 0 };
        if (leg.trimEnd === 'p1') {
          entry.sStart = leg.sAtVertex + setback;
          entry.p1 = t;
        } else if (leg.trimEnd === 'p2') {
          entry.sEnd = leg.curve.length - leg.sAtVertex + setback;
          entry.p2 = t;
        }
        arcTrims.set(leg.curve.id, entry);
        return { entityId: leg.curve.id, ptId: leg.trimPtId, canTangent: true };
      }
      if (leg.curve.kind === 'spline' && !leg.curve.closed) {
        const entry = openSplineTrims.get(leg.curve.id) ?? { sStart: 0, sEnd: 0 };
        if (leg.trimEnd === 'p1') {
          entry.sStart = leg.sAtVertex + setback;
          entry.p1 = t;
        } else if (leg.trimEnd === 'p2') {
          entry.sEnd = leg.curve.length - leg.sAtVertex + setback;
          entry.p2 = t;
        }
        openSplineTrims.set(leg.curve.id, entry);
        return { entityId: leg.curve.id, ptId: leg.trimPtId, canTangent: false };
      }
      const list = closedTrims.get(leg.curve.id) ?? [];
      list.push({ cornerIdx: i, legSlot, leg, setback, t });
      closedTrims.set(leg.curve.id, list);
      return { entityId: leg.curve.id, ptId: leg.trimPtId, canTangent: leg.curve.kind === 'circle' };
    };

    const b1 = bindLeg(item.resolved.leg1, item.setback1, item.t1, 1);
    const b2 = bindLeg(item.resolved.leg2, item.setback2, item.t2, 2);
    bindings.push({ leg1: b1, leg2: b2 });
    cutPairs.push({
      ptId1: b1.ptId,
      ptId2: b2.ptId,
      ...(item.resolved.leg1.curve.kind === 'line' ? { line1Id: item.resolved.leg1.curve.id } : {}),
      ...(item.resolved.leg2.curve.kind === 'line' ? { line2Id: item.resolved.leg2.curve.id } : {}),
      vertex: item.resolved.vertex,
    });
  }

  const lines = sketch.lines.map((line) => {
    const trims = lineTrims.get(line.id);
    if (!trims) return line;
    const res = byId.get(line.id);
    if (!res || res.kind !== 'line') return line;
    const newA = trims.p1 ?? res.a;
    const newB = trims.p2 ?? res.b;
    return lineFromEndpoints(line.id, newA, newB, res.p1Id, res.p2Id, res.construction);
  });

  const arcs: SketchArc[] = sketch.arcs.map((arc) => {
    const trims = arcTrims.get(arc.id);
    if (!trims) return arc;
    const res = byId.get(arc.id);
    if (!res || res.kind !== 'arc') return arc;
    const ccwSign = res.endAng >= res.startAng ? 1 : -1;
    const newStartAng = res.startAng + ccwSign * (trims.sStart / res.radius);
    const newEndAng = res.endAng - ccwSign * (trims.sEnd / res.radius);
    const newStart = trims.p1 ?? res.a;
    const newEnd = trims.p2 ?? res.b;
    const midAng = (newStartAng + newEndAng) * 0.5;
    const newMid: Uv = [
      res.center[0] + res.radius * Math.cos(midAng),
      res.center[1] + res.radius * Math.sin(midAng),
    ];
    return {
      ...arc,
      start: [round6(newStart[0]), round6(newStart[1])],
      end: [round6(newEnd[0]), round6(newEnd[1])],
      mid: [round6(newMid[0]), round6(newMid[1])],
      p1: res.p1Id,
      p2: res.p2Id,
      centerId: res.centerId,
    };
  });

  const removedEntityIds = new Set<string>();
  const circles: SketchCircle[] = [];
  for (const circle of sketch.circles) {
    const uses = closedTrims.get(circle.id);
    const res = byId.get(circle.id);
    if (!uses || !res || res.kind !== 'circle') {
      circles.push(circle);
      continue;
    }
    removedEntityIds.add(circle.id);
    removedEntityIds.add(res.centerId);

    const makeArcFromAngles = (
      a1: number,
      a2: number,
      startPtOverride?: Uv,
      endPtOverride?: Uv,
    ): SketchArc => {
      const arcId = nextId('arc_');
      const p1Id = `${arcId}_p1`;
      const p2Id = `${arcId}_p2`;
      const cId = `${arcId}_c`;
      const start: Uv = startPtOverride ?? [
        res.center[0] + res.radius * Math.cos(a1),
        res.center[1] + res.radius * Math.sin(a1),
      ];
      const end: Uv = endPtOverride ?? [
        res.center[0] + res.radius * Math.cos(a2),
        res.center[1] + res.radius * Math.sin(a2),
      ];
      const midAng = (a1 + a2) * 0.5;
      const mid: Uv = [
        res.center[0] + res.radius * Math.cos(midAng),
        res.center[1] + res.radius * Math.sin(midAng),
      ];
      return {
        id: arcId,
        start: [round6(start[0]), round6(start[1])],
        end: [round6(end[0]), round6(end[1])],
        mid: [round6(mid[0]), round6(mid[1])],
        p1: p1Id,
        p2: p2Id,
        centerId: cId,
        ...(res.construction ? { construction: true } : {}),
      };
    };

    const setBinding = (
      cornerIdx: number,
      legSlot: 1 | 2,
      entityId: string,
      ptId: string,
    ) => {
      const pair = bindings[cornerIdx];
      const target = legSlot === 1 ? pair.leg1 : pair.leg2;
      target.entityId = entityId;
      target.ptId = ptId;
      if (legSlot === 1) cutPairs[cornerIdx].ptId1 = ptId;
      else cutPairs[cornerIdx].ptId2 = ptId;
    };

    if (uses.length === 1) {
      const u = uses[0];
      const a1 = u.leg.ang0! + u.leg.angStepSign! * (u.setback / res.radius);
      const a2 = u.leg.ang0! + u.leg.angStepSign! * TAU;
      const newArc = makeArcFromAngles(a1, a2, u.t, u.leg.vertex);
      arcs.push(newArc);
      setBinding(u.cornerIdx, u.legSlot, newArc.id, newArc.p1!);
    } else if (uses.length === 2 && uses[0].leg.angStepSign !== uses[1].leg.angStepSign) {
      const uCcw = uses[0].leg.angStepSign === 1 ? uses[0] : uses[1];
      const uCw = uses[0].leg.angStepSign === -1 ? uses[0] : uses[1];
      const span = normAngle(uCw.leg.ang0! - uCcw.leg.ang0!);
      const a1 = uCcw.leg.ang0! + uCcw.setback / res.radius;
      const a2 = uCcw.leg.ang0! + span - uCw.setback / res.radius;
      const newArc = makeArcFromAngles(a1, a2, uCcw.t, uCw.t);
      arcs.push(newArc);
      setBinding(uCcw.cornerIdx, uCcw.legSlot, newArc.id, newArc.p1!);
      setBinding(uCw.cornerIdx, uCw.legSlot, newArc.id, newArc.p2!);
    } else {
      const sorted = uses.slice().sort((a, b) => normAngle(a.leg.ang0!) - normAngle(b.leg.ang0!));
      for (let k = 0; k < sorted.length; k += 1) {
        const cur = sorted[k];
        const nxt = sorted[(k + 1) % sorted.length];
        if (cur.leg.angStepSign === -1 && nxt.leg.angStepSign === 1) continue;
        const aCur = normAngle(cur.leg.ang0!);
        const span = k + 1 < sorted.length ? normAngle(nxt.leg.ang0!) - aCur : TAU - aCur + normAngle(nxt.leg.ang0!);
        const a1 = cur.leg.angStepSign === 1 ? aCur + cur.setback / res.radius : aCur;
        const a2 = nxt.leg.angStepSign === -1 ? aCur + span - nxt.setback / res.radius : aCur + span;
        if (a2 - a1 <= 1e-4) continue;
        const newArc = makeArcFromAngles(
          a1,
          a2,
          cur.leg.angStepSign === 1 ? cur.t : cur.leg.vertex,
          nxt.leg.angStepSign === -1 ? nxt.t : nxt.leg.vertex,
        );
        arcs.push(newArc);
        if (cur.leg.angStepSign === 1) setBinding(cur.cornerIdx, cur.legSlot, newArc.id, newArc.p1!);
        if (nxt.leg.angStepSign === -1) setBinding(nxt.cornerIdx, nxt.legSlot, newArc.id, newArc.p2!);
      }
    }
  }

  const splines: SketchSpline[] = sketch.splines.map((spline) => {
    const res = byId.get(spline.id);
    if (!res || res.kind !== 'spline') return spline;
    const openTrims = openSplineTrims.get(spline.id);
    if (openTrims) {
      const built = buildTrimmedOpenSplinePoints(
        res,
        openTrims.sStart,
        openTrims.sEnd,
        openTrims.p1 ?? res.points[0],
        openTrims.p2 ?? res.points[res.points.length - 1],
      );
      return {
        ...spline,
        points: built.points.map((p) => [round6(p[0]), round6(p[1])] as [number, number]),
        ptIds: built.ptIds,
        closed: false,
      };
    }
    const closedUses = closedTrims.get(spline.id);
    if (closedUses && closedUses.length === 1) {
      const u = closedUses[0];
      const built = buildTrimmedClosedSplinePoints(
        res,
        u.leg.sAtVertex,
        u.leg.keepDir,
        u.setback,
        u.t,
        u.leg.vertex,
      );
      const pair = bindings[u.cornerIdx];
      const target = u.legSlot === 1 ? pair.leg1 : pair.leg2;
      target.ptId = built.ptIds[0];
      if (u.legSlot === 1) cutPairs[u.cornerIdx].ptId1 = built.ptIds[0];
      else cutPairs[u.cornerIdx].ptId2 = built.ptIds[0];
      return {
        ...spline,
        points: built.points.map((p) => [round6(p[0]), round6(p[1])] as [number, number]),
        ptIds: built.ptIds,
        closed: false,
      };
    }
    return spline;
  });

  return { lines, circles, arcs, splines, curveById: byId, lineTrims, bindings, cutPairs, removedEntityIds };
}

function preserveConstraintsAndDimensionsAfterCut(
  sketch: SketchRecord,
  trimmed: TrimmedCurvesCommit,
): {
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  dimensions: Record<string, SketchDimension>;
  solved: Record<string, number[]>;
} {
  const nextEntities: Record<string, SketchEntity> = { ...sketch.entities };
  const nextSolved: Record<string, number[]> = { ...sketch.solved };
  const nextConstraints: Record<string, SketchConstraint> = {};
  const nextDimensions: Record<string, SketchDimension> = {};

  const cutEndToCorner = new Map<string, { cornerIdx: number; partnerPtId: string }>();
  for (let i = 0; i < trimmed.cutPairs.length; i += 1) {
    const pair = trimmed.cutPairs[i];
    cutEndToCorner.set(pair.ptId1, { cornerIdx: i, partnerPtId: pair.ptId2 });
    cutEndToCorner.set(pair.ptId2, { cornerIdx: i, partnerPtId: pair.ptId1 });
  }

  const virtualCornerByIdx = new Map<number, string>();
  for (let i = 0; i < trimmed.cutPairs.length; i += 1) {
    const pair = trimmed.cutPairs[i];
    if (pair.vPtId) {
      virtualCornerByIdx.set(i, pair.vPtId);
    }
  }

  const getOrCreateVirtualCorner = (cornerIdx: number): string | null => {
    const existing = virtualCornerByIdx.get(cornerIdx);
    if (existing) return existing;
    const pair = trimmed.cutPairs[cornerIdx];
    if (!pair?.line1Id || !pair?.line2Id) return null;

    const vcId = mintId('pt_');
    const vx = round6(pair.vertex[0]);
    const vy = round6(pair.vertex[1]);
    nextEntities[vcId] = {
      id: vcId,
      kind: 'point',
      x: vx,
      y: vy,
      construction: true,
      virtual: true,
    };
    nextSolved[vcId] = [vx, vy];

    const c1Id = mintId('con_');
    nextConstraints[c1Id] = {
      id: c1Id,
      kind: 'pointOnCurve',
      refs: [vcId, pair.line1Id],
      inferred: true,
      hidden: true,
    };
    const c2Id = mintId('con_');
    nextConstraints[c2Id] = {
      id: c2Id,
      kind: 'pointOnCurve',
      refs: [vcId, pair.line2Id],
      inferred: true,
      hidden: true,
    };

    virtualCornerByIdx.set(cornerIdx, vcId);
    return vcId;
  };

  for (const [id, con] of Object.entries(sketch.constraints)) {
    if (con.refs.some((r) => trimmed.removedEntityIds.has(r))) continue;
    if (con.kind === 'coincident' && con.refs.length >= 2) {
      const [r0, r1] = con.refs;
      const c0 = cutEndToCorner.get(r0);
      const c1 = cutEndToCorner.get(r1);
      if (c0 && c1 && (c0.partnerPtId === r1 || c1.partnerPtId === r0)) {
        continue;
      }
      if (c0 || c1) {
        const nextR0 = c0 ? getOrCreateVirtualCorner(c0.cornerIdx) : r0;
        const nextR1 = c1 ? getOrCreateVirtualCorner(c1.cornerIdx) : r1;
        if (nextR0 && nextR1 && nextR0 !== nextR1) {
          nextConstraints[id] = { ...con, refs: [nextR0, nextR1, ...con.refs.slice(2)] };
        }
        continue;
      }
    }

    if (con.refs.some((r) => cutEndToCorner.has(r))) {
      let valid = true;
      const mappedRefs = con.refs.map((r) => {
        const cut = cutEndToCorner.get(r);
        if (!cut) return r;
        const vc = getOrCreateVirtualCorner(cut.cornerIdx);
        if (!vc) {
          valid = false;
          return r;
        }
        return vc;
      });
      if (!valid) continue;
      let nextSense = con.sense;
      if (con.kind === 'fix' && con.sense?.fixedCoords) {
        const nextFixed: Record<string, [number, number] | number> = { ...con.sense.fixedCoords };
        for (let idx = 0; idx < con.refs.length; idx += 1) {
          const oldRef = con.refs[idx];
          const newRef = mappedRefs[idx];
          if (oldRef !== newRef && oldRef in nextFixed) {
            nextFixed[newRef] = nextFixed[oldRef];
            delete nextFixed[oldRef];
          }
        }
        nextSense = { ...con.sense, fixedCoords: nextFixed };
      }
      nextConstraints[id] = {
        ...con,
        refs: mappedRefs,
        ...(nextSense ? { sense: nextSense } : {}),
      };
      continue;
    }

    nextConstraints[id] = con;
  }

  for (const [id, dim] of Object.entries(sketch.dimensions)) {
    if (dim.refs.some((r) => trimmed.removedEntityIds.has(r))) continue;

    if (
      dim.refs.length === 1 &&
      (dim.kind === 'distance' || dim.kind === 'horizontalDistance' || dim.kind === 'verticalDistance')
    ) {
      const trims = trimmed.lineTrims.get(dim.refs[0]);
      const lineRes = trims ? trimmed.curveById.get(dim.refs[0]) : undefined;
      if (trims && lineRes?.kind === 'line') {
        const p1Ref =
          trims.p1CornerIdx !== undefined ? getOrCreateVirtualCorner(trims.p1CornerIdx) : lineRes.p1Id;
        const p2Ref =
          trims.p2CornerIdx !== undefined ? getOrCreateVirtualCorner(trims.p2CornerIdx) : lineRes.p2Id;
        if (p1Ref && p2Ref && p1Ref !== p2Ref) {
          nextDimensions[id] = { ...dim, refs: [p1Ref, p2Ref] };
          continue;
        }
      }
    }

    if (dim.refs.some((r) => cutEndToCorner.has(r))) {
      let valid = true;
      const mappedRefs = dim.refs.map((r) => {
        const cut = cutEndToCorner.get(r);
        if (!cut) return r;
        const vc = getOrCreateVirtualCorner(cut.cornerIdx);
        if (!vc) {
          valid = false;
          return r;
        }
        return vc;
      });
      if (!valid) continue;
      nextDimensions[id] = { ...dim, refs: mappedRefs };
      continue;
    }

    nextDimensions[id] = dim;
  }

  // Promote implicit parametric line.length expressions on trimmed lines to virtual-corner distances.
  for (const line of sketch.lines) {
    if (!isParametricExpr(line.length)) continue;
    const trims = trimmed.lineTrims.get(line.id);
    const lineRes = trims ? trimmed.curveById.get(line.id) : undefined;
    if (!trims || lineRes?.kind !== 'line') continue;
    const hasExplicitDim = Object.values(sketch.dimensions).some(
      (d) => d.kind === 'distance' && d.refs.length === 1 && d.refs[0] === line.id,
    );
    if (hasExplicitDim) continue;
    const p1Ref = trims.p1CornerIdx !== undefined ? getOrCreateVirtualCorner(trims.p1CornerIdx) : lineRes.p1Id;
    const p2Ref = trims.p2CornerIdx !== undefined ? getOrCreateVirtualCorner(trims.p2CornerIdx) : lineRes.p2Id;
    if (p1Ref && p2Ref && p1Ref !== p2Ref) {
      const dimId = mintId('dim_');
      nextDimensions[dimId] = {
        id: dimId,
        kind: 'distance',
        refs: [p1Ref, p2Ref],
        expr: toExpression(line.length, 'length'),
        driving: true,
      };
    }
  }

  return {
    entities: nextEntities,
    constraints: nextConstraints,
    dimensions: nextDimensions,
    solved: nextSolved,
  };
}

/**
 * Computes geometry, constraints, and ONE driving `radius` dimension (plus `equal` links across
 * multiple corners) so editing the radius later updates all linked fillets together.
 */
export function computeFilletGeometry(
  sketch: SketchRecord,
  picks: CornerPick[],
  radiusMm: number,
  ctx: EvalContext,
): FilletChamferResult | null {
  if (picks.length === 0) return null;
  const plan = validateAndPlanCorners(sketch, picks, 'fillet', radiusMm, radiusMm, ctx);
  if (plan.perCornerInvalid.size > 0 || plan.planned.length === 0) return null;

  const trimmed = buildUpdatedTrimmedCurves(sketch, plan.planned, ctx);
  const preserved = preserveConstraintsAndDimensionsAfterCut(sketch, trimmed);
  const nextEntities = preserved.entities;
  const nextConstraints = preserved.constraints;
  const nextDimensions = preserved.dimensions;
  const nextSolved = preserved.solved;
  const addedArcs: SketchArc[] = [];

  for (let i = 0; i < plan.planned.length; i += 1) {
    const item = plan.planned[i];
    const center = item.filletCenter;
    if (!center) return null;
    const binding = trimmed.bindings[i];

    const cross = cross2(
      [item.t1[0] - center[0], item.t1[1] - center[1]],
      [item.t2[0] - center[0], item.t2[1] - center[1]],
    );
    const t1IsStart = cross >= 0;
    const arcStart = t1IsStart ? item.t1 : item.t2;
    const arcEnd = t1IsStart ? item.t2 : item.t1;
    const mid = minorArcMidpoint(center, radiusMm, arcStart, arcEnd);
    const legPtForStart = t1IsStart ? binding.leg1.ptId : binding.leg2.ptId;
    const legPtForEnd = t1IsStart ? binding.leg2.ptId : binding.leg1.ptId;

    if (!fitArc(arcStart, arcEnd, mid)) return null;

    const arcId = mintId('arc_');
    const p1Id = `${arcId}_p1`;
    const p2Id = `${arcId}_p2`;
    const cId = `${arcId}_c`;
    addedArcs.push({
      id: arcId,
      start: [round6(arcStart[0]), round6(arcStart[1])],
      end: [round6(arcEnd[0]), round6(arcEnd[1])],
      mid: [round6(mid[0]), round6(mid[1])],
      p1: p1Id,
      p2: p2Id,
      centerId: cId,
    });

    const cStartId = mintId('con_');
    nextConstraints[cStartId] = {
      id: cStartId,
      kind: 'coincident',
      refs: [legPtForStart, p1Id],
      inferred: true,
    };
    const cEndId = mintId('con_');
    nextConstraints[cEndId] = {
      id: cEndId,
      kind: 'coincident',
      refs: [p2Id, legPtForEnd],
      inferred: true,
    };

    if (binding.leg1.canTangent) {
      const t1Id = mintId('con_');
      nextConstraints[t1Id] = {
        id: t1Id,
        kind: 'tangent',
        refs: [binding.leg1.entityId, arcId],
      };
    }
    if (binding.leg2.canTangent) {
      const t2Id = mintId('con_');
      nextConstraints[t2Id] = {
        id: t2Id,
        kind: 'tangent',
        refs: [binding.leg2.entityId, arcId],
      };
    }

    if (i > 0) {
      const eqId = mintId('con_');
      nextConstraints[eqId] = {
        id: eqId,
        kind: 'equal',
        refs: [addedArcs[0].id, arcId],
      };
    } else {
      const dimId = mintId('dim_');
      const inwardDir = norm2([
        (arcStart[0] + arcEnd[0]) * 0.5 - center[0],
        (arcStart[1] + arcEnd[1]) * 0.5 - center[1],
      ]) ?? [-item.resolved.bisector[0], -item.resolved.bisector[1]];
      const dimPos = addScaled(center, inwardDir, radiusMm + Math.max(4, radiusMm * 0.6));
      nextDimensions[dimId] = {
        id: dimId,
        kind: 'radius',
        refs: [arcId],
        expr: toExpression(`${round6(radiusMm)} mm`, 'length'),
        driving: true,
        textPos: [round6(dimPos[0]), round6(dimPos[1])],
      };
    }
  }

  return {
    lines: trimmed.lines,
    circles: trimmed.circles,
    arcs: [...trimmed.arcs, ...addedArcs],
    splines: trimmed.splines,
    entities: nextEntities,
    constraints: nextConstraints,
    dimensions: nextDimensions,
    solved: nextSolved,
  };
}

/**
 * Computes geometry, construction virtual corner extensions (for line-line corners), constraints,
 * and driving distance dimension(s) with `equal` links across multiple corners.
 */
export function computeChamferGeometry(
  sketch: SketchRecord,
  picks: CornerPick[],
  mode: ChamferMode,
  d1Mm: number,
  d2Mm: number,
  ctx: EvalContext,
): FilletChamferResult | null {
  if (picks.length === 0) return null;
  const effD2 = mode === 'equal' ? d1Mm : d2Mm;
  const plan = validateAndPlanCorners(
    sketch,
    picks,
    mode === 'equal' ? 'chamferEqual' : 'chamferTwoDistance',
    d1Mm,
    effD2,
    ctx,
  );
  if (plan.perCornerInvalid.size > 0 || plan.planned.length === 0) return null;

  const trimmed = buildUpdatedTrimmedCurves(sketch, plan.planned, ctx);
  const addedLines: SketchLine[] = [];
  const straightLegPairs: Array<{ idx: number; d1LegId: string; d2LegId: string; bevelLine: SketchLine; leg1Line: SketchLine; leg2Line: SketchLine }> = [];
  const cornerBevels: SketchLine[] = [];

  for (let i = 0; i < plan.planned.length; i += 1) {
    const item = plan.planned[i];
    const bevelId = mintId('ln_');
    const bevelP1 = `${bevelId}_p1`;
    const bevelP2 = `${bevelId}_p2`;
    const bevelLine = lineFromEndpoints(bevelId, item.t1, item.t2, bevelP1, bevelP2, false);
    addedLines.push(bevelLine);
    cornerBevels.push(bevelLine);

    const bothStraight = item.resolved.leg1.curve.kind === 'line' && item.resolved.leg2.curve.kind === 'line';
    if (bothStraight) {
      const leg1Id = mintId('ln_');
      const leg1P1 = `${leg1Id}_p1`;
      const leg1P2 = `${leg1Id}_p2`;
      const leg1Line = lineFromEndpoints(leg1Id, item.t1, item.resolved.vertex, leg1P1, leg1P2, true);
      addedLines.push(leg1Line);

      const leg2Id = mintId('ln_');
      const leg2P1 = `${leg2Id}_p1`;
      const leg2P2 = `${leg2Id}_p2`;
      const leg2Line = lineFromEndpoints(leg2Id, item.resolved.vertex, item.t2, leg2P1, leg2P2, true);
      addedLines.push(leg2Line);

      trimmed.cutPairs[i].vPtId = leg1P2;
      const swapped = mode === 'twoDistance' && Boolean(item.pick.swapped);
      straightLegPairs.push({
        idx: i,
        d1LegId: swapped ? leg2Id : leg1Id,
        d2LegId: swapped ? leg1Id : leg2Id,
        bevelLine,
        leg1Line,
        leg2Line,
      });
    }
  }

  const preserved = preserveConstraintsAndDimensionsAfterCut(sketch, trimmed);
  const nextEntities = preserved.entities;
  const nextConstraints = preserved.constraints;
  const nextDimensions = preserved.dimensions;
  const nextSolved = preserved.solved;

  for (let i = 0; i < plan.planned.length; i += 1) {
    const bevelLine = cornerBevels[i];
    const binding = trimmed.bindings[i];

    const cBevel1 = mintId('con_');
    nextConstraints[cBevel1] = {
      id: cBevel1,
      kind: 'coincident',
      refs: [binding.leg1.ptId, bevelLine.p1!],
      inferred: true,
    };
    const cBevel2 = mintId('con_');
    nextConstraints[cBevel2] = {
      id: cBevel2,
      kind: 'coincident',
      refs: [bevelLine.p2!, binding.leg2.ptId],
      inferred: true,
    };
  }

  for (let sIdx = 0; sIdx < straightLegPairs.length; sIdx += 1) {
    const entry = straightLegPairs[sIdx];
    const item = plan.planned[entry.idx];
    const binding = trimmed.bindings[entry.idx];
    const { d1LegId, d2LegId, leg1Line, leg2Line } = entry;

    const cLeg1 = mintId('con_');
    nextConstraints[cLeg1] = {
      id: cLeg1,
      kind: 'coincident',
      refs: [leg1Line.p1!, binding.leg1.ptId],
      inferred: true,
    };
    const cVertex = mintId('con_');
    nextConstraints[cVertex] = {
      id: cVertex,
      kind: 'coincident',
      refs: [leg1Line.p2!, leg2Line.p1!],
      inferred: true,
    };
    const cLeg2 = mintId('con_');
    nextConstraints[cLeg2] = {
      id: cLeg2,
      kind: 'coincident',
      refs: [leg2Line.p2!, binding.leg2.ptId],
      inferred: true,
    };

    const par1 = mintId('con_');
    nextConstraints[par1] = {
      id: par1,
      kind: 'parallel',
      refs: [leg1Line.id, binding.leg1.entityId],
    };
    const par2 = mintId('con_');
    nextConstraints[par2] = {
      id: par2,
      kind: 'parallel',
      refs: [leg2Line.id, binding.leg2.entityId],
    };

    if (mode === 'equal') {
      const eqSelf = mintId('con_');
      nextConstraints[eqSelf] = {
        id: eqSelf,
        kind: 'equal',
        refs: [leg1Line.id, leg2Line.id],
      };
    }

    if (sIdx > 0) {
      const eq1 = mintId('con_');
      nextConstraints[eq1] = {
        id: eq1,
        kind: 'equal',
        refs: [straightLegPairs[0].d1LegId, d1LegId],
      };
      if (mode === 'twoDistance') {
        const eq2 = mintId('con_');
        nextConstraints[eq2] = {
          id: eq2,
          kind: 'equal',
          refs: [straightLegPairs[0].d2LegId, d2LegId],
        };
      }
    } else {
      const mid1: Uv = [(item.t1[0] + item.resolved.vertex[0]) * 0.5, (item.t1[1] + item.resolved.vertex[1]) * 0.5];
      const perp1Raw: Uv = [-item.resolved.leg1.t0[1], item.resolved.leg1.t0[0]];
      const outSign1 = dot2(perp1Raw, item.resolved.leg2.t0) <= 0 ? 1 : -1;
      const textPos1 = addScaled(mid1, perp1Raw, outSign1 * 4);

      const mid2: Uv = [(item.t2[0] + item.resolved.vertex[0]) * 0.5, (item.t2[1] + item.resolved.vertex[1]) * 0.5];
      const perp2Raw: Uv = [-item.resolved.leg2.t0[1], item.resolved.leg2.t0[0]];
      const outSign2 = dot2(perp2Raw, item.resolved.leg1.t0) <= 0 ? 1 : -1;
      const textPos2 = addScaled(mid2, perp2Raw, outSign2 * 4);

      const swapped0 = mode === 'twoDistance' && Boolean(item.pick.swapped);
      const posD1 = swapped0 ? textPos2 : textPos1;
      const posD2 = swapped0 ? textPos1 : textPos2;

      const dim1Id = mintId('dim_');
      nextDimensions[dim1Id] = {
        id: dim1Id,
        kind: 'distance',
        refs: [d1LegId],
        expr: toExpression(`${round6(d1Mm)} mm`, 'length'),
        driving: true,
        textPos: [round6(posD1[0]), round6(posD1[1])],
      };

      if (mode === 'twoDistance') {
        const dim2Id = mintId('dim_');
        nextDimensions[dim2Id] = {
          id: dim2Id,
          kind: 'distance',
          refs: [d2LegId],
          expr: toExpression(`${round6(d2Mm)} mm`, 'length'),
          driving: true,
          textPos: [round6(posD2[0]), round6(posD2[1])],
        };
      }
    }
  }

  return {
    lines: [...trimmed.lines, ...addedLines],
    circles: trimmed.circles,
    arcs: trimmed.arcs,
    splines: trimmed.splines,
    entities: nextEntities,
    constraints: nextConstraints,
    dimensions: nextDimensions,
    solved: nextSolved,
  };
}

function writePoint(
  entities: Record<string, SketchEntity>,
  solved: Record<string, number[]>,
  id: string,
  uv: Uv,
  ownerId?: string,
) {
  const prev = entities[id];
  entities[id] = {
    id,
    kind: 'point',
    x: round6(uv[0]),
    y: round6(uv[1]),
    ...(prev?.kind === 'point' && prev.fixed ? { fixed: true } : {}),
    ...(prev?.kind === 'point' && prev.construction ? { construction: true } : {}),
    ...(ownerId ? { ownerId } : prev?.kind === 'point' && prev.ownerId ? { ownerId: prev.ownerId } : {}),
  };
  solved[id] = [round6(uv[0]), round6(uv[1])];
}

function rememberArc(
  entities: Record<string, SketchEntity>,
  solved: Record<string, number[]>,
  arc: SketchArc,
) {
  const fit = fitArc(arc.start, arc.end, arc.mid);
  if (!fit || !arc.p1 || !arc.p2 || !arc.centerId) return;
  writePoint(entities, solved, arc.p1, arc.start, arc.id);
  writePoint(entities, solved, arc.p2, arc.end, arc.id);
  writePoint(entities, solved, arc.centerId, fit.center, arc.id);
  const ccw = fit.endAng >= fit.startAng;
  entities[arc.id] = {
    id: arc.id,
    kind: 'arc',
    p1: arc.p1,
    p2: arc.p2,
    center: arc.centerId,
    radius: round6(fit.radius),
    startAngle: fit.startAng,
    endAngle: fit.endAng,
    ccw,
    ...(arc.construction ? { construction: true } : {}),
  };
  solved[arc.id] = [round6(fit.center[0]), round6(fit.center[1]), round6(fit.radius), fit.startAng, fit.endAng, ccw ? 1 : -1];
}

/**
 * Trim the picked corners and add the fillet arcs or chamfer bevels.
 * No constraints and no dimensions: the recipe is rebuilt after every solve.
 * `curveIds` names each new arc or bevel, in pick order. `replacementId` names
 * arcs that replace a closed curve, so the next rebuild can find them.
 */
export function cutCornerGeometry(
  sketch: SketchRecord,
  picks: CornerPick[],
  kind: 'fillet' | 'chamfer',
  distance1: number,
  distance2: number,
  mode: ChamferMode,
  curveIds: string[],
  ctx: EvalContext,
  replacementId?: (index: number) => string,
  filletOpts?: SketchFilletOptions,
): FilletChamferResult | null {
  if (picks.length === 0 || curveIds.length < picks.length) return null;
  const planMode = kind === 'fillet' ? 'fillet' : mode === 'equal' ? 'chamferEqual' : 'chamferTwoDistance';
  const plan = validateAndPlanCorners(sketch, picks, planMode, distance1, distance2, ctx, filletOpts);
  if (plan.perCornerInvalid.size > 0 || plan.planned.length !== picks.length) return null;

  let replacement = 0;
  const trimmed = buildUpdatedTrimmedCurves(sketch, plan.planned, ctx, (prefix) => {
    const id = replacementId ? replacementId(replacement) : mintId(prefix);
    replacement += 1;
    return id;
  });
  const entities: Record<string, SketchEntity> = { ...sketch.entities };
  const solved: Record<string, number[]> = { ...sketch.solved };
  for (const id of trimmed.removedEntityIds) {
    delete entities[id];
    delete solved[id];
  }

  const addedArcs: SketchArc[] = [];
  const addedLines: SketchLine[] = [];
  const addedSplines: SketchSpline[] = [];
  const continuity: SketchFilletContinuity = filletOpts?.continuity ?? 'circular';
  const fullness = filletOpts?.fullness ?? 1;
  const skew = filletOpts?.skew ?? 0;

  if (kind === 'fillet') {
    for (let i = 0; i < plan.planned.length; i += 1) {
      const item = plan.planned[i];
      const baseId = curveIds[i];
      if (item.printChamfer && item.filletCenter) {
        const { chamferStart, pJoin, arcEnd } = item.printChamfer;
        const rEff = item.filletRadius ?? distance1;
        const chamferId = `${baseId}__chamfer`;
        addedLines.push(
          lineFromEndpoints(chamferId, chamferStart, pJoin, `${chamferId}_p1`, `${chamferId}_p2`, false),
        );
        const center = item.filletCenter;
        const cross = cross2(
          [pJoin[0] - center[0], pJoin[1] - center[1]],
          [arcEnd[0] - center[0], arcEnd[1] - center[1]],
        );
        const arcStart = cross >= 0 ? pJoin : arcEnd;
        const arcEndPt = cross >= 0 ? arcEnd : pJoin;
        const mid = minorArcMidpoint(center, rEff, arcStart, arcEndPt);
        if (!fitArc(arcStart, arcEndPt, mid)) return null;
        addedArcs.push({
          id: baseId,
          start: [round6(arcStart[0]), round6(arcStart[1])],
          end: [round6(arcEndPt[0]), round6(arcEndPt[1])],
          mid: [round6(mid[0]), round6(mid[1])],
          p1: `${baseId}_p1`,
          p2: `${baseId}_p2`,
          centerId: `${baseId}_c`,
        });
      } else if (item.useSpline) {
        const pts = sampleFilletProfilePoints(item, continuity, fullness, skew, 8).map(
          (p): [number, number] => [round6(p[0]), round6(p[1])],
        );
        const ptIds = pts.map((_, k) => `${baseId}_p${k}`);
        addedSplines.push({
          id: baseId,
          points: pts,
          ptIds,
        });
        entities[baseId] = {
          id: baseId,
          kind: 'spline',
          ptIds,
        };
      } else {
        const center = item.filletCenter;
        if (!center) return null;
        const rEff = item.filletRadius ?? distance1;
        const cross = cross2(
          [item.t1[0] - center[0], item.t1[1] - center[1]],
          [item.t2[0] - center[0], item.t2[1] - center[1]],
        );
        const t1IsStart = cross >= 0;
        const arcStart = t1IsStart ? item.t1 : item.t2;
        const arcEnd = t1IsStart ? item.t2 : item.t1;
        const mid = minorArcMidpoint(center, rEff, arcStart, arcEnd);
        if (!fitArc(arcStart, arcEnd, mid)) return null;
        addedArcs.push({
          id: baseId,
          start: [round6(arcStart[0]), round6(arcStart[1])],
          end: [round6(arcEnd[0]), round6(arcEnd[1])],
          mid: [round6(mid[0]), round6(mid[1])],
          p1: `${baseId}_p1`,
          p2: `${baseId}_p2`,
          centerId: `${baseId}_c`,
        });
      }
    }
  } else {
    for (let i = 0; i < plan.planned.length; i += 1) {
      const item = plan.planned[i];
      const bevelId = curveIds[i];
      addedLines.push(lineFromEndpoints(bevelId, item.t1, item.t2, `${bevelId}_p1`, `${bevelId}_p2`, false));
    }
  }

  const lines = [...trimmed.lines, ...addedLines];
  const arcs = [...trimmed.arcs, ...addedArcs];
  const splines = [...trimmed.splines, ...addedSplines];
  for (const line of lines) {
    try {
      const uv = lineUv(line, ctx);
      if (line.p1) writePoint(entities, solved, line.p1, uv.start, line.id);
      if (line.p2) writePoint(entities, solved, line.p2, uv.end, line.id);
      const ent = entities[line.id];
      if (!ent || ent.kind !== 'line') {
        entities[line.id] = {
          id: line.id,
          kind: 'line',
          p1: line.p1 ?? `${line.id}_p1`,
          p2: line.p2 ?? `${line.id}_p2`,
          ...(line.construction ? { construction: true } : {}),
        };
      }
    } catch {
      // A line with a bad expression keeps the positions the trim already wrote.
    }
  }
  for (const arc of arcs) rememberArc(entities, solved, arc);
  for (const spline of splines) {
    const ids = spline.ptIds ?? [];
    for (let i = 0; i < spline.points.length; i += 1) {
      const pointId = ids[i];
      if (pointId) writePoint(entities, solved, pointId, spline.points[i], spline.id);
    }
  }

  return {
    lines,
    circles: trimmed.circles,
    arcs,
    splines,
    entities,
    constraints: sketch.constraints,
    dimensions: sketch.dimensions,
    solved,
  };
}
