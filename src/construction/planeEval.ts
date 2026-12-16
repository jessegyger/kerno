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
  computeTangentPlaneFrame,
  computeThreePointsPlaneFrame,
  computeTwoEdgesPlaneFrame,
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
  type PlanePointRef,
  type TangentFaceRef,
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

registerFeatureEvaluator('construction.planeTwoEdges', (adapter, doc, feature, bodies, ctx) => {
  const edge1 = feature.params.edge1 as AnglePlaneAxisRef | undefined;
  const edge2 = feature.params.edge2 as AnglePlaneAxisRef | undefined;
  if (!edge1 || !edge2) throw new Error('Plane Through Two Edges needs two linear edges or axes.');

  let warning: string | undefined;
  const resolveEdge = (axis: AnglePlaneAxisRef, refKey: 'edge1' | 'edge2'): { start: Vec3; end: Vec3 } => {
    if (axis.kind === 'edge') {
      const host = bodies.find((b) => b.bodyId === axis.body);
      let resolvedName = axis.edgeName;
      let resolvedAt: Vec3 = [
        (axis.start[0] + axis.end[0]) / 2,
        (axis.start[1] + axis.end[1]) / 2,
        (axis.start[2] + axis.end[2]) / 2,
      ];
      const ref =
        !Array.isArray(feature.refs[refKey]) && feature.refs[refKey]?.kind === 'topo'
          ? (feature.refs[refKey] as TopoRef)
          : axis.edgeRef;
      if (host && ref) {
        const res = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
        if (res.status === 'error' || res.entities.length === 0) {
          throw new Error(res.message || `Reference lost: edge '${ref.name}' was not found.`);
        }
        resolvedName = res.entities[0].name;
        resolvedAt = res.entities[0].signature.centroid;
        if (res.status === 'warning' && !warning) warning = res.message;
      }
      const live = host ? adapter.resolveEdgeLine(host.shape, resolvedName, resolvedAt) : null;
      if (live) return { start: live.start, end: live.end };
    }
    const fallback = resolveAngleAxisLine(doc, axis, ctx);
    if (!fallback) throw new Error(`Plane Through Two Edges: ${refKey} was not found.`);
    return { start: fallback.start, end: fallback.end };
  };

  const l1 = resolveEdge(edge1, 'edge1');
  const l2 = resolveEdge(edge2, 'edge2');
  const result = computeTwoEdgesPlaneFrame(l1.start, l1.end, l2.start, l2.end);
  if ('error' in result) {
    throw new Error(result.error);
  }
  const { frame } = result;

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

registerFeatureEvaluator('construction.planeThreePoints', (_adapter, doc, feature) => {
  const p1 = feature.params.point1 as PlanePointRef | undefined;
  const p2 = feature.params.point2 as PlanePointRef | undefined;
  const p3 = feature.params.point3 as PlanePointRef | undefined;
  if (!p1?.point || !p2?.point || !p3?.point) {
    throw new Error('Plane Through Three Points needs three points.');
  }
  const result = computeThreePointsPlaneFrame(p1.point, p2.point, p3.point);
  if ('error' in result) {
    throw new Error(result.error);
  }
  const { frame } = result;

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

registerFeatureEvaluator('construction.planeTangent', (_adapter, doc, feature, _bodies, ctx) => {
  const face = feature.params.face as TangentFaceRef | undefined;
  if (!face) throw new Error('Tangent Plane needs a cylindrical face.');
  const angle = angleDeg((feature.params.angle as ExpressionInput | undefined) ?? '0', ctx);
  const frame = computeTangentPlaneFrame(
    face.cylOrigin,
    face.cylAxis,
    face.radius,
    face.refRadial,
    face.axisAnchor,
    angle,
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

  return { kind: 'pass' };
});
