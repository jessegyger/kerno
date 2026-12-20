import { create } from 'zustand';

interface HudErrorState {
  errors: Record<string, string>;
  order: string[];
  pulseNonce: number;
  setHudError: (key: string, message: string | null) => void;
  pulseHudError: () => void;
}

/**
 * Shared channel between ToolHudShell and ErrorCopy so every tool HUD reports its
 * error text to the single lower-left ErrorCopy banner while keeping only a compact
 * indicator inside the toolbox.
 */
export const useHudErrorStore = create<HudErrorState>((set) => ({
  errors: {},
  order: [],
  pulseNonce: 0,

  setHudError: (key, message) =>
    set((state) => {
      const trimmed = message?.trim() || null;
      if (trimmed === null) {
        if (!(key in state.errors)) return state;
        const nextErrors = { ...state.errors };
        delete nextErrors[key];
        return {
          errors: nextErrors,
          order: state.order.filter((k) => k !== key),
        };
      }
      if (state.errors[key] === trimmed && state.order[state.order.length - 1] === key) {
        return state;
      }
      return {
        errors: { ...state.errors, [key]: trimmed },
        order: [...state.order.filter((k) => k !== key), key],
      };
    }),

  pulseHudError: () => set((state) => ({ pulseNonce: state.pulseNonce + 1 })),
}));

export function latestHudError(state: HudErrorState): string | null {
  for (let i = state.order.length - 1; i >= 0; i -= 1) {
    const key = state.order[i];
    const msg = state.errors[key];
    if (msg) return msg;
  }
  return null;
}
