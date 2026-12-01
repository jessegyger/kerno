import type { FeatureNode, Ref } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';

registerFeatureEvaluator('solid.fillet', (adapter, _doc, feature, bodies, ctx) => {
  if (!bodies.length) throw new Error('A fillet needs a solid before it.');
  const radius = lengthMm((feature.params.radius as ExpressionInput | undefined) ?? '0', ctx);
  if (radius <= 0) throw new Error('Fillet radius must be greater than zero.');
  const refs = topoEdgeRefs(feature);
  if (refs.length === 0) throw new Error('Fillet needs an edge.');
  const host = bodies.find((body) => body.bodyId === refs[0].body) ?? (bodies.length === 1 ? bodies[0] : undefined);
  if (!host) throw new Error('Fillet needs the solid that owns the edge.');
  const resolved = resolveFilletEdges(host, refs);
  const built = adapter.filletNamedEdges(host.shape, radius, resolved.names, feature.id);
  const next = bodies.slice();
  const index = bodies.indexOf(host);
  next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
  return {
    kind: 'solid',
    bodies: next,
    touched: [host.bodyId],
    ...(resolved.warning ? { status: 'warning' as const, statusMessage: resolved.warning } : {}),
  };
});

function topoEdgeRefs(feature: FeatureNode): Extract<Ref, { kind: 'topo' }>[] {
  const refs = feature.refs.edges;
  const list = Array.isArray(refs) ? refs : refs ? [refs] : [];
  return list.filter((ref): ref is Extract<Ref, { kind: 'topo' }> => ref.kind === 'topo');
}

/**
 * Each stored edge resolves on the input solid. A miss fails this fillet only.
 * The names returned are the edges on this solid, not the names from an earlier rebuild.
 */
export function resolveFilletEdges(
  host: BuiltBody,
  refs: Extract<Ref, { kind: 'topo' }>[],
): { names: string[]; warning?: string } {
  const names: string[] = [];
  let warning: string | undefined;
  for (const ref of refs) {
    const result = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
    if (result.status === 'error' || result.entities.length === 0) {
      throw new Error(result.message || `Reference lost: entity '${ref.name}' could not be resolved after regeneration. Pick again.`);
    }
    if (result.status === 'warning' && result.message) warning = result.message;
    for (const entity of result.entities) {
      if (!names.includes(entity.name)) names.push(entity.name);
    }
  }
  if (names.length === 0) throw new Error('Fillet needs an edge.');
  return { names, warning };
}
