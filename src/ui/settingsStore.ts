import { create } from 'zustand';
import { useCloudStore } from '../cloud/cloudStore';
import { sanitizeViewCubePreference, type ViewCubePreferenceSync } from '../cloud/plans';
import { setActiveLengthUnit, type DisplayLengthUnit } from '../core/expressions/units';
import {
  DEFAULT_GRAPHICS_QUALITY,
  resolveTessQuality,
  type GraphicsQualitySettings,
} from '../kernel/tessQuality';
import {
  applyPresetToNavigation,
  DEFAULT_NAVIGATION_SETTINGS,
  type NavigationPresetId,
  type NavigationSettings,
} from '../viewport/navigationConfig';
import { useKernelStore } from '../kernel/client';
import { useDocumentStore } from '../core/commands/store';

export type SettingsSection = 'general' | 'appearance' | 'graphics' | 'navigation' | 'toolbars' | 'keybindings' | 'import-export' | 'account' | 'network' | 'ai' | 'fusion-bridge' | 'about';
export type SettingsIoMode = 'import' | 'export';
/** Isometric is the orthographic view a CAD part is normally read in. */
export type ProjectionMode = 'isometric' | 'perspective';
/** Device-local only (never synced to cloud): Auto shows on tablet/phone, On forces it, Off hides it. */
export type TouchKeysSetting = 'auto' | 'on' | 'off';

const PROJECTION_KEY = 'gcad:projection:v1';
const TOUCH_KEYS_KEY = 'gcad:touchKeys:v1';
const PERF_LOG_KEY = 'gcad:showPerfLog:v1';
const AUTO_LOOK_AT_SKETCH_KEY = 'gcad:autoLookAtSketch:v1';
const SHOW_GROUND_GRID_KEY = 'gcad:showGroundGrid:v1';
const DISPLAY_UNIT_KEY = 'gcad:displayUnit:v1';
const GRAPHICS_QUALITY_KEY = 'gcad:graphicsQuality:v1';
const NAVIGATION_KEY = 'gcad:navigation:v1';
const VIEWCUBE_KEY = 'gcad:viewCube:v1';

export type ViewCubePrefs = ViewCubePreferenceSync;

function loadViewCube(): ViewCubePrefs {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(VIEWCUBE_KEY);
    if (!raw) return {};
    return sanitizeViewCubePreference(JSON.parse(raw) as ViewCubePrefs) ?? {};
  } catch {
    return {};
  }
}

function saveViewCube(prefs: ViewCubePrefs): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const clean = sanitizeViewCubePreference(prefs);
    if (!clean) window.localStorage.removeItem(VIEWCUBE_KEY);
    else window.localStorage.setItem(VIEWCUBE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadNavigation(): NavigationSettings {
  if (typeof window === 'undefined' || !window.localStorage) return { ...DEFAULT_NAVIGATION_SETTINGS };
  try {
    const raw = window.localStorage.getItem(NAVIGATION_KEY);
    if (!raw) return { ...DEFAULT_NAVIGATION_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<NavigationSettings>;
    return {
      ...DEFAULT_NAVIGATION_SETTINGS,
      ...parsed,
    };
  } catch {
    return { ...DEFAULT_NAVIGATION_SETTINGS };
  }
}

function saveNavigation(settings: NavigationSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(NAVIGATION_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadGraphicsQuality(): GraphicsQualitySettings {
  if (typeof window === 'undefined' || !window.localStorage) return { ...DEFAULT_GRAPHICS_QUALITY };
  try {
    const raw = window.localStorage.getItem(GRAPHICS_QUALITY_KEY);
    if (!raw) return { ...DEFAULT_GRAPHICS_QUALITY };
    const parsed = JSON.parse(raw) as Partial<GraphicsQualitySettings>;
    const merged: GraphicsQualitySettings = {
      ...DEFAULT_GRAPHICS_QUALITY,
      ...parsed,
    };
    useKernelStore.getState().setTessQuality(resolveTessQuality(merged));
    return merged;
  } catch {
    return { ...DEFAULT_GRAPHICS_QUALITY };
  }
}

function saveGraphicsQuality(settings: GraphicsQualitySettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(GRAPHICS_QUALITY_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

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

function loadShowGroundGrid(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    return window.localStorage.getItem(SHOW_GROUND_GRID_KEY) === 'true';
  } catch {
    return false;
  }
}

function saveShowGroundGrid(show: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SHOW_GROUND_GRID_KEY, show ? 'true' : 'false');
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
  showGroundGrid: boolean;
  displayUnit: DisplayLengthUnit;
  graphicsQuality: GraphicsQualitySettings;
  navigation: NavigationSettings;
  viewCube: ViewCubePrefs;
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
  setShowGroundGrid: (show: boolean) => void;
  setDisplayUnit: (unit: DisplayLengthUnit) => void;
  setGraphicsQuality: (patch: Partial<GraphicsQualitySettings>) => void;
  resetGraphicsQuality: () => void;
  setNavigation: (patch: Partial<NavigationSettings>) => void;
  applyNavigationPreset: (preset: NavigationPresetId) => void;
  resetNavigation: () => void;
  setViewCube: (patch: Partial<ViewCubePrefs>) => void;
  resetViewCube: (scope?: 'desktop' | 'mobile' | 'all') => void;
  applyViewCube: (prefs: ViewCubePrefs) => void;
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
  showGroundGrid: loadShowGroundGrid(),
  displayUnit: loadDisplayUnit(),
  graphicsQuality: loadGraphicsQuality(),
  navigation: loadNavigation(),
  viewCube: loadViewCube(),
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
  setViewCube: (patch) =>
    set((state) => {
      const merged: ViewCubePrefs = { ...state.viewCube, ...patch };
      const clean = sanitizeViewCubePreference(merged) ?? {};
      saveViewCube(clean);
      useCloudStore.getState().schedulePrefsSync();
      return { viewCube: clean };
    }),
  resetViewCube: (scope = 'all') =>
    set((state) => {
      const next: ViewCubePrefs = { ...state.viewCube };
      if (scope === 'all' || scope === 'desktop') {
        delete next.size;
        delete next.right;
        delete next.top;
      }
      if (scope === 'all' || scope === 'mobile') {
        delete next.mobileSize;
        delete next.mobileRight;
        delete next.mobileTop;
      }
      const clean = sanitizeViewCubePreference(next) ?? {};
      saveViewCube(clean);
      useCloudStore.getState().schedulePrefsSync();
      return { viewCube: clean };
    }),
  applyViewCube: (prefs) => {
    const clean = sanitizeViewCubePreference(prefs) ?? {};
    saveViewCube(clean);
    set({ viewCube: clean });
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
  setShowGroundGrid: (showGroundGrid) => {
    saveShowGroundGrid(showGroundGrid);
    set({ showGroundGrid });
  },
  setDisplayUnit: (displayUnit) => {
    saveDisplayUnit(displayUnit);
    set({ displayUnit });
  },
  setGraphicsQuality: (patch) =>
    set((state) => {
      const prevResolved = resolveTessQuality(state.graphicsQuality);
      const next: GraphicsQualitySettings = { ...state.graphicsQuality, ...patch };
      const nextResolved = resolveTessQuality(next);
      saveGraphicsQuality(next);
      useKernelStore.getState().setTessQuality(nextResolved);
      const overallChanged =
        prevResolved.overallTol !== nextResolved.overallTol ||
        prevResolved.overallAngle !== nextResolved.overallAngle;
      if (overallChanged) {
        const doc = useDocumentStore.getState().document;
        if (doc.features.length > 0) {
          useKernelStore.getState().regenerate(doc);
        }
      }
      return { graphicsQuality: next };
    }),
  resetGraphicsQuality: () =>
    set((state) => {
      const prevResolved = resolveTessQuality(state.graphicsQuality);
      const next: GraphicsQualitySettings = { ...DEFAULT_GRAPHICS_QUALITY };
      const nextResolved = resolveTessQuality(next);
      saveGraphicsQuality(next);
      useKernelStore.getState().setTessQuality(nextResolved);
      if (
        prevResolved.overallTol !== nextResolved.overallTol ||
        prevResolved.overallAngle !== nextResolved.overallAngle
      ) {
        const doc = useDocumentStore.getState().document;
        if (doc.features.length > 0) {
          useKernelStore.getState().regenerate(doc);
        }
      }
      return { graphicsQuality: next };
    }),
  setNavigation: (patch) =>
    set((state) => {
      const next: NavigationSettings = { ...state.navigation, ...patch };
      saveNavigation(next);
      return { navigation: next };
    }),
  applyNavigationPreset: (preset) =>
    set((state) => {
      const next = applyPresetToNavigation(state.navigation, preset);
      saveNavigation(next);
      return { navigation: next };
    }),
  resetNavigation: () =>
    set(() => {
      const next = { ...DEFAULT_NAVIGATION_SETTINGS };
      saveNavigation(next);
      return { navigation: next };
    }),
}));
