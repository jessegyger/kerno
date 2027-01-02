/**
 * Persistent layout snapshot for the Fusion 360 Ribbon (position, docked/locked state,
 * custom pinned tools per group, inline item order, top-bar dropdown order & free-move positions).
 * Included in WorkspaceProfilePayload for JSON export/import, opt-in Cloud Layout sync,
 * ZIP library backups, and linked local disk folders.
 */

export type RibbonTab = 'solid' | 'sketch';

export interface RibbonPos {
  dock: 'top' | 'bottom' | 'float';
  x: number;
  y: number;
  centered: boolean;
  /** Optional user-resized width in pixels; null auto-fits content. */
  width: number | null;
  /** Fixed full-width top ribbon spanning edge-to-edge under the design bar. */
  dockedTop?: boolean;
  /** When true, prevents moving, resizing, reordering, pinning/unpinning, docking, or resetting the ribbon. */
  locked?: boolean;
}

export type InlineRibbonItem =
  | { kind: 'dropdown'; groupId: string }
  | { kind: 'tool'; toolId: string; groupId: string };

export interface FusionRibbonLayoutSnapshot {
  pos?: RibbonPos;
  pinned?: Record<string, string[]>;
  inlineOrder?: Partial<Record<RibbonTab, InlineRibbonItem[]>>;
  topbarOrder?: Partial<Record<RibbonTab, string[]>>;
  topbarPos?: Record<string, number>;
  hiddenGroups?: string[];
}

export const RIBBON_POS_KEY = 'gcad:fusionRibbonPos:v2';
export const RIBBON_PINNED_KEY = 'gcad:fusionRibbonPinned:v1';
export const RIBBON_INLINE_ORDER_KEY = 'gcad:fusionRibbonInlineOrder:v1';
export const RIBBON_TOPBAR_ORDER_KEY = 'gcad:fusionRibbonTopDropdownOrder:v1';
export const RIBBON_TOPBAR_POS_KEY = 'gcad:fusionRibbonTopDropdownPos:v1';
export const RIBBON_HIDDEN_GROUPS_KEY = 'gcad:fusionRibbonHiddenGroups:v1';
export const FUSION_RIBBON_LAYOUT_EVENT = 'gcad:fusion-ribbon-layout-changed';

/** Groups hidden by default on the Fusion Ribbon (users can enable them in Appearance). */
export const DEFAULT_HIDDEN_RIBBON_GROUPS: readonly string[] = ['solid-plugins'];

export function defaultRibbonPos(): RibbonPos {
  return { dock: 'top', x: 0, y: 0, centered: true, width: null, dockedTop: false, locked: false };
}

export function sanitizeRibbonPos(raw: unknown): RibbonPos {
  const def = defaultRibbonPos();
  if (!raw || typeof raw !== 'object') return def;
  const parsed = raw as Partial<RibbonPos>;
  const dock = parsed.dock === 'bottom' || parsed.dock === 'float' ? parsed.dock : 'top';
  return {
    dock,
    x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? parsed.x : 0,
    y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? parsed.y : 0,
    centered: parsed.centered !== false && dock !== 'float',
    width: typeof parsed.width === 'number' && parsed.width >= 320 ? Math.round(parsed.width) : null,
    dockedTop: parsed.dockedTop === true,
    locked: parsed.locked === true,
  };
}

export function sanitizePinnedOverrides(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object') return {};
  const clean: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      clean[k] = v.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    }
  }
  return clean;
}

export function sanitizeInlineOrder(raw: unknown): Partial<Record<RibbonTab, InlineRibbonItem[]>> {
  if (!raw || typeof raw !== 'object') return {};
  const clean: Partial<Record<RibbonTab, InlineRibbonItem[]>> = {};
  for (const tabKey of ['solid', 'sketch'] as const) {
    const arr = (raw as Record<string, unknown>)[tabKey];
    if (!Array.isArray(arr)) continue;
    const items: InlineRibbonItem[] = [];
    for (const entry of arr) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (e.kind === 'dropdown' && typeof e.groupId === 'string' && e.groupId.trim()) {
        items.push({ kind: 'dropdown', groupId: e.groupId });
      } else if (
        e.kind === 'tool' &&
        typeof e.toolId === 'string' &&
        e.toolId.trim() &&
        typeof e.groupId === 'string' &&
        e.groupId.trim()
      ) {
        items.push({ kind: 'tool', toolId: e.toolId, groupId: e.groupId });
      }
    }
    if (items.length > 0) clean[tabKey] = items;
  }
  return clean;
}

export function sanitizeTopbarDropdownOrder(raw: unknown): Partial<Record<RibbonTab, string[]>> {
  if (!raw || typeof raw !== 'object') return {};
  const clean: Partial<Record<RibbonTab, string[]>> = {};
  for (const tabKey of ['solid', 'sketch'] as const) {
    const arr = (raw as Record<string, unknown>)[tabKey];
    if (!Array.isArray(arr)) continue;
    const ids = arr.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    if (ids.length > 0) clean[tabKey] = ids;
  }
  return clean;
}

export function sanitizeTopbarDropdownPos(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {};
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      clean[k] = Math.max(0, Math.min(1, v));
    }
  }
  return clean;
}

export function loadRibbonPos(): RibbonPos {
  if (typeof window === 'undefined' || !window.localStorage) return defaultRibbonPos();
  try {
    const raw = window.localStorage.getItem(RIBBON_POS_KEY);
    if (!raw) return defaultRibbonPos();
    return sanitizeRibbonPos(JSON.parse(raw));
  } catch {
    return defaultRibbonPos();
  }
}

export function saveRibbonPos(pos: RibbonPos): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(RIBBON_POS_KEY, JSON.stringify(pos));
  } catch {
    // Ignore storage errors
  }
}

export function loadPinnedOverrides(): Record<string, string[]> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(RIBBON_PINNED_KEY);
    if (!raw) return {};
    return sanitizePinnedOverrides(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function savePinnedOverrides(overrides: Record<string, string[]>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (Object.keys(overrides).length === 0) window.localStorage.removeItem(RIBBON_PINNED_KEY);
    else window.localStorage.setItem(RIBBON_PINNED_KEY, JSON.stringify(overrides));
  } catch {
    // Ignore storage errors
  }
}

export function loadInlineOrder(): Partial<Record<RibbonTab, InlineRibbonItem[]>> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(RIBBON_INLINE_ORDER_KEY);
    if (!raw) return {};
    return sanitizeInlineOrder(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveInlineOrder(order: Partial<Record<RibbonTab, InlineRibbonItem[]>>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (Object.keys(order).length === 0) window.localStorage.removeItem(RIBBON_INLINE_ORDER_KEY);
    else window.localStorage.setItem(RIBBON_INLINE_ORDER_KEY, JSON.stringify(order));
  } catch {
    // Ignore storage errors
  }
}

export function loadTopbarDropdownOrder(): Partial<Record<RibbonTab, string[]>> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(RIBBON_TOPBAR_ORDER_KEY);
    if (!raw) return {};
    return sanitizeTopbarDropdownOrder(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveTopbarDropdownOrder(order: Partial<Record<RibbonTab, string[]>>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (Object.keys(order).length === 0) window.localStorage.removeItem(RIBBON_TOPBAR_ORDER_KEY);
    else window.localStorage.setItem(RIBBON_TOPBAR_ORDER_KEY, JSON.stringify(order));
  } catch {
    // Ignore storage errors
  }
}

export function loadTopbarDropdownPos(): Record<string, number> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(RIBBON_TOPBAR_POS_KEY);
    if (!raw) return {};
    return sanitizeTopbarDropdownPos(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveTopbarDropdownPos(positions: Record<string, number>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (Object.keys(positions).length === 0) window.localStorage.removeItem(RIBBON_TOPBAR_POS_KEY);
    else window.localStorage.setItem(RIBBON_TOPBAR_POS_KEY, JSON.stringify(positions));
  } catch {
    // Ignore storage errors
  }
}

export function sanitizeHiddenGroups(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_HIDDEN_RIBBON_GROUPS];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of raw) {
    if (typeof id === 'string' && id.trim().length > 0 && !seen.has(id)) {
      seen.add(id);
      clean.push(id);
    }
  }
  return clean;
}

function isDefaultHiddenGroups(groups: readonly string[]): boolean {
  if (groups.length !== DEFAULT_HIDDEN_RIBBON_GROUPS.length) return false;
  const set = new Set(groups);
  return DEFAULT_HIDDEN_RIBBON_GROUPS.every((id) => set.has(id));
}

export function loadHiddenGroups(): string[] {
  if (typeof window === 'undefined' || !window.localStorage) return [...DEFAULT_HIDDEN_RIBBON_GROUPS];
  try {
    const raw = window.localStorage.getItem(RIBBON_HIDDEN_GROUPS_KEY);
    if (!raw) return [...DEFAULT_HIDDEN_RIBBON_GROUPS];
    return sanitizeHiddenGroups(JSON.parse(raw));
  } catch {
    return [...DEFAULT_HIDDEN_RIBBON_GROUPS];
  }
}

export function saveHiddenGroups(groups: readonly string[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (isDefaultHiddenGroups(groups)) window.localStorage.removeItem(RIBBON_HIDDEN_GROUPS_KEY);
    else window.localStorage.setItem(RIBBON_HIDDEN_GROUPS_KEY, JSON.stringify([...groups]));
  } catch {
    // Ignore storage errors
  }
}

export function sanitizeFusionRibbonLayout(raw: unknown): FusionRibbonLayoutSnapshot | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: FusionRibbonLayoutSnapshot = {};
  if (obj.pos && typeof obj.pos === 'object') out.pos = sanitizeRibbonPos(obj.pos);
  if (obj.pinned && typeof obj.pinned === 'object') {
    const pinned = sanitizePinnedOverrides(obj.pinned);
    if (Object.keys(pinned).length > 0) out.pinned = pinned;
  }
  if (obj.inlineOrder && typeof obj.inlineOrder === 'object') {
    const inlineOrder = sanitizeInlineOrder(obj.inlineOrder);
    if (Object.keys(inlineOrder).length > 0) out.inlineOrder = inlineOrder;
  }
  if (obj.topbarOrder && typeof obj.topbarOrder === 'object') {
    const topbarOrder = sanitizeTopbarDropdownOrder(obj.topbarOrder);
    if (Object.keys(topbarOrder).length > 0) out.topbarOrder = topbarOrder;
  }
  if (obj.topbarPos && typeof obj.topbarPos === 'object') {
    const topbarPos = sanitizeTopbarDropdownPos(obj.topbarPos);
    if (Object.keys(topbarPos).length > 0) out.topbarPos = topbarPos;
  }
  if (Array.isArray(obj.hiddenGroups)) {
    const hiddenGroups = sanitizeHiddenGroups(obj.hiddenGroups);
    if (!isDefaultHiddenGroups(hiddenGroups)) out.hiddenGroups = hiddenGroups;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function exportFusionRibbonLayout(): FusionRibbonLayoutSnapshot {
  const pinned = loadPinnedOverrides();
  const inlineOrder = loadInlineOrder();
  const topbarOrder = loadTopbarDropdownOrder();
  const topbarPos = loadTopbarDropdownPos();
  const hiddenGroups = loadHiddenGroups();
  return {
    pos: loadRibbonPos(),
    ...(Object.keys(pinned).length > 0 ? { pinned } : {}),
    ...(Object.keys(inlineOrder).length > 0 ? { inlineOrder } : {}),
    ...(Object.keys(topbarOrder).length > 0 ? { topbarOrder } : {}),
    ...(Object.keys(topbarPos).length > 0 ? { topbarPos } : {}),
    ...(!isDefaultHiddenGroups(hiddenGroups) ? { hiddenGroups } : {}),
  };
}

export function applyFusionRibbonLayout(snapshot: FusionRibbonLayoutSnapshot): void {
  saveRibbonPos(snapshot.pos ? sanitizeRibbonPos(snapshot.pos) : defaultRibbonPos());
  savePinnedOverrides(snapshot.pinned ? sanitizePinnedOverrides(snapshot.pinned) : {});
  saveInlineOrder(snapshot.inlineOrder ? sanitizeInlineOrder(snapshot.inlineOrder) : {});
  saveTopbarDropdownOrder(snapshot.topbarOrder ? sanitizeTopbarDropdownOrder(snapshot.topbarOrder) : {});
  saveTopbarDropdownPos(snapshot.topbarPos ? sanitizeTopbarDropdownPos(snapshot.topbarPos) : {});
  saveHiddenGroups(
    Array.isArray(snapshot.hiddenGroups)
      ? sanitizeHiddenGroups(snapshot.hiddenGroups)
      : [...DEFAULT_HIDDEN_RIBBON_GROUPS],
  );
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(FUSION_RIBBON_LAYOUT_EVENT));
  }
}
