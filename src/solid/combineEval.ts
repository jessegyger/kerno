import type { FeatureNode, Ref } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import type { CombineOperation } from '../kernel/combine';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';

function readBodyIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function clearanceFaceRefs(feature: FeatureNode): Extract<Ref, { kind: 'topo' }>[] {
  const raw = feature.refs.clearanceFaces;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.filter((ref): ref is Extract<Ref, { kind: 'topo' }> => ref.kind === 'topo');
}

registerFeatureEvaluator('solid.combine', (adapter, _doc, feature, bodies, ctx) => {
  const targetIds = readBodyIds(feature.params.targetBodies ?? feature.params.targetBodyIds);
  const toolIds = readBodyIds(feature.params.toolBodies);
  if (targetIds.length === 0) throw new Error('Combine needs at least one target body.');
  if (toolIds.length === 0) throw new Error('Combine needs at least one tool body.');

  const targetSet = new Set(targetIds);
  const overlap = toolIds.filter((id) => targetSet.has(id));
  if (overlap.length > 0) {
    throw new Error(`Body cannot be both target and tool: ${overlap.join(', ')}.`);
  }

  const byId = new Map(bodies.map((body) => [body.bodyId, body]));
  const targets = targetIds.map((id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`Target body '${id}' was not found.`);
    return found;
  });
  const tools = toolIds.map((id) => {
    const found = byId.get(id);
    if (!found) throw new Error(`Tool body '${id}' was not found.`);
    return found;
  });

  const rawOp = feature.params.operation;
  const operation: CombineOperation =
    rawOp === 'cut' || rawOp === 'intersect' ? rawOp : 'join';
  const keepTools = feature.params.keepTools === true;

  let clearance = 0;
  let clearanceScope: 'all' | 'faces' = 'all';
  const clearanceFacesByBody = new Map<string, string[]>();
  let warning: string | undefined;

  if (operation === 'cut' && feature.params.clearance !== undefined) {
    clearance = lengthMm(feature.params.clearance as ExpressionInput, ctx);
    if (clearance < 0) {
      throw new Error('Cut clearance cannot be negative.');
    }
    clearanceScope = feature.params.clearanceScope === 'faces' ? 'faces' : 'all';
    if (clearance > 1e-6 && clearanceScope === 'faces') {
      const refs = clearanceFaceRefs(feature);
      for (const ref of refs) {
        const host = tools.find((b) => b.bodyId === ref.body);
        if (!host) continue;
        const resolved = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
        if (resolved.status === 'error' || resolved.entities.length === 0) {
          throw new Error(
            resolved.message ||
              `Reference lost: face '${ref.name}' on tool body '${ref.body}' could not be resolved. Pick again.`,
          );
        }
        if (resolved.status === 'warning' && resolved.message) warning = resolved.message;
        const list = clearanceFacesByBody.get(host.bodyId) ?? [];
        for (const entity of resolved.entities) {
          if (!list.includes(entity.name)) list.push(entity.name);
        }
        clearanceFacesByBody.set(host.bodyId, list);
      }
    }
  }

  const surviving = adapter.combineBodies({
    operation,
    targets: targets.map((b) => ({ id: b.bodyId, shape: b.shape })),
    tools: tools.map((b) => ({
      id: b.bodyId,
      shape: b.shape,
      clearance: operation === 'cut' ? clearance : 0,
      clearanceFaceNames:
        operation === 'cut' && clearanceScope === 'faces'
          ? (clearanceFacesByBody.get(b.bodyId) ?? [])
          : undefined,
    })),
  });
  const survivingMap = new Map(surviving.map((item) => [item.id, item]));
  const toolSet = new Set(toolIds);

  const next: BuiltBody[] = [];
  const touched: string[] = [];

  for (const body of bodies) {
    if (targetSet.has(body.bodyId)) {
      const updated = survivingMap.get(body.bodyId);
      if (updated) {
        next.push({
          bodyId: body.bodyId,
          shape: updated.shape,
          nameTable: updated.nameTable,
        });
        touched.push(body.bodyId);
      }
      continue;
    }
    if (toolSet.has(body.bodyId)) {
      if (keepTools) {
        next.push(body);
      }
      continue;
    }
    next.push(body);
  }

  return {
    kind: 'solid',
    bodies: next,
    touched,
    ...(warning ? { status: 'warning' as const, statusMessage: warning } : {}),
  };
});
