import { DocumentModel, FeatureNode, Ref } from '../core/document/types';
import type {
  DraftAngleMode,
  DraftDirectionMode,
  DraftPartingLineType,
  DraftPlaneSource,
  DraftTopoRef,
  DraftType,
} from './draft';

export const DRAFT_PREVIEW_ID = 'preview_draft';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function draftPreviewDocument(
  doc: DocumentModel,
  params: {
    draftType: DraftType;
    body: string;
    pullPlane: DraftPlaneSource;
    pullFace?: DraftTopoRef | null;
    partingTool?: DraftPlaneSource | null;
    partingFace?: DraftTopoRef | null;
    faces: DraftTopoRef[];
    fixedEdges?: DraftTopoRef[];
    flipPullDirection: boolean;
    angleMode: DraftAngleMode;
    direction: DraftDirectionMode;
    angle: string;
    angle2: string;
    tangentChain: boolean;
    partingLineType: DraftPartingLineType;
  },
): DocumentModel {
  const baseFeatures = doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const refs: Record<string, Ref | Ref[]> = {
    faces: params.faces,
  };
  if (params.pullFace) refs.pullFace = params.pullFace;
  if (params.partingFace) refs.partingFace = params.partingFace;
  if (params.fixedEdges && params.fixedEdges.length > 0) refs.fixedEdges = params.fixedEdges;

  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map(withoutKernelStatus),
      {
        id: DRAFT_PREVIEW_ID,
        type: 'solid.draft',
        typeVersion: 1,
        name: 'Preview Draft',
        suppressed: false,
        params: {
          draftType: params.draftType,
          body: params.body,
          pullPlane: params.pullPlane,
          ...(params.partingTool ? { partingTool: params.partingTool } : {}),
          flipPullDirection: params.flipPullDirection,
          angleMode: params.angleMode,
          direction: params.direction,
          angle: params.angle,
          angle2: params.angle2,
          tangentChain: params.tangentChain,
          partingLineType: params.partingLineType,
        },
        refs,
      },
    ],
  };
}
