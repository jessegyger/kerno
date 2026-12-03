/**
 * Local-only stub for optional Fusion Library cloud sync.
 * Open-source Kerno runs Fusion Bridge & Fusion Library 100% locally.
 */
import { CloudApiError } from './client';
import {
  FUSION_LIBRARY_ALLOWED_FILES,
  type CloudFusionDesignSummary,
  type CloudFusionLibraryUsage,
  type FusionLibraryCloudFilename,
} from './plans';
import type { LibraryDesignEntry, LibraryDesignMeta } from '../fusion/bridge';

export function isCloudSyncableFilename(name: string): name is FusionLibraryCloudFilename {
  return (FUSION_LIBRARY_ALLOWED_FILES as readonly string[]).includes(name);
}

export async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', copy);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const c = bytes[i]!;
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + (i & 255);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export async function fetchCloudFusionLibrary(): Promise<{
  designs: CloudFusionDesignSummary[];
  usage: CloudFusionLibraryUsage;
  r2Configured: boolean;
}> {
  return {
    designs: [],
    usage: { designCount: 0, totalBytes: 0, maxBytes: 0, maxFileBytes: 0, dailyOpsUsed: 0, dailyOpsLimit: 0 },
    r2Configured: false,
  };
}

export async function putCloudFusionMeta(
  _key: string,
  _entry: LibraryDesignEntry,
  _meta?: LibraryDesignMeta | null,
): Promise<{ ok: boolean; key: string; totalBytes: number; updatedAt: string }> {
  throw new CloudApiError('Cloud sync is not enabled in local Kerno.', 503, 'LOCAL_ONLY');
}

export async function putCloudFusionFile(
  _key: string,
  _filename: FusionLibraryCloudFilename,
  _bytes: Uint8Array,
  _contentHash?: string,
): Promise<{ ok: boolean; sizeBytes: number; contentHash: string; unchanged?: boolean }> {
  throw new CloudApiError('Cloud sync is not enabled in local Kerno.', 503, 'LOCAL_ONLY');
}

export async function fetchCloudFusionFile(_key: string, _filename: FusionLibraryCloudFilename): Promise<Uint8Array> {
  throw new CloudApiError('Cloud sync is not enabled in local Kerno.', 503, 'LOCAL_ONLY');
}

export async function downloadCloudFusionFile(_key: string, _filename: FusionLibraryCloudFilename): Promise<Uint8Array> {
  throw new CloudApiError('Cloud sync is not enabled in local Kerno.', 503, 'LOCAL_ONLY');
}

export async function deleteCloudFusionDesign(_key: string): Promise<void> {
  // no-op
}

export async function wipeCloudFusionLibrary(): Promise<{ ok: boolean; deletedDesigns: number; totalLibraryBytes: number }> {
  return { ok: true, deletedDesigns: 0, totalLibraryBytes: 0 };
}

export function cloudFusionFileUrl(_key: string, _filename: FusionLibraryCloudFilename): string {
  return '';
}

export async function fetchCloudFusionThumbBlob(_key: string): Promise<Blob | null> {
  return null;
}

export function cloudSummaryToLibraryEntry(summary: CloudFusionDesignSummary): LibraryDesignEntry {
  return {
    key: summary.key,
    designId: summary.designId,
    name: summary.name,
    project: summary.project,
    folder: summary.folderPath,
    folderPath: summary.folderPath,
    version: summary.version,
    updated: summary.updated,
    exportedAt: summary.exportedAt ?? undefined,
    bodyCount: summary.bodyCount,
    files: {},
  } as unknown as LibraryDesignEntry;
}

export function cloudDesignKey(_entry: { designId?: string; name?: string }): string {
  return '';
}
