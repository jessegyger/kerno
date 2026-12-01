import type { DocumentModel, FeatureNode } from '../core/document/types';
import {
  patternRectFeatureRefs,
  type PatternAxisRef,
  type PatternFaceTarget,
  type PatternObjectType,
  type PatternOperation,
  type RectPatternDirection,
  type RectPatternSpacing,
} from './patternRect';

export const PATTERN_RECT_PREVIEW_ID = 'preview_pattern_rect';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function patternRectPreviewDocument(
  doc: DocumentModel,
  params: {
    type: PatternObjectType;
    bodies: string[];
    faces: PatternFaceTarget[];
    axis1: PatternAxisRef;
    count1: string | number;
    distance1: string | number;
    spacingType1: RectPatternSpacing;
    directionType1: RectPatternDirection;
    axis2?: PatternAxisRef;
    count2: string | number;
    distance2: string | number;
    spacingType2: RectPatternSpacing;
    directionType2: RectPatternDirection;
    operation: PatternOperation;
  },
): DocumentModel {
  const baseFeatures =
    doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const previewFeature: FeatureNode = {
    id: PATTERN_RECT_PREVIEW_ID,
    type: 'solid.patternRect',
    typeVersion: 1,
    name: 'Preview Rect Pattern',
    suppressed: false,
    params: {
      type: params.type,
      bodies: params.bodies,
      faces: params.faces.map((f) => ({ body: f.body, faceName: f.faceName, at: f.at })),
      axis1: params.axis1,
      count1: params.count1,
      distance1: params.distance1,
      spacingType1: params.spacingType1,
      directionType1: params.directionType1,
      ...(params.axis2 ? { axis2: params.axis2 } : {}),
      count2: params.count2,
      distance2: params.distance2,
      spacingType2: params.spacingType2,
      directionType2: params.directionType2,
      operation: params.operation,
    },
    refs: patternRectFeatureRefs(
      params.type,
      params.bodies,
      params.faces,
      params.axis1,
      params.axis2,
    ),
  };

  return {
    ...doc,
    rollbackIndex: null,
    features: [...baseFeatures.map(withoutKernelStatus), previewFeature],
  };
}
