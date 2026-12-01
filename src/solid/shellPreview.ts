import { DocumentModel, FeatureNode, Ref } from '../core/document/types';
import type { ShellFaceRef } from './shell';

export const SHELL_PREVIEW_ID = 'preview_shell';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function shellPreviewDocument(
  doc: DocumentModel,
  params: { thickness: string; body: string; openings: ShellFaceRef[] },
): DocumentModel {
  const baseFeatures = doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const refs: Record<string, Ref | Ref[]> = { openings: params.openings };
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map(withoutKernelStatus),
      {
        id: SHELL_PREVIEW_ID,
        type: 'solid.shell',
        typeVersion: 1,
        name: 'Preview Shell',
        suppressed: false,
        params: { thickness: params.thickness, body: params.body },
        refs,
      },
    ],
  };
}
