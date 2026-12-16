import type { Expression } from '../core/document/types';
import {
  AXIS_U_ID,
  AXIS_V_ID,
  ORIGIN_POINT_ID,
  type SketchConstraint,
  type SketchDimension,
  type SketchEntity,
  type SketchPointEntity,
} from './constraints';

export type SolveStatusKind = 'ok' | 'redundant' | 'conflict' | 'failed';

export interface SolveResult {
  status: SolveStatusKind;
  dof: number;
  /** Solved coordinates keyed by entity ID. Preserves warm-start coordinates if solve fails. */
  solved: Record<string, number[]>;
  /** Conflicting constraint/dimension IDs reported by the solver. */
  conflicting: string[];
  /** Redundant constraint/dimension IDs reported by the solver. */
  redundant: string[];
  /** Driven (reference) dimension values computed by the solver. */
  drivenValues?: Record<string, number>;
}

export interface DragTarget {
  pointId: string;
  x: number;
  y: number;
  /**
   * Which coordinates the drag holds. Default `xy`.
   * Collinear partners of an H/V line use `x` or `y` alone so the shared normal
   * tracks while tangent DOFs stay free for connected diagonals.
   */
  lockAxes?: 'xy' | 'x' | 'y';}

export interface SolverInput {
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  dimensions?: Record<string, SketchDimension>;
  solved?: Record<string, number[]>;
  /** Evaluates a length expression to millimeters. */
  evalLengthMm?: (expr: Expression | string) => number;
  /** Evaluates an angle expression to radians. */
  evalAngleRad?: (expr: Expression | string) => number;
}

export interface SketchSolver {
  init(): Promise<void>;
  isReady(): boolean;
  solve(input: SolverInput): SolveResult;
  solveDrag(input: SolverInput, targets: DragTarget[]): SolveResult;
}

const PT_AXIS_U = 'pt_axis_u';
const PT_AXIS_V = 'pt_axis_v';

function defaultEvalLengthMm(expr: Expression | string): number {
  const raw = typeof expr === 'string' ? expr : expr.expr;
  const cleaned = raw.replace(/mm|cm|m|in|ft/gi, '').trim();
  const val = Number(cleaned);
  return Number.isFinite(val) ? val : 0;
}

function defaultEvalAngleRad(expr: Expression | string): number {
  const raw = typeof expr === 'string' ? expr : expr.expr;
  if (/rad/i.test(raw)) {
    const val = Number(raw.replace(/rad/gi, '').trim());
    return Number.isFinite(val) ? val : 0;
  }
  const cleaned = raw.replace(/deg|°/gi, '').trim();
  const val = Number(cleaned);
  return Number.isFinite(val) ? (val * Math.PI) / 180 : 0;
}

function wrap2Pi(angle: number): number {
  const tau = Math.PI * 2;
  const rem = angle % tau;
  return rem < 0 ? rem + tau : rem;
}

function fitArcDragCircle(
  p1: [number, number],
  p2: [number, number],
  target: [number, number],
): { center: [number, number]; radius: number; ccw: boolean } | null {
  const chordDx = p2[0] - p1[0];
  const chordDy = p2[1] - p1[1];
  const chord = Math.hypot(chordDx, chordDy);
  if (chord <= 1e-4) return null;
  const nx = -chordDy / chord;
  const ny = chordDx / chord;
  let x3 = target[0];
  let y3 = target[1];
  const signedH = (x3 - p1[0]) * nx + (y3 - p1[1]) * ny;
  const minH = Math.max(0.25, chord * 0.01);
  let effectiveH = signedH;
  if (Math.abs(signedH) < minH) {
    const sign = signedH >= 0 ? 1 : -1;
    effectiveH = minH * sign;
    x3 = (p1[0] + p2[0]) * 0.5 + nx * effectiveH;
    y3 = (p1[1] + p2[1]) * 0.5 + ny * effectiveH;
  }
  const [x1, y1] = p1;
  const [x2, y2] = p2;
  const denom = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (Math.abs(denom) <= 1e-6) return null;
  const s1 = x1 * x1 + y1 * y1;
  const s2 = x2 * x2 + y2 * y2;
  const s3 = x3 * x3 + y3 * y3;
  const cx = (s1 * (y2 - y3) + s2 * (y3 - y1) + s3 * (y1 - y2)) / denom;
  const cy = (s1 * (x3 - x2) + s2 * (x1 - x3) + s3 * (x2 - x1)) / denom;
  const radius = Math.hypot(x1 - cx, y1 - cy);
  if (!(radius > 1e-4) || !Number.isFinite(radius)) return null;
  return { center: [cx, cy], radius, ccw: effectiveH < 0 };
}

/** Build the warm-start coordinate map from entities overlaid with persisted `solved`. */
export function buildWarmStart(
  entities: Record<string, SketchEntity>,
  persisted?: Record<string, number[]>,
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [id, ent] of Object.entries(entities)) {
    const prev = persisted?.[id];
    if (ent.kind === 'point') {
      const x = prev && Number.isFinite(prev[0]) ? prev[0] : ent.x;
      const y = prev && Number.isFinite(prev[1]) ? prev[1] : ent.y;
      out[id] = [x, y];
    } else if (ent.kind === 'circle') {
      const r = prev && Number.isFinite(prev[2]) && prev[2] > 1e-6 ? prev[2] : ent.radius;
      const cPt = entities[ent.center] as SketchPointEntity | undefined;
      const cPrev = persisted?.[ent.center];
      const cx = prev && Number.isFinite(prev[0]) ? prev[0] : cPrev?.[0] ?? cPt?.x ?? 0;
      const cy = prev && Number.isFinite(prev[1]) ? prev[1] : cPrev?.[1] ?? cPt?.y ?? 0;
      out[id] = [cx, cy, Math.max(1e-4, r)];
    } else if (ent.kind === 'arc') {
      const cPt = entities[ent.center] as SketchPointEntity | undefined;
      const cPrev = persisted?.[ent.center];
      const cx = prev && Number.isFinite(prev[0]) ? prev[0] : cPrev?.[0] ?? cPt?.x ?? 0;
      const cy = prev && Number.isFinite(prev[1]) ? prev[1] : cPrev?.[1] ?? cPt?.y ?? 0;
      const r = prev && Number.isFinite(prev[2]) && prev[2] > 1e-6 ? prev[2] : ent.radius;
      const sa = prev && Number.isFinite(prev[3]) ? prev[3] : ent.startAngle;
      const ea = prev && Number.isFinite(prev[4]) ? prev[4] : ent.endAngle;
      const ccwSign = prev && Number.isFinite(prev[5]) ? (prev[5] >= 0 ? 1 : -1) : ent.ccw ? 1 : -1;
      out[id] = [cx, cy, Math.max(1e-4, r), sa, ea, ccwSign];
    }
  }
  // Populate line and spline coordinates after all points are known.
  for (const [id, ent] of Object.entries(entities)) {
    if (ent.kind === 'line') {
      const p1 = out[ent.p1] ?? [0, 0];
      const p2 = out[ent.p2] ?? [0, 0];
      out[id] = [p1[0], p1[1], p2[0], p2[1]];
    } else if (ent.kind === 'spline') {
      out[id] = ent.ptIds.flatMap((pid) => out[pid] ?? [0, 0]);
    }
  }
  return out;
}

/** An off-line midpoint may keep the point centered instead of sitting on the segment. */
const MIDPOINT_ON_LINE_MM = 1e-3;

function lineEndpointsOf(
  entities: Record<string, SketchEntity>,
  id: string,
): [string, string] | null {
  if (id === AXIS_U_ID) return [ORIGIN_POINT_ID, PT_AXIS_U];
  if (id === AXIS_V_ID) return [ORIGIN_POINT_ID, PT_AXIS_V];
  const ent = entities[id];
  if (ent?.kind === 'line') return [ent.p1, ent.p2];
  return null;
}

/** The locked point and the host line of a line midpoint. Arcs are left alone. */
function lineMidpointAnchor(
  entities: Record<string, SketchEntity>,
  con: SketchConstraint,
  warm: Record<string, number[]>,
): { pointId: string; ends: [string, string] } | null {
  if (con.kind !== 'midpoint' || con.refs.length < 2) return null;
  const refs = con.refs;
  let pointId: string | null = null;
  let curveId: string | null = null;
  if (entities[refs[0]]?.kind === 'point' || refs[0] === ORIGIN_POINT_ID) {
    pointId = refs[0];
    curveId = refs[1];
  } else if (entities[refs[1]]?.kind === 'point' || refs[1] === ORIGIN_POINT_ID) {
    pointId = refs[1];
    curveId = refs[0];
  } else {
    const ends0 = lineEndpointsOf(entities, refs[0]);
    const ends1 = lineEndpointsOf(entities, refs[1]);
    if (!ends0 || !ends1) return null;
    const b0 = warm[ends1[0]] ?? [0, 0];
    const b1 = warm[ends1[1]] ?? [0, 0];
    const midX = (b0[0] + b1[0]) / 2;
    const midY = (b0[1] + b1[1]) / 2;
    const a0 = warm[ends0[0]] ?? [0, 0];
    const a1 = warm[ends0[1]] ?? [0, 0];
    const d0 = Math.hypot(a0[0] - midX, a0[1] - midY);
    const d1 = Math.hypot(a1[0] - midX, a1[1] - midY);
    pointId = d0 <= d1 ? ends0[0] : ends0[1];
    curveId = refs[1];
  }
  if (!pointId || !curveId) return null;
  const ends = lineEndpointsOf(entities, curveId);
  if (!ends) return null;
  return { pointId, ends };
}

function distanceToInfiniteLine(
  point: [number, number],
  a: [number, number],
  b: [number, number],
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return Math.hypot(point[0] - a[0], point[1] - a[1]);
  return Math.abs((point[0] - a[0]) * dy - (point[1] - a[1]) * dx) / len;
}

function sketchHasOffLineMidpoint(input: SolverInput, warm: Record<string, number[]>): boolean {
  for (const con of Object.values(input.constraints)) {
    const anchor = lineMidpointAnchor(input.entities, con, warm);
    if (!anchor) continue;
    const point = warm[anchor.pointId];
    const a = warm[anchor.ends[0]];
    const b = warm[anchor.ends[1]];
    if (!point || !a || !b) continue;
    if (distanceToInfiniteLine([point[0], point[1]], [a[0], a[1]], [b[0], b[1]]) > MIDPOINT_ON_LINE_MM) {
      return true;
    }
  }
  return false;
}

/**
 * Dragging the locked point keeps the host where it is. The point may only
 * move along the freedom the midpoint still allows, so a sideways pull does
 * not drag the rest of the loop. Dragging the host itself is left unchanged.
 */
function lockMidpointDrag(
  input: SolverInput,
  warm: Record<string, number[]>,
  targets: DragTarget[],
): { targets: DragTarget[]; pinnedHostPoints: Set<string> } {
  const dragged = new Set(targets.map((target) => target.pointId));
  const byId = new Map(targets.map((target) => [target.pointId, target]));
  const pinnedHostPoints = new Set<string>();
  const next = new Map(byId);

  for (const con of Object.values(input.constraints)) {
    const anchor = lineMidpointAnchor(input.entities, con, warm);
    if (!anchor || !dragged.has(anchor.pointId)) continue;
    if (anchor.ends.some((id) => dragged.has(id))) continue;
    const a = warm[anchor.ends[0]];
    const b = warm[anchor.ends[1]];
    const point = warm[anchor.pointId];
    if (!a || !b || !point || a.length < 2 || b.length < 2 || point.length < 2) continue;
    pinnedHostPoints.add(anchor.ends[0]);
    pinnedHostPoints.add(anchor.ends[1]);
    const aPt: [number, number] = [a[0], a[1]];
    const bPt: [number, number] = [b[0], b[1]];
    const offLine = distanceToInfiniteLine([point[0], point[1]], aPt, bPt) > MIDPOINT_ON_LINE_MM;
    const project = (x: number, y: number): [number, number] => {
      const mx = (aPt[0] + bPt[0]) / 2;
      const my = (aPt[1] + bPt[1]) / 2;
      if (!offLine) return [mx, my];
      const hx = bPt[0] - aPt[0];
      const hy = bPt[1] - aPt[1];
      const len = Math.hypot(hx, hy);
      if (len < 1e-9) return [mx, my];
      const bx = -hy / len;
      const by = hx / len;
      const along = (x - mx) * bx + (y - my) * by;
      return [mx + bx * along, my + by * along];
    };
    const clampIds = new Set<string>([anchor.pointId]);
    if (offLine) {
      for (const ent of Object.values(input.entities)) {
        if (ent.kind !== 'line') continue;
        if (ent.p1 !== anchor.pointId && ent.p2 !== anchor.pointId) continue;
        if (dragged.has(ent.p1)) clampIds.add(ent.p1);
        if (dragged.has(ent.p2)) clampIds.add(ent.p2);
      }
    }
    for (const id of clampIds) {
      const target = byId.get(id);
      if (!target) continue;
      const [x, y] = project(target.x, target.y);
      next.set(id, { ...target, x, y });
    }
  }

  return {
    targets: targets.map((target) => next.get(target.pointId) ?? target),
    pinnedHostPoints,
  };
}

type PlaneGcsModule = typeof import('@salusoft89/planegcs');
type GcsWrapperInstance = InstanceType<PlaneGcsModule['GcsWrapper']>;

class PlaneGcsSolver implements SketchSolver {
  private wrapper: GcsWrapperInstance | null = null;
  private mod: PlaneGcsModule | null = null;
  private initPromise: Promise<void> | null = null;
  /** 'bisector' keeps an off-line midpoint centered when forcing it onto the segment collapses a line. */
  private midpointMode: 'full' | 'bisector' = 'full';

  async init(): Promise<void> {
    if (this.wrapper) return;
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      const planegcs = await import('@salusoft89/planegcs');
      const isNode =
        typeof globalThis.process !== 'undefined' &&
        !!globalThis.process.versions?.node &&
        (globalThis.process as { type?: string }).type !== 'renderer';
      const wasmMod = isNode
        ? await planegcs.init_planegcs_module()
        : await planegcs.init_planegcs_module({
            locateFile: (path: string) => {
              if (path.endsWith('.wasm')) {
                return new URL(
                  '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm',
                  import.meta.url,
                ).href;
              }
              return path;
            },
          });
      const gcs = new wasmMod.GcsSystem();
      this.wrapper = new planegcs.GcsWrapper(gcs, wasmMod);
      this.wrapper.debug_mode = planegcs.DebugMode.NoDebug;
      this.mod = planegcs;
    })();
    return this.initPromise;
  }

  isReady(): boolean {
    return this.wrapper !== null && this.mod !== null;
  }

  solve(input: SolverInput): SolveResult {
    const warm = buildWarmStart(input.entities, input.solved);
    if (!this.wrapper || !this.mod) {
      return {
        status: 'ok',
        dof: 0,
        solved: warm,
        conflicting: [],
        redundant: [],
      };
    }
    return this.runSolveRelaxed(input, warm, []);
  }

  private extractDragComponent(
    input: SolverInput,
    fullWarm: Record<string, number[]>,
    targets: DragTarget[],
  ): {
    empty: boolean;
    subsetted: boolean;
    solveInput: SolverInput;
    solveWarm: Record<string, number[]>;
  } {
    const adj = new Map<string, string[]>();
    const link = (a: string, b: string) => {
      if (a === b || !input.entities[a] || !input.entities[b]) return;
      let listA = adj.get(a);
      if (!listA) {
        listA = [];
        adj.set(a, listA);
      }
      listA.push(b);
      let listB = adj.get(b);
      if (!listB) {
        listB = [];
        adj.set(b, listB);
      }
      listB.push(a);
    };

    const entityList = Object.values(input.entities);
    for (const ent of entityList) {
      if (ent.kind === 'line') {
        link(ent.id, ent.p1);
        link(ent.id, ent.p2);
      } else if (ent.kind === 'circle') {
        link(ent.id, ent.center);
      } else if (ent.kind === 'arc') {
        link(ent.id, ent.center);
        link(ent.id, ent.p1);
        link(ent.id, ent.p2);
      } else if (ent.kind === 'spline') {
        for (const pid of ent.ptIds) link(ent.id, pid);
      } else if (ent.kind === 'point' && ent.ownerId) {
        link(ent.id, ent.ownerId);
      }
    }

    for (const con of Object.values(input.constraints)) {
      const valid = con.refs.filter((r) => Boolean(input.entities[r]));
      for (let i = 1; i < valid.length; i++) link(valid[0], valid[i]);
    }

    if (input.dimensions) {
      for (const dim of Object.values(input.dimensions)) {
        if (dim.driving === false || dim.offset) continue;
        const valid = dim.refs.filter((r) => Boolean(input.entities[r]));
        for (let i = 1; i < valid.length; i++) link(valid[0], valid[i]);
      }
    }

    const visited = new Set<string>();
    const queue: string[] = [];
    for (const t of targets) {
      if (input.entities[t.pointId] && !visited.has(t.pointId)) {
        visited.add(t.pointId);
        queue.push(t.pointId);
      }
    }
    while (queue.length > 0) {
      const cur = queue.pop()!;
      const neighbors = adj.get(cur);
      if (!neighbors) continue;
      for (const nxt of neighbors) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }

    if (visited.size === 0) {
      return { empty: true, subsetted: true, solveInput: input, solveWarm: fullWarm };
    }
    if (visited.size === entityList.length) {
      return { empty: false, subsetted: false, solveInput: input, solveWarm: fullWarm };
    }

    const compEntities: Record<string, SketchEntity> = {};
    const compWarm: Record<string, number[]> = {};
    for (const id of visited) {
      compEntities[id] = input.entities[id];
      if (fullWarm[id]) compWarm[id] = fullWarm[id];
    }

    const compConstraints: Record<string, SketchConstraint> = {};
    for (const [cid, con] of Object.entries(input.constraints)) {
      if (con.refs.some((r) => visited.has(r))) {
        compConstraints[cid] = con;
      }
    }

    let compDimensions: Record<string, SketchDimension> | undefined;
    if (input.dimensions) {
      compDimensions = {};
      for (const [did, dim] of Object.entries(input.dimensions)) {
        if (dim.driving !== false && !dim.offset && dim.refs.some((r) => visited.has(r))) {
          compDimensions[did] = dim;
        }
      }
    }

    return {
      empty: false,
      subsetted: true,
      solveInput: {
        ...input,
        entities: compEntities,
        constraints: compConstraints,
        dimensions: compDimensions,
        solved: compWarm,
      },
      solveWarm: compWarm,
    };
  }

  solveDrag(input: SolverInput, targets: DragTarget[]): SolveResult {
    const fullWarm = buildWarmStart(input.entities, input.solved);
    if (!this.wrapper || !this.mod || targets.length === 0) {
      return this.solve(input);
    }

    const locked = lockMidpointDrag(input, fullWarm, targets);
    const dragTargets = locked.targets;
    const { empty, subsetted, solveInput, solveWarm } = this.extractDragComponent(
      input,
      fullWarm,
      dragTargets,
    );
    if (empty) {
      return {
        status: 'ok',
        dof: 0,
        solved: fullWarm,
        conflicting: [],
        redundant: [],
      };
    }

    const tiers = this.buildDragPinTiers(solveInput, solveWarm, dragTargets, locked.pinnedHostPoints);

    // Check if the drag distance is large; if so, take intermediate sub-steps so
    // non-linear constraints (arcs, tangency, circles) track smoothly without flipping.
    let maxDist = 0;
    for (const t of dragTargets) {
      const cur = solveWarm[t.pointId];
      if (!cur) continue;
      const axes = t.lockAxes ?? 'xy';
      const d =
        axes === 'x'
          ? Math.abs(t.x - cur[0])
          : axes === 'y'
            ? Math.abs(t.y - cur[1])
            : Math.hypot(t.x - cur[0], t.y - cur[1]);
      if (d > maxDist) maxDist = d;
    }

    // Fixed-grid continuation (10 mm increments, e.g. 10 -> 20 -> 30 -> maxDist) guarantees that
    // nearby drag frames (like d=14 vs d=16 or d=36 vs d=38) follow the EXACT same intermediate
    // checkpoints instead of switching sub-step counts and jumping between solver branches.
    const STEP_MM = 10;
    const alphas: number[] = [];
    if (maxDist > STEP_MM) {
      const maxSteps = 8;
      const stride = Math.max(STEP_MM, maxDist / maxSteps);
      for (let dist = stride; dist < maxDist - 1e-4; dist += stride) {
        alphas.push(dist / maxDist);
      }
    }
    alphas.push(1);
    let currentWarm = solveWarm;
    let lastGoodResult: SolveResult = {
      status: 'ok',
      dof: 0,
      solved: solveWarm,
      conflicting: [],
      redundant: [],
    };

    for (const alpha of alphas) {
      const stepTargets: DragTarget[] = dragTargets.map((t) => {
        const isPt = solveInput.entities[t.pointId]?.kind === 'point';
        const start = isPt && solveWarm[t.pointId] ? solveWarm[t.pointId] : [t.x, t.y];
        const cur = isPt && currentWarm[t.pointId] ? currentWarm[t.pointId] : start;
        const axes = t.lockAxes ?? 'xy';
        return {
          pointId: t.pointId,
          x: axes === 'y' ? cur[0] : start[0] + (t.x - start[0]) * alpha,
          y: axes === 'x' ? cur[1] : start[1] + (t.y - start[1]) * alpha,
          ...(t.lockAxes ? { lockAxes: t.lockAxes } : {}),
        };
      });

      const stepRes = this.solveSingleDragStep(
        { ...solveInput, solved: currentWarm },
        currentWarm,
        stepTargets,
        tiers,
      );
      if (stepRes.status === 'ok' || stepRes.status === 'redundant') {
        currentWarm = stepRes.solved;
        lastGoodResult = stepRes;
      }
      // A step can fail at a singularity (rectangle side length hits zero while
      // flipping through itself). Skip it and keep going so a later step past
      // the collapse can recover the flipped shape, Fusion-style.
    }

    if (!subsetted) return lastGoodResult;
    return {
      ...lastGoodResult,
      solved: { ...fullWarm, ...lastGoodResult.solved },
    };
  }

  private buildDragPinTiers(
    input: SolverInput,
    warm: Record<string, number[]>,
    targets: DragTarget[],
    pinnedHostPoints: Set<string> = new Set(),
  ): Array<{ pinnedPoints: Set<string>; pinnedCircleRadii: Set<string> }> {
    const freePoints = new Set<string>();
    const allCircles: string[] = [];
    for (const ent of Object.values(input.entities)) {
      if (ent.kind === 'point' && !ent.fixed) {
        freePoints.add(ent.id);
      } else if (ent.kind === 'circle') {
        allCircles.push(ent.id);
      }
    }

    const resolvePt = (id: string): string | null => {
      if (id === ORIGIN_POINT_ID) return ORIGIN_POINT_ID;
      const ent = input.entities[id];
      if (!ent) return null;
      if (ent.kind === 'point') return ent.id;
      if (ent.kind === 'circle' || ent.kind === 'arc') return ent.center;
      return null;
    };

    const isLineLike = (id: string): boolean => {
      if (id === AXIS_U_ID || id === AXIS_V_ID) return true;
      return input.entities[id]?.kind === 'line';
    };

    const getCurvePoints = (id: string): string[] => {
      const ent = input.entities[id];
      if (!ent) return [];
      if (ent.kind === 'point') return [ent.id];
      if (ent.kind === 'line') return [ent.p1, ent.p2];
      if (ent.kind === 'circle') return [ent.center];
      if (ent.kind === 'arc') return [ent.center, ent.p1, ent.p2];
      if (ent.kind === 'spline') return ent.ptIds;
      return [];
    };

    const curveTouchesSet = (id: string, set: Set<string>): boolean =>
      getCurvePoints(id).some((p) => set.has(p));

    const extractMidpointPair = (con: SketchConstraint): [string, string] | null => {
      const refs = con.refs;
      if (refs.length < 2) return null;
      if (input.entities[refs[0]]?.kind === 'point' || refs[0] === ORIGIN_POINT_ID) {
        return [refs[0], refs[1]];
      }
      if (input.entities[refs[1]]?.kind === 'point' || refs[1] === ORIGIN_POINT_ID) {
        return [refs[1], refs[0]];
      }
      if (isLineLike(refs[0]) && isLineLike(refs[1])) {
        const l0 = input.entities[refs[0]];
        const l1 = input.entities[refs[1]];
        if (l0?.kind === 'line' && l1?.kind === 'line') {
          const b0 = warm[l1.p1] ?? [0, 0];
          const b1 = warm[l1.p2] ?? [0, 0];
          const midX = (b0[0] + b1[0]) / 2;
          const midY = (b0[1] + b1[1]) / 2;
          const a0 = warm[l0.p1] ?? [0, 0];
          const a1 = warm[l0.p2] ?? [0, 0];
          const d0 = Math.hypot(a0[0] - midX, a0[1] - midY);
          const d1 = Math.hypot(a1[0] - midX, a1[1] - midY);
          return [d0 <= d1 ? l0.p1 : l0.p2, refs[1]];
        }
      }
      return null;
    };

    const extractPointOnCurvePair = (con: SketchConstraint): [string, string] | null => {
      const refs = con.refs;
      if (refs.length < 2) return null;
      const ptId =
        input.entities[refs[0]]?.kind === 'point' || refs[0] === ORIGIN_POINT_ID
          ? refs[0]
          : input.entities[refs[1]]?.kind === 'point' || refs[1] === ORIGIN_POINT_ID
            ? refs[1]
            : resolvePt(refs[0]);
      const curveId = ptId === refs[0] ? refs[1] : refs[0];
      if (!ptId || !curveId) return null;
      return [ptId, curveId];
    };

    const propagateSymmetricConstraint = (con: SketchConstraint, set: Set<string>): boolean => {
      const refs = con.refs;
      if (con.kind !== 'symmetric' || refs.length < 3) return false;
      let added = false;
      const [a, b] = refs;
      const p1 = input.entities[a]?.kind === 'point' || a === ORIGIN_POINT_ID ? a : null;
      const p2 = input.entities[b]?.kind === 'point' || b === ORIGIN_POINT_ID ? b : null;
      if (p1 && p2) {
        if (set.has(p1) && freePoints.has(p2) && !set.has(p2)) {
          set.add(p2);
          added = true;
        }
        if (set.has(p2) && freePoints.has(p1) && !set.has(p1)) {
          set.add(p1);
          added = true;
        }
        return added;
      }
      const entA = input.entities[a];
      const entB = input.entities[b];
      if (entA?.kind === 'line' && entB?.kind === 'line') {
        const swap = con.sense?.swapEnds === true;
        const pairs: [string, string][] = [
          [entA.p1, swap ? entB.p2 : entB.p1],
          [entA.p2, swap ? entB.p1 : entB.p2],
        ];
        for (const [pa, pb] of pairs) {
          if (set.has(pa) && freePoints.has(pb) && !set.has(pb)) {
            set.add(pb);
            added = true;
          }
          if (set.has(pb) && freePoints.has(pa) && !set.has(pa)) {
            set.add(pa);
            added = true;
          }
        }
      } else if (
        (entA?.kind === 'circle' || entA?.kind === 'arc') &&
        (entB?.kind === 'circle' || entB?.kind === 'arc')
      ) {
        if (set.has(entA.center) && freePoints.has(entB.center) && !set.has(entB.center)) {
          set.add(entB.center);
          added = true;
        }
        if (set.has(entB.center) && freePoints.has(entA.center) && !set.has(entA.center)) {
          set.add(entA.center);
          added = true;
        }
      }
      return added;
    };

    const expandTightClosure = (set: Set<string>, includeSymmetric = true) => {
      let changed = true;
      while (changed) {
        changed = false;
        for (const con of Object.values(input.constraints)) {
          const refs = con.refs;
          if (con.kind === 'coincident' && refs.length >= 2) {
            const p1 = resolvePt(refs[0]);
            const p2 = resolvePt(refs[1]);
            if (p1 && p2 && p1 !== p2) {
              if (set.has(p1) && freePoints.has(p2) && !set.has(p2)) {
                set.add(p2);
                changed = true;
              }
              if (set.has(p2) && freePoints.has(p1) && !set.has(p1)) {
                set.add(p1);
                changed = true;
              }
            }
          } else if (con.kind === 'concentric' && refs.length >= 2) {
            const c1 = resolvePt(refs[0]);
            const c2 = resolvePt(refs[1]);
            if (c1 && c2 && c1 !== c2) {
              if (set.has(c1) && freePoints.has(c2) && !set.has(c2)) {
                set.add(c2);
                changed = true;
              }
              if (set.has(c2) && freePoints.has(c1) && !set.has(c1)) {
                set.add(c1);
                changed = true;
              }
            }
          } else if (includeSymmetric && con.kind === 'symmetric' && refs.length >= 3) {
            if (propagateSymmetricConstraint(con, set)) {
              changed = true;
            }
          }
        }
      }
    };

    const expandRidersAndAxisCopies = (set: Set<string>) => {
      let changed = true;
      while (changed) {
        changed = false;
        const sizeBeforeTight = set.size;
        expandTightClosure(set, false);
        if (set.size !== sizeBeforeTight) changed = true;

        for (const con of Object.values(input.constraints)) {
          if (con.kind === 'pointOnCurve') {
            const pair = extractPointOnCurvePair(con);
            if (pair && curveTouchesSet(pair[1], set) && freePoints.has(pair[0]) && !set.has(pair[0])) {
              set.add(pair[0]);
              changed = true;
            }
          } else if (con.kind === 'midpoint') {
            const pair = extractMidpointPair(con);
            if (pair && curveTouchesSet(pair[1], set) && freePoints.has(pair[0]) && !set.has(pair[0])) {
              set.add(pair[0]);
              changed = true;
            }
          } else if (con.kind === 'coincident' && con.refs.length >= 2) {
            const p1 = resolvePt(con.refs[0]);
            const p2 = resolvePt(con.refs[1]);
            if (!(p1 && p2)) {
              const ptId = p1 ?? p2;
              const curveId = p1 ? con.refs[1] : con.refs[0];
              if (ptId && curveId && curveTouchesSet(curveId, set) && freePoints.has(ptId) && !set.has(ptId)) {
                set.add(ptId);
                changed = true;
              }
            }
          } else if (con.kind === 'perpendicular' && con.refs.length >= 2) {
            const [a, b] = con.refs;
            const lineId = isLineLike(a) ? a : isLineLike(b) ? b : null;
            const otherId = lineId === a ? b : a;
            const other = lineId ? input.entities[otherId] : undefined;
            if (lineId && other?.kind === 'circle' && curveTouchesSet(lineId, set)) {
              if (freePoints.has(other.center) && !set.has(other.center)) {
                set.add(other.center);
                changed = true;
              }
            }
          } else if (con.kind === 'symmetric' && con.refs.length >= 3) {
            const [a, b, sym] = con.refs;
            if (curveTouchesSet(sym, set)) {
              const aPts = getCurvePoints(a).filter((p) => freePoints.has(p));
              const bPts = getCurvePoints(b).filter((p) => freePoints.has(p));
              const aActive = aPts.some((p) => set.has(p));
              const bActive = bPts.some((p) => set.has(p));
              if (aActive) {
                for (const p of bPts) {
                  if (!set.has(p)) {
                    set.add(p);
                    changed = true;
                  }
                }
              } else if (!bActive) {
                const toAdd = bPts.length > 0 ? bPts : aPts;
                for (const p of toAdd) {
                  if (!set.has(p)) {
                    set.add(p);
                    changed = true;
                  }
                }
              }
            } else if (propagateSymmetricConstraint(con, set)) {
              changed = true;
            }
          }
        }

        // The centered point often lies on a vertical or horizontal line. If the
        // other end of that line stays pinned, the centered point cannot follow
        // the host. Free the rest of each line that owns the midpoint point.
        for (const con of Object.values(input.constraints)) {
          if (con.kind !== 'midpoint') continue;
          const pair = extractMidpointPair(con);
          if (!pair || !set.has(pair[0])) continue;
          for (const ent of Object.values(input.entities)) {
            if (ent.kind !== 'line' && ent.kind !== 'arc') continue;
            const pts = getCurvePoints(ent.id);
            if (!pts.includes(pair[0])) continue;
            for (const p of pts) {
              if (freePoints.has(p) && !set.has(p)) {
                set.add(p);
                changed = true;
              }
            }
          }
        }
      }
    };

    const seedPoints = new Set<string>();
    const draggedCircles = new Set<string>();
    for (const t of targets) {
      const ent = input.entities[t.pointId];
      if (!ent) continue;
      if (ent.kind === 'point' && !ent.fixed) {
        seedPoints.add(ent.id);
      } else if (ent.kind === 'arc') {
        if (freePoints.has(ent.center)) {
          seedPoints.add(ent.center);
        }
      } else if (ent.kind === 'circle') {
        draggedCircles.add(ent.id);
      }
    }

    // Active circle radii: dragged circles + circles linked by equal / symmetric.
    const activeCircles = new Set<string>(draggedCircles);
    if (activeCircles.size > 0) {
      let cChanged = true;
      while (cChanged) {
        cChanged = false;
        for (const con of Object.values(input.constraints)) {
          if ((con.kind === 'equal' || con.kind === 'symmetric') && con.refs.length >= 2) {
            const [a, b] = con.refs;
            if (input.entities[a]?.kind === 'circle' && input.entities[b]?.kind === 'circle') {
              if (activeCircles.has(a) && !activeCircles.has(b)) {
                activeCircles.add(b);
                cChanged = true;
              }
              if (activeCircles.has(b) && !activeCircles.has(a)) {
                activeCircles.add(a);
                cChanged = true;
              }
            }
          }
        }
      }
    }

    const explicitRadiusDims = new Set<string>();
    if (input.dimensions) {
      for (const dim of Object.values(input.dimensions)) {
        if (dim.driving !== false && !dim.offset && (dim.kind === 'radius' || dim.kind === 'diameter') && dim.refs[0]) {
          explicitRadiusDims.add(dim.refs[0]);
        }
      }
    }

    const tightCircleRadiiPin = new Set<string>(
      allCircles.filter((id) => !activeCircles.has(id) && !explicitRadiusDims.has(id)),
    );

    // Tier A1: seed + coincident / concentric / direct symmetric partners.
    const activeA1 = new Set<string>(seedPoints);
    expandTightClosure(activeA1);

    // Tier A2: Tier A1 + riders (pointOnCurve/midpoint curve -> pt) & axis-driven symmetric copies.
    const activeA2 = new Set<string>(activeA1);
    expandRidersAndAxisCopies(activeA2);

    // Tier B1: 1-hop structural line/arc endpoints from Tier A1 + Tier A2 closure.
    const activeB1 = new Set<string>(activeA1);
    for (const ent of Object.values(input.entities)) {
      if (ent.kind !== 'line' && ent.kind !== 'arc') continue;
      const pts = getCurvePoints(ent.id);
      if (pts.some((p) => activeA1.has(p))) {
        for (const p of pts) {
          if (freePoints.has(p)) activeB1.add(p);
        }
      }
    }
    expandRidersAndAxisCopies(activeB1);

    // Tier B2: 1-hop constraint/dimension neighbors from Tier A1 (excluding symmetric a/b -> sym) + closure.
    const activeB2 = new Set<string>(activeB1);
    for (const con of Object.values(input.constraints)) {
      if (con.kind === 'fix' || con.kind === 'symmetric') continue;
      const conPts: string[] = [];
      for (const r of con.refs) {
        for (const p of getCurvePoints(r)) conPts.push(p);
      }
      if (conPts.some((p) => activeA1.has(p))) {
        for (const p of conPts) {
          if (freePoints.has(p)) activeB2.add(p);
        }
      }
    }
    if (input.dimensions) {
      for (const dim of Object.values(input.dimensions)) {
        if (dim.driving === false || dim.offset) continue;
        const dimPts: string[] = [];
        for (const r of dim.refs) {
          for (const p of getCurvePoints(r)) dimPts.push(p);
        }
        if (dimPts.some((p) => activeA1.has(p))) {
          for (const p of dimPts) {
            if (freePoints.has(p)) activeB2.add(p);
          }
        }
      }
    }
    expandRidersAndAxisCopies(activeB2);

    const makeTier = (active: Set<string>, pinRadii: Set<string>) => {
      const pinnedPoints = new Set<string>();
      for (const id of freePoints) {
        if (!active.has(id) || pinnedHostPoints.has(id)) pinnedPoints.add(id);
      }
      return { pinnedPoints, pinnedCircleRadii: pinRadii };
    };

    const tangentCircleRadiiPin = new Set<string>();
    for (const con of Object.values(input.constraints)) {
      if (con.kind !== 'tangent') continue;
      const conPts = con.refs.flatMap((r) => getCurvePoints(r));
      if (!conPts.some((p) => activeA1.has(p))) continue;
      for (const r of con.refs) {
        const ent = input.entities[r];
        if (ent?.kind === 'circle' && !ent.construction && tightCircleRadiiPin.has(r)) {
          tangentCircleRadiiPin.add(r);
        }
      }
    }

    const candidates = [
      makeTier(activeA1, tightCircleRadiiPin),
      makeTier(activeA2, tightCircleRadiiPin),
      makeTier(activeB1, tightCircleRadiiPin),
      ...(tangentCircleRadiiPin.size > 0 ? [makeTier(activeB2, tangentCircleRadiiPin)] : []),
      makeTier(activeB2, new Set<string>()),
    ];
    if (pinnedHostPoints.size === 0) {
      candidates.push({ pinnedPoints: new Set<string>(), pinnedCircleRadii: new Set<string>() });
    }

    const seen = new Set<string>();
    const tiers: Array<{ pinnedPoints: Set<string>; pinnedCircleRadii: Set<string> }> = [];
    for (const tier of candidates) {
      const sig = `${[...tier.pinnedPoints].sort().join(',')}|${[...tier.pinnedCircleRadii].sort().join(',')}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      tiers.push(tier);
    }
    return tiers;
  }

  private computeTargetError(
    input: SolverInput,
    solved: Record<string, number[]>,
    targets: DragTarget[],
  ): number {
    let err = 0;
    for (const t of targets) {
      const ent = input.entities[t.pointId];
      if (!ent) continue;
      if (ent.kind === 'point') {
        const pt = solved[ent.id];
        if (pt) {
          const axes = t.lockAxes ?? 'xy';
          if (axes === 'x') err += Math.abs(t.x - pt[0]);
          else if (axes === 'y') err += Math.abs(t.y - pt[1]);
          else err += Math.hypot(t.x - pt[0], t.y - pt[1]);
        }
      } else if (ent.kind === 'circle') {
        const c = solved[ent.center];
        const r = solved[ent.id]?.[2];
        if (c && r !== undefined) {
          const targetR = Math.max(1e-3, Math.hypot(t.x - c[0], t.y - c[1]));
          err += Math.abs(r - targetR);
        }
      } else if (ent.kind === 'arc') {
        const s = solved[ent.id];
        if (s && s.length >= 5) {
          const [cx, cy, r, startAng, endAng] = s;
          const radialErr = Math.abs(Math.hypot(t.x - cx, t.y - cy) - r);
          const sweep = endAng - startAng;
          const ang = Math.atan2(t.y - cy, t.x - cx);
          const tau = Math.PI * 2;
          let inSweep = false;
          if (sweep >= 0) {
            const d = ((ang - startAng) % tau + tau) % tau;
            inSweep = d <= sweep + 1e-3;
          } else {
            const d = ((startAng - ang) % tau + tau) % tau;
            inSweep = d <= -sweep + 1e-3;
          }
          if (inSweep) {
            err += radialErr;
          } else {
            const midX = cx + Math.cos(startAng + sweep * 0.5) * r;
            const midY = cy + Math.sin(startAng + sweep * 0.5) * r;
            err += Math.hypot(t.x - midX, t.y - midY);
          }
        }
      }
    }
    return err;
  }

  private maxPointDisplacement(
    input: SolverInput,
    before: Record<string, number[]>,
    after: Record<string, number[]>,
  ): number {
    let maxD = 0;
    for (const ent of Object.values(input.entities)) {
      if (ent.kind !== 'point') continue;
      const a = before[ent.id];
      const b = after[ent.id];
      if (!a || !b || a.length < 2 || b.length < 2) continue;
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (d > maxD) maxD = d;
    }
    return maxD;
  }

  private solveSingleDragStep(
    input: SolverInput,
    warm: Record<string, number[]>,
    targets: DragTarget[],
    tiers: Array<{ pinnedPoints: Set<string>; pinnedCircleRadii: Set<string> }>,
  ): SolveResult {
    const errWarm = this.computeTargetError(input, warm, targets);
    let stepTravel = 0;
    for (const t of targets) {
      const cur = warm[t.pointId];
      if (!cur || cur.length < 2) continue;
      const axes = t.lockAxes ?? 'xy';
      const d =
        axes === 'x'
          ? Math.abs(t.x - cur[0])
          : axes === 'y'
            ? Math.abs(t.y - cur[1])
            : Math.hypot(t.x - cur[0], t.y - cur[1]);
      stepTravel = Math.max(stepTravel, d);
    }
    const maxSaneMove = Math.max(60, stepTravel * 8);
    const acceptPinned = (res: SolveResult, isPinned: boolean): boolean => {
      if (res.status !== 'ok' && res.status !== 'redundant') return false;
      // Reject wild QR/null-space explosions (e.g. a vertex teleporting thousands of mm on a small drag).
      if (this.maxPointDisplacement(input, warm, res.solved) > maxSaneMove) return false;
      if (!isPinned) return true;
      if (errWarm <= 1e-3) return true;
      const errSolved = this.computeTargetError(input, res.solved, targets);
      return errSolved < errWarm - 1e-4;
    };

    let lastFail: SolveResult | null = null;
    let bestPartial: { res: SolveResult; err: number } | null = null;
    const reachTol = Math.max(1e-2, errWarm * 0.02);

    const consider = (res: SolveResult, isPinned: boolean): SolveResult | null => {
      if (!acceptPinned(res, isPinned)) return null;
      const err = this.computeTargetError(input, res.solved, targets);
      if (err <= reachTol) return res;
      if (!bestPartial || err < bestPartial.err - 1e-4) {
        bestPartial = { res, err };
      }
      return null;
    };

    for (const tier of tiers) {
      const isPinned = tier.pinnedPoints.size > 0 || tier.pinnedCircleRadii.size > 0;

      // Stage 1: Try holding the dragged points at their target coordinates.
      const stage1 = this.runSolveRelaxed(
        input,
        warm,
        targets,
        'both',
        undefined,
        tier.pinnedPoints,
        tier.pinnedCircleRadii,
      );
      const hit1 = consider(stage1, isPinned);
      if (hit1) return hit1;
      if (!lastFail || !isPinned) lastFail = stage1;

      // Stage 2: If fixing both X and Y of the dragged point(s) conflicted with existing sketch
      // constraints (e.g., dragging a point along a horizontal/vertical line or fixed-radius circle),
      // try dropping conflicting drag coordinates or testing X-only / Y-only.
      const dropSet = new Set(stage1.conflicting);
      const anyDragConflict = stage1.conflicting.some((id) => id.startsWith('__drag_'));
      if (anyDragConflict) {
        const filtered = this.runSolveRelaxed(
          input,
          warm,
          targets,
          'filtered',
          dropSet,
          tier.pinnedPoints,
          tier.pinnedCircleRadii,
        );
        const hit2 = consider(filtered, isPinned);
        if (hit2) return hit2;
      }

      // Stage 3: Displace the warm-start coordinates of the dragged points (and any points
      // coincident with them) toward the target and let DogLeg project minimum-norm onto the
      // constraint manifold without hard drag locks.
      const displacedWarm: Record<string, number[]> = { ...warm };
      const targetByPoint = new Map<string, [number, number]>();
      for (const t of targets) {
        const cur = warm[t.pointId];
        const axes = t.lockAxes ?? 'xy';
        const tx = axes === 'y' && cur ? cur[0] : t.x;
        const ty = axes === 'x' && cur ? cur[1] : t.y;
        targetByPoint.set(t.pointId, [tx, ty]);
      }
      let changed = true;
      while (changed) {
        changed = false;
        for (const con of Object.values(input.constraints)) {
          if (con.kind !== 'coincident' || con.refs.length < 2) continue;
          const [a, b] = con.refs;
          if (targetByPoint.has(a) && !targetByPoint.has(b) && a !== ORIGIN_POINT_ID && b !== ORIGIN_POINT_ID) {
            targetByPoint.set(b, targetByPoint.get(a)!);
            changed = true;
          } else if (targetByPoint.has(b) && !targetByPoint.has(a) && a !== ORIGIN_POINT_ID && b !== ORIGIN_POINT_ID) {
            targetByPoint.set(a, targetByPoint.get(b)!);
            changed = true;
          }
        }
      }
      for (const [ptId, coords] of targetByPoint) {
        const ent = input.entities[ptId];
        if (displacedWarm[ptId] && ent?.kind === 'point' && !ent.fixed) {
          displacedWarm[ptId] = [coords[0], coords[1]];
        } else if (displacedWarm[ptId] && ent?.kind === 'circle') {
          const c = displacedWarm[ent.center] ?? [0, 0];
          const r = Math.max(1e-3, Math.hypot(coords[0] - c[0], coords[1] - c[1]));
          displacedWarm[ptId] = [c[0], c[1], r];
        } else if (displacedWarm[ptId] && ent?.kind === 'arc') {
          const p1Ent = input.entities[ent.p1];
          const p2Ent = input.entities[ent.p2];
          const p1 = (displacedWarm[ent.p1] as [number, number] | undefined) ?? (p1Ent?.kind === 'point' ? [p1Ent.x, p1Ent.y] : null);
          const p2 = (displacedWarm[ent.p2] as [number, number] | undefined) ?? (p2Ent?.kind === 'point' ? [p2Ent.x, p2Ent.y] : null);
          const fit = p1 && p2 ? fitArcDragCircle(p1, p2, coords) : null;
          if (p1 && p2 && fit) {
            const [cx, cy] = fit.center;
            const startAng = wrap2Pi(Math.atan2(p1[1] - cy, p1[0] - cx));
            const endAngRaw = wrap2Pi(Math.atan2(p2[1] - cy, p2[0] - cx));
            let ccwSweep = endAngRaw - startAng;
            if (ccwSweep < 0) ccwSweep += Math.PI * 2;
            const endAng = fit.ccw ? startAng + ccwSweep : startAng - (Math.PI * 2 - ccwSweep);
            displacedWarm[ent.center] = [cx, cy];
            displacedWarm[ptId] = [cx, cy, fit.radius, startAng, endAng, fit.ccw ? 1 : -1];
          }
        }
      }
      const stage3 = this.runSolveRelaxed(
        input,
        displacedWarm,
        [],
        'none',
        undefined,
        tier.pinnedPoints,
        tier.pinnedCircleRadii,
      );
      const hit3 = consider(stage3, isPinned);
      if (hit3) return hit3;
    }

    if (bestPartial) return (bestPartial as { res: SolveResult; err: number }).res;

    return {
      status: 'conflict',
      dof: lastFail?.dof ?? 0,
      solved: warm,
      conflicting: (lastFail?.conflicting ?? []).filter((id) => !id.startsWith('__drag_') && !id.startsWith('__pin_')),
      redundant: (lastFail?.redundant ?? []).filter((id) => !id.startsWith('__drag_') && !id.startsWith('__pin_')),
    };
  }

  private runSolveRelaxed(
    input: SolverInput,
    warm: Record<string, number[]>,
    dragTargets: DragTarget[],
    dragMode: 'both' | 'filtered' | 'none' = 'both',
    skipDragIds?: Set<string>,
    pinnedPoints?: Set<string>,
    pinnedCircleRadii?: Set<string>,
  ): SolveResult {
    const full = this.runSolve(
      input,
      warm,
      dragTargets,
      dragMode,
      skipDragIds,
      pinnedPoints,
      pinnedCircleRadii,
      'full',
    );
    if (full.status === 'ok' || full.status === 'redundant') return full;
    if (!sketchHasOffLineMidpoint(input, warm)) return full;
    const centered = this.runSolve(
      input,
      warm,
      dragTargets,
      dragMode,
      skipDragIds,
      pinnedPoints,
      pinnedCircleRadii,
      'bisector',
    );
    if (centered.status === 'ok' || centered.status === 'redundant') return centered;
    return full;
  }

  private runSolve(
    input: SolverInput,
    warm: Record<string, number[]>,
    dragTargets: DragTarget[],
    dragMode: 'both' | 'filtered' | 'none' = 'both',
    skipDragIds?: Set<string>,
    pinnedPoints?: Set<string>,
    pinnedCircleRadii?: Set<string>,
    midpointMode: 'full' | 'bisector' = 'full',
  ): SolveResult {
    this.midpointMode = midpointMode;
    const w = this.wrapper!;
    const mod = this.mod!;
    const evalLen = input.evalLengthMm ?? defaultEvalLengthMm;
    const evalAng = input.evalAngleRad ?? defaultEvalAngleRad;

    w.clear_data();
    w.set_max_iterations(120);
    w.set_convergence_threshold(1e-10);

    // Map internal sub-constraint IDs back to the user-facing constraint/dimension ID.
    const ownerConstraintId = new Map<string, string>();
    const registerSubId = (subId: string, parentId: string) => {
      ownerConstraintId.set(subId, parentId);
      return subId;
    };

    // 1. Push built-in datum origin and axes (always fixed).
    w.push_primitive({ id: ORIGIN_POINT_ID, type: 'point', x: 0, y: 0, fixed: true });
    w.push_primitive({ id: PT_AXIS_U, type: 'point', x: 1, y: 0, fixed: true });
    w.push_primitive({ id: PT_AXIS_V, type: 'point', x: 0, y: 1, fixed: true });
    w.push_primitive({ id: AXIS_U_ID, type: 'line', p1_id: ORIGIN_POINT_ID, p2_id: PT_AXIS_U });
    w.push_primitive({ id: AXIS_V_ID, type: 'line', p1_id: ORIGIN_POINT_ID, p2_id: PT_AXIS_V });

    const dragMap = new Map<string, DragTarget>();
    for (const dt of dragTargets) dragMap.set(dt.pointId, dt);

    // Pre-compute circumcircle center & orientation warm-start when dragging an arc curve so DogLeg starts with 0 residual
    // and flips orientation cleanly when dragged across the chord.
    const arcCenterOverrides = new Map<string, [number, number]>();
    const arcCcwOverrides = new Map<string, boolean>();
    for (const dt of dragTargets) {
      const dragEnt = input.entities[dt.pointId];
      if (dragEnt?.kind !== 'arc') continue;
      const p1Ent = input.entities[dragEnt.p1];
      const p2Ent = input.entities[dragEnt.p2];
      const p1 = (warm[dragEnt.p1] as [number, number] | undefined) ?? (p1Ent?.kind === 'point' ? [p1Ent.x, p1Ent.y] : null);
      const p2 = (warm[dragEnt.p2] as [number, number] | undefined) ?? (p2Ent?.kind === 'point' ? [p2Ent.x, p2Ent.y] : null);
      if (!p1 || !p2) continue;
      const fit = fitArcDragCircle(p1, p2, [dt.x, dt.y]);
      if (fit) {
        arcCenterOverrides.set(dragEnt.center, fit.center);
        arcCcwOverrides.set(dragEnt.id, fit.ccw);
      }
    }

    // Build the set of entities actually involved in constraints or driving dimensions.
    // Unconstrained pattern copies never move during full-sketch solve and would otherwise bloat
    // PlaneGCS's dense Jacobian matrix into OOM crashes on large patterned sketches.
    // (solveDrag already subsets via extractDragComponent, so skip pruning when dragging.)
    const activeEntities = new Set<string>();
    let skippedDof = 0;
    if (dragTargets.length > 0) {
      for (const id of Object.keys(input.entities)) activeEntities.add(id);
    } else {
      const markEntity = (id: string) => {
        if (!id || activeEntities.has(id)) return;
        const ent = input.entities[id];
        if (!ent) return;
        activeEntities.add(id);
        if (ent.kind === 'line') {
          activeEntities.add(ent.p1);
          activeEntities.add(ent.p2);
        } else if (ent.kind === 'circle') {
          activeEntities.add(ent.center);
        } else if (ent.kind === 'arc') {
          activeEntities.add(ent.center);
          activeEntities.add(ent.p1);
          activeEntities.add(ent.p2);
        } else if (ent.kind === 'spline') {
          for (const pid of ent.ptIds) activeEntities.add(pid);
        }
      };
      for (const con of Object.values(input.constraints)) {
        for (const ref of con.refs) markEntity(ref);
      }
      for (const dim of Object.values(input.dimensions ?? {})) {
        if (dim.driving === false) continue;
        for (const ref of dim.refs) markEntity(ref);
      }
      if (pinnedCircleRadii) {
        for (const cid of pinnedCircleRadii) markEntity(cid);
      }
      // Include any curve that shares a point with an active entity so arc_rules stay exact.
      let grew = true;
      while (grew) {
        grew = false;
        for (const ent of Object.values(input.entities)) {
          if (activeEntities.has(ent.id)) continue;
          if (
            (ent.kind === 'line' && (activeEntities.has(ent.p1) || activeEntities.has(ent.p2))) ||
            (ent.kind === 'circle' && activeEntities.has(ent.center)) ||
            (ent.kind === 'arc' &&
              (activeEntities.has(ent.center) || activeEntities.has(ent.p1) || activeEntities.has(ent.p2))) ||
            (ent.kind === 'spline' && ent.ptIds.some((pid) => activeEntities.has(pid)))
          ) {
            markEntity(ent.id);
            grew = true;
          }
        }
      }

      for (const ent of Object.values(input.entities)) {
        if (activeEntities.has(ent.id)) continue;
        if (ent.kind === 'point') {
          if (ent.fixed !== true && !(pinnedPoints?.has(ent.id) ?? false)) skippedDof += 2;
        } else if (ent.kind === 'circle') {
          skippedDof += 1;
        } else if (ent.kind === 'arc') {
          skippedDof -= 1;
        }
      }

      if (activeEntities.size === 0) {
        return {
          status: 'ok',
          dof: Math.max(0, skippedDof),
          solved: warm,
          conflicting: [],
          redundant: [],
        };
      }
    }

    // PlaneGCS WASM has a fixed linear heap and aborts with OOM on dense matrix solves.
    // Unconstrained pattern copies were pruned above, so guard only the matrix that is
    // actually built: a dense imported sketch still bails out cleanly, while a large sketch
    // with a small constrained set keeps solving its constrained geometry.
    const activeEntityCount = activeEntities.size;
    const constraintCount = Object.keys(input.constraints).length;
    if (activeEntityCount > 450 || constraintCount > 250) {
      return {
        status: 'ok',
        dof: -1,
        solved: warm,
        conflicting: [],
        redundant: [],
      };
    }

    // 2. Push active point entities first.
    const pointCoords = new Map<string, [number, number]>();
    pointCoords.set(ORIGIN_POINT_ID, [0, 0]);
    pointCoords.set(PT_AXIS_U, [1, 0]);
    pointCoords.set(PT_AXIS_V, [0, 1]);

    for (const ent of Object.values(input.entities)) {
      if (ent.kind !== 'point' || !activeEntities.has(ent.id)) continue;
      const dragged = dragMap.get(ent.id);
      const override = arcCenterOverrides.get(ent.id);
      const coords = dragged
        ? ([dragged.x, dragged.y] as [number, number])
        : override
          ? override
          : ((warm[ent.id] as [number, number] | undefined) ?? [ent.x, ent.y]);
      pointCoords.set(ent.id, [coords[0], coords[1]]);
      const isFixed =
        ent.fixed === true ||
        (!dragMap.has(ent.id) && !arcCenterOverrides.has(ent.id) && (pinnedPoints?.has(ent.id) ?? false));
      w.push_primitive({
        id: ent.id,
        type: 'point',
        x: coords[0],
        y: coords[1],
        fixed: isFixed,
      });
    }

    // 3. Push active lines, circles, and arcs.
    const arcOrientation = new Map<string, boolean>(); // arcId -> ccw
    for (const ent of Object.values(input.entities)) {
      if (!activeEntities.has(ent.id)) continue;
      if (ent.kind === 'line') {
        if (!pointCoords.has(ent.p1) || !pointCoords.has(ent.p2)) continue;
        w.push_primitive({
          id: ent.id,
          type: 'line',
          p1_id: ent.p1,
          p2_id: ent.p2,
        });
      } else if (ent.kind === 'circle') {
        if (!pointCoords.has(ent.center)) continue;
        const r = warm[ent.id]?.[2] ?? ent.radius;
        w.push_primitive({
          id: ent.id,
          type: 'circle',
          c_id: ent.center,
          radius: Math.max(1e-4, r),
        });
      } else if (ent.kind === 'arc') {
        if (!pointCoords.has(ent.center) || !pointCoords.has(ent.p1) || !pointCoords.has(ent.p2)) {
          continue;
        }
        const c = pointCoords.get(ent.center)!;
        const p1 = pointCoords.get(ent.p1)!;
        const p2 = pointCoords.get(ent.p2)!;
        const warmArc = warm[ent.id];
        const ccw = arcCcwOverrides.get(ent.id) ?? (warmArc && warmArc.length >= 6 ? warmArc[5] >= 0 : ent.ccw);
        arcOrientation.set(ent.id, ccw);

        const r = Math.max(1e-4, Math.hypot(p1[0] - c[0], p1[1] - c[1]));
        const startId = ccw ? ent.p1 : ent.p2;
        const endId = ccw ? ent.p2 : ent.p1;
        const startPt = ccw ? p1 : p2;
        const endPt = ccw ? p2 : p1;
        const startAngle = Math.atan2(startPt[1] - c[1], startPt[0] - c[0]);
        let endAngle = Math.atan2(endPt[1] - c[1], endPt[0] - c[0]);
        if (endAngle <= startAngle) endAngle += Math.PI * 2;

        w.push_primitive({
          id: ent.id,
          type: 'arc',
          c_id: ent.center,
          start_id: startId,
          end_id: endId,
          start_angle: startAngle,
          end_angle: endAngle,
          radius: r,
        });
        w.push_primitive({
          id: `${ent.id}__arc_rules`,
          type: 'arc_rules',
          a_id: ent.id,
        });
      }
    }

    const resolvePoint = (id: string): string | null => {
      if (id === ORIGIN_POINT_ID || pointCoords.has(id)) return id;
      const ent = input.entities[id];
      if (!ent) return null;
      if (ent.kind === 'point') return ent.id;
      if (ent.kind === 'circle' || ent.kind === 'arc') return ent.center;
      return null;
    };

    const isLineLike = (id: string): boolean => {
      if (id === AXIS_U_ID || id === AXIS_V_ID) return true;
      return input.entities[id]?.kind === 'line';
    };

    const getLineEndpoints = (id: string): [string, string] | null => {
      if (id === AXIS_U_ID) return [ORIGIN_POINT_ID, PT_AXIS_U];
      if (id === AXIS_V_ID) return [ORIGIN_POINT_ID, PT_AXIS_V];
      const ent = input.entities[id];
      if (ent?.kind === 'line') return [ent.p1, ent.p2];
      return null;
    };

    // 4. Push Geometric Constraints.
    const allConstraints = Object.values(input.constraints);
    const coincidentParent = new Map<string, string>();
    const findCoincidentRoot = (id: string): string => {
      let cur = id;
      while (coincidentParent.has(cur) && coincidentParent.get(cur) !== cur) {
        cur = coincidentParent.get(cur)!;
      }
      let p = id;
      while (p !== cur) {
        const next = coincidentParent.get(p) ?? cur;
        coincidentParent.set(p, cur);
        p = next;
      }
      return cur;
    };
    const unionCoincident = (a: string, b: string) => {
      const ra = findCoincidentRoot(a);
      const rb = findCoincidentRoot(b);
      if (ra !== rb) coincidentParent.set(rb, ra);
    };
    for (const con of allConstraints) {
      if (con.kind !== 'coincident' || con.refs.length < 2) continue;
      const p1 = resolvePoint(con.refs[0]);
      const p2 = resolvePoint(con.refs[1]);
      if (p1 && p2 && p1 !== p2) unionCoincident(p1, p2);
    }
    const impliedPointOnCurveKeys = new Set<string>();
    for (const con of allConstraints) {
      if (con.kind !== 'midpoint' && (con.kind !== 'pointOnCurve' || con.inferred)) continue;
      if (con.refs.length < 2) continue;
      const pt =
        input.entities[con.refs[0]]?.kind === 'point' || con.refs[0] === ORIGIN_POINT_ID
          ? con.refs[0]
          : input.entities[con.refs[1]]?.kind === 'point' || con.refs[1] === ORIGIN_POINT_ID
            ? con.refs[1]
            : null;
      const curve = pt === con.refs[0] ? con.refs[1] : con.refs[0];
      if (pt && curve) impliedPointOnCurveKeys.add(`${findCoincidentRoot(pt)}::${curve}`);
    }

    const shouldSkipPointOnCurve = (ptId: string, curveId: string, inferred?: boolean): boolean => {
      if (isLineLike(curveId)) {
        const ends = getLineEndpoints(curveId);
        if (ends && (ptId === ends[0] || ptId === ends[1])) return true;
        if (inferred) {
          const root = findCoincidentRoot(ptId);
          if (ends && (findCoincidentRoot(ends[0]) === root || findCoincidentRoot(ends[1]) === root)) {
            return true;
          }
          if (
            (curveId === AXIS_U_ID || curveId === AXIS_V_ID) &&
            findCoincidentRoot(ORIGIN_POINT_ID) === root
          ) {
            return true;
          }
        }
      } else {
        const curve = input.entities[curveId];
        if (curve?.kind === 'arc') {
          if (ptId === curve.p1 || ptId === curve.p2) return true;
          if (inferred) {
            const root = findCoincidentRoot(ptId);
            if (findCoincidentRoot(curve.p1) === root || findCoincidentRoot(curve.p2) === root) {
              return true;
            }
          }
        }
      }
      if (inferred) {
        const key = `${findCoincidentRoot(ptId)}::${curveId}`;
        if (impliedPointOnCurveKeys.has(key)) return true;
        impliedPointOnCurveKeys.add(key);
      }
      return false;
    };

    for (const con of allConstraints) {
      try {
        this.pushGeometricConstraint(
          w,
          con,
          allConstraints,
          input.entities,
          pointCoords,
          warm,
          resolvePoint,
          isLineLike,
          getLineEndpoints,
          registerSubId,
          shouldSkipPointOnCurve,
        );
      } catch {
        // Ignore malformed constraint refs so one bad constraint never crashes the sketch.
      }
    }

    // 5. Push Dimensions (driving and reference).
    if (input.dimensions) {
      for (const dim of Object.values(input.dimensions)) {
        try {
          this.pushDimensionConstraint(
            w,
            dim,
            input.entities,
            input.dimensions,
            warm,
            pointCoords,
            evalLen,
            evalAng,
            resolvePoint,
            isLineLike,
            getLineEndpoints,
            registerSubId,
          );
        } catch {
          // Ignore malformed expression or ref so sketch stays interactive.
        }
      }
    }

    // 5b. Pin non-active circle radii during tight drag tiers so unrelated circles do not resize.
    if (pinnedCircleRadii && pinnedCircleRadii.size > 0) {
      for (const cid of pinnedCircleRadii) {
        const cEnt = input.entities[cid];
        if (cEnt?.kind !== 'circle') continue;
        const r = Math.max(1e-4, warm[cid]?.[2] ?? cEnt.radius);
        const pinId = `__pin_r_${cid}`;
        ownerConstraintId.set(pinId, pinId);
        w.push_primitive({
          id: pinId,
          type: 'circle_radius',
          c_id: cid,
          radius: r,
          driving: true,
        });
      }
    }

    // 6. Push Drag Target Constraints (if dragging).
    if (dragMode !== 'none' && dragTargets.length > 0) {
      for (const dt of dragTargets) {
        const dragEnt = input.entities[dt.pointId];
        if (dragEnt?.kind === 'circle') {
          const c = pointCoords.get(dragEnt.center) ?? [0, 0];
          const r = Math.max(1e-3, Math.hypot(dt.x - c[0], dt.y - c[1]));
          const drId = `__drag_r_${dt.pointId}`;
          if (dragMode !== 'filtered' || !skipDragIds?.has(drId)) {
            ownerConstraintId.set(drId, drId);
            w.push_primitive({
              id: drId,
              type: 'circle_radius',
              c_id: dt.pointId,
              radius: r,
              driving: true,
            });
          }
          continue;
        }
        if (dragEnt?.kind === 'arc') {
          const c = pointCoords.get(dragEnt.center) ?? [0, 0];
          const p1 = pointCoords.get(dragEnt.p1);
          const p2 = pointCoords.get(dragEnt.p2);
          const chordDx = p1 && p2 ? p2[0] - p1[0] : 0;
          const chordDy = p1 && p2 ? p2[1] - p1[1] : 0;
          const chord = Math.hypot(chordDx, chordDy);

          if (p1 && p2 && chord > 1e-4) {
            const nx = -chordDy / chord;
            const ny = chordDx / chord;
            let x3 = dt.x;
            let y3 = dt.y;
            const signedH = (x3 - p1[0]) * nx + (y3 - p1[1]) * ny;
            const minH = Math.max(0.25, chord * 0.01);
            if (Math.abs(signedH) < minH) {
              const sign = signedH >= 0 ? 1 : -1;
              x3 = (p1[0] + p2[0]) * 0.5 + nx * minH * sign;
              y3 = (p1[1] + p2[1]) * 0.5 + ny * minH * sign;
            }
            const [x1, y1] = p1;
            const [x2, y2] = p2;
            const denom = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
            if (Math.abs(denom) > 1e-6) {
              const s1 = x1 * x1 + y1 * y1;
              const s2 = x2 * x2 + y2 * y2;
              const s3 = x3 * x3 + y3 * y3;
              const cx = (s1 * (y2 - y3) + s2 * (y3 - y1) + s3 * (y1 - y2)) / denom;
              const cy = (s1 * (x3 - x2) + s2 * (x1 - x3) + s3 * (x2 - x1)) / denom;
              // Perpendicular bisector direction is (-chordDy, chordDx); pin the dominant axis of center (1 DOF).
              if (Math.abs(chordDy) >= Math.abs(chordDx)) {
                const cxId = `__drag_arc_cx_${dragEnt.center}`;
                if (dragMode !== 'filtered' || !skipDragIds?.has(cxId)) {
                  ownerConstraintId.set(cxId, cxId);
                  w.push_primitive({
                    id: cxId,
                    type: 'coordinate_x',
                    p_id: dragEnt.center,
                    x: cx,
                    driving: true,
                  });
                }
              } else {
                const cyId = `__drag_arc_cy_${dragEnt.center}`;
                if (dragMode !== 'filtered' || !skipDragIds?.has(cyId)) {
                  ownerConstraintId.set(cyId, cyId);
                  w.push_primitive({
                    id: cyId,
                    type: 'coordinate_y',
                    p_id: dragEnt.center,
                    y: cy,
                    driving: true,
                  });
                }
              }
            }
          } else {
            const r = Math.max(1e-3, Math.hypot(dt.x - c[0], dt.y - c[1]));
            const drId = `__drag_r_${dt.pointId}`;
            if (dragMode !== 'filtered' || !skipDragIds?.has(drId)) {
              ownerConstraintId.set(drId, drId);
              w.push_primitive({
                id: drId,
                type: 'arc_radius',
                a_id: dt.pointId,
                radius: r,
                driving: true,
              });
            }
          }

          for (const endPtId of [dragEnt.p1, dragEnt.p2]) {
            const endEnt = input.entities[endPtId];
            if (!endEnt || (endEnt.kind === 'point' && (endEnt.fixed || pinnedPoints?.has(endPtId)))) continue;
            const ep = pointCoords.get(endPtId);
            if (!ep) continue;
            const pxId = `__drag_arc_px_${endPtId}`;
            if (dragMode !== 'filtered' || !skipDragIds?.has(pxId)) {
              ownerConstraintId.set(pxId, pxId);
              w.push_primitive({
                id: pxId,
                type: 'coordinate_x',
                p_id: endPtId,
                x: ep[0],
                driving: true,
              });
            }
            const pyId = `__drag_arc_py_${endPtId}`;
            if (dragMode !== 'filtered' || !skipDragIds?.has(pyId)) {
              ownerConstraintId.set(pyId, pyId);
              w.push_primitive({
                id: pyId,
                type: 'coordinate_y',
                p_id: endPtId,
                y: ep[1],
                driving: true,
              });
            }
          }
          continue;
        }
        if (!pointCoords.has(dt.pointId)) continue;
        const axes = dt.lockAxes ?? 'xy';
        const dxId = `__drag_x_${dt.pointId}`;
        const dyId = `__drag_y_${dt.pointId}`;
        if (axes !== 'y' && (dragMode !== 'filtered' || !skipDragIds?.has(dxId))) {
          ownerConstraintId.set(dxId, dxId);
          w.push_primitive({
            id: dxId,
            type: 'coordinate_x',
            p_id: dt.pointId,
            x: dt.x,
            driving: true,
          });
        }
        if (axes !== 'x' && (dragMode !== 'filtered' || !skipDragIds?.has(dyId))) {
          ownerConstraintId.set(dyId, dyId);
          w.push_primitive({
            id: dyId,
            type: 'coordinate_y',
            p_id: dt.pointId,
            y: dt.y,
            driving: true,
          });
        }
      }
    }

    // 7. Solve with LevenbergMarquardt first during interactive drags (Tikhonov damping keeps
    // free DOFs rock-solid with minimum motion from warm start instead of DogLeg QR null-space jumps),
    // falling back to DogLeg if needed. For non-drag solves, keep DogLeg first with LM fallback.
    const preferLm = dragMode !== 'none' || pinnedPoints !== undefined;
    const primaryAlgo = preferLm ? mod.Algorithm.LevenbergMarquardt : mod.Algorithm.DogLeg;
    const fallbackAlgo = preferLm ? mod.Algorithm.DogLeg : mod.Algorithm.LevenbergMarquardt;
    let rawStatus: ReturnType<typeof w.solve>;
    try {
      rawStatus = w.solve(primaryAlgo);
      if (rawStatus !== mod.SolveStatus.Success && rawStatus !== mod.SolveStatus.Converged) {
        const fbStatus = w.solve(fallbackAlgo);
        if (fbStatus === mod.SolveStatus.Success || fbStatus === mod.SolveStatus.Converged) {
          rawStatus = fbStatus;
        }
      }
    } catch {
      // Never let a PlaneGCS WASM abort (e.g. OOM) crash the React UI or Web Worker.
      return {
        status: 'failed',
        dof: -1,
        solved: warm,
        conflicting: [],
        redundant: [],
      };
    }

    const dof = w.gcs.dof();
    const rawConflicting = w.get_gcs_conflicting_constraints();
    const rawRedundant = w.get_gcs_redundant_constraints();

    const mapIds = (ids: string[]) => {
      const unique = new Set<string>();
      for (const rawId of ids) {
        const mapped = ownerConstraintId.get(rawId) ?? rawId;
        if (mapped.endsWith('__arc_rules')) continue;
        unique.add(mapped);
      }
      return [...unique];
    };

    const conflicting = mapIds(rawConflicting);
    const redundant = mapIds(rawRedundant).filter((id) => !id.startsWith('__pin_'));
    const hasConflict = conflicting.length > 0;
    const solvedOk =
      (rawStatus === mod.SolveStatus.Success || rawStatus === mod.SolveStatus.Converged) &&
      !hasConflict;

    const totalDof = Math.max(0, dof + skippedDof);

    if (!solvedOk) {
      // Failed solve safety: keep warm-start coordinates intact!
      return {
        status: hasConflict ? 'conflict' : 'failed',
        dof: totalDof,
        solved: warm,
        conflicting,
        redundant,
      };
    }

    // 8. Pull solved coordinates and verify no NaN/Infinity values exist.
    w.apply_solution();
    const nextSolved: Record<string, number[]> = {};
    let validNumbers = true;

    for (const [id, ent] of Object.entries(input.entities)) {
      if (ent.kind === 'point') {
        if (!activeEntities.has(id)) {
          const wp = warm[id];
          nextSolved[id] = wp && wp.length >= 2 ? [wp[0], wp[1]] : [ent.x, ent.y];
          continue;
        }
        const pt = w.sketch_index.get_sketch_point(id);
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
          validNumbers = false;
          break;
        }
        nextSolved[id] = [pt.x, pt.y];
      }
    }

    if (!validNumbers) {
      return {
        status: 'failed',
        dof: totalDof,
        solved: warm,
        conflicting,
        redundant,
      };
    }

    for (const [id, ent] of Object.entries(input.entities)) {
      if (ent.kind === 'line') {
        const p1 = nextSolved[ent.p1] ?? warm[ent.p1] ?? [0, 0];
        const p2 = nextSolved[ent.p2] ?? warm[ent.p2] ?? [0, 0];
        if (activeEntities.has(id)) {
          const wp1 = warm[ent.p1] ?? [0, 0];
          const wp2 = warm[ent.p2] ?? [0, 0];
          const warmLen = Math.hypot(wp2[0] - wp1[0], wp2[1] - wp1[1]);
          const solvedLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          if (warmLen > 1e-3 && solvedLen < 1e-4) {
            return {
              status: 'conflict',
              dof: totalDof,
              solved: warm,
              conflicting,
              redundant,
            };
          }
        }
        nextSolved[id] = [p1[0], p1[1], p2[0], p2[1]];
      } else if (ent.kind === 'circle') {
        if (!activeEntities.has(id)) {
          const c = nextSolved[ent.center] ?? warm[ent.center] ?? [0, 0];
          const r = warm[id]?.[2] ?? ent.radius;
          nextSolved[id] = [c[0], c[1], r];
          continue;
        }
        const prim = w.sketch_index.get_primitive(id) as { radius?: number } | undefined;
        const c = nextSolved[ent.center] ?? warm[ent.center] ?? [0, 0];
        const r = prim?.radius != null && Number.isFinite(prim.radius) && prim.radius > 1e-5
          ? prim.radius
          : warm[id]?.[2] ?? ent.radius;
        nextSolved[id] = [c[0], c[1], r];
      } else if (ent.kind === 'arc') {
        if (!activeEntities.has(id)) {
          if (warm[id] && warm[id].length >= 6) {
            nextSolved[id] = warm[id].slice();
            continue;
          }
        }
        const prim = activeEntities.has(id)
          ? (w.sketch_index.get_primitive(id) as
              | { radius?: number; start_angle?: number; end_angle?: number }
              | undefined)
          : undefined;
        const c = nextSolved[ent.center] ?? warm[ent.center] ?? [0, 0];
        const p1 = nextSolved[ent.p1] ?? warm[ent.p1] ?? [0, 0];
        const p2 = nextSolved[ent.p2] ?? warm[ent.p2] ?? [0, 0];
        const ccw = arcOrientation.get(id) ?? ent.ccw;
        const r =
          prim?.radius != null && Number.isFinite(prim.radius) && prim.radius > 1e-5
            ? prim.radius
            : Math.max(1e-4, Math.hypot(p1[0] - c[0], p1[1] - c[1]));
        const startAng = wrap2Pi(Math.atan2(p1[1] - c[1], p1[0] - c[0]));
        const endAngRaw = wrap2Pi(Math.atan2(p2[1] - c[1], p2[0] - c[0]));
        let ccwSweep = endAngRaw - startAng;
        if (ccwSweep < 0) ccwSweep += Math.PI * 2;
        const endAng = ccw ? startAng + ccwSweep : startAng - (Math.PI * 2 - ccwSweep);
        nextSolved[id] = [c[0], c[1], r, startAng, endAng, ccw ? 1 : -1];
      } else if (ent.kind === 'spline') {
        nextSolved[id] = ent.ptIds.flatMap((pid) => nextSolved[pid] ?? warm[pid] ?? [0, 0]);
      }
    }

    return {
      status: redundant.length > 0 ? 'redundant' : 'ok',
      dof: totalDof,
      solved: nextSolved,
      conflicting: [],
      redundant,
    };
  }

  private pushGeometricConstraint(
    w: GcsWrapperInstance,
    con: SketchConstraint,
    allConstraints: SketchConstraint[],
    entities: Record<string, SketchEntity>,
    pointCoords: Map<string, [number, number]>,
    warm: Record<string, number[]>,
    resolvePoint: (id: string) => string | null,
    isLineLike: (id: string) => boolean,
    getLineEndpoints: (id: string) => [string, string] | null,
    registerSubId: (subId: string, parentId: string) => string,
    shouldSkipPointOnCurve: (ptId: string, curveId: string, inferred?: boolean) => boolean,
  ): void {
    const refs = con.refs;
    switch (con.kind) {
      case 'coincident': {
        if (refs.length < 2) return;
        const p1 = resolvePoint(refs[0]);
        const p2 = resolvePoint(refs[1]);
        if (p1 && p2 && p1 !== p2) {
          w.push_primitive({
            id: registerSubId(con.id, con.id),
            type: 'p2p_coincident',
            p1_id: p1,
            p2_id: p2,
          });
          return;
        }
        // Fallback: if one is a point and one is a curve, treat as pointOnCurve.
        const ptId = p1 ?? p2;
        const curveId = p1 ? refs[1] : refs[0];
        if (ptId && curveId && !shouldSkipPointOnCurve(ptId, curveId, con.inferred)) {
          this.pushPointOnCurve(w, con.id, ptId, curveId, entities, isLineLike, registerSubId);
        }
        return;
      }

      case 'midpoint': {
        if (refs.length < 2) return;
        let ptId: string | null = null;
        let curveId: string | null = null;
        if (entities[refs[0]]?.kind === 'point' || refs[0] === ORIGIN_POINT_ID) {
          ptId = refs[0];
          curveId = refs[1];
        } else if (entities[refs[1]]?.kind === 'point' || refs[1] === ORIGIN_POINT_ID) {
          ptId = refs[1];
          curveId = refs[0];
        } else if (isLineLike(refs[0]) && isLineLike(refs[1])) {
          // Two lines picked: constrain the endpoint of line 0 closest to line 1's midpoint.
          const ends0 = getLineEndpoints(refs[0]);
          const ends1 = getLineEndpoints(refs[1]);
          if (ends0 && ends1) {
            const b0 = pointCoords.get(ends1[0]) ?? [0, 0];
            const b1 = pointCoords.get(ends1[1]) ?? [0, 0];
            const mid: [number, number] = [(b0[0] + b1[0]) / 2, (b0[1] + b1[1]) / 2];
            const a0 = pointCoords.get(ends0[0]) ?? [0, 0];
            const a1 = pointCoords.get(ends0[1]) ?? [0, 0];
            const d0 = Math.hypot(a0[0] - mid[0], a0[1] - mid[1]);
            const d1 = Math.hypot(a1[0] - mid[0], a1[1] - mid[1]);
            ptId = d0 <= d1 ? ends0[0] : ends0[1];
            curveId = refs[1];
          }
        }
        if (!ptId || !curveId) return;
        const ends = getLineEndpoints(curveId);
        if (ends) {
          const a = pointCoords.get(ends[0]);
          const b = pointCoords.get(ends[1]);
          const point = pointCoords.get(ptId);
          const offLine =
            this.midpointMode === 'bisector' &&
            !!a &&
            !!b &&
            !!point &&
            distanceToInfiniteLine(point, a, b) > MIDPOINT_ON_LINE_MM;
          if (offLine) {
            // The point is already off the segment. Forcing it onto the midpoint
            // collapses a connected line (the stair riser). Keep it centered instead.
            w.push_primitive({
              id: registerSubId(con.id, con.id),
              type: 'point_on_perp_bisector_ppp',
              p_id: ptId,
              lp1_id: ends[0],
              lp2_id: ends[1],
            });
          } else {
            w.push_primitive({
              id: registerSubId(con.id, con.id),
              type: 'p2p_symmetric_ppp',
              p1_id: ends[0],
              p2_id: ends[1],
              p_id: ptId,
            });
          }
          return;
        }
        const curve = entities[curveId];
        if (curve?.kind === 'arc') {
          w.push_primitive({
            id: registerSubId(`${con.id}__poa`, con.id),
            type: 'point_on_arc',
            p_id: ptId,
            a_id: curve.id,
          });
          w.push_primitive({
            id: registerSubId(`${con.id}__bis`, con.id),
            type: 'point_on_perp_bisector_ppp',
            p_id: ptId,
            lp1_id: curve.p1,
            lp2_id: curve.p2,
          });
        }
        return;
      }

      case 'pointOnCurve': {
        if (refs.length < 2) return;
        const ptId =
          entities[refs[0]]?.kind === 'point' || refs[0] === ORIGIN_POINT_ID
            ? refs[0]
            : entities[refs[1]]?.kind === 'point' || refs[1] === ORIGIN_POINT_ID
              ? refs[1]
              : resolvePoint(refs[0]);
        const curveId = ptId === refs[0] ? refs[1] : refs[0];
        if (!ptId || !curveId || shouldSkipPointOnCurve(ptId, curveId, con.inferred)) return;
        this.pushPointOnCurve(w, con.id, ptId, curveId, entities, isLineLike, registerSubId);
        return;
      }

      case 'horizontal': {
        if (refs.length === 1 && isLineLike(refs[0])) {
          w.push_primitive({
            id: registerSubId(con.id, con.id),
            type: 'horizontal_l',
            l_id: refs[0],
          });
          return;
        }
        if (refs.length >= 2) {
          const p1 = resolvePoint(refs[0]);
          const p2 = resolvePoint(refs[1]);
          if (p1 && p2 && p1 !== p2) {
            w.push_primitive({
              id: registerSubId(con.id, con.id),
              type: 'horizontal_pp',
              p1_id: p1,
              p2_id: p2,
            });
          }
        }
        return;
      }

      case 'vertical': {
        if (refs.length === 1 && isLineLike(refs[0])) {
          w.push_primitive({
            id: registerSubId(con.id, con.id),
            type: 'vertical_l',
            l_id: refs[0],
          });
          return;
        }
        if (refs.length >= 2) {
          const p1 = resolvePoint(refs[0]);
          const p2 = resolvePoint(refs[1]);
          if (p1 && p2 && p1 !== p2) {
            w.push_primitive({
              id: registerSubId(con.id, con.id),
              type: 'vertical_pp',
              p1_id: p1,
              p2_id: p2,
            });
          }
        }
        return;
      }

      case 'parallel': {
        if (refs.length < 2) return;
        if (isLineLike(refs[0]) && isLineLike(refs[1])) {
          w.push_primitive({
            id: registerSubId(con.id, con.id),
            type: 'parallel',
            l1_id: refs[0],
            l2_id: refs[1],
          });
        }
        return;
      }

      case 'perpendicular': {
        if (refs.length < 2) return;
        const [a, b] = refs;
        if (isLineLike(a) && isLineLike(b)) {
          w.push_primitive({
            id: registerSubId(con.id, con.id),
            type: 'perpendicular_ll',
            l1_id: a,
            l2_id: b,
          });
          return;
        }
        const lineId = isLineLike(a) ? a : isLineLike(b) ? b : null;
        const otherId = lineId === a ? b : a;
        const other = entities[otherId];
        if (lineId && other?.kind === 'arc') {
          const ends = getLineEndpoints(lineId);
          if (ends) {
            w.push_primitive({
              id: registerSubId(con.id, con.id),
              type: 'perpendicular_line2arc',
              p1_id: ends[0],
              p2_id: ends[1],
              a_id: other.id,
            });
          }
          return;
        }
        if (lineId && other?.kind === 'circle') {
          w.push_primitive({
            id: registerSubId(con.id, con.id),
            type: 'point_on_line_pl',
            p_id: other.center,
            l_id: lineId,
          });
          return;
        }
        if (entities[a]?.kind === 'arc' && entities[b]?.kind === 'arc') {
          w.push_primitive({
            id: registerSubId(con.id, con.id),
            type: 'perpendicular_arc2arc',
            a1_id: a,
            reverse1: false,
            a2_id: b,
            reverse2: false,
          });
        }
        return;
      }

      case 'tangent': {
        if (refs.length < 2) return;
        const [a, b] = refs;
        const entA = entities[a];
        const entB = entities[b];
        const findSharedArcEndpoint = (lineId: string, arc: Extract<SketchEntity, { kind: 'arc' }>): string | null => {
          const ends = getLineEndpoints(lineId);
          if (!ends) return null;
          const arcPts = [arc.p1, arc.p2];
          for (const c of allConstraints) {
            if (c.kind !== 'coincident' || c.refs.length < 2) continue;
            const [r0, r1] = c.refs;
            for (const ap of arcPts) {
              if ((r0 === ap && (r1 === ends[0] || r1 === ends[1])) || (r1 === ap && (r0 === ends[0] || r0 === ends[1]))) {
                return ap;
              }
            }
          }
          return null;
        };
        if (isLineLike(a) && entB?.kind === 'circle') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'tangent_lc', l_id: a, c_id: b });
        } else if (entA?.kind === 'circle' && isLineLike(b)) {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'tangent_lc', l_id: b, c_id: a });
        } else if (isLineLike(a) && entB?.kind === 'arc') {
          const sharedPt = findSharedArcEndpoint(a, entB);
          const ends = getLineEndpoints(a);
          if (sharedPt && ends) {
            w.push_primitive({
              id: registerSubId(con.id, con.id),
              type: 'perpendicular_pppp',
              l1p1_id: ends[0],
              l1p2_id: ends[1],
              l2p1_id: entB.center,
              l2p2_id: sharedPt,
            });
          } else {
            w.push_primitive({ id: registerSubId(con.id, con.id), type: 'tangent_la', l_id: a, a_id: b });
          }
        } else if (entA?.kind === 'arc' && isLineLike(b)) {
          const sharedPt = findSharedArcEndpoint(b, entA);
          const ends = getLineEndpoints(b);
          if (sharedPt && ends) {
            w.push_primitive({
              id: registerSubId(con.id, con.id),
              type: 'perpendicular_pppp',
              l1p1_id: ends[0],
              l1p2_id: ends[1],
              l2p1_id: entA.center,
              l2p2_id: sharedPt,
            });
          } else {
            w.push_primitive({ id: registerSubId(con.id, con.id), type: 'tangent_la', l_id: b, a_id: a });
          }
        } else if (entA?.kind === 'circle' && entB?.kind === 'circle') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'tangent_cc', c1_id: a, c2_id: b });
        } else if (entA?.kind === 'circle' && entB?.kind === 'arc') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'tangent_ca', c_id: a, a_id: b });
        } else if (entA?.kind === 'arc' && entB?.kind === 'circle') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'tangent_ca', c_id: b, a_id: a });
        } else if (entA?.kind === 'arc' && entB?.kind === 'arc') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'tangent_aa', a1_id: a, a2_id: b });
        }
        return;
      }

      case 'concentric': {
        if (refs.length < 2) return;
        const c1 = resolvePoint(refs[0]);
        const c2 = resolvePoint(refs[1]);
        if (c1 && c2 && c1 !== c2) {
          w.push_primitive({
            id: registerSubId(con.id, con.id),
            type: 'p2p_coincident',
            p1_id: c1,
            p2_id: c2,
          });
        }
        return;
      }

      case 'collinear': {
        if (refs.length < 2) return;
        if (isLineLike(refs[0]) && isLineLike(refs[1])) {
          const ends2 = getLineEndpoints(refs[1]);
          if (!ends2) return;
          w.push_primitive({
            id: registerSubId(`${con.id}__par`, con.id),
            type: 'parallel',
            l1_id: refs[0],
            l2_id: refs[1],
          });
          w.push_primitive({
            id: registerSubId(`${con.id}__pol`, con.id),
            type: 'point_on_line_pl',
            p_id: ends2[0],
            l_id: refs[0],
          });
        }
        return;
      }

      case 'equal': {
        if (refs.length < 2) return;
        const [a, b] = refs;
        const entA = entities[a];
        const entB = entities[b];
        if (entA?.kind === 'line' && entB?.kind === 'line') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'equal_length', l1_id: a, l2_id: b });
        } else if (entA?.kind === 'circle' && entB?.kind === 'circle') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'equal_radius_cc', c1_id: a, c2_id: b });
        } else if (entA?.kind === 'circle' && entB?.kind === 'arc') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'equal_radius_ca', c1_id: a, a2_id: b });
        } else if (entA?.kind === 'arc' && entB?.kind === 'circle') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'equal_radius_ca', c1_id: b, a2_id: a });
        } else if (entA?.kind === 'arc' && entB?.kind === 'arc') {
          w.push_primitive({ id: registerSubId(con.id, con.id), type: 'equal_radius_aa', a1_id: a, a2_id: b });
        }
        return;
      }

      case 'fix': {
        const snapshot = con.sense?.fixedCoords ?? {};
        const fixPoint = (ptId: string, suffix: string) => {
          const saved = snapshot[ptId];
          const coords =
            Array.isArray(saved) && saved.length >= 2
              ? saved
              : pointCoords.get(ptId) ?? [0, 0];
          w.push_primitive({
            id: registerSubId(`${con.id}__fx_${suffix}`, con.id),
            type: 'coordinate_x',
            p_id: ptId,
            x: coords[0],
            driving: true,
          });
          w.push_primitive({
            id: registerSubId(`${con.id}__fy_${suffix}`, con.id),
            type: 'coordinate_y',
            p_id: ptId,
            y: coords[1],
            driving: true,
          });
        };
        for (const refId of refs) {
          const ent = entities[refId];
          if (!ent) continue;
          if (ent.kind === 'point') {
            fixPoint(ent.id, ent.id);
          } else if (ent.kind === 'line') {
            fixPoint(ent.p1, `${ent.id}_p1`);
            fixPoint(ent.p2, `${ent.id}_p2`);
          } else if (ent.kind === 'circle') {
            fixPoint(ent.center, `${ent.id}_c`);
            const rSaved = snapshot[ent.id];
            const r = typeof rSaved === 'number' ? rSaved : warm[ent.id]?.[2] ?? ent.radius;
            w.push_primitive({
              id: registerSubId(`${con.id}__fr_${ent.id}`, con.id),
              type: 'circle_radius',
              c_id: ent.id,
              radius: r,
              driving: true,
            });
          } else if (ent.kind === 'arc') {
            fixPoint(ent.center, `${ent.id}_c`);
            fixPoint(ent.p1, `${ent.id}_p1`);
            fixPoint(ent.p2, `${ent.id}_p2`);
          }
        }
        return;
      }

      case 'symmetric': {
        if (refs.length < 3) return;
        const [a, b, sym] = refs;
        const p1 = entities[a]?.kind === 'point' || a === ORIGIN_POINT_ID ? a : null;
        const p2 = entities[b]?.kind === 'point' || b === ORIGIN_POINT_ID ? b : null;
        if (p1 && p2) {
          if (isLineLike(sym)) {
            w.push_primitive({
              id: registerSubId(con.id, con.id),
              type: 'p2p_symmetric_ppl',
              p1_id: p1,
              p2_id: p2,
              l_id: sym,
            });
          } else {
            const symPt = resolvePoint(sym);
            if (symPt) {
              w.push_primitive({
                id: registerSubId(con.id, con.id),
                type: 'p2p_symmetric_ppp',
                p1_id: p1,
                p2_id: p2,
                p_id: symPt,
              });
            }
          }
          return;
        }
        const entA = entities[a];
        const entB = entities[b];
        if (entA?.kind === 'line' && entB?.kind === 'line' && isLineLike(sym)) {
          const swap = con.sense?.swapEnds === true;
          const b1 = swap ? entB.p2 : entB.p1;
          const b2 = swap ? entB.p1 : entB.p2;
          w.push_primitive({
            id: registerSubId(`${con.id}__s1`, con.id),
            type: 'p2p_symmetric_ppl',
            p1_id: entA.p1,
            p2_id: b1,
            l_id: sym,
          });
          w.push_primitive({
            id: registerSubId(`${con.id}__s2`, con.id),
            type: 'p2p_symmetric_ppl',
            p1_id: entA.p2,
            p2_id: b2,
            l_id: sym,
          });
          return;
        }
        if (
          (entA?.kind === 'circle' || entA?.kind === 'arc') &&
          (entB?.kind === 'circle' || entB?.kind === 'arc') &&
          isLineLike(sym)
        ) {
          w.push_primitive({
            id: registerSubId(`${con.id}__sc`, con.id),
            type: 'p2p_symmetric_ppl',
            p1_id: entA.center,
            p2_id: entB.center,
            l_id: sym,
          });
          if (entA.kind === 'circle' && entB.kind === 'circle') {
            w.push_primitive({
              id: registerSubId(`${con.id}__sr`, con.id),
              type: 'equal_radius_cc',
              c1_id: entA.id,
              c2_id: entB.id,
            });
          }
        }
        return;
      }
    }
  }

  private pushPointOnCurve(
    w: GcsWrapperInstance,
    conId: string,
    ptId: string,
    curveId: string,
    entities: Record<string, SketchEntity>,
    isLineLike: (id: string) => boolean,
    registerSubId: (subId: string, parentId: string) => string,
  ): void {
    if (isLineLike(curveId)) {
      w.push_primitive({
        id: registerSubId(conId, conId),
        type: 'point_on_line_pl',
        p_id: ptId,
        l_id: curveId,
      });
      return;
    }
    const curve = entities[curveId];
    if (curve?.kind === 'circle') {
      w.push_primitive({
        id: registerSubId(conId, conId),
        type: 'point_on_circle',
        p_id: ptId,
        c_id: curve.id,
      });
    } else if (curve?.kind === 'arc') {
      w.push_primitive({
        id: registerSubId(conId, conId),
        type: 'point_on_arc',
        p_id: ptId,
        a_id: curve.id,
      });
    }
  }

  private lockCircleRadiusIfUndriven(
    w: GcsWrapperInstance,
    circleId: string,
    entities: Record<string, SketchEntity>,
    dimensions: Record<string, SketchDimension>,
    warm: Record<string, number[]>,
    dimId: string,
    registerSubId: (subId: string, parentId: string) => string,
  ): void {
    const ent = entities[circleId];
    if (ent?.kind !== 'circle') return;
    const hasRadDim = Object.values(dimensions).some(
      (d) =>
        (d.kind === 'radius' || d.kind === 'diameter') &&
        d.refs[0] === circleId &&
        d.driving !== false,
    );
    if (hasRadDim) return;
    const r = warm[circleId]?.[2] ?? ent.radius;
    w.push_primitive({
      id: registerSubId(`${dimId}__r_${circleId}`, dimId),
      type: 'circle_radius',
      c_id: circleId,
      radius: Math.max(1e-4, r),
      driving: true,
    });
  }

  private pushDimensionConstraint(
    w: GcsWrapperInstance,
    dim: SketchDimension,
    entities: Record<string, SketchEntity>,
    dimensions: Record<string, SketchDimension>,
    warm: Record<string, number[]>,
    pointCoords: Map<string, [number, number]>,
    evalLen: (expr: Expression | string) => number,
    evalAng: (expr: Expression | string) => number,
    resolvePoint: (id: string) => string | null,
    isLineLike: (id: string) => boolean,
    getLineEndpoints: (id: string) => [string, string] | null,
    registerSubId: (subId: string, parentId: string) => string,
  ): void {
    const refs = dim.refs;
    if (dim.driving === false || dim.offset) return;
    const driving = true;
    switch (dim.kind) {
      case 'distance': {
        const val = Math.max(0, evalLen(dim.expr));
        if (refs.length === 1 && isLineLike(refs[0])) {
          const ends = getLineEndpoints(refs[0]);
          if (ends) {
            w.push_primitive({
              id: registerSubId(dim.id, dim.id),
              type: 'p2p_distance',
              p1_id: ends[0],
              p2_id: ends[1],
              distance: val,
              driving,
            });
          }
          return;
        }
        if (refs.length >= 2) {
          const ent0 = entities[refs[0]];
          const ent1 = entities[refs[1]];

          // Circle rim → circle rim: edge-to-edge (tangent) distance
          if (ent0?.kind === 'circle' && ent1?.kind === 'circle') {
            this.lockCircleRadiusIfUndriven(w, refs[0], entities, dimensions, warm, dim.id, registerSubId);
            this.lockCircleRadiusIfUndriven(w, refs[1], entities, dimensions, warm, dim.id, registerSubId);
            w.push_primitive({
              id: registerSubId(dim.id, dim.id),
              type: 'c2cdistance',
              c1_id: refs[0],
              c2_id: refs[1],
              dist: val,
              driving,
            });
            return;
          }

          // Circle rim → line: edge-to-line (tangent) distance
          if (ent0?.kind === 'circle' && isLineLike(refs[1])) {
            this.lockCircleRadiusIfUndriven(w, refs[0], entities, dimensions, warm, dim.id, registerSubId);
            w.push_primitive({
              id: registerSubId(dim.id, dim.id),
              type: 'c2ldistance',
              c_id: refs[0],
              l_id: refs[1],
              dist: val,
              driving,
            });
            return;
          }
          if (ent1?.kind === 'circle' && isLineLike(refs[0])) {
            this.lockCircleRadiusIfUndriven(w, refs[1], entities, dimensions, warm, dim.id, registerSubId);
            w.push_primitive({
              id: registerSubId(dim.id, dim.id),
              type: 'c2ldistance',
              c_id: refs[1],
              l_id: refs[0],
              dist: val,
              driving,
            });
            return;
          }

          const p1 =
            entities[refs[0]]?.kind === 'point' || refs[0] === ORIGIN_POINT_ID
              ? refs[0]
              : !isLineLike(refs[0]) && entities[refs[0]]?.kind !== 'circle'
                ? resolvePoint(refs[0])
                : null;
          const p2 =
            entities[refs[1]]?.kind === 'point' || refs[1] === ORIGIN_POINT_ID
              ? refs[1]
              : !isLineLike(refs[1]) && entities[refs[1]]?.kind !== 'circle'
                ? resolvePoint(refs[1])
                : null;
          if (p1 && p2) {
            w.push_primitive({
              id: registerSubId(dim.id, dim.id),
              type: 'p2p_distance',
              p1_id: p1,
              p2_id: p2,
              distance: val,
              driving,
            });
            return;
          }
          // Line-to-line distance (parallel lines)
          if (isLineLike(refs[0]) && isLineLike(refs[1])) {
            const ends0 = getLineEndpoints(refs[0]);
            if (ends0) {
              if (val < 1e-9) {
                w.push_primitive({
                  id: registerSubId(dim.id, dim.id),
                  type: 'point_on_line_pl',
                  p_id: ends0[0],
                  l_id: refs[1],
                  driving,
                });
              } else {
                w.push_primitive({
                  id: registerSubId(dim.id, dim.id),
                  type: 'p2l_distance',
                  p_id: ends0[0],
                  l_id: refs[1],
                  distance: val,
                  driving,
                });
              }
            }
            return;
          }
          // Point-to-line distance
          const ptId = p1 ?? p2;
          const lineId = p1 ? refs[1] : refs[0];
          if (ptId && isLineLike(lineId)) {
            if (val < 1e-9) {
              w.push_primitive({
                id: registerSubId(dim.id, dim.id),
                type: 'point_on_line_pl',
                p_id: ptId,
                l_id: lineId,
                driving,
              });
            } else {
              w.push_primitive({
                id: registerSubId(dim.id, dim.id),
                type: 'p2l_distance',
                p_id: ptId,
                l_id: lineId,
                distance: val,
                driving,
              });
            }
          }
        }
        return;
      }

      case 'horizontalDistance':
      case 'verticalDistance': {
        const val = Math.abs(evalLen(dim.expr));
        let p1: string | null = null;
        let p2: string | null = null;
        if (refs.length === 1 && isLineLike(refs[0])) {
          const ends = getLineEndpoints(refs[0]);
          if (ends) [p1, p2] = ends;
        } else if (refs.length >= 2) {
          p1 = resolvePoint(refs[0]);
          p2 = resolvePoint(refs[1]);
        }
        if (!p1 || !p2 || p1 === p2) return;
        const prop = dim.kind === 'horizontalDistance' ? 'x' : 'y';
        const c1 = pointCoords.get(p1) ?? [0, 0];
        const c2 = pointCoords.get(p2) ?? [0, 0];
        const idx = prop === 'x' ? 0 : 1;
        const sign = dim.sense?.angleSense ?? (c2[idx] >= c1[idx] ? 1 : -1);
        w.push_primitive({
          id: registerSubId(dim.id, dim.id),
          type: 'difference',
          param1: { o_id: p1, prop },
          param2: { o_id: p2, prop },
          difference: sign * val,
          driving,
        });
        return;
      }

      case 'angle': {
        const valRad = evalAng(dim.expr);
        const l1 = refs[0];
        const l2 = refs.length >= 2 ? refs[1] : AXIS_U_ID;
        const ends1 = l1 ? getLineEndpoints(l1) : null;
        const ends2 = l2 ? getLineEndpoints(l2) : null;
        if (!ends1 || !ends2) return;
        const rev1 = dim.sense?.rev1 === true;
        const rev2 = dim.sense?.rev2 === true;
        const sign = dim.sense?.angleSense ?? 1;
        w.push_primitive({
          id: registerSubId(dim.id, dim.id),
          type: 'l2l_angle_pppp',
          l1p1_id: rev1 ? ends1[1] : ends1[0],
          l1p2_id: rev1 ? ends1[0] : ends1[1],
          l2p1_id: rev2 ? ends2[1] : ends2[0],
          l2p2_id: rev2 ? ends2[0] : ends2[1],
          angle: sign * valRad,
          driving,
        });
        return;
      }

      case 'radius': {
        const val = Math.max(1e-4, evalLen(dim.expr));
        const ent = entities[refs[0]];
        if (ent?.kind === 'circle') {
          w.push_primitive({
            id: registerSubId(dim.id, dim.id),
            type: 'circle_radius',
            c_id: ent.id,
            radius: val,
            driving,
          });
        } else if (ent?.kind === 'arc') {
          w.push_primitive({
            id: registerSubId(dim.id, dim.id),
            type: 'arc_radius',
            a_id: ent.id,
            radius: val,
            driving,
          });
        }
        return;
      }

      case 'diameter': {
        const val = Math.max(1e-4, evalLen(dim.expr));
        const ent = entities[refs[0]];
        if (ent?.kind === 'circle') {
          w.push_primitive({
            id: registerSubId(dim.id, dim.id),
            type: 'circle_diameter',
            c_id: ent.id,
            diameter: val,
            driving,
          });
        } else if (ent?.kind === 'arc') {
          w.push_primitive({
            id: registerSubId(dim.id, dim.id),
            type: 'arc_diameter',
            a_id: ent.id,
            diameter: val,
            driving,
          });
        }
        return;
      }
    }
  }
}

let activeSolver: SketchSolver = new PlaneGcsSolver();
void activeSolver.init().catch(() => {
  // Ignore eager load error in environments without WASM until ensureSketchSolver() is awaited.
});

/** Get the current SketchSolver instance. */
export function getSketchSolver(): SketchSolver {
  return activeSolver;
}

/** Swap the SketchSolver implementation (e.g. for testing or future solver backend). */
export function setSketchSolver(solver: SketchSolver): void {
  activeSolver = solver;
}

/** Ensure the active SketchSolver WASM module is loaded and ready. */
export async function ensureSketchSolver(): Promise<SketchSolver> {
  await activeSolver.init();
  return activeSolver;
}
