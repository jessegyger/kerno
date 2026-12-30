/**
 * The drag preview is a throw-away fillet on a copy of the part.
 * It uses the same topo refs as a committed fillet. Kernel status is not an input.
 * The result replaces the sharp solid. A failed fillet leaves that edge sharp.
 * After Enter the preview stays up until the committed rebuild replaces it.
 */
import { DocumentModel, FeatureNode } from '../core/document/types';
import {
  ConcentricWallRef,
  FilletContinuity,
  FilletCornerFlavor,
  FilletEdgeRef,
  FilletType,
  VertexFilletStyle,
  VertexTargetRef,
} from './fillet';
import { CHAMFER_PREVIEW_ID } from './chamferPreview';
import { COMBINE_PREVIEW_ID } from './combinePreview';
import { MIRROR_PREVIEW_ID } from './mirrorPreview';
import { LOFT_PREVIEW_ID } from './loftPreview';
import { SHELL_PREVIEW_ID } from './shellPreview';
import { HOLE_PREVIEW_ID } from './holePreview';
import { THREAD_PREVIEW_ID } from './threadPreview';

export const FILLET_PREVIEW_ID = 'preview_fillet';
export const FACE_PULL_PREVIEW_ID = 'preview_face_pull';
export const MOVE_PREVIEW_ID = 'preview_move';
export const PLUGIN_PREVIEW_ID = 'preview_plugin';

function withoutKernelStatus(feature: FeatureNode): FeatureNode {
  if (feature.status === undefined && feature.statusMessage === undefined) return feature;
  const next: FeatureNode = { ...feature };
  delete next.status;
  delete next.statusMessage;
  return next;
}

export function filletPreviewDocument(
  doc: DocumentModel,
  radiusMm: number,
  edges: FilletEdgeRef[],
  vertices: VertexTargetRef[] = [],
  vertexStyle: VertexFilletStyle = 'dome',
  opts?: {
    filletType?: FilletType;
    distance2Mm?: number;
    swapped?: boolean | boolean[];
    radiusEndMm?: number;
    continuity?: FilletContinuity;
    printFlip?: boolean;
    printAngle?: number;
    fullness?: number;
    skew?: number;
    cornerFlavor?: FilletCornerFlavor;
    concentricWall?: boolean;
    concentricWallRef?: ConcentricWallRef;
    tangentChain?: boolean;
    exactPreview?: boolean;
  },
): DocumentModel {
  const baseFeatures = doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map(withoutKernelStatus),
      {
        id: FILLET_PREVIEW_ID,
        type: 'solid.fillet',
        typeVersion: 1,
        name: 'Preview Fillet',
        suppressed: false,
        params: {
          radius: `${radiusMm}mm`,
          ...(opts?.filletType && opts.filletType !== 'constant' ? { filletType: opts.filletType } : {}),
          ...(opts?.filletType === 'twoDistances' && opts.distance2Mm && opts.distance2Mm > 0
            ? { distance2: `${opts.distance2Mm}mm` }
            : {}),
          ...(opts?.filletType === 'twoDistances' &&
          (opts.swapped === true || (Array.isArray(opts.swapped) && opts.swapped.some(Boolean)))
            ? { swapped: opts.swapped }
            : {}),
          ...(opts?.filletType === 'variable' && opts.radiusEndMm && opts.radiusEndMm > 0
            ? { radiusEnd: `${opts.radiusEndMm}mm` }
            : {}),
          ...(opts?.continuity && opts.continuity !== 'circular' ? { continuity: opts.continuity } : {}),
          ...(opts?.continuity === 'print' && opts.printFlip ? { printFlip: true } : {}),
          ...(opts?.continuity === 'print' && typeof opts.printAngle === 'number' && Math.abs(opts.printAngle - 45) > 0.05
            ? { printAngle: opts.printAngle }
            : {}),
          ...(opts?.continuity === 'custom' && typeof opts.fullness === 'number' && Number.isFinite(opts.fullness)
            ? { fullness: opts.fullness }
            : {}),
          ...(opts?.continuity === 'custom' && typeof opts.skew === 'number' && Number.isFinite(opts.skew) && Math.abs(opts.skew) > 1e-3
            ? { skew: opts.skew }
            : {}),
          ...(opts?.cornerFlavor && opts.cornerFlavor !== 'patch' ? { cornerFlavor: opts.cornerFlavor } : {}),
          ...(opts?.concentricWall ? { concentricWall: true } : {}),
          ...(opts?.concentricWall && opts.concentricWallRef === 'inner' ? { concentricWallRef: 'inner' } : {}),
          ...(opts?.tangentChain === false ? { tangentChain: false } : {}),
          ...(opts?.exactPreview ? { exactPreview: true } : {}),
          ...(vertices.length > 0 ? { vertices, vertexStyle } : {}),
        },
        refs: { edges },
      },
    ],
  };
}

export function sketchFacePreviewDocument(
  doc: DocumentModel,
  sketchId: string,
  solvedParams: Record<string, unknown>,
): DocumentModel {
  const baseFeatures = doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map((feature) => {
        const clean = withoutKernelStatus(feature);
        if (clean.id === sketchId) {
          return { ...clean, params: { ...clean.params, ...solvedParams } };
        }
        return clean;
      }),
      {
        id: FACE_PULL_PREVIEW_ID,
        type: 'sketch',
        typeVersion: 1,
        name: 'Preview Sketch Face',
        suppressed: false,
        params: { plane: 'xy', lines: [] },
        refs: {},
      },
    ],
  };
}

/**
 * Live preview document for Push/Pull in Constrained/Auto mode on an extrude cap face:
 * updates the originating Extrude's distance in-place so downstream features (e.g. fillets)
 * regenerate live to match the exact commit result.
 */
export function capFacePreviewDocument(
  doc: DocumentModel,
  featureId: string,
  nextDistance: unknown,
): DocumentModel {
  const baseFeatures = doc.rollbackIndex !== null ? doc.features.slice(0, doc.rollbackIndex) : doc.features;
  return {
    ...doc,
    rollbackIndex: null,
    features: [
      ...baseFeatures.map((feature) => {
        const clean = withoutKernelStatus(feature);
        if (clean.id === featureId) {
          return { ...clean, params: { ...clean.params, distance: nextDistance } };
        }
        return clean;
      }),
      {
        id: FACE_PULL_PREVIEW_ID,
        type: 'sketch',
        typeVersion: 1,
        name: 'Preview Cap Face',
        suppressed: false,
        params: { plane: 'xy', lines: [] },
        refs: {},
      },
    ],
  };
}

export interface FilletPreviewReport {
  id: string;
  status: string;
  statusMessage?: string;
}

/**
 * The preview fillet's own report decides the picture.
 * An earlier feature marked failed does not.
 * Success replaces the sharp edge. Failure shows the solid the fillet was given.
 */
export function applyFilletPreviewResult<T>(
  features: FilletPreviewReport[],
  solids: T[],
  workerError: string | undefined,
): { solids: T[] | null; error: string | null } {
  if (workerError) return { solids: null, error: workerError };
  const preview = features.find(
    (feature) =>
      feature.id === FILLET_PREVIEW_ID ||
      feature.id === CHAMFER_PREVIEW_ID ||
      feature.id === COMBINE_PREVIEW_ID ||
      feature.id === MIRROR_PREVIEW_ID ||
      feature.id === LOFT_PREVIEW_ID ||
      feature.id === FACE_PULL_PREVIEW_ID ||
      feature.id === MOVE_PREVIEW_ID ||
      feature.id === SHELL_PREVIEW_ID ||
      feature.id === HOLE_PREVIEW_ID ||
      feature.id === THREAD_PREVIEW_ID ||
      feature.id === PLUGIN_PREVIEW_ID,
  );
  if (!preview) return { solids: null, error: null };
  if (preview.status === 'error') {
    const failed =
      preview.id === FACE_PULL_PREVIEW_ID
        ? 'Face pull failed.'
        : preview.id === MOVE_PREVIEW_ID
          ? 'Move failed.'
          : preview.id === CHAMFER_PREVIEW_ID
            ? 'Chamfer failed.'
            : preview.id === COMBINE_PREVIEW_ID
              ? 'Combine failed.'
              : preview.id === MIRROR_PREVIEW_ID
                ? 'Mirror failed.'
                : preview.id === LOFT_PREVIEW_ID
                  ? 'Loft failed.'
                  : preview.id === SHELL_PREVIEW_ID
                    ? 'Shell failed.'
                    : preview.id === HOLE_PREVIEW_ID
                      ? 'Hole failed.'
                      : preview.id === THREAD_PREVIEW_ID
                        ? 'Thread failed.'
                        : preview.id === PLUGIN_PREVIEW_ID
                          ? 'Plugin preview failed.'
                : 'Fillet failed.';
    return { solids, error: preview.statusMessage || failed };
  }
  return { solids, error: null };
}

/** The fillet on screen. A preview that is still up wins over the older solid. */
export function screenSolids<T>(preview: T[] | null, committed: T[]): T[] {
  if (preview && preview.length > 0) return preview;
  return committed;
}

/**
 * The committed rebuild and the preview retire together.
 * There is no state where the preview is gone and the solid is still the sharp one.
 */
export function commitRegenState<T>(
  incoming: T[],
  preview: T[] | null,
  keepPreview: boolean,
): { solids: T[]; previewSolids: T[] | null } {
  return {
    solids: incoming,
    previewSolids: keepPreview ? preview : null,
  };
}
