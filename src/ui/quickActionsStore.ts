import { create } from 'zustand';

export type QuickActionKind = 'face' | 'edge' | 'region' | 'sketchLine' | 'blank';

export interface QuickActionsAnchor {
  x: number;
  y: number;
  kind: QuickActionKind;
  /** Incremented per show() so re-tapping animates/re-positions cleanly. */
  nonce: number;
}

export interface QuickActionGroups {
  primary: readonly string[];
  more: readonly string[];
}

interface QuickActionsState {
  anchor: QuickActionsAnchor | null;
  show: (x: number, y: number, kind: QuickActionKind) => void;
  hide: () => void;
}

let nextNonce = 1;

export const useQuickActionsStore = create<QuickActionsState>((set) => ({
  anchor: null,
  show: (x, y, kind) => set({ anchor: { x, y, kind, nonce: nextNonce++ } }),
  hide: () => set((s) => (s.anchor ? { anchor: null } : s)),
}));

/** Returns primary always-visible tool IDs and overflow IDs behind the "⋯" menu. */
export function quickActionGroupsFor(kind: QuickActionKind): QuickActionGroups {
  switch (kind) {
    case 'face':
      return { primary: ['pushPull'], more: ['extrude', 'move', 'createSketch'] };
    case 'edge':
      return { primary: ['fillet', 'chamfer3d'], more: [] };
    case 'region':
      return { primary: ['extrude'], more: [] };
    case 'sketchLine':
      return { primary: ['sketchFillet', 'chamfer'], more: ['offset'] };
    case 'blank':
      return { primary: ['line', 'rectangle', 'circle', 'arc'], more: ['box', 'cylinder', 'sphere'] };
  }
}

/** Returns all ordered tool IDs shown in the Quick Actions popup for a selection kind. */
export function quickActionToolIdsFor(kind: QuickActionKind): readonly string[] {
  const { primary, more } = quickActionGroupsFor(kind);
  return [...primary, ...more];
}

/** Clamps the floating Quick Actions chips cleanly inside the viewport near the tap point. */
export function computeQuickActionsPosition(
  anchor: { x: number; y: number },
  size: { width: number; height: number },
  viewport: { vw: number; vh: number },
  topFloor = 56,
): { left: number; top: number } {
  const pad = 12;
  const offsetX = 10;
  const offsetY = -size.height - 12;

  let left = anchor.x + offsetX;
  let top = anchor.y + offsetY;

  if (left + size.width > viewport.vw - pad) {
    left = anchor.x - size.width - offsetX;
  }
  if (top < topFloor) {
    top = anchor.y + 18;
  }

  left = Math.round(Math.max(pad, Math.min(viewport.vw - size.width - pad, left)));
  top = Math.round(Math.max(topFloor, Math.min(viewport.vh - size.height - 64, top)));
  return { left, top };
}
