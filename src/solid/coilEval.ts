import type { DocumentModel, FeatureNode } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import type { TopoRef } from '../core/naming/topoRef';
import type { SMLibKernelAdapter } from '../kernel/adapter';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import { resolveDocumentConstructionPlanes } from '../construction/planes';
import {
  worldCenterFromPlane,
  type PrimitiveOperation,
  type PrimitivePlane,
  type Vec3,
} from './sphere';
import type { CoilSection } from './coil';
import './coil';
import { applyPrimitiveBoolean } from './primitiveBoolean';

function asVec3(raw: unknown): Vec3 | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const x = Number(raw[0]);
  const y = Number(raw[1]);
  const z = Number(raw[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

function asUv(raw: unknown): [number, number] | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const u = Number(raw[0]);
  const v = Number(raw[1]);
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  return [u, v];
}

function resolveCoilFrame(
  adapter: SMLibKernelAdapter,
  doc: DocumentModel,
  feature: FeatureNode,
  bodies: BuiltBody[],
): { center: Vec3; normal: Vec3; hostBodyId?: string; warning?: string } {
  const storedCenter = asVec3(feature.params.center);
  const uv = asUv(feature.params.centerUv);
  const plane = feature.params.plane as PrimitivePlane | undefined;
  const fallbackNormal: Vec3 = plane?.normal ?? [0, 0, 1];

  const faceRef =
    feature.refs.face && !Array.isArray(feature.refs.face) && feature.refs.face.kind === 'topo'
      ? (feature.refs.face as TopoRef)
      : null;

  if (faceRef) {
    const host = bodies.find((b) => b.bodyId === faceRef.body);
    if (host) {
      const resolved = resolveTopoRef(faceRef.name, faceRef.signature, faceRef.policy, host.nameTable);
      if (resolved.status !== 'error' && resolved.entities.length > 0) {
        const entity = resolved.entities[0];
        const liveFrame = adapter.resolveFacePlane(host.shape, entity.name, storedCenter ?? undefined);
        if (liveFrame && storedCenter) {
          const dx = storedCenter[0] - liveFrame.origin[0];
          const dy = storedCenter[1] - liveFrame.origin[1];
          const dz = storedCenter[2] - liveFrame.origin[2];
          const alongN = dx * liveFrame.normal[0] + dy * liveFrame.normal[1] + dz * liveFrame.normal[2];
          const projected: Vec3 = [
            storedCenter[0] - liveFrame.normal[0] * alongN,
            storedCenter[1] - liveFrame.normal[1] * alongN,
            storedCenter[2] - liveFrame.normal[2] * alongN,
          ];
          return {
            center: projected,
            normal: liveFrame.normal,
            hostBodyId: host.bodyId,
            ...(resolved.status === 'warning'
              ? { warning: resolved.message || 'Placement face was split; using best match.' }
              : {}),
          };
        }
        return {
          center: storedCenter ?? entity.signature.centroid,
          normal: fallbackNormal,
          hostBodyId: host.bodyId,
        };
      }
    }
  }

  if (plane?.kind === 'construction' && plane.constructionId && uv) {
    const live = resolveDocumentConstructionPlanes(doc).find((p) => p.id === plane.constructionId);
    if (live) {
      return {
        center: [
          live.origin[0] + live.x[0] * uv[0] + live.y[0] * uv[1],
          live.origin[1] + live.x[1] * uv[0] + live.y[1] * uv[1],
          live.origin[2] + live.x[2] * uv[0] + live.y[2] * uv[1],
        ],
        normal: live.normal,
      };
    }
  }

  if (storedCenter) {
    return { center: storedCenter, normal: fallbackNormal, hostBodyId: plane?.body };
  }
  if (plane && uv) {
    return { center: worldCenterFromPlane(plane, uv), normal: fallbackNormal, hostBodyId: plane.body };
  }
  return { center: [0, 0, 0], normal: fallbackNormal };
}

registerFeatureEvaluator('solid.coil', (adapter, doc, feature, bodies, ctx) => {
  const diameter = lengthMm((feature.params.diameter as ExpressionInput | undefined) ?? '40mm', ctx);
  const height = lengthMm((feature.params.height as ExpressionInput | undefined) ?? '40mm', ctx);
  const sectionSize = lengthMm((feature.params.sectionSize as ExpressionInput | undefined) ?? '5mm', ctx);
  const rawRev = Number(feature.params.revolutions ?? 3);
  const revolutions = Number.isFinite(rawRev) && rawRev > 0 ? rawRev : 3;
  const rawAngle = Number(feature.params.angle ?? 0);
  const angleDeg = Number.isFinite(rawAngle) ? Math.max(-60, Math.min(60, rawAngle)) : 0;
  const section = (feature.params.section as CoilSection | undefined) ?? 'circular';

  if (!(diameter > 0)) throw new Error('Coil diameter must be greater than zero.');
  if (!(Math.abs(height) > 1e-4)) throw new Error('Coil height must be non-zero.');
  if (!(sectionSize > 0)) throw new Error('Coil section size must be greater than zero.');

  const radius = diameter / 2;
  const operation = (feature.params.operation as PrimitiveOperation | undefined) ?? 'new_body';
  const { center, normal, hostBodyId, warning: warningMessage } = resolveCoilFrame(
    adapter,
    doc,
    feature,
    bodies,
  );

  const built = adapter.createCoil(
    feature.id,
    center,
    normal,
    radius,
    height,
    revolutions,
    sectionSize,
    section,
    angleDeg,
  );
  return applyPrimitiveBoolean(adapter, feature, bodies, built, operation, hostBodyId, warningMessage);
});
