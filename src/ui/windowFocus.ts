/**
 * One focus stack for floating surfaces: tool windows, panels, and the top toolbars.
 * The surface the user last touched or tabbed into is drawn in front of the others, so
 * clicking a toolbar brings its dropdown in front of an open window, and clicking a
 * window brings that window forward instead of leaving one panel permanently on top.
 *
 * Modals (Settings, Print, Library) keep their own fixed, higher z-index.
 */
import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react';

/** Where the shared floating-surface band starts. Modals live above this. */
export const Z_SURFACE_BASE = 160;
/** Menus and the command palette sit above the whole surface band. */
export const Z_MENU = 500;

export interface SurfaceRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SurfaceOverlapRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const MIN_OVERLAP_PX = 2;
const EMPTY_OVERLAPS: readonly SurfaceOverlapRect[] = [];

let sequence = 0;
let version = 0;
const ranks = new Map<string, number>();
const rects = new Map<string, SurfaceRect>();
const bases = new Map<string, number>();
const overlapCache = new Map<string, { version: number; value: readonly SurfaceOverlapRect[] }>();
const listeners = new Set<() => void>();

function notify(): void {
  version += 1;
  overlapCache.clear();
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
  const removedRank = ranks.delete(id);
  const removedRect = rects.delete(id);
  bases.delete(id);
  if (!removedRank && !removedRect) return;
  notify();
}

/**
 * Record the current viewport bounding box of a floating surface so windows
 * drawn in front of it know when they overlap another window (vs empty 3D canvas).
 */
export function setSurfaceRect(
  id: string,
  rect: SurfaceRect | null,
  base = Z_SURFACE_BASE,
): void {
  if (!rect || rect.right - rect.left < 1 || rect.bottom - rect.top < 1) {
    const removed = rects.delete(id);
    bases.delete(id);
    if (removed) notify();
    return;
  }
  const next: SurfaceRect = {
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    right: Math.round(rect.right),
    bottom: Math.round(rect.bottom),
  };
  const prev = rects.get(id);
  const prevBase = bases.get(id);
  if (
    prev &&
    prevBase === base &&
    prev.left === next.left &&
    prev.top === next.top &&
    prev.right === next.right &&
    prev.bottom === next.bottom
  ) {
    return;
  }
  rects.set(id, next);
  bases.set(id, base);
  notify();
}

/**
 * Local-space rectangles (relative to `id`'s top-left corner) where `id` overlaps
 * any registered surface with a lower z-index. Used to paint an opaque backdrop
 * strictly behind the overlapping section while keeping the rest of the window transparent.
 */
export function surfaceOverlapRects(
  id: string,
  base = Z_SURFACE_BASE,
): readonly SurfaceOverlapRect[] {
  const cacheKey = `${id}@${base}`;
  const cached = overlapCache.get(cacheKey);
  if (cached && cached.version === version) return cached.value;

  const mine = rects.get(id);
  if (!mine) {
    overlapCache.set(cacheKey, { version, value: EMPTY_OVERLAPS });
    return EMPTY_OVERLAPS;
  }
  const myZ = surfaceZIndex(id, base);
  let out: SurfaceOverlapRect[] | null = null;
  for (const [otherId, other] of rects.entries()) {
    if (otherId === id) continue;
    const otherZ = surfaceZIndex(otherId, bases.get(otherId) ?? Z_SURFACE_BASE);
    if (otherZ >= myZ) continue;
    const ix0 = Math.max(mine.left, other.left);
    const iy0 = Math.max(mine.top, other.top);
    const ix1 = Math.min(mine.right, other.right);
    const iy1 = Math.min(mine.bottom, other.bottom);
    const width = ix1 - ix0;
    const height = iy1 - iy0;
    if (width >= MIN_OVERLAP_PX && height >= MIN_OVERLAP_PX) {
      if (!out) out = [];
      out.push({
        left: ix0 - mine.left,
        top: iy0 - mine.top,
        width,
        height,
      });
    }
  }
  const value = out ?? EMPTY_OVERLAPS;
  overlapCache.set(cacheKey, { version, value });
  return value;
}

/** True when `id` overlaps at least one other registered surface with a lower z-index. */
export function surfaceOverlapsLower(id: string, base = Z_SURFACE_BASE): boolean {
  return surfaceOverlapRects(id, base).length > 0;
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

export function useSurfaceOverlapRects(
  id: string,
  base = Z_SURFACE_BASE,
): readonly SurfaceOverlapRect[] {
  return useSyncExternalStore(
    subscribe,
    () => surfaceOverlapRects(id, base),
    () => EMPTY_OVERLAPS,
  );
}

export function useSurfaceOverlapsLower(id: string, base = Z_SURFACE_BASE): boolean {
  return useSurfaceOverlapRects(id, base).length > 0;
}

/** Keep a floating surface's viewport rect registered for overlap detection. */
export function useRegisterSurfaceRect(
  id: string,
  ref: RefObject<HTMLElement | null>,
  active = true,
  base = Z_SURFACE_BASE,
): void {
  useLayoutEffect(() => {
    if (!active) {
      setSurfaceRect(id, null, base);
      return;
    }
    const el = ref.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      setSurfaceRect(id, { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, base);
    };
    sync();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    ro?.observe(el);
    window.addEventListener('resize', sync);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', sync);
      setSurfaceRect(id, null, base);
    };
  }, [id, ref, active, base]);
}
