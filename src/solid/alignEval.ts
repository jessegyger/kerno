import { type ExpressionInput, angleDeg, lengthMm } from '../core/expressions/parameters';
import { registerFeatureEvaluator } from '../kernel/featureEval';

registerFeatureEvaluator('solid.align', (adapter, _doc, feature, bodies, ctx) => {
  if (!bodies.length) throw new Error('Align needs a solid body before it.');

  const tx = lengthMm((feature.params.tx as ExpressionInput | undefined) ?? '0 mm', ctx);
  const ty = lengthMm((feature.params.ty as ExpressionInput | undefined) ?? '0 mm', ctx);
  const tz = lengthMm((feature.params.tz as ExpressionInput | undefined) ?? '0 mm', ctx);
  const rxDeg = angleDeg((feature.params.rx as ExpressionInput | undefined) ?? '0 deg', ctx);
  const ryDeg = angleDeg((feature.params.ry as ExpressionInput | undefined) ?? '0 deg', ctx);
  const rzDeg = angleDeg((feature.params.rz as ExpressionInput | undefined) ?? '0 deg', ctx);

  const rawPivot = feature.params.pivot;
  const pivot: [number, number, number] =
    Array.isArray(rawPivot) && rawPivot.length === 3 && rawPivot.every((v) => typeof v === 'number' && Number.isFinite(v))
      ? [rawPivot[0], rawPivot[1], rawPivot[2]]
      : [0, 0, 0];

  const rawBodies = Array.isArray(feature.params.bodies)
    ? feature.params.bodies.filter((b): b is string => typeof b === 'string' && b.length > 0)
    : [];
  const primaryBody = typeof feature.params.body === 'string' && feature.params.body ? feature.params.body : '';
  const targetIds = rawBodies.length > 0 ? rawBodies : primaryBody ? [primaryBody] : [bodies[0].bodyId];

  const next = bodies.slice();
  const touched: string[] = [];
  for (const id of targetIds) {
    const index = next.findIndex((b) => b.bodyId === id);
    if (index < 0) throw new Error(`Target body '${id}' was not found.`);
    const host = next[index];
    const built = adapter.transformBody(host.shape, { tx, ty, tz, rxDeg, ryDeg, rzDeg, pivot, copy: false });
    next[index] = { bodyId: host.bodyId, shape: built.shape, nameTable: built.nameTable };
    touched.push(host.bodyId);
  }
  return { kind: 'solid', bodies: next, touched };
});
