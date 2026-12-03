import { create } from 'zustand';
import { useCloudStore } from '../cloud/cloudStore';
import { setActiveLengthUnit, type DisplayLengthUnit } from '../core/expressions/units';

export type SettingsSection = 'general' | 'appearance' | 'toolbars' | 'keybindings' | 'import-export' | 'account' | 'network' | 'ai' | 'fusion-bridge' | 'about';
export type SettingsIoMode = 'import' | 'export';
/** Isometric is the orthographic view a CAD part is normally read in. */
export type ProjectionMode = 'isometric' | 'perspective';
/** Device-local only (never synced to cloud): Auto shows on tablet/phone, On forces it, Off hides it. */
export type TouchKeysSetting = 'auto' | 'on' | 'off';

const PROJECTION_KEY = 'gcad:projection:v1';
const TOUCH_KEYS_KEY = 'gcad:touchKeys:v1';
const PERF_LOG_KEY = 'gcad:showPerfLog:v1';
const AUTO_LOOK_AT_SKETCH_KEY = 'gcad:autoLookAtSketch:v1';
const DISPLAY_UNIT_KEY = 'gcad:displayUnit:v1';

function loadDisplayUnit(): DisplayLengthUnit {
  if (typeof window === 'undefined' || !window.localStorage) return 'mm';
  try {
    const raw = window.localStorage.getItem(DISPLAY_UNIT_KEY);
    const unit: DisplayLengthUnit = raw === 'cm' || raw === 'in' ? raw : 'mm';
    setActiveLengthUnit(unit);
    return unit;
  } catch {
    return 'mm';
  }
}

function saveDisplayUnit(unit: DisplayLengthUnit): void {
  setActiveLengthUnit(unit);
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(DISPLAY_UNIT_KEY, unit);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadAutoLookAtSketch(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    return window.localStorage.getItem(AUTO_LOOK_AT_SKETCH_KEY) === 'true';
  } catch {
    return false;
  }
}

function saveAutoLookAtSketch(enabled: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(AUTO_LOOK_AT_SKETCH_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadShowPerfLog(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    return window.localStorage.getItem(PERF_LOG_KEY) === 'true';
  } catch {
    return false;
  }
}

function saveShowPerfLog(show: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PERF_LOG_KEY, show ? 'true' : 'false');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadProjection(): ProjectionMode {
  if (typeof window === 'undefined' || !window.localStorage) return 'isometric';
  try {
    return window.localStorage.getItem(PROJECTION_KEY) === 'perspective' ? 'perspective' : 'isometric';
  } catch {
    return 'isometric';
  }
}

function saveProjection(mode: ProjectionMode): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PROJECTION_KEY, mode);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadTouchKeys(): TouchKeysSetting {
  if (typeof window === 'undefined' || !window.localStorage) return 'auto';
  try {
    const raw = window.localStorage.getItem(TOUCH_KEYS_KEY);
    return raw === 'on' || raw === 'off' ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

function saveTouchKeys(mode: TouchKeysSetting): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(TOUCH_KEYS_KEY, mode);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

interface SettingsState {
  open: boolean;
  section: SettingsSection;
  ioMode: SettingsIoMode;
  exportBodyId: string | null;
  projection: ProjectionMode;
  touchKeys: TouchKeysSetting;
  showPerfLog: boolean;
  autoLookAtSketch: boolean;
  displayUnit: DisplayLengthUnit;
  openSettings: (section?: SettingsSection, ioMode?: SettingsIoMode, exportBodyId?: string | null) => void;
  closeSettings: () => void;
  setSection: (section: SettingsSection) => void;
  setIoMode: (ioMode: SettingsIoMode) => void;
  setExportBodyId: (bodyId: string | null) => void;
  setProjection: (projection: ProjectionMode) => void;
  applyProjection: (projection: ProjectionMode) => void;
  setTouchKeys: (mode: TouchKeysSetting) => void;
  setShowPerfLog: (show: boolean) => void;
  setAutoLookAtSketch: (enabled: boolean) => void;
  setDisplayUnit: (unit: DisplayLengthUnit) => void;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  open: false,
  section: 'general',
  ioMode: 'export',
  exportBodyId: null,
  projection: loadProjection(),
  touchKeys: loadTouchKeys(),
  showPerfLog: loadShowPerfLog(),
  autoLookAtSketch: loadAutoLookAtSketch(),
  displayUnit: loadDisplayUnit(),
  openSettings: (section = 'general', ioMode, exportBodyId) =>
    set((state) => ({
      open: true,
      section,
      ioMode: ioMode ?? state.ioMode,
      exportBodyId: exportBodyId !== undefined ? exportBodyId : null,
    })),
  closeSettings: () => set({ open: false, exportBodyId: null }),
  setSection: (section) => set({ section }),
  setIoMode: (ioMode) => set({ ioMode }),
  setExportBodyId: (exportBodyId) => set({ exportBodyId }),
  setProjection: (projection) => {
    saveProjection(projection);
    set({ projection });
    useCloudStore.getState().schedulePrefsSync();
  },
  applyProjection: (projection) => {
    saveProjection(projection);
    set({ projection });
  },
  // Intentionally local-only: do NOT sync touchKeys to cloud across devices.
  setTouchKeys: (touchKeys) => {
    saveTouchKeys(touchKeys);
    set({ touchKeys });
  },
  setShowPerfLog: (showPerfLog) => {
    saveShowPerfLog(showPerfLog);
    set({ showPerfLog });
  },
  setAutoLookAtSketch: (autoLookAtSketch) => {
    saveAutoLookAtSketch(autoLookAtSketch);
    set({ autoLookAtSketch });
  },
  setDisplayUnit: (displayUnit) => {
    saveDisplayUnit(displayUnit);
    set({ displayUnit });
  },
}));
