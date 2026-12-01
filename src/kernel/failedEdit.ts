/**
 * Which features a command actually changed, and whether those features failed.
 * Sketches are left out: a sketch click must not wait on the kernel.
 * A later feature that breaks does not fail the edit that was just made.
 */
import type { DocumentModel, FeatureNode } from '../core/document/types';

export interface FailedEditWatch {
  ids: string[];
  undoCount: number;
}

const watches: FailedEditWatch[] = [];

let afterUserEdit: (() => void) | null = null;

export function featureRecipe(feature: FeatureNode): string {
  return JSON.stringify({
    id: feature.id,
    type: feature.type,
    typeVersion: feature.typeVersion,
    params: feature.params,
    refs: feature.refs,
    suppressed: feature.suppressed,
    visible: feature.visible ?? true,
  });
}

export function kernelTouchedIds(before: DocumentModel, after: DocumentModel): string[] {
  const prior = new Map(before.features.map((feature) => [feature.id, featureRecipe(feature)]));
  const ids: string[] = [];
  for (const feature of after.features) {
    if (feature.type === 'sketch') continue;
    const previous = prior.get(feature.id);
    if (previous === undefined || previous !== featureRecipe(feature)) ids.push(feature.id);
  }
  return ids;
}

export function failureMessage(
  features: readonly { id: string; status?: string; statusMessage?: string }[],
  changedIds: readonly string[],
): string | null {
  if (changedIds.length === 0) return null;
  const watched = new Set(changedIds);
  const messages: string[] = [];
  for (const feature of features) {
    if (!watched.has(feature.id) || feature.status !== 'error') continue;
    messages.push(feature.statusMessage || 'The edit failed.');
  }
  return messages.length > 0 ? messages.join(' ') : null;
}

export function armFailedEditWatch(watch: FailedEditWatch): void {
  if (watch.ids.length === 0) return;
  watches.push(watch);
}

export function watchForUndoCount(undoCount: number): FailedEditWatch | null {
  for (let i = watches.length - 1; i >= 0; i -= 1) {
    if (watches[i].undoCount === undoCount) return watches[i];
  }
  return null;
}

export function dropWatch(watch: FailedEditWatch): void {
  const index = watches.indexOf(watch);
  if (index >= 0) watches.splice(index, 1);
}

export function clearFailedEditWatches(): void {
  watches.length = 0;
}

/**
 * Consume the watch for this undo depth.
 * A message means that step failed and should be undone.
 * Null means there is nothing to undo: no watch, a healthy edit, or a failure on some other feature.
 */
export function takeFailedCommit(
  undoCount: number,
  reports: readonly { id: string; status?: string; statusMessage?: string }[],
  workerError?: string,
): string | null {
  const watch = watchForUndoCount(undoCount);
  if (!watch) return null;
  const message = workerError || failureMessage(reports, watch.ids);
  dropWatch(watch);
  return message;
}

export function setAfterUserEdit(fn: (() => void) | null): void {
  afterUserEdit = fn;
}

export function noteUserEdit(): void {
  afterUserEdit?.();
}
