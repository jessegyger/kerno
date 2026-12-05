import type { FeatureNode, Ref } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import type { ChamferMode } from './chamfer';
import type { VertexTargetRef } from './fillet';

function vertexTargetsOf(feature: FeatureNode): VertexTargetRef[] {
  const raw = feature.params.vertices;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (v): v is VertexTargetRef =>
      !!v &&
      typeof v === 'object' &&
      typeof (v as VertexTargetRef).body === 'string' &&
      Array.isArray((v as VertexTargetRef).point) &&
      (v as VertexTargetRef).point.length === 3,
  );
}

registerFeatureEvaluator('solid.chamfer', (adapter, _doc, feature, bodies, ctx) => {
  if (!bodies.length) throw new Error('A chamfer needs a solid before it.');
  const mode: ChamferMode = feature.params.mode === 'twoDistance' ? 'twoDistance' : 'equal';
  const distance1 = lengthMm((feature.params.distance1 as ExpressionInput | undefined) ?? '0', ctx);
  if (distance1 <= 0) throw new Error('Chamfer distance must be greater than zero.');
  const distance2 = mode === 'twoDistance'
    ? lengthMm((feature.params.distance2 as ExpressionInput | undefined) ?? (feature.params.distance1 as ExpressionInput | undefined) ?? '0', ctx)
    : distance1;
  if (distance2 <= 0) throw new Error('Chamfer distance must be greater than zero.');

  const vertices = vertexTargetsOf(feature);
  if (vertices.length > 0) {
    const host = bodies.find((body) => body.bodyId === vertices[0]!.body) ?? (bodies.length === 1 ? bodies[0] : undefined);
    if (!host) throw new Error('Chamfer needs the solid that owns the vertex.');
    const built = adapter.chamferVertices(
      host.shape,
      distance1,
      vertices.map((v) => ({
        point: v.point,
        cutAxis: v.cutAxis,
        edgeDirs: v.edgeDirs,
        edgeDistances: v.edgeDistances,
      })),
      feature.id,
    );
    const next = bodies.slice();
    const index = bodies.indexOf(host);
    next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
    return { kind: 'solid', bodies: next, touched: [host.bodyId] };
  }

  const refs = topoEdgeRefs(feature);
  if (refs.length === 0) throw new Error('Chamfer needs an edge.');
  const host = bodies.find((body) => body.bodyId === refs[0].body) ?? (bodies.length === 1 ? bodies[0] : undefined);
  if (!host) throw new Error('Chamfer needs the solid that owns the edge.');
  const rawSwapped = Array.isArray(feature.params.swapped) ? feature.params.swapped : [];
  const resolved = resolveChamferEdges(host, refs, rawSwapped);
  const built = adapter.chamferNamedEdges(host.shape, {
    distance1,
    distance2,
    mode,
    edgeNames: resolved.names,
    swapped: resolved.swapped,
    featureId: feature.id,
  });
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

function resolveChamferEdges(
  host: BuiltBody,
  refs: Extract<Ref, { kind: 'topo' }>[],
  rawSwapped: unknown[],
): { names: string[]; swapped: boolean[]; warning?: string } {
  const names: string[] = [];
  const swapped: boolean[] = [];
  let warning: string | undefined;
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    const isSwapped = Boolean(rawSwapped[i]);
    const result = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
    if (result.status === 'error' || result.entities.length === 0) {
      throw new Error(result.message || `Reference lost: entity '${ref.name}' could not be resolved after regeneration. Pick again.`);
    }
    if (result.status === 'warning' && result.message) warning = result.message;
    for (const entity of result.entities) {
      if (!names.includes(entity.name)) {
        names.push(entity.name);
        swapped.push(isSwapped);
      }
    }
  }
  if (names.length === 0) throw new Error('Chamfer needs an edge.');
  return { names, swapped, warning };
}
