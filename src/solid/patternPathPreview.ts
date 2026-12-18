import type { DocumentModel, FeatureNode } from '../core/document/types';
import {
  patternPathFeatureRefs,
  type PathPatternDirection,
  type PathPatternOrientation,
  type PathPatternSpacing,
  type PatternFaceTarget,
  type PatternObjectType,
  type PatternOperation,
  type PatternPathRef,
} from './patternPath';

export const PATTERN_PATH_PREVIEW_ID = 'preview_pattern_path';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function patternPathPreviewDocument(
  doc: DocumentModel,
  params: {
    type: PatternObjectType;
    bodies: string[];
    faces: PatternFaceTarget[];
    path: PatternPathRef;
    count: string | number;
    distance: string | number;
    spacingType: PathPatternSpacing;
    directionType: PathPatternDirection;
    orientation: PathPatternOrientation;
    startPoint: number;
    flip: boolean;
    operation: PatternOperation;
  },
): DocumentModel {
  const baseFeatures =
    doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const previewFeature: FeatureNode = {
    id: PATTERN_PATH_PREVIEW_ID,
    type: 'solid.patternPath',
    typeVersion: 1,
    name: 'Preview Path Pattern',
    suppressed: false,
    params: {
      type: params.type,
      bodies: params.bodies,
      faces: params.faces.map((f) => ({ body: f.body, faceName: f.faceName, at: f.at })),
      path: params.path,
      count: params.count,
      distance: params.distance,
      spacingType: params.spacingType,
      directionType: params.directionType,
      orientation: params.orientation,
      startPoint: params.startPoint,
      flip: params.flip,
      operation: params.operation,
    },
    refs: patternPathFeatureRefs(params.type, params.bodies, params.faces, params.path),
  };

  return {
    ...doc,
    rollbackIndex: null,
    features: [...baseFeatures.map(withoutKernelStatus), previewFeature],
  };
}
