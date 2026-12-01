import { angleDeg, lengthMm, type ExpressionInput } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import type { SMLibKernelAdapter } from '../kernel/adapter';
import {
  computeAnglePlaneFrame,
  computeMidplaneFrame,
  computeOffsetPlaneFrame,
  computePlaneAlongPathFrame,
  defaultRefNormalForAxis,
  orthonormalFrameFromNormal,
  resolveAngleAxisLine,
  resolveAngleRefNormal,
  resolveOffsetBaseFrame,
  type AlongPathRef,
  type AnglePlaneAxisRef,
  type AnglePlaneRefPlane,
  type OffsetPlaneBaseRef,
  type PlaneFrame,
  type Vec3,
} from './planes';

function resolveFaceFromBody(
  adapter: SMLibKernelAdapter,
  bodies: BuiltBody[],
  bodyId: string,
  faceName: string,
  at: Vec3,
  faceRef?: TopoRef,
): { origin: Vec3; normal: Vec3; warning?: string } | null {
  const host = bodies.find((b) => b.bodyId === bodyId);
  if (!host) return null;
  let resolvedName = faceName;
  let resolvedAt: Vec3 = at;
  let warning: string | undefined;
  if (faceRef) {
    const res = resolveTopoRef(faceRef.name, faceRef.signature, faceRef.policy, host.nameTable);
    if (res.status === 'error' || res.entities.length === 0) {
      throw new Error(res.message || `Reference lost: face '${faceRef.name}' was not found.`);
    }
    resolvedName = res.entities[0].name;
    resolvedAt = res.entities[0].signature.centroid;
    if (res.status === 'warning') {
      warning = res.message;
    }
  }
  const live = adapter.resolveFacePlane(host.shape, resolvedName, resolvedAt);
  if (!live) return null;
  return { origin: live.origin, normal: live.normal, ...(warning ? { warning } : {}) };
}

registerFeatureEvaluator('construction.offsetPlane', (adapter, doc, feature, bodies, ctx) => {
  const base = feature.params.base as OffsetPlaneBaseRef | undefined;
  if (!base) throw new Error('Offset Plane needs a reference plane or face.');

  let baseFrame: PlaneFrame | null = null;
  let warning: string | undefined;

  if (base.kind === 'face') {
    const ref =
      !Array.isArray(feature.refs.base) && feature.refs.base?.kind === 'topo'
        ? (feature.refs.base as TopoRef)
        : base.faceRef;
    const live = resolveFaceFromBody(adapter, bodies, base.body, base.faceName, base.origin, ref);
    if (live) {
      warning = live.warning;
      const ortho = orthonormalFrameFromNormal(live.normal);
      baseFrame = { origin: live.origin, ...ortho };
    } else {
      const ortho = orthonormalFrameFromNormal(base.normal);
      baseFrame = { origin: [...base.origin], ...ortho };
    }
  } else {
    baseFrame = resolveOffsetBaseFrame(doc, base);
  }

  if (!baseFrame) {
    throw new Error('Offset Plane reference plane was not found.');
  }

  const distance = lengthMm((feature.params.distance as ExpressionInput | undefined) ?? '0', ctx);
  const flipped = Boolean(feature.params.flipped);
  const frame = computeOffsetPlaneFrame(
    baseFrame.origin,
    baseFrame.normal,
    distance,
    flipped,
    baseFrame.y,
  );

  doc.datums[feature.id] = {
    id: feature.id,
    name: feature.name,
    kind: 'plane',
    origin: frame.origin,
    direction: frame.normal,
    up: frame.y,
    builtIn: false,
    visible: feature.visible !== false,
  };

  return {
    kind: 'pass',
    ...(warning ? { status: 'warning' as const, statusMessage: warning } : {}),
  };
});

registerFeatureEvaluator('construction.anglePlane', (adapter, doc, feature, bodies, ctx) => {
  const axis = feature.params.axis as AnglePlaneAxisRef | undefined;
  if (!axis) throw new Error('Plane at Angle needs an axis, edge, or sketch line.');

  let start: Vec3;
  let end: Vec3;
  let dir: Vec3;
  let adjacentNormals: Vec3[] = [];
  let warning: string | undefined;

  if (axis.kind === 'edge') {
    const host = bodies.find((b) => b.bodyId === axis.body);
    let resolvedName = axis.edgeName;
    let resolvedAt: Vec3 = [
      (axis.start[0] + axis.end[0]) / 2,
      (axis.start[1] + axis.end[1]) / 2,
      (axis.start[2] + axis.end[2]) / 2,
    ];
    const ref =
      !Array.isArray(feature.refs.axis) && feature.refs.axis?.kind === 'topo'
        ? (feature.refs.axis as TopoRef)
        : axis.edgeRef;
    if (host && ref) {
      const res = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
      if (res.status === 'error' || res.entities.length === 0) {
        throw new Error(res.message || `Reference lost: edge '${ref.name}' was not found.`);
      }
      resolvedName = res.entities[0].name;
      resolvedAt = res.entities[0].signature.centroid;
      if (res.status === 'warning') warning = res.message;
    }
    const live = host ? adapter.resolveEdgeLine(host.shape, resolvedName, resolvedAt) : null;
    if (live) {
      start = live.start;
      end = live.end;
      const len = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2]) || 1;
      dir = [(end[0] - start[0]) / len, (end[1] - start[1]) / len, (end[2] - start[2]) / len];
      adjacentNormals = live.adjacentNormals;
    } else {
      const fallback = resolveAngleAxisLine(doc, axis, ctx);
      if (!fallback) throw new Error('Plane at Angle axis was not found.');
      start = fallback.start;
      end = fallback.end;
      dir = fallback.dir;
    }
  } else {
    const resolved = resolveAngleAxisLine(doc, axis, ctx);
    if (!resolved) throw new Error('Plane at Angle axis was not found.');
    start = resolved.start;
    end = resolved.end;
    dir = resolved.dir;
  }

  const refPlane = feature.params.refPlane as AnglePlaneRefPlane | undefined;
  let refNormal: Vec3;
  if (refPlane?.kind === 'face') {
    const liveFace = resolveFaceFromBody(
      adapter,
      bodies,
      refPlane.body,
      refPlane.faceName,
      refPlane.origin,
      refPlane.faceRef,
    );
    refNormal = defaultRefNormalForAxis(dir, [liveFace?.normal ?? refPlane.normal]);
  } else if (!refPlane && adjacentNormals.length > 0) {
    refNormal = defaultRefNormalForAxis(dir, adjacentNormals);
  } else {
    refNormal = resolveAngleRefNormal(doc, refPlane, dir);
  }

  const angle = angleDeg((feature.params.angle as ExpressionInput | undefined) ?? '0', ctx);
  const frame = computeAnglePlaneFrame(start, end, refNormal, angle);

  doc.datums[feature.id] = {
    id: feature.id,
    name: feature.name,
    kind: 'plane',
    origin: frame.origin,
    direction: frame.normal,
    up: frame.y,
    builtIn: false,
    visible: feature.visible !== false,
  };

  return {
    kind: 'pass',
    ...(warning ? { status: 'warning' as const, statusMessage: warning } : {}),
  };
});

registerFeatureEvaluator('construction.midplane', (adapter, doc, feature, bodies) => {
  const plane1 = feature.params.plane1 as OffsetPlaneBaseRef | undefined;
  const plane2 = feature.params.plane2 as OffsetPlaneBaseRef | undefined;
  if (!plane1 || !plane2) {
    throw new Error('Midplane needs two reference planes or planar faces.');
  }

  const resolveSide = (side: OffsetPlaneBaseRef, refKey: 'plane1' | 'plane2') => {
    if (side.kind === 'face') {
      const refEntry = feature.refs[refKey];
      const ref = !Array.isArray(refEntry) && refEntry?.kind === 'topo' ? (refEntry as TopoRef) : side.faceRef;
      const live = resolveFaceFromBody(adapter, bodies, side.body, side.faceName, side.origin, ref);
      if (live) {
        const ortho = orthonormalFrameFromNormal(live.normal);
        return { frame: { origin: live.origin, ...ortho } as PlaneFrame, warning: live.warning };
      }
      const ortho = orthonormalFrameFromNormal(side.normal);
      return { frame: { origin: [...side.origin] as Vec3, ...ortho } as PlaneFrame, warning: undefined };
    }
    return { frame: resolveOffsetBaseFrame(doc, side), warning: undefined };
  };

  const r1 = resolveSide(plane1, 'plane1');
  const r2 = resolveSide(plane2, 'plane2');
  if (!r1.frame || !r2.frame) {
    throw new Error('Midplane reference plane was not found.');
  }

  const frame = computeMidplaneFrame(
    r1.frame.origin,
    r1.frame.normal,
    r2.frame.origin,
    r2.frame.normal,
  );
  const warning = r1.warning ?? r2.warning;

  doc.datums[feature.id] = {
    id: feature.id,
    name: feature.name,
    kind: 'plane',
    origin: frame.origin,
    direction: frame.normal,
    up: frame.y,
    builtIn: false,
    visible: feature.visible !== false,
  };

  return {
    kind: 'pass',
    ...(warning ? { status: 'warning' as const, statusMessage: warning } : {}),
  };
});

registerFeatureEvaluator('construction.planeAlongPath', (_adapter, doc, feature) => {
  const path = feature.params.path as AlongPathRef | undefined;
  if (!path || !Array.isArray(path.points) || path.points.length < 2) {
    throw new Error('Plane Along Path needs a sketch curve or solid edge.');
  }
  const rawDist = Number(feature.params.distance ?? 0.5);
  const ratio = Number.isFinite(rawDist) ? Math.max(0, Math.min(1, rawDist)) : 0.5;
  const frame = computePlaneAlongPathFrame(path.points, Boolean(path.closed), ratio);

  doc.datums[feature.id] = {
    id: feature.id,
    name: feature.name,
    kind: 'plane',
    origin: frame.origin,
    direction: frame.normal,
    up: frame.y,
    builtIn: false,
    visible: feature.visible !== false,
  };

  return { kind: 'pass' };
});
