import type { FeatureNode, FeatureStatus } from '../core/document/types';
import type { SMLibKernelAdapter, ShapeHandle } from '../kernel/adapter';
import type { BuiltBody, EvalOutcome } from '../kernel/featureEval';
import type { NameTable } from '../core/naming/names';
import type { PrimitiveOperation } from './sphere';

/**
 * Shared New Body / Join / Cut / Intersect boolean evaluator for all solid primitives
 * (box, cylinder, sphere, torus, pipe, coil). Honors optional `feature.params.targets`
 * when specified so multi-body designs only modify targeted participant bodies.
 */
export function applyPrimitiveBoolean(
  adapter: SMLibKernelAdapter,
  feature: FeatureNode,
  bodies: BuiltBody[],
  tool: { shape: ShapeHandle; nameTable: NameTable },
  operation: PrimitiveOperation,
  hostBodyId?: string,
  warningMessage?: string,
): EvalOutcome {
  const requested =
    typeof feature.params.body === 'string' && feature.params.body
      ? feature.params.body
      : hostBodyId ?? '';
  const requestedTargets = Array.isArray(feature.params.targets)
    ? (feature.params.targets as unknown[]).filter((t): t is string => typeof t === 'string' && t.length > 0)
    : [];
  const targetSet = requestedTargets.length > 0 ? new Set(requestedTargets) : null;
  const hostIndex = bodies.findIndex((b) => b.bodyId === requested);
  const next = bodies.slice();
  const touched: string[] = [];
  const warning: { status?: FeatureStatus; statusMessage?: string } = warningMessage
    ? { status: 'warning', statusMessage: warningMessage }
    : {};

  if (operation === 'cut') {
    for (let i = 0; i < next.length; i += 1) {
      if (targetSet && !targetSet.has(next[i].bodyId)) continue;
      if (!adapter.overlaps(next[i].shape, tool.shape)) continue;
      const cut = adapter.cutFlush(next[i].shape, tool.shape);
      next[i] = {
        bodyId: next[i].bodyId,
        shape: cut,
        nameTable: adapter.index(cut),
      };
      touched.push(next[i].bodyId);
    }
    if (touched.length === 0) {
      if (hostIndex >= 0 && (!targetSet || targetSet.has(next[hostIndex].bodyId))) {
        const cut = adapter.cutFlush(next[hostIndex].shape, tool.shape);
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
    return {
      kind: 'solid',
      bodies: next,
      touched,
      ...(!targetSet ? { spatialProbe: tool.shape } : {}),
      ...warning,
    };
  }

  if (operation === 'intersect') {
    if (
      hostIndex >= 0 &&
      (!targetSet || targetSet.has(next[hostIndex].bodyId)) &&
      adapter.overlaps(next[hostIndex].shape, tool.shape)
    ) {
      const intersected = adapter.intersect(next[hostIndex].shape, tool.shape);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: intersected,
        nameTable: adapter.index(intersected),
      };
      return {
        kind: 'solid',
        bodies: next,
        touched: [next[hostIndex].bodyId],
        ...(!targetSet ? { spatialProbe: tool.shape } : {}),
        ...warning,
      };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (targetSet && !targetSet.has(next[i].bodyId)) continue;
      if (!adapter.overlaps(next[i].shape, tool.shape)) continue;
      const intersected = adapter.intersect(next[i].shape, tool.shape);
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
    return {
      kind: 'solid',
      bodies: next,
      touched,
      ...(!targetSet ? { spatialProbe: tool.shape } : {}),
      ...warning,
    };
  }

  if (operation === 'join') {
    if (targetSet && targetSet.size > 0) {
      for (let i = 0; i < next.length; i += 1) {
        if (!targetSet.has(next[i].bodyId)) continue;
        const joined = adapter.fuseFlush(next[i].shape, tool.shape, true);
        next[i] = {
          bodyId: next[i].bodyId,
          shape: joined,
          nameTable: adapter.index(joined),
        };
        touched.push(next[i].bodyId);
      }
      if (touched.length > 0) {
        return { kind: 'solid', bodies: next, touched, ...warning };
      }
    }
    if (hostIndex >= 0) {
      const joined = adapter.fuseFlush(next[hostIndex].shape, tool.shape, true);
      next[hostIndex] = {
        bodyId: next[hostIndex].bodyId,
        shape: joined,
        nameTable: adapter.index(joined),
      };
      return { kind: 'solid', bodies: next, touched: [next[hostIndex].bodyId], ...warning };
    }
    for (let i = 0; i < next.length; i += 1) {
      if (!adapter.overlaps(next[i].shape, tool.shape)) continue;
      const joined = adapter.joinTouching(next[i].shape, tool.shape);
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
    shape: tool.shape,
    nameTable: tool.nameTable,
  });
  return { kind: 'solid', bodies: added, touched: [bodyId], ...warning };
}
