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
import './torus';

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

function resolveTorusFrame(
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

registerFeatureEvaluator('solid.torus', (adapter, doc, feature, bodies, ctx) => {
  const diameter = lengthMm((feature.params.diameter as ExpressionInput | undefined) ?? '40mm', ctx);
  if (!(diameter > 0)) {
    throw new Error('Torus diameter must be greater than zero.');
  }
  const thickness = lengthMm((feature.params.thickness as ExpressionInput | undefined) ?? '10mm', ctx);
  if (!(thickness > 0)) {
    throw new Error('Torus thickness must be greater than zero.');
  }

  const majorRadius = diameter / 2;
  const minorRadius = thickness / 2;
  if (minorRadius >= majorRadius) {
    throw new Error('Torus thickness must be smaller than its diameter.');
  }

  const operation = (feature.params.operation as PrimitiveOperation | undefined) ?? 'new_body';
  const { center, normal, hostBodyId, warning: warningMessage } = resolveTorusFrame(
    adapter,
    doc,
    feature,
    bodies,
  );

  const built = adapter.createTorus(feature.id, center, normal, majorRadius, minorRadius);
  const torusTool = built.shape;

  const requested =
    typeof feature.params.body === 'string' && feature.params.body
      ? feature.params.body
      : hostBodyId ?? '';
  const hostIndex = bodies.findIndex((b) => b.bodyId === requested);
  const next = bodies.slice();
  const touched: string[] = [];
  const warning = warningMessage
    ? { status: 'warning' as const, statusMessage: warningMessage }
    : {};

  if (operation === 'cut') {
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, torusTool)) continue;
      const cut = adapter.cut(next[i].shape, torusTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: cut,
        nameTable: adapter.index(cut),
      };
      touched.push(next[i].bodyId);
    }
    if (touched.length === 0) {
      if (hostIndex >= 0) {
        const cut = adapter.cut(next[hostIndex].shape, torusTool);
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
    if (hostIndex >= 0 && adapter.overlaps(next[hostIndex].shape, torusTool)) {
      const intersected = adapter.intersect(next[hostIndex].shape, torusTool);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: intersected,
        nameTable: adapter.index(intersected),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId], ...warning };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, torusTool)) continue;
      const intersected = adapter.intersect(next[i].shape, torusTool);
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
    if (hostIndex >= 0) {
      const joined = adapter.joinTouching(next[hostIndex].shape, torusTool);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: joined,
        nameTable: adapter.index(joined),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId], ...warning };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, torusTool)) continue;
      const joined = adapter.joinTouching(next[i].shape, torusTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: joined,
        nameTable: adapter.index(joined),
      };
      return { kind: 'solid', bodies: next, touched: [next[i].bodyId], ...warning };
    }
  }

  const bodyId = requested && operation !== 'new_body' ? requested : `body_${feature.id}`;
  const added = next.filter((body) => body.bodyId !== bodyId);
  added.push({
    bodyId,
    shape: torusTool,
    nameTable: built.nameTable,
  });
  return { kind: 'solid', bodies: added, touched: [bodyId], ...warning };
});
