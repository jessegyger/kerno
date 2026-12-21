import { DocumentModel, FeatureNode, Ref } from '../core/document/types';
import type { HoleFaceRef } from './hole';
import type { HoleKind, HoleSize } from './holePresets';

export const HOLE_PREVIEW_ID = 'preview_hole';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function holePreviewDocument(
  doc: DocumentModel,
  params: {
    size: HoleSize;
    kind: HoleKind;
    depthMode: 'blind' | 'through';
    depth?: string;
    diameter?: string;
    headDiameter?: string;
    headDepth?: string;
    countersinkAngle?: number;
    tap?: 'none' | 'straight' | 'bottoming';
    thread?: 'none' | 'coarse' | 'fine';
    offsetMode?: 'none' | 'offset';
    offset?: string;
    drillPoint?: 'flat' | '118' | '135';
    teardrop?: 'off' | 'peak' | 'flat';
    teardropPeak?: number;
    reversed: boolean;
    placementMode?: 'single' | 'multiple';
    spots?: {
      at: [number, number, number];
      normal: [number, number, number];
      movedFromSketch?: boolean;
      body?: string;
      placement?: 'face' | 'sketchPoint' | 'onSketch';
      faceName?: string;
      sketchId?: string;
      pointId?: string;
      lineId?: string;
      t?: number;
    }[];
    body: string;
    placement: 'face' | 'sketchPoint' | 'onSketch';
    movedFromSketch?: boolean;
    lineId?: string;
    t?: number;
    at: [number, number, number];
    normal: [number, number, number];
    face?: HoleFaceRef;
    sketchId?: string;
    pointId?: string;
  },
): DocumentModel {
  const baseFeatures = doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const featParams: Record<string, unknown> = {
    size: params.size,
    kind: params.kind,
    depthMode: params.depthMode,
    reversed: params.reversed,
    body: params.body,
    placement: params.placement,
    at: params.at,
    normal: params.normal,
  };
  if (params.depthMode === 'blind' && params.depth !== undefined) featParams.depth = params.depth;
  if (params.diameter) featParams.diameter = params.diameter;
  if (params.headDiameter) featParams.headDiameter = params.headDiameter;
  if (params.headDepth) featParams.headDepth = params.headDepth;
  if (params.countersinkAngle != null) featParams.countersinkAngle = params.countersinkAngle;
  if (params.tap) featParams.tap = params.tap;
  if (params.thread) featParams.thread = params.thread;
  if (params.offsetMode) featParams.offsetMode = params.offsetMode;
  if (params.offsetMode === 'offset' && params.offset) featParams.offset = params.offset;
  if (params.drillPoint) featParams.drillPoint = params.drillPoint;
  if (params.teardrop && params.teardrop !== 'off') {
    featParams.teardrop = params.teardrop;
    if (params.teardropPeak !== undefined) featParams.teardropPeak = params.teardropPeak;
  }
  if (params.placementMode) featParams.placementMode = params.placementMode;
  if (params.spots && params.spots.length > 0) featParams.spots = params.spots;
  if (params.placement === 'sketchPoint') {
    featParams.sketchId = params.sketchId;
    featParams.pointId = params.pointId;
  }
  if (params.movedFromSketch) featParams.movedFromSketch = true;
  if (params.placement === 'onSketch') {
    featParams.sketchId = params.sketchId;
    featParams.lineId = params.lineId;
    featParams.t = params.t;
  }
  const refs: Record<string, Ref | Ref[]> = params.face ? { face: params.face } : {};
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map(withoutKernelStatus),
      {
        id: HOLE_PREVIEW_ID,
        type: 'solid.hole',
        typeVersion: 1,
        name: 'Preview Hole',
        suppressed: false,
        params: featParams,
        refs,
      },
    ],
  };
}
