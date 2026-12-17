/**
 * Export and import the Kerno Design Library as a standard `.zip` archive
 * (preserving nested folders and `.krno` design files) or as loose `.krno`/`.gcad` files.
 */
import { parseGcad } from '../document/format';
import type { DocumentModel } from '../document/types';
import type { AssetIndex, AssetSummary, SvgVariant } from './assetLibrary';
import {
  folderBreadcrumbPath,
  type DesignFolder,
  type LibraryIndex,
} from './designLibrary';
import { zipStore } from './threeMf';

export const LIBRARY_MANIFEST_FILE = 'kerno-library.json';
export const SETTINGS_ARCHIVE_FILE = 'kerno-settings.json';
export const ASSETS_ARCHIVE_PREFIX = '_assets/';
export const ASSETS_MANIFEST_FILE = '_assets/index.json';
export const THUMBS_ARCHIVE_PREFIX = '_thumbs/';

export interface AssetArchiveEntry {
  summary: AssetSummary;
  filePath: string;
  thumbPath?: string;
  variantPaths?: Record<string, string>;
}

export interface LibraryArchiveManifest {
  version: 1;
  exportedAt: string;
  /** Slash-separated folder paths (including empty folders), e.g. `["Robotics", "Robotics/Arm"]`. */
  folders: string[];
  /** Optional map of relative `.krno` path -> relative `.png` thumbnail path under `_thumbs/`. */
  designThumbs?: Record<string, string>;
}

export interface LibraryArchiveExportResult {
  bytes: Uint8Array;
  designCount: number;
  folderCount: number;
  assetCount: number;
  filename: string;
}

export interface LibraryArchiveAssetReader {
  index: AssetIndex;
  readOriginalBytes: (id: string, ext: string) => Promise<Uint8Array | null>;
  readThumbnailBytes?: (id: string) => Promise<Uint8Array | null>;
  readVariantSvg?: (id: string, variantId: string) => Promise<string | null>;
}

export interface ParsedImportedDesign {
  /** Slash-separated folder segments relative to import root, e.g. `["Robotics", "Arm"]`. */
  folderPath: string[];
  doc: DocumentModel;
  /** Optional PNG thumbnail restored from `_thumbs/`. */
  thumbnailBytes?: Uint8Array | null;
}

export interface ParsedImportedAsset {
  summary: AssetSummary;
  bytes: Uint8Array;
  thumbnailBytes?: Uint8Array | null;
  variants?: Array<{ meta: SvgVariant; svgText: string }>;
}

export interface ParsedLibraryImport {
  /** All folder paths discovered (including empty folders from manifest). */
  folderPaths: string[][];
  designs: ParsedImportedDesign[];
  assets: ParsedImportedAsset[];
  /** Optional global app settings restored from `kerno-settings.json`. */
  settings?: Record<string, unknown> | null;
  skipped: string[];
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  return cleaned || fallback;
}

function folderSegmentsFor(folders: readonly DesignFolder[], folderId: string | null | undefined): string[] {
  if (!folderId) return [];
  return folderBreadcrumbPath(folders, folderId).map((f) => sanitizeSegment(f.name, 'Folder'));
}

/**
 * Packages all non-ephemeral local designs and their nested folder hierarchy
 * into a standard `.zip` archive containing real `.krno` files.
 */
export async function buildLibraryArchiveZip(
  index: LibraryIndex,
  readDesignJsonFn: (id: string) => Promise<string | null>,
  now = new Date(),
  assets?: LibraryArchiveAssetReader | null,
  readDesignThumbnailBytes?: ((id: string) => Promise<Uint8Array | null>) | null,
  settings?: Record<string, unknown> | null,
): Promise<LibraryArchiveExportResult> {
  const encoder = new TextEncoder();
  const folders = index.folders ?? [];
  const files: { name: string; data: Uint8Array }[] = [];
  const usedPaths = new Set<string>();
  const designThumbs: Record<string, string> = {};

  const folderPaths = folders
    .map((f) => folderSegmentsFor(folders, f.id).join('/'))
    .filter(Boolean);

  let designCount = 0;
  for (const summary of index.designs) {
    if (summary.ephemeral) continue;
    const json = await readDesignJsonFn(summary.id);
    if (!json) continue;
    const dirSegments = folderSegmentsFor(folders, summary.folderId);
    const baseName = sanitizeSegment(summary.name, 'Design');
    const prefix = dirSegments.length > 0 ? `${dirSegments.join('/')}/` : '';
    let candidate = `${prefix}${baseName}.krno`;
    let suffix = 2;
    while (usedPaths.has(candidate.toLowerCase())) {
      candidate = `${prefix}${baseName} (${suffix}).krno`;
      suffix += 1;
    }
    usedPaths.add(candidate.toLowerCase());
    files.push({ name: candidate, data: encoder.encode(json) });
    if (summary.thumbnail && readDesignThumbnailBytes) {
      const thumbBytes = await readDesignThumbnailBytes(summary.id).catch(() => null);
      if (thumbBytes && thumbBytes.byteLength > 0) {
        const thumbPath = `${THUMBS_ARCHIVE_PREFIX}${summary.id}.png`;
        files.push({ name: thumbPath, data: thumbBytes });
        designThumbs[candidate] = thumbPath;
      }
    }
    designCount += 1;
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
      files.push({ name: filePath, data: origBytes });

      let thumbPath: string | undefined;
      if (asset.thumbnail && assets.readThumbnailBytes) {
        const thumbBytes = await assets.readThumbnailBytes(asset.id).catch(() => null);
        if (thumbBytes && thumbBytes.byteLength > 0) {
          thumbPath = `${ASSETS_ARCHIVE_PREFIX}_thumbs/${asset.id}.png`;
          files.push({ name: thumbPath, data: thumbBytes });
        }
      }

      let variantPaths: Record<string, string> | undefined;
      if (asset.variants && asset.variants.length > 0 && assets.readVariantSvg) {
        const vMap: Record<string, string> = {};
        for (const variant of asset.variants) {
          const svgText = await assets.readVariantSvg(asset.id, variant.id).catch(() => null);
          if (svgText) {
            const vPath = `${ASSETS_ARCHIVE_PREFIX}_variants/${asset.id}/${variant.id}.svg`;
            files.push({ name: vPath, data: encoder.encode(svgText) });
            vMap[variant.id] = vPath;
          }
        }
        if (Object.keys(vMap).length > 0) variantPaths = vMap;
      }

      const { cloudSynced: _cs, cloudVersion: _cv, cloudSyncedHash: _ch, cloudSyncedAt: _ca, ...cleanSummary } = asset;
      assetEntries.push({
        summary: cleanSummary,
        filePath,
        ...(thumbPath ? { thumbPath } : {}),
        ...(variantPaths ? { variantPaths } : {}),
      });
      assetCount += 1;
    }
    if (assetEntries.length > 0) {
      files.push({
        name: ASSETS_MANIFEST_FILE,
        data: encoder.encode(JSON.stringify({ version: 1, assets: assetEntries }, null, 2)),
      });
    }
  }

  const manifest: LibraryArchiveManifest = {
    version: 1,
    exportedAt: now.toISOString(),
    folders: Array.from(new Set(folderPaths)).sort(),
    ...(Object.keys(designThumbs).length > 0 ? { designThumbs } : {}),
  };
  files.push({
    name: LIBRARY_MANIFEST_FILE,
    data: encoder.encode(JSON.stringify(manifest, null, 2)),
  });
  if (settings && Object.keys(settings).length > 0) {
    files.push({
      name: SETTINGS_ARCHIVE_FILE,
      data: encoder.encode(JSON.stringify(settings, null, 2)),
    });
  }

  const stamp = now.toISOString().slice(0, 10);
  return {
    bytes: zipStore(files),
    designCount,
    folderCount: manifest.folders.length,
    assetCount,
    filename: `Kerno-Library-${stamp}.zip`,
  };
}

/** Reads Store (0) and Deflate (8) entries from a ZIP buffer. */
async function readZipEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the tail
  let eocd = -1;
  const minPos = Math.max(0, bytes.byteLength - 65557);
  for (let pos = bytes.byteLength - 22; pos >= minPos; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocd = pos;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a valid ZIP archive.');

  const cdEntries = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();

  for (let i = 0; i < cdEntries; i += 1) {
    if (cdOffset + 46 > bytes.byteLength) break;
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const rawName = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    const normalizedName = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalizedName || normalizedName.endsWith('/')) continue;

    if (localHeaderOffset + 30 > bytes.byteLength) continue;
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      out.set(normalizedName, compressed);
    } else if (method === 8) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('This browser cannot decompress deflated ZIP archives.');
      }
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(compressed.byteLength);
      copy.set(compressed);
      void writer.write(copy).then(() => writer.close());
      const chunks: Uint8Array[] = [];
      const reader = ds.readable.getReader();
      let total = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      const inflated = new Uint8Array(total);
      let at = 0;
      for (const chunk of chunks) {
        inflated.set(chunk, at);
        at += chunk.byteLength;
      }
      out.set(normalizedName, inflated);
    }
  }
  return out;
}

function isIgnoredArchivePath(path: string): boolean {
  const parts = path.split('/');
  return parts.some((p) => p === '__MACOSX' || p.startsWith('._') || p === '.DS_Store');
}

/**
 * Parses a `.zip` library backup into folders and DocumentModels.
 */
export async function parseLibraryArchiveZip(bytes: Uint8Array): Promise<ParsedLibraryImport> {
  const entries = await readZipEntries(bytes);
  const decoder = new TextDecoder('utf-8');
  const folderPathMap = new Map<string, string[]>();
  const designs: ParsedImportedDesign[] = [];
  const assets: ParsedImportedAsset[] = [];
  const skipped: string[] = [];

  // Detect optional single wrapper directory containing `kerno-library.json` (e.g. re-zipped folder)
  let stripPrefix = '';
  for (const name of entries.keys()) {
    if (isIgnoredArchivePath(name)) continue;
    if (name === LIBRARY_MANIFEST_FILE) {
      stripPrefix = '';
      break;
    }
    if (name.endsWith(`/${LIBRARY_MANIFEST_FILE}`)) {
      stripPrefix = name.slice(0, name.length - LIBRARY_MANIFEST_FILE.length);
      break;
    }
  }

  const designThumbPaths = new Map<string, string>();
  const manifestBytes = entries.get(`${stripPrefix}${LIBRARY_MANIFEST_FILE}`);
  if (manifestBytes) {
    try {
      const parsed = JSON.parse(decoder.decode(manifestBytes)) as Partial<LibraryArchiveManifest>;
      if (Array.isArray(parsed.folders)) {
        for (const rawPath of parsed.folders) {
          if (typeof rawPath !== 'string') continue;
          const segs = rawPath
            .split('/')
            .map((s) => s.trim())
            .filter(Boolean);
          if (segs.length > 0) {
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
      // ignore malformed manifest; still import designs from folder paths
    }
  }

  let settings: Record<string, unknown> | null = null;
  const settingsBytes = entries.get(`${stripPrefix}${SETTINGS_ARCHIVE_FILE}`);
  if (settingsBytes) {
    try {
      const parsed = JSON.parse(decoder.decode(settingsBytes)) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        settings = parsed as Record<string, unknown>;
      }
    } catch {
      // ignore malformed settings
    }
  }

  // Parse bundled Asset Library entries if present under `_assets/index.json`
  const assetsManifestBytes = entries.get(`${stripPrefix}${ASSETS_MANIFEST_FILE}`);
  if (assetsManifestBytes) {
    try {
      const parsedAssets = JSON.parse(decoder.decode(assetsManifestBytes)) as {
        assets?: AssetArchiveEntry[];
      };
      if (Array.isArray(parsedAssets.assets)) {
        for (const entry of parsedAssets.assets) {
          if (!entry?.summary || typeof entry.filePath !== 'string') continue;
          const fileBytes = entries.get(`${stripPrefix}${entry.filePath}`);
          if (!fileBytes) continue;
          const thumbnailBytes =
            entry.thumbPath ? entries.get(`${stripPrefix}${entry.thumbPath}`) ?? null : null;
          const variants: Array<{ meta: SvgVariant; svgText: string }> = [];
          if (entry.variantPaths && Array.isArray(entry.summary.variants)) {
            for (const vMeta of entry.summary.variants) {
              const vPath = entry.variantPaths[vMeta.id];
              const vBytes = vPath ? entries.get(`${stripPrefix}${vPath}`) : undefined;
              if (vBytes) {
                variants.push({ meta: vMeta, svgText: decoder.decode(vBytes) });
              }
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
      // ignore malformed asset manifest
    }
  }

  for (const [rawPath, data] of entries.entries()) {
    if (isIgnoredArchivePath(rawPath)) continue;
    const relPath =
      stripPrefix && rawPath.startsWith(stripPrefix) ? rawPath.slice(stripPrefix.length) : rawPath;
    if (relPath === LIBRARY_MANIFEST_FILE || relPath === SETTINGS_ARCHIVE_FILE) continue;
    if (relPath.startsWith(ASSETS_ARCHIVE_PREFIX) || relPath.startsWith(THUMBS_ARCHIVE_PREFIX)) continue;
    const lower = relPath.toLowerCase();
    if (!lower.endsWith('.krno') && !lower.endsWith('.gcad')) continue;

    const parts = relPath.split('/').filter(Boolean);
    const filename = parts.pop() ?? 'Design.krno';
    const folderPath = parts;
    for (let i = 1; i <= folderPath.length; i += 1) {
      const prefix = folderPath.slice(0, i);
      folderPathMap.set(prefix.join('/').toLowerCase(), prefix);
    }

    try {
      const text = decoder.decode(data);
      const doc = parseGcad(text);
      const stem = filename.replace(/\.(krno|gcad)$/i, '').trim();
      const namedDoc: DocumentModel =
        doc.name && doc.name.trim() ? doc : { ...doc, name: stem || 'Imported Design' };
      const thumbPath = designThumbPaths.get(lower);
      const thumbnailBytes = thumbPath ? entries.get(`${stripPrefix}${thumbPath}`) ?? null : null;
      designs.push({ folderPath, doc: namedDoc, ...(thumbnailBytes ? { thumbnailBytes } : {}) });
    } catch {
      skipped.push(relPath);
    }
  }

  const folderPaths = Array.from(folderPathMap.values()).sort(
    (a, b) => a.length - b.length || a.join('/').localeCompare(b.join('/')),
  );
  return { folderPaths, designs, assets, ...(settings ? { settings } : {}), skipped };
}

/**
 * Parses a single loose `.krno` or `.gcad` file text into a DocumentModel.
 */
export function parseLooseDesignText(text: string, filename: string): DocumentModel {
  const doc = parseGcad(text);
  const stem = filename.replace(/\.(krno|gcad)$/i, '').trim();
  return doc.name && doc.name.trim() ? doc : { ...doc, name: stem || 'Imported Design' };
}
