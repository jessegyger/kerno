/**
 * Local OPFS persistence + folder import for My Fusion Library (`fusion-library/`).
 *
 * Keeps the scanned design index, STEP/extra exports, design metadata (`meta.json`),
 * timeline manifests (`manifest.json`), and PNG thumbnails (`thumb.png`) cached in browser
 * OPFS so the library works cleanly even when Fusion 360 is closed forever.
 */

import type {
  LibraryDesignEntry,
  LibraryDesignMeta,
  LibraryFileRecord,
  LibraryIndex,
} from './bridge';

export const FUSION_LIBRARY_DIR = 'fusion-library';
export const FUSION_LIBRARY_INDEX_FILE = 'library.json';
export const FUSION_LIBRARY_DESIGNS_DIR = 'designs';

export const LIBRARY_FILENAMES = [
  'model.step',
  'model.f3d',
  'model.stl',
  'model.igs',
  'model.sat',
  'model.smt',
  'meta.json',
  'manifest.json',
  'thumb.png',
  'preview.gmesh',
] as const;

const MIME_BY_FILE: Record<string, string> = {
  'model.step': 'application/step',
  'model.f3d': 'application/octet-stream',
  'model.stl': 'model/stl',
  'model.igs': 'model/iges',
  'model.sat': 'application/octet-stream',
  'model.smt': 'application/octet-stream',
  'meta.json': 'application/json',
  'manifest.json': 'application/json',
  'thumb.png': 'image/png',
  'preview.gmesh': 'application/octet-stream',
};

export function emptyLibraryIndex(): LibraryIndex {
  return {
    version: 1,
    totalBytes: 0,
    designCount: 0,
    exportedCount: 0,
    stepCount: 0,
    manifestCount: 0,
    thumbCount: 0,
    designs: {},
  };
}

export function recomputeLibraryIndex(index: LibraryIndex): LibraryIndex {
  const designs = index.designs ?? {};
  let totalBytes = 0;
  let exportedCount = 0;
  let stepCount = 0;
  let manifestCount = 0;
  let thumbCount = 0;

  for (const entry of Object.values(designs)) {
    const files = entry.files ?? {};
    const stepBytes = files['model.step']?.size ?? entry.stepBytes ?? 0;
    const metaBytes =
      (files['meta.json']?.size ?? 0) + (files['manifest.json']?.size ?? 0);
    const sumFiles = Object.values(files).reduce((acc, f) => acc + (f?.size ?? 0), 0);
    const entryTotal = sumFiles > 0 ? sumFiles : entry.totalBytes ?? 0;
    entry.stepBytes = stepBytes;
    entry.metaBytes = sumFiles > 0 ? metaBytes : entry.metaBytes ?? 0;
    entry.totalBytes = entryTotal;
    entry.hasStep = Boolean(files['model.step']);
    entry.hasManifest = Boolean(files['manifest.json']);
    entry.hasThumb = Boolean(files['thumb.png']);
    entry.hasPreviewMesh = Boolean(files['preview.gmesh']);
    entry.needsUpdate = Boolean(
      entry.hasStep &&
        ((entry.exportedVersion &&
          entry.version &&
          String(entry.exportedVersion) !== String(entry.version)) ||
          (entry.exportedUpdated &&
            entry.updated &&
            String(entry.updated) > String(entry.exportedUpdated))),
    );

    totalBytes += entryTotal;
    if (entry.hasStep) stepCount += 1;
    if (entry.hasManifest) manifestCount += 1;
    if (entry.hasThumb) thumbCount += 1;
    if (Object.keys(files).some((name) => name !== 'meta.json')) exportedCount += 1;
  }

  return {
    ...index,
    version: 1,
    totalBytes,
    designCount: Object.keys(designs).length,
    exportedCount,
    stepCount,
    manifestCount,
    thumbCount,
  };
}

const LINKED_DIR_DB_NAME = 'kerno-fusion-linked-dir';
const LINKED_DIR_STORE = 'handles';
const LINKED_DIR_KEY = 'library-root';

type PermissionMode = 'read' | 'readwrite';
type PermissionStateStr = 'granted' | 'denied' | 'prompt';

type ExtendedDirectoryHandle = FileSystemDirectoryHandle & {
  queryPermission?: (desc?: { mode?: PermissionMode }) => Promise<PermissionStateStr>;
  requestPermission?: (desc?: { mode?: PermissionMode }) => Promise<PermissionStateStr>;
  entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
};

let activeLinkedDirHandle: ExtendedDirectoryHandle | null = null;

function openLinkedDirDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(LINKED_DIR_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(LINKED_DIR_STORE)) {
          db.createObjectStore(LINKED_DIR_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function loadSavedLinkedDirHandle(): Promise<ExtendedDirectoryHandle | null> {
  const db = await openLinkedDirDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(LINKED_DIR_STORE, 'readonly');
      const req = tx.objectStore(LINKED_DIR_STORE).get(LINKED_DIR_KEY);
      req.onsuccess = () => resolve((req.result as ExtendedDirectoryHandle | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveLinkedDirHandle(handle: ExtendedDirectoryHandle): Promise<void> {
  const db = await openLinkedDirDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(LINKED_DIR_STORE, 'readwrite');
      tx.objectStore(LINKED_DIR_STORE).put(handle, LINKED_DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function clearSavedLinkedDirHandle(): Promise<void> {
  const db = await openLinkedDirDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(LINKED_DIR_STORE, 'readwrite');
      tx.objectStore(LINKED_DIR_STORE).delete(LINKED_DIR_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function isDirectoryLinkSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

export function getActiveLinkedDirName(): string | null {
  return activeLinkedDirHandle?.name ?? null;
}

export async function tryAutoActivateLinkedLibraryDir(): Promise<{
  active: boolean;
  name: string | null;
  needsPermission: boolean;
}> {
  if (activeLinkedDirHandle) {
    return { active: true, name: activeLinkedDirHandle.name, needsPermission: false };
  }
  const saved = await loadSavedLinkedDirHandle();
  if (!saved) {
    return { active: false, name: null, needsPermission: false };
  }
  try {
    const rw = saved.queryPermission ? await saved.queryPermission({ mode: 'readwrite' }) : 'granted';
    if (rw === 'granted') {
      activeLinkedDirHandle = saved;
      return { active: true, name: saved.name, needsPermission: false };
    }
    const ro = saved.queryPermission ? await saved.queryPermission({ mode: 'read' }) : 'denied';
    if (ro === 'granted') {
      activeLinkedDirHandle = saved;
      return { active: true, name: saved.name, needsPermission: false };
    }
    return { active: false, name: saved.name, needsPermission: true };
  } catch {
    return { active: false, name: saved.name, needsPermission: true };
  }
}

export async function pickLinkedLibraryDir(): Promise<{ name: string } | null> {
  if (!isDirectoryLinkSupported()) return null;
  const picker = (
    window as unknown as {
      showDirectoryPicker: (opts?: { id?: string; mode?: PermissionMode }) => Promise<ExtendedDirectoryHandle>;
    }
  ).showDirectoryPicker;
  try {
    const handle = await picker({ id: 'kerno-fusion-library', mode: 'readwrite' });
    activeLinkedDirHandle = handle;
    await saveLinkedDirHandle(handle);
    return { name: handle.name };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  }
}

export async function reconnectLinkedLibraryDir(): Promise<{ granted: boolean; name: string | null }> {
  const saved = activeLinkedDirHandle ?? (await loadSavedLinkedDirHandle());
  if (!saved) return { granted: false, name: null };
  try {
    let perm: PermissionStateStr = 'granted';
    if (saved.requestPermission) {
      perm = await saved.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        perm = await saved.requestPermission({ mode: 'read' });
      }
    }
    if (perm === 'granted') {
      activeLinkedDirHandle = saved;
      return { granted: true, name: saved.name };
    }
    return { granted: false, name: saved.name };
  } catch {
    return { granted: false, name: saved.name };
  }
}

export async function unlinkLibraryDir(): Promise<void> {
  activeLinkedDirHandle = null;
  await clearSavedLinkedDirHandle();
}

function opfsAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

async function libraryRootDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  if (activeLinkedDirHandle) {
    return activeLinkedDirHandle;
  }
  if (!opfsAvailable()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(FUSION_LIBRARY_DIR, { create });
  } catch {
    return null;
  }
}

async function libraryDesignDir(
  key: string,
  create: boolean,
): Promise<FileSystemDirectoryHandle | null> {
  const root = await libraryRootDir(create);
  if (!root) return null;
  try {
    const designsDir = await root.getDirectoryHandle(FUSION_LIBRARY_DESIGNS_DIR, { create });
    return await designsDir.getDirectoryHandle(key, { create });
  } catch {
    return null;
  }
}

/**
 * Scan a linked directory's `designs/<key>/*` directly on disk without copying any files.
 * Used as a fallback if a linked folder has design subfolders but no `library.json`.
 */
async function scanDirectoryHandleDesigns(
  dir: ExtendedDirectoryHandle,
  base: LibraryIndex,
): Promise<LibraryIndex> {
  try {
    const designsDir = (await dir.getDirectoryHandle(FUSION_LIBRARY_DESIGNS_DIR, {
      create: false,
    })) as ExtendedDirectoryHandle;
    if (!designsDir.entries) return base;
    for await (const [key, entryHandle] of designsDir.entries()) {
      if (entryHandle.kind !== 'directory') continue;
      const keyDir = entryHandle as ExtendedDirectoryHandle;
      if (!keyDir.entries) continue;
      let meta: Partial<LibraryDesignMeta> | null = null;
      const fileRecords: Record<string, LibraryFileRecord> = {
        ...(base.designs[key]?.files ?? {}),
      };
      for await (const [filename, fileHandle] of keyDir.entries()) {
        if (fileHandle.kind !== 'file' || !MIME_BY_FILE[filename]) continue;
        try {
          const file = await (fileHandle as FileSystemFileHandle).getFile();
          fileRecords[filename] = {
            filename,
            size: file.size,
            mime: MIME_BY_FILE[filename] ?? 'application/octet-stream',
            updatedAt: new Date(file.lastModified || Date.now()).toISOString(),
          };
          if (filename === 'meta.json') {
            try {
              meta = JSON.parse(await file.text()) as Partial<LibraryDesignMeta>;
            } catch {
              meta = null;
            }
          }
        } catch {
          // Skip unreadable file.
        }
      }
      if (Object.keys(fileRecords).length === 0) continue;
      const prev = base.designs[key];
      base.designs[key] = {
        key,
        designId: meta?.designId ?? prev?.designId ?? key,
        name: meta?.name ?? prev?.name ?? key,
        project: meta?.project ?? prev?.project ?? '',
        folder: meta?.folder ?? prev?.folder ?? '',
        folderPath: meta?.folderPath ?? prev?.folderPath ?? '',
        version: meta?.version ?? prev?.version ?? '',
        updated: meta?.updated ?? prev?.updated ?? '',
        isOpen: false,
        exportedAt: meta?.exportedAt ?? prev?.exportedAt ?? null,
        manifestAt: meta?.manifestAt ?? prev?.manifestAt ?? null,
        bodyCount: meta?.bodyCount ?? prev?.bodyCount ?? 0,
        solidBodyCount: meta?.solidBodyCount ?? prev?.solidBodyCount ?? 0,
        sketchCount: meta?.sketchCount ?? prev?.sketchCount ?? 0,
        featureCount: meta?.featureCount ?? prev?.featureCount ?? 0,
        timelineCount: meta?.timelineCount ?? prev?.timelineCount ?? 0,
        componentCount: meta?.componentCount ?? prev?.componentCount ?? 0,
        occurrenceCount: meta?.occurrenceCount ?? prev?.occurrenceCount ?? 0,
        parameterCount:
          meta?.parameterCount ?? meta?.parameters?.length ?? prev?.parameterCount ?? 0,
        files: fileRecords,
        stepBytes: fileRecords['model.step']?.size ?? 0,
        metaBytes:
          (fileRecords['meta.json']?.size ?? 0) + (fileRecords['manifest.json']?.size ?? 0),
        totalBytes: Object.values(fileRecords).reduce((a, f) => a + f.size, 0),
        hasStep: Boolean(fileRecords['model.step']),
        hasManifest: Boolean(fileRecords['manifest.json']),
        hasThumb: Boolean(fileRecords['thumb.png']),
        lastError: meta?.lastError ?? prev?.lastError ?? null,
        warnings: meta?.warnings ?? prev?.warnings ?? [],
      };
    }
  } catch {
    // No designs/ folder yet.
  }
  return recomputeLibraryIndex(base);
}

export async function readOpfsLibraryIndex(): Promise<LibraryIndex | null> {
  const dir = (await libraryRootDir(false)) as ExtendedDirectoryHandle | null;
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(FUSION_LIBRARY_INDEX_FILE, { create: false });
    const text = await (await handle.getFile()).text();
    const parsed = JSON.parse(text) as Partial<LibraryIndex> | null;
    if (parsed && typeof parsed === 'object' && parsed.designs) {
      return recomputeLibraryIndex({ ...emptyLibraryIndex(), ...parsed });
    }
  } catch {
    // Missing library.json — if this is a linked disk folder, scan designs/ directly without copying.
  }
  if (activeLinkedDirHandle) {
    const scanned = await scanDirectoryHandleDesigns(dir, emptyLibraryIndex());
    if (Object.keys(scanned.designs).length > 0) return scanned;
  }
  return null;
}

export async function writeOpfsLibraryIndex(index: LibraryIndex): Promise<void> {
  const dir = await libraryRootDir(true);
  if (!dir) return;
  try {
    const handle = await dir.getFileHandle(FUSION_LIBRARY_INDEX_FILE, { create: true });
    const writable = await handle.createWritable({ keepExistingData: false });
    await writable.write(`${JSON.stringify(index, null, 2)}\n`);
    await writable.close();
  } catch {
    // Read-only linked folder or restricted storage: ignore write error gracefully.
  }
}

export async function readOpfsLibraryFile(
  key: string,
  filename: string,
): Promise<Uint8Array | null> {
  const dir = await libraryDesignDir(key, false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(filename, { create: false });
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

export async function writeOpfsLibraryFile(
  key: string,
  filename: string,
  bytes: Uint8Array,
): Promise<void> {
  const dir = await libraryDesignDir(key, true);
  if (!dir) return;
  const handle = await dir.getFileHandle(filename, { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  await writable.write(copy);
  await writable.close();
}

export async function deleteOpfsLibraryDesign(key: string): Promise<void> {
  const root = await libraryRootDir(false);
  if (!root) return;
  try {
    const designsDir = await root.getDirectoryHandle(FUSION_LIBRARY_DESIGNS_DIR, { create: false });
    await designsDir.removeEntry(key, { recursive: true });
  } catch {
    // Missing folder is fine.
  }
}

/**
 * Deletes ONLY Chrome/browser's internal OPFS cache (`fusion-library/`).
 * Never touches real folders on disk or any linked local directory handle.
 */
export async function clearOpfsLibraryCache(): Promise<void> {
  if (!opfsAvailable()) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(FUSION_LIBRARY_DIR, { recursive: true });
  } catch {
    // Already empty or not present.
  }
}

export function sanitizeFolderKey(raw: string): string {
  return raw.replace(/[^A-Za-z0-9._-]+/g, '_');
}

/**
 * Import an on-disk `%LOCALAPPDATA%\gcad-fusion-library\` directory chosen via
 * `<input webkitdirectory>` into OPFS and merge into the current index.
 */
export async function importLibraryFolderFiles(
  fileList: Iterable<File>,
  existing?: LibraryIndex,
): Promise<{ index: LibraryIndex; importedFiles: number; importedDesigns: number }> {
  let base: LibraryIndex = existing
    ? { ...existing, designs: { ...existing.designs } }
    : emptyLibraryIndex();
  const perKeyFiles = new Map<string, File[]>();
  let libraryJsonFile: File | null = null;
  let importedFiles = 0;

  for (const file of fileList) {
    const rel = (file.webkitRelativePath || file.name).replace(/\\/g, '/');
    const parts = rel.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    const leaf = parts[parts.length - 1]!;
    if (leaf === 'library.json' && parts.length <= 2) {
      libraryJsonFile = file;
      continue;
    }
    const designsIdx = parts.lastIndexOf('designs');
    if (designsIdx >= 0 && designsIdx + 2 < parts.length) {
      const key = parts[designsIdx + 1]!;
      const filename = parts[designsIdx + 2]!;
      if (MIME_BY_FILE[filename]) {
        const bucket = perKeyFiles.get(key) ?? [];
        bucket.push(file);
        perKeyFiles.set(key, bucket);
      }
    }
  }

  if (libraryJsonFile) {
    try {
      const parsed = JSON.parse(await libraryJsonFile.text()) as Partial<LibraryIndex>;
      if (parsed?.designs && typeof parsed.designs === 'object') {
        base = {
          ...base,
          ...parsed,
          designs: { ...base.designs, ...parsed.designs },
        };
      }
    } catch {
      // Ignore malformed library.json and reconstruct from per-design folders below.
    }
  }

  for (const [key, files] of perKeyFiles) {
    let meta: Partial<LibraryDesignMeta> | null = null;
    const fileRecords: Record<string, LibraryFileRecord> = {
      ...(base.designs[key]?.files ?? {}),
    };

    for (const file of files) {
      const filename = (file.webkitRelativePath || file.name).split(/[/\\]/).pop() ?? file.name;
      const bytes = new Uint8Array(await file.arrayBuffer());
      await writeOpfsLibraryFile(key, filename, bytes);
      importedFiles += 1;
      fileRecords[filename] = {
        filename,
        size: bytes.byteLength,
        mime: MIME_BY_FILE[filename] ?? 'application/octet-stream',
        updatedAt: new Date(file.lastModified || Date.now()).toISOString(),
      };
      if (filename === 'meta.json') {
        try {
          meta = JSON.parse(new TextDecoder().decode(bytes)) as Partial<LibraryDesignMeta>;
        } catch {
          meta = null;
        }
      }
    }

    const prev = base.designs[key];
    const merged: LibraryDesignEntry = {
      key,
      designId: meta?.designId ?? prev?.designId ?? key,
      name: meta?.name ?? prev?.name ?? key,
      project: meta?.project ?? prev?.project ?? '',
      folder: meta?.folder ?? prev?.folder ?? '',
      folderPath: meta?.folderPath ?? prev?.folderPath ?? '',
      version: meta?.version ?? prev?.version ?? '',
      updated: meta?.updated ?? prev?.updated ?? '',
      isOpen: false,
      exportedAt: meta?.exportedAt ?? prev?.exportedAt ?? null,
      manifestAt: meta?.manifestAt ?? prev?.manifestAt ?? null,
      bodyCount: meta?.bodyCount ?? prev?.bodyCount ?? 0,
      solidBodyCount: meta?.solidBodyCount ?? prev?.solidBodyCount ?? 0,
      sketchCount: meta?.sketchCount ?? prev?.sketchCount ?? 0,
      featureCount: meta?.featureCount ?? prev?.featureCount ?? 0,
      timelineCount: meta?.timelineCount ?? prev?.timelineCount ?? 0,
      componentCount: meta?.componentCount ?? prev?.componentCount ?? 0,
      occurrenceCount: meta?.occurrenceCount ?? prev?.occurrenceCount ?? 0,
      parameterCount:
        meta?.parameterCount ?? meta?.parameters?.length ?? prev?.parameterCount ?? 0,
      files: fileRecords,
      stepBytes: fileRecords['model.step']?.size ?? 0,
      metaBytes:
        (fileRecords['meta.json']?.size ?? 0) + (fileRecords['manifest.json']?.size ?? 0),
      totalBytes: Object.values(fileRecords).reduce((a, f) => a + f.size, 0),
      hasStep: Boolean(fileRecords['model.step']),
      hasManifest: Boolean(fileRecords['manifest.json']),
      hasThumb: Boolean(fileRecords['thumb.png']),
      lastError: meta?.lastError ?? prev?.lastError ?? null,
      warnings: meta?.warnings ?? prev?.warnings ?? [],
    };
    base.designs[key] = merged;
  }

  const finalIndex = recomputeLibraryIndex(base);
  await writeOpfsLibraryIndex(finalIndex);
  return {
    index: finalIndex,
    importedFiles,
    importedDesigns: perKeyFiles.size,
  };
}
