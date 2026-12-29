/**
 * Optional real-disk library mirroring via the browser File System Access API
 * (`window.showDirectoryPicker`, supported in Chrome, Edge, Brave, Opera).
 *
 * Keeps OPFS as the fast local engine for meshes/checkpoints/thumbnails while
 * mirroring clean `.krno` design files, nested folders, and `_assets/` to a
 * user-chosen folder on disk so clearing browser history can never wipe work.
 */
import { parseGcad } from '../document/format';
import type { DocumentModel } from '../document/types';
import type { AssetSummary, SvgVariant } from './assetLibrary';
import {
  folderBreadcrumbPath,
  type DesignFolder,
  type LibraryIndex,
} from './designLibrary';
import {
  ASSETS_ARCHIVE_PREFIX,
  ASSETS_MANIFEST_FILE,
  LIBRARY_MANIFEST_FILE,
  SETTINGS_ARCHIVE_FILE,
  THUMBS_ARCHIVE_PREFIX,
  type AssetArchiveEntry,
  type LibraryArchiveAssetReader,
  type ParsedImportedAsset,
  type ParsedImportedDesign,
  type ParsedLibraryImport,
} from './libraryArchive';

const IDB_NAME = 'kerno-local-folder-v1';
const IDB_STORE = 'handles';
const IDB_KEY = 'libraryRoot';

export interface LocalFolderManifest {
  version: 1;
  updatedAt: string;
  folders: string[];
  /**
   * Maps origin -> (designId -> relative `.krno` path) so each site/origin only
   * cleans up stale renamed/moved files that *it* wrote and never deletes files
   * written by another origin (e.g. localhost + mycad.space sharing one folder).
   */
  designPathsByOrigin?: Record<string, Record<string, string>>;
  /** Legacy flat map kept read-only for backward compatibility. */
  designPaths?: Record<string, string>;
  /** Optional map of relative `.krno` path -> relative `.png` thumbnail path under `_thumbs/`. */
  designThumbs?: Record<string, string>;
  /** Tracks last-written modified ISO timestamp per relative file path so unchanged files aren't rewritten. */
  fileModifiedByPath?: Record<string, string>;
}

export interface LocalFolderSyncResult {
  designCount: number;
  folderCount: number;
  assetCount: number;
}

type PermissionMode = 'read' | 'readwrite';

interface ExtendedDirectoryHandle extends FileSystemDirectoryHandle {
  queryPermission?: (opts: { mode: PermissionMode }) => Promise<PermissionState>;
  requestPermission?: (opts: { mode: PermissionMode }) => Promise<PermissionState>;
  entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
}

export function isLocalFolderSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
  );
}

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(IDB_STORE)) {
        req.result.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open IndexedDB.'));
  });
}

export async function loadSavedLocalFolderHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (!isLocalFolderSupported() || typeof indexedDB === 'undefined') return null;
  try {
    const db = await openHandleDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function saveLocalFolderHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openHandleDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(handle, IDB_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Could not save folder handle.'));
  });
}

export async function clearSavedLocalFolderHandle(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function queryLocalFolderPermission(
  handle: FileSystemDirectoryHandle,
): Promise<PermissionState> {
  const ext = handle as ExtendedDirectoryHandle;
  if (typeof ext.queryPermission !== 'function') return 'granted';
  try {
    return await ext.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'prompt';
  }
}

export async function requestLocalFolderPermission(
  handle: FileSystemDirectoryHandle,
): Promise<PermissionState> {
  const ext = handle as ExtendedDirectoryHandle;
  if (typeof ext.requestPermission !== 'function') return 'granted';
  try {
    return await ext.requestPermission({ mode: 'readwrite' });
  } catch {
    return 'denied';
  }
}

export async function pickLocalFolderHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (!isLocalFolderSupported()) return null;
  const picker = (
    window as unknown as {
      showDirectoryPicker: (opts?: {
        id?: string;
        mode?: PermissionMode;
        startIn?: string;
      }) => Promise<FileSystemDirectoryHandle>;
    }
  ).showDirectoryPicker;
  try {
    const handle = await picker({
      id: 'kerno-library',
      mode: 'readwrite',
      startIn: 'documents',
    });
    try {
      await saveLocalFolderHandle(handle);
    } catch {
      // Non-fatal (e.g. restricted IndexedDB in private window); keep handle for this session
    }
    return handle;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  }
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  return cleaned || fallback;
}

function folderSegmentsFor(
  folders: readonly DesignFolder[],
  folderId: string | null | undefined,
): string[] {
  if (!folderId) return [];
  return folderBreadcrumbPath(folders, folderId).map((f) => sanitizeSegment(f.name, 'Folder'));
}

async function getSubdir(
  root: FileSystemDirectoryHandle,
  segments: string[],
  create: boolean,
): Promise<FileSystemDirectoryHandle> {
  let dir = root;
  for (const seg of segments) {
    dir = await dir.getDirectoryHandle(seg, { create });
  }
  return dir;
}

async function writeFileAtPath(
  root: FileSystemDirectoryHandle,
  relPath: string,
  data: string | Uint8Array,
): Promise<void> {
  const parts = relPath.split('/').filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return;
  const dir = await getSubdir(root, parts, true);
  const fileHandle = await dir.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable({ keepExistingData: false });
  if (typeof data === 'string') {
    await writable.write(data);
  } else {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    await writable.write(copy);
  }
  await writable.close();
}

async function removeFileAtPath(root: FileSystemDirectoryHandle, relPath: string): Promise<void> {
  const parts = relPath.split('/').filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return;
  try {
    const dir = await getSubdir(root, parts, false);
    await dir.removeEntry(fileName);
  } catch {
    // ignore already-removed files
  }
}

async function readTextAtPath(
  root: FileSystemDirectoryHandle,
  relPath: string,
): Promise<string | null> {
  const parts = relPath.split('/').filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return null;
  try {
    const dir = await getSubdir(root, parts, false);
    const fh = await dir.getFileHandle(fileName, { create: false });
    return await (await fh.getFile()).text();
  } catch {
    return null;
  }
}

async function readBytesAtPath(
  root: FileSystemDirectoryHandle,
  relPath: string,
): Promise<Uint8Array | null> {
  const parts = relPath.split('/').filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return null;
  try {
    const dir = await getSubdir(root, parts, false);
    const fh = await dir.getFileHandle(fileName, { create: false });
    const file = await fh.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Mirrors all non-ephemeral local designs, nested folders, and assets into the
 * linked real-disk folder. Cleans up stale moved/renamed `.krno` files tracked
 * in `kerno-library.json` without touching unrelated user files.
 */
export async function syncLibraryToLocalFolder(
  root: FileSystemDirectoryHandle,
  index: LibraryIndex,
  readDesignJsonFn: (id: string) => Promise<string | null>,
  assets?: LibraryArchiveAssetReader | null,
  readDesignThumbnailBytes?: ((id: string) => Promise<Uint8Array | null>) | null,
  readSettingsJson?: (() => Record<string, unknown> | null) | null,
): Promise<LocalFolderSyncResult> {
  const folders = index.folders ?? [];
  const usedPaths = new Set<string>();
  const nextDesignPaths: Record<string, string> = {};
  const nextDesignThumbs: Record<string, string> = {};

  // Read previous manifest scoped to this origin so two origins sharing a folder
  // (e.g. localhost + mycad.space) never delete each other's files.
  const originKey =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'local';
  let allOriginPaths: Record<string, Record<string, string>> = {};
  let prevDesignPaths: Record<string, string> = {};
  let prevDesignThumbs: Record<string, string> = {};
  let prevFileModified: Record<string, string> = {};
  let prevFolders: string[] = [];
  const prevManifestText = await readTextAtPath(root, LIBRARY_MANIFEST_FILE);
  if (prevManifestText) {
    try {
      const parsed = JSON.parse(prevManifestText) as Partial<LocalFolderManifest>;
      if (parsed.designPathsByOrigin && typeof parsed.designPathsByOrigin === 'object') {
        allOriginPaths = { ...parsed.designPathsByOrigin };
        if (allOriginPaths[originKey] && typeof allOriginPaths[originKey] === 'object') {
          prevDesignPaths = allOriginPaths[originKey];
        }
      }
      if (parsed.designThumbs && typeof parsed.designThumbs === 'object') {
        prevDesignThumbs = { ...parsed.designThumbs };
      }
      if (parsed.fileModifiedByPath && typeof parsed.fileModifiedByPath === 'object') {
        prevFileModified = { ...parsed.fileModifiedByPath };
      }
      if (Array.isArray(parsed.folders)) {
        prevFolders = parsed.folders.filter((f): f is string => {
          if (typeof f !== 'string') return false;
          const top = f.split('/')[0]?.trim().toLowerCase();
          return top !== '_thumbs' && top !== '_assets';
        });
      }
    } catch {
      // ignore
    }
  }
  const nextFileModified: Record<string, string> = { ...prevFileModified };

  // Ensure all folders (even empty ones) exist on disk
  const folderPaths: string[] = [];
  for (const folder of folders) {
    const segs = folderSegmentsFor(folders, folder.id);
    if (segs.length === 0) continue;
    await getSubdir(root, segs, true);
    folderPaths.push(segs.join('/'));
  }

  let designCount = 0;
  for (const summary of index.designs) {
    if (summary.ephemeral) continue;
    const json = await readDesignJsonFn(summary.id);
    if (!json) continue;
    const dirSegs = folderSegmentsFor(folders, summary.folderId);
    const baseName = sanitizeSegment(summary.name, 'Design');
    const prefix = dirSegs.length > 0 ? `${dirSegs.join('/')}/` : '';
    let candidate = `${prefix}${baseName}.krno`;
    let suffix = 2;
    while (usedPaths.has(candidate.toLowerCase())) {
      candidate = `${prefix}${baseName} (${suffix}).krno`;
      suffix += 1;
    }
    usedPaths.add(candidate.toLowerCase());
    const unchanged =
      prevDesignPaths[summary.id]?.toLowerCase() === candidate.toLowerCase() &&
      prevFileModified[candidate] === summary.modified;
    if (!unchanged) {
      await writeFileAtPath(root, candidate, json);
      nextFileModified[candidate] = summary.modified;
    }
    nextDesignPaths[summary.id] = candidate;
    if (summary.thumbnail && readDesignThumbnailBytes) {
      const thumbPath = `${THUMBS_ARCHIVE_PREFIX}${summary.id}.png`;
      if (!unchanged || !prevDesignThumbs[candidate]) {
        const thumbBytes = await readDesignThumbnailBytes(summary.id).catch(() => null);
        if (thumbBytes && thumbBytes.byteLength > 0) {
          await writeFileAtPath(root, thumbPath, thumbBytes);
          nextDesignThumbs[candidate] = thumbPath;
        }
      } else {
        nextDesignThumbs[candidate] = prevDesignThumbs[candidate]!;
      }
    }
    designCount += 1;
  }

  // Only remove old `.krno` paths that THIS origin previously wrote and that aren't
  // claimed by another origin sharing this folder.
  const otherOriginPaths = new Set<string>();
  for (const [orig, map] of Object.entries(allOriginPaths)) {
    if (orig === originKey || !map) continue;
    for (const p of Object.values(map)) {
      if (p) otherOriginPaths.add(p.toLowerCase());
    }
  }
  const nextPathSet = new Set(Object.values(nextDesignPaths).map((p) => p.toLowerCase()));
  for (const oldPath of Object.values(prevDesignPaths)) {
    const lower = oldPath?.toLowerCase();
    if (lower && !nextPathSet.has(lower) && !otherOriginPaths.has(lower)) {
      await removeFileAtPath(root, oldPath);
    }
  }

  let assetCount = 0;
  if (assets && assets.index.assets.length > 0) {
    const assetEntries: AssetArchiveEntry[] = [];
    for (const asset of assets.index.assets) {
      const origBytes = await assets.readOriginalBytes(asset.id, asset.ext);
      if (!origBytes) continue;
      const safeExt = sanitizeSegment(asset.ext, 'bin').replace(/^\.+/, '');
      const baseName = sanitizeSegment(asset.name, 'Asset');
      const kindDir = `${ASSETS_ARCHIVE_PREFIX}${asset.kind}/`;
      let filePath = `${kindDir}${baseName}.${safeExt}`;
      let suffix = 2;
      while (usedPaths.has(filePath.toLowerCase())) {
        filePath = `${kindDir}${baseName} (${suffix}).${safeExt}`;
        suffix += 1;
      }
      usedPaths.add(filePath.toLowerCase());
      const assetUnchanged = prevFileModified[filePath] === `${asset.modified}:${asset.sizeBytes}`;
      if (!assetUnchanged) {
        await writeFileAtPath(root, filePath, origBytes);
        nextFileModified[filePath] = `${asset.modified}:${asset.sizeBytes}`;
      }

      let thumbPath: string | undefined;
      if (asset.thumbnail && assets.readThumbnailBytes) {
        const thumbBytes = await assets.readThumbnailBytes(asset.id).catch(() => null);
        if (thumbBytes && thumbBytes.byteLength > 0) {
          thumbPath = `${ASSETS_ARCHIVE_PREFIX}_thumbs/${asset.id}.png`;
          await writeFileAtPath(root, thumbPath, thumbBytes);
        }
      }

      let variantPaths: Record<string, string> | undefined;
      if (asset.variants && asset.variants.length > 0 && assets.readVariantSvg) {
        const vMap: Record<string, string> = {};
        for (const variant of asset.variants) {
          const svgText = await assets.readVariantSvg(asset.id, variant.id).catch(() => null);
          if (svgText) {
            const vPath = `${ASSETS_ARCHIVE_PREFIX}_variants/${asset.id}/${variant.id}.svg`;
            await writeFileAtPath(root, vPath, svgText);
            vMap[variant.id] = vPath;
          }
        }
        if (Object.keys(vMap).length > 0) variantPaths = vMap;
      }

      const {
        cloudSynced: _cs,
        cloudVersion: _cv,
        cloudSyncedHash: _ch,
        cloudSyncedAt: _ca,
        ...cleanSummary
      } = asset;
      assetEntries.push({
        summary: cleanSummary as AssetSummary,
        filePath,
        ...(thumbPath ? { thumbPath } : {}),
        ...(variantPaths ? { variantPaths } : {}),
      });
      assetCount += 1;
    }
    if (assetEntries.length > 0) {
      await writeFileAtPath(
        root,
        ASSETS_MANIFEST_FILE,
        JSON.stringify({ version: 1, assets: assetEntries }, null, 2),
      );
    }
  }

  allOriginPaths[originKey] = nextDesignPaths;
  const mergedDesignThumbs = { ...prevDesignThumbs, ...nextDesignThumbs };
  const manifest: LocalFolderManifest = {
    version: 1,
    updatedAt: new Date().toISOString(),
    folders: Array.from(new Set([...prevFolders, ...folderPaths])).sort(),
    designPathsByOrigin: allOriginPaths,
    ...(Object.keys(mergedDesignThumbs).length > 0 ? { designThumbs: mergedDesignThumbs } : {}),
    fileModifiedByPath: nextFileModified,
  };
  await writeFileAtPath(root, LIBRARY_MANIFEST_FILE, JSON.stringify(manifest, null, 2));

  if (readSettingsJson) {
    try {
      const settingsObj = readSettingsJson();
      if (settingsObj && typeof settingsObj === 'object') {
        await writeFileAtPath(root, SETTINGS_ARCHIVE_FILE, JSON.stringify(settingsObj, null, 2));
      }
    } catch {
      // Non-fatal: keep design/asset sync intact
    }
  }

  return {
    designCount,
    folderCount: manifest.folders.length,
    assetCount,
  };
}

/**
 * Scans a linked local folder for `.krno`/`.gcad` files, nested subfolders, and
 * bundled `_assets/`, returning the same structure as ZIP archive import so
 * linking an existing folder automatically restores missing items.
 */
export async function readLibraryFromLocalFolder(
  root: FileSystemDirectoryHandle,
): Promise<ParsedLibraryImport> {
  const folderPathMap = new Map<string, string[]>();
  const designs: ParsedImportedDesign[] = [];
  const assets: ParsedImportedAsset[] = [];
  const skipped: string[] = [];

  const designThumbPaths = new Map<string, string>();
  const manifestText = await readTextAtPath(root, LIBRARY_MANIFEST_FILE);
  if (manifestText) {
    try {
      const parsed = JSON.parse(manifestText) as Partial<LocalFolderManifest>;
      if (Array.isArray(parsed.folders)) {
        for (const rawPath of parsed.folders) {
          if (typeof rawPath !== 'string') continue;
          const segs = rawPath.split('/').map((s) => s.trim()).filter(Boolean);
          const top = segs[0]?.toLowerCase();
          if (segs.length > 0 && top !== '_thumbs' && top !== '_assets') {
            folderPathMap.set(segs.join('/').toLowerCase(), segs);
          }
        }
      }
      if (parsed.designThumbs && typeof parsed.designThumbs === 'object') {
        for (const [designPath, thumbPath] of Object.entries(parsed.designThumbs)) {
          if (typeof designPath === 'string' && typeof thumbPath === 'string') {
            designThumbPaths.set(designPath.toLowerCase(), thumbPath);
          }
        }
      }
    } catch {
      // ignore
    }
  }

  const assetsManifestText = await readTextAtPath(root, ASSETS_MANIFEST_FILE);
  if (assetsManifestText) {
    try {
      const parsedAssets = JSON.parse(assetsManifestText) as { assets?: AssetArchiveEntry[] };
      if (Array.isArray(parsedAssets.assets)) {
        for (const entry of parsedAssets.assets) {
          if (!entry?.summary || typeof entry.filePath !== 'string') continue;
          const fileBytes = await readBytesAtPath(root, entry.filePath);
          if (!fileBytes) continue;
          const thumbnailBytes = entry.thumbPath
            ? await readBytesAtPath(root, entry.thumbPath)
            : null;
          const variants: Array<{ meta: SvgVariant; svgText: string }> = [];
          if (entry.variantPaths && Array.isArray(entry.summary.variants)) {
            for (const vMeta of entry.summary.variants) {
              const vPath = entry.variantPaths[vMeta.id];
              const vText = vPath ? await readTextAtPath(root, vPath) : null;
              if (vText) variants.push({ meta: vMeta, svgText: vText });
            }
          }
          assets.push({
            summary: entry.summary,
            bytes: fileBytes,
            thumbnailBytes,
            ...(variants.length > 0 ? { variants } : {}),
          });
        }
      }
    } catch {
      // ignore
    }
  }

  const walk = async (dir: FileSystemDirectoryHandle, prefix: string[]): Promise<void> => {
    const ext = dir as ExtendedDirectoryHandle;
    if (typeof ext.entries !== 'function') return;
    for await (const [name, handle] of ext.entries()) {
      if (name.startsWith('.') || name === '__MACOSX') continue;
      if (prefix.length === 0 && (name === '_assets' || name === '_thumbs')) continue;
      if (handle.kind === 'directory') {
        const nextPrefix = [...prefix, name];
        folderPathMap.set(nextPrefix.join('/').toLowerCase(), nextPrefix);
        await walk(handle as FileSystemDirectoryHandle, nextPrefix);
      } else if (handle.kind === 'file') {
        const lower = name.toLowerCase();
        if (!lower.endsWith('.krno') && !lower.endsWith('.gcad')) continue;
        try {
          const text = await (await (handle as FileSystemFileHandle).getFile()).text();
          const doc = parseGcad(text);
          const stem = name.replace(/\.(krno|gcad)$/i, '').trim();
          const namedDoc: DocumentModel =
            doc.name && doc.name.trim() ? doc : { ...doc, name: stem || 'Imported Design' };
          const relKey = [...prefix, name].join('/').toLowerCase();
          const thumbPath = designThumbPaths.get(relKey);
          const thumbnailBytes = thumbPath ? await readBytesAtPath(root, thumbPath) : null;
          designs.push({
            folderPath: prefix,
            doc: namedDoc,
            ...(thumbnailBytes ? { thumbnailBytes } : {}),
          });
        } catch {
          skipped.push([...prefix, name].join('/'));
        }
      }
    }
  };

  await walk(root, []);

  const settingsText = await readTextAtPath(root, SETTINGS_ARCHIVE_FILE);
  let settings: Record<string, unknown> | null = null;
  if (settingsText) {
    try {
      const parsed = JSON.parse(settingsText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        settings = parsed as Record<string, unknown>;
      }
    } catch {
      // ignore malformed settings
    }
  }

  const folderPaths = Array.from(folderPathMap.values()).sort(
    (a, b) => a.length - b.length || a.join('/').localeCompare(b.join('/')),
  );
  return { folderPaths, designs, assets, ...(settings ? { settings } : {}), skipped };
}
