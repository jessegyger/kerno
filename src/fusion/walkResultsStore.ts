import type { ImportStep } from './importSession';

export type WalkResultStatus = 'clean' | 'warnings' | 'errors';

export interface LibraryWalkRecord {
  status: WalkResultStatus;
  applied: number;
  total: number;
  warnings: number;
  unsupported: number;
  errors: number;
  minMatchPct?: number;
  finalMatchPct?: number;
  /** 1-based UI step number of the first error, if any. */
  errorStep?: number;
  errorMessage?: string;
  walkedAt: string;
}

const STORAGE_KEY = 'kerno:fusion-walk-results';
const SHARED_RESULTS_URL = '/__kerno_fusion_lib/walk-results';
const HAS_DEV_FUSION_MIDDLEWARE = Boolean(import.meta.env?.DEV);

function writeLocalWalkResults(next: Record<string, LibraryWalkRecord>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota errors.
  }
}

function notifyWalkResultsUpdated(detail?: { key?: string; record?: LibraryWalkRecord }): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('kerno:walk-result-updated', { detail: detail ?? {} }));
  } catch {
    // Ignore non-DOM environments.
  }
}

function mergeWalkMaps(
  a: Record<string, LibraryWalkRecord>,
  b: Record<string, LibraryWalkRecord>,
): Record<string, LibraryWalkRecord> {
  const out: Record<string, LibraryWalkRecord> = { ...a };
  for (const [k, rec] of Object.entries(b)) {
    if (!rec || typeof rec !== 'object') continue;
    const prev = out[k];
    if (!prev || !prev.walkedAt || (rec.walkedAt && rec.walkedAt >= prev.walkedAt)) {
      out[k] = rec;
    }
  }
  return out;
}

export function loadWalkResults(): Record<string, LibraryWalkRecord> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, LibraryWalkRecord>;
  } catch {
    return {};
  }
}

/**
 * Sync walk results with the shared library server (`<libraryDir>/walk-results.json`)
 * so every device connected to the library sees the same test results.
 */
export async function syncWalkResultsFromLibrary(): Promise<Record<string, LibraryWalkRecord>> {
  const local = loadWalkResults();
  if (!HAS_DEV_FUSION_MIDDLEWARE || typeof fetch !== 'function') return local;
  try {
    const resp = await fetch(SHARED_RESULTS_URL, { cache: 'no-store' });
    if (!resp.ok) return local;
    const data = (await resp.json()) as { ok?: boolean; results?: Record<string, LibraryWalkRecord> };
    const remote =
      data && data.results && typeof data.results === 'object' && !Array.isArray(data.results)
        ? data.results
        : {};
    const merged = mergeWalkMaps(local, remote);
    // Push any local-only or newer local records up to the shared file once.
    const needsPush = Object.entries(local).some(([k, rec]) => {
      const r = remote[k];
      return !r || (rec.walkedAt && (!r.walkedAt || rec.walkedAt > r.walkedAt));
    });
    if (needsPush) {
      void fetch(SHARED_RESULTS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ results: merged }),
      }).catch(() => {});
    }
    writeLocalWalkResults(merged);
    notifyWalkResultsUpdated();
    return merged;
  } catch {
    return local;
  }
}

export function saveWalkResult(
  key: string,
  record: LibraryWalkRecord,
): Record<string, LibraryWalkRecord> {
  const next = { ...loadWalkResults(), [key]: record };
  writeLocalWalkResults(next);
  notifyWalkResultsUpdated({ key, record });
  if (HAS_DEV_FUSION_MIDDLEWARE && typeof fetch === 'function') {
    void fetch(SHARED_RESULTS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, record }),
    }).catch(() => {});
  }
  return next;
}

export function clearWalkResult(key: string): Record<string, LibraryWalkRecord> {
  const next = { ...loadWalkResults() };
  delete next[key];
  writeLocalWalkResults(next);
  notifyWalkResultsUpdated({ key });
  if (HAS_DEV_FUSION_MIDDLEWARE && typeof fetch === 'function') {
    void fetch(SHARED_RESULTS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteKey: key }),
    }).catch(() => {});
  }
  return next;
}

export function summarizeWalkSteps(
  steps: readonly ImportStep[],
  cursor: number,
): LibraryWalkRecord | null {
  if (steps.length === 0) return null;
  let applied = 0;
  let warnings = 0;
  let unsupported = 0;
  let errors = 0;
  let errorStep: number | undefined;
  let errorMessage: string | undefined;
  let minMatchPct: number | undefined;
  let finalMatchPct: number | undefined;

  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i]!;
    if (s.status === 'applied') applied += 1;
    else if (s.status === 'warning') {
      applied += 1;
      warnings += 1;
    } else if (s.status === 'unsupported' || s.status === 'skipped') {
      unsupported += 1;
    } else if (s.status === 'error') {
      errors += 1;
      if (errorStep === undefined) {
        errorStep = i + 1;
        errorMessage = s.message;
      }
    }
    if (typeof s.matchPct === 'number' && Number.isFinite(s.matchPct)) {
      minMatchPct = minMatchPct === undefined ? s.matchPct : Math.min(minMatchPct, s.matchPct);
      finalMatchPct = s.matchPct;
    }
  }

  const finished = cursor >= steps.length;
  if (!finished && errors === 0) return null;

  const status: WalkResultStatus =
    errors > 0 ? 'errors' : warnings > 0 || unsupported > 0 ? 'warnings' : 'clean';

  return {
    status,
    applied,
    total: steps.length,
    warnings,
    unsupported,
    errors,
    ...(minMatchPct !== undefined ? { minMatchPct } : {}),
    ...(finalMatchPct !== undefined ? { finalMatchPct } : {}),
    ...(errorStep !== undefined ? { errorStep } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    walkedAt: new Date().toISOString(),
  };
}
