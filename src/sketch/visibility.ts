/**
 * Which sketches the playhead has reached.
 * A sketch before the marker is on screen. A sketch the marker has not reached is not.
 * An extrude or revolve hides its sketch only once that feature itself has been reached.
 */
import type { DocumentModel, FeatureNode } from '../core/document/types';

export function playheadLimit(doc: { rollbackIndex: number | null; features: readonly unknown[] }): number {
  const end = doc.features.length;
  if (doc.rollbackIndex === null || !Number.isFinite(doc.rollbackIndex)) return end;
  return Math.max(0, Math.min(end, doc.rollbackIndex));
}

/** The feature at `index` has been created. The feature under the marker has not. */
export function featureReached(
  doc: { rollbackIndex: number | null; features: readonly unknown[] },
  index: number,
): boolean {
  return index >= 0 && index < playheadLimit(doc);
}

export function sketchesAtPlayhead(doc: {
  rollbackIndex: number | null;
  features: readonly FeatureNode[];
}): FeatureNode[] {
  const limit = playheadLimit(doc);
  return doc.features.filter((feature, index) => feature.type === 'sketch' && index < limit);
}

function consumedSketchIds(feature: FeatureNode): string[] {
  if (feature.type === 'solid.loft') {
    // A loft names its sketches per section; face sections consume no sketch.
    const sections = Array.isArray(feature.params.sections) ? feature.params.sections : [];
    return sections.flatMap((section) => {
      const row = section as { kind?: unknown; sketch?: unknown; sketches?: unknown } | null;
      if (!row || row.kind !== 'profile') return [];
      const ids = Array.isArray(row.sketches) ? row.sketches.filter((id): id is string => typeof id === 'string') : [];
      if (typeof row.sketch === 'string' && row.sketch) ids.push(row.sketch);
      return ids;
    });
  }
  if (feature.type !== 'solid.extrude' && feature.type !== 'solid.revolve') return [];
  const profiles = feature.params.profiles;
  if (!Array.isArray(profiles)) return [];
  const ids: string[] = [];
  for (const profile of profiles) {
    if (!profile || typeof profile !== 'object') continue;
    const row = profile as { sketch?: unknown; sketches?: unknown };
    if (typeof row.sketch === 'string' && row.sketch) ids.push(row.sketch);
    if (Array.isArray(row.sketches)) {
      for (const id of row.sketches) {
        if (typeof id === 'string' && id) ids.push(id);
      }
    }
  }
  return ids;
}

/**
 * True when the sketch should stay off the screen at this playhead.
 * The eye toggle hides it everywhere it exists. A solid that consumes it
 * hides it only after that solid has been reached.
 */
export function sketchSuppressedAtPlayhead(doc: DocumentModel, index: number): boolean {
  const feature = doc.features[index];
  if (!feature || feature.type !== 'sketch' || feature.visible !== false) return false;
  const limit = playheadLimit(doc);
  let consumedLater = false;
  for (let i = index + 1; i < doc.features.length; i += 1) {
    const later = doc.features[i];
    if (!later || later.suppressed) continue;
    if (!consumedSketchIds(later).includes(feature.id)) continue;
    if (i < limit) return true;
    consumedLater = true;
  }
  return !consumedLater;
}

/** On screen: created, and not hidden by the eye or by a solid the playhead has reached. */
export function sketchShownAtPlayhead(doc: DocumentModel, index: number, force = false): boolean {
  if (!featureReached(doc, index)) return false;
  if (force) return true;
  return !sketchSuppressedAtPlayhead(doc, index);
}
