/**
 * One focus stack for floating surfaces: tool windows, panels, and the top toolbars.
 * The surface the user last touched or tabbed into is drawn in front of the others, so
 * clicking a toolbar brings its dropdown in front of an open window, and clicking a
 * window brings that window forward instead of leaving one panel permanently on top.
 *
 * Modals (Settings, Print, Library) keep their own fixed, higher z-index.
 */
import { useSyncExternalStore } from 'react';

/** Where the shared floating-surface band starts. Modals live above this. */
export const Z_SURFACE_BASE = 160;
/** Menus and the command palette sit above the whole surface band. */
export const Z_MENU = 500;

let sequence = 0;
const ranks = new Map<string, number>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Move a surface to the top of the focus stack. */
export function raiseSurface(id: string): void {
  if (ranks.get(id) === sequence) return;
  ranks.set(id, ++sequence);
  notify();
}

/**
 * Ensure `id` sits above `targetId` in the focus stack without overtaking any
 * higher surfaces (such as an active tool window sitting above both).
 */
export function raiseSurfaceAbove(id: string, targetId: string): void {
  const mine = ranks.get(id);
  const target = ranks.get(targetId);
  if (mine === undefined || target === undefined) return;
  if (mine > target) return;
  for (const [key, val] of ranks.entries()) {
    if (val > target) ranks.set(key, val + 1);
  }
  sequence += 1;
  ranks.set(id, target + 1);
  notify();
}

/** Remove a surface that has unmounted or been hidden. */
export function releaseSurface(id: string): void {
  if (!ranks.delete(id)) return;
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** How many live surfaces were raised before this one. */
function rankOf(id: string): number {
  const mine = ranks.get(id);
  if (mine === undefined) return 0;
  let rank = 0;
  for (const value of ranks.values()) {
    if (value < mine) rank += 1;
  }
  return rank;
}

/**
 * z-index for a surface, in the shared band. The current focus stack decides the order;
 * the caller only chooses the band (windows use Z_SURFACE_BASE).
 */
export function surfaceZIndex(id: string, base = Z_SURFACE_BASE): number {
  return base + Math.min(rankOf(id), Z_MENU - Z_SURFACE_BASE - 1);
}

export function useSurfaceZIndex(id: string, base = Z_SURFACE_BASE): number {
  return useSyncExternalStore(
    subscribe,
    () => surfaceZIndex(id, base),
    () => base,
  );
}
