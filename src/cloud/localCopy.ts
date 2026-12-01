/**
 * Normalizes a design JSON document's internal id when creating a local copy.
 */
import { parseGcad, serializeGcad } from '../core/document/format';

export function localCopyDocumentJson(documentJson: string, targetId: string): string {
  const parsed = parseGcad(documentJson);
  if (parsed.id === targetId) return serializeGcad(parsed);
  return serializeGcad({ ...parsed, id: targetId });
}
