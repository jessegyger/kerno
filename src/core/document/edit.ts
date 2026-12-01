/**
 * Shared document edits: insert a feature, mint an id, number a name, show or hide.
 * The caller decides whether the edit is an undo step. These functions do not stamp the clock.
 */
import type { DocumentModel, FeatureNode } from './types';

/**
 * Show or hide one feature. Shown drops the flag. Hidden sets it false.
 * The same document comes back when the feature is already in that state.
 */
export function withFeatureVisible(doc: DocumentModel, id: string, visible: boolean): DocumentModel {
  let changed = false;
  const features = doc.features.map((feature) => {
    if (feature.id !== id || (feature.visible !== false) === visible) return feature;
    changed = true;
    if (visible) {
      const next = { ...feature };
      delete next.visible;
      return next;
    }
    return { ...feature, visible: false };
  });
  if (!changed) return doc;
  const datums = doc.datums[id]
    ? { ...doc.datums, [id]: { ...doc.datums[id], visible } }
    : doc.datums;
  return { ...doc, features, datums };
}

/** Hide the sketches a solid consumes. Undo of that solid shows them again. */
export function hideFeatures(doc: DocumentModel, ids: ReadonlySet<string>): DocumentModel {
  if (ids.size === 0) return doc;
  return {
    ...doc,
    features: doc.features.map((feature) => (ids.has(feature.id) ? { ...feature, visible: false } : feature)),
  };
}

/** Insert `feature` at the playhead and move the playhead past it. */
export function insertFeature(doc: DocumentModel, feature: FeatureNode): DocumentModel {
  const at = doc.rollbackIndex !== null ? doc.rollbackIndex : doc.features.length;
  const features = doc.features.slice();
  features.splice(at, 0, feature);
  return {
    ...doc,
    features,
    rollbackIndex: doc.rollbackIndex !== null ? doc.rollbackIndex + 1 : null,
  };
}

function randomUuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A full 128-bit id. The prefix is `doc_`, `feat_`, `prm_`, `ln_`, `cir_`, `arc_`, or `body_`. */
export function mintId(prefix: string): string {
  return `${prefix}${randomUuidV4()}`;
}

/**
 * The next free display name. `prefix` is `Sketch`, `Extrude`, `Body`, or `Fillet `
 * (fillet keeps the space). A body name counts names on bodies, not features.
 */
export function nextDisplayName(doc: DocumentModel, type: string, prefix: string): string {
  const names =
    type === 'body'
      ? Object.values(doc.bodies).map((body) => body.name)
      : doc.features.filter((feature) => feature.type === type).map((feature) => feature.name);
  const used = new Set(names);
  let n = 1;
  while (used.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}

/**
 * Returns a body name that does not collide with `existingNames`.
 * If `desired` is already taken, appends ` (1)`, ` (2)`, etc. (reusing an existing
 * base stem rather than nesting `(1) (1)`).
 */
export function uniqueBodyName(desired: string, existingNames: Iterable<string>): string {
  const used = new Set(existingNames);
  const trimmed = desired.trim();
  if (!trimmed) {
    let n = 1;
    while (used.has(`Body${n}`)) n += 1;
    return `Body${n}`;
  }
  if (!used.has(trimmed)) return trimmed;
  const numbered = /^(.*?)\s*\((\d+)\)$/.exec(trimmed);
  const stem = numbered && numbered[1].trim() ? numbered[1].trimEnd() : trimmed;
  let n = 1;
  while (used.has(`${stem} (${n})`)) n += 1;
  return `${stem} (${n})`;
}

export type ReorderValidation = { ok: true } | { ok: false; reason: string };

/**
 * Collects the feature IDs that `feature` directly depends on, using its `refs`,
 * topological name prefixes, and key param references.
 */
function directFeatureDeps(
  feature: FeatureNode,
  featureIds: ReadonlySet<string>,
  bodyProducer: ReadonlyMap<string, string>,
): Set<string> {
  const deps = new Set<string>();
  const addId = (id: unknown) => {
    if (typeof id === 'string' && id && id !== feature.id && featureIds.has(id)) {
      deps.add(id);
    }
  };
  const addBody = (bodyId: unknown) => {
    if (typeof bodyId === 'string' && bodyId) {
      addId(bodyProducer.get(bodyId));
    }
  };
  const visitRef = (ref: unknown) => {
    if (!ref || typeof ref !== 'object') return;
    const r = ref as Record<string, unknown>;
    if (r.kind === 'feature') {
      addId(r.id);
    } else if (r.kind === 'sketchEntity' || r.kind === 'sketchRegion') {
      addId(r.sketch);
    } else if (r.kind === 'body') {
      addBody(r.id);
    } else if (r.kind === 'datum') {
      addId(r.id);
    } else if (r.kind === 'topo') {
      addBody(r.body);
      if (typeof r.name === 'string') {
        const slash = r.name.indexOf('/');
        if (slash > 0) addId(r.name.slice(0, slash));
      }
    }
  };

  for (const val of Object.values(feature.refs ?? {})) {
    if (Array.isArray(val)) val.forEach(visitRef);
    else visitRef(val);
  }

  const params = feature.params ?? {};
  addId(params.sketch);
  addBody(params.body);
  for (const key of ['bodies', 'targetBodies', 'targetBodyIds', 'toolBodies'] as const) {
    const arr = params[key];
    if (Array.isArray(arr)) arr.forEach(addBody);
  }
  if (Array.isArray(params.profiles)) {
    for (const p of params.profiles) {
      if (p && typeof p === 'object') {
        const rec = p as Record<string, unknown>;
        addId(rec.sketch);
        if (Array.isArray(rec.sketches)) rec.sketches.forEach(addId);
      }
    }
  }
  const plane = params.plane as Record<string, unknown> | undefined;
  if (plane && typeof plane === 'object') {
    if (plane.kind === 'construction') addId(plane.planeId);
    if (plane.kind === 'face') addBody(plane.body);
  }
  const placement = params.placement as Record<string, unknown> | undefined;
  if (placement && typeof placement === 'object') {
    const faceRef = placement.faceRef as Record<string, unknown> | undefined;
    if (faceRef && typeof faceRef === 'object') addBody(faceRef.body);
    addId(placement.constructionPlaneId);
  }

  return deps;
}

/**
 * Checks whether moving feature `id` to `toIndex` preserves a valid topological order
 * of the feature dependency graph (DAG).
 */
export function validateFeatureReorder(
  doc: DocumentModel,
  id: string,
  toIndex: number,
): ReorderValidation {
  const fromIndex = doc.features.findIndex((f) => f.id === id);
  if (fromIndex < 0) return { ok: false, reason: `Feature '${id}' was not found.` };
  const clamped = Math.max(0, Math.min(doc.features.length - 1, Math.round(toIndex)));
  if (clamped === fromIndex) return { ok: true };

  const featureIds = new Set(doc.features.map((f) => f.id));
  const bodyProducer = new Map<string, string>();
  for (const f of doc.features) {
    if (f.type === 'solid.box' && !bodyProducer.has('body_main')) {
      bodyProducer.set('body_main', f.id);
    }
    for (const bId of f.outputs?.bodies ?? []) {
      if (!bodyProducer.has(bId)) bodyProducer.set(bId, f.id);
    }
  }

  const next = doc.features.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(clamped, 0, moved);

  const indexOf = new Map<string, number>();
  const byId = new Map<string, FeatureNode>();
  next.forEach((f, idx) => {
    indexOf.set(f.id, idx);
    byId.set(f.id, f);
  });

  for (const f of next) {
    const fIdx = indexOf.get(f.id)!;
    const deps = directFeatureDeps(f, featureIds, bodyProducer);
    for (const depId of deps) {
      const depIdx = indexOf.get(depId);
      if (depIdx !== undefined && depIdx > fIdx) {
        const depName = byId.get(depId)?.name ?? depId;
        return {
          ok: false,
          reason: `${f.name} depends on ${depName}.`,
        };
      }
    }
  }

  return { ok: true };
}

/**
 * Reorders feature `id` to `toIndex` after validating DAG dependencies.
 * Throws an explanatory Error if the move would violate a dependency.
 */
export function reorderFeature(doc: DocumentModel, id: string, toIndex: number): DocumentModel {
  const fromIndex = doc.features.findIndex((f) => f.id === id);
  if (fromIndex < 0) throw new Error(`Feature '${id}' was not found.`);
  const clamped = Math.max(0, Math.min(doc.features.length - 1, Math.round(toIndex)));
  if (clamped === fromIndex) return doc;

  const check = validateFeatureReorder(doc, id, clamped);
  if (!check.ok) throw new Error(check.reason);

  const features = doc.features.slice();
  const [moved] = features.splice(fromIndex, 1);
  features.splice(clamped, 0, moved);
  return {
    ...doc,
    features,
    rollbackIndex:
      doc.rollbackIndex !== null
        ? Math.max(0, Math.min(features.length, doc.rollbackIndex))
        : null,
  };
}

