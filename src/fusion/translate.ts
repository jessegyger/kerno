/**
 * Fusion timeline step -> gcad commands.
 *
 * Pure functions, so a manifest can be translated and checked in a test without a
 * worker or a browser. Two kinds of step need the live model at apply time, not at
 * plan time: an extrude needs gcad's own closed loop for the profile, and a fillet
 * or chamfer needs gcad's own edge names. Both are resolved in `commandsFor`.
 */
import type { Command } from '../core/commands/registry';
import type { GeomSignature, Ref } from '../core/document/types';
import { evaluateExpression, type EvalContext } from '../core/expressions/evaluator';
import type { TessellatedSolid } from '../kernel/adapter';
import { interiorPoint, type SketchLoop } from '../sketch/loops';
import { ORIGIN_POINT_ID, type ConstraintKind, type DimensionKind } from '../sketch/constraints';
import { fontById, fontFileUrl } from '../sketch/fonts';
import { threadSizeSpec, type ThreadSeries } from '../solid/threadPresets';
import {
  isUnsupportedStep,
  parameterUnitKind,
  type FusionBodiesStep,
  type FusionBoxStep,
  type FusionChamferStep,
  type FusionCoilStep,
  type FusionConstructionPlaneStep,
  type FusionCurve,
  type FusionCylinderStep,
  type FusionDraftStep,
  type FusionEdgeTarget,
  type FusionExtrudeStep,
  type FusionHoleStep,
  type FusionPatternCircStep,
  type FusionPipeStep,
  type FusionRevolveStep,
  type FusionScaleStep,
  type FusionShellStep,
  type FusionSphereStep,
  type FusionSweepPathSegment,
  type FusionThreadStep,
  type FusionTorusStep,
  type FusionCombineStep,
  type FusionSplitStep,
  type FusionMirrorStep,
  type FusionPatternRectStep,
  type FusionSweepStep,
  type FusionFacesStep,
  type FusionFaceTarget,
  type FusionFilletStep,
  type FusionLoftStep,
  type FusionManifest,
  type FusionMoveStep,
  type FusionMoveTarget,
  type FusionSketchRef,
  type FusionSketchStep,
  type FusionStep,
} from './manifest';

/** gcad sketch features the importer creates. One per Fusion sketch step. */
export function sketchGcadId(stepIndex: number): string {
  return `fus_s${stepIndex}`;
}

/** The line, arc, or circle id for one Fusion curve. */
export function curveGcadId(stepIndex: number, curveIndex: number): string {
  return `fus_s${stepIndex}_c${curveIndex}`;
}

export function textGcadId(stepIndex: number, textIndex: number): string {
  return `fus_s${stepIndex}_t${textIndex}`;
}

/** The gcad feature id for a solid step, so its report can be read back. */
export function featureGcadId(stepIndex: number): string {
  return `fus_f${stepIndex}`;
}

/** A plain number as an expression. Six places is well under any kernel tolerance. */
export function mmText(value: number): string {
  return `${Number(value.toFixed(6))} mm`;
}

export function degText(value: number): string {
  return `${Number(value.toFixed(6))} deg`;
}

export function plainNumber(value: number): string {
  return String(Number(value.toFixed(6)));
}

export type StepBuild =
  | { kind: 'commands'; commands: Command[] }
  /** Needs the document (loops) or the tessellation (edges) at apply time. */
  | { kind: 'resolve'; because: string }
  | { kind: 'unsupported'; reason: string };

export interface PlannedStep {
  /** Index into `manifest.steps`. */
  index: number;
  stepId: string;
  label: string;
  type: string;
  /** Optional Fusion sub-component name (omitted for rootComponent). */
  component?: string;
  build: StepBuild;
  note?: string;
}

function placementOf(frame: FusionSketchStep['frame']): {
  origin: [number, number, number];
  x: [number, number, number];
  y: [number, number, number];
  normal: [number, number, number];
} | null {
  if (!frame) return null;
  return { origin: frame.origin, x: frame.xAxis, y: frame.yAxis, normal: frame.normal };
}

function curveCommand(stepIndex: number, curve: FusionCurve, curveIndex: number): Command {
  const sketch = sketchGcadId(stepIndex);
  const id = curveGcadId(stepIndex, curveIndex);
  const construction = curve.construction ? { construction: true } : {};

  if (curve.kind === 'circle') {
    return {
      type: 'sketch.addCircle',
      version: 1,
      params: { sketch, id, plane: 'xy', center: curve.center, radius: mmText(curve.radius), ...construction },
    };
  }

  if (curve.kind === 'arc') {
    return {
      type: 'sketch.addArc',
      version: 1,
      params: { sketch, id, plane: 'xy', start: curve.start, mid: curve.mid, end: curve.end, ...construction },
    };
  }

  if (curve.kind === 'spline') {
    return {
      type: 'sketch.addSpline',
      version: 1,
      params: {
        sketch,
        id,
        plane: 'xy',
        points: curve.points,
        ...(curve.closed ? { closed: true } : {}),
        ...construction,
      },
    };
  }

  const dx = curve.end[0] - curve.start[0];
  const dy = curve.end[1] - curve.start[1];
  const length = Math.hypot(dx, dy);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  return {
    type: 'sketch.addLine',
    version: 1,
    params: {
      sketch,
      id,
      plane: 'xy',
      start: curve.start,
      length: mmText(length),
      angle: degText(angle),
      ...construction,
    },
  };
}

/** Remove tiny bowtie self-intersections (common at cursive serif pinches) by keeping the larger simple loop. */
function untangleTextContour(ring: [number, number][]): [number, number][] {
  let pts = ring;
  const segIntersect = (
    a: [number, number],
    b: [number, number],
    c: [number, number],
    d: [number, number],
  ): [number, number] | null => {
    const rx = b[0] - a[0];
    const ry = b[1] - a[1];
    const sx = d[0] - c[0];
    const sy = d[1] - c[1];
    const denom = rx * sy - ry * sx;
    if (Math.abs(denom) < 1e-12) return null;
    const qpx = c[0] - a[0];
    const qpy = c[1] - a[1];
    const t = (qpx * sy - qpy * sx) / denom;
    const u = (qpx * ry - qpy * rx) / denom;
    if (t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6) {
      return [a[0] + t * rx, a[1] + t * ry];
    }
    return null;
  };
  const ringArea = (r: [number, number][]) => {
    let twice = 0;
    for (let i = 0; i < r.length; i += 1) {
      const a = r[i];
      const b = r[(i + 1) % r.length];
      twice += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(twice) / 2;
  };
  for (let pass = 0; pass < 16; pass += 1) {
    const n = pts.length;
    if (n < 4) break;
    let found = false;
    outer: for (let i = 0; i < n; i += 1) {
      for (let j = i + 2; j < n; j += 1) {
        if (i === 0 && j === n - 1) continue;
        const p = segIntersect(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n]);
        if (!p) continue;
        const loopA: [number, number][] = [p, ...pts.slice(i + 1, j + 1)];
        const loopB: [number, number][] = [p, ...pts.slice(j + 1), ...pts.slice(0, i + 1)];
        pts = ringArea(loopA) >= ringArea(loopB) ? loopA : loopB;
        found = true;
        break outer;
      }
    }
    if (!found) break;
  }
  return pts;
}

/** Remove micro-segments (< minStep), near-collinear points, and bowtie self-intersections from Fusion SketchText contours. */
function cleanTextContour(ring: [number, number][], minStep = 0.05, colTol = 0.015): [number, number][] {
  if (ring.length < 3) return ring;
  // Pass 1: drop consecutive vertices closer than minStep
  const spaced: [number, number][] = [];
  for (const pt of ring) {
    const prev = spaced[spaced.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= minStep) {
      spaced.push(pt);
    }
  }
  while (
    spaced.length > 3 &&
    Math.hypot(spaced[0][0] - spaced[spaced.length - 1][0], spaced[0][1] - spaced[spaced.length - 1][1]) < minStep
  ) {
    spaced.pop();
  }
  if (spaced.length < 4) return spaced;
  // Pass 2: drop near-collinear interior vertices (distance to prev->next chord < colTol)
  const out: [number, number][] = [];
  const n = spaced.length;
  for (let i = 0; i < n; i += 1) {
    const prev = out.length > 0 ? out[out.length - 1] : spaced[n - 1];
    const cur = spaced[i];
    const next = spaced[(i + 1) % n];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) {
      const dist = Math.abs((cur[0] - prev[0]) * dy - (cur[1] - prev[1]) * dx) / len;
      if (dist < colTol) continue;
    }
    out.push(cur);
  }
  const simplified = out.length >= 3 ? out : spaced;
  const untangled = untangleTextContour(simplified);
  return untangled.length >= 3 ? untangled : simplified;
}

const BUILTIN_EXPR_TOKENS = new Set([
  'if', 'min', 'max', 'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sqrt', 'pow', 'round', 'floor', 'ceil', 'sign', 'log', 'exp', 'pi', 'e',
  'true', 'false', 'and', 'or', 'not',
  'mm', 'cm', 'm', 'in', 'ft', 'deg', 'rad',
]);

function resolveSketchRef(
  ref: FusionSketchRef | undefined,
  stepIndex: number,
  validCurves: Set<number>,
): { id: string; isPoint: boolean } | null {
  if (!ref) return null;
  if (ref.curveIndex !== undefined) {
    if (!validCurves.has(ref.curveIndex)) return null;
    return { id: curveGcadId(stepIndex, ref.curveIndex), isPoint: false };
  }
  if (ref.kind === 'point') {
    if (ref.isOrigin) return { id: ORIGIN_POINT_ID, isPoint: true };
    if (ref.owners) {
      for (const ow of ref.owners) {
        if (validCurves.has(ow.curveIndex)) {
          return { id: `${curveGcadId(stepIndex, ow.curveIndex)}_${ow.role}`, isPoint: true };
        }
      }
    }
    if (ref.coords && Math.hypot(ref.coords[0], ref.coords[1]) < 1e-4) {
      return { id: ORIGIN_POINT_ID, isPoint: true };
    }
  }
  return null;
}

function sanitizeDimExpr(
  expr: string,
  valueMm: number,
  isAngle: boolean,
  knownParams?: Set<string>,
): string {
  const trimmed = expr.trim();
  if (!trimmed) return `${valueMm} ${isAngle ? 'deg' : 'mm'}`;
  if (knownParams) {
    const tokens = trimmed.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) ?? [];
    for (const tok of tokens) {
      const lower = tok.toLowerCase();
      if (!BUILTIN_EXPR_TOKENS.has(lower) && !knownParams.has(lower)) {
        return `${valueMm} ${isAngle ? 'deg' : 'mm'}`;
      }
    }
  }
  return trimmed;
}

function sketchConstraintCommands(
  step: FusionSketchStep,
  stepIndex: number,
  validCurves: Set<number>,
  knownParams?: Set<string>,
): Command[] {
  const sketchId = sketchGcadId(stepIndex);
  const constraints: { kind: ConstraintKind; refs: string[] }[] = [];
  const dimensions: {
    kind: DimensionKind;
    refs: string[];
    expr: string;
    driving: boolean;
    sense?: { rev1?: boolean; angleSense?: 1 | -1 };
    textPos?: [number, number];
  }[] = [];
  const seenCon = new Set<string>();

  const pushCon = (kind: ConstraintKind, refs: string[]) => {
    if (refs.length === 0) return;
    if (refs.length === 2 && refs[0] === refs[1]) return;
    const key =
      kind === 'symmetric'
        ? `${kind}:${[refs[0], refs[1]].sort().join('|')}|${refs[2] ?? ''}`
        : `${kind}:${[...refs].sort().join('|')}`;
    if (seenCon.has(key)) return;
    seenCon.add(key);
    constraints.push({ kind, refs });
  };

  for (const con of step.constraints ?? []) {
    const r = con.refs;
    const get = (k: string) => resolveSketchRef(r[k], stepIndex, validCurves);
    switch (con.kind) {
      case 'CoincidentConstraint': {
        const a = get('point') ?? get('pointOne') ?? get('entityOne') ?? get('entity');
        const b = get('entity') === a ? (get('entityTwo') ?? get('pointTwo')) : (get('entity') ?? get('entityTwo') ?? get('pointTwo'));
        if (!a || !b || a.id === b.id) break;
        if (a.isPoint && b.isPoint) {
          pushCon('coincident', [a.id, b.id]);
        } else if (a.isPoint !== b.isPoint) {
          pushCon('pointOnCurve', a.isPoint ? [a.id, b.id] : [b.id, a.id]);
        }
        break;
      }
      case 'MidPointConstraint': {
        const pt = get('point') ?? get('entityOne');
        const curve = get('midPointCurve') ?? get('entity') ?? get('line') ?? get('entityTwo');
        if (pt && curve && pt.id !== curve.id) {
          pushCon('midpoint', [pt.id, curve.id]);
        }
        break;
      }
      case 'HorizontalConstraint': {
        const line = get('line') ?? get('entity');
        if (line && !line.isPoint) pushCon('horizontal', [line.id]);
        break;
      }
      case 'HorizontalPointsConstraint': {
        const a = get('pointOne') ?? get('entityOne');
        const b = get('pointTwo') ?? get('entityTwo');
        if (a && b && a.isPoint && b.isPoint) pushCon('horizontal', [a.id, b.id]);
        break;
      }
      case 'VerticalConstraint': {
        const line = get('line') ?? get('entity');
        if (line && !line.isPoint) pushCon('vertical', [line.id]);
        break;
      }
      case 'VerticalPointsConstraint': {
        const a = get('pointOne') ?? get('entityOne');
        const b = get('pointTwo') ?? get('entityTwo');
        if (a && b && a.isPoint && b.isPoint) pushCon('vertical', [a.id, b.id]);
        break;
      }
      case 'ParallelConstraint': {
        const a = get('lineOne') ?? get('entityOne');
        const b = get('lineTwo') ?? get('entityTwo');
        if (a && b && !a.isPoint && !b.isPoint) pushCon('parallel', [a.id, b.id]);
        break;
      }
      case 'PerpendicularConstraint': {
        const a = get('lineOne') ?? get('entityOne');
        const b = get('lineTwo') ?? get('entityTwo');
        if (a && b && !a.isPoint && !b.isPoint) pushCon('perpendicular', [a.id, b.id]);
        break;
      }
      case 'TangentConstraint': {
        const a = get('curveOne') ?? get('entityOne');
        const b = get('curveTwo') ?? get('entityTwo');
        if (a && b && !a.isPoint && !b.isPoint) pushCon('tangent', [a.id, b.id]);
        break;
      }
      case 'ConcentricConstraint': {
        const a = get('entityOne') ?? get('curveOne');
        const b = get('entityTwo') ?? get('curveTwo');
        if (a && b && !a.isPoint && !b.isPoint) pushCon('concentric', [a.id, b.id]);
        break;
      }
      case 'CollinearConstraint': {
        const a = get('lineOne') ?? get('entityOne');
        const b = get('lineTwo') ?? get('entityTwo');
        if (a && b && !a.isPoint && !b.isPoint) {
          // Skip redundant collinear on tiny stub lines (<0.1 mm) that already share an endpoint
          // and orientation constraints (avoids PlaneGCS over-constraint warnings).
          const cA = step.curves[(r.lineOne ?? r.entityOne)?.curveIndex ?? -1];
          const cB = step.curves[(r.lineTwo ?? r.entityTwo)?.curveIndex ?? -1];
          const lenA = cA?.kind === 'line' ? Math.hypot(cA.end[0] - cA.start[0], cA.end[1] - cA.start[1]) : 1;
          const lenB = cB?.kind === 'line' ? Math.hypot(cB.end[0] - cB.start[0], cB.end[1] - cB.start[1]) : 1;
          if (lenA >= 0.1 && lenB >= 0.1) pushCon('collinear', [a.id, b.id]);
        }
        break;
      }
      case 'EqualConstraint': {
        const a = get('curveOne') ?? get('entityOne');
        const b = get('curveTwo') ?? get('entityTwo');
        if (a && b && !a.isPoint && !b.isPoint) pushCon('equal', [a.id, b.id]);
        break;
      }
      case 'SymmetryConstraint': {
        const a = get('entityOne');
        const b = get('entityTwo');
        const sym = get('symmetryLine') ?? get('line');
        if (a && b && sym && !sym.isPoint) {
          if (a.isPoint && b.isPoint) {
            pushCon('symmetric', [a.id, b.id, sym.id]);
          } else if (!a.isPoint && !b.isPoint) {
            const cA = step.curves[r.entityOne?.curveIndex ?? -1];
            const cB = step.curves[r.entityTwo?.curveIndex ?? -1];
            if ((cA?.kind === 'circle' || cA?.kind === 'arc') && (cB?.kind === 'circle' || cB?.kind === 'arc')) {
              pushCon('symmetric', [`${a.id}_c`, `${b.id}_c`, sym.id]);
              pushCon('equal', [a.id, b.id]);
            }
          }
        }
        break;
      }
      case 'FixConstraint': {
        const ent = get('entity') ?? get('point') ?? get('line');
        if (ent && ent.id !== ORIGIN_POINT_ID) pushCon('fix', [ent.id]);
        break;
      }
      case 'OffsetConstraint': {
        const parents = con.parentCurves ?? [];
        const children = con.childCurves ?? [];
        const rawExpr = (con.expression ?? '').trim();
        const absVal = Math.abs(con.valueMm ?? 0);
        const posExpr =
          rawExpr && (con.valueMm ?? 0) < 0
            ? rawExpr.startsWith('-')
              ? rawExpr.slice(1).trim()
              : `abs(${rawExpr})`
            : rawExpr;
        const expr = sanitizeDimExpr(posExpr, absVal, false, knownParams);
        const usedChildren = new Set<number>();
        const childArcs: number[] = [];
        const childLines: number[] = [];
        let emittedH = false;
        let emittedV = false;
        let emittedOther = false;
        for (const pi of parents) {
          if (!validCurves.has(pi)) continue;
          const pCurve = step.curves[pi];
          if (pCurve?.kind === 'line') {
            const pdx = pCurve.end[0] - pCurve.start[0];
            const pdy = pCurve.end[1] - pCurve.start[1];
            const plen = Math.hypot(pdx, pdy);
            if (plen < 1e-6) continue;
            const ux = pdx / plen;
            const uy = pdy / plen;
            // Find the child line that is actually parallel to pCurve at distance ≈ absVal
            let bestCi = -1;
            let bestErr = 0.1;
            for (const ci of children) {
              if (usedChildren.has(ci) || !validCurves.has(ci)) continue;
              const cCurve = step.curves[ci];
              if (cCurve?.kind !== 'line') continue;
              const cdx = cCurve.end[0] - cCurve.start[0];
              const cdy = cCurve.end[1] - cCurve.start[1];
              const clen = Math.hypot(cdx, cdy);
              if (clen < 1e-6) continue;
              const cross = Math.abs(ux * (cdy / clen) - uy * (cdx / clen));
              if (cross > 0.02) continue; // not parallel
              const perpDist = Math.abs((cCurve.start[0] - pCurve.start[0]) * -uy + (cCurve.start[1] - pCurve.start[1]) * ux);
              const err = Math.abs(perpDist - absVal);
              if (err < bestErr) {
                bestErr = err;
                bestCi = ci;
              }
            }
            if (bestCi >= 0) {
              usedChildren.add(bestCi);
              childLines.push(bestCi);
              const pId = curveGcadId(stepIndex, pi);
              const cId = curveGcadId(stepIndex, bestCi);
              const cCurve = step.curves[bestCi];
              pushCon('parallel', [pId, cId]);
              if (absVal > 1e-4 && cCurve?.kind === 'line') {
                // Emit at most one horizontal and one vertical signed offset distance per loop;
                // concentric+tangent corner arcs propagate the offset to remaining sides cleanly.
                if (Math.abs(pdy) < 1e-3 * plen) {
                  if (!emittedV) {
                    emittedV = true;
                    const dy = cCurve.start[1] - pCurve.start[1];
                    dimensions.push({
                      kind: 'verticalDistance',
                      refs: [`${pId}_p1`, `${cId}_p1`],
                      expr,
                      driving: true,
                      sense: { angleSense: dy >= 0 ? 1 : -1 },
                    });
                  }
                } else if (Math.abs(pdx) < 1e-3 * plen) {
                  if (!emittedH) {
                    emittedH = true;
                    const dx = cCurve.start[0] - pCurve.start[0];
                    dimensions.push({
                      kind: 'horizontalDistance',
                      refs: [`${pId}_p1`, `${cId}_p1`],
                      expr,
                      driving: true,
                      sense: { angleSense: dx >= 0 ? 1 : -1 },
                    });
                  }
                } else if (!emittedOther) {
                  emittedOther = true;
                  dimensions.push({ kind: 'distance', refs: [pId, cId], expr, driving: true });
                }
              }
            }
          } else if (pCurve?.kind === 'arc') {
            const arcCR = (a: { start: [number, number]; mid: [number, number]; end: [number, number] }) => {
              const [ax, ay] = a.start;
              const [bx, by] = a.mid;
              const [cx, cy] = a.end;
              const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
              if (Math.abs(d) < 1e-9) return null;
              const a2 = ax * ax + ay * ay;
              const b2 = bx * bx + by * by;
              const c2 = cx * cx + cy * cy;
              const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
              const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
              return { cx: ux, cy: uy, r: Math.hypot(ax - ux, ay - uy) };
            };
            const pCR = arcCR(pCurve);
            if (!pCR) continue;
            let bestCi = -1;
            let bestErr = 0.2;
            for (const ci of children) {
              if (usedChildren.has(ci) || !validCurves.has(ci)) continue;
              const cCurve = step.curves[ci];
              if (cCurve?.kind !== 'arc') continue;
              const cCR = arcCR(cCurve);
              if (!cCR) continue;
              const cDist = Math.hypot(cCR.cx - pCR.cx, cCR.cy - pCR.cy);
              const rErr = Math.abs(Math.abs(cCR.r - pCR.r) - absVal);
              if (cDist < 0.05 && rErr < bestErr) {
                bestErr = rErr;
                bestCi = ci;
              }
            }
            if (bestCi >= 0) {
              usedChildren.add(bestCi);
              childArcs.push(bestCi);
              const pId = curveGcadId(stepIndex, pi);
              const cId = curveGcadId(stepIndex, bestCi);
              pushCon('concentric', [pId, cId]);
            }
          }
        }
        // Offset arcs stay tangent to their adjacent offset lines so the single offset
        // distance propagates cleanly around the entire loop with 0 redundant equations.
        for (const ai of childArcs) {
          const arc = step.curves[ai];
          if (arc?.kind !== 'arc') continue;
          const aPts = [arc.start, arc.end];
          for (const li of childLines) {
            const line = step.curves[li];
            if (line?.kind !== 'line') continue;
            const lPts = [line.start, line.end];
            const touches = aPts.some((ap) => lPts.some((lp) => Math.hypot(ap[0] - lp[0], ap[1] - lp[1]) < 0.02));
            if (touches) {
              pushCon('tangent', [curveGcadId(stepIndex, ai), curveGcadId(stepIndex, li)]);
            }
          }
        }
        break;
      }
      default:
        break;
    }
  }

  for (const dim of step.dimensions ?? []) {
    const r = dim.refs;
    const get = (k: string) => resolveSketchRef(r[k], stepIndex, validCurves);
    let kind: DimensionKind | null = null;
    let refs: string[] = [];
    let isAngle = false;
    let dimSense: { rev1?: boolean; angleSense?: 1 | -1 } | undefined;

    switch (dim.kind) {
      case 'SketchDiameterDimension': {
        const ent = get('entity');
        if (ent && !ent.isPoint) {
          kind = 'diameter';
          refs = [ent.id];
        }
        break;
      }
      case 'SketchRadialDimension': {
        const ent = get('entity');
        if (ent && !ent.isPoint) {
          kind = 'radius';
          refs = [ent.id];
        }
        break;
      }
      case 'SketchAngularDimension': {
        const a = get('lineOne') ?? get('entityOne');
        const b = get('lineTwo') ?? get('entityTwo');
        if (a && b && !a.isPoint && !b.isPoint) {
          kind = 'angle';
          refs = [a.id, b.id];
          isAngle = true;
          const c1 = step.curves[(r.lineOne ?? r.entityOne)?.curveIndex ?? -1];
          const c2 = step.curves[(r.lineTwo ?? r.entityTwo)?.curveIndex ?? -1];
          if (c1?.kind === 'line' && c2?.kind === 'line') {
            const v1x = c1.end[0] - c1.start[0];
            const v1y = c1.end[1] - c1.start[1];
            const v2x = c2.end[0] - c2.start[0];
            const v2y = c2.end[1] - c2.start[1];
            const valRad = (dim.valueMm * Math.PI) / 180;
            let bestErr = Infinity;
            let bestSense: { rev1?: boolean; angleSense?: 1 | -1 } = {};
            for (const rev1 of [false, true]) {
              const ux = rev1 ? -v1x : v1x;
              const uy = rev1 ? -v1y : v1y;
              const actual = Math.atan2(ux * v2y - uy * v2x, ux * v2x + uy * v2y);
              for (const angleSense of [1, -1] as const) {
                const diff = Math.abs(Math.atan2(Math.sin(actual - angleSense * valRad), Math.cos(actual - angleSense * valRad)));
                if (diff < bestErr) {
                  bestErr = diff;
                  bestSense = { ...(rev1 ? { rev1: true } : {}), angleSense };
                }
              }
            }
            dimSense = bestSense;
          }
        }
        break;
      }
      case 'SketchLinearDimension': {
        const a = get('entityOne') ?? get('pointOne') ?? get('line');
        const b = get('entityTwo') ?? get('pointTwo');
        if (a && b && a.id !== b.id) {
          kind =
            dim.orientation === 'horizontal'
              ? 'horizontalDistance'
              : dim.orientation === 'vertical'
                ? 'verticalDistance'
                : 'distance';
          refs = [a.id, b.id];
        } else if (a && !a.isPoint) {
          kind =
            dim.orientation === 'horizontal'
              ? 'horizontalDistance'
              : dim.orientation === 'vertical'
                ? 'verticalDistance'
                : 'distance';
          refs = [a.id];
        }
        break;
      }
      case 'SketchOffsetDimension': {
        const lineRef = r.line ?? r.entityOne;
        const otherRef = r.entityTwo ?? r.point;
        const line = get('line') ?? get('entityOne');
        const other = get('entityTwo') ?? get('point');
        if (line && other && line.id !== other.id) {
          const lCurve = lineRef?.curveIndex !== undefined ? step.curves[lineRef.curveIndex] : undefined;
          const oCurve = otherRef?.curveIndex !== undefined ? step.curves[otherRef.curveIndex] : undefined;
          const oCoords: [number, number] | null = other.isPoint
            ? (otherRef?.coords ?? (other.id === ORIGIN_POINT_ID ? [0, 0] : null))
            : oCurve?.kind === 'line'
              ? oCurve.start
              : null;
          const oPtId = other.isPoint ? other.id : oCurve?.kind === 'line' ? `${other.id}_p1` : null;
          if (lCurve?.kind === 'line' && oCoords && oPtId) {
            const dx = lCurve.end[0] - lCurve.start[0];
            const dy = lCurve.end[1] - lCurve.start[1];
            const len = Math.hypot(dx, dy);
            if (len > 1e-6 && Math.abs(dy) < 1e-3 * len) {
              if (!other.isPoint && oCurve?.kind === 'line') {
                pushCon('parallel', [line.id, other.id]);
              }
              kind = 'verticalDistance';
              refs = [oPtId, `${line.id}_p1`];
              dimSense = { angleSense: lCurve.start[1] - oCoords[1] >= 0 ? 1 : -1 };
              break;
            }
            if (len > 1e-6 && Math.abs(dx) < 1e-3 * len) {
              if (!other.isPoint && oCurve?.kind === 'line') {
                pushCon('parallel', [line.id, other.id]);
              }
              kind = 'horizontalDistance';
              refs = [oPtId, `${line.id}_p1`];
              dimSense = { angleSense: lCurve.start[0] - oCoords[0] >= 0 ? 1 : -1 };
              break;
            }
          }
          kind = 'distance';
          refs = [line.id, other.id];
        }
        break;
      }
      default:
        break;
    }

    if (!kind || refs.length === 0) continue;
    const expr = sanitizeDimExpr(dim.expression, dim.valueMm, isAngle, knownParams);
    dimensions.push({
      kind,
      refs,
      expr,
      driving: dim.isDriving,
      ...(dimSense ? { sense: dimSense } : {}),
      ...(dim.textPosition ? { textPos: dim.textPosition } : {}),
    });
  }

  if (constraints.length === 0 && dimensions.length === 0) return [];
  return [
    {
      type: 'sketch.addConstraintsBatch',
      version: 1,
      params: {
        sketch: sketchId,
        skipSolve: true,
        ...(constraints.length > 0 ? { constraints } : {}),
        ...(dimensions.length > 0 ? { dimensions } : {}),
      },
    },
  ];
}

/** A sketch is one create plus one command per curve, so a sketch is one undo step. */
export function sketchCommands(
  step: FusionSketchStep,
  stepIndex: number,
  knownParams?: Set<string>,
  planeDatumId?: string,
): Command[] {
  const placement = placementOf(step.frame);
  const displayName = step.component ? `${step.component} / ${step.name}` : step.name;
  const create: Command = {
    type: 'sketch.create',
    version: 1,
    params: {
      id: sketchGcadId(stepIndex),
      name: displayName,
      plane: 'xy',
      ...(placement ? { placement } : {}),
      ...(planeDatumId ? { planeDatumId } : {}),
    },
  };
  const keptCurves = step.curves
    .map((curve, curveIndex) => ({ curve, curveIndex }))
    .filter(({ curve }) => !(curve.kind === 'line' && Math.hypot(curve.end[0] - curve.start[0], curve.end[1] - curve.start[1]) <= 1e-9));
  const validCurves = new Set(keptCurves.map((c) => c.curveIndex));
  const curves: Command[] = [];
  if (keptCurves.length === 1) {
    curves.push(curveCommand(stepIndex, keptCurves[0]!.curve, keptCurves[0]!.curveIndex));
  } else if (keptCurves.length > 1) {
    const lines: Array<{ id: string; start: [number, number]; length: string; angle: string; construction?: boolean }> = [];
    const circles: Array<{ id: string; center: [number, number]; radius: string; construction?: boolean }> = [];
    const arcs: Array<{ id: string; start: [number, number]; mid: [number, number]; end: [number, number]; construction?: boolean }> = [];
    const splines: Array<{ id: string; points: [number, number][]; closed?: boolean; construction?: boolean }> = [];
    for (const { curve, curveIndex } of keptCurves) {
      const id = curveGcadId(stepIndex, curveIndex);
      const construction = curve.construction ? { construction: true } : {};
      if (curve.kind === 'circle') {
        circles.push({ id, center: curve.center, radius: mmText(curve.radius), ...construction });
      } else if (curve.kind === 'arc') {
        arcs.push({ id, start: curve.start, mid: curve.mid, end: curve.end, ...construction });
      } else if (curve.kind === 'spline') {
        splines.push({ id, points: curve.points, ...(curve.closed ? { closed: true } : {}), ...construction });
      } else {
        const dx = curve.end[0] - curve.start[0];
        const dy = curve.end[1] - curve.start[1];
        lines.push({
          id,
          start: curve.start,
          length: mmText(Math.hypot(dx, dy)),
          angle: degText((Math.atan2(dy, dx) * 180) / Math.PI),
          ...construction,
        });
      }
    }
    curves.push({
      type: 'sketch.addCurvesBatch',
      version: 1,
      params: {
        sketch: sketchGcadId(stepIndex),
        plane: 'xy',
        ...(lines.length > 0 ? { lines } : {}),
        ...(circles.length > 0 ? { circles } : {}),
        ...(arcs.length > 0 ? { arcs } : {}),
        ...(splines.length > 0 ? { splines } : {}),
      },
    });
  }
  const defaultFontUrl = fontFileUrl(fontById('inter'), false, false);
  const texts: Command[] = (step.texts ?? []).map((t, ti) => ({
    type: 'sketch.addText',
    version: 1,
    params: {
      sketch: sketchGcadId(stepIndex),
      text: {
        id: textGcadId(stepIndex, t.index ?? ti),
        origin: t.origin,
        content: t.content,
        fontId: 'inter',
        fontFamily: t.fontFamily || 'Inter',
        fontUrl: defaultFontUrl,
        sizeMm: Math.max(0.2, t.sizeMm),
        bold: false,
        italic: false,
        tracking: 0,
        lineHeight: 1.2,
        scaleY: 1,
        angle: 0,
        contours: t.contours.map((ring) => cleanTextContour(ring)).filter((ring) => ring.length >= 3),
        bbox: t.bbox,
      },
    },
  }));
  const consAndDims = sketchConstraintCommands(step, stepIndex, validCurves, knownParams);
  return [create, ...curves, ...texts, ...consAndDims];
}

export function planManifest(manifest: FusionManifest): PlannedStep[] {
  const knownParams = new Set(
    parameterCommands(manifest).map((c) => String((c.params as { name?: string }).name ?? '').toLowerCase()),
  );
  return manifest.steps.map((step, index): PlannedStep => {
    const base = {
      index,
      stepId: step.id,
      label: step.name,
      type: step.kind === 'sketch' ? 'sketch' : step.type,
      ...(step.component ? { component: step.component } : {}),
    };
    if (isUnsupportedStep(step)) {
      return { ...base, build: { kind: 'unsupported', reason: step.reason } };
    }
    if (step.kind === 'sketch') {
      const notes = [
        ...(step.partial ? [step.partial] : []),
      ];
      // Attach the sketch to an earlier construction plane if their frames are coplanar
      // so parameter changes that move the plane also move the sketch.
      let planeDatumId: string | undefined;
      if (step.frame) {
        for (let pi = index - 1; pi >= 0; pi -= 1) {
          const prev = manifest.steps[pi];
          if (!prev || prev.kind !== 'feature' || isUnsupportedStep(prev) || prev.type !== 'constructionPlane') continue;
          const dot =
            prev.normal[0] * step.frame.normal[0] +
            prev.normal[1] * step.frame.normal[1] +
            prev.normal[2] * step.frame.normal[2];
          if (Math.abs(dot) < 0.999) continue;
          const along =
            (step.frame.origin[0] - prev.origin[0]) * prev.normal[0] +
            (step.frame.origin[1] - prev.origin[1]) * prev.normal[1] +
            (step.frame.origin[2] - prev.origin[2]) * prev.normal[2];
          if (Math.abs(along) < 0.05) {
            planeDatumId = featureGcadId(pi);
            break;
          }
        }
      }
      return {
        ...base,
        build: { kind: 'commands', commands: sketchCommands(step, index, knownParams, planeDatumId) },
        ...(notes.length ? { note: notes.join(' ') } : {}),
      };
    }
    if (step.type === 'extrude') {
      const notes = [
        ...(step.note ? [step.note] : []),
        ...(step.span === 'symmetric' && step.symmetricFullLength !== false
          ? ['Fusion measures a symmetric distance as the whole width. gcad reaches half of it each way.']
          : []),
      ];
      return {
        ...base,
        build: { kind: 'resolve', because: 'the closed profile is read from gcad' },
        ...(notes.length ? { note: notes.join(' ') } : {}),
      };
    }
    if (step.type === 'fillet') {
      return { ...base, build: { kind: 'resolve', because: 'the edges are matched to gcad geometry' } };
    }
    if (step.type === 'move' || step.type === 'moveface') {
      return {
        ...base,
        build: {
          kind: 'resolve',
          because: step.faces && step.faces.length > 0
            ? 'the faces are matched to gcad geometry'
            : 'the bodies are matched to gcad geometry',
        },
        ...(step.note ? { note: step.note } : {}),
      };
    }
    return { ...base, build: { kind: 'resolve', because: 'the edges are matched to gcad geometry' } };
  });
}

/** Parameters are one transaction, applied before the first step. */
function isTextParameterExpr(expr: string, unit?: string): boolean {
  if ((unit ?? '').trim().toLowerCase() === 'text') return true;
  // Single-quoted string literal not preceded by a digit (to distinguish from feet like 5' 6").
  if (/(?<![0-9])'[^']*'/.test(expr)) return true;
  return false;
}

function identifierTokens(expr: string): string[] {
  const matches = expr.match(/[a-zA-Z_][a-zA-Z0-9_]*/g);
  return matches ? [...new Set(matches)] : [];
}

export function parameterCommands(manifest: FusionManifest): Command[] {
  const skippedNames = new Set<string>();
  const textParamEmpty = new Map<string, boolean>();
  const kept: typeof manifest.parameters = [];

  // First pass: record explicit Text parameters (whether empty or not) and drop string-literal expressions.
  for (const parameter of manifest.parameters) {
    if ((parameter.unit ?? '').trim().toLowerCase() === 'text') {
      const unquoted = parameter.expression.trim().replace(/^'|'$/g, '').trim();
      textParamEmpty.set(parameter.name.toLowerCase(), unquoted.length === 0);
      skippedNames.add(parameter.name.toLowerCase());
    } else if (isTextParameterExpr(parameter.expression, parameter.unit)) {
      const refs = identifierTokens(parameter.expression).map((id) => id.toLowerCase());
      const textRef = refs.find((r) => textParamEmpty.has(r));
      if (textRef && /blank|empty/i.test(parameter.name)) {
        kept.push({ ...parameter, expression: textParamEmpty.get(textRef) ? '1' : '0' });
      } else {
        skippedNames.add(parameter.name.toLowerCase());
      }
    } else {
      kept.push(parameter);
    }
  }
  // Propagate skips to any parameter that depends on a skipped Text parameter (e.g. fnIsLabelBlank).
  let changed = true;
  let active = kept;
  while (changed) {
    changed = false;
    const next: typeof manifest.parameters = [];
    for (const parameter of active) {
      const refs = identifierTokens(parameter.expression).map((id) => id.toLowerCase());
      if (refs.some((r) => skippedNames.has(r))) {
        skippedNames.add(parameter.name.toLowerCase());
        changed = true;
      } else {
        next.push(parameter);
      }
    }
    active = next;
  }

  // Topological sort so dependencies (e.g. _GridfinityWidthUnit) are set before dependents (fnBinWidth).
  const byLower = new Map(active.map((p) => [p.name.toLowerCase(), p]));
  const ordered: typeof manifest.parameters = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (p: (typeof manifest.parameters)[number]) => {
    const key = p.name.toLowerCase();
    if (state.get(key) === 'done' || state.get(key) === 'visiting') return;
    state.set(key, 'visiting');
    for (const tok of identifierTokens(p.expression)) {
      const dep = byLower.get(tok.toLowerCase());
      if (dep && dep !== p) visit(dep);
    }
    state.set(key, 'done');
    ordered.push(p);
  };
  for (const p of active) visit(p);

  return ordered.map((parameter) => ({
    type: 'param.set',
    version: 1,
    params: {
      name: parameter.name,
      expr: parameter.expression,
      unitKind: parameterUnitKind(parameter.unit),
      ...(parameter.comment ? { comment: parameter.comment } : {}),
    },
  }));
}

export interface ApplyContext {
  /** gcad's own closed regions, from `documentLoops(doc, true)` (may be a lazy getter). */
  loops: SketchLoop[];
  /** Regions built from one sketch alone, before other sketches on the plane chop it up. */
  loopsForSketch?: (sketchId: string) => SketchLoop[];
  solids: TessellatedSolid[];
  /** Optional map of Kerno bodyId -> Fusion sub-component name to break body-matching ties cleanly. */
  bodyComponents?: ReadonlyMap<string, string>;
}

function byIndexOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function loopIdSet(loop: SketchLoop): string[] {
  const ids = [...loop.lineIds];
  for (const id of loop.holeLineIds ?? []) {
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** A curve that gcad had to split appears once per piece in a region's walk order. */
function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids)];
}

function polygonAreaOf(uv: [number, number][]): number {
  let twice = 0;
  for (let i = 0; i < uv.length; i += 1) {
    const [u0, v0] = uv[i];
    const [u1, v1] = uv[(i + 1) % uv.length];
    twice += u0 * v1 - u1 * v0;
  }
  return Math.abs(twice) / 2;
}

function regionArea(loop: SketchLoop): number {
  let area = polygonAreaOf(loop.uv);
  for (const hole of loop.holes) area -= polygonAreaOf(hole);
  return Math.abs(area);
}

function polygonSignedAreaAndCentroid(uv: [number, number][]): { area: number; cx: number; cy: number } {
  let twice = 0;
  let cx6 = 0;
  let cy6 = 0;
  for (let i = 0; i < uv.length; i += 1) {
    const [u0, v0] = uv[i];
    const [u1, v1] = uv[(i + 1) % uv.length];
    const cross = u0 * v1 - u1 * v0;
    twice += cross;
    cx6 += (u0 + u1) * cross;
    cy6 += (v0 + v1) * cross;
  }
  const area = twice / 2;
  if (Math.abs(twice) < 1e-12) {
    const n = Math.max(1, uv.length);
    let su = 0;
    let sv = 0;
    for (const [u, v] of uv) {
      su += u;
      sv += v;
    }
    return { area: 0, cx: su / n, cy: sv / n };
  }
  return { area, cx: cx6 / (3 * twice), cy: cy6 / (3 * twice) };
}

function regionCentroid(loop: SketchLoop): [number, number] {
  const outer = polygonSignedAreaAndCentroid(loop.uv);
  let totalArea = Math.abs(outer.area);
  let sumX = totalArea * outer.cx;
  let sumY = totalArea * outer.cy;
  for (const hole of loop.holes) {
    const h = polygonSignedAreaAndCentroid(hole);
    const ha = Math.abs(h.area);
    totalArea -= ha;
    sumX -= ha * h.cx;
    sumY -= ha * h.cy;
  }
  if (Math.abs(totalArea) < 1e-9) return [outer.cx, outer.cy];
  return [sumX / totalArea, sumY / totalArea];
}

function centroidDist(loop: SketchLoop, target?: [number, number]): number {
  if (!target) return 0;
  const [cx, cy] = regionCentroid(loop);
  return Math.hypot(cx - target[0], cy - target[1]);
}

function pickExactLoop(
  pool: SketchLoop[],
  wanted: string,
  area?: number,
  usedLoops?: Set<string>,
  centroid?: [number, number],
): SketchLoop | undefined {
  const all = pool.filter(
    (loop) => [...uniqueIds(loopIdSet(loop))].sort(byIndexOrder).join(',') === wanted,
  );
  if (all.length === 0) return undefined;
  const unused = usedLoops ? all.filter((loop) => !usedLoops.has(loop.key)) : all;
  const choices = unused.length > 0 ? unused : all;
  if (choices.length === 1) return choices[0];
  if (centroid) {
    return choices.reduce((best, item) =>
      centroidDist(item, centroid) < centroidDist(best, centroid) ? item : best,
    );
  }
  if (typeof area !== 'number' || !(area > 0)) {
    return choices[0];
  }
  return choices.reduce((best, item) =>
    Math.abs(regionArea(item) - area) < Math.abs(regionArea(best) - area) ? item : best,
  );
}

function loopForProfile(
  loops: SketchLoop[],
  sketchId: string,
  want: string[],
  area?: number,
  usedLoops?: Set<string>,
  centroid?: [number, number],
): SketchLoop | null {
  const wanted = [...uniqueIds(want)].sort(byIndexOrder).join(',');
  const wantSet = new Set(want);
  const overlapScore = (loop: SketchLoop): number => {
    let hits = 0;
    for (const id of uniqueIds(loopIdSet(loop))) {
      if (wantSet.has(id)) hits += 1;
    }
    return hits;
  };
  const isUnused = (loop: SketchLoop): boolean => !usedLoops || !usedLoops.has(loop.key);

  // gcad builds one arrangement from every sketch on the same plane, so a region made
  // of this sketch's curves can be attributed to a different sketch. Accept a region
  // that names this sketch, or one whose curves are all the profile's (or contain all
  // of them). Sharing a single curve is not enough: that is a neighbouring region.
  const candidates = loops.filter((loop) => {
    if (loop.sketchId === sketchId || (loop.sketchIds ?? []).includes(sketchId)) return true;
    const ids = uniqueIds(loop.lineIds);
    if (ids.length === 0) return false;
    const withinProfile = ids.every((id) => wantSet.has(id));
    const coversProfile = want.every((id) => ids.includes(id));
    return withinProfile || coversProfile;
  });

  // Exact: every curve the profile named is in this region, counting its holes. A curve
  // that Fusion kept whole but gcad split shows up more than once in the walk, so this
  // compares the curves themselves, not how many pieces each became.
  const exact = pickExactLoop(candidates, wanted, area, usedLoops, centroid);
  if (exact) return exact;

  // Curve lists cannot describe a region when two of the sketch's curves lie on top of
  // each other: Fusion's profile uses one and gcad's region uses the other. The area
  // can, and it does not care how the boundary was chopped up. When multiple regions
  // share the same area (e.g. twin symmetric slots), prefer centroid proximity, unused
  // regions, and higher curve-ID overlap with the profile's requested curves.
  if (typeof area === 'number' && area > 0) {
    const scored = candidates
      .map((loop) => ({
        loop,
        unused: isUnused(loop) ? 1 : 0,
        overlap: overlapScore(loop),
        cDist: centroidDist(loop, centroid),
        delta: Math.abs(regionArea(loop) - area) / area,
      }))
      .filter((entry) => entry.delta <= 0.02)
      .sort((a, b) =>
        b.unused - a.unused ||
        (centroid ? a.cDist - b.cDist : 0) ||
        b.overlap - a.overlap ||
        a.delta - b.delta,
      );
    if (scored[0]) return scored[0].loop;
  }

  // A profile with a hole names two boundaries: the outer region and the loop that is
  // cut out of it. Both are made only of curves the profile named, and the outer one
  // already carries the inner loop as a hole, so the larger polygon is the profile.
  const made = candidates.filter(
    (loop) =>
      loop.lineIds.length > 0 && uniqueIds(loop.lineIds).every((id) => want.includes(id)),
  );
  if (made.length === 1) return made[0];
  if (made.length > 1) {
    return made.reduce((best, loop) => (polygonAreaOf(loop.uv) > polygonAreaOf(best.uv) ? loop : best));
  }

  // One closed region on the sketch is the profile, whatever the curves were called.
  if (candidates.length === 1) return candidates[0];

  // gcad may reach the region through a curve that belongs to another sketch on the
  // same plane, so the ids differ even though there is only one region to mean.
  const onSketch = loops.filter(
    (loop) => loop.sketchId === sketchId || (loop.sketchIds ?? []).includes(sketchId),
  );
  if (onSketch.length === 1) return onSketch[0];
  if (onSketch.length > 1) {
    if (typeof area === 'number' && area > 0) {
      const near = onSketch
        .map((loop) => ({ loop, delta: Math.abs(regionArea(loop) - area) / area }))
        .sort((a, b) => a.delta - b.delta);
      if (near[0] && near[0].delta <= 0.05) return near[0].loop;
    }
    return onSketch.reduce((best, loop) =>
      polygonAreaOf(loop.uv) > polygonAreaOf(best.uv) ? loop : best,
    );
  }
  return null;
}

function loftCommand(
  step: FusionLoftStep,
  plan: PlannedStep,
  manifest: FusionManifest,
  ctx: ApplyContext,
): Command {
  const sections: Record<string, unknown>[] = [];
  const usedLoopsBySketch = new Map<string, Set<string>>();

  for (let sIdx = 0; sIdx < step.sections.length; sIdx += 1) {
    const sec = step.sections[sIdx];
    if (sec.kind === 'face') {
      const hit = faceForTarget(ctx.solids, sec.face, step.name);
      sections.push({
        kind: 'face',
        body: hit.body,
        face: hit.name,
        origin: hit.at,
        ...(sec.face.normal ? { normal: sec.face.normal } : {}),
      });
      continue;
    }

    const sketchIndex = manifest.steps.findIndex((item) => item.id === sec.sketchStepId);
    if (sketchIndex < 0) {
      throw new Error(`${step.name}: section ${sIdx + 1} sketch ("${sec.sketchName}") is not in the timeline.`);
    }
    const sketchId = sketchGcadId(sketchIndex);
    let usedLoops = usedLoopsBySketch.get(sketchId);
    if (!usedLoops) {
      usedLoops = new Set<string>();
      usedLoopsBySketch.set(sketchId, usedLoops);
    }
    const isolated = ctx.loopsForSketch ? ctx.loopsForSketch(sketchId) : [];

    const profile = sec.profiles[0];
    if (!profile) {
      throw new Error(`${step.name}: section ${sIdx + 1} on ${sec.sketchName} has no profile curves.`);
    }
    const want = profile.curves.map((curve) => curveGcadId(sketchIndex, curve));
    const wantSet = new Set(want);
    const wanted = [...uniqueIds(want)].sort(byIndexOrder).join(',');
    const overlapCount = (item: SketchLoop): number => {
      let hits = 0;
      for (const id of uniqueIds(loopIdSet(item))) {
        if (wantSet.has(id)) hits += 1;
      }
      return hits;
    };
    const ownExact = pickExactLoop(isolated, wanted, profile.area, usedLoops, profile.centroid);
    const ownByArea =
      !ownExact && typeof profile.area === 'number' && profile.area > 0
        ? isolated
            .map((item) => ({
              item,
              unused: usedLoops.has(item.key) ? 0 : 1,
              overlap: overlapCount(item),
              cDist: centroidDist(item, profile.centroid),
              delta: Math.abs(regionArea(item) - profile.area!) / profile.area!,
            }))
            .filter((entry) => entry.delta <= 0.02)
            .sort((a, b) =>
              b.unused - a.unused ||
              (profile.centroid ? a.cDist - b.cDist : 0) ||
              b.overlap - a.overlap ||
              a.delta - b.delta,
            )[0]?.item
        : undefined;
    const loop = ownExact ?? ownByArea ?? loopForProfile(ctx.loops, sketchId, want, profile.area, usedLoops, profile.centroid);
    if (!loop) {
      throw new Error(`${step.name}: could not match loft section ${sIdx + 1} profile on ${sec.sketchName}.`);
    }
    usedLoops.add(loop.key);

    const foreign = [...new Set(
      loop.lineIds
        .map((id) => {
          const match = id.match(/^fus_s(\d+)_c\d+$/);
          return match ? Number(match[1]) : null;
        })
        .filter((index): index is number => index !== null && index !== sketchIndex),
    )].map((index) => sketchGcadId(index));

    sections.push({
      kind: 'profile',
      sketch: sketchId,
      lines: [...loop.lineIds],
      ...(foreign.length > 0 ? { sketches: foreign } : {}),
      at: interiorPoint(loop),
      plane: loop.plane,
      ...(loop.placement ? { placement: loop.placement } : {}),
    });
  }

  let effectiveOperation = step.operation;
  let body: string | undefined;
  if (effectiveOperation === 'join' && ctx.solids.length === 0) {
    effectiveOperation = 'new';
  }
  if (effectiveOperation !== 'new' && step.targets && step.targets.length > 0) {
    try {
      body = bodyForTarget(ctx.solids, step.targets[0], step.name, 'oldest', ctx.bodyComponents);
    } catch {
      if (effectiveOperation === 'join') {
        effectiveOperation = 'new';
      } else {
        throw new Error(`${step.name}: could not match target body for loft ${effectiveOperation}.`);
      }
    }
  }

  return {
    type: 'solid.loft',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      sections,
      start: step.start ?? 'free',
      end: step.end ?? 'free',
      closed: step.closed === true,
      operation: effectiveOperation,
      ...(body ? { body } : {}),
    },
  };
}

function extrudeCommands(step: FusionExtrudeStep, plan: PlannedStep, manifest: FusionManifest, ctx: ApplyContext): Command[] {
  const cmds: Command[] = [];
  if (step.profiles.length > 0) {
    cmds.push(extrudeCommand(step, plan, manifest, ctx));
  }
  if (step.faceProfiles && step.faceProfiles.length > 0) {
    const targets = step.faceProfiles.map((face) => {
      const hit = faceForTarget(ctx.solids, face, step.name);
      return { body: hit.body, face: hit.name, at: hit.at };
    });
    const shrinking = isNegativeExpression(step.distance, manifest);
    const op = step.operation === 'new' ? 'newBody' : step.operation === 'cut' || shrinking ? 'cut' : 'join';
    cmds.push({
      type: 'solid.extrude',
      version: 1,
      params: {
        ...(targets.length === 1 ? { face: targets[0] } : { faces: targets }),
        facePullMode: 'extrude',
        distance: step.distance,
        ...(step.distance2 !== undefined ? { distance2: step.distance2 } : {}),
        span: step.span,
        operation: op,
        body: targets[0]?.body ?? ctx.solids[0]?.bodyId,
        id: cmds.length > 0 ? `${featureGcadId(plan.index)}_b1` : featureGcadId(plan.index),
        name: step.name,
      },
    });
  }
  if (cmds.length === 0) {
    throw new Error(`${step.name}: extrude has no sketch profiles or face profiles.`);
  }
  return cmds;
}

function extrudeCommand(step: FusionExtrudeStep, plan: PlannedStep, manifest: FusionManifest, ctx: ApplyContext): Command {
  const sketchIndex = manifest.steps.findIndex((item) => item.id === step.sketchStepId);
  if (sketchIndex < 0) {
    throw new Error(`${step.name}: the sketch it extrudes ("${step.sketchName}") is not in the timeline.`);
  }
  const sketchId = sketchGcadId(sketchIndex);
  const usedLoops = new Set<string>();
  const isolated = ctx.loopsForSketch ? ctx.loopsForSketch(sketchId) : [];
  const profiles = step.profiles.flatMap<{
    sketch: string;
    lines: string[];
    sketches?: string[];
    at?: [number, number];
    plane: SketchLoop['plane'];
    placement?: SketchLoop['placement'];
  }>((profile, at) => {
    if (profile.textIndex !== undefined) {
      const textId = textGcadId(sketchIndex, profile.textIndex);
      const textLoops = (isolated.length > 0 ? isolated : ctx.loops).filter(
        (item) => item.sketchId === sketchId && item.lineIds.includes(textId),
      );
      if (textLoops.length === 0) {
        throw new Error(`${step.name}: text profile ${at + 1} on ${step.sketchName} produced no closed glyph contours.`);
      }
      return textLoops.map((loop) => ({
        sketch: sketchId,
        lines: [textId],
        at: interiorPoint(loop),
        plane: loop.plane,
        ...(loop.placement ? { placement: loop.placement } : {}),
      }));
    }
    const want = profile.curves.map((curve) => curveGcadId(sketchIndex, curve));
    const wantSet = new Set(want);
    const wanted = [...uniqueIds(want)].sort(byIndexOrder).join(',');
    const overlapCount = (item: SketchLoop): number => {
      let hits = 0;
      for (const id of uniqueIds(loopIdSet(item))) {
        if (wantSet.has(id)) hits += 1;
      }
      return hits;
    };
    const ownExact = pickExactLoop(isolated, wanted, profile.area, usedLoops, profile.centroid);
    const ownByArea =
      !ownExact && typeof profile.area === 'number' && profile.area > 0
        ? isolated
            .map((item) => ({
              item,
              unused: usedLoops.has(item.key) ? 0 : 1,
              overlap: overlapCount(item),
              cDist: centroidDist(item, profile.centroid),
              delta: Math.abs(regionArea(item) - profile.area!) / profile.area!,
            }))
            .filter((entry) => entry.delta <= 0.02)
            .sort((a, b) =>
              b.unused - a.unused ||
              (profile.centroid ? a.cDist - b.cDist : 0) ||
              b.overlap - a.overlap ||
              a.delta - b.delta,
            )[0]?.item
        : undefined;
    const loop = ownExact ?? ownByArea ?? loopForProfile(ctx.loops, sketchId, want, profile.area, usedLoops, profile.centroid);
    if (loop) usedLoops.add(loop.key);
    if (!loop) {
      const regions = ctx.loops.filter((item) => item.sketchId === sketchId);
      const shapes = regions
        .map((region) => `${region.lineIds.length} curve(s)${region.holes.length ? ` with ${region.holes.length} hole(s)` : ''}`)
        .join('; ');
      throw new Error(
        `${step.name}: profile ${at + 1} is not a closed loop in Kerno. It named ${want.length} curve(s) on ${step.sketchName}, and Kerno found ${regions.length} closed region(s) there${shapes ? ` (${shapes})` : ''}.`,
      );
    }
    const own = [...loop.lineIds].filter((id) => want.includes(id));
    // Send the profile's own curves, in the order the region walks them. gcad builds one
    // arrangement per plane, so a region can also contain curves from a sketch that
    // shares the plane. Naming those would tie the profile to two sketches, and the
    // evaluator isolates to the profile's sketch and then finds nothing.
    // A region gcad built may include curves from another sketch on the same plane.
    // The profile can name those sketches, and then the evaluator keeps them too;
    // naming only this sketch's curves would cut the loop open.
    const foreign = [...new Set(
      loop.lineIds
        .map((id) => {
          const match = id.match(/^fus_s(\d+)_c\d+$/);
          return match ? Number(match[1]) : null;
        })
        .filter((index): index is number => index !== null && index !== sketchIndex),
    )].map((index) => sketchGcadId(index));

    // Keep every curve belonging to `loop` when all of them live on `sketchId` (or when
    // foreign sketches are explicitly listed in `sketches`). Stripping a same-sketch curve
    // (e.g. when Fusion's profile curve list missed a collinear/split segment) leaves an
    // under-constrained subset of IDs that can match an adjacent sibling region.
    const sameSketchOnly = foreign.length === 0 && loop.lineIds.every((id) => !/^fus_s\d+_c\d+$/.test(id) || id.startsWith(`fus_s${sketchIndex}_`));
    return [{
      sketch: sketchId,
      lines: foreign.length > 0 || sameSketchOnly ? [...loop.lineIds] : own.length >= 3 ? own : [...loop.lineIds],
      ...(foreign.length > 0 ? { sketches: foreign } : {}),
      ...(loop.uv.length >= 3 ? { at: interiorPoint(loop) } : {}),
      plane: loop.plane,
      ...(loop.placement ? { placement: loop.placement } : {}),
    }];
  });

  // Fusion symmetric extrudes can be either Whole Length (isFullLength=true -> halve for Kerno)
  // or Half Length (isFullLength=false -> already per-side distance).
  const distance =
    step.span === 'symmetric' && step.symmetricFullLength !== false
      ? `(${step.distance}) / 2`
      : step.distance;

  // A join or cut belongs to the body (or bodies) Fusion put it in, not to whichever body
  // gcad happened to make last. Multi-body cuts pass all target body IDs so every target is cut.
  // In Fusion, a Join extrude when no bodies exist yet (or with no matching body) creates a new body.
  let effectiveOperation = step.operation;
  let body: string | undefined;
  let bodies: string[] | undefined;
  if (effectiveOperation === 'join' && ctx.solids.length === 0) {
    effectiveOperation = 'new';
  }
  if (effectiveOperation !== 'new' && step.targets && step.targets.length > 0) {
    try {
      const resolved = Array.from(
        new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'oldest', ctx.bodyComponents))),
      );
      body = resolved[0];
      if ((effectiveOperation === 'cut' || effectiveOperation === 'join') && resolved.length > 1) {
        bodies = resolved;
      }
    } catch (err) {
      if (effectiveOperation === 'join') {
        effectiveOperation = 'new';
      } else {
        throw err;
      }
    }
  }

  return {
    type: 'solid.extrude',
    version: 1,
    params: {
      profiles,
      distance,
      ...(step.span === 'two' && step.distance2 ? { distance2: step.distance2 } : {}),
      ...(step.taper ? { taper: step.taper } : {}),
      ...(step.span === 'two' && step.taper2 ? { taper2: step.taper2 } : {}),
      ...(typeof step.startOffset === 'number' && Math.abs(step.startOffset) > 1e-4 ? { startOffset: step.startOffset } : {}),
      span: step.span,
      operation: effectiveOperation,
      ...(bodies ? { body, bodies } : body ? { body, onlyBody: true } : {}),
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

function distanceToSegment(point: [number, number, number], a: [number, number, number], b: [number, number, number]): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const apx = point[0] - a[0];
  const apy = point[1] - a[1];
  const apz = point[2] - a[2];
  const lengthSq = abx * abx + aby * aby + abz * abz;
  const t = lengthSq > 0 ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / lengthSq)) : 0;
  return Math.hypot(apx - abx * t, apy - aby * t, apz - abz * t);
}

interface EdgeHit {
  body: string;
  name: string;
  distance: number;
  signature: GeomSignature | null;
}

/** Every edge on every body, scored by how close it passes to the target point. */
function nearestEdge(solids: TessellatedSolid[], target: [number, number, number]): EdgeHit | null {
  let best: EdgeHit | null = null;
  for (const solid of solids) {
    for (const wire of solid.edges) {
      const points = wire.points;
      let nearest = Infinity;
      const count = Math.floor(points.length / 3);
      for (let i = 1; i < count; i += 1) {
        const a: [number, number, number] = [points[(i - 1) * 3], points[(i - 1) * 3 + 1], points[(i - 1) * 3 + 2]];
        const b: [number, number, number] = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
        nearest = Math.min(nearest, distanceToSegment(target, a, b));
      }
      if (!best || nearest < best.distance) {
        best = {
          body: solid.bodyId,
          name: wire.edgeName,
          distance: nearest,
          signature: solid.nameTable.edges.get(wire.edgeName)?.signature ?? null,
        };
      }
    }
  }
  return best;
}

/** Two millimetres. A Fusion edge and the gcad edge it became sit on the same geometry. */
const EDGE_MATCH_MM = 2;

/** Fit a 3D circle through three non-collinear points; returns null if degenerate. */
function fitCircle3D(
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
): { center: [number, number, number]; normal: [number, number, number]; radius: number } | null {
  const ab: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac: [number, number, number] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const nx = ab[1] * ac[2] - ab[2] * ac[1];
  const ny = ab[2] * ac[0] - ab[0] * ac[2];
  const nz = ab[0] * ac[1] - ab[1] * ac[0];
  const nLenSq = nx * nx + ny * ny + nz * nz;
  if (nLenSq < 1e-10) return null;
  const abLenSq = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
  const acLenSq = ac[0] * ac[0] + ac[1] * ac[1] + ac[2] * ac[2];
  // center = a + ((|ab|^2 * (ac x n) + |ac|^2 * (n x ab)) / (2 * |n|^2))
  const acCrossN: [number, number, number] = [
    ac[1] * nz - ac[2] * ny,
    ac[2] * nx - ac[0] * nz,
    ac[0] * ny - ac[1] * nx,
  ];
  const nCrossAb: [number, number, number] = [
    ny * ab[2] - nz * ab[1],
    nz * ab[0] - nx * ab[2],
    nx * ab[1] - ny * ab[0],
  ];
  const inv = 1 / (2 * nLenSq);
  const cx = a[0] + (abLenSq * acCrossN[0] + acLenSq * nCrossAb[0]) * inv;
  const cy = a[1] + (abLenSq * acCrossN[1] + acLenSq * nCrossAb[1]) * inv;
  const cz = a[2] + (abLenSq * acCrossN[2] + acLenSq * nCrossAb[2]) * inv;
  const radius = Math.hypot(a[0] - cx, a[1] - cy, a[2] - cz);
  const nLen = Math.sqrt(nLenSq);
  if (!(radius > 1e-4)) return null;
  return { center: [cx, cy, cz], normal: [nx / nLen, ny / nLen, nz / nLen], radius };
}

/**
 * When a single Fusion circular edge is split into multiple co-circular B-rep arcs in Kerno
 * (e.g. a cylindrical boss fused onto a slotted half-cylinder), return all connected arcs on
 * that exact same 3D circle so fillets/chamfers run all the way around the circle.
 */
function coCircularSplitSiblings(
  solid: TessellatedSolid,
  seedName: string,
): { name: string; signature: GeomSignature }[] {
  const seedSig = solid.nameTable.edges.get(seedName)?.signature ?? null;
  if (!seedSig || seedSig.geomType !== 'circle') return [];
  const seedWire = solid.edges.find((e) => e.edgeName === seedName);
  if (!seedWire || seedWire.points.length < 9) return [];
  const ptAt = (pts: ArrayLike<number>, i: number): [number, number, number] => [
    pts[i * 3],
    pts[i * 3 + 1],
    pts[i * 3 + 2],
  ];
  const dist = (u: [number, number, number], v: [number, number, number]) =>
    Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
  const nSeed = Math.floor(seedWire.points.length / 3);
  const s0 = ptAt(seedWire.points, 0);
  const sm = ptAt(seedWire.points, Math.floor(nSeed / 2));
  const s1 = ptAt(seedWire.points, nSeed - 1);
  // Already a closed 360° circle.
  if (dist(s0, s1) < 1e-2) return [];
  const circle = fitCircle3D(s0, sm, s1);
  if (!circle) return [];

  const onCircle = (p: [number, number, number]): boolean => {
    const dx = p[0] - circle.center[0];
    const dy = p[1] - circle.center[1];
    const dz = p[2] - circle.center[2];
    const planeDist = Math.abs(dx * circle.normal[0] + dy * circle.normal[1] + dz * circle.normal[2]);
    if (planeDist > 0.02) return false;
    const r = Math.hypot(dx, dy, dz);
    return Math.abs(r - circle.radius) <= 0.02;
  };

  interface Cand {
    name: string;
    signature: GeomSignature;
    p0: [number, number, number];
    p1: [number, number, number];
  }
  const cands: Cand[] = [];
  for (const w of solid.edges) {
    if (w.edgeName === seedName || w.points.length < 9) continue;
    const sig = solid.nameTable.edges.get(w.edgeName)?.signature ?? null;
    if (!sig || sig.geomType !== 'circle') continue;
    const n = Math.floor(w.points.length / 3);
    const p0 = ptAt(w.points, 0);
    const pm = ptAt(w.points, Math.floor(n / 2));
    const p1 = ptAt(w.points, n - 1);
    if (dist(p0, p1) < 1e-2) continue;
    if (onCircle(p0) && onCircle(pm) && onCircle(p1)) {
      cands.push({ name: w.edgeName, signature: sig, p0, p1 });
    }
  }
  if (cands.length === 0) return [];

  // BFS from seed endpoints across co-circular candidates.
  const endpoints: [number, number, number][] = [s0, s1];
  const visited = new Set<string>();
  const out: { name: string; signature: GeomSignature }[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of cands) {
      if (visited.has(c.name)) continue;
      if (endpoints.some((ep) => dist(ep, c.p0) < 0.02 || dist(ep, c.p1) < 0.02)) {
        visited.add(c.name);
        endpoints.push(c.p0, c.p1);
        out.push({ name: c.name, signature: c.signature });
        changed = true;
      }
    }
  }
  return out;
}

function edgeRefs(
  targets: FusionEdgeTarget[],
  solids: TessellatedSolid[],
  stepName: string,
): Extract<Ref, { kind: 'topo' }>[] {
  if (solids.length === 0) {
    throw new Error(`${stepName}: there is no solid to round yet. Run the steps before it first.`);
  }
  const refs: Extract<Ref, { kind: 'topo' }>[] = [];
  const seen = new Set<string>();
  const addWithCoCircularSiblings = (body: string, name: string, signature: GeomSignature) => {
    const key = `${body}|${name}`;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push({ kind: 'topo', body, name, signature, policy: 'all' });
    }
    const solid = solids.find((s) => s.bodyId === body);
    if (!solid) return;
    for (const sib of coCircularSplitSiblings(solid, name)) {
      const sibKey = `${body}|${sib.name}`;
      if (!seen.has(sibKey)) {
        seen.add(sibKey);
        refs.push({ kind: 'topo', body, name: sib.name, signature: sib.signature, policy: 'all' });
      }
    }
  };
  const missed: { target: FusionEdgeTarget; hit: ReturnType<typeof nearestEdge> }[] = [];
  const matchedBodies = new Set<string>();
  for (const target of targets) {
    const hit = nearestEdge(solids, target.midpoint);
    if (!hit || !hit.signature || hit.distance > EDGE_MATCH_MM) {
      missed.push({ target, hit });
      continue;
    }
    matchedBodies.add(hit.body);
    addWithCoCircularSiblings(hit.body, hit.name, hit.signature);
  }
  // If some edges matched strictly on a body, allow remaining edges on that same body
  // within a wider tolerance (covers slight edge shifts from upstream asymmetric fillets).
  const stillMissed: string[] = [];
  for (const { target, hit } of missed) {
    if (hit && hit.signature && matchedBodies.has(hit.body) && hit.distance <= Math.max(EDGE_MATCH_MM * 2, 3.0)) {
      addWithCoCircularSiblings(hit.body, hit.name, hit.signature);
      continue;
    }
    const near = hit ? `${hit.distance.toFixed(2)} mm from the nearest Kerno edge` : 'no edge nearby';
    stillMissed.push(`(${target.midpoint.map((value) => value.toFixed(2)).join(', ')}) — ${near}`);
  }
  if (stillMissed.length > 0) {
    throw new Error(
      `${stepName}: ${stillMissed.length} of ${targets.length} edge(s) did not match Kerno geometry. ${stillMissed.join('; ')}.`,
    );
  }
  if (refs.length === 0) throw new Error(`${stepName}: no edges to apply the step to.`);
  return refs;
}

function groupEdgeRefsByBody(refs: ReturnType<typeof edgeRefs>): ReturnType<typeof edgeRefs>[] {
  const byBody = new Map<string, ReturnType<typeof edgeRefs>>();
  for (const ref of refs) {
    const body = ref.kind === 'topo' ? ref.body : '';
    let group = byBody.get(body);
    if (!group) {
      group = [];
      byBody.set(body, group);
    }
    group.push(ref);
  }
  return Array.from(byBody.values());
}

function filletCommands(step: FusionFilletStep, plan: PlannedStep, ctx: ApplyContext): Command[] {
  const groups = groupEdgeRefsByBody(edgeRefs(step.edges, ctx.solids, step.name));
  const baseId = featureGcadId(plan.index);
  return groups.map((edges, idx) => ({
    type: 'solid.fillet',
    version: 1,
    params: {
      radius: step.radius,
      edges,
      id: idx === 0 ? baseId : `${baseId}_b${idx}`,
      name: groups.length > 1 ? `${step.name} (${idx + 1})` : step.name,
    },
  }));
}

/**
 * A face pulled in by exactly the thickness of the material behind it. Fusion takes the
 * whole column away; the kernel refuses because the faces around it vanish. Pulling
 * 0.05 mm less leaves a skin nobody can see or print, and the part keeps building.
 */
export function offsetShrinkNudge(step: FusionStep, message: string): string | null {
  if (step.kind !== 'feature' || isUnsupportedStep(step)) return null;
  if (step.type !== 'offsetfaces' || !step.distance) return null;
  if (!/do not close the part again|offset faces run into each other/i.test(message)) return null;
  const match = step.distance.match(/^\s*(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in|ft)?\s*$/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value === 0) return null;
  const unit = match[2] ?? 'mm';
  const sign = value < 0 ? -1 : 1;
  return `${(value - sign * 0.05).toFixed(3)} ${unit}`;
}

export function offsetShrinkNote(step: FusionStep, nudged: string): string {
  const name = step.kind === 'sketch' ? 'Sketch' : step.name;
  return `${name}: the face was pulled by the full thickness of the material, which the kernel refuses, so it was stopped 0.05 mm short (${nudged}).`;
}

/** The step as an offset-faces step, or null. Narrowing by hand because the union is wide. */
export function asOffsetFacesStep(
  step: FusionStep | undefined,
): (FusionFacesStep & { type: 'offsetfaces' }) | null {
  if (!step || step.kind !== 'feature' || isUnsupportedStep(step)) return null;
  return step.type === 'offsetfaces' ? (step as FusionFacesStep & { type: 'offsetfaces' }) : null;
}

/** Which of an edge's two faces Fusion measures distance one on, when it can be told. */
function fusionDistanceOneFace(
  solid: TessellatedSolid | undefined,
  edgeName: string,
  target: FusionEdgeTarget,
  flipped: boolean,
): string | null {
  const match = edgeName.match(/^E\{([^|]+)\s*\|\s*([^}~]+)/);
  if (!match) return null;
  const a = match[1].trim();
  const b = match[2].trim();
  const faces = target.faces;
  if (!faces || faces.length < 2) return null;
  // Fusion's two-distance chamfer measures distance one on the second adjacent face
  // unless the edge set is flipped (verified against Hibrew Chamfer2: faces are
  // [side, top], and the 1.331 mm offset lands on the top face).
  const ref = flipped ? faces[0] : faces[1];
  if (!solid) return null;
  const sigA = solid.nameTable.faces.get(a)?.signature;
  const sigB = solid.nameTable.faces.get(b)?.signature;
  const wantType = ref.surfaceType?.toLowerCase();
  if (wantType) {
    const aMatches = sigA?.geomType?.toLowerCase() === wantType;
    const bMatches = sigB?.geomType?.toLowerCase() === wantType;
    if (aMatches !== bMatches) return aMatches ? a : b;
  }
  const normal = ref.normal;
  if (normal) {
    let best: { name: string; score: number } | null = null;
    for (const [name, sig] of [
      [a, sigA],
      [b, sigB],
    ] as const) {
      if (sig?.geomType && sig.geomType !== 'plane') continue;
      const frame = sig?.frame;
      if (!frame || frame.length < 6) continue;
      const dot = frame[3] * normal[0] + frame[4] * normal[1] + frame[5] * normal[2];
      if (!best || dot > best.score) best = { name, score: dot };
    }
    if (best && best.score > 0.9) return best.name;
  }
  if (ref.at) {
    const dA = sigA?.centroid
      ? Math.hypot(sigA.centroid[0] - ref.at[0], sigA.centroid[1] - ref.at[1], sigA.centroid[2] - ref.at[2])
      : Infinity;
    const dB = sigB?.centroid
      ? Math.hypot(sigB.centroid[0] - ref.at[0], sigB.centroid[1] - ref.at[1], sigB.centroid[2] - ref.at[2])
      : Infinity;
    if (Number.isFinite(dA) && Number.isFinite(dB) && Math.abs(dA - dB) > 1e-2) {
      return dA < dB ? a : b;
    }
  }
  if (typeof ref.areaMm2 === 'number' && Number.isFinite(ref.areaMm2)) {
    const eA = typeof sigA?.size === 'number' ? Math.abs(sigA.size - ref.areaMm2) : Infinity;
    const eB = typeof sigB?.size === 'number' ? Math.abs(sigB.size - ref.areaMm2) : Infinity;
    if (Number.isFinite(eA) && Number.isFinite(eB) && Math.abs(eA - eB) > 1e-2) {
      return eA < eB ? a : b;
    }
  }
  return null;
}

function chamferCommands(step: FusionChamferStep, plan: PlannedStep, ctx: ApplyContext): Command[] {
  const refs = edgeRefs(step.edges, ctx.solids, step.name);
  const swappedByRef = new Map(
    refs.map((ref, i) => {
      const flipped = Boolean(step.swapped?.[i]);
      if (step.mode !== 'twoDistance') return [ref, false] as const;
      const solid = ctx.solids.find((item) => item.bodyId === ref.body);
      const face = fusionDistanceOneFace(solid, ref.name, step.edges[i], flipped);
      if (!face) return [ref, false] as const;
      const match = ref.name.match(/^E\{([^|]+)\s*\|\s*([^}~]+)/);
      const b = match ? match[2].trim() : '';
      return [ref, face === b] as const;
    }),
  );
  const groups = groupEdgeRefsByBody(refs);
  const baseId = featureGcadId(plan.index);
  return groups.map((edges, idx) => ({
    type: 'solid.chamfer',
    version: 1,
    params: {
      mode: step.mode,
      distance1: step.distance1,
      ...(step.mode === 'twoDistance' && step.distance2 !== undefined ? { distance2: step.distance2 } : {}),
      ...(edges.some((edge) => swappedByRef.get(edge)) ? { swapped: edges.map((edge) => Boolean(swappedByRef.get(edge))) } : {}),
      edges,
      id: idx === 0 ? baseId : `${baseId}_b${idx}`,
      name: groups.length > 1 ? `${step.name} (${idx + 1})` : step.name,
    },
  }));
}

function solidBounds(solid: TessellatedSolid): { min: [number, number, number]; max: [number, number, number] } | null {
  let seen = false;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const face of solid.faces) {
    const positions = face.positions;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      seen = true;
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], positions[i + axis]);
        max[axis] = Math.max(max[axis], positions[i + axis]);
      }
    }
  }
  return seen ? { min, max } : null;
}

function centerOf(box: [number, number, number, number, number, number]): [number, number, number] {
  return [(box[0] + box[3]) / 2, (box[1] + box[4]) / 2, (box[2] + box[5]) / 2];
}

/**
 * Which gcad body Fusion meant. Its box travels with the step, and the box does not
 * care how the surface was tessellated.
 *
 * A copy is made in place, so the copy and its source have exactly the same box. Fusion
 * tells them apart by identity, which the manifest cannot carry, so the caller says
 * which one it means: a copy acts on the body that is already there (oldest), and a
 * move or remove acts on the newest, which is the copy.
 */
/** Best-effort geometry match of a Fusion body target to a live Kerno solid, or null if none is close. */
export function matchBodyIdForTarget(
  solids: TessellatedSolid[],
  target: FusionMoveTarget,
  prefer: 'newest' | 'oldest' = 'newest',
  bodyComponents?: ReadonlyMap<string, string>,
): string | null {
  try {
    return bodyForTarget(solids, target, target.name ?? 'body', prefer, bodyComponents);
  } catch {
    return null;
  }
}

function bodyForTarget(
  solids: TessellatedSolid[],
  target: FusionMoveTarget,
  stepName: string,
  prefer: 'newest' | 'oldest' = 'newest',
  bodyComponents?: ReadonlyMap<string, string>,
): string {
  const want = target.bbox ? centerOf(target.bbox) : target.centroid;
  const wantComp = target.component?.trim() || '';
  let best: { body: string; distance: number; size: number; compMatch: boolean } | null = null;
  for (const solid of solids) {
    const box = solidBounds(solid);
    if (!box) continue;
    const center: [number, number, number] = [
      (box.min[0] + box.max[0]) / 2,
      (box.min[1] + box.max[1]) / 2,
      (box.min[2] + box.max[2]) / 2,
    ];
    const distance = Math.hypot(center[0] - want[0], center[1] - want[1], center[2] - want[2]);
    let size = 0;
    if (target.bbox) {
      size = Math.max(
        Math.abs(box.max[0] - box.min[0] - (target.bbox[3] - target.bbox[0])),
        Math.abs(box.max[1] - box.min[1] - (target.bbox[4] - target.bbox[1])),
        Math.abs(box.max[2] - box.min[2] - (target.bbox[5] - target.bbox[2])),
      );
    }
    const compMatch = Boolean(wantComp && bodyComponents && bodyComponents.get(solid.bodyId) === wantComp);
    const score = distance + size;
    const bestScore = best ? best.distance + best.size : Infinity;
    const compBonus = wantComp && bodyComponents ? 0.5 : 0;
    const adjScore = score - (compMatch ? compBonus : 0);
    const adjBest = bestScore - (best?.compMatch ? compBonus : 0);
    if (!best || adjScore < adjBest - 1e-9) {
      best = { body: solid.bodyId, distance, size, compMatch };
    } else if (prefer === 'newest' && Math.abs(adjScore - adjBest) <= 1e-9) {
      best = { body: solid.bodyId, distance, size, compMatch };
    }
  }
  if (!best || (target.bbox && best.size > 2) || best.distance > 5) {
    // Fallback 1: exact centroid match (<= 1 mm) even when bbox sides differ because an
    // upstream unsupported step (e.g. sweep/pattern) was skipped or Fusion emitted a post-feature bbox.
    if (best && best.distance <= 1.0) {
      return best.body;
    }
    // Fallback 2: a solid whose bbox is contained inside target.bbox (within 1.5 mm margin),
    // which happens when Fusion recorded a body's post-feature bbox on a join/cut step.
    if (target.bbox) {
      const [tminX, tminY, tminZ, tmaxX, tmaxY, tmaxZ] = target.bbox;
      let containedBest: { body: string; dist: number } | null = null;
      for (const solid of solids) {
        const box = solidBounds(solid);
        if (!box) continue;
        const margin = 1.5;
        if (
          box.min[0] >= tminX - margin && box.max[0] <= tmaxX + margin &&
          box.min[1] >= tminY - margin && box.max[1] <= tmaxY + margin &&
          box.min[2] >= tminZ - margin && box.max[2] <= tmaxZ + margin
        ) {
          const cx = (box.min[0] + box.max[0]) * 0.5;
          const cy = (box.min[1] + box.max[1]) * 0.5;
          const cz = (box.min[2] + box.max[2]) * 0.5;
          const dist = Math.hypot(cx - target.centroid[0], cy - target.centroid[1], cz - target.centroid[2]);
          if (!containedBest || dist < containedBest.dist) {
            containedBest = { body: solid.bodyId, dist };
          }
        }
      }
      if (containedBest) return containedBest.body;
    }
    const near = best
      ? `nearest Kerno body is ${best.distance.toFixed(1)} mm away${target.bbox ? ` with sides off by ${best.size.toFixed(1)} mm` : ''}`
      : 'Kerno has no bodies';
    throw new Error(
      `${stepName}: could not find the body Fusion used (${target.name ?? 'unnamed'}). ${near}.`,
    );
  }
  return best.body;
}

/** Copy a body in place. Fusion puts the offset on a later Move, so this one is still. */
function copyBodyCommand(step: FusionBodiesStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to copy yet. Run the steps before it first.`);
  }
  const bodies = [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'oldest', ctx.bodyComponents)))];
  return {
    type: 'solid.move',
    version: 1,
    params: {
      target: 'body',
      bodies,
      body: bodies[0],
      copy: true,
      tx: mmText(0),
      ty: mmText(0),
      tz: mmText(0),
      rx: degText(0),
      ry: degText(0),
      rz: degText(0),
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

/** Remove bodies, one command each; the whole step is still one transaction. */
function isDegenerateBodyTarget(target: FusionMoveTarget): boolean {
  const b = target.bbox;
  if (!b) return false;
  return (
    Math.abs(b[3] - b[0]) < 1e-5 &&
    Math.abs(b[4] - b[1]) < 1e-5 &&
    Math.abs(b[5] - b[2]) < 1e-5
  );
}

function removeBodyCommands(step: FusionBodiesStep, plan: PlannedStep, ctx: ApplyContext): Command[] {
  const liveTargets = step.targets.filter((target) => !isDegenerateBodyTarget(target));
  if (liveTargets.length === 0) return [];
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to remove yet. Run the steps before it first.`);
  }
  const bodies = [...new Set(liveTargets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'newest', ctx.bodyComponents)))];
  return bodies.map((body, at) => ({
    type: 'body.delete',
    version: 1,
    params: {
      id: body,
      // One id per body so the player can find this step's status afterwards.
      featureId: at === 0 ? featureGcadId(plan.index) : `${featureGcadId(plan.index)}_${at}`,
    },
  }));
}

/** Join, cut, or intersect the tool bodies into the target. */
function combineCommand(step: FusionCombineStep, plan: PlannedStep, ctx: ApplyContext): Command {
  const target = bodyForTarget(ctx.solids, step.target, step.name, 'oldest', ctx.bodyComponents);
  const tools = [...new Set(step.tools.map((tool) => bodyForTarget(ctx.solids, tool, step.name, 'newest', ctx.bodyComponents)))].filter(
    (id) => id !== target,
  );
  if (tools.length === 0) {
    throw new Error(`${step.name}: Kerno found no tool body to combine with.`);
  }
  return {
    type: 'solid.combine',
    version: 1,
    params: {
      operation: step.operation,
      targetBodies: [target],
      toolBodies: tools,
      keepTools: step.keepTools,
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

/** Split bodies with a planar face or construction plane. */
function splitCommand(step: FusionSplitStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (step.tool.kind === 'plane') {
    const planeTool = step.tool;
    const targets =
      step.targets.length > 0
        ? [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'newest', ctx.bodyComponents)))]
        : ctx.solids
            .filter((solid) => {
              const box = solidBounds(solid);
              if (!box) return false;
              let minD = Infinity;
              let maxD = -Infinity;
              for (const x of [box.min[0], box.max[0]]) {
                for (const y of [box.min[1], box.max[1]]) {
                  for (const z of [box.min[2], box.max[2]]) {
                    const d =
                      (x - planeTool.origin[0]) * planeTool.normal[0] +
                      (y - planeTool.origin[1]) * planeTool.normal[1] +
                      (z - planeTool.origin[2]) * planeTool.normal[2];
                    if (d < minD) minD = d;
                    if (d > maxD) maxD = d;
                  }
                }
              }
              return minD < -1e-3 && maxD > 1e-3;
            })
            .map((solid) => solid.bodyId);
    if (targets.length === 0) {
      throw new Error(`${step.name}: no solid bodies cross splitting plane ${planeTool.name ?? step.name}.`);
    }
    return {
      type: 'solid.splitBody',
      version: 1,
      params: {
        targetBodies: targets,
        tool: {
          kind: 'constructionPlane',
          id: planeTool.name ?? step.name,
          origin: planeTool.origin,
          normal: planeTool.normal,
        },
        extendTool: step.extendTool,
        id: featureGcadId(plan.index),
        name: step.name,
      },
    };
  }
  const targets = [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'newest', ctx.bodyComponents)))];
  const hit = faceForTarget(
    ctx.solids,
    { at: step.tool.at, normal: step.tool.normal, ...(step.tool.body ? { body: step.tool.body } : {}) },
    step.name,
  );
  return {
    type: 'solid.splitBody',
    version: 1,
    params: {
      targetBodies: targets,
      tool: { kind: 'face', body: hit.body, faceName: hit.name, origin: hit.at, normal: step.tool.normal },
      extendTool: step.extendTool,
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

/** Mirror bodies, faces, or features across a planar face or construction/origin plane. */
function mirrorCommand(
  step: FusionMirrorStep,
  plan: PlannedStep,
  manifest: FusionManifest,
  ctx: ApplyContext,
): Command {
  const plane =
    step.plane.kind === 'plane'
      ? {
          kind: 'construction' as const,
          planeId: step.plane.name || `fus_plane_${plan.index}`,
          origin: step.plane.at,
          normal: step.plane.normal,
        }
      : (() => {
          const hit = faceForTarget(
            ctx.solids,
            { at: step.plane.at, normal: step.plane.normal, ...(step.plane.body ? { body: step.plane.body } : {}) },
            step.name,
          );
          return { kind: 'face' as const, body: hit.body, faceName: hit.name, at: hit.at };
        })();
  if (step.features && step.features.length > 0) {
    const stepComp = 'component' in step && typeof step.component === 'string' ? step.component : undefined;
    const features: string[] = [];
    for (const featName of step.features) {
      let matchIdx = -1;
      for (let j = plan.index - 1; j >= 0; j -= 1) {
        const s = manifest.steps[j];
        if (!s || s.name !== featName) continue;
        const sComp = 'component' in s && typeof s.component === 'string' ? s.component : undefined;
        if (stepComp && sComp === stepComp) {
          matchIdx = j;
          break;
        }
        if (matchIdx < 0) matchIdx = j;
      }
      if (matchIdx < 0) {
        throw new Error(`${step.name}: could not resolve mirrored feature '${featName}'.`);
      }
      features.push(featureGcadId(matchIdx));
    }
    const targetBody =
      step.targets.length > 0
        ? bodyForTarget(ctx.solids, step.targets[0], step.name, 'oldest', ctx.bodyComponents)
        : undefined;
    return {
      type: 'solid.mirror',
      version: 1,
      params: {
        type: 'features',
        features,
        ...(targetBody ? { body: targetBody } : {}),
        plane,
        operation: 'join',
        id: featureGcadId(plan.index),
        name: step.name,
      },
    };
  }
  if (step.faces && step.faces.length > 0) {
    const faces = step.faces.map((face) => {
      const hit = faceForTarget(ctx.solids, face, step.name);
      return { body: hit.body, faceName: hit.name, at: hit.at };
    });
    return {
      type: 'solid.mirror',
      version: 1,
      params: {
        type: 'faces',
        faces,
        plane,
        operation: 'join',
        id: featureGcadId(plan.index),
        name: step.name,
      },
    };
  }
  const bodies = [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'newest', ctx.bodyComponents)))];
  return {
    type: 'solid.mirror',
    version: 1,
    params: {
      type: 'bodies',
      bodies,
      plane,
      operation: step.operation ?? 'join',
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

/** Which gcad face Fusion meant, by the face's own place on the body it belongs to. */
function pointToTriangleDistance(
  p: readonly [number, number, number],
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return Math.hypot(apx, apy, apz);

  const bpx = p[0] - bx, bpy = p[1] - by, bpz = p[2] - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return Math.hypot(bpx, bpy, bpz);

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return Math.hypot(p[0] - (ax + v * abx), p[1] - (ay + v * aby), p[2] - (az + v * abz));
  }

  const cpx = p[0] - cx, cpy = p[1] - cy, cpz = p[2] - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return Math.hypot(cpx, cpy, cpz);

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return Math.hypot(p[0] - (ax + w * acx), p[1] - (ay + w * acy), p[2] - (az + w * acz));
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return Math.hypot(p[0] - (bx + w * (cx - bx)), p[1] - (by + w * (cy - by)), p[2] - (bz + w * (cz - bz)));
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return Math.hypot(
    p[0] - (ax + abx * v + acx * w),
    p[1] - (ay + aby * v + acy * w),
    p[2] - (az + abz * v + acz * w),
  );
}

function findCoaxialCylinderGroup(
  solid: TessellatedSolid,
  targetAt: [number, number, number],
  bestDistance: number | null,
): { body: string; name: string; at: [number, number, number]; signature?: GeomSignature }[] | null {
  const cyls = solid.faces.filter((f) => {
    const gt = f.signature?.geomType ?? f.geomType;
    return (
      gt === 'cylinder' &&
      f.cylinder &&
      f.cylinder.radius > 1e-6 &&
      f.signature?.centroid &&
      f.signature?.bbox &&
      f.signature.size > 0
    );
  });
  if (cyls.length < 2) return null;

  const sameCoax = (a: (typeof cyls)[number], b: (typeof cyls)[number]): boolean => {
    const ca = a.cylinder!;
    const cb = b.cylinder!;
    if (Math.abs(ca.radius - cb.radius) >= 1e-2) return false;
    const al = Math.hypot(ca.axis[0], ca.axis[1], ca.axis[2]) || 1;
    const bl = Math.hypot(cb.axis[0], cb.axis[1], cb.axis[2]) || 1;
    const ax = ca.axis[0] / al;
    const ay = ca.axis[1] / al;
    const az = ca.axis[2] / al;
    const bx = cb.axis[0] / bl;
    const by = cb.axis[1] / bl;
    const bz = cb.axis[2] / bl;
    if (Math.abs(ax * bx + ay * by + az * bz) <= 0.999) return false;
    const wx = cb.origin[0] - ca.origin[0];
    const wy = cb.origin[1] - ca.origin[1];
    const wz = cb.origin[2] - ca.origin[2];
    const perp = Math.hypot(wy * az - wz * ay, wz * ax - wx * az, wx * ay - wy * ax);
    if (perp >= 0.1) return false;
    const ba = a.signature!.bbox;
    const bb = b.signature!.bbox;
    const pad = 0.2;
    return (
      ba[0] <= bb[3] + pad &&
      bb[0] <= ba[3] + pad &&
      ba[1] <= bb[4] + pad &&
      bb[1] <= ba[4] + pad &&
      ba[2] <= bb[5] + pad &&
      bb[2] <= ba[5] + pad
    );
  };

  const visited = new Uint8Array(cyls.length);
  let bestGroup: { faces: (typeof cyls)[number][]; dist: number } | null = null;
  for (let i = 0; i < cyls.length; i += 1) {
    if (visited[i]) continue;
    visited[i] = 1;
    const comp: (typeof cyls)[number][] = [];
    const stack = [i];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      comp.push(cyls[cur]!);
      for (let j = 0; j < cyls.length; j += 1) {
        if (visited[j]) continue;
        if (sameCoax(cyls[cur]!, cyls[j]!)) {
          visited[j] = 1;
          stack.push(j);
        }
      }
    }
    if (comp.length < 2) continue;
    let totalArea = 0;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (const f of comp) {
      const w = f.signature!.size;
      const c = f.signature!.centroid;
      totalArea += w;
      sx += w * c[0];
      sy += w * c[1];
      sz += w * c[2];
    }
    if (!(totalArea > 0)) continue;
    const dist = Math.hypot(sx / totalArea - targetAt[0], sy / totalArea - targetAt[1], sz / totalArea - targetAt[2]);
    if (!bestGroup || dist < bestGroup.dist) {
      bestGroup = { faces: comp, dist };
    }
  }

  if (!bestGroup || bestGroup.dist >= 2.0) return null;
  if (bestDistance !== null && bestGroup.dist >= bestDistance * 0.25) return null;
  return bestGroup.faces.map((f) => ({
    body: solid.bodyId,
    name: f.faceName,
    at: f.signature!.centroid,
    ...(f.signature ? { signature: f.signature } : {}),
  }));
}

function facesForTarget(
  solids: TessellatedSolid[],
  target: FusionFaceTarget,
  stepName: string,
  bodyComponents?: ReadonlyMap<string, string>,
  preferBodyId?: string,
): { body: string; name: string; at: [number, number, number]; signature?: GeomSignature }[] {
  if (solids.length === 0) {
    throw new Error(`${stepName}: there is no body to change yet. Run the steps before it first.`);
  }
  const bodyId = target.body
    ? bodyForTarget(solids, target.body, stepName, 'oldest', bodyComponents)
    : preferBodyId && solids.some((item) => item.bodyId === preferBodyId)
      ? preferBodyId
      : solids[0].bodyId;
  const solid = solids.find((item) => item.bodyId === bodyId) ?? solids[0];
  let best: {
    name: string;
    distance: number;
    score: number;
    centroid: [number, number, number];
    flat: number;
    signature?: GeomSignature;
  } | null = null;
  for (const face of solid.faces) {
    const centroid = face.signature?.centroid;
    if (!centroid) continue;
    const distance = Math.hypot(
      centroid[0] - target.at[0],
      centroid[1] - target.at[1],
      centroid[2] - target.at[2],
    );
    // A point on a body usually sits on a face whose centre is far away (a big wall), so
    // for planar faces the face's own plane and normal decide, not how near its centroid is.
    // On curved faces (cylinders, fillets, cones, spheres), the normal varies across the face,
    // so checking the first triangle's normal against `target.normal` would falsely reject
    // quarter-cylinder fillets (up to 45° off at the endpoints).
    let score = distance;
    let flat = Number.POSITIVE_INFINITY;
    const isPlanar = face.signature?.geomType === 'plane' || (!face.signature?.geomType && face.geomType === 'plane');
    const normal = isPlanar ? faceNormal(face.positions) : null;
    if (normal && target.normal) {
      const agrees = normal[0] * target.normal[0] + normal[1] * target.normal[1] + normal[2] * target.normal[2];
      if (Math.abs(agrees) < 0.9) continue;
      const off = [
        target.at[0] - centroid[0],
        target.at[1] - centroid[1],
        target.at[2] - centroid[2],
      ];
      const planeDistance = Math.abs(off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]);
      const inPlane = Math.hypot(
        off[0] - normal[0] * (off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]),
        off[1] - normal[1] * (off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]),
        off[2] - normal[2] * (off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]),
      );
      score = planeDistance * 100 + inPlane;
      flat = planeDistance;
    } else if (normal && !target.normal) {
      // Even without an explicit target normal, a point that sits off a plane cannot belong
      // to that planar face (e.g. a cylinder/cone axis point near a flange plane).
      const off = [
        target.at[0] - centroid[0],
        target.at[1] - centroid[1],
        target.at[2] - centroid[2],
      ];
      const planeDistance = Math.abs(off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]);
      if (planeDistance > 0.1) {
        score = planeDistance * 100 + distance;
      }
    } else if (!isPlanar) {
      let minSurfDist = distance;
      const pos = face.positions;
      const idx = face.indices;
      if (pos && idx && idx.length >= 3) {
        for (let ti = 0; ti + 2 < idx.length; ti += 3) {
          const i0 = idx[ti] * 3;
          const i1 = idx[ti + 1] * 3;
          const i2 = idx[ti + 2] * 3;
          const d = pointToTriangleDistance(
            target.at,
            pos[i0], pos[i0 + 1], pos[i0 + 2],
            pos[i1], pos[i1 + 1], pos[i1 + 2],
            pos[i2], pos[i2 + 1], pos[i2 + 2],
          );
          if (d < minSurfDist) minSurfDist = d;
        }
      } else if (pos && pos.length >= 9) {
        for (let vi = 0; vi + 8 < pos.length; vi += 9) {
          const d = pointToTriangleDistance(
            target.at,
            pos[vi], pos[vi + 1], pos[vi + 2],
            pos[vi + 3], pos[vi + 4], pos[vi + 5],
            pos[vi + 6], pos[vi + 7], pos[vi + 8],
          );
          if (d < minSurfDist) minSurfDist = d;
        }
      }
      if (minSurfDist < 0.5) {
        flat = minSurfDist;
        score = minSurfDist * 100 + distance * 0.01;
      } else {
        score = Math.min(distance, minSurfDist);
      }
    }
    const isFlat = flat < 0.5;
    const bestIsFlat = Boolean(best && best.flat < 0.5);
    const better =
      !best ||
      (isFlat && !bestIsFlat) ||
      (isFlat === bestIsFlat && score < best.score);
    if (better) {
      best = { name: face.faceName, distance, score, centroid, flat, signature: face.signature };
    }
  }
  // A face is found by its plane: the point lies on it even when its centre is far off.
  const onPlane = Boolean(best && best.flat < 0.5);
  if (!best || (!onPlane && best.distance > 1.0)) {
    const groupHits = findCoaxialCylinderGroup(solid, target.at, best ? best.distance : null);
    if (groupHits && groupHits.length > 0) return groupHits;
  }
  if (!best || (best.distance > 10 && !onPlane)) {
    throw new Error(
      `${stepName}: could not find the face Fusion used at (${target.at.map((value: number) => value.toFixed(2)).join(', ')}). ${
        best ? `nearest Kerno face is ${best.distance.toFixed(1)} mm away` : 'the body has no faces with a signature'
      }.`,
    );
  }
  // gcad finds a face by name, or by the point given when there is no name. Hand over the
  // centre of the face that was matched, which is exact, rather than the point Fusion
  // named, which can sit nearer another face's centre.
  return [
    {
      body: solid.bodyId,
      name: best.name,
      at: best.name ? target.at : best.centroid,
      ...(best.signature ? { signature: best.signature } : {}),
    },
  ];
}

function faceForTarget(
  solids: TessellatedSolid[],
  target: FusionFaceTarget,
  stepName: string,
  bodyComponents?: ReadonlyMap<string, string>,
  preferBodyId?: string,
): { body: string; name: string; at: [number, number, number]; signature?: GeomSignature } {
  if (solids.length === 0) {
    throw new Error(`${stepName}: there is no body to change yet. Run the steps before it first.`);
  }
  const bodyId = target.body
    ? bodyForTarget(solids, target.body, stepName, 'oldest', bodyComponents)
    : preferBodyId && solids.some((item) => item.bodyId === preferBodyId)
      ? preferBodyId
      : solids[0].bodyId;
  const solid = solids.find((item) => item.bodyId === bodyId) ?? solids[0];
  let best: {
    name: string;
    distance: number;
    score: number;
    centroid: [number, number, number];
    flat: number;
    signature?: GeomSignature;
  } | null = null;
  for (const face of solid.faces) {
    const centroid = face.signature?.centroid;
    if (!centroid) continue;
    const distance = Math.hypot(
      centroid[0] - target.at[0],
      centroid[1] - target.at[1],
      centroid[2] - target.at[2],
    );
    // A point on a body usually sits on a face whose centre is far away (a big wall), so
    // for planar faces the face's own plane and normal decide, not how near its centroid is.
    // On curved faces (cylinders, fillets, cones, spheres), the normal varies across the face,
    // so checking the first triangle's normal against `target.normal` would falsely reject
    // quarter-cylinder fillets (up to 45° off at the endpoints).
    let score = distance;
    let flat = Number.POSITIVE_INFINITY;
    const isPlanar = face.signature?.geomType === 'plane' || (!face.signature?.geomType && face.geomType === 'plane');
    const normal = isPlanar ? faceNormal(face.positions) : null;
    if (normal && target.normal) {
      const agrees = normal[0] * target.normal[0] + normal[1] * target.normal[1] + normal[2] * target.normal[2];
      if (Math.abs(agrees) < 0.9) continue;
      const off = [
        target.at[0] - centroid[0],
        target.at[1] - centroid[1],
        target.at[2] - centroid[2],
      ];
      const planeDistance = Math.abs(off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]);
      const inPlane = Math.hypot(
        off[0] - normal[0] * (off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]),
        off[1] - normal[1] * (off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]),
        off[2] - normal[2] * (off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]),
      );
      score = planeDistance * 100 + inPlane;
      flat = planeDistance;
    } else if (normal && !target.normal) {
      // Even without an explicit target normal, a point that sits off a plane cannot belong
      // to that planar face (e.g. a cylinder/cone axis point near a flange plane).
      const off = [
        target.at[0] - centroid[0],
        target.at[1] - centroid[1],
        target.at[2] - centroid[2],
      ];
      const planeDistance = Math.abs(off[0] * normal[0] + off[1] * normal[1] + off[2] * normal[2]);
      if (planeDistance > 0.1) {
        score = planeDistance * 100 + distance;
      }
    } else if (!isPlanar) {
      let minSurfDist = distance;
      const pos = face.positions;
      const idx = face.indices;
      if (pos && idx && idx.length >= 3) {
        for (let ti = 0; ti + 2 < idx.length; ti += 3) {
          const i0 = idx[ti] * 3;
          const i1 = idx[ti + 1] * 3;
          const i2 = idx[ti + 2] * 3;
          const d = pointToTriangleDistance(
            target.at,
            pos[i0], pos[i0 + 1], pos[i0 + 2],
            pos[i1], pos[i1 + 1], pos[i1 + 2],
            pos[i2], pos[i2 + 1], pos[i2 + 2],
          );
          if (d < minSurfDist) minSurfDist = d;
        }
      } else if (pos && pos.length >= 9) {
        for (let vi = 0; vi + 8 < pos.length; vi += 9) {
          const d = pointToTriangleDistance(
            target.at,
            pos[vi], pos[vi + 1], pos[vi + 2],
            pos[vi + 3], pos[vi + 4], pos[vi + 5],
            pos[vi + 6], pos[vi + 7], pos[vi + 8],
          );
          if (d < minSurfDist) minSurfDist = d;
        }
      }
      if (minSurfDist < 0.5) {
        flat = minSurfDist;
        score = minSurfDist * 100 + distance * 0.01;
      } else {
        score = Math.min(distance, minSurfDist);
      }
    }
    const isFlat = flat < 0.5;
    const bestIsFlat = Boolean(best && best.flat < 0.5);
    const better =
      !best ||
      (isFlat && !bestIsFlat) ||
      (isFlat === bestIsFlat && score < best.score);
    if (better) {
      best = { name: face.faceName, distance, score, centroid, flat, signature: face.signature };
    }
  }
  // A face is found by its plane: the point lies on it even when its centre is far off.
  const onPlane = Boolean(best && best.flat < 0.5);
  if (!best || (best.distance > 10 && !onPlane)) {
    throw new Error(
      `${stepName}: could not find the face Fusion used at (${target.at.map((value: number) => value.toFixed(2)).join(', ')}). ${
        best ? `nearest Kerno face is ${best.distance.toFixed(1)} mm away` : 'the body has no faces with a signature'
      }.`,
    );
  }
  // gcad finds a face by name, or by the point given when there is no name. Hand over the
  // centre of the face that was matched, which is exact, rather than the point Fusion
  // named, which can sit nearer another face's centre.
  return {
    body: solid.bodyId,
    name: best.name,
    at: best.name ? target.at : best.centroid,
    ...(best.signature ? { signature: best.signature } : {}),
  };
}

/** The normal of a triangle mesh, from its first triangle that has an area. */
function faceNormal(positions: ArrayLike<number> | undefined): [number, number, number] | null {
  if (!positions || positions.length < 9) return null;
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const ax = positions[i + 3] - positions[i];
    const ay = positions[i + 4] - positions[i + 1];
    const az = positions[i + 5] - positions[i + 2];
    const bx = positions[i + 6] - positions[i];
    const by = positions[i + 7] - positions[i + 1];
    const bz = positions[i + 8] - positions[i + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const length = Math.hypot(nx, ny, nz);
    if (length > 1e-9) return [nx / length, ny / length, nz / length];
  }
  return null;
}

/**
 * Evaluate a Fusion length expression against the manifest's parameters to determine
 * whether it is negative. Checking `expr.startsWith('-')` is wrong for compound
 * expressions like `"-0.2 mm + 5 mm"` (which evaluates to `+4.8 mm`, not negative)
 * or `"2 mm - 5 mm"` (which evaluates to `-3 mm`, negative).
 */
function isNegativeExpression(expr: string | undefined, manifest: FusionManifest): boolean {
  const trimmed = (expr ?? '').trim();
  if (!trimmed) return false;
  try {
    const ctx: EvalContext = { variables: {} };
    for (const param of manifest.parameters ?? []) {
      try {
        ctx.variables[param.name] = evaluateExpression(param.expression, ctx);
      } catch {
        // Ignore unresolvable parameters
      }
    }
    const qty = evaluateExpression(trimmed, ctx);
    if (Number.isFinite(qty.value)) return qty.value < 0;
  } catch {
    // Fall back to leading-sign heuristic when expression cannot be evaluated statically
  }
  return trimmed.startsWith('-');
}

/** Offset faces along their normals. */
function offsetFacesCommand(
  step: FusionFacesStep,
  plan: PlannedStep,
  manifest: FusionManifest,
  ctx: ApplyContext,
): Command {
  const targets = step.faces.flatMap((face) =>
    facesForTarget(ctx.solids, face, step.name).map((hit) => ({ body: hit.body, face: hit.name, at: hit.at })),
  );
  // A negative offset pulls the face in, which removes material. gcad only shrinks a
  // face when the pull is a cut with a negative distance; a join with one is a no-op
  // that still reports success.
  const shrinking = isNegativeExpression(step.distance, manifest);
  return {
    type: 'solid.extrude',
    version: 1,
    params: {
      // One face goes in the singular slot. gcad only reads the `faces` array for two or
      // more, and with a lone entry in it the step runs as an ordinary profile extrude,
      // which grows the body instead of moving the face.
      ...(targets.length === 1 ? { face: targets[0] } : { faces: targets }),
      distance: step.distance ?? '0 mm',
      span: 'one',
      operation: shrinking ? 'cut' : 'join',
      body: targets[0]?.body ?? ctx.solids[0].bodyId,
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

/** Delete faces and heal the gap. */
function deleteFacesCommand(step: FusionFacesStep, plan: PlannedStep, ctx: ApplyContext): Command {
  const targets = step.faces.flatMap((face) =>
    facesForTarget(ctx.solids, face, step.name).map((hit) => ({ body: hit.body, faceName: hit.name, at: hit.at })),
  );
  return {
    type: 'solid.removeFaces',
    version: 1,
    params: {
      body: targets[0]?.body ?? ctx.solids[0].bodyId,
      faces: targets,
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

function sweepCommand(
  step: FusionSweepStep,
  plan: PlannedStep,
  manifest: FusionManifest,
  ctx: ApplyContext,
): Command {
  let sketchIndex = manifest.steps.findIndex(
    (item) => item.kind === 'sketch' && item.id === step.sketchStepId,
  );
  if (sketchIndex < 0 && step.sketchName) {
    sketchIndex = manifest.steps.findIndex(
      (item) => item.kind === 'sketch' && item.name === step.sketchName && (!step.component || item.component === step.component),
    );
  }
  if (sketchIndex < 0) {
    throw new Error(`${step.name}: sketch "${step.sketchName ?? step.sketchStepId}" is not in the manifest.`);
  }
  const sketchStep = manifest.steps[sketchIndex] as FusionSketchStep;
  const sketchId = sketchGcadId(sketchIndex);
  const isolated = ctx.loopsForSketch ? ctx.loopsForSketch(sketchId) : [];
  const pool =
    isolated.length > 0
      ? isolated
      : ctx.loops.filter((l) => l.sketchId === sketchId || l.sketchIds.includes(sketchId));
  const used = new Set<string>();
  const want = step.profiles[0]?.curves.map((ci) => curveGcadId(sketchIndex, ci)) ?? [];
  const matched = step.profiles[0] ? loopForProfile(pool, sketchId, want, step.profiles[0].area, used, step.profiles[0].centroid) : null;
  const loop = matched ?? pool[0];
  if (!loop) {
    throw new Error(`${step.name}: no closed profile loop found on sketch "${sketchStep.name}".`);
  }
  let profileUv = loop.uv;
  let profileLoopKey = loop.key;
  let profileHoles = loop.holes;
  const singleCurveIdx = step.profiles[0]?.curves.length === 1 ? step.profiles[0].curves[0] : undefined;
  if (singleCurveIdx !== undefined) {
    const rawCurve = sketchStep.curves[singleCurveIdx];
    const wantId = curveGcadId(sketchIndex, singleCurveIdx);
    if (
      rawCurve &&
      rawCurve.kind === 'spline' &&
      rawCurve.closed &&
      rawCurve.points.length >= 3 &&
      !loop.key.includes(wantId)
    ) {
      profileUv = rawCurve.points;
      profileLoopKey = `${sketchId}|${wantId}`;
      profileHoles = [];
    }
  }

  const f = sketchStep.frame ?? {
    origin: [0, 0, 0] as [number, number, number],
    xAxis: [1, 0, 0] as [number, number, number],
    yAxis: [0, 1, 0] as [number, number, number],
    normal: [0, 0, 1] as [number, number, number],
  };
  const frame = {
    origin: f.origin,
    x: f.xAxis,
    y: f.yAxis,
    normal: f.normal,
  };

  // Collect ordered 3D points and detect closed path.
  const pts: [number, number, number][] = [];
  for (const seg of step.segments) {
    if (seg.kind === 'line') {
      if (pts.length === 0) pts.push(seg.a);
      pts.push(seg.b);
    } else if (seg.kind === 'arc') {
      if (pts.length === 0) pts.push(seg.a);
      pts.push(seg.mid, seg.b);
    } else if (seg.kind === 'polyline') {
      for (const p of seg.points) pts.push(p);
    } else if (seg.kind === 'circle') {
      pts.push(seg.center);
    }
  }
  const isCircle = step.segments.length === 1 && step.segments[0].kind === 'circle';
  const closed =
    isCircle ||
    (pts.length >= 3 &&
      Math.hypot(
        pts[0][0] - pts[pts.length - 1][0],
        pts[0][1] - pts[pts.length - 1][1],
        pts[0][2] - pts[pts.length - 1][2],
      ) <= 0.1);

  let op: 'new_body' | 'join' | 'cut' | 'intersect' =
    step.operation === 'new' ? 'new_body' : step.operation;
  let body: string | undefined;
  if (op !== 'new_body' && step.targets && step.targets.length > 0 && ctx.solids.length > 0) {
    try {
      body = bodyForTarget(ctx.solids, step.targets[0], step.name, 'oldest', ctx.bodyComponents);
    } catch {
      if (op === 'join') op = 'new_body';
    }
  } else if (op === 'join' && ctx.solids.length === 0) {
    op = 'new_body';
  }

  return {
    type: 'solid.sweep',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      profile: {
        kind: 'sketch',
        sketchId,
        loopKey: profileLoopKey,
        frame,
        uv: profileUv,
        ...(profileHoles && profileHoles.length > 0 ? { holes: profileHoles } : {}),
      },
      path: {
        kind: 'custom',
        segments: step.segments,
        points: pts,
        closed,
      },
      operation: op,
      ...(body ? { body } : {}),
    },
  };
}

function axisRefForDir(dir: [number, number, number], bodyId: string): Record<string, unknown> {
  const [x, y, z] = dir;
  if (Math.abs(x) > 0.999 && Math.abs(y) < 1e-3 && Math.abs(z) < 1e-3) {
    return x >= 0 ? { kind: 'datum', axis: 'x' } : { kind: 'edge', body: bodyId, edgeName: '', start: [0, 0, 0], end: dir };
  }
  if (Math.abs(y) > 0.999 && Math.abs(x) < 1e-3 && Math.abs(z) < 1e-3) {
    return y >= 0 ? { kind: 'datum', axis: 'y' } : { kind: 'edge', body: bodyId, edgeName: '', start: [0, 0, 0], end: dir };
  }
  if (Math.abs(z) > 0.999 && Math.abs(x) < 1e-3 && Math.abs(y) < 1e-3) {
    return z >= 0 ? { kind: 'datum', axis: 'z' } : { kind: 'edge', body: bodyId, edgeName: '', start: [0, 0, 0], end: dir };
  }
  return { kind: 'edge', body: bodyId, edgeName: '', start: [0, 0, 0], end: dir };
}

function patternRectCommand(step: FusionPatternRectStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to pattern yet. Run the steps before it first.`);
  }
  const bodies = [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'oldest', ctx.bodyComponents)))];
  const hostId = bodies[0];
  return {
    type: 'solid.patternRect',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      type: 'bodies',
      bodies,
      axis1: axisRefForDir(step.dir1, hostId),
      count1: step.count1,
      distance1: step.distance1,
      spacingType1: step.spacingType,
      directionType1: step.symmetric1 ? 'symmetric' : 'oneSide',
      ...(step.dir2
        ? {
            axis2: axisRefForDir(step.dir2, hostId),
            count2: step.count2 ?? '1',
            distance2: step.distance2 ?? '0 mm',
            spacingType2: step.spacingType,
            directionType2: step.symmetric2 ? 'symmetric' : 'oneSide',
          }
        : {}),
      operation: 'newBody',
    },
  };
}

function moveCommand(step: FusionMoveStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to move yet. Run the steps before it first.`);
  }
  const [tx, ty, tz] = step.translation;
  const [rx, ry, rz] = step.rotation;
  if (step.faces && step.faces.length > 0) {
    const resolvedFaces = step.faces.map((face) => {
      const hit = faceForTarget(ctx.solids, face, step.name);
      return { body: hit.body, faceName: hit.name, at: hit.at };
    });
    return {
      type: 'solid.move',
      version: 1,
      params: {
        target: 'faces',
        faces: resolvedFaces,
        body: resolvedFaces[0]?.body ?? ctx.solids[0].bodyId,
        tx: mmText(tx),
        ty: mmText(ty),
        tz: mmText(tz),
        rx: degText(rx),
        ry: degText(ry),
        rz: degText(rz),
        ...(step.pivot ? { pivot: step.pivot } : {}),
        id: featureGcadId(plan.index),
        name: step.name,
      },
    };
  }
  const bodies = step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'newest', ctx.bodyComponents));
  const unique = [...new Set(bodies)];
  return {
    type: 'solid.move',
    version: 1,
    params: {
      target: 'body',
      bodies: unique,
      body: unique[0],
      tx: mmText(tx),
      ty: mmText(ty),
      tz: mmText(tz),
      rx: degText(rx),
      ry: degText(ry),
      rz: degText(rz),
      ...(step.pivot ? { pivot: step.pivot } : {}),
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

function revolveCommand(step: FusionRevolveStep, plan: PlannedStep, manifest: FusionManifest, ctx: ApplyContext): Command {
  const sketchIndex = manifest.steps.findIndex((item) => item.id === step.sketchStepId);
  if (sketchIndex < 0) {
    throw new Error(`${step.name}: sketch ${step.sketchName} was not in the manifest.`);
  }
  const sketchId = sketchGcadId(sketchIndex);
  const isolated = ctx.loopsForSketch ? ctx.loopsForSketch(sketchId) : [];
  const usedLoops = new Set<string>();
  const profiles = step.profiles.map((profile, at) => {
    const want = profile.curves.map((curve) => curveGcadId(sketchIndex, curve));
    const wanted = [...uniqueIds(want)].sort(byIndexOrder).join(',');
    const sketchLoops =
      isolated.length > 0
        ? isolated
        : ctx.loops.filter((item) => item.sketchId === sketchId);
    const ownExact = pickExactLoop(sketchLoops, wanted, profile.area, usedLoops, profile.centroid);
    const ownByArea =
      !ownExact && profile.area !== undefined
        ? sketchLoops
            .filter((item) => !usedLoops.has(item.key))
            .map((item) => {
              let area2 = 0;
              for (let i = 0; i < item.uv.length; i += 1) {
                const a = item.uv[i];
                const b = item.uv[(i + 1) % item.uv.length];
                area2 += a[0] * b[1] - b[0] * a[1];
              }
              return { item, cDist: centroidDist(item, profile.centroid), err: Math.abs(Math.abs(area2) * 0.5 - profile.area!) };
            })
            .sort((a, b) => (profile.centroid ? a.cDist - b.cDist : 0) || a.err - b.err)
            .find((c) => c.err <= Math.max(0.05 * profile.area!, 0.05))?.item
        : undefined;
    const loop = ownExact ?? ownByArea ?? loopForProfile(ctx.loops, sketchId, want, profile.area, usedLoops, profile.centroid);
    if (loop) usedLoops.add(loop.key);
    if (!loop) {
      throw new Error(`${step.name}: profile ${at + 1} is not a closed loop in Kerno on ${step.sketchName}.`);
    }
    const own = [...loop.lineIds].filter((id) => want.includes(id));
    const foreign = [...new Set(
      loop.lineIds
        .map((id) => {
          const match = id.match(/^fus_s(\d+)_c\d+$/);
          return match ? Number(match[1]) : null;
        })
        .filter((index): index is number => index !== null && index !== sketchIndex),
    )].map((index) => sketchGcadId(index));
    return {
      sketch: sketchId,
      lines: foreign.length > 0 ? [...loop.lineIds] : own.length >= 2 ? own : [...loop.lineIds],
      ...(foreign.length > 0 ? { sketches: foreign } : {}),
      ...(loop.uv.length >= 3 ? { at: interiorPoint(loop) } : {}),
      plane: loop.plane,
      ...(loop.placement ? { placement: loop.placement } : {}),
    };
  });

  // Resolve revolve axis (datum, sketch line, or generic 3D axis line via edge ref)
  let axis: Record<string, unknown>;
  if (step.axis.datum) {
    axis = { kind: 'datum', id: `dat_axis_${step.axis.datum}` };
  } else if (step.axis.sketchStepId && step.axis.curveIndex !== undefined) {
    const axSkIdx = manifest.steps.findIndex((item) => item.id === step.axis.sketchStepId);
    if (axSkIdx >= 0) {
      axis = {
        kind: 'sketchLine',
        sketchId: sketchGcadId(axSkIdx),
        lineId: curveGcadId(axSkIdx, step.axis.curveIndex),
        start: step.axis.origin,
        end: step.axis.end,
      };
    } else {
      axis = { kind: 'edge', body: '', edgeName: '', start: step.axis.origin, end: step.axis.end };
    }
  } else {
    axis = { kind: 'edge', body: '', edgeName: '', start: step.axis.origin, end: step.axis.end };
  }

  let effectiveOperation = step.operation;
  let body: string | undefined;
  if (effectiveOperation === 'join' && ctx.solids.length === 0) {
    effectiveOperation = 'new';
  }
  if (effectiveOperation !== 'new' && step.targets && step.targets.length > 0) {
    try {
      body = bodyForTarget(ctx.solids, step.targets[0], step.name, 'oldest', ctx.bodyComponents);
    } catch (err) {
      if (effectiveOperation === 'join') {
        effectiveOperation = 'new';
      } else {
        throw err;
      }
    }
  }

  return {
    type: 'solid.revolve',
    version: 1,
    params: {
      profiles,
      axis,
      angle: step.angle,
      ...(step.span === 'two' && step.angle2 ? { angle2: step.angle2 } : {}),
      span: step.span,
      operation: effectiveOperation,
      ...(body ? { body } : {}),
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

function primitiveTargetParams(
  step: { operation: 'new' | 'join' | 'cut' | 'intersect'; targets?: FusionMoveTarget[] },
  ctx: ApplyContext,
): { operation: 'new_body' | 'join' | 'cut' | 'intersect'; body?: string; targets?: string[] } {
  const operation = step.operation === 'new' ? 'new_body' : step.operation;
  let targetBodyIds: string[] = [];
  if (operation !== 'new_body' && step.targets && step.targets.length > 0 && ctx.solids.length > 0) {
    targetBodyIds = [
      ...new Set(
        step.targets
          .map((t) => matchBodyIdForTarget(ctx.solids, t, 'oldest', ctx.bodyComponents))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
  }
  const effectiveOp =
    operation === 'join' && ctx.solids.length === 0 ? 'new_body' : operation;
  return {
    operation: effectiveOp,
    ...(targetBodyIds.length === 1 ? { body: targetBodyIds[0] } : {}),
    ...(targetBodyIds.length > 0 ? { targets: targetBodyIds } : {}),
  };
}

function planeFromOriginNormal(
  origin: [number, number, number],
  normal: [number, number, number],
  xAxis?: [number, number, number],
  yAxis?: [number, number, number],
): {
  kind: 'construction';
  origin: [number, number, number];
  x: [number, number, number];
  y: [number, number, number];
  normal: [number, number, number];
} {
  const nLen = Math.hypot(normal[0], normal[1], normal[2]);
  const n: [number, number, number] = nLen > 1e-9 ? [normal[0] / nLen, normal[1] / nLen, normal[2] / nLen] : [0, 0, 1];
  if (xAxis && yAxis) {
    const xLen = Math.hypot(xAxis[0], xAxis[1], xAxis[2]);
    const yLen = Math.hypot(yAxis[0], yAxis[1], yAxis[2]);
    if (xLen > 1e-9 && yLen > 1e-9) {
      return {
        kind: 'construction',
        origin,
        x: [xAxis[0] / xLen, xAxis[1] / xLen, xAxis[2] / xLen],
        y: [yAxis[0] / yLen, yAxis[1] / yLen, yAxis[2] / yLen],
        normal: n,
      };
    }
  }
  const ref: [number, number, number] = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let ux = ref[1] * n[2] - ref[2] * n[1];
  let uy = ref[2] * n[0] - ref[0] * n[2];
  let uz = ref[0] * n[1] - ref[1] * n[0];
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const vx = n[1] * uz - n[2] * uy;
  const vy = n[2] * ux - n[0] * uz;
  const vz = n[0] * uy - n[1] * ux;
  return {
    kind: 'construction',
    origin,
    x: [ux, uy, uz],
    y: [vx, vy, vz],
    normal: n,
  };
}

function pathPointsAndClosed(segments: FusionSweepPathSegment[]): {
  points: [number, number, number][];
  closed: boolean;
} {
  const pts: [number, number, number][] = [];
  for (const seg of segments) {
    if (seg.kind === 'line') {
      if (pts.length === 0) pts.push(seg.a);
      pts.push(seg.b);
    } else if (seg.kind === 'arc') {
      if (pts.length === 0) pts.push(seg.a);
      pts.push(seg.mid, seg.b);
    } else if (seg.kind === 'polyline') {
      for (const p of seg.points) pts.push(p);
    } else if (seg.kind === 'circle') {
      pts.push(seg.center);
    }
  }
  const isCircle = segments.length === 1 && segments[0].kind === 'circle';
  const closed =
    isCircle ||
    (pts.length >= 3 &&
      Math.hypot(
        pts[0][0] - pts[pts.length - 1][0],
        pts[0][1] - pts[pts.length - 1][1],
        pts[0][2] - pts[pts.length - 1][2],
      ) <= 0.1);
  return { points: pts, closed };
}

function sphereCommand(step: FusionSphereStep, plan: PlannedStep, ctx: ApplyContext): Command {
  return {
    type: 'solid.sphere',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      center: step.center,
      diameter: step.diameter,
      ...primitiveTargetParams(step, ctx),
    },
  };
}

function boxCommand(step: FusionBoxStep, plan: PlannedStep, ctx: ApplyContext): Command {
  return {
    type: 'solid.box',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      corner: step.corner,
      plane: planeFromOriginNormal(step.corner, step.normal, step.xAxis, step.yAxis),
      length: step.length,
      width: step.width,
      height: step.height,
      ...primitiveTargetParams(step, ctx),
    },
  };
}

function cylinderCommand(step: FusionCylinderStep, plan: PlannedStep, ctx: ApplyContext): Command {
  return {
    type: 'solid.cylinder',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      center: step.center,
      plane: planeFromOriginNormal(step.center, step.normal),
      diameter: step.diameter,
      height: step.height,
      ...primitiveTargetParams(step, ctx),
    },
  };
}

function torusCommand(step: FusionTorusStep, plan: PlannedStep, ctx: ApplyContext): Command {
  return {
    type: 'solid.torus',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      center: step.center,
      plane: planeFromOriginNormal(step.center, step.normal),
      diameter: step.diameter,
      thickness: step.thickness,
      ...primitiveTargetParams(step, ctx),
    },
  };
}

function pipeCommand(step: FusionPipeStep, plan: PlannedStep, ctx: ApplyContext): Command {
  const { points, closed } = pathPointsAndClosed(step.segments);
  return {
    type: 'solid.pipe',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      path: {
        kind: 'custom',
        segments: step.segments,
        points,
        closed,
      },
      sectionSize: step.sectionSize,
      section: step.section,
      hollow: step.hollow,
      ...(step.wallThickness ? { wallThickness: step.wallThickness } : {}),
      ...(step.distance !== undefined ? { distance: step.distance } : {}),
      ...primitiveTargetParams(step, ctx),
    },
  };
}

function coilCommand(step: FusionCoilStep, plan: PlannedStep, ctx: ApplyContext): Command {
  return {
    type: 'solid.coil',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      center: step.center,
      plane: planeFromOriginNormal(step.center, step.normal),
      diameter: step.diameter,
      height: step.height,
      revolutions: step.revolutions,
      sectionSize: step.sectionSize,
      section: step.section,
      ...(step.angle !== undefined ? { angle: step.angle } : {}),
      ...primitiveTargetParams(step, ctx),
    },
  };
}

function patternCircCommand(
  step: FusionPatternCircStep,
  plan: PlannedStep,
  manifest: FusionManifest,
  ctx: ApplyContext,
): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to pattern yet. Run the steps before it first.`);
  }
  const hasFaces = Boolean(step.faces && step.faces.length > 0 && step.targets.length === 0);
  const bodies = hasFaces
    ? []
    : [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'oldest', ctx.bodyComponents)))];
  const faces = hasFaces
    ? (step.faces ?? []).map((face) => {
        const hit = faceForTarget(ctx.solids, face, step.name, ctx.bodyComponents);
        return {
          body: hit.body,
          faceName: hit.name,
          at: hit.at,
          ...(hit.signature ? { signature: hit.signature } : {}),
        };
      })
    : [];
  const hostId = bodies[0] ?? faces[0]?.body ?? ctx.solids[0].bodyId;

  let axis: Record<string, unknown>;
  if (step.axis.datum) {
    axis = { kind: 'datum', axis: step.axis.datum };
  } else if (step.axis.sketchStepId && step.axis.curveIndex !== undefined) {
    const axSkIdx = manifest.steps.findIndex((item) => item.id === step.axis.sketchStepId);
    if (axSkIdx >= 0) {
      axis = {
        kind: 'sketchLine',
        sketchId: sketchGcadId(axSkIdx),
        lineId: curveGcadId(axSkIdx, step.axis.curveIndex),
        start: step.axis.origin,
        end: step.axis.end,
      };
    } else {
      axis = { kind: 'edge', body: hostId, edgeName: '', start: step.axis.origin, end: step.axis.end };
    }
  } else {
    axis = { kind: 'edge', body: hostId, edgeName: '', start: step.axis.origin, end: step.axis.end };
  }

  return {
    type: 'solid.patternCirc',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      type: hasFaces ? 'faces' : 'bodies',
      ...(hasFaces ? { faces } : { bodies }),
      axis,
      count: step.count,
      angle: step.angle,
      patternType: step.patternType,
      operation: step.operation,
    },
  };
}

function shellCommand(step: FusionShellStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to shell yet. Run the steps before it first.`);
  }
  const body = bodyForTarget(ctx.solids, step.body, step.name, 'oldest', ctx.bodyComponents);
  const openings = step.openings.map((face) => {
    const hit = faceForTarget(ctx.solids, face, step.name, ctx.bodyComponents, body);
    return {
      kind: 'topo' as const,
      body: hit.body,
      name: hit.name,
      ...(hit.signature ? { signature: hit.signature } : {}),
      policy: 'best' as const,
    };
  });
  return {
    type: 'solid.shell',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      body,
      thickness: step.thickness,
      openings,
    },
  };
}

function draftCommand(step: FusionDraftStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to draft yet. Run the steps before it first.`);
  }
  const body = bodyForTarget(ctx.solids, step.body, step.name, 'oldest', ctx.bodyComponents);
  const faces = step.faces.map((face) => {
    const hit = faceForTarget(ctx.solids, face, step.name, ctx.bodyComponents, body);
    return {
      kind: 'topo' as const,
      body: hit.body,
      name: hit.name,
      ...(hit.signature ? { signature: hit.signature } : {}),
      policy: 'best' as const,
    };
  });

  let pullPlane: Record<string, unknown>;
  let pullFace: Record<string, unknown> | undefined;
  const pp = step.pullPlane;
  if (pp.kind === 'origin' && pp.name) {
    const id =
      pp.name === 'XZ' ? 'dat_plane_xz' : pp.name === 'YZ' ? 'dat_plane_yz' : 'dat_plane_xy';
    pullPlane = { kind: 'datum', id };
  } else if (pp.kind === 'face' && pp.at) {
    const hit = faceForTarget(
      ctx.solids,
      { at: pp.at, normal: pp.normal, body: pp.body },
      step.name,
      ctx.bodyComponents,
      body,
    );
    pullPlane = { kind: 'face', body: hit.body, name: hit.name };
    pullFace = {
      kind: 'topo',
      body: hit.body,
      name: hit.name,
      ...(hit.signature ? { signature: hit.signature } : {}),
      policy: 'best',
    };
  } else {
    pullPlane = {
      kind: 'plane',
      origin: pp.origin ?? pp.at ?? [0, 0, 0],
      normal: pp.normal ?? [0, 0, 1],
    };
  }

  return {
    type: 'solid.draft',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      body,
      pullPlane,
      ...(pullFace ? { pullFace } : {}),
      faces,
      direction: step.direction,
      angle: step.angle,
      ...(step.angle2 ? { angle2: step.angle2 } : {}),
      tangentChain: step.tangentChain,
    },
  };
}

function holeCommand(step: FusionHoleStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body for the hole yet. Run the steps before it first.`);
  }
  const body = bodyForTarget(ctx.solids, step.body, step.name, 'oldest', ctx.bodyComponents);
  const hit = faceForTarget(
    ctx.solids,
    { at: step.at, normal: step.normal, body: step.body },
    step.name,
    ctx.bodyComponents,
    body,
  );
  const parsedDia = Number.parseFloat(step.diameter);
  const presetSize: 'M2' | 'M3' | 'M4' | 'M5' =
    Number.isFinite(parsedDia) && parsedDia <= 2.5
      ? 'M2'
      : Number.isFinite(parsedDia) && parsedDia <= 3.5
        ? 'M3'
        : Number.isFinite(parsedDia) && parsedDia <= 4.5
          ? 'M4'
          : 'M5';
  return {
    type: 'solid.hole',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      size: presetSize,
      kind: step.holeKind,
      depthMode: step.depthMode,
      ...(step.depthMode === 'blind' && step.depth ? { depth: step.depth } : {}),
      diameter: step.diameter,
      ...(step.drillPoint ? { drillPoint: step.drillPoint } : {}),
      body,
      placement: 'face',
      at: step.at,
      normal: step.normal,
      face: {
        kind: 'topo',
        body: hit.body,
        name: hit.name,
        ...(hit.signature ? { signature: hit.signature } : {}),
        policy: 'best',
      },
    },
  };
}

function resolveThreadCatalog(step: FusionThreadStep): {
  series: ThreadSeries;
  size: string;
  pitch?: number;
} {
  const t = (step.threadType || '').toLowerCase();
  const desig = (step.designation || '').trim();
  const series: ThreadSeries =
    t.includes('unf') || /\bunf\b/i.test(desig)
      ? 'unf'
      : t.includes('unc') || t.includes('unified') || t.includes('ansi') || /\bunc\b/i.test(desig)
        ? 'unc'
        : 'metric';
  const rawSize = (step.size || '').trim();
  const candidates: string[] = [];
  if (rawSize) candidates.push(rawSize);
  if (series === 'metric' && rawSize && /^\d+(\.\d+)?$/.test(rawSize)) {
    candidates.unshift(`M${rawSize}`);
  }
  if (desig) {
    const firstToken = desig.split(/\s+/)[0];
    if (firstToken) {
      candidates.push(firstToken);
      const beforeX = firstToken.split(/[x×]/i)[0];
      if (beforeX) candidates.push(beforeX);
    }
  }
  for (const c of candidates) {
    if (threadSizeSpec(series, c)) {
      return {
        series,
        size: c,
        ...(step.pitch && step.pitch > 0 ? { pitch: step.pitch } : {}),
      };
    }
  }
  const fallbackSize = rawSize || (series === 'metric' ? 'M6' : series === 'unf' ? '1/4-28' : '1/4-20');
  const fallbackPitch =
    step.pitch && step.pitch > 0 ? step.pitch : series === 'metric' ? 1.0 : 25.4 / 20;
  return { series, size: fallbackSize, pitch: fallbackPitch };
}

function threadCommand(step: FusionThreadStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to thread yet. Run the steps before it first.`);
  }
  const body = bodyForTarget(ctx.solids, step.body, step.name, 'oldest', ctx.bodyComponents);
  const hit = faceForTarget(ctx.solids, step.face, step.name, ctx.bodyComponents, body);
  const spec = resolveThreadCatalog(step);
  return {
    type: 'solid.thread',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      series: spec.series,
      size: spec.size,
      ...(spec.pitch !== undefined ? { pitch: spec.pitch } : {}),
      side: step.isInternal ? 'internal' : 'external',
      hand: step.isRightHanded ? 'right' : 'left',
      modeled: step.modeled,
      fullLength: step.fullLength,
      ...(!step.fullLength && step.length ? { length: step.length } : {}),
      ...(step.offset ? { offset: step.offset } : {}),
      body,
      face: {
        kind: 'topo',
        body: hit.body,
        name: hit.name,
        ...(hit.signature ? { signature: hit.signature } : {}),
        policy: 'best',
      },
    },
  };
}

function scaleCommand(step: FusionScaleStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to scale yet. Run the steps before it first.`);
  }
  const bodies = [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'oldest', ctx.bodyComponents)))];
  return {
    type: 'solid.scale',
    version: 1,
    params: {
      id: featureGcadId(plan.index),
      name: step.name,
      bodies,
      mode: step.mode,
      ...(step.mode === 'uniform'
        ? { factor: step.factor ?? '1' }
        : { sx: step.sx ?? '1', sy: step.sy ?? '1', sz: step.sz ?? '1' }),
      anchor: step.anchor,
      ...(step.anchor === 'point' && step.point ? { point: step.point } : {}),
    },
  };
}

function constructionPlaneCommands(
  step: FusionConstructionPlaneStep,
  plan: PlannedStep,
  knownParams?: Set<string>,
): Command[] {
  const id = featureGcadId(plan.index);
  const originDatum =
    step.basePlaneName === 'XY'
      ? ('dat_plane_xy' as const)
      : step.basePlaneName === 'XZ'
        ? ('dat_plane_xz' as const)
        : step.basePlaneName === 'YZ'
          ? ('dat_plane_yz' as const)
          : null;
  const datumNormal: [number, number, number] | null =
    originDatum === 'dat_plane_xy'
      ? [0, 0, 1]
      : originDatum === 'dat_plane_xz'
        ? [0, 1, 0]
        : originDatum === 'dat_plane_yz'
          ? [1, 0, 0]
          : null;
  const base =
    originDatum && step.offsetMm !== undefined && Number.isFinite(step.offsetMm)
      ? { kind: 'datum' as const, id: originDatum }
      : {
          kind: 'construction' as const,
          planeId: `fus_ref_${id}`,
          origin: step.origin,
          normal: step.normal,
          ...(step.yAxis ? { up: step.yAxis } : {}),
        };
  let distance = '0 mm';
  if (originDatum && datumNormal && step.offsetMm !== undefined && Number.isFinite(step.offsetMm)) {
    const signedOffset =
      step.origin[0] * datumNormal[0] + step.origin[1] * datumNormal[1] + step.origin[2] * datumNormal[2];
    const flipped = Math.abs(step.offsetMm) > 1e-6 && signedOffset * step.offsetMm < 0;
    if (step.offsetExpr) {
      const sanitized = sanitizeDimExpr(step.offsetExpr, Math.abs(step.offsetMm), false, knownParams);
      distance = flipped ? `-(${sanitized})` : sanitized;
    } else {
      distance = mmText(flipped ? -step.offsetMm : step.offsetMm);
    }
  }
  const planeDisplayName = step.component ? `${step.component} / ${step.name}` : step.name;
  const cmds: Command[] = [
    {
      type: 'construction.offsetPlane.create',
      version: 1,
      params: {
        id,
        name: planeDisplayName,
        base,
        distance,
      },
      meta: { source: 'macro', label: planeDisplayName },
    },
  ];
  if (step.visible === false) {
    cmds.push({
      type: 'feature.setVisibility',
      version: 1,
      params: { id, visible: false },
      meta: { source: 'macro', label: `Hide ${step.name}` },
    });
  }
  return cmds;
}

/** The commands one planned step dispatches. Throws one sentence a person can read. */
export function commandsFor(
  planned: PlannedStep,
  manifest: FusionManifest,
  ctx: ApplyContext,
  overrides?: { distance?: string },
): Command[] {
  const step: FusionStep | undefined = manifest.steps[planned.index];
  if (!step) throw new Error(`Step ${planned.index + 1} is not in the manifest.`);
  if (planned.build.kind === 'unsupported') throw new Error(planned.build.reason);
  if (planned.build.kind === 'commands') return planned.build.commands;

  const commands = ((): Command[] => {
    if (step.kind === 'sketch') throw new Error(`${step.name}: a sketch needs no resolve.`);
    if (isUnsupportedStep(step)) throw new Error(step.reason);
    if (step.type === 'extrude') return extrudeCommands(step, planned, manifest, ctx);
    if (step.type === 'revolve') return [revolveCommand(step, planned, manifest, ctx)];
    if (step.type === 'scale') return [scaleCommand(step, planned, ctx)];
    if (step.type === 'sphere') return [sphereCommand(step, planned, ctx)];
    if (step.type === 'box') return [boxCommand(step, planned, ctx)];
    if (step.type === 'cylinder') return [cylinderCommand(step, planned, ctx)];
    if (step.type === 'torus') return [torusCommand(step, planned, ctx)];
    if (step.type === 'pipe') return [pipeCommand(step, planned, ctx)];
    if (step.type === 'coil') return [coilCommand(step, planned, ctx)];
    if (step.type === 'patternCirc') return [patternCircCommand(step, planned, manifest, ctx)];
    if (step.type === 'shell') return [shellCommand(step, planned, ctx)];
    if (step.type === 'draft') return [draftCommand(step, planned, ctx)];
    if (step.type === 'hole') return [holeCommand(step, planned, ctx)];
    if (step.type === 'thread') return [threadCommand(step, planned, ctx)];
    if (step.type === 'fillet') return filletCommands(step, planned, ctx);
    if (step.type === 'move' || step.type === 'moveface') return [moveCommand(step, planned, ctx)];
    if (step.type === 'copypastebody') return [copyBodyCommand(step, planned, ctx)];
    if (step.type === 'remove') return removeBodyCommands(step, planned, ctx);
    if (step.type === 'offsetfaces') return [offsetFacesCommand(step, planned, manifest, ctx)];
    if (step.type === 'deleteface') return [deleteFacesCommand(step, planned, ctx)];
    if (step.type === 'combine') return [combineCommand(step, planned, ctx)];
    if (step.type === 'splitBody') {
      const planeName = step.tool.kind === 'plane' ? step.tool.name : undefined;
      const idx = planeName
        ? manifest.steps.findIndex(
            (s, i) => i < planned.index && s.kind === 'feature' && s.type === 'constructionPlane' && s.name === planeName,
          )
        : -1;
      return [
        splitCommand(step, planned, ctx),
        ...(idx >= 0
          ? [{ type: 'feature.setVisibility' as const, version: 1 as const, params: { id: featureGcadId(idx), visible: false }, meta: { source: 'macro' as const, label: `Hide ${planeName}` } }]
          : []),
      ];
    }
    if (step.type === 'mirror') {
      const planeName = step.plane.kind === 'plane' ? step.plane.name : undefined;
      const idx = planeName
        ? manifest.steps.findIndex(
            (s, i) => i < planned.index && s.kind === 'feature' && s.type === 'constructionPlane' && s.name === planeName,
          )
        : -1;
      return [
        mirrorCommand(step, planned, manifest, ctx),
        ...(idx >= 0
          ? [{ type: 'feature.setVisibility' as const, version: 1 as const, params: { id: featureGcadId(idx), visible: false }, meta: { source: 'macro' as const, label: `Hide ${planeName}` } }]
          : []),
      ];
    }
    if (step.type === 'sweep') return [sweepCommand(step, planned, manifest, ctx)];
    if (step.type === 'loft') return [loftCommand(step, planned, manifest, ctx)];
    if (step.type === 'patternRect') return [patternRectCommand(step, planned, ctx)];
    if (step.type === 'constructionPlane') {
      const knownParams = new Set(manifest.parameters.map((p) => p.name.toLowerCase()));
      return constructionPlaneCommands(step, planned, knownParams);
    }
    if (step.type === 'chamfer') return chamferCommands(step, planned, ctx);
    throw new Error(`${step.name}: ${step.type} has no Kerno equivalent yet.`);
  })();

  // A retry after a refused cut: same step, one distance.
  if (overrides?.distance) {
    return commands.map((command) => {
      const params = command.params as Record<string, unknown>;
      if (command.type === 'solid.extrude') return { ...command, params: { ...params, distance: overrides.distance } };
      if (command.type === 'solid.chamfer') {
        return {
          ...command,
          params: {
            ...params,
            distance1: overrides.distance,
            ...(params.distance2 !== undefined ? { distance2: overrides.distance } : {}),
          },
        };
      }
      if (command.type === 'solid.fillet') return { ...command, params: { ...params, radius: overrides.distance } };
      return command;
    });
  }
  return commands;
}
