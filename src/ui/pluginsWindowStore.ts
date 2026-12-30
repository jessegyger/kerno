import { create } from 'zustand';

interface PluginsWindowState {
  open: boolean;
  focusNonce: number;
  editingPluginId: string | null;
  show: (editingPluginId?: string | null) => void;
  close: () => void;
  toggle: () => void;
}

export const usePluginsWindow = create<PluginsWindowState>((set) => ({
  open: false,
  focusNonce: 0,
  editingPluginId: null,
  show: (editingPluginId) =>
    set((state) => ({
      open: true,
      focusNonce: state.focusNonce + 1,
      ...(editingPluginId !== undefined ? { editingPluginId } : {}),
    })),
  close: () => set({ open: false }),
  toggle: () =>
    set((state) =>
      state.open
        ? { open: false }
        : { open: true, focusNonce: state.focusNonce + 1 },
    ),
}));
