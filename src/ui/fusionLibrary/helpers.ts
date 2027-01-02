import type { CloudFusionDesignSummary } from '../../cloud/plans';
import type { LibraryDesignEntry } from '../../fusion/bridge';
import { isDumpOutdated } from '../../fusion/fusionLibraryStorage';
import { assessLibraryImport, isLocalCloudCacheComplete } from '../../fusion/libraryImportStatus';
import type { LibraryWalkRecord } from '../../fusion/walkResultsStore';

export type V2FilterKey =
  | 'all'
  | 'needs-backup'
  | 'backed-up'
  | 'needs-dump'
  | 'has-dump'
  | 'failed'
  | 'open'
  | 'cloud';

export type V2SortKey =
  | 'updated'
  | 'created'
  | 'name'
  | 'body-count'
  | 'total-size'
  | 'project';

export interface DesignStatusSummary {
  hasStep: boolean;
  hasF3d: boolean;
  hasStl: boolean;
  hasBackup: boolean;
  /** True when every required backup file (STEP/STL + F3D unless skipped by Fusion) landed cleanly with no errors. */
  backupComplete: boolean;
  /** True when a backup started or errored but is missing STEP, F3D, or failed verification (auto-healed on resume). */
  partialBackup: boolean;
  /** True when this design should be included in "Back Up / Heal Missing". */
  needsBackup: boolean;
  /** True when the user explicitly chose to skip this design from batch backups. */
  skippedBackup: boolean;
  hasDump: boolean;
  dumpOutdated: boolean;
  hasCloud: boolean;
  cloudOnly: boolean;
  needsUpdate: boolean;
  incomplete: boolean;
  incompleteReasons: string[];
  incompleteActionLabel: string | null;
  walkStatus: 'clean' | 'warnings' | 'errors' | null;
  hasError: boolean;
  errorMessage: string | null;
  /** High-level archive completeness tier. */
  tier: 'full' | 'backup-only' | 'missing';
}

const F3D_SKIPPED_WARNING_RE =
  /F3D backup unavailable|Skipped automatic F3D backup|mesh-only|0 solid\/surface B-Rep|Skipped automatic STEP/i;
const MESH_ONLY_WARNING_RE = /mesh-only|0 solid\/surface B-Rep|Skipped automatic STEP/i;

export function getDesignStatus(
  entry: LibraryDesignEntry,
  cloudDesign?: CloudFusionDesignSummary,
  walkRecord?: LibraryWalkRecord,
  skippedKeys?: ReadonlySet<string>,
): DesignStatusSummary {
  const files = entry.files ?? {};
  const warnings = entry.warnings ?? [];
  const hasStep = Boolean((entry.hasStep || files['model.step']) && (files['model.step']?.size ?? 1) > 0);
  const hasF3d = Boolean(files['model.f3d'] && files['model.f3d'].size > 0);
  const hasStl = Boolean(files['model.stl'] && files['model.stl'].size > 0);
  const hasDump = Boolean(
    (entry.hasDump || entry.hasManifest || files['dump.json'] || files['manifest.json']) &&
      ((files['dump.json']?.size ?? 1) > 0 || (files['manifest.json']?.size ?? 1) > 0),
  );
  const dumpOutdated = Boolean(hasDump && isDumpOutdated(entry));
  const hasBackup = hasStep || hasF3d || hasStl;
  const hasCloud = Boolean(cloudDesign);
  const cloudOnly = hasCloud && !hasBackup && !hasDump && !isLocalCloudCacheComplete(entry, cloudDesign);
  const needsUpdate = Boolean(entry.needsUpdate);
  const assessment = assessLibraryImport(entry, cloudDesign);
  const walkStatus = walkRecord?.status ?? null;
  const hasError = Boolean(entry.lastError);
  const errorMessage = entry.lastError ?? null;
  const skippedBackup = Boolean(skippedKeys?.has(entry.key));

  const f3dSkippedByFusion = warnings.some((w) => F3D_SKIPPED_WARNING_RE.test(w));
  const isMeshOnly = warnings.some((w) => MESH_ONLY_WARNING_RE.test(w));
  const hasRequiredGeometry = hasStep || (isMeshOnly && hasStl);
  const hasRequiredF3d = hasF3d || f3dSkippedByFusion;
  // Note: ignore dumpOutdated inside assessment.incomplete when checking Stage-1 STEP+F3D backup completeness.
  const backupBlockingIncomplete =
    assessment.incomplete &&
    assessment.reasons.some((r) => !/Export format updated/i.test(r));

  const backupComplete =
    hasRequiredGeometry &&
    hasRequiredF3d &&
    !needsUpdate &&
    !hasError &&
    !backupBlockingIncomplete;

  const partialBackup =
    !backupComplete &&
    !hasError &&
    (hasBackup || backupBlockingIncomplete);

  // Failed/crashed and manually skipped designs stay out of automatic batch backups so one
  // broken Fusion cloud file can never stall a 500-design backup run.
  const needsBackup = !backupComplete && !hasError && !skippedBackup;

  let tier: DesignStatusSummary['tier'] = 'missing';
  if (backupComplete && hasDump && !dumpOutdated) {
    tier = 'full';
  } else if (hasBackup || hasDump) {
    tier = 'backup-only';
  }

  return {
    hasStep,
    hasF3d,
    hasStl,
    hasBackup,
    backupComplete,
    partialBackup,
    needsBackup,
    skippedBackup,
    hasDump,
    dumpOutdated,
    hasCloud,
    cloudOnly,
    needsUpdate,
    incomplete: assessment.incomplete,
    incompleteReasons: assessment.reasons,
    incompleteActionLabel: assessment.actionLabel ?? null,
    walkStatus,
    hasError,
    errorMessage,
    tier,
  };
}

export interface LibrarySummaryCounts {
  total: number;
  backedUp: number;
  partialBackups: number;
  failedCount: number;
  skippedCount: number;
  withF3d: number;
  withDump: number;
  needsBackup: number;
  needsDump: number;
  openCount: number;
  cloudCount: number;
}

export function computeLibraryCounts(
  entries: readonly LibraryDesignEntry[],
  cloudDesigns: Record<string, CloudFusionDesignSummary>,
  skippedKeys?: ReadonlySet<string>,
): LibrarySummaryCounts {
  let backedUp = 0;
  let partialBackups = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let withF3d = 0;
  let withDump = 0;
  let needsBackup = 0;
  let needsDump = 0;
  let openCount = 0;
  let cloudCount = 0;

  for (const entry of entries) {
    const st = getDesignStatus(entry, cloudDesigns[entry.key], undefined, skippedKeys);
    if (st.backupComplete) backedUp += 1;
    if (st.partialBackup) partialBackups += 1;
    if (st.hasError) failedCount += 1;
    if (st.skippedBackup) skippedCount += 1;
    if (st.hasF3d) withF3d += 1;
    if (st.hasDump && !st.dumpOutdated) withDump += 1;
    if (st.needsBackup) needsBackup += 1;
    if ((!st.hasDump || st.dumpOutdated) && !st.hasError && !st.skippedBackup) needsDump += 1;
    if (entry.isOpen) openCount += 1;
    if (st.hasCloud) cloudCount += 1;
  }

  return {
    total: entries.length,
    backedUp,
    partialBackups,
    failedCount,
    skippedCount,
    withF3d,
    withDump,
    needsBackup,
    needsDump,
    openCount,
    cloudCount,
  };
}

export function filterAndSortV2Designs(
  entries: readonly LibraryDesignEntry[],
  opts: {
    search: string;
    filter: V2FilterKey;
    projectFilter: string;
    sortBy: V2SortKey;
    sortDir: 'asc' | 'desc';
    cloudDesigns: Record<string, CloudFusionDesignSummary>;
    skippedKeys?: ReadonlySet<string>;
  },
): LibraryDesignEntry[] {
  const q = opts.search.trim().toLowerCase();
  const dir = opts.sortDir === 'asc' ? 1 : -1;

  const filtered = entries.filter((entry) => {
    if (opts.projectFilter !== 'all' && (entry.project || '') !== opts.projectFilter) {
      return false;
    }
    const st = getDesignStatus(entry, opts.cloudDesigns[entry.key], undefined, opts.skippedKeys);
    switch (opts.filter) {
      case 'needs-backup':
        if (!st.needsBackup) return false;
        break;
      case 'backed-up':
        if (!st.backupComplete) return false;
        break;
      case 'needs-dump':
        if ((st.hasDump && !st.dumpOutdated) || st.hasError || st.skippedBackup) return false;
        break;
      case 'has-dump':
        if (!st.hasDump) return false;
        break;
      case 'failed':
        if (!st.hasError && !st.skippedBackup) return false;
        break;
      case 'open':
        if (!entry.isOpen) return false;
        break;
      case 'cloud':
        if (!st.hasCloud) return false;
        break;
      case 'all':
      default:
        break;
    }
    if (!q) return true;
    const hay = `${entry.name} ${entry.project ?? ''} ${entry.folderPath ?? entry.folder ?? ''} ${entry.designId}`.toLowerCase();
    return hay.includes(q);
  });

  filtered.sort((a, b) => {
    let cmp = 0;
    switch (opts.sortBy) {
      case 'name':
        cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        break;
      case 'created': {
        const ca = a.created || '';
        const cb = b.created || '';
        if (!ca && !cb) cmp = 0;
        else if (!ca) return 1;
        else if (!cb) return -1;
        else cmp = ca.localeCompare(cb);
        break;
      }
      case 'updated': {
        const ua = a.updated || a.exportedAt || '';
        const ub = b.updated || b.exportedAt || '';
        if (!ua && !ub) cmp = 0;
        else if (!ua) return 1;
        else if (!ub) return -1;
        else cmp = ua.localeCompare(ub);
        break;
      }
      case 'body-count':
        cmp = (a.bodyCount || 0) - (b.bodyCount || 0);
        break;
      case 'total-size':
        cmp = (a.totalBytes || 0) - (b.totalBytes || 0);
        break;
      case 'project':
        cmp = `${a.project || ''}/${a.name}`.localeCompare(
          `${b.project || ''}/${b.name}`,
          undefined,
          { sensitivity: 'base' },
        );
        break;
    }
    if (cmp === 0) cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    return cmp * dir;
  });

  return filtered;
}

export function formatShortDate(raw?: string | null): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw.slice(0, 10);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
