/**
 * The design library: one OPFS folder holding an index, one `.gcad` per design,
 * one `.mesh` display picture per design, and one `.png` thumbnail per design.
 * The mesh file is a picture of the bodies on screen. It is not the model.
 *
 * Nothing here knows about the UI, the document store, or the kernel. The index is
 * the only mutable metadata; the document files are the source of truth for a design.
 */

export const LIBRARY_DIR = 'designs';
export const INDEX_FILE = 'index.json';
export const DEFAULT_DESIGN_NAME = 'Untitled';
export const LIBRARY_INDEX_VERSION = 1;

export interface DesignCamera {
  pos: [number, number, number];
  quat: [number, number, number, number];
  target: [number, number, number];
  up: [number, number, number];
  zoom: number;
}

export interface DesignFolder {
  id: string;
  name: string;
  parentId: string | null;
  created: string;
}

export interface DesignSummary {
  id: string;
  name: string;
  created: string;
  modified: string;
  /** True when a thumbnail file exists for this design. */
  thumbnail: boolean;
  /** Optional parent folder id (null/undefined = root My Designs). */
  folderId?: string | null;
  /** False until the designer names it. The first save asks for a name. */
  named?: boolean;
  /** True for a freshly opened blank Untitled tab until it is explicitly saved or named. */
  ephemeral?: boolean;
  camera?: DesignCamera;
  /** True when this design participates in automatic cloud sync for the signed-in user. */
  cloudSynced?: boolean;
  /** Server-acknowledged version number and SHA-256 hash of the last uploaded document. */
  cloudVersion?: number;
  cloudSyncedHash?: string;
  cloudSyncedAt?: string;
}

export interface LibraryIndex {
  version: number;
  /** The design that was open last. */
  activeId: string | null;
  /** Ordered list of open design tabs persisted across page refreshes. */
  openTabIds?: string[];
  /** Optional nested folders organizing designs. */
  folders?: DesignFolder[];
  designs: DesignSummary[];
}

export const EMPTY_LIBRARY: LibraryIndex = {
  version: LIBRARY_INDEX_VERSION,
  activeId: null,
  openTabIds: [],
  folders: [],
  designs: [],
};

/* ------------------------------------------------------------------ names */

/** `Untitled`, then `Untitled 2`, `Untitled 3`, skipping names already in the library. */
export function nextDesignName(index: LibraryIndex, base = DEFAULT_DESIGN_NAME): string {
  const taken = new Set(index.designs.map((design) => design.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`.toLowerCase())) n += 1;
  return `${base} ${n}`;
}

export function designNameTaken(
  index: LibraryIndex,
  name: string,
  exceptId?: string | null,
): boolean {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return false;
  return index.designs.some(
    (design) => design.id !== exceptId && design.name.toLowerCase() === wanted,
  );
}

/** `Bracket (copy)`, then `Bracket (copy) 2`, and so on. */
export function copyDesignName(index: LibraryIndex, name: string): string {
  return nextDesignName(index, `${name.trim() || DEFAULT_DESIGN_NAME} (copy)`);
}

/** A design still called Untitled (or Untitled 2) has not really been named. */
export function looksUnnamed(name: string): boolean {
  return new RegExp(`^${DEFAULT_DESIGN_NAME}( \\d+)?$`, 'i').test(name.trim());
}

/** Null when the name is usable, otherwise the reason to show under the field. */
export function validateDesignName(
  index: LibraryIndex,
  name: string,
  id?: string | null,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'A design needs a name.';
  if (trimmed.length > 80) return 'Keep the name under 80 characters.';
  if (designNameTaken(index, trimmed, id)) return 'That name is already in the library.';
  return null;
}

/* ------------------------------------------------------------------ index */

export function withDesign(index: LibraryIndex, design: DesignSummary): LibraryIndex {
  const designs = index.designs.some((item) => item.id === design.id)
    ? index.designs.map((item) => (item.id === design.id ? design : item))
    : [...index.designs, design];
  return { ...index, designs };
}

export function updateDesign(
  index: LibraryIndex,
  id: string,
  patch: Partial<DesignSummary>,
): LibraryIndex {
  if (!index.designs.some((item) => item.id === id)) return index;
  return {
    ...index,
    designs: index.designs.map((item) => (item.id === id ? { ...item, ...patch } : item)),
  };
}

export function withoutDesign(index: LibraryIndex, id: string): LibraryIndex {
  return {
    ...index,
    activeId: index.activeId === id ? null : index.activeId,
    ...(index.openTabIds ? { openTabIds: index.openTabIds.filter((tabId) => tabId !== id) } : {}),
    designs: index.designs.filter((item) => item.id !== id),
  };
}

export function designById(index: LibraryIndex, id: string | null): DesignSummary | null {
  if (!id) return null;
  return index.designs.find((item) => item.id === id) ?? null;
}

/** Newest first. The drawer shows this order. */
export function sortedDesigns(index: LibraryIndex): DesignSummary[] {
  return index.designs
    .slice()
    .sort((a, b) => (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0));
}

/* ------------------------------------------------------------------ folders */

export function nextFolderName(index: LibraryIndex, parentId: string | null, base = 'New Folder'): string {
  const siblings = (index.folders ?? []).filter((f) => (f.parentId ?? null) === parentId);
  const taken = new Set(siblings.map((f) => f.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`.toLowerCase())) n += 1;
  return `${base} ${n}`;
}

export function createFolderInIndex(
  index: LibraryIndex,
  name: string,
  parentId: string | null,
  id?: string,
): { index: LibraryIndex; folder: DesignFolder } {
  const clean = name.trim() || nextFolderName(index, parentId);
  const folder: DesignFolder = {
    id: id || `fld_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: clean,
    parentId,
    created: new Date().toISOString(),
  };
  return {
    index: { ...index, folders: [...(index.folders ?? []), folder] },
    folder,
  };
}

export function renameFolderInIndex(index: LibraryIndex, folderId: string, name: string): LibraryIndex {
  const clean = name.trim();
  if (!clean) return index;
  const folders = index.folders ?? [];
  if (!folders.some((f) => f.id === folderId)) return index;
  return {
    ...index,
    folders: folders.map((f) => (f.id === folderId ? { ...f, name: clean } : f)),
  };
}

/**
 * Deletes a folder safely: all direct child folders and designs inside it are
 * promoted up to the deleted folder's parent (never deletes designs!).
 */
export function deleteFolderInIndex(index: LibraryIndex, folderId: string): LibraryIndex {
  const folders = index.folders ?? [];
  const target = folders.find((f) => f.id === folderId);
  if (!target) return index;
  const fallbackParent = target.parentId ?? null;
  return {
    ...index,
    folders: folders
      .filter((f) => f.id !== folderId)
      .map((f) => (f.parentId === folderId ? { ...f, parentId: fallbackParent } : f)),
    designs: index.designs.map((d) =>
      d.folderId === folderId ? { ...d, folderId: fallbackParent } : d,
    ),
  };
}

export function moveDesignToFolderInIndex(
  index: LibraryIndex,
  designId: string,
  folderId: string | null,
): LibraryIndex {
  if (folderId !== null && !(index.folders ?? []).some((f) => f.id === folderId)) {
    return index;
  }
  return updateDesign(index, designId, { folderId });
}

export function isFolderDescendantOf(
  folders: readonly DesignFolder[],
  candidateId: string,
  ancestorId: string,
): boolean {
  if (candidateId === ancestorId) return true;
  const byId = new Map(folders.map((f) => [f.id, f]));
  let cur = byId.get(candidateId);
  let hops = 0;
  while (cur && cur.parentId && hops < 64) {
    if (cur.parentId === ancestorId) return true;
    cur = byId.get(cur.parentId);
    hops += 1;
  }
  return false;
}

export function moveFolderToParentInIndex(
  index: LibraryIndex,
  folderId: string,
  newParentId: string | null,
): LibraryIndex {
  const folders = index.folders ?? [];
  if (!folders.some((f) => f.id === folderId)) return index;
  if (newParentId !== null) {
    if (!folders.some((f) => f.id === newParentId)) return index;
    if (isFolderDescendantOf(folders, newParentId, folderId)) return index;
  }
  return {
    ...index,
    folders: folders.map((f) => (f.id === folderId ? { ...f, parentId: newParentId } : f)),
  };
}

/** Returns ordered ancestors from root down to `folderId`. */
export function folderBreadcrumbPath(
  folders: readonly DesignFolder[],
  folderId: string | null,
): DesignFolder[] {
  if (!folderId) return [];
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain: DesignFolder[] = [];
  let cur = byId.get(folderId);
  let hops = 0;
  while (cur && hops < 64) {
    chain.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    hops += 1;
  }
  return chain;
}

/** Counts direct + nested designs inside each folder id. */
export function folderDesignCounts(
  folders: readonly DesignFolder[],
  designs: readonly { folderId?: string | null }[],
): Map<string, number> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const counts = new Map<string, number>();
  for (const d of designs) {
    let curId = d.folderId ?? null;
    let hops = 0;
    while (curId && hops < 64) {
      counts.set(curId, (counts.get(curId) ?? 0) + 1);
      curId = byId.get(curId)?.parentId ?? null;
      hops += 1;
    }
  }
  return counts;
}

export function parseLibraryIndex(raw: unknown): LibraryIndex | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.designs)) return null;
  const folders: DesignFolder[] = [];
  if (Array.isArray(record.folders)) {
    for (const rawFolder of record.folders) {
      if (!rawFolder || typeof rawFolder !== 'object') continue;
      const f = rawFolder as Record<string, unknown>;
      if (typeof f.id !== 'string' || typeof f.name !== 'string') continue;
      const lowerName = f.name.trim().toLowerCase();
      if (lowerName === '_thumbs' || lowerName === '_assets') continue;
      folders.push({
        id: f.id,
        name: f.name,
        parentId: typeof f.parentId === 'string' ? f.parentId : null,
        created: typeof f.created === 'string' ? f.created : new Date(0).toISOString(),
      });
    }
  }
  const folderIdSet = new Set(folders.map((f) => f.id));

  const designs: DesignSummary[] = [];
  for (const entry of record.designs) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.name !== 'string') continue;
    const rawFolderId = typeof item.folderId === 'string' && folderIdSet.has(item.folderId) ? item.folderId : null;
    designs.push({
      id: item.id,
      name: item.name,
      created: typeof item.created === 'string' ? item.created : new Date(0).toISOString(),
      modified: typeof item.modified === 'string' ? item.modified : new Date(0).toISOString(),
      thumbnail: item.thumbnail === true,
      ...(rawFolderId ? { folderId: rawFolderId } : {}),
      // An index written before this flag existed counts as named unless the
      // name is still an automatic one, so nobody is asked to rename an old part.
      named: typeof item.named === 'boolean' ? item.named : !looksUnnamed(item.name),
      ...(item.ephemeral === true ? { ephemeral: true } : {}),
      ...(isCamera(item.camera) ? { camera: item.camera } : {}),
      ...(typeof item.cloudSynced === 'boolean' ? { cloudSynced: item.cloudSynced } : {}),
      ...(typeof item.cloudVersion === 'number' ? { cloudVersion: item.cloudVersion } : {}),
      ...(typeof item.cloudSyncedHash === 'string' ? { cloudSyncedHash: item.cloudSyncedHash } : {}),
      ...(typeof item.cloudSyncedAt === 'string' ? { cloudSyncedAt: item.cloudSyncedAt } : {}),
    });
  }
  const designIdSet = new Set(designs.map((item) => item.id));
  const activeId = typeof record.activeId === 'string' ? record.activeId : null;
  const openTabIds: string[] = [];
  if (Array.isArray(record.openTabIds)) {
    for (const tabId of record.openTabIds) {
      if (typeof tabId === 'string' && designIdSet.has(tabId) && !openTabIds.includes(tabId)) {
        openTabIds.push(tabId);
      }
    }
  }
  return {
    version: LIBRARY_INDEX_VERSION,
    activeId: designIdSet.has(activeId ?? '') ? activeId : null,
    ...(openTabIds.length > 0 ? { openTabIds } : {}),
    ...(folders.length > 0 ? { folders } : {}),
    designs,
  };
}

function isCamera(value: unknown): value is DesignCamera {
  if (!value || typeof value !== 'object') return false;
  const camera = value as Record<string, unknown>;
  return (
    Array.isArray(camera.pos) &&
    camera.pos.length === 3 &&
    Array.isArray(camera.quat) &&
    camera.quat.length === 4 &&
    Array.isArray(camera.target) &&
    camera.target.length === 3 &&
    Array.isArray(camera.up) &&
    camera.up.length === 3 &&
    typeof camera.zoom === 'number'
  );
}

/* ---------------------------------------------------------------- storage */

export function storageAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

async function libraryDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  if (!storageAvailable()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(LIBRARY_DIR, { create });
  } catch {
    return null;
  }
}

function designFileName(id: string): string {
  return `${id}.gcad`;
}

function thumbnailFileName(id: string): string {
  return `${id}.png`;
}

function displayMeshFileName(id: string): string {
  return `${id}.mesh`;
}

function checkpointFileName(id: string): string {
  return `${id}.ckpt`;
}

function historyFileName(id: string): string {
  return `${id}.history.json`;
}

function draftFileName(id: string): string {
  return `${id}.draft.gcad`;
}

async function readDesignText(fileName: string): Promise<string | null> {
  const dir = await libraryDir(false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(fileName, { create: false });
    const text = await (await handle.getFile()).text();
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}

async function writeDesignText(fileName: string, text: string): Promise<void> {
  const dir = await libraryDir(true);
  if (!dir) throw new Error('Browser storage is not available, so the design cannot be saved.');
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  await writable.write(text);
  await writable.close();
}

async function readDesignBinary(fileName: string): Promise<Uint8Array | null> {
  const dir = await libraryDir(false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(fileName, { create: false });
    const file = await handle.getFile();
    if (file.size === 0) return null;
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

async function writeDesignBinary(fileName: string, bytes: Uint8Array): Promise<void> {
  const dir = await libraryDir(true);
  if (!dir) return;
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  await writable.write(copy);
  await writable.close();
}

export async function readLibraryIndex(): Promise<LibraryIndex | null> {
  const dir = await libraryDir(false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(INDEX_FILE, { create: false });
    const text = await (await handle.getFile()).text();
    return parseLibraryIndex(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

export async function writeLibraryIndex(index: LibraryIndex): Promise<void> {
  const dir = await libraryDir(true);
  if (!dir) throw new Error('Browser storage is not available, so the library cannot be saved.');
  const handle = await dir.getFileHandle(INDEX_FILE, { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  await writable.write(`${JSON.stringify(index, null, 2)}\n`);
  await writable.close();
}

export async function readDesignJson(id: string): Promise<string | null> {
  return readDesignText(designFileName(id));
}

export async function writeDesignJson(id: string, json: string): Promise<void> {
  await writeDesignText(designFileName(id), json);
}

/** Local crash-recovery draft stored separately from the committed `.gcad` file. */
export async function readDesignDraft(id: string): Promise<string | null> {
  return readDesignText(draftFileName(id));
}

export async function writeDesignDraft(id: string, json: string): Promise<void> {
  await writeDesignText(draftFileName(id), json);
}

export async function deleteDesignDraft(id: string): Promise<void> {
  const dir = await libraryDir(false);
  if (!dir) return;
  await dir.removeEntry(draftFileName(id)).catch(() => undefined);
}

/** Per-design undo/redo stack stored locally so history survives page refreshes and design switches. */
export async function readDesignHistory(id: string): Promise<string | null> {
  return readDesignText(historyFileName(id));
}

export async function writeDesignHistory(id: string, json: string): Promise<void> {
  await writeDesignText(historyFileName(id), json);
}

export async function writeDesignThumbnail(id: string, blob: Blob): Promise<void> {
  const dir = await libraryDir(true);
  if (!dir) throw new Error('Browser storage is not available, so the thumbnail cannot be saved.');
  const handle = await dir.getFileHandle(thumbnailFileName(id), { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  await writable.write(blob);
  await writable.close();
}

/** Bytes of the display-mesh sidecar, or null when this design has none. */
export async function readDesignDisplayMesh(id: string): Promise<Uint8Array | null> {
  return readDesignBinary(displayMeshFileName(id));
}

export async function writeDesignDisplayMesh(id: string, bytes: Uint8Array): Promise<void> {
  await writeDesignBinary(displayMeshFileName(id), bytes);
}

/** Copies the picture onto a duplicated design. A missing picture is not an error. */
export async function copyDesignDisplayMesh(fromId: string, toId: string): Promise<void> {
  const bytes = await readDesignDisplayMesh(fromId);
  if (!bytes) return;
  await writeDesignDisplayMesh(toId, bytes);
}

/** Bytes of the B-Rep checkpoint sidecar, or null when this design has none. */
export async function readDesignCheckpoint(id: string): Promise<Uint8Array | null> {
  return readDesignBinary(checkpointFileName(id));
}

export async function writeDesignCheckpoint(id: string, bytes: Uint8Array): Promise<void> {
  await writeDesignBinary(checkpointFileName(id), bytes);
}

/** Copies the B-Rep checkpoint onto a duplicated design. */
export async function copyDesignCheckpoint(fromId: string, toId: string): Promise<void> {
  const bytes = await readDesignCheckpoint(fromId);
  if (!bytes) return;
  await writeDesignCheckpoint(toId, bytes);
}

export async function readDesignThumbnail(id: string): Promise<Blob | null> {
  const dir = await libraryDir(false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(thumbnailFileName(id), { create: false });
    const file = await handle.getFile();
    return file.size > 0 ? file : null;
  } catch {
    return null;
  }
}

/** Removes the document, its display picture, its B-Rep checkpoint, its undo history, and its thumbnail. Missing files are not an error. */
export async function deleteDesignFiles(id: string): Promise<void> {
  const dir = await libraryDir(false);
  if (!dir) return;
  await dir.removeEntry(designFileName(id)).catch(() => undefined);
  await dir.removeEntry(draftFileName(id)).catch(() => undefined);
  await dir.removeEntry(displayMeshFileName(id)).catch(() => undefined);
  await dir.removeEntry(checkpointFileName(id)).catch(() => undefined);
  await dir.removeEntry(historyFileName(id)).catch(() => undefined);
  await dir.removeEntry(thumbnailFileName(id)).catch(() => undefined);
}

/**
 * Ask the browser not to evict this origin's storage under disk pressure.
 * Best effort: a refusal is not an error, it only means the library is evictable.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
  try {
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
