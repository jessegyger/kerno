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
export type SettingsIoMode = 'import' | 'insert' | 'export';
/** Isometric is the orthographic view a CAD part is normally read in. */
export type ProjectionMode = 'isometric' | 'perspective' | 'perspective-ortho';
/** Device-local only (never synced to cloud): Auto shows on tablet/phone, On forces it, Off hides it. */
export type TouchKeysSetting = 'auto' | 'on' | 'off';
/** Device-local only (never synced to cloud): Auto shows on tablet/phone, On forces it, Off hides it. */
export type QuickActionsSetting = 'auto' | 'on' | 'off';
/** Device-local only (never synced to cloud): Auto shows on tablet/phone, On forces it, Off hides it. */
export type TouchShiftSetting = 'auto' | 'on' | 'off';

const PROJECTION_KEY = 'gcad:projection:v1';
const TOUCH_KEYS_KEY = 'gcad:touchKeys:v1';
const QUICK_ACTIONS_KEY = 'gcad:quickActions:v1';
const TOUCH_SHIFT_KEY = 'gcad:touchShift:v1';
const PERF_LOG_KEY = 'gcad:showPerfLog:v1';
const CONFIRM_BEFORE_CLOSE_KEY = 'gcad:confirmBeforeClose:v1';
const AUTO_LOOK_AT_SKETCH_KEY = 'gcad:autoLookAtSketch:v1';
const SHOW_GROUND_GRID_KEY = 'gcad:showGroundGrid:v1';
const DISPLAY_UNIT_KEY = 'gcad:displayUnit:v1';
const GRAPHICS_QUALITY_KEY = 'gcad:graphicsQuality:v1';
const NAVIGATION_KEY = 'gcad:navigation:v1';
const VIEWCUBE_KEY = 'gcad:viewCube:v1';
const LEGACY_HOME_VIEW_KEY = 'gcad:homeView:v1';
const HOME_VIEWS_BY_DESIGN_KEY = 'gcad:homeViewsByDesign:v1';
const SHOW_VIEWCUBE_HOME_KEY = 'gcad:showViewCubeHome:v1';
const SHOW_VERSION_STAMP_KEY = 'gcad:showVersionStamp:v1';

export type ViewCubePrefs = ViewCubePreferenceSync;
export interface CustomHomeView {
  dir: [number, number, number];
  up: [number, number, number];
}

function isValidHomeView(v: unknown): v is CustomHomeView {
  if (!v || typeof v !== 'object') return false;
  const parsed = v as Partial<CustomHomeView>;
  return (
    Array.isArray(parsed.dir) &&
    parsed.dir.length === 3 &&
    parsed.dir.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
    Array.isArray(parsed.up) &&
    parsed.up.length === 3 &&
    parsed.up.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

function loadHomeViewsByDesign(): Record<string, CustomHomeView> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    // Clean up any legacy global homeView key so it never bleeds across designs.
    window.localStorage.removeItem(LEGACY_HOME_VIEW_KEY);
    const raw = window.localStorage.getItem(HOME_VIEWS_BY_DESIGN_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, CustomHomeView> = {};
    for (const [id, entry] of Object.entries(parsed)) {
      if (id && isValidHomeView(entry)) {
        out[id] = {
          dir: [entry.dir[0], entry.dir[1], entry.dir[2]],
          up: [entry.up[0], entry.up[1], entry.up[2]],
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveHomeViewsByDesign(map: Record<string, CustomHomeView>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    if (Object.keys(map).length === 0) window.localStorage.removeItem(HOME_VIEWS_BY_DESIGN_KEY);
    else window.localStorage.setItem(HOME_VIEWS_BY_DESIGN_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadShowViewCubeHome(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return true;
  try {
    return window.localStorage.getItem(SHOW_VIEWCUBE_HOME_KEY) !== 'false';
  } catch {
    return true;
  }
}

function loadShowVersionStamp(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return true;
  try {
    return window.localStorage.getItem(SHOW_VERSION_STAMP_KEY) !== 'false';
  } catch {
    return true;
  }
}

function saveShowVersionStamp(show: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SHOW_VERSION_STAMP_KEY, show ? 'true' : 'false');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function saveShowViewCubeHome(show: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(SHOW_VIEWCUBE_HOME_KEY, show ? 'true' : 'false');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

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

function loadConfirmBeforeClose(): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return true;
  try {
    return window.localStorage.getItem(CONFIRM_BEFORE_CLOSE_KEY) !== 'false';
  } catch {
    return true;
  }
}

function saveConfirmBeforeClose(enabled: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(CONFIRM_BEFORE_CLOSE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadProjection(): ProjectionMode {
  if (typeof window === 'undefined' || !window.localStorage) return 'isometric';
  try {
    const raw = window.localStorage.getItem(PROJECTION_KEY);
    if (raw === 'perspective' || raw === 'perspective-ortho') return raw;
    return 'isometric';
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

function loadQuickActions(): QuickActionsSetting {
  if (typeof window === 'undefined' || !window.localStorage) return 'auto';
  try {
    const raw = window.localStorage.getItem(QUICK_ACTIONS_KEY);
    return raw === 'on' || raw === 'off' ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

function saveQuickActions(mode: QuickActionsSetting): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(QUICK_ACTIONS_KEY, mode);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function loadTouchShift(): TouchShiftSetting {
  if (typeof window === 'undefined' || !window.localStorage) return 'auto';
  try {
    const raw = window.localStorage.getItem(TOUCH_SHIFT_KEY);
    if (raw === 'on' || raw === 'off' || raw === 'auto') return raw;
    return 'auto';
  } catch {
    return 'auto';
  }
}

function saveTouchShift(mode: TouchShiftSetting): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(TOUCH_SHIFT_KEY, mode);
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
  quickActions: QuickActionsSetting;
  touchShift: TouchShiftSetting;
  showPerfLog: boolean;
  showVersionStamp: boolean;
  confirmBeforeClose: boolean;
  autoLookAtSketch: boolean;
  showGroundGrid: boolean;
  displayUnit: DisplayLengthUnit;
  graphicsQuality: GraphicsQualitySettings;
  navigation: NavigationSettings;
  viewCube: ViewCubePrefs;
  homeViewsByDesign: Record<string, CustomHomeView>;
  showViewCubeHome: boolean;
  openSettings: (section?: SettingsSection, ioMode?: SettingsIoMode, exportBodyId?: string | null) => void;
  closeSettings: () => void;
  setSection: (section: SettingsSection) => void;
  setIoMode: (ioMode: SettingsIoMode) => void;
  setExportBodyId: (bodyId: string | null) => void;
  setProjection: (projection: ProjectionMode) => void;
  applyProjection: (projection: ProjectionMode) => void;
  setTouchKeys: (mode: TouchKeysSetting) => void;
  setQuickActions: (mode: QuickActionsSetting) => void;
  setTouchShift: (mode: TouchShiftSetting) => void;
  setShowPerfLog: (show: boolean) => void;
  setShowVersionStamp: (show: boolean) => void;
  setConfirmBeforeClose: (enabled: boolean) => void;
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
  setHomeViewForDesign: (designId: string, view: CustomHomeView | null) => void;
  setShowViewCubeHome: (show: boolean) => void;
  applyViewCube: (prefs: ViewCubePrefs) => void;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  open: false,
  section: 'general',
  ioMode: 'export',
  exportBodyId: null,
  projection: loadProjection(),
  touchKeys: loadTouchKeys(),
  quickActions: loadQuickActions(),
  touchShift: loadTouchShift(),
  showPerfLog: loadShowPerfLog(),
  showVersionStamp: loadShowVersionStamp(),
  confirmBeforeClose: loadConfirmBeforeClose(),
  autoLookAtSketch: loadAutoLookAtSketch(),
  showGroundGrid: loadShowGroundGrid(),
  displayUnit: loadDisplayUnit(),
  graphicsQuality: loadGraphicsQuality(),
  navigation: loadNavigation(),
  viewCube: loadViewCube(),
  homeViewsByDesign: loadHomeViewsByDesign(),
  showViewCubeHome: loadShowViewCubeHome(),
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
  // Intentionally local-only: do NOT sync quickActions to cloud across devices.
  setQuickActions: (quickActions) => {
    saveQuickActions(quickActions);
    set({ quickActions });
  },
  // Intentionally local-only: do NOT sync touchShift to cloud across devices.
  setTouchShift: (touchShift) => {
    saveTouchShift(touchShift);
    set({ touchShift });
  },
  setShowPerfLog: (showPerfLog) => {
    saveShowPerfLog(showPerfLog);
    set({ showPerfLog });
  },
  setShowVersionStamp: (showVersionStamp) => {
    saveShowVersionStamp(showVersionStamp);
    set({ showVersionStamp });
  },
  setConfirmBeforeClose: (confirmBeforeClose) => {
    saveConfirmBeforeClose(confirmBeforeClose);
    set({ confirmBeforeClose });
  },
  setAutoLookAtSketch: (autoLookAtSketch) => {
    saveAutoLookAtSketch(autoLookAtSketch);
    set({ autoLookAtSketch });
  },
  setShowGroundGrid: (showGroundGrid) => {
    saveShowGroundGrid(showGroundGrid);
    set({ showGroundGrid });
  },
  setHomeViewForDesign: (designId, view) =>
    set((state) => {
      if (!designId) return state;
      const next = { ...state.homeViewsByDesign };
      if (view) next[designId] = view;
      else delete next[designId];
      saveHomeViewsByDesign(next);
      return { homeViewsByDesign: next };
    }),
  setShowViewCubeHome: (showViewCubeHome) => {
    saveShowViewCubeHome(showViewCubeHome);
    set({ showViewCubeHome });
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
