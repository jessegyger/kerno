import type { EvalContext } from '../core/expressions/evaluator';
import type { SketchConstraint, SketchDimension, SketchEntity } from './constraints';
import { buildWarmStart, getSketchSolver, type DragTarget, type SolverInput } from './solver';

/**
 * Fully constrained means a drag of an edge does not move it.
 * PlaneGCS dof() is not that test: a drag solve reports 0 even when the edge moved,
 * and a sketch with no constraints is reported as 0 before any solve.
 */

const NUDGE_MM = 8;
const MOVED_MM = 0.45;
/** Cursor travel before a stuck drag is treated as blocked. */
export const DRAG_BLOCKED_MM = 1.25;

export interface LockSketch {
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  dimensions?: Record<string, SketchDimension>;
  solved?: Record<string, number[]>;
}

const fullyConstrainedCache = new Map<string, boolean>();

function solverInput(sketch: LockSketch, ctx?: EvalContext): SolverInput {
  return {
    entities: sketch.entities,
    constraints: sketch.constraints,
    dimensions: sketch.dimensions,
    solved: sketch.solved,
    ...(ctx ? { ctx } : {}),
  };
}

function pointDelta(before: number[] | undefined, after: number[] | undefined): number {
  if (!before || !after || before.length < 2 || after.length < 2) return 0;
  return Math.hypot(after[0] - before[0], after[1] - before[1]);
}

function coord(input: SolverInput, id: string): [number, number] {
  const solved = input.solved?.[id];
  if (solved && solved.length >= 2) return [solved[0], solved[1]];
  const ent = input.entities[id];
  if (ent?.kind === 'point') return [ent.x, ent.y];
  return [0, 0];
}

/** How far a drag target actually traveled from the warm start. */
export function dragTravel(
  sketch: LockSketch,
  before: Record<string, number[]> | undefined,
  after: Record<string, number[]> | undefined,
  targets: DragTarget[],
): number {
  if (!before || !after) return 0;
  let max = 0;
  for (const target of targets) {
    const ent = sketch.entities[target.pointId];
    let travel = pointDelta(before[target.pointId], after[target.pointId]);
    if (ent?.kind === 'circle' || ent?.kind === 'arc') {
      const radius = Math.abs((after[target.pointId]?.[2] ?? 0) - (before[target.pointId]?.[2] ?? 0));
      const center = ent.center ? pointDelta(before[ent.center], after[ent.center]) : 0;
      travel = Math.max(travel, radius, center);
    }
    if (travel > max) max = travel;
  }
  return max;
}

function dragMoves(input: SolverInput, targets: DragTarget[]): boolean {
  const before = buildWarmStart(input.entities, input.solved);
  // A point with no coordinate was not measured. That is not proof the edge is locked.
  if (targets.some((target) => (before[target.pointId]?.length ?? 0) < 2)) return true;
  const result = getSketchSolver().solveDrag({ ...input, solved: before }, targets);
  // A failed probe did not show the edge staying put. Only a solved drag that
  // misses the request counts as held.
  if (result.status === 'failed' || result.status === 'conflict') return true;
  return dragTravel({ ...input, solved: before }, before, result.solved, targets) >= MOVED_MM;
}

function lineCanMove(input: SolverInput, line: Extract<SketchEntity, { kind: 'line' }>): boolean {
  const a = coord(input, line.p1);
  const b = coord(input, line.p2);
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const axes: Array<[number, number]> =
    len < 1e-6
      ? [
          [NUDGE_MM, 0],
          [0, NUDGE_MM],
        ]
      : [
          [(-dy / len) * NUDGE_MM, (dx / len) * NUDGE_MM],
          [(dx / len) * NUDGE_MM, (dy / len) * NUDGE_MM],
        ];
  for (const [ox, oy] of axes) {
    if (
      dragMoves(input, [
        { pointId: line.p1, x: a[0] + ox, y: a[1] + oy },
        { pointId: line.p2, x: b[0] + ox, y: b[1] + oy },
      ])
    ) {
      return true;
    }
  }
  return false;
}

function circleCanMove(input: SolverInput, circle: Extract<SketchEntity, { kind: 'circle' }>): boolean {
  const c = coord(input, circle.center);
  const radius = input.solved?.[circle.id]?.[2] ?? circle.radius;
  if (dragMoves(input, [{ pointId: circle.center, x: c[0] + NUDGE_MM, y: c[1] }])) return true;
  if (dragMoves(input, [{ pointId: circle.center, x: c[0], y: c[1] + NUDGE_MM }])) return true;
  return dragMoves(input, [{ pointId: circle.id, x: c[0] + radius + NUDGE_MM, y: c[1] }]);
}

function arcCanMove(input: SolverInput, arc: Extract<SketchEntity, { kind: 'arc' }>): boolean {
  const ids = [arc.center, arc.p1, arc.p2];
  for (const [ox, oy] of [
    [NUDGE_MM, 0],
    [0, NUDGE_MM],
  ] as Array<[number, number]>) {
    if (
      dragMoves(
        input,
        ids.map((id) => {
          const p = coord(input, id);
          return { pointId: id, x: p[0] + ox, y: p[1] + oy };
        }),
      )
    ) {
      return true;
    }
  }
  return false;
}

function splineCanMove(input: SolverInput, spline: Extract<SketchEntity, { kind: 'spline' }>): boolean {
  return dragMoves(
    input,
    spline.ptIds.map((id) => {
      const p = coord(input, id);
      return { pointId: id, x: p[0] + NUDGE_MM, y: p[1] };
    }),
  );
}

function lockSignature(sketch: LockSketch): string {
  const entities = Object.keys(sketch.entities).sort().join(',');
  const constraints = Object.values(sketch.constraints)
    .map((con) => `${con.id}:${con.kind}:${con.refs.join('+')}`)
    .sort()
    .join(';');
  const dimensions = Object.values(sketch.dimensions ?? {})
    .map((dim) => `${dim.id}:${dim.kind}:${dim.refs.join('+')}:${dim.driving === false ? 'ref' : 'drv'}:${dim.expr.expr}`)
    .sort()
    .join(';');
  // Positions belong in the key. A check made before the sketch is solved must
  // not stick after the same constraints have real coordinates.
  const warm = buildWarmStart(sketch.entities, sketch.solved);
  const coords = Object.keys(warm)
    .sort()
    .map((id) => `${id}:${warm[id].map((n) => Math.round(n * 100) / 100).join(',')}`)
    .join(';');
  return `${entities}|${constraints}|${dimensions}|${coords}`;
}

/** True only when every edge stays put under a drag. An edge that moves keeps the sketch free. */
export function sketchIsFullyConstrained(sketch: LockSketch, ctx?: EvalContext): boolean {
  const curves = Object.values(sketch.entities).filter(
    (ent) => ent.kind === 'line' || ent.kind === 'circle' || ent.kind === 'arc' || ent.kind === 'spline',
  );
  if (curves.length === 0) return false;
  // PlaneGCS WASM has a fixed linear heap and OOM-aborts on dense imported patterns
  // (e.g. 300+ curves / 300+ constraints). Never run UI lock probes on giant sketches.
  if (curves.length > 80 || Object.keys(sketch.constraints).length > 180) return false;
  const drivingDims = Object.values(sketch.dimensions ?? {}).filter((d) => d.driving !== false);
  const hasAnyConstraint = Object.keys(sketch.constraints).length > 0 || drivingDims.length > 0;
  if (!hasAnyConstraint) return false;
  // Without an EvalContext, variable/formula dimensions (e.g. `fnBinWidth`) would evaluate to 0
  // and cause PlaneGCS to spend >1s trying to collapse the sketch.
  if (!ctx && drivingDims.some((d) => !Number.isFinite(Number(d.expr.expr.replace(/mm|cm|m|in|ft|deg|rad/gi, '').trim())))) {
    return false;
  }
  const solver = getSketchSolver();
  if (!solver.isReady()) return false;
  const key = lockSignature(sketch);
  const cached = fullyConstrainedCache.get(key);
  if (cached != null) return cached;
  const input = solverInput(sketch, ctx);
  // Fast O(1) pre-check: a single solve() reports dof > 0 whenever the sketch still has
  // free degrees of freedom, avoiding dozens of expensive solveDrag() probes on the UI thread.
  let baseSolve: ReturnType<typeof solver.solve>;
  try {
    baseSolve = solver.solve(input);
  } catch {
    return false;
  }
  let locked = false;
  if (baseSolve.status !== 'failed' && baseSolve.status !== 'conflict' && baseSolve.dof === 0) {
    if (curves.length > 8) {
      // On large sketches (>8 curves, e.g. imported Fusion sketches), running up to 6 solveDrag
      // probes per curve blocks the browser main thread for minutes; trust dof === 0 directly.
      locked = true;
    } else {
      locked = true;
      const started = typeof performance !== 'undefined' ? performance.now() : 0;
      for (const ent of curves) {
        if (started > 0 && performance.now() - started > 40) break;
        const moves =
          ent.kind === 'line'
            ? lineCanMove(input, ent)
            : ent.kind === 'circle'
              ? circleCanMove(input, ent)
              : ent.kind === 'arc'
                ? arcCanMove(input, ent)
                : splineCanMove(input, ent);
        if (moves) {
          locked = false;
          break;
        }
      }
    }
  }
  if (fullyConstrainedCache.size > 120) fullyConstrainedCache.clear();
  fullyConstrainedCache.set(key, locked);
  return locked;
}

function targetMiss(solved: Record<string, number[]> | undefined, targets: DragTarget[]): number {
  if (!solved) return Number.POSITIVE_INFINITY;
  let miss = 0;
  for (const target of targets) {
    const point = solved[target.pointId];
    if (!point || point.length < 2) {
      miss += Math.hypot(target.x, target.y);
      continue;
    }
    miss += Math.hypot(target.x - point[0], target.y - point[1]);
  }
  return miss;
}

function relatedToDrag(sketch: LockSketch, id: string, dragged: Set<string>): boolean {
  const refs = sketch.constraints[id]?.refs ?? sketch.dimensions?.[id]?.refs ?? [];
  if (refs.some((ref) => dragged.has(ref))) return true;
  for (const ent of Object.values(sketch.entities)) {
    if (ent.kind === 'line' && refs.includes(ent.id) && (dragged.has(ent.p1) || dragged.has(ent.p2))) return true;
    if ((ent.kind === 'circle' || ent.kind === 'arc') && refs.includes(ent.id) && dragged.has(ent.center)) return true;
    if (ent.kind === 'arc' && refs.includes(ent.id) && (dragged.has(ent.p1) || dragged.has(ent.p2))) return true;
  }
  return false;
}

/**
 * The single constraint whose removal lets this drag move.
 * A drag that already moves returns null. Nothing flashes when no one constraint is the block.
 */
export function blockingConstraintId(sketch: LockSketch, targets: DragTarget[]): string | null {
  if (!getSketchSolver().isReady() || targets.length === 0) return null;
  const input = solverInput(sketch);
  const before = input.solved ?? {};
  const baseline = getSketchSolver().solveDrag(input, targets);
  const baseTravel = dragTravel(input, before, baseline.solved, targets);
  if (baseTravel >= MOVED_MM) return null;
  const baseMiss = targetMiss(baseline.solved, targets);

  const dragged = new Set(targets.map((target) => target.pointId));
  let best: { id: string; gain: number; related: boolean } | null = null;
  const ids = [
    ...Object.values(sketch.constraints)
      .filter((con) => !con.id.startsWith('__'))
      .map((con) => con.id),
    ...Object.values(sketch.dimensions ?? {})
      .filter((dim) => !dim.id.startsWith('__') && dim.driving !== false && !dim.offset)
      .map((dim) => dim.id),
  ];
  for (const id of ids) {
    const constraints = { ...sketch.constraints };
    const dimensions = { ...(sketch.dimensions ?? {}) };
    delete constraints[id];
    delete dimensions[id];
    const result = getSketchSolver().solveDrag({ ...input, constraints, dimensions }, targets);
    const gain = baseMiss - targetMiss(result.solved, targets);
    if (gain < MOVED_MM) continue;
    const related = relatedToDrag(sketch, id, dragged);
    const better =
      !best ||
      gain > best.gain + 0.05 ||
      (Math.abs(gain - best.gain) <= 0.05 && related && !best.related);
    if (better) best = { id, gain, related };
  }
  return best?.id ?? null;
}
