import type { DocumentModel, FeatureNode } from '../core/document/types';
import { angleDeg, type ExpressionInput } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import type { ProfileFrame, ShapeHandle, SMLibKernelAdapter } from '../kernel/adapter';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import type { PlaneId, SketchPlacement } from '../sketch/placement';
import { type ExtrudeProfile, loopsForProfiles } from './extrude';
import {
  resolveRevolveAxisLine,
  revolveSweepRange,
  type RevolveAxisRef,
  type RevolveOperation,
  type RevolveSpan,
} from './revolveMath';

const DATUM_FRAME: Record<PlaneId, ProfileFrame> = {
  xy: { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, 0, 1] },
  xz: { origin: [0, 0, 0], x: [1, 0, 0], normal: [0, -1, 0] },
  yz: { origin: [0, 0, 0], x: [0, 1, 0], normal: [1, 0, 0] },
};

function profileFrame(
  plane: PlaneId,
  placement: SketchPlacement | null | undefined,
): ProfileFrame {
  if (placement) {
    return { origin: placement.origin, x: placement.x, normal: placement.normal };
  }
  return DATUM_FRAME[plane];
}

function storedProfiles(feature: FeatureNode): ExtrudeProfile[] {
  const profiles = Array.isArray(feature.params.profiles)
    ? feature.params.profiles
    : [];
  return profiles.map((profile) => {
    const raw = profile as {
      sketch?: string;
      lines?: string[];
      sketches?: string[];
      plane?: string;
      placement?: ExtrudeProfile['placement'];
      at?: unknown;
    };
    return {
      sketch: String(raw.sketch ?? ''),
      lines: Array.isArray(raw.lines) ? raw.lines.map(String) : [],
      ...(Array.isArray(raw.sketches)
        ? { sketches: raw.sketches.map(String) }
        : {}),
      ...(raw.plane === 'xy' || raw.plane === 'xz' || raw.plane === 'yz'
        ? { plane: raw.plane }
        : {}),
      ...(raw.placement && typeof raw.placement === 'object'
        ? { placement: raw.placement }
        : {}),
      ...(Array.isArray(raw.at) &&
      raw.at.length >= 2 &&
      Number.isFinite(Number(raw.at[0])) &&
      Number.isFinite(Number(raw.at[1]))
        ? { at: [Number(raw.at[0]), Number(raw.at[1])] as [number, number] }
        : {}),
    };
  });
}

function resolveTargetFace(
  feature: FeatureNode,
  bodies: BuiltBody[],
): { body: string; name: string; at?: [number, number, number]; warning?: string } | null {
  const stored = feature.refs.face;
  const ref =
    stored && !Array.isArray(stored) && stored.kind === 'topo'
      ? (stored as TopoRef)
      : null;
  if (ref) {
    const host = bodies.find((body) => body.bodyId === ref.body);
    if (!host) throw new Error('Face needs a body.');
    const result = resolveTopoRef(
      ref.name,
      ref.signature,
      ref.policy,
      host.nameTable,
    );
    if (result.status === 'error' || result.entities.length === 0) {
      throw new Error(
        result.message ||
          `Reference lost: face '${ref.name}' could not be resolved after regeneration. Pick again.`,
      );
    }
    const entity = result.entities[0];
    const warning =
      result.status === 'warning'
        ? {
            at: entity.signature.centroid,
            warning:
              result.message || 'Face was split. Best matching piece selected.',
          }
        : {};
    return {
      body: ref.body,
      name: entity.name || '',
      at: entity.signature.centroid,
      ...warning,
    };
  }
  const face = feature.params.face as
    | { body?: string; face?: string; origin?: [number, number, number] }
    | undefined;
  if (face && typeof face.body === 'string' && typeof face.face === 'string') {
    return {
      body: face.body,
      name: face.face,
      ...(face.origin ? { at: face.origin } : {}),
    };
  }
  return null;
}

function resolveLiveAxis(
  adapter: SMLibKernelAdapter,
  doc: DocumentModel,
  feature: FeatureNode,
  bodies: BuiltBody[],
  ctx: ReturnType<typeof import('../core/expressions/parameters').parameterContext>,
): { origin: [number, number, number]; dir: [number, number, number]; warning?: string } {
  const rawAxis = feature.params.axis as RevolveAxisRef | undefined;
  if (!rawAxis) throw new Error('Revolve needs an axis.');

  const storedRef = feature.refs.axis;
  const topoAxisRef =
    storedRef && !Array.isArray(storedRef) && storedRef.kind === 'topo'
      ? (storedRef as TopoRef)
      : rawAxis.kind === 'edge'
        ? rawAxis.edgeRef
        : rawAxis.kind === 'cylinderFace'
          ? rawAxis.faceRef
          : undefined;

  if (rawAxis.kind === 'edge') {
    const host = bodies.find((b) => b.bodyId === rawAxis.body);
    if (host) {
      let edgeName = rawAxis.edgeName;
      let at: [number, number, number] = [
        (rawAxis.start[0] + rawAxis.end[0]) * 0.5,
        (rawAxis.start[1] + rawAxis.end[1]) * 0.5,
        (rawAxis.start[2] + rawAxis.end[2]) * 0.5,
      ];
      let warning: string | undefined;
      if (topoAxisRef) {
        const res = resolveTopoRef(
          topoAxisRef.name,
          topoAxisRef.signature,
          topoAxisRef.policy,
          host.nameTable,
        );
        if (res.status !== 'error' && res.entities.length > 0) {
          edgeName = res.entities[0].name;
          at = res.entities[0].signature.centroid;
          if (res.status === 'warning') warning = res.message;
        }
      }
      const live = adapter.resolveEdgeLine(host.shape, edgeName, at);
      if (live) {
        const dx = live.end[0] - live.start[0];
        const dy = live.end[1] - live.start[1];
        const dz = live.end[2] - live.start[2];
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-9) {
          return {
            origin: live.start,
            dir: [dx / len, dy / len, dz / len],
            ...(warning ? { warning } : {}),
          };
        }
      }
    }
  } else if (rawAxis.kind === 'cylinderFace') {
    const host = bodies.find((b) => b.bodyId === rawAxis.body);
    if (host) {
      let faceName = rawAxis.faceName;
      let at: [number, number, number] | undefined = rawAxis.origin;
      let warning: string | undefined;
      if (topoAxisRef) {
        const res = resolveTopoRef(
          topoAxisRef.name,
          topoAxisRef.signature,
          topoAxisRef.policy,
          host.nameTable,
        );
        if (res.status !== 'error' && res.entities.length > 0) {
          faceName = res.entities[0].name;
          at = res.entities[0].signature.centroid;
          if (res.status === 'warning') warning = res.message;
        }
      }
      const live = adapter.resolveCylinderAxis(host.shape, faceName, at);
      if (live) {
        return {
          origin: live.origin,
          dir: live.dir,
          ...(warning ? { warning } : {}),
        };
      }
    }
  }

  const fallback = resolveRevolveAxisLine(doc, rawAxis, ctx);
  if (!fallback) throw new Error('Revolve axis could not be resolved.');
  return { origin: fallback.origin, dir: fallback.dir };
}

registerFeatureEvaluator('solid.revolve', (adapter, doc, feature, bodies, ctx) => {
  const span = ((feature.params.span as RevolveSpan | undefined) ?? 'one') as RevolveSpan;
  const operation = ((feature.params.operation as RevolveOperation | undefined) ??
    'new') as RevolveOperation;
  const angleVal = angleDeg(
    (feature.params.angle as ExpressionInput | undefined) ?? '360 deg',
    ctx,
  );
  const angle2Val = angleDeg(
    (feature.params.angle2 as ExpressionInput | undefined) ?? '0 deg',
    ctx,
  );
  const { startAngleDeg, sweepAngleDeg } = revolveSweepRange(
    span,
    angleVal,
    angle2Val,
  );
  if (Math.abs(sweepAngleDeg) < 1e-4) {
    throw new Error('Revolve angle must not be zero.');
  }

  const liveAxis = resolveLiveAxis(adapter, doc, feature, bodies, ctx);
  const profiles = storedProfiles(feature);
  const targetFace = profiles.length === 0 ? resolveTargetFace(feature, bodies) : null;

  let revolvedTool: ShapeHandle | null = null;
  let warningMessage = liveAxis.warning;

  if (targetFace) {
    const host = bodies.find((b) => b.bodyId === targetFace.body);
    if (!host) throw new Error('Selected face body was not found.');
    if (targetFace.warning && !warningMessage) {
      warningMessage = targetFace.warning;
    }
    revolvedTool = adapter.revolveNamedFace(
      host.shape,
      targetFace.name,
      targetFace.at,
      { origin: liveAxis.origin, dir: liveAxis.dir },
      startAngleDeg,
      sweepAngleDeg,
      { featureId: feature.id, planeTag: 'face' },
    );
  } else {
    const loops = loopsForProfiles(doc, profiles);
    if (loops.length === 0) {
      throw new Error('Revolve needs a closed profile or a planar face.');
    }
    const byPlane = new Map<
      string,
      {
        plane: PlaneId;
        profiles: { uv: [number, number][]; holes: [number, number][][] }[];
        placement: SketchPlacement | null;
      }
    >();
    for (const loop of loops) {
      const place = loop.placement;
      const key = place
        ? `${loop.plane}|${place.origin.join(',')}|${place.normal.join(',')}`
        : loop.plane;
      const group = byPlane.get(key) ?? {
        plane: loop.plane,
        profiles: [],
        placement: place,
      };
      group.profiles.push({ uv: loop.uv, holes: loop.holes });
      byPlane.set(key, group);
    }

    const cutTargets = operation === 'cut' ? bodies.map((b) => b.shape) : [];
    const preparedGroups: Array<{
      frame: ProfileFrame;
      axisSpec: { origin: [number, number, number]; dir: [number, number, number] };
      prepared: { uv: [number, number][]; holes?: [number, number][][] }[];
      planeTag: string;
    }> = [];
    for (const group of byPlane.values()) {
      const frame = profileFrame(group.plane, group.placement);
      const axisSpec = { origin: liveAxis.origin, dir: liveAxis.dir };
      const prepared =
        cutTargets.length > 0
          ? adapter.prepareCutRevolve(
              cutTargets,
              frame,
              group.profiles,
              axisSpec,
              startAngleDeg,
              sweepAngleDeg,
            )
          : group.profiles;
      preparedGroups.push({ frame, axisSpec, prepared, planeTag: group.plane });
      const piece = adapter.revolveProfiles(
        frame,
        prepared,
        axisSpec,
        startAngleDeg,
        sweepAngleDeg,
        { featureId: feature.id, planeTag: group.plane },
      );
      revolvedTool = revolvedTool ? adapter.fuse(revolvedTool, piece) : piece;
    }

    if (operation === 'cut' && preparedGroups.length === 1) {
      const pg = preparedGroups[0]!;
      // Attach a lazy radial-clearance builder used only if direct cut hits a cylindrical tangency
      // (e.g. a 360° revolve ring tangent to a square post's sides), avoiding axial Z shifts
      // that would leave 1 µm vertical micro-steps on planar caps and break downstream fillets.
      (revolvedTool as unknown as { __radialCutRetry?: () => ShapeHandle | null }).__radialCutRetry = () => {
        const { frame, axisSpec, prepared, planeTag } = pg;
        const xl = Math.hypot(frame.x[0], frame.x[1], frame.x[2]) || 1;
        const fx: [number, number, number] = [frame.x[0] / xl, frame.x[1] / xl, frame.x[2] / xl];
        const nl = Math.hypot(frame.normal[0], frame.normal[1], frame.normal[2]) || 1;
        const fn: [number, number, number] = [frame.normal[0] / nl, frame.normal[1] / nl, frame.normal[2] / nl];
        const fy: [number, number, number] = [
          fn[1] * fx[2] - fn[2] * fx[1],
          fn[2] * fx[0] - fn[0] * fx[2],
          fn[0] * fx[1] - fn[1] * fx[0],
        ];
        const rx = axisSpec.origin[0] - frame.origin[0];
        const ry = axisSpec.origin[1] - frame.origin[1];
        const rz = axisSpec.origin[2] - frame.origin[2];
        const axOu = rx * fx[0] + ry * fx[1] + rz * fx[2];
        const axOv = rx * fy[0] + ry * fy[1] + rz * fy[2];
        let axDu = axisSpec.dir[0] * fx[0] + axisSpec.dir[1] * fx[1] + axisSpec.dir[2] * fx[2];
        let axDv = axisSpec.dir[0] * fy[0] + axisSpec.dir[1] * fy[1] + axisSpec.dir[2] * fy[2];
        const axDLen = Math.hypot(axDu, axDv);
        if (axDLen < 1e-6) return null;
        axDu /= axDLen;
        axDv /= axDLen;
        // Perpendicular unit vector in sketch 2D pointing away from the revolve axis.
        const perpU = -axDv;
        const perpV = axDu;
        let minAbsR = Infinity;
        let avgSign = 0;
        let ptCount = 0;
        for (const p of prepared) {
          for (const [u, v] of p.uv) {
            const signedR = (u - axOu) * perpU + (v - axOv) * perpV;
            minAbsR = Math.min(minAbsR, Math.abs(signedR));
            avgSign += signedR;
            ptCount += 1;
          }
        }
        // Only apply radial clearance when the entire profile sits strictly off the revolve axis.
        if (ptCount === 0 || minAbsR < 0.05 || Math.abs(avgSign) < 1e-6) return null;
        const outSign = avgSign >= 0 ? 1 : -1;
        const dr = 1e-3 * outSign;
        const nudged = prepared.map((p) => ({
          uv: p.uv.map(([u, v]) => [u + perpU * dr, v + perpV * dr] as [number, number]),
          ...(p.holes
            ? {
                holes: p.holes.map((h) =>
                  h.map(([u, v]) => [u + perpU * dr, v + perpV * dr] as [number, number]),
                ),
              }
            : {}),
        }));
        try {
          return adapter.revolveProfiles(frame, nudged, axisSpec, startAngleDeg, sweepAngleDeg, {
            featureId: feature.id,
            planeTag,
          });
        } catch {
          return null;
        }
      };
    }
  }

  if (!revolvedTool) {
    throw new Error('Revolve failed to produce a solid.');
  }

  const requested =
    typeof feature.params.body === 'string'
      ? feature.params.body
      : targetFace?.body ?? '';
  const hostIndex = bodies.findIndex((b) => b.bodyId === requested);
  const next = bodies.slice();
  const touched: string[] = [];
  const warning = warningMessage
    ? { status: 'warning' as const, statusMessage: warningMessage }
    : {};

  if (operation === 'cut') {
    const radialCutRetry = (
      revolvedTool as unknown as { __radialCutRetry?: () => ShapeHandle | null }
    ).__radialCutRetry;
    let cachedRadialTool: ShapeHandle | null | undefined;
    const cutTarget = (targetShape: ShapeHandle): ShapeHandle => {
      const baseVol = adapter.volume(targetShape);
      try {
        const direct = adapter.cut(targetShape, revolvedTool!);
        if (adapter.volume(direct) < baseVol - 1e-6) return direct;
      } catch {
        // Fall through to radial clearance / flush cut fallback.
      }
      if (radialCutRetry) {
        if (cachedRadialTool === undefined) cachedRadialTool = radialCutRetry();
        if (cachedRadialTool) {
          try {
            const radialCut = adapter.cut(targetShape, cachedRadialTool);
            if (adapter.volume(radialCut) < baseVol - 1e-6) return radialCut;
          } catch {
            // Fall through to cutFlush.
          }
        }
      }
      return adapter.cutFlush(targetShape, revolvedTool!);
    };
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, revolvedTool)) continue;
      const cut = cutTarget(next[i].shape);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: cut,
        nameTable: adapter.index(cut),
      };
      touched.push(next[i].bodyId);
    }
    if (touched.length === 0) {
      if (hostIndex >= 0) {
        const cut = cutTarget(next[hostIndex].shape);
        next[hostIndex] = {
          bodyId: next[hostIndex].bodyId,
          shape: cut,
          nameTable: adapter.index(cut),
        };
        touched.push(next[hostIndex].bodyId);
      } else {
        throw new Error('Cut does not intersect any body.');
      }
    }
    return { kind: 'solid', bodies: next, touched, ...warning };
  }

  if (operation === 'intersect') {
    if (hostIndex >= 0 && adapter.overlaps(next[hostIndex].shape, revolvedTool)) {
      const intersected = adapter.intersect(next[hostIndex].shape, revolvedTool);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: intersected,
        nameTable: adapter.index(intersected),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId], ...warning };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, revolvedTool)) continue;
      const intersected = adapter.intersect(next[i].shape, revolvedTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: intersected,
        nameTable: adapter.index(intersected),
      };
      touched.push(next[i].bodyId);
    }
    if (touched.length === 0) {
      throw new Error('Intersect does not overlap any body.');
    }
    return { kind: 'solid', bodies: next, touched, ...warning };
  }

  if (operation === 'join') {
    let joinIdx = hostIndex;
    if (joinIdx < 0) {
      // Fall back to the sketch's hosted body if the revolved profile sits on an existing face.
      for (const p of storedProfiles(feature)) {
        const sk = doc.features.find((f) => f.id === p.sketch && f.type === 'sketch');
        const hostRef = sk?.refs?.host;
        const planeRef = sk?.refs?.plane;
        const topoRef =
          hostRef && !Array.isArray(hostRef) && hostRef.kind === 'topo'
            ? hostRef
            : planeRef && !Array.isArray(planeRef) && planeRef.kind === 'topo'
              ? planeRef
              : null;
        const refBody =
          topoRef?.body ?? (sk?.params.hostFace as { body?: string } | undefined)?.body;
        if (refBody) {
          const idx = next.findIndex((b) => b.bodyId === refBody);
          if (idx >= 0) {
            joinIdx = idx;
            break;
          }
        }
      }
    }
    if (joinIdx < 0) {
      joinIdx = next.findIndex((b) => adapter.overlaps(b.shape, revolvedTool));
    }
    if (joinIdx < 0) {
      joinIdx = next.findIndex((b) => adapter.bboxesOverlap(b.shape, revolvedTool));
    }
    if (joinIdx >= 0) {
      const joined = adapter.joinTouching(next[joinIdx].shape, revolvedTool);
      next[joinIdx] = {
        bodyId: next[joinIdx].bodyId,
        shape: joined,
        nameTable: adapter.index(joined),
      };
      return { kind: 'solid', bodies: next, touched: [next[joinIdx].bodyId], ...warning };
    }
  }

  const bodyId = requested || `body_${feature.id}`;
  const added = next.filter((body) => body.bodyId !== bodyId);
  added.push({
    bodyId,
    shape: revolvedTool,
    nameTable: adapter.index(revolvedTool),
  });
  return { kind: 'solid', bodies: added, touched: [bodyId], ...warning };
});
