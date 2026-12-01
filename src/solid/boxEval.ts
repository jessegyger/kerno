/**
 * Test fixture, not a product feature. Kernel tests start a solid with this.
 * There is no box tool and no box HUD.
 */
import { type ExpressionInput, lengthMm } from '../core/expressions/parameters';
import { registerFeatureEvaluator } from '../kernel/featureEval';

registerFeatureEvaluator('solid.box', (adapter, _doc, feature, bodies, ctx) => {
  if (bodies.length) throw new Error('A box starts the solid. This part already has one.');
  const width = lengthMm((feature.params.width as ExpressionInput | undefined) ?? '40mm', ctx);
  const depth = lengthMm((feature.params.depth as ExpressionInput | undefined) ?? '40mm', ctx);
  const height = lengthMm((feature.params.height as ExpressionInput | undefined) ?? '30mm', ctx);
  if (width <= 0 || depth <= 0 || height <= 0) {
    throw new Error('Box width, depth, and height must be greater than zero.');
  }
  const built = adapter.createBox(feature.id, width, depth, height);
  return {
    kind: 'solid',
    bodies: [{ bodyId: 'body_main', shape: built.shape, nameTable: built.nameTable }],
    touched: ['body_main'],
  };
});
