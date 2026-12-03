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
import type { TessellatedSolid } from '../kernel/adapter';
import type { SketchLoop } from '../sketch/loops';
import {
  isUnsupportedStep,
  parameterUnitKind,
  type FusionBodiesStep,
  type FusionChamferStep,
  type FusionCurve,
  type FusionEdgeTarget,
  type FusionExtrudeStep,
  type FusionCombineStep,
  type FusionSplitStep,
  type FusionMirrorStep,
  type FusionFacesStep,
  type FusionFaceTarget,
  type FusionFilletStep,
  type FusionManifest,
  type FusionMoveStep,
  type FusionMoveTarget,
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

/** A sketch is one create plus one command per curve, so a sketch is one undo step. */
export function sketchCommands(step: FusionSketchStep, stepIndex: number): Command[] {
  const placement = placementOf(step.frame);
  const create: Command = {
    type: 'sketch.create',
    version: 1,
    params: {
      id: sketchGcadId(stepIndex),
      name: step.name,
      plane: 'xy',
      ...(placement ? { placement } : {}),
    },
  };
  const curves = step.curves
    .map((curve, curveIndex) => ({ curve, curveIndex }))
    .filter(({ curve }) => !(curve.kind === 'line' && Math.hypot(curve.end[0] - curve.start[0], curve.end[1] - curve.start[1]) <= 1e-9))
    .map(({ curve, curveIndex }) => curveCommand(stepIndex, curve, curveIndex));
  return [create, ...curves];
}

export function planManifest(manifest: FusionManifest): PlannedStep[] {
  return manifest.steps.map((step, index): PlannedStep => {
    const base = { index, stepId: step.id, label: step.name, type: step.kind === 'sketch' ? 'sketch' : step.type };
    if (isUnsupportedStep(step)) {
      return { ...base, build: { kind: 'unsupported', reason: step.reason } };
    }
    if (step.kind === 'sketch') {
      const notes = [
        ...(step.partial ? [step.partial] : []),
        ...(step.curves.length === 0 ? ['This sketch has no lines, arcs, or circles.'] : []),
      ];
      return {
        ...base,
        build: { kind: 'commands', commands: sketchCommands(step, index) },
        ...(notes.length ? { note: notes.join(' ') } : {}),
      };
    }
    if (step.type === 'extrude') {
      const notes = [
        ...(step.note ? [step.note] : []),
        ...(step.span === 'symmetric'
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
    if (step.type === 'move') {
      return {
        ...base,
        build: { kind: 'resolve', because: 'the bodies are matched to gcad geometry' },
        ...(step.note ? { note: step.note } : {}),
      };
    }
    return { ...base, build: { kind: 'resolve', because: 'the edges are matched to gcad geometry' } };
  });
}

/** Parameters are one transaction, applied before the first step. */
export function parameterCommands(manifest: FusionManifest): Command[] {
  return manifest.parameters.map((parameter) => ({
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
  /** gcad's own closed regions, from `documentLoops(doc, true)`. */
  loops: SketchLoop[];
  /** Regions built from one sketch alone, before other sketches on the plane chop it up. */
  loopsForSketch?: (sketchId: string) => SketchLoop[];
  solids: TessellatedSolid[];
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

function loopForProfile(
  loops: SketchLoop[],
  sketchId: string,
  want: string[],
  area?: number,
  usedLoops?: Set<SketchLoop>,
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
  const isUnused = (loop: SketchLoop): boolean => !usedLoops || !usedLoops.has(loop);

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
  const exact =
    candidates.find(
      (loop) => isUnused(loop) && [...uniqueIds(loopIdSet(loop))].sort(byIndexOrder).join(',') === wanted,
    ) ??
    candidates.find(
      (loop) => [...uniqueIds(loopIdSet(loop))].sort(byIndexOrder).join(',') === wanted,
    );
  if (exact) return exact;

  // Curve lists cannot describe a region when two of the sketch's curves lie on top of
  // each other: Fusion's profile uses one and gcad's region uses the other. The area
  // can, and it does not care how the boundary was chopped up. When multiple regions
  // share the same area (e.g. twin symmetric slots), prefer unused regions and higher
  // curve-ID overlap with the profile's requested curves.
  if (typeof area === 'number' && area > 0) {
    const scored = candidates
      .map((loop) => ({
        loop,
        unused: isUnused(loop) ? 1 : 0,
        overlap: overlapScore(loop),
        delta: Math.abs(regionArea(loop) - area) / area,
      }))
      .filter((entry) => entry.delta <= 0.02)
      .sort((a, b) => b.unused - a.unused || b.overlap - a.overlap || a.delta - b.delta);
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

function extrudeCommand(step: FusionExtrudeStep, plan: PlannedStep, manifest: FusionManifest, ctx: ApplyContext): Command {
  const sketchIndex = manifest.steps.findIndex((item) => item.id === step.sketchStepId);
  if (sketchIndex < 0) {
    throw new Error(`${step.name}: the sketch it extrudes ("${step.sketchName}") is not in the timeline.`);
  }
  const sketchId = sketchGcadId(sketchIndex);
  const usedLoops = new Set<SketchLoop>();
  const profiles = step.profiles.map((profile, at) => {
    const want = profile.curves.map((curve) => curveGcadId(sketchIndex, curve));
    const wantSet = new Set(want);
    const isolated = ctx.loopsForSketch ? ctx.loopsForSketch(sketchId) : [];
    const wanted = [...uniqueIds(want)].sort(byIndexOrder).join(',');
    const overlapCount = (item: SketchLoop): number => {
      let hits = 0;
      for (const id of uniqueIds(loopIdSet(item))) {
        if (wantSet.has(id)) hits += 1;
      }
      return hits;
    };
    const ownExact =
      isolated.find(
        (item) => !usedLoops.has(item) && [...uniqueIds(loopIdSet(item))].sort(byIndexOrder).join(',') === wanted,
      ) ??
      isolated.find(
        (item) => [...uniqueIds(loopIdSet(item))].sort(byIndexOrder).join(',') === wanted,
      );
    const ownByArea =
      !ownExact && typeof profile.area === 'number' && profile.area > 0
        ? isolated
            .map((item) => ({
              item,
              unused: usedLoops.has(item) ? 0 : 1,
              overlap: overlapCount(item),
              delta: Math.abs(regionArea(item) - profile.area!) / profile.area!,
            }))
            .filter((entry) => entry.delta <= 0.02)
            .sort((a, b) => b.unused - a.unused || b.overlap - a.overlap || a.delta - b.delta)[0]?.item
        : undefined;
    const loop = ownExact ?? ownByArea ?? loopForProfile(ctx.loops, sketchId, want, profile.area, usedLoops);
    if (loop) usedLoops.add(loop);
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

    return {
      sketch: sketchId,
      lines: foreign.length > 0 ? [...loop.lineIds] : own.length >= 3 ? own : [...loop.lineIds],
      ...(foreign.length > 0 ? { sketches: foreign } : {}),
      plane: loop.plane,
      ...(loop.placement ? { placement: loop.placement } : {}),
    };
  });

  // Fusion's symmetric distance is the total width. gcad's is the reach each way.
  const distance =
    step.span === 'symmetric' ? `(${step.distance}) / 2` : step.distance;

  // A join or cut belongs to the body (or bodies) Fusion put it in, not to whichever body
  // gcad happened to make last. Multi-body cuts pass all target body IDs so every target is cut.
  let body: string | undefined;
  let bodies: string[] | undefined;
  if (step.operation !== 'new' && step.targets && step.targets.length > 0) {
    const resolved = Array.from(
      new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'oldest'))),
    );
    body = resolved[0];
    if (step.operation === 'cut' && resolved.length > 1) {
      bodies = resolved;
    }
  }

  return {
    type: 'solid.extrude',
    version: 1,
    params: {
      profiles,
      distance,
      ...(step.span === 'two' && step.distance2 ? { distance2: step.distance2 } : {}),
      span: step.span,
      operation: step.operation,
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

function edgeRefs(targets: FusionEdgeTarget[], solids: TessellatedSolid[], stepName: string): Ref[] {
  if (solids.length === 0) {
    throw new Error(`${stepName}: there is no solid to round yet. Run the steps before it first.`);
  }
  const refs: Ref[] = [];
  const seen = new Set<string>();
  const missed: string[] = [];
  for (const target of targets) {
    const hit = nearestEdge(solids, target.midpoint);
    if (!hit || !hit.signature || hit.distance > EDGE_MATCH_MM) {
      const near = hit ? `${hit.distance.toFixed(2)} mm from the nearest Kerno edge` : 'no edge nearby';
      missed.push(`(${target.midpoint.map((value) => value.toFixed(2)).join(', ')}) — ${near}`);
      continue;
    }
    const key = `${hit.body}|${hit.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push({ kind: 'topo', body: hit.body, name: hit.name, signature: hit.signature, policy: 'all' });
  }
  if (missed.length > 0) {
    throw new Error(
      `${stepName}: ${missed.length} of ${targets.length} edge(s) did not match Kerno geometry. ${missed.join('; ')}.`,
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

function chamferCommands(step: FusionChamferStep, plan: PlannedStep, ctx: ApplyContext): Command[] {
  const groups = groupEdgeRefsByBody(edgeRefs(step.edges, ctx.solids, step.name));
  const baseId = featureGcadId(plan.index);
  return groups.map((edges, idx) => ({
    type: 'solid.chamfer',
    version: 1,
    params: {
      mode: step.mode,
      distance1: step.distance1,
      ...(step.mode === 'twoDistance' && step.distance2 !== undefined ? { distance2: step.distance2 } : {}),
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
): string | null {
  try {
    return bodyForTarget(solids, target, target.name ?? 'body', prefer);
  } catch {
    return null;
  }
}

function bodyForTarget(
  solids: TessellatedSolid[],
  target: FusionMoveTarget,
  stepName: string,
  prefer: 'newest' | 'oldest' = 'newest',
): string {
  const want = target.bbox ? centerOf(target.bbox) : target.centroid;
  let best: { body: string; distance: number; size: number } | null = null;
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
    const score = distance + size;
    if (!best || score < best.distance + best.size - 1e-9) {
      best = { body: solid.bodyId, distance, size };
    } else if (prefer === 'newest' && Math.abs(score - (best.distance + best.size)) <= 1e-9) {
      best = { body: solid.bodyId, distance, size };
    }
  }
  if (!best || (target.bbox && best.size > 2) || best.distance > 5) {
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
  const bodies = [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name, 'oldest')))];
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
function removeBodyCommands(step: FusionBodiesStep, plan: PlannedStep, ctx: ApplyContext): Command[] {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to remove yet. Run the steps before it first.`);
  }
  const bodies = [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name)))];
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
  const target = bodyForTarget(ctx.solids, step.target, step.name, 'oldest');
  const tools = [...new Set(step.tools.map((tool) => bodyForTarget(ctx.solids, tool, step.name)))].filter(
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

/** Split bodies with a planar face. */
function splitCommand(step: FusionSplitStep, plan: PlannedStep, ctx: ApplyContext): Command {
  const targets = [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name)))];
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

/** Mirror bodies across a planar face or construction/origin plane. */
function mirrorCommand(step: FusionMirrorStep, plan: PlannedStep, ctx: ApplyContext): Command {
  const bodies = [...new Set(step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name)))];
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
  return {
    type: 'solid.mirror',
    version: 1,
    params: {
      type: 'bodies',
      bodies,
      plane,
      operation: 'join',
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
}

/** Which gcad face Fusion meant, by the face's own place on the body it belongs to. */
function faceForTarget(
  solids: TessellatedSolid[],
  target: FusionFaceTarget,
  stepName: string,
): { body: string; name: string; at: [number, number, number] } {
  if (solids.length === 0) {
    throw new Error(`${stepName}: there is no body to change yet. Run the steps before it first.`);
  }
  const bodyId = target.body ? bodyForTarget(solids, target.body, stepName) : solids[0].bodyId;
  const solid = solids.find((item) => item.bodyId === bodyId) ?? solids[0];
  let best: { name: string; distance: number; score: number; centroid: [number, number, number]; flat: number } | null = null;
  for (const face of solid.faces) {
    const centroid = face.signature?.centroid;
    if (!centroid) continue;
    const distance = Math.hypot(
      centroid[0] - target.at[0],
      centroid[1] - target.at[1],
      centroid[2] - target.at[2],
    );
    // A point on a body usually sits on a face whose centre is far away (a big wall), so
    // the face's own plane and normal decide, not how near its centroid is.
    let score = distance;
    let flat = Number.POSITIVE_INFINITY;
    const normal = faceNormal(face.positions);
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
    }
    if (!best || score < best.score || (flat < 0.5 && !(best.flat < 0.5))) {
      best = { name: face.faceName, distance, score, centroid, flat };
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
  return { body: solid.bodyId, name: best.name, at: best.name ? target.at : best.centroid };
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

/** Offset faces along their normals. */
function offsetFacesCommand(step: FusionFacesStep, plan: PlannedStep, ctx: ApplyContext): Command {
  const targets = step.faces.map((face) => {
    const hit = faceForTarget(ctx.solids, face, step.name);
    return { body: hit.body, face: hit.name, at: hit.at };
  });
  // A negative offset pulls the face in, which removes material. gcad only shrinks a
  // face when the pull is a cut with a negative distance; a join with one is a no-op
  // that still reports success.
  const shrinking = (step.distance ?? '').trim().startsWith('-');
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
  const targets = step.faces.map((face) => {
    const hit = faceForTarget(ctx.solids, face, step.name);
    return { body: hit.body, faceName: hit.name, at: hit.at };
  });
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

function moveCommand(step: FusionMoveStep, plan: PlannedStep, ctx: ApplyContext): Command {
  if (ctx.solids.length === 0) {
    throw new Error(`${step.name}: there is no body to move yet. Run the steps before it first.`);
  }
  const bodies = step.targets.map((target) => bodyForTarget(ctx.solids, target, step.name));
  const unique = [...new Set(bodies)];
  const [tx, ty, tz] = step.translation;
  const [rx, ry, rz] = step.rotation;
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
      id: featureGcadId(plan.index),
      name: step.name,
    },
  };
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
    if (step.type === 'extrude') return [extrudeCommand(step, planned, manifest, ctx)];
    if (step.type === 'fillet') return filletCommands(step, planned, ctx);
    if (step.type === 'move') return [moveCommand(step, planned, ctx)];
    if (step.type === 'copypastebody') return [copyBodyCommand(step, planned, ctx)];
    if (step.type === 'remove') return removeBodyCommands(step, planned, ctx);
    if (step.type === 'offsetfaces') return [offsetFacesCommand(step, planned, ctx)];
    if (step.type === 'deleteface') return [deleteFacesCommand(step, planned, ctx)];
    if (step.type === 'combine') return [combineCommand(step, planned, ctx)];
  if (step.type === 'splitBody') return [splitCommand(step, planned, ctx)];
  if (step.type === 'mirror') return [mirrorCommand(step, planned, ctx)];
    if (step.type === 'chamfer') return chamferCommands(step, planned, ctx);
    throw new Error(`${step.name}: ${step.type} has no Kerno equivalent yet.`);
  })();

  // A retry after a refused cut: same step, one distance.
  if (overrides?.distance) {
    return commands.map((command) => {
      const params = command.params as Record<string, unknown>;
      if (command.type === 'solid.extrude') return { ...command, params: { ...params, distance: overrides.distance } };
      if (command.type === 'solid.chamfer') return { ...command, params: { ...params, distance1: overrides.distance } };
      if (command.type === 'solid.fillet') return { ...command, params: { ...params, radius: overrides.distance } };
      return command;
    });
  }
  return commands;
}
