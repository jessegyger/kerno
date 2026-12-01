/**
 * Load the saved display picture for a drawing.
 * A missing or mismatched picture returns null, and the open path stays the rebuild.
 */
import type { DocumentModel } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/adapter';
import {
  onScreenDisplaySolids,
  readDocumentDisplayMesh,
  writeDocumentDisplayMesh,
} from '../core/io/displayMesh';
import { computeDocumentRecipeHash, loadCachedRegen } from './meshCache';

export async function loadDisplayPicture(
  doc: DocumentModel,
): Promise<{ solids: TessellatedSolid[]; hash: string } | null> {
  const hash = computeDocumentRecipeHash(doc);
  const saved = await readDocumentDisplayMesh(doc).catch(() => null);
  if (saved) return { solids: saved, hash };

  const cached = await loadCachedRegen(hash).catch(() => null);
  if (!cached || cached.solids.length === 0) return null;
  const solids = onScreenDisplaySolids(doc, cached.solids);
  await writeDocumentDisplayMesh(doc, cached.solids).catch(() => undefined);
  return { solids, hash };
}
