import type { Ref } from '../core/document/types';
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { resolveTopoRef } from '../core/naming/names';
import { registerFeatureEvaluator, type BuiltBody } from '../kernel/featureEval';
import './shell';

registerFeatureEvaluator('solid.shell', (adapter, _doc, feature, bodies, ctx) => {
  if (!bodies.length) throw new Error('A shell needs a solid before it.');
  const thickness = lengthMm((feature.params.thickness as ExpressionInput | undefined) ?? '0', ctx);
  if (!(thickness > 0)) throw new Error('Shell thickness must be greater than zero.');

  const bodyId = typeof feature.params.body === 'string' ? feature.params.body : '';
  const host = bodies.find((body) => body.bodyId === bodyId) ?? (bodies.length === 1 ? bodies[0] : undefined);
  if (!host) throw new Error('Select a solid.');

  const names = openingNames(host, feature.refs.openings);
  const built = adapter.shellSolid(host.shape, thickness, names, feature.id);
  const next = bodies.slice();
  const index = bodies.indexOf(host);
  next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
  return { kind: 'solid', bodies: next, touched: [host.bodyId] };
});

function openingNames(host: BuiltBody, raw: Ref | Ref[] | undefined): string[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const names: string[] = [];
  for (const ref of list) {
    if (ref.kind !== 'topo') continue;
    const result = resolveTopoRef(ref.name, ref.signature, ref.policy, host.nameTable);
    if (result.status === 'error' || result.entities.length === 0) {
      throw new Error(result.message || `Reference lost: face '${ref.name}' could not be resolved. Pick again.`);
    }
    for (const entity of result.entities) {
      if (entity.name && !names.includes(entity.name)) names.push(entity.name);
    }
  }
  return names;
}
