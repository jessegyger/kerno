import type { DocumentModel, FeatureNode, Ref } from '../core/document/types';
import { toExpression } from '../core/expressions/parameters';
import type { TopoRef } from '../core/naming/topoRef';
import type { PrimitiveOperation, PrimitivePlane, Vec3 } from './sphere';

export const SPHERE_PREVIEW_ID = 'preview_sphere';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function spherePreviewDocument(
  doc: DocumentModel,
  params: {
    diameter: string;
    center: Vec3;
    centerUv?: [number, number] | null;
    plane?: PrimitivePlane | null;
    faceRef?: TopoRef | null;
    operation: PrimitiveOperation;
    body?: string | null;
  },
): DocumentModel {
  const baseFeatures =
    doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  const refs: Record<string, Ref | Ref[]> = {};
  if (params.faceRef) {
    refs.face = params.faceRef;
  }
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map(withoutKernelStatus),
      {
        id: SPHERE_PREVIEW_ID,
        type: 'solid.sphere',
        typeVersion: 1,
        name: 'Preview Sphere',
        suppressed: false,
        params: {
          diameter: toExpression(params.diameter, 'length'),
          center: params.center,
          ...(params.centerUv ? { centerUv: params.centerUv } : {}),
          ...(params.plane ? { plane: params.plane } : {}),
          operation: params.operation,
          ...(params.body ? { body: params.body } : {}),
        },
        refs,
      },
    ],
  };
}
