import { DocumentModel, FeatureNode } from '../core/document/types';
import {
  mirrorFeatureRefs,
  type MirrorFaceTarget,
  type MirrorOperation,
  type MirrorPlaneRef,
  type MirrorType,
} from './mirror';

export const MIRROR_PREVIEW_ID = 'preview_mirror';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function mirrorPreviewDocument(
  doc: DocumentModel,
  params: {
    type: MirrorType;
    bodies: string[];
    faces: MirrorFaceTarget[];
    features?: string[];
    plane: MirrorPlaneRef;
    operation: MirrorOperation;
    halfMode?: boolean;
    halfSide?: 1 | -1;
  },
): DocumentModel {
  const baseFeatures =
    doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const featureIds = params.type === 'features' ? params.features ?? [] : [];
  const previewFeature: FeatureNode = {
    id: MIRROR_PREVIEW_ID,
    type: 'solid.mirror',
    typeVersion: 1,
    name: 'Preview Mirror',
    suppressed: false,
    params: {
      type: params.type,
      bodies: params.bodies,
      faces: params.faces.map((f) => ({ body: f.body, faceName: f.faceName, at: f.at })),
      ...(featureIds.length > 0 ? { features: featureIds } : {}),
      plane: params.plane,
      operation: params.operation,
      ...(params.type === 'bodies' && params.halfMode
        ? { halfMode: true, halfSide: params.halfSide === -1 ? -1 : 1 }
        : {}),
    },
    refs: mirrorFeatureRefs(params.type, params.bodies, params.faces, params.plane, featureIds),
  };

  return {
    ...doc,
    rollbackIndex: null,
    features: [...baseFeatures.map(withoutKernelStatus), previewFeature],
  };
}
