/**
 * Detect whether a Fusion Library design finished importing / syncing.
 * Large designs can leave partial OPFS caches, truncated downloads, or STEP
 * exports that omit bodies — those must not look green/complete.
 */

import type { CloudFusionDesignSummary } from '../cloud/plans';
import type { LibraryDesignEntry } from './bridge';
import { CURRENT_DUMP_VERSION, isDumpOutdated } from './fusionLibraryStorage';

export type LibraryImportAction = 'none' | 'export' | 'download' | 'upload' | 'update';

export interface LibraryImportAssessment {
  /** Every expected piece is present and verified. */
  complete: boolean;
  /** Import/export/sync started but something required is missing or truncated. */
  incomplete: boolean;
  reasons: string[];
  action: LibraryImportAction;
  /** Short button label: Resume / Retry / Update / ''. */
  actionLabel: string;
}

const GEOMETRY_FILES = new Set([
  'model.step',
  'model.f3d',
  'model.stl',
  'model.igs',
  'model.sat',
  'model.smt',
  'preview.gmesh',
]);

function localFileMap(entry: LibraryDesignEntry): Record<string, { size: number }> {
  return entry.files ?? {};
}

function hasLocalPayload(entry: LibraryDesignEntry): boolean {
  const files = localFileMap(entry);
  return Object.keys(files).some((name) => name !== 'meta.json' && (files[name]?.size ?? 0) > 0);
}

function pickActionLabel(action: LibraryImportAction, reasons: string[]): string {
  if (action === 'none') return '';
  if (action === 'update') return 'Update';
  if (action === 'download') {
    return reasons.some((r) => /interrupted|truncated|partial|size|missing downloaded/i.test(r))
      ? 'Resume'
      : 'Download';
  }
  if (action === 'upload') return 'Resume Upload';
  if (action === 'export') {
    // Prefer Retry when Fusion/export reported a hard failure; Resume for partial body exports.
    return reasons.some((r) => /missing bodies/i.test(r)) ? 'Resume' : 'Retry';
  }
  return 'Retry';
}

/**
 * Compare local file records against the cloud vault inventory.
 * Returns missing/mismatched filenames (empty when local matches cloud).
 */
export function diffLocalAgainstCloud(
  entry: LibraryDesignEntry,
  cloud: CloudFusionDesignSummary,
): { missing: string[]; mismatched: string[] } {
  const local = localFileMap(entry);
  const missing: string[] = [];
  const mismatched: string[] = [];
  for (const cf of cloud.files ?? []) {
    const rec = local[cf.filename];
    if (!rec || rec.size <= 0) {
      missing.push(cf.filename);
      continue;
    }
    if (cf.sizeBytes > 0 && rec.size !== cf.sizeBytes) {
      mismatched.push(cf.filename);
    }
  }
  return { missing, mismatched };
}

/**
 * True when local OPFS/disk cache contains every cloud file at the expected size.
 * Used to decide whether the green "Synced" badge is honest.
 */
export function isLocalCloudCacheComplete(
  entry: LibraryDesignEntry | null | undefined,
  cloud: CloudFusionDesignSummary | null | undefined,
): boolean {
  if (!entry || !cloud || !(cloud.files?.length > 0)) return false;
  if (!hasLocalPayload(entry) && !entry.hasStep && !entry.hasPreviewMesh) return false;
  const { missing, mismatched } = diffLocalAgainstCloud(entry, cloud);
  return missing.length === 0 && mismatched.length === 0;
}

/**
 * Assess whether a library entry should be treated as fully imported.
 */
export function assessLibraryImport(
  entry: LibraryDesignEntry,
  cloud?: CloudFusionDesignSummary | null,
): LibraryImportAssessment {
  const reasons: string[] = [];
  let action: LibraryImportAction = 'none';
  const files = localFileMap(entry);
  const fileNames = Object.keys(files);
  const started =
    Boolean(entry.hasStep) ||
    Boolean(entry.hasPreviewMesh) ||
    Boolean(entry.hasManifest) ||
    Boolean(entry.hasDump) ||
    Boolean(entry.exportedAt) ||
    hasLocalPayload(entry) ||
    Boolean(cloud && (cloud.files?.length ?? 0) > 0);

  if (!started) {
    return {
      complete: false,
      incomplete: false,
      reasons: [],
      action: 'none',
      actionLabel: '',
    };
  }

  if (entry.lastError) {
    reasons.push(entry.lastError);
    action = 'export';
  }

  for (const name of fileNames) {
    const size = files[name]?.size ?? 0;
    if (size <= 0 && (GEOMETRY_FILES.has(name) || name === 'manifest.json' || name === 'dump.json')) {
      reasons.push(`${name} is empty (interrupted or failed transfer)`);
      if (action === 'none') action = cloud ? 'download' : 'export';
    }
  }

  // Index claims timeline/dump artifacts that are not on disk.
  if (entry.manifestAt && !entry.hasManifest && !files['manifest.json']) {
    reasons.push('manifest.json missing after timeline walk');
    if (action === 'none') action = 'export';
  }
  if (entry.dumpAt && !entry.hasDump && !files['dump.json']) {
    reasons.push('dump.json missing after parametric dump');
    if (action === 'none') action = 'export';
  }

  // Exported STEP that intentionally omitted hidden / unexported bodies.
  if (
    entry.hasStep &&
    (entry.bodyCount ?? 0) > 0 &&
    entry.allBodiesExported === false
  ) {
    reasons.push(
      `STEP is missing bodies (${entry.bodyCount} body${entry.bodyCount === 1 ? '' : 'ies'} expected)`,
    );
    if (action === 'none') action = 'export';
  }

  // Geometry was expected (bodies or export timestamp) but nothing landed.
  if (
    !entry.hasStep &&
    !entry.hasPreviewMesh &&
    !files['model.f3d'] &&
    !files['model.stl'] &&
    ((entry.bodyCount ?? 0) > 0 || Boolean(entry.exportedAt)) &&
    hasLocalPayload(entry)
  ) {
    reasons.push('Geometry files missing (partial import)');
    if (action === 'none') action = 'export';
  }

  const dumpOutdated = isDumpOutdated(entry);
  if (dumpOutdated) {
    reasons.push(`Export format updated (v${CURRENT_DUMP_VERSION}) — re-export needed`);
    if (action === 'none') action = 'update';
  } else if (entry.needsUpdate) {
    reasons.push(
      entry.version
        ? `Updated in Fusion (v${entry.version}) — re-export needed`
        : 'Updated in Fusion — re-export needed',
    );
    if (action === 'none') action = 'update';
  }

  if (cloud && (cloud.files?.length ?? 0) > 0) {
    const { missing, mismatched } = diffLocalAgainstCloud(entry, cloud);
    const localStarted = hasLocalPayload(entry) || entry.hasStep || entry.hasPreviewMesh;

    if (localStarted) {
      if (missing.length > 0) {
        reasons.push(
          missing.length === 1
            ? `Missing downloaded file: ${missing[0]}`
            : `Missing ${missing.length} downloaded files (${missing.slice(0, 3).join(', ')}${
                missing.length > 3 ? '…' : ''
              })`,
        );
        action = 'download';
      }
      if (mismatched.length > 0) {
        reasons.push(
          mismatched.length === 1
            ? `${mismatched[0]} size does not match cloud (truncated download)`
            : `${mismatched.length} files truncated vs cloud`,
        );
        action = 'download';
      }
    }

    // Local has syncable files the vault is still missing (interrupted upload).
    if (localStarted && action !== 'download') {
      const cloudNames = new Set((cloud.files ?? []).map((f) => f.filename));
      const unsyncedLocal = fileNames.filter(
        (name) =>
          name !== 'meta.json' &&
          (files[name]?.size ?? 0) > 0 &&
          !cloudNames.has(name as never) &&
          (GEOMETRY_FILES.has(name) ||
            name === 'manifest.json' ||
            name === 'dump.json' ||
            name === 'thumb.png' ||
            name === 'preview.gmesh'),
      );
      // Only flag incomplete upload when cloud already has *some* of this design
      // (a brand-new not-yet-uploaded design is "unsynced", not a partial transfer).
      if (unsyncedLocal.length > 0 && (cloud.files?.length ?? 0) > 0) {
        const cloudHasGeometry = (cloud.files ?? []).some((f) => GEOMETRY_FILES.has(f.filename));
        if (cloudHasGeometry || (cloud.files ?? []).some((f) => f.filename === 'meta.json')) {
          // If cloud is missing a major local geometry file that local has, resume upload.
          const localGeometry = unsyncedLocal.filter((n) => GEOMETRY_FILES.has(n));
          if (localGeometry.length > 0) {
            reasons.push(
              `Cloud vault missing ${localGeometry.join(', ')} (interrupted upload)`,
            );
            if (action === 'none') action = 'upload';
          }
        }
      }
    }
  }

  // Deduplicate reasons while preserving order.
  const uniqueReasons = Array.from(new Set(reasons));
  const incomplete = uniqueReasons.length > 0;
  const complete = started && !incomplete;

  return {
    complete,
    incomplete,
    reasons: uniqueReasons,
    action: incomplete ? action : 'none',
    actionLabel: incomplete ? pickActionLabel(action, uniqueReasons) : '',
  };
}

/**
 * Verify a freshly downloaded buffer against the cloud inventory entry.
 */
export function verifyDownloadedCloudFile(
  filename: string,
  bytes: Uint8Array,
  expected: { sizeBytes: number; contentHash?: string },
  actualHash?: string,
): { ok: true } | { ok: false; reason: string } {
  if (expected.sizeBytes > 0 && bytes.byteLength !== expected.sizeBytes) {
    return {
      ok: false,
      reason: `${filename} download incomplete (${bytes.byteLength} of ${expected.sizeBytes} bytes)`,
    };
  }
  if (expected.contentHash && actualHash && actualHash !== expected.contentHash) {
    return {
      ok: false,
      reason: `${filename} download hash mismatch (corrupted or truncated transfer)`,
    };
  }
  if (bytes.byteLength <= 0 && expected.sizeBytes > 0) {
    return { ok: false, reason: `${filename} download returned empty file` };
  }
  return { ok: true };
}
