/**
 * Holds a primitive tool's GPU preview mesh + cut mask in the viewport across
 * `commit()` -> `close()` until the kernel finishes regenerating the real solid
 * (`kernelGeneration` advances), eliminating the disappear-then-pop flicker.
 */
import { useKernelStore } from '../kernel/client';

export type HeldPrimitiveKind = 'sphere' | 'cylinder' | 'torus' | 'box' | 'coil' | 'pipe' | 'sweep';

let heldKind: HeldPrimitiveKind | null = null;
let heldAtGen = -1;

export function holdPrimitivePreview(kind: HeldPrimitiveKind): void {
  heldKind = kind;
  heldAtGen = useKernelStore.getState().generation;
}

export function clearHeldPrimitivePreview(kind?: HeldPrimitiveKind): void {
  if (!kind || heldKind === kind) {
    heldKind = null;
    heldAtGen = -1;
  }
}

export function isPrimitivePreviewHeld(kind: HeldPrimitiveKind, currentGen: number): boolean {
  if (heldKind !== kind) return false;
  if (currentGen !== heldAtGen) {
    heldKind = null;
    heldAtGen = -1;
    return false;
  }
  return true;
}
