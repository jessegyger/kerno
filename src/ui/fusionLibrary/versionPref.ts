import { create } from 'zustand';

export type FusionLibraryUiVersion = 'v2' | 'v1';

const STORAGE_KEY = 'kerno.fusionLib.uiVersion';

function readInitialVersion(): FusionLibraryUiVersion {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'v1' || raw === 'v2') return raw;
  } catch {
    // ignore storage errors
  }
  return 'v2';
}

interface FusionLibraryVersionState {
  version: FusionLibraryUiVersion;
  setVersion: (version: FusionLibraryUiVersion) => void;
}

export const useFusionLibraryVersionStore = create<FusionLibraryVersionState>((set) => ({
  version: readInitialVersion(),
  setVersion: (version) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, version);
    } catch {
      // ignore storage errors
    }
    set({ version });
  },
}));
