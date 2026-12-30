/**
 * Holds a primitive or plugin tool's GPU preview mesh + cut mask in the viewport across
 * `commit()` -> `close()` until the kernel finishes regenerating and delivers the new
 * `solids` array, eliminating the disappear-then-pop flicker.
 */
import { useKernelStore, type TessellatedSolid } from '../kernel/client';

export type HeldPrimitiveKind = 'sphere' | 'cylinder' | 'torus' | 'box' | 'coil' | 'pipe' | 'sweep' | 'plugin';

let heldKind: HeldPrimitiveKind | null = null;
let heldAtSolids: TessellatedSolid[] | null = null;

export function holdPrimitivePreview(kind: HeldPrimitiveKind): void {
  heldKind = kind;
  heldAtSolids = useKernelStore.getState().solids;
}

export function clearHeldPrimitivePreview(kind?: HeldPrimitiveKind): void {
  if (!kind || heldKind === kind) {
    heldKind = null;
    heldAtSolids = null;
  }
}

export function isPrimitivePreviewHeld(kind: HeldPrimitiveKind, _currentGen?: number): boolean {
  if (heldKind !== kind) return false;
  const ks = useKernelStore.getState();
  // Release only once the committed rebuild has delivered a new `solids` array (or errored/idle
  // after solids changed). `generation` bumps when regen STARTS, not when solids arrive!
  if (ks.solids !== heldAtSolids) {
    heldKind = null;
    heldAtSolids = null;
    return false;
  }
  if (ks.status === 'error') {
    heldKind = null;
    heldAtSolids = null;
    return false;
  }
  return true;
}
