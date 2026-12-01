import type { DocumentModel } from './types';

/** Compares serialized parameter trees while ignoring sub-micron IEEE-754 float jitter. */
export function valuesNearlyEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  }
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!valuesNearlyEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object') {
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
    const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(recB, k)) return false;
      if (!valuesNearlyEqual(recA[k], recB[k])) return false;
    }
    return true;
  }
  return false;
}

/**
 * Applies kernel-resolved sketch parameters onto a document using the same
 * float-tolerance filter as `useDocumentStore.syncResolvedSketches`. Returns `null`
 * when nothing changed meaningfully.
 */
export function applyResolvedSketches(
  doc: DocumentModel,
  resolved: Record<string, Record<string, unknown>> | undefined,
): DocumentModel | null {
  if (!resolved) return null;
  let changed = false;
  const nextFeatures = doc.features.map((feature) => {
    if (feature.type !== 'sketch') return feature;
    const nextParams = resolved[feature.id];
    if (!nextParams) return feature;
    if (valuesNearlyEqual(feature.params, nextParams)) return feature;
    changed = true;
    return { ...feature, params: nextParams };
  });
  if (!changed) return null;
  return { ...doc, features: nextFeatures };
}
