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

export function saveWalkResult(
  key: string,
  record: LibraryWalkRecord,
): Record<string, LibraryWalkRecord> {
  const next = { ...loadWalkResults(), [key]: record };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors.
    }
    try {
      window.dispatchEvent(new CustomEvent('kerno:walk-result-updated', { detail: { key, record } }));
    } catch {
      // Ignore non-DOM environments.
    }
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
