import { DocumentModel, FeatureNode, Ref } from '../core/document/types';
import type { CombineClearanceFaceRef, CombineClearanceScope, CombineOperation } from './combine';

export const COMBINE_PREVIEW_ID = 'preview_combine';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function combinePreviewDocument(
  doc: DocumentModel,
  params: {
    operation: CombineOperation;
    targetBodies: string[];
    toolBodies: string[];
    keepTools: boolean;
    clearance?: string;
    clearanceScope?: CombineClearanceScope;
    clearanceFaces?: CombineClearanceFaceRef[];
  },
): DocumentModel {
  const baseFeatures =
    doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const featParams: Record<string, unknown> = {
    operation: params.operation,
    targetBodies: params.targetBodies,
    toolBodies: params.toolBodies,
    keepTools: params.keepTools,
  };
  const refs: Record<string, Ref[]> = {
    targetBodies: params.targetBodies.map((id) => ({ kind: 'body' as const, id })),
    toolBodies: params.toolBodies.map((id) => ({ kind: 'body' as const, id })),
  };
  if (params.operation === 'cut' && params.clearance !== undefined) {
    featParams.clearance = params.clearance;
    featParams.clearanceScope = params.clearanceScope === 'faces' ? 'faces' : 'all';
    if (featParams.clearanceScope === 'faces' && params.clearanceFaces?.length) {
      refs.clearanceFaces = params.clearanceFaces;
    }
  }
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map(withoutKernelStatus),
      {
        id: COMBINE_PREVIEW_ID,
        type: 'solid.combine',
        typeVersion: 1,
        name: 'Preview Combine',
        suppressed: false,
        params: featParams,
        refs,
      },
    ],
  };
}
