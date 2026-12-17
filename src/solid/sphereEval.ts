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
import './sphere';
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

function resolveSphereCenter(
  adapter: SMLibKernelAdapter,
  doc: DocumentModel,
  feature: FeatureNode,
  bodies: BuiltBody[],
): { center: Vec3; hostBodyId?: string; warning?: string } {
  const storedCenter = asVec3(feature.params.center);
  const uv = asUv(feature.params.centerUv);
  const plane = feature.params.plane as PrimitivePlane | undefined;

  // If anchored to a planar solid face via TopoRef, re-project center onto the live face plane
  // so upstream edits that shift the face move the sphere with it.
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
        const liveFrame = adapter.faceFrame(host.shape, entity.name);
        if (liveFrame && storedCenter) {
          const dx = storedCenter[0] - liveFrame.center[0];
          const dy = storedCenter[1] - liveFrame.center[1];
          const dz = storedCenter[2] - liveFrame.center[2];
          const alongN = dx * liveFrame.normal[0] + dy * liveFrame.normal[1] + dz * liveFrame.normal[2];
          const projected: Vec3 = [
            storedCenter[0] - liveFrame.normal[0] * alongN,
            storedCenter[1] - liveFrame.normal[1] * alongN,
            storedCenter[2] - liveFrame.normal[2] * alongN,
          ];
          return {
            center: projected,
            hostBodyId: host.bodyId,
            ...(resolved.status === 'warning'
              ? { warning: resolved.message || 'Placement face was split; using best match.' }
              : {}),
          };
        }
        return {
          center: storedCenter ?? entity.signature.centroid,
          hostBodyId: host.bodyId,
        };
      }
    }
  }

  // If anchored to a construction plane, evaluate its live frame.
  if (plane?.kind === 'construction' && plane.constructionId && uv) {
    const live = resolveDocumentConstructionPlanes(doc).find((p) => p.id === plane.constructionId);
    if (live) {
      return {
        center: [
          live.origin[0] + live.x[0] * uv[0] + live.y[0] * uv[1],
          live.origin[1] + live.x[1] * uv[0] + live.y[1] * uv[1],
          live.origin[2] + live.x[2] * uv[0] + live.y[2] * uv[1],
        ],
      };
    }
  }

  if (storedCenter) {
    return { center: storedCenter, hostBodyId: plane?.body };
  }
  if (plane && uv) {
    return { center: worldCenterFromPlane(plane, uv), hostBodyId: plane.body };
  }
  return { center: [0, 0, 0] };
}

registerFeatureEvaluator('solid.sphere', (adapter, doc, feature, bodies, ctx) => {
  const diameter = lengthMm((feature.params.diameter as ExpressionInput | undefined) ?? '40mm', ctx);
  if (!(diameter > 0)) {
    throw new Error('Sphere diameter must be greater than zero.');
  }
  const radius = diameter / 2;
  const operation = (feature.params.operation as PrimitiveOperation | undefined) ?? 'new_body';
  const { center, hostBodyId, warning: warningMessage } = resolveSphereCenter(
    adapter,
    doc,
    feature,
    bodies,
  );

  const built = adapter.createSphere(feature.id, center, radius);
  return applyPrimitiveBoolean(adapter, feature, bodies, built, operation, hostBodyId, warningMessage);
});
