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
  /** True while the user is pressing and holding the left floating Shift button. */
  held: boolean;
  /** Live precision crosshair position while Shift is held and one finger is aiming. */
  crosshair: TouchShiftCrosshair | null;
  setHeld: (held: boolean) => void;
  setCrosshair: (crosshair: TouchShiftCrosshair | null) => void;
}

export const useTouchShiftStore = create<TouchShiftState>((set) => ({
  held: false,
  crosshair: null,
  setHeld: (held) =>
    set((state) => (state.held === held ? state : { held, crosshair: held ? state.crosshair : null })),
  setCrosshair: (crosshair) => set({ crosshair }),
}));
