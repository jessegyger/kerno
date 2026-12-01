/**
 * Loft preview: the document up to the marker plus one throw-away loft feature.
 * It is built by the same command as a commit, so the preview and the result agree.
 */
import { globalCommandRegistry } from '../core/commands/registry';
import type { DocumentModel, FeatureNode } from '../core/document/types';
import type { LoftInput } from './loft';
import './loft';

export const LOFT_PREVIEW_ID = 'preview_loft';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

/** Throws the command's own sentence when the input cannot make a loft. */
export function loftPreviewDocument(doc: DocumentModel, input: LoftInput): DocumentModel {
  const baseFeatures =
    doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const base: DocumentModel = {
    ...doc,
    rollbackIndex: null,
    features: baseFeatures.map(withoutKernelStatus),
  };
  return globalCommandRegistry.execute(base, {
    type: 'solid.loft',
    version: 1,
    params: { ...input, id: LOFT_PREVIEW_ID, name: 'Preview Loft' },
  });
}
