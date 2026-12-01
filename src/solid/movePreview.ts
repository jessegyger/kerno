import { DocumentModel, FeatureNode } from '../core/document/types';
import { toExpression } from '../core/expressions/parameters';
import { MOVE_PREVIEW_ID } from './filletPreview';

export interface MovePreviewDelta {
  tx: string;
  ty: string;
  tz: string;
  rx: string;
  ry: string;
  rz: string;
  pivot: [number, number, number];
  copy?: boolean;
  target?: 'body' | 'faces';
  bodies?: string[];
  faces?: { body: string; faceName: string; at: [number, number, number] }[];
}

export function movePreviewDocument(
  doc: DocumentModel,
  bodyId: string,
  delta: MovePreviewDelta,
  previewId = MOVE_PREVIEW_ID,
): DocumentModel {
  const isFaces = delta.target === 'faces';
  const feature: FeatureNode = {
    id: previewId,
    type: 'solid.move',
    typeVersion: 1,
    name: 'Move Preview',
    suppressed: false,
    params: {
      ...(isFaces ? { target: 'faces', faces: delta.faces ?? [] } : {}),
      body: bodyId,
      ...(!isFaces && delta.bodies && delta.bodies.length > 1 ? { bodies: delta.bodies } : {}),
      tx: toExpression(delta.tx || '0 mm', 'length'),
      ty: toExpression(delta.ty || '0 mm', 'length'),
      tz: toExpression(delta.tz || '0 mm', 'length'),
      rx: toExpression(delta.rx || '0 deg', 'angle'),
      ry: toExpression(delta.ry || '0 deg', 'angle'),
      rz: toExpression(delta.rz || '0 deg', 'angle'),
      pivot: delta.pivot,
      ...(!isFaces && delta.copy ? { copy: true } : {}),
    },
    refs: {},
    status: 'ok',
  };
  return {
    ...doc,
    rollbackIndex: null,
    features: [...doc.features, feature],
  };
}
