import type { FeatureNode, Ref } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import type { ChamferCornerFlavor, ChamferMode } from './chamfer';
import type { ConcentricWallRef, VertexTargetRef } from './fillet';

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
  const cornerFlavor: ChamferCornerFlavor =
    feature.params.cornerFlavor === 'mitre' || feature.params.cornerFlavor === 'setback'
      ? feature.params.cornerFlavor
      : 'patch';
  const concentricWall = feature.params.concentricWall === true;
  const concentricWallRef: ConcentricWallRef =
    feature.params.concentricWallRef === 'inner' ? 'inner' : 'outer';
  const distance1 = lengthMm((feature.params.distance1 as ExpressionInput | undefined) ?? '0', ctx);
  if (distance1 <= 0) throw new Error('Chamfer distance must be greater than zero.');
  const distance2 = mode === 'twoDistance'
    ? lengthMm((feature.params.distance2 as ExpressionInput | undefined) ?? (feature.params.distance1 as ExpressionInput | undefined) ?? '0', ctx)
    : distance1;
  if (distance2 <= 0) throw new Error('Chamfer distance must be greater than zero.');

  const vertices = vertexTargetsOf(feature);
  if (vertices.length > 0) {
    const byBody = new Map<string, VertexTargetRef[]>();
    for (const v of vertices) {
      const host = bodies.find((body) => body.bodyId === v.body) ?? (bodies.length === 1 ? bodies[0] : undefined);
      if (!host) throw new Error('Chamfer needs the solid that owns the vertex.');
      const list = byBody.get(host.bodyId) ?? [];
      list.push(v);
      byBody.set(host.bodyId, list);
    }
    const next = bodies.slice();
    const touched: string[] = [];
    for (const [bodyId, group] of byBody) {
      const index = next.findIndex((body) => body.bodyId === bodyId);
      if (index < 0) throw new Error('Chamfer needs the solid that owns the vertex.');
      const host = next[index]!;
      const built = adapter.chamferVertices(
        host.shape,
        distance1,
        group.map((v) => ({
          point: v.point,
          cutAxis: v.cutAxis,
          edgeDirs: v.edgeDirs,
          edgeDistances: v.edgeDistances,
        })),
        feature.id,
      );
      next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
      touched.push(host.bodyId);
    }
    return { kind: 'solid', bodies: next, touched };
  }

  const refs = topoEdgeRefs(feature);
  if (refs.length === 0) throw new Error('Chamfer needs an edge.');
  const rawSwapped = Array.isArray(feature.params.swapped) ? feature.params.swapped : [];
  const grouped = new Map<string, { refs: Extract<Ref, { kind: 'topo' }>[]; swapped: unknown[] }>();
  for (let i = 0; i < refs.length; i += 1) {
    const ref = refs[i]!;
    const host = bodies.find((body) => body.bodyId === ref.body) ?? (bodies.length === 1 ? bodies[0] : undefined);
    if (!host) throw new Error('Chamfer needs the solid that owns the edge.');
    const entry = grouped.get(host.bodyId) ?? { refs: [], swapped: [] };
    entry.refs.push(ref);
    entry.swapped.push(rawSwapped[i]);
    grouped.set(host.bodyId, entry);
  }

  const next = bodies.slice();
  const touched: string[] = [];
  let warning: string | undefined;
  for (const [bodyId, entry] of grouped) {
    const index = next.findIndex((body) => body.bodyId === bodyId);
    if (index < 0) throw new Error('Chamfer needs the solid that owns the edge.');
    const host = next[index]!;
    const resolved = resolveChamferEdges(host, entry.refs, entry.swapped);
    if (resolved.warning) warning = resolved.warning;
    const built = adapter.chamferNamedEdges(host.shape, {
      distance1,
      distance2,
      mode,
      edgeNames: resolved.names,
      swapped: resolved.swapped,
      cornerFlavor,
      concentricWall,
      concentricWallRef,
      featureId: feature.id,
    });
    next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
    touched.push(host.bodyId);
  }
  return {
    kind: 'solid',
    bodies: next,
    touched,
    ...(warning ? { status: 'warning' as const, statusMessage: warning } : {}),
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
  const missing: string[] = [];
  let firstError: string | undefined;
  let warning: string | undefined;
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    const isSwapped = Boolean(rawSwapped[i]);
    const result = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
    if (result.status === 'error' || result.entities.length === 0) {
      missing.push(ref.name);
      if (!firstError) {
        firstError =
          result.message || `Reference lost: entity '${ref.name}' could not be resolved after regeneration. Pick again.`;
      }
      continue;
    }
    if (result.status === 'warning' && result.message) warning = result.message;
    for (const entity of result.entities) {
      if (!names.includes(entity.name)) {
        names.push(entity.name);
        swapped.push(isSwapped);
      }
    }
  }
  if (names.length === 0) {
    throw new Error(firstError || 'Chamfer needs an edge.');
  }
  if (missing.length > 0) {
    const skipMsg =
      missing.length === 1
        ? '1 edge no longer exists and was skipped.'
        : `${missing.length} edges no longer exist and were skipped.`;
    warning = warning ? `${warning} ${skipMsg}` : skipMsg;
  }
  return { names, swapped, warning };
}
