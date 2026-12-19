import { DocumentModel, FeatureNode, Ref } from '../core/document/types';
import type { ThreadFaceRef } from './thread';

export const THREAD_PREVIEW_ID = 'preview_thread';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function threadPreviewDocument(
  doc: DocumentModel,
  params: Record<string, unknown>,
  face: ThreadFaceRef,
  mateFace?: ThreadFaceRef,
): DocumentModel {
  const baseFeatures = doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const refs: Record<string, Ref | Ref[]> = mateFace ? { face, mateFace } : { face };
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map(withoutKernelStatus),
      {
        id: THREAD_PREVIEW_ID,
        type: 'solid.thread',
        typeVersion: 1,
        name: 'Preview Thread',
        suppressed: false,
        params,
        refs,
      },
    ],
  };
}
