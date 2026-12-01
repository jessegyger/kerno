import type { DocumentModel, FeatureNode } from '../core/document/types';
import {
  patternCircFeatureRefs,
  type CircPatternType,
  type PatternAxisRef,
  type PatternFaceTarget,
  type PatternObjectType,
  type PatternOperation,
} from './patternCirc';

export const PATTERN_CIRC_PREVIEW_ID = 'preview_pattern_circ';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function patternCircPreviewDocument(
  doc: DocumentModel,
  params: {
    type: PatternObjectType;
    bodies: string[];
    faces: PatternFaceTarget[];
    axis: PatternAxisRef;
    count: string | number;
    patternType: CircPatternType;
    angle: string | number;
    flip: boolean;
    operation: PatternOperation;
  },
): DocumentModel {
  const baseFeatures =
    doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const previewFeature: FeatureNode = {
    id: PATTERN_CIRC_PREVIEW_ID,
    type: 'solid.patternCirc',
    typeVersion: 1,
    name: 'Preview Circ Pattern',
    suppressed: false,
    params: {
      type: params.type,
      bodies: params.bodies,
      faces: params.faces.map((f) => ({ body: f.body, faceName: f.faceName, at: f.at })),
      axis: params.axis,
      count: params.count,
      patternType: params.patternType,
      angle: params.angle,
      flip: params.flip,
      operation: params.operation,
    },
    refs: patternCircFeatureRefs(params.type, params.bodies, params.faces, params.axis),
  };

  return {
    ...doc,
    rollbackIndex: null,
    features: [...baseFeatures.map(withoutKernelStatus), previewFeature],
  };
}
