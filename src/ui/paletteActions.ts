/**
 * App-level actions in the S menu. Tools register themselves in the sketch
 * registry; actions are things that open a dialog or run a job rather than arm
 * a pointer tool. They share the palette's search and keyboard handling.
 */
import type { ReactNode } from 'react';

export interface PaletteAction {
  id: string;
  label: string;
  /** Section colour and badge grouping: Solid, Construction, or File. */
  section: string;
  /** Extra search words. The label is always searchable on its own. */
  keywords: string[];
  icon?: ReactNode;
  run: () => void;
}

const actions: PaletteAction[] = [];

export function registerPaletteAction(action: PaletteAction): void {
  const at = actions.findIndex((item) => item.id === action.id);
  if (at >= 0) actions[at] = action;
  else actions.push(action);
}

export function paletteActions(): PaletteAction[] {
  return actions.slice();
}
