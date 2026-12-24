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
  /** True when the crosshair has magnetically snapped onto a sketch snap target or point. */
  snapped?: boolean;
}

/** Offset (px) from fingertip so the crosshair sits up-and-left, clear of a right-handed finger. */
export const TOUCH_SHIFT_AIM_OFFSET_X = -40;
export const TOUCH_SHIFT_AIM_OFFSET_Y = 48;

interface TouchShiftState {
  /** True while the user is pressing and holding the Shift toolbar button (momentary). */
  held: boolean;
  /** True when Shift was quick-tapped (or tapped with pen) to lock multi-selection until Esc, command finish, or another tap. */
  locked: boolean;
  /** True if another finger/pen actually used Shift during the current hold (prevents locking on release). */
  usedWhileHeld: boolean;
  /** Live precision crosshair position while Shift is held and one finger is aiming. */
  crosshair: TouchShiftCrosshair | null;
  setHeld: (held: boolean) => void;
  markUsedWhileHeld: () => void;
  setLocked: (locked: boolean) => void;
  toggleLocked: () => void;
  unlock: () => void;
  setCrosshair: (crosshair: TouchShiftCrosshair | null) => void;
}

export const useTouchShiftStore = create<TouchShiftState>((set) => ({
  held: false,
  locked: false,
  usedWhileHeld: false,
  crosshair: null,
  setHeld: (held) =>
    set((state) => {
      if (state.held === held) return state;
      return held
        ? { held: true, usedWhileHeld: false }
        : { held: false, crosshair: null };
    }),
  markUsedWhileHeld: () =>
    set((state) => (state.held && !state.usedWhileHeld ? { usedWhileHeld: true } : state)),
  setLocked: (locked) =>
    set((state) => (state.locked === locked ? state : { locked })),
  toggleLocked: () => set((state) => ({ locked: !state.locked })),
  unlock: () =>
    set((state) => (state.locked ? { locked: false } : state)),
  setCrosshair: (crosshair) => set({ crosshair }),
}));

/** True whenever Shift is either held by finger or locked by quick-tap / pen tap. */
export function isTouchShiftActive(): boolean {
  const s = useTouchShiftStore.getState();
  return s.held || s.locked;
}
