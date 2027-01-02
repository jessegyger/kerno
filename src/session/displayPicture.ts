/**
 * Load the saved display picture for a drawing.
 * A missing or mismatched picture returns null, and the open path stays the rebuild.
 */
import type { DocumentModel } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/adapter';
import { readDocumentDisplayMesh } from '../core/io/displayMesh';
import { computeDocumentRecipeHash, loadCachedRegen } from './meshCache';

export async function loadDisplayPicture(
  doc: DocumentModel,
): Promise<{ solids: TessellatedSolid[]; hash: string; includesHidden: boolean } | null> {
  const hash = computeDocumentRecipeHash(doc);
  // Prefer IndexedDB cached regen when its recipe hash matches: it carries full per-face
  // signatures, pickTokens, and NameTables (including hidden bodies), letting the worker
  // skip re-tessellating completely on B-Rep checkpoint hits.
  const cached = await loadCachedRegen(hash).catch(() => null);
  if (cached && cached.solids.length > 0) {
    return { solids: cached.solids, hash, includesHidden: true };
  }

  const saved = await readDocumentDisplayMesh(doc).catch(() => null);
  if (saved) return { solids: saved, hash, includesHidden: false };
  return null;
}
