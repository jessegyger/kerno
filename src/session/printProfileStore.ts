/**
 * LocalStorage-backed personal library of Printers & Filaments/Materials.
 * Ready for Phase 2 cloud sync (`id` + `updatedAt` per profile).
 */
import { create } from 'zustand';
import { useCloudStore } from '../cloud/cloudStore';
import { mintId } from '../core/document/edit';
import {
  FILAMENT_PRESETS,
  PRINTER_PRESETS,
  createCustomFilament,
  createCustomPrinter,
  createFilamentFromPreset,
  createPrinterFromPreset,
  uniqueProfileName,
  type FilamentProfile,
  type PrinterProfile,
} from '../print/printProfiles';

export const PRINT_PROFILES_STORAGE_KEY = 'gcad.printProfiles.v1';

export type PrintProfileTab = 'printers' | 'materials';

interface StoredLibrary {
  version: 1;
  printers: PrinterProfile[];
  materials: FilamentProfile[];
}

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function loadLibrary(): { printers: PrinterProfile[]; materials: FilamentProfile[] } {
  if (!hasLocalStorage()) return { printers: [], materials: [] };
  try {
    const raw = window.localStorage.getItem(PRINT_PROFILES_STORAGE_KEY);
    if (!raw) return { printers: [], materials: [] };
    const parsed = JSON.parse(raw) as Partial<StoredLibrary>;
    const printers = Array.isArray(parsed.printers)
      ? parsed.printers.filter((p): p is PrinterProfile => !!p && typeof p.id === 'string' && typeof p.name === 'string')
      : [];
    const materials = Array.isArray(parsed.materials)
      ? parsed.materials.filter((m): m is FilamentProfile => !!m && typeof m.id === 'string' && typeof m.name === 'string')
      : [];
    return { printers, materials };
  } catch {
    return { printers: [], materials: [] };
  }
}

function persistLibrary(printers: PrinterProfile[], materials: FilamentProfile[]): void {
  if (!hasLocalStorage()) return;
  try {
    const payload: StoredLibrary = { version: 1, printers, materials };
    window.localStorage.setItem(PRINT_PROFILES_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors in restricted browsing modes.
  }
}

export interface PrintProfileStoreState {
  open: boolean;
  activeTab: PrintProfileTab;
  addingPreset: boolean;
  selectedPrinterId: string | null;
  selectedMaterialId: string | null;
  printers: PrinterProfile[];
  materials: FilamentProfile[];

  openPage: (tab?: PrintProfileTab, opts?: { addPreset?: boolean }) => void;
  closePage: () => void;
  setActiveTab: (tab: PrintProfileTab) => void;
  setAddingPreset: (on: boolean) => void;
  selectPrinter: (id: string | null) => void;
  selectMaterial: (id: string | null) => void;
  reloadFromStorage: () => void;
  applyCloudLibrary: (remote: { printers?: unknown[]; materials?: unknown[] }) => void;

  addPrinter: (profile: PrinterProfile) => PrinterProfile;
  addPrinterFromPreset: (presetId: string, customName?: string) => PrinterProfile | null;
  addCustomPrinter: (customName?: string) => PrinterProfile;
  updatePrinter: (id: string, patch: Partial<Omit<PrinterProfile, 'id'>>) => void;
  duplicatePrinter: (id: string) => PrinterProfile | null;
  deletePrinter: (id: string) => void;

  addMaterial: (profile: FilamentProfile) => FilamentProfile;
  addMaterialFromPreset: (presetId: string, customName?: string) => FilamentProfile | null;
  addCustomMaterial: (customName?: string) => FilamentProfile;
  updateMaterial: (id: string, patch: Partial<Omit<FilamentProfile, 'id'>>) => void;
  duplicateMaterial: (id: string) => FilamentProfile | null;
  deleteMaterial: (id: string) => void;
}

const initial = loadLibrary();

export const usePrintProfileStore = create<PrintProfileStoreState>((set, get) => ({
  open: false,
  activeTab: 'printers',
  addingPreset: false,
  selectedPrinterId: initial.printers[0]?.id ?? null,
  selectedMaterialId: initial.materials[0]?.id ?? null,
  printers: initial.printers,
  materials: initial.materials,

  openPage: (tab, opts) =>
    set((s) => ({
      open: true,
      activeTab: tab ?? s.activeTab,
      addingPreset: opts?.addPreset ?? false,
    })),

  closePage: () => set({ open: false, addingPreset: false }),

  setActiveTab: (tab) => set({ activeTab: tab, addingPreset: false }),

  setAddingPreset: (on) => set({ addingPreset: on }),

  selectPrinter: (id) => set({ selectedPrinterId: id, addingPreset: false }),

  selectMaterial: (id) => set({ selectedMaterialId: id, addingPreset: false }),

  reloadFromStorage: () => {
    const loaded = loadLibrary();
    set({
      printers: loaded.printers,
      materials: loaded.materials,
      selectedPrinterId: loaded.printers[0]?.id ?? null,
      selectedMaterialId: loaded.materials[0]?.id ?? null,
    });
  },

  applyCloudLibrary: (remote) => {
    const nextPrinters = Array.isArray(remote.printers)
      ? remote.printers.filter(
          (p): p is PrinterProfile =>
            !!p && typeof p === 'object' && typeof (p as PrinterProfile).id === 'string' && typeof (p as PrinterProfile).name === 'string',
        )
      : get().printers;
    const nextMaterials = Array.isArray(remote.materials)
      ? remote.materials.filter(
          (m): m is FilamentProfile =>
            !!m && typeof m === 'object' && typeof (m as FilamentProfile).id === 'string' && typeof (m as FilamentProfile).name === 'string',
        )
      : get().materials;
    persistLibrary(nextPrinters, nextMaterials);
    set((s) => ({
      printers: nextPrinters,
      materials: nextMaterials,
      selectedPrinterId:
        s.selectedPrinterId && nextPrinters.some((p) => p.id === s.selectedPrinterId)
          ? s.selectedPrinterId
          : (nextPrinters[0]?.id ?? null),
      selectedMaterialId:
        s.selectedMaterialId && nextMaterials.some((m) => m.id === s.selectedMaterialId)
          ? s.selectedMaterialId
          : (nextMaterials[0]?.id ?? null),
    }));
  },

  addPrinter: (profile) => {
    const nextPrinters = [...get().printers, profile];
    persistLibrary(nextPrinters, get().materials);
    set({ printers: nextPrinters, selectedPrinterId: profile.id, addingPreset: false });
    useCloudStore.getState().schedulePrefsSync();
    return profile;
  },

  addPrinterFromPreset: (presetId, customName) => {
    const preset = PRINTER_PRESETS.find((p) => p.presetId === presetId);
    if (!preset) return null;
    const existingNames = get().printers.map((p) => p.name);
    const name = customName?.trim() || uniqueProfileName(preset.name, existingNames);
    const created = createPrinterFromPreset(preset, name);
    return get().addPrinter(created);
  },

  addCustomPrinter: (customName) => {
    const existingNames = get().printers.map((p) => p.name);
    const name = customName?.trim() || uniqueProfileName('Custom Printer', existingNames);
    const created = createCustomPrinter(name);
    return get().addPrinter(created);
  },

  updatePrinter: (id, patch) => {
    const nextPrinters = get().printers.map((p) =>
      p.id === id ? { ...p, ...patch, id: p.id, updatedAt: new Date().toISOString() } : p,
    );
    persistLibrary(nextPrinters, get().materials);
    set({ printers: nextPrinters });
    useCloudStore.getState().schedulePrefsSync();
  },

  duplicatePrinter: (id) => {
    const src = get().printers.find((p) => p.id === id);
    if (!src) return null;
    const name = uniqueProfileName(`${src.name} Copy`, get().printers.map((p) => p.name));
    const copy: PrinterProfile = {
      ...src,
      id: mintId('prn_'),
      name,
      updatedAt: new Date().toISOString(),
    };
    return get().addPrinter(copy);
  },

  deletePrinter: (id) => {
    const nextPrinters = get().printers.filter((p) => p.id !== id);
    persistLibrary(nextPrinters, get().materials);
    set((s) => ({
      printers: nextPrinters,
      selectedPrinterId: s.selectedPrinterId === id ? (nextPrinters[0]?.id ?? null) : s.selectedPrinterId,
    }));
    useCloudStore.getState().schedulePrefsSync();
  },

  addMaterial: (profile) => {
    const nextMaterials = [...get().materials, profile];
    persistLibrary(get().printers, nextMaterials);
    set({ materials: nextMaterials, selectedMaterialId: profile.id, addingPreset: false });
    useCloudStore.getState().schedulePrefsSync();
    return profile;
  },

  addMaterialFromPreset: (presetId, customName) => {
    const preset = FILAMENT_PRESETS.find((f) => f.presetId === presetId);
    if (!preset) return null;
    const existingNames = get().materials.map((m) => m.name);
    const name = customName?.trim() || uniqueProfileName(preset.name, existingNames);
    const created = createFilamentFromPreset(preset, name);
    return get().addMaterial(created);
  },

  addCustomMaterial: (customName) => {
    const existingNames = get().materials.map((m) => m.name);
    const name = customName?.trim() || uniqueProfileName('Custom Filament', existingNames);
    const created = createCustomFilament(name);
    return get().addMaterial(created);
  },

  updateMaterial: (id, patch) => {
    const nextMaterials = get().materials.map((m) =>
      m.id === id ? { ...m, ...patch, id: m.id, updatedAt: new Date().toISOString() } : m,
    );
    persistLibrary(get().printers, nextMaterials);
    set({ materials: nextMaterials });
    useCloudStore.getState().schedulePrefsSync();
  },

  duplicateMaterial: (id) => {
    const src = get().materials.find((m) => m.id === id);
    if (!src) return null;
    const name = uniqueProfileName(`${src.name} Copy`, get().materials.map((m) => m.name));
    const copy: FilamentProfile = {
      ...src,
      id: mintId('fil_'),
      name,
      updatedAt: new Date().toISOString(),
    };
    return get().addMaterial(copy);
  },

  deleteMaterial: (id) => {
    const nextMaterials = get().materials.filter((m) => m.id !== id);
    persistLibrary(get().printers, nextMaterials);
    set((s) => ({
      materials: nextMaterials,
      selectedMaterialId: s.selectedMaterialId === id ? (nextMaterials[0]?.id ?? null) : s.selectedMaterialId,
    }));
    useCloudStore.getState().schedulePrefsSync();
  },
}));

/** Resets store state and clears localStorage (intended for Vitest unit tests). */
export function resetPrintProfileStoreForTest(): void {
  if (hasLocalStorage()) {
    try {
      window.localStorage.removeItem(PRINT_PROFILES_STORAGE_KEY);
    } catch {
      // Ignore.
    }
  }
  usePrintProfileStore.setState({
    open: false,
    activeTab: 'printers',
    addingPreset: false,
    selectedPrinterId: null,
    selectedMaterialId: null,
    printers: [],
    materials: [],
  });
}
