import { create } from 'zustand';

export interface TouchShiftCrosshair {
  /** Actual aim X coordinate in viewport client pixels. */
  x: number;
  /** Actual aim Y coordinate in viewport client pixels (offset above fingertip). */
  y: number;
  /** Raw finger X coordinate in viewport client pixels (for subtle tether tick). */
  fingerX: number;
  /** Raw finger Y coordinate in viewport client pixels. */
  fingerY: number;
}

/** Offset (px) from fingertip so the crosshair sits up-and-left, clear of a right-handed finger. */
export const TOUCH_SHIFT_AIM_OFFSET_X = -40;
export const TOUCH_SHIFT_AIM_OFFSET_Y = 48;

interface TouchShiftState {
  /** True while the user is pressing and holding the Shift toolbar button (momentary). */
  held: boolean;
  /** True when Shift was tapped with a pen to lock multi-selection until Esc, command completion, or another tap. */
  locked: boolean;
  /** Live precision crosshair position while Shift is held and one finger is aiming. */
  crosshair: TouchShiftCrosshair | null;
  setHeld: (held: boolean) => void;
  setLocked: (locked: boolean) => void;
  toggleLocked: () => void;
  unlock: () => void;
  setCrosshair: (crosshair: TouchShiftCrosshair | null) => void;
}

export const useTouchShiftStore = create<TouchShiftState>((set) => ({
  held: false,
  locked: false,
  crosshair: null,
  setHeld: (held) =>
    set((state) => (state.held === held ? state : { held, crosshair: held ? state.crosshair : null })),
  setLocked: (locked) =>
    set((state) => (state.locked === locked ? state : { locked })),
  toggleLocked: () => set((state) => ({ locked: !state.locked })),
  unlock: () =>
    set((state) => (state.locked ? { locked: false } : state)),
  setCrosshair: (crosshair) => set({ crosshair }),
}));

/** True whenever Shift is either held by finger or locked by pen tap. */
export function isTouchShiftActive(): boolean {
  const s = useTouchShiftStore.getState();
  return s.held || s.locked;
}
