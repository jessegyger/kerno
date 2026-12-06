/**
 * Remembers a Fusion import across reloads.
 *
 * The design itself is already saved by the design library, so all that is missing is
 * the manifest: which Fusion steps this design came from. The cursor is not stored —
 * it is read back out of the document, because every step's feature id is predictable
 * (`fus_s3`, `fus_f7`). Undo one step and the cursor moves back with it.
 */
import type { FusionManifest } from './manifest';

const PREFIX = 'gcad.fusion.import.';
/** Newest first. Each record is a manifest; a big design is about half a megabyte. */
const KEEP = 3;

export interface SavedStepNote {
  index: number;
  status: 'applied' | 'warning' | 'unsupported' | 'skipped' | 'error';
  message?: string;
  matchPct?: number;
  matchDetail?: string;
}

export interface SavedImport {
  version: 1;
  gcadDesignId: string;
  fusionDesignId: string;
  designName: string;
  sourceLibraryKey?: string | null;
  savedAt: string;
  /** Steps left out by hand, so a reload does not offer them again. */
  skips: number[];
  /** Preserved warnings, unsupported reasons, and skip messages across reloads. */
  notes?: SavedStepNote[];
  manifest: FusionManifest;
}

interface Record_ {
  key: string;
  saved: SavedImport;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function keys(store: Storage): Record_[] {
  const found: Record_[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (!key || !key.startsWith(PREFIX)) continue;
    try {
      const saved = JSON.parse(store.getItem(key) ?? '') as SavedImport;
      if (saved?.version === 1 && saved.manifest) found.push({ key, saved });
    } catch {
      store.removeItem(key);
    }
  }
  return found.sort((a, b) => (b.saved.savedAt ?? '').localeCompare(a.saved.savedAt ?? ''));
}

export function saveImport(saved: Omit<SavedImport, 'version' | 'savedAt'>): void {
  const store = storage();
  if (!store) return;
  const record: SavedImport = { version: 1, savedAt: new Date().toISOString(), ...saved };
  for (const other of keys(store)) {
    if (other.saved.gcadDesignId === record.gcadDesignId) store.removeItem(other.key);
  }
  try {
    store.setItem(`${PREFIX}${record.gcadDesignId}`, JSON.stringify(record));
  } catch {
    // Out of room: drop the oldest one and try once more.
    const oldest = keys(store).pop();
    if (oldest) store.removeItem(oldest.key);
    try {
      store.setItem(`${PREFIX}${record.gcadDesignId}`, JSON.stringify(record));
    } catch {
      return;
    }
  }
  const all = keys(store);
  for (const stale of all.slice(KEEP)) store.removeItem(stale.key);
}

export function loadImport(gcadDesignId: string | null): SavedImport | null {
  const store = storage();
  if (!store || !gcadDesignId) return null;
  try {
    const raw = store.getItem(`${PREFIX}${gcadDesignId}`);
    if (!raw) return null;
    const saved = JSON.parse(raw) as SavedImport;
    return saved?.version === 1 && saved.manifest ? saved : null;
  } catch {
    return null;
  }
}

export function rememberSkips(
  gcadDesignId: string | null,
  skips: number[],
  notes?: SavedStepNote[],
): void {
  const saved = loadImport(gcadDesignId);
  if (!saved || !gcadDesignId) return;
  saveImport({ ...saved, skips, ...(notes !== undefined ? { notes } : {}) });
}

export function forgetImport(gcadDesignId: string | null): void {
  const store = storage();
  if (!store || !gcadDesignId) return;
  store.removeItem(`${PREFIX}${gcadDesignId}`);
}
