import { registerFeatureEvaluator } from '../kernel/featureEval';

registerFeatureEvaluator('solid.removeBody', (_adapter, _doc, feature, bodies) => {
  const targetId = typeof feature.params.body === 'string' ? feature.params.body : '';
  if (!targetId) return { kind: 'pass' };
  return {
    kind: 'solid',
    bodies: bodies.filter((body) => body.bodyId !== targetId),
    touched: [],
  };
});
