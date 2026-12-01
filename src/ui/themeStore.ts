import { create } from 'zustand';
import { useCloudStore } from '../cloud/cloudStore';
import {
  THEME_STORAGE_KEY,
  applyThemeToDocument,
  baseTokens,
  isColorMode,
  setLiveTokens,
  type ColorMode,
  type ThemeTokenId,
  type ThemeTokens,
} from './theme';

export type ThemeChangeListener = (tokens: ThemeTokens, mode: ColorMode) => void;

const listeners = new Set<ThemeChangeListener>();

export function subscribeTheme(listener: ThemeChangeListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(tokens: ThemeTokens, mode: ColorMode): void {
  setLiveTokens(tokens);
  for (const listener of listeners) listener(tokens, mode);
}

interface PersistedTheme {
  mode: ColorMode;
  overrides: Partial<ThemeTokens>;
}

function loadPersisted(): PersistedTheme {
  try {
    if (typeof localStorage === 'undefined') return { mode: 'dark', overrides: {} };
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return { mode: 'dark', overrides: {} };
    const parsed = JSON.parse(raw) as Partial<{ mode: string; overrides: Partial<ThemeTokens> }>;
    const rawMode = parsed.mode === 'fusion' ? 'dark' : parsed.mode;
    const mode: ColorMode = isColorMode(rawMode) ? rawMode : 'dark';
    const overrides =
      parsed.overrides && typeof parsed.overrides === 'object' ? { ...parsed.overrides } : {};
    return { mode, overrides };
  } catch {
    return { mode: 'dark', overrides: {} };
  }
}

function persist(mode: ColorMode, overrides: Partial<ThemeTokens>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const payload: PersistedTheme = { mode, overrides };
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore quota / private mode */
  }
}

function applyAndNotify(mode: ColorMode, overrides: Partial<ThemeTokens>): ThemeTokens {
  const tokens = applyThemeToDocument(mode, overrides);
  notify(tokens, mode);
  return tokens;
}

interface ThemeState {
  mode: ColorMode;
  overrides: Partial<ThemeTokens>;
  setMode: (mode: ColorMode) => void;
  setToken: (id: ThemeTokenId, value: string) => void;
  resetToken: (id: ThemeTokenId) => void;
  resetAllOverrides: () => void;
  applyThemeState: (mode: ColorMode, overrides: Partial<ThemeTokens>) => void;
}

const initial = loadPersisted();

export const useThemeStore = create<ThemeState>((set, get) => ({
  mode: initial.mode,
  overrides: initial.overrides,
  setMode: (mode) => {
    const { overrides } = get();
    persist(mode, overrides);
    applyAndNotify(mode, overrides);
    set({ mode });
    useCloudStore.getState().schedulePrefsSync();
  },
  setToken: (id, value) => {
    const { mode, overrides } = get();
    const next = { ...overrides, [id]: value };
    // Drop override if it matches the mode default
    if (next[id] === baseTokens(mode)[id]) delete next[id];
    persist(mode, next);
    applyAndNotify(mode, next);
    set({ overrides: next });
    useCloudStore.getState().schedulePrefsSync();
  },
  resetToken: (id) => {
    const { mode, overrides } = get();
    if (!(id in overrides)) return;
    const next = { ...overrides };
    delete next[id];
    persist(mode, next);
    applyAndNotify(mode, next);
    set({ overrides: next });
    useCloudStore.getState().schedulePrefsSync();
  },
  resetAllOverrides: () => {
    const { mode } = get();
    persist(mode, {});
    applyAndNotify(mode, {});
    set({ overrides: {} });
    useCloudStore.getState().schedulePrefsSync();
  },
  applyThemeState: (mode, overrides) => {
    persist(mode, overrides);
    applyAndNotify(mode, overrides);
    set({ mode, overrides });
  },
}));

/** Call once at boot before first paint of App chrome that needs CSS vars. */
export function initTheme(): void {
  const { mode, overrides } = useThemeStore.getState();
  applyAndNotify(mode, overrides);
}
