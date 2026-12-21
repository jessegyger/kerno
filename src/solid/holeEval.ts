import type { Ref } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import { bodyPrintUpAxis, effectiveLineWidthMm, resolveBodyPrintProfile } from '../print/printProfiles';
import { sketchById } from '../sketch/model';
import { frameVectors, fromPlaneUv } from '../viewport/planes';
import './hole';
import { drillPointAngleOf, holePreset, holeToolSpec, throughHoleDepth, type HoleKind, type HoleSize } from './holePresets';

type Vec3 = [number, number, number];

registerFeatureEvaluator('solid.hole', (adapter, doc, feature, bodies, ctx) => {
  if (!bodies.length) throw new Error('A hole needs a solid before it.');
  const size = feature.params.size as HoleSize;
  const kind = feature.params.kind as HoleKind;
  if (!size || !kind) throw new Error('Hole needs a size and a kind.');
  const preset = holePreset(size, kind);
  const reversed = feature.params.reversed === true;
  const placement = feature.params.placement === 'sketchPoint'
    ? 'sketchPoint'
    : feature.params.placement === 'onSketch'
      ? 'onSketch'
      : 'face';

  const depthMode = feature.params.depthMode === 'blind' || feature.params.depthMode === 'through'
    ? feature.params.depthMode
    : kind === 'heatset'
      ? 'blind'
      : 'through';
  const diameterMm = feature.params.diameter != null
    ? lengthMm(feature.params.diameter as ExpressionInput, ctx)
    : undefined;
  const headDiameterMm = feature.params.headDiameter != null
    ? lengthMm(feature.params.headDiameter as ExpressionInput, ctx)
    : undefined;
  const headDepthMm = feature.params.headDepth != null
    ? lengthMm(feature.params.headDepth as ExpressionInput, ctx)
    : undefined;
  const angleDeg = typeof feature.params.countersinkAngle === 'number' && Number.isFinite(feature.params.countersinkAngle)
    ? feature.params.countersinkAngle
    : undefined;
  const headOverrides = headDiameterMm != null || headDepthMm != null || angleDeg != null
    ? { headDiameterMm, headDepthMm, angleDeg }
    : undefined;
  const offsetMm = feature.params.offsetMode === 'offset' && feature.params.offset != null
    ? lengthMm(feature.params.offset as ExpressionInput, ctx)
    : 0;
  const drillPointAngle = depthMode === 'blind' ? drillPointAngleOf(feature.params.drillPoint) : undefined;
  const teardrop: 'off' | 'peak' | 'flat' =
    feature.params.teardrop === 'peak' || feature.params.teardrop === 'flat'
      ? feature.params.teardrop
      : 'off';
  const teardropPeak =
    typeof feature.params.teardropPeak === 'number' && Number.isFinite(feature.params.teardropPeak)
      ? Math.max(0, Math.min(1, feature.params.teardropPeak))
      : 0.2;
  const located = locateSpots(adapter, doc, feature, bodies, placement);
  let next = bodies.slice();
  const touched = new Set<string>();
  for (const spot of located) {
    const index = next.findIndex((body) => body.bodyId === spot.host.bodyId);
    const host = index >= 0 ? next[index] : spot.host;
    const frame = spot.faceName ? adapter.faceFrame(host.shape, spot.faceName) : null;
    const origin = frame ? projectToPlane(spot.origin, frame.center, frame.normal) : spot.origin;
    const outward = frame ? frame.normal : unit(spot.outward);
    const inward = reversed ? outward : negate(outward);
    const start = offsetMm > 0
      ? [
          origin[0] + inward[0] * offsetMm,
          origin[1] + inward[1] * offsetMm,
          origin[2] + inward[2] * offsetMm,
        ] as Vec3
      : origin;
    const depth = depthMode === 'through'
      ? throughHoleDepth(start, inward, adapter.bbox(host.shape))
      : lengthMm((feature.params.depth as ExpressionInput | undefined) ?? `${preset.defaultDepth}mm`, ctx);
    if (!(depth > 0)) throw new Error('Hole depth must be greater than zero.');
    const spec = holeToolSpec(preset, depth, diameterMm, drillPointAngle, headOverrides);
    const bodyPrint = resolveBodyPrintProfile(doc, host.bodyId);
    const teardropOptions =
      teardrop !== 'off'
        ? {
            mode: teardrop,
            peak: teardropPeak,
            upAxis: bodyPrintUpAxis(doc.bodies[host.bodyId]),
            angleDeg: bodyPrint
              ? Math.max(30, Math.min(60, 90 - bodyPrint.profile.printer.maxOverhangDeg))
              : 45,
            flatWidthMm: bodyPrint ? Math.max(0.8, 2 * effectiveLineWidthMm(bodyPrint.profile)) : 0.84,
          }
        : undefined;
    const cut = cutHole(adapter, host.shape, start, inward, spec, feature.id, reversed, offsetMm === 0, teardropOptions);
    next = next.slice();
    const at = next.findIndex((body) => body.bodyId === host.bodyId);
    next[at] = { bodyId: host.bodyId, shape: cut.shape, nameTable: cut.nameTable };
    touched.add(host.bodyId);
  }
  return { kind: 'solid', bodies: next, touched: [...touched] };
});

function cutHole(
  adapter: {
    volume: (shape: BuiltBody['shape']) => number;
    cutStandardHole: (
      shape: BuiltBody['shape'],
      spec: {
        origin: Vec3;
        inward: Vec3;
        spec: ReturnType<typeof holeToolSpec>;
        featureId: string;
        leadIn?: boolean;
        teardrop?: {
          mode: 'peak' | 'flat';
          peak?: number;
          upAxis: Vec3;
          angleDeg: number;
          flatWidthMm: number;
        };
      },
    ) => { shape: BuiltBody['shape']; nameTable: BuiltBody['nameTable'] };
  },
  shape: BuiltBody['shape'],
  origin: Vec3,
  inward: Vec3,
  spec: ReturnType<typeof holeToolSpec>,
  featureId: string,
  reversed: boolean,
  leadIn: boolean,
  teardrop?: {
    mode: 'peak' | 'flat';
    peak?: number;
    upAxis: Vec3;
    angleDeg: number;
    flatWidthMm: number;
  },
) {
  const before = adapter.volume(shape);
  let built = adapter.cutStandardHole(shape, { origin, inward, spec, featureId, leadIn, teardrop });
  let removed = before - adapter.volume(built.shape);
  if (removed < 1e-4 && !reversed) {
    const retry = adapter.cutStandardHole(shape, { origin, inward: negate(inward), spec, featureId, leadIn, teardrop });
    const retryRemoved = before - adapter.volume(retry.shape);
    if (retryRemoved > removed) built = retry;
  }
  if (before - adapter.volume(built.shape) < 1e-4) throw new Error('The hole missed the solid.');
  return built;
}

function locateSpots(
  adapter: { faceFrame: (shape: BuiltBody['shape'], faceName: string) => { center: Vec3; normal: Vec3 } | null },
  doc: Parameters<typeof sketchById>[0],
  feature: { params: Record<string, unknown>; refs: Record<string, Ref | Ref[]> },
  bodies: BuiltBody[],
  placement: 'face' | 'sketchPoint' | 'onSketch',
): { host: BuiltBody; origin: Vec3; outward: Vec3; faceName?: string }[] {
  const raw = feature.params.spots;
  if (!Array.isArray(raw) || raw.length === 0) {
    return [locateHole(adapter, doc, feature, bodies, placement)];
  }
  return raw.map((item) => locateSpot(doc, feature, bodies, item));
}

function locateSpot(
  doc: Parameters<typeof sketchById>[0],
  feature: { params: Record<string, unknown>; refs: Record<string, Ref | Ref[]> },
  bodies: BuiltBody[],
  item: unknown,
): { host: BuiltBody; origin: Vec3; outward: Vec3; faceName?: string } {
  const spot = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
  const at = asVec3(spot.at);
  const normal = asVec3(spot.normal);
  if (!at || !normal) throw new Error('Hole needs a point.');
  const kind = spot.placement === 'sketchPoint' ? 'sketchPoint' : spot.placement === 'onSketch' ? 'onSketch' : 'face';
  if (kind === 'onSketch' && spot.movedFromSketch !== true) {
    const sketchId = typeof spot.sketchId === 'string' ? spot.sketchId : '';
    const lineId = typeof spot.lineId === 'string' ? spot.lineId : '';
    const t = typeof spot.t === 'number' ? spot.t : 0.5;
    const solved = sketchLinePoint(doc, sketchId, lineId, t);
    const bodyId = typeof spot.body === 'string' ? spot.body : typeof feature.params.body === 'string' ? feature.params.body : solved.hostBody;
    return { host: hostBody(bodies, bodyId), origin: solved.origin, outward: solved.outward };
  }
  if (kind === 'sketchPoint' && spot.movedFromSketch !== true) {
    const sketchId = typeof spot.sketchId === 'string' ? spot.sketchId : '';
    const pointId = typeof spot.pointId === 'string' ? spot.pointId : '';
    const sketch = sketchById(doc, sketchId);
    const entity = sketch?.entities[pointId];
    if (!sketch || !entity || entity.kind !== 'point') throw new Error('Hole needs the sketch point.');
    const solved = sketch.solved[entity.id];
    const uv: [number, number] = solved && solved.length >= 2 ? [solved[0], solved[1]] : [entity.x, entity.y];
    const world = fromPlaneUv(uv, sketch.plane, sketch.placement);
    const frame = frameVectors(sketch.plane, sketch.placement);
    const bodyId = typeof spot.body === 'string' ? spot.body : typeof feature.params.body === 'string' ? feature.params.body : sketch.host?.body;
    return {
      host: hostBody(bodies, bodyId),
      origin: [world.x, world.y, world.z],
      outward: [frame.normal.x, frame.normal.y, frame.normal.z],
    };
  }
  const bodyId = typeof spot.body === 'string' ? spot.body : typeof feature.params.body === 'string' ? feature.params.body : undefined;
  const host = hostBody(bodies, bodyId);
  const faceName = typeof spot.faceName === 'string' ? spot.faceName : undefined;
  return { host, origin: at, outward: normal, faceName };
}

function locateHole(
  adapter: { faceFrame: (shape: BuiltBody['shape'], faceName: string) => { center: Vec3; normal: Vec3 } | null },
  doc: Parameters<typeof sketchById>[0],
  feature: { params: Record<string, unknown>; refs: Record<string, Ref | Ref[]> },
  bodies: BuiltBody[],
  placement: 'face' | 'sketchPoint' | 'onSketch',
): { host: BuiltBody; origin: Vec3; outward: Vec3; faceName?: string } {
  const storedAt = asVec3(feature.params.at);
  const storedNormal = asVec3(feature.params.normal);
  if (placement === 'onSketch' && feature.params.movedFromSketch !== true) {
    const sketchId = typeof feature.params.sketchId === 'string' ? feature.params.sketchId : '';
    const lineId = typeof feature.params.lineId === 'string' ? feature.params.lineId : '';
    const t = typeof feature.params.t === 'number' ? feature.params.t : 0.5;
    const solved = sketchLinePoint(doc, sketchId, lineId, t);
    const bodyId = typeof feature.params.body === 'string' ? feature.params.body : solved.hostBody;
    return { host: hostBody(bodies, bodyId), origin: solved.origin, outward: solved.outward };
  }
  if (placement === 'sketchPoint' && feature.params.movedFromSketch !== true) {
    const sketchId = typeof feature.params.sketchId === 'string' ? feature.params.sketchId : '';
    const pointId = typeof feature.params.pointId === 'string' ? feature.params.pointId : '';
    const sketch = sketchById(doc, sketchId);
    const entity = sketch?.entities[pointId];
    if (!sketch || !entity || entity.kind !== 'point') throw new Error('Hole needs the sketch point.');
    const solved = sketch.solved[entity.id];
    const uv: [number, number] = solved && solved.length >= 2 ? [solved[0], solved[1]] : [entity.x, entity.y];
    const world = fromPlaneUv(uv, sketch.plane, sketch.placement);
    const frame = frameVectors(sketch.plane, sketch.placement);
    let origin: Vec3 = [world.x, world.y, world.z];
    let outward: Vec3 = [frame.normal.x, frame.normal.y, frame.normal.z];
    const bodyId = typeof feature.params.body === 'string' ? feature.params.body : sketch.host?.body;
    const host = hostBody(bodies, bodyId);
    if (sketch.host) {
      const resolved = resolveTopoRef(sketch.host.name, sketch.host.signature, sketch.host.policy, host.nameTable);
      const faceName = resolved.status !== 'error' ? resolved.entities[0]?.name : '';
      if (faceName) {
        const live = adapter.faceFrame(host.shape, faceName);
        if (live) {
          origin = projectToPlane(origin, live.center, live.normal);
          outward = live.normal;
        }
      }
    }
    return { host, origin, outward };
  }

  if ((placement === 'onSketch' || placement === 'sketchPoint') && feature.params.movedFromSketch === true) {
    const host = hostBody(bodies, typeof feature.params.body === 'string' ? feature.params.body : undefined);
    if (!storedAt || !storedNormal) throw new Error('Hole needs a point.');
    return { host, origin: storedAt, outward: storedNormal };
  }
  const face = oneTopo(feature.refs.face);
  if (!face) throw new Error('Hole needs a face.');
  const host = hostBody(bodies, typeof feature.params.body === 'string' ? feature.params.body : face.body);
  const resolved = resolveTopoRef(face.name, face.signature, face.policy, host.nameTable);
  if (resolved.status === 'error' || resolved.entities.length === 0) {
    throw new Error(resolved.message || `Reference lost: face '${face.name}' could not be resolved. Pick again.`);
  }
  return {
    host,
    origin: storedAt ?? face.signature.centroid,
    outward: storedNormal ?? [0, 0, 1],
    faceName: resolved.entities[0].name,
  };
}

function sketchLinePoint(
  doc: Parameters<typeof sketchById>[0],
  sketchId: string,
  lineId: string,
  t: number,
): { origin: Vec3; outward: Vec3; hostBody?: string } {
  const sketch = sketchById(doc, sketchId);
  const entity = sketch?.entities[lineId];
  if (!sketch || !entity || entity.kind !== 'line') throw new Error('Hole needs the sketch line.');
  const a = uvOf(sketch, entity.p1);
  const b = uvOf(sketch, entity.p2);
  if (!a || !b) throw new Error('Hole needs the sketch line.');
  const clamped = Math.max(0, Math.min(1, t));
  const uv: [number, number] = [a[0] + (b[0] - a[0]) * clamped, a[1] + (b[1] - a[1]) * clamped];
  const world = fromPlaneUv(uv, sketch.plane, sketch.placement);
  const frame = frameVectors(sketch.plane, sketch.placement);
  return {
    origin: [world.x, world.y, world.z],
    outward: [frame.normal.x, frame.normal.y, frame.normal.z],
    hostBody: sketch.host?.body,
  };
}

function uvOf(sketch: NonNullable<ReturnType<typeof sketchById>>, id: string): [number, number] | null {
  const solved = sketch.solved[id];
  if (solved && solved.length >= 2) return [solved[0], solved[1]];
  const entity = sketch.entities[id];
  if (entity?.kind === 'point') return [entity.x, entity.y];
  return null;
}

function hostBody(bodies: BuiltBody[], bodyId: string | undefined): BuiltBody {
  if (bodyId) {
    const found = bodies.find((body) => body.bodyId === bodyId);
    if (found) return found;
  }
  if (bodies.length === 1) return bodies[0];
  throw new Error('Hole needs the solid it cuts.');
}

function oneTopo(ref: Ref | Ref[] | undefined): Extract<Ref, { kind: 'topo' }> | null {
  const item = Array.isArray(ref) ? ref[0] : ref;
  if (!item || item.kind !== 'topo') return null;
  return item;
}

function asVec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const x = Number(value[0]);
  const y = Number(value[1]);
  const z = Number(value[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

function unit(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-12) throw new Error('Hole direction is zero.');
  return [v[0] / len, v[1] / len, v[2] / len];
}

function negate(v: Vec3): Vec3 {
  return [-v[0], -v[1], -v[2]];
}

function projectToPlane(at: Vec3, center: Vec3, normal: Vec3): Vec3 {
  const along = (at[0] - center[0]) * normal[0] + (at[1] - center[1]) * normal[1] + (at[2] - center[2]) * normal[2];
  return [at[0] - normal[0] * along, at[1] - normal[1] * along, at[2] - normal[2] * along];
}
