import type { PluginPointPairValue, PluginVisibleWhen } from './types';

function isFilledValue(v: unknown): boolean {
  if (v === null || v === undefined || v === '' || v === false) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object' && 'start' in (v as Record<string, unknown>) && 'end' in (v as Record<string, unknown>)) {
    const pp = v as PluginPointPairValue;
    return Boolean(pp.start && pp.end);
  }
  return true;
}

function numericValue(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return Number.parseFloat(v.replace(/mm$/i, '').trim());
  return Number.NaN;
}

/** Evaluates a declarative `PluginVisibleWhen` / `disabledWhen` condition against raw plugin values. */
export function matchesPluginCondition(
  cond: PluginVisibleWhen | undefined,
  values: Record<string, unknown>,
): boolean {
  if (!cond) return true;
  let result = true;
  if (cond.any && cond.any.length > 0) {
    result = cond.any.some((sub) => matchesPluginCondition(sub, values));
  } else if (cond.all && cond.all.length > 0) {
    result = cond.all.every((sub) => matchesPluginCondition(sub, values));
  } else if (cond.inputId) {
    const v = values[cond.inputId];
    if (cond.equals !== undefined) {
      result = v === cond.equals;
    } else if (cond.notEquals !== undefined) {
      result = v !== cond.notEquals;
    } else if (cond.filled !== undefined) {
      const filled = isFilledValue(v);
      result = cond.filled ? filled : !filled;
    } else if (cond.planarFace !== undefined) {
      const isPlanar = Boolean(
        v && typeof v === 'object' && (v as { isPlanarFace?: boolean }).isPlanarFace === true,
      );
      result = cond.planarFace ? isPlanar : !isPlanar;
    } else if (cond.nonZero !== undefined) {
      const n = numericValue(v);
      const nz = Number.isFinite(n) && Math.abs(n) > 1e-6;
      result = cond.nonZero ? nz : !nz;
    } else if (cond.gt !== undefined) {
      const n = numericValue(v);
      result = Number.isFinite(n) && n > cond.gt;
    } else if (cond.truthy !== undefined) {
      const truthy = isFilledValue(v);
      result = cond.truthy ? truthy : !truthy;
    }
  }
  return cond.not ? !result : result;
}
