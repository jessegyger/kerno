/**
 * Local-only stub for optional cloud API calls.
 * Open-source Kerno makes zero cloud network requests.
 */
import {
  PLAN_ALLOWANCES,
  type CloudAssetSummary,
  type CloudDesignSummary,
  type CloudDesignVersionSummary,
  type CloudUsage,
  type PlanAllowance,
} from './plans';

export class CloudApiError extends Error {
  status: number;
  code?: string;
  usage?: CloudUsage;
  allowance?: PlanAllowance;
  constructor(message: string, status = 503, code?: string) {
    super(message);
    this.name = 'CloudApiError';
    this.status = status;
    this.code = code;
  }
}

export async function sha256Text(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

const EMPTY_USAGE: CloudUsage = { designCount: 0, totalBytes: 0, assetCount: 0, assetBytes: 0 };

export async function apiGetCloudDesign(_id: string): Promise<{ documentJson: string; summary?: CloudDesignSummary }> {
  throw new CloudApiError('Cloud sync is not enabled in local Kerno.', 503, 'LOCAL_ONLY');
}

export async function apiListCloudDesignVersions(_id: string): Promise<CloudDesignVersionSummary[]> {
  return [];
}

export async function apiRestoreCloudDesignVersion(_id: string, _version: number): Promise<void> {
  throw new CloudApiError('Cloud sync is not enabled in local Kerno.', 503, 'LOCAL_ONLY');
}

export async function apiListCloudAssets(): Promise<{
  assets: CloudAssetSummary[];
  usage: CloudUsage;
  allowance: PlanAllowance;
}> {
  return { assets: [], usage: EMPTY_USAGE, allowance: PLAN_ALLOWANCES.free };
}

export async function apiGetCloudAsset(_id: string): Promise<{
  asset: CloudAssetSummary;
  bytes: Uint8Array;
  payloadJson: string;
  thumbnailBase64?: string | null;
}> {
  throw new CloudApiError('Cloud sync is not enabled in local Kerno.', 503, 'LOCAL_ONLY');
}

export async function apiPutCloudAsset(_id: string, _payload: Record<string, unknown>): Promise<{
  asset: CloudAssetSummary;
  usage: CloudUsage;
  allowance: PlanAllowance;
}> {
  throw new CloudApiError('Cloud sync is not enabled in local Kerno.', 503, 'LOCAL_ONLY');
}

export async function apiGetCloudAssetBytes(_id: string): Promise<Uint8Array> {
  throw new CloudApiError('Cloud sync is not enabled in local Kerno.', 503, 'LOCAL_ONLY');
}

export async function apiDeleteCloudAsset(_id: string): Promise<{
  usage: CloudUsage;
  allowance: PlanAllowance;
}> {
  return { usage: EMPTY_USAGE, allowance: PLAN_ALLOWANCES.free };
}

export function cloudAssetThumbUrl(_id: string): string {
  return '';
}

export function cloudDesignThumbUrl(_id: string): string {
  return '';
}
