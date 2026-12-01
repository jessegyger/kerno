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
import { boxWorldCenter } from './box';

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

const DEFAULT_PLANE: PrimitivePlane = {
  kind: 'datum',
  datum: 'xy',
  origin: [0, 0, 0],
  x: [1, 0, 0],
  y: [0, 1, 0],
  normal: [0, 0, 1],
};

function resolveBoxFrame(
  adapter: SMLibKernelAdapter,
  doc: DocumentModel,
  feature: FeatureNode,
  bodies: BuiltBody[],
): { corner: Vec3; plane: PrimitivePlane; hostBodyId?: string; warning?: string } {
  const storedCorner = asVec3(feature.params.corner);
  const uv = asUv(feature.params.cornerUv);
  const plane = (feature.params.plane as PrimitivePlane | undefined) ?? DEFAULT_PLANE;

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
        if (liveFrame && storedCorner) {
          const dx = storedCorner[0] - liveFrame.center[0];
          const dy = storedCorner[1] - liveFrame.center[1];
          const dz = storedCorner[2] - liveFrame.center[2];
          const alongN = dx * liveFrame.normal[0] + dy * liveFrame.normal[1] + dz * liveFrame.normal[2];
          const projected: Vec3 = [
            storedCorner[0] - liveFrame.normal[0] * alongN,
            storedCorner[1] - liveFrame.normal[1] * alongN,
            storedCorner[2] - liveFrame.normal[2] * alongN,
          ];
          return {
            corner: projected,
            plane: { ...plane, normal: liveFrame.normal },
            hostBodyId: host.bodyId,
            ...(resolved.status === 'warning'
              ? { warning: resolved.message || 'Placement face was split; using best match.' }
              : {}),
          };
        }
        return {
          corner: storedCorner ?? entity.signature.centroid,
          plane,
          hostBodyId: host.bodyId,
        };
      }
    }
  }

  if (plane.kind === 'construction' && plane.constructionId && uv) {
    const live = resolveDocumentConstructionPlanes(doc).find((p) => p.id === plane.constructionId);
    if (live) {
      return {
        corner: [
          live.origin[0] + live.x[0] * uv[0] + live.y[0] * uv[1],
          live.origin[1] + live.x[1] * uv[0] + live.y[1] * uv[1],
          live.origin[2] + live.x[2] * uv[0] + live.y[2] * uv[1],
        ],
        plane: { ...plane, origin: live.origin, x: live.x, y: live.y, normal: live.normal },
      };
    }
  }

  if (storedCorner) {
    return { corner: storedCorner, plane, hostBodyId: plane.body };
  }
  if (uv) {
    return { corner: worldCenterFromPlane(plane, uv), plane, hostBodyId: plane.body };
  }
  return { corner: plane.origin, plane, hostBodyId: plane.body };
}

registerFeatureEvaluator('solid.box', (adapter, doc, feature, bodies, ctx) => {
  // Legacy centered solid.box fixture ({ width, height, depth } with no corner/plane)
  if (feature.params.corner === undefined && feature.params.plane === undefined) {
    const w = lengthMm((feature.params.width as ExpressionInput | undefined) ?? '40mm', ctx);
    const h = lengthMm((feature.params.height as ExpressionInput | undefined) ?? '40mm', ctx);
    const d = lengthMm((feature.params.depth as ExpressionInput | undefined) ?? '40mm', ctx);
    const built = adapter.createBox(feature.id, w, h, d);
    const next = bodies.filter((b) => b.bodyId !== 'body_main');
    next.push({ bodyId: 'body_main', shape: built.shape, nameTable: built.nameTable });
    return { kind: 'solid', bodies: next, touched: ['body_main'] };
  }

  const length = lengthMm((feature.params.length as ExpressionInput | undefined) ?? '40mm', ctx);
  const width = lengthMm((feature.params.width as ExpressionInput | undefined) ?? '40mm', ctx);
  const height = lengthMm((feature.params.height as ExpressionInput | undefined) ?? '40mm', ctx);
  if (!(Math.abs(length) > 1e-4) || !(Math.abs(width) > 1e-4) || !(Math.abs(height) > 1e-4)) {
    throw new Error('Box length, width, and height must all be non-zero.');
  }

  const operation = (feature.params.operation as PrimitiveOperation | undefined) ?? 'new_body';
  const { corner, plane, hostBodyId, warning: warningMessage } = resolveBoxFrame(
    adapter,
    doc,
    feature,
    bodies,
  );

  const center = boxWorldCenter(corner, plane, length, width, height);
  const built = adapter.createOrientedBox(
    feature.id,
    center,
    plane.x,
    plane.y,
    plane.normal,
    Math.abs(length),
    Math.abs(width),
    Math.abs(height),
  );
  const boxTool = built.shape;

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
      if (!adapter.overlaps(next[i].shape, boxTool)) continue;
      const cut = adapter.cut(next[i].shape, boxTool);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: cut,
        nameTable: adapter.index(cut),
      };
      touched.push(next[i].bodyId);
    }
    if (touched.length === 0) {
      if (hostIndex >= 0) {
        const cut = adapter.cut(next[hostIndex].shape, boxTool);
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
    if (hostIndex >= 0 && adapter.overlaps(next[hostIndex].shape, boxTool)) {
      const intersected = adapter.intersect(next[hostIndex].shape, boxTool);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: intersected,
        nameTable: adapter.index(intersected),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId], ...warning };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, boxTool)) continue;
      const intersected = adapter.intersect(next[i].shape, boxTool);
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
      const joined = adapter.joinTouching(next[hostIndex].shape, boxTool);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: joined,
        nameTable: adapter.index(joined),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId], ...warning };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, boxTool)) continue;
      const joined = adapter.joinTouching(next[i].shape, boxTool);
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
    shape: boxTool,
    nameTable: built.nameTable,
  });
  return { kind: 'solid', bodies: added, touched: [bodyId], ...warning };
});
