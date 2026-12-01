/**
 * The part of the document that changes the solid.
 * Kernel status written back after a rebuild is left out, so a rebuild does not start another one.
 */
import { DocumentModel, FeatureNode } from './types';

/**
 * Strip purely visual fields (like 2D dimension label positions) that never affect solid geometry
 * so dragging a dimension label does not trigger a full kernel rebuild.
 */
export function recipeFeatureParams(feature: FeatureNode): Record<string, unknown> {
  const params = feature.params;
  if (feature.type !== 'sketch' || !params || typeof params !== 'object') return params;
  const dims = (params as { dimensions?: Record<string, Record<string, unknown>> }).dimensions;
  if (!dims || typeof dims !== 'object') return params;
  let stripped = false;
  const cleanDims: Record<string, Record<string, unknown>> = {};
  for (const [id, dim] of Object.entries(dims)) {
    if (dim && typeof dim === 'object' && 'textPos' in dim) {
      const { textPos: _ignored, ...rest } = dim;
      cleanDims[id] = rest;
      stripped = true;
    } else {
      cleanDims[id] = dim;
    }
  }
  if (!stripped) return params;
  return { ...params, dimensions: cleanDims };
}

export function documentRecipeKey(doc: DocumentModel): string {
  return JSON.stringify({
    units: doc.units,
    parameters: doc.parameters,
    rollbackIndex: doc.rollbackIndex,
    features: doc.features.map((feature) => ({
      id: feature.id,
      type: feature.type,
      typeVersion: feature.typeVersion,
      suppressed: feature.suppressed,
      params: recipeFeatureParams(feature),
      refs: feature.refs,
    })),
  });
}
