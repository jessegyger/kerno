import * as THREE from 'three';
import type { DocumentModel } from '../core/document/types';
import { lengthMm, parameterContext, type ExpressionInput } from '../core/expressions/parameters';
import type { TessellatedSolid } from '../kernel/adapter';
import type { PickedFace } from '../session/selection';
import { loopsForProfiles, type ExtrudeProfile } from '../solid/extrude';
import { findFaceBinding, solveSketchForFaceDrags, type ExtrudeSketchFaceBinding } from '../solid/sketchFaceLink';
import type { ExtrudeSpan } from '../solid/span';
import { combineFaceMeshes, findPickedFaceIndices, vertexCoordKey } from './facePullMesh';
import type { FacePull } from './loopFill';

export type MultiFaceHide =
  | { mode: 'sketch-body'; bodyIds: string[] }
  | { mode: 'faces'; groups: { bodyId: string; faceIndices: Set<number>; movedEdgeKeys?: Set<string> }[] };

/**
 * Live preview for a pull of several faces.
 * Sketch side walls rebuild the sketch. Anything else ghosts each face along its own normal.
 */
export function multiFacePullPreview(
  doc: DocumentModel,
  solids: TessellatedSolid[],
  faces: PickedFace[],
  distance: number,
  options?: { sketch?: boolean },
): { pull: FacePull; hide: MultiFaceHide | null } | null {
  if (faces.length < 2) return null;
  if (options?.sketch === false) return meshPreview(solids, faces);
  return sketchPreview(doc, faces, distance) ?? meshPreview(solids, faces);
}

function arrowOnly(face: PickedFace): FacePull {
  return {
    origin: new THREE.Vector3(face.origin[0], face.origin[1], face.origin[2]),
    normal: new THREE.Vector3(face.normal[0], face.normal[1], face.normal[2]),
  };
}

function sketchPreview(
  doc: DocumentModel,
  faces: PickedFace[],
  distance: number,
): { pull: FacePull; hide: MultiFaceHide | null } | null {
  const bindings: ExtrudeSketchFaceBinding[] = [];
  for (const face of faces) {
    const binding = findFaceBinding(doc, face);
    if (!binding || binding.kind !== 'sketch-curve') return null;
    bindings.push(binding);
  }
  const sketchId = bindings[0].sketchId;
  const featureId = bindings[0].featureId;
  if (bindings.some((item) => item.sketchId !== sketchId || item.featureId !== featureId)) return null;
  const feat = doc.features.find((feature) => feature.id === featureId);
  if (!feat || feat.params.operation === 'cut') return null;
  const index = doc.features.findIndex((feature) => feature.id === featureId);
  const later = doc.features.slice(index + 1).some((feature) => !feature.suppressed && feature.type !== 'sketch');
  if (later) return null;
  const profiles = (feat.params.profiles as ExtrudeProfile[] | undefined) ?? [];
  if (profiles.length === 0) return null;
  const primary = arrowOnly(faces[0]);
  const also = faces.slice(1).map(arrowOnly);
  const bodyIds = [...new Set(faces.map((face) => face.bodyId))];
  if (!(Math.abs(distance) > 1e-4)) {
    return { pull: { ...primary, also }, hide: null };
  }
  try {
    const ctx = parameterContext(doc);
    const { solvedParams } = solveSketchForFaceDrags(bindings, distance, ctx);
    const solvedDoc: DocumentModel = {
      ...doc,
      rollbackIndex: null,
      features: doc.features.map((feature) =>
        feature.id === sketchId
          ? { ...feature, params: { ...feature.params, ...(solvedParams as unknown as Record<string, unknown>) } }
          : feature,
      ),
    };
    const loops = loopsForProfiles(solvedDoc, profiles);
    const featDist = lengthMm((feat.params.distance as ExpressionInput | undefined) ?? '10', ctx);
    const featSpan = (feat.params.span as ExtrudeSpan) || 'one';
    const featDist2 = featSpan === 'two' ? lengthMm((feat.params.distance2 as ExpressionInput | undefined) ?? '0', ctx) : 0;
    return {
      pull: {
        ...primary,
        sketchLoops: {
          loops,
          span: featSpan,
          distance: featDist,
          distance2: featDist2,
          operation: 'join',
        },
        also,
      },
      hide: { mode: 'sketch-body', bodyIds },
    };
  } catch {
    return null;
  }
}

function meshPreview(
  solids: TessellatedSolid[],
  faces: PickedFace[],
): { pull: FacePull; hide: MultiFaceHide | null } | null {
  const parts: FacePull[] = [];
  const groups = new Map<string, { bodyId: string; faceIndices: Set<number>; movedEdgeKeys: Set<string> }>();
  for (const face of faces) {
    const solid = solids.find((item) => item.bodyId === face.bodyId);
    const indices = solid ? findPickedFaceIndices(solid, face) : [];
    const meshes = solid ? indices.map((index) => solid.faces[index]).filter((item) => item != null) : [];
    const combined = meshes.length > 0 ? combineFaceMeshes(meshes) : null;
    parts.push({
      ...arrowOnly(face),
      ...(combined ? { positions: combined.positions, indices: combined.indices } : {}),
    });
    if (!solid || indices.length === 0) continue;
    let group = groups.get(face.bodyId);
    if (!group) {
      group = { bodyId: face.bodyId, faceIndices: new Set(), movedEdgeKeys: new Set() };
      groups.set(face.bodyId, group);
    }
    for (const index of indices) group.faceIndices.add(index);
    for (const mesh of meshes) {
      const positions = mesh.positions;
      for (let i = 0; i + 2 < positions.length; i += 3) {
        group.movedEdgeKeys.add(vertexCoordKey(positions[i], positions[i + 1], positions[i + 2]));
      }
    }
  }
  const [primary, ...also] = parts;
  if (!primary) return null;
  return {
    pull: { ...primary, also },
    hide: groups.size > 0 ? { mode: 'faces', groups: [...groups.values()] } : null,
  };
}
