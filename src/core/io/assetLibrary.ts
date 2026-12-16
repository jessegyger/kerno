/**
 * Asset Library persistence in OPFS (`assets/`).
 * Stores unlimited local SVGs (with non-destructive variants), images, and reusable 3D parts
 * (STEP/CAD files or saved `.gcad` parts). Originals are immutable so edits can always return
 * to the source file.
 */

export const ASSETS_DIR = 'assets';
export const ASSETS_INDEX_FILE = 'index.json';
export const ASSETS_INDEX_VERSION = 1;

export type AssetKind = 'svg' | 'image' | 'part';

export interface SvgVariant {
  id: string;
  name: string;
  created: string;
  detail: number;
  collinearDeg: number;
  minSizeMm: number;
  closeGapMm: number;
  segmentCount: number;
  loopCount: number;
  widthMm: number;
  heightMm: number;
}

export interface AssetSummary {
  id: string;
  kind: AssetKind;
  name: string;
  filename: string;
  ext: string;
  mime: string;
  sizeBytes: number;
  created: string;
  modified: string;
  thumbnail: boolean;
  widthMm?: number;
  heightMm?: number;
  pixelWidth?: number;
  pixelHeight?: number;
  originalSegmentCount?: number;
  variants?: SvgVariant[];
  /** Null or undefined means the immutable original is selected. */
  activeVariantId?: string | null;
  /** Cloud sync state for signed-in users (Phase 3). */
  cloudSynced?: boolean;
  cloudVersion?: number;
  cloudSyncedHash?: string;
  cloudSyncedAt?: string;
}

export interface AssetIndex {
  version: number;
  assets: AssetSummary[];
}

export const EMPTY_ASSET_INDEX: AssetIndex = {
  version: ASSETS_INDEX_VERSION,
  assets: [],
};

export const SVG_EXTENSIONS = ['svg'] as const;
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp'] as const;
export const PART_EXTENSIONS = [
  'step',
  'stp',
  'igs',
  'iges',
  'brep',
  'smb',
  'smp',
  'usda',
  'usd',
  'stl',
  'obj',
  '3mf',
  'krno',
  'gcad',
] as const;

export function assetKindForExtension(ext: string): AssetKind | null {
  const e = ext.trim().toLowerCase().replace(/^\./, '');
  if ((SVG_EXTENSIONS as readonly string[]).includes(e)) return 'svg';
  if ((IMAGE_EXTENSIONS as readonly string[]).includes(e)) return 'image';
  if ((PART_EXTENSIONS as readonly string[]).includes(e)) return 'part';
  return null;
}

export function mimeForAssetExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'svg':
      return 'image/svg+xml';
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'step':
    case 'stp':
      return 'application/step';
    case 'stl':
      return 'model/stl';
    case 'obj':
      return 'model/obj';
    case '3mf':
      return 'model/3mf';
    case 'krno':
    case 'gcad':
    case 'json':
      return 'application/json';
    default:
      return 'application/octet-stream';
  }
}

export function stemFromFilename(filename: string, fallback = 'Asset'): string {
  const leaf = filename.split(/[/\\]/).pop() || fallback;
  const stem = leaf.replace(/\.[^.]+$/, '').trim();
  return stem || fallback;
}

export function nextAssetName(index: AssetIndex, base: string): string {
  const cleanBase = base.trim() || 'Asset';
  const taken = new Set(index.assets.map((a) => a.name.toLowerCase()));
  if (!taken.has(cleanBase.toLowerCase())) return cleanBase;
  let n = 2;
  while (taken.has(`${cleanBase} ${n}`.toLowerCase())) n += 1;
  return `${cleanBase} ${n}`;
}

export function withAsset(index: AssetIndex, asset: AssetSummary): AssetIndex {
  const assets = index.assets.some((a) => a.id === asset.id)
    ? index.assets.map((a) => (a.id === asset.id ? asset : a))
    : [asset, ...index.assets];
  return { ...index, assets };
}

export function updateAsset(index: AssetIndex, id: string, patch: Partial<AssetSummary>): AssetIndex {
  if (!index.assets.some((a) => a.id === id)) return index;
  return {
    ...index,
    assets: index.assets.map((a) => (a.id === id ? { ...a, ...patch } : a)),
  };
}

export function withoutAsset(index: AssetIndex, id: string): AssetIndex {
  return {
    ...index,
    assets: index.assets.filter((a) => a.id !== id),
  };
}

export function sortedAssets(index: AssetIndex): AssetSummary[] {
  return index.assets
    .slice()
    .sort((a, b) => (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0));
}

export function parseAssetIndex(raw: unknown): AssetIndex | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (!Array.isArray(rec.assets)) return null;
  const assets: AssetSummary[] = [];
  for (const entry of rec.assets) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.name !== 'string') continue;
    if (item.kind !== 'svg' && item.kind !== 'image' && item.kind !== 'part') continue;
    assets.push({
      id: item.id,
      kind: item.kind,
      name: item.name,
      filename: typeof item.filename === 'string' ? item.filename : `${item.name}.dat`,
      ext: typeof item.ext === 'string' ? item.ext : '',
      mime: typeof item.mime === 'string' ? item.mime : 'application/octet-stream',
      sizeBytes: typeof item.sizeBytes === 'number' ? item.sizeBytes : 0,
      created: typeof item.created === 'string' ? item.created : new Date(0).toISOString(),
      modified: typeof item.modified === 'string' ? item.modified : new Date(0).toISOString(),
      thumbnail: item.thumbnail === true,
      ...(typeof item.widthMm === 'number' ? { widthMm: item.widthMm } : {}),
      ...(typeof item.heightMm === 'number' ? { heightMm: item.heightMm } : {}),
      ...(typeof item.pixelWidth === 'number' ? { pixelWidth: item.pixelWidth } : {}),
      ...(typeof item.pixelHeight === 'number' ? { pixelHeight: item.pixelHeight } : {}),
      ...(typeof item.originalSegmentCount === 'number' ? { originalSegmentCount: item.originalSegmentCount } : {}),
      ...(Array.isArray(item.variants) ? { variants: item.variants as SvgVariant[] } : {}),
      ...(item.activeVariantId !== undefined ? { activeVariantId: item.activeVariantId as string | null } : {}),
      ...(typeof item.cloudSynced === 'boolean' ? { cloudSynced: item.cloudSynced } : {}),
      ...(typeof item.cloudVersion === 'number' ? { cloudVersion: item.cloudVersion } : {}),
      ...(typeof item.cloudSyncedHash === 'string' ? { cloudSyncedHash: item.cloudSyncedHash } : {}),
      ...(typeof item.cloudSyncedAt === 'string' ? { cloudSyncedAt: item.cloudSyncedAt } : {}),
    });
  }
  return { version: ASSETS_INDEX_VERSION, assets };
}

/* ------------------------------------------------------------------ OPFS */

function opfsAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

async function assetsRootDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  if (!opfsAvailable()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(ASSETS_DIR, { create });
  } catch {
    return null;
  }
}

async function assetItemDir(id: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
  const root = await assetsRootDir(create);
  if (!root) return null;
  try {
    return await root.getDirectoryHandle(id, { create });
  } catch {
    return null;
  }
}

function originalFilename(ext: string): string {
  const clean = ext.trim().toLowerCase().replace(/^\./, '');
  return clean ? `original.${clean}` : 'original.bin';
}

export async function readAssetIndex(): Promise<AssetIndex | null> {
  const dir = await assetsRootDir(false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(ASSETS_INDEX_FILE, { create: false });
    const text = await (await handle.getFile()).text();
    return parseAssetIndex(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

export async function writeAssetIndex(index: AssetIndex): Promise<void> {
  const dir = await assetsRootDir(true);
  if (!dir) throw new Error('Browser storage is not available, so assets cannot be saved.');
  const handle = await dir.getFileHandle(ASSETS_INDEX_FILE, { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  await writable.write(`${JSON.stringify(index, null, 2)}\n`);
  await writable.close();
}

export async function writeAssetOriginalBytes(id: string, ext: string, bytes: Uint8Array): Promise<void> {
  const dir = await assetItemDir(id, true);
  if (!dir) throw new Error('Browser storage is not available, so the asset file cannot be saved.');
  const handle = await dir.getFileHandle(originalFilename(ext), { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  await writable.write(copy);
  await writable.close();
}

export async function readAssetOriginalBytes(id: string, ext: string): Promise<Uint8Array | null> {
  const dir = await assetItemDir(id, false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(originalFilename(ext), { create: false });
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

export async function readAssetOriginalText(id: string, ext: string): Promise<string | null> {
  const dir = await assetItemDir(id, false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle(originalFilename(ext), { create: false });
    return await (await handle.getFile()).text();
  } catch {
    return null;
  }
}

export async function writeAssetVariantSvg(id: string, variantId: string, svgText: string): Promise<void> {
  const dir = await assetItemDir(id, true);
  if (!dir) throw new Error('Browser storage is not available, so the SVG edit cannot be saved.');
  const vDir = await dir.getDirectoryHandle('variants', { create: true });
  const handle = await vDir.getFileHandle(`${variantId}.svg`, { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  await writable.write(svgText);
  await writable.close();
}

export async function readAssetVariantSvg(id: string, variantId: string): Promise<string | null> {
  const dir = await assetItemDir(id, false);
  if (!dir) return null;
  try {
    const vDir = await dir.getDirectoryHandle('variants', { create: false });
    const handle = await vDir.getFileHandle(`${variantId}.svg`, { create: false });
    return await (await handle.getFile()).text();
  } catch {
    return null;
  }
}

export async function deleteAssetVariantSvg(id: string, variantId: string): Promise<void> {
  const dir = await assetItemDir(id, false);
  if (!dir) return;
  try {
    const vDir = await dir.getDirectoryHandle('variants', { create: false });
    await vDir.removeEntry(`${variantId}.svg`).catch(() => undefined);
  } catch {
    // Ignore missing
  }
}

export async function writeAssetThumbnail(id: string, blob: Blob): Promise<void> {
  const dir = await assetItemDir(id, true);
  if (!dir) return;
  const handle = await dir.getFileHandle('thumb.png', { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  await writable.write(blob);
  await writable.close();
}

export async function readAssetThumbnail(id: string): Promise<Blob | null> {
  const dir = await assetItemDir(id, false);
  if (!dir) return null;
  try {
    const handle = await dir.getFileHandle('thumb.png', { create: false });
    const file = await handle.getFile();
    return file.size > 0 ? file : null;
  } catch {
    return null;
  }
}

export async function deleteAssetFiles(id: string): Promise<void> {
  const root = await assetsRootDir(false);
  if (!root) return;
  await root.removeEntry(id, { recursive: true }).catch(() => undefined);
}
