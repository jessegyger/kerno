import { create } from 'zustand';

export type QuickActionKind = 'face' | 'edge' | 'region' | 'sketchLine';

export interface QuickActionsAnchor {
  x: number;
  y: number;
  kind: QuickActionKind;
  /** Incremented per show() so re-tapping animates/re-positions cleanly. */
  nonce: number;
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

/** Returns the ordered tool IDs shown in the Quick Actions popup for a selection kind. */
export function quickActionToolIdsFor(kind: QuickActionKind): readonly string[] {
  switch (kind) {
    case 'face':
      return ['pushPull', 'extrude', 'move', 'createSketch'];
    case 'edge':
      return ['fillet', 'chamfer3d'];
    case 'region':
      return ['extrude'];
    case 'sketchLine':
      return ['sketchFillet', 'chamfer', 'offset'];
  }
}

/** Clamps the floating Quick Actions pill cleanly inside the viewport near the tap point. */
export function computeQuickActionsPosition(
  anchor: { x: number; y: number },
  pillSize: { width: number; height: number },
  viewport: { vw: number; vh: number },
  topFloor = 56,
): { left: number; top: number } {
  const pad = 12;
  const offsetX = 14;
  const offsetY = -pillSize.height - 16;

  let left = anchor.x + offsetX;
  let top = anchor.y + offsetY;

  if (left + pillSize.width > viewport.vw - pad) {
    left = anchor.x - pillSize.width - offsetX;
  }
  if (top < topFloor) {
    top = anchor.y + 20;
  }

  left = Math.round(Math.max(pad, Math.min(viewport.vw - pillSize.width - pad, left)));
  top = Math.round(Math.max(topFloor, Math.min(viewport.vh - pillSize.height - 64, top)));
  return { left, top };
}
