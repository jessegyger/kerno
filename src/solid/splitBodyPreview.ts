import type { DocumentModel, FeatureNode } from '../core/document/types';
import { splitToolRefs, type SplitBodyToolRef } from './splitBody';

export const SPLIT_BODY_PREVIEW_ID = 'preview_split_body';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function splitBodyPreviewDocument(
  doc: DocumentModel,
  params: {
    targetBodies: string[];
    tool: SplitBodyToolRef;
    extendTool: boolean;
  },
): DocumentModel {
  const baseFeatures =
    doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map(withoutKernelStatus),
      {
        id: SPLIT_BODY_PREVIEW_ID,
        type: 'solid.splitBody',
        typeVersion: 1,
        name: 'Preview Split Body',
        suppressed: false,
        params: {
          targetBodies: params.targetBodies,
          tool: params.tool,
          extendTool: params.extendTool,
        },
        refs: {
          targetBodies: params.targetBodies.map((id) => ({ kind: 'body' as const, id })),
          tool: splitToolRefs(params.tool),
        },
      },
    ],
  };
}
