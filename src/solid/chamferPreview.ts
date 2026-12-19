/**
 * The drag preview is a throw-away chamfer on a copy of the part.
 */
import { DocumentModel, FeatureNode } from '../core/document/types';
import type { ChamferCornerFlavor, ChamferEdgeRef, ChamferMode } from './chamfer';
import type { ConcentricWallRef, VertexTargetRef } from './fillet';

export const CHAMFER_PREVIEW_ID = 'preview_chamfer';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function chamferPreviewDocument(
  doc: DocumentModel,
  mode: ChamferMode,
  distance1Mm: number,
  distance2Mm: number,
  edges: ChamferEdgeRef[],
  swapped: boolean[] = [],
  vertices: VertexTargetRef[] = [],
  cornerFlavor: ChamferCornerFlavor = 'patch',
  concentricWall = false,
  concentricWallRef: ConcentricWallRef = 'outer',
): DocumentModel {
  const baseFeatures = doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map(withoutKernelStatus),
      {
        id: CHAMFER_PREVIEW_ID,
        type: 'solid.chamfer',
        typeVersion: 1,
        name: 'Preview Chamfer',
        suppressed: false,
        params: {
          mode,
          distance1: `${distance1Mm}mm`,
          ...(mode === 'twoDistance' ? { distance2: `${distance2Mm}mm` } : {}),
          ...(mode === 'twoDistance' && swapped.some(Boolean) ? { swapped } : {}),
          ...(vertices.length > 0 ? { vertices } : {}),
          ...(cornerFlavor !== 'patch' ? { cornerFlavor } : {}),
          ...(concentricWall ? { concentricWall: true, ...(concentricWallRef === 'inner' ? { concentricWallRef: 'inner' } : {}) } : {}),
        },
        refs: { edges },
      },
    ],
  };
}
