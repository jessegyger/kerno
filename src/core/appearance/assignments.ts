import type {
  AppearanceAssignment,
  AppearanceSpec,
  BodyId,
  BodyMeta,
  DocumentModel,
} from '../document/types';
import { mintId } from '../document/edit';
import { MATERIAL_PRESET_BY_ID } from './presets';

function specKey(spec: AppearanceSpec): string {
  const r = spec.roughness !== undefined ? spec.roughness.toFixed(3) : '';
  const m = spec.metalness !== undefined ? spec.metalness.toFixed(3) : '';
  const o = spec.opacity !== undefined ? spec.opacity.toFixed(3) : '';
  const ts = spec.textureScale !== undefined ? spec.textureScale.toFixed(3) : '';
  return `${spec.material}|${spec.color.toLowerCase()}|${r}|${m}|${o}|${ts}`;
}

/**
 * Returns the document's appearance selection sets. If the document was saved
 * before `appearanceAssignments` existed, derives grouped sets from
 * `bodies[*].appearance` and `faceAppearances`.
 */
export function deriveAppearanceAssignments(doc: DocumentModel): AppearanceAssignment[] {
  if (Array.isArray(doc.appearanceAssignments)) {
    return doc.appearanceAssignments;
  }

  const out: AppearanceAssignment[] = [];

  // Group body appearances by identical spec
  const bodyGroups = new Map<string, { spec: AppearanceSpec; bodyIds: BodyId[] }>();
  for (const [bodyId, meta] of Object.entries(doc.bodies)) {
    if (!meta?.appearance) continue;
    const key = specKey(meta.appearance);
    const existing = bodyGroups.get(key);
    if (existing) {
      existing.bodyIds.push(bodyId);
    } else {
      bodyGroups.set(key, { spec: meta.appearance, bodyIds: [bodyId] });
    }
  }
  let idx = 0;
  for (const group of bodyGroups.values()) {
    idx += 1;
    out.push({
      id: `app_body_${idx}`,
      targetMode: 'body',
      bodyIds: group.bodyIds,
      faces: [],
      appearance: group.spec,
    });
  }

  // Group face appearances by identical spec
  const faceGroups = new Map<string, { spec: AppearanceSpec; faces: { bodyId: BodyId; faceKey: string }[] }>();
  for (const [bodyId, faceMap] of Object.entries(doc.faceAppearances ?? {})) {
    for (const [faceKey, spec] of Object.entries(faceMap ?? {})) {
      if (!spec) continue;
      const key = specKey(spec);
      const existing = faceGroups.get(key);
      if (existing) {
        existing.faces.push({ bodyId, faceKey });
      } else {
        faceGroups.set(key, { spec, faces: [{ bodyId, faceKey }] });
      }
    }
  }
  idx = 0;
  for (const group of faceGroups.values()) {
    idx += 1;
    out.push({
      id: `app_face_${idx}`,
      targetMode: 'face',
      bodyIds: [],
      faces: group.faces,
      appearance: group.spec,
    });
  }

  return out;
}

/**
 * Recompiles `bodies[*].appearance` and `faceAppearances` from the ordered list of
 * `AppearanceAssignment`s so the Viewport, PrintDialog, and exporters stay 100% synced.
 */
export function syncAppearanceMapsFromAssignments(
  doc: DocumentModel,
  rawAssignments: AppearanceAssignment[],
): Pick<DocumentModel, 'bodies' | 'faceAppearances' | 'appearanceAssignments'> {
  const assignments = rawAssignments.filter((a) =>
    a.targetMode === 'body' ? a.bodyIds.length > 0 : a.faces.length > 0,
  );

  // Start from bodies with appearance cleared, then re-apply body assignments in order
  const nextBodies: Record<BodyId, BodyMeta> = {};
  for (const [id, meta] of Object.entries(doc.bodies)) {
    const rest = { ...meta };
    delete rest.appearance;
    nextBodies[id] = rest;
  }

  const nextFaceAppearances: Record<BodyId, Record<string, AppearanceSpec>> = {};

  for (const a of assignments) {
    if (a.targetMode === 'body') {
      for (const bodyId of a.bodyIds) {
        const existing = nextBodies[bodyId] ?? {
          id: bodyId,
          name: bodyId,
          color: a.appearance.color,
          visible: true,
          opacity: 1,
        };
        nextBodies[bodyId] = {
          ...existing,
          appearance: { ...a.appearance },
        };
      }
    } else {
      for (const f of a.faces) {
        if (!nextFaceAppearances[f.bodyId]) {
          nextFaceAppearances[f.bodyId] = {};
        }
        nextFaceAppearances[f.bodyId][f.faceKey] = { ...a.appearance };
      }
    }
  }

  return {
    bodies: nextBodies,
    faceAppearances: Object.keys(nextFaceAppearances).length > 0 ? nextFaceAppearances : undefined,
    appearanceAssignments: assignments.length > 0 ? assignments : undefined,
  };
}

/**
 * Formats a compact human-readable label for an appearance set:
 * e.g. "(4) faces - #000000" or "(2) bodies - Wood"
 */
export function formatAppearanceAssignmentLabel(
  assignment: AppearanceAssignment,
  forBodyId?: BodyId,
): string {
  const preset = MATERIAL_PRESET_BY_ID[assignment.appearance.material];
  const descriptor =
    assignment.appearance.material === 'solid' || !preset
      ? assignment.appearance.color.toUpperCase()
      : preset.shortLabel;

  if (assignment.targetMode === 'body') {
    if (forBodyId) {
      return `Body - ${descriptor}`;
    }
    const n = assignment.bodyIds.length;
    return `(${n}) ${n === 1 ? 'body' : 'bodies'} - ${descriptor}`;
  }

  const count = forBodyId
    ? assignment.faces.filter((f) => f.bodyId === forBodyId).length
    : assignment.faces.length;
  return `(${count}) ${count === 1 ? 'face' : 'faces'} - ${descriptor}`;
}

/**
 * Clones body and face appearances from each source body onto its newly created
 * copy/mirrored/patterned body as independent appearance groups so editing the
 * copy's color later does not mutate the original body.
 */
export function cloneBodyAppearances(
  doc: DocumentModel,
  pairs: ReadonlyArray<{ sourceBodyId: BodyId; newBodyId: BodyId }>,
): DocumentModel {
  if (pairs.length === 0) return doc;
  const existing = deriveAppearanceAssignments(doc);
  if (existing.length === 0) return doc;

  const added: AppearanceAssignment[] = [];
  for (const { sourceBodyId, newBodyId } of pairs) {
    if (!sourceBodyId || !newBodyId || sourceBodyId === newBodyId) continue;
    for (const group of existing) {
      if (group.targetMode === 'body') {
        if (!group.bodyIds.includes(sourceBodyId)) continue;
        added.push({
          id: mintId('app_'),
          targetMode: 'body',
          bodyIds: [newBodyId],
          faces: [],
          appearance: { ...group.appearance },
        });
      } else {
        const srcFaces = group.faces.filter((f) => f.bodyId === sourceBodyId);
        if (srcFaces.length === 0) continue;
        added.push({
          id: mintId('app_'),
          targetMode: 'face',
          bodyIds: [],
          faces: srcFaces.map((f) => ({ bodyId: newBodyId, faceKey: f.faceKey })),
          appearance: { ...group.appearance },
        });
      }
    }
  }
  if (added.length === 0) return doc;

  const synced = syncAppearanceMapsFromAssignments(doc, [...existing, ...added]);
  return {
    ...doc,
    ...synced,
  };
}
