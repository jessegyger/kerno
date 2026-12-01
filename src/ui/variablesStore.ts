import { create } from 'zustand';

interface VariablesWindowState {
  open: boolean;
  /** Bumps every time the window is asked to open, including when it is already open. */
  focusNonce: number;
  show: () => void;
  close: () => void;
  toggle: () => void;
}

export const useVariablesWindow = create<VariablesWindowState>((set) => ({
  open: false,
  focusNonce: 0,
  show: () => set((state) => ({ open: true, focusNonce: state.focusNonce + 1 })),
  close: () => set({ open: false }),
  toggle: () =>
    set((state) =>
      state.open ? { open: false } : { open: true, focusNonce: state.focusNonce + 1 },
    ),
}));
